import type { PluginServerContext } from "@getpaseo/plugin/server";
import { deleteEmptyProjects, deleteProject, hideProject, unhideProject, projectWorktrees, projectHostIdSchema, removeProject, type WorktreeInfo } from "../shared/project-rpc";
import { chatPathKey } from "../shared/chat/paths";
import { projectOrderKey } from "../shared/project-order";
import { worktreeProjectAliases } from "../shared/tree";
import { CHAT_DIR } from "./chat";
import { createLocalDaemonPool, type LocalDaemonPool } from "./core/local-daemon.ts";
import { ownHostId } from "./core/host-id.ts";
import { readProjectOrder, setProjectHidden } from "./project-order";
import { createSidebarStateStore } from "./sidebar-state";
import { getWorktreeInfo } from "./core/worktree.ts";

const DELETE_TIMEOUT_MS = 60_000;

async function lookUpWorktrees(cwds: string[], fresh?: boolean) {
  const directories = [...new Set(cwds)];
  const entries: Array<readonly [string, WorktreeInfo]> = [];
  // Keep a sidebar full of cold entries from starting every Git subprocess at once.
  const concurrency = 16;
  for (let offset = 0; offset < directories.length; offset += concurrency) {
    const batch = directories.slice(offset, offset + concurrency);
    entries.push(...await Promise.all(batch.map(async cwd => [cwd, await getWorktreeInfo(cwd, { fresh })] as const)));
  }
  return Object.fromEntries(entries);
}

export function registerProject(
  server: PluginServerContext,
  daemon: LocalDaemonPool = createLocalDaemonPool(),
) {
  server.handle(deleteProject, async ({ projectId, hostId }, context) => {
    const own = await ownHostId(context?.paseo);
    if (!own || own !== hostId) throw new Error("Only projects on this plugin's own host can be removed.");
    const removed = await daemon.onHost(
      hostId,
      (client) => client.removeProject(projectId),
      DELETE_TIMEOUT_MS,
    );
    if (removed === null) throw new Error("Only projects on this plugin's own host can be removed.");
    const removedWorkspaces = Array.isArray(removed.removedWorkspaceIds) ? removed.removedWorkspaceIds.length : 0;
    return { ok: true as const, removedWorkspaces, hiddenProjects: await setProjectHidden(hostId, projectId, false) };
  });

  server.handle(deleteEmptyProjects, async ({ hostId, projects }, { paseo }) => {
    if (await ownHostId(paseo) !== hostId) throw new Error("Only projects on this plugin's own host can be removed.");
    const { projects: current } = await paseo.projects.list();
    const roots = current.map(({ projectId, projectRootPath }) => ({ hostId, key: projectId, rootPath: projectRootPath }));
    const paths = new Map(roots.map(r => [r.key, r.rootPath]));
    const worktrees = await lookUpWorktrees(roots.map(r => r.rootPath));
    const aliases = worktreeProjectAliases(roots, (_, path) => {
      const info = worktrees[path];
      return info?.kind === "git" ? info.mainWorktreePath : null;
    });

    // The regular project.delete also archives live workspaces. Read every page once,
    // then keep protecting new owners until the last sequential removal completes.
    const occupied = new Set<string>();
    const protect = ({ projectId }: { projectId: string }) => occupied.add(aliases.get(projectId) ?? projectId);
    const options = { includeBackground: true, filter: { includeBackground: true, includeInternal: true } };
    const first = await paseo.workspaces.list({ ...options, page: { limit: 200 }, subscribe: {} });
    const subscriptionId = first.subscription.subscriptionId;
    let connected = true;
    try {
      first.subscription.subscribe({
        snapshot: snapshot => snapshot.entries.forEach(protect),
        update: event => {
          if (event.type === "workspace_update" && event.payload.kind === "upsert") protect(event.payload.workspace);
        },
        error: () => { connected = false; },
      });
      first.entries.forEach(protect);
      let page = first.pageInfo;
      while (page.hasMore) {
        if (!page.nextCursor) throw new Error("Incomplete workspace list");
        const next = await paseo.workspaces.list({ ...options, page: { limit: 200, cursor: page.nextCursor } });
        next.entries.forEach(protect);
        page = next.pageInfo;
      }

      // Hidden projects never qualify. Preserve manual slots for re-added roots and avoid
      // writing project-order.json for every already-visible project.
      const [{ hiddenProjects }, state] = await Promise.all([readProjectOrder(), createSidebarStateStore().read()]);
      const hidden = new Set(hiddenProjects.filter(h => h.hostId === hostId).map(h => h.projectId));
      const pinned = new Set(state.pinnedProjects);
      const failures: { projectId: string; message: string }[] = [];
      let removed = 0;
      for (const { projectId, rootPath } of projects) {
        if (paths.get(projectId) !== rootPath || aliases.has(projectId) || chatPathKey(rootPath) === chatPathKey(CHAT_DIR)
          || pinned.has(projectOrderKey(hostId, rootPath)) || hidden.has(projectId) || occupied.has(projectId)) continue;
        paths.delete(projectId);
        try {
          const result = await daemon.onHost(hostId, async client => {
            if (!connected || first.subscription.subscriptionId !== subscriptionId) throw new Error("Workspace subscription lost");
            if (occupied.has(projectId)) return false;
            await client.removeProject(projectId);
            return true;
          }, DELETE_TIMEOUT_MS);
          if (result === null) throw new Error("Project host unavailable");
          if (result) removed++;
        } catch (error) {
          failures.push({ projectId, message: error instanceof Error ? error.message : String(error) });
        }
      }
      return { removed, failures, hiddenProjects };
    } finally {
      await first.subscription.release().catch(() => {});
    }
  });

  server.handle(projectWorktrees, async ({ cwds, fresh }, context) => {
    const hostId = ownHostId(context?.paseo);
    const worktrees = await lookUpWorktrees(cwds, fresh);
    return { hostId: await hostId, worktrees };
  });

  for (const [rpc, hidden] of [[hideProject, true], [unhideProject, false], [removeProject, true]] as const) {
    server.handle(rpc, async ({ projectId, hostId }) => {
      const projectHost = projectHostIdSchema.safeParse(hostId);
      if (!projectHost.success) {
        throw new Error("Project target host is required and must be 1–256 characters without whitespace.");
      }
      // Like order keys, visibility may name any project host. Only this RPC daemon's
      // sidebar preference file changes; no connection to the project's host is needed.
      return { ok: true as const, hiddenProjects: await setProjectHidden(projectHost.data, projectId, hidden) };
    });
  }
}
