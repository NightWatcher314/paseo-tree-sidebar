import assert from "node:assert/strict";
import { test } from "node:test";
import {
  createSidebarChannels, hostBandGroup, parseBandGroup, PIN_GROUPS, PINNED_GROUP, pinMembersGroup, projectBandGroup, rowBandGroup,
} from "../client/sidebar/drag-channels.ts";
import type { DragChannel, DragDrop } from "../client/sidebar/use-sidebar-drag.ts";
import { editGroups, type PinGroup } from "../shared/pin-groups.ts";
import * as order from "../shared/project-order.ts";
import { orderBandList } from "../shared/ordered-list.ts";
import { applySidebarAction, changeSidebarState, EMPTY_COLLAPSE_STATE } from "../shared/sidebar-state.ts";
import { plain } from "./helpers/client-sandbox.ts";
import { channelInput, dragEvent, mountDrag } from "./helpers/drag-sandbox.ts";

/** A channel that records drops. */
function recorder(canReorder = true) {
  const drops: DragDrop[] = [];
  const channel: DragChannel = { canReorder, onDrop: (drop) => drops.push(drop) };
  return { channel, drops };
}

function timerSetup(resolve: (group: string) => DragChannel | null, compact = false) {
  let tick: (() => void) | null = null;
  const harness = mountDrag(resolve, {
    compact,
    globals: {
      setInterval(fn: () => void) { tick = fn; return 1; },
      clearInterval() { tick = null; },
    },
  });
  return { ...harness, timer: () => tick };
}

// ── The generic engine ────────────────────────────────────────────────

test("a tap skips measurement, drag frames update keyed rows, release reports the drop to the channel", () => {
  const { channel, drops } = recorder();
  const { drag, responder, layout, press, mount, timer } = timerSetup(() => channel);
  const measured: string[] = [];
  layout("list", ["a", "b"], 0, measured);
  const changes: string[] = [];
  for (const key of ["a", "b", "c"]) drag.dragItemsStore.subscribe("list\0" + key, () => changes.push(key));
  assert.equal(press("list", "a"), true);
  assert.deepEqual(measured, []);
  responder.onPanResponderGrant(dragEvent(55));
  assert.deepEqual(measured, ["a", "b"]);
  assert.deepEqual(plain(drag.dragItemsStore.get("list\0a")), { dy: 35, mark: null });
  assert.deepEqual(plain(drag.dragItemsStore.get("list\0b")), { dy: null, mark: "bottom" });
  responder.onPanResponderMove(dragEvent(56));
  assert.deepEqual(changes, ["a", "b", "a"], "unchanged drop mark does not notify again");
  responder.onPanResponderRelease();
  assert.equal(mount.renders(), 1, "dragging does not invalidate the sidebar");
  assert.deepEqual(plain(drops), [{ key: "a", neighbor: "b", after: true, visibleKeys: ["a", "b"], fromIndex: 0, toIndex: 1 }]);
  assert.equal(drag.dragItemsStore.current().size, 0);
  assert.equal(timer(), null);
});

test("compact layouts, disabled channels and single rows do not capture a drag; cancel clears auto-scroll", () => {
  const { channel, drops } = recorder();
  const compact = timerSetup(() => channel, true);
  compact.layout("list", ["a", "b"]);
  assert.equal(compact.press("list", "a"), false);
  const off = timerSetup(() => recorder(false).channel);
  off.layout("list", ["a", "b"]);
  assert.equal(off.press("list", "a"), false);
  const none = timerSetup(() => null);
  none.layout("list", ["a", "b"]);
  assert.equal(none.press("list", "a"), false);
  const { drag, responder, layout, press, timer } = timerSetup(() => channel);
  layout("single", ["a"]);
  assert.equal(press("single", "a"), false, "no gesture for a single sibling");
  layout("list", ["a", "b"]);
  drag.scroll.current = { y: 0, top: 0, height: 100, content: 400 };
  const offsets: number[] = [];
  drag.scrollRef.current = { scrollTo: ({ y }: { y: number }) => offsets.push(y) };
  press("list", "a");
  responder.onPanResponderGrant(dragEvent(100));
  timer()!();
  assert.deepEqual(offsets, [18]);
  assert.equal(drag.dragItemsStore.get("list\0a").dy, 98);
  responder.onPanResponderTerminate();
  assert.equal(timer(), null);
  assert.equal(drag.dragItemsStore.current().size, 0);
  assert.deepEqual(drops, []);
});

