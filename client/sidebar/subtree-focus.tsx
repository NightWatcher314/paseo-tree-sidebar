import { useCallback, useEffect, useMemo, useRef, useState, type RefObject } from "react";
import { Pressable, Text, View, type ScrollView } from "react-native";
import { useTranslation, type AgentRef } from "@getpaseo/plugin/client";
import { Icon } from "@getpaseo/plugin/client/ui";
import type { FocusFrame } from "../../shared/subtree-focus";
import { EMPTY_SIDEBAR_FILTER, type SidebarFilter } from "../../shared/sidebar-logic";
import { isNodeExplicitlyOpen, isGroupOpen, setNodeOpenState, toggleNodeOpenState, toggleGroupOpen, type SidebarCollapseState } from "../../shared/sidebar-state";
import type { ProjectTree } from "../../shared/tree";
import type { SidebarCollapseController } from "./use-sidebar-prefs";
import { defaultFrameScheduler } from "../row-navigation";
import { markToggle } from "../tree/reveal";
import type { Palette } from "../look";
import { extText } from "./ext-strings";
import { FocusCreateChild } from "./focus-create-child";

/** Each focus frame owns its fold overrides. Pins continue to go through the shared controller. */
export function useSubtreeFocus(saved: SidebarCollapseController, defaultClosed: boolean) {
  const [stack, setStack] = useState<readonly FocusFrame[]>([]);
  const current = stack.at(-1);
  const modify = useCallback((change: (state: SidebarCollapseState) => SidebarCollapseState) => {
    markToggle();
    setStack((frames) => {
      const top = frames.at(-1);
      return top ? [...frames.slice(0, -1), { ...top, folds: change(top.folds) }] : frames;
    });
  }, []);
  const collapse = useMemo<SidebarCollapseController>(() => {
    if (!current) return saved;
    const state = { ...saved.state, expandedNodes: current.folds.expandedNodes, collapsedNodes: current.folds.collapsedNodes };
    return {
      ...saved, state,
      isProjectOpen: () => true,
      isNodeOpen: (key, children) => isNodeExplicitlyOpen(key, children, state, defaultClosed),
      isGroupOpen: (key) => isGroupOpen(key, state),
      toggleNode: (key, children) => modify((prev) => toggleNodeOpenState(prev, key, children, defaultClosed)),
      setNodeOpen: (key, open) => modify((prev) => setNodeOpenState(prev, key, open, defaultClosed)),
      toggleGroup: (key) => modify((prev) => toggleGroupOpen(prev, key)),
    };
  }, [current, saved, defaultClosed, modify]);
  return { stack, current, collapse, setStack, defaultClosed };
}

export function useFocusNavigation(
  focus: ReturnType<typeof useSubtreeFocus>,
  blocks: readonly ProjectTree[],
  options: {
    scroll: { current: { y: number } };
    scrollRef: RefObject<ScrollView | null>;
    filter: SidebarFilter;
    limits: ReadonlyMap<string, number>;
    restore(filter: SidebarFilter, limits: ReadonlyMap<string, number>): void;
  },
) {
  const latest = useRef({ focus, options });
  latest.current = { focus, options };
  const pendingOffset = useRef<number | null>(null);
  const enter = useCallback((key: string, label: string) => {
    const { focus, options } = latest.current;
    if (focus.current?.key === key) return;
    const frame: FocusFrame = {
      key, label,
      folds: setNodeOpenState(focus.collapse.state, key, true, focus.defaultClosed),
      previous: { offset: options.scroll.current.y, filter: options.filter, limits: options.limits },
    };
    pendingOffset.current = 0;
    focus.setStack([...focus.stack, frame]);
    options.restore(EMPTY_SIDEBAR_FILTER, new Map());
  }, []);
  const back = useCallback((depth: number) => {
    const { focus, options } = latest.current;
    const target = focus.stack[depth]?.previous;
    if (!target) return;
    pendingOffset.current = target.offset;
    focus.setStack(focus.stack.slice(0, depth));
    options.restore(target.filter, target.limits);
  }, []);
  const key = focus.current?.key;
  useEffect(() => {
    if (key && !blocks.length) back(focus.stack.length - 1);
  }, [key, blocks.length, focus.stack.length, back]);
  useEffect(() => {
    if (pendingOffset.current === null) return;
    const restore = () => {
      const y = pendingOffset.current;
      if (y === null) return;
      pendingOffset.current = null;
      const { options } = latest.current;
      options.scroll.current.y = y;
      options.scrollRef.current?.scrollTo({ y, animated: false });
    };
    const scheduler = defaultFrameScheduler();
    if (!scheduler) return restore();
    const frame = scheduler.schedule(restore);
    return () => scheduler.cancel(frame);
  }, [key]);
  return { enter, back };
}

export function FocusBar({ stack, back, parent, onCreated, p }: {
  stack: readonly FocusFrame[];
  back(depth: number): void;
  parent?: AgentRef;
  onCreated(ref: AgentRef): void;
  p: Palette;
}) {
  const { t } = useTranslation(extText);
  const current = stack.at(-1)!;
  const previous = stack.at(-2);
  return (
    <View style={{ flexDirection: "row", alignItems: "center", gap: 6, paddingHorizontal: 10, minHeight: 38, borderBottomWidth: 1, borderColor: p.guide }}>
      <Pressable accessibilityRole="button" accessibilityLabel={t("focusBack")} hitSlop={6} onPress={() => back(stack.length - 1)}>
        <Icon name="ArrowLeft" size={15} color={p.foreground} />
      </Pressable>
      <Pressable accessibilityRole="button" onPress={() => back(0)} hitSlop={4}>
        <Text style={{ color: p.accent, fontSize: 12 }}>{t("allSessions")}</Text>
      </Pressable>
      {previous ? (
        <Pressable accessibilityRole="button" onPress={() => back(stack.length - 1)} style={{ flexShrink: 1, flexDirection: "row", alignItems: "center", gap: 3 }}>
          <Icon name="ChevronRight" size={11} color={p.muted} />
          <Text numberOfLines={1} style={{ flexShrink: 1, color: p.accent, fontSize: 12 }}>{previous.label}</Text>
        </Pressable>
      ) : null}
      <Icon name="ChevronRight" size={11} color={p.muted} />
      <Text numberOfLines={1} style={{ flex: 1, minWidth: 40, color: p.foreground, fontSize: 12, fontWeight: "600" }}>{current.label}</Text>
      {parent ? <FocusCreateChild key={parent.key} parent={parent} onCreated={onCreated} p={p} /> : null}
    </View>
  );
}
