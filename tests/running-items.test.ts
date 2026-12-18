import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { runInNewContext } from "node:vm";
import ts from "typescript";
import type { PluginServerContext } from "@getpaseo/plugin/server";
import { computeGeometry } from "../shared/sidebar-settings.ts";
import { listProviderSubagents, markAgentsRead } from "../shared/agent-rpc.ts";
import {
  applySubagentUpdate,
  capEntries,
  clearFailed,
  dismissSubagent,
  entryDetail,
  entryIcon,
  entryLabel,
  entryTrails,
  formatElapsed,
  hasFailed,
  isWaitingEntry,
  runningEntries,
  runningOpenByDefault,
  seedSubagents,
  type BackgroundWorkItem,
  type ProviderSubagent,
  type SubagentIndex,
} from "../shared/running-items.ts";
import { createLocalDaemonPool, type LocalDaemon } from "../server/core/local-daemon.ts";
import { registerAgent } from "../server/agent.ts";
import { createReact, findAll, loadClient, plain, stubModule, textOf } from "./helpers/client-sandbox.ts";

const sub = (id: string, over: Partial<ProviderSubagent> = {}): ProviderSubagent => ({
  id,
  parentAgentId: "p",
  provider: "claude",
  title: `task ${id}`,
  description: null,
  status: "running",
  createdAt: `2026-11-26T00:00:0${id.length}Z`,
  updatedAt: "2026-11-26T00:00:00Z",
  ...over,
});
const work = (id: string, over: Partial<BackgroundWorkItem> = {}): BackgroundWorkItem => ({
  id,
  kind: "shell",
  description: `bg ${id}`,
  startedAt: "2026-11-26T00:00:00Z",
  ...over,
});
const empty: SubagentIndex = new Map();

test("upserts keep running and failed sub-agents and drop finished ones", () => {
  let index = applySubagentUpdate(empty, { kind: "upsert", subagent: sub("a") });
  index = applySubagentUpdate(index, { kind: "upsert", subagent: sub("b") });
  assert.deepEqual([...index.get("p")!.keys()], ["a", "b"]);
  index = applySubagentUpdate(index, { kind: "upsert", subagent: sub("a", { status: "completed" }) });
  assert.deepEqual([...index.get("p")!.keys()], ["b"]);
  index = applySubagentUpdate(index, { kind: "upsert", subagent: sub("b", { status: "failed", updatedAt: "x" }) });
  assert.equal(index.get("p")!.get("b")!.status, "failed");
  index = applySubagentUpdate(index, { kind: "upsert", subagent: sub("b", { status: "canceled" }) });
  assert.equal(index.has("p"), false);
});

test("a finished sub-agent the sidebar never saw changes nothing", () => {
  assert.equal(applySubagentUpdate(empty, { kind: "upsert", subagent: sub("a", { status: "completed" }) }), empty);
});

test("timeline rows and repeated upserts return the same index", () => {
  const index = applySubagentUpdate(empty, { kind: "upsert", subagent: sub("a") });
  assert.equal(applySubagentUpdate(index, { kind: "timeline" }), index);
  assert.equal(applySubagentUpdate(index, { kind: "upsert", subagent: sub("a") }), index);
});

test("remove drops the sub-agent and its parent when empty", () => {
  const index = applySubagentUpdate(empty, { kind: "upsert", subagent: sub("a") });
  assert.equal(applySubagentUpdate(index, { kind: "remove", parentAgentId: "p", subagentId: "zz" }), index);
  assert.equal(applySubagentUpdate(index, { kind: "remove", parentAgentId: "p", subagentId: "a" }).size, 0);
});

test("clearFailed keeps running sub-agents and is a no-op without failures", () => {
  let index = applySubagentUpdate(empty, { kind: "upsert", subagent: sub("a") });
  assert.equal(clearFailed(index, "p"), index);
  index = applySubagentUpdate(index, { kind: "upsert", subagent: sub("b", { status: "failed" }) });
  assert.deepEqual([...clearFailed(index, "p").get("p")!.keys()], ["a"]);
});

test("seeding replaces a parent's list with its running and failed sub-agents", () => {
  const index = seedSubagents(empty, "p", [sub("a"), sub("b", { status: "completed" }), sub("c", { parentAgentId: "other" })]);
  assert.deepEqual([...index.get("p")!.keys()], ["a"]);
  assert.equal(seedSubagents(index, "p", [index.get("p")!.get("a")!]), index);
});

test("entries nest sub-agents under their parent sub-agent, then list background work by start", () => {
  const subs = new Map([
    ["w", sub("w", { createdAt: "1" })],
    ["c", sub("c", { createdAt: "2", parentSubagentId: "w" })],
    ["o", sub("o", { createdAt: "3", parentSubagentId: "gone" })],
  ]);
  const entries = runningEntries(subs, [work("late", { startedAt: "9" }), work("early", { startedAt: "1" })]);
  assert.deepEqual(entries.map((e) => [e.key, e.depth]), [
    ["sub:w", 0],
    ["sub:c", 1],
    ["sub:o", 0],
    ["bg:early", 0],
    ["bg:late", 0],
  ]);
});

test("capping keeps failed sub-agents visible and preserves order", () => {
  const subs = new Map([
    ["a", sub("a", { createdAt: "1" })],
    ["b", sub("b", { createdAt: "2" })],
    ["f", sub("f", { createdAt: "3", status: "failed" })],
  ]);
  const entries = runningEntries(subs, [work("x")]);
  const { visible, hidden } = capEntries(entries, 2);
  assert.deepEqual(visible.map((e) => e.key), ["sub:a", "sub:f"]);
  assert.equal(hidden, 2);
  assert.equal(capEntries(entries, 10).hidden, 0);
  assert.equal(hasFailed(entries), true);
});

