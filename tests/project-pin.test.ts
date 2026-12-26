import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { createSidebarStateStore } from "../server/sidebar-state.ts";
import {
  applySidebarAction, changeSidebarState, EMPTY_COLLAPSE_STATE, isProjectPinned, MAX_SAVED_NODE_OVERRIDES,
  moveProjectPin, normalizeCollapseState, toggleProjectPin, type SidebarCollapseState,
} from "../shared/sidebar-state.ts";
import { hoistPinnedProjects, sortProjectBlocksByMode, type NodeMeta } from "../shared/sidebar-logic.ts";
import * as order from "../shared/project-order.ts";
import * as perf from "../shared/sidebar-perf.ts";
import * as draft from "../shared/order-draft.ts";
import * as visibility from "../client/sidebar-visibility.ts";
import { createKeyedStore } from "../client/keyed-store.ts";
import { contextMenuPages } from "../client/sidebar/context-menu-pages.ts";
import type { ContextMenuItem } from "../client/sidebar/context-menu.tsx";
import type { OrderEditorData } from "../client/sidebar/order-editor.tsx";
import type { ProjectTree } from "../shared/tree.ts";
import { createReact, findAll, loadClient, plain, textOf, typeName, type El } from "./helpers/client-sandbox.ts";
import { channelInput, dragEvent, mountDrag } from "./helpers/drag-sandbox.ts";
import { createSidebarChannels, projectBandGroup } from "../client/sidebar/drag-channels.ts";

type Any = any; // eslint-disable-line @typescript-eslint/no-explicit-any

const pins = (state: SidebarCollapseState) => state.pinnedProjects ?? [];

// ── State ──────────────────────────────────────────────────────────────

test("toggling project pins appends, removes and leaves the other saved lists alone", () => {
  const folded = { ...EMPTY_COLLAPSE_STATE, collapsedProjects: ["a"] };
  const one = toggleProjectPin(folded, "a");
  const two = toggleProjectPin(one, "b");
  assert.deepEqual(pins(two), ["a", "b"]);
  assert.equal(isProjectPinned(two, "b"), true);
  assert.equal(isProjectPinned(EMPTY_COLLAPSE_STATE, "b"), false);
  assert.deepEqual(two.collapsedProjects, ["a"]);
  assert.deepEqual(pins(toggleProjectPin(two, "a")), ["b"]);
  assert.equal("pinnedProjects" in toggleProjectPin(one, "a"), false, "an empty list is omitted");
});

test("moving a pin rebases on the latest list and keeps hidden or offline pins in place", () => {
  const state = { ...EMPTY_COLLAPSE_STATE, pinnedProjects: ["a", "offline", "b", "c"] };
  assert.deepEqual(pins(moveProjectPin(state, "c", "a", false)), ["c", "a", "offline", "b"]);
  assert.deepEqual(pins(moveProjectPin(state, "a", "b", true)), ["offline", "b", "a", "c"]);
  assert.deepEqual(pins(moveProjectPin(state, "a", "c", true)), ["offline", "b", "c", "a"]);
  // Another client unpinned one side while this one was dragging.
  assert.equal(moveProjectPin(state, "gone", "a", true), state);
  assert.equal(moveProjectPin(state, "a", "gone", true), state);
  assert.equal(moveProjectPin(state, "a", "a", true), state);
});

