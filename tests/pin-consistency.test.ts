// A workspace keeps its fold and page state as it moves between the project and the sidebar.
import assert from "node:assert/strict";
import { test } from "node:test";
import { createKeyedStore } from "../client/keyed-store.ts";
import * as closedSessions from "../shared/closed-sessions.ts";
import * as logic from "../shared/sidebar-logic.ts";
import * as perf from "../shared/sidebar-perf.ts";
import * as runningItems from "../shared/running-items.ts";
import * as selection from "../shared/sidebar-selection.ts";
import * as projectOrder from "../shared/project-order.ts";
import type { AgentStatusEntry } from "../shared/session-status.ts";
import { EMPTY_COLLAPSE_STATE, isGroupOpen, isNodeExplicitlyOpen, normalizeCollapseState, setNodeOpenState, setScopedPins } from "../shared/sidebar-state.ts";
import { hoistLevelPins, indexNodes, type TreeNode } from "../shared/tree.ts";
import { levelPinRanks, withoutTopPins } from "../shared/workspace-tree.ts";
import { buildPinLayout, pinnedWorkspaceKeys } from "../shared/pin-layout.ts";
import { sidebarSettingsSchema } from "../shared/sidebar-settings.ts";
import { findAll, loadClient, typeName, type El } from "./helpers/client-sandbox.ts";

type Any = any; // eslint-disable-line @typescript-eslint/no-explicit-any

const agent = (key: string, ...children: TreeNode[]): TreeNode => ({ kind: "agent", key, children });
const subagent = (id: string): runningItems.RunningEntry => ({
  type: "subagent", key: `sub:${id}`, depth: 0,
  subagent: { id, status: "running", createdAt: id } as runningItems.ProviderSubagent,
});
const mapStore = { useKeyed: (store: Map<string, unknown>, key: string) => key ? store.get(key) : undefined };

