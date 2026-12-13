import { useEffect, useState } from "react";
import { getPaseoClient, useHosts } from "@getpaseo/plugin/client";

export type AgentActivity = "needs_input" | "waiting";
type HostActivity = ReadonlyMap<string, AgentActivity>;

// The directory exposes pending requests and finish subscriptions missing from PluginAgentSnapshot.
// A zero waitingOn is authoritative, even when a scheduled heartbeat is in the inventory.
function activity(agent: {
  pendingPermissions: readonly unknown[];
  waitingOn?: number;
  backgroundWork?: { runningCount?: number; count: number } | null;
}): AgentActivity | undefined {
  if (agent.pendingPermissions.length) return "needs_input";
  const count = agent.waitingOn ?? agent.backgroundWork?.runningCount ?? agent.backgroundWork?.count ?? 0;
  return count > 0 ? "waiting" : undefined;
}

export function useAgentActivity(): ReadonlyMap<string, HostActivity> {
  const hosts = useHosts();
  const onlineHosts = JSON.stringify(hosts.filter((host) => host.status === "online").map((host) => host.serverId).sort());
  const [byHost, setByHost] = useState<ReadonlyMap<string, HostActivity>>(new Map());

  useEffect(() => {
    const lifetime = new AbortController();
    setByHost(new Map());
    for (const hostId of JSON.parse(onlineHosts) as string[]) {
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
          filter: { statuses: ["running", "initializing", "idle"] },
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
            const seen = pageInfo?.nextCursor ? new Set<string>() : undefined;
            changed = seen;
            const initial = new Map<string, AgentActivity>();
            for (const { agent } of entries) {
              const value = activity(agent);
              if (value) initial.set(agent.id, value);
              seen?.add(agent.id);
            }
            publish(() => initial);
            if (!seen) return;
            async function loadMore(seen: Set<string>) {
              let cursor = pageInfo?.nextCursor;
              while (cursor && !lifetime.signal.aborted && changed === seen) {
                const page = await agents.list({ ...options, page: { limit: 200, cursor } });
                if (changed !== seen || lifetime.signal.aborted) return;
                const extra = new Map<string, AgentActivity>();
                for (const { agent } of page.entries) {
                  const value = activity(agent);
                  if (value && !seen.has(agent.id)) extra.set(agent.id, value);
                  seen.add(agent.id);
                }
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
            const value = update.kind === "upsert" ? activity(update.agent) : undefined;
            changed?.add(id);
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
            publish(() => new Map());
          },
        });
      }
      void observe().catch(() => publish(() => new Map()));
    }

    return () => lifetime.abort();
  }, [onlineHosts]);

  return byHost;
}
