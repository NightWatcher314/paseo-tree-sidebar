import { Fragment, startTransition, useCallback, useDeferredValue, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { PanResponder, Platform, ScrollView, View, type ViewStyle } from "react-native";
import * as PaseoClient from "@getpaseo/plugin/client";
import {
  useAgents,
  useHosts,
  useProjects,
  useTranslation,
  useWorkspaces,
  type AgentRef,
  type PluginActionHandler,
  type PluginSidebarViewProps,
  type ProjectRef,
  type WorkspaceRef,
} from "@getpaseo/plugin/client";
import type { PluginAgentSnapshot, PluginWorkspaceSnapshot } from "@getpaseo/plugin";
import { checkoutKey, worktreeKey } from "../shared/project-rpc";
import {
  branchesBelow,
  buildTree,
  checkoutLanes,
  hoistLevelPins,
  worktreeProjectAliases,
  type Lane,
  type ProjectRoot,
  type ProjectTree,
  type TreeNode,
} from "../shared/tree";
import { computeGeometry, type SidebarSortMode } from "../shared/sidebar-settings";
import {
  EMPTY_SIDEBAR_FILTER,
  capSessionNodes,
  computeActivePath,
  filterProjectBlocks,
  isNodeUnreadForCap,
  isNodeUrgentForCap,
  isSidebarFilterActive,
  latestActivityDay,
  nextSessionBatchLimit,
  parseTimestampMs,
  sortProjectBlocksByMode,
  sortTreeNodesByMode,
  type CappedSessionsResult,
  type SidebarFilter,
} from "../shared/sidebar-logic";
import {
  PROJECT_INDICATOR_SEP,
  compareCreatedAsc,
  compareCreatedDesc,
  compareDisplayNameAsc,
  computeDescendantSummaries,
  computeProjectIndex,
  computeProjectPendingPermissions,
  computeProjectUrgency,
  mergeProjectUrgency,
  sameBranchList,
  sameCappedSessions,
  sameDescendantSummary,
  sameDragItemState,
  sameGitWorktree,
  sameLane,
  sameProjectIndex,
  sameProjectPartition,
  sameTerminalBucket,
  shareUnchanged,
  type AgentStatusEntry,
  type DragItemState,
  type NodeDescendantSummary,
} from "../shared/sidebar-perf";
import { useStablePalette, worktreeBadge } from "./look";
import { agentBucket, isAgentTurnActive } from "./marks";
import { useMarkReadFromSet } from "./mark-read";
import type { Bucket } from "./look";
import { GeneralPlaceholder, useChatDir } from "./chat";
import { chatText } from "./chat-strings";
import { RetitleBridge, createRetitleAvailabilityStore } from "./retitle";
import { HiddenProjects } from "./hide-project";
import { ReorderBar, useProjectOrder } from "./project-order";
import {
  applyOrder,
  dropIndex,
  move,
  nodesFor,
  orderTree,
  placeAt,
  projectOrderKey,
  rootsGroup,
  sectionByHost,
  staleNodeOrderGroups,
  upgradeOrder,
  type BlockLayout,
} from "../shared/project-order";
import { usePendingPermissions } from "./pending-permissions";
import { useProviderSubagents, useSyncOwnHostSubagents, useSyncRemoteHostSubagents } from "./running-items";
import {
  EMPTY_KEYED_STORE,
  createKeyedStore,
  mapKeyedStoreKey,
  useDerivedKeyedStore,
  useKeyedStore,
} from "./keyed-store";
import {
  parseFocusedRunningTab,
  useFocusedRunningTabKey,
  useOptionalOpenPanel,
  useOptionalOpenSettings,
  useOptionalSidebarView,
  useOptionalWorkspaceLayout,
  type OpenPluginPanel,
  type WorkspaceLayoutGetter,
} from "./workspace-layout";
import { ContextMenuHost, type ContextMenuItem, type ContextMenuState } from "./sidebar/context-menu";
import {
  BatchActionBar,
  BatchArchiveModal,
  BatchBroadcastModal,
  useBatchController,
  type SelectedRowDescriptor,
} from "./sidebar/batch-actions";
import { extText } from "./sidebar/ext-strings";
import { PinnedSection } from "./sidebar/pinned-section";
import { SidebarFilterEmptyState, SidebarHeader } from "./sidebar/sidebar-header";
import { useSidebarIndex, useSidebarSearchIndex } from "./sidebar/use-sidebar-index";
import { useSidebarCollapse, useSidebarSettingsValues } from "./sidebar/use-sidebar-prefs";
import {
  isGroupOpen as isGroupOpenIn,
  isNodeExplicitlyOpen,
  isProjectExplicitlyOpen,
} from "../shared/sidebar-state";
import {
  EMPTY_SELECTION,
  applyRowSelectionClick,
  flattenVisibleRowKeys,
  pruneSelection,
  shouldCommitSelectionState,
  toggleRowSelection,
  type SelectionModifiers,
  type SelectionState,
} from "../shared/sidebar-selection";
import { useOwnHost } from "./own-host";
import { createRowNavigationController } from "./row-navigation";
import { TerminalIndexWatcher, type WorkspaceTerminals } from "./terminal-index";
import { WorktreeBridge, type GitWorktree } from "./worktrees";
import {
  displayedOrder,
  hiddenKeySet,
  isHiddenProject,
  reorderSection,
  sectionSaved,
  unsavedLast,
  visibleProjectBlocks,
} from "./sidebar-visibility";
import {
  ROOT,
  FLASH_MS,
  NEVER,
  DAY_MS,
  EMPTY_KEYS,
  projectsGroup,
  isProjectsGroup,
  dragItemKey,
  type DragTarget,
  type Drag,
  type DropMark,
  type BranchBelow,
  type Ctx,
  type ProjectIndexEntry,
  type ProjectPartition,
} from "./tree/context";
import { PinnedTreeRow } from "./tree/node";
import { HostHeader, ProjectBlock } from "./tree/project";
import { markToggle } from "./tree/reveal";

const STRUCT_SEP = "\u001f";
/** Upper bound per group while filtering so broad single-letter queries never mount hundreds of rows at once. */
const FILTER_BATCH_CAP = 25;

const runTransition = (fn: () => void) => {
  if (typeof startTransition === "function") startTransition(fn);
  else fn();
};

const visibleWorkspace = (w: PluginWorkspaceSnapshot) => !w.background && !w.archivingAt;

// "closed" only means the agent's process is down (after a daemon restart, for instance); the
// session is still there and Paseo's own sidebar keeps it. Archived agents never reach here.
const visibleAgent = (a: PluginAgentSnapshot) => !a.background;

const hostUseActionHandler = (
  PaseoClient as { useActionHandler?: typeof PaseoClient.useActionHandler }
).useActionHandler;

function useOptionalActionHandler(action: string, handler: PluginActionHandler): void {
  if (typeof hostUseActionHandler === "function") {
    hostUseActionHandler(action, handler);
  }
}

export function NestedSidebar(
  view: PluginSidebarViewProps & { workspaceLayout?: WorkspaceLayoutGetter; openPanel?: OpenPluginPanel },
) {
  const workspaceLayout = useOptionalWorkspaceLayout(view.workspaceLayout);
  const openPanel = useOptionalOpenPanel(view.openPanel);
  const sidebarView = useOptionalSidebarView();
  const openSettings = useOptionalOpenSettings();
  // The free chat folder is a project like the others, drawn as "General" (see `isChatProject`).
  const { settings, patch: patchSetting } = useSidebarSettingsValues();
  const { t: tc } = useTranslation(chatText);
  const [filter, setFilter] = useState<SidebarFilter>(EMPTY_SIDEBAR_FILTER);
  const [filterResetToken, setFilterResetToken] = useState(0);
  const [filterPopoverOpen, setFilterPopoverOpen] = useState(false);
  const [searchFocused, setSearchFocused] = useState(false);
  const [searchRevealed, setSearchRevealed] = useState(false);
  const headerFocusRef = useRef<(() => void) | null>(null);
  const pendingSearchFocusRef = useRef(false);
  const filtering = isSidebarFilterActive(filter);
  const handleChangeFilter = useCallback((next: SidebarFilter) => runTransition(() => setFilter(next)), []);
  const handleCommitQuery = useCallback(
    (query: string) =>
      runTransition(() => setFilter((prev) => (prev.query === query ? prev : { ...prev, query }))),
    [],
  );
  const clearFilter = useCallback(() => {
    setFilterResetToken((n) => n + 1);
    runTransition(() => setFilter(EMPTY_SIDEBAR_FILTER));
  }, []);
  const handleSearchFocusChange = useCallback((isFocused: boolean) => runTransition(() => setSearchFocused(isFocused)), []);
  const handleSearchBlur = useCallback(() => {
    if (!filtering) setSearchRevealed(false);
  }, [filtering]);
  const handleHeaderPopoverChange = useCallback(
    (open: "filter" | "sort" | null) => setFilterPopoverOpen(open === "filter"),
    [],
  );
  const handleChangeProjectSort = useCallback(
    (mode: SidebarSortMode) => {
      void patchSetting("projectSortMode", mode);
    },
    [patchSetting],
  );
  const handleChangeSortMode = useCallback(
    (mode: SidebarSortMode) => {
      void patchSetting("sortMode", mode);
    },
    [patchSetting],
  );
  const chatDir = useChatDir(settings.showGeneral);
  const pendingPermissions = usePendingPermissions();
  const hasPendingPermission = useCallback(
    (ref: AgentRef) => pendingPermissions.get(ref.hostId)?.has(ref.id) ?? false,
    [pendingPermissions],
  );
  const inTree = visibleWorkspace;
  // Agents only reach the tree through their workspace, so filtering workspaces is enough.
  // Ordered lists use fast ISO-8601 comparators (no `localeCompare`), and immutable structural
  // relations are packed into one workspace query + one agent query to minimize per-update scans.
  const workspaceOrder = useWorkspaces({ where: inTree, orderBy: compareCreatedDesc });
  const agentOrder = useAgents({ where: visibleAgent, orderBy: compareCreatedAsc });
  const workspacesStructure = useWorkspaces({
    where: inTree,
    groupBy: (w) => `${w.project.key}${STRUCT_SEP}${w.parentAgent?.key ?? ROOT}${STRUCT_SEP}${w.directory}`,
  });
  const agentsStructure = useAgents({
    where: visibleAgent,
    groupBy: (a) => `${a.workspace.key}${STRUCT_SEP}${a.parentAgent?.key ?? ROOT}${STRUCT_SEP}${a.cwd}`,
  });
  // Every project, empty ones included: a project whose sessions are all archived keeps its block.
  const projects = useProjects({ orderBy: compareDisplayNameAsc });
  const byRoot = useProjects({ groupBy: (pr) => pr.rootPath });
  const ownHost = useOwnHost();

  const {
    rawWorkspaceProject,
    workspaceParentAgent,
    workspaceRefs,
    workspaceDirs,
    workspaceAgentCount,
    agentWorkspace,
    agentParent,
    agentRefs,
    agentCwds,
  } = useMemo(() => {
    const rawWorkspaceProject = new Map<string, string>();
    const workspaceParentAgent = new Map<string, string | null>();
    const workspaceRefs = new Map<string, (typeof workspaceOrder)[number]>();
    const workspaceDirs: Array<{ readonly key: string; readonly hostId: string; readonly dir: string }> = [];
    for (const group of workspacesStructure) {
      const firstSep = group.key.indexOf(STRUCT_SEP);
      const secondSep = firstSep >= 0 ? group.key.indexOf(STRUCT_SEP, firstSep + 1) : -1;
      if (firstSep < 0 || secondSep < 0) continue;
      const projectKey = group.key.slice(0, firstSep);
      const creatorKey = group.key.slice(firstSep + 1, secondSep);
      const dir = group.key.slice(secondSep + 1);
      const parent = creatorKey === ROOT ? null : creatorKey;
      for (const ref of group.items) {
        if (projectKey) rawWorkspaceProject.set(ref.key, projectKey);
        workspaceParentAgent.set(ref.key, parent);
        workspaceRefs.set(ref.key, ref);
        if (dir.length > 0) workspaceDirs.push({ key: ref.key, hostId: ref.hostId, dir });
      }
    }

    const agentWorkspace = new Map<string, string>();
    const workspaceAgentCount = new Map<string, number>();
    const agentParent = new Map<string, string | null>();
    const agentRefs = new Map<string, (typeof agentOrder)[number]>();
    const agentCwds: Array<{ readonly key: string; readonly hostId: string; readonly dir: string }> = [];
    for (const group of agentsStructure) {
      const firstSep = group.key.indexOf(STRUCT_SEP);
      const secondSep = firstSep >= 0 ? group.key.indexOf(STRUCT_SEP, firstSep + 1) : -1;
      if (firstSep < 0 || secondSep < 0) continue;
      const wsKey = group.key.slice(0, firstSep);
      const parentKey = group.key.slice(firstSep + 1, secondSep);
      const cwd = group.key.slice(secondSep + 1);
      const parent = parentKey === ROOT ? null : parentKey;
      for (const ref of group.items) {
        if (wsKey) {
          agentWorkspace.set(ref.key, wsKey);
          workspaceAgentCount.set(wsKey, (workspaceAgentCount.get(wsKey) ?? 0) + 1);
        }
        agentParent.set(ref.key, parent);
        agentRefs.set(ref.key, ref);
        if (cwd.length > 0) agentCwds.push({ key: ref.key, hostId: ref.hostId, dir: cwd });
      }
    }

    return {
      rawWorkspaceProject,
      workspaceParentAgent,
      workspaceRefs,
      workspaceDirs,
      workspaceAgentCount,
      agentWorkspace,
      agentParent,
      agentRefs,
      agentCwds,
    };
  }, [workspacesStructure, agentsStructure]);

  const { ownHostCwds, ownEntityCwds } = useMemo(() => {
    if (ownHost === null) return { ownHostCwds: [] as readonly string[], ownEntityCwds: new Map<string, string>() };
    const set = new Set<string>();
    const byEntity = new Map<string, string>();
    for (const entry of agentCwds) {
      if (entry.hostId === ownHost) {
        set.add(entry.dir);
        byEntity.set(entry.key, entry.dir);
      }
    }
    for (const entry of workspaceDirs) {
      if (entry.hostId === ownHost) {
        set.add(entry.dir);
        byEntity.set(entry.key, entry.dir);
      }
    }
    // Project roots too: a project opened on a linked worktree folder is drawn in its main project.
    for (const group of byRoot) {
      if (group.key.length > 0 && group.items.some((r) => r.hostId === ownHost)) set.add(group.key);
    }
    return { ownHostCwds: [...set].sort(), ownEntityCwds: byEntity };
  }, [ownHost, agentCwds, workspaceDirs, byRoot]);
  const [turnWatch, setTurnWatch] = useState<{ count: number; cwds: readonly string[] }>({ count: 0, cwds: [] });
  const activeAgentKeyForWatch = view.active.agent?.key ?? null;
  const activeWsKeyForWatch = view.active.workspace?.key ?? null;
  const watchCwds = useMemo(() => {
    const out: string[] = [];
    if (activeAgentKeyForWatch) {
      const cwd = ownEntityCwds.get(activeAgentKeyForWatch);
      if (cwd) out.push(cwd);
    }
    if (activeWsKeyForWatch) {
      const dir = ownEntityCwds.get(activeWsKeyForWatch);
      if (dir && !out.includes(dir)) out.push(dir);
    }
    for (const cwd of turnWatch.cwds) {
      if (!out.includes(cwd)) out.push(cwd);
    }
    return out;
  }, [activeAgentKeyForWatch, activeWsKeyForWatch, ownEntityCwds, turnWatch.cwds]);
  // Worktree polling runs in `<WorktreeBridge>` so 60s no-op refetches never re-render `NestedSidebar`.
  const worktreesStore = useRef(createKeyedStore<GitWorktree>(new Map(), sameGitWorktree)).current;
  const [worktrees, setWorktrees] = useState<ReadonlyMap<string, GitWorktree>>(() => new Map());
  // Projects opened on a linked worktree folder, drawn inside their main checkout's project.
  const projectAlias = useMemo(() => {
    const roots: ProjectRoot[] = [];
    for (const group of byRoot) for (const ref of group.items) roots.push({ key: ref.key, hostId: ref.hostId, rootPath: group.key });
    return worktreeProjectAliases(roots, (hostId, rootPath) => worktrees.get(worktreeKey(hostId, rootPath))?.mainWorktreePath ?? null);
  }, [byRoot, worktrees]);

  const { tree, workspaceProject } = useMemo(() => {
    const workspaceProject = new Map<string, string>();
    for (const [ws, pr] of rawWorkspaceProject) workspaceProject.set(ws, projectAlias.get(pr) ?? pr);
    return {
      tree: buildTree({
        workspaces: workspaceOrder.map((r) => r.key),
        agents: agentOrder.map((r) => r.key),
        workspaceProject,
        workspaceParentAgent,
        agentWorkspace,
        agentParent,
      }),
      workspaceProject,
    };
  }, [workspaceOrder, agentOrder, rawWorkspaceProject, workspaceParentAgent, agentWorkspace, agentParent, projectAlias]);

  const focusedRunningRaw = useFocusedRunningTabKey(workspaceLayout, view.active.workspace, ownHost);
  const focusedRunning = useMemo(() => parseFocusedRunningTab(focusedRunningRaw), [focusedRunningRaw]);
  const activeSubagentMap = useMemo(
    () => (focusedRunning?.rowKey ? new Map([[focusedRunning.rowKey, true] as const]) : new Map<string, boolean>()),
    [focusedRunning],
  );
  const activeSubagentStore = useKeyedStore(activeSubagentMap);
  const focusedSubagentParentKey = useMemo(() => {
    if (!focusedRunning) return null;
    for (const ref of agentRefs.values()) {
      if (ref.hostId === focusedRunning.hostId && ref.id === focusedRunning.parentAgentId) return ref.key;
    }
    return null;
  }, [focusedRunning, agentRefs]);
  const focusedSubagentEntryKey = focusedRunning?.entryKey ?? null;
  const hasFocusedSubagentTab = focusedRunning !== null;

  const hostBaseFontSize = view.theme.fontSize?.base;
  const g = useMemo(
    () =>
      computeGeometry({
        densityPreset: settings.densityPreset,
        fontScale: settings.fontScale,
        hostBaseFontSize,
      }),
    [settings.densityPreset, settings.fontScale, hostBaseFontSize],
  );

  // Top-level aggregated status queries replace 7-9 per-row/per-project collection subscriptions
  // and also supply the unread set for `useMarkReadFromSet` (avoiding a separate `useAgents` scan).
  const agentsByStatus = useAgents({
    where: visibleAgent,
    groupBy: (a) => {
      const pendingPerm = hasPendingPermission(a.ref);
      const unreadFlag = a.requiresAttention && a.attentionReason === "finished" ? "1" : "0";
      return `${agentBucket(a, pendingPerm)}|${isAgentTurnActive(a.status) ? "1" : "0"}|${pendingPerm ? "1" : "0"}|${unreadFlag}`;
    },
  });
  const { descendantSummary, projectPendingPermissions, agentStatus, unreadAgents } = useMemo(() => {
    const statusMap = new Map<string, AgentStatusEntry>();
    const unread = new Set<string>();
    for (const group of agentsByStatus) {
      const [bucket = "done", activeFlag = "0", permFlag = "0", unreadFlag = "0"] = String(group.key).split("|");
      const entry: AgentStatusEntry = {
        bucket: bucket as Bucket,
        activeTurn: activeFlag === "1",
        pendingPermission: permFlag === "1",
      };
      const isUnreadGroup = unreadFlag === "1";
      for (const ref of group.items) {
        statusMap.set(ref.key, entry);
        if (isUnreadGroup) unread.add(ref.key);
      }
    }
    const summary = computeDescendantSummaries(tree, statusMap);
    const pendingProjects = computeProjectPendingPermissions(tree, summary, statusMap);
    return {
      descendantSummary: summary,
      projectPendingPermissions: pendingProjects,
      agentStatus: statusMap,
      unreadAgents: unread,
    };
  }, [tree, agentsByStatus]);
  // Unchanged values keep their object so only the rows whose numbers moved re-render.
  const sharedSummary = useRef<ReadonlyMap<string, NodeDescendantSummary>>(new Map());
  sharedSummary.current = shareUnchanged(sharedSummary.current, descendantSummary, sameDescendantSummary);
  const summaryStore = useKeyedStore(sharedSummary.current);
  const pendingMap = useMemo(
    () => new Map([...projectPendingPermissions].map((key) => [key, true] as const)),
    [projectPendingPermissions],
  );
  const sharedPending = useRef<ReadonlyMap<string, boolean>>(new Map());
  sharedPending.current = shareUnchanged(sharedPending.current, pendingMap, (a, b) => a === b);
  const pendingStore = useKeyedStore(sharedPending.current);

  const workspacesByProjectIndicator = useWorkspaces({
    where: inTree,
    groupBy: (w) => `${w.project.key}${PROJECT_INDICATOR_SEP}${w.indicator}`,
  });
  const projectUrgent = useMemo(
    () =>
      mergeProjectUrgency(
        computeProjectUrgency(
          workspacesByProjectIndicator.map((group) => {
            const sep = group.key.lastIndexOf(PROJECT_INDICATOR_SEP);
            const alias = sep > 0 ? projectAlias.get(group.key.slice(0, sep)) : undefined;
            return alias ? { ...group, key: alias + group.key.slice(sep) } : group;
          }),
        ),
        tree,
        agentStatus,
        descendantSummary,
      ),
    [workspacesByProjectIndicator, projectAlias, tree, agentStatus, descendantSummary],
  );
  const sharedUrgent = useRef<ReadonlyMap<string, Bucket>>(new Map());
  sharedUrgent.current = shareUnchanged(sharedUrgent.current, projectUrgent, (a, b) => a === b);
  const urgentStore = useKeyedStore(sharedUrgent.current);

  // Refresh a session folder's git branch promptly when an agent turn on this host completes.
  const prevActiveAgentsRef = useRef<Set<string> | null>(null);
  useEffect(() => {
    const currentActive = new Set<string>();
    for (const [key, entry] of agentStatus) {
      if (entry.activeTurn && ownEntityCwds.has(key)) currentActive.add(key);
    }
    const previous = prevActiveAgentsRef.current;
    prevActiveAgentsRef.current = currentActive;
    if (!previous) return;
    const finishedCwds = new Set<string>();
    for (const key of previous) {
      if (!currentActive.has(key)) {
        const cwd = ownEntityCwds.get(key);
        if (cwd) finishedCwds.add(cwd);
      }
    }
    if (finishedCwds.size > 0) {
      setTurnWatch((prev) => ({ count: prev.count + 1, cwds: [...finishedCwds] }));
    }
  }, [agentStatus, ownEntityCwds]);

  // Terminals and scripts are not rows: the row that carries their workspace counts them. The
  // watcher writes straight into `terminalsStore` so terminal churn never re-renders `NestedSidebar`.
  const terminalsStore = useRef(createKeyedStore<WorkspaceTerminals>(new Map(), sameTerminalBucket)).current;
  // The agent each workspace row stands for: pinned rows open it rather than the workspace.
  const rowAgentByWorkspace = useMemo(() => {
    const map = new Map<string, string>();
    const walk = (nodes: readonly TreeNode[]) => {
      for (const n of nodes) {
        if (n.kind === "workspace" && n.agentKey) map.set(n.key, n.agentKey);
        walk(n.children);
      }
    };
    for (const block of tree) walk(block.roots);
    return map;
  }, [tree]);
  const resolveRootAgent = useCallback(
    (workspaceKey: string): AgentRef | null => {
      const key = rowAgentByWorkspace.get(workspaceKey);
      return key ? (agentRefs.get(key) ?? null) : null;
    },
    [rowAgentByWorkspace, agentRefs],
  );

  // One top-level query replaces a per-Node `useAgent(ref, a => a.backgroundWork.count)` subscription.
  const hasBackgroundWork = useCallback(
    (a: PluginAgentSnapshot) => visibleAgent(a) && a.backgroundWork.count > 0,
    [],
  );
  const bgWorkAgents = useAgents({
    where: settings.showRunningItems ? hasBackgroundWork : NEVER,
  });
  const backgroundWorkMap = useMemo(
    () => new Map(bgWorkAgents.map((r) => [r.key, true] as const)),
    [bgWorkAgents],
  );
  const sharedBackgroundWork = useRef<ReadonlyMap<string, boolean>>(new Map());
  sharedBackgroundWork.current = shareUnchanged(sharedBackgroundWork.current, backgroundWorkMap, (a, b) => a === b);
  const backgroundWorkAgentsStore = useKeyedStore(sharedBackgroundWork.current);

  const pendingPermissionsMap = useMemo(() => {
    const map = new Map<string, boolean>();
    if (pendingPermissions.size === 0) return map;
    for (const [key, ref] of agentRefs) {
      if (pendingPermissions.get(ref.hostId)?.has(ref.id)) map.set(key, true);
    }
    return map;
  }, [pendingPermissions, agentRefs]);
  const sharedPendingPermissions = useRef<ReadonlyMap<string, boolean>>(new Map());
  sharedPendingPermissions.current = shareUnchanged(sharedPendingPermissions.current, pendingPermissionsMap, (a, b) => a === b);
  const pendingPermissionsStore = useKeyedStore(sharedPendingPermissions.current);

  // Retitle availability polling runs in `<RetitleBridge>` so 30s refetches never re-render `NestedSidebar`.
  const retitleStore = useRef(createRetitleAvailabilityStore()).current;
  const retitleAvailable = useCallback((hostId: string) => retitleStore.isAvailable(hostId), [retitleStore]);
  const rowWorktrees = useMemo(() => {
    const map = new Map<string, string>();
    const add = (entries: readonly { readonly key: string; readonly hostId: string; readonly dir: string }[]) => {
      for (const entry of entries) {
        const info = worktrees.get(worktreeKey(entry.hostId, entry.dir));
        if (info && worktreeBadge(info)) map.set(entry.key, checkoutKey(entry.hostId, info));
      }
    };
    add(agentCwds);
    add(workspaceDirs);
    return map;
  }, [agentCwds, workspaceDirs, worktrees]);
  const rowWorktree = useCallback((nodeKey: string) => rowWorktrees.get(nodeKey) ?? null, [rowWorktrees]);
  // Every row's branch, badge or not (the main checkout on its default branch counts too), for the
  // nested-branch summary. Keyed like the badge's checkout, so one worktree and branch is one entry.
  const rowBranches = useMemo(() => {
    const map = new Map<string, { key: string; label: string; worktreePath: string | null }>();
    const add = (entries: readonly { readonly key: string; readonly hostId: string; readonly dir: string }[]) => {
      for (const entry of entries) {
        const info = worktrees.get(worktreeKey(entry.hostId, entry.dir));
        if (!info) continue;
        const label = info.detached ? (info.head ?? "HEAD") : (info.branch ?? info.head ?? "HEAD");
        map.set(entry.key, { key: checkoutKey(entry.hostId, info), label, worktreePath: info.isMain ? null : info.worktreePath });
      }
    };
    add(agentCwds);
    add(workspaceDirs);
    return map;
  }, [agentCwds, workspaceDirs, worktrees]);
  const projectRefs = useMemo(() => new Map(projects.map((r) => [r.key, r])), [projects]);
  // The saved order names projects by host and root folder, which outlive the project's id; the
  // same folder on two hosts is two projects with places of their own.
  const projectRoot = useMemo(() => {
    const map = new Map<string, { orderKey: string; root: string }>();
    for (const group of byRoot) {
      for (const ref of group.items) map.set(ref.key, { orderKey: projectOrderKey(ref.hostId, group.key), root: group.key });
    }
    return map;
  }, [byRoot]);
  const order = useProjectOrder();
  const rootOf = useCallback((key: string) => projectRoot.get(key)?.orderKey ?? key, [projectRoot]);
  // The chat folder's project, on any host: drawn as "General", last until it is given a place.
  const isChatProject = useCallback(
    (key: string) => chatDir !== null && projectRoot.get(key)?.root === chatDir,
    [chatDir, projectRoot],
  );
  const hasChatProject = useMemo(() => {
    if (chatDir === null) return false;
    for (const entry of projectRoot.values()) {
      if (entry.root === chatDir) return true;
    }
    return false;
  }, [chatDir, projectRoot]);
  // Agents by the day of their last activity, for the "Inactive" groups: a coarse key, so streaming
  // does not re-render. Only General's agents unless the setting covers every project.
  const olderScope = settings.olderSessions;
  const whereDated = useCallback(
    (a: PluginAgentSnapshot) => visibleAgent(a) && (olderScope === "all" || (chatDir !== null && a.cwd === chatDir)),
    [olderScope, chatDir],
  );
  const agentDays = useAgents({
    where: olderScope === "off" ? NEVER : whereDated,
    groupBy: (a) => String(Math.floor(parseTimestampMs(a.lastActivityAt || a.createdAt) / DAY_MS)),
  });
  const agentDay = useMemo(() => {
    const map = new Map<string, number>();
    for (const group of agentDays) for (const ref of group.items) map.set(ref.key, Number(group.key));
    return map;
  }, [agentDays]);
  // An order saved before hosts were told apart names root folders: each such entry stands for
  // that folder's projects on every host until the order is saved again.
  const savedOrder = useMemo(
    () => upgradeOrder(order.saved, [...projectRoot.values()].map((v) => ({ key: v.orderKey, root: v.root }))),
    [order.saved, projectRoot],
  );
  const rootGroup = useCallback((projectKey: string) => rootsGroup(rootOf(projectKey)), [rootOf]);
  const nodeOrders = useCallback(
    (projectKey: string) =>
      nodesFor(order.nodes, rootGroup(projectKey), rootsGroup(projectRoot.get(projectKey)?.root ?? projectKey)),
    [order.nodes, rootGroup, projectRoot],
  );

  const collapse = useSidebarCollapse(settings.defaultCollapseSubagents);
  const [contextMenu, setContextMenu] = useState<ContextMenuState | null>(null);
  const canDragProjects = settings.projectSortMode === "manual" && !filtering;
  const canDragProjectsRef = useRef(canDragProjects);
  canDragProjectsRef.current = canDragProjects;
  const canDragSessions = settings.sortMode === "manual" && !filtering;
  const canDragSessionsRef = useRef(canDragSessions);
  canDragSessionsRef.current = canDragSessions;

  // With one host every project is on it, so it goes unsaid. With more, host section headers
  // are shown only when enabled; menus and remove dialogs still name the host to disambiguate.
  const hosts = useHosts();
  const multiHost = hosts.length > 1;
  const hostSections = multiHost && settings.showHostHeaders;
  const hostLabel = useCallback(
    (hostId: string) => (multiHost ? (hosts.find((h) => h.serverId === hostId)?.label || hostId) : null),
    [hosts, multiHost],
  );
  const hostOf = useCallback(
    (projectKey: string) => (hostSections ? (projectRefs.get(projectKey)?.hostId ?? null) : null),
    [hostSections, projectRefs],
  );
  const hiddenKeys = useMemo(() => hiddenKeySet(order.hidden), [order.hidden]);
  // Order keys of hidden projects: their place in the saved order survives reordering the rest.
  const hiddenRoots = useMemo(
    () => new Set(projects.filter((r) => isHiddenProject(r, hiddenKeys)).map((r) => rootOf(r.key))),
    [projects, hiddenKeys, rootOf],
  );

  const nodeMeta = useSidebarIndex({
    inTree,
    visibleAgent,
    sortMode: settings.sortMode,
    projectSortMode: settings.projectSortMode,
  });

  const searchIndex = useSidebarSearchIndex({
    active: filtering || searchFocused,
    needProviders: filterPopoverOpen || filter.providers.length > 0,
    inTree,
    visibleAgent,
    rowAgentByWorkspace,
    rowBranches,
    isChatProject,
    chatTitle: tc("title"),
  });

  // Projects with sessions in tree order (most recent work first), then empty ones by name.
  const allBlocks = useMemo(() => {
    const all: ProjectTree[] = [...tree];
    const inTreeSet = new Set(tree.map((b) => b.projectKey));
    for (const ref of projects) {
      if (!inTreeSet.has(ref.key) && !projectAlias.has(ref.key)) all.push({ projectKey: ref.key, roots: [] });
    }
    return all;
  }, [tree, projects, projectAlias]);
  // What a reorder starts from: every project where the sidebar puts it now, hidden ones included,
  // so a hidden project keeps its place even when the saved order has never named it.
  const chatOrderKeys = useMemo(
    () => new Set(allBlocks.filter((b) => isChatProject(b.projectKey)).map((b) => rootOf(b.projectKey))),
    [allBlocks, isChatProject, rootOf],
  );
  const baseOrder = useMemo(
    () => unsavedLast(displayedOrder(allBlocks.map((b) => rootOf(b.projectKey)), savedOrder), (k) => k, chatOrderKeys, savedOrder),
    [allBlocks, savedOrder, rootOf, chatOrderKeys],
  );
  // Rows pinned within their level go first among their siblings (pin order, or the manual order).
  const levelPinOrder = useMemo(
    () => new Map(collapse.state.levelPins.map((key, i) => [key, i] as const)),
    [collapse.state.levelPins],
  );
  const isLevelPinned = useCallback((key: string) => levelPinOrder.has(key), [levelPinOrder]);
  const topPinSet = useMemo(() => new Set(collapse.state.topPins), [collapse.state.topPins]);
  const isTopPinned = useCallback((key: string) => topPinSet.has(key), [topPinSet]);
  const fullBlocks = useMemo(() => {
    // Hidden from this sidebar (project.hide): by host and id, since ids can repeat across hosts.
    // With General turned off its folder's project is left out, like a hidden project.
    const shown = visibleProjectBlocks(allBlocks, projectRefs, hiddenKeys).filter((b) => settings.showGeneral || !isChatProject(b.projectKey));
    // Projects follow saved manual order (or activity/prompt order when selected); sessions inside follow `settings.sortMode`.
    const manualOrdered = unsavedLast(applyOrder(shown, savedOrder, (b) => rootOf(b.projectKey), "last"), (b) => rootOf(b.projectKey), chatOrderKeys, savedOrder).map((b) => ({
      ...b,
      roots:
        settings.sortMode === "manual"
          ? orderTree(b.roots, rootGroup(b.projectKey), nodeOrders(b.projectKey))
          : sortTreeNodesByMode(b.roots, settings.sortMode, nodeMeta),
    })).map((b) => ({ ...b, roots: hoistLevelPins(b.roots, levelPinOrder, settings.sortMode === "manual") }));
    const ordered =
      settings.projectSortMode === "manual"
        ? manualOrdered
        : sortProjectBlocksByMode(manualOrdered, settings.projectSortMode, nodeMeta);
    if (!hostSections) return ordered;
    // Hosts in the app's order, a host it no longer lists last; projects keep their order inside.
    return sectionByHost(ordered, (b) => hostOf(b.projectKey), hosts.map((h) => h.serverId));
  }, [allBlocks, projectRefs, hiddenKeys, savedOrder, rootOf, rootGroup, nodeOrders, hostSections, hosts, hostOf, settings.sortMode, settings.projectSortMode, nodeMeta, levelPinOrder, chatOrderKeys, settings.showGeneral, isChatProject]);

  // A project's top row pinned to the pinned section is drawn only there (with its nested rows);
  // nested rows stay under their parent, where the lineage is. `fullBlocks` keeps every row for the
  // pinned section, branch summaries, selection and the active path.
  const isPinnedWorkspace = useCallback((w: PluginWorkspaceSnapshot) => inTree(w) && w.pinnedAt !== null, [inTree]);
  const pinnedWorkspaces = useWorkspaces({ where: settings.showPinnedSection && settings.pinnedLeaveProject ? isPinnedWorkspace : NEVER });
  const blocks = useMemo(() => {
    const agents = settings.showPinnedSection && settings.pinnedLeaveProject ? topPinSet : EMPTY_KEYS;
    if (agents.size === 0 && pinnedWorkspaces.length === 0) return fullBlocks;
    const workspaces = new Set(pinnedWorkspaces.map((r) => r.key));
    const moved = (node: TreeNode) =>
      node.kind === "workspace" ? workspaces.has(node.key) || (node.agentKey !== null && agents.has(node.agentKey)) : agents.has(node.key);
    return fullBlocks.map((b) => {
      const roots = b.roots.filter((node) => !moved(node));
      return roots.length === b.roots.length ? b : { ...b, roots, movedOut: b.roots.length - roots.length };
    });
  }, [fullBlocks, topPinSet, pinnedWorkspaces, settings.showPinnedSection, settings.pinnedLeaveProject]);

  const filteredTree = useMemo(() => {
    if (!filtering) return { blocks, matchedNodeKeys: EMPTY_KEYS, matchedCount: 0 };
    // Filter over `fullBlocks` so top-pinned rows still surface under their projects while PinnedSection is hidden.
    return filterProjectBlocks(fullBlocks, filter, {
      projectMeta: searchIndex.projectMeta,
      rowMeta: searchIndex.rowMeta,
      agentStatus,
    });
  }, [filtering, blocks, fullBlocks, filter, searchIndex.projectMeta, searchIndex.rowMeta, agentStatus]);
  const displayBlocks = filteredTree.blocks;

  // Top-level rows where nothing, the row's own agent or any below it, was active for the set days.
  const olderRoots = useMemo(() => {
    const keys = new Set<string>();
    if (olderScope === "off" || agentDay.size === 0) return keys;
    const cutoff = Math.floor(Date.now() / DAY_MS) - settings.olderAfterDays;
    for (const block of fullBlocks) {
      if (olderScope === "general" && !isChatProject(block.projectKey)) continue;
      for (const node of block.roots) if (latestActivityDay(node, agentDay) < cutoff) keys.add(node.key);
    }
    return keys;
  }, [olderScope, agentDay, fullBlocks, isChatProject, settings.olderAfterDays]);
  const isOlderRoot = useCallback((key: string) => olderRoots.has(key), [olderRoots]);

  // Defer full-tree active-path derivations (`activePath`, `projectPartitionsMap`, `groupCapsMap`,
  // `visibleRowKeys`) so switching sessions never competes synchronously with the destination
  // workspace's first-frame mount. Immediate row highlight stays synchronous via `activeRowStore`.
  const deferredActiveWorkspaceKey = useDeferredValue(view.active.workspace?.key ?? null);
  const deferredActiveAgentKey = useDeferredValue(view.active.agent?.key ?? focusedSubagentParentKey);
  const activePath = useMemo(
    () =>
      computeActivePath(
        fullBlocks,
        deferredActiveWorkspaceKey,
        deferredActiveAgentKey,
      ),
    [fullBlocks, deferredActiveWorkspaceKey, deferredActiveAgentKey],
  );

  const [reordering, setReordering] = useState(false);
  useEffect(() => {
    if (!canDragProjects && reordering) setReordering(false);
  }, [canDragProjects, reordering]);
  // A project moves among its own host's projects: a place in another host's section would not show.
  const sectionOf = useCallback(
    (key: string) => blocks.filter((b) => hostOf(b.projectKey) === hostOf(key)),
    [blocks, hostOf],
  );
  const projectIndexMap = useMemo(() => computeProjectIndex(blocks, hostOf), [blocks, hostOf]);
  const sharedProjectIndex = useRef<ReadonlyMap<string, ProjectIndexEntry>>(new Map());
  sharedProjectIndex.current = shareUnchanged(sharedProjectIndex.current, projectIndexMap, sameProjectIndex);
  const projectIndexStore = useKeyedStore(sharedProjectIndex.current);
  const moveProject = useCallback(
    (key: string, delta: -1 | 1) => {
      const shown = sectionOf(key).map((b) => rootOf(b.projectKey));
      const host = hostOf(key);
      order.save(reorderSection(baseOrder, move(shown, sectionSaved(baseOrder, host), rootOf(key), delta), host, hiddenRoots));
    },
    [sectionOf, hostOf, order, baseOrder, rootOf, hiddenRoots],
  );
  const projectsGroupOf = useCallback((projectKey: string) => projectsGroup(hostOf(projectKey)), [hostOf]);

  // Desktop drag. The pressed item's siblings are measured when the press begins, on the page, so
  // the measures are fresh (react-native-web reports layout only when a size changes, not when a
  // row moves) and taken before the dragged item starts to move.
  const registry = useRef(new Map<string, Map<string, { item: View | null; head: View | null }>>());
  const measured = useRef<{ group: string; blocks: Map<string, BlockLayout> } | null>(null);
  const [drag, setDrag] = useState<Drag | null>(null);
  const dragEndedAt = useRef(0);
  const register = useCallback(({ group, key }: DragTarget, part: "item" | "head", node: View | null) => {
    let byKey = registry.current.get(group);
    if (!byKey) registry.current.set(group, (byKey = new Map()));
    const entry = byKey.get(key) ?? { item: null, head: null };
    entry[part] = node;
    if (entry.item || entry.head) byKey.set(key, entry);
    else byKey.delete(key);
  }, []);
  const measureGroup = useCallback((group: string) => {
    const blocks = new Map<string, BlockLayout>();
    measured.current = { group, blocks };
    for (const [key, { item, head }] of registry.current.get(group) ?? []) {
      item?.measureInWindow((_x, y, _w, height) => {
        const prev = blocks.get(key);
        blocks.set(key, { key, y, height, head: prev?.head });
      });
      head?.measureInWindow((_x, _y, _w, height) => {
        const prev = blocks.get(key);
        blocks.set(key, { key, y: prev?.y ?? 0, height: prev?.height ?? height, head: height });
      });
    }
  }, []);
  const groupBlocks = useCallback(
    (group: string) =>
      measured.current?.group === group
        ? [...measured.current.blocks.values()].filter((b) => b.height > 0).sort((x, y) => x.y - y.y)
        : [],
    [],
  );

  // Auto-scroll: while the pointer rests near the top or bottom edge of the list, the list scrolls,
  // so an item can be dragged past a project or session too long to fit on screen. The dragged
  // item's offset counts the scroll as well as the pointer's move, so it stays under the pointer.
  const scrollRef = useRef<ScrollView>(null);
  /** The scroll view's frame, measured for where its edges are on the page. */
  const frameRef = useRef<View>(null);
  const scroll = useRef({ y: 0, top: 0, height: 0, content: 0 });
  const active = useRef<{ target: DragTarget; dy: number; pageY: number; startScroll: number } | null>(null);
  const timer = useRef<ReturnType<typeof setInterval> | null>(null);
  const stopTimer = useCallback(() => {
    if (timer.current) clearInterval(timer.current);
    timer.current = null;
  }, []);
  useEffect(() => stopTimer, [stopTimer]);
  const offset = (a: NonNullable<typeof active.current>) => a.dy + scroll.current.y - a.startScroll;
  const tick = useCallback(() => {
    const a = active.current;
    const { y, top, height, content } = scroll.current;
    if (!a || height <= 0) return;
    const edge = Math.min(64, height / 4);
    let step = 0;
    if (a.pageY < top + edge) step = -Math.ceil(((top + edge - a.pageY) / edge) * 18);
    else if (a.pageY > top + height - edge) step = Math.ceil(((a.pageY - (top + height - edge)) / edge) * 18);
    if (step === 0) return;
    const next = Math.max(0, Math.min(Math.max(0, content - height), y + Math.max(-18, Math.min(18, step))));
    if (next === y) return;
    scroll.current.y = next;
    scrollRef.current?.scrollTo({ y: next, animated: false });
    setDrag({ group: a.target.group, key: a.target.key, dy: offset(a) });
  }, []);
  const pressedRef = useRef<DragTarget | null>(null);
  const compactRef = useRef(view.layout.compact);
  compactRef.current = view.layout.compact;
  const measureGroupRef = useRef(measureGroup);
  measureGroupRef.current = measureGroup;
  const pressed = useCallback((target: DragTarget) => {
    pressedRef.current = target;
  }, []);
  const dragMove = useCallback(
    (target: DragTarget, dy: number, pageY: number) => {
      const a = active.current;
      if (!a || a.target.group !== target.group || a.target.key !== target.key) {
        active.current = { target, dy, pageY, startScroll: scroll.current.y };
        frameRef.current?.measureInWindow((_x, top, _w, height) => {
          scroll.current.top = top;
          scroll.current.height = height;
        });
        stopTimer();
        timer.current = setInterval(tick, 16);
      } else {
        a.dy = dy;
        a.pageY = pageY;
      }
      setDrag({ group: target.group, key: target.key, dy: offset(active.current!) });
    },
    [stopTimer, tick],
  );
  /** The index the dragged item would land at among the others; null when it would stay put. */
  const landing = useCallback(
    ({ group, key }: DragTarget, dy: number) => {
      const all = groupBlocks(group);
      const at = dropIndex(all, key, dy);
      if (at < 0 || at === all.findIndex((b) => b.key === key)) return null;
      return { all, at };
    },
    [groupBlocks],
  );
  const dragEnd = useCallback(
    (target: DragTarget, rawDy: number | null) => {
      stopTimer();
      const a = active.current;
      active.current = null;
      setDrag(null);
      dragEndedAt.current = Date.now();
      if (rawDy === null) return;
      const dy = a ? rawDy + scroll.current.y - a.startScroll : rawDy;
      const land = landing(target, dy);
      if (!land) return;
      const shown = land.all.map((b) => b.key);
      if (isProjectsGroup(target.group)) {
        // Within the dragged project's host section; other hosts' places are left as they are.
        const host = hostOf(target.key);
        const next = placeAt(shown.map(rootOf), sectionSaved(baseOrder, host), rootOf(target.key), land.at);
        order.save(reorderSection(baseOrder, next, host, hiddenRoots));
      } else {
        // Only the children shown now: archived sessions do not come back, so they need no place.
        order.saveNodes(target.group, placeAt(shown, [], target.key, land.at));
      }
    },
    [landing, hostOf, order, baseOrder, rootOf, hiddenRoots, stopTimer],
  );
  const dropMark = useMemo((): DropMark | null => {
    if (!drag) return null;
    const land = landing(drag, drag.dy);
    if (!land) return null;
    const others = land.all.filter((b) => b.key !== drag.key);
    if (others.length === 0) return null;
    return land.at < others.length
      ? { group: drag.group, key: others[land.at].key, edge: "top" }
      : { group: drag.group, key: others[others.length - 1].key, edge: "bottom" };
  }, [drag, landing]);
  const guard = useCallback(
    <A extends unknown[]>(fn: (...args: A) => void) =>
      (...args: A) => {
        if (Date.now() - dragEndedAt.current > 400) fn(...args);
      },
    [],
  );

  // The one drag handler, on the list's frame: an ancestor of every row, so react-native-web always
  // asks it, however fast the pointer leaves the pressed row. It moves the item the press began on.
  /** Where the press began on the page. Offsets count from here: PanResponder's own `dy` starts at
   *  the moment the drag is granted, which drops the move that started it (all of it, after a quick
   *  flick), so the item would land short of the pointer. */
  const pressY = useRef(0);
  const lastY = useRef(0);
  const latestDrag = useRef({ dragMove, dragEnd });
  latestDrag.current = { dragMove, dragEnd };
  const step = (target: DragTarget) => latestDrag.current.dragMove(target, lastY.current - pressY.current, lastY.current);
  const stepRef = useRef(step);
  stepRef.current = step;
  const listResponder = useMemo(
    () =>
      PanResponder.create({
        // Runs first on every press in the list (capture goes from the top down), before a row
        // records itself, so a press outside any row leaves nothing to drag.
        onStartShouldSetPanResponderCapture: (e) => {
          pressedRef.current = null;
          pressY.current = lastY.current = e.nativeEvent.pageY;
          return false;
        },
        onMoveShouldSetPanResponderCapture: (_, gesture) => {
          const target = pressedRef.current;
          if (compactRef.current || target === null) return false;
          const isProject = isProjectsGroup(target.group);
          if (Math.abs(gesture.dy) > 6 && Math.abs(gesture.dy) > Math.abs(gesture.dx)) {
            return isProject ? canDragProjectsRef.current : canDragSessionsRef.current;
          }
          return false;
        },
        onPanResponderGrant: (e) => {
          lastY.current = e.nativeEvent.pageY;
          const target = pressedRef.current;
          if (target) {
            // Measure right before the first drag frame moves the item, so plain clicks never
            // pay for batch `measureInWindow` reflows.
            measureGroupRef.current(target.group);
            stepRef.current(target);
          }
        },
        onPanResponderMove: (e) => {
          lastY.current = e.nativeEvent.pageY;
          if (pressedRef.current) stepRef.current(pressedRef.current);
        },
        onPanResponderRelease: () => {
          const target = pressedRef.current;
          pressedRef.current = null;
          // The release lands where the last move left the pointer.
          if (target) latestDrag.current.dragEnd(target, lastY.current - pressY.current);
        },
        onPanResponderTerminate: () => {
          const target = pressedRef.current;
          pressedRef.current = null;
          if (target) latestDrag.current.dragEnd(target, null);
        },
        onPanResponderTerminationRequest: () => false,
      }).panHandlers,
    [],
  );

  const isProjectOpen = useCallback(
    (projectKey: string) => collapse.isProjectOpen(rootOf(projectKey)),
    [collapse, rootOf],
  );
  const toggleProject = useCallback(
    (projectKey: string) => collapse.toggleProject(rootOf(projectKey)),
    [collapse, rootOf],
  );
  const allProjectsCollapsed = useMemo(
    () => blocks.length > 0 && blocks.every((b) => !isProjectOpen(b.projectKey)),
    [blocks, isProjectOpen],
  );
  const toggleAllProjectsDeps = useRef({ blocks, allProjectsCollapsed, rootOf, setProjectsCollapsed: collapse.setProjectsCollapsed });
  toggleAllProjectsDeps.current = { blocks, allProjectsCollapsed, rootOf, setProjectsCollapsed: collapse.setProjectsCollapsed };
  const handleToggleAllProjects = useCallback(() => {
    const { blocks: currentBlocks, allProjectsCollapsed: allClosed, rootOf: toRoot, setProjectsCollapsed: setAll } =
      toggleAllProjectsDeps.current;
    if (currentBlocks.length === 0) return;
    setAll(
      currentBlocks.map((b) => toRoot(b.projectKey)),
      !allClosed,
    );
  }, []);
  const openContextMenu = useCallback(
    (
      title: string,
      x: number,
      y: number,
      items: readonly ContextMenuItem[],
      details?: ReactNode,
      showDetailsOnWeb?: boolean,
    ) => {
      setContextMenu({ title, x, y, items, details, showDetailsOnWeb });
    },
    [],
  );

  const subagents = useProviderSubagents(settings.showRunningItems);
  const {
    ownSubagentCandidates,
    ownSubagentIncludeFailed,
    remoteSubagentCandidates,
    remoteSubagentIncludeFailed,
  } = useMemo(() => {
    const ownCandidates: string[] = [];
    const ownIncludeFailed = new Set<string>();
    const remoteCandidates: AgentRef[] = [];
    const remoteIncludeFailed = new Set<string>();
    for (const [key, entry] of agentStatus) {
      if (!entry.activeTurn && entry.bucket === "done") continue;
      const ref = agentRefs.get(key);
      if (!ref) continue;
      if (ownHost && ref.hostId === ownHost) {
        ownCandidates.push(ref.id);
        ownIncludeFailed.add(ref.id);
      } else {
        remoteCandidates.push(ref);
        remoteIncludeFailed.add(ref.key);
      }
    }
    ownCandidates.sort();
    remoteCandidates.sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
    return {
      ownSubagentCandidates: ownCandidates,
      ownSubagentIncludeFailed: ownIncludeFailed,
      remoteSubagentCandidates: remoteCandidates,
      remoteSubagentIncludeFailed: remoteIncludeFailed,
    };
  }, [ownHost, agentStatus, agentRefs]);
  useSyncOwnHostSubagents({
    enabled: settings.showRunningItems,
    ownHost,
    subagents,
    candidateParentIds: ownSubagentCandidates,
    includeFailedIds: ownSubagentIncludeFailed,
  });
  useSyncRemoteHostSubagents({
    enabled: settings.showRunningItems,
    ownHost,
    subagents,
    candidates: remoteSubagentCandidates,
    includeFailedKeys: remoteSubagentIncludeFailed,
  });
  // Switching into a session counts as seeing its earlier failed sub-agents; a failure that happens
  // while already viewing the session stays visible until dismissed or until leaving and returning.
  const activeAgentRef = view.active.agent ?? null;
  const acknowledge = subagents.acknowledge;
  const prevActiveAgentKeyRef = useRef<string | null>(null);
  useEffect(() => {
    const nextKey = activeAgentRef?.key ?? null;
    if (nextKey && nextKey !== prevActiveAgentKeyRef.current && activeAgentRef) {
      acknowledge(activeAgentRef);
    }
    prevActiveAgentKeyRef.current = nextKey;
  }, [activeAgentRef, acknowledge]);

  const lanes = useMemo(() => {
    const collapsedNodes = new Set<string>();
    const collectCollapsed = (nodes: readonly TreeNode[]) => {
      for (const node of nodes) {
        if (!filtering && node.children.length > 0 && !collapse.isNodeOpen(node.key, true)) {
          collapsedNodes.add(node.key);
        }
        collectCollapsed(node.children);
      }
    };
    const all = new Map<string, Lane>();
    for (const block of displayBlocks) {
      if (!filtering && !isProjectOpen(block.projectKey)) continue;
      collectCollapsed(block.roots);
      for (const [key, lane] of checkoutLanes(block.roots, collapsedNodes, rowWorktree)) all.set(key, lane);
    }
    return all;
  }, [displayBlocks, filtering, isProjectOpen, collapse, rowWorktree]);
  const sharedLanes = useRef<ReadonlyMap<string, Lane>>(new Map());
  sharedLanes.current = shareUnchanged(sharedLanes.current, lanes, sameLane);
  const lanesStore = useKeyedStore(sharedLanes.current);

  const summaries = useMemo(() => {
    const byKey = new Map<string, { label: string; worktreePath: string | null }>();
    for (const b of rowBranches.values()) byKey.set(b.key, b);
    const all = new Map<string, readonly BranchBelow[]>();
    for (const block of fullBlocks) {
      for (const [node, counts] of branchesBelow(block.roots, (key) => rowBranches.get(key)?.key ?? null)) {
        all.set(node, counts.map(({ key, count }) => ({ ...byKey.get(key)!, count })));
      }
    }
    return all;
  }, [fullBlocks, rowBranches]);
  const sharedBranchesBelow = useRef<ReadonlyMap<string, readonly BranchBelow[]>>(new Map());
  sharedBranchesBelow.current = shareUnchanged(sharedBranchesBelow.current, summaries, sameBranchList);
  const branchesBelowStore = useKeyedStore(sharedBranchesBelow.current);

  const { t: te } = useTranslation(extText);
  const [selection, setSelection] = useState<SelectionState>(EMPTY_SELECTION);
  const selectionRef = useRef(selection);
  selectionRef.current = selection;
  const anchorRef = useRef<string | null>(null);
  const rowDescriptorsRef = useRef(new Map<string, SelectedRowDescriptor>());
  const [descriptorTick, setDescriptorTick] = useState(0);

  const [batchLimits, setBatchLimits] = useState<ReadonlyMap<string, number>>(() => new Map());
  useEffect(() => {
    setBatchLimits(new Map());
  }, [settings.maxVisibleSessions, filtering]);

  const { projectPartitionsMap, groupCapsMap } = useMemo(() => {
    const partitions = new Map<string, ProjectPartition>();
    const map = new Map<string, CappedSessionsResult>();
    const threshold = filtering ? FILTER_BATCH_CAP : settings.maxVisibleSessions;
    const isActiveNode = (nodeKey: string) =>
      nodeKey === activePath.activeNodeKey || activePath.ancestorNodes.has(nodeKey);
    const isUrgentNode = (node: TreeNode) => isNodeUrgentForCap(node, agentStatus, descendantSummary);
    const isUnreadNode = (node: TreeNode) => isNodeUnreadForCap(node, agentStatus, descendantSummary);

    const cap = (groupKey: string, nodes: readonly TreeNode[]) =>
      capSessionNodes(nodes, {
        threshold,
        limit: batchLimits.get(groupKey) ?? threshold,
        isLevelPinned,
        isActive: isActiveNode,
        isUrgent: isUrgentNode,
        isUnread: isUnreadNode,
      });

    for (const block of displayBlocks) {
      if (filtering) {
        partitions.set(block.projectKey, { activeRoots: block.roots, inactive: [] });
        map.set(`proj:${block.projectKey}`, cap(`proj:${block.projectKey}`, block.roots));
        continue;
      }
      const older: TreeNode[] = [];
      const activeRoots: TreeNode[] = [];
      for (const node of block.roots) {
        if (isOlderRoot(node.key) && !isActiveNode(node.key) && !isLevelPinned(node.key)) {
          older.push(node);
        } else {
          activeRoots.push(node);
        }
      }
      const chat = isChatProject(block.projectKey);
      const idle = !chat ? (block.idle ?? []) : [];
      const inactive = older.length > 0 && idle.length > 0 ? [...older, ...idle] : older.length > 0 ? older : idle;
      partitions.set(block.projectKey, { activeRoots, inactive });
      map.set(`proj:${block.projectKey}`, cap(`proj:${block.projectKey}`, activeRoots));
      if (inactive.length > 0) {
        map.set(`inactive:${block.projectKey}`, cap(`inactive:${block.projectKey}`, inactive));
      }
    }
    const walkChildren = (nodes: readonly TreeNode[]) => {
      for (const node of nodes) {
        if (node.children.length > 0) {
          const key = `node:${node.key}`;
          map.set(key, cap(key, node.children));
          if (!filtering && settings.showPinnedSection) {
            const pinKey = `pin:${key}`;
            map.set(pinKey, cap(pinKey, node.children));
          }
          walkChildren(node.children);
        }
      }
    };
    for (const block of filtering ? displayBlocks : fullBlocks) walkChildren(block.roots);
    return { projectPartitionsMap: partitions, groupCapsMap: map };
  }, [
    displayBlocks,
    fullBlocks,
    filtering,
    settings.maxVisibleSessions,
    settings.showPinnedSection,
    batchLimits,
    activePath,
    agentStatus,
    descendantSummary,
    isOlderRoot,
    isLevelPinned,
    isChatProject,
  ]);
  const sharedProjectPartitions = useRef<ReadonlyMap<string, ProjectPartition>>(new Map());
  sharedProjectPartitions.current = shareUnchanged(
    sharedProjectPartitions.current,
    projectPartitionsMap,
    sameProjectPartition,
  );
  const projectPartitionsStore = useKeyedStore(sharedProjectPartitions.current);
  const sharedGroupCaps = useRef<ReadonlyMap<string, CappedSessionsResult>>(new Map());
  sharedGroupCaps.current = shareUnchanged(sharedGroupCaps.current, groupCapsMap, sameCappedSessions);
  const groupCapsStore = useKeyedStore(sharedGroupCaps.current);

  const expandGroupBatchDeps = useRef({ threshold: settings.maxVisibleSessions, isLevelPinned });
  expandGroupBatchDeps.current = { threshold: settings.maxVisibleSessions, isLevelPinned };
  const expandGroupBatch = useCallback(
    (groupKey: string, nodes: readonly TreeNode[], visibleKeys: ReadonlySet<string>) => {
      markToggle();
      setBatchLimits((prev) => {
        const { threshold, isLevelPinned: pinned } = expandGroupBatchDeps.current;
        if (threshold <= 0) return prev;
        const current = prev.get(groupKey) ?? threshold;
        const nextLimit = nextSessionBatchLimit(nodes, visibleKeys, current, threshold, pinned);
        const next = new Map(prev);
        next.set(groupKey, nextLimit);
        return next;
      });
    },
    [],
  );
  const expandGroupAll = useCallback((groupKey: string, count: number) => {
    setBatchLimits((prev) => {
      const current = prev.get(groupKey) ?? 0;
      if (count <= current) return prev;
      const next = new Map(prev);
      next.set(groupKey, count);
      return next;
    });
  }, []);
  const collapseGroupBatch = useCallback((groupKey: string) => {
    markToggle();
    setBatchLimits((prev) => {
      if (!prev.has(groupKey)) return prev;
      const next = new Map(prev);
      next.delete(groupKey);
      return next;
    });
  }, []);

  const visibleRowKeys = useMemo(
    () =>
      reordering
        ? []
        : flattenVisibleRowKeys(
            displayBlocks,
            filtering ? () => true : isProjectOpen,
            filtering ? () => true : collapse.isNodeOpen,
            activePath,
            settings.keepActiveVisibleWhenCollapsed,
            (groupKey, nodes) => groupCapsMap.get(groupKey)?.visible ?? nodes,
          ),
    [reordering, displayBlocks, filtering, isProjectOpen, collapse.isNodeOpen, activePath, settings.keepActiveVisibleWhenCollapsed, groupCapsMap],
  );
  const visibleRowKeysRef = useRef(visibleRowKeys);
  visibleRowKeysRef.current = visibleRowKeys;

  const allTreeKeys = useMemo(() => {
    const keys = new Set<string>();
    const collect = (nodes: readonly TreeNode[]) => {
      for (const node of nodes) {
        keys.add(node.key);
        collect(node.children);
      }
    };
    for (const block of fullBlocks) collect(block.roots);
    return keys;
  }, [fullBlocks]);

  const allLiveSessionKeys = useMemo(() => {
    const keys = new Set<string>();
    const collect = (nodes: readonly TreeNode[]) => {
      for (const node of nodes) {
        keys.add(node.key);
        collect(node.children);
      }
    };
    for (const block of allBlocks) {
      collect(block.roots);
      if (block.idle) collect(block.idle);
    }
    return keys;
  }, [allBlocks]);
  const onlineHostsSet = useMemo(
    () => new Set(hosts.filter((h) => h.status === "online").map((h) => h.serverId)),
    [hosts],
  );
  const pruneNodes = order.pruneNodes;
  useEffect(() => {
    if (onlineHostsSet.size === 0) return;
    if (projects.length === 0 && workspaceOrder.length === 0 && agentOrder.length === 0) return;
    const stale = staleNodeOrderGroups(order.nodes, onlineHostsSet, allLiveSessionKeys);
    if (stale.length > 0) pruneNodes(stale);
  }, [order.nodes, onlineHostsSet, allLiveSessionKeys, projects.length, workspaceOrder.length, agentOrder.length, pruneNodes]);

  useEffect(() => {
    if (anchorRef.current !== null && !allTreeKeys.has(anchorRef.current)) {
      anchorRef.current = null;
    }
    setSelection((prev) => pruneSelection(prev, allTreeKeys));
  }, [allTreeKeys]);

  const setRowDescriptor = useCallback((key: string, descriptor: SelectedRowDescriptor | null) => {
    const map = rowDescriptorsRef.current;
    const prev = map.get(key) ?? null;
    if (descriptor) {
      map.set(key, descriptor);
    } else {
      map.delete(key);
    }
    const changed =
      (prev === null) !== (descriptor === null) ||
      (prev !== null &&
        descriptor !== null &&
        (prev.label !== descriptor.label ||
          prev.pinned !== descriptor.pinned ||
          prev.canArchive !== descriptor.canArchive ||
          prev.worktree !== descriptor.worktree ||
          prev.hasChanges !== descriptor.hasChanges ||
          prev.activeTurn !== descriptor.activeTurn ||
          prev.copyRefId !== descriptor.copyRefId ||
          prev.workspaceRef?.key !== descriptor.workspaceRef?.key ||
          prev.agentRef?.key !== descriptor.agentRef?.key));
    if (changed && selectionRef.current.selected.has(key)) {
      setDescriptorTick((n) => n + 1);
    }
  }, []);

  const clearSelection = useCallback(() => {
    anchorRef.current = null;
    setSelection(EMPTY_SELECTION);
  }, []);

  const removeSelectedKeys = useCallback((keys: readonly string[]) => {
    if (keys.length === 0) return;
    const drop = new Set(keys);
    if (anchorRef.current && drop.has(anchorRef.current)) anchorRef.current = null;
    setSelection((prev) => {
      const nextSelected = new Set<string>();
      for (const k of prev.selected) {
        if (!drop.has(k)) nextSelected.add(k);
      }
      return {
        selected: nextSelected,
        anchor: prev.anchor && !drop.has(prev.anchor) ? prev.anchor : null,
        mode: nextSelected.size > 0 ? prev.mode : false,
      };
    });
  }, []);

  const selectAllVisible = useCallback(() => {
    const keys = visibleRowKeysRef.current;
    anchorRef.current = keys[0] ?? null;
    setSelection({
      selected: new Set(keys),
      anchor: keys[0] ?? null,
      mode: selectionRef.current.mode,
    });
  }, []);

  const handleRowSelect = useCallback((key: string, modifiers: SelectionModifiers): boolean => {
    const prev: SelectionState = { ...selectionRef.current, anchor: anchorRef.current };
    const { next, shouldOpen } = applyRowSelectionClick(
      prev,
      key,
      visibleRowKeysRef.current,
      modifiers,
    );
    anchorRef.current = next.anchor;
    if (shouldCommitSelectionState(prev, next)) {
      selectionRef.current = next;
      setSelection(next);
    }
    return shouldOpen;
  }, []);

  const toggleSelectRow = useCallback((key: string, enterMode = false) => {
    setSelection((prev) => {
      const next = toggleRowSelection({ ...prev, anchor: anchorRef.current }, key, enterMode);
      anchorRef.current = next.anchor;
      selectionRef.current = next;
      return next;
    });
  }, []);

  const selectedMap = useMemo(
    () => new Map([...selection.selected].map((k) => [k, true] as const)),
    [selection.selected],
  );
  const sharedSelected = useRef<ReadonlyMap<string, boolean>>(new Map());
  sharedSelected.current = shareUnchanged(sharedSelected.current, selectedMap, (a, b) => a === b);
  const selectedStore = useKeyedStore(sharedSelected.current);
  const selectionActive = selection.selected.size > 0 || selection.mode;

  const selectedItems = useMemo(() => {
    void descriptorTick;
    if (selection.selected.size === 0) return [];
    const ordered: SelectedRowDescriptor[] = [];
    const seen = new Set<string>();
    for (const key of visibleRowKeys) {
      if (!selection.selected.has(key)) continue;
      const desc = rowDescriptorsRef.current.get(key);
      if (desc) {
        ordered.push(desc);
        seen.add(key);
      }
    }
    for (const key of selection.selected) {
      if (seen.has(key)) continue;
      const desc = rowDescriptorsRef.current.get(key);
      if (desc) ordered.push(desc);
    }
    return ordered;
  }, [selection.selected, visibleRowKeys, descriptorTick]);

  const batch = useBatchController({
    selectedItems,
    retitleAvailable,
    setTopPinned: collapse.setTopPinned,
    clearSelection,
    removeKeys: removeSelectedKeys,
  });

  const { unreadUnder, unreadInProject, markRead } = useMarkReadFromSet(fullBlocks, agentRefs, unreadAgents);

  // Archiving a whole group: select its rows, wait until each has drawn and registered what
  // archiving it takes, then open the batch dialog. Cancelling it drops the selection again.
  const [groupArchive, setGroupArchive] = useState<readonly string[] | null>(null);
  const groupArchiveOpen = useRef(false);
  const archiveRows = useCallback((keys: readonly string[]) => {
    if (keys.length === 0) return;
    const next: SelectionState = { selected: new Set(keys), anchor: keys[0] ?? null, mode: true };
    anchorRef.current = next.anchor;
    selectionRef.current = next;
    setSelection(next);
    setGroupArchive(keys);
  }, []);
  const { openArchive, closeArchive } = batch;
  const openArchiveRef = useRef(openArchive);
  openArchiveRef.current = openArchive;
  useEffect(() => {
    if (!groupArchive) return;
    const started = Date.now();
    let timer: ReturnType<typeof setTimeout>;
    const check = () => {
      // A row that never draws (its data gone meanwhile) must not hold the dialog back for long.
      const ready = groupArchive.every((key) => rowDescriptorsRef.current.has(key));
      if (!ready && Date.now() - started < 1000) {
        timer = setTimeout(check, 50);
        return;
      }
      setGroupArchive(null);
      groupArchiveOpen.current = true;
      openArchiveRef.current();
    };
    timer = setTimeout(check, 0);
    return () => clearTimeout(timer);
  }, [groupArchive]);
  const closeBatchArchive = useCallback(() => {
    closeArchive();
    if (groupArchiveOpen.current) {
      groupArchiveOpen.current = false;
      clearSelection();
    }
  }, [closeArchive, clearSelection]);

  const batchRef = useRef(batch);
  batchRef.current = batch;
  const openBatchContextMenu = useCallback(
    (x: number, y: number) => {
      const count = selectionRef.current.selected.size;
      if (count === 0) return;
      openContextMenu(te("batchMenuTitle", { n: count }), x, y, batchRef.current.buildBatchMenuItems());
    },
    [openContextMenu, te],
  );

  // Escape clears multiselect on web/Electron when no modal or context menu is open.
  useEffect(() => {
    if (!selectionActive || batch.archiveOpen || batch.broadcastOpen || contextMenu) return;
    const target = globalThis as unknown as {
      addEventListener?: (type: string, fn: (e: { key?: string }) => void) => void;
      removeEventListener?: (type: string, fn: (e: { key?: string }) => void) => void;
    };
    const onKey = (e: { key?: string }) => {
      if (e.key === "Escape") clearSelection();
    };
    target.addEventListener?.("keydown", onKey);
    return () => target.removeEventListener?.("keydown", onKey);
  }, [selectionActive, batch.archiveOpen, batch.broadcastOpen, contextMenu, clearSelection]);

  const startReorder = useCallback(() => {
    clearSelection();
    clearFilter();
    setReordering(true);
  }, [clearSelection, clearFilter]);
  const closeContextMenu = useCallback(() => setContextMenu(null), []);
  const viewRef = useRef(view);
  viewRef.current = view;
  const getView = useCallback(() => viewRef.current, []);
  const openProject = useCallback((ref: ProjectRef) => viewRef.current.navigation.openProject(ref), []);
  const hasOpenProviderSubagent =
    typeof (view.navigation as typeof view.navigation & { openProviderSubagent?: unknown }).openProviderSubagent === "function";

  const activeAgentKey = view.active.agent?.key ?? null;
  const activeWorkspaceKey = view.active.workspace?.key ?? null;
  const activeRowMap = useMemo(() => {
    const map = new Map<string, boolean>();
    if (activeAgentKey) {
      map.set(activeAgentKey, true);
    } else if (activeWorkspaceKey && !hasFocusedSubagentTab) {
      map.set(activeWorkspaceKey, true);
    }
    return map;
  }, [activeAgentKey, activeWorkspaceKey, hasFocusedSubagentTab]);
  const sharedActiveRow = useRef<ReadonlyMap<string, boolean>>(new Map());
  sharedActiveRow.current = shareUnchanged(sharedActiveRow.current, activeRowMap, (a, b) => a === b);
  const activeRowStoreRef = useRef<ReturnType<typeof createKeyedStore<boolean>> | null>(null);
  if (activeRowStoreRef.current === null) {
    activeRowStoreRef.current = createKeyedStore<boolean>(sharedActiveRow.current, (a, b) => a === b);
  }
  const activeRowStore = activeRowStoreRef.current;
  const workspaceAgentCountRef = useRef(workspaceAgentCount);
  workspaceAgentCountRef.current = workspaceAgentCount;
  const rowNavRef = useRef<ReturnType<typeof createRowNavigationController> | null>(null);
  if (rowNavRef.current === null) {
    rowNavRef.current = createRowNavigationController({
      getView,
      activeRowStore,
      getWorkspaceAgentCount: (workspaceKey) => workspaceAgentCountRef.current.get(workspaceKey) ?? 0,
      getHostActiveMap: () => sharedActiveRow.current,
    });
  }
  const rowNav = rowNavRef.current;
  const reconciledActiveRow = sharedActiveRow.current;
  useEffect(() => {
    rowNav.reconcileHostActive(reconciledActiveRow);
  }, [rowNav, reconciledActiveRow]);
  useEffect(() => () => rowNav.dispose(), [rowNav]);
  const openWorkspaceRow = useCallback(
    (workspace: WorkspaceRef, rootAgent?: AgentRef | null, options?: { readonly allowLightweight?: boolean }) =>
      rowNav.openWorkspaceRow(workspace, rootAgent, options),
    [rowNav],
  );
  const openAgentRow = useCallback((agent: AgentRef) => rowNav.openAgentRow(agent), [rowNav]);

  const activeWorkspaceProjectMap = useMemo(() => {
    const map = new Map<string, boolean>();
    if (activeWorkspaceKey) {
      const proj = workspaceProject.get(activeWorkspaceKey);
      if (proj) map.set(proj, true);
    }
    return map;
  }, [activeWorkspaceKey, workspaceProject]);
  const sharedActiveWorkspaceProject = useRef<ReadonlyMap<string, boolean>>(new Map());
  sharedActiveWorkspaceProject.current = shareUnchanged(sharedActiveWorkspaceProject.current, activeWorkspaceProjectMap, (a, b) => a === b);
  const activeWorkspaceProjectStore = useKeyedStore(sharedActiveWorkspaceProject.current);

  const { activeProjectRootMap, activeNodeChildMap } = useMemo(() => {
    const projRoot = new Map<string, string>();
    const nodeChild = new Map<string, string>();
    if (activePath.ancestorProjects.size === 0) return { activeProjectRootMap: projRoot, activeNodeChildMap: nodeChild };
    const onPath = (key: string) => key === activePath.activeNodeKey || activePath.ancestorNodes.has(key);
    for (const block of fullBlocks) {
      if (!activePath.ancestorProjects.has(block.projectKey)) continue;
      const root = block.roots.find((r) => onPath(r.key));
      if (!root) continue;
      projRoot.set(block.projectKey, root.key);
      let cur: TreeNode | undefined = root;
      while (cur && activePath.ancestorNodes.has(cur.key)) {
        const next: TreeNode | undefined = cur.children.find((c) => onPath(c.key));
        if (!next) break;
        nodeChild.set(cur.key, next.key);
        cur = next;
      }
    }
    return { activeProjectRootMap: projRoot, activeNodeChildMap: nodeChild };
  }, [fullBlocks, activePath]);
  const sharedActiveProjectRoot = useRef<ReadonlyMap<string, string>>(new Map());
  sharedActiveProjectRoot.current = shareUnchanged(sharedActiveProjectRoot.current, activeProjectRootMap, (a, b) => a === b);
  const activeProjectRootStore = useKeyedStore(sharedActiveProjectRoot.current);
  const sharedActiveNodeChild = useRef<ReadonlyMap<string, string>>(new Map());
  sharedActiveNodeChild.current = shareUnchanged(sharedActiveNodeChild.current, activeNodeChildMap, (a, b) => a === b);
  const activeNodeChildStore = useKeyedStore(sharedActiveNodeChild.current);

  const focusedSubagentEntryMap = useMemo(() => {
    const map = new Map<string, string>();
    if (focusedSubagentParentKey && focusedSubagentEntryKey) {
      map.set(focusedSubagentParentKey, focusedSubagentEntryKey);
    }
    return map;
  }, [focusedSubagentParentKey, focusedSubagentEntryKey]);
  const sharedFocusedSubagentEntry = useRef<ReadonlyMap<string, string>>(new Map());
  sharedFocusedSubagentEntry.current = shareUnchanged(sharedFocusedSubagentEntry.current, focusedSubagentEntryMap, (a, b) => a === b);
  const focusedSubagentEntryStore = useKeyedStore(sharedFocusedSubagentEntry.current);

  const dragItemsMap = useMemo(() => {
    const map = new Map<string, DragItemState>();
    if (drag) map.set(dragItemKey(drag), { dy: drag.dy, mark: null });
    if (dropMark) {
      const key = dragItemKey(dropMark);
      const prev = map.get(key);
      map.set(key, { dy: prev?.dy ?? null, mark: dropMark.edge });
    }
    return map;
  }, [drag, dropMark]);
  const sharedDragItems = useRef<ReadonlyMap<string, DragItemState>>(new Map());
  sharedDragItems.current = shareUnchanged(sharedDragItems.current, dragItemsMap, sameDragItemState);
  const dragItemsStore = useKeyedStore(sharedDragItems.current);

  const p = useStablePalette(view.theme.colors);
  const terminalInTree = useCallback((workspaceKey: string) => workspaceRefs.has(workspaceKey), [workspaceRefs]);

  // Derived per-key stores for collapse/pin state so toggling any single item notifies only that
  // item and never changes `ctx` identity.
  const projectOpenSource = useMemo(() => ({ state: collapse.state, rootOf, filtering }), [collapse.state, rootOf, filtering]);
  const projectOpenStore = useDerivedKeyedStore(projectOpenSource, (src, projectKey) =>
    src.filtering ? true : isProjectExplicitlyOpen(src.rootOf(projectKey), src.state),
  );
  const nodeOpenSource = useMemo(
    () => ({ state: collapse.state, defaultCollapseSubagents: settings.defaultCollapseSubagents, filtering }),
    [collapse.state, settings.defaultCollapseSubagents, filtering],
  );
  const nodeOpenStore = useDerivedKeyedStore(nodeOpenSource, (src, nodeKey) =>
    src.filtering ? true : isNodeExplicitlyOpen(nodeKey, true, src.state, src.defaultCollapseSubagents),
  );
  const groupOpenStore = useDerivedKeyedStore(collapse.state, (state, key) => isGroupOpenIn(key, state));
  const levelPinnedStore = useDerivedKeyedStore(levelPinOrder, (map, key) => map.has(key));
  const topPinnedStore = useDerivedKeyedStore(topPinSet, (set, key) => set.has(key));
  const pinnedNodeOpenStore = useMemo(
    () => mapKeyedStoreKey(groupOpenStore, (key) => `pin:${key}`),
    [groupOpenStore],
  );
  const filterDimmedSource = useMemo(
    () => ({ filtering, matchedNodeKeys: filteredTree.matchedNodeKeys }),
    [filtering, filteredTree.matchedNodeKeys],
  );
  const filterDimmedStore = useDerivedKeyedStore(
    filterDimmedSource,
    (src, key) => src.filtering && !src.matchedNodeKeys.has(key),
  );

  // Ref-backed stable event/lookup handlers so state churn never invalidates `ctx`.
  const ctxHandlersRef = useRef({
    hostLabel,
    projectsGroupOf,
    isChatProject,
    rootGroup,
    toggleProject,
    toggleNode: collapse.toggleNode,
    toggleGroup: collapse.toggleGroup,
    toggleLevelPin: collapse.toggleLevelPin,
    setTopPinned: collapse.setTopPinned,
    moveProject,
    dragMove,
    dragEnd,
  });
  ctxHandlersRef.current = {
    hostLabel,
    projectsGroupOf,
    isChatProject,
    rootGroup,
    toggleProject,
    toggleNode: collapse.toggleNode,
    toggleGroup: collapse.toggleGroup,
    toggleLevelPin: collapse.toggleLevelPin,
    setTopPinned: collapse.setTopPinned,
    moveProject,
    dragMove,
    dragEnd,
  };
  const stableHostLabel = useCallback((hostId: string) => ctxHandlersRef.current.hostLabel(hostId), []);
  const stableProjectsGroup = useCallback((projectKey: string) => ctxHandlersRef.current.projectsGroupOf(projectKey), []);
  const stableIsChatProject = useCallback((projectKey: string) => ctxHandlersRef.current.isChatProject(projectKey), []);
  const stableRootGroup = useCallback((projectKey: string) => ctxHandlersRef.current.rootGroup(projectKey), []);
  const stableToggleProject = useCallback((projectKey: string) => ctxHandlersRef.current.toggleProject(projectKey), []);
  const stableToggleNode = useCallback(
    (nodeKey: string, hasChildren: boolean) => ctxHandlersRef.current.toggleNode(nodeKey, hasChildren),
    [],
  );
  const stableToggleGroup = useCallback((key: string) => ctxHandlersRef.current.toggleGroup(key), []);
  const stableToggleLevelPin = useCallback((nodeKey: string) => ctxHandlersRef.current.toggleLevelPin(nodeKey), []);
  const stableSetTopPinned = useCallback(
    (agentKeys: readonly string[], pinned: boolean) => ctxHandlersRef.current.setTopPinned(agentKeys, pinned),
    [],
  );
  const stableMoveProject = useCallback((key: string, delta: -1 | 1) => ctxHandlersRef.current.moveProject(key, delta), []);
  const stableDragMove = useCallback(
    (target: DragTarget, dy: number, pageY: number) => ctxHandlersRef.current.dragMove(target, dy, pageY),
    [],
  );
  const stableDragEnd = useCallback(
    (target: DragTarget, dy: number | null) => ctxHandlersRef.current.dragEnd(target, dy),
    [],
  );

  // A jump to a row: the project opens, the row lights up for a moment and scrolls into view.
  const [flashKey, setFlashKey] = useState<string | null>(null);
  const flashMap = useMemo(
    () => (flashKey ? new Map([[flashKey, true] as const]) : new Map<string, boolean>()),
    [flashKey],
  );
  const sharedFlash = useRef<ReadonlyMap<string, boolean>>(new Map());
  sharedFlash.current = shareUnchanged(sharedFlash.current, flashMap, (a, b) => a === b);
  const flashingStore = useKeyedStore(sharedFlash.current);
  const flashTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => {
    if (flashTimer.current) clearTimeout(flashTimer.current);
  }, []);
  const revealDeps = useRef({ isProjectOpen, toggleProject, blocks, maxVisibleSessions: settings.maxVisibleSessions });
  revealDeps.current = { isProjectOpen, toggleProject, blocks, maxVisibleSessions: settings.maxVisibleSessions };
  const reveal = useCallback((projectKey: string, rowKey: string) => {
    const { isProjectOpen: isOpen, toggleProject: toggle, blocks: currentBlocks, maxVisibleSessions } = revealDeps.current;
    if (!isOpen(projectKey)) toggle(projectKey);
    const block = currentBlocks.find((b) => b.projectKey === projectKey);
    if (block) {
      const idx = block.roots.findIndex((r) => r.key === rowKey);
      if (idx >= 0) {
        const groupKey = `proj:${projectKey}`;
        setBatchLimits((prev) => {
          const current = prev.get(groupKey) ?? maxVisibleSessions;
          if (maxVisibleSessions <= 0 || idx < current) return prev;
          const next = new Map(prev);
          next.set(groupKey, idx + 1);
          return next;
        });
      }
    }
    setFlashKey(rowKey);
    if (flashTimer.current) clearTimeout(flashTimer.current);
    flashTimer.current = setTimeout(() => setFlashKey(null), FLASH_MS);
  }, []);
  const scrollToRow = useCallback((key: string) => {
    let head: View | null = null;
    for (const byKey of registry.current.values()) {
      head = byKey.get(key)?.head ?? null;
      if (head) break;
    }
    const frame = frameRef.current;
    if (!head || !frame) return;
    head.measureInWindow((_x, y, _w, h) => {
      frame.measureInWindow((_fx, top, _fw, height) => {
        if (height <= 0 || (y >= top && y + h <= top + height)) return;
        const next = Math.max(0, scroll.current.y + (y - top) - height / 3);
        scroll.current.y = next;
        scrollRef.current?.scrollTo({ y: next, animated: true });
      });
    });
  }, []);

  const ctx: Ctx = useMemo(
    () => ({
      getView,
      openWorkspaceRow,
      openAgentRow,
      hasOpenProviderSubagent,
      ownHost,
      workspaceLayout,
      openPanel,
      activeRow: activeRowStore,
      activeWorkspaceProject: activeWorkspaceProjectStore,
      activeProjectRoot: activeProjectRootStore,
      activeNodeChild: activeNodeChildStore,
      activeSubagent: activeSubagentStore,
      focusedSubagentEntry: focusedSubagentEntryStore,
      dragItems: dragItemsStore,
      hostLabel: stableHostLabel,
      lanes: lanesStore,
      branchesBelow: branchesBelowStore,
      projectsGroup: stableProjectsGroup,
      p,
      g,
      settings,
      compact: view.layout.compact,
      workspaceRefs,
      projectRefs,
      agentRefs,
      agentWorkspace,
      workspaceProject,
      workspaceTerminals: terminalsStore,
      descendantSummary: summaryStore,
      projectPendingPermissions: pendingStore,
      projectUrgent: urgentStore,
      backgroundWorkAgents: backgroundWorkAgentsStore,
      pendingPermissions: pendingPermissionsStore,
      worktrees: worktreesStore,
      retitleAvailable,
      subagents,
      projectOpen: projectOpenStore,
      nodeOpen: nodeOpenStore,
      toggleProject: stableToggleProject,
      toggleNode: stableToggleNode,
      groupOpen: groupOpenStore,
      toggleGroup: stableToggleGroup,
      levelPinned: levelPinnedStore,
      toggleLevelPin: stableToggleLevelPin,
      topPinned: topPinnedStore,
      setTopPinned: stableSetTopPinned,
      isChatProject: stableIsChatProject,
      projectPartitions: projectPartitionsStore,
      groupCaps: groupCapsStore,
      expandGroupBatch,
      expandGroupAll,
      collapseGroupBatch,
      flashing: flashingStore,
      reveal,
      scrollToRow,
      openContextMenu,
      canDragProjects,
      canDragSessions,
      filtering,
      filterDimmed: filterDimmedStore,
      reordering,
      startReorder,
      moveProject: stableMoveProject,
      projectIndex: projectIndexStore,
      dragMove: stableDragMove,
      dragEnd: stableDragEnd,
      register,
      pressed,
      guard,
      rootGroup: stableRootGroup,
      selectionActive,
      pinnedScope: false,
      selectedRows: selectedStore,
      handleRowSelect,
      toggleSelectRow,
      setRowDescriptor,
      openBatchContextMenu,
      archiveRows,
      unreadUnder,
      unreadInProject,
      markRead,
    }),
    [
      getView,
      openWorkspaceRow,
      openAgentRow,
      hasOpenProviderSubagent,
      ownHost,
      workspaceLayout,
      openPanel,
      activeRowStore,
      activeWorkspaceProjectStore,
      activeProjectRootStore,
      activeNodeChildStore,
      activeSubagentStore,
      focusedSubagentEntryStore,
      dragItemsStore,
      stableHostLabel,
      lanesStore,
      branchesBelowStore,
      stableProjectsGroup,
      p,
      g,
      settings,
      view.layout.compact,
      workspaceRefs,
      projectRefs,
      agentRefs,
      agentWorkspace,
      workspaceProject,
      terminalsStore,
      summaryStore,
      pendingStore,
      urgentStore,
      backgroundWorkAgentsStore,
      pendingPermissionsStore,
      worktreesStore,
      retitleAvailable,
      subagents,
      projectOpenStore,
      nodeOpenStore,
      stableToggleProject,
      stableToggleNode,
      groupOpenStore,
      stableToggleGroup,
      levelPinnedStore,
      stableToggleLevelPin,
      topPinnedStore,
      stableSetTopPinned,
      stableIsChatProject,
      projectPartitionsStore,
      groupCapsStore,
      expandGroupBatch,
      expandGroupAll,
      collapseGroupBatch,
      flashingStore,
      reveal,
      scrollToRow,
      openContextMenu,
      canDragProjects,
      canDragSessions,
      filtering,
      filterDimmedStore,
      reordering,
      startReorder,
      stableMoveProject,
      projectIndexStore,
      stableDragMove,
      stableDragEnd,
      register,
      pressed,
      guard,
      stableRootGroup,
      selectionActive,
      selectedStore,
      handleRowSelect,
      toggleSelectRow,
      setRowDescriptor,
      openBatchContextMenu,
      archiveRows,
      unreadUnder,
      unreadInProject,
      markRead,
    ],
  );


  // Pinned rows are the tree's own rows, drawn again in the pinned section. They fold on their
  // own (a saved group per row), are not dragged or measured, and leave the project's copy to
  // carry the row's selection details and jump highlight.
  const pinnedCtx: Ctx = useMemo(() => {
    const step = ctx.g.indentStep;
    return {
      ...ctx,
      pinnedScope: true,
      g: { ...ctx.g, slotX: (depth: number) => ctx.g.slotX(depth) - step, connectorX: (column: number) => ctx.g.connectorX(column) - step },
      lanes: EMPTY_KEYED_STORE,
      dragItems: EMPTY_KEYED_STORE,
      nodeOpen: pinnedNodeOpenStore,
      toggleNode: (key: string) => ctx.toggleGroup(`pin:${key}`),
      canDragSessions: false,
      register: () => {},
      pressed: () => {},
      setRowDescriptor: () => {},
      flashing: EMPTY_KEYED_STORE,
      filterDimmed: EMPTY_KEYED_STORE,
    };
  }, [ctx, pinnedNodeOpenStore]);
  const nodeByKey = useMemo(() => {
    const map = new Map<string, TreeNode>();
    const walk = (nodes: readonly TreeNode[]) => {
      for (const node of nodes) {
        map.set(node.key, node);
        walk(node.children);
      }
    };
    for (const block of fullBlocks) walk(block.roots);
    return map;
  }, [fullBlocks]);
  const renderPinnedTreeRow = useCallback(
    (nodeKey: string) => {
      const node = nodeByKey.get(nodeKey);
      return node ? <PinnedTreeRow key={`pin:${nodeKey}`} node={node} ctx={pinnedCtx} /> : null;
    },
    [nodeByKey, pinnedCtx],
  );

  const headerHosts = useMemo(
    () => hosts.map((h) => ({ id: h.serverId, label: h.label || h.serverId })),
    [hosts],
  );

  const showHeader = !reordering && (settings.showSearchBar || searchRevealed || filtering);
  useEffect(() => {
    if (!showHeader || !pendingSearchFocusRef.current) return;
    pendingSearchFocusRef.current = false;
    headerFocusRef.current?.();
  }, [showHeader]);

  const sidebarViewRef = useRef(sidebarView);
  sidebarViewRef.current = sidebarView;
  const openSettingsRef = useRef(openSettings);
  openSettingsRef.current = openSettings;
  const handleOpenSettings = useCallback(() => {
    const open = openSettingsRef.current;
    if (!open) return;
    if (viewRef.current.layout.compact) viewRef.current.dismiss();
    open("tree-sidebar-settings");
  }, []);
  const handleFocusSearch = useCallback(() => {
    if (sidebarViewRef.current && !sidebarViewRef.current.isActive("tree-sidebar")) return;
    setReordering(false);
    scrollRef.current?.scrollTo({ y: 0, animated: false });
    if (headerFocusRef.current) {
      headerFocusRef.current();
    } else {
      pendingSearchFocusRef.current = true;
      setSearchRevealed(true);
    }
  }, []);
  useOptionalActionHandler("focus-search", handleFocusSearch);

  const compact = view.layout.compact;
  return (
    <View style={{ flex: 1 }}>
    <TerminalIndexWatcher inTree={terminalInTree} store={terminalsStore} />
    <WorktreeBridge
      cwds={ownHostCwds}
      ownHost={ownHost}
      watchCwds={watchCwds}
      turnCompleteCount={turnWatch.count}
      store={worktreesStore}
      onChange={setWorktrees}
    />
    <RetitleBridge ownHost={ownHost} store={retitleStore} />
    <View ref={frameRef} style={{ flex: 1 }} {...(compact ? undefined : listResponder)}>
    <ScrollView
      ref={scrollRef}
      style={{ flex: 1 }}
      stickyHeaderIndices={
        Platform.OS !== "web" && showHeader && (filtering || settings.searchBarSurface === "glass")
          ? [0]
          : undefined
      }
      // No text selection: a drag that starts on selected text becomes the browser's own drag of
      // that text, and the pointer events this list needs stop coming.
      // userSelect is a web style React Native's types leave out of ViewStyle.
      contentContainerStyle={{ paddingHorizontal: 8, paddingTop: reordering || !showHeader ? 4 : 0, paddingBottom: 12, userSelect: "none" } as ViewStyle}
      scrollEventThrottle={compact ? undefined : 16}
      onScroll={
        compact
          ? undefined
          : (e) => {
              scroll.current.y = e.nativeEvent.contentOffset.y;
            }
      }
      onMomentumScrollEnd={
        compact
          ? (e) => {
              scroll.current.y = e.nativeEvent.contentOffset.y;
            }
          : undefined
      }
      onScrollEndDrag={
        compact
          ? (e) => {
              scroll.current.y = e.nativeEvent.contentOffset.y;
            }
          : undefined
      }
      onLayout={(e) => {
        scroll.current.height = e.nativeEvent.layout.height;
      }}
      onContentSizeChange={(_w, h) => {
        scroll.current.content = h;
      }}
    >
      {showHeader ? (
        <SidebarHeader
          filter={filter}
          onChangeFilter={handleChangeFilter}
          onCommitQuery={handleCommitQuery}
          onClearFilter={clearFilter}
          clearToken={filterResetToken}
          matchedCount={filteredTree.matchedCount}
          projectSortMode={settings.projectSortMode}
          sortMode={settings.sortMode}
          onChangeProjectSort={handleChangeProjectSort}
          onChangeSortMode={handleChangeSortMode}
          onStartReorder={startReorder}
          hasProjects={blocks.length > 0}
          allProjectsCollapsed={allProjectsCollapsed}
          onToggleAllProjects={handleToggleAllProjects}
          onOpenSettings={openSettings ? handleOpenSettings : undefined}
          availableProviders={searchIndex.availableProviders}
          hosts={headerHosts}
          compact={compact}
          p={p}
          g={g}
          shape={settings.searchBarShape}
          surface={settings.searchBarSurface}
          focusRef={headerFocusRef}
          onSearchFocusChange={handleSearchFocusChange}
          onSearchBlur={handleSearchBlur}
          onPopoverChange={handleHeaderPopoverChange}
        />
      ) : null}
      {reordering ? (
        <ReorderBar
          p={p}
          canReset={order.saved.length > 0}
          onReset={() => order.save([])}
          onDone={() => setReordering(false)}
        />
      ) : null}
      {!reordering && !filtering ? (
        <PinnedSection
          getView={getView}
          openWorkspaceRow={openWorkspaceRow}
          openAgentRow={openAgentRow}
          compact={compact}
          activeRow={activeRowStore}
          pendingPermissions={pendingPermissionsStore}
          retitleAvailable={retitleAvailable}
          p={p}
          g={g}
          settings={settings}
          resolveRootAgent={resolveRootAgent}
          onOpenContextMenu={openContextMenu}
          renderTreeRow={renderPinnedTreeRow}
          topPins={collapse.state.topPins}
          setTopPinned={stableSetTopPinned}
        />
      ) : null}
      {filtering && displayBlocks.length === 0 ? (
        <SidebarFilterEmptyState onClear={clearFilter} p={p} />
      ) : (
        displayBlocks.map((project, i) => {
          const host = hostOf(project.projectKey);
          const first = host !== null && (i === 0 || hostOf(displayBlocks[i - 1].projectKey) !== host);
          return (
            <Fragment key={project.projectKey}>
              {first ? <HostHeader hostId={host} first={i === 0} ctx={ctx} /> : null}
              <ProjectBlock project={project} ctx={ctx} />
            </Fragment>
          );
        })
      )}
      {reordering || filtering || !settings.showGeneral || hasChatProject ? null : (
        <GeneralPlaceholder chatDir={chatDir} openProject={openProject} p={p} g={g} />
      )}
      {reordering || filtering || order.hidden.length === 0 ? null : <HiddenProjects hidden={order.hidden} p={p} />}
    </ScrollView>
    </View>
    {selectionActive && !reordering ? (
      <BatchActionBar
        count={selection.selected.size}
        totalVisible={visibleRowKeys.length}
        controller={batch}
        onSelectAllVisible={selectAllVisible}
        onClear={clearSelection}
        p={p}
      />
    ) : null}
    {batch.archiveOpen ? (
      <BatchArchiveModal
        open={batch.archiveOpen}
        items={selectedItems}
        onClose={closeBatchArchive}
        onArchivedKeys={removeSelectedKeys}
        p={p}
      />
    ) : null}
    {batch.broadcastOpen ? (
      <BatchBroadcastModal
        open={batch.broadcastOpen}
        items={selectedItems}
        onClose={batch.closeBroadcast}
        p={p}
      />
    ) : null}
    <ContextMenuHost
      menu={contextMenu}
      compact={view.layout.compact}
      onClose={closeContextMenu}
      p={p}
    />
    </View>
  );
}
