import { findAll, loadClient } from "./helpers/client-sandbox.ts";
import { test } from "node:test";
import { leadingActivity } from "../shared/workspace-activity.ts";
import assert from "node:assert/strict";
import {
  agentBucket, agentStatusKey, capsuleCounts, isAgentTurnActive, parseAgentStatusKey,
} from "../shared/session-status.ts";

test("closed and idle are distinct, and only the closed key includes last activity", () => {
  const idle = { status: "idle", requiresAttention: false, attentionReason: null, parentAgent: null, lastActivityAt: "2026-12-12T00:00:00Z" } as const;
  const key = agentStatusKey(idle);
  assert.equal(key, agentStatusKey({ ...idle, lastActivityAt: "2026-12-13T00:00:00Z" }));
  assert.equal(parseAgentStatusKey(key).closed, false);
  const closed = parseAgentStatusKey(agentStatusKey({ ...idle, status: "closed" }));
  assert.equal(closed.closed, true);
  assert.equal(closed.bucket, "done");
  assert.equal(closed.lastActivityMs, Date.parse(idle.lastActivityAt));
  const missing = parseAgentStatusKey(agentStatusKey({ ...idle, status: "closed", lastActivityAt: "" }));
  assert.equal(missing.closed, true);
  assert.equal(missing.lastActivityMs, undefined);
  const permission = parseAgentStatusKey(agentStatusKey({ ...idle, status: "running" }, "needs_input"));
  assert.equal(permission.bucket, "needs_input");
  assert.equal(permission.activeTurn, true);
  assert.equal(permission.pendingPermission, true);
  const finished = parseAgentStatusKey(agentStatusKey({ ...idle, requiresAttention: true, attentionReason: "finished", parentAgent: "parent" }));
  assert.equal(finished.bucket, "done");
  assert.equal(finished.unread, true, "mark-as-read still sees a finished subagent");
});

test("permission waiting has priority over active status", () => {
  const permission = { status: "running", requiresAttention: true, attentionReason: "permission", parentAgent: null } as const;
  const bucket = agentBucket(permission);
  assert.equal(bucket, "needs_input");
  assert.equal([permission].filter((agent) => agentBucket(agent) === "running").length, 0);
  assert.equal(isAgentTurnActive(permission.status), true); // active turn remains ineligible for archive
  assert.equal(agentBucket({ ...permission, status: "error" }), "failed");
  assert.equal(agentBucket({ ...permission, requiresAttention: false }), "running");
  const subagent = { ...permission, requiresAttention: false };
  assert.equal(agentBucket(subagent, "needs_input"), "needs_input");
  assert.equal(agentBucket(subagent), "running");
  assert.equal(isAgentTurnActive("initializing"), true);
  assert.equal(isAgentTurnActive("idle"), false);
});

test("a finished sub-agent is not unread; its failures and questions still show", () => {
  const finished = { status: "idle", requiresAttention: true, attentionReason: "finished" } as const;
  assert.equal(agentBucket({ ...finished, parentAgent: null }), "attention");
  assert.equal(agentBucket({ ...finished, parentAgent: "agent:parent" }), "done");
  assert.equal(agentBucket({ ...finished, attentionReason: "error", parentAgent: "agent:parent" }), "failed");
  assert.equal(agentBucket({ ...finished, attentionReason: "permission", parentAgent: "agent:parent" }), "needs_input");
  assert.equal(agentBucket({ ...finished, status: "running", parentAgent: "agent:parent" }), "running");
});

test("finish notifications and background work show waiting only outside an active turn", () => {
  const idle = { status: "idle", requiresAttention: false, attentionReason: null, parentAgent: null } as const;
  assert.equal(agentBucket(idle), "done");
  assert.equal(agentBucket(idle, "waiting"), "waiting");
  assert.equal(agentBucket({ ...idle, parentAgent: "parent" }, "waiting"), "waiting");
  assert.equal(agentBucket({ ...idle, status: "running" }, "waiting"), "running");
  assert.equal(agentBucket({ ...idle, status: "initializing" }, "waiting"), "running");
  assert.equal(agentBucket({ ...idle, status: "error" }, "waiting"), "failed");
  assert.equal(agentBucket({ ...idle, requiresAttention: true, attentionReason: "permission" }, "waiting"), "needs_input");
});

