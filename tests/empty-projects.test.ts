import assert from "node:assert/strict";
import { test } from "node:test";
import { PluginTranslationRuntime } from "@getpaseo/plugin/client/host";
import * as visibility from "../client/sidebar-visibility.ts";
import { viewOptionsText } from "../client/sidebar/view-options-strings.ts";
import { sidebarText } from "../client/sidebar-strings.ts";
import type { Saved } from "../client/project-order.tsx";
import { chatProjects } from "../shared/chat/paths.ts";
import { projectOrderKey } from "../shared/project-order.ts";
import { deleteEmptyProjects, EMPTY_PROJECT_BATCH_SIZE } from "../shared/project-rpc.ts";
import { noProjectKey, worktreeProjectAliases, type ProjectTree } from "../shared/tree.ts";
import { withoutTopPins } from "../shared/workspace-tree.ts";
import { createReact, loadClient, plain, textOf } from "./helpers/client-sandbox.ts";

const ref = (key: string, hostId = "local") => ({ key, hostId, id: key });
const project = (key: string): ProjectTree => ({ projectKey: key, roots: [] });
const workspace = (key: string) => ({ key, kind: "workspace" as const, children: [], agentKey: null });
const root = (key: string) => ({ key: "/" + key, title: "Name " + key, items: [ref(key)] });
const pin = (key: string) => projectOrderKey("local", "/" + key);
const scope = (keys: string[]): visibility.EmptyProjectScope => ({
  ownHost: "local", blocks: keys.map(project), aliases: new Map(), chatProjects: new Map(), pinnedProjects: new Set(),
});

test("cleanup uses the visible list before paging, including moved workspace ownership and excluding special projects", () => {
  const names = ["first", "second", "third", "fourth", "manual", "chat", "pinned", "moved", "other", noProjectKey("local")];
  const projects = names.map(root);
  projects.find(group => group.key === "/other")!.items = [{ key: "other", hostId: "remote", id: "first" }];
  const refs = new Map(projects.flatMap(group => group.items.map(item => [item.key, item] as const)));
  const hidden = visibility.hiddenKeySet([{ hostId: "local", projectId: "manual" }, { hostId: "remote", projectId: "first" }]);
  const shown = visibility.visibleProjectBlocks(names.map(project), refs, hidden);
  const sections = visibility.projectSections(shown, null, new Set()).sections;
  const page = visibility.capProjectSections(sections, { threshold: 2, limits: new Map(), activity: new Map(),
    isActive: () => false, isLevelPinned: () => false });
  assert.ok(!page.displayBlocks.some(b => b.projectKey === "third"));

  const [moved] = withoutTopPins([{ projectKey: "moved", roots: [workspace("top")] }], new Set(["top"]));
  assert.equal(moved.roots.length, 0);
  const options = {
    ...scope([]), blocks: shown.map(b => b.projectKey === "moved" ? moved : b),
    chatProjects: chatProjects(projects, new Map([["local", "/chat"]])).keys,
    pinnedProjects: new Set([pin("pinned")]),
  };
  const owners = [{ key: "moved" }];
  assert.deepEqual(visibility.emptyProjects({ ...options, ownHost: null }, projects, owners), []);
  assert.deepEqual(visibility.emptyProjects(options, projects, owners).map(p => p.key), ["first", "second", "third", "fourth"]);
});

test("both active and idle rows prevent cleanup even before the workspace query catches up", () => {
  const blocks = [{ projectKey: "active", roots: [workspace("active")] },
    { projectKey: "idle", roots: [], idle: [workspace("idle")] }];
  assert.deepEqual(visibility.emptyProjects({ ...scope([]), blocks }, [root("active"), root("idle")], []), []);
});

