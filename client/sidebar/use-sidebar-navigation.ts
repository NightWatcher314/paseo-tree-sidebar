import { useEffect, useMemo, useCallback, useRef } from "react";
import type { PluginSidebarViewProps, AgentRef, ProjectRef, WorkspaceRef } from "@getpaseo/plugin/client";
import type { TreeNode, ProjectTree } from "../../shared/tree";
import type { ActivePath } from "../../shared/sidebar-logic";
import { shareUnchanged } from "../../shared/sidebar-perf";
import { createKeyedStore, useKeyedStore } from "../keyed-store";
import { createRowNavigationController } from "../row-navigation";
import type { WorkspaceLayoutGetter } from "../workspace-layout";

export function useSidebarNavigation({
  view, activeAgentKey, hasFocusedSubagentTab, workspaceProject, movedPins, activePath, fullBlocks,
  focusedSubagentParentKey, focusedSubagentEntryKey, workspaceLayout, ownHost, agentWorkspace, onNavigate,
}: {
  view: PluginSidebarViewProps;
  workspaceLayout?: WorkspaceLayoutGetter;
  ownHost?: string | null;
  onNavigate?(): void;
  activeAgentKey: string | null;
  hasFocusedSubagentTab: boolean;
  workspaceProject: ReadonlyMap<string, string>;
  agentWorkspace: ReadonlyMap<string, string>;
  movedPins: ReadonlySet<string>;
  activePath: ActivePath;
  fullBlocks: readonly ProjectTree[];
  focusedSubagentParentKey: string | null;
  focusedSubagentEntryKey: string | null;
}) {
  const viewRef = useRef(view);
  viewRef.current = view;
  const current = useRef({ ownHost, workspaceLayout, agentWorkspace });
  current.current = { ownHost, workspaceLayout, agentWorkspace };
  const hasOpenProviderSubagent =
    typeof (view.navigation as typeof view.navigation & { openProviderSubagent?: unknown }).openProviderSubagent === "function";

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
  const rowNavRef = useRef<ReturnType<typeof createRowNavigationController> | null>(null);
  if (rowNavRef.current === null) {
    rowNavRef.current = createRowNavigationController({
      getView: () => viewRef.current,
      activeRowStore,
      getHostActiveMap: () => sharedActiveRow.current,
      isMember: (workspace, agent) => current.current.agentWorkspace.get(agent.key) === workspace.key,
      layoutFor: workspace => workspace.hostId === current.current.ownHost
        ? current.current.workspaceLayout?.(workspace.id) : undefined,
    });
  }
  const rowNav = rowNavRef.current;
  const beginNavigation = useCallback(() => {
    onNavigate?.();
    return rowNav.beginNavigation();
  }, [onNavigate, rowNav]);
  const openProject = useCallback((ref: ProjectRef) => beginNavigation().navigation.openProject(ref), [beginNavigation]);
  const reconciledActiveRow = sharedActiveRow.current;
  useEffect(() => {
    rowNav.reconcileHostActive(reconciledActiveRow);
  }, [rowNav, reconciledActiveRow, activeWorkspaceKey]);
  useEffect(() => () => rowNav.dispose(), [rowNav]);
  const openWorkspaceRow = useCallback(
    (workspace: WorkspaceRef, main?: AgentRef) => { onNavigate?.(); rowNav.openWorkspaceRow(workspace, main); },
    [rowNav, onNavigate],
  );
  const resumeWorkspace = useCallback(
    (workspace: WorkspaceRef) => { onNavigate?.(); rowNav.resumeWorkspace(workspace); },
    [rowNav, onNavigate],
  );
  const openWorkspaceTab = useCallback((workspace: WorkspaceRef, tabId: string) => {
    if (workspaceLayout && ownHost && workspace.hostId === ownHost) {
      onNavigate?.();
      rowNav.openWorkspaceTab(workspace, tabId, workspaceLayout);
    }
  }, [rowNav, ownHost, workspaceLayout, onNavigate]);
  const openAgentRow = useCallback((agent: AgentRef) => {
    onNavigate?.();
    rowNav.openAgentRow(agent);
  }, [rowNav, onNavigate]);

  const activeWorkspaceProjectMap = useMemo(() => {
    const map = new Map<string, boolean>();
    if (activeWorkspaceKey && !movedPins.has(activeWorkspaceKey)) {
      const proj = workspaceProject.get(activeWorkspaceKey);
      if (proj) map.set(proj, true);
    }
    return map;
  }, [activeWorkspaceKey, workspaceProject, movedPins]);
  const activeWorkspaceProjectStore = useKeyedStore(activeWorkspaceProjectMap, Object.is);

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
  const activeProjectRootStore = useKeyedStore(activeProjectRootMap, Object.is);
  const activeNodeChildStore = useKeyedStore(activeNodeChildMap, Object.is);

  const focusedSubagentEntryMap = useMemo(() => {
    const map = new Map<string, string>();
    if (focusedSubagentParentKey && focusedSubagentEntryKey) {
      map.set(focusedSubagentParentKey, focusedSubagentEntryKey);
    }
    return map;
  }, [focusedSubagentParentKey, focusedSubagentEntryKey]);
  const focusedSubagentEntryStore = useKeyedStore(focusedSubagentEntryMap, Object.is);

  return {
    beginNavigation, openProject, hasOpenProviderSubagent, openWorkspaceRow, resumeWorkspace, openAgentRow, openWorkspaceTab, activeRowStore,
    activeWorkspaceProjectStore, activeProjectRootStore, activeNodeChildStore, focusedSubagentEntryStore,
  };
}
