import assert from "node:assert/strict";
import { test } from "node:test";
import { createKeyedStore } from "../client/keyed-store.ts";
import * as time from "../shared/session-time.ts";
import { loadClient } from "./helpers/client-sandbox.ts";
import { activityMinute, formatSessionTime, sessionTimes } from "../shared/session-time.ts";

test("timestamps use local calendar boundaries including yesterday across New Year", () => {
  const now = new Date(2026, 0, 1, 0, 5);
  const label = (d: Date) => formatSessionTime(d.getTime(), now, "昨天");
  assert.deepEqual(label(new Date(2026, 0, 1, 0, 1)), { short: "00:01", full: "2026-01-01 00:01" });
  assert.deepEqual(label(new Date(2025, 11, 31, 23, 59)), { short: "昨天", full: "2025-12-31 23:59" });
  assert.equal(label(new Date(2025, 11, 30)).short, "25/12/30");
  // The start of today, rather than a rolling 24h window, controls the label.
  const today = new Date(2026, 2, 9, 22, 30);
  const other = (d: Date) => formatSessionTime(d.getTime(), today, "Yest.").short;
  assert.equal(other(new Date(2026, 2, 8, 0, 5)), "Yest.");
  assert.equal(other(new Date(2026, 2, 7, 23, 59)), "03/07");
});

test("preserved history wins over startup churn and the same minute stays stable", () => {
  const last = "2026-12-08T01:15:59.999Z";
  const opened = "2026-12-10T00:00:12.000Z";
  const minute = Date.parse("2026-12-08T01:15:00.000Z");
  assert.equal(activityMinute(opened, last, Date.parse(last)), minute);
  assert.equal(activityMinute(last, opened), minute);
  assert.equal(activityMinute("unknown", last), minute);
  assert.equal(activityMinute("", ""), 0);
});

test("workspace time covers its own latest chat and keeps equal ids on different hosts independent", () => {
  const ref = (host: string, id: string) => JSON.stringify([host, id]);
  const local = ref("local", "ws");
  const remote = ref("remote", "ws");
  const a = ref("local", "chat");
  const b = ref("local", "closed");
  const c = ref("remote", "chat");
  const owners = new Map([[a, local], [b, local], [c, remote]]);
  const times = sessionTimes([
    { key: String(+new Date(2026, 11, 15, 17, 22)), items: [{ key: b }] },
    { key: String(+new Date(2026, 11, 14, 16, 0)), items: [{ key: a }, { key: c }] },
    { key: "0", items: [{ key: "unknown" }] },
  ], owners, new Date(2026, 11, 15, 18), "昨天");
  assert.equal(times.get(local)?.short, "17:22");
  assert.equal(times.get(a)?.short, "昨天");
  assert.equal(times.get(b)?.short, "17:22");
  assert.equal(times.get(remote)?.short, "昨天");
  assert.equal(times.get(c)?.full, "2026-12-14 16:00");
  assert.equal(times.has("unknown"), false);
  assert.equal(times.has("empty"), false);
});

test("one shared midnight refresh updates the date and is cancelled on unmount", (t) => {
  const now = new Date(2026, 11, 15, 23, 59, 59);
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: now.getTime() });
  const cleanup: (() => void)[] = [];
  const store = createKeyedStore<time.SessionTime>();
  const { SessionTimeBridge } = loadClient<{
    SessionTimeBridge: typeof import("../client/sidebar/session-time-bridge.ts").SessionTimeBridge;
  }>("client/sidebar/session-time-bridge.ts", [], {
    globals: { Date },
    react: {
      memo: (component: unknown) => component,
      useLayoutEffect: (effect: () => () => void) => cleanup.push(effect()),
    },
    modules: {
      "../../shared/session-time": time,
      "./use-tree-data": { visibleAgent: () => true },
      "@getpaseo/plugin/client": {
        useTranslation: () => ({ t: () => "昨天" }),
        useAgents: () => [{ key: String(now.getTime() - 59000), items: [{ key: "a" }] }],
      },
    },
  });
  SessionTimeBridge({ owners: new Map([["a", "w"]]), status: new Map(), store });
  assert.equal(store.get("w")?.short, "23:59");
  t.mock.timers.tick(1000);
  assert.equal(store.get("w")?.short, "昨天");
  assert.equal(store.get("a")?.short, "昨天");
  for (const unmount of cleanup) unmount();
  t.mock.timers.tick(25 * 3600 * 1000);
  assert.equal(store.current().size, 0);
});