/** Move a workspace through the real pin layout, visibility hook and row components. */
function sidebar() {
  const { runningFoldKeys } = loadClient("client/tree/running.tsx");
  assert.deepEqual({ ...runningFoldKeys("a") }, { opened: "run:a:open", closed: "run:a:closed" });
  const work = new Map<string, runningItems.RunningEntry[]>([
    ["main", [subagent("m1"), subagent("m2")]],
    ["a", ["1", "2", "3", "4", "5"].map(subagent)],
  ]);
  const subscriptions: string[] = [];
  const { Node, PinnedTreeRow } = loadClient("client/tree/node.tsx", [], {
    modules: {
      "../../shared/closed-sessions": closedSessions,
      "../../shared/sidebar-logic": logic,
      "../../shared/running-items": runningItems,
      "../keyed-store": { ...mapStore, createKeyedStore, EMPTY_KEYED_STORE: new Map() },
      "./context": {
        EMPTY_LAST_TRAIL: { continues: [], last: true }, NO_NODES: [], PINNED_GROUP: "pinned",
        TrailContext: { Provider: "Trail" }, DragTargetContext: { Provider: "Drag" },
      },
      "./row": { DragItem: "DragItem" },
      "./batch-row": { SessionBatchRow: "Batch" },
      "./closed-group-row": { ClosedGroupRow: "ClosedGroupRow" },
      "./running": {
        runningFoldKeys, RunningRow: "RunningRow", RunningMoreRow: "RunningMoreRow",
        useRunning: (ref: { key: string } | null) => {
          if (ref) subscriptions.push(ref.key);
          return (ref && work.get(ref.key)) || [];
        },
      },
      "./session-rows": { WorkspaceRow: "WorkspaceRow", AgentRow: "AgentRow" },
      "./terminal-rows": { NO_TERMINAL_ITEMS: [] },
      "./workspace-tab-rows": { WorkspacePanels: "WorkspacePanels" },
    },
  });
  const { useSessionVisibility } = loadClient("client/sidebar/use-session-visibility.ts", [], {
    modules: {
      "../../shared/closed-sessions": closedSessions,
      "../../shared/sidebar-logic": logic,
      "../../shared/sidebar-perf": perf,
      "../../shared/sidebar-selection": selection,
      "../../shared/project-order": projectOrder,
      "../keyed-store": { useKeyedStore: (map: unknown) => map },
    },
  });

  const open = ["a", "b", "c", "d", "main"];
  const ended = ["x1", "x2", "x3", "x4", "x5"];
  const workspace: TreeNode = {
    kind: "workspace", key: "w", agentKey: null, primaryAgentKey: "main", multipleRoots: true,
    children: [...open, ...ended].map((key) => agent(key)),
  };
  const blocks = [{ projectKey: "project", roots: [workspace] }];
  const agentStatus = new Map<string, AgentStatusEntry>([
    ...open.map((key) => [key, { bucket: "done", activeTurn: false }] as const),
    ...ended.map((key) => [key, { bucket: "done", activeTurn: false, closed: true, lastActivityMs: 1 }] as const),
  ]);
  const settings = {
    maxVisibleSessions: 3, maxRunningRows: 3, sortMode: "last_activity", groupClosedSessions: true,
    showPinnedSection: true, terminalDisplay: "rows", keepActiveVisibleWhenCollapsed: false,
  };
  let state = EMPTY_COLLAPSE_STATE;
  let limits: ReadonlyMap<string, number> = new Map();
  const groupOpen = { get: (key: string) => isGroupOpen(key, state) };
  const listPages = new Map<string, number>();
  const visibility = (pinned: boolean) => {
    const top = new Set(pinned ? ["w"] : []);
    const nodes = indexNodes(blocks);
    return useSessionVisibility({
      displayBlocks: withoutTopPins(blocks, top), fullBlocks: blocks, nodeByKey: nodes,
      visiblePins: buildPinLayout([], top, nodes),
      occupied: new Set(), openTabWorkspaceKeys: new Set(), filtering: false, focused: false, settings,
      batchLimits: limits,
      setBatchLimits: (update: (prev: ReadonlyMap<string, number>) => ReadonlyMap<string, number>) => { limits = update(limits); },
      activePath: logic.computeActivePath(blocks, null, null),
      grouping: {
        agentStatus, workspaceStatus: new Map(), descendantSummary: perf.computeDescendantSummaries(blocks, agentStatus),
        isOlderRoot: () => false, isChatProject: () => false, isLevelPinned: () => false, isTopPinned: (key: string) => top.has(key),
      },
      isProjectOpen: () => true, archiveBranches: new Map(), backgroundWorkMap: new Map(),
      collapse: { isNodeOpen: () => true, isGroupOpen: (key: string) => isGroupOpen(key, state) },
    });
  };

  /** Calls every component down to the stubbed rows. */
  const expand = (tree: Any): Any => {
    if (Array.isArray(tree)) return tree.map(expand);
    if (!tree || typeof tree !== "object" || !("props" in tree)) return tree;
    if (typeof tree.type === "function") return expand(tree.type(tree.props));
    return { ...tree, props: { ...tree.props, children: expand(tree.props.children) } };
  };
  const render = (pinned: boolean) => {
    const rows = visibility(pinned);
    assert.equal(rows.visibleRowKeys.filter((key: string) => key === "w").length, 1);
    const ctx = {
      pinnedScope: pinned, settings, g: { slotX: () => 0 }, filtering: false,
      nodeOpen: new Map([["w", true]]), activeNodeChild: new Map(), lanes: new Map(), levelPinned: new Map(),
      groupCaps: rows.groupCapsStore, closedPartitions: rows.closedStore, groupOpen, listPages,
      setListPage: (key: string, value: number) => { listPages.set(key, value); },
      agentWorkspace: new Map(), agentRefs: new Map([...open, ...ended].map((key) => [key, { key }])),
      workspaceTerminals: new Map(), focusedTerminal: new Map(), activeRow: new Map(), focusedSubagentEntry: new Map(),
      workspaceTabs: new Map([["w", { items: [{ id: "tab" }], focusedTabId: null }]]),
      toggleGroup: (key: string) => {
        const expandedNodes = isGroupOpen(key, state) ? state.expandedNodes.filter((k) => k !== key) : [...state.expandedNodes, key];
        state = { ...state, expandedNodes };
      },
      toggleNode: () => {},
      expandGroupBatch: rows.expandGroupBatch, collapseGroupBatch: rows.collapseGroupBatch,
    };
    subscriptions.length = 0;
    const tree = expand(pinned
      ? PinnedTreeRow({ node: workspace, ctx })
      : Node({ node: workspace, group: "project", depth: 0, trailContinues: [], trailLast: true, ctx }));
    return { tree, subscriptions: [...subscriptions], selectable: [...rows.visibleRowKeys] };
  };
  /** What a reader sees: every row in order with its counts, fold state and overflow. */
  const seen = (pinned: boolean) => {
    const { tree, subscriptions: subscribed } = render(pinned);
    const rows = findAll(tree, (el) => typeof el.type === "string" && el.type !== "DragItem" && el.type !== "Trail" && el.type !== "Drag")
      .map((el) => {
        const { props } = el;
        switch (typeName(el)) {
          case "WorkspaceRow":
          case "AgentRow":
            return {
              row: props.node.key, open: props.open, mainVisible: props.mainVisible, mergedMain: props.mergedMain,
              tasks: props.runningBadge?.count ?? 0, active: props.runningBadge?.active ?? 0,
              tasksOpen: props.runningBadge?.open ?? null, panels: props.runningBadge?.tabCount ?? 0,
            };
          case "RunningRow": return { task: props.entry.key };
          case "RunningMoreRow": return { moreTasks: props.hidden };
          case "Batch": return { more: props.hiddenCount, canCollapse: props.canCollapse };
          case "ClosedGroupRow": return { closed: props.partition.closed.length, open: props.open };
          case "WorkspacePanels": return { panelGroup: props.tabs.length, open: props.open };
          default: return { unknown: typeName(el) };
        }
      });
    return { rows, subscribed };
  };
  const find = (pinned: boolean, name: string, match: (el: El) => boolean = () => true) =>
    findAll(render(pinned).tree, (el) => typeName(el) === name && match(el))[0]!;
  return { seen, find, render };
}

