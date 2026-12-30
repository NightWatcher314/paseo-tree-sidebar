// The building blocks of a tree row: the row frame, drag handle, connectors, capsule, hover buttons and pin marks.
import { memo, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Animated, Pressable, Text, View, type GestureResponderEvent } from "react-native";
import { useReveal } from "./reveal";
import { RowCard, useRowCard } from "./hover-card";
import { DismissRowCard, useCapsulePopover, type CapsuleSource } from "./capsule-popover";
import { useProject, useTranslation, type ProjectRef } from "@getpaseo/plugin/client";
import { Icon } from "@getpaseo/plugin/client/ui";
import { isNoProjectKey, type TreeNode } from "../../shared/tree";
import { HOVER_ACTIONS, type HoverAction, type SidebarGeometry } from "../../shared/sidebar-settings";
import { type NodeDescendantSummary } from "../../shared/sidebar-perf";
import { CountedMark, StatusGlyph, StatusRing } from "../marks";
import { selectionColors, type Palette } from "../look";
import { capsuleCounts, capsuleSummaryForNode } from "../../shared/session-status";
import { leadingActivity } from "../../shared/workspace-activity";
import { EMPTY_KEYED_STORE, useKeyed } from "../keyed-store";
import { ContextMenuArea, type ContextMenuItem } from "../sidebar/context-menu";
import { extText } from "../sidebar/ext-strings";
import { chatText } from "../chat-strings";
import { sidebarText } from "../sidebar-strings";
import { type SelectionModifiers } from "../../shared/sidebar-selection";
import { FoldChevron } from "./fold-chevron";
import {
  type Trail,
  TrailContext,
  type DragTarget,
  DragTargetContext,
  dragItemKey,
  type Ctx,
  type RunningBadge,
} from "./context";

/** A project's display name, inline in a surrounding text. */
export function ProjectName({ reference, ctx }: { reference: ProjectRef; ctx: Ctx }) {
  const { t } = useTranslation(chatText);
  const chat = useKeyed(ctx.chatProjects, reference.key);
  const name = useProject(reference, (pr) => pr.displayName);
  return <>{chat ? t("title") : name ?? ""}</>;
}

/** Names the project a session runs in when it is not its parent's. */
export function ForeignProjectChip({ projectKey, ctx }: { projectKey: string; ctx: Ctx }) {
  const { t } = useTranslation(sidebarText);
  const reference = ctx.projectRefs.get(projectKey);
  if (!reference && !isNoProjectKey(projectKey)) return null;
  return (
    <Text numberOfLines={1} style={{ fontSize: ctx.g.subFontSize ?? 11, color: ctx.p.muted, flexShrink: 1 }}>
      {reference ? <ProjectName reference={reference} ctx={ctx} /> : t("noProject")}
    </Text>
  );
}

