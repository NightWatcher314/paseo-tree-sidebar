// Paseo 0.19+ exposes `client.workspaceLayout(workspaceId)` with the built-in `paseo/subagent`
// panel and plugin agent panels (`tree-sidebar/background-work`). Older hosts (0.16.1–0.18.x)
// expose `client.openPanel` for plugin agent panels and lack `workspaceLayout`, so everything here
// probes at runtime and falls back cleanly without raising the plugin's minimum Paseo version.
import { createContext, useCallback, useContext, useSyncExternalStore } from "react";
import type { AgentRef, PluginSidebarViewController, PluginSidebarViewProps, WorkspaceRef } from "@getpaseo/plugin/client";
import {
  BACKGROUND_WORK_PANEL_ID,
  QUALIFIED_BACKGROUND_WORK_PANEL_ID,
} from "../shared/background-work-log";
import type { BackgroundWorkItem } from "../shared/running-items";
import { backgroundWorkStore } from "./background-work-store";

export type WorkspaceTabPlacement = { readonly type: "focused" } | { readonly type: "beside" };

export interface WorkspaceLayoutTab {
  readonly id: string;
  readonly paneId: string | null;
  readonly panelId: string;
  readonly params: Readonly<Record<string, string | number | undefined>>;
}

export interface WorkspaceLayoutState {
  readonly focusedTabId: string | null;
  readonly tabs: readonly WorkspaceLayoutTab[];
}

export interface WorkspaceLayoutHandle {
  open(
    target: { readonly panelId: string; readonly params?: Readonly<Record<string, string | number | undefined>> },
    options?: { readonly placement?: WorkspaceTabPlacement; readonly intent?: "reveal" | "background" | "new" },
  ): { readonly tabId: string; readonly paneId: string | null };
  get(): WorkspaceLayoutState;
  subscribe(listener: () => void): () => void;
}

export type WorkspaceLayoutGetter = (workspaceId: string) => WorkspaceLayoutHandle;

export type OpenPluginPanel = (
  panelId: string,
  options: { readonly workspaceId: string; readonly agentId?: string },
) => void;

export type OpenPluginSettings = (id: string) => void;

export const WorkspaceLayoutContext = createContext<WorkspaceLayoutGetter | undefined>(undefined);
export const OpenPanelContext = createContext<OpenPluginPanel | undefined>(undefined);
export const SidebarViewContext = createContext<PluginSidebarViewController | undefined>(undefined);
export const OpenSettingsContext = createContext<OpenPluginSettings | undefined>(undefined);

export function useOptionalWorkspaceLayout(override?: WorkspaceLayoutGetter): WorkspaceLayoutGetter | undefined {
  const fromContext = useContext(WorkspaceLayoutContext);
  return override ?? fromContext;
}

export function useOptionalOpenPanel(override?: OpenPluginPanel): OpenPluginPanel | undefined {
  const fromContext = useContext(OpenPanelContext);
  return override ?? fromContext;
}

export function useOptionalSidebarView(
  override?: PluginSidebarViewController,
): PluginSidebarViewController | undefined {
  const fromContext = useContext(SidebarViewContext);
  return override ?? fromContext;
}

export function useOptionalOpenSettings(override?: OpenPluginSettings): OpenPluginSettings | undefined {
  const fromContext = useContext(OpenSettingsContext);
  return override ?? fromContext;
}

export function extractSidebarView(client: unknown): PluginSidebarViewController | undefined {
  const candidate = (client as { sidebarView?: unknown } | null | undefined)?.sidebarView;
  if (!candidate || typeof candidate !== "object") return undefined;
  const ctrl = candidate as Partial<PluginSidebarViewController>;
  if (typeof ctrl.isActive !== "function" || typeof ctrl.toggle !== "function") return undefined;
  return ctrl as PluginSidebarViewController;
}

export function extractOpenSettings(client: unknown): OpenPluginSettings | undefined {
  const candidate = client as { openSettings?: unknown } | null | undefined;
  if (!candidate || typeof candidate.openSettings !== "function") return undefined;
  const fn = candidate.openSettings as OpenPluginSettings;
  return (id: string) => fn.call(candidate, id);
}

