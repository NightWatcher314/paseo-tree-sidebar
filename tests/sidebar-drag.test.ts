import assert from "node:assert/strict";
import { test } from "node:test";
import { createKeyedStore } from "../client/keyed-store.ts";
import * as visibility from "../client/sidebar-visibility.ts";
import { editGroups, type PinGroup, type PinGroupAction } from "../shared/pin-groups.ts";
import * as order from "../shared/project-order.ts";
import * as perf from "../shared/sidebar-perf.ts";
import { createReact, loadClient, plain } from "./helpers/client-sandbox.ts";

const event = (pageY: number) => ({ nativeEvent: { pageY } });

function setup(options: {
  compact?: boolean;
  canDragProjects?: boolean;
  canDragSessions?: boolean;
  pinGroups?: readonly PinGroup[];
  editPinGroups?(action: PinGroupAction): void;
  savedTopPins?: readonly string[];
  movePin?(key: string, neighbor: string, after: boolean): void;
  rowKind?(key: string): "chat-pin" | "project-priority" | "ordinary";
  siblings?(group: string): readonly string[];
} = {}) {
  const runtime = createReact();
  const ctx = loadClient("client/tree/context.ts");
  const saved: Array<readonly string[]> = [];
  const measured: string[] = [];
  let tick: (() => void) | null = null;
  const { useSidebarDrag, PIN_GROUPS, pinMembersGroup } = loadClient("client/sidebar/use-sidebar-drag.ts", [], {
    react: runtime.react,
    globals: {
      setInterval(fn: () => void) { tick = fn; return 1; },
      clearInterval() { tick = null; },
    },
    modules: {
      "react-native": { PanResponder: { create: (panHandlers: unknown) => ({ panHandlers }) } },
      "../../shared/project-order": order,
      "../../shared/sidebar-perf": perf,
      "../tree/context": ctx,
      "../sidebar-visibility": visibility,
      "../keyed-store": { createKeyedStore, useKeyedStore: (map: unknown) => map },
    },
  });
  const mount = runtime.mount(useSidebarDrag, {
    compact: false, canDragProjects: true, canDragSessions: true, ...options,
    blocks: [{ projectKey: "a" }, { projectKey: "b" }],
    hostOf: () => null,
    rootOf: (key: string) => key,
    baseOrder: ["a", "hidden", "b"],
    hiddenRoots: new Set(["hidden"]),
    order: {
      save: (keys: readonly string[]) => saved.push(keys),
      saveNodes: (group: string, keys: readonly string[]) => saved.push([group, ...keys]),
    },
  });
  const drag = mount.tree();
  const responder = drag.listResponder;
  const start = (group: string, keys = ["a", "b"], pressedKey = keys[0]) => {
    for (const [index, key] of keys.entries()) {
      drag.register({ group, key }, "item", {
        measureInWindow(callback: (...args: number[]) => void) {
          measured.push(key);
          callback(0, 30 * index, 200, 30);
        },
      });
    }
    responder.onStartShouldSetPanResponderCapture(event(20));
    drag.pressed({ group, key: pressedKey });
    return responder.onMoveShouldSetPanResponderCapture(null, { dy: 35, dx: 0 });
  };
  return { start, drag, responder, saved, measured, mount, timer: () => tick, PIN_GROUPS, pinMembersGroup, loose: ctx.PINNED_GROUP };
}

test("a tap skips measurement, drag frames update keyed rows, release persists the drop", () => {
  const { start, drag, responder, measured, saved, timer, mount } = setup();
  const changes: string[] = [];
  for (const key of ["a", "b", "c"]) {
    drag.dragItemsStore.subscribe("parent\0" + key, () => changes.push(key));
  }
  assert.equal(start("parent"), true);
  assert.deepEqual(measured, []);
  responder.onPanResponderGrant(event(55));
  assert.deepEqual(measured, ["a", "b"]);
  assert.deepEqual(plain(drag.dragItemsStore.get("parent\0a")), { dy: 35, mark: null });
  assert.deepEqual(plain(drag.dragItemsStore.get("parent\0b")), { dy: null, mark: "bottom" });
  responder.onPanResponderMove(event(56));
  assert.deepEqual(changes, ["a", "b", "a"], "unchanged drop mark does not notify again");
  responder.onPanResponderRelease();
  assert.equal(mount.renders(), 1, "dragging does not invalidate the sidebar");
  assert.deepEqual(saved, [["parent", "b", "a"]]);
  assert.equal(drag.dragItemsStore.current().size, 0);
  assert.equal(timer(), null);
});

test("dragging and moving a project keep the hidden project in place", () => {
  const { start, drag, responder, saved } = setup();
  assert.equal(start(drag.projectsGroupOf("a")), true);
  responder.onPanResponderGrant(event(55));
  responder.onPanResponderRelease();
  drag.moveProject("b", -1);
  assert.deepEqual(saved, [["b", "hidden", "a"], ["b", "hidden", "a"]]);
});

