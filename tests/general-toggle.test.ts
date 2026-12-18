import { test } from "node:test";
import assert from "node:assert/strict";
import { effectiveOlderScope, sidebarSettingsSchema } from "../shared/sidebar-settings.ts";
import { ensureChatDir } from "../shared/chat/rpc.ts";
import { loadClient } from "./helpers/client-sandbox.ts";

test("General is on by default and can be turned off", () => {
  assert.equal(sidebarSettingsSchema.parse({}).showGeneral, true);
  assert.equal(sidebarSettingsSchema.parse({ showGeneral: false }).showGeneral, false);
});

test("chat.ensure-dir answers the path without creating the folder when asked not to", async () => {
  // Older clients send {}; a client with General off sends { create: false }.
  assert.deepEqual(ensureChatDir.input.parse({}), {});
  assert.deepEqual(ensureChatDir.input.parse({ create: false }), { create: false });
  const { registerChat, CHAT_DIR } = await import("../server/chat.ts");
  const handlers = new Map<unknown, (input: { create?: boolean }) => Promise<{ path: string }>>();
  registerChat({ handle: (rpc: unknown, handler: never) => handlers.set(rpc, handler) } as never);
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
