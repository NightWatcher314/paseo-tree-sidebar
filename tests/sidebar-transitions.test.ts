import assert from "node:assert/strict";
import { test } from "node:test";
import { createKeyedStore } from "../client/keyed-store.ts";
import { createReact, findAll, loadClient, typeName, type El } from "./helpers/client-sandbox.ts";
import { DEFAULT_SIDEBAR_SETTINGS } from "../shared/sidebar-settings.ts";
import { withWorkspacePanels } from "../shared/workspace-tree.ts";
import * as groups from "../shared/closed-sessions.ts";
import * as logic from "../shared/sidebar-logic.ts";
import * as tasks from "../shared/running-items.ts";
import * as perf from "../shared/sidebar-perf.ts";
import * as selection from "../shared/sidebar-selection.ts";
import { capsuleCounts, preserveClosedHistory, type AgentStatusEntry } from "../shared/session-status.ts";
import type { ProjectTree, TreeNode } from "../shared/tree.ts";

const workspace = (key: string): TreeNode => ({ kind: "workspace", key, agentKey: "chat-" + key, children: [] });
const base: ProjectTree[] = [{ projectKey: "project", roots: [workspace("ws")] }];
const grouped = withWorkspacePanels(base, new Set(["ws"]), new Map());

test("a main chat with a panel keeps live work on the title through fold, update and reopen", () => {
  const { react, mount } = createReact();
  const modules = {
    "../keyed-store": { createKeyedStore, useKeyed: (store: Map<string, unknown>, key: string) => key ? store?.get(key) : undefined },
    "../../shared/running-items": tasks, "../../shared/sidebar-logic": logic,
  };
  const { useAgentSubagents } = loadClient("client/running-items.ts", [], { react, modules });
  const running = loadClient("client/tree/running.tsx", [], { react, modules: {
    ...modules, "../running-items": { useAgentSubagents, useBackgroundWork: () => [] },
  } });
  let unmountChat: (() => void) | undefined;
  const { Node } = loadClient("client/tree/node.tsx", [], { react: {
    ...react,
    useLayoutEffect(effect: () => (() => void) | void) {
      const cleanup = effect();
      if (cleanup) unmountChat = cleanup;
    },
  }, modules: {
    ...modules, "./running": { ...running, RunningRow: "Task" },
    "./context": { NO_NODES: [], DragTargetContext: { Provider: "Drag" }, TrailContext: { Provider: "Trail" } },
    "./session-rows": { WorkspaceRow: "Title" }, "./terminal-rows": { NO_TERMINAL_ITEMS: [] },
  } });
  const ref = { key: "chat-ws", id: "main", hostId: "host" };
  const work = (status: string) => new Map([["child", { id: "child", status, createdAt: "2026-01-01" }]]);
  let current = work("running");
  const ctx = {
    settings: { ...DEFAULT_SIDEBAR_SETTINGS, showRunningItems: true },
    closedPartitions: groups.workspaceRows(grouped, new Map(), () => false, () => false),
    agentRefs: new Map([[ref.key, ref]]), workspaceTabs: new Map([["ws", { items: [{ id: "file" }] }]]),
    subagents: { forAgent: (agent: typeof ref) => agent === ref ? current : undefined }, g: { slotX: () => 16 },
  };
  const props = (open: boolean) => ({
    node: grouped[0]!.roots[0]!, group: "project", depth: 0, trailContinues: [], trailLast: true,
    ctx: { ...ctx, nodeOpen: new Map([["ws", open]]) },
  });
  const row = mount(Node, props(false));
  const read = () => {
    const badge = findAll(row.tree(), el => el.type === "Title")[0]!.props.runningBadge;
    const { busy, failed } = capsuleCounts({ totalCount: 1 }, badge);
    return [busy, failed, findAll(row.tree(), el => el.type === "Task").length];
  };
  assert.deepEqual(read(), [1, 0, 0]);
  row.update(props(true));
  assert.deepEqual(read(), [1, 0, 1]);
  row.update(props(false));
  assert.deepEqual(read(), [1, 0, 0]);
  current = work("failed");
  row.update(props(false));
  assert.deepEqual(read(), [0, 1, 0]);
  row.update(props(true));
  assert.deepEqual(read(), [0, 1, 1]);
  current = new Map();
  row.update(props(false));
  assert.deepEqual(read(), [0, 0, 0]);

  // In activity order the main chat can have a separate row or sit beyond the page.
  const peers: TreeNode = {
    kind: "workspace", key: "ws", agentKey: null, primaryAgentKey: ref.key, multipleRoots: true,
    children: ["newer", ref.key].map(key => ({ kind: "agent", key, children: [] })),
  };
  const sorted = (open: boolean, page?: readonly TreeNode[]) => {
    const rowProps = props(open);
    return { ...rowProps, node: peers, ctx: {
      ...rowProps.ctx, closedPartitions: new Map(), settings: { ...ctx.settings, sortMode: "last_activity" as const },
      groupCaps: page ? new Map([["node:ws", { visible: page }]]) : new Map(),
    } };
  };
  current = work("running");
  row.update(sorted(false));
  assert.deepEqual(read(), [1, 0, 0]);
  row.update(sorted(true, peers.children.slice(0, 1)));
  assert.deepEqual(read(), [1, 0, 0], "a paged-out chat keeps its task on the title");
  row.update(sorted(true));
  assert.deepEqual(read(), [0, 0, 0], "the title releases its live subscription to the visible chat");
  const list = findAll(row.tree(), el => typeName(el) === "ChildRows")[0]!;
  const render = (el: El) => (el.type as (props: El["props"]) => unknown)(el.props);
  const children = render(list);
  const chat = findAll(children, el => el.props.node?.key === ref.key)[0]!;
  const publish = () => {
    const child = Node(chat.props);
    const bridge = findAll(child, el => typeName(el) === "MainWorkBridge")[0]!;
    render(bridge);
  };
  publish();
  row.update(sorted(true));
  assert.deepEqual(read(), [1, 0, 0], "the title mirrors the count without rendering a second task row");
  current = work("failed");
  publish();
  row.update(sorted(true));
  assert.deepEqual(read(), [0, 1, 0]);
  unmountChat!();
  current = work("running");
  row.update(sorted(true, peers.children.slice(0, 1)));
  assert.deepEqual(read(), [1, 0, 0], "paging out the main chat releases its old snapshot");
  row.update(sorted(false));
  assert.deepEqual(read(), [1, 0, 0]);
  const separate = props(false);
  row.update({ ...separate, ctx: { ...separate.ctx, closedPartitions: new Map() } });
  assert.deepEqual(read(), [1, 0, 0], "a folded workspace keeps a separately pinned main chat's work");
});

