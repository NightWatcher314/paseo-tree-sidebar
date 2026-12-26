import { strict as assert } from "node:assert";
import { test } from "node:test";
import type { AgentRef, WorkspaceRef } from "@getpaseo/plugin/client";
import type { PluginServerContext } from "@getpaseo/plugin/server";
import type { ArchiveTarget } from "../client/archive.tsx";
import { confirmImpact, reviewTargets, useArchiveGuard, type ArchiveSnapshot } from "../client/sidebar/archive-guard.ts";
import type { ArchiveNavigation } from "../client/sidebar/archive-navigation.tsx";
import { createKeyedStore } from "../client/keyed-store.ts";
import { registerLiveWorkspaces } from "../server/live-workspaces.ts";
import { createLocalDaemonPool, type LocalDaemon } from "../server/core/local-daemon.ts";
import { liveWorkspaces } from "../shared/live-workspaces.ts";
import { createWorkspaceTabIndex } from "../client/sidebar/workspace-tabs.ts";
import { DEFAULT_SIDEBAR_SETTINGS } from "../shared/sidebar-settings.ts";
import { createReact, findAll, loadClient } from "./helpers/client-sandbox.ts";

const workspace = (id: string, hostId = "host"): WorkspaceRef => ({
  kind: "workspace", key: hostId + "/" + id, hostId, id,
});
const a = workspace("a"), b = workspace("b"), remote = workspace("a", "remote");
const chat: AgentRef = { kind: "agent", key: "host/c", hostId: "host", id: "c" };
const whole = (ref: WorkspaceRef): ArchiveTarget => ({ kind: "workspace", ref, worktree: false, hasChanges: false });
const one: ArchiveTarget = { kind: "agent", ref: chat };
const projection = (modified = false) => ({ focusedTabId: "tab", items: [
  { id: "tab", title: "demo.html", panelId: "paseo/file", path: "demo.html", modified },
] });

const snapshot = (extra: Partial<ArchiveSnapshot> = {}): ArchiveSnapshot => ({
  navigation: {} as ArchiveNavigation, lookup: async () => new Set(),
  readWorkspaceTabs: () => undefined, terminals: createKeyedStore(),
  activeWorkspaceKey: null, inactiveKeys: () => new Set([a.key, b.key, remote.key]),
  workspaceRefs: new Map([a, b, remote].map(ref => [ref.key, ref])),
  agentRefs: new Map([[chat.key, chat]]), agentWorkspace: new Map([[chat.key, a.key]]),
  agentStatus: new Map(), archiveBranches: new Map(), backgroundWorkMap: new Map(),
  native: new Map(), legacyPins: createKeyedStore(), ...extra,
});

test("a browser with a closed panel is protected on its own host, with a separate warning for direct archive", () => {
  const live = new Map([["host", new Set(["a"])], ["remote", new Set<string>()]]);
  const candidates = [whole(a), whole(b), whole(remote)];
  const bulk = reviewTargets(snapshot(), candidates, true, live);
  assert.equal(bulk.get(a.key)?.blocked, "protected");
  assert.equal(bulk.get(b.key)?.blocked, null);
  assert.equal(bulk.get(remote.key)?.blocked, null);
  const direct = reviewTargets(snapshot(), candidates, false, live);
  assert.equal(direct.get(a.key)?.blocked, null);
  assert.equal(direct.get(a.key)?.browser, "active");
  const missing = reviewTargets(snapshot(), candidates, true, new Map());
  assert.equal(missing.get(a.key)?.blocked, "unknown");
  assert.equal(reviewTargets(snapshot(), candidates, false, new Map()).get(a.key)?.browser, "unknown");
});