test("an unmounted neighbor or a disabled channel at release writes nothing", () => {
  let canReorder = true;
  const drops: DragDrop[] = [];
  const { drag, responder, layout, press } = timerSetup(() => ({ canReorder, onDrop: (drop) => drops.push(drop) }));
  layout("list", ["a", "b"]);
  press("list", "a");
  responder.onPanResponderGrant(dragEvent(60));
  drag.register({ group: "list", key: "b" }, "item", null);
  responder.onPanResponderRelease();
  layout("list", ["a", "b"]);
  press("list", "a");
  responder.onPanResponderGrant(dragEvent(60));
  canReorder = false;
  responder.onPanResponderRelease();
  assert.deepEqual(drops, []);
  assert.equal(drag.dragItemsStore.current().size, 0);
});

test("a drag only measures its own band, never another band or a pinned copy", () => {
  const { channel } = recorder();
  const { drag, responder, layout, press } = timerSetup(() => channel);
  const measured: string[] = [];
  drag.register({ group: pinMembersGroup("g"), key: "a" }, "head", {
    measureInWindow() { assert.fail("unrelated pinned copy measured"); },
  });
  drag.register({ group: rowBandGroup("w", "pinned"), key: "p" }, "item", {
    measureInWindow() { assert.fail("the pinned band measured"); },
  });
  layout(rowBandGroup("w", "normal"), ["a", "b"], 0, measured);
  assert.equal(press(rowBandGroup("w", "normal"), "a"), true);
  responder.onPanResponderGrant(dragEvent(60));
  assert.deepEqual(measured, ["a", "b"]);
  responder.onPanResponderTerminate();
});

test("fast web drag reads untransformed rectangles", () => {
  const { channel, drops } = recorder();
  const { drag, press, responder } = timerSetup(() => channel);
  let reads = 0;
  ["a", "b"].forEach((key, i) => drag.register({ group: "list", key }, "item", {
    getBoundingClientRect() { reads++; return { top: i * 30, height: 30 }; },
    measureInWindow() { assert.fail("web geometry must not wait for a delayed measurement"); },
  }));
  assert.equal(press("list", "a", 20), true);
  assert.equal(reads, 0);
  responder.onPanResponderGrant(dragEvent(50));
  responder.onPanResponderRelease();
  assert.equal(reads, 2);
  assert.deepEqual(plain(drops.map((d) => d.toIndex)), [1]);
});

// ── Group encoding ────────────────────────────────────────────────────

test("every band has its own group, parsed back from the end so hosts and parents may hold colons", () => {
  assert.equal(hostBandGroup(true), "hosts:pinned");
  assert.equal(hostBandGroup(false), "hosts:normal");
  assert.equal(projectBandGroup("h:1", true), "projects:h:1:pinned");
  assert.equal(projectBandGroup(null, false), "projects::normal");
  const parent = 'project:["host","/a:b"]';
  assert.deepEqual(parseBandGroup(rowBandGroup(parent, "locked")), { scope: "rows:" + parent, band: "locked" });
  assert.equal(parseBandGroup(PINNED_GROUP), null);
  assert.equal(parseBandGroup(pinMembersGroup("g:normal-ish")), null);
});

// ── Pin section channels ──────────────────────────────────────────────

