import assert from "node:assert/strict";
import { test } from "node:test";
import type { ContextMenuItem, ContextMenuState } from "../client/sidebar/context-menu.tsx";
import { contextMenuPages } from "../client/sidebar/context-menu-pages.ts";
import { contextMenuText } from "../client/sidebar/context-menu-strings.ts";
import { createReact, findAll, loadClient, textOf, typeName, type El } from "./helpers/client-sandbox.ts";

const actions = (...ids: string[]): ContextMenuItem[] => ids.map((id) => ({
  id, label: id, onPress() {}, danger: ["archive", "archive-chat", "clean-up-worktree", "remove-project"].includes(id),
}));
const ids = (entries: (string | ContextMenuItem)[]) => entries.map((entry) => typeof entry === "string" ? entry : entry.id);

test("workspace primary actions stay direct and the two archive scopes remain separate", () => {
  const items = actions("focus-session", "resume-workspace", "select", "pin", "project-pin", "pin-chat", "pin-group",
    "mark-read", "rename", "ai-retitle", "move-up", "move-down", "toggle-children", "copy-path", "copy-ref", "archive",
    "archive-chat", "clean-up-worktree");
  const { main, more } = contextMenuPages(items)!;
  assert.deepEqual(ids(main), ["resume-workspace", "pin", "project-pin", "rename", "mark-read", "more", "archive"]);
  assert.deepEqual(ids(more), ["back", "focus-session", "select", "ai-retitle", "move-up", "move-down", "pin-group",
    "pin-chat", "copy-path", "copy-ref", "archive-chat", "clean-up-worktree"]);
  const moveUp = more.find((entry) => typeof entry !== "string" && entry.id === "move-up");
  assert.ok(moveUp && typeof moveUp !== "string" && moveUp.separatorBefore, "moves form their own section");
  for (const page of [main, more]) {
    const firstDanger = page.find((item) => typeof item !== "string" && item.danger);
    assert.ok(firstDanger && typeof firstDanger !== "string" && firstDanger.separatorBefore);
  }
  assert.equal(items.find((item) => item.id === "archive")!.separatorBefore, undefined);
});

test("chat and project menus keep optional actions and skip empty submenus", () => {
  const readWorkspace = contextMenuPages(actions("project-pin", "rename", "mark-unread", "copy-ref", "archive"))!;
  assert.deepEqual(ids(readWorkspace.main), ["project-pin", "rename", "mark-unread", "more", "archive"]);
  const chat = contextMenuPages(actions("pin", "main-chat", "select", "rename", "move-down", "move-up", "archive", "copy-ref",
    "future-action"))!;
  assert.deepEqual(ids(chat.main), ["main-chat", "pin", "rename", "more", "archive"]);
  assert.deepEqual(ids(chat.more), ["back", "select", "move-up", "move-down", "copy-ref", "future-action"]);
  const project = contextMenuPages(actions("new-session", "toggle-project", "mark-read", "copy-path", "move-up",
    "move-down", "hide", "remove-project", "toggle-project-pin"))!;
  assert.deepEqual(ids(project.main), ["new-session", "toggle-project", "toggle-project-pin", "mark-read", "more"]);
  assert.deepEqual(ids(project.more), ["back", "move-up", "move-down", "copy-path", "hide", "remove-project"]);
  assert.deepEqual(ids(contextMenuPages(actions("pin", "project-pin", "rename", "archive"))!.main),
    ["pin", "project-pin", "rename", "archive"]);
  assert.deepEqual(ids(contextMenuPages(actions("new-session", "toggle-project", "copy-path", "hide"))!.more),
    ["back", "copy-path", "hide"]);
});

test("other sidebar menus retain the flat layout", () => {
  for (const items of [
    actions("jump-parent", "mark-read", "copy-path", "copy-ref"),
    actions("open-terminal", "copy-title"), actions("batch-pin", "batch-archive"),
    actions("create", "rename", "delete"), actions("open-parent", "stop"), actions("archive"),
  ]) assert.equal(contextMenuPages(items), null);
});

for (const id of ["nest-workspace", "unnest-workspace"]) {
  test(id + " has a first-page group after read actions, with the same explanation on desktop and mobile", () => {
    const items = actions("project-pin", "rename", "mark-read", "select", "archive");
    const action: ContextMenuItem = {
      id, label: "Place", description: "Visible note", accessibilityHint: "Full chat and workspace names", onPress() {},
    };
    items.push(action);
    const { main, more } = contextMenuPages(items)!;
    assert.deepEqual(ids(main), ["project-pin", "rename", "mark-read", id, "more", "archive"]);
    assert.equal(ids(more).includes(id), false);
    assert.deepEqual(main[3], { ...action, separatorBefore: true });
    for (const compact of [false, true]) {
      const { ContextMenuHost, MenuItemRow } = loadClient("client/sidebar/context-menu.tsx", ["MenuItemRow"], {
        modules: {
          "react-native": { Platform: { OS: "web" }, View: "View", Text: "Text", Pressable: "Pressable" },
          "@getpaseo/plugin/client/ui": { Modal: { Content: "Content" } },
          "./context-menu-pages": { contextMenuPages },
        },
      });
      const menu = { x: 10, y: 10, title: "Fix", items };
      const tree = ContextMenuHost({ menu, compact, p: {} });
      const row = findAll(tree, el => el.props.item?.id === id)[0]!;
      assert.equal(findAll(tree, el => el.props.style?.height === 1).length, 3);
      const rendered = MenuItemRow(row.props);
      assert.match(textOf(rendered), /PlaceVisible note/);
      assert.equal(rendered.props.accessibilityHint, action.accessibilityHint);
      const disabled = MenuItemRow({ ...row.props, item: { ...action, disabled: true, disabledReason: "Busy" } });
      assert.match(textOf(disabled), /Busy/);
      assert.equal(disabled.props.accessibilityHint, "Busy");
    }
  });
}

