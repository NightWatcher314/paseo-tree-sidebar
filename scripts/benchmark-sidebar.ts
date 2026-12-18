// Run from the repository root with node --import tsx scripts/benchmark-sidebar.ts.
import assert from "node:assert/strict";
import { performance } from "node:perf_hooks";
import { createKeyedStore } from "../client/keyed-store.ts";
import { capSessionNodes, computeActivePath, isNodeUrgentForCap, nextSessionBatchLimit, sortTreeNodesByMode, type NodeMeta } from "../shared/sidebar-logic.ts";
import { type AgentStatusEntry, computeDescendantSummaries } from "../shared/sidebar-perf.ts";
import { flattenVisibleRowKeys } from "../shared/sidebar-selection.ts";
import { buildWorkspaceTree } from "../shared/workspace-tree.ts";
import type { TreeInput, TreeNode } from "../shared/tree.ts";

const batch = 5;
const windowSize = 48; // 24 rows plus a 12-row buffer on each side.

function fixture(projects: number, busy: "two" | "branch" | "all") {
  const workspaces: string[] = [];
  const agents: string[] = [];
  const workspaceProject = new Map<string, string>();
  const agentWorkspace = new Map<string, string>();
  const agentParent = new Map<string, string>();
  const status = new Map<string, AgentStatusEntry>();
  for (let p = 0; p < projects; p++) {
    for (const [i, count] of [85, 54, 52, 52, 52].entries()) {
      const workspace = `ws-${p}-${i}`;
      const root = `root-${p}-${i}`;
      workspaces.push(workspace);
      workspaceProject.set(workspace, `project-${p}`);
      agentWorkspace.set(root, workspace);
      agents.push(root);
      status.set(root, { bucket: "done", activeTurn: false });
      for (let child = 0; child < count; child++) {
        const key = `${root}-child-${child}`;
        agents.push(key);
        agentWorkspace.set(key, workspace);
        agentParent.set(key, root);
        const running = busy === "all" || (i === 0 && (busy === "branch" || child >= count - 2));
        status.set(key, { bucket: running ? "running" : "done", activeTurn: running });
      }
    }
  }
  const input: TreeInput = { workspaces, agents, workspaceProject, workspaceParentAgent: new Map(), agentWorkspace, agentParent };
  assert.equal(agents.length, projects * 300);
  return { input, status };
}

// Mount and release one real keyed subscription per session. No React or native layout.
function subscribeRows(keys: readonly string[]) {
  const store = createKeyedStore<boolean>();
  const release = keys.map((key) => store.subscribe(key, () => {}));
  for (const unsubscribe of release) unsubscribe();
}

function sample(run: () => void) {
  for (let i = 0; i < 500; i++) run();
  const times = [];
  for (let i = 0; i < 200; i++) {
    const start = performance.now();
    run();
    times.push((performance.now() - start) * 1000);
  }
  times.sort((a, b) => a - b);
  return [times[99], times[189]].map((t) => t.toFixed(1)).join("/");
}

function benchmark(name: string, projects: number, busy: "two" | "branch" | "all", batches: number, expected: number, focus = false) {
  const { input, status } = fixture(projects, busy);
  const tree = buildWorkspaceTree(input);
  const first = tree[0].roots[0];
  assert.equal(first.children.length, 86);
  const blocks = focus ? [{ projectKey: tree[0].projectKey, roots: [first] }] : tree;
  const path = computeActivePath(blocks, null, null);
  const open = () => true;
  let limit = batch;
  const initialSummary = computeDescendantSummaries(tree, status);
  for (let i = 0; i < batches; i++) {
    const { visible } = capSessionNodes(first.children, {
      threshold: batch, limit, isUrgent: (node) => isNodeUrgentForCap(node, status, initialSummary),
    });
    limit = nextSessionBatchLimit(first.children, new Set(visible.map((node) => node.key)), limit, batch);
  }

  // Status changes can invalidate summaries while the tree topology stays stable.
  function projectRows() {
    const summary = computeDescendantSummaries(tree, status);
    return flattenVisibleRowKeys(blocks, open, open, path, true, (key: string, nodes: readonly TreeNode[]) =>
      capSessionNodes(nodes, {
        threshold: batch,
        limit: key === `node:${first.key}` ? limit : batch,
        isUrgent: (node) => isNodeUrgentForCap(node, status, summary),
      }).visible,
    );
  }
  const keys = projectRows();
  assert.equal(keys.length, expected, name);
  const visible = new Set(keys);
  assert.equal(visible.size, expected, name);
  for (const [key, entry] of status) {
    if (entry.activeTurn) assert.ok(visible.has(key), `hidden running session: ${key}`);
  }

  const start = Math.max(0, Math.floor((keys.length - windowSize) / 2));
  const window = keys.slice(start, start + windowSize);
  const project = sample(projectRows);
  const fullMount = sample(() => subscribeRows(keys));
  const windowMount = sample(() => subscribeRows(window));
  console.log([name, keys.length, window.length, project, fullMount, windowMount].join("\t"));
}

console.log(process.version, process.platform, process.arch, "microseconds p50/p95");
console.log("case\trows\twindow\tderive keys\tall listeners\twindow listeners");
benchmark("default", 1, "two", 0, 32);
benchmark("focus", 1, "two", 0, 8, true);
benchmark("+2 batches", 1, "two", 2, 42);
benchmark("85 open", 1, "two", 16, 111);
benchmark("85 running", 1, "branch", 0, 111);
benchmark("295 running", 1, "all", 0, 305);
benchmark("2950 running", 10, "all", 0, 3050);

// Shape-sensitive work that the visibility benchmark does not include.
function benchmarkOrdering(name: string, input: TreeInput) {
  const roots = buildWorkspaceTree(input).flatMap((b) => b.roots);
  const meta = new Map<string, NodeMeta>(input.agents.map((key) => [key, {
    createdMs: 1, lastPromptMs: 1, lastActivityMs: 1,
  }]));
  const sort = () => sortTreeNodesByMode(roots, "last_activity", meta);
  const ordered = sort();
  assert.deepEqual(ordered.map((n) => n.key), roots.map((n) => n.key));
  const reused = ordered.filter((n, i) => n === roots[i]).length;
  console.log([name, input.agents.length, sample(() => buildWorkspaceTree(input)), sample(sort), reused + "/" + roots.length].join("\t"));
}

console.log("shape\tagents\tbuild tree\tsort by activity\treused roots");
const deep = fixture(1, "two").input;
const chain = {
  ...deep, workspaces: ["w"], workspaceProject: new Map([["w", "p"]]),
  agentWorkspace: new Map(deep.agents.map((key) => [key, "w"])),
  agentParent: new Map(deep.agents.slice(1).map((key, i) => [key, deep.agents[i]!])),
};
benchmarkOrdering("chain", chain);
benchmarkOrdering("wide", fixture(10, "two").input);
