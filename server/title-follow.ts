// When the title plugin (paseo-custom-title) writes an AI title to a workspace, the agent that
// workspace's row stands for takes the same name, so Paseo's tabs agree with the sidebar. A manual
// rename in Tree Sidebar already sets both; this covers the titles the AI writes on its own.
import type { PluginServerContext } from "@getpaseo/plugin/server";
import { renameAgentOnThisHost } from "./agent";

/** Written by the title plugin with each title it generates. */
export const GENERATED_AT_META_KEY = "paseo-custom-title.generatedAt";
const PARENT_AGENT_ID_LABEL = "paseo.parent-agent-id";
const MAX_NAME_LENGTH = 80;
/** Paseo's largest page. */
const PAGE_LIMIT = 200;
const MAX_AGENT_PAGES = 20;

type PaseoApi = Parameters<Parameters<PluginServerContext["handle"]>[1]>[1]["paseo"];

/** A stamp this recent when the watcher starts is a title written for the turn that started it. */
const START_GRACE_MS = 60_000;

export interface FollowAgent {
  id: string;
  workspaceId?: string;
  title?: string | null;
  createdAt?: string | null;
  archivedAt?: string | null;
  background?: boolean;
  labels?: Record<string, string> | null;
}

export interface FollowWorkspace {
  id: string;
  title?: string | null;
  metadata?: Record<string, unknown> | null;
}

/** The title plugin's stamp of its last title for a workspace, or null. */
export function generatedStamp(workspace: FollowWorkspace): string | null {
  const value = workspace.metadata?.[GENERATED_AT_META_KEY];
  return typeof value === "string" && value ? value : null;
}

/**
 * The agent a workspace's row stands for, by the sidebar's rule: the earliest live agent in it
 * whose parent is not a live agent (a sub-agent sits under its parent instead).
 */
export function carrierAgent<A extends FollowAgent>(agents: readonly A[], workspaceId: string): A | null {
  const live = agents.filter((a) => !a.archivedAt && !a.background);
  const liveIds = new Set(live.map((a) => a.id));
  const roots = live.filter((a) => {
    if (a.workspaceId !== workspaceId) return false;
    const parent = a.labels?.[PARENT_AGENT_ID_LABEL]?.trim();
    return !parent || parent === a.id || !liveIds.has(parent);
  });
  roots.sort((x, y) => Date.parse(x.createdAt ?? "") - Date.parse(y.createdAt ?? "") || x.id.localeCompare(y.id));
  return roots[0] ?? null;
}

/** The name to give the carrier, or null when it already has it or the title is unusable. */
export function followName(workspace: FollowWorkspace, agent: FollowAgent | null): string | null {
  const title = workspace.title?.trim().slice(0, MAX_NAME_LENGTH).trim();
  if (!title || !agent || agent.title?.trim() === title) return null;
  return title;
}

/**
 * Watches this daemon's workspaces once something gives it the Paseo API (a hook or an RPC).
 * Stamps seen at start are only recorded: a title written before Tree Sidebar was running is
 * left alone, like any name changed since.
 */
export function createTitleFollower(rename: (agentId: string, name: string) => Promise<void> = renameAgentOnThisHost, enabled: () => Promise<boolean> = async () => true) {
  const stamps = new Map<string, string | null>();
  let started: Promise<void> | null = null;
  let release: (() => void) | null = null;
  let disposed = false;
  let startedAt = 0;

  async function follow(paseo: PaseoApi, workspace: FollowWorkspace) {
    if (!(await enabled())) return;
    const agents: FollowAgent[] = [];
    let cursor: string | null = null;
    // The daemon pages at most 200; a few pages cover every live agent.
    for (let page = 0; page < MAX_AGENT_PAGES; page++) {
      const result: Awaited<ReturnType<PaseoApi["agents"]["list"]>> = await paseo.agents.list({
        filter: { includeArchived: false },
        page: cursor ? { limit: PAGE_LIMIT, cursor } : { limit: PAGE_LIMIT },
      });
      for (const entry of result.entries ?? []) agents.push(entry.agent);
      cursor = result.pageInfo?.hasMore ? result.pageInfo.nextCursor : null;
      if (!cursor) break;
    }
    const agent = carrierAgent(agents, workspace.id);
    const name = followName(workspace, agent);
    if (agent && name && await enabled()) await rename(agent.id, name);
  }

  function seen(paseo: PaseoApi, workspace: FollowWorkspace, initial: boolean) {
    const stamp = generatedStamp(workspace);
    const before = stamps.get(workspace.id);
    stamps.set(workspace.id, stamp);
    if (!stamp || stamp === before) return;
    if (initial && !(Date.parse(stamp) >= startedAt - START_GRACE_MS)) return;
    follow(paseo, workspace).catch((error: unknown) => {
      console.warn("[tree-sidebar] could not give the agent its workspace's AI title:", error);
    });
  }

  function start(paseo: PaseoApi): Promise<void> {
    if (disposed) return Promise.resolve();
    started ??= (async () => {
      startedAt = Date.now();
      try {
        const result = await paseo.workspaces.list({ page: { limit: PAGE_LIMIT }, subscribe: {} });
        for (const ws of (result.entries ?? []) as FollowWorkspace[]) seen(paseo, ws, true);
        const subscription = (result as { subscription?: SubscriptionLike }).subscription;
        if (!subscription) return;
        subscription.subscribe({
          snapshot: (snap) => {
            for (const ws of (snap.entries ?? []) as FollowWorkspace[]) seen(paseo, ws, !stamps.has(ws.id));
          },
          update: (message) => {
            if (message.type !== "workspace_update") return;
            const payload = message.payload as { kind: string; id?: string; workspace?: FollowWorkspace };
            if (payload.kind === "remove" && payload.id) stamps.delete(payload.id);
            // A workspace first seen now (new, or past the first page) counts only a fresh stamp.
            else if (payload.kind === "upsert" && payload.workspace) seen(paseo, payload.workspace, !stamps.has(payload.workspace.id));
          },
        });
        release = () => subscription.release();
      } catch (error) {
        console.warn("[tree-sidebar] title follower could not watch workspaces:", error);
        started = null;
      }
    })();
    return started;
  }

  return {
    start,
    dispose() {
      disposed = true;
      release?.();
      release = null;
    },
  };
}

interface SubscriptionLike {
  subscribe(handlers: {
    snapshot(snap: { entries?: unknown[] }): void;
    update(message: { type: string; payload: unknown }): void;
  }): void;
  release(): void;
}

export function registerTitleFollow(server: PluginServerContext, enabled: () => Promise<boolean>): () => void {
  const follower = createTitleFollower(renameAgentOnThisHost, enabled);
  // Titles are generated after a turn or for a new workspace; either hook brings the API.
  server.addHook("agent.turn.after", async (_event, { paseo }) => {
    void follower.start(paseo);
  });
  server.addHook("workspace.create.after", async (_event, { paseo }) => {
    void follower.start(paseo);
  });
  return () => follower.dispose();
}
