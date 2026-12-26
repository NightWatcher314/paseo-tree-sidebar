import assert from "node:assert/strict";
import { test } from "node:test";
import { leadingActivity } from "../shared/workspace-activity.ts";
import { capsuleCounts, capsuleSummaryForNode, computeDescendantSummaries, type LinkedActivity } from "../shared/session-status.ts";
import { placeConversationPins, withWorkspacePanels } from "../shared/workspace-tree.ts";
import type { ProjectTree } from "../shared/tree.ts";
import { createReact, findAll, loadClient, plain, typeName } from "./helpers/client-sandbox.ts";

const anchor = { x: 275, y: 196, width: 65, height: 20 };

function setup(compact = false, workspace?: { blocks: readonly ProjectTree[]; count: number; tabCount?: number; linked?: LinkedActivity; open?: boolean }) {
  const { react, mount } = createReact();
  let timer: { fn(): void; delay: number } | undefined;
  let folds = 0;
  let dismissed = 0;
  let stopped = 0;
  const globals = {
    HTMLElement: { prototype: { showPopover() {} } },
    setTimeout(fn: () => void, delay: number) { timer = { fn, delay }; return 1; },
    clearTimeout() { timer = undefined; },
  };
  const runtime = { ...react, useContext: () => () => { dismissed++; } };
  const popover = loadClient("client/tree/capsule-popover.tsx", [], {
    react: runtime, globals,
    modules: {
      "react-native": { Platform: { OS: "web" }, Pressable: "Pressable" },
      "@getpaseo/plugin/client/ui": { Modal: { Content: "Modal.Content" } },
      "./capsule-details": { CapsuleDetails: "CapsuleDetails" },
    },
  });
  const { RowCapsule, SessionCapsule } = loadClient("client/tree/row.tsx", [], {
    react: runtime,
    modules: {
      "../../shared/session-status": { capsuleCounts, capsuleSummaryForNode },
      "../../shared/workspace-activity": { leadingActivity },
      "./capsule-popover": popover,
      "../keyed-store": { useKeyed: (store: Map<string, unknown>, key: string) => store?.get(key) },
      "./fold-chevron": { FoldChevron: "FoldChevron" },
      "@getpaseo/plugin/client": { useTranslation: () => ({ t: (key: string, { n }: { n?: number } = {}) => `${key} ${n}` }) },
    },
  });
  const ctx = {
    p: { hover: "hover" }, g: { subFontSize: 11 }, compact, guard: (fn: () => void) => fn,
    agentBuckets: new Map([["main", "running"]]), linkedActivity: new Map([["ws", workspace?.linked]]),
    toggleNode(key: string, force: boolean) {
      assert.deepEqual([key, force], [workspace ? "ws" : "root", true]);
      folds++;
    },
  };
  const props = workspace ? {
    node: workspace.blocks[0]!.roots[0]!, ctx, open: workspace.open ?? false,
    summary: computeDescendantSummaries(workspace.blocks, new Map([["main", { bucket: "running", activeTurn: true }]])).get("ws"),
    running: { count: workspace.count, active: workspace.count, tabCount: workspace.tabCount, toggle() {} },
  } : { node: { key: "root", children: [{ key: "child" }] }, open: false, summary: { totalCount: 4 }, running: { count: 2 }, ctx };
  const ui = mount(() => SessionCapsule(RowCapsule(props).props), {});
  const button = () => findAll(ui.tree(), (el) => el.type === "Pressable")[0]!.props;
  if (button().ref) button().ref.current = { getBoundingClientRect: () => anchor };
  return {
    ui, props, button, event: { stopPropagation() { stopped++; } },
    card: () => findAll(ui.tree(), (el) => typeName(el) === "FloatingDetails")[0]?.props,
    timer: () => timer,
    tick() {
      assert.ok(timer);
      const callback = timer.fn;
      timer = undefined;
      callback();
    },
    counts: () => ({ folds, dismissed, stopped }),
  };
}

