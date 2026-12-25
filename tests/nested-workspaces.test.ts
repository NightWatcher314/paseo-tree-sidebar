// Exercise the actual sidebar composition, using in-memory SDK refs and no daemon.
import assert from "node:assert/strict";
import { test } from "node:test";
import { PluginTranslationRuntime } from "@getpaseo/plugin/client/host";
import { createKeyedStore } from "../client/keyed-store.ts";
import { extText } from "../client/sidebar/ext-strings.ts";
import { workspaceTabText } from "../client/sidebar/workspace-tab-strings.ts";
import { sidebarText } from "../client/sidebar-strings.ts";
import * as look from "../client/look.ts";
import * as running from "../shared/running-items.ts";
import * as pinGroups from "../shared/pin-groups.ts";
import * as tree from "../shared/tree.ts";
import * as workspaces from "../shared/workspace-tree.ts";
import * as display from "../shared/display-tree.ts";
import * as settings from "../shared/sidebar-settings.ts";
import * as perf from "../shared/sidebar-perf.ts";
import * as status from "../shared/session-status.ts";
import * as activity from "../shared/workspace-activity.ts";
import * as logic from "../shared/sidebar-logic.ts";
import * as selection from "../shared/sidebar-selection.ts";
import * as closed from "../shared/closed-sessions.ts";
import * as pins from "../shared/pin-layout.ts";
import * as state from "../shared/sidebar-state.ts";
import * as focus from "../shared/subtree-focus.ts";
import * as order from "../shared/project-order.ts";
import * as bands from "../shared/ordered-list.ts";
import * as draft from "../shared/order-draft.ts";
import * as projects from "../shared/project-rpc.ts";
import * as visibility from "../client/sidebar-visibility.ts";
import * as naming from "../client/workspace-naming.ts";
import * as channels from "../client/sidebar/drag-channels.ts";
import { mountDrag } from "./helpers/drag-sandbox.ts";
import { createReact, findAll, loadClient, plain, stubModule, typeName } from "./helpers/client-sandbox.ts";

type Any = any; // client sandbox props
const project = { key: "p", id: "p", hostId: "host" };
const root = order.rootsGroup(order.projectOrderKey("host", "/repo"));
const keys = (list: readonly tree.TreeNode[]) => plain(list.map(n => n.key));
const chatRef = (key: string) => ({ key, id: key, hostId: "host", kind: "agent" });
const wsRef = (key: string) => ({ key, id: key, hostId: "host", kind: "workspace" });
const time = (minute: number) => new Date(Date.now() - (100 - minute) * 60_000).toISOString();
const chat = (key: string, ws: string, minute: number, parent?: string) => ({
  ref: chatRef(key), workspace: wsRef(ws), parentAgent: parent ? chatRef(parent) : null, title: key, provider: "codex",
  createdAt: time(minute), lastActivityAt: time(minute), status: "idle", cwd: "/repo",
});
const query = (items: Any[]) => ({ where, orderBy, groupBy }: Any) => {
  const list = items.filter(where ?? (() => true));
  if (!groupBy) return list.sort(orderBy).map(row => row.ref);
  const groups = new Map<string, Any[]>();
  for (const row of list) {
    const key = groupBy(row);
    groups.set(key, [...(groups.get(key) ?? []), row.ref]);
  }
  return [...groups].map(([key, items]) => ({ key, items }));
};

