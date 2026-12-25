import assert from "node:assert/strict";
import { test } from "node:test";
import * as closedSessions from "../shared/closed-sessions.ts";
import type { AgentStatusEntry } from "../shared/session-status.ts";
import { capSessionNodes, computeActivePath } from "../shared/sidebar-logic.ts";
import type { TreeNode } from "../shared/tree.ts";
import type { ContextMenuItem } from "../client/sidebar/context-menu.tsx";
import { findAll, loadClient, typeName, type El } from "./helpers/client-sandbox.ts";

const { partitionClosedSessions, closedArchiveKeys, closedGroupKey, sameClosedPartition } = closedSessions;
const agent = (key: string, ...children: TreeNode[]): TreeNode => ({ kind: "agent", key, children });
const closed = (lastActivityMs?: number): AgentStatusEntry => ({ bucket: "done", activeTurn: false, closed: true, lastActivityMs });
const protections = {
  isLevelPinned: (key: string) => key === "level",
  isTopPinned: (key: string) => key === "top",
  isProtected: (node: TreeNode) => node.key === "terminal",
};

test("only fully closed child branches are grouped, preserving sibling order and every protected path", () => {
  const status = new Map<string, AgentStatusEntry>([
    ["a", closed(10)], ["b", closed(12)], ["idle", { bucket: "done", activeTurn: false }],
    ["active", { ...closed(), activeTurn: true }], ["permission", { ...closed(), pendingPermission: true }],
    ...(["waiting", "running", "needs_input", "failed", "attention"] as const)
      .map((bucket) => [bucket, { ...closed(), bucket }] as const),
    ...["level", "top", "terminal"].map((key) => [key, closed()] as const),
  ]);
  const protectedChildren = [...status.keys()].slice(2).concat("unknown").map((key) => {
    const branch = "parent-" + key;
    status.set(branch, closed());
    return agent(branch, agent(key));
  });
  const empty: TreeNode = { kind: "workspace", key: "empty", agentKey: null, children: [] };
  const parent = agent("parent", agent("b"), ...protectedChildren, empty, agent("a"));
  const blocks = [{ projectKey: "project", roots: [parent] }];
  const groups = partitionClosedSessions(blocks, { agentStatus: status, ...protections });
  assert.equal(groups.size, 1);
  const partition = groups.get("parent")!;
  assert.deepEqual(partition.regular, [...protectedChildren, empty]);
  assert.deepEqual(closedArchiveKeys(partition), ["b", "a"]);
  assert.equal(sameClosedPartition(partition, partitionClosedSessions(blocks, { agentStatus: status, ...protections }).get("parent")!), true);
  assert.equal(sameClosedPartition(partition, { ...partition, lastActivityMs: [14, 10] }), false);
  assert.equal(sameClosedPartition(partition, { ...partition, closed: [...partition.closed].reverse() }), false);
  assert.equal(sameClosedPartition(partition, { ...partition, regular: [...partition.regular].reverse() }), false);
});

test("viewing a closed descendant preserves branch order but protects the path until focus moves", () => {
  const root = agent("root", agent("a"), agent("branch", agent("current")), agent("b"));
  const blocks = [{ projectKey: "p", roots: [root] }];
  const agentStatus = new Map(["a", "branch", "current", "b"].map((k) => [k, closed(10)]));
  const partition = () => partitionClosedSessions(blocks, { ...protections, agentStatus });
  const initial = partition();
  const before = initial.get("root")!;
  const viewed = closedSessions.protectViewedHistory(initial, computeActivePath(blocks, null, "current"));
  assert.equal(viewed.get("root")!.closed, before.closed);
  const during = viewed.get("root")!;
  assert.deepEqual(during.closed, before.closed);
  assert.deepEqual(during.regular, []);
  assert.equal(sameClosedPartition(before, during), false, "archive choices must update");
  assert.deepEqual(closedArchiveKeys(during), ["a", "b"]);
  assert.deepEqual(closedArchiveKeys(during, 20), ["a", "b"]);
  assert.deepEqual(closedArchiveKeys(viewed.get("branch")!), []);
  assert.deepEqual(closedArchiveKeys(partition().get("root")!), ["a", "branch", "b"]);
  agentStatus.set("current", { bucket: "running", activeTurn: true, closed: false });
  const resumed = partition().get("root")!;
  assert.deepEqual(resumed.regular.map((node) => node.key), ["branch"]);
  assert.deepEqual(resumed.closed.map((node) => node.key), ["a", "b"]);
});

