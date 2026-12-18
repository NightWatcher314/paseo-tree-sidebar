import type { PluginServerContext } from "@getpaseo/plugin/server";
import { undoWorkspaceArchive } from "../shared/archive-undo";
import type { LocalDaemonPool } from "./core/local-daemon";

export function registerArchiveUndo(server: PluginServerContext, daemon: LocalDaemonPool) {
  const pending = new Map<string, Promise<boolean | null>>();
  server.handle(undoWorkspaceArchive, async ({ hostId, workspaceId }) => {
    const key = JSON.stringify([hostId, workspaceId]);
    let request = pending.get(key);
    if (!request) {
      request = daemon.onAgentHost(hostId, async (client) => {
        const info = client.getLastServerInfoMessage();
        if (info?.serverId !== hostId || info.features?.workspaceArchiveUndo !== true ||
            typeof client.undoWorkspaceArchive !== "function") return false;
        // A rejected recovery must not drop the shared connection for the rest of the batch.
        try {
          await client.undoWorkspaceArchive(workspaceId);
          return true;
        } catch {
          return false;
        }
      }).finally(() => pending.delete(key));
      pending.set(key, request);
    }
    return { done: (await request) === true };
  });
}
