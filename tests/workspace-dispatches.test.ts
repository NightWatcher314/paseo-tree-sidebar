import assert from "node:assert/strict";
import { test } from "node:test";
import { groupCapsuleItems } from "../shared/capsule-details.ts";
import { closedArchiveKeys, partitionClosedSessions, workspaceRows } from "../shared/closed-sessions.ts";
import { buildPinLayout } from "../shared/pin-layout.ts";
import { orderTree } from "../shared/project-order.ts";
import { computeDescendantSummaries, computeLinkedActivity, type AgentStatusEntry } from "../shared/session-status.ts";
import {
  capSessionNodes, computeActivePath, countFilterWorkspaces, EMPTY_SIDEBAR_FILTER, filterProjectBlocks,
  isNodeUrgentForCap, latestActivityDay, projectBlockScore, sortTreeNodesByMode,
} from "../shared/sidebar-logic.ts";
import { flattenVisibleRowKeys } from "../shared/sidebar-selection.ts";
import { shareUnchanged } from "../shared/sidebar-perf.ts";
import { focusSubtree } from "../shared/subtree-focus.ts";
import { hoistLevelPins, indexNodes, type ProjectTree, type TreeInput, type TreeNode } from "../shared/tree.ts";
import { foldedHostStatus, projectActivity, workspaceBuckets } from "../shared/workspace-activity.ts";
import {
  buildWorkspaceTree, levelPinRanks, nestWorkspaceDispatches, placeConversationPins, withoutTopPins,
} from "../shared/workspace-tree.ts";
import { createReact, loadClient } from "./helpers/client-sandbox.ts";

const keys = (nodes: readonly TreeNode[]) => nodes.map(n => n.key);
const input: TreeInput = {
  workspaces: ["B", "C", "A", "D", "E"],
  agents: ["a", "b", "worker", "c", "d"],
  workspaceProject: new Map([["A", "p"], ["B", "p"], ["C", "p"], ["D", "q"], ["E", "p"]]),
  workspaceParentAgent: new Map([["B", "a"], ["D", "worker"], ["E", "a"]]),
  agentWorkspace: new Map([["a", "A"], ["b", "B"], ["worker", "B"], ["c", "C"], ["d", "D"]]),
  agentParent: new Map([["b", "a"], ["worker", "b"], ["c", "worker"], ["d", "worker"]]),
};
const statuses = new Map<string, AgentStatusEntry>([
  ["a", { bucket: "done", activeTurn: false }],
  ["b", { bucket: "running", activeTurn: true }],
  ["worker", { bucket: "running", activeTurn: true }],
  ["c", { bucket: "failed", activeTurn: false }],
  ["d", { bucket: "needs_input", activeTurn: false }],
]);
const links = (tree: readonly ProjectTree[], key: string) => {
  const node = indexNodes(tree).get(key);
  assert.ok(node?.kind === "workspace");
  return node.linkedWorkspaces ?? [];
};

test("workspace and chat dispatches share one placement, with only cross-project shortcuts in either mode", () => {
  for (const nest of [true, false]) {
    const tree = buildWorkspaceTree(input, nest);
    assert.deepEqual(keys(tree[0]!.roots), nest ? ["A"] : ["B", "C", "A"]);
    assert.deepEqual(keys(tree[0]!.idle!), nest ? [] : ["E"]);
    assert.deepEqual(keys(tree[1]!.roots), ["D"]);
    const index = indexNodes(tree);
    assert.deepEqual(keys(index.get("A")!.children), nest ? ["B", "E"] : []);
    assert.deepEqual(keys(index.get("B")!.children), nest ? ["b", "worker", "C"] : ["b", "worker"]);
    assert.deepEqual(links(tree, "A"), []);
    assert.deepEqual(links(tree, "B"), ["D"]);
    const rows = workspaceRows(tree, new Map(), () => false, () => false);
    const regular = rows.get("B")!.regular;
    assert.deepEqual(keys(regular), nest ? ["worker", "C", "D"] : ["worker", "D"]);
    assert.deepEqual(keys(regular.filter(n => n.kind === "workspace" && n.shortcut)), ["D"]);
    assert.deepEqual(keys(focusSubtree(tree, "C")[0]!.roots), ["C"]);
  }
});

