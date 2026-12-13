import { findAll, loadClient } from "./helpers/client-sandbox.ts";
import { test } from "node:test";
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
    { total: 16, busy: 3, needs: 1, failed: 2 },
  );
  assert.deepEqual(capsuleCounts(), { total: 0, busy: 0, needs: 0, failed: 0 });
});

test("the capsule spins only for active work and preserves input and failure alerts", () => {
  const { SessionCapsule } = loadClient("client/tree/row.tsx", [], {
    modules: {
      "@getpaseo/plugin/client": { useTranslation: () => ({ t: (_key: string, values: unknown) => values }) },
      "../marks": { StatusRing: "StatusRing" },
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
    assert.equal(busy.props.accessibilityLabel.running, 2);
    assert.equal(rings(render(open, { waitingCount: 2 })).length, 0);
    assert.equal(rings(render(open, {}, { count: 2, active: 1 })).length, 1);
    assert.equal(rings(render(open, { runningCount: 1, needsCount: 1 })).length, 0);
  }
  assert.equal(render(false, { failedCount: 1 }).props.style({}).backgroundColor, "red");
});

test("fallback pins use the pinned agent's mark and empty workspaces keep their indicator", () => {
  const { PinnedRowBody } = loadClient("client/sidebar/pinned-section.tsx", ["PinnedRowBody"], {
    modules: {
      "@getpaseo/plugin/client": {
        useWorkspace: () => ({ label: "Workspace", indicator: "running" }),
        useTranslation: () => ({ t: (key: string) => key }),
        usePaseo: () => ({}),
      },
      "../marks": { StatusMark: "StatusMark" },
      "../tree/hover-card": { useRowCard: () => ({}) },
      "../keyed-store": { useKeyed: (store: Map<string, string>, key: string) => store.get(key) },
    },
  });
  for (const id of ["parent", "child", null]) {
    const row = PinnedRowBody({
      reference: { key: "workspace" }, guard: (fn: unknown) => fn,
      rootRef: id ? { key: id } : null,
      rootAgent: id ? { title: id, provider: "codex" } : null,
      agentBuckets: new Map([["parent", "waiting"], ["child", "done"]]),
      activeRow: new Map(),
      p: {}, g: { connectorX: () => 10 }, settings: { rowLayout: "single" }, compact: true,
    });
    const mark = findAll(row, (el) => el.type === "StatusMark")[0]!;
    assert.equal(mark.props.bucket, id === "parent" ? "waiting" : id === "child" ? "done" : "running");
  }
});

test("waiting uses a static muted hourglass and retains its accessible label", () => {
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
    assert.equal(icon.props.name, "Hourglass");
    assert.equal(icon.props.size, 14);
    assert.equal(icon.props.color, muted);
  }
});
