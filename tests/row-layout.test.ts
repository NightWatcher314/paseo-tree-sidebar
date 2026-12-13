import assert from "node:assert/strict";
import { test } from "node:test";
import * as sidebarSettings from "../shared/sidebar-settings.ts";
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

const p = { muted: "m", foreground: "f", accent: "a", success: "s", danger: "d", hover: "h", guide: "g", worktrees: ["w"] };

function render(settings: Partial<SidebarSettings>, row: Record<string, unknown>) {
  const full = { ...DEFAULT_SIDEBAR_SETTINGS, ...settings };
  const tree = PreviewRowView({ row: { key: "r", depth: 0, label: "Title", provider: "claude", status: "done", ...row }, settings: full, g: computeGeometry(full), p });
  return { tree, sub: findAll(tree, (el) => typeName(el) === "SubLine") };
}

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
  const node = { key: "parent" };
  const { tree } = render({}, { status: "waiting", capsule: { summary, running, open: true } });
  const sample = findAll(tree, (el) => el.type === rowPresentation.SessionCapsule)[0]!;
  const live = rowPresentation.RowCapsule({ node, summary, running, ctx, open: true });
  assert.equal(live.type, sample.type);
  const display = live.type(sample.props);
  const button = live.type(live.props);
  assert.equal(display.type, "View");
  assert.equal(button.type, "Pressable");
  assert.equal(textOf(display), "3/7");
  assert.equal(textOf(display), textOf(button));
  assert.equal(findAll(display, (el) => el.type === "StatusRing")[0]!.props.hollow, true);
  assert.equal(button.props.accessibilityState.expanded, true);
  let stops = 0;
  const event = { stopPropagation: () => { stops++; } };
  button.props.onPress(event);
  assert.deepEqual(toggles, ["parent"]);
  assert.equal(ownToggles, 0);
  const onlyWork = rowPresentation.RowCapsule({ node, running, ctx, open: true });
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
