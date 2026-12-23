import assert from "node:assert/strict";
import { test } from "node:test";
import type { Saved } from "../client/project-order.tsx";
import { DEFAULT_SIDEBAR_SETTINGS } from "../shared/sidebar-settings.ts";
import * as order from "../shared/project-order.ts";
import { loadClient, plain } from "./helpers/client-sandbox.ts";

function editor(result: () => Promise<unknown>, settings: Partial<typeof DEFAULT_SIDEBAR_SETTINGS> = { projectSortMode: "last_activity" }) {
  const calls: unknown[] = [];
  let cache: Saved = {
    order: ["offline", "a", "b"], hiddenProjects: [{ hostId: "h", projectId: "hidden" }],
    nodes: { offline: ["x"], changed: ["a", "b"] }, hosts: ["h1", "h2"],
  };
  const record = (name: string) => (value: unknown) => calls.push([name, plain(value)]);
  const { CommitEditor } = loadClient("client/sidebar/header-panel.tsx", ["CommitEditor"], {
    modules: {
      "@getpaseo/plugin/client": {
        useTranslation: () => ({ t: (name: string) => name }),
        useRpc: (rpc: { name: string }) => (payload: unknown) => {
          calls.push([rpc.name, plain(payload)]);
          return result();
        },
      },
      "../../shared/project-order": order,
      "@tanstack/react-query": { useQueryClient: () => ({
        setQueryData: (_: unknown, update: (prev: Saved) => Saved) => { cache = update(cache); },
      }) },
    },
  });
  const data = {
    setPinGroups: record("setPinGroups"), setTopPinOrder: record("setTopPinOrder"), setHostPins: record("setHostPins"),
    setProjectPins: record("setProjectPins"), setLevelPins: record("setLevelPins"),
  };
  const view = CommitEditor({
    data, busy: (state: boolean) => calls.push(state), back: () => calls.push("back"),
    options: {
      settings: { ...DEFAULT_SIDEBAR_SETTINGS, ...settings },
      onPatch: async (fields: unknown, options: unknown) => {
        calls.push(plain([fields, options]));
        return false;
      },
    },
  });
  assert.deepEqual(plain(view.props.manual), {
    project: (settings.projectSortMode ?? DEFAULT_SIDEBAR_SETTINGS.projectSortMode) === "manual",
    row: (settings.sortMode ?? DEFAULT_SIDEBAR_SETTINGS.sortMode) === "manual",
  });
  return { submit: view.props.onCommit, calls, data: () => plain(cache) };
}

test("a saved draft is final even if the mode switch fails and is retried separately", async () => {
  const edit = editor(async () => ({ ok: true }));
  const nodes = { changed: ["b", "a"], second: ["2", "1"] };
  assert.equal(await edit.submit({ nodes }), true);
  assert.deepEqual(edit.calls, [
    true, [order.saveNodeOrders.name, { nodes }],
    [{ sortMode: "manual" }, { failureMessage: "modeFailed" }], "back", false,
  ]);
  assert.deepEqual(edit.data().nodes, { offline: ["x"], ...nodes });
  assert.deepEqual(edit.data().order, ["offline", "a", "b"]);
});

test("a project save updates order only after acknowledgement, then switches only its own mode", async () => {
  const projectOrder = ["offline", "b", "a"];
  const edit = editor(async () => ({ order: projectOrder }));
  const pending = edit.submit({ projectOrder });
  assert.deepEqual(edit.data().order, ["offline", "a", "b"]);
  assert.deepEqual(edit.calls, [true, [order.setProjectOrder.name, { order: projectOrder }]]);
  await pending;
  assert.deepEqual(edit.data().order, projectOrder);
  assert.deepEqual(edit.data().hiddenProjects, [{ hostId: "h", projectId: "hidden" }]);
  assert.deepEqual(edit.calls.slice(2), [[{ projectSortMode: "manual" }, { failureMessage: "modeFailed" }], "back", false]);
});

test("Normal project and row orders switch both modes in one patch; Manual modes are left alone", async () => {
  const both = editor(async () => ({ ok: true, order: ["b", "a"] }), { projectSortMode: "last_activity", sortMode: "last_prompt" });
  await both.submit({ projectOrder: ["b", "a"], nodes: { changed: ["b", "a"] } });
  assert.deepEqual(both.calls.filter((call) => Array.isArray(call) && typeof call[0] === "object"), [
    [{ projectSortMode: "manual", sortMode: "manual" }, { failureMessage: "modeFailed" }],
  ]);
  const manual = editor(async () => ({ ok: true, order: ["b", "a"] }), { projectSortMode: "manual", sortMode: "manual" });
  await manual.submit({ projectOrder: ["b", "a"], nodes: { changed: ["b", "a"] } });
  assert.deepEqual(manual.calls.at(-2), "back");
  assert.equal(manual.calls.some((call) => Array.isArray(call) && typeof call[0] === "object"), false);
});

