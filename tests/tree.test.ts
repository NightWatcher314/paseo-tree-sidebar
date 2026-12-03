import { test } from "node:test";
import { latestActivityDay } from "../shared/sidebar-logic.ts";
import { computeDescendantSummaries } from "../shared/sidebar-perf.ts";
import { DEFAULT_SIDEBAR_SETTINGS } from "../shared/sidebar-settings.ts";
import assert from "node:assert/strict";
import { buildTree, hoistLevelPins, worktreeProjectAliases, type TreeInput, type TreeNode } from "../shared/tree.ts";

function input(spec: {
  workspaces: Array<[key: string, project: string, parentAgent?: string]>;
  agents: Array<[key: string, workspace: string, parent?: string]>;
}): TreeInput {
  return {
    workspaces: spec.workspaces.map(([key]) => key),
    agents: spec.agents.map(([key]) => key),
    workspaceProject: new Map(spec.workspaces.map(([key, project]) => [key, project])),
    workspaceParentAgent: new Map(spec.workspaces.map(([key, , parent]) => [key, parent ?? null])),
    agentWorkspace: new Map(spec.agents.map(([key, workspace]) => [key, workspace])),
    agentParent: new Map(spec.agents.map(([key, , parent]) => [key, parent ?? null])),
  };
}

// Compact shape: "w:key" / "a:key" with children.
function shape(nodes: readonly TreeNode[]): unknown[] {
  return nodes.map((node) => {
    const label = `${node.kind === "workspace" ? "w" : "a"}:${node.key}`;
    return node.children.length ? { [label]: shape(node.children) } : label;
  });
}

test("current archon data: all four workers are direct children of the orchestrator", () => {
  const tree = buildTree(
    input({
      workspaces: [
        ["paseo-q", "archon"],
        ["gemini", "archon"],
        ["spawn", "archon"],
        ["study", "archon"],
      ],
      agents: [
        ["me", "paseo-q"],
        ["orch", "spawn"],
        ["claude1", "gemini", "orch"],
        ["codex1", "gemini", "orch"],
        ["claude2", "spawn", "orch"],
        ["codex2", "spawn", "orch"],
        ["s", "study"],
      ],
    }),
  );
  // The worktree is not a level: codex1/claude1 sit beside codex2/claude2.
  assert.deepEqual(shape(tree[0].roots), [
    "w:paseo-q",
    { "w:spawn": ["a:claude1", "a:codex1", "a:claude2", "a:codex2"] },
    "w:study",
  ]);
  const spawn = tree[0].roots[1];
  assert.equal(spawn.kind === "workspace" && spawn.agentKey, "orch");
  // The worktree's diff is drawn once: on its first agent only.
  const owns = Object.fromEntries(
    spawn.children.map((n) => [n.key, n.kind === "agent" && n.ownsWorkspace]),
  );
  assert.deepEqual(owns, { claude1: true, codex1: false, claude2: false, codex2: false });
});

test("siblings sharing a worktree are drawn together", () => {
  const tree = buildTree(
    input({
      workspaces: [
        ["main", "p"],
        ["wt", "p"],
      ],
      agents: [
        ["orch", "main"],
        ["x1", "wt", "orch"],
        ["m1", "main", "orch"],
        ["x2", "wt", "orch"],
        ["m2", "main", "orch"],
      ],
    }),
  );
  assert.deepEqual(shape(tree[0].roots), [{ "w:main": ["a:x1", "a:x2", "a:m1", "a:m2"] }]);
});

test("depth follows parentage only, at any depth and across workspaces", () => {
  const tree = buildTree(
    input({
      workspaces: [
        ["w0", "p"],
        ["w1", "p"],
        ["w2", "p"],
      ],
      agents: [
        ["a0", "w0"],
        ["a1", "w1", "a0"],
        ["a2", "w1", "a1"],
        ["a3", "w2", "a2"],
        ["a4", "w0", "a3"],
      ],
    }),
  );
  assert.deepEqual(shape(tree[0].roots), [
    { "w:w0": [{ "a:a1": [{ "a:a2": [{ "a:a3": ["a:a4"] }] }] }] },
  ]);
});