function sidebar() {
  const { react, mount } = createReact();
  const spaces = ["Main", "Fix", "Other"].map((key, i) => ({
    ref: wsRef(key), project, title: key, directory: "/repo", name: key, indicator: "done", pinnedAt: null,
    createdAt: time(4 - i), parentAgent: key === "Fix" ? chatRef("Plan") : null,
  }));
  const agents = [chat("Plan", "Main", 5), chat("Outline", "Main", 10, "Plan"), chat("Notes", "Main", 40),
    chat("Patch", "Fix", 8), chat("Test", "Fix", 12), chat("Review", "Fix", 15), chat("Else", "Other", 60)];
  const sdk = {
    useAgents: query(agents), useWorkspaces: query(spaces), useProjects: query([{ ref: project, displayName: "P", rootPath: "/repo" }]),
    useHosts: () => [{ serverId: "host", status: "online" }], useTranslation: () => ({ t: (key: string) => key }),
    useActionHandler() {},
  };
  const config = { ...settings.DEFAULT_SIDEBAR_SETTINGS, sortMode: "last_activity" as settings.SidebarSortMode,
    pinnedLeaveProject: true, showPinnedSection: true, groupClosedSessions: true, defaultCollapseSubagents: true };
  let saved: state.SidebarCollapseState = { ...state.EMPTY_COLLAPSE_STATE, nestedWorkspaces: [] };
  const nodes: Record<string, readonly string[]> = {};
  const writes: [string, readonly string[]][] = [];
  let focusKey: string | undefined;
  let resolve: ReturnType<typeof channels.createSidebarChannels>["resolveChannel"];
  let visible: string[] = [];
  const handle = {
    get state() { return saved; }, isGroupOpen: () => false, isProjectOpen: () => true,
    isNodeOpen: (key: string) => saved.expandedNodes.includes(key),
    setPins: (keys: string[], pinned: boolean) => {
      saved = state.applySidebarAction(saved, { type: "set-pins", keys, pinned });
    },
    setWorkspaceLayout: (action: state.SidebarAction) => { saved = state.applySidebarAction(saved, action); },
  };
  const keyed = loadClient("client/keyed-store.ts", [], { react, modules: { "../shared/sidebar-perf": perf } });
  const context = loadClient("client/tree/context.ts");
  const common = {
    "@getpaseo/plugin/client": sdk, "../keyed-store": keyed, "../tree/context": context,
    "../../shared/sidebar-perf": perf, "../../shared/tree": tree, "../../shared/workspace-tree": workspaces,
    "../../shared/project-rpc": projects, "../../shared/project-order": order, "../../shared/sidebar-logic": logic,
    "../../shared/ordered-list": bands, "../../shared/workspace-activity": activity, "../../shared/session-status": status,
    "../../shared/closed-sessions": closed, "../../shared/sidebar-selection": selection, "../workspace-naming": naming,
  };
  const hook = (name: string, extra = {}) => loadClient("client/sidebar/" + name + ".ts", [], { react, modules: { ...common, ...extra } });
  const data = hook("use-tree-data");
  const tabs = new Map<string, Any>();
  const live = new Set<string>();
  const terminals = new Map<string, Any>();
  const { NestedSidebar } = loadClient("client/nested-sidebar.tsx", [], { react, modules: {
    "@getpaseo/plugin/client": sdk, "./keyed-store": keyed, "./tree/context": context,
    "../shared/project-order": order, "../shared/project-rpc": projects, "../shared/ordered-list": bands,
    "../shared/sidebar-logic": logic, "../shared/sidebar-perf": perf, "../shared/sidebar-settings": settings,
    "../shared/sidebar-state": state, "../shared/tree": tree, "../shared/workspace-tree": workspaces, "../shared/display-tree": display,
    "../shared/pin-layout": pins, "../shared/session-status": status, "../shared/workspace-activity": activity,
    "../shared/subtree-focus": focus, "./sidebar-visibility": visibility, "./sidebar/drag-channels": channels,
    "./sidebar/use-tree-data": data, "./sidebar/use-sidebar-index": hook("use-sidebar-index"),
    "./sidebar/use-row-context": hook("use-row-context"), "./sidebar/use-session-visibility": hook("use-session-visibility"),
    "./sidebar/use-session-status": hook("use-session-status", {
      "./use-tree-data": data, "../agent-activity": { useAgentActivity: () => new Map() },
    }),
    "./sidebar/use-sidebar-navigation": hook("use-sidebar-navigation", {
      "../row-navigation": { createRowNavigationController: () => ({}) },
    }),
    "./sidebar/use-sidebar-prefs": {
      useSidebarSettingsValues: () => ({ settings: config }), useSidebarCollapse: () => handle, useSearchCollapse: () => handle,
    },
    "./sidebar/subtree-focus": { useSubtreeFocus: () => ({ current: focusKey && { key: focusKey }, collapse: handle }),
      useFocusNavigation: () => ({}) },
    "./project-order": { useProjectOrder: () => ({ nodes, hosts: [], saved: [], hidden: [],
      saveNodes: (group: string, list: string[]) => writes.push([group, list]) }) },
    "./sidebar/use-sidebar-drag": { useSidebarDrag: (input: Any) => {
      resolve = input.resolveChannel;
      return { guard: (fn: Any) => fn };
    } },
    "./sidebar/use-filter-dock": { useFilterDock: () => ({ pinned: true }) },
    "./sidebar/workspace-tabs": { useWorkspaceTabs: () => ({
      openTabWorkspaceKeys: new Set(tabs.keys()), workspaceTabs: tabs, readWorkspaceTabs: (ref: Any) => tabs.get(ref.key),
    }) },
    "./sidebar/live-workspaces": { useWorkspaceActivityIndex: () => ({ active: new Set(), lookup: async () => live }) },
    "./sidebar/archive-guard": loadClient("client/sidebar/archive-guard.ts", [], { react }),
    "./sidebar/use-sidebar-selection": { useSidebarSelection: (data: Any) => { visible = data.visibleRowKeys; return { batch: {} }; } },
    "./sidebar/pin-dialog": { usePinDialog: () => ({}) }, "./sidebar/closed-archive": { useClosedArchive: () => ({}) },
    "./sidebar/archive-navigation": { useArchiveNavigation: () => ({}) },
    "./sidebar/view-visibility": { SidebarVisible: { Provider: "Visible" } },
    "./sidebar/sidebar-header": { SidebarHeader: "Header" }, "./tree/project": { ProjectBlock: "Project" },
    "./tree/node": { Node: "Focus" }, "./sidebar/pinned-section": { PinnedSection: "Pins" },
    "./workspace-layout": stubModule({ focusedChatKey: (_: unknown, key: string) => key }),
    "./mark-read": { useMarkRead: () => ({}) }, "./running-items": stubModule({ useProviderSubagents: () => ({}) }),
  } });
  const view = { navigation: {}, theme: { colors: {} }, layout: { compact: false }, active: { workspace: wsRef("Fix"), agent: chatRef("Patch") } };
  const ui = mount(NestedSidebar, view);
  const props = (name: string) => findAll(ui.tree(), el => el.type === name)[0]!.props;
  return {
    config, get saved() { return saved; }, nodes, writes, agents, spaces, tabs, live, terminals, props, update: () => ui.update(view),
    header: () => props("Header"), rows: () => props("Project").project.roots as tree.TreeNode[],
    ctx: () => props("Project").ctx, visible: () => plain(visible), focus: (key?: string) => { focusKey = key; ui.update(view); },
    drag: () => mountDrag(group => resolve(group)),
  };
}

