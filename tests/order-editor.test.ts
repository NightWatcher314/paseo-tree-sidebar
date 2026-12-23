import assert from "node:assert/strict";
import { test } from "node:test";
import { createKeyedStore } from "../client/keyed-store.ts";
import type { OrderEditorData } from "../client/sidebar/order-editor.tsx";
import * as draft from "../shared/order-draft.ts";
import * as order from "../shared/project-order.ts";
import * as perf from "../shared/sidebar-perf.ts";
import { hoistLevelPins, type ProjectTree, type TreeNode } from "../shared/tree.ts";
import { createReact, findAll, loadClient, plain, textOf, typeName } from "./helpers/client-sandbox.ts";

type Any = any; // eslint-disable-line @typescript-eslint/no-explicit-any

const workspace = (key: string, children: TreeNode[] = []): TreeNode => ({ key, kind: "workspace", agentKey: null, children });
const chat = (key: string, children: TreeNode[] = [], primary = false): TreeNode => ({
  key, kind: "agent", children, primary,
});
const host = (key: string) => key === "other" ? "two" : "one";
const root = (key: string) => order.projectOrderKey(host(key), key === "other" ? "/a" : "/" + key);
const rootGroup = (key: string) => order.rootsGroup(root(key));
const noSetters = {
  setPinGroups() {}, setTopPinOrder() {}, setHostPins() {}, setProjectPins() {}, setLevelPins() {},
};

function source(roots: TreeNode[] = [], nodes: order.NodeOrders = {}): OrderEditorData {
  const a: ProjectTree = { projectKey: "a", roots };
  const forest = [{ projectKey: "b", roots: [] }, a, { projectKey: "other", roots: [] }];
  return {
    forest, originalTree: [a], rootOf: root, rootGroup, hostOf: host, hostLabel: (id) => id,
    baseOrder: ["a", "hidden", "other", "offline", "b"].map(root),
    nodeOrders: (key) => order.nodesFor(nodes, rootGroup(key), order.rootsGroup("/" + key)),
    levelPinOrder: new Map([["local", 0]]), movedPins: new Set(["top"]),
    searchIndex: {
      projectMeta: new Map(forest.map(({ projectKey }) => [projectKey, {
        name: "Project " + projectKey, hostId: host(projectKey), rootPath: "/" + projectKey,
      }])),
      rowMeta: new Map(),
    },
    ...noSetters,
  };
}

/** Rows pinned within their level: two workspace priorities and two chat pins, displayed as the sidebar hoists them. */
function pinnedRows(): OrderEditorData {
  const levelPins = ["project:pin-a", "pc1", "pin-b", "pc2"];
  const levelPinOrder = new Map([["pin-a", 0], ["pc1", -1], ["pin-b", 2], ["pc2", -3]]);
  const roots = [
    workspace("two"), workspace("pin-b"),
    workspace("one", [chat("primary", [], true), chat("c1"), chat("pc1"), chat("c2"), chat("pc2")]),
    workspace("pin-a"), workspace("three"),
  ];
  const data = source(roots);
  const shown = { projectKey: "a", roots: hoistLevelPins(roots, levelPinOrder) };
  return {
    ...data, forest: [data.forest[0], shown, data.forest[2]], levelPinOrder, levelPins,
    isChatPin: (key) => key.startsWith("pc"), movedPins: new Set(),
  };
}

const pins: draft.PinSource = {
  groups: [
    { id: "g1", name: "Work", collapsed: false, keys: ["ws:a", "ws:off", "ws:b"] },
    { id: "g2", name: "Later", collapsed: true, keys: ["ws:c"] },
  ],
  members: new Map([["g1", ["ws:a", "ws:b"]], ["g2", ["ws:c"]]]),
  loose: ["ws:x", "ws:y", "ws:z"],
};
const hosts: draft.HostSource = {
  ids: ["p1", "p2", "h2", "h1", "new"], pinned: ["p1", "offpin", "p2"],
  saved: ["h2", "p1", "offline", "h1"], defaults: ["new", "h1", "h2", "p1", "p2"],
};

