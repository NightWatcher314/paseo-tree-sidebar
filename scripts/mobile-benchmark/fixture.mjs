// Standalone, loopback-only Paseo performance fixture. No real provider, production data or user configuration.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, readFile, readdir, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const checkout = fileURLToPath(new URL("../../", import.meta.url));
const entry = process.argv[2];
if (!entry) throw new Error('Pass the path to the installed Paseo CLI as the first argument');
const cli = await realpath(entry);
const server = resolve(dirname(createRequire(cli).resolve("@getpaseo/server")), "../../..");
const require = createRequire(join(server, "package.json"));
const pkg = JSON.parse(await readFile(join(server, "package.json"), "utf8"));
assert.equal(pkg.name, "@getpaseo/server");
const extra = Number(process.argv[3] ?? 0);
assert(Number.isInteger(extra) && extra >= 0 && extra <= 5000);
const base = await mkdtemp(join(tmpdir(), "paseo-tree-bench-"));
const home = join(base, ".paseo");
process.env.PASEO_HOME = home;
process.env.PASEO_RELAY_ENABLED = "0";
const local = (name) => import(pathToFileURL(join(server, "dist/server/server", name + ".js")).href);
const [{ openDaemonDatabase }, { timelineSchema, createStoredAgentTimeline }, { AgentStorage, parseStoredAgentRecord },
  { createTestPaseoDaemon }] = await Promise.all([
    local("database/index"), local("agent/timeline/index"), local("agent/agent-storage"), local("test-utils/paseo-daemon"),
  ]);
const log = require("pino")({ level: "warn" }, process.stderr);
const { createPersistedProjectRecord, createPersistedWorkspaceRecord } = await local("workspace-registry");
const { generateWorkspaceId } = await local("workspace-registry-model");
const { getOrCreateServerId } = await local("server-id");
const workDir = join(base, "work");
await mkdir(workDir);
await mkdir(join(home, "agents"), { recursive: true });
const manifest = {};
const serverId = getOrCreateServerId(home, { logger: log });
const cases = [["Start", 2, 1], ["Short", 2, 1], ["Long", 600, 1], ["Dense", 600, 100], ["Report", 600, 1]];
const report = Array.from({ length: 64 }, (_, index) =>
  "### Sample " + index + "\n\n**Result** for this step. Review the last ten measurements and compare the *median* values." +
  "\n\n- Read the workspace data\n- Render the conversation\n- Verify the next interaction").join("\n\n");
const now = Date.now();
function content(key, turns, blocks) {
  const entries = [];
  for (let turn = 0; turn < turns; turn++) {
    const turnId = `turn-${turn}`;
    entries.push({ turnId, item: { type: "user_message", text: `Question ${turn} · Check render timing`, clientMessageId: `q-${turn}` } });
    const replies = turn === turns - 1 ? blocks : 1;
    for (let block = 0; block < replies; block++) {
      const marker = turn === turns - 1 && block === replies - 1 ? "VISIBLE-" + key : "Message";
      const text = (key === "Report" && marker !== "Message" ? report + "\n\n" : "") + marker + " " + turn + "." + block + " · **Report**\n\nReview the latest sample and compare startup time with the previous run.\n\n- Current activity\n- Completion status";
      entries.push({ turnId, item: { type: "assistant_message", text, messageId: `a-${turn}-${block}` } });
    }
  }
  return entries;
}

