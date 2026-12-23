import { useCallback, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Platform, Pressable, ScrollView, Text, View, type ViewStyle } from "react-native";
import { useTranslation } from "@getpaseo/plugin/client";
import { Icon } from "@getpaseo/plugin/client/ui";
import {
  collectOrderChanges, draftKeys, orderProjects, orderRows,
  type OrderChanges, type OrderDraft, type OrderGroup, type OrderSource, type RowSection,
} from "../../shared/order-draft";
import { mergeVisibleOrder, move } from "../../shared/project-order";
import type { HostIcon } from "../../shared/sidebar-settings";
import { useKeyed } from "../keyed-store";
import type { Palette } from "../look";
import { HostMark, ProviderMark } from "../marks";
import { sidebarText } from "../sidebar-strings";
import { dragItemKey, EMPTY_KEYS } from "../tree/context";
import { SOLID_PIN_SVG } from "../tree/row";
import { orderText } from "./order-strings";
import { useSidebarDrag } from "./use-sidebar-drag";
import type { SidebarSearchIndex } from "./use-sidebar-index";

export type { OrderChanges };
export interface OrderEditorData extends OrderSource {
  searchIndex: Pick<SidebarSearchIndex, "projectMeta" | "rowMeta">;
  /** Present only when there is a saved project order to reset. */
  defaultProjectOrder?: readonly string[];
  activeProjectKey?: string | null;
  hostLabel(hostId: string): string | null;
  hostIcons?: Readonly<Record<string, HostIcon>>;
  /** Saves a new pin order through the sidebar state, apart from the manual project order. */
  setProjectPins?(keys: readonly string[]): void;
}

export interface OrderEditorProps {
  type: OrderChanges["type"];
  p: Palette;
  compact: boolean;
  filtering: boolean;
  manual: boolean;
  data: OrderEditorData;
  onCancel(): void;
  /** Keep the draft only if saving the order itself failed. */
  onCommit(changes: OrderChanges): Promise<boolean>;
}

const PAGE_SIZE = 30;
type Drag = ReturnType<typeof useSidebarDrag>;
type Option = { key: string; label: string };
type ListGroup = OrderGroup & { title: string; host?: string | null; pinned?: boolean };

function MoveRow({ group, index, label, provider, drag, p, compact, disabled, onMove }: {
  group: ListGroup; index: number; label: string; drag: Drag; p: Palette; compact: boolean;
  provider?: string | null;
  disabled: boolean; onMove(delta: -1 | 1): void;
}) {
  const { t } = useTranslation(sidebarText);
  const key = group.keys[index];
  const target = useMemo(() => ({ group: group.id, key }), [group.id, key]);
  const multiple = group.keys.length > 1;
  const draggable = multiple && !compact && !disabled;
  const { register, pressed, dragItemsStore } = drag;
  const registerRow = useCallback((node: View | null) => register(target, "item", node), [register, target]);
  const state = useKeyed(dragItemsStore, draggable ? dragItemKey(target) : "");
  const dy = state?.dy;
  const size = compact ? 38 : 29;
  return (
    <View ref={draggable ? registerRow : undefined}
      onStartShouldSetResponderCapture={draggable ? () => { pressed(target); return false; } : undefined}
      style={{
        flexDirection: "row", gap: 6, alignItems: "center", minHeight: compact ? 42 : 36,
        paddingLeft: 9, paddingRight: 5, borderRadius: 6,
        ...(draggable && Platform.OS === "web" ? { cursor: "grab", userSelect: "none" } as unknown as ViewStyle : null),
        ...(dy != null ? { transform: [{ translateY: dy }], zIndex: 1, backgroundColor: p.accentTint } : null),
      }}>
      {draggable ? <Icon name="GripVertical" size={14} color={p.muted} /> : null}
      {provider === undefined ? null : provider ? <ProviderMark provider={provider} p={p} />
        : <Icon name="Layers" size={15} color={p.muted} />}
      <Text numberOfLines={1} selectable={false} style={{ flex: 1, fontSize: compact ? 14 : 13, color: p.foreground }}>
        {label}
      </Text>
      {multiple ? ([-1, 1] as const).map((delta) => {
        const blocked = disabled || !group.keys[index + delta];
        return (
          <Pressable key={delta} disabled={blocked} accessibilityRole="button"
            accessibilityLabel={t(delta < 0 ? "moveUp" : "moveDown") + " " + label + (provider ? " · " + provider : "")}
            onPress={() => onMove(delta)}
            style={({ pressed, hovered }: { pressed: boolean; hovered?: boolean }) => ({
              width: size, height: size, alignItems: "center", justifyContent: "center", borderRadius: 6,
              backgroundColor: pressed || (!compact && hovered && !blocked) ? p.hover : "transparent",
              opacity: blocked ? 0.35 : 1,
            })}>
            <Icon name={delta < 0 ? "ArrowUp" : "ArrowDown"} size={15} color={p.foreground} />
          </Pressable>
        );
      }) : null}
      {state?.mark ? <View pointerEvents="none" style={{
        position: "absolute", left: 6, right: 6, height: 2, [state.mark]: -1, backgroundColor: p.accent,
      }} /> : null}
    </View>
  );
}

