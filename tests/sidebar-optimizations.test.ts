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
import { createRowNavigationController } from "../client/row-navigation.ts";
import { applyRowSelectionClick, EMPTY_SELECTION, shouldCommitSelectionState } from "../shared/sidebar-selection.ts";
import { clearOwnHostId } from "../server/core/host-id.ts";
import { createLocalDaemonPool, type LocalDaemon } from "../server/core/local-daemon.ts";
import { clearWorktreeCache, getWorktreeInfo } from "../server/core/worktree.ts";
import { registerAgent } from "../server/agent.ts";
import { GENERATED_AT_META_KEY, registerTitleFollow } from "../server/title-follow.ts";
import { createReact, findAll, loadClient, plain, textOf, typeName } from "./helpers/client-sandbox.ts";
import { sessionContent } from "./helpers/session-presentation.ts";
import { buildWorkspaceTree, placeConversationPins } from "../shared/workspace-tree.ts";
import { focusSubtree } from "../shared/subtree-focus.ts";
import { EMPTY_SIDEBAR_FILTER, filterProjectBlocks } from "../shared/sidebar-logic.ts";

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

function renderWorkspaceLinks(targets: readonly string[], ctx: Any, useWorkspace: (ref: Any, selector: Any) => unknown) {
  const { WorkspaceLink } = loadClient("client/tree/workspace-links.tsx", [], {
    modules: {
      "@getpaseo/plugin/client": { useWorkspace, useTranslation: () => ({ t: (key: string) => key }) },
      "../keyed-store": { useKeyed: (store: Any, key: string) => store?.get(key) },
      "../marks": { StatusMark: "StatusMark", ProviderMark: "ProviderMark" },
      "@getpaseo/plugin/client/ui": { Icon: "Icon" },
      "./context": { TrailContext: { Provider: "Trail" } },
      "./row": { Row: "Row", Glyph: "Glyph", ForeignProjectChip: "ForeignProjectChip", titleStyle: () => ({}) },
    },
  });
  return targets.flatMap(key => {
    const reference = ctx.workspaceRefs.get(key);
    return reference ? [WorkspaceLink({ reference, depth: 1, ctx })] : [];
  });
}

