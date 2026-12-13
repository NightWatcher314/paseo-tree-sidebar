import type { AgentStatusEntry } from "./session-status";
import type { ProjectTree, TreeNode } from "./tree";

export interface ClosedPartition {
  readonly regular: readonly TreeNode[];
  readonly closed: readonly TreeNode[];
  /** Latest activity in each closed subtree, aligned with closed. Unknown dates sort after every cutoff. */
  readonly lastActivityMs: readonly number[];
}

export function closedGroupKey(parentKey: string, pinned: boolean): string {
  return `${pinned ? "pin:" : ""}closed:${parentKey}`;
}

export function sameClosedPartition(a: ClosedPartition, b: ClosedPartition): boolean {
  return a.regular.length === b.regular.length && a.closed.length === b.closed.length &&
    a.regular.every((node, i) => node === b.regular[i]) &&
    a.closed.every((node, i) => node === b.closed[i] && a.lastActivityMs[i] === b.lastActivityMs[i]);
}

/** Precompute one partition per parent, keeping project roots and the original tree intact. */
export function partitionClosedSessions(
  blocks: readonly ProjectTree[],
  options: {
    readonly agentStatus: ReadonlyMap<string, AgentStatusEntry>;
    isActive(nodeKey: string): boolean;
    isLevelPinned(nodeKey: string): boolean;
    isTopPinned(agentKey: string): boolean;
    isProtected?(node: TreeNode): boolean;
  },
): ReadonlyMap<string, ClosedPartition> {
  const partitions = new Map<string, ClosedPartition>();

  // null keeps the whole path to a live or protected row outside its ancestors' closed groups.
  function visit(node: TreeNode): number | null {
    const key = node.kind === "agent" ? node.key : node.agentKey;
    const state = key ? options.agentStatus.get(key) : undefined;
    const eligible = key && state?.closed && state.bucket === "done" && !state.activeTurn &&
      !state.pendingPermission && !options.isActive(node.key) && !options.isLevelPinned(node.key) &&
      !options.isTopPinned(key) && !options.isProtected?.(node);
    let latest = eligible ? (state.lastActivityMs ?? Infinity) : null;
    if (!node.children.length) return latest;

    const regular: TreeNode[] = [];
    const closed: TreeNode[] = [];
    const lastActivityMs: number[] = [];
    for (const child of node.children) {
      const time = visit(child);
      if (time === null) {
        regular.push(child);
        latest = null;
      } else {
        closed.push(child);
        lastActivityMs.push(time);
        if (latest !== null) latest = Math.max(latest, time);
      }
    }
    if (closed.length > 0) partitions.set(node.key, { regular, closed, lastActivityMs });
    return latest;
  }

  for (const block of blocks) for (const root of block.roots) visit(root);
  return partitions;
}

/** An archive request targets direct children. Each selected branch must satisfy the cutoff in full. */
export function closedArchiveKeys(partition: ClosedPartition, beforeMs?: number): string[] {
  return partition.closed
    .filter((_, i) => beforeMs === undefined || partition.lastActivityMs[i]! < beforeMs)
    .map((node) => node.key);
}
