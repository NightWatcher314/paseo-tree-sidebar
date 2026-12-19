import type { TreeNode } from "./tree";
import { visibleChildrenForNode, visibleRootsForProject, type ActivePath } from "./sidebar-logic";

export interface SelectionState {
  readonly selected: ReadonlySet<string>;
  readonly anchor: string | null;
  /** True when the user explicitly entered multi-select mode (e.g. from a menu on touch/desktop). */
  readonly mode: boolean;
}

export interface SelectionModifiers {
  readonly ctrlOrMeta?: boolean;
  readonly shift?: boolean;
}

export const EMPTY_SELECTION: SelectionState = {
  selected: new Set<string>(),
  anchor: null,
  mode: false,
};

export interface SelectionClickResult {
  readonly next: SelectionState;
  /** True when the row should navigate/open normally; false when the click only mutated selection. */
  readonly shouldOpen: boolean;
}

/**
 * Walks the currently visible sidebar tree rows in exact top-to-bottom display order.
 * Used as the index for Shift+Click range selection so ranges match what the user sees.
 */
export function flattenVisibleRowKeys(
  blocks: readonly { projectKey: string; roots: readonly TreeNode[] }[],
  isProjectOpen: (projectKey: string) => boolean,
  isNodeOpen: (nodeKey: string, hasChildren: boolean) => boolean,
  activePath: ActivePath,
  keepActiveVisible: boolean,
  capGroup?: (groupKey: string, nodes: readonly TreeNode[]) => readonly TreeNode[],
  runningRootsByProject?: ReadonlyMap<string, ReadonlySet<string>>,
): string[] {
  const keys: string[] = [];
  const visit = (nodes: readonly TreeNode[]) => {
    for (const node of nodes) {
      if (node.kind === "workspace" && node.shortcut) continue;
      keys.push(node.key);
      const hasChildren = node.children.length > 0;
      if (!hasChildren) continue;
      const open = isNodeOpen(node.key, true);
      const rawChildren = visibleChildrenForNode(node, open, activePath, keepActiveVisible);
      const children = open && capGroup ? capGroup(`node:${node.key}`, rawChildren) : rawChildren;
      visit(children);
    }
  };
  for (const block of blocks) {
    const open = isProjectOpen(block.projectKey);
    const rawRoots = visibleRootsForProject(
      block,
      open,
      activePath,
      keepActiveVisible,
      runningRootsByProject?.get(block.projectKey),
    );
    const roots = open && capGroup ? capGroup(`proj:${block.projectKey}`, rawRoots) : rawRoots;
    visit(roots);
  }
  return keys;
}

/**
 * HAPI-style sidebar row selection semantics:
 * - Plain click (outside explicit multi-select mode): clears selection, sets anchor to `key`, opens row.
 * - Ctrl/Cmd + click (or any click while `mode` is active): toggles `key` without navigating;
 *   importantly, the first Ctrl+click NEVER auto-adds the currently open session.
 * - Shift + click: selects contiguous visible range `[anchor..key]` (replaces existing selection);
 *   if no valid anchor exists in `visibleOrder`, selects `[key]` and sets anchor.
 * - Ctrl/Cmd + Shift + click: unions contiguous visible range `[anchor..key]` into existing selection.
 */
export function applyRowSelectionClick(
  state: SelectionState,
  key: string,
  visibleOrder: readonly string[],
  modifiers: SelectionModifiers = {},
): SelectionClickResult {
  const ctrlOrMeta = Boolean(modifiers.ctrlOrMeta);
  const shift = Boolean(modifiers.shift);

  if (shift) {
    const targetIdx = visibleOrder.indexOf(key);
    const anchorIdx = state.anchor !== null ? visibleOrder.indexOf(state.anchor) : -1;
    if (targetIdx >= 0 && anchorIdx >= 0) {
      const start = Math.min(anchorIdx, targetIdx);
      const end = Math.max(anchorIdx, targetIdx);
      const nextSelected = ctrlOrMeta ? new Set(state.selected) : new Set<string>();
      for (let i = start; i <= end; i += 1) {
        nextSelected.add(visibleOrder[i]);
      }
      return {
        next: {
          selected: nextSelected,
          anchor: state.anchor,
          mode: state.mode,
        },
        shouldOpen: false,
      };
    }
    const nextSelected = ctrlOrMeta ? new Set(state.selected) : new Set<string>();
    nextSelected.add(key);
    return {
      next: {
        selected: nextSelected,
        anchor: key,
        mode: state.mode,
      },
      shouldOpen: false,
    };
  }

  if (ctrlOrMeta || state.mode) {
    const nextSelected = new Set(state.selected);
    if (nextSelected.has(key)) {
      nextSelected.delete(key);
    } else {
      nextSelected.add(key);
    }
    return {
      next: {
        selected: nextSelected,
        anchor: key,
        mode: state.mode,
      },
      shouldOpen: false,
    };
  }

  return {
    next: {
      selected: state.selected.size > 0 ? new Set<string>() : state.selected,
      anchor: key,
      mode: false,
    },
    shouldOpen: true,
  };
}

