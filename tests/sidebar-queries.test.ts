import assert from "node:assert/strict";
import { test } from "node:test";
import type { PluginWorkspaceSnapshot } from "@getpaseo/plugin";
import { createKeyedStore } from "../client/keyed-store.ts";
import * as perf from "../shared/sidebar-perf.ts";
import * as status from "../shared/session-status.ts";
import * as trees from "../shared/tree.ts";
import * as workspaces from "../shared/workspace-tree.ts";
import * as activity from "../shared/workspace-activity.ts";
import { createReact, loadClient } from "./helpers/client-sandbox.ts";

test("adding a child chat leaves workspace indexes and the existing layout scan alone", t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { react, mount } = createReact();
  const ref = (key: string) => ({ key, hostId: "local", id: key });
  let workspacesList = Array.from({ length: 175 }, (_, i) => ref("w" + i));
  let workspaceGroups = [{ key: "project\x1f-\x1f/repo", items: workspacesList }];
  let chats = [ref("root")];
  let agentGroups = [{ key: "w0\x1f-\x1fcodex\x1f/repo", items: chats }];
  const { useTreeData } = loadClient("client/sidebar/use-tree-data.ts", [], {
    react,
    modules: {
      "@getpaseo/plugin/client": {
        useAgents: ({ orderBy }: { orderBy?: unknown }) => orderBy ? chats : agentGroups,
        useWorkspaces: ({ orderBy }: { orderBy?: unknown }) => orderBy ? workspacesList : workspaceGroups,
        useProjects: () => [],
      },
      "../../shared/sidebar-perf": perf,
      "../../shared/tree": trees,
      "../../shared/workspace-tree": workspaces,
      "../tree/context": { ROOT: "-" },
    },
  });
  let reads = 0;
  const workspaceLayout = () => ({
    focus() {}, close() {},
    get() { reads++; return { tabs: [] }; },
  });
  const { useWorkspaceTabs } = loadClient("client/sidebar/workspace-tabs.ts", [], {
    react: { ...react, useEffect: react.useMemo },
    modules: { "../keyed-store": { createKeyedStore, useKeyed: () => undefined } },
  });
  const harness = mount(() => {
    const data = useTreeData("local", new Map(), false);
    useWorkspaceTabs({ workspaceLayout, ownHost: "local", workspaceRefs: data.workspaceRefs });
    return data;
  }, null);
  t.mock.timers.tick(100);
  const initial = harness.tree();
  assert.equal(reads, 175);

  const child = ref("child");
  chats = [...chats, child];
  agentGroups = [...agentGroups, { key: "w0\x1froot\x1fclaude\x1f/repo/child\x1fdir", items: [child] }];
  const added = harness.update(null);
  t.mock.timers.tick(100);
  assert.equal(reads, 175);
  assert.equal(added.workspaceRefs, initial.workspaceRefs);
  assert.equal(added.workspaceProject, initial.workspaceProject);
  assert.equal(added.agentParent.get("child"), "root");
  assert.equal(added.agentProviders.get("root"), "codex");
  assert.equal(added.agentProviders.get("child"), "claude");
  assert.equal(added.agentWorkspace.get("child"), "w0");
  assert.equal(added.ownEntityCwds.get("child"), "/repo/child\x1fdir");

  workspacesList = [...workspacesList, ref("extra")];
  workspaceGroups = [{ ...workspaceGroups[0]!, items: workspacesList }];
  const expanded = harness.update(null);
  t.mock.timers.tick(100);
  assert.equal(reads, 175 + 176);
  assert.equal(expanded.workspaceProject.get("extra"), "project");
  assert.equal(expanded.agentRefs, added.agentRefs);
  assert.equal(expanded.agentWorkspace, added.agentWorkspace);
});

