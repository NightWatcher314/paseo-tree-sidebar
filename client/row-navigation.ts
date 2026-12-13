import type { AgentRef, PluginSidebarViewProps, WorkspaceRef } from "@getpaseo/plugin/client";
import type { MutableKeyedStore } from "./keyed-store";

/** Safety timeout to reconcile optimistic active highlight if the host ignores or blocks navigation. */
export const OPTIMISTIC_ACTIVE_TTL_MS = 1500;

export interface LightweightWorkspaceDecisionInput {
  readonly workspaceKey: string;
  readonly rootAgentKey: string | null;
  readonly activeWorkspaceKey: string | null;
  readonly workspaceAgentCount: number;
  readonly allowLightweight?: boolean;
}

/**
 * Returns true when switching to a workspace row can use Paseo's lightweight
 * `navigation.openWorkspace(ref)` path (matching Paseo's native sidebar) instead of
 * `navigation.openAgent(rootAgent)` (which additionally runs `source.getAgent`,
 * `workspaceLayoutStore.openTab`, and `workspaceLayoutStore.focusTab`).
 *
 * Uses `openAgent` whenever:
 * - the row is explicitly an agent target (`allowLightweight === false`),
 * - the user is already in this workspace (e.g., returning from a sub-agent or file tab to its root agent), or
 * - the workspace holds multiple agents (so clicking the workspace row focuses its root agent reliably).
 */
export function shouldUseLightweightWorkspaceOpen(input: LightweightWorkspaceDecisionInput): boolean {
  if (!input.rootAgentKey) return true;
  if (input.allowLightweight === false) return false;
  if (input.activeWorkspaceKey === input.workspaceKey) return false;
  if (input.workspaceAgentCount > 1) return false;
  return true;
}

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
  openWorkspaceRow(
    workspace: WorkspaceRef,
    rootAgent?: AgentRef | null,
    options?: { readonly allowLightweight?: boolean },
  ): void;
  openAgentRow(agent: AgentRef): void;
  reconcileHostActive(hostActiveMap: ReadonlyMap<string, boolean>): void;
  dispose(): void;
}

export function createRowNavigationController(deps: {
  getView(): PluginSidebarViewProps;
  activeRowStore: MutableKeyedStore<boolean>;
  getWorkspaceAgentCount(workspaceKey: string): number;
  getHostActiveMap(): ReadonlyMap<string, boolean>;
  /** Override for deterministic tests; defaults to `globalThis.requestAnimationFrame` when available. */
  frameScheduler?: FrameScheduler | null;
  ttlMs?: number;
}): RowNavigationController {
  let pendingFrameId: number | null = null;
  let pendingScheduler: FrameScheduler | null = null;
  let reconcileTimer: ReturnType<typeof setTimeout> | null = null;
  const ttlMs = deps.ttlMs ?? OPTIMISTIC_ACTIVE_TTL_MS;

  const clearPendingFrame = () => {
    if (pendingFrameId !== null && pendingScheduler) {
      pendingScheduler.cancel(pendingFrameId);
    }
    pendingFrameId = null;
    pendingScheduler = null;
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
          deps.activeRowStore.setMap(deps.getHostActiveMap());
        }, ttlMs);
      }
    }

    // 2. On compact/mobile, start the UI-thread drawer slide-out immediately before navigation
    // occupies JS (`showMobileAgent` in Paseo is idempotent when navigation calls it again).
    if (view.layout?.compact) {
      view.dismiss?.();
    }

    // 3. Yield one animation frame so the optimistic highlight and drawer start actually paint
    // before route navigation + destination workspace mount block JS. Rapid taps coalesce so
    // only the final target navigates.
    clearPendingFrame();
    const scheduler = deps.frameScheduler !== undefined ? deps.frameScheduler : defaultFrameScheduler();
    if (scheduler) {
      pendingScheduler = scheduler;
      pendingFrameId = scheduler.schedule(() => {
        pendingFrameId = null;
        pendingScheduler = null;
        navigate(deps.getView());
      });
    } else {
      navigate(view);
    }
  };

  return {
    openWorkspaceRow(workspace, rootAgent = null, options) {
      const optimisticKey = rootAgent ? rootAgent.key : workspace.key;
      trigger(optimisticKey, (view) => {
        const useLightweight = shouldUseLightweightWorkspaceOpen({
          workspaceKey: workspace.key,
          rootAgentKey: rootAgent?.key ?? null,
          activeWorkspaceKey: view.active?.workspace?.key ?? null,
          workspaceAgentCount: deps.getWorkspaceAgentCount(workspace.key),
          allowLightweight: options?.allowLightweight,
        });
        if (useLightweight || !rootAgent) {
          view.navigation.openWorkspace(workspace);
        } else {
          view.navigation.openAgent(rootAgent);
        }
      });
    },
    openAgentRow(agent) {
      trigger(agent.key, (view) => {
        view.navigation.openAgent(agent);
      });
    },
    reconcileHostActive(hostActiveMap) {
      clearReconcileTimer();
      deps.activeRowStore.setMap(hostActiveMap);
    },
    dispose() {
      clearPendingFrame();
      clearReconcileTimer();
    },
  };
}
