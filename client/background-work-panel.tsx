import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Platform,
  Pressable,
  ScrollView as NativeScrollView,
  Text,
  View,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
} from "react-native";
import {
  useAgent,
  useHosts,
  useRpc,
  useTranslation,
  type AgentRef,
  type PluginAgentPanelProps,
} from "@getpaseo/plugin/client";
import { Icon, ScrollView, copyText, useToast } from "@getpaseo/plugin/client/ui";
import { inspectBackgroundWork, type HeartbeatDetails, type HeartbeatRun } from "../shared/agent-rpc";
import {
  EMPTY_LOG_BUFFER,
  appendLogChunk,
  formatCadenceInterval,
  type BackgroundWorkPanelParams,
  type LogBufferState,
} from "../shared/background-work-log";
import {
  entryIcon,
  formatElapsed,
  isWaitingEntry,
  type BackgroundWorkItem,
  type RunningEntry,
} from "../shared/running-items";
import {
  backgroundWorkStore,
  parsePersistedBackgroundWorkTabState,
  useAgentBackgroundHistory,
  useSelectedAgentBackgroundWork,
} from "./background-work-store";
import { palette, type Palette } from "./look";
import { stopBackgroundWork, useBackgroundWorkWithStatus } from "./running-items";
import { extText } from "./sidebar/ext-strings";

const MONOSPACE = Platform.OS === "ios" ? "Menlo" : "monospace";
const FILE_POLL_MS = 1000;
const PENDING_FILE_POLL_MS = 1500;
const HEARTBEAT_POLL_MS = 5000;
const FINAL_FLUSH_DELAY_MS = 250;
const MAX_TAB_TITLE_LENGTH = 40;

function kindLabel(kind: string, t: (key: string) => string): string {
  if (kind === "shell") return t("runningKindShell");
  if (kind === "monitor") return t("runningKindMonitor");
  if (kind === "heartbeat") return t("runningKindHeartbeat");
  return t("runningKindTask");
}

function itemTitle(item: BackgroundWorkItem, t: (key: string) => string): string {
  return item.description?.trim() || item.command?.trim() || kindLabel(item.kind, t);
}

export function formatBackgroundWorkTabTitle(
  item: BackgroundWorkItem | null,
  fallbackLabel?: string,
): string | null {
  if (!item) return null;
  const raw = item.description?.trim() || item.command?.trim() || fallbackLabel?.trim() || "";
  const normalized = raw.replace(/\s+/g, " ").trim();
  if (!normalized) return null;
  const chars = Array.from(normalized);
  if (chars.length <= MAX_TAB_TITLE_LENGTH) return normalized;
  return `${chars.slice(0, MAX_TAB_TITLE_LENGTH - 1).join("").trimEnd()}…`;
}

function formatClockTime(iso: string | null): string | null {
  if (!iso) return null;
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return null;
  try {
    return date.toLocaleString(undefined, {
      month: "short",
      day: "numeric",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
    });
  } catch {
    return iso;
  }
}

function useElapsedLabel(startedAt: string, isLive: boolean, finishedAt: number | null): string | null {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    setNow(Date.now());
    if (!isLive || !startedAt) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [startedAt, isLive]);
  return formatElapsed(startedAt, isLive ? now : (finishedAt ?? now));
}

function ActionButton({
  icon,
  label,
  onPress,
  disabled,
  danger,
  active,
  p,
}: {
  icon: string;
  label: string;
  onPress(): void;
  disabled?: boolean;
  danger?: boolean;
  active?: boolean;
  p: Palette;
}) {
  const color = danger ? p.danger : active ? p.accent : p.foreground;
  const bg = danger ? p.dangerTint : active ? p.accentTint : p.hover;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      disabled={disabled}
      onPress={onPress}
      style={({ pressed }) => ({
        flexDirection: "row",
        alignItems: "center",
        gap: 5,
        paddingHorizontal: 9,
        paddingVertical: 5,
        borderRadius: 6,
        backgroundColor: pressed ? p.pressed : bg,
        borderWidth: 1,
        borderColor: danger ? p.dangerTint : active ? p.accentBorder : p.guide,
        opacity: disabled ? 0.45 : 1,
      })}
    >
      <Icon name={icon} size={12} color={color} />
      <Text numberOfLines={1} style={{ fontSize: 12, lineHeight: 16, fontWeight: "500", color }}>
        {label}
      </Text>
    </Pressable>
  );
}