test("folded sidebar follows actual activity, distinct workspace refs sharing a directory and a viewed child", () => {
  const app = sidebar();
  const main = () => app.rows().find(row => row.key === "Main")!;
  const patch = app.agents.find(a => a.ref.key === "Patch")!;
  patch.lastActivityAt = time(95);
  patch.status = "running";
  app.update();
  assert.deepEqual(keys(app.rows()), ["Fix", "Other", "Main"]);
  assert.deepEqual(keys(main().children), ["Notes", "Plan"]);
  assert.equal(app.ctx().linkedActivity.get("Main").runningCount, 1);
  assert.equal(app.ctx().activeProjectRoot.get("p"), "Fix");
  assert.equal(app.ctx().workspaceNesting.get("Main"), undefined);
  assert.equal(app.ctx().workspaceNesting.get("Fix").parent, "Plan");
  app.ctx().setWorkspaceNesting("Fix", true);
  app.update();
  assert.deepEqual(keys(app.rows()), ["Main", "Other"]);
  assert.deepEqual(keys(main().children), ["Plan", "Notes"]);
  assert.deepEqual(keys(main().children[0]!.children), ["Fix", "Outline"]);
  assert.equal(app.ctx().nodeOpen.get("Main"), false);
  assert.equal(app.ctx().nodeOpen.get("Plan"), false);
  assert.equal(app.ctx().activeProjectRoot.get("p"), "Main");
  assert.equal(app.ctx().activeNodeChild.get("Main"), "Plan");
  assert.equal(app.ctx().activeNodeChild.get("Plan"), "Fix");
  assert.equal(app.ctx().activeNodeChild.get("Fix"), "Patch");
  assert.equal(app.ctx().linkedActivity.get("Main"), undefined);
  assert.equal(app.ctx().displaySummary.get("Plan").runningCount, 1);
  assert.equal(app.ctx().descendantSummary.get("Main").runningCount, 0);
  assert.equal(app.ctx().archiveStore.get("Plan").hasActiveDescendants, false);
  assert.deepEqual(plain(app.ctx().projectActivity.get("p")), [{ bucket: "running", count: 1 }]);
  assert.equal(app.header().matchedWorkspaces, 3);
  assert.equal(app.header().matchedChats, 7);
  patch.lastActivityAt = time(15);
  app.update();
  assert.deepEqual(keys(app.rows()), ["Other", "Main"]);
  assert.deepEqual(keys(main().children), ["Notes", "Plan"]);
  assert.equal(app.ctx().nodeOpen.get("Plan"), false);
});

