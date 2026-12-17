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
    WorktreeBridge({ enabled: visible, ownHost: "local", cwds: ["/project"] });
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
