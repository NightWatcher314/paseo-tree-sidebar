import assert from "node:assert/strict";
import { test } from "node:test";
import * as closedSessions from "../shared/closed-sessions.ts";
import type { AgentStatusEntry } from "../shared/session-status.ts";
import { capSessionNodes } from "../shared/sidebar-logic.ts";
import type { TreeNode } from "../shared/tree.ts";
import type { ContextMenuItem } from "../client/sidebar/context-menu.tsx";
import { findAll, loadClient, typeName, type El } from "./helpers/client-sandbox.ts";

const { partitionClosedSessions, closedArchiveKeys, closedGroupKey, sameClosedPartition } = closedSessions;
const agent = (key: string, ...children: TreeNode[]): TreeNode => ({ kind: "agent", key, ownsWorkspace: false, children });
const closed = (lastActivityMs?: number): AgentStatusEntry => ({ bucket: "done", activeTurn: false, closed: true, lastActivityMs });
const protections = {
  isActive: (key: string) => key === "current",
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
  const partition = (isActive: (key: string) => boolean) =>
    partitionClosedSessions(blocks, { ...protections, agentStatus, isActive });
  const before = partition(() => false).get("root")!;
  const viewed = partition((key) => key === "current" || key === "branch");
  const during = viewed.get("root")!;
  assert.deepEqual(during.closed, before.closed);
  assert.deepEqual(during.regular, []);
  assert.equal(sameClosedPartition(before, during), false, "archive choices must update");
  assert.deepEqual(closedArchiveKeys(during), ["a", "b"]);
  assert.deepEqual(closedArchiveKeys(during, 20), ["a", "b"]);
  assert.deepEqual(closedArchiveKeys(viewed.get("branch")!), []);
  assert.deepEqual(closedArchiveKeys(partition(() => false).get("root")!), ["a", "branch", "b"]);
  agentStatus.set("current", { bucket: "running", activeTurn: true, closed: false });
  const resumed = partition(() => false).get("root")!;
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
    parentKey: "p", groupKey: closedGroupKey("p", true), open: false, depth: 1,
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
  assert.deepEqual(toggles, ["pin:closed:p"]);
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

test("closed groups are lazy, capped, separate from pins, and bypassed during search", () => {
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
  const groupCaps = new Map([["closed:parent", capped], ["pin:closed:parent", capped]]);
  const batches: string[] = [];
  const ctx = {
    pinnedScope: false, groupOpen, groupCaps,
    closedPartitions: new Map([["parent", { closed: list, regular: [] }]]),
    nodeOpen: new Map([["parent", true]]), agentWorkspace: new Map(), agentRefs: new Map(),
    lanes: new Map(), activeNodeChild: new Map(), workspaceTerminals: new Map(), settings: {},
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
  assert.equal(findAll(pinned, (el) => typeName(el) === "ChildRows").length, 0);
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
  groupOpen.set("pin:closed:parent", true);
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

test("range selection follows regular and closed caps, restores protected rows and searches all children", async () => {
  const logic = await import("../shared/sidebar-logic.ts");
  const perf = await import("../shared/sidebar-perf.ts");
  const { useSessionVisibility } = loadClient("client/sidebar/use-session-visibility.ts", [], {
    modules: {
      "../../shared/closed-sessions": closedSessions,
      "../../shared/sidebar-logic": logic,
      "../../shared/sidebar-perf": perf,
      "../../shared/sidebar-selection": await import("../shared/sidebar-selection.ts"),
      "../keyed-store": { useKeyedStore: (map: unknown) => map },
    },
  });
  const keys = ["a", "b", "c", "d", "e", "f", "current", "top", "withTask"];
  const root = agent("p", ...keys.map((k) => agent(k)));
  const blocks = [{ projectKey: "project", roots: [root] }];
  const agentStatus = new Map(keys.map((key) => [key, closed()]));
  const options = {
    displayBlocks: blocks, fullBlocks: blocks, settings: { maxVisibleSessions: 3, showPinnedSection: true, groupClosedSessions: true },
    batchLimits: new Map([["pin:closed:p", 6]]), activePath: logic.computeActivePath(blocks, null, "current"),
    agentStatus, descendantSummary: perf.computeDescendantSummaries(blocks, agentStatus),
    isOlderRoot: () => false, isChatProject: () => false, isProjectOpen: () => true,
    ...protections, pinnedWorkspaces: [], backgroundWorkMap: new Map([["withTask", true]]),
    collapse: { isNodeOpen: () => true, isGroupOpen: () => false },
  };
  const folded = useSessionVisibility(options);
  const visible = ["p", "top", "withTask"];
  assert.deepEqual(folded.visibleRowKeys, visible);
  assert.equal(folded.groupCapsStore.get("pin:closed:p").visible.length, 7);
  const ungrouped = useSessionVisibility({ ...options, settings: { ...options.settings, groupClosedSessions: false } });
  assert.equal(ungrouped.closedStore.size, 0);
  assert.equal(ungrouped.groupCapsStore.has("pin:closed:p"), false);
  assert.deepEqual(ungrouped.visibleRowKeys, ["p", "a", "b", "c", "current"]);
  assert.equal(ungrouped.groupCapsStore.get("node:p").hiddenCount, 5);
  assert.equal(ungrouped.groupCapsStore.get("pin:node:p").hiddenCount, 5);
  const expanded = useSessionVisibility({
    ...options, collapse: { ...options.collapse, isGroupOpen: (key: string) => key === "closed:p" },
  });
  assert.deepEqual(expanded.visibleRowKeys, [...visible, "a", "b", "c", "current"]);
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
