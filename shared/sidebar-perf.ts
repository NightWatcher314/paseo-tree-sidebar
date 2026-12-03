// Pure sidebar performance helpers: coarse activity bucketing and O(N) tree status aggregation.
import type { ProjectTree, TreeNode } from "./tree";

export type SidebarBucket = "needs_input" | "failed" | "running" | "attention" | "done";

/** States worth surfacing on a folded row, most urgent first. Mirrors `URGENT` in `client/marks.tsx`. */
export const URGENT_BUCKETS: readonly SidebarBucket[] = [
  "needs_input",
  "failed",
  "running",
  "attention",
];

/** Bucket width (ms) used to quantize `lastActivityAt` in `last_activity` sort mode. */
export const ACTIVITY_BUCKET_MS = 15_000;

export function quantizeActivityMs(ms: number, bucketMs: number = ACTIVITY_BUCKET_MS): number {
  if (!Number.isFinite(ms) || ms <= 0) return 0;
  if (!Number.isFinite(bucketMs) || bucketMs <= 1) return Math.floor(ms);
  return Math.floor(ms / bucketMs) * bucketMs;
}

interface WorkCounts {
  total: number;
  running: number;
  failed: number;
}

export interface AgentStatusEntry {
  readonly work?: WorkCounts;
  readonly bucket: SidebarBucket;
  readonly activeTurn: boolean;
  readonly pendingPermission?: boolean;
}

