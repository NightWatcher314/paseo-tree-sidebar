import assert from "node:assert/strict";
import { test } from "node:test";
import { indexNodes, type ProjectTree, type TreeNode } from "../shared/tree.ts";
import { unreadAgentsIn } from "../shared/mark-read.ts";

const blocks: ProjectTree[] = [
  {
    projectKey: "p",
    roots: [
      {
        kind: "workspace",
        key: "ws",
        agentKey: "root",
        children: [
          { kind: "agent", key: "a", children: [{ kind: "agent", key: "b", children: [] }] },
          { kind: "workspace", key: "ws-empty", agentKey: null, children: [] },
        ],
      },
    ],
  },
];

test("the shared menu and pin index includes idle workspaces without inventing unread chats", () => {
  const idle: TreeNode = { kind: "workspace", key: "idle", agentKey: null, children: [] };
  const index = indexNodes([{ ...blocks[0]!, idle: [idle] }]);
  assert.equal(index.get("idle"), idle);
  assert.deepEqual(unreadAgentsIn([idle], new Set(["idle"])), []);
});

test("collects the row's own agent and unread agents below it, once each", () => {
  const unread = new Set(["root", "b"]);
  assert.deepEqual(unreadAgentsIn(blocks[0]!.roots, unread), ["root", "b"]);
  const a = indexNodes(blocks).get("a")!;
  assert.deepEqual(unreadAgentsIn([a], unread), ["b"]);
  assert.deepEqual(unreadAgentsIn([a, a], unread), ["b"]);
  assert.deepEqual(unreadAgentsIn(blocks[0]!.roots, new Set()), []);
});

test("workspace and project menus respect moved pins, search scope and the remote RPC limit", async () => {
  const { loadClient } = await import("./helpers/client-sandbox.ts");
  const requests: { hostId: string; agentIds: string[] }[] = [];
  const { useMarkRead } = loadClient("client/mark-read.ts", [], {
    modules: {
      "../shared/mark-read": { unreadAgentsIn },
      "../shared/agent-rpc": { markAgentsRead: {}, MAX_MARK_READ_AGENTS: 500 },
      "@getpaseo/plugin/client": {
        useTranslation: () => ({ t: (key: string) => key }),
        useRpc: () => async (request: typeof requests[number]) => { requests.push(request); return { done: true }; },
      },
      "@getpaseo/plugin/client/ui": { useToast: () => ({ show() {}, error() { assert.fail("mark failed"); } }) },
    },
  });
  const moved = blocks[0]!.roots[0]!;
  const remaining: TreeNode = { kind: "workspace", key: "rest", agentKey: "other", children: [] };
  const full = [{ projectKey: "p", roots: [moved, remaining] }];
  const project = [{ projectKey: "p", roots: [remaining] }];
  const remote = Array.from({ length: 501 }, (_, i) => "remote-" + i);
  const unread = new Set(["root", "a", "b", "other", ...remote]);
  const refs = new Map([...unread].map((id) => [id, { id, hostId: id.startsWith("remote") ? "bot" : "own" }]));
  const menu = useMarkRead(indexNodes(full), refs, unread, project);
  assert.deepEqual([...menu.unreadInProject("p")], ["other"]);
  assert.deepEqual([...menu.unreadUnder("ws")], ["root", "a", "b"]);
  const search = useMarkRead(indexNodes(project), refs, unread, project);
  assert.deepEqual([...search.unreadUnder("ws")], []);
  menu.markRead(["root", "root", ...remote, "remote-1"]);
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(requests.map((r) => [r.hostId, r.agentIds.length]), [["own", 1], ["bot", 500], ["bot", 1]]);
  assert.deepEqual(requests.flatMap((r) => r.agentIds), ["root", ...remote]);
});

test("marking a workspace unread sends its host and workspace id and reports the daemon result", async () => {
  const { loadClient, plain } = await import("./helpers/client-sandbox.ts");
  const calls: unknown[] = [];
  const messages: string[] = [];
  let done = true;
  const { useMarkRead } = loadClient("client/mark-read.ts", [], {
    modules: {
      "../shared/mark-read": { unreadAgentsIn },
      "../shared/agent-rpc": { markWorkspaceUnread: "workspace.mark-unread" },
      "@getpaseo/plugin/client": {
        useTranslation: () => ({ t: (key: string) => key }),
        useRpc: (method: string) => async (input: unknown) => { calls.push([method, input]); return { done }; },
      },
      "@getpaseo/plugin/client/ui": {
        useToast: () => ({ show: (s: string) => messages.push(s), error: (s: string) => messages.push(s) }),
      },
    },
  });
  const menu = useMarkRead(indexNodes(blocks), new Map(), new Set(), blocks);
  const workspace = { hostId: "host", id: "ws", key: '["host","ws"]' };
  await menu.markUnread(workspace);
  assert.deepEqual(plain(calls), [["workspace.mark-unread", { hostId: "host", workspaceId: "ws" }]]);
  done = false;
  await menu.markUnread(workspace);
  assert.deepEqual(messages, ["markUnreadDone", "markUnreadFailed"]);
});
