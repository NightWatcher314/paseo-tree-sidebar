import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as sidebar from "../shared/sidebar-state.ts";
import {
  PIN_GROUP_NAME_LIMIT, newPinGroupId, validPinGroupName, workspacePinKey,
  type PinGroupAction,
} from "../shared/pin-groups.ts";
import { registerSidebarState } from "../server/sidebar-state.ts";
import { createReact, loadClient } from "./helpers/client-sandbox.ts";

const { EMPTY_COLLAPSE_STATE, applySidebarAction, normalizeCollapseState, setTopPins } = sidebar;
const edit = (state: sidebar.SidebarCollapseState, action: PinGroupAction) =>
  applySidebarAction(state, { type: "pin-group", action });

test("pin groups keep their own order and retain hidden hosts across moves, folds and deletion", () => {
  const local = JSON.stringify(["local", "agent-1"]);
  const offline = JSON.stringify(["offline", "agent-1"]);
  const other = JSON.stringify(["local", "agent-2"]);
  const legacy = workspacePinKey(JSON.stringify(["local", "workspace-1"]));
  let state = setTopPins(EMPTY_COLLAPSE_STATE, [local, offline], true);
  state = edit(state, { type: "create", id: "a", name: "  Alpha  ", key: local });
  state = edit(state, { type: "move-pin", key: offline, groupId: "a" });
  state = edit(state, { type: "create", id: "b", name: "Beta", key: legacy });
  assert.deepEqual(state.topPins, [local, offline, legacy]);
  state = edit(state, { type: "move-pin", key: other, groupId: "a", beforeKey: local });
  state = edit(state, { type: "move-pin", key: local, groupId: "a", beforeKey: null });
  state = edit(state, { type: "move-group", id: "b", beforeId: "a" });
  state = edit(state, { type: "toggle", id: "a" });
  state = edit(state, { type: "rename", id: "b", name: "Work" });
  assert.deepEqual(state.pinGroups, [
    { id: "b", name: "Work", collapsed: false, keys: [legacy] },
    { id: "a", name: "Alpha", collapsed: true, keys: [other, offline, local] },
  ]);
  state = edit(state, { type: "move-pin", key: local, groupId: "b" });
  assert.deepEqual(state.pinGroups!.map((g) => g.keys), [[legacy, local], [other, offline]]);
  state = edit(state, { type: "move-pin", key: legacy, groupId: null });
  assert.deepEqual(state.pinGroups![0]!.keys, [local]);
  state = edit(state, { type: "move-group", id: "b", beforeId: null });
  state = edit(state, { type: "delete", id: "a" });
  assert.deepEqual(state.pinGroups, [{ id: "b", name: "Work", collapsed: false, keys: [local] }]);
  assert.deepEqual(state.topPins, [local, offline, legacy, other]);
  assert.deepEqual(state.levelPins, []);
  assert.deepEqual(state.expandedNodes, []);
});

test("creating a group pins an agent and unpinning removes membership even after re-pinning", () => {
  const created = edit(EMPTY_COLLAPSE_STATE, { type: "create", id: newPinGroupId(), name: "Test", key: "agent" });
  assert.deepEqual(created.topPins, ["agent"]);
  assert.deepEqual(created.pinGroups![0]!.keys, ["agent"]);
  const removed = setTopPins(created, ["agent"], false);
  assert.deepEqual(removed.pinGroups![0]!.keys, []);
  assert.deepEqual(setTopPins(removed, ["agent"], true).pinGroups![0]!.keys, []);
  const normalized = normalizeCollapseState({ ...created, pinGroups: [
    { id: "one", name: "One", keys: ["agent", "agent", "missing"], collapsed: false },
    { id: "two", name: "Two", keys: ["agent"], collapsed: false },
  ] });
  assert.deepEqual(normalized.pinGroups!.map((g) => g.keys), [["agent"], []]);
});

test("invalid names, duplicate names and stale group destinations do not pin or lose a member", () => {
  const state = edit(EMPTY_COLLAPSE_STATE, { type: "create", id: "a", name: "Test", key: "owner" });
  const groups = state.pinGroups!;
  assert.ok(validPinGroupName(groups, " test ", "a"));
  assert.ok(validPinGroupName(groups, "X".repeat(PIN_GROUP_NAME_LIMIT)));
  for (const name of ["   ", " TEST ", "X".repeat(PIN_GROUP_NAME_LIMIT + 1)]) {
    assert.equal(validPinGroupName(groups, name), false);
    assert.deepEqual(edit(state, { type: "create", id: "b", name, key: "new" }), state);
  }
  assert.deepEqual(edit(state, { type: "move-pin", key: "owner", groupId: "missing" }), state);
  assert.deepEqual(edit(state, { type: "move-pin", key: "new", groupId: "missing" }), state);
});

