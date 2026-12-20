import assert from "node:assert/strict";
import { test } from "node:test";
import { groupCapsuleItems } from "../shared/capsule-details.ts";
import { unreadAgentsIn } from "../shared/mark-read.ts";
import { computeDescendantSummaries, computeLinkedActivity, type AgentStatusEntry, type SidebarBucket } from "../shared/session-status.ts";
import { EMPTY_SIDEBAR_FILTER, filterProjectBlocks, partitionWorkspaceRoots } from "../shared/sidebar-logic.ts";
import type { ProjectTree, TreeNode } from "../shared/tree.ts";
import { countWorkspaces, projectActivity, sameActivity, workspaceBuckets } from "../shared/workspace-activity.ts";
import { buildWorkspaceTree, placeConversationPins } from "../shared/workspace-tree.ts";

const chat = (key: string, ...children: TreeNode[]): TreeNode => ({ key, kind: "agent", children });
const entry = (bucket: SidebarBucket): AgentStatusEntry => ({ bucket, activeTurn: bucket === "running" });
const root: TreeNode = {
  key: "ws", kind: "workspace", agentKey: null, primaryAgentKey: "main",
  children: [chat("main", chat("worker")), chat("peer")],
};
const blocks: ProjectTree[] = [{ projectKey: "p", roots: [root] }];

test("a workspace changes state once, even with several active conversations and a lifted pin", () => {
  const pinned = placeConversationPins(blocks, new Map([["worker", 0]]), new Map([["worker", "ws"]]));
  const statuses = new Map([["main", entry("waiting")], ["worker", entry("running")], ["peer", entry("running")]]);
  for (const tree of [blocks, pinned]) {
    const sums = computeDescendantSummaries(tree, statuses);
    assert.equal(sums.get("ws")?.runningCount, 2);
    assert.equal(sums.get("ws")?.waitingCount, 1);
    assert.equal(sums.get("ws")?.totalCount, 3);
    const buckets = workspaceBuckets(tree, statuses, sums);
    assert.deepEqual(buckets.get("ws")?.[0], { bucket: "running", count: 2 });
    assert.deepEqual(projectActivity(tree, buckets).get("p")?.[0], { bucket: "running", count: 1 });
  }
  for (const [next, expected] of [
    ["needs_input", "needs_input"], ["failed", "failed"], ["running", "running"],
    ["waiting", "waiting"], ["attention", "waiting"], ["done", "waiting"],
  ] as const) {
    const state = new Map([["main", entry("waiting")], ["worker", entry(next)]]);
    const marks = workspaceBuckets(pinned, state, computeDescendantSummaries(pinned, state)).get("ws");
    assert.equal(marks?.at(-1)?.bucket, next === "running" ? "running" : "waiting");
    if (expected === "failed" || expected === "needs_input") assert.equal(marks?.[0]?.bucket, expected);
    if (next === "attention") assert.equal(marks?.[0]?.bucket, "attention");
  }
  assert.equal(sameActivity([{ bucket: "waiting", count: 1 }], [{ bucket: "waiting", count: 2 }]), false);
});

test("input and failures survive folding together, with one vote per workspace for each state", () => {
  const statuses = new Map([["main", entry("needs_input")], ["worker", entry("failed")], ["peer", entry("failed")]]);
  const buckets = workspaceBuckets(blocks, statuses, computeDescendantSummaries(blocks, statuses));
  const activity = buckets.get("ws")!;
  assert.deepEqual(activity, [{ bucket: "needs_input", count: 1 }, { bucket: "failed", count: 2 }]);
  assert.deepEqual(projectActivity(blocks, buckets).get("p"), [
    { bucket: "needs_input", count: 1 }, { bucket: "failed", count: 1 },
  ]);
  assert.equal(sameActivity(activity, activity.map(mark => ({ ...mark }))), true);
  assert.equal(sameActivity(activity, activity.slice(0, 1)), false);
  assert.equal(sameActivity(activity, [activity[0]!, { bucket: "failed", count: 1 }]), false);
  assert.equal(sameActivity(activity, [activity[0]!, { bucket: "waiting", count: 2 }]), false);
});

test("permission flags and errors resolve identically on a workspace and its project", () => {
  for (const [bucket, expected] of [["done", "needs_input"], ["failed", "failed"]] as const) {
    const statuses = new Map([["worker", { ...entry(bucket), pendingPermission: true }]]);
    const sums = computeDescendantSummaries(blocks, statuses);
    assert.equal(sums.get("ws")?.needsCount, expected === "needs_input" ? 1 : 0);
    const buckets = workspaceBuckets(blocks, statuses, sums);
    assert.equal(projectActivity(blocks, buckets).get("p")?.[0]?.bucket, expected);
  }
});

test("dispatch shortcuts do not pull another workspace's state into the caller", () => {
  const tree = buildWorkspaceTree({
    workspaces: ["caller", "target"], agents: ["a", "b"],
    workspaceProject: new Map([["caller", "project1"], ["target", "project2"]]),
    agentWorkspace: new Map([["a", "caller"], ["b", "target"]]),
    workspaceParentAgent: new Map([["target", "a"]]), agentParent: new Map([["b", "a"]]),
  });
  const statuses = new Map([["a", entry("waiting")], ["b", entry("failed")]]);
  const buckets = workspaceBuckets(tree, statuses, computeDescendantSummaries(tree, statuses));
  assert.equal(buckets.get("caller")?.at(-1)?.bucket, "waiting");
  assert.equal(buckets.get("target")?.[0]?.bucket, "failed");
  assert.deepEqual(countWorkspaces(tree.flatMap((block) => block.roots), buckets),
    { running: 0, waiting: 1, failed: 1, needs_input: 0, attention: 0 });
});

