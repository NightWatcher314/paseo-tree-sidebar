import { useLayoutEffect, useMemo, useRef } from "react";
import { useAgents, useProjects, useWorkspaces, type AgentRef, type Group, type WorkspaceRef } from "@getpaseo/plugin/client";
import type { PluginAgentSnapshot, PluginWorkspaceSnapshot } from "@getpaseo/plugin";
import { worktreeKey } from "../../shared/project-rpc";
import { sameStringSet } from "../../shared/sidebar-logic";
import { buildWorkspaceTree } from "../../shared/workspace-tree";
import { noProjectKey, worktreeProjectAliases, type ProjectRoot } from "../../shared/tree";
import { compareCreatedAsc, compareCreatedDesc, compareDisplayNameAsc, comparePinnedDesc, shareUnchanged } from "../../shared/sidebar-perf";
import { ROOT } from "../tree/context";
import type { GitWorktree } from "../worktrees";

const NO_CREATION_GROUPS: readonly Group<AgentRef>[] = [];
const STRUCT_SEP = "\u001f";
export const visibleWorkspace = (w: PluginWorkspaceSnapshot) => !w.background && !w.archivingAt;
// Closed sessions can be resumed. Only background agents are excluded from the forest.
export const visibleAgent = (a: PluginAgentSnapshot) => !a.background;

const NO_PINS: readonly WorkspaceRef[] = [];

// Share the sparse native pin query, never the foreground structure or tab index.
// The empty key holds only foreground pins. Other groups name background-only owners.
export function useWorkspacePinsAndBackground(
  hideBackgroundOnly: boolean,
  workspaceProject: ReadonlyMap<string, string>,
  aliases: ReadonlyMap<string, string>,
) {
  const foreground = useMemo(() => new Set(hideBackgroundOnly ? workspaceProject.values() : []),
    [hideBackgroundOnly, workspaceProject]);
  const owner = (key: string) => aliases.get(key) ?? key;
  const groups = useWorkspaces({
    where: w => !w.archivingAt && (w.background
      ? hideBackgroundOnly && !!w.project && !foreground.has(owner(w.project.key))
      : w.pinnedAt !== null),
    groupBy: w => w.background && w.project ? owner(w.project.key) : "",
    orderBy: comparePinnedDesc,
  });
  const previousOwners = useRef<ReadonlySet<string> | null>(null);
  return useMemo(() => {
    let pinnedWorkspaces = NO_PINS;
    const backgroundOnly = new Set<string>();
    for (const group of groups) {
      if (group.key) backgroundOnly.add(group.key);
      else pinnedWorkspaces = group.items;
    }
    if (!previousOwners.current || !sameStringSet(previousOwners.current, backgroundOnly)) {
      previousOwners.current = backgroundOnly;
    }
    return { pinnedWorkspaces, backgroundOnly: previousOwners.current };
  }, [groups]);
}

function grouped(input: readonly Group<AgentRef>[] | readonly AgentRef[]): input is readonly Group<AgentRef>[] {
  return input.length > 0 && "items" in input[0]!;
}

function compareKeys(a: { key: string }, b: { key: string }) {
  return a.key < b.key ? -1 : a.key > b.key ? 1 : 0;
}

function compareAgents(a: PluginAgentSnapshot, b: PluginAgentSnapshot) {
  return compareCreatedAsc(a, b) || compareKeys(a.ref, b.ref);
}

// Agent keys include the provider so dispatch shortcuts need no extra host subscription.
// Keep the directory last because it can itself contain STRUCT_SEP.
function indexStructure<R extends AgentRef | WorkspaceRef>(groups: readonly Group<R>[], kind: "agent" | "workspace") {
  const providers = new Map<string, string>();
  const owners = new Map<string, string>();
  const parents = new Map<string, string | null>();
  const refs = new Map<string, R>();
  const dirs: Array<{ readonly key: string; readonly hostId: string; readonly dir: string }> = [];
  for (const { key, items } of groups) {
    const first = key.indexOf(STRUCT_SEP);
    const second = key.indexOf(STRUCT_SEP, first + 1);
    if (first < 0 || second < 0) continue;
    const owner = key.slice(0, first);
    const parentKey = key.slice(first + 1, second);
    const parent = parentKey === ROOT ? null : parentKey;
    const dirSep = kind === "agent" ? key.indexOf(STRUCT_SEP, second + 1) : second;
    const provider = kind === "agent" ? key.slice(second + 1, dirSep) : "";
    const dir = key.slice(dirSep + 1);
    for (const ref of items) {
      const effectiveOwner = owner || (kind === "workspace" ? noProjectKey(ref.hostId) : "");
      if (effectiveOwner) owners.set(ref.key, effectiveOwner);
      parents.set(ref.key, parent);
      refs.set(ref.key, ref);
      if (provider) providers.set(ref.key, provider);
      if (dir) dirs.push({ key: ref.key, hostId: ref.hostId, dir });
    }
  }
  return { owners, parents, refs, dirs, providers };
}

