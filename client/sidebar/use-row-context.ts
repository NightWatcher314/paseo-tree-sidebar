import { useMemo, useRef } from "react";
import type { Ctx } from "../tree/context";

type RowActions = Pick<Ctx, "hostLabel" | "projectsGroup" | "isChatProject" | "rootGroup" |
  "toggleProject" | "toggleNode" | "toggleGroup" | "setPins" | "toggleProjectPin" | "moveItem" | "canMoveItem" | "itemPlace" | "dragMove" | "dragEnd">;

/** The tree keeps one set of callbacks. A gesture always uses the latest fold and drag state. */
export function useRowActions(actions: RowActions): RowActions {
  const latest = useRef(actions);
  latest.current = actions;
  return useMemo<RowActions>(() => ({
    hostLabel: id => latest.current.hostLabel(id),
    projectsGroup: (key, pinned) => latest.current.projectsGroup(key, pinned),
    isChatProject: key => latest.current.isChatProject(key),
    rootGroup: key => latest.current.rootGroup(key),
    toggleProject: key => latest.current.toggleProject(key),
    toggleNode: (key, hasChildren) => latest.current.toggleNode(key, hasChildren),
    toggleGroup: key => latest.current.toggleGroup(key),
    setPins: (keys, pinned) => latest.current.setPins(keys, pinned),
    toggleProjectPin: key => latest.current.toggleProjectPin(key),
    moveItem: (group, key, delta) => latest.current.moveItem(group, key, delta),
    canMoveItem: group => latest.current.canMoveItem(group),
    itemPlace: target => latest.current.itemPlace(target),
    dragMove: (target, dy, pageY) => latest.current.dragMove(target, dy, pageY),
    dragEnd: (target, dy) => latest.current.dragEnd(target, dy),
  }), []);
}

/** Compare the row props themselves so new fields cannot be omitted from a parallel dependency list. */
export function useRowContext(next: Ctx): Ctx {
  const previous = useRef(next);
  const last = previous.current;
  const keys = Object.keys(next) as (keyof Ctx)[];
  if (keys.length !== Object.keys(last).length || keys.some(key => !Object.is(next[key], last[key]))) {
    previous.current = next;
  }
  return previous.current;
}
