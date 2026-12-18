import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { getPaseoClient, useHosts, useRpc, type AgentRef } from "@getpaseo/plugin/client";
import { listProviderSubagents } from "../shared/agent-rpc";
import {
  applySubagentUpdate,
  clearFailed,
  dismissSubagent,
  seedSubagents,
  type BackgroundWorkItem,
  type ProviderSubagent,
  type ProviderSubagentUpdate,
  type SubagentIndex,
} from "../shared/running-items";
import { backgroundWorkStore } from "./background-work-store";

const EMPTY: SubagentIndex = new Map();
const NO_WORK: readonly BackgroundWorkItem[] = [];
const NOOP_UNSUBSCRIBE = () => {};
const AGENT_KEY_SEP = "\u0000";

// The host can disappear or replace its client after the render snapshot.
function isHostUnavailable(error: unknown): boolean {
  return /^(?:Error: )?(?:Paseo host is disconnected|Unknown Paseo host|Paseo client is released|Paseo connection changed; call getPaseoClient again):/.test(String(error));
}

function agentBucketKey(hostId: string, agentId: string): string {
  return `${hostId}${AGENT_KEY_SEP}${agentId}`;
}

export interface ProviderSubagents {
  /** Host id → sub-agent index, as of the latest update. */
  readonly byHost: ReadonlyMap<string, SubagentIndex>;
  /** Increments when an event stream establishes or reconnects so host lists can resync. */
  readonly syncEpoch: ReadonlyMap<string, number>;
  /** The latest sub-agents of one agent; unchanged agents keep the same map. */
  forAgent(ref: AgentRef): ReadonlyMap<string, ProviderSubagent> | undefined;
  /** Called after any agent's sub-agents change (legacy broad subscription). */
  subscribe(listener: () => void): () => void;
  /** Per-agent subscription — notifies only when this specific `(hostId, agentId)` map changes. */
  subscribeAgent(hostId: string, agentId: string, listener: () => void): () => void;
  /** Forgets a parent's failed sub-agents; called when the user opens the parent. */
  acknowledge(ref: AgentRef): void;
  /** Dismisses one failed sub-agent from its parent's list. */
  dismiss(ref: AgentRef, subagentId: string): void;
  seedHostBatch(
    hostId: string,
    lists: Readonly<Record<string, readonly ProviderSubagent[]>>,
    options: { readonly includeFailedFor: ReadonlySet<string>; readonly requestedAt: string },
  ): void;
}

/**
 * Provider sub-agents per host, from `agent.provider_subagents.update` events.
 *
 * Stored in a ref + per-agent listener buckets (NOT React state) so incoming sub-agent events
 * NEVER re-render the root sidebar component — only the single row subscribed to the affected
 * parent agent updates via `useSyncExternalStore`.
 */
