/**
 * Running work shown under a session row: the provider's own sub-agents and workflows
 * (Claude Code Agent/Task/Workflow, Codex sub-threads) and the background work an agent left
 * running (shells, monitors, heartbeats). Paseo reports the two on separate tracks.
 */

export type ProviderSubagentStatus = "running" | "completed" | "failed" | "canceled";

export interface ProviderSubagent {
  readonly id: string;
  readonly parentAgentId: string;
  readonly parentSubagentId?: string | null;
  readonly provider: string;
  readonly title: string | null;
  readonly description: string | null;
  readonly subtitle?: string | null;
  readonly status: ProviderSubagentStatus;
  readonly createdAt: string;
  readonly updatedAt: string;
}

/** The `agent.provider_subagents.update` payloads this sidebar acts on; timeline rows are ignored. */
export type ProviderSubagentUpdate =
  | { readonly kind: "upsert"; readonly subagent: ProviderSubagent }
  | { readonly kind: "remove"; readonly parentAgentId: string; readonly subagentId: string }
  | { readonly kind: "timeline" };

export interface BackgroundWorkItem {
  readonly id: string;
  readonly kind: string;
  readonly description: string | null;
  readonly command?: string;
  readonly startedAt: string;
  readonly canStop?: boolean;
  readonly stopToken?: string;
}

/** Parent agent id → sub-agent id → sub-agent. Only running and failed sub-agents are kept. */
export type SubagentIndex = ReadonlyMap<string, ReadonlyMap<string, ProviderSubagent>>;

const kept = (status: ProviderSubagentStatus) => status === "running" || status === "failed";

function withParent(
  index: SubagentIndex,
  parentAgentId: string,
  change: (current: ReadonlyMap<string, ProviderSubagent>) => ReadonlyMap<string, ProviderSubagent>,
): SubagentIndex {
  const current = index.get(parentAgentId) ?? new Map<string, ProviderSubagent>();
  const next = change(current);
  if (next === current) return index;
  const result = new Map(index);
  if (next.size === 0) result.delete(parentAgentId);
  else result.set(parentAgentId, next);
  return result;
}

/** Applies one update; returns the same index when nothing visible changed. */
export function applySubagentUpdate(index: SubagentIndex, update: ProviderSubagentUpdate): SubagentIndex {
  if (update.kind === "timeline") return index;
  if (update.kind === "remove") {
    return withParent(index, update.parentAgentId, (current) => {
      if (!current.has(update.subagentId)) return current;
      const next = new Map(current);
      next.delete(update.subagentId);
      return next;
    });
  }
  const sub = update.subagent;
  return withParent(index, sub.parentAgentId, (current) => {
    const previous = current.get(sub.id);
    if (!kept(sub.status)) {
      if (!previous) return current;
      const next = new Map(current);
      next.delete(sub.id);
      return next;
    }
    if (
      previous &&
      previous.status === sub.status &&
      previous.updatedAt === sub.updatedAt &&
      previous.title === sub.title &&
      previous.description === sub.description &&
      previous.subtitle === sub.subtitle
    ) {
      return current;
    }
    const next = new Map(current);
    next.set(sub.id, sub);
    return next;
  });
}

export interface SeedSubagentOptions {
  /**
   * Whether failed sub-agents from the listed history should be added when not already shown.
   * False for already-read sessions on initial load so acknowledged failures from past days stay gone.
   */
  readonly includeFailed?: boolean;
  /** ISO timestamp taken before the list request, so updates newer than the request win. */
  readonly requestedAt?: string;
}

/** Seeds a parent's sub-agents from a full list (when the host can list them). */
export function seedSubagents(
  index: SubagentIndex,
  parentAgentId: string,
  list: readonly ProviderSubagent[],
  options: SeedSubagentOptions = {},
): SubagentIndex {
  const includeFailed = options.includeFailed ?? true;
  const requestedAt = options.requestedAt;
  return withParent(index, parentAgentId, (current) => {
    const next = new Map<string, ProviderSubagent>();
    for (const sub of list) {
      if (sub.parentAgentId !== parentAgentId || !kept(sub.status)) continue;
      const existing = current.get(sub.id);
      if (sub.status === "failed" && !includeFailed && !existing) continue;
      next.set(sub.id, existing && existing.updatedAt > sub.updatedAt ? existing : sub);
    }
    if (requestedAt) {
      for (const [id, existing] of current) {
        if (!next.has(id) && existing.updatedAt > requestedAt) next.set(id, existing);
      }
    }
    if (next.size === current.size && [...next].every(([id, sub]) => current.get(id) === sub)) return current;
    return next;
  });
}

