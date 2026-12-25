import assert from "node:assert/strict";
import { test } from "node:test";
import { PluginTranslationRuntime } from "@getpaseo/plugin/client/host";
import { extText } from "../client/sidebar/ext-strings.ts";
import { sidebarText } from "../client/sidebar-strings.ts";
import { contextMenuPages } from "../client/sidebar/context-menu-pages.ts";
import type { ContextMenuItem } from "../client/sidebar/context-menu.tsx";
import { rowBandGroup } from "../client/sidebar/drag-channels.ts";
import { worktreeBadge } from "../client/look.ts";
import * as names from "../client/workspace-naming.ts";
import * as projectRpc from "../shared/project-rpc.ts";
import * as running from "../shared/running-items.ts";
import * as selection from "../shared/sidebar-selection.ts";
import * as chats from "../shared/workspace-chats.ts";
import { computeGeometry, DEFAULT_SIDEBAR_SETTINGS } from "../shared/sidebar-settings.ts";
import { buildWorkspaceTree, withWorkspacePanels } from "../shared/workspace-tree.ts";
import { indexNodes, sessionBand, type TreeNode } from "../shared/tree.ts";
import { createReact, findAll, loadClient, plain, textOf, typeName } from "./helpers/client-sandbox.ts";
import { sessionContent } from "./helpers/session-presentation.ts";

const name = "Main · Documents and experiments with a very long workspace name";
const workspace = { kind: "workspace", hostId: "host", id: "workspace", key: "w" };
const agents = ["main", "peer", "worker"];
const owners = new Map(agents.map(key => [key, "w"]));
const tree = buildWorkspaceTree({
  workspaces: ["w"], agents, agentWorkspace: owners, workspaceProject: new Map([["w", "project"]]),
  workspaceParentAgent: new Map(), agentParent: new Map([["worker", "main"]]),
});
const projection = (main?: string) => {
  const blocks = withWorkspacePanels(tree, new Set(["w"]), new Map(), new Set(), main ? new Map([["w", main]]) : undefined);
  return indexNodes([{ projectKey: "project", roots: chats.separateChatRows(blocks, new Set(["w"])).get("w")! }]);
};