test("manual project order uses stable roots and host sections, retaining offline, disabled and hidden slots", () => {
  const data = source();
  const { groups } = draft.orderProjects(data);
  assert.deepEqual(groups.map((group) => group.keys), [[root("a"), root("b")], [root("other")]]);
  const changes = new Map([[groups[0].id, [root("b"), root("other"), root("a")]]]);
  assert.deepEqual(draft.collectAllOrderChanges(data, changes), {
    projectOrder: ["b", "hidden", "other", "offline", "a"].map(root),
  });
  const ungrouped = { ...data, hostOf: () => null };
  assert.deepEqual(draft.orderProjects(ungrouped).groups.map((g) => g.keys), [["a", "other", "b"].map(root)]);
  const hidden = { ...data, forest: data.forest.filter((b) => b.projectKey !== "a") };
  assert.deepEqual(draft.collectAllOrderChanges(hidden, changes), {}, "a draft that no longer moves anything commits nothing");
});

test("only touched parents are saved, using the actual tree, stable roots and the separate inactive order", () => {
  const data = source([
    workspace("one", [
      chat("primary", [chat("worker1"), chat("local"), chat("worker2")], true), chat("alpha"), chat("beta"),
    ]),
    workspace("top"), workspace("two"), workspace("old"), workspace("older"),
  ], {
    "project:/a": ["two", "absent", "top", "old", "one", "older"],
    one: ["beta", "primary", "alpha"], "idle:a": ["older", "old"],
  });
  data.inactiveKeys = () => ["old", "older"];
  assert.deepEqual(draft.orderRows(data, data.originalTree[0]).map((level) => [level.id, level.normal.keys]), [
    [rootGroup("a"), ["two", "one"]], ["idle:a", ["older", "old"]],
    ["one", ["beta", "alpha"]], ["primary", ["worker1", "worker2"]],
  ]);
  const edits = new Map([
    [rootGroup("a"), ["one", "two"]], ["idle:a", ["old", "older"]],
    ["one", ["alpha", "beta"]], ["primary", ["worker2", "worker1"]], ["gone", ["stale"]],
  ]);
  assert.deepEqual(draft.collectAllOrderChanges(data, edits), { nodes: {
    [rootGroup("a")]: ["one", "absent", "top", "old", "two", "older"],
    "idle:a": ["old", "older"], one: ["primary", "alpha", "beta"], primary: ["worker2", "local", "worker1"],
  } });
  assert.deepEqual(draft.collectAllOrderChanges(data, new Map()), {});
});

test("the latest slots win for new rows, reparented chats, pins and removals", () => {
  const data = source([workspace("parent", [
    chat("primary", [], true), chat("first"), chat("new"), chat("local"), chat("last"),
  ])]);
  const edits = new Map([["parent", ["last", "removed", "first", "local"]]]);
  assert.deepEqual(draft.collectAllOrderChanges(data, edits), { nodes: { parent: ["primary", "last", "new", "local", "first"] } });
  data.levelPinOrder = new Map([["last", 0], ["local", 1]]);
  assert.deepEqual(draft.collectAllOrderChanges(data, edits), {});
});

test("tabs appear only when they have something to arrange", () => {
  const data = source();
  assert.deepEqual(draft.availableOrderTabs(data), ["project", "row"]);
  assert.deepEqual(draft.availableOrderTabs({ ...data, forest: [] }), []);
  const lonely = { groups: [{ id: "g", name: "G", collapsed: false, keys: ["ws:a"] }], members: new Map([["g", ["ws:a"]]]), loose: ["ws:x"] };
  assert.deepEqual(draft.availableOrderTabs({ ...data, pins: lonely, hosts: { ids: ["only"], pinned: [], saved: [] } }),
    ["project", "row"], "one group of one, one loose pin and one host leave nothing to move");
  assert.deepEqual(draft.availableOrderTabs({ ...data, pins, hosts }), ["pins", "host", "project", "row"]);
  assert.deepEqual(plain(draft.orderPinSection({ ...data, pins })), [
    { id: "pin-groups", kind: "groups", pinned: true, keys: ["g1", "g2"] },
    { id: "pin-members:g1", kind: "members", groupId: "g1", pinned: true, keys: ["ws:a", "ws:b"] },
    { id: "pinned-loose", kind: "loose", pinned: true, keys: ["ws:x", "ws:y", "ws:z"] },
  ]);
  assert.deepEqual(plain(draft.orderHosts({ ...data, hosts })), [
    { id: "hosts:pinned", pinned: true, keys: ["p1", "p2"] }, { id: "hosts:normal", keys: ["h2", "h1", "new"] },
  ]);
});