test("browsing a quiet workspace preserves membership and page until real activity resumes", () => {
  const { react, mount } = createReact();
  const { useSessionVisibility } = loadClient("client/sidebar/use-session-visibility.ts", [], { react, modules: {
    "../../shared/closed-sessions": groups, "../../shared/sidebar-logic": logic,
    "../../shared/sidebar-perf": perf, "../../shared/sidebar-selection": selection,
    "../keyed-store": { useKeyedStore: (map: unknown) => map },
  } });
  const roots = [workspace("recent"), workspace("old"), grouped[0]!.roots[0]!, workspace("a"), workspace("b")];
  const blocks = [{ projectKey: "project", roots }];
  const options = {
    displayBlocks: blocks, fullBlocks: blocks, settings: { ...DEFAULT_SIDEBAR_SETTINGS, maxVisibleSessions: 2 },
    batchLimits: new Map(), isProjectOpen: () => true,
    archiveBranches: new Map(), backgroundWorkMap: new Map(),
    collapse: { isNodeOpen: () => false, isGroupOpen: () => true },
  };
  const old: AgentStatusEntry = { bucket: "done", closed: true, activeTurn: false, lastActivityMs: 10 };
  const opening = preserveClosedHistory(old, { bucket: "running", activeTurn: true, initializing: true });
  const classify = (state: AgentStatusEntry) => {
    const agentStatus = new Map([["chat-ws", state], ["chat-old", old]]);
    return {
      agentStatus, descendantSummary: perf.computeDescendantSummaries(blocks, agentStatus),
      workspaceStatus: new Map(), isOlderRoot: (key: string) => key !== "recent",
      isChatProject: () => false, isLevelPinned: () => false, isTopPinned: () => false,
    };
  };
  const view = mount(({ key, grouping }: { key: string | null; grouping: logic.WorkspaceGrouping }) =>
    useSessionVisibility({ ...options, grouping, activePath: logic.computeActivePath(blocks, key, key && "chat-" + key) }),
    { key: null as string | null, grouping: classify(old) });
  const membership = () => view.tree().projectPartitionsStore.get("project");
  const order = () => [...view.tree().visibleRowKeys];
  assert.deepEqual(order(), ["recent", "old", "ws"]);
  const reading = classify(opening);
  view.update({ key: "ws", grouping: reading });
  const initial = membership();
  assert.deepEqual(initial.inactive.map((n: TreeNode) => n.key), ["old", "ws", "a", "b"]);
  for (const key of ["old", "ws", "old", null]) {
    view.update({ key, grouping: reading });
    assert.equal(membership(), initial, "a focus change must not even rebuild the partition");
    assert.deepEqual(order(), ["recent", "old", "ws"]);
  }
  view.update({ key: "ws", grouping: classify({ bucket: "running", activeTurn: true }) });
  assert.deepEqual(membership().activeRoots.map((n: TreeNode) => n.key), ["recent", "ws"]);
});

