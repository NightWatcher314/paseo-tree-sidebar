import "./helpers/isolated-home.ts";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, test } from "node:test";
import type { PluginServerContext } from "@getpaseo/plugin/server";
import { markAgentsRead, markWorkspaceUnread, renameAgent } from "../shared/agent-rpc.ts";
import {
  MAX_SAVED_NODE_GROUPS,
  capNodeOrders,
  getProjectOrder,
  pruneNodeOrders,
  rootsGroup,
  setNodeOrder,
  staleNodeOrderGroups,
} from "../shared/project-order.ts";
import * as projectRpc from "../shared/project-rpc.ts";
import { worktreeKey, type WorktreeInfo } from "../shared/project-rpc.ts";
import * as sidebarPerf from "../shared/sidebar-perf.ts";
import {
  sameBranchList,
  sameCappedSessions,
  sameDragItemState,
  sameGitWorktree,
  sameLane,
  sameTerminalBucket,
  shareUnchanged,
} from "../shared/sidebar-perf.ts";
import * as sidebarSettingsMod from "../shared/sidebar-settings.ts";
import { computeGeometry, DEFAULT_SIDEBAR_SETTINGS } from "../shared/sidebar-settings.ts";
import { EMPTY_KEYED_STORE, createKeyedStore } from "../client/keyed-store.ts";
import { createRowNavigationController, shouldUseLightweightWorkspaceOpen } from "../client/row-navigation.ts";
import { applyRowSelectionClick, EMPTY_SELECTION, shouldCommitSelectionState } from "../shared/sidebar-selection.ts";
import { clearOwnHostId } from "../server/core/host-id.ts";
import { createLocalDaemonPool, type LocalDaemon } from "../server/core/local-daemon.ts";
import { clearWorktreeCache, getWorktreeInfo } from "../server/core/worktree.ts";
import { registerAgent } from "../server/agent.ts";
import { GENERATED_AT_META_KEY, registerTitleFollow } from "../server/title-follow.ts";
import { createReact, findAll, loadClient, plain, textOf, typeName } from "./helpers/client-sandbox.ts";
import { sessionContent } from "./helpers/session-presentation.ts";

type Any = any; // eslint-disable-line @typescript-eslint/no-explicit-any
type Handler = (input: Any, context?: Any) => Promise<Any>;

describe("1. shared local daemon connection replaces paseo CLI subprocesses", () => {
  test("paseo-bin.ts is gone and no server module invokes paseo CLI", () => {
    const root = resolve(import.meta.dirname, "..");
    assert.equal(existsSync(join(root, "server/core/paseo-bin.ts")), false);
    for (const rel of ["server/agent.ts", "server/project.ts", "server/title-follow.ts", "index.server.ts"]) {
      const code = readFileSync(join(root, rel), "utf8");
      assert.doesNotMatch(code, /paseo-bin|resolvePaseoCommand/);
    }
  });

  test("agent.rename and read actions share one LocalDaemonPool and enforce host identity", async () => {
    clearOwnHostId();
    const calls: unknown[] = [];
    let serverId = "srv_self";
    const pool = createLocalDaemonPool(async (): Promise<LocalDaemon> => {
      calls.push("connect");
      return {
        connect: async () => {},
        close: async () => { calls.push("close"); },
        getLastServerInfoMessage: () => ({ serverId }),
        markWorkspaceUnread: async (id) => { calls.push(["unread", id]); },
        clearAgentAttention: async (ids) => { calls.push(["clear", ids]); },
        updateAgent: async (id, updates) => { calls.push(["update", id, updates]); },
        removeProject: async () => ({ removedWorkspaceIds: [] }),
      };
    });
    const handlers = new Map<string, Handler>();
    const server = { handle(c: { name: string }, h: Handler) { handlers.set(c.name, h); } } as unknown as PluginServerContext;
    const stop = registerAgent(server, pool);
    const ctxSelf = { paseo: { hosts: { list: async () => ({ self: { serverId: "srv_self" } }) } } };

    await assert.rejects(
      handlers.get(renameAgent.name)!({ agentId: "a1", hostId: "srv_other", name: "New" }, ctxSelf),
      /own host/,
    );
    assert.deepEqual(calls, [], "refused before opening local daemon connection");

    const renamed = await handlers.get(renameAgent.name)!({ agentId: "a1", hostId: "srv_self", name: "Renamed" }, ctxSelf);
    assert.deepEqual(renamed, { ok: true });
    const marked = await handlers.get(markAgentsRead.name)!({ hostId: "srv_self", agentIds: ["a1", "a1", "a2"] });
    assert.deepEqual(marked, { done: true });
    const markUnread = handlers.get(markWorkspaceUnread.name)!;
    assert.deepEqual(await markUnread({ hostId: "srv_other", workspaceId: "ws1" }), { done: false });
    assert.deepEqual(await markUnread({ hostId: "srv_self", workspaceId: "ws1" }), { done: true });
    assert.deepEqual(calls, [
      "connect",
      ["update", "a1", { name: "Renamed" }],
      ["clear", ["a1", "a2"]],
      ["unread", "ws1"],
    ]);

    serverId = "srv_mismatch";
    await assert.rejects(
      handlers.get(renameAgent.name)!({ agentId: "a1", hostId: "srv_self", name: "Again" }, ctxSelf),
      /own host/,
    );

    await stop();
    clearOwnHostId();
  });

  test("registerTitleFollow renames carrier agents through the shared daemon pool", async () => {
    const updates: Array<[string, { name?: string }]> = [];
    const pool = createLocalDaemonPool(async (): Promise<LocalDaemon> => ({
      connect: async () => {},
      close: async () => {},
      getLastServerInfoMessage: () => ({ serverId: "srv_self" }),
      clearAgentAttention: async () => {},
      updateAgent: async (id, patch) => { updates.push([id, patch]); },
      removeProject: async () => ({ removedWorkspaceIds: [] }),
    }));
    const hooks = new Map<string, (event: unknown, ctx: Any) => Promise<void>>();
    const server = {
      addHook(name: string, fn: (event: unknown, ctx: Any) => Promise<void>) {
        hooks.set(name, fn);
      },
    } as unknown as PluginServerContext;
    const stop = registerTitleFollow(server, pool);
    let subHandlers: { update(m: unknown): void } | null = null;
    const paseo = {
      workspaces: {
        list: async () => ({
          entries: [],
          subscription: { subscribe: (h: typeof subHandlers) => (subHandlers = h), release() {} },
        }),
      },
      agents: {
        list: async () => ({
          entries: [{ agent: { id: "carrier-1", workspaceId: "ws-1", createdAt: "2026-12-01T00:00:00Z", title: "old" } }],
        }),
      },
    };
    await hooks.get("agent.turn.after")!({}, { paseo });
    await new Promise((r) => setTimeout(r, 10));
    subHandlers!.update({
      type: "workspace_update",
      payload: {
        kind: "upsert",
        workspace: { id: "ws-1", title: "Daemon Title", metadata: { [GENERATED_AT_META_KEY]: new Date().toISOString() } },
      },
    });
    await new Promise((r) => setTimeout(r, 15));
    assert.deepEqual(updates, [["carrier-1", { name: "Daemon Title" }]]);
    stop();
    await pool.stop();
  });
});

