import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useRpc, useSettings, useTranslation } from "@getpaseo/plugin/client";
import { useToast } from "@getpaseo/plugin/client/ui";
import {
  DEFAULT_SIDEBAR_SETTINGS,
  sameSidebarSettings,
  sidebarSettings,
  type SidebarSettings,
} from "../../shared/sidebar-settings";
import {
  EMPTY_COLLAPSE_STATE,
  applySidebarAction,
  changeSidebarState,
  getSidebarState,
  isNodeExplicitlyOpen,
  isProjectExplicitlyOpen,
  isProjectPinned as isProjectPinnedIn,
  type SidebarAction,
  type SidebarCollapseState,
  isGroupOpen as isGroupOpenIn,
} from "../../shared/sidebar-state";
import type { SidebarFilter } from "../../shared/sidebar-logic";
import type { PinGroup, PinGroupAction } from "../../shared/pin-groups";
import { extText } from "./ext-strings";
import { markToggle } from "../tree/reveal";

const STATE_KEY = ["tree-sidebar", "sidebarState", 1] as const;

export interface PatchSettingOptions {
  readonly debounceMs?: number;
  /** A sort draft may already have been committed independently. */
  readonly failureMessage?: string;
}

export function useSidebarSettingsValues(): {
  settings: SidebarSettings;
  saving: boolean;
  ready: boolean;
  patchMany: (values: Partial<SidebarSettings>, options?: PatchSettingOptions) => Promise<boolean>;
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
  const queuedFailure = useRef<string | undefined>(undefined);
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
    const failure = queuedFailure.current;
    queuedFailure.current = undefined;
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
      currentToast.error(queuedFailure.current ?? failure ?? currentT("saveFailed"));
      queuedFailure.current = undefined;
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

  // A placement such as “both places” changes two coupled settings. Save a single revision.
  const patchMany = useCallback(
    async (values: Partial<SidebarSettings>, options?: PatchSettingOptions): Promise<boolean> => {
      const { revision: currentRev, remoteSettings: currentRemote } = latestRef.current;
      if (currentRev === null) {
        if (options?.failureMessage) latestRef.current.toast.error(options.failureMessage);
        return false;
      }
      const base = draftRef.current ?? currentRemote;
      const next = { ...base, ...values };
      if (sameSidebarSettings(next, base)) return true;
      draftRef.current = next;
      setDraft(next);
      queuedRef.current = next;
      if (options?.failureMessage) queuedFailure.current = options.failureMessage;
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

  const patch = useCallback(
    <K extends keyof SidebarSettings>(key: K, value: SidebarSettings[K], options?: PatchSettingOptions) =>
      patchMany({ [key]: value } as Pick<SidebarSettings, K>, options),
    [patchMany],
  );

  const reset = useCallback(async (): Promise<boolean> => {
    clearTimer();
    epochRef.current += 1;
    queuedRef.current = null;
    queuedFailure.current = undefined;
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
    patchMany,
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
  /** Workspace pins carry the sidebar or project scope. Agent refs stay in their workspace. */
  setPins(keys: readonly string[], pinned: boolean): void;
  setMainChat(workspaceKey: string, agentKey: string | null): void;
  setWorkspaceNesting(workspaceKey: string, nested: boolean): void;
  /** `after` refers to the displayed order. `visibleOrder` lists the loose top pins as shown. */
  movePin(key: string, neighbor: string, after: boolean, visibleOrder?: readonly string[]): void;
  editPinGroups(action: PinGroupAction): void;
  /** Project pins use the project order key. They never change the manual project order. */
  isProjectPinned(projectKey: string): boolean;
  toggleProjectPin(projectKey: string): void;
  moveProjectPin(key: string, neighbor: string, after: boolean): void;
  setProjectPins(keys: readonly string[]): void;
  /** Host pins use server ids, stored and shown in the same order. */
  toggleHostPin(hostId: string): void;
  moveHostPin(hostId: string, neighbor: string, after: boolean): void;
  setHostPins(hostIds: readonly string[]): void;
  /** Order editor commits. Level pins and top pins are listed oldest first. */
  setLevelPins(keys: readonly string[]): void;
  setTopPinOrder(keys: readonly string[]): void;
  setPinGroups(groups: readonly PinGroup[]): void;
}

/** A new search starts expanded. Only explicit pin actions go back to the saved controller. */
export function useSearchCollapse(base: SidebarCollapseController, filter: SidebarFilter | null): SidebarCollapseController {
  const [local, setLocal] = useState<{ filter: SidebarFilter; folds: SidebarCollapseState } | null>(null);
  return useMemo(() => {
    if (!filter) return base;
    const folds = local?.filter === filter ? local.folds : EMPTY_COLLAPSE_STATE;
    const change = (action: SidebarAction) => {
      markToggle();
      setLocal((prev) => ({
        filter, folds: applySidebarAction(prev?.filter === filter ? prev.folds : EMPTY_COLLAPSE_STATE, action),
      }));
    };
    return {
      ...base,
      state: { ...base.state, collapsedProjects: folds.collapsedProjects, expandedNodes: folds.expandedNodes,
        collapsedNodes: folds.collapsedNodes },
      isProjectOpen: (key) => isProjectExplicitlyOpen(key, folds),
      isNodeOpen: (key, hasChildren) => isNodeExplicitlyOpen(key, hasChildren, folds, false),
      isGroupOpen: (key) => isGroupOpenIn(key, folds),
      toggleProject: (key) => change({ type: "toggle-project", key }),
      setProjectsCollapsed: (keys, collapsed) => change({ type: "set-projects", keys: [...keys], collapsed }),
      toggleNode: (key, hasChildren) => change({ type: "toggle-node", key, hasChildren, defaultClosed: false }),
      setNodeOpen: (key, open) => change({ type: "set-node", key, open, defaultClosed: false }),
      toggleGroup: (key) => change({ type: "toggle-group", key }),
    };
  }, [base, local, filter]);
}

export function useSidebarCollapse(defaultCollapseSubagents: boolean, agentWorkspace?: ReadonlyMap<string, string>): SidebarCollapseController {
  const get = useRpc(getSidebarState);
  const change = useRpc(changeSidebarState);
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

  // Publish gestures immediately. Serialize their RPCs, rebasing the remaining optimistic
  // changes on each server response so a failed save cannot undo a later click.
  const pending = useRef<SidebarAction[]>([]);
  const latest = useRef({ get, change, toast, t, queryClient });
  latest.current = { get, change, toast, t, queryClient };
  const commit = useCallback((action: SidebarAction) => {
    const queue = pending.current;
    const { queryClient } = latest.current;
    const previous = queryClient.getQueryData<SidebarCollapseState>(STATE_KEY) ?? EMPTY_COLLAPSE_STATE;
    queue.push(action);
    queryClient.setQueryData(STATE_KEY, applySidebarAction(previous, action));
    if (queue.length > 1) return;

    async function flush() {
      let confirmed = previous;
      while (queue.length) {
        try {
          confirmed = await latest.current.change(queue[0]!);
        } catch {
          const { toast, t, get } = latest.current;
          toast.error(t("stateSaveFailed"));
          // The daemon may have committed even when its response was lost. Never repeat a toggle.
          confirmed = await get({}).catch(() => confirmed);
        }
        queue.shift();
        queryClient.setQueryData(STATE_KEY, queue.reduce(applySidebarAction, confirmed));
      }
    }
    void flush();
  }, []);

  // Resolve older pins once their host has loaded. A failed save must not loop.
  const attempted = useRef(new Set<string>());
  useEffect(() => {
    if (!agentWorkspace) return;
    const entries: [string, string][] = [];
    for (const key of current.topPins) {
      const owner = agentWorkspace.get(key);
      if (owner && !attempted.current.has(key)) {
        entries.push([key, owner]);
        attempted.current.add(key);
      }
    }
    if (entries.length) commit({ type: "resolve-pins", entries });
  }, [current.topPins, agentWorkspace, commit]);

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
      commit({ type: "toggle-project", key: projectStableKey });
    },
    [commit],
  );

  const setProjectsCollapsed = useCallback(
    (projectStableKeys: readonly string[], collapsed: boolean) => {
      markToggle();
      commit({ type: "set-projects", keys: [...projectStableKeys], collapsed });
    },
    [commit],
  );

  const toggleNode = useCallback(
    (nodeKey: string, hasChildren: boolean) => {
      markToggle();
      commit({ type: "toggle-node", key: nodeKey, hasChildren, defaultClosed: defaultCollapseSubagents });
    },
    [commit, defaultCollapseSubagents],
  );

  const setNodeOpen = useCallback(
    (nodeKey: string, open: boolean) => {
      markToggle();
      commit({ type: "set-node", key: nodeKey, open, defaultClosed: defaultCollapseSubagents });
    },
    [commit, defaultCollapseSubagents],
  );

  const isGroupOpen = useCallback((key: string) => isGroupOpenIn(key, current), [current]);
  const toggleGroup = useCallback((key: string) => {
    markToggle();
    commit({ type: "toggle-group", key });
  }, [commit]);
  const setPins = useCallback(
    (keys: readonly string[], pinned: boolean) => commit({ type: "set-pins", keys: [...keys], pinned }),
    [commit],
  );

  const setMainChat = useCallback(
    (workspaceKey: string, agentKey: string | null) => commit({ type: "set-main-chat", workspaceKey, agentKey }),
    [commit],
  );
  const setWorkspaceNesting = useCallback(
    (workspaceKey: string, nested: boolean) => commit({ type: "set-workspace-nesting", workspaceKey, nested }),
    [commit],
  );
  const movePin = useCallback(
    (key: string, neighbor: string, after: boolean, visibleOrder?: readonly string[]) =>
      commit({ type: "move-scoped-pin", key, neighbor, after, ...(visibleOrder ? { visibleOrder: [...visibleOrder] } : {}) }),
    [commit],
  );
  const editPinGroups = useCallback((action: PinGroupAction) => {
    if (action.type === "toggle") markToggle();
    commit({ type: "pin-group", action });
  }, [commit]);

  const isProjectPinned = useCallback((key: string) => isProjectPinnedIn(current, key), [current]);
  const toggleProjectPin = useCallback((key: string) => commit({ type: "toggle-project-pin", key }), [commit]);
  const moveProjectPin = useCallback(
    (key: string, neighbor: string, after: boolean) => commit({ type: "move-project-pin", key, neighbor, after }),
    [commit],
  );
  const setProjectPins = useCallback(
    (keys: readonly string[]) => commit({ type: "set-project-pins", keys: [...keys] }),
    [commit],
  );

  const toggleHostPin = useCallback((hostId: string) => commit({ type: "toggle-host-pin", hostId }), [commit]);
  const moveHostPin = useCallback(
    (hostId: string, neighbor: string, after: boolean) => commit({ type: "move-host-pin", hostId, neighbor, after }),
    [commit],
  );
  const setHostPins = useCallback((hostIds: readonly string[]) => commit({ type: "set-host-pins", hostIds: [...hostIds] }), [commit]);
  const setLevelPins = useCallback((keys: readonly string[]) => commit({ type: "set-level-pins", keys: [...keys] }), [commit]);
  const setTopPinOrder = useCallback((keys: readonly string[]) => commit({ type: "set-top-pin-order", keys: [...keys] }), [commit]);
  const setPinGroups = useCallback(
    (groups: readonly PinGroup[]) => commit({ type: "set-pin-groups", groups: groups.map((group) => ({ ...group, keys: [...group.keys] })) }),
    [commit],
  );

  return useMemo(
    () => ({ state: current, isProjectOpen, isNodeOpen, toggleProject, setProjectsCollapsed, toggleNode, setNodeOpen, isGroupOpen, toggleGroup, setPins, setMainChat, movePin, editPinGroups,
      setWorkspaceNesting, isProjectPinned, toggleProjectPin, moveProjectPin, setProjectPins, toggleHostPin, moveHostPin, setHostPins, setLevelPins, setTopPinOrder, setPinGroups }),
    [current, isProjectOpen, isNodeOpen, toggleProject, setProjectsCollapsed, toggleNode, setNodeOpen, isGroupOpen, toggleGroup, setPins, setMainChat, movePin, editPinGroups,
      setWorkspaceNesting, isProjectPinned, toggleProjectPin, moveProjectPin, setProjectPins, toggleHostPin, moveHostPin, setHostPins, setLevelPins, setTopPinOrder, setPinGroups],
  );
}