test("labels, details and icons fall back sensibly", () => {
  const [bg] = runningEntries(undefined, [work("1", { description: null, command: "sleep 9", kind: "monitor" })]);
  assert.equal(entryLabel(bg), "sleep 9");
  assert.equal(entryDetail(bg), null);
  assert.equal(entryIcon(bg), "Activity");
  const [s] = runningEntries(new Map([["a", sub("a", { title: " ", description: "desc", subtitle: "3 tools" })]]), []);
  assert.equal(entryLabel(s), "desc");
  assert.equal(entryDetail(s), "3 tools");
  assert.equal(entryIcon(s), "Bot");
  const [dup] = runningEntries(new Map([["a", sub("a", { title: "Explore", subtitle: "Explore · Haiku 5.5" })]]), []);
  assert.equal(entryDetail(dup), "Haiku 5.5");
  const [fanout] = runningEntries(
    new Map([["a", sub("a", { title: "Explore", description: "Audit auth routes", subtitle: "Explore · Haiku 4.5 · 3 tools" })]]),
    [],
  );
  assert.equal(entryLabel(fanout), "Audit auth routes", "description distinguishes parallel sub-agents");
  assert.equal(entryDetail(fanout), "Explore · Haiku 4.5 · 3 tools");
  const [fanoutNoSub] = runningEntries(
    new Map([["a", sub("a", { title: "Explore", description: "Audit auth routes", subtitle: null })]]),
    [],
  );
  assert.equal(entryLabel(fanoutNoSub), "Audit auth routes");
  assert.equal(entryDetail(fanoutNoSub), "Explore");
  const [f] = runningEntries(new Map([["a", sub("a", { status: "failed" })]]), []);
  assert.equal(entryIcon(f), "CircleX");
});

test("upserts update description and subtitle even when status and updatedAt match", () => {
  const index = applySubagentUpdate(empty, { kind: "upsert", subagent: sub("a", { description: "one", subtitle: "1 tool" }) });
  const updated = applySubagentUpdate(index, { kind: "upsert", subagent: sub("a", { description: "one", subtitle: "4 tools" }) });
  assert.notEqual(updated, index);
  assert.equal(updated.get("p")!.get("a")!.subtitle, "4 tools");
});

test("dismissSubagent drops failed sub-agents, keeps running ones, and capEntries keeps focused keepKey", () => {
  let index = applySubagentUpdate(empty, { kind: "upsert", subagent: sub("run", { status: "running" }) });
  index = applySubagentUpdate(index, { kind: "upsert", subagent: sub("fail", { status: "failed" }) });
  assert.equal(dismissSubagent(index, "p", "run"), index, "running sub-agent is not dismissed");
  const after = dismissSubagent(index, "p", "fail");
  assert.deepEqual([...after.get("p")!.keys()], ["run"]);

  const entries = runningEntries(
    new Map([
      ["1", sub("1", { createdAt: "1" })],
      ["2", sub("2", { createdAt: "2" })],
      ["3", sub("3", { createdAt: "3" })],
    ]),
    [],
  );
  const capped = capEntries(entries, 1, "sub:3");
  assert.deepEqual(capped.visible.map((e) => e.key), ["sub:3"]);
  assert.equal(capped.hidden, 2);
});

test("seedSubagents guards against resurrecting acknowledged failures and older snapshots", () => {
  const oldFail = sub("old-fail", { status: "failed", updatedAt: "2026-12-01T00:00:00Z" });
  const liveRun = sub("live-run", { status: "running", updatedAt: "2026-12-04T00:00:01Z" });
  const seededQuiet = seedSubagents(empty, "p", [oldFail, liveRun], { includeFailed: false });
  assert.deepEqual([...seededQuiet.get("p")!.keys()], ["live-run"], "read session skips historical failures");

  // A failure already shown in this client survives a reconnect resync, and newer live updates win.
  let current = applySubagentUpdate(empty, {
    kind: "upsert",
    subagent: sub("seen-fail", { status: "failed", updatedAt: "2026-12-04T00:00:02Z" }),
  });
  current = applySubagentUpdate(current, {
    kind: "upsert",
    subagent: sub("born-during-fetch", { status: "running", updatedAt: "2026-12-04T00:00:09Z" }),
  });
  current = applySubagentUpdate(current, {
    kind: "upsert",
    subagent: sub("finished-offline", { status: "running", updatedAt: "2026-12-04T00:00:01Z" }),
  });
  const resynced = seedSubagents(
    current,
    "p",
    [
      sub("seen-fail", { status: "failed", updatedAt: "2026-12-04T00:00:02Z" }),
      sub("finished-offline", { status: "completed", updatedAt: "2026-12-04T00:00:04Z" }),
    ],
    { includeFailed: false, requestedAt: "2026-12-04T00:00:05Z" },
  );
  assert.deepEqual([...resynced.get("p")!.keys()].sort(), ["born-during-fetch", "seen-fail"]);
});

test("formatElapsed formats compact durations and handles invalid dates", () => {
  const t0 = Date.parse("2026-12-04T06:00:00Z");
  assert.equal(formatElapsed("", t0), null);
  assert.equal(formatElapsed("not-a-date", t0), null);
  assert.equal(formatElapsed("2026-12-04T06:00:05Z", t0), "0s", "clamps small clock skew");
  assert.equal(formatElapsed("2026-12-04T05:59:18Z", t0), "42s");
  assert.equal(formatElapsed("2026-12-04T05:56:56Z", t0), "3m 04s");
  assert.equal(formatElapsed("2026-12-04T05:35:00Z", t0), "25m");
  assert.equal(formatElapsed("2026-12-04T03:45:00Z", t0), "2h 15m");
  assert.equal(formatElapsed("2026-12-02T03:00:00Z", t0), "2d 3h");
});

