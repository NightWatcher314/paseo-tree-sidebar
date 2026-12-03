import assert from "node:assert/strict";
import { test } from "node:test";
import type { ContextMenuItem } from "../client/sidebar/context-menu.tsx";
import { createReact, findAll, loadClient, plain } from "./helpers/client-sandbox.ts";

const { react } = createReact();
const { ProjectRow } = loadClient("client/tree/project.tsx", ["ProjectRow"], {
  react: { ...react, useContext: () => null },
  modules: {
    "@getpaseo/plugin/client": {
      useProject: () => ({ displayName: "Project", rootPath: "/project" }),
      useTranslation: () => ({ t: (key: string) => key }),
    },
    "../hide-project": {
      useHideProject: () => ({ begin() {} }),
      useDeleteProject: () => ({ available: false, begin() {} }),
    },
  },
});

function projectMenu(grouped: boolean, compact: boolean, toggle: (() => void) | null) {
  let items: readonly ContextMenuItem[] = [];
  const tree = ProjectRow({
    reference: { key: "project", hostId: "test" },
    open: true,
    ctx: {
      hostLabel: () => null,
      isChatProject: () => false,
      projectIndex: new Map(),
      p: {},
      g: { rowMinHeight: 32 },
      settings: { groupByWorkspace: grouped },
      toggleWorkspaceGrouping: toggle,
      compact,
      view: { active: {} },
      unreadInProject: () => [],
      guard: (fn: () => void) => fn,
      openContextMenu: (_name: string, _x: number, _y: number, menu: readonly ContextMenuItem[]) => { items = menu; },
    },
  });
  if (compact) findAll(tree, (el) => typeof el.props.onLongPress === "function")[0].props.onLongPress();
  else findAll(tree, (el) => typeof el.props.onContextMenu === "function")[0].props.onContextMenu(10, 20);
  const item = items.find((entry) => entry.id === "group-by-workspace");
  assert.ok(item);
  return item;
}

test("the existing project menu shows grouping in desktop and compact layouts", () => {
  let toggles = 0;
  for (const compact of [false, true]) {
    for (const grouped of [false, true]) {
      const item = projectMenu(grouped, compact, () => { toggles++; });
      assert.equal(item.label, "groupByWorkspace");
      assert.equal(item.checked, grouped);
      assert.equal(item.disabled, false);
      item.onPress();
    }
  }
  assert.equal(toggles, 4);
  assert.equal(projectMenu(true, false, null).disabled, true);
});

test("the context menu exposes the checked state as a checkbox", () => {
  const { MenuItemRow } = loadClient("client/sidebar/context-menu.tsx", ["MenuItemRow"]);
  for (const checked of [true, false, undefined]) {
    const row = MenuItemRow({ item: { label: "Item", checked }, p: {} });
    assert.equal(row.props.accessibilityRole, checked === undefined ? "button" : "checkbox");
    assert.deepEqual(plain(row.props.accessibilityState), checked === undefined ? { disabled: false } : { disabled: false, checked });
  }
});
