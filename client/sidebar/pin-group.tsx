import { memo, useMemo, useRef, useState, type ReactNode } from "react";
import { Pressable, Text, View } from "react-native";
import { useTranslation } from "@getpaseo/plugin/client";
import { Icon } from "@getpaseo/plugin/client/ui";
import { type PinGroupAction } from "../../shared/pin-groups";
import { neighborBefore, pinActivity, type PinItem, type PinSection } from "../../shared/pin-layout";
import { URGENT_BUCKETS, type AgentStatusEntry, type NodeDescendantSummary } from "../../shared/session-status";
import { capSessionNodes, isNodeUrgentForCap, isNodeUnreadForCap, nextSessionBatchLimit, type ActivePath } from "../../shared/sidebar-logic";
import { shareUnchanged } from "../../shared/sidebar-perf";
import { useKeyed, useKeyedStore, type KeyedStore } from "../keyed-store";
import { STATUS_LABEL, StatusGlyph } from "../marks";
import { sidebarText } from "../sidebar-strings";
import type { Ctx } from "../tree/context";
import { DragItem, useDragSource } from "../tree/row";
import { SessionBatchRow } from "../tree/batch-row";
import { ContextMenuArea, type ContextMenuItem } from "./context-menu";
import { extText } from "./ext-strings";
import { PIN_GROUPS } from "./use-sidebar-drag";
import type { PinDialogState } from "./pin-dialog";

interface Activity {
  counts: ReturnType<typeof pinActivity>;
  protectedKeys: ReadonlySet<string>;
}

export function usePinActivity(
  sections: readonly PinSection[],
  statuses: ReadonlyMap<string, AgentStatusEntry>,
  summaries: ReadonlyMap<string, NodeDescendantSummary>,
  active: ActivePath,
) {
  const previous = useRef<ReadonlyMap<string, Activity>>(new Map());
  const next = useMemo(() => {
    const result = new Map<string, Activity>();
    for (const { group, members } of sections) {
      const protectedKeys = new Set<string>();
      for (const { node } of members) {
        if (node.key === active.activeNodeKey || active.ancestorNodes.has(node.key) ||
            isNodeUrgentForCap(node, statuses, summaries) || isNodeUnreadForCap(node, statuses, summaries)) {
          protectedKeys.add(node.key);
        }
      }
      result.set(group.id, { counts: pinActivity(members, statuses), protectedKeys });
    }
    return result;
  }, [sections, statuses, summaries, active]);
  previous.current = shareUnchanged(previous.current, next, (a, b) =>
    URGENT_BUCKETS.every((key) => key === "done" || a.counts[key] === b.counts[key]) &&
    a.protectedKeys.size === b.protectedKeys.size && [...a.protectedKeys].every((k) => b.protectedKeys.has(k)),
  );
  return useKeyedStore(previous.current);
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
  const threshold = ctx.settings.maxVisibleSessions;
  const [limit, setLimit] = useState(0);
  const nodes = useMemo(() => members.map((item) => item.node), [members]);
  const capped = capSessionNodes(nodes, { threshold, limit, isUrgent: (node) => state?.protectedKeys.has(node.key) ?? false });
  const shown = new Set(capped.visible);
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
            <Icon name={group.collapsed ? "ChevronRight" : "ChevronDown"} size={13} color={p.muted} />
            <Text numberOfLines={1} style={{ flexShrink: 1, fontSize: g.titleFontSize, color: p.foreground, fontWeight: "600" }}>
              {group.name}
            </Text>
            <Text style={{ fontSize: g.subFontSize, color: p.muted }}>{members.length}</Text>
            <View style={{ flex: 1 }} />
            {state ? URGENT_BUCKETS.map((bucket) => {
              if (bucket === "done" || !state.counts[bucket]) return null;
              return (
                <View key={bucket} accessible accessibilityLabel={ts(STATUS_LABEL[bucket]) + " " + state.counts[bucket]}
                  style={{ flexDirection: "row", gap: 2, alignItems: "center" }}>
                  <StatusGlyph bucket={bucket} p={p} />
                  <Text style={{ color: p.muted, fontSize: g.subFontSize }}>{state.counts[bucket]}</Text>
                </View>
              );
            }) : null}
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
          {members.map((item) => shown.has(item.node) ? renderMember(item, group.id) : null)}
          {capped.canCollapse || capped.hiddenCount > 0 ? (
            <SessionBatchRow depth={0} ctx={ctx} hiddenCount={capped.hiddenCount} hiddenStatus={capped.hiddenStatus}
              canCollapse={capped.canCollapse} onCollapse={() => setLimit(0)}
              onExpand={() => setLimit(nextSessionBatchLimit(nodes, new Set(capped.visible.map((n) => n.key)), Math.max(threshold, limit), threshold))} />
          ) : null}
        </View>
      ) : null}
    </DragItem>
  );
});
