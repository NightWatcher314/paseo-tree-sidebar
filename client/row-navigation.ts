import type { AgentRef, PluginSidebarViewProps, WorkspaceRef } from "@getpaseo/plugin/client";
import type { MutableKeyedStore } from "./keyed-store";
import type { WorkspaceLayoutGetter, WorkspaceLayoutHandle, WorkspaceLayoutState, WorkspaceLayoutTab } from "./workspace-layout";
import { workspaceTabItem } from "./sidebar/workspace-tabs";

// The host lists hidden Explorer tabs, but only visible panes. Sheets have no pane.
function inExplorer(tab: WorkspaceLayoutTab, state: WorkspaceLayoutState) {
  return tab.paneId !== null && state.panes && !state.panes.some(pane => pane.kind === "main" && pane.id === tab.paneId);
}

export function workspaceTabRowKey(workspaceKey: string, tabId: string): string {
  return JSON.stringify(["tab", workspaceKey, tabId]);
}

/** Safety timeout to reconcile optimistic active highlight if the host ignores or blocks navigation. */
export const OPTIMISTIC_ACTIVE_TTL_MS = 1500;

export interface FrameScheduler {
  schedule(fn: () => void): number;
  cancel(id: number): void;
}

export function defaultFrameScheduler(): FrameScheduler | null {
  const g = globalThis as {
    requestAnimationFrame?: (cb: () => void) => number;
    cancelAnimationFrame?: (id: number) => void;
  };
  if (typeof g.requestAnimationFrame === "function" && typeof g.cancelAnimationFrame === "function") {
    return {
      schedule: (fn) => g.requestAnimationFrame!(fn),
      cancel: (id) => g.cancelAnimationFrame!(id),
    };
  }
  return null;
}

export interface RowNavigationController {
  beginNavigation(): PluginSidebarViewProps;
  openWorkspaceRow(workspace: WorkspaceRef, main?: AgentRef): void;
  resumeWorkspace(workspace: WorkspaceRef): void;
  openAgentRow(agent: AgentRef): void;
  openWorkspaceTab(workspace: WorkspaceRef, tabId: string, layout: WorkspaceLayoutGetter): void;
  reconcileHostActive(hostActiveMap: ReadonlyMap<string, boolean>): void;
  dispose(): void;
}

