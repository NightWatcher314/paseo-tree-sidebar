// The session mark, filter, and descendant counters all use the same display bucket.
// Lifecycle flags remain independent so an agent paused for input still blocks archival.
import type { PluginAgentSnapshot } from "@getpaseo/plugin";
import type { ProjectTree, TreeNode } from "./tree";

export const FILTER_STATUS_BUCKETS = ["running", "waiting", "needs_input", "attention", "failed"] as const;
export type FilterStatusBucket = (typeof FILTER_STATUS_BUCKETS)[number];

export type SidebarBucket = FilterStatusBucket | "done";

/** Priority for aggregated project and descendant summaries. */
export const URGENT_BUCKETS: readonly SidebarBucket[] = [
  "needs_input",
  "failed",
  "running",
  "waiting",
  "attention",
];

export type AgentActivity = "needs_input" | "waiting";

// The directory exposes pending requests and finish subscriptions missing from PluginAgentSnapshot.
// A zero waitingOn is authoritative, even when a scheduled heartbeat is in the inventory.
export function directoryActivity(agent: {
  pendingPermissions: readonly unknown[];
  waitingOn?: number;
  backgroundWork?: { runningCount?: number; count: number } | null;
}): AgentActivity | undefined {
  if (agent.pendingPermissions.length) return "needs_input";
  const count = agent.waitingOn ?? agent.backgroundWork?.runningCount ?? agent.backgroundWork?.count ?? 0;
  return count > 0 ? "waiting" : undefined;
}

type AgentState = Pick<PluginAgentSnapshot, "status" | "requiresAttention" | "attentionReason"> & { readonly parentAgent: unknown };

export function isAgentTurnActive(status: PluginAgentSnapshot["status"]) {
  return status === "running" || status === "initializing";
}

/** Work below a row belongs to its capsule. Only this agent can change its own mark. */
export function agentBucket(a: AgentState, activity?: AgentActivity): SidebarBucket {
  if (a.status === "error" || a.attentionReason === "error") return "failed";
  if (activity === "needs_input" || (a.requiresAttention && a.attentionReason === "permission")) return "needs_input";
  if (isAgentTurnActive(a.status)) return "running";
  if (activity === "waiting") return "waiting";
  if (a.requiresAttention && a.attentionReason === "finished" && a.parentAgent === null) return "attention";
  return "done";
}

/** Keep initialization distinct from running so provider startup cannot mask the first real turn.
 * Only closed agents carry a timestamp. Streaming turns keep their key. */
export function agentStatusKey(a: AgentState & Pick<PluginAgentSnapshot, "lastActivityAt">, activity?: AgentActivity): string {
  const unread = a.requiresAttention && a.attentionReason === "finished";
  const closed = a.status === "closed" ? a.lastActivityAt || "closed" : "";
  return `${agentBucket(a, activity)}|${a.status}|${activity === "needs_input" ? 1 : 0}|${unread ? 1 : 0}|${closed}`;
}

export function parseAgentStatusKey(key: string): AgentStatusEntry & { readonly unread: boolean } {
  const [bucket, lifecycle, pending, unread, closed] = key.split("|");
  const lastActivityMs = closed ? Date.parse(closed) : undefined;
  return {
    bucket: bucket as SidebarBucket,
    activeTurn: lifecycle === "initializing" || lifecycle === "running",
    initializing: lifecycle === "initializing",
    pendingPermission: pending === "1",
    unread: unread === "1",
    closed: Boolean(closed),
    lastActivityMs: Number.isFinite(lastActivityMs) ? lastActivityMs : undefined,
  };
}

export function matchesStatusFilter(
  status: AgentStatusEntry | undefined,
  statuses: ReadonlySet<FilterStatusBucket>,
): boolean {
  if (!status) return false;
  const bucket = status.pendingPermission && status.bucket !== "failed" ? "needs_input" : status.bucket;
  return bucket !== "done" && statuses.has(bucket);
}

export interface AgentStatusEntry {
  readonly bucket: SidebarBucket;
  readonly activeTurn: boolean;
  readonly pendingPermission?: boolean;
  readonly initializing?: boolean;
  /** The host loaded a closed runtime for viewing, without a new turn. */
  readonly historyOnly?: boolean;
  /** Opening a tab can advance updatedAt before the provider even starts. */
  readonly historySortMs?: number;
  /** The lifecycle has ended. An idle agent can also display "done" and must stay visible. */
  readonly closed?: boolean;
  /** Last activity of a closed agent, for date-limited archive actions. */
  readonly lastActivityMs?: number;
}

/** A tab can stamp updatedAt, start the provider and go idle just to list commands.
 * Only carry a known closed child through that sequence. A real turn clears the marker. */
export function preserveClosedHistory(previous: AgentStatusEntry | undefined, next: AgentStatusEntry): AgentStatusEntry {
  if (!previous || (!previous.closed && !previous.historyOnly) || previous.bucket !== "done") return next;
  const historySortMs = previous.historySortMs ?? previous.lastActivityMs;
  if (next.closed) {
    // Keep real activity timestamps for archive cutoffs, even when the sort order is stable.
    if (!previous.closed || next.bucket !== "done" || historySortMs === next.lastActivityMs) return next;
    return { ...next, historySortMs };
  }
  if (next.bucket !== "done" && !(next.initializing && next.bucket === "running")) return next;
  return { ...next, historyOnly: true, bucket: "done", activeTurn: false, historySortMs };
}