export function useProviderSubagents(enabled: boolean): ProviderSubagents {
  const hosts = useHosts();
  const onlineHosts = JSON.stringify(hosts.filter((host) => host.status === "online").map((host) => host.serverId).sort());
  const [syncEpoch, setSyncEpoch] = useState<ReadonlyMap<string, number>>(() => new Map());
  const byHostRef = useRef<ReadonlyMap<string, SubagentIndex>>(new Map());
  const globalListeners = useRef(new Set<() => void>());
  const agentListeners = useRef(new Map<string, Set<() => void>>());

  const notifyAllChanged = useCallback(
    (previous: ReadonlyMap<string, SubagentIndex>, next: ReadonlyMap<string, SubagentIndex>) => {
      if (previous === next) return;
      const toNotify: Array<() => void> = [];
      agentListeners.current.forEach((listeners, bucketKey) => {
        const sep = bucketKey.indexOf(AGENT_KEY_SEP);
        if (sep <= 0) return;
        const hostId = bucketKey.slice(0, sep);
        const agentId = bucketKey.slice(sep + 1);
        if (previous.get(hostId)?.get(agentId) !== next.get(hostId)?.get(agentId)) {
          listeners.forEach((listener) => toNotify.push(listener));
        }
      });
      globalListeners.current.forEach((listener) => toNotify.push(listener));
      for (let i = 0; i < toNotify.length; i += 1) toNotify[i]!();
    },
    [],
  );

  const notifyAgent = useCallback((hostId: string, agentId: string) => {
    const bucket = agentListeners.current.get(agentBucketKey(hostId, agentId));
    const toNotify: Array<() => void> = [];
    bucket?.forEach((listener) => toNotify.push(listener));
    globalListeners.current.forEach((listener) => toNotify.push(listener));
    for (let i = 0; i < toNotify.length; i += 1) toNotify[i]!();
  }, []);

  const applyHostChange = useCallback(
    (hostId: string, fn: (index: SubagentIndex) => SubagentIndex, affectedParentId?: string) => {
      const current = byHostRef.current;
      const index = current.get(hostId) ?? EMPTY;
      const next = fn(index);
      if (next === index) return;
      const result = new Map(current);
      if (next.size === 0) result.delete(hostId);
      else result.set(hostId, next);
      byHostRef.current = result;
      if (affectedParentId) {
        notifyAgent(hostId, affectedParentId);
      } else {
        notifyAllChanged(current, result);
      }
    },
    [notifyAgent, notifyAllChanged],
  );

  useEffect(() => {
    const previous = byHostRef.current;
    if (previous.size > 0) {
      const cleared = new Map<string, SubagentIndex>();
      byHostRef.current = cleared;
      notifyAllChanged(previous, cleared);
    }
    if (!enabled) return;
    const lifetime = new AbortController();
    for (const hostId of JSON.parse(onlineHosts) as string[]) {
      try {
        const subscription = getPaseoClient(hostId).observeEvents(["agent.provider_subagents.update"], { signal: lifetime.signal });
        lifetime.signal.addEventListener("abort", () => void subscription.release().catch(() => {}), { once: true });
        subscription.subscribe({
          snapshot() {
            if (!lifetime.signal.aborted) {
              setSyncEpoch((prev) => new Map(prev).set(hostId, (prev.get(hostId) ?? 0) + 1));
            }
          },
          update(message) {
            if (lifetime.signal.aborted || message.type !== "agent.provider_subagents.update") return;
            const update = message.payload as ProviderSubagentUpdate;
            if (update.kind === "timeline") return;
            const parentId = update.kind === "remove" ? update.parentAgentId : update.subagent.parentAgentId;
            applyHostChange(hostId, (index) => applySubagentUpdate(index, update), parentId);
          },
          error() {},
        });
      } catch (error) {
        if (!isHostUnavailable(error)) throw error;
      }
    }
    return () => lifetime.abort();
  }, [onlineHosts, enabled, applyHostChange, notifyAllChanged]);

  const forAgent = useCallback((ref: AgentRef) => byHostRef.current.get(ref.hostId)?.get(ref.id), []);
  const subscribe = useCallback((listener: () => void) => {
    globalListeners.current.add(listener);
    return () => {
      globalListeners.current.delete(listener);
    };
  }, []);
  const subscribeAgent = useCallback((hostId: string, agentId: string, listener: () => void) => {
    const key = agentBucketKey(hostId, agentId);
    let set = agentListeners.current.get(key);
    if (!set) {
      set = new Set();
      agentListeners.current.set(key, set);
    }
    set.add(listener);
    return () => {
      const current = agentListeners.current.get(key);
      if (!current) return;
      current.delete(listener);
      if (current.size === 0) agentListeners.current.delete(key);
    };
  }, []);
  const acknowledge = useCallback(
    (ref: AgentRef) => applyHostChange(ref.hostId, (index) => clearFailed(index, ref.id), ref.id),
    [applyHostChange],
  );
  const dismiss = useCallback(
    (ref: AgentRef, subagentId: string) => applyHostChange(ref.hostId, (index) => dismissSubagent(index, ref.id, subagentId), ref.id),
    [applyHostChange],
  );
  const seedHostBatch = useCallback(
    (
      hostId: string,
      lists: Readonly<Record<string, readonly ProviderSubagent[]>>,
      options: { readonly includeFailedFor: ReadonlySet<string>; readonly requestedAt: string },
    ) => {
      applyHostChange(hostId, (currentIndex) => {
        let index = currentIndex;
        for (const [parentAgentId, list] of Object.entries(lists)) {
          index = seedSubagents(index, parentAgentId, list, {
            includeFailed: options.includeFailedFor.has(parentAgentId),
            requestedAt: options.requestedAt,
          });
        }
        return index;
      });
    },
    [applyHostChange],
  );

  return useMemo(
    () => ({
      get byHost() {
        return byHostRef.current;
      },
      syncEpoch,
      forAgent,
      subscribe,
      subscribeAgent,
      acknowledge,
      dismiss,
      seedHostBatch,
    }),
    [syncEpoch, forAgent, subscribe, subscribeAgent, acknowledge, dismiss, seedHostBatch],
  );
}