test("pins, groups and hosts commit into their own fields, keeping offline and grouped slots", () => {
  const data = { ...source(), pins, hosts };
  const changes = draft.collectAllOrderChanges(data, new Map([
    ["pin-groups", ["g2", "g1"]], ["pin-members:g1", ["ws:b", "ws:a"]], ["pinned-loose", ["ws:z", "ws:x", "ws:y"]],
    ["hosts:pinned", ["p2", "p1"]], ["hosts:normal", ["new", "h2", "h1"]],
  ]));
  assert.deepEqual(plain(changes), {
    pinGroups: [pins.groups[1], { ...pins.groups[0], keys: ["ws:b", "ws:off", "ws:a"] }],
    topPins: ["ws:y", "ws:x", "ws:z"],
    pinnedHosts: ["p2", "offpin", "p1"],
    hostOrder: ["new", "p1", "offline", "h2", "h1"],
  });
  // Resetting hosts clears only the manual host order; a pinned-host draft still commits.
  assert.deepEqual(draft.collectAllOrderChanges(data, new Map([["hosts:pinned", ["p2", "p1"]]]), { hosts: true }), {
    pinnedHosts: ["p2", "offpin", "p1"], hostOrder: [],
  });
  const reset = draft.resetSource(data, { hosts: true });
  assert.deepEqual(reset.hosts?.ids, ["p1", "p2", "new", "h1", "h2"]);
  assert.deepEqual(draft.collectAllOrderChanges(data, new Map([["hosts:normal", ["h1", "new", "h2"]]]), { hosts: true }), {
    hostOrder: ["h1", "new", "h2"],
  });
});

test("a level with pins lists a Pinned band and a Normal band that reorder independently", () => {
  const data = pinnedRows();
  const levels = draft.orderRows(data, data.originalTree[0]);
  assert.deepEqual(plain(levels.map((level) => [level.id, level.pinned?.keys, level.normal.keys])), [
    [rootGroup("a"), ["pin-a", "pin-b"], ["two", "one", "three"]],
    ["one", ["pc2", "pc1"], ["c1", "c2"]],
  ]);
  assert.deepEqual(plain(draft.levelGroups(levels[0]).map((group) => group.id)), ["level-pins:" + rootGroup("a"), rootGroup("a")]);
  // Workspace priorities are stored as shown; chat pins newest first, so their display is reversed on disk.
  const changes = draft.collectAllOrderChanges(data, new Map([
    ["level-pins:" + rootGroup("a"), ["pin-b", "pin-a"]], ["level-pins:one", ["pc1", "pc2"]],
    [rootGroup("a"), ["three", "two", "one"]],
  ]));
  assert.deepEqual(plain(changes), {
    levelPins: ["pin-b", "pc2", "project:pin-a", "pc1"],
    nodes: { [rootGroup("a")]: ["three", "pin-b", "two", "pin-a", "one"] },
  });
  assert.deepEqual(draft.collectAllOrderChanges(data, new Map([["level-pins:one", ["pc2", "pc1"]]])), {},
    "an unchanged pin draft writes nothing");
});

