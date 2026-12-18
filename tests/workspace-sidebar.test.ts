import assert from "node:assert/strict";
import { test } from "node:test";
import { buildWorkspaceTree, levelPinRanks, placeConversationPins, topOnlyPins, withWorkspacePanels } from "../shared/workspace-tree.ts";
import { hoistLevelPins, type TreeInput, type TreeNode } from "../shared/tree.ts";
import { applySidebarAction, EMPTY_COLLAPSE_STATE, resolveWorkspacePins, setScopedPins } from "../shared/sidebar-state.ts";
import { workspacePinKey } from "../shared/pin-groups.ts";
import { buildPinLayout, pinnedWorkspaceKeys } from "../shared/pin-layout.ts";
import { archiveLineage, computeDescendantSummaries, type AgentStatusEntry } from "../shared/session-status.ts";
import { partitionClosedSessions, workspaceRows } from "../shared/closed-sessions.ts";
import { computeActivePath, visibleChildrenForNode, sortTreeNodesByMode } from "../shared/sidebar-logic.ts";
import { loadClient } from "./helpers/client-sandbox.ts";
import { createProjectOrderCache, reuseProjectList } from "../shared/sidebar-perf.ts";

function tree(rows: [string, string, string?][], owners: Record<string, string> = {}) {
  const input: TreeInput = {
    workspaces: ["w", "solo", "other", "empty"],
    agents: rows.map(([key]) => key),
    agentWorkspace: new Map(rows.map(([key, ws]) => [key, ws])),
    agentParent: new Map(rows.map(([key, , parent]) => [key, parent ?? null])),
    workspaceProject: new Map([["w", "p"], ["solo", "p"], ["other", "q"], ["empty", "q"]]),
    workspaceParentAgent: new Map(Object.entries(owners)),
  };
  const base = buildWorkspaceTree(input);
  const view = (...keys: string[]) => placeConversationPins(base, levelPinRanks(keys, input.agentWorkspace), input.agentWorkspace);
  return { input, base, view };
}
const keys = (nodes: readonly TreeNode[]) => nodes.map((n) => n.key);
const chatKeys = (nodes: readonly TreeNode[]): string[] => nodes.flatMap((n) =>
  [n.kind === "agent" ? n.key : n.agentKey, ...chatKeys(n.children)].filter((k): k is string => !!k));

test("one workspace entry groups independent chats, leaves single chats compact and keeps empty workspaces", () => {
  const { base } = tree([["a", "w"], ["b", "w"], ["sub", "w", "a"], ["c", "solo"]]);
  assert.deepEqual(keys(base[0]!.roots), ["w", "solo"]);
  const [main, solo] = base[0]!.roots;
  assert.ok(main?.kind === "workspace" && main.agentKey === null && main.primaryAgentKey === "a");
  assert.deepEqual(keys(main.children), ["a", "b"]);
  assert.deepEqual(keys(main.children[0]!.children), ["sub"]);
  assert.ok(solo?.kind === "workspace" && solo.agentKey === "c" && !solo.children.length);
  assert.deepEqual(keys(base[1]!.idle!), ["other", "empty"]);
  assert.equal(computeActivePath(base, "w", "b").activeNodeKey, "b");
  assert.equal(computeActivePath(base, "w", null).activeNodeKey, "w");
});

test("one expansion reveals direct workers; dispatched workspaces are shortcuts and never take their parent's pins", () => {
  const { base, view } = tree([
    ["a", "w"], ["b", "w", "a"], ["c", "w", "b"], ["x", "other", "a"], ["y", "other", "a"],
  ], { other: "a", empty: "b" });
  const root = base[0]!.roots[0]!;
  assert.ok(root.kind === "workspace");
  assert.deepEqual(keys(root.children), ["a", "b"]);
  assert.deepEqual(keys(root.children[1]!.children), ["c"]);
  assert.deepEqual([...root.linkedWorkspaces!].sort(), ["empty", "other"]);
  assert.deepEqual(chatKeys(base[1]!.roots), ["x", "y"]);
  assert.deepEqual(chatKeys(view("y")[0]!.roots), ["a", "b", "c"]);
  assert.deepEqual(keys(view("y")[1]!.roots[0]!.children), ["y", "x"]);
});

