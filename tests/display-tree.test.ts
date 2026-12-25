import "./helpers/isolated-home.ts";
import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { createSidebarStateStore } from "../server/sidebar-state.ts";
import { workspaceOrigins, workspaceNesting, projectDisplayTree } from "../shared/display-tree.ts";
import { buildWorkspaceTree, placeConversationPins, withWorkspacePanels } from "../shared/workspace-tree.ts";
import { checkoutLanes, indexNodes, noProjectKey, type ProjectTree, type TreeInput, type TreeNode } from "../shared/tree.ts";
import { computeActivePath, computeRunningProjectRoots, sortTreeNodesByMode, type WorkspaceGrouping } from "../shared/sidebar-logic.ts";
import { applySidebarAction, changeSidebarState, EMPTY_COLLAPSE_STATE, normalizeCollapseState } from "../shared/sidebar-state.ts";
import { archiveLineage, capsuleSummaryForNode, computeDescendantSummaries, computeLinkedActivity, type AgentStatusEntry } from "../shared/session-status.ts";
import { closedArchiveKeys, partitionClosedSessions, protectViewedHistory, workspaceRows } from "../shared/closed-sessions.ts";
import { groupCapsuleItems } from "../shared/capsule-details.ts";

const grouping: WorkspaceGrouping = {
  isTopPinned: () => false, isLevelPinned: () => false, isOlderRoot: () => false, isChatProject: () => false,
  agentStatus: new Map(), descendantSummary: new Map(), workspaceStatus: new Map(),
};
const keys = (nodes: readonly TreeNode[]) => nodes.map(n => n.key);
const example = (input: Partial<TreeInput> = {}): TreeInput => ({
  workspaces: ["Main", "Fix", "Other"], agents: ["Notes", "Plan", "Outline", "Patch", "Else"],
  workspaceProject: new Map([["Main", "p"], ["Fix", "p"], ["Other", "p"]]),
  agentWorkspace: new Map([["Notes", "Main"], ["Plan", "Main"], ["Outline", "Main"], ["Patch", "Fix"], ["Else", "Other"]]),
  agentParent: new Map([["Outline", "Plan"]]), workspaceParentAgent: new Map([["Fix", "Plan"]]),
  ...input,
});
function project(input: TreeInput, saved = ["Fix"], options: Partial<WorkspaceGrouping> = {}, suspended = false,
  blocks: readonly ProjectTree[] = buildWorkspaceTree(input), pins = new Map<string, number>()) {
  const choices = workspaceNesting(blocks, workspaceOrigins(input), input.agentWorkspace, new Set(saved),
    { ...grouping, ...options }, suspended);
  const placements = new Map<string, string>();
  for (const [key, { parent, nested }] of choices) if (nested && parent) placements.set(key, parent);
  const display = projectDisplayTree(blocks, placements, input.agentParent, pins);
  return { choices, blocks, display, rows: indexNodes(display) };
}

test("a shortcut never ranks its source. A nested reply ranks each visible level before folding", () => {
  const input = example();
  const { blocks, display: normal, choices } = project(input, []);
  assert.equal(normal, blocks);
  assert.deepEqual(choices.get("Fix"), { parent: "Plan", nested: false });
  const meta = new Map(Object.entries({ Main: 10, Notes: 45, Plan: 5, Outline: 12, Other: 60, Fix: 9, Patch: 90 })
    .map(([key, ms]) => [key, { createdMs: ms, lastPromptMs: ms, lastActivityMs: ms }]));
  const sorted = (tree: readonly ProjectTree[]) => sortTreeNodesByMode(tree[0]!.roots, "last_activity", meta);
  const roots = sorted(normal);
  assert.deepEqual(keys(roots), ["Fix", "Other", "Main"]);
  assert.deepEqual(keys(roots[2]!.children), ["Notes", "Plan"]);
  const group = (tree: readonly ProjectTree[]) => workspaceRows(tree, new Map(), () => false, () => false, "last_activity");
  assert.deepEqual(keys(group(normal).get("Main")!.regular), ["Notes", "Plan", "Fix"]);
  const { display, rows } = project(input, ["Fix"], {}, false, normal);
  assert.deepEqual(keys(sorted(display)), ["Main", "Other"]);
  assert.deepEqual(keys(sorted(display)[0]!.children), ["Plan", "Notes"]);
  assert.deepEqual(keys(sorted(display)[0]!.children[0]!.children), ["Fix", "Outline"]);
  assert.equal(group(display).get("Main"), undefined, "no shortcut left behind");
  assert.equal(rows.get("Fix"), roots[0]);
  assert.equal(rows.get("Other"), roots[1]);
  assert.deepEqual(keys(blocks[0]!.roots), ["Main", "Fix", "Other"]);
  assert.deepEqual(keys(indexNodes(blocks).get("Plan")!.children), ["Outline"]);
  const path = computeActivePath(display, "Fix", "Patch");
  assert.equal(path.activeNodeKey, "Fix");
  assert.deepEqual([...path.ancestorNodes], ["Plan", "Main"]);
  assert.deepEqual([...path.ancestorProjects], ["p"]);
  meta.set("Patch", { createdMs: 9, lastPromptMs: 1, lastActivityMs: 10 });
  assert.deepEqual(keys(sorted(display)), ["Other", "Main"]);
  assert.deepEqual(keys(sorted(display)[1]!.children), ["Notes", "Plan"]);
  meta.set("Fix", { createdMs: 9, lastPromptMs: 100, lastActivityMs: 100 });
  const prompts = sortTreeNodesByMode(display[0]!.roots, "last_prompt", meta);
  assert.deepEqual(keys(prompts), ["Other", "Main"]);
  assert.deepEqual(keys(prompts[1]!.children), ["Notes", "Plan"]);
});

