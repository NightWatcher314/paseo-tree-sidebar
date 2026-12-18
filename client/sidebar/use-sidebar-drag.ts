import { useCallback, useEffect, useMemo, useRef } from "react";
import { PanResponder, type ScrollView, type View } from "react-native";
import type { PinGroup, PinGroupAction } from "../../shared/pin-groups";
import { dropIndex, move, placeAt, type BlockLayout } from "../../shared/project-order";
import {
  computeProjectIndex,
  sameDragItemState,
  sameProjectIndex,
  shareUnchanged,
  type DragItemState,
} from "../../shared/sidebar-perf";
import { createKeyedStore, useKeyedStore } from "../keyed-store";
import type { ProjectOrder } from "../project-order";
import { keepHiddenSlots, reorderSection, sectionSaved } from "../sidebar-visibility";
import { dragItemKey, isProjectsGroup, projectsGroup, type DragTarget, type ProjectIndexEntry } from "../tree/context";

// Separate sibling lists for the groups themselves and for each group's visible members.
export const PIN_GROUPS = "__pin_groups__";
const PIN_MEMBERS = "__pin_members__:";
export const pinMembersGroup = (id: string) => PIN_MEMBERS + id;
const isPinList = (group: string) => group === PIN_GROUPS || group.startsWith(PIN_MEMBERS);

interface SidebarDragOptions {
  compact: boolean;
  canDragProjects: boolean;
  canDragSessions: boolean;
  /** Present only when the pinned section is available for reordering. */
  pinGroups?: readonly PinGroup[];
  editPinGroups?(action: PinGroupAction): void;
  blocks: readonly { readonly projectKey: string }[];
  hostOf(key: string): string | null;
  rootOf(key: string): string;
  sessionKeys(group: string): string[];
  baseOrder: readonly string[];
  hiddenRoots: ReadonlySet<string>;
  order: Pick<ProjectOrder, "save" | "saveNodes">;
}