test("server applies concurrent gestures against the latest state, preserving old-client folds and legacy pins", async () => {
  const dir = await mkdtemp(join(tmpdir(), "tree-sidebar-groups-"));
  try {
    const file = join(dir, "sidebar-state.json");
    const old = { ...EMPTY_COLLAPSE_STATE, topPins: ["first", "other-host"], agentPinsMigrated: true };
    await writeFile(file, JSON.stringify(old));
    const handlers = new Map<unknown, (action: unknown) => Promise<sidebar.SidebarCollapseState>>();
    registerSidebarState({ handle: (rpc: unknown, handler: never) => handlers.set(rpc, handler) } as never, file);
    const change = (action: sidebar.SidebarAction) => handlers.get(sidebar.changeSidebarState)!(sidebar.changeSidebarState.input.parse(action));
    const read = () => handlers.get(sidebar.getSidebarState)!({});
    assert.deepEqual(await read(), old);
    await Promise.all([
      change({ type: "pin-group", action: { type: "create", id: "grp", name: "First", key: "other-host" } }),
      change({ type: "toggle-project", key: "project" }),
      change({ type: "pin-group", action: { type: "rename", id: "grp", name: "Second" } }),
    ]);
    const updated = await read();
    assert.deepEqual(updated.pinGroups, [{ id: "grp", name: "Second", keys: ["other-host"], collapsed: false }]);
    assert.deepEqual(updated.collapsedProjects, ["project"]);
    const legacySet = handlers.get(sidebar.setSidebarState)!;
    await legacySet({ ...old, expandedNodes: ["row"], agentPinsMigrated: false });
    const legacy = await read();
    assert.deepEqual(legacy.pinGroups, updated.pinGroups);
    assert.equal(legacy.agentPinsMigrated, true);
    assert.deepEqual(legacy.expandedNodes, ["row"]);
    await change({ type: "pin-group", action: { type: "delete", id: "grp" } });
    assert.deepEqual((await read()).pinGroups, []);
    assert.deepEqual((await read()).topPins, old.topPins);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("a failed edit restores confirmed groups while later gestures remain optimistic and ordered", async () => {
  const { react, mount } = createReact();
  const calls: sidebar.SidebarAction[] = [];
  const failures: string[] = [];
  let cached = EMPTY_COLLAPSE_STATE;
  let confirmed = cached;
  let fail!: () => void;
  const client = {
    getQueryData: () => cached,
    setQueryData: (_key: unknown, value: sidebar.SidebarCollapseState) => { cached = value; },
  };
  const { useSidebarCollapse } = loadClient("client/sidebar/use-sidebar-prefs.ts", [], {
    react,
    modules: {
      "../../shared/sidebar-state": sidebar,
      "@tanstack/react-query": { useQueryClient: () => client, useQuery: () => ({ data: cached }) },
      "@getpaseo/plugin/client": {
        useRpc: (rpc: unknown) => rpc === sidebar.getSidebarState ? async () => confirmed : async (action: sidebar.SidebarAction) => {
          calls.push(action);
          if (calls.length === 1) return new Promise((_resolve, reject) => { fail = () => reject(new Error("offline")); });
          return (confirmed = applySidebarAction(confirmed, action));
        },
        useTranslation: () => ({ t: (key: string) => key }),
      },
      "@getpaseo/plugin/client/ui": { useToast: () => ({ error: (message: string) => failures.push(message) }) },
    },
  });
  const ui = mount(() => useSidebarCollapse(false), {});
  ui.tree().editPinGroups({ type: "create", id: "lost", name: "Lost", key: "a" });
  ui.tree().editPinGroups({ type: "create", id: "saved", name: "Saved", key: "b" });
  ui.tree().toggleGroup("pin:b");
  ui.tree().setWorkspaceLayout({ type: "set-workspace-chats", workspaceKey: "workspace", separate: true });
  assert.deepEqual(cached.separateWorkspaces, ["workspace"]);
  assert.deepEqual(cached.topPins, ["a", "b"]);
  assert.deepEqual(cached.expandedNodes, ["pin:b"]);
  assert.equal(calls.length, 1);
  fail();
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(calls.map((a) => a.type), ["pin-group", "pin-group", "toggle-group", "set-workspace-chats"]);
  assert.deepEqual(confirmed.separateWorkspaces, ["workspace"]);
  assert.deepEqual(failures, ["stateSaveFailed"]);
  assert.deepEqual(cached.topPins, ["b"]);
  assert.deepEqual(cached.expandedNodes, ["pin:b"]);
  assert.deepEqual(cached.pinGroups, [{ id: "saved", name: "Saved", collapsed: false, keys: ["b"] }]);
  assert.deepEqual(cached, confirmed);
});