/** Local edits survive switching levels. Opening the editor never mutates either sort mode. */
export function OrderEditor({ type, p, compact, filtering, manual, data, onCancel, onCommit }: OrderEditorProps) {
  const { t } = useTranslation(orderText);
  const { t: ts } = useTranslation(sidebarText);
  const [draft, setDraft] = useState<OrderDraft>(() => new Map());
  const [scope, setScope] = useState(() => data.activeProjectKey ? data.rootOf(data.activeProjectKey) : null);
  const [level, setLevel] = useState<string | null>(null);
  const [picker, setPicker] = useState<"project" | "level" | null>(null);
  const [page, setPage] = useState(0);
  const [saving, setSaving] = useState(false);
  const [failed, setFailed] = useState(false);
  const pending = useRef(false);
  const projectMode = type === "project";
  const [reset, setReset] = useState(false);
  const source = useMemo(() => reset && data.defaultProjectOrder
    ? { ...data, baseOrder: data.defaultProjectOrder } : data, [data, reset]);
  const { projects, groups } = useMemo(() => orderProjects(source), [source]);
  const root = scope && projects.has(scope) ? scope : groups[0]?.keys[0];
  const projectKey = projects.get(root);
  const levels = useMemo(() => {
    if (projectMode || !projectKey) return [];
    const tree = data.originalTree.find((block) => block.projectKey === projectKey);
    return orderRows(data, tree ?? { projectKey, roots: [] });
  }, [data, projectMode, projectKey]);
  const selected = levels.find((entry) => entry.id === level) ?? levels[0];
  const projectName = (id: string, withHost = false) => {
    const meta = data.searchIndex.projectMeta.get(projects.get(id) ?? "");
    const title = meta?.name || meta?.rootPath || id;
    const host = withHost && meta && data.hostLabel(meta.hostId);
    return host ? title + " · " + host : title;
  };
  const rowName = (key: string) => data.searchIndex.rowMeta.get(key)?.title || key;
  const levelName = (entry: RowSection) => entry.parent
    ? t(entry.parent.kind === "workspace" ? "chats" : "children", { name: rowName(entry.parent.key) })
    : entry.kind === "inactive" ? t("inactive") : t("roots");
  const hostTitle = (host: string) => data.hostLabel(host) ?? host;
  const list: ListGroup[] = projectMode ? groups.map((group) => ({
    ...group, keys: draftKeys(group, draft),
    title: group.pinned
      ? group.host ? t("hostPinned", { host: hostTitle(group.host) }) : t("pinnedProjects")
      : group.host ? hostTitle(group.host) : t("projects"),
  })) : selected ? [{
    ...selected, keys: draftKeys(selected, draft),
    title: selected.parent ? rowName(selected.parent.key) : "",
  }] : [];

  // Each host or parent is an independent sibling list. Both gestures go through the
  // same draft operation. A drag contains only the rows mounted on this page.
  const stage = (id: string, keys: readonly string[]) => {
    const group = list.find((g) => g.id === id);
    if (!group || pending.current) return;
    const merged = mergeVisibleOrder(group.keys, keys);
    if (merged) setDraft((prev) => new Map(prev).set(id, merged));
  };
  const drag = useSidebarDrag({
    compact, canDragSessions: !saving && !picker, canDragProjects: false,
    blocks: [], hostOf: data.hostOf, rootOf: data.rootOf, baseOrder: data.baseOrder,
    hiddenRoots: EMPTY_KEYS, order: { save: () => {}, saveNodes: stage },
  });
  const { scroll, frameRef, scrollRef, listResponder } = drag;

  const select = (key: string) => {
    if (picker === "project") {
      setScope(key);
      setLevel(null);
    } else setLevel(key);
    setPicker(null);
    setPage(0);
  };
  const options: Option[] | null = picker === "project"
    ? groups.flatMap((group) => group.keys.map((key) => ({ key, label: projectName(key, true) })))
    : picker === "level" ? levels.map((entry) => ({ key: entry.id, label: levelName(entry) })) : null;
  const count = options?.length ?? list.reduce((n, group) => n + group.keys.length, 0);
  const pages = Math.max(1, Math.ceil(count / PAGE_SIZE));
  const current = Math.min(page, pages - 1);
  const start = current * PAGE_SIZE;
  const scrollKey = JSON.stringify([picker, selected?.id, current]);
  const scrollToMovedRowAtEnd = useRef(false);
  useLayoutEffect(() => { scroll.current.y = 0; }, [scrollKey, scroll]);
  const choose = (kind: "project" | "level", label: string) => (
    <Pressable accessibilityRole="button" accessibilityLabel={t(kind) + " · " + label}
      accessibilityState={{ expanded: picker === kind }} disabled={saving}
      onPress={() => { setPicker(picker === kind ? null : kind); setPage(0); }}
      style={{ flex: 1, minWidth: 0, minHeight: compact ? 40 : 32, borderRadius: 7, paddingHorizontal: 8,
        flexDirection: "row", alignItems: "center", gap: 5, borderWidth: 1, borderColor: picker === kind ? p.accent : p.guide }}>
      <Text numberOfLines={1} style={{ flex: 1, fontSize: 13, color: p.foreground }}>{label}</Text>
      <Icon name={picker === kind ? "ChevronUp" : "ChevronDown"} size={14} color={p.muted} />
    </Pressable>
  );
  const finish = async () => {
    if (pending.current) return;
    pending.current = true;
    setSaving(true);
    setFailed(false);
    try {
      // Restoring the default clears the saved manual order. Pins keep their own draft.
      const collected = collectOrderChanges(source, type, draft);
      const changes: OrderChanges = reset && !unpinnedDraft && collected.type === "project"
        ? { ...collected, order: [] } : collected;
      if (await onCommit(changes)) return;
    } catch {
      // Keep the same draft and scope for retry.
    }
    pending.current = false;
    setSaving(false);
    setFailed(true);
  };
  const pinnedGroups = new Set(groups.filter((group) => group.pinned).map((group) => group.id));
  const unpinnedDraft = [...draft.keys()].some((id) => !pinnedGroups.has(id));
  const note = { color: p.muted, fontSize: 12, lineHeight: 18, marginHorizontal: 8, marginVertical: 5 };
  let offset = 0;
  return (
    <View style={{ flexShrink: 1, minHeight: 0 }}>
      <View ref={frameRef} style={{ flexShrink: 1, minHeight: 0 }} {...(compact || picker ? undefined : listResponder)}>
        <ScrollView key={scrollKey} ref={scrollRef}
          style={{ flexShrink: 1 }} contentContainerStyle={{ paddingHorizontal: 2, paddingTop: 2, paddingBottom: 8 }}
          scrollEventThrottle={compact ? undefined : 16}
          onScroll={compact ? undefined : (e) => { scroll.current.y = e.nativeEvent.contentOffset.y; }}
          onContentSizeChange={(_w, h) => {
            scroll.current.content = h;
            if (scrollToMovedRowAtEnd.current) {
              scrollToMovedRowAtEnd.current = false;
              scrollRef.current?.scrollToEnd({ animated: false });
            }
          }}>
          {filtering ? <Text style={note}>{t("filtered")}</Text> : null}
          {!manual ? <Text style={note}>{t(projectMode ? "manualProjects" : "manualRows")}</Text> : null}
          {projectMode && data.defaultProjectOrder ? (
            // Only the manual order of unpinned projects is restored. Pins and their draft stay.
            <Pressable testID="sidebar-reset-project-order" accessibilityRole="button" disabled={saving || (reset && !unpinnedDraft)}
              onPress={() => {
                setDraft((prev) => new Map([...prev].filter(([id]) => pinnedGroups.has(id))));
                setReset(true); setPage(0); setFailed(false);
              }}
              style={{ flexDirection: "row", gap: 6, alignItems: "center", minHeight: compact ? 40 : 31,
                alignSelf: "flex-start", paddingHorizontal: 8, opacity: reset && !unpinnedDraft ? 0.55 : 1 }}>
              <Icon name="RotateCcw" size={14} color={p.accentText} />
              <Text style={{ color: p.accentText, fontSize: 13 }}>{ts("resetOrder")}</Text>
            </Pressable>
          ) : null}
          {!projectMode && root ? (
            <View style={{ flexDirection: "row", gap: 6, paddingVertical: 6, paddingHorizontal: 7 }}>
              {choose("project", projectName(root))}
              {levels.length > 1 || picker === "level" ? choose("level", levelName(selected)) : null}
            </View>
          ) : null}
          {options ? options.slice(start, start + PAGE_SIZE).map(({ key, label }) => {
            const active = key === (picker === "project" ? root : selected?.id);
            return (
              <Pressable key={key} accessibilityRole="button" accessibilityState={{ selected: active }} disabled={saving}
                onPress={() => select(key)} style={{ minHeight: compact ? 42 : 36, paddingHorizontal: 9,
                  flexDirection: "row", alignItems: "center", borderRadius: 6, backgroundColor: active ? p.accentTint : undefined }}>
                <Text numberOfLines={2} style={{ flex: 1, fontSize: 13, color: active ? p.accentText : p.foreground }}>{label}</Text>
                {active ? <Icon name="Check" size={14} color={p.accentText} /> : null}
              </Pressable>
            );
          }) : list.map((group) => {
            const from = Math.max(0, start - offset);
            const to = Math.min(group.keys.length, start + PAGE_SIZE - offset);
            const base = offset;
            offset += group.keys.length;
            if (to <= from) return null;
            return (
              <View key={group.id} style={{ paddingTop: 6, paddingBottom: 4, borderColor: p.guide, borderTopWidth: base > start ? 1 : 0 }}>
                {group.title ? <View style={{ flexDirection: "row", alignItems: "center", gap: 7, minHeight: 28, paddingHorizontal: 8 }}>
                  {group.pinned ? <Icon icon={{ svg: SOLID_PIN_SVG }} size={12} color={p.accent} />
                    : group.host ? <HostMark name={data.hostIcons?.[group.host]} size={14} p={p} /> : null}
                  <Text numberOfLines={1} style={{ flex: 1, fontSize: 12, fontWeight: "500", color: p.muted }}>{group.title}</Text>
                </View> : null}
                {group.keys.slice(from, to).map((key, i) => (
                  <MoveRow key={key} group={group} index={from + i} drag={drag} compact={compact} p={p} disabled={saving}
                    provider={projectMode ? undefined : data.searchIndex.rowMeta.get(key)?.provider ?? null}
                    label={projectMode ? projectName(key, !group.host) : rowName(key)} onMove={(delta) => {
                      stage(group.id, move(group.keys, [], key, delta));
                      const nextPage = Math.floor((base + from + i + delta) / PAGE_SIZE);
                      scrollToMovedRowAtEnd.current = nextPage < current;
                      setPage(nextPage);
                    }} />
                ))}
              </View>
            );
          })}
          {!count ? <Text style={note}>{t("empty")}</Text> : null}
        </ScrollView>
      </View>
      {failed ? <Text accessibilityRole="alert" style={[note, { color: p.danger }]}>{t("failed")}</Text> : null}
      <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center", paddingHorizontal: 7,
        paddingTop: 10, paddingBottom: 4, borderTopWidth: 1, borderColor: p.guide }}>
        <Pressable accessibilityRole="button" disabled={saving} onPress={onCancel}
          style={{ minHeight: compact ? 40 : 32, paddingHorizontal: 13, justifyContent: "center" }}>
          <Text style={{ fontSize: 13, color: p.foreground }}>{ts("cancel")}</Text>
        </Pressable>
        {pages > 1 ? (
          <View style={{ flexDirection: "row", alignItems: "center" }}>
            <Pressable accessibilityRole="button" accessibilityLabel={t("previous")} disabled={!current}
              onPress={() => setPage(current - 1)} style={{ padding: 8, opacity: current ? 1 : 0.35 }}>
              <Icon name="ChevronLeft" size={15} color={p.muted} />
            </Pressable>
            <Text style={{ color: p.muted, fontSize: 12 }}>{current + 1}/{pages}</Text>
            <Pressable accessibilityRole="button" accessibilityLabel={t("next")} disabled={current === pages - 1}
              onPress={() => setPage(current + 1)} style={{ padding: 8, opacity: current < pages - 1 ? 1 : 0.35 }}>
              <Icon name="ChevronRight" size={15} color={p.muted} />
            </Pressable>
          </View>
        ) : null}
        <Pressable accessibilityRole="button" disabled={saving} onPress={finish}
          style={{ minHeight: compact ? 40 : 32, minWidth: 71, borderRadius: 7, justifyContent: "center",
            alignItems: "center", paddingHorizontal: 13, backgroundColor: p.accent, opacity: saving ? 0.6 : 1 }}>
          <Text style={{ fontSize: 13, color: p.accentForeground }}>{ts("done")}</Text>
        </Pressable>
      </View>
    </View>
  );
}
