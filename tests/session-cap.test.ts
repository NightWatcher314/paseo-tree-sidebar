import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { DEFAULT_SIDEBAR_SETTINGS, SIDEBAR_LIMITS, sidebarSettingsSchema } from "../shared/sidebar-settings";
import {
  capSessionNodes,
  computeActivePath,
  isNodeUnreadForCap,
  isNodeUrgentForCap,
  nextSessionBatchLimit,
} from "../shared/sidebar-logic";
import { computeDescendantSummaries, type AgentStatusEntry } from "../shared/sidebar-perf";
import { flattenVisibleRowKeys } from "../shared/sidebar-selection";
import type { ProjectTree, TreeNode } from "../shared/tree";

function ws(key: string, agentKey: string | null = `ag:${key}`, children: TreeNode[] = []): TreeNode {
  return { kind: "workspace", key, agentKey, children };
}

function ag(key: string, children: TreeNode[] = []): TreeNode {
  return { kind: "agent", key, children };
}

describe("maxVisibleSessions setting & capSessionNodes", () => {
  it("defaults maxVisibleSessions to 5 and validates 0..20 bounds", () => {
    assert.equal(DEFAULT_SIDEBAR_SETTINGS.maxVisibleSessions, 5);
    assert.equal(SIDEBAR_LIMITS.maxVisibleSessions.min, 0);
    assert.equal(SIDEBAR_LIMITS.maxVisibleSessions.max, 20);
    assert.equal(sidebarSettingsSchema.parse({ maxVisibleSessions: 0 }).maxVisibleSessions, 0);
    assert.equal(sidebarSettingsSchema.parse({ maxVisibleSessions: 20 }).maxVisibleSessions, 20);
    // Out-of-range values fall back per field instead of rejecting the whole settings object.
    assert.equal(sidebarSettingsSchema.parse({ maxVisibleSessions: -1 }).maxVisibleSessions, 5);
    assert.equal(sidebarSettingsSchema.parse({ maxVisibleSessions: 21 }).maxVisibleSessions, 5);
  });

  it("treats waiting sessions and waiting descendants as urgent for cap folding", () => {
    const waitingLeaf = ag("ag:waiting-child");
    const parent = ws("ws:parent", "ag:parent", [waitingLeaf]);
    const selfWaiting = ws("ws:waiting", "ag:self-waiting");
    const idle = ws("ws:idle", "ag:idle");
    const blocks: ProjectTree[] = [{ projectKey: "p1", roots: [parent, selfWaiting, idle] }];
    const status = new Map<string, AgentStatusEntry>([
      ["ag:parent", { bucket: "done", activeTurn: false }],
      ["ag:waiting-child", { bucket: "waiting", activeTurn: false }],
      ["ag:self-waiting", { bucket: "waiting", activeTurn: false }],
      ["ag:idle", { bucket: "done", activeTurn: false }],
    ]);
    const summaries = computeDescendantSummaries(blocks, status);
    assert.equal(isNodeUrgentForCap(parent, status, summaries), true);
    assert.equal(isNodeUrgentForCap(selfWaiting, status, summaries), true);
    assert.equal(isNodeUrgentForCap(idle, status, summaries), false);
  });

  it("disables folding when threshold is 0", () => {
    const nodes = Array.from({ length: 12 }, (_, i) => ws(`w${i}`));
    const res = capSessionNodes(nodes, { threshold: 0 });
    assert.equal(res.visible.length, 12);
    assert.equal(res.hiddenCount, 0);
    assert.equal(res.canCollapse, false);
  });

  it("avoids folding a single overflow row (anti-orphan) and folds at 2+ hidden", () => {
    const six = Array.from({ length: 6 }, (_, i) => ws(`w${i}`));
    const res6 = capSessionNodes(six, { threshold: 5 });
    assert.equal(res6.visible.length, 6);
    assert.equal(res6.hiddenCount, 0);
    assert.equal(res6.canCollapse, false);

    const seven = Array.from({ length: 7 }, (_, i) => ws(`w${i}`));
    const res7 = capSessionNodes(seven, { threshold: 5 });
    assert.deepEqual(res7.visible.map((n) => n.key), ["w0", "w1", "w2", "w3", "w4"]);
    assert.equal(res7.hiddenCount, 2);
    assert.equal(res7.canCollapse, false);
  });

  it("keeps level-pinned rows quota-free and exempts active and urgent rows, while counting unread in hiddenStatus", () => {
    const nodes = [
      ws("pinned", "ag:pinned"),
      ws("n1", "ag:n1"),
      ws("n2", "ag:n2"),
      ws("n3", "ag:n3"),
      ws("unread1", "ag:unread1"),
      ws("waiting1", "ag:waiting1"),
      ws("active1", "ag:active1"),
      ws("unread2", "ag:unread2"),
      ws("plain1", "ag:plain1"),
      ws("parentUrgent", "ag:parentUrgent", [ag("childRunning")]),
    ];
    const blocks: ProjectTree[] = [{ projectKey: "p1", roots: nodes }];
    const agentStatus = new Map<string, AgentStatusEntry>([
      ["ag:unread1", { bucket: "attention", activeTurn: false }],
      ["ag:waiting1", { bucket: "needs_input", activeTurn: false, pendingPermission: true }],
      ["ag:unread2", { bucket: "attention", activeTurn: false }],
      ["childRunning", { bucket: "running", activeTurn: true }],
    ]);
    const summaries = computeDescendantSummaries(blocks, agentStatus);
    const activePath = computeActivePath(blocks, "active1", "ag:active1");

    const res = capSessionNodes(nodes, {
      threshold: 3,
      isLevelPinned: (k) => k === "pinned",
      isActive: (k) => k === activePath.activeNodeKey || activePath.ancestorNodes.has(k),
      isUrgent: (n) => isNodeUrgentForCap(n, agentStatus, summaries),
      isUnread: (n) => isNodeUnreadForCap(n, agentStatus, summaries),
    });

    // pinned (quota-free) + n1, n2, n3 (quota 3) + waiting1 (urgent) + active1 (active) + parentUrgent (descendant running)
    assert.deepEqual(res.visible.map((n) => n.key), [
      "pinned",
      "n1",
      "n2",
      "n3",
      "waiting1",
      "active1",
      "parentUrgent",
    ]);
    // Hidden: unread1, unread2, plain1
    assert.equal(res.hiddenCount, 3);
    assert.equal(res.hiddenStatus.unreadCount, 2);
    assert.equal(res.hiddenStatus.waitingCount, 0);
    assert.equal(res.hiddenStatus.failedCount, 0);
  });

  it("advances batch limits skipping already-visible exempt rows and supports collapsing back", () => {
    const nodes = [
      ws("p", "ag:p"),
      ws("n1"),
      ws("n2"),
      ws("n3"),
      ws("urgent"),
      ws("n4"),
      ws("n5"),
      ws("n6"),
      ws("n7"),
    ];
    const isPinned = (k: string) => k === "p";
    const isUrgent = (n: TreeNode) => n.key === "urgent";

    const first = capSessionNodes(nodes, { threshold: 2, limit: 2, isLevelPinned: isPinned, isUrgent });
    assert.deepEqual(first.visible.map((n) => n.key), ["p", "n1", "n2", "urgent"]);
    assert.equal(first.hiddenCount, 5);
    assert.equal(first.canCollapse, false);

    // Expanding by 2 should reveal n3 and n4 (skipping urgent which is already visible).
    const limit2 = nextSessionBatchLimit(
      nodes,
      new Set(first.visible.map((n) => n.key)),
      2,
      2,
      isPinned,
    );
    const second = capSessionNodes(nodes, { threshold: 2, limit: limit2, isLevelPinned: isPinned, isUrgent });
    assert.deepEqual(second.visible.map((n) => n.key), ["p", "n1", "n2", "n3", "urgent", "n4"]);
    assert.equal(second.hiddenCount, 3);
    assert.equal(second.canCollapse, true);

    // Expand all remaining batches.
    const limit3 = nextSessionBatchLimit(nodes, new Set(second.visible.map((n) => n.key)), limit2, 5, isPinned);
    const all = capSessionNodes(nodes, { threshold: 2, limit: limit3, isLevelPinned: isPinned, isUrgent });
    assert.equal(all.visible.length, nodes.length);
    assert.equal(all.hiddenCount, 0);
    assert.equal(all.canCollapse, true);

    // If list shrinks so base threshold no longer folds anything, canCollapse clears.
    const shrunk = capSessionNodes(nodes.slice(0, 3), { threshold: 2, limit: limit3, isLevelPinned: isPinned, isUrgent });
    assert.equal(shrunk.canCollapse, false);
  });

  it("reveals a lone unread session after expansion without leaving a hidden badge", () => {
    const nodes = ["a", "b", "c", "d", "unread"].map(key => ws(key));
    const result = capSessionNodes(nodes, { threshold: 2, limit: 4, isUnread: node => node.key === "unread" });
    assert.equal(result.visible, nodes);
    assert.equal(result.hiddenCount, 0);
    assert.equal(result.hiddenStatus.unreadCount, 0);
    assert.equal(result.canCollapse, true);
  });

  it("flattenVisibleRowKeys matches capped roots and capped children", () => {
    const parent = ws("parent", "ag:parent", [ag("c1"), ag("c2"), ag("c3"), ag("c4")]);
    const blocks: ProjectTree[] = [
      { projectKey: "p1", roots: [parent, ws("r2"), ws("r3"), ws("r4")] },
    ];
    const activePath = computeActivePath(blocks, null, null);
    const keys = flattenVisibleRowKeys(
      blocks,
      () => true,
      () => true,
      activePath,
      true,
      (_groupKey, nodes) => capSessionNodes(nodes, { threshold: 2 }).visible,
    );
    assert.deepEqual(keys, ["parent", "c1", "c2", "r2"]);
  });
});
