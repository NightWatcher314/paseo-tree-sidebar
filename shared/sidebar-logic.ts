// Pure sidebar tree logic: active-path preservation through collapsed branches
// and timestamp/manual sorting.
import type { TreeNode, ProjectTree } from "./tree";
import type { SidebarSortMode } from "./sidebar-settings";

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
  if (node.kind === "workspace" && node.groupAgents) {
    for (const agent of node.groupAgents) latest = Math.max(latest, agentDay.get(agent) ?? Infinity);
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
