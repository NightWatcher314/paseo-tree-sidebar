import { useCallback, useEffect, useRef, useSyncExternalStore } from "react";
import { shareUnchanged } from "../shared/sidebar-perf";

/**
 * Per-key reactive store backed by `useSyncExternalStore`. Rows subscribe to their own key so
 * updates notify only the listeners for keys whose value actually changed — O(changed keys)
 * instead of O(total rows) — while keeping the shared sidebar `Ctx` referentially stable.
 */
export interface KeyedStore<V> {
  get(key: string): V | undefined;
  subscribe(key: string, listener: () => void): () => void;
}

/** Imperative keyed store updated directly by headless bridges without re-rendering the root sidebar. */
export interface MutableKeyedStore<V> extends KeyedStore<V> {
  setMap(next: ReadonlyMap<string, V>): void;
  current(): ReadonlyMap<string, V>;
}

const NOOP_UNSUBSCRIBE = () => {};

/** A store that never holds any key, for scopes that suppress a keyed state (such as pinned rows). */
export const EMPTY_KEYED_STORE: KeyedStore<never> = {
  get: () => undefined,
  subscribe: () => NOOP_UNSUBSCRIBE,
};

function subscribeKey(buckets: Map<string, Set<() => void>>, key: string, listener: () => void): () => void {
  if (!key) return NOOP_UNSUBSCRIBE;
  let set = buckets.get(key);
  if (!set) {
    set = new Set();
    buckets.set(key, set);
  }
  set.add(listener);
  return () => {
    const current = buckets.get(key);
    if (!current) return;
    current.delete(listener);
    if (current.size === 0) buckets.delete(key);
  };
}

function notifyChangedMapKeys<V>(
  buckets: Map<string, Set<() => void>>,
  previous: ReadonlyMap<string, V>,
  next: ReadonlyMap<string, V>,
): void {
  if (previous === next || buckets.size === 0) return;
  const toNotify: Array<() => void> = [];
  buckets.forEach((listeners, key) => {
    if (!Object.is(previous.get(key), next.get(key))) {
      listeners.forEach((listener) => toNotify.push(listener));
    }
  });
  for (let i = 0; i < toNotify.length; i += 1) toNotify[i]!();
}

/**
 * Creates a standalone mutable keyed store that preserves unchanged entry references via `same`
 * and notifies only subscribed keys whose value changed.
 */
export function createKeyedStore<V>(
  initial: ReadonlyMap<string, V> = new Map(),
  same?: (a: V, b: V) => boolean,
): MutableKeyedStore<V> {
  let map = initial;
  const buckets = new Map<string, Set<() => void>>();
  return {
    get: (key) => (key ? map.get(key) : undefined),
    subscribe: (key, listener) => subscribeKey(buckets, key, listener),
    setMap: (next) => {
      const resolved = same ? shareUnchanged(map, next, same) : next;
      if (resolved === map) return;
      const previous = map;
      map = resolved;
      notifyChangedMapKeys(buckets, previous, resolved);
    },
    current: () => map,
  };
}

export function useKeyedStore<V>(source: ReadonlyMap<string, V>, same?: (a: V, b: V) => boolean): KeyedStore<V> {
  const ref = useRef<{
    source: ReadonlyMap<string, V>;
    map: ReadonlyMap<string, V>;
    notified: ReadonlyMap<string, V>;
    buckets: Map<string, Set<() => void>>;
    store: KeyedStore<V>;
  } | null>(null);
  if (ref.current === null) {
    const buckets = new Map<string, Set<() => void>>();
    const state = {
      source,
      map: source,
      notified: source,
      buckets,
      store: null as unknown as KeyedStore<V>,
    };
    state.store = {
      get: (key) => (key ? state.map.get(key) : undefined),
      subscribe: (key, listener) => subscribeKey(buckets, key, listener),
    };
    ref.current = state;
  }
  const state = ref.current;
  // Rows rendered in this pass read the new map; memoized rows hear about changed keys after commit.
  // Selection and hover renders often reuse the original Map. Don't re-compare every key.
  if (source !== state.source) {
    state.map = same ? shareUnchanged(state.map, source, same) : source;
    state.source = source;
  }
  const map = state.map;
  useEffect(() => {
    const previous = state.notified;
    if (previous === map) return;
    state.notified = map;
    notifyChangedMapKeys(state.buckets, previous, map);
  }, [map, state]);
  return state.store;
}

/**
 * Keyed store derived lazily from an arbitrary state snapshot (such as collapse/pin sets) with
 * zero intermediate Map allocations. Only subscribed keys whose computed output changed are notified.
 */
export function useDerivedKeyedStore<S, V>(
  source: S,
  compute: (source: S, key: string) => V,
): KeyedStore<V> {
  const ref = useRef<{
    source: S;
    notified: S;
    compute: (source: S, key: string) => V;
    buckets: Map<string, Set<() => void>>;
    store: KeyedStore<V>;
  } | null>(null);
  if (ref.current === null) {
    const buckets = new Map<string, Set<() => void>>();
    const state = {
      source,
      notified: source,
      compute,
      buckets,
      store: null as unknown as KeyedStore<V>,
    };
    state.store = {
      get: (key) => (key ? state.compute(state.source, key) : undefined),
      subscribe: (key, listener) => subscribeKey(buckets, key, listener),
    };
    ref.current = state;
  }
  const state = ref.current;
  state.source = source;
  state.compute = compute;
  useEffect(() => {
    const previous = state.notified;
    if (Object.is(previous, source)) return;
    state.notified = source;
    if (state.buckets.size === 0) return;
    const toNotify: Array<() => void> = [];
    state.buckets.forEach((listeners, key) => {
      if (!Object.is(state.compute(previous, key), state.compute(source, key))) {
        listeners.forEach((listener) => toNotify.push(listener));
      }
    });
    for (let i = 0; i < toNotify.length; i += 1) toNotify[i]!();
  }, [source, state]);
  return state.store;
}

/** Projects a `KeyedStore` through a key transform (e.g. scoping pinned rows under `"pin:" + key`). */
export function mapKeyedStoreKey<V>(store: KeyedStore<V>, mapKey: (key: string) => string): KeyedStore<V> {
  return {
    get: (key) => (key ? store.get(mapKey(key)) : undefined),
    subscribe: (key, listener) => (key ? store.subscribe(mapKey(key), listener) : NOOP_UNSUBSCRIBE),
  };
}

export function useKeyed<V>(store: KeyedStore<V>, key: string): V | undefined {
  const subscribe = useCallback(
    (listener: () => void) => (key ? store.subscribe(key, listener) : NOOP_UNSUBSCRIBE),
    [store, key],
  );
  const get = useCallback(() => (key ? store.get(key) : undefined), [store, key]);
  return useSyncExternalStore(subscribe, get, get);
}