function harness(locale: string, compact: boolean) {
  const runtime = new PluginTranslationRuntime({ getLocale: () => locale, subscribe: () => () => {} });
  const actions: unknown[] = [];
  const descriptors = new Map();
  let menu: readonly ContextMenuItem[] = [];
  let workspaceReads = 0;
  const { react } = createReact();
  const sdk = {
    useTranslation: (table: typeof extText) => ({ t: runtime.t.bind(runtime, table) }),
    usePaseo: () => ({}),
    useAgent: (ref: { key: string }, select: (value: object) => unknown) =>
      select({ title: ref.key, provider: "codex", status: "idle", cwd: "/repo" }),
    useWorkspace: (_ref: unknown, select: (value: object) => unknown) => {
      workspaceReads++;
      return select({ name, title: name, indicator: "done", kind: "directory", directory: "/repo", pinnedAt: null });
    },
  };
  const modules = {
    "@getpaseo/plugin/client": sdk, "@getpaseo/plugin/client/ui": { useToast: () => ({}) },
    "../sidebar-strings": { sidebarText }, "../sidebar/ext-strings": { extText },
    "../keyed-store": { useKeyed: (store: Map<string, unknown>, key: string) => key ? store?.get(key) : undefined },
    "../workspace-naming": names, "../../shared/project-rpc": projectRpc, "../look": { worktreeBadge },
    "../marks": { ProviderMark: "ProviderMark", WorktreeBar: "WorktreeBar", isAgentTurnActive: () => false },
    "../archive": { useArchive: (target: unknown) => ({ begin: () => actions.push(target) }) },
    "../rename": { useCarrierRename: () => ({}), useAgentRename: () => ({ available: true }) },
    "./session-content": sessionContent, "./row": { Row: "Row", pinnedProject: () => undefined, titleStyle: () => ({}) },
  };
  const rows = loadClient("client/tree/session-rows.tsx", [], {
    react: { ...react, useEffect: (effect: () => void) => effect() }, modules,
  });
  const { Node } = loadClient("client/tree/node.tsx", [], { modules: {
    ...modules, "../../shared/running-items": running, "../../shared/tree": { sessionBand },
    "../sidebar/drag-channels": { rowBandGroup },
    "./context": { NO_NODES: [], TrailContext: { Provider: "Trail" }, DragTargetContext: { Provider: "Drag" } },
    "./running": { useRunning: () => [], runningFoldKeys: () => ({ closed: "c", opened: "o" }) },
    "./terminal-rows": { NO_TERMINAL_ITEMS: [] }, "./session-rows": rows,
    "./workspace-tab-rows": { WorkspacePanels: "WorkspacePanels" },
  } });
  const base = {
    p: {}, g: computeGeometry(DEFAULT_SIDEBAR_SETTINGS), settings: DEFAULT_SIDEBAR_SETTINGS,
    compact, ownHost: "host", workspaceRefs: new Map([["w", workspace]]), agentWorkspace: owners,
    agentRefs: new Map(agents.map(key => [key, { kind: "agent", id: key, key, hostId: "host" }])),
    mainChats: new Map(), legacyPins: new Map(), levelPinned: new Map(), topPinned: new Map(),
    separateWorkspaceInfo: new Map([["w", { name, branch: null }]]),
    canMoveItem: () => false, unreadUnder: () => ["chat"], retitleAvailable: () => false,
    nodeOpen: new Map([["main", true]]), groupOpen: new Map([["panels:w", true]]),
    workspaceTerminals: new Map([["w", { scripts: [{ id: "script" }], terminals: [{ id: "t1" }, { id: "t2" }] }]]),
    workspaceTabs: new Map([["w", { items: [{ id: "file" }], focusedTabId: "file" }]]),
    activeRow: new Map([["w", true]]), focusedTerminal: new Map([["w", "t1"]]),
    setRowDescriptor: (key: string, value: unknown) => descriptors.set(key, value),
    setWorkspaceChats: (...args: unknown[]) => actions.push(args),
    setMainChat: (...args: unknown[]) => actions.push(args),
    setPins: (...args: unknown[]) => actions.push(args),
    openContextMenu: (_s: string, _x: number, _y: number, items: ContextMenuItem[]) => { menu = items; },
  };
  function render(node: TreeNode, overrides = {}, depth = 0) {
    const ctx = { ...base, ...overrides };
    const root = Node({ node, group: "project:p", depth, trailContinues: [], trailLast: true, ctx });
    let el = findAll(root, e => e.type === rows.WorkspaceRow || e.type === rows.AgentRow)[0]!;
    const band = el.props.dragTarget.group;
    while (typeof el.type === "function") el = (el.type as Function)(el.props);
    const row = findAll(el, e => e.type === "Row")[0]!.props;
    if (compact) row.onLongPress();
    else row.onContextMenu(12, 34);
    const items = new Map(menu.map(item => [item.id, item]));
    const body = row.children(false);
    const metadata = findAll(body, e => typeName(e) === "SubLine").map(e => e.props.right);
    return { band, row, body, items, pages: contextMenuPages(menu)!,
      panels: findAll(root, e => e.type === "WorkspacePanels"),
      chips: findAll([body, ...metadata], e => typeName(e) === "TerminalChips") };
  }
  return { actions, descriptors, render, rows, modules, workspaceReads: () => workspaceReads, dispose: () => runtime.dispose() };
}

