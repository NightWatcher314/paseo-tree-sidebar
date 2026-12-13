import { test } from "node:test";
import assert from "node:assert/strict";
import { loadClient } from "./helpers/client-sandbox.ts";
import * as sessionStatus from "../shared/session-status.ts";
import * as capsule from "../shared/capsule-details.ts";
import { createKeyedStore } from "../client/keyed-store.ts";
import type { AgentDetails } from "../client/agent-activity.ts";

function observe(react: unknown, plugin: object) {
  const store = createKeyedStore<AgentDetails>();
  const client = loadClient("client/agent-activity.ts", [], {
    react,
    modules: { "@getpaseo/plugin/client": plugin, "../shared/session-status": sessionStatus, "../shared/capsule-details": capsule },
    globals: { AbortController, Map, Set },
  });
  client.useAgentActivity(store);
  return store;
}

test("agent activity subscription tracks snapshots and updates per host and stops after cleanup", async () => {
  type Callbacks = { snapshot: (value: any) => void; update: (value: any) => void; error: () => void };
  const callbacks = new Map<string, Callbacks>();
  const signals = new Map<string, AbortSignal>();
  let state: ReadonlyMap<string, ReadonlyMap<string, string>> = new Map();
  let cleanup: (() => void) | undefined;
  const react = {
    useState: () => [state, (update: any) => { state = typeof update === "function" ? update(state) : update; }],
    useEffect: (effect: () => () => void) => { cleanup = effect(); },
  };
  let resolvePage!: (value: unknown) => void;
  const plugin = {
    useHosts: () => [{ serverId: "one", status: "online" }, { serverId: "two", status: "online" }, { serverId: "offline", status: "offline" }],
    getPaseoClient: (id: string) => ({ agents: { list: async ({ signal, filter, page }: any) => {
      assert.ok(filter.statuses.includes("idle"));
      if (page) return new Promise((resolve) => { resolvePage = resolve; });
      signals.set(id, signal);
      return { subscription: { subscribe: (handlers: Callbacks) => callbacks.set(id, handlers), release: async () => {} } };
    } } }),
  };
  const details = observe(react, plugin);
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual([...callbacks.keys()].sort(), ["one", "two"]);
  const one = callbacks.get("one")!;
  const two = callbacks.get("two")!;
  const agent = (id: string, waiting: boolean) => ({ id, pendingPermissions: waiting ? [{}] : [] });
  one.snapshot({ entries: [{ agent: agent("a", true) }, { agent: agent("b", false) }] });
  two.snapshot({ entries: [{ agent: agent("a", true) }] });
  assert.deepEqual([...state.get("one")!.keys()], ["a"]);
  one.update({ type: "agent_update", payload: { kind: "upsert", agent: agent("b", true) } });
  assert.deepEqual([...state.get("one")!.keys()].sort(), ["a", "b"]);
  one.update({ type: "agent_update", payload: { kind: "upsert", agent: agent("a", false) } });
  assert.deepEqual([...state.get("one")!.keys()], ["b"]);
  assert.deepEqual([...state.get("two")!.keys()], ["a"]);
  one.update({ type: "agent_update", payload: { kind: "remove", agentId: "b" } });
  assert.equal(state.has("one"), false);
  assert.equal(state.get("two")!.get("a"), "needs_input");
  const idle = agent("parent", false);
  one.snapshot({ entries: [
    { agent: { ...idle, waitingOn: 2, backgroundWork: { count: 0 } } },
    { agent: { ...agent("timer", false), waitingOn: 0, backgroundWork: { count: 1 } } },
    { agent: { ...agent("shell", false), backgroundWork: { count: 1, runningCount: 1 } } },
    { agent: { ...agent("ask", true), waitingOn: 1 } },
  ], pageInfo: { nextCursor: "more" } });
  assert.deepEqual([...state.get("one")!], [["parent", "waiting"], ["shell", "waiting"], ["ask", "needs_input"]]);
  const before = state;
  one.update({ type: "agent_update", payload: { kind: "upsert", agent: { ...idle, waitingOn: 1 } } });
  assert.equal(details.get('["one","parent"]')?.waitingOn, 1);
  assert.equal(state, before, "a count change within waiting keeps the map stable");
  one.update({ type: "agent_update", payload: { kind: "upsert", agent: { ...idle, waitingOn: 0 } } });
  one.update({ type: "agent_update", payload: { kind: "remove", agentId: "gone" } });
  resolvePage({ entries: [
    { agent: { ...agent("gone", false), waitingOn: 1 } },
    { agent: { ...agent("later", false), waitingOn: 1 } },
  ], pageInfo: { nextCursor: null } });
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual([...state.get("one")!], [["shell", "waiting"], ["ask", "needs_input"], ["later", "waiting"]]);
  assert.equal(details.get('["one","gone"]'), undefined);
  assert.equal(details.get('["one","later"]')?.waitingOn, 1);
  const running = { ...idle, status: "running", activeTurn: { startedAt: "2026-01-01T00:00:00Z" } };
  one.update({ type: "agent_update", payload: { kind: "upsert", agent: running } });
  const turn = details.get('["one","parent"]');
  assert.equal(turn?.startedAt, running.activeTurn.startedAt);
  one.update({ type: "agent_update", payload: { kind: "upsert", agent: running } });
  assert.equal(details.get('["one","parent"]'), turn);
  one.update({ type: "agent_update", payload: { kind: "upsert", agent: { ...idle, status: "error", lastError: "Timed out: secret" } } });
  assert.equal(details.get('["one","parent"]')?.failure, "capsuleTimeout");
  assert.doesNotMatch(JSON.stringify(details.get('["one","parent"]')), /secret/);
  one.snapshot({ entries: [] });
  assert.equal(details.current().size, 0);
  two.error();
  assert.equal(state.size, 0);
  cleanup!();
  assert.equal(signals.get("one")!.aborted, true);
  assert.equal(signals.get("two")!.aborted, true);
  one.snapshot({ entries: [{ agent: agent("late", true) }] });
  assert.equal(state.size, 0);
});

test("a subscription returned after unmount is released", async () => {
  let cleanup: (() => void) | undefined;
  let finish!: (value: unknown) => void;
  let released = 0;
  let subscribed = false;
  const react = {
    useState: () => [new Map(), () => {}],
    useEffect: (effect: () => () => void) => { cleanup = effect(); },
  };
  const plugin = {
    useHosts: () => [{ serverId: "one", status: "online" }],
    getPaseoClient: () => ({ agents: { list: () => new Promise((resolve) => { finish = resolve; }) } }),
  };
  observe(react, plugin);
  cleanup!();
  finish({ subscription: { release: async () => { released++; }, subscribe: () => { subscribed = true; } } });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(released, 1);
  assert.equal(subscribed, false);
});