async function dialog(remove: (payload: unknown) => Promise<unknown>, extra: string[] = []) {
  const { react, mount } = createReact();
  const { createCollectionQuery } = await import(new URL("./query.js", import.meta.resolve("@getpaseo/plugin/client")).href);
  const runtime = new PluginTranslationRuntime({ getLocale: () => "en", subscribe: () => () => {} });
  const events: unknown[] = [];
  const cacheKey = ["projectOrder", 2];
  let saved: Saved = { order: ["offline", "mine"], nodes: { mine: ["a"] }, hosts: ["a"], hiddenProjects: [] };
  const client = {
    getQueryData: () => saved,
    setQueryData(key: unknown, update: (prev: Saved) => Saved) {
      assert.equal(key, cacheKey);
      saved = update(saved);
    },
    invalidateQueries({ queryKey }: { queryKey: string[] }) { events.push(["invalidate", queryKey]); },
  };
  const keys = ["a", "b", "c", "d", "gone", "pinned", "changed", "linked", "bg", "archiving", "moving", "remote"];
  keys.push(...extra);
  const options = scope(keys);
  const projects = keys.map(key => ({ ref: ref(key), hostId: "local", rootPath: "/" + key, displayName: "Name " + key }));
  const rows = [
    { ref: ref("1"), project: ref("bg"), background: true },
    { ref: ref("2"), project: ref("archiving"), archivingAt: "now" },
    { ref: ref("3"), project: ref("moving"), background: true, archivingAt: "now" },
  ].map(w => ({ ...w, hostId: "local" }));
  const aliases = worktreeProjectAliases(projects.map(pr => ({ ...pr, key: pr.ref.key })),
    (_, path) => path === "/linked" ? "/b" : null);
  const { useEmptyProjects, EmptyProjectsModal } = loadClient("client/sidebar/empty-projects.tsx", [], {
    react: { ...react, useLayoutEffect: (effect: () => void) => effect() }, modules: {
      "../sidebar-visibility": visibility, "../sidebar-strings": { sidebarText }, "./view-options-strings": { viewOptionsText },
      "../../shared/project-rpc": { deleteEmptyProjects, EMPTY_PROJECT_BATCH_SIZE },
      "../project-order": { PROJECT_ORDER_KEY: cacheKey },
      "@tanstack/react-query": { useQueryClient: () => client },
      "@getpaseo/plugin/client": {
        useTranslation: (table: typeof viewOptionsText) => ({ t: runtime.t.bind(runtime, table) }),
        useProjects: (q: unknown) => react.useMemo(() => createCollectionQuery(), [])(projects, q),
        useWorkspaces: (q: unknown) => react.useMemo(() => createCollectionQuery(), [])(rows, q),
        useRpc: (rpc: unknown) => { assert.equal(rpc, deleteEmptyProjects); return remove; },
      },
      "@getpaseo/plugin/client/ui": { useToast: () => ({
        show: (message: string) => events.push(["show", message]), error: (message: string) => events.push(["error", message]),
      }) },
    },
  });
  const initial = { ...options, aliases };
  const reviewed = mount(useEmptyProjects, initial).tree() as visibility.EmptyProject[];
  assert.deepEqual(reviewed.map(p => p.key), ["a", "b", "c", "d", "gone", "pinned", "changed", "remote", ...extra]);
  const modal = mount<visibility.EmptyProjectScope>(next => EmptyProjectsModal({
    reviewed, scope: next, onClose: () => events.push("close"), p: {},
  }), initial);
  const { title, warning } = modal.tree().props;
  assert.equal(title.props.data.length, 8 + extra.length);
  assert.equal(textOf(title.props.renderItem({ item: reviewed[0] })), "Name a/a");
  assert.match(warning, /Paseo.*Folders and files on disk/);

  projects.splice(projects.findIndex(pr => pr.ref.key === "gone"), 1);
  projects.find(pr => pr.ref.key === "changed")!.rootPath = "/replacement";
  projects.push({ ref: ref("new"), hostId: "local", rootPath: "/new", displayName: "New" });
  rows.push({ ...rows[0], project: ref("a"), ref: ref("foreground"), background: false },
    { ...rows[0], project: ref("linked"), ref: ref("background") },
    { ...rows[1], project: ref("c"), ref: ref("leaving") },
    { ...rows[0], project: ref("remote"), ref: ref("foreign"), hostId: "other" });
  modal.update({ ...initial, blocks: [...initial.blocks, project("new")], pinnedProjects: new Set([pin("pinned")]) });
  return { modal, events, saved: () => plain(saved), dispose: () => runtime.dispose() };
}