test("several root agents in a workspace are rows side by side; the first carries the workspace", () => {
  const tree = buildTree(
    input({
      workspaces: [["w", "p"]],
      agents: [
        ["x", "w"],
        ["y", "w", "gone"],
      ],
    }),
  );
  // "y" names a parent that is gone, so it is a root too.
  assert.deepEqual(shape(tree[0].roots), ["w:w", "a:y"]);
  const first = tree[0].roots[0];
  assert.equal(first.kind === "workspace" && first.agentKey, "x");
});

test("empty workspace created by an agent sits under that agent", () => {
  const tree = buildTree(
    input({
      workspaces: [
        ["w0", "p"],
        ["fresh", "p", "a0"],
        ["loose", "p"],
      ],
      agents: [["a0", "w0"]],
    }),
  );
  assert.deepEqual(shape(tree[0].roots), [{ "w:w0": ["w:fresh"] }]);
  assert.deepEqual(shape(tree[0].idle ?? []), ["w:loose"]);
});

test("parent cycles do not hide agents", () => {
  const tree = buildTree(
    input({
      workspaces: [["w", "p"]],
      agents: [
        ["a", "w", "b"],
        ["b", "w", "a"],
      ],
    }),
  );
  const text = JSON.stringify(shape(tree[0].roots));
  assert.ok(text.includes("a:a") || text.includes('"w:w"'), text);
  assert.ok(text.includes("b"), text);
});

test("a child started from another project's session stays under it; its project points there", () => {
  const tree = buildTree(
    input({
      workspaces: [
        ["archonWs", "archon"],
        ["pluginWs", "plugin"],
        ["fresh", "plugin", "handoff"],
      ],
      agents: [
        ["orch", "archonWs"],
        ["handoff", "pluginWs", "orch"],
        ["worker", "pluginWs", "handoff"],
      ],
    }),
  );
  const byProject = Object.fromEntries(tree.map((p) => [p.projectKey, p]));
  assert.deepEqual(shape(byProject.archon.roots), [{ "w:archonWs": [{ "a:handoff": ["a:worker", "w:fresh"] }] }]);
  assert.deepEqual(byProject.archon.pointers, []);
  // The plugin project draws none of them itself, only one pointer to the archon row.
  assert.deepEqual(byProject.plugin.roots, []);
  assert.deepEqual(byProject.plugin.pointers, [
    { key: "pointer:archonWs", rootProject: "archon", rootKey: "archonWs", rootAgent: "orch", agents: ["handoff", "worker"] },
  ]);
  // Only the session that crosses into another project names it.
  const handoff = (byProject.archon.roots[0] as TreeNode).children[0];
  assert.equal(handoff.kind === "agent" && handoff.foreignProject, "plugin");
  const worker = handoff.children[0];
  assert.equal(worker.kind === "agent" && worker.foreignProject, null);
});

test("a project with its own roots also points at its sessions elsewhere", () => {
  const tree = buildTree(
    input({
      workspaces: [
        ["k", "notes"],
        ["h1", "hrom"],
        ["h2", "hrom"],
      ],
      agents: [
        ["main", "k"],
        ["a", "h1", "main"],
        ["b", "h2", "main"],
        ["local", "h1"],
      ],
    }),
  );
  const hrom = tree.find((p) => p.projectKey === "hrom")!;
  assert.deepEqual(shape(hrom.roots), ["w:h1"]);
  assert.deepEqual(hrom.pointers?.map((p) => [p.rootKey, p.agents]), [["k", ["a", "b"]]]);
});

test("a workspace no agent claims goes to its project's idle group, not among the rows", () => {
  const tree = buildTree(
    input({
      workspaces: [
        ["w", "p"],
        ["lonely", "p"],
        ["orphan", "p", "gone"],
      ],
      agents: [["x", "w"]],
    }),
  );
  assert.deepEqual(shape(tree[0].roots), ["w:w"]);
  assert.deepEqual(shape(tree[0].idle ?? []), ["w:lonely", "w:orphan"]);
});

test("a project holding only empty workspaces still gets a block", () => {
  const tree = buildTree(input({ workspaces: [["e", "q"]], agents: [] }));
  assert.deepEqual(tree.map((p) => [p.projectKey, p.roots.length, shape(p.idle ?? [])]), [["q", 0, ["w:e"]]]);
});

