import type { PluginHandlerContext, PluginServerContext } from "@getpaseo/plugin/server";
import { ownHostId } from "./core/host-id.ts";
import { retitleAvailability } from "../shared/retitle-signal";

const CACHE_MS = 5_000;

/** The title plugin that answers Tree Sidebar's retitle signal, matched by install id or by where it came from. */
const TITLE_PLUGIN = "paseo-custom-title";

function mentionsTitlePlugin(id: string, entry: Record<string, unknown>): boolean {
  if (id === TITLE_PLUGIN) return true;
  return ["source", "path", "remote", "url"].some((key) => {
    const value = entry[key];
    return typeof value === "string" && value.includes(TITLE_PLUGIN);
  });
}

/**
 * Whether the daemon configuration runs a title plugin: plugins are switched on globally and an
 * entry for `paseo-custom-title` is not disabled. Enabled is not the same as running; the client
 * still confirms each request was picked up.
 */
export function titlePluginEnabled(config: unknown): boolean {
  if (!config || typeof config !== "object") return false;
  const { pluginsEnabled, plugins } = config as { pluginsEnabled?: unknown; plugins?: unknown };
  if (pluginsEnabled !== true || !plugins || typeof plugins !== "object") return false;
  return Object.entries(plugins as Record<string, unknown>).some(
    ([id, entry]) =>
      !!entry &&
      typeof entry === "object" &&
      (entry as { enabled?: unknown }).enabled !== false &&
      mentionsTitlePlugin(id, entry as Record<string, unknown>),
  );
}

export function registerRetitle(server: PluginServerContext) {
  let cached: { at: number; available: boolean } | null = null;
  async function available(paseo: PluginHandlerContext["paseo"] | undefined): Promise<boolean> {
    const now = Date.now();
    if (cached && now - cached.at < CACHE_MS) return cached.available;
    let result = false;
    try {
      const response = await paseo?.config.get();
      result = titlePluginEnabled(response?.config);
    } catch {
      result = false;
    }
    cached = { at: now, available: result };
    return result;
  }
  server.handle(retitleAvailability, async (_input, context) => ({
    hostId: await ownHostId(context?.paseo),
    available: await available(context?.paseo),
  }));
}
