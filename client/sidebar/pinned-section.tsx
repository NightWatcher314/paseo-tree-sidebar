import { memo, useCallback, useMemo } from "react";
import { Text, View } from "react-native";
import { useTranslation } from "@getpaseo/plugin/client";
import { PINNED_GUTTER } from "../../shared/sidebar-settings";
import type { buildPinLayout, PinItem } from "../../shared/pin-layout";
import { PinGroupBlock, type PinGroupControls } from "./pin-group";
import { pinMembersGroup } from "./use-sidebar-drag";
import { PinnedTreeRow } from "../tree/node";
import { PINNED_GROUP, type Ctx } from "../tree/context";
import { extText } from "./ext-strings";

export const PinnedSection = memo(function PinnedSection({
  layout, ctx, pinnedCtx, activity, showDialog, edit,
}: PinGroupControls & {
  layout: ReturnType<typeof buildPinLayout>;
  pinnedCtx: Ctx;
}) {
  const { t } = useTranslation(extText);
  const { sections, loose } = layout;
  const ids = useMemo(() => sections.map(({ group }) => group.id), [sections]);
  const renderMember = useCallback((item: PinItem, groupId?: string) =>
    <PinMember key={item.key} item={item} groupId={groupId} ctx={ctx} pinnedCtx={pinnedCtx} />, [ctx, pinnedCtx]);
  if (!ctx.settings.showPinnedSection || (!loose.length && !sections.length)) return null;
  return (
    <View style={{ paddingBottom: 6, marginBottom: Math.max(4, ctx.g.projectBlockGap - 2), borderBottomWidth: 1, borderBottomColor: ctx.p.guide }}>
      {sections.map((section) => (
        <PinGroupBlock key={section.group.id} section={section} ids={ids} ctx={ctx} activity={activity}
          showDialog={showDialog} edit={edit} renderMember={renderMember} />
      ))}
      {sections.length && loose.length ? (
        <Text style={{ color: ctx.p.muted, fontSize: ctx.g.subFontSize, paddingHorizontal: 9, paddingVertical: 6 }}>{t("pinGroupLoose")}</Text>
      ) : null}
      {loose.length ? (
        <View style={{ marginLeft: -PINNED_GUTTER }}>
          {loose.map((item) => renderMember(item))}
        </View>
      ) : null}
    </View>
  );
});

const PinMember = memo(function PinMember({ item, groupId, ctx, pinnedCtx }: {
  item: PinItem;
  groupId?: string;
  ctx: Ctx;
  pinnedCtx: Ctx;
}) {
  const pinDrag = useMemo(() => !ctx.compact && !ctx.selectionActive
    ? { ctx, target: { group: groupId ? pinMembersGroup(groupId) : PINNED_GROUP, key: item.key } }
    : undefined, [groupId, item.key, ctx]);
  return <PinnedTreeRow node={item.node} pinDrag={pinDrag} ctx={pinnedCtx} />;
});