/**
 * Returns true when a selection transition changes anything rendered in React (`selected` or `mode`).
 * Plain clicks outside multi-select mode only move `anchor` for a future Shift+Click, which can stay
 * in a ref without triggering a full sidebar re-render on every navigation tap.
 */
export function shouldCommitSelectionState(prev: SelectionState, next: SelectionState): boolean {
  if (prev.mode !== next.mode) return true;
  if (prev.selected.size !== next.selected.size) return true;
  for (const key of prev.selected) {
    if (!next.selected.has(key)) return true;
  }
  return false;
}

/** Explicitly toggles a row in/out of selection (e.g. checkbox tap or context menu "Select"). */
export function toggleRowSelection(
  state: SelectionState,
  key: string,
  enterMode = false,
): SelectionState {
  const nextSelected = new Set(state.selected);
  if (nextSelected.has(key)) {
    nextSelected.delete(key);
  } else {
    nextSelected.add(key);
  }
  return {
    selected: nextSelected,
    anchor: key,
    mode: enterMode ? true : state.mode,
  };
}

/** Drops keys that are no longer present in the sidebar tree (e.g. after archiving). */
export function pruneSelection(
  state: SelectionState,
  validKeys: ReadonlySet<string>,
): SelectionState {
  let changed = false;
  const nextSelected = new Set<string>();
  for (const key of state.selected) {
    if (validKeys.has(key)) {
      nextSelected.add(key);
    } else {
      changed = true;
    }
  }
  const nextAnchor = state.anchor !== null && validKeys.has(state.anchor) ? state.anchor : null;
  if (nextAnchor !== state.anchor) {
    changed = true;
  }
  if (!changed) {
    return state;
  }
  return {
    selected: nextSelected,
    anchor: nextAnchor,
    mode: nextSelected.size > 0 ? state.mode : false,
  };
}

/**
 * HAPI mixed-state pin rule:
 * If at least one selected workspace is not pinned, batch action pins all of them;
 * only when every selected workspace is already pinned does it unpin all.
 */
export function resolveBatchPinTarget(items: readonly { pinned: boolean }[]): boolean {
  return items.some((item) => !item.pinned);
}

/** Formats selected sessions as newline-separated `label (id)` references. */
export function formatBatchReferences(
  items: readonly { label: string; copyRefId: string }[],
): string {
  return items.map((item) => `${item.label} (${item.copyRefId})`).join("\n");
}

export interface ArchivePartition<T> {
  readonly archivable: readonly T[];
  readonly runningSkipped: readonly T[];
  readonly worktreeCount: number;
  readonly withChangesCount: number;
}

export function partitionArchiveCandidates<
  T extends { canArchive: boolean; worktree: boolean; hasChanges: boolean },
>(items: readonly T[]): ArchivePartition<T> {
  const archivable: T[] = [];
  const runningSkipped: T[] = [];
  let worktreeCount = 0;
  let withChangesCount = 0;
  for (const item of items) {
    if (!item.canArchive) {
      runningSkipped.push(item);
      continue;
    }
    archivable.push(item);
    if (item.worktree) worktreeCount += 1;
    if (item.hasChanges) withChangesCount += 1;
  }
  return { archivable, runningSkipped, worktreeCount, withChangesCount };
}
