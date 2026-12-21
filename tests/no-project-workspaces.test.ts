import assert from "node:assert/strict";
import { test } from "node:test";
import { createKeyedStore, type KeyedStore } from "../client/keyed-store.ts";
import { sidebarText } from "../client/sidebar-strings.ts";
import { extText } from "../client/sidebar/ext-strings.ts";
import { chatText } from "../client/chat-strings.ts";
import * as trees from "../shared/tree.ts";
import { createReact, findAll, loadClient, plain, textOf, typeName, type El } from "./helpers/client-sandbox.ts";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;

const translate = (table: { resources: { en: Record<string, string> } }) => ({
  t: (key: string, args?: Record<string, unknown>) =>
    (table.resources.en[key] ?? key).replace(/\{\{(\w+)\}\}/g, (_, k) => String(args?.[k] ?? "")),
});

test("ProjectBlock renders a synthetic NoProjectRow for project-less workspaces with appropriate menu actions", () => {
  const { react, mount } = createReact();
  const toggled: string[] = [];
  const menus: Array<{ title: string; items: Array<{ id: string; label: string }> }> = [];
  const projectKey = trees.noProjectKey("srv_1");
  const openStore = createKeyedStore<boolean>(new Map([[projectKey, false]]));
  const activityStore = createKeyedStore<readonly { status: string; count: number }[]>(
    new Map([[projectKey, [{ status: "running", count: 1 }]]]),
  );
  const activeProjectStore = createKeyedStore<boolean>(new Map([[projectKey, true]]));
  const emptyStore = createKeyedStore<Any>(new Map());

  const { ProjectBlock, NoProjectRow } = loadClient<Any>("client/tree/project.tsx", ["ProjectBlock", "NoProjectRow"], {
    react: { ...react, useContext: () => null },
    modules: {
      "@getpaseo/plugin/client": {
        useProject: () => null,
        useTranslation: translate,
      },
      "@getpaseo/plugin/client/ui": {
        Icon: "Icon",
        ProjectIcon: "ProjectIcon",
        copyText: async () => {},
        useToast: () => ({ show() {}, error() {} }),
      },
      "../../shared/tree": trees,
      "../marks": { WorkspaceActivityMark: "WorkspaceActivityMark" },
      "../chat-strings": { chatText },
      "../hide-project": {
        DeleteProjectModal: "DeleteProjectModal",
        HideProjectModal: "HideProjectModal",
        useDeleteProject: () => ({ available: false, begin() {} }),
        useHideProject: () => ({ confirming: false, begin() {} }),
      },
      "../sidebar-strings": { sidebarText },
      "../keyed-store": {
        useKeyed: <T>(store: KeyedStore<T>, key: string) => (key ? store.get(key) : undefined),
      },
      "../sidebar/context-menu": { ContextMenuArea: "ContextMenuArea" },
      "../sidebar/ext-strings": { extText },
      "./context": {
        EMPTY_LAST_TRAIL: { continues: [], last: true },
        EMPTY_MID_TRAIL: { continues: [], last: false },
        IDLE_CONTINUES: [false],
        NO_NODES: [],
        TrailContext: { Provider: "TrailProvider" },
        DragTargetContext: { Provider: "DragTargetProvider" },
      },
      "./row": {
        DragItem: "DragItem",
        Row: "Row",
        titleStyle: () => ({}),
        FoldGlyph: "FoldGlyph",
        Glyph: "Glyph",
        HoverButton: "HoverButton",
        useDragSource: () => ({}),
        useRowHover: () => ({ hovered: false, onPointerEnter() {}, onPointerLeave() {} }),
      },
      "./batch-row": { SessionBatchRow: "SessionBatchRow" },
      "./node": { Node: "Node" },
      "./section-heading": {
        headingIconSize: () => 14,
        SectionHeading: ({ label }: { label: string }) => ({ type: "Text", props: { children: label } }),
      },
    },
  });

  const ctx = {
    projectRefs: new Map(),
    projectOpen: openStore,
    projectActivity: activityStore,
    activeWorkspaceProject: activeProjectStore,
    activeProjectRoot: emptyStore,
    runningProjectRoots: emptyStore,
    projectPartitions: emptyStore,
    groupCaps: emptyStore,
    groupOpen: emptyStore,
    projectIndex: createKeyedStore(new Map([[projectKey, { index: 0, last: 1 }]])),
    p: { foreground: "#fff", muted: "#888", guide: "#333", hover: "#222", pressed: "#111" },
    g: { rowMinHeight: 28, rowPaddingY: 4, x0: 14, projectGapBelow: 2, projectBlockGap: 8 },
    settings: { showProjectIcons: true, keepActiveVisibleWhenCollapsed: false, keepRunningVisibleWhenCollapsed: false },
    compact: false,
    canDragProjects: true,
    isChatProject: () => false,
    hostLabel: (id: string) => (id === "srv_1" ? "Workstation" : null),
    projectsGroup: () => "projects:srv_1",
    rootGroup: () => "project:[\"srv_1\",\"\"]",
    toggleProject: (key: string) => toggled.push(key),
    unreadInProject: () => ["a1"],
    markRead() {},
    moveProject() {},
    startReorder() {},
    guard: <T extends (...args: Any[]) => Any>(fn: T) => fn,
    openContextMenu: (title: string, _x: number, _y: number, items: Array<{ id: string; label: string }>) => {
      menus.push({ title, items });
    },
  };

  const blockTree = mount(
    () => ProjectBlock({
      project: { projectKey, roots: [{ kind: "workspace", key: "w1", agentKey: "a1", children: [] }] },
      ctx,
    }),
    null,
  ).tree() as El;

  const headerEl = findAll(blockTree, (el) => el.type === NoProjectRow)[0];
  assert.ok(headerEl, "ProjectBlock should render NoProjectRow for synthetic no-project keys");
  assert.equal(headerEl.props.projectKey, projectKey);
  assert.equal(headerEl.props.hostId, "srv_1");
  assert.equal(headerEl.props.open, false);

  const tree = mount(() => NoProjectRow(headerEl.props), null).tree() as El;
  const headingEl = findAll(tree, (el) => typeof el.type === "function")[0];
  assert.ok(headingEl);
  assert.equal(headingEl.props.label, "No project");
  assert.equal(findAll(tree, (el) => typeName(el) === "WorkspaceActivityMark").length, 1);

  const pressable = findAll(tree, (el) => typeName(el) === "Pressable")[0]!;
  assert.equal(pressable.props.accessibilityLabel, "No project · Workstation");
  assert.deepEqual(plain(pressable.props.accessibilityState), { selected: true });
  pressable.props.onPress();
  assert.deepEqual(toggled, [projectKey]);

  const menuArea = findAll(tree, (el) => typeName(el) === "ContextMenuArea")[0]!;
  menuArea.props.onContextMenu(10, 20);
  assert.equal(menus.length, 1);
  assert.equal(menus[0]!.title, "No project · Workstation");
  assert.deepEqual(
    plain(menus[0]!.items.map((item) => item.id)),
    ["toggle-project", "mark-read", "move-up", "move-down", "reorder"],
  );
});

