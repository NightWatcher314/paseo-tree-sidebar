import { chatPathKey, chatProjects } from "../shared/chat/paths.ts";
import { projectSections, visibleProjectBlocks } from "../client/sidebar-visibility.ts";
import { CHAT_DIR, registerChat } from "../server/chat.ts";
import type { LocalDaemon } from "../server/core/local-daemon.ts";
import { test } from "node:test";
import assert from "node:assert/strict";
import { effectiveOlderScope, sidebarSettingsSchema } from "../shared/sidebar-settings.ts";
import { ensureChatDir, remoteChatDir } from "../shared/chat/rpc.ts";
import { createReact, loadClient, plain } from "./helpers/client-sandbox.ts";

test("General is on by default and can be turned off", () => {
  assert.equal(sidebarSettingsSchema.parse({}).showGeneral, true);
  assert.equal(sidebarSettingsSchema.parse({ showGeneral: false }).showGeneral, false);
});

test("chat.ensure-dir answers the path without creating the folder when asked not to", async () => {
  // Older clients send {}; a client with General off sends { create: false }.
  assert.deepEqual(ensureChatDir.input.parse({}), {});
  assert.deepEqual(ensureChatDir.input.parse({ create: false }), { create: false });
  const handlers = new Map<unknown, (input: { create?: boolean }) => Promise<{ path: string }>>();
  registerChat({ handle: (rpc: unknown, handler: never) => handlers.set(rpc, handler) } as never, {} as never);
  const answer = await handlers.get(ensureChatDir)!({ create: false });
  assert.equal(answer.path, CHAT_DIR);
});

test("an unresolved setting cannot create a chat directory with the default value", () => {
  const calls: boolean[] = [];
  const { useChatDir } = loadClient("client/chat.tsx", [], {
    modules: {
      "@tanstack/react-query": { useQuery: (q: { enabled: boolean; queryFn(): void }) => {
        if (q.enabled) q.queryFn();
        return {};
      } },
      "@getpaseo/plugin/client": { useRpc: () => ({ create }: { create: boolean }) => calls.push(create) },
    },
  });
  useChatDir(true, false);
  assert.deepEqual(calls, []);
  useChatDir(false, true);
  assert.deepEqual(calls, [false]);
  useChatDir(true, true);
  assert.deepEqual(calls, [false, true]);
});

test("with General hidden, the General-only Inactive scope acts as Off; other scopes stay", () => {
  assert.equal(effectiveOlderScope({ olderSessions: "general", showGeneral: false }), "off");
  assert.equal(effectiveOlderScope({ olderSessions: "general", showGeneral: true }), "general");
  assert.equal(effectiveOlderScope({ olderSessions: "all", showGeneral: false }), "all");
  assert.equal(effectiveOlderScope({ olderSessions: "off", showGeneral: true }), "off");
});

const linux = "/vol2/1000/paseo/projects/.paseo-chat";
const windows = "C:\\Users\\Alice\\.paseo-chat";

test("General uses host and complete path, including custom homes, and leaves unrelated folders visible", () => {
  const dirs = new Map([["win", chatPathKey(windows)], ["linux", linux], ["third", "/home/alice/.paseo-chat"]]);
  const group = (key: string, hostId: string, project: string) => ({ key, items: [{ key: project, hostId, id: project }] });
  const groups = [
    group("c:/USERS/Alice\\.PASEO-CHAT/", "win", "w"),
    group(linux + "/", "linux", "l"),
    group(linux, "third", "same-path"),
    group(linux.toUpperCase(), "linux", "case"),
    group("/repo/.paseo-chat", "linux", "nested"),
    group(linux + "/child", "linux", "child"),
    group(windows, "unknown", "unverified"),
  ];
  const { keys, registered } = chatProjects(groups, dirs);
  assert.deepEqual([...keys.keys()], ["w", "l"]);
  assert.deepEqual([...registered], ["win", "linux"]);
  const refs = new Map(groups.flatMap(g => g.items).map(ref => [ref.key, ref]));
  const blocks = [...refs.keys()].map(projectKey => ({ projectKey }));
  assert.deepEqual(visibleProjectBlocks(blocks, refs, new Set()), blocks);
  assert.deepEqual(visibleProjectBlocks(blocks, refs, new Set(), keys), blocks.slice(2));
  assert.equal(chatPathKey("\\\\Nas\\Users\\Alice\\.paseo-chat\\"), "//nas/users/alice/.paseo-chat");
  assert.notEqual(chatPathKey("/home/alice\\.paseo-chat"), "/home/alice/.paseo-chat");
});

test("matching homes on two hosts do not suppress the other host's first chat", () => {
  const dirs = new Map([["a", linux], ["b", linux], ["c", linux]]);
  const { registered } = chatProjects([{ key: linux, items: [{ key: "b:1", hostId: "b" }] }], dirs);
  const missing = [...dirs.keys()].filter(host => !registered.has(host));
  const { sections } = projectSections([{ projectKey: "b:1" }], () => "b", new Set(), missing, [...dirs.keys()]);
  assert.deepEqual(sections.map(s => [s.host, s.projects.length]), [["a", 0], ["b", 1], ["c", 0]]);
});

