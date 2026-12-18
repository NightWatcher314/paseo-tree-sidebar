// R-1: Paseo's app rejects a contribution whose id (or slash command name) is not /^[a-z][a-z0-9-]*$/
// (packages/app/src/plugins/evaluate.ts requireId) and a throw there fails the whole client entry, so
// no Tree Sidebar. The rule lives in the app, so this is our own copy of it, applied
// to what the real registration code contributes.
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { loadClient, createReact } from "./helpers/client-sandbox.ts";

type Any = any; // eslint-disable-line @typescript-eslint/no-explicit-any
const APP_ID_RULE = /^[a-z][a-z0-9-]*$/;
const message = { message: (key: string) => key };

interface Contribution { method: string; field: "id" | "name"; value: unknown; spec: Any }

/** A client that records every add* contribution and refuses, like the app, an id breaking the rule. */
function fakeClient(options: { refuse?: (method: string) => boolean } = {}) {
  const contributions: Contribution[] = [];
  const removed: string[] = [];
  const client = new Proxy({} as Record<string, unknown>, {
    get(_target, method: string) {
      if (!method.startsWith("add")) return () => undefined;
      return (spec: Any) => {
        if (options.refuse?.(method)) throw new Error(`refused ${method}`);
        const field = method === "addSlashCommand" ? "name" : "id";
        const value = spec?.[field];
        if (typeof value !== "string" || !APP_ID_RULE.test(value)) throw new Error(`Invalid plugin contribution ${field}: ${JSON.stringify(value)}`);
        contributions.push({ method, field, value, spec });
        return () => { removed.push(`${method}:${value}`); };
      };
    },
  });
  return { client, contributions, removed };
}

function loadEntry(warnings: unknown[][] = [], extraModules: Record<string, unknown> = {}) {
  const { react } = createReact();
  const globals = { console: { warn: (...args: unknown[]) => warnings.push(args), error() {}, log() {} } };
  const badge = loadClient<Any>("client/worktree-badge-item.tsx", [], { react, globals, modules: { "./sidebar-strings": { sidebarText: message } } });
  const entry = loadClient<Any>("index.client.tsx", [], {
    react, globals,
    modules: {
      "./client/nested-sidebar": { NestedSidebar: () => null },
      "./client/sidebar-strings": { sidebarText: message },
      "./client/sidebar/settings-screen": { SidebarSettingsScreen: () => null },
      "./client/worktree-badge-item": badge,
      ...extraModules,
    },
  });
  return entry.default as (client: unknown) => () => void;
}