// The two layout options can ship independently. Exercise their composition
// whenever the workspace tree also supports showing chats separately.
if ("separateChatRows" in workspaces) {
  test("nesting and separating the initiating workspace commute and preserve pin scope", () => {
    for (const separateFirst of [true, false]) {
      const app = sidebar();
      const patch = app.agents.find(a => a.ref.key === "Patch")!;
      patch.lastActivityAt = time(95);
      patch.status = "running";
      app.saved.levelPins = ["Notes", "Review"];
      app.agents.find(a => a.ref.key === "Review")!.parentAgent = chatRef("Test");
      const separate = () => app.ctx().setWorkspaceChats("Main", true);
      const nest = () => app.ctx().setWorkspaceNesting("Fix", true);
      for (const change of separateFirst ? [separate, nest] : [nest, separate]) {
        change();
        app.update();
      }
      assert.deepEqual(keys(app.rows()), ["Plan", "Other", "Notes"]);
      assert.equal(app.ctx().activeProjectRoot.get("p"), "Plan");
      assert.equal(app.ctx().nodeOpen.get("Plan"), false);
      assert.equal(app.ctx().displaySummary.get("Plan").runningCount, 1);
      assert.equal(app.ctx().archiveStore.get("Plan").hasActiveDescendants, false);
      assert.equal(app.ctx().linkedActivity.get("Main"), undefined);
      assert.equal(app.header().matchedWorkspaces, 3);
      assert.equal(app.header().matchedChats, 7);
      for (const mode of ["manual", "last_prompt", "last_activity"] as const) {
        app.config.sortMode = mode;
        app.update();
        const plan = app.rows().find(row => row.key === "Plan")!;
        const fix = plan.children.find(row => row.key === "Fix")!;
        assert.equal(fix.children[0]!.key, "Review");
        assert.equal(app.ctx().levelPinned.get("Notes"), false);
      }
      app.ctx().setWorkspaceNesting("Fix", false);
      app.update();
      assert.deepEqual(keys(app.rows()), ["Fix", "Other", "Notes", "Plan"]);
      app.ctx().setWorkspaceChats("Main", false);
      app.update();
      assert.deepEqual(keys(app.rows()), ["Fix", "Other", "Main"]);
      assert.equal(app.ctx().levelPinned.get("Notes"), true);
    }
  });
}

test("nesting is reversible across top-only, mirrored, project pins, filtering, focus and Inactive", () => {
  const app = sidebar();
  app.saved.nestedWorkspaces = ["Fix"];
  app.saved.expandedNodes = ["Main", "Plan", "Fix"];
  app.update();
  const nested = () => {
    assert.ok(!keys(app.rows()).includes("Fix"));
    assert.equal(app.ctx().workspaceNesting.get("Fix").nested, true);
    assert.equal(app.visible().filter(key => key === "Fix").length, 1);
  };
  nested();
  app.ctx().setPins(["project:Fix"], true);
  app.update();
  assert.equal(keys(app.rows())[0], "Fix");
  assert.equal(app.ctx().workspaceNesting.get("Fix"), undefined);
  assert.equal(app.ctx().levelPinned.get("Fix"), true);
  assert.equal(app.visible().filter(key => key === "Fix").length, 1);
  app.ctx().setPins(["project:Fix"], false);
  app.update();
  nested();
  app.ctx().setPins(["ws:Fix"], true);
  app.update();
  assert.equal(app.props("Pins").layout.loose[0].node.key, "Fix");
  assert.equal(app.ctx().workspaceNesting.get("Fix"), undefined);
  assert.equal(app.ctx().fullNodes.get("Plan").children.length, 1);
  assert.ok(!keys(app.rows()).includes("Fix"));
  app.config.pinnedLeaveProject = false;
  app.update();
  assert.equal(app.props("Pins").layout.loose[0].node, app.rows().find(n => n.key === "Fix"));
  app.ctx().setPins(["ws:Fix"], false);
  app.update();
  nested();
  app.header().onCommitQuery("Patch");
  assert.deepEqual(keys(app.rows()), ["Fix"]);
  assert.equal(app.ctx().workspaceNesting.get("Fix"), undefined);
  app.header().onCommitQuery("");
  nested();
  app.focus("Fix");
  assert.equal(app.props("Focus").node.key, "Fix");
  assert.equal(app.props("Focus").ctx.workspaceNesting.get("Fix"), undefined);
  app.focus();
  nested();
  app.config.olderSessions = "all";
  for (const agent of app.agents) if (agent.workspace.key === "Fix") agent.lastActivityAt = "2001-01-01T00:00:00Z";
  app.update();
  assert.deepEqual(keys(app.ctx().projectPartitions.get("p").inactive), ["Fix"]);
  assert.equal(app.ctx().workspaceNesting.get("Fix"), undefined);
  app.agents.find(a => a.ref.key === "Patch")!.lastActivityAt = time(90);
  app.update();
  nested();
  assert.deepEqual(app.saved.nestedWorkspaces, ["Fix"]);
});