function HeartbeatRunCard({
  run,
  p,
  t,
}: {
  run: HeartbeatRun;
  p: Palette;
  t: (key: string, vars?: Record<string, string | number>) => string;
}) {
  const endedMs = run.endedAt ? Date.parse(run.endedAt) : NaN;
  const duration = Number.isFinite(endedMs) ? formatElapsed(run.startedAt, endedMs) : null;
  const when = formatClockTime(run.startedAt);
  const statusColor =
    run.status === "failed" ? p.danger : run.status === "running" ? p.running : p.success;
  const statusIcon =
    run.status === "failed" ? "CircleX" : run.status === "running" ? "Clock" : "Check";
  const statusText =
    run.status === "failed"
      ? t("bgPanelRunFailed")
      : run.status === "running"
        ? t("runningStatusRunning")
        : t("bgPanelRunSucceeded");
  const body = run.error?.trim() || run.output?.trim() || null;

  return (
    <View
      style={{
        borderWidth: 1,
        borderColor: run.status === "failed" ? p.dangerTint : p.guide,
        backgroundColor: p.hover,
        borderRadius: 8,
        padding: 10,
        gap: 6,
      }}
    >
      <View style={{ flexDirection: "row", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
        <Icon name={statusIcon} size={13} color={statusColor} />
        <Text style={{ fontSize: 12, fontWeight: "600", color: statusColor }}>{statusText}</Text>
        {when ? <Text style={{ fontSize: 12, color: p.muted }}>· {when}</Text> : null}
        {duration ? <Text style={{ fontSize: 12, color: p.muted }}>· {duration}</Text> : null}
      </View>
      {body ? (
        <Text
          selectable
          style={{
            fontSize: 12,
            lineHeight: 18,
            color: run.status === "failed" ? p.danger : p.foreground,
            fontFamily: MONOSPACE,
          }}
        >
          {body}
        </Text>
      ) : null}
    </View>
  );
}

export interface MergedPanelEntry {
  readonly item: BackgroundWorkItem;
  readonly live: boolean;
  readonly finishedAt: number | null;
}

export function resolveActiveBackgroundEntry(input: {
  readonly liveItems: readonly BackgroundWorkItem[];
  readonly inventoryReady: boolean;
  readonly history: readonly MergedPanelEntry[];
  readonly selectedId: string | null;
}): { readonly entries: readonly MergedPanelEntry[]; readonly active: MergedPanelEntry | null } {
  const { liveItems, inventoryReady, history, selectedId } = input;
  const byId = new Map<string, MergedPanelEntry>();
  for (const remembered of history) {
    byId.set(remembered.item.id, {
      item: remembered.item,
      live: !inventoryReady && remembered.live,
      finishedAt: remembered.finishedAt,
    });
  }
  for (const live of liveItems) {
    byId.set(live.id, { item: live, live: true, finishedAt: null });
  }
  const entries = [...byId.values()].sort((a, b) => a.item.startedAt.localeCompare(b.item.startedAt));
  const active =
    (selectedId ? byId.get(selectedId) : undefined) ??
    entries.find((e) => e.live) ??
    entries[entries.length - 1] ??
    null;
  return { entries, active };
}

export function BackgroundWorkPanel(props: PluginAgentPanelProps<BackgroundWorkPanelParams> & { visible?: boolean }) {
  const { params, revision, tab, theme, host, navigation } = props;
  const agentId = params.agentId;
  const paramItemId =
    typeof params.itemId === "string" && params.itemId.trim() ? params.itemId.trim() : null;
  const hostId = host.id;
  const p = useMemo(() => palette(theme.colors), [theme.colors]);
  const { t } = useTranslation(extText);
  const tStr = useCallback(
    (key: string, vars?: Record<string, string | number>) =>
      t(key as Parameters<typeof t>[0], vars as never),
    [t],
  );
  const toast = useToast();
  const inspect = useRpc(inspectBackgroundWork);

  const persisted = useMemo(() => parsePersistedBackgroundWorkTabState(tab.state), [tab.state]);
  const seededKeyRef = useRef<string>("");
  useEffect(() => {
    const seedKey = `${hostId}\u0000${agentId}`;
    if (seededKeyRef.current === seedKey) return;
    seededKeyRef.current = seedKey;
    if (persisted?.snapshot) {
      backgroundWorkStore.seedSnapshot(hostId, agentId, persisted.snapshot);
    }
  }, [hostId, agentId, persisted]);

  const fallbackRef = useMemo<AgentRef>(
    () => ({
      kind: "agent",
      key: JSON.stringify([hostId, agentId]),
      hostId,
      id: agentId,
    }),
    [hostId, agentId],
  );
  const agentSnap = useAgent(agentId);
  const agentRef = agentSnap?.ref ?? fallbackRef;
  const bgCount = agentSnap ? (agentSnap.backgroundWork?.count ?? 0) : 1;
  const online = useHosts().some((h) => h.serverId === agentRef.hostId && h.status === "online");
  const watching = online && props.visible !== false;
  const inventory = useBackgroundWorkWithStatus(agentRef, Math.max(bgCount, 1), watching);
  const liveItems = inventory.items;
  const inventoryReady = watching && inventory.ready;
  const history = useAgentBackgroundHistory(hostId, agentId);
  const externalSelection = useSelectedAgentBackgroundWork(hostId, agentId);

  const [localItemId, setLocalItemId] = useState<string | null>(
    () =>
      paramItemId ??
      persisted?.itemId ??
      backgroundWorkStore.getSelectedForAgent(hostId, agentId)?.itemId ??
      null,
  );
  const handledSeqRef = useRef<number>(externalSelection?.seq ?? 0);

  useEffect(() => {
    if (paramItemId) {
      setLocalItemId(paramItemId);
    }
  }, [paramItemId, revision]);

  useEffect(() => {
    if (paramItemId) return;
    if (externalSelection && externalSelection.seq !== handledSeqRef.current) {
      handledSeqRef.current = externalSelection.seq;
      setLocalItemId(externalSelection.itemId);
    }
  }, [paramItemId, externalSelection, revision]);

  const { entries, active } = useMemo(
    () =>
      resolveActiveBackgroundEntry({
        liveItems,
        inventoryReady,
        history,
        selectedId: localItemId,
      }),
    [liveItems, inventoryReady, history, localItemId],
  );

  const activeItem = active?.item ?? null;
  const activeItemId = activeItem?.id ?? null;
  const isLive = active?.live ?? false;
  const finishedAt = active?.finishedAt ?? null;
  const tabId = typeof tab.id === "string" && tab.id ? tab.id : null;
  const { setState, setTitle } = tab;
  const activeKindLabel = activeItem ? kindLabel(activeItem.kind, tStr) : undefined;
  const tabTitle = useMemo(
    () => formatBackgroundWorkTabTitle(activeItem, activeKindLabel),
    [activeItem, activeKindLabel],
  );

  useEffect(() => {
    if (typeof setTitle !== "function") return;
    try {
      setTitle(tabTitle);
    } catch {
      // Older or read-only tab handles ignore title updates.
    }
  }, [setTitle, tabTitle]);

  useEffect(() => {
    if (tabId && activeItemId) {
      backgroundWorkStore.bindTabItem(hostId, tabId, agentId, activeItemId);
    }
  }, [hostId, tabId, agentId, activeItemId]);

  const lastSavedStateRef = useRef<string>("");
  useEffect(() => {
    const payload = activeItem
      ? {
          itemId: activeItem.id,
          snapshot: {
            id: activeItem.id,
            kind: activeItem.kind,
            description: activeItem.description,
            startedAt: activeItem.startedAt,
            ...(activeItem.command ? { command: activeItem.command } : {}),
          },
        }
      : null;
    const serialized = JSON.stringify(payload);
    if (serialized === lastSavedStateRef.current) return;
    lastSavedStateRef.current = serialized;
    if (typeof setState !== "function") return;
    try {
      setState(payload);
    } catch {
      // Older or read-only tab handles ignore persistence errors.
    }
  }, [activeItem, setState]);

  const [logBuffer, setLogBuffer] = useState<LogBufferState>(EMPTY_LOG_BUFFER);
  const [totalBytes, setTotalBytes] = useState(0);
  const [source, setSource] = useState<"output-file" | "heartbeat" | "none" | "loading">("loading");
  const [provider, setProvider] = useState<string | null>(agentSnap?.provider ?? null);
  const [heartbeat, setHeartbeat] = useState<HeartbeatDetails | null>(null);
  const [refreshTick, setRefreshTick] = useState(0);
  const [followTail, setFollowTail] = useState(true);
  const [stoppingId, setStoppingId] = useState<string | null>(null);

  const offsetRef = useRef<number | undefined>(undefined);
  const scrollRef = useRef<NativeScrollView>(null);

  // Reset viewer state when switching to a different background task item.
  useEffect(() => {
    offsetRef.current = undefined;
    setLogBuffer(EMPTY_LOG_BUFFER);
    setTotalBytes(0);
    setHeartbeat(null);
    setSource("loading");
    setFollowTail(true);
  }, [hostId, agentId, activeItemId]);

  // Poll live output or schedule run history while active, plus one final flush when a live task exits.
  useEffect(() => {
    if (!watching || !activeItemId) return;
    let alive = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let inFlight = false;

    const fetchOnce = async (): Promise<{ nextPollMs: number | null }> => {
      if (inFlight || !alive) return { nextPollMs: FILE_POLL_MS };
      inFlight = true;
      try {
        const res = await inspect({
          hostId,
          agentId,
          itemId: activeItemId,
          ...(offsetRef.current !== undefined ? { offset: offsetRef.current } : {}),
        });
        if (!alive) return { nextPollMs: null };
        if (!res.done) {
          setSource("none");
          return { nextPollMs: null };
        }
        if (res.provider) setProvider(res.provider);
        setSource(res.source);

        if (res.source === "output-file" && res.log) {
          offsetRef.current = res.log.nextOffset;
          setTotalBytes(res.log.totalBytes);
          setLogBuffer((prev) => appendLogChunk(prev, res.log!));
          return { nextPollMs: isLive ? FILE_POLL_MS : null };
        }
        if (res.source === "heartbeat" && res.heartbeat) {
          setHeartbeat(res.heartbeat);
          return { nextPollMs: isLive ? HEARTBEAT_POLL_MS : null };
        }
        const maybeClaude =
          res.provider === null || res.provider === "claude" || res.provider.startsWith("claude");
        return { nextPollMs: isLive && maybeClaude ? PENDING_FILE_POLL_MS : null };
      } catch {
        return { nextPollMs: isLive ? PENDING_FILE_POLL_MS : null };
      } finally {
        inFlight = false;
      }
    };

    const scheduleLoop = async () => {
      const { nextPollMs } = await fetchOnce();
      if (!alive || nextPollMs === null) return;
      timer = setTimeout(() => {
        void scheduleLoop();
      }, nextPollMs);
    };

    if (isLive || offsetRef.current === undefined) {
      void scheduleLoop();
    } else {
      // Task just transitioned from live -> finished: wait briefly for final disk flush and read tail once.
      timer = setTimeout(() => {
        void fetchOnce();
      }, FINAL_FLUSH_DELAY_MS);
    }

    return () => {
      alive = false;
      if (timer) clearTimeout(timer);
    };
  }, [watching, hostId, agentId, activeItemId, isLive, refreshTick, inspect]);

  useEffect(() => {
    if (followTail && source === "output-file" && logBuffer.text.length > 0) {
      scrollRef.current?.scrollToEnd({ animated: false });
    }
  }, [followTail, source, logBuffer.text]);

  const handleLogScroll = useCallback((e: NativeSyntheticEvent<NativeScrollEvent>) => {
    const { contentOffset, contentSize, layoutMeasurement } = e.nativeEvent;
    const distanceFromBottom = contentSize.height - (contentOffset.y + layoutMeasurement.height);
    setFollowTail(distanceFromBottom <= 32);
  }, []);

  const jumpToBottom = useCallback(() => {
    setFollowTail(true);
    scrollRef.current?.scrollToEnd({ animated: true });
  }, []);

  const elapsed = useElapsedLabel(activeItem?.startedAt ?? "", watching && isLive, finishedAt);

  if (!activeItem) {
    return (
      <View
        style={{
          flex: 1,
          backgroundColor: p.background,
          alignItems: "center",
          justifyContent: "center",
          padding: 24,
          gap: 12,
        }}
      >
        <Icon name="Terminal" size={24} color={p.muted} />
        <Text style={{ fontSize: 13, color: p.muted, textAlign: "center" }}>{tStr("bgPanelEmpty")}</Text>
        {navigation ? (
          <ActionButton
            icon="ArrowUpRight"
            label={tStr("runningOpenParent")}
            onPress={() => navigation.openAgent({ agentId, serverId: hostId })}
            p={p}
          />
        ) : null}
      </View>
    );
  }

  const runningEntry: RunningEntry = {
    type: "background",
    key: `bg:${activeItem.id}`,
    depth: 0,
    item: activeItem,
  };
  const title = itemTitle(activeItem, tStr);
  const iconName = entryIcon(runningEntry);
  const waiting = isLive && isWaitingEntry(runningEntry);
  const stoppable = watching && isLive && activeItem.canStop === true;
  const command = activeItem.command?.trim() || null;

  const stopping = stoppingId === activeItem.id;
  const isStopping = stopping && isLive;
  const statusColor = !isLive ? p.muted : isStopping ? p.warning : waiting ? p.muted : p.running;
  const statusText = !isLive
    ? tStr("runningStatusFinished")
    : isStopping
      ? tStr("runningStopping")
      : waiting
        ? tStr("runningWaiting")
        : tStr("runningStatusRunning");

  const handleStop = () => {
    if (!stoppable || stopping) return;
    const targetId = activeItem.id;
    setStoppingId(targetId);
    stopBackgroundWork(agentRef, activeItem)
      .catch(() => toast.error(tStr("runningStopFailed")))
      .finally(() => setStoppingId((cur) => (cur === targetId ? null : cur)));
  };

  const handleSelectPill = (entry: MergedPanelEntry) => {
    setLocalItemId(entry.item.id);
    backgroundWorkStore.selectItem(hostId, agentId, entry.item, tabId);
  };

  const handleDismissPill = (itemId: string) => {
    backgroundWorkStore.dismissFinishedItem(hostId, agentId, itemId);
    if (localItemId === itemId) {
      const next = entries.find((e) => e.item.id !== itemId);
      setLocalItemId(next?.item.id ?? null);
      if (next) {
        backgroundWorkStore.selectItem(hostId, agentId, next.item, tabId);
      }
    }
  };

  const cadenceText = heartbeat
    ? heartbeat.cadence.type === "every"
      ? tStr("bgPanelCadenceEvery", { interval: formatCadenceInterval(heartbeat.cadence.everyMs) })
      : tStr("bgPanelCadenceCron", {
          expr: heartbeat.cadence.timezone
            ? `${heartbeat.cadence.expression} (${heartbeat.cadence.timezone})`
            : heartbeat.cadence.expression,
        })
    : null;
  const nextRunText = heartbeat?.nextRunAt ? formatClockTime(heartbeat.nextRunAt) : null;
  const lastRunText = heartbeat?.lastRunAt ? formatClockTime(heartbeat.lastRunAt) : null;

  return (
    <View style={{ flex: 1, backgroundColor: p.background }}>
      {entries.length > 1 ? (
        <View
          style={{
            borderBottomWidth: 1,
            borderBottomColor: p.guide,
            paddingHorizontal: 12,
            paddingVertical: 7,
          }}
        >
          <ScrollView
            horizontal
            showsHorizontalScrollIndicator={false}
            contentContainerStyle={{ flexDirection: "row", alignItems: "center", gap: 6 }}
          >
            {entries.map((entry) => {
              const selected = entry.item.id === activeItem.id;
              const entryAsRunning: RunningEntry = {
                type: "background",
                key: `bg:${entry.item.id}`,
                depth: 0,
                item: entry.item,
              };
              const pillLabel = itemTitle(entry.item, tStr);
              const dotColor = !entry.live
                ? p.idle
                : isWaitingEntry(entryAsRunning)
                  ? p.muted
                  : p.running;
              return (
                <View
                  key={entry.item.id}
                  style={{
                    flexDirection: "row",
                    alignItems: "center",
                    maxWidth: 236,
                    borderRadius: 6,
                    backgroundColor: selected ? p.accentTint : p.hover,
                    borderWidth: 1,
                    borderColor: selected ? p.accentBorder : p.guide,
                  }}
                >
                  <Pressable
                    accessibilityRole="tab"
                    accessibilityState={{ selected }}
                    onPress={() => handleSelectPill(entry)}
                    style={{
                      flexShrink: 1,
                      flexDirection: "row",
                      alignItems: "center",
                      gap: 6,
                      paddingLeft: 9,
                      paddingRight: entry.live ? 9 : 4,
                      paddingVertical: 4,
                    }}
                  >
                    <View style={{ width: 6, height: 6, borderRadius: 3, backgroundColor: dotColor }} />
                    <Text
                      numberOfLines={1}
                      style={{
                        flexShrink: 1,
                        fontSize: 12,
                        lineHeight: 16,
                        fontWeight: selected ? "600" : "400",
                        color: selected ? p.foreground : p.muted,
                      }}
                    >
                      {pillLabel}
                    </Text>
                  </Pressable>
                  {!entry.live ? (
                    <Pressable
                      accessibilityRole="button"
                      accessibilityLabel={tStr("runningDismiss")}
                      hitSlop={4}
                      onPress={() => handleDismissPill(entry.item.id)}
                      style={{
                        paddingHorizontal: 5,
                        paddingVertical: 4,
                        alignItems: "center",
                        justifyContent: "center",
                      }}
                    >
                      <Icon name="X" size={11} color={p.muted} />
                    </Pressable>
                  ) : null}
                </View>
              );
            })}
          </ScrollView>
        </View>
      ) : null}

      <View
        style={{
          paddingHorizontal: 16,
          paddingVertical: 12,
          borderBottomWidth: 1,
          borderBottomColor: p.guide,
          gap: 10,
        }}
      >
        <View style={{ flexDirection: "row", alignItems: "flex-start", justifyContent: "space-between", gap: 12, flexWrap: "wrap" }}>
          <View style={{ flex: 1, minWidth: 180, gap: 4 }}>
            <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
              <Icon name={iconName} size={15} color={isLive && !waiting ? p.running : p.muted} />
              <Text
                selectable
                numberOfLines={2}
                style={{ flex: 1, fontSize: 14, lineHeight: 20, fontWeight: "600", color: p.foreground }}
              >
                {title}
              </Text>
            </View>
            <View style={{ flexDirection: "row", alignItems: "center", gap: 8, flexWrap: "wrap", paddingLeft: 23 }}>
              <View style={{ flexDirection: "row", alignItems: "center", gap: 5 }}>
                <View style={{ width: 7, height: 7, borderRadius: 3.5, backgroundColor: statusColor }} />
                <Text style={{ fontSize: 12, fontWeight: "500", color: statusColor }}>{statusText}</Text>
              </View>
              <Text style={{ fontSize: 12, color: p.muted }}>· {kindLabel(activeItem.kind, tStr)}</Text>
              {elapsed ? <Text style={{ fontSize: 12, color: p.muted }}>· {elapsed}</Text> : null}
              {cadenceText ? <Text style={{ fontSize: 12, color: p.muted }}>· {cadenceText}</Text> : null}
              {nextRunText ? (
                <Text style={{ fontSize: 12, color: p.muted }}>· {tStr("bgPanelNextRun", { time: nextRunText })}</Text>
              ) : null}
              {lastRunText ? (
                <Text style={{ fontSize: 12, color: p.muted }}>· {tStr("bgPanelLastRun", { time: lastRunText })}</Text>
              ) : null}
            </View>
          </View>

          <View style={{ flexDirection: "row", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
            {source === "output-file" && logBuffer.text.length > 0 ? (
              <ActionButton
                icon="Copy"
                label={tStr("bgPanelCopyOutput")}
                onPress={() => {
                  copyText(logBuffer.text)
                    .then(() => toast.show(tStr("bgPanelCopiedOutput")))
                    .catch(() => toast.error(tStr("copyFailed")));
                }}
                p={p}
              />
            ) : null}
            <ActionButton
              icon="RefreshCw"
              label={tStr("bgPanelRefresh")}
              onPress={() => setRefreshTick((n) => n + 1)}
              p={p}
            />
            {navigation ? (
              <ActionButton
                icon="ArrowUpRight"
                label={tStr("runningOpenParent")}
                onPress={() => navigation.openAgent({ agentId, serverId: hostId })}
                p={p}
              />
            ) : null}
            {stoppable ? (
              <ActionButton
                icon="Square"
                label={stopping ? tStr("runningStopping") : tStr("runningStop")}
                disabled={stopping}
                danger
                onPress={handleStop}
                p={p}
              />
            ) : null}
          </View>
        </View>

        {command ? (
          <View
            style={{
              borderWidth: 1,
              borderColor: p.guide,
              backgroundColor: p.hover,
              borderRadius: 8,
              paddingHorizontal: 11,
              paddingVertical: 8,
              gap: 6,
            }}
          >
            <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
              <Text style={{ fontSize: 11, fontWeight: "600", color: p.muted }}>{tStr("bgPanelCommand")}</Text>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={tStr("runningCopyCommand")}
                hitSlop={6}
                onPress={() => {
                  copyText(command)
                    .then(() => toast.show(tStr("copiedCommand")))
                    .catch(() => toast.error(tStr("copyFailed")));
                }}
                style={{ flexDirection: "row", alignItems: "center", gap: 4 }}
              >
                <Icon name="Copy" size={11} color={p.muted} />
                <Text style={{ fontSize: 11, color: p.muted }}>{tStr("runningCopyCommand")}</Text>
              </Pressable>
            </View>
            <Text
              selectable
              style={{
                fontSize: 12,
                lineHeight: 17,
                color: p.foreground,
                fontFamily: MONOSPACE,
              }}
            >
              {command}
            </Text>
          </View>
        ) : null}

        {heartbeat?.prompt ? (
          <View
            style={{
              borderWidth: 1,
              borderColor: p.guide,
              backgroundColor: p.hover,
              borderRadius: 8,
              paddingHorizontal: 11,
              paddingVertical: 8,
              gap: 6,
            }}
          >
            <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
              <Text style={{ fontSize: 11, fontWeight: "600", color: p.muted }}>{tStr("bgPanelPrompt")}</Text>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={tStr("bgPanelCopyPrompt")}
                hitSlop={6}
                onPress={() => {
                  copyText(heartbeat.prompt)
                    .then(() => toast.show(tStr("copiedText")))
                    .catch(() => toast.error(tStr("copyFailed")));
                }}
                style={{ flexDirection: "row", alignItems: "center", gap: 4 }}
              >
                <Icon name="Copy" size={11} color={p.muted} />
                <Text style={{ fontSize: 11, color: p.muted }}>{tStr("bgPanelCopyPrompt")}</Text>
              </Pressable>
            </View>
            <Text selectable style={{ fontSize: 12, lineHeight: 18, color: p.foreground }}>
              {heartbeat.prompt}
            </Text>
          </View>
        ) : null}
      </View>

      <View style={{ flex: 1, position: "relative" }}>
        {source === "heartbeat" && heartbeat ? (
          <ScrollView style={{ flex: 1 }} contentContainerStyle={{ padding: 16, gap: 10 }}>
            <Text style={{ fontSize: 12, fontWeight: "600", color: p.muted }}>{tStr("bgPanelRunsHeading")}</Text>
            {heartbeat.runs.length === 0 ? (
              <Text style={{ fontSize: 12.5, color: p.muted, paddingVertical: 8 }}>{tStr("bgPanelNoRuns")}</Text>
            ) : (
              heartbeat.runs.map((run) => <HeartbeatRunCard key={run.id} run={run} p={p} t={tStr} />)
            )}
          </ScrollView>
        ) : source === "output-file" ? (
          <>
            {logBuffer.truncatedHead ? (
              <View
                style={{
                  paddingHorizontal: 16,
                  paddingVertical: 6,
                  borderBottomWidth: 1,
                  borderBottomColor: p.guide,
                  backgroundColor: p.hover,
                }}
              >
                <Text style={{ fontSize: 11.5, color: p.muted }}>
                  {tStr("bgPanelTruncated", { totalKb: Math.max(1, Math.round(totalBytes / 1024)) })}
                </Text>
              </View>
            ) : null}
            <ScrollView
              ref={scrollRef}
              style={{ flex: 1 }}
              contentContainerStyle={{ padding: 16, flexGrow: 1 }}
              onScroll={handleLogScroll}
              scrollEventThrottle={64}
              onContentSizeChange={() => {
                if (followTail && logBuffer.text.length > 0) {
                  scrollRef.current?.scrollToEnd({ animated: false });
                }
              }}
            >
              {logBuffer.text.length > 0 ? (
                <Text
                  selectable
                  style={{
                    fontSize: 12,
                    lineHeight: 18,
                    color: p.foreground,
                    fontFamily: MONOSPACE,
                  }}
                >
                  {logBuffer.text}
                </Text>
              ) : (
                <Text style={{ fontSize: 12.5, color: p.muted }}>
                  {isLive ? tStr("bgPanelWaitingOutput") : tStr("bgPanelNoOutput")}
                </Text>
              )}
            </ScrollView>
            {!followTail && logBuffer.text.length > 0 ? (
              <View style={{ position: "absolute", right: 16, bottom: 16 }}>
                <ActionButton icon="ArrowDown" label={tStr("bgPanelFollowTail")} active onPress={jumpToBottom} p={p} />
              </View>
            ) : null}
          </>
        ) : (
          <View style={{ flex: 1, padding: 20, justifyContent: "flex-start" }}>
            <Text style={{ fontSize: 12.5, lineHeight: 19, color: p.muted }}>
              {source === "loading" || (isLive && (provider === null || provider.startsWith("claude")))
                ? tStr("bgPanelWaitingOutput")
                : isLive
                  ? tStr("bgPanelProviderNoStream")
                  : tStr("bgPanelNoOutput")}
            </Text>
          </View>
        )}
      </View>
    </View>
  );
}
