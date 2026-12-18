import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import type { AgentRef, PluginSidebarViewProps, WorkspaceRef } from "@getpaseo/plugin/client";
import { createSidebarStateStore } from "../server/sidebar-state.ts";
import { applySidebarAction, changeSidebarState, EMPTY_COLLAPSE_STATE, type SidebarCollapseState } from "../shared/sidebar-state.ts";
import {
  buildWorkspaceTree, placeConversationPins, resolveMainChats, withWorkspacePanels,
} from "../shared/workspace-tree.ts";
import { createKeyedStore } from "../client/keyed-store.ts";
import { createRowNavigationController } from "../client/row-navigation.ts";
import type { WorkspaceLayoutHandle, WorkspaceLayoutState, WorkspaceLayoutTab } from "../client/workspace-layout.ts";

const ws = (id: string, hostId = "here"): WorkspaceRef => ({ kind: "workspace", id, hostId, key: JSON.stringify([hostId, id]) });
const chat = (id: string, hostId = "here"): AgentRef => ({ kind: "agent", id, hostId, key: JSON.stringify([hostId, id]) });
const home = ws("work");
const other = ws("elsewhere");
const main = chat("main");
const peer = chat("peer");
const choose = (state: SidebarCollapseState, workspace: WorkspaceRef, agent: AgentRef | null) =>
  applySidebarAction(state, changeSidebarState.input.parse({
    type: "set-main-chat", workspaceKey: workspace.key, agentKey: agent?.key ?? null,
  }));

