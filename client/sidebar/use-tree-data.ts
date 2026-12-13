import { useCallback, useMemo } from "react";
import { useAgents, useProjects, useWorkspaces, type AgentRef } from "@getpaseo/plugin/client";
import type { PluginAgentSnapshot, PluginWorkspaceSnapshot } from "@getpaseo/plugin";
import { worktreeKey } from "../../shared/project-rpc";
import { buildTree, worktreeProjectAliases, type ProjectRoot, type TreeNode } from "../../shared/tree";
import { compareCreatedAsc, compareCreatedDesc, compareDisplayNameAsc } from "../../shared/sidebar-perf";
import { ROOT } from "../tree/context";
import type { GitWorktree } from "../worktrees";

const STRUCT_SEP = "\u001f";
export const visibleWorkspace = (w: PluginWorkspaceSnapshot) => !w.background && !w.archivingAt;
// Closed sessions can be resumed. Only background agents are excluded from the forest.
export const visibleAgent = (a: PluginAgentSnapshot) => !a.background;

export function useTreeData(ownHost: string | null, worktrees: ReadonlyMap<string, GitWorktree>) {
  const inTree = visibleWorkspace;
  // Agents only reach the tree through their workspace, so filtering workspaces is enough.
  // Ordered lists use fast ISO-8601 comparators (no `localeCompare`), and immutable structural
  // relations are packed into one workspace query + one agent query to minimize per-update scans.
  const workspaceOrder = useWorkspaces({ where: inTree, orderBy: compareCreatedDesc });
  const agentOrder = useAgents({ where: visibleAgent, orderBy: compareCreatedAsc });
  const workspacesStructure = useWorkspaces({
    where: inTree,
    groupBy: (w) => `${w.project.key}${STRUCT_SEP}${w.parentAgent?.key ?? ROOT}${STRUCT_SEP}${w.directory}`,
  });
  const agentsStructure = useAgents({
    where: visibleAgent,
    groupBy: (a) => `${a.workspace.key}${STRUCT_SEP}${a.parentAgent?.key ?? ROOT}${STRUCT_SEP}${a.cwd}`,
  });
  // Every project, empty ones included: a project whose sessions are all archived keeps its block.
  const projects = useProjects({ orderBy: compareDisplayNameAsc });
  const byRoot = useProjects({ groupBy: (pr) => pr.rootPath });

  const {
    rawWorkspaceProject,
    workspaceParentAgent,
    workspaceRefs,
    workspaceDirs,
    workspaceAgentCount,
    agentWorkspace,
    agentParent,
    agentRefs,
    agentCwds,
  } = useMemo(() => {
    const rawWorkspaceProject = new Map<string, string>();
    const workspaceParentAgent = new Map<string, string | null>();
    const workspaceRefs = new Map<string, (typeof workspaceOrder)[number]>();
    const workspaceDirs: Array<{ readonly key: string; readonly hostId: string; readonly dir: string }> = [];
    for (const group of workspacesStructure) {
      const firstSep = group.key.indexOf(STRUCT_SEP);
      const secondSep = firstSep >= 0 ? group.key.indexOf(STRUCT_SEP, firstSep + 1) : -1;
      if (firstSep < 0 || secondSep < 0) continue;
      const projectKey = group.key.slice(0, firstSep);
      const creatorKey = group.key.slice(firstSep + 1, secondSep);
      const dir = group.key.slice(secondSep + 1);
      const parent = creatorKey === ROOT ? null : creatorKey;
      for (const ref of group.items) {
        if (projectKey) rawWorkspaceProject.set(ref.key, projectKey);
        workspaceParentAgent.set(ref.key, parent);
        workspaceRefs.set(ref.key, ref);
        if (dir.length > 0) workspaceDirs.push({ key: ref.key, hostId: ref.hostId, dir });
      }
    }

    const agentWorkspace = new Map<string, string>();
    const workspaceAgentCount = new Map<string, number>();
    const agentParent = new Map<string, string | null>();
    const agentRefs = new Map<string, (typeof agentOrder)[number]>();
    const agentCwds: Array<{ readonly key: string; readonly hostId: string; readonly dir: string }> = [];
    for (const group of agentsStructure) {
      const firstSep = group.key.indexOf(STRUCT_SEP);
      const secondSep = firstSep >= 0 ? group.key.indexOf(STRUCT_SEP, firstSep + 1) : -1;
      if (firstSep < 0 || secondSep < 0) continue;
      const wsKey = group.key.slice(0, firstSep);
      const parentKey = group.key.slice(firstSep + 1, secondSep);
      const cwd = group.key.slice(secondSep + 1);
      const parent = parentKey === ROOT ? null : parentKey;
      for (const ref of group.items) {
        if (wsKey) {
          agentWorkspace.set(ref.key, wsKey);
          workspaceAgentCount.set(wsKey, (workspaceAgentCount.get(wsKey) ?? 0) + 1);
        }
        agentParent.set(ref.key, parent);
        agentRefs.set(ref.key, ref);
        if (cwd.length > 0) agentCwds.push({ key: ref.key, hostId: ref.hostId, dir: cwd });
      }
    }

    return {
      rawWorkspaceProject,
      workspaceParentAgent,
      workspaceRefs,
      workspaceDirs,
      workspaceAgentCount,
      agentWorkspace,
      agentParent,
      agentRefs,
      agentCwds,
    };
  }, [workspacesStructure, agentsStructure]);

  const { ownHostCwds, ownEntityCwds } = useMemo(() => {
    if (ownHost === null) return { ownHostCwds: [] as readonly string[], ownEntityCwds: new Map<string, string>() };
    const set = new Set<string>();
    const byEntity = new Map<string, string>();
    for (const entry of agentCwds) {
      if (entry.hostId === ownHost) {
        set.add(entry.dir);
        byEntity.set(entry.key, entry.dir);
      }
    }
    for (const entry of workspaceDirs) {
      if (entry.hostId === ownHost) {
        set.add(entry.dir);
        byEntity.set(entry.key, entry.dir);
      }
    }
    // Project roots too: a project opened on a linked worktree folder is drawn in its main project.
    for (const group of byRoot) {
      if (group.key.length > 0 && group.items.some((r) => r.hostId === ownHost)) set.add(group.key);
    }
    return { ownHostCwds: [...set].sort(), ownEntityCwds: byEntity };
  }, [ownHost, agentCwds, workspaceDirs, byRoot]);
  // Projects opened on a linked worktree folder, drawn inside their main checkout's project.
  const projectAlias = useMemo(() => {
    const roots: ProjectRoot[] = [];
    for (const group of byRoot) for (const ref of group.items) roots.push({ key: ref.key, hostId: ref.hostId, rootPath: group.key });
    return worktreeProjectAliases(roots, (hostId, rootPath) => worktrees.get(worktreeKey(hostId, rootPath))?.mainWorktreePath ?? null);
  }, [byRoot, worktrees]);

  const { tree, workspaceProject } = useMemo(() => {
    const workspaceProject = new Map<string, string>();
    for (const [ws, pr] of rawWorkspaceProject) workspaceProject.set(ws, projectAlias.get(pr) ?? pr);
    return {
      tree: buildTree({
        workspaces: workspaceOrder.map((r) => r.key),
        agents: agentOrder.map((r) => r.key),
        workspaceProject,
        workspaceParentAgent,
        agentWorkspace,
        agentParent,
      }),
      workspaceProject,
    };
  }, [workspaceOrder, agentOrder, rawWorkspaceProject, workspaceParentAgent, agentWorkspace, agentParent, projectAlias]);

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

  return {
    projects, byRoot, agentRefs, workspaceRefs, workspaceAgentCount, agentWorkspace, workspaceProject,
    tree, agentCwds, workspaceDirs, projectAlias, ownHostCwds, ownEntityCwds, rowAgentByWorkspace, resolveRootAgent,
  };
}
