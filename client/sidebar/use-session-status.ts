import { useCallback, useLayoutEffect, useMemo, useRef } from "react";
import { useAgents, useWorkspaces } from "@getpaseo/plugin/client";
import type { PluginAgentSnapshot } from "@getpaseo/plugin";
import { agentStatusKey, parseAgentStatusKey, preserveClosedHistory, computeDescendantSummaries, sameDescendantSummary, type AgentStatusEntry, type NodeDescendantSummary } from "../../shared/session-status";
import { PROJECT_INDICATOR_SEP, computeProjectPendingPermissions, computeProjectUrgency, mergeProjectUrgency, shareUnchanged } from "../../shared/sidebar-perf";
import type { ProjectTree } from "../../shared/tree";
import { useAgentActivity, type AgentDetails } from "../agent-activity";
import { createKeyedStore, useKeyedStore, useDerivedKeyedStore } from "../keyed-store";
import type { Bucket } from "../look";
import { visibleAgent, visibleWorkspace } from "./use-tree-data";

export function useSessionStatus(tree: readonly ProjectTree[], projectAlias: ReadonlyMap<string, string>, onlineHosts: ReadonlySet<string>) {
  const agentDetails = useMemo(() => createKeyedStore<AgentDetails>(), []);
  const activity = useAgentActivity(agentDetails);
  const inTree = visibleWorkspace;
  // Top-level aggregated status queries replace 7-9 per-row/per-project collection subscriptions
  // and also supply the unread set for `useMarkReadFromSet` (avoiding a separate `useAgents` scan).
  const agentsByStatus = useAgents({
    where: visibleAgent,
    groupBy: (a) => agentStatusKey(a, activity.get(a.ref.hostId)?.get(a.ref.id)),
  });
  const previous = useRef<ReadonlyMap<string, AgentStatusEntry>>(new Map());
  const { descendantSummary, projectPendingPermissions, agentStatus, unreadAgents } = useMemo(() => {
    const statusMap = new Map<string, AgentStatusEntry>();
    const unread = new Set<string>();
    for (const group of agentsByStatus) {
      const entry = parseAgentStatusKey(String(group.key));
      for (const ref of group.items) {
        statusMap.set(ref.key, preserveClosedHistory(previous.current.get(ref.key), entry));
        if (entry.unread) unread.add(ref.key);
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
  useLayoutEffect(() => { previous.current = agentStatus; }, [agentStatus]);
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

  // One top-level query replaces a per-Node `useAgent(ref, a => a.backgroundWork.count)` subscription.
  const hasBackgroundWork = useCallback(
    (a: PluginAgentSnapshot) => visibleAgent(a) && a.backgroundWork.count > 0,
    [],
  );
  const bgWorkAgents = useAgents({
    where: hasBackgroundWork,
  });
  // Keep offline tasks protected from bulk archive, but pause their live subscriptions.
  const backgroundWorkMap = useMemo(
    () => new Map(bgWorkAgents.map((r) => [r.key, onlineHosts.has(r.hostId)] as const)),
    [bgWorkAgents, onlineHosts],
  );
  const sharedBackgroundWork = useRef<ReadonlyMap<string, boolean>>(new Map());
  sharedBackgroundWork.current = shareUnchanged(sharedBackgroundWork.current, backgroundWorkMap, (a, b) => a === b);
  const backgroundWorkAgentsStore = useKeyedStore(sharedBackgroundWork.current);

  const agentClosed = useDerivedKeyedStore(agentStatus, (map, key) => {
    const entry = map.get(key);
    return !!(entry?.closed || entry?.historyOnly);
  });
  const agentBuckets = useDerivedKeyedStore(agentStatus, (map, key) => map.get(key)?.bucket ?? "done");

  return {
    agentStatus, descendantSummary, unreadAgents, summaryStore, pendingStore, urgentStore, agentBuckets,
    backgroundWorkAgentsStore, backgroundWorkMap, agentClosed, agentDetails,
  };
}