test("a panel or a separately pinned main chat keeps the fold button without a duplicate mark or empty details", () => {
  const base: ProjectTree[] = [{ projectKey: "p", roots: [{ kind: "workspace", key: "ws", agentKey: "main", children: [] }] }];
  const panels = withWorkspacePanels(base, new Set(["ws"]), new Map());
  const pinned = placeConversationPins(base, new Map([["main", 0]]), new Map([["main", "ws"]]));
  for (const blocks of [panels, pinned]) {
    const tabCount = blocks === panels ? 1 : 0;
    const h = setup(false, { blocks, tabCount, count: 0 });
    assert.equal(findAll(h.ui.tree(), el => el.type === "FoldChevron").length, 1);
    assert.equal(h.button().accessibilityLabel, "expandChildren 1");
    assert.equal(h.button().onPointerEnter, undefined);
    assert.equal(h.button().onLongPress, undefined);
    h.button().onPress(h.event);
    assert.equal(h.counts().folds, 1);

    const busy = setup(false, { blocks, tabCount, count: 2 });
    busy.button().onPointerEnter();
    busy.tick();
    assert.equal(busy.card()!.title, "capsuleDetailsTitle 2");
    assert.match(busy.button().accessibilityLabel, /itemActivityCount 2/);
    busy.button().onPress(busy.event);
    assert.equal(busy.counts().folds, 1);
  }
});

test("a compact workspace uses workspace details and styling when it contains a dispatch", () => {
  const blocks = (child?: string): ProjectTree[] => [{ projectKey: "p", roots: [{
    kind: "workspace", key: "ws", agentKey: "own",
    children: child ? [{ kind: "workspace", key: "child", agentKey: child, children: [] }] : [],
  }] }];
  const nested = setup(false, { blocks: blocks("main"), count: 0 });
  nested.button().onPointerEnter();
  nested.tick();
  assert.equal(nested.card()!.title, "workspaceActivityTitle 1");
  assert.match(nested.button().accessibilityLabel, /chatActivityCount 1/);
  assert.match(nested.button().accessibilityHint, /viewActivity/);
  const quiet = setup(false, { blocks: blocks("idle"), count: 0, open: true });
  assert.equal(quiet.button().style({}).backgroundColor, "transparent");

  const single = setup(false, { blocks: blocks(), count: 1 });
  single.button().onPointerEnter();
  single.tick();
  assert.equal(single.card()!.title, "capsuleDetailsTitle 1");
  assert.match(single.button().accessibilityLabel, /itemActivityCount 1/);
  assert.equal(single.button().accessibilityHint, undefined);
});

test("urgent dispatches alone keep workspace details available without counting the caller", () => {
  const blocks: ProjectTree[] = [{ projectKey: "p", roots: [{
    kind: "workspace", key: "ws", agentKey: null, primaryAgentKey: "main", linkedWorkspaces: ["other"],
    children: [{ kind: "agent", key: "main", children: [] }],
  }] }];
  const h = setup(false, { blocks, count: 0, linked: { runningCount: 1, failedCount: 1, needsCount: 0 } });
  h.button().onPointerEnter();
  h.tick();
  assert.equal(h.card()!.title, "workspaceActivityTitle 2");
  assert.match(h.button().accessibilityLabel, /chatActivityCount 1 · chatActivityCount 1/);
});

test("hover defers the live card, dismisses row details and allows crossing the gap without folding", () => {
  const h = setup();
  assert.equal(h.card(), undefined);
  h.button().onPointerEnter();
  assert.equal(h.counts().dismissed, 1);
  assert.equal(h.timer()?.delay, 350);
  h.button().onPointerLeave();
  assert.equal(h.timer(), undefined);
  h.button().onPointerEnter();
  h.tick();
  assert.equal(h.card()!.title, "capsuleDetailsTitle 6");
  assert.equal(h.card()!.source.node, h.props.node);
  assert.equal(h.card()!.source.running, h.props.running);
  h.button().onPointerLeave();
  assert.equal(h.timer()?.delay, 200);
  h.card()!.enter();
  assert.equal(h.timer(), undefined);
  h.card()!.leave();
  h.tick();
  assert.equal(h.card(), undefined);
  assert.equal(h.counts().folds, 0);
  h.button().onPointerEnter();
  h.button().onPress(h.event);
  assert.equal(h.timer(), undefined);
  assert.equal(h.counts().folds, 1);
  assert.equal(h.counts().stopped, 1);
});

