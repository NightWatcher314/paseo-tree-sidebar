import "./helpers/isolated-home.ts";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, test } from "node:test";
import {
  ACTIVITY_DECAY_FACTOR,
  ACTIVITY_STEP_MS,
  ACTIVITY_WINDOW_MS,
  computeProjectActivityScore,
  getProjectActivity,
  pruneActivityEvents,
  sortProjectsByActivityAndPins,
  stepDecayWeight,
  watchProjectActivity,
  type ProjectActivitySnapshot,
} from "../shared/project-activity.ts";
import { projectOrderKey } from "../shared/project-order.ts";
import {
  EMPTY_COLLAPSE_STATE,
  applySidebarAction,
  isProjectPinned,
  toggleProjectPin,
} from "../shared/sidebar-state.ts";
import { createSidebarStateStore } from "../server/sidebar-state.ts";
import { createProjectActivityStore, registerProjectActivity } from "../server/project-activity.ts";
import { clearOwnHostId } from "../server/core/host-id.ts";

const HOUR = 60 * 60 * 1000;

describe("project activity stepped decay & sorting", () => {
  test("stepDecayWeight applies 5h decay tiers and drops events >= 48h old", () => {
    assert.equal(stepDecayWeight(0), 1);
    assert.equal(stepDecayWeight(4.99 * HOUR), 1);
    assert.equal(stepDecayWeight(5 * HOUR), ACTIVITY_DECAY_FACTOR);
    assert.equal(stepDecayWeight(9.99 * HOUR), ACTIVITY_DECAY_FACTOR);
    assert.equal(stepDecayWeight(10 * HOUR), Math.pow(ACTIVITY_DECAY_FACTOR, 2));
    assert.equal(stepDecayWeight(47.99 * HOUR), Math.pow(ACTIVITY_DECAY_FACTOR, 9));
    assert.equal(stepDecayWeight(ACTIVITY_WINDOW_MS), 0);
    assert.equal(stepDecayWeight(60 * HOUR), 0);
    assert.equal(stepDecayWeight(Number.NaN), 0);
    assert.equal(stepDecayWeight(-10_000), 1);
  });

  test("pruneActivityEvents drops timestamps outside 48h and removes empty projects", () => {
    const now = 1_800_000_000_000;
    const pruned = pruneActivityEvents(
      {
        active: [now - 50 * HOUR, now - 10 * HOUR, now - 1 * HOUR, Number.NaN],
        expired: [now - 48 * HOUR, now - 72 * HOUR],
      },
      now,
    );
    assert.deepEqual(pruned, {
      active: [now - 10 * HOUR, now - 1 * HOUR],
    });
  });

  test("computeProjectActivityScore sums decayed weights and tracks latest event", () => {
    const now = 1_800_000_000_000;
    const result = computeProjectActivityScore([now - 50 * HOUR, now - 6 * HOUR, now - 1 * HOUR], now);
    assert.equal(result.count, 2);
    assert.equal(result.lastEventAt, now - 1 * HOUR);
    assert.ok(Math.abs(result.score - (1 + ACTIVITY_DECAY_FACTOR)) < 1e-12);
  });

  test("sortProjectsByActivityAndPins puts pinned first across all sort modes", () => {
    const now = 1_800_000_000_000;
    const items = ["a", "b", "c", "d", "e"];
    const events: Record<string, number[]> = {
      // a: 2 old events (20h ago -> step 4 -> 2 * 0.75^4 = 0.6328)
      a: [now - 20 * HOUR, now - 21 * HOUR],
      // b: 1 recent event (1h ago -> step 0 -> 1.0)
      b: [now - 1 * HOUR],
      // c: 1 event 2h ago (step 0 -> 1.0, same score as b, older latest timestamp)
      c: [now - 2 * HOUR],
      // d: pinned even with 0 events
      // e: 2 recent events (3h ago -> 2.0, highest unpinned)
      e: [now - 3 * HOUR, now - 3.5 * HOUR],
    };

    const byFrecency = sortProjectsByActivityAndPins(items, {
      keyOf: (k) => k,
      pinnedProjects: ["d", "a"],
      events,
      mode: "frecency",
      now,
    });
    // Pinned ("d", "a") stay in pin order at top; unpinned rank: e (2.0) > b (1.0, newer) > c (1.0, older).
    assert.deepEqual(byFrecency, ["d", "a", "e", "b", "c"]);

    // Timestamp modes ("last_prompt", "last_activity") hoist pinned in pin order and preserve incoming unpinned order.
    const byLastPrompt = sortProjectsByActivityAndPins(items, {
      keyOf: (k) => k,
      pinnedProjects: ["d", "a"],
      events,
      mode: "last_prompt",
      now,
    });
    assert.deepEqual(byLastPrompt, ["d", "a", "b", "c", "e"]);

    const byLastActivity = sortProjectsByActivityAndPins(items, {
      keyOf: (k) => k,
      pinnedProjects: ["d", "a"],
      events,
      mode: "last_activity",
      now,
    });
    assert.deepEqual(byLastActivity, ["d", "a", "b", "c", "e"]);

    // Manual mode keeps pinned projects at the top while preserving incoming manual order within each group.
    const byManual = sortProjectsByActivityAndPins(items, {
      keyOf: (k) => k,
      pinnedProjects: ["d", "a"],
      events,
      mode: "manual",
      now,
    });
    assert.deepEqual(byManual, ["a", "d", "b", "c", "e"]);
  });

  test("recent burst beats older equal-count burst across 5h steps", () => {
    const now = 1_800_000_000_000;
    const events: Record<string, number[]> = {
      older: [now - ACTIVITY_STEP_MS - 1000, now - ACTIVITY_STEP_MS - 2000],
      recent: [now - 1000, now - 2000],
    };
    const sorted = sortProjectsByActivityAndPins(["older", "recent"], {
      keyOf: (k) => k,
      pinnedProjects: [],
      events,
      mode: "frecency",
      now,
    });
    assert.deepEqual(sorted, ["recent", "older"]);
  });

  test("toggleProjectPin and toggle-project-pin action persist cleanly and survive legacy state writes", async () => {
    let state = EMPTY_COLLAPSE_STATE;
    assert.equal(isProjectPinned("p1", state), false);
    state = toggleProjectPin(state, "p1");
    state = applySidebarAction(state, { type: "toggle-project-pin", key: "p2" });
    assert.equal(isProjectPinned("p1", state), true);
    assert.deepEqual(state.pinnedProjects, ["p1", "p2"]);
    state = applySidebarAction(state, { type: "toggle-project-pin", key: "p1" });
    assert.equal(isProjectPinned("p1", state), false);
    assert.deepEqual(state.pinnedProjects, ["p2"]);
    state = toggleProjectPin(state, "p2");
    assert.equal(state.pinnedProjects, undefined, "unpinning the last project omits empty pinnedProjects");

    const dir = await mkdtemp(join(tmpdir(), "tree-sidebar-pin-state-"));
    try {
      const store = createSidebarStateStore(join(dir, "sidebar-state.json"));
      const pinned = await store.update(async (cur) => applySidebarAction(cur, { type: "toggle-project-pin", key: "h:/repo" }));
      assert.deepEqual(pinned.pinnedProjects, ["h:/repo"]);
      // Legacy whole-state save omitting pinnedProjects must preserve existing project pins.
      await store.write({ ...EMPTY_COLLAPSE_STATE, collapsedProjects: ["h:/other"] });
      const afterLegacyWrite = await store.read();
      assert.deepEqual(afterLegacyWrite.pinnedProjects, ["h:/repo"]);
      assert.deepEqual(afterLegacyWrite.collapsedProjects, ["h:/other"]);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});

describe("server project activity collector & persistence", () => {
  test("store persists events atomically, prunes expired entries, and notifies subscribers", async () => {
    const dir = await mkdtemp(join(tmpdir(), "tree-sidebar-activity-"));
    try {
      const file = join(dir, "project-activity.json");
      let clock = 1_800_000_000_000;
      const store = createProjectActivityStore(file, () => clock);
      const seen: ProjectActivitySnapshot[] = [];
      const unsubscribe = store.subscribe((snap) => seen.push(snap));

      await store.recordEvent("k1", clock - 10 * HOUR);
      await store.recordEvent("k1", clock);
      assert.equal(seen.length, 2);
      assert.deepEqual(seen[1].events.k1, [clock - 10 * HOUR, clock]);

      // Persisted on disk.
      const onDisk = JSON.parse(await readFile(file, "utf8")) as { events: Record<string, number[]> };
      assert.deepEqual(onDisk.events.k1, [clock - 10 * HOUR, clock]);

      // Advance 40 hours: first event is now 50h old (pruned), second is 40h old (kept).
      clock += 40 * HOUR;
      const afterPrune = await store.read();
      assert.deepEqual(afterPrune.events.k1, [1_800_000_000_000]);

      unsubscribe();
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  test("registerProjectActivity hooks turn & create, ignores background agents, seeds once, and pushes to watchers", async () => {
    clearOwnHostId();
    const dir = await mkdtemp(join(tmpdir(), "tree-sidebar-activity-hooks-"));
    try {
      const file = join(dir, "project-activity.json");
      let clock = 1_800_000_000_000;
      const hooks = new Map<string, (payload: any, ctx: any) => Promise<void>>();
      const handlers = new Map<unknown, (input: any, ctx: any) => any>();

      const fakeServer = {
        addHook: (name: string, fn: any) => {
          hooks.set(name, fn);
          return () => hooks.delete(name);
        },
        handle: (contract: unknown, fn: any) => {
          handlers.set(contract, fn);
        },
      };

      const stop = registerProjectActivity(fakeServer as never, { filePath: file, now: () => clock });

      const paseo = {
        hosts: { list: async () => ({ self: { serverId: "srv_1" } }) },
        workspaces: {
          list: async () => ({
            entries: [
              {
                id: "ws_1",
                projectRootPath: "/repos/alpha",
                background: false,
                lastUserMessageAt: new Date(clock - 2 * HOUR).toISOString(),
              },
              {
                id: "ws_old",
                projectRootPath: "/repos/old",
                background: false,
                lastUserMessageAt: new Date(clock - 60 * HOUR).toISOString(),
              },
            ],
            pageInfo: { hasMore: false, nextCursor: null },
          }),
        },
        agents: {
          list: async () => ({
            entries: [
              {
                agent: {
                  id: "ag_seed",
                  workspaceId: "ws_1",
                  cwd: "/repos/alpha",
                  createdAt: new Date(clock - 1 * HOUR).toISOString(),
                  background: false,
                  archivedAt: null,
                },
              },
              {
                agent: {
                  id: "ag_bg",
                  workspaceId: "ws_1",
                  cwd: "/repos/alpha",
                  createdAt: new Date(clock - 30 * 60 * 1000).toISOString(),
                  background: true,
                  archivedAt: null,
                },
              },
            ],
            pageInfo: { hasMore: false, nextCursor: null },
          }),
        },
      };

      const alphaKey = projectOrderKey("srv_1", "/repos/alpha");
      const betaKey = projectOrderKey("srv_1", "/repos/beta");

      // Initial get seeds from non-background 48h history (ignores old >48h & background agent).
      const getHandler = handlers.get(getProjectActivity)!;
      const initial = (await getHandler({}, { paseo })) as ProjectActivitySnapshot;
      assert.deepEqual(initial.events[alphaKey], [clock - 2 * HOUR, clock - 1 * HOUR]);
      assert.equal(initial.events[projectOrderKey("srv_1", "/repos/old")], undefined);

      // Watch subscription receives initial snapshot and live hook updates without resolving.
      const pushed: ProjectActivitySnapshot[] = [];
      const controller = new AbortController();
      const watchHandler = handlers.get(watchProjectActivity)!;
      const watchRet = watchHandler(
        {},
        {
          paseo,
          signal: controller.signal,
          push: async (snap: ProjectActivitySnapshot) => {
            pushed.push(snap);
          },
        },
      );
      assert.equal(watchRet, undefined, "subscription handler must return void to stay open");
      await new Promise((r) => setTimeout(r, 10));
      assert.ok(pushed.length >= 1);

      // Fire turn & create hooks; background agent must be ignored.
      clock += 60_000;
      const onTurn = hooks.get("agent.turn.before")!;
      const onCreate = hooks.get("agent.create.after")!;

      await onTurn(
        { agent: { id: "a1", workspaceId: "ws_1", cwd: "/repos/alpha", background: false } },
        { paseo },
      );
      await onTurn(
        { agent: { id: "a_bg", workspaceId: "ws_1", cwd: "/repos/alpha", background: true } },
        { paseo },
      );
      await onCreate(
        { agent: { id: "a2", workspaceId: null, cwd: "/repos/beta", background: false } },
        { paseo },
      );

      const latest = (await getHandler({}, { paseo })) as ProjectActivitySnapshot;
      assert.equal(latest.events[alphaKey]?.length, 3);
      assert.deepEqual(latest.events[betaKey], [clock]);
      assert.ok(pushed[pushed.length - 1].events[betaKey]?.includes(clock));

      controller.abort();
      stop();
    } finally {
      clearOwnHostId();
      await rm(dir, { recursive: true, force: true });
    }
  });
});
