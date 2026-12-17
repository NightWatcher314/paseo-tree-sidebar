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
  type SeedSubagentOptions,
  type SubagentIndex,
} from "../shared/running-items";
import { backgroundWorkStore } from "./background-work-store";

const EMPTY: SubagentIndex = new Map();
const NO_WORK: readonly BackgroundWorkItem[] = [];
const NOOP_UNSUBSCRIBE = () => {};
const AGENT_KEY_SEP = "\u0000";

// A host can disconnect or be removed between the useHosts snapshot and effect setup.
function isHostUnavailable(error: unknown): boolean {
  return /^(?:Error: )?(?:Paseo host is disconnected|Unknown Paseo host|Paseo client is released|Paseo connection changed; call getPaseoClient again):/.test(String(error));
}

function agentBucketKey(hostId: string, agentId: string): string {
  return `${hostId}${AGENT_KEY_SEP}${agentId}`;
}

export interface ProviderSubagents {
  /** Host id → sub-agent index, as of the latest update. */
  readonly byHost: ReadonlyMap<string, SubagentIndex>;
  /** Increments when an event stream establishes or reconnects so own-host lists can resync. */
  readonly syncEpoch: number;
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
  seed(ref: AgentRef, list: readonly ProviderSubagent[], options?: SeedSubagentOptions): void;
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
  const [syncEpoch, setSyncEpoch] = useState(0);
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
            if (!lifetime.signal.aborted) setSyncEpoch((n) => n + 1);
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
  const seed = useCallback(
    (ref: AgentRef, list: readonly ProviderSubagent[], options?: SeedSubagentOptions) =>
      applyHostChange(ref.hostId, (index) => seedSubagents(index, ref.id, list, options), ref.id),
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
      seed,
      seedHostBatch,
    }),
    [syncEpoch, forAgent, subscribe, subscribeAgent, acknowledge, dismiss, seed, seedHostBatch],
  );
}

/**
 * Seeds and resyncs provider sub-agents on this plugin's own host when the event subscription
 * establishes or reconnects, or when a running/unread parent session first appears.
 */