test("the composed sidebar, drop, Move and Reorder use the same levels and preserve both hidden slots", () => {
  const app = sidebar();
  app.config.sortMode = "manual";
  app.saved.expandedNodes = ["Main", "Plan", "Fix"];
  app.saved.nestedWorkspaces = ["Fix"];
  app.nodes[root] = ["Main", "Fix", "Other"];
  app.nodes.Plan = ["Outline", "away", "Fix"];
  app.nodes.Fix = ["Patch", "Test", "Review"];
  app.update();
  app.header().onViewPage("order");
  const data = app.header().orderData;
  const levels = draft.orderRows(data, data.originalTree[0]);
  assert.deepEqual(plain(levels.map(level => [level.id, level.normal.keys])),
    [[root, ["Main", "Other"]], ["Plan", ["Outline", "Fix"]], ["Fix", ["Test", "Review"]]]);
  const checks: [string, string[], string[]][] = [
    [root, ["Main", "Other"], ["Other", "Fix", "Main"]],
    ["Plan", ["Outline", "Fix"], ["Fix", "away", "Outline"]],
    ["Fix", ["Test", "Review"], ["Patch", "Review", "Test"]],
  ];
  for (const [parent, siblings, expected] of checks) {
    const group = channels.rowBandGroup(parent, "normal");
    const gesture = app.drag();
    gesture.layout(group, siblings);
    assert.ok(gesture.drop(group, siblings[0]!, 35));
    assert.deepEqual(plain(app.writes.pop()), [parent, expected]);
    app.ctx().moveItem(group, siblings[1], -1);
    assert.deepEqual(plain(app.writes.pop()), [parent, expected]);
    const changes = draft.collectAllOrderChanges(data, new Map([[parent, [...siblings].reverse()]]));
    assert.deepEqual(plain(changes.nodes), { [parent]: expected });
    app.nodes[parent] = expected;
  }
  app.ctx().setWorkspaceNesting("Fix", false);
  app.update();
  assert.deepEqual(keys(app.rows()), ["Other", "Fix", "Main"]);
  app.ctx().setWorkspaceNesting("Fix", true);
  app.update();
  assert.deepEqual(keys(app.ctx().fullNodes.get("Plan").children), ["Fix", "Outline"]);
  assert.deepEqual(keys(app.ctx().fullNodes.get("Fix").children), ["Patch", "Review", "Test"]);
  app.config.sortMode = "last_activity";
  app.update();
  assert.equal(app.ctx().canMoveItem(channels.rowBandGroup("Plan", "normal")), false);
});