/** Drops a parent's failed sub-agents once the user has opened the parent. */
export function clearFailed(index: SubagentIndex, parentAgentId: string): SubagentIndex {
  return withParent(index, parentAgentId, (current) => {
    if (![...current.values()].some((sub) => sub.status === "failed")) return current;
    return new Map([...current].filter(([, sub]) => sub.status !== "failed"));
  });
}

/** Drops one non-running sub-agent (for example a dismissed failure) from its parent's list. */
export function dismissSubagent(index: SubagentIndex, parentAgentId: string, subagentId: string): SubagentIndex {
  return withParent(index, parentAgentId, (current) => {
    const target = current.get(subagentId);
    if (!target || target.status === "running") return current;
    const next = new Map(current);
    next.delete(subagentId);
    return next;
  });
}

export type RunningEntry =
  | { readonly type: "subagent"; readonly key: string; readonly depth: number; readonly subagent: ProviderSubagent }
  | { readonly type: "background"; readonly key: string; readonly depth: 0; readonly item: BackgroundWorkItem };

/**
 * Sub-agents first, nested under the sub-agent that started them (oldest first), then background
 * work by start time. A sub-agent whose parent sub-agent is not shown sits at the top level.
 */
export function runningEntries(
  subagents: ReadonlyMap<string, ProviderSubagent> | undefined,
  background: readonly BackgroundWorkItem[],
): RunningEntry[] {
  const entries: RunningEntry[] = [];
  const all = [...(subagents?.values() ?? [])].sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  const children = new Map<string | null, ProviderSubagent[]>();
  for (const sub of all) {
    const parent = sub.parentSubagentId && subagents?.has(sub.parentSubagentId) ? sub.parentSubagentId : null;
    const list = children.get(parent) ?? [];
    list.push(sub);
    children.set(parent, list);
  }
  const seen = new Set<string>();
  const walk = (parent: string | null, depth: number) => {
    for (const sub of children.get(parent) ?? []) {
      if (seen.has(sub.id)) continue;
      seen.add(sub.id);
      entries.push({ type: "subagent", key: `sub:${sub.id}`, depth, subagent: sub });
      walk(sub.id, depth + 1);
    }
  };
  walk(null, 0);
  for (const item of [...background].sort((a, b) => a.startedAt.localeCompare(b.startedAt))) {
    entries.push({ type: "background", key: `bg:${item.id}`, depth: 0, item });
  }
  return entries;
}

/**
 * Shows at most `max` entries, failed sub-agents (and an actively viewed `keepKey`) first so a
 * failure or the open sub-agent tab is never hidden in the overflow.
 */
export function capEntries(
  entries: readonly RunningEntry[],
  max: number,
  keepKey?: string | null,
): { visible: RunningEntry[]; hidden: number } {
  if (entries.length <= max) return { visible: [...entries], hidden: 0 };
  const priority = (e: RunningEntry) =>
    (keepKey && e.key === keepKey) || (e.type === "subagent" && e.subagent.status === "failed");
  const pinned = entries.filter(priority);
  const rest = entries.filter((e) => !priority(e));
  const visible = [...pinned, ...rest].slice(0, Math.max(0, max));
  const shown = new Set(visible.map((e) => e.key));
  return { visible: entries.filter((e) => shown.has(e.key)), hidden: entries.length - visible.length };
}

export function entryLabel(entry: RunningEntry): string {
  if (entry.type === "subagent") {
    const sub = entry.subagent;
    // `description` is the task given to this sub-agent; `title` is often the agent type ("Explore")
    // shared across a fan-out, so preferring `description` tells sibling sub-agents apart.
    return sub.description?.trim() || sub.title?.trim() || sub.provider;
  }
  return entry.item.description?.trim() || entry.item.command?.trim() || entry.item.kind;
}

