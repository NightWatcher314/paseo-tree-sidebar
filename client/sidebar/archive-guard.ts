import { useRef, useState } from "react";
import type { AgentRef, WorkspaceRef } from "@getpaseo/plugin/client";
import type { AgentStatusEntry } from "../../shared/session-status";
import type { ArchiveTarget } from "../archive";
import type { KeyedStore } from "../keyed-store";
import type { WorkspaceTerminals } from "../terminal-index";
import type { ArchiveNavigation } from "./archive-navigation";
import type { WorkspaceTabs } from "./workspace-tabs";

export interface ArchiveSnapshot {
  navigation: ArchiveNavigation;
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
  blocked: "changed" | "modified" | "protected" | "pinned" | "covered" | null;
  tabs: number;
  terminals: number;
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
  inactive: boolean, eligible?: ReadonlySet<string>): ArchiveImpact {
  const key = target.ref.key;
  const result: ArchiveImpact = { blocked: null, tabs: 0, terminals: 0, chats: 0 };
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
  else if (inactive && (result.tabs || result.terminals)) result.blocked = "protected";
  return result;
}

/** Preserve chat archives as a separate scope. If its workspace is also selected, archive
 * only the workspace so native undo restores the original chat membership. */
export function reviewTargets(snapshot: ArchiveSnapshot, targets: readonly ArchiveTarget[], inactive: boolean): ArchiveReview {
  const impacts = new Map<string, ArchiveImpact>();
  const whole = new Map<string, ArchiveImpact>();
  const eligible = inactive ? snapshot.inactiveKeys() : undefined;
  for (const target of targets) {
    const { key } = target.ref;
    const impact = snapshotImpact(snapshot, target, inactive, eligible);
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
    next.tabs <= previous.tabs && next.terminals <= previous.terminals;
}

/** One stable controller for the sidebar. Typing, status and layout changes must not
 * invalidate every row or overwrite the snapshot a user just read. */
export function useArchiveGuard(snapshot: ArchiveSnapshot): ArchiveGuard {
  const ref = useRef(snapshot);
  ref.current = snapshot;
  const [guard] = useState<ArchiveGuard>(() => ({
    navigation: snapshot.navigation,
    async inspect(targets, inactive) {
      return reviewTargets(ref.current, targets, inactive);
    },
    current(target, approved, inactive) {
      const current = ref.current;
      const next = snapshotImpact(current, target, inactive, inactive ? current.inactiveKeys() : undefined);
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
