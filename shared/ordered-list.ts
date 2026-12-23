// One model for every sibling list in the sidebar: hosts, projects, workspaces and chats.
// A list has up to three bands: Locked anchors, Pinned items in their explicit order, then
// Normal items in a manual or strategy order. Pure: no React or Node APIs.
import type { SidebarSortMode } from "./sidebar-settings";

export type Band = "locked" | "pinned" | "normal";

/** A manual order by key. Keys it does not name keep their incoming order, first or last. */
export interface ManualOrder {
  readonly order: readonly string[];
  readonly fresh?: "first" | "last";
}

export interface OrderBands<T> {
  /** Anchors that never move. They lead in their incoming order. */
  readonly locked?: (item: T) => boolean;
  /** Pinned keys by rank, lowest first, or listed in display order. */
  readonly pins?: ReadonlyMap<string, number> | readonly string[];
  /** The normal band's order: manual keys or a comparator. Omitted keeps the incoming order. */
  readonly normal?: ManualOrder | ((a: T, b: T) => number);
}

function rankOf(pins: OrderBands<unknown>["pins"]): ReadonlyMap<string, number> | null {
  if (!pins) return null;
  if (!Array.isArray(pins)) {
    const map = pins as ReadonlyMap<string, number>;
    return map.size ? map : null;
  }
  if (!pins.length) return null;
  const rank = new Map<string, number>();
  pins.forEach((key, i) => { if (!rank.has(key)) rank.set(key, i); });
  return rank;
}

function manualOrder<T>(items: readonly T[], keyOf: (item: T) => string, { order, fresh = "first" }: ManualOrder): readonly T[] {
  if (!order.length) return items;
  const rank = new Map<string, number>();
  order.forEach((key, i) => { if (!rank.has(key)) rank.set(key, i); });
  const placed = items.filter((item) => rank.has(keyOf(item))).sort((a, b) => rank.get(keyOf(a))! - rank.get(keyOf(b))!);
  const unplaced = items.filter((item) => !rank.has(keyOf(item)));
  return fresh === "first" ? [...unplaced, ...placed] : [...placed, ...unplaced];
}

/** Lays out one sibling list as Locked → Pinned → Normal. Returns `items` itself when nothing moves. */
export function orderBandList<T>(items: readonly T[], keyOf: (item: T) => string, bands: OrderBands<T>): readonly T[] {
  const rank = rankOf(bands.pins);
  const locked: T[] = [];
  const pinned: T[] = [];
  const rest: T[] = [];
  for (const item of items) {
    if (bands.locked?.(item)) locked.push(item);
    else if (rank?.has(keyOf(item))) pinned.push(item);
    else rest.push(item);
  }
  if (rank) pinned.sort((a, b) => rank.get(keyOf(a))! - rank.get(keyOf(b))!);
  const by = bands.normal;
  const normal = by === undefined ? rest : typeof by === "function" ? rest.sort(by) : manualOrder(rest, keyOf, by);
  const result = [...locked, ...pinned, ...normal];
  return result.every((item, i) => item === items[i]) ? items : result;
}

/** Pins a key after the existing pins, or unpins it. */
export function toggleOrderedPin(list: readonly string[], key: string): string[] {
  return list.includes(key) ? list.filter((k) => k !== key) : [...list, key];
}

/**
 * Places `key` before (`after` false) or after `neighbor` in a list stored in display order.
 * Entries the view does not show, such as offline or hidden ones, keep their relative places.
 * Returns `list` itself when either key is missing.
 */
export function moveOrderedItem(list: readonly string[], key: string, neighbor: string, after: boolean): readonly string[] {
  if (key === neighbor || !list.includes(key) || !list.includes(neighbor)) return list;
  const next = list.filter((k) => k !== key);
  next.splice(next.indexOf(neighbor) + (after ? 1 : 0), 0, key);
  return next;
}

/**
 * The same move for lists stored oldest first and shown newest first, as top pins and chat pins
 * are on disk. `after` refers to the displayed order.
 */
export function moveOrderedItemReversed(list: readonly string[], key: string, neighbor: string, after: boolean): readonly string[] {
  return moveOrderedItem(list, key, neighbor, !after);
}

export interface BandIndex {
  readonly index: number;
  /** The last index in the same band. */
  readonly last: number;
}

/** Each item's place within its own band, in one O(N) pass. */
export function computeBandIndex<T>(
  items: readonly T[],
  keyOf: (item: T) => string,
  bandOf: (item: T) => string,
): ReadonlyMap<string, BandIndex> {
  const bands = new Map<string, string[]>();
  for (const item of items) {
    const band = bandOf(item);
    const list = bands.get(band);
    if (list) list.push(keyOf(item));
    else bands.set(band, [keyOf(item)]);
  }
  const map = new Map<string, BandIndex>();
  for (const keys of bands.values()) {
    const last = keys.length - 1;
    keys.forEach((key, index) => map.set(key, { index, last }));
  }
  return map;
}

// ── Sort strategies ──────────────────────────────────────────────────

export const HOST_SORT_MODES = ["manual"] as const;
export const PROJECT_SORT_MODES = ["last_prompt", "last_activity", "manual"] as const;
export const ROW_SORT_MODES = ["last_prompt", "last_activity", "manual"] as const;
export const LEVEL_SORT_MODES = { host: HOST_SORT_MODES, project: PROJECT_SORT_MODES, row: ROW_SORT_MODES } as const;

export interface SortStrategy {
  /** The normal band follows a saved manual order. */
  readonly manual: boolean;
  /** Needs prompt and creation timestamps. */
  readonly needsTimestamps: boolean;
  /** Needs (quantized) last activity. */
  readonly needsActivity: boolean;
  /** Can reuse creation groups from the primary chat query. */
  readonly groupsByCreation: boolean;
}

export const SORT_STRATEGIES: Readonly<Record<SidebarSortMode, SortStrategy>> = {
  manual: { manual: true, needsTimestamps: false, needsActivity: false, groupsByCreation: false },
  last_prompt: { manual: false, needsTimestamps: true, needsActivity: false, groupsByCreation: true },
  last_activity: { manual: false, needsTimestamps: true, needsActivity: true, groupsByCreation: false },
};

/** The data the active sort modes need together. */
export function sortNeeds(modes: readonly SidebarSortMode[]) {
  const timestamps = modes.some((mode) => SORT_STRATEGIES[mode].needsTimestamps);
  const activity = modes.some((mode) => SORT_STRATEGIES[mode].needsActivity);
  const creationGroups = !activity && modes.some((mode) => SORT_STRATEGIES[mode].groupsByCreation);
  return { timestamps, activity, creationGroups };
}