test("archive cutoffs use the latest activity in a subtree and exclude unknown dates", () => {
  const root = agent("root", agent("old", agent("recent")), agent("unknown", agent("undated")), agent("older"));
  const agentStatus = new Map([["old", closed(10)], ["recent", closed(50)], ["unknown", closed(12)],
    ["undated", closed()], ["older", closed(8)]]);
  const groups = partitionClosedSessions([{ projectKey: "p", roots: [root] }], { agentStatus, ...protections });
  assert.deepEqual(closedArchiveKeys(groups.get("root")!, 50), ["older"]);
  assert.deepEqual(closedArchiveKeys(groups.get("root")!, 51), ["old", "older"]);
  assert.deepEqual(closedArchiveKeys(groups.get("root")!), ["old", "unknown", "older"]);
  assert.deepEqual(closedArchiveKeys(groups.get("old")!), ["recent"]);
  agentStatus.set("recent", { ...closed(50), closed: false });
  const resumed = partitionClosedSessions([{ projectKey: "p", roots: [root] }], { agentStatus, ...protections });
  assert.deepEqual(closedArchiveKeys(resumed.get("root")!), ["unknown", "older"]);
  assert.equal(resumed.has("old"), false);
});

test("opening the menu and toggling the group never archive; a range requests confirmation for its matching rows", () => {
  const day = 86_400_000;
  const now = 50 * day;
  const { ClosedGroupRow } = loadClient("client/tree/closed-group-row.tsx", [], {
    modules: {
      "../../shared/closed-sessions": closedSessions,
      "@getpaseo/plugin/client": { useTranslation: () => ({ t: (key: string) => key }) },
      "./context": { DAY_MS: day },
      "./row": { Row: "Row", Glyph: "Glyph", titleStyle: () => ({}) },
    },
    globals: { Date: { now: () => now } },
  });
  const requests: unknown[] = [];
  const toggles: string[] = [];
  let items: readonly ContextMenuItem[] = [];
  const props = {
    parentKey: "p", groupKey: closedGroupKey("p"), open: false, depth: 1,
    partition: { regular: [], closed: [agent("a"), agent("b"), agent("c")], lastActivityMs: [now - 8 * day, now - 2 * day, Infinity] },
    ctx: {
      g: {}, p: {}, pinnedScope: true,
      toggleGroup: (key: string) => toggles.push(key),
      openContextMenu: (_title: string, _x: number, _y: number, menu: readonly ContextMenuItem[]) => { items = menu; },
      archiveClosedRows: (...args: unknown[]) => requests.push(args),
    },
  };
  const row = ClosedGroupRow(props);
  row.props.onPress();
  assert.deepEqual(toggles, ["closed:p"]);
  row.props.onLongPress();
  assert.equal(requests.length, 0);
  assert.equal(items.length, 4);
  assert.equal(items[2]!.disabled, true);
  items[1]!.onPress();
  assert.deepEqual(requests, [[["a"], "p", now - 7 * day]]);
  row.props.onContextMenu(35, 22);
  items[3]!.onPress();
  assert.deepEqual(requests[1], [["a", "b", "c"], "p", undefined]);
  const selecting = ClosedGroupRow({ ...props, ctx: { ...props.ctx, selectionActive: true } });
  assert.equal(selecting.props.onContextMenu, undefined);
});

