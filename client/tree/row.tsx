// The building blocks of a tree row: the row frame, drag handle, connectors, capsule, hover buttons and pin marks.
import { memo, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Animated, Pressable, Text, View, type GestureResponderEvent } from "react-native";
import { useReveal } from "./reveal";
import { RowCard, useRowCard } from "./hover-card";
import { useProject, useTranslation, type ProjectRef } from "@getpaseo/plugin/client";
import { Icon } from "@getpaseo/plugin/client/ui";
import { type TreeNode } from "../../shared/tree";
import { HOVER_ACTIONS, type HoverAction } from "../../shared/sidebar-settings";
import { type NodeDescendantSummary } from "../../shared/sidebar-perf";
import { selectionColors } from "../look";
import { type KeyedStore, useKeyed } from "../keyed-store";

const NOOP_FLAG_STORE: KeyedStore<boolean> = {
  get: () => undefined,
  subscribe: () => () => {},
};
import { ContextMenuArea, type ContextMenuItem } from "../sidebar/context-menu";
import { extText } from "../sidebar/ext-strings";
import { type SelectionModifiers } from "../../shared/sidebar-selection";
import {
  TrailContext,
  type DragTarget,
  DragTargetContext,
  dragItemKey,
  type Ctx,
  type RunningBadge,
} from "./context";

/** A project's display name, inline in a surrounding text. */
export function ProjectName({ reference }: { reference: ProjectRef }) {
  const name = useProject(reference, (pr) => pr.displayName);
  return <>{name ?? ""}</>;
}

/** Names the project a session runs in when it is not its parent's. */
export function ForeignProjectChip({ projectKey, ctx }: { projectKey: string; ctx: Ctx }) {
  const reference = ctx.projectRefs.get(projectKey);
  if (!reference) return null;
  return (
    <Text numberOfLines={1} style={{ fontSize: ctx.g.subFontSize ?? 11, color: ctx.p.muted, flexShrink: 1 }}>
      <ProjectName reference={reference} />
    </Text>
  );
}

/** The project a pinned leaf row names (see `PinnedProjectChip`); undefined elsewhere. */
export function pinnedProject(node: TreeNode, depth: number, ctx: Ctx): string | undefined {
  if (!ctx.pinnedScope || depth > 0 || node.children.length > 0) return undefined;
  const workspace = node.kind === "workspace" ? node.key : ctx.agentWorkspace.get(node.key);
  return workspace ? ctx.workspaceProject.get(workspace) : undefined;
}

/** In the pinned section a leaf row names its project, as a row there stands outside its project. */
export function PinnedProjectChip({ node, depth, ctx }: { node: TreeNode; depth: number; ctx: Ctx }) {
  const project = pinnedProject(node, depth, ctx);
  return project ? (
    <View style={{ height: ctx.g.titleLine, justifyContent: "center", maxWidth: 84 }}>
      <ForeignProjectChip projectKey={project} ctx={ctx} />
    </View>
  ) : null;
}

/**
 * Something that can be dragged among its siblings: a project with its rows, or a row with the
 * rows under it. Reports where it sits, follows the pointer while dragged, and shows the drop
 * line when the dragged item would land next to it.
 */
export function DragItem({
  target,
  inset,
  paddingBottom,
  ctx,
  children,
}: {
  target: DragTarget;
  /** Where the drop line starts, so it lines up with the item's own indent. */
  inset: number;
  paddingBottom?: number;
  ctx: Ctx;
  children: ReactNode;
}) {
  const { register, compact } = ctx;
  const dragState = useKeyed(ctx.dragItems, compact ? "" : dragItemKey(target));
  const ref = useCallback((node: View | null) => register(target, "item", node), [register, target]);
  const dy = dragState?.dy ?? null;
  const mark = dragState?.mark ?? null;
  return (
    <View
      ref={compact ? undefined : ref}
      style={{
        paddingBottom,
        // The dragged item follows the pointer above the others.
        ...(dy !== null
          ? {
              transform: [{ translateY: dy }],
              zIndex: 10,
              opacity: 0.85,
              borderRadius: 8,
              backgroundColor: ctx.p.background,
            }
          : null),
      }}
    >
      {children}
      {mark ? (
        <View
          pointerEvents="none"
          style={{
            position: "absolute",
            left: Math.max(0, inset),
            right: 4,
            [mark]: -1,
            height: 2,
            borderRadius: 1,
            backgroundColor: ctx.p.foreground,
          }}
        />
      ) : null}
    </View>
  );
}

