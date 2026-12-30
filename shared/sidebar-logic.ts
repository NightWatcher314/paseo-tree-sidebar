// Pure sidebar tree logic: active-path preservation through collapsed branches,
// per-group session folding thresholds, and timestamp/manual sorting.
import type { TreeNode, ProjectTree } from "./tree";
import type { Activity } from "./workspace-activity";
import type { SidebarSortMode } from "./sidebar-settings";
import { orderBandList } from "./ordered-list";
import { displayBucket, type AgentStatusEntry, type FilterStatusBucket, type LinkedActivity, type NodeDescendantSummary, type SidebarBucket } from "./session-status";
export { FILTER_STATUS_BUCKETS, type FilterStatusBucket } from "./session-status";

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
    // Every conversation has exactly one owner. Cross-workspace links are not nodes.
    if (!node.children.some(walk)) return false;
    ancestorNodes.add(node.key);
    return true;
  };

  for (const project of blocks) {
    if (project.roots.some(walk) || project.idle?.some(walk)) {
      ancestorProjects.add(project.projectKey);
      break;
    }
  }
  return { activeNodeKey, ancestorProjects, ancestorNodes };
}

/** True when a row's own agent, workspace status, or descendants are actively running or need input. */
export function isNodeRunningOrNeedsInput(
  node: TreeNode,
  agentStatus: ReadonlyMap<string, AgentStatusEntry>,
  descendantSummary: ReadonlyMap<string, NodeDescendantSummary>,
  workspaceActivity?: Activity,
): boolean {
  if (node.contextOnly) return false;
  if (workspaceActivity?.some((mark) => mark.bucket === "running" || mark.bucket === "needs_input")) {
    return true;
  }
  const ownAgentKey = node.kind === "agent" ? node.key : (node.agentKey ?? node.primaryAgentKey ?? null);
  if (ownAgentKey) {
    const status = agentStatus.get(ownAgentKey);
    if (status) {
      const bucket = displayBucket(status);
      if (status.activeTurn || status.pendingPermission || bucket === "running" || bucket === "needs_input") {
        return true;
      }
    }
  }
  const summary = descendantSummary.get(node.key);
  return Boolean(
    summary && (summary.hasActiveDescendants || summary.runningCount > 0 || summary.needsCount > 0 || summary.hasPendingPermission),
  );
}

/** Root keys per project holding running or needs-input work (wait-only rows stay foldable). */
export function computeRunningProjectRoots(
  blocks: readonly ProjectTree[],
  agentStatus: ReadonlyMap<string, AgentStatusEntry>,
  descendantSummary: ReadonlyMap<string, NodeDescendantSummary>,
  workspaceStatus?: ReadonlyMap<string, Activity>,
): ReadonlyMap<string, ReadonlySet<string>> {
  const map = new Map<string, ReadonlySet<string>>();
  for (const block of blocks) {
    let keys: Set<string> | undefined;
    for (const root of block.roots) {
      if (isNodeRunningOrNeedsInput(root, agentStatus, descendantSummary, workspaceStatus?.get(root.key))) {
        (keys ??= new Set()).add(root.key);
      }
    }
    if (keys) map.set(block.projectKey, keys);
  }
  return map;
}

export function sameStringSet(a: ReadonlySet<string>, b: ReadonlySet<string>): boolean {
  if (a === b) return true;
  if (a.size !== b.size) return false;
  for (const key of a) if (!b.has(key)) return false;
  return true;
}

/**
 * When a project is open, all its roots show.
 * When collapsed, keeps roots on the active path (if keepActiveVisible) and/or running roots
 * (if runningRootKeys is provided).
 */
