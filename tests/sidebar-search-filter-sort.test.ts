import assert from "node:assert/strict";
import { describe, test } from "node:test";
import {
  DEFAULT_SIDEBAR_SETTINGS,
  sidebarSettingsSchema,
} from "../shared/sidebar-settings.ts";
import {
  EMPTY_SIDEBAR_FILTER,
  FILTER_STATUS_BUCKETS,
  activeSidebarFilterCount,
  filterProjectBlocks,
  isSidebarFilterActive,
  projectBlockScore,
  sortProjectBlocksByMode,
  type NodeMeta,
  type SearchProjectMeta,
  type SearchRowMeta,
  type SidebarFilter,
} from "../shared/sidebar-logic.ts";
import type { AgentStatusEntry } from "../shared/sidebar-perf.ts";
import type { ProjectTree, TreeNode } from "../shared/tree.ts";
import { createReact, findAll, loadClient, plain, textOf } from "./helpers/client-sandbox.ts";

type Any = any; // eslint-disable-line @typescript-eslint/no-explicit-any

const ws = (key: string, agentKey: string | null, children: TreeNode[] = []): TreeNode => ({
  kind: "workspace",
  key,
  agentKey,
  children,
});

const ag = (key: string, children: TreeNode[] = []): TreeNode => ({
  kind: "agent",
  key,
  ownsWorkspace: false,
  children,
});

describe("projectSortMode setting and projectBlockScore / sortProjectBlocksByMode", () => {
  test("projectSortMode, searchBarShape, and searchBarSurface defaults and validation", () => {
    assert.equal(DEFAULT_SIDEBAR_SETTINGS.projectSortMode, "manual");
    assert.equal(DEFAULT_SIDEBAR_SETTINGS.searchBarShape, "rounded");
    assert.equal(DEFAULT_SIDEBAR_SETTINGS.searchBarSurface, "normal");
    assert.equal(sidebarSettingsSchema.parse({ projectSortMode: "last_prompt" }).projectSortMode, "last_prompt");
    assert.equal(sidebarSettingsSchema.parse({ projectSortMode: "last_activity" }).projectSortMode, "last_activity");
    assert.equal(sidebarSettingsSchema.parse({ projectSortMode: "manual" }).projectSortMode, "manual");
    assert.equal(sidebarSettingsSchema.parse({ searchBarShape: "pill" }).searchBarShape, "pill");
    assert.equal(sidebarSettingsSchema.parse({ searchBarSurface: "glass" }).searchBarSurface, "glass");
  });

  test("sortProjectBlocksByMode orders by prompt or nested activity and leaves empty projects last", () => {
    const blocks: ProjectTree[] = [
      { projectKey: "empty-a", roots: [] },
      { projectKey: "p-alpha", roots: [ws("w1", "a1", [ag("a1-child")])] },
      { projectKey: "p-beta", roots: [ws("w2", "a2")] },
      { projectKey: "empty-b", roots: [] },
    ];
    const meta = new Map<string, NodeMeta>([
      ["w1", { lastPromptMs: 100, lastActivityMs: 120, createdMs: 50 }],
      ["a1-child", { lastPromptMs: 0, lastActivityMs: 900, createdMs: 80 }],
      ["w2", { lastPromptMs: 500, lastActivityMs: 500, createdMs: 400 }],
    ]);

    assert.deepEqual(
      sortProjectBlocksByMode(blocks, "manual", meta).map((b) => b.projectKey),
      ["empty-a", "p-alpha", "p-beta", "empty-b"],
    );
    assert.deepEqual(
      sortProjectBlocksByMode(blocks, "last_prompt", meta).map((b) => b.projectKey),
      ["p-beta", "p-alpha", "empty-a", "empty-b"],
    );
    assert.equal(projectBlockScore(blocks[1].roots, "last_activity", meta), 900);
    assert.deepEqual(
      sortProjectBlocksByMode(blocks, "last_activity", meta).map((b) => b.projectKey),
      ["p-alpha", "p-beta", "empty-a", "empty-b"],
    );
  });
});

