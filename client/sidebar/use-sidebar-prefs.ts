import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useRpc, useSettings, useTranslation } from "@getpaseo/plugin/client";
import { useToast } from "@getpaseo/plugin/client/ui";
import {
  DEFAULT_SIDEBAR_SETTINGS,
  patchSidebarSetting,
  sameSidebarSettings,
  sidebarSettings,
  type SidebarSettings,
} from "../../shared/sidebar-settings";
import {
  EMPTY_COLLAPSE_STATE,
  getSidebarState,
  isNodeExplicitlyOpen,
  isProjectExplicitlyOpen,
  setNodeOpenState,
  setProjectsCollapsed as setProjectsCollapsedIn,
  setSidebarState,
  toggleNodeOpenState,
  toggleProjectCollapsed,
  type SidebarCollapseState,
  isGroupOpen as isGroupOpenIn,
  toggleGroupOpen,
  toggleLevelPin as toggleLevelPinIn,
  setTopPins,
} from "../../shared/sidebar-state";
import { extText } from "./ext-strings";
import { markToggle } from "../tree/reveal";

const STATE_KEY = ["tree-sidebar", "sidebarState", 1] as const;

export interface PatchSettingOptions {
  readonly debounceMs?: number;
}

export function useSidebarSettingsValues(): {
  settings: SidebarSettings;
  saving: boolean;
  ready: boolean;
  patch: <K extends keyof SidebarSettings>(
    key: K,
    value: SidebarSettings[K],
    options?: PatchSettingOptions,
  ) => Promise<boolean>;
  reset: () => Promise<boolean>;
} {
  const state = useSettings(sidebarSettings);
  const toast = useToast();
  const { t } = useTranslation(extText);

  // Paseo's `useSettings()` runs Zod `safeParse()` on every render and returns a fresh `values`
  // object reference even when nothing changed. Stabilize by value so downstream `useMemo`/`Ctx`
  // keep referential identity across unrelated root re-renders.
  const stableRemoteRef = useRef<SidebarSettings>(DEFAULT_SIDEBAR_SETTINGS);
  if (state.status === "ready") {
    if (!sameSidebarSettings(stableRemoteRef.current, state.values)) {
      stableRemoteRef.current = state.values;
    }
  } else if (stableRemoteRef.current !== DEFAULT_SIDEBAR_SETTINGS) {
    stableRemoteRef.current = DEFAULT_SIDEBAR_SETTINGS;
  }
  const remoteSettings = stableRemoteRef.current;
  const revision = state.status === "ready" ? state.revision : null;

  const [draft, setDraft] = useState<SidebarSettings | null>(null);
  const [localSaving, setLocalSaving] = useState(false);

  const draftRef = useRef<SidebarSettings | null>(null);
  const queuedRef = useRef<SidebarSettings | null>(null);
  const inFlightRef = useRef(false);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastSavedRevRef = useRef<string | null>(null);
  const epochRef = useRef(0);
  const mountedRef = useRef(true);
  const latestRef = useRef({ state, revision, remoteSettings, toast, t });
  latestRef.current = { state, revision, remoteSettings, toast, t };

  const clearTimer = useCallback(() => {
    if (timerRef.current !== null) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }
  }, []);

  const flush = useCallback(async (): Promise<boolean> => {
    clearTimer();
    const {
      state: currentState,
      revision: currentRev,
      remoteSettings: currentRemote,
      toast: currentToast,
      t: currentT,
    } = latestRef.current;
    if (currentRev === null) return false;
    if (inFlightRef.current) return true;
    if (lastSavedRevRef.current !== null && currentRev === lastSavedRevRef.current) return true;
    const target = queuedRef.current;
    if (!target) return true;
    if (sameSidebarSettings(target, currentRemote)) {
      queuedRef.current = null;
      draftRef.current = null;
      if (mountedRef.current) setDraft(null);
      return true;
    }
    queuedRef.current = null;
    inFlightRef.current = true;
    if (mountedRef.current) setLocalSaving(true);
    const epoch = epochRef.current;
    let ok = false;
    try {
      ok = await currentState.save(target, currentRev);
    } catch {
      ok = false;
    }
    inFlightRef.current = false;
    if (epoch !== epochRef.current) {
      if (mountedRef.current) setLocalSaving(false);
      return ok;
    }
    if (!ok) {
      queuedRef.current = null;
      lastSavedRevRef.current = null;
      draftRef.current = null;
      if (mountedRef.current) {
        setDraft(null);
        setLocalSaving(false);
      }
      currentToast.error(currentT("saveFailed"));
      return false;
    }
    lastSavedRevRef.current = currentRev;
    if (latestRef.current.revision !== currentRev) {
      lastSavedRevRef.current = null;
      if (queuedRef.current !== null && timerRef.current === null) {
        if (mountedRef.current) setLocalSaving(false);
        return flush();
      }
      if (queuedRef.current === null && timerRef.current === null) {
        draftRef.current = null;
        if (mountedRef.current) setDraft(null);
      }
    }
    if (mountedRef.current) setLocalSaving(false);
    return true;
  }, [clearTimer]);

  useEffect(() => {
    if (revision === null) return;
    if (lastSavedRevRef.current !== null && revision !== lastSavedRevRef.current) {
      lastSavedRevRef.current = null;
      if (queuedRef.current !== null && timerRef.current === null && !inFlightRef.current) {
        void flush();
      } else if (queuedRef.current === null && timerRef.current === null && !inFlightRef.current) {
        draftRef.current = null;
        setDraft(null);
      }
    }
  }, [revision, remoteSettings, flush]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      if (timerRef.current !== null) {
        clearTimeout(timerRef.current);
        timerRef.current = null;
        if (queuedRef.current !== null && !inFlightRef.current && latestRef.current.revision !== null) {
          void flush();
        }
      }
    };
  }, [flush]);

  const patch = useCallback(
    async <K extends keyof SidebarSettings>(
      key: K,
      value: SidebarSettings[K],
      options?: PatchSettingOptions,
    ): Promise<boolean> => {
      const { revision: currentRev, remoteSettings: currentRemote } = latestRef.current;
      if (currentRev === null) return false;
      const base = draftRef.current ?? currentRemote;
      const next = patchSidebarSetting(base, key, value);
      if (sameSidebarSettings(next, base)) return true;
      draftRef.current = next;
      setDraft(next);
      queuedRef.current = next;
      const debounceMs = options?.debounceMs ?? 0;
      if (debounceMs > 0) {
        clearTimer();
        timerRef.current = setTimeout(() => {
          timerRef.current = null;
          void flush();
        }, debounceMs);
        return true;
      }
      return flush();
    },
    [clearTimer, flush],
  );

  const reset = useCallback(async (): Promise<boolean> => {
    clearTimer();
    epochRef.current += 1;
    queuedRef.current = null;
    lastSavedRevRef.current = null;
    const { state: currentState, toast: currentToast, t: currentT } = latestRef.current;
    const ok = await currentState.reset();
    if (ok) {
      draftRef.current = null;
      if (mountedRef.current) setDraft(null);
      currentToast.show(currentT("resetSuccess"), { variant: "success" });
    } else {
      currentToast.error(currentT("saveFailed"));
    }
    return ok;
  }, [clearTimer]);

  return {
    settings: draft ?? remoteSettings,
    saving: state.saving || localSaving,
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
  setProjectsCollapsed(projectStableKeys: readonly string[], collapsed: boolean): void;
  toggleNode(nodeKey: string, hasChildren: boolean): void;
  setNodeOpen(nodeKey: string, open: boolean): void;
  isGroupOpen(key: string): boolean;
  toggleGroup(key: string): void;
  toggleLevelPin(nodeKey: string): void;
  /** Pins agents (by ref key) to the pinned section, or unpins them. */
  setTopPinned(agentKeys: readonly string[], pinned: boolean): void;
}

