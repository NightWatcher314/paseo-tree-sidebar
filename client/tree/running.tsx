// Work an agent runs inside its own session (provider sub-agents, shells, monitors, heartbeats), drawn under its row.
import { useEffect, useMemo, useState, type ReactNode } from "react";
import { Platform, Pressable, Text, View, type GestureResponderEvent } from "react-native";
import { useTranslation, type AgentRef } from "@getpaseo/plugin/client";
import { Icon, copyText, useToast } from "@getpaseo/plugin/client/ui";
import { StatusMark } from "../marks";
import { nextRunText, scheduledItem } from "../../shared/heartbeat-index";
import { stopBackgroundWork, useAgentSubagents, useBackgroundWork } from "../running-items";
import {
  entryDetail,
  entryIcon,
  entryLabel,
  formatElapsed,
  isWaitingEntry,
  runningEntries,
  type RunningEntry,
} from "../../shared/running-items";
import { useKeyed } from "../keyed-store";
import { type Palette } from "../look";
import { type ContextMenuItem } from "../sidebar/context-menu";
import { useSidebarVisible } from "../sidebar/view-visibility";
import { extText } from "../sidebar/ext-strings";
import {
  backgroundWorkTabKey,
  canOpenBackgroundWorkTab,
  canOpenSubagentWithLayout,
  openBackgroundWorkTab,
  openProviderSubagentTab,
  subagentTabKey,
  type WorkspaceTabPlacement,
} from "../workspace-layout";
import { type Ctx } from "./context";
import { CardLine, CardTitle } from "./hover-card";
import { Row } from "./row";

/** Saved fold state of a row's running work, apart from the row's; the pinned copy keeps its own. */
export function runningFoldKeys(nodeKey: string, pinned: boolean) {
  const base = `${pinned ? "pin:" : ""}run:${nodeKey}`;
  return { opened: `${base}:open`, closed: `${base}:closed` };
}

export const NO_RUNNING: RunningEntry[] = [];

/** What a session row shows under it: its provider sub-agents and live background work. */
export function useRunning(ref: AgentRef | null, ctx: Ctx): RunningEntry[] {
  const enabled = ctx.settings.showRunningItems;
  const backgroundOnline = useKeyed(ctx.backgroundWorkAgents, enabled && ref ? ref.key : "");
  const timers = useKeyed(ctx.schedules, backgroundOnline && ref ? ref.key : "");
  const background = useBackgroundWork(ref, backgroundOnline ? 1 : 0, enabled && backgroundOnline !== false);
  const subagents = useAgentSubagents(ctx.subagents, ref);
  return useMemo(() => {
    if (!enabled || !ref) return NO_RUNNING;
    const items = background.length || !timers ? background
      : timers.filter((task) => task.agentKey === ref.key).map(scheduledItem);
    return runningEntries(subagents, items);
  }, [enabled, ref, subagents, background, timers]);
}

function backgroundKindLabel(kind: string, t: (key: string) => string): string {
  if (kind === "shell") return t("runningKindShell");
  if (kind === "monitor") return t("runningKindMonitor");
  if (kind === "heartbeat") return t("runningKindHeartbeat");
  return t("runningKindTask");
}

export function runningDisplayLabel(entry: RunningEntry, t: (key: string) => string): string {
  if (entry.type === "background" && !entry.item.description?.trim() && !entry.item.command?.trim()) {
    return backgroundKindLabel(entry.item.kind, t);
  }
  return entryLabel(entry);
}

/** Ticks once a second only while mounted inside an open hover card or inspect popover/sheet. */
export function useLiveElapsed(startedAt: string | null, ticking = true): string | null {
  const visible = useSidebarVisible();
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!visible) return;
    setNow(Date.now());
    if (!ticking || !startedAt) return;
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, [visible, startedAt, ticking]);
  return startedAt ? formatElapsed(startedAt, now) : null;
}

const MONOSPACE = Platform.OS === "ios" ? "Menlo" : "monospace";

