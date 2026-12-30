import assert from "node:assert/strict";
import { test } from "node:test";
import { capProjectSections, displayedOrder, hiddenProjectRoots, projectSections, visibleProjectBlocks } from "../client/sidebar-visibility.ts";
import { createSidebarChannels, projectBandGroup } from "../client/sidebar/drag-channels.ts";
import * as closed from "../shared/closed-sessions.ts";
import { projectOrderKey } from "../shared/project-order.ts";
import * as logic from "../shared/sidebar-logic.ts";
import * as perf from "../shared/sidebar-perf.ts";
import * as selection from "../shared/sidebar-selection.ts";
import { DEFAULT_SIDEBAR_SETTINGS, sidebarSettingsSchema, SIDEBAR_STEPPER_PRESETS } from "../shared/sidebar-settings.ts";
import type { ProjectTree } from "../shared/tree.ts";
import { foldedHostStatus, projectActivity, type Activity } from "../shared/workspace-activity.ts";
import { createReact, loadClient } from "./helpers/client-sandbox.ts";
import { channelInput, dragEvent, mountDrag } from "./helpers/drag-sandbox.ts";

const project = (projectKey: string): ProjectTree => ({
  projectKey, roots: [{ kind: "workspace", key: "ws-" + projectKey, agentKey: "chat-" + projectKey, children: [] }],
});
const keys = (blocks: readonly ProjectTree[]) => blocks.map(b => b.projectKey);
const hostOf = (key: string) => key[0]!;
const none = () => false;
const defaults = { threshold: 2, limits: new Map<string, number>(), isLevelPinned: none, isActive: none, activity: new Map<string, Activity>() };

test("project settings accept only whole limits from 0 to 20 and default to five with automatic hiding", () => {
  assert.equal(DEFAULT_SIDEBAR_SETTINGS.maxVisibleProjects, 5);
  assert.equal(DEFAULT_SIDEBAR_SETTINGS.hideBackgroundOnlyProjects, true);
  assert.deepEqual(SIDEBAR_STEPPER_PRESETS.maxVisibleProjects, [0, 3, 5, 8, 10]);
  for (const [value, expected] of [[-1, 5], [0, 0], [8, 8], [20, 20], [21, 5], [1.5, 5]]) {
    const parsed = sidebarSettingsSchema.parse({ maxVisibleProjects: value, hideBackgroundOnlyProjects: false });
    assert.equal(parsed.maxVisibleProjects, expected);
    assert.equal(parsed.hideBackgroundOnlyProjects, false);
  }
});

test("flat project caps preserve pins, the active path and every activity mark in place", () => {
  const buckets = ["running", "waiting", "failed", "attention", "needs_input"] as const;
  const blocks = ["pinned", "a", "b", "quiet", "active", ...buckets, "later"].map(project);
  const statuses = new Map<string, Activity>(buckets.map(bucket => ["ws-" + bucket, [{ bucket, count: 1 }]]));
  const activity = projectActivity(blocks, statuses);
  const path = logic.computeActivePath(blocks, "ws-active", "chat-active");
  const options = {
    ...defaults, activity, isLevelPinned: (key: string) => key === "pinned",
    isActive: (key: string) => path.ancestorProjects.has(key),
  };
  const { sections } = projectSections(blocks, null, new Set());
  const page = capProjectSections(sections, options);
  assert.deepEqual(keys(page.displayBlocks), ["pinned", "a", "b", "active", ...buckets]);
  assert.equal(page.sections[0]!.cap.hiddenCount, 2);
  assert.deepEqual(page.sections[0]!.cap.hiddenStatus, { waitingCount: 0, failedCount: 0, unreadCount: 0 });
  assert.equal(page.sections[0]!.cap.canCollapse, false);
  assert.deepEqual(capProjectSections(sections, { ...options, threshold: 0 }).displayBlocks, blocks);
  const remainder = blocks.slice(0, -1);
  const single = capProjectSections(projectSections(remainder, null, new Set()).sections, options);
  assert.equal(single.sections[0]!.cap.visible, remainder, "avoid one more even after exemptions");
});