test("trails continue lines to later siblings and to what follows the list", () => {
  const entries = [{ depth: 0 }, { depth: 1 }, { depth: 1 }, { depth: 0 }];
  assert.deepEqual(entryTrails(entries, false), [
    { continues: [], last: false },
    { continues: [true], last: false },
    { continues: [true], last: true },
    { continues: [], last: true },
  ]);
  assert.deepEqual(entryTrails([{ depth: 0 }], true), [{ continues: [], last: false }]);
});

test("cached background work stays indexed while only online agents can subscribe", async () => {
  const agents = [{ key: "a", hostId: "local" }, { key: "b", hostId: "remote" }];
  const { react, mount } = createReact();
  const statusModule = await import("../shared/session-status.ts");
  const groups = [{ key: statusModule.agentStatusKey({
    status: "idle", parentAgent: null, lastActivityAt: "", requiresAttention: false, attentionReason: null,
    backgroundWork: { count: 2 },
  }), items: agents }];
  const { useSessionStatus } = loadClient("client/sidebar/use-session-status.ts", [], {
    react,
    modules: {
      "@getpaseo/plugin/client": {
        useAgents: () => groups,
        useWorkspaces: () => [],
      },
      "../../shared/session-status": statusModule,
      "../../shared/workspace-activity": await import("../shared/workspace-activity.ts"),
      "../agent-activity": { useAgentActivity: () => new Map() },
      "../../shared/sidebar-perf": await import("../shared/sidebar-perf.ts"),
      "../keyed-store": stubModule({ useKeyedStore: (map: unknown) => map }),
    },
  });
  const status = mount((hosts: string[]) => useSessionStatus([], new Map(), new Set(hosts)), ["local"]);
  assert.deepEqual(plain([...status.tree().backgroundWorkAgentsStore]), [["a", true], ["b", false]]);
  const counts = status.tree().backgroundWorkMap;
  assert.equal(counts.get("b"), 2);
  const reconnected = status.update(["local", "remote"]);
  assert.equal(reconnected.backgroundWorkAgentsStore.get("b"), true);
  assert.equal(reconnected.backgroundWorkMap, counts);
});

test("only host lifecycle failures are recoverable during subscription setup", () => {
  let failure = "";
  const { react, mount } = createReact();
  let subscribe!: () => void;
  const { useBackgroundWorkWithStatus } = loadClient("client/running-items.ts", [], {
    react: { ...react, useEffect: (fn: () => void) => { subscribe = fn; } },
    modules: {
      "@getpaseo/plugin/client": { getPaseoClient() { throw new Error(failure); } },
    },
  });
  mount(() => useBackgroundWorkWithStatus({ hostId: "a", id: "1" }, 1, true), {});
  for (failure of ["Unknown Paseo host: a", "Paseo client is released: a",
    "Paseo connection changed; call getPaseoClient again: a"]) {
    assert.doesNotThrow(subscribe);
  }
  failure = "unexpected SDK error";
  assert.throws(subscribe, /unexpected SDK error/);
});

test("remounting a running row after filtering tolerates disconnects and resumes on reconnect", () => {
  const { react, mount } = createReact();
  let effect: () => void | (() => void);
  let deps: unknown[] = [];
  let online = false;
  let attempts = 0;
  let error = "Paseo host is disconnected: remote";
  let released = false;
  const remembered: BackgroundWorkItem[][] = [];
  const items = loadClient("client/running-items.ts", [], {
    react: { ...react, useEffect: (fn: typeof effect, next: unknown[]) => {
      effect = next.some((value, i) => value !== deps[i]) ? fn : () => {};
      deps = next;
    } },
    modules: {
      "@getpaseo/plugin/client": {
        getPaseoClient() {
          attempts++;
          if (!online) throw new Error(error);
          return { agents: { ref: () => ({ backgroundWork: {
            subscribe(next: (items: BackgroundWorkItem[]) => void) {
              next([work("task")]);
              return () => { released = true; };
            },
          } }) } };
        },
      },
      "./background-work-store": { backgroundWorkStore: { rememberLiveItems: (_host: string, _id: string, items: BackgroundWorkItem[]) => remembered.push(items) } },
    },
  });
  const { useRunning } = loadClient("client/tree/running.tsx", [], {
    react,
    modules: {
      "../running-items": { ...items, useAgentSubagents: () => undefined },
      "../keyed-store": { useKeyed: (value: boolean) => value },
      "../../shared/running-items": { runningEntries },
    },
  });
  const ref = { hostId: "remote", id: "agent", key: "remote/agent" };
  const row = mount<boolean>((available) => useRunning(ref, {
    settings: { showRunningItems: true }, backgroundWorkAgents: available,
  }), true);
  effect!(); // The host disconnected between render and subscription.
  assert.deepEqual(plain(row.tree()), []);
  row.update(false);
  effect!();
  assert.equal(attempts, 1, "a known offline host must not be queried");
  assert.equal(remembered.length, 0, "disconnection does not mean the task finished");
  online = true;
  row.update(true);
  const cleanup = effect!();
  assert.equal(row.tree()[0].item.id, "task");
  cleanup?.();
  assert.equal(released, true);
  row.update(false);
  effect!();
  online = false;
  error = "invalid agent ref";
  row.update(true);
  assert.throws(() => effect!(), /invalid agent ref/);
});