test("confirmation intersects the snapshot with fresh projects, pins and all workspace kinds and reports partial failure once", async () => {
  const calls: unknown[] = [];
  const hiddenProjects = [{ hostId: "other", projectId: "keep" }];
  const review = await dialog(async payload => {
    calls.push(plain(payload));
    return { removed: 1, failures: [{ projectId: "remote", message: "Permission denied" }], hiddenProjects };
  });
  const { confirm } = review.modal.tree().props.state;
  await Promise.all([confirm(), confirm()]);
  assert.deepEqual(calls, [{ hostId: "local", projects: [{ projectId: "d", rootPath: "/d" }, { projectId: "remote", rootPath: "/remote" }] }]);
  assert.deepEqual(review.events, [
    ["error", "Removed 1 · Skipped 6 · Failed 1\nName remote · Permission denied"], ["invalidate", ["projectOrder", 2]], "close",
  ]);
  assert.deepEqual(review.saved(), { order: ["offline", "mine"], nodes: { mine: ["a"] }, hosts: ["a"], hiddenProjects });
  review.dispose();
});

test("a lost host skips the whole review without a request, and an RPC failure closes and refreshes once", async () => {
  const skipped = await dialog(async () => assert.fail("unexpected delete"));
  skipped.modal.update({ ...scope(["d"]), ownHost: null });
  await skipped.modal.tree().props.state.confirm();
  assert.deepEqual(skipped.events, [["show", "Removed 0 · Skipped 8 · Failed 0"], "close"]);
  skipped.dispose();
  const failed = await dialog(async () => { throw new Error("Offline"); });
  await failed.modal.tree().props.state.confirm();
  assert.deepEqual(failed.events, [["error", "Removed 0 · Skipped 6 · Failed 0 · Unconfirmed 2\nOffline"], ["invalidate", ["projectOrder", 2]], "close"]);
  failed.dispose();
});

test("bounded sequential requests preserve successes, skips and failures if a later RPC times out", async () => {
  const extra = Array.from({ length: EMPTY_PROJECT_BATCH_SIZE * 2 }, (_, i) => "extra" + i);
  const calls: string[][] = [];
  let finish!: () => void;
  const pending = new Promise<void>(resolve => { finish = resolve; });
  const hiddenProjects = [{ hostId: "local", projectId: "hidden" }];
  const review = await dialog(async payload => {
    const { projects } = deleteEmptyProjects.input.parse(payload);
    calls.push(projects.map(p => p.projectId));
    if (calls.length === 1) {
      await pending;
      return { removed: projects.length - 2, failures: [{ projectId: "d", message: "Denied" }], hiddenProjects };
    }
    throw new Error("RPC timed out");
  }, extra);
  const confirmation = review.modal.tree().props.state.confirm();
  assert.equal(calls.length, 1);
  assert.ok(review.modal.tree().props.state.pending);
  finish();
  await confirmation;
  assert.deepEqual(calls, [["d", "remote", ...extra.slice(0, 4)], extra.slice(4, 16)]);
  assert.deepEqual(review.events, [
    ["error", "Removed 4 · Skipped 15 · Failed 1 · Unconfirmed 12\nRPC timed out"], ["invalidate", ["projectOrder", 2]], "close",
  ]);
  assert.deepEqual(review.saved().hiddenProjects, hiddenProjects);
  review.dispose();
});

test("a native archive warning takes priority over a success toast and stops later calls", async () => {
  let requests = 0;
  const review = await dialog(async () => {
    requests++;
    return { removed: 1, failures: [], archivedWorkspaces: { projectId: "d", ids: ["ws1", "ws2"] } };
  }, ["e", "f", "g", "h", "i"]);
  await review.modal.tree().props.state.confirm();
  assert.equal(requests, 1);
  const [kind, message] = review.events[0] as string[];
  assert.equal(kind, "error");
  assert.match(message, /Removed 1 .*Skipped 12 .*Failed 0/);
  assert.match(message, /Name d.*archived 2/);
  review.dispose();
});

test("the server deadline preserves confirmed results and distinguishes the in-flight project from skips", async () => {
  const review = await dialog(async () => ({
    removed: 1, failures: [], stopped: "timeout", unconfirmedProjectId: "remote",
  }));
  await review.modal.tree().props.state.confirm();
  assert.deepEqual(review.events, [
    ["error", "Removed 1 · Skipped 6 · Failed 0 · Unconfirmed 1\nCleanup timed out. Check the project list before retrying. · Name remote"],
    ["invalidate", ["projectOrder", 2]], "close",
  ]);
  review.dispose();
});