describe("contributed ids follow the app's rule (R-1)", () => {
  test("the rule itself rejects what broke 0.3.x: dots, capitals, leading digits, underscores, empty", () => {
    for (const bad of ["tree-sidebar.worktree", "TreeSidebar", "1panes", "_x", "a_b", "", "a b", "a/b"]) assert.equal(APP_ID_RULE.test(bad), false, bad);
    for (const ok of ["tree-sidebar", "tree-sidebar-settings", "worktree", "a1"]) assert.equal(APP_ID_RULE.test(ok), true, ok);
  });

  test("every item, badge, screen, command and slash command the client contributes passes it, and none throws", () => {
    const { client, contributions } = fakeClient();
    assert.doesNotThrow(() => loadEntry()(client));
    assert.ok(contributions.length >= 3, `only ${contributions.length} contributions were seen`);
    for (const { method, field, value } of contributions) {
      assert.match(String(value), APP_ID_RULE, `${method}.${field} = ${JSON.stringify(value)}`);
    }
  });

  test("the whole surface is there: sidebar view, settings, agent panel and the badge", () => {
    const { client, contributions } = fakeClient();
    loadEntry()(client);
    const idsOf = (method: string) => contributions.filter((c) => c.method === method).map((c) => c.value).sort();
    assert.deepEqual(idsOf("addSidebarView"), ["tree-sidebar"]);
    assert.deepEqual(idsOf("addSettingsScreen"), ["tree-sidebar-settings"]);
    assert.deepEqual(idsOf("addAgentPanel"), ["background-work"]);
    assert.deepEqual(idsOf("addScreen"), []);
    assert.deepEqual(idsOf("addSidebarHeaderItem"), []);
    assert.deepEqual(idsOf("addSlashCommand"), []);
    assert.deepEqual(idsOf("addWorkspaceRowBadgeItem"), ["worktree"]);
    assert.deepEqual(idsOf("addAction"), ["focus-search"]);
    assert.deepEqual(idsOf("addKeybinding"), ["focus-search"]);
    assert.deepEqual(idsOf("addCommandCenterItem"), ["focus-search"]);
  });

  test("ids are unique within each kind of contribution", () => {
    const { client, contributions } = fakeClient();
    loadEntry()(client);
    const seen = new Set<string>();
    for (const c of contributions) {
      const key = `${c.method}:${c.value}`;
      assert.equal(seen.has(key), false, key);
      seen.add(key);
    }
  });

  test("the cleanup removes every contribution", () => {
    const { client, contributions, removed } = fakeClient();
    loadEntry()(client)();
    assert.deepEqual([...removed].sort(), contributions.map((c) => `${c.method}:${c.value}`).sort());
  });

  test("no contribution method outside the ones audited here slips in unchecked", () => {
    const { client, contributions } = fakeClient();
    loadEntry()(client);
    const audited = new Set([
      "addSidebarView",
      "addSettingsScreen",
      "addAgentPanel",
      "addScreen",
      "addSidebarHeaderItem",
      "addSlashCommand",
      "addWorkspaceRowBadgeItem",
      "addCommandCenterItem",
      "addAction",
      "addKeybinding",
    ]);
    for (const { method } of contributions) assert.ok(audited.has(method), `${method} is new: check its id rule`);
  });

  test("background-work agent panel registers Paseo 0.20 params schema, identity, and minWidth", async () => {
    const sharedBgLog = await import("../shared/background-work-log.ts");
    const { client, contributions } = fakeClient();
    loadEntry([], { "./shared/background-work-log": sharedBgLog })(client);
    const panel = contributions.find((c) => c.method === "addAgentPanel" && c.value === "background-work");
    assert.ok(panel);
    assert.equal(panel.spec.minWidth, 320);
    assert.equal(panel.spec.params, sharedBgLog.backgroundWorkPanelParams);
    assert.equal(panel.spec.identity, sharedBgLog.backgroundWorkPanelIdentity);
    assert.deepEqual(panel.spec.params.parse({}), {});
    assert.equal(panel.spec.identity({ agentId: "ag_1", itemId: "bg_1" }), "ag_1:bg_1");
    assert.equal(panel.spec.identity({ agentId: "ag_1" }), "ag_1");
  });
});

