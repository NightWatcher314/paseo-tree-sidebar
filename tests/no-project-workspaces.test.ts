import assert from "node:assert/strict";
import { test } from "node:test";
import { createKeyedStore, type KeyedStore } from "../client/keyed-store.ts";
import { sidebarText } from "../client/sidebar-strings.ts";
import { extText } from "../client/sidebar/ext-strings.ts";
import { chatText } from "../client/chat-strings.ts";
import { contextMenuPages } from "../client/sidebar/context-menu-pages.ts";
import type { ContextMenuItem } from "../client/sidebar/context-menu.tsx";
import { createSidebarChannels, projectBandGroup } from "../client/sidebar/drag-channels.ts";
import type { OrderEditorData } from "../client/sidebar/order-editor.tsx";
import * as draft from "../shared/order-draft.ts";
import * as order from "../shared/project-order.ts";
import * as perf from "../shared/sidebar-perf.ts";
import { foldableProjectKeys, hoistPinnedProjects } from "../shared/sidebar-logic.ts";
import { EMPTY_COLLAPSE_STATE, isProjectPinned, moveProjectPin, toggleProjectPin } from "../shared/sidebar-state.ts";
import * as trees from "../shared/tree.ts";
import { createReact, findAll, loadClient, plain, textOf, typeName, type El } from "./helpers/client-sandbox.ts";
import { channelInput } from "./helpers/drag-sandbox.ts";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;

const translate = (table: { resources: { en: Record<string, string> } }) => ({
  t: (key: string, args?: Record<string, unknown>) =>
    (table.resources.en[key] ?? key).replace(/\{\{(\w+)\}\}/g, (_, k) => String(args?.[k] ?? "")),
});

// The sidebar's project keys and order keys: a host's project-less workspaces take that host
// with an empty root folder, like `rootOf` and `hostOf` in NestedSidebar.
const NO_H1 = trees.noProjectKey("h1");
const NO_H2 = trees.noProjectKey("h2");
const projectHost: Record<string, string> = { a: "h1", b: "h1", c: "h2" };
const hostOf = (key: string) => trees.noProjectHostId(key) ?? projectHost[key] ?? null;
const rootOf = (key: string) => {
  const host = trees.noProjectHostId(key);
  return host !== null ? order.projectOrderKey(host, "") : order.projectOrderKey(projectHost[key]!, "/" + key);
};

function loadProject() {
  const { react, mount } = createReact();
  const mod = loadClient<Any>("client/tree/project.tsx", ["ProjectBlock", "NoProjectRow"], {
    react: { ...react, useContext: () => null },
    modules: {
      "@getpaseo/plugin/client": {
        useProject: () => ({ displayName: "Empty", rootPath: "/empty" }),
        useTranslation: translate,
      },
      "@getpaseo/plugin/client/ui": {
        Icon: "Icon",
        ProjectIcon: "ProjectIcon",
        copyText: async () => {},
        useToast: () => ({ show() {}, error() {} }),
      },
      "../../shared/tree": trees,
      "../marks": { WorkspaceActivityMark: "WorkspaceActivityMark" },
      "../chat-strings": { chatText },
      "../hide-project": {
        DeleteProjectModal: "DeleteProjectModal",
        HideProjectModal: "HideProjectModal",
        useDeleteProject: () => ({ available: false, begin() {} }),
        useHideProject: () => ({ confirming: false, begin() {} }),
      },
      "../sidebar-strings": { sidebarText },
      "../keyed-store": {
        useKeyed: <T>(store: KeyedStore<T>, key: string) => (key ? store.get(key) : undefined),
      },
      "../sidebar/context-menu": { ContextMenuArea: "ContextMenuArea" },
      "../sidebar/ext-strings": { extText },
      "./context": {
        EMPTY_LAST_TRAIL: { continues: [], last: true },
        EMPTY_MID_TRAIL: { continues: [], last: false },
        IDLE_CONTINUES: [false],
        NO_NODES: [],
        TrailContext: { Provider: "TrailProvider" },
        DragTargetContext: { Provider: "DragTargetProvider" },
      },
      "./row": {
        DragItem: "DragItem",
        Row: "Row",
        titleStyle: () => ({}),
        FoldGlyph: "FoldGlyph",
        Glyph: "Glyph",
        HoverButton: "HoverButton",
        useDragSource: () => ({}),
        useRowHover: () => ({ hovered: false, onPointerEnter() {}, onPointerLeave() {} }),
      },
      "./batch-row": { SessionBatchRow: "SessionBatchRow" },
      "./node": { Node: "Node" },
      "./section-heading": {
        HeadingPin: "HeadingPin",
        headingIconSize: () => 14,
        SectionHeading: ({ label }: { label: string }) => ({ type: "Text", props: { children: label } }),
      },
    },
  });
  return { ...mod, mount };
}