test("inactive archive refuses active, pinned, occupied, missing and no-longer-inactive workspaces", () => {
  const idle = new Map([["host", new Set<string>()]]);
  const result = (overrides: Partial<ArchiveSnapshot>) =>
    reviewTargets(snapshot(overrides), [whole(a)], true, idle).get(a.key)!;
  const accepted = result({});
  assert.equal(accepted.blocked, null);
  assert.equal(accepted.chats, 1);
  const tests: Partial<ArchiveSnapshot>[] = [
    { activeWorkspaceKey: a.key }, { inactiveKeys: () => new Set() },
    { readWorkspaceTabs: () => projection() }, { legacyPins: createKeyedStore(new Map([[a.key, true]])) },
    { terminals: createKeyedStore(new Map([[a.key, { scripts: [{ id: "t", key: "t", kind: "terminal", hostId: "host" }], terminals: [] }]])) },
    { workspaceRefs: new Map() }, { native: new Map([[a.key, "running"]]) },
    { agentStatus: new Map([[chat.key, { activeTurn: true, bucket: "running" }]]) },
    { backgroundWorkMap: new Map([[chat.key, 1]]) },
  ];
  for (const change of tests) assert.equal(confirmImpact(accepted, result(change)), false, Object.keys(change).join());
});

test("workspace undo owns its selected chats. Chat archive alone neither stops the browser nor includes documents", () => {
  const data = snapshot({ readWorkspaceTabs: () => projection() });
  const live = new Map([["host", new Set(["a"])]]);
  const single = reviewTargets(data, [one], false, live).get(chat.key)!;
  assert.deepEqual(single, { blocked: null, tabs: 0, terminals: 0, chats: 0, browser: "none" });
  const review = reviewTargets(data, [whole(a), one], false, live);
  assert.equal(review.get(chat.key)?.blocked, "covered");
  assert.equal(review.get(a.key)?.tabs, 1);
  assert.equal(review.get(a.key)?.chats, 1);
  assert.equal(review.get(a.key)?.browser, "active");
  const before = reviewTargets(snapshot(), [whole(a)], false, new Map([["host", new Set<string>()]])).get(a.key);
  assert.equal(confirmImpact(before, review.get(a.key)), false);
  assert.equal(confirmImpact(review.get(a.key), before), true);
  const dirty = reviewTargets(snapshot({ readWorkspaceTabs: () => projection(true) }), [whole(a)], false, live);
  assert.equal(dirty.get(a.key)?.blocked, "modified");
});

test("single and batch commits use only one workspace archive call and reject canceled results", async () => {
  const { archiveTarget } = loadClient("client/archive.tsx", []);
  const calls: string[] = [];
  let ok = true;
  const paseo = {
    workspaces: { ref: () => ({ archive: async () => { calls.push("workspace"); return { archivedAt: ok ? "now" : null }; } }) },
    agents: { ref: () => ({ archive: async () => { calls.push("agent"); } }) },
  };
  await archiveTarget(paseo, whole(a), "canceled");
  assert.deepEqual(calls, ["workspace"]);
  ok = false;
  await assert.rejects(archiveTarget(paseo, whole(b), "canceled"), /canceled/);
  await archiveTarget(paseo, one, "canceled");
  assert.deepEqual(calls, ["workspace", "workspace", "agent"]);
});

test("review and confirmation each batch by host and read the latest eligibility even mid-batch", async () => {
  const { react, mount } = createReact();
  const sandbox = loadClient<{ useArchiveGuard: typeof useArchiveGuard }>("client/sidebar/archive-guard.ts", [], { react });
  const lookups: string[] = [];
  const state = snapshot({ lookup: async (host, ids) => { lookups.push(host + "/" + ids?.join()); return new Set(); } });
  const app = mount(sandbox.useArchiveGuard, state);
  const guard = app.tree() as unknown as ReturnType<typeof useArchiveGuard>;
  const targets = [whole(a), whole(b), whole(remote)];
  const review = await guard.inspect(targets, true);
  await guard.inspect(targets, true);
  assert.deepEqual(lookups, ["host/a,b", "remote/a", "host/a,b", "remote/a"]);
  app.update({ ...state, activeWorkspaceKey: a.key });
  assert.equal(guard.current(whole(a), review.get(a.key)!, true), false);
  assert.equal(guard.current(whole(b), review.get(b.key)!, true), true);
  assert.equal(guard, app.tree());
});

