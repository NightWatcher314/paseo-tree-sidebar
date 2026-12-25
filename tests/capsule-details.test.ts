import assert from "node:assert/strict";
import { test } from "node:test";
import { createKeyedStore } from "../client/keyed-store.ts";
import * as capsule from "../shared/capsule-details.ts";
import * as status from "../shared/session-status.ts";
import * as runningItems from "../shared/running-items.ts";
import { createReact, findAll, loadClient, textOf, typeName } from "./helpers/client-sandbox.ts";
import * as tree from "../shared/tree.ts";
import type { TreeNode } from "../shared/tree.ts";
import { separateChatRows } from "../shared/workspace-chats.ts";

const agent = (key: string, ...children: TreeNode[]): TreeNode => ({ key, kind: "agent", children });
const start = "2026-12-12T20:00:00Z";
const work = runningItems.runningEntries(new Map([["child", {
  id: "child", status: "failed", parentAgentId: "parent", provider: "codex", title: "failed subtask",
  description: null, createdAt: start, updatedAt: start,
}]]), [
  { id: "a", kind: "shell", description: "shell", startedAt: start, canStop: true },
  { id: "b", kind: "heartbeat", description: "heartbeat", startedAt: start },
]);

test("capsule sections reconcile nested descendants and direct work with the row's counts", () => {
  const ws: TreeNode = { kind: "workspace", key: "ws", agentKey: "remote", children: [agent("closed")] };
  const root = agent("parent", agent("first", agent("grandchild")), agent("idle"), agent("ask"), ws, agent("failed"));
  const buckets = new Map<string, status.SidebarBucket>([
    ["parent", "running"], ["first", "waiting"], ["grandchild", "running"],
    ["failed", "failed"], ["ask", "needs_input"], ["remote", "running"],
  ]);
  const { groups, idle, ended, scheduled } = capsule.groupCapsuleItems(root, (key) => buckets.get(key), (key) => key === "closed", work);
  const summary = status.computeDescendantSummaries([{ projectKey: "p", roots: [root] }],
    new Map(Array.from(buckets, ([key, bucket]) => [key, { bucket, activeTurn: bucket === "running" }]))).get(root.key);
  const counts = status.capsuleCounts(summary, { count: work.length, failedCount: 1, active: 1 });
  assert.deepEqual(groups.running.map((row) => row.key), ["grandchild", "ws", "bg:a"]);
  assert.deepEqual(groups.waiting.map((row) => row.key), ["first"]);
  assert.deepEqual(scheduled.map((item) => item.entry?.key), ["bg:b"]);
  assert.equal(groups.needs_input.length, counts.needs);
  assert.equal(groups.failed.length, counts.failed);
  assert.equal(groups.running.length, counts.busy);
  assert.equal(idle, 1);
  assert.equal(ended, 1);
  assert.equal(Object.values(groups).flat().length + idle + ended + scheduled.length, counts.total);
  assert.equal(capsule.failureCategory("new error includes private output"), null);
  assert.equal(capsule.failureCategory("Too many requests"), "capsuleRateLimit");
});

test("a merged main chat keeps one actionable heartbeat on its workspace calendar", () => {
  const root: TreeNode = { kind: "workspace", key: "w", agentKey: null, primaryAgentKey: "lead", children: [agent("lead")] };
  const timer = { itemId: "b", agentKey: "lead", name: "scheduled", createdAt: start, nextRunAt: null };
  const { scheduled, groups } = capsule.groupCapsuleItems(root, () => "done", () => false, work, [timer]);
  assert.deepEqual(scheduled.map(row => row.entry?.key), ["bg:b"]);
  assert.deepEqual(groups.running.map(row => row.key), ["bg:a"]);
  assert.equal(groups.failed.length, 1);
});

const useTranslation = () => ({ t: (key: string, data?: { n: number }) => data ? key + data.n : key });
const modules = {
  "../../shared/capsule-details": capsule, "../../shared/session-status": status, "../../shared/tree": tree,
  "../keyed-store": { useKeyed: (store: Map<string, unknown>, key: string) => store.get(key) },
  "@getpaseo/plugin/client": { useTranslation },
};

test("an opened, filtered capsule tracks the complete subtree and updates on equal-count status swaps", () => {
  const stops: (() => void)[] = [];
  const stores: (() => ReturnType<typeof capsule.groupCapsuleItems>)[] = [];
  const { useDetailGroups } = loadClient("client/tree/capsule-details.tsx", ["useDetailGroups"], {
    modules,
    react: {
      ...createReact().react,
      useSyncExternalStore(subscribe: (listener: () => void) => () => void, read: () => ReturnType<typeof capsule.groupCapsuleItems>) {
        stores.push(read);
        stops.push(subscribe(() => read()));
        return read();
      },
    },
  });
  const filtered = agent("root", agent("one"));
  const full = agent("root", agent("one"), agent("two"));
  const ctx = {
    fullNodes: new Map([["root", full]]), schedules: new Map(),
    agentBuckets: createKeyedStore(new Map([["one", "running"], ["two", "done"]])),
    agentClosed: createKeyedStore(new Map([["two", true]])),
  };
  const first = useDetailGroups(filtered, null, ctx);
  assert.equal(first.ended, 1);
  assert.equal(first.groups.running[0].key, "one");
  ctx.agentBuckets.setMap(new Map([["one", "done"], ["two", "running"]]));
  const next = stores[0]!();
  assert.equal(next.groups.running[0]!.key, "two");
  assert.equal(next.ended, 0);
  assert.equal(next.idle, 1);
  stops[0]!();
  ctx.agentBuckets.setMap(new Map());
  assert.equal(stores[0]!(), next);
});