export function useSyncOwnHostSubagents(input: {
  readonly enabled: boolean;
  readonly ownHost: string | null;
  readonly subagents: ProviderSubagents;
  readonly candidateParentIds: readonly string[];
  readonly includeFailedIds: ReadonlySet<string>;
}): void {
  const { enabled, ownHost, subagents, candidateParentIds, includeFailedIds } = input;
  const invoke = useRpc(listProviderSubagents);
  const seededRef = useRef<{ hostId: string | null; epoch: number; ids: Set<string> }>({
    hostId: null,
    epoch: 0,
    ids: new Set(),
  });
  const latestRef = useRef({ candidateParentIds, includeFailedIds });
  latestRef.current = { candidateParentIds, includeFailedIds };
  const candidateKey = candidateParentIds.join("\u0000");

  useEffect(() => {
    if (!enabled || !ownHost || subagents.syncEpoch === 0) return;
    if (seededRef.current.hostId !== ownHost || seededRef.current.epoch !== subagents.syncEpoch) {
      seededRef.current = { hostId: ownHost, epoch: subagents.syncEpoch, ids: new Set() };
    }
    const existingTracked = [...(subagents.byHost.get(ownHost)?.keys() ?? [])];
    const toFetch = [...new Set([...latestRef.current.candidateParentIds, ...existingTracked])].filter(
      (id) => !seededRef.current.ids.has(id),
    );
    if (toFetch.length === 0) return;
    for (const id of toFetch) seededRef.current.ids.add(id);
    const requestedAt = new Date().toISOString();
    const includeFailedSnapshot = new Set(latestRef.current.includeFailedIds);
    let alive = true;
    invoke({ hostId: ownHost, parentAgentIds: toFetch.slice(0, 200) })
      .then((res) => {
        if (!alive || !res.done) return;
        subagents.seedHostBatch(ownHost, res.subagents, {
          includeFailedFor: includeFailedSnapshot,
          requestedAt,
        });
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [enabled, ownHost, subagents.syncEpoch, candidateKey, invoke, subagents]);
}

const REMOTE_SUBAGENT_SEED_CONCURRENCY = 4;

/**
 * Seeds provider sub-agents for active/non-done parent sessions on remote hosts (when the host
 * exposes `agents.ref(id).providerSubagents.list`, Paseo 0.19+), bounded in concurrency and
 * deduplicated per `(syncEpoch, agentKey)` so mounting or expanding rows never fires an N+1 RPC storm.
 */
export function useSyncRemoteHostSubagents(input: {
  readonly enabled: boolean;
  readonly ownHost: string | null;
  readonly subagents: ProviderSubagents;
  readonly candidates: readonly AgentRef[];
  readonly includeFailedKeys: ReadonlySet<string>;
}): void {
  const { enabled, ownHost, subagents, candidates, includeFailedKeys } = input;
  const seededRef = useRef<{ epoch: number; keys: Set<string> }>({ epoch: 0, keys: new Set() });
  const latestRef = useRef({ candidates, includeFailedKeys });
  latestRef.current = { candidates, includeFailedKeys };
  const candidateKey = candidates.map((ref) => ref.key).join("\u0000");

  useEffect(() => {
    if (!enabled || subagents.syncEpoch === 0) return;
    if (seededRef.current.epoch !== subagents.syncEpoch) {
      seededRef.current = { epoch: subagents.syncEpoch, keys: new Set() };
    }
    const toFetch = latestRef.current.candidates.filter(
      (ref) => ref.hostId !== ownHost && !seededRef.current.keys.has(ref.key),
    );
    if (toFetch.length === 0) return;
    for (const ref of toFetch) seededRef.current.keys.add(ref.key);
    const requestedAt = new Date().toISOString();
    const includeFailedSnapshot = new Set(latestRef.current.includeFailedKeys);
    let alive = true;
    let cursor = 0;
    const workers = Array.from(
      { length: Math.min(REMOTE_SUBAGENT_SEED_CONCURRENCY, toFetch.length) },
      async () => {
        while (alive) {
          const idx = cursor;
          cursor += 1;
          if (idx >= toFetch.length) break;
          const ref = toFetch[idx]!;
          let lister: SubagentLister | null = null;
          try {
            lister = subagentLister(ref);
          } catch {
            continue;
          }
          if (!lister) continue;
          try {
            const list = await lister.list();
            if (alive) {
              subagents.seed(ref, list, {
                includeFailed: includeFailedSnapshot.has(ref.key),
                requestedAt,
              });
            }
          } catch {
            // Remote host may be offline or on Paseo < 0.19 without providerSubagents.list.
          }
        }
      },
    );
    void Promise.all(workers);
    return () => {
      alive = false;
    };
  }, [enabled, ownHost, subagents.syncEpoch, candidateKey, subagents]);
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

interface SubagentLister {
  list(): Promise<readonly ProviderSubagent[]>;
}

/** The list call a future Paseo may add to the agent handle; absent in 0.17. */
function subagentLister(ref: AgentRef): SubagentLister | null {
  const handle = getPaseoClient(ref.hostId).agents.ref(ref.id) as unknown as { providerSubagents?: Partial<SubagentLister> };
  const api = handle.providerSubagents;
  return api && typeof api.list === "function" ? (api as SubagentLister) : null;
}

/** Seeds a row's sub-agents once when the host can list them. */
export function useSeedSubagents(ref: AgentRef | null, subagents: ProviderSubagents, enabled: boolean): void {
  const key = enabled && ref ? ref.key : null;
  useEffect(() => {
    if (!key || !ref) return;
    let lister: SubagentLister | null = null;
    try {
      lister = subagentLister(ref);
    } catch {
      return;
    }
    if (!lister) return;
    let alive = true;
    lister.list().then((list) => { if (alive) subagents.seed(ref, list); }).catch(() => {});
    return () => { alive = false; };
    // Seeding once per row is enough.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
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
