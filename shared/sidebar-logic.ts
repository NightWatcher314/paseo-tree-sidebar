// Pure sidebar tree logic: active-path preservation through collapsed branches,
// per-group session folding thresholds, and timestamp/manual sorting.
import type { TreeNode, ProjectTree } from "./tree";
import type { SidebarSortMode } from "./sidebar-settings";
import type { AgentStatusEntry, NodeDescendantSummary } from "./sidebar-perf";

export interface NodeMeta {
  readonly lastPromptMs: number;
  readonly lastActivityMs: number;
  readonly createdMs: number;
}

export function parseTimestampMs(iso: string | null | undefined): number {
  if (!iso) return 0;
  const ms = Date.parse(iso);
  return Number.isFinite(ms) ? ms : 0;
}

/** Count all descendants below `node` (not counting `node` itself). */
export function countAllDescendants(node: TreeNode): number {
  let total = 0;
  for (const child of node.children) total += 1 + countAllDescendants(child);
  return total;
}

export function matchesActiveNode(
  node: TreeNode,
  activeWorkspaceKey: string | null,
  activeAgentKey: string | null,
): boolean {
  if (node.kind === "agent") {
    return activeAgentKey !== null && node.key === activeAgentKey;
  }
  // Workspace row: matches active rootAgent or active workspace when no specific child agent is active.
  if (node.agentKey) {
    if (activeAgentKey) return activeAgentKey === node.agentKey;
    return activeWorkspaceKey === node.key;
  }
  return activeWorkspaceKey === node.key && !activeAgentKey;
}

export interface ActivePath {
  readonly activeNodeKey: string | null;
  readonly ancestorProjects: ReadonlySet<string>;
  readonly ancestorNodes: ReadonlySet<string>;
}

const EMPTY_SET: ReadonlySet<string> = new Set();

/**
 * Finds the active node in the project forest and records every ancestor node/project
 * that must stay visible (only along the active path, without exposing collapsed siblings).
 */
export function computeActivePath(
  blocks: readonly ProjectTree[],
  activeWorkspaceKey: string | null,
  activeAgentKey: string | null,
): ActivePath {
  if (!activeWorkspaceKey && !activeAgentKey) {
    return { activeNodeKey: null, ancestorProjects: EMPTY_SET, ancestorNodes: EMPTY_SET };
  }
  const ancestorProjects = new Set<string>();
  const ancestorNodes = new Set<string>();
  let activeNodeKey: string | null = null;

  const walk = (node: TreeNode): boolean => {
    if (matchesActiveNode(node, activeWorkspaceKey, activeAgentKey)) {
      activeNodeKey = node.key;
      return true;
    }
    let found = false;
    for (const child of node.children) {
      if (walk(child)) {
        ancestorNodes.add(node.key);
        found = true;
      }
    }
    return found;
  };

  for (const project of blocks) {
    let hit = false;
    for (const root of project.roots) {
      if (walk(root)) hit = true;
    }
    if (hit) ancestorProjects.add(project.projectKey);
  }
  return { activeNodeKey, ancestorProjects, ancestorNodes };
}

/**
 * When a project is open, all its roots show.
 * When collapsed, only root subtrees on the active path show (if keepActiveVisible is enabled).
 */
export function visibleRootsForProject(
  project: ProjectTree,
  isOpen: boolean,
  activePath: ActivePath,
  keepActiveVisible: boolean,
): readonly TreeNode[] {
  if (isOpen) return project.roots;
  if (!keepActiveVisible || !activePath.ancestorProjects.has(project.projectKey)) return [];
  return project.roots.filter(
    (root) => root.key === activePath.activeNodeKey || activePath.ancestorNodes.has(root.key),
  );
}

/**
 * When a node is open, all its children show.
 * When collapsed, only child subtrees on the active path show (if keepActiveVisible is enabled).
 */
export function visibleChildrenForNode(
  node: TreeNode,
  isOpen: boolean,
  activePath: ActivePath,
  keepActiveVisible: boolean,
): readonly TreeNode[] {
  if (isOpen) return node.children;
  if (!keepActiveVisible || !activePath.ancestorNodes.has(node.key)) return [];
  return node.children.filter(
    (child) => child.key === activePath.activeNodeKey || activePath.ancestorNodes.has(child.key),
  );
}