test("More and Back have localized labels for every sidebar language", () => {
  const { resources } = contextMenuText;
  assert.deepEqual(Object.keys(resources).sort(), ["en", "ko", "zh", "zh-CN"]);
  for (const table of Object.values(resources)) {
    assert.ok(table.more && table.back);
    assert.notEqual(table.more, table.back);
  }
});

for (const compact of [false, true]) {
  test(`${compact ? "sheet" : "popover"} keeps focus on navigation, consumes one Escape per page and dispatches only actions`, () => {
    const { mount, react } = createReact();
    const calls: string[] = [];
    const keys = new Map<string, (e: object) => void>();
    const effects: Array<() => void> = [];
    const { ContextMenuHost } = loadClient("client/sidebar/context-menu.tsx", [], {
      react: { ...react, useEffect: (effect: () => void) => effects.push(effect) },
      modules: {
        "react-native": { Platform: { OS: "web" }, Modal: "RNModal", ScrollView: "ScrollView", View: "View", Pressable: "Pressable", Text: "Text" },
        "@getpaseo/plugin/client/ui": { Modal: { Content: "Content" }, Icon: "Icon" },
        "@getpaseo/plugin/client": { useTranslation: () => ({ t: (key: "more" | "back") => contextMenuText.resources.zh[key] }) },
        "./context-menu-strings": { contextMenuText },
        "./context-menu-pages": { contextMenuPages },
      },
      globals: {
        addEventListener: (key: string, fn: (e: object) => void) => keys.set(key, fn),
        innerWidth: 270, innerHeight: 310,
      },
    });
    const menu: ContextMenuState = {
      title: "Session A", x: 266, y: 300, details: "feat/branch",
      items: [
        ...actions("pin", "project-pin", "rename", "archive", "select"),
        { id: "archive-chat", label: "archive-chat", disabled: true, disabledReason: "Busy", danger: true,
          onPress: () => calls.push("disabled") },
        { id: "copy-ref", label: "copy-ref", onPress: () => calls.push("copied") },
      ],
    };
    const host = mount(ContextMenuHost, { menu, compact, onClose: () => calls.push("close"), p: {} });
    const rows = () => findAll(host.tree(), (el) => ["MenuItemRow", "MenuNavigationRow"].includes(typeName(el)));
    const focus: string[] = [];
    function button(id: string) {
      let row = rows().find(({ props }) => (props.direction ?? props.item.id) === id)!;
      if (row.props.direction) row = (row.type as Function)(row.props);
      return (row.type as Function)(row.props) as El;
    }
    function flush(id: "more" | "back") {
      const control = button(id);
      assert.equal(textOf(control), id === "more" ? "更多操作" : "返回");
      control.props.ref.current = { focus: () => focus.push(id) };
      for (const effect of effects.splice(0)) effect();
    }
    function escape(type: string) {
      let stopped = false;
      keys.get(type)!({ key: "Escape", preventDefault() {}, stopPropagation() { stopped = true; } });
      assert.equal(stopped, true);
    }
    flush("more");
    assert.equal(textOf(host.tree()).includes("feat/branch"), false);
    const bounds = () => findAll(host.tree(), (el) => el.props.style?.maxHeight)[0]?.props.style;
    const initialBounds = bounds();
    button("more").props.onPress();
    flush("back");
    assert.deepEqual(bounds(), initialBounds);
    assert.equal(textOf(host.tree()).includes("feat/branch"), compact);
    assert.match(textOf(button("archive-chat")), /Busy/);
    button("archive-chat").props.onPress();
    escape("keydown");
    flush("more");
    escape("keyup");
    assert.deepEqual(focus, ["back", "more"]);
    assert.deepEqual(calls, []);
    assert.equal(textOf(host.tree()).includes("feat/branch"), false);
    escape("keydown");
    assert.deepEqual(calls, ["close"]);
    button("more").props.onPress();
    button("back").props.onPress();
    button("more").props.onPress();
    button("copy-ref").props.onPress();
    assert.deepEqual(calls, ["close", "close", "copied"]);
  });
}
