import assert from "node:assert/strict";
import { test } from "node:test";
import type { ProjectRef, WorkspaceRef } from "@getpaseo/plugin/client";
import type { Palette } from "../client/look.ts";
import { sidebarText } from "../client/sidebar-strings.ts";
import { createKeyedStore, type KeyedStore } from "../client/keyed-store.ts";
import * as trees from "../shared/tree.ts";
import { createReact, loadClient, textOf, type El } from "./helpers/client-sandbox.ts";

type Module = typeof import("../client/sidebar/archive-navigation.tsx");
type Snapshot = Parameters<Module["useArchiveNavigation"]>[0];
const project = (id: string, hostId = "local"): ProjectRef =>
  ({ kind: "project", id, hostId, key: hostId + ":" + id });
const workspace = (id: string, hostId = "local"): WorkspaceRef =>
  ({ kind: "workspace", id, hostId, key: hostId + ":" + id });

const home = project("home");
const other = project("other");
const a = workspace("a");
const b = workspace("b");
const c = workspace("c");
const away = workspace("away");
const remote = workspace("a", "remote");

function setup(undo: (ref: string) => Promise<boolean> = async () => true) {
  const calls: string[] = [];
  const messages: string[] = [];
  const { react, mount } = createReact();
  const opened: Array<WorkspaceRef | ProjectRef> = [];
  const errors: string[] = [];
  const timers = new Set<() => void>();
  let dispose: () => void = () => assert.fail("missing cleanup");
  const api = loadClient<Module>("client/sidebar/archive-navigation.tsx", [], {
    react: {
      ...react,
      useLayoutEffect(effect: () => (() => void) | undefined) {
        const cleanup = effect();
        if (cleanup) dispose = cleanup;
      },
    },
    globals: {
      setTimeout(fn: () => void, ms: number) {
        assert.equal(ms, 10_000);
        timers.add(fn);
        return fn;
      },
      clearTimeout(fn: () => void) { timers.delete(fn); },
    },
    modules: {
      "../keyed-store": {
        createKeyedStore,
        useKeyed: (store: KeyedStore<WorkspaceRef>, key: string) => store.get(key),
      },
      "../sidebar-strings": { sidebarText },
      "../../shared/tree": trees,
      "@getpaseo/plugin/client": {
        useRpc: () => async ({ hostId, workspaceId }: { hostId: string; workspaceId: string }) => {
          const key = hostId + ":" + workspaceId;
          calls.push(key);
          return { done: await undo(key) };
        },
        useTranslation: (v: { resources: { en: Record<string, string> } }) =>
          ({ t: (key: string, args?: { n: number }) => v.resources.en[key].replace("{{n}}", String(args?.n)) }),
      },
      "@getpaseo/plugin/client/ui": { useToast: () => ({ error: (s: string) => errors.push(s), show: (s: string) => messages.push(s) }) },
    },
  });
  const refs = [a, b, c, away, remote];
  const snapshot: Snapshot = {
    projects: [home, other, project("home", "remote")],
    workspaceRefs: new Map(refs.map((ref) => [ref.key, ref])),
    // An alias must not let a workspace from a different host through.
    workspaceProject: new Map(refs.map((ref) => [ref.key, ref === away ? other.key : home.key])),
    view: {
      active: { workspace: null, agent: null },
      navigation: {
        openWorkspace(ref) { opened.push(ref); },
        openProject(ref) { opened.push(ref); },
        openAgent() { assert.fail("must not select a chat"); },
        openTerminal() { assert.fail("must not select a terminal"); },
      },
    },
  };
  const controller = mount(api.useArchiveNavigation, snapshot);
  const nav: ReturnType<Module["useArchiveNavigation"]> = controller.tree();
  function visit(ref: WorkspaceRef | null, changes?: Partial<Snapshot>) {
    const next = { ...snapshot, view: { ...snapshot.view, active: { workspace: ref, agent: null } }, ...changes };
    assert.equal(controller.update(next), nav);
  }
  const recovery = () => api.ArchiveRecovery({ navigation: nav, p: {} as Palette }) as El | null;
  return { nav, visit, recovery, dispose: () => dispose(), opened, errors, timers, snapshot, calls, messages };
}

test("archive returns to the most recently revisited workspace on the same host and project", async () => {
  const { visit, nav, opened, recovery, snapshot } = setup();
  for (const ref of [a, b, a, away, remote, c]) visit(ref);
  const run = nav.start([c.key]);
  // The host has already removed c. The route still points at c.
  visit(c, {
    workspaceRefs: new Map([...snapshot.workspaceRefs].filter(([key]) => key !== c.key)),
    workspaceProject: new Map([...snapshot.workspaceProject].filter(([key]) => key !== c.key)),
  });
  run.succeeded(c.key);
  run.finish();
  assert.deepEqual(opened, [a]);
  visit(a);
  assert.match(textOf(recovery()), /undo workspace archive/i);
  await recovery()!.props.onPress();
  assert.deepEqual(opened, [a, c]);
  assert.equal(recovery(), null);
});

