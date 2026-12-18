import { Pressable, Text } from "react-native";
import { useTranslation } from "@getpaseo/plugin/client";
import { Icon } from "@getpaseo/plugin/client/ui";
import { closedArchiveKeys, type ClosedPartition } from "../../shared/closed-sessions";
import type { ContextMenuItem } from "../sidebar/context-menu";
import { extText } from "../sidebar/ext-strings";
import { DAY_MS, type Ctx } from "./context";
import { Glyph, Row, titleStyle } from "./row";

export function ClosedGroupRow({
  parentKey,
  groupKey,
  partition,
  depth,
  open,
  ctx,
}: {
  parentKey: string;
  groupKey: string;
  partition: ClosedPartition;
  depth: number;
  open: boolean;
  ctx: Ctx;
}) {
  const { p, g } = ctx;
  const { t } = useTranslation(extText);
  const label = t("closedGroup", { n: partition.closed.length });

  // Compute the cutoffs when the menu opens. Choosing a range opens the batch confirmation.
  const showRanges = (x: number, y: number) => {
    const now = Date.now();
    const items = [1, 7, 30, 0].map((days): ContextMenuItem => {
      const beforeMs = days ? now - days * DAY_MS : undefined;
      const keys = closedArchiveKeys(partition, beforeMs);
      const n = keys.length;
      return {
        id: `archive-closed-${days || "all"}`,
        label: days === 0 ? t("closedArchiveAll", { n }) : days === 1 ? t("closedArchiveDay", { n }) : t("closedArchiveDays", { days, n }),
        icon: "Archive",
        disabled: !n,
        separatorBefore: days === 0,
        onPress: () => ctx.archiveClosedRows(keys, parentKey, beforeMs),
      };
    });
    ctx.openContextMenu(
      t("closedArchive"),
      x,
      y,
      items,
      <Text style={{ color: p.muted, fontSize: g.subFontSize ?? 11 }}>{t("closedArchiveHint")}</Text>,
      true,
    );
  };
  const canArchive = !ctx.selectionActive && partition.closed.some(child => child.kind !== "workspace" || !child.shortcut);
  return (
    <Row
      depth={depth}
      active={false}
      expanded={open}
      label={label}
      onPress={() => ctx.toggleGroup(groupKey)}
      onLongPress={canArchive ? () => showRanges(16, 16) : undefined}
      onContextMenu={canArchive ? showRanges : undefined}
      ctx={ctx}
    >
      {(hovered) => (
        <>
          <Glyph name={open ? "ChevronDown" : "ChevronRight"} ctx={ctx} />
          <Text numberOfLines={1} style={{ ...titleStyle(ctx, hovered), color: hovered ? p.foreground : p.muted }}>
            {label}
          </Text>
          {canArchive && (hovered || ctx.compact) ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={t("closedArchive")}
              hitSlop={6}
              onPress={(event) => {
                event.stopPropagation();
                const { pageX, pageY } = event.nativeEvent;
                ctx.guard(showRanges)(pageX, pageY);
              }}
              style={({ pressed }) => ({
                width: 20, height: g.titleLine, borderRadius: 5, alignItems: "center", justifyContent: "center",
                backgroundColor: pressed ? p.pressed : "transparent",
              })}
            >
              <Icon name="Archive" size={13} color={p.muted} />
            </Pressable>
          ) : null}
        </>
      )}
    </Row>
  );
}
