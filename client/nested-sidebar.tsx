import { Fragment, startTransition, useCallback, useDeferredValue, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Platform, ScrollView, View, type ViewStyle } from "react-native";
import { useSidebarDrag } from "./sidebar/use-sidebar-drag";
import {
  useActionHandler,
  useAgents,
  useHosts,
  useTranslation,
  useWorkspaces,
  type AgentRef,
  type PluginSidebarViewProps,
} from "@getpaseo/plugin/client";
import type { PluginAgentSnapshot, PluginWorkspaceSnapshot } from "@getpaseo/plugin";
import { checkoutKey, worktreeKey } from "../shared/project-rpc";
import {
  branchesBelow,
  checkoutLanes,
  hoistLevelPins,
  type Lane,
  type ProjectTree,
  type TreeNode,
} from "../shared/tree";
import { computeGeometry, type SidebarSortMode } from "../shared/sidebar-settings";
import {
  EMPTY_SIDEBAR_FILTER,
  computeActivePath,
  filterProjectBlocks,
  isSidebarFilterActive,
  latestActivityDay,
  parseTimestampMs,
  sortProjectBlocksByMode,
  sortTreeNodesByMode,
  type SidebarFilter,
} from "../shared/sidebar-logic";
import {
  comparePinnedDesc,
  sameBranchList,
  sameGitWorktree,
  sameLane,
  sameTerminalBucket,
  shareUnchanged,
} from "../shared/sidebar-perf";
import { useStablePalette, worktreeBadge } from "./look";
import { useMarkReadFromSet } from "./mark-read";
import { GeneralPlaceholder, useChatDir } from "./chat";
import { chatText } from "./chat-strings";
import { RetitleBridge, createRetitleAvailabilityStore } from "./retitle";
import { HiddenProjects } from "./hide-project";
import { ReorderBar, useProjectOrder } from "./project-order";
import {
  applyOrder,
  nodesFor,
  orderTree,
  projectOrderKey,
  rootsGroup,
  sectionByHost,
  staleNodeOrderGroups,
  upgradeOrder,
} from "../shared/project-order";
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
  useOptionalOpenSettings,
  useOptionalSidebarView,
  useOptionalWorkspaceLayout,
  type WorkspaceLayoutGetter,
} from "./workspace-layout";
import { ContextMenuHost, type ContextMenuItem, type ContextMenuState } from "./sidebar/context-menu";
import {
  BatchActionBar,
  BatchArchiveModal,
  BatchBroadcastModal,
} from "./sidebar/batch-actions";
import { usePinDialog, PinDialog } from "./sidebar/pin-dialog";
import { buildPinLayout } from "../shared/pin-layout";
import { usePinActivity } from "./sidebar/pin-group";
import { PinnedSection } from "./sidebar/pinned-section";
import { SidebarFilterEmptyState, SidebarHeader } from "./sidebar/sidebar-header";
import { useSidebarIndex, useSidebarSearchIndex } from "./sidebar/use-sidebar-index";
import { useSidebarCollapse, useSidebarSettingsValues } from "./sidebar/use-sidebar-prefs";
import {
  isGroupOpen as isGroupOpenIn,
  isNodeExplicitlyOpen,
  isProjectExplicitlyOpen,
} from "../shared/sidebar-state";
import { useOwnHost } from "./own-host";
import { useSidebarNavigation } from "./sidebar/use-sidebar-navigation";
import { useSidebarSelection } from "./sidebar/use-sidebar-selection";
import { TerminalIndexWatcher, type WorkspaceTerminals } from "./terminal-index";
import { WorktreeBridge, type GitWorktree } from "./worktrees";
import {
  displayedOrder,
  hiddenKeySet,
  isHiddenProject,
  unsavedLast,
  visibleProjectBlocks,
} from "./sidebar-visibility";
import {
  FLASH_MS,
  NEVER,
  DAY_MS,
  EMPTY_KEYS,
  EMPTY_LAST_TRAIL,
  type DragTarget,
  type BranchBelow,
  type Ctx,
} from "./tree/context";
import { useSubtreeFocus, useFocusNavigation, FocusBar } from "./sidebar/subtree-focus";
import { focusSubtree } from "../shared/subtree-focus";
import { useClosedArchive, ClosedArchive } from "./sidebar/closed-archive";
import { SidebarVisible } from "./sidebar/view-visibility";
import { useSessionVisibility } from "./sidebar/use-session-visibility";
import { useTreeData, visibleAgent, visibleWorkspace } from "./sidebar/use-tree-data";
import { useSessionStatus } from "./sidebar/use-session-status";
import { Node } from "./tree/node";
import { HostHeader, ProjectBlock } from "./tree/project";