describe("filterProjectBlocks and sidebar filter helpers", () => {
  const blocks: ProjectTree[] = [
    {
      projectKey: "p1",
      roots: [
        ws("w1", "a1", [ag("a1-sub")]),
        ws("w2", "a2"),
      ],
      idle: [ws("w-idle", null)],
      pointers: [
        { key: "ptr:1", rootProject: "p2", rootKey: "w3", rootAgent: "a3", agents: ["a1-sub"] },
      ],
    },
    {
      projectKey: "p2",
      roots: [ws("w3", "a3")],
    },
    {
      projectKey: "p-empty",
      roots: [],
    },
  ];

  const projectMeta = new Map<string, SearchProjectMeta>([
    ["p1", { name: "tree-sidebar", rootPath: "/work/tree-sidebar", hostId: "h1" }],
    ["p2", { name: "auth-gateway", rootPath: "/work/auth-gateway", hostId: "h2" }],
    ["p-empty", { name: "sandbox-empty", rootPath: "/work/sandbox-empty", hostId: "h1" }],
  ]);

  const rowMeta = new Map<string, SearchRowMeta>([
    ["w1", { title: "Provider icon refactor", branch: "feat/icons", provider: "claude" }],
    ["a1-sub", { title: "Check OAuth callback edge cases", branch: "feat/oauth", provider: "gemini" }],
    ["w2", { title: "Scroll performance audit", branch: "main", provider: "codex" }],
    ["w-idle", { title: "Legacy migration draft", branch: "chore/legacy", provider: null }],
    ["w3", { title: "Token refresh race fix", branch: "fix/token", provider: "codex" }],
  ]);

  const agentStatus = new Map<string, AgentStatusEntry>([
    ["a1", { bucket: "attention", activeTurn: false }],
    ["a1-sub", { bucket: "running", activeTurn: true }],
    ["a2", { bucket: "done", activeTurn: false, pendingPermission: true }],
    ["a3", { bucket: "failed", activeTurn: false }],
  ]);

  test("active helpers distinguish free-text query from structured filters", () => {
    assert.equal(isSidebarFilterActive(EMPTY_SIDEBAR_FILTER), false);
    assert.equal(activeSidebarFilterCount(EMPTY_SIDEBAR_FILTER), 0);

    const queryOnly: SidebarFilter = { ...EMPTY_SIDEBAR_FILTER, query: "  oauth " };
    assert.equal(isSidebarFilterActive(queryOnly), true);
    assert.equal(activeSidebarFilterCount(queryOnly), 0);

    const structured: SidebarFilter = {
      query: "",
      statuses: ["running", "failed"],
      providers: ["claude"],
      hostId: "h1",
    };
    assert.equal(isSidebarFilterActive(structured), true);
    assert.equal(activeSidebarFilterCount(structured), 4);
  });

  test("matching a nested child preserves its ancestor without double-counting and hides non-matching siblings", () => {
    const res = filterProjectBlocks(
      blocks,
      { ...EMPTY_SIDEBAR_FILTER, query: "oauth gemini" },
      { projectMeta, rowMeta, agentStatus },
    );
    assert.equal(res.matchedCount, 1);
    assert.equal(res.matchedNodeKeys.has("a1-sub"), true);
    assert.equal(res.matchedNodeKeys.has("w1"), false);
    assert.equal(res.blocks.length, 1);
    assert.equal(res.blocks[0].projectKey, "p1");
    assert.deepEqual(res.blocks[0].roots.map((n) => n.key), ["w1"]);
    assert.deepEqual(res.blocks[0].roots[0].children.map((n) => n.key), ["a1-sub"]);
    assert.equal(res.blocks[0].pointers, undefined);
    assert.equal(res.blocks[0].idle, undefined);
  });

  test("matching an idle row promotes it into roots so it is immediately visible", () => {
    const res = filterProjectBlocks(
      blocks,
      { ...EMPTY_SIDEBAR_FILTER, query: "legacy" },
      { projectMeta, rowMeta, agentStatus },
    );
    assert.equal(res.matchedCount, 1);
    assert.deepEqual(res.blocks.map((b) => b.projectKey), ["p1"]);
    assert.deepEqual(res.blocks[0].roots.map((n) => n.key), ["w-idle"]);
    assert.equal(res.blocks[0].idle, undefined);
  });

  test("status filter includes pending permissions and failures", () => {
    const res = filterProjectBlocks(
      blocks,
      { ...EMPTY_SIDEBAR_FILTER, statuses: ["needs_input", "failed"] },
      { projectMeta, rowMeta, agentStatus },
    );
    assert.equal(res.matchedCount, 2);
    assert.equal(res.matchedNodeKeys.has("w2"), true);
    assert.equal(res.matchedNodeKeys.has("w3"), true);
    assert.deepEqual(res.blocks.map((b) => b.projectKey), ["p1", "p2"]);
  });

  test("an active turn blocked on permission matches only the input filter", () => {
    const pending = new Map(agentStatus);
    pending.set("a1-sub", { bucket: "needs_input", activeTurn: true, pendingPermission: true });
    const filter = (statuses: SidebarFilter["statuses"]) => filterProjectBlocks(
      blocks,
      { ...EMPTY_SIDEBAR_FILTER, statuses },
      { projectMeta, rowMeta, agentStatus: pending },
    );
    assert.equal(filter(["running"]).matchedCount, 0);
    assert.equal(filter(["needs_input"]).matchedNodeKeys.has("a1-sub"), true);
    assert.equal(filter(["running", "needs_input"]).matchedCount, 2);
  });

  test("host and provider filters combine cleanly, and empty projects only match text-only queries", () => {
    const byProviderAndHost = filterProjectBlocks(
      blocks,
      { query: "", statuses: [], providers: ["codex"], hostId: "h2" },
      { projectMeta, rowMeta, agentStatus },
    );
    assert.equal(byProviderAndHost.matchedCount, 1);
    assert.deepEqual(byProviderAndHost.blocks.map((b) => b.projectKey), ["p2"]);

    const emptyTextMatch = filterProjectBlocks(
      blocks,
      { ...EMPTY_SIDEBAR_FILTER, query: "sandbox" },
      { projectMeta, rowMeta, agentStatus },
    );
    assert.deepEqual(emptyTextMatch.blocks.map((b) => b.projectKey), ["p-empty"]);

    const emptyBlockedByStatus = filterProjectBlocks(
      blocks,
      { query: "sandbox", statuses: ["running"], providers: [], hostId: null },
      { projectMeta, rowMeta, agentStatus },
    );
    assert.equal(emptyBlockedByStatus.blocks.length, 0);
  });
});

