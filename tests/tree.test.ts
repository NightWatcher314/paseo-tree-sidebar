import { test } from "node:test";
import assert from "node:assert/strict";
import { buildWorkspaceTree } from "../shared/workspace-tree.ts";
import { hoistLevelPins, worktreeProjectAliases, type TreeInput, type TreeNode } from "../shared/tree.ts";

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

test("dispatch links keep their targets under their own projects, once and in workspace order", () => {
  const blocks = buildWorkspaceTree(input({
    workspaces: [["main", "p"], ["wt", "p"], ["next", "q"], ["fresh", "q", "worker"]],
    agents: [
      ["lead", "main"], ["a", "wt", "lead"], ["local", "main", "lead"], ["b", "wt", "lead"],
      ["worker", "next", "a"], ["child", "next", "worker"],
    ],
  }));
  assert.deepEqual(shape(blocks[0]!.roots), [
    { "w:main": ["a:lead", "a:local"] }, { "w:wt": ["a:a", "a:b"] },
  ]);
  assert.deepEqual(shape(blocks[1]!.roots), [{ "w:next": ["a:worker", "a:child"] }]);
  assert.deepEqual(shape(blocks[1]!.idle!), ["w:fresh"]);
  const targets = blocks.flatMap(b => b.roots.map(n => n.kind === "workspace" && n.linkedWorkspaces));
  assert.deepEqual(targets, [["wt"], ["next"], ["fresh"]]);
});

test("late parents, missing parents and self links each keep one row per chat", () => {
  const [block] = buildWorkspaceTree(input({
    workspaces: [["w", "p"]],
    agents: [["child", "w", "parent"], ["parent", "w", "parent"], ["orphan", "w", "gone"]],
  }));
  assert.deepEqual(shape(block!.roots), [{ "w:w": [{ "a:parent": ["a:child"] }, "a:orphan"] }]);
});

test("the first node encountered in a parent cycle becomes a root and keeps its prefix", () => {
  const [block] = buildWorkspaceTree(input({
    workspaces: [["w", "p"]],
    agents: [["prefix", "w", "b"], ["a", "w", "b"], ["b", "w", "a"], ["other", "w", "a"]],
  }));
  const root = block!.roots[0]!;
  assert.equal(root.kind === "workspace" && root.primaryAgentKey, "b");
  assert.deepEqual(shape([root]), [{ "w:w": ["a:b", "a:prefix", { "a:a": ["a:other"] }] }]);
});

test("idle workspaces keep their project even when the creator is missing", () => {
  const blocks = buildWorkspaceTree(input({
    workspaces: [["w", "p"], ["lonely", "p"], ["orphan", "p", "gone"], ["e", "q"]],
    agents: [["x", "w"]],
  }));
  assert.deepEqual(blocks.map(b => [b.projectKey, shape(b.roots), shape(b.idle!)]), [
    ["p", ["w:w"], ["w:lonely", "w:orphan"]], ["q", [], ["w:e"]],
  ]);
});

test("a partially loaded host keeps known conversations and ignores missing workspaces", () => {
  const [block] = buildWorkspaceTree(input({
    workspaces: [["live", "project"]],
    agents: [["main", "live"], ["away", "missing", "main"], ["extra", "live", "away"]],
  }));
  assert.deepEqual(shape(block!.roots), [{ "w:live": ["a:main", "a:extra"] }]);
  const root = block!.roots[0]!;
  assert.ok(root.kind === "workspace" && !root.linkedWorkspaces);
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

test("aliased worktree projects keep links between separate workspaces in the main project", () => {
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
  const before = buildWorkspaceTree(spec);
  assert.equal(before.length, 3);
  const after = buildWorkspaceTree({
    ...spec,
    workspaceProject: new Map([...spec.workspaceProject].map(([w, p]) => [w, alias.get(p) ?? p])),
  });
  assert.deepEqual(after.map((b) => b.projectKey), ["hrom"]);
  assert.deepEqual(shape(after[0].roots), [{ "w:ws-ctrl": ["a:lead"] }, "w:ws-cap", "w:ws-main"]);
});

test("hoistLevelPins puts level-pinned rows first among their siblings, at every depth", () => {
  const leaf = (key: string): TreeNode => ({ kind: "agent", key, children: [] });
  const parent: TreeNode = { kind: "agent", key: "p", children: [leaf("c1"), leaf("c2"), leaf("c3")] };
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
