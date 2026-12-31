import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { adoptLegacyFile, dataFile, legacyDataFiles } from "./core/data-dir.ts";
import { replaceStateFile } from "./core/replace-state-file.ts";
import type { PluginServerContext } from "@getpaseo/plugin/server";
import { capNodeOrders, getProjectOrder, mergeNodeOrders, pruneNodeOrders, saveNodeOrders, setHostOrder, setNodeOrder, setProjectOrder } from "../shared/project-order";
import { hiddenProjectKey, hiddenProjectSchema, type HiddenProject } from "../shared/project-rpc";

/** Beside the daemon's own data, so a second daemon home keeps its own order. */
const FILE = dataFile("project-order.json");

interface Stored {
  order: string[];
  nodes: Record<string, string[]>;
  hiddenProjects: HiddenProject[];
  /** Host server ids in manual order. */
  hosts: string[];
}

const strings = (value: unknown): string[] =>
  Array.isArray(value) ? value.filter((k): k is string => typeof k === "string" && k.length > 0) : [];

let migration: Promise<void> | undefined;

function migrateOrder(): Promise<void> {
  return adoptLegacyFile(FILE, legacyDataFiles("project-order.json"));
}

export async function readProjectOrder(): Promise<Stored> {
  migration ??= migrateOrder().catch((error: unknown) => {
    migration = undefined;
    throw error;
  });
  await migration;
  try {
    const value = JSON.parse(await readFile(FILE, "utf8")) as { order?: unknown; nodes?: unknown; hiddenProjects?: unknown; hosts?: unknown };
    const rawNodes: Record<string, string[]> = {};
    if (value.nodes && typeof value.nodes === "object") {
      for (const [group, list] of Object.entries(value.nodes)) {
        const keys = strings(list);
        if (keys.length > 0) rawNodes[group] = keys;
      }
    }
    const hidden = new Map<string, HiddenProject>();
    for (const entry of Array.isArray(value.hiddenProjects) ? value.hiddenProjects : []) {
      const parsed = hiddenProjectSchema.safeParse(entry);
      if (parsed.success) hidden.set(hiddenProjectKey(parsed.data.hostId, parsed.data.projectId), parsed.data);
    }
    return {
      order: strings(value.order), nodes: capNodeOrders(rawNodes), hiddenProjects: [...hidden.values()], hosts: strings(value.hosts),
    };
  } catch {
    // No file yet, or a broken one: the default order.
    return { order: [], nodes: {}, hiddenProjects: [], hosts: [] };
  }
}

let writes = 0;
async function write(stored: Stored) {
  await mkdir(dirname(FILE), { recursive: true });
  // Written whole, then renamed over, so a crash never leaves half a file.
  const tmp = `${FILE}.${process.pid}.${++writes}.tmp`;
  // An empty host order stays off disk, so files without host ordering keep their old shape.
  const { hosts, ...rest } = stored;
  await writeFile(tmp, JSON.stringify(hosts.length ? stored : rest, null, 2));
  await replaceStateFile(tmp, FILE);
}

// Changes run one at a time: each reads the file, changes one part, and writes it back.
let queue: Promise<unknown> = Promise.resolve();
function update(change: (stored: Stored) => boolean | void): Promise<Stored> {
  const next = queue.then(async () => {
    const stored = await readProjectOrder();
    const changed = change(stored);
    if (changed !== false) await write(stored);
    return stored;
  });
  queue = next.catch(() => {});
  return next;
}

/** Stores any project's host namespace in this daemon's view preferences, using the order write queue. */
export async function setProjectHidden(hostId: string, projectId: string, hidden: boolean): Promise<HiddenProject[]> {
  const key = hiddenProjectKey(hostId, projectId);
  const stored = await update((stored) => {
    stored.hiddenProjects = stored.hiddenProjects.filter((entry) => hiddenProjectKey(entry.hostId, entry.projectId) !== key);
    if (hidden) stored.hiddenProjects.push({ hostId, projectId });
  });
  return stored.hiddenProjects;
}

function saveGroups(changes: Record<string, string[]>) {
  return update((stored) => {
    stored.nodes = mergeNodeOrders(stored.nodes, changes);
  });
}

export function registerProjectOrder(server: PluginServerContext) {
  server.handle(getProjectOrder, async () => readProjectOrder());
  server.handle(setProjectOrder, async ({ order }) => {
    await update((stored) => {
      stored.order = order;
    });
    return { order };
  });
  server.handle(setHostOrder, async ({ hosts }) => {
    await update((stored) => {
      stored.hosts = hosts;
    });
    return { hosts };
  });
  server.handle(setNodeOrder, async ({ group, order }) => {
    await saveGroups({ [group]: order });
    return { ok: true as const };
  });
  server.handle(saveNodeOrders, async ({ nodes }) => {
    if (Object.keys(nodes).length) await saveGroups(nodes);
    return { ok: true as const };
  });
  server.handle(pruneNodeOrders, async ({ groups }) => {
    if (groups.length === 0) return { ok: true as const };
    await update((stored) => {
      let removed = false;
      for (const group of groups) {
        if (group in stored.nodes) {
          delete stored.nodes[group];
          removed = true;
        }
      }
      return removed;
    });
    return { ok: true as const };
  });
}
