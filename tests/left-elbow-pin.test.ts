import "./helpers/isolated-home.ts";
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { computeGeometry, DEFAULT_SIDEBAR_SETTINGS, effectiveOlderScope, HOVER_ACTIONS } from "../shared/sidebar-settings.ts";
import { createReact, findAll, loadClient, typeName } from "./helpers/client-sandbox.ts";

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
      "./reveal": { useReveal: () => 1 },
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
    flashing: { get: () => undefined, subscribe: () => () => {} },
    filterDimmed: { get: () => undefined, subscribe: () => () => {} },
    scrollToRow() {},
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

  test("LivePreview aligns pinned rows to slotX(0), renders elbow pins, and omits level-pin from trailing HoverButtons", () => {
    const { react, mount } = createReact();
    const { LivePreview } = loadClient<Any>("client/sidebar/live-preview.tsx", [], {
      react,
      modules: {
        "@getpaseo/plugin/client": { useTranslation: () => ({ t: (k: string) => k }) },
        "@getpaseo/plugin/client/ui": { Icon: "Icon" },
        "../../shared/sidebar-settings": { computeGeometry, effectiveOlderScope },
        "../../shared/sidebar-logic": { shortCount: (n: number) => String(n) },
        "../look": {
          selectionColors: () => ({ barColor: PALETTE.accent, borderColor: "transparent", backgroundColor: PALETTE.accentTint }),
        },
        "../marks": { ProviderMark: "ProviderMark", StatusMark: "StatusMark" },
        "./sidebar-header": {
          searchBarVisualStyle: () => ({ capsule: {}, buttonRadius: 6, chipRadius: 6 }),
        },
        "../tree/row": {
          ELBOW_PIN_HALF: 9,
          ELBOW_PIN_HEIGHT: 18,
          HOVER_ICON: { "level-pin": "Pin", rename: "Pencil", "ai-retitle": "Sparkles", "copy-ref": "Copy", "copy-path": "Folder", archive: "Archive" },
          SOLID_PIN_SVG: "<svg-solid-pin/>",
          SUB_LINE: 16,
          SubLine: "SubLine",
        },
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
    // Top-pinned + level-pinned rows render solid pins at the elbow.
    const solidPins = icons.filter((el) => el.props.icon?.svg === "<svg-solid-pin/>");
    assert.equal(solidPins.length, 2);
    // Hovered unpinned row renders a single outline Pin at the elbow (and none in trailing HoverButtons).
    const outlinePins = icons.filter((el) => el.props.name === "Pin");
    assert.equal(outlinePins.length, 1);
    // All sample rows at depth 0 (including the pinned section row) share paddingLeft === g.slotX(0).
    const rowContainers = findAll(
      tree,
      (el) => el.type === "View" && el.props.style?.borderRadius === 7 && typeof el.props.style?.paddingLeft === "number",
    );
    assert.ok(rowContainers.length > 0);
    assert.equal(rowContainers[0]!.props.style.paddingLeft, g.slotX(0));
  });
});
