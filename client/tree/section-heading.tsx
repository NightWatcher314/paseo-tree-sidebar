import { memo, useState, type ReactNode } from "react";
import { Pressable, Text, View } from "react-native";
import { Icon } from "@getpaseo/plugin/client/ui";
import { useTranslation } from "@getpaseo/plugin/client";
import { sidebarText } from "../sidebar-strings";
import type { BandIndex } from "../../shared/ordered-list";
import type { HostIcon, SidebarGeometry } from "../../shared/sidebar-settings";
import type { Activity } from "../../shared/workspace-activity";
import { useKeyed, type KeyedStore } from "../keyed-store";
import type { Palette } from "../look";
import { HostMark, WorkspaceActivityMark } from "../marks";
import { ContextMenuArea, type ContextMenuItem } from "../sidebar/context-menu";
import { extText } from "../sidebar/ext-strings";
import { HOST_FONT_FAMILY } from "../web";
import type { Ctx, DragTarget } from "./context";
import { FoldChevron } from "./fold-chevron";
import { SOLID_PIN_SVG, useDragSource } from "./row";

const HOST_ICON_BUMP = 2;
export const headingIconSize = (g: SidebarGeometry) => Math.max(14, Math.min(20, g.titleFontSize + 2));

/** A single leading slot keeps the project icon on the tree rail, even with large type. */
export function SectionHeading({
  label, icon, open, color, g, p, host = false,
}: {
  label: string;
  icon?: ReactNode;
  open?: boolean;
  color: string;
  g: SidebarGeometry;
  p: Palette;
  host?: boolean;
}) {
  const chevron = open === undefined ? null : (
    <FoldChevron open={open} size={14} color={p.muted} />
  );
  return (
    <>
      <View style={{ width: 16, height: g.titleLine, alignItems: "center", justifyContent: "center" }}>
        {icon ?? chevron}
      </View>
      <Text numberOfLines={1} selectable={false} style={{
        flexShrink: 1, minWidth: 0, color, fontSize: g.titleFontSize, lineHeight: g.titleLine,
        fontFamily: host ? HOST_FONT_FAMILY : undefined, fontWeight: host ? "500" : "600", textAlign: "left",
      }}>
        {label}
      </Text>
      {icon ? chevron : null}
    </>
  );
}

/**
 * The pin after a heading title. Desktop shows a solid pin once pinned and an outline pin on
 * hover; the glyph changes under a steady target. Without `onPress` only a pinned mark shows.
 */
export function HeadingPin({ pinned, hovered, label, onPress, g, p }: {
  pinned: boolean;
  hovered: boolean;
  label: string;
  onPress?: () => void;
  g: SidebarGeometry;
  p: Palette;
}) {
  if (!onPress) {
    return pinned ? (
      <View pointerEvents="none">
        <Icon icon={{ svg: SOLID_PIN_SVG }} size={12} color={p.accent} />
      </View>
    ) : null;
  }
  if (!pinned && !hovered) return null;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ selected: pinned }}
      hitSlop={4}
      onPress={(e) => { e?.stopPropagation?.(); onPress(); }}
      style={({ pressed, hovered: over }: { pressed: boolean; hovered?: boolean }) => ({
        width: 20, height: g.titleLine, borderRadius: 5, alignItems: "center", justifyContent: "center",
        backgroundColor: pressed || over ? p.pressed : "transparent",
      })}
    >
      {({ hovered: over }: { pressed: boolean; hovered?: boolean }) => (
        // Keep the pointer target stable while the glyph changes.
        <View pointerEvents="none">
          {pinned && !over ? <Icon icon={{ svg: SOLID_PIN_SVG }} size={12} color={p.accent} />
            : <Icon name={pinned ? "PinOff" : "Pin"} size={12} color={pinned || over ? p.foreground : p.muted} />}
        </View>
      )}
    </Pressable>
  );
}