/** A header context for the project-less group of `srv_1`, at `index` of `last` in its band. */
function headerCtx({ pinned = false, open = false, compact = false, canMove = true, index = 0, last = 1 } = {}) {
  const calls: unknown[][] = [];
  const menus: Array<{ title: string; items: ContextMenuItem[] }> = [];
  const projectKey = trees.noProjectKey("srv_1");
  const emptyStore = createKeyedStore<Any>(new Map());
  const ctx = {
    projectRefs: new Map(),
    projectOpen: createKeyedStore<boolean>(new Map([[projectKey, open]])),
    projectPinned: createKeyedStore<boolean>(new Map([[projectKey, pinned]])),
    projectActivity: createKeyedStore<readonly { status: string; count: number }[]>(
      new Map([[projectKey, [{ status: "running", count: 1 }]]]),
    ),
    activeWorkspaceProject: createKeyedStore<boolean>(new Map([[projectKey, true]])),
    activeProjectRoot: emptyStore,
    runningProjectRoots: emptyStore,
    projectPartitions: emptyStore,
    groupCaps: emptyStore,
    groupOpen: emptyStore,
    projectIndex: createKeyedStore(new Map([[projectKey, { index, last }]])),
    p: { foreground: "#fff", muted: "#888", guide: "#333", hover: "#222", pressed: "#111" },
    g: { rowMinHeight: 28, rowPaddingY: 4, x0: 14, projectGapBelow: 2, projectBlockGap: 8 },
    settings: { showProjectIcons: true, keepActiveVisibleWhenCollapsed: false, keepRunningVisibleWhenCollapsed: false },
    compact,
    selectionActive: false,
    chatProjects: new Map(),
    hostLabel: (id: string) => (id === "srv_1" ? "Workstation" : null),
    projectsGroup: (_key: string, isPinned: boolean) => projectBandGroup("srv_1", isPinned),
    rootGroup: () => order.rootsGroup(order.projectOrderKey("srv_1", "")),
    toggleProject: (key: string) => calls.push(["toggleProject", key]),
    toggleProjectPin: (key: string) => calls.push(["toggleProjectPin", key]),
    unreadInProject: () => ["a1"],
    markRead: (keys: readonly string[]) => calls.push(["markRead", keys]),
    canMoveItem: () => canMove,
    moveItem: (group: string, key: string, delta: number) => calls.push(["moveItem", group, key, delta]),
    guard: <T extends (...args: Any[]) => Any>(fn: T) => fn,
    openContextMenu: (title: string, _x: number, _y: number, items: ContextMenuItem[]) => {
      menus.push({ title, items });
    },
  };
  return { ctx, calls, menus, projectKey };
}

const foldOptions = {
  isChatProject: (key: string) => key === "general",
  workspaceStatus: new Map(),
  isTopPinned: () => false,
  isLevelPinned: () => false,
};

test("unstarted General chats give neither a header fold nor a target for Collapse all", () => {
  const { ProjectBlock, ProjectRow, mount } = loadProject();
  const { ctx } = headerCtx();
  const general = {
    projectKey: "general", roots: [], idle: [{ key: "idle", kind: "workspace", agentKey: null, children: [] }],
  } as const;
  const other = { ...general, projectKey: "other" };
  ctx.projectRefs.set("general", { key: "general", hostId: "srv_1", id: "general" });
  ctx.chatProjects.set("general", true);
  ctx.projectOpen.setMap(new Map([["general", true], ["other", false]]));
  const targets = foldableProjectKeys([general, other], foldOptions);
  assert.deepEqual([...targets], ["other"]);
  assert.equal([...targets].some(key => ctx.projectOpen.get(key)), false);
  assert.equal(foldableProjectKeys([general], foldOptions).size, 0);
  const block = mount(() => ProjectBlock({ project: general, expandable: targets.has("general"), ctx }), null).tree();
  assert.equal(findAll(block, el => el.type === ProjectRow)[0]!.props.open, undefined);
  assert.equal(findAll(block, el => ["View", "TrailProvider", "Node"].includes(typeName(el))).length, 0);
  for (const promotion of [
    { isTopPinned: () => true }, { isLevelPinned: () => true },
    { workspaceStatus: new Map([["idle", [{ bucket: "running" as const, count: 1 }]]]) },
  ]) {
    assert.ok(foldableProjectKeys([general], { ...foldOptions, ...promotion }).has("general"));
  }
});