/** The owning project remains visible after moving an entire workspace to the top. */
export function pinnedProject(node: TreeNode, depth: number, ctx: Ctx): string | undefined {
  if (!ctx.pinnedScope || depth > 0) return undefined;
  const workspace = node.kind === "workspace" ? node.key : ctx.agentWorkspace.get(node.key);
  return workspace ? ctx.workspaceProject.get(workspace) : undefined;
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

/** Solid pin icon used for pinned rows in the left elbow slot so they read clearly against provider icons. */
export const SOLID_PIN_SVG =
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="currentColor" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round">' +
  '<path d="M12 17v5" fill="none" stroke-width="2.2"/>' +
  '<path d="M9 10.76a2 2 0 0 1-1.11 1.79l-1.78.9A2 2 0 0 0 5 15.24V16a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-.76a2 2 0 0 0-1.11-1.79l-1.78-.9A2 2 0 0 1 15 10.76V7a1 1 0 0 1 1-1 2 2 0 0 0 0-4H8a2 2 0 0 0 0 4 1 1 0 0 1 1 1z"/>' +
  "</svg>";

export const ELBOW_PIN_HEIGHT = 18;
export const ELBOW_PIN_HALF = ELBOW_PIN_HEIGHT / 2;

export interface RowPin {
  readonly trailing?: boolean;
  /** Pinned to the top section (accent color). Takes precedence over `level` in the single elbow slot. */
  readonly global: boolean;
  /** Pinned within its sibling level. */
  readonly level: boolean;
  /** Whether hovering an unpinned desktop row reveals the level-pin button at the elbow. */
  readonly showOnHover: boolean;
  /** Accessible label for the click action (unpin global, unpin level, or pin within level). */
  readonly label: string;
  readonly onPress: () => void;
}

type PinState = Pick<RowPin, "global" | "level">;

function pinStyle(depth: number, g: SidebarGeometry) {
  const center = g.connectorX(g.clampedDepth(depth));
  // The pin in the outer gutter has less room. Never cover the provider's click target.
  const half = Math.min(8, g.slotX(depth) - center);
  return {
    position: "absolute",
    left: center - half,
    top: Math.round(g.elbowY - ELBOW_PIN_HALF),
    width: half * 2,
    height: ELBOW_PIN_HEIGHT,
    alignItems: "center",
    justifyContent: "center",
    zIndex: 2,
  } as const;
}

function pinIcon(pin: PinState, p: Palette, activeHover: boolean) {
  const pinned = pin.global || pin.level;
  const color = pin.global ? p.accent : pinned ? p.foreground : activeHover ? p.foreground : p.muted;
  const opacity = pin.global ? 1 : pinned ? (activeHover ? 1 : 0.68) : activeHover ? 1 : 0.78;
  const glyph = pinned ? (
    activeHover ? (
      <Icon name="PinOff" size={12} color={color} />
    ) : (
      <Icon icon={{ svg: SOLID_PIN_SVG }} size={12} color={color} />
    )
  ) : (
    <Icon name="Pin" size={12} color={color} />
  );
  return (
    <View pointerEvents="none" style={{ opacity, transform: [{ translateY: 1 }] }}>
      {glyph}
    </View>
  );
}

/** Compact rows, multi-selection and the preview all use a non-interactive pin. */
export function staticElbowPin(depth: number, pin: PinState, g: SidebarGeometry, p: Palette) {
  return <View pointerEvents="none" style={pinStyle(depth, g)}>{pinIcon(pin, p, false)}</View>;
}

/**
 * Pin mark & toggle button sitting on the row's tree-connector elbow (left of the provider icon):
 * - Top-pinned: solid accent pin (PinOff on button hover)
 * - Level-pinned: solid muted-foreground pin (PinOff on button hover)
 * - Unpinned (desktop hover only): outline Pin
 * Non-interactive static mark on compact/mobile or during batch selection.
 */
export function ElbowPin({
  depth,
  pin,
  interactive,
  rowHovered = true,
  ctx,
}: {
  depth: number;
  pin: RowPin;
  interactive: boolean;
  rowHovered?: boolean;
  ctx: Pick<Ctx, "g" | "p" | "guard">;
}) {
  const [hovered, setHovered] = useState(false);
  useEffect(() => {
    setHovered(false);
  }, [pin.global, pin.level]);
  useEffect(() => {
    if (!rowHovered) setHovered(false);
  }, [rowHovered]);
  const activeHover = hovered && rowHovered;
  const { p, g } = ctx;
  if (!interactive) return staticElbowPin(depth, pin, g, p);
  const style = pinStyle(depth, g);
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={pin.label}
      hitSlop={{ top: 4, bottom: 4, left: 4, right: Math.min(2, g.slotX(depth) - style.left - style.width) }}
      onPress={(e) => {
        e.stopPropagation();
        ctx.guard(pin.onPress)();
      }}
      onHoverIn={() => setHovered(true)}
      onHoverOut={() => setHovered(false)}
      style={{
        ...style,
        borderRadius: 5,
        backgroundColor: activeHover ? p.pressed : "transparent",
      }}
    >
      {pinIcon(pin, p, activeHover)}
    </Pressable>
  );
}

/** Tree connectors: ancestor lines that continue past this row, then this row's elbow. */
export const Connectors = memo(function Connectors({ ctx, pinOccupied = false }: { ctx: Ctx; pinOccupied?: boolean }) {
  const trail = useContext(TrailContext);
  // A pinned top row has no project header above it to connect to.
  if (ctx.pinnedScope && trail.continues.length === 0) return null;
  return renderConnectors(trail, ctx.g, ctx.p.guide, pinOccupied);
});