const pinGroup = (id: string, keys: string[] = []): PinGroup => ({ id, name: id, keys, collapsed: false });

test("pin groups reorder independently of project and session sorting", () => {
  const { input, writes } = channelInput({
    pinGroups: [pinGroup("g1"), pinGroup("g2"), pinGroup("g3")], canDragProjects: false, canDragSessions: false,
  });
  const { drag, responder, press, timer } = timerSetup(createSidebarChannels(input).resolveChannel);
  for (const key of ["g1", "g2", "g3"]) {
    drag.register({ group: PIN_GROUPS, key }, "head", {
      measureInWindow(callback: (...args: number[]) => void) { callback(0, 0, 200, 25); },
    });
  }
  drag.register({ group: PIN_GROUPS, key: "g1" }, "item", {
    measureInWindow(callback: (...args: number[]) => void) { callback(0, 0, 200, 30); },
  });
  drag.register({ group: PIN_GROUPS, key: "g2" }, "item", {
    measureInWindow(callback: (...args: number[]) => void) { callback(0, 30, 200, 240); },
  });
  drag.register({ group: PIN_GROUPS, key: "g3" }, "item", {
    measureInWindow(callback: (...args: number[]) => void) { callback(0, 270, 200, 30); },
  });
  assert.equal(press(PIN_GROUPS, "g1"), true);
  responder.onPanResponderGrant(dragEvent(55));
  assert.equal(drag.dragItemsStore.get(PIN_GROUPS + "\0g3").mark, "top", "crossing the header moves past its whole expanded group");
  responder.onPanResponderRelease();
  let opened = false;
  drag.guard(() => { opened = true; })();
  assert.equal(opened, false, "release must not also collapse the group");
  assert.deepEqual(plain(writes), [["editPinGroups", { type: "move-group", id: "g1", beforeId: "g3" }]]);
  assert.equal(timer(), null);
});

test("members reorder within their own pin group by host-scoped keys; a batch end keeps hidden members", () => {
  const id = "group/1:2";
  const keys = ['["one","id"]', '["two","id"]', 'ws:["one","ws"]'];
  const { input, writes } = channelInput({ pinGroups: [pinGroup(id, keys)], canDragSessions: false });
  const { layout, press, responder } = mountDrag(createSidebarChannels(input).resolveChannel);
  const group = pinMembersGroup(id);
  layout(group, keys);
  assert.equal(press(group, keys[2]!, -48), true);
  responder.onPanResponderGrant(dragEvent(-48));
  responder.onPanResponderRelease();
  assert.equal(press(group, keys[0]!, 70), true);
  responder.onPanResponderGrant(dragEvent(110));
  responder.onPanResponderRelease();
  assert.deepEqual(plain(writes), [
    ["editPinGroups", { type: "move-pin", key: keys[2], groupId: id, beforeKey: keys[0] }],
    ["editPinGroups", { type: "move-pin", key: keys[0], groupId: id, beforeKey: null }],
  ]);

  let groups = [pinGroup("g", ["a", "offline", "b", "capped"])];
  const batch = channelInput({ editPinGroups: (action) => { groups = editGroups(groups, action); } });
  batch.input = { ...batch.input, get pinGroups() { return groups; } };
  const channels = createSidebarChannels(batch.input);
  channels.resolveChannel(pinMembersGroup("g"))!.onDrop({ key: "a", neighbor: "b", after: true, visibleKeys: ["a", "b"], fromIndex: 0, toIndex: 1 });
  assert.deepEqual(groups[0]!.keys, ["offline", "b", "a", "capped"]);
});