test("closed groups are lazy, capped, shared with pins, and bypassed during search", () => {
  const { Node } = loadClient("client/tree/node.tsx", [], {
    modules: {
      "../../shared/closed-sessions": closedSessions,
      "../keyed-store": { useKeyed: (store: Map<string, unknown>, key: string) => key ? store.get(key) : undefined },
      "./context": { TrailContext: { Provider: "Trail" }, DragTargetContext: { Provider: "Drag" } },
      "./row": { DragItem: "DragItem" },
      "./batch-row": { SessionBatchRow: "Batch" },
      "./closed-group-row": { ClosedGroupRow: "ClosedGroupRow" },
      "./running": { useRunning: () => [], runningFoldKeys: () => ({}) },
      "./terminal-rows": { NO_TERMINAL_ITEMS: [] },
      "../../shared/running-items": { runningOpenByDefault: () => false, capEntries: () => ({ visible: [], hidden: 0 }) },
    },
  });
  const list = Array.from({ length: 85 }, (_, i) => agent(String(i)));
  const node = agent("parent", ...list);
  const capped = capSessionNodes(list, { threshold: 5 });
  const groupOpen = new Map<string, boolean>();
  const groupCaps = new Map([["closed:parent", capped]]);
  const batches: string[] = [];
  const ctx = {
    pinnedScope: false, groupOpen, groupCaps,
    closedPartitions: new Map([["parent", { closed: list, regular: [] }]]),
    nodeOpen: new Map([["parent", true]]), agentWorkspace: new Map(), agentRefs: new Map(),
    lanes: new Map(), activeNodeChild: new Map(), workspaceTerminals: new Map(), settings: {}, levelPinned: new Map(),
    g: { slotX: () => 0 }, expandGroupBatch: (key: string) => batches.push(key),
  };
  const root = (pinnedScope = false, filtering = false) =>
    Node({ node, group: "root", depth: 0, place: null, trailContinues: [], trailLast: true, ctx: { ...ctx, pinnedScope, filtering } });
  const render = (tree: unknown, name: string) => {
    const el = findAll(tree, (e) => typeName(e) === name)[0]!;
    return (el.type as (props: El["props"]) => unknown)(el.props);
  };
  const folded = render(root(), "ClosedGroup");
  assert.equal(findAll(folded, (el) => typeName(el) === "ChildRows").length, 0);
  groupOpen.set("closed:parent", true);
  const pinned = render(root(true), "ClosedGroup");
  assert.equal(findAll(pinned, (el) => typeName(el) === "ChildRows").length, 1, "the pinned copy opens with it");
  const rows = render(render(root(), "ClosedGroup"), "ChildRows");
  assert.equal(findAll(rows, (el) => el.type === Node).length, 5);
  const { titleStyle } = loadClient("client/tree/row.tsx");
  const palette = { foreground: "#222", muted: "#777" };
  const firstTitle = (tree: unknown) => ({ ...findAll(tree, (el) => el.type === Node)[0]!.props.ctx, p: palette });
  const closedCtx = firstTitle(rows);
  assert.equal(titleStyle(closedCtx, false).color, palette.muted);
  assert.equal(titleStyle(closedCtx, false).opacity, 0.78, "match the Closed header's muted color");
  assert.equal(titleStyle(closedCtx, true).opacity, 1);
  assert.equal(titleStyle(closedCtx, true).color, palette.foreground, "hover restores contrast");
  assert.equal(titleStyle(closedCtx, true, true).color, palette.foreground);
  const pinnedRows = render(render(root(true), "ClosedGroup"), "ChildRows");
  assert.equal(titleStyle(firstTitle(pinnedRows), false).color, palette.muted);
  const batch = findAll(rows, (el) => el.type === "Batch")[0]!;
  assert.equal(batch.props.hiddenCount, 80);
  batch.props.onExpand();
  assert.deepEqual(batches, ["closed:parent"]);
  groupCaps.set("node:parent", capped);
  const filtered = root(false, true);
  assert.equal(findAll(filtered, (el) => typeName(el) === "ClosedGroup").length, 0);
  const searchRows = render(filtered, "ChildRows");
  assert.equal(findAll(searchRows, (el) => el.type === Node).length, 5);
  assert.equal(titleStyle(firstTitle(searchRows), false).color, palette.foreground, "search leaves the group");
});