test("the native fallback groups only actionable workspace states before building the index", () => {
  const { react, mount } = createReact();
  const { visibleWorkspace } = loadClient("client/sidebar/use-tree-data.ts");
  const grouped: string[] = [];
  const { useSessionStatus } = loadClient("client/sidebar/use-session-status.ts", [], {
    react,
    modules: {
      "./use-tree-data": { visibleWorkspace },
      "@getpaseo/plugin/client": {
        useAgents: () => [],
        useWorkspaces: ({ where, groupBy }: {
          where(w: Partial<PluginWorkspaceSnapshot>): boolean;
          groupBy(w: Partial<PluginWorkspaceSnapshot>): string;
        }) => {
          const rows: Partial<PluginWorkspaceSnapshot>[] = [
            { indicator: "done" }, { indicator: "attention" }, { indicator: "running" },
            { indicator: "waiting" }, { indicator: "failed" }, { indicator: "needs_input" },
            { indicator: "running", background: true }, { indicator: "waiting", archivingAt: "now" },
          ];
          return rows.filter(where).map(w => {
            const key = groupBy(w);
            grouped.push(key);
            return { key, items: [{ key }] };
          });
        },
      },
      "../../shared/session-status": status,
      "../../shared/sidebar-perf": perf,
      "../../shared/workspace-activity": activity,
      "../agent-activity": { useAgentActivity: () => new Map() },
    },
  });
  const { native } = mount(() => useSessionStatus([], new Map(), new Set()), null).tree();
  assert.deepEqual(grouped, ["running", "waiting", "failed", "needs_input"]);
  assert.deepEqual([...native.keys()], grouped);
});

test("one status pass separates active turns from per-host subagent lookups", () => {
  const { react, mount } = createReact();
  const group = (state: "running" | "idle" | "error", hostId: string, id: string) => ({
    key: status.agentStatusKey({
      status: state, parentAgent: null, lastActivityAt: "", requiresAttention: false, attentionReason: null,
    }),
    items: [{ key: hostId + "/" + id, hostId, id }],
  });
  const { useSessionStatus } = loadClient("client/sidebar/use-session-status.ts", [], {
    react,
    modules: {
      "@getpaseo/plugin/client": {
        useAgents: () => [group("running", "local", "a"), group("error", "remote", "a"), group("idle", "local", "b")],
        useWorkspaces: () => [],
      },
      "../../shared/session-status": status,
      "../../shared/sidebar-perf": perf,
      "../../shared/workspace-activity": activity,
      "../agent-activity": { useAgentActivity: () => new Map() },
    },
  });
  const result = mount(() => useSessionStatus([], new Map(), new Set(["local", "remote"])), null).tree();
  assert.deepEqual([...result.activeTurns], ["local/a"]);
  assert.deepEqual([...result.subagentCandidates.get("local")], ["a"]);
  assert.deepEqual([...result.subagentCandidates.get("remote")], ["a"]);
});