export function extractWorkspaceLayout(client: unknown): WorkspaceLayoutGetter | undefined {
  const candidate = client as { workspaceLayout?: unknown } | null | undefined;
  if (!candidate || typeof candidate.workspaceLayout !== "function") return undefined;
  const fn = candidate.workspaceLayout as WorkspaceLayoutGetter;
  return (workspaceId: string) => fn.call(candidate, workspaceId);
}

export function extractOpenPanel(client: unknown): OpenPluginPanel | undefined {
  const candidate = client as { openPanel?: unknown } | null | undefined;
  if (!candidate || typeof candidate.openPanel !== "function") return undefined;
  const fn = candidate.openPanel as OpenPluginPanel;
  return (panelId, options) => fn.call(candidate, panelId, options);
}

/** Key identifying one provider sub-agent tab across `readFocusedSubagentKey` and `RunningRow`. */
export function subagentTabKey(hostId: string, parentAgentId: string, subagentId: string): string {
  return JSON.stringify([hostId, parentAgentId, subagentId]);
}

/** Key identifying one background-work item tab across `readFocusedRunningTabKey` and `RunningRow`. */
export function backgroundWorkTabKey(hostId: string, parentAgentId: string, itemId: string): string {
  return JSON.stringify(["bg", hostId, parentAgentId, itemId]);
}

export function parseSubagentTabKey(
  raw: string | null,
): { readonly key: string; readonly hostId: string; readonly parentAgentId: string; readonly subagentId: string } | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed) || parsed.length !== 3) return null;
    const [hostId, parentAgentId, subagentId] = parsed as [string, string, string];
    if (!hostId || !parentAgentId || !subagentId) return null;
    return { key: raw, hostId, parentAgentId, subagentId };
  } catch {
    return null;
  }
}

export interface FocusedRunningTab {
  readonly kind: "subagent" | "background";
  /** Row-level active key (`subagentTabKey` or `backgroundWorkTabKey`), or null when a panel has no selected item yet. */
  readonly rowKey: string | null;
  readonly hostId: string;
  readonly parentAgentId: string;
  /** `sub:<id>` or `bg:<id>`, passed to `capEntries` so the active running item is never hidden in overflow. */
  readonly entryKey: string | null;
}

export function readFocusedSubagentKey(state: WorkspaceLayoutState | null | undefined, hostId: string): string | null {
  if (!state || !state.focusedTabId) return null;
  const tab = state.tabs.find((candidate) => candidate.id === state.focusedTabId);
  if (!tab || tab.panelId !== "paseo/subagent") return null;
  const parentAgentId = tab.params?.parentAgentId;
  const subagentId = tab.params?.subagentId;
  if (typeof parentAgentId !== "string" || !parentAgentId || typeof subagentId !== "string" || !subagentId) return null;
  return subagentTabKey(hostId, parentAgentId, subagentId);
}

export function readFocusedRunningTabKey(
  state: WorkspaceLayoutState | null | undefined,
  hostId: string,
  resolveBackgroundItemId: (hostId: string, agentId: string, tabId: string) => string | null = (h, a, t) =>
    backgroundWorkStore.resolveFocusedItemId(h, a, t),
): string | null {
  if (!state || !state.focusedTabId) return null;
  const tab = state.tabs.find((candidate) => candidate.id === state.focusedTabId);
  if (!tab) return null;
  if (tab.panelId === "paseo/subagent") {
    const parentAgentId = tab.params?.parentAgentId;
    const subagentId = tab.params?.subagentId;
    if (typeof parentAgentId !== "string" || !parentAgentId || typeof subagentId !== "string" || !subagentId) return null;
    return subagentTabKey(hostId, parentAgentId, subagentId);
  }
  if (tab.panelId === QUALIFIED_BACKGROUND_WORK_PANEL_ID || tab.panelId === BACKGROUND_WORK_PANEL_ID) {
    const agentId = tab.params?.agentId;
    if (typeof agentId !== "string" || !agentId) return null;
    const rawParamItemId = tab.params?.itemId;
    const paramItemId =
      typeof rawParamItemId === "string" && rawParamItemId.trim() ? rawParamItemId.trim() : null;
    const itemId = paramItemId ?? resolveBackgroundItemId(hostId, agentId, tab.id) ?? "";
    return JSON.stringify(["bg", hostId, agentId, itemId]);
  }
  return null;
}

