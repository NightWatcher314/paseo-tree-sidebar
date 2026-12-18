import assert from "node:assert/strict";
import { test } from "node:test";
import {
  countFilterWorkspaces, EMPTY_SIDEBAR_FILTER, filterProjectBlocks, FILTER_STATUS_BUCKETS,
  type SearchRowMeta, type SidebarFilter,
} from "../shared/sidebar-logic.ts";
import { computeDescendantSummaries, type AgentStatusEntry, type SidebarBucket } from "../shared/session-status.ts";
import type { ProjectTree, TreeNode } from "../shared/tree.ts";

const chat = (key: string, ...children: TreeNode[]): TreeNode => ({ key, kind: "agent", children });
const workspace = (key: string, agentKey: string | null): TreeNode => ({ key, kind: "workspace", agentKey, children: [] });
const grouped: TreeNode = {
  kind: "workspace", key: "group", agentKey: null, primaryAgentKey: "main",
  children: [chat("main", chat("nested")), chat("peer"), chat("review"), chat("old")],
};
const blocks: ProjectTree[] = [
  { projectKey: "one", roots: [grouped, workspace("compact", "single")], idle: [workspace("loading", null)] },
  { projectKey: "two", roots: [workspace("hidden", "remote")] },
];
const options = {
  projectMeta: new Map([
    ["one", { hostId: "a", name: "Alpha", rootPath: "/work/docs" }],
    ["two", { hostId: "b", name: "Beta", rootPath: "/work/code" }],
  ]),
  rowMeta: new Map<string, SearchRowMeta>([
    ["group", { title: "Workspace", branch: "release", provider: null }],
    ["main", { title: "Review", branch: null, provider: "claude" }],
    ["nested", { title: "Trim styles", branch: null, provider: "codex" }],
    ["peer", { title: "Icons", branch: null, provider: "codex" }],
    ["review", { title: "Review", branch: null, provider: "pi" }],
    ["old", { title: "Old", branch: null, provider: "pi" }],
    ["compact", { title: "Inbox", chatTitle: "Original", branch: null, provider: "codex" }],
  ]),
  agentStatus: new Map<string, AgentStatusEntry>([
    ["main", { bucket: "running", activeTurn: true, pendingPermission: true }],
    ["nested", { bucket: "running", activeTurn: true }],
    ["peer", { bucket: "running", activeTurn: true }],
    ["review", { bucket: "failed", activeTurn: false, pendingPermission: true }],
    ["old", { bucket: "attention", activeTurn: false }],
    ["single", { bucket: "done", activeTurn: false }],
    ["remote", { bucket: "failed", activeTurn: false }],
  ]),
  workspaceStatus: new Map<string, SidebarBucket>([["group", "waiting"], ["compact", "failed"], ["loading", "waiting"]]),
};
const empty = { needs_input: 0, failed: 0, running: 0, waiting: 0, attention: 0 };

test("facets replace the selected statuses, count distinct roots, and agree with the results for every option", () => {
  for (const partial of [
    {}, { hostId: "a" }, { hostId: "b" }, { providers: ["coDEX", "Pi"] }, { query: "release" },
    { query: " docs  WORKSPACE   Styles ", providers: ["CoDeX"] }, { query: "Review", providers: ["codex"] },
  ]) {
    const filter: SidebarFilter = { ...EMPTY_SIDEBAR_FILTER, statuses: ["needs_input", "waiting"], ...partial };
    const counts = countFilterWorkspaces(blocks, filter, options);
    const summaries = computeDescendantSummaries(blocks, options.agentStatus);
    assert.deepEqual(countFilterWorkspaces(blocks, filter, options, summaries), counts);
    for (const bucket of FILTER_STATUS_BUCKETS) {
      const results = filterProjectBlocks(blocks, { ...filter, statuses: [bucket] }, options);
      assert.equal(counts[bucket], results.workspaceCount, JSON.stringify({ filter, bucket }));
    }
  }
  const count = (filter: Partial<SidebarFilter>) => countFilterWorkspaces(blocks, { ...EMPTY_SIDEBAR_FILTER, ...filter }, options);
  assert.deepEqual(count({}), { needs_input: 1, failed: 2, running: 1, waiting: 1, attention: 1 });
  assert.deepEqual(count({ query: "release review", providers: ["codex"] }), empty, "no borrowing a sibling title");
  assert.deepEqual(count({ query: "release styles", providers: ["Codex"] }), { ...empty, running: 1 });
  assert.deepEqual(count({ query: "review", providers: ["pi", "claude"] }), { ...empty, failed: 1, needs_input: 1 });
  assert.deepEqual(countFilterWorkspaces([...blocks, blocks[0]], EMPTY_SIDEBAR_FILTER, options), count({}), "mirrored pins");
});

test("a dock with no text or provider constraint reads root summaries instead of visiting each chat", () => {
  const summaries = computeDescendantSummaries(blocks, options.agentStatus);
  const seen: string[] = [];
  const agentStatus = new Map(options.agentStatus);
  const get = agentStatus.get.bind(agentStatus);
  agentStatus.get = (key) => { seen.push(key); return get(key); };
  const filter = { ...EMPTY_SIDEBAR_FILTER, hostId: "a" };
  const actual = countFilterWorkspaces(blocks, filter, { ...options, agentStatus }, summaries);
  assert.deepEqual(actual, countFilterWorkspaces(blocks, filter, options));
  assert.deepEqual(seen, ["single"]);
});

test("context rows only qualify descendants, and focus can start with a conversation", () => {
  const results = filterProjectBlocks(blocks, { ...EMPTY_SIDEBAR_FILTER, query: "styles" }, options);
  assert.equal(results.blocks[0].roots[0].children[0].contextOnly, true);
  assert.deepEqual(countFilterWorkspaces(results.blocks, EMPTY_SIDEBAR_FILTER, options), { ...empty, running: 1 });
  const focused = [{ projectKey: "one", roots: [chat("main", chat("nested"), chat("peer"))] }];
  assert.deepEqual(countFilterWorkspaces(focused, EMPTY_SIDEBAR_FILTER, options), { ...empty, needs_input: 1, running: 1 });
});

test("only a missing chat status allows native fallback, and the index is read once per in-scope chat", () => {
  const reads: string[] = [];
  const agentStatus = new Map(options.agentStatus);
  agentStatus.delete("single");
  const get = agentStatus.get.bind(agentStatus);
  agentStatus.get = (key) => { reads.push(key); return get(key); };
  const result = countFilterWorkspaces(blocks, { ...EMPTY_SIDEBAR_FILTER, hostId: "a", query: "original" }, { ...options, agentStatus });
  assert.deepEqual(result, { ...empty, failed: 1 });
  assert.deepEqual(reads.sort(), ["main", "nested", "old", "peer", "review", "single"]);
});