/** Search results always show their host and don't change the saved folds. */
export const HostHeader = memo(function HostHeader({
  hostId, label, icon, online, first, open, activity, onToggle, pinned = false, pinLabel = "", onTogglePin, onLongPress, g, p, compact,
}: {
  hostId: string;
  label: string;
  icon?: HostIcon;
  online: boolean;
  first: boolean;
  open: boolean;
  activity?: Activity;
  onToggle?: (hostId: string) => void;
  pinned?: boolean;
  pinLabel?: string;
  /** Absent on compact layouts, in selection mode and during search: a pinned host then shows a mark. */
  onTogglePin?: () => void;
  onLongPress?: () => void;
  g: SidebarGeometry;
  p: Palette;
  compact: boolean;
}) {
  const { t } = useTranslation(sidebarText);
  const [hovered, setHovered] = useState(false);
  return (
    <Pressable
      accessibilityRole={onToggle ? "button" : "header"}
      accessibilityLabel={online ? label : label + " · " + t("hostOffline")}
      aria-expanded={onToggle ? open : undefined}
      disabled={!onToggle && !onLongPress}
      onPress={onToggle ? () => onToggle(hostId) : undefined}
      onLongPress={onLongPress}
      onHoverIn={compact ? undefined : () => setHovered(true)}
      onHoverOut={compact ? undefined : () => setHovered(false)}
      style={({ pressed }: { pressed: boolean }) => ({
        flexDirection: "row", alignItems: "center", gap: 6,
        minHeight: g.rowMinHeight, paddingLeft: g.outerX - 8, paddingRight: 10,
        marginTop: first ? 0 : g.projectGapBelow, borderRadius: 7,
        backgroundColor: pressed ? p.pressed : !compact && hovered && onToggle ? p.hover : "transparent",
        opacity: online ? 1 : 0.6,
      })}
    >
      <SectionHeading
        host
        label={label}
        icon={<HostMark name={icon} size={headingIconSize(g) + HOST_ICON_BUMP} p={p} />}
        open={onToggle ? open : undefined}
        color={p.foreground}
        g={g} p={p}
      />
      <HeadingPin pinned={pinned} hovered={hovered} label={pinLabel} onPress={onTogglePin} g={g} p={p} />
      {!online ? (
        <View style={{ marginLeft: "auto" }}>
          <Icon name="WifiOff" size={14} color={p.muted} />
        </View>
      ) : activity ? (
        <View style={{ marginLeft: "auto" }}>
          <WorkspaceActivityMark activity={activity} p={p} />
        </View>
      ) : null}
    </Pressable>
  );
});

const DEFAULT_INDEX: BandIndex = { index: 0, last: 0 };

/**
 * A host header in the sidebar. It drags its whole section; pinned hosts lead and move among
 * themselves, as pinned projects do. Its menu folds, pins and moves the host.
 */
export const HostSectionHeader = memo(function HostSectionHeader({
  hostId, label, icon, online, first, open, activity, onToggle, pinned, onTogglePin, onMove, index, dragTarget, ctx,
}: {
  hostId: string;
  label: string;
  icon?: HostIcon;
  online: boolean;
  first: boolean;
  open: boolean;
  activity?: Activity;
  /** Absent during search. */
  onToggle?: (hostId: string) => void;
  pinned: boolean;
  /** Absent during search. */
  onTogglePin?: (hostId: string) => void;
  /** Present while the host's band can be reordered. */
  onMove?: (hostId: string, delta: -1 | 1) => void;
  /** Each host's place in its band. */
  index: KeyedStore<BandIndex>;
  dragTarget: DragTarget | null;
  ctx: Ctx;
}) {
  const { t } = useTranslation(sidebarText);
  const { t: te } = useTranslation(extText);
  const dragSource = useDragSource(dragTarget, ctx);
  const { index: at, last } = useKeyed(index, onMove ? hostId : "") ?? DEFAULT_INDEX;
  const pinLabel = pinned ? t("unpinHost") : t("pinHost");
  const togglePin = onTogglePin ? () => onTogglePin(hostId) : undefined;
  const menu = (): ContextMenuItem[] => [
    ...(onToggle ? [{
      id: "toggle-host", label: open ? te("collapse") : te("expand"), icon: open ? "ChevronUp" : "ChevronDown",
      onPress: () => onToggle(hostId),
    }] : []),
    ...(togglePin ? [{ id: "toggle-host-pin", label: pinLabel, icon: pinned ? "PinOff" : "Pin", onPress: togglePin }] : []),
    ...(onMove && !ctx.selectionActive ? [
      { id: "move-up", label: t("moveUp"), icon: "ArrowUp", separatorBefore: true, disabled: at === 0, onPress: () => onMove(hostId, -1) },
      { id: "move-down", label: t("moveDown"), icon: "ArrowDown", disabled: at >= last, onPress: () => onMove(hostId, 1) },
    ] : []),
  ];
  const openMenu = (x: number, y: number) => ctx.openContextMenu(label, x, y, menu());
  const usable = !!(onToggle || togglePin);
  return (
    <ContextMenuArea onContextMenu={usable ? openMenu : undefined}>
      <View {...dragSource}>
        <HostHeader
          hostId={hostId} label={label} icon={icon} online={online} first={first} open={open} activity={activity}
          onToggle={onToggle ? ctx.guard(onToggle) : undefined}
          pinned={pinned} pinLabel={pinLabel}
          onTogglePin={togglePin && !ctx.compact && !ctx.selectionActive ? ctx.guard(togglePin) : undefined}
          onLongPress={ctx.compact && usable ? () => openMenu(16, 16) : undefined}
          g={ctx.g} p={ctx.p} compact={ctx.compact}
        />
      </View>
    </ContextMenuArea>
  );
});
