// A connection to the daemon this plugin runs in, for the calls the plugin SDK does not offer yet
// (clearing unread marks, renaming an agent, listing provider sub-agents, inspecting heartbeat
// schedules, and removing a project from Paseo). It loads Paseo's own client from the host's
// installation, as the Project Groups plugin does, so nothing extra ships with the plugin.
// One connection is shared and closed when the plugin unloads; a failed call drops it so the next
// one reconnects.
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import type { HeartbeatRun } from "../../shared/agent-rpc.ts";
import type { ProviderSubagent } from "../../shared/running-items.ts";

export interface LocalDaemonScheduleSnapshot {
  readonly id: string;
  readonly name: string | null;
  readonly prompt: string;
  readonly status: "active" | "paused" | "completed";
  readonly cadence:
    | { readonly type: "every"; readonly everyMs: number }
    | { readonly type: "cron"; readonly expression: string; readonly timezone?: string };
  readonly nextRunAt: string | null;
  readonly lastRunAt: string | null;
  readonly target:
    | { readonly type: "agent"; readonly agentId: string }
    | { readonly type: "new-agent" };
  readonly runs: readonly HeartbeatRun[];
}

export interface LocalDaemon {
  connect(): Promise<void>;
  close(): Promise<void>;
  getLastServerInfoMessage(): { serverId?: string } | null;
  markWorkspaceUnread?(workspaceId: string): Promise<void>;
  clearAgentAttention(agentId: string | string[]): Promise<void>;
  updateAgent(agentId: string, updates: { name?: string; labels?: Record<string, string> }): Promise<void>;
  removeProject(projectId: string, requestId?: string): Promise<{ removedWorkspaceIds: string[] }>;
  listProviderSubagents?(parentAgentId: string): Promise<{ subagents: readonly ProviderSubagent[] }>;
  scheduleInspect?(options: { id: string }): Promise<{ schedule: LocalDaemonScheduleSnapshot | null; error: string | null }>;
}

export interface LocalDaemonPool {
  /** Runs `fn` on this daemon's connection. */
  call<T>(fn: (daemon: LocalDaemon) => Promise<T>, timeoutMs?: number): Promise<T>;
  /** Null when `hostId` is not this daemon: another host's ids must never be used here. */
  onHost<T>(hostId: string, fn: (daemon: LocalDaemon) => Promise<T>, timeoutMs?: number): Promise<T | null>;
  stop(): Promise<void>;
}

const TIMEOUT_MS = 10_000;

export async function connectLocalDaemon(clientId = "cid_tree_sidebar"): Promise<LocalDaemon> {
  const entry = process.argv[1];
  if (!entry) throw new Error("Paseo host modules are unavailable");
  const require = createRequire(entry);
  // Computed specifiers on purpose: these modules come from the host, never from the plugin.
  const load = (name: string) => import(pathToFileURL(require.resolve(name)).href);
  const [client, control, ws] = await Promise.all([
    load("@getpaseo/client/internal/daemon-client"),
    load("@getpaseo/server/daemon-control"),
    load("ws"),
  ]);
  const home = process.env.PASEO_HOME || control.resolvePaseoHome(process.env);
  const listen: string | undefined = (await control.readDaemonInstance(home))?.listen?.trim();
  if (!listen) throw new Error("Paseo daemon address is unavailable");
  const socketPath = listen.startsWith("unix://") || listen.startsWith("/") ? listen.replace(/^unix:\/\//, "") : undefined;
  const WebSocket = ws.default ?? ws.WebSocket;
  const daemon: LocalDaemon = new client.DaemonClient({
    url: socketPath ? `ws+unix://${socketPath}:/ws` : `ws://${listen}/ws`,
    clientId,
    clientType: "cli",
    localCredential: () => control.readLocalCredentialForTarget(home, listen) ?? undefined,
    connectTimeoutMs: TIMEOUT_MS,
    reconnect: { enabled: false },
    webSocketFactory: (target: string, config?: { headers?: Record<string, string>; protocols?: string[] }) =>
      new WebSocket(target, config?.protocols, { headers: config?.headers, ...(socketPath ? { socketPath } : {}) }),
  });
  try {
    await daemon.connect();
    return daemon;
  } catch (error) {
    await daemon.close().catch(() => {});
    throw error;
  }
}

/** Runs calls on this host's daemon over one shared connection. */
export function createLocalDaemonPool(connect: () => Promise<LocalDaemon> = () => connectLocalDaemon()): LocalDaemonPool {
  let connection: Promise<LocalDaemon> | null = null;
  let stopped = false;
  const drop = async (pending: Promise<LocalDaemon>) => {
    if (connection === pending) connection = null;
    await pending.then((daemon) => daemon.close()).catch(() => {});
  };
  async function runWithTimeout<T>(work: (daemon: LocalDaemon) => Promise<T>, timeoutMs = TIMEOUT_MS): Promise<T> {
    const pending = (connection ??= connect());
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([
        pending.then((daemon) => {
          if (stopped) throw new Error("Paseo daemon connection closed");
          return work(daemon);
        }),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new Error("Paseo daemon request timed out")), timeoutMs);
        }),
      ]);
    } catch (error) {
      await drop(pending);
      throw error;
    } finally {
      clearTimeout(timer);
    }
  }
  return {
    async call<T>(fn: (daemon: LocalDaemon) => Promise<T>, timeoutMs = TIMEOUT_MS): Promise<T> {
      if (stopped) throw new Error("Paseo daemon connection closed");
      return runWithTimeout(fn, timeoutMs);
    },
    async onHost<T>(hostId: string, fn: (daemon: LocalDaemon) => Promise<T>, timeoutMs = TIMEOUT_MS): Promise<T | null> {
      if (stopped) return null;
      return runWithTimeout(
        (daemon) => (stopped || daemon.getLastServerInfoMessage()?.serverId !== hostId ? Promise.resolve(null) : fn(daemon)),
        timeoutMs,
      );
    },
    async stop() {
      stopped = true;
      if (connection) await drop(connection);
    },
  };
}
