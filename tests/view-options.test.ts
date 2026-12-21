import assert from "node:assert/strict";
import { test } from "node:test";
import { extText } from "../client/sidebar/ext-strings.ts";
import { PluginTranslationRuntime } from "@getpaseo/plugin/client/host";
import * as look from "../client/look.ts";
import { viewOptionsText } from "../client/sidebar/view-options-strings.ts";
import type { ViewOptionsProps } from "../client/sidebar/view-options.tsx";
import * as settings from "../shared/sidebar-settings.ts";
import { findAll, loadClient, plain, textOf, type El } from "./helpers/client-sandbox.ts";

const palette = look.palette({
  surface0: "#fff", surface1: "#f5f5f5", surface2: "#ededed", border: "#ddd", foreground: "#222",
  foregroundMuted: "#666", accent: "#187248", accentForeground: "#fff", statusSuccess: "#229451",
  statusWarning: "#b4751a", statusDanger: "#d83e41",
});

function panel(
  overrides: Partial<ViewOptionsProps> = {},
  values: Partial<settings.SidebarSettings> = {},
  locale = "zh-CN",
  size = { width: 390, height: 844 },
) {
  const runtime = new PluginTranslationRuntime({ getLocale: () => locale, subscribe: () => () => {} });
  const { ViewOptions } = loadClient<typeof import("../client/sidebar/view-options.tsx")>("client/sidebar/view-options.tsx", [], {
    modules: {
      "react-native": { Platform: { OS: "web" }, Pressable: "Pressable", Text: "Text", View: "View", useWindowDimensions: () => size },
      "@getpaseo/plugin/client": { useTranslation: (table: typeof viewOptionsText) => ({ t: runtime.t.bind(runtime, table) }) },
      "@getpaseo/plugin/client/ui": { Icon: "Icon" },
      "./view-options-strings": { viewOptionsText },
      "./ext-strings": { extText },
      "../../shared/sidebar-settings": settings,
      "../look": look,
    },
  });
  const events: unknown[] = [];
  const tree = ViewOptions({
    p: palette, compact: true, settings: { ...settings.DEFAULT_SIDEBAR_SETTINGS, ...values },
    page: "view", focusedSubtree: false, multiHost: true, filtering: false, hasProjects: true, allProjectsCollapsed: false,
    onPatch: (patch, options) => events.push(plain({ patch, options })),
    onPage: (page) => events.push(page), onOrder: (kind) => events.push(kind),
    onToggleAllProjects: () => events.push("fold"), onOpenSettings: () => events.push("settings"), ...overrides,
  });
  const children = findAll(tree, (el) => typeof el.type === "function").map((el) =>
    (el.type as (props: El["props"]) => El)(el.props));
  const text = textOf([tree, children]);
  runtime.dispose();
  const find = (id: string) => findAll(tree, (el) => el.props.testID === id)[0];
  const press = (id: string) => find(id).props.onPress();
  const radios = findAll(tree, (el) => el.props.accessibilityRole === "radio");
  return { events, find, press, text, radios, tree };
}

test("sort controls use the same order and change only one level, without navigating away", () => {
  const { radios, press, events } = panel();
  const rowChoices = ["最近输入", "最近活动", "手动"];
  const projectChoices = ["最近输入", "最近活动", "近期热度", "手动"];
  assert.deepEqual(radios.map(textOf), [...rowChoices, ...projectChoices]);
  assert.deepEqual(radios.map((el) => el.props.accessibilityState.checked), [true, false, false, false, false, false, true]);
  press("sidebar-sort-row-last_prompt");
  press("sidebar-sort-row-last_activity");
  press("sidebar-sort-project-last_prompt");
  press("sidebar-sort-project-frecency");
  press("sidebar-sort-reorder-rows");
  press("sidebar-sort-reorder-projects");
  assert.deepEqual(events, [
    { patch: { sortMode: "last_activity" } },
    { patch: { projectSortMode: "last_prompt" } },
    { patch: { projectSortMode: "frecency" } },
    "row",
    "project",
  ]);
});