export function createRowNavigationController(deps: {
  getView(): PluginSidebarViewProps;
  activeRowStore: MutableKeyedStore<boolean>;
  getHostActiveMap(): ReadonlyMap<string, boolean>;
  /** Resolve only layouts on the plugin host. Cross-host ids can repeat. */
  layoutFor?(workspace: WorkspaceRef): WorkspaceLayoutHandle | undefined;
  isMember?(workspace: WorkspaceRef, agent: AgentRef): boolean;
  /** Override for deterministic tests; defaults to `globalThis.requestAnimationFrame` when available. */
  frameScheduler?: FrameScheduler | null;
  ttlMs?: number;
}): RowNavigationController {
  let cancelPending: (() => void) | null = null;
  let revealExplorer: (() => void) | null = null;
  let reconcileTimer: ReturnType<typeof setTimeout> | null = null;
  const ttlMs = deps.ttlMs ?? OPTIMISTIC_ACTIVE_TTL_MS;

  const clearPending = () => {
    revealExplorer = null;
    cancelPending?.();
    cancelPending = null;
  };

  const clearReconcileTimer = () => {
    if (reconcileTimer !== null) {
      clearTimeout(reconcileTimer);
      reconcileTimer = null;
    }
  };

  const trigger = (optimisticKey: string | null, navigate: (view: PluginSidebarViewProps) => void) => {
    const view = deps.getView();

    // 1. Paint optimistic active highlight immediately (O(2) rows, 0 NestedSidebar renders).
    if (optimisticKey) {
      const hostMap = deps.getHostActiveMap();
      const nextMap = new Map<string, boolean>([[optimisticKey, true]]);
      deps.activeRowStore.setMap(nextMap);
      clearReconcileTimer();
      if (hostMap.get(optimisticKey) !== true) {
        reconcileTimer = setTimeout(() => {
          reconcileTimer = null;
          revealExplorer = null;
          deps.activeRowStore.setMap(deps.getHostActiveMap());
        }, ttlMs);
      }
    }

    // 2. On compact/mobile, start the UI-thread drawer slide-out immediately before navigation
    // occupies JS (`showMobileAgent` in Paseo is idempotent when navigation calls it again).
    if (view.layout?.compact) {
      view.dismiss?.();
    }

    // 3. The first rAF runs before paint. On compact layouts give the drawer
    // a frame to start, then move the expensive mount out of the next paint.
    clearPending();
    const scheduler = deps.frameScheduler !== undefined ? deps.frameScheduler : defaultFrameScheduler();
    if (!scheduler) {
      navigate(view);
      return;
    }
    const commit = () => {
      cancelPending = null;
      navigate(deps.getView());
    };
    const onFrame = (fn: () => void) => {
      const id = scheduler.schedule(fn);
      cancelPending = () => scheduler.cancel(id);
    };
    if (view.layout?.compact) {
      onFrame(() => onFrame(() => {
        const id = setTimeout(commit, 0);
        cancelPending = () => clearTimeout(id);
      }));
    } else {
      onFrame(commit);
    }
  };

  const reconcileHostActive = (hostActiveMap: ReadonlyMap<string, boolean>) => {
    const reveal = revealExplorer;
    revealExplorer = null;
    clearReconcileTimer();
    deps.activeRowStore.setMap(hostActiveMap);
    reveal?.();
  };

  const belongs = (workspace: WorkspaceRef, chat: AgentRef) =>
    workspace.hostId === chat.hostId && (deps.isMember?.(workspace, chat) ?? true);

  // Returning from another workspace uses native focus. Keep one local return point
  // as well, for the case where the title has already replaced the last tab.
  let previous: { workspace: string; main: AgentRef; tab?: WorkspaceLayoutTab; chat?: AgentRef } | undefined;
  function remember(workspace: WorkspaceRef, main: AgentRef, view: PluginSidebarViewProps) {
    if (previous?.workspace !== workspace.key || previous.main.key !== main.key) previous = undefined;
    try {
      const state = deps.layoutFor?.(workspace)?.get();
      const tab = state?.tabs.find(item => item.id === state.focusedTabId);
      if (tab) {
        if (tab.panelId !== "paseo/agent" || tab.params.agentId !== main.id) {
          previous = { workspace: workspace.key, main, tab };
        }
        return;
      }
    } catch { /* While the host loads the layout we can still remember a chat ref. */ }
    const chat = view.active?.workspace?.key === workspace.key && view.active.agent;
    if (chat && chat.key !== main.key && belongs(workspace, chat)) previous = { workspace: workspace.key, main, chat };
  }

  function restorePrevious(workspace: WorkspaceRef, view: PluginSidebarViewProps) {
    const entry = previous;
    if (!entry || entry.workspace !== workspace.key || view.active?.workspace?.key !== workspace.key) return false;
    if (entry.chat && view.active.agent?.key === entry.main.key && belongs(workspace, entry.chat)) {
      view.navigation.openAgent(entry.chat);
      return true;
    }
    const target = entry.tab;
    if (!target) return false;
    try {
      const layout = deps.layoutFor?.(workspace);
      if (!layout?.focus) return false;
      const state = layout.get();
      const current = state.tabs.find(item => item.id === state.focusedTabId);
      const tab = state.tabs.find(item => item.id === target.id && item.panelId === target.panelId);
      if (!tab || current?.panelId !== "paseo/agent" || current.params.agentId !== entry.main.id) return false;
      if (view.layout.compact && !inExplorer(tab, state) && state.explorer?.visible) layout.explorer?.hide();
      layout.focus(tab.id);
      return true;
    } catch {
      return false;
    }
  }

  function openLayout(workspace: WorkspaceRef, resume: boolean) {
    const here = deps.getView().active?.workspace?.key === workspace.key;
    if (here) {
      clearReconcileTimer();
      deps.activeRowStore.setMap(deps.getHostActiveMap());
    }
    trigger(here ? null : workspace.key, view => {
      if (!resume || !restorePrevious(workspace, view)) view.navigation.openWorkspace(workspace);
    });
  }

  return {
    beginNavigation() {
      if (cancelPending || revealExplorer) {
        clearPending();
        clearReconcileTimer();
        deps.activeRowStore.setMap(deps.getHostActiveMap());
      }
      return deps.getView();
    },
    openWorkspaceRow(workspace, main) {
      if (!main || !belongs(workspace, main)) return openLayout(workspace, false);
      trigger(main.key, view => {
        if (!belongs(workspace, main)) {
          reconcileHostActive(deps.getHostActiveMap());
          view.navigation.openWorkspace(workspace);
          return;
        }
        remember(workspace, main, view);
        view.navigation.openAgent(main);
      });
    },
    resumeWorkspace(workspace) {
      openLayout(workspace, true);
    },

    openAgentRow(agent) {
      trigger(agent.key, (view) => {
        view.navigation.openAgent(agent);
      });
    },
    openWorkspaceTab(workspace, tabId, workspaceLayout) {
      trigger(workspaceTabRowKey(workspace.key, tabId), (view) => {
        try {
          const layout = workspaceLayout(workspace.id);
          const state = layout.get();
          const tab = state.tabs.find(candidate => candidate.id === tabId);
          if (!tab || !workspaceTabItem(tab) || !layout.focus) {
            reconcileHostActive(deps.getHostActiveMap());
            return;
          }
          const switching = view.active.workspace?.key !== workspace.key;
          const explorer = inExplorer(tab, state);
          if (switching) view.navigation.openWorkspace(workspace);
          if (view.layout.compact && !explorer && state.explorer?.visible) layout.explorer?.hide();
          layout.focus(tabId);
          // A phone has one Explorer overlay. While the route switches, focus selects
          // its tab in the destination layout but cannot show it on the old workspace.
          if (view.layout.compact && switching && explorer) {
            revealExplorer = () => {
              if (deps.getView().active.workspace?.key !== workspace.key) return;
              try {
                if (layout.get().tabs.some(item => item.id === tabId)) layout.explorer?.show();
              } catch { /* The workspace closed during navigation. */ }
            };
          }
          if (!switching && deps.getHostActiveMap().has(workspace.key)) {
            reconcileHostActive(deps.getHostActiveMap());
          }
        } catch {
          reconcileHostActive(deps.getHostActiveMap());
        }
      });
    },
    reconcileHostActive,
    dispose() {
      previous = undefined;
      clearPending();
      clearReconcileTimer();
    },
  };
}
