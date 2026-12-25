import "./helpers/isolated-home.ts";
import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createSidebarChannels, rowBandGroup } from "../client/sidebar/drag-channels.ts";
import { createSidebarStateStore } from "../server/sidebar-state.ts";
import { closedArchiveKeys, partitionClosedSessions, protectViewedHistory, workspaceRows } from "../shared/closed-sessions.ts";
import { collectAllOrderChanges, orderRows, type OrderSource } from "../shared/order-draft.ts";
import { orderTree, projectOrderKey, rootsGroup, type NodeOrders } from "../shared/project-order.ts";
import * as projectRpc from "../shared/project-rpc.ts";
import * as perf from "../shared/sidebar-perf.ts";
import * as trees from "../shared/tree.ts";
import { archiveLineage, computeDescendantSummaries, type AgentStatusEntry } from "../shared/session-status.ts";
import { capSessionNodes, computeActivePath, partitionWorkspaceRoots, sortTreeNodesByMode,
  type NodeMeta, type WorkspaceGrouping } from "../shared/sidebar-logic.ts";
import { flattenVisibleRowKeys } from "../shared/sidebar-selection.ts";
import { countCustomizedSettings, DEFAULT_SIDEBAR_SETTINGS, type SidebarSortMode } from "../shared/sidebar-settings.ts";
import { applySidebarAction, changeSidebarState, EMPTY_COLLAPSE_STATE, setSidebarState } from "../shared/sidebar-state.ts";
import { focusSubtree } from "../shared/subtree-focus.ts";
import { hoistLevelPins, indexNodes, noProjectKey, sessionBand, sessionRowKeys, type ProjectTree, type TreeInput, type TreeNode } from "../shared/tree.ts";
import { displayedLevelPins, workspaceChatSlots, projectWorkspaceChats, separateChatRows, separateWorkspaceKeys } from "../shared/workspace-chats.ts";
import { buildWorkspaceTree, levelPinRanks, placeConversationPins, resolveMainChats, withWorkspacePanels } from "../shared/workspace-tree.ts";
import { channelInput, mountDrag } from "./helpers/drag-sandbox.ts";
import { createReact, loadClient, plain } from "./helpers/client-sandbox.ts";

const key = (id: string, host = "local") => JSON.stringify([host, id]);
const group = rootsGroup(projectOrderKey("local", "/repo"));
const input: TreeInput = {
  workspaces: ["Main", "Review"], agents: ["Plan", "Notes", "worker", "child", "review", "other"],
  workspaceProject: new Map([["Main", "project"], ["Review", "project"]]),
  workspaceParentAgent: new Map(),
  agentWorkspace: new Map([["Plan", "Main"], ["Notes", "Main"], ["worker", "Main"], ["child", "Main"],
    ["review", "Review"], ["other", "Review"]]),
  agentParent: new Map([["Plan", null], ["Notes", null], ["worker", "Plan"], ["child", "worker"],
    ["review", null], ["other", "review"]]),
};
const meta = (lastActivityMs: number, lastPromptMs = 0): NodeMeta => ({ lastActivityMs, lastPromptMs, createdMs: 1 });
const times = new Map([["Main", meta(1010, 10)], ["Notes", meta(1010)], ["Plan", meta(910)],
  ["Review", meta(950, 20)], ["review", meta(950)]]);
const grouping: WorkspaceGrouping = {
  agentStatus: new Map(), descendantSummary: new Map(), workspaceStatus: new Map(),
  isLevelPinned: () => false, isOlderRoot: () => false, isTopPinned: () => false, isChatProject: () => false,
};
const keys = (rows: readonly TreeNode[]) => rows.map(node => node.key);

