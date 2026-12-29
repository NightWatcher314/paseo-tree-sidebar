// The session mark, filter, and descendant counters all use the same display bucket.
// Lifecycle flags remain independent so an agent paused for input still blocks archival.
import type { PluginAgentSnapshot } from "@getpaseo/plugin";
import { linkedTargets, visitWorkspaces, type ProjectTree, type TreeNode } from "./tree";

export const FILTER_STATUS_BUCKETS = ["running", "waiting", "needs_input", "attention", "failed"] as const;
export type FilterStatusBucket = (typeof FILTER_STATUS_BUCKETS)[number];

export type SidebarBucket = FilterStatusBucket | "done";

/** Order of the separate sections in the activity popover. */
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

/** True when an agent is a root of its own workspace (no parent, self-parent, or parent outside this workspace). */
export function isWorkspaceRootAgent(
  agentKey: string,
  agentParent: ReadonlyMap<string, string | null>,
  agentWorkspace: ReadonlyMap<string, string>,
): boolean {
  const workspace = agentWorkspace.get(agentKey);
  if (workspace === undefined) return false;
  const parent = agentParent.get(agentKey);
  return !parent || parent === agentKey || agentWorkspace.get(parent) !== workspace;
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
export function agentStatusKey(a: AgentState & Pick<PluginAgentSnapshot, "lastActivityAt"> & { backgroundWork?: { count: number } }, activity?: AgentActivity): string {
  const unread = a.requiresAttention && a.attentionReason === "finished";
  const closed = a.status === "closed" ? a.lastActivityAt || "closed" : "";
  return `${agentBucket(a, activity)}|${a.status}|${activity === "needs_input" ? 1 : 0}|${unread ? 1 : 0}|${closed}|${a.backgroundWork?.count ?? 0}`;
}

export function parseAgentStatusKey(key: string): AgentStatusEntry & { readonly unread: boolean; readonly backgroundCount: number } {
  const [bucket, lifecycle, pending, unread, closed, background] = key.split("|");
  const lastActivityMs = closed ? Date.parse(closed) : undefined;
  return {
    bucket: bucket as SidebarBucket,
    activeTurn: lifecycle === "initializing" || lifecycle === "running",
    initializing: lifecycle === "initializing",
    pendingPermission: pending === "1",
    unread: unread === "1",
    backgroundCount: Number(background) || 0,
    closed: Boolean(closed),
    lastActivityMs: Number.isFinite(lastActivityMs) ? lastActivityMs : undefined,
  };
}

/** A terminal error can carry a stale permission flag. All display surfaces use the same state. */
export function displayBucket(status: AgentStatusEntry): SidebarBucket {
  return status.pendingPermission && status.bucket !== "failed" ? "needs_input" : status.bucket;
}

export function matchesStatusFilter(
  status: AgentStatusEntry | undefined,
  statuses: ReadonlySet<FilterStatusBucket>,
): boolean {
  if (!status) return false;
  const bucket = displayBucket(status);
  return bucket !== "done" && statuses.has(bucket);
}

export interface AgentStatusEntry {
  readonly bucket: SidebarBucket;
  readonly activeTurn: boolean;
  readonly pendingPermission?: boolean;
  readonly initializing?: boolean;
  /** The host loaded a closed runtime for viewing, without a new turn. */
  readonly historyOnly?: boolean;
  /** Last observed activity before a history-only open. Used for grouping, sorting and labels. */
  readonly historySortMs?: number;
  /** The lifecycle has ended. An idle agent can also display "done" and must stay visible. */
  readonly closed?: boolean;
  /** Last activity of a closed agent, for date-limited archive actions. */
  readonly lastActivityMs?: number;
}

/** A tab can stamp updatedAt, start the provider and go idle just to list commands.
 * Carry a known closed chat through viewing and unloading. A real turn clears the marker. */
export function preserveClosedHistory(previous: AgentStatusEntry | undefined, next: AgentStatusEntry): AgentStatusEntry {
  if (!previous || (!previous.closed && !previous.historyOnly) || previous.bucket !== "done") return next;
  const historySortMs = previous.historySortMs ?? previous.lastActivityMs;
  if (next.closed) {
    // Unloading releases the archive guard. Keep the host's timestamp for archive cutoffs.
    if (next.bucket !== "done" || historySortMs === undefined || historySortMs === next.lastActivityMs) return next;
    return { ...next, historySortMs };
  }
  if (next.bucket !== "done" && !(next.initializing && next.bucket === "running")) return next;
  return { ...next, historyOnly: true, bucket: "done", activeTurn: false, historySortMs };
}

export interface NodeDescendantSummary {
  /** Only set for workspaces with nested workspaces. Archive and project totals use this scope. */
  readonly local?: NodeDescendantSummary;
  /** Total number of descendant chats, including compact workspace titles. */
  readonly totalCount: number;
  /** Number of descendant agents currently in the `"running"` bucket. */
  readonly runningCount: number;
  /** Number of descendant agents currently waiting on background work or sub-agents. */
  readonly waitingCount: number;
  /** Finished conversations needing attention. Finished workers stay quiet. */
  readonly unreadCount: number;
  /** True if any descendant agent has an active turn (`running` or `initializing`). */
  readonly hasActiveDescendants: boolean;
  /** True if any descendant agent currently has a pending permission request. */
  readonly hasPendingPermission: boolean;
  /** Descendant agents waiting for input (a permission or a question). */
  readonly needsCount: number;
  /** Descendant agents whose last turn failed. */
  readonly failedCount: number;
}

/**
 * Single bottom-up O(N) pass over the project forest that computes each node's descendant
 * counts by status, active turns and pending permissions.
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
    let unreadCount = 0;
    let needsCount = 0;
    let failedCount = 0;
    let hasActiveDescendants = false;
    let hasPendingPermission = false;

    // Process owned chats first, even when sorting interleaves workspace rows.
    const nested = node.kind === "workspace" && node.children.some(child => child.kind === "workspace");
    const snapshot = (): NodeDescendantSummary => ({
      totalCount, runningCount, waitingCount, unreadCount, needsCount, failedCount,
      hasActiveDescendants, hasPendingPermission,
    });
    const add = (child: TreeNode) => {
      const childSummary = visit(child);
      totalCount += childSummary.totalCount;
      runningCount += childSummary.runningCount;
      waitingCount += childSummary.waitingCount;
      unreadCount += childSummary.unreadCount;
      needsCount += childSummary.needsCount;
      failedCount += childSummary.failedCount;
      if (childSummary.hasActiveDescendants) hasActiveDescendants = true;
      if (childSummary.hasPendingPermission) hasPendingPermission = true;

      if (child.contextOnly) return;
      const childAgentKey = child.kind === "agent" ? child.key : child.agentKey;
      if (childAgentKey) {
        totalCount++;
        const status = agentStatus.get(childAgentKey);
        if (status) {
          const bucket = displayBucket(status);
          if (bucket === "running") runningCount += 1;
          else if (bucket === "waiting") waitingCount += 1;
          else if (bucket === "attention") unreadCount += 1;
          else if (bucket === "needs_input") needsCount += 1;
          else if (bucket === "failed") failedCount += 1;
          if (status.activeTurn) hasActiveDescendants = true;
          if (status.pendingPermission) hasPendingPermission = true;
        }
      }
    };
    for (const child of node.children) if (!nested || child.kind === "agent") add(child);
    const local = nested ? snapshot() : undefined;
    if (nested) for (const child of node.children) if (child.kind === "workspace") add(child);
    const summary = local ? { ...snapshot(), local } : snapshot();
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

const countByBucket = {
  running: "runningCount", waiting: "waitingCount", attention: "unreadCount",
  needs_input: "needsCount", failed: "failedCount",
} as const;

/** Only the workspace capsule excludes the chat represented by the title.
 * Search can omit that chat or keep it solely as a path to matching children. */
export function capsuleSummaryForNode(
  node: TreeNode,
  summary: NodeDescendantSummary | undefined,
  primaryBucket: SidebarBucket | undefined,
): NodeDescendantSummary | undefined {
  if (!summary || node.kind !== "workspace" || !node.primaryAgentKey) return summary;
  const primary = node.primaryAgentKey;
  function includesPrimary(child: TreeNode): boolean {
    if (child.kind === "agent" && child.key === primary) return !child.contextOnly;
    return child.children.some(includesPrimary);
  }
  if (!node.children.some(includesPrimary)) return summary;
  const counts = { ...summary, totalCount: Math.max(0, summary.totalCount - 1) };
  if (primaryBucket && primaryBucket !== "done") {
    const field = countByBucket[primaryBucket];
    counts[field] = Math.max(0, counts[field] - 1);
  }
  return counts;
}

/** What needs a look in the workspaces a root dispatched into. */
export interface LinkedActivity {
  readonly runningCount: number;
  readonly needsCount: number;
  readonly failedCount: number;
}

/**
 * Activity from dispatch targets, kept apart from the descendant summary: status filters and
 * project marks count each workspace in its own project only. Totals, waiting and unread stay
 * out for the same reason. Only roots with such activity get an entry.
 */
export function computeLinkedActivity(
  blocks: readonly ProjectTree[],
  agentStatus: ReadonlyMap<string, AgentStatusEntry>,
  summaries: ReadonlyMap<string, NodeDescendantSummary>,
): ReadonlyMap<string, LinkedActivity> {
  const roots = new Map<string, TreeNode>();
  let hasLinks = false;
  for (const block of blocks) visitWorkspaces(block.roots, node => {
    roots.set(node.key, node);
    if (node.kind === "workspace" && node.linkedWorkspaces?.length) hasLinks = true;
  });
  const result = new Map<string, LinkedActivity>();
  if (!hasLinks) return result;
  for (const root of roots.values()) {
    if (root.kind !== "workspace" || (!root.linkedWorkspaces && !summaries.get(root.key)?.local)) continue;
    let runningCount = 0, needsCount = 0, failedCount = 0;
    for (const target of linkedTargets(root, (key) => roots.get(key))) {
      const summary = summaries.get(target.key);
      const below = summary?.local ?? summary;
      const own = target.kind === "workspace" && target.agentKey ? agentStatus.get(target.agentKey) : undefined;
      const bucket = own && displayBucket(own);
      runningCount += (below?.runningCount ?? 0) + Number(bucket === "running");
      needsCount += (below?.needsCount ?? 0) + Number(bucket === "needs_input");
      failedCount += (below?.failedCount ?? 0) + Number(bucket === "failed");
    }
    if (runningCount || needsCount || failedCount) result.set(root.key, { runningCount, needsCount, failedCount });
  }
  return result;
}

export function sameLinkedActivity(a: LinkedActivity, b: LinkedActivity): boolean {
  return a.runningCount === b.runningCount && a.needsCount === b.needsCount && a.failedCount === b.failedCount;
}

export function sameDescendantSummary(a: NodeDescendantSummary, b: NodeDescendantSummary): boolean {
  return (
    (a.local === b.local || (!!a.local && !!b.local && sameDescendantSummary(a.local, b.local))) &&
    a.totalCount === b.totalCount &&
    a.runningCount === b.runningCount &&
    a.waitingCount === b.waitingCount &&
    a.unreadCount === b.unreadCount &&
    a.needsCount === b.needsCount &&
    a.failedCount === b.failedCount &&
    a.hasActiveDescendants === b.hasActiveDescendants &&
    a.hasPendingPermission === b.hasPendingPermission
  );
}

/** Count descendants and work directly owned by the row. A waiting agent is not busy. */
export function capsuleCounts(
  summary?: Partial<Pick<NodeDescendantSummary, "totalCount" | "runningCount" | "needsCount" | "failedCount" | "waitingCount" | "unreadCount">> | null,
  running?: { readonly count?: number; readonly active?: number; readonly failedCount?: number } | null,
) {
  return {
    total: (summary?.totalCount ?? 0) + (running?.count ?? 0),
    busy: (summary?.runningCount ?? 0) + (running?.active ?? 0),
    needs: summary?.needsCount ?? 0,
    waiting: summary?.waitingCount ?? 0,
    unread: summary?.unreadCount ?? 0,
    failed: (summary?.failedCount ?? 0) + (running?.failedCount ?? 0),
  };
}

/** Archive cascades through Paseo's agent parents, even across different workspaces. */
export function archiveLineage(
  parents: ReadonlyMap<string, string | null>,
  status: ReadonlyMap<string, AgentStatusEntry>,
): ReadonlyMap<string, Pick<NodeDescendantSummary, "totalCount" | "hasActiveDescendants">> {
  const result = new Map<string, { totalCount: number; hasActiveDescendants: boolean }>();
  const remaining = new Map<string, number>();
  for (const parent of parents.values()) {
    if (parent && parents.has(parent)) remaining.set(parent, (remaining.get(parent) ?? 0) + 1);
  }
  const leaves = [...parents.keys()].filter((key) => !remaining.has(key));
  while (leaves.length) {
    const child = leaves.pop()!;
    const parent = parents.get(child);
    if (!parent || !parents.has(parent)) continue;
    const below = result.get(child);
    const summary = result.get(parent) ?? { totalCount: 0, hasActiveDescendants: false };
    summary.totalCount += 1 + (below?.totalCount ?? 0);
    summary.hasActiveDescendants ||= Boolean(status.get(child)?.activeTurn || below?.hasActiveDescendants);
    result.set(parent, summary);
    const pending = remaining.get(parent)! - 1;
    if (!pending) {
      remaining.delete(parent);
      leaves.push(parent);
    } else remaining.set(parent, pending);
  }
  // A cyclic graph has no safe cascade.
  for (const key of remaining.keys()) result.set(key, { totalCount: 0, hasActiveDescendants: true });
  return result;
}
