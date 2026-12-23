import assert from "node:assert/strict";
import { test } from "node:test";
import * as sidebarSettings from "../shared/sidebar-settings.ts";
import { leadingActivity } from "../shared/workspace-activity.ts";
import { capsuleCounts, capsuleSummaryForNode } from "../shared/session-status.ts";
import { shortCount } from "../shared/sidebar-logic.ts";
import { computeGeometry, DEFAULT_SIDEBAR_SETTINGS, type SidebarSettings } from "../shared/sidebar-settings.ts";
import { findAll, loadClient, textOf, typeName } from "./helpers/client-sandbox.ts";
import { rowPresentation, sessionContent } from "./helpers/session-presentation.ts";

type Any = any; // eslint-disable-line @typescript-eslint/no-explicit-any

const { PreviewRowView } = loadClient<Any>("client/sidebar/live-preview.tsx", ["PreviewRowView"], {
  modules: {
    "../../shared/sidebar-settings": sidebarSettings,
    "../tree/session-content": sessionContent,
    "../tree/row": rowPresentation,
    "../look": { selectionColors: () => ({ backgroundColor: "bg", borderColor: "transparent", barColor: null }) },
    "../marks": { ProviderMark: "ProviderMark", StatusMark: "StatusMark" },
    "@getpaseo/plugin/client/ui": { Icon: "Icon" },
  },
});

/** Icon names as drawn; the fold arrow is one turning ChevronRight. */
const iconNames = (tree: unknown) => findAll(tree, (el) => el.type === "Icon" || el.type === "FoldChevron")
  .map((el) => el.type === "FoldChevron" ? (el.props.open ? "ChevronDown" : "ChevronRight") : el.props.name);

const p = { muted: "m", foreground: "f", accent: "a", success: "s", danger: "d", hover: "h", guide: "g", worktrees: ["w"] };

function render(settings: Partial<SidebarSettings>, row: Record<string, unknown>) {
  const full = { ...DEFAULT_SIDEBAR_SETTINGS, ...settings };
  const tree = PreviewRowView({ row: { key: "r", depth: 0, label: "Title", provider: "claude", status: "done", ...row }, settings: full, g: computeGeometry(full), p });
  return { tree, sub: findAll(tree, (el) => typeName(el) === "SubLine") };
}

test("single-line rows center mixed icon and text heights without shifting multi-line rows", () => {
  for (const fontScale of ["small", "standard", "large"] as const) {
    const g = computeGeometry({ ...DEFAULT_SIDEBAR_SETTINGS, fontScale });
    const multi = rowPresentation.rowFrameStyle(g, 1);
    assert.equal(multi.alignItems, "flex-start");
    assert.deepEqual({ ...rowPresentation.rowFrameStyle(g, 1, true) }, { ...multi, alignItems: "center" });
  }
});

test("row layout: minimal is the default and leaves details for the hover card", () => {
  assert.equal(DEFAULT_SIDEBAR_SETTINGS.rowLayout, "quiet");
  const { tree, sub } = render({}, { chip: "api", badge: true, diff: { additions: 3, deletions: 1 } });
  assert.equal(sub.length, 0);
  assert.equal(textOf(tree), "Title");
});

test("row layout: single keeps details on the title line, exact", () => {
  const { sub, tree } = render({ rowLayout: "single" }, { chip: "api", diff: { additions: 1234, deletions: 1 } });
  assert.equal(sub.length, 0);
  assert.match(textOf(tree), /Titleapi\+1234 -1/);
});

test("row layout: two lines draws a quiet second line only for rows with details", () => {
  assert.equal(render({ rowLayout: "two-line" }, {}).sub.length, 0);
  // A hidden badge leaves nothing to show below the title; an icon-only one stays beside it.
  assert.equal(render({ rowLayout: "two-line", worktreeBadgeMode: "hidden" }, { badge: true }).sub.length, 0);
  assert.equal(render({ rowLayout: "two-line", worktreeBadgeMode: "icon" }, { badge: true }).sub.length, 0);
  assert.equal(render({ rowLayout: "two-line", worktreeBadgeMode: "full" }, { badge: true }).sub.length, 1);

  const { sub } = render({ rowLayout: "two-line" }, { chip: "api", diff: { additions: 575358, deletions: 1 } });
  assert.equal(sub.length, 1);
  assert.equal(textOf(sub[0].props.left), "api");
  assert.equal(textOf(sub[0].props.right), "+575k -1");
});

test("row layout: running work and fold groups stay on one line in every layout", () => {
  for (const rowLayout of ["quiet", "two-line"] as const) {
    const { sub, tree } = render({ rowLayout }, { provider: undefined, icon: "SquareTerminal", chip: "x", diff: { additions: 1, deletions: 0 } });
    assert.equal(sub.length, 0);
    assert.match(textOf(tree), /Titlex\+1 -0/);
  }
});