const keys = (view: { rows: readonly Record<string, unknown>[] }) => view.rows.flatMap((row) => typeof row.row === "string" ? [row.row] : []);
const title = (view: { rows: readonly Record<string, unknown>[] }) => view.rows.find((row) => row.row === "w")!;

test("sidebar placement overrides project pins without consuming their slot or retaining a second row", () => {
  const settings = sidebarSettingsSchema.parse({ pinnedLeaveProject: false, showPinnedSection: true });
  assert.equal("pinnedLeaveProject" in settings, false);
  const folded = setNodeOpenState(EMPTY_COLLAPSE_STATE, "a", false, false);
  const state = setScopedPins(folded, ["project:b", "project:a", "project:c", "ws:a"], true);
  const project = (saved: typeof state, enabled: boolean) => {
    const top = enabled ? pinnedWorkspaceKeys(saved.topPins, [], new Map()) : new Set<string>();
    const nodes = ["a", "c", "d", "b"].map((key): TreeNode => ({ kind: "workspace", key, agentKey: key + "-chat", children: [] }));
    const blocks = [{ projectKey: "p", roots: hoistLevelPins(nodes, levelPinRanks(saved.levelPins, new Map())) }];
    const pins = buildPinLayout([], top, indexNodes(blocks)).loose.map(pin => pin.workspaceKey);
    const rows = withoutTopPins(blocks, top)[0]!.roots.map(node => node.key);
    assert.deepEqual([...pins, ...rows].sort(), ["a", "b", "c", "d"]);
    return { pins, rows };
  };
  assert.deepEqual(project(state, settings.showPinnedSection), { pins: ["a"], rows: ["b", "c", "d"] });
  const restored = setScopedPins(state, ["ws:a"], false);
  assert.deepEqual(restored.levelPins, state.levelPins);
  assert.equal(isNodeExplicitlyOpen("a", true, restored, false), false);
  assert.deepEqual(project(restored, true), { pins: [], rows: ["b", "a", "c", "d"] });
  assert.deepEqual(project(state, false), project(restored, true));
});

test("moving to the sidebar and back preserves expanded and collapsed pages", () => {
  const ui = sidebar();
  assert.deepEqual(ui.seen(true), ui.seen(false));
  assert.deepEqual(keys(ui.seen(false)), ["w", "a", "b", "c"]);
  assert.equal(title(ui.seen(false)).tasks, 2, "the title counts the hidden main chat's tasks");

  // "2 more" under the project reveals the main chat. Its row takes the task count there.
  ui.find(false, "Batch").props.onExpand();
  const project = ui.seen(false);
  const pinned = ui.seen(true);
  assert.deepEqual(keys(project), ["w", "a", "b", "c", "d", "main"]);
  assert.deepEqual(keys(pinned), keys(project), "moving preserves the chat page");
  assert.equal(title(pinned).tasks, title(project).tasks, "moving preserves the title count");
  assert.equal(pinned.subscribed.filter(key => key === "main").length, 1, "one main subscription");
  assert.deepEqual(pinned.subscribed, project.subscribed, "moving preserves task subscriptions");
  assert.deepEqual(pinned, project);

  // Folding the page while pinned survives unpinning.
  ui.find(true, "Batch").props.onCollapse();
  assert.deepEqual(keys(ui.seen(false)), ["w", "a", "b", "c"]);
  assert.deepEqual(ui.seen(true), ui.seen(false));
});