test("an empty project is a single header with a working + and no fold, rail or child action", () => {
  const { ProjectBlock, ProjectRow, mount } = loadProject();
  for (const open of [false, true]) {
    const { ctx, menus, calls } = headerCtx({ compact: true });
    const ref = { key: "empty", hostId: "srv_1", id: "empty" };
    ctx.projectRefs.set(ref.key, ref);
    ctx.projectOpen.setMap(new Map([[ref.key, open]]));
    const context = { ...ctx, beginNavigation: () => ({ navigation: { openProject: (p: unknown) => calls.push([p]) } }) };
    const render = (idle: readonly trees.TreeNode[]) => {
      const project = { projectKey: ref.key, roots: [], idle };
      const expandable = foldableProjectKeys([project], foldOptions).has(ref.key);
      return mount(() => ProjectBlock({ project, expandable, ctx: context }), null).tree();
    };
    const block = render([]);
    const header = findAll(block, el => el.type === ProjectRow)[0]!;
    assert.equal(header.props.open, undefined);
    assert.equal(findAll(block, el => ["StartChatRow", "View", "TrailProvider", "Node"].includes(typeName(el))).length, 0);
    assert.equal(findAll(block, el => el.type === "DragItem")[0]!.props.paddingBottom, 2);
    const title = mount(() => ProjectRow(header.props), null).tree();
    const buttons = findAll(title, el => el.type === "Pressable");
    assert.equal(buttons[0]!.props["aria-expanded"], undefined);
    assert.equal(buttons[0]!.props.onPress, undefined);
    buttons[0]!.props.onLongPress();
    assert.equal(menus[0]!.items.some(item => item.id === "toggle-project"), false);
    buttons.find(el => el.props.accessibilityLabel === "New workspace in Empty · Workstation")!.props.onPress();
    assert.deepEqual(calls, [[ref]]);
    const withIdle = render([{ key: "idle", kind: "workspace", agentKey: null, children: [] }]);
    assert.equal(findAll(withIdle, el => el.type === ProjectRow)[0]!.props.open, open);
  }
});

test("ProjectBlock gives a host's project-less workspaces a NoProjectRow in the project bands", () => {
  const { ProjectBlock, NoProjectRow, mount } = loadProject();
  const { ctx, projectKey } = headerCtx({ pinned: true });
  const blockTree = mount(
    () => ProjectBlock({
      project: { projectKey, roots: [{ kind: "workspace", key: "w1", agentKey: "a1", children: [] }] },
      expandable: true,
      ctx,
    }),
    null,
  ).tree() as El;

  const headerEl = findAll(blockTree, (el) => el.type === NoProjectRow)[0];
  assert.ok(headerEl, "ProjectBlock should render NoProjectRow for synthetic no-project keys");
  assert.equal(headerEl.props.projectKey, projectKey);
  assert.equal(headerEl.props.hostId, "srv_1");
  assert.equal(headerEl.props.open, false);
  // The block is a drag item in the host's pinned project band, like any pinned project.
  const dragItem = findAll(blockTree, (el) => typeName(el) === "DragItem")[0]!;
  assert.deepEqual(plain(dragItem.props.target), { group: "projects:srv_1:pinned", key: projectKey });
  // It has no folder to start a chat in.
  assert.equal(findAll(blockTree, (el) => typeof el.type === "function" && el.type.name === "StartChatRow").length, 0);

  const tree = mount(() => NoProjectRow(headerEl.props), null).tree() as El;
  const headingEl = findAll(tree, (el) => typeof el.type === "function")[0];
  assert.equal(headingEl?.props.label, "No project");
  assert.equal(headingEl?.props.icon, null);
  assert.equal(findAll(tree, (el) => typeName(el) === "WorkspaceActivityMark").length, 1);
  const pressable = findAll(tree, (el) => typeName(el) === "Pressable")[0]!;
  assert.equal(pressable.props.accessibilityLabel, "No project · Workstation");
  assert.deepEqual(plain(pressable.props.accessibilityState), { selected: true });
});