test("a filtered ancestor stays navigable but is not counted, marked read or included in the popover", () => {
  const statuses = new Map([["main", entry("needs_input")], ["worker", entry("waiting")], ["peer", entry("failed")]]);
  const result = filterProjectBlocks(blocks, { ...EMPTY_SIDEBAR_FILTER, statuses: ["waiting"] }, {
    projectMeta: new Map(), rowMeta: new Map(), agentStatus: statuses,
  });
  const ws = result.blocks[0]!.roots[0]!;
  assert.deepEqual([result.workspaceCount, result.chatCount], [1, 1]);
  assert.equal(ws.children[0]?.contextOnly, true);
  const sums = computeDescendantSummaries(result.blocks, statuses);
  assert.equal(sums.get("ws")?.totalCount, 1);
  assert.equal(sums.get("ws")?.needsCount, 0);
  assert.equal(sums.get("main")?.waitingCount, 1);
  const native = new Map<string, SidebarBucket>([["ws", "needs_input"]]);
  assert.equal(workspaceBuckets(result.blocks, statuses, sums, native).get("ws")?.at(-1)?.bucket, "waiting");
  const { groups, idle, ended } = groupCapsuleItems(ws, (k) => statuses.get(k)?.bucket, () => false, []);
  assert.deepEqual(Object.values(groups).flat().map((x) => x.key), ["worker"]);
  assert.equal(idle + ended, 0);
  assert.deepEqual(unreadAgentsIn([ws], new Set(["main", "worker", "peer"])), ["worker"]);
  assert.equal(computeDescendantSummaries(blocks, statuses).get("ws")?.totalCount, 3, "original archive scope is intact");
});

test("a loading workspace can match the host's native state before its chat arrives", () => {
  const loading: ProjectTree[] = [{ projectKey: "p", roots: [], idle: [
    { key: "ws", kind: "workspace", agentKey: null, children: [] },
  ] }];
  const workspaceStatus = new Map<string, SidebarBucket>([["ws", "needs_input"]]);
  assert.equal(workspaceBuckets(loading, new Map(), new Map(), workspaceStatus).get("ws")?.[0]?.bucket, "needs_input");
  const result = filterProjectBlocks(loading, { ...EMPTY_SIDEBAR_FILTER, statuses: ["needs_input"] }, {
    projectMeta: new Map(), rowMeta: new Map(), agentStatus: new Map(), workspaceStatus,
  });
  assert.deepEqual([result.workspaceCount, result.chatCount], [1, 0]);
  assert.deepEqual(result.blocks[0]!.roots.map((row) => row.key), ["ws"]);
});

test("a dispatch target's urgent work reaches the caller's capsule, details and inactive grouping only", () => {
  const tree = buildWorkspaceTree({
    workspaces: ["caller", "target", "next"], agents: ["a", "b", "b2", "c"],
    workspaceProject: new Map([["caller", "project1"], ["target", "project2"], ["next", "project2"]]),
    agentWorkspace: new Map([["a", "caller"], ["b", "target"], ["b2", "target"], ["c", "next"]]),
    workspaceParentAgent: new Map([["target", "a"], ["next", "b"], ["caller", "c"]]),
    agentParent: new Map([["b", "a"], ["b2", "b"], ["c", "b"]]),
  });
  const statuses = new Map([
    ["a", entry("waiting")], ["b", entry("running")], ["b2", entry("waiting")], ["c", entry("failed")],
  ]);
  const sums = computeDescendantSummaries(tree, statuses);
  const linked = computeLinkedActivity(tree, statuses, sums);
  // The cycle back to the caller counts each workspace once.
  assert.deepEqual(linked.get("caller"), { runningCount: 1, needsCount: 0, failedCount: 1 });
  assert.equal(sums.get("caller")?.runningCount, 0);
  const caller = tree.flatMap((block) => block.roots).find((node) => node.key === "caller")!;
  const index = new Map(tree.flatMap((block) => block.roots).map((node) => [node.key, node]));
  const { groups, idle } = groupCapsuleItems(caller, (key) => statuses.get(key)?.bucket, () => false, [], [],
    (key) => index.get(key));
  assert.deepEqual([groups.running.map((row) => row.key), groups.failed.map((row) => row.key), groups.waiting.map((row) => row.key)],
    [["b"], ["c"], ["a"]]);
  assert.equal(idle, 0);
  const grouping = {
    agentStatus: new Map([["a", entry("done")]]), descendantSummary: new Map(), workspaceStatus: new Map(),
    isOlderRoot: () => true, isLevelPinned: () => false, isTopPinned: () => false, isChatProject: () => false,
  };
  const block = tree.find((item) => item.projectKey === "project1")!;
  assert.equal(partitionWorkspaceRoots(block, grouping).inactive.length, 1);
  assert.equal(partitionWorkspaceRoots(block, { ...grouping, linkedActivity: linked }).inactive.length, 0);
});