for (const [locale, compact] of [["zh-CN", false], ["en", true], ["ko", true]] as const) {
  test(`${locale} ${compact ? "long press" : "right click"} exposes only effective grouping actions and chat-scoped archive`, () => {
    const ui = harness(locale, compact);
    const labels = extText.resources[locale] as Record<string, string>;
    const header = tree[0]!.roots[0]!;
    const grouped = { separateWorkspaceInfo: new Map() };
    const action = (node: TreeNode, changes = {}, depth = 0) =>
      ui.render(node, { ...grouped, ...changes }, depth).items.get("workspace-chats");
    const split = action(header)!;
    assert.equal(split.icon, "List");
    assert.equal(split.label, labels.separateChats);
    assert.equal(split.description, labels.separateChatsDescription);
    assert.ok(split.accessibilityHint?.includes(name));
    split.onPress();
    for (const flags of [{ filtering: true }, { focusedKey: "w" }, { pinnedScope: true },
      { topPinned: new Map([["w", true]]) }, { levelPinned: new Map([["w", true]]) }]) {
      assert.equal(action(header, flags), undefined);
    }
    assert.equal(action(header, {}, 1), undefined, "Inactive");
    assert.equal(action({ kind: "workspace", key: "w", agentKey: null, children: [] }), undefined);
    assert.equal(action(header.children[0]!, {}, 1), undefined);
    const before = ui.workspaceReads();
    const displayed = projection();
    for (const id of ["main", "peer"]) {
      const { items, pages, row, band } = ui.render(displayed.get(id)!);
      const restore = items.get("workspace-chats")!;
      assert.ok(pages.main.some(item => typeof item !== "string" && item.id === restore.id));
      assert.equal(restore.icon, "ListTree");
      assert.equal(restore.label, labels.groupChats);
      assert.equal(restore.description, labels.groupChatsDescription.replace("{{name}}", name.slice(0, 23) + "…"));
      assert.equal(restore.accessibilityHint, labels.groupChatsDescription.replace("{{name}}", name));
      assert.equal(band, "rows:project:p:normal");
      assert.equal(row.pin, undefined, "no hover shortcut to a disabled pin");
      assert.equal(items.get("pin")!.disabled, true);
      assert.equal(items.get("pin")!.disabledReason, labels.groupBeforePin);
      items.get("pin")!.onPress();
      assert.equal(items.has("project-pin"), false);
      assert.equal(items.has("archive-chat"), false);
      assert.equal(ui.descriptors.get(id).workspaceRef, null);
      assert.equal(ui.descriptors.get(id).pinDisabled, true);
      items.get("archive")!.onPress();
      restore.onPress();
    }
    assert.equal(ui.render(displayed.get("worker")!, {}, 1).items.has("workspace-chats"), false);
    const saved = ui.render(displayed.get("main")!, { legacyPins: new Map([["main", true]]) });
    assert.equal(saved.band, "rows:project:p:normal");
    assert.equal(saved.row.pin, undefined);
    assert.equal(saved.items.get("pin")!.label, labels.unpinLevel);
    assert.equal(saved.items.get("pin")!.disabled, false);
    saved.items.get("pin")!.onPress();
    assert.equal(ui.workspaceReads(), before, "promoted rows add no workspace subscription");
    const target = (key: string) => ({ kind: "agent", ref: { kind: "agent", hostId: "host", id: key, key } });
    assert.deepEqual(plain(ui.actions), [["w", true],
      target("main"), ["w", false], target("peer"), ["w", false],
      [["main"], false]]);
    assert.equal(ui.descriptors.get("main").archiveTarget.kind, "agent");
    assert.equal(ui.descriptors.get("main").archiveTarget.ref.key, "main");
    const busy = ui.render(displayed.get("main")!, { archiveStore: new Map([["main", { hasActiveDescendants: true }]]) });
    assert.ok(busy.items.get("archive")!.disabled);
    ui.dispose();
  });
}