test("shortCount cuts a count to four characters without rounding up", () => {
  assert.deepEqual(
    [0, 387, 999, 1000, 1250, 9999, 10_500, 575_358, 999_999, 1_000_000, 1_349_000, 27_000_000].map(shortCount),
    ["0", "387", "999", "1k", "1.2k", "9.9k", "10k", "575k", "999k", "1M", "1.3M", "27M"],
  );
});

test("preview and live fold controls share counts and marks, but only the live control handles presses", () => {
  const summary = { totalCount: 4, runningCount: 1 };
  const running = { count: 3, active: 2, open: false, toggle: () => { ownToggles++; } };
  let ownToggles = 0;
  const toggles: string[] = [];
  const ctx = {
    p, g: computeGeometry(DEFAULT_SIDEBAR_SETTINGS),
    guard: (fn: () => void) => fn,
    toggleNode: (key: string) => { toggles.push(key); },
  };
  const node = { key: "parent", children: [{ key: "child" }] };
  const { tree } = render({}, { status: "waiting", capsule: { summary, running, open: true } });
  const sample = findAll(tree, (el) => el.type === rowPresentation.SessionCapsule)[0]!;
  const live = rowPresentation.RowCapsule({ node, summary, running, ctx, open: true });
  assert.equal(live.type, sample.type);
  const display = live.type(sample.props);
  const button = live.type(live.props);
  assert.equal(display.type, "View");
  assert.equal(button.type, "Pressable");
  assert.equal(textOf(display), "3", "only active work is counted on the button");
  assert.equal(textOf(display), textOf(button));
  assert.equal(findAll(display, (el) => el.type === "StatusRing")[0]!.props.hollow, true);
  assert.equal(button.props.accessibilityState.expanded, true);
  let stops = 0;
  const event = { stopPropagation: () => { stops++; } };
  button.props.onPress(event);
  assert.deepEqual(toggles, ["parent"]);
  assert.equal(ownToggles, 0);
  const onlyWork = rowPresentation.RowCapsule({ node: { ...node, children: [] }, running, ctx, open: true });
  const ownButton = onlyWork.type(onlyWork.props);
  assert.equal(ownButton.props.accessibilityState.expanded, false);
  ownButton.props.onPress(event);
  assert.equal(ownToggles, 1);
  assert.equal(stops, 2);
});

test("preview preserves a pending request beside the hover actions and still shows the fold control", () => {
  const capsule = { summary: { totalCount: 2, needsCount: 1 }, open: false };
  const { tree } = render({}, { status: "needs_input", hovered: true, capsule });
  const marks = findAll(tree, (el) => ["HoverButtons", "StatusMark", "SessionCapsule"].includes(typeName(el)));
  assert.deepEqual(marks.map(typeName), ["HoverButtons", "StatusMark", "SessionCapsule"]);
  assert.equal(marks[1]!.props.bucket, "needs_input");
});

test("the time shares the title line and leaves the right edge for activity and folding", () => {
  for (const layout of ["quiet", "single", "two-line"]) {
    const g = computeGeometry({ densityPreset: "compact" });
    const render = (actions: unknown) => sessionContent.renderSessionContent({
      layout, g, p, title: "sample", time: "14:32", status: "needs_input", actions, capsule: "fold",
    });
    const resting = render(null);
    const hover = render("toolbar");
    assert.equal(textOf(resting), "sample14:32fold");
    assert.equal(textOf(hover), "sampletoolbarfold");
    assert.equal(resting.props.children[0].props.style.minHeight, hover.props.children[0].props.style.minHeight);
    assert.equal(findAll(hover, el => typeName(el) === "StatusMark").length, 1);
    const time = findAll(resting, el => el.type === "Text" && textOf(el) === "14:32")[0]!;
    assert.equal(time.props.numberOfLines, 1);
    assert.equal(time.props.style.lineHeight, g.titleLine);
  }
});

test("a hovering toolbar cannot move the worktree line, and inactive uses the density's title line", () => {
  const { FoldGroupRow } = loadClient("client/tree/project.tsx", [], {
    modules: {
      "./row": rowPresentation,
      "@getpaseo/plugin/client": { useTranslation: () => ({ t: (key: string) => key }) },
    },
  });
  for (const hostBaseFontSize of [11, 13, 14, 18]) {
    for (const densityPreset of ["compact", "standard", "relaxed"] as const) {
      const g = computeGeometry({ densityPreset, hostBaseFontSize });
      for (const layout of ["quiet", "single", "two-line"]) {
        const titleHeight = (actions: unknown) => {
          const view = sessionContent.renderSessionContent({ layout, g, p, actions, title: "title", status: "done", below: "metadata" });
          return view.props.children[0].props.style.minHeight;
        };
        assert.equal(titleHeight("toolbar"), Math.max(20, g.titleLine));
        assert.equal(titleHeight("toolbar"), titleHeight(null));
      }
      let clicks = 0;
      const inactive = FoldGroupRow({
        ctx: { g, p, settings: DEFAULT_SIDEBAR_SETTINGS, guard: (f: unknown) => f },
        label: "Inactive", open: false, onPress: () => assert.fail("button also toggled folder"), onArchiveAll: () => clicks++,
      });
      const hover = findAll(inactive.props.children(true), (el) => el.type === rowPresentation.HoverButton)[0]!;
      const button = rowPresentation.HoverButton(hover.props);
      assert.equal(button.props.style.height, g.titleLine);
      let stopped = false;
      button.props.onPress({ stopPropagation: () => { stopped = true; } });
      assert.equal(stopped, true);
      assert.equal(clicks, 1);
    }
  }
});

