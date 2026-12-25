// Mounted only while a capsule is open. The complete subtree (including hidden search hits)
// determines section counts; only the current page of each section looks up titles or ticks.
import { useMemo, useState, useSyncExternalStore, type ReactNode } from "react";
import { Pressable, Text, View } from "react-native";
import { useAgent, useTerminal, useTranslation, useWorkspace, type AgentRef, type WorkspaceRef } from "@getpaseo/plugin/client";
import { Icon } from "@getpaseo/plugin/client/ui";
import { groupCapsuleItems, visitCapsuleChats, type DetailBucket, type DetailItem, type ScheduledDetail } from "../../shared/capsule-details";
import { nextRunText, scheduledItem } from "../../shared/heartbeat-index";
import { URGENT_BUCKETS } from "../../shared/session-status";
import type { TreeNode } from "../../shared/tree";
import { useKeyed } from "../keyed-store";
import { StatusGlyph } from "../marks";
import { extText } from "../sidebar/ext-strings";
import { workspaceCustomTitle } from "../workspace-naming";
import type { Ctx, RunningBadge } from "./context";
import { openRunningTab, runningDisplayLabel, useLiveElapsed } from "./running";
import type { WorkspaceTerminalRowItem } from "./terminal-rows";

const SECTION_LABELS = {
  needs_input: "filterStatusNeedsInput",
  failed: "filterStatusFailed",
  running: "filterStatusRunning",
  waiting: "filterStatusWaiting",
  attention: "filterStatusUnread",
} as const;

type Props = { ctx: Ctx; onClose(): void };
const PAGE_SIZE = 6;

/** Open details also need to notice two agents switching buckets with no change in the totals. */
function useDetailGroups(node: TreeNode, running: RunningBadge | null, ctx: Ctx) {
  // The original tree keeps a lone initiator's workers and dispatch links on its workspace.
  const separate = node.kind === "agent" && (node.separateWorkspace || node.panelWorkspace);
  const full = useKeyed(ctx.fullNodes, ctx.filtering || separate ? "" : node.key) ?? node;
  const { agentBuckets, agentClosed, fullNodes, filtering } = ctx;
  const timers = useKeyed(ctx.schedules, node.key);
  const source = useMemo(() => {
    const resolve = (key: string) => filtering ? undefined : fullNodes.get(key);
    let snapshot: ReturnType<typeof groupCapsuleItems> | undefined;
    function read() {
      return snapshot ??= groupCapsuleItems(
        full, (key) => agentBuckets.get(key), (key) => agentClosed.get(key), running?.entries ?? [], timers,
        resolve,
      );
    }
    function subscribe(listener: () => void) {
      const release: (() => void)[] = [];
      const changed = () => { snapshot = undefined; listener(); };
      visitCapsuleChats(full, resolve, (child) => {
        const key = child.kind === "agent" ? child.key : child.agentKey;
        if (key) {
          release.push(agentBuckets.subscribe(key, changed), agentClosed.subscribe(key, changed));
        }
      });
      snapshot = undefined;
      return () => release.forEach((stop) => stop());
    }
    return { read, subscribe };
  }, [full, agentBuckets, agentClosed, fullNodes, filtering, running?.entries, timers]);
  return useSyncExternalStore(source.subscribe, source.read, source.read);
}

function Elapsed({ start, ago }: { start: string; ago?: boolean }) {
  const elapsed = useLiveElapsed(start, true);
  const { t } = useTranslation(extText);
  return elapsed && ago ? t("capsuleAgo", { elapsed }) : elapsed;
}