describe("useSidebarIndex and useSidebarSearchIndex lazy subscription invariants", () => {
  function loadIndexHooks() {
    const calls: { hook: string; where: (item: Any) => boolean }[] = [];
    const { react, mount } = createReact();
    const projects = [{ ref: { key: "p1", hostId: "h1" }, displayName: "Repo One", rootPath: "/work/repo" }];
    const workspaces = [{ ref: { key: "w1", hostId: "h1" }, title: null, name: "main-ws", branch: "main", lastPromptAt: "2026-12-09T01:00:00Z", createdAt: "2026-12-08T00:00:00Z" }];
    const agents = [
      { ref: { key: "a1", hostId: "h1" }, title: "Fix search", provider: "claude", workspace: { key: "w1" }, createdAt: "2026-12-08T00:00:00Z", lastActivityAt: "2026-12-09T02:00:00Z" },
      { ref: { key: "a2", hostId: "h1" }, title: "Audit", provider: "codex", workspace: { key: "w2" }, createdAt: "2026-12-08T00:00:00Z", lastActivityAt: "2026-12-09T03:00:00Z" },
    ];
    const queryCollection = (hook: string, items: Any[]) => (opts: { where?: (x: Any) => boolean; groupBy: (x: Any) => string }) => {
      const where = opts.where ?? (() => true);
      calls.push({ hook, where });
      const grouped = new Map<string, Any[]>();
      for (const item of items) {
        if (!where(item)) continue;
        const k = opts.groupBy(item);
        const list = grouped.get(k);
        if (list) list.push(item.ref);
        else grouped.set(k, [item.ref]);
      }
      return [...grouped.entries()].map(([key, list]) => ({ key, items: list }));
    };

    const mod = loadClient<Any>("client/sidebar/use-sidebar-index.ts", ["useSidebarIndex", "useSidebarSearchIndex"], {
      react,
      modules: {
        "@getpaseo/plugin/client": {
          useProjects: queryCollection("useProjects", projects),
          useWorkspaces: queryCollection("useWorkspaces", workspaces),
          useAgents: queryCollection("useAgents", agents),
        },
        "../../shared/sidebar-logic": {
          parseTimestampMs: (iso: string | null | undefined) => (iso ? Date.parse(iso) || 0 : 0),
        },
        "../../shared/sidebar-perf": {
          quantizeActivityMs: (ms: number) => ms,
        },
        "../workspace-naming": {
          workspaceCustomTitle: (w: { title: string | null; branch: string | null }) =>
            w.title && w.title !== w.branch ? w.title : null,
        },
      },
    });
    return { mod, mount, calls };
  }

  test("useSidebarSearchIndex uses NEVER predicates when idle and activates lazily on demand", () => {
    const { mod, mount, calls } = loadIndexHooks();
    const baseProps = {
      active: false,
      needProviders: false,
      inTree: () => true,
      visibleAgent: () => true,
      rowAgentByWorkspace: new Map([["w1", "a1"]]),
      rowBranches: new Map([["w1", { label: "feat/search" }]]),
      isChatProject: () => false,
      chatTitle: "General",
    };

    const idle = mount((p: Any) => mod.useSidebarSearchIndex(p), baseProps);
    assert.equal(idle.tree().projectMeta.size, 0);
    assert.equal(idle.tree().rowMeta.size, 0);
    assert.deepEqual(plain(idle.tree().availableProviders), []);
    assert.equal(calls.every((c) => c.where({}) === false), true, "idle search index must pass NEVER to every collection query");

    calls.length = 0;
    const providersOnly = mount((p: Any) => mod.useSidebarSearchIndex(p), { ...baseProps, needProviders: true });
    assert.deepEqual(plain(providersOnly.tree().availableProviders), ["claude", "codex"]);
    assert.equal(providersOnly.tree().rowMeta.size, 0);

    const active = mount((p: Any) => mod.useSidebarSearchIndex(p), { ...baseProps, active: true });
    assert.equal(active.tree().projectMeta.get("p1")?.name, "Repo One");
    assert.equal(active.tree().rowMeta.get("w1")?.title, "Fix search");
    assert.equal(active.tree().rowMeta.get("w1")?.branch, "feat/search");
    assert.equal(active.tree().rowMeta.get("w1")?.provider, "claude");
  });

  test("opening stored history does not promote a child in last-activity order", () => {
    const { mod, mount } = loadIndexHooks();
    const original = Date.parse("2026-12-07T08:00:00Z");
    const props = { inTree: () => true, visibleAgent: () => true, sortMode: "last_activity" };
    const state = mount((p: Any) => mod.useSidebarIndex(p), {
      ...props, agentStatus: new Map([["a1", { historySortMs: original }]]),
    });
    assert.equal(state.tree().get("a1").lastActivityMs, original);
    state.update({ ...props, agentStatus: new Map() });
    assert.equal(state.tree().get("a1").lastActivityMs, Date.parse("2026-12-09T02:00:00Z"));
  });

  test("useSidebarIndex subscribes to timestamps when projectSortMode is non-manual even if sortMode is manual", () => {
    const { mod, mount } = loadIndexHooks();
    const idle = mount(
      (p: Any) => mod.useSidebarIndex(p),
      { inTree: () => true, visibleAgent: () => true, sortMode: "manual", projectSortMode: "manual" },
    );
    assert.equal(idle.tree().size, 0);

    const active = mount(
      (p: Any) => mod.useSidebarIndex(p),
      { inTree: () => true, visibleAgent: () => true, sortMode: "manual", projectSortMode: "last_activity" },
    );
    assert.ok(active.tree().get("w1").lastActivityMs > 0);
  });
});