test("alerts sit beside progress, schedules get a calendar and idle workspaces keep only their arrow", () => {
  const source = { node: { kind: "workspace", key: "w", primaryAgentKey: "a" } };
  const render = (summary: object, scheduled = 0) => rowPresentation.SessionCapsule({
    source, open: false, summary: { totalCount: 9, ...summary }, scheduled, p, fontSize: 11, onPress() {},
  });
  const calendars = (tree: unknown) => findAll(tree, (el) => el.props.name === "CalendarDays");
  for (const [counts, bucket] of [
    [{ needsCount: 1 }, "needs_input"], [{ failedCount: 2 }, "failed"], [{ unreadCount: 1 }, "attention"],
  ] as const) {
    const row = render({ ...counts, runningCount: 2, waitingCount: 1 }, 1);
    assert.equal(findAll(row, (el) => el.type === "CountedMark")[0]?.props.mark.bucket, bucket);
    assert.equal(findAll(row, (el) => el.type === "StatusRing").length, 1);
    assert.equal(calendars(row).length, 0);
    assert.match(row.props.accessibilityLabel, /chatActivityCount · chatActivityCount · scheduledCount/);
    assert.match(textOf(row), /2/);
  }
  assert.equal(calendars(render({}, 1)).length, 1);
  assert.equal(calendars(render({ waitingCount: 1 }, 1)).length, 0);
  const idle = render({});
  assert.deepEqual(iconNames(idle), ["ChevronRight"]);
  assert.equal(findAll(idle, (el) => el.type === "StatusGlyph" || el.props.style?.width === 6).length, 0);
});

test("a scheduled workspace with a request and a failure uses one surface and keeps both counts", () => {
  const palette = { ...p, accentTint: "hovered", pressed: "pressed" };
  const button = rowPresentation.SessionCapsule({
    source: { node: { kind: "workspace", key: "w", primaryAgentKey: "a" } },
    open: false, scheduled: 1, summary: { totalCount: 48, needsCount: 1, failedCount: 1 },
    p: palette, fontSize: 11, onPress() {},
  });
  const { CountedMark } = loadClient("client/marks.tsx");
  const marks = findAll(button, el => el.type === "CountedMark");
  assert.deepEqual(marks.map(el => [el.props.mark.bucket, textOf(CountedMark(el.props))]), [
    ["needs_input", "1"], ["failed", "1"],
  ]);
  assert.deepEqual(iconNames(button), ["ChevronRight"]);
  assert.equal(button.props.accessibilityLabel, "expandChildren · chatActivityCount · chatActivityCount · scheduledCount");
  assert.equal(findAll(button, el => el.type === "Pressable").length, 1);
  assert.equal(findAll(button, el => el.props.style?.backgroundColor).length, 0);
  const base = button.props.style({});
  assert.equal(base.backgroundColor, p.hover);
  for (const pressed of [false, true]) {
    const style = button.props.style({ hovered: true, pressed });
    assert.deepEqual({ ...style }, { ...base, backgroundColor: pressed ? palette.pressed : palette.accentTint });
  }
});

test("progress coexists with both alerts and suppresses secondary states, including on chat rows", () => {
  const render = (summary: object) => rowPresentation.SessionCapsule({
    open: true, scheduled: 2, summary: { totalCount: 18, ...summary }, p, fontSize: 11, onPress() {},
  });
  const busy = render({ needsCount: 1, failedCount: 2, runningCount: 3, waitingCount: 4, unreadCount: 5 });
  assert.deepEqual(findAll(busy, el => el.type === "CountedMark").map(el => el.props.mark.bucket), ["needs_input", "failed"]);
  assert.equal(findAll(busy, el => el.type === "StatusRing").length, 1);
  assert.equal(findAll(busy, el => el.type === "StatusGlyph").length, 0);
  assert.deepEqual(iconNames(busy), ["ChevronDown"]);
  assert.equal(textOf(busy), "3");
  const waiting = render({ waitingCount: 1 });
  assert.equal(findAll(waiting, el => el.props.bucket === "waiting").length, 1);
  assert.equal(textOf(waiting), "");
  const unread = render({ unreadCount: 3 });
  assert.equal(findAll(unread, el => el.type === "CountedMark")[0]!.props.showCount, false);
  assert.equal(findAll(unread, el => el.props.name === "CalendarDays").length, 0);
  assert.equal(textOf(render({})), "", "scheduled and total counts stay in details");
});