test("pinning nested chats moves their branches once and restores each parent when unpinned", () => {
  const { base, view } = tree([["a", "w"], ["b", "w", "a"], ["c", "w", "b"], ["d", "w", "c"]]);
  const root = view("c")[0]!.roots[0]!;
  assert.deepEqual(keys(root.children), ["c", "a", "b"]);
  const pin = root.children[0]!;
  assert.ok(pin.kind === "agent" && pin.sourceParent === "b");
  assert.deepEqual(keys(pin.children), ["d"]);
  assert.deepEqual(chatKeys([root]).sort(), ["a", "b", "c", "d"]);
  assert.deepEqual(keys(view("b", "c")[0]!.roots[0]!.children), ["c", "b", "a"]);
  assert.deepEqual(keys(view("b")[0]!.roots[0]!.children[0]!.children), ["c"]);
  assert.equal(view(), base);
  assert.deepEqual(keys(base[0]!.roots[0]!.children[1]!.children), ["c"]);
  const statuses = new Map<string, AgentStatusEntry>([["c", { bucket: "running", activeTurn: true }]]);
  const summary = computeDescendantSummaries(view("c"), statuses);
  assert.equal(summary.get("w")?.totalCount, 4);
  assert.equal(summary.get("w")?.runningCount, 1);
  assert.equal(summary.get("b")?.totalCount, 0);
});

test("a closed local pin stays above history and a single chat pin does not promote its workspace", () => {
  const { view } = tree([["a", "w"], ["b", "w", "a"], ["c", "w", "a"], ["solo-chat", "solo"]]);
  const blocks = view("b", "solo-chat");
  assert.deepEqual(keys(blocks[0]!.roots[1]!.children), ["solo-chat"]);
  const status = { bucket: "done", closed: true, activeTurn: false } as const;
  const partitions = partitionClosedSessions(blocks, {
    agentStatus: new Map([["b", status], ["c", status]]),
    isLevelPinned: (k) => k === "b", isTopPinned: () => false,
  });
  assert.deepEqual(keys(partitions.get("w")!.regular), ["b", "a"]);
  assert.deepEqual(keys(partitions.get("w")!.closed), ["c"]);
});

test("legacy top pins migrate in place, coalescing by host and keeping unknown refs and groups", () => {
  const ha = JSON.stringify(["h", "a"]), hb = JSON.stringify(["h", "b"]), remote = JSON.stringify(["bot", "a"]);
  const wh = JSON.stringify(["h", "same"]), wb = JSON.stringify(["bot", "same"]);
  const state = { ...EMPTY_COLLAPSE_STATE, topPins: [ha, "offline", remote, hb], levelPins: ["oldPriority"],
    pinGroups: [{ id: "g", name: "Group", collapsed: true, keys: [ha, hb, "offline"] }] };
  const owners = new Map([[ha, wh], [hb, wh], [remote, wb]]);
  const next = resolveWorkspacePins(state, owners);
  assert.deepEqual(next.topPins, ["offline", workspacePinKey(wb), workspacePinKey(wh)]);
  assert.deepEqual(next.pinGroups?.[0]?.keys, [workspacePinKey(wh), "offline"]);
  assert.deepEqual(next.levelPins, state.levelPins);
  assert.equal(resolveWorkspacePins(next, owners), next);
  assert.deepEqual([...pinnedWorkspaceKeys(next.topPins, [{ key: wh }], owners)], [wh, wb]);
  const removed = setScopedPins(next, [workspacePinKey(wh)], false);
  assert.deepEqual(removed.pinGroups?.[0]?.keys, ["offline"]);
  assert.deepEqual(removed.topPins, ["offline", workspacePinKey(wb)]);
  assert.equal(resolveWorkspacePins(removed, owners), removed, "stale migration cannot repin a removed member");
});