export function renderConnectors({ continues, last }: Trail, g: SidebarGeometry, color: string, pinOccupied: boolean) {
  const own = g.clampedDepth(continues.length);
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
  const pinTop = Math.round(g.elbowY - ELBOW_PIN_HALF);
  const pinBottom = pinTop + ELBOW_PIN_HEIGHT;
  return (
    <>
      {[...ancestorCols].map((column) => (
        <View
          key={column}
          pointerEvents="none"
          style={{ position: "absolute", left: x(column), top: -2, bottom: -2, width: 1, backgroundColor: color }}
        />
      ))}
      {pinOccupied ? (
        <>
          {pinTop > -2 ? (
            <View
              pointerEvents="none"
              style={{ position: "absolute", left: x(own), top: -2, height: pinTop + 2, width: 1, backgroundColor: color }}
            />
          ) : null}
          {!last ? (
            <View
              pointerEvents="none"
              style={{ position: "absolute", left: x(own), top: pinBottom, bottom: -2, width: 1, backgroundColor: color }}
            />
          ) : null}
        </>
      ) : (
        <>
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
      )}
    </>
  );
}

export function readSelectionModifiers(event?: GestureResponderEvent): SelectionModifiers {
  const native = event?.nativeEvent as
    | { ctrlKey?: boolean; metaKey?: boolean; shiftKey?: boolean }
    | undefined;
  return {
    ctrlOrMeta: Boolean(native?.ctrlKey || native?.metaKey),
    shift: Boolean(native?.shiftKey),
  };
}

/** The preview and pressable rows must indent and align their first line identically. */
export function rowFrameStyle(g: SidebarGeometry, depth: number, singleLine = false) {
  return {
    minHeight: g.rowMinHeight,
    paddingVertical: g.rowPaddingY,
    paddingLeft: g.slotX(depth),
    paddingRight: 10,
    borderRadius: 7,
    marginBottom: g.rowGap,
    flexDirection: "row",
    alignItems: singleLine ? "center" : "flex-start",
    gap: 6,
  } as const;
}

/** Painting a border on the row itself shifts its icons and connectors on selection. */
export function RowOutline({ color }: { color: string }) {
  return (
    <View pointerEvents="none" style={{
      position: "absolute", left: 0, right: 0, top: 0, bottom: 0,
      borderWidth: 1, borderRadius: 7, borderColor: color,
    }} />
  );
}

// A drop can move a hovered DOM node without firing pointerleave. While a row is
// hovered, the next pointerover outside it also dismisses its buttons and card.
export function useRowHover(compact: boolean, card?: { open(): void; close(): void }) {
  const [hovered, setHovered] = useState(false);
  const element = useRef<{ contains?(target: unknown): boolean } | null>(null);
  const close = card?.close;
  const leave = useCallback(() => {
    setHovered(false);
    close?.();
  }, [close]);
  useEffect(() => {
    if (!hovered || compact || !element.current?.contains) return;
    const target = globalThis as unknown as {
      addEventListener?(type: string, fn: (event: { target: unknown }) => void, capture: boolean): void;
      removeEventListener?(type: string, fn: (event: { target: unknown }) => void, capture: boolean): void;
    };
    const reconcile = (event: { target: unknown }) => {
      if (!element.current?.contains?.(event.target)) leave();
    };
    target.addEventListener?.("pointerover", reconcile, true);
    return () => target.removeEventListener?.("pointerover", reconcile, true);
  }, [hovered, compact, leave]);
  return {
    hovered: hovered && !compact,
    onPointerEnter: compact ? undefined : (event: { currentTarget: unknown; nativeEvent?: { buttons?: number } }) => {
      if (event?.nativeEvent?.buttons) return;
      element.current = event?.currentTarget as typeof element.current;
      setHovered(true);
      card?.open();
    },
    onPointerLeave: compact ? undefined : leave,
  };
}