test("the sub-agent subscription runs per online host, bumps syncEpoch on snapshot, ignores timeline rows, notifies only the affected parent without setState, and releases on cleanup", async () => {
  type Observer = { snapshot: () => void; update: (message: unknown) => void };
  const observers = new Map<string, Observer>();
  const released: string[] = [];
  const slots: unknown[] = [];
  let slotIdx = 0;
  let stateUpdates = 0;
  let cleanup: (() => void) | undefined;
  const react = {
    useState: (initial: unknown) => {
      const idx = slotIdx++;
      if (!(idx in slots)) slots[idx] = typeof initial === "function" ? (initial as () => unknown)() : initial;
      return [
        slots[idx],
        (update: unknown) => {
          stateUpdates += 1;
          slots[idx] = typeof update === "function" ? (update as (v: unknown) => unknown)(slots[idx]) : update;
        },
      ];
    },
    useEffect: (effect: () => (() => void) | void) => { cleanup = effect() ?? undefined; },
    useCallback: <T extends (...args: never[]) => unknown>(fn: T) => fn,
    useMemo: <T,>(fn: () => T) => fn(),
    useRef: <T,>(value: T) => {
      const idx = slotIdx++;
      if (!(idx in slots)) slots[idx] = { current: value };
      return slots[idx] as { current: T };
    },
    useSyncExternalStore: () => undefined,
  };
  const plugin = {
    useHosts: () => [
      ...["lost", "gone", "changed", "expired", "one"].map((serverId) => ({ serverId, status: "online" })),
      { serverId: "off", status: "offline" },
    ],
    useRpc: () => async () => ({ done: false, subagents: {} }),
    getPaseoClient: (id: string) => ({
      observeEvents: (events: string[], { signal }: { signal: AbortSignal }) => {
        if (id === "lost") throw new Error("Paseo host is disconnected: lost");
        if (id === "gone") throw new Error("Unknown Paseo host: gone");
        if (id === "changed") throw new Error("Paseo connection changed; call getPaseoClient again: changed");
        if (id === "expired") throw new Error("Paseo client is released: expired");
        assert.equal(JSON.stringify(events), JSON.stringify(["agent.provider_subagents.update"]));
        assert.equal(signal.aborted, false);
        return {
          subscribe: (observer: Observer) => observers.set(id, observer),
          release: async () => { released.push(id); },
        };
      },
    }),
  };
  const source = readFileSync(join(process.cwd(), "client/running-items.ts"), "utf8");
  const js = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS } }).outputText;
  const shared = await import("../shared/running-items.ts");
  const agentRpc = await import("../shared/agent-rpc.ts");
  const moduleExports: {
    useProviderSubagents?: (enabled: boolean) => {
      byHost: ReadonlyMap<string, SubagentIndex>;
      syncEpoch: ReadonlyMap<string, number>;
      subscribeAgent(hostId: string, agentId: string, listener: () => void): () => void;
    };
  } = {};
  const require = (name: string) =>
    name === "react"
      ? react
      : name === "../shared/running-items"
        ? shared
        : name === "../shared/agent-rpc"
          ? agentRpc
          : plugin;
  runInNewContext(js, { exports: moduleExports, require, AbortController, Map, Set, JSON, Object, Date });
  slotIdx = 0;
  const api = moduleExports.useProviderSubagents!(true);
  assert.deepEqual([...observers.keys()], ["one"]);
  const one = observers.get("one")!;
  assert.equal((slots[0] as Map<string, number>).size, 0);
  one.snapshot();
  assert.equal((slots[0] as Map<string, number>).get("one"), 1, "snapshot increments only this host’s epoch");
  const stateUpdatesAfterSnapshot = stateUpdates;

  let pTicks = 0;
  let otherTicks = 0;
  const unsubP = api.subscribeAgent("one", "p", () => { pTicks += 1; });
  const unsubOther = api.subscribeAgent("one", "other", () => { otherTicks += 1; });

  one.update({ type: "agent.provider_subagents.update", payload: { kind: "upsert", subagent: sub("a") } });
  assert.equal(stateUpdates, stateUpdatesAfterSnapshot, "sub-agent upserts must NOT trigger root setState re-renders");
  assert.equal(pTicks, 1, "affected parent listener is notified");
  assert.equal(otherTicks, 0, "unrelated parent listener is untouched");

  const before = api.byHost;
  one.update({ type: "agent.provider_subagents.update", payload: { kind: "timeline" } });
  one.update({ type: "agent.background_work.update", payload: {} });
  assert.equal(api.byHost, before);
  assert.deepEqual([...api.byHost.get("one")!.get("p")!.keys()], ["a"]);
  unsubP();
  unsubOther();
  cleanup!();
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(released, ["one"]);
  one.update({ type: "agent.provider_subagents.update", payload: { kind: "upsert", subagent: sub("late") } });
  assert.deepEqual([...api.byHost.get("one")!.get("p")!.keys()], ["a"]);
});

test("heartbeats and other background kinds wait; shells, monitors and sub-agents work", () => {
  const bg = (kind: string) => ({ type: "background" as const, key: `bg:${kind}`, depth: 0 as const, item: { id: kind, kind, description: null, startedAt: "2026-01-01T00:00:00Z" } });
  const subEntry = { type: "subagent" as const, key: "sub:a", depth: 0 as const, subagent: { id: "a", parentAgentId: "p", provider: "claude", title: null, description: null, status: "running" as const, createdAt: "", updatedAt: "" } };
  assert.equal(isWaitingEntry(bg("heartbeat")), true);
  assert.equal(isWaitingEntry(bg("shell")), false);
  assert.equal(isWaitingEntry(bg("monitor")), false);
  assert.equal(isWaitingEntry(subEntry), false);
  assert.equal(runningOpenByDefault([bg("heartbeat")]), false, "only waiting: starts folded");
  assert.equal(runningOpenByDefault([bg("heartbeat"), bg("shell")]), true, "something works: starts open");
  assert.equal(runningOpenByDefault([subEntry]), true);
});

