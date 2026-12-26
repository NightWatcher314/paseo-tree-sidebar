import assert from "node:assert/strict";
import { test } from "node:test";
import { foldedHostIds, foldedHostStatus, hostFoldKey, projectSections } from "../client/sidebar-visibility.ts";
import { computeActivePath } from "../shared/sidebar-logic.ts";
import { flattenVisibleRowKeys } from "../shared/sidebar-selection.ts";
import { applySidebarAction, EMPTY_COLLAPSE_STATE, SidebarCollapseStateSchema } from "../shared/sidebar-state.ts";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { hostBandGroup } from "../client/sidebar/drag-channels.ts";
import type { ContextMenuItem } from "../client/sidebar/context-menu.tsx";
import { createSidebarStateStore } from "../server/sidebar-state.ts";
import { computeBandIndex, orderBandList } from "../shared/ordered-list.ts";
import { createReact, findAll, loadClient, plain, typeName } from "./helpers/client-sandbox.ts";
import type { ProjectTree } from "../shared/tree.ts";

const none = new Set<string>();
const blocks: ProjectTree[] = ["a1", "a2", "b1"].map((projectKey) => ({
  projectKey, roots: [{ kind: "agent", key: "row-" + projectKey, children: [] }],
}));
const hostOf = (key: string) => key[0]!;
const before = { ...EMPTY_COLLAPSE_STATE, collapsedProjects: ["a2"], expandedNodes: ["idle:a1"], levelPins: ["row-b1"] };
const fold = { type: "toggle-group", key: hostFoldKey("a") } as const;

test("one host fold survives a reload, hides its active row from selection, and preserves project and row folds", () => {
  const saved = SidebarCollapseStateSchema.parse(applySidebarAction(before, fold));
  const { sections, displayBlocks } = projectSections(blocks, hostOf, foldedHostIds(saved.expandedNodes, none));
  assert.deepEqual(sections.map((s) => [s.host, s.collapsed]), [["a", true], ["b", false]]);
  const active = computeActivePath(blocks, null, "row-a1");
  assert.equal(active.activeNodeKey, "row-a1");
  assert.deepEqual(flattenVisibleRowKeys(displayBlocks, () => true, () => true, active, true), ["row-b1"]);
  assert.deepEqual(applySidebarAction(saved, fold), before);
});

test("unrelated row and group toggles keep the host layout stable", () => {
  const hosts = foldedHostIds([hostFoldKey("a"), "idle:x"], none);
  assert.equal(foldedHostIds(["pin:a", hostFoldKey("a")], hosts), hosts);
  assert.deepEqual(foldedHostIds([hostFoldKey("b")], hosts), new Set(["b"]));
  assert.deepEqual(foldedHostIds(["closed:a"], hosts), none);
});

test("all headers survive when every host is folded, and flat or temporarily open views show the full list", () => {
  const state = applySidebarAction(applySidebarAction(before, fold), { ...fold, key: hostFoldKey("b") });
  const folded = foldedHostIds(state.expandedNodes, none);
  const hidden = projectSections(blocks, hostOf, folded);
  assert.deepEqual(hidden.displayBlocks, []);
  assert.deepEqual(hidden.sections.map((s) => s.host), ["a", "b"]);
  const flat = projectSections(blocks, null, folded);
  assert.deepEqual(flat.sections.map((s) => s.host), [null]);
  assert.equal(flat.displayBlocks, blocks);
  assert.deepEqual(projectSections(blocks, hostOf, none).displayBlocks, blocks);
  assert.deepEqual(projectSections(blocks, hostOf, folded).displayBlocks, []);
});

test("before the first chat General belongs to its own host, even when it is the only project there", () => {
  const layout = projectSections(blocks.slice(2), hostOf, new Set(["a"]), ["a"]);
  assert.deepEqual(layout.sections.map((s) => [s.host, s.projects.length, s.collapsed]), [["b", 1, false], ["a", 0, true]]);
  assert.equal(projectSections(blocks, hostOf, none, ["a"]).sections.length, 2);
});