test("compact long press opens just the sheet and leaves ordinary presses available for folding", () => {
  const h = setup(true);
  assert.equal(h.button().onPointerEnter, undefined);
  assert.equal(h.button().onPointerLeave, undefined);
  assert.equal(h.button().ref, undefined);
  const details = () => findAll(h.ui.tree(), (el) => el.type === "CapsuleDetails");
  assert.equal(details().length, 0);
  h.button().onLongPress(h.event);
  assert.equal(details().length, 1);
  assert.equal(h.counts().stopped, 1);
  assert.equal(h.counts().folds, 0);
  const sheet = findAll(h.ui.tree(), (el) => el.props.title === "capsuleDetailsTitle 6")[0]!;
  sheet.props.onOpenChange(false);
  assert.equal(details().length, 0);
  h.button().onPress(h.event);
  assert.equal(h.counts().folds, 1);
  assert.equal(h.counts().stopped, 2);
});

test("top layer stays inside the viewport, keeps its own scrolling and cleans up global listeners", () => {
  const listeners = new Map<string, (e: object) => void>();
  const effects: (() => void)[] = [];
  let closes = 0;
  let shown = false;
  const inside = {};
  const node = {
    style: {}, offsetHeight: 260,
    setAttribute(name: string, value: string) { assert.deepEqual([name, value], ["popover", "manual"]); },
    showPopover() { shown = true; }, hidePopover() { shown = false; },
    contains(target: unknown) { return target === inside; },
  };
  const { FloatingDetails, cardPosition } = loadClient("client/tree/capsule-popover.tsx", ["FloatingDetails", "cardPosition"], {
    react: {
      ...createReact().react,
      useRef: () => ({ current: node }),
      useLayoutEffect: (fn: () => () => void) => effects.push(fn()),
    },
    globals: {
      innerWidth: 900, innerHeight: 410,
      addEventListener: (name: string, fn: (e: object) => void) => listeners.set(name, fn),
      removeEventListener: (name: string) => listeners.delete(name),
    },
  });
  FloatingDetails({ anchor, source: { ctx: { p: {} } }, close: () => { closes++; } });
  assert.equal(shown, true);
  assert.deepEqual(node.style, { position: "fixed", inset: "auto", margin: "0", left: "348px", top: "142px", width: "304px" });
  assert.deepEqual(plain(cardPosition({ ...anchor, x: 730 }, 100, { innerWidth: 840, innerHeight: 600 })),
    { left: "418px", top: "188px", width: "304px" });
  listeners.get("scroll")!({ target: inside });
  listeners.get("keydown")!({ key: "Tab" });
  assert.equal(closes, 0);
  listeners.get("scroll")!({ target: {} });
  listeners.get("keydown")!({ key: "Escape" });
  assert.equal(closes, 2);
  effects[0]!();
  assert.equal(listeners.size, 0);
  assert.equal(shown, false);
});

test("the row card cannot open from a stale measurement after the capsule takes over", () => {
  const { react, mount } = createReact();
  let run!: () => void;
  let measured!: (...args: number[]) => void;
  const { useRowCard } = loadClient("client/tree/hover-card.tsx", [], {
    react, modules: { "react-native": { Platform: { OS: "web" } } },
    globals: { setTimeout(fn: () => void) { run = fn; return 1; } },
  });
  const ui = mount(() => useRowCard(true), {});
  ui.tree().ref.current = { measureInWindow(callback: typeof measured) { measured = callback; } };
  ui.tree().open();
  run();
  ui.tree().close();
  measured(0, 0, 50, 32);
  assert.equal(ui.tree().anchor, null);
});