function editor(data: OrderEditorData, { compact = false, tab }: { compact?: boolean; tab?: string } = {}) {
  const { react, mount } = createReact();
  const ctx = loadClient("client/tree/context.ts");
  const drag = loadClient("client/sidebar/use-sidebar-drag.ts", [], {
    react, globals: { setInterval: () => 1, clearInterval() {} },
    modules: {
      "react-native": { PanResponder: { create: (panHandlers: unknown) => ({ panHandlers }) } },
      "../../shared/project-order": order, "../../shared/sidebar-perf": perf,
      "../tree/context": ctx, "../keyed-store": { createKeyedStore, useKeyedStore: (map: unknown) => map },
    },
  });
  const { OrderEditor } = loadClient("client/sidebar/order-editor.tsx", [], {
    react, modules: {
      "@getpaseo/plugin/client": { useTranslation: () => ({ t: (key: string) => key }) },
      "../../shared/order-draft": draft, "../../shared/project-order": order,
      "../tree/context": ctx, "./use-sidebar-drag": drag, "../tree/row": { SOLID_PIN_SVG: "<svg pin/>" },
    },
  });
  const commits: draft.UnifiedOrderChanges[] = [];
  let cancelled = false;
  const view = mount(OrderEditor, {
    data, p: {}, filtering: true, manual: { project: false, row: false }, compact,
    onCancel() { cancelled = true; },
    async onCommit(change: draft.UnifiedOrderChanges) { commits.push(change); return commits.length > 1; },
  });
  const rows = () => findAll(view.tree(), (node) => typeName(node) === "MoveRow")
    .map((row): Any => ({ ...row.props, label: row.props.row.label, provider: row.props.row.detail ?? null }));
  const press = (name: string) => {
    const button = findAll(view.tree(), (node) => node.type === "Pressable" &&
      (textOf(node) === name || node.props.accessibilityLabel === name))[0];
    assert.ok(button, name);
    assert.ok(!button.props.disabled, name);
    return button.props.onPress();
  };
  if (tab) press(tab);
  return { view, rows, commits, press, cancelled: () => cancelled };
}

test("the editor opens on projects and shows a tab only for lists with something to move", () => {
  const plainView = editor(source());
  const tabs = (view: ReturnType<typeof editor>["view"]) =>
    findAll(view.tree(), (node) => node.props.accessibilityRole === "tab").map((node) => textOf(node));
  assert.deepEqual(tabs(plainView.view), ["tabProjects", "tabRows"]);
  assert.equal(plainView.rows()[0].label, "Project a");
  const full = editor({ ...source(), pins, hosts });
  assert.deepEqual(tabs(full.view), ["tabPins", "tabHosts", "tabProjects", "tabRows"]);
  const selected = findAll(full.view.tree(), (node) => node.props.accessibilityRole === "tab" && node.props.accessibilityState.selected);
  assert.deepEqual(selected.map((node) => textOf(node)), ["tabProjects"]);
  assert.match(textOf(full.view.tree()), /manualProjects/);
  full.press("tabHosts");
  assert.doesNotMatch(textOf(full.view.tree()), /manualProjects|manualRows|filtered/, "host order never changes a sort mode");
});

test("drafts on every tab survive switching and commit together", async () => {
  const data = { ...source(), pins, hosts, pinNodes: new Map([["ws:x", "x-node"]]) };
  data.searchIndex = { ...data.searchIndex, rowMeta: new Map([["x-node", { title: "Workspace X", provider: "pi", branch: null }]]) };
  const { rows, press, commits, view } = editor(data, { tab: "tabPins" });
  assert.deepEqual(rows().map((row) => row.label), ["Work", "Later", "ws:a", "ws:b", "Workspace X", "ws:y", "ws:z"]);
  assert.match(textOf(view.tree()), /pinGroups.*Work.*loosePins/);
  rows()[4].onMove(1);
  press("tabHosts");
  assert.deepEqual(rows().map((row) => row.label), ["p1", "p2", "h2", "h1", "new"]);
  rows()[4].onMove(-1);
  press("tabProjects");
  rows()[0].onMove(1);
  press("tabPins");
  assert.deepEqual(rows().map((row) => row.label).slice(4), ["ws:y", "Workspace X", "ws:z"], "the pins draft is still there");
  await press("done");
  assert.deepEqual(plain(commits), [{
    topPins: ["ws:z", "ws:x", "ws:y"],
    hostOrder: ["h2", "p1", "offline", "new", "h1"],
    projectOrder: ["b", "hidden", "other", "offline", "a"].map(root),
  }]);
});

