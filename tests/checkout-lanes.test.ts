// The worktree color bar's runs (checkoutLanes) and the nested-branch summary under a parent (branchesBelow).
import { test } from "node:test";
import assert from "node:assert/strict";
import { branchesBelow, checkoutLanes, type TreeNode } from "../shared/tree.ts";

const agent = (key: string, children: TreeNode[] = []): TreeNode => ({ kind: "agent", key, children });

// "j" = joins: [above, below] as a two-letter string, "-" for no.
function joins(roots: TreeNode[], checkouts: Record<string, string>, collapsed: string[] = []) {
  const hidden = new Set(collapsed);
  const lanes = checkoutLanes(roots, key => !hidden.has(key), (key) => checkouts[key] ?? null);
  return Object.fromEntries([...lanes].map(([key, l]) => [key, `${l.joinAbove ? "^" : "-"}${l.joinBelow ? "v" : "-"}`]));
}

// orchestrator (main)
// ├─ auditor (feat)
// │  └─ client (feat)
// ├─ tester (main)
// └─ server (feat)
const team = (suffix: string) =>
  agent(`orch${suffix}`, [agent(`auditor${suffix}`, [agent(`client${suffix}`)]), agent(`tester${suffix}`), agent(`server${suffix}`)]);
const feat = (suffix: string) => ({ [`auditor${suffix}`]: "feat", [`client${suffix}`]: "feat", [`server${suffix}`]: "feat" });

test("a run follows the rows as drawn and breaks at a row in another checkout", () => {
  assert.deepEqual(joins([team("")], feat("")), {
    orch: "--",
    auditor: "-v",
    client: "^-",
    tester: "--",
    server: "--",
  });
});

test("two teams on the same branch: each run starts again after the main-checkout row between", () => {
  const lanes = joins([team("1"), team("2")], { ...feat("1"), ...feat("2") });
  assert.equal(lanes.server1, "--");
  assert.equal(lanes.auditor2, "-v");
  assert.equal(lanes.client2, "^-");
});

test("a sibling after a parent's last child continues that child, not the parent", () => {
  // auditor (feat) > client (main-default: no checkout), then server (feat): client sits between.
  const roots = [agent("orch", [agent("auditor", [agent("client")]), agent("server")])];
  assert.deepEqual(joins(roots, { auditor: "feat", server: "feat" }), { orch: "--", auditor: "--", client: "--", server: "--" });
});

test("a collapsed row hides its children, so the next row joins it directly", () => {
  const roots = [agent("orch", [agent("auditor", [agent("client")]), agent("server")])];
  const lanes = joins(roots, { auditor: "feat", client: "feat", server: "feat" }, ["auditor"]);
  assert.equal(lanes.client, undefined);
  assert.equal(lanes.auditor, "-v");
  assert.equal(lanes.server, "^-");
});

test("different checkouts side by side never join", () => {
  const roots = [agent("a"), agent("b"), agent("c")];
  assert.deepEqual(joins(roots, { a: "x", b: "y", c: "y" }), { a: "--", b: "-v", c: "^-" });
});

// ── branchesBelow: the summary under a parent row ──────────────────────

function summary(roots: TreeNode[], branches: Record<string, string>) {
  const result = branchesBelow(roots, (key) => branches[key] ?? null);
  return Object.fromEntries([...result].map(([key, list]) => [key, list.map((b) => `${b.key} ${b.count}`).join(" · ")]));
}

test("a parent on main with every nested session on one feature branch: one entry, grandchildren counted", () => {
  const roots = [agent("orch", [agent("auditor", [agent("client")]), agent("tester"), agent("server")])];
  const all = { orch: "main", auditor: "feat", client: "feat", tester: "feat", server: "feat" };
  // auditor and client share a checkout, so auditor says nothing.
  assert.deepEqual(summary(roots, all), { orch: "feat 4" });
});

test("nested branch counts include each chat once, skipping group headers and empty workspaces", () => {
  const parent: TreeNode = { kind: "workspace", key: "root", agentKey: "main", children: [
    { kind: "workspace", key: "group", agentKey: null, primaryAgentKey: "a", children: [agent("a"), agent("b")] },
    { kind: "workspace", key: "solo", agentKey: "c", children: [] },
    { kind: "workspace", key: "empty", agentKey: null, children: [] },
  ] };
  assert.deepEqual(summary([parent], { root: "main", group: "feat", a: "feat", b: "feat", solo: "fix", empty: "unused" }),
    { root: "feat 2 · fix 1" });
});

test("a search ancestor adds no extra branch to the workspace", () => {
  const path = { ...agent("via", [agent("match")]), contextOnly: true };
  const rows = [agent("ws", [path])];
  assert.deepEqual(summary(rows, { ws: "main", via: "unrelated", match: "feature" }),
    { ws: "feature 1", via: "feature 1" });
});

test("mixed branches: most used first, ties in drawn order", () => {
  const roots = [team("")];
  const all = { orch: "main", auditor: "feat", client: "feat", tester: "main", server: "fix" };
  assert.deepEqual(summary(roots, all), { orch: "feat 2 · main 1 · fix 1" });
});

test("a parent and all nested sessions in one checkout: no summary", () => {
  const roots = [agent("orch", [agent("a"), agent("b")])];
  assert.deepEqual(summary(roots, { orch: "feat", a: "feat", b: "feat" }), {});
});

test("sessions with no known branch are left out", () => {
  const roots = [agent("orch", [agent("a"), agent("b")])];
  assert.deepEqual(summary(roots, { orch: "main", b: "feat" }), { orch: "feat 1" });
  assert.deepEqual(summary(roots, { orch: "main" }), {});
});

test("a nested parent gets its own summary of its subtree", () => {
  const roots = [agent("orch", [agent("lead", [agent("x"), agent("y")])])];
  assert.deepEqual(summary(roots, { orch: "main", lead: "main", x: "feat", y: "fix" }), {
    orch: "main 1 · feat 1 · fix 1",
    lead: "feat 1 · fix 1",
  });
});

test("a closed branch skips its entire subtree and counts branch ties in traversal order", () => {
  const roots = [agent("root", [agent("hide", [agent("unseen")]), agent("last")])];
  const accessed: string[] = [];
  const lanes = checkoutLanes(roots, key => key !== "hide", key => {
    accessed.push(key);
    return "main";
  });
  assert.deepEqual(accessed, ["root", "hide", "last"]);
  assert.deepEqual(lanes.get("hide"), { joinAbove: true, joinBelow: true });
  assert.deepEqual(summary(roots, { hide: "z", unseen: "a", last: "q" }), {
    hide: "a 1", root: "z 1 · a 1 · q 1",
  });
});
