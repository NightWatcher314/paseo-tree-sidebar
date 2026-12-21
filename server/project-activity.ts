// Tracks project-level activity events (agent turns + new sessions) within a 48h window,
// persisted alongside sidebar state so frecency sorting survives daemon restarts.
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import type { PluginHookAgent, PluginServerContext } from "@getpaseo/plugin/server";
import { dataFile } from "./core/data-dir.ts";
import { ownHostId } from "./core/host-id.ts";
import { replaceStateFile } from "./core/replace-state-file.ts";
import { getWorktreeInfo } from "./core/worktree.ts";
import { projectOrderKey } from "../shared/project-order";
import {
  ACTIVITY_WINDOW_MS,
  getProjectActivity,
  pruneActivityEvents,
  pruneProjectTimestamps,
  watchProjectActivity,
  type ProjectActivitySnapshot,
} from "../shared/project-activity";

const STORE_VERSION = 1;
const PAGE_LIMIT = 200;
const MAX_PAGES = 20;
const WORKSPACE_CACHE_TTL_MS = 30_000;
const SEED_DEDUPE_WINDOW_MS = 5_000;

interface StoredActivity {
  version: number;
  seeded: boolean;
  events: Record<string, number[]>;
}

const EMPTY_STORED: StoredActivity = { version: STORE_VERSION, seeded: false, events: {} };

export interface ProjectActivityStore {
  read(now?: number): Promise<StoredActivity>;
  recordEvent(projectKey: string, timestamp?: number): Promise<ProjectActivitySnapshot>;
  seedOnce(collect: () => Promise<Record<string, number[]>>, now?: number): Promise<ProjectActivitySnapshot>;
  subscribe(listener: (snapshot: ProjectActivitySnapshot) => void): () => void;
  clearSubscribers(): void;
}

export function createProjectActivityStore(
  filePath?: string,
  nowFn: () => number = Date.now,
): ProjectActivityStore {
  let writes = 0;
  let queue: Promise<unknown> = Promise.resolve();
  const listeners = new Set<(snapshot: ProjectActivitySnapshot) => void>();

  const targetPath = () => filePath ?? dataFile("project-activity.json");

  function notify(snapshot: ProjectActivitySnapshot): void {
    for (const listener of listeners) {
      try {
        listener(snapshot);
      } catch {
        // Ignore individual subscriber errors so other listeners still receive updates.
      }
    }
  }

  async function readRaw(now: number): Promise<StoredActivity> {
    try {
      const raw = JSON.parse(await readFile(targetPath(), "utf8")) as {
        version?: unknown;
        seeded?: unknown;
        events?: unknown;
      };
      const rawEvents =
        raw.events && typeof raw.events === "object" && !Array.isArray(raw.events)
          ? (raw.events as Record<string, readonly number[]>)
          : {};
      return {
        version: STORE_VERSION,
        seeded: raw.seeded === true,
        events: pruneActivityEvents(rawEvents, now),
      };
    } catch {
      return { ...EMPTY_STORED, events: {} };
    }
  }

  async function writeRaw(stored: StoredActivity, now: number): Promise<StoredActivity> {
    const path = targetPath();
    const clean: StoredActivity = {
      version: STORE_VERSION,
      seeded: stored.seeded,
      events: pruneActivityEvents(stored.events, now),
    };
    await mkdir(dirname(path), { recursive: true });
    const tmp = `${path}.${process.pid}.${++writes}.tmp`;
    await writeFile(tmp, JSON.stringify(clean, null, 2));
    await replaceStateFile(tmp, path);
    return clean;
  }

  function queued<T>(op: () => Promise<T>): Promise<T> {
    const next = queue.then(op);
    queue = next.catch(() => {});
    return next;
  }

  const read = (now = nowFn()) => readRaw(now);

  const recordEvent = (projectKey: string, timestamp = nowFn()): Promise<ProjectActivitySnapshot> =>
    queued(async () => {
      const now = Math.max(nowFn(), timestamp);
      const current = await readRaw(now);
      const existing = current.events[projectKey] ?? [];
      const nextEvents = {
        ...current.events,
        [projectKey]: pruneProjectTimestamps([...existing, timestamp], now),
      };
      const saved = await writeRaw({ ...current, events: nextEvents }, now);
      const snapshot: ProjectActivitySnapshot = { events: saved.events };
      notify(snapshot);
      return snapshot;
    });

  const seedOnce = (
    collect: () => Promise<Record<string, number[]>>,
    now = nowFn(),
  ): Promise<ProjectActivitySnapshot> =>
    queued(async () => {
      const current = await readRaw(now);
      if (current.seeded) return { events: current.events };
      const seededEvents = await collect();
      const merged: Record<string, number[]> = { ...current.events };
      for (const [key, timestamps] of Object.entries(seededEvents)) {
        const existing = merged[key] ?? [];
        const combined = [...existing];
        for (const ts of timestamps) {
          if (!combined.some((prev) => Math.abs(prev - ts) < SEED_DEDUPE_WINDOW_MS)) {
            combined.push(ts);
          }
        }
        const pruned = pruneProjectTimestamps(combined, now);
        if (pruned.length > 0) merged[key] = pruned;
      }
      const saved = await writeRaw({ version: STORE_VERSION, seeded: true, events: merged }, now);
      const snapshot: ProjectActivitySnapshot = { events: saved.events };
      notify(snapshot);
      return snapshot;
    });

  const subscribe = (listener: (snapshot: ProjectActivitySnapshot) => void): (() => void) => {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  };

  const clearSubscribers = () => {
    listeners.clear();
  };

  return { read, recordEvent, seedOnce, subscribe, clearSubscribers };
}