test("Reset restores only the Normal band of its own tab, keeping pins and other drafts", async () => {
  const data = { ...source(), hosts, defaultProjectOrder: ["b", "a", "other"].map(root) };
  const { rows, press, commits } = editor(data, { tab: "tabHosts" });
  rows()[0].onMove(1); // Pinned hosts.
  rows()[2].onMove(1); // Normal hosts.
  press("resetOrder");
  assert.deepEqual(rows().map((row) => row.label), ["p2", "p1", "new", "h1", "h2"]);
  press("tabProjects");
  assert.deepEqual(rows().map((row) => row.label), ["Project a", "Project b", "Project other"], "projects keep their saved order");
  await press("done");
  assert.deepEqual(plain(commits), [{ pinnedHosts: ["p2", "offpin", "p1"], hostOrder: [] }]);
});

test("the row tab lists a level's Pinned band above its Normal band", async () => {
  const { rows, press, commits, view } = editor(pinnedRows(), { tab: "tabRows" });
  assert.deepEqual(rows().map((row) => row.label), ["pin-a", "pin-b", "two", "one", "three"]);
  assert.match(textOf(view.tree()), /pinnedRows.*otherRows/);
  assert.equal(findAll(view.tree(), (node) => typeName(node) === "Icon" && node.props.icon?.svg === "<svg pin/>").length, 1);
  rows()[0].onMove(1);
  assert.equal(rows()[1].disabled, false);
  assert.deepEqual(rows().map((row) => row.label), ["pin-b", "pin-a", "two", "one", "three"], "pins never cross into the Normal band");
  await press("done");
  assert.deepEqual(plain(commits), [{ levelPins: ["pin-b", "pc1", "project:pin-a", "pc2"] }]);
});

test("Reorder can select a dispatching chat and the workspace below it without moving absent slots", async () => {
  const fix = workspace("Fix", [chat("Patch", [], true), chat("Test"), chat("Review")]);
  const plan = chat("Plan", [chat("Outline"), chat("Closed"), fix], true);
  const main = workspace("Main", [plan]);
  const other = workspace("Other");
  const data = source([main, other], { Plan: ["Outline", "Closed", "Fix"], Fix: ["Patch", "Test", "away", "Review"] });
  data.rootSlots = () => [main, fix, other];
  data.regularRows = key => key === "Plan" ? [plan.children[0]!, fix] : undefined;
  const { rows, press, commits } = editor(data, { tab: "tabRows" });
  const labels = () => rows().map(row => row.label);
  assert.deepEqual(labels(), ["Main", "Other"]);
  rows()[0].onMove(1);
  press("roots");
  press("children");
  assert.deepEqual(labels(), ["Outline", "Fix"]);
  rows()[1].onMove(-1);
  press("children");
  press("chats");
  assert.deepEqual(labels(), ["Test", "Review"]);
  rows()[0].onMove(1);
  await press("done");
  assert.deepEqual(plain(commits), [{ nodes: {
    [rootGroup("a")]: ["Other", "Fix", "Main"], Plan: ["Fix", "Closed", "Outline"], Fix: ["Patch", "Review", "away", "Test"],
  } }]);
});

test("matching chat titles retain their provider in the editor", () => {
  const data = source([workspace("multi", [chat("primary", [], true), chat("a1"), chat("a2")])]);
  data.searchIndex = { ...data.searchIndex, rowMeta: new Map([
    ["a1", { title: "Same title", provider: "pi", branch: null }],
    ["a2", { title: "Same title", provider: "claude", branch: null }],
  ]) };
  const { rows, press } = editor(data, { compact: true, tab: "tabRows" });
  press("roots");
  press("chats");
  assert.deepEqual(rows().map((row) => [row.label, row.provider]), [["Same title", "pi"], ["Same title", "claude"]]);
});