test("web inputs expose checked state and arrows change the active sort level", () => {
  const { tree, find, events } = panel({}, { showSessionTime: true });
  const group = findAll(tree, el => el.props.accessibilityRole === "radiogroup")[0];
  const aria = (key: string) => {
    const values = new Map<string, string>();
    find(key).props.ref({ setAttribute: (name: string, value: string) => values.set(name, value) });
    return values.get("aria-checked");
  };
  assert.equal(aria("sidebar-sort-row-last_activity"), "false");
  assert.equal(aria("sidebar-view-time"), "true");
  const selected: number[] = [];
  const buttons = ["last_prompt", "last_activity", "manual"].map((mode, i) => ({
    click: find("sidebar-sort-row-" + mode).props.onPress, focus: () => selected.push(i),
  }));
  group.props.onKeyDown({ key: "ArrowLeft", target: buttons[0],
    currentTarget: { querySelectorAll: () => buttons }, preventDefault() {}, stopPropagation() {} });
  assert.deepEqual(selected, [2]);
  assert.deepEqual(events, [{ patch: { sortMode: "manual" } }]);
});

test("the view shows current summaries, scopes folding to results and leaves the order alone", () => {
  const { events, find, press } = panel({ filtering: true }, { olderSessions: "all", olderAfterDays: 14 });
  assert.match(textOf(find("sidebar-view-idle")), /所有项目 · 14 天/);
  assert.match(textOf(find("sidebar-view-pins")), /仅顶部/);
  assert.equal(textOf(find("sidebar-sort-toggle-all-projects")), "折叠筛选结果");
  for (const id of ["group", "time", "pins", "idle", "settings"]) press("sidebar-view-" + id);
  press("sidebar-sort-toggle-all-projects");
  assert.deepEqual(events, [{ patch: { showHostHeaders: true } }, { patch: { showSessionTime: true } }, "pins", "idle", "settings", "fold"]);
  assert.match(panel({ allProjectsCollapsed: true }).text, /展开全部项目/);
  assert.match(panel({ allProjectsCollapsed: true, filtering: true }).text, /展开筛选结果/);
  assert.equal(panel({ hasProjects: false }).find("sidebar-sort-toggle-all-projects").props.disabled, true);
});

test("focused views omit project actions and single-host views omit grouping", () => {
  const { find, radios } = panel({ focusedSubtree: true });
  assert.equal(radios.length, 3);
  assert.ok(find("sidebar-view-time"));
  assert.equal(find("sidebar-sort-reorder-rows"), undefined, "a focused branch cannot reorder other projects");
  for (const id of ["view-group", "view-pins", "view-idle", "sort-toggle-all-projects", "sort-reorder-projects"]) {
    assert.equal(find("sidebar-" + id), undefined);
  }
  const single = panel({ multiHost: false, onOpenSettings: undefined });
  assert.equal(single.find("sidebar-view-group"), undefined);
  assert.equal(single.find("sidebar-view-settings"), undefined);
});

test("embedded settings omit project actions and ordering without hiding the sort controls", () => {
  const { find, radios } = panel({ onOrder: undefined, onOpenSettings: undefined, onToggleAllProjects: undefined });
  assert.equal(radios.length, 7);
  for (const action of ["sort-reorder-rows", "sort-reorder-projects", "sort-toggle-all-projects", "view-settings"]) {
    assert.equal(find("sidebar-" + action), undefined);
  }
});

test("quick settings preserve toggle order and debounce both row presets and steps", () => {
  const { tree, radios, press, events } = panel({ page: "settings" }, { maxVisibleSessions: 5 }, "en");
  const switches = findAll(tree, el => el.props.accessibilityRole === "switch");
  assert.deepEqual(switches.map(el => el.props.testID),
    ["search", "general", "keep", "fold", "icons"].map(id => "sidebar-extra-" + id));
  for (const button of switches) button.props.onPress();
  const fields = ["showSearchBar", "showGeneral", "keepActiveVisibleWhenCollapsed", "defaultCollapseSubagents", "showProjectIcons"] as const;
  assert.deepEqual(events, fields.map(key => ({ patch: { [key]: !settings.DEFAULT_SIDEBAR_SETTINGS[key] } })));
  assert.deepEqual(radios.map(textOf), ["Off", "3", "5", "8", "10"]);
  press("sidebar-limit-0");
  press("sidebar-limit-increase");
  assert.deepEqual(events.slice(-2), [0, 6].map(maxVisibleSessions => ({ patch: { maxVisibleSessions }, options: { debounceMs: 250 } })));
});