test("dispatch history requires a known, entirely closed destination without pending or background work", () => {
  const target: TreeNode = { kind: "workspace", key: "target", agentKey: null,
    children: [agent("a", agent("b")), agent("c")] };
  const states = new Map(["a", "b", "c"].map(key => [key, closed()]));
  const ended = (work = new Map<string, number>()) => closedSessions.dispatchEnded(target, states, work);
  assert.equal(ended(), true);
  assert.equal(ended(new Map([["c", 1]])), false);
  for (const state of [{ ...closed(), pendingPermission: true }, { ...closed(), activeTurn: true },
    { ...closed(), closed: false }, { ...closed(), bucket: "failed" as const }]) {
    states.set("b", state);
    assert.equal(ended(), false);
  }
  states.delete("b");
  assert.equal(ended(), false);
  assert.equal(closedSessions.dispatchEnded({ ...target, children: [] }, states, new Map()), false);
});

test("workspace titles absorb the direct main chat without swallowing explicit pins or nested branches", () => {
  const node = { kind: "workspace", key: "w", agentKey: null, primaryAgentKey: "a",
    children: [agent("a"), agent("b")] } as const;
  const project = (root: TreeNode, pinned = false) => closedSessions.workspaceRows(
    [{ projectKey: "p", roots: [root] }], new Map(), () => pinned, () => false).get("w");
  assert.equal(project(node)?.mergedMain, "a");
  assert.deepEqual(project(node)?.regular, [agent("b")]);
  assert.equal(project(node, true), undefined);
  assert.equal(project({ ...node, children: [agent("a", agent("c")), agent("b")] }), undefined);
  assert.deepEqual(project({ ...node, primaryAgentKey: "b" })?.regular, [agent("a")]);
  assert.equal(node.children.length, 2);
});