/** Batch cold-start and reconnect snapshots by host. The plugin SDK only streams updates. */
export function useSyncHostSubagents(
  enabled: boolean,
  subagents: ProviderSubagents,
  candidates: ReadonlyMap<string, ReadonlySet<string>>,
): void {
  const invoke = useRpc(listProviderSubagents);
  const seeded = useRef(new Map<string, { epoch: number; ids: Set<string> }>()).current;
  // A new candidate or another host's snapshot must not invalidate in-flight requests.
  useEffect(() => () => seeded.clear(), [enabled, seeded]);
  useEffect(() => {
    if (!enabled) return;
    for (const [hostId, epoch] of subagents.syncEpoch) {
      const includeFailedFor = candidates.get(hostId) ?? new Set<string>();
      const tracked = subagents.byHost.get(hostId)?.keys() ?? [];
      const previous = seeded.get(hostId);
      const seen = previous?.epoch === epoch ? previous.ids : new Set<string>();
      seeded.set(hostId, { epoch, ids: seen });
      const pending = [...new Set([...includeFailedFor, ...tracked])].filter((id) => !seen.has(id));
      if (!pending.length) continue;
      for (const id of pending) seen.add(id);
      const seed = async () => {
        for (let i = 0; i < pending.length; i += 200) {
          const requestedAt = new Date().toISOString();
          const result = await invoke({ hostId, parentAgentIds: pending.slice(i, i + 200) });
          if (seeded.get(hostId)?.ids !== seen || !result.done) return;
          subagents.seedHostBatch(hostId, result.subagents, { includeFailedFor, requestedAt });
        }
      };
      void seed().catch(() => {}); // The live stream re-seeds on reconnect.
    }
  }, [enabled, subagents, candidates, invoke, seeded]);
}

/** One agent's sub-agents, re-rendering the caller only when that agent's map changes. */
export function useAgentSubagents(
  subagents: ProviderSubagents,
  ref: AgentRef | null,
): ReadonlyMap<string, ProviderSubagent> | undefined {
  const hostId = ref?.hostId ?? "";
  const agentId = ref?.id ?? "";
  const subscribe = useCallback(
    (listener: () => void) => {
      if (!hostId || !agentId) return NOOP_UNSUBSCRIBE;
      return typeof subagents.subscribeAgent === "function"
        ? subagents.subscribeAgent(hostId, agentId, listener)
        : subagents.subscribe(listener);
    },
    [subagents, hostId, agentId],
  );
  const get = useCallback(() => (ref ? subagents.forAgent(ref) : undefined), [subagents, ref]);
  return useSyncExternalStore(subscribe, get, get);
}

/** The agent's live background work, plus whether the initial list has arrived. */
export function useBackgroundWorkWithStatus(
  ref: AgentRef | null,
  count: number,
  enabled: boolean,
): { readonly items: readonly BackgroundWorkItem[]; readonly ready: boolean } {
  const [state, setState] = useState<{ items: readonly BackgroundWorkItem[]; ready: boolean }>({
    items: NO_WORK,
    ready: count <= 0,
  });
  const live = enabled && ref !== null && count > 0;
  const hostId = ref?.hostId ?? null;
  const agentId = ref?.id ?? null;
  useEffect(() => {
    if (!live || !hostId || !agentId) {
      if (enabled && hostId && agentId && count <= 0) {
        backgroundWorkStore.rememberLiveItems(hostId, agentId, NO_WORK);
      }
      setState((prev) => (prev.items === NO_WORK && prev.ready ? prev : { items: NO_WORK, ready: true }));
      return;
    }
    setState((prev) => (prev.ready ? { items: prev.items, ready: false } : prev));
    let alive = true;
    let unsubscribe: () => void;
    try {
      unsubscribe = getPaseoClient(hostId).agents.ref(agentId).backgroundWork.subscribe(
        (next) => {
          if (!alive) return;
          backgroundWorkStore.rememberLiveItems(hostId, agentId, next);
          setState({ items: next, ready: true });
        },
        {
          onError: () => {
            if (alive) setState({ items: NO_WORK, ready: true });
          },
        },
      );
    } catch (error) {
      if (!isHostUnavailable(error)) throw error;
      setState({ items: NO_WORK, ready: true });
      return;
    }
    return () => {
      alive = false;
      unsubscribe();
    };
  }, [live, enabled, count, hostId, agentId]);
  return live ? state : { items: NO_WORK, ready: true };
}

/** The agent's live background work, subscribed only while its snapshot counts some. */
export function useBackgroundWork(ref: AgentRef | null, count: number, enabled: boolean): readonly BackgroundWorkItem[] {
  return useBackgroundWorkWithStatus(ref, count, enabled).items;
}

export async function stopBackgroundWork(ref: AgentRef, item: BackgroundWorkItem): Promise<void> {
  await getPaseoClient(ref.hostId).agents.ref(ref.id).backgroundWork.stop(item);
}