function rowComponents(app: ReturnType<typeof sidebar>) {
  const runtime = new PluginTranslationRuntime({ getLocale: () => "en", subscribe: () => () => {} });
  let menu: Any[] = [];
  const archived: Any[] = [], opened: string[] = [];
  const modules = {
    "../keyed-store": { createKeyedStore, useKeyed: (store: Any, key: string) => key ? store?.get(key) : undefined },
    "./context": loadClient("client/tree/context.ts"), "../sidebar/drag-channels": channels,
    "../../shared/sidebar-logic": logic, "../../shared/running-items": running, "../../shared/project-rpc": projects,
    "../../shared/tree": tree, "../../shared/pin-groups": pinGroups, "../workspace-naming": naming, "../look": look,
    "../sidebar/workspace-tab-strings": { workspaceTabText },
    "../sidebar-strings": { sidebarText }, "../sidebar/ext-strings": { extText },
    "@getpaseo/plugin/client": {
      useTranslation: (table: typeof extText) => ({ t: runtime.t.bind(runtime, table) }),
      useWorkspace: (ref: Any, select: Any) => select({ ...app.spaces.find(w => w.ref.key === ref.key),
        kind: "worktree", branch: "feature", directory: "/wt", diffStat: { additions: 1, deletions: 0 } }),
      useAgent: (ref: Any, select: Any) => select(app.agents.find(a => a.ref.key === ref.key)),
      usePaseo: () => ({}),
    },
    "./running": { useRunning: (ref: Any) => ref?.key === "Plan"
      ? [{ key: "build", type: "background", item: { kind: "shell" } }] : [], runningFoldKeys: () => ({}) },
    "./terminal-rows": { TerminalRow: "Terminal", NO_TERMINAL_ITEMS: [] },
    "./session-rows": { WorkspaceRow: "WorkspaceRow" }, "./workspace-tab-rows": { WorkspacePanels: "Panels" },
    "./session-content": { renderSessionContent: (props: Any) => ({ type: "Content", props }), TerminalCount: "Count" },
    "./row": stubModule({ Row: "Row" }), "../marks": stubModule({ WorktreeBar: "Bar" }),
    "../rename": { useCarrierRename: () => ({}), useAgentRename: () => ({}) },
    "../archive": { ArchiveModal: "Confirm", useArchive: (target: Any) => ({
      confirming: true, begin: () => archived.push(target),
    }) },
  };
  const { Node } = loadClient("client/tree/node.tsx", [], { modules });
  const { WorkspacePanels, PanelRows } = loadClient("client/tree/workspace-tab-rows.tsx", ["PanelRows"], { modules });
  const { WorkspaceRowBody, AgentRow } = loadClient("client/tree/session-rows.tsx", ["WorkspaceRowBody"], { modules });
  const { AgentTitleRow } = loadClient("client/sidebar/context-menu.tsx", ["AgentTitleRow"], { modules });
  const props = (rendered: Any, name: string) => findAll(rendered, el => typeName(el) === name)[0]!.props;
  function render(extra = {}) {
    const ctx = {
      ...app.ctx(), selectedRows: new Map(), retitleAvailable: () => false, unreadUnder: () => [],
      activeRow: new Map([["Fix", true]]), groupOpen: new Map([["panels:Fix", true]]),
      focusedTerminal: new Map([["Fix", "shell"]]), handleRowSelect: () => true,
      openWorkspaceRow: (ws: Any, chat: Any) => opened.push(ws.key, chat.key),
      openContextMenu: (_: string, x: number, y: number, items: Any[]) => { menu = items; },
      worktrees: new Map([[projects.worktreeKey("host", "/wt"),
        { kind: "git", isMain: false, branch: "feature", worktreePath: "/wt" }]]),
      ...extra,
    };
    const node = ctx.fullNodes.get("Fix");
    const result = Node({ node, group: "Plan", depth: 2, trailContinues: [true, true], trailLast: true, ctx });
    const title = props(result, "WorkspaceRow");
    const body = WorkspaceRowBody({ ...title, root: { title: "Patch", provider: "codex", activeTurn: false } });
    return { ctx, result, title, body, row: props(body, "Row") };
  }
  const item = (id: string) => menu.find(item => item.id === id);
  return { render, props, item, archived, opened, AgentRow, Node,
    panelRows: (panels: Any) => PanelRows(props(WorkspacePanels(panels), "PanelRows")),
    resolveName: (item: Any) => AgentTitleRow({ item, title: item.agentTitle }).props.item };
}