function RunningDetailLines({
  entry,
  label,
  detail,
  stopping,
  nextRun,
  p,
  t,
}: {
  entry: RunningEntry;
  label: string;
  detail: string | null;
  stopping: boolean;
  nextRun: string | null;
  p: Palette;
  t: (key: string) => string;
}) {
  const failed = entry.type === "subagent" && entry.subagent.status === "failed";
  const startedAt = entry.type === "subagent" ? entry.subagent.createdAt : entry.item.startedAt;
  const scheduled = entry.type === "background" && entry.item.kind === "heartbeat";
  const elapsed = useLiveElapsed(startedAt, !failed && !scheduled);

  if (entry.type === "subagent") {
    const sub = entry.subagent;
    const statusText = failed ? t("runningFailed") : t("runningStatusRunning");
    const metaParts = [statusText, ...(detail ? [detail] : []), ...(elapsed ? [elapsed] : [])];
    const typeTitle = sub.title?.trim() || null;
    const showTypeLine =
      Boolean(sub.description?.trim() && typeTitle && typeTitle !== label && (!detail || !detail.includes(typeTitle)));
    return (
      <>
        <CardLine icon="Clock" color={failed ? p.danger : p.muted} p={p}>
          {metaParts.join(" · ")}
        </CardLine>
        {showTypeLine ? <CardLine icon="Bot" p={p}>{typeTitle}</CardLine> : null}
      </>
    );
  }

  const kindText = backgroundKindLabel(entry.item.kind, t);
  const stateText = stopping
    ? t("runningStopping")
    : scheduled ? nextRun ?? t("scheduled")
    : isWaitingEntry(entry)
      ? t("runningWaiting")
      : t("runningStatusRunning");
  const metaParts = [kindText, stateText, ...(!scheduled && elapsed ? [elapsed] : [])];
  const command = entry.item.command?.trim() || null;

  return (
    <>
      <CardLine icon={scheduled ? "CalendarDays" : "Clock"} p={p}>
        {metaParts.join(" · ")}
      </CardLine>
      {command && command !== label ? (
        <View style={{ flexDirection: "row", alignItems: "flex-start", gap: 7, paddingLeft: 2 }}>
          <View style={{ width: 14, height: 17, alignItems: "center", justifyContent: "center" }}>
            <Icon name="Terminal" size={12} color={p.muted} />
          </View>
          <Text
            numberOfLines={8}
            style={{ flex: 1, minWidth: 0, color: p.muted, fontSize: 11.5, lineHeight: 16, fontFamily: MONOSPACE }}
          >
            {command}
          </Text>
        </View>
      ) : null}
    </>
  );
}

/** Shared by tree rows and capsule details. Remote background work may need the parent fallback. */
export function openRunningTab(entry: RunningEntry, parent: AgentRef, ctx: Ctx, placement?: WorkspaceTabPlacement): boolean {
  const view = ctx.beginNavigation();
  const workspace = ctx.agentWorkspace.get(parent.key);
  const options = {
    parent,
    placement,
    ownHost: ctx.ownHost,
    workspaceRef: workspace ? ctx.workspaceRefs.get(workspace) ?? null : null,
    activeWorkspaceKey: view.active.workspace?.key ?? null,
    workspaceLayout: ctx.workspaceLayout,
    navigation: view.navigation,
    dismiss: view.dismiss,
  };
  return entry.type === "subagent"
    ? openProviderSubagentTab({ ...options, subagentId: entry.subagent.id })
    : openBackgroundWorkTab({ ...options, item: entry.item });
}

