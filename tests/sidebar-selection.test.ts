import assert from "node:assert/strict";
import { describe, test } from "node:test";
import type { TreeNode } from "../shared/tree.ts";
import type { ActivePath } from "../shared/sidebar-logic.ts";
import {
  EMPTY_SELECTION,
  applyRowSelectionClick,
  flattenVisibleRowKeys,
  formatBatchReferences,
  partitionArchiveCandidates,
  pruneSelection,
  resolveBatchPinTarget,
  toggleRowSelection,
} from "../shared/sidebar-selection.ts";

const ORDER = ["ws-1", "ws-2", "ag-2a", "ws-3", "ws-4"];
const EMPTY_ACTIVE_PATH: ActivePath = {
  activeNodeKey: null,
  ancestorProjects: new Set(),
  ancestorNodes: new Set(),
};

describe("HAPI-style sidebar multiselect logic", () => {
  test("plain click opens row, clears selection, and records anchor", () => {
    const start = { selected: new Set(["ws-1", "ws-2"]), anchor: "ws-1", mode: false };
    const { next, shouldOpen } = applyRowSelectionClick(start, "ws-3", ORDER);
    assert.equal(shouldOpen, true);
    assert.deepEqual([...next.selected], []);
    assert.equal(next.anchor, "ws-3");
    assert.equal(next.mode, false);
  });

  test("first Ctrl/Cmd+click selects ONLY the clicked row (never auto-adds active session)", () => {
    // Even if ws-1 was previously clicked/active as anchor, Ctrl+clicking ws-3 selects ONLY ws-3.
    const afterOpen = applyRowSelectionClick(EMPTY_SELECTION, "ws-1", ORDER).next;
    assert.equal(afterOpen.anchor, "ws-1");
    const { next, shouldOpen } = applyRowSelectionClick(afterOpen, "ws-3", ORDER, {
      ctrlOrMeta: true,
    });
    assert.equal(shouldOpen, false);
    assert.deepEqual([...next.selected], ["ws-3"]);
    assert.equal(next.anchor, "ws-3");
  });

  test("Ctrl/Cmd+click toggles items in and out without navigating", () => {
    let state = applyRowSelectionClick(EMPTY_SELECTION, "ws-1", ORDER, { ctrlOrMeta: true }).next;
    state = applyRowSelectionClick(state, "ws-3", ORDER, { ctrlOrMeta: true }).next;
    assert.deepEqual([...state.selected].sort(), ["ws-1", "ws-3"]);
    const toggledOff = applyRowSelectionClick(state, "ws-1", ORDER, { ctrlOrMeta: true });
    assert.equal(toggledOff.shouldOpen, false);
    assert.deepEqual([...toggledOff.next.selected], ["ws-3"]);
  });

  test("Shift+click selects visible range from anchor to target (both directions)", () => {
    const seeded = applyRowSelectionClick(EMPTY_SELECTION, "ws-2", ORDER).next;
    const forward = applyRowSelectionClick(seeded, "ws-4", ORDER, { shift: true });
    assert.equal(forward.shouldOpen, false);
    assert.deepEqual([...forward.next.selected], ["ws-2", "ag-2a", "ws-3", "ws-4"]);
    assert.equal(forward.next.anchor, "ws-2");

    // Shift+click upward replaces range from the same anchor
    const backward = applyRowSelectionClick(forward.next, "ws-1", ORDER, { shift: true });
    assert.deepEqual([...backward.next.selected], ["ws-1", "ws-2"]);
    assert.equal(backward.next.anchor, "ws-2");
  });

  test("Ctrl/Cmd+Shift+click unions new range with existing selection", () => {
    let state = applyRowSelectionClick(EMPTY_SELECTION, "ws-1", ORDER, { ctrlOrMeta: true }).next;
    // Set anchor to ws-3 while keeping ws-1 selected
    state = applyRowSelectionClick(state, "ws-3", ORDER, { ctrlOrMeta: true }).next;
    const extended = applyRowSelectionClick(state, "ws-4", ORDER, {
      ctrlOrMeta: true,
      shift: true,
    });
    assert.equal(extended.shouldOpen, false);
    assert.deepEqual([...extended.next.selected].sort(), ["ws-1", "ws-3", "ws-4"]);
  });

  test("explicit multi-select mode makes plain taps toggle without opening", () => {
    const entered = toggleRowSelection(EMPTY_SELECTION, "ws-2", true);
    assert.equal(entered.mode, true);
    assert.deepEqual([...entered.selected], ["ws-2"]);
    const tapped = applyRowSelectionClick(entered, "ws-4", ORDER);
    assert.equal(tapped.shouldOpen, false);
    assert.deepEqual([...tapped.next.selected].sort(), ["ws-2", "ws-4"]);
  });

  test("pruneSelection removes vanished keys and exits mode when empty", () => {
    const state = { selected: new Set(["ws-1", "ws-2"]), anchor: "ws-2", mode: true };
    const partial = pruneSelection(state, new Set(["ws-1", "ws-3"]));
    assert.deepEqual([...partial.selected], ["ws-1"]);
    assert.equal(partial.anchor, null);
    assert.equal(partial.mode, true);

    const empty = pruneSelection(partial, new Set(["ws-3"]));
    assert.equal(empty.selected.size, 0);
    assert.equal(empty.mode, false);
  });
});