function show({ data = input, saved = ["Main"], mode = "last_activity", orders = {}, pins = [], chosen = {},
  status = grouping, filtering = false, focused = false, activity = times }: {
  data?: TreeInput; saved?: string[]; mode?: SidebarSortMode; orders?: NodeOrders; pins?: string[];
  chosen?: Record<string, string>; status?: WorkspaceGrouping; filtering?: boolean; focused?: boolean;
  activity?: Map<string, NodeMeta>;
} = {}) {
  const ranks = levelPinRanks(pins, data.agentWorkspace);
  const base = withWorkspacePanels(buildWorkspaceTree(data), new Set(), ranks, new Set(), resolveMainChats(chosen, data.agentWorkspace));
  const tree = placeConversationPins(base, ranks, data.agentWorkspace);
  const original = tree[0]!;
  const sorted = mode === "manual" ? orderTree(original.roots, group, orders) : sortTreeNodesByMode(original.roots, mode, activity);
  const forest = { ...original, roots: hoistLevelPins(sorted, ranks) };
  const separate = separateWorkspaceKeys([forest], saved, { ...status, isLevelPinned: k => ranks.has(k) }, filtering, focused);
  const effective = displayedLevelPins(ranks, separate, data.agentWorkspace);
  const block = projectWorkspaceChats(forest, separateChatRows(base, separate), mode, activity, effective, group, orders);
  return { block, original, forest, effective, nodes: indexNodes([block]), separate };
}

test("Notes 10:10, Review 09:50, Plan 09:10 compete as siblings, even when all branches are folded", () => {
  const { block, nodes, original } = show();
  assert.deepEqual(keys(block.roots), ["Notes", "Review", "Plan"]);
  assert.deepEqual(keys(original.roots), ["Main", "Review"]);
  assert.equal(nodes.get("Review")?.kind, "workspace");
  assert.deepEqual(keys(nodes.get("Plan")!.children), ["worker"]);
  const path = computeActivePath([block], "Main", "child");
  assert.deepEqual([...path.ancestorNodes], ["worker", "Plan"]);
  assert.deepEqual(flattenVisibleRowKeys([block], () => true, () => false, path, false), ["Notes", "Review", "Plan"]);
  assert.deepEqual(flattenVisibleRowKeys([block], () => true, k => k !== "Review", path, false),
    ["Notes", "Review", "Plan", "worker", "child"]);
  const activity = new Map(times).set("child", meta(1020)).set("Main", meta(1020));
  const updated = show({ activity });
  assert.deepEqual(keys(updated.block.roots), ["Plan", "Notes", "Review"]);
  assert.equal(computeDescendantSummaries([updated.block], new Map()).get("Plan")?.totalCount, 2);
  activity.set("review", meta(1015));
  assert.deepEqual(keys(show({ activity }).block.roots), ["Plan", "Review", "Notes"], "no workspace-wide timestamp on Notes");
  assert.equal(DEFAULT_SIDEBAR_SETTINGS.sortMode, "last_prompt");
  assert.equal(DEFAULT_SIDEBAR_SETTINGS.projectSortMode, "manual");
  assert.deepEqual(keys(show({ mode: "last_prompt" }).block.roots), ["Review", "Plan", "Notes"]);
  const untouched = show({ saved: [] });
  assert.equal(untouched.block, untouched.forest);
});

test("a single initiator gets its workers back and a compact carrier becomes a real focusable agent", () => {
  const data = { ...input, agents: ["Plan", "worker", "child", "review"] };
  const { block, nodes, original } = show({ data, saved: ["Main", "Review"], pins: ["worker", "child"] });
  assert.deepEqual(keys(block.roots), ["review", "Plan"]);
  assert.deepEqual(keys(nodes.get("Plan")!.children), ["worker"]);
  assert.deepEqual(keys(nodes.get("worker")!.children), ["child"]);
  assert.equal(nodes.get("review")?.kind, "agent");
  assert.equal(focusSubtree([original], "review")[0]?.roots[0]?.kind, "agent");
  assert.equal(computeActivePath([block], "Review", null).activeNodeKey, "review");
  assert.equal(input.agentParent.get("worker"), "Plan");
  const linked = show({ data: { ...data, workspaceParentAgent: new Map([["Review", "Plan"]]) } });
  const lists = workspaceRows([linked.block], new Map(), () => false, () => false);
  assert.deepEqual(keys(lists.get("Plan")!.regular), ["worker", "Review"]);
  assert.deepEqual(sessionRowKeys(lists.get("Plan")!.regular), ["worker"], "menu moves exclude the shortcut just like dragging");
  assert.deepEqual(keys(linked.block.roots), ["Review", "Plan"], "a shortcut does not contribute activity");
});

