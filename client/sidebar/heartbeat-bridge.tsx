import { memo, useEffect, useMemo, useRef } from "react";
import { queryOptions, useQueries } from "@tanstack/react-query";
import { useRpc, type AgentRef } from "@getpaseo/plugin/client";
import { listHeartbeats } from "../../shared/agent-rpc";
import {
  heartbeatHosts, heartbeatRefreshMs, indexHeartbeats, reconcileHeartbeats,
  type HeartbeatSnapshot, type ScheduledTask,
} from "../../shared/heartbeat-index";
import type { ProjectTree } from "../../shared/tree";
import type { MutableKeyedStore } from "../keyed-store";

/** Folded chats have no mounted background rows. Discover their timers through the host,
 * never by subscribing to every chat. Refreshes only notify rows whose schedules changed. */
export const HeartbeatBridge = memo(function HeartbeatBridge({ enabled, work, refs, online, blocks, store }: {
  enabled: boolean;
  work: ReadonlyMap<string, number>;
  refs: ReadonlyMap<string, AgentRef>;
  online: ReadonlySet<string>;
  blocks: readonly ProjectTree[];
  store: MutableKeyedStore<readonly ScheduledTask[]>;
}) {
  const read = useRpc(listHeartbeats);
  const hosts = useMemo(() => enabled ? heartbeatHosts(work, refs, online) : [], [enabled, work, refs, online]);
  const previous = useRef<ReadonlyMap<string, HeartbeatSnapshot>>(new Map());
  const results = useQueries({
    queries: hosts.map(({ hostId, agents, counts }) => {
      const agentIds = [...agents.keys()];
      return queryOptions({
        queryKey: ["tree-sidebar", "heartbeats", hostId, agentIds, counts],
        queryFn: () => read({ hostId, agentIds }),
        retry: false,
        refetchInterval: ({ state }) => state.status === "error" || !state.data?.done
          ? 60_000 : heartbeatRefreshMs(state.data.items),
      });
    }),
  });
  useEffect(() => {
    const now = Date.now();
    const current = reconcileHeartbeats(hosts, results, previous.current, now);
    previous.current = current;
    store.setMap(indexHeartbeats(blocks, hosts, hosts.map(({ hostId }) => current.get(hostId)?.items), now));
  }, [blocks, hosts, results, store]);
  return null;
});
