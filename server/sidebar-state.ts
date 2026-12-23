import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { adoptLegacyFile, dataFile, legacyDataFiles } from "./core/data-dir.ts";
import { replaceStateFile } from "./core/replace-state-file.ts";
import type { PluginServerContext } from "@getpaseo/plugin/server";
import { agentPinnedAt, AGENT_PINNED_AT, LEGACY_AGENT_PINNED_AT } from "../shared/agent-rpc";
import { ownHostId } from "./core/host-id.ts";
import {
  EMPTY_COLLAPSE_STATE,
  applySidebarAction,
  changeSidebarState,
  mergeMigratedPins,
  SidebarCollapseStateSchema,
  getSidebarState,
  normalizeCollapseState,
  setSidebarState,
  type SidebarCollapseState,
} from "../shared/sidebar-state";

const DEFAULT_FILE = dataFile("sidebar-state.json");

export interface SidebarStateStore {
  read(): Promise<SidebarCollapseState>;
  write(next: SidebarCollapseState): Promise<SidebarCollapseState>;
  /** Reads, changes and writes in one step, queued with the other writes. */
  update(change: (current: SidebarCollapseState) => Promise<SidebarCollapseState | null>): Promise<SidebarCollapseState>;
}

/** `legacy`: files from the plugin's earlier names, adopted when `filePath` does not exist yet. */
export function createSidebarStateStore(
  filePath = DEFAULT_FILE,
  legacy: readonly string[] = filePath === DEFAULT_FILE ? legacyDataFiles("sidebar-state.json") : [],
): SidebarStateStore {
  let writes = 0;
  let queue: Promise<unknown> = Promise.resolve();
  let adopted: Promise<void> | undefined;

  // Adopt an earlier name's file before the first read or write, so a write cannot shadow it.
  const adopt = () => (adopted ??= adoptLegacyFile(filePath, legacy).catch(() => {}));

  async function read(): Promise<SidebarCollapseState> {
    await adopt();
    try {
      const raw = JSON.parse(await readFile(filePath, "utf8")) as unknown;
      const parsed = SidebarCollapseStateSchema.safeParse(raw);
      return parsed.success ? normalizeCollapseState(parsed.data) : EMPTY_COLLAPSE_STATE;
    } catch {
      return EMPTY_COLLAPSE_STATE;
    }
  }

  async function writeNow(next: SidebarCollapseState): Promise<SidebarCollapseState> {
    await adopt();
    const normalized = normalizeCollapseState(next);
    await mkdir(dirname(filePath), { recursive: true });
    const tmp = `${filePath}.${process.pid}.${++writes}.tmp`;
    await writeFile(tmp, JSON.stringify(normalized, null, 2));
    await replaceStateFile(tmp, filePath);
    return normalized;
  }

  function queued(op: () => Promise<SidebarCollapseState>): Promise<SidebarCollapseState> {
    const next = queue.then(op);
    queue = next.catch(() => {});
    return next;
  }

  // Preserve newer preferences omitted by a legacy whole-state save.
  const write = (next: SidebarCollapseState) =>
    queued(async () => {
      const current = await read();
      return writeNow({
        ...next,
        pinGroups: next.pinGroups ?? current.pinGroups,
        mainChats: next.mainChats ?? current.mainChats,
        separateWorkspaces: next.separateWorkspaces ?? current.separateWorkspaces,
        pinnedProjects: next.pinnedProjects ?? current.pinnedProjects,
        pinnedHosts: next.pinnedHosts ?? current.pinnedHosts,
        agentPinsMigrated: next.agentPinsMigrated || current.agentPinsMigrated,
      });
    });

  const update = (change: (current: SidebarCollapseState) => Promise<SidebarCollapseState | null>) =>
    queued(async () => {
      const current = await read();
      const next = await change(current);
      return next ? writeNow(next) : current;
    });

  return { read, write, update };
}

type PaseoApi = Parameters<Parameters<PluginServerContext["handle"]>[1]>[1]["paseo"];

const PAGE_LIMIT = 200;
const MAX_AGENT_PAGES = 50;

interface PinnedAgent {
  readonly id: string;
  readonly pinnedAt: string;
}

/** This daemon's agents pinned in their metadata (before 0.8.2), oldest pin first. */
export async function agentMetadataPins(paseo: PaseoApi): Promise<PinnedAgent[]> {
  const pins: PinnedAgent[] = [];
  let cursor: string | null = null;
  for (let page = 0; page < MAX_AGENT_PAGES; page++) {
    const result: Awaited<ReturnType<PaseoApi["agents"]["list"]>> = await paseo.agents.list({
      filter: { includeArchived: true },
      page: cursor ? { limit: PAGE_LIMIT, cursor } : { limit: PAGE_LIMIT },
    });
    for (const entry of result.entries ?? []) {
      const agent = entry.agent as { id: string; metadata?: Record<string, unknown> | null };
      const pinnedAt = agentPinnedAt(agent.metadata);
      if (pinnedAt) pins.push({ id: agent.id, pinnedAt });
    }
    cursor = result.pageInfo?.hasMore ? result.pageInfo.nextCursor : null;
    if (!cursor) break;
  }
  return pins.sort((a, b) => a.pinnedAt.localeCompare(b.pinnedAt));
}

/**
 * Pins to the pinned section once lived in agent metadata, which the app does not always send
 * back after a reload (#36). They now live in this file; the first read moves the old ones here,
 * then clears them from the agents. The move waits until this daemon's host id is known, as a
 * pin is saved under its agent's ref key.
 */
async function moveAgentMetadataPins(store: SidebarStateStore, paseo: PaseoApi | undefined): Promise<SidebarCollapseState> {
  const state = await store.read();
  if (state.agentPinsMigrated || !paseo) return state;
  const hostId = await ownHostId(paseo);
  if (!hostId) return state;
  let found: PinnedAgent[] = [];
  const next = await store.update(async (current) => {
    if (current.agentPinsMigrated) return null;
    found = await agentMetadataPins(paseo);
    return mergeMigratedPins(current, found.map((pin) => JSON.stringify([hostId, pin.id])));
  });
  for (const pin of found) {
    // Best effort: nothing reads these keys any more.
    void paseo.agents
      .ref(pin.id)
      .setMetadata({ [AGENT_PINNED_AT]: null, [LEGACY_AGENT_PINNED_AT]: null })
      .catch(() => {});
  }
  return next;
}

export function registerSidebarState(server: PluginServerContext, filePath = DEFAULT_FILE) {
  const store = createSidebarStateStore(filePath);
  server.handle(getSidebarState, async (_input, context) =>
    moveAgentMetadataPins(store, context?.paseo).catch(() => store.read()),
  );
  server.handle(setSidebarState, async (input) => store.write(input));
  server.handle(changeSidebarState, async (change) =>
    store.update(async (current) => applySidebarAction(current, change)),
  );
}
