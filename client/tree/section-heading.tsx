import { memo, type ReactNode } from "react";
import { Pressable, Text, View } from "react-native";
import { Icon } from "@getpaseo/plugin/client/ui";
import { useTranslation } from "@getpaseo/plugin/client";
import { sidebarText } from "../sidebar-strings";
import type { HostIcon, SidebarGeometry } from "../../shared/sidebar-settings";
import type { Activity } from "../../shared/workspace-activity";
import type { Palette } from "../look";
import { HostMark, WorkspaceActivityMark } from "../marks";
import { HOST_FONT_FAMILY } from "../web";
import { FoldChevron } from "./fold-chevron";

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

/** Search results always show their host and don't change the saved folds. */
export const HostHeader = memo(function HostHeader({
  hostId, label, icon, online, first, open, activity, onToggle, g, p, compact,
}: {
  hostId: string;
  label: string;
  icon?: HostIcon;
  online: boolean;
  first: boolean;
  open: boolean;
  activity?: Activity;
  onToggle?: (hostId: string) => void;
  g: SidebarGeometry;
  p: Palette;
  compact: boolean;
}) {
  const { t } = useTranslation(sidebarText);
  return (
    <Pressable
      accessibilityRole={onToggle ? "button" : "header"}
      accessibilityLabel={online ? label : label + " · " + t("hostOffline")}
      aria-expanded={onToggle ? open : undefined}
      disabled={!onToggle}
      onPress={onToggle ? () => onToggle(hostId) : undefined}
      style={({ pressed, hovered }: { pressed: boolean; hovered?: boolean }) => ({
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