test("desktop drag stays local, then a failed save keeps the draft for retry", async () => {
  const { rows, view, press, commits } = editor(source());
  assert.match(textOf(view.tree()), /filteredmanualProjects/);
  const [{ drag, group }] = rows();
  const responder = drag.listResponder;
  const event = (pageY: number) => ({ nativeEvent: { pageY } });
  for (const [i, key] of group.keys.entries()) {
    drag.register({ group: group.id, key }, "item", { getBoundingClientRect: () => ({ top: i * 36, height: 36 }) });
  }
  responder.onStartShouldSetPanResponderCapture(event(10));
  drag.pressed({ group: group.id, key: group.keys[0] });
  assert.ok(responder.onMoveShouldSetPanResponderCapture(null, { dx: 0, dy: 40 }));
  responder.onPanResponderGrant(event(50));
  responder.onPanResponderRelease();
  assert.deepEqual(rows().map((row) => row.label), ["Project b", "Project a", "Project other"]);
  assert.equal(commits.length, 0);
  await press("done");
  assert.match(textOf(view.tree()), /failed/);
  assert.equal(rows()[0].label, "Project b");
  await press("done");
  assert.equal(commits.length, 2);
  assert.deepEqual(commits[0], { projectOrder: ["b", "hidden", "other", "offline", "a"].map(root) });
  assert.deepEqual(commits[1], commits[0]);
});

test("restoring the project default is a preview until Done, and can be edited or cancelled", async () => {
  const data = { ...source(), defaultProjectOrder: ["b", "a", "other"].map(root) };
  const cancel = editor(data);
  cancel.press("resetOrder");
  assert.deepEqual(cancel.rows().map((row) => row.label), ["Project b", "Project a", "Project other"]);
  cancel.press("cancel");
  assert.deepEqual(cancel.commits, []);
  const reset = editor(data);
  reset.press("resetOrder");
  await reset.press("done");
  assert.deepEqual(plain(reset.commits), [{ projectOrder: [] }]);
  const edit = editor(data);
  edit.press("resetOrder");
  edit.rows()[0].onMove(1);
  await edit.press("done");
  assert.deepEqual(edit.commits, [{ projectOrder: ["a", "b", "other"].map(root) }]);
});

test("compact rows page without desktop gestures, can cross pages and cancel without writing", () => {
  const data = source(Array.from({ length: 61 }, (_, i) => workspace("w" + i)));
  const { rows, view, press, cancelled, commits } = editor(data, { compact: true, tab: "tabRows" });
  assert.equal(rows().length, 30);
  assert.equal(findAll(view.tree(), (node) => !!node.props.onPanResponderGrant || !!node.props.onScroll).length, 0);
  rows()[29].onMove(1);
  assert.equal(rows()[0].label, "w29");
  press("previous");
  assert.equal(rows()[29].label, "w30");
  press("cancel");
  assert.ok(cancelled());
  assert.deepEqual(commits, []);
});

test("switching between projects and nested conversations retains sibling drafts for one commit", async () => {
  const data = source([
    workspace("multi", [chat("primary", [chat("x"), chat("y")], true), chat("a1"), chat("a2")]),
    workspace("single"),
  ]);
  data.originalTree = [...data.originalTree, { projectKey: "b", roots: [workspace("first"), workspace("second")] }];
  data.activeProjectKey = "b";
  const { rows, press, commits } = editor(data, { compact: true, tab: "tabRows" });
  assert.equal(rows()[0].label, "first");
  rows()[0].onMove(1);
  press("Project b");
  press("Project a · one");
  rows()[0].onMove(1);
  press("roots");
  press("chats");
  assert.deepEqual(rows().map((row) => row.label), ["a1", "a2"]);
  rows()[0].onMove(1);
  press("chats");
  press("children");
  rows()[0].onMove(1);
  press("children");
  press("roots");
  assert.equal(rows()[0].label, "single");
  assert.equal(commits.length, 0);
  await press("done");
  assert.deepEqual(commits, [{ nodes: {
    [rootGroup("a")]: ["single", "multi"], [rootGroup("b")]: ["second", "first"],
    multi: ["primary", "a2", "a1"], primary: ["y", "x"],
  } }]);
});