type PaseoApi = Parameters<Parameters<PluginServerContext["handle"]>[1]>[1]["paseo"];

interface WorkspaceSummary {
  id: string;
  projectRootPath?: string | null;
  background?: boolean;
  lastUserMessageAt?: string | null;
}

interface AgentSummary {
  id: string;
  workspaceId?: string | null;
  cwd?: string;
  createdAt?: string | null;
  background?: boolean;
  archivedAt?: string | null;
}

/** Resolves a project's canonical root path, folding linked git worktrees back into their main checkout. */
async function canonicalProjectRoot(path: string, fromWorkspaceRoot: boolean): Promise<string> {
  const info = await getWorktreeInfo(path).catch(() => ({ kind: "none" as const }));
  if (info.kind === "git") {
    if (!fromWorkspaceRoot || !info.isMain) return info.mainWorktreePath;
  }
  return path;
}

/** Lists live workspaces from this daemon. */
async function listWorkspaces(paseo: PaseoApi): Promise<WorkspaceSummary[]> {
  const out: WorkspaceSummary[] = [];
  let cursor: string | null = null;
  for (let page = 0; page < MAX_PAGES; page++) {
    const result: Awaited<ReturnType<PaseoApi["workspaces"]["list"]>> = await paseo.workspaces.list({
      page: cursor ? { limit: PAGE_LIMIT, cursor } : { limit: PAGE_LIMIT },
    });
    for (const entry of (result.entries ?? []) as WorkspaceSummary[]) {
      out.push(entry);
    }
    cursor = result.pageInfo?.hasMore ? result.pageInfo.nextCursor : null;
    if (!cursor) break;
  }
  return out;
}

/** Lists non-archived agents from this daemon. */
async function listAgents(paseo: PaseoApi): Promise<AgentSummary[]> {
  const out: AgentSummary[] = [];
  let cursor: string | null = null;
  for (let page = 0; page < MAX_PAGES; page++) {
    const result: Awaited<ReturnType<PaseoApi["agents"]["list"]>> = await paseo.agents.list({
      filter: { includeArchived: false },
      page: cursor ? { limit: PAGE_LIMIT, cursor } : { limit: PAGE_LIMIT },
    });
    for (const entry of result.entries ?? []) {
      const agent = (entry as { agent?: AgentSummary }).agent;
      if (agent) out.push(agent);
    }
    cursor = result.pageInfo?.hasMore ? result.pageInfo.nextCursor : null;
    if (!cursor) break;
  }
  return out;
}

export interface RegisterProjectActivityOptions {
  readonly filePath?: string;
  readonly now?: () => number;
}

