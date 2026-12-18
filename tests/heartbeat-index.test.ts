import assert from "node:assert/strict";
import { test } from "node:test";
import type { PluginServerContext } from "@getpaseo/plugin/server";
import { listHeartbeats } from "../shared/agent-rpc.ts";
import { heartbeatHosts, heartbeatRefreshMs, indexHeartbeats, nextRunText, reconcileHeartbeats, sameScheduledTasks } from "../shared/heartbeat-index.ts";
import { groupCapsuleItems } from "../shared/capsule-details.ts";
import { entryIcon, runningEntries } from "../shared/running-items.ts";
import { registerAgent } from "../server/agent.ts";
import { createLocalDaemonPool, type LocalDaemon } from "../server/core/local-daemon.ts";
import type { ProjectTree, TreeNode } from "../shared/tree.ts";

const today = new Date(2026, 11, 15, 8, 30);
const nextRunAt = new Date(2026, 11, 15, 9, 30).toISOString();
const item = { agentId: "a", itemId: "heartbeat:am", name: "daily", createdAt: today.toISOString(), nextRunAt };

test("one schedule lookup per host selects only live heartbeats for requested agents, without prompts or history", async () => {
  let calls = 0;
  let closed = 0;
  const active = { id: "am", target: { type: "agent", agentId: "a" }, status: "active",
    prompt: "private", name: "daily", createdAt: item.createdAt, nextRunAt, runs: ["private"] } as const;
  const local: LocalDaemon = {
    connect: async () => {}, close: async () => {}, getLastServerInfoMessage: () => ({ serverId: "own" }),
    listHosts: async () => ({ hosts: [{ serverId: "bot", status: "online" }] }),
    clearAgentAttention: async () => {}, updateAgent: async () => {}, removeProject: async () => ({ removedWorkspaceIds: [] }),
    scheduleList: async () => {
      calls++;
      return { error: null, schedules: [
        active, { ...active, id: "paused", status: "paused" }, { ...active, id: "done", status: "completed" },
        { ...active, id: "other", target: { type: "agent", agentId: "other" } },
        { ...active, id: "root", target: { type: "new-agent" } },
        { ...active, id: "final", target: { type: "agent", agentId: "b" }, nextRunAt: null },
      ] };
    },
  };
  const pool = createLocalDaemonPool(async () => local, async () => ({
    ...local, getLastServerInfoMessage: () => ({ serverId: "bot" }), close: async () => { closed++; },
  }));
  const handlers = new Map<string, (input: unknown) => Promise<unknown>>();
  const stop = registerAgent({ handle(contract: { name: string }, handler: (input: unknown) => Promise<unknown>) {
    handlers.set(contract.name, handler);
  } } as unknown as PluginServerContext, pool);
  try {
    const call = (hostId: string) => handlers.get(listHeartbeats.name)!({ hostId, agentIds: ["a", "b", "a"] });
    const expected = { done: true, items: [item, { ...item, agentId: "b", itemId: "heartbeat:final", nextRunAt: null }] };
    assert.deepEqual(await call("own"), expected);
    assert.deepEqual(await call("bot"), expected);
    assert.deepEqual(await call("offline"), { done: false, items: [] });
    assert.equal(calls, 2);
    assert.equal(closed, 1);
    local.scheduleList = async () => { throw Error("no schedule access"); };
    assert.deepEqual(await call("own"), { done: false, items: [] });
    local.scheduleList = undefined;
    assert.deepEqual(await call("own"), { done: false, items: [] });
  } finally {
    await stop();
  }
});

const refs = new Map([
  ["local", { hostId: "own", id: "a" }], ["local2", { hostId: "own", id: "b" }],
  ["remote", { hostId: "bot", id: "a" }], ["offline", { hostId: "gone", id: "a" }],
]);
const work = new Map([["remote", 1], ["local", 1], ["local2", 3], ["offline", 1]]);
const chat = (key: string, ...children: TreeNode[]): TreeNode => ({ kind: "agent", key, children });

