// The git worktree and branch of session folders, asked of the plugin's own daemon. Shared by the
// Tree Sidebar tree and the badge it adds to Paseo's own sidebar rows (worktree-badge-item.tsx).
//
// Paseo's workspace snapshot already has the branch and whether a workspace is a worktree. It has
// no linked worktree path, no default branch and no detached HEAD, and nothing at all per agent
// folder, so the badge still needs this lookup; the branch-only fallback uses the snapshot.
import { memo, useEffect, useMemo, useRef, useState } from "react";
import { keepPreviousData, useQuery, useQueryClient } from "@tanstack/react-query";
import { useRpc, useWorkspaces } from "@getpaseo/plugin/client";
import { MAX_WORKTREE_CWDS, projectWorktrees, worktreeKey, type WorktreeInfo } from "../shared/project-rpc";
import { sameGitWorktree, shareUnchanged } from "../shared/sidebar-perf";
import type { MutableKeyedStore } from "./keyed-store";
import { OWN_HOST_KEY, useOwnHost } from "./own-host";

export type GitWorktree = Extract<WorktreeInfo, { kind: "git" }>;

const WORKTREE_REFRESH_MS = 60_000;
export const EVENT_WORKTREE_THROTTLE_MS = 1_500;
const NO_WORKTREES: ReadonlyMap<string, GitWorktree> = new Map();

/**
 * Merges a targeted subset of freshly queried `cwds` into an existing worktree map, preserving the
 * previous map (and any unchanged entry references) when nothing on disk changed.
 */
export function mergeWorktreeUpdates(
  previous: ReadonlyMap<string, GitWorktree>,
  hostId: string,
  queriedCwds: readonly string[],
  updates: Readonly<Record<string, WorktreeInfo>>,
): ReadonlyMap<string, GitWorktree> {
  const next = new Map(previous);
  for (const cwd of queriedCwds) {
    const key = worktreeKey(hostId, cwd);
    const info = updates[cwd];
    if (info && info.kind === "git") next.set(key, info);
    else if (info) next.delete(key);
  }
  return shareUnchanged(previous, next, sameGitWorktree);
}

/**
 * Picks which `watchCwds` are due for an event-driven refresh given `knownCwds` and per-cwd
 * timestamps, recording `now` for each chosen path.
 */
export function dueWatchCwds(
  watchCwds: readonly string[],
  knownCwds: ReadonlySet<string>,
  lastRefreshedAt: Map<string, number>,
  now: number,
  throttleMs = EVENT_WORKTREE_THROTTLE_MS,
): string[] {
  const due: string[] = [];
  const seen = new Set<string>();
  for (const cwd of watchCwds) {
    if (!cwd || seen.has(cwd) || !knownCwds.has(cwd)) continue;
    seen.add(cwd);
    const prev = lastRefreshedAt.get(cwd) ?? -Infinity;
    if (now - prev < throttleMs) continue;
    lastRefreshedAt.set(cwd, now);
    due.push(cwd);
  }
  return due;
}

/**
 * Queries git worktree metadata for a caller-supplied sorted `cwds` list without registering any
 * extra `useAgents`/`useWorkspaces` collection subscriptions.
 */