export function Row({
  depth,
  projectLevel,
  singleLine,
  active,
  contextOnly = false,
  expanded,
  selected = false,
  onToggleSelect,
  pin,
  label,
  hint,
  onPress,
  onLongPress,
  onContextMenu,
  card,
  cardAlways = false,
  ctx,
  children,
}: {
  depth: number;
  projectLevel?: boolean;
  singleLine?: boolean;
  active: boolean;
  contextOnly?: boolean;
  expanded?: boolean;
  selected?: boolean;
  onToggleSelect?: () => void;
  pin?: RowPin;
  label: string;
  hint?: string;
  onPress(event?: GestureResponderEvent): void;
  onLongPress?: () => void;
  onContextMenu?: (x: number, y: number) => void;
  /** The details card's content, for layouts that leave details off the row; see `useRowCard`. */
  card?: () => ReactNode;
  /** Opens the hover card regardless of `settings.rowLayout` (used by compact running-work rows). */
  cardAlways?: boolean;
  ctx: Ctx;
  children: (hovered: boolean, pinButton?: ReactNode) => ReactNode;
}) {
  const { p, g, settings } = ctx;
  const sel = selectionColors(p, settings.selectionStyle);
  const target = useContext(DragTargetContext);
  const dragSource = useDragSource(target, ctx);
  const dimmed = contextOnly && ctx.filtering;
  const showBorder = selected || (active && sel.borderColor !== "transparent");
  const reveal = useReveal();
  const details = useRowCard(card !== undefined && !ctx.compact && (cardAlways || settings.rowLayout !== "single"));
  const { hovered, onPointerEnter, onPointerLeave } = useRowHover(ctx.compact, details);
  const pinInteractive = !ctx.compact && !ctx.selectionActive;
  const isPinned = Boolean(pin && (pin.global || pin.level));
  const showPin = !(ctx.pinnedScope && depth === 0) &&
    Boolean(pin && (isPinned || (hovered && pinInteractive && pin.showOnHover)));
  const showElbowPin = showPin && !pin?.trailing;
  const pinButton = pin?.trailing && showPin ? (
    <Pressable accessibilityRole="button" accessibilityLabel={pin.label}
      disabled={ctx.selectionActive} hitSlop={ctx.compact ? 5 : 2}
      onPress={(e) => { e.stopPropagation(); ctx.guard(pin.onPress)(); }}
      style={{ height: g.titleLine, width: 18, alignItems: "center", justifyContent: "center" }}>
      {({ hovered: over }: { pressed: boolean; hovered?: boolean }) => (
        // Keep the pointer target stable when the pin glyph changes between down and up.
        <View pointerEvents="none">
          {pin.level && !over ? <Icon icon={{ svg: SOLID_PIN_SVG }} size={12} color={p.accent} />
            : <Icon name={pin.level ? "PinOff" : "Pin"} size={13} color={p.muted} />}
        </View>
      )}
    </Pressable>
  ) : null;
  const inner = (
    <View {...dragSource}>
    <Pressable
      ref={details.ref}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityHint={hint}
      aria-expanded={expanded}
      accessibilityState={{ selected: selected || active, expanded }}
      onPress={ctx.guard((e: GestureResponderEvent) => onPress(e))}
      // Desktop rows use right-click & hover buttons; compact layouts open the unified menu on long-press.
      onLongPress={onLongPress && ctx.compact ? onLongPress : undefined}
      onPressIn={ctx.compact ? undefined : details.close}
      onPointerEnter={onPointerEnter}
      onPointerLeave={onPointerLeave}
      // Indent is row padding, so hover and selection still span the full width.
      style={({ pressed }) => ({
        ...rowFrameStyle(g, depth, singleLine),
        ...(projectLevel && { paddingLeft: g.x0 - 8 }),
        opacity: dimmed && !hovered && !active && !selected ? 0.58 : 1,
        backgroundColor: selected
          ? p.accentTint
          : active
            ? sel.backgroundColor
            : pressed
              ? p.pressed
              : hovered ? p.hover : "transparent",
      })}
    >
      {showBorder ? <RowOutline color={selected ? p.accentBorder : sel.borderColor} /> : null}
      {projectLevel ? null : <Connectors ctx={ctx} pinOccupied={showElbowPin} />}
      {showElbowPin && pin ? (
        <ElbowPin depth={depth} pin={pin} interactive={pinInteractive} rowHovered={hovered} ctx={ctx} />
      ) : null}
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
      {card && !ctx.compact ? (
        <DismissRowCard.Provider value={details.close}>{children(hovered, pinButton)}</DismissRowCard.Provider>
      ) : children(hovered, pinButton)}
    </Pressable>
    </View>
  );
  return (
    <ContextMenuArea onContextMenu={onContextMenu}>
      {reveal ? <Animated.View style={{ opacity: reveal.opacity, transform: [{ translateY: reveal.translateY }] }}>{inner}</Animated.View> : inner}
      {details.anchor && card ? <RowCard anchor={details.anchor} p={p}>{card()}</RowCard> : null}
    </ContextMenuArea>
  );
}

