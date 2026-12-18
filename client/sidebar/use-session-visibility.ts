import { useCallback, useMemo, useRef, type Dispatch, type SetStateAction } from "react";
import { applyOrder, type NodeOrders } from "../../shared/project-order";
import type { buildPinLayout } from "../../shared/pin-layout";
import type { ProjectTree, TreeNode } from "../../shared/tree";
import { closedGroupKey, dispatchEnded, workspaceRows, partitionClosedSessions, sameClosedPartition, type ClosedPartition } from "../../shared/closed-sessions";
import { capSessionNodes, isNodeUnreadForCap, isNodeUrgentForCap, nextSessionBatchLimit, type ActivePath, type CappedSessionsResult } from "../../shared/sidebar-logic";
import { sameCappedSessions, sameProjectPartition, type AgentStatusEntry, type NodeDescendantSummary } from "../../shared/sidebar-perf";
import type { Activity } from "../../shared/workspace-activity";
import type { SidebarSettings } from "../../shared/sidebar-settings";
import { flattenVisibleRowKeys } from "../../shared/sidebar-selection";
import { useKeyedStore } from "../keyed-store";
import type { ProjectPartition } from "../tree/context";
import { markToggle } from "../tree/reveal";
import type { SidebarCollapseController } from "./use-sidebar-prefs";

const FILTER_BATCH_CAP = 25;

interface VisibilityOptions {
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
  agentStatus: ReadonlyMap<string, AgentStatusEntry>;
  descendantSummary: ReadonlyMap<string, NodeDescendantSummary>;
  workspaceStatus: ReadonlyMap<string, Activity>;
  isOlderRoot(key: string): boolean;
  isLevelPinned(key: string): boolean;
  isChatProject(key: string): boolean;
  isTopPinned(key: string): boolean;
  archiveBranches: ReadonlyMap<string, Pick<NodeDescendantSummary, "totalCount" | "hasActiveDescendants">>;
  backgroundWorkMap: ReadonlyMap<string, number>;
  isProjectOpen(key: string): boolean;
  collapse: SidebarCollapseController;
}

type Visibility = Pick<VisibilityOptions, "activePath" | "agentStatus" | "descendantSummary" | "workspaceStatus"
  | "isOlderRoot" | "isLevelPinned" | "isTopPinned" | "isChatProject">;

function urgent(node: TreeNode, { workspaceStatus, agentStatus, descendantSummary }: Visibility) {
  return workspaceStatus.get(node.key)?.some((mark) => mark.bucket !== "attention") ||
    isNodeUrgentForCap(node, agentStatus, descendantSummary);
}

/** The list, inactive preview and order editor must agree even while a search hides the group. */
export function partitionWorkspaceRoots(block: ProjectTree, options: Visibility): ProjectPartition {
  const { activePath, agentStatus, descendantSummary, workspaceStatus, isOlderRoot, isLevelPinned, isTopPinned } = options;
  const inactive: TreeNode[] = [];
  const activeRoots: TreeNode[] = [];
  for (const node of block.roots) {
    const key = node.key;
    const quiet = isOlderRoot(key) && activePath.activeNodeKey !== key && !activePath.ancestorNodes.has(key)
      && !isLevelPinned(key) && !isTopPinned(key) && !urgent(node, options)
      && !isNodeUnreadForCap(node, agentStatus, descendantSummary);
    (quiet ? inactive : activeRoots).push(node);
  }
  // A native indicator can precede the workspace's conversations.
  for (const node of block.idle ?? []) {
    if (workspaceStatus.has(node.key) || isTopPinned(node.key) || isLevelPinned(node.key)
      || activePath.activeNodeKey === node.key) activeRoots.push(node);
    else if (!options.isChatProject(block.projectKey)) inactive.push(node);
  }
  return { activeRoots, inactive };
}