test("the project-less header pins, folds, reads and moves within its band through the project actions", () => {
  const { NoProjectRow, mount } = loadProject();
  const { ctx, calls, menus, projectKey } = headerCtx({ open: true, index: 0, last: 1 });
  const tree = mount(() => NoProjectRow({ projectKey, hostId: "srv_1", open: true, ctx }), null).tree() as El;

  // The pin follows the title: hidden until hover while unpinned, a button on desktop.
  const pin = findAll(tree, (el) => typeName(el) === "HeadingPin")[0]!;
  assert.equal(pin.props.pinned, false);
  assert.equal(pin.props.label, sidebarText.resources.en.pinProject);
  pin.props.onPress();
  const pressable = findAll(tree, (el) => typeName(el) === "Pressable")[0]!;
  pressable.props.onPress();
  assert.equal(pressable.props.onLongPress, undefined, "desktop opens the menu with a right click");

  findAll(tree, (el) => typeName(el) === "ContextMenuArea")[0]!.props.onContextMenu(10, 20);
  assert.equal(menus[0]!.title, "No project · Workstation");
  const items = menus[0]!.items;
  assert.deepEqual(plain(items.map((item) => item.id)), ["toggle-project", "toggle-project-pin", "mark-read", "move-up", "move-down"]);
  const byId = new Map(items.map((item) => [item.id, item]));
  assert.equal(byId.get("toggle-project")!.label, "Collapse");
  assert.equal(byId.get("move-up")!.disabled, true, "the first in its band cannot move up");
  assert.equal(byId.get("move-down")!.disabled, false);
  byId.get("toggle-project-pin")!.onPress();
  byId.get("mark-read")!.onPress();
  byId.get("move-down")!.onPress();
  byId.get("move-up")!.onPress();
  assert.deepEqual(plain(calls), [
    ["toggleProjectPin", projectKey],
    ["toggleProject", projectKey],
    ["toggleProjectPin", projectKey],
    ["markRead", ["a1"]],
    ["moveItem", "projects:srv_1:normal", projectKey, 1],
    ["moveItem", "projects:srv_1:normal", projectKey, -1],
  ]);
  // With few actions and no folder, the menu stays on one page.
  assert.equal(contextMenuPages(items), null);
});

test("a pinned project-less header moves in the pinned band; compact shows a static pin and a long-press menu", () => {
  const { NoProjectRow, mount } = loadProject();
  const pinned = headerCtx({ pinned: true, compact: true, index: 1, last: 1 });
  const tree = mount(() => NoProjectRow({ projectKey: pinned.projectKey, hostId: "srv_1", open: false, ctx: pinned.ctx }), null)
    .tree() as El;
  const pin = findAll(tree, (el) => typeName(el) === "HeadingPin")[0]!;
  assert.equal(pin.props.pinned, true);
  assert.equal(pin.props.onPress, undefined, "compact layouts show the mark without a button");
  findAll(tree, (el) => typeName(el) === "Pressable")[0]!.props.onLongPress();
  const items = new Map(pinned.menus[0]!.items.map((item) => [item.id, item]));
  assert.equal(items.get("toggle-project-pin")!.label, sidebarText.resources.en.unpinProject);
  assert.equal(items.get("move-down")!.disabled, true, "the last in its band cannot move down");
  items.get("move-up")!.onPress();
  assert.deepEqual(plain(pinned.calls), [["moveItem", "projects:srv_1:pinned", pinned.projectKey, -1]]);

  // Without a move in its band (an automatic sort for normal projects) the menu has no moves.
  const fixed = headerCtx({ canMove: false });
  const fixedTree = mount(() => NoProjectRow({ projectKey: fixed.projectKey, hostId: "srv_1", open: false, ctx: fixed.ctx }), null)
    .tree() as El;
  findAll(fixedTree, (el) => typeName(el) === "ContextMenuArea")[0]!.props.onContextMenu(0, 0);
  assert.deepEqual(plain(fixed.menus[0]!.items.map((item) => item.id)), ["toggle-project", "toggle-project-pin", "mark-read"]);
});

