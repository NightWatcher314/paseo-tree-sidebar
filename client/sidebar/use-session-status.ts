import { useLayoutEffect, useMemo, useRef } from "react";
import { useAgents, useWorkspaces } from "@getpaseo/plugin/client";
import { shareUnchanged } from "../../shared/sidebar-perf";
import {
  archiveLineage, agentStatusKey, isWorkspaceRootAgent, parseAgentStatusKey, preserveClosedHistory, displayBucket,
  computeDescendantSummaries, computeLinkedActivity, sameDescendantSummary, sameLinkedActivity, type AgentStatusEntry,
} from "../../shared/session-status";
import { workspaceBuckets } from "../../shared/workspace-activity";
import type { ProjectTree } from "../../shared/tree";
import { useAgentActivity, type AgentDetails } from "../agent-activity";
import { createKeyedStore, useKeyedStore, useDerivedKeyedStore } from "../keyed-store";
import type { Bucket } from "../look";
import { visibleAgent, visibleWorkspace } from "./use-tree-data";

export function useSessionStatus(
  tree: readonly ProjectTree[],
  agentParent: ReadonlyMap<string, string | null>,
  onlineHosts: ReadonlySet<string>,
  agentWorkspace?: ReadonlyMap<string, string>,
) {
  const agentDetails = useMemo(() => createKeyedStore<AgentDetails>(), []);
  const activity = useAgentActivity(agentDetails);
  // Top-level aggregated status queries replace 7-9 per-row/per-project collection subscriptions
  // and also supply the unread set for `useMarkRead` (avoiding a separate `useAgents` scan).
  const agentsByStatus = useAgents({
    where: visibleAgent,
    groupBy: (a) => agentStatusKey(a, activity.get(a.ref.hostId)?.get(a.ref.id)),
  });
  const previous = useRef<ReadonlyMap<string, AgentStatusEntry>>(new Map());
  const background = useRef<ReadonlyMap<string, number>>(new Map());
  const { agentStatus, activeTurns, subagentCandidates, unreadAgents, backgroundWorkMap, backgroundOnline } = useMemo(() => {
    const activeTurns = new Set<string>();
    const subagentCandidates = new Map<string, Set<string>>();
    const backgroundOnline = new Map<string, boolean>();
    const counts = new Map<string, number>();
    const statusMap = new Map<string, AgentStatusEntry>();
    const unread = new Set<string>();
    for (const group of agentsByStatus) {
      const entry = parseAgentStatusKey(String(group.key));
      for (const ref of group.items) {
        // Cross-workspace subagents act as roots in their own workspace (matching Paseo daemon).
        const resolved = entry.bucket === "done" && entry.unread && agentWorkspace &&
          isWorkspaceRootAgent(ref.key, agentParent, agentWorkspace)
          ? { ...entry, bucket: "attention" as const }
          : entry;
        const status = preserveClosedHistory(previous.current.get(ref.key), resolved);
        statusMap.set(ref.key, status);
        if (status.activeTurn) activeTurns.add(ref.key);
        if (status.activeTurn || status.bucket !== "done") {
          let ids = subagentCandidates.get(ref.hostId);
          if (!ids) subagentCandidates.set(ref.hostId, ids = new Set());
          ids.add(ref.id);
        }
        if (entry.unread) unread.add(ref.key);
        if (entry.backgroundCount) {
          // Cached counts still protect offline tasks from archive and inactive grouping.
          counts.set(ref.key, entry.backgroundCount);
          backgroundOnline.set(ref.key, onlineHosts.has(ref.hostId));
        }
      }
    }
    background.current = shareUnchanged(background.current, counts, Object.is);
    return { agentStatus: statusMap, activeTurns, subagentCandidates, unreadAgents: unread, backgroundWorkMap: background.current, backgroundOnline };
  }, [agentsByStatus, onlineHosts, agentParent, agentWorkspace]);
  const descendantSummary = useMemo(() => computeDescendantSummaries(tree, agentStatus), [tree, agentStatus]);
  useLayoutEffect(() => { previous.current = agentStatus; }, [agentStatus]);
  // Unchanged values keep their object so only the rows whose numbers moved re-render.
  const summaryStore = useKeyedStore(descendantSummary, sameDescendantSummary);
  const linkedActivity = useMemo(() => computeLinkedActivity(tree, agentStatus, descendantSummary),
    [tree, agentStatus, descendantSummary]);
  const linkedStore = useKeyedStore(linkedActivity, sameLinkedActivity);
  const archiveBranches = useMemo(() => archiveLineage(agentParent, agentStatus), [agentParent, agentStatus]);
  const archiveStore = useKeyedStore(archiveBranches,
    (a, b) => a.totalCount === b.totalCount && a.hasActiveDescendants === b.hasActiveDescendants);
  // Unread state comes from agents. Ignore transitions between done and attention at the source.
  const nativeGroups = useWorkspaces({
    where: (w) => visibleWorkspace(w) && w.indicator !== "done" && w.indicator !== "attention",
    groupBy: (w) => w.indicator,
  });
  const native = useMemo(() => {
    const map = new Map<string, Bucket>();
    for (const group of nativeGroups) {
      for (const ref of group.items) map.set(ref.key, group.key as Bucket);
    }
    return map;
  }, [nativeGroups]);
  const workspaceStatus = useMemo(
    () => workspaceBuckets(tree, agentStatus, descendantSummary, native),
    [tree, agentStatus, descendantSummary, native],
  );

  const backgroundWorkAgentsStore = useKeyedStore(backgroundOnline, Object.is);

  const agentClosed = useDerivedKeyedStore(agentStatus, (map, key) => {
    const entry = map.get(key);
    return !!(entry?.closed || entry?.historyOnly);
  });
  const agentBuckets = useDerivedKeyedStore(agentStatus, (map, key) => {
    const status = map.get(key);
    return status && displayBucket(status);
  });

  return {
    agentStatus, activeTurns, subagentCandidates, descendantSummary, unreadAgents, summaryStore, workspaceStatus, native, agentBuckets,
    backgroundWorkAgentsStore, backgroundWorkMap, agentClosed, agentDetails, archiveBranches, archiveStore,
    linkedActivity, linkedStore,
  };
}