test("ForeignProjectChip and CardProject label synthetic no-project keys", () => {
  const { react, mount } = createReact();
  const projectKey = trees.noProjectKey("srv_1");
  const { ForeignProjectChip } = loadClient<Any>("client/tree/row.tsx", ["ForeignProjectChip"], {
    react,
    modules: {
      "./reveal": { useReveal: () => ({}) },
      "./hover-card": { RowCard: "RowCard", useRowCard: () => ({}) },
      "./capsule-popover": { DismissRowCard: "DismissRowCard", useCapsulePopover: () => ({}) },
      "@getpaseo/plugin/client": { useProject: () => null, useTranslation: translate },
      "@getpaseo/plugin/client/ui": { Icon: "Icon" },
      "../../shared/tree": trees,
      "../../shared/sidebar-settings": { HOVER_ACTIONS: [] },
      "../../shared/session-status": { capsuleCounts: () => ({}) },
      "../../shared/workspace-activity": { leadingActivity: () => null },
      "../marks": { CountedMark: "CountedMark", StatusGlyph: "StatusGlyph", StatusRing: "StatusRing" },
      "../look": { selectionColors: () => ({}) },
      "../keyed-store": { useKeyed: () => undefined },
      "../sidebar/context-menu": { ContextMenuArea: "ContextMenuArea" },
      "../sidebar/ext-strings": { extText },
      "../sidebar-strings": { sidebarText },
      "./fold-chevron": { FoldChevron: "FoldChevron" },
      "./context": {
        TrailContext: { Provider: "TrailProvider" },
        DragTargetContext: { Provider: "DragTargetProvider" },
        dragItemKey: () => "",
      },
    },
  });

  const ctx = { projectRefs: new Map(), g: { subFontSize: 11 }, p: { muted: "#888" } };
  const chip = mount(() => ForeignProjectChip({ projectKey, ctx }), null).tree();
  assert.equal(textOf(chip), "No project");
  const unknown = mount(() => ForeignProjectChip({ projectKey: "missing", ctx }), null).tree();
  assert.equal(unknown, null);

  const { CardProject } = loadClient<Any>("client/tree/session-rows.tsx", ["CardProject"], {
    react,
    modules: {
      "@getpaseo/plugin/client": {
        useAgent: () => null,
        usePaseo: () => ({}),
        useTranslation: translate,
        useWorkspace: () => null,
      },
      "@getpaseo/plugin/client/ui": { Icon: "Icon", copyText: async () => {}, useToast: () => ({ show() {}, error() {} }) },
      "../../shared/project-rpc": { worktreeKey: () => "" },
      "../../shared/tree": trees,
      "../../shared/pin-groups": { projectPinKey: () => "", workspacePinKey: () => "" },
      "../../shared/sidebar-perf": { shownBranches: () => [] },
      "../look": { worktreeBadge: () => null, worktreeColor: () => "#fff" },
      "./session-content": { renderSessionContent: () => null, TerminalCount: "TerminalCount" },
      "./hover-card": { CardDiff: "CardDiff", CardLine: "CardLine", CardTitle: "CardTitle" },
      "../marks": { ProviderMark: "ProviderMark", WorktreeBar: "WorktreeBar", isAgentTurnActive: () => false },
      "../archive": { ArchiveModal: "ArchiveModal", useArchive: () => ({}) },
      "../rename": { RenameModal: "RenameModal", renameFallback: () => "", useAgentRename: () => ({}), useCarrierRename: () => ({}) },
      "../retitle": { runAiRetitle: async () => {} },
      "../sidebar-strings": { sidebarText },
      "../keyed-store": { useKeyed: () => undefined },
      "../sidebar/ext-strings": { extText },
      "../workspace-naming": { workspaceCustomTitle: () => null, workspaceRowLabel: () => "" },
      "./row": {
        ForeignProjectChip: "ForeignProjectChip",
        ProjectName: "ProjectName",
        pinnedProject: () => undefined,
        readSelectionModifiers: () => ({}),
        Row: "Row",
        RowCapsule: "RowCapsule",
        HoverActions: "HoverActions",
        titleStyle: () => ({}),
        Glyph: "Glyph",
      },
    },
  });

  const card = mount(() => CardProject({ projectKey, ctx }), null).tree();
  assert.equal(textOf(card), "No project");
  const missingCard = mount(() => CardProject({ projectKey: "missing", ctx }), null).tree();
  assert.equal(missingCard, null);
});