test("project-less groups take one order slot per host, keyed apart from real folders", () => {
  assert.equal(rootOf(NO_H1), '["h1",""]');
  assert.notEqual(rootOf(NO_H1), rootOf(NO_H2));
  // Pinning stores the order key, like any project; pinned ones lead their host section.
  let state = toggleProjectPin(EMPTY_COLLAPSE_STATE, rootOf(NO_H1));
  assert.equal(isProjectPinned(state, rootOf(NO_H1)), true);
  state = toggleProjectPin(state, rootOf("a"));
  state = moveProjectPin(state, rootOf(NO_H1), rootOf("a"), true);
  assert.deepEqual(state.pinnedProjects, [rootOf("a"), rootOf(NO_H1)]);
  const blocks = ["b", NO_H1, "a"].map((projectKey) => ({ projectKey }));
  assert.deepEqual(hoistPinnedProjects(blocks, state.pinnedProjects, (b) => rootOf(b.projectKey)).map((b) => b.projectKey),
    ["a", NO_H1, "b"]);
  const pinnedRoots = new Set(state.pinnedProjects);
  const index = perf.computeProjectIndex([{ projectKey: "a" }, { projectKey: NO_H1 }, { projectKey: "b" }, { projectKey: NO_H2 }],
    hostOf, (key) => pinnedRoots.has(rootOf(key)));
  assert.deepEqual(plain(Object.fromEntries(index)), {
    a: { index: 0, last: 1 }, [NO_H1]: { index: 1, last: 1 }, b: { index: 0, last: 0 }, [NO_H2]: { index: 0, last: 0 },
  });
});

test("menu moves of a project-less group stay in its host and band", () => {
  // Displayed: host h1 then h2, pinned projects first in each.
  const blocks = [NO_H1, "a", "b", "c", NO_H2].map((projectKey) => ({ projectKey }));
  const baseOrder = ["a", NO_H1, "b", "c", NO_H2].map(rootOf);
  const { input, writes } = channelInput({
    blocks, hostOf, rootOf, baseOrder, pinnedProjectRoots: new Set([rootOf(NO_H1)]),
  });
  const channels = createSidebarChannels(input);
  // Alone in h1's pinned band: nothing to swap with. Normal moves keep its pinned slot.
  channels.moveItem(projectBandGroup("h1", true), NO_H1, 1);
  channels.moveItem(projectBandGroup("h1", false), "a", 1);
  channels.moveItem(projectBandGroup("h2", false), NO_H2, -1);
  assert.deepEqual(plain(writes), [
    ["saveProjectOrder", ["b", NO_H1, "a", "c", NO_H2].map(rootOf)],
    ["saveProjectOrder", ["a", NO_H1, "b", NO_H2, "c"].map(rootOf)],
  ]);

  const pinnedBoth = channelInput({
    blocks: [NO_H1, "a", "b"].map((projectKey) => ({ projectKey })), hostOf, rootOf, baseOrder,
    pinnedProjectRoots: new Set([rootOf(NO_H1), rootOf("a")]), canDragProjects: false,
  });
  const pinnedChannels = createSidebarChannels(pinnedBoth.input);
  assert.equal(pinnedChannels.canMove(projectBandGroup("h1", true)), true, "pins reorder in every sort mode");
  assert.equal(pinnedChannels.canMove(projectBandGroup("h1", false)), false);
  pinnedChannels.moveItem(projectBandGroup("h1", true), NO_H1, 1);
  assert.deepEqual(plain(pinnedBoth.writes), [["moveProjectPin", rootOf(NO_H1), rootOf("a"), true]]);
});