test("main chat updates survive old clients, reloads and concurrent changes to pins on two hosts", async () => {
  const root = await mkdtemp(join(tmpdir(), "tree-main-chat-"));
  try {
    const file = join(root, "state.json");
    const store = createSidebarStateStore(file);
    const old = { ...EMPTY_COLLAPSE_STATE, levelPins: [main.key], expandedNodes: [home.key] };
    await writeFile(file, JSON.stringify(old));
    assert.deepEqual(await store.read(), old);
    const remote = ws(home.id, "there");
    const remoteMain = chat(peer.id, "there");
    await Promise.all([
      store.update(async state => choose(state, home, peer)),
      store.update(async state => choose(state, remote, remoteMain)),
      store.update(async state => applySidebarAction(state, { type: "toggle-project", key: "p" })),
    ]);
    const saved = await store.read();
    const choices = { [home.key]: peer.key, [remote.key]: remoteMain.key };
    assert.deepEqual(saved.mainChats, choices);
    assert.deepEqual(saved.levelPins, [main.key]);
    assert.deepEqual(saved.collapsedProjects, ["p"]);
    await store.write(old);
    assert.deepEqual((await createSidebarStateStore(file).read()).mainChats, choices);
    await store.update(async s => choose(s, home, null));
    assert.deepEqual((await store.read()).mainChats, { [remote.key]: remoteMain.key });
    await store.update(async s => choose(s, remote, null));
    assert.deepEqual(await store.read(), old);
    await writeFile(file, JSON.stringify({ ...old, mainChats: { a: 2 } }));
    assert.deepEqual(await store.read(), old);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("an unavailable choice falls back to the original root and returns only in its owning workspace", () => {
  const owners = new Map([["a", "w"], ["b", "w"], ["c", "w"], ["d", "w"], ["x", "w2"]]);
  const original = buildWorkspaceTree({
    agents: [...owners.keys()], workspaces: ["w", "w2", "empty"], agentWorkspace: owners,
    workspaceProject: new Map([["w", "p"], ["w2", "p"], ["empty", "p"]]),
    workspaceParentAgent: new Map(), agentParent: new Map([["c", "a"], ["d", "c"]]),
  });
  const choices = { w: "d", w2: "b", empty: "not-here" };
  const project = (known: Map<string, string>) => withWorkspacePanels(original,
    new Set(), new Map(), new Set(), resolveMainChats(choices, known));
  const picked = project(owners);
  const group = picked[0]!.roots[0]!;
  assert.ok(group.kind === "workspace" && group.primaryAgentKey === "d");
  assert.equal(group.children, original[0]!.roots[0]!.children, "the parent links and sibling order stay intact");
  assert.equal(picked[0]!.roots[1], original[0]!.roots[1], "a foreign choice cannot redirect even a single chat");
  assert.deepEqual(picked[0]!.idle, original[0]!.idle);
  const pinned = placeConversationPins(picked, new Map([["c", 0]]), owners)[0]!.roots[0]!;
  assert.ok(pinned.kind === "workspace" && pinned.primaryAgentKey === "d");
  assert.deepEqual(pinned.children.map(child => child.key), ["c", "a", "b"]);
  assert.equal(pinned.children[0]!.children[0]!.key, "d");
  for (const missing of [new Map(owners), new Map(owners).set("d", "different")]) {
    if (missing.get("d") === "w") missing.delete("d");
    const fallback = project(missing)[0]!.roots[0]!;
    assert.ok(fallback.kind === "workspace" && fallback.primaryAgentKey === "a");
    assert.equal(resolveMainChats(choices, missing).get("w"), null, "the workspace can still reset a stale choice");
  }
  assert.equal(resolveMainChats(choices, owners).get("w"), "d");
});

function navigation(options: {
  workspace?: WorkspaceRef; agent?: AgentRef; layout?: () => WorkspaceLayoutState; delayed?: boolean;
} = {}) {
  const events: string[] = [];
  const active = { workspace: options.workspace ?? home, agent: options.agent ?? peer };
  const view = {
    layout: { compact: false }, active, navigation: {
      openWorkspace(ref: WorkspaceRef) { events.push("workspace:" + ref.key); },
      openAgent(ref: AgentRef) { events.push("chat:" + ref.key); },
    },
  } as unknown as PluginSidebarViewProps;
  const owners = new Map([[main.key, home.key], [peer.key, home.key],
    [chat(main.id, "there").key, ws(home.id, "there").key], [chat(peer.id, "there").key, ws(home.id, "there").key]]);
  const store = createKeyedStore<boolean>();
  let frame: (() => void) | null = null;
  const nav = createRowNavigationController({
    getView: () => view, activeRowStore: store, getHostActiveMap: () => new Map([[active.agent.key, true]]),
    frameScheduler: options.delayed ? {
      schedule(fn) { frame = fn; return 1; }, cancel() { frame = null; },
    } : null,
    isMember: (workspace, agent) => owners.get(agent.key) === workspace.key,
    layoutFor: ref => options.layout && ref.hostId === "here"
      ? { get: options.layout, focus: (id: string) => { events.push("focus:" + id); },
          open: () => assert.fail("must not create tabs"), subscribe: () => () => {} } satisfies WorkspaceLayoutHandle : undefined,
  });
  return { nav, events, active, owners, store, render: () => frame?.() };
}

test("workspace title opens its main chat even when already inside it. Missing or foreign chats resume the workspace", () => {
  const { nav, events, active, store } = navigation();
  nav.openWorkspaceRow(home, main);
  assert.equal(store.get(main.key), true);
  active.agent = main;
  nav.resumeWorkspace(home);
  nav.openWorkspaceRow(other);
  nav.openWorkspaceRow(other, main);
  nav.openWorkspaceRow(ws(home.id, "there"), main);
  nav.openWorkspaceRow(ws(home.id, "there"), chat(main.id, "there"));
  assert.deepEqual(events, ["chat:" + main.key, "chat:" + peer.key, "workspace:" + other.key, "workspace:" + other.key,
    "workspace:" + ws(home.id, "there").key, "chat:" + chat(main.id, "there").key]);
  nav.dispose();
});

test("resume reuses an open file after a title click and never resurrects a closed tab", () => {
  const file: WorkspaceLayoutTab = { panelId: "paseo/file", id: "file", paneId: "main", params: { path: "data.html" } };
  const agent: WorkspaceLayoutTab = { panelId: "paseo/agent", id: "chat", paneId: "main", params: { agentId: main.id } };
  let state: WorkspaceLayoutState = { focusedTabId: "file", tabs: [file, agent] };
  const { nav, events, active } = navigation({ layout: () => state });
  nav.openWorkspaceRow(home, main);
  state = { ...state, focusedTabId: "chat" };
  nav.openWorkspaceRow(home, main);
  nav.resumeWorkspace(home);
  state = { focusedTabId: "chat", tabs: [agent] };
  nav.resumeWorkspace(home);
  active.workspace = other;
  nav.resumeWorkspace(home);
  assert.deepEqual(events, ["chat:" + main.key, "chat:" + main.key, "focus:file",
    "workspace:" + home.key, "workspace:" + home.key]);
  nav.dispose();
});

test("a late tap wins and an archived or moved chat is never opened by a pending title tap", () => {
  const { nav, events, owners, render } = navigation({ delayed: true });
  nav.openWorkspaceRow(home, main);
  nav.openAgentRow(peer);
  render();
  nav.openWorkspaceRow(home, main);
  owners.set(main.key, other.key);
  render();
  assert.deepEqual(events, ["chat:" + peer.key, "workspace:" + home.key]);
  nav.dispose();
});