export function visibleRootsForProject(
  project: ProjectTree,
  isOpen: boolean,
  activePath: ActivePath,
  keepActiveVisible: boolean,
  runningRootKeys?: ReadonlySet<string>,
): readonly TreeNode[] {
  if (isOpen) return project.roots;
  const showActive = keepActiveVisible && activePath.ancestorProjects.has(project.projectKey);
  const showRunning = Boolean(runningRootKeys?.size);
  if (!showActive && !showRunning) return [];
  return project.roots.filter(
    (root) =>
      (showActive && (root.key === activePath.activeNodeKey || activePath.ancestorNodes.has(root.key))) ||
      Boolean(runningRootKeys?.has(root.key)),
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
  if (node.kind === "workspace" && node.primaryAgentKey) return [];
  if (!keepActiveVisible || !activePath.ancestorNodes.has(node.key)) return [];
  return node.children.filter(
    (child) => child.kind === "agent" && (child.key === activePath.activeNodeKey || activePath.ancestorNodes.has(child.key)),
  );
}

function sortScore(meta: NodeMeta | undefined, mode: Exclude<SidebarSortMode, "manual">, below: number) {
  if (!meta) return below;
  // A late worker creation is not a user prompt. Activity, in contrast, includes worker turns.
  if (mode === "last_prompt") {
    const prompt = meta.lastPromptMs || meta.createdMs;
    return Math.max(prompt, below);
  }
  return Math.max(meta.lastActivityMs || meta.lastPromptMs || meta.createdMs, below);
}

/** Only independent chats compete with the original initiator for a position. */
export function ranksWorkspaceChats(node: TreeNode, mode: SidebarSortMode | undefined): boolean {
  return mode === "last_activity" && node.kind === "workspace" && !!node.multipleRoots;
}

/** Visit each conversation once. Preserve row references when the order inside them stays put. */
export function sortTreeNodesByMode(
  nodes: readonly TreeNode[],
  mode: SidebarSortMode,
  nodeMeta: ReadonlyMap<string, NodeMeta>,
): TreeNode[] {
  if (mode === "manual") return [...nodes];
  const visit = (siblings: readonly TreeNode[], peers = false): { rows: TreeNode[]; best: number; workspaceBest: number } => {
    let best = 0, workspaceBest = 0;
    const scored = siblings.map((node) => {
      const nested = node.children.length
        ? visit(node.children, ranksWorkspaceChats(node, mode))
        : null;
      const meta = nodeMeta.get(node.key);
      const below = mode === "last_prompt" && node.kind === "workspace" && meta ? nested?.workspaceBest : nested?.best;
      const score = sortScore(meta, mode, below ?? 0);
      if (node.kind === "workspace") workspaceBest = Math.max(workspaceBest, score);
      best = Math.max(best, score);
      const changed = nested && nested.rows.some((child, i) => child !== node.children[i]);
      return { node: changed ? { ...node, children: nested.rows } : node, score };
    });
    scored.sort((a, b) => {
      if (peers) return b.score - a.score;
      const primary = Number(b.node.kind === "agent" && !!b.node.primary) - Number(a.node.kind === "agent" && !!a.node.primary);
      return primary || b.score - a.score;
    });
    return { rows: scored.map((item) => item.node), best, workspaceBest };
  };
  return visit(nodes).rows;
}

/** Top-level moved pins have their own list. Only the remaining rows affect project order. */
export function projectBlockScore(
  roots: readonly TreeNode[],
  mode: Exclude<SidebarSortMode, "manual">,
  nodeMeta: ReadonlyMap<string, NodeMeta>,
  movedPins?: ReadonlySet<string>,
): number {
  let best = 0;
  for (const root of roots) {
    if (movedPins?.has(root.key)) continue;
    const meta = nodeMeta.get(root.key);
    const workspacesOnly = root.children.length && root.kind === "workspace" && meta && mode === "last_prompt";
    const children = workspacesOnly ? root.children.filter(child => child.kind === "workspace") : root.children;
    const below = children.length ? projectBlockScore(children, mode, nodeMeta) : 0;
    best = Math.max(best, sortScore(meta, mode, below));
  }
  return best;
}

/** Orders project blocks by their most recent prompt/activity, preserving input order on ties and empty blocks. */
export function sortProjectBlocksByMode<T extends ProjectTree>(
  blocks: readonly T[],
  mode: SidebarSortMode,
  nodeMeta: ReadonlyMap<string, NodeMeta>,
  movedPins?: ReadonlySet<string>,
): T[] {
  if (mode === "manual") return [...blocks];
  const scored = blocks.map((block, index) => ({
    block,
    score: projectBlockScore(block.roots, mode, nodeMeta, movedPins),
    index,
  }));
  scored.sort((a, b) => (b.score !== a.score ? b.score - a.score : a.index - b.index));
  return scored.map((entry) => entry.block);
}

/**
 * Pinned projects first, in the order they were pinned (`pinnedProjects`); the others keep their
 * order. Returns `items` itself when nothing moves.
 */
export function hoistPinnedProjects<T>(
  items: readonly T[],
  pinnedProjects: readonly string[] | undefined,
  keyOf: (item: T) => string,
): readonly T[] {
  return orderBandList(items, keyOf, { pins: pinnedProjects });
}

export interface SidebarFilter {
  readonly query: string;
  readonly statuses: readonly FilterStatusBucket[];
  readonly providers: readonly string[];
  readonly hostId: string | null;
}

export const EMPTY_SIDEBAR_FILTER: SidebarFilter = {
  query: "",
  statuses: [],
  providers: [],
  hostId: null,
};

export function isSidebarFilterActive(filter: SidebarFilter): boolean {
  return (
    filter.query.trim().length > 0 ||
    filter.statuses.length > 0 ||
    filter.providers.length > 0 ||
    filter.hostId !== null
  );
}

/** Counts active structured filter criteria (excluding free-text query). */
export function activeSidebarFilterCount(filter: SidebarFilter): number {
  return filter.statuses.length + filter.providers.length + (filter.hostId !== null ? 1 : 0);
}

export interface SearchRowMeta {
  readonly title: string;
  /** Single-chat rows can have a different title from the owning workspace. */
  readonly chatTitle?: string;
  readonly branch: string | null;
  readonly provider: string | null;
}

export interface SearchProjectMeta {
  readonly name: string;
  readonly rootPath: string;
  readonly hostId: string;
}

export interface FilteredTreeResult<T extends ProjectTree> {
  readonly blocks: readonly T[];
  readonly matchedNodeKeys: ReadonlySet<string>;
  readonly workspaceCount: number;
  readonly chatCount: number;
}

function matchesTokens(haystack: string, tokens: readonly string[]): boolean {
  if (tokens.length === 0) return true;
  const lower = haystack.toLowerCase();
  return tokens.every((token) => lower.includes(token));
}

interface SearchOptions {
  readonly projectMeta: ReadonlyMap<string, SearchProjectMeta>;
  readonly rowMeta: ReadonlyMap<string, SearchRowMeta>;
  readonly agentStatus: ReadonlyMap<string, AgentStatusEntry>;
  readonly workspaceStatus?: ReadonlyMap<string, SidebarBucket>;
}

function filterBucket(node: TreeNode, options: SearchOptions): FilterStatusBucket | undefined {
  if (node.contextOnly) return;
  const key = node.kind === "agent" ? node.key : node.agentKey;
  const status = key ? options.agentStatus.get(key) : undefined;
  // Only compact or empty workspaces can stand in for a chat while status loads.
  const bucket = status ? displayBucket(status) : node.kind === "workspace" && !node.primaryAgentKey
    ? options.workspaceStatus?.get(node.key) : undefined;
  return bucket === "done" ? undefined : bucket;
}

/** A workspace name or branch can qualify a chat, but a sibling's provider or title cannot. */
function searchScope(filter: SidebarFilter, options: SearchOptions) {
  const tokens = filter.query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const providers = new Set(filter.providers.map((p) => p.toLowerCase()));
  return {
    tokens,
    projectText(key: string) {
      const meta = options.projectMeta.get(key);
      if (filter.hostId !== null && meta?.hostId !== filter.hostId) return null;
      return tokens.length && meta ? `${meta.name} ${meta.rootPath}` : "";
    },
    childText(node: TreeNode, inherited: string) {
      if (!tokens.length || node.kind !== "workspace") return inherited;
      const meta = options.rowMeta.get(node.key);
      return meta ? [meta.title, meta.branch].join(" ") : inherited;
    },
    matches(node: TreeNode, project: string, workspace: string) {
      if (!providers.size && !tokens.length) return true;
      const meta = options.rowMeta.get(node.key);
      if (providers.size && (!meta?.provider || !providers.has(meta.provider.toLowerCase()))) return false;
      return !tokens.length || matchesTokens(
        [meta?.title, meta?.chatTitle, meta?.branch, meta?.provider, project, workspace].join(" "), tokens,
      );
    },
  };
}

/** Replace the status criterion with each option in one pass over unfiltered, unpaged roots.
 * A focused chat is itself a root. Multiple matching chats in one workspace count once. */
export function countFilterWorkspaces(
  blocks: readonly ProjectTree[],
  filter: SidebarFilter,
  options: SearchOptions,
  summaries?: ReadonlyMap<string, NodeDescendantSummary>,
): Record<FilterStatusBucket, number> {
  const scope = searchScope(filter, options);
  const seen: Record<FilterStatusBucket, Set<string>> = {
    needs_input: new Set(), failed: new Set(), running: new Set(), waiting: new Set(), attention: new Set(),
  };
  // The unfiltered dock stays visible through activity updates. Reuse the
  // bottom-up status index until text or provider matching needs individual chats.
  const byRoot = !scope.tokens.length && !filter.providers.length ? summaries : undefined;
  function visit(node: TreeNode, root: string, project: string, workspace: string) {
    const bucket = filterBucket(node, options);
    if (bucket && !seen[bucket].has(root) && scope.matches(node, project, workspace)) seen[bucket].add(root);
    if (!node.children.length) return;
    const summary = byRoot?.get(node.key);
    const totals = summary?.local ?? summary;
    if (totals) {
      if (totals.needsCount) seen.needs_input.add(root);
      if (totals.failedCount) seen.failed.add(root);
      if (totals.runningCount) seen.running.add(root);
      if (totals.waitingCount) seen.waiting.add(root);
      if (totals.unreadCount) seen.attention.add(root);
      if (summary?.local) for (const child of node.children) {
        if (child.kind === "workspace") visit(child, child.key, project, "");
      }
      return;
    }
    const text = scope.childText(node, workspace);
    for (const child of node.children) {
      if (child.kind === "workspace") visit(child, child.key, project, "");
      else visit(child, root, project, text);
    }
  }
  for (const block of blocks) {
    const project = scope.projectText(block.projectKey);
    if (project === null) continue;
    for (const root of block.roots) visit(root, root.key, project, "");
    if (block.idle) for (const root of block.idle) visit(root, root.key, project, "");
  }
  return {
    needs_input: seen.needs_input.size, failed: seen.failed.size, running: seen.running.size,
    waiting: seen.waiting.size, attention: seen.attention.size,
  };
}

/**
 * Filters project blocks by text query, status buckets, provider IDs, and host ID.
 * Keeps ancestor rows along any matched child's path and promotes matched idle rows into `roots`
 * so filtered results are never hidden behind collapsed inactive groups.
 */
export function filterProjectBlocks<T extends ProjectTree>(
  blocks: readonly T[],
  filter: SidebarFilter,
  options: SearchOptions,
): FilteredTreeResult<T> {
  const scope = searchScope(filter, options);
  const statusSet = new Set(filter.statuses);
  const hasRowCriteria = statusSet.size > 0 || filter.providers.length > 0;
  const matchedNodeKeys = new Set<string>();
  let chatCount = 0;
  let workspaceCount = 0;
  const out: T[] = [];

  for (const block of blocks) {
    const projectHaystack = scope.projectText(block.projectKey);
    if (projectHaystack === null) continue;

    const matchedWorkspaces = new Set<string>();
    const filterNodes = (nodes: readonly TreeNode[], owner?: string, workspaceText = ""): TreeNode[] => {
      const kept: TreeNode[] = [];
      for (const node of nodes) {
        // Combine a workspace name or branch with filters on its chats, without
        // expanding every conversation just because its workspace matched a text search.
        const workspace = node.kind === "workspace" ? node.key : owner ?? node.key;
        const inherited = node.kind === "workspace" ? "" : workspaceText;
        const bucket = statusSet.size ? filterBucket(node, options) : undefined;
        const selfMatch = !node.contextOnly && (!statusSet.size || (bucket && statusSet.has(bucket)))
          && scope.matches(node, projectHaystack, inherited);
        const childText = hasRowCriteria || !selfMatch ? scope.childText(node, inherited) : inherited;
        const keptChildren = node.children.length > 0 ? filterNodes(node.children, workspace, childText) : [];
        if (selfMatch && !matchedNodeKeys.has(node.key)) {
          matchedNodeKeys.add(node.key);
          matchedWorkspaces.add(workspace);
          if (node.kind === "agent" || node.agentKey) chatCount++;
        }
        if (selfMatch || keptChildren.length > 0) {
          const sameChildren = keptChildren.length === node.children.length && keptChildren.every((c, i) => c === node.children[i]);
          kept.push(!selfMatch ? { ...node, children: keptChildren, contextOnly: true }
            : sameChildren ? node : { ...node, children: keptChildren });
        }
      }
      return kept;
    };

    const keptRoots = filterNodes(block.roots);
    const keptIdle = block.idle && block.idle.length > 0 ? filterNodes(block.idle) : [];
    const combinedRoots = keptIdle.length > 0 ? [...keptRoots, ...keptIdle] : keptRoots;

    if (combinedRoots.length > 0) {
      workspaceCount += matchedWorkspaces.size;
      out.push({
        ...block,
        roots: combinedRoots,
        idle: undefined,
      });
    } else if (!hasRowCriteria && scope.tokens.length > 0 && matchesTokens(projectHaystack, scope.tokens)) {
      // Allow finding an empty project directly by its name/path when no session-only filter is active.
      out.push({
        ...block,
        roots: [],
        idle: undefined,
      });
    }
  }

  return {
    blocks: out,
    matchedNodeKeys,
    workspaceCount,
    chatCount,
  };
}

/**
 * The newest activity day among a row's agent and every agent below it; Infinity when one of them
 * has no known day (not yet loaded, or outside the dated set), so such a row never counts as older.
 */
export function latestActivityDay(
  node: TreeNode,
  agentDay: ReadonlyMap<string, number>,
  backgroundWork?: ReadonlyMap<string, number>,
  openTabs?: ReadonlySet<string>,
  occupied?: ReadonlySet<string>,
): number {
  if (node.kind === "workspace" && (openTabs?.has(node.key) || occupied?.has(node.key))) return Infinity;
  const own = node.kind === "workspace" ? node.agentKey : node.key;
  let latest = -Infinity;
  if (own !== null) {
    // A quiet heartbeat can be weeks old. Exclude live tasks from the Inactive archive group.
    if (backgroundWork?.has(own)) return Infinity;
    const day = agentDay.get(own);
    if (day === undefined) return Infinity;
    latest = day;
  }
  for (const child of node.children) latest = Math.max(latest, latestActivityDay(child, agentDay, backgroundWork, openTabs, occupied));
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

export const FILTER_BATCH_CAP = 25;

type CapItem = TreeNode | ProjectTree;
const capKey = (item: CapItem) => "projectKey" in item ? item.projectKey : item.key;

export interface CappedSessionsResult<T = TreeNode> {
  readonly visible: readonly T[];
  readonly hiddenCount: number;
  readonly canCollapse: boolean;
  readonly hiddenStatus: HiddenStatusSummary;
}

export interface CapSessionOptions<T = TreeNode> {
  /** Base threshold (`0` disables folding). */
  readonly threshold: number;
  /** Current limit for this group (defaults to `threshold`; grows by batches on expand). */
  readonly limit?: number;
  readonly isLevelPinned?: (nodeKey: string) => boolean;
  readonly isActive?: (nodeKey: string) => boolean;
  readonly isUrgent?: (node: T) => boolean;
  readonly isWaiting?: (node: T) => boolean;
  readonly isFailed?: (node: T) => boolean;
  readonly isUnread?: (node: T) => boolean;
}

const EMPTY_HIDDEN_STATUS: HiddenStatusSummary = { waitingCount: 0, failedCount: 0, unreadCount: 0 };

/** True when a node or any descendant is actively running, waiting on background work, waiting for input/permission, or failed. */
export function isNodeUrgentForCap(
  node: TreeNode,
  agentStatus: ReadonlyMap<string, AgentStatusEntry>,
  descendantSummary: ReadonlyMap<string, NodeDescendantSummary>,
  workspaceStatus?: ReadonlyMap<string, Activity>,
): boolean {
  if (workspaceStatus?.get(node.key)?.some(mark => mark.bucket !== "attention")) return true;
  const ownKey = node.contextOnly ? null : node.kind === "agent" ? node.key : node.agentKey;
  if (ownKey) {
    const status = agentStatus.get(ownKey);
    if (
      status &&
      (status.bucket === "running" ||
        status.bucket === "waiting" ||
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
        summary.waitingCount > 0 ||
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
  const ownKey = node.contextOnly ? null : node.kind === "agent" ? node.key : node.agentKey;
  if (ownKey && agentStatus.get(ownKey)?.bucket === "attention") return true;
  return (descendantSummary.get(node.key)?.unreadCount ?? 0) > 0;
}

/** Membership is determined before selection, pagination and archive protection. */
export interface WorkspaceGrouping {
  agentStatus: ReadonlyMap<string, AgentStatusEntry>;
  descendantSummary: ReadonlyMap<string, NodeDescendantSummary>;
  workspaceStatus: ReadonlyMap<string, Activity>;
  /** A root stays active while a workspace it dispatched into needs a look. */
  linkedActivity?: ReadonlyMap<string, LinkedActivity>;
  isOlderRoot(key: string): boolean;
  isLevelPinned(key: string): boolean;
  isChatProject(key: string): boolean;
  isTopPinned(key: string): boolean;
}

type IdleGrouping = Pick<WorkspaceGrouping, "workspaceStatus" | "isTopPinned" | "isLevelPinned" | "isChatProject">;

function isActiveIdleRoot(key: string, options: IdleGrouping): boolean {
  return options.workspaceStatus.has(key) || options.isTopPinned(key) || options.isLevelPinned(key);
}

/** Headers and Collapse all share the same scope, including projects beyond the current batch. */
export function foldableProjectKeys(blocks: readonly ProjectTree[], options: IdleGrouping): ReadonlySet<string> {
  const keys = new Set<string>();
  for (const block of blocks) {
    if (!block.roots.length) {
      if (!block.idle?.length) continue;
      // General omits unstarted chats unless a pin or native indicator brings them into view.
      if (options.isChatProject(block.projectKey) && !block.idle.some(node => isActiveIdleRoot(node.key, options))) continue;
    }
    keys.add(block.projectKey);
  }
  return keys;
}

/** The list, inactive preview and order editor must agree even while a search hides the group. */
export function partitionWorkspaceRoots(block: ProjectTree, options: WorkspaceGrouping) {
  const { agentStatus, descendantSummary, workspaceStatus, linkedActivity, isOlderRoot, isLevelPinned, isTopPinned } = options;
  const inactive: TreeNode[] = [];
  const activeRoots: TreeNode[] = [];
  for (const node of block.roots) {
    const key = node.key;
    const quiet = isOlderRoot(key)
      && !isLevelPinned(key) && !isTopPinned(key) && !linkedActivity?.has(key)
      && !isNodeUrgentForCap(node, agentStatus, descendantSummary, workspaceStatus)
      && !isNodeUnreadForCap(node, agentStatus, descendantSummary);
    (quiet ? inactive : activeRoots).push(node);
  }
  // A native indicator can precede the workspace's conversations.
  for (const node of block.idle ?? []) {
    if (isActiveIdleRoot(node.key, options)) activeRoots.push(node);
    else if (!options.isChatProject(block.projectKey)) inactive.push(node);
  }
  return { activeRoots, inactive };
}

function selectWithLimit<T extends CapItem>(
  nodes: readonly T[],
  limit: number,
  options: CapSessionOptions<T>,
): { visible: T[]; hidden: T[] } {
  const isPinned = options.isLevelPinned;
  const isActive = options.isActive;
  const isUrgent = options.isUrgent;
  const visible: T[] = [];
  const hidden: T[] = [];
  let normalSeen = 0;

  for (const node of nodes) {
    const key = capKey(node);
    // Level-pinned rows lead the list and do not consume the quota.
    if (isPinned?.(key)) {
      visible.push(node);
      continue;
    }
    if (normalSeen < limit) {
      normalSeen += 1;
      visible.push(node);
      continue;
    }
    if (isActive?.(key) || isUrgent?.(node)) {
      visible.push(node);
      continue;
    }
    hidden.push(node);
  }
  return { visible, hidden };
}

/**
 * Caps sibling projects, workspaces or chats to `limit`
 * ordinary rows while keeping level-pinned rows (quota-free), active-path rows, and urgent rows
 * visible. Include a lone remaining row in the current batch.
 */
export function capSessionNodes<T extends CapItem>(
  nodes: readonly T[],
  options: CapSessionOptions<T>,
): CappedSessionsResult<T> {
  const threshold = Math.max(0, Math.floor(options.threshold));
  if (threshold <= 0 || nodes.length <= threshold + 1) {
    return { visible: nodes, hiddenCount: 0, canCollapse: false, hiddenStatus: EMPTY_HIDDEN_STATUS };
  }
  const effectiveLimit = Math.max(threshold, Math.floor(options.limit ?? threshold));
  const { visible, hidden } = selectWithLimit(nodes, effectiveLimit, options);

  let canCollapse = false;
  if (effectiveLimit > threshold) {
    const base = selectWithLimit(nodes, threshold, options);
    canCollapse = base.hidden.length >= 2;
  }

  if (hidden.length <= 1) {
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
  nodes: readonly CapItem[],
  visibleKeys: ReadonlySet<string>,
  currentLimit: number,
  step: number,
  isLevelPinned?: (nodeKey: string) => boolean,
): number {
  let remaining = Math.max(1, Math.floor(step));
  let nonPinnedCount = 0;
  for (const node of nodes) {
    const key = capKey(node);
    if (isLevelPinned?.(key)) continue;
    nonPinnedCount += 1;
    if (!visibleKeys.has(key)) {
      remaining -= 1;
      if (remaining === 0) return Math.max(currentLimit, nonPinnedCount);
    }
  }
  return Math.max(currentLimit, nonPinnedCount);
}