test("hosts without the plugin differ from unreachable or incompatible hosts and never start a browser", async () => {
  const hostId = "host";
  const verify = ["a", "b"];
  const local = {
    connect: async () => {}, close: async () => {},
    getLastServerInfoMessage: () => ({ serverId: hostId }),
    listPlugins: async () => [],
  } as unknown as LocalDaemon;
  const pool = createLocalDaemonPool(async () => local);
  let handler!: (input: { hostId: string; verify?: string[] }) => Promise<{ workspaceIds: string[] | null }>;
  registerLiveWorkspaces({ handle(contract: typeof liveWorkspaces, fn: typeof handler) {
    assert.equal(contract, liveWorkspaces);
    handler = fn;
  } } as unknown as PluginServerContext, pool);
  try {
    assert.deepEqual(await handler({ hostId }), { workspaceIds: [] });
    local.listPlugins = async () => [{ id: "live-browser", status: "running" }];
    assert.deepEqual(await handler({ hostId }), { workspaceIds: null });
    const calls: unknown[][] = [];
    local.invokePluginRpc = async (...args) => { calls.push(args); return { workspaceIds: ["a"] }; };
    assert.deepEqual(await handler({ hostId, verify }), { workspaceIds: ["a"] });
    assert.deepEqual(calls, [["live-browser", "browser.active_workspaces", { verify }]]);
    local.invokePluginRpc = async () => ({ workspaceIds: [1] });
    assert.deepEqual(await handler({ hostId }), { workspaceIds: null });
    local.invokePluginRpc = async () => { throw Error("unknown method"); };
    assert.deepEqual(await handler({ hostId }), { workspaceIds: null });
    assert.deepEqual(await handler({ hostId: "another" }), { workspaceIds: null });
  } finally {
    await pool.stop();
  }
});

test("a reused row cannot transfer archive confirmation or pending checks to the next chat", async () => {
  const { react, mount } = createReact();
  const archived: string[] = [];
  const other: ArchiveTarget = { kind: "agent", ref: { ...chat, hostId: "remote", key: "remote/c" } };
  const data = snapshot({ agentRefs: new Map([[chat.key, chat], [other.ref.key, other.ref]]) });
  let cleanup: (() => void) | undefined;
  let commit = () => {};
  const { useArchive } = loadClient("client/archive.tsx", [], {
    react: { ...react, useLayoutEffect: (effect: () => () => void, deps: unknown[]) => {
      react.useMemo(() => { commit = () => { cleanup?.(); cleanup = effect(); }; }, deps);
    } },
    modules: {
      "./sidebar/archive-guard": { confirmImpact },
      "@getpaseo/plugin/client": {
        usePaseo: () => ({ agents: { ref: (ref: AgentRef) => ({ archive: async () => archived.push(ref.key) }) } }),
        useTranslation: () => ({ t: (key: string) => key }),
      },
      "@getpaseo/plugin/client/ui": { useToast: () => ({ show() {}, error: assert.fail }) },
    },
  });
  const guard = { inspect: async (targets: ArchiveTarget[]) => reviewTargets(data, targets, false, new Map()) };
  const row = mount<ArchiveTarget | null>((target) => useArchive(target, guard), one);
  const show = (target: ArchiveTarget | null) => {
    row.update(target);
    commit();
    commit = () => {};
  };
  show(one);
  row.tree().begin();
  await Promise.resolve();
  assert.equal(row.tree().checking, false);
  const stale = row.tree();
  show(other);
  assert.equal(row.tree().confirming, false);
  await row.tree().confirm();
  await stale.confirm();
  show(one);
  assert.equal(row.tree().confirming, false, "returning to the same key cannot restore the old confirmation");
  row.tree().begin();
  show(null);
  await Promise.resolve();
  assert.equal(row.tree().confirming, false, "late preview after disappearance");
  show(one);
  row.tree().begin();
  await Promise.resolve();
  const pending = row.tree().confirm();
  show(other);
  row.tree().begin();
  await pending;
  assert.deepEqual(archived, [], "changing the target during the final check cancels the request");
  show({ ...other, ref: { ...other.ref } });
  assert.equal(row.tree().confirming, true, "a fresh snapshot for the same host and chat is still valid");
  await row.tree().confirm();
  assert.deepEqual(archived, [other.ref.key]);
  assert.equal(row.tree().confirming, false);

  row.tree().begin();
  await Promise.resolve();
  const unmounted = row.tree().confirm();
  cleanup?.();
  await unmounted;
  assert.deepEqual(archived, [other.ref.key], "unmount cancels a pending final check");
});

