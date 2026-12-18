import assert from "node:assert/strict";
import { test } from "node:test";
import { foldedHostIds, foldedHostStatus, hostFoldKey, projectSections } from "../client/sidebar-visibility.ts";
import { computeActivePath } from "../shared/sidebar-logic.ts";
import { flattenVisibleRowKeys } from "../shared/sidebar-selection.ts";
import { applySidebarAction, EMPTY_COLLAPSE_STATE, SidebarCollapseStateSchema } from "../shared/sidebar-state.ts";
import type { ProjectTree } from "../shared/tree.ts";

const none = new Set<string>();
const blocks: ProjectTree[] = ["a1", "a2", "b1"].map((projectKey) => ({
  projectKey, roots: [{ kind: "agent", key: "row-" + projectKey, children: [] }],
}));
const hostOf = (key: string) => key[0]!;
const before = { ...EMPTY_COLLAPSE_STATE, collapsedProjects: ["a2"], expandedNodes: ["idle:a1"], levelPins: ["row-b1"] };
const fold = { type: "toggle-group", key: hostFoldKey("a") } as const;

test("one host fold survives a reload, hides its active row from selection, and preserves project and row folds", () => {
  const saved = SidebarCollapseStateSchema.parse(applySidebarAction(before, fold));
  const { sections, displayBlocks } = projectSections(blocks, hostOf, foldedHostIds(saved.expandedNodes, none));
  assert.deepEqual(sections.map((s) => [s.host, s.collapsed]), [["a", true], ["b", false]]);
  const active = computeActivePath(blocks, null, "row-a1");
  assert.equal(active.activeNodeKey, "row-a1");
  assert.deepEqual(flattenVisibleRowKeys(displayBlocks, () => true, () => true, active, true), ["row-b1"]);
  assert.deepEqual(applySidebarAction(saved, fold), before);
});

test("unrelated row and group toggles keep the host layout stable", () => {
  const hosts = foldedHostIds([hostFoldKey("a"), "idle:x"], none);
  assert.equal(foldedHostIds(["pin:a", hostFoldKey("a")], hosts), hosts);
  assert.deepEqual(foldedHostIds([hostFoldKey("b")], hosts), new Set(["b"]));
  assert.deepEqual(foldedHostIds(["closed:a"], hosts), none);
});

test("all headers survive when every host is folded, and flat or temporarily open views show the full list", () => {
  const state = applySidebarAction(applySidebarAction(before, fold), { ...fold, key: hostFoldKey("b") });
  const folded = foldedHostIds(state.expandedNodes, none);
  const hidden = projectSections(blocks, hostOf, folded);
  assert.deepEqual(hidden.displayBlocks, []);
  assert.deepEqual(hidden.sections.map((s) => s.host), ["a", "b"]);
  const flat = projectSections(blocks, null, folded);
  assert.deepEqual(flat.sections.map((s) => s.host), [null]);
  assert.equal(flat.displayBlocks, blocks);
  assert.deepEqual(projectSections(blocks, hostOf, none).displayBlocks, blocks);
  assert.deepEqual(projectSections(blocks, hostOf, folded).displayBlocks, []);
});

test("before the first chat General belongs to its own host, even when it is the only project there", () => {
  const layout = projectSections(blocks.slice(2), hostOf, new Set(["a"]), "a");
  assert.deepEqual(layout.sections.map((s) => [s.host, s.projects.length, s.collapsed]), [["b", 1, false], ["a", 0, true]]);
  assert.equal(projectSections(blocks, hostOf, none, "a").sections.length, 2);
});

test("folded hosts keep both alerts and the leading progress mark across their own projects", () => {
  const running = { bucket: "running", count: 2 } as const;
  const failure = { bucket: "failed", count: 1 } as const;
  const input = { bucket: "needs_input", count: 1 } as const;
  const status = new Map([
    ["a1", [running]], ["a2", [failure]], ["b1", [input, { bucket: "waiting", count: 5 }]],
  ] as const);
  assert.deepEqual(foldedHostStatus(blocks.slice(0, 2), status), [failure, running]);
  assert.deepEqual(foldedHostStatus(blocks.slice(2), status), status.get("b1"));
  assert.deepEqual(foldedHostStatus(blocks, status), [input, failure, running]);
  assert.equal(foldedHostStatus(blocks, new Map()), undefined);
  const waiting = new Map([
    ["a1", [{ bucket: "waiting", count: 2 }]], ["a2", [{ bucket: "waiting", count: 4 }]],
  ] as const);
  assert.deepEqual(foldedHostStatus(blocks.slice(0, 2), waiting), [{ bucket: "waiting", count: 6 }]);
});