export interface NodeDescendantSummary {
  readonly workspaceWork?: WorkCounts;
  /** Total number of descendant nodes (workspaces + agents) under this node. */
  readonly totalCount: number;
  /** Number of descendant agents currently in the `"running"` bucket. */
  readonly runningCount: number;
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

function urgentRank(bucket: SidebarBucket): number {
  const idx = URGENT_BUCKETS.indexOf(bucket);
  return idx === -1 ? URGENT_BUCKETS.length : idx;
}

function rankToBucket(rank: number): SidebarBucket {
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

  const visit = (node: TreeNode, inheritedWork?: WorkCounts): NodeDescendantSummary => {
    const group = node.kind === "workspace" && node.groupAgents !== undefined;
    const work = inheritedWork ?? (group ? { total: 0, running: 0, failed: 0 } : undefined);
    let totalCount = 0;
    let runningCount = 0;
    let needsCount = 0;
    let failedCount = 0;
    let hasActiveDescendants = false;
    let hasPendingPermission = false;
    let bestRank = URGENT_BUCKETS.length;

    for (const child of node.children) {
      const childSummary = visit(child, work);
      totalCount += 1 + childSummary.totalCount;
      runningCount += childSummary.runningCount;
      needsCount += childSummary.needsCount;
      failedCount += childSummary.failedCount;
      if (childSummary.hasActiveDescendants) hasActiveDescendants = true;
      if (childSummary.hasPendingPermission) hasPendingPermission = true;
      const childBelowRank = urgentRank(childSummary.urgentBelow);
      if (childBelowRank < bestRank) bestRank = childBelowRank;

      const childAgentKey = child.kind === "agent" ? child.key : child.agentKey;
      if (childAgentKey) addAgent(childAgentKey);
    }
    if (node.kind === "workspace" && node.pointers) {
      for (const pointer of node.pointers) {
        totalCount += pointer.agents.length;
        for (const agent of pointer.agents) addAgent(agent);
      }
    }

    function addAgent(agentKey: string) {
      const status = agentStatus.get(agentKey);
      if (!status) return;
      if (work && status.work) {
        work.total += status.work.total;
        work.running += status.work.running;
        work.failed += status.work.failed;
      }
      if (status.bucket === "running") runningCount += 1;
      else if (status.bucket === "needs_input") needsCount += 1;
      else if (status.bucket === "failed") failedCount += 1;
      if (status.activeTurn) hasActiveDescendants = true;
      if (status.pendingPermission) hasPendingPermission = true;
      const ownRank = urgentRank(status.bucket);
      if (ownRank < bestRank) bestRank = ownRank;
    }

    const summary: NodeDescendantSummary = {
      ...(group && !inheritedWork && work?.total ? { workspaceWork: work } : {}),
      totalCount,
      runningCount,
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

/**
 * Single O(P) pass computing each project's `{ index, last }` position within its host section.
 */
export function computeProjectIndex(
  blocks: readonly { readonly projectKey: string }[],
  hostOf: (projectKey: string) => string | null,
): ReadonlyMap<string, { index: number; last: number }> {
  const byHost = new Map<string | null, string[]>();
  for (const block of blocks) {
    const host = hostOf(block.projectKey);
    let list = byHost.get(host);
    if (!list) {
      list = [];
      byHost.set(host, list);
    }
    list.push(block.projectKey);
  }
  const map = new Map<string, { index: number; last: number }>();
  for (const keys of byHost.values()) {
    const last = keys.length - 1;
    for (let index = 0; index < keys.length; index += 1) {
      map.set(keys[index]!, { index, last });
    }
  }
  return map;
}

/**
 * Computes which projects have at least one pending-permission agent anywhere in their tree,
 * reusing the already-computed `descendantSummary` map in O(R) without recursive walks.
 */
export function computeProjectPendingPermissions(
  blocks: readonly ProjectTree[],
  summaries: ReadonlyMap<string, NodeDescendantSummary>,
  agentStatus: ReadonlyMap<string, AgentStatusEntry>,
): ReadonlySet<string> {
  const pending = new Set<string>();
  for (const block of blocks) {
    for (const root of block.roots) {
      if (summaries.get(root.key)?.hasPendingPermission) {
        pending.add(block.projectKey);
        break;
      }
      const rootAgentKey = root.kind === "agent" ? root.key : root.agentKey;
      if (rootAgentKey && agentStatus.get(rootAgentKey)?.pendingPermission) {
        pending.add(block.projectKey);
        break;
      }
    }
  }
  return pending;
}

export const PROJECT_INDICATOR_SEP = "\u001f";

/**
 * Computes the most urgent workspace indicator per project from one grouped `useWorkspaces`
 * query (`${projectKey}\u001f${indicator}`), replacing 4 `useWorkspaces` hooks per ProjectRow.
 */
export function computeProjectUrgency(
  groups: readonly { readonly key: string; readonly items: readonly unknown[] }[],
): ReadonlyMap<string, SidebarBucket> {
  const bestRankByProject = new Map<string, number>();

  for (const group of groups) {
    if (group.items.length === 0) continue;
    const sepIndex = group.key.lastIndexOf(PROJECT_INDICATOR_SEP);
    if (sepIndex <= 0) continue;
    const projectKey = group.key.slice(0, sepIndex);
    const indicator = group.key.slice(sepIndex + 1) as SidebarBucket;
    const rank = urgentRank(indicator);
    if (rank >= URGENT_BUCKETS.length) continue;
    const prev = bestRankByProject.get(projectKey);
    if (prev === undefined || rank < prev) {
      bestRankByProject.set(projectKey, rank);
    }
  }

  const result = new Map<string, SidebarBucket>();
  for (const [projectKey, rank] of bestRankByProject) {
    result.set(projectKey, rankToBucket(rank));
  }
  return result;
}

export function sameDescendantSummary(a: NodeDescendantSummary, b: NodeDescendantSummary): boolean {
  return (
    a.workspaceWork?.total === b.workspaceWork?.total &&
    a.workspaceWork?.running === b.workspaceWork?.running &&
    a.workspaceWork?.failed === b.workspaceWork?.failed &&
    a.totalCount === b.totalCount &&
    a.runningCount === b.runningCount &&
    a.needsCount === b.needsCount &&
    a.failedCount === b.failedCount &&
    a.hasActiveDescendants === b.hasActiveDescendants &&
    a.hasPendingPermission === b.hasPendingPermission &&
    a.urgentBelow === b.urgentBelow
  );
}

/**
 * The next map with every value that did not change kept as the previous object, and the previous
 * map itself when nothing changed, so rows reading one key re-render only when their value does.
 */
export function shareUnchanged<V>(
  previous: ReadonlyMap<string, V>,
  next: ReadonlyMap<string, V>,
  same: (a: V, b: V) => boolean,
): ReadonlyMap<string, V> {
  let changed = previous.size !== next.size;
  const result = new Map<string, V>();
  for (const [key, value] of next) {
    const old = previous.get(key);
    if (old !== undefined && (old === value || same(old, value))) result.set(key, old);
    else {
      result.set(key, value);
      changed = true;
    }
  }
  return changed ? result : previous;
}

/** The branches shown on a row's line: the first `max`, and how many more there are. */
export function shownBranches<T>(branches: readonly T[], max = 2): { shown: readonly T[]; more: number } {
  return branches.length <= max ? { shown: branches, more: 0 } : { shown: branches.slice(0, max), more: branches.length - max };
}

/**
 * Project urgency for folded headers. Workspace indicators give everything but "attention": Paseo
 * raises that for any finished agent in the workspace, sub-agents included, and those are not
 * unread here. "Attention" comes from the tree instead, from the project's own rows and below.
 */
export function mergeProjectUrgency(
  fromWorkspaces: ReadonlyMap<string, SidebarBucket>,
  blocks: readonly ProjectTree[],
  agentStatus: ReadonlyMap<string, AgentStatusEntry>,
  summaries: ReadonlyMap<string, NodeDescendantSummary>,
): ReadonlyMap<string, SidebarBucket> {
  const result = new Map<string, SidebarBucket>();
  for (const [projectKey, bucket] of fromWorkspaces) if (bucket !== "attention") result.set(projectKey, bucket);
  for (const block of blocks) {
    if (result.has(block.projectKey)) continue;
    const unread = block.roots.some((root) => {
      const own = root.kind === "agent" ? root.key : root.agentKey;
      return (own !== null && agentStatus.get(own)?.bucket === "attention") || summaries.get(root.key)?.urgentBelow === "attention";
    });
    if (unread) result.set(block.projectKey, "attention");
  }
  return result;
}
