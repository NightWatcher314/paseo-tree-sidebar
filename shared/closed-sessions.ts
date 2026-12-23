import type { SidebarSortMode } from "./sidebar-settings";
import { ranksWorkspaceChats, type ActivePath } from "./sidebar-logic";
import type { AgentStatusEntry } from "./session-status";
import type { ProjectTree, TreeNode } from "./tree";

export interface ClosedPartition {
  readonly mergedMain?: string;
  readonly regular: readonly TreeNode[];
  readonly closed: readonly TreeNode[];
  /** null protects a loaded history branch from archive. Infinity denotes an unknown date. */
  readonly lastActivityMs: readonly (number | null)[];
  /** Viewing history protects this branch from group archive without changing its position. */
  readonly viewedChildKey?: string;
}

/** One fold and one page per parent, wherever its rows are drawn. */
export function closedGroupKey(parentKey: string): string {
  return `closed:${parentKey}`;
}

export function sameClosedPartition(a: ClosedPartition, b: ClosedPartition): boolean {
  return a.mergedMain === b.mergedMain && a.viewedChildKey === b.viewedChildKey && a.regular.length === b.regular.length && a.closed.length === b.closed.length &&
    a.regular.every((node, i) => node === b.regular[i]) &&
    a.closed.every((node, i) => node === b.closed[i] && a.lastActivityMs[i] === b.lastActivityMs[i]);
}

/** Precompute one partition per parent, keeping project roots and the original tree intact. */
export function partitionClosedSessions(
  blocks: readonly ProjectTree[],
  options: {
    readonly agentStatus: ReadonlyMap<string, AgentStatusEntry>;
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
    for (const child of node.children) {
      const time = visit(child);
      if (time === null) {
        regular.push(child);
        latest = null;
      } else {
        closed.push(child);
        lastActivityMs.push(time.archiveTime);
        if (latest && latest.archiveTime !== null) {
          latest.archiveTime = time.archiveTime === null ? null : Math.max(latest.archiveTime, time.archiveTime);
        }
      }
    }
    if (closed.length > 0) partitions.set(node.key, { regular, closed, lastActivityMs });
    return latest;
  }

  for (const block of blocks) for (const root of block.roots) visit(root);
  return partitions;
}

/** Project only the displayed children. Ownership, summaries and archive lineage
 * continue to use the original workspace tree. */
export function workspaceRows(
  blocks: readonly ProjectTree[],
  partitions: ReadonlyMap<string, ClosedPartition>,
  isPinned: (key: string) => boolean,
  isFinished: (key: string) => boolean,
  sortMode?: SidebarSortMode,
): ReadonlyMap<string, ClosedPartition> {
  const rows = new Map(partitions);
  function addRows(root: TreeNode) {
    if (root.kind === "workspace" ? !root.primaryAgentKey : !root.linkedWorkspaces?.length) return;
    const partition = partitions.get(root.key);
    const children = partition?.regular ?? root.children;
    // Keep an explicit pin or a separate branch accessible in its original place.
    // A merged chat cannot occupy its own position in an activity-sorted list.
    const main = root.kind !== "workspace" || ranksWorkspaceChats(root, sortMode)
      ? undefined : children.find(child => child.key === root.primaryAgentKey);
    const mergedMain = main && !main.children.length && !isPinned(main.key) ? main.key : undefined;
    if (!mergedMain && !root.linkedWorkspaces?.length) return;
    const regular = children.filter(child => child.key !== mergedMain);
    const closed = [...(partition?.closed ?? [])];
    const lastActivityMs = [...(partition?.lastActivityMs ?? [])];
    for (const key of root.linkedWorkspaces ?? []) {
      const link: TreeNode = { kind: "workspace", key, agentKey: null, children: [], shortcut: true };
      if (isFinished(key)) {
        closed.push(link);
        lastActivityMs.push(null);
      } else regular.push(link);
    }
    rows.set(root.key, { mergedMain, regular, closed, lastActivityMs });
  }
  function visit(node: TreeNode) {
    addRows(node);
    if (node.kind === "agent" && !node.panelWorkspace) node.children.forEach(visit);
  }
  for (const block of blocks) for (const root of block.roots) visit(root);
  return rows;
}

/** Silence alone does not mean closed. Check all chats in the destination. */
export function dispatchEnded(
  node: TreeNode, statuses: ReadonlyMap<string, AgentStatusEntry>, protectedKeys: ReadonlyMap<string, number>,
): boolean {
  const key = node.kind === "agent" ? node.key : node.agentKey;
  if (key) {
    const state = statuses.get(key);
    if (!(state?.closed || state?.historyOnly) || state.bucket !== "done" || state.activeTurn ||
        state.pendingPermission || protectedKeys.has(key)) return false;
  } else if (!node.children.length) return false;
  return node.children.every(child => dispatchEnded(child, statuses, protectedKeys));
}

/** Only archive eligibility depends on which branch is being read. Keep the
 * original lists and avoid walking the forest again when selection changes. */
export function protectViewedHistory(
  groups: ReadonlyMap<string, ClosedPartition>, path: ActivePath,
): ReadonlyMap<string, ClosedPartition> {
  let guarded: Map<string, ClosedPartition> | undefined;
  for (const key of path.ancestorNodes) {
    const group = groups.get(key);
    const viewed = group?.closed.find(child => child.key === path.activeNodeKey || path.ancestorNodes.has(child.key));
    if (!group || !viewed) continue;
    guarded ??= new Map(groups);
    guarded.set(key, { ...group, viewedChildKey: viewed.key });
  }
  return guarded ?? groups;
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
