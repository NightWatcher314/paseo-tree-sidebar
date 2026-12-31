import "./helpers/isolated-home.ts";
import fsPromises from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
// Use a fake daemon and a temporary home for preferences and real Git worktrees.
import { after, before, beforeEach, describe, test } from "node:test";
import { execFileSync } from "node:child_process";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { PluginServerContext } from "@getpaseo/plugin/server";
import { getProjectOrder, MAX_SAVED_NODE_GROUPS, projectOrderKey, saveNodeOrders, setNodeOrder, setProjectOrder } from "../shared/project-order.ts";
import { deleteEmptyProjects, deleteProject, hiddenProjectKey, hideProject, removeProject, unhideProject } from "../shared/project-rpc.ts";
import { clearOwnHostId } from "../server/core/host-id.ts";
import { createLocalDaemonPool, type LocalDaemon } from "../server/core/local-daemon.ts";
import { getWorktreeInfo } from "../server/core/worktree.ts";

type Handler = (input: unknown, context?: unknown) => Promise<unknown>;
interface Hidden { hostId: string; projectId: string }
interface Result { ok: true; hiddenProjects: Hidden[] }

describe("project hide / unhide / remove", () => {
  const savedEnv = { ...process.env };
  const handlers = new Map<string, Handler>();
  let root: string;
  let home: string;
  let store: string;
  let daemonServerId = "srv_a";
  let removedIds: string[] = [];
  let daemonRemovedWorkspaces: string[] = [];
  let onRemove: ((projectId: string) => void | Promise<void>) | undefined;
  let touched: string[] = [];

  /** A context whose Paseo API must never be used: any access is recorded and fails. */
  const daemon = () => ({
    paseo: new Proxy({} as Record<string, unknown>, {
      get(_target, key) {
        touched.push(String(key));
        throw new Error(`unexpected Paseo API use: ${String(key)}`);
      },
    }),
  });
  const call = (rpc: { name: string }, input: unknown, context?: unknown) => handlers.get(rpc.name)!(input, context);
  const hide = (input: Record<string, unknown>, context?: unknown) => call(hideProject, hideProject.input.parse(input), context) as Promise<Result>;
  const unhide = (input: Record<string, unknown>, context?: unknown) => call(unhideProject, unhideProject.input.parse(input), context) as Promise<Result>;
  const getOrder = () => call(getProjectOrder, {}) as Promise<{ order: string[]; nodes: Record<string, string[]>; hiddenProjects: Hidden[] }>;
  const onDisk = () => JSON.parse(readFileSync(store, "utf8"));
  const A = daemon();

  before(async () => {
    root = realpathSync(mkdtempSync(join(tmpdir(), "tree-sidebar-project-hide-")));
    home = join(root, "home");
    mkdirSync(home);
    store = join(home, "tree-sidebar", "project-order.json");
    // The store reads PASEO_HOME when it is first imported, so this must come before the import.
    process.env.PASEO_HOME = home;
    const pool = createLocalDaemonPool(async (): Promise<LocalDaemon> => ({
      connect: async () => {},
      close: async () => {},
      getLastServerInfoMessage: () => ({ serverId: daemonServerId }),
      clearAgentAttention: async () => {},
      updateAgent: async () => {},
      removeProject: async (projectId: string) => {
        removedIds.push(projectId);
        await onRemove?.(projectId);
        return { removedWorkspaceIds: daemonRemovedWorkspaces };
      },
    }));
    const server = { handle(contract: { name: string }, h: Handler) { handlers.set(contract.name, h); } } as unknown as PluginServerContext;
    const { registerProject } = await import("../server/project.ts");
    const { registerProjectOrder } = await import("../server/project-order.ts");
    registerProject(server, pool);
    registerProjectOrder(server);
    for (const rpc of [hideProject, unhideProject, removeProject, getProjectOrder]) assert.ok(handlers.get(rpc.name), rpc.name);
  });
  beforeEach(() => {
    touched = [];
    daemonServerId = "srv_a";
    removedIds = [];
    daemonRemovedWorkspaces = [];
    onRemove = undefined;
    clearOwnHostId();
    rmSync(join(home, "server-id"), { force: true });
    rmSync(join(home, "tree-sidebar"), { recursive: true, force: true });
  });
  after(() => {
    for (const key of Object.keys(process.env)) if (!(key in savedEnv)) delete process.env[key];
    Object.assign(process.env, savedEnv);
    rmSync(root, { recursive: true, force: true });
  });

  test("the store lives under the temp PASEO_HOME, never the real home", () => {
    assert.ok(store.startsWith(root));
    assert.equal(process.env.PASEO_HOME, home);
  });

  test("the contract: hostId is optional in the type, but short, whitespace-free and non-empty when present; the key is host scoped", () => {
    for (const rpc of [hideProject, unhideProject, removeProject]) {
      assert.equal(rpc.input.safeParse({ projectId: "p" }).success, true);
      assert.equal(rpc.input.safeParse({ projectId: "p", hostId: "srv_a" }).success, true);
      for (const bad of ["", " ", "a b", " srv_a", "srv_a\n", "x".repeat(257), 3, null]) {
        assert.equal(rpc.input.safeParse({ projectId: "p", hostId: bad }).success, false, `${rpc.name} ${JSON.stringify(bad)}`);
      }
      assert.equal(rpc.input.safeParse({ projectId: "", hostId: "srv_a" }).success, false);
    }
    assert.notEqual(hiddenProjectKey("h1", "p"), hiddenProjectKey("h2", "p"));
    assert.notEqual(hiddenProjectKey("h", "1p"), hiddenProjectKey("h1", "p"), "the boundary cannot be shifted");
  });

  test("hide persists in tree-sidebar/project-order.json and project.order.get returns it", async () => {
    assert.deepEqual((await getOrder()).hiddenProjects, []);
    const out = await hide({ projectId: "p1", hostId: "srv_a" }, A);
    assert.deepEqual(out, { ok: true, hiddenProjects: [{ hostId: "srv_a", projectId: "p1" }] });
    assert.deepEqual(onDisk().hiddenProjects, [{ hostId: "srv_a", projectId: "p1" }]);
    assert.deepEqual((await getOrder()).hiddenProjects, [{ hostId: "srv_a", projectId: "p1" }]);
    assert.deepEqual(getProjectOrder.output.parse(await getOrder()).hiddenProjects, [{ hostId: "srv_a", projectId: "p1" }]);
  });

  test("unhide restores the project; unhiding something that is not hidden is a no-op", async () => {
    await hide({ projectId: "p1", hostId: "srv_a" }, A);
    await hide({ projectId: "p2", hostId: "srv_a" }, A);
    assert.deepEqual((await unhide({ projectId: "p1", hostId: "srv_a" }, A)).hiddenProjects, [{ hostId: "srv_a", projectId: "p2" }]);
    assert.deepEqual((await getOrder()).hiddenProjects, [{ hostId: "srv_a", projectId: "p2" }]);
    assert.deepEqual((await unhide({ projectId: "never", hostId: "srv_a" }, A)).hiddenProjects, [{ hostId: "srv_a", projectId: "p2" }]);
    assert.deepEqual((await unhide({ projectId: "p2", hostId: "srv_a" }, A)).hiddenProjects, []);
    assert.deepEqual(onDisk().hiddenProjects, []);
  });

  test("hide is idempotent: no duplicate entries in the result or the file", async () => {
    for (let i = 0; i < 3; i++) await hide({ projectId: "p1", hostId: "srv_a" }, A);
    assert.deepEqual(onDisk().hiddenProjects, [{ hostId: "srv_a", projectId: "p1" }]);
    assert.equal((await getOrder()).hiddenProjects.length, 1);
  });

  test("the deprecated project.remove behaves as hide, and unhide undoes it", async () => {
    const out = await call(removeProject, removeProject.input.parse({ projectId: "p1", hostId: "srv_a" }), A) as Result;
    assert.deepEqual(out, { ok: true, hiddenProjects: [{ hostId: "srv_a", projectId: "p1" }] });
    assert.deepEqual((await getOrder()).hiddenProjects, [{ hostId: "srv_a", projectId: "p1" }]);
    await call(removeProject, { projectId: "p1", hostId: "srv_a" }, A);
    assert.equal((await getOrder()).hiddenProjects.length, 1, "removing twice does not stack");
    assert.deepEqual((await unhide({ projectId: "p1", hostId: "srv_a" }, A)).hiddenProjects, []);
  });

  test("the same project id on two hosts is hidden and restored independently", async () => {
    await hide({ projectId: "same", hostId: "srv_a" }, A);
    const out = await hide({ projectId: "same", hostId: "srv_b" }, A);
    assert.deepEqual(out.hiddenProjects, [{ hostId: "srv_a", projectId: "same" }, { hostId: "srv_b", projectId: "same" }]);
    assert.deepEqual((await unhide({ projectId: "same", hostId: "srv_a" }, A)).hiddenProjects, [{ hostId: "srv_b", projectId: "same" }]);
    assert.deepEqual((await getOrder()).hiddenProjects, [{ hostId: "srv_b", projectId: "same" }]);
  });

  test("hiding does not disturb the saved order, and ordering edits keep the hidden list", async () => {
    await call(setProjectOrder, setProjectOrder.input.parse({ order: ["a", "b"] }));
    await call(setNodeOrder, setNodeOrder.input.parse({ group: "g", order: ["x", "y"] }));
    await hide({ projectId: "p1", hostId: "srv_a" }, A);
    let stored = onDisk();
    assert.deepEqual([stored.order, stored.nodes, stored.hiddenProjects], [["a", "b"], { g: ["x", "y"] }, [{ hostId: "srv_a", projectId: "p1" }]]);
    await call(setProjectOrder, setProjectOrder.input.parse({ order: ["b", "a"] }));
    await call(setNodeOrder, setNodeOrder.input.parse({ group: "g", order: [] }));
    stored = onDisk();
    assert.deepEqual([stored.order, stored.hiddenProjects], [["b", "a"], [{ hostId: "srv_a", projectId: "p1" }]]);
    await unhide({ projectId: "p1", hostId: "srv_a" }, A);
    assert.deepEqual(onDisk().order, ["b", "a"]);
  });

  test("a sibling draft saves changed groups together and leaves unrelated host and hidden state alone", async () => {
    await call(setProjectOrder, { order: ["offline", "a"] });
    await call(setNodeOrder, { group: "old", order: ["b", "a"] });
    await call(setNodeOrder, { group: "remote", order: ["x"] });
    await hide({ projectId: "p1", hostId: "srv_a" }, A);
    const nodes = { old: [], project: ["second", "first"], nested: ["chat2", "chat1"] };
    await call(saveNodeOrders, saveNodeOrders.input.parse({ nodes }));
    const stored = onDisk();
    assert.deepEqual(stored.nodes, { remote: ["x"], project: nodes.project, nested: nodes.nested });
    assert.deepEqual(stored.order, ["offline", "a"]);
    assert.deepEqual(stored.hiddenProjects, [{ hostId: "srv_a", projectId: "p1" }]);
    const tooMany = Object.fromEntries(Array.from({ length: MAX_SAVED_NODE_GROUPS + 1 }, (_, i) => [i, ["a"]]));
    assert.equal(saveNodeOrders.input.safeParse({ nodes: tooMany }).success, false);
    assert.equal(saveNodeOrders.input.safeParse({ nodes: { bad: [""] } }).success, false);
  });

  test("a transient Windows sharing error preserves the existing order and retries the replacement", { skip: process.platform !== "win32" && "Windows file sharing" }, async (t) => {
    await call(setProjectOrder, setProjectOrder.input.parse({ order: ["saved"] }));
    const renameFile = fsPromises.rename;
    let attempts = 0;
    t.mock.method(fsPromises, "rename", async (source: string, target: string) => {
      if (++attempts === 1) {
        assert.deepEqual(onDisk().order, ["saved"]);
        throw Object.assign(new Error("fixture sharing violation"), { code: "EPERM" });
      }
      await renameFile(source, target);
    });
    syncBuiltinESMExports();
    try {
      await hide({ projectId: "hidden", hostId: "srv_a" }, A);
      assert.equal(attempts, 2);
      assert.deepEqual(onDisk().order, ["saved"]);
      assert.deepEqual(onDisk().hiddenProjects, [{ hostId: "srv_a", projectId: "hidden" }]);
    } finally {
      t.mock.restoreAll();
      syncBuiltinESMExports();
    }
  });

  test("simultaneous hides and order edits do not overwrite each other", async () => {
    await Promise.all([
      ...["p1", "p2", "p3", "p4"].map((projectId) => hide({ projectId, hostId: "srv_a" }, A)),
      call(setProjectOrder, setProjectOrder.input.parse({ order: ["z"] })),
    ]);
    const stored = onDisk();
    assert.deepEqual(stored.hiddenProjects.map((h: Hidden) => h.projectId).sort(), ["p1", "p2", "p3", "p4"]);
    assert.deepEqual(stored.order, ["z"]);
  });

  test("a file from before hiding existed loads with no hidden projects; broken entries are dropped", async () => {
    mkdirSync(join(home, "tree-sidebar"), { recursive: true });
    writeFileSync(store, JSON.stringify({ order: ["a"], nodes: {} }));
    assert.deepEqual(await getOrder(), { order: ["a"], nodes: {}, hiddenProjects: [], hosts: [] });
    writeFileSync(store, JSON.stringify({ order: [], nodes: {}, hiddenProjects: [
      { hostId: "srv_a", projectId: "ok" }, { hostId: "srv_a", projectId: "ok" }, { hostId: "", projectId: "x" }, { projectId: "y" }, "junk", null,
    ] }));
    assert.deepEqual((await getOrder()).hiddenProjects, [{ hostId: "srv_a", projectId: "ok" }]);
    writeFileSync(store, JSON.stringify({ order: [], nodes: {}, hiddenProjects: "nope" }));
    assert.deepEqual((await getOrder()).hiddenProjects, []);
  });

  describe("any project host is accepted", () => {
    for (const [name, rpc] of [["hide", hideProject], ["unhide", unhideProject], ["remove", removeProject]] as const) {
      test(`${name}: a host other than the daemon's own, or an offline one, is stored as given; no host lookup happens`, async () => {
        const out = await call(rpc, rpc.input.parse({ projectId: "p1", hostId: "srv_elsewhere" }), A) as Result;
        assert.deepEqual(out.hiddenProjects, name === "unhide" ? [] : [{ hostId: "srv_elsewhere", projectId: "p1" }]);
        assert.deepEqual(touched, []);
      });
      test(`${name}: works with no Paseo context at all, and with a daemon that cannot name itself`, async () => {
        const out = await call(rpc, rpc.input.parse({ projectId: "p1", hostId: "srv_x" })) as Result;
        assert.equal(out.ok, true);
        assert.equal(existsSync(join(home, "server-id")), false, "no host id file was needed");
      });
    }

    test("hide and unhide of another host's project persist and round-trip through project.order.get", async () => {
      await hide({ projectId: "remote", hostId: "srv_other" }, A);
      await hide({ projectId: "local", hostId: "srv_a" }, A);
      assert.deepEqual(onDisk().hiddenProjects, [{ hostId: "srv_other", projectId: "remote" }, { hostId: "srv_a", projectId: "local" }]);
      assert.deepEqual((await unhide({ projectId: "remote", hostId: "srv_other" }, A)).hiddenProjects, [{ hostId: "srv_a", projectId: "local" }]);
      assert.deepEqual((await getOrder()).hiddenProjects, [{ hostId: "srv_a", projectId: "local" }]);
    });

    test("the longest allowed host id works", async () => {
      const hostId = "h".repeat(256);
      assert.deepEqual((await hide({ projectId: "p1", hostId }, A)).hiddenProjects, [{ hostId, projectId: "p1" }]);
    });
  });

  describe("only the syntax is checked, and a bad request writes nothing", () => {
    const bad: [string, unknown][] = [["missing", undefined], ["empty", ""], ["spaces", "   "], ["inner space", "a b"], ["leading space", " srv"], ["newline", "srv\n"], ["over 256", "x".repeat(257)]];
    const rejected = async (run: () => Promise<unknown>) => {
      await assert.rejects(run, /target host is required and must be 1–256 characters without whitespace/);
      assert.equal(existsSync(store), false, "nothing was written");
    };

    for (const [name, rpc] of [["hide", hideProject], ["unhide", unhideProject], ["remove", removeProject]] as const) {
      for (const [label, hostId] of bad) {
        test(`${name}: ${label} hostId is rejected by the handler itself, before any write`, async () => {
          // The handler is called directly: the schema is bypassed, as a client of any version could.
          await rejected(() => call(rpc, { projectId: "p1", ...(hostId === undefined ? {} : { hostId }) }, A));
        });
      }
      test(`${name}: the input schema agrees`, () => {
        for (const [label, hostId] of bad) {
          assert.equal(rpc.input.safeParse({ projectId: "p1", ...(hostId === undefined ? {} : { hostId }) }).success, hostId === undefined, label);
        }
      });
    }

    test("a rejected request leaves existing hidden state byte-for-byte untouched", async () => {
      await hide({ projectId: "p1", hostId: "srv_a" }, A);
      const before = readFileSync(store, "utf8");
      for (const [, hostId] of bad) {
        await assert.rejects(call(hideProject, { projectId: "p2", hostId }, A));
        await assert.rejects(call(unhideProject, { projectId: "p1", hostId }, A));
        await assert.rejects(call(removeProject, { projectId: "p1", hostId }, A));
      }
      assert.equal(readFileSync(store, "utf8"), before);
    });
  });

  test("no path ever touches the local daemon or any Paseo SDK API", async () => {
    await hide({ projectId: "p1", hostId: "srv_a" }, A);
    await hide({ projectId: "p1", hostId: "srv_other" }, A);
    await unhide({ projectId: "p1", hostId: "srv_a" }, A);
    await call(removeProject, { projectId: "p1", hostId: "srv_other" }, A);
    await assert.rejects(call(hideProject, { projectId: "p1" }, A));
    await assert.rejects(call(unhideProject, { projectId: "p1", hostId: "" }, A));
    await call(hideProject, { projectId: "p1", hostId: "srv_c" });
    assert.deepEqual(removedIds, []);
    assert.deepEqual(touched, [], "not even paseo.hosts is used");
  });

  describe("project.delete removes the project from Paseo, on this host only", () => {
    /** A daemon that names itself through paseo.hosts, as Paseo does. */
    const self = (serverId: string) => ({ paseo: { hosts: { list: async () => ({ self: { serverId } }) } } });

    function cleanup(ids: string[], occupied: string[] = []) {
      const hostId = "srv_a";
      const projects = ids.map(projectId => ({ projectId, rootPath: join(home, projectId) }));
      const records = [...ids, ...occupied].map(projectId => ({ projectId, projectRootPath: join(home, projectId) }));
      let update: (event: unknown) => void;
      let projectUpdate: (event: unknown) => void;
      let subscribed = false;
      let released = false;
      const context = { paseo: {
        ...self(hostId).paseo,
        projects: {
          list: async () => ({ projects: records }),
          subscribe(listener: typeof projectUpdate) {
            projectUpdate = listener;
            subscribed = true;
            return () => { subscribed = false; };
          },
        },
        workspaces: { list: async () => ({
          entries: occupied.map(projectId => ({ projectId, background: true })), pageInfo: { hasMore: false }, subscription: {
            subscribe(observer: { update(event: unknown): void }) { update = observer.update; },
            async release() { released = true; },
          },
        }) },
      } };
      return {
        async run() {
          const input = deleteEmptyProjects.input.parse({ hostId, projects });
          const output = await call(deleteEmptyProjects, input, context);
          assert.ok(released && !subscribed);
          return deleteEmptyProjects.output.parse(output);
        },
        newProject(projectId: string, projectRootPath: string) {
          const project = { projectId, projectRootPath };
          records.push(project);
          projectUpdate({ kind: "upsert", project });
        },
        workspace(projectId: string, projectRootPath?: string) {
          update({ type: "workspace_update", payload: { kind: "upsert", workspace: { projectId, projectRootPath, background: true } } });
        },
      };
    }

    async function prepareCheckout(suffix: string) {
      const mainId = "main-" + suffix;
      const linkedId = "linked-" + suffix;
      const main = join(home, mainId);
      const linked = join(home, linkedId);
      mkdirSync(main);
      mkdirSync(linked);
      const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith("GIT_")));
      const git = (...args: string[]) => execFileSync("git", ["-c", "user.name=Test", "-c", "user.email=test@example.invalid", ...args],
        { cwd: main, env: { ...env, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null" } });
      git("init", "-q", "-b", "main");
      git("commit", "-q", "--allow-empty", "-m", "test");
      assert.equal((await getWorktreeInfo(linked)).kind, "none", "prime the cache before the checkout exists");
      return { mainId, linkedId, linked, create: () => git("worktree", "add", "-q", "--detach", linked) };
    }

    test("initial cleanup bypasses a cached none and protects the main project of an occupied checkout", async () => {
      const { mainId, linkedId, linked, create } = await prepareCheckout("initial");
      create();
      assert.equal((await getWorktreeInfo(linked)).kind, "none", "the cached result is stale");
      const result = await cleanup([mainId, "empty"], [linkedId]).run();
      assert.deepEqual(result, { removed: 1, failures: [], hiddenProjects: [] });
      assert.deepEqual(removedIds, ["empty"]);
    });

    for (const notifyProject of [true, false]) {
      test(`a linked checkout created during removal protects its main project (project event: ${notifyProject})`, async () => {
        const { mainId, linkedId, linked, create } = await prepareCheckout(String(notifyProject));
        const batch = cleanup(["first", mainId, "last"]);
        onRemove = key => {
          if (key !== "first") return;
          create();
          if (notifyProject) batch.newProject(linkedId, linked);
          batch.workspace(linkedId, notifyProject ? undefined : linked);
        };
        assert.deepEqual(await batch.run(), { removed: 2, failures: [], hiddenProjects: [] });
        assert.deepEqual(removedIds, ["first", "last"]);
      });
    }

    test("an unknown owner with no resolvable checkout stops further deletions", async () => {
      const batch = cleanup(["first", "second"]);
      onRemove = () => batch.workspace("unknown");
      assert.equal((await batch.run()).stopped, "ownership");
      assert.deepEqual(removedIds, ["first"]);
    });

    test("a new project's root alone is insufficient if Git cannot verify the checkout", async () => {
      const batch = cleanup(["first", "second"]);
      onRemove = () => batch.newProject("new", join(home, "unavailable"));
      assert.equal((await batch.run()).stopped, "ownership");
      assert.deepEqual(removedIds, ["first"]);
    });

    test("pins and hides changed by another client take effect between removals, including final hidden state", async () => {
      const batch = cleanup(["first", "hidden", "pinned", "last"]);
      onRemove = async key => {
        if (key === "first") {
          await hide({ hostId: "srv_a", projectId: "hidden" });
          writeFileSync(join(home, "tree-sidebar", "sidebar-state.json"), JSON.stringify({
            pinnedProjects: [projectOrderKey("srv_a", join(home, "pinned"))],
          }));
        }
        if (key === "last") await hide({ hostId: "other", projectId: "another" });
      };
      const result = await batch.run();
      assert.deepEqual(removedIds, ["first", "last"]);
      assert.deepEqual(result.hiddenProjects, [{ hostId: "srv_a", projectId: "hidden" }, { hostId: "other", projectId: "another" }]);
    });

    test("a workspace restored during native removal is reported with its project and stops the batch", async () => {
      daemonRemovedWorkspaces = ["restored", "another"];
      const result = await cleanup(["first", "second"]).run();
      assert.deepEqual(result.archivedWorkspaces, { projectId: "first", ids: daemonRemovedWorkspaces });
      assert.equal(result.removed, 1);
      assert.deepEqual(removedIds, ["first"]);
    });

    test("a blocked removal reports already archived workspaces as well as the failure and stops the batch", async () => {
      const ids = ["archived-1", "archived-2"];
      onRemove = key => {
        if (key === "blocked") throw Object.assign(new Error("workspace busy"), {
          name: "ProjectRemoveBlockedError", removedWorkspaceIds: ids,
        });
      };
      const result = await cleanup(["first", "blocked", "never"]).run();
      assert.deepEqual(removedIds, ["first", "blocked"]);
      assert.deepEqual(result, {
        removed: 1, failures: [{ projectId: "blocked", message: "workspace busy" }], hiddenProjects: [],
        archivedWorkspaces: { projectId: "blocked", ids },
      });
    });

    test("a blocked removal with no archived workspaces allows the next project to proceed", async () => {
      onRemove = key => {
        if (key === "blocked") throw Object.assign(new Error("workspace busy"), { removedWorkspaceIds: [] });
      };
      const result = await cleanup(["blocked", "next"]).run();
      assert.deepEqual(removedIds, ["blocked", "next"]);
      assert.deepEqual(result, {
        removed: 1, failures: [{ projectId: "blocked", message: "workspace busy" }], hiddenProjects: [],
      });
    });

    test("the 20s budget covers the whole call and late native completion cannot start another deletion", async t => {
      t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
      let started!: () => void;
      const deleting = new Promise<void>(resolve => { started = resolve; });
      let finish!: () => void;
      const pending = new Promise<void>(resolve => { finish = resolve; });
      onRemove = async key => {
        if (key === "first") t.mock.timers.tick(12_000);
        if (key === "slow") { started(); await pending; }
      };
      const request = cleanup(["first", "slow", "never"]).run();
      await deleting;
      t.mock.timers.tick(8_000);
      const result = await request;
      assert.equal(result.stopped, "timeout");
      assert.equal(result.removed, 1);
      assert.equal(result.unconfirmedProjectId, "slow");
      finish();
      await new Promise(resolve => setImmediate(resolve));
      assert.deepEqual(removedIds, ["first", "slow"]);
    });

    test("bulk cleanup reads every page, protects late owners and continues after a failed deletion without writing order", async () => {
      const { CHAT_DIR } = await import("../server/chat.ts");
      const hostId = "srv_a";
      const ids = ["visible", "hidden", "pinned", "chat", "gone", "changed", "bg", "archiving", "late", "bad", "last"];
      const projects = ids.map(projectId => ({ projectId, rootPath: projectId === "chat" ? CHAT_DIR : join(home, projectId) }));
      const input = deleteEmptyProjects.input.parse({ hostId, projects: [...projects, projects[0]] });
      await assert.rejects(call(deleteEmptyProjects, { ...input, hostId: "remote" }, self(hostId)), /own host/);
      await hide({ hostId, projectId: "hidden" });
      await call(setProjectOrder, { order: ["offline", "visible"] });
      const saved = onDisk();
      writeFileSync(join(home, "tree-sidebar", "sidebar-state.json"), JSON.stringify({
        pinnedProjects: [projectOrderKey(hostId, join(home, "pinned"))],
      }));
      const pages: (string | undefined)[] = [];
      let released = false;
      let update: (event: unknown) => void;
      const context = { paseo: {
        ...self(hostId).paseo,
        projects: { list: async () => ({
          projects: projects.filter(p => p.projectId !== "gone").map(({ projectId, rootPath }) =>
            ({ projectId, projectRootPath: projectId === "changed" ? "/different" : rootPath })),
        }) },
        workspaces: { list: async ({ page, includeBackground }: { page: { cursor?: string }; includeBackground: boolean }) => {
          assert.equal(includeBackground, true);
          pages.push(page.cursor);
          if (page.cursor) return { entries: [{ projectId: "archiving", archivingAt: "now" }], pageInfo: { hasMore: false } };
          return {
            entries: [{ projectId: "bg", background: true }], pageInfo: { hasMore: true, nextCursor: "second" },
            subscription: {
              subscribe(observer: { update(event: unknown): void }) { update = observer.update; },
              async release() { released = true; },
            },
          };
        } },
      } };
      onRemove = key => {
        if (key === "visible") update({ type: "workspace_update", payload: { kind: "upsert", workspace: { projectId: "late" } } });
        if (key === "bad") throw new Error("denied");
      };
      const result = deleteEmptyProjects.output.parse(await call(deleteEmptyProjects, input, context));
      assert.deepEqual(result, { removed: 2, failures: [{ projectId: "bad", message: "denied" }], hiddenProjects: saved.hiddenProjects });
      assert.deepEqual(removedIds, ["visible", "bad", "last"]);
      assert.deepEqual(pages, [undefined, "second"]);
      assert.ok(released);
      assert.deepEqual(onDisk(), saved);
    });

    test("incomplete workspace pages abort cleanup and release the subscription", async () => {
      let released = false;
      await assert.rejects(call(deleteEmptyProjects, { hostId: "srv_a", projects: [{ projectId: "p", rootPath: home }] }, {
        paseo: {
          ...self("srv_a").paseo,
          projects: { list: async () => ({ projects: [{ projectId: "p", projectRootPath: home }] }) },
          workspaces: { list: async () => ({
            entries: [], pageInfo: { hasMore: true, nextCursor: null },
            subscription: { subscribe() {}, async release() { released = true; } },
          }) },
        },
      }), /Incomplete workspace list/);
      assert.ok(released);
      assert.deepEqual(removedIds, []);
    });

    test("a project on another host is refused before any daemon call runs", async () => {
      await assert.rejects(call(deleteProject, { projectId: "p1", hostId: "srv_other" }, self("srv_a")), /own host/);
      assert.deepEqual(removedIds, []);
    });

    test("an unknown own host refuses too", async () => {
      await assert.rejects(call(deleteProject, { projectId: "p1", hostId: "srv_a" }, A), /own host/);
      assert.deepEqual(removedIds, []);
    });

    test("refuses if the connected local daemon reports a different serverId", async () => {
      daemonServerId = "srv_mismatch";
      await assert.rejects(call(deleteProject, { projectId: "p1", hostId: "srv_a" }, self("srv_a")), /own host/);
      assert.deepEqual(removedIds, []);
    });

    test("on this host it calls removeProject over the local daemon connection and unhides the project", async () => {
      daemonRemovedWorkspaces = ["ws_1", "ws_2"];
      await hide({ projectId: "p1", hostId: "srv_a" }, A);
      await hide({ projectId: "p2", hostId: "srv_a" }, A);
      const out = (await call(deleteProject, { projectId: "p1", hostId: "srv_a" }, self("srv_a"))) as {
        ok: true;
        removedWorkspaces: number;
        hiddenProjects: Hidden[];
      };
      assert.deepEqual(removedIds, ["p1"]);
      assert.deepEqual(out, { ok: true, removedWorkspaces: 2, hiddenProjects: [{ hostId: "srv_a", projectId: "p2" }] });
    });
  });
});