/** Session rows and range selection consume the same partition and pagination decisions. */
export function useSessionVisibility({
  nodeByKey, openTabWorkspaceKeys, occupied, displayBlocks, fullBlocks, visiblePins, manualOrders,
  filtering, focused, settings, batchLimits, setBatchLimits,
  activePath, agentStatus, descendantSummary, workspaceStatus, isOlderRoot, isLevelPinned, isChatProject,
  isTopPinned, backgroundWorkMap, archiveBranches, isProjectOpen, collapse, mainChats,
}: VisibilityOptions) {
  const chosen = useMemo(() => new Set(mainChats?.values()), [mainChats]);
  const closed = useMemo(() => {
    if (filtering) return new Map<string, ClosedPartition>();
    const partitions = settings.groupClosedSessions ? partitionClosedSessions(fullBlocks, {
      agentStatus, isLevelPinned, isTopPinned,
      isActive: (key) => activePath.activeNodeKey === key || activePath.ancestorNodes.has(key),
      isProtected: (node) => chosen.has(node.key) || isTopPinned(node.key) ||
        (node.kind === "agent" && (node.primary ||
          (archiveBranches.get(node.key)?.totalCount ?? 0) > (descendantSummary.get(node.key)?.totalCount ?? 0))) ||
        backgroundWorkMap.has(node.kind === "agent" ? node.key : node.agentKey ?? ""),
    }) : new Map<string, ClosedPartition>();
    return workspaceRows(fullBlocks, partitions, isLevelPinned, key => {
      if (!settings.groupClosedSessions || workspaceStatus.has(key) || occupied.has(key) || openTabWorkspaceKeys.has(key) ||
          isLevelPinned(key) || isTopPinned(key) || activePath.activeNodeKey === key || activePath.ancestorNodes.has(key)) return false;
      const target = nodeByKey.get(key);
      return !!target && dispatchEnded(target, agentStatus, backgroundWorkMap);
    });
  }, [nodeByKey, occupied, openTabWorkspaceKeys, workspaceStatus, fullBlocks, agentStatus, activePath,
    isLevelPinned, isTopPinned, backgroundWorkMap, archiveBranches, descendantSummary, filtering, chosen, settings.groupClosedSessions]);
  const closedStore = useKeyedStore(closed, sameClosedPartition);
  const { projectPartitionsMap, groupCapsMap } = useMemo(() => {
    const partitions = new Map<string, ProjectPartition>();
    const map = new Map<string, CappedSessionsResult>();
    const threshold = filtering ? FILTER_BATCH_CAP : settings.maxVisibleSessions;
    const isActiveNode = (nodeKey: string) =>
      nodeKey === activePath.activeNodeKey || activePath.ancestorNodes.has(nodeKey);
    const rules = { activePath, agentStatus, descendantSummary, workspaceStatus, isOlderRoot, isLevelPinned, isTopPinned, isChatProject };
    const isUrgentNode = (node: TreeNode) => urgent(node, rules);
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
    for (const block of displayBlocks) {
      if (filtering || focused) {
        partitions.set(block.projectKey, { activeRoots: block.roots, inactive: [] });
        map.set(`proj:${block.projectKey}`, cap(`proj:${block.projectKey}`, block.roots));
        continue;
      }
      const { inactive: older, activeRoots } = partitionWorkspaceRoots(block, rules);
      const saved = manualOrders?.[`idle:${block.projectKey}`];
      const inactive = saved?.length ? applyOrder(older, saved, (node) => node.key, "last") : older;
      partitions.set(block.projectKey, { activeRoots, inactive });
      map.set(`proj:${block.projectKey}`, cap(`proj:${block.projectKey}`, activeRoots));
      if (inactive.length > 0) {
        map.set(`inactive:${block.projectKey}`, cap(`inactive:${block.projectKey}`, inactive));
      }
    }
    // Each surface owns its pagination. Only visible pin roots need a second set of pages.
    const walkChildren = (nodes: readonly TreeNode[], pinned: boolean) => {
      for (const node of nodes) {
        if (!node.children.length) continue;
        const partition = closed.get(node.key);
        const key = `${pinned ? "pin:" : ""}node:${node.key}`;
        map.set(key, cap(key, partition?.regular ?? node.children));
        if (partition?.closed.length) {
          const group = closedGroupKey(node.key, pinned);
          map.set(group, cap(group, partition.closed));
        }
        walkChildren(node.children, pinned);
      }
    };
    for (const block of displayBlocks) walkChildren(block.roots, false);
    if (visiblePins) {
      for (const { group } of visiblePins.sections) {
        const rows = map.get(`pins:${group.id}`)?.visible;
        if (rows) walkChildren(rows, true);
      }
      walkChildren(visiblePins.loose.map((item) => item.node), true);
    }
    return { projectPartitionsMap: partitions, groupCapsMap: map };
  }, [
    displayBlocks,
    visiblePins,
    manualOrders,
    chosen,
    closed,
    focused,
    filtering,
    settings.maxVisibleSessions,
    batchLimits,
    activePath,
    agentStatus,
    descendantSummary,
    workspaceStatus,
    isOlderRoot,
    isLevelPinned,
    isTopPinned,
    isChatProject,
  ]);
  const projectPartitionsStore = useKeyedStore(projectPartitionsMap, sameProjectPartition);
  const groupCapsStore = useKeyedStore(groupCapsMap, sameCappedSessions);

  const threshold = filtering ? FILTER_BATCH_CAP : settings.maxVisibleSessions;
  const expandGroupBatchDeps = useRef({ threshold, isLevelPinned });
  expandGroupBatchDeps.current = { threshold, isLevelPinned };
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

  const visibleRowKeys = useMemo(() => {
    // Use the same caps as Node, including the independent "closed" pages under a pin.
    const page = (pinned: boolean) => (key: string, nodes: readonly TreeNode[]) => {
      if (key.startsWith("proj:")) {
        if (pinned) return nodes;
        const rows = groupCapsMap.get(key)?.visible ?? nodes;
        const project = key.slice(5);
        const inactive = groupCapsMap.get(`inactive:${project}`);
        return inactive && collapse.isGroupOpen(`idle:${project}`) ? [...rows, ...inactive.visible] : rows;
      }
      const rows = groupCapsMap.get(pinned ? `pin:${key}` : key)?.visible ?? nodes;
      const group = closedGroupKey(key.slice(5), pinned);
      const extra = groupCapsMap.get(group);
      return extra && collapse.isGroupOpen(group) ? [...rows, ...extra.visible] : rows;
    };
    const rows = flattenVisibleRowKeys(
      displayBlocks, isProjectOpen, collapse.isNodeOpen,
      activePath, settings.keepActiveVisibleWhenCollapsed, page(false),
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
    return [...new Set([...pinned, ...rows])];
  }, [displayBlocks, visiblePins, isProjectOpen, collapse.isNodeOpen, collapse.isGroupOpen,
    activePath, settings.keepActiveVisibleWhenCollapsed, groupCapsMap]);
  return { projectPartitionsStore, groupCapsStore, closedStore, visibleRowKeys,
    expandGroupBatch, expandGroupAll, collapseGroupBatch };
}