export interface NodeDescendantSummary {
  /** Total number of descendant nodes (workspaces + agents) under this node. */
  readonly totalCount: number;
  /** Number of descendant agents currently in the `"running"` bucket. */
  readonly runningCount: number;
  /** Number of descendant agents currently waiting on background work or sub-agents. */
  readonly waitingCount: number;
  /** True if any descendant agent has an active turn (`running` or `initializing`). */
  readonly hasActiveDescendants: boolean;
  /** True if any descendant agent currently has a pending permission request. */
  readonly hasPendingPermission: boolean;
  /** Most urgent bucket across all descendant agents, or `"done"` if none is urgent. */
  readonly urgentBelow: SidebarBucket;
  /** Descendant agents waiting for input (a permission or a question). */
  readonly needsCount: number;
  /** Descendant agents whose last turn failed. */
  readonly failedCount: number;
}

export function urgentRank(bucket: SidebarBucket): number {
  const idx = URGENT_BUCKETS.indexOf(bucket);
  return idx === -1 ? URGENT_BUCKETS.length : idx;
}

export function rankToBucket(rank: number): SidebarBucket {
  return rank < URGENT_BUCKETS.length ? URGENT_BUCKETS[rank]! : "done";
}

/**
 * Single bottom-up O(N) pass over the project forest that computes each node's descendant
 * count, running count, active-turn flag, pending-permission flag, and most urgent state.
 * Replaces per-row `useAgents` subscriptions and recursive render-time tree walks.
 */
export function computeDescendantSummaries(
  blocks: readonly ProjectTree[],
  agentStatus: ReadonlyMap<string, AgentStatusEntry>,
): ReadonlyMap<string, NodeDescendantSummary> {
  const summaries = new Map<string, NodeDescendantSummary>();

  const visit = (node: TreeNode): NodeDescendantSummary => {
    let totalCount = 0;
    let runningCount = 0;
    let waitingCount = 0;
    let needsCount = 0;
    let failedCount = 0;
    let hasActiveDescendants = false;
    let hasPendingPermission = false;
    let bestRank = URGENT_BUCKETS.length;

    for (const child of node.children) {
      const childSummary = visit(child);
      totalCount += 1 + childSummary.totalCount;
      runningCount += childSummary.runningCount;
      waitingCount += childSummary.waitingCount;
      needsCount += childSummary.needsCount;
      failedCount += childSummary.failedCount;
      if (childSummary.hasActiveDescendants) hasActiveDescendants = true;
      if (childSummary.hasPendingPermission) hasPendingPermission = true;
      const childBelowRank = urgentRank(childSummary.urgentBelow);
      if (childBelowRank < bestRank) bestRank = childBelowRank;

      const childAgentKey = child.kind === "agent" ? child.key : child.agentKey;
      if (childAgentKey) {
        const status = agentStatus.get(childAgentKey);
        if (status) {
          if (status.bucket === "running") runningCount += 1;
          else if (status.bucket === "waiting") waitingCount += 1;
          else if (status.bucket === "needs_input") needsCount += 1;
          else if (status.bucket === "failed") failedCount += 1;
          if (status.activeTurn) hasActiveDescendants = true;
          if (status.pendingPermission) hasPendingPermission = true;
          const ownRank = urgentRank(status.bucket);
          if (ownRank < bestRank) bestRank = ownRank;
        }
      }
    }

    const summary: NodeDescendantSummary = {
      totalCount,
      runningCount,
      waitingCount,
      hasActiveDescendants,
      hasPendingPermission,
      urgentBelow: rankToBucket(bestRank),
      needsCount,
      failedCount,
    };
    summaries.set(node.key, summary);
    return summary;
  };

  for (const block of blocks) {
    for (const root of block.roots) {
      visit(root);
    }
  }

  return summaries;
}

export function sameDescendantSummary(a: NodeDescendantSummary, b: NodeDescendantSummary): boolean {
  return (
    a.totalCount === b.totalCount &&
    a.runningCount === b.runningCount &&
    a.waitingCount === b.waitingCount &&
    a.needsCount === b.needsCount &&
    a.failedCount === b.failedCount &&
    a.hasActiveDescendants === b.hasActiveDescendants &&
    a.hasPendingPermission === b.hasPendingPermission &&
    a.urgentBelow === b.urgentBelow
  );
}

/** Count descendants and work directly owned by the row. A waiting agent is not busy. */
export function capsuleCounts(
  summary?: Partial<Pick<NodeDescendantSummary, "totalCount" | "runningCount" | "needsCount" | "failedCount">> | null,
  running?: { readonly count?: number; readonly active?: number; readonly failedCount?: number } | null,
) {
  return {
    total: (summary?.totalCount ?? 0) + (running?.count ?? 0),
    busy: (summary?.runningCount ?? 0) + (running?.active ?? 0),
    needs: summary?.needsCount ?? 0,
    failed: (summary?.failedCount ?? 0) + (running?.failedCount ?? 0),
  };
}