test("missing initiators promote surviving workspaces, explicit creators win and cycles lose one edge", () => {
  const base = buildWorkspaceTree(input, false);
  const hidden = nestWorkspaceDispatches([{ ...base[0]!, roots: base[0]!.roots.filter(n => n.key !== "A") }]);
  assert.deepEqual(keys(hidden[0]!.roots), ["B"]);
  const hiddenProject = nestWorkspaceDispatches(base, undefined, new Set(["A"]), new Set(["q"]));
  assert.deepEqual(indexNodes(hiddenProject).get("A")!.children, []);
  const archived = buildWorkspaceTree({ ...input, workspaces: ["B", "C", "D", "E"] });
  assert.deepEqual(keys(archived[0]!.roots), ["B"]);
  assert.ok(indexNodes(archived).has("C"));
  const missing = buildWorkspaceTree({ ...input, workspaceParentAgent: new Map([["B", "gone"]]) });
  assert.ok(keys(missing[0]!.roots).includes("B"));
  const cyclic = buildWorkspaceTree({ ...input, workspaceParentAgent: new Map([["A", "c"], ["B", "a"]]) });
  assert.equal(cyclic[0]!.roots.length, 1);
  assert.deepEqual([...indexNodes(cyclic).keys()].sort(), [...indexNodes(buildWorkspaceTree(input)).keys()].sort());
});

test("moving a nested branch detaches it once and keeps the chat pin inside its workspace", () => {
  const base = buildWorkspaceTree(input, false);
  for (const project of [false, true]) {
    const ranks = levelPinRanks(project ? ["project:B", "worker"] : ["worker"], input.agentWorkspace);
    const flat = placeConversationPins(base, ranks, input.agentWorkspace);
    const moved = new Set(["B"]);
    const tree = nestWorkspaceDispatches(flat, ranks, moved);
    const layout = buildPinLayout([], moved, indexNodes(tree));
    const projects = withoutTopPins(tree, moved);
    assert.deepEqual(layout.loose.map(item => item.workspaceKey), ["B"]);
    assert.deepEqual(keys(layout.loose[0]!.node.children), ["worker", "b", "C"]);
    assert.equal(indexNodes(projects).has("B"), false);
    assert.equal(indexNodes(projects).has("C"), false);
    const restored = nestWorkspaceDispatches(flat, ranks);
    assert.deepEqual(keys(hoistLevelPins(restored[0]!.roots, ranks)), project ? ["B", "A"] : ["A"]);
    assert.deepEqual(keys(indexNodes(restored).get("A")!.children), project ? ["E"] : ["B", "E"]);
  }
});

test("a folded project holds the active branch only while its root belongs to the project", () => {
  const { react, mount } = createReact();
  const keyed = loadClient("client/keyed-store.ts", [], { react, modules: { "../shared/sidebar-perf": { shareUnchanged } } });
  const { useSidebarNavigation } = loadClient("client/sidebar/use-sidebar-navigation.ts", [], {
    react, modules: { "../../shared/sidebar-perf": { shareUnchanged }, "../keyed-store": keyed },
  });
  const nested = buildWorkspaceTree(input);
  const flat = buildWorkspaceTree(input, false);
  const props = (fullBlocks: readonly ProjectTree[], workspace: string, agent: string | null, pinned = true) => ({
    view: { navigation: {}, active: { workspace: { key: workspace } } },
    activeAgentKey: agent, agentWorkspace: input.agentWorkspace,
    movedPins: new Set(pinned ? ["A"] : []), fullBlocks, activePath: computeActivePath(fullBlocks, workspace, agent),
  });
  const ui = mount(useSidebarNavigation, props(nested, "B", "b"));
  const { activeWorkspaceProjectStore, activeProjectRootStore, activeNodeChildStore } = ui.tree();
  assert.notEqual(activeWorkspaceProjectStore.get("p"), true);
  assert.equal(activeProjectRootStore.get("p"), undefined);
  assert.equal(activeNodeChildStore.get("A"), "B");
  ui.update(props(nested, "C", "c"));
  assert.notEqual(activeWorkspaceProjectStore.get("p"), true);
  assert.equal(activeNodeChildStore.get("B"), "C");
  ui.update(props(nested, "C", "c", false));
  assert.equal(activeWorkspaceProjectStore.get("p"), true);
  assert.equal(activeProjectRootStore.get("p"), "A");
  ui.update(props(flat, "A", "a"));
  assert.notEqual(activeWorkspaceProjectStore.get("p"), true);
  ui.update(props(flat, "B", "b"));
  assert.equal(activeWorkspaceProjectStore.get("p"), true);
  assert.equal(activeProjectRootStore.get("p"), "B");
  ui.update(props(flat, "E", null));
  assert.equal(activeWorkspaceProjectStore.get("p"), true);
});

