import { useEffect, useState } from "react";
import { getPaseoClient, useHosts } from "@getpaseo/plugin/client";
import { directoryActivity, type AgentActivity } from "../shared/session-status";
import { failureCategory } from "../shared/capsule-details";
import type { MutableKeyedStore } from "./keyed-store";

export interface AgentDetails {
  readonly startedAt: string | null;
  readonly waitingOn: number;
  readonly failure: ReturnType<typeof failureCategory>;
  readonly failedAt: string | null;
}

type DirectoryAgent = {
  id: string;
  status: string;
  activeTurn?: { startedAt: string | null } | null;
  waitingOn?: number;
  lastError?: string;
  attentionReason?: string | null;
  attentionTimestamp?: string | null;
};

type HostActivity = ReadonlyMap<string, AgentActivity>;

export function useAgentActivity(details: MutableKeyedStore<AgentDetails>): ReadonlyMap<string, HostActivity> {
  const hosts = useHosts();
  const onlineHosts = JSON.stringify(hosts.filter((host) => host.status === "online").map((host) => host.serverId).sort());
  const [byHost, setByHost] = useState<ReadonlyMap<string, HostActivity>>(new Map());

  useEffect(() => {
    const lifetime = new AbortController();
    setByHost(new Map());
    // Raw directory snapshots stay out of React state. Only open detail rows observe this store.
    const cache = new Map<string, AgentDetails>();
    details.setMap(new Map());
    for (const hostId of JSON.parse(onlineHosts) as string[]) {
      const detailKeys = new Set<string>();
      let dirty = false;
      function remember(id: string, agent?: DirectoryAgent) {
        const key = JSON.stringify([hostId, id]);
        const previous = cache.get(key);
        const failed = agent?.status === "error" || agent?.attentionReason === "error";
        const startedAt = agent?.activeTurn?.startedAt ?? null;
        const waitingOn = agent?.waitingOn ?? 0;
        const failure = failed ? failureCategory(agent?.lastError) : null;
        const failedAt = agent?.attentionReason === "error" ? agent.attentionTimestamp ?? null : null;
        if (!startedAt && !waitingOn && !failure && !failedAt) {
          if (!previous) return;
          detailKeys.delete(key);
          cache.delete(key);
        } else {
          if (previous?.startedAt === startedAt && previous.waitingOn === waitingOn &&
              previous.failure === failure && previous.failedAt === failedAt) return;
          cache.set(key, { startedAt, waitingOn, failure, failedAt });
          detailKeys.add(key);
        }
        dirty = true;
      }
      function clearDetails() {
        for (const key of detailKeys) cache.delete(key);
        if (detailKeys.size) dirty = true;
        detailKeys.clear();
      }
      function flushDetails() {
        if (dirty && !lifetime.signal.aborted) details.setMap(new Map(cache));
        dirty = false;
      }
      const publish = (change: (previous: HostActivity) => HostActivity) => {
        if (lifetime.signal.aborted) return;
        setByHost((current) => {
          if (lifetime.signal.aborted) return current;
          const previous = current.get(hostId) ?? new Map<string, AgentActivity>();
          const next = change(previous);
          if (next === previous || (next.size === 0 && !current.has(hostId))) return current;
          const result = new Map(current);
          if (next.size === 0) result.delete(hostId);
          else result.set(hostId, next);
          return result;
        });
      };

      async function observe() {
        const agents = getPaseoClient(hostId).agents;
        const options = {
          filter: { statuses: ["running", "initializing", "idle", "error"] },
          signal: lifetime.signal,
        } satisfies Parameters<typeof agents.list>[0];
        const { subscription } = await agents.list({ ...options, subscribe: {} });
        if (lifetime.signal.aborted) {
          await subscription.release();
          return;
        }
        // Later pages must never overwrite live updates or a new snapshot after reconnect.
        let changed: Set<string> | undefined;
        subscription.subscribe({
          snapshot({ entries, pageInfo }) {
            clearDetails();
            const seen = pageInfo?.nextCursor ? new Set<string>() : undefined;
            changed = seen;
            const initial = new Map<string, AgentActivity>();
            for (const { agent } of entries) {
              remember(agent.id, agent);
              const value = directoryActivity(agent);
              if (value) initial.set(agent.id, value);
              seen?.add(agent.id);
            }
            flushDetails();
            publish(() => initial);
            if (!seen) return;
            async function loadMore(seen: Set<string>) {
              let cursor = pageInfo?.nextCursor;
              while (cursor && !lifetime.signal.aborted && changed === seen) {
                const page = await agents.list({ ...options, page: { limit: 200, cursor } });
                if (changed !== seen || lifetime.signal.aborted) return;
                const extra = new Map<string, AgentActivity>();
                for (const { agent } of page.entries) {
                  if (seen.has(agent.id)) continue;
                  remember(agent.id, agent);
                  const value = directoryActivity(agent);
                  if (value) extra.set(agent.id, value);
                  seen.add(agent.id);
                }
                flushDetails();
                if (extra.size) publish((previous) => new Map([...previous, ...extra]));
                cursor = page.pageInfo.nextCursor;
              }
            }
            void loadMore(seen)
              .catch(() => { /* Keep live updates and the pages already received. */ })
              .finally(() => { if (changed === seen) changed = undefined; });
          },
          update(message) {
            if (message.type !== "agent_update") return;
            const update = message.payload;
            const id = update.kind === "upsert" ? update.agent.id : update.agentId;
            const value = update.kind === "upsert" ? directoryActivity(update.agent) : undefined;
            changed?.add(id);
            remember(id, update.kind === "upsert" ? update.agent : undefined);
            flushDetails();
            publish((previous) => {
              if (previous.get(id) === value) return previous;
              const next = new Map(previous);
              if (value) next.set(id, value);
              else next.delete(id);
              return next;
            });
          },
          error() {
            changed = undefined;
            clearDetails();
            flushDetails();
            publish(() => new Map());
          },
        });
      }
      void observe().catch(() => publish(() => new Map()));
    }

    return () => lifetime.abort();
  }, [onlineHosts, details]);

  return byHost;
}
