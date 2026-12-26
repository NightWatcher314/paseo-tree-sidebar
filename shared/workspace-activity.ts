import type { ProjectTree, TreeNode } from "./tree";
import {
  displayBucket,
  type AgentStatusEntry, type FilterStatusBucket, type NodeDescendantSummary, type SidebarBucket,
} from "./session-status";

export type ActivityCounts = Record<FilterStatusBucket, number>;
export interface ActivityMark {
  readonly bucket: FilterStatusBucket;
  readonly count: number;
}
/** Marks in display order. Each bucket occurs at most once. */
export type Activity = readonly ActivityMark[];

const emptyCounts = (): ActivityCounts => ({ needs_input: 0, failed: 0, attention: 0, running: 0, waiting: 0 });

/** Requests and failures both need action. Unread is the quiet fallback.
 * Keep one independent progress indicator, with running ahead of waiting. */
export function leadingActivity(counts: ActivityCounts): Activity | undefined {
  const { needs_input, failed, attention, running, waiting } = counts;
  if (!needs_input && !failed && !attention && !running && !waiting) return undefined;
  const marks: ActivityMark[] = [];
  if (needs_input) marks.push({ bucket: "needs_input", count: needs_input });
  if (failed) marks.push({ bucket: "failed", count: failed });
  if (!marks.length && attention) marks.push({ bucket: "attention", count: attention });
  if (running) marks.push({ bucket: "running", count: running });
  else if (waiting) marks.push({ bucket: "waiting", count: waiting });
  return marks;
}

/** A grouped workspace contains its primary chat as a child. A single chat is carried by the root. */
export function workspaceBuckets(
  blocks: readonly ProjectTree[],
  statuses: ReadonlyMap<string, AgentStatusEntry>,
  summaries: ReadonlyMap<string, NodeDescendantSummary>,
  native?: ReadonlyMap<string, SidebarBucket>,
): ReadonlyMap<string, Activity> {
  const result = new Map<string, Activity>();
  const add = (node: TreeNode) => {
    const key = node.kind === "agent" ? node.key : node.agentKey;
    const self = key && !node.contextOnly ? statuses.get(key) : undefined;
    const summary = summaries.get(node.key);
    const below = summary?.local ?? summary;
    if (summary?.local) for (const child of node.children) if (child.kind === "workspace") add(child);
    const primary = node.kind === "workspace" ? node.primaryAgentKey : null;
    const fallback = !node.contextOnly && !self && (!primary || !statuses.has(primary)) ? native?.get(node.key) : undefined;
    // Native attention can come from a completed worker. Only local conversation data identifies unread chats.
    const own = self ? displayBucket(self) : fallback === "attention" ? undefined : fallback;
    const counts = {
      needs_input: below?.needsCount ?? 0,
      failed: below?.failedCount ?? 0,
      attention: below?.unreadCount ?? 0,
      running: below?.runningCount ?? 0,
      waiting: below?.waitingCount ?? 0,
    };
    if (own && own !== "done") counts[own]++;
    const activity = leadingActivity(counts);
    if (activity) result.set(node.key, activity);
  };
  for (const block of blocks) {
    block.roots.forEach(add);
    block.idle?.forEach(add);
  }
  return result;
}

/** A workspace contributes at most once per category, regardless of its number of chats.
 * Hosts add the workspace counts already collected by each project. */
export function countWorkspaces(
  rows: readonly TreeNode[],
  activities: ReadonlyMap<string, Activity>,
  idle?: readonly TreeNode[],
): ActivityCounts {
  const counts = emptyCounts();
  const add = (node: TreeNode) => {
    if (node.kind === "workspace") for (const child of node.children) if (child.kind === "workspace") add(child);
    const activity = activities.get(node.key);
    if (activity) for (const mark of activity) counts[mark.bucket]++;
  };
  rows.forEach(add);
  idle?.forEach(add);
  return counts;
}

export function projectActivity(blocks: readonly ProjectTree[], buckets: ReadonlyMap<string, Activity>) {
  const result = new Map<string, Activity>();
  for (const block of blocks) {
    const marks = leadingActivity(countWorkspaces(block.roots, buckets, block.idle));
    if (marks) result.set(block.projectKey, marks);
  }
  return result;
}

export function foldedHostStatus(
  projects: readonly { projectKey: string }[],
  activity: { get(key: string): Activity | undefined },
): Activity | undefined {
  const counts = emptyCounts();
  for (const { projectKey } of projects) {
    const entry = activity.get(projectKey);
    if (entry) for (const mark of entry) counts[mark.bucket] += mark.count;
  }
  return leadingActivity(counts);
}

export function sameActivity(a: Activity, b: Activity): boolean {
  return a === b || (a.length === b.length &&
    a.every((mark, i) => mark.bucket === b[i]!.bucket && mark.count === b[i]!.count));
}
