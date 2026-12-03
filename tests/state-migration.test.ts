import "./helpers/isolated-home.ts";
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { getProjectOrder, projectOrderKey, rootsGroup, setNodeOrder, setProjectOrder } from "../shared/project-order.ts";

const oldData = '{"order":["old"],"nodes":{"group":["child"]}}';
const newData = '{"order":["new"],"nodes":{}}';

for (const scenario of ["migrate", "existing", "empty"] as const) {
  test(`project order migration: ${scenario}`, async () => {
    const home = await mkdtemp(join(tmpdir(), "tree-sidebar-order-"));
    const previous = process.env.PASEO_HOME;
    process.env.PASEO_HOME = home;
    try {
      const legacy = join(home, "nested-agents", "project-order.json");
      const current = join(home, "tree-sidebar", "project-order.json");
      if (scenario !== "empty") {
        await mkdir(join(home, "nested-agents"));
        await writeFile(legacy, oldData);
      }
      if (scenario === "existing") {
        await mkdir(join(home, "tree-sidebar"));
        await writeFile(current, newData);
      }
      const { registerProjectOrder } = await import(`../server/project-order.ts?scenario=${scenario}`);
      const handlers = new Map();
      registerProjectOrder({ handle: (rpc: unknown, handler: unknown) => handlers.set(rpc, handler) } as never);
      const result = await handlers.get(getProjectOrder)({});
      assert.deepEqual(result, scenario === "migrate" ? { ...JSON.parse(oldData), hiddenProjects: [] } : scenario === "existing" ? { ...JSON.parse(newData), hiddenProjects: [] } : { order: [], nodes: {}, hiddenProjects: [] });
      if (scenario === "empty") {
        await assert.rejects(readFile(current), { code: "ENOENT" });
        await handlers.get(setProjectOrder)({ order: ["first"] });
        assert.deepEqual(JSON.parse(await readFile(current, "utf8")), { order: ["first"], nodes: {}, hiddenProjects: [] });
      } else {
        assert.equal(await readFile(current, "utf8"), scenario === "migrate" ? oldData : newData);
        assert.equal(await readFile(legacy, "utf8"), oldData);
      }
    } finally {
      if (previous === undefined) delete process.env.PASEO_HOME;
      else process.env.PASEO_HOME = previous;
      await rm(home, { recursive: true, force: true });
    }
  });
}

test("project order: a file with hiddenProjects keeps it through reads and order edits; files without it load as []", async () => {
  const home = await mkdtemp(join(tmpdir(), "tree-sidebar-order-hidden-"));
  const previous = process.env.PASEO_HOME;
  process.env.PASEO_HOME = home;
  try {
    const current = join(home, "tree-sidebar", "project-order.json");
    await mkdir(join(home, "tree-sidebar"));
    const hidden = [{ hostId: "srv_a", projectId: "p1" }];
    await writeFile(current, JSON.stringify({ order: ["o"], nodes: {}, hiddenProjects: hidden }));
    const { registerProjectOrder } = await import(`../server/project-order.ts?scenario=${"hidden"}`);
    const handlers = new Map();
    registerProjectOrder({ handle: (rpc: unknown, handler: unknown) => handlers.set(rpc, handler) } as never);
    assert.deepEqual(await handlers.get(getProjectOrder)({}), { order: ["o"], nodes: {}, hiddenProjects: hidden });
    await handlers.get(setProjectOrder)({ order: ["n"] });
    assert.deepEqual(JSON.parse(await readFile(current, "utf8")), { order: ["n"], nodes: {}, hiddenProjects: hidden });
    // An older client's schema default: output parsing fills in [] when the field is absent.
    assert.deepEqual(getProjectOrder.output.parse({ order: [], nodes: {} }).hiddenProjects, []);
  } finally {
    if (previous === undefined) delete process.env.PASEO_HOME;
    else process.env.PASEO_HOME = previous;
    await rm(home, { recursive: true, force: true });
  }
});

test("state saved under the Atrium name is adopted by Tree Sidebar, ahead of the older nested-agents copy", async () => {
  const home = await mkdtemp(join(tmpdir(), "tree-sidebar-adopt-"));
  const previous = process.env.PASEO_HOME;
  process.env.PASEO_HOME = home;
  try {
    const atriumOrder = '{"order":["from-atrium"],"nodes":{}}';
    await mkdir(join(home, "atrium"));
    await writeFile(join(home, "atrium", "project-order.json"), atriumOrder);
    await mkdir(join(home, "nested-agents"));
    await writeFile(join(home, "nested-agents", "project-order.json"), oldData);
    const atriumState = { collapsedProjects: ["p"], expandedNodes: ["idle:p"], collapsedNodes: [] };
    await writeFile(join(home, "atrium", "sidebar-state.json"), JSON.stringify(atriumState));

    const { registerProjectOrder } = await import(`../server/project-order.ts?scenario=${"from-atrium"}`);
    const handlers = new Map();
    registerProjectOrder({ handle: (rpc: unknown, handler: unknown) => handlers.set(rpc, handler) } as never);
    assert.deepEqual((await handlers.get(getProjectOrder)({})).order, ["from-atrium"]);
    assert.equal(await readFile(join(home, "tree-sidebar", "project-order.json"), "utf8"), atriumOrder);

    const { createSidebarStateStore } = await import(`../server/sidebar-state.ts?scenario=${"from-atrium"}`);
    const store = createSidebarStateStore();
    assert.deepEqual(await store.read(), { ...atriumState, levelPins: [], topPins: [], agentPinsMigrated: false }, "older files gain empty pin lists");
    // The old files stay where they were.
    assert.equal(await readFile(join(home, "atrium", "project-order.json"), "utf8"), atriumOrder);
  } finally {
    if (previous === undefined) delete process.env.PASEO_HOME;
    else process.env.PASEO_HOME = previous;
    await rm(home, { recursive: true, force: true });
  }
});

test("workspace order round-trips through the existing daemon store beside older session orders", async () => {
  const home = await mkdtemp(join(tmpdir(), "tree-sidebar-workspace-order-"));
  const previous = process.env.PASEO_HOME;
  process.env.PASEO_HOME = home;
  try {
    const current = join(home, "tree-sidebar", "project-order.json");
    const project = projectOrderKey("local", "/repo");
    const sessionGroup = rootsGroup(project);
    const workspaceGroup = rootsGroup(project, true);
    const legacy = { order: [project], nodes: { [sessionGroup]: ["a", "b"], a: ["child"] } };
    await mkdir(join(home, "tree-sidebar"));
    await writeFile(current, JSON.stringify(legacy));

    const { registerProjectOrder } = await import(`../server/project-order.ts?scenario=${"workspaces"}`);
    const handlers = new Map();
    registerProjectOrder({ handle: (rpc: unknown, handler: unknown) => handlers.set(rpc, handler) } as never);
    await handlers.get(setNodeOrder)(setNodeOrder.input.parse({ group: workspaceGroup, order: ["b", "a"] }));

    const expected = { ...legacy, nodes: { ...legacy.nodes, [workspaceGroup]: ["b", "a"] }, hiddenProjects: [] };
    assert.deepEqual(getProjectOrder.output.parse(await handlers.get(getProjectOrder)({})), expected);
    assert.deepEqual(JSON.parse(await readFile(current, "utf8")), expected);
  } finally {
    if (previous === undefined) delete process.env.PASEO_HOME;
    else process.env.PASEO_HOME = previous;
    await rm(home, { recursive: true, force: true });
  }
});