function DetailButton({ ctx, onClose, icon, label, note, open }: Props & {
  icon: ReactNode; label: string; note?: ReactNode; open(): void;
}) {
  const { p } = ctx;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      onPress={(event) => {
        event.stopPropagation();
        onClose();
        open();
      }}
      style={({ pressed, hovered }: { pressed: boolean; hovered?: boolean }) => ({
        flexDirection: "row", alignItems: "center", gap: 7, paddingHorizontal: 6, minHeight: ctx.compact ? 40 : 30,
        backgroundColor: pressed ? p.pressed : hovered ? p.accentTint : "transparent", borderRadius: 6,
      })}
    >
      <View style={{ width: 14, alignItems: "center" }}>{icon}</View>
      <Text numberOfLines={1} style={{ flex: 1, minWidth: 0, fontSize: 13, color: p.foreground }}>{label}</Text>
      {note ? <Text numberOfLines={1} style={{ maxWidth: "44%", color: p.muted, fontSize: 11, fontVariant: ["tabular-nums"] }}>{note}</Text> : null}
    </Pressable>
  );
}

function SessionDetail({ ctx, onClose, agent, workspace, bucket }: Props & {
  agent: AgentRef; workspace?: WorkspaceRef; bucket: DetailBucket;
}) {
  const { t } = useTranslation(extText);
  const name = useAgent(agent, (a) => a.title || a.provider);
  const details = useKeyed(ctx.agentDetails, agent.key);
  const failure = details?.failure;
  const note = bucket === "running" && details?.startedAt ? <Elapsed start={details.startedAt} />
    : bucket === "waiting" && details?.waitingOn ? t("capsuleWaitingOn", { n: details.waitingOn })
    : bucket === "failed" && failure ? t(failure)
    : bucket === "failed" && details?.failedAt ? <Elapsed start={details.failedAt} ago />
    : null;
  const props = {
    ctx, onClose, label: name ?? agent.id, note,
    open: () => ctx.openAgentRow(agent),
    icon: <StatusGlyph bucket={bucket} p={ctx.p} />,
  };
  return workspace ? <WorkspaceDetail {...props} workspace={workspace} /> : <DetailButton {...props} />;
}

function WorkspaceDetail({ workspace, ...props }: Parameters<typeof DetailButton>[0] & { workspace: WorkspaceRef }) {
  const title = useWorkspace(workspace, workspaceCustomTitle);
  return <DetailButton {...props} label={title || props.label} />;
}

function ScheduleDetail({ task, agent, ctx, onClose }: Props & { task: ScheduledDetail; agent: AgentRef }) {
  const { t } = useTranslation(extText);
  const owner = useAgent(agent, (a) => a.title || a.provider);
  const next = nextRunText(task.nextRunAt);
  const open = () => {
    const entry = task.entry ?? { type: "background", depth: 0, key: "bg:" + task.itemId, item: scheduledItem(task) };
    if (!openRunningTab(entry, agent, ctx)) ctx.openAgentRow(agent);
  };
  return (
    <DetailButton ctx={ctx} onClose={onClose} open={open}
      label={task.entry?.item.description || task.name || owner || t("runningKindHeartbeat")}
      icon={<Icon name="CalendarDays" size={14} color={ctx.p.muted} />}
      note={next ? t("bgPanelNextRun", { time: next }) : null} />
  );
}

function TerminalDetail({ item, ctx, onClose }: Props & { item: WorkspaceTerminalRowItem }) {
  const { t } = useTranslation(extText);
  const terminal = useTerminal(item.ref, (term) => ({ title: term.title, createdAt: term.createdAt }));
  if (!terminal) return null;
  return (
    <DetailButton ctx={ctx} onClose={onClose}
      label={terminal.title.trim() || t(item.isScript ? "terminalKindScript" : "terminalKindTerminal")}
      icon={<Icon name={item.isScript ? "Play" : "SquareTerminal"} color={ctx.p.muted} size={13} />}
      note={terminal.createdAt && <Elapsed start={terminal.createdAt} />}
      open={() => ctx.beginNavigation().navigation.openTerminal(item.ref)}
    />
  );
}

