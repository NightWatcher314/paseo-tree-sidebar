import type { RpcInput } from "@getpaseo/plugin";
import type { PluginHandlerContext } from "@getpaseo/plugin/server";
import { chatPathKey } from "../shared/chat/paths";
import { projectOrderKey } from "../shared/project-order";
import type { deleteEmptyProjects, EmptyProjectResult, WorktreeInfo } from "../shared/project-rpc";
import { worktreeProjectAliases } from "../shared/tree";
import { CHAT_DIR } from "./chat";
import { ownHostId } from "./core/host-id";
import type { LocalDaemonPool } from "./core/local-daemon";
import { lookUpWorktrees } from "./core/worktree";
import { readProjectOrder } from "./project-order";
import { createSidebarStateStore } from "./sidebar-state";

type Paseo = PluginHandlerContext["paseo"];
type Request = RpcInput<typeof deleteEmptyProjects>;
type Owner = { projectId: string; projectRootPath?: string };
const CLEANUP_TIMEOUT_MS = 20_000;

// Events can arrive during Git inspection, preference reads or connection setup. Record
// unknown owners synchronously and drain them before handing another deletion to Paseo.
function trackOwners(hostId: string, paths: Map<string, string>, worktrees: Record<string, WorktreeInfo>) {
  const pending = new Map<string, string | undefined>();
  const occupied = new Set<string>();
  const removed = new Set<string>();
  const resolveAliases = () => worktreeProjectAliases(
    Array.from(paths, ([key, rootPath]) => ({ hostId, key, rootPath })),
    (_, path) => {
      const info = worktrees[path];
      return info?.kind === "git" ? info.mainWorktreePath : null;
    },
  );
  let aliases = resolveAliases();
  function observe({ projectId, projectRootPath }: Owner) {
    if (!projectId || (paths.has(projectId) && (!projectRootPath || paths.get(projectId) === projectRootPath))) return;
    pending.set(projectId, projectRootPath || pending.get(projectId));
  }
  function protect(owner: Owner) {
    observe(owner);
    occupied.add(owner.projectId);
    occupied.add(aliases.get(owner.projectId) ?? owner.projectId);
  }
  async function refresh(paseo: Paseo, stopped: () => boolean) {
    const changes = new Map(pending);
    pending.clear();
    if ([...changes.values()].some(path => !path)) {
      const { projects } = await paseo.projects.list();
      for (const project of projects) {
        if (changes.has(project.projectId)) changes.set(project.projectId, project.projectRootPath);
      }
    }
    const roots = [...changes.values()].filter((path): path is string => !!path);
    if (roots.length !== changes.size) return false;
    const fresh = await lookUpWorktrees(roots, true, stopped);
    for (const [id, path] of changes) {
      if (!path || fresh[path]?.kind !== "git") return false;
      worktrees[path] = fresh[path];
      paths.set(id, path);
    }
    aliases = resolveAliases();
    for (const [key, main] of aliases) if (occupied.has(key)) occupied.add(main);
    return true;
  }
  return {
    observe, protect, pending, refresh, removed,
    eligible: (id: string, path: string) => paths.get(id) === path && !removed.has(id) &&
      !aliases.has(id) && !occupied.has(id) && chatPathKey(path) !== chatPathKey(CHAT_DIR),
  };
}