describe("SidebarHeader UI and compact invariants", () => {
  const palette = {
    background: "#17191e",
    foreground: "#e7eaf0",
    muted: "#8b93a3",
    idle: "#676f80",
    guide: "#2a2e38",
    hover: "#22262e",
    pressed: "#2c313c",
    selected: "#223344",
    accent: "#5caaf6",
    accentForeground: "#ffffff",
    accentTint: "#1c2c3d",
    accentTintStrong: "#223a52",
    accentBorder: "#3a6ea5",
    warningTint: "#3a2d18",
    dangerTint: "#3d1e1e",
    running: "#5caaf6",
    warning: "#db932e",
    danger: "#f7796d",
    success: "#35c264",
    worktrees: ["#7aa2f7"],
  };

  function expand(node: Any): Any {
    if (node === null || node === undefined || typeof node !== "object") return node;
    if (Array.isArray(node)) return node.map(expand);
    if (typeof node.type === "function") {
      // Child helper components (`HeaderIconButton`, `SortOptionRow`, `FilterChip`, `ActiveChip`, `HeaderPopover`)
      return expand(node.type(node.props ?? {}));
    }
    if (node.props && "children" in node.props) {
      const ch = typeof node.props.children === "function" ? node.props.children({ pressed: false }) : node.props.children;
      return { ...node, props: { ...node.props, children: expand(ch) } };
    }
    return node;
  }

  function mountHeader(overrides: Record<string, Any> = {}) {
    const { react, mount } = createReact();
    const events: Any[] = [];
    const ModalComp = Object.assign((props: Any) => ({ type: "Modal", props }), {
      Content: (props: Any) => ({ type: "ModalContent", props }),
    });
    const mod = loadClient<Any>(
      "client/sidebar/sidebar-header.tsx",
      ["SidebarHeader", "SidebarFilterEmptyState", "searchBarVisualStyle"],
      {
        react,
        modules: {
          "react-native": {
            Modal: "RNModal",
            Platform: { OS: "web" },
            Pressable: "Pressable",
            ScrollView: "ScrollView",
            Text: "Text",
            View: "View",
          },
          "@getpaseo/plugin/client": {
            useTranslation: () => ({ t: (k: string, opts?: Record<string, unknown>) => (opts?.n !== undefined ? `${k}:${opts.n}` : k) }),
          },
          "@getpaseo/plugin/client/ui": {
            Icon: "Icon",
            Modal: ModalComp,
            TextInput: "TextInput",
          },
          "../../shared/sidebar-logic": {
            FILTER_STATUS_BUCKETS,
            activeSidebarFilterCount,
            isSidebarFilterActive,
          },
          "../look": {
            isDark: (bg: string) => bg.toLowerCase() !== "#ffffff",
            withAlpha: (c: string, a: number) => `${c}@${a}`,
          },
          "../marks": {
            ProviderMark: "ProviderMark",
            StatusGlyph: loadClient("client/marks.tsx", [], {
              modules: { "@getpaseo/plugin/client/ui": { Icon: "Icon" } },
            }).StatusGlyph,
          },
          "./ext-strings": { extText: {} },
        },
      },
    );
    const props: Record<string, Any> = {
      filter: EMPTY_SIDEBAR_FILTER,
      onChangeFilter: (next: Any) => events.push(["filter", next]),
      onClearFilter: () => events.push(["clear"]),
      matchedCount: 0,
      projectSortMode: "manual",
      sortMode: "last_prompt",
      onChangeProjectSort: (m: string) => events.push(["projectSort", m]),
      onChangeSortMode: (m: string) => events.push(["sortMode", m]),
      onStartReorder: () => events.push(["reorder"]),
      availableProviders: ["claude", "codex"],
      hosts: [{ id: "h1", label: "Linux" }, { id: "h2", label: "Mac" }],
      compact: false,
      p: palette,
      g: {
        rowMinHeight: 32,
        rowPaddingY: 5,
        rowGap: 2,
        titleFontSize: 13,
        titleLine: 20,
        projectGapBelow: 2,
        projectBlockGap: 8,
        indentStep: 16,
        maxIndentDepth: 4,
        x0: 16,
        elbowY: 15,
      },
      shape: "rounded",
      surface: "normal",
      onPopoverChange: (p: Any) => events.push(["popover", p]),
      ...overrides,
    };
    const rendered = mount((p: Any) => expand(mod.SidebarHeader(p)), props);
    return { rendered, events, mod, props };
  }

  test("renders rounded search bar by default with separate filter/sort icons, supports pill & glass variants", () => {
    const idle = mountHeader();
    const header = findAll(idle.rendered.tree(), (n) => n.props?.testID === "sidebar-micro-header")[0];
    assert.notEqual(header.props?.style?.position, "sticky");
    const capsule = findAll(idle.rendered.tree(), (n) => n.props?.testID === "sidebar-search-capsule")[0];
    assert.equal(capsule.props?.style?.[1]?.borderRadius, 8);
    const input = findAll(idle.rendered.tree(), (n) => n.props?.testID === "sidebar-search-input")[0];
    assert.equal(input.props?.style?.fontSize, 13);
    assert.equal(findAll(idle.rendered.tree(), (n) => n.props?.testID === "sidebar-filter-button").length, 1);
    assert.equal(findAll(idle.rendered.tree(), (n) => n.props?.testID === "sidebar-sort-button").length, 1);
    assert.equal(findAll(idle.rendered.tree(), (n) => n.props?.testID === "sidebar-active-filter-strip").length, 0);

    const glassPill = mountHeader({ shape: "pill", surface: "glass" });
    const glassHeader = findAll(glassPill.rendered.tree(), (n) => n.props?.testID === "sidebar-micro-header")[0];
    assert.equal(glassHeader.props?.style?.position, "sticky");
    const glassCapsule = findAll(glassPill.rendered.tree(), (n) => n.props?.testID === "sidebar-search-capsule")[0];
    assert.equal(glassCapsule.props?.style?.[1]?.borderRadius, 999);
    assert.match(String(glassCapsule.props?.style?.[1]?.backdropFilter), /blur/);

    const active = mountHeader({
      filter: { query: "auth", statuses: ["running"], providers: ["claude"], hostId: "h1" },
      matchedCount: 3,
      g: {
        rowMinHeight: 36,
        rowPaddingY: 7,
        rowGap: 2,
        titleFontSize: 14,
        titleLine: 20,
        projectGapBelow: 4,
        projectBlockGap: 12,
        indentStep: 22,
        maxIndentDepth: 5,
        x0: 16,
        elbowY: 17,
      },
    });
    const activeHeader = findAll(active.rendered.tree(), (n) => n.props?.testID === "sidebar-micro-header")[0];
    assert.equal(activeHeader.props?.style?.position, "sticky");
    const activeInput = findAll(active.rendered.tree(), (n) => n.props?.testID === "sidebar-search-input")[0];
    assert.equal(activeInput.props?.style?.fontSize, 14);
    const strip = findAll(active.rendered.tree(), (n) => n.props?.testID === "sidebar-active-filter-strip");
    assert.equal(strip.length, 1);
    assert.match(textOf(strip[0]), /filterMatches:3/);

    const clearBtn = findAll(active.rendered.tree(), (n) => n.props?.testID === "sidebar-filter-clear-all")[0];
    clearBtn.props.onPress();
    assert.deepEqual(active.events, [["clear"]]);
  });

  test("waiting chips use the same muted hourglass in the filter picker and active strip", () => {
    const view = mountHeader({ filter: { ...EMPTY_SIDEBAR_FILTER, statuses: ["waiting"] } });
    const hourglasses = () => findAll(view.rendered.tree(), (n) => n.type === "Icon" && n.props.name === "Hourglass");
    assert.equal(hourglasses().length, 1);
    findAll(view.rendered.tree(), (n) => n.props?.testID === "sidebar-filter-button")[0]!.props.onPress();
    assert.equal(hourglasses().length, 2);
    assert.ok(hourglasses().every((mark) => mark.props.color === palette.muted));
  });

  test("opens dedicated filter and sort popovers independently and syncs projectSortMode", () => {
    const view = mountHeader();
    const filterBtn = findAll(view.rendered.tree(), (n) => n.props?.testID === "sidebar-filter-button")[0];
    filterBtn.props.onPress();
    assert.deepEqual(view.events[0], ["popover", "filter"]);
    const checkboxes = findAll(view.rendered.tree(), (n) => n.props?.accessibilityRole === "checkbox");
    assert.ok(checkboxes.length >= 4, "filter popover renders status, provider, and host chips");

    const sortBtn = findAll(view.rendered.tree(), (n) => n.props?.testID === "sidebar-sort-button")[0];
    sortBtn.props.onPress();
    assert.deepEqual(view.events[1], ["popover", "sort"]);

    const radios = findAll(view.rendered.tree(), (n) => n.props?.accessibilityRole === "radio");
    assert.equal(radios.length, 6, "3 project sort options + 3 session sort options");
    radios[2].props.onPress(); // projectSortMode = last_activity
    assert.deepEqual(view.events[2], ["projectSort", "last_activity"]);
  });

  test("subtree focus keeps session sorting and hides controls that change other projects", () => {
    const view = mountHeader({ focused: true, hasProjects: true, onToggleAllProjects() {} });
    findAll(view.rendered.tree(), (n) => n.props?.testID === "sidebar-sort-button")[0]!.props.onPress();
    const menu = view.rendered.tree();
    assert.doesNotMatch(textOf(menu), /sortProjectsGroup|sortReorderProjects|sortCollapseAllProjects/);
    assert.match(textOf(menu), /sortSessionsGroup/);
    const radios = findAll(menu, (n) => n.props?.accessibilityRole === "radio");
    assert.equal(radios.length, 3);
    radios[1]!.props.onPress();
    assert.deepEqual(view.events[1], ["sortMode", "last_activity"]);
  });

  test("disables desktop hover handlers in compact mode", () => {
    const mobile = mountHeader({ compact: true });
    const withHover = findAll(
      mobile.rendered.tree(),
      (n) => typeof n.props?.onPointerEnter === "function" || typeof n.props?.onPointerLeave === "function",
    );
    assert.equal(withHover.length, 0);
  });

  test("sort popover exposes collapse-all / expand-all projects toggle and wires onSearchBlur", () => {
    const toggleCalls: string[] = [];
    const blurs: number[] = [];
    const view = mountHeader({
      hasProjects: true,
      allProjectsCollapsed: false,
      onToggleAllProjects: () => toggleCalls.push("toggle"),
      onSearchBlur: () => blurs.push(1),
    });

    const input = findAll(view.rendered.tree(), (n) => n.props?.testID === "sidebar-search-input")[0];
    input.props.onBlur();
    assert.equal(blurs.length, 1);

    const sortBtn = findAll(view.rendered.tree(), (n) => n.props?.testID === "sidebar-sort-button")[0];
    sortBtn.props.onPress();
    const collapseBtn = findAll(view.rendered.tree(), (n) => n.props?.testID === "sidebar-sort-toggle-all-projects")[0];
    assert.ok(collapseBtn);
    assert.match(textOf(collapseBtn), /sortCollapseAllProjects/);
    collapseBtn.props.onPress();
    assert.deepEqual(toggleCalls, ["toggle"]);

    const collapsedView = mountHeader({
      hasProjects: true,
      allProjectsCollapsed: true,
      onToggleAllProjects: () => toggleCalls.push("expand"),
    });
    findAll(collapsedView.rendered.tree(), (n) => n.props?.testID === "sidebar-sort-button")[0].props.onPress();
    const expandBtn = findAll(collapsedView.rendered.tree(), (n) => n.props?.testID === "sidebar-sort-toggle-all-projects")[0];
    assert.match(textOf(expandBtn), /sortExpandAllProjects/);
  });

  test("updates search TextInput immediately on keystroke, waits for idle pause before searching, and warms index on focus", async () => {
    const focusEvents: boolean[] = [];
    const view = mountHeader({
      onSearchFocusChange: (f: boolean) => focusEvents.push(f),
    });

    const input0 = findAll(view.rendered.tree(), (n) => n.props?.testID === "sidebar-search-input")[0];
    input0.props.onFocus();
    assert.deepEqual(focusEvents, [true]);

    // Typing updates the input immediately without blocking on parent onChangeFilter.
    input0.props.onChangeText("a");
    const input1 = findAll(view.rendered.tree(), (n) => n.props?.testID === "sidebar-search-input")[0];
    assert.equal(input1.props.value, "a", "typed character appears immediately in TextInput");
    assert.equal(view.events.length, 0, "heavy parent filter has not fired synchronously");

    // Rapid second keystroke resets trailing debounce; nothing fires yet at 140ms.
    input1.props.onChangeText("au");
    assert.equal(findAll(view.rendered.tree(), (n) => n.props?.testID === "sidebar-search-input")[0].props.value, "au");
    await new Promise((r) => setTimeout(r, 140));
    assert.equal(view.events.length, 0, "trailing idle debounce waits until user pauses typing");

    // After the idle pause elapses, a single debounced commit runs.
    await new Promise((r) => setTimeout(r, 140));
    assert.equal(view.events.length, 1);
    assert.equal(view.events[0][0], "filter");
    assert.equal(view.events[0][1].query, "au");

    // Clearing via empty string commits immediately without waiting for debounce.
    findAll(view.rendered.tree(), (n) => n.props?.testID === "sidebar-search-input")[0].props.onChangeText("");
    assert.equal(view.events.length, 2);
    assert.equal(view.events[1][1].query, "");
  });

  test("never drops or rolls back fast keystrokes when delayed parent transitions commit, and supports Enter, IME, and external clearToken", async () => {
    const committed: string[] = [];
    const view = mountHeader({
      onCommitQuery: (q: string) => committed.push(q),
    });

    const getInput = () => findAll(view.rendered.tree(), (n) => n.props?.testID === "sidebar-search-input")[0];

    // 1. Type "a" and let the debounce fire while parent filter.query is STILL "" (in-flight startTransition).
    getInput().props.onChangeText("a");
    await new Promise((r) => setTimeout(r, 270));
    assert.deepEqual(committed, ["a"]);

    // 2. Immediately type "ab" and "abc" BEFORE parent commits "a".
    // Previously this hit the lastPropQueryRef mismatch and wiped draftQuery back to "" / "a".
    getInput().props.onChangeText("ab");
    assert.equal(getInput().props.value, "ab");
    getInput().props.onChangeText("abc");
    assert.equal(getInput().props.value, "abc");

    // 3. Stale parent transition for "a" finally commits and re-renders SidebarHeader.
    view.rendered.update({ ...view.props, filter: { ...EMPTY_SIDEBAR_FILTER, query: "a" } });
    assert.equal(getInput().props.value, "abc", "stale parent filter.query must never roll back newer input");

    // 4. Pressing Enter commits "abc" immediately without waiting for the debounce timer.
    getInput().props.onKeyDown({ key: "Enter" });
    assert.deepEqual(committed, ["a", "abc"]);

    // 5. IME composition suppresses intermediate Pinyin searches until compositionEnd.
    getInput().props.onCompositionStart();
    getInput().props.onChangeText("sou");
    await new Promise((r) => setTimeout(r, 270));
    assert.deepEqual(committed, ["a", "abc"], "must not search mid-IME composition");
    getInput().props.onCompositionEnd({ currentTarget: { value: "搜索" } });
    assert.equal(getInput().props.value, "搜索");
    await new Promise((r) => setTimeout(r, 270));
    assert.deepEqual(committed, ["a", "abc", "搜索"]);

    // 6. External clearToken bump resets the input and cancels any pending debounce.
    getInput().props.onChangeText("pending");
    view.rendered.update({ ...view.props, filter: EMPTY_SIDEBAR_FILTER, clearToken: 1 });
    assert.equal(getInput().props.value, "");
    await new Promise((r) => setTimeout(r, 270));
    assert.deepEqual(committed, ["a", "abc", "搜索"], "external clearToken cancelled pending debounce");
  });

  test("keeps search header surface consistent on web when entering search in both light and dark themes", () => {
    const lightPalette = {
      ...palette,
      background: "#ffffff",
      foreground: "#111827",
      muted: "#6b7280",
      guide: "#e5e7eb",
      hover: "#f3f4f6",
      pressed: "#e5e7eb",
      selected: "#e5e7eb",
      accent: "#2563eb",
    };

    for (const [label, p] of [
      ["light", lightPalette],
      ["dark", palette],
    ] as const) {
      for (const surface of ["normal", "glass"] as const) {
        const active = mountHeader({
          p,
          surface,
          filter: { query: "abc", statuses: ["running"], providers: [], hostId: null },
          matchedCount: 2,
        });
        const header = findAll(active.rendered.tree(), (n) => n.props?.testID === "sidebar-micro-header")[0];
        assert.equal(header.props?.style?.position, "sticky", `${label}/${surface} sticks while filtering`);
        assert.equal(
          header.props?.style?.backgroundColor,
          "transparent",
          `${label}/${surface} must not flash an opaque surface0 slab over the sidebar rail`,
        );
        assert.equal(
          header.props?.style?.borderBottomWidth ?? 0,
          0,
          `${label}/${surface} must not inject a hard bottom divider when entering search`,
        );
        assert.equal(
          header.props?.style?.backgroundImage,
          undefined,
          `${label}/${surface} must not paint a surface0 gradient haze over the sidebar rail`,
        );
        if (surface === "normal") {
          assert.match(String(header.props?.style?.backdropFilter), /blur/, `${label}/normal blurs scrolled rows`);
        } else {
          assert.equal(header.props?.style?.backdropFilter, undefined, `${label}/glass keeps floating capsule silhouette`);
        }
      }

      const { mod } = mountHeader({ p });
      const idleNormal = mod.searchBarVisualStyle({ shape: "rounded", surface: "normal", p, hovered: false, focused: false });
      const hoverNormal = mod.searchBarVisualStyle({ shape: "rounded", surface: "normal", p, hovered: true, focused: false });
      const focusNormal = mod.searchBarVisualStyle({ shape: "rounded", surface: "normal", p, hovered: false, focused: true });
      assert.notEqual(idleNormal.capsule.backgroundColor, hoverNormal.capsule.backgroundColor, `${label} idle vs hover differs`);
      assert.notEqual(hoverNormal.capsule.backgroundColor, focusNormal.capsule.backgroundColor, `${label} hover vs focus differs`);
      assert.equal(focusNormal.capsule.borderColor, p.accentBorder, `${label} focused border uses accentBorder`);
    }
  });
});