test("mixed batch pins and workspace unpin never discard conversation pins", () => {
  const combined = applySidebarAction(EMPTY_COLLAPSE_STATE, {
    type: "set-pins", keys: ["b", workspacePinKey("w"), "other-chat"], pinned: true,
  });
  const unpinned = setScopedPins(combined, [workspacePinKey("w")], false);
  assert.deepEqual(combined.topPins, ["ws:w"]);
  assert.deepEqual(unpinned.topPins, []);
  assert.deepEqual(unpinned.levelPins, ["b", "other-chat"]);
  assert.deepEqual(setScopedPins(combined, ["b"], false).topPins, ["ws:w"]);
  const { view } = tree([["a", "w"], ["b", "w", "a"]]);
  const row = view("b")[0]!.roots[0]!;
  const result = buildPinLayout([], new Set(["w"]), new Map([["w", row]]));
  assert.equal(result.loose[0]!.node, row);
  assert.deepEqual(keys(result.loose[0]!.node.children), ["b", "a"]);
});

test("archive risks follow true agent ancestry, including promoted and cross-workspace children", () => {
  const { input } = tree([["a", "w"], ["b", "w", "a"], ["x", "other", "b"]]);
  const summary = archiveLineage(input.agentParent, new Map([["x", { bucket: "running", activeTurn: true }]]));
  assert.deepEqual(summary.get("a"), { totalCount: 2, hasActiveDescendants: true });
  assert.deepEqual(summary.get("b"), { totalCount: 1, hasActiveDescendants: true });
  assert.equal(archiveLineage(new Map([["x", "y"], ["y", "x"]]), new Map()).get("x")?.hasActiveDescendants, true);
});

test("native focus overrides a stale chat on file, terminal, diff and other non-agent tabs", () => {
  const { readSidebarFocus, focusedChatKey } = loadClient("client/workspace-layout.ts");
  for (const panelId of ["paseo/file", "paseo/terminal", "paseo/diff", "paseo/browser"]) {
    const focus = readSidebarFocus({ focusedTabId: "tab", tabs: [{ id: "tab", panelId, params: {} }] }, "h");
    assert.equal(focusedChatKey(focus, "stale"), null);
  }
  const chat = readSidebarFocus({ focusedTabId: "tab", tabs: [{ id: "tab", panelId: "paseo/agent", params: { agentId: "a" } }] }, "h");
  assert.equal(focusedChatKey(chat, null), JSON.stringify(["h", "a"]));
  assert.equal(focusedChatKey(null, "unavailable-layout"), "unavailable-layout");
});

test("closing a workspace hides its focused chat while preserving nested branch preferences", () => {
  const { base } = tree([["a", "w"], ["b", "w", "a"], ["c", "w", "b"]]);
  const active = computeActivePath(base, "w", "c");
  const root = base[0]!.roots[0]!;
  const parent = root.children[1]!;
  assert.deepEqual(visibleChildrenForNode(root, false, active, true), []);
  assert.deepEqual(keys(visibleChildrenForNode(parent, false, active, true)), ["c"]);
  assert.deepEqual(keys(visibleChildrenForNode(root, true, active, true)), ["a", "b"]);
});

test("automatic order keeps local pins newest first, then the main chat, without changing project priorities", () => {
  const { view, input } = tree([["a", "w"], ["b", "w", "a"], ["c", "w", "a"], ["d", "w", "a"], ["s", "solo"]]);
  const pins = ["solo", "w", "b", "d"];
  const projected = view(...pins);
  const order = levelPinRanks(pins, input.agentWorkspace);
  const meta = new Map([["c", { createdMs: 2, lastPromptMs: 2, lastActivityMs: 2 }]]);
  const nodes = hoistLevelPins(sortTreeNodesByMode(projected[0]!.roots, "last_prompt", meta), order, false);
  assert.deepEqual(keys(nodes), ["solo", "w"]);
  assert.deepEqual(keys(nodes[1]!.children), ["d", "b", "a", "c"]);
  assert.deepEqual(keys(projected[0]!.roots[0]!.children), ["d", "b", "a", "c"]);
});