function subtreeScore(
  node: TreeNode,
  mode: Exclude<SidebarSortMode, "manual">,
  nodeMeta: ReadonlyMap<string, NodeMeta>,
): number {
  const meta = nodeMeta.get(node.key);
  let score = 0;
  if (meta) {
    score = mode === "last_prompt"
      ? (meta.lastPromptMs || meta.createdMs)
      : (meta.lastActivityMs || meta.lastPromptMs || meta.createdMs);
  }
  // Surface recent child activity for "last_activity"; for "last_prompt", only user prompt timestamps count.
  for (const child of node.children) {
    const childScore = subtreeScore(child, mode, nodeMeta);
    if (childScore > score) score = childScore;
  }
  return score;
}

export function sortTreeNodesByMode(
  nodes: readonly TreeNode[],
  mode: SidebarSortMode,
  nodeMeta: ReadonlyMap<string, NodeMeta>,
): TreeNode[] {
  if (mode === "manual") return [...nodes];
  const scored = nodes.map((node, index) => ({
    node: node.children.length > 0
      ? { ...node, children: sortTreeNodesByMode(node.children, mode, nodeMeta) }
      : node,
    score: subtreeScore(node, mode, nodeMeta),
    index,
  }));
  scored.sort((a, b) => (b.score !== a.score ? b.score - a.score : a.index - b.index));
  return scored.map((s) => s.node);
}

/**
 * The newest activity day among a row's agent and every agent below it; Infinity when one of them
 * has no known day (not yet loaded, or outside the dated set), so such a row never counts as older.
 */
export function latestActivityDay(node: TreeNode, agentDay: ReadonlyMap<string, number>): number {
  const own = node.kind === "workspace" ? node.agentKey : node.key;
  let latest = -Infinity;
  if (own !== null) {
    const day = agentDay.get(own);
    if (day === undefined) return Infinity;
    latest = day;
  }
  for (const child of node.children) latest = Math.max(latest, latestActivityDay(child, agentDay));
  return latest === -Infinity ? Infinity : latest;
}

/** A line count cut to at most four characters, for a row's diff: 387, 1.2k, 575k, 1.3M. */
export function shortCount(n: number): string {
  if (n < 1000) return String(n);
  const cut = (value: number, unit: string) => `${value < 10 ? Math.floor(value * 10) / 10 : Math.floor(value)}${unit}`;
  return n < 1e6 ? cut(n / 1000, "k") : cut(n / 1e6, "M");
}

export interface HiddenStatusSummary {
  readonly waitingCount: number;
  readonly failedCount: number;
  readonly unreadCount: number;
}

export interface CappedSessionsResult {
  readonly visible: readonly TreeNode[];
  readonly hiddenCount: number;
  readonly canCollapse: boolean;
  readonly hiddenStatus: HiddenStatusSummary;
}

export interface CapSessionOptions {
  /** Base threshold (`0` disables folding). */
  readonly threshold: number;
  /** Current limit for this group (defaults to `threshold`; grows by batches on expand). */
  readonly limit?: number;
  readonly isLevelPinned?: (nodeKey: string) => boolean;
  readonly isActive?: (nodeKey: string) => boolean;
  readonly isUrgent?: (node: TreeNode) => boolean;
  readonly isWaiting?: (node: TreeNode) => boolean;
  readonly isFailed?: (node: TreeNode) => boolean;
  readonly isUnread?: (node: TreeNode) => boolean;
}

const EMPTY_HIDDEN_STATUS: HiddenStatusSummary = { waitingCount: 0, failedCount: 0, unreadCount: 0 };

/** True when a node or any descendant is actively running, waiting for input/permission, or failed. */
export function isNodeUrgentForCap(
  node: TreeNode,
  agentStatus: ReadonlyMap<string, AgentStatusEntry>,
  descendantSummary: ReadonlyMap<string, NodeDescendantSummary>,
): boolean {
  const ownKey = node.kind === "agent" ? node.key : node.agentKey;
  if (ownKey) {
    const status = agentStatus.get(ownKey);
    if (
      status &&
      (status.bucket === "running" ||
        status.bucket === "needs_input" ||
        status.bucket === "failed" ||
        status.activeTurn ||
        status.pendingPermission)
    ) {
      return true;
    }
  }
  const summary = descendantSummary.get(node.key);
  return Boolean(
    summary &&
      (summary.runningCount > 0 ||
        summary.needsCount > 0 ||
        summary.failedCount > 0 ||
        summary.hasActiveDescendants ||
        summary.hasPendingPermission),
  );
}

