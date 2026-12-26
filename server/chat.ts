import { mkdir } from "node:fs/promises";
import { homedir } from "node:os";
import { join, posix, win32 } from "node:path";
import type { PluginServerContext } from "@getpaseo/plugin/server";
import { ensureChatDir, remoteChatDir } from "../shared/chat/rpc";
import type { LocalDaemonPool } from "./core/local-daemon";

const folder = ".paseo-chat";
export const CHAT_DIR = join(homedir(), folder);

function remotePaths(path: string) {
  return posix.isAbsolute(path) && !path.startsWith("//") ? posix : win32;
}

export function registerChat(server: PluginServerContext, daemon: LocalDaemonPool) {
  server.handle(ensureChatDir, async ({ create }) => {
    if (create !== false) await mkdir(CHAT_DIR, { recursive: true });
    return { path: CHAT_DIR };
  });

  server.handle(remoteChatDir, async ({ hostId, create }) => {
    const result = await daemon.onAgentHost(hostId, async client => {
      if (client.getLastServerInfoMessage()?.serverId !== hostId) return null;
      if (client.invokePluginRpc && (await client.listPlugins?.())?.some(p => p.id === "tree-sidebar" && p.status === "running")) {
        return ensureChatDir.output.parse(await client.invokePluginRpc("tree-sidebar", ensureChatDir.name, { create }));
      }
      // A connected daemon need not have this plugin installed.
      if (create) {
        const created = await client.createProjectDirectory?.({ parentPath: "~", name: folder });
        if (!created?.directoryPath || (created.error && created.errorCode !== "directory_exists")) return null;
        return { path: created.directoryPath };
      }
      // Paseo's "~" browse returns only immediate children, with absolute paths.
      // Never trust a fuzzy name match or infer a home from another project's path.
      if (!client.getDirectorySuggestions) return null;
      const home = await client.getDirectorySuggestions({ query: "~", limit: 1, includeFiles: true });
      if (home.error) return null;
      const child = home.entries[0]?.path;
      if (!child) {
        // A home containing only hidden entries has no browse results. Explicit
        // retrieval can still resolve its hidden chat directory.
        const exact = await client.getDirectorySuggestions({ query: "~/.paseo-chat", limit: 1 });
        if (exact.error) return null;
        const path = exact.entries[0]?.path;
        if (!path) return { path: null };
        const paths = remotePaths(path);
        if (!paths.isAbsolute(path)) return null;
        const name = paths.basename(path);
        // A prefix match means the host is available but still needs its first chat.
        return { path: (paths === win32 ? name.toLowerCase() : name) === folder ? path : null };
      }
      const paths = remotePaths(child);
      return paths.isAbsolute(child) ? { path: paths.join(paths.dirname(child), folder) } : null;
    });
    if (!result) throw new Error("General folder unavailable");
    return result;
  });
}