test("last activity ranks independent chats by their own branches without changing the workspace destination", () => {
  const { base, input } = tree([["a", "w"], ["b", "w"], ["worker", "w", "b"], ["x", "solo"]]);
  const times = new Map<string, number>([["a", 100], ["b", 300], ["worker", 200], ["x", 250]]);
  const render = (pinned: string[] = []) => {
    const meta = new Map([...times, ["w", Math.max(...times.values())] as const].map(([key, n]) =>
      [key, { lastActivityMs: n, lastPromptMs: 0, createdMs: 1 }]));
    const roots = hoistLevelPins(sortTreeNodesByMode(base[0]!.roots, "last_activity", meta),
      levelPinRanks(pinned, input.agentWorkspace), false);
    const workspace = roots[0]!;
    assert.ok(workspace.kind === "workspace" && workspace.key === "w" && workspace.primaryAgentKey === "a");
    const projection = workspaceRows([{ projectKey: "p", roots }], new Map(), key => pinned.includes(key),
      () => false, "last_activity").get("w");
    return keys(projection?.regular ?? workspace.children);
  };
  assert.deepEqual(render(), ["b", "a"]);
  times.set("a", 400);
  assert.deepEqual(render(), ["a", "b"]);
  times.set("worker", 500);
  assert.deepEqual(render(), ["b", "a"]);
  assert.deepEqual(render(["a"]), ["a", "b"]);
  const solo = tree([["a", "w"], ["worker", "w", "a"]]).base;
  const projected = workspaceRows(solo, new Map(), () => false, () => false, "last_activity");
  assert.equal(projected.get("w")?.mergedMain, "a", "a single root and its workers still share the title");
});

test("an unrelated resume preserves the rendered order of a sorted multi-chat project", () => {
  const { base, view, input } = tree([["main", "w"], ["b", "w"], ["c", "w"], ["away", "other"]]);
  const reuse = createProjectOrderCache();
  const stamp = (n: number) => ({ createdMs: n, lastPromptMs: n, lastActivityMs: n });
  const meta = new Map([["b", stamp(1)], ["c", stamp(2)]]);
  const render = (source = base[0]!, pins: string[] = []) => reuse(source, hoistLevelPins(
    sortTreeNodesByMode(source.roots, "last_prompt", meta), levelPinRanks(pins, input.agentWorkspace), false,
  ));
  const before = render();
  assert.deepEqual(keys(before.roots[0]!.children), ["main", "c", "b"]);
  meta.set("away", stamp(3));
  assert.equal(render(), before);
  const original = [before, base[1]!];
  assert.equal(reuseProjectList(original, [render(), base[1]!]), original);
  assert.notEqual(reuseProjectList(original, [...original].reverse()), original);
  assert.notEqual(reuseProjectList(original, [{ ...before, roots: [] }, base[1]!]), original);
  assert.notEqual(reuseProjectList(original, [before]), original);
  meta.set("b", stamp(4));
  assert.deepEqual(keys(render().roots[0]!.children), ["main", "b", "c"]);
  const source = view("c")[0]!;
  const pinned = render(source, ["c"]);
  assert.deepEqual(keys(pinned.roots[0]!.children), ["c", "main", "b"]);
  assert.equal(render(source, ["c"]), pinned);
  const replaced = { ...source, idle: [base[1]!.idle![0]!] };
  assert.equal(render(replaced, ["c"]).idle, replaced.idle);
});

test("pin gestures retain hidden entries and cannot revive removed rows or move a grouped workspace", () => {
  const state = {
    ...EMPTY_COLLAPSE_STATE,
    topPins: ["ws:a", "offline", "ws:b", "ws:c"],
    levelPins: ["priority", "x", "y"],
    pinGroups: [{ id: "g", name: "group", collapsed: true, keys: ["ws:b"] }],
  };
  const move = (key: string, neighbor: string, after = true) =>
    applySidebarAction(state, { type: "move-scoped-pin", key, neighbor, after });
  const top = move("ws:c", "ws:a");
  assert.deepEqual(top.topPins, ["ws:c", "ws:a", "offline", "ws:b"]);
  assert.equal(top.levelPins, state.levelPins);
  assert.equal(move("ws:b", "ws:c"), state);
  assert.equal(move("ws:b", "x"), state);
  assert.equal(move("ws:removed", "ws:a"), state);
  assert.equal(move("x", "missing"), state);
  const inside = move("x", "y", false);
  assert.deepEqual(inside.levelPins, ["priority", "y", "x"]);
  assert.equal(inside.topPins, state.topPins);
  const { base, input } = tree([["a", "w"], ["x", "w", "a"], ["y", "w", "a"]]);
  const order = levelPinRanks(inside.levelPins, input.agentWorkspace);
  for (const manual of [true, false]) {
    assert.deepEqual(keys(hoistLevelPins(base[0]!.roots, order, manual)[0]!.children), ["x", "y", "a"]);
  }
});

