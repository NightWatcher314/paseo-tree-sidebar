import { useCallback, useEffect, useMemo, useRef } from "react";
import { PanResponder, type ScrollView, type View } from "react-native";
import { dropIndex, type BlockLayout } from "../../shared/project-order";
import { sameDragItemState, type DragItemState } from "../../shared/sidebar-perf";
import { createKeyedStore } from "../keyed-store";
import { dragItemKey, type DragTarget } from "../tree/context";

export interface DragDrop {
  readonly key: string;
  /** The sibling the item crossed last: it lands right after it (`after`) or right before it. */
  readonly neighbor: string;
  readonly after: boolean;
  /** The measured display order of this group before the move. */
  readonly visibleKeys: readonly string[];
  readonly fromIndex: number;
  /** The new index of `key` in `visibleKeys`. */
  readonly toIndex: number;
}

export interface DragChannel {
  readonly canReorder: boolean;
  /** Called on a valid drop. */
  onDrop(event: DragDrop): void;
}

export interface SidebarDragOptions {
  compact: boolean;
  /** The reorder channel of a registered drag group. Null or `canReorder: false` disables dragging. */
  resolveChannel(group: string): DragChannel | null;
}

// RN Web defers measureInWindow until after the first transform. Read the original rect
// synchronously on that platform so a fast release sees the same drop as a slow drag.
function measureDragRect(node: View | null, accept: (top: number, height: number) => void) {
  if (!node) return;
  const rect = (node as unknown as { getBoundingClientRect?(): { top: number; height: number } }).getBoundingClientRect?.();
  if (rect) accept(rect.top, rect.height);
  else node.measureInWindow((_x, y, _width, height) => accept(y, height));
}

/**
 * Owns list geometry and desktop gestures. Each drag group is one band of one sibling list;
 * `resolveChannel` decides whether it moves and how a drop is saved. Drag frames update only
 * the affected rows.
 */
