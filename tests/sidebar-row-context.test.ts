import test from "node:test";
import assert from "node:assert/strict";
import { createReact, loadClient, stubModule } from "./helpers/client-sandbox.ts";

test("rows keep stable actions across folds, and read the latest project, pin and drag handlers", () => {
  const { react, mount } = createReact();
  const { useRowActions, useRowContext } = loadClient("client/sidebar/use-row-context.ts", [], { react });
  const calls: unknown[] = [];
  const store = new Map();
  const render = mount(({ revision, compact, refs }) => {
    const actions = useRowActions({
      hostLabel: (host: string) => host + revision,
      toggleNode: (...args: unknown[]) => calls.push([revision, ...args]),
      setPins: (...args: unknown[]) => calls.push([revision, ...args]),
      dragEnd: (...args: unknown[]) => calls.push([revision, ...args]),
    });
    return useRowContext({ ...actions, compact, refs });
  }, { revision: 1, compact: false, refs: store });
  const first = render.tree();
  assert.equal(first, render.update({ revision: 2, compact: false, refs: store }));
  assert.equal(first.hostLabel("a"), "a2");
  first.toggleNode("a", true);
  first.setPins(["a"], false);
  first.dragEnd({ key: "a" }, null);
  assert.deepEqual(calls, [[2, "a", true], [2, ["a"], false], [2, { key: "a" }, null]]);
  const compact = render.update({ revision: 2, compact: true, refs: store });
  assert.notEqual(compact, first);
  assert.notEqual(render.update({ revision: 2, compact: true, refs: new Map() }), compact);
});

test("a finished turn refreshes each local directory once, including consecutive turns in one folder", () => {
  const { react, mount } = createReact();
  const pending: Array<() => void> = [];
  const requests: string[][] = [];
  let now = 5000;
  const queryClient = { setQueryData() {} };
  const rpc = async ({ cwds }: { cwds: string[] }) => {
    requests.push([...cwds]);
    return { hostId: "own", worktrees: {} };
  };
  const { WorktreeBridge } = loadClient("client/worktrees.ts", [], {
    react: { ...react, useEffect(fn: () => void, deps: unknown[]) {
      react.useMemo(() => { pending.push(fn); }, deps);
    } },
    globals: { Date: { now: () => now } },
    modules: {
      "@getpaseo/plugin/client": stubModule({ useRpc: () => rpc }),
      "@tanstack/react-query": {
        useQueryClient: () => queryClient,
        useQuery: () => ({ data: new Map(), isPlaceholderData: false }),
      },
      "../shared/project-rpc": { MAX_WORKTREE_CWDS: 50 },
      "../shared/sidebar-perf": { shareUnchanged: (prev: unknown) => prev },
    },
  });
  const base = {
    enabled: true, ownHost: "own", cwds: ["/repo", "/other"], store: { setMap() {} },
    entityCwds: new Map([["a", "/repo"], ["b", "/repo"], ["c", "/other"]]),
    activeAgent: null, activeWorkspace: null,
  };
  const run = mount(WorktreeBridge, { ...base, activeTurns: new Set(["a", "b", "remote"]) });
  function flush() { while (pending.length) pending.shift()!(); }
  flush();
  assert.deepEqual(requests, []);
  const update = (keys: string[], enabled = true) => {
    now += 2000;
    run.update({ ...base, enabled, activeTurns: new Set(keys) });
    flush();
  };
  update([]);
  update(["a"]);
  update([]);
  assert.deepEqual(requests, [["/repo"], ["/repo"]]);
  update(["c"]);
  update([], false);
  assert.equal(requests.length, 2);
  update([]);
  assert.deepEqual(requests[2], ["/other"]);
});
