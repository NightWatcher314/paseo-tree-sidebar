import type { AgentStatusEntry } from "./session-status";
import type { ProjectTree, TreeNode } from "./tree";

export interface ClosedPartition {
  readonly regular: readonly TreeNode[];
  readonly closed: readonly TreeNode[];
  /** null protects a loaded history branch from archive. Infinity denotes an unknown date. */
  readonly lastActivityMs: readonly (number | null)[];
  /** Viewing history protects this branch from group archive without changing its position. */
  readonly viewedChildKey?: string;
}

export function closedGroupKey(parentKey: string, pinned: boolean): string {
  return `${pinned ? "pin:" : ""}closed:${parentKey}`;
}

export function sameClosedPartition(a: ClosedPartition, b: ClosedPartition): boolean {
  return a.viewedChildKey === b.viewedChildKey && a.regular.length === b.regular.length && a.closed.length === b.closed.length &&
    a.regular.every((node, i) => node === b.regular[i]) &&
    a.closed.every((node, i) => node === b.closed[i] && a.lastActivityMs[i] === b.lastActivityMs[i]);
}

/** Precompute one partition per parent, keeping project roots and the original tree intact. */
export function partitionClosedSessions(
  blocks: readonly ProjectTree[],
  options: {
    readonly agentStatus: ReadonlyMap<string, AgentStatusEntry>;
    /** True for the current row and its ancestors. */
    isActive(nodeKey: string): boolean;
    isLevelPinned(nodeKey: string): boolean;
    isTopPinned(agentKey: string): boolean;
    isProtected?(node: TreeNode): boolean;
  },
): ReadonlyMap<string, ClosedPartition> {
  const partitions = new Map<string, ClosedPartition>();

  // null keeps the whole path to a live or protected row outside its ancestors' closed groups.
  function visit(node: TreeNode): { archiveTime: number | null } | null {
    const key = node.kind === "agent" ? node.key : node.agentKey;
    const state = key ? options.agentStatus.get(key) : undefined;
    const eligible = key && state && (state.closed || state.historyOnly) && state.bucket === "done" && !state.activeTurn &&
      !state.pendingPermission && !options.isLevelPinned(node.key) &&
      !options.isTopPinned(key) && !options.isProtected?.(node);
    let latest = eligible ? { archiveTime: state.historyOnly ? null : state.lastActivityMs ?? Infinity } : null;
    if (!node.children.length) return latest;

    const regular: TreeNode[] = [];
    const closed: TreeNode[] = [];
    const lastActivityMs: (number | null)[] = [];
    let viewedChildKey: string | undefined;
    for (const child of node.children) {
      const time = visit(child);
      if (time === null) {
        regular.push(child);
        latest = null;
      } else {
        closed.push(child);
        if (options.isActive(child.key)) viewedChildKey = child.key;
        lastActivityMs.push(time.archiveTime);
        if (latest && latest.archiveTime !== null) {
          latest.archiveTime = time.archiveTime === null ? null : Math.max(latest.archiveTime, time.archiveTime);
        }
      }
    }
    if (closed.length > 0) partitions.set(node.key, { regular, closed, lastActivityMs, viewedChildKey });
    return latest;
  }

  for (const block of blocks) for (const root of block.roots) visit(root);
  return partitions;
}

export function canArchiveClosedChild(partition: ClosedPartition, i: number, beforeMs?: number): boolean {
  const time = partition.lastActivityMs[i];
  return time != null && partition.closed[i]!.key !== partition.viewedChildKey &&
    (beforeMs === undefined || time < beforeMs);
}

/** An archive request targets direct children. Each selected branch must satisfy the cutoff in full. */
export function closedArchiveKeys(partition: ClosedPartition, beforeMs?: number): string[] {
  return partition.closed
    .filter((_, i) => canArchiveClosedChild(partition, i, beforeMs))
    .map((node) => node.key);
}
