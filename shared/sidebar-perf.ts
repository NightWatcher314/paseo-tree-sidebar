// Pure sidebar performance helpers: coarse activity bucketing and O(N) tree status aggregation.
import type { Lane, ProjectTree } from "./tree";
import type { WorktreeInfo } from "./project-rpc";
import {
  rankToBucket,
  urgentRank,
  URGENT_BUCKETS,
  type AgentStatusEntry,
  type NodeDescendantSummary,
  type SidebarBucket,
} from "./session-status";

export {
  computeDescendantSummaries,
  sameDescendantSummary,
  URGENT_BUCKETS,
  type AgentStatusEntry,
  type NodeDescendantSummary,
  type SidebarBucket,
} from "./session-status";

/** Bucket width (ms) used to quantize `lastActivityAt` in `last_activity` sort mode. */
export const ACTIVITY_BUCKET_MS = 15_000;

export function quantizeActivityMs(ms: number, bucketMs: number = ACTIVITY_BUCKET_MS): number {
  if (!Number.isFinite(ms) || ms <= 0) return 0;
  if (!Number.isFinite(bucketMs) || bucketMs <= 1) return Math.floor(ms);
  return Math.floor(ms / bucketMs) * bucketMs;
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

type GitWorktree = Extract<WorktreeInfo, { kind: "git" }>;

export function sameGitWorktree(a: GitWorktree, b: GitWorktree): boolean {
  return (
    a.worktreePath === b.worktreePath &&
    a.mainWorktreePath === b.mainWorktreePath &&
    a.isMain === b.isMain &&
    a.branch === b.branch &&
    a.defaultBranch === b.defaultBranch &&
    a.head === b.head &&
    a.detached === b.detached
  );
}

export function sameLane(a: Lane, b: Lane): boolean {
  return a.joinAbove === b.joinAbove && a.joinBelow === b.joinBelow;
}

export function sameBranchList<B extends { readonly label: string; readonly worktreePath: string | null; readonly count: number }>(
  a: readonly B[],
  b: readonly B[],
): boolean {
  return (
    a.length === b.length &&
    a.every((entry, i) => entry.label === b[i]!.label && entry.worktreePath === b[i]!.worktreePath && entry.count === b[i]!.count)
  );
}

export function sameTerminalBucket<T extends { readonly key: string }>(
  a: { readonly terminals: readonly T[]; readonly scripts: readonly T[] },
  b: { readonly terminals: readonly T[]; readonly scripts: readonly T[] },
): boolean {
  return (
    a.terminals.length === b.terminals.length &&
    a.scripts.length === b.scripts.length &&
    a.terminals.every((t, i) => t.key === b.terminals[i]!.key) &&
    a.scripts.every((s, i) => s.key === b.scripts[i]!.key)
  );
}

export function sameCappedSessions<T extends { readonly key: string }>(
  a: {
    readonly visible: readonly T[];
    readonly hiddenCount: number;
    readonly canCollapse: boolean;
    readonly hiddenStatus: { readonly waitingCount: number; readonly failedCount: number; readonly unreadCount: number };
  },
  b: {
    readonly visible: readonly T[];
    readonly hiddenCount: number;
    readonly canCollapse: boolean;
    readonly hiddenStatus: { readonly waitingCount: number; readonly failedCount: number; readonly unreadCount: number };
  },
): boolean {
  if (a === b) return true;
  if (
    a.hiddenCount !== b.hiddenCount ||
    a.canCollapse !== b.canCollapse ||
    a.hiddenStatus.waitingCount !== b.hiddenStatus.waitingCount ||
    a.hiddenStatus.failedCount !== b.hiddenStatus.failedCount ||
    a.hiddenStatus.unreadCount !== b.hiddenStatus.unreadCount ||
    a.visible.length !== b.visible.length
  ) {
    return false;
  }
  for (let i = 0; i < a.visible.length; i += 1) {
    if (a.visible[i] !== b.visible[i]) return false;
  }
  return true;
}

export interface DragItemState {
  readonly dy: number | null;
  readonly mark: "top" | "bottom" | null;
}

export function sameDragItemState(a: DragItemState, b: DragItemState): boolean {
  return a.dy === b.dy && a.mark === b.mark;
}

export function sameProjectIndex(
  a: { readonly index: number; readonly last: number },
  b: { readonly index: number; readonly last: number },
): boolean {
  return a.index === b.index && a.last === b.last;
}

export function sameProjectPartition<T extends { readonly key: string }>(
  a: { readonly activeRoots: readonly T[]; readonly inactive: readonly T[] },
  b: { readonly activeRoots: readonly T[]; readonly inactive: readonly T[] },
): boolean {
  if (a === b) return true;
  if (a.activeRoots.length !== b.activeRoots.length || a.inactive.length !== b.inactive.length) return false;
  for (let i = 0; i < a.activeRoots.length; i += 1) {
    if (a.activeRoots[i] !== b.activeRoots[i]) return false;
  }
  for (let i = 0; i < a.inactive.length; i += 1) {
    if (a.inactive[i] !== b.inactive[i]) return false;
  }
  return true;
}

/** Fast lexicographical comparators for ISO-8601 timestamps (avoids O(N log N) ICU `localeCompare`). */
export function compareCreatedDesc(a: { readonly createdAt: string | null }, b: { readonly createdAt: string | null }): number {
  const left = a.createdAt;
  const right = b.createdAt;
  if (left === right) return 0;
  if (left === null) return 1;
  if (right === null) return -1;
  return left < right ? 1 : -1;
}

export function compareCreatedAsc(a: { readonly createdAt: string }, b: { readonly createdAt: string }): number {
  return a.createdAt < b.createdAt ? -1 : a.createdAt > b.createdAt ? 1 : 0;
}

export function comparePinnedDesc(a: { readonly pinnedAt: string | null }, b: { readonly pinnedAt: string | null }): number {
  const left = a.pinnedAt;
  const right = b.pinnedAt;
  if (left === right) return 0;
  if (left === null) return 1;
  if (right === null) return -1;
  return left < right ? 1 : -1;
}

/** Fast lexicographical comparator for project display names (avoids ICU `localeCompare`). */
export function compareDisplayNameAsc(
  a: { readonly displayName: string },
  b: { readonly displayName: string },
): number {
  const left = a.displayName.toLowerCase();
  const right = b.displayName.toLowerCase();
  if (left !== right) return left < right ? -1 : 1;
  return a.displayName < b.displayName ? -1 : a.displayName > b.displayName ? 1 : 0;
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