test("compact or non-manual ordering does not capture drag, cancellation clears auto-scroll", () => {
  assert.equal(setup({ compact: true }).start("parent"), false);
  assert.equal(setup({ canDragSessions: false }).start("parent"), false);
  const { start, drag, responder, saved, timer } = setup();
  drag.scroll.current = { y: 0, top: 0, height: 100, content: 400 };
  const offsets: number[] = [];
  drag.scrollRef.current = { scrollTo: ({ y }: { y: number }) => offsets.push(y) };
  start("parent");
  responder.onPanResponderGrant(event(100));
  timer()!();
  assert.deepEqual(offsets, [18]);
  assert.equal(drag.dragItemsStore.get("parent\0a").dy, 98);
  responder.onPanResponderTerminate();
  assert.equal(timer(), null);
  assert.equal(drag.dragItemsStore.current().size, 0);
  assert.deepEqual(saved, []);
});

const pinGroup = (id: string, keys: string[] = []): PinGroup => ({ id, name: id, keys, collapsed: false });

test("pin groups reorder independently of project and session sorting without changing tree orders", () => {
  const edits: PinGroupAction[] = [];
  const { start, drag, responder, saved, measured, timer, PIN_GROUPS } = setup({
    pinGroups: [pinGroup("g1"), pinGroup("g2"), pinGroup("g3")],
    canDragProjects: false, canDragSessions: false, editPinGroups: (action) => edits.push(action),
  });
  assert.equal(start(PIN_GROUPS, ["g1", "g2", "g3"]), true);
  assert.deepEqual(measured, []);
  for (const key of ["g1", "g2", "g3"]) {
    drag.register({ group: PIN_GROUPS, key }, "head", {
      measureInWindow(callback: (...args: number[]) => void) { callback(0, 0, 200, 25); },
    });
  }
  drag.register({ group: PIN_GROUPS, key: "g2" }, "item", {
    measureInWindow(callback: (...args: number[]) => void) { callback(0, 30, 200, 240); },
  });
  drag.register({ group: PIN_GROUPS, key: "g3" }, "item", {
    measureInWindow(callback: (...args: number[]) => void) { callback(0, 270, 200, 30); },
  });
  responder.onPanResponderGrant(event(55));
  assert.equal(drag.dragItemsStore.get(PIN_GROUPS + "\0g3").mark, "top", "crossing the header moves past its whole expanded group");
  responder.onPanResponderRelease();
  let opened = false;
  drag.guard(() => { opened = true; })();
  assert.equal(opened, false, "release must not also collapse the group");
  assert.deepEqual(plain(edits), [{ type: "move-group", id: "g1", beforeId: "g3" }]);
  assert.deepEqual(saved, []);
  assert.equal(timer(), null);
});

test("members reorder within their own pin group by host-scoped keys, including legacy workspace pins", () => {
  const edits: PinGroupAction[] = [];
  const id = "group/1:2";
  const keys = ['["one","id"]', '["two","id"]', 'ws:["one","ws"]'];
  const { start, drag, responder, saved, measured, pinMembersGroup } = setup({
    pinGroups: [pinGroup(id, keys)],
    canDragSessions: false, editPinGroups: (action) => edits.push(action),
  });
  const group = pinMembersGroup(id);
  start(pinMembersGroup("other"));
  assert.equal(start(group, keys, keys[2]), true);
  responder.onPanResponderGrant(event(-48));
  assert.deepEqual(measured, keys);
  assert.equal(drag.dragItemsStore.get(group + "\0" + keys[0]).mark, "top");
  responder.onPanResponderRelease();
  start(group, keys);
  responder.onPanResponderGrant(event(110));
  responder.onPanResponderRelease();
  assert.deepEqual(plain(edits), [
    { type: "move-pin", key: keys[2], groupId: id, beforeKey: keys[0] },
    { type: "move-pin", key: keys[0], groupId: id, beforeKey: null },
  ]);
  assert.deepEqual(saved, []);
});