// ── Row chrome ─────────────────────────────────────────────────────────

/** Tree connectors: ancestor lines that continue past this row, then this row's elbow. */
export const Connectors = memo(function Connectors({ ctx }: { ctx: Ctx }) {
  const { continues, last } = useContext(TrailContext);
  const color = ctx.p.guide;
  const { g } = ctx;
  const own = g.clampedDepth(continues.length);
  // A pinned top row has no project header above it to connect to.
  if (ctx.pinnedScope && continues.length === 0) return null;
  const x = (column: number) => g.connectorX(column) - 0.5;
  // The elbow reaches to just short of the row's leading slot.
  const tick = Math.max(4, g.slotX(own) - g.connectorX(own) - 2);
  // Deduplicate clamped ancestor columns when depth exceeds maxIndentDepth.
  const ancestorCols = new Set<number>();
  for (let i = 0; i < continues.length; i++) {
    if (continues[i]) {
      const col = Math.min(i, g.maxIndentDepth);
      if (col < own) ancestorCols.add(col);
    }
  }
  return (
    <>
      {[...ancestorCols].map((column) => (
        <View
          key={column}
          pointerEvents="none"
          style={{ position: "absolute", left: x(column), top: -2, bottom: -2, width: 1, backgroundColor: color }}
        />
      ))}
      <View
        pointerEvents="none"
        style={{
          position: "absolute",
          left: x(own),
          top: -2,
          width: 1,
          backgroundColor: color,
          ...(last ? { height: g.elbowY + 2.5 } : { bottom: -2 }),
        }}
      />
      <View
        pointerEvents="none"
        style={{
          position: "absolute",
          left: x(own),
          top: g.elbowY - 0.5,
          width: tick,
          height: 1,
          backgroundColor: color,
        }}
      />
    </>
  );
});

export function readSelectionModifiers(event?: GestureResponderEvent): SelectionModifiers {
  const native = event?.nativeEvent as
    | { ctrlKey?: boolean; metaKey?: boolean; shiftKey?: boolean }
    | undefined;
  return {
    ctrlOrMeta: Boolean(native?.ctrlKey || native?.metaKey),
    shift: Boolean(native?.shiftKey),
  };
}

