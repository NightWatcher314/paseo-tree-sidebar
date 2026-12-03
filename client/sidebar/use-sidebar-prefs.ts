import { useCallback, useMemo } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useRpc, useSettings, useTranslation } from "@getpaseo/plugin/client";
import { useToast } from "@getpaseo/plugin/client/ui";
import {
  DEFAULT_SIDEBAR_SETTINGS,
  patchSidebarSetting,
  sidebarSettings,
  type SidebarSettings,
} from "../../shared/sidebar-settings";
import {
  EMPTY_COLLAPSE_STATE,
  getSidebarState,
  isNodeExplicitlyOpen,
  isProjectExplicitlyOpen,
  setNodeOpenState,
  setSidebarState,
  toggleNodeOpenState,
  toggleProjectCollapsed,
  workspaceGroupKey,
  type SidebarCollapseState,
  isGroupOpen as isGroupOpenIn,
  toggleGroupOpen,
  toggleLevelPin as toggleLevelPinIn,
  setTopPins,
} from "../../shared/sidebar-state";
import { extText } from "./ext-strings";
import { markToggle } from "../tree/reveal";

const STATE_KEY = ["tree-sidebar", "sidebarState", 1] as const;

export function useSidebarSettingsValues(): {
  settings: SidebarSettings;
  saving: boolean;
  ready: boolean;
  patch: <K extends keyof SidebarSettings>(key: K, value: SidebarSettings[K]) => Promise<boolean>;
  reset: () => Promise<boolean>;
} {
  const state = useSettings(sidebarSettings);
  const toast = useToast();
  const { t } = useTranslation(extText);

  const settings = state.status === "ready" ? state.values : DEFAULT_SIDEBAR_SETTINGS;
  const revision = state.status === "ready" ? state.revision : null;

  const patch = useCallback(
    async <K extends keyof SidebarSettings>(key: K, value: SidebarSettings[K]): Promise<boolean> => {
      if (revision === null) return false;
      const next = patchSidebarSetting(settings, key, value);
      const ok = await state.save(next, revision);
      if (!ok) toast.error(t("saveFailed"));
      return ok;
    },
    [revision, settings, state, toast, t],
  );

  const reset = useCallback(async (): Promise<boolean> => {
    const ok = await state.reset();
    if (ok) toast.show(t("resetSuccess"), { variant: "success" });
    else toast.error(t("saveFailed"));
    return ok;
  }, [state, toast, t]);

  return {
    settings,
    saving: state.saving,
    ready: state.status === "ready",
    patch,
    reset,
  };
}

export interface SidebarCollapseController {
  readonly state: SidebarCollapseState;
  isProjectOpen(projectStableKey: string): boolean;
  isNodeOpen(nodeKey: string, hasChildren: boolean): boolean;
  toggleProject(projectStableKey: string): void;
  toggleNode(nodeKey: string, hasChildren: boolean): void;
  setNodeOpen(nodeKey: string, open: boolean): void;
  isGroupOpen(key: string): boolean;
  toggleGroup(key: string): void;
  toggleLevelPin(nodeKey: string): void;
  /** Pins agents (by ref key) to the pinned section, or unpins them. */
  setTopPinned(agentKeys: readonly string[], pinned: boolean): void;
}

export function useSidebarCollapse(
  defaultCollapseSubagents: boolean,
  groupedWorkspaces: ReadonlyMap<string, unknown> | null = null,
): SidebarCollapseController {
  const workspaceFold = useCallback((key: string) => groupedWorkspaces?.has(key) ?? false, [groupedWorkspaces]);
  const get = useRpc(getSidebarState);
  const set = useRpc(setSidebarState);
  const queryClient = useQueryClient();
  const toast = useToast();
  const { t } = useTranslation(extText);

  const query = useQuery({
    queryKey: STATE_KEY,
    queryFn: (): Promise<SidebarCollapseState> => get({}),
    staleTime: 30_000,
    retry: 2,
  });

  const current = query.data ?? EMPTY_COLLAPSE_STATE;

  const commit = useCallback(
    (updater: (prev: SidebarCollapseState) => SidebarCollapseState) => {
      const previous = queryClient.getQueryData<SidebarCollapseState>(STATE_KEY) ?? EMPTY_COLLAPSE_STATE;
      const next = updater(previous);
      queryClient.setQueryData<SidebarCollapseState>(STATE_KEY, next);
      set(next).catch(() => {
        queryClient.setQueryData(STATE_KEY, previous);
        toast.error(t("stateSaveFailed"));
      });
    },
    [queryClient, set, toast, t],
  );

  const isProjectOpen = useCallback(
    (projectStableKey: string) => isProjectExplicitlyOpen(projectStableKey, current),
    [current],
  );

  const isNodeOpen = useCallback(
    (nodeKey: string, hasChildren: boolean) =>
      isNodeExplicitlyOpen(workspaceFold(nodeKey) ? workspaceGroupKey(nodeKey) : nodeKey, hasChildren, current, !workspaceFold(nodeKey) && defaultCollapseSubagents),
    [current, defaultCollapseSubagents, workspaceFold],
  );

  const toggleProject = useCallback(
    (projectStableKey: string) => {
      markToggle();
      commit((prev) => toggleProjectCollapsed(prev, projectStableKey));
    },
    [commit],
  );

  const toggleNode = useCallback(
    (nodeKey: string, hasChildren: boolean) => {
      markToggle();
      commit((prev) => toggleNodeOpenState(prev, workspaceFold(nodeKey) ? workspaceGroupKey(nodeKey) : nodeKey, hasChildren, !workspaceFold(nodeKey) && defaultCollapseSubagents));
    },
    [commit, defaultCollapseSubagents, workspaceFold],
  );

  const setNodeOpen = useCallback(
    (nodeKey: string, open: boolean) => {
      markToggle();
      commit((prev) => setNodeOpenState(prev, workspaceFold(nodeKey) ? workspaceGroupKey(nodeKey) : nodeKey, open, !workspaceFold(nodeKey) && defaultCollapseSubagents));
    },
    [commit, defaultCollapseSubagents, workspaceFold],
  );

  const isGroupOpen = useCallback((key: string) => isGroupOpenIn(key, current), [current]);
  const toggleGroup = useCallback((key: string) => {
    markToggle();
    commit((prev) => toggleGroupOpen(prev, key));
  }, [commit]);
  const toggleLevelPin = useCallback((key: string) => commit((prev) => toggleLevelPinIn(prev, key)), [commit]);
  const setTopPinned = useCallback(
    (agentKeys: readonly string[], pinned: boolean) => commit((prev) => setTopPins(prev, agentKeys, pinned)),
    [commit],
  );

  return useMemo(
    () => ({ state: current, isProjectOpen, isNodeOpen, toggleProject, toggleNode, setNodeOpen, isGroupOpen, toggleGroup, toggleLevelPin, setTopPinned }),
    [current, isProjectOpen, isNodeOpen, toggleProject, toggleNode, setNodeOpen, isGroupOpen, toggleGroup, toggleLevelPin, setTopPinned],
  );
}