test("a batch excludes successful archives even with stale refs and navigates once at completion", () => {
  const { visit, nav, opened } = setup();
  for (const ref of [a, b, c]) visit(ref);
  const run = nav.start([b.key, c.key]);
  run.succeeded(c.key);
  run.succeeded(b.key);
  assert.deepEqual(opened, []);
  run.finish();
  run.finish();
  assert.deepEqual(opened, [a]);
});

test("removed and never visited workspaces cannot displace the new-workspace page", () => {
  const { visit, nav, opened } = setup();
  visit(a);
  visit(c);
  const run = nav.start([c.key]);
  visit(c, { workspaceRefs: new Map([[b.key, b]]) });
  run.succeeded(c.key);
  run.finish();
  assert.deepEqual(opened, [home]);
});

test("a background workspace offers recovery without navigating, then expires", () => {
  const { visit, nav, opened, recovery, timers } = setup();
  visit(a);
  const run = nav.start([b.key]);
  run.succeeded(b.key);
  run.finish();
  assert.deepEqual(opened, []);
  const button = recovery()!;
  assert.ok(button);
  for (const expire of timers) expire();
  assert.equal(recovery(), null);
  button.props.onPress();
  assert.deepEqual(opened, []);
});

test("failed active archive and chat-only actions never navigate or enter the undo target set", async () => {
  const { visit, nav, opened, recovery, calls } = setup();
  visit(a);
  const batch = nav.start([a.key, b.key]);
  batch.succeeded(b.key);
  batch.finish();
  const chat = nav.start([]);
  chat.succeeded(a.key);
  chat.finish();
  await recovery()!.props.onPress();
  assert.deepEqual(calls, [b.key]);
  assert.deepEqual(opened, []);
  assert.equal(recovery(), null);
});

test("navigation intent and leaving then returning both cancel automatic routing", () => {
  for (const which of ["intent", "leave", "return"]) {
    const { visit, nav, opened } = setup();
    visit(a);
    const run = nav.start([a.key]);
    if (which === "intent") nav.leave();
    else visit(null);
    if (which === "return") visit(a);
    run.succeeded(a.key);
    run.finish();
    assert.deepEqual(opened, []);
  }
});

test("disposal cancels recovery and ignores archive completion after remount", () => {
  const { visit, nav, opened, recovery, timers, dispose } = setup();
  visit(a);
  const old = nav.start([b.key]);
  old.succeeded(b.key);
  old.finish();
  const run = nav.start([a.key]);
  dispose();
  visit(a);
  run.succeeded(a.key);
  run.finish();
  assert.equal(timers.size, 0);
  assert.equal(recovery(), null);
  assert.deepEqual(opened, []);
});

test("host navigation failure offers archive instructions without failing the archive", async () => {
  const { visit, nav, snapshot, errors, recovery } = setup(async () => false);
  snapshot.view.navigation.openProject = () => { throw new Error("disconnected"); };
  snapshot.view.navigation.openWorkspace = () => { throw new Error("disconnected"); };
  visit(a);
  const run = nav.start([a.key]);
  run.succeeded(a.key);
  run.finish();
  assert.match(errors[0], /Archived workspaces/);
  await recovery()!.props.onPress();
  assert.match(errors[1], /Archived workspaces/);
  assert.match(textOf(recovery()), /open workspace to unarchive/i);
  await recovery()!.props.onPress();
  assert.match(errors[2], /Archived workspaces/);
});

test("undo deduplicates a mixed-host batch, disables repeat clicks and only offers its failed target", async () => {
  const { visit, nav, opened, recovery, errors, calls } = setup(async (key) => {
    if (key === remote.key) throw new Error("host disconnected");
    return true;
  });
  visit(a);
  const run = nav.start([a.key, a.key, b.key, remote.key]);
  run.succeeded(a.key);
  run.succeeded(remote.key);
  run.succeeded(a.key);
  run.finish();
  visit(null);
  const button = recovery()!;
  assert.match(textOf(button), /2 workspaces/);
  const sent = button.props.onPress();
  assert.equal(recovery()!.props.disabled, true);
  await button.props.onPress();
  await sent;
  assert.deepEqual(calls, [a.key, remote.key]);
  assert.deepEqual(opened, [home]);
  assert.match(errors[0], /1 may still/);
  await recovery()!.props.onPress();
  assert.deepEqual(opened, [home, remote]);
});

