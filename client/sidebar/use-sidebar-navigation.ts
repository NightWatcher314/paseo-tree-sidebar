import { useEffect, useMemo, useCallback, useRef } from "react";
import type { PluginSidebarViewProps, AgentRef, ProjectRef, WorkspaceRef } from "@getpaseo/plugin/client";
import type { TreeNode, ProjectTree } from "../../shared/tree";
import type { ActivePath } from "../../shared/sidebar-logic";
import { shareUnchanged } from "../../shared/sidebar-perf";
import { createKeyedStore, useKeyedStore } from "../keyed-store";
import { createRowNavigationController } from "../row-navigation";

export function useSidebarNavigation({
  view, hasFocusedSubagentTab, workspaceAgentCount, workspaceProject, activePath, fullBlocks,
  focusedSubagentParentKey, focusedSubagentEntryKey,
}: {
  view: PluginSidebarViewProps;
  hasFocusedSubagentTab: boolean;
  workspaceAgentCount: ReadonlyMap<string, number>;
  workspaceProject: ReadonlyMap<string, string>;
  activePath: ActivePath;
  fullBlocks: readonly ProjectTree[];
  focusedSubagentParentKey: string | null;
  focusedSubagentEntryKey: string | null;
}) {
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

  return {
    getView, openProject, hasOpenProviderSubagent, openWorkspaceRow, openAgentRow, activeRowStore,
    activeWorkspaceProjectStore, activeProjectRootStore, activeNodeChildStore, focusedSubagentEntryStore,
  };
}
