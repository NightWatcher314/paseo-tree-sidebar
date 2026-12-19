import { memo, useMemo, type ReactNode } from "react";
import { Pressable, Text, View } from "react-native";
import { useTranslation } from "@getpaseo/plugin/client";
import { Icon } from "@getpaseo/plugin/client/ui";
import { type PinGroupAction } from "../../shared/pin-groups";
import { neighborBefore, pinActivity, type PinItem, type PinSection } from "../../shared/pin-layout";
import { leadingActivity, sameActivity, type Activity } from "../../shared/workspace-activity";
import { useKeyed, useKeyedStore, type KeyedStore } from "../keyed-store";
import { WorkspaceActivityMark } from "../marks";
import { sidebarText } from "../sidebar-strings";
import type { Ctx } from "../tree/context";
import { DragItem, useDragSource } from "../tree/row";
import { SessionBatchRow } from "../tree/batch-row";
import { ContextMenuArea, type ContextMenuItem } from "./context-menu";
import { extText } from "./ext-strings";
import { PIN_GROUPS } from "./use-sidebar-drag";
import type { PinDialogState } from "./pin-dialog";
import { FoldChevron } from "../tree/fold-chevron";

export function usePinActivity(
  sections: readonly PinSection[],
  statuses: ReadonlyMap<string, Activity>,
) {
  const marks = useMemo(() => {
    const result = new Map<string, Activity>();
    for (const { group, members } of sections) {
      const activity = leadingActivity(pinActivity(members, statuses));
      if (activity) result.set(group.id, activity);
    }
    return result;
  }, [sections, statuses]);
  return useKeyedStore(marks, sameActivity);
}

export interface PinGroupControls {
  ctx: Ctx;
  activity: KeyedStore<Activity>;
  edit(action: PinGroupAction): void;
  showDialog(dialog: PinDialogState): void;
}

export const PinGroupBlock = memo(function PinGroupBlock({
  section, ids, activity, edit, showDialog, ctx, renderMember,
}: PinGroupControls & {
  section: PinSection;
  ids: readonly string[];
  renderMember(item: PinItem, groupId: string): ReactNode;
}) {
  const { p, g, compact } = ctx;
  const { group, members } = section;
  const { t } = useTranslation(extText);
  const { t: ts } = useTranslation(sidebarText);
  const target = useMemo(() => ({ group: PIN_GROUPS, key: group.id }), [group.id]);
  const source = useDragSource(ctx.selectionActive ? null : target, ctx);
  const state = useKeyed(activity, group.id);
  const batchKey = `pins:${group.id}`;
  const nodes = useMemo(() => members.map((item) => item.node), [members]);
  const capped = useKeyed(ctx.groupCaps, batchKey);
  const shown = new Set((capped?.visible ?? nodes).map((n) => n.key));
  const menu = (x: number, y: number) => {
    const items: ContextMenuItem[] = [
      { id: "create", label: t("pinGroupCreate"), icon: "FolderPlus", onPress: () => showDialog({ kind: "create" }) },
      { id: "rename", label: t("pinGroupRename"), icon: "Pencil", onPress: () => showDialog({ kind: "rename", group }) },
    ];
    for (const direction of [-1, 1] as const) {
      const beforeId = neighborBefore(ids, group.id, direction);
      if (beforeId === undefined) continue;
      items.push({
        id: direction < 0 ? "up" : "down", label: ts(direction < 0 ? "moveUp" : "moveDown"),
        icon: direction < 0 ? "ArrowUp" : "ArrowDown",
        onPress: () => edit({ type: "move-group", id: group.id, beforeId }),
      });
    }
    items.push({
      id: "delete", label: t("pinGroupDelete"), icon: "FolderMinus", separatorBefore: true,
      onPress: () => showDialog({ kind: "delete", group }),
    });
    ctx.openContextMenu(group.name, x, y, items);
  };
  return (
    <DragItem target={target} ctx={ctx} inset={4}>
      <ContextMenuArea onContextMenu={menu}>
        <View {...source} style={{ flexDirection: "row", alignItems: "center" }}>
          <Pressable accessibilityRole="button" accessibilityState={{ expanded: !group.collapsed }}
            onPress={ctx.guard(() => edit({ type: "toggle", id: group.id }))}
            onLongPress={compact ? () => menu(16, 16) : undefined}
            style={({ pressed }) => ({
              flex: 1, flexDirection: "row", alignItems: "center", gap: 6, paddingHorizontal: 7,
              minHeight: Math.max(30, g.rowMinHeight), borderRadius: 7, backgroundColor: pressed ? p.pressed : "transparent",
            })}>
            <FoldChevron open={!group.collapsed} size={13} color={p.muted} />
            <Text numberOfLines={1} style={{ flexShrink: 1, fontSize: g.titleFontSize, color: p.foreground, fontWeight: "600" }}>
              {group.name}
            </Text>
            <Text style={{ fontSize: g.subFontSize, color: p.muted }}>{members.length}</Text>
            <View style={{ flex: 1 }} />
            {state ? <WorkspaceActivityMark activity={state} p={p} /> : null}
          </Pressable>
          <Pressable accessibilityRole="button" accessibilityLabel={t("pinGroupOptions")} hitSlop={5}
            onPress={ctx.guard((event) => menu(event.nativeEvent.pageX, event.nativeEvent.pageY))}
            style={{ width: 28, height: 28, alignItems: "center", justifyContent: "center" }}>
            <Icon name="Ellipsis" size={15} color={p.muted} />
          </Pressable>
        </View>
      </ContextMenuArea>
      {!group.collapsed ? (
        <View style={{ marginLeft: 12, paddingLeft: 2, borderLeftWidth: 1, borderColor: p.guide }}>
          {!members.length ? <Text style={{ padding: 8, fontSize: g.subFontSize, color: p.muted }}>{t("pinGroupEmpty")}</Text> : null}
          {members.map((item) => shown.has(item.node.key) ? renderMember(item, group.id) : null)}
          {capped && (capped.canCollapse || capped.hiddenCount > 0) ? (
            <SessionBatchRow depth={0} ctx={ctx} hiddenCount={capped.hiddenCount} hiddenStatus={capped.hiddenStatus}
              canCollapse={capped.canCollapse} onCollapse={() => ctx.collapseGroupBatch(batchKey)}
              onExpand={() => ctx.expandGroupBatch(batchKey, nodes, shown)} />
          ) : null}
        </View>
      ) : null}
    </DragItem>
  );
});
