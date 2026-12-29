import assert from "node:assert/strict";
import { describe, test } from "node:test";
import type { ProjectTree } from "../shared/tree.ts";
import { workspaceBuckets, projectActivity } from "../shared/workspace-activity.ts";
import { computeDescendantSummaries, type AgentStatusEntry, type SidebarBucket } from "../shared/sidebar-perf.ts";
import { agentStatusKey, isWorkspaceRootAgent } from "../shared/session-status.ts";
import { countFilterWorkspaces, EMPTY_SIDEBAR_FILTER } from "../shared/sidebar-logic.ts";
import { createReact, loadClient } from "./helpers/client-sandbox.ts";
import * as statusModule from "../shared/session-status.ts";
import * as perfModule from "../shared/sidebar-perf.ts";
import * as activityModule from "../shared/workspace-activity.ts";

const done: AgentStatusEntry = { bucket: "done", activeTurn: false };
const unread: AgentStatusEntry = { bucket: "attention", activeTurn: false };

// A sub-agent's finished turn is "done" by the time it reaches the status map (agentBucket), but
// Paseo's workspace indicator still says "attention" for the workspace it ran in.
const blocks: ProjectTree[] = [
  {
    projectKey: "hub",
    roots: [
      {
        kind: "workspace",
        key: "ws-hub",
        agentKey: "parent",
        children: [{ kind: "agent", key: "child", children: [] }],
      },
    ],
  },
  { projectKey: "chip", roots: [{ kind: "workspace", key: "ws-chip", agentKey: "chip-root", children: [] }] },
];

function activity(status: Map<string, AgentStatusEntry>, indicators?: Map<string, SidebarBucket>) {
  return projectActivity(blocks, workspaceBuckets(blocks, status, computeDescendantSummaries(blocks, status), indicators));
}

