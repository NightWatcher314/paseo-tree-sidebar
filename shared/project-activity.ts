// Project activity frecency tracking (48h window, 5h decay steps) and RPC/subscription contracts.
import { defineRpc, defineSubscription } from "@getpaseo/plugin";
import { z } from "zod";
import type { ProjectSortMode } from "./sidebar-settings";

/** Total lookback window for project activity scoring: 2 days (48 hours). */
export const ACTIVITY_WINDOW_MS = 48 * 60 * 60 * 1000;

/** Step size for stepped exponential decay: 5 hours per tier. */
export const ACTIVITY_STEP_MS = 5 * 60 * 60 * 1000;

/** Multiplier applied per 5-hour step (step 0 = 1.0, step 4 ~ 0.316, step 9 ~ 0.075). */
export const ACTIVITY_DECAY_FACTOR = 0.75;

/** Maximum retained event timestamps per project within the 48h window. */
export const MAX_EVENTS_PER_PROJECT = 500;

export const ProjectActivitySnapshotSchema = z.object({
  /** Project order key (`projectOrderKey(hostId, rootPath)`) -> sorted event timestamps (epoch ms). */
  events: z.record(z.string(), z.array(z.number())),
});

export type ProjectActivitySnapshot = z.infer<typeof ProjectActivitySnapshotSchema>;

export const EMPTY_PROJECT_ACTIVITY: ProjectActivitySnapshot = { events: {} };

export const getProjectActivity = defineRpc({
  name: "project.activity.get",
  input: z.object({}),
  output: ProjectActivitySnapshotSchema,
});

export const watchProjectActivity = defineSubscription({
  name: "project.activity.watch",
  input: z.object({}),
  event: ProjectActivitySnapshotSchema,
});

/** Decay weight for a single activity event of age `ageMs` (0 once outside the 48h window). */
export function stepDecayWeight(ageMs: number): number {
  if (!Number.isFinite(ageMs) || ageMs >= ACTIVITY_WINDOW_MS) return 0;
  const step = Math.floor(Math.max(0, ageMs) / ACTIVITY_STEP_MS);
  return Math.pow(ACTIVITY_DECAY_FACTOR, step);
}

/** Drops events outside the 48h window, sorts ascending, and caps per-project history. */
export function pruneProjectTimestamps(
  timestamps: readonly number[],
  now: number,
  cap = MAX_EVENTS_PER_PROJECT,
): number[] {
  const cutoff = now - ACTIVITY_WINDOW_MS;
  const kept = timestamps.filter((ts) => Number.isFinite(ts) && ts > cutoff);
  kept.sort((a, b) => a - b);
  return kept.length > cap ? kept.slice(kept.length - cap) : kept;
}

/** Prunes all project timestamp lists against `now` and removes projects with no recent events. */
export function pruneActivityEvents(
  events: Readonly<Record<string, readonly number[]>>,
  now: number,
  cap = MAX_EVENTS_PER_PROJECT,
): Record<string, number[]> {
  const out: Record<string, number[]> = {};
  for (const [key, list] of Object.entries(events)) {
    if (!key || !Array.isArray(list)) continue;
    const pruned = pruneProjectTimestamps(list, now, cap);
    if (pruned.length > 0) out[key] = pruned;
  }
  return out;
}

export interface ProjectActivityScore {
  readonly score: number;
  readonly lastEventAt: number;
  readonly count: number;
}

/** Computes decayed frecency score, latest event timestamp, and event count within the 48h window. */
export function computeProjectActivityScore(
  timestamps: readonly number[] | undefined,
  now: number,
): ProjectActivityScore {
  if (!timestamps || timestamps.length === 0) return { score: 0, lastEventAt: 0, count: 0 };
  let score = 0;
  let lastEventAt = 0;
  let count = 0;
  for (const ts of timestamps) {
    const weight = stepDecayWeight(now - ts);
    if (weight <= 0) continue;
    score += weight;
    if (ts > lastEventAt) lastEventAt = ts;
    count += 1;
  }
  return { score, lastEventAt, count };
}

const SCORE_EPSILON = 1e-9;

/**
 * Orders projects with pinned projects always first, followed by unpinned projects:
 * - `mode === "frecency"`: pinned keep explicit pin order; unpinned rank by 48h stepped-decay
 *   activity score, tie-broken by latest event timestamp and incoming order.
 * - `mode === "last_prompt" | "last_activity"`: pinned keep explicit pin order; unpinned preserve
 *   their incoming timestamp-sorted order.
 * - `mode === "manual"`: both pinned and unpinned groups preserve their incoming manual order.
 */
export function sortProjectsByActivityAndPins<T>(
  items: readonly T[],
  options: {
    readonly keyOf: (item: T) => string;
    readonly pinnedProjects: readonly string[];
    readonly events: Readonly<Record<string, readonly number[]>>;
    readonly mode: ProjectSortMode;
    readonly now: number;
  },
): T[] {
  const { keyOf, pinnedProjects, events, mode, now } = options;
  const pinRank = new Map<string, number>();
  pinnedProjects.forEach((key, index) => {
    if (!pinRank.has(key)) pinRank.set(key, index);
  });

  if (pinRank.size === 0 && mode !== "frecency") {
    return [...items];
  }

  const pinned: Array<{ item: T; index: number; pinIndex: number }> = [];
  const unpinned: Array<{ item: T; index: number; score: number; lastEventAt: number }> = [];

  items.forEach((item, index) => {
    const key = keyOf(item);
    const pinIndex = pinRank.get(key);
    if (pinIndex !== undefined) {
      pinned.push({ item, index, pinIndex });
      return;
    }
    if (mode === "frecency") {
      const stats = computeProjectActivityScore(events[key], now);
      unpinned.push({ item, index, score: stats.score, lastEventAt: stats.lastEventAt });
    } else {
      unpinned.push({ item, index, score: 0, lastEventAt: 0 });
    }
  });

  if (mode === "manual") {
    // Manual mode preserves drag order inside both pinned and unpinned groups.
    pinned.sort((a, b) => a.index - b.index);
    unpinned.sort((a, b) => a.index - b.index);
  } else {
    // Automatic modes keep pinned projects in explicit pin order.
    pinned.sort((a, b) => a.pinIndex - b.pinIndex || a.index - b.index);
    if (mode === "frecency") {
      unpinned.sort((a, b) => {
        if (Math.abs(b.score - a.score) > SCORE_EPSILON) return b.score - a.score;
        if (b.lastEventAt !== a.lastEventAt) return b.lastEventAt - a.lastEventAt;
        return a.index - b.index;
      });
    } else {
      unpinned.sort((a, b) => a.index - b.index);
    }
  }

  return [...pinned.map((x) => x.item), ...unpinned.map((x) => x.item)];
}