function Section<T>({ title, items, render, ctx }: {
  title: string; items: readonly T[]; render(item: T): ReactNode; ctx: Ctx;
}) {
  const { t } = useTranslation(extText);
  const [page, setPage] = useState(0);
  const pages = Math.ceil(items.length / PAGE_SIZE);
  const index = Math.min(page, pages - 1);
  const { p } = ctx;
  const step = (delta: number) => (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={t(delta < 0 ? "capsulePrevious" : "capsuleNext")}
      disabled={index + delta < 0 || index + delta >= pages}
      style={{ padding: ctx.compact ? 10 : 5, opacity: index + delta < 0 || index + delta >= pages ? 0.35 : 1 }}
      onPress={(event) => { event.stopPropagation(); setPage(index + delta); }}
    >
      <Icon name={delta < 0 ? "ChevronLeft" : "ChevronRight"} size={13} color={p.foreground} />
    </Pressable>
  );
  return (
    <View style={{ paddingVertical: 4 }}>
      <View style={{ flexDirection: "row", alignItems: "center", paddingHorizontal: 5, minHeight: 22 }}>
        <Text style={{ flex: 1, color: p.muted, fontWeight: "600", fontSize: 11.5 }}>{title} · {items.length}</Text>
        {pages > 1 ? (
          <>
            {step(-1)}
            <Text style={{ color: p.muted, fontSize: 11 }}>{index + 1} / {pages}</Text>
            {step(1)}
          </>
        ) : null}
      </View>
      {items.slice(index * PAGE_SIZE, (index + 1) * PAGE_SIZE).map(render)}
    </View>
  );
}

export function CapsuleDetails({ node, running, ctx, onClose }: Props & { node: TreeNode; running: RunningBadge | null }) {
  const { t } = useTranslation(extText);
  const { groups, idle, ended, scheduled } = useDetailGroups(node, running, ctx);
  const parentKey = node.kind === "agent" ? node.key : node.agentKey ?? node.primaryAgentKey;
  const parent = parentKey ? ctx.agentRefs.get(parentKey) : undefined;
  const render = (item: DetailItem, bucket: DetailBucket) => {
    if (item.kind === "session") {
      const agent = ctx.agentRefs.get(item.agentKey);
      const workspace = item.node.kind === "workspace" ? ctx.workspaceRefs.get(item.node.key) : undefined;
      return agent ? <SessionDetail key={item.key} ctx={ctx} onClose={onClose} agent={agent} bucket={bucket} workspace={workspace} /> : null;
    }
    if (!parent) return null;
    const entry = item.entry;
    const start = entry.type === "subagent" ? entry.subagent.createdAt : entry.item.startedAt;
    return (
      <DetailButton key={item.key} ctx={ctx} onClose={onClose}
        label={runningDisplayLabel(entry, (key) => t(key as Parameters<typeof t>[0]))}
        icon={<StatusGlyph bucket={bucket} p={ctx.p} />}
        note={bucket === "running" && start ? <Elapsed start={start} /> : null}
        open={() => {
          const opened = openRunningTab(entry, parent, ctx);
          if (!opened && entry.type === "background") ctx.openAgentRow(parent);
        }}
      />
    );
  };
  const footer = [idle ? t("capsuleIdle", { n: idle }) : null, ended ? t("capsuleClosed", { n: ended }) : null].filter(Boolean).join(" · ");
  return (
    <View>
      {URGENT_BUCKETS.map((bucket) => bucket !== "done" && groups[bucket].length ? (
        <Section key={bucket} title={t(SECTION_LABELS[bucket])} items={groups[bucket]} render={(item) => render(item, bucket)} ctx={ctx} />
      ) : null)}
      {scheduled.length ? (
        <Section title={t("scheduled")} items={scheduled} ctx={ctx} render={(task) => {
          const agent = ctx.agentRefs.get(task.agentKey);
          return agent ? <ScheduleDetail key={task.agentKey + task.itemId} task={task} agent={agent} ctx={ctx} onClose={onClose} /> : null;
        }} />
      ) : null}
      {running?.terminals.length ? (
        <Section title={t("terminalDisplay")} items={running.terminals} ctx={ctx}
          render={(item) => <TerminalDetail key={item.ref.key} item={item} ctx={ctx} onClose={onClose} />} />
      ) : null}
      {footer ? (
        <Text style={{ paddingHorizontal: 5, paddingVertical: 7, fontSize: 12, color: ctx.p.muted }}>{footer}</Text>
      ) : null}
    </View>
  );
}