export function parseFocusedRunningTab(raw: string | null): FocusedRunningTab | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return null;
    if (parsed.length === 3) {
      const [hostId, parentAgentId, subagentId] = parsed as [string, string, string];
      if (!hostId || !parentAgentId || !subagentId) return null;
      return {
        kind: "subagent",
        rowKey: raw,
        hostId,
        parentAgentId,
        entryKey: `sub:${subagentId}`,
      };
    }
    if (parsed.length === 4 && parsed[0] === "bg") {
      const [, hostId, parentAgentId, itemId] = parsed as [string, string, string, string];
      if (!hostId || !parentAgentId) return null;
      return {
        kind: "background",
        rowKey: itemId ? raw : null,
        hostId,
        parentAgentId,
        entryKey: itemId ? `bg:${itemId}` : null,
      };
    }
    return null;
  } catch {
    return null;
  }
}

const subscribeNever = () => () => {};

/**
 * Tracks whether the currently visible workspace on `ownHost` has a `paseo/subagent` or
 * `tree-sidebar/background-work` tab focused. Subscribes to at most the one active workspace's
 * layout and returns a primitive key string so unrelated tab updates never re-render the sidebar.
 */
export function useFocusedRunningTabKey(
  workspaceLayout: WorkspaceLayoutGetter | undefined,
  activeWorkspace: WorkspaceRef | null,
  ownHost: string | null,
): string | null {
  const activeOnOwnHost =
    Boolean(workspaceLayout && activeWorkspace && ownHost && activeWorkspace.hostId === ownHost);
  const workspaceId = activeOnOwnHost && activeWorkspace ? activeWorkspace.id : null;
  const subscribe = useCallback(
    (listener: () => void) => {
      if (!workspaceLayout || !workspaceId) return subscribeNever();
      let unsubLayout = subscribeNever();
      try {
        unsubLayout = workspaceLayout(workspaceId).subscribe(listener);
      } catch {
        unsubLayout = subscribeNever();
      }
      const unsubBg = backgroundWorkStore.subscribe(listener);
      return () => {
        unsubLayout();
        unsubBg();
      };
    },
    [workspaceLayout, workspaceId],
  );
  const getSnapshot = useCallback((): string | null => {
    if (!workspaceLayout || !workspaceId || !ownHost) return null;
    try {
      return readFocusedRunningTabKey(workspaceLayout(workspaceId).get(), ownHost);
    } catch {
      return null;
    }
  }, [workspaceLayout, workspaceId, ownHost]);
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}

export function useFocusedSubagentKey(
  workspaceLayout: WorkspaceLayoutGetter | undefined,
  activeWorkspace: WorkspaceRef | null,
  ownHost: string | null,
): string | null {
  const raw = useFocusedRunningTabKey(workspaceLayout, activeWorkspace, ownHost);
  return parseSubagentTabKey(raw) ? raw : null;
}

export function canOpenSubagentWithLayout(
  workspaceLayout: WorkspaceLayoutGetter | undefined,
  ownHost: string | null,
  parent: AgentRef,
  workspaceRef: WorkspaceRef | null,
): boolean {
  return Boolean(
    workspaceLayout &&
      ownHost &&
      workspaceRef &&
      parent.hostId === ownHost &&
      workspaceRef.hostId === ownHost,
  );
}

export function canOpenBackgroundWorkTab(
  workspaceLayout: WorkspaceLayoutGetter | undefined,
  openPanel: OpenPluginPanel | undefined,
  ownHost: string | null,
  parent: AgentRef,
  workspaceRef: WorkspaceRef | null,
): boolean {
  return Boolean(
    (workspaceLayout || openPanel) &&
      ownHost &&
      workspaceRef &&
      parent.hostId === ownHost &&
      workspaceRef.hostId === ownHost,
  );
}

/**
 * Opens a provider sub-agent in its own `paseo/subagent` tab when supported (Paseo 0.19+ on the
 * plugin's own host, or a host exposing `navigation.openProviderSubagent`), falling back to
 * `navigation.openAgent(parent)` on older or remote hosts.
 */