test("compact sources expand structurally and deep dispatches keep one workspace per key and independent lanes", () => {
  const input = example({
    agents: ["Plan", "Patch", "Else"], workspaceParentAgent: new Map([["Fix", "Plan"], ["Other", "Patch"]]),
    workspaceProject: new Map(["Main", "Fix", "Other"].map(key => [key, noProjectKey("h")])),
  });
  const compact = buildWorkspaceTree({ ...input, workspaceParentAgent: new Map() });
  const { display, rows } = project(input, ["Fix", "Other"], {}, false, compact);
  const main = display[0]!.roots[0]!;
  assert.ok(main.kind === "workspace" && !main.agentKey && main.primaryAgentKey === "Plan");
  assert.deepEqual([...rows.keys()], ["Main", "Plan", "Fix", "Patch", "Other"]);
  assert.deepEqual(keys(rows.get("Patch")!.children), ["Other"]);
  assert.equal(compact[0]!.roots[0]!.children.length, 0);
  const path = computeActivePath(display, "Other", "Else");
  assert.deepEqual([...path.ancestorNodes], ["Patch", "Fix", "Plan", "Main"]);
  assert.deepEqual([...path.ancestorProjects], [noProjectKey("h")]);
  const lanes = (folded?: string) => checkoutLanes([main], key => key !== folded,
    key => ["Fix", "Patch"].includes(key) ? "git-worktree" : "main-checkout");
  assert.deepEqual(lanes().get("Fix"), { joinAbove: false, joinBelow: true });
  assert.deepEqual(lanes().get("Patch"), { joinAbove: true, joinBelow: false });
  assert.deepEqual(lanes("Fix").get("Fix"), { joinAbove: false, joinBelow: false });
  assert.equal(lanes("Plan").has("Fix"), false);
  const live = project(input, ["Fix", "Other"]);
  assert.deepEqual([...live.rows.keys()], [...rows.keys()]);
  for (const key of ["Main", "Fix"]) {
    const row = live.rows.get(key)!;
    assert.ok(row.kind === "workspace" && !row.linkedWorkspaces?.length);
  }
});

test("only a missing creator falls back to one unambiguous cross-workspace parent", () => {
  const agents = new Map(example().agentWorkspace).set("Test", "Fix");
  const resolve = (creator: string | null, second: string | null, first = "Plan") => workspaceOrigins(example({
    agentWorkspace: agents, workspaceParentAgent: new Map([["Fix", creator]]),
    agentParent: new Map([["Patch", first], ["Test", second]]),
  })).get("Fix");
  assert.equal(resolve("Notes", "Else"), "Notes");
  assert.equal(resolve(null, "Plan"), "Plan");
  assert.equal(resolve(null, "Patch"), "Plan", "internal parent is irrelevant");
  for (const missing of [resolve("lost", null), resolve("Patch", null), resolve(null, "Notes"),
    resolve(null, "lost"), resolve(null, null, "lost"), resolve(null, null, "Test")]) assert.equal(missing, undefined);
  for (const input of [
    example({ workspaceParentAgent: new Map() }),
    example({ workspaceParentAgent: new Map([["Fix", "lost"]]), agentParent: new Map([["Patch", "Plan"]]) }),
    example({ workspaceProject: new Map(example().workspaceProject).set("Fix", "different") }),
    example({ workspaceProject: new Map([["Fix", noProjectKey("b")], ["Main", noProjectKey("a")]]) }),
    example({ agents: ["Notes", "Patch", "Else"] }),
  ]) {
    assert.equal(project(input, []).choices.has("Fix"), false);
    const stale = project(input);
    assert.deepEqual(stale.choices.get("Fix"), { nested: true, parent: null });
    assert.equal(stale.display, stale.blocks);
  }
});