test("Open panels, terminal/script rows and chips move together to the selected main chat and back", () => {
  const ui = harness("en", false);
  for (const main of [undefined, "peer", "worker", undefined]) {
    const owner = main ?? "main";
    const displayed = projection(main);
    for (const id of agents) {
      const node = displayed.get(id)!;
      const flags = { mainChats: main ? new Map([["w", main]]) : new Map() };
      const rows = ui.render(node, flags, id === "worker" ? 1 : 0);
      assert.equal(rows.panels.length, Number(id === owner));
      assert.equal(rows.chips.length, 0);
      if (id === owner) {
        const panel = rows.panels[0]!.props;
        assert.equal(panel.workspaceKey, "w");
        assert.equal(panel.group, "panels:w");
        assert.ok(panel.open);
        assert.equal(panel.focusedTabId, "file");
        assert.equal(panel.focusedTerminalId, "t1");
        assert.equal(panel.terminals.length, 3);
        assert.equal(panel.tabs.length, 1);
      }
      for (const rowLayout of ["quiet", "single", "two-line"]) {
        const chip = ui.render(node, { ...flags, settings: { ...DEFAULT_SIDEBAR_SETTINGS, rowLayout, terminalDisplay: "chip" } });
        assert.equal(chip.chips.length, Number(id === owner));
        assert.equal(chip.panels.length, Number(id === owner), "file tabs remain in Open panels");
        if (id !== owner) continue;
        assert.equal(chip.panels[0]!.props.terminals.length, 0);
        assert.equal(chip.chips[0]!.props.workspaceKey, "w");
        const counts = ui.rows.TerminalChips(chip.chips[0]!.props);
        assert.deepEqual(findAll(counts, e => e.props.count).map(e => e.props.count), [1, 2]);
      }
    }
  }
  const choose = ui.render(projection().get("peer")!).items.get("main-chat")!;
  choose.onPress();
  ui.render(projection("peer").get("peer")!, { mainChats: new Map([["w", "peer"]]) }).items.get("main-chat")!.onPress();
  assert.deepEqual(plain(ui.actions), [["w", "peer"], ["w", null]]);
  const empty: TreeNode = { kind: "workspace", key: "w", agentKey: null, children: [] };
  assert.equal(ui.render(empty).panels.length, 1);
  assert.equal(ui.render(empty, { settings: { ...DEFAULT_SIDEBAR_SETTINGS, terminalDisplay: "chip" } }).chips.length, 1);
  ui.dispose();
});

test("a linked worktree keeps its badge and a mixed batch cannot pin separate chats", () => {
  const ui = harness("en", false);
  const node = projection().get("peer")!;
  const settings = { ...DEFAULT_SIDEBAR_SETTINGS, rowLayout: "single", worktreeBadgeMode: "full" };
  const linked = { kind: "git", isMain: false, worktreePath: "/repo", mainWorktreePath: "/root", branch: "topic" };
  const worktrees = new Map([[projectRpc.worktreeKey("host", "/repo"), linked]]);
  const ordinary = ui.render(node, { settings });
  const worktree = ui.render(node, { worktrees, settings });
  assert.equal(findAll(ordinary.body, e => e.type === "WorktreeBadge").length, 0);
  assert.equal(findAll(worktree.body, e => e.type === "WorktreeBadge")[0]!.props.spec.tone, "linked");
  const remote = ui.render(node, { settings, separateWorkspaceInfo: new Map([["w", { name, branch: "remote-topic" }]]) });
  assert.match(textOf(remote.body), /remote-topic/);
  assert.doesNotMatch(textOf(ordinary.body), /remote-topic/);
  assert.equal(worktree.items.get("workspace-chats")!.icon, "ListTree");
  ui.render(tree[0]!.roots[0]!, { separateWorkspaceInfo: new Map() });
  const { useBatchController } = loadClient("client/sidebar/batch-actions.tsx", [], { modules: {
    ...ui.modules, "../../shared/sidebar-selection": selection,
  } });
  const batch = useBatchController({ selectedItems: [...ui.descriptors.values()], retitleAvailable: () => false });
  assert.deepEqual(batch.pinItems.map((row: TreeNode) => row.key), ["w"]);
  ui.dispose();
});