test("a linked checkout and two workspaces sharing a path have independent choices, including No project", () => {
  for (const projectKey of ["project", noProjectKey("local")]) {
    const { react, mount } = createReact();
    const ref = (id: string) => ({ id, hostId: "local", key: key(id) });
    const workspaces = ["a", "b", "wt"].map(ref);
    const agents = workspaces.map(ws => ref(ws.id + "-chat"));
    const standalone = projectKey !== "project";
    const workspaceGroups = [
      { key: [standalone ? "" : "project", "-", "/repo"].join("\x1f"), items: workspaces.slice(0, 2) },
      { key: [standalone ? "" : "linked", "-", "/repo-wt"].join("\x1f"), items: workspaces.slice(2) },
    ];
    const agentGroups = agents.map((chat, i) => ({
      key: [workspaces[i]!.key, "-", "codex", i === 2 ? "/repo-wt" : "/repo"].join("\x1f"), items: [chat],
    }));
    const { useTreeData } = loadClient("client/sidebar/use-tree-data.ts", [], { react, modules: {
      "@getpaseo/plugin/client": {
        useWorkspaces: ({ orderBy }: { orderBy?: unknown }) => orderBy ? workspaces : workspaceGroups,
        useAgents: ({ orderBy }: { orderBy?: unknown }) => orderBy ? agents : agentGroups,
        useProjects: ({ groupBy }: { groupBy?: unknown }) => !groupBy || standalone ? [] : [
          { key: "/repo", items: [{ key: "project", hostId: "local" }] },
          { key: "/repo-wt", items: [{ key: "linked", hostId: "local" }] },
        ],
      },
      "../../shared/project-rpc": projectRpc, "../../shared/sidebar-perf": perf, "../../shared/tree": trees,
      "../../shared/workspace-tree": { buildWorkspaceTree }, "../tree/context": { ROOT: "-" },
    } });
    const linked = new Map([[projectRpc.worktreeKey("local", "/repo-wt"), { mainWorktreePath: "/repo" }]]);
    const { tree } = mount(() => useTreeData("local", linked, false), null).tree();
    assert.equal(tree.length, 1);
    const separate = separateWorkspaceKeys(tree, [key("b"), key("wt"), key("a", "other")], grouping, false, false);
    const block = projectWorkspaceChats(tree[0], separateChatRows(tree, separate), "last_activity", times, new Map(), group, {});
    const nodes = indexNodes([block]);
    assert.equal(block.projectKey, projectKey);
    assert.deepEqual(keys(block.roots), [key("a"), key("b-chat"), key("wt-chat")]);
    for (const id of ["b", "wt"]) {
      const row = nodes.get(key(id + "-chat"));
      assert.ok(row?.kind === "agent");
      assert.equal(row.panelWorkspace, key(id));
      assert.equal(row.separateWorkspace, key(id));
    }
  }
});

test("top and project pins, Inactive, filtering and focus temporarily retain the group", () => {
  const quiet = { ...grouping, isOlderRoot: (k: string) => k === "Main" };
  const saved = ["Main"];
  for (const options of [{ status: { ...grouping, isTopPinned: () => true } }, { pins: ["project:Main"] },
    { status: quiet }, { filtering: true }, { focused: true }]) {
    const fixed = show({ ...options, saved });
    assert.equal(fixed.block, fixed.forest);
    assert.ok(fixed.nodes.has("Main"));
    assert.equal(show({ saved }).nodes.has("Main"), false);
  }
  const idle = show({ status: quiet });
  assert.deepEqual(keys(partitionWorkspaceRoots(idle.block, quiet).inactive), ["Main"]);
  const active = show({ status: { ...quiet, workspaceStatus: new Map([["Main", [{ bucket: "running", count: 1 }]]]) } });
  assert.equal(active.nodes.has("Main"), false);
});

test("switching the main chat moves panel ownership once, even to a nested chat and back", () => {
  for (const [choice, expected] of [["Notes", "Notes"], ["child", "child"], ["review", "Plan"], ["", "Plan"]]) {
    const { block, nodes } = show({ chosen: choice ? { Main: choice } : {} });
    const owners = [...nodes.values()].filter(node => node.kind === "agent" && node.panelWorkspace === "Main");
    assert.deepEqual(keys(owners), [expected]);
    assert.equal(computeActivePath([block], "Main", null).activeNodeKey, expected);
  }
  const empty = buildWorkspaceTree({ ...input, agents: [] });
  for (const [documents, terminals] of [[["Main"], []], [[], ["Main"]]]) {
    const promoted = withWorkspacePanels(empty, new Set(documents), new Map(), new Set(terminals));
    assert.deepEqual(keys(promoted[0]!.roots), ["Main"]);
    assert.equal(separateWorkspaceKeys(promoted, ["Main"], grouping, false, false).size, 0);
    assert.equal(promoted[0]!.roots[0]!.kind, "workspace");
  }
});

