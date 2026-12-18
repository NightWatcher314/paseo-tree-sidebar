import { useEffect, useMemo } from "react";
import type { WorkspaceRef } from "@getpaseo/plugin/client";
import { createKeyedStore, useKeyed } from "../keyed-store";
import {
  useSidebarFocus, type WorkspaceLayoutGetter, type WorkspaceLayoutHandle,
  type WorkspaceLayoutState, type WorkspaceLayoutTab,
} from "../workspace-layout";

export interface WorkspaceTabItem {
  readonly id: string;
  readonly panelId: string;
  readonly title: string;
  readonly path: string | null;
  readonly modified: boolean;
  readonly directory?: string;
}

export interface WorkspaceTabs {
  readonly items: readonly WorkspaceTabItem[];
  readonly focusedTabId: string | null;
}

// Never treat a chat, terminal, launcher or generic Explorer tree as a closeable document.
export function workspaceTabItem(tab: WorkspaceLayoutTab): WorkspaceTabItem | undefined {
  const { id, panelId } = tab;
  if (!id) return;
  let title = tab.title?.trim();
  let path: string | null = null;
  switch (panelId) {
    case "paseo/file":
      if (typeof tab.params.path !== "string" || !tab.params.path.trim()) return;
      path = tab.params.path;
      title ||= path.split(/[\\/]/).pop();
      break;
    case "live-browser/live-browser":
      title ||= "Live Browser";
      break;
    case "paseo/browser":
    case "paseo/diff":
    case "paseo/commit-diff":
    case "paseo/pull-request":
      break;
    default:
      return;
  }
  return { id, panelId, title: title || panelId.slice(6), path, modified: tab.modified === true };
}

/** Only duplicate file names need a directory. Use the shortest distinct suffix across all pages. */
function distinguishFiles(items: WorkspaceTabItem[]) {
  const files = new Map<string, number[]>();
  items.forEach((item, index) => {
    if (!item.path) return;
    const group = files.get(item.title);
    if (group) group.push(index);
    else files.set(item.title, [index]);
  });
  for (const group of files.values()) {
    if (group.length < 2) continue;
    const dirs = group.map(i => items[i]!.path!.replaceAll("\\", "/").split("/").slice(0, -1));
    const unique = new Set(dirs.map(parts => parts.join("/")));
    const maxDepth = Math.max(...dirs.map(parts => parts.length));
    let depth = 1;
    while (depth < maxDepth &&
        new Set(dirs.map(parts => parts.slice(-depth).join("/"))).size < unique.size) depth++;
    group.forEach((index, i) => {
      const dir = dirs[i]!.slice(-depth).join("/");
      items[index] = { ...items[index]!, directory: dir ? dir + "/" : "./" };
    });
  }
}

export function projectWorkspaceTabs(state: WorkspaceLayoutState): WorkspaceTabs | undefined {
  const items: WorkspaceTabItem[] = [];
  let focusedTabId = null;
  for (const tab of state.tabs) {
    const item = workspaceTabItem(tab);
    if (!item) continue;
    items.push(item);
    if (item.id === state.focusedTabId) focusedTabId = item.id;
  }
  if (items.length > 1) distinguishFiles(items);
  return items.length ? { items, focusedTabId } : undefined;
}

function sameTabs(a: WorkspaceTabs | undefined, b: WorkspaceTabs | undefined): boolean {
  if (!a || !b) return a === b;
  return a.focusedTabId === b.focusedTabId && a.items.length === b.items.length &&
    a.items.every((tab, i) => {
      const other = b.items[i]!;
      return tab.id === other.id && tab.panelId === other.panelId && tab.title === other.title &&
        tab.path === other.path && tab.modified === other.modified;
    });
}

const EMPTY_KEYS: ReadonlySet<string> = new Set();
const BATCH_SIZE = 24;

/** The host listens to global stores for every subscription. Seed inactive layouts with
 * bounded reads and rely on the existing sidebar focus subscription for the active one. */