async function seed() {
  const db = openDaemonDatabase({ path: join(home, "paseo.db"), modules: [timelineSchema], logger: log });
  const timeline = createStoredAgentTimeline(db);
  const agents = new AgentStorage(join(home, "agents"), log);
  try {
    const projects = new Map();
    const workspaces = new Map();
    for (let i = 0; i < cases.length + extra; i++) {
      const [key, turns, blocks] = cases[i] ?? [`Other-${i}`, 1, 1];
      const id = randomUUID();
      const iso = new Date(now - i * 60000).toISOString();
      const backgroundIndex = Math.floor((i - cases.length) / 2);
      const name = i < cases.length ? "Bench-" + key : "Z-Archive-" + (backgroundIndex % 10);
      const cwd = join(workDir, name);
      const title = "Bench-" + key;
      const times = { createdAt: iso, updatedAt: iso };
      if (!projects.has(cwd)) {
        await mkdir(cwd);
        projects.set(cwd, createPersistedProjectRecord({
          projectId: cwd, rootPath: cwd, displayName: name, projectKey: "host:" + serverId + ":" + cwd, kind: "non_git", ...times,
        }));
      }
      const group = i < cases.length ? key : backgroundIndex;
      if (!workspaces.has(group)) {
        workspaces.set(group, createPersistedWorkspaceRecord({
          workspaceId: generateWorkspaceId(), projectId: cwd, cwd, displayName: title, kind: "directory", ...times,
        }));
      }
      const { workspaceId } = workspaces.get(group);
      await agents.upsert(parseStoredAgentRecord({
        id, provider: "codex", cwd, title, workspaceId, ...times, lastActivityAt: iso,
        lastUserMessageAt: iso, lastStatus: "closed", resumeOnStartup: false,
      }));
      const entries = content(key, turns, blocks);
      await timeline.create({ agentId: id }, { entries });
      if (i < cases.length) {
        const tail = await timeline.fetch({ agentId: id }, { direction: "tail", wholeTurns: true, limit: 40 });
        assert(JSON.stringify(tail).includes("VISIBLE-" + key));
        manifest[key] = { id, title, workspaceId, turns, entries: entries.length, tail: tail.rows.length };
      }
    }
    await mkdir(join(home, "projects"));
    for (const [name, data] of Object.entries({ projects, workspaces })) {
      await writeFile(join(home, "projects", name + ".json"), JSON.stringify([...data.values()]));
    }
  } finally {
    await timeline.close();
    db.close();
  }
}
let app;
async function stop() {
  await app?.close();
  await rm(base, { recursive: true, force: true });
}
try {
  await seed();
  const plugin = process.argv[4] === "--native-only" ? null : resolve(process.argv[4] ?? checkout);
  const distDir = join(base, "web");
  await mkdir(distDir);
  const published = join(server, "dist/server/web-ui");
  for (const name of await readdir(published)) await symlink(join(published, name), join(distDir, name));
  for (const name of ["bench.html", "probe.js"]) await symlink(join(checkout, "scripts/mobile-benchmark", name), join(distDir, name));
  if (plugin) {
    const settings = join(home, "plugin-settings/tree-sidebar");
    await mkdir(settings, { recursive: true });
    const values = { densityPreset: "compact", rowLayout: "single", sortMode: "last_prompt", showHostHeaders: true, showGeneral: false,
      maxVisibleSessions: 5, olderSessions: "all" };
    await writeFile(join(settings, "sidebar.json"), JSON.stringify({ version: 1, values }));
  }
  app = await createTestPaseoDaemon({
    paseoHomeRoot: base, workDir, listen: "127.0.0.1", listenPort: 0, cleanup: false,
    relayEnabled: false, mcpEnabled: false, resumeOnStartup: false, daemonVersion: pkg.version,
    logger: log, pluginsEnabled: !!plugin,
    plugins: plugin ? { "tree-sidebar": { source: "directory", path: plugin, enabled: true } } : {},
    webUi: { enabled: true, distDir },
  });
  assert.equal(app.daemon.getServerId(), serverId);
  const listen = "127.0.0.1:" + app.port;
  // The test daemon does not publish its address. Let sidebar RPCs resolve
  // this fixture's loopback endpoint exactly as they do in the installed host.
  if (plugin) {
    const { acquirePidLock } = await local("pid-lock");
    await acquirePidLock(home, listen);
  }
  const url = "http://" + listen;
  const pluginVersion = plugin ? JSON.parse(await readFile(join(plugin, "package.json"), "utf8")).version : null;
  const result = { url, version: pkg.version, pluginVersion, serverId, extra, manifest, tree: !!plugin };
  await writeFile(join(distDir, "fixture.json"), JSON.stringify(result));
  console.log(JSON.stringify(result));
  console.log(url + "/bench.html");
  for (const signal of ["SIGINT", "SIGTERM"]) process.once(signal, async () => { await stop(); process.exit(0); });
} catch (error) {
  console.error(base, error);
  await stop();
  process.exit(1);
}