export function useSidebarDrag({ compact, resolveChannel }: SidebarDragOptions) {
  const registry = useRef(new Map<string, Map<string, { item: View | null; head: View | null }>>());
  const resolveRef = useRef(resolveChannel);
  resolveRef.current = resolveChannel;
  const canStart = (target: DragTarget) => {
    if (compact || !resolveRef.current(target.group)?.canReorder) return false;
    const rows = registry.current.get(target.group);
    return !!rows && rows.size > 1 && rows.has(target.key);
  };
  const canStartRef = useRef(canStart);
  canStartRef.current = canStart;

  // Measure current sibling positions only after a gesture is granted. A tap needs no layout reads.
  const measured = useRef<{ group: string; blocks: Map<string, BlockLayout> } | null>(null);
  const dragEndedAt = useRef(0);
  const register = useCallback(({ group, key }: DragTarget, part: "item" | "head", node: View | null) => {
    let byKey = registry.current.get(group);
    if (!byKey) registry.current.set(group, (byKey = new Map()));
    const entry = byKey.get(key) ?? { item: null, head: null };
    entry[part] = node;
    if (entry.item || entry.head) byKey.set(key, entry);
    else {
      byKey.delete(key);
      if (!byKey.size) registry.current.delete(group);
    }
  }, []);
  const measureGroup = useCallback((group: string) => {
    const blocks = new Map<string, BlockLayout>();
    measured.current = { group, blocks };
    for (const [key, { item, head }] of registry.current.get(group) ?? []) {
      measureDragRect(item, (y, height) => {
        const prev = blocks.get(key);
        blocks.set(key, { key, y, height, head: prev?.head });
      });
      measureDragRect(head, (_y, height) => {
        const prev = blocks.get(key);
        blocks.set(key, { key, y: prev?.y ?? 0, height: prev?.height ?? height, head: height });
      });
    }
  }, []);
  const groupBlocks = useCallback(
    (group: string) =>
      measured.current?.group === group
        ? [...measured.current.blocks.values()].filter((b) => b.height > 0).sort((x, y) => x.y - y.y)
        : [],
    [],
  );

  /** The index the dragged item would land at among the others; null when it would stay put. */
  const landing = useCallback(
    ({ group, key }: DragTarget, dy: number) => {
      const all = groupBlocks(group);
      const at = dropIndex(all, key, dy);
      const from = all.findIndex((b) => b.key === key);
      if (at < 0 || at === from) return null;
      return { all, at, from };
    },
    [groupBlocks],
  );
  const dragItemsStore = useMemo(() => createKeyedStore<DragItemState>(new Map(), sameDragItemState), []);
  const paintDrag = useCallback(
    (target: DragTarget, dy: number) => {
      const next = new Map<string, DragItemState>();
      next.set(dragItemKey(target), { dy, mark: null });
      const land = landing(target, dy);
      if (land) {
        const others = land.all.filter((b) => b.key !== target.key);
        const neighbor = others[land.at] ?? others[others.length - 1];
        if (neighbor) {
          const key = dragItemKey({ group: target.group, key: neighbor.key });
          next.set(key, { dy: null, mark: land.at < others.length ? "top" : "bottom" });
        }
      }
      dragItemsStore.setMap(next);
    },
    [dragItemsStore, landing],
  );

  // Auto-scroll: while the pointer rests near the top or bottom edge of the list, the list scrolls,
  // so an item can be dragged past a project or session too long to fit on screen. The dragged
  // item's offset counts the scroll as well as the pointer's move, so it stays under the pointer.
  const scrollRef = useRef<ScrollView>(null);
  /** The scroll view's frame, measured for where its edges are on the page. */
  const frameRef = useRef<View>(null);
  const scroll = useRef({ y: 0, top: 0, height: 0, content: 0 });
  const active = useRef<{ target: DragTarget; dy: number; pageY: number; startScroll: number } | null>(null);
  const timer = useRef<ReturnType<typeof setInterval> | null>(null);
  const stopTimer = useCallback(() => {
    if (timer.current) clearInterval(timer.current);
    timer.current = null;
  }, []);
  useEffect(() => stopTimer, [stopTimer]);
  const offset = (a: NonNullable<typeof active.current>) => a.dy + scroll.current.y - a.startScroll;
  const tick = useCallback(() => {
    const a = active.current;
    const { y, top, height, content } = scroll.current;
    if (!a || height <= 0) return;
    const edge = Math.min(64, height / 4);
    let step = 0;
    if (a.pageY < top + edge) step = -Math.ceil(((top + edge - a.pageY) / edge) * 18);
    else if (a.pageY > top + height - edge) step = Math.ceil(((a.pageY - (top + height - edge)) / edge) * 18);
    if (step === 0) return;
    const next = Math.max(0, Math.min(Math.max(0, content - height), y + Math.max(-18, Math.min(18, step))));
    if (next === y) return;
    scroll.current.y = next;
    scrollRef.current?.scrollTo({ y: next, animated: false });
    paintDrag(a.target, offset(a));
  }, [paintDrag]);
  const pressedRef = useRef<DragTarget | null>(null);
  const compactRef = useRef(compact);
  compactRef.current = compact;
  const measureGroupRef = useRef(measureGroup);
  measureGroupRef.current = measureGroup;
  const pressed = useCallback((target: DragTarget) => {
    pressedRef.current = target;
  }, []);
  const dragMove = useCallback(
    (target: DragTarget, dy: number, pageY: number) => {
      const a = active.current;
      if (!a || a.target.group !== target.group || a.target.key !== target.key) {
        active.current = { target, dy, pageY, startScroll: scroll.current.y };
        frameRef.current?.measureInWindow((_x, top, _w, height) => {
          scroll.current.top = top;
          scroll.current.height = height;
        });
        stopTimer();
        timer.current = setInterval(tick, 16);
      } else {
        a.dy = dy;
        a.pageY = pageY;
      }
      paintDrag(target, offset(active.current!));
    },
    [stopTimer, tick, paintDrag],
  );
  const dragEnd = useCallback(
    (target: DragTarget, rawDy: number | null) => {
      stopTimer();
      const a = active.current;
      active.current = null;
      dragItemsStore.setMap(new Map());
      dragEndedAt.current = Date.now();
      if (rawDy === null || !canStartRef.current(target)) return;
      const dy = a ? rawDy + scroll.current.y - a.startScroll : rawDy;
      const land = landing(target, dy);
      if (!land) return;
      const neighbor = land.all[land.at]!.key;
      const rows = registry.current.get(target.group);
      if (!rows?.get(target.key)?.item || !rows.get(neighbor)?.item) return;
      resolveRef.current(target.group)?.onDrop({
        key: target.key, neighbor, after: land.at > land.from,
        visibleKeys: land.all.map((b) => b.key), fromIndex: land.from, toIndex: land.at,
      });
    },
    [dragItemsStore, landing, stopTimer],
  );
  useEffect(() => {
    // A view change can disable the dragged list or unmount its rows before the pointer is released.
    const target = pressedRef.current;
    if (target && (compact || !resolveChannel(target.group)?.canReorder)) {
      pressedRef.current = null;
      if (active.current) dragEnd(target, null);
    }
  }, [resolveChannel, compact, dragEnd]);
  const guard = useCallback(
    <A extends unknown[]>(fn: (...args: A) => void) =>
      (...args: A) => {
        if (Date.now() - dragEndedAt.current > 400) fn(...args);
      },
    [],
  );

  // The one drag handler, on the list's frame: an ancestor of every row, so react-native-web always
  // asks it, however fast the pointer leaves the pressed row. It moves the item the press began on.
  /** Where the press began on the page. Offsets count from here: PanResponder's own `dy` starts at
   *  the moment the drag is granted, which drops the move that started it (all of it, after a quick
   *  flick), so the item would land short of the pointer. */
  const pressY = useRef(0);
  const lastY = useRef(0);
  const latestDrag = useRef({ dragMove, dragEnd });
  latestDrag.current = { dragMove, dragEnd };
  const step = (target: DragTarget) => latestDrag.current.dragMove(target, lastY.current - pressY.current, lastY.current);
  const stepRef = useRef(step);
  stepRef.current = step;
  const listResponder = useMemo(
    () =>
      PanResponder.create({
        // Runs first on every press in the list (capture goes from the top down), before a row
        // records itself, so a press outside any row leaves nothing to drag.
        onStartShouldSetPanResponderCapture: (e) => {
          pressedRef.current = null;
          pressY.current = lastY.current = e.nativeEvent.pageY;
          return false;
        },
        onMoveShouldSetPanResponderCapture: (_, gesture) => {
          const target = pressedRef.current;
          if (compactRef.current || target === null) return false;
          if (Math.abs(gesture.dy) > 6 && Math.abs(gesture.dy) > Math.abs(gesture.dx)) {
            return canStartRef.current(target);
          }
          return false;
        },
        onPanResponderGrant: (e) => {
          lastY.current = e.nativeEvent.pageY;
          const target = pressedRef.current;
          if (target) {
            // Measure right before the first drag frame moves the item, so plain clicks never
            // pay for batch `measureInWindow` reflows.
            measureGroupRef.current(target.group);
            stepRef.current(target);
          }
        },
        onPanResponderMove: (e) => {
          lastY.current = e.nativeEvent.pageY;
          if (pressedRef.current) stepRef.current(pressedRef.current);
        },
        onPanResponderRelease: () => {
          const target = pressedRef.current;
          pressedRef.current = null;
          // The release lands where the last move left the pointer.
          if (target) latestDrag.current.dragEnd(target, lastY.current - pressY.current);
        },
        onPanResponderTerminate: () => {
          const target = pressedRef.current;
          pressedRef.current = null;
          if (target) latestDrag.current.dragEnd(target, null);
        },
        onPanResponderTerminationRequest: () => false,
      }).panHandlers,
    [],
  );

  return {
    scroll, scrollRef, frameRef, listResponder,
    register, pressed, guard, dragMove, dragEnd, dragItemsStore,
  };
}