test("agent.provider-subagents.list lists running and failed sub-agents, skipping hosts without a route", async () => {
  const handlers = new Map<string, (input: unknown) => Promise<unknown>>();
  const queried: string[] = [];
  const pool = createLocalDaemonPool(async (): Promise<LocalDaemon> => ({
    connect: async () => {},
    close: async () => {},
    getLastServerInfoMessage: () => ({ serverId: "srv_own" }),
    clearAgentAttention: async () => {},
    updateAgent: async () => {},
    removeProject: async () => ({ removedWorkspaceIds: [] }),
    listProviderSubagents: async (parentAgentId: string) => {
      queried.push(parentAgentId);
      if (parentAgentId === "gone") throw new Error("not found");
      return {
        subagents: [
          sub("r1", { parentAgentId, status: "running" }),
          sub("f1", { parentAgentId, status: "failed" }),
          sub("c1", { parentAgentId, status: "completed" }),
        ],
      };
    },
  }));
  const server = {
    handle(contract: { name: string }, handler: (input: unknown) => Promise<unknown>) {
      handlers.set(contract.name, handler);
    },
  } as unknown as PluginServerContext;
  const stop = registerAgent(server, pool);
  try {
    const call = handlers.get(listProviderSubagents.name)!;
    const remote = await call({ hostId: "srv_other", parentAgentIds: ["p1"] });
    assert.deepEqual(remote, { done: false, subagents: {} });
    assert.deepEqual(queried, []);

    const local = listProviderSubagents.output.parse(
      await call({ hostId: "srv_own", parentAgentIds: ["p1", "p1", "gone"] }),
    );
    assert.equal(local.done, true);
    assert.deepEqual(queried.sort(), ["gone", "p1"]);
    assert.deepEqual(
      local.subagents.p1.map((item) => item.id),
      ["r1", "f1"],
      "completed sub-agents are filtered on the server",
    );
  } finally {
    await stop();
  }
});

test("mark-read and sub-agent lists use the registered host, validate its identity and release the channel", async () => {
  const calls: unknown[] = [];
  const local: LocalDaemon = {
    connect: async () => {},
    close: async () => {},
    getLastServerInfoMessage: () => ({ serverId: "own" }),
    listHosts: async () => ({ hosts: [{ serverId: "a", status: "online" }, { serverId: "b", status: "offline" }] }),
    clearAgentAttention: async () => { assert.fail("never mark local"); },
    updateAgent: async () => {},
    removeProject: async () => ({ removedWorkspaceIds: [] }),
  };
  let identity = "a";
  const pool = createLocalDaemonPool(async () => local, async (origin, id) => {
    assert.equal(origin, local);
    assert.equal(id, "a");
    return {
      ...local,
      getLastServerInfoMessage: () => ({ serverId: identity }),
      close: async () => { calls.push("close"); },
      clearAgentAttention: async (ids) => { calls.push(["mark", ids]); },
      listProviderSubagents: async (id) => {
        calls.push(["list", id]);
        return { subagents: [sub("remote", { parentAgentId: id })] };
      },
    };
  });
  const handlers = new Map<string, (input: unknown) => Promise<unknown>>();
  const stop = registerAgent({
    handle(contract: { name: string }, handler: (input: unknown) => Promise<unknown>) {
      handlers.set(contract.name, handler);
    },
  } as unknown as PluginServerContext, pool);
  try {
    const mark = (hostId: string) => handlers.get(markAgentsRead.name)!({ hostId, agentIds: ["p", "p"] });
    assert.deepEqual(await mark("b"), { done: false });
    assert.deepEqual(await mark("a"), { done: true });
    const list = await handlers.get(listProviderSubagents.name)!({ hostId: "a", parentAgentIds: ["p"] });
    assert.deepEqual(list, { done: true, subagents: { p: [sub("remote")] } });
    identity = "wrong";
    assert.deepEqual(await mark("a"), { done: false });
    assert.deepEqual(calls, [["mark", ["p"]], "close", ["list", "p"], "close", "close"]);
  } finally {
    await stop();
  }
});