test("connected-host reads use the target plugin or Paseo home browse without creating folders", async () => {
  const calls: unknown[] = [];
  const client: Partial<LocalDaemon> = {
    getLastServerInfoMessage: () => ({ serverId: "remote" }),
    listPlugins: async () => [{ id: "tree-sidebar", status: "running" }],
    invokePluginRpc: async (...args) => { calls.push(args); return { path: linux }; },
    getDirectorySuggestions: async input => { calls.push(input); return { entries: [{ path: "C:\\Users\\Alice\\Desktop" }], error: null }; },
    createProjectDirectory: async input => {
      calls.push(input);
      return { directoryPath: windows, errorCode: "directory_exists", error: "exists" };
    },
  };
  let read!: (input: { hostId: string; create: boolean }) => Promise<{ path: string | null }>;
  registerChat({ handle: (contract: unknown, handler: typeof read) => {
    if (contract === remoteChatDir) read = handler;
  } } as never, { onAgentHost: async (_host: string, run: (c: Partial<LocalDaemon>) => unknown) => run(client) } as never);
  const input = remoteChatDir.input.parse({ hostId: "remote" });
  assert.equal((await read(input)).path, linux);
  assert.deepEqual(calls.pop(), ["tree-sidebar", "chat.ensure-dir", { create: false }]);
  client.listPlugins = async () => [];
  assert.equal((await read(input)).path, windows);
  assert.deepEqual(calls.pop(), { query: "~", limit: 1, includeFiles: true });
  assert.equal((await read({ ...input, create: true })).path, windows);
  assert.deepEqual(calls.pop(), { parentPath: "~", name: ".paseo-chat" });
  await assert.rejects(read({ hostId: "other", create: true }));
  assert.deepEqual(calls, []);
  for (const path of [linux, "//nas/users/dev/.PASEO-CHAT", "\\\\nas\\users\\dev\\.PASEO-CHAT"]) {
    client.getDirectorySuggestions = async ({ query }) => ({ entries: query === "~" ? [] : [{ path }], error: null });
    assert.equal((await read(input)).path, path);
  }
  for (const path of [linux + "-bak", "/home/night/.PASEO-CHAT", "//nas/users/dev/.paseo-chat-bak"]) {
    client.getDirectorySuggestions = async ({ query }) => ({ entries: query === "~" ? [] : [{ path }], error: null });
    assert.deepEqual(await read(input), { path: null }, "a fuzzy suggestion leaves first chat available");
  }
  client.getDirectorySuggestions = async () => ({ entries: [], error: "offline" });
  await assert.rejects(read(input), /General folder unavailable/);
});

test("a successful empty directory lookup keeps the remote first-chat entry without matching any project", () => {
  const { useChatDirs } = loadClient("client/chat.tsx", [], {
    modules: {
      "@tanstack/react-query": {
        useQuery: () => ({}),
        useQueries: () => [{ path: null }],
      },
      "@getpaseo/plugin/client": { useRpc: () => () => {} },
    },
  });
  const resolve = (show: boolean) => useChatDirs("local", ["local", "remote"], new Set(["remote"]), show, true, true);
  const { dirs, available } = resolve(true);
  assert.equal(dirs.has("remote"), false);
  assert.equal(available.has("remote"), true);
  assert.equal(resolve(false).available.has("remote"), false);
});

test("first chat opens on the requested host even when its project id already exists locally", async () => {
  const { react, mount } = createReact();
  const effects: Array<() => void> = [];
  const calls: unknown[] = [];
  const { useStartChat } = loadClient("client/chat.tsx", [], {
    react: { ...react, useEffect: (fn: () => void) => effects.push(fn) },
    modules: {
      "@tanstack/react-query": { useQueryClient: () => ({ setQueryData() {} }) },
      "@getpaseo/plugin/client": {
        useRpc: () => async (input: unknown) => { calls.push(input); return { path: linux }; },
        getPaseoClient: (hostId: string) => ({ workspaces: { open: async (path: string) => {
          calls.push([hostId, path]);
          return { current: () => ({ projectId: "p" }) };
        } } }),
      },
    },
  });
  const local = { hostId: "win", id: "p" };
  const remote = { hostId: "linux", id: "p" };
  const hook = mount(refs => useStartChat("win", windows, refs, (ref: unknown) => calls.push(ref)), [local]);
  await hook.tree()("linux");
  effects.splice(0).forEach(fn => fn());
  assert.deepEqual(plain(calls), [{ hostId: "linux", create: true }, ["linux", linux]]);
  hook.update([local, remote]);
  effects.splice(0).forEach(fn => fn());
  assert.equal(calls.at(-1), remote);
});