export function Row({
  depth,
  active,
  selected = false,
  onToggleSelect,
  label,
  onPress,
  onLongPress,
  onContextMenu,
  card,
  cardAlways = false,
  ctx,
  children,
}: {
  depth: number;
  active: boolean;
  selected?: boolean;
  onToggleSelect?: () => void;
  label: string;
  onPress(event?: GestureResponderEvent): void;
  onLongPress?: () => void;
  onContextMenu?: (x: number, y: number) => void;
  /** The details card's content, for layouts that leave details off the row; see `useRowCard`. */
  card?: () => ReactNode;
  /** Opens the hover card regardless of `settings.rowLayout` (used by compact running-work rows). */
  cardAlways?: boolean;
  ctx: Ctx;
  children: (hovered: boolean) => ReactNode;
}) {
  // pointerenter/leave ignore moves between the row and the controls inside it, so the row
  // stays hovered while the pointer is on its archive button or chevron and back again.
  const [hovered, setHovered] = useState(false);
  const { p, g, settings } = ctx;
  const sel = selectionColors(p, settings.selectionStyle);
  const target = useContext(DragTargetContext);
  const dragSource = useDragSource(target, ctx);
  const flashEntry = useKeyed(ctx.flashing, target?.key ?? "");
  const flashing = target !== null && flashEntry === true;
  const dimmed =
    useKeyed(ctx.filterDimmed ?? NOOP_FLAG_STORE, ctx.filtering && !ctx.pinnedScope && target ? target.key : "") ===
    true;
  const scrollToRow = ctx.scrollToRow;
  useEffect(() => {
    // After the project opened and the row laid out.
    if (!flashing || !target) return;
    const timer = setTimeout(() => scrollToRow(target.key), 60);
    return () => clearTimeout(timer);
  }, [flashing, target, scrollToRow]);
  const showBorder = selected || flashing || (active && sel.borderColor !== "transparent");
  const opacity = useReveal();
  const details = useRowCard(card !== undefined && !ctx.compact && (cardAlways || settings.rowLayout !== "single"));
  const inner = (
    <View {...dragSource}>
    <Pressable
      ref={details.ref}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ selected: selected || active }}
      onPress={ctx.guard((e: GestureResponderEvent) => onPress(e))}
      // Desktop rows use right-click & hover buttons; compact layouts open the unified menu on long-press.
      onLongPress={onLongPress && ctx.compact ? onLongPress : undefined}
      onPressIn={ctx.compact ? undefined : details.close}
      onPointerEnter={
        ctx.compact
          ? undefined
          : () => {
              setHovered(true);
              details.open();
            }
      }
      onPointerLeave={
        ctx.compact
          ? undefined
          : () => {
              setHovered(false);
              details.close();
            }
      }
      // Indent is row padding, so hover and selection still span the full width.
      style={({ pressed }) => ({
        minHeight: g.rowMinHeight,
        paddingVertical: g.rowPaddingY,
        paddingLeft: g.slotX(depth),
        paddingRight: 10,
        borderRadius: 7,
        marginBottom: g.rowGap,
        flexDirection: "row",
        alignItems: "flex-start",
        gap: 7,
        borderWidth: showBorder ? 1 : 0,
        borderColor: selected || flashing ? p.accentBorder : active ? sel.borderColor : "transparent",
        opacity: dimmed && !hovered && !active && !selected ? 0.58 : 1,
        backgroundColor: selected || flashing
          ? p.accentTint
          : active
            ? sel.backgroundColor
            : pressed
              ? p.pressed
              : hovered
                ? p.hover
                : "transparent",
      })}
    >
      <Connectors ctx={ctx} />
      {active && sel.barColor ? (
        <View
          pointerEvents="none"
          style={{
            position: "absolute",
            left: 2,
            top: 4,
            bottom: 4,
            width: 3,
            borderRadius: 2,
            backgroundColor: sel.barColor,
            zIndex: 2,
          }}
        />
      ) : null}
      {ctx.selectionActive && onToggleSelect ? (
        <Pressable
          accessibilityRole="checkbox"
          accessibilityState={{ checked: selected }}
          hitSlop={4}
          onPress={(e) => {
            e.stopPropagation();
            ctx.guard(onToggleSelect)();
          }}
          style={{
            width: 16,
            height: g.titleLine,
            alignItems: "center",
            justifyContent: "center",
          }}
        >
          <Icon
            name={selected ? "CheckSquare" : "Square"}
            size={13}
            color={selected ? p.accent : p.muted}
          />
        </Pressable>
      ) : null}
      {children(hovered)}
    </Pressable>
    </View>
  );
  return (
    <ContextMenuArea onContextMenu={onContextMenu}>
      {opacity === 1 ? inner : <Animated.View style={{ opacity }}>{inner}</Animated.View>}
      {details.anchor && card ? <RowCard anchor={details.anchor} p={p}>{card()}</RowCard> : null}
    </ContextMenuArea>
  );
}

/**
 * The one control on a row for everything under it, and its only fold. It counts the row's nested
 * sessions and the agent's own running work (provider sub-agents, shells, monitors, heartbeats)
 * as one set: "● 2 / 27" is how many are busy (or wait for input) out of how many. Waiting
 * heartbeats count as idle. Folded, it turns amber or red when one below waits or failed.
 * A row with nested sessions folds them with its running work; a row without folds the work alone.
 */