test("Closed, running work and panel folds survive moving in either direction", () => {
  const ui = sidebar();
  const closedRow = (pinned: boolean) => ui.seen(pinned).rows.find((row) => "closed" in row)!;
  assert.deepEqual(closedRow(false), { closed: 5, open: false });

  const header = ui.find(true, "ClosedGroupRow");
  header.props.ctx.toggleGroup(header.props.groupKey);
  assert.deepEqual(closedRow(false), { closed: 5, open: true }, "opening Closed in the pin opens it under the project");
  assert.deepEqual(keys(ui.seen(false)), ["w", "a", "b", "c", "x1", "x2", "x3"]);
  assert.deepEqual(ui.seen(true), ui.seen(false));

  const closedPage = (pinned: boolean) => findAll(ui.render(pinned).tree, (el) => typeName(el) === "Batch")[1]!;
  closedPage(false).props.onExpand();
  assert.deepEqual(keys(ui.seen(true)), ["w", "a", "b", "c", "x1", "x2", "x3", "x4", "x5"]);
  assert.deepEqual(ui.seen(true), ui.seen(false));
  assert.deepEqual(ui.render(true).selectable, ui.render(false).selectable, "range selection covers the same rows");

  // Chat "a" has five tasks and shows three.
  const tasks = (pinned: boolean) => ui.seen(pinned).rows.filter((row) => "task" in row || "moreTasks" in row);
  assert.deepEqual(tasks(false), [{ task: "sub:1" }, { task: "sub:2" }, { task: "sub:3" }, { moreTasks: 2 }]);
  ui.find(false, "RunningMoreRow").props.onPress();
  assert.equal(tasks(true).length, 5, "showing every task under the project shows them in the pin");
  assert.deepEqual(ui.seen(true), ui.seen(false));
  ui.find(true, "AgentRow", (el) => el.props.node.key === "a").props.runningBadge.toggle();
  assert.deepEqual(tasks(false), [], "folding a chat's tasks in the pin folds them under the project");
  assert.deepEqual(ui.seen(true), ui.seen(false));

  const panels = ui.find(true, "WorkspacePanels");
  assert.equal(panels.props.group, ui.find(false, "WorkspacePanels").props.group);
  panels.props.ctx.toggleGroup(panels.props.group);
  assert.equal(ui.find(false, "WorkspacePanels").props.open, true);
  assert.deepEqual(ui.seen(true), ui.seen(false));
});

test("open panels keep one page and terminal batch per workspace", () => {
  const pages = new Map<string, number>();
  const { PanelRows } = loadClient("client/tree/workspace-tab-rows.tsx", ["PanelRows"], {
    modules: {
      "@getpaseo/plugin/client": { useTranslation: () => ({ t: (key: string) => key }) },
      "../keyed-store": mapStore,
      "./context": { TrailContext: { Provider: "Trail" } },
      "./row": { Row: "Row" },
      "./terminal-rows": { TerminalRow: "TerminalRow", TerminalMoreRow: "TerminalMoreRow" },
    },
  });
  const ctx = {
    settings: { maxRunningRows: 2 }, p: {}, g: {}, listPages: pages,
    setListPage: (key: string, value: number) => { pages.set(key, value); },
  };
  const props = (pinnedScope: boolean) => ({
    workspaceKey: "w", workspace: { key: "w" }, depth: 1, continues: [], ctx: { ...ctx, pinnedScope },
    terminals: Array.from({ length: 7 }, (_, i) => ({ ref: { key: `t${i}`, id: `t${i}` } })),
    tabs: Array.from({ length: 30 }, (_, i) => ({ id: `tab${i}` })),
  });
  const count = (pinned: boolean, name: string) => findAll(PanelRows(props(pinned)), (el) => typeName(el) === name).length;
  assert.equal(count(true, "TerminalRow"), 2);
  findAll(PanelRows(props(false)), (el) => typeName(el) === "TerminalMoreRow")[0]!.props.onPress();
  assert.equal(count(true, "TerminalRow"), 4);
  const direct = PanelRows({ ...props(false), tabs: [], last: false });
  assert.equal(findAll(direct, el => typeName(el) === "TerminalRow").length, 4);
  assert.equal(findAll(direct, el => el.type === "Trail").at(-1)!.props.value.last, false, "Closed follows the terminal batch");
  assert.equal(count(true, "WorkspaceTabRow"), 24);
  findAll(PanelRows(props(true)), (el) => typeName(el) === "Row")[0]!.props.onPress();
  assert.equal(count(false, "WorkspaceTabRow"), 6, "the next page in the pin is the page under the project");
});

test("fold keys saved by the pinned copy move to the shared keys", () => {
  const saved = normalizeCollapseState({
    ...EMPTY_COLLAPSE_STATE,
    expandedNodes: ["pin:closed:w", "closed:w", "idle:p", "pin:run:a:closed", "pin:panels:w", "pin:custom", "pin:run:b:open"],
  });
  assert.deepEqual(saved.expandedNodes, ["closed:w", "idle:p", "run:a:closed", "panels:w", "pin:custom", "run:b:open"]);
  assert.deepEqual(normalizeCollapseState(saved), saved);
  assert.equal(isGroupOpen(closedSessions.closedGroupKey("w"), saved), true);
});