test("project pin and sidebar pin are independent for blank, compact and grouped workspaces", () => {
  const { input, base } = tree([["a", "w"], ["b", "w"], ["c", "solo"]]);
  const top = new Set(["empty", "solo", "w"]);
  const priorities = levelPinRanks(["empty", "w", "b"], input.agentWorkspace);
  assert.deepEqual([...topOnlyPins(top, priorities)], ["solo"]);
  const next = withWorkspacePanels(base, new Set(), priorities);
  const q = next.find(block => block.projectKey === "q")!;
  assert.ok(q.roots.some(node => node.key === "empty"));
  assert.ok(!q.idle?.some(node => node.key === "empty"));
  assert.deepEqual([...topOnlyPins(top, new Map())], [...top]);
  const both = setScopedPins(EMPTY_COLLAPSE_STATE, ["empty", workspacePinKey("empty"), "b"], true);
  assert.deepEqual(setScopedPins(both, ["empty"], false).topPins, [workspacePinKey("empty")]);
  assert.deepEqual(setScopedPins(both, [workspacePinKey("empty")], false).levelPins, ["empty", "b"]);
});

test("documents reveal one main chat without double counting or changing the underlying tree", () => {
  const { input, base } = tree([["a", "w"], ["c", "solo"]]);
  const tabs = new Set(["w", "empty"]);
  const pinned = levelPinRanks(["a"], input.agentWorkspace);
  const view = withWorkspacePanels(base, tabs, pinned, new Set(["other"]));
  const shown = placeConversationPins(view, pinned, input.agentWorkspace);
  const parent = shown[0]!.roots[0]!;
  assert.ok(parent.kind === "workspace" && parent.agentKey === null && parent.primaryAgentKey === "a");
  assert.deepEqual(chatKeys(shown.flatMap(block => block.roots)), ["a", "c"]);
  assert.equal(computeDescendantSummaries(shown, new Map()).get("w")?.totalCount, 1);
  assert.deepEqual(new Set(keys(shown[1]!.roots)), new Set(["empty", "other"]));
  assert.equal(computeActivePath(base, "empty", null).activeNodeKey, "empty");
  assert.equal(computeActivePath(shown, "w", null).activeNodeKey, "w");
  assert.equal(computeActivePath(shown, "w", "a").activeNodeKey, "a");
  assert.equal(withWorkspacePanels(base, new Set(), new Map()), base);
  assert.deepEqual(keys(base[0]!.roots[0]!.children), []);
});

test("legacy empty project pins sleep until content returns. Only an explicit workspace pin overrides this", () => {
  const { input, base } = tree([["a", "w"], ["c", "solo"]]);
  const saved = ["w", "other", "empty", "solo", "a"];
  const order = levelPinRanks(saved, input.agentWorkspace, base);
  assert.deepEqual([...order.keys()], ["w", "solo", "a"]);
  assert.deepEqual([...levelPinRanks(saved, input.agentWorkspace, base, new Set(["other"]), new Set(["empty"])).keys()], saved);
  const withContent = tree([["a", "w"], ["c", "solo"], ["restored", "other"]]);
  assert.equal(levelPinRanks(saved, withContent.input.agentWorkspace, withContent.base).has("other"), true);
  const state = setScopedPins({ ...EMPTY_COLLAPSE_STATE, levelPins: saved }, ["project:empty"], true);
  const next = levelPinRanks(state.levelPins, input.agentWorkspace, base);
  assert.equal(next.has("empty"), true);
  assert.equal(next.has("other"), false);
  const moved = applySidebarAction(state, { type: "move-scoped-pin", key: "empty", neighbor: "w", after: true });
  assert.deepEqual(moved.levelPins, ["project:empty", "w", "other", "solo", "a"]);
  const removed = setScopedPins(moved, ["project:empty"], false);
  assert.deepEqual(removed.levelPins, ["w", "other", "solo", "a"]);
  assert.deepEqual(saved, ["w", "other", "empty", "solo", "a"]);
});
