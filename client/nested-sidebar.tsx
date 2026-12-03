import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { PanResponder, ScrollView, View, type ViewStyle } from "react-native";
import {
  useAgents,
  useHosts,
  useProjects,
  useTranslation,
  useWorkspaces,
  type AgentRef,
  type PluginSidebarViewProps,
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
import { computeGeometry } from "../shared/sidebar-settings";
import { computeActivePath, latestActivityDay, parseTimestampMs, sortTreeNodesByMode } from "../shared/sidebar-logic";
import {
  PROJECT_INDICATOR_SEP,
  computeDescendantSummaries,
  computeProjectIndex,
  computeProjectPendingPermissions,
  computeProjectUrgency,
  mergeProjectUrgency,
  sameDescendantSummary,
  shareUnchanged,
  type AgentStatusEntry,
  type NodeDescendantSummary,
} from "../shared/sidebar-perf";
import { palette, worktreeBadge } from "./look";
import { agentBucket, isAgentTurnActive } from "./marks";
import { useMarkRead } from "./mark-read";
import type { Bucket } from "./look";
import { GeneralPlaceholder, useChatDir } from "./chat";
import { useRetitleAvailable } from "./retitle";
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
  reorderWorkspaces,
  rootsGroup,
  sectionByHost,
  upgradeOrder,
  type BlockLayout,
} from "../shared/project-order";
import { usePendingPermissions } from "./pending-permissions";
import { useProviderSubagents } from "./running-items";
import { useKeyedStore } from "./keyed-store";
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
import { useSidebarIndex } from "./sidebar/use-sidebar-index";
import { useSidebarCollapse, useSidebarSettingsValues } from "./sidebar/use-sidebar-prefs";
import {
  EMPTY_SELECTION,
  applyRowSelectionClick,
  flattenVisibleRowKeys,
  pruneSelection,
  toggleRowSelection,
  type SelectionModifiers,
  type SelectionState,
} from "../shared/sidebar-selection";
import { useOwnHost } from "./own-host";
import { TerminalIndexWatcher, type TerminalIndex } from "./terminal-index";
import { useWorktrees } from "./worktrees";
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
  type DragTarget,
  type Drag,
  type DropMark,
  type DragState,
  DragStateContext,
  PINNED_GROUP,
  type BranchBelow,
  type Ctx,
} from "./tree/context";
import { PinnedTreeRow } from "./tree/node";
import { HostHeader, ProjectBlock } from "./tree/project";

/** Group keys → member keys, plus a key → ref lookup. */
function index<Ref extends { key: string }>(
  groups: readonly { key: string; items: readonly Ref[] }[],
) {
  const owner = new Map<string, string | null>();
  const refs = new Map<string, Ref>();
  for (const group of groups) {
    for (const ref of group.items) {
      owner.set(ref.key, group.key === ROOT ? null : group.key);
      refs.set(ref.key, ref);
    }
  }
  return { owner, refs };
}

const visibleWorkspace = (w: PluginWorkspaceSnapshot) => !w.background && !w.archivingAt;

// "closed" only means the agent's process is down (after a daemon restart, for instance); the
// session is still there and Paseo's own sidebar keeps it. Archived agents never reach here.
const visibleAgent = (a: PluginAgentSnapshot) => !a.background;

