import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { DEFAULT_SIDEBAR_SETTINGS, sameSidebarSettings, sidebarSettingsSchema } from "../shared/sidebar-settings.ts";
import { sameTerminalBucket } from "../shared/sidebar-perf.ts";
import { createReact, loadClient, stubModule } from "./helpers/client-sandbox.ts";

type Any = any; // eslint-disable-line @typescript-eslint/no-explicit-any

function findElements(node: Any, predicate: (el: Any) => boolean, out: Any[] = []): Any[] {
  if (!node || typeof node !== "object") return out;
  if (Array.isArray(node)) {
    for (const child of node) findElements(child, predicate, out);
    return out;
  }
  if (predicate(node)) out.push(node);
  if (node.props?.children !== undefined) findElements(node.props.children, predicate, out);
  return out;
}

describe("workspace terminal display setting and index tracking (Issue #9)", () => {
  test("terminalDisplay defaults to rows, accepts chip, and falls back to rows on invalid values", () => {
    assert.equal(DEFAULT_SIDEBAR_SETTINGS.terminalDisplay, "rows");
    const parsedChip = sidebarSettingsSchema.parse({ terminalDisplay: "chip" });
    assert.equal(parsedChip.terminalDisplay, "chip");
    assert.equal(sameSidebarSettings(DEFAULT_SIDEBAR_SETTINGS, parsedChip), false);
    const parsedBad = sidebarSettingsSchema.parse({ terminalDisplay: "invalid-mode" });
    assert.equal(parsedBad.terminalDisplay, "rows");
  });

  test("sameTerminalBucket detects changes in non-first terminals and scripts", () => {
    const a = { terminals: [{ key: "t1" }, { key: "t2" }], scripts: [{ key: "s1" }] };
    const same = { terminals: [{ key: "t1" }, { key: "t2" }], scripts: [{ key: "s1" }] };
    const changedTerm = { terminals: [{ key: "t1" }, { key: "t3" }], scripts: [{ key: "s1" }] };
    const changedScript = { terminals: [{ key: "t1" }, { key: "t2" }], scripts: [{ key: "s2" }] };
    assert.equal(sameTerminalBucket(a, same), true);
    assert.equal(sameTerminalBucket(a, changedTerm), false);
    assert.equal(sameTerminalBucket(a, changedScript), false);
  });

  test("terminalSignature changes when a non-first terminal or script key is replaced", () => {
    const mod = loadClient<Any>("client/terminal-index.tsx", [], {
      modules: {
        react: stubModule({ Component: class {} }),
      },
    });
    const sigA = mod.terminalSignature(
      new Map([["ws1", { terminals: [{ key: "t1" }, { key: "t2" }], scripts: [{ key: "s1" }] }]]),
    );
    const sigB = mod.terminalSignature(
      new Map([["ws1", { terminals: [{ key: "t1" }, { key: "t3" }], scripts: [{ key: "s1" }] }]]),
    );
    const sigC = mod.terminalSignature(
      new Map([["ws1", { terminals: [{ key: "t1" }, { key: "t2" }], scripts: [{ key: "s1" }] }]]),
    );
    assert.equal(sigA, sigC);
    assert.notEqual(sigA, sigB);
  });

  test("TerminalRow renders terminal/script icon and title and opens the clicked terminal ref", () => {
    const opened: Any[] = [];
    const folded: string[] = [];
    const snapshots = new Map<string, { title: string; isScript: boolean; createdAt: string | null }>([
      ["term:1", { title: "zsh", isScript: false, createdAt: "2026-12-11T10:00:00Z" }],
      ["script:1", { title: "", isScript: true, createdAt: null }],
    ]);
    const { react, mount } = createReact();
    const mod = loadClient<Any>("client/tree/terminal-rows.tsx", [], {
      react,
      modules: {
        "@getpaseo/plugin/client": stubModule({
          useTerminal: (ref: { key: string }, sel: (s: Any) => Any) => {
            const snap = snapshots.get(ref.key);
            return snap ? sel(snap) : null;
          },
          useTranslation: () => ({ t: (k: string) => k }),
        }),
        "@getpaseo/plugin/client/ui": stubModule({
          Icon: "Icon",
          useToast: () => ({ show() {}, error() {} }),
          copyText: async () => {},
        }),
        "./row": { Row: "Row" },
      },
    });
    const ctx = {
      p: { muted: "#888", foreground: "#111" },
      g: { titleLine: 18, titleFontSize: 13, subFontSize: 11 },
      toggleGroup: (key: string) => folded.push(key),
      beginNavigation: () => ({ navigation: { openTerminal: (ref: Any) => opened.push(ref) } }),
      openContextMenu: () => {},
    };

    const termRef = { key: "term:1", id: "t1", hostId: "h1" };
    const mTerm = mount(mod.TerminalRow, { item: { ref: termRef, isScript: false }, depth: 2, ctx });
    const termRow = mTerm.tree();
    assert.equal(termRow.props.label, "zsh");
    const termIcons = findElements(termRow.props.children(false), (el) => el.type === "Icon");
    assert.equal(termIcons[0]?.props.name, "SquareTerminal");
    termRow.props.onPress();
    assert.deepEqual(opened, [termRef]);

    const scriptRef = { key: "script:1", id: "s1", hostId: "h1" };
    const mScript = mount(mod.TerminalRow, { item: { ref: scriptRef, isScript: true }, depth: 1, ctx });
    const scriptRow = mScript.tree();
    assert.equal(scriptRow.props.label, "terminalKindScript");
    const scriptIcons = findElements(scriptRow.props.children(false), (el) => el.type === "Icon");
    assert.equal(scriptIcons[0]?.props.name, "Play");
    scriptRow.props.onPress();
    assert.deepEqual(opened, [termRef, scriptRef]);
    assert.deepEqual(folded, [], "switching terminals does not change panel disclosure");
  });

  test("Node folds workspace terminal rows through RowCapsule/runningBadge like sub-agents", async () => {
    const makeStore = (initial: Map<string, Any> = new Map()) => {
      let map = initial;
      return {
        get: (k: string) => map.get(k),
        subscribe: () => () => {},
        replace: (next: Map<string, Any>) => { map = next; },
        entries: () => map.entries(),
      };
    };

    const { react, mount } = createReact();
    const runningItemsMod = await import("../shared/running-items.ts");
    const nodeMod = loadClient<Any>("client/tree/node.tsx", [], {
      react,
      modules: {
        "../../shared/running-items": runningItemsMod,
        "../keyed-store": {
          useKeyed: (store: { get(k: string): Any }, key: string) => (key ? store.get(key) : undefined),
        },
        "./context": {
          EMPTY_LAST_TRAIL: { continues: [], last: true },
          NO_NODES: [],
          TrailContext: { Provider: "TrailProvider" },
          DragTargetContext: { Provider: "DragTargetProvider" },
          PINNED_GROUP: "__pinned__",
        },
        "./row": { DragItem: "DragItem" },
        "./batch-row": { SessionBatchRow: "SessionBatchRow" },
        "./running": {
          runningFoldKeys: (nodeKey: string) => ({ opened: `run:${nodeKey}:open`, closed: `run:${nodeKey}:closed` }),
          useRunning: () => [],
          RunningRow: "RunningRow",
          RunningMoreRow: "RunningMoreRow",
        },
        "./session-rows": { WorkspaceRow: "WorkspaceRow", AgentRow: "AgentRow" },
        "./terminal-rows": { NO_TERMINAL_ITEMS: [] },
        "./workspace-tab-rows": { WorkspacePanels: "WorkspacePanels", PanelRows: "PanelRows" },
      },
    });

    const nodeOpen = makeStore();
    const activeNodeChild = makeStore();
    const groupCaps = makeStore();
    const lanes = makeStore();
    const workspaceTerminals = makeStore();
    const groupOpen = makeStore();
    const focusedSubagentEntry = makeStore();

    workspaceTerminals.replace(
      new Map([
        [
          "ws:1",
          {
            scripts: [{ key: "s1", id: "s1", hostId: "h1" }],
            terminals: [{ key: "t1", id: "t1", hostId: "h1" }],
          },
        ],
      ]),
    );

    const toggledGroups: string[] = [];
    const toggledNodes: Array<[string, boolean]> = [];
    const makeCtx = (terminalDisplay: "rows" | "chip") => ({
      pinnedScope: false,
      settings: { ...DEFAULT_SIDEBAR_SETTINGS, terminalDisplay },
      g: { slotX: () => 16 },
      nodeOpen,
      activeNodeChild,
      groupCaps,
      lanes,
      agentWorkspace: new Map(),
      agentRefs: new Map(),
      workspaceTerminals,
      workspaceTabs: makeStore(),
      focusedTerminal: makeStore(new Map([["ws:1", "t1"]])),
      activeRow: makeStore(),
      groupOpen,
      focusedSubagentEntry,
      levelPinned: makeStore(),
      toggleGroup: (key: string) => {
        toggledGroups.push(key);
        const next = new Map(groupOpen.entries());
        if (next.get(key)) next.delete(key);
        else next.set(key, true);
        groupOpen.replace(next);
      },
      toggleNode: (key: string, hasChildren: boolean) => {
        toggledNodes.push([key, hasChildren]);
      },
    });

    const leafWsNode = { kind: "workspace", key: "ws:1", agentKey: null, children: [] };
    const ctxRows = makeCtx("rows");
    const leaf = {
      node: leafWsNode,
      group: "proj:1",
      depth: 0,
      place: null,
      trailContinues: [],
      trailLast: true,
      ctx: ctxRows,
    };
    const mLeaf = mount(nodeMod.Node, leaf);

    // Open by default, exposing a collapsible badge with count=2 and active=0.
    let wsRow = findElements(mLeaf.tree(), (el) => el.type === "WorkspaceRow")[0];
    assert.equal(wsRow.props.runningBadge?.count, 2);
    assert.equal(wsRow.props.runningBadge?.active, 0);
    assert.equal(wsRow.props.runningBadge?.open, true);
    const extras = findElements(mLeaf.tree(), el => el.type === "WorkspacePanels")[0];
    assert.equal(extras.props.terminals.length, 2);
    assert.equal(extras.props.open, false);
    assert.equal(wsRow.props.panelFocused, false);
    groupOpen.replace(new Map([["panels:ws:1", true]]));
    mLeaf.update(leaf);
    assert.equal(findElements(mLeaf.tree(), el => el.type === "WorkspacePanels")[0].props.focusedTerminalId, "t1");
    assert.equal(findElements(mLeaf.tree(), el => el.type === "WorkspaceRow")[0].props.panelFocused, true);
    mLeaf.update({ ...leaf, ctx: { ...ctxRows, pinnedScope: true } });
    assert.equal(findElements(mLeaf.tree(), el => el.type === "WorkspacePanels")[0].props.open, true,
      "a pinned copy shares the panel fold");
    mLeaf.update(leaf);

    // Hidden documents leave the terminal list directly under the workspace,
    // even with its saved panel fold closed. Focus and the workspace fold survive.
    groupOpen.replace(new Map());
    ctxRows.workspaceTabs.replace(new Map([["ws:1", { items: [{ id: "doc" }] }]]));
    mLeaf.update({ ...leaf, ctx: { ...ctxRows, settings: { ...ctxRows.settings, showOpenPanels: false } } });
    const direct = findElements(mLeaf.tree(), el => el.type === "PanelRows")[0].props;
    assert.equal(findElements(mLeaf.tree(), el => el.type === "WorkspacePanels").length, 0);
    assert.equal(direct.depth, 1);
    assert.equal(direct.focusedTerminalId, "t1");
    assert.equal(direct.tabs.length, 0);
    assert.equal(direct.terminals[0].isScript, true);
    assert.equal(direct.terminals[1].ref.id, "t1");
    const hiddenBadge = findElements(mLeaf.tree(), el => el.type === "WorkspaceRow")[0].props.runningBadge;
    assert.equal(hiddenBadge.count, 2);
    assert.equal(hiddenBadge.tabCount, 0);
    ctxRows.workspaceTabs.replace(new Map());
    mLeaf.update(leaf);

    // Toggling folds the terminal rows using the shared run:<key>:closed fold key.
    wsRow.props.runningBadge.toggle();
    assert.deepEqual(toggledGroups, ["run:ws:1:closed"]);
    mLeaf.update(leaf);
    wsRow = findElements(mLeaf.tree(), (el) => el.type === "WorkspaceRow")[0];
    assert.equal(wsRow.props.runningBadge?.count, 2);
    assert.equal(wsRow.props.runningBadge?.open, false);
    assert.equal(findElements(mLeaf.tree(), (el) => el.type === "WorkspacePanels").length, 0);

    // With nested children, terminals fold with nodeOpen and toggle via toggleNode.
    const parentWsNode = {
      kind: "workspace",
      key: "ws:1",
      agentKey: null,
      children: [{ kind: "agent", key: "a:1", children: [] }],
    };
    const mParent = mount(nodeMod.Node, {
      node: parentWsNode,
      group: "proj:1",
      depth: 0,
      place: null,
      trailContinues: [],
      trailLast: true,
      ctx: ctxRows,
    });
    const parentRow = findElements(mParent.tree(), (el) => el.type === "WorkspaceRow")[0];
    assert.equal(parentRow.props.runningBadge?.count, 2);
    assert.equal(parentRow.props.runningBadge?.open, false);
    assert.equal(findElements(mParent.tree(), (el) => el.type === "WorkspacePanels").length, 0);
    parentRow.props.runningBadge.toggle();
    assert.deepEqual(toggledNodes, [["ws:1", true]]);

    // In chip mode, no terminal child rows or fold badge are created for terminals.
    const mChip = mount(nodeMod.Node, {
      node: leafWsNode,
      group: "proj:1",
      depth: 0,
      place: null,
      trailContinues: [],
      trailLast: true,
      ctx: makeCtx("chip"),
    });
    const chipRow = findElements(mChip.tree(), (el) => el.type === "WorkspaceRow")[0];
    assert.equal(chipRow.props.runningBadge, null);
    assert.equal(findElements(mChip.tree(), (el) => el.type === "WorkspacePanels").length, 0);
  });
});