export function useTreeData(ownHost: string | null, worktrees: ReadonlyMap<string, GitWorktree>, groupCreation: boolean) {
  const inTree = visibleWorkspace;
  // Agents only reach the tree through their workspace, so filtering workspaces is enough.
  // Ordered lists use fast ISO-8601 comparators (no `localeCompare`), and immutable structural
  // relations are packed into one workspace query + one agent query to minimize per-update scans.
  const workspaceOrder = useWorkspaces({ where: inTree, orderBy: compareCreatedDesc });
  // Last-input order needs the timestamps anyway. In other modes a native sorted ref
  // list is cheaper than constructing a group for every creation timestamp.
  const created = useAgents(groupCreation
    ? { where: visibleAgent, groupBy: (a) => a.createdAt }
    : { where: visibleAgent, orderBy: compareAgents });
  const creationGroups = grouped(created) ? created : NO_CREATION_GROUPS;
  const workspacesStructure = useWorkspaces({
    where: inTree,
    groupBy: (w) => `${w.project?.key ?? ""}${STRUCT_SEP}${w.parentAgent?.key ?? ROOT}${STRUCT_SEP}${w.directory}`,
  });
  const agentsStructure = useAgents({
    where: visibleAgent,
    groupBy: (a) => `${a.workspace.key}${STRUCT_SEP}${a.parentAgent?.key ?? ROOT}${STRUCT_SEP}${a.provider}${STRUCT_SEP}${a.cwd}`,
  });
  // Every project, empty ones included: a project whose sessions are all archived keeps its block.
  const projects = useProjects({ orderBy: compareDisplayNameAsc });
  const byRoot = useProjects({ groupBy: (pr) => pr.rootPath });

  // Chat-only changes must not restart the workspace layout scan.
  const {
    owners: rawWorkspaceProject, parents: workspaceParentAgent, refs: workspaceRefs, dirs: workspaceDirs,
  } = useMemo(() => indexStructure(workspacesStructure, "workspace"), [workspacesStructure]);
  const {
    owners: agentWorkspace, parents: agentParent, refs: agentRefs, dirs: agentCwds, providers: agentProviders,
  } = useMemo(() => indexStructure(agentsStructure, "agent"), [agentsStructure]);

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
  const aliases = useRef<ReadonlyMap<string, string>>(new Map());
  const projectAlias = useMemo(() => {
    const roots: ProjectRoot[] = [];
    for (const group of byRoot) for (const ref of group.items) roots.push({ key: ref.key, hostId: ref.hostId, rootPath: group.key });
    const next = worktreeProjectAliases(roots, (hostId, rootPath) => worktrees.get(worktreeKey(hostId, rootPath))?.mainWorktreePath ?? null);
    // HEAD or branch changes update badges, but do not change the tree's ownership graph.
    return aliases.current = shareUnchanged(aliases.current, next, Object.is);
  }, [byRoot, worktrees]);

  const workspaceProject = useMemo(() => {
    if (!projectAlias.size) return rawWorkspaceProject;
    const owners = new Map<string, string>();
    for (const [ws, pr] of rawWorkspaceProject) owners.set(ws, projectAlias.get(pr) ?? pr);
    return owners;
  }, [rawWorkspaceProject, projectAlias]);
  // Paseo may refresh createdAt on resume. Keep each workspace's first visible root
  // while it is still a root there. Never derive ownership from pins or active tabs.
  const committed = useRef<{ keys: readonly string[]; primary: ReadonlyMap<string, string> } | null>(null);
  const order = useMemo(() => {
    const buckets = new Map<string, string[]>();
    const collect = (ref: AgentRef) => {
      const owner = agentWorkspace.get(ref.key);
      if (!owner) return;
      const bucket = buckets.get(owner);
      if (bucket) bucket.push(ref.key);
      else buckets.set(owner, [ref.key]);
    };
    if (grouped(created)) {
      const chronological = [...created].sort(compareKeys);
      for (const { items } of chronological) {
        (items.length > 1 ? [...items].sort(compareKeys) : items).forEach(collect);
      }
    } else {
      created.forEach(collect);
    }
    const previous = committed.current;
    const keys: string[] = [];
    const primary = new Map<string, string>();
    const isRoot = (agent: string) => {
      const parent = agentParent.get(agent);
      return !parent || parent === agent || agentWorkspace.get(parent) !== agentWorkspace.get(agent);
    };
    for (const { key } of workspaceOrder) {
      const bucket = buckets.get(key);
      if (!bucket) continue;
      const prior = previous?.primary.get(key);
      const first = prior && bucket.includes(prior) && isRoot(prior) ? prior : bucket.find(isRoot);
      if (first) {
        primary.set(key, first);
        keys.push(first);
      }
      for (const agent of bucket) if (agent !== first) keys.push(agent);
    }
    const unchanged = previous && keys.length === previous.keys.length && keys.every((key, i) => key === previous.keys[i]);
    return { keys: unchanged ? previous.keys : keys, primary };
  }, [created, workspaceOrder, agentWorkspace, agentParent]);
  useLayoutEffect(() => { committed.current = order; }, [order]);
  const agentKeys = order.keys;
  const tree = useMemo(() => buildWorkspaceTree({
    workspaces: workspaceOrder.map((r) => r.key),
    agents: agentKeys,
    workspaceProject,
    workspaceParentAgent,
    agentWorkspace,
    agentParent,
  }, false), [workspaceOrder, agentKeys, workspaceProject, workspaceParentAgent, agentWorkspace, agentParent]);

  return {
    projects, byRoot, agentRefs, agentProviders, workspaceRefs, agentWorkspace, agentParent, workspaceProject,
    tree, creationGroups, agentCwds, workspaceDirs, projectAlias, ownHostCwds, ownEntityCwds,
  };
}
