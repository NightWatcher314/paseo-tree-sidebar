// Paseo 0.21+ workspace layout helpers for opening and tracking `paseo/subagent` and
// `tree-sidebar/background-work` tabs via `client.workspaceLayout(workspaceId)`.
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
  readonly title?: string;
  readonly modified?: boolean;
  readonly params: Readonly<Record<string, string | number | undefined>>;
}

export interface WorkspaceLayoutState {
  readonly focusedTabId: string | null;
  readonly tabs: readonly WorkspaceLayoutTab[];
  readonly panes?: readonly { readonly id: string; readonly kind: "main" | "explorer"; readonly activeTabId: string | null }[];
  readonly explorer?: { readonly visible: boolean };
}

export interface WorkspaceLayoutHandle {
  open(
    target: { readonly panelId: string; readonly params?: Readonly<Record<string, string | number | undefined>> },
    options?: { readonly placement?: WorkspaceTabPlacement; readonly intent?: "reveal" | "background" | "new" },
  ): { readonly tabId: string; readonly paneId: string | null };
  focus?(tabId: string): void;
  close?(tabId: string): void;
  readonly explorer?: { hide(): void; show(): void };
  get(): WorkspaceLayoutState;
  subscribe(listener: () => void): () => void;
}

export type WorkspaceLayoutGetter = (workspaceId: string) => WorkspaceLayoutHandle;

export type OpenPluginSettings = (id: string) => void;

export const WorkspaceLayoutContext = createContext<WorkspaceLayoutGetter | undefined>(undefined);
export const SidebarViewContext = createContext<PluginSidebarViewController | undefined>(undefined);
export const OpenSettingsContext = createContext<OpenPluginSettings | undefined>(undefined);

export function useOptionalWorkspaceLayout(override?: WorkspaceLayoutGetter): WorkspaceLayoutGetter | undefined {
  const fromContext = useContext(WorkspaceLayoutContext);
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

/** Distinguish a known non-chat tab from an unavailable layout. */
export function readSidebarFocus(state: WorkspaceLayoutState, hostId: string): string | null {
  const tab = state.tabs.find((entry) => entry.id === state.focusedTabId);
  if (!tab) return null;
  if (tab.panelId === "paseo/agent" && typeof tab.params.agentId === "string") {
    return "chat:" + JSON.stringify([hostId, tab.params.agentId]);
  }
  if (tab.panelId === "paseo/terminal" && typeof tab.params.terminalId === "string") {
    return "terminal:" + tab.params.terminalId;
  }
  return readFocusedRunningTabKey(state, hostId) ?? "workspace";
}

export function focusedChatKey(focus: string | null, fallback: string | null): string | null {
  if (focus === null) return fallback;
  return focus.startsWith("chat:") ? focus.slice(5) : null;
}

/**
 * Share the active layout subscription with the per-workspace tab index. The primitive
 * focus key keeps unrelated tab updates out of the sidebar's render path.
 */
export function useSidebarFocus(
  workspaceLayout: WorkspaceLayoutGetter | undefined,
  activeWorkspace: WorkspaceRef | null,
  ownHost: string | null,
  onLayoutChange?: (key: string, state: WorkspaceLayoutState) => void,
): string | null {
  const activeOnOwnHost =
    Boolean(workspaceLayout && activeWorkspace && ownHost && activeWorkspace.hostId === ownHost);
  const workspaceId = activeOnOwnHost && activeWorkspace ? activeWorkspace.id : null;
  const workspaceKey = activeWorkspace?.key;
  const subscribe = useCallback(
    (listener: () => void) => {
      if (!workspaceLayout || !workspaceId || !workspaceKey) return subscribeNever();
      let unsubLayout = subscribeNever();
      try {
        const layout = workspaceLayout(workspaceId);
        const publish = () => {
          if (!onLayoutChange || typeof layout.focus !== "function" || typeof layout.close !== "function") return;
          try {
            onLayoutChange(workspaceKey, layout.get());
          } catch { /* A layout can disappear while its workspace is closing. */ }
        };
        unsubLayout = layout.subscribe(() => {
          publish();
          listener();
        });
        publish();
      } catch {
        unsubLayout();
        unsubLayout = subscribeNever();
      }
      const unsubBg = backgroundWorkStore.subscribe(listener);
      return () => {
        unsubLayout();
        unsubBg();
      };
    },
    [workspaceLayout, workspaceId, workspaceKey, onLayoutChange],
  );
  const getSnapshot = useCallback((): string | null => {
    if (!workspaceLayout || !workspaceId || !ownHost) return null;
    try {
      return readSidebarFocus(workspaceLayout(workspaceId).get(), ownHost);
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
  const raw = useSidebarFocus(workspaceLayout, activeWorkspace, ownHost);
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
 * `tree-sidebar/background-work` agent panel tab on `ownHost` via `workspaceLayout`.
 * Returns false when the target lives on another host.
 */
export function openBackgroundWorkTab(input: {
  readonly parent: AgentRef;
  readonly item: BackgroundWorkItem;
  readonly placement?: WorkspaceTabPlacement;
  readonly ownHost: string | null;
  readonly workspaceRef: WorkspaceRef | null;
  readonly activeWorkspaceKey: string | null;
  readonly workspaceLayout?: WorkspaceLayoutGetter;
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
    navigation,
    dismiss,
  } = input;
  if (!canOpenBackgroundWorkTab(workspaceLayout, ownHost, parent, workspaceRef) || !workspaceLayout || !workspaceRef) {
    return false;
  }
  backgroundWorkStore.selectItem(parent.hostId, parent.id, item);

  try {
    const switchingWorkspace = activeWorkspaceKey !== workspaceRef.key;
    if (switchingWorkspace) {
      navigation.openWorkspace(workspaceRef);
    }
    const opened = workspaceLayout(workspaceRef.id).open(
      {
        panelId: BACKGROUND_WORK_PANEL_ID,
        params: { agentId: parent.id, itemId: item.id },
      },
      placement ? { placement } : undefined,
    );
    if (opened?.tabId) {
      backgroundWorkStore.bindTabItem(parent.hostId, opened.tabId, parent.id, item.id);
    }
    if (!switchingWorkspace) {
      dismiss();
    }
    return true;
  } catch {
    return false;
  }
}
