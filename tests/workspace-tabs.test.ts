import assert from "node:assert/strict";
import { test } from "node:test";
import { findSvgIconProblem } from "@getpaseo/plugin";
import type { PluginSidebarViewProps, WorkspaceRef } from "@getpaseo/plugin/client";
import { createKeyedStore } from "../client/keyed-store.ts";
import { createRowNavigationController, workspaceTabRowKey } from "../client/row-navigation.ts";
import { createWorkspaceTabIndex, projectWorkspaceTabs } from "../client/sidebar/workspace-tabs.ts";
import type { WorkspaceLayoutHandle, WorkspaceLayoutState, WorkspaceLayoutTab } from "../client/workspace-layout.ts";
import { createReact, findAll, loadClient, typeName } from "./helpers/client-sandbox.ts";

const workspace = (id: string, hostId = "local"): WorkspaceRef =>
  ({ kind: "workspace", key: JSON.stringify([hostId, id]), id, hostId });
const tab = (panelId: string, id = panelId, path?: string): WorkspaceLayoutTab =>
  ({ panelId, id, paneId: "main", params: { path } });
const file = tab("paseo/file", "preview", "docs/test.html");
const live = tab("live-browser/live-browser", "live");
const layout = (...tabs: WorkspaceLayoutTab[]): WorkspaceLayoutState =>
  ({ focusedTabId: tabs.at(-1)?.id ?? null, panes: [{ id: "main", kind: "main", activeTabId: tabs.at(-1)?.id ?? null }], tabs });

function fakeHost(initial: WorkspaceLayoutState) {
  const listeners = new Set<() => void>();
  const events: string[] = [];
  let state = initial;
  const handle: WorkspaceLayoutHandle = {
    get: () => state,
    subscribe: listener => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    open: () => { throw new Error("must reuse the existing tab"); },
    focus: id => events.push("focus:" + id),
    close: id => events.push("close:" + id),
    explorer: { show: () => events.push("show"), hide: () => events.push("hide") },
  };
  return {
    handle, events, listeners,
    set(next: WorkspaceLayoutState) {
      state = next;
      for (const listener of listeners) listener();
    },
  };
}

test("only open documents, browsers and reviews have rows, including sheets and hidden Explorer files", () => {
  const excluded = ["agent", "subagent", "draft", "terminal", "setup", "new_tab", "files", "changes"]
    .map(kind => tab("paseo/" + kind));
  excluded.push(tab("tree-sidebar/background-work"), tab("paseo/file"), tab("unknown/plugin"));
  assert.equal(projectWorkspaceTabs(layout(...excluded)), undefined);
  const tabs = projectWorkspaceTabs(layout(
    ...excluded, live, { ...tab("paseo/browser"), title: "Example" }, file,
    { ...tab("paseo/file", "markdown", "docs/Guide.md"), paneId: null },
    tab("paseo/diff"), tab("paseo/commit-diff"), tab("paseo/pull-request"),
    { ...tab("paseo/file", "pdf", "docs/Report.pdf"), paneId: "hidden", modified: true },
  ));
  assert.deepEqual(tabs?.items.map(item => item.title), [
    "Live Browser", "Example", "test.html", "Guide.md", "diff", "commit-diff", "pull-request", "Report.pdf",
  ]);
  assert.equal(tabs?.focusedTabId, "pdf");
  assert.equal(tabs?.items.at(-1)?.modified, true);
  assert.equal(projectWorkspaceTabs(layout(live, tab("paseo/agent")))?.focusedTabId, null);
});