test("workspaces without a project group into per-host synthetic no-project blocks", () => {
  const { react, mount } = createReact();
  const ref = (key: string, hostId = "local") => ({ key, hostId, id: key });
  const localOrphan = ref("orphan-local", "local");
  const remoteOrphan = ref("orphan-remote", "remote");
  const owned = ref("owned", "local");
  const chat = ref("chat-orphan", "local");
  const rows = [
    { ref: localOrphan, project: null, parentAgent: null, directory: "/tmp/orphan-local", background: false, archivingAt: null },
    { ref: remoteOrphan, project: null, parentAgent: null, directory: "/tmp/orphan-remote", background: false, archivingAt: null },
    { ref: owned, project: ref("proj", "local"), parentAgent: null, directory: "/repo", background: false, archivingAt: null },
  ] as unknown as PluginWorkspaceSnapshot[];
  const agentRows = [
    { ref: chat, workspace: localOrphan, parentAgent: null, provider: "codex", cwd: "/tmp/orphan-local", background: false, createdAt: "2026-12-21T00:00:00Z" },
  ];
  const { useTreeData } = loadClient("client/sidebar/use-tree-data.ts", [], {
    react,
    modules: {
      "@getpaseo/plugin/client": {
        useAgents: ({ where, orderBy, groupBy }: {
          where: (a: (typeof agentRows)[number]) => boolean;
          orderBy?: unknown;
          groupBy?: (a: (typeof agentRows)[number]) => string;
        }) => {
          const matched = agentRows.filter(where);
          if (orderBy) return matched.map((a) => a.ref);
          const groups = new Map<string, ReturnType<typeof ref>[]>();
          for (const a of matched) {
            const key = groupBy!(a);
            const items = groups.get(key);
            if (items) items.push(a.ref);
            else groups.set(key, [a.ref]);
          }
          return [...groups.entries()].map(([key, items]) => ({ key, items }));
        },
        useWorkspaces: ({ where, orderBy, groupBy }: {
          where: (w: PluginWorkspaceSnapshot) => boolean;
          orderBy?: unknown;
          groupBy?: (w: PluginWorkspaceSnapshot) => string;
        }) => {
          const matched = rows.filter(where);
          if (orderBy) return matched.map((w) => w.ref);
          const groups = new Map<string, ReturnType<typeof ref>[]>();
          for (const w of matched) {
            const key = groupBy!(w);
            const items = groups.get(key);
            if (items) items.push(w.ref);
            else groups.set(key, [w.ref]);
          }
          return [...groups.entries()].map(([key, items]) => ({ key, items }));
        },
        useProjects: () => [],
      },
      "../../shared/sidebar-perf": perf,
      "../../shared/tree": trees,
      "../../shared/workspace-tree": workspaces,
      "../tree/context": { ROOT: "-" },
    },
  });
  const data = mount(() => useTreeData("local", new Map(), false), null).tree();
  assert.equal(data.workspaceProject.get("orphan-local"), trees.noProjectKey("local"));
  assert.equal(data.workspaceProject.get("orphan-remote"), trees.noProjectKey("remote"));
  assert.equal(data.workspaceProject.get("owned"), "proj");
  assert.deepEqual(
    data.tree.map((p: { projectKey: string }) => p.projectKey),
    [trees.noProjectKey("local"), trees.noProjectKey("remote"), "proj"],
  );
  assert.deepEqual(data.tree[0].roots.map((n: { key: string; agentKey: string | null }) => [n.key, n.agentKey]), [["orphan-local", "chat-orphan"]]);
  assert.deepEqual(data.tree[1].idle.map((n: { key: string }) => n.key), ["orphan-remote"]);
  assert.deepEqual(data.tree[2].idle.map((n: { key: string }) => n.key), ["owned"]);
});