export function NestedSidebar(view: PluginSidebarViewProps) {
  // The free chat folder is a project like the others, drawn as "General" (see `isChatProject`).
  const { settings, patch, ready, saving } = useSidebarSettingsValues();
  const chatDir = useChatDir(settings.showGeneral);
  const pendingPermissions = usePendingPermissions();
  const hasPendingPermission = useCallback(
    (ref: AgentRef) => pendingPermissions.get(ref.hostId)?.has(ref.id) ?? false,
    [pendingPermissions],
  );
  const inTree = visibleWorkspace;
  // Agents only reach the tree through their workspace, so filtering workspaces is enough.
  // Ordered lists, then the same entities grouped by each relation the tree needs.
  const workspaceOrder = useWorkspaces({ where: inTree, orderBy: ["createdAt", "desc"] });
  const agentOrder = useAgents({ where: visibleAgent, orderBy: ["createdAt", "asc"] });
  const byProject = useWorkspaces({ where: inTree, groupBy: (w) => w.project.key });
  const byCreator = useWorkspaces({
    where: inTree,
    groupBy: (w) => w.parentAgent?.key ?? ROOT,
  });
  const byWorkspace = useAgents({ where: visibleAgent, groupBy: (a) => a.workspace.key });
  const byParent = useAgents({ where: visibleAgent, groupBy: (a) => a.parentAgent?.key ?? ROOT });
  // Every project, empty ones included: a project whose sessions are all archived keeps its block.
  const projects = useProjects({ orderBy: ["displayName", "asc"] });

  const byRoot = useProjects({ groupBy: (pr) => pr.rootPath });
  const ownHost = useOwnHost();
  const agentsByCwd = useAgents({ where: visibleAgent, groupBy: (a) => a.cwd });
  const workspacesByDir = useWorkspaces({ where: inTree, groupBy: (w) => w.directory });
  const ownHostCwds = useMemo(() => {
    if (ownHost === null) return [];
    const set = new Set<string>();
    for (const group of agentsByCwd) {
      if (group.key.length > 0 && group.items.some((r) => r.hostId === ownHost)) set.add(group.key);
    }
    for (const group of workspacesByDir) {
      if (group.key.length > 0 && group.items.some((r) => r.hostId === ownHost)) set.add(group.key);
    }
    // Project roots too: a project opened on a linked worktree folder is drawn in its main project.
    for (const group of byRoot) {
      if (group.key.length > 0 && group.items.some((r) => r.hostId === ownHost)) set.add(group.key);
    }
    return [...set].sort();
  }, [ownHost, agentsByCwd, workspacesByDir, byRoot]);
  const worktrees = useWorktrees({ cwds: ownHostCwds });
  // Projects opened on a linked worktree folder, drawn inside their main checkout's project.
  const projectAlias = useMemo(() => {
    const roots: ProjectRoot[] = [];
    for (const group of byRoot) for (const ref of group.items) roots.push({ key: ref.key, hostId: ref.hostId, rootPath: group.key });
    return worktreeProjectAliases(roots, (hostId, rootPath) => worktrees.get(worktreeKey(hostId, rootPath))?.mainWorktreePath ?? null);
  }, [byRoot, worktrees]);

  const { tree, workspaceRefs, agentRefs, agentWorkspace, workspaceProject } = useMemo(() => {
    const project = index(byProject);
    const creator = index(byCreator);
    const workspace = index(byWorkspace);
    const parent = index(byParent);
    const agentWorkspace = new Map<string, string>();
    for (const [agent, ws] of workspace.owner) if (ws) agentWorkspace.set(agent, ws);
    const workspaceProject = new Map<string, string>();
    for (const [ws, pr] of project.owner) if (pr) workspaceProject.set(ws, projectAlias.get(pr) ?? pr);
    return {
      tree: buildTree({
        workspaces: workspaceOrder.map((r) => r.key),
        agents: agentOrder.map((r) => r.key),
        workspaceProject,
        workspaceParentAgent: creator.owner,
        agentWorkspace,
        agentParent: parent.owner,
        groupByWorkspace: settings.groupByWorkspace,
      }),
      workspaceRefs: project.refs,
      agentRefs: workspace.refs,
      agentWorkspace,
      workspaceProject,
    };
  }, [workspaceOrder, agentOrder, byProject, byCreator, byWorkspace, byParent, projectAlias, settings.groupByWorkspace]);

  const g = useMemo(() => computeGeometry(settings), [settings]);
  const subagents = useProviderSubagents(settings.showRunningItems);
  const countGroupWork = settings.groupByWorkspace && settings.showRunningItems;
  const providerWork = countGroupWork ? subagents.byHost : null;

  // Top-level aggregated status queries replace 7-9 per-row/per-project collection subscriptions.
  const agentsByStatus = useAgents({
    where: visibleAgent,
    groupBy: (a) => {
      const pendingPerm = hasPendingPermission(a.ref);
      const status = `${agentBucket(a, pendingPerm)}|${isAgentTurnActive(a.status) ? "1" : "0"}|${pendingPerm ? "1" : "0"}`;
      return countGroupWork ? `${status}|${a.backgroundWork.count}` : status;
    },
  });
  const { descendantSummary, projectPendingPermissions, agentStatus } = useMemo(() => {
    const statusMap = new Map<string, AgentStatusEntry>();
    for (const group of agentsByStatus) {
      const [bucket = "done", activeFlag = "0", permFlag = "0", background = "0"] = String(group.key).split("|");
      const entry: AgentStatusEntry = {
        bucket: bucket as Bucket,
        activeTurn: activeFlag === "1",
        pendingPermission: permFlag === "1",
      };
      for (const ref of group.items) {
        const items = providerWork?.get(ref.hostId)?.get(ref.id);
        const total = (items?.size ?? 0) + Number(background);
        if (total > 0) {
          let failed = 0;
          for (const item of items?.values() ?? []) if (item.status === "failed") failed += 1;
          // Background snapshots expose a count but do not distinguish waiting heartbeats.
          const running = (items?.size ?? 0) - failed;
          statusMap.set(ref.key, { ...entry, work: { total, running, failed } });
        } else {
          statusMap.set(ref.key, entry);
        }
      }
    }
    const summary = computeDescendantSummaries(tree, statusMap);
    const pendingProjects = computeProjectPendingPermissions(tree, summary, statusMap);
    return { descendantSummary: summary, projectPendingPermissions: pendingProjects, agentStatus: statusMap };
  }, [tree, agentsByStatus, providerWork]);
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

  // Terminals and scripts are not rows: the row that carries their workspace counts them. Only
  // workspaces in the tree count; the watcher re-renders the sidebar only when a chip would change.
  const [workspaceTerminals, setWorkspaceTerminals] = useState<TerminalIndex>(() => new Map());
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
  const backgroundWorkAgentKeys = useMemo(
    () => new Set(bgWorkAgents.map((r) => r.key)),
    [bgWorkAgents],
  );

  const retitleAvailable = useRetitleAvailable();
  const rowWorktrees = useMemo(() => {
    const map = new Map<string, string>();
    const add = (groups: readonly { key: string; items: readonly { key: string; hostId: string }[] }[]) => {
      for (const group of groups) {
        for (const ref of group.items) {
          const info = worktrees.get(worktreeKey(ref.hostId, group.key));
          if (info && worktreeBadge(info)) map.set(ref.key, checkoutKey(ref.hostId, info));
        }
      }
    };
    if (!settings.groupByWorkspace) add(agentsByCwd);
    add(workspacesByDir);
    return map;
  }, [agentsByCwd, workspacesByDir, worktrees, settings.groupByWorkspace]);
  const rowWorktree = useCallback((nodeKey: string) => rowWorktrees.get(nodeKey) ?? null, [rowWorktrees]);
  // Every row's branch, badge or not (the main checkout on its default branch counts too), for the
  // nested-branch summary. Keyed like the badge's checkout, so one worktree and branch is one entry.
  const rowBranches = useMemo(() => {
    const map = new Map<string, { key: string; label: string; worktreePath: string | null }>();
    const add = (groups: readonly { key: string; items: readonly { key: string; hostId: string }[] }[]) => {
      for (const group of groups) {
        for (const ref of group.items) {
          const info = worktrees.get(worktreeKey(ref.hostId, group.key));
          if (!info) continue;
          const label = info.detached ? (info.head ?? "HEAD") : (info.branch ?? info.head ?? "HEAD");
          map.set(ref.key, { key: checkoutKey(ref.hostId, info), label, worktreePath: info.isMain ? null : info.worktreePath });
        }
      }
    };
    add(agentsByCwd);
    add(workspacesByDir);
    return map;
  }, [agentsByCwd, workspacesByDir, worktrees]);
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
  // Agents by the day of their last activity, for the "Inactive" groups: a coarse key, so streaming
  // does not re-render. Only General's agents unless the setting covers every project.
  const olderScope = settings.olderSessions;
  const whereDated = useCallback(
    (a: PluginAgentSnapshot) => visibleAgent(a) && (settings.groupByWorkspace || olderScope === "all" || (chatDir !== null && a.cwd === chatDir)),
    [olderScope, chatDir, settings.groupByWorkspace],
  );
  const agentDays = useAgents({
    where: olderScope === "off" ? NEVER : whereDated,
    groupBy: (a) => String(Math.floor((parseTimestampMs(a.lastActivityAt || a.createdAt) || (settings.groupByWorkspace ? Infinity : 0)) / DAY_MS)),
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
  const grouped = settings.groupByWorkspace;
  const rootGroup = useCallback((projectKey: string) => rootsGroup(rootOf(projectKey), grouped), [rootOf, grouped]);
  const nodeOrders = useCallback(
    (projectKey: string) => grouped
      ? order.nodes
      : nodesFor(order.nodes, rootGroup(projectKey), rootsGroup(projectRoot.get(projectKey)?.root ?? projectKey)),
    [grouped, order.nodes, rootGroup, projectRoot],
  );

  const collapse = useSidebarCollapse(settings.defaultCollapseSubagents, settings.groupByWorkspace ? workspaceRefs : null);
  const [contextMenu, setContextMenu] = useState<ContextMenuState | null>(null);
  const canDragSessions = settings.sortMode === "manual";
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
    // Projects follow saved manual order, new ones after it; sessions inside each project follow `settings.sortMode`.
    const ordered = unsavedLast(applyOrder(shown, savedOrder, (b) => rootOf(b.projectKey), "last"), (b) => rootOf(b.projectKey), chatOrderKeys, savedOrder).map((b) => ({
      ...b,
      roots:
        settings.sortMode === "manual"
          ? orderTree(b.roots, rootGroup(b.projectKey), nodeOrders(b.projectKey), grouped)
          : sortTreeNodesByMode(b.roots, settings.sortMode, nodeMeta),
    })).map((b) => ({ ...b, roots: hoistLevelPins(b.roots, levelPinOrder, settings.sortMode === "manual") }));
    if (!hostSections) return ordered;
    // Hosts in the app's order, a host it no longer lists last; projects keep their order inside.
    return sectionByHost(ordered, (b) => hostOf(b.projectKey), hosts.map((h) => h.serverId));
  }, [allBlocks, projectRefs, hiddenKeys, savedOrder, rootOf, rootGroup, nodeOrders, grouped, hostSections, hosts, hostOf, settings.sortMode, nodeMeta, levelPinOrder, chatOrderKeys, settings.showGeneral, isChatProject]);

  // A project's top row pinned to the pinned section is drawn only there (with its nested rows);
  // nested rows stay under their parent, where the lineage is. `fullBlocks` keeps every row for the
  // pinned section, branch summaries, selection and the active path.
  const isPinnedWorkspace = useCallback((w: PluginWorkspaceSnapshot) => inTree(w) && w.pinnedAt !== null, [inTree]);
  const pinnedWorkspaces = useWorkspaces({ where: settings.showPinnedSection && settings.pinnedLeaveProject ? isPinnedWorkspace : NEVER });
  const topPinnedWorkspaceKeys = useMemo(() => new Set(pinnedWorkspaces.map((r) => r.key)), [pinnedWorkspaces]);
  const blocks = useMemo(() => {
    const agents = settings.showPinnedSection && settings.pinnedLeaveProject ? topPinSet : EMPTY_KEYS;
    if (agents.size === 0 && topPinnedWorkspaceKeys.size === 0) return fullBlocks;
    const moved = (node: TreeNode) =>
      node.kind === "workspace" ? topPinnedWorkspaceKeys.has(node.key) || (node.agentKey !== null && agents.has(node.agentKey)) : agents.has(node.key);
    return fullBlocks.map((b) => {
      const roots = b.roots.filter((node) => !moved(node));
      return roots.length === b.roots.length ? b : { ...b, roots, movedOut: b.roots.length - roots.length };
    });
  }, [fullBlocks, topPinSet, topPinnedWorkspaceKeys, settings.showPinnedSection, settings.pinnedLeaveProject]);

  // Top-level rows where nothing, the row's own agent or any below it, was active for the set days.
  const olderRoots = useMemo(() => {
    const keys = new Set<string>();
    if (olderScope === "off" || agentDay.size === 0) return keys;
    const cutoff = Math.floor(Date.now() / DAY_MS) - settings.olderAfterDays;
    for (const block of fullBlocks) {
      if (olderScope === "general" && !isChatProject(block.projectKey)) continue;
      for (const node of block.roots) {
        if (settings.groupByWorkspace && descendantSummary.get(node.key)?.hasActiveDescendants) continue;
        if (latestActivityDay(node, agentDay) < cutoff) keys.add(node.key);
      }
    }
    return keys;
  }, [olderScope, agentDay, fullBlocks, isChatProject, settings.olderAfterDays, settings.groupByWorkspace, descendantSummary]);
  const isOlderRoot = useCallback((key: string) => olderRoots.has(key), [olderRoots]);

  const activePath = useMemo(
    () => computeActivePath(fullBlocks, view.active.workspace?.key ?? null, view.active.agent?.key ?? null),
    [fullBlocks, view.active.workspace?.key, view.active.agent?.key],
  );

  const [reordering, setReordering] = useState(false);
  // A project moves among its own host's projects: a place in another host's section would not show.
  const sectionOf = useCallback(
    (key: string) => blocks.filter((b) => hostOf(b.projectKey) === hostOf(key)),
    [blocks, hostOf],
  );
  const projectIndex = useMemo(() => computeProjectIndex(blocks, hostOf), [blocks, hostOf]);
  const moveProject = useCallback(
    (key: string, delta: -1 | 1) => {
      const shown = sectionOf(key).map((b) => rootOf(b.projectKey));
      const host = hostOf(key);
      order.save(reorderSection(baseOrder, move(shown, sectionSaved(baseOrder, host), rootOf(key), delta), host, hiddenRoots));
    },
    [sectionOf, hostOf, order, baseOrder, rootOf, hiddenRoots],
  );
  const saveWorkspaceOrder = useCallback(
    (projectKey: string, keys: readonly string[]) => {
      if (!grouped || !canDragSessions) return;
      const project = allBlocks.find((block) => block.projectKey === projectKey);
      if (!project) return;
      const group = rootGroup(projectKey);
      const next = reorderWorkspaces(project.roots, order.nodes[group] ?? [], keys);
      order.saveNodes(group, next);
    },
    [grouped, canDragSessions, allBlocks, rootGroup, order],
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
  const pressed = useCallback(
    (target: DragTarget) => {
      pressedRef.current = target;
      if (!compactRef.current) measureGroup(target.group);
    },
    [measureGroup],
  );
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
      } else if (target.workspaceProject !== undefined) {
        saveWorkspaceOrder(target.workspaceProject, placeAt(shown, [], target.key, land.at));
      } else {
        // Only the children shown now: archived sessions do not come back, so they need no place.
        order.saveNodes(target.group, placeAt(shown, [], target.key, land.at));
      }
    },
    [landing, hostOf, order, baseOrder, rootOf, hiddenRoots, saveWorkspaceOrder, stopTimer],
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
            return isProject || canDragSessionsRef.current;
          }
          return false;
        },
        onPanResponderGrant: (e) => {
          lastY.current = e.nativeEvent.pageY;
          if (pressedRef.current) stepRef.current(pressedRef.current);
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
  const openContextMenu = useCallback(
    (title: string, x: number, y: number, items: readonly ContextMenuItem[]) => {
      setContextMenu({ title, x, y, items });
    },
    [],
  );

  // Opening a session counts as seeing its failed sub-agents.
  const activeAgentRef = view.active.agent ?? null;
  const acknowledge = subagents.acknowledge;
  useEffect(() => {
    if (activeAgentRef) acknowledge(activeAgentRef);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeAgentRef?.key, subagents.byHost]);

  const lanes = useMemo(() => {
    const collapsedNodes = new Set<string>();
    const collectCollapsed = (nodes: readonly TreeNode[]) => {
      for (const node of nodes) {
        if ((node.children.length > 0 || (node.kind === "workspace" && node.pointers?.length)) && !collapse.isNodeOpen(node.key, true)) {
          collapsedNodes.add(node.key);
        }
        collectCollapsed(node.children);
      }
    };
    const all = new Map<string, Lane>();
    for (const block of blocks) {
      if (!isProjectOpen(block.projectKey)) continue;
      collectCollapsed(block.roots);
      for (const [key, lane] of checkoutLanes(block.roots, collapsedNodes, rowWorktree)) all.set(key, lane);
    }
    return all;
  }, [blocks, isProjectOpen, collapse, rowWorktree]);
  const lane = useCallback((nodeKey: string) => lanes.get(nodeKey) ?? null, [lanes]);
  const summaries = useMemo(() => {
    const byKey = new Map<string, { label: string; worktreePath: string | null }>();
    for (const b of rowBranches.values()) byKey.set(b.key, b);
    const all = new Map<string, BranchBelow[]>();
    for (const block of fullBlocks) {
      for (const [node, counts] of branchesBelow(block.roots, (key) => rowBranches.get(key)?.key ?? null)) {
        all.set(node, counts.map(({ key, count }) => ({ ...byKey.get(key)!, count })));
      }
    }
    return all;
  }, [fullBlocks, rowBranches]);
  const branchesBelowOf = useCallback((nodeKey: string) => summaries.get(nodeKey) ?? null, [summaries]);

  const { t: te } = useTranslation(extText);
  const [selection, setSelection] = useState<SelectionState>(EMPTY_SELECTION);
  const selectionRef = useRef(selection);
  selectionRef.current = selection;
  const rowDescriptorsRef = useRef(new Map<string, SelectedRowDescriptor>());
  const [descriptorTick, setDescriptorTick] = useState(0);

  const visibleRowKeys = useMemo(
    () =>
      reordering
        ? []
        : flattenVisibleRowKeys(
            blocks,
            isProjectOpen,
            collapse.isNodeOpen,
            activePath,
            settings.keepActiveVisibleWhenCollapsed,
          ),
    [reordering, blocks, isProjectOpen, collapse.isNodeOpen, activePath, settings.keepActiveVisibleWhenCollapsed],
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

  useEffect(() => {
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
    setSelection(EMPTY_SELECTION);
  }, []);

  const removeSelectedKeys = useCallback((keys: readonly string[]) => {
    if (keys.length === 0) return;
    const drop = new Set(keys);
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
    setSelection({
      selected: new Set(keys),
      anchor: keys[0] ?? null,
      mode: selectionRef.current.mode,
    });
  }, []);

  const handleRowSelect = useCallback((key: string, modifiers: SelectionModifiers): boolean => {
    const { next, shouldOpen } = applyRowSelectionClick(
      selectionRef.current,
      key,
      visibleRowKeysRef.current,
      modifiers,
    );
    selectionRef.current = next;
    setSelection(next);
    return shouldOpen;
  }, []);

  const toggleSelectRow = useCallback((key: string, enterMode = false) => {
    setSelection((prev) => {
      const next = toggleRowSelection(prev, key, enterMode);
      selectionRef.current = next;
      return next;
    });
  }, []);

  const isSelected = useCallback((key: string) => selection.selected.has(key), [selection.selected]);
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
    setTopPinned: collapse.setTopPinned,
    clearSelection,
    removeKeys: removeSelectedKeys,
  });

  const { unreadUnder, unreadInProject, markRead } = useMarkRead(fullBlocks, agentRefs);

  // Archiving a whole group: select its rows, wait until each has drawn and registered what
  // archiving it takes, then open the batch dialog. Cancelling it drops the selection again.
  const [groupArchive, setGroupArchive] = useState<readonly string[] | null>(null);
  const groupArchiveOpen = useRef(false);
  const archiveRows = useCallback((keys: readonly string[]) => {
    if (keys.length === 0) return;
    const next: SelectionState = { selected: new Set(keys), anchor: keys[0] ?? null, mode: true };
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

  const openBatchContextMenu = useCallback(
    (x: number, y: number) => {
      const count = selectionRef.current.selected.size;
      if (count === 0) return;
      openContextMenu(te("batchMenuTitle", { n: count }), x, y, batch.buildBatchMenuItems());
    },
    [openContextMenu, te, batch],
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
    setReordering(true);
  }, [clearSelection]);
  const closeContextMenu = useCallback(() => setContextMenu(null), []);
  const dragState = useMemo<DragState>(
    () => ({ drag, dropMark }),
    [drag, dropMark],
  );

  const p = useMemo(() => palette(view.theme.colors), [view.theme]);
  const selectedCount = selection.selected.size;
  const terminalInTree = useCallback((workspaceKey: string) => workspaceRefs.has(workspaceKey), [workspaceRefs]);

  // A jump to a row: the project opens, the row lights up for a moment and scrolls into view.
  const [flashKey, setFlashKey] = useState<string | null>(null);
  const flashTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => {
    if (flashTimer.current) clearTimeout(flashTimer.current);
  }, []);
  const reveal = useCallback(
    (projectKey: string, rowKey: string) => {
      if (!isProjectOpen(projectKey)) toggleProject(projectKey);
      if (settings.groupByWorkspace && olderRoots.has(rowKey)) {
        const inactiveKey = `idle:${projectKey}`;
        if (!collapse.isGroupOpen(inactiveKey)) collapse.toggleGroup(inactiveKey);
      }
      setFlashKey(rowKey);
      if (flashTimer.current) clearTimeout(flashTimer.current);
      flashTimer.current = setTimeout(() => setFlashKey(null), FLASH_MS);
    },
    [isProjectOpen, toggleProject, settings.groupByWorkspace, olderRoots, collapse],
  );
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
      view,
      hostLabel,
      lane,
      branchesBelow: branchesBelowOf,
      projectsGroup: projectsGroupOf,
      p,
      g,
      settings,
      toggleWorkspaceGrouping: ready && !saving
        ? () => { void patch("groupByWorkspace", !settings.groupByWorkspace); }
        : null,
      activePath,
      compact: view.layout.compact,
      workspaceRefs,
      projectRefs,
      agentRefs,
      agentWorkspace,
      workspaceProject,
      workspaceTerminals,
      descendantSummary: summaryStore,
      projectPendingPermissions: pendingStore,
      projectUrgent: urgentStore,
      backgroundWorkAgentKeys,
      worktrees,
      retitleAvailable,
      hasPendingPermission,
      subagents,
      isProjectOpen,
      isNodeOpen: collapse.isNodeOpen,
      toggleProject,
      toggleNode: collapse.toggleNode,
      isGroupOpen: collapse.isGroupOpen,
      toggleGroup: collapse.toggleGroup,
      isLevelPinned,
      toggleLevelPin: collapse.toggleLevelPin,
      isTopPinned,
      setTopPinned: collapse.setTopPinned,
      isChatProject,
      isOlderRoot,
      flashKey,
      reveal,
      scrollToRow,
      openContextMenu,
      canDragSessions,
      reordering,
      startReorder,
      moveProject,
      projectIndex,
      dragMove,
      dragEnd,
      register,
      pressed,
      guard,
      rootGroup,
      saveWorkspaceOrder,
      selectionActive,
      pinnedScope: false,
      selectedCount,
      isSelected,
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
      view,
      hostLabel,
      lane,
      branchesBelowOf,
      projectsGroupOf,
      p,
      g,
      settings,
      patch,
      ready,
      saving,
      activePath,
      workspaceRefs,
      projectRefs,
      agentRefs,
      agentWorkspace,
      workspaceProject,
      workspaceTerminals,
      summaryStore,
      pendingStore,
      urgentStore,
      backgroundWorkAgentKeys,
      worktrees,
      retitleAvailable,
      hasPendingPermission,
      subagents,
      isProjectOpen,
      collapse.isNodeOpen,
      toggleProject,
      collapse.toggleNode,
      collapse.isGroupOpen,
      collapse.toggleGroup,
      isLevelPinned,
      collapse.toggleLevelPin,
      isTopPinned,
      collapse.setTopPinned,
      isChatProject,
      isOlderRoot,
      flashKey,
      reveal,
      scrollToRow,
      openContextMenu,
      canDragSessions,
      reordering,
      startReorder,
      moveProject,
      projectIndex,
      dragMove,
      dragEnd,
      register,
      pressed,
      guard,
      rootGroup,
      saveWorkspaceOrder,
      selectionActive,
      selectedCount,
      isSelected,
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
      lane: () => null,
      isNodeOpen: (key: string, hasChildren: boolean) =>
        ctx.settings.groupByWorkspace && ctx.workspaceRefs.has(key)
          ? ctx.isNodeOpen(key, hasChildren)
          : ctx.isGroupOpen(`pin:${key}`),
      toggleNode: (key: string, hasChildren: boolean) => {
        if (ctx.settings.groupByWorkspace && ctx.workspaceRefs.has(key)) ctx.toggleNode(key, hasChildren);
        else ctx.toggleGroup(`pin:${key}`);
      },
      canDragSessions: false,
      register: (target, part, node) => {
        if (target.group === PINNED_GROUP && part === "head" && ctx.settings.groupByWorkspace &&
          topPinnedWorkspaceKeys.has(target.key)) {
          ctx.register(target, part, node);
        }
      },
      pressed: () => {},
      setRowDescriptor: () => {},
      flashKey: ctx.settings.groupByWorkspace && ctx.flashKey && topPinnedWorkspaceKeys.has(ctx.flashKey) ? ctx.flashKey : null,
    };
  }, [ctx, topPinnedWorkspaceKeys]);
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

  return (
    <View style={{ flex: 1 }}>
    <TerminalIndexWatcher inTree={terminalInTree} onChange={setWorkspaceTerminals} />
    <View ref={frameRef} style={{ flex: 1 }} {...listResponder}>
    <DragStateContext.Provider value={dragState}>
    <ScrollView
      ref={scrollRef}
      style={{ flex: 1 }}
      // No text selection: a drag that starts on selected text becomes the browser's own drag of
      // that text, and the pointer events this list needs stop coming.
      // userSelect is a web style React Native's types leave out of ViewStyle.
      contentContainerStyle={{ paddingHorizontal: 8, paddingTop: 4, paddingBottom: 12, userSelect: "none" } as ViewStyle}
      scrollEventThrottle={16}
      onScroll={(e) => {
        scroll.current.y = e.nativeEvent.contentOffset.y;
      }}
      onLayout={(e) => {
        scroll.current.height = e.nativeEvent.layout.height;
      }}
      onContentSizeChange={(_w, h) => {
        scroll.current.content = h;
      }}
    >
      {reordering ? (
        <ReorderBar
          p={p}
          canReset={order.saved.length > 0}
          onReset={() => order.save([])}
          onDone={() => setReordering(false)}
        />
      ) : null}
      {!reordering ? (
        <PinnedSection
          view={view}
          p={p}
          g={g}
          settings={settings}
          resolveRootAgent={resolveRootAgent}
          hasPendingPermission={hasPendingPermission}
          onOpenContextMenu={openContextMenu}
          renderTreeRow={renderPinnedTreeRow}
          topPins={collapse.state.topPins}
          setTopPinned={collapse.setTopPinned}
        />
      ) : null}
      {blocks.map((project, i) => {
        const host = hostOf(project.projectKey);
        const first = host !== null && (i === 0 || hostOf(blocks[i - 1].projectKey) !== host);
        return (
          <Fragment key={project.projectKey}>
            {first ? <HostHeader hostId={host} first={i === 0} ctx={ctx} /> : null}
            <ProjectBlock project={project} ctx={ctx} />
          </Fragment>
        );
      })}
      {reordering || !settings.showGeneral ? null : <GeneralPlaceholder chatDir={chatDir} view={view} p={p} g={g} />}
      {reordering ? null : <HiddenProjects hidden={order.hidden} p={p} />}
    </ScrollView>
    </DragStateContext.Provider>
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
    <BatchArchiveModal
      open={batch.archiveOpen}
      items={selectedItems}
      onClose={closeBatchArchive}
      onArchivedKeys={removeSelectedKeys}
      p={p}
    />
    <BatchBroadcastModal
      open={batch.broadcastOpen}
      items={selectedItems}
      onClose={batch.closeBroadcast}
      p={p}
    />
    <ContextMenuHost
      menu={contextMenu}
      compact={view.layout.compact}
      onClose={closeContextMenu}
      p={p}
    />
    </View>
  );
}
