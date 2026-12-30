import { useCallback, useLayoutEffect, useMemo, useRef, useState, type Dispatch, type SetStateAction } from "react";
import { applyOrder, type NodeOrders } from "../../shared/project-order";
import type { buildPinLayout } from "../../shared/pin-layout";
import type { ProjectTree, TreeNode } from "../../shared/tree";
import { closedGroupKey, dispatchEnded, workspaceRows, partitionClosedSessions, protectViewedHistory, sameClosedPartition, type ClosedPartition } from "../../shared/closed-sessions";
import {
  FILTER_BATCH_CAP, capSessionNodes, computeRunningProjectRoots, isNodeUnreadForCap, isNodeUrgentForCap,
  nextSessionBatchLimit, partitionWorkspaceRoots, sameStringSet,
  type ActivePath, type CappedSessionsResult, type SidebarFilter, type WorkspaceGrouping,
} from "../../shared/sidebar-logic";
import { sameCappedSessions, sameProjectPartition, type NodeDescendantSummary } from "../../shared/sidebar-perf";
import type { SidebarSettings } from "../../shared/sidebar-settings";
import { flattenVisibleRowKeys } from "../../shared/sidebar-selection";
import { useKeyedStore } from "../keyed-store";
import type { ProjectPartition } from "../tree/context";
import { markToggle } from "../tree/reveal";
import type { SidebarCollapseController } from "./use-sidebar-prefs";

const EMPTY_RUNNING_ROOTS: ReadonlyMap<string, ReadonlySet<string>> = new Map();

/** Focus restores its own limits. New searches start on the first page at every level. */
export function useBatchLimits(
  { maxVisibleProjects, maxVisibleSessions }: SidebarSettings, search: SidebarFilter | null, focusedKey?: string,
) {
  const [limits, setBatchLimits] = useState<ReadonlyMap<string, number>>(() => new Map());
  const previous = useRef({ maxVisibleProjects, maxVisibleSessions, search, focusedKey });
  const batchLimits = useMemo(() => {
    const prev = previous.current;
    if (!limits.size || prev.focusedKey !== focusedKey) return limits;
    if (prev.search !== search) return new Map<string, number>();
    if (prev.maxVisibleProjects === maxVisibleProjects && prev.maxVisibleSessions === maxVisibleSessions) return limits;
    return new Map([...limits].filter(([key]) => key.startsWith("projects:")
      ? prev.maxVisibleProjects === maxVisibleProjects : prev.maxVisibleSessions === maxVisibleSessions));
  }, [limits, maxVisibleProjects, maxVisibleSessions, search, focusedKey]);
  useLayoutEffect(() => {
    previous.current = { maxVisibleProjects, maxVisibleSessions, search, focusedKey };
    if (batchLimits !== limits) setBatchLimits(batchLimits);
  }, [limits, batchLimits, maxVisibleProjects, maxVisibleSessions, search, focusedKey]);
  return { batchLimits, setBatchLimits, projectThreshold: search ? FILTER_BATCH_CAP : maxVisibleProjects };
}

interface VisibilityOptions {
  grouping: WorkspaceGrouping;
  displayBlocks: readonly ProjectTree[];
  nodeByKey: ReadonlyMap<string, TreeNode>;
  openTabWorkspaceKeys: ReadonlySet<string>;
  occupied: ReadonlySet<string>;
  fullBlocks: readonly ProjectTree[];
  visiblePins?: ReturnType<typeof buildPinLayout>;
  manualOrders?: NodeOrders;
  mainChats?: ReadonlyMap<string, string | null>;
  filtering: boolean;
  focused: boolean;
  settings: SidebarSettings;
  batchLimits: ReadonlyMap<string, number>;
  setBatchLimits: Dispatch<SetStateAction<ReadonlyMap<string, number>>>;
  activePath: ActivePath;
  archiveBranches: ReadonlyMap<string, Pick<NodeDescendantSummary, "totalCount" | "hasActiveDescendants">>;
  backgroundWorkMap: ReadonlyMap<string, number>;
  isProjectOpen(key: string): boolean;
  collapse: SidebarCollapseController;
}

