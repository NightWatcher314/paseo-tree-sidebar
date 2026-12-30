// Fold control row for per-group session caps: expands by one batch or collapses back to threshold.
import { Pressable, Text, View } from "react-native";
import { useTranslation } from "@getpaseo/plugin/client";
import { Icon } from "@getpaseo/plugin/client/ui";
import type { HiddenStatusSummary } from "../../shared/sidebar-logic";
import { extText } from "../sidebar/ext-strings";
import { type Ctx } from "./context";
import { Row, titleStyle } from "./row";

export function SessionBatchRow({
  hiddenCount,
  canCollapse,
  hiddenStatus,
  depth,
  projectLevel,
  onExpand,
  onCollapse,
  ctx,
}: {
  hiddenCount: number;
  canCollapse: boolean;
  hiddenStatus: HiddenStatusSummary;
  depth: number;
  projectLevel?: boolean;
  onExpand(): void;
  onCollapse(): void;
  ctx: Ctx;
}) {
  const { p, g } = ctx;
  const { t } = useTranslation(extText);
  const hasHidden = hiddenCount > 0;
  const label = hasHidden ? t("sessionsMore", { n: hiddenCount }) : t("sessionsShowLess");

  return (
    <Row
      depth={depth}
      projectLevel={projectLevel}
      active={false}
      label={label}
      onPress={hasHidden ? onExpand : onCollapse}
      ctx={ctx}
    >
      {(hovered) => (
        <>
          <View style={{ width: 16, height: g.titleLine, alignItems: "center", justifyContent: "center" }}>
            <Icon name={hasHidden ? "Ellipsis" : "ChevronUp"} size={13} color={hovered ? p.foreground : p.muted} />
          </View>
          <Text
            numberOfLines={1}
            style={{
              ...titleStyle(ctx, hovered),
              fontSize: g.titleFontSize - 1,
              color: hovered ? p.foreground : p.muted,
            }}
          >
            {label}
          </Text>
          {hasHidden && hiddenStatus.waitingCount > 0 ? (
            <Text style={{ fontSize: g.subFontSize ?? 11, color: p.warning, fontVariant: ["tabular-nums"] }}>
              {t("sessionsHiddenWaiting", { n: hiddenStatus.waitingCount })}
            </Text>
          ) : null}
          {hasHidden && hiddenStatus.failedCount > 0 ? (
            <Text style={{ fontSize: g.subFontSize ?? 11, color: p.danger, fontVariant: ["tabular-nums"] }}>
              {t("sessionsHiddenFailed", { n: hiddenStatus.failedCount })}
            </Text>
          ) : null}
          {hasHidden && hiddenStatus.unreadCount > 0 ? (
            <Text style={{ fontSize: g.subFontSize ?? 11, color: p.accent, fontVariant: ["tabular-nums"] }}>
              {t("sessionsHiddenUnread", { n: hiddenStatus.unreadCount })}
            </Text>
          ) : null}
          {hasHidden && canCollapse ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={t("sessionsShowLess")}
              hitSlop={6}
              onPress={(e) => {
                e.stopPropagation();
                ctx.guard(onCollapse)();
              }}
              style={({ pressed }) => ({
                paddingHorizontal: 6,
                paddingVertical: 1,
                borderRadius: 5,
                backgroundColor: pressed ? p.pressed : p.hover,
              })}
            >
              <Text style={{ fontSize: g.subFontSize ?? 11, color: p.muted }}>{t("sessionsShowLess")}</Text>
            </Pressable>
          ) : null}
        </>
      )}
    </Row>
  );
}
