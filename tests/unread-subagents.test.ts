import assert from "node:assert/strict";
import { describe, test } from "node:test";
import type { ProjectTree } from "../shared/tree.ts";
import { workspaceBuckets, projectActivity } from "../shared/workspace-activity.ts";
import { computeDescendantSummaries, type AgentStatusEntry, type SidebarBucket } from "../shared/sidebar-perf.ts";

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
});