describe("2. node-order group capping and archived-session pruning", () => {
  test("capNodeOrders deduplicates items, drops empty groups, and keeps the newest groups up to cap", () => {
    const raw: Record<string, string[]> = {
      g1: ["a", "a", "b"],
      empty: [],
      g2: ["c"],
      g3: ["d", ""],
    };
    assert.deepEqual(capNodeOrders(raw, 2), { g2: ["c"], g3: ["d"] });
    assert.equal(MAX_SAVED_NODE_GROUPS, 500);
  });

  test("staleNodeOrderGroups prunes archived session groups on online hosts only", () => {
    const online = new Set(["srv_online"]);
    const live = new Set([JSON.stringify(["srv_online", "live_parent"])]);
    const nodes = {
      [rootsGroup(JSON.stringify(["srv_online", "/repo"]))]: ["x"],
      "/legacy/root": ["y"],
      [JSON.stringify(["srv_offline", "offline_parent"])]: ["z"],
      [JSON.stringify(["srv_online", "live_parent"])]: ["a"],
      [JSON.stringify(["srv_online", "archived_parent"])]: ["b"],
    };
    assert.deepEqual(staleNodeOrderGroups(nodes, online, live), [
      JSON.stringify(["srv_online", "archived_parent"]),
    ]);
  });

  test("pruneNodeOrders RPC removes stale groups and skips disk writes when nothing matched", async () => {
    const dir = realpathSync.native(mkdtempSync(join(tmpdir(), "tree-sidebar-prune-order-")));
    const prevHome = process.env.PASEO_HOME;
    process.env.PASEO_HOME = dir;
    try {
      const handlers = new Map<string, Handler>();
      const server = { handle(c: { name: string }, h: Handler) { handlers.set(c.name, h); } } as unknown as PluginServerContext;
      const { registerProjectOrder } = await import("../server/project-order.ts");
      registerProjectOrder(server);
      // Note: server/project-order.ts uses isolatedHome from first import; verify via getProjectOrder.
      await handlers.get(setNodeOrder.name)!({ group: "keep", order: ["a", "b"] });
      await handlers.get(setNodeOrder.name)!({ group: "stale_1", order: ["c"] });
      await handlers.get(pruneNodeOrders.name)!({ groups: ["stale_1", "missing"] });
      const after = await handlers.get(getProjectOrder.name)!({});
      assert.equal("keep" in after.nodes, true);
      assert.equal("stale_1" in after.nodes, false);
    } finally {
      process.env.PASEO_HOME = prevHome;
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("3 & 5. AgentRow worktree cleanup, needs_input hover mark, pin order, and PointedAgentRow menu", () => {
  const palette = {
    muted: "m",
    foreground: "f",
    background: "bg",
    accent: "a",
    accentTint: "at",
    accentBorder: "ab",
    success: "s",
    danger: "d",
    dangerTint: "dt",
    warning: "w",
    warningTint: "wt",
    running: "r",
    hover: "h",
    pressed: "p",
    guide: "g",
    worktrees: ["c1", "c2"],
  };

  test("AgentRow owning a worktree exposes clean-up-worktree, descriptor risks, hover needs_input, and consistent pin order", () => {
    const descriptors = new Map<string, Any>();
    let capturedEffects: Array<() => void> = [];
    const baseReact = createReact();
    const customReact = {
      ...baseReact.react,
      useEffect(fn: () => void) {
        capturedEffects.push(fn);
      },
    };

    const agentSnap = {
      label: "Sub-agent Worker",
      title: "Sub-agent Worker",
      provider: "claude",
      status: "idle",
      requiresAttention: false,
      attentionReason: null,
      parentAgent: '["h1","parent"]',
      cwd: "/repo-wt-1",
    };
    const wsSnap = {
      kind: "worktree",
      indicator: "idle",
      branch: "feat/sub",
      diffStat: { additions: 12, deletions: 4 },
    };

    const { AgentRow } = loadClient<Any>("client/tree/session-rows.tsx", [], {
      react: customReact,
      modules: {
        "./session-content": sessionContent,
        "../../shared/project-rpc": projectRpc,
        "@getpaseo/plugin/client": {
          useAgent: (_ref: unknown, sel: (a: Any) => Any) => sel(agentSnap),
          useWorkspace: (_ref: unknown, sel: (w: Any) => Any) => sel(wsSnap),
          usePaseo: () => ({}),
          useTranslation: () => ({ t: (k: string) => k }),
        },
        "@getpaseo/plugin/client/ui": {
          Icon: "Icon",
          copyText: async () => {},
          useToast: () => ({ show() {}, error() {} }),
        },
        "../archive": {
          ArchiveModal: "ArchiveModal",
          useArchive: (target: Any) => ({ confirming: false, pending: false, target, begin() {}, cancel() {}, confirm() {} }),
        },
        "../rename": {
          RenameModal: "RenameModal",
          renameFallback: () => ({ kind: "folder", name: "repo" }),
          useAgentRename: () => ({ available: true, editing: false, begin() {} }),
          useCarrierRename: () => ({ available: true, editing: false, begin() {} }),
        },
        "../keyed-store": {
          useKeyed: (store: Any, key: string) => store.get(key),
        },
        "../marks": {
          ProviderMark: "ProviderMark",
          StatusMark: "StatusMark",
          WorktreeBadge: "WorktreeBadge",
          WorktreeBar: "WorktreeBar",
          WorktreeBranchText: "WorktreeBranchText",
          WorktreeMark: "WorktreeMark",
          isAgentTurnActive: (s: string) => s === "running",
        },
        "../look": {
          worktreeBadge: (info: Any) => (info ? { label: info.branch, folder: "wt-1", detached: false, tone: "linked" } : null),
          worktreeColor: () => "c1",
        },
        "./hover-card": { CardDiff: "CardDiff", CardLine: "CardLine", CardTitle: "CardTitle" },
        "./row": {
          ForeignProjectChip: "ForeignProjectChip",
          ProjectName: "ProjectName",
          SUB_LINE: 16,
          SubLine: "SubLine",
          pinnedProject: () => undefined,
          readSelectionModifiers: () => ({}),
          Row: "Row",
          RowCapsule: "RowCapsule",
          HoverActions: "HoverActions",
          levelPinItem: () => ({ id: "level-pin", label: "pinLevel", icon: "Pin", onPress() {} }),
          PinMark: "PinMark",
          titleStyle: () => ({}),
          Glyph: "Glyph",
        },
      },
    });

    const storeOf = <V>(entries: Array<[string, V]>) => {
      const m = new Map(entries);
      return { get: (k: string) => m.get(k), subscribe: () => () => {} };
    };

    const menus: Any[] = [];
    const settings = { ...DEFAULT_SIDEBAR_SETTINGS, rowLayout: "single" as const, worktreeBadgeMode: "icon" as const };
    const agentKey = '["h1","sub1"]';
    const wsKey = '["h1","ws_sub1"]';
    const ctx: Any = {
      getView: () => ({ active: { agent: null, workspace: null }, navigation: { openAgent() {} } }),
      p: palette,
      g: computeGeometry(settings),
      settings,
      agentRefs: new Map([[agentKey, { key: agentKey, id: "sub1", hostId: "h1" }]]),
      workspaceRefs: new Map([[wsKey, { key: wsKey, id: "ws_sub1", hostId: "h1" }]]),
      projectRefs: new Map(),
      agentWorkspace: new Map([[agentKey, wsKey]]),
      activeRow: storeOf([]),
      agentBuckets: storeOf([[agentKey, "needs_input"]]),
      descendantSummary: storeOf([]),
      selectedRows: storeOf([]),
      workspaceTerminals: storeOf([]),
      worktrees: storeOf([[worktreeKey("h1", "/repo-wt-1"), { kind: "git", worktreePath: "/repo-wt-1", mainWorktreePath: "/repo", isMain: false, branch: "feat/sub", defaultBranch: "main", head: "1234567", detached: false }]]),
      branchesBelow: storeOf([]),
      topPinned: storeOf([[agentKey, true]]),
      levelPinned: storeOf([]),
      unreadUnder: () => [],
      markRead() {},
      setTopPinned() {},
      toggleSelectRow() {},
      handleRowSelect: () => true,
      setRowDescriptor: (k: string, d: Any) => descriptors.set(k, d),
      openContextMenu: (_title: string, _x: number, _y: number, items: Any, details: Any) => menus.push({ items, details }),
      openBatchContextMenu() {},
    };

    const unwrap = (el: Any): Any => {
      let current = el;
      while (current && typeof current.type === "function") current = current.type(current.props);
      return current;
    };

    capturedEffects = [];
    const node = { kind: "agent" as const, key: agentKey, ownsWorkspace: true, children: [] };
    const out = unwrap(AgentRow({ node, depth: 1, open: true, away: wsKey, lane: null, runningBadge: null, ctx }));
    for (const eff of capturedEffects) eff();

    // Descriptor reports worktree + uncommitted changes for batch archive warnings.
    const desc = plain(descriptors.get(agentKey));
    assert.equal(desc.worktree, true);
    assert.equal(desc.hasChanges, true);

    // Menu includes clean-up-worktree and compact details are passed.
    const rowEl = findAll(out, (el) => el.type === "Row")[0]!;
    rowEl.props.onLongPress();
    assert.equal(menus.length, 1);
    assert.ok(menus[0].items.some((i: Any) => i.id === "clean-up-worktree" && !i.disabled));
    assert.ok(menus[0].details, "compact long-press receives detail lines");

    // Hovering preserves the needs_input StatusMark alongside HoverActions.
    const hoverMarks = findAll(rowEl.props.children(true), (el) => typeName(el) === "StatusMark");
    assert.equal(hoverMarks.length, 1);
    assert.equal(hoverMarks[0]!.props.bucket, "needs_input");

    // Pinning moves to the Row left elbow slot (global takes priority), leaving WorktreeMark in the body.
    assert.equal(rowEl.props.pin.global, true);
    assert.equal(rowEl.props.pin.level, false);
    const worktreeMarksAtRest = findAll(rowEl.props.children(false), (el) => typeName(el) === "WorktreeMark");
    assert.equal(worktreeMarksAtRest.length, 1);
  });

  test("4. ContextMenuHost renders details header on compact layouts and omits it on desktop popovers", () => {
    const { ContextMenuHost } = loadClient<Any>("client/sidebar/context-menu.tsx", [], {
      modules: {
        "react-native": {
          Modal: "RNModal",
          Platform: { OS: "web" },
          Pressable: "Pressable",
          Text: "Text",
          View: "View",
        },
        "@getpaseo/plugin/client/ui": {
          Icon: "Icon",
          Modal: Object.assign((props: Any) => ({ type: "SheetModal", props }), { Content: "ModalContent" }),
        },
      },
    });
    const menu = {
      title: "Session A",
      x: 20,
      y: 20,
      details: { type: "Text", props: { children: "feat/branch · +5 -1" } },
      items: [{ id: "copy", label: "Copy", onPress() {} }],
    };
    const compactTree = ContextMenuHost({ menu, compact: true, onClose() {}, p: palette });
    assert.match(textOf(compactTree), /feat\/branch · \+5 -1/);

    const desktopTree = ContextMenuHost({ menu, compact: false, onClose() {}, p: palette });
    assert.doesNotMatch(textOf(desktopTree), /feat\/branch · \+5 -1/);
  });

  test("5b. PointedAgentRow offers jump-parent, mark-read, copy actions, and hover card", () => {
    const { PointedAgentRow } = loadClient<Any>("client/tree/project.tsx", [], {
      modules: {
        "@getpaseo/plugin/client": {
          useAgent: (_r: unknown, sel: (a: Any) => Any) =>
            sel({ title: "Cross-project Worker", provider: "claude", status: "idle", requiresAttention: false, attentionReason: null, parentAgent: "p", cwd: "/other/repo" }),
          useWorkspace: (_r: unknown, sel: (w: Any) => Any) => sel({ branch: "feat/cross", additions: 3, deletions: 1 }),
          useHosts: () => [],
          useProject: () => ({ displayName: "Other", rootPath: "/other" }),
          useTranslation: () => ({ t: (k: string) => k }),
        },
        "@getpaseo/plugin/client/ui": {
          Icon: "Icon",
          copyText: async () => {},
          useToast: () => ({ show() {}, error() {} }),
        },
        "../keyed-store": { useKeyed: () => undefined },
        "../marks": { ProviderMark: "ProviderMark", StatusMark: "StatusMark" },
        "../look": { worktreeBadge: () => null },
        "../hide-project": { DeleteProjectModal: "D", HideProjectModal: "H", useDeleteProject: () => ({}), useHideProject: () => ({}) },
        "./hover-card": { CardDiff: "CardDiff", CardLine: "CardLine", CardTitle: "CardTitle" },
        "./session-rows": { CardBranch: "CardBranch", CardProject: "CardProject", CardTerminals: "CardTerminals" },
        "./row": {
          ProjectName: "ProjectName",
          DragItem: "DragItem",
          Row: "Row",
          titleStyle: () => ({}),
          Glyph: "Glyph",
          useDragSource: () => ({}),
        },
      },
    });

    const revealed: Array<[string, string]> = [];
    const marked: string[][] = [];
    let capturedMenu: Any = null;
    const agentKey = '["h1","pointed"]';
    const ctx: Any = {
      p: palette,
      getView: () => ({ active: { agent: null }, navigation: { openAgent() {} } }),
      agentRefs: new Map([[agentKey, { key: agentKey, id: "pointed", hostId: "h1" }]]),
      agentWorkspace: new Map([[agentKey, '["h1","ws1"]']]),
      workspaceRefs: new Map([['["h1","ws1"]', { key: '["h1","ws1"]', id: "ws1", hostId: "h1" }]]),
      activeRow: EMPTY_KEYED_STORE,
      agentBuckets: EMPTY_KEYED_STORE,
      worktrees: EMPTY_KEYED_STORE,
      reveal: (proj: string, root: string) => revealed.push([proj, root]),
      unreadUnder: () => [agentKey],
      markRead: (keys: string[]) => marked.push(keys),
      openContextMenu: (_t: string, _x: number, _y: number, items: Any, details: Any) => {
        capturedMenu = { items, details };
      },
    };

    const unwrap = (el: Any): Any => (el && typeof el.type === "function" ? unwrap(el.type(el.props)) : el);
    const row = unwrap(PointedAgentRow({ agentKey, rootProject: "proj_root", rootKey: "node_root", ctx }));
    assert.equal(typeof row.props.card, "function", "hover card is wired");
    row.props.onContextMenu(10, 10);
    assert.ok(capturedMenu.details, "compact details are wired");
    const ids = capturedMenu.items.map((i: Any) => i.id);
    assert.deepEqual(plain(ids), ["jump-parent", "mark-read", "copy-path", "copy-ref"]);
    capturedMenu.items[0].onPress();
    capturedMenu.items[1].onPress();
    assert.deepEqual(revealed, [["proj_root", "node_root"]]);
    assert.deepEqual(marked, [[agentKey]]);
  });
});

describe("6. KeyedStore comparators and EMPTY_KEYED_STORE keep unchanged references stable", () => {
  test("EMPTY_KEYED_STORE never holds keys", () => {
    assert.equal(EMPTY_KEYED_STORE.get("anything"), undefined);
    const unsub = EMPTY_KEYED_STORE.subscribe("anything", () => {});
    unsub();
  });

  test("sameGitWorktree, sameLane, sameBranchList, and sameTerminalBucket preserve map identity when equal", () => {
    const wtA: Extract<WorktreeInfo, { kind: "git" }> = {
      kind: "git",
      worktreePath: "/wt",
      mainWorktreePath: "/main",
      isMain: false,
      branch: "feat/a",
      defaultBranch: "main",
      head: "abcdef1",
      detached: false,
    };
    const m1 = new Map([["k", wtA]]);
    const m2 = new Map([["k", { ...wtA }]]);
    assert.equal(shareUnchanged(m1, m2, sameGitWorktree), m1);

    const l1 = new Map([["n", { joinAbove: true, joinBelow: false }]]);
    assert.equal(shareUnchanged(l1, new Map([["n", { joinAbove: true, joinBelow: false }]]), sameLane), l1);

    const b1 = new Map([["n", [{ label: "feat/a", worktreePath: "/wt", count: 2 }] as const]]);
    assert.equal(
      shareUnchanged(b1, new Map([["n", [{ label: "feat/a", worktreePath: "/wt", count: 2 }]]]), sameBranchList),
      b1,
    );

    const t1 = new Map([["ws", { terminals: [{ key: "t1" }], scripts: [] }]]);
    assert.equal(
      shareUnchanged(t1, new Map([["ws", { terminals: [{ key: "t1" }], scripts: [] }]]), sameTerminalBucket),
      t1,
    );
  });
});

describe("7. event-driven worktree refresh (throttle, merge, and server fresh bypass)", () => {
  const { dueWatchCwds, mergeWorktreeUpdates } = loadClient<Any>("client/worktrees.ts", [], {
    modules: {
      "../shared/project-rpc": projectRpc,
      "../shared/sidebar-perf": sidebarPerf,
    },
  });

  test("dueWatchCwds deduplicates, ignores unknown paths, and throttles per directory", () => {
    const known = new Set(["/a", "/b"]);
    const stamps = new Map<string, number>();
    assert.deepEqual(plain(dueWatchCwds(["/a", "/a", "/unknown", "/b"], known, stamps, 1000, 1500)), ["/a", "/b"]);
    assert.deepEqual(plain(dueWatchCwds(["/a", "/b"], known, stamps, 2000, 1500)), []);
    assert.deepEqual(plain(dueWatchCwds(["/a"], known, stamps, 2600, 1500)), ["/a"]);
  });

  test("mergeWorktreeUpdates preserves map identity on no-op, updates switched branches, and drops non-git", () => {
    const baseInfo: Extract<WorktreeInfo, { kind: "git" }> = {
      kind: "git",
      worktreePath: "/a",
      mainWorktreePath: "/a",
      isMain: true,
      branch: "main",
      defaultBranch: "main",
      head: "1111111",
      detached: false,
    };
    const prev = new Map([[worktreeKey("h1", "/a"), baseInfo]]);
    assert.equal(mergeWorktreeUpdates(prev, "h1", ["/a"], { "/a": { ...baseInfo } }), prev);

    const switched = mergeWorktreeUpdates(prev, "h1", ["/a"], { "/a": { ...baseInfo, branch: "feat/next" } });
    assert.notEqual(switched, prev);
    assert.equal(switched.get(worktreeKey("h1", "/a"))?.branch, "feat/next");

    const dropped = mergeWorktreeUpdates(switched, "h1", ["/a"], { "/a": { kind: "none" } });
    assert.equal(dropped.has(worktreeKey("h1", "/a")), false);
  });

  test("getWorktreeInfo({ fresh: true }) bypasses the 5-second cache right after a branch switch", async (t) => {
    t.mock.method(performance, "now", () => 0);
    clearWorktreeCache();
    const repo = realpathSync.native(mkdtempSync(join(tmpdir(), "tree-sidebar-fresh-wt-")));
    mkdirSync(repo, { recursive: true });
    try {
      const git = (...args: string[]) =>
        execFileSync("git", ["-C", repo, ...args], {
          env: {
            ...process.env,
            GIT_AUTHOR_NAME: "Test",
            GIT_AUTHOR_EMAIL: "test@example.com",
            GIT_COMMITTER_NAME: "Test",
            GIT_COMMITTER_EMAIL: "test@example.com",
          },
          stdio: "ignore",
        });
      git("init", "-b", "main");
      git("commit", "--allow-empty", "-m", "init");

      const first = await getWorktreeInfo(repo);
      assert.equal(first.kind, "git");
      assert.equal(first.branch, "main");

      git("checkout", "-b", "feat/instant");

      // Within the 5s TTL, a routine poll still sees the cached branch.
      const cachedRes = await getWorktreeInfo(repo);
      assert.equal(cachedRes.kind, "git");
      assert.equal(cachedRes.branch, "main");

      // An event-triggered fresh lookup sees the new branch immediately.
      const freshRes = await getWorktreeInfo(repo, { fresh: true });
      assert.equal(freshRes.kind, "git");
      assert.equal(freshRes.branch, "feat/instant");
      assert.equal(statSync(repo).isDirectory(), true);
    } finally {
      clearWorktreeCache();
      rmSync(repo, { recursive: true, force: true });
    }
  });
});

describe("8. P0 + P1 client rendering optimizations", () => {
  test("sameCappedSessions and sameDragItemState preserve map identity when unchanged", () => {
    const n1 = { kind: "agent" as const, key: "a1", children: [] };
    const n2 = { kind: "agent" as const, key: "a2", children: [] };
    const cap1 = {
      visible: [n1],
      hiddenCount: 2,
      canCollapse: false,
      hiddenStatus: { waitingCount: 1, failedCount: 0, unreadCount: 1 },
    };
    const m1 = new Map([["proj:p1", cap1]]);
    const m2 = new Map([
      [
        "proj:p1",
        {
          visible: [n1],
          hiddenCount: 2,
          canCollapse: false,
          hiddenStatus: { waitingCount: 1, failedCount: 0, unreadCount: 1 },
        },
      ],
    ]);
    assert.equal(shareUnchanged(m1, m2, sameCappedSessions), m1);

    const m3 = new Map([
      [
        "proj:p1",
        {
          visible: [n1, n2],
          hiddenCount: 1,
          canCollapse: true,
          hiddenStatus: { waitingCount: 1, failedCount: 0, unreadCount: 0 },
        },
      ],
    ]);
    assert.notEqual(shareUnchanged(m1, m3, sameCappedSessions), m1);

    const d1 = new Map([["g\0k", { dy: 12, mark: "top" as const }]]);
    assert.equal(shareUnchanged(d1, new Map([["g\0k", { dy: 12, mark: "top" as const }]]), sameDragItemState), d1);
    assert.notEqual(shareUnchanged(d1, new Map([["g\0k", { dy: 14, mark: "top" as const }]]), sameDragItemState), d1);
  });

  test("useReduceMotion shares one AccessibilityInfo listener across all subscribers and cleans up on last unmount", async () => {
    let addCalls = 0;
    let removeCalls = 0;
    let emitChange: ((value: boolean) => void) | null = null;
    const marks = loadClient<Any>("client/marks.tsx", ["subscribeReduceMotion", "getReduceMotionSnapshot"], {
      modules: {
        "react-native": {
          AccessibilityInfo: {
            isReduceMotionEnabled: () => Promise.resolve(false),
            addEventListener: (_event: string, cb: (value: boolean) => void) => {
              addCalls += 1;
              emitChange = cb;
              return { remove: () => { removeCalls += 1; } };
            },
          },
          Animated: { Value: function Value() {} },
          Easing: { linear: () => 0 },
          Platform: { OS: "web" },
          Text: "Text",
          View: "View",
        },
      },
    });

    let ticksA = 0;
    let ticksB = 0;
    const unsubA = marks.subscribeReduceMotion(() => { ticksA += 1; });
    const unsubB = marks.subscribeReduceMotion(() => { ticksB += 1; });
    assert.equal(addCalls, 1, "only one AccessibilityInfo listener is registered for multiple rows");
    assert.equal(marks.getReduceMotionSnapshot(), false);

    emitChange!(true);
    assert.equal(marks.getReduceMotionSnapshot(), true);
    assert.equal(ticksA, 1);
    assert.equal(ticksB, 1);

    unsubA();
    assert.equal(removeCalls, 0, "listener stays active while another subscriber remains");
    unsubB();
    assert.equal(removeCalls, 1, "listener is removed once the last subscriber unmounts");
  });

  test("useMarkRead keeps callback identities stable across unread changes while reading fresh data", () => {
    let unreadKeys = ["a1"];
    const slots: unknown[] = [];
    let idx = 0;
    const depReact = {
      useRef<T>(initial: T) {
        const i = idx++;
        if (!(i in slots)) slots[i] = { current: initial };
        return slots[i] as { current: T };
      },
      useMemo<T>(factory: () => T, deps?: unknown[]) {
        const i = idx++;
        const prev = slots[i] as { value: T; deps?: unknown[] } | undefined;
        if (prev && deps && prev.deps && deps.length === prev.deps.length && deps.every((d, k) => Object.is(d, prev.deps![k]))) {
          return prev.value;
        }
        const value = factory();
        slots[i] = { value, deps };
        return value;
      },
      useCallback<T>(fn: T, deps?: unknown[]) {
        return depReact.useMemo(() => fn, deps);
      },
    };
    const markFn = async () => ({ done: true });
    const toastObj = { show() {}, error() {} };
    const tFn = (k: string) => k;
    const { useMarkRead } = loadClient<Any>("client/mark-read.ts", [], {
      react: depReact,
      modules: {
        "@getpaseo/plugin/client": {
          useTranslation: () => ({ t: tFn }),
          useRpc: () => markFn,
          useAgents: () => unreadKeys.map((key) => ({ key, id: key, hostId: "h1" })),
        },
        "@getpaseo/plugin/client/ui": {
          useToast: () => toastObj,
        },
        "../shared/mark-read": {
          indexNodes: (blocks: Any[]) => new Map(blocks.flatMap((b) => b.roots.map((r: Any) => [r.key, r]))),
          unreadAgentsIn: (nodes: Any[], unread: Set<string>) => nodes.map((n) => n.key).filter((k) => unread.has(k)),
        },
      },
    });

    const blocks = [{ projectKey: "p1", roots: [{ kind: "agent", key: "a1", children: [] }, { kind: "agent", key: "a2", children: [] }] }];
    const agentRefs = new Map([["a1", { key: "a1", id: "a1", hostId: "h1" }], ["a2", { key: "a2", id: "a2", hostId: "h1" }]]);

    idx = 0;
    const first = useMarkRead(blocks, agentRefs);
    assert.deepEqual(plain(first.unreadUnder("a1")), ["a1"]);
    assert.deepEqual(plain(first.unreadInProject("p1")), ["a1"]);

    unreadKeys = ["a2"];
    idx = 0;
    const second = useMarkRead(blocks, agentRefs);
    assert.equal(second.unreadUnder, first.unreadUnder);
    assert.equal(second.unreadInProject, first.unreadInProject);
    assert.equal(second.markRead, first.markRead);
    assert.equal(second.markUnread, first.markUnread);
    assert.deepEqual(plain(second.unreadUnder("a1")), []);
    assert.deepEqual(plain(second.unreadInProject("p1")), ["a2"]);
  });

  test("Row skips Animated.View when opacity is 1 and DragItem reads only its own dragItems key", () => {
    const subscribedKeys: string[] = [];
    let revealOpacity: unknown = 1;
    const baseReact = createReact();
    const { Row, DragItem } = loadClient<Any>("client/tree/row.tsx", [], {
      react: { ...baseReact.react, useContext: () => null },
      modules: {
        "react-native": {
          Animated: { View: "AnimatedView" },
          Pressable: "Pressable",
          Text: "Text",
          View: "View",
        },
        "../keyed-store": {
          useKeyed: (store: Any, key: string) => {
            subscribedKeys.push(key);
            return store.get(key);
          },
        },
        "./reveal": { useReveal: () => revealOpacity },
        "./hover-card": { RowCard: "RowCard", useRowCard: () => ({ open: false, hovered: false, hover: {} }) },
        "../sidebar/context-menu": { ContextMenuArea: "ContextMenuArea" },
        "./context": {
          TrailContext: { Provider: "TrailProvider" },
          DragTargetContext: { Provider: "DragTargetProvider" },
          dragItemKey: (t: { group: string; key: string }) => `${t.group}\0${t.key}`,
        },
      },
    });

    const settings = DEFAULT_SIDEBAR_SETTINGS;
    const baseCtx: Any = {
      p: { foreground: "#fff", muted: "#888", background: "#000", accent: "#09f", accentTint: "#012", accentBorder: "#046", hover: "#111", pressed: "#222", guide: "#333" },
      g: computeGeometry(settings),
      settings,
      compact: false,
      pinnedScope: false,
      selectionActive: false,
      flashing: EMPTY_KEYED_STORE,
      selectedRows: EMPTY_KEYED_STORE,
      dragItems: {
        get: (k: string) => (k === "grp\0rowA" ? { dy: 24, mark: "bottom" } : undefined),
        subscribe: () => () => {},
      },
      register() {},
      pressed() {},
      guard: <T>(fn: T) => fn,
      scrollToRow() {},
    };

    const restingRow = Row({ depth: 0, active: false, label: "A", onPress() {}, ctx: baseCtx, children: () => null });
    assert.equal(findAll(restingRow, (el) => el.type === "AnimatedView").length, 0, "opacity=1 skips Animated.View");

    revealOpacity = { __animatedValue: 0.4 };
    const fadingRow = Row({ depth: 0, active: false, label: "A", onPress() {}, ctx: baseCtx, children: () => null });
    assert.equal(findAll(fadingRow, (el) => el.type === "AnimatedView").length, 1, "animated opacity mounts Animated.View");

    const dragged = DragItem({ target: { group: "grp", key: "rowA" }, inset: 12, ctx: baseCtx, children: "body" });
    assert.deepEqual(plain(dragged.props.style.transform), [{ translateY: 24 }]);
    assert.equal(dragged.props.style.zIndex, 10);

    const sibling = DragItem({ target: { group: "grp", key: "rowB" }, inset: 12, ctx: baseCtx, children: "body" });
    assert.equal(sibling.props.style.transform, undefined);
    assert.ok(subscribedKeys.includes("grp\0rowA"));
    assert.ok(subscribedKeys.includes("grp\0rowB"));
  });

  test("AgentRow lazy-mounts ArchiveModal and RenameModal only while confirming or editing", () => {
    let archiveConfirming = false;
    let renameEditing = false;
    const { AgentRow } = loadClient<Any>("client/tree/session-rows.tsx", [], {
      modules: {
        "./session-content": sessionContent,
        "../../shared/project-rpc": projectRpc,
        "@getpaseo/plugin/client": {
          useAgent: (_ref: unknown, sel: (a: Any) => Any) =>
            sel({ title: "Session", provider: "claude", status: "idle", requiresAttention: false, attentionReason: null, parentAgent: null, cwd: "/repo" }),
          useWorkspace: (_ref: unknown, sel: (w: Any) => Any) => sel({ kind: "worktree", indicator: "idle", branch: "main", diffStat: null }),
          usePaseo: () => ({}),
          useTranslation: () => ({ t: (k: string) => k }),
        },
        "@getpaseo/plugin/client/ui": { Icon: "Icon", copyText: async () => {}, useToast: () => ({ show() {}, error() {} }) },
        "../archive": {
          ArchiveModal: "ArchiveModal",
          useArchive: (target: Any) => ({ confirming: archiveConfirming, pending: false, target, begin() {}, cancel() {}, confirm() {} }),
        },
        "../rename": {
          RenameModal: "RenameModal",
          renameFallback: () => ({ kind: "folder", name: "repo" }),
          useAgentRename: () => ({ available: true, editing: renameEditing, begin() {} }),
          useCarrierRename: () => ({ available: true, editing: false, begin() {} }),
        },
        "../keyed-store": { useKeyed: (store: Any, key: string) => store.get(key) },
        "../marks": {
          ProviderMark: "ProviderMark",
          StatusMark: "StatusMark",
          WorktreeBadge: "WorktreeBadge",
          WorktreeBar: "WorktreeBar",
          WorktreeBranchText: "WorktreeBranchText",
          WorktreeMark: "WorktreeMark",
          isAgentTurnActive: () => false,
        },
        "../look": { worktreeBadge: () => null, worktreeColor: () => "c1" },
        "./hover-card": { CardDiff: "CardDiff", CardLine: "CardLine", CardTitle: "CardTitle" },
        "./row": {
          ForeignProjectChip: "ForeignProjectChip",
          ProjectName: "ProjectName",
          SUB_LINE: 16,
          SubLine: "SubLine",
          pinnedProject: () => undefined,
          readSelectionModifiers: () => ({}),
          Row: "Row",
          RowCapsule: "RowCapsule",
          HoverActions: "HoverActions",
          levelPinItem: () => ({ id: "level-pin", label: "pinLevel", icon: "Pin", onPress() {} }),
          PinMark: "PinMark",
          titleStyle: () => ({}),
          Glyph: "Glyph",
        },
      },
    });

    const settings = DEFAULT_SIDEBAR_SETTINGS;
    const agentKey = '["h1","ag1"]';
    const ctx: Any = {
      getView: () => ({ active: { agent: null, workspace: null }, navigation: { openAgent() {} } }),
      p: { muted: "m", foreground: "f", background: "bg", accent: "a", accentTint: "at", accentBorder: "ab", success: "s", danger: "d", dangerTint: "dt", warning: "w", warningTint: "wt", running: "r", hover: "h", pressed: "p", guide: "g", worktrees: ["c1"] },
      g: computeGeometry(settings),
      settings,
      agentRefs: new Map([[agentKey, { key: agentKey, id: "ag1", hostId: "h1" }]]),
      workspaceRefs: new Map(),
      projectRefs: new Map(),
      agentWorkspace: new Map(),
      activeRow: EMPTY_KEYED_STORE,
      agentBuckets: EMPTY_KEYED_STORE,
      descendantSummary: EMPTY_KEYED_STORE,
      selectedRows: EMPTY_KEYED_STORE,
      workspaceTerminals: EMPTY_KEYED_STORE,
      worktrees: EMPTY_KEYED_STORE,
      branchesBelow: EMPTY_KEYED_STORE,
      topPinned: EMPTY_KEYED_STORE,
      levelPinned: EMPTY_KEYED_STORE,
      unreadUnder: () => [],
      markRead() {},
      setTopPinned() {},
      toggleSelectRow() {},
      handleRowSelect: () => true,
      setRowDescriptor() {},
      openContextMenu() {},
      openBatchContextMenu() {},
    };
    const node = { kind: "agent" as const, key: agentKey, children: [] };
    const unwrap = (el: Any): Any => {
      let current = el;
      while (current && typeof current.type === "function") current = current.type(current.props);
      return current;
    };

    const idleTree = unwrap(AgentRow({ node, depth: 0, open: false, away: null, lane: null, runningBadge: null, ctx }));
    assert.equal(findAll(idleTree, (el) => el.type === "ArchiveModal").length, 0);
    assert.equal(findAll(idleTree, (el) => el.type === "RenameModal").length, 0);

    archiveConfirming = true;
    renameEditing = true;
    const activeTree = unwrap(AgentRow({ node, depth: 0, open: false, away: null, lane: null, runningBadge: null, ctx }));
    assert.equal(findAll(activeTree, (el) => el.type === "ArchiveModal").length, 1);
    assert.equal(findAll(activeTree, (el) => el.type === "RenameModal").length, 1);
  });
});

describe("9. First-principles mobile performance invariants (#81)", () => {
  test("createKeyedStore and mapKeyedStoreKey notify only listeners for keys whose value actually changed", () => {
    const keyed = loadClient<Any>("client/keyed-store.ts", [], {
      modules: { "../shared/sidebar-perf": sidebarPerf },
    });
    const store = keyed.createKeyedStore(
      new Map([["a", { index: 0, last: 1 }], ["b", { index: 1, last: 1 }], ["pin:x", { index: 0, last: 0 }]]),
      sidebarPerf.sameProjectIndex,
    );
    const mapped = keyed.mapKeyedStoreKey(store, (k: string) => `pin:${k}`);

    let aCalls = 0;
    let bCalls = 0;
    let emptyCalls = 0;
    let mappedXCalls = 0;
    const unsubA = store.subscribe("a", () => { aCalls += 1; });
    const unsubB = store.subscribe("b", () => { bCalls += 1; });
    const unsubEmpty = store.subscribe("", () => { emptyCalls += 1; });
    const unsubMappedX = mapped.subscribe("x", () => { mappedXCalls += 1; });

    // Structurally equal map: 0 notifications.
    store.setMap(new Map([["a", { index: 0, last: 1 }], ["b", { index: 1, last: 1 }], ["pin:x", { index: 0, last: 0 }]]));
    assert.equal(aCalls, 0);
    assert.equal(bCalls, 0);
    assert.equal(emptyCalls, 0);
    assert.equal(mappedXCalls, 0);

    // Only "a" changes: only "a" is notified.
    store.setMap(new Map([["a", { index: 0, last: 2 }], ["b", { index: 1, last: 1 }], ["pin:x", { index: 0, last: 0 }]]));
    assert.equal(aCalls, 1);
    assert.equal(bCalls, 0);
    assert.equal(mappedXCalls, 0);

    // Only "pin:x" changes: mapped listener for "x" fires, others stay silent.
    store.setMap(new Map([["a", { index: 0, last: 2 }], ["b", { index: 1, last: 1 }], ["pin:x", { index: 1, last: 1 }]]));
    assert.equal(aCalls, 1);
    assert.equal(bCalls, 0);
    assert.equal(mappedXCalls, 1);
    assert.deepEqual(plain(mapped.get("x")), { index: 1, last: 1 });

    unsubA();
    unsubB();
    unsubEmpty();
    unsubMappedX();
  });

  test("useSidebarSettingsValues stabilizes remoteSettings identity across fresh Zod-parsed objects", () => {
    const slots: unknown[] = [];
    let idx = 0;
    const depReact = {
      useState<T>(initial: T) {
        const i = idx++;
        if (!(i in slots)) slots[i] = initial;
        return [slots[i] as T, (v: T) => { slots[i] = v; }];
      },
      useRef<T>(initial: T) {
        const i = idx++;
        if (!(i in slots)) slots[i] = { current: initial };
        return slots[i] as { current: T };
      },
      useCallback<T>(fn: T) { idx++; return fn; },
      useMemo<T>(fn: () => T) { idx++; return fn(); },
      useEffect() { idx++; },
    };
    const settingsModule = loadClient<Any>("client/sidebar/use-sidebar-prefs.ts", [], {
      react: depReact,
      modules: {
        "../../shared/sidebar-settings": sidebarSettingsMod,
        "@tanstack/react-query": { useQuery: () => ({ data: undefined }), useQueryClient: () => ({}) },
        "@getpaseo/plugin/client": {
          // Mimic Paseo's useSettings(): fresh values object on every render.
          useSettings: () => ({
            status: "ready",
            revision: "rev-1",
            saving: false,
            values: { ...DEFAULT_SIDEBAR_SETTINGS, hoverActions: [...DEFAULT_SIDEBAR_SETTINGS.hoverActions] },
            save: async () => true,
            reset: async () => true,
          }),
          useRpc: () => async () => ({}),
          useTranslation: () => ({ t: (k: string) => k }),
        },
        "@getpaseo/plugin/client/ui": { useToast: () => ({ show() {}, error() {} }) },
      },
    });

    idx = 0;
    const first = settingsModule.useSidebarSettingsValues();
    idx = 0;
    const second = settingsModule.useSidebarSettingsValues();
    assert.equal(second.settings, first.settings, "settings reference must stay identical when values are equal");
  });

  test("useStablePalette preserves Palette identity when Paseo toPluginTheme returns a new colors wrapper", () => {
    const slots: unknown[] = [];
    let idx = 0;
    const depReact = {
      useRef<T>(initial: T) {
        const i = idx++;
        if (!(i in slots)) slots[i] = { current: initial };
        return slots[i] as { current: T };
      },
    };
    const look = loadClient<Any>("client/look.ts", [], { react: depReact });
    const makeColors = () => ({
      surface0: "#111111",
      surface1: "#1a1a1a",
      surface2: "#242424",
      border: "#333333",
      foreground: "#eeeeee",
      foregroundMuted: "#999999",
      accent: "#3b82f6",
      accentForeground: "#ffffff",
      statusSuccess: "#22c55e",
      statusWarning: "#eab308",
      statusDanger: "#ef4444",
    });

    idx = 0;
    const p1 = look.useStablePalette(makeColors());
    idx = 0;
    const p2 = look.useStablePalette(makeColors());
    assert.equal(p2, p1, "palette reference must stay stable across equal color objects");

    idx = 0;
    const p3 = look.useStablePalette({ ...makeColors(), surface0: "#ffffff" });
    assert.notEqual(p3, p1, "palette must recompute when a color string actually changes");
  });

  test("claimRevealSlot caps concurrent reveal animations per toggle window", () => {
    const reveal = loadClient<Any>("client/tree/reveal.ts", [], {
      modules: {
        "react-native": { Animated: { Value: class {}, timing: () => ({ start() {}, stop() {} }) }, Easing: { out: () => () => 0, cubic: () => 0 }, Platform: { OS: "ios" } },
        "../marks": { useReduceMotion: () => false },
      },
    });
    reveal.markToggle();
    const now = Date.now();
    let granted = 0;
    for (let i = 0; i < 40; i += 1) {
      if (reveal.claimRevealSlot(now)) granted += 1;
    }
    assert.equal(granted, reveal.MAX_CONCURRENT_REVEALS);
  });

  test("AgentRow without ownWorkspace skips useWorkspace and WorkspaceRow without rootAgent skips useAgent", () => {
    let indicator = "running";
    let useWorkspaceCalls = 0;
    let useAgentCalls = 0;
    const { AgentRow, WorkspaceRow } = loadClient<Any>("client/tree/session-rows.tsx", [], {
      modules: {
        "./session-content": sessionContent,
        "../../shared/project-rpc": projectRpc,
        "@getpaseo/plugin/client": {
          useAgent: (_ref: unknown, sel: (a: Any) => Any) => {
            useAgentCalls += 1;
            return sel({ title: "Agent", provider: "claude", status: "idle", requiresAttention: false, attentionReason: null, parentAgent: null, cwd: "/repo" });
          },
          useWorkspace: (_ref: unknown, sel: (w: Any) => Any) => {
            useWorkspaceCalls += 1;
            return sel({ title: "WS", name: "ws", kind: "directory", indicator, branch: "main", directory: "/repo", pinnedAt: null, diffStat: null });
          },
          usePaseo: () => ({}),
          useTranslation: () => ({ t: (k: string) => k }),
        },
        "@getpaseo/plugin/client/ui": { Icon: "Icon", copyText: async () => {}, useToast: () => ({ show() {}, error() {} }) },
        "../workspace-naming": { workspaceCustomTitle: () => null, workspaceRowLabel: () => "Workspace" },
        "../archive": { ArchiveModal: "ArchiveModal", useArchive: () => ({ confirming: false, pending: false, begin() {}, cancel() {}, confirm() {} }) },
        "../rename": { RenameModal: "RenameModal", renameFallback: () => ({ kind: "folder", name: "repo" }), useAgentRename: () => ({ available: true, editing: false, begin() {} }), useCarrierRename: () => ({ available: true, editing: false, begin() {} }) },
        "../keyed-store": { useKeyed: (store: Any, key: string) => store.get(key) },
        "../marks": { ProviderMark: "ProviderMark", StatusMark: "StatusMark", WorktreeBadge: "WorktreeBadge", WorktreeBar: "WorktreeBar", WorktreeBranchText: "WorktreeBranchText", WorktreeMark: "WorktreeMark", isAgentTurnActive: () => false },
        "../look": { worktreeBadge: () => null, worktreeColor: () => "c1" },
        "./hover-card": { CardDiff: "CardDiff", CardLine: "CardLine", CardTitle: "CardTitle" },
        "./row": { ForeignProjectChip: "ForeignProjectChip", ProjectName: "ProjectName", SUB_LINE: 16, SubLine: "SubLine", pinnedProject: () => undefined, readSelectionModifiers: () => ({}), Row: "Row", RowCapsule: "RowCapsule", HoverActions: "HoverActions", levelPinItem: () => ({ id: "level-pin", label: "pinLevel", icon: "Pin", onPress() {} }), PinMark: "PinMark", titleStyle: () => ({}), Glyph: "Glyph" },
      },
    });

    const unwrap = (el: Any): Any => {
      let current = el;
      while (current && typeof current.type === "function") current = current.type(current.props);
      return current;
    };

    const settings = DEFAULT_SIDEBAR_SETTINGS;
    const agentKey = '["h1","ag1"]';
    const wsKey = '["h1","ws1"]';
    const ctx: Any = {
      getView: () => ({ active: { agent: null, workspace: null }, navigation: { openAgent() {}, openWorkspace() {} } }),
      p: { muted: "m", foreground: "f", background: "bg", accent: "a", accentTint: "at", accentBorder: "ab", success: "s", danger: "d", dangerTint: "dt", warning: "w", warningTint: "wt", running: "r", hover: "h", pressed: "p", guide: "g", worktrees: ["c1"] },
      g: computeGeometry(settings),
      settings,
      compact: true,
      agentRefs: new Map([[agentKey, { key: agentKey, id: "ag1", hostId: "h1" }]]),
      workspaceRefs: new Map([[wsKey, { key: wsKey, id: "ws1", hostId: "h1" }]]),
      projectRefs: new Map(),
      agentWorkspace: new Map([[agentKey, wsKey]]),
      activeRow: EMPTY_KEYED_STORE,
      agentBuckets: EMPTY_KEYED_STORE,
      descendantSummary: EMPTY_KEYED_STORE,
      selectedRows: EMPTY_KEYED_STORE,
      workspaceTerminals: EMPTY_KEYED_STORE,
      worktrees: EMPTY_KEYED_STORE,
      branchesBelow: EMPTY_KEYED_STORE,
      topPinned: EMPTY_KEYED_STORE,
      levelPinned: EMPTY_KEYED_STORE,
      unreadUnder: () => [],
      markRead() {},
      setTopPinned() {},
      toggleSelectRow() {},
      handleRowSelect: () => true,
      setRowDescriptor() {},
      openContextMenu() {},
      openBatchContextMenu() {},
      retitleAvailable: () => false,
    };

    // Plain sub-agent row (away=null): calls useAgent, NEVER calls useWorkspace.
    unwrap(AgentRow({ node: { kind: "agent", key: agentKey, ownsWorkspace: false, children: [] }, depth: 1, open: false, away: null, lane: null, runningBadge: null, ctx }));
    assert.equal(useAgentCalls, 1);
    assert.equal(useWorkspaceCalls, 0);

    // Empty workspace row (agentKey=null): calls useWorkspace, NEVER calls useAgent.
    useAgentCalls = 0;
    useWorkspaceCalls = 0;
    unwrap(WorkspaceRow({ node: { kind: "workspace", key: wsKey, agentKey: null, children: [] }, depth: 0, open: false, lane: null, runningBadge: null, ctx }));
    assert.equal(useWorkspaceCalls, 1);
    assert.equal(useAgentCalls, 0);

    const marked: string[] = [];
    let items: Any[] = [];
    ctx.ownHost = "h1";
    ctx.markUnread = (ref: Any) => marked.push(ref.id);
    ctx.openContextMenu = (_title: string, _x: number, _y: number, menu: Any[]) => { items = menu; };
    const workspaceMenu = () => {
      const row = unwrap(WorkspaceRow({ node: { kind: "workspace", key: wsKey, agentKey, children: [] }, depth: 0, open: false, lane: null, runningBadge: null, ctx }));
      findAll(row, (el) => el.type === "Row")[0]!.props.onContextMenu(10, 10);
      return items.find((item) => item.id === "mark-unread");
    };
    assert.equal(workspaceMenu(), undefined);
    indicator = "done";
    workspaceMenu().onPress();
    assert.deepEqual(marked, ["ws1"]);
    ctx.unreadUnder = () => [agentKey];
    assert.equal(workspaceMenu(), undefined);
    assert.ok(items.some((item) => item.id === "mark-read"));
    ctx.unreadUnder = () => [];
    ctx.ownHost = "other";
    assert.equal(workspaceMenu(), undefined);
    indicator = "running";

    // A busy workspace and hidden descendants never replace a session's own mark.
    ctx.descendantSummary = { get: () => ({ totalCount: 2, runningCount: 1, urgentBelow: "running" }) };
    for (const open of [true, false]) {
      for (const own of ["done", "waiting", "running", "needs_input", "failed"]) {
        ctx.agentBuckets = { get: (key: string) => key === agentKey ? own : undefined };
        const props = { open, depth: 0, lane: null, runningBadge: null, ctx };
        for (const row of [
          WorkspaceRow({ ...props, node: { kind: "workspace", key: wsKey, agentKey, children: [] } }),
          AgentRow({ ...props, away: null, node: { kind: "agent", key: agentKey, children: [] } }),
        ]) {
          const body = findAll(unwrap(row), (el) => el.type === "Row")[0]!.props.children(false);
          assert.equal(findAll(body, (el) => typeName(el) === "StatusMark")[0]!.props.bucket, own);
          assert.equal(findAll(body, (el) => typeName(el) === "RowCapsule")[0]!.props.summary.runningCount, 1);
        }
      }
    }
  });

  test("compact mode skips DragItem subscription/ref and Row hover handlers", () => {
    const subscribedKeys: string[] = [];
    const baseReact = createReact();
    const { Row, DragItem, useDragSource } = loadClient<Any>("client/tree/row.tsx", [], {
      react: { ...baseReact.react, useContext: () => ({ group: "grp", key: "rowA" }) },
      modules: {
        "react-native": { Animated: { View: "AnimatedView" }, Pressable: "Pressable", Text: "Text", View: "View" },
        "../keyed-store": {
          useKeyed: (store: Any, key: string) => {
            subscribedKeys.push(key);
            return store.get(key);
          },
        },
        "./reveal": { useReveal: () => 1 },
        "./hover-card": { RowCard: "RowCard", useRowCard: () => ({ ref: { current: null }, open() {}, close() {}, anchor: null }) },
        "../sidebar/context-menu": { ContextMenuArea: "ContextMenuArea" },
        "./context": {
          TrailContext: { Provider: "TrailProvider" },
          DragTargetContext: { Provider: "DragTargetProvider" },
          dragItemKey: (t: { group: string; key: string }) => `${t.group}\0${t.key}`,
        },
      },
    });

    const settings = DEFAULT_SIDEBAR_SETTINGS;
    const compactCtx: Any = {
      p: { foreground: "#fff", muted: "#888", background: "#000", accent: "#09f", accentTint: "#012", accentBorder: "#046", hover: "#111", pressed: "#222", guide: "#333" },
      g: computeGeometry(settings),
      settings,
      compact: true,
      pinnedScope: false,
      selectionActive: false,
      flashing: EMPTY_KEYED_STORE,
      selectedRows: EMPTY_KEYED_STORE,
      dragItems: EMPTY_KEYED_STORE,
      register() {},
      pressed() {},
      guard: <T>(fn: T) => fn,
      scrollToRow() {},
    };

    const dragProps = useDragSource({ group: "grp", key: "rowA" }, compactCtx);
    assert.deepEqual(plain(dragProps), {});

    const dragItemEl = DragItem({ target: { group: "grp", key: "rowA" }, inset: 12, ctx: compactCtx, children: "body" });
    assert.equal(dragItemEl.props.ref, undefined);
    assert.equal(subscribedKeys[0], "", "compact DragItem passes empty key to skip listener registration");

    const rowEl = Row({ depth: 0, active: false, label: "A", onPress() {}, ctx: compactCtx, children: () => null });
    const pressable = findAll(rowEl, (el) => el.type === "Pressable")[0]!;
    assert.equal(pressable.props.onPointerEnter, undefined);
    assert.equal(pressable.props.onPointerLeave, undefined);
  });

  test("fast ISO comparators order timestamps correctly and keep nulls last", () => {
    const items = [
      { id: "n", createdAt: null as string | null },
      { id: "old", createdAt: "2026-12-01T00:00:00.000Z" },
      { id: "new", createdAt: "2026-12-07T12:00:00.000Z" },
    ];
    assert.deepEqual(
      [...items].sort(sidebarPerf.compareCreatedDesc).map((x) => x.id),
      ["new", "old", "n"],
    );
    assert.deepEqual(
      [{ createdAt: "2026-12-07T12:00:00.000Z" }, { createdAt: "2026-12-01T00:00:00.000Z" }]
        .sort(sidebarPerf.compareCreatedAsc)
        .map((x) => x.createdAt),
      ["2026-12-01T00:00:00.000Z", "2026-12-07T12:00:00.000Z"],
    );
    assert.deepEqual(
      [{ displayName: "zeta" }, { displayName: "Alpha" }, { displayName: "beta" }]
        .sort(sidebarPerf.compareDisplayNameAsc)
        .map((x) => x.displayName),
      ["Alpha", "beta", "zeta"],
    );
  });
});

describe("10. Second-pass deep audit invariants (#85)", () => {
  test("useRunning does not invoke per-row providerSubagents.list RPCs", () => {
    let listCalls = 0;
    const baseReact = createReact();
    const { useRunning } = loadClient<Any>("client/tree/running.tsx", [], {
      react: baseReact.react,
      modules: {
        "react-native": { Platform: { OS: "ios" }, Pressable: "Pressable", Text: "Text", View: "View" },
        "@getpaseo/plugin/client": {
          useTranslation: () => ({ t: (k: string) => k }),
          getPaseoClient: () => ({
            agents: {
              ref: () => ({
                providerSubagents: {
                  list: async () => {
                    listCalls += 1;
                    return [];
                  },
                },
              }),
            },
          }),
        },
        "@getpaseo/plugin/client/ui": { Icon: "Icon", copyText: async () => {}, useToast: () => ({ show() {}, error() {} }) },
        "../marks": { StatusMark: "StatusMark" },
        "../running-items": {
          stopBackgroundWork: async () => {},
          useAgentSubagents: () => undefined,
          useBackgroundWork: () => [],
          useSeedSubagents: () => {
            listCalls += 1;
          },
        },
        "../keyed-store": { useKeyed: () => false },
        "../workspace-layout": {},
        "./hover-card": { CardLine: "CardLine", CardTitle: "CardTitle" },
        "./row": { Row: "Row" },
      },
    });
    const ctx: Any = {
      settings: { showRunningItems: true },
      backgroundWorkAgents: EMPTY_KEYED_STORE,
      subagents: { byHost: new Map(), forAgent: () => undefined, subscribe: () => () => {} },
    };
    useRunning({ key: '["h1","a1"]', hostId: "h1", id: "a1" }, ctx);
    assert.equal(listCalls, 0, "useRunning must not fire per-row providerSubagents.list RPCs");
  });

  test("useSyncRemoteHostSubagents skips ownHost and deduplicates per syncEpoch", async () => {
    const listed: string[] = [];
    const seeded: string[] = [];
    const baseReact = createReact();
    const { useSyncRemoteHostSubagents } = loadClient<Any>("client/running-items.ts", [], {
      react: {
        ...baseReact.react,
        useEffect: (fn: () => (() => void) | void) => {
          fn();
        },
      },
      modules: {
        "@getpaseo/plugin/client": {
          useHosts: () => [],
          useRpc: () => async () => ({ done: false, subagents: {} }),
          getPaseoClient: (hostId: string) => ({
            agents: {
              ref: (agentId: string) => ({
                providerSubagents: {
                  list: async () => {
                    listed.push(`${hostId}:${agentId}`);
                    return [];
                  },
                },
              }),
            },
          }),
        },
        "./background-work-store": { backgroundWorkStore: { rememberLiveItems() {} } },
      },
    });
    const subagents: Any = {
      syncEpoch: 1,
      seed(ref: Any) {
        seeded.push(ref.key);
      },
    };
    const candidates = [
      { key: '["own","a1"]', hostId: "own", id: "a1" },
      { key: '["remote","a2"]', hostId: "remote", id: "a2" },
    ];
    const mounted = baseReact.mount(
      (p: Any) => {
        useSyncRemoteHostSubagents(p);
        return null;
      },
      {
        enabled: true,
        ownHost: "own",
        subagents,
        candidates,
        includeFailedKeys: new Set(['["remote","a2"]']),
      },
    );
    await new Promise((r) => setTimeout(r, 10));
    assert.deepEqual(plain(listed), ["remote:a2"]);
    assert.deepEqual(plain(seeded), ['["remote","a2"]']);

    // Re-rendering in the same syncEpoch must NOT re-fetch already seeded remote agents.
    mounted.update({
      enabled: true,
      ownHost: "own",
      subagents,
      candidates,
      includeFailedKeys: new Set(['["remote","a2"]']),
    });
    await new Promise((r) => setTimeout(r, 10));
    assert.deepEqual(plain(listed), ["remote:a2"]);
  });

  test("useBatchController uses passed retitleAvailable without useQuery and batch modals short-circuit when closed", () => {
    let retitleHookCalls = 0;
    let modalHookCalls = 0;
    const baseReact = createReact();
    const { useBatchController, BatchArchiveModal, BatchBroadcastModal } = loadClient<Any>(
      "client/sidebar/batch-actions.tsx",
      [],
      {
        react: {
          ...baseReact.react,
          useState: (init: unknown) => {
            modalHookCalls += 1;
            return baseReact.react.useState(init);
          },
        },
        modules: {
          "react-native": { Pressable: "Pressable", ScrollView: "ScrollView", Text: "Text", View: "View" },
          "@getpaseo/plugin/client": {
            usePaseo: () => ({ workspaces: { ref: () => ({}) }, agents: { ref: () => ({}) } }),
            useTranslation: () => ({ t: (k: string) => k }),
          },
          "@getpaseo/plugin/client/ui": {
            Icon: "Icon",
            Modal: "Modal",
            TextInput: "TextInput",
            copyText: async () => {},
            useToast: () => ({ show() {}, error() {} }),
          },
          "../retitle": {
            useRetitleAvailable: () => {
              retitleHookCalls += 1;
              return () => false;
            },
          },
        },
      },
    );

    // Closed batch modals must return null before invoking any hooks.
    modalHookCalls = 0;
    assert.equal(BatchArchiveModal({ open: false, items: [], onClose() {}, onArchivedKeys() {}, p: {} }), null);
    assert.equal(BatchBroadcastModal({ open: false, items: [], onClose() {}, p: {} }), null);
    assert.equal(modalHookCalls, 0, "closed batch modals must not invoke hooks");

    const ctrl = useBatchController({
      selectedItems: [
        {
          key: "ws1",
          kind: "workspace",
          label: "One",
          workspaceRef: { key: "ws1", hostId: "h1", id: "1" },
          agentRef: null,
          pinned: false,
          canArchive: true,
          worktree: false,
          hasChanges: false,
          archiveTarget: null,
          activeTurn: false,
          copyRefId: "1",
        },
      ],
      retitleAvailable: (hostId: string | null | undefined) => hostId === "h1",
      setTopPinned() {},
      clearSelection() {},
      removeKeys() {},
    });
    assert.equal(retitleHookCalls, 0, "useBatchController must not call useRetitleAvailable()");
    assert.equal(ctrl.retitleItems.length, 1);
  });

  test("per-row rename, project delete, and WorktreeBridge do not call useOwnHost", () => {
    let ownHostCalls = 0;
    const baseReact = createReact();
    const ownHostStub = {
      OWN_HOST_KEY: ["own"],
      useOwnHost: () => {
        ownHostCalls += 1;
        return "h1";
      },
    };
    const { useAgentRename, useCarrierRename } = loadClient<Any>("client/rename.tsx", [], {
      react: baseReact.react,
      modules: {
        "react-native": { Pressable: "Pressable", Text: "Text", View: "View" },
        "@getpaseo/plugin/client": {
          usePaseo: () => ({ workspaces: { ref: () => ({ setTitle: async () => {} }) } }),
          useRpc: () => async () => ({ ok: true }),
          useTranslation: () => ({ t: (k: string) => k }),
        },
        "@getpaseo/plugin/client/ui": { Icon: "Icon", Modal: "Modal", TextInput: "TextInput", useToast: () => ({ show() {}, error() {} }) },
        "./own-host": ownHostStub,
      },
    });
    const { useDeleteProject } = loadClient<Any>("client/hide-project.tsx", [], {
      react: baseReact.react,
      modules: {
        "react-native": { Pressable: "Pressable", Text: "Text", View: "View" },
        "@tanstack/react-query": { useQueryClient: () => ({ getQueryData: () => undefined, setQueryData() {}, invalidateQueries: async () => {} }) },
        "@getpaseo/plugin/client": {
          useAgents: () => [],
          useHosts: () => [],
          useProjects: () => [],
          useRpc: () => async () => ({ ok: true, hiddenProjects: [] }),
          useTranslation: () => ({ t: (k: string) => k }),
        },
        "@getpaseo/plugin/client/ui": { Icon: "Icon", useToast: () => ({ show() {}, error() {} }) },
        "./own-host": ownHostStub,
        "./archive": { ArchiveModal: "ArchiveModal" },
        "./project-order": { PROJECT_ORDER_KEY: ["order"] },
      },
    });

    const aRename = useAgentRename({ key: "a1", hostId: "h1", id: "a1" }, "A", "h1");
    const cRename = useCarrierRename({ key: "w1", hostId: "h1", id: "w1" }, { key: "a1", hostId: "h2", id: "a1" }, "W", "h1");
    const delOwn = useDeleteProject({ key: "p1", hostId: "h1", id: "p1" }, "h1");
    const delRemote = useDeleteProject({ key: "p2", hostId: "h2", id: "p2" }, "h1");

    assert.equal(ownHostCalls, 0, "row/project hooks must reuse passed ownHost instead of calling useOwnHost");
    assert.equal(aRename.available, true);
    assert.equal(cRename.available, true);
    assert.equal(delOwn.available, true);
    assert.equal(delRemote.available, false);
  });

  test("PointerRow and PointedAgentRow skip useWorkspace/useAgent when refs are absent", () => {
    let agentCalls = 0;
    let wsCalls = 0;
    const baseReact = createReact();
    const { PointerRow, PointedAgentRow } = loadClient<Any>("client/tree/project.tsx", [], {
      react: { ...baseReact.react, useContext: () => ({ continues: [], last: true }) },
      modules: {
        "react-native": { Pressable: "Pressable", Text: "Text", View: "View" },
        "@getpaseo/plugin/client": {
          useAgent: () => {
            agentCalls += 1;
            return { title: "A", provider: "claude", status: "idle", requiresAttention: false, attentionReason: null, parentAgent: null, cwd: "/a" };
          },
          useWorkspace: () => {
            wsCalls += 1;
            return { branch: "main", diffStat: null };
          },
          useHosts: () => [],
          useProject: () => ({ displayName: "P", rootPath: "/p" }),
          useTranslation: () => ({ t: (k: string) => k }),
        },
        "@getpaseo/plugin/client/ui": { Icon: "Icon", copyText: async () => {}, useToast: () => ({ show() {}, error() {} }) },
        "../keyed-store": { useKeyed: () => undefined },
        "../marks": { ProviderMark: "ProviderMark", StatusMark: "StatusMark" },
        "../look": { worktreeBadge: () => null },
        "../hide-project": { DeleteProjectModal: "D", HideProjectModal: "H", useDeleteProject: () => ({}), useHideProject: () => ({}) },
        "./hover-card": { CardDiff: "CardDiff", CardLine: "CardLine", CardTitle: "CardTitle" },
        "./session-rows": { CardBranch: "CardBranch", CardProject: "CardProject", CardTerminals: "CardTerminals" },
        "./row": { ProjectName: "ProjectName", DragItem: "DragItem", Row: "Row", titleStyle: () => ({}), Glyph: "Glyph", useDragSource: () => ({}) },
      },
    });
    const unwrap = (el: Any): Any => (el && typeof el.type === "function" ? unwrap(el.type(el.props)) : el);
    const ctx: Any = {
      p: { foreground: "#fff", muted: "#888" },
      agentRefs: new Map(),
      workspaceRefs: new Map(),
      projectRefs: new Map(),
      agentWorkspace: new Map(),
      groupOpen: EMPTY_KEYED_STORE,
      activeRow: EMPTY_KEYED_STORE,
      agentBuckets: EMPTY_KEYED_STORE,
      worktrees: EMPTY_KEYED_STORE,
      reveal() {},
      guard: <T>(fn: T) => fn,
      unreadUnder: () => [],
      markRead() {},
      openContextMenu() {},
    };

    unwrap(PointerRow({ pointer: { key: "ptr", rootProject: "p1", rootKey: "missing_ws", rootAgent: null, agents: [] }, projectKey: "p2", ctx }));
    assert.equal(agentCalls, 0);
    assert.equal(wsCalls, 0);

    unwrap(PointedAgentRow({ agentKey: "a1", rootProject: "p1", rootKey: "r1", ctx }));
    assert.equal(agentCalls, 1);
    assert.equal(wsCalls, 0, "PointedAgentRow without a workspace ref skips useWorkspace");
  });
});

describe("11. Tap-to-switch responsiveness & navigation invariants (#87)", () => {
  test("shouldUseLightweightWorkspaceOpen matches Paseo native openWorkspace on cross-workspace single-agent switches", () => {
    // Empty workspace always uses openWorkspace.
    assert.equal(
      shouldUseLightweightWorkspaceOpen({
        workspaceKey: "ws-b",
        rootAgentKey: null,
        activeWorkspaceKey: "ws-a",
        workspaceAgentCount: 0,
      }),
      true,
    );
    // Cross-workspace switch into a single-agent workspace uses lightweight openWorkspace.
    assert.equal(
      shouldUseLightweightWorkspaceOpen({
        workspaceKey: "ws-b",
        rootAgentKey: "ag-b",
        activeWorkspaceKey: "ws-a",
        workspaceAgentCount: 1,
      }),
      true,
    );
    // Switching within the already-active workspace uses openAgent so root agent tab is focused.
    assert.equal(
      shouldUseLightweightWorkspaceOpen({
        workspaceKey: "ws-a",
        rootAgentKey: "ag-a",
        activeWorkspaceKey: "ws-a",
        workspaceAgentCount: 1,
      }),
      false,
    );
    // Multi-agent workspaces keep openAgent so clicking the workspace row lands on its root agent.
    assert.equal(
      shouldUseLightweightWorkspaceOpen({
        workspaceKey: "ws-b",
        rootAgentKey: "ag-b",
        activeWorkspaceKey: "ws-a",
        workspaceAgentCount: 2,
      }),
      false,
    );
    // Explicit opt-out keeps openAgent.
    assert.equal(
      shouldUseLightweightWorkspaceOpen({
        workspaceKey: "ws-b",
        rootAgentKey: "ag-b",
        activeWorkspaceKey: "ws-a",
        workspaceAgentCount: 1,
        allowLightweight: false,
      }),
      false,
    );
  });

  test("createRowNavigationController paints optimistic highlight & dismisses mobile drawer before rAF navigation, and coalesces rapid taps", async () => {
    const hostMapRef = { current: new Map<string, boolean>([["ag-a", true]]) };
    const activeRowStore = createKeyedStore<boolean>(hostMapRef.current, (a, b) => a === b);
    const notified: string[] = [];
    activeRowStore.subscribe("ag-a", () => notified.push("ag-a"));
    activeRowStore.subscribe("ag-b", () => notified.push("ag-b"));
    activeRowStore.subscribe("ag-c", () => notified.push("ag-c"));
    activeRowStore.subscribe("ag-unrelated", () => notified.push("ag-unrelated"));

    const events: string[] = [];
    let currentView: Any = {
      layout: { compact: true, platform: "ios" },
      active: { workspace: { key: "ws-a", hostId: "h1", id: "wa" }, agent: { key: "ag-a", hostId: "h1", id: "aa" } },
      dismiss: () => events.push("dismiss"),
      navigation: {
        openWorkspace: (ref: Any) => events.push(`openWorkspace:${ref.key}`),
        openAgent: (ref: Any) => events.push(`openAgent:${ref.key}`),
      },
    };

    let nextFrameId = 1;
    const frames = new Map<number, () => void>();
    const controller = createRowNavigationController({
      getView: () => currentView,
      activeRowStore,
      getWorkspaceAgentCount: (wsKey) => (wsKey === "ws-multi" ? 2 : 1),
      getHostActiveMap: () => hostMapRef.current,
      frameScheduler: {
        schedule: (fn) => {
          const id = nextFrameId++;
          frames.set(id, fn);
          return id;
        },
        cancel: (id) => {
          frames.delete(id);
        },
      },
      ttlMs: 30,
    });

    // 1. Tap single-agent workspace B: optimistic highlight + mobile dismiss run synchronously before rAF.
    controller.openWorkspaceRow(
      { kind: "workspace", key: "ws-b", hostId: "h1", id: "wb" },
      { kind: "agent", key: "ag-b", hostId: "h1", id: "ab" },
    );
    assert.equal(activeRowStore.get("ag-a"), undefined);
    assert.equal(activeRowStore.get("ag-b"), true);
    assert.deepEqual(notified, ["ag-a", "ag-b"], "only old and new active rows should be notified");
    assert.deepEqual(events, ["dismiss"], "mobile drawer dismiss starts before navigation frame");

    // 2. Rapid second tap on agent C before frame fires cancels B's queued navigation.
    controller.openAgentRow({ kind: "agent", key: "ag-c", hostId: "h1", id: "ac" });
    assert.equal(frames.size, 1, "rapid tap replaces previous queued navigation frame");
    assert.equal(activeRowStore.get("ag-b"), undefined);
    assert.equal(activeRowStore.get("ag-c"), true);

    // Flush the single surviving frame: only C navigates.
    for (const fn of [...frames.values()]) {
      frames.clear();
      fn();
    }
    assert.deepEqual(events, ["dismiss", "dismiss", "openAgent:ag-c"]);

    // 3. Reconciling host active cancels fallback TTL timer and keeps C active.
    hostMapRef.current = new Map([["ag-c", true]]);
    controller.reconcileHostActive(hostMapRef.current);
    await new Promise((r) => setTimeout(r, 45));
    assert.equal(activeRowStore.get("ag-c"), true);

    // 4. Single-agent cross-workspace tap executes lightweight openWorkspace on frame flush.
    events.length = 0;
    controller.openWorkspaceRow(
      { kind: "workspace", key: "ws-b", hostId: "h1", id: "wb" },
      { kind: "agent", key: "ag-b", hostId: "h1", id: "ab" },
    );
    for (const fn of [...frames.values()]) {
      frames.clear();
      fn();
    }
    assert.deepEqual(events, ["dismiss", "openWorkspace:ws-b"]);

    // 5. If host blocks/ignores navigation, TTL reconciles optimistic highlight back to host active.
    await new Promise((r) => setTimeout(r, 45));
    assert.equal(activeRowStore.get("ag-b"), undefined);
    assert.equal(activeRowStore.get("ag-c"), true);

    // 6. Multi-agent workspace still navigates via openAgent to land on its root agent.
    events.length = 0;
    controller.openWorkspaceRow(
      { kind: "workspace", key: "ws-multi", hostId: "h1", id: "wm" },
      { kind: "agent", key: "ag-m", hostId: "h1", id: "am" },
    );
    for (const fn of [...frames.values()]) {
      frames.clear();
      fn();
    }
    assert.deepEqual(events, ["dismiss", "openAgent:ag-m"]);
    controller.dispose();
  });

  test("shouldCommitSelectionState skips React state commit on plain clicks outside multi-select mode", () => {
    const order = ["r1", "r2", "r3"];
    const click1 = applyRowSelectionClick(EMPTY_SELECTION, "r2", order, {});
    assert.equal(click1.shouldOpen, true);
    assert.equal(click1.next.anchor, "r2");
    assert.equal(shouldCommitSelectionState(EMPTY_SELECTION, click1.next), false);

    // Subsequent Shift+Click using the ref-stored anchor DOES commit selection state.
    const shiftClick = applyRowSelectionClick(click1.next, "r3", order, { shift: true });
    assert.equal(shiftClick.shouldOpen, false);
    assert.equal(shouldCommitSelectionState(click1.next, shiftClick.next), true);
    assert.deepEqual([...shiftClick.next.selected], ["r2", "r3"]);

    // Plain click while rows are selected DOES commit to clear selection.
    const clearClick = applyRowSelectionClick(shiftClick.next, "r1", order, {});
    assert.equal(clearClick.shouldOpen, true);
    assert.equal(shouldCommitSelectionState(shiftClick.next, clearClick.next), true);
    assert.equal(clearClick.next.selected.size, 0);
  });

  test("NestedSidebar defers desktop drag layout measurement until drag grant and defers activePath", () => {
    const src = readFileSync(join(process.cwd(), "client/nested-sidebar.tsx"), "utf8");
    assert.match(src, /useDeferredValue\(view\.active\.workspace\?\.key \?\? null\)/);
    assert.match(src, /useDeferredValue\(view\.active\.agent\?\.key \?\? focusedSubagentParentKey\)/);
    const drag = readFileSync(join(process.cwd(), "client/sidebar/use-sidebar-drag.ts"), "utf8");
    assert.match(drag, /onPanResponderGrant:[\s\S]*?measureGroupRef\.current\(target\.group\)/);
    assert.doesNotMatch(drag, /const pressed = useCallback\([\s\S]{0,160}measureGroup\(/);
  });
});