test("workspace-layout opens paseo/subagent tabs on ownHost, switches workspace first when needed, and falls back elsewhere", () => {
  const wl = loadClient<{
    extractWorkspaceLayout(client: unknown): ((id: string) => unknown) | undefined;
    readFocusedSubagentKey(state: unknown, hostId: string): string | null;
    openProviderSubagentTab(input: Record<string, unknown>): boolean;
    subagentTabKey(h: string, p: string, s: string): string;
  }>("client/workspace-layout.ts");

  assert.equal(wl.extractWorkspaceLayout({}), undefined);
  const events: string[] = [];
  const client = {
    workspaceLayout(workspaceId: string) {
      return {
        open(target: { panelId: string; params?: Record<string, string> }, opts?: { placement?: { type: string } }) {
          events.push(`layout.open:${workspaceId}:${target.panelId}:${target.params?.parentAgentId}:${target.params?.subagentId}:${opts?.placement?.type ?? "focused"}`);
          return { tabId: "tab-1", paneId: "pane-1" };
        },
        get: () => ({
          focusedTabId: "t_sub",
          tabs: [
            { id: "t_main", paneId: "p1", panelId: "paseo/agent", params: { agentId: "ag_1" } },
            { id: "t_sub", paneId: "p1", panelId: "paseo/subagent", params: { parentAgentId: "ag_1", subagentId: "sub_9" } },
          ],
        }),
        subscribe: () => () => {},
      };
    },
  };
  const layout = wl.extractWorkspaceLayout(client)!;
  assert.equal(typeof layout, "function");
  assert.equal(
    wl.readFocusedSubagentKey(client.workspaceLayout("ws_1").get(), "srv_a"),
    wl.subagentTabKey("srv_a", "ag_1", "sub_9"),
  );
  assert.equal(
    wl.readFocusedSubagentKey({ focusedTabId: "t_main", tabs: client.workspaceLayout("ws_1").get().tabs }, "srv_a"),
    null,
  );

  const wsRef = { kind: "workspace", key: '["srv_a","ws_1"]', hostId: "srv_a", id: "ws_1" };
  const parentRef = { kind: "agent", key: '["srv_a","ag_1"]', hostId: "srv_a", id: "ag_1" };
  const navigation = {
    openWorkspace: (ref: { id: string }) => events.push(`nav.ws:${ref.id}`),
    openAgent: (ref: { id: string }) => events.push(`nav.agent:${ref.id}`),
    openTerminal: () => {},
    openProject: () => {},
  };

  // Already in workspace: opens tab and calls dismiss(), without redundant openWorkspace.
  assert.equal(
    wl.openProviderSubagentTab({
      parent: parentRef,
      subagentId: "sub_9",
      ownHost: "srv_a",
      workspaceRef: wsRef,
      activeWorkspaceKey: wsRef.key,
      workspaceLayout: layout,
      navigation,
      dismiss: () => events.push("dismiss"),
    }),
    true,
  );
  assert.deepEqual(plain(events), [
    "layout.open:ws_1:paseo/subagent:ag_1:sub_9:focused",
    "dismiss",
  ]);

  // Switching from another workspace: openWorkspace runs BEFORE layout.open, plus side-pane placement.
  events.length = 0;
  assert.equal(
    wl.openProviderSubagentTab({
      parent: parentRef,
      subagentId: "sub_9",
      placement: { type: "beside" },
      ownHost: "srv_a",
      workspaceRef: wsRef,
      activeWorkspaceKey: '["srv_a","ws_other"]',
      workspaceLayout: layout,
      navigation,
      dismiss: () => events.push("dismiss"),
    }),
    true,
  );
  assert.deepEqual(plain(events), [
    "nav.ws:ws_1",
    "layout.open:ws_1:paseo/subagent:ag_1:sub_9:beside",
  ]);

  // Remote host never touches ownHost's workspaceLayout; falls back to openAgent.
  events.length = 0;
  const remoteParent = { kind: "agent", key: '["srv_b","ag_2"]', hostId: "srv_b", id: "ag_2" };
  const remoteWs = { kind: "workspace", key: '["srv_b","ws_2"]', hostId: "srv_b", id: "ws_2" };
  assert.equal(
    wl.openProviderSubagentTab({
      parent: remoteParent,
      subagentId: "sub_remote",
      ownHost: "srv_a",
      workspaceRef: remoteWs,
      activeWorkspaceKey: remoteWs.key,
      workspaceLayout: layout,
      navigation,
      dismiss: () => events.push("dismiss"),
    }),
    false,
  );
  assert.deepEqual(plain(events), ["nav.agent:ag_2"]);
});

