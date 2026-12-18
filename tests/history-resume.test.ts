import { test } from "node:test";
import assert from "node:assert/strict";
import * as status from "../shared/session-status.ts";
import * as perf from "../shared/sidebar-perf.ts";
import { closedArchiveKeys, partitionClosedSessions } from "../shared/closed-sessions.ts";
import { createReact, loadClient } from "./helpers/client-sandbox.ts";
import type { TreeNode } from "../shared/tree.ts";

const node = (key: string, ...children: TreeNode[]): TreeNode => ({ kind: "agent", key, children });
const branch = node("branch", node("history"));
const root = node("root", branch, node("idle"), node("other"));
const blocks = [{ projectKey: "p", roots: [root] }];
const old = "2026-12-13T20:00:40.180Z";
const opened = "2026-12-14T05:35:41.070Z";

test("opening a stored child can change labels, initialize the provider and leave it idle without a turn", async () => {
  const { react, mount } = createReact();
  let rows: { key: string; items: { key: string }[] }[] = [];
  let commit = () => {};
  const { useSessionStatus } = loadClient("client/sidebar/use-session-status.ts", [], {
    react: { ...react, useLayoutEffect: (effect: () => void) => { commit = effect; } },
    modules: {
      "@getpaseo/plugin/client": { useAgents: (opts: { groupBy?: unknown }) => opts.groupBy ? rows : [], useWorkspaces: () => [] },
      "../../shared/workspace-activity": await import("../shared/workspace-activity.ts"),
      "../../shared/session-status": status,
      "../../shared/sidebar-perf": perf,
      "../agent-activity": { useAgentActivity: () => new Map() },
      "../keyed-store": { createKeyedStore: () => ({}), useKeyedStore: () => ({}), useDerivedKeyedStore: () => ({}) },
    },
  });
  const ui = mount(() => useSessionStatus(blocks, new Map(), new Set()), {});
  function step(lifecycle: "closed" | "initializing" | "idle" | "running" | "error", lastActivityAt = opened, activity?: status.AgentActivity) {
    const snapshot = { parentAgent: {}, requiresAttention: false, attentionReason: null, lastActivityAt };
    rows = [
      { key: status.agentStatusKey({ ...snapshot, status: "closed", lastActivityAt: old }), items: [{ key: "branch" }, { key: "other" }] },
      { key: status.agentStatusKey({ ...snapshot, status: "idle" }), items: [{ key: "idle" }] },
      { key: status.agentStatusKey({ ...snapshot, status: lifecycle }, activity), items: [{ key: "history" }] },
    ];
    const { agentStatus } = ui.update({});
    commit();
    const groups = partitionClosedSessions(blocks, {
      agentStatus, isLevelPinned: () => false, isTopPinned: () => false,
    });
    const partition = groups.get("root")!;
    return {
      entry: agentStatus.get("history"), closed: partition.closed.map((n) => n.key),
      archivable: closedArchiveKeys(partition), inner: groups.get("branch"),
    };
  }
  assert.deepEqual(step("idle").closed, ["other"], "ordinary idle stays visible");
  assert.deepEqual(step("closed", old).closed, ["branch", "other"]);
  const stamped = step("closed", opened);
  assert.equal(stamped.entry.lastActivityMs, Date.parse(opened));
  assert.equal(stamped.entry.historySortMs, Date.parse(old));
  for (const state of ["initializing", "idle", "idle"] as const) {
    const view = step(state);
    assert.deepEqual(view.closed, ["branch", "other"]);
    assert.equal(view.entry.historySortMs, Date.parse(old));
    assert.equal(view.entry.bucket, "done");
    assert.deepEqual(view.archivable, ["other"], "do not archive a loaded runtime or any ancestor");
    assert.ok(view.inner);
    assert.deepEqual(closedArchiveKeys(view.inner), []);
  }
  assert.deepEqual(step("running").closed, ["other"]);
  assert.deepEqual(step("idle").closed, ["other"], "running clears the previous closed membership");
  step("closed", old);
  assert.deepEqual(step("idle").closed, ["branch", "other"], "the host may coalesce snapshots");
  assert.deepEqual(step("idle", opened, "needs_input").closed, ["other"]);
  step("closed", old);
  assert.deepEqual(step("idle", opened, "waiting").closed, ["other"]);
  step("closed", old);
  assert.deepEqual(step("error").closed, ["other"]);
  step("closed", old);
  step("initializing");
  assert.deepEqual(step("running").closed, ["other"], "initializing and running must have different query keys");
  step("closed", old);
  step("idle");
  const unloaded = step("closed");
  assert.deepEqual(unloaded.archivable, ["branch", "other"], "closing the runtime releases archive protection");
  assert.equal(unloaded.entry.lastActivityMs, Date.parse(opened), "archive dates still come from the host");
  assert.equal(unloaded.entry.historySortMs, Date.parse(old), "unloading a viewed chat is not a turn");
  step("running");
  assert.equal(step("closed").entry.historySortMs, undefined, "a real turn advances the displayed time");
});