test("folded hosts keep both alerts and the leading progress mark across their own projects", () => {
  const running = { bucket: "running", count: 2 } as const;
  const failure = { bucket: "failed", count: 1 } as const;
  const input = { bucket: "needs_input", count: 1 } as const;
  const status = new Map([
    ["a1", [running]], ["a2", [failure]], ["b1", [input, { bucket: "waiting", count: 5 }]],
  ] as const);
  assert.deepEqual(foldedHostStatus(blocks.slice(0, 2), status), [failure, running]);
  assert.deepEqual(foldedHostStatus(blocks.slice(2), status), status.get("b1"));
  assert.deepEqual(foldedHostStatus(blocks, status), [input, failure, running]);
  assert.equal(foldedHostStatus(blocks, new Map()), undefined);
  const waiting = new Map([
    ["a1", [{ bucket: "waiting", count: 2 }]], ["a2", [{ bucket: "waiting", count: 4 }]],
  ] as const);
  assert.deepEqual(foldedHostStatus(blocks.slice(0, 2), waiting), [{ bucket: "waiting", count: 6 }]);
});

// ── Host pins and manual order ─────────────────────────────────────────

test("host pins toggle, move and survive a whole-state write from an older client", async () => {
  const one = applySidebarAction(EMPTY_COLLAPSE_STATE, { type: "toggle-host-pin", hostId: "a" });
  const two = applySidebarAction(one, { type: "toggle-host-pin", hostId: "b" });
  assert.deepEqual(two.pinnedHosts, ["a", "b"]);
  assert.deepEqual(applySidebarAction(two, { type: "move-host-pin", hostId: "b", neighbor: "a", after: false }).pinnedHosts, ["b", "a"]);
  assert.equal(applySidebarAction(two, { type: "move-host-pin", hostId: "b", neighbor: "gone", after: false }), two);
  assert.equal(applySidebarAction(two, { type: "toggle-host-pin", hostId: "a" }).pinnedHosts?.[0], "b");
  assert.equal(applySidebarAction(two, { type: "set-host-pins", hostIds: [] }).pinnedHosts, undefined, "empty pins stay off disk");
  assert.deepEqual(SidebarCollapseStateSchema.parse({ ...two, pinnedHosts: "broken" }).pinnedHosts, undefined);
  assert.equal(SidebarCollapseStateSchema.parse(EMPTY_COLLAPSE_STATE).pinnedHosts, undefined);

  const root = await mkdtemp(join(tmpdir(), "tree-sidebar-host-pins-"));
  try {
    const file = join(root, "sidebar-state.json");
    await writeFile(file, JSON.stringify(EMPTY_COLLAPSE_STATE));
    const store = createSidebarStateStore(file, []);
    await store.update(async (state) => applySidebarAction(state, { type: "toggle-host-pin", hostId: "h2" }));
    const written = await store.write({ ...EMPTY_COLLAPSE_STATE, collapsedProjects: ["x"] });
    assert.deepEqual(written.pinnedHosts, ["h2"]);
    assert.deepEqual((await createSidebarStateStore(file, []).read()).pinnedHosts, ["h2"]);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("level pins and top pin order can be committed whole for an order editor", () => {
  const state = { ...EMPTY_COLLAPSE_STATE, topPins: ["ws:a", "offline", "ws:b", "ws:c"], levelPins: ["x", "y"] };
  assert.deepEqual(applySidebarAction(state, { type: "set-level-pins", keys: ["y", "x", "y"] }).levelPins, ["x", "y"]);
  assert.deepEqual(applySidebarAction(state, { type: "set-level-pins", keys: ["y", "z", "x"] }).levelPins, ["y", "z", "x"]);
  // Named saved pins take each other's slots; unknown and unnamed ones stay put.
  assert.deepEqual(applySidebarAction(state, { type: "set-top-pin-order", keys: ["ws:c", "gone", "ws:a"] }).topPins,
    ["ws:c", "offline", "ws:b", "ws:a"]);
});

test("an editor commit saves native top pins it names, and rebases pin groups on the latest state", () => {
  const groups = [
    { id: "g1", name: "One", collapsed: false, keys: ["ws:a", "ws:off", "ws:b"] },
    { id: "g2", name: "Two", collapsed: true, keys: ["ws:c"] },
    { id: "g3", name: "New elsewhere", collapsed: false, keys: [] },
  ];
  const state = { ...EMPTY_COLLAPSE_STATE, topPins: ["ws:a", "ws:off", "ws:b", "ws:c", "ws:x", "ws:y"], pinGroups: groups };
  // Displayed newest first: y, x, then the native n2, n1. Moving n1 to the top lists everyone oldest first.
  assert.deepEqual(applySidebarAction(state, { type: "set-top-pin-order", keys: ["ws:n2", "ws:x", "ws:y", "ws:n1"] }).topPins,
    ["ws:n2", "ws:x", "ws:a", "ws:off", "ws:b", "ws:c", "ws:y", "ws:n1"]);
  assert.deepEqual(applySidebarAction(state, { type: "set-top-pin-order", keys: ["ws:a", "ws:n1"] }).topPins,
    ["ws:a", "ws:n1", "ws:off", "ws:b", "ws:c", "ws:x", "ws:y"], "a grouped pin is never saved twice");
  const next = applySidebarAction(state, { type: "set-pin-groups", groups: [
    { id: "g2", name: "Stale name", collapsed: false, keys: ["ws:c"] },
    { id: "g1", name: "One", collapsed: false, keys: ["ws:b", "ws:a", "ws:gone"] },
    { id: "deleted", name: "Deleted", collapsed: false, keys: [] },
  ] });
  assert.deepEqual(next.pinGroups, [
    groups[1], { ...groups[0], keys: ["ws:b", "ws:off", "ws:a"] }, groups[2],
  ], "names, folds and members follow the latest state; only the order changes");
  assert.equal(applySidebarAction({ ...state, pinGroups: undefined }, { type: "set-pin-groups", groups }).pinGroups, undefined);
});

test("hosts list pinned ones first, then the saved order, then new hosts; sections follow that order", () => {
  const hosts = ["new", "h1", "h2", "h3"].map((serverId) => ({ serverId }));
  const ordered = orderBandList(hosts, (h) => h.serverId, { pins: ["h3"], normal: { order: ["h2", "offline", "h1"], fresh: "last" } });
  const ids = ordered.map((h) => h.serverId);
  assert.deepEqual(ids, ["h3", "h2", "h1", "new"]);
  const shown = ["h1:p", "h2:p", "h3:p"].map((projectKey) => ({ projectKey, roots: [] }));
  const host = (key: string) => key.split(":")[0]!;
  assert.deepEqual(projectSections(shown, host, none, [], ids).sections.map((s) => s.host), ["h3", "h2", "h1"]);
  assert.deepEqual(projectSections(shown, host, none, ["new"], ids).sections.map((s) => s.host), ["h3", "h2", "h1", "new"],
    "General's empty host keeps its place too");
  assert.deepEqual(projectSections(shown, host, none).sections.map((s) => s.host), ["h1", "h2", "h3"], "no order: as given");
  assert.deepEqual(plain(Object.fromEntries(computeBandIndex(ids, (k) => k, (k) => hostBandGroup(k === "h3")))), {
    h3: { index: 0, last: 0 }, h2: { index: 0, last: 2 }, h1: { index: 1, last: 2 }, new: { index: 2, last: 2 },
  });
});

function hostHeader(options: { pinned?: boolean; compact?: boolean; selectionActive?: boolean; onMove?: boolean; filtering?: boolean; index?: number } = {}) {
  const runtime = createReact();
  const menus: ContextMenuItem[][] = [];
  const calls: unknown[][] = [];
  const row = { SOLID_PIN_SVG: "<svg solid/>", useDragSource: () => ({ onStartShouldSetResponderCapture() {} }) };
  const heading = loadClient("client/tree/section-heading.tsx", [], {
    react: runtime.react,
    modules: {
      "@getpaseo/plugin/client": { useTranslation: () => ({ t: (key: string) => key }) },
      "../keyed-store": { useKeyed: (store: Map<string, unknown>, key: string) => key ? store.get(key) : undefined },
      "../sidebar/context-menu": { ContextMenuArea: "ContextMenuArea" },
      "./row": row,
    },
  });
  const ctx = {
    g: { rowMinHeight: 28, outerX: 12, projectGapBelow: 2, titleLine: 18, titleFontSize: 13 },
    p: { accent: "accent", foreground: "fg", muted: "muted", hover: "hover", pressed: "pressed" },
    compact: !!options.compact, selectionActive: !!options.selectionActive, filtering: !!options.filtering,
    guard: (fn: () => void) => fn,
    openContextMenu: (_title: string, _x: number, _y: number, items: ContextMenuItem[]) => menus.push(items),
  };
  const tree = runtime.mount(heading.HostSectionHeader, {
    hostId: "h", label: "Host", online: true, first: false, open: true, pinned: !!options.pinned,
    onToggle: options.filtering ? undefined : (id: string) => calls.push(["toggle", id]),
    onTogglePin: options.filtering ? undefined : (id: string) => calls.push(["pin", id]),
    onMove: options.onMove === false ? undefined : (id: string, delta: number) => calls.push(["move", id, delta]),
    index: new Map([["h", { index: options.index ?? 0, last: 1 }]]),
    dragTarget: { group: hostBandGroup(!!options.pinned), key: "h" }, ctx,
  }).tree();
  const area = findAll(tree, (el) => el.type === "ContextMenuArea")[0]!;
  const header = findAll(tree, (el) => typeName(el) === "HostHeader")[0]!;
  const rendered = runtime.mount(heading.HostHeader, header.props).tree();
  const pin = findAll(rendered, (el) => typeName(el) === "HeadingPin")[0]!;
  const menu = () => {
    area.props.onContextMenu?.(0, 0);
    header.props.onLongPress?.();
    return menus.at(-1);
  };
  return { tree, area, header, rendered, pin, menu, calls };
}

test("a host header pins inline and offers fold, pin and moves on its menu", () => {
  const { header, pin, menu, calls } = hostHeader({ index: 1 });
  assert.equal(header.props.pinLabel, "pinHost");
  assert.equal(typeof pin.props.onPress, "function");
  pin.props.onPress();
  const items = menu()!;
  assert.deepEqual(plain(items.map((item) => [item.id, item.disabled ?? false])), [
    ["toggle-host", false], ["toggle-host-pin", false], ["move-up", false], ["move-down", true],
  ]);
  for (const item of items) item.onPress();
  assert.deepEqual(plain(calls), [["pin", "h"], ["toggle", "h"], ["pin", "h"], ["move", "h", -1], ["move", "h", 1]]);
  const pinned = hostHeader({ pinned: true });
  assert.equal(pinned.header.props.pinLabel, "unpinHost");
  assert.equal(pinned.menu()![1]!.icon, "PinOff");
});

test("compact and selection mode show only a static mark; search hides pin and menu; disabled bands drop moves", () => {
  for (const mode of [{ compact: true }, { selectionActive: true }]) {
    const { pin, header } = hostHeader({ ...mode, pinned: true });
    assert.equal(pin.props.onPress, undefined, "nothing to tap by accident");
    assert.equal(pin.props.pinned, true);
    assert.equal(typeof header.props.onToggle, "function");
  }
  assert.equal(typeof hostHeader({ compact: true }).header.props.onLongPress, "function");
  assert.equal(hostHeader().header.props.onLongPress, undefined);
  assert.deepEqual(plain(hostHeader({ selectionActive: true }).menu()!.map((item) => item.id)), ["toggle-host", "toggle-host-pin"]);
  assert.deepEqual(plain(hostHeader({ onMove: false }).menu()!.map((item) => item.id)), ["toggle-host", "toggle-host-pin"]);
  const search = hostHeader({ filtering: true, onMove: false, pinned: true });
  assert.equal(search.area.props.onContextMenu, undefined);
  assert.equal(search.pin.props.onPress, undefined);
});