function editor(data: OrderEditorData) {
  const { react, mount } = createReact();
  const ctx = loadClient("client/tree/context.ts");
  const drag = loadClient("client/sidebar/use-sidebar-drag.ts", [], {
    react, globals: { setInterval: () => 1, clearInterval() {} },
    modules: {
      "react-native": { PanResponder: { create: (panHandlers: unknown) => ({ panHandlers }) } },
      "../../shared/project-order": order, "../../shared/sidebar-perf": perf,
      "../tree/context": ctx, "../keyed-store": { createKeyedStore, useKeyedStore: (map: unknown) => map },
    },
  });
  const { OrderEditor } = loadClient("client/sidebar/order-editor.tsx", [], {
    react, modules: {
      "@getpaseo/plugin/client": { useTranslation: () => ({ t: (key: string) => key }) },
      "../../shared/order-draft": draft, "../../shared/project-order": order,
      "../tree/context": ctx, "./use-sidebar-drag": drag, "../tree/row": { SOLID_PIN_SVG: "<svg pin/>" },
    },
  });
  const commits: draft.UnifiedOrderChanges[] = [];
  const view = mount(OrderEditor, {
    data, p: {}, filtering: false, manual: { project: true, row: true }, compact: false,
    onCancel() {},
    async onCommit(change: draft.UnifiedOrderChanges) { commits.push(change); return true; },
  });
  const rows = () => findAll(view.tree(), (node) => typeName(node) === "MoveRow").map((row): Any => row.props);
  const press = (name: string) => {
    const button = findAll(view.tree(), (node) => node.type === "Pressable" &&
      (textOf(node) === name || node.props.accessibilityLabel === name))[0];
    assert.ok(button, name);
    return button.props.onPress();
  };
  return { view, rows, commits, press };
}

test("the order editor names project-less groups and reorders them in the pinned and normal bands", async () => {
  const workspace = (key: string) => ({ key, kind: "workspace" as const, agentKey: null, children: [] });
  const orphans = { projectKey: NO_H1, roots: [workspace("w1"), workspace("w2")] };
  const forest = [{ projectKey: NO_H2, roots: [] }, { projectKey: "c", roots: [] },
    orphans, { projectKey: "a", roots: [] }, { projectKey: "b", roots: [] }];
  const meta = (projectKey: string) => trees.isNoProjectKey(projectKey)
    ? { name: "No project", rootPath: "", hostId: hostOf(projectKey)! }
    : { name: "Project " + projectKey, rootPath: "/" + projectKey, hostId: hostOf(projectKey)! };
  const data: OrderEditorData = {
    forest, originalTree: forest, rootOf, hostOf, hostLabel: (id) => id.toUpperCase(),
    rootGroup: (key) => order.rootsGroup(rootOf(key)),
    nodeOrders: (key) => order.nodesFor({}, order.rootsGroup(rootOf(key)), order.rootsGroup(key)),
    baseOrder: ["a", NO_H1, "b", "c", NO_H2].map(rootOf),
    pinnedProjects: [rootOf(NO_H2)],
    levelPinOrder: new Map(), movedPins: new Set(),
    activeProjectKey: NO_H1,
    searchIndex: {
      projectMeta: new Map(forest.map(({ projectKey }) => [projectKey, meta(projectKey)])),
      rowMeta: new Map([["w1", { title: "First", provider: null, branch: null }], ["w2", { title: "Second", provider: null, branch: null }]]),
    },
    setPinGroups() {}, setTopPinOrder() {}, setHostPins() {}, setProjectPins() {}, setLevelPins() {},
  };
  const { rows, press, commits, view } = editor(data);
  // Host sections follow the sidebar; each lists its pinned band first.
  assert.deepEqual(rows().map((row) => [row.group.id, row.row.label]), [
    ["projects:pinned:\"h2\"", "No project"],
    ["projects:\"h2\"", "Project c"],
    ["projects:\"h1\"", "Project a"],
    ["projects:\"h1\"", "No project"],
    ["projects:\"h1\"", "Project b"],
  ]);
  assert.match(textOf(view.tree()), /hostPinned.*H2.*H1/);
  assert.equal(rows()[0].group.keys.length, 1, "alone in its pinned band");
  rows()[3].onMove(-1);
  // The row tab opens on the active project-less group; the project picker names each host's.
  press("tabRows");
  assert.match(textOf(view.tree()), /No project/);
  press("project · No project");
  assert.match(textOf(view.tree()), /No project · H2.*No project · H1/);
  press("No project · H1");
  assert.deepEqual(rows().map((row) => row.row.label), ["First", "Second"]);
  rows()[0].onMove(1);
  await press("done");
  assert.deepEqual(plain(commits), [{
    projectOrder: [NO_H1, "a", "b", "c", NO_H2].map(rootOf),
    nodes: { [order.rootsGroup(rootOf(NO_H1))]: ["w2", "w1"] },
  }]);
});