export function RunningRow({ entry, parent, depth, ctx }: { entry: RunningEntry; parent: AgentRef; depth: number; ctx: Ctx }) {
  const { t } = useTranslation(extText);
  const toast = useToast();
  const [stopping, setStopping] = useState(false);
  const { p, g } = ctx;
  const tStr = (key: string) => t(key as Parameters<typeof t>[0]);
  const label = runningDisplayLabel(entry, tStr);
  const detail = entryDetail(entry);
  const failed = entry.type === "subagent" && entry.subagent.status === "failed";
  const stoppable = entry.type === "background" && entry.item.canStop === true;
  const command = entry.type === "background" ? (entry.item.command?.trim() || null) : null;

  const workspaceKey = ctx.agentWorkspace.get(parent.key) ?? null;
  const workspaceRef = workspaceKey ? (ctx.workspaceRefs.get(workspaceKey) ?? null) : null;
  const canOpenWithLayout = canOpenSubagentWithLayout(ctx.workspaceLayout, ctx.ownHost, parent, workspaceRef);
  const canOpenSubagentTab = entry.type === "subagent" && (canOpenWithLayout || ctx.hasOpenProviderSubagent);
  const canOpenBgTab =
    entry.type === "background" &&
    canOpenBackgroundWorkTab(ctx.workspaceLayout, ctx.ownHost, parent, workspaceRef);
  const canOpenBeside = canOpenWithLayout && !ctx.compact;
  // Reserve the same space before hover, including the gap between two background actions.
  const timer = entry.type === "background" && entry.item.kind === "heartbeat" ? entry.item : null;
  const schedules = useKeyed(ctx.schedules, timer ? parent.key : "");
  const next = timer ? nextRunText(schedules?.find((s) => s.agentKey === parent.key && s.itemId === timer.id)?.nextRunAt) : null;
  const nextRun = next ? t("bgPanelNextRun", { time: next }) : null;
  const actionWidth = Math.max(canOpenBeside && stoppable ? 34 : 16,
    next ? Math.ceil(next.length * g.subFontSize * 0.64) : 0);

  const activeKey =
    entry.type === "subagent"
      ? subagentTabKey(parent.hostId, parent.id, entry.subagent.id)
      : backgroundWorkTabKey(parent.hostId, parent.id, entry.item.id);
  const active = useKeyed(ctx.activeSubagent, activeKey) === true;

  const openTab = (placement?: WorkspaceTabPlacement) => openRunningTab(entry, parent, ctx, placement);

  const stop = () => {
    if (entry.type !== "background" || !stoppable || stopping) return;
    setStopping(true);
    stopBackgroundWork(parent, entry.item)
      .catch(() => toast.error(t("runningStopFailed")))
      .finally(() => setStopping(false));
  };

  const dismissFailure = () => {
    if (entry.type !== "subagent" || !failed) return;
    ctx.subagents.dismiss(parent, entry.subagent.id);
  };

  const detailLines: ReactNode = (
    <RunningDetailLines entry={entry} label={label} detail={detail} stopping={stopping} nextRun={nextRun} p={p} t={tStr} />
  );

  const menu = (): ContextMenuItem[] => {
    if (entry.type === "subagent") {
      const items: ContextMenuItem[] = [];
      if (canOpenSubagentTab) {
        items.push({
          id: "open-subagent",
          label: t("runningOpenSubagent"),
          icon: "MessageSquare",
          onPress: () => openTab(),
        });
      }
      if (canOpenBeside) {
        items.push({
          id: "open-beside",
          label: t("runningOpenBeside"),
          icon: "PanelRight",
          onPress: () => openTab({ type: "beside" }),
        });
      }
      items.push(
        {
          id: "open-parent",
          label: t("runningOpenParent"),
          icon: "ArrowUpRight",
          separatorBefore: items.length > 0,
          onPress: () => ctx.beginNavigation().navigation.openAgent(parent),
        },
        {
          id: "copy-title",
          label: t("runningCopyTitle"),
          icon: "Copy",
          onPress: () => {
            copyText(label).then(() => toast.show(t("copiedText"))).catch(() => toast.error(t("copyFailed")));
          },
        },
      );
      if (failed) {
        items.push({
          id: "dismiss",
          label: t("runningDismiss"),
          icon: "X",
          separatorBefore: true,
          onPress: dismissFailure,
        });
      }
      return items;
    }

    const items: ContextMenuItem[] = [];
    if (canOpenBgTab) {
      items.push({
        id: "open-background",
        label: t("runningOpenBackground"),
        icon: "Terminal",
        onPress: () => {
          openTab();
        },
      });
    }
    if (canOpenBeside) {
      items.push({
        id: "open-beside",
        label: t("runningOpenBeside"),
        icon: "PanelRight",
        onPress: () => {
          openTab({ type: "beside" });
        },
      });
    }
    items.push(
      {
        id: "stop",
        label: stopping ? t("runningStopping") : t("runningStop"),
        icon: "Square",
        danger: true,
        separatorBefore: items.length > 0,
        disabled: !stoppable || stopping,
        disabledReason: !stoppable ? t("runningStopUnsupported") : undefined,
        onPress: stop,
      },
      {
        id: "open-parent",
        label: t("runningOpenParent"),
        icon: "ArrowUpRight",
        separatorBefore: true,
        onPress: () => ctx.beginNavigation().navigation.openAgent(parent),
      },
    );
    if (command) {
      items.push({
        id: "copy-command",
        label: t("runningCopyCommand"),
        icon: "Terminal",
        separatorBefore: true,
        onPress: () => {
          copyText(command).then(() => toast.show(t("copiedCommand"))).catch(() => toast.error(t("copyFailed")));
        },
      });
    }
    if (!command || label !== command) {
      items.push({
        id: "copy-title",
        label: t("runningCopyTitle"),
        icon: "Copy",
        separatorBefore: !command,
        onPress: () => {
          copyText(label).then(() => toast.show(t("copiedText"))).catch(() => toast.error(t("copyFailed")));
        },
      });
    }
    return items;
  };

  const handlePress = (event?: GestureResponderEvent) => {
    if (entry.type === "subagent") {
      openTab();
      return;
    }
    if (canOpenBgTab && openTab()) {
      return;
    }
    const view = ctx.beginNavigation();
    const onParent = view.active.agent?.key === parent.key && ctx.focusedSubagentEntry.get(parent.key) === undefined;
    if (!onParent) {
      view.navigation.openAgent(parent);
      return;
    }
    // Remote hosts cannot open this plugin's local agent panel: when already on the parent session,
    // pressing the row opens its details & controls popover in place instead of doing nothing.
    const native = event?.nativeEvent as { pageX?: number; pageY?: number; clientX?: number; clientY?: number } | undefined;
    const x = native?.clientX ?? native?.pageX ?? 24;
    const y = native?.clientY ?? native?.pageY ?? 64;
    ctx.openContextMenu(label, x, y, menu(), detailLines, true);
  };

  const card = () => (
    <>
      <CardTitle
        mark={
          <View style={{ width: 16, height: 18, alignItems: "center", justifyContent: "center" }}>
            <Icon name={entryIcon(entry)} size={13} color={failed ? p.danger : p.muted} />
          </View>
        }
        title={label}
        p={p}
      />
      {detailLines}
    </>
  );

  return (
    <Row
      depth={depth}
      active={active}
      label={nextRun ? label + " · " + nextRun : label}
      onPress={handlePress}
      onLongPress={() => ctx.openContextMenu(label, 16, 16, menu(), detailLines)}
      onContextMenu={(x, y) => ctx.openContextMenu(label, x, y, menu(), detailLines)}
      card={card}
      cardAlways
      ctx={ctx}
    >
      {(hovered) => (
        <>
          <View style={{ width: 16, height: g.titleLine, alignItems: "center", justifyContent: "center" }}>
            <Icon name={entryIcon(entry)} size={13} color={failed ? p.danger : active ? p.foreground : p.muted} />
          </View>
          <View style={{ flex: 1, minWidth: 0, flexDirection: "row", alignItems: "flex-start", gap: 6 }}>
            <Text
              numberOfLines={1}
              style={{
                flexShrink: 1,
                color: failed ? p.danger : active ? p.foreground : p.muted,
                fontSize: g.titleFontSize - 1,
                lineHeight: g.titleLine,
                fontWeight: active && ctx.settings.boldActiveTitle ? "600" : "400",
              }}
            >
              {label}
              {failed ? <Text> · {t("runningFailed")}</Text> : null}
              {detail ? <Text style={{ fontSize: g.subFontSize ?? 11, fontWeight: "400", color: failed ? p.danger : p.muted }}> · {detail}</Text> : null}
            </Text>
            <View style={{ flex: 1 }} />
            <View
              style={{
                width: actionWidth, height: g.titleLine, flexDirection: "row",
                alignItems: "center", justifyContent: "flex-end", gap: 2,
              }}
            >
              {hovered && canOpenBeside && !failed ? (
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={t("runningOpenBeside")}
                  hitSlop={6}
                  onPress={(e) => {
                    e.stopPropagation();
                    ctx.guard(() => {
                      openTab({ type: "beside" });
                    })();
                  }}
                  style={{ width: 16, height: g.titleLine, alignItems: "center", justifyContent: "center" }}
                >
                  <Icon name="PanelRight" size={12} color={p.muted} />
                </Pressable>
              ) : null}
              {hovered && stoppable ? (
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={t("runningStop")}
                  hitSlop={6}
                  disabled={stopping}
                  onPress={(e) => {
                    e.stopPropagation();
                    ctx.guard(stop)();
                  }}
                  style={{ width: 16, height: g.titleLine, alignItems: "center", justifyContent: "center", opacity: stopping ? 0.4 : 1 }}
                >
                  <Icon name="Square" size={11} color={p.danger} />
                </Pressable>
              ) : null}
              {hovered && failed ? (
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={t("runningDismiss")}
                  hitSlop={6}
                  onPress={(e) => {
                    e.stopPropagation();
                    ctx.guard(dismissFailure)();
                  }}
                  style={{ width: 16, height: g.titleLine, alignItems: "center", justifyContent: "center" }}
                >
                  <Icon name="X" size={12} color={p.muted} />
                </Pressable>
              ) : null}
              {!failed && !(hovered && (canOpenBeside || stoppable)) ? (
                timer ? (next ? (
                  <Text numberOfLines={1} style={{ fontVariant: ["tabular-nums"], fontSize: g.subFontSize, color: p.muted }}>
                    {next}
                  </Text>
                ) : null) : <StatusMark bucket={isWaitingEntry(entry) ? "waiting" : "running"} p={p} />
              ) : null}
            </View>
          </View>
        </>
      )}
    </Row>
  );
}

export function RunningMoreRow({ hidden, depth, onPress, ctx }: { hidden: number; depth: number; onPress(): void; ctx: Ctx }) {
  const { t } = useTranslation(extText);
  const label = t("runningMore", { n: hidden });
  return (
    <Row depth={depth} active={false} label={label} onPress={onPress} ctx={ctx}>
      {() => (
        <>
          <View style={{ width: 16, height: ctx.g.titleLine, alignItems: "center", justifyContent: "center" }}>
            <Icon name="Ellipsis" size={13} color={ctx.p.muted} />
          </View>
          <Text numberOfLines={1} style={{ flex: 1, color: ctx.p.muted, fontSize: ctx.g.subFontSize ?? 11, lineHeight: ctx.g.titleLine }}>
            {label}
          </Text>
        </>
      )}
    </Row>
  );
}