test("worktree projects map to the project of their main checkout on the same host", () => {
  const main = "/home/u/Projects/acme-web";
  const mainOf = new Map([
    ["h1\u0000/home/u/.worktree/acme-web/e-ctrl", main],
    ["h1\u0000/home/u/.worktree/acme-web/e-ctrl-cap/", main],
    ["h1\u0000" + main, main],
    ["h2\u0000/w/orphan", "/w/main-without-project"],
    ["h2\u0000/w/elsewhere", main],
  ]);
  const aliases = worktreeProjectAliases(
    [
      { key: "hrom", hostId: "h1", rootPath: main + "/" },
      { key: "ctrl", hostId: "h1", rootPath: "/home/u/.worktree/acme-web/e-ctrl" },
      { key: "cap", hostId: "h1", rootPath: "/home/u/.worktree/acme-web/e-ctrl-cap/" },
      { key: "notes", hostId: "h1", rootPath: "/home/u/Projects/notes" },
      { key: "orphan", hostId: "h2", rootPath: "/w/orphan" },
      { key: "elsewhere", hostId: "h2", rootPath: "/w/elsewhere" },
    ],
    (hostId, rootPath) => mainOf.get(`${hostId}\u0000${rootPath}`) ?? null,
  );
  // Main checkout, non-Git folders, a main checkout with no project, and another host's main stay apart.
  assert.deepEqual([...aliases].sort(), [["cap", "hrom"], ["ctrl", "hrom"]]);
});

test("aliased worktree projects nest children under their parent inside the main project", () => {
  const alias = new Map([["ctrl", "hrom"], ["cap", "hrom"]]);
  const spec = input({
    workspaces: [
      ["ws-ctrl", "ctrl"],
      ["ws-cap", "cap"],
      ["ws-main", "hrom"],
    ],
    agents: [
      ["lead", "ws-ctrl"],
      ["capper", "ws-cap", "lead"],
      ["reader", "ws-main"],
    ],
  });
  const before = buildTree(spec);
  assert.equal(before.length, 3);
  const after = buildTree({
    ...spec,
    workspaceProject: new Map([...spec.workspaceProject].map(([w, p]) => [w, alias.get(p) ?? p])),
  });
  assert.deepEqual(after.map((b) => b.projectKey), ["hrom"]);
  assert.deepEqual(shape(after[0].roots), [{ "w:ws-ctrl": ["a:capper"] }, "w:ws-main"]);
});

test("hoistLevelPins puts level-pinned rows first among their siblings, at every depth", () => {
  const leaf = (key: string): TreeNode => ({ kind: "agent", key, ownsWorkspace: false, children: [] });
  const parent: TreeNode = { kind: "agent", key: "p", ownsWorkspace: true, children: [leaf("c1"), leaf("c2"), leaf("c3")] };
  const roots: TreeNode[] = [leaf("r1"), parent, leaf("r3")];
  const keys = (nodes: readonly TreeNode[]) => nodes.map((n) => n.key);
  assert.equal(hoistLevelPins(roots, new Map(), false), roots, "no pins: the same array");
  // Pin order decides among pinned rows: r3 was pinned before p.
  const out = hoistLevelPins(roots, new Map([["p", 1], ["r3", 0], ["c3", 2]]), false);
  assert.deepEqual(keys(out), ["r3", "p", "r1"]);
  assert.deepEqual(keys(out[1].children), ["c3", "c1", "c2"]);
  // Manual sorting keeps the pinned rows' own order (here: p before r3).
  assert.deepEqual(keys(hoistLevelPins(roots, new Map([["p", 1], ["r3", 0]]), true)), ["p", "r3", "r1"]);
  assert.equal(hoistLevelPins(roots, new Map([["r1", 0]]), false), roots, "already first: unchanged");
});