test("range selection follows regular and closed caps, restores protected rows and searches all children", async () => {
  const logic = await import("../shared/sidebar-logic.ts");
  const perf = await import("../shared/sidebar-perf.ts");
  const { useSessionVisibility } = loadClient("client/sidebar/use-session-visibility.ts", [], {
    modules: {
      "../../shared/closed-sessions": closedSessions,
      "../../shared/sidebar-logic": logic,
      "../../shared/sidebar-perf": perf,
      "../../shared/sidebar-selection": await import("../shared/sidebar-selection.ts"),
      "../../shared/project-order": await import("../shared/project-order.ts"),
      "../keyed-store": { useKeyedStore: (map: unknown) => map },
    },
  });
  const keys = ["a", "b", "c", "d", "e", "f", "current", "top", "withTask"];
  const root = agent("p", ...keys.map((k) => agent(k)));
  const blocks = [{ projectKey: "project", roots: [root] }];
  const agentStatus = new Map(keys.map((key) => [key, closed()]));
  const options = {
    displayBlocks: blocks, fullBlocks: blocks, settings: { maxVisibleSessions: 3, showPinnedSection: true, groupClosedSessions: true },
    batchLimits: new Map(), activePath: logic.computeActivePath(blocks, null, "current"),
    grouping: {
      agentStatus, workspaceStatus: new Map(), descendantSummary: perf.computeDescendantSummaries(blocks, agentStatus),
      isOlderRoot: () => false, isChatProject: () => false, ...protections,
    },
    isProjectOpen: () => true, archiveBranches: new Map(), backgroundWorkMap: new Map([["withTask", true]]),
    collapse: { isNodeOpen: () => true, isGroupOpen: () => false },
  };
  const targets = ["busy", "end", "panel", "terminal", "top", "missing", "failed"];
  const source: TreeNode = { kind: "workspace", key: "source", primaryAgentKey: "lead", agentKey: null,
    children: [{ kind: "agent", key: "lead", primary: true, children: [] }, agent("a")], linkedWorkspaces: targets };
  const dispatchBlocks = [{ projectKey: "p", roots: [source] }];
  const dispatch = {
    ...options, fullBlocks: dispatchBlocks, displayBlocks: dispatchBlocks,
    nodeByKey: new Map(targets.slice(0, -2).map(key => [key, { kind: "workspace", key, agentKey: "b", children: [] }])),
    grouping: { ...options.grouping,
      workspaceStatus: new Map([["busy", [{ bucket: "running", count: 1 }]], ["failed", [{ bucket: "failed", count: 1 }]]]),
    },
    occupied: new Set(["terminal"]), openTabWorkspaceKeys: new Set(["panel"]),
    collapse: { ...options.collapse, isGroupOpen: () => true },
  };
  const links = useSessionVisibility(dispatch);
  const visited = useSessionVisibility({ ...dispatch, activePath: { activeNodeKey: "end", ancestorNodes: new Set() } });
  assert.deepEqual(visited.closedStore.get("source").closed.map((n: TreeNode) => n.key), ["a", "end"],
    "opening a finished dispatch leaves its shortcut in Closed");
  const projection = links.closedStore.get("source");
  assert.deepEqual(projection.closed.map((row: TreeNode) => row.key), ["a", "end"]);
  assert.deepEqual(closedArchiveKeys(projection), ["a"], "foreign workspaces cannot be archived from a shortcut");
  assert.deepEqual(links.visibleRowKeys, ["source", "a"], "range selection never crosses dispatches");
  const visibleLinks = links.groupCapsStore.get("node:source");
  assert.equal(visibleLinks.hiddenCount, 2);
  assert.ok(visibleLinks.visible.some((n: TreeNode) => n.key === "failed"), "urgent dispatch bypasses the cap");
  const flat = useSessionVisibility({ ...dispatch, settings: { ...dispatch.settings, groupClosedSessions: false } });
  assert.equal(flat.closedStore.get("source").closed.length, 0);
  assert.equal(flat.closedStore.get("source").regular.length, targets.length + 1);
  assert.deepEqual(useSessionVisibility({ ...dispatch, filtering: true }).visibleRowKeys, ["source", "lead", "a"]);
  const empty: TreeNode = { kind: "workspace", key: "empty", agentKey: null, children: [] };
  const emptyRows = useSessionVisibility({
    ...options, displayBlocks: [{ projectKey: "p", roots: [], idle: ["current", "level", "top", "quiet"]
      .map((key) => ({ ...empty, key })) }],
  }).projectPartitionsStore.get("p");
  assert.deepEqual([...emptyRows.activeRoots].map(n => n.key), ["level", "top"]);
  assert.deepEqual([...emptyRows.inactive].map(n => n.key), ["current", "quiet"]);
  const mixedInactive = useSessionVisibility({
    ...options, displayBlocks: [{ projectKey: "p", roots: [agent("old")], idle: [empty] }],
    manualOrders: { "idle:p": ["empty", "old"] },
    grouping: { ...options.grouping, isOlderRoot: () => true },
    collapse: { ...options.collapse, isGroupOpen: (key: string) => key === "idle:p" },
  });
  assert.deepEqual([...mixedInactive.visibleRowKeys], ["empty", "old"], "inactive drag order is read before capping and selection");
  const statuses = new Map<string, AgentStatusEntry>([
    ["question", { bucket: "needs_input", activeTurn: false }],
    ["waiting", { bucket: "waiting", activeTurn: false }],
    ["failed", { bucket: "failed", activeTurn: false }],
    ["running", { bucket: "running", activeTurn: true }],
    ["unread", { bucket: "attention", activeTurn: false }],
  ]);
  const rows: TreeNode[] = [...statuses.keys(), "quiet"].map((key) => ({
    kind: "workspace", key: "w-" + key, agentKey: null, primaryAgentKey: key, children: [agent(key)],
  }));
  const old = [{ projectKey: "p", roots: rows, idle: [empty] }];
  const guarded = useSessionVisibility({
    ...options, displayBlocks: old, fullBlocks: old,
    grouping: {
      ...options.grouping, agentStatus: statuses, descendantSummary: perf.computeDescendantSummaries(old, statuses),
      workspaceStatus: new Map([["empty", [{ bucket: "running", count: 1 }]]]), isOlderRoot: () => true,
    },
  });
  const part = guarded.projectPartitionsStore.get("p");
  assert.deepEqual([...part.inactive], [rows.at(-1)], "only an old, quiet workspace is safe for Inactive");
  assert.deepEqual([...part.activeRoots], [...rows.slice(0, -1), empty]);
  assert.ok(guarded.visibleRowKeys.includes("empty"), "a cold-start native indicator survives capping");
  const chosen = useSessionVisibility({ ...options, mainChats: new Map([["w", "f"]]) });
  assert.ok(chosen.visibleRowKeys.includes("f"), "the chosen main chat is visible even when its runtime is closed");
  assert.equal(chosen.closedStore.get("p").closed.some((row: TreeNode) => row.key === "f"), false,
    "the chosen main chat cannot be archived by the Closed group");
  const dormant = useSessionVisibility({ ...options, isSavedLevelPinned: (key: string) => key === "f" });
  assert.equal(closedArchiveKeys(dormant.closedStore.get("p")).includes("f"), false,
    "a saved workspace pin still protects a closed branch while its display priority is suspended");
  const folded = useSessionVisibility(options);
  const visible = ["p", "top", "withTask"];
  assert.deepEqual(folded.visibleRowKeys, visible);
  assert.equal(folded.groupCapsStore.has("pin:closed:p"), false, "a pin never allocates a second page");
  const ungrouped = useSessionVisibility({ ...options, settings: { ...options.settings, groupClosedSessions: false } });
  assert.equal(ungrouped.closedStore.size, 0);
  assert.equal(ungrouped.groupCapsStore.has("pin:closed:p"), false);
  assert.deepEqual(ungrouped.visibleRowKeys, ["p", "a", "b", "c", "current"]);
  assert.equal(ungrouped.groupCapsStore.get("node:p").hiddenCount, 5);
  const expanded = useSessionVisibility({
    ...options, collapse: { ...options.collapse, isGroupOpen: (key: string) => key === "closed:p" },
  });
  assert.deepEqual(expanded.visibleRowKeys, [...visible, "a", "b", "c", "current"]);
  // Selection must use the page shared with the pin, skip collapsed groups and never
  // select an optional project mirror twice.
  const pinned = useSessionVisibility({
    ...options,
    visiblePins: {
      sections: [
        { group: { id: "collapsed", collapsed: true }, members: [{ node: agent("invisible") }] },
        { group: { id: "g" }, members: ["1", "2", "3", "4", "5"].map((key) => ({ node: agent(key) })) },
      ],
      loose: [{ node: root }],
    },
    batchLimits: new Map([["closed:p", 6]]),
    collapse: { ...options.collapse, isGroupOpen: (key: string) => key === "closed:p" },
  });
  assert.equal(pinned.groupCapsStore.has("pin:closed:p"), false);
  assert.equal(pinned.groupCapsStore.get("closed:p").visible.length, 7);
  assert.deepEqual([...pinned.visibleRowKeys], ["1", "2", "3", ...visible, "a", "b", "c", "d", "e", "f", "current"]);
  const browse = (key: string | null) => useSessionVisibility({
    ...options,
    activePath: logic.computeActivePath(blocks, null, key),
    collapse: { ...options.collapse, isGroupOpen: () => true },
  });
  assert.deepEqual(browse("b").visibleRowKeys, browse(null).visibleRowKeys, "clicking a visible row keeps its position");
  assert.deepEqual(closedArchiveKeys(browse("b").closedStore.get("p")), ["a", "c", "d", "e", "f", "current"]);
  assert.deepEqual(useSessionVisibility({ ...options, focused: true }).visibleRowKeys, visible);
  assert.deepEqual(useSessionVisibility({ ...options, filtering: true }).visibleRowKeys, ["p", ...keys]);
});
