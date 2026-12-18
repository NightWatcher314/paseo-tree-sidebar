import type { PluginHandlerContext, PluginServerContext } from "@getpaseo/plugin/server";
import {
  inspectBackgroundWork,
  listHeartbeats,
  listProviderSubagents,
  markAgentsRead,
  markWorkspaceUnread,
  renameAgent,
  type BackgroundWorkInspectOutput,
} from "../shared/agent-rpc";
import type { ProviderSubagent } from "../shared/running-items.ts";
import {
  readOutputFileSlice,
  resolveClaudeTaskOutputFile,
  verifySafeOutputFile,
  type ResolvedOutputFile,
} from "./core/background-work-log.ts";
import { createLocalDaemonPool, type LocalDaemonPool } from "./core/local-daemon.ts";
import { ownHostId } from "./core/host-id.ts";

const RENAME_TIMEOUT_MS = 15_000;
const AGENT_INFO_TTL_MS = 15_000;
const MAX_CACHE_ENTRIES = 256;
const HEARTBEAT_PREFIX = "heartbeat:";
const SAFE_SCHEDULE_ID = /^[A-Za-z0-9_.:-]{1,128}$/;

interface CachedAgentInfo {
  readonly provider: string;
  readonly cwd: string;
  readonly sessionIds: readonly string[];
  readonly expiresAt: number;
}

interface CachedOutputPath extends ResolvedOutputFile {
  readonly provider: string;
}

export interface RegisterAgentOptions {
  readonly tmpDirs?: readonly string[];
  readonly uid?: number | null;
}

function setBounded<K, V>(map: Map<K, V>, key: K, value: V): void {
  if (map.has(key)) map.delete(key);
  map.set(key, value);
  while (map.size > MAX_CACHE_ENTRIES) {
    const oldest = map.keys().next().value;
    if (oldest === undefined) break;
    map.delete(oldest);
  }
}