test("switching pin placement writes both settings in a single patch and supports legacy hidden pins", () => {
  const { press, events, find, text } = panel({ page: "pins", filtering: true }, { showPinnedSection: false, pinnedLeaveProject: true });
  assert.equal(find("sidebar-pins-local").props.accessibilityState.checked, true);
  assert.match(text, /筛选结果中每个工作区只出现一次/);
  press("sidebar-pins-local");
  press("sidebar-pins-top");
  press("sidebar-pins-both");
  assert.deepEqual(events, [
    { patch: { showPinnedSection: true, pinnedLeaveProject: true } },
    { patch: { showPinnedSection: true, pinnedLeaveProject: false } },
  ]);
  const top = panel({ page: "pins" });
  top.press("sidebar-pins-local");
  assert.deepEqual(top.events, [{ patch: { showPinnedSection: false, pinnedLeaveProject: false } }]);
});

test("hidden General makes a General-only scope inactive and switching scope preserves the saved threshold", () => {
  const affected = { count: 1, items: [{ title: "hidden preview" }] };
  const hidden = { showGeneral: false, olderSessions: "general" } as const;
  const { radios, text, find, press, events } = panel({ page: "idle", affected }, hidden);
  assert.deepEqual(radios.map(textOf), ["所有项目", "不归组"]);
  assert.equal(find("sidebar-idle-off").props.accessibilityState.checked, true);
  assert.doesNotMatch(text, /hidden preview|无活动天数/);
  assert.match(panel({}, hidden).text, /不归组/);
  press("sidebar-idle-all");
  assert.deepEqual(events, [{ patch: { olderSessions: "all" } }]);
  const all = panel({ page: "idle" }, { olderSessions: "all" });
  all.press("sidebar-idle-general");
  all.press("sidebar-idle-off");
  assert.deepEqual(all.events, [{ patch: { olderSessions: "general" } }, { patch: { olderSessions: "off" } }]);
});

test("inactivity steppers and presets save through the same debounce and respect the limits", () => {
  for (const [days, blocked, allowed, next] of [[1, "decrease", "increase", 2], [60, "increase", "decrease", 59]] as const) {
    const { radios, find, press, events } = panel({ page: "idle" }, { olderAfterDays: days });
    assert.deepEqual(radios.slice(3).map(textOf), ["1 天", "3 天", "7 天", "14 天"]);
    assert.equal(find("sidebar-idle-" + blocked).props.disabled, true);
    press("sidebar-idle-" + blocked);
    press("sidebar-idle-" + allowed);
    press("sidebar-days-14");
    assert.deepEqual(events, [next, 14].map((olderAfterDays) => ({ patch: { olderAfterDays }, options: { debounceMs: 250 } })));
  }
});

test("previews show at most three supplied workspaces and count the rest, including unsupplied items", () => {
  const items = [1, 2, 3, 4].map((n) => ({ title: "item" + n, detail: "project" + n }));
  for (const page of ["pins", "idle"] as const) {
    const { text } = panel({ page, filtering: true, affected: { count: 10, items } });
    assert.match(text, /10 个工作区item1project1item2project2item3project3另有 7 个/);
    assert.doesNotMatch(text, /item4/);
    if (page === "idle") assert.match(text, /筛选时会包含不活跃/);
  }
  assert.match(panel({ page: "idle", affected: { count: 0, items: [] } }).text, /符合条件 · 0 个工作区/);
});

test("compact controls fit short screens without desktop hover handling and use localized labels", () => {
  const small = panel({}, {}, "en", { width: 320, height: 568 });
  assert.equal(small.find("sidebar-view-time").props.style({ pressed: false }).minHeight, 40);
  assert.equal(small.radios[0].props.style({ pressed: false }).minHeight, 32);
  assert.equal(findAll(small.tree, (el) => el.props.onHoverIn || el.props.onHoverOut || el.props.title).length, 0);
  assert.match(small.text, /General only · 7 days/);
  assert.match(panel({ compact: false }, {}, "ko").text, /최근 입력최근 활동수동/);
  for (const table of Object.values(viewOptionsText.resources)) {
    assert.deepEqual(Object.keys(table).sort(), Object.keys(viewOptionsText.resources.en).sort());
  }
});