describe("setProjectsCollapsed bulk collapse/expand helper", async () => {
  const { EMPTY_COLLAPSE_STATE, setProjectsCollapsed } = await import("../shared/sidebar-state.ts");

  test("collapses and expands all given project keys cleanly while preserving unrelated keys", () => {
    const collapsed = setProjectsCollapsed(EMPTY_COLLAPSE_STATE, ["h1:/a", "h1:/b"], true);
    assert.deepEqual(collapsed.collapsedProjects, ["h1:/a", "h1:/b"]);

    const expanded = setProjectsCollapsed({ ...collapsed, collapsedProjects: ["h1:/a", "h1:/b", "other:/c"] }, ["h1:/a", "h1:/b"], false);
    assert.deepEqual(expanded.collapsedProjects, ["other:/c"]);
  });
});

describe("Row ancestor dimming while filtering", () => {
  test("dims unmatched ancestor rows when filtering and restores full opacity for matched or active rows", () => {
    const { react, mount } = createReact();
    const dimmedKeys = new Set(["parent-row"]);
    const filterDimmed = {
      get: (k: string) => (k ? dimmedKeys.has(k) : undefined),
      subscribe: () => () => {},
    };
    const emptyStore = { get: () => undefined, subscribe: () => () => {} };
    const { Row } = loadClient<Any>("client/tree/row.tsx", [], {
      react: { ...react, useContext: (c: Any) => c._default },
      modules: {
        "react-native": {
          Animated: { View: "AnimatedView" },
          Pressable: "Pressable",
          Text: "Text",
          View: "View",
        },
        "@getpaseo/plugin/client": {
          useProject: () => "proj",
          useTranslation: () => ({ t: (k: string) => k }),
        },
        "@getpaseo/plugin/client/ui": { Icon: "Icon" },
        "./reveal": { useReveal: () => 1 },
        "./hover-card": { RowCard: "RowCard", useRowCard: () => ({ ref: () => {}, anchor: null, open() {}, close() {} }) },
        "../look": {
          selectionColors: () => ({ barColor: null, borderColor: "transparent", backgroundColor: "#111" }),
        },
        "../keyed-store": { useKeyed: (store: Any, key: string) => (key ? store.get(key) : undefined) },
        "../sidebar/context-menu": { ContextMenuArea: ({ children }: Any) => children },
        "../sidebar/ext-strings": { extText: {} },
        "./context": {
          TrailContext: { _default: { continues: [], last: true } },
          DragTargetContext: { _default: { group: "p1", key: "parent-row" } },
          dragItemKey: (t: Any) => `${t.group}:${t.key}`,
        },
      },
    });
    const baseCtx: Any = {
      p: { accentBorder: "#09f", accentTint: "#012", pressed: "#222", hover: "#111", guide: "#333", background: "#000", accent: "#09f", muted: "#888" },
      g: { rowMinHeight: 32, rowPaddingY: 5, rowGap: 2, titleLine: 19, elbowY: 14.5, slotX: () => 24, connectorX: () => 16 },
      settings: { selectionStyle: "accent-bar", rowLayout: "quiet" },
      compact: true,
      flashing: emptyStore,
      dragItems: emptyStore,
      filterDimmed,
      filtering: true,
      pinnedScope: false,
      selectionActive: false,
      scrollToRow: () => {},
      guard: (fn: Any) => fn,
      register: () => {},
      pressed: () => {},
    };
    const renderOpacity = (overrides: Record<string, unknown> = {}) => {
      const m = mount(Row, {
        depth: 0,
        active: false,
        label: "Row",
        onPress: () => {},
        ctx: baseCtx,
        children: () => null,
        ...overrides,
      });
      const pressable = findAll(m.tree(), (n) => n.type === "Pressable")[0];
      return pressable.props.style({ pressed: false }).opacity;
    };

    assert.equal(renderOpacity(), 0.58, "unmatched ancestor row is dimmed while filtering");
    assert.equal(renderOpacity({ active: true }), 1, "active row stays full opacity");
    assert.equal(renderOpacity({ ctx: { ...baseCtx, filtering: false } }), 1, "not dimmed when idle");
  });
});
