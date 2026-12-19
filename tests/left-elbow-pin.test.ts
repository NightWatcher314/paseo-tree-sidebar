import "./helpers/isolated-home.ts";
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { computeGeometry, DEFAULT_SIDEBAR_SETTINGS, effectiveOlderScope, HOVER_ACTIONS, PINNED_GUTTER, pinnedGeometry } from "../shared/sidebar-settings.ts";
import { createReact, findAll, loadClient, typeName } from "./helpers/client-sandbox.ts";
import { entryTrails } from "../shared/running-items.ts";
import { rowPresentation, sessionContent } from "./helpers/session-presentation.ts";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;

const PALETTE = {
  background: "#f6f6f5",
  foreground: "#1f2328",
  muted: "#6e7781",
  idle: "#6e7781",
  guide: "#dfe1e4",
  hover: "#eceeed",
  pressed: "#dcdfe2",
  selected: "#dcdfe2",
  accent: "#299f51",
  accentForeground: "#ffffff",
  accentTint: "rgba(41,159,81,0.12)",
  accentTintStrong: "rgba(41,159,81,0.18)",
  accentBorder: "rgba(41,159,81,0.36)",
  warningTint: "rgba(179,120,36,0.14)",
  dangerTint: "rgba(241,46,47,0.14)",
  running: "#268ae0",
  warning: "#b37824",
  danger: "#f12e2f",
  success: "#299f51",
  worktrees: ["#3b6fd4"],
};

function makeRowModule(trail: { continues: boolean[]; last: boolean } = { continues: [], last: false }) {
  const { react, mount } = createReact();
  const TrailContext = { __ctx: "trail" };
  const DragTargetContext = { __ctx: "drag" };
  const pendingEffects: Array<() => void> = [];
  const effectDeps = new Map<number, readonly unknown[] | undefined>();
  let effectSlot = 0;
  const reactWithContext = {
    ...react,
    useContext: (ctx: unknown) => (ctx === TrailContext ? trail : null),
    useEffect: (effect: () => void, deps?: readonly unknown[]) => {
      const slot = effectSlot++;
      const prev = effectDeps.get(slot);
      const changed = !deps || !prev || deps.length !== prev.length || deps.some((v, i) => !Object.is(v, prev[i]));
      if (changed) {
        effectDeps.set(slot, deps);
        pendingEffects.push(effect);
      }
    },
  };
  const mountWithEffects: typeof mount = (component, props) => {
    effectDeps.clear();
    const wrapped = (p: typeof props) => {
      effectSlot = 0;
      return component(p);
    };
    return mount(wrapped, props);
  };
  const flushEffects = () => {
    while (pendingEffects.length > 0) {
      pendingEffects.shift()!();
    }
  };
  const mod = loadClient<Any>("client/tree/row.tsx", [], {
    react: reactWithContext,
    modules: {
      "@getpaseo/plugin/client": {
        useProject: () => null,
        useTranslation: () => ({ t: (k: string) => k }),
      },
      "@getpaseo/plugin/client/ui": { Icon: "Icon" },
      "../../shared/sidebar-settings": { HOVER_ACTIONS },
      "../look": {
        selectionColors: () => ({ barColor: PALETTE.accent, borderColor: "transparent", backgroundColor: PALETTE.accentTint }),
      },
      "../keyed-store": { useKeyed: () => undefined },
      "../sidebar/context-menu": { ContextMenuArea: "ContextMenuArea" },
      "../sidebar/ext-strings": { extText: {} },
      "./reveal": { useReveal: () => null },
      "./hover-card": { RowCard: "RowCard", useRowCard: () => ({ ref: null, anchor: null, open() {}, close() {} }) },
      "./context": {
        TrailContext,
        DragTargetContext,
        dragItemKey: () => "",
      },
    },
  });
  return { mod, mount: mountWithEffects, flushEffects };
}

function makeCtx(overrides: Record<string, unknown> = {}) {
  const settings = { ...DEFAULT_SIDEBAR_SETTINGS };
  return {
    p: PALETTE,
    g: computeGeometry(settings),
    settings,
    compact: false,
    selectionActive: false,
    pinnedScope: false,
    filtering: false,
    guard: <T extends (...args: Any[]) => Any>(fn: T) => fn,
    register() {},
    pressed() {},
    ...overrides,
  };
}