/** True when a node or its subtree has unread finished output (`attention`). */
export function isNodeUnreadForCap(
  node: TreeNode,
  agentStatus: ReadonlyMap<string, AgentStatusEntry>,
  descendantSummary: ReadonlyMap<string, NodeDescendantSummary>,
): boolean {
  const ownKey = node.kind === "agent" ? node.key : node.agentKey;
  if (ownKey && agentStatus.get(ownKey)?.bucket === "attention") return true;
  return descendantSummary.get(node.key)?.urgentBelow === "attention";
}

function selectWithLimit(
  nodes: readonly TreeNode[],
  limit: number,
  options: CapSessionOptions,
): { visible: TreeNode[]; hidden: TreeNode[] } {
  const isPinned = options.isLevelPinned;
  const isActive = options.isActive;
  const isUrgent = options.isUrgent;
  const visible: TreeNode[] = [];
  const hidden: TreeNode[] = [];
  let normalSeen = 0;

  for (const node of nodes) {
    // Level-pinned rows lead the list and do not consume the quota.
    if (isPinned?.(node.key)) {
      visible.push(node);
      continue;
    }
    if (normalSeen < limit) {
      normalSeen += 1;
      visible.push(node);
      continue;
    }
    if (isActive?.(node.key) || isUrgent?.(node)) {
      visible.push(node);
      continue;
    }
    hidden.push(node);
  }
  return { visible, hidden };
}

/**
 * Caps a list of sibling session nodes (project roots or a parent's direct children) to `limit`
 * ordinary rows while keeping level-pinned rows (quota-free), active-path rows, and urgent rows
 * visible. Avoids a wasteful "1 more" row when only a single node would be hidden at the base
 * threshold.
 */
export function capSessionNodes(
  nodes: readonly TreeNode[],
  options: CapSessionOptions,
): CappedSessionsResult {
  const threshold = Math.max(0, Math.floor(options.threshold));
  if (threshold <= 0 || nodes.length === 0) {
    return { visible: nodes, hiddenCount: 0, canCollapse: false, hiddenStatus: EMPTY_HIDDEN_STATUS };
  }
  const effectiveLimit = Math.max(threshold, Math.floor(options.limit ?? threshold));
  const { visible, hidden } = selectWithLimit(nodes, effectiveLimit, options);

  // Anti-orphan: never replace a single remaining row with a "1 more" fold row at base threshold.
  if (hidden.length === 1 && effectiveLimit <= threshold) {
    return { visible: nodes, hiddenCount: 0, canCollapse: false, hiddenStatus: EMPTY_HIDDEN_STATUS };
  }

  let canCollapse = false;
  if (effectiveLimit > threshold) {
    const base = selectWithLimit(nodes, threshold, options);
    canCollapse = base.hidden.length >= 2;
  }

  if (hidden.length === 0) {
    return { visible: nodes, hiddenCount: 0, canCollapse, hiddenStatus: EMPTY_HIDDEN_STATUS };
  }

  let waitingCount = 0;
  let failedCount = 0;
  let unreadCount = 0;
  for (const node of hidden) {
    if (options.isWaiting?.(node)) waitingCount += 1;
    if (options.isFailed?.(node)) failedCount += 1;
    if (options.isUnread?.(node)) unreadCount += 1;
  }

  return {
    visible,
    hiddenCount: hidden.length,
    canCollapse,
    hiddenStatus:
      waitingCount === 0 && failedCount === 0 && unreadCount === 0
        ? EMPTY_HIDDEN_STATUS
        : { waitingCount, failedCount, unreadCount },
  };
}

/**
 * Computes the next non-pinned slot limit that reveals up to `step` currently hidden rows,
 * skipping rows that are already visible (such as exempt urgent/active rows).
 */
export function nextSessionBatchLimit(
  nodes: readonly TreeNode[],
  visibleKeys: ReadonlySet<string>,
  currentLimit: number,
  step: number,
  isLevelPinned?: (nodeKey: string) => boolean,
): number {
  let remaining = Math.max(1, Math.floor(step));
  let nonPinnedCount = 0;
  for (const node of nodes) {
    if (isLevelPinned?.(node.key)) continue;
    nonPinnedCount += 1;
    if (!visibleKeys.has(node.key)) {
      remaining -= 1;
      if (remaining === 0) return Math.max(currentLimit, nonPinnedCount);
    }
  }
  return Math.max(currentLimit, nonPinnedCount);
}