describe("host heading typography", () => {
  test("the client registers one private Inter face on web and removes it on unload", () => {
    class FontFace {
      constructor(readonly family: string, readonly source: string, readonly options: { weight: string }) {}
    }
    const fonts = new Set<FontFace>();
    const web = loadClient("client/web.ts", [], {
      modules: {
        "react-native": { Platform: { OS: "web" } },
        "./fonts/inter-medium": loadClient("client/fonts/inter-medium.ts"),
      },
      globals: { FontFace, document: { fonts } },
    });
    const cleanup = loadEntry([], { "./client/web": web })(fakeClient().client);
    assert.equal(fonts.size, 1);
    const [face] = fonts;
    assert.equal(face!.family, "TreeSidebarInter");
    assert.equal(web.HOST_FONT_FAMILY.split(",")[0], face!.family);
    assert.equal(face!.options.weight, "500");
    assert.match(face!.source, /^url\(data:font\/woff2;base64,d09GMg/);
    cleanup();
    assert.equal(fonts.size, 0);
  });

  test("native uses the system face and registration needs no browser globals", () => {
    for (const OS of ["ios", "android", "web"]) {
      const web = loadClient("client/web.ts", [], { modules: { "react-native": { Platform: { OS } } } });
      if (OS !== "web") assert.equal(web.HOST_FONT_FAMILY, undefined);
      assert.equal(web.registerHostFont(), undefined);
    }
  });
});

describe("the optional worktree badge cannot take the client down (R-1, 6d13626)", () => {
  test("when the host refuses the badge, everything else still registers and the failure is only a warning", () => {
    const warnings: unknown[][] = [];
    const { client, contributions } = fakeClient({ refuse: (method) => method === "addWorkspaceRowBadgeItem" });
    let cleanup: () => void = () => undefined;
    assert.doesNotThrow(() => { cleanup = loadEntry(warnings)(client); });
    const kinds = new Set(contributions.map((c) => c.method));
    for (const kept of ["addSidebarView", "addSettingsScreen", "addAgentPanel", "addAction", "addKeybinding", "addCommandCenterItem"]) {
      assert.ok(kinds.has(kept), kept);
    }
    assert.equal(kinds.has("addWorkspaceRowBadgeItem"), false);
    assert.equal(contributions.length, 6, "all other registrations remain intact when worktree badge is refused");
    assert.ok(warnings.some((w) => String(w[0]).includes("worktree badge")), "logged, not thrown");
    assert.doesNotThrow(() => cleanup());
  });

  test("an invalid badge id alone would be refused by the host, and is swallowed the same way", () => {
    const { client, contributions } = fakeClient({ refuse: (method) => method === "addWorkspaceRowBadgeItem" });
    loadEntry()(client);
    assert.ok(contributions.some((c) => c.method === "addSidebarView" && c.value === "tree-sidebar"));
  });

  test("the other registrations are NOT shielded: an invalid id elsewhere still fails loudly", () => {
    const { client } = fakeClient({ refuse: (method) => method === "addSettingsScreen" });
    assert.throws(() => loadEntry()(client), /refused addSettingsScreen/);
  });

  test("registers toggle-sidebar action and command center item when client.sidebarView is provided (Paseo 0.21+)", async () => {
    const toggled: string[] = [];
    const { client, contributions } = fakeClient();
    const sidebarView = {
      isActive: (id: string) => id === "tree-sidebar",
      select: async () => {},
      selectDefault: async () => {},
      toggle: async (id: string) => { toggled.push(id); },
      subscribe: () => () => {},
    };
    const clientWithSidebarView = new Proxy(client as Record<string, unknown>, {
      get(target, prop: string) {
        if (prop === "sidebarView") return sidebarView;
        return target[prop];
      },
    });
    const layoutMod = loadClient<Any>("client/workspace-layout.ts");
    const cleanup = loadEntry([], { "./client/workspace-layout": layoutMod })(clientWithSidebarView);
    const toggleAction = contributions.find((c) => c.method === "addAction" && c.value === "toggle-sidebar");
    const toggleCc = contributions.find((c) => c.method === "addCommandCenterItem" && c.value === "toggle-sidebar");
    assert.ok(toggleAction, "toggle-sidebar action should be registered");
    assert.ok(toggleCc, "toggle-sidebar command center item should be registered");
    await toggleAction.spec.run();
    assert.deepEqual(toggled, ["tree-sidebar"]);
    assert.doesNotThrow(() => cleanup());
  });

  test("registers open-settings action and command center item when client.openSettings is provided", () => {
    const opened: string[] = [];
    const { client, contributions } = fakeClient();
    const clientWithOpenSettings = new Proxy(client as Record<string, unknown>, {
      get(target, prop: string) {
        if (prop === "openSettings") return (id: string) => { opened.push(id); };
        return target[prop];
      },
    });
    const layoutMod = loadClient<Any>("client/workspace-layout.ts");
    const cleanup = loadEntry([], { "./client/workspace-layout": layoutMod })(clientWithOpenSettings);
    const settingsAction = contributions.find((c) => c.method === "addAction" && c.value === "open-settings");
    const settingsCc = contributions.find((c) => c.method === "addCommandCenterItem" && c.value === "open-settings");
    assert.ok(settingsAction, "open-settings action should be registered");
    assert.ok(settingsCc, "open-settings command center item should be registered");
    settingsAction.spec.run();
    assert.deepEqual(opened, ["tree-sidebar-settings"]);
    assert.doesNotThrow(() => cleanup());
  });
});
