// Mounts the generic `useSidebarDrag` with a channel resolver, and lays rows out for a drag.
import { createKeyedStore } from "../../client/keyed-store.ts";
import type { SidebarChannelInput } from "../../client/sidebar/drag-channels.ts";
import type { DragChannel } from "../../client/sidebar/use-sidebar-drag.ts";
import * as order from "../../shared/project-order.ts";
import * as perf from "../../shared/sidebar-perf.ts";
import { createReact, loadClient } from "./client-sandbox.ts";

type Any = any; // eslint-disable-line @typescript-eslint/no-explicit-any

export const dragEvent = (pageY: number) => ({ nativeEvent: { pageY } });

export function loadSidebarDrag(react: unknown, globals: Record<string, unknown> = { setInterval: () => 1, clearInterval() {} }) {
  const ctx = loadClient("client/tree/context.ts");
  return loadClient<Any>("client/sidebar/use-sidebar-drag.ts", [], {
    react,
    globals,
    modules: {
      "react-native": { PanResponder: { create: (panHandlers: unknown) => ({ panHandlers }) } },
      "../../shared/project-order": order,
      "../../shared/sidebar-perf": perf,
      "../tree/context": ctx,
      "../keyed-store": { createKeyedStore, useKeyedStore: (map: unknown) => map },
    },
  });
}

export function mountDrag(resolveChannel: (group: string) => DragChannel | null, options: { compact?: boolean; globals?: Record<string, unknown> } = {}) {
  const runtime = createReact();
  const { useSidebarDrag } = loadSidebarDrag(runtime.react, options.globals);
  const mount = runtime.mount(useSidebarDrag, { compact: options.compact ?? false, resolveChannel });
  const drag = mount.tree();
  const responder = drag.listResponder;
  /** Registers `keys` 30px apart from `top`, measured through `measureInWindow`. */
  const layout = (group: string, keys: readonly string[], top = 0, measured?: string[]) => {
    for (const [index, key] of keys.entries()) {
      drag.register({ group, key }, "item", {
        measureInWindow(callback: (...args: number[]) => void) {
          measured?.push(key);
          callback(0, top + 30 * index, 200, 30);
        },
      });
    }
  };
  /** Presses `key` and moves the pointer `dy`: true when the list captures the drag. */
  const press = (group: string, key: string, dy = 35) => {
    responder.onStartShouldSetPanResponderCapture(dragEvent(20));
    drag.pressed({ group, key });
    return responder.onMoveShouldSetPanResponderCapture(null, { dy, dx: 0 }) as boolean;
  };
  /** Drags `key` by `dy` and releases. */
  const drop = (group: string, key: string, dy: number) => {
    if (!press(group, key)) return false;
    responder.onPanResponderGrant(dragEvent(20 + dy));
    responder.onPanResponderRelease();
    return true;
  };
  return { drag, responder, mount, layout, press, drop };
}

/** A full channel input that records every write. Override what a test needs. */
export function channelInput(overrides: Partial<SidebarChannelInput> = {}) {
  const writes: unknown[][] = [];
  const record = (name: string) => (...args: unknown[]) => { writes.push([name, ...args]); };
  const input: SidebarChannelInput = {
    canDragProjects: true, canDragSessions: true, canReorderPins: true, canReorderHosts: true, showPinnedSection: true,
    hosts: [], pinnedHosts: [], savedHosts: [], saveHosts: record("saveHosts"), moveHostPin: record("moveHostPin"),
    blocks: [], hostOf: () => null, rootOf: (key) => key, baseOrder: [], hiddenRoots: new Set(), pinnedProjectRoots: new Set(),
    saveProjectOrder: record("saveProjectOrder"), moveProjectPin: record("moveProjectPin"),
    rowSiblings: () => [], visibleRows: () => [], rowBand: () => "normal", saveRowOrder: record("saveRowOrder"),
    isChatPin: () => false, moveLevelPin: record("moveLevelPin"),
    pinGroups: undefined, pinMembers: () => [], editPinGroups: record("editPinGroups"), loosePins: [], moveTopPin: record("moveTopPin"),
    ...overrides,
  };
  return { input, writes };
}
