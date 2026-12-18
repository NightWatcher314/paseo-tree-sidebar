import "./helpers/isolated-home.ts";
import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { appendFileSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { PluginServerContext } from "@getpaseo/plugin/server";
import { inspectBackgroundWork } from "../shared/agent-rpc.ts";
import {
  EMPTY_LOG_BUFFER,
  appendLogChunk,
  backgroundWorkPanelIdentity,
  backgroundWorkPanelParams,
  cleanTerminalOutput,
  formatCadenceInterval,
} from "../shared/background-work-log.ts";
import {
  claudeProjectSlug,
  extractRawTaskId,
  readOutputFileSlice,
  resolveClaudeTaskOutputFile,
  trimIncompleteUtf8Tail,
} from "../server/core/background-work-log.ts";
import { registerAgent } from "../server/agent.ts";
import { createLocalDaemonPool, type LocalDaemon } from "../server/core/local-daemon.ts";
import { createReact, findAll, loadClient, plain, stubModule, textOf } from "./helpers/client-sandbox.ts";

describe("shared background-work-log helpers", () => {
  test("cleanTerminalOutput strips ANSI escapes, normalizes CRLF, and resolves progress-bar carriage overwrites", () => {
    const raw =
      "\x1b[32mBuilding\x1b[0m...\r\n" +
      "0% [          ]\r50% [=====     ]\r100% [==========]\n" +
      "\x1b]0;window-title\x07Done\r";
    assert.equal(cleanTerminalOutput(raw), "Building...\n100% [==========]\nDone");
  });

  test("appendLogChunk appends incrementally, resets on rotation, and trims head cleanly on line boundary", () => {
    let state = EMPTY_LOG_BUFFER;
    state = appendLogChunk(state, { chunk: "line-1\nline-2\n", reset: true, truncatedHead: false }, 100);
    assert.deepEqual(state, { text: "line-1\nline-2\n", truncatedHead: false });

    const unchanged = appendLogChunk(state, { chunk: "", reset: false, truncatedHead: false }, 100);
    assert.equal(unchanged, state, "empty delta preserves reference identity");

    state = appendLogChunk(state, { chunk: "\x1b[31mline-3\x1b[0m\nline-4\n", reset: false, truncatedHead: false }, 18);
    assert.equal(state.truncatedHead, true);
    assert.equal(state.text, "line-3\nline-4\n");

    const rotated = appendLogChunk(state, { chunk: "fresh\n", reset: true, truncatedHead: false }, 100);
    assert.deepEqual(rotated, { text: "fresh\n", truncatedHead: false });
  });

  test("formatCadenceInterval formats seconds, minutes, hours, and days", () => {
    assert.equal(formatCadenceInterval(45_000), "45s");
    assert.equal(formatCadenceInterval(300_000), "5m");
    assert.equal(formatCadenceInterval(5_400_000), "1h 30m");
    assert.equal(formatCadenceInterval(90_000_000), "1d 1h");
  });

  test("backgroundWorkPanelParams validates empty and keyed params and rejects non-string itemId", () => {
    assert.deepEqual(backgroundWorkPanelParams.parse({}), {});
    assert.deepEqual(backgroundWorkPanelParams.parse({ itemId: "bg_shell_1" }), { itemId: "bg_shell_1" });
    assert.deepEqual(backgroundWorkPanelParams.parse({ itemId: undefined }), { itemId: undefined });
    assert.equal(backgroundWorkPanelParams.safeParse({ itemId: 123 }).success, false);
    assert.equal(backgroundWorkPanelParams.safeParse({ itemId: null }).success, false);
  });

  test("backgroundWorkPanelIdentity keys tabs per itemId and coalesces per agent without itemId", () => {
    assert.equal(backgroundWorkPanelIdentity({ agentId: "ag_1", itemId: "bg_1" }), "ag_1:bg_1");
    assert.equal(backgroundWorkPanelIdentity({ agentId: "ag_1", itemId: "  bg_2  " }), "ag_1:bg_2");
    assert.equal(backgroundWorkPanelIdentity({ agentId: "ag_1" }), "ag_1");
    assert.equal(backgroundWorkPanelIdentity({ agentId: "ag_1", itemId: "" }), "ag_1");
    assert.equal(backgroundWorkPanelIdentity({ agentId: "ag_1", itemId: "   " }), "ag_1");
  });
});

describe("server Claude task .output resolution, safety boundaries, and incremental UTF-8 reading", () => {
  test("extractRawTaskId strips provider: escape and rejects traversal or daemon ids", () => {
    assert.equal(extractRawTaskId("b4y3fts8f"), "b4y3fts8f");
    assert.equal(extractRawTaskId("provider:task_123-abc"), "task_123-abc");
    assert.equal(extractRawTaskId("heartbeat:sch_1"), null);
    assert.equal(extractRawTaskId("daemon:change-request-watch:1"), null);
    assert.equal(extractRawTaskId("../etc/passwd"), null);
    assert.equal(extractRawTaskId("a/b"), null);
    assert.equal(extractRawTaskId(""), null);
  });

  test("resolveClaudeTaskOutputFile locates session task .output and blocks symlinks escaping claude-<uid>", async () => {
    const root = realpathSync.native(mkdtempSync(join(tmpdir(), "tree-sidebar-bg-log-")));
    try {
      const uid = typeof process.getuid === "function" ? process.getuid() : null;
      const claudeDir = join(root, uid !== null ? `claude-${uid}` : "claude");
      const cwd = "/workspace/acme.web/app";
      const slug = claudeProjectSlug(cwd);
      assert.equal(slug, "-workspace-acme-web-app");

      const tasksDir = join(claudeDir, slug, "sess_01", "tasks");
      mkdirSync(tasksDir, { recursive: true });
      const outputFile = join(tasksDir, "task_ok.output");
      writeFileSync(outputFile, "hello world\n");

      const found = await resolveClaudeTaskOutputFile({
        cwd,
        sessionIds: ["sess_01"],
        itemId: "provider:task_ok",
        tmpDirs: [root],
        uid,
      });
      assert.ok(found);
      assert.equal(found.filePath, outputFile);

      const outside = join(root, "outside");
      mkdirSync(outside);
      writeFileSync(join(outside, "task_escape.output"), "secret\n");
      const linkedTasks = join(claudeDir, slug, "sess_escape", "tasks");
      mkdirSync(dirname(linkedTasks), { recursive: true });
      symlinkSync(outside, linkedTasks, process.platform === "win32" ? "junction" : "dir");

      const escaped = await resolveClaudeTaskOutputFile({
        cwd,
        sessionIds: ["sess_escape"],
        itemId: "task_escape",
        tmpDirs: [root],
        uid,
      });
      assert.equal(escaped, null, "symlink outside claude-<uid> is refused");
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test("readOutputFileSlice reads incremental offsets, avoids split multi-byte UTF-8, and handles truncation", async () => {
    const root = realpathSync.native(mkdtempSync(join(tmpdir(), "tree-sidebar-slice-")));
    try {
      const file = join(root, "job.output");
      writeFileSync(file, "step 1\n");

      const first = await readOutputFileSlice(file);
      assert.deepEqual(first, {
        chunk: "step 1\n",
        nextOffset: 7,
        totalBytes: 7,
        reset: true,
        truncatedHead: false,
      });

      const idle = await readOutputFileSlice(file, { offset: first.nextOffset });
      assert.equal(idle.chunk, "");
      assert.equal(idle.nextOffset, 7);
      assert.equal(idle.reset, false);

      // Write only the first 2 bytes of a 3-byte UTF-8 character ("中" = e4 b8 ad), then finish it.
      appendFileSync(file, Buffer.from([0xe4, 0xb8]));
      const partial = await readOutputFileSlice(file, { offset: first.nextOffset });
      assert.equal(partial.chunk, "");
      assert.equal(partial.nextOffset, 7, "holds back incomplete multi-byte UTF-8 tail");

      appendFileSync(file, Buffer.from([0xad, 0x0a]));
      const completed = await readOutputFileSlice(file, { offset: partial.nextOffset });
      assert.equal(completed.chunk, "中\n");
      assert.equal(completed.nextOffset, 11);
      assert.equal(completed.reset, false);

      // File recreated smaller than offset -> resets cleanly.
      writeFileSync(file, "ok\n");
      const afterReset = await readOutputFileSlice(file, { offset: completed.nextOffset });
      assert.equal(afterReset.reset, true);
      assert.equal(afterReset.chunk, "ok\n");
      assert.equal(afterReset.nextOffset, 3);

      // Large file (> 1024 min slice) truncates head cleanly at newline boundary.
      const manyLines = Array.from({ length: 120 }, (_, i) => `row-${String(i).padStart(3, "0")}-payload`).join("\n") + "\n";
      writeFileSync(file, manyLines);
      const tailed = await readOutputFileSlice(file, { maxBytes: 1024 });
      assert.equal(tailed.reset, true);
      assert.equal(tailed.truncatedHead, true);
      assert.ok(tailed.chunk.startsWith("row-"), `starts cleanly on a line boundary: ${tailed.chunk.slice(0, 20)}`);
      assert.ok(tailed.chunk.endsWith("row-119-payload\n"));

      assert.equal(trimIncompleteUtf8Tail(Buffer.from([0x61, 0xe4, 0xb8])), 1);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

describe("agent.background-work.inspect RPC handler", () => {
  test("serves Claude .output slices with path caching, inspects heartbeats on ownHost, and refuses other hosts", async () => {
    const root = realpathSync.native(mkdtempSync(join(tmpdir(), "tree-sidebar-inspect-rpc-")));
    const uid = typeof process.getuid === "function" ? process.getuid() : null;
    const claudeDir = join(root, uid !== null ? `claude-${uid}` : "claude");
    const cwd = "/workspace/demo";
    const slug = claudeProjectSlug(cwd);
    const outDir = join(claudeDir, slug, "sess_claude_1", "tasks");
    mkdirSync(outDir, { recursive: true });
    const outFile = join(outDir, "b_run_1.output");
    writeFileSync(outFile, "compiling...\n");

    let refreshAgentCalls = 0;
    const handlers = new Map<string, (input: unknown, context?: unknown) => Promise<unknown>>();
    const server = {
      handle(contract: { name: string }, h: (input: unknown, context?: unknown) => Promise<unknown>) {
        handlers.set(contract.name, h);
      },
    } as unknown as PluginServerContext;

    const fakeContext = {
      paseo: {
        hosts: {
          list: async () => ({ self: { serverId: "srv_own" } }),
        },
        agents: {
          ref: (agentId: string) => ({
            refresh: async () => {
              refreshAgentCalls++;
              if (agentId === "ag_claude") {
                return {
                  agent: {
                    id: "ag_claude",
                    provider: "claude",
                    cwd,
                    runtimeInfo: { provider: "claude", sessionId: "sess_claude_1" },
                  },
                };
              }
              if (agentId === "ag_codex") {
                return {
                  agent: { id: "ag_codex", provider: "codex", cwd },
                };
              }
              return null;
            },
          }),
        },
      },
    };

    const pool = createLocalDaemonPool(async (): Promise<LocalDaemon> => ({
      connect: async () => {},
      close: async () => {},
      getLastServerInfoMessage: () => ({ serverId: "srv_own" }),
      clearAgentAttention: async () => {},
      updateAgent: async () => {},
      removeProject: async () => ({ removedWorkspaceIds: [] }),
      scheduleInspect: async ({ id }: { id: string }) => {
        if (id !== "sch_hb_1") return { schedule: null, error: "not found" };
        return {
          error: null,
          schedule: {
            id: "sch_hb_1",
            name: "PR check",
            prompt: "Check CI status and summarize failures.",
            status: "active",
            cadence: { type: "every", everyMs: 300_000 },
            nextRunAt: "2026-04-17T10:05:00.000Z",
            lastRunAt: "2026-04-17T10:00:00.000Z",
            target: { type: "agent", agentId: "ag_claude" },
            runs: [
              {
                id: "run_1",
                scheduledFor: "2026-04-17T09:55:00.000Z",
                startedAt: "2026-04-17T09:55:01.000Z",
                endedAt: "2026-04-17T09:55:09.000Z",
                status: "succeeded",
                output: "All checks green.",
                error: null,
              },
              {
                id: "run_2",
                scheduledFor: "2026-04-17T10:00:00.000Z",
                startedAt: "2026-04-17T10:00:01.000Z",
                endedAt: "2026-04-17T10:00:04.000Z",
                status: "failed",
                output: null,
                error: "Timeout contacting runner",
              },
            ],
          },
        };
      },
    }));

    const stop = registerAgent(server, pool, { tmpDirs: [root], uid });
    const call = (raw: unknown) =>
      handlers.get(inspectBackgroundWork.name)!(inspectBackgroundWork.input.parse(raw), fakeContext) as Promise<
        ReturnType<typeof inspectBackgroundWork.output.parse>
      >;

    try {
      // 1. Remote host is refused cleanly without touching local agent info or files.
      const remote = await call({ hostId: "srv_remote", agentId: "ag_claude", itemId: "b_run_1" });
      assert.equal(remote.done, false);
      assert.equal(refreshAgentCalls, 0);

      // 2. Claude background task returns initial slice, then reuses cached path on delta poll without re-calling refresh.
      const first = inspectBackgroundWork.output.parse(
        await call({ hostId: "srv_own", agentId: "ag_claude", itemId: "b_run_1" }),
      );
      assert.equal(first.done, true);
      assert.equal(first.source, "output-file");
      assert.equal(first.provider, "claude");
      assert.equal(first.log?.chunk, "compiling...\n");
      assert.equal(refreshAgentCalls, 1);

      appendFileSync(outFile, "[exited with code 0]\n");
      const second = inspectBackgroundWork.output.parse(
        await call({
          hostId: "srv_own",
          agentId: "ag_claude",
          itemId: "b_run_1",
          offset: first.log!.nextOffset,
        }),
      );
      assert.equal(second.log?.chunk, "[exited with code 0]\n");
      assert.equal(second.log?.reset, false);
      assert.equal(refreshAgentCalls, 1, "cached output path skips redundant agent refresh RPC");

      // 3. Heartbeat item inspects schedule and returns runs newest-first; wrong target agent is rejected.
      const hb = inspectBackgroundWork.output.parse(
        await call({ hostId: "srv_own", agentId: "ag_claude", itemId: "heartbeat:sch_hb_1" }),
      );
      assert.equal(hb.source, "heartbeat");
      assert.equal(hb.heartbeat?.prompt, "Check CI status and summarize failures.");
      assert.deepEqual(
        hb.heartbeat?.runs.map((r) => r.id),
        ["run_2", "run_1"],
      );

      const wrongAgentHb = await call({ hostId: "srv_own", agentId: "ag_codex", itemId: "heartbeat:sch_hb_1" });
      assert.equal(wrongAgentHb.source, "none");

      // 4. Non-Claude provider without output files returns source: "none" with provider name.
      const codex = await call({ hostId: "srv_own", agentId: "ag_codex", itemId: '["thr_1","proc_1"]' });
      assert.equal(codex.done, true);
      assert.equal(codex.provider, "codex");
      assert.equal(codex.source, "none");
    } finally {
      await stop();
      rmSync(root, { recursive: true, force: true });
    }
  });
});

describe("workspace-layout background-work focus tracking and BackgroundWorkPanel UI", () => {
  test("tracks focused tree-sidebar/background-work tabs and binds selected items via workspaceLayout", async () => {
    const { react } = createReact();
    const sharedBgLog = await import("../shared/background-work-log.ts");
    const bgStore = loadClient<Record<string, unknown>>("client/background-work-store.ts", [], { react });
    const wl = loadClient<{
      readFocusedRunningTabKey(state: unknown, hostId: string): string | null;
      parseFocusedRunningTab(raw: string | null): Record<string, unknown> | null;
      openBackgroundWorkTab(input: Record<string, unknown>): boolean;
      backgroundWorkTabKey(h: string, p: string, i: string): string;
    }>("client/workspace-layout.ts", [], {
      react,
      modules: {
        "../shared/background-work-log": sharedBgLog,
        "./background-work-store": bgStore,
      },
    });

    const parentRef = { kind: "agent", key: '["srv_a","ag_1"]', hostId: "srv_a", id: "ag_1" };
    const wsRef = { kind: "workspace", key: '["srv_a","ws_1"]', hostId: "srv_a", id: "ws_1" };
    const item = {
      id: "bg_shell_1",
      kind: "shell",
      description: "Run integration suite",
      command: "npm test",
      startedAt: "2026-04-17T10:00:00.000Z",
      canStop: true,
    };

    const events: string[] = [];
    const opened = wl.openBackgroundWorkTab({
      parent: parentRef,
      item,
      ownHost: "srv_a",
      workspaceRef: wsRef,
      activeWorkspaceKey: wsRef.key,
      workspaceLayout: (wsId: string) => ({
        open(target: { panelId: string; params?: Record<string, string> }) {
          events.push(`layout:${wsId}:${target.panelId}:${target.params?.agentId}:${target.params?.itemId}`);
          return { tabId: "tab_bg_1", paneId: "pane_1" };
        },
      }),
      navigation: { openWorkspace: () => {}, openAgent: () => {}, openTerminal: () => {}, openProject: () => {} },
      dismiss: () => events.push("dismiss"),
    });
    assert.equal(opened, true);
    assert.deepEqual(plain(events), ["layout:ws_1:background-work:ag_1:bg_shell_1", "dismiss"]);

    const rawFocused = wl.readFocusedRunningTabKey(
      {
        focusedTabId: "tab_bg_1",
        tabs: [{ id: "tab_bg_1", paneId: "pane_1", panelId: "tree-sidebar/background-work", params: { agentId: "ag_1" } }],
      },
      "srv_a",
    );
    assert.equal(rawFocused, wl.backgroundWorkTabKey("srv_a", "ag_1", "bg_shell_1"));
    assert.deepEqual(plain(wl.parseFocusedRunningTab(rawFocused)), {
      kind: "background",
      rowKey: wl.backgroundWorkTabKey("srv_a", "ag_1", "bg_shell_1"),
      hostId: "srv_a",
      parentAgentId: "ag_1",
      entryKey: "bg:bg_shell_1",
    });

    // Returns false when workspaceLayout is unavailable or target is on another host.
    const noLayout = wl.openBackgroundWorkTab({
      parent: parentRef,
      item,
      ownHost: "srv_a",
      workspaceRef: wsRef,
      activeWorkspaceKey: wsRef.key,
      navigation: { openWorkspace: () => {}, openAgent: () => {}, openTerminal: () => {}, openProject: () => {} },
      dismiss: () => {},
    });
    assert.equal(noLayout, false);
  });

  test("openBackgroundWorkTab passes agentId and itemId to workspaceLayout.open and switches workspace when needed", async () => {
    const { react } = createReact();
    const sharedBgLog = await import("../shared/background-work-log.ts");
    const bgStore = loadClient<Record<string, unknown>>("client/background-work-store.ts", [], { react });
    const wl = loadClient<{
      openBackgroundWorkTab(input: Record<string, unknown>): boolean;
    }>("client/workspace-layout.ts", [], {
      react,
      modules: {
        "../shared/background-work-log": sharedBgLog,
        "./background-work-store": bgStore,
      },
    });

    const parentRef = { kind: "agent", key: '["srv_a","ag_1"]', hostId: "srv_a", id: "ag_1" };
    const wsRef = { kind: "workspace", key: '["srv_a","ws_1"]', hostId: "srv_a", id: "ws_1" };
    const item = {
      id: "bg_shell_2",
      kind: "shell",
      description: "Run linter",
      command: "npm run lint",
      startedAt: "2026-04-17T10:05:00.000Z",
      canStop: true,
    };

    const calls: Array<Record<string, unknown>> = [];
    let workspaceSwitchCalls = 0;
    const opened = wl.openBackgroundWorkTab({
      parent: parentRef,
      item,
      ownHost: "srv_a",
      workspaceRef: wsRef,
      activeWorkspaceKey: '["srv_a","ws_other"]',
      workspaceLayout: () => ({
        open(target: { panelId: string; params?: Record<string, string> }) {
          calls.push(plain(target));
          return { tabId: "tab_bg_2", paneId: "pane_1" };
        },
      }),
      navigation: {
        openWorkspace: () => {
          workspaceSwitchCalls++;
        },
        openAgent: () => {},
        openTerminal: () => {},
        openProject: () => {},
      },
      dismiss: () => {},
    });
    assert.equal(opened, true);
    assert.equal(workspaceSwitchCalls, 1);
    assert.deepEqual(calls, [
      { panelId: "background-work", params: { agentId: "ag_1", itemId: "bg_shell_2" } },
    ]);
  });

  test("readFocusedRunningTabKey prefers tab.params.itemId over store lookup when multiple tabs exist for one agent", async () => {
    const { react } = createReact();
    const sharedBgLog = await import("../shared/background-work-log.ts");
    const bgStoreMod = loadClient<{
      backgroundWorkStore: {
        selectItem(h: string, a: string, item: unknown, tabId?: string): number;
        bindTabItem(h: string, tabId: string, a: string, itemId: string): void;
      };
    }>("client/background-work-store.ts", [], { react });
    const wl = loadClient<{
      readFocusedRunningTabKey(
        state: unknown,
        hostId: string,
        resolveBackgroundItemId?: (h: string, a: string, t: string) => string | null,
      ): string | null;
      backgroundWorkTabKey(h: string, p: string, i: string): string;
    }>("client/workspace-layout.ts", [], {
      react,
      modules: {
        "../shared/background-work-log": sharedBgLog,
        "./background-work-store": bgStoreMod,
      },
    });

    // Store believes tab_1/ag_1 points at bg_other, while the tab's own params carry bg_1 and bg_2.
    bgStoreMod.backgroundWorkStore.selectItem(
      "srv_a",
      "ag_1",
      { id: "bg_other", kind: "shell", description: "Other", startedAt: "2026-04-17T10:00:00.000Z" },
      "tab_1",
    );

    const tabs = [
      { id: "tab_1", paneId: "pane_1", panelId: "tree-sidebar/background-work", params: { agentId: "ag_1", itemId: " bg_1 " } },
      { id: "tab_2", paneId: "pane_2", panelId: "tree-sidebar/background-work", params: { agentId: "ag_1", itemId: "bg_2" } },
      { id: "tab_3", paneId: "pane_1", panelId: "tree-sidebar/background-work", params: { agentId: "ag_1", itemId: "   " } },
    ];

    let resolverCalls = 0;
    const resolver = (_h: string, _a: string, _t: string) => {
      resolverCalls++;
      return "bg_fallback";
    };

    assert.equal(
      wl.readFocusedRunningTabKey({ focusedTabId: "tab_1", tabs }, "srv_a", resolver),
      wl.backgroundWorkTabKey("srv_a", "ag_1", "bg_1"),
    );
    assert.equal(
      wl.readFocusedRunningTabKey({ focusedTabId: "tab_2", tabs }, "srv_a", resolver),
      wl.backgroundWorkTabKey("srv_a", "ag_1", "bg_2"),
    );
    assert.equal(resolverCalls, 0, "store resolver is bypassed when tab.params.itemId is non-empty");

    // Whitespace-only or missing itemId falls back to the store lookup (Paseo <= 0.19 behavior).
    assert.equal(
      wl.readFocusedRunningTabKey({ focusedTabId: "tab_3", tabs }, "srv_a", resolver),
      wl.backgroundWorkTabKey("srv_a", "ag_1", "bg_fallback"),
    );
    assert.equal(resolverCalls, 1);
  });

  test("formatBackgroundWorkTabTitle formats, normalizes whitespace, truncates cleanly, and resets to null", async () => {
    const { react } = createReact();
    const sharedRunning = await import("../shared/running-items.ts");
    const sharedBgLog = await import("../shared/background-work-log.ts");
    const look = loadClient<Record<string, unknown>>("client/look.ts", [], { react });
    const bgStoreMod = loadClient<Record<string, unknown>>("client/background-work-store.ts", [], { react });
    const panelMod = loadClient<{
      formatBackgroundWorkTabTitle(item: Record<string, unknown> | null, fallbackLabel?: string): string | null;
    }>("client/background-work-panel.tsx", [], {
      react,
      modules: {
        "@getpaseo/plugin/client": stubModule(),
        "@getpaseo/plugin/client/ui": stubModule(),
        "../shared/background-work-log": sharedBgLog,
        "../shared/running-items": sharedRunning,
        "./background-work-store": bgStoreMod,
        "./look": look,
        "./running-items": stubModule(),
      },
    });

    assert.equal(panelMod.formatBackgroundWorkTabTitle(null, "Shell"), null);
    assert.equal(
      panelMod.formatBackgroundWorkTabTitle({
        id: "bg_1",
        kind: "shell",
        description: "  Run   integration\n\tsuite  ",
        command: "npm test",
        startedAt: "2026-04-17T10:00:00.000Z",
      }),
      "Run integration suite",
    );
    assert.equal(
      panelMod.formatBackgroundWorkTabTitle({
        id: "bg_2",
        kind: "shell",
        description: "   ",
        command: "  npm   run\nbuild:prod  ",
        startedAt: "2026-04-17T10:00:00.000Z",
      }),
      "npm run build:prod",
    );
    assert.equal(
      panelMod.formatBackgroundWorkTabTitle(
        {
          id: "bg_3",
          kind: "heartbeat",
          description: null,
          command: "",
          startedAt: "2026-04-17T10:00:00.000Z",
        },
        "  Heartbeat  ",
      ),
      "Heartbeat",
    );
    assert.equal(
      panelMod.formatBackgroundWorkTabTitle({
        id: "bg_4",
        kind: "shell",
        description: null,
        startedAt: "2026-04-17T10:00:00.000Z",
      }),
      null,
    );

    const longTitle = panelMod.formatBackgroundWorkTabTitle({
      id: "bg_5",
      kind: "shell",
      description: "Run the entire end-to-end verification test suite across all workspaces",
      startedAt: "2026-04-17T10:00:00.000Z",
    });
    assert.ok(longTitle !== null);
    assert.ok(longTitle.endsWith("…"));
    assert.ok(Array.from(longTitle).length <= 40);
    assert.equal(longTitle.endsWith(" …"), false, "no trailing whitespace before ellipsis");
  });

  function panelEffects() {
    const base = createReact();
    let effectSlot = 0;
    const prevDeps: Array<readonly unknown[] | undefined> = [];
    const cleanups: Array<(() => void) | undefined> = [];
    const pendingEffects: Array<{ slot: number; fn: () => void | (() => void) }> = [];
    const reactWithEffects = {
      ...base.react,
      useEffect(fn: () => void | (() => void), deps?: readonly unknown[]) {
        const slot = effectSlot++;
        const prev = prevDeps[slot];
        const changed =
          !deps ||
          !prev ||
          deps.length !== prev.length ||
          deps.some((v, i) => !Object.is(v, prev[i]));
        if (changed) {
          prevDeps[slot] = deps;
          pendingEffects.push({ slot, fn });
        }
      },
    };
    const flushEffects = () => {
      while (pendingEffects.length > 0) {
        const next = pendingEffects.shift()!;
        cleanups[next.slot]?.();
        const cleanup = next.fn();
        cleanups[next.slot] = typeof cleanup === "function" ? cleanup : undefined;
      }
    };
    const cleanupAllEffects = () => {
      for (let i = 0; i < cleanups.length; i++) {
        cleanups[i]?.();
        cleanups[i] = undefined;
      }
      prevDeps.length = 0;
      pendingEffects.length = 0;
    };
    function mount<P>(component: (props: P) => unknown, props: P) {
      return base.mount((next: P) => {
        effectSlot = 0;
        return component(next);
      }, props);
    }
    return { reactWithEffects, mount, flushEffects, cleanupAllEffects };
  }

  test("elapsed ticks stay in the label and stop on hide or completion", async t => {
    const start = "2026-04-17T10:00:00.000Z";
    const initial = Date.parse(start);
    t.mock.timers.enable({ apis: ["Date", "setInterval"], now: initial });
    const { reactWithEffects, mount, flushEffects, cleanupAllEffects } = panelEffects();
    const { Elapsed } = loadClient("client/background-work-panel.tsx", ["Elapsed"], {
      react: reactWithEffects,
      globals: { Date, setInterval, clearInterval },
      modules: { "../shared/running-items": await import("../shared/running-items.ts") },
    });
    const live = { startedAt: start, ticking: true, finishedAt: null as number | null, color: "gray" };
    const clock = mount(Elapsed, live);
    flushEffects();
    t.mock.timers.tick(1000);
    assert.equal(textOf(clock.tree()), "· 1s");
    clock.update({ ...live, ticking: false });
    flushEffects();
    const hiddenRenders = clock.renders();
    t.mock.timers.tick(5000);
    assert.equal(clock.renders(), hiddenRenders);
    clock.update(live);
    flushEffects();
    assert.equal(textOf(clock.tree()), "· 6s");
    clock.update({ ...live, ticking: false, finishedAt: initial + 3000 });
    flushEffects();
    t.mock.timers.tick(5000);
    assert.equal(textOf(clock.tree()), "· 3s");
    cleanupAllEffects();
  });

  test("reading older log lines pauses following until the user jumps to the tail", () => {
    const { react, mount } = createReact();
    const { TaskOutput } = loadClient("client/background-work-panel.tsx", ["TaskOutput"], {
      react, modules: { "@getpaseo/plugin/client/ui": { ScrollView: "ScrollView" } },
    });
    const view = mount(TaskOutput, {
      source: "output-file", logBuffer: { text: "large output", truncatedHead: true },
      totalBytes: 4096, p: {}, tStr: (key: string) => key,
    });
    const scroll = () => findAll(view.tree(), el => el.type === "ScrollView")[0]!.props;
    const jump = () => findAll(view.tree(), el => el.props.label === "bgPanelFollowTail")[0];
    const calls: boolean[] = [];
    scroll().ref.current = { scrollToEnd: ({ animated }: { animated: boolean }) => calls.push(animated) };
    scroll().onScroll({ nativeEvent: { contentOffset: { y: 10 }, contentSize: { height: 800 }, layoutMeasurement: { height: 200 } } });
    scroll().onContentSizeChange();
    assert.deepEqual(calls, []);
    jump()!.props.onPress();
    assert.equal(jump(), undefined);
    scroll().onContentSizeChange();
    assert.deepEqual(calls, [true, false]);
  });

  test("task polling serializes reads, preserves the offset on pause, retries, and flushes the final tail once", async t => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const { reactWithEffects, mount, flushEffects, cleanupAllEffects } = panelEffects();
    const requests: { itemId: string; offset?: number }[] = [];
    let respond!: (result: unknown) => void;
    let fail!: (err: Error) => void;
    const inspect = (request: typeof requests[number]) => new Promise((resolve, reject) => {
      requests.push(request);
      respond = resolve;
      fail = reject;
    });
    const { useBackgroundOutput } = loadClient("client/background-work-panel.tsx", ["useBackgroundOutput"], {
      react: reactWithEffects,
      modules: {
        "@getpaseo/plugin/client": { useRpc: () => inspect },
        "../shared/background-work-log": await import("../shared/background-work-log.ts"),
      },
    });
    const live = { id: "build", watching: true, running: true };
    const output = mount(({ id, watching, running }) =>
      useBackgroundOutput("local", "agent", id, watching, running, "claude"), live);
    const update = (options: typeof live) => {
      output.update(options);
      flushEffects();
    };
    const sendLog = async (chunk: string, nextOffset: number) => {
      respond({ done: true, source: "output-file", provider: "claude",
        log: { chunk, nextOffset, totalBytes: nextOffset, reset: false, truncatedHead: false } });
      await new Promise(resolve => setImmediate(resolve));
    };
    flushEffects();
    t.mock.timers.tick(5000);
    assert.equal(requests.length, 1, "pending reads cannot overlap");
    await sendLog("head", 4);
    t.mock.timers.tick(1000);
    assert.equal(requests.at(-1)?.offset, 4);
    update({ ...live, watching: false });
    await sendLog("stale", 9);
    t.mock.timers.tick(5000);
    assert.equal(requests.length, 2);
    assert.equal(output.tree().logBuffer.text, "head");
    update(live);
    assert.equal(requests[2]?.offset, 4);
    fail(new Error("unavailable"));
    await new Promise(resolve => setImmediate(resolve));
    t.mock.timers.tick(1499);
    assert.equal(requests.length, 3);
    t.mock.timers.tick(1);
    assert.equal(requests[3]?.offset, 4);
    await sendLog("!", 5);
    update({ ...live, running: false });
    t.mock.timers.tick(249);
    assert.equal(requests.length, 4);
    t.mock.timers.tick(1);
    assert.equal(requests[4]?.offset, 5);
    await sendLog("tail", 9);
    t.mock.timers.tick(5000);
    assert.equal(requests.length, 5);
    assert.equal(output.tree().logBuffer.text, "head!tail");

    update({ ...live, id: "heartbeat:check" });
    assert.equal(output.tree().logBuffer.text, "");
    assert.equal(requests[5]?.offset, undefined);
    assert.equal(requests[5]?.itemId, "heartbeat:check");
    respond({ done: true, source: "heartbeat", heartbeat: { prompt: "check" } });
    await new Promise(resolve => setImmediate(resolve));
    t.mock.timers.tick(4999);
    assert.equal(requests.length, 6);
    t.mock.timers.tick(1);
    assert.equal(requests.length, 7);
    respond({ done: false });
    await new Promise(resolve => setImmediate(resolve));
    t.mock.timers.tick(5000);
    assert.equal(requests.length, 7, "an unsupported response ends polling");
    output.tree().refresh();
    flushEffects();
    assert.equal(requests.length, 8);
    cleanupAllEffects();
  });

  test("BackgroundWorkPanel keyed tab ignores externalSelection hijacks, resyncs on revision, and updates tab.setTitle", async () => {
    const { reactWithEffects, mount, flushEffects, cleanupAllEffects } = panelEffects();
    const stubTimers = {
      setInterval: () => assert.fail("the panel itself must not schedule elapsed ticks"),
      clearInterval: () => {},
      setTimeout: () => 0,
      clearTimeout: () => {},
    };

    const sharedRunning = await import("../shared/running-items.ts");
    const sharedBgLog = await import("../shared/background-work-log.ts");
    const look = loadClient<Record<string, unknown>>("client/look.ts", [], { react: reactWithEffects });
    const bgStoreMod = loadClient<{
      backgroundWorkStore: {
        rememberLiveItems(h: string, a: string, items: unknown[], now?: number): void;
        selectItem(h: string, a: string, item: unknown, tabId?: string): number;
      };
      parsePersistedBackgroundWorkTabState: unknown;
      useAgentBackgroundHistory: unknown;
      useSelectedAgentBackgroundWork: unknown;
    }>("client/background-work-store.ts", [], { react: reactWithEffects });

    let liveList = [
      {
        id: "bg_1",
        kind: "shell",
        description: "Build web bundle",
        command: "npm run build",
        startedAt: "2026-04-17T10:00:00.000Z",
        canStop: true,
      },
      {
        id: "bg_2",
        kind: "monitor",
        description: "Watch CI status",
        command: "gh run watch",
        startedAt: "2026-04-17T10:01:00.000Z",
        canStop: true,
      },
    ];
    bgStoreMod.backgroundWorkStore.rememberLiveItems("srv_a", "ag_1", liveList, Date.parse("2026-04-17T10:02:00.000Z"));
    bgStoreMod.backgroundWorkStore.selectItem("srv_a", "ag_1", liveList[1]!, "tab_2");

    let online = true;
    let watching = false;
    let polls = 0;
    const panelMod = loadClient<{
      BackgroundWorkPanel: (props: Record<string, unknown>) => unknown;
    }>("client/background-work-panel.tsx", [], {
      react: reactWithEffects,
      globals: stubTimers,
      modules: {
        "@getpaseo/plugin/client": stubModule({
          useTranslation: () => ({ t: (k: string) => k }),
          useHosts: () => [{ serverId: "srv_a", status: online ? "online" : "offline" }],
          useAgent: (_id: string, select: (agent: object) => unknown) => select({
            ref: { kind: "agent", key: '["srv_a","ag_1"]', hostId: "srv_a", id: "ag_1" },
            provider: "claude",
            backgroundWork: { count: liveList.length },
          }),
          useRpc: () => async () => { polls++; return { done: true, provider: "claude", source: "none", log: null, heartbeat: null }; },
        }),
        "@getpaseo/plugin/client/ui": stubModule({
          Icon: "Icon",
          ScrollView: "ScrollView",
          copyText: async () => {},
          useToast: () => ({ show: () => {}, error: () => {} }),
        }),
        "../shared/background-work-log": sharedBgLog,
        "../shared/running-items": sharedRunning,
        "./background-work-store": bgStoreMod,
        "./look": look,
        "./running-items": {
          useBackgroundWorkWithStatus: (_ref: unknown, _count: number, enabled: boolean) => {
            watching = enabled;
            return { items: enabled ? liveList : [], ready: true };
          },
          stopBackgroundWork: async () => {},
        },
      },
    });

    const titles: Array<string | null> = [];
    const setTitle = (next: string | null) => {
      titles.push(next);
    };
    const setState = () => {};
    const panelProps = {
      context: "agent",
      workspaceId: "ws_1",
      agentId: "ag_1",
      params: { agentId: "ag_1", itemId: "bg_1" },
      revision: 0,
      tab: { id: "tab_1", state: undefined as unknown, setState, setTitle, setModified: () => {} },
      host: { id: "srv_a", label: "Local" },
      layout: { compact: false, platform: "web" },
      theme: {
        colors: {
          surface0: "#111111",
          surface1: "#1a1a1a",
          surface2: "#262626",
          foreground: "#f0f0f0",
          foregroundMuted: "#888888",
          border: "#333333",
          accent: "#3b82f6",
          accentForeground: "#ffffff",
        },
      },
      navigation: { openAgent: () => {}, openWorkspace: () => {} },
    };

    try {
      const mounted = mount<Record<string, unknown>>(panelMod.BackgroundWorkPanel, panelProps);
      flushEffects();
      assert.deepEqual(titles, ["Build web bundle"]);

      assert.equal(watching, true, "hosts without a visibility signal keep working");
      const beforeHide = polls;
      mounted.update({ ...panelProps, visible: false });
      flushEffects();
      assert.equal(watching, false);
      online = false;
      mounted.update({ ...panelProps, visible: true });
      flushEffects();
      assert.equal(watching, false);
      assert.equal(polls, beforeHide, "no reads while hidden or disconnected");
      online = true;
      mounted.update({ ...panelProps, visible: true });
      flushEffects();
      assert.equal(watching, true);
      assert.ok(polls > beforeHide, "same task resumes on reconnect");

      // Clicking bg_2 in the sidebar updates externalSelection, but keyed tab_1 stays on bg_1.
      bgStoreMod.backgroundWorkStore.selectItem("srv_a", "ag_1", liveList[1]!, "tab_2");
      mounted.update({ ...panelProps, tab: { ...panelProps.tab, state: { itemId: "bg_1" } } });
      flushEffects();
      assert.deepEqual(titles, ["Build web bundle"], "tab.state identity change and externalSelection do not hijack or re-run setTitle");

      // Clicking the bg_2 pill inside tab_1 switches locally and updates tab title.
      const tabs = findAll(mounted.tree(), (el) => el.props?.accessibilityRole === "tab");
      assert.equal(tabs.length, 2);
      tabs[1]!.props.onPress();
      flushEffects();
      assert.deepEqual(titles, ["Build web bundle", "Watch CI status"]);

      // Re-opening bg_1 via workspaceLayout bumps revision -> resyncs tab_1 back to paramItemId ("bg_1").
      mounted.update({ ...panelProps, revision: 1 });
      flushEffects();
      assert.deepEqual(titles, ["Build web bundle", "Watch CI status", "Build web bundle"]);

      // Empty state resets tab title to null.
      cleanupAllEffects();
      liveList = [];
      const emptyStore = loadClient<{
        backgroundWorkStore: Record<string, unknown>;
      }>("client/background-work-store.ts", [], { react: reactWithEffects });
      const emptyPanelMod = loadClient<{
        BackgroundWorkPanel: (props: Record<string, unknown>) => unknown;
      }>("client/background-work-panel.tsx", [], {
        react: reactWithEffects,
        globals: stubTimers,
        modules: {
          "@getpaseo/plugin/client": stubModule({
            useTranslation: () => ({ t: (k: string) => k }),
            useHosts: () => [{ serverId: "srv_a", status: "online" }],
            useAgent: () => null,
            useRpc: () => async () => ({ done: true, provider: "claude", source: "none", log: null, heartbeat: null }),
          }),
          "@getpaseo/plugin/client/ui": stubModule({
            Icon: "Icon",
            ScrollView: "ScrollView",
            copyText: async () => {},
            useToast: () => ({ show: () => {}, error: () => {} }),
          }),
          "../shared/background-work-log": sharedBgLog,
          "../shared/running-items": sharedRunning,
          "./background-work-store": emptyStore,
          "./look": look,
          "./running-items": {
            useBackgroundWorkWithStatus: () => ({ items: [], ready: true }),
            stopBackgroundWork: async () => {},
          },
        },
      });
      const emptyTitles: Array<string | null> = [];
      mount(emptyPanelMod.BackgroundWorkPanel, {
        ...panelProps,
        agentId: "ag_empty",
        params: { agentId: "ag_empty" },
        tab: { id: "tab_empty", state: undefined as unknown, setState: () => {}, setTitle: (v: string | null) => emptyTitles.push(v), setModified: () => {} },
      });
      flushEffects();
      assert.deepEqual(emptyTitles, [null]);
    } finally {
      cleanupAllEffects();
    }
  });

  test("BackgroundWorkPanel renders multi-task pills, command block, finished retention, and stop/copy controls", async () => {
    const { react, mount } = createReact();
    const sharedRunning = await import("../shared/running-items.ts");
    const sharedBgLog = await import("../shared/background-work-log.ts");
    const look = loadClient<Record<string, unknown>>("client/look.ts", [], { react });
    const bgStoreMod = loadClient<{
      backgroundWorkStore: {
        rememberLiveItems(h: string, a: string, items: unknown[], now?: number): void;
        selectItem(h: string, a: string, item: unknown, tabId?: string): number;
      };
      parsePersistedBackgroundWorkTabState: unknown;
      useAgentBackgroundHistory: unknown;
      useSelectedAgentBackgroundWork: unknown;
    }>("client/background-work-store.ts", [], { react });

    const copied: string[] = [];
    const stopped: string[] = [];
    let liveList = [
      {
        id: "bg_1",
        kind: "shell",
        description: "Build web bundle",
        command: "npm run build -- --watch",
        startedAt: "2026-04-17T10:00:00.000Z",
        canStop: true,
      },
      {
        id: "bg_2",
        kind: "monitor",
        description: "Watch CI status",
        command: "until gh run view; do sleep 5; done",
        startedAt: "2026-04-17T10:01:00.000Z",
        canStop: true,
      },
    ];
    bgStoreMod.backgroundWorkStore.rememberLiveItems("srv_a", "ag_1", liveList, Date.parse("2026-04-17T10:02:00.000Z"));
    bgStoreMod.backgroundWorkStore.selectItem("srv_a", "ag_1", liveList[0]!, "tab_1");

    const panelMod = loadClient<{
      BackgroundWorkPanel: (props: Record<string, unknown>) => unknown;
    }>("client/background-work-panel.tsx", [], {
      react,
      modules: {
        "@getpaseo/plugin/client": stubModule({
          useTranslation: () => ({ t: (k: string) => k }),
          useHosts: () => [{ serverId: "srv_a", status: "online" }],
          useAgent: (_id: string, select: (agent: object) => unknown) => select({
            ref: { kind: "agent", key: '["srv_a","ag_1"]', hostId: "srv_a", id: "ag_1" },
            provider: "claude",
            backgroundWork: { count: liveList.length },
          }),
          useRpc: () => async () => ({ done: true, provider: "claude", source: "none", log: null, heartbeat: null }),
        }),
        "@getpaseo/plugin/client/ui": stubModule({
          Icon: "Icon",
          ScrollView: "ScrollView",
          copyText: async (txt: string) => {
            copied.push(txt);
          },
          useToast: () => ({ show: () => {}, error: () => {} }),
        }),
        "../shared/background-work-log": sharedBgLog,
        "../shared/running-items": sharedRunning,
        "./background-work-store": bgStoreMod,
        "./look": look,
        "./running-items": {
          useBackgroundWorkWithStatus: () => ({ items: liveList, ready: true }),
          stopBackgroundWork: async (_ref: unknown, item: { id: string }) => {
            stopped.push(item.id);
          },
        },
      },
    });

    const expand = (node: unknown): unknown => {
      if (node === null || node === undefined || typeof node !== "object") return node;
      if (Array.isArray(node)) return node.map(expand);
      const el = node as { type: unknown; props: Record<string, unknown> };
      if (typeof el.type === "function") return expand((el.type as (p: Record<string, unknown>) => unknown)(el.props));
      return { type: el.type, props: { ...el.props, children: expand(el.props?.children) } };
    };

    const panelProps = {
      context: "agent",
      workspaceId: "ws_1",
      agentId: "ag_1",
      params: { agentId: "ag_1" },
      revision: 0,
      tab: { id: "tab_1", state: undefined, setState: () => {}, setModified: () => {} },
      host: { id: "srv_a", label: "Local" },
      layout: { compact: false, platform: "web" },
      theme: {
        colors: {
          surface0: "#111111",
          surface1: "#1a1a1a",
          surface2: "#262626",
          foreground: "#f0f0f0",
          foregroundMuted: "#888888",
          border: "#333333",
          accent: "#3b82f6",
          accentForeground: "#ffffff",
        },
      },
      navigation: { openAgent: () => {}, openWorkspace: () => {} },
    };

    const mounted = mount(panelMod.BackgroundWorkPanel, panelProps);
    const tree1 = expand(mounted.tree());
    const rendered1 = textOf(tree1);
    assert.ok(rendered1.includes("Build web bundle"), "shows first task title");
    assert.ok(rendered1.includes("Watch CI status"), "shows second task pill in multi-task bar");
    assert.ok(rendered1.includes("npm run build -- --watch"), "shows full command");
    assert.ok(rendered1.includes("runningStatusRunning"), "shows live running status");

    const copyCmdBtn = findAll(tree1, (el) => el.props?.accessibilityLabel === "runningCopyCommand")[0]!;
    await copyCmdBtn.props.onPress();
    assert.deepEqual(plain(copied), ["npm run build -- --watch"]);

    const stopBtn = findAll(tree1, (el) => el.props?.accessibilityLabel === "runningStop")[0]!;
    await stopBtn.props.onPress();
    assert.deepEqual(plain(stopped), ["bg_1"]);

    // When bg_1 finishes, the panel retains its snapshot and switches status to runningStatusFinished.
    liveList = [liveList[1]!];
    bgStoreMod.backgroundWorkStore.rememberLiveItems("srv_a", "ag_1", liveList, Date.parse("2026-04-17T10:03:00.000Z"));
    const tree2 = expand(mounted.update({ ...panelProps, revision: 1 }));
    const rendered2 = textOf(tree2);
    assert.ok(rendered2.includes("Build web bundle"), "retains finished task details instead of blanking");
    assert.ok(rendered2.includes("runningStatusFinished"), "transitions status badge to Finished");

    // Dismissing the finished bg_1 pill removes it and switches focus to the remaining live bg_2 task.
    const dismissBtns = findAll(tree2, (el) => el.props?.accessibilityLabel === "runningDismiss");
    assert.equal(dismissBtns.length, 1, "only finished pill renders a dismiss button");
    dismissBtns[0]!.props.onPress();
    const tree3 = expand(mounted.tree());
    const rendered3 = textOf(tree3);
    assert.equal(rendered3.includes("Build web bundle"), false, "dismissed finished task is removed");
    assert.ok(rendered3.includes("Watch CI status"), "switches to remaining live task");
    assert.ok(rendered3.includes("runningStatusRunning"));
  });

  test("RowCard keeps its document.body clone synced when child elements mutate (e.g. live elapsed timer)", () => {
    const layoutEffects: (() => void | (() => void))[] = [];
    const base = createReact();
    let fakeNodeText = "14s";
    interface FakeClone {
      text: string;
      removed: boolean;
      attrs: Record<string, string>;
      style: Record<string, string>;
      offsetHeight: number;
      cloneNode(): FakeClone;
      setAttribute(k: string, v: string): void;
      replaceWith(next: FakeClone): void;
      remove(): void;
    }
    const bodyNodes: FakeClone[] = [];
    let observerCallback: (() => void) | null = null;
    let observerDisconnected = false;

    const sourceNode = {
      offsetHeight: 72,
      style: {} as Record<string, string>,
      setAttribute() {},
      remove() {},
      cloneNode(): FakeClone {
        const clone: FakeClone = {
          text: fakeNodeText,
          removed: false,
          attrs: {} as Record<string, string>,
          style: {} as Record<string, string>,
          offsetHeight: 72,
          cloneNode: () => clone,
          setAttribute(k: string, v: string) {
            clone.attrs[k] = v;
          },
          replaceWith(next: FakeClone) {
            const idx = bodyNodes.indexOf(clone);
            if (idx !== -1) bodyNodes[idx] = next;
            clone.removed = true;
          },
          remove() {
            const idx = bodyNodes.indexOf(clone);
            if (idx !== -1) bodyNodes.splice(idx, 1);
            clone.removed = true;
          },
        };
        return clone;
      },
    };

    class FakeMutationObserver {
      constructor(cb: () => void) {
        observerCallback = cb;
      }
      observe() {}
      disconnect() {
        observerDisconnected = true;
      }
    }

    const customReact = {
      ...base.react,
      useRef: () => ({ current: sourceNode }),
      useLayoutEffect: (fn: () => void | (() => void)) => {
        layoutEffects.push(fn);
      },
    };

    const hoverMod = loadClient<{
      RowCard: (props: Record<string, unknown>) => unknown;
    }>("client/tree/hover-card.tsx", [], {
      react: customReact,
      modules: { "@getpaseo/plugin/client/ui": stubModule({ Icon: "Icon" }) },
      globals: {
        document: {
          body: {
            appendChild(n: (typeof bodyNodes)[number]) {
              bodyNodes.push(n);
            },
          },
        },
        innerWidth: 1280,
        innerHeight: 800,
        MutationObserver: FakeMutationObserver,
      },
    });

    hoverMod.RowCard({
      anchor: { x: 12, y: 100, width: 240, height: 32 },
      p: { guide: "#333", background: "#111", foreground: "#eee", muted: "#888", success: "#0f0", danger: "#f00" },
      children: null,
    });
    assert.equal(layoutEffects.length, 1);
    const cleanup = layoutEffects[0]!();
    assert.equal(bodyNodes.length, 1);
    assert.equal(bodyNodes[0]!.text, "14s");

    // Simulate child text mutation (14s -> 15s) without re-rendering RowCard itself.
    fakeNodeText = "15s";
    assert.ok(observerCallback);
    (observerCallback as () => void)();
    assert.equal(bodyNodes.length, 1);
    assert.equal(bodyNodes[0]!.text, "15s");

    if (typeof cleanup === "function") cleanup();
    assert.equal(observerDisconnected, true);
    assert.equal(bodyNodes.length, 0);
  });
});