test("undo returns from the project page only while the user is still there", async () => {
  for (const change of ["stay", "switch", "leave", "dispose"]) {
    const { visit, nav, opened, recovery, messages, dispose } = setup();
    visit(a);
    const run = nav.start([a.key]);
    run.succeeded(a.key);
    run.finish();
    visit(null);
    const undo = recovery()!.props.onPress();
    if (change === "switch") { visit(b); visit(null); }
    if (change === "leave") nav.leave();
    if (change === "dispose") dispose();
    await undo;
    assert.deepEqual(opened, change === "stay" ? [home, a] : [home]);
    assert.equal(recovery(), null);
    assert.equal(messages.length, change === "dispose" ? 0 : 1);
  }
});

test("a later archive supersedes pending recovery without applying the old result to the new target", async () => {
  const { visit, nav, recovery, calls, opened } = setup();
  visit(a);
  const first = nav.start([a.key]);
  first.succeeded(a.key);
  first.finish();
  visit(null);
  const undo = recovery()!.props.onPress();
  const second = nav.start([c.key]);
  second.succeeded(c.key);
  second.finish();
  await undo;
  assert.deepEqual(opened, [home]);
  await recovery()!.props.onPress();
  assert.deepEqual(calls, [a.key, c.key]);
});

test("unconfirmed batch offers archive history instead of jumping to an arbitrary workspace", async () => {
  const { visit, nav, recovery, errors, opened } = setup(async () => false);
  visit(c);
  const run = nav.start([a.key, b.key]);
  run.succeeded(a.key);
  run.succeeded(b.key);
  run.finish();
  await recovery()!.props.onPress();
  assert.equal(recovery(), null);
  assert.match(errors[0], /Archived workspaces.*2 may still/);
  assert.deepEqual(opened, []);
});

test("archiving an active project-less workspace prefers another project-less visit, falls back to same-host visit, and never errors when empty", () => {
  const { visit, nav, opened, errors, snapshot } = setup();
  const orphanA = workspace("orphan-a");
  const orphanB = workspace("orphan-b");
  const noProj = "no-project:local";
  const refs = new Map([...snapshot.workspaceRefs, [orphanA.key, orphanA], [orphanB.key, orphanB]]);
  const owners = new Map([...snapshot.workspaceProject, [orphanA.key, noProj], [orphanB.key, noProj]]);

  visit(a, { workspaceRefs: refs, workspaceProject: owners });
  visit(orphanA, { workspaceRefs: refs, workspaceProject: owners });
  visit(orphanB, { workspaceRefs: refs, workspaceProject: owners });
  const run1 = nav.start([orphanB.key]);
  run1.succeeded(orphanB.key);
  run1.finish();
  assert.deepEqual(opened, [orphanA]);
  assert.deepEqual(errors, []);

  visit(orphanA, { workspaceRefs: refs, workspaceProject: owners });
  const run2 = nav.start([orphanA.key]);
  run2.succeeded(orphanA.key);
  run2.finish();
  assert.deepEqual(opened, [orphanA, a]);
  assert.deepEqual(errors, []);

  // When no other workspace on the host was visited, archiving the only project-less workspace stays quiet.
  const isolated = setup();
  const solo = workspace("solo");
  const soloRefs = new Map([[solo.key, solo]]);
  const soloOwners = new Map([[solo.key, noProj]]);
  isolated.visit(solo, { workspaceRefs: soloRefs, workspaceProject: soloOwners });
  const run3 = isolated.nav.start([solo.key]);
  run3.succeeded(solo.key);
  run3.finish();
  assert.deepEqual(isolated.opened, []);
  assert.deepEqual(isolated.errors, []);
});

test("undo returns to a project-less workspace after falling back to another workspace on its host", async () => {
  const { visit, nav, opened, recovery, snapshot } = setup();
  const orphan = workspace("orphan");
  const refs = new Map([...snapshot.workspaceRefs, [orphan.key, orphan]]);
  const owners = new Map([...snapshot.workspaceProject, [orphan.key, "no-project:local"]]);
  visit(a, { workspaceRefs: refs, workspaceProject: owners });
  visit(orphan, { workspaceRefs: refs, workspaceProject: owners });
  const run = nav.start([orphan.key]);
  run.succeeded(orphan.key);
  run.finish();
  assert.deepEqual(opened, [a]);
  visit(a, { workspaceRefs: refs, workspaceProject: owners });
  await recovery()!.props.onPress();
  assert.deepEqual(opened, [a, orphan]);
});