export function registerProjectActivity(
  server: PluginServerContext,
  options?: RegisterProjectActivityOptions,
): () => void {
  const nowFn = options?.now ?? Date.now;
  const store = createProjectActivityStore(options?.filePath, nowFn);
  const workspaceRoots = new Map<string, string>();
  let workspaceCacheExpiresAt = 0;

  async function refreshWorkspaceRoots(paseo: PaseoApi): Promise<void> {
    try {
      const workspaces = await listWorkspaces(paseo);
      workspaceRoots.clear();
      for (const ws of workspaces) {
        if (ws.id && ws.projectRootPath) workspaceRoots.set(ws.id, ws.projectRootPath);
      }
      workspaceCacheExpiresAt = nowFn() + WORKSPACE_CACHE_TTL_MS;
    } catch {
      // Fall back to agent.cwd when workspace listing is unavailable.
    }
  }

  async function resolveProjectKeyForAgent(agent: PluginHookAgent, paseo: PaseoApi): Promise<string | null> {
    const hostId = await ownHostId(paseo);
    if (!hostId) return null;

    let rootPath: string | null = null;
    let fromWorkspaceRoot = false;
    if (agent.workspaceId) {
      if (!workspaceRoots.has(agent.workspaceId) || nowFn() > workspaceCacheExpiresAt) {
        await refreshWorkspaceRoots(paseo);
      }
      const cached = workspaceRoots.get(agent.workspaceId);
      if (cached) {
        rootPath = cached;
        fromWorkspaceRoot = true;
      }
    }
    if (!rootPath && agent.cwd) {
      rootPath = agent.cwd;
    }
    if (!rootPath) return null;

    const canonical = await canonicalProjectRoot(rootPath, fromWorkspaceRoot);
    return projectOrderKey(hostId, canonical);
  }

  async function ensureSeeded(paseo: PaseoApi | undefined): Promise<ProjectActivitySnapshot> {
    const now = nowFn();
    const current = await store.read(now);
    if (current.seeded || !paseo) return { events: current.events };
    const hostId = await ownHostId(paseo);
    if (!hostId) return { events: current.events };

    return store
      .seedOnce(async () => {
        const cutoff = now - ACTIVITY_WINDOW_MS;
        const collected: Record<string, number[]> = {};
        const add = (key: string, ts: number) => {
          if (!Number.isFinite(ts) || ts <= cutoff) return;
          (collected[key] ??= []).push(ts);
        };

        const workspaces = await listWorkspaces(paseo).catch(() => [] as WorkspaceSummary[]);
        const wsRootById = new Map<string, string>();
        for (const ws of workspaces) {
          if (ws.id && ws.projectRootPath) {
            wsRootById.set(ws.id, ws.projectRootPath);
            workspaceRoots.set(ws.id, ws.projectRootPath);
          }
          if (ws.background || !ws.projectRootPath || !ws.lastUserMessageAt) continue;
          const ts = Date.parse(ws.lastUserMessageAt);
          if (!Number.isFinite(ts) || ts <= cutoff) continue;
          const canonical = await canonicalProjectRoot(ws.projectRootPath, true);
          add(projectOrderKey(hostId, canonical), ts);
        }
        if (workspaces.length > 0) {
          workspaceCacheExpiresAt = nowFn() + WORKSPACE_CACHE_TTL_MS;
        }

        const agents = await listAgents(paseo).catch(() => [] as AgentSummary[]);
        for (const agent of agents) {
          if (agent.background || agent.archivedAt || !agent.createdAt) continue;
          const ts = Date.parse(agent.createdAt);
          if (!Number.isFinite(ts) || ts <= cutoff) continue;
          const wsRoot = agent.workspaceId ? wsRootById.get(agent.workspaceId) : undefined;
          const rawRoot = wsRoot ?? agent.cwd;
          if (!rawRoot) continue;
          const canonical = await canonicalProjectRoot(rawRoot, Boolean(wsRoot));
          add(projectOrderKey(hostId, canonical), ts);
        }

        return collected;
      }, now)
      .catch(() => ({ events: current.events }));
  }

  async function recordAgentEvent(agent: PluginHookAgent, paseo: PaseoApi): Promise<void> {
    if (agent.background) return;
    const key = await resolveProjectKeyForAgent(agent, paseo);
    if (!key) return;
    await store.recordEvent(key, nowFn());
  }

  const unhookTurn = server.addHook("agent.turn.before", async ({ agent }, { paseo }) => {
    await recordAgentEvent(agent, paseo).catch((error: unknown) => {
      console.warn("[tree-sidebar] could not record turn activity:", error);
    });
  });

  const unhookCreate = server.addHook("agent.create.after", async ({ agent }, { paseo }) => {
    await recordAgentEvent(agent, paseo).catch((error: unknown) => {
      console.warn("[tree-sidebar] could not record session creation activity:", error);
    });
  });

  server.handle(getProjectActivity, async (_input, context) => ensureSeeded(context?.paseo));

  server.handle(watchProjectActivity, (_input, { push, signal, paseo }) => {
    const unsubscribe = store.subscribe((snapshot) => {
      if (!signal.aborted) void push(snapshot).catch(() => {});
    });
    signal.addEventListener("abort", unsubscribe, { once: true });
    void ensureSeeded(paseo)
      .then((snapshot) => {
        if (!signal.aborted) void push(snapshot).catch(() => {});
      })
      .catch(() => {});
  });

  return () => {
    unhookTurn();
    unhookCreate();
    store.clearSubscribers();
  };
}