test("RunningRow opens sub-agent and background-work tabs on ownHost, dismisses failures, and falls back on remote hosts", async () => {
  const { react, mount } = createReact();
  const sharedRunning = await import("../shared/running-items.ts");
  const sharedBgLog = await import("../shared/background-work-log.ts");
  const bgStore = loadClient<Record<string, unknown>>("client/background-work-store.ts", [], { react });
  const wl = loadClient<Record<string, unknown>>("client/workspace-layout.ts", [], {
    react,
    modules: {
      "../shared/background-work-log": sharedBgLog,
      "./background-work-store": bgStore,
    },
  });
  const keyedStore = loadClient<Record<string, unknown>>("client/keyed-store.ts", [], { react });
  const hoverCard = loadClient<Record<string, unknown>>("client/tree/hover-card.tsx", [], {
    react,
    modules: { "@getpaseo/plugin/client/ui": stubModule({ Icon: "Icon" }) },
  });

  const copied: string[] = [];
  const stopped: string[] = [];
  const dismissed: string[] = [];
  const actions: string[] = [];
  type CapturedMenu = {
    title: string;
    items: { id: string; label: string; onPress(): void }[];
    details?: unknown;
    showDetailsOnWeb?: boolean;
  };
  let openedMenu: CapturedMenu | null = null;
  const currentMenu = (): CapturedMenu | null => openedMenu;

  const mod = loadClient<{
    RunningRow: (props: Record<string, unknown>) => unknown;
  }>("client/tree/running.tsx", [], {
    react,
    modules: {
      "@getpaseo/plugin/client": stubModule({
        useTranslation: () => ({ t: (k: string) => k }),
      }),
      "@getpaseo/plugin/client/ui": stubModule({
        Icon: "Icon",
        copyText: async (txt: string) => { copied.push(txt); },
        useToast: () => ({ show: () => {}, error: () => {} }),
      }),
      "../../shared/running-items": sharedRunning,
      "../../shared/heartbeat-index": await import("../shared/heartbeat-index.ts"),
      "../workspace-layout": wl,
      "../keyed-store": keyedStore,
      "./hover-card": hoverCard,
      "../marks": { StatusMark: "StatusMark" },
      "../running-items": {
        stopBackgroundWork: async (_ref: unknown, item: { id: string }) => { stopped.push(item.id); },
        useAgentSubagents: () => undefined,
        useBackgroundWork: () => [],
        useSeedSubagents: () => {},
      },
      "./row": { Row: "Row" },
    },
  });

  const expand = (node: unknown): unknown => {
    if (node === null || node === undefined || typeof node !== "object") return node;
    if (Array.isArray(node)) return node.map(expand);
    const el = node as { type: unknown; props: Record<string, unknown> };
    if (typeof el.type === "function") return expand((el.type as (p: Record<string, unknown>) => unknown)(el.props));
    const children =
      typeof el.props?.children === "function"
        ? (el.props.children as (hovered: boolean) => unknown)(true)
        : el.props?.children;
    const card = typeof el.props?.card === "function" ? (el.props.card as () => unknown)() : null;
    return {
      type: el.type,
      props: {
        ...el.props,
        children: card ? [expand(children), expand(card)] : expand(children),
      },
    };
  };

  const parentRef = { kind: "agent", key: '["srv_a","ag_1"]', hostId: "srv_a", id: "ag_1" };
  const wsRef = { kind: "workspace", key: '["srv_a","ws_1"]', hostId: "srv_a", id: "ws_1" };
  const tabKey = (wl.subagentTabKey as (h: string, p: string, s: string) => string)("srv_a", "ag_1", "sub_1");

  const defaultView = {
    active: { workspace: wsRef, agent: parentRef },
    navigation: {
      openWorkspace: (r: { id: string }) => actions.push(`ws:${r.id}`),
      openAgent: (r: { id: string }) => actions.push(`agent:${r.id}`),
      openTerminal: () => {},
      openProject: () => {},
    },
    dismiss: () => actions.push("dismiss"),
  };

  const makeCtx = (overrides: Record<string, unknown> = {}) => ({
    ownHost: "srv_a",
    hasOpenProviderSubagent: false,
    workspaceLayout: (wsId: string) => ({
      open: (target: { panelId: string; params?: Record<string, string> }, opts?: { placement?: { type: string } }) => {
        const paramKey = target.params?.subagentId ?? target.params?.agentId ?? "";
        actions.push(`open:${wsId}:${target.panelId}:${paramKey}:${opts?.placement?.type ?? "focused"}`);
        return { tabId: "t1", paneId: "p1" };
      },
      get: () => ({ focusedTabId: null, tabs: [] }),
      subscribe: () => () => {},
    }),
    schedules: { get: () => undefined, subscribe: () => () => {} },
    activeSubagent: {
      subscribe: () => () => {},
      get: (k: string) => (k === tabKey ? true : undefined),
    },
    focusedSubagentEntry: {
      subscribe: () => () => {},
      get: () => undefined,
    },
    compact: false,
    p: { foreground: "#fff", muted: "#888", danger: "#f00" },
    g: { titleLine: 18, titleFontSize: 13 },
    settings: { boldActiveTitle: true },
    agentWorkspace: new Map([[parentRef.key, wsRef.key]]),
    workspaceRefs: new Map([[wsRef.key, wsRef]]),
    subagents: {
      dismiss: (_ref: unknown, id: string) => dismissed.push(id),
    },
    beginNavigation: () => defaultView,
    guard: <T extends (...args: never[]) => unknown>(fn: T) => fn,
    openContextMenu: (
      title: string,
      _x: number,
      _y: number,
      items: { id: string; label: string; onPress(): void }[],
      details?: unknown,
      showDetailsOnWeb?: boolean,
    ) => {
      openedMenu = { title, items, details, showDetailsOnWeb };
    },
    ...overrides,
  });

  // 1. Running provider sub-agent: active highlight, click opens tab, menu & hover support side-pane open.
  const [subEntry] = sharedRunning.runningEntries(
    new Map([["sub_1", sub("sub_1", { title: "Explore", description: "Trace layout store", subtitle: "Explore · Haiku 4.5" })]]),
    [],
  );
  const subTree = expand(mount(mod.RunningRow, { entry: subEntry, parent: parentRef, depth: 1, ctx: makeCtx() }).tree());
  const subRow = findAll(subTree, (el) => el.type === "Row")[0]!;
  assert.equal(subRow.props.active, true, "focused paseo/subagent marks RunningRow active");
  assert.equal(subRow.props.cardAlways, true);
  assert.ok(textOf(subTree).includes("Trace layout store"));

  subRow.props.onPress();
  assert.deepEqual(plain(actions), ["open:ws_1:paseo/subagent:sub_1:focused", "dismiss"]);

  actions.length = 0;
  const besideBtn = findAll(subTree, (el) => el.props?.accessibilityLabel === "runningOpenBeside")[0]!;
  besideBtn.props.onPress({ stopPropagation() {} });
  assert.deepEqual(plain(actions), ["open:ws_1:paseo/subagent:sub_1:beside", "dismiss"]);

  subRow.props.onContextMenu(10, 20);
  assert.deepEqual(
    plain(openedMenu!.items.map((i) => i.id)),
    ["open-subagent", "open-beside", "open-parent", "copy-title"],
  );

  // 2. Failed provider sub-agent: hover button & menu dismiss it.
  const [failEntry] = sharedRunning.runningEntries(
    new Map([["sub_f", sub("sub_f", { status: "failed", description: "Broken task" })]]),
    [],
  );
  const failTree = expand(mount(mod.RunningRow, { entry: failEntry, parent: parentRef, depth: 1, ctx: makeCtx() }).tree());
  const dismissBtn = findAll(failTree, (el) => el.props?.accessibilityLabel === "runningDismiss")[0]!;
  dismissBtn.props.onPress({ stopPropagation() {} });
  assert.deepEqual(plain(dismissed), ["sub_f"]);

  // 3. Background task on ownHost: pressing opens custom background-work tab; hover offers side-pane + stop; menu offers open & beside.
  actions.length = 0;
  openedMenu = null;
  const [bgEntry] = sharedRunning.runningEntries(undefined, [
    work("bg_1", {
      kind: "shell",
      description: "Watch server",
      command: "npm run dev -- --port 5173 --host 127.0.0.1",
      canStop: true,
    }),
  ]);
  const [waitingEntry] = sharedRunning.runningEntries(undefined, [work("timer", { kind: "heartbeat", canStop: false })]);
  // Swapping the indicator for actions must not resize the title or move the next row.
  for (const densityPreset of ["compact", "standard", "relaxed"] as const) {
    for (const fontScale of ["small", "standard", "large"] as const) {
      const g = computeGeometry({ densityPreset, fontScale });
      for (const [entry, width] of [[subEntry, 16], [failEntry, 16], [waitingEntry, 16], [bgEntry, 34]] as const) {
        const row = mount(mod.RunningRow, { entry, parent: parentRef, depth: 1, ctx: makeCtx({ g }) }).tree();
        for (const hovered of [false, true, false]) {
          const content = row.props.children(hovered);
          const title = findAll(content, (el) => el.type === "View" && el.props.style?.minWidth === 0)[0]!;
          const slot = title.props.children.at(-1);
          assert.equal(slot?.props.style?.height, g.titleLine, "status and actions use the title height");
          assert.equal(slot.props.style.width, width, "reserve every action before hover");
          assert.equal(findAll(slot, (el) => el.type === "Pressable").length, hovered ? (width === 34 ? 2 : 1) : 0);
        }
      }
    }
  }

  const tomorrow = new Date(Date.now() + 86400000);
  tomorrow.setHours(9, 30, 0, 0);
  const schedule = { agentKey: parentRef.key, itemId: "timer", nextRunAt: tomorrow.toISOString() };
  const timer = mount(mod.RunningRow, { entry: waitingEntry, parent: parentRef, depth: 1,
    ctx: makeCtx({ schedules: { get: () => [schedule], subscribe: () => () => {} },
      g: computeGeometry({ densityPreset: "compact", fontScale: "standard" }) }) }).tree();
  const timerBody = timer.props.children(false);
  assert.match(textOf(timerBody), /09:30/);
  assert.equal(findAll(timerBody, (el) => el.type === "StatusMark").length, 0, "no duplicate waiting clock");
  assert.equal(findAll(timerBody, (el) => el.props.name === "CalendarDays").length, 1);
  assert.doesNotMatch(textOf(timer.props.children(true)), /09:30/, "actions replace, rather than move, the time");
  const bgTree = expand(mount(mod.RunningRow, { entry: bgEntry, parent: parentRef, depth: 1, ctx: makeCtx() }).tree());
  const bgRow = findAll(bgTree, (el) => el.type === "Row")[0]!;
  assert.ok(
    textOf(bgTree).includes("npm run dev -- --port 5173 --host 127.0.0.1"),
    "hover card includes full command",
  );

  bgRow.props.onPress({ nativeEvent: { clientX: 40, clientY: 80 } });
  assert.deepEqual(plain(actions), ["open:ws_1:background-work:ag_1:focused", "dismiss"]);
  assert.equal(openedMenu, null);

  actions.length = 0;
  const bgBesideBtn = findAll(bgTree, (el) => el.props?.accessibilityLabel === "runningOpenBeside")[0]!;
  bgBesideBtn.props.onPress({ stopPropagation() {} });
  assert.deepEqual(plain(actions), ["open:ws_1:background-work:ag_1:beside", "dismiss"]);

  bgRow.props.onContextMenu(12, 24);
  const ownBgMenu = currentMenu();
  assert.ok(ownBgMenu);
  assert.deepEqual(
    plain(ownBgMenu.items.map((i) => i.id)),
    ["open-background", "open-beside", "stop", "open-parent", "copy-command", "copy-title"],
  );
  await ownBgMenu.items.find((i) => i.id === "copy-command")!.onPress();
  assert.deepEqual(plain(copied), ["npm run dev -- --port 5173 --host 127.0.0.1"]);

  // 4. Remote host fallback: pressing while already on parent opens details popover; pressing while away switches to parent.
  actions.length = 0;
  openedMenu = null;
  const remoteCtx = makeCtx({ ownHost: "srv_other" });
  const bgRemoteTree = expand(mount(mod.RunningRow, { entry: bgEntry, parent: parentRef, depth: 1, ctx: remoteCtx }).tree());
  findAll(bgRemoteTree, (el) => el.type === "Row")[0]!.props.onPress({ nativeEvent: { clientX: 40, clientY: 80 } });
  assert.deepEqual(plain(actions), [], "does not no-op openAgent when already on parent on remote host");
  const bgMenu = currentMenu();
  assert.ok(bgMenu);
  assert.equal(bgMenu.showDetailsOnWeb, true);
  assert.deepEqual(
    plain(bgMenu.items.map((i) => i.id)),
    ["stop", "open-parent", "copy-command", "copy-title"],
  );

  openedMenu = null;
  const awayCtx = makeCtx({
    ownHost: "srv_other",
    beginNavigation: () => ({
      active: { workspace: wsRef, agent: { kind: "agent", key: '["srv_a","ag_other"]', hostId: "srv_a", id: "ag_other" } },
      navigation: {
        openWorkspace: (r: { id: string }) => actions.push(`ws:${r.id}`),
        openAgent: (r: { id: string }) => actions.push(`agent:${r.id}`),
        openTerminal: () => {},
        openProject: () => {},
      },
      dismiss: () => actions.push("dismiss"),
    }),
  });
  const bgAway = expand(mount(mod.RunningRow, { entry: bgEntry, parent: parentRef, depth: 1, ctx: awayCtx }).tree());
  findAll(bgAway, (el) => el.type === "Row")[0]!.props.onPress();
  assert.deepEqual(plain(actions), ["agent:ag_1"]);
  assert.equal(openedMenu, null);
});
