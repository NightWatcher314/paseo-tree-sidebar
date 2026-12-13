import assert from "node:assert/strict";
import { test } from "node:test";
import { createKeyedStore } from "../client/keyed-store.ts";
import * as visibility from "../client/sidebar-visibility.ts";
import * as order from "../shared/project-order.ts";
import * as perf from "../shared/sidebar-perf.ts";
import { createReact, loadClient, plain } from "./helpers/client-sandbox.ts";

const event = (pageY: number) => ({ nativeEvent: { pageY } });

function setup(options: { compact?: boolean; canDragSessions?: boolean } = {}) {
  const runtime = createReact();
  const ctx = loadClient("client/tree/context.ts");
  const saved: Array<readonly string[]> = [];
  const measured: string[] = [];
  let tick: (() => void) | null = null;
  const { useSidebarDrag } = loadClient("client/sidebar/use-sidebar-drag.ts", [], {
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
  const start = (group: string) => {
    for (const [index, key] of ["a", "b"].entries()) {
      drag.register({ group, key }, "item", {
        measureInWindow(callback: (...args: number[]) => void) {
          measured.push(key);
          callback(0, 30 * index, 200, 30);
        },
      });
    }
    responder.onStartShouldSetPanResponderCapture(event(20));
    drag.pressed({ group, key: "a" });
    return responder.onMoveShouldSetPanResponderCapture(null, { dy: 35, dx: 0 });
  };
  return { start, drag, responder, saved, measured, mount, timer: () => tick };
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