/** Workspace capsules count conversations, chat capsules include their own background items.
 * Both use the same button for folding and activity details. */
export function RowCapsule({
  node,
  nested = node.children.length > 0,
  open,
  mainVisible,
  summary: descendants,
  running,
  ctx,
}: {
  node: TreeNode;
  nested?: boolean;
  open: boolean;
  mainVisible?: boolean;
  summary: NodeDescendantSummary | undefined;
  running: RunningBadge | null;
  ctx: Ctx;
}) {
  const primary = node.kind === "workspace" ? node.primaryAgentKey : undefined;
  const bucket = useKeyed(ctx.agentBuckets ?? EMPTY_KEYED_STORE, primary ?? "");
  const summary = useMemo(() => capsuleSummaryForNode(node, descendants, bucket), [node, descendants, bucket]);
  const linked = useKeyed(ctx.linkedActivity, ctx.filtering ? "" : node.key);
  const counted = summary && linked ? {
    ...summary,
    totalCount: summary.totalCount + linked.runningCount + linked.needsCount + linked.failedCount,
    runningCount: summary.runningCount + linked.runningCount,
    needsCount: summary.needsCount + linked.needsCount,
    failedCount: summary.failedCount + linked.failedCount,
  } : summary;
  const entries = useKeyed(ctx.schedules, nested || running?.count ? node.key : "");
  const scheduled = Math.max(entries?.length ?? 0, running?.scheduledCount ?? 0);
  if (!nested && !running?.count && !running?.tabCount) return null;
  const toggle = nested ? () => ctx.toggleNode(node.key, true) : running?.toggle;
  return (
    <SessionCapsule
      source={{ node, ctx, running }}
      scheduled={scheduled}
      hideCalendar={open && mainVisible && node.kind === "workspace" && entries?.length === 1 &&
        entries[0]!.agentKey === node.primaryAgentKey}
      summary={counted}
      running={running}
      open={nested ? open : (running?.open ?? false)}
      p={ctx.p}
      fontSize={ctx.g.subFontSize}
      compact={ctx.compact}
      onPress={toggle && ctx.guard(toggle)}
    />
  );
}