test("a local pin neither outranks Review nor escapes pagination, and returns unless explicitly removed", () => {
  const pins = ["Plan", "child"];
  const { effective, block, nodes } = show({ pins });
  assert.equal(effective.size, 0);
  assert.deepEqual(keys(block.roots), ["Notes", "Review", "Plan"]);
  assert.equal(sessionBand(nodes.get("Plan"), true), "normal");
  assert.deepEqual(keys(capSessionNodes(block.roots, { threshold: 1, isLevelPinned: k => effective.has(k) }).visible), ["Notes"]);
  assert.deepEqual(keys(nodes.get("worker")!.children), ["child"]);
  const restored = show({ saved: [], pins });
  assert.deepEqual(keys(restored.nodes.get("Main")!.children), ["child", "Plan", "Notes"]);
  const unpinned = applySidebarAction({ ...EMPTY_COLLAPSE_STATE, levelPins: pins }, { type: "set-pins", keys: ["Plan"], pinned: false });
  assert.deepEqual(unpinned.levelPins, ["child"]);
  assert.deepEqual(keys(show({ saved: [], pins: unpinned.levelPins }).nodes.get("Main")!.children), ["child", "Notes", "Plan"]);
});

test("separating one workspace keeps a child workspace's own pins and workers", () => {
  const agent = (key: string, children: TreeNode[] = []) => ({ kind: "agent" as const, key, children });
  const group = (children: TreeNode[]): TreeNode => ({
    kind: "workspace", key: "Fix", agentKey: null, primaryAgentKey: "Test", children,
  });
  const block = (child: TreeNode): ProjectTree => ({ projectKey: "p", roots: [{
    kind: "workspace", key: "Main", agentKey: null, primaryAgentKey: "Plan",
    children: [{ ...agent("Plan", [child]), primary: true }, agent("Outline")],
  }] });
  const unpinned = block(group([agent("Test", [agent("Review")])]));
  const lifted = block(group([agent("Review"), agent("Test")]));
  const chats = separateChatRows([unpinned], new Set(["Main"]), [lifted]);
  for (const mode of ["last_activity", "last_prompt", "manual"] as const) {
    const result = projectWorkspaceChats(lifted, chats, mode, new Map([["Test", meta(42)]]),
      new Map([["Review", 1]]), "project:p", { Fix: ["Test", "Review"] });
    const nodes = indexNodes([result]);
    assert.deepEqual(keys(result.roots), ["Plan"]);
    assert.deepEqual(keys(nodes.get("Plan")!.children).sort(), ["Fix", "Outline"]);
    assert.deepEqual(keys(nodes.get("Fix")!.children), ["Review", "Test"]);
    assert.equal(nodes.get("Test")!.children.length, 0);
    assert.equal(nodes.get("Fix")!.kind, "workspace");
  }
});