test("cycles are rejected before opt-in and cannot swallow a branch entering the loop", () => {
  const input = example({ workspaceParentAgent: new Map([["Other", "Patch"], ["Main", "Patch"], ["Fix", "Plan"]]) });
  assert.deepEqual([...workspaceOrigins(input)], [["Other", "Patch"]]);
  assert.equal(project(input, []).choices.has("Main"), false);
  assert.equal(project(input).display[0]!.roots.length, 3);
  const { rows, choices, display } = project(input, input.workspaces.slice());
  assert.deepEqual(keys(display[0]!.roots), ["Main", "Fix"]);
  assert.deepEqual(keys(rows.get("Patch")!.children), ["Other"]);
  assert.equal(choices.get("Fix")!.parent, null);
  assert.equal(choices.get("Main")!.parent, null);
  const cycle = example({ workspaceParentAgent: new Map([["Other", "Plan"], ["Main", "Patch"], ["Fix", "Else"]]) });
  assert.equal(workspaceOrigins(cycle).size, 0);
  assert.deepEqual(keys(project(cycle, [...cycle.workspaces]).display[0]!.roots), cycle.workspaces);
});

test("fixed endpoints, search and focus suspend both actions and restore the saved choice", () => {
  const input = example();
  for (const key of ["Main", "Fix"]) {
    for (const kind of ["isOlderRoot", "isTopPinned", "isLevelPinned"]) {
      for (const saved of [[], ["Fix"]]) {
        const result = project(input, saved, { [kind]: (candidate: string) => candidate === key });
        assert.equal(result.choices.has("Fix"), false);
        assert.equal(result.blocks, result.display);
      }
    }
  }
  const suspended = project(input, ["Fix"], {}, true);
  assert.equal(suspended.choices.size, 0);
  assert.equal(suspended.display, suspended.blocks);
  assert.equal(project(input).display[0]!.roots.length, 2);
});

test("lifted workers join a single initiator's nested children, explicit chat pins stay with their own workspace", () => {
  const input = example({ agents: ["Plan", "Outline", "Patch", "Else"] });
  const original = buildWorkspaceTree(input);
  assert.deepEqual(keys(original[0]!.roots[0]!.children), ["Plan", "Outline"]);
  assert.deepEqual(keys(project(input).rows.get("Plan")!.children), ["Outline", "Fix"]);
  for (const key of ["Outline", "Plan", "Patch"]) {
    const pins = new Map([[key, 0]]);
    const pinned = placeConversationPins(original, pins, input.agentWorkspace);
    const { rows } = project(input, ["Fix"], {}, false, pinned, pins);
    assert.deepEqual(keys(rows.get("Plan")!.children), key === "Outline" ? ["Fix"] : ["Outline", "Fix"]);
    assert.equal(rows.get(input.agentWorkspace.get(key)!)!.children.some(child => child.key === key), true);
  }
});