test("calendar aggregation reaches folded workspace roots, never follows links or leaks across hosts", () => {
  const hosts = heartbeatHosts(work, refs, new Set(["own", "bot"]));
  assert.deepEqual(hosts.map((h) => [h.hostId, [...h.agents.keys()]]), [["bot", ["a"]], ["own", ["a", "b"]]]);
  const root = { kind: "workspace", key: "ws", primaryAgentKey: "main", agentKey: null, linkedWorkspaces: ["remote-ws"],
    children: [chat("main", chat("local")), chat("local2")] } as const;
  const tree: ProjectTree[] = [{ projectKey: "p", roots: [root,
    { kind: "workspace", key: "remote-ws", agentKey: "remote", children: [] }] }];
  const rows = indexHeartbeats(tree, hosts, [[{ ...item, nextRunAt: null }], [item, { ...item, agentId: "b", itemId: "heartbeat:pm" }]], today.getTime());
  assert.deepEqual(rows.get("ws")?.map((x) => x.agentKey), ["local", "local2"]);
  assert.equal(rows.get("main")?.length, 1);
  assert.equal(rows.get("local")?.[0]?.nextRunAt, nextRunAt);
  assert.equal(rows.get("remote-ws")?.[0]?.nextRunAt, null);
  assert.equal(rows.get("p"), undefined);
  assert.equal(sameScheduledTasks(rows.get("local")!, rows.get("remote")!), false);
  assert.equal(sameScheduledTasks(rows.get("local")!, [...rows.get("main")!]), true);
  assert.equal(indexHeartbeats(tree, hosts, [[], []]).size, 0);
  const filtered = indexHeartbeats([{ projectKey: "p", roots: [
    { ...root, children: [{ ...chat("local", chat("local2")), contextOnly: true }] },
  ] }], hosts, [[], [item, { ...item, agentId: "b" }]]);
  assert.deepEqual(filtered.get("ws")?.map((x) => x.agentKey), ["local2"]);
});

test("host refresh preserves the last good schedule, clears on success and hides expired times", () => {
  const now = today.getTime();
  const hosts = heartbeatHosts(work, refs, new Set(["own"]));
  const good = { data: { done: true, items: [item] }, dataUpdatedAt: now };
  const first = reconcileHeartbeats(hosts, [good], new Map(), now);
  const pending = reconcileHeartbeats(hosts, [{ dataUpdatedAt: 0 }], first, now + 1);
  assert.deepEqual(pending, first);
  const denied = { data: { done: false, items: [] }, dataUpdatedAt: now + 2 };
  assert.deepEqual(reconcileHeartbeats(hosts, [denied], first, now + 2), first);
  assert.equal(reconcileHeartbeats(hosts, [denied], first, now + 700000).size, 0);
  assert.equal(reconcileHeartbeats([], [], first, now).size, 0);
  const empty = { data: { done: true, items: [] }, dataUpdatedAt: now + 3 };
  assert.deepEqual(reconcileHeartbeats(hosts, [empty], first, now + 3).get("own")?.items, []);
  const newHost = heartbeatHosts(work, refs, new Set(["bot"]));
  assert.equal(reconcileHeartbeats(newHost, [], first, now + 1).size, 0);
  const after = indexHeartbeats([], hosts, [[item]], Date.parse(nextRunAt));
  assert.equal(after.get("local")?.[0]?.nextRunAt, null);
});

test("merged details keep exactly one scheduled item per heartbeat and never count it as waiting", () => {
  const tasks = runningEntries(undefined, [{ kind: "heartbeat", description: "daily", startedAt: today.toISOString(), id: item.itemId }]);
  assert.equal(entryIcon(tasks[0]!), "CalendarDays");
  const { groups, scheduled } = groupCapsuleItems(chat("a"), () => undefined, () => false, tasks,
    [{ ...item, agentKey: "a" }, { ...item, itemId: "heartbeat:extra", agentKey: "child" }]);
  assert.deepEqual(groups.waiting, []);
  assert.deepEqual(groups.running, []);
  assert.equal(scheduled.length, 2);
  assert.equal(scheduled[0]?.entry, tasks[0]);
  assert.equal(scheduled[1]?.entry, undefined);
});

test("next firing uses device time, includes another day's date, and never advertises an expired firing", () => {
  const now = today.getTime();
  assert.equal(nextRunText(nextRunAt, now), "09:30");
  assert.equal(nextRunText(new Date(2026, 11, 16, 0, 5).toISOString(), now), "12/16 00:05");
  assert.equal(nextRunText(today.toISOString(), now), null);
  assert.equal(nextRunText("bad date", now), null);
  assert.equal(nextRunText(null, now), null);
  assert.equal(heartbeatRefreshMs([item], now), 300000);
  assert.equal(heartbeatRefreshMs([item], Date.parse(nextRunAt) - 30000), 31000);
  assert.equal(heartbeatRefreshMs([item], Date.parse(nextRunAt)), 15000);
  assert.equal(heartbeatRefreshMs([item], Date.parse(nextRunAt) + 86400000), 300000);
});