describe("left elbow pin slot", () => {
  test("Connectors breaks vertical guide around the elbow pin box and omits horizontal tick when pinOccupied", () => {
    const { mod } = makeRowModule({ continues: [true], last: false });
    const ctx = makeCtx();
    const normal = mod.Connectors({ ctx, pinOccupied: false });
    const normalViews = findAll(normal, (el) => el.type === "View");
    // 1 ancestor line + 1 own vertical line + 1 horizontal elbow tick
    assert.equal(normalViews.length, 3);
    assert.ok(normalViews.some((v) => v.props.style.height === 1), "unoccupied elbow draws horizontal tick");

    const occupied = mod.Connectors({ ctx, pinOccupied: true });
    const occupiedViews = findAll(occupied, (el) => el.type === "View");
    // 1 ancestor line + upper vertical segment + lower vertical segment (no horizontal tick)
    assert.equal(occupiedViews.length, 3);
    assert.ok(!occupiedViews.some((v) => v.props.style.height === 1), "occupied elbow omits horizontal tick");
    const ownX = ctx.g.connectorX(1) - 0.5;
    const ownSegments = occupiedViews.filter((v) => v.props.style.left === ownX);
    assert.equal(ownSegments.length, 2);
    const pinTop = Math.round(ctx.g.elbowY - mod.ELBOW_PIN_HALF);
    assert.equal(ownSegments[0]!.props.style.top, -2);
    assert.equal(ownSegments[0]!.props.style.height, pinTop + 2);
    assert.equal(ownSegments[1]!.props.style.top, pinTop + mod.ELBOW_PIN_HEIGHT);
    assert.equal(ownSegments[1]!.props.style.bottom, -2);

    // Last sibling stops at pinTop with no lower segment.
    const { mod: lastMod } = makeRowModule({ continues: [true], last: true });
    const lastOccupied = lastMod.Connectors({ ctx, pinOccupied: true });
    const lastOwnSegments = findAll(lastOccupied, (el) => el.type === "View" && el.props.style.left === ownX);
    assert.equal(lastOwnSegments.length, 1);
    assert.equal(lastOwnSegments[0]!.props.style.height, pinTop + 2);
  });

  test("Row renders interactive ElbowPin for pinned rows and on desktop hover, static-only on compact/selection", () => {
    const { mod, mount, flushEffects } = makeRowModule();
    let presses = 0;
    const pinnedRowPin = {
      global: true,
      level: false,
      showOnHover: true,
      label: "unpin",
      onPress: () => {
        presses += 1;
      },
    };

    // Desktop pinned row: ElbowPin is shown at rest and Connectors gets pinOccupied=true.
    const desktopCtx = makeCtx();
    const mountedPinned = mount(mod.Row, {
      depth: 0,
      active: false,
      pin: pinnedRowPin,
      label: "row",
      onPress() {},
      ctx: desktopCtx,
      children: () => null,
    });
    const connectorsEl = findAll(mountedPinned.tree(), (el) => el.type === mod.Connectors)[0]!;
    assert.equal(connectorsEl.props.pinOccupied, true);
    const elbowEl = findAll(mountedPinned.tree(), (el) => el.type === mod.ElbowPin)[0]!;
    assert.equal(elbowEl.props.interactive, true);
    assert.equal(elbowEl.props.rowHovered, false);

    // Render ElbowPin with rowHovered=true to verify solid SVG at rest, pointerEvents="none" on icon wrapper,
    // PinOff on native hover, and convergence/reset when the parent row loses hover.
    const mountedBtn = mount(mod.ElbowPin, { ...elbowEl.props, rowHovered: true });
    flushEffects();
    const btnAtRest = findAll(mountedBtn.tree(), (el) => el.type === "Pressable")[0]!;
    const iconWrapperAtRest = findAll(mountedBtn.tree(), (el) => el.type === "View")[0]!;
    const iconAtRest = findAll(mountedBtn.tree(), (el) => el.type === "Icon")[0]!;
    assert.equal(iconWrapperAtRest.props.pointerEvents, "none");
    assert.equal(iconAtRest.props.icon.svg, mod.SOLID_PIN_SVG);
    assert.equal(iconAtRest.props.color, PALETTE.accent);
    assert.equal(btnAtRest.props.style.left, desktopCtx.g.connectorX(0) - 8);
    assert.equal(btnAtRest.props.style.backgroundColor, "transparent");

    btnAtRest.props.onHoverIn();
    const btnOnHover = findAll(mountedBtn.tree(), (el) => el.type === "Pressable")[0]!;
    const iconOnHover = findAll(mountedBtn.tree(), (el) => el.type === "Icon")[0]!;
    assert.equal(iconOnHover.props.name, "PinOff");
    assert.equal(btnOnHover.props.style.backgroundColor, PALETTE.pressed);

    // Even if onHoverOut is missed, leaving the parent row clears PinOff and resets internal hover state.
    mountedBtn.update({ ...elbowEl.props, rowHovered: false });
    const btnAfterRowLeave = findAll(mountedBtn.tree(), (el) => el.type === "Pressable")[0]!;
    const iconAfterRowLeave = findAll(mountedBtn.tree(), (el) => el.type === "Icon")[0]!;
    assert.equal(iconAfterRowLeave.props.icon.svg, mod.SOLID_PIN_SVG);
    assert.equal(btnAfterRowLeave.props.style.backgroundColor, "transparent");
    flushEffects();

    // Re-entering the parent row does not resurrect a stale PinOff state.
    mountedBtn.update({ ...elbowEl.props, rowHovered: true });
    const iconAfterRowReenter = findAll(mountedBtn.tree(), (el) => el.type === "Icon")[0]!;
    assert.equal(iconAfterRowReenter.props.icon.svg, mod.SOLID_PIN_SVG);

    let stopped = false;
    btnAtRest.props.onPress({ stopPropagation: () => { stopped = true; } });
    assert.equal(stopped, true);
    assert.equal(presses, 1);

    // Unpinned row on desktop: hidden at rest, shown on row hover when showOnHover=true.
    const unpinnedPin = { global: false, level: false, showOnHover: true, label: "pinLevel", onPress() {} };
    const mountedUnpinned = mount(mod.Row, {
      depth: 0,
      active: false,
      pin: unpinnedPin,
      label: "row",
      onPress() {},
      ctx: desktopCtx,
      children: () => null,
    });
    assert.equal(findAll(mountedUnpinned.tree(), (el) => el.type === mod.ElbowPin).length, 0);
    const rowPressable = findAll(mountedUnpinned.tree(), (el) => el.type === "Pressable")[0]!;
    rowPressable.props.onPointerEnter();
    const hoverElbow = findAll(mountedUnpinned.tree(), (el) => el.type === mod.ElbowPin)[0]!;
    assert.ok(hoverElbow, "unpinned row shows ElbowPin on desktop hover");
    const hoverBtnTree = mount(mod.ElbowPin, hoverElbow.props).tree();
    assert.equal(findAll(hoverBtnTree, (el) => el.type === "Icon")[0]!.props.name, "Pin");

    // Compact (mobile) & batch selection: pinned rows render non-interactive static mark; unpinned never show.
    for (const modeOverride of [{ compact: true }, { selectionActive: true }]) {
      const ctx = makeCtx(modeOverride);
      const pinnedMounted = mount(mod.Row, {
        depth: 0,
        active: false,
        pin: pinnedRowPin,
        label: "row",
        onPress() {},
        ctx,
        children: () => null,
      });
      const pinEl = findAll(pinnedMounted.tree(), (el) => el.type === mod.ElbowPin)[0]!;
      assert.equal(pinEl.props.interactive, false);
      const staticTree = mount(mod.ElbowPin, pinEl.props).tree();
      assert.equal(findAll(staticTree, (el) => el.type === "Pressable").length, 0);
      assert.equal(findAll(staticTree, (el) => el.type === "Icon")[0]!.props.icon.svg, mod.SOLID_PIN_SVG);
    }
  });

  test("HoverActions excludes level-pin from trailing buttons while keeping other enabled actions", () => {
    const { mod } = makeRowModule();
    const ctx = makeCtx({ settings: { ...DEFAULT_SIDEBAR_SETTINGS, hoverActions: ["level-pin", "rename", "archive"] } });
    const tree = mod.HoverActions({
      items: [
        { id: "level-pin", label: "pinLevel", icon: "Pin", onPress() {} },
        { id: "rename", label: "rename", icon: "Pencil", onPress() {} },
        { id: "archive", label: "archive", icon: "Archive", onPress() {} },
      ],
      ctx,
    });
    const buttons = findAll(tree, (el) => typeName(el) === "HoverButton");
    assert.deepEqual(
      buttons.map((b) => b.props.icon),
      ["Pencil", "Archive"],
    );
  });

  test("a chat pin stays on the right with a single pointer target even as the glyph changes", () => {
    const { mod, mount } = makeRowModule();
    let removed = 0;
    const ctx = makeCtx({ pinnedScope: true });
    const pin = { trailing: true, global: false, level: true, label: "unpin chat", onPress() { removed++; } };
    const tree = mount(mod.Row, {
      depth: 1, active: false, pin, ctx, label: "chat", onPress() { assert.fail("unexpected navigation"); },
      children: (_hovered: boolean, button: unknown) => button,
    }).tree();
    assert.equal(findAll(tree, (el) => el.type === mod.ElbowPin).length, 0);
    const button = findAll(tree, (el) => el.type === "Pressable" && el.props.accessibilityLabel === pin.label)[0]!;
    for (const hovered of [false, true]) {
      const mark = button.props.children({ hovered });
      assert.equal(mark.props.pointerEvents, "none");
    }
    let stopped = false;
    button.props.onPress({ stopPropagation: () => { stopped = true; } });
    assert.equal(stopped, true);
    assert.equal(removed, 1);
  });

  test("top pins have no elbow, including on hover, while descendants retain their level pins", () => {
    const pin = { global: true, level: true, showOnHover: true, label: "unpin", onPress() {} };
    for (const compact of [false, true]) {
      const { mod, mount } = makeRowModule();
      const ctx = makeCtx({ pinnedScope: true, compact });
      const props = { depth: 0, active: true, pin, ctx, label: "top", onPress() {}, children: () => null };
      const row = mount(mod.Row, props);
      const elbows = () => findAll(row.tree(), (el) => el.type === mod.ElbowPin);
      assert.equal(elbows().length, 0);
      findAll(row.tree(), (el) => el.type === "Pressable")[0]!.props.onPointerEnter?.();
      assert.equal(elbows().length, 0);
      row.update({ ...props, depth: 1, pin: { ...pin, global: false } });
      assert.equal(elbows().length, 1);
      assert.equal(elbows()[0]!.props.interactive, !compact);
    }
  });

  test("top pins expose the menu's unpin action on hover only at the root", () => {
    const { mod } = makeRowModule();
    const ctx = makeCtx({ pinnedScope: true, settings: { ...DEFAULT_SIDEBAR_SETTINGS, hoverActions: [] } });
    let calls = 0;
    const item = { id: "pin", label: "Unpin", icon: "PinOff", onPress() { calls++; } };
    const buttons = (depth: number, overrides = {}) => findAll(
      mod.HoverActions({ depth, items: [item], ctx: { ...ctx, ...overrides } }), (el) => typeName(el) === "HoverButton",
    );
    assert.equal(buttons(1).length, 0);
    assert.equal(buttons(0, { pinnedScope: false }).length, 0);
    assert.equal(buttons(0, { selectionActive: true }).length, 0);
    const [button] = buttons(0);
    assert.equal(button!.props.icon, "PinOff");
    assert.equal(button!.props.label, item.label);
    button!.props.onPress();
    assert.equal(calls, 1);
  });

  test("the selection outline leaves a pinned row's leading edge and height unchanged", () => {
    const { mod, mount } = makeRowModule();
    const ctx = makeCtx({ pinnedScope: true, g: pinnedGeometry(computeGeometry(DEFAULT_SIDEBAR_SETTINGS)) });
    const props = { depth: 0, active: false, selected: false, label: "top", onPress() {}, ctx, children: () => null };
    const row = mount(mod.Row, props);
    const frame = () => findAll(row.tree(), (el) => el.type === "Pressable")[0]!.props.style({ pressed: false });
    const before = frame();
    row.update({ ...props, selected: true });
    assert.equal(frame().paddingLeft, before.paddingLeft);
    assert.equal(frame().borderWidth, undefined);
    const outline = findAll(row.tree(), (el) => el.type === mod.RowOutline)[0]!;
    const border = mod.RowOutline(outline.props);
    assert.equal(border.props.style.position, "absolute");
    assert.equal(border.props.pointerEvents, "none");
  });

  test("the outer column stays fixed when toggling hosts, with a full step between visible levels", () => {
    for (const densityPreset of ["compact", "standard", "relaxed"] as const) {
      for (const showHostHeaders of [true, false]) {
        const g = computeGeometry({ densityPreset, showHostHeaders });
        const pinned = pinnedGeometry(g);
        assert.equal(g.x0, g.outerX + (showHostHeaders ? g.indentStep : 0));
        assert.equal(pinned.slotX(0) + 8 - PINNED_GUTTER, g.outerX);
        assert.equal(g.slotX(0) + 8 - g.x0, g.indentStep);
        assert.equal(pinned.slotX(1) - PINNED_GUTTER + 8, g.outerX + g.indentStep);
        for (let depth = 1; depth <= g.maxIndentDepth; depth++) {
          assert.equal(pinned.connectorX(depth), pinned.slotX(depth - 1) + 8);
          assert.equal(pinned.slotX(depth) - pinned.slotX(depth - 1), g.indentStep);
        }
        assert.equal(pinned.slotX(100), pinned.slotX(g.maxIndentDepth));
      }
    }
  });

  test("the flat settings preview aligns top pins with projects and shows only the in-tree pin", () => {
    const { react, mount } = createReact();
    const { LivePreview } = loadClient<Any>("client/sidebar/live-preview.tsx", [], {
      react,
      modules: {
        "@getpaseo/plugin/client": { useTranslation: () => ({ t: (k: string) => k }) },
        "@getpaseo/plugin/client/ui": { Icon: "Icon" },
        "../../shared/sidebar-settings": { computeGeometry, effectiveOlderScope, PINNED_GUTTER, pinnedGeometry },
        "../../shared/running-items": { entryTrails },
        "../tree/session-content": sessionContent,
        "../look": {
          selectionColors: () => ({ barColor: PALETTE.accent, borderColor: "transparent", backgroundColor: PALETTE.accentTint }),
        },
        "../marks": { ProviderMark: "ProviderMark", StatusMark: "StatusMark" },
        "./sidebar-header": {
          searchBarVisualStyle: () => ({ capsule: {}, buttonRadius: 6, chipRadius: 6 }),
        },
        "../tree/row": rowPresentation,
      },
    });
    const settings = { ...DEFAULT_SIDEBAR_SETTINGS, hoverActions: ["level-pin" as const, "rename" as const, "archive" as const] };
    const g = computeGeometry(settings);
    const expand = (node: Any): Any => {
      if (node === null || node === undefined || typeof node !== "object") return node;
      if (Array.isArray(node)) return node.map(expand);
      if (typeof node.type === "function") return expand(node.type(node.props));
      if ("props" in node && "children" in node.props) {
        return { ...node, props: { ...node.props, children: expand(node.props.children) } };
      }
      return node;
    };
    const tree = expand(mount(LivePreview, { settings, p: PALETTE }).tree());
    const icons = findAll(tree, (el) => el.type === "Icon");
    // Only the level pin within the project needs a persistent glyph.
    const solidPins = icons.filter((el) => el.props.icon?.svg === rowPresentation.SOLID_PIN_SVG);
    assert.equal(solidPins.length, 1);
    // Hovered unpinned row renders a single outline Pin at the elbow (and none in trailing HoverButtons).
    const outlinePins = icons.filter((el) => el.props.name === "Pin");
    assert.equal(outlinePins.length, 1);
    // The first row uses the gutter. Rows inside a project still sit one level further in.
    const rowContainers = findAll(
      tree,
      (el) => el.type === "View" && el.props.style?.borderRadius === 7 && typeof el.props.style?.paddingLeft === "number",
    );
    assert.ok(rowContainers.length > 1);
    assert.equal(rowContainers[0]!.props.style.paddingLeft - PINNED_GUTTER, g.x0 - 8);
    assert.equal(rowContainers[1]!.props.style.paddingLeft, g.slotX(0));
    const gutter = findAll(tree, (el) => el.props.style?.marginLeft === -PINNED_GUTTER);
    assert.equal(gutter.length, 1);
  });
});