test("pin lists are disabled outside the pinned section, in compact layouts, and for unknown members", () => {
  const off = createSidebarChannels(channelInput({ pinGroups: [pinGroup("g", ["a", "b"])], showPinnedSection: false }).input);
  assert.equal(off.canMove(PIN_GROUPS), false);
  assert.equal(off.canMove(pinMembersGroup("g")), false);
  const none = createSidebarChannels(channelInput().input);
  assert.equal(none.canMove(PIN_GROUPS), false, "no groups loaded");
  const { input, writes } = channelInput({ pinGroups: [pinGroup("g", ["a", "b"])] });
  const compact = mountDrag(createSidebarChannels(input).resolveChannel, { compact: true });
  compact.layout(pinMembersGroup("g"), ["a", "b"]);
  assert.equal(compact.press(pinMembersGroup("g"), "a"), false);
  createSidebarChannels(input).resolveChannel(pinMembersGroup("g"))!
    .onDrop({ key: "stranger", neighbor: "a", after: false, visibleKeys: ["stranger", "a"], fromIndex: 0, toIndex: 0 });
  assert.deepEqual(writes, []);
});

test("every loose top pin drags, native pins included, and the drop carries the displayed order", () => {
  const loosePins = ["ws:new", "ws:old", "ws:native"];
  const { input, writes } = channelInput({ loosePins, canDragProjects: false, canDragSessions: false });
  const { layout, drop } = mountDrag(createSidebarChannels(input).resolveChannel);
  layout(PINNED_GROUP, loosePins);
  assert.equal(drop(PINNED_GROUP, "ws:native", -70), true);
  assert.deepEqual(plain(writes), [["moveTopPin", "ws:native", "ws:new", false, loosePins]]);
  // The daemon saves native pins at the oldest end in displayed order, then moves.
  const state = { ...EMPTY_COLLAPSE_STATE, topPins: ["ws:old", "ws:new"] };
  const action = changeSidebarState.input.parse({ type: "move-scoped-pin", key: "ws:native", neighbor: "ws:new", after: false, visibleOrder: loosePins });
  const moved = applySidebarAction(state, action);
  assert.deepEqual(moved.topPins, ["ws:old", "ws:new", "ws:native"], "shown newest first: native, new, old");
  const unseeded = applySidebarAction(state, { type: "move-scoped-pin", key: "ws:native", neighbor: "ws:new", after: false });
  assert.equal(unseeded, state, "without the visible order an unknown pin stays put");
  const grouped = { ...state, pinGroups: [pinGroup("g", ["ws:native"])] };
  assert.equal(applySidebarAction(grouped, { type: "move-scoped-pin", key: "ws:native", neighbor: "ws:new", after: false, visibleOrder: loosePins }), grouped);
});

// ── Hosts ────────────────────────────────────────────────────────────

test("hosts drag and move within their band; unpinned moves keep pinned and offline slots", () => {
  // Displayed: pins in their own order, then the saved order, then a new host.
  const hosts = ["pin-b", "pin-a", "h2", "h1", "fresh"];
  const { input, writes } = channelInput({
    hosts, pinnedHosts: ["pin-b", "pin-a"], savedHosts: ["h2", "pin-a", "offline", "h1"],
  });
  const channels = createSidebarChannels(input);
  const { layout, drop, press } = mountDrag(channels.resolveChannel);
  layout(hostBandGroup(true), ["pin-b", "pin-a"]);
  layout(hostBandGroup(false), ["h2", "h1", "fresh"], 60);
  assert.equal(drop(hostBandGroup(true), "pin-b", 40), true);
  assert.equal(drop(hostBandGroup(false), "fresh", -70), true);
  channels.moveItem(hostBandGroup(false), "h1", 1);
  channels.moveItem(hostBandGroup(true), "pin-a", -1);
  channels.moveItem(hostBandGroup(true), "pin-b", -1);
  assert.deepEqual(plain(writes), [
    ["moveHostPin", "pin-b", "pin-a", true],
    ["saveHosts", ["fresh", "pin-a", "offline", "h2", "h1"]],
    ["saveHosts", ["h2", "pin-a", "offline", "fresh", "h1"]],
    ["moveHostPin", "pin-a", "pin-b", false],
  ]);
  const off = createSidebarChannels({ ...input, canReorderHosts: false });
  assert.equal(off.canMove(hostBandGroup(false)), false);
  assert.equal(mountDrag(off.resolveChannel).press(hostBandGroup(false), "h1"), false);
  assert.equal(press(hostBandGroup(false), "h2"), true);
});