const runTransition = (fn: () => void) => {
  if (typeof startTransition === "function") startTransition(fn);
  else fn();
};

export function NestedSidebar(
  view: PluginSidebarViewProps & { workspaceLayout?: WorkspaceLayoutGetter; visible?: boolean },
) {
  const visible = view.visible !== false;
  const workspaceLayout = useOptionalWorkspaceLayout(view.workspaceLayout);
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
  const ownHost = useOwnHost(visible);
  const inTree = visibleWorkspace;
  const worktreesStore = useRef(createKeyedStore<GitWorktree>(new Map(), sameGitWorktree)).current;
  const [worktrees, setWorktrees] = useState<ReadonlyMap<string, GitWorktree>>(() => new Map());
  const {
    projects, byRoot, agentRefs, workspaceRefs, workspaceAgentCount, agentWorkspace, workspaceProject,
    tree, agentCwds, workspaceDirs, projectAlias, ownHostCwds, ownEntityCwds, rowAgentByWorkspace,
  } = useTreeData(ownHost, worktrees);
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

  const hosts = useHosts();
  const onlineHostsSet = useMemo(
    () => new Set(hosts.filter((h) => h.status === "online").map((h) => h.serverId)),
    [hosts],
  );
  const {
    agentStatus, descendantSummary, unreadAgents, summaryStore, pendingStore, urgentStore, agentBuckets,
    backgroundWorkAgentsStore, backgroundWorkMap, agentClosed, agentDetails,
  } = useSessionStatus(tree, projectAlias, onlineHostsSet);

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

  const savedCollapse = useSidebarCollapse(settings.defaultCollapseSubagents);
  const focus = useSubtreeFocus(savedCollapse, settings.defaultCollapseSubagents);
  const focusedKey = focus.current?.key;
  const focused = focusedKey !== undefined;
  const collapse = focus.collapse;
  const [contextMenu, setContextMenu] = useState<ContextMenuState | null>(null);
  const canDragProjects = settings.projectSortMode === "manual" && !filtering && !focused;
  const canDragSessions = settings.sortMode === "manual" && !filtering && !focused;

  // With one host every project is on it, so it goes unsaid. With more, host section headers
  // are shown only when enabled; menus and remove dialogs still name the host to disambiguate.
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
    agentStatus,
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
  const forest = useMemo(() => {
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

  const fullBlocks = useMemo(
    () => focusedKey ? focusSubtree(forest, focusedKey) : forest,
    [forest, focusedKey],
  );
  const focusNode = focused ? fullBlocks[0]?.roots[0] : undefined;
  const focusAgentKey = focusNode?.kind === "agent" ? focusNode.key : focusNode?.agentKey;

  // A project's top row pinned to the pinned section is drawn only there (with its nested rows);
  // nested rows stay under their parent, where the lineage is. `fullBlocks` keeps every row for the
  // pinned section, branch summaries, selection and the active path.
  const isPinnedWorkspace = useCallback((w: PluginWorkspaceSnapshot) => inTree(w) && w.pinnedAt !== null, [inTree]);
  const pinnedWorkspaces = useWorkspaces({ where: isPinnedWorkspace, orderBy: comparePinnedDesc });
  const blocks = useMemo(() => {
    if (focused || !settings.showPinnedSection || !settings.pinnedLeaveProject) return fullBlocks;
    const agents = topPinSet;
    if (agents.size === 0 && pinnedWorkspaces.length === 0) return fullBlocks;
    const workspaces = new Set(pinnedWorkspaces.map((r) => r.key));
    const moved = (node: TreeNode) =>
      node.kind === "workspace" ? workspaces.has(node.key) || (node.agentKey !== null && agents.has(node.agentKey)) : agents.has(node.key);
    return fullBlocks.map((b) => {
      const roots = b.roots.filter((node) => !moved(node));
      return roots.length === b.roots.length ? b : { ...b, roots, movedOut: b.roots.length - roots.length };
    });
  }, [fullBlocks, topPinSet, pinnedWorkspaces, settings.showPinnedSection, settings.pinnedLeaveProject, focused]);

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
  const sessionKeys = useCallback((group: string) => {
    const siblings = nodeByKey.get(group)?.children
      ?? fullBlocks.find((block) => rootGroup(block.projectKey) === group)?.roots;
    return siblings?.map((node) => node.key) ?? [];
  }, [nodeByKey, fullBlocks, rootGroup]);

  const [reordering, setReordering] = useState(false);
  useEffect(() => {
    if (!canDragProjects && reordering) setReordering(false);
  }, [canDragProjects, reordering]);
  const {
    scroll, scrollRef, frameRef, scrollToRow, listResponder,
    moveProject, projectsGroupOf, projectIndexStore,
    register, pressed, guard, dragMove, dragEnd, dragItemsStore,
  } = useSidebarDrag({
    compact: view.layout.compact, canDragProjects, canDragSessions,
    blocks, hostOf, rootOf, baseOrder, hiddenRoots, order, sessionKeys,
    pinGroups: collapse.state.pinGroups,
    editPinGroups: !focused && !filtering && !reordering && settings.showPinnedSection ? collapse.editPinGroups : undefined,
  });

  const isProjectOpen = useCallback(
    (projectKey: string) => focused || collapse.isProjectOpen(rootOf(projectKey)),
    [focused, collapse, rootOf],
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

  const [batchLimits, setBatchLimits] = useState<ReadonlyMap<string, number>>(() => new Map());
  const previousCap = useRef({ max: settings.maxVisibleSessions, filtering, focusedKey });
  useEffect(() => {
    if (previousCap.current.focusedKey === focusedKey &&
        (previousCap.current.max !== settings.maxVisibleSessions || previousCap.current.filtering !== filtering)) {
      setBatchLimits(new Map());
    }
    previousCap.current = { max: settings.maxVisibleSessions, filtering, focusedKey };
  }, [settings.maxVisibleSessions, filtering, focusedKey]);

  const { projectPartitionsStore, groupCapsStore, closedStore, visibleRowKeys,
    expandGroupBatch, expandGroupAll, collapseGroupBatch } = useSessionVisibility({
    displayBlocks, fullBlocks, filtering, focused, settings, batchLimits, setBatchLimits,
    activePath, agentStatus, descendantSummary, isOlderRoot, isLevelPinned, isChatProject,
    isTopPinned, pinnedWorkspaces, backgroundWorkMap, reordering, isProjectOpen, collapse,
  });
  const { request: closedRequest, archiveClosedRows, cancel: cancelClosedArchive } = useClosedArchive(closedStore);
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
  const pruneNodes = order.pruneNodes;
  useEffect(() => {
    if (onlineHostsSet.size === 0) return;
    if (projects.length === 0 && workspaceRefs.size === 0 && agentRefs.size === 0) return;
    const stale = staleNodeOrderGroups(order.nodes, onlineHostsSet, allLiveSessionKeys);
    if (stale.length > 0) pruneNodes(stale);
  }, [order.nodes, onlineHostsSet, allLiveSessionKeys, projects.length, workspaceRefs.size, agentRefs.size, pruneNodes]);

  const { unreadUnder, unreadInProject, markRead, markUnread } = useMarkReadFromSet(fullBlocks, agentRefs, unreadAgents);

  const {
    selection, selectionActive, selectedStore, selectedItems, setRowDescriptor, clearSelection, removeSelectedKeys,
    selectAllVisible, handleRowSelect, toggleSelectRow, batch, archiveRows, closeBatchArchive, openBatchContextMenu,
  } = useSidebarSelection({
    visibleRowKeys, fullBlocks, retitleAvailable, setTopPinned: collapse.setTopPinned, openContextMenu, contextMenu,
  });

  const startReorder = useCallback(() => {
    clearSelection();
    clearFilter();
    setReordering(true);
  }, [clearSelection, clearFilter]);
  const { enter: focusSession, back: leaveFocus } = useFocusNavigation(focus, fullBlocks, {
    scroll, scrollRef, filter, limits: batchLimits,
    restore(nextFilter, limits) {
      clearSelection();
      setFilter(nextFilter);
      setBatchLimits(limits);
      setFilterPopoverOpen(false);
      setSearchFocused(false);
    },
  });
  const closeContextMenu = useCallback(() => setContextMenu(null), []);
  const {
    getView, openProject, hasOpenProviderSubagent, openWorkspaceRow, openAgentRow, activeRowStore,
    activeWorkspaceProjectStore, activeProjectRootStore, activeNodeChildStore, focusedSubagentEntryStore,
  } = useSidebarNavigation({
    view, hasFocusedSubagentTab, workspaceAgentCount, workspaceProject, activePath, fullBlocks,
    focusedSubagentParentKey, focusedSubagentEntryKey,
  });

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
  const fullNodes = useKeyedStore(nodeByKey);
  const { dialog, showDialog, choosePinGroup, forgetWorkspacePin } = usePinDialog(collapse.editPinGroups);
  const { pinGroups, topPins } = collapse.state;
  const pinLayout = useMemo(() =>
    buildPinLayout(pinGroups ?? [], topPins, pinnedWorkspaces, agentWorkspace, rowAgentByWorkspace, nodeByKey),
    [pinGroups, topPins, pinnedWorkspaces, agentWorkspace, rowAgentByWorkspace, nodeByKey],
  );
  const pinActivityStore = usePinActivity(pinLayout.sections, agentStatus, descendantSummary, activePath);
  const ctx: Ctx = useMemo(
    () => ({
      getView,
      openWorkspaceRow,
      openAgentRow,
      hasOpenProviderSubagent,
      ownHost,
      workspaceLayout,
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
      agentBuckets,
      fullNodes,
      agentClosed,
      agentDetails,
      choosePinGroup,
      forgetWorkspacePin,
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
      closedPartitions: closedStore,
      archiveClosedRows,
      focusSession,
      focusedKey,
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
      markUnread,
    }),
    [
      getView,
      openWorkspaceRow,
      openAgentRow,
      hasOpenProviderSubagent,
      ownHost,
      workspaceLayout,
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
      agentBuckets,
      fullNodes,
      agentClosed,
      agentDetails,
      choosePinGroup,
      forgetWorkspacePin,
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
      closedStore,
      archiveClosedRows,
      focusSession,
      focusedKey,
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
      markUnread,
    ],
  );


  // Pinned rows are the tree's own rows, drawn again in the pinned section. They fold on their
  // own (a saved group per row). Only custom groups and their members can be reordered here.
  // The project rows carry the row's selection details and jump highlight. Keeping `ctx.g` aligns their leading
  // elbow pin (`x = x0`) and provider mark directly with depth-0 rows in projects below.
  const pinnedCtx: Ctx = useMemo(
    () => ({
      ...ctx,
      pinnedScope: true,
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
    }),
    [ctx, pinnedNodeOpenStore],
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
    if (getView().layout.compact) getView().dismiss();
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
  useActionHandler("focus-search", handleFocusSearch);

  const compact = view.layout.compact;
  return (
    <SidebarVisible.Provider value={visible}>
    <View style={{ flex: 1 }}>
    {visible && <TerminalIndexWatcher inTree={terminalInTree} store={terminalsStore} />}
    <WorktreeBridge
      enabled={visible}
      cwds={ownHostCwds}
      ownHost={ownHost}
      watchCwds={watchCwds}
      turnCompleteCount={turnWatch.count}
      store={worktreesStore}
      onChange={setWorktrees}
    />
    <RetitleBridge enabled={visible} ownHost={ownHost} store={retitleStore} />
    {focus.current ? (
      <FocusBar stack={focus.stack} back={leaveFocus} p={p}
        parent={focusAgentKey ? agentRefs.get(focusAgentKey) : undefined}
        onCreated={(ref) => {
          if (filtering) clearFilter();
          if (focusedKey) collapse.setNodeOpen(focusedKey, true);
          openAgentRow(ref);
        }}
      />
    ) : null}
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
          key={focusedKey ?? "all"}
          focused={focused}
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
      {!reordering && !filtering && !focused ? (
        <PinnedSection
          ctx={ctx} pinnedCtx={pinnedCtx} layout={pinLayout} activity={pinActivityStore}
          showDialog={showDialog} edit={collapse.editPinGroups}
        />
      ) : null}
      {filtering && displayBlocks.length === 0 ? (
        <SidebarFilterEmptyState onClear={clearFilter} p={p} />
      ) : (
        focused ? displayBlocks.flatMap((project) => project.roots.map((node) => (
          <Node key={node.key} node={node} group="focus" depth={0} place={null}
            trailContinues={EMPTY_LAST_TRAIL.continues} trailLast ctx={ctx} />
        ))) : displayBlocks.map((project, i) => {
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
      {focused || reordering || filtering || !settings.showGeneral || hasChatProject ? null : (
        <GeneralPlaceholder chatDir={chatDir} openProject={openProject} p={p} g={g} />
      )}
      {focused || reordering || filtering || order.hidden.length === 0 ? null : <HiddenProjects hidden={order.hidden} p={p} />}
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
    {dialog ? (
      <PinDialog dialog={dialog} sections={pinLayout.sections} edit={collapse.editPinGroups}
        close={() => showDialog(null)} p={p} />
    ) : null}
    {closedRequest ? (
      <ClosedArchive request={closedRequest} onClose={cancelClosedArchive} agentRefs={agentRefs} p={p} />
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
    </SidebarVisible.Provider>
  );
}
