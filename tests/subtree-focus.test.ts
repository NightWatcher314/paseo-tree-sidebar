import assert from "node:assert/strict";
import { test } from "node:test";
import { focusSubtree } from "../shared/subtree-focus.ts";
import * as state from "../shared/sidebar-state.ts";
import * as logic from "../shared/sidebar-logic.ts";
import * as closed from "../shared/closed-sessions.ts";
import type { TreeNode } from "../shared/tree.ts";
import { createReact, loadClient } from "./helpers/client-sandbox.ts";

function agent(key: string, ...children: TreeNode[]): TreeNode {
  return { kind: "agent", key, children };
}

test("focus preserves the original branch while excluding siblings and unrelated search hits", () => {
  const leaf = agent("leaf");
  const root = agent("chosen", leaf);
  const forest = [{ projectKey: "project", roots: [agent("parent", root, agent("other"))], idle: [] }];
  const focused = focusSubtree(forest, "chosen");
  assert.deepEqual(focused, [{ projectKey: "project", roots: [root] }]);
  assert.equal(focused[0]!.roots[0], root);
  assert.deepEqual(focusSubtree(focused, "other"), []);
  assert.equal(focusSubtree(focused, "leaf")[0]!.roots[0], leaf);
  assert.equal(forest[0]!.roots[0]!.children.length, 2);
});

test("nested focus isolates folds, restores search, caps and scroll, and leaves saved pins alone", () => {
  const { react, mount } = createReact();
  const effects: (() => void)[] = [];
  const { useSubtreeFocus, useFocusNavigation } = loadClient("client/sidebar/subtree-focus.tsx", [], {
    react: { ...react, useEffect(fn: () => void) { effects.push(fn); } },
    modules: {
      "../../shared/sidebar-state": state, "../../shared/sidebar-logic": logic,
      "../row-navigation": { defaultFrameScheduler: () => null },
    },
  });
  const saved = { state: { ...state.EMPTY_COLLAPSE_STATE, topPins: ["p"] } };
  const scroll = { current: { y: 412 } };
  const offsets: number[] = [];
  const options = {
    scroll, scrollRef: { current: { scrollTo: ({ y }: { y: number }) => offsets.push(y) } },
    limits: new Map([["proj:x", 15]]), filter: { ...logic.EMPTY_SIDEBAR_FILTER, query: "first" },
    restore(filter: typeof logic.EMPTY_SIDEBAR_FILTER, limits: Map<string, number>) {
      this.filter = filter;
      this.limits = limits;
    },
  };
  const ui = mount(() => {
    const focus = useSubtreeFocus(saved, true);
    const nav = useFocusNavigation(focus, [{ projectKey: "x", roots: [agent("p", agent("c"))] }], options);
    return { ...nav, ...focus };
  }, {});
  const flush = () => effects.splice(0).forEach((fn) => fn());
  flush();
  ui.tree().enter("p", "parent");
  flush();
  assert.equal(ui.tree().collapse.isNodeOpen("p", true), true);
  assert.equal(options.filter.query, "");
  ui.tree().collapse.toggleGroup("closed:p");
  flush();
  scroll.current.y = 73;
  ui.tree().enter("c", "child");
  flush();
  ui.tree().collapse.toggleGroup("closed:p");
  flush();
  ui.tree().back(1);
  flush();
  assert.equal(ui.tree().collapse.isGroupOpen("closed:p"), true);
  ui.tree().back(0);
  flush();
  assert.equal(ui.tree().collapse, saved);
  assert.deepEqual(saved.state.expandedNodes, []);
  assert.deepEqual(saved.state.topPins, ["p"]);
  assert.equal(options.filter.query, "first");
  assert.equal(options.limits.get("proj:x"), 15);
  assert.deepEqual(offsets, [0, 0, 73, 412]);
});

test("closed archive rechecks resumed, newly nested, and recently active branches without mounting rows", () => {
  const { react, mount } = createReact();
  const { useClosedArchive } = loadClient("client/sidebar/closed-archive.tsx", [], {
    react, modules: {
      "../../shared/closed-sessions": closed,
      "@getpaseo/plugin/client": { useTranslation: () => ({ t: (k: string) => k }) },
      "@getpaseo/plugin/client/ui": { useToast: () => ({ error: assert.fail }) },
    },
  });
  const groups = new Map<string, closed.ClosedPartition>([["root", {
    regular: [], closed: [agent("a"), agent("b"), agent("c"), agent("d")], lastActivityMs: [1, 2, 3, 4],
  }]]);
  const ui = mount(() => useClosedArchive(groups), {});
  ui.tree().archiveClosedRows(["a", "b", "c", "d"], "root", 10);
  const request = ui.tree().request;
  assert.equal(request.eligible("a"), true);
  groups.set("root", { ...groups.get("root")!, viewedChildKey: "a" });
  assert.equal(request.eligible("a"), false, "a session opened after confirmation must be skipped");
  groups.set("root", { ...groups.get("root")!, viewedChildKey: undefined, lastActivityMs: [null, 2, 3, 4] });
  assert.equal(request.eligible("a"), false, "a loaded history branch stays protected after focus moves");
  groups.set("root", { regular: [], closed: [agent("b", agent("new")), agent("c"), agent("d"), agent("e")], lastActivityMs: [2, 11, 4, 5] });
  for (const key of ["a", "b", "c", "e"]) assert.equal(request.eligible(key), false);
  assert.equal(request.eligible("d"), true);
  ui.tree().cancel();
  assert.equal(ui.tree().request, null);
});

test("search folds apply only to the current results while pin actions remain persistent", () => {
  const { react, mount } = createReact();
  const { useSearchCollapse } = loadClient("client/sidebar/use-sidebar-prefs.ts", [], {
    react, modules: { "../../shared/sidebar-state": state, "../tree/reveal": { markToggle() {} } },
  });
  const pins: string[] = [];
  const base = {
    state: { ...state.EMPTY_COLLAPSE_STATE, collapsedProjects: ["p"], collapsedNodes: ["w"] },
    setPins(keys: string[]) { pins.push(...keys); },
  };
  const query = { ...logic.EMPTY_SIDEBAR_FILTER, query: "layout" };
  const ui = mount<typeof query | null>((filter) => useSearchCollapse(base, filter), query);
  assert.equal(ui.tree().isProjectOpen("p"), true);
  assert.equal(ui.tree().isNodeOpen("w", true), true);
  ui.tree().toggleNode("w", true);
  ui.tree().toggleProject("p");
  assert.equal(ui.tree().isProjectOpen("p"), false);
  assert.equal(ui.tree().isNodeOpen("w", true), false);
  ui.tree().setPins(["c"], true);
  assert.deepEqual(pins, ["c"]);
  ui.update({ ...query, query: "changed" });
  assert.equal(ui.tree().isProjectOpen("p"), true);
  assert.equal(ui.tree().isNodeOpen("w", true), true);
  ui.update(null);
  assert.equal(ui.tree(), base);
  assert.deepEqual(base.state.collapsedProjects, ["p"]);
  assert.deepEqual(base.state.collapsedNodes, ["w"]);
});