test("a scan seeds local tabs in batches without subscriptions and notifies only changed keys", t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const local = Array.from({ length: 500 }, (_, i) => workspace(String(i)));
  const remote = workspace("499", "remote");
  const refs = new Map([...local, remote].map(ref => [ref.key, ref]));
  const host = fakeHost(layout(live, file));
  let reads = 0;
  const index = createWorkspaceTabIndex(() => { reads++; return host.handle; }, "local");
  const stop = index.scan(refs);
  assert.equal(reads, 0);
  t.mock.timers.tick(100);
  assert.equal(reads, local.length);
  assert.equal(host.listeners.size, 0);
  assert.equal(index.membership.get("open")?.size, 500);
  assert.equal(index.workspaceTabs.get(remote.key), undefined);
  assert.equal(index.readWorkspaceTabs(remote), undefined);
  index.closeWorkspaceTab(remote, "live");
  assert.equal(reads, local.length);
  const first = local[0]!.key;
  const original = index.workspaceTabs.get(first);
  const keys = index.membership.get("open");
  let changes = 0;
  index.workspaceTabs.subscribe(first, () => changes++);
  index.workspaceTabs.subscribe(local[1]!.key, () => assert.fail("unrelated row notified"));
  index.onLayoutChange(first, layout({ ...live }, { ...file }));
  assert.equal(index.workspaceTabs.get(first), original);
  index.onLayoutChange(first, layout(live, { ...file, modified: true }));
  assert.equal(index.membership.get("open"), keys);
  assert.equal(changes, 1);
  index.onLayoutChange(first, layout());
  assert.equal(index.membership.get("open")?.has(first), false);
  assert.equal(changes, 2);
  host.set(layout(tab("paseo/diff")));
  assert.equal(index.readWorkspaceTabs(local[1]!)?.items[0]?.panelId, "paseo/diff");
  assert.equal(index.workspaceTabs.get(local[1]!.key)?.items[0]?.id, "live");
  stop?.();
  const cancel = index.scan(refs);
  cancel?.();
  t.mock.timers.tick(100);
  assert.equal(reads, local.length + 1);
});

test("hydration and asynchronous host close have bounded lifetimes, and a retargeted chat cannot be closed", t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const host = fakeHost({ ...layout(), panes: [] });
  const local = workspace("first");
  const other = workspace("second");
  const refs = new Map([local, other].map(ref => [ref.key, ref]));
  const index = createWorkspaceTabIndex(() => host.handle, "local");
  const stop = index.scan(refs);
  t.mock.timers.tick(1);
  assert.equal(host.listeners.size, 1);
  host.set(layout({ ...file, modified: true }));
  t.mock.timers.tick(1);
  assert.equal(host.listeners.size, 0);
  assert.equal(index.membership.get("open")?.size, 2);
  index.closeWorkspaceTab(local, file.id);
  assert.deepEqual(host.events, ["close:preview"]);
  assert.equal(index.workspaceTabs.get(local.key)?.items[0]?.modified, true);
  assert.equal(host.listeners.size, 1);
  host.set(layout(tab("paseo/agent", file.id)));
  assert.equal(index.workspaceTabs.get(local.key), undefined);
  assert.equal(host.listeners.size, 0);
  index.closeWorkspaceTab(other, file.id);
  assert.deepEqual(host.events, ["close:preview"]);
  host.set(layout(file));
  index.closeWorkspaceTab(local, file.id);
  index.closeWorkspaceTab(other, file.id);
  assert.equal(host.listeners.size, 1);
  t.mock.timers.tick(60_000);
  assert.equal(host.listeners.size, 0);
  stop?.();
  index.dispose();
  assert.equal(createWorkspaceTabIndex(undefined, "local").readWorkspaceTabs(local), undefined);
  assert.equal(createWorkspaceTabIndex(() => ({ ...host.handle, focus: undefined }), "local").readWorkspaceTabs(local), undefined);
});

test("compact taps dismiss first, cancel older taps and focus the exact tab across workspaces", t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const host = fakeHost({ ...layout(live, file), explorer: { visible: true } });
  const from = workspace("from");
  const to = workspace("to");
  const view = {
    layout: { compact: true }, active: { workspace: from },
    navigation: { openWorkspace: (ref: WorkspaceRef) => host.events.push("workspace:" + ref.id) },
    dismiss: () => host.events.push("dismiss"),
  } as unknown as PluginSidebarViewProps;
  const activeRowStore = createKeyedStore<boolean>();
  const frames = new Map<number, () => void>();
  let seq = 0;
  const nav = createRowNavigationController({
    getView: () => view, activeRowStore, getHostActiveMap: () => new Map([[from.key, true]]),
    frameScheduler: { schedule(fn) { frames.set(++seq, fn); return seq; }, cancel: id => frames.delete(id) },
  });
  const frame = () => { const tasks = [...frames.values()]; frames.clear(); tasks.forEach(fn => fn()); };
  nav.openWorkspaceTab(to, live.id, () => host.handle);
  frame();
  nav.openWorkspaceTab(to, file.id, () => host.handle);
  assert.equal(activeRowStore.get(workspaceTabRowKey(to.key, file.id)), true);
  frame(); frame();
  assert.deepEqual(host.events, ["dismiss", "dismiss"]);
  t.mock.timers.tick(1);
  assert.deepEqual(host.events, ["dismiss", "dismiss", "workspace:to", "hide", "focus:preview"]);
  host.events.length = 0;
  host.set(layout({ ...file, paneId: "explorer" }));
  nav.openWorkspaceTab(to, file.id, () => host.handle);
  frame(); frame(); t.mock.timers.tick(1);
  assert.deepEqual(host.events, ["dismiss", "workspace:to", "focus:preview"]);
  view.active.workspace = to;
  nav.reconcileHostActive(new Map([[to.key, true]]));
  assert.equal(host.events.at(-1), "show");
  host.events.length = 0;
  nav.openWorkspaceTab(to, file.id, () => host.handle);
  host.set(layout(tab("paseo/agent", file.id)));
  frame(); frame(); t.mock.timers.tick(1);
  assert.deepEqual(host.events, ["dismiss"]);
  nav.dispose();
});