test("the RPC actions parse and apply, and normalization deduplicates and caps pins", () => {
  const parse = (action: unknown) => changeSidebarState.input.parse(action);
  let state = applySidebarAction(EMPTY_COLLAPSE_STATE, parse({ type: "toggle-project-pin", key: "a" }));
  state = applySidebarAction(state, parse({ type: "toggle-project-pin", key: "b" }));
  state = applySidebarAction(state, parse({ type: "move-project-pin", key: "b", neighbor: "a", after: false }));
  assert.deepEqual(pins(state), ["b", "a"]);
  state = applySidebarAction(state, parse({ type: "set-project-pins", keys: ["c", "a", "c", ""] }));
  assert.deepEqual(pins(state), ["a", "c"]);
  assert.equal(changeSidebarState.input.safeParse({ type: "move-project-pin", key: "", neighbor: "a", after: true }).success, false);
  assert.equal("pinnedProjects" in applySidebarAction(state, parse({ type: "set-project-pins", keys: [] })), false);
  const many = Array.from({ length: MAX_SAVED_NODE_OVERRIDES + 5 }, (_, i) => "p" + i);
  const capped = pins(normalizeCollapseState({ ...EMPTY_COLLAPSE_STATE, pinnedProjects: many }));
  assert.equal(capped.length, MAX_SAVED_NODE_OVERRIDES);
  assert.equal(capped.at(-1), many.at(-1), "the newest pins are kept");
  const invalid = changeSidebarState.output.parse({ ...EMPTY_COLLAPSE_STATE, pinnedProjects: "a" });
  assert.equal(invalid.pinnedProjects, undefined);
});