test("pins, top pins and hosts save without changing either sort mode", async () => {
  const edit = editor(async () => ({ hosts: ["h2", "h1"] }), { projectSortMode: "last_activity", sortMode: "last_prompt" });
  const group = { id: "g", name: "G", collapsed: false, keys: ["ws:b", "ws:a"] };
  assert.equal(await edit.submit({
    pinGroups: [group], topPins: ["ws:y", "ws:x"], pinnedHosts: ["p2", "p1"], hostOrder: ["h2", "h1"],
    pinnedProjects: ["b", "a"], levelPins: ["w2", "w1"], nodes: {},
  }), true);
  assert.deepEqual(edit.calls, [
    true, ["setPinGroups", [group]], ["setTopPinOrder", ["ws:y", "ws:x"]], ["setHostPins", ["p2", "p1"]],
    ["setProjectPins", ["b", "a"]], ["setLevelPins", ["w2", "w1"]],
    [order.setHostOrder.name, { hosts: ["h2", "h1"] }], "back", false,
  ]);
  assert.deepEqual(edit.data().hosts, ["h2", "h1"]);
  assert.deepEqual(edit.data().order, ["offline", "a", "b"]);
});

test("an unsuccessful order write keeps the editor open and the previous sort and cache intact", async () => {
  const edit = editor(async () => { throw new Error("offline"); });
  const before = edit.data();
  await assert.rejects(edit.submit({ projectOrder: [] }), /offline/);
  assert.deepEqual(edit.data(), before);
  assert.deepEqual(edit.calls, [true, [order.setProjectOrder.name, { order: [] }], false]);
});

test("previews skip unresolved pins and bound title lookups even for large inactive projects", async () => {
  const { activityPreview } = await import("../client/sidebar/view-preview.ts");
  const day = Math.floor(Date.now() / 86_400_000);
  const roots = Array.from({ length: 245 }, (_, i) => ({
    key: "w" + i, kind: "workspace" as const, agentKey: "a" + i, children: [],
  }));
  const rowMeta = new Map(roots.map(({ key }) => [key, { title: "Title " + key, branch: null, provider: null }]));
  const reads: string[] = [];
  const get = rowMeta.get.bind(rowMeta);
  rowMeta.get = (key) => { reads.push(key); return get(key); };
  const state = {
    inactiveByProject: new Map([["p", roots]]),
    topPinSet: new Set(["offline", "w0", "w4"]),
    workspaceProject: new Map([["w0", "p"], ["w4", "p"]]),
    searchIndex: { rowMeta, projectMeta: new Map([["p", { name: "Project", hostId: "host", rootPath: "/p" }]]), availableProviders: [] },
    agentDay: new Map([["a0", day - 8], ["a1", day - 12]]),
    backgroundWorkMap: new Map<string, number>(),
  };
  assert.equal(activityPreview("view", state), undefined);
  assert.equal(reads.length, 0);
  assert.deepEqual(activityPreview("idle", state), {
    count: 245, items: [{ title: "Title w0", days: 8 }, { title: "Title w1", days: 12 }, { title: "Title w2", detail: "Project" }],
  });
  assert.deepEqual(reads, ["w0", "w1", "w2"]);
  assert.deepEqual(activityPreview("pins", state), {
    count: 2, items: [{ title: "Title w0", detail: "Project" }, { title: "Title w4", detail: "Project" }],
  });
});

test("pinning the filter panel writes only a device preference and surfaces failed saves", async () => {
  const saves: unknown[] = [];
  const errors: string[] = [];
  const state = {
    status: "ready", revision: "device-r1", values: { pinned: false }, saving: false,
    save: async (patch: unknown, revision: string) => { saves.push([plain(patch), revision]); return false; },
  };
  const { useFilterDock } = loadClient("client/sidebar/use-filter-dock.ts", [], {
    modules: {
      zod: await import("zod"),
      "@getpaseo/plugin": { defineSettings: (value: unknown) => value },
      "@getpaseo/plugin/client": {
        useSettings: (def: { scope: string; id: string; schema: { parse(value: object): unknown } }) => {
          assert.equal(def.scope, "device");
          assert.equal(def.id, "filter-dock");
          assert.deepEqual(plain(def.schema.parse({})), { pinned: false });
          return state;
        },
        useTranslation: () => ({ t: (name: string) => name }),
      },
      "@getpaseo/plugin/client/ui": { useToast: () => ({ error: (message: string) => errors.push(message) }) },
    },
  });
  const api = useFilterDock();
  assert.equal(api.pinned, false);
  await api.toggle();
  assert.deepEqual(saves, [[{ pinned: true }, "device-r1"]]);
  assert.deepEqual(errors, ["saveFailed"]);
  state.saving = true;
  await api.toggle();
  assert.equal(saves.length, 1);
});