test("nested worktree retains its own Open panels, terminal modes, badge, main chat and fold", () => {
  const app = sidebar();
  app.config.sortMode = "manual";
  app.config.rowLayout = "single";
  app.config.worktreeBadgeMode = "full";
  app.saved.nestedWorkspaces = ["Fix"];
  app.saved.expandedNodes = ["Main", "Plan", "Fix"];
  app.tabs.set("Fix", { items: [{ id: "file" }], focusedTabId: "file" });
  app.terminals.set("Fix", { scripts: [{ key: "run", id: "run" }], terminals: [{ key: "shell", id: "shell" }] });
  app.ctx().workspaceTerminals.setMap(app.terminals);
  app.update();
  const ui = rowComponents(app);
  for (const mode of ["rows", "chip"] as const) {
    app.config.terminalDisplay = mode;
    const { result, title, row } = ui.render();
    assert.equal(title.dragTarget.group, channels.rowBandGroup("Plan", "normal"));
    assert.equal(title.mergedMain, "Patch");
    assert.equal(title.runningBadge.tabCount, 1);
    assert.equal(title.runningBadge.count, mode === "rows" ? 2 : 0);
    const panels = ui.props(result, "Panels");
    assert.deepEqual([panels.workspaceKey, panels.group, panels.depth], ["Fix", "panels:Fix", 3]);
    const panelRows = ui.panelRows(panels);
    const file = ui.props(panelRows, "WorkspaceTabRow");
    assert.deepEqual([file.workspace.key, file.depth, file.focused], ["Fix", 4, true]);
    const terminals = findAll(panelRows, el => el.type === "Terminal");
    const contents = row.children(false);
    const content = ui.props(contents, "Content");
    assert.equal(content.worktree.spec.tone, "linked");
    assert.equal(ui.props(contents, "Bar").info.branch, "feature");
    if (mode === "rows") {
      assert.deepEqual(terminals.map(({ props: p }) => [p.item.ref.key, p.item.isScript, p.depth, p.active]),
        [["run", true, 4, false], ["shell", false, 4, true]]);
      assert.equal(content.terminals, null);
    } else {
      assert.equal(terminals.length, 0);
      const chips = content.terminals.type(content.terminals.props);
      assert.deepEqual(findAll(chips, el => el.type === "Count").map(el => [el.props.icon, el.props.count]),
        [["Play", 1], ["SquareTerminal", 1]]);
      row.onPress({});
      assert.deepEqual(ui.opened, ["Fix", "Patch"]);
    }
    const folded = ui.render({ nodeOpen: new Map() });
    assert.equal(folded.title.runningBadge.open, false);
    assert.equal(folded.title.runningBadge.count, title.runningBadge.count);
    assert.equal(findAll(folded.result, el => el.type === "Panels").length, 0);
  }
});

test("workspace menu resolves the creator on demand and can clear stale nesting after the parent disappears", () => {
  const app = sidebar();
  const ui = rowComponents(app);
  const plan = app.agents.find(a => a.ref.key === "Plan")!;
  ui.render().row.onContextMenu(1, 2);
  const nest = ui.item("nest-workspace");
  assert.equal(nest.icon, "IndentIncrease");
  assert.match(nest.description, /Last activity/);
  plan.title = "   ";
  assert.equal(ui.resolveName(nest).label, "Nest under parent chat");
  plan.title = "Plan 1234567890 and a long tail";
  const named = ui.resolveName(nest);
  assert.equal(named.label, "Nest under “Plan 1234567890…”");
  assert.ok(named.accessibilityHint.includes(plan.title) && named.accessibilityHint.includes("Fix"));
  nest.onPress();
  app.update();
  ui.render().row.onLongPress();
  const undo = ui.item("unnest-workspace");
  assert.deepEqual([undo.icon, undo.label], ["IndentDecrease", "Show under project"]);
  assert.ok(ui.resolveName(undo).accessibilityHint.includes(plan.title));
  for (const scope of [{ pinnedScope: true }, { filtering: true }, { focusedKey: "Main" }]) {
    ui.render(scope).row.onLongPress();
    assert.equal(ui.item("unnest-workspace"), undefined);
    assert.equal(ui.item("nest-workspace"), undefined);
  }
  for (const space of app.spaces) Object.assign(space, { project: null });
  app.update();
  assert.equal(app.ctx().workspaceProject.get("Fix"), tree.noProjectKey("host"));
  assert.ok(keys(app.ctx().fullNodes.get("Plan").children).includes("Fix"));
  app.spaces.find(w => w.ref.key === "Fix")!.parentAgent = null;
  app.update();
  assert.ok(!keys(app.ctx().fullNodes.get("Plan").children).includes("Fix"));
  ui.render().row.onContextMenu(0, 0);
  const stale = ui.item("unnest-workspace");
  assert.equal(stale.label, "Show at top level");
  assert.equal(stale.agentTitle, undefined);
  stale.onPress();
  app.update();
  assert.equal(app.saved.nestedWorkspaces, undefined);
  ui.render().row.onLongPress();
  assert.equal(ui.item("unnest-workspace"), undefined);
  assert.equal(ui.item("nest-workspace"), undefined);
});