/** Owns list geometry, manual ordering and desktop gestures. Drag frames update only affected rows. */
export function useSidebarDrag({
  compact, canDragProjects, canDragSessions, pinGroups, editPinGroups, blocks, hostOf, rootOf, baseOrder, hiddenRoots, order, sessionKeys,
}: SidebarDragOptions) {
  const canDragProjectsRef = useRef(canDragProjects);
  canDragProjectsRef.current = canDragProjects;
  const canDragSessionsRef = useRef(canDragSessions);
  canDragSessionsRef.current = canDragSessions;
  const canDragPins = !compact && !!editPinGroups && !!pinGroups;
  const canDragPinsRef = useRef(canDragPins);
  canDragPinsRef.current = canDragPins;
  // A project moves among its own host's projects: a place in another host's section would not show.
  const sectionOf = useCallback(
    (key: string) => blocks.filter((b) => hostOf(b.projectKey) === hostOf(key)),
    [blocks, hostOf],
  );
  const projectIndexMap = useMemo(() => computeProjectIndex(blocks, hostOf), [blocks, hostOf]);
  const sharedProjectIndex = useRef<ReadonlyMap<string, ProjectIndexEntry>>(new Map());
  sharedProjectIndex.current = shareUnchanged(sharedProjectIndex.current, projectIndexMap, sameProjectIndex);
  const projectIndexStore = useKeyedStore(sharedProjectIndex.current);
  const moveProject = useCallback(
    (key: string, delta: -1 | 1) => {
      const shown = sectionOf(key).map((b) => rootOf(b.projectKey));
      const host = hostOf(key);
      order.save(reorderSection(baseOrder, move(shown, sectionSaved(baseOrder, host), rootOf(key), delta), host, hiddenRoots));
    },
    [sectionOf, hostOf, order, baseOrder, rootOf, hiddenRoots],
  );
  const projectsGroupOf = useCallback((projectKey: string) => projectsGroup(hostOf(projectKey)), [hostOf]);

  // Measure current sibling positions only after a gesture is granted. A tap needs no layout reads.
  const registry = useRef(new Map<string, Map<string, { item: View | null; head: View | null }>>());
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
      item?.measureInWindow((_x, y, _w, height) => {
        const prev = blocks.get(key);
        blocks.set(key, { key, y, height, head: prev?.head });
      });
      head?.measureInWindow((_x, _y, _w, height) => {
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
      if (rawDy === null) return;
      const dy = a ? rawDy + scroll.current.y - a.startScroll : rawDy;
      const land = landing(target, dy);
      if (!land) return;
      if (isPinList(target.group)) {
        const rows = registry.current.get(target.group);
        if (!canDragPins || !rows?.get(target.key)?.item) return;
        const groupId = target.group === PIN_GROUPS ? null : target.group.slice(PIN_MEMBERS.length);
        const keys = groupId === null ? pinGroups.map((g) => g.id) : pinGroups.find((g) => g.id === groupId)?.keys;
        if (!keys?.includes(target.key)) return;
        // Move next to the crossed sibling. A downward drop at the end of a visible
        // batch belongs before its first hidden member, not at the end of the saved list.
        const sibling = land.all[land.at]!.key;
        const index = keys.indexOf(sibling);
        if (index < 0 || !rows.get(sibling)?.item) return;
        const before = land.at > land.from ? keys[index + 1] ?? null : sibling;
        editPinGroups(groupId === null
          ? { type: "move-group", id: target.key, beforeId: before }
          : { type: "move-pin", key: target.key, groupId, beforeKey: before });
        return;
      }
      const shown = land.all.map((b) => b.key);
      if (isProjectsGroup(target.group)) {
        // Within the dragged project's host section; other hosts' places are left as they are.
        const host = hostOf(target.key);
        const next = placeAt(shown.map(rootOf), sectionSaved(baseOrder, host), rootOf(target.key), land.at);
        order.save(reorderSection(baseOrder, next, host, hiddenRoots));
      } else {
        // Unranked roots sort first, so a visible-only save would promote folded rows.
        const siblings = sessionKeys(target.group);
        const visible = new Set(shown);
        const hidden = new Set(siblings.filter((key) => !visible.has(key)));
        const next = placeAt(shown, [], target.key, land.at);
        order.saveNodes(target.group, keepHiddenSlots(next, siblings, hidden));
      }
    },
    [dragItemsStore, landing, hostOf, order, baseOrder, rootOf, hiddenRoots, sessionKeys, stopTimer, canDragPins, pinGroups, editPinGroups],
  );
  useEffect(() => {
    // Changing views may unmount the pin rows before a pointer-release event arrives.
    const target = pressedRef.current;
    if (!canDragPins && target && isPinList(target.group)) {
      pressedRef.current = null;
      if (active.current) dragEnd(target, null);
    }
  }, [canDragPins, dragEnd]);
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
          const isProject = isProjectsGroup(target.group);
          if (Math.abs(gesture.dy) > 6 && Math.abs(gesture.dy) > Math.abs(gesture.dx)) {
            if (isPinList(target.group)) return canDragPinsRef.current && (registry.current.get(target.group)?.size ?? 0) > 1;
            return isProject ? canDragProjectsRef.current : canDragSessionsRef.current;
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

  const scrollToRow = useCallback((key: string) => {
    let head: View | null = null;
    for (const [group, byKey] of registry.current) {
      if (isPinList(group)) continue; // A jump targets the flashed tree row, not a pinned copy.
      head = byKey.get(key)?.head ?? null;
      if (head) break;
    }
    const frame = frameRef.current;
    if (!head || !frame) return;
    head.measureInWindow((_x, y, _w, h) => {
      frame.measureInWindow((_fx, top, _fw, height) => {
        if (height <= 0 || (y >= top && y + h <= top + height)) return;
        const next = Math.max(0, scroll.current.y + (y - top) - height / 3);
        scroll.current.y = next;
        scrollRef.current?.scrollTo({ y: next, animated: true });
      });
    });
  }, []);

  return {
    scroll, scrollRef, frameRef, scrollToRow, listResponder,
    moveProject, projectsGroupOf, projectIndexStore,
    register, pressed, guard, dragMove, dragEnd, dragItemsStore,
  };
}