test("folded capsules count chats while projects and hosts count each owning workspace once", () => {
  const tree = buildWorkspaceTree(input);
  const sums = computeDescendantSummaries(tree, statuses);
  const root = sums.get("A")!;
  assert.deepEqual([root.totalCount, root.runningCount, root.failedCount], [3, 2, 1]);
  assert.equal(root.local?.totalCount, 0);
  assert.equal(root.local?.hasActiveDescendants, false);
  assert.equal(root.hasActiveDescendants, true);
  const linked = computeLinkedActivity(tree, statuses, sums);
  assert.deepEqual(linked.get("A"), { runningCount: 0, failedCount: 0, needsCount: 1 });
  const index = indexNodes(tree);
  const details = groupCapsuleItems(index.get("A")!, key => statuses.get(key)?.bucket, () => false, [], [], k => index.get(k));
  assert.equal(details.idle, 0);
  assert.deepEqual(Object.values(details.groups).flat().map(item => item.key).sort(), ["C", "D", "b", "worker"]);
  const buckets = workspaceBuckets(tree, statuses, sums);
  assert.equal(buckets.has("A"), false);
  const projects = projectActivity(tree, buckets);
  assert.deepEqual(projects.get("p"), [{ bucket: "failed", count: 1 }, { bucket: "running", count: 1 }]);
  assert.deepEqual(foldedHostStatus(tree, projects), [
    { bucket: "needs_input", count: 1 }, { bucket: "failed", count: 1 }, { bucket: "running", count: 1 },
  ]);
});

test("search finds the nested chat without borrowing ancestor metadata or counting its context", () => {
  const tree = buildWorkspaceTree(input);
  const options = { agentStatus: statuses, projectMeta: new Map(), rowMeta: new Map([
    ["A", { title: "Source", branch: null, provider: null }],
    ["C", { title: "Needle", branch: "topic", provider: "codex" }],
  ]) };
  const filter = { ...EMPTY_SIDEBAR_FILTER, query: "topic needle", providers: ["codex"] };
  const result = filterProjectBlocks(tree, filter, options);
  assert.deepEqual([result.workspaceCount, result.chatCount], [1, 1]);
  assert.deepEqual([...indexNodes(result.blocks).values()].map(n => [n.key, !!n.contextOnly]),
    [["A", true], ["B", true], ["C", false]]);
  assert.equal(filterProjectBlocks(tree, { ...filter, query: "source needle" }, options).workspaceCount, 0);
  const all = filterProjectBlocks(tree, EMPTY_SIDEBAR_FILTER, options);
  assert.deepEqual([all.workspaceCount, all.chatCount], [5, 5]);
  const sums = computeDescendantSummaries(tree, statuses);
  assert.deepEqual(countFilterWorkspaces(tree, filter, options, sums),
    { failed: 1, running: 0, needs_input: 0, waiting: 0, attention: 0 });
  assert.equal(countFilterWorkspaces(tree, EMPTY_SIDEBAR_FILTER, options, sums).running, 1);
  const path = computeActivePath(tree, "C", "c");
  assert.equal(path.activeNodeKey, "C");
  assert.deepEqual([...path.ancestorNodes], ["B", "A"]);
  assert.deepEqual(flattenVisibleRowKeys(tree, () => true, () => false, path, true), ["A", "D"]);
});

test("nested workspaces sort and page as siblings and never become Closed archive candidates", () => {
  const workspaces = ["A", "B", "C", "D", "E", "F"];
  const tree = buildWorkspaceTree({
    workspaces, agents: workspaces.map(key => key.toLowerCase()),
    workspaceProject: new Map(workspaces.map(key => [key, "p"])),
    agentWorkspace: new Map(workspaces.map(key => [key.toLowerCase(), key])),
    workspaceParentAgent: new Map(workspaces.slice(1).map(key => [key, "a"])), agentParent: new Map(),
  });
  const roots = tree[0]!.roots;
  const days = new Map(workspaces.map(key => [key.toLowerCase(), 1]));
  assert.equal(latestActivityDay(roots[0]!, days), 1);
  assert.equal(latestActivityDay(roots[0]!, days, undefined, new Set(["C"])), Infinity);
  const meta = new Map([["F", { lastPromptMs: 12, lastActivityMs: 12, createdMs: 10 }],
    ["A", { lastPromptMs: 1, lastActivityMs: 1, createdMs: 1 }]]);
  assert.equal(projectBlockScore(roots, "last_prompt", meta), 12);
  assert.equal(sortTreeNodesByMode(roots, "last_activity", meta)[0]!.children[0]!.key, "F");
  assert.equal(orderTree(roots, "project:p", { A: ["E"] })[0]!.children[0]!.key, "E");
  const active = new Map<string, AgentStatusEntry>([["f", { bucket: "running", activeTurn: true }]]);
  const sums = computeDescendantSummaries(tree, active);
  const page = capSessionNodes(roots[0]!.children, { threshold: 1, isActive: key => key === "E",
    isUrgent: node => isNodeUrgentForCap(node, active, sums) });
  assert.deepEqual(keys(page.visible), ["B", "E", "F"]);
  assert.equal(page.hiddenCount, 2);
  const closed = partitionClosedSessions(tree, {
    agentStatus: new Map(workspaces.map(key => [key.toLowerCase(), { bucket: "done", activeTurn: false, closed: true }])),
    isLevelPinned: () => false, isTopPinned: () => false,
  });
  assert.deepEqual([...closed.values()].flatMap(group => closedArchiveKeys(group)), []);
});