function hiddenPanelWorkspace(work: readonly tasks.RunningEntry[], terminal: boolean) {
  const { react, mount } = createReact();
  const folds = new Set<string>();
  const modules = {
    "../keyed-store": { useKeyed: (store: Map<string, unknown>, key: string) => key ? store?.get(key) : undefined },
    "../../shared/running-items": tasks,
    "./context": { NO_NODES: [], DragTargetContext: { Provider: "Drag" }, TrailContext: { Provider: "Trail" } },
    "./session-rows": { WorkspaceRow: "Title" },
    "./terminal-rows": { NO_TERMINAL_ITEMS: [] },
    "./workspace-tab-rows": { PanelRows: "Terminals", WorkspacePanels: "Panels" },
    "./running": { runningFoldKeys: loadClient("client/tree/running.tsx").runningFoldKeys,
      useRunning: (ref: { key: string } | null) => ref?.key === "chat-ws" ? work : [], RunningRow: "Task" },
  };
  const { Node } = loadClient("client/tree/node.tsx", [], { react, modules });
  const { RowCapsule } = loadClient("client/tree/row.tsx", [], { modules });
  const props = (blocks: readonly ProjectTree[], nodeOpen = false) => ({
    node: blocks[0]!.roots[0]!, group: "project", depth: 0, trailContinues: [], trailLast: true,
    ctx: {
      settings: { ...DEFAULT_SIDEBAR_SETTINGS, showOpenPanels: false, terminalDisplay: "rows" },
      closedPartitions: groups.workspaceRows(blocks, new Map(), () => false, () => false),
      nodeOpen: new Map([["ws", nodeOpen]]), groupOpen: { get: (key: string) => folds.has(key) },
      toggleGroup: (key: string) => folds.has(key) ? folds.delete(key) : folds.add(key),
      toggleNode: () => assert.fail("a hidden file must not switch the workspace to node folding"),
      guard: (fn: () => void) => fn,
      agentRefs: new Map([["chat-ws", { key: "chat-ws" }]]),
      workspaceTabs: new Map(blocks === grouped ? [["ws", { items: [{ id: "file" }] }]] : []),
      workspaceTerminals: new Map(terminal ? [["ws", { terminals: [{ id: "shell" }], scripts: [] }]] : []),
      g: { slotX: () => 16 },
    },
  });
  const row = mount(Node, props(base));
  const rows = (type: string) => findAll(row.tree(), el => el.type === type);
  const capsule = () => {
    const title = rows("Title")[0]!.props;
    return RowCapsule({ ...title, running: title.runningBadge })?.props;
  };
  return { capsule, rows, folds, update: (file: boolean, nodeOpen = false) => row.update(props(file ? grouped : base, nodeOpen)) };
}

test("hidden file tabs preserve a single chat's terminal fold across open and close", () => {
  const ui = hiddenPanelWorkspace([], true);
  assert.equal(ui.rows("Terminals").length, 1);
  ui.update(true);
  assert.equal(ui.rows("Panels").length, 0);
  assert.equal(ui.rows("Terminals").length, 1);
  assert.equal(ui.capsule().open, true);
  ui.capsule().onPress();
  assert.deepEqual([...ui.folds], ["run:ws:closed"]);
  ui.update(true, true);
  assert.equal(ui.rows("Terminals").length, 0);
  assert.equal(ui.capsule().open, false);
  ui.update(false);
  assert.equal(ui.rows("Terminals").length, 0);
  ui.capsule().onPress();
  ui.update(true);
  assert.equal(ui.rows("Terminals").length, 1);
});

test("a single chat's sleeping heartbeat expands into its row even with a hidden file", () => {
  const work = tasks.runningEntries(undefined, [{ id: "timer", kind: "heartbeat", description: null, startedAt: "2026-01-01" }]);
  const ui = hiddenPanelWorkspace(work, false);
  assert.equal(ui.capsule().open, false);
  ui.update(true, true);
  assert.equal(ui.capsule().open, false);
  assert.equal(ui.capsule().scheduled, 1);
  ui.capsule().onPress();
  assert.deepEqual([...ui.folds], ["run:ws:open"]);
  ui.update(true);
  assert.equal(ui.capsule().open, true);
  assert.equal(ui.rows("Task")[0]!.props.entry.item.id, "timer");
  ui.update(false);
  assert.equal(ui.rows("Task").length, 1);
  ui.update(true);
  ui.capsule().onPress();
  ui.update(true);
  assert.equal(ui.rows("Task").length, 0);
});