test("hiding a panel-only workspace's group removes its fold but keeps the live archive checks", () => {
  const { react, mount } = createReact();
  let modified = false;
  const layout = () => ({
    focusedTabId: "doc",
    tabs: [{ id: "doc", panelId: "paseo/file", paneId: "main", modified, params: { path: "doc.md" } }],
  });
  const index = createWorkspaceTabIndex(() => ({
    get: layout, focus() {}, close() {}, subscribe: () => () => {}, open() { throw new Error("unexpected open"); },
  }), a.hostId);
  index.onLayoutChange(a.key, layout());
  const modules = {
    "../keyed-store": { useKeyed: (store: Map<string, unknown>, key: string) => key ? store?.get(key) : undefined },
    "./context": { NO_NODES: [], TrailContext: { Provider: "Trail" }, DragTargetContext: { Provider: "Drag" } },
    "./running": { useRunning: () => [], runningFoldKeys: () => ({ closed: "fold" }) },
    "./terminal-rows": { NO_TERMINAL_ITEMS: [] },
    "./session-rows": { WorkspaceRow: "WorkspaceRow" },
    "./workspace-tab-rows": { WorkspacePanels: "WorkspacePanels", PanelRows: "PanelRows" },
  };
  const { Node } = loadClient("client/tree/node.tsx", [], { react, modules });
  const { RowCapsule } = loadClient("client/tree/row.tsx", [], { react, modules });
  const node = { kind: "workspace", key: a.key, agentKey: null, children: [] };
  const render = (showOpenPanels: boolean) => ({
    node, group: "p", depth: 0, trailContinues: [], trailLast: true,
    ctx: { workspaceTabs: index.workspaceTabs, settings: { ...DEFAULT_SIDEBAR_SETTINGS, showOpenPanels },
      g: { slotX: () => 10 }, groupOpen: new Map([["panels:" + a.key, true]]) },
  });
  const row = mount(Node, render(true));
  const panels = () => findAll(row.tree(), el => el.type === "WorkspacePanels" || el.type === "PanelRows");
  assert.equal(panels()[0]!.props.tabs.length, 1);
  row.update(render(false));
  assert.equal(panels().length, 0);
  const title = findAll(row.tree(), el => el.type === "WorkspaceRow")[0]!.props;
  assert.equal(title.runningBadge, null);
  assert.equal(RowCapsule({ ...title, running: title.runningBadge }), null);
  assert.equal(index.membership.get("open")?.has(a.key), true);
  const data = snapshot({ readWorkspaceTabs: index.readWorkspaceTabs });
  const check = (inactive: boolean) =>
    reviewTargets(data, [whole(a)], inactive, new Map([[a.hostId, new Set<string>()]])).get(a.key)!;
  assert.equal(check(true).blocked, "protected");
  const approved = check(false);
  assert.equal(approved.tabs, 1);
  modified = true;
  assert.equal(check(false).blocked, "modified");
  assert.equal(confirmImpact(approved, check(false)), false);
  row.update(render(true));
  assert.equal(panels()[0]!.props.open, true);
  index.dispose();
});
