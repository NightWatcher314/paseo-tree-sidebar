import type { PluginServerContext } from "@getpaseo/plugin/server";
import { z } from "zod";
import { liveWorkspaces } from "../shared/live-workspaces";
import type { LocalDaemonPool } from "./core/local-daemon";

const activity = z.object({ workspaceIds: z.array(z.string().min(1)) });

/** One lookup per host and operation. Never open browsers or ask for page state. */
export function registerLiveWorkspaces(server: PluginServerContext, daemon: LocalDaemonPool) {
  server.handle(liveWorkspaces, async ({ hostId, verify }) => {
    const workspaceIds = await daemon.onAgentHost(hostId, async client => {
      if (client.getLastServerInfoMessage()?.serverId !== hostId || !client.listPlugins) return null;
      try {
        const browser = (await client.listPlugins()).find(item => item.id === "live-browser");
        if (!browser || browser.status === "disabled") return [];
        if (browser.status !== "running" || !client.invokePluginRpc) return null;
        const result = await client.invokePluginRpc("live-browser", "browser.active_workspaces", verify ? { verify } : {});
        return activity.parse(result).workspaceIds;
      } catch {
        // Older installations lack this method. Preserve the shared daemon channel.
        return null;
      }
    });
    return { workspaceIds };
  });
}
