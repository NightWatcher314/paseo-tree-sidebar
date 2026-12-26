// A connection to the daemon this plugin runs in, for the calls the plugin SDK does not offer yet
// (clearing unread marks, renaming an agent, listing provider sub-agents, inspecting heartbeat
// schedules, and removing a project from Paseo). It loads Paseo's own client from the host's
// installation, as the Project Groups plugin does, so nothing extra ships with the plugin.
// One connection is shared and closed when the plugin unloads; a failed call drops it so the next
// one reconnects.
import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import { connect } from "node:net";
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
  getLastServerInfoMessage(): { serverId?: string; features?: { workspaceArchiveUndo?: boolean } } | null;
  undoWorkspaceArchive?(workspaceId: string): Promise<void>;
  markWorkspaceUnread?(workspaceId: string): Promise<void>;
  getDirectorySuggestions?(input: { query: string; limit: number; includeFiles?: boolean }): Promise<{
    entries: readonly { path: string }[]; error: string | null;
  }>;
  createProjectDirectory?(input: { parentPath: string; name: string }): Promise<{
    directoryPath: string | null; errorCode?: string | null; error: string | null;
  }>;
  listPlugins?(): Promise<readonly { id: string; status: string }[]>;
  invokePluginRpc?(pluginId: string, method: string, input: unknown): Promise<unknown>;
  listHosts?(): Promise<{ hosts: readonly { serverId: string | null; status: string }[] }>;
  clearAgentAttention(agentId: string | string[]): Promise<void>;
  updateAgent(agentId: string, updates: { name?: string; labels?: Record<string, string> }): Promise<void>;
  removeProject(projectId: string, requestId?: string): Promise<{ removedWorkspaceIds: string[] }>;
  listProviderSubagents?(parentAgentId: string): Promise<{ subagents: readonly ProviderSubagent[] }>;
  scheduleList?(): Promise<{
    schedules: readonly (Pick<LocalDaemonScheduleSnapshot, "id" | "status" | "name" | "target" | "nextRunAt"> & { createdAt: string })[];
    error: string | null;
  }>;
  scheduleInspect?(options: { id: string }): Promise<{ schedule: LocalDaemonScheduleSnapshot | null; error: string | null }>;
}

type AgentClient = Pick<LocalDaemon,
  "clearAgentAttention" | "listProviderSubagents" | "scheduleList" | "getLastServerInfoMessage" | "undoWorkspaceArchive"
  | "listPlugins" | "invokePluginRpc" | "getDirectorySuggestions" | "createProjectDirectory"
>;

export interface LocalDaemonPool {
  /** Runs `fn` on this daemon's connection. */
  call<T>(fn: (daemon: LocalDaemon) => Promise<T>, timeoutMs?: number): Promise<T>;
  /** Null when `hostId` is not this daemon: another host's ids must never be used here. */
  onHost<T>(hostId: string, fn: (daemon: LocalDaemon) => Promise<T>, timeoutMs?: number): Promise<T | null>;
  /** Status, read actions, archive undo and heartbeat summaries can use connected-host routes. */
  onAgentHost<T>(hostId: string, fn: (client: AgentClient) => Promise<T>): Promise<T | null>;
  stop(): Promise<void>;
}

const TIMEOUT_MS = 10_000;

function hostModule(name: string) {
  const entry = process.argv[1];
  if (!entry) throw new Error("Paseo host modules are unavailable");
  const require = createRequire(entry);
  // Computed specifiers on purpose: these modules come from the host, never from the plugin.
  return import(pathToFileURL(require.resolve(name)).href);
}

// The public PaseoApi still lacks mark-read and listProviderSubagents. Borrow a virtual
// session on the existing daemon link for each batch, using the same transport as hosts.client.
async function agentRoute(origin: LocalDaemon, hostId: string): Promise<LocalDaemon> {
  const [{ DaemonClient }, { createHostChannelTransport }] = await Promise.all([
    hostModule("@getpaseo/client/internal/daemon-client"),
    hostModule("@getpaseo/client/node"),
  ]);
  const clientId = randomUUID();
  return new DaemonClient({
    url: "ws://routed-host/ws",
    clientId,
    transportFactory: createHostChannelTransport(origin, hostId, clientId, null),
    connectTimeoutMs: TIMEOUT_MS,
    reconnect: { enabled: false },
  });
}

export async function connectLocalDaemon(clientId = "cid_tree_sidebar"): Promise<LocalDaemon> {
  const [client, control, ws] = await Promise.all([
    hostModule("@getpaseo/client/internal/daemon-client"),
    hostModule("@getpaseo/server/daemon-control"),
    hostModule("ws"),
  ]);
  const home = process.env.PASEO_HOME || control.resolvePaseoHome(process.env);
  const instance = await control.readDaemonInstance(home);
  const ownerEndpoint: string | undefined = instance?.ownerEndpoint?.trim();
  const listen: string | undefined = instance?.listen?.trim();
  const targetAddress = ownerEndpoint || listen;
  if (!targetAddress) throw new Error("Paseo daemon address is unavailable");
  const socketPath = targetAddress.startsWith("unix://")
    ? targetAddress.slice("unix://".length)
    : targetAddress.startsWith("pipe://")
      ? targetAddress.slice("pipe://".length)
      : targetAddress.startsWith("/") || targetAddress.startsWith("\\\\.\\pipe\\")
        ? targetAddress
        : undefined;
  const WebSocket = ws.default ?? ws.WebSocket;
  const readLocalCredential = typeof control.readLocalCredentialForTarget === "function"
    ? control.readLocalCredentialForTarget
    : undefined;
  const daemon: LocalDaemon = new client.DaemonClient({
    url: socketPath ? "ws://localhost/ws" : `ws://${targetAddress}/ws`,
    clientId,
    clientType: "cli",
    ...(socketPath || !readLocalCredential ? {} : {
      localCredential: () => readLocalCredential(home, targetAddress) ?? undefined,
    }),
    connectTimeoutMs: TIMEOUT_MS,
    reconnect: { enabled: false },
    webSocketFactory: (target: string, config?: { headers?: Record<string, string>; protocols?: string[] }) =>
      new WebSocket(target, config?.protocols, {
        headers: config?.headers,
        ...(socketPath ? { createConnection: () => connect(socketPath) } : {}),
      }),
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
export function createLocalDaemonPool(
  connect: () => Promise<LocalDaemon> = () => connectLocalDaemon(),
  route = agentRoute,
): LocalDaemonPool {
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
    async onAgentHost<T>(hostId: string, fn: (client: AgentClient) => Promise<T>) {
      if (stopped) return null;
      return runWithTimeout(async (origin) => {
        if (origin.getLastServerInfoMessage()?.serverId === hostId) return fn(origin);
        const directory = await origin.listHosts?.();
        if (!directory?.hosts.some((host) => host.serverId === hostId && host.status === "online")) return null;
        const remote = await route(origin, hostId);
        try {
          await remote.connect();
          if (remote.getLastServerInfoMessage()?.serverId !== hostId) return null;
          return await fn(remote);
        } finally {
          await remote.close();
        }
      });
    },
    async stop() {
      stopped = true;
      if (connection) await drop(connection);
    },
  };
}
