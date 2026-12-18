import assert from "node:assert/strict";
import { describe, test } from "node:test";
import type { ProjectTree } from "../shared/tree.ts";
import { workspaceBuckets, projectActivity } from "../shared/workspace-activity.ts";
import {
  ACTIVITY_BUCKET_MS,
  computeDescendantSummaries,
  shareUnchanged,
  shownBranches,
  computeProjectIndex,
  quantizeActivityMs,
  type AgentStatusEntry,
} from "../shared/sidebar-perf.ts";

describe("quantizeActivityMs", () => {
  test("buckets timestamps within the same 15s window to the exact same value", () => {
    const base = 1_700_000_010_000; // divisible? let's compute relative to ACTIVITY_BUCKET_MS
    const start = Math.floor(base / ACTIVITY_BUCKET_MS) * ACTIVITY_BUCKET_MS;
    assert.equal(quantizeActivityMs(start), start);
    assert.equal(quantizeActivityMs(start + 1), start);
    assert.equal(quantizeActivityMs(start + ACTIVITY_BUCKET_MS - 1), start);
    assert.equal(quantizeActivityMs(start + ACTIVITY_BUCKET_MS), start + ACTIVITY_BUCKET_MS);
  });

  test("handles zero, negative, and non-finite inputs safely", () => {
    assert.equal(quantizeActivityMs(0), 0);
    assert.equal(quantizeActivityMs(-100), 0);
    assert.equal(quantizeActivityMs(Number.NaN), 0);
    assert.equal(quantizeActivityMs(Number.POSITIVE_INFINITY), 0);
  });
});

describe("computeDescendantSummaries", () => {
  test("aggregates running count, activeTurn, and most urgent bucket bottom-up without counting self", () => {
    const blocks: ProjectTree[] = [
      {
        projectKey: "p1",
        roots: [
          {
            kind: "workspace",
            key: "ws-1",
            agentKey: "ag-root",
            children: [
              {
                kind: "agent",
                key: "ag-child-1",
                children: [
                  {
                    kind: "workspace",
                    key: "ws-nested",
                    agentKey: "ag-leaf-perm",
                    children: [],
                  },
                ],
              },
              {
                kind: "agent",
                key: "ag-child-2",
                children: [],
              },
            ],
          },
        ],
      },
    ];

    const status = new Map<string, AgentStatusEntry>([
      ["ag-root", { bucket: "running", activeTurn: true, pendingPermission: false }],
      ["ag-child-1", { bucket: "running", activeTurn: true, pendingPermission: false }],
      ["ag-leaf-perm", { bucket: "needs_input", activeTurn: false, pendingPermission: true }],
      ["ag-child-2", { bucket: "failed", activeTurn: false, pendingPermission: false }],
    ]);

    const summaries = computeDescendantSummaries(blocks, status);

    // Leaf has no descendants
    assert.deepEqual(summaries.get("ws-nested"), {
      totalCount: 0,
      runningCount: 0,
      waitingCount: 0,
      unreadCount: 0,
      hasActiveDescendants: false,
      hasPendingPermission: false,
      needsCount: 0,
      failedCount: 0,
    });

    // ag-child-1 sees ws-nested's agent (needs_input + pendingPermission)
    assert.deepEqual(summaries.get("ag-child-1"), {
      totalCount: 1,
      runningCount: 0,
      waitingCount: 0,
      unreadCount: 0,
      hasActiveDescendants: false,
      hasPendingPermission: true,
      needsCount: 1,
      failedCount: 0,
    });

    // ws-1 sees ag-child-1 (running, active), ws-nested/ag-leaf-perm (needs_input, pendingPermission),
    // and ag-child-2 (failed); does NOT double-count its own ag-root!
    assert.deepEqual(summaries.get("ws-1"), {
      totalCount: 3,
      runningCount: 1,
      waitingCount: 0,
      unreadCount: 0,
      hasActiveDescendants: true,
      hasPendingPermission: true,
      needsCount: 1,
      failedCount: 1,
    });

    const pendingProjects = projectActivity(blocks, workspaceBuckets(blocks, status, summaries));
    assert.deepEqual(pendingProjects.get("p1"), [
      { bucket: "needs_input", count: 1 }, { bucket: "failed", count: 1 }, { bucket: "running", count: 1 },
    ]);
  });

  test("distinguishes initializing activeTurn when bucket is needs_input or failed", () => {
    const blocks: ProjectTree[] = [
      {
        projectKey: "p1",
        roots: [
          {
            kind: "workspace",
            key: "ws-1",
            agentKey: null,
            children: [
              { kind: "agent", key: "ag-1", children: [] },
            ],
          },
        ],
      },
    ];
    const status = new Map<string, AgentStatusEntry>([
      ["ag-1", { bucket: "needs_input", activeTurn: true, pendingPermission: false }],
    ]);
    const summaries = computeDescendantSummaries(blocks, status);
    assert.deepEqual(summaries.get("ws-1"), {
      totalCount: 1,
      runningCount: 0,
      waitingCount: 0,
      unreadCount: 0,
      hasActiveDescendants: true,
      hasPendingPermission: false,
      needsCount: 1,
      failedCount: 0,
    });
    assert.equal(workspaceBuckets(blocks, status, summaries).get("ws-1")?.[0]?.bucket, "needs_input");
  });

  test("aggregates waiting and unread descendants independently", () => {
    const blocks: ProjectTree[] = [
      {
        projectKey: "p1",
        roots: [
          {
            kind: "workspace",
            key: "ws-1",
            agentKey: "ag-root",
            children: [
              { kind: "agent", key: "ag-wait", children: [] },
              { kind: "agent", key: "ag-att", children: [] },
            ],
          },
        ],
      },
    ];
    const status = new Map<string, AgentStatusEntry>([
      ["ag-root", { bucket: "done", activeTurn: false }],
      ["ag-wait", { bucket: "waiting", activeTurn: false }],
      ["ag-att", { bucket: "attention", activeTurn: false }],
    ]);
    const summaries = computeDescendantSummaries(blocks, status);
    assert.equal(summaries.get("ws-1")?.waitingCount, 1);

    assert.equal(summaries.get("ws-1")?.unreadCount, 1);
    const urgency = projectActivity(blocks, workspaceBuckets(blocks, status, summaries));
    assert.deepEqual(urgency.get("p1"), [
      { bucket: "attention", count: 1 }, { bucket: "waiting", count: 1 },
    ]);
  });

  test("project activity includes pending permission on the root agent itself", () => {
    const blocks: ProjectTree[] = [
      {
        projectKey: "p-root-perm",
        roots: [
          { kind: "workspace", key: "ws-root", agentKey: "ag-root", children: [] },
        ],
      },
      {
        projectKey: "p-clean",
        roots: [
          { kind: "workspace", key: "ws-clean", agentKey: "ag-clean", children: [] },
        ],
      },
    ];
    const status = new Map<string, AgentStatusEntry>([
      ["ag-root", { bucket: "needs_input", activeTurn: false, pendingPermission: true }],
      ["ag-clean", { bucket: "done", activeTurn: false, pendingPermission: false }],
    ]);
    const summaries = computeDescendantSummaries(blocks, status);
    const pendingProjects = projectActivity(blocks, workspaceBuckets(blocks, status, summaries));
    assert.deepEqual(pendingProjects.get("p-root-perm")?.[0], { bucket: "needs_input", count: 1 });
    assert.equal(pendingProjects.has("p-clean"), false);
  });
});