// ── Rows ─────────────────────────────────────────────────────────────

test("a manual drag of an ordinary row keeps the slots of pinned, paged and hidden rows", () => {
  const parent = 'project:["h","/demo"]';
  // The saved manual order: the pinned workspace keeps its original slot.
  const full = ["a", "priority", "offscreen", "b", "moved", "capped"];
  const { input, writes } = channelInput({ rowSiblings: (group) => group === parent ? full : [] });
  const channels = createSidebarChannels(input);
  const { layout, drop, press } = mountDrag(channels.resolveChannel);
  layout(rowBandGroup(parent, "pinned"), ["priority"]);
  layout(rowBandGroup(parent, "normal"), ["a", "b"], 30);
  assert.equal(press(rowBandGroup(parent, "pinned"), "priority"), false, "a single pinned row has nothing to cross");
  assert.equal(drop(rowBandGroup(parent, "normal"), "a", 40), true);
  assert.deepEqual(plain(writes), [["saveRowOrder", parent, ["b", "priority", "offscreen", "a", "moved", "capped"]]]);
  // The sidebar rebuilds that base from the lifted display and the saved order.
  assert.deepEqual(orderBandList(["priority", "a", "offscreen", "b"], (k) => k,
    { normal: { order: ["a", "priority", "offscreen", "b"], fresh: "first" } }), ["a", "priority", "offscreen", "b"]);
  assert.equal(order.mergeVisibleOrder(["a"], ["b", "a"]), null);
  assert.equal(order.mergeVisibleOrder(["a", "b"], ["a", "a"]), null);
});

test("pinned workspaces and chats reorder through their pins in manual and automatic sorts alike", () => {
  for (const canDragSessions of [true, false]) {
    const { input, writes } = channelInput({ canDragSessions, isChatPin: (key) => key.startsWith("chat") });
    const channels = createSidebarChannels(input);
    const { layout, drop } = mountDrag(channels.resolveChannel);
    const project = rowBandGroup("project:1", "pinned");
    const workspace = rowBandGroup("w", "pinned");
    layout(project, ["priority-a", "priority-b"]);
    layout(workspace, ["chat-b", "chat-a"], 100);
    layout(rowBandGroup("project:1", "normal"), ["x", "y"], 200);
    assert.equal(drop(project, "priority-a", 40), true);
    assert.equal(drop(workspace, "chat-b", 40), true);
    // Workspace priorities show oldest first, chats newest first; the move addresses the reversed display.
    assert.deepEqual(plain(writes), [["moveLevelPin", "priority-a", "priority-b", false], ["moveLevelPin", "chat-b", "chat-a", true]]);
    assert.equal(channels.canMove(rowBandGroup("project:1", "normal")), canDragSessions);
  }
});

test("the primary chat, closed groups and focus frames never move", () => {
  const channels = createSidebarChannels(channelInput().input);
  assert.equal(channels.resolveChannel(rowBandGroup("w", "locked")), null);
  assert.equal(channels.resolveChannel(rowBandGroup("closed:w", "normal")), null);
  assert.equal(channels.resolveChannel(rowBandGroup("focus", "normal")), null);
  assert.equal(channels.resolveChannel("unknown"), null);
});

// ── Move up / Move down on every band ────────────────────────────────