export function useWorktreesFromCwds(options: {
  readonly cwds: readonly string[];
  readonly enabled?: boolean;
  readonly ownHost: string | null;
  readonly watchCwds?: readonly string[];
}): ReadonlyMap<string, GitWorktree> {
  const enabled = options.enabled ?? true;
  const cwds = options.cwds;
  const watchCwds = options.watchCwds;
  const fetchWorktrees = useRpc(projectWorktrees);
  const queryClient = useQueryClient();
  const ownHost = options.ownHost;

  const cwdsSet = useMemo(() => new Set(cwds), [cwds]);
  const cwdsKey = cwds.join("\n");
  const queryKey = useMemo(() => ["tree-sidebar", "worktrees", ownHost, cwdsKey] as const, [ownHost, cwdsKey]);
  const last = useRef<{ host: string | null; map: ReadonlyMap<string, GitWorktree> }>({ host: null, map: NO_WORKTREES });
  const query = useQuery({
    queryKey,
    queryFn: async () => {
      const found = new Map<string, GitWorktree>();
      if (ownHost === null) return found;
      for (let i = 0; i < cwds.length; i += MAX_WORKTREE_CWDS) {
        const { hostId, worktrees } = await fetchWorktrees({ cwds: cwds.slice(i, i + MAX_WORKTREE_CWDS) });
        // Another daemon answers now (the sidebar was moved to another host, or ownHost was only
        // a guess): its folders are not ownHost's. Learn its name; the next round asks its own sessions.
        if (hostId !== null && hostId !== ownHost) {
          queryClient.setQueryData(OWN_HOST_KEY, hostId);
          return new Map<string, GitWorktree>();
        }
        for (const [cwd, info] of Object.entries(worktrees)) {
          if (info.kind === "git") found.set(worktreeKey(ownHost, cwd), info);
        }
      }
      const prev = last.current.host === ownHost ? last.current.map : NO_WORKTREES;
      return shareUnchanged(prev, found, sameGitWorktree);
    },
    enabled: enabled && ownHost !== null && cwds.length > 0,
    staleTime: WORKTREE_REFRESH_MS,
    refetchInterval: WORKTREE_REFRESH_MS,
    refetchIntervalInBackground: false,
    placeholderData: keepPreviousData,
    retry: 1,
  });

  const lastRefreshedAt = useRef(new Map<string, number>());
  const queryLoaded = query.data !== undefined && !query.isPlaceholderData;
  useEffect(() => {
    if (!enabled || ownHost === null || !queryLoaded || !watchCwds || watchCwds.length === 0) return;
    const due = dueWatchCwds(watchCwds, cwdsSet, lastRefreshedAt.current, Date.now());
    if (due.length === 0) return;
    let cancelled = false;
    void (async () => {
      for (let i = 0; i < due.length; i += MAX_WORKTREE_CWDS) {
        const batch = due.slice(i, i + MAX_WORKTREE_CWDS);
        try {
          const { hostId, worktrees } = await fetchWorktrees({ cwds: batch, fresh: true });
          if (cancelled) return;
          if (hostId !== null && hostId !== ownHost) {
            queryClient.setQueryData(OWN_HOST_KEY, hostId);
            return;
          }
          queryClient.setQueryData<ReadonlyMap<string, GitWorktree>>(queryKey, (prev) =>
            mergeWorktreeUpdates(prev ?? last.current.map, ownHost, batch, worktrees),
          );
        } catch {
          // Keep the last known badges on transient RPC failure.
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [enabled, ownHost, queryLoaded, watchCwds, cwdsSet, fetchWorktrees, queryClient, queryKey]);

  // A failed refresh (or a server without project.worktrees) keeps the last answer, or none: the
  // rows lose their badge at worst and the sidebar is unaffected. An answer is only kept for the
  // host it was asked of: when the host becomes unknown or changes, the badges go rather than freeze.
  if (last.current.host !== ownHost) last.current = { host: ownHost, map: NO_WORKTREES };
  if (ownHost !== null && query.data && query.isPlaceholderData === false) {
    last.current = { host: ownHost, map: shareUnchanged(last.current.map, query.data, sameGitWorktree) };
  }
  return last.current.map;
}

/**
 * Headless bridge that isolates the 60s worktree TanStack Query polling from `NestedSidebar`.
 * Writes directly into `store` (notifying only rows whose worktree changed) and calls `onChange`
 * only when the worktree map reference itself changes (never on no-op `isFetching` ticks).
 */
export const WorktreeBridge = memo(function WorktreeBridge({
  enabled,
  cwds,
  ownHost,
  activeAgent, activeWorkspace, entityCwds, activeTurns,
  store,
  onChange,
}: {
  enabled: boolean;
  cwds: readonly string[];
  ownHost: string | null;
  activeAgent: string | null;
  activeWorkspace: string | null;
  entityCwds: ReadonlyMap<string, string>;
  activeTurns: ReadonlySet<string>;
  store: MutableKeyedStore<GitWorktree>;
  onChange?: (worktrees: ReadonlyMap<string, GitWorktree>) => void;
}) {
  // A completed turn can change the branch without changing the active directory.
  // Keep that refresh local to the bridge, even for consecutive turns in the same folder.
  const previous = useRef(activeTurns);
  const [finished, setFinished] = useState<readonly string[]>([]);
  useEffect(() => {
    const dirs = new Set<string>();
    for (const key of previous.current) {
      if (activeTurns.has(key)) continue;
      const cwd = entityCwds.get(key);
      if (cwd) dirs.add(cwd);
    }
    previous.current = activeTurns;
    if (dirs.size) setFinished([...dirs]);
  }, [activeTurns, entityCwds]);
  const agentDir = activeAgent && entityCwds.get(activeAgent);
  const workspaceDir = activeWorkspace && entityCwds.get(activeWorkspace);
  const watchCwds = useMemo(() => {
    const dirs = new Set<string>();
    if (agentDir) dirs.add(agentDir);
    if (workspaceDir) dirs.add(workspaceDir);
    for (const cwd of finished) dirs.add(cwd);
    return [...dirs];
  }, [agentDir, workspaceDir, finished]);
  const map = useWorktreesFromCwds({ enabled, cwds, ownHost, watchCwds });
  const prevRef = useRef<ReadonlyMap<string, GitWorktree> | null>(null);
  useEffect(() => {
    if (prevRef.current === map) return;
    if (prevRef.current === null && map.size === 0) {
      prevRef.current = map;
      return;
    }
    prevRef.current = map;
    store.setMap(map);
    onChange?.(map);
  }, [map, store, onChange]);
  return null;
});

/** The built-in Paseo sidebar only needs workspace directories, never chat folders. */
export function useWorkspaceWorktrees() {
  const ownHost = useOwnHost();
  const groups = useWorkspaces({
    where: w => ownHost !== null && w.hostId === ownHost && !w.background && !w.archivingAt,
    groupBy: w => w.directory,
  });
  const cwds = useMemo(() => groups.map(group => group.key).filter(Boolean).sort(), [groups]);
  return useWorktreesFromCwds({ cwds, ownHost });
}