test("archive menus and preflight use real ownership even while a nested worktree is viewed and starts running", async () => {
  const app = sidebar();
  app.agents.splice(app.agents.findIndex(a => a.ref.key === "Outline"), 1);
  app.config.sortMode = "manual";
  app.saved.expandedNodes = ["Main", "Plan", "Fix"];
  app.saved.nestedWorkspaces = ["Fix"];
  app.update();
  const ui = rowComponents(app);
  const { ctx, row } = ui.render();
  row.onLongPress();
  ui.item("archive").onPress();
  const plan = ui.AgentRow({ ctx, node: ctx.fullNodes.get("Plan"), depth: 1, open: true,
    dragTarget: { group: channels.rowBandGroup("Main", "locked"), key: "Plan" } });
  assert.equal(ctx.displaySummary.get("Plan").totalCount, 3);
  assert.equal(ui.props(plan, "Confirm").descendants, 0);
  ui.props(plan, "Row").onContextMenu(0, 0);
  ui.item("archive").onPress();
  const [fix, chat] = ui.archived;
  assert.deepEqual(plain(fix), { kind: "workspace", ref: wsRef("Fix"), worktree: true, hasChanges: true });
  assert.deepEqual(plain(chat), { kind: "agent", ref: chatRef("Plan") });
  const main = { kind: "workspace", ref: wsRef("Main"), worktree: false, hasChanges: false };
  const guard = ctx.archiveGuard;
  const initial = await guard.inspect([fix, chat], false);
  app.live.add("Fix");
  app.tabs.set("Fix", { items: [{ id: "demo", modified: false }] });
  app.terminals.set("Fix", { scripts: [{ id: "script" }], terminals: [{ id: "shell" }] });
  ctx.workspaceTerminals.setMap(app.terminals);
  app.update();
  const current = await guard.inspect([fix, chat], false);
  assert.equal(guard.current(fix, initial.get("Fix"), false), false);
  assert.deepEqual(plain(current.get("Fix")), { blocked: null, chats: 3, tabs: 1, terminals: 2, browser: "active" });
  assert.deepEqual(plain(current.get("Plan")), { blocked: null, chats: 0, tabs: 0, terminals: 0, browser: "none" });
  assert.equal((await guard.inspect([fix], true)).get("Fix").blocked, "changed");
  app.tabs.set("Fix", { items: [{ id: "demo", modified: true }] });
  assert.equal((await guard.inspect([fix], false)).get("Fix").blocked, "modified");
  app.tabs.clear();
  app.agents.find(a => a.ref.key === "Patch")!.status = "running";
  app.update();
  assert.equal(guard.current(fix, current.get("Fix"), false), false);
  assert.equal(guard.current(chat, current.get("Plan"), false), true);
  const refreshed = await guard.inspect([main, fix], false);
  assert.equal(refreshed.get("Fix").blocked, "changed");
  assert.deepEqual(plain(refreshed.get("Main")), { blocked: null, chats: 2, tabs: 0, terminals: 0, browser: "none" });
});

test("a single initiator keeps its running tasks while nesting splits it from the folded workspace title", () => {
  const app = sidebar();
  app.agents.splice(1, 2); // Leave just Plan in Main.
  const ui = rowComponents(app);
  const title = () => {
    const ctx = app.ctx();
    return ui.props(ui.Node({ ctx, node: ctx.fullNodes.get("Main"), group: root, depth: 0,
      trailContinues: [], trailLast: false }), "WorkspaceRow");
  };
  for (const mode of ["last_prompt", "manual", "last_activity"] as const) {
    app.config.sortMode = mode;
    app.saved.nestedWorkspaces = [];
    app.saved.expandedNodes = [];
    app.update();
    assert.equal(title().mergedMain, "Plan");
    assert.equal(title().runningBadge.active, 1);
    app.saved.nestedWorkspaces = ["Fix"];
    app.update();
    assert.equal(title().mergedMain, undefined);
    assert.equal(title().runningBadge.active, 1);
    assert.deepEqual(keys(app.ctx().fullNodes.get("Plan").children), ["Fix"]);
    app.saved.expandedNodes = ["Main"];
    app.update();
    assert.equal(title().mainVisible, true);
    assert.equal(title().runningBadge, null, "the visible Plan row now owns the subscription");
  }
});