test("each host pages independently, skips already revealed projects and restores the base cap", () => {
  const blocks = ["a-pin", "a1", "a2", "a3", "a-busy", "a4", "a5", "a6", "a7", "b1", "b2", "b3", "b4"].map(project);
  const { sections } = projectSections(blocks, hostOf, new Set());
  const activity = new Map<string, Activity>([["a-busy", [{ bucket: "running", count: 1 }]]]);
  const options = { ...defaults, activity, isLevelPinned: (key: string) => key === "a-pin" };
  const { react, mount } = createReact();
  const { useSessionVisibility, useBatchLimits } = loadClient("client/sidebar/use-session-visibility.ts", [], {
    react, modules: {
      "../../shared/closed-sessions": closed, "../../shared/sidebar-logic": logic,
      "../../shared/sidebar-perf": perf, "../../shared/sidebar-selection": selection,
      "../keyed-store": { useKeyedStore: (map: unknown) => map },
    },
  });
  const settings = { ...DEFAULT_SIDEBAR_SETTINGS, maxVisibleProjects: 2 };
  const harness = mount(() => {
    const state = useBatchLimits(settings, null);
    const page = capProjectSections(sections, { ...options, limits: state.batchLimits });
    const visibility = useSessionVisibility({
      ...state, displayBlocks: page.displayBlocks, fullBlocks: blocks, settings,
      grouping: { agentStatus: new Map(), descendantSummary: new Map(), workspaceStatus: new Map(),
        isOlderRoot: none, isChatProject: none, isLevelPinned: none, isTopPinned: none },
      isProjectOpen: () => true, collapse: { isNodeOpen: none, isGroupOpen: none },
      activePath: logic.computeActivePath(blocks, null, null), archiveBranches: new Map(), backgroundWorkMap: new Map(),
    });
    const { group, projects, cap } = page.sections[0]!;
    return {
      ...page, cap, rows: visibility.visibleRowKeys,
      more: () => visibility.expandGroupBatch(group, projects, new Set(keys(cap.visible)), options),
      less: () => visibility.collapseGroupBatch(group),
    };
  }, null);
  const first = harness.tree();
  assert.deepEqual(keys(first.displayBlocks), ["a-pin", "a1", "a2", "a-busy", "b1", "b2"]);
  assert.deepEqual([...first.rows], keys(first.displayBlocks).map(k => "ws-" + k));
  first.more();
  assert.deepEqual(keys(harness.tree().displayBlocks), ["a-pin", "a1", "a2", "a3", "a-busy", "a4", "b1", "b2"]);
  assert.equal(harness.tree().cap.hiddenCount, 3);
  assert.equal(harness.tree().cap.canCollapse, true);
  harness.tree().more();
  assert.equal(harness.tree().cap.visible.at(-1).projectKey, "a7", "include the final single project");
  assert.equal(harness.tree().cap.hiddenCount, 0);
  assert.equal(harness.tree().cap.canCollapse, true);
  assert.equal(harness.tree().sections[1].cap.hiddenCount, 2);
  harness.tree().less();
  assert.deepEqual(harness.tree().displayBlocks, first.displayBlocks);
  const folded = capProjectSections(projectSections(blocks, hostOf, new Set(["a"])).sections, options);
  assert.deepEqual(keys(folded.displayBlocks), ["b1", "b2"]);
  assert.deepEqual(foldedHostStatus(folded.sections[0]!.projects, activity), activity.get("a-busy"));
});

test("search uses the filter batch size, resets on query changes and keeps settings independent", () => {
  const { react, mount } = createReact();
  const { useBatchLimits } = loadClient("client/sidebar/use-session-visibility.ts", [], {
    react: { ...react, useLayoutEffect: (effect: () => void) => effect() },
    modules: { "../../shared/sidebar-logic": logic },
  });
  const settings = DEFAULT_SIDEBAR_SETTINGS;
  const pages = new Map([["projects:", 50], ["proj:a", 10]]);
  const harness = mount<{ max: number; filter: logic.SidebarFilter | null }>(({ max, filter }) =>
    useBatchLimits({ ...settings, maxVisibleProjects: max }, filter), { max: 5, filter: null });
  harness.tree().setBatchLimits(pages);
  harness.update({ max: 3, filter: null });
  assert.equal(harness.tree().batchLimits.size, 1);
  assert.equal(harness.tree().batchLimits.get("proj:a"), 10);
  harness.tree().setBatchLimits(pages);
  const filter = { ...logic.EMPTY_SIDEBAR_FILTER, query: "match" };
  harness.update({ max: 3, filter });
  const filtered = harness.tree();
  assert.equal(filtered.batchLimits.size, 0);
  const matches = Array.from({ length: 30 }, (_, i) => project("match" + i));
  const page = capProjectSections(projectSections(matches, null, new Set()).sections,
    { ...defaults, threshold: filtered.projectThreshold, limits: filtered.batchLimits });
  assert.equal(page.sections[0]!.cap.hiddenCount, 5);
  filtered.setBatchLimits(pages);
  harness.update({ max: 3, filter: { ...filter, query: "new" } });
  assert.equal(harness.tree().batchLimits.size, 0);
  harness.tree().setBatchLimits(pages);
  harness.update({ max: 3, filter: null });
  assert.equal(harness.tree().projectThreshold, 3);
  assert.equal(harness.tree().batchLimits.size, 0);
});

