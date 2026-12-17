import { useCallback, useMemo, useRef, type Dispatch, type SetStateAction } from "react";
import type { ProjectTree, TreeNode } from "../../shared/tree";
import { closedGroupKey, partitionClosedSessions, sameClosedPartition, type ClosedPartition } from "../../shared/closed-sessions";
import { capSessionNodes, isNodeUnreadForCap, isNodeUrgentForCap, nextSessionBatchLimit, type ActivePath, type CappedSessionsResult } from "../../shared/sidebar-logic";
import { sameCappedSessions, sameProjectPartition, shareUnchanged, type AgentStatusEntry, type NodeDescendantSummary } from "../../shared/sidebar-perf";
import type { SidebarSettings } from "../../shared/sidebar-settings";
import { flattenVisibleRowKeys } from "../../shared/sidebar-selection";
import { useKeyedStore } from "../keyed-store";
import type { ProjectPartition } from "../tree/context";
import { markToggle } from "../tree/reveal";
import type { SidebarCollapseController } from "./use-sidebar-prefs";

const FILTER_BATCH_CAP = 25;

interface VisibilityOptions {
  displayBlocks: readonly ProjectTree[];
  fullBlocks: readonly ProjectTree[];
  filtering: boolean;
  focused: boolean;
  settings: SidebarSettings;
  batchLimits: ReadonlyMap<string, number>;
  setBatchLimits: Dispatch<SetStateAction<ReadonlyMap<string, number>>>;
  activePath: ActivePath;
  agentStatus: ReadonlyMap<string, AgentStatusEntry>;
  descendantSummary: ReadonlyMap<string, NodeDescendantSummary>;
  isOlderRoot(key: string): boolean;
  isLevelPinned(key: string): boolean;
  isChatProject(key: string): boolean;
  isTopPinned(key: string): boolean;
  pinnedWorkspaces: readonly { key: string }[];
  backgroundWorkMap: ReadonlyMap<string, boolean>;
  reordering: boolean;
  isProjectOpen(key: string): boolean;
  collapse: SidebarCollapseController;
}

/** Session rows and range selection consume the same partition and pagination decisions. */
export function useSessionVisibility({
  displayBlocks, fullBlocks, filtering, focused, settings, batchLimits, setBatchLimits,
  activePath, agentStatus, descendantSummary, isOlderRoot, isLevelPinned, isChatProject,
  isTopPinned, pinnedWorkspaces, backgroundWorkMap, reordering, isProjectOpen, collapse,
}: VisibilityOptions) {
  const closed = useMemo(() => {
    if (filtering || !settings.groupClosedSessions) return new Map<string, ClosedPartition>();
    const pinned = new Set(pinnedWorkspaces.map((ws) => ws.key));
    return partitionClosedSessions(fullBlocks, {
      agentStatus, isLevelPinned, isTopPinned,
      isActive: (key) => activePath.activeNodeKey === key || activePath.ancestorNodes.has(key),
      isProtected: (node) => pinned.has(node.key) ||
        backgroundWorkMap.has(node.kind === "agent" ? node.key : node.agentKey ?? ""),
    });
  }, [fullBlocks, agentStatus, activePath, isLevelPinned, isTopPinned, pinnedWorkspaces, backgroundWorkMap, filtering, settings.groupClosedSessions]);
  const sharedClosed = useRef<ReadonlyMap<string, ClosedPartition>>(new Map());
  sharedClosed.current = shareUnchanged(sharedClosed.current, closed, sameClosedPartition);
  const closedStore = useKeyedStore(sharedClosed.current);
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
      if (filtering || focused) {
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
          const partition = closed.get(node.key);
          const capChildren = (pinned: boolean) => {
            const key = `${pinned ? "pin:" : ""}node:${node.key}`;
            map.set(key, cap(key, partition?.regular ?? node.children));
            if (partition) {
              const group = closedGroupKey(node.key, pinned);
              map.set(group, cap(group, partition.closed));
            }
          };
          capChildren(false);
          if (!filtering && !focused && settings.showPinnedSection) capChildren(true);
          walkChildren(node.children);
        }
      }
    };
    for (const block of filtering ? displayBlocks : fullBlocks) walkChildren(block.roots);
    return { projectPartitionsMap: partitions, groupCapsMap: map };
  }, [
    displayBlocks,
    fullBlocks,
    closed,
    focused,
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
            (groupKey, nodes) => {
              const rows = groupCapsMap.get(groupKey)?.visible ?? nodes;
              if (!groupKey.startsWith("node:")) return rows;
              const group = closedGroupKey(groupKey.slice(5), false);
              const extra = groupCapsMap.get(group);
              return extra && collapse.isGroupOpen(group) ? [...rows, ...extra.visible] : rows;
            },
          ),
    [reordering, displayBlocks, filtering, isProjectOpen, collapse.isNodeOpen, collapse.isGroupOpen, activePath, settings.keepActiveVisibleWhenCollapsed, groupCapsMap],
  );
  return { projectPartitionsStore, groupCapsStore, closedStore, visibleRowKeys,
    expandGroupBatch, expandGroupAll, collapseGroupBatch };
}