test("a separate main chat shows its restored workers and urgent dispatches once", () => {
  const { useDetailGroups } = loadClient("client/tree/capsule-details.tsx", ["useDetailGroups"], {
    modules, react: {
      ...createReact().react,
      useSyncExternalStore: (_subscribe: unknown, read: () => unknown) => read(),
    },
  });
  const main: TreeNode = { kind: "agent", key: "main", primary: true, children: [] };
  const source: TreeNode = { kind: "workspace", key: "source", agentKey: null,
    primaryAgentKey: "main", children: [main, agent("worker")], linkedWorkspaces: ["other"] };
  const other: TreeNode = { kind: "workspace", key: "other", agentKey: null, primaryAgentKey: "remote",
    children: [agent("remote")], linkedWorkspaces: ["source"] };
  const blocks = [{ projectKey: "p", roots: [source, other] }];
  const projected = separateChatRows(blocks, new Set(["source"])).get("source")![0]!;
  const ctx = {
    fullNodes: tree.indexNodes(blocks), schedules: new Map(),
    agentBuckets: new Map([["main", "running"], ["worker", "waiting"], ["remote", "running"]]),
    agentClosed: new Map(),
  };
  const { groups } = useDetailGroups(projected, null, ctx);
  assert.deepEqual(groups.waiting.map((item: capsule.DetailItem) => item.key), ["worker"]);
  assert.deepEqual(groups.running.map((item: capsule.DetailItem) => item.key), ["remote"]);
});

test("open workspace details subscribe below the chosen main chat and to dispatched chats", () => {
  const subscriptions: string[] = [];
  const store = {
    get: () => undefined,
    subscribe(key: string) { subscriptions.push(key); return () => {}; },
  };
  const { useDetailGroups } = loadClient("client/tree/capsule-details.tsx", ["useDetailGroups"], {
    modules, react: {
      ...createReact().react,
      useSyncExternalStore(subscribe: (listener: () => void) => () => void) { subscribe(() => {})(); },
    },
  });
  const ws: TreeNode = { kind: "workspace", key: "w", agentKey: null, primaryAgentKey: "chosen",
    children: [agent("first", agent("chosen", agent("child")))], linkedWorkspaces: ["other"] };
  const other: TreeNode = { kind: "workspace", key: "other", agentKey: null, primaryAgentKey: "remote", children: [agent("remote")] };
  const ctx = { agentBuckets: store, agentClosed: store, schedules: new Map(), fullNodes: new Map([["other", other]]) };
  useDetailGroups(ws, null, ctx);
  assert.deepEqual(subscriptions, ["first", "first", "child", "child", "remote", "remote"]);
  subscriptions.length = 0;
  useDetailGroups(ws, null, { ...ctx, filtering: true });
  assert.deepEqual(subscriptions, ["first", "first", "child", "child"]);
});

test("detail pages stay bounded and only explicit presses navigate, closing the overlay first", () => {
  const events: string[] = [];
  const { mount, react } = createReact();
  const { Section, DetailButton, SessionDetail, TerminalDetail, CapsuleDetails } = loadClient("client/tree/capsule-details.tsx", [
    "Section", "DetailButton", "SessionDetail", "TerminalDetail",
  ], {
    react, modules: {
      ...modules,
      "@getpaseo/plugin/client": { useTranslation, useAgent: () => "agent label", useTerminal: () => ({ title: "test" }) },
      "./running": {
        runningDisplayLabel: runningItems.entryLabel,
        openRunningTab(entry: runningItems.RunningEntry) { events.push(entry.key); return true; },
      },
    },
  });
  const refs = new Map([["child", { id: "child", key: "child" }], ["root", { id: "root", key: "root" }]]);
  const ctx = {
    p: {}, agentRefs: refs, workspaceRefs: new Map(), agentDetails: new Map(), fullNodes: new Map(), schedules: new Map(),
    agentBuckets: createKeyedStore(), agentClosed: createKeyedStore(),
    openAgentRow: (agent: { key: string }) => events.push(agent.key),
    beginNavigation: () => ({ navigation: { openTerminal: () => events.push("terminal") } }),
  };
  const onClose = () => events.push("close");
  const items = Array.from({ length: 85 }, (_, i) => "row" + i);
  const rendered: string[] = [];
  const section = mount(Section, { title: "test", items, ctx, render: (item: string) => rendered.push(item) });
  assert.equal(rendered.length, 6);
  const event = { stopPropagation: () => events.push("stop") };
  const next = findAll(section.tree(), (el) => el.props.accessibilityLabel === "capsuleNext")[0]!;
  next.props.onPress(event);
  assert.equal(rendered.length, 12);
  assert.equal(rendered[6], "row6");
  assert.match(textOf(section.tree()), /2 \/ 15/);
  const props = { ctx, onClose };
  const terminal = TerminalDetail({ ...props, item: { ref: { key: "terminal" } } });
  const child = SessionDetail({ ...props, agent: refs.get("child"), bucket: "running" });
  assert.equal(child.props.note, null, "no guessed duration without a turn timestamp");
  const overlay = CapsuleDetails({ ...props, node: agent("root"), running: { entries: work, terminals: [] } });
  const runningSection = findAll(overlay, (el) => typeName(el) === "Section" && el.props.title === "filterStatusRunning")[0]!;
  const shell = runningSection.props.render(runningSection.props.items[0]);
  assert.equal(shell.props.note.props.start, start);
  assert.deepEqual(events, ["stop"]);
  for (const item of [terminal, child, shell]) DetailButton(item.props).props.onPress(event);
  assert.deepEqual(events, ["stop", "stop", "close", "terminal", "stop", "close", "child", "stop", "close", "bg:a"]);
});