/** Session rows and range selection consume the same partition and pagination decisions. */
export function useSessionVisibility({
  nodeByKey, openTabWorkspaceKeys, occupied, displayBlocks, fullBlocks, visiblePins, manualOrders,
  filtering, focused, settings, batchLimits, setBatchLimits,
  grouping, activePath, backgroundWorkMap, archiveBranches, isProjectOpen, collapse, mainChats,
}: VisibilityOptions) {
  const { agentStatus, descendantSummary, workspaceStatus, isLevelPinned, isTopPinned } = grouping;
  const chosen = useMemo(() => new Set(mainChats?.values()), [mainChats]);
  const closed = useMemo(() => {
    if (filtering) return new Map<string, ClosedPartition>();
    const partitions = settings.groupClosedSessions ? partitionClosedSessions(fullBlocks, {
      agentStatus, isLevelPinned, isTopPinned,
      isProtected: (node) => chosen.has(node.key) || isTopPinned(node.key) ||
        (node.kind === "agent" && (node.primary ||
          (archiveBranches.get(node.key)?.totalCount ?? 0) > (descendantSummary.get(node.key)?.totalCount ?? 0))) ||
        backgroundWorkMap.has(node.kind === "agent" ? node.key : node.agentKey ?? ""),
    }) : new Map<string, ClosedPartition>();
    return workspaceRows(fullBlocks, partitions, isLevelPinned, key => {
      if (!settings.groupClosedSessions || workspaceStatus.has(key) || occupied.has(key) || openTabWorkspaceKeys.has(key) ||
          isLevelPinned(key) || isTopPinned(key)) return false;
      const target = nodeByKey.get(key);
      return !!target && dispatchEnded(target, agentStatus, backgroundWorkMap);
    }, settings.sortMode);
  }, [settings.sortMode, nodeByKey, occupied, openTabWorkspaceKeys, workspaceStatus, fullBlocks, agentStatus,
    isLevelPinned, isTopPinned, backgroundWorkMap, archiveBranches, descendantSummary, filtering, chosen, settings.groupClosedSessions]);
  const protectedHistory = useMemo(() => protectViewedHistory(closed, activePath), [closed, activePath]);
  const closedStore = useKeyedStore(protectedHistory, sameClosedPartition);
  const projectPartitionsMap = useMemo(() => {
    const partitions = new Map<string, ProjectPartition>();
    for (const block of displayBlocks) {
      if (filtering || focused) {
        partitions.set(block.projectKey, { activeRoots: block.roots, inactive: [] });
        continue;
      }
      const { activeRoots, inactive } = partitionWorkspaceRoots(block, grouping);
      const saved = manualOrders?.[`idle:${block.projectKey}`];
      partitions.set(block.projectKey, {
        activeRoots, inactive: saved?.length ? applyOrder(inactive, saved, node => node.key, "last") : inactive,
      });
    }
    return partitions;
  }, [displayBlocks, filtering, focused, grouping, manualOrders]);
  const groupCapsMap = useMemo(() => {
    const map = new Map<string, CappedSessionsResult>();
    const threshold = filtering ? FILTER_BATCH_CAP : settings.maxVisibleSessions;
    const isActiveNode = (nodeKey: string) =>
      nodeKey === activePath.activeNodeKey || activePath.ancestorNodes.has(nodeKey);
    const isUrgentNode = (node: TreeNode) => isNodeUrgentForCap(node, agentStatus, descendantSummary, workspaceStatus);
    const isUnreadNode = (node: TreeNode) => isNodeUnreadForCap(node, agentStatus, descendantSummary);

    const cap = (groupKey: string, nodes: readonly TreeNode[]) =>
      capSessionNodes(nodes, {
        threshold,
        limit: batchLimits.get(groupKey) ?? threshold,
        isLevelPinned,
        isActive: key => isActiveNode(key) || chosen.has(key),
        isUrgent: isUrgentNode,
        isUnread: isUnreadNode,
      });

    for (const { group, members } of visiblePins?.sections ?? []) {
      if (group.collapsed) continue;
      const key = `pins:${group.id}`;
      map.set(key, cap(key, members.map((item) => item.node)));
    }
    for (const [project, { activeRoots, inactive }] of projectPartitionsMap) {
      map.set(`proj:${project}`, cap(`proj:${project}`, activeRoots));
      if (inactive.length) map.set(`inactive:${project}`, cap(`inactive:${project}`, inactive));
    }
    // A moved workspace keeps its pages under the same node keys.
    const walkChildren = (nodes: readonly TreeNode[]) => {
      for (const node of nodes) {
        if (!node.children.length) continue;
        const key = `node:${node.key}`;
        const partition = closed.get(node.key);
        map.set(key, cap(key, partition?.regular ?? node.children));
        if (partition?.closed.length) {
          const group = closedGroupKey(node.key);
          map.set(group, cap(group, partition.closed));
        }
        walkChildren(node.children);
      }
    };
    for (const block of displayBlocks) walkChildren(block.roots);
    if (visiblePins) {
      for (const { group } of visiblePins.sections) {
        const rows = map.get(`pins:${group.id}`)?.visible;
        if (rows) walkChildren(rows);
      }
      walkChildren(visiblePins.loose.map((item) => item.node));
    }
    return map;
  }, [displayBlocks, visiblePins, projectPartitionsMap, workspaceStatus, chosen, closed, filtering,
    settings.maxVisibleSessions, batchLimits, activePath, agentStatus, descendantSummary, isLevelPinned]);
  const projectPartitionsStore = useKeyedStore(projectPartitionsMap, sameProjectPartition);
  const groupCapsStore = useKeyedStore(groupCapsMap, sameCappedSessions);

  const threshold = filtering ? FILTER_BATCH_CAP : settings.maxVisibleSessions;
  const expandGroupBatchDeps = useRef({ threshold, isLevelPinned });
  expandGroupBatchDeps.current = { threshold, isLevelPinned };
  const expandGroupBatch = useCallback(
    (groupKey: string, nodes: readonly TreeNode[] | readonly ProjectTree[], visibleKeys: ReadonlySet<string>,
      projects?: { threshold: number; isLevelPinned(key: string): boolean }) => {
      markToggle();
      setBatchLimits((prev) => {
        const { threshold, isLevelPinned: pinned } = projects ?? expandGroupBatchDeps.current;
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

  const runningRootsByProject = useMemo(() => {
    if (!settings.keepRunningVisibleWhenCollapsed) return EMPTY_RUNNING_ROOTS;
    return computeRunningProjectRoots(displayBlocks, agentStatus, descendantSummary, workspaceStatus);
  }, [settings.keepRunningVisibleWhenCollapsed, displayBlocks, agentStatus, descendantSummary, workspaceStatus]);
  const runningProjectRootsStore = useKeyedStore(runningRootsByProject, sameStringSet);

  const visibleRowKeys = useMemo(() => {
    // Use the same caps as Node. A pin lists every root and shares the pages below them.
    const page = (pinned: boolean) => (key: string, nodes: readonly TreeNode[]) => {
      if (key.startsWith("proj:")) {
        if (pinned) return nodes;
        const rows = groupCapsMap.get(key)?.visible ?? nodes;
        const project = key.slice(5);
        const inactive = groupCapsMap.get(`inactive:${project}`);
        return inactive && collapse.isGroupOpen(`idle:${project}`) ? [...rows, ...inactive.visible] : rows;
      }
      const rows = groupCapsMap.get(key)?.visible ?? nodes;
      const group = closedGroupKey(key.slice(5));
      const extra = groupCapsMap.get(group);
      return extra && collapse.isGroupOpen(group) ? [...rows, ...extra.visible] : rows;
    };
    const rows = flattenVisibleRowKeys(
      displayBlocks, isProjectOpen, collapse.isNodeOpen,
      activePath, settings.keepActiveVisibleWhenCollapsed, page(false),
      settings.keepRunningVisibleWhenCollapsed ? runningRootsByProject : undefined,
    );
    if (!visiblePins) return rows;
    const roots = [
      ...visiblePins.sections.flatMap(({ group }) => groupCapsMap.get(`pins:${group.id}`)?.visible ?? []),
      ...visiblePins.loose.map((item) => item.node),
    ];
    if (!roots.length) return rows;
    const pinned = flattenVisibleRowKeys(
      [{ projectKey: "pins", roots }], () => true, collapse.isNodeOpen, activePath,
      settings.keepActiveVisibleWhenCollapsed, page(true),
    );
    return [...pinned, ...rows];
  }, [displayBlocks, visiblePins, isProjectOpen, collapse.isNodeOpen, collapse.isGroupOpen,
    activePath, settings.keepActiveVisibleWhenCollapsed, settings.keepRunningVisibleWhenCollapsed, runningRootsByProject, groupCapsMap]);
  return { projectPartitionsStore, groupCapsStore, closedStore, runningProjectRootsStore, visibleRowKeys,
    expandGroupBatch, expandGroupAll, collapseGroupBatch };
}
