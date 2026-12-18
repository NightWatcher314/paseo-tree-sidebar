import { useRef, useState } from "react";
import type { AgentRef, WorkspaceRef } from "@getpaseo/plugin/client";
import type { AgentStatusEntry } from "../../shared/session-status";
import type { ArchiveTarget } from "../archive";
import type { KeyedStore } from "../keyed-store";
import type { WorkspaceTerminals } from "../terminal-index";
import type { ArchiveNavigation } from "./archive-navigation";
import type { BrowserLookup } from "./live-workspaces";
import type { WorkspaceTabs } from "./workspace-tabs";

export interface ArchiveSnapshot {
  navigation: ArchiveNavigation;
  lookup: BrowserLookup;
  readWorkspaceTabs(ref: WorkspaceRef): WorkspaceTabs | undefined;
  terminals: KeyedStore<WorkspaceTerminals>;
  activeWorkspaceKey: string | null;
  workspaceRefs: ReadonlyMap<string, WorkspaceRef>;
  agentRefs: ReadonlyMap<string, AgentRef>;
  agentWorkspace: ReadonlyMap<string, string>;
  agentStatus: ReadonlyMap<string, AgentStatusEntry>;
  native: ReadonlyMap<string, string>;
  legacyPins: KeyedStore<boolean>;
  archiveBranches: ReadonlyMap<string, { hasActiveDescendants: boolean }>;
  backgroundWorkMap: ReadonlyMap<string, number>;
  inactiveKeys(): ReadonlySet<string>;
}

export type ArchiveImpact = {
  blocked: "changed" | "modified" | "protected" | "pinned" | "unknown" | "covered" | null;
  tabs: number;
  terminals: number;
  browser: "active" | "unknown" | "none";
  chats: number;
};

export type ArchiveReview = ReadonlyMap<string, ArchiveImpact>;
export interface ArchiveGuard {
  navigation: ArchiveNavigation;
  inspect(targets: readonly ArchiveTarget[], inactive: boolean): Promise<ArchiveReview>;
  /** Synchronous recheck for each item after waiting for earlier batch requests. */
  current(target: ArchiveTarget, approved: ArchiveImpact, inactive: boolean): boolean;
}

function snapshotImpact(snapshot: ArchiveSnapshot, target: ArchiveTarget,
  browser: ArchiveImpact["browser"], inactive: boolean, eligible?: ReadonlySet<string>): ArchiveImpact {
  const key = target.ref.key;
  const result: ArchiveImpact = { blocked: null, tabs: 0, terminals: 0, browser, chats: 0 };
  if (target.kind === "agent") {
    if (!snapshot.agentRefs.has(key) || snapshot.agentStatus.get(key)?.activeTurn ||
        snapshot.archiveBranches.get(key)?.hasActiveDescendants || inactive) result.blocked = "changed";
    return result;
  }
  const ref = snapshot.workspaceRefs.get(key);
  if (!ref || snapshot.native.get(key) === "running" || (inactive && (!eligible?.has(key) || snapshot.activeWorkspaceKey === key))) {
    result.blocked = "changed";
    return result;
  }
  const tabs = snapshot.readWorkspaceTabs(ref);
  result.tabs = tabs?.items.length ?? 0;
  const bucket = snapshot.terminals.get(key);
  result.terminals = bucket ? bucket.terminals.length + bucket.scripts.length : 0;
  if (tabs?.items.some(tab => tab.modified)) result.blocked = "modified";
  else if (inactive && snapshot.legacyPins.get(key)) result.blocked = "pinned";
  else if (inactive && (result.tabs || result.terminals || browser === "active")) result.blocked = "protected";
  else if (inactive && browser === "unknown") result.blocked = "unknown";
  return result;
}

/** Preserve chat archives as a separate scope. If its workspace is also selected, archive
 * only the workspace so native undo restores the original chat membership. */
export function reviewTargets(snapshot: ArchiveSnapshot, targets: readonly ArchiveTarget[], inactive: boolean,
  live: ReadonlyMap<string, ReadonlySet<string> | null>): ArchiveReview {
  const impacts = new Map<string, ArchiveImpact>();
  const whole = new Map<string, ArchiveImpact>();
  const eligible = inactive ? snapshot.inactiveKeys() : undefined;
  for (const target of targets) {
    const { key, id, hostId } = target.ref;
    const ids = live.get(hostId);
    const browser = target.kind === "agent" ? "none" : !ids ? "unknown" : ids.has(id) ? "active" : "none";
    const impact = snapshotImpact(snapshot, target, browser, inactive, eligible);
    impacts.set(key, impact);
    if (target.kind === "workspace") whole.set(key, impact);
  }
  if (whole.size) for (const [agent, owner] of snapshot.agentWorkspace) {
    const impact = whole.get(owner);
    if (!impact) continue;
    impact.chats++;
    if (snapshot.agentStatus.get(agent)?.activeTurn || (inactive && snapshot.backgroundWorkMap.has(agent))) {
      impact.blocked = "changed";
    }
    const child = impacts.get(agent);
    if (child) child.blocked = "covered";
  }
  return impacts;
}

export function confirmImpact(previous: ArchiveImpact | undefined, next: ArchiveImpact | undefined): boolean {
  return !!previous && !!next && !previous.blocked && !next.blocked && next.chats <= previous.chats &&
    next.tabs <= previous.tabs && next.terminals <= previous.terminals &&
    (next.browser === "none" || next.browser === previous.browser || previous.browser === "unknown");
}

/** One stable controller for the sidebar. Typing, status and layout changes must not
 * invalidate every row or overwrite the snapshot a user just read. */
export function useArchiveGuard(snapshot: ArchiveSnapshot): ArchiveGuard {
  const ref = useRef(snapshot);
  ref.current = snapshot;
  const [guard] = useState<ArchiveGuard>(() => ({
    navigation: snapshot.navigation,
    async inspect(targets, inactive) {
      const hosts = new Map<string, string[]>();
      for (const target of targets) {
        if (target.kind !== "workspace") continue;
        const { hostId, id } = target.ref;
        const ids = hosts.get(hostId) ?? [];
        ids.push(id);
        hosts.set(hostId, ids);
      }
      const live = new Map<string, ReadonlySet<string> | null>();
      await Promise.all([...hosts].map(async ([host, ids]) => { live.set(host, await ref.current.lookup(host, ids)); }));
      return reviewTargets(ref.current, targets, inactive, live);
    },
    current(target, approved, inactive) {
      const current = ref.current;
      const next = snapshotImpact(current, target, approved.browser, inactive, inactive ? current.inactiveKeys() : undefined);
      if (target.kind === "workspace") {
        for (const [agent, owner] of current.agentWorkspace) if (owner === target.ref.key) {
          if (current.agentStatus.get(agent)?.activeTurn || (inactive && current.backgroundWorkMap.has(agent))) return false;
          next.chats++;
        }
      }
      return confirmImpact(approved, next);
    },
  }));
  return guard;
}
