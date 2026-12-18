import assert from "node:assert/strict";
import { test } from "node:test";
import { createReact, loadClient, stubModule } from "./helpers/client-sandbox.ts";

test("the sidebar can stop and resume all three polling queries without dropping cached answers", () => {
  const enabled: boolean[] = [];
  const modules = {
    "@getpaseo/plugin/client": stubModule({ useRpc: () => () => {} }),
    "@tanstack/react-query": {
      useQueryClient: () => ({}),
      useQuery: (opts: { enabled: boolean }) => {
        enabled.push(opts.enabled);
        return { data: "local", isSuccess: true, isPlaceholderData: true };
      },
    },
  };
  const { useNamedOwnHost } = loadClient("client/own-host.ts", [], { modules });
  const { WorktreeBridge } = loadClient("client/worktrees.ts", [], { modules });
  const { RetitleBridge } = loadClient("client/retitle.ts", [], { modules });
  for (const visible of [true, false, true]) {
    assert.equal(useNamedOwnHost(visible), "local");
    WorktreeBridge({ enabled: visible, ownHost: "local", cwds: ["/project"], activeTurns: new Set(), entityCwds: new Map() });
    RetitleBridge({ enabled: visible, ownHost: "local" });
    assert.deepEqual(enabled.splice(0), [visible, visible, visible]);
  }
});

test("the shared spinner releases its loop while hidden and starts again when shown", () => {
  const events: string[] = [];
  let visible = true;
  let effect!: () => void | (() => void);
  const { StatusRing } = loadClient("client/marks.tsx", [], {
    react: { ...createReact().react, useEffect: (fn: typeof effect) => { effect = fn; } },
    modules: {
      "./sidebar/view-visibility": { useSidebarVisible: () => visible },
      "react-native": {
        Platform: { OS: "web" }, Easing: {}, Animated: {
          Value: class { interpolate() { return {}; } setValue() {} },
          timing() {}, loop: () => ({ start: () => events.push("start"), stop: () => events.push("stop") }),
        },
      },
    },
  });
  let cleanup: ReturnType<typeof effect> = undefined;
  for (visible of [true, false, true]) {
    cleanup?.();
    StatusRing({ color: "red" });
    cleanup = effect();
  }
  assert.deepEqual(events, ["start", "stop", "start"]);
  cleanup?.();
});

test("terminal and task detail clocks only tick with a visible start time", () => {
  let visible = true;
  let timers = 0;
  let effect!: () => void | (() => void);
  const { useLiveElapsed } = loadClient("client/tree/running.tsx", [], {
    react: { ...createReact().react, useEffect: (fn: typeof effect) => { effect = fn; } },
    modules: {
      "../sidebar/view-visibility": { useSidebarVisible: () => visible },
      "../../shared/running-items": { formatElapsed: () => "1m" },
    },
    globals: {
      setInterval: () => ++timers,
      clearInterval: () => --timers,
    },
  });
  assert.equal(useLiveElapsed(null), null);
  effect();
  assert.equal(timers, 0);
  const start = "2026-12-15T00:00:00Z";
  for (visible of [true, false, true]) {
    assert.equal(useLiveElapsed(start), "1m");
    const cleanup = effect();
    assert.equal(timers, Number(visible));
    cleanup?.();
    assert.equal(timers, 0);
  }
});