test("the daemon keeps project pins across a whole-state write from an older client", async () => {
  const root = await mkdtemp(join(tmpdir(), "tree-project-pin-"));
  try {
    const file = join(root, "sidebar-state.json");
    const store = createSidebarStateStore(file, []);
    await writeFile(file, JSON.stringify(EMPTY_COLLAPSE_STATE));
    await store.update(async (state) => applySidebarAction(state, { type: "toggle-project-pin", key: "a" }));
    await store.update(async (state) => applySidebarAction(state, { type: "toggle-project-pin", key: "b" }));
    const written = await store.write({ ...EMPTY_COLLAPSE_STATE, collapsedProjects: ["x"] });
    assert.deepEqual(written.pinnedProjects, ["a", "b"]);
    assert.deepEqual(written.collapsedProjects, ["x"]);
    assert.deepEqual((await createSidebarStateStore(file, []).read()).pinnedProjects, ["a", "b"]);
    await store.update(async (state) => applySidebarAction(state, { type: "set-project-pins", keys: [] }));
    assert.equal((await store.read()).pinnedProjects, undefined);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

// ── Ordering ───────────────────────────────────────────────────────────

const block = (projectKey: string): ProjectTree => ({
  projectKey, roots: [{ key: "w-" + projectKey, kind: "workspace", agentKey: null, children: [] }],
});

test("pinned projects lead in every sort mode, in pin order, and unpinning restores the order", () => {
  const manual = ["a", "b", "c", "d"].map(block);
  const meta = new Map<string, NodeMeta>([
    ["w-a", { lastPromptMs: 1, lastActivityMs: 4, createdMs: 1 }],
    ["w-b", { lastPromptMs: 4, lastActivityMs: 1, createdMs: 1 }],
    ["w-c", { lastPromptMs: 3, lastActivityMs: 2, createdMs: 1 }],
    ["w-d", { lastPromptMs: 2, lastActivityMs: 3, createdMs: 1 }],
  ]);
  const keyOf = (b: ProjectTree) => b.projectKey;
  const keys = (list: readonly ProjectTree[]) => list.map(keyOf);
  for (const [mode, natural, pinned] of [
    ["manual", "abcd", "dbac"], ["last_prompt", "bcda", "dbca"], ["last_activity", "adcb", "dbac"],
  ] as const) {
    const sorted = sortProjectBlocksByMode(manual, mode, meta);
    assert.deepEqual(keys(sorted), [...natural], mode);
    assert.deepEqual(keys(hoistPinnedProjects(sorted, ["d", "b", "gone"], keyOf)), [...pinned], mode);
    assert.equal(hoistPinnedProjects(sorted, [], keyOf), sorted, "nothing pinned: the same array");
    assert.equal(hoistPinnedProjects(sorted, ["gone"], keyOf), sorted, "no visible pin: the same array");
  }
});

test("with host sections every host lists its own pinned projects first", () => {
  const host = (key: string) => key.startsWith("x") ? "x" : "y";
  const items = ["x1", "y1", "x2", "y2", "x3"];
  const hoisted = hoistPinnedProjects(items, ["y2", "x3"], (k) => k);
  assert.deepEqual(order.sectionByHost(hoisted, host, ["x", "y"]), ["x3", "x1", "x2", "y2", "y1"]);
});

test("project positions count pinned and unpinned projects apart, per host", () => {
  const blocks = ["p1", "p2", "a", "b", "q1"].map((projectKey) => ({ projectKey }));
  const hostOf = (key: string) => key === "q1" ? "two" : "one";
  const pinned = (key: string) => key.startsWith("p") || key === "q1";
  const index = perf.computeProjectIndex(blocks, hostOf, pinned);
  assert.deepEqual(plain(Object.fromEntries(index)), {
    p1: { index: 0, last: 1 }, p2: { index: 1, last: 1 }, a: { index: 0, last: 1 }, b: { index: 1, last: 1 },
    q1: { index: 0, last: 0 },
  });
  assert.deepEqual(plain(Object.fromEntries(perf.computeProjectIndex(blocks, hostOf))), {
    p1: { index: 0, last: 3 }, p2: { index: 1, last: 3 }, a: { index: 2, last: 3 }, b: { index: 3, last: 3 },
    q1: { index: 0, last: 0 },
  });
});

// ── Dragging and moving ────────────────────────────────────────────────

function dragSetup(options: { canDragProjects?: boolean; canReorderPins?: boolean } = {}) {
  const blocks = ["p1", "p2", "a", "b"].map((projectKey) => ({ projectKey }));
  const pinned = new Set(["root:p1", "root:p2"]);
  const { input, writes } = channelInput({
    canDragProjects: options.canDragProjects ?? true, canDragSessions: false, canReorderPins: options.canReorderPins ?? true,
    // Displayed with the pins first; the saved manual order interleaves them.
    blocks, rootOf: (key) => "root:" + key, pinnedProjectRoots: pinned,
    baseOrder: ["root:a", "root:p2", "root:hidden", "root:b", "root:p1"], hiddenRoots: new Set(["root:hidden"]),
  });
  const channels = createSidebarChannels(input);
  const harness = mountDrag(channels.resolveChannel, { globals: { setInterval: () => 1, clearInterval() {} } });
  const pinnedGroup = projectBandGroup(null, true);
  const normalGroup = projectBandGroup(null, false);
  harness.layout(pinnedGroup, ["p1", "p2"]);
  harness.layout(normalGroup, ["a", "b"], 60);
  const index = perf.computeProjectIndex(blocks, () => null, (key) => pinned.has("root:" + key));
  return { ...harness, channels, writes, pinnedGroup, normalGroup, index };
}

test("pinned projects drag among themselves only, also outside manual project order", () => {
  const { drag, responder, press, pinnedGroup, normalGroup, writes } = dragSetup({ canDragProjects: false });
  assert.equal(press(normalGroup, "a", 40), false, "unpinned projects follow the time order");
  assert.equal(press(pinnedGroup, "p1", 80), true);
  responder.onPanResponderGrant(dragEvent(100));
  // Far past the unpinned rows: the drop mark stays on the last pinned project.
  assert.deepEqual(plain(drag.dragItemsStore.get(pinnedGroup + "\0p2")), { dy: null, mark: "bottom" });
  assert.equal(drag.dragItemsStore.get(normalGroup + "\0b"), undefined);
  responder.onPanResponderRelease();
  assert.deepEqual(writes, [["moveProjectPin", "root:p1", "root:p2", true]], "the manual project order is untouched");
});

test("without pin reordering a pinned project stays put", () => {
  const { press, pinnedGroup } = dragSetup({ canReorderPins: false });
  assert.equal(press(pinnedGroup, "p2", -40), false);
});

test("dragging an unpinned project keeps pinned and hidden projects in their manual slots", () => {
  const { drop, normalGroup, writes } = dragSetup();
  assert.equal(drop(normalGroup, "a", 40), true);
  assert.deepEqual(writes, [["saveProjectOrder", ["root:b", "root:p2", "root:hidden", "root:a", "root:p1"]]]);
});

test("Move up and Move down stay within the pinned or unpinned projects", () => {
  const { channels, pinnedGroup, normalGroup, writes, index } = dragSetup();
  channels.moveItem(pinnedGroup, "p2", -1);
  channels.moveItem(pinnedGroup, "p1", 1);
  channels.moveItem(pinnedGroup, "p1", -1);
  channels.moveItem(normalGroup, "b", -1);
  channels.moveItem(normalGroup, "a", -1);
  assert.deepEqual(writes, [
    ["moveProjectPin", "root:p2", "root:p1", false], ["moveProjectPin", "root:p1", "root:p2", true],
    ["saveProjectOrder", ["root:b", "root:p2", "root:hidden", "root:a", "root:p1"]],
  ]);
  assert.deepEqual(plain(index.get("p2")), { index: 1, last: 1 });
  assert.deepEqual(plain(index.get("a")), { index: 0, last: 1 });
  assert.equal(channels.canMove(normalGroup), true);
  assert.equal(dragSetup({ canDragProjects: false }).channels.canMove(normalGroup), false);
});

// ── Order editor ───────────────────────────────────────────────────────

const host = (key: string) => key === "other" ? "two" : "one";
const root = (key: string) => order.projectOrderKey(host(key), key === "other" ? "/a" : "/" + key);

function source(pinnedProjects?: readonly string[]): OrderEditorData {
  const forest = ["b", "a", "c", "d", "other"].map((projectKey) => ({ projectKey, roots: [] }));
  return {
    forest, originalTree: forest, rootOf: root, rootGroup: (key) => order.rootsGroup(root(key)), hostOf: host,
    hostLabel: (id) => id,
    baseOrder: ["a", "hidden", "c", "other", "d", "offline", "b"].map(root),
    nodeOrders: () => ({}), levelPinOrder: new Map(), movedPins: new Set(),
    pinnedProjects,
    setPinGroups() {}, setTopPinOrder() {}, setHostPins() {}, setProjectPins() {}, setLevelPins() {},
    searchIndex: {
      projectMeta: new Map(forest.map(({ projectKey }) => [projectKey, {
        name: "Project " + projectKey, hostId: host(projectKey), rootPath: "/" + projectKey,
      }])),
      rowMeta: new Map(),
    },
  };
}
const savedPins = ["b", "offpin", "a"].map(root);

test("the editor lists each host's pinned projects as a group of their own", () => {
  const { groups } = draft.orderProjects(source(savedPins));
  assert.deepEqual(plain(groups), [
    { id: "projects:pinned:" + JSON.stringify("one"), host: "one", pinned: true, keys: ["b", "a"].map(root) },
    { id: "projects:" + JSON.stringify("one"), host: "one", keys: ["c", "d"].map(root) },
    { id: "projects:" + JSON.stringify("two"), host: "two", keys: [root("other")] },
  ]);
  const plainGroups = draft.orderProjects(source()).groups;
  assert.deepEqual(plainGroups.map((g) => g.keys), [["a", "c", "d", "b"].map(root), [root("other")]]);
  assert.ok(plainGroups.every((g) => !("pinned" in g)));
});

test("drafts merge into pins and the manual order separately, keeping offline and hidden slots", () => {
  const data = source(savedPins);
  const [pinnedGroup, rest] = draft.orderProjects(data).groups;
  const pinDraft = new Map([[pinnedGroup.id, ["a", "b"].map(root)]]);
  assert.deepEqual(draft.collectAllOrderChanges(data, pinDraft), { pinnedProjects: ["a", "offpin", "b"].map(root) });
  const restDraft = new Map([[rest.id, ["d", "c"].map(root)]]);
  const manual = ["a", "hidden", "d", "other", "c", "offline", "b"].map(root);
  assert.deepEqual(draft.collectAllOrderChanges(data, restDraft), { projectOrder: manual });
  assert.deepEqual(draft.collectAllOrderChanges(data, new Map([...pinDraft, ...restDraft])), {
    projectOrder: manual, pinnedProjects: ["a", "offpin", "b"].map(root),
  });
  assert.deepEqual(draft.collectAllOrderChanges(data, new Map([[rest.id, ["c", "d"].map(root)]])), {},
    "an unchanged draft commits nothing");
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
    data, p: { accent: "accent" }, filtering: false, manual: { project: true, row: true }, compact: false,
    onCancel() {}, async onCommit(change: draft.UnifiedOrderChanges) { commits.push(change); return true; },
  });
  const rows = () => findAll(view.tree(), (node) => typeName(node) === "MoveRow")
    .map((row): Any => ({ ...row.props, label: row.props.row.label }));
  const press = (name: string) => {
    const button = findAll(view.tree(), (node) => node.type === "Pressable" && textOf(node) === name)[0];
    assert.ok(button && !button.props.disabled, name);
    return button.props.onPress();
  };
  return { view, rows, commits, press };
}

test("the pinned group carries a pin and a title; Reset restores only the unpinned order", async () => {
  const data = { ...source(savedPins), defaultProjectOrder: ["d", "c", "b", "a", "other"].map(root) };
  const { view, rows, commits, press } = editor(data);
  assert.deepEqual(rows().map((row) => row.label), ["Project b", "Project a", "Project c", "Project d", "Project other"]);
  assert.match(textOf(view.tree()), /hostPinned/);
  const pinIcons = findAll(view.tree(), (node) => typeName(node) === "Icon" && node.props.icon?.svg === "<svg pin/>");
  assert.equal(pinIcons.length, 1);
  assert.equal(pinIcons[0].props.color, "accent");
  rows()[0].onMove(1);
  rows()[3].onMove(-1);
  press("resetOrder");
  assert.deepEqual(rows().map((row) => row.label), ["Project a", "Project b", "Project d", "Project c", "Project other"],
    "the pin draft survives the reset; unpinned projects take the default order");
  await press("done");
  assert.deepEqual(plain(commits), [{ pinnedProjects: ["a", "offpin", "b"].map(root), projectOrder: [] }]);
});

test("an ungrouped editor titles the pinned group and commits pins without touching the manual order", async () => {
  const data = { ...source([root("a"), root("c")]), hostOf: () => null };
  const { view, rows, commits, press } = editor(data);
  assert.match(textOf(view.tree()), /pinnedProjects/);
  assert.deepEqual(rows().map((row) => row.label).slice(0, 2), ["Project a · one", "Project c · one"]);
  rows()[1].onMove(-1);
  await press("done");
  assert.deepEqual(plain(commits), [{ pinnedProjects: [root("c"), root("a")] }]);
});

// ── Project header ─────────────────────────────────────────────────────

const PIN_SVG = "<svg solid/>";
const palette = { accent: "accent", foreground: "fg", muted: "muted", hover: "hover", pressed: "pressed" };

function header(options: {
  general?: boolean;
  pinned?: boolean; hovered?: boolean; compact?: boolean; selectionActive?: boolean; open?: boolean;
  activity?: unknown; canDragProjects?: boolean; canReorderPinnedProjects?: boolean;
  index?: { index: number; last: number };
} = {}) {
  const base = createReact();
  const react = { ...base.react, useContext: () => null };
  const toggled: string[] = [];
  const moves: unknown[] = [];
  const menus: ContextMenuItem[][] = [];
  const context = loadClient("client/tree/context.ts");
  const row = { SOLID_PIN_SVG: PIN_SVG, useDragSource: () => ({}) };
  const heading = loadClient("client/tree/section-heading.tsx", [], { react, modules: { "./row": row } });
  const { ProjectRow } = loadClient("client/tree/project.tsx", [], {
    react,
    modules: {
      "@getpaseo/plugin/client": {
        useTranslation: () => ({ t: (key: string) => key }),
        useProject: (_ref: unknown, pick: (p: object) => unknown) => pick({ displayName: "Alpha", rootPath: "/alpha" }),
      },
      "../keyed-store": { useKeyed: (store: { get(key: string): unknown } | undefined, key: string) => key ? store?.get(key) : undefined },
      "../hide-project": {
        useHideProject: () => ({ confirming: false, begin() {} }),
        useDeleteProject: () => ({ available: true, begin() {} }),
        HideProjectModal: () => null, DeleteProjectModal: () => null,
      },
      "./context": context,
      "./row": { ...row, useRowHover: () => ({ hovered: !!options.hovered, onPointerEnter() {}, onPointerLeave() {} }) },
      "./section-heading": { ...heading, SectionHeading: function SectionHeading() { return null; } },
    },
  });
  const ref = { key: "p1", hostId: "h", id: "1" };
  const ctx = {
    p: palette, g: { rowMinHeight: 28, rowPaddingY: 4, x0: 20, titleLine: 18, projectGapBelow: 2 },
    settings: { showProjectIcons: true }, compact: !!options.compact, selectionActive: !!options.selectionActive,
    projectPinned: createKeyedStore(new Map(options.pinned ? [["p1", true]] : [])),
    projectIndex: createKeyedStore(new Map([["p1", options.index ?? { index: 0, last: 2 }]])),
    projectActivity: createKeyedStore(new Map(options.activity ? [["p1", options.activity]] : [])),
    activeWorkspaceProject: createKeyedStore(new Map()),
    chatProjects: new Map([["p1", !!options.general]]), hostLabel: () => null, guard: (fn: () => void) => fn,
    toggleProjectPin: (key: string) => toggled.push(key), toggleProject() {},
    moveItem: (group: string, key: string, delta: number) => moves.push([group, key, delta]),
    openContextMenu: (_title: string, _x: number, _y: number, items: ContextMenuItem[]) => menus.push(items),
    unreadInProject: () => [], beginNavigation() {}, workspaceProject: new Map(), ownHost: null,
    canDragProjects: options.canDragProjects ?? true,
    // Pinned and unpinned projects are separate bands with their own permissions.
    projectsGroup: (_key: string, pinned: boolean) => pinned ? "pinned" : "normal",
    canMoveItem: (group: string) => group === "pinned"
      ? options.canReorderPinnedProjects ?? true : options.canDragProjects ?? true,
  };
  const tree = base.mount(ProjectRow, { reference: ref, open: options.open ?? true, ctx }).tree();
  const title = findAll(tree, (el) => el.type === "Pressable" && el.props.accessibilityLabel === (options.general ? "title" : "Alpha"))[0]!;
  // The shared heading pin renders in place of its element.
  const titleChildren = (title.props.children as El[]).map((child) =>
    child && typeName(child) === "HeadingPin" ? (child.type as (props: El["props"]) => unknown)(child.props) : child);
  const pin = findAll(titleChildren, (el) => el.type === "Pressable" &&
    (el.props.accessibilityLabel === "pinProject" || el.props.accessibilityLabel === "unpinProject"))[0];
  const glyph = (hovered: boolean) => findAll(pin!.props.children({ pressed: false, hovered }), (el) => typeName(el) === "Icon")[0]!.props;
  const menu = () => {
    findAll(tree, (el) => typeof el.props.onContextMenu === "function")[0]!.props.onContextMenu(0, 0);
    return menus.at(-1)!;
  };
  return { tree, title, titleChildren, pin, glyph, toggled, moves, menu };
}

test("General headers suppress the project icon and offer a new chat on both entry points", () => {
  const { tree, menu } = header({ general: true });
  assert.equal(findAll(tree, el => typeName(el) === "SectionHeading")[0]!.props.icon, null);
  assert.equal(findAll(tree, el => el.props.accessibilityLabel === "newChat").length, 1);
  assert.equal(menu().find(item => item.id === "new-session")?.label, "newChat");
});

test("desktop headers reveal the pin after the title on hover and keep a pinned one in place", () => {
  const idle = header();
  assert.equal(idle.pin, undefined);
  assert.equal(idle.titleChildren[1], null);

  const hover = header({ hovered: true });
  assert.equal(hover.titleChildren[1], hover.pin, "the pin follows the title inside its button");
  assert.equal(typeName(hover.titleChildren[0] as El), "SectionHeading");
  assert.deepEqual(plain(hover.glyph(false)), { name: "Pin", size: 12, color: "muted" });
  assert.deepEqual(plain(hover.glyph(true)), { name: "Pin", size: 12, color: "fg" });

  const pinned = header({ pinned: true });
  assert.equal(pinned.titleChildren[1], pinned.pin);
  assert.equal(pinned.pin!.props.accessibilityLabel, "unpinProject");
  assert.deepEqual(plain(pinned.pin!.props.accessibilityState), { selected: true });
  assert.deepEqual(plain(pinned.glyph(false)), { icon: { svg: PIN_SVG }, size: 12, color: "accent" });
  assert.deepEqual(plain(pinned.glyph(true)), { name: "PinOff", size: 12, color: "fg" });

  let stopped = false;
  pinned.pin!.props.onPress({ stopPropagation: () => { stopped = true; } });
  assert.equal(stopped, true, "pinning never folds the project");
  assert.deepEqual(pinned.toggled, ["p1"]);
});

test("a folded pinned header with activity keeps the pin and title padding steady on hover", () => {
  const activity = [{ bucket: "running", count: 1 }];
  const idle = header({ pinned: true, open: false, activity });
  const hover = header({ pinned: true, open: false, activity, hovered: true });
  const padding = (h: typeof idle) => h.title.props.style({ pressed: false }).paddingRight;
  assert.equal(padding(idle), 86);
  assert.equal(padding(hover), padding(idle));
  assert.equal(padding(header({ pinned: true })), 64);
  const pinStyle = (h: typeof idle, state = { pressed: false, hovered: false }) => plain(h.pin!.props.style(state));
  assert.deepEqual(pinStyle(idle), pinStyle(hover));
  assert.deepEqual(pinStyle(idle), { width: 20, height: 18, borderRadius: 5, alignItems: "center", justifyContent: "center", backgroundColor: "transparent" });
  assert.equal(pinStyle(hover, { pressed: false, hovered: true }).backgroundColor, palette.pressed);
  assert.equal(idle.titleChildren.indexOf(idle.pin), hover.titleChildren.indexOf(hover.pin));
});

test("mobile and selection mode show a static mark for pinned projects only", () => {
  for (const mode of [{ compact: true }, { selectionActive: true }]) {
    const pinned = header({ ...mode, pinned: true, hovered: true });
    assert.equal(pinned.pin, undefined, "nothing to tap by accident");
    const mark = pinned.titleChildren[1] as El;
    assert.equal(mark.type, "View");
    assert.equal(mark.props.pointerEvents, "none");
    assert.deepEqual(plain(findAll(mark, (el) => typeName(el) === "Icon")[0]!.props), { icon: { svg: PIN_SVG }, size: 12, color: "accent" });
    assert.equal(header({ ...mode, hovered: true }).titleChildren[1], null);
  }
});

const ids = (items: readonly ContextMenuItem[]) => plain(items.map((item) => item.id));

test("the project menu pins on its main page and moves pinned projects in time order", () => {
  const manual = header().menu();
  assert.deepEqual(ids(manual).slice(0, 3), ["new-session", "toggle-project", "toggle-project-pin"]);
  assert.equal(manual[2].label, "pinProject");
  assert.equal(manual[2].icon, "Pin");
  const pages = contextMenuPages(manual)!;
  assert.deepEqual(plain(pages.main.map((e) => typeof e === "string" ? e : e.id)), ["new-session", "toggle-project", "toggle-project-pin", "more"]);
  assert.equal(ids(manual).includes("reorder"), false, "the view menu owns the one Reorder entry");

  const pinnedHeader = header({ pinned: true, canDragProjects: false, index: { index: 0, last: 1 } });
  const timed = pinnedHeader.menu();
  assert.equal(timed[2].icon, "PinOff");
  assert.equal(timed[2].label, "unpinProject");
  const up = timed.find((item) => item.id === "move-up")!;
  const down = timed.find((item) => item.id === "move-down")!;
  assert.equal(up.disabled, true);
  assert.equal(down.disabled, false);
  down.onPress();
  assert.deepEqual(pinnedHeader.moves, [["pinned", "p1", 1]]);

  assert.equal(ids(header({ canDragProjects: false }).menu()).includes("move-up"), false);
  assert.equal(ids(header({ pinned: true, canDragProjects: false, canReorderPinnedProjects: false }).menu()).includes("move-up"), false);
});