export function openProviderSubagentTab(input: {
  readonly parent: AgentRef;
  readonly subagentId: string;
  readonly placement?: WorkspaceTabPlacement;
  readonly ownHost: string | null;
  readonly workspaceRef: WorkspaceRef | null;
  readonly activeWorkspaceKey: string | null;
  readonly workspaceLayout?: WorkspaceLayoutGetter;
  readonly navigation: PluginSidebarViewProps["navigation"];
  readonly dismiss: () => void;
}): boolean {
  const { parent, subagentId, placement, ownHost, workspaceRef, activeWorkspaceKey, workspaceLayout, navigation, dismiss } = input;
  if (canOpenSubagentWithLayout(workspaceLayout, ownHost, parent, workspaceRef) && workspaceLayout && workspaceRef) {
    try {
      const switchingWorkspace = activeWorkspaceKey !== workspaceRef.key;
      if (switchingWorkspace) {
        navigation.openWorkspace(workspaceRef);
      }
      workspaceLayout(workspaceRef.id).open(
        {
          panelId: "paseo/subagent",
          params: { parentAgentId: parent.id, subagentId },
        },
        placement ? { placement } : undefined,
      );
      if (!switchingWorkspace) {
        dismiss();
      }
      return true;
    } catch {
      // Layout store not hydrated yet or panel unavailable; fall through to navigation fallback.
    }
  }
  const nav = navigation as typeof navigation & {
    openProviderSubagent?(targetParent: AgentRef, targetSubagentId: string): void;
  };
  if (!placement && typeof nav.openProviderSubagent === "function") {
    nav.openProviderSubagent(parent, subagentId);
    return true;
  }
  navigation.openAgent(parent);
  return false;
}

/**
 * Opens a background-work item (`shell` / `monitor` / `heartbeat`) in the plugin's custom
 * `tree-sidebar/background-work` agent panel tab on `ownHost` (via `workspaceLayout` on Paseo 0.19+
 * or `client.openPanel` on Paseo 0.16.1–0.18.x). Returns false when the target lives on another host.
 */
export function openBackgroundWorkTab(input: {
  readonly parent: AgentRef;
  readonly item: BackgroundWorkItem;
  readonly placement?: WorkspaceTabPlacement;
  readonly ownHost: string | null;
  readonly workspaceRef: WorkspaceRef | null;
  readonly activeWorkspaceKey: string | null;
  readonly workspaceLayout?: WorkspaceLayoutGetter;
  readonly openPanel?: OpenPluginPanel;
  readonly navigation: PluginSidebarViewProps["navigation"];
  readonly dismiss: () => void;
}): boolean {
  const {
    parent,
    item,
    placement,
    ownHost,
    workspaceRef,
    activeWorkspaceKey,
    workspaceLayout,
    openPanel,
    navigation,
    dismiss,
  } = input;
  if (!canOpenBackgroundWorkTab(workspaceLayout, openPanel, ownHost, parent, workspaceRef) || !workspaceRef) {
    return false;
  }
  backgroundWorkStore.selectItem(parent.hostId, parent.id, item);

  if (workspaceLayout) {
    try {
      const switchingWorkspace = activeWorkspaceKey !== workspaceRef.key;
      if (switchingWorkspace) {
        navigation.openWorkspace(workspaceRef);
      }
      const layout = workspaceLayout(workspaceRef.id);
      const openOpts = placement ? { placement } : undefined;
      let opened: { readonly tabId: string; readonly paneId: string | null };
      try {
        opened = layout.open(
          {
            panelId: BACKGROUND_WORK_PANEL_ID,
            params: { agentId: parent.id, itemId: item.id },
          },
          openOpts,
        );
      } catch {
        // Older Paseo 0.19 hosts without panel `params` schema may reject extra keys; retry with `{ agentId }`.
        opened = layout.open(
          {
            panelId: BACKGROUND_WORK_PANEL_ID,
            params: { agentId: parent.id },
          },
          openOpts,
        );
      }
      if (opened?.tabId) {
        backgroundWorkStore.bindTabItem(parent.hostId, opened.tabId, parent.id, item.id);
      }
      if (!switchingWorkspace) {
        dismiss();
      }
      return true;
    } catch {
      // Fall through to legacy `openPanel` when available.
    }
  }

  if (openPanel && !placement) {
    try {
      openPanel(BACKGROUND_WORK_PANEL_ID, { workspaceId: workspaceRef.id, agentId: parent.id });
      dismiss();
      return true;
    } catch {
      return false;
    }
  }

  return false;
}
