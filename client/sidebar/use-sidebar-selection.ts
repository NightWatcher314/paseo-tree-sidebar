import { useCallback, useState, useEffect, useRef, useMemo } from "react";
import { useTranslation } from "@getpaseo/plugin/client";
import { shareUnchanged } from "../../shared/sidebar-perf";
import type { ProjectTree, TreeNode } from "../../shared/tree";
import type { Ctx } from "../tree/context";
import { useKeyedStore } from "../keyed-store";
import { useBatchController, type SelectedRowDescriptor } from "./batch-actions";
import { extText } from "./ext-strings";
import type { ContextMenuState } from "./context-menu";
import {
  EMPTY_SELECTION,
  applyRowSelectionClick,
  pruneSelection,
  shouldCommitSelectionState,
  toggleRowSelection,
  type SelectionModifiers,
  type SelectionState,
} from "../../shared/sidebar-selection";

export function useSidebarSelection({
  visibleRowKeys, fullBlocks, retitleAvailable, setPins, openContextMenu, contextMenu,
}: Pick<Ctx, "retitleAvailable" | "setPins" | "openContextMenu"> & {
  visibleRowKeys: readonly string[];
  fullBlocks: readonly ProjectTree[];
  contextMenu: ContextMenuState | null;
}) {
  const { t: te } = useTranslation(extText);
  const [selection, setSelection] = useState<SelectionState>(EMPTY_SELECTION);
  const selectionRef = useRef(selection);
  selectionRef.current = selection;
  const anchorRef = useRef<string | null>(null);
  // In the optional mirrored layout the two copies can mount and unmount independently.
  const rowDescriptorsRef = useRef(new Map<string, SelectedRowDescriptor>());
  const pinDescriptorsRef = useRef(new Map<string, SelectedRowDescriptor>());
  const [descriptorTick, setDescriptorTick] = useState(0);

  const visibleRowKeysRef = useRef(visibleRowKeys);
  visibleRowKeysRef.current = visibleRowKeys;

  const allTreeKeys = useMemo(() => {
    const keys = new Set<string>();
    const collect = (nodes: readonly TreeNode[]) => {
      for (const node of nodes) {
        keys.add(node.key);
        collect(node.children);
      }
    };
    for (const block of fullBlocks) {
      collect(block.roots);
      if (block.idle) collect(block.idle);
    }
    return keys;
  }, [fullBlocks]);

  useEffect(() => {
    if (anchorRef.current !== null && !allTreeKeys.has(anchorRef.current)) {
      anchorRef.current = null;
    }
    setSelection((prev) => pruneSelection(prev, allTreeKeys));
  }, [allTreeKeys]);

  const setRowDescriptor = useCallback((key: string, descriptor: SelectedRowDescriptor | null, pinned = false) => {
    const map = pinned ? pinDescriptorsRef.current : rowDescriptorsRef.current;
    const prev = map.get(key) ?? null;
    if (descriptor) {
      map.set(key, descriptor);
    } else {
      map.delete(key);
    }
    const changed =
      (prev === null) !== (descriptor === null) ||
      (prev !== null &&
        descriptor !== null &&
        (prev.label !== descriptor.label ||
          prev.pinned !== descriptor.pinned ||
          prev.pinDisabled !== descriptor.pinDisabled ||
          prev.nativePinned !== descriptor.nativePinned ||
          prev.canArchive !== descriptor.canArchive ||
          prev.worktree !== descriptor.worktree ||
          prev.hasChanges !== descriptor.hasChanges ||
          prev.activeTurn !== descriptor.activeTurn ||
          prev.copyRefId !== descriptor.copyRefId ||
          prev.workspaceRef?.key !== descriptor.workspaceRef?.key ||
          prev.agentRef?.key !== descriptor.agentRef?.key));
    if (changed && selectionRef.current.selected.has(key)) {
      setDescriptorTick((n) => n + 1);
    }
  }, []);

  const setPinDescriptor = useCallback((key: string, descriptor: SelectedRowDescriptor | null) =>
    setRowDescriptor(key, descriptor, true), [setRowDescriptor]);

  const clearSelection = useCallback(() => {
    anchorRef.current = null;
    setSelection(EMPTY_SELECTION);
  }, []);

  const removeSelectedKeys = useCallback((keys: readonly string[]) => {
    if (keys.length === 0) return;
    const drop = new Set(keys);
    if (anchorRef.current && drop.has(anchorRef.current)) anchorRef.current = null;
    setSelection((prev) => {
      const nextSelected = new Set<string>();
      for (const k of prev.selected) {
        if (!drop.has(k)) nextSelected.add(k);
      }
      return {
        selected: nextSelected,
        anchor: prev.anchor && !drop.has(prev.anchor) ? prev.anchor : null,
        mode: nextSelected.size > 0 ? prev.mode : false,
      };
    });
  }, []);

  const selectAllVisible = useCallback(() => {
    const keys = visibleRowKeysRef.current;
    anchorRef.current = keys[0] ?? null;
    setSelection({
      selected: new Set(keys),
      anchor: keys[0] ?? null,
      mode: selectionRef.current.mode,
    });
  }, []);

  const handleRowSelect = useCallback((key: string, modifiers: SelectionModifiers): boolean => {
    const prev: SelectionState = { ...selectionRef.current, anchor: anchorRef.current };
    const { next, shouldOpen } = applyRowSelectionClick(
      prev,
      key,
      visibleRowKeysRef.current,
      modifiers,
    );
    anchorRef.current = next.anchor;
    if (shouldCommitSelectionState(prev, next)) {
      selectionRef.current = next;
      setSelection(next);
    }
    return shouldOpen;
  }, []);

  const toggleSelectRow = useCallback((key: string, enterMode = false) => {
    setSelection((prev) => {
      const next = toggleRowSelection({ ...prev, anchor: anchorRef.current }, key, enterMode);
      anchorRef.current = next.anchor;
      selectionRef.current = next;
      return next;
    });
  }, []);

  const selectedMap = useMemo(
    () => new Map([...selection.selected].map((k) => [k, true] as const)),
    [selection.selected],
  );
  const sharedSelected = useRef<ReadonlyMap<string, boolean>>(new Map());
  sharedSelected.current = shareUnchanged(sharedSelected.current, selectedMap, (a, b) => a === b);
  const selectedStore = useKeyedStore(sharedSelected.current);
  const selectionActive = selection.selected.size > 0 || selection.mode;

  const selectedItems = useMemo(() => {
    void descriptorTick;
    if (selection.selected.size === 0) return [];
    const ordered: SelectedRowDescriptor[] = [];
    const seen = new Set<string>();
    for (const key of visibleRowKeys) {
      if (!selection.selected.has(key)) continue;
      const desc = pinDescriptorsRef.current.get(key) ?? rowDescriptorsRef.current.get(key);
      if (desc) {
        ordered.push(desc);
        seen.add(key);
      }
    }
    for (const key of selection.selected) {
      if (seen.has(key)) continue;
      const desc = pinDescriptorsRef.current.get(key) ?? rowDescriptorsRef.current.get(key);
      if (desc) ordered.push(desc);
    }
    return ordered;
  }, [selection.selected, visibleRowKeys, descriptorTick]);

  const batch = useBatchController({
    selectedItems,
    retitleAvailable,
    setPins,
    clearSelection,
    removeKeys: removeSelectedKeys,
  });

  // Archiving a whole group: select its rows, wait until each has drawn and registered what
  // archiving it takes, then open the batch dialog. Cancelling it drops the selection again.
  const [groupArchive, setGroupArchive] = useState<readonly string[] | null>(null);
  const groupArchiveOpen = useRef(false);
  const archiveRows = useCallback((keys: readonly string[]) => {
    if (keys.length === 0) return;
    const next: SelectionState = { selected: new Set(keys), anchor: keys[0] ?? null, mode: true };
    anchorRef.current = next.anchor;
    selectionRef.current = next;
    setSelection(next);
    setGroupArchive(keys);
  }, []);
  const { openArchive, closeArchive } = batch;
  const openArchiveRef = useRef(openArchive);
  openArchiveRef.current = openArchive;
  useEffect(() => {
    if (!groupArchive) return;
    const started = Date.now();
    let timer: ReturnType<typeof setTimeout>;
    const check = () => {
      // A row that never draws (its data gone meanwhile) must not hold the dialog back for long.
      const ready = groupArchive.every((key) => rowDescriptorsRef.current.has(key) || pinDescriptorsRef.current.has(key));
      if (!ready && Date.now() - started < 1000) {
        timer = setTimeout(check, 50);
        return;
      }
      setGroupArchive(null);
      groupArchiveOpen.current = true;
      openArchiveRef.current();
    };
    timer = setTimeout(check, 0);
    return () => clearTimeout(timer);
  }, [groupArchive]);
  const closeBatchArchive = useCallback(() => {
    closeArchive();
    if (groupArchiveOpen.current) {
      groupArchiveOpen.current = false;
      clearSelection();
    }
  }, [closeArchive, clearSelection]);

  const batchRef = useRef(batch);
  batchRef.current = batch;
  const openBatchContextMenu = useCallback(
    (x: number, y: number) => {
      const count = selectionRef.current.selected.size;
      if (count === 0) return;
      openContextMenu(te("batchMenuTitle", { n: count }), x, y, batchRef.current.buildBatchMenuItems());
    },
    [openContextMenu, te],
  );

  // Escape clears multiselect on web/Electron when no modal or context menu is open.
  useEffect(() => {
    if (!selectionActive || batch.archiveOpen || batch.broadcastOpen || contextMenu) return;
    const target = globalThis as unknown as {
      addEventListener?: (type: string, fn: (e: { key?: string }) => void) => void;
      removeEventListener?: (type: string, fn: (e: { key?: string }) => void) => void;
    };
    const onKey = (e: { key?: string }) => {
      if (e.key === "Escape") clearSelection();
    };
    target.addEventListener?.("keydown", onKey);
    return () => target.removeEventListener?.("keydown", onKey);
  }, [selectionActive, batch.archiveOpen, batch.broadcastOpen, contextMenu, clearSelection]);

  return {
    selection, selectionActive, selectedStore, selectedItems, setRowDescriptor, setPinDescriptor, clearSelection, removeSelectedKeys,
    selectAllVisible, handleRowSelect, toggleSelectRow, batch, archiveRows, closeBatchArchive, openBatchContextMenu,
    inactiveArchive: groupArchiveOpen.current,
  };
}