test("panel icons distinguish files by path, keep aliases consistent and adapt to the sidebar theme", () => {
  const { tabIcon } = loadClient("client/tree/workspace-tab-rows.tsx", ["tabIcon"], {
    modules: { "../look": loadClient("client/look.ts") },
  });
  const icon = (path: string, background = "#fafafa") =>
    tabIcon({ panelId: "paseo/file", path, title: "alias.txt" }, background);
  const formats = ["index.html", "README.md", "metrics.tsv", "data.json", "preview.png"];
  const marks = formats.map(path => icon(path));
  assert.equal(new Set(marks.map(mark => mark.svg)).size, formats.length);
  for (const path of formats) {
    const light = icon(path), dark = icon(path, "#161616");
    assert.notEqual(light.svg, dark.svg);
    assert.equal(findSvgIconProblem(light.svg), null);
    assert.equal(findSvgIconProblem(dark.svg), null);
  }
  assert.equal(icon("index.HTM"), marks[0]);
  assert.equal(icon("D:\\notes\\readme.MARKDOWN"), marks[1]);
  assert.equal(icon("data.CSV"), marks[2]);
  assert.equal(icon("report.xlsx"), marks[2]);
  assert.equal(icon("src/main.ts"), "FileCode");
  assert.equal(icon("logs.html/README"), "FileText");
  assert.equal(tabIcon({ panelId: "live-browser/live-browser", title: "test.md" }), "MonitorSmartphone");
  assert.equal(tabIcon({ panelId: "paseo/diff", path: "report.tsv" }), "FileDiff");
});

test("same-name files retain the shortest distinguishing directory across panel pages", () => {
  const tabs = projectWorkspaceTabs(layout(
    tab("paseo/file", "a", "repo/one/src/index.html"),
    tab("paseo/file", "b", "repo\\two\\src\\index.html"),
    tab("paseo/file", "c", "index.html"), file,
  ))!;
  assert.deepEqual(tabs.items.map(item => item.directory), ["one/src/", "two/src/", "./", undefined]);
});