/** Both the real fold control and the non-interactive settings sample use the same counts and marks. */
export function SessionCapsule({
  source,
  summary,
  running = null,
  scheduled = 0,
  hideCalendar,
  open,
  p,
  fontSize,
  onPress,
  compact,
}: {
  source?: CapsuleSource;
  summary: Parameters<typeof capsuleCounts>[0];
  running?: Parameters<typeof capsuleCounts>[1];
  scheduled?: number;
  hideCalendar?: boolean;
  open: boolean;
  p: Palette;
  fontSize: number;
  onPress?: () => void;
  compact?: boolean;
}) {
  const { t } = useTranslation(extText);
  const { total, busy, needs, failed, waiting, unread } = capsuleCounts(summary, running);
  const workspace = source?.node.kind === "workspace" && (!!source.node.primaryAgentKey || source.node.children.length > 0);
  // A separately pinned main chat can be the only child left to unfold.
  const foldCount = total + (source?.running?.tabCount ?? 0) || source?.node.children.length;
  const chats = workspace ? summary?.totalCount : undefined;
  const details = useCapsulePopover(total ? source : undefined, () => chats
    ? t("workspaceActivityTitle", { n: chats })
    : t("capsuleDetailsTitle", { n: total }));
  if (!foldCount) return null;
  const marks = leadingActivity({ needs_input: needs, failed, attention: unread, running: busy, waiting });
  const showCalendar = !marks && scheduled > 0 && !hideCalendar;
  // Keep the entire disclosure on one surface. Secondary information and
  // totals remain in the detail popover, including suppressed schedules.
  const style = {
    height: Math.max(20, fontSize + 3),
    borderRadius: 10,
    flexDirection: "row", alignItems: "center", alignSelf: "center", gap: 5,
    paddingLeft: 7, paddingRight: 5, flexShrink: 0,
    backgroundColor: workspace && open && !marks && !showCalendar ? "transparent" : p.hover,
  } as const;
  const content = (
    <>
      {marks?.map((mark) => {
        const { bucket, count } = mark;
        if (bucket !== "running" && bucket !== "waiting") {
          return <CountedMark key={bucket} mark={mark} p={p} fontSize={fontSize} showCount={bucket !== "attention"} />;
        }
        const active = bucket === "running";
        return (
          <View key={bucket} style={{ flexDirection: "row", alignItems: "center", gap: 3 }}>
            {active ? <StatusRing color={p.running} hollow /> : <StatusGlyph bucket="waiting" compact p={p} />}
            {active || count > 1 ? (
              <Text numberOfLines={1} style={{ fontSize, lineHeight: fontSize + 3, fontWeight: "500",
                fontVariant: ["tabular-nums"], color: active ? p.running : p.muted }}>{count}</Text>
            ) : null}
          </View>
        );
      })}
      {showCalendar ? <Icon name="CalendarDays" size={13} color={p.muted} /> : null}
      <FoldChevron open={open} size={11} color={p.muted} />
    </>
  );
  if (!onPress) return <View style={style}>{content}</View>;
  const labels = [t(open ? "collapseChildren" : "expandChildren", { n: foldCount })];
  for (const mark of marks ?? []) {
    const status = t(mark.bucket === "needs_input" ? "workspaceWaiting" : mark.bucket === "failed" ? "workspaceFailed" :
      mark.bucket === "attention" ? "filterStatusUnread" : mark.bucket === "running" ? "filterStatusRunning" : "filterStatusWaiting");
    labels.push(t(chats ? "chatActivityCount" : "itemActivityCount", { n: mark.count, status }));
  }
  if (scheduled) labels.push(t("scheduledCount", { n: scheduled }));
  const button = (
    <Pressable
      {...details?.trigger}
      accessibilityRole="button"
      accessibilityLabel={labels.filter(Boolean).join(" · ")}
      accessibilityHint={workspace && total ? t("viewActivity") : undefined}
      aria-expanded={open}
      accessibilityState={{ expanded: open }}
      hitSlop={compact ? 10 : 6}
      onPress={(e) => {
        e.stopPropagation();
        details?.close();
        onPress();
      }}
      style={({ pressed, hovered }: { pressed: boolean; hovered?: boolean }) => ({
        ...style,
        backgroundColor: pressed ? p.pressed : hovered ? p.accentTint : style.backgroundColor,
      })}
    >
      {content}
    </Pressable>
  );
  return details ? <>{button}{details.popover}</> : button;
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
 * The row's trailing hover buttons: the actions of its own menu that the settings turn on, so a
 * button does exactly what the menu item does and is left out where the menu leaves it out or
 * disables it. A top pin has no elbow, so unpinning lives here on its root row.
 */
export function HoverActions({ items, depth, ctx }: { items: readonly ContextMenuItem[]; depth: number; ctx: Ctx }) {
  const enabled = new Set<string>(ctx.settings.hoverActions);
  const byId = new Map(items.map((item) => [item.id, item]));
  const unpin = ctx.pinnedScope && depth === 0 && !ctx.selectionActive ? byId.get("pin") : undefined;
  return (
    <>
      {unpin?.icon === "PinOff" && !unpin.disabled ? (
        <HoverButton icon="PinOff" label={unpin.label} onPress={ctx.guard(unpin.onPress)} ctx={ctx} />
      ) : null}
      {HOVER_ACTIONS.map((id) => {
        if (id === "level-pin") return null;
        const item = byId.get(id);
        if (!item || item.disabled) return null;
        if (!enabled.has(id)) return null;
        return (
          <HoverButton
            key={id}
            icon={HOVER_ICON[id]}
            label={item.label}
            onPress={ctx.guard(item.onPress)}
            ctx={ctx}
          />
        );
      })}
    </>
  );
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
  ctx: Pick<Ctx, "g" | "p">;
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
      <View pointerEvents="none" style={{ transform: [{ translateY: opticalOffset(hovered && hoverIcon ? hoverIcon : icon) }] }}>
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

export function titleStyle(ctx: Pick<Ctx, "p" | "g" | "settings" | "inClosedGroup">, emphasized: boolean, active = false) {
  const muted = ctx.inClosedGroup && !emphasized && !active;
  return {
    flex: 1,
    minWidth: 0,
    color: muted ? ctx.p.muted : ctx.p.foreground,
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

export function FoldGlyph({ open, ctx }: { open: boolean; ctx: Ctx }) {
  return (
    <View style={{ width: 16, height: ctx.g.titleLine, alignItems: "center", justifyContent: "center" }}>
      <FoldChevron open={open} size={14} color={ctx.p.muted} />
    </View>
  );
}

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
