import type { PluginServerContext } from "@getpaseo/plugin/server";
import { deleteEmptyProjects, deleteProject, hideProject, unhideProject, projectWorktrees, projectHostIdSchema, removeProject } from "../shared/project-rpc";
import { cleanEmptyProjects } from "./empty-projects";
import { createLocalDaemonPool, type LocalDaemonPool } from "./core/local-daemon.ts";
import { ownHostId } from "./core/host-id.ts";
import { setProjectHidden } from "./project-order";
import { lookUpWorktrees } from "./core/worktree.ts";

const DELETE_TIMEOUT_MS = 60_000;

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

  server.handle(deleteEmptyProjects, (input, { paseo }) => cleanEmptyProjects(input, paseo, daemon));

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