describe("visible flattening and batch helpers", () => {
  test("flattenVisibleRowKeys respects collapsed projects and nodes", () => {
    const blocks: { projectKey: string; roots: TreeNode[] }[] = [
      {
        projectKey: "p1",
        roots: [
          {
            kind: "workspace",
            key: "ws-1",
            agentKey: "ag-1",
            children: [{ kind: "agent", key: "ag-1a", children: [] }],
          },
          { kind: "workspace", key: "ws-2", agentKey: null, children: [] },
        ],
      },
      {
        projectKey: "p2",
        roots: [{ kind: "workspace", key: "ws-3", agentKey: null, children: [] }],
      },
    ];
    const order = flattenVisibleRowKeys(
      blocks,
      (pk) => pk === "p1",
      (nk) => nk !== "ws-1",
      EMPTY_ACTIVE_PATH,
      false,
    );
    assert.deepEqual(order, ["ws-1", "ws-2"]);

    const expanded = flattenVisibleRowKeys(
      blocks,
      () => true,
      () => true,
      EMPTY_ACTIVE_PATH,
      false,
    );
    assert.deepEqual(expanded, ["ws-1", "ag-1a", "ws-2", "ws-3"]);
  });

  test("resolveBatchPinTarget pins all when mixed, unpins only when all are pinned", () => {
    assert.equal(resolveBatchPinTarget([{ pinned: false }, { pinned: false }]), true);
    assert.equal(resolveBatchPinTarget([{ pinned: true }, { pinned: false }]), true);
    assert.equal(resolveBatchPinTarget([{ pinned: true }, { pinned: true }]), false);
  });

  test("formatBatchReferences joins lines as label (id)", () => {
    assert.equal(
      formatBatchReferences([
        { label: "Fix auth", copyRefId: "ag_1" },
        { label: "Sidebar sync", copyRefId: "wks_2" },
      ]),
      "Fix auth (ag_1)\nSidebar sync (wks_2)",
    );
  });

  test("partitionArchiveCandidates separates running sessions and counts risks", () => {
    const result = partitionArchiveCandidates([
      { id: "1", canArchive: true, worktree: true, hasChanges: true },
      { id: "2", canArchive: false, worktree: true, hasChanges: true },
      { id: "3", canArchive: true, worktree: false, hasChanges: false },
    ]);
    assert.deepEqual(
      result.archivable.map((x) => x.id),
      ["1", "3"],
    );
    assert.deepEqual(
      result.runningSkipped.map((x) => x.id),
      ["2"],
    );
    assert.equal(result.worktreeCount, 1);
    assert.equal(result.withChangesCount, 1);
  });
});