export function useSidebarCollapse(defaultCollapseSubagents: boolean): SidebarCollapseController {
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
      isNodeExplicitlyOpen(nodeKey, hasChildren, current, defaultCollapseSubagents),
    [current, defaultCollapseSubagents],
  );

  const toggleProject = useCallback(
    (projectStableKey: string) => {
      markToggle();
      commit((prev) => toggleProjectCollapsed(prev, projectStableKey));
    },
    [commit],
  );

  const setProjectsCollapsed = useCallback(
    (projectStableKeys: readonly string[], collapsed: boolean) => {
      markToggle();
      commit((prev) => setProjectsCollapsedIn(prev, projectStableKeys, collapsed));
    },
    [commit],
  );

  const toggleNode = useCallback(
    (nodeKey: string, hasChildren: boolean) => {
      markToggle();
      commit((prev) => toggleNodeOpenState(prev, nodeKey, hasChildren, defaultCollapseSubagents));
    },
    [commit, defaultCollapseSubagents],
  );

  const setNodeOpen = useCallback(
    (nodeKey: string, open: boolean) => {
      markToggle();
      commit((prev) => setNodeOpenState(prev, nodeKey, open, defaultCollapseSubagents));
    },
    [commit, defaultCollapseSubagents],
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
    () => ({ state: current, isProjectOpen, isNodeOpen, toggleProject, setProjectsCollapsed, toggleNode, setNodeOpen, isGroupOpen, toggleGroup, toggleLevelPin, setTopPinned }),
    [current, isProjectOpen, isNodeOpen, toggleProject, setProjectsCollapsed, toggleNode, setNodeOpen, isGroupOpen, toggleGroup, toggleLevelPin, setTopPinned],
  );
}