test("drag and menu moves preserve auto-hidden, manual, capped, pinned and other host slots", () => {
  for (const host of [null, "a"]) {
    const all = ["a1", "a-bg", "a2", "a-pin", "a-manual", "a3", "a4", "a-active"].map(project);
    const refs = new Map(all.map(({ projectKey: id }) => [id, { hostId: "a", id }]));
    const rootOf = (key: string) => projectOrderKey(hostOf(key), "/" + key);
    const saved = ["a1", "a-bg", "b-other", "a2", "a-pin", "a-manual"].map(rootOf);
    const baseOrder = displayedOrder(keys(all).map(rootOf), saved);
    const shown = visibleProjectBlocks(all, refs, new Set([JSON.stringify(["a", "a-manual"])]), undefined, new Set(["a-bg"]));
    const isLevelPinned = (key: string) => key === "a-pin";
    const ordered = logic.hoistPinnedProjects(shown, ["a-pin"], b => b.projectKey);
    const { displayBlocks } = capProjectSections(projectSections(ordered, host ? hostOf : null, new Set()).sections,
      { ...defaults, isLevelPinned, isActive: key => key === "a-active" });
    const { input, writes } = channelInput({
      blocks: displayBlocks, hostOf: () => host, rootOf, baseOrder,
      hiddenRoots: hiddenProjectRoots(baseOrder, displayBlocks, rootOf), pinnedProjectRoots: new Set([rootOf("a-pin")]),
    });
    const channel = createSidebarChannels(input);
    const group = projectBandGroup(host, false);
    assert.deepEqual(channel.placeOf(group, "a2"), { index: 1, last: 2 });
    assert.equal(channel.placeOf(group, "a3"), null);
    channel.moveItem(group, "a2", 1);
    channel.moveItem(group, "a-active", -1);
    const drag = mountDrag(channel.resolveChannel);
    drag.layout(group, ["a1", "a2", "a-active"]);
    assert.equal(drag.drop(group, "a2", 40), true);
    const result = ["a1", "a-bg", "b-other", "a-active", "a-pin", "a-manual", "a3", "a4", "a2"].map(rootOf);
    assert.deepEqual(writes, Array(3).fill(["saveProjectOrder", result]));
  }
});

test("expanding five of eleven projects shows the last one too and keeps Show less", () => {
  const blocks = Array.from({ length: 11 }, (_, i) => project(String(i)));
  const { sections } = projectSections(blocks, null, new Set());
  const options = { ...defaults, threshold: 5 };
  const first = capProjectSections(sections, options).sections[0]!;
  assert.equal(first.cap.hiddenCount, 6);
  const limit = logic.nextSessionBatchLimit(blocks, new Set(keys(first.cap.visible)), 5, 5);
  const page = capProjectSections(sections, { ...options, limits: new Map([[first.group, limit]]) });
  assert.deepEqual(page.displayBlocks, blocks);
  assert.equal(page.sections[0]!.cap.hiddenCount, 0);
  assert.equal(page.sections[0]!.cap.canCollapse, true);
});

test("a project that starts running during a drag keeps its unmeasured slot", () => {
  const baseOrder = [..."ABCDEF"];
  const { sections } = projectSections(baseOrder.map(project), null, new Set());
  const activity = new Map<string, Activity>();
  const page = () => capProjectSections(sections, { ...defaults, activity, isActive: key => key === "E" }).displayBlocks;
  const { input, writes } = channelInput({ baseOrder });
  const channels = (blocks: readonly ProjectTree[]) => createSidebarChannels({
    ...input, blocks, hiddenRoots: hiddenProjectRoots(baseOrder, blocks, input.rootOf),
  });
  const before = page();
  assert.deepEqual(keys(before), [..."ABE"]);
  const group = projectBandGroup(null, false);
  const drag = mountDrag(channels(before).resolveChannel);
  drag.layout(group, keys(before));
  assert.equal(drag.press(group, "A"), true);
  drag.responder.onPanResponderGrant(dragEvent(60));
  activity.set("C", [{ bucket: "running", count: 1 }]);
  const after = page();
  assert.deepEqual(keys(after), [..."ABCE"]);
  drag.mount.update({ compact: false, resolveChannel: channels(after).resolveChannel });
  drag.layout(group, keys(after));
  drag.responder.onPanResponderRelease();
  assert.deepEqual(writes, [["saveProjectOrder", [..."BACDEF"]]]);
});

test("a drop is cancelled if a measured project leaves the normal band", () => {
  const group = projectBandGroup(null, false);
  for (const change of [
    { hiddenRoots: new Set(["E"]) },
    { pinnedProjectRoots: new Set(["E"]) },
    { baseOrder: [..."ABCDF"] },
  ]) {
    const { input, writes } = channelInput({ baseOrder: [..."ABCDEF"], ...change });
    const channel = createSidebarChannels(input).resolveChannel(group);
    assert.ok(channel?.canReorder);
    channel.onDrop({ key: "A", neighbor: "B", after: true, visibleKeys: [..."ABE"], fromIndex: 0, toIndex: 1 });
    assert.deepEqual(writes, []);
  }
});