test("capsule totals combine descendants and local work without counting the parent", () => {
  assert.deepEqual(
    capsuleCounts({ totalCount: 13, runningCount: 2, needsCount: 1, failedCount: 1 }, { count: 3, active: 1, failedCount: 1 }),
    { total: 16, busy: 3, needs: 1, failed: 2, waiting: 0, unread: 0 },
  );
  assert.deepEqual(capsuleCounts(), { total: 0, busy: 0, needs: 0, failed: 0, waiting: 0, unread: 0 });
});

test("the capsule spins only for active work and preserves input and failure alerts", () => {
  const { SessionCapsule } = loadClient("client/tree/row.tsx", [], {
    modules: {
      "@getpaseo/plugin/client": { useTranslation: () => ({ t: (key: string, values?: { n: number; status?: string }) => values ? key + values.n + (values.status ?? "") : key }) },
      "../marks": { StatusRing: "StatusRing", CountedMark: "CountedMark" },
      "../../shared/workspace-activity": { leadingActivity },
      "../../shared/session-status": { capsuleCounts },
    },
  });
  const p = { running: "blue", warning: "amber", dangerTint: "red" };
  const render = (open: boolean, summary: object, running?: object) =>
    SessionCapsule({ open, summary: { totalCount: 13, ...summary }, running, p, fontSize: 11, onPress() {} });
  const rings = (tree: unknown) => findAll(tree, (el) => el.type === "StatusRing");
  for (const open of [true, false]) {
    const busy = render(open, { runningCount: 2 });
    assert.equal(rings(busy).length, 1);
    assert.equal(rings(busy)[0]!.props.hollow, true);
    assert.match(busy.props.accessibilityLabel, /itemActivityCount2filterStatusRunning/);
    assert.match(render(open, { waitingCount: 1, failedCount: 2 }).props.accessibilityLabel, /itemActivityCount2workspaceFailed · itemActivityCount1filterStatusWaiting/);
    assert.equal(rings(render(open, { waitingCount: 2 })).length, 0);
    assert.equal(rings(render(open, {}, { count: 2, active: 1 })).length, 1);
    const mixed = render(open, { runningCount: 1, needsCount: 1 });
    assert.equal(rings(mixed).length, 1);
    assert.equal(findAll(mixed, (el) => el.type === "CountedMark")[0]!.props.mark.bucket, "needs_input");
  }
  assert.equal(findAll(render(false, { failedCount: 1 }), (el) => el.type === "CountedMark")[0]!.props.mark.bucket, "failed");
});

test("pinned workspaces always render their complete tree, even outside the visible project list", () => {
  const { PinMember } = loadClient("client/sidebar/pinned-section.tsx", ["PinMember"], {
    modules: { "../tree/node": { PinnedTreeRow: "PinnedTreeRow" } },
  });
  for (const agentKey of ["parent", null]) {
    const node = { kind: "workspace", key: "w", agentKey, children: agentKey ? [] : [{ kind: "agent", key: "c" }] };
    const row = PinMember({ item: { key: "ws:w", workspaceKey: "w", node }, ctx: {}, pinnedCtx: { pinnedScope: true } });
    assert.equal(row.type, "PinnedTreeRow");
    assert.equal(row.props.node, node);
    assert.equal(row.props.ctx.pinnedScope, true);
  }
});

test("waiting uses a static muted clock and retains its accessible label", () => {
  const { StatusMark } = loadClient("client/marks.tsx", [], {
    modules: {
      "@getpaseo/plugin/client": { useTranslation: () => ({ t: (key: string) => key }) },
      "@getpaseo/plugin/client/ui": { Icon: "Icon" },
    },
  });
  for (const muted of ["#737681", "#b5b7bf"]) {
    const mark = StatusMark({ bucket: "waiting", p: { muted, running: "#268ae0" } });
    assert.equal(mark.props.accessibilityLabel, "statusWaiting");
    const glyph = mark.props.children;
    const icon = glyph.type(glyph.props);
    assert.equal(icon.type, "Icon");
    assert.equal(icon.props.name, "Clock");
    assert.equal(icon.props.size, 14);
    assert.equal(icon.props.color, muted);
  }
});