test("background-only projects resolve aliases without invalidating mixed projects or rescanning tabs", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { react, mount } = createReact();
  const rpc = await import("../shared/project-rpc.ts");
  const visibility = await import("../client/sidebar-visibility.ts");
  // Exercise the SDK's actual reference sharing between collection snapshots.
  const { createCollectionQuery } = await import(new URL("./query.js", import.meta.resolve("@getpaseo/plugin/client")).href);
  const ref = (key: string) => ({ key, id: key, hostId: "local" });
  const projects = ["main", "linked", "empty", "manual", "background"].map(ref);
  const byRoot = projects.map(item => ({ key: "/" + item.key, items: [item] }));
  const ws = (key: string, project: string, background: boolean, archivingAt: string | null = null) =>
    ({ ref: ref(key), project: ref(project), background, archivingAt, pinnedAt: null, directory: "/" + project, createdAt: key });
  const visible = { ...ws("foreground", "linked", false), pinnedAt: "2026-12-01" };
  const newer = { ...ws("second", "linked", false), pinnedAt: "2026-12-02" };
  const base = [visible, ws("bg", "background", true), ws("archiving", "empty", true, "now"),
    ws("leaving", "background", false, "now"), ws("manual-bg", "manual", true)];
  let rows = base;
  const { useTreeData, useWorkspacePinsAndBackground } = loadClient("client/sidebar/use-tree-data.ts", [], {
    react, modules: {
      "@getpaseo/plugin/client": {
        useWorkspaces: (query: unknown) => react.useMemo(() => createCollectionQuery(), [])(rows, query),
        useProjects: ({ orderBy }: { orderBy?: unknown }) => orderBy ? projects : byRoot,
        useAgents: () => [],
      },
      "../../shared/sidebar-logic": await import("../shared/sidebar-logic.ts"),
      "../../shared/sidebar-perf": perf, "../../shared/project-rpc": rpc, "../../shared/tree": trees,
      "../../shared/workspace-tree": workspaces, "../tree/context": { ROOT: "-" },
    },
  });
  let reads = 0;
  const workspaceLayout = () => ({ focus() {}, close() {}, get() { reads++; return { tabs: [] }; } });
  const { useWorkspaceTabs } = loadClient("client/sidebar/workspace-tabs.ts", [], {
    react: { ...react, useEffect: react.useMemo },
    modules: { "../keyed-store": { createKeyedStore, useKeyed: () => undefined } },
  });
  const worktrees = new Map([[rpc.worktreeKey("local", "/linked"), { mainWorktreePath: "/main" }]]);
  const manual = [{ hostId: "local", projectId: "manual" }];
  const hidden = visibility.hiddenKeySet(manual);
  const refs = new Map(projects.map(r => [r.key, r]));
  const harness = mount<boolean>((enabled) => {
    const data = useTreeData("local", worktrees, false);
    const { backgroundOnly: auto, pinnedWorkspaces } = useWorkspacePinsAndBackground(enabled, data.workspaceProject, data.projectAlias);
    useWorkspaceTabs({ workspaceLayout, ownHost: "local", workspaceRefs: data.workspaceRefs });
    const blocks = projects.filter(r => !data.projectAlias.has(r.key)).map(r => ({ projectKey: r.key }));
    const shown = visibility.visibleProjectBlocks(blocks, refs, hidden, undefined, auto).map(b => b.projectKey);
    return { ...data, auto, shown, pinnedWorkspaces };
  }, true);
  const initial = harness.tree();
  t.mock.timers.tick(100);
  assert.equal(reads, 1);
  assert.deepEqual(initial.shown, ["main", "empty"]);
  assert.equal(initial.workspaceProject.get("foreground"), "main");
  for (const snapshot of [[...base, ws("one", "main", true)], [...base, ws("two", "linked", true)],
    [...base, ws("leaving-main", "linked", false, "now"), ws("leaving-bg", "empty", true, "now")], base]) {
    rows = snapshot;
    const mixed = harness.update(true);
    t.mock.timers.tick(100);
    assert.equal(mixed.workspaceRefs, initial.workspaceRefs);
    assert.equal(mixed.workspaceProject, initial.workspaceProject);
    assert.equal(mixed.auto, initial.auto);
    assert.equal(mixed.pinnedWorkspaces, initial.pinnedWorkspaces);
    assert.deepEqual(mixed.shown, initial.shown);
    assert.equal(reads, 1);
  }
  rows = [...base, ws("second-bg", "background", true)];
  assert.equal(harness.update(true).auto, initial.auto, "a second background workspace keeps the forest order cache");
  rows = base;
  assert.equal(harness.update(true).auto, initial.auto);
  rows = [...base, ws("new-owner", "empty", true)];
  const changed = harness.update(true);
  assert.notEqual(changed.auto, initial.auto);
  assert.deepEqual(changed.shown, ["main"]);
  rows = [...base, newer, { ...ws("hidden-pin", "background", true), pinnedAt: "2026-12-03" }];
  const pins = harness.update(true).pinnedWorkspaces;
  assert.deepEqual(pins, [newer.ref, visible.ref]);
  rows = [visible, newer];
  assert.equal(harness.update(true).pinnedWorkspaces, pins);
  rows = [...base.slice(1), ws("linked-only", "linked", true)];
  assert.deepEqual(harness.update(true).shown, ["empty"]);
  assert.deepEqual(harness.update(false).shown, ["main", "empty", "background"]);
  rows = [];
  assert.deepEqual(harness.update(true).shown, ["main", "empty", "background"]);
  assert.deepEqual(manual, [{ hostId: "local", projectId: "manual" }]);
});