test("disabled, compact, cancelled and unmounted pin lists cannot write a reordered tree", () => {
  const disabled = setup();
  assert.equal(disabled.start(disabled.PIN_GROUPS), false);
  assert.equal(disabled.start(disabled.pinMembersGroup("g")), false);
  const edits: PinGroupAction[] = [];
  const editPinGroups = (action: PinGroupAction) => edits.push(action);
  const pinGroups = [pinGroup("g", ["a", "b"])];
  const compact = setup({ compact: true, pinGroups, editPinGroups });
  assert.equal(compact.start(compact.PIN_GROUPS), false);
  const { start, drag, responder, saved, timer, pinMembersGroup } = setup({ pinGroups, editPinGroups });
  const group = pinMembersGroup("g");
  assert.equal(start(group, ["a"]), false, "no gesture for a single sibling");
  start(group);
  responder.onPanResponderGrant(event(60));
  responder.onPanResponderTerminate();
  assert.equal(timer(), null);
  start(group);
  responder.onPanResponderGrant(event(60));
  drag.register({ group, key: "a" }, "item", null);
  responder.onPanResponderRelease();
  assert.equal(drag.dragItemsStore.current().size, 0);
  assert.deepEqual(edits, []);
  assert.deepEqual(saved, []);
});

test("dropping at the end of a visible batch keeps hidden and offline members", () => {
  let groups = [pinGroup("g", ["a", "offline", "b", "capped"])];
  const { start, responder, saved, pinMembersGroup } = setup({
    pinGroups: groups, editPinGroups: (action) => { groups = editGroups(groups, action); },
  });
  assert.equal(start(pinMembersGroup("g"), ["a", "b"]), true);
  responder.onPanResponderGrant(event(100));
  responder.onPanResponderRelease();
  assert.deepEqual(groups[0]!.keys, ["offline", "b", "a", "capped"]);
  assert.deepEqual(saved, []);
});

test("a drag only measures its own list when the workspace also has a pinned copy", () => {
  const { drag, start, responder, measured, pinMembersGroup } = setup();
  drag.register({ group: pinMembersGroup("g"), key: "a" }, "head", {
    measureInWindow() { assert.fail("unrelated pinned copy measured"); },
  });
  assert.equal(start("parent"), true);
  responder.onPanResponderGrant(event(60));
  assert.deepEqual(measured, ["a", "b"]);
  responder.onPanResponderTerminate();
});

test("loose workspace pins and local chats drag only among their own kind even when ordinary rows sort by time", () => {
  const moves: unknown[] = [];
  const { start, responder, loose, saved } = setup({
    canDragProjects: false, canDragSessions: false, savedTopPins: ["ws:w", "ws:v"],
    movePin: (...args) => moves.push(args),
    rowKind: (key) => key.startsWith("chat") ? "chat-pin" : "ordinary",
  });
  assert.equal(start(loose, ["ws:w", "ws:v"]), true);
  responder.onPanResponderGrant(event(50));
  responder.onPanResponderRelease();
  assert.equal(start("w", ["chat-b", "chat-a", "ordinary"], "ordinary"), false);
  assert.equal(start("w", ["chat-b", "chat-a", "ordinary"]), true);
  responder.onPanResponderGrant(event(120));
  responder.onPanResponderRelease();
  assert.deepEqual(moves, [["ws:w", "ws:v", true], ["chat-b", "chat-a", true]]);
  assert.deepEqual(saved, []);
});

test("fast web drag reads untransformed rectangles and preserves gaps for paged, priority and hidden rows", () => {
  const full = ["priority", "a", "offscreen", "b", "moved", "capped"];
  const { start, responder, drag, saved } = setup({
    rowKind: (key) => key === "priority" ? "project-priority" : "ordinary",
    siblings: () => full,
  });
  const group = "project:demo";
  const keys = ["priority", "a", "b"];
  assert.equal(start(group, keys, "priority"), false);
  assert.equal(start(group, keys, "a"), true);
  let reads = 0;
  keys.forEach((key, i) => drag.register({ group, key }, "item", {
    getBoundingClientRect() { reads++; return { top: i * 30, height: 30 }; },
    measureInWindow() { assert.fail("web geometry must not wait for a delayed measurement"); },
  }));
  assert.equal(reads, 0);
  responder.onPanResponderGrant(event(50));
  responder.onPanResponderRelease();
  assert.deepEqual(saved, [[group, "priority", "b", "offscreen", "a", "moved", "capped"]]);
  assert.equal(order.mergeVisibleOrder(["a"], ["b", "a"]), null);
  assert.equal(order.mergeVisibleOrder(["a", "b"], ["a", "a"]), null);
});

test("project pin drag in a time-sorted project moves only the visible priority slots", () => {
  const moves: unknown[][] = [];
  const { start, responder, saved } = setup({
    canDragSessions: false, movePin: (...args) => moves.push(args),
    rowKind: key => key.startsWith("priority") ? "project-priority" : "ordinary",
  });
  const rows = ["priority-a", "priority-b", "chat"];
  assert.equal(start("project:1", rows, "chat"), false);
  assert.equal(start("project:1", rows), true);
  responder.onPanResponderGrant(event(100));
  responder.onPanResponderRelease();
  assert.deepEqual(moves, [["priority-a", "priority-b", false]]);
  assert.deepEqual(saved, []);
});
