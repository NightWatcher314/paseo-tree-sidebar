import { Fragment, startTransition, useCallback, useDeferredValue, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Platform, ScrollView, View, type ViewStyle } from "react-native";
import type { ViewPage } from "./sidebar/header-panel";
import type { OrderEditorData } from "./sidebar/order-editor";
import { useFilterDock } from "./sidebar/use-filter-dock";
import { activityPreview } from "./sidebar/view-preview";
import { useRowActions, useRowContext } from "./sidebar/use-row-context";
import { useSidebarDrag } from "./sidebar/use-sidebar-drag";
import { createSidebarChannels, hostBandGroup, projectBandGroup } from "./sidebar/drag-channels";
import { computeBandIndex, orderBandList, sortNeeds, type Band } from "../shared/ordered-list";
import {
  useActionHandler,
  useAgents,
  useHosts,
  useTranslation,
  useWorkspaces,
  type PluginSidebarViewProps,
} from "@getpaseo/plugin/client";
import type { PluginAgentSnapshot, PluginWorkspaceSnapshot } from "@getpaseo/plugin";
import { checkoutKey, worktreeKey } from "../shared/project-rpc";
import {
  branchesBelow,
  checkoutLanes,
  hoistLevelPins,
  indexNodes,
  sessionRowKeys,
  noProjectHostId,
  type Lane,
  type ProjectTree,
  type TreeNode,
} from "../shared/tree";
import { computeGeometry, pinnedGeometry, effectiveOlderScope } from "../shared/sidebar-settings";
import {
  EMPTY_SIDEBAR_FILTER,
  computeActivePath,
  countFilterWorkspaces,
  filterProjectBlocks,
  isSidebarFilterActive,
  latestActivityDay,
  partitionWorkspaceRoots,
  sameStringSet,
  parseTimestampMs,
  sortProjectBlocksByMode,
  hoistPinnedProjects,
  sortTreeNodesByMode,
  type SidebarFilter,
} from "../shared/sidebar-logic";
import {
  comparePinnedDesc,
  computeProjectIndex,
  createProjectOrderCache,
  reuseProjectList,
  sameBranchList,
  sameGitWorktree,
  sameLane,
  sameProjectIndex,
  sameTerminalBucket,
  shareUnchanged,
} from "../shared/sidebar-perf";
import { projectActivity, workspaceBuckets, sameActivity } from "../shared/workspace-activity";
import { computeDescendantSummaries, computeLinkedActivity, sameDescendantSummary, sameLinkedActivity } from "../shared/session-status";
import { useStablePalette, worktreeBadge } from "./look";
import { useMarkRead } from "./mark-read";
import { GeneralPlaceholder, useChatDir } from "./chat";
import { chatText } from "./chat-strings";
import { sidebarText } from "./sidebar-strings";
import { HeartbeatBridge } from "./sidebar/heartbeat-bridge";
import { sameScheduledTasks, type ScheduledTask } from "../shared/heartbeat-index";
import { RetitleBridge, createRetitleAvailabilityStore } from "./retitle";
import { HiddenProjects } from "./hide-project";
import { useProjectOrder } from "./project-order";
import {
  applyOrder,
  manualRowSlots,
  nodesFor,
  orderTree,
  projectOrderKey,
  rootsGroup,
  sectionByHost,
  staleNodeOrderGroups,
  upgradeOrder,
} from "../shared/project-order";
import { useProviderSubagents, useSyncHostSubagents } from "./running-items";
import {
  EMPTY_KEYED_STORE,
  createKeyedStore,
  useDerivedKeyedStore,
  useKeyedStore,
} from "./keyed-store";
import {
  parseFocusedRunningTab,
  focusedChatKey,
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
import { useArchiveGuard } from "./sidebar/archive-guard";
import { ArchiveRecovery, useArchiveNavigation } from "./sidebar/archive-navigation";
import { LiveWorkspaceBridge, useWorkspaceActivityIndex } from "./sidebar/live-workspaces";
import { useWorkspaceTabs } from "./sidebar/workspace-tabs";
import {
  displayedLevelPins, levelPinRanks, placeConversationPins, projectWorkspaceChats, resolveMainChats,
  separateChatRows, separateWorkspaceKeys, topOnlyPins, withWorkspacePanels, workspaceChatSlots,
} from "../shared/workspace-tree";
import { buildPinLayout, pinnedWorkspaceKeys } from "../shared/pin-layout";
import { usePinActivity } from "./sidebar/pin-group";
import { PinnedSection } from "./sidebar/pinned-section";
import { SidebarFilterEmptyState, SidebarHeader } from "./sidebar/sidebar-header";
import { useSidebarIndex, useSidebarSearchIndex } from "./sidebar/use-sidebar-index";
import { useSearchCollapse, useSidebarCollapse, useSidebarSettingsValues } from "./sidebar/use-sidebar-prefs";
import {
  isGroupOpen as isGroupOpenIn,
  isNodeExplicitlyOpen,
  isProjectExplicitlyOpen,
  isProjectPinned as isProjectPinnedIn,
} from "../shared/sidebar-state";
import { useOwnHost } from "./own-host";
import { useSidebarNavigation } from "./sidebar/use-sidebar-navigation";
import { useSidebarSelection } from "./sidebar/use-sidebar-selection";
import { TerminalIndexWatcher, type WorkspaceTerminals } from "./terminal-index";
import { WorktreeBridge, type GitWorktree } from "./worktrees";
import {
  displayedOrder,
  foldedHostIds,
  foldedHostStatus,
  hiddenKeySet,
  hostFoldKey,
  isHiddenProject,
  projectSections,
  unsavedLast,
  visibleProjectBlocks,
} from "./sidebar-visibility";
import {
  NEVER,
  DAY_MS,
  EMPTY_KEYS,
  EMPTY_LAST_TRAIL,
  type BranchBelow,
  type Ctx,
  type DragTarget,
  type ProjectIndexEntry,
} from "./tree/context";
import { useSubtreeFocus, useFocusNavigation, FocusBar } from "./sidebar/subtree-focus";
import { focusSubtree } from "../shared/subtree-focus";
import { useClosedArchive, ClosedArchive } from "./sidebar/closed-archive";
import { SidebarVisible } from "./sidebar/view-visibility";
import { useSessionVisibility } from "./sidebar/use-session-visibility";
import { useTreeData, visibleAgent, visibleWorkspace } from "./sidebar/use-tree-data";
import { useSessionStatus } from "./sidebar/use-session-status";
import { SessionTimeBridge } from "./sidebar/session-time-bridge";
import { OverlayScrollbar } from "./sidebar/overlay-scrollbar";
import type { SessionTime } from "../shared/session-time";
import { Node } from "./tree/node";
import { ProjectBlock } from "./tree/project";
import { HostSectionHeader } from "./tree/section-heading";
import { DragItem } from "./tree/row";

const runTransition = (fn: () => void) => {
  if (typeof startTransition === "function") startTransition(fn);
  else fn();
};

const NO_KEYS: readonly string[] = [];

/** A saved key list compared by value, so a fold that rewrites the state keeps the same array. */
function useStableKeys(next: readonly string[] | undefined): readonly string[] {
  const saved = useRef(NO_KEYS);
  const keys = next ?? NO_KEYS;
  const previous = saved.current;
  if (previous.length !== keys.length || keys.some((key, i) => key !== previous[i])) saved.current = keys;
  return saved.current;
}

export function NestedSidebar(
  view: PluginSidebarViewProps & { workspaceLayout?: WorkspaceLayoutGetter; visible?: boolean },
) {
  const visible = view.visible !== false;
  const workspaceLayout = useOptionalWorkspaceLayout(view.workspaceLayout);
  const sidebarView = useOptionalSidebarView();
  const openSettings = useOptionalOpenSettings();
  // The free chat folder is a project like the others, drawn as "General" (see `isChatProject`).
  const { settings, patchMany, ready: settingsReady } = useSidebarSettingsValues();
  const { t: tc } = useTranslation(chatText);
  const { t: ts } = useTranslation(sidebarText);
  const [filter, setFilter] = useState<SidebarFilter>(EMPTY_SIDEBAR_FILTER);
  const [filterResetToken, setFilterResetToken] = useState(0);
  const { pinned: filtersPinned, toggle: toggleFilterPin } = useFilterDock();
  const [filterPopoverOpen, setFilterPopoverOpen] = useState(false);
  const [searchFocused, setSearchFocused] = useState(false);
  const [viewPage, setViewPage] = useState<ViewPage | null>(null);
  const headerFocusRef = useRef<(() => void) | null>(null);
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
  const editing = viewPage === "order";
  const chatDir = useChatDir(settings.showGeneral, settingsReady);
  const ownHost = useOwnHost(visible);
  const inTree = visibleWorkspace;
  const worktreesStore = useMemo(() => createKeyedStore<GitWorktree>(new Map(), sameGitWorktree), []);
  const [worktrees, setWorktrees] = useState<ReadonlyMap<string, GitWorktree>>(() => new Map());
  const {
    projects, byRoot, agentRefs, agentProviders, workspaceRefs, agentWorkspace, agentParent, workspaceProject,
    tree: originalTree, creationGroups, agentCwds, workspaceDirs, projectAlias, ownHostCwds, ownEntityCwds,
  } = useTreeData(ownHost, worktrees, sortNeeds([settings.sortMode, settings.projectSortMode]).creationGroups);
  const savedCollapse = useSidebarCollapse(settings.defaultCollapseSubagents, agentWorkspace);
  // Every fold rebuilds the saved lists. Only a pin change may reorder projects or hosts.
  const pinnedProjects = useStableKeys(savedCollapse.state.pinnedProjects);
  const pinnedProjectRoots = useMemo(() => new Set(pinnedProjects), [pinnedProjects]);
  const pinnedHosts = useStableKeys(savedCollapse.state.pinnedHosts);
  const setWorkspaceChats = useCallback((workspaceKey: string, separate: boolean) =>
    savedCollapse.setWorkspaceLayout({ type: "set-workspace-chats", workspaceKey, separate }),
    [savedCollapse.setWorkspaceLayout]);
  const separateChoices = useStableKeys(savedCollapse.state.separateWorkspaces);
  const { workspaceTabs, openTabWorkspaceKeys, readWorkspaceTabs, closeWorkspaceTab, sidebarFocus } = useWorkspaceTabs({
    workspaceLayout, ownHost, workspaceRefs, activeWorkspace: view.active.workspace,
  });
  const { active: occupied, lookup, onBrowsers, onTerminals } = useWorkspaceActivityIndex();
  const mainChats = useMemo(() => resolveMainChats(savedCollapse.state.mainChats, agentWorkspace),
    [savedCollapse.state.mainChats, agentWorkspace]);
  const mainChatStore = useKeyedStore(mainChats);
  const setMainChat = savedCollapse.setMainChat;
  const legacyPins = useDerivedKeyedStore(savedCollapse.state.levelPins, (keys, key) => keys.includes(key));
  const savedLevelOrder = useRef<ReadonlyMap<string, number>>(new Map());
  const levelPinOrder = useMemo(() => {
    const next = levelPinRanks(savedCollapse.state.levelPins, agentWorkspace, originalTree, openTabWorkspaceKeys, occupied);
    return savedLevelOrder.current = shareUnchanged(savedLevelOrder.current, next, (a, b) => a === b);
  }, [savedCollapse.state.levelPins, agentWorkspace, originalTree, openTabWorkspaceKeys, occupied]);
  const panelTree = useMemo(
    () => withWorkspacePanels(originalTree, openTabWorkspaceKeys, levelPinOrder, occupied, mainChats),
    [originalTree, openTabWorkspaceKeys, levelPinOrder, occupied, mainChats],
  );
  const tree = useMemo(() => placeConversationPins(panelTree, levelPinOrder, agentWorkspace),
    [panelTree, levelPinOrder, agentWorkspace]);
  const activeWorkspaceKey = view.active.workspace?.key;
  const focusedTerminal = useKeyedStore(useMemo(() => {
    const focus = new Map<string, string>();
    if (activeWorkspaceKey && sidebarFocus?.startsWith("terminal:")) {
      focus.set(activeWorkspaceKey, sidebarFocus.slice("terminal:".length));
    }
    return focus;
  }, [activeWorkspaceKey, sidebarFocus]));
  const activeAgentKey = focusedChatKey(sidebarFocus, view.active.agent?.key ?? null);
  const focusedRunning = useMemo(() => sidebarFocus?.startsWith("[") ? parseFocusedRunningTab(sidebarFocus) : null, [sidebarFocus]);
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

  const hosts = useHosts();
  const order = useProjectOrder();
  // Pinned hosts first in their own order, then the saved manual order. New hosts follow.
  const orderedHosts = useMemo(
    () => orderBandList(hosts, (h) => h.serverId, { pins: pinnedHosts, normal: { order: order.hosts, fresh: "last" } }),
    [hosts, pinnedHosts, order.hosts],
  );
  const hostIds = useMemo(() => orderedHosts.map((h) => h.serverId), [orderedHosts]);
  const pinnedHostSet = useMemo(() => new Set(pinnedHosts), [pinnedHosts]);
  const onlineHostsSet = useMemo(
    () => new Set(hosts.filter((h) => h.status === "online").map((h) => h.serverId)),
    [hosts],
  );
  const {
    agentStatus, activeTurns, subagentCandidates, descendantSummary, unreadAgents, summaryStore, workspaceStatus, native, agentBuckets,
    backgroundWorkAgentsStore, backgroundWorkMap, agentClosed, agentDetails, archiveBranches, archiveStore,
    linkedActivity,
  } = useSessionStatus(tree, agentParent, onlineHostsSet);

  // Only workspace membership affects the tree. Other terminal updates go directly to rows.
  const terminalsStore = useMemo(() => createKeyedStore<WorkspaceTerminals>(new Map(), sameTerminalBucket), []);
  const times = useMemo(() => createKeyedStore<SessionTime>(new Map(),
    (a, b) => a.short === b.short && a.full === b.full), []);
  const schedules = useMemo(() => createKeyedStore<readonly ScheduledTask[]>(new Map(), sameScheduledTasks), []);
  const retitleStore = useMemo(createRetitleAvailabilityStore, []);
  const retitleAvailable = useCallback((hostId: string) => retitleStore.isAvailable(hostId), [retitleStore]);
  // Badge lanes omit the default branch. Search and nested summaries need every branch.
  const { rowWorktrees, rowBranches } = useMemo(() => {
    const rowWorktrees = new Map<string, string>();
    const rowBranches = new Map<string, { key: string; label: string; worktreePath: string | null }>();
    if (worktrees.size) for (const entries of [agentCwds, workspaceDirs]) {
      for (const { key, hostId, dir } of entries) {
        const info = worktrees.get(worktreeKey(hostId, dir));
        if (!info) continue;
        const checkout = checkoutKey(hostId, info);
        const badge = worktreeBadge(info);
        if (badge) rowWorktrees.set(key, checkout);
        rowBranches.set(key, { key: checkout, label: badge?.label ?? info.branch ?? info.head ?? "HEAD",
          worktreePath: info.isMain ? null : info.worktreePath });
      }
    }
    return { rowWorktrees, rowBranches };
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
  const rootOf = useCallback((key: string) => {
    const host = noProjectHostId(key);
    if (host !== null) return projectOrderKey(host, "");
    return projectRoot.get(key)?.orderKey ?? key;
  }, [projectRoot]);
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
  const olderScope = effectiveOlderScope(settings);
  const whereDated = useCallback(
    (a: PluginAgentSnapshot) => visibleAgent(a) && (olderScope === "all" || (chatDir !== null && a.cwd === chatDir)),
    [olderScope, chatDir],
  );
  const agentDays = useAgents({
    where: olderScope === "off" ? NEVER : whereDated,
    groupBy: (a) => String(Math.floor((agentStatus.get(a.ref.key)?.historySortMs ?? parseTimestampMs(a.lastActivityAt || a.createdAt)) / DAY_MS)),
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

  const focus = useSubtreeFocus(savedCollapse, settings.defaultCollapseSubagents);
  const focusedKey = focus.current?.key;
  const focused = focusedKey !== undefined;
  const collapse = useSearchCollapse(focus.collapse, filtering ? filter : null);
  const [contextMenu, setContextMenu] = useState<ContextMenuState | null>(null);
  const canDragProjects = settings.projectSortMode === "manual" && !filtering && !focused;
  const canDragSessions = settings.sortMode === "manual" && !filtering && !focused;

  // With one host every project is on it, so it goes unsaid. With more, host section headers
  // are shown only when enabled; menus and remove dialogs still name the host to disambiguate.
  const multiHost = hosts.length > 1;
  const hostSections = multiHost && settings.showHostHeaders;
  const hostBaseFontSize = view.theme.fontSize?.base;
  const showHostHeaders = hostSections && !focused;
  const g = useMemo(
    () => computeGeometry({
      densityPreset: settings.densityPreset, fontScale: settings.fontScale, hostBaseFontSize, showHostHeaders,
    }),
    [settings.densityPreset, settings.fontScale, hostBaseFontSize, showHostHeaders],
  );
  const hostLabel = useCallback(
    (hostId: string) => (multiHost ? (hosts.find((h) => h.serverId === hostId)?.label || hostId) : null),
    [hosts, multiHost],
  );
  const hostOf = useCallback(
    (projectKey: string) => (hostSections ? (projectRefs.get(projectKey)?.hostId ?? noProjectHostId(projectKey)) : null),
    [hostSections, projectRefs],
  );
  const hiddenKeys = useMemo(() => hiddenKeySet(order.hidden), [order.hidden]);
  // Order keys of hidden projects: their place in the saved order survives reordering the rest.
  const hiddenRoots = useMemo(
    () => new Set(projects.filter((r) => isHiddenProject(r, hiddenKeys)).map((r) => rootOf(r.key))),
    [projects, hiddenKeys, rootOf],
  );

  const nodeMeta = useSidebarIndex({
    agentStatus, creationGroups,
    inTree,
    visibleAgent,
    sortMode: settings.sortMode,
    projectSortMode: settings.projectSortMode,
  });

  const searchIndex = useSidebarSearchIndex({
    active: filtering || searchFocused || editing || viewPage === "pins" || viewPage === "idle",
    needProviders: filterPopoverOpen || filter.providers.length > 0,
    inTree,
    visibleAgent,
    tree,
    rowBranches,
    isChatProject,
    chatTitle: tc("title"),
    noProjectTitle: ts("noProject"),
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
  // Workspace keys already saved as project priorities keep their place. Conversations
  // are lifted into their owning workspace before summaries, filtering and pagination.
  const isLevelPinned = useCallback((key: string) => levelPinOrder.has(key), [levelPinOrder]);
  const isPinnedWorkspace = useCallback((w: PluginWorkspaceSnapshot) => inTree(w) && w.pinnedAt !== null, [inTree]);
  const pinnedWorkspaces = useWorkspaces({ where: isPinnedWorkspace, orderBy: comparePinnedDesc });
  const topPinSet = useMemo(
    () => pinnedWorkspaceKeys(collapse.state.topPins, pinnedWorkspaces, agentWorkspace),
    [collapse.state.topPins, pinnedWorkspaces, agentWorkspace],
  );
  const isTopPinned = useCallback((key: string) => topPinSet.has(key), [topPinSet]);
  const movedPins = useMemo(() => !focused && settings.showPinnedSection && settings.pinnedLeaveProject
    ? topOnlyPins(topPinSet, levelPinOrder) : EMPTY_KEYS,
  [focused, settings.showPinnedSection, settings.pinnedLeaveProject, topPinSet, levelPinOrder]);
  // Top-level rows where nothing, the row's own agent or any below it, was active for the set days.
  const olderRoots = useMemo(() => {
    const keys = new Set<string>();
    if (olderScope === "off" || agentDay.size === 0) return keys;
    const cutoff = Math.floor(Date.now() / DAY_MS) - settings.olderAfterDays;
    for (const block of tree) {
      if (olderScope === "general" && !isChatProject(block.projectKey)) continue;
      for (const node of block.roots) if (latestActivityDay(node, agentDay, backgroundWorkMap) < cutoff) keys.add(node.key);
    }
    return keys;
  }, [olderScope, agentDay, tree, isChatProject, settings.olderAfterDays, backgroundWorkMap]);
  const isOlderRoot = useCallback((key: string) =>
    olderRoots.has(key) && !openTabWorkspaceKeys.has(key) && !occupied.has(key),
  [olderRoots, openTabWorkspaceKeys, occupied]);

  const grouping = useMemo(() => ({
    agentStatus, descendantSummary, workspaceStatus, linkedActivity, isOlderRoot, isLevelPinned, isTopPinned, isChatProject,
  }), [agentStatus, descendantSummary, workspaceStatus, linkedActivity, isOlderRoot, isLevelPinned, isTopPinned, isChatProject]);

  // Keep the original tree for ownership and guards. Row sorting and manual
  // slots need the same workspace layout, with and without lifted chat pins.
  const layout = { ordered: tree, unpinned: panelTree };
  const reuseProjectOrder = useMemo(createProjectOrderCache, []);
  const sortBlock = useCallback((block: ProjectTree) => {
    const manual = settings.sortMode === "manual";
    const roots = manual
      ? orderTree(block.roots, rootGroup(block.projectKey), nodeOrders(block.projectKey))
      : sortTreeNodesByMode(block.roots, settings.sortMode, nodeMeta);
    return reuseProjectOrder(block, hoistLevelPins(roots, levelPinOrder));
  }, [rootGroup, nodeOrders, settings.sortMode, nodeMeta, levelPinOrder, reuseProjectOrder]);
  const previousForest = useRef<readonly ProjectTree[]>([]);
  const forest = useMemo(() => {
    // Hidden from this sidebar (project.hide): by host and id, since ids can repeat across hosts.
    // With General turned off its folder's project is left out, like a hidden project.
    const shown = visibleProjectBlocks(allBlocks, projectRefs, hiddenKeys).filter((b) => settings.showGeneral || !isChatProject(b.projectKey));
    // Projects follow saved manual order (or activity/prompt order when selected); sessions inside follow `settings.sortMode`.
    const manualOrdered = unsavedLast(
      applyOrder(shown, savedOrder, (b) => rootOf(b.projectKey), "last"),
      (b) => rootOf(b.projectKey), chatOrderKeys, savedOrder,
    ).map(sortBlock);
    // Pinned projects lead in every sort mode, and within each host section.
    const ordered = hoistPinnedProjects(
      settings.projectSortMode === "manual"
        ? manualOrdered
        : sortProjectBlocksByMode(manualOrdered, settings.projectSortMode, nodeMeta, movedPins),
      pinnedProjects, (b) => rootOf(b.projectKey),
    );
    const next = hostSections
      ? sectionByHost(ordered, (b) => hostOf(b.projectKey), hostIds)
      : ordered;
    previousForest.current = reuseProjectList(previousForest.current, next);
    return previousForest.current;
  }, [allBlocks, projectRefs, hiddenKeys, savedOrder, rootOf, sortBlock, movedPins, hostSections, hostIds, hostOf, settings.projectSortMode, nodeMeta, chatOrderKeys, settings.showGeneral, isChatProject, pinnedProjects]);

  // Search and focus must be able to follow a visible pin even when its original
  // project is hidden. Do not expose the other rows of that project.
  const withHiddenPins = useMemo(() => {
    if (!topPinSet.size || !settings.showPinnedSection) return forest;
    const shown = new Set(forest.map((b) => b.projectKey));
    const extra = allBlocks.filter((block) => !shown.has(block.projectKey)).flatMap((block) => {
      const roots = block.roots.filter((node) => topPinSet.has(node.key));
      const idle = block.idle?.filter((node) => topPinSet.has(node.key));
      return roots.length || idle?.length ? [sortBlock({ ...block, roots, idle })] : [];
    });
    return extra.length ? [...forest, ...extra] : forest;
  }, [forest, topPinSet, settings.showPinnedSection, allBlocks, sortBlock]);
  const completeBlocks = useMemo(
    () => focusedKey ? focusSubtree(withHiddenPins, focusedKey) : withHiddenPins,
    [withHiddenPins, focusedKey],
  );
  const fullBlocks = focused ? completeBlocks : forest;
  const focusNode = focused ? fullBlocks[0]?.roots[0] : undefined;
  const focusAgentKey = focusNode?.kind === "agent" ? focusNode.key : focusNode?.agentKey ?? focusNode?.primaryAgentKey;

  const blocks = useMemo(() => {
    if (!movedPins.size) return fullBlocks;
    return fullBlocks.map((block) => {
      const roots = block.roots.filter((node) => !movedPins.has(node.key));
      const idle = block.idle?.filter((node) => !movedPins.has(node.key));
      const movedOut = block.roots.length - roots.length + (block.idle?.length ?? 0) - (idle?.length ?? 0);
      return movedOut ? { ...block, roots, idle, movedOut } : block;
    });
  }, [fullBlocks, movedPins]);

  const facetCounts = useMemo(() => filterPopoverOpen ? countFilterWorkspaces(completeBlocks, {
    query: filter.query, providers: filter.providers, hostId: filter.hostId, statuses: [],
  }, { projectMeta: searchIndex.projectMeta, rowMeta: searchIndex.rowMeta, agentStatus, workspaceStatus: native }, descendantSummary)
    : undefined, [filterPopoverOpen, completeBlocks, filter.query, filter.providers, filter.hostId,
      searchIndex.projectMeta, searchIndex.rowMeta, agentStatus, native, descendantSummary]);

  const filteredTree = useMemo(() => {
    if (!filtering) {
      let workspaceCount = 0, chatCount = 0;
      if (filtersPinned) for (const block of completeBlocks) {
        workspaceCount += block.roots.length + (block.idle?.length ?? 0);
        for (const node of block.roots) {
          chatCount += (descendantSummary.get(node.key)?.totalCount ?? 0) + Number(node.kind === "agent" || !!node.agentKey);
        }
      }
      return { blocks, workspaceCount, chatCount };
    }
    return filterProjectBlocks(completeBlocks, filter, {
      projectMeta: searchIndex.projectMeta,
      rowMeta: searchIndex.rowMeta,
      agentStatus, workspaceStatus: native,
    });
  }, [filtering, blocks, completeBlocks, filter, searchIndex.projectMeta, searchIndex.rowMeta, agentStatus, native, filtersPinned, descendantSummary]);

  // Visible activity and read actions follow search. Archive safeguards always
  // use the full tree, including active chats hidden by a filter.
  const { ordered, unpinned } = layout;
  const matches = useMemo(() => filtering ? computeDescendantSummaries(filteredTree.blocks, agentStatus)
    : ordered === tree ? descendantSummary : computeDescendantSummaries(ordered, agentStatus),
    [filtering, filteredTree.blocks, agentStatus, ordered, tree, descendantSummary]);
  const linkedStore = useKeyedStore(useMemo(() => ordered === tree ? linkedActivity
    : computeLinkedActivity(ordered, agentStatus, matches, true),
    [ordered, tree, agentStatus, matches, linkedActivity]), sameLinkedActivity);
  // Roll up after pins and filters, before reducing the tree to open hosts and pages.
  const visibleWorkspaceStatus = useMemo(
    () => filtering ? workspaceBuckets(filteredTree.blocks, agentStatus, matches, native) : workspaceStatus,
    [filtering, filteredTree.blocks, agentStatus, matches, workspaceStatus, native],
  );
  const projectMarks = useMemo(
    () => projectActivity(filteredTree.blocks, visibleWorkspaceStatus),
    [filteredTree.blocks, visibleWorkspaceStatus],
  );
  const projectActivityStore = useKeyedStore(projectMarks, sameActivity);
  const workspaceActivity = useKeyedStore(workspaceStatus, sameActivity);

  // The row list, drag targets and editor share one view before folds and page limits.
  const rows = { forest, blocks, levelPinOrder, nodeOrders, summaries: matches };
  const visibleGrouping = useMemo(() => ({ ...grouping, descendantSummary: matches, workspaceStatus: visibleWorkspaceStatus }),
    [grouping, matches, visibleWorkspaceStatus]);

  // Defer full-tree active-path derivations (`activePath`, `groupCapsMap`,
  // `visibleRowKeys`) so switching sessions never competes synchronously with the destination
  // workspace's first-frame mount. Immediate row highlight stays synchronous via `activeRowStore`.
  const deferredActiveWorkspaceKey = useDeferredValue(view.active.workspace?.key ?? null);
  const deferredActiveAgentKey = useDeferredValue(activeAgentKey ?? focusedSubagentParentKey);
  // Workspace counts, project sorting, search and archive reviews stay on the complete
  // workspace forest. All row consumers share the same projection before pagination.
  const previousSeparate = useRef(EMPTY_KEYS);
  const separate = useMemo(() => {
    const keys = separateWorkspaceKeys(forest, separateChoices, grouping, filtering, focused);
    if (!sameStringSet(previousSeparate.current, keys)) previousSeparate.current = keys;
    return previousSeparate.current;
  }, [forest, separateChoices, grouping, filtering, focused]);
  const separateRows = useMemo(() => separateChatRows(unpinned, separate, ordered), [unpinned, separate, ordered]);
  const displayedPins = useMemo(() => displayedLevelPins(levelPinOrder, separate, agentWorkspace),
    [levelPinOrder, separate, agentWorkspace]);
  // The same workspace order can represent a different panel owner or different split choices.
  const reuseDisplayOrder = useMemo(createProjectOrderCache, [separateRows]);
  const previousDisplay = useRef<readonly ProjectTree[]>([]);
  const presented = useMemo(() => {
    if (!separateRows.size) return completeBlocks;
    const next = completeBlocks.map(block => {
      const projected = projectWorkspaceChats(block, separateRows, settings.sortMode,
        nodeMeta, displayedPins, rootGroup(block.projectKey), nodeOrders(block.projectKey));
      return projected === block ? block : reuseDisplayOrder(block, projected.roots);
    });
    previousDisplay.current = reuseProjectList(previousDisplay.current, next);
    return previousDisplay.current;
  }, [completeBlocks, separateRows, settings.sortMode, nodeMeta, displayedPins, rootGroup, nodeOrders, reuseDisplayOrder]);
  // Keep the same hidden header slots on a drop as in the manual order editor.
  const rowOrders = useCallback((key: string) => {
    const saved = nodeOrders(key);
    if (!separateRows.size) return saved;
    const project = presented.find(block => block.projectKey === key);
    if (!project?.roots.some(node => node.kind === "agent" && node.separateWorkspace)) return saved;
    const group = rootGroup(key);
    return { ...saved, [group]: workspaceChatSlots(project.roots, saved[group]) };
  }, [nodeOrders, separateRows, presented, rootGroup]);
  const rowBlocks = useMemo(() => {
    if (presented === completeBlocks) return filteredTree.blocks;
    if (!movedPins.size && presented.length === blocks.length) return presented;
    // completeBlocks also contains pins from hidden projects, appended after the forest.
    return blocks.map((block, i) => {
      const project = presented[i]!;
      if (project === completeBlocks[i]) return block;
      return movedPins.size ? { ...block, roots: project.roots.filter(node => !movedPins.has(node.key)) } : project;
    });
  }, [presented, completeBlocks, filteredTree.blocks, blocks, movedPins]);
  // Restoring the initiator/worker edge and suspending local pins only affect these branches.
  const rowSummaries = useMemo(() => {
    if (!separateRows.size) return matches;
    const changed = Array.from(separateRows, ([key, roots]) => ({ projectKey: workspaceProject.get(key) ?? "", roots }));
    const summaries = new Map(matches);
    for (const [key, value] of computeDescendantSummaries(changed, agentStatus)) summaries.set(key, value);
    return summaries;
  }, [separateRows, workspaceProject, agentStatus, matches]);
  rows.blocks = rowBlocks;
  rows.summaries = rowSummaries;
  rows.levelPinOrder = displayedPins;
  rows.nodeOrders = rowOrders;
  rows.forest = useMemo(() => !separate.size ? forest
    : presented.length === forest.length ? presented : presented.slice(0, forest.length),
    [separate, presented, forest]);
  const rowGrouping = useMemo(() => !separateRows.size ? visibleGrouping : {
    ...visibleGrouping, descendantSummary: rowSummaries, isLevelPinned: (key: string) => displayedPins.has(key),
  }, [separateRows, visibleGrouping, rowSummaries, displayedPins]);
  // Use the host branch only for worktrees when the local Git index is unavailable.
  // A single narrow query keeps chat rows independent of useWorkspace subscriptions.
  const separateMetadata = useWorkspaces({
    where: separate.size ? w => separate.has(w.ref.key) : NEVER,
    groupBy: w => [w.kind === "worktree" ? w.branch : "", w.title || w.name].join("\u001f"),
  });
  const separateWorkspaceInfo = useKeyedStore(useMemo(() => {
    const info = new Map<string, { name: string; branch: string | null }>();
    for (const group of separateMetadata) {
      const sep = group.key.indexOf("\u001f");
      const value = { name: group.key.slice(sep + 1), branch: group.key.slice(0, sep) || null };
      for (const ref of group.items) info.set(ref.key, value);
    }
    return info;
  }, [separateMetadata]), (a, b) => a.name === b.name && a.branch === b.branch);

  const activePath = useMemo(
    () =>
      computeActivePath(
        presented,
        deferredActiveWorkspaceKey,
        deferredActiveAgentKey,
      ),
    [presented, deferredActiveWorkspaceKey, deferredActiveAgentKey],
  );

  const {
    levelPinOrder: rowPins, nodeOrders: manualOrders, forest: rowForest, blocks: movableBlocks, summaries: rowCounts,
  } = rows;
  const displaySummary = useKeyedStore(rowCounts, rowCounts === descendantSummary ? undefined : sameDescendantSummary);
  const showGeneralPlaceholder = !focused && !filtering && settings.showGeneral && !hasChatProject;
  const generalHost = showGeneralPlaceholder && hostSections ? ownHost : null;
  // Search temporarily shows every matching host. Focus and flat views have no host sections.
  const lastFolds = useRef(EMPTY_KEYS);
  const foldedHosts = useMemo(() => {
    if (!hostSections || focused || filtering) return EMPTY_KEYS;
    lastFolds.current = foldedHostIds(collapse.state.expandedNodes, lastFolds.current);
    return lastFolds.current;
  }, [hostSections, focused, filtering, collapse.state.expandedNodes]);
  const { sections, displayBlocks } = useMemo(
    () => projectSections(rowBlocks, hostSections && !focused ? hostOf : null, foldedHosts, generalHost, hostIds),
    [rowBlocks, hostSections, focused, hostOf, foldedHosts, generalHost, hostIds],
  );
  const isProjectOpen = useCallback(
    (projectKey: string) => focused || collapse.isProjectOpen(rootOf(projectKey)),
    [focused, collapse, rootOf],
  );
  const toggleProjectPin = useCallback(
    (projectKey: string) => collapse.toggleProjectPin(rootOf(projectKey)),
    [collapse, rootOf],
  );
  const toggleProject = useCallback(
    (projectKey: string) => collapse.toggleProject(rootOf(projectKey)),
    [collapse, rootOf],
  );
  const projectScope = filteredTree.blocks;
  const allProjectsCollapsed = useMemo(
    () => projectScope.length > 0 && projectScope.every((b) => !isProjectOpen(b.projectKey)),
    [projectScope, isProjectOpen],
  );
  const toggleAll = { projectScope, allProjectsCollapsed, rootOf, setAll: collapse.setProjectsCollapsed };
  const toggleAllProjectsDeps = useRef(toggleAll);
  toggleAllProjectsDeps.current = toggleAll;
  const handleToggleAllProjects = useCallback(() => {
    const { projectScope, allProjectsCollapsed, rootOf, setAll } = toggleAllProjectsDeps.current;
    if (projectScope.length) setAll(projectScope.map(b => rootOf(b.projectKey)), !allProjectsCollapsed);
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
  useSyncHostSubagents(settings.showRunningItems, subagents, subagentCandidates);
  // Switching into a session counts as seeing its earlier failed sub-agents; a failure that happens
  // while already viewing the session stays visible until dismissed or until leaving and returning.
  const activeAgentRef = activeAgentKey ? agentRefs.get(activeAgentKey) ?? null : null;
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
    const all = new Map<string, Lane>();
    if (!rowWorktrees.size) return all;
    const checkout = (key: string) => rowWorktrees.get(key) ?? null;
    for (const block of displayBlocks) {
      if (!isProjectOpen(block.projectKey)) continue;
      for (const [key, lane] of checkoutLanes(block.roots, collapse.isNodeOpen, checkout)) all.set(key, lane);
    }
    return all;
  }, [displayBlocks, isProjectOpen, collapse.isNodeOpen, rowWorktrees]);
  const lanesStore = useKeyedStore(lanes, sameLane);

  const activityBlocks = filtering ? filteredTree.blocks : presented;
  const summaries = useMemo(() => {
    const byKey = new Map<string, { label: string; worktreePath: string | null }>();
    for (const b of rowBranches.values()) byKey.set(b.key, b);
    const all = new Map<string, readonly BranchBelow[]>();
    if (!byKey.size) return all;
    for (const block of activityBlocks) {
      for (const [node, counts] of branchesBelow(block.roots, (key) => rowBranches.get(key)?.key ?? null)) {
        all.set(node, counts.map(({ key, count }) => ({ ...byKey.get(key)!, count })));
      }
    }
    return all;
  }, [activityBlocks, rowBranches]);
  const branchesBelowStore = useKeyedStore(summaries, sameBranchList);

  const [batchLimits, setBatchLimits] = useState<ReadonlyMap<string, number>>(() => new Map());
  const previousCap = useRef({ max: settings.maxVisibleSessions, filtering, focusedKey });
  useEffect(() => {
    if (previousCap.current.focusedKey === focusedKey &&
        (previousCap.current.max !== settings.maxVisibleSessions || previousCap.current.filtering !== filtering)) {
      setBatchLimits(new Map());
    }
    previousCap.current = { max: settings.maxVisibleSessions, filtering, focusedKey };
  }, [settings.maxVisibleSessions, filtering, focusedKey]);

  // A focused branch can link to a workspace outside that branch.
  const fullIndex = useMemo(() => indexNodes(withHiddenPins), [withHiddenPins]);
  const fullNodes = useKeyedStore(fullIndex);
  const nodeByKey = useMemo(() => presented === withHiddenPins ? fullIndex : indexNodes(presented),
    [presented, withHiddenPins, fullIndex]);
  const { dialog, showDialog, choosePinGroup } = usePinDialog();
  const { pinGroups } = collapse.state;
  const pinLayout = useMemo(() =>
    buildPinLayout(pinGroups ?? [], topPinSet, nodeByKey),
    [pinGroups, topPinSet, nodeByKey],
  );
  const pinActivityStore = usePinActivity(pinLayout.sections, workspaceStatus);
  const visiblePins = !filtering && !focused && settings.showPinnedSection && topPinSet.size
    ? pinLayout : undefined;
  const { projectPartitionsStore, groupCapsStore, closedStore, runningProjectRootsStore, visibleRowKeys,
    expandGroupBatch, expandGroupAll, collapseGroupBatch } = useSessionVisibility({
    nodeByKey: fullIndex, openTabWorkspaceKeys, occupied,
    displayBlocks, fullBlocks: presented, visiblePins, filtering, focused, settings, batchLimits, setBatchLimits,
    manualOrders: settings.sortMode === "manual" ? order.nodes : undefined,
    grouping: rowGrouping, isSavedLevelPinned: isLevelPinned,
    activePath, backgroundWorkMap, archiveBranches, isProjectOpen, collapse, mainChats,
  });
  const { request: closedRequest, archiveClosedRows, cancel: cancelClosedArchive } = useClosedArchive(closedStore);
  const allLiveSessionKeys = useMemo(() => {
    const keys = new Set<string>();
    const collect = (nodes: readonly TreeNode[]) => {
      for (const node of nodes) {
        keys.add(node.key);
        if (node.kind === "workspace" && node.agentKey) keys.add(node.agentKey);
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

  const readNodes = useMemo(() => filtering ? indexNodes(filteredTree.blocks) : nodeByKey,
    [filtering, filteredTree.blocks, nodeByKey]);
  const { unreadUnder, unreadInProject, markRead, markUnread } = useMarkRead(
    readNodes, agentRefs, unreadAgents, rowBlocks,
  );

  // A pin remains selectable when its original host is folded or its project hidden.
  const selectableBlocks = useMemo(() => {
    if (filtering) return completeBlocks;
    const shown = foldedHosts.size ? rowBlocks.filter((b) => !foldedHosts.has(hostOf(b.projectKey) ?? "")) : rowBlocks;
    if (!visiblePins) return shown;
    const roots = [...visiblePins.sections.flatMap((s) => s.members), ...visiblePins.loose].map((item) => item.node);
    return roots.length ? [...shown, { projectKey: "pins", roots }] : shown;
  }, [foldedHosts, rowBlocks, hostOf, visiblePins, filtering, completeBlocks]);
  const {
    selection, selectionActive, selectedStore, selectedItems, setRowDescriptor, setPinDescriptor, clearSelection, removeSelectedKeys,
    selectAllVisible, handleRowSelect, toggleSelectRow, batch, archiveRows, closeBatchArchive, openBatchContextMenu, inactiveArchive,
  } = useSidebarSelection({
    visibleRowKeys, fullBlocks: selectableBlocks, retitleAvailable, setPins: collapse.setPins, openContextMenu, contextMenu,
  });

  const rootSlots = useCallback((projectKey: string) =>
    tree.find(block => block.projectKey === projectKey)?.roots, [tree]);
  const dragPins = !selectionActive && !focused && !filtering;
  const isProjectPinned = useCallback((projectKey: string) => pinnedProjectRoots.has(rootOf(projectKey)), [pinnedProjectRoots, rootOf]);
  const loosePins = useMemo(() => pinLayout.loose.map((item) => item.key), [pinLayout]);
  const pinMembers = useCallback(
    (groupId: string) => pinLayout.sections.find((section) => section.group.id === groupId)?.members.map((item) => item.key) ?? [],
    [pinLayout],
  );
  const isChatPin = useCallback((key: string) => agentWorkspace.has(key), [agentWorkspace]);
  // Menu moves read what a band shows right now: the same pages, Closed groups and pins as the rows.
  const visibleRows = useCallback((group: string): readonly string[] => {
    if (group.startsWith("idle:")) {
      const projectKey = group.slice(5);
      return sessionRowKeys(groupCapsStore.get("inactive:" + projectKey)?.visible ?? projectPartitionsStore.get(projectKey)?.inactive);
    }
    if (group.startsWith("project:")) {
      const project = movableBlocks.find((block) => rootGroup(block.projectKey) === group);
      if (!project) return [];
      return sessionRowKeys(groupCapsStore.get("proj:" + project.projectKey)?.visible
        ?? projectPartitionsStore.get(project.projectKey)?.activeRoots ?? project.roots);
    }
    return sessionRowKeys(groupCapsStore.get("node:" + group)?.visible ?? closedStore.get(group)?.regular ?? nodeByKey.get(group)?.children);
  }, [groupCapsStore, projectPartitionsStore, closedStore, movableBlocks, rootGroup, nodeByKey]);
  const rowBand = useCallback((key: string): Band => {
    if (rowPins.has(key)) return "pinned";
    const node = nodeByKey.get(key);
    return node?.kind === "agent" && node.primary ? "locked" : "normal";
  }, [rowPins, nodeByKey]);
  // Rebuild the complete manual order only on drop. An absent slot is not
  // permission to move a row that left this band during the gesture.
  const rowSiblings = useCallback((group: string, moving: readonly string[]): readonly string[] => {
    const live = new Set(visibleRows(group));
    if (moving.some(key => !live.has(key) || rowBand(key) !== "normal")) return [];
    if (group.startsWith("idle:")) {
      const rows = projectPartitionsStore.get(group.slice(5))?.inactive ?? [];
      return manualRowSlots(rows, order.nodes[group], false);
    }
    if (group.startsWith("project:")) {
      const project = tree.find(block => rootGroup(block.projectKey) === group);
      return project ? manualRowSlots(project.roots, manualOrders(project.projectKey)[group], true) : [];
    }
    const parent = (tree === panelTree ? nodeByKey : indexNodes(unpinned)).get(group);
    return parent ? manualRowSlots(parent.children, order.nodes[group], false) : [];
  }, [visibleRows, rowBand, projectPartitionsStore, tree, rootGroup, manualOrders, panelTree, unpinned, nodeByKey, order.nodes]);
  const channels = useMemo(() => createSidebarChannels({
    canDragProjects: canDragProjects && !selectionActive,
    canDragSessions: canDragSessions && !selectionActive,
    canReorderPins: dragPins,
    canReorderHosts: dragPins && hostSections,
    showPinnedSection: settings.showPinnedSection,
    hosts: hostIds, pinnedHosts, savedHosts: order.hosts, saveHosts: order.saveHosts, moveHostPin: collapse.moveHostPin,
    blocks, hostOf, rootOf, baseOrder, hiddenRoots, pinnedProjectRoots,
    saveProjectOrder: order.save, moveProjectPin: collapse.moveProjectPin,
    rowSiblings, visibleRows, rowBand, saveRowOrder: order.saveNodes, isChatPin, moveLevelPin: collapse.movePin,
    pinGroups: collapse.state.pinGroups, pinMembers, editPinGroups: collapse.editPinGroups, loosePins, moveTopPin: collapse.movePin,
  }), [canDragProjects, canDragSessions, selectionActive, dragPins, hostSections, settings.showPinnedSection, hostIds, pinnedHosts,
    order.hosts, order.saveHosts, order.save, order.saveNodes, collapse.moveHostPin, collapse.moveProjectPin, collapse.movePin,
    collapse.editPinGroups, collapse.state.pinGroups, blocks, hostOf, rootOf, baseOrder, hiddenRoots, pinnedProjectRoots,
    rowSiblings, visibleRows, rowBand, isChatPin, pinMembers, loosePins]);
  const {
    scroll, scrollRef, frameRef, listResponder,
    register, pressed, guard, dragMove, dragEnd, dragItemsStore,
  } = useSidebarDrag({ compact: view.layout.compact, resolveChannel: channels.resolveChannel });
  const projectsGroupOf = useCallback(
    (projectKey: string, pinned: boolean) => projectBandGroup(hostOf(projectKey), pinned),
    [hostOf],
  );
  const itemPlace = useCallback((target: DragTarget) => channels.placeOf(target.group, target.key), [channels]);
  const projectIndexMap = useMemo(() => computeProjectIndex(blocks, hostOf, isProjectPinned), [blocks, hostOf, isProjectPinned]);
  const sharedProjectIndex = useRef<ReadonlyMap<string, ProjectIndexEntry>>(new Map());
  sharedProjectIndex.current = shareUnchanged(sharedProjectIndex.current, projectIndexMap, sameProjectIndex);
  const projectIndexStore = useKeyedStore(sharedProjectIndex.current);
  const hostIndexStore = useKeyedStore(useMemo(
    () => computeBandIndex(hostIds, (id) => id, (id) => hostBandGroup(pinnedHostSet.has(id))),
    [hostIds, pinnedHostSet],
  ), sameProjectIndex);
  const hostTargets = useMemo(
    () => new Map(hostIds.map((id) => [id, { group: hostBandGroup(pinnedHostSet.has(id)), key: id }])),
    [hostIds, pinnedHostSet],
  );
  const toggleHostPin = collapse.toggleHostPin;
  const moveHost = useCallback(
    (hostId: string, delta: -1 | 1) => channels.moveItem(hostBandGroup(pinnedHostSet.has(hostId)), hostId, delta),
    [channels, pinnedHostSet],
  );

  const { enter: focusSession, back: leaveFocus } = useFocusNavigation(focus, fullBlocks, {
    scroll, scrollRef, filter, limits: batchLimits,
    restore(nextFilter, limits) {
      clearSelection();
      setFilter(nextFilter);
      setBatchLimits(limits);
      setSearchFocused(false);
    },
  });
  const closeContextMenu = useCallback(() => setContextMenu(null), []);
  const archiveNavigation = useArchiveNavigation({ view, workspaceRefs, workspaceProject, projects });
  const archiveGuard = useArchiveGuard({
    navigation: archiveNavigation, lookup, readWorkspaceTabs, terminals: terminalsStore,
    workspaceRefs, activeWorkspaceKey: view.active.workspace?.key ?? null,
    agentRefs, agentWorkspace, agentStatus, archiveBranches, backgroundWorkMap, native, legacyPins,
    inactiveKeys() {
      const keys = new Set<string>();
      for (const block of completeBlocks) {
        for (const node of partitionWorkspaceRoots(block, grouping).inactive) keys.add(node.key);
      }
      return keys;
    },
  });
  const {
    beginNavigation, openProject, hasOpenProviderSubagent, openWorkspaceRow, resumeWorkspace, openAgentRow, openWorkspaceTab, activeRowStore,
    activeWorkspaceProjectStore, activeProjectRootStore, activeNodeChildStore, focusedSubagentEntryStore,
  } = useSidebarNavigation({
    view, workspaceLayout, ownHost, agentWorkspace, onNavigate: archiveNavigation.leave, activeAgentKey, hasFocusedSubagentTab, workspaceProject, movedPins: filtering ? EMPTY_KEYS : movedPins,
    activePath, fullBlocks: presented,
    focusedSubagentParentKey, focusedSubagentEntryKey,
  });

  const p = useStablePalette(view.theme.colors);
  const terminalInTree = useCallback((workspaceKey: string) => workspaceRefs.has(workspaceKey), [workspaceRefs]);

  // Derived per-key stores for collapse/pin state so toggling any single item notifies only that
  // item and never changes `ctx` identity.
  const projectOpenSource = useMemo(() => ({ state: collapse.state, rootOf }), [collapse.state, rootOf]);
  const projectOpenStore = useDerivedKeyedStore(projectOpenSource, (src, projectKey) =>
    isProjectExplicitlyOpen(src.rootOf(projectKey), src.state),
  );
  const nodeOpenSource = useMemo(
    () => ({ state: collapse.state, defaultCollapseSubagents: !filtering && settings.defaultCollapseSubagents }),
    [collapse.state, settings.defaultCollapseSubagents, filtering],
  );
  const nodeOpenStore = useDerivedKeyedStore(nodeOpenSource, (src, nodeKey) =>
    isNodeExplicitlyOpen(nodeKey, true, src.state, src.defaultCollapseSubagents),
  );
  const projectPinnedStore = useDerivedKeyedStore(projectOpenSource, (src, projectKey) =>
    isProjectPinnedIn(src.state, src.rootOf(projectKey)),
  );
  const groupOpenStore = useDerivedKeyedStore(collapse.state, (state, key) => isGroupOpenIn(key, state));
  const levelPinnedStore = useDerivedKeyedStore(rowPins, (map, key) => map.has(key));
  const topPinnedStore = useDerivedKeyedStore(topPinSet, (set, key) => set.has(key));

  // Kept outside React state: paging one list re-renders only the copies of that row.
  const listPages = useMemo(() => {
    const store = createKeyedStore<number>();
    return { store, set: (key: string, value: number) => { if (key) store.setMap(new Map(store.current()).set(key, value)); } };
  }, []);

  const actions = useRowActions({
    hostLabel, projectsGroup: projectsGroupOf, isChatProject, rootGroup, toggleProject,
    toggleNode: collapse.toggleNode, toggleGroup: collapse.toggleGroup, setPins: collapse.setPins,
    toggleProjectPin, moveItem: channels.moveItem, canMoveItem: channels.canMove, itemPlace, dragMove, dragEnd,
  });
  const toggleHost = useMemo(() => guard((host: string) => actions.toggleGroup(hostFoldKey(host))), [guard, actions]);
  const ctx = useRowContext({
    ...actions,
    beginNavigation,
    openWorkspaceRow,
    resumeWorkspace,
    openWorkspaceTab,
    closeWorkspaceTab,
    workspaceTabs, focusedTerminal,
    archiveGuard,
    openAgentRow,
    hasOpenProviderSubagent,
    ownHost,
    workspaceLayout,
    activeRow: activeRowStore,
    activeWorkspaceProject: activeWorkspaceProjectStore,
    activeProjectRoot: activeProjectRootStore,
    runningProjectRoots: runningProjectRootsStore,
    activeNodeChild: activeNodeChildStore,
    activeSubagent: activeSubagentStore,
    focusedSubagentEntry: focusedSubagentEntryStore,
    dragItems: dragItemsStore,
    lanes: lanesStore,
    branchesBelow: branchesBelowStore,
    p,
    g,
    settings,
    compact: view.layout.compact,
    workspaceRefs,
    projectRefs,
    agentRefs,
    agentProviders,
    agentWorkspace,
    workspaceProject,
    workspaceTerminals: terminalsStore,
    descendantSummary: summaryStore,
    linkedActivity: linkedStore,
    displaySummary,
    projectActivity: projectActivityStore,
    workspaceActivity,
    backgroundWorkAgents: backgroundWorkAgentsStore,
    agentBuckets,
    fullNodes,
    agentClosed,
    archiveStore,
    agentDetails, schedules, times,
    choosePinGroup,
    worktrees: worktreesStore,
    retitleAvailable,
    subagents,
    projectOpen: projectOpenStore,
    nodeOpen: nodeOpenStore,
    groupOpen: groupOpenStore,
    levelPinned: levelPinnedStore,
    topPinned: topPinnedStore,
    projectPinned: projectPinnedStore,
    mainChats: mainChatStore,
    setMainChat,
    separateWorkspaceInfo,
    setWorkspaceChats,
    legacyPins,
    projectPartitions: projectPartitionsStore,
    groupCaps: groupCapsStore,
    closedPartitions: closedStore,
    archiveClosedRows,
    focusSession,
    focusedKey,
    expandGroupBatch,
    expandGroupAll,
    collapseGroupBatch,
    listPages: listPages.store,
    setListPage: listPages.set,
    openContextMenu,
    canDragProjects,
    canDragSessions,
    filtering,
    projectIndex: projectIndexStore,
    register,
    pressed,
    guard,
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
  });

  // Only placement changes. Folds, pages and groups stay with the node keys shared by both copies.
  // Checkout lanes join neighbouring rows of a project, so a pin root draws its own bar and badge.
  // Top pins align with the outermost headings. Named groups add their own inset.
  const pinnedCtx: Ctx = useMemo(
    () => ({
      ...ctx,
      g: pinnedGeometry(ctx.g),
      pinnedScope: true,
      lanes: EMPTY_KEYED_STORE,
      // A mirror would register the same child twice. The normal project copy owns drags there.
      ...(ctx.settings.pinnedLeaveProject ? {} : {
        dragItems: EMPTY_KEYED_STORE, canDragSessions: false, register: () => {}, pressed: () => {},
      }),
      setRowDescriptor: setPinDescriptor,
    }),
    [ctx, setPinDescriptor],
  );
  const headerHosts = useMemo(
    () => hosts.map((h) => ({ id: h.serverId, label: h.label || h.serverId, icon: settings.hostIcons[h.serverId] })),
    [hosts, settings.hostIcons],
  );

  // Filtered and folded lists do not contain the full sibling sets needed for editing.
  const inactiveByProject = useMemo(() => {
    if (viewPage !== "order" && viewPage !== "idle") return null;
    const result = new Map<string, readonly TreeNode[]>();
    for (const block of forest) result.set(block.projectKey, partitionWorkspaceRoots(block, grouping).inactive);
    return result;
  }, [viewPage, forest, grouping]);
  const activeProjectKey = workspaceProject.get(view.active.workspace?.key ?? "");
  const orderData = useMemo<OrderEditorData | undefined>(() => {
    if (!editing) return undefined;
    const pinItems = [...pinLayout.sections.flatMap((section) => section.members), ...pinLayout.loose];
    return {
      forest: rowForest, originalTree: unpinned, baseOrder, rootOf, rootGroup, nodeOrders, hostOf, hostLabel, movedPins,
      levelPinOrder: rowPins, levelPins: savedCollapse.state.levelPins, isChatPin, pinnedProjects,
      searchIndex, activeProjectKey, hostIcons: settings.hostIcons,
      defaultProjectOrder: savedOrder.length
        ? unsavedLast(displayedOrder(allBlocks.map((b) => rootOf(b.projectKey)), []), (k) => k, chatOrderKeys, []) : undefined,
      inactiveKeys: (key) => inactiveByProject?.get(key)?.map(node => node.key),
      rootSlots,
      regularRows: (key) => closedStore.get(key)?.regular,
      hosts: hostSections ? {
        ids: hostIds, pinned: pinnedHosts, saved: order.hosts,
        defaults: order.hosts.length ? hosts.map((h) => h.serverId) : undefined,
      } : undefined,
      pins: settings.showPinnedSection ? {
        groups: savedCollapse.state.pinGroups ?? [],
        members: new Map(pinLayout.sections.map((section) => [section.group.id, section.members.map((item) => item.key)])),
        loose: loosePins,
      } : undefined,
      pinNodes: new Map(pinItems.map((item) => [item.key, item.node.key])),
      setPinGroups: savedCollapse.setPinGroups, setTopPinOrder: savedCollapse.setTopPinOrder,
      setHostPins: savedCollapse.setHostPins, setProjectPins: savedCollapse.setProjectPins,
      setLevelPins: savedCollapse.setLevelPins,
    };
  }, [editing, rowForest, unpinned, rootSlots, closedStore, baseOrder, rootOf, rootGroup, nodeOrders, hostOf, hostLabel, movedPins, rowPins,
    isChatPin, pinnedProjects, searchIndex, activeProjectKey, settings.hostIcons, settings.showPinnedSection, savedOrder, allBlocks,
    chatOrderKeys, inactiveByProject, hostSections, hostIds, pinnedHosts, order.hosts, hosts, pinLayout, loosePins,
    savedCollapse.state.levelPins, savedCollapse.state.pinGroups, savedCollapse.setPinGroups, savedCollapse.setTopPinOrder,
    savedCollapse.setHostPins, savedCollapse.setProjectPins, savedCollapse.setLevelPins]);
  const affected = useMemo(() => activityPreview(viewPage, {
    inactiveByProject, topPinSet, workspaceProject, searchIndex, agentDay, backgroundWorkMap,
  }), [viewPage, inactiveByProject, topPinSet, workspaceProject, searchIndex, agentDay, backgroundWorkMap]);
  const sidebarViewRef = useRef(sidebarView);
  sidebarViewRef.current = sidebarView;
  const openSettingsRef = useRef(openSettings);
  openSettingsRef.current = openSettings;
  const handleOpenSettings = useCallback(() => {
    const open = openSettingsRef.current;
    if (!open) return;
    const current = beginNavigation();
    if (current.layout.compact) current.dismiss();
    open("tree-sidebar-settings");
  }, [beginNavigation]);
  const handleFocusSearch = useCallback(() => {
    if (sidebarViewRef.current && !sidebarViewRef.current.isActive("tree-sidebar")) return;
    scrollRef.current?.scrollTo({ y: 0, animated: false });
    setViewPage(null);
    headerFocusRef.current?.();
  }, []);
  useActionHandler("focus-search", handleFocusSearch);

  const compact = view.layout.compact;
  return (
    <SidebarVisible.Provider value={visible}>
    <View style={{ flex: 1 }}>
    {settings.showSessionTime ? <SessionTimeBridge owners={agentWorkspace} status={agentStatus} store={times} /> : null}
    {visible && <HeartbeatBridge enabled={settings.showRunningItems} work={backgroundWorkMap} refs={agentRefs}
      online={onlineHostsSet} blocks={activityBlocks} store={schedules} />}
    <LiveWorkspaceBridge enabled={visible} ownHost={ownHost} refs={workspaceRefs} openPanels={openTabWorkspaceKeys}
      lookup={lookup} onBrowsers={onBrowsers} />
    {visible && <TerminalIndexWatcher inTree={terminalInTree} store={terminalsStore} onChange={onTerminals} />}
    <WorktreeBridge
      enabled={visible}
      cwds={ownHostCwds}
      ownHost={ownHost}
      entityCwds={ownEntityCwds}
      activeTurns={activeTurns}
      activeAgent={activeAgentKey}
      activeWorkspace={view.active.workspace?.key ?? null}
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
    <View style={{ flex: 1 }}>
    <View ref={frameRef} style={{ flex: 1 }} {...(compact ? undefined : listResponder)}>
    <ScrollView
      ref={scrollRef}
      style={{ flex: 1 }}
      stickyHeaderIndices={
        Platform.OS !== "web" && !filtersPinned && (filtering || settings.searchBarSurface === "glass")
          ? [0]
          : undefined
      }
      // No text selection: a drag that starts on selected text becomes the browser's own drag of
      // that text, and the pointer events this list needs stop coming.
      // userSelect is a web style React Native's types leave out of ViewStyle.
      contentContainerStyle={{ paddingHorizontal: 8, paddingTop: 0, paddingBottom: 12, userSelect: "none" } as ViewStyle}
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
      <SidebarHeader
          key={focusedKey ?? "all"}
          focused={focused}
          filter={filter}
          onChangeFilter={handleChangeFilter}
          onCommitQuery={handleCommitQuery}
          clearToken={filterResetToken}
          matchedWorkspaces={filteredTree.workspaceCount}
          matchedChats={filteredTree.chatCount}
          settings={settings}
          onPatch={patchMany}
          viewPage={viewPage}
          onViewPage={setViewPage}
          counts={facetCounts}
          orderData={orderData}
          affected={affected}
          hasProjects={projectScope.length > 0}
          allProjectsCollapsed={allProjectsCollapsed}
          onToggleAllProjects={handleToggleAllProjects}
          onOpenSettings={openSettings ? handleOpenSettings : undefined}
          availableProviders={searchIndex.availableProviders}
          hosts={headerHosts}
          compact={compact}
          p={p}
          g={g}
          focusRef={headerFocusRef}
          onSearchFocusChange={handleSearchFocusChange}
          filtersPinned={filtersPinned}
          onTogglePin={toggleFilterPin}
          onFilterVisible={setFilterPopoverOpen}
      />
      {!filtering && !focused ? (
        <PinnedSection
          ctx={ctx} pinnedCtx={pinnedCtx} layout={pinLayout} activity={pinActivityStore}
          showDialog={showDialog} edit={collapse.editPinGroups}
        />
      ) : null}
      {filtering && displayBlocks.length === 0 ? (
        <SidebarFilterEmptyState p={p} />
      ) : (
        focused ? displayBlocks.flatMap((project) => project.roots.map((node) => (
          <Node key={node.key} node={node} group="focus" depth={0}
            trailContinues={EMPTY_LAST_TRAIL.continues} trailLast ctx={ctx} />
        ))) : sections.map(({ host, projects, collapsed }, i) => {
          const info = host !== null ? hosts.find((h) => h.serverId === host) : null;
          const body = (
            <>
              {host !== null ? (
                <HostSectionHeader
                  hostId={host}
                  label={info?.label || host}
                  icon={settings.hostIcons[host]}
                  online={info?.status === "online"}
                  first={i === 0}
                  open={!collapsed}
                  activity={collapsed ? foldedHostStatus(projects, projectActivityStore) : undefined}
                  onToggle={filtering ? undefined : toggleHost}
                  pinned={pinnedHostSet.has(host)}
                  onTogglePin={filtering ? undefined : toggleHostPin}
                  onMove={channels.canMove(hostBandGroup(pinnedHostSet.has(host))) ? moveHost : undefined}
                  index={hostIndexStore}
                  dragTarget={hostTargets.get(host) ?? null}
                  ctx={ctx}
                />
              ) : null}
              {!collapsed ? projects.map((project) => (
                <ProjectBlock key={project.projectKey} project={project} ctx={ctx} />
              )) : null}
              {!collapsed && showGeneralPlaceholder && host === generalHost ? (
                <GeneralPlaceholder chatDir={chatDir} openProject={openProject} p={p} g={g} />
              ) : null}
            </>
          );
          // The host header drags its whole section, as a project header drags its rows.
          const target = host !== null ? hostTargets.get(host) : undefined;
          return target ? (
            <DragItem key={host} target={target} inset={0} ctx={ctx}>{body}</DragItem>
          ) : <Fragment key={host ?? "flat"}>{body}</Fragment>;
        })
      )}
      {focused || filtering || order.hidden.length === 0 ? null : <HiddenProjects hidden={order.hidden} p={p} />}
    </ScrollView>
    </View>
    {Platform.OS === "web" ? <OverlayScrollbar scrollRef={scrollRef} p={p} /> : null}
    </View>
    {selectionActive ? (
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
    <ArchiveRecovery navigation={archiveNavigation} p={p} />
    {batch.archiveOpen ? (
      <BatchArchiveModal
        open={batch.archiveOpen}
        items={selectedItems}
        guard={archiveGuard}
        inactive={inactiveArchive}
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