export function createWorkspaceTabIndex(workspaceLayout: WorkspaceLayoutGetter | undefined, ownHost: string | null) {
  const workspaceTabs = createKeyedStore<WorkspaceTabs>();
  const membership = createKeyedStore<ReadonlySet<string>>();
  const rows = new Map<string, WorkspaceTabs>();
  let changed = false;
  let membershipChanged = false;
  let stopCloseWatch: (() => void) | undefined;

  function handle(workspace: WorkspaceRef): WorkspaceLayoutHandle | undefined {
    if (!ownHost || workspace.hostId !== ownHost || !workspaceLayout) return;
    const layout = workspaceLayout(workspace.id);
    if (typeof layout.focus === "function" && typeof layout.close === "function") return layout;
  }

  function readWorkspaceTabs(workspace: WorkspaceRef) {
    try {
      const layout = handle(workspace);
      if (!layout) return;
      const state = layout.get();
      return state.panes?.length === 0 ? workspaceTabs.get(workspace.key) : projectWorkspaceTabs(state);
    } catch {
      return workspaceTabs.get(workspace.key);
    }
  }

  function update(key: string, tabs: WorkspaceTabs | undefined) {
    if (sameTabs(rows.get(key), tabs)) return;
    if (rows.has(key) !== Boolean(tabs)) membershipChanged = true;
    if (tabs) rows.set(key, tabs);
    else rows.delete(key);
    changed = true;
  }

  function publish() {
    if (!changed) return;
    changed = false;
    workspaceTabs.setMap(new Map(rows));
    if (membershipChanged) {
      membershipChanged = false;
      membership.setMap(new Map([["open", new Set(rows.keys())]]));
    }
  }

  function onLayoutChange(key: string, state: WorkspaceLayoutState) {
    if (state.panes?.length === 0) return;
    update(key, projectWorkspaceTabs(state));
    publish();
  }

  function scan(workspaces: ReadonlyMap<string, WorkspaceRef>) {
    if (!workspaceLayout || !ownHost) return;
    let remaining = workspaces.values();
    let timer: ReturnType<typeof setTimeout>;
    let stopHydrationWatch: (() => void) | undefined;
    for (const key of rows.keys()) if (!workspaces.has(key)) update(key, undefined);
    const batch = () => {
      for (let i = 0; i < BATCH_SIZE; i++) {
        const next = remaining.next();
        if (next.done) {
          publish();
          return;
        }
        const ref = next.value;
        try {
          const layout = handle(ref);
          if (!layout) continue;
          const state = layout.get();
          // Before persisted layouts hydrate even known workspaces have no main pane.
          if (state.panes?.length === 0) {
            if (stopHydrationWatch) continue;
            stopHydrationWatch = layout.subscribe(() => {
              stopHydrationWatch?.();
              clearTimeout(timer);
              remaining = workspaces.values();
              timer = setTimeout(batch, 0);
            });
            continue;
          }
          update(ref.key, projectWorkspaceTabs(state));
        } catch {
          // One unavailable layout must not suppress the rest of the host.
        }
      }
      timer = setTimeout(batch, 0);
    };
    timer = setTimeout(batch, 0);
    return () => {
      clearTimeout(timer);
      stopHydrationWatch?.();
    };
  }

  function closeWorkspaceTab(workspace: WorkspaceRef, tabId: string) {
    try {
      const layout = handle(workspace);
      if (!layout?.close) return;
      const refresh = () => {
        const state = layout.get();
        if (state.panes?.length === 0) return false;
        onLayoutChange(workspace.key, state);
        return rows.get(workspace.key)?.items.some(item => item.id === tabId);
      };
      // A restored tab may have changed its target since the menu opened.
      if (!refresh()) return;
      stopCloseWatch?.();
      layout.close(tabId);
      if (!refresh()) return;
      // close() returns void, even for an asynchronous unsaved-changes prompt.
      const unsubscribe = layout.subscribe(() => {
        if (!refresh()) stopCloseWatch?.();
      });
      const timeout = setTimeout(() => stopCloseWatch?.(), 60_000);
      stopCloseWatch = () => {
        clearTimeout(timeout);
        unsubscribe();
        stopCloseWatch = undefined;
      };
    } catch {
      // A workspace may disappear between opening the menu and confirming.
    }
  }

  return { workspaceTabs, membership, onLayoutChange, scan, readWorkspaceTabs, closeWorkspaceTab,
    dispose: () => stopCloseWatch?.() };
}

export function useWorkspaceTabs({ workspaceLayout, ownHost, workspaceRefs, activeWorkspace }: {
  workspaceLayout?: WorkspaceLayoutGetter;
  ownHost: string | null;
  workspaceRefs: ReadonlyMap<string, WorkspaceRef>;
  activeWorkspace: WorkspaceRef | null;
}) {
  const index = useMemo(() => createWorkspaceTabIndex(workspaceLayout, ownHost), [workspaceLayout, ownHost]);
  const sidebarFocus = useSidebarFocus(workspaceLayout, activeWorkspace, ownHost, index.onLayoutChange);
  const openTabWorkspaceKeys = useKeyed(index.membership, "open") ?? EMPTY_KEYS;
  useEffect(() => index.scan(workspaceRefs), [index, workspaceRefs]);
  useEffect(() => () => index.dispose(), [index]);
  return { sidebarFocus, workspaceTabs: index.workspaceTabs, openTabWorkspaceKeys,
    readWorkspaceTabs: index.readWorkspaceTabs, closeWorkspaceTab: index.closeWorkspaceTab };
}