test("grouped: single-agent and multi-agent workspaces have separate rows", () => {
  const tree = buildTree({
    ...input({
      workspaces: [["single", "p"], ["multi", "p"]],
      agents: [["a", "single"], ["b", "multi"], ["c", "multi"]],
    }),
    groupByWorkspace: true,
  });
  assert.deepEqual(shape(tree[0].roots), [{ "w:single": ["a:a"] }, { "w:multi": ["a:b", "a:c"] }]);
  const [single, multi] = tree[0].roots;
  assert.ok(single.kind === "workspace" && multi.kind === "workspace");
  assert.equal(single.agentKey, null);
  assert.deepEqual(multi.groupAgents, ["b", "c"]);
  assert.ok(single.children[0].kind === "agent" && !single.children[0].ownsWorkspace);
});

test("grouped: empty workspaces are visible and a spawned empty workspace stays below its creator", () => {
  const tree = buildTree({
    ...input({
      workspaces: [["main", "p"], ["empty", "p"], ["spawned", "p", "a"]],
      agents: [["a", "main"]],
    }),
    groupByWorkspace: true,
  });
  assert.deepEqual(shape(tree[0].roots), [{ "w:main": [{ "a:a": ["w:spawned"] }] }, "w:empty"]);
  assert.deepEqual(tree[0].idle, []);
});

test("grouped: cross-workspace agents stay in the parent tree with pointers in their own workspaces", () => {
  const tree = buildTree({
    ...input({
      workspaces: [["main", "p"], ["target", "p"], ["remote", "q"]],
      agents: [["a", "main"], ["b", "target", "a"], ["c", "remote", "b"]],
    }),
    groupByWorkspace: true,
  });
  assert.deepEqual(shape(tree[0].roots), [{ "w:main": [{ "a:a": [{ "a:b": ["a:c"] }] }] }, "w:target"]);
  assert.deepEqual(shape(tree[1].roots), ["w:remote"]);
  const target = tree[0].roots[1];
  const remote = tree[1].roots[0];
  assert.ok(target.kind === "workspace" && remote.kind === "workspace");
  assert.deepEqual(target.pointers, [{ key: "pointer:main", rootProject: "p", rootKey: "main", rootAgent: null, agents: ["b"] }]);
  assert.deepEqual(remote.pointers?.[0].agents, ["c"]);
  assert.equal(latestActivityDay(target, new Map([["b", 11]])), 11);
  assert.equal(latestActivityDay(tree[0].roots[0], new Map([["a", 9], ["b", 11], ["c", 12]])), 12);
  const status = new Map([
    ["a", { bucket: "done" as const, activeTurn: false, work: { total: 2, running: 1, failed: 0 } }],
    ["b", { bucket: "running" as const, activeTurn: true, work: { total: 3, running: 1, failed: 1 } }],
  ]);
  const summaries = computeDescendantSummaries(tree, status);
  assert.equal(summaries.get("main")?.totalCount, 3);
  assert.equal(summaries.get("target")?.totalCount, 1);
  assert.equal(summaries.get("target")?.runningCount, 1);
  assert.deepEqual(summaries.get("main")?.workspaceWork, { total: 5, running: 2, failed: 1 });
  assert.deepEqual(summaries.get("target")?.workspaceWork, { total: 3, running: 1, failed: 1 });
  assert.equal(summaries.get("a")?.workspaceWork, undefined);
});

test("grouping off: the original carrier, sibling, idle and project pointer remain identical", () => {
  assert.equal(DEFAULT_SIDEBAR_SETTINGS.groupByWorkspace, false);
  const fixture = input({
    workspaces: [["w", "p"], ["idle", "p"], ["elsewhere", "q"]],
    agents: [["first", "w"], ["peer", "w"], ["child", "elsewhere", "first"]],
  });
  const off = buildTree({ ...fixture, groupByWorkspace: false });
  assert.deepEqual(off, buildTree(fixture));
  assert.deepEqual(off, [
    { projectKey: "p",
      roots: [
        { kind: "workspace", key: "w", agentKey: "first", children: [
          { kind: "agent", key: "child", ownsWorkspace: true, foreignProject: "q", children: [] },
        ] },
        { kind: "agent", key: "peer", ownsWorkspace: false, foreignProject: null, children: [] },
      ],
      idle: [{ kind: "workspace", key: "idle", agentKey: null, children: [] }],
      pointers: [],
    },
    { projectKey: "q", roots: [], idle: [], pointers: [
      { key: "pointer:w", rootProject: "p", rootKey: "w", rootAgent: "first", agents: ["child"] },
    ] },
  ]);
});