export async function cleanEmptyProjects({ hostId, projects }: Request, paseo: Paseo, daemon: LocalDaemonPool) {
  // One budget for the entire RPC, including all reads. A late connection or lookup
  // must never start another removal after the caller has received the timeout.
  const deadline = Date.now() + CLEANUP_TIMEOUT_MS;
  const result: EmptyProjectResult = { removed: 0, failures: [] };
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<void>(resolve => {
    timer = setTimeout(() => { result.stopped = "timeout"; resolve(); }, CLEANUP_TIMEOUT_MS);
  });
  const stopped = () => {
    if (Date.now() >= deadline) result.stopped = "timeout";
    return !!result.stopped;
  };
  let unsubscribe: (() => void) | undefined;
  let release: (() => Promise<void>) | undefined;

  async function run() {
    if (await ownHostId(paseo) !== hostId) throw new Error("Only projects on this plugin's own host can be removed.");
    const { projects: current } = await paseo.projects.list();
    const paths = new Map(current.map(p => [p.projectId, p.projectRootPath]));
    const worktrees = await lookUpWorktrees([...paths.values()], true, stopped);
    if (stopped()) return;
    const owners = trackOwners(hostId, paths, worktrees);
    unsubscribe = paseo.projects.subscribe?.(event => {
      if (event.kind === "upsert") owners.observe(event.project);
      else owners.removed.add(event.projectId);
    });
    const options = { includeBackground: true, filter: { includeBackground: true, includeInternal: true } };
    const first = await paseo.workspaces.list({ ...options, page: { limit: 200 }, subscribe: {} });
    if (stopped()) return first.subscription.release();
    release = () => first.subscription.release();
    const subscriptionId = first.subscription.subscriptionId;
    first.subscription.subscribe({
      snapshot: snapshot => snapshot.entries.forEach(owners.protect),
      update: event => {
        if (event.type === "workspace_update" && event.payload.kind === "upsert") owners.protect(event.payload.workspace);
      },
      error: () => { result.stopped = "disconnected"; },
    });
    first.entries.forEach(owners.protect);
    let page = first.pageInfo;
    while (page.hasMore && !stopped()) {
      if (!page.nextCursor) throw new Error("Incomplete workspace list");
      const next = await paseo.workspaces.list({ ...options, page: { limit: 200, cursor: page.nextCursor } });
      next.entries.forEach(owners.protect);
      page = next.pageInfo;
    }

    const stateStore = createSidebarStateStore();
    for (const { projectId, rootPath } of projects) {
      if (stopped() || result.archivedWorkspaces) break;
      if (!owners.eligible(projectId, rootPath)) continue;
      try {
        const outcome = await daemon.onHost(hostId, async client => {
          do {
            while (owners.pending.size && !stopped()) {
              if (!await owners.refresh(paseo, stopped).catch(() => false)) {
                result.stopped = "ownership";
                return false;
              }
            }
            if (stopped()) return false;
            const [{ hiddenProjects }, state] = await Promise.all([readProjectOrder(), stateStore.read()]);
            result.hiddenProjects = hiddenProjects;
            if (hiddenProjects.some(h => h.hostId === hostId && h.projectId === projectId) ||
                state.pinnedProjects?.includes(projectOrderKey(hostId, rootPath))) return false;
          } while (owners.pending.size);
          if (first.subscription.subscriptionId !== subscriptionId) result.stopped = "disconnected";
          if (stopped() || !owners.eligible(projectId, rootPath)) return false;
          owners.removed.add(projectId);
          // Paseo has no atomic delete-if-empty. A restore after the final check
          // can still archive workspaces. Stop and tell the user what changed.
          result.unconfirmedProjectId = projectId;
          const { removedWorkspaceIds } = await client.removeProject(projectId);
          delete result.unconfirmedProjectId;
          result.removed++;
          if (removedWorkspaceIds.length) result.archivedWorkspaces = { projectId, ids: removedWorkspaceIds };
          return true;
        }, Math.max(1, deadline - Date.now()));
        if (outcome === null) result.stopped = "disconnected";
      } catch (error) {
        // Paseo can archive some workspaces before another blocks removal.
        const ids = error && typeof error === "object" && "removedWorkspaceIds" in error
          ? error.removedWorkspaceIds : undefined;
        if (Array.isArray(ids) && ids.length) result.archivedWorkspaces = { projectId, ids };
        else if (stopped()) break;
        delete result.unconfirmedProjectId;
        result.failures.push({ projectId, message: error instanceof Error ? error.message : String(error) });
      }
    }
    if (result.stopped !== "timeout") result.hiddenProjects = (await readProjectOrder()).hiddenProjects;
  }

  try {
    await Promise.race([run(), timeout]);
    return { ...result, failures: [...result.failures] };
  } finally {
    clearTimeout(timer);
    unsubscribe?.();
    void release?.().catch(() => {});
  }
}