/** Secondary text beside the title: the sub-agent's subtitle/type or the shell's command when distinct. */
export function entryDetail(entry: RunningEntry): string | null {
  const label = entryLabel(entry);
  let detail: string | undefined;
  if (entry.type === "subagent") {
    const sub = entry.subagent;
    detail = sub.subtitle?.trim() || (sub.description?.trim() ? sub.title?.trim() : undefined);
  } else {
    detail = entry.item.command?.trim();
  }
  // Claude subtitles start with the agent type, which is often the label when `description` is absent.
  if (detail?.startsWith(`${label} · `)) detail = detail.slice(label.length + 3).trim();
  return detail && detail !== label ? detail : null;
}

/** Compact human duration from an ISO start time (`14s`, `3m 04s`, `1h 12m`, `2d 3h`); null when invalid. */
export function formatElapsed(startedAt: string, nowMs = Date.now()): string | null {
  if (!startedAt) return null;
  const start = Date.parse(startedAt);
  if (!Number.isFinite(start)) return null;
  const totalSeconds = Math.max(0, Math.floor((nowMs - start) / 1000));
  if (totalSeconds < 60) return `${totalSeconds}s`;
  const totalMinutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  if (totalMinutes < 60) {
    return totalMinutes < 10 && seconds > 0 ? `${totalMinutes}m ${String(seconds).padStart(2, "0")}s` : `${totalMinutes}m`;
  }
  const totalHours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  if (totalHours < 24) return minutes > 0 ? `${totalHours}h ${minutes}m` : `${totalHours}h`;
  const days = Math.floor(totalHours / 24);
  const hours = totalHours % 24;
  return hours > 0 ? `${days}d ${hours}h` : `${days}d`;
}

export function entryIcon(entry: RunningEntry): string {
  // Paseo does not tell sub-agents and workflows apart on this track, so both use one glyph.
  if (entry.type === "subagent") return entry.subagent.status === "failed" ? "CircleX" : "Bot";
  if (entry.item.kind === "shell") return "Terminal";
  if (entry.item.kind === "monitor") return "Activity";
  if (entry.item.kind === "heartbeat") return "CalendarDays";
  return "Clock";
}

export function hasFailed(entries: readonly RunningEntry[]): boolean {
  return entries.some((e) => e.type === "subagent" && e.subagent.status === "failed");
}

export interface EntryTrail {
  /** One flag per nesting level inside the running list: whether that ancestor's line goes on. */
  readonly continues: readonly boolean[];
  readonly last: boolean;
}

/**
 * Tree connectors for the running rows. `tailAfter` is true when more rows follow the list at its
 * top level (an overflow row or the session's child sessions), so top-level lines keep going.
 */
export function entryTrails(entries: readonly { readonly depth: number }[], tailAfter: boolean): EntryTrail[] {
  const last = entries.map((entry, i) => {
    for (let j = i + 1; j < entries.length; j++) {
      if (entries[j].depth < entry.depth) return true;
      if (entries[j].depth === entry.depth) return false;
    }
    return entry.depth === 0 ? !tailAfter : true;
  });
  const ancestors: boolean[] = [];
  return entries.map((entry, i) => {
    ancestors.length = entry.depth;
    const trail = { continues: ancestors.map((isLast) => !isLast), last: last[i] };
    ancestors[entry.depth] = last[i];
    return trail;
  });
}

/**
 * Background work that mostly waits (a heartbeat or a schedule between runs) rather than works:
 * every kind but shells and monitors. It shows no spinner and starts folded.
 */
export function isWaitingEntry(entry: RunningEntry): boolean {
  return entry.type === "background" && entry.item.kind !== "shell" && entry.item.kind !== "monitor";
}

/** Running work starts open when something in it is working, folded when it only waits. */
export function runningOpenByDefault(entries: readonly RunningEntry[]): boolean {
  return entries.some((entry) => !isWaitingEntry(entry));
}