test("menu moves on rows use the visible band: normal rows merge into their slots, pins move by neighbor", () => {
  const parent = 'project:["h","/demo"]';
  const shown = ["pin-a", "pin-b", "a", "b", "c"];
  const { input, writes } = channelInput({
    canDragSessions: true,
    visibleRows: (group) => group === parent ? shown : group === "w" ? ["main", "chat-b", "chat-a", "x"] : [],
    rowBand: (key) => key.startsWith("pin") || key.startsWith("chat") ? "pinned" : key === "main" ? "locked" : "normal",
    rowSiblings: (group) => group === parent ? ["a", "pin-a", "hidden", "b", "c", "pin-b"] : [],
    isChatPin: (key) => key.startsWith("chat"),
  });
  const channels = createSidebarChannels(input);
  const normal = rowBandGroup(parent, "normal");
  const pinned = rowBandGroup(parent, "pinned");
  assert.deepEqual(plain(channels.placeOf(normal, "a")), { index: 0, last: 2 });
  assert.deepEqual(plain(channels.placeOf(normal, "c")), { index: 2, last: 2 });
  assert.deepEqual(plain(channels.placeOf(pinned, "pin-b")), { index: 1, last: 1 });
  assert.deepEqual(plain(channels.placeOf(rowBandGroup("w", "pinned"), "chat-b")), { index: 0, last: 1 });
  assert.equal(channels.placeOf(rowBandGroup("w", "locked"), "main"), null, "the primary chat has no band to move in");
  assert.equal(channels.placeOf(normal, "pin-a"), null, "a pinned row is not in the normal band");

  channels.moveItem(normal, "a", 1);
  channels.moveItem(normal, "a", -1); // Already first: nothing to cross.
  channels.moveItem(normal, "c", 1); // Already last.
  channels.moveItem(pinned, "pin-b", -1);
  channels.moveItem(rowBandGroup("w", "pinned"), "chat-b", 1);
  assert.deepEqual(plain(writes), [
    ["saveRowOrder", parent, ["b", "pin-a", "hidden", "a", "c", "pin-b"]],
    ["moveLevelPin", "pin-b", "pin-a", true],
    ["moveLevelPin", "chat-b", "chat-a", true],
  ]);

  // Normal rows follow the sort mode; pins move in every mode.
  const timed = createSidebarChannels({ ...input, canDragSessions: false });
  assert.equal(timed.canMove(normal), false);
  assert.equal(timed.canMove(pinned), true);
});

test("menu moves in the pinned section cover loose pins and the members a group shows", () => {
  const groups: PinGroup[] = [{ id: "g", name: "G", collapsed: false, keys: ["ws:a", "ws:offline", "ws:b", "ws:c"] }];
  const { input, writes } = channelInput({
    pinGroups: groups, pinMembers: (id) => id === "g" ? ["ws:a", "ws:b", "ws:c"] : [], loosePins: ["ws:x", "ws:y"],
  });
  const channels = createSidebarChannels(input);
  assert.deepEqual(plain(channels.placeOf(pinMembersGroup("g"), "ws:b")), { index: 1, last: 2 });
  assert.deepEqual(plain(channels.placeOf(PINNED_GROUP, "ws:y")), { index: 1, last: 1 });
  channels.moveItem(pinMembersGroup("g"), "ws:a", 1);
  channels.moveItem(pinMembersGroup("g"), "ws:c", -1);
  channels.moveItem(PINNED_GROUP, "ws:y", -1);
  assert.deepEqual(plain(writes), [
    ["editPinGroups", { type: "move-pin", key: "ws:a", groupId: "g", beforeKey: "ws:c" }],
    ["editPinGroups", { type: "move-pin", key: "ws:c", groupId: "g", beforeKey: "ws:b" }],
    ["moveTopPin", "ws:y", "ws:x", false, ["ws:x", "ws:y"]],
  ]);
  assert.deepEqual(editGroups(groups, { type: "move-pin", key: "ws:a", groupId: "g", beforeKey: "ws:c" })[0].keys,
    ["ws:offline", "ws:b", "ws:a", "ws:c"], "the offline member keeps its slot relative to its neighbors");
});