describe("workspace attention", () => {
  test("drops workspace attention that only a finished sub-agent raised", () => {
    const status = new Map([["parent", done], ["child", done], ["chip-root", done]]);
    const merged = activity(status, new Map([["ws-hub", "attention"], ["ws-chip", "attention"]]));
    assert.equal(merged.get("hub"), undefined);
    assert.equal(merged.get("chip"), undefined);
  });

  test("keeps attention for an unread top-level row and for unread rows below it", () => {
    const own = new Map([["parent", unread], ["child", done], ["chip-root", done]]);
    assert.equal(activity(own).get("hub")?.[0]?.bucket, "attention");
    const below = new Map([["parent", done], ["child", unread], ["chip-root", done]]);
    assert.equal(activity(below).get("hub")?.[0]?.bucket, "attention");
  });

  test("keeps native activity while loading and defers to conversation data once available", () => {
    const native = new Map<string, SidebarBucket>([["ws-hub", "needs_input"], ["ws-chip", "running"]]);
    const loading = activity(new Map(), native);
    assert.equal(loading.get("hub")?.[0]?.bucket, "needs_input");
    assert.equal(loading.get("chip")?.[0]?.bucket, "running");
    const ready = activity(new Map([["parent", done], ["child", done], ["chip-root", unread]]), native);
    assert.equal(ready.has("hub"), false);
    assert.equal(ready.get("chip")?.[0]?.bucket, "attention");
  });

  test("identifies cross-workspace roots without promoting same-workspace sub-agents", () => {
    const parents = new Map<string, string | null>([
      ["parent", null],
      ["same-child", "parent"],
      ["cross-child", "parent"],
      ["cross-grandchild", "cross-child"],
    ]);
    const workspaces = new Map<string, string>([
      ["parent", "ws-a"],
      ["same-child", "ws-a"],
      ["cross-child", "ws-b"],
      ["cross-grandchild", "ws-b"],
    ]);
    assert.equal(isWorkspaceRootAgent("parent", parents, workspaces), true);
    assert.equal(isWorkspaceRootAgent("same-child", parents, workspaces), false);
    assert.equal(isWorkspaceRootAgent("cross-child", parents, workspaces), true);
    assert.equal(isWorkspaceRootAgent("cross-grandchild", parents, workspaces), false);
    assert.equal(isWorkspaceRootAgent("cross-child", parents, new Map()), false);
  });

  test("counts finished cross-workspace sub-agents as unread in their own workspace only", () => {
    const crossBlocks: ProjectTree[] = [
      {
        projectKey: "proj-a",
        roots: [{
          kind: "workspace", key: "ws-a", agentKey: "parent",
          children: [{ kind: "agent", key: "same-child", children: [] }],
        }],
      },
      {
        projectKey: "proj-b",
        roots: [{
          kind: "workspace", key: "ws-b", agentKey: "cross-child",
          children: [{ kind: "agent", key: "cross-grandchild", children: [] }],
        }],
      },
    ];
    const parents = new Map<string, string | null>([
      ["parent", null],
      ["same-child", "parent"],
      ["cross-child", "parent"],
      ["cross-grandchild", "cross-child"],
    ]);
    const workspaces = new Map<string, string>([
      ["parent", "ws-a"],
      ["same-child", "ws-a"],
      ["cross-child", "ws-b"],
      ["cross-grandchild", "ws-b"],
    ]);
    let groups = [
      {
        key: agentStatusKey({
          status: "idle", requiresAttention: false, attentionReason: null, parentAgent: null, lastActivityAt: "",
        }),
        items: [{ key: "parent", hostId: "local", id: "parent" }],
      },
      {
        key: agentStatusKey({
          status: "closed", requiresAttention: true, attentionReason: "finished",
          parentAgent: "parent", lastActivityAt: "2026-12-29T08:00:00Z",
        }),
        items: [
          { key: "same-child", hostId: "local", id: "same-child" },
          { key: "cross-child", hostId: "local", id: "cross-child" },
          { key: "cross-grandchild", hostId: "local", id: "cross-grandchild" },
        ],
      },
    ];
    const { react, mount } = createReact();
    const { useSessionStatus } = loadClient("client/sidebar/use-session-status.ts", [], {
      react,
      modules: {
        "@getpaseo/plugin/client": {
          useAgents: () => groups,
          useWorkspaces: () => [],
        },
        "../../shared/session-status": statusModule,
        "../../shared/sidebar-perf": perfModule,
        "../../shared/workspace-activity": activityModule,
        "../agent-activity": { useAgentActivity: () => new Map() },
      },
    });
    const rendered = mount(
      (wsMap?: Map<string, string>) => useSessionStatus(crossBlocks, parents, new Set(["local"]), wsMap),
      workspaces,
    );
    const result = rendered.tree();
    assert.equal(result.agentStatus.get("same-child")?.bucket, "done");
    assert.equal(result.agentStatus.get("cross-child")?.bucket, "attention");
    assert.equal(result.agentStatus.get("cross-child")?.closed, true);
    assert.equal(result.agentStatus.get("cross-grandchild")?.bucket, "done");
    assert.equal(result.workspaceStatus.get("ws-a"), undefined);
    assert.deepEqual(result.workspaceStatus.get("ws-b"), [{ bucket: "attention", count: 1 }]);
    const counts = countFilterWorkspaces(crossBlocks, EMPTY_SIDEBAR_FILTER, {
      projectMeta: new Map(), rowMeta: new Map(), agentStatus: result.agentStatus,
    }, result.descendantSummary);
    assert.equal(counts.attention, 1);

    // Loading state without workspace map must not promote sub-agents.
    const loadingResult = rendered.update(new Map());
    assert.equal(loadingResult.agentStatus.get("cross-child")?.bucket, "done");

    // Once read in Paseo, unread clears back to done.
    groups = [
      groups[0]!,
      {
        key: agentStatusKey({
          status: "closed", requiresAttention: false, attentionReason: null,
          parentAgent: "parent", lastActivityAt: "2026-12-29T08:00:00Z",
        }),
        items: groups[1]!.items,
      },
    ];
    const afterRead = rendered.update(workspaces);
    assert.equal(afterRead.agentStatus.get("cross-child")?.bucket, "done");
    assert.equal(afterRead.workspaceStatus.get("ws-b"), undefined);
  });
});