test("panel navigation keeps the group, count, order and active page stable", () => {
  const { react, mount } = createReact();
  const { WorkspacePanels, PanelRows, WorkspaceTabRow } = loadClient("client/tree/workspace-tab-rows.tsx", ["PanelRows", "WorkspaceTabRow"], {
    react, modules: {
      "./context": { TrailContext: { Provider: "Trail" } },
      "../keyed-store": { useKeyed: (store: Map<string, boolean>, key: string) => store.get(key) },
      "./row": { Row: "Row" },
      "./terminal-rows": { TerminalRow: "TerminalRow" },
      "@getpaseo/plugin/client": { useTranslation: () => ({ t: (key: string, data: { n: number }) => key + (data?.n ?? "") }) },
    },
  });
  const ref = workspace("docs");
  const tabs = projectWorkspaceTabs(layout(...Array.from({ length: 27 }, (_, i) =>
    tab("paseo/file", String(i), "docs/" + i + ".md"))))!.items;
  const opened: string[] = [], toggled: string[] = [];
  const pages = new Map<string, number>();
  const ctx = { activeRow: new Map(), p: {}, listPages: pages,
    setListPage: (key: string, value: number) => { pages.set(key, value); }, openWorkspaceTab: (_ws: WorkspaceRef, id: string) => opened.push(id),
    workspaceRefs: new Map([[ref.key, ref]]), settings: { maxRunningRows: 5 },
    toggleGroup: (key: string) => toggled.push(key) };
  const terminal = { ref: { key: "term", id: "shell" } };
  const props = { workspaceKey: ref.key, group: "panels:" + ref.key, tabs, terminals: [terminal], depth: 1, continues: [], last: true, ctx };
  const children = (tree: unknown, name: string) => findAll(tree, el => typeName(el) === name);
  const closed = WorkspacePanels({ ...props, open: false, focusedTabId: "1" });
  assert.equal(children(closed, "PanelRows").length, 0);
  assert.equal(children(closed, "WorkspaceTabRow").length, 0);
  const header = children(closed, "Row")[0]!.props;
  assert.equal(header.label, "panels28");
  header.onPress();
  const group = WorkspacePanels({ ...props, open: true, focusedTabId: "1" });
  assert.equal(children(group, "Row")[0]!.props.label, "panels28");
  const panel = children(group, "PanelRows")[0]!.props;
  assert.equal(panel.depth, 2);
  const list = mount(PanelRows, panel);
  const files = () => children(list.tree(), "WorkspaceTabRow").map(el => el.props);
  assert.equal(files()[1]!.focused, true);
  children(list.tree(), "Row")[0]!.props.onPress();
  list.update(panel);
  assert.deepEqual(files().map(row => row.item.id), ["24", "25", "26"]);
  WorkspaceTabRow(files()[1]!).props.onPress();
  list.update({ ...panel, focusedTabId: "25" });
  assert.deepEqual(files().map(row => row.item.id), ["24", "25", "26"]);
  assert.deepEqual(files().map(row => row.focused), [false, true, false]);
  assert.deepEqual(opened, ["25"]);
  assert.deepEqual(toggled, [props.group], "only the header changes the fold");
  list.update({ ...panel, focusedTabId: undefined, focusedTerminalId: "shell" });
  assert.equal(children(list.tree(), "TerminalRow")[0]!.props.active, true);
  assert.deepEqual(files().map(row => row.item.id), ["24", "25", "26"]);
  assert.equal(children(list.tree(), "Trail").at(-1)!.props.value.last, true);
  const only = WorkspacePanels({ ...props, tabs: [], open: false, focusedTerminalId: "shell" });
  assert.equal(children(only, "Row")[0]!.props.label, "panels1");
  assert.equal(children(only, "TerminalRow").length, 0);
});

test("terminal focus uses its terminal ID, not the layout tab ID", () => {
  const { readSidebarFocus } = loadClient("client/workspace-layout.ts", []);
  assert.equal(readSidebarFocus(layout({ ...tab("paseo/terminal", "tab"), params: { terminalId: "term" } }), "local"), "terminal:term");
  assert.equal(readSidebarFocus(layout(tab("paseo/terminal")), "local"), "workspace");
});

test("chat focus and document rows share one active layout subscription and release it on a host switch", () => {
  const host = fakeHost(layout(live));
  const local = workspace("same");
  const index = createWorkspaceTabIndex(() => host.handle, "local");
  let release: (() => void) | undefined;
  let reads = 0;
  const { react } = createReact();
  const { useSidebarFocus } = loadClient("client/workspace-layout.ts", [], {
    react: {
      ...react,
      useSyncExternalStore(subscribe: (fn: () => void) => () => void, get: () => string | null) {
        release?.();
        release = subscribe(() => {});
        return get();
      },
    },
    modules: { "./background-work-store": { backgroundWorkStore: { subscribe: () => () => {} } } },
  });
  const getter = () => { reads++; return host.handle; };
  assert.equal(useSidebarFocus(getter, local, "local", index.onLayoutChange), "workspace");
  assert.equal(host.listeners.size, 1);
  assert.equal(index.workspaceTabs.get(local.key)?.focusedTabId, "live");
  host.set(layout(live, file));
  assert.equal(index.workspaceTabs.get(local.key)?.focusedTabId, "preview");
  const before = reads;
  assert.equal(useSidebarFocus(getter, workspace("same", "remote"), "local", index.onLayoutChange), null);
  assert.equal(reads, before);
  assert.equal(host.listeners.size, 0);
  release?.();
});

test("large document sets page through every tab without growing the mount list", () => {
  const { tabPage } = loadClient("client/tree/workspace-tab-rows.tsx", ["tabPage"]);
  const tabs = projectWorkspaceTabs(layout(...Array.from({ length: 150 }, (_, i) =>
    tab("paseo/file", String(i), "docs/" + i + ".md"))))!;
  const visited = new Set<string>();
  for (let page = 1; page <= 7; page++) {
    const result = tabPage(tabs.items, page);
    assert.ok(result.visible.length <= 24);
    for (const item of result.visible) visited.add(item.id);
    assert.equal(visited.has(tabs.focusedTabId!), page === 7);
  }
  assert.equal(visited.size, tabs.items.length);
  assert.equal(tabPage(tabs.items, 99).page, 7);
  assert.equal(tabPage(tabs.items, 0).visible.length, 24);
});
