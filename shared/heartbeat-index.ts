import type { HeartbeatTime } from "./agent-rpc";
import type { BackgroundWorkItem } from "./running-items";
import type { ProjectTree, TreeNode } from "./tree";

export type ScheduledTask = Omit<HeartbeatTime, "agentId"> & { readonly agentKey: string };

/** Display fallback while an agent's own live task list is loading or unavailable.
 * Stop controls require a live item. */
export function scheduledItem(task: ScheduledTask): BackgroundWorkItem {
  return { id: task.itemId, kind: "heartbeat", description: task.name, startedAt: task.createdAt };
}

export interface HeartbeatHost {
  hostId: string;
  agents: Map<string, string>;
  counts: number[];
}

/** Use the live reference key. Two hosts can have agents and schedules with the same ids. */
export function heartbeatHosts(
  work: ReadonlyMap<string, number>,
  refs: ReadonlyMap<string, { hostId: string; id: string }>,
  online: ReadonlySet<string>,
): HeartbeatHost[] {
  const groups = new Map<string, HeartbeatHost>();
  for (const [key, count] of work) {
    const ref = refs.get(key);
    if (!ref || !online.has(ref.hostId)) continue;
    let group = groups.get(ref.hostId);
    if (!group) groups.set(ref.hostId, group = { hostId: ref.hostId, agents: new Map(), counts: [] });
    group.agents.set(ref.id, key);
    group.counts.push(count);
  }
  return [...groups.values()];
}

export interface HeartbeatSnapshot {
  readonly items: readonly HeartbeatTime[];
  readonly time: number;
}

/** Changing a host's set of background jobs starts a new query. Keep the last good
 * list until it resolves, but never borrow another host's data or keep offline hosts. */
export function reconcileHeartbeats(
  hosts: readonly HeartbeatHost[],
  results: readonly { data?: { done: boolean; items: readonly HeartbeatTime[] }; dataUpdatedAt: number }[],
  previous: ReadonlyMap<string, HeartbeatSnapshot>,
  now: number,
): ReadonlyMap<string, HeartbeatSnapshot> {
  const current = new Map<string, HeartbeatSnapshot>();
  for (const [i, { hostId, agents }] of hosts.entries()) {
    const result = results[i];
    const prior = previous.get(hostId);
    const snapshot = result?.data?.done && (!prior || result.dataUpdatedAt >= prior.time)
      ? { items: result.data.items, time: result.dataUpdatedAt } : prior;
    if (!snapshot || now - snapshot.time > 10 * 60_000) continue;
    current.set(hostId, { time: snapshot.time, items: snapshot.items.filter((item) => agents.has(item.agentId)) });
  }
  return current;
}

export function sameScheduledTasks(a: readonly ScheduledTask[], b: readonly ScheduledTask[]): boolean {
  return a.length === b.length && a.every((v, i) =>
    v.agentKey === b[i]!.agentKey && v.itemId === b[i]!.itemId && v.name === b[i]!.name &&
    v.createdAt === b[i]!.createdAt && v.nextRunAt === b[i]!.nextRunAt);
}

/** A timer is a plan, not a busy or waiting conversation. Its path ends at its workspace. */
export function indexHeartbeats(
  blocks: readonly ProjectTree[],
  hosts: readonly HeartbeatHost[],
  lists: readonly (readonly HeartbeatTime[] | undefined)[],
  now = Date.now(),
): ReadonlyMap<string, readonly ScheduledTask[]> {
  const rows = new Map<string, ScheduledTask[]>();
  for (const [i, host] of hosts.entries()) {
    for (const { agentId, itemId, name, createdAt, nextRunAt } of lists[i] ?? []) {
      const agentKey = host.agents.get(agentId);
      if (!agentKey) continue;
      let items = rows.get(agentKey);
      if (!items) rows.set(agentKey, items = []);
      items.push({ agentKey, itemId, name, createdAt,
        nextRunAt: nextRunAt && Date.parse(nextRunAt) > now ? nextRunAt : null });
    }
  }
  if (!rows.size) return rows;
  function visit(node: TreeNode): ScheduledTask[] | undefined {
    const key = node.kind === "agent" ? node.key : node.agentKey;
    let tasks = key && !node.contextOnly ? rows.get(key) : undefined;
    let joined = false;
    for (const child of node.children) {
      const below = visit(child);
      if (!below) continue;
      if (!tasks) tasks = below;
      else {
        if (!joined) tasks = tasks.slice();
        tasks.push(...below);
        joined = true;
      }
    }
    if (tasks) rows.set(node.key, tasks);
    else if (node.contextOnly) rows.delete(node.key);
    return tasks;
  }
  for (const block of blocks) block.roots.forEach(visit);
  return rows;
}

/** Cadence changes do not always generate background-work events. One timer per host,
 * refreshing just after the earliest firing, with a quiet fallback for cadence edits. */
export function heartbeatRefreshMs(items?: readonly HeartbeatTime[], now = Date.now()): number {
  let delay = 5 * 60_000;
  for (const item of items ?? []) {
    if (!item.nextRunAt) continue;
    const until = Date.parse(item.nextRunAt) - now;
    if (until > -60_000) delay = Math.min(delay, Math.max(15_000, until + 1_000));
  }
  return delay;
}

/** Device-local time. Do not present a missed or unknown firing as the next one. */
export function nextRunText(iso: string | null | undefined, now = Date.now()): string | null {
  if (!iso) return null;
  const date = new Date(iso);
  if (!(date.getTime() > now)) return null;
  const pad = (n: number) => String(n).padStart(2, "0");
  const day = date.toDateString() === new Date(now).toDateString() ? "" : `${date.getMonth() + 1}/${date.getDate()} `;
  return `${day}${pad(date.getHours())}:${pad(date.getMinutes())}`;
}
