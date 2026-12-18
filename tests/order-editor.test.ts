import assert from "node:assert/strict";
import { test } from "node:test";
import { createKeyedStore } from "../client/keyed-store.ts";
import type { OrderEditorData } from "../client/sidebar/order-editor.tsx";
import * as draft from "../shared/order-draft.ts";
import * as order from "../shared/project-order.ts";
import * as perf from "../shared/sidebar-perf.ts";
import type { ProjectTree, TreeNode } from "../shared/tree.ts";
import { createReact, findAll, loadClient, plain, textOf, typeName } from "./helpers/client-sandbox.ts";

const workspace = (key: string, children: TreeNode[] = []): TreeNode => ({ key, kind: "workspace", agentKey: null, children });
const chat = (key: string, children: TreeNode[] = [], primary = false): TreeNode => ({
  key, kind: "agent", children, primary,
});
const host = (key: string) => key === "other" ? "two" : "one";
const root = (key: string) => order.projectOrderKey(host(key), key === "other" ? "/a" : "/" + key);
const rootGroup = (key: string) => order.rootsGroup(root(key));

function source(roots: TreeNode[] = [], nodes: order.NodeOrders = {}): OrderEditorData {
  const a: ProjectTree = { projectKey: "a", roots };
  const forest = [{ projectKey: "b", roots: [] }, a, { projectKey: "other", roots: [] }];
  return {
    forest, originalTree: [a], rootOf: root, rootGroup, hostOf: host, hostLabel: (id) => id,
    baseOrder: ["a", "hidden", "other", "offline", "b"].map(root),
    nodeOrders: (key) => order.nodesFor(nodes, rootGroup(key), order.rootsGroup("/" + key)),
    isLevelPinned: (key) => key === "local", movedPins: new Set(["top"]),
    searchIndex: {
      projectMeta: new Map(forest.map(({ projectKey }) => [projectKey, {
        name: "Project " + projectKey, hostId: host(projectKey), rootPath: "/" + projectKey,
      }])),
      rowMeta: new Map(),
    },
  };
}

test("manual project order uses stable roots and host sections, retaining offline, disabled and hidden slots", () => {
  const data = source();
  const { groups } = draft.orderProjects(data);
  assert.deepEqual(groups.map((group) => group.keys), [[root("a"), root("b")], [root("other")]]);
  const changes = new Map([[groups[0].id, [root("b"), root("other"), root("a")]]]);
  assert.deepEqual(draft.collectOrderChanges(data, "project", changes), {
    type: "project", order: ["b", "hidden", "other", "offline", "a"].map(root),
  });
  const ungrouped = { ...data, hostOf: () => null };
  assert.deepEqual(draft.orderProjects(ungrouped).groups.map((g) => g.keys), [["a", "other", "b"].map(root)]);
  const hidden = { ...data, forest: data.forest.filter((b) => b.projectKey !== "a") };
  assert.deepEqual(draft.collectOrderChanges(hidden, "project", changes), { type: "project", order: data.baseOrder });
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
  assert.deepEqual(draft.orderRows(data, data.originalTree[0]).map((g) => [g.id, g.keys]), [
    [rootGroup("a"), ["two", "one"]], ["idle:a", ["older", "old"]],
    ["one", ["beta", "alpha"]], ["primary", ["worker1", "worker2"]],
  ]);
  const edits = new Map([
    [rootGroup("a"), ["one", "two"]], ["idle:a", ["old", "older"]],
    ["one", ["alpha", "beta"]], ["primary", ["worker2", "worker1"]], ["gone", ["stale"]],
  ]);
  assert.deepEqual(draft.collectOrderChanges(data, "row", edits), { type: "row", nodes: {
    [rootGroup("a")]: ["one", "absent", "top", "old", "two", "older"],
    "idle:a": ["old", "older"], one: ["primary", "alpha", "beta"], primary: ["worker2", "local", "worker1"],
  } });
  assert.deepEqual(draft.collectOrderChanges(data, "row", new Map()), { type: "row", nodes: {} });
});

test("the latest slots win for new rows, reparented chats, pins and removals", () => {
  const data = source([workspace("parent", [
    chat("primary", [], true), chat("first"), chat("new"), chat("local"), chat("last"),
  ])]);
  const edits = new Map([["parent", ["last", "removed", "first", "local"]]]);
  assert.deepEqual(draft.collectOrderChanges(data, "row", edits), {
    type: "row", nodes: { parent: ["primary", "last", "new", "local", "first"] },
  });
  data.isLevelPinned = (key) => key === "last" || key === "local";
  assert.deepEqual(draft.collectOrderChanges(data, "row", edits), { type: "row", nodes: {} });
});

function editor(data: OrderEditorData, compact = false) {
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
      "../tree/context": ctx, "./use-sidebar-drag": drag,
    },
  });
  const commits: draft.OrderChanges[] = [];
  let cancelled = false;
  const view = mount(OrderEditor, {
    data, type: compact ? "row" : "project", p: {}, filtering: true, manual: false, compact,
    onCancel() { cancelled = true; },
    async onCommit(change: draft.OrderChanges) { commits.push(change); return commits.length > 1; },
  });
  const rows = () => findAll(view.tree(), (node) => typeName(node) === "MoveRow").map((row) => row.props);
  const press = (name: string) => {
    const button = findAll(view.tree(), (node) => node.type === "Pressable" &&
      (textOf(node) === name || node.props.accessibilityLabel === name))[0];
    assert.ok(button, name);
    assert.ok(!button.props.disabled, name);
    return button.props.onPress();
  };
  return { view, rows, commits, press, cancelled: () => cancelled };
}

test("matching chat titles retain their provider in the editor", () => {
  const data = source([workspace("multi", [chat("primary", [], true), chat("a1"), chat("a2")])]);
  data.searchIndex = { ...data.searchIndex, rowMeta: new Map([
    ["a1", { title: "Same title", provider: "pi", branch: null }],
    ["a2", { title: "Same title", provider: "claude", branch: null }],
  ]) };
  const { rows, press } = editor(data, true);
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
  assert.deepEqual(commits[0], { type: "project", order: ["b", "hidden", "other", "offline", "a"].map(root) });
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
  assert.deepEqual(plain(reset.commits), [{ type: "project", order: [] }]);
  const edit = editor(data);
  edit.press("resetOrder");
  edit.rows()[0].onMove(1);
  await edit.press("done");
  assert.deepEqual(edit.commits, [{ type: "project", order: ["a", "b", "other"].map(root) }]);
});

test("compact rows page without desktop gestures, can cross pages and cancel without writing", () => {
  const data = source(Array.from({ length: 61 }, (_, i) => workspace("w" + i)));
  const { rows, view, press, cancelled, commits } = editor(data, true);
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
  const { rows, press, commits } = editor(data, true);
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
  assert.deepEqual(commits, [{ type: "row", nodes: {
    [rootGroup("a")]: ["single", "multi"], [rootGroup("b")]: ["second", "first"],
    multi: ["primary", "a2", "a1"], primary: ["y", "x"],
  } }]);
});