describe("computeProjectIndex", () => {
  test("computes per-host section index and last in a single O(P) pass", () => {
    const blocks = [
      { projectKey: "h1:a" },
      { projectKey: "h1:b" },
      { projectKey: "h2:c" },
      { projectKey: "h1:d" },
      { projectKey: "h2:e" },
    ];
    const index = computeProjectIndex(blocks, (key) => key.split(":")[0]!);
    assert.deepEqual(index.get("h1:a"), { index: 0, last: 2 });
    assert.deepEqual(index.get("h1:b"), { index: 1, last: 2 });
    assert.deepEqual(index.get("h1:d"), { index: 2, last: 2 });
    assert.deepEqual(index.get("h2:c"), { index: 0, last: 1 });
    assert.deepEqual(index.get("h2:e"), { index: 1, last: 1 });
  });
});

describe("projectActivity", () => {
  test("counts workspaces once per displayed state, including loading workspaces, excluding moved pins", () => {
    const ws = (key: string) => ({ kind: "workspace" as const, key, agentKey: null, children: [] });
    const blocks = [
      { projectKey: "p1", roots: [ws("w1"), ws("w2")], idle: [ws("loading")] },
      { projectKey: "p2", roots: [ws("w3")] },
      { projectKey: "p3", roots: [ws("w4"), ws("w5")] },
    ];
    const result = projectActivity(blocks, new Map([
      ["w1", [{ bucket: "attention", count: 1 }]],
      ["w2", [{ bucket: "running", count: 4 }]],
      ["loading", [{ bucket: "running", count: 1 }]],
      ["moved", [{ bucket: "failed", count: 1 }]],
      ["w4", [{ bucket: "running", count: 1 }]],
      ["w5", [{ bucket: "needs_input", count: 2 }]],
    ]));
    assert.deepEqual(result.get("p1"), [{ bucket: "attention", count: 1 }, { bucket: "running", count: 2 }]);
    assert.equal(result.has("p2"), false);
    assert.deepEqual(result.get("p3"), [{ bucket: "needs_input", count: 1 }, { bucket: "running", count: 1 }]);
  });
});

describe("shareUnchanged", () => {
  const same = (a: { n: number }, b: { n: number }) => a.n === b.n;
  test("returns the previous map when no value changed", () => {
    const prev = new Map([["a", { n: 1 }], ["b", { n: 2 }]]);
    const next = new Map([["a", { n: 1 }], ["b", { n: 2 }]]);
    assert.equal(shareUnchanged(prev, next, same), prev);
  });
  test("keeps unchanged values' objects and takes changed or new ones", () => {
    const a = { n: 1 };
    const prev = new Map([["a", a], ["b", { n: 2 }]]);
    const b = { n: 3 };
    const c = { n: 4 };
    const result = shareUnchanged(prev, new Map([["a", { n: 1 }], ["b", b], ["c", c]]), same);
    assert.notEqual(result, prev);
    assert.equal(result.get("a"), a);
    assert.equal(result.get("b"), b);
    assert.equal(result.get("c"), c);
  });
  test("a removed key counts as a change", () => {
    const prev = new Map([["a", { n: 1 }], ["b", { n: 2 }]]);
    const result = shareUnchanged(prev, new Map([["a", { n: 1 }]]), same);
    assert.notEqual(result, prev);
    assert.deepEqual([...result.keys()], ["a"]);
  });
});

describe("shownBranches", () => {
  test("shows up to two and counts the rest", () => {
    assert.deepEqual(shownBranches(["a"]), { shown: ["a"], more: 0 });
    assert.deepEqual(shownBranches(["a", "b"]), { shown: ["a", "b"], more: 0 });
    assert.deepEqual(shownBranches(["a", "b", "c", "d"]), { shown: ["a", "b"], more: 2 });
  });
});