test("ForeignProjectChip and CardProject label synthetic no-project keys", () => {
  const { react, mount } = createReact();
  const projectKey = trees.noProjectKey("srv_1");
  const { ForeignProjectChip } = loadClient<Any>("client/tree/row.tsx", ["ForeignProjectChip"], {
    react,
    modules: {
      "./reveal": { useReveal: () => ({}) },
      "./hover-card": { RowCard: "RowCard", useRowCard: () => ({}) },
      "./capsule-popover": { DismissRowCard: "DismissRowCard", useCapsulePopover: () => ({}) },
      "@getpaseo/plugin/client": { useProject: () => null, useTranslation: translate },
      "@getpaseo/plugin/client/ui": { Icon: "Icon" },
      "../../shared/tree": trees,
      "../../shared/sidebar-settings": { HOVER_ACTIONS: [] },
      "../../shared/session-status": { capsuleCounts: () => ({}) },
      "../../shared/workspace-activity": { leadingActivity: () => null },
      "../marks": { CountedMark: "CountedMark", StatusGlyph: "StatusGlyph", StatusRing: "StatusRing" },
      "../look": { selectionColors: () => ({}) },
      "../keyed-store": { useKeyed: () => undefined },
      "../sidebar/context-menu": { ContextMenuArea: "ContextMenuArea" },
      "../sidebar/ext-strings": { extText },
      "../sidebar-strings": { sidebarText },
      "./fold-chevron": { FoldChevron: "FoldChevron" },
      "./context": {
        TrailContext: { Provider: "TrailProvider" },
        DragTargetContext: { Provider: "DragTargetProvider" },
        dragItemKey: () => "",
      },
    },
  });

  const ctx = { projectRefs: new Map(), g: { subFontSize: 11 }, p: { muted: "#888" } };
  const chip = mount(() => ForeignProjectChip({ projectKey, ctx }), null).tree();
  assert.equal(textOf(chip), "No project");
  const unknown = mount(() => ForeignProjectChip({ projectKey: "missing", ctx }), null).tree();
  assert.equal(unknown, null);

  const { CardProject } = loadClient<Any>("client/tree/session-rows.tsx", ["CardProject"], {
    react,
    modules: {
      "@getpaseo/plugin/client": {
        useAgent: () => null,
        usePaseo: () => ({}),
        useTranslation: translate,
        useWorkspace: () => null,
      },
      "@getpaseo/plugin/client/ui": { Icon: "Icon", copyText: async () => {}, useToast: () => ({ show() {}, error() {} }) },
      "../../shared/project-rpc": { worktreeKey: () => "" },
      "../../shared/tree": trees,
      "../../shared/pin-groups": { projectPinKey: () => "", workspacePinKey: () => "" },
      "../../shared/sidebar-perf": { shownBranches: () => [] },
      "../look": { worktreeBadge: () => null, worktreeColor: () => "#fff" },
      "./session-content": { renderSessionContent: () => null, TerminalCount: "TerminalCount" },
      "./hover-card": { CardDiff: "CardDiff", CardLine: "CardLine", CardTitle: "CardTitle" },
      "../marks": { ProviderMark: "ProviderMark", WorktreeBar: "WorktreeBar", isAgentTurnActive: () => false },
      "../archive": { ArchiveModal: "ArchiveModal", useArchive: () => ({}) },
      "../rename": { RenameModal: "RenameModal", renameFallback: () => "", useAgentRename: () => ({}), useCarrierRename: () => ({}) },
      "../retitle": { runAiRetitle: async () => {} },
      "../sidebar-strings": { sidebarText },
      "../keyed-store": { useKeyed: () => undefined },
      "../sidebar/ext-strings": { extText },
      "../workspace-naming": { workspaceCustomTitle: () => null, workspaceRowLabel: () => "" },
      "./row": {
        ForeignProjectChip: "ForeignProjectChip",
        ProjectName: "ProjectName",
        pinnedProject: () => undefined,
        readSelectionModifiers: () => ({}),
        Row: "Row",
        RowCapsule: "RowCapsule",
        HoverActions: "HoverActions",
        titleStyle: () => ({}),
        Glyph: "Glyph",
      },
    },
  });

  const card = mount(() => CardProject({ projectKey, ctx }), null).tree();
  assert.equal(textOf(card), "No project");
  const missingCard = mount(() => CardProject({ projectKey: "missing", ctx }), null).tree();
  assert.equal(missingCard, null);
});