export function RowCapsule({
  node,
  open,
  summary,
  running,
  ctx,
}: {
  node: TreeNode;
  open: boolean;
  summary: NodeDescendantSummary | undefined;
  running: RunningBadge | null;
  ctx: Ctx;
}) {
  const { t } = useTranslation(extText);
  const nested = summary?.totalCount ?? 0;
  const total = nested + (running?.count ?? 0);
  if (total === 0) return null;
  const { p } = ctx;
  const busy = (summary?.runningCount ?? 0) + (running?.active ?? 0);
  const needs = summary?.needsCount ?? 0;
  const failed = (summary?.failedCount ?? 0) + (running?.failedCount ?? 0);
  const shown = nested > 0 ? open : (running?.open ?? false);
  const toggle = nested > 0 ? () => ctx.toggleNode(node.key, true) : (running?.toggle ?? (() => {}));
  const tone = shown ? null : needs > 0 ? "needs" : failed > 0 ? "failed" : null;
  const bg = tone === "needs" ? p.warningTint : tone === "failed" ? p.dangerTint : p.hover;
  const muted = tone === "needs" ? p.warning : tone === "failed" ? p.danger : p.muted;
  const lead = needs > 0 ? { n: needs, color: p.warning } : busy > 0 ? { n: busy, color: p.running } : null;
  const subSize = ctx.g.subFontSize ?? 11;
  const num = { fontSize: subSize, lineHeight: subSize + 3, fontVariant: ["tabular-nums" as const] };
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={t("subagentCapsuleLabel", { n: total, running: busy, waiting: needs })}
      accessibilityState={{ expanded: shown }}
      hitSlop={ctx.compact ? 10 : 6}
      onPress={(e) => {
        e.stopPropagation();
        ctx.guard(toggle)();
      }}
      style={({ pressed, hovered }: { pressed: boolean; hovered?: boolean }) => ({
        height: 20,
        paddingLeft: 7,
        paddingRight: 5,
        borderRadius: 10,
        backgroundColor: pressed ? p.pressed : hovered ? p.accentTint : bg,
        flexDirection: "row",
        alignItems: "center",
        gap: 3,
        alignSelf: "center",
      })}
    >
      {lead ? (
        <>
          <View style={{ width: 6, height: 6, borderRadius: 3, backgroundColor: lead.color }} />
          <Text style={{ ...num, color: lead.color, fontWeight: "600" }}>{lead.n}</Text>
          <Text style={{ ...num, color: p.muted, opacity: 0.55 }}>/</Text>
        </>
      ) : null}
      <Text style={{ ...num, color: lead ? p.muted : muted, fontWeight: lead ? "500" : "600" }}>{total}</Text>
      <Icon name={shown ? "ChevronDown" : "ChevronRight"} size={11} color={muted} />
    </Pressable>
  );
}

export const HOVER_ICON: Record<HoverAction, string> = {
  "level-pin": "Pin",
  rename: "Pencil",
  "ai-retitle": "Sparkles",
  "copy-ref": "Copy",
  "copy-path": "Folder",
  archive: "Archive",
};

/**
 * The row's hover buttons: the actions of its own menu that the settings turn on, so a button does
 * exactly what the menu item does and is left out where the menu leaves it out or disables it.
 * A pinned row's pin mark moves into the group as its first button, which unpins the row; the
 * "Pin" button shows only on rows not pinned yet.
 */
export function HoverActions({ items, unpin, ctx }: { items: readonly ContextMenuItem[]; unpin?: () => void; ctx: Ctx }) {
  const { t } = useTranslation(extText);
  const enabled = new Set<string>(ctx.settings.hoverActions);
  const byId = new Map(items.map((item) => [item.id, item]));
  return (
    <>
      {unpin ? (
        <HoverButton icon="Pin" hoverIcon="PinOff" color={ctx.p.accent} label={t("unpin")} onPress={ctx.guard(unpin)} ctx={ctx} />
      ) : null}
      {HOVER_ACTIONS.map((id) => {
        const item = byId.get(id);
        if (!item || item.disabled) return null;
        // A level pin always shows, as the row's mark that unpins it; the pin button only when chosen.
        const levelPinned = id === "level-pin" && item.icon === "PinOff";
        if (!enabled.has(id) && !levelPinned) return null;
        return (
          <HoverButton
            key={id}
            icon={HOVER_ICON[id]}
            hoverIcon={levelPinned ? "PinOff" : undefined}
            label={item.label}
            onPress={ctx.guard(item.onPress)}
            ctx={ctx}
          />
        );
      })}
    </>
  );
}

/** The menu item that pins a row within its level, or unpins it. */
export function levelPinItem(nodeKey: string, ctx: Ctx, te: (key: "pinLevel" | "unpinLevel") => string): ContextMenuItem {
  const pinned = ctx.levelPinned.get(nodeKey) === true;
  return {
    id: "level-pin",
    label: pinned ? te("unpinLevel") : te("pinLevel"),
    icon: pinned ? "PinOff" : "Pin",
    onPress: () => ctx.toggleLevelPin(nodeKey),
  };
}