test("editor, menu moves and desktop drags use the same normal band and retain hidden slots on regroup", () => {
  const orders = { [group]: ["Review", "missing", "Main", "pinned"] };
  const data = { ...input, workspaces: [...input.workspaces, "pinned"], agents: [...input.agents, "pinned-chat"],
    workspaceProject: new Map(input.workspaceProject).set("pinned", "project"),
    agentWorkspace: new Map(input.agentWorkspace).set("pinned-chat", "pinned") };
  const options = { data, orders, pins: ["project:pinned", "Plan"] };
  const { original, block, nodes, effective } = show({ ...options, mode: "manual" });
  const source: OrderSource = {
    forest: [block], originalTree: [original], baseOrder: ["project"], rootOf: k => k, rootGroup: () => group,
    hostOf: () => null, nodeOrders: () => orders, levelPinOrder: effective, movedPins: new Set(), levelPins: options.pins,
  };
  const level = orderRows(source, original)[0]!;
  assert.deepEqual(keys(block.roots), ["pinned", "Review", "Plan", "Notes"]);
  assert.deepEqual(level.pinned?.keys, ["pinned"]);
  assert.deepEqual(level.normal.keys, ["Review", "Plan", "Notes"]);
  const automatic = show(options);
  assert.deepEqual(orderRows({ ...source, forest: [automatic.block] }, original)[0]!.normal.keys, ["Notes", "Review", "Plan"]);
  const { input: channels, writes } = channelInput({
    rowSiblings: () => workspaceChatSlots(block.roots, orders[group]),
    visibleRows: () => sessionRowKeys(block.roots), rowBand: k => sessionBand(nodes.get(k), effective.has(k)),
  });
  const controls = createSidebarChannels(channels);
  const normal = rowBandGroup(group, "normal");
  assert.deepEqual(controls.placeOf(normal, "Plan"), { index: 1, last: 2 });
  assert.equal(controls.placeOf(normal, "pinned"), null);
  controls.moveItem(normal, "Plan", -1);
  const drag = mountDrag(controls.resolveChannel);
  drag.layout(normal, level.normal.keys);
  assert.equal(drag.drop(normal, "Plan", -35), true);
  const edited = collectAllOrderChanges(source, new Map([[group, ["Plan", "Review", "Notes"]]]));
  const expected = ["Plan", "missing", "Main", "Review", "Notes", "pinned"];
  assert.deepEqual(edited, { nodes: { [group]: expected } });
  assert.deepEqual(plain(writes), Array(2).fill(["saveRowOrder", group, expected]));
  assert.deepEqual(keys(show({ ...options, orders: edited.nodes, mode: "manual" }).block.roots), ["pinned", "Plan", "Review", "Notes"]);
  const regrouped = show({ ...options, orders: edited.nodes, mode: "manual", saved: [] });
  assert.deepEqual(keys(regrouped.block.roots), ["pinned", "Main", "Review"]);
  assert.deepEqual(workspaceChatSlots(original.roots, expected), expected);
  assert.equal(createSidebarChannels({ ...channels, canDragSessions: false }).canMove(normal), false);
});

test("archive lineage uses real agent parents and closed-branch eligibility follows the viewed chat", () => {
  const { block, nodes } = show({ pins: ["Plan"] });
  const status = new Map<string, AgentStatusEntry>([["worker", { bucket: "done", closed: true, activeTurn: false }],
    ["child", { bucket: "done", closed: true, activeTurn: false }]]);
  const partitions = partitionClosedSessions([block], { ...grouping, agentStatus: status });
  const review = protectViewedHistory(partitions, computeActivePath([block], "Main", "child"));
  assert.deepEqual(closedArchiveKeys(partitions.get("Plan")!), ["worker"]);
  assert.deepEqual(closedArchiveKeys(review.get("Plan")!), []);
  status.set("child", { bucket: "running", activeTurn: true });
  assert.equal(partitionClosedSessions([block], { ...grouping, agentStatus: status }).has("Plan"), false);
  const lineage = archiveLineage(input.agentParent, status);
  assert.equal(nodes.get("Plan")?.kind, "agent");
  assert.deepEqual(lineage.get("Plan"), { totalCount: 2, hasActiveDescendants: true });
  assert.equal(lineage.has("Notes"), false);
});

test("workspace ref choices survive concurrent changes, restart and whole-state writes by an older client", async () => {
  const dir = await mkdtemp(join(tmpdir(), "sidebar-chats-"));
  try {
    const file = join(dir, "state.json");
    const store = createSidebarStateStore(file);
    const set = (workspaceKey: string, separate = true) => store.update(async state => applySidebarAction(state,
      changeSidebarState.input.parse({ type: "set-workspace-chats", workspaceKey, separate })));
    const local = key("w"), remote = key("w", "remote");
    await Promise.all([set(local), set(remote), set(local)]);
    const old = setSidebarState.input.parse({ collapsedProjects: ["p"] });
    await store.write(old);
    const reloaded = await createSidebarStateStore(file).read();
    assert.deepEqual(reloaded.separateWorkspaces, [local, remote]);
    assert.deepEqual(reloaded.collapsedProjects, ["p"]);
    assert.equal(countCustomizedSettings({ ...DEFAULT_SIDEBAR_SETTINGS, ...reloaded }), 0);
    await set(local, false);
    assert.deepEqual((await store.read()).separateWorkspaces, [remote]);
    await store.write({ ...old, separateWorkspaces: [] });
    assert.deepEqual(await store.read(), old);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
