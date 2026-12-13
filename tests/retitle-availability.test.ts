import assert from "node:assert/strict";
import test from "node:test";
import type { PluginServerContext } from "@getpaseo/plugin/server";
import { registerRetitle, titlePluginEnabled } from "../server/retitle.ts";
import { retitleAvailability } from "../shared/retitle-signal.ts";

test("titlePluginEnabled needs plugins on and an enabled Custom Title entry", () => {
  const entry = { source: "directory", path: "/home/u/Projects/paseo-custom-title", enabled: true };
  assert.equal(titlePluginEnabled({ pluginsEnabled: true, plugins: { "paseo-custom-title": entry } }), true);
  assert.equal(titlePluginEnabled({ pluginsEnabled: false, plugins: { "paseo-custom-title": entry } }), false);
  assert.equal(titlePluginEnabled({ plugins: { "paseo-custom-title": entry } }), false);
  assert.equal(
    titlePluginEnabled({ pluginsEnabled: true, plugins: { "paseo-custom-title": { ...entry, enabled: false } } }),
    false,
  );
  assert.equal(titlePluginEnabled({ pluginsEnabled: true, plugins: { "tree-sidebar": { enabled: true } } }), false);
  assert.equal(titlePluginEnabled({ pluginsEnabled: true, plugins: {} }), false);
  assert.equal(titlePluginEnabled(null), false);
  assert.equal(titlePluginEnabled("nope"), false);
});

test("titlePluginEnabled recognises Custom Title installed under another id", () => {
  assert.equal(
    titlePluginEnabled({
      pluginsEnabled: true,
      plugins: { "my-titles": { source: "git:https://github.com/NightWatcher314/paseo-custom-title.git" } },
    }),
    true,
  );
});

test("registerRetitle queries native paseo.config.get() and caches the result", async () => {
  const handlers = new Map<string, (input: unknown, context?: unknown) => Promise<unknown>>();
  const server = {
    handle(contract: { name: string }, h: (input: unknown, context?: unknown) => Promise<unknown>) {
      handlers.set(contract.name, h);
    },
  } as unknown as PluginServerContext;

  registerRetitle(server);
  let configCalls = 0;
  const ctx = {
    paseo: {
      hosts: { list: async () => ({ self: { serverId: "srv_retitle" } }) },
      config: {
        get: async () => {
          configCalls++;
          return {
            requestId: "req_1",
            config: {
              pluginsEnabled: true,
              plugins: { "paseo-custom-title": { source: "directory", path: "/p/paseo-custom-title", enabled: true } },
            },
          };
        },
      },
    },
  };

  const handler = handlers.get(retitleAvailability.name)!;
  const first = (await handler({}, ctx)) as { hostId: string | null; available: boolean };
  const second = (await handler({}, ctx)) as { hostId: string | null; available: boolean };
  assert.equal(first.available, true);
  assert.equal(second.available, true);
  assert.equal(configCalls, 1, "availability check caches config.get() within CACHE_MS");
});