export function HoverButton({
  icon,
  hoverIcon,
  color,
  label,
  onPress,
  ctx,
}: {
  icon: string;
  hoverIcon?: string;
  /** The icon's color at rest; muted by default. */
  color?: string;
  label: string;
  onPress(): void;
  ctx: Ctx;
}) {
  const [hovered, setHovered] = useState(false);
  const { p } = ctx;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      hitSlop={6}
      onPress={(e) => {
        e.stopPropagation();
        onPress();
      }}
      onPointerEnter={() => setHovered(true)}
      onPointerLeave={() => setHovered(false)}
      style={{
        width: 20,
        height: ctx.g.titleLine,
        borderRadius: 5,
        alignItems: "center",
        justifyContent: "center",
        backgroundColor: hovered ? p.pressed : "transparent",
      }}
    >
      <View style={{ transform: [{ translateY: opticalOffset(hovered && hoverIcon ? hoverIcon : icon) }] }}>
        <Icon name={hovered && hoverIcon ? hoverIcon : icon} size={13} color={hovered ? p.foreground : (color ?? p.muted)} />
      </View>
    </Pressable>
  );
}

/**
 * Lucide's pin carries its weight in its head (the needle is one thin line), so centered in its box
 * it reads about a pixel higher than the pencil and archive beside it. Moved down to match.
 */
export function opticalOffset(icon: string): number {
  return icon === "Pin" || icon === "PinOff" ? 1 : 0;
}

/**
 * A pinned row's pins beside its title: accent for the pinned section, muted for its own level.
 * On hover they move into the hover buttons, where they unpin.
 */
export function PinMark({ global, level, ctx }: { global: boolean; level: boolean; ctx: Ctx }) {
  if (!global && !level) return null;
  return (
    <View style={{ height: ctx.g.titleLine, flexDirection: "row", alignItems: "center", gap: 2 }}>
      {global ? <View style={{ transform: [{ translateY: 1 }] }}><Icon name="Pin" size={11} color={ctx.p.accent} /></View> : null}
      {level ? <View style={{ transform: [{ translateY: 1 }] }}><Icon name="Pin" size={11} color={ctx.p.muted} /></View> : null}
    </View>
  );
}

/**
 * A two-line row's second line, drawn only when the row has something for it: where the row works
 * (project, branch) on the left in quiet text, what it holds (terminals, diff) on the right, under
 * the status mark. The right part is short and never cut; a long branch gives way.
 */
export function SubLine({ left, right, height = SUB_LINE }: { left: ReactNode; right: ReactNode; height?: number }) {
  return (
    <View style={{ flexDirection: "row", alignItems: "center", gap: 8, minWidth: 0, height }}>
      <View style={{ flex: 1, minWidth: 0, flexDirection: "row", alignItems: "center", gap: 6, overflow: "hidden" }}>{left}</View>
      <View style={{ flexShrink: 0, flexDirection: "row", alignItems: "center", gap: 6 }}>{right}</View>
    </View>
  );
}

/** The height of a two-line row's second line. */
export const SUB_LINE = 16;

export function titleStyle(ctx: Ctx, emphasized: boolean, active = false) {
  return {
    flex: 1,
    minWidth: 0,
    color: ctx.p.foreground,
    fontSize: ctx.g.titleFontSize,
    lineHeight: ctx.g.titleLine,
    fontWeight: active && ctx.settings.boldActiveTitle ? "600" : "400",
    opacity: emphasized ? 1 : 0.78,
    // The layout stays left to right in every language; without this, react-native-web aligns
    // Arabic text to the right, away from its icon.
    textAlign: "left",
  } as const;
}

// ── Rows ───────────────────────────────────────────────────────────────

export function Glyph({ name, ctx }: { name: string; ctx: Ctx }) {
  return (
    <View style={{ width: 16, height: ctx.g.titleLine, alignItems: "center", justifyContent: "center" }}>
      <Icon name={name} size={14} color={ctx.p.muted} />
    </View>
  );
}

const EMPTY_DRAG_SOURCE: Record<string, never> = Object.freeze({});

/**
 * Props for the row or header an item is dragged by. A press on it only records the item: the drag
 * itself is caught by the list (see `useListDrag`), because react-native-web asks only the pressed
 * element's common ancestors with the element under the pointer, and after a quick move that is no
 * longer the row. Disabled on compact/mobile layouts where touch dragging is off.
 */
export function useDragSource(target: DragTarget | null, ctx: Ctx) {
  const latest = useRef(ctx);
  latest.current = ctx;
  const enabled = target !== null && !ctx.compact;
  return useMemo(
    () =>
      enabled && target
        ? {
            onStartShouldSetResponderCapture: () => {
              latest.current.pressed(target);
              return false;
            },
            ref: (node: View | null) => latest.current.register(target, "head", node),
          }
        : EMPTY_DRAG_SOURCE,
    [enabled, target],
  );
}
