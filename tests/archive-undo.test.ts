import assert from "node:assert/strict";
import { test } from "node:test";
import type { PluginServerContext } from "@getpaseo/plugin/server";
import { registerArchiveUndo } from "../server/archive-undo.ts";
import { createLocalDaemonPool, type LocalDaemon } from "../server/core/local-daemon.ts";
import { undoWorkspaceArchive } from "../shared/archive-undo.ts";

function setup() {
  const calls: string[] = [];
  const closed: string[] = [];
  const daemon = (host: string): LocalDaemon => ({
    connect: async () => {},
    close: async () => { closed.push(host); },
    getLastServerInfoMessage: () => ({ serverId: host, features: { workspaceArchiveUndo: true } }),
    clearAgentAttention: async () => {},
    updateAgent: async () => {},
    removeProject: async () => ({ removedWorkspaceIds: [] }),
    undoWorkspaceArchive: async (id) => { calls.push(host + ":" + id); },
  });
  const local = daemon("here");
  const remote = daemon("there");
  local.listHosts = async () => ({
    hosts: [{ serverId: "there", status: "online" }, { serverId: "offline", status: "offline" }],
  });
  const pool = createLocalDaemonPool(async () => local, async () => remote);
  let handle!: (input: {hostId: string; workspaceId: string}) => Promise<{done: boolean}>;
  registerArchiveUndo({
    handle(contract: typeof undoWorkspaceArchive, fn: typeof handle) {
      assert.equal(contract, undoWorkspaceArchive);
      handle = fn;
    },
  } as unknown as PluginServerContext, pool);
  const undo = (hostId: string) => handle({ hostId, workspaceId: "same-id" });
  return { local, remote, calls, closed, undo, pool };
}

test("local and routed workspaces with the same id are distinct, simultaneous undo requests coalesce", async () => {
  const { calls, closed, undo, pool } = setup();
  try {
    const results = await Promise.all([undo("here"), undo("there"), undo("here"), undo("there")]);
    assert.deepEqual(results, Array(4).fill({ done: true }));
    assert.deepEqual(calls.sort(), ["here:same-id", "there:same-id"]);
    assert.deepEqual(closed, ["there"]);
    await undo("here");
    assert.equal(calls.length, 3, "a new archive can be undone after the first request settled");
  } finally {
    await pool.stop();
  }
});

test("missing, offline, mismatched and unsupported hosts never trigger a local undo", async () => {
  const { local, remote, calls, closed, undo, pool } = setup();
  try {
    for (const host of ["unknown", "offline"]) assert.deepEqual(await undo(host), { done: false });
    remote.getLastServerInfoMessage = () => ({ serverId: "unrelated", features: { workspaceArchiveUndo: true } });
    assert.deepEqual(await undo("there"), { done: false });
    remote.getLastServerInfoMessage = () => ({ serverId: "there" });
    assert.deepEqual(await undo("there"), { done: false });
    local.undoWorkspaceArchive = undefined;
    assert.deepEqual(await undo("here"), { done: false });
    assert.deepEqual(calls, []);
    assert.deepEqual(closed, ["there", "there"]);
  } finally {
    await pool.stop();
  }
});

test("an undo rejection does not claim success or drop the shared connection", async () => {
  const { local, calls, closed, undo, pool } = setup();
  try {
    local.undoWorkspaceArchive = async () => { throw new Error("rejected"); };
    assert.deepEqual(await undo("here"), { done: false });
    assert.deepEqual(await undo("there"), { done: true });
    assert.deepEqual(calls, ["there:same-id"]);
    assert.deepEqual(closed, ["there"]);
  } finally {
    await pool.stop();
  }
});