export function registerAgent(
  server: PluginServerContext,
  daemon: LocalDaemonPool = createLocalDaemonPool(),
  options: RegisterAgentOptions = {},
): () => Promise<void> {
  const agentInfoCache = new Map<string, CachedAgentInfo>();
  const outputPathCache = new Map<string, CachedOutputPath>();
  const effectiveUid =
    options.uid !== undefined ? options.uid : typeof process.getuid === "function" ? process.getuid() : null;

  async function readAgentInfo(
    paseo: PluginHandlerContext["paseo"] | undefined,
    agentId: string,
  ): Promise<CachedAgentInfo | null> {
    const now = Date.now();
    const cached = agentInfoCache.get(agentId);
    if (cached && cached.expiresAt > now && cached.sessionIds.length > 0) return cached;
    if (!paseo) return null;
    try {
      const fetched = await paseo.agents.ref(agentId).refresh();
      const agent = fetched?.agent;
      if (!agent) return null;
      const sessionIds = [agent.runtimeInfo?.sessionId, agent.persistence?.sessionId].filter(
        (id): id is string => typeof id === "string" && id.trim().length > 0,
      );
      const info: CachedAgentInfo = {
        provider: agent.provider,
        cwd: agent.cwd,
        sessionIds: [...new Set(sessionIds)],
        expiresAt: now + AGENT_INFO_TTL_MS,
      };
      setBounded(agentInfoCache, agentId, info);
      return info;
    } catch {
      return null;
    }
  }

  server.handle(renameAgent, async ({ agentId, hostId, name }, context) => {
    const own = await ownHostId(context?.paseo);
    if (!own || own !== hostId) throw new Error("Renaming is only available for agents on this plugin's own host.");
    const done = await daemon.onHost(
      hostId,
      async (client) => {
        await client.updateAgent(agentId, { name });
        return true;
      },
      RENAME_TIMEOUT_MS,
    );
    if (done !== true) throw new Error("Renaming is only available for agents on this plugin's own host.");
    return { ok: true as const };
  });

  server.handle(markAgentsRead, async ({ hostId, agentIds }) => {
    const done = await daemon.onAgentHost(hostId, async (client) => {
      await client.clearAgentAttention([...new Set(agentIds)]);
      return true;
    });
    return { done: done === true };
  });

  server.handle(markWorkspaceUnread, async ({ hostId, workspaceId }) => {
    const done = await daemon.onHost(hostId, async (client) => {
      if (!client.markWorkspaceUnread) return false;
      await client.markWorkspaceUnread(workspaceId);
      return true;
    });
    return { done: done === true };
  });

  server.handle(listProviderSubagents, async ({ hostId, parentAgentIds }) => {
    const ids = [...new Set(parentAgentIds)];
    const listed = await daemon.onAgentHost(hostId, async (client) => {
      if (typeof client.listProviderSubagents !== "function") return null;
      const out: Record<string, ProviderSubagent[]> = {};
      await Promise.all(
        ids.map(async (parentAgentId) => {
          try {
            const payload = await client.listProviderSubagents!(parentAgentId);
            out[parentAgentId] = (payload.subagents ?? []).filter(
              (sub) => sub.status === "running" || sub.status === "failed",
            );
          } catch {
            // An archived or unknown parent has no live sub-agents to seed.
          }
        }),
      );
      return out;
    });
    if (!listed) return { done: false, subagents: {} };
    return { done: true, subagents: listed };
  });

  server.handle(listHeartbeats, async ({ hostId, agentIds }) => {
    const wanted = new Set(agentIds);
    const items = await daemon.onAgentHost(hostId, async (client) => {
      if (!client.scheduleList) return null;
      // Older hosts and restricted tokens may not expose the schedule directory.
      const data = await client.scheduleList().catch(() => null);
      if (!data || data.error) return null;
      return data.schedules.flatMap(({ id, target, status, name, createdAt, nextRunAt }) =>
        status === "active" && target.type === "agent" && wanted.has(target.agentId)
          ? [{ agentId: target.agentId, itemId: HEARTBEAT_PREFIX + id, name, createdAt, nextRunAt }]
          : []);
    });
    return { done: items !== null, items: items ?? [] };
  });

  server.handle(inspectBackgroundWork, async ({ hostId, agentId, itemId, offset, maxBytes }, context) => {
    if (itemId.startsWith(HEARTBEAT_PREFIX)) {
      const inspected = await daemon.onHost(hostId, async (client): Promise<BackgroundWorkInspectOutput> => {
        const scheduleId = itemId.slice(HEARTBEAT_PREFIX.length);
        if (!SAFE_SCHEDULE_ID.test(scheduleId) || typeof client.scheduleInspect !== "function") {
          return { done: true, provider: null, source: "none", log: null, heartbeat: null };
        }
        try {
          const res = await client.scheduleInspect({ id: scheduleId });
          const schedule = res?.schedule;
          if (!schedule || schedule.target.type !== "agent" || schedule.target.agentId !== agentId) {
            return { done: true, provider: null, source: "none", log: null, heartbeat: null };
          }
          return {
            done: true,
            provider: null,
            source: "heartbeat",
            log: null,
            heartbeat: {
              id: schedule.id,
              name: schedule.name,
              prompt: schedule.prompt,
              status: schedule.status,
              cadence: schedule.cadence,
              nextRunAt: schedule.nextRunAt,
              lastRunAt: schedule.lastRunAt,
              runs: [...schedule.runs].reverse(),
            },
          };
        } catch {
          return { done: true, provider: null, source: "none", log: null, heartbeat: null };
        }
      });
      if (!inspected) {
        return { done: false, provider: null, source: "none" as const, log: null, heartbeat: null };
      }
      return inspected;
    }

    const own = await ownHostId(context?.paseo);
    if (!own || own !== hostId) {
      return { done: false, provider: null, source: "none" as const, log: null, heartbeat: null };
    }

    const pathKey = `${hostId}\u0000${agentId}\u0000${itemId}`;
    const cachedPath = outputPathCache.get(pathKey);
    if (cachedPath) {
      const verified = await verifySafeOutputFile(cachedPath.claudeRoot, cachedPath.filePath, effectiveUid);
      if (verified) {
        try {
          const log = await readOutputFileSlice(verified, { offset, maxBytes });
          return { done: true, provider: cachedPath.provider, source: "output-file" as const, log, heartbeat: null };
        } catch {
          outputPathCache.delete(pathKey);
        }
      } else {
        outputPathCache.delete(pathKey);
      }
    }

    const agentInfo = await readAgentInfo(context?.paseo, agentId);
    if (!agentInfo) {
      return { done: true, provider: null, source: "none" as const, log: null, heartbeat: null };
    }
    if (agentInfo.provider === "claude" || agentInfo.provider.startsWith("claude")) {
      const resolved = await resolveClaudeTaskOutputFile({
        cwd: agentInfo.cwd,
        sessionIds: agentInfo.sessionIds,
        itemId,
        tmpDirs: options.tmpDirs,
        uid: effectiveUid,
      });
      if (resolved) {
        setBounded(outputPathCache, pathKey, { ...resolved, provider: agentInfo.provider });
        try {
          const log = await readOutputFileSlice(resolved.filePath, { offset, maxBytes });
          return { done: true, provider: agentInfo.provider, source: "output-file" as const, log, heartbeat: null };
        } catch {
          outputPathCache.delete(pathKey);
        }
      }
    }
    return { done: true, provider: agentInfo.provider, source: "none" as const, log: null, heartbeat: null };
  });

  return () => daemon.stop();
}