test("workspace capsules expose one fold target, including idle, running, waiting and failed states", () => {
  for (const open of [true, false]) {
    for (const state of [{}, { runningCount: 1 }, { needsCount: 2 }, { failedCount: 1 }, { waitingCount: 2 }, { unreadCount: 2 }]) {
      let toggles = 0;
      const ctx = { p, g: computeGeometry(DEFAULT_SIDEBAR_SETTINGS), guard: (f: unknown) => f, toggleNode() { toggles++; } };
      const node = { kind: "workspace", key: "w", primaryAgentKey: "chat", children: [{ kind: "agent", key: "chat", children: [] }] };
      const element = rowPresentation.RowCapsule({ node, ctx, open, summary: { totalCount: 4, ...state } });
      const button = element.type(element.props);
      assert.equal(button.type, "Pressable");
      const action = open ? "collapseChildren" : "expandChildren";
      assert.equal(button.props.accessibilityLabel, Object.keys(state).length ? action + " · chatActivityCount" : action);
      assert.equal(button.props["aria-expanded"], open);
      assert.equal(button.props.accessibilityState.expanded, open);
      const clocks = findAll(button, (el) => el.type === "StatusGlyph" && el.props.bucket === "waiting");
      assert.equal(clocks.length, state.waitingCount ? 1 : 0);
      if (state.waitingCount) assert.match(textOf(button), /2/);
      if (state.unreadCount || state.needsCount) {
        const mark = findAll(button, (el) => el.type === "CountedMark")[0]!;
        assert.equal(mark.props.mark.bucket, state.needsCount ? "needs_input" : "attention");
        assert.equal(mark.props.mark.count, 2);
      }
      const arrows = iconNames(button).filter((name) => name.startsWith("Chevron"));
      assert.deepEqual(arrows, [open ? "ChevronDown" : "ChevronRight"]);
      let stops = 0;
      button.props.onPress({ stopPropagation: () => { stops++; } });
      assert.equal(stops, 1);
      assert.equal(toggles, 1);
    }
  }
});

test("only a duplicate main chat calendar disappears, keeping workspace details and controls", () => {
  let toggle = 0;
  let detailSource: Any;
  const { RowCapsule } = loadClient<Any>("client/tree/row.tsx", [], {
    modules: {
      "../keyed-store": { useKeyed: (map: Map<string, unknown>, key: string) => map.get(key) },
      "./capsule-popover": { useCapsulePopover: (source: Any) => { detailSource = source; } },
      "../../shared/session-status": { capsuleCounts, capsuleSummaryForNode },
      "../../shared/workspace-activity": { leadingActivity },
      "@getpaseo/plugin/client": { useTranslation: () => ({ t: (key: string) => key }) },
      "@getpaseo/plugin/client/ui": { Icon: "Icon" },
    },
  });
  const main = { agentKey: "main", itemId: "a" };
  const node = { kind: "workspace", key: "w", primaryAgentKey: main.agentKey, children: [{ kind: "agent", key: "main", children: [] }] };
  const render = (open: boolean, mainVisible: boolean, tasks = [main]) => {
    const ctx = { p, g: computeGeometry(DEFAULT_SIDEBAR_SETTINGS), guard: (fn: unknown) => fn,
      agentBuckets: new Map(), schedules: new Map([[node.key, tasks]]), linkedActivity: new Map(), toggleNode() { toggle++; } };
    const capsule = RowCapsule({ node, open, mainVisible, summary: { totalCount: 2 }, ctx });
    return capsule.type(capsule.props);
  };
  const icons = (button: unknown) => findAll(button, el => el.props.name === "CalendarDays").length;
  const button = render(true, true);
  assert.equal(icons(button), 0);
  assert.equal(button.props.style({}).backgroundColor, "transparent");
  assert.match(button.props.accessibilityLabel, /scheduledCount/);
  assert.deepEqual(detailSource.ctx.schedules.get("w"), [main]);
  button.props.onPress({ stopPropagation() {} });
  assert.equal(toggle, 1);
  assert.equal(icons(render(false, false)), 1);
  assert.equal(icons(render(true, false)), 1, "a hidden main chat cannot display the schedule");
  assert.equal(icons(render(true, true, [{ ...main, agentKey: "peer" }])), 1);
  assert.equal(icons(render(true, true, [main, { ...main, itemId: "b" }])), 1);
});