describe("3 & 5. chat archive scope, needs_input hover mark, pin order, and workspace links", () => {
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

  test("only the workspace owns worktree cleanup, including when a dispatched chat is focused or pinned", () => {
    const marked: string[][] = [];
    const copied: string[] = [];
    const descriptors = new Map<string, Any>();
    const capturedEffects: Array<() => void> = [];
    const archiveTargets: Any[] = [];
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
      parentAgent: '["h2","parent"]',
      cwd: "/repo-wt-1",
    };
    const wsSnap = {
      kind: "worktree", name: "Worktree", directory: agentSnap.cwd, pinnedAt: null,
      indicator: "idle",
      branch: "feat/sub",
      diffStat: { additions: 12, deletions: 4 },
    };

    const { AgentRow, WorkspaceRow } = loadClient<Any>("client/tree/session-rows.tsx", [], {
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
          copyText: async (text: string) => { copied.push(text); },
          useToast: () => ({ show() {}, error() {} }),
        },
        "../workspace-naming": { workspaceCustomTitle: () => null, workspaceRowLabel: () => wsSnap.name },
        "../archive": {
          ArchiveModal: "ArchiveModal",
          useArchive: (target: Any) => {
            archiveTargets.push(target);
            return { confirming: false, begin() {} };
          },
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
      beginNavigation: () => ({ active: { agent: null, workspace: null }, navigation: { openAgent() {} } }),
      p: palette,
      g: computeGeometry(settings),
      settings,
      canMoveItem: () => false,
      agentRefs: new Map([[agentKey, { key: agentKey, id: "sub1", hostId: "h1" }]]),
      workspaceRefs: new Map([[wsKey, { key: wsKey, id: "ws_sub1", hostId: "h1" }]]),
      projectRefs: new Map(),
      agentWorkspace: new Map([[agentKey, wsKey]]),
      activeRow: storeOf([]),
      activeNodeChild: EMPTY_KEYED_STORE,
      retitleAvailable: () => false,
      times: EMPTY_KEYED_STORE,
      agentBuckets: storeOf([[agentKey, "needs_input"]]),
      descendantSummary: storeOf([]),
      selectedRows: storeOf([]),
      workspaceTerminals: storeOf([[wsKey, { scripts: [], terminals: [{ key: "term" }] }]]),
      worktrees: storeOf([[worktreeKey("h1", "/repo-wt-1"), { kind: "git", worktreePath: "/repo-wt-1", mainWorktreePath: "/repo", isMain: false, branch: "feat/sub", defaultBranch: "main", head: "1234567", detached: false }]]),
      branchesBelow: storeOf([]),
      topPinned: storeOf([[wsKey, true]]),
      mainChats: storeOf([]),
      legacyPins: storeOf([]),
      levelPinned: storeOf([[agentKey, true]]),
      unreadUnder: () => [agentKey],
      markRead: (keys: string[]) => marked.push(keys),
      setPins() {},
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

    const remote = '["h2","ws_sub1"]';
    const peer = '["h1","peer"]';
    const tree = buildWorkspaceTree({
      workspaces: [wsKey, remote], agents: [peer, agentKey, agentSnap.parentAgent],
      workspaceProject: new Map([[wsKey, "local"], [remote, "remote"]]), workspaceParentAgent: new Map(),
      agentWorkspace: new Map([[peer, wsKey], [agentKey, wsKey], [agentSnap.parentAgent, remote]]),
      agentParent: new Map([[agentKey, agentSnap.parentAgent]]),
    });
    const owner = tree.find(block => block.projectKey === "local")!.roots[0]!;
    const source = tree.find(block => block.projectKey === "remote")!.roots[0]!;
    assert.ok(source.kind === "workspace" && source.linkedWorkspaces?.includes(wsKey));
    assert.ok(owner.kind === "workspace" && owner.key === wsKey);
    const pinned = placeConversationPins(tree, new Map([[agentKey, 0]]), ctx.agentWorkspace);
    const filtered = filterProjectBlocks(pinned, { ...EMPTY_SIDEBAR_FILTER, query: "worker" }, {
      projectMeta: new Map(), agentStatus: new Map(),
      rowMeta: new Map([[agentKey, { title: agentSnap.title, provider: agentSnap.provider, branch: null }]]),
    });
    const node = focusSubtree(filtered.blocks, agentKey)[0]!.roots[0]!;
    assert.equal(node.kind, "agent");
    const props = { depth: 0, open: true, lane: null, runningBadge: null, dragTarget: { group: "rows:w:normal", key: "row" }, ctx };
    const render = (row: Any) => {
      for (const eff of capturedEffects.splice(0)) eff();
      const el = findAll(row, (el) => el.type === "Row")[0]!;
      el.props.onLongPress();
      return el;
    };
    const rowEl = render(unwrap(AgentRow({ ...props, node })));
    const desc = plain(descriptors.get(agentKey));
    assert.equal(desc.workspaceRef, null);
    assert.equal(desc.worktree, false);
    assert.equal(desc.hasChanges, false);
    assert.deepEqual(plain(archiveTargets), [{ kind: "agent", ref: ctx.agentRefs.get(agentKey) }]);
    assert.equal(menus[0].items.find((i: Any) => i.id === "archive").label, "archiveChat");
    assert.ok(!menus[0].items.some((i: Any) => i.id === "clean-up-worktree"));
    assert.ok(menus[0].details, "compact long-press receives detail lines");

    assert.equal(typeof rowEl.props.card, "function");
    const action = (id: string) => menus[0].items.find((item: Any) => item.id === id);
    action("mark-read").onPress();
    action("copy-path").onPress();
    action("copy-ref").onPress();
    assert.deepEqual(marked, [[agentKey]]);
    assert.deepEqual(copied, [agentSnap.cwd, "Sub-agent Worker (sub1)"]);

    // Hovering preserves the needs_input StatusMark alongside HoverActions.
    const hoverMarks = findAll(rowEl.props.children(true), (el) => typeName(el) === "StatusMark");
    assert.equal(hoverMarks.length, 1);
    assert.equal(hoverMarks[0]!.props.bucket, "needs_input");

    // A workspace being pinned never turns a conversation pin into a global one.
    assert.equal(rowEl.props.pin.global, false);
    assert.equal(rowEl.props.pin.level, true);
    assert.equal(menus[0].items.find((i: Any) => i.id === "pin").label, "unpinLevel");
    assert.ok(!menus[0].items.some((i: Any) => i.id === "pin-group"));
    const worktreeMarksAtRest = findAll(rowEl.props.children(false), (el) => typeName(el) === "WorktreeMark");
    assert.equal(worktreeMarksAtRest.length, 1);

    render(unwrap(WorkspaceRow({ ...props, node: owner })));
    const workspace = descriptors.get(wsKey);
    assert.equal(workspace.archiveTarget.kind, "workspace");
    assert.equal(workspace.worktree, true);
    assert.equal(workspace.hasChanges, true);
    assert.equal(menus[1].items.find((i: Any) => i.id === "archive").label, "workspaceArchive");

    // A broken parent chain can leave the first chat below another root after cycle cutting.
    const next = '["h1","next"]';
    const cycle = buildWorkspaceTree({
      workspaces: [wsKey], agents: [agentKey, peer, next],
      workspaceProject: new Map([[wsKey, "local"]]), workspaceParentAgent: new Map(),
      agentWorkspace: new Map([[agentKey, wsKey], [peer, wsKey], [next, wsKey]]),
      agentParent: new Map([[agentKey, peer], [peer, next], [next, peer]]),
    });
    const focused = focusSubtree(cycle, agentKey)[0]!.roots[0]!;
    assert.equal(focused.kind, "agent");
    const { Node } = loadClient("client/tree/node.tsx", [], {
      modules: {
        "./session-rows": { AgentRow },
        "../keyed-store": { useKeyed: (store: Any, key: string) => key ? store.get(key) : undefined },
        "./context": { NO_NODES: [], TrailContext: { Provider: "Trail" }, DragTargetContext: { Provider: "Drag" } },
        "./running": { useRunning: () => [], runningFoldKeys: () => ({}) },
        "./terminal-rows": { NO_TERMINAL_ITEMS: [], TerminalRow: "TerminalRow" },
        "../../shared/running-items": { runningOpenByDefault: () => false, capEntries: () => ({ visible: [], hidden: 0 }) },
      },
    });
    const branch = Node({ node: focused, group: "focus", depth: 0, trailContinues: [], trailLast: true,
      ctx: { ...ctx, lanes: EMPTY_KEYED_STORE, focusedSubagentEntry: EMPTY_KEYED_STORE } });
    assert.equal(findAll(branch, el => el.type === "TerminalRow").length, 0);
    const chat = findAll(branch, el => el.type === AgentRow)[0]!;
    render(unwrap(AgentRow(chat.props)));
    assert.equal(descriptors.get(agentKey).workspaceRef, null);
    assert.ok(!menus[2].items.some((i: Any) => i.id === "clean-up-worktree"));
  });

  test("4. ContextMenuHost renders details header on compact layouts and omits it on desktop popovers", () => {
    const { ContextMenuHost } = loadClient<Any>("client/sidebar/context-menu.tsx", [], {
      globals: { innerWidth: 206, innerHeight: 280 },
      modules: {
        "react-native": {
          Modal: "RNModal",
          ScrollView: "ScrollView",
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

    const crowded = ContextMenuHost({
      menu: { ...menu, x: 205, y: 279, items: Array(14).fill(menu.items[0]) },
      compact: false, onClose() {}, p: palette,
    });
    const frame = findAll(crowded, (el) => el.type === "View" && el.props.style?.maxHeight)[0]!;
    const box = frame.props.style;
    assert.ok(box.left >= 8 && box.left + box.width <= 198);
    assert.ok(box.top >= 8 && box.top + box.maxHeight <= 272);
    assert.equal(findAll(frame, (el) => el.type === "ScrollView").length, 1);
  });

  test("5b. A cross-project dispatch opens the linked workspace and its main chat once", () => {
    const workspaceProject = new Map([["source", "p"], ["target", "q"]]);
    const blocks = buildWorkspaceTree({
      workspaces: ["source", "target"], agents: ["parent", "main", "worker"],
      workspaceProject, workspaceParentAgent: new Map([["target", "parent"]]),
      agentWorkspace: new Map([["parent", "source"], ["main", "target"], ["worker", "target"]]),
      agentParent: new Map([["worker", "parent"]]),
    });
    const source = blocks[0]!.roots[0]!;
    assert.ok(source.kind === "workspace" && source.linkedWorkspaces);
    const workspace = { key: "target", hostId: "remote", id: "w" };
    const main = { key: "main", hostId: "remote", id: "a" };
    const jumps: unknown[] = [];
    const ctx = {
      settings: DEFAULT_SIDEBAR_SETTINGS, workspaceProject, p: { muted: "gray" },
      agentProviders: new Map([["parent", "gemini"], ["main", "codex"], ["worker", "claude"]]),
      workspaceActivity: new Map([["target", [{ bucket: "failed", count: 1 }, { bucket: "running", count: 2 }]]]),
      workspaceRefs: new Map([[workspace.key, workspace]]), agentRefs: new Map([[main.key, main]]),
      fullNodes: new Map(blocks.flatMap(block => block.roots.map(node => [node.key, node] as const))),
      openWorkspaceRow: (...args: unknown[]) => jumps.push(args),
    };
    const rows = renderWorkspaceLinks(source.linkedWorkspaces, ctx, (ref, select) => {
      assert.equal(ref, workspace);
      return select({ title: "Worker workspace", name: "fallback" });
    });
    assert.equal(rows.length, 1, "the workspace and agent dispatches share one shortcut");
    const row = rows[0].props;
    assert.equal(row.label, "linkedWorkspace Worker workspace");
    assert.equal(row.singleLine, true);
    const chip = findAll(row.children(false), el => el.type === "ForeignProjectChip")[0]!;
    assert.equal(chip.props.projectKey, "q");
    const mark = findAll(row.children(false), el => el.type === "ProviderMark")[0]!;
    assert.equal(mark.props.provider, "codex");
    assert.equal(mark.props.hostId, "remote");
    assert.equal(findAll(row.children(false), el => el.props.name === "ArrowUpRight").length, 1);
    assert.deepEqual(findAll(row.children(false), el => el.type === "StatusMark").map(el => el.props.bucket), ["failed", "running"]);
    row.onPress();
    ctx.agentRefs.clear();
    row.onPress();
    assert.deepEqual(jumps, [[workspace, main], [workspace, undefined]], "a missing chat falls back to the workspace");

    const link = () => renderWorkspaceLinks([workspace.key], ctx, () => "Worker workspace")[0].props;
    const worker = { ...main, key: "worker", id: "new" };
    ctx.agentRefs.set(worker.key, worker);
    ctx.fullNodes.set(workspace.key, { kind: "workspace", key: workspace.key, agentKey: worker.key, children: [] });
    const single = link();
    assert.equal(findAll(single.children(false), el => el.type === "ProviderMark")[0]!.props.provider, "claude");
    single.onPress();
    assert.deepEqual(jumps.at(-1), [workspace, worker]);
    ctx.fullNodes.delete(workspace.key);
    const fallback = link().children(false);
    assert.equal(findAll(fallback, el => el.type === "ProviderMark").length, 0);
    assert.equal(findAll(fallback, el => el.props.name === "ArrowUpRight").length, 1);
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
    const { react, mount } = createReact();
    const markFn = async () => ({ done: true });
    const toastObj = { show() {}, error() {} };
    const tFn = (k: string) => k;
    const { useMarkRead } = loadClient<Any>("client/mark-read.ts", [], {
      react,
      modules: {
        "@getpaseo/plugin/client": {
          useTranslation: () => ({ t: tFn }),
          useRpc: () => markFn,
        },
        "@getpaseo/plugin/client/ui": {
          useToast: () => toastObj,
        },
        "../shared/mark-read": {
          unreadAgentsIn: (nodes: Any[], unread: Set<string>) => nodes.map((n) => n.key).filter((k) => unread.has(k)),
        },
      },
    });

    const blocks = [{ projectKey: "p1", roots: [{ kind: "agent", key: "a1", children: [] }, { kind: "agent", key: "a2", children: [] }] }];
    const agentRefs = new Map([["a1", { key: "a1", id: "a1", hostId: "h1" }], ["a2", { key: "a2", id: "a2", hostId: "h1" }]]);

    const nodes = new Map(blocks[0]!.roots.map(node => [node.key, node]));
    const hook = mount(() => useMarkRead(nodes, agentRefs, new Set(unreadKeys), blocks), undefined);
    const first = hook.tree();
    assert.deepEqual(plain(first.unreadUnder("a1")), ["a1"]);
    assert.deepEqual(plain(first.unreadInProject("p1")), ["a1"]);

    unreadKeys = ["a2"];
    const second = hook.update(undefined);
    assert.equal(second.unreadUnder, first.unreadUnder);
    assert.equal(second.unreadInProject, first.unreadInProject);
    assert.equal(second.markRead, first.markRead);
    assert.equal(second.markUnread, first.markUnread);
    assert.deepEqual(plain(second.unreadUnder("a1")), []);
    assert.deepEqual(plain(second.unreadInProject("p1")), ["a2"]);
  });

  test("Row skips Animated.View unless revealed and DragItem reads only its own dragItems key", () => {
    const subscribedKeys: string[] = [];
    let reveal: unknown = null;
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
        "./reveal": { useReveal: () => reveal },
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
      selectedRows: EMPTY_KEYED_STORE,
      dragItems: {
        get: (k: string) => (k === "grp\0rowA" ? { dy: 24, mark: "bottom" } : undefined),
        subscribe: () => () => {},
      },
      register() {},
      pressed() {},
      guard: <T>(fn: T) => fn,
    };

    const restingRow = Row({ depth: 0, active: false, label: "A", onPress() {}, ctx: baseCtx, children: () => null });
    assert.equal(findAll(restingRow, (el) => el.type === "AnimatedView").length, 0, "no reveal skips Animated.View");

    reveal = { opacity: { __animatedValue: 0.4 }, translateY: { __animatedValue: -2 } };
    const fadingRow = Row({ depth: 0, active: false, label: "A", onPress() {}, ctx: baseCtx, children: () => null });
    assert.equal(findAll(fadingRow, (el) => el.type === "AnimatedView").length, 1, "a reveal mounts Animated.View");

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
      beginNavigation: () => ({ active: { agent: null, workspace: null }, navigation: { openAgent() {} } }),
      p: { muted: "m", foreground: "f", background: "bg", accent: "a", accentTint: "at", accentBorder: "ab", success: "s", danger: "d", dangerTint: "dt", warning: "w", warningTint: "wt", running: "r", hover: "h", pressed: "p", guide: "g", worktrees: ["c1"] },
      g: computeGeometry(settings),
      settings,
      agentRefs: new Map([[agentKey, { key: agentKey, id: "ag1", hostId: "h1" }]]),
      workspaceRefs: new Map(),
      projectRefs: new Map(),
      agentWorkspace: new Map(),
      activeRow: EMPTY_KEYED_STORE,
      activeNodeChild: EMPTY_KEYED_STORE,
      times: EMPTY_KEYED_STORE,
      agentBuckets: EMPTY_KEYED_STORE,
      descendantSummary: EMPTY_KEYED_STORE,
      selectedRows: EMPTY_KEYED_STORE,
      workspaceTerminals: EMPTY_KEYED_STORE,
      worktrees: EMPTY_KEYED_STORE,
      branchesBelow: EMPTY_KEYED_STORE,
      topPinned: EMPTY_KEYED_STORE,
      mainChats: EMPTY_KEYED_STORE,
      legacyPins: EMPTY_KEYED_STORE,
      levelPinned: EMPTY_KEYED_STORE,
      unreadUnder: () => [],
      markRead() {},
      setPins() {},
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

    const idleTree = unwrap(AgentRow({ node, depth: 0, open: false, lane: null, runningBadge: null, ctx }));
    assert.equal(findAll(idleTree, (el) => el.type === "ArchiveModal").length, 0);
    assert.equal(findAll(idleTree, (el) => el.type === "RenameModal").length, 0);

    archiveConfirming = true;
    renameEditing = true;
    const activeTree = unwrap(AgentRow({ node, depth: 0, open: false, lane: null, runningBadge: null, ctx }));
    assert.equal(findAll(activeTree, (el) => el.type === "ArchiveModal").length, 1);
    assert.equal(findAll(activeTree, (el) => el.type === "RenameModal").length, 1);
  });
});

describe("9. First-principles mobile performance invariants (#81)", () => {
  test("resume keeps the primary chat stable while sibling order and ownership changes propagate", async () => {
    const { react, mount } = createReact();
    const project = { key: "p", hostId: "own" };
    const linked = { key: "linked", hostId: "own" };
    const ws = { key: "ws", hostId: "own" };
    const sorted = ["first", "second", "last"].map((key) => ({ key, hostId: "own" }));
    const other = { key: "another", hostId: "own" };
    const chat = { key: "other-chat", hostId: "own" };
    const workspaceOrder = [ws, other];
    const owners = [{ key: ["linked", "-", "/wt"].join("\u001f"), items: workspaceOrder }];
    const agents = [
      { key: ["ws", "-", "codex", "/wt"].join("\u001f"), items: sorted },
      { key: ["another", "-", "claude", "/wt"].join("\u001f"), items: [chat] },
    ];
    const times = [{ key: "2026-12-11", items: [sorted[2]] }, { key: "2026-12-10", items: sorted.slice(0, 2) }];
    let created = [...times, { key: "2026-12-09", items: [chat] }];
    const { useTreeData } = loadClient<Any>("client/sidebar/use-tree-data.ts", [], {
      react: { ...react, useLayoutEffect: (commit: () => void) => commit() },
      modules: {
        "../../shared/sidebar-perf": sidebarPerf,
        "../../shared/project-rpc": projectRpc,
        "../../shared/tree": await import("../shared/tree.ts"),
        "../../shared/workspace-tree": await import("../shared/workspace-tree.ts"),
        "../tree/context": { ROOT: "-" },
        "@getpaseo/plugin/client": {
          useWorkspaces: (opts: Any) => opts.orderBy ? workspaceOrder : owners,
          useAgents: (opts: Any) => opts.orderBy ? [...sorted, chat] : opts.groupBy({ createdAt: "time", workspace: ws }) === "time"
            ? created : agents,
          useProjects: (opts: Any) => opts.orderBy ? [project, linked] : [{ key: "/repo", items: [project] }, { key: "/wt", items: [linked] }],
        },
      },
    });
    const harness = mount((p: { branch: string; main: string; grouped: boolean }) =>
      useTreeData("own", new Map([[worktreeKey("own", "/wt"), { branch: p.branch, mainWorktreePath: p.main }]]), p.grouped),
      { branch: "work", main: "/repo", grouped: true });
    const initial = harness.tree();
    assert.equal(initial.tree[0].projectKey, "p");
    assert.equal(initial.tree[0].roots[0].primaryAgentKey, "first");
    // A resume moves a chat from the oldest to the newest timestamp across workspaces.
    created = [...times, { key: "2026-12-12", items: [chat] }];
    const resumed = harness.update({ branch: "work", main: "/repo", grouped: true });
    assert.equal(resumed.tree, initial.tree);
    assert.equal(resumed.creationGroups, created, "the sort index still sees the fresh timestamps");
    const next = harness.update({ branch: "another", main: "/repo", grouped: false });
    assert.equal(next.projectAlias, initial.projectAlias);
    assert.equal(next.tree, initial.tree);
    assert.equal(next.creationGroups.length, 0);
    // Resuming the first chat can give it the newest timestamp within its own workspace.
    created = [
      { key: "2026-12-10", items: [sorted[1]!, chat] },
      { key: "2026-12-11", items: [sorted[2]!] },
      { key: "2026-12-12", items: [sorted[0]!] },
    ];
    const local = harness.update({ branch: "another", main: "/repo", grouped: true });
    assert.equal(local.tree, initial.tree);
    assert.equal(local.creationGroups, created);
    created = [{ key: "2026-12-10", items: [sorted[1]!, sorted[0]!, sorted[2]!, chat] }];
    const changed = harness.update({ branch: "another", main: "/repo", grouped: true });
    assert.equal(changed.tree[0].roots[0].primaryAgentKey, "first");
    assert.deepEqual(plain(changed.tree[0].roots[0].children.map((n: Any) => n.key)), ["first", "last", "second"]);
    assert.equal(changed.workspaceProject, initial.workspaceProject);
    const moved = harness.update({ branch: "another", main: "/wt", grouped: false });
    assert.notEqual(moved.projectAlias, next.projectAlias);
    assert.equal(moved.tree[0].projectKey, "linked");
  });

  test("each host retains its own main chat until that root is archived or reparented", async () => {
    const { react, mount } = createReact();
    const ref = (hostId: string, id: string) => ({ hostId, id, key: JSON.stringify([hostId, id]) });
    const local = ref("local", "w"), remote = ref("remote", "w");
    const chat = (workspace: typeof local, id: string, createdAt: string) => ({
      workspace, ref: ref(workspace.hostId, id), provider: workspace === local ? "claude" : "codex", createdAt, cwd: "/work", parentAgent: null as typeof local | null,
    });
    const a = chat(local, "a", "02"), b = chat(local, "b", "02"), c = chat(local, "c", "03");
    const remoteA = chat(remote, "a", "02"), remoteB = chat(remote, "b", "01");
    let agents = [b, a, c, remoteA, remoteB];
    const { useTreeData } = loadClient<Any>("client/sidebar/use-tree-data.ts", [], {
      react: { ...react, useLayoutEffect: (commit: () => void) => commit() },
      modules: {
        "../../shared/sidebar-perf": sidebarPerf,
        "../../shared/project-rpc": projectRpc,
        "../../shared/tree": await import("../shared/tree.ts"),
        "../../shared/workspace-tree": await import("../shared/workspace-tree.ts"),
        "../tree/context": { ROOT: "-" },
        "@getpaseo/plugin/client": {
          useProjects: () => [],
          useWorkspaces: (opts: Any) => opts.orderBy ? [local, remote]
            : [{ key: ["p", "-", "/work"].join("\u001f"), items: [local, remote] }],
          useAgents: (opts: Any) => opts.orderBy ? [...agents].sort(opts.orderBy).map((a) => a.ref)
            : agents.map((a) => ({ key: opts.groupBy(a), items: [a.ref] })),
        },
      },
    });
    const harness = mount(() => useTreeData("local", new Map(), false), null);
    const main = () => harness.tree().tree[0].roots.map((n: Any) => n.primaryAgentKey ?? n.agentKey);
    assert.deepEqual(main(), [a.ref.key, remoteB.ref.key], "equal timestamps use stable ref keys");
    assert.equal(harness.tree().agentProviders.get(a.ref.key), "claude");
    assert.equal(harness.tree().agentProviders.get(remoteA.ref.key), "codex");
    a.createdAt = remoteB.createdAt = "04";
    harness.update(null);
    assert.deepEqual(main(), [a.ref.key, remoteB.ref.key]);
    a.parentAgent = b.ref;
    harness.update(null);
    assert.deepEqual(main(), [b.ref.key, remoteB.ref.key]);
    agents = [a, c, remoteA];
    harness.update(null);
    assert.deepEqual(main(), [c.ref.key, remoteA.ref.key]);
    agents = [b, ...agents];
    harness.update(null);
    assert.deepEqual(main(), [c.ref.key, remoteA.ref.key], "restoring a peer cannot replace the new main chat");
  });

  test("keyed render stores skip unchanged sources and preserve equal entries", () => {
    const { react, mount } = createReact();
    const keyed = loadClient<Any>("client/keyed-store.ts", [], {
      react, modules: { "../shared/sidebar-perf": sidebarPerf },
    });
    let comparisons = 0;
    const eq = (a: { n: number }, b: { n: number }) => { comparisons++; return a.n === b.n; };
    const before = new Map([["one", { n: 1 }], ["two", { n: 2 }]]);
    const after = new Map([["one", { n: 1 }], ["two", { n: 3 }]]);
    const hook = mount((map: typeof before) => keyed.useKeyedStore(map, eq), before);
    const store = hook.tree();
    assert.equal(hook.update(after), store);
    assert.equal(store.get("one"), before.get("one"));
    assert.equal(store.get("two"), after.get("two"));
    assert.equal(comparisons, 2);
    for (let i = 0; i < 200; i++) assert.equal(hook.update(after), store);
    assert.equal(comparisons, 2, "unrelated renders never walk the same input again");
    hook.update(new Map());
    assert.equal(store.get("one"), undefined);
  });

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

  test("AgentRow skips useWorkspace and WorkspaceRow without rootAgent skips useAgent", () => {
    let indicator = "running";
    let confirmingWorkspace = false;
    let useWorkspaceCalls = 0;
    let useAgentCalls = 0;
    const { AgentRow, WorkspaceRow } = loadClient<Any>("client/tree/session-rows.tsx", [], {
      modules: {
        "./session-content": sessionContent,
        "../../shared/project-rpc": projectRpc,
        "@getpaseo/plugin/client": {
          useAgent: (ref: Any, sel: (a: Any) => Any) => {
            useAgentCalls += 1;
            return sel({ title: "Agent", provider: ref?.id === "ag2" ? "codex" : "claude", status: "idle", requiresAttention: false, attentionReason: null, parentAgent: null, cwd: "/repo" });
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
        "../archive": { ArchiveModal: "ArchiveModal", useArchive: (target: Any) => ({ confirming: confirmingWorkspace && target?.kind === "workspace", pending: false, begin() {}, cancel() {}, confirm() {} }) },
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
      beginNavigation: () => ({ active: { agent: null, workspace: null }, navigation: { openAgent() {}, openWorkspace() {} } }),
      p: { muted: "m", foreground: "f", background: "bg", accent: "a", accentTint: "at", accentBorder: "ab", success: "s", danger: "d", dangerTint: "dt", warning: "w", warningTint: "wt", running: "r", hover: "h", pressed: "p", guide: "g", worktrees: ["c1"] },
      g: computeGeometry(settings),
      settings,
      compact: true,
      canMoveItem: () => false,
      agentRefs: new Map([[agentKey, { key: agentKey, id: "ag1", hostId: "h1" }]]),
      workspaceRefs: new Map([[wsKey, { key: wsKey, id: "ws1", hostId: "h1" }]]),
      projectRefs: new Map(),
      agentWorkspace: new Map([[agentKey, wsKey]]),
      activeRow: EMPTY_KEYED_STORE,
      activeNodeChild: EMPTY_KEYED_STORE,
      times: EMPTY_KEYED_STORE,
      agentBuckets: EMPTY_KEYED_STORE,
      descendantSummary: EMPTY_KEYED_STORE,
      selectedRows: EMPTY_KEYED_STORE,
      workspaceTerminals: EMPTY_KEYED_STORE,
      worktrees: EMPTY_KEYED_STORE,
      branchesBelow: EMPTY_KEYED_STORE,
      topPinned: EMPTY_KEYED_STORE,
      mainChats: EMPTY_KEYED_STORE,
      legacyPins: EMPTY_KEYED_STORE,
      levelPinned: EMPTY_KEYED_STORE,
      unreadUnder: () => [],
      markRead() {},
      setPins() {},
      toggleSelectRow() {},
      handleRowSelect: () => true,
      setRowDescriptor() {},
      openContextMenu() {},
      openBatchContextMenu() {},
      retitleAvailable: () => false,
    };

    // Plain sub-agent row: calls useAgent, NEVER calls useWorkspace.
    unwrap(AgentRow({ node: { kind: "agent", key: agentKey, children: [] }, depth: 1, open: false, lane: null, runningBadge: null, ctx }));
    assert.equal(useAgentCalls, 1);
    assert.equal(useWorkspaceCalls, 0);

    // Empty workspace row (agentKey=null): calls useWorkspace, NEVER calls useAgent.
    useAgentCalls = 0;
    useWorkspaceCalls = 0;
    unwrap(WorkspaceRow({ node: { kind: "workspace", key: wsKey, agentKey: null, children: [] }, depth: 0, open: false, lane: null, runningBadge: null, ctx }));
    assert.equal(useWorkspaceCalls, 1);
    assert.equal(useAgentCalls, 0);

    // The header and its detail card follow the primary, even if a different
    // provider's child comes first or the workspace is pinned above projects.
    const renderWorkspace = (node: Any, open: boolean, pinnedScope: boolean) => {
      const row = unwrap(WorkspaceRow({ node, depth: 0, lane: null, runningBadge: null, open,
        ctx: { ...ctx, pinnedScope, ownHost: "another-host" } }));
      const props = findAll(row, el => el.type === "Row")[0]!.props;
      const leading = findAll(props.children(false), el => el.type === "ProviderMark" || el.type === "Glyph")[0]!;
      const card = findAll(props.card(), el => el.type === "CardTitle")[0]!.props.mark;
      return [leading, card];
    };
    const empty = { kind: "workspace", key: wsKey, agentKey: null, children: [] };
    const childKey = '["h1","ag2"]';
    const grouped = { ...empty, primaryAgentKey: agentKey, children: [
      { kind: "agent", key: childKey, children: [] },
      { kind: "agent", key: agentKey, primary: true, children: [] },
    ] };
    ctx.agentRefs.set(childKey, { key: childKey, id: "ag2", hostId: "h1" });
    for (const open of [false, true]) {
      for (const pinnedScope of [false, true]) {
        const calls: number = useAgentCalls;
        for (const mark of renderWorkspace(grouped, open, pinnedScope)) {
          assert.equal(mark.type, "ProviderMark");
          assert.equal(mark.props.provider, "claude");
          assert.equal(mark.props.hostId, "h1");
        }
        assert.equal(useAgentCalls, calls + 1, "reuse the existing primary chat subscription");
      }
    }
    for (const mark of renderWorkspace(empty, false, false)) assert.equal(mark.props.name, "FolderGit2");
    for (const mark of renderWorkspace({ ...grouped, primaryAgentKey: "missing" }, false, false)) {
      assert.equal(mark.props.name, "Layers");
    }

    // A workspace jump and its explicit resume act on different targets. They
    // never inherit the menu or archive scope of the chosen chat.
    const jumps: string[] = [];
    let menu: Any[] = [];
    ctx.openWorkspaceRow = (_ws: Any, agent: Any) => jumps.push(agent?.key ?? "layout");
    ctx.resumeWorkspace = (ws: Any) => jumps.push("resume:" + ws.key);
    ctx.openContextMenu = (_label: string, _x: number, _y: number, items: Any[]) => { menu = items; };
    ctx.setMainChat = (wk: string, key: string | null) => jumps.push(wk + ":" + String(key));
    const props = { open: false, depth: 0, lane: null, runningBadge: null, dragTarget: { group: "rows:w:normal", key: "row" } };
    const rowProps = (row: Any) => findAll(unwrap(row), el => el.type === "Row")[0]!.props;
    const header = (node: Any) => rowProps(WorkspaceRow({ ...props, node, ctx }));
    // The workspace already identifies the main chat's provider and latest activity.
    const main = grouped.children[1]!;
    const stamp = { short: "01:37", full: "2026/12/18 01:37" };
    const mainCtx = {
      ...ctx, activeNodeChild: new Map([[wsKey, agentKey]]), activeRow: new Map([[agentKey, true]]),
      settings: { ...ctx.settings, showSessionTime: true }, times: new Map([[wsKey, stamp], [agentKey, stamp]]),
    };
    const owner = (open: boolean, panelFocused = false) => rowProps(WorkspaceRow({
      ...props, node: grouped, ctx: panelFocused ? { ...mainCtx, activeRow: new Map([[wsKey, true]]) } : mainCtx,
      mainVisible: open, panelFocused, open,
    }));
    const chat = (depth: number, input = mainCtx) => rowProps(AgentRow({ ...props, node: main, ctx: input, depth }));
    const headerBody = owner(true).children(false);
    assert.equal(owner(true).active, false);
    assert.ok(!owner(true).containsFocus, "no second tint behind the expanded workspace");
    assert.equal(owner(false).active, true, "folding restores the active workspace");
    assert.equal(owner(true, true).active, false, "the active panel owns its highlight");
    assert.equal(chat(1).active, true);
    assert.match(textOf(headerBody), /01:37/);
    assert.ok(findAll(headerBody, el => el.type === "RowCapsule")[0]!.props.mainVisible);
    const nested = chat(1).children(false);
    assert.equal(findAll(nested, el => el.props.name === "MessageSquare").length, 1);
    assert.equal(findAll(nested, el => el.type === "ProviderMark").length, 0);
    assert.doesNotMatch(textOf(nested), /01:37/);
    assert.ok(chat(1).hint, "the activity timestamp is still available to accessibility and details");
    for (const independent of [chat(0), chat(1, { ...mainCtx, focusedKey: "other" })]) {
      assert.equal(findAll(independent.children(false), el => el.type === "ProviderMark").length, 1);
      assert.match(textOf(independent.children(false)), /01:37/);
    }
    mainCtx.times.set(wsKey, { short: "02:00", full: "2026/12/18 02:00" });
    assert.match(textOf(chat(1).children(false)), /01:37/, "keep a different chat time");

    header(empty).onPress({});
    header({ ...empty, agentKey }).onPress({});
    const child = grouped.children[0]!;
    const chatRow = () => rowProps(AgentRow({ ...props, node: child, ctx }));
    ctx.agentWorkspace.set(childKey, wsKey);
    chatRow().onContextMenu(20, 40);
    const action = (id: string) => menu.find(item => item.id === id);
    assert.equal(action("move-up"), undefined, "no moves while the band cannot be reordered");
    const moves: unknown[] = [];
    ctx.canMoveItem = (group: string) => group === "rows:w:normal";
    ctx.itemPlace = () => ({ index: 0, last: 2 });
    ctx.moveItem = (...args: unknown[]) => moves.push(args);
    chatRow().onContextMenu(20, 40);
    assert.equal(action("move-up").disabled, true, "the first row cannot move up");
    assert.equal(action("move-down").disabled, false);
    action("move-down").onPress();
    assert.deepEqual(moves, [["rows:w:normal", "row", 1]]);
    ctx.itemPlace = () => ({ index: 0, last: 0 });
    chatRow().onContextMenu(20, 40);
    assert.equal(action("move-down"), undefined, "a band of one row has nowhere to move");
    ctx.canMoveItem = () => false;
    chatRow().onContextMenu(20, 40);
    assert.equal(action("main-chat").label, "setMainChat");
    action("main-chat").onPress();
    ctx.mainChats = new Map([[wsKey, childKey]]);
    chatRow().onLongPress();
    assert.equal(action("main-chat").label, "autoMainChat");
    assert.match(textOf(chatRow().children(false)), /Agent/, "a separately shown main chat keeps its real title");
    const unified = rowProps(WorkspaceRow({ ...props, open: true, node: grouped, mergedMain: agentKey, ctx: mainCtx }));
    assert.equal(unified.active, true);
    const hiddenPanels = { ...mainCtx, settings: { ...mainCtx.settings, showOpenPanels: false } };
    const folds = (node: Any, mergedMain?: string) => findAll(rowProps(WorkspaceRow({
      ...props, node, ctx: hiddenPanels, mergedMain,
    })).children(false), el => el.type === "RowCapsule").length;
    const sole = { ...grouped, children: [main] };
    assert.equal(folds(sole, agentKey), 0, "the only main chat is already on the title");
    const terminal = rowProps(WorkspaceRow({
      ...props, node: sole, ctx: hiddenPanels, mergedMain: agentKey, nested: false, runningBadge: { count: 1, open: true },
    }));
    assert.equal(findAll(terminal.children(false), el => el.type === "RowCapsule")[0]!.props.nested, false);
    assert.equal(folds(sole), 1, "a separately pinned chat still expands");
    assert.equal(folds(grouped, agentKey), 1, "ordinary chat children still expand");
    assert.equal(folds({ ...sole, linkedWorkspaces: ["other"] }, agentKey), 1);
    unified.onContextMenu(20, 40);
    assert.equal(action("archive-chat").label, "archiveChat");
    assert.equal(action("archive").label, "workspaceArchive");
    assert.ok(action("pin-chat"));
    const selected = { ...grouped, primaryAgentKey: childKey };
    const mirror = header(selected);
    mirror.onPress({});
    mirror.onContextMenu(20, 40);
    assert.equal(action("archive").label, "workspaceArchive");
    assert.equal(action("open-main"), undefined);
    action("resume-workspace").onPress();
    action("workspace-main").onPress();
    assert.deepEqual(jumps, ["layout", agentKey, wsKey + ":" + childKey, childKey, "resume:" + wsKey, wsKey + ":null"]);
    ctx.mainChats = EMPTY_KEYED_STORE;

    const marked: string[] = [];
    ctx.ownHost = "h1";
    ctx.markUnread = (ref: Any) => marked.push(ref.id);
    const unreadAction = (node: Any) => {
      header(node).onContextMenu(20, 40);
      return action("mark-unread");
    };
    assert.equal(unreadAction(grouped), undefined, "busy workspace");
    indicator = "done";
    ctx.agentBuckets = new Map([[agentKey, "waiting"]]);
    assert.equal(unreadAction(grouped), undefined, "the main chat is still waiting");
    ctx.agentBuckets = EMPTY_KEYED_STORE;
    unreadAction(grouped).onPress();
    unreadAction({ ...empty, agentKey }).onPress();
    assert.deepEqual(marked, ["ws1", "ws1"]);
    assert.equal(unreadAction(empty), undefined);
    chatRow().onContextMenu(20, 40);
    assert.equal(action("mark-unread"), undefined, "a child chat is not a workspace");
    ctx.unreadUnder = () => [agentKey];
    assert.equal(unreadAction(grouped), undefined);
    assert.ok(action("mark-read"));
    ctx.unreadUnder = () => [];
    ctx.descendantSummary = { get: () => ({ hasActiveDescendants: true }) };
    assert.equal(unreadAction(grouped), undefined);
    ctx.descendantSummary = EMPTY_KEYED_STORE;
    ctx.ownHost = "other";
    assert.equal(unreadAction(grouped), undefined);
    indicator = "running";

    const marks = (node: Any) => findAll(header(node).children(false), el => el.type === "StatusMark").map(el => el.props.bucket);
    assert.deepEqual(marks(grouped), [], "a cold main chat cannot borrow a child's running state");
    assert.deepEqual(marks(empty), ["running"]);
    assert.deepEqual(marks({ ...empty, agentKey }), ["running"]);
    confirmingWorkspace = true;
    ctx.descendantSummary = new Map([[wsKey, { totalCount: 2 }]]);
    ctx.filtering = true;
    ctx.searchSummary = new Map([[wsKey, { totalCount: 1 }]]);
    const modal = findAll(unwrap(WorkspaceRow({ ...props, node: grouped, ctx })), el => el.type === "ArchiveModal")[0]!;
    assert.equal(modal.props.descendants, 2);
    ctx.filtering = false;
    confirmingWorkspace = false;

    // A busy workspace and hidden descendants never replace a session's own mark.
    ctx.descendantSummary = { get: () => ({ totalCount: 2, runningCount: 1 }) };
    for (const open of [true, false]) {
      for (const own of ["done", "waiting", "running", "needs_input", "failed", "attention"]) {
        ctx.agentBuckets = { get: (key: string) => key === agentKey ? own : undefined };
        const props = { open, depth: 0, lane: null, runningBadge: null, ctx, dragTarget: { group: "rows:w:normal", key: "row" } };
        for (const row of [
          WorkspaceRow({ ...props, node: grouped, mergedMain: agentKey }),
          WorkspaceRow({ ...props, node: { ...grouped, multipleRoots: true } }),
          WorkspaceRow({ ...props, node: grouped, ctx: { ...ctx, pinnedScope: true } }),
          WorkspaceRow({ ...props, node: { ...grouped, children: [main] } }),
          WorkspaceRow({ ...props, node: { kind: "workspace", key: wsKey, agentKey, children: [] } }),
          AgentRow({ ...props, node: { kind: "agent", key: agentKey, children: [] } }),
        ]) {
          const content = rowProps(row).children;
          const body = content(false);
          if (own === "needs_input" || own === "failed") {
            const hovered = findAll(content(true), el => ["HoverActions", "StatusMark", "RowCapsule"].includes(typeName(el)));
            assert.deepEqual(hovered.map(typeName), ["HoverActions", "StatusMark", "RowCapsule"]);
            assert.equal(hovered[1]!.props.bucket, own);
          }
          const marks = findAll(body, (el) => typeName(el) === "StatusMark");
          if (own === "done") assert.equal(marks.length, 0, "idle rows leave the status slot empty");
          else assert.equal(marks[0]!.props.bucket, own);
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
        "./reveal": { useReveal: () => null },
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
      selectedRows: EMPTY_KEYED_STORE,
      dragItems: EMPTY_KEYED_STORE,
      register() {},
      pressed() {},
      guard: <T>(fn: T) => fn,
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

  test("useSyncHostSubagents batches by host and deduplicates each host independently on reconnect", async () => {
    const listed: string[] = [];
    const seeded: string[] = [];
    const baseReact = createReact();
    const { useSyncHostSubagents } = loadClient<Any>("client/running-items.ts", [], {
      react: { ...baseReact.react, useEffect: (fn: () => unknown) => { fn(); } },
      modules: {
        "@getpaseo/plugin/client": {
          useRpc: () => async ({ hostId, parentAgentIds }: Any) => {
            listed.push(hostId + ":" + parentAgentIds.join(","));
            return { done: true, subagents: {} };
          },
        },
      },
    });
    const subagents = {
      byHost: new Map(),
      syncEpoch: new Map([["own", 1], ["remote", 1]]),
      seedHostBatch(hostId: string) { seeded.push(hostId); },
    };
    const candidates = new Map([["own", new Set(["a"])], ["remote", new Set(["a", "b"])]]);
    const mounted = baseReact.mount(
      (p: Any) => useSyncHostSubagents(true, p, candidates),
      subagents,
    );
    mounted.update(subagents);
    await new Promise((r) => setImmediate(r));
    assert.deepEqual(listed, ["own:a", "remote:a,b"]);
    assert.deepEqual(seeded, ["own", "remote"]);
    subagents.syncEpoch.set("remote", 2);
    mounted.update(subagents);
    await new Promise((r) => setImmediate(r));
    assert.deepEqual(listed, ["own:a", "remote:a,b", "remote:a,b"]);
    assert.deepEqual(seeded, ["own", "remote", "remote"]);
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
      setPins() {},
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

  test("workspace links skip missing refs and do not render unavailable snapshots", () => {
    const workspace = { key: "known", id: "w", hostId: "h" };
    const ctx = {
      settings: DEFAULT_SIDEBAR_SETTINGS, workspaceProject: new Map(),
      workspaceRefs: new Map([[workspace.key, workspace]]),
    };
    const calls: unknown[] = [];
    const rows = renderWorkspaceLinks(["missing", workspace.key], ctx, ref => {
      calls.push(ref);
      return null;
    });
    assert.deepEqual(calls, [workspace]);
    assert.deepEqual(rows, [null]);
  });
});

describe("11. Tap-to-switch responsiveness & navigation invariants (#87)", () => {
  test("a workspace without a main chat keeps its existing tab, including on a remote host", () => {
    const events: string[] = [];
    const workspace = { kind: "workspace" as const, key: "ws", hostId: "remote", id: "w" };
    const agent = { kind: "agent" as const, key: "chat", hostId: "remote", id: "a" };
    const host = new Map([["chat", true]]);
    const activeRowStore = createKeyedStore<boolean>(host);
    const view: Any = {
      layout: { compact: false },
      active: { workspace, agent },
      navigation: {
        openAgent: (ref: Any) => events.push("agent:" + ref.id),
        openWorkspace: (ref: Any) => events.push("workspace:" + ref.id),
      },
    };
    const nav = createRowNavigationController({ getView: () => view, activeRowStore, getHostActiveMap: () => host, frameScheduler: null });
    nav.openWorkspaceRow(workspace);
    assert.equal(activeRowStore.get("chat"), true);
    view.active.agent = null; // File or terminal.
    nav.openWorkspaceRow(workspace);
    nav.openAgentRow(agent);
    assert.deepEqual(events, ["workspace:w", "workspace:w", "agent:a"]);
    nav.dispose();
  });

  test("compact navigation yields to the drawer and only commits the last tap", (t) => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const hostMapRef = { current: new Map<string, boolean>([["ag-a", true]]) };
    const activeRowStore = createKeyedStore<boolean>(hostMapRef.current, (a, b) => a === b);
    const notified: string[] = [];
    activeRowStore.subscribe("ag-a", () => notified.push("ag-a"));
    activeRowStore.subscribe("ws-b", () => notified.push("ws-b"));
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

    const frame = () => {
      assert.equal(frames.size, 1);
      const [run] = frames.values();
      frames.clear();
      run!();
    };
    const flushMobile = () => {
      const before = [...events];
      frame();
      frame();
      assert.deepEqual(events, before, "the paint callbacks must stay free of navigation");
      t.mock.timers.tick(0);
    };

    // 1. Tap single-agent workspace B: optimistic highlight + mobile dismiss run synchronously before rAF.
    controller.openWorkspaceRow(
      { kind: "workspace", key: "ws-b", hostId: "h1", id: "wb" },
    );
    assert.equal(activeRowStore.get("ag-a"), undefined);
    assert.equal(activeRowStore.get("ws-b"), true);
    assert.deepEqual(notified, ["ag-a", "ws-b"], "only old and new active rows should be notified");
    assert.deepEqual(events, ["dismiss"], "mobile drawer dismiss starts before navigation frame");

    // 2. Rapid second tap on agent C before frame fires cancels B's queued navigation.
    controller.openAgentRow({ kind: "agent", key: "ag-c", hostId: "h1", id: "ac" });
    assert.equal(frames.size, 1, "rapid tap replaces previous queued navigation frame");
    assert.equal(activeRowStore.get("ws-b"), undefined);
    assert.equal(activeRowStore.get("ag-c"), true);

    // Only C navigates.
    flushMobile();
    assert.deepEqual(events, ["dismiss", "dismiss", "openAgent:ag-c"]);

    // 3. Reconciling host active cancels fallback TTL timer and keeps C active.
    hostMapRef.current = new Map([["ag-c", true]]);
    controller.reconcileHostActive(hostMapRef.current);
    t.mock.timers.tick(45);
    assert.equal(activeRowStore.get("ag-c"), true);

    // 4. The same scheduler applies to a single-chat workspace.
    events.length = 0;
    controller.openWorkspaceRow(
      { kind: "workspace", key: "ws-b", hostId: "h1", id: "wb" },
    );
    flushMobile();
    assert.deepEqual(events, ["dismiss", "openWorkspace:ws-b"]);

    // 5. If host blocks/ignores navigation, TTL reconciles optimistic highlight back to host active.
    t.mock.timers.tick(45);
    assert.equal(activeRowStore.get("ws-b"), undefined);
    assert.equal(activeRowStore.get("ag-c"), true);

    // 6. Opening a multi-agent workspace also preserves its current tab.
    events.length = 0;
    controller.openWorkspaceRow(
      { kind: "workspace", key: "ws-multi", hostId: "h1", id: "wm" },
    );
    flushMobile();
    assert.deepEqual(events, ["dismiss", "openWorkspace:ws-multi"]);

    // Replace a target between frames, then replace the already queued task.
    const row = (key: string) => controller.openWorkspaceRow({ kind: "workspace", key, id: key, hostId: "h1" });
    events.length = 0;
    row("first");
    frame();
    row("second");
    frame();
    frame();
    row("third");
    flushMobile();
    assert.deepEqual(events, ["dismiss", "dismiss", "dismiss", "openWorkspace:third"]);

    // A direct navigation from a different kind of row supersedes a queued tap.
    events.length = 0;
    row("local");
    frame();
    controller.beginNavigation().navigation.openAgent({ kind: "agent", key: "remote-parent", id: "p", hostId: "remote" });
    assert.equal(frames.size, 0);
    assert.equal(activeRowStore.get("local"), undefined);
    t.mock.timers.tick(45);
    assert.deepEqual(events, ["dismiss", "openAgent:remote-parent"]);

    events.length = 0;
    row("disposed");
    frame();
    frame();
    controller.dispose();
    t.mock.timers.tick(100);
    assert.deepEqual(events, ["dismiss"]);

    currentView = { ...currentView, layout: { compact: false } };
    events.length = 0;
    row("desktop");
    frame();
    assert.deepEqual(events, ["openWorkspace:desktop"]);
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
    assert.match(src, /useDeferredValue\(activeAgentKey \?\? focusedSubagentParentKey\)/);
    const drag = readFileSync(join(process.cwd(), "client/sidebar/use-sidebar-drag.ts"), "utf8");
    assert.match(drag, /onPanResponderGrant:[\s\S]*?measureGroupRef\.current\(target\.group\)/);
    assert.doesNotMatch(drag, /const pressed = useCallback\([\s\S]{0,160}measureGroup\(/);
  });
});