test("workspace summaries count nested chats once, archive cascades follow real parents and Closed cannot absorb Fix", () => {
  const input = example({ agentParent: new Map([["Plan", null], ["Patch", null], ["Outline", "Plan"]]) });
  const panels = withWorkspacePanels(buildWorkspaceTree(input), new Set(["Fix"]), new Map());
  const { display, rows } = project(input, ["Fix"], {}, false, panels);
  const closed: AgentStatusEntry = { bucket: "done", activeTurn: false, closed: true, lastActivityMs: 10 };
  const statuses = new Map(input.agents.map(key => [key, closed]));
  const work: AgentStatusEntry = { bucket: "running", activeTurn: true };
  statuses.set("Patch", work);
  const summary = computeDescendantSummaries(display, statuses);
  assert.equal(summary.get("Fix")!.totalCount, 1);
  assert.equal(summary.get("Plan")!.totalCount, 2);
  assert.equal(summary.get("Main")!.totalCount, 4);
  for (const key of ["Fix", "Plan", "Main"]) assert.equal(summary.get(key)!.runningCount, 1);
  assert.equal(computeLinkedActivity(display, statuses, summary, true).has("Main"), false);
  assert.deepEqual([...computeRunningProjectRoots(display, statuses, summary).get("p")!], ["Main"]);
  const details = groupCapsuleItems(rows.get("Plan")!, key => statuses.get(key)?.bucket, () => true, []);
  assert.equal(details.idle, 0);
  assert.equal(details.ended, 1);
  assert.deepEqual(details.groups.running.map(item => item.key), ["Patch"]);
  assert.deepEqual(archiveLineage(input.agentParent, statuses).get("Plan"), { totalCount: 1, hasActiveDescendants: false });
  const actual = new Map(input.agentParent).set("Patch", "Plan");
  assert.deepEqual(archiveLineage(actual, statuses).get("Plan"), { totalCount: 2, hasActiveDescendants: true });
  statuses.set("Patch", closed);
  for (const blocks of [display, project(input).display]) {
    const partitions = partitionClosedSessions(blocks, { ...grouping, agentStatus: statuses,
      isProtected: row => row.kind === "agent" && !!row.primary });
    const grouped = workspaceRows(blocks, partitions, () => false, () => false);
    const plan = grouped.get("Plan")!;
    assert.deepEqual(keys(plan.regular), ["Fix"]);
    assert.deepEqual(closedArchiveKeys(plan), ["Outline"]);
    assert.ok(!grouped.get("Main")?.closed.some(node => node.key === "Plan"));
    assert.deepEqual(closedArchiveKeys(protectViewedHistory(grouped, computeActivePath(blocks, "Main", "Outline")).get("Plan")!), []);
    if (blocks === display) assert.equal(grouped.get("Fix")?.mergedMain, "Patch");
  }
});

test("each nested workspace excludes only its own main chat from its capsule", () => {
  const input = example({ agents: ["Plan", "Patch", "Else"] });
  const panels = withWorkspacePanels(buildWorkspaceTree(input), new Set(["Fix"]), new Map());
  const { display, rows } = project(input, ["Fix"], {}, false, panels);
  const active: AgentStatusEntry = { bucket: "running", activeTurn: true };
  const summaries = computeDescendantSummaries(display, new Map([["Plan", active], ["Patch", active]]));
  for (const key of ["Main", "Plan", "Fix"]) {
    const node = rows.get(key)!;
    const summary = capsuleSummaryForNode(node, summaries.get(key), "running")!;
    const details = groupCapsuleItems(node, () => "running", () => false, []);
    const expected = key === "Fix" ? [] : ["Patch"];
    assert.equal(summary.totalCount, expected.length, key);
    assert.equal(summary.runningCount, expected.length, key);
    assert.equal(details.idle, 0, key);
    assert.deepEqual(details.groups.running.map(item => item.key), expected, key);
  }
  assert.equal(summaries.get("Main")!.runningCount, 2, "project totals still include both chats");
});

test("host-scoped preferences survive reload, concurrent gestures and legacy whole-state saves", async () => {
  const root = await mkdtemp(join(tmpdir(), "sidebar-nesting-"));
  try {
    const file = join(root, "state.json");
    const store = createSidebarStateStore(file);
    const key = (host: string) => JSON.stringify([host, "Fix"]);
    const set = (host: string, nested = true) => store.update(async current => applySidebarAction(current,
      changeSidebarState.input.parse({ type: "set-workspace-nesting", workspaceKey: key(host), nested })));
    const legacy = { ...EMPTY_COLLAPSE_STATE, expandedNodes: ["Plan"], mainChats: { Main: "Plan" } };
    await store.write(legacy);
    await Promise.all([set("one"), set("two"), set("one"), store.write(legacy)]);
    assert.deepEqual(await createSidebarStateStore(file).read(), { ...legacy, nestedWorkspaces: [key("one"), key("two")] });
    assert.deepEqual((await set("one", false)).nestedWorkspaces, [key("two")]);
    assert.deepEqual((await set("one", false)).nestedWorkspaces, [key("two")]);
    assert.deepEqual(await set("two", false), legacy);
    assert.deepEqual(normalizeCollapseState({ ...legacy, nestedWorkspaces: ["", "x", "x"] }).nestedWorkspaces, ["x"]);
    await set("one");
    assert.deepEqual(await store.write({ ...legacy, nestedWorkspaces: [] }), legacy);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
