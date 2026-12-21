import assert from "node:assert/strict";
import { test } from "node:test";
import { computeDescendantSummaries, type AgentStatusEntry } from "../shared/session-status.ts";
import { computeActivePath, computeRunningProjectRoots, visibleRootsForProject } from "../shared/sidebar-logic.ts";
import { flattenVisibleRowKeys } from "../shared/sidebar-selection.ts";
import { DEFAULT_SIDEBAR_SETTINGS, sidebarSettingsSchema } from "../shared/sidebar-settings.ts";
import type { ProjectTree, TreeNode } from "../shared/tree.ts";
import { workspaceBuckets } from "../shared/workspace-activity.ts";

function wsNode(
  key: string,
  agentKey: string | null,
  children: readonly TreeNode[] = [],
  primaryAgentKey?: string,
  extra?: Partial<Extract<TreeNode, { kind: "workspace" }>>,
): TreeNode {
  return {
    kind: "workspace",
    key,
    agentKey,
    ...(primaryAgentKey ? { primaryAgentKey } : {}),
    children,
    ...extra,
  };
}

function agentNode(key: string, children: readonly TreeNode[] = []): TreeNode {
  return { kind: "agent", key, children };
}

test("computeRunningProjectRoots keeps running and needs-input work while leaving wait-only and idle rows folded", () => {
  const blocks: readonly ProjectTree[] = [
    {
      projectKey: "proj:main",
      roots: [
        wsNode("ws:idle", "ag:idle"),
        wsNode("ws:running", "ag:running"),
        wsNode("ws:wait-only", null, [agentNode("ag:wait-only")], "ag:wait-only"),
        wsNode("ws:wait-with-turn", "ag:wait-with-turn"),
        wsNode("ws:parent-needs", "ag:parent-done", [agentNode("ag:child-permission")]),
        wsNode("ws:native-running", null),
        wsNode("ws:native-waiting", null),
        wsNode("ws:attention-only", "ag:attention"),
        wsNode("ws:context-only", "ag:context", [], undefined, { contextOnly: true }),
      ],
    },
    {
      projectKey: "proj:all-done",
      roots: [wsNode("ws:done2", "ag:done2")],
    },
  ];

  const statusMap = new Map<string, AgentStatusEntry>([
    ["ag:idle", { bucket: "done", activeTurn: false }],
    ["ag:running", { bucket: "running", activeTurn: true }],
    ["ag:wait-only", { bucket: "waiting", activeTurn: false }],
    ["ag:wait-with-turn", { bucket: "waiting", activeTurn: true }],
    ["ag:parent-done", { bucket: "done", activeTurn: false }],
    ["ag:child-permission", { bucket: "needs_input", activeTurn: false, pendingPermission: true }],
    ["ag:attention", { bucket: "attention", activeTurn: false }],
    ["ag:context", { bucket: "running", activeTurn: true }],
    ["ag:done2", { bucket: "done", activeTurn: false }],
  ]);

  const native = new Map([
    ["ws:native-running", "running" as const],
    ["ws:native-waiting", "waiting" as const],
  ]);

  const summaries = computeDescendantSummaries(blocks, statusMap);
  const workspaceStatus = workspaceBuckets(blocks, statusMap, summaries, native);
  const runningMap = computeRunningProjectRoots(blocks, statusMap, summaries, workspaceStatus);

  assert.deepEqual(
    [...(runningMap.get("proj:main") ?? [])],
    ["ws:running", "ws:wait-with-turn", "ws:parent-needs", "ws:native-running"],
  );
  assert.equal(runningMap.has("proj:all-done"), false);
});

test("collapsed running visibility combines cleanly with keepActiveVisible and collapses once work finishes", () => {
  const project: ProjectTree = {
    projectKey: "proj:a",
    roots: [
      wsNode("ws:selected-idle", "ag:selected-idle"),
      wsNode("ws:busy", "ag:busy"),
      wsNode("ws:other-idle", "ag:other-idle"),
    ],
  };

  const active = computeActivePath([project], "ws:selected-idle", "ag:selected-idle");

  assert.deepEqual(visibleRootsForProject(project, false, active, false), []);

  const runningSet = new Set(["ws:busy"]);
  assert.deepEqual(
    visibleRootsForProject(project, false, active, false, runningSet).map((n) => n.key),
    ["ws:busy"],
  );

  assert.deepEqual(
    visibleRootsForProject(project, false, active, true, new Set(["ws:busy", "ws:selected-idle"])).map((n) => n.key),
    ["ws:selected-idle", "ws:busy"],
  );

  assert.deepEqual(visibleRootsForProject(project, false, active, false, new Set()), []);

  const flatKeys = flattenVisibleRowKeys(
    [project],
    () => false,
    () => false,
    active,
    false,
    undefined,
    new Map([["proj:a", runningSet]]),
  );
  assert.deepEqual(flatKeys, ["ws:busy"]);
});

test("sidebarSettingsSchema keeps keepRunningVisibleWhenCollapsed optional with false default", () => {
  assert.equal(DEFAULT_SIDEBAR_SETTINGS.keepRunningVisibleWhenCollapsed, false);
  assert.equal(sidebarSettingsSchema.parse({}).keepRunningVisibleWhenCollapsed, false);
  assert.equal(sidebarSettingsSchema.parse({ keepRunningVisibleWhenCollapsed: true }).keepRunningVisibleWhenCollapsed, true);
});
