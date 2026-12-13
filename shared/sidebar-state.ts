import { z } from "zod";
import { defineRpc } from "@getpaseo/plugin";
import { editGroups, isWorkspacePin, normalizePinGroups, pinGroupActionSchema, pinGroupSchema } from "./pin-groups";

export const MAX_SAVED_NODE_OVERRIDES = 500;

export const SidebarCollapseStateSchema = z.object({
  /** Stable project order keys (host + root) that the user explicitly collapsed. */
  collapsedProjects: z.array(z.string()).default([]),
  /** Tree node keys (workspace/agent ref keys) explicitly opened by the user. */
  expandedNodes: z.array(z.string()).default([]),
  /** Tree node keys explicitly collapsed by the user. */
  collapsedNodes: z.array(z.string()).default([]),
  /** Tree node keys pinned within their own level (first among their siblings), oldest pin first. */
  levelPins: z.array(z.string()).default([]),
  /** Agent ref keys pinned to the pinned section, oldest pin first. */
  topPins: z.array(z.string()).default([]),
  /** Optional so a write from an older client can be distinguished from deleting the last group. */
  pinGroups: z.array(pinGroupSchema).optional().catch(undefined),
  /** Set once the server moved pins saved in agent metadata (before 0.8.2) into `topPins`. */
  agentPinsMigrated: z.boolean().default(false),
});

export type SidebarCollapseState = z.infer<typeof SidebarCollapseStateSchema>;

export const EMPTY_COLLAPSE_STATE: SidebarCollapseState = {
  collapsedProjects: [],
  expandedNodes: [],
  collapsedNodes: [],
  levelPins: [],
  topPins: [],
  agentPinsMigrated: false,
};

export const getSidebarState = defineRpc({
  name: "sidebar.state.get",
  input: z.object({}),
  output: SidebarCollapseStateSchema,
});

export const setSidebarState = defineRpc({
  name: "sidebar.state.set",
  input: SidebarCollapseStateSchema,
  output: SidebarCollapseStateSchema,
});

// Apply each gesture to the daemon's current state. A stale phone can fold a row without
// replacing groups or pins edited on a different client.
const sidebarActionSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("toggle-project"), key: z.string() }),
  z.object({ type: z.literal("set-projects"), keys: z.array(z.string()), collapsed: z.boolean() }),
  z.object({ type: z.literal("toggle-node"), key: z.string(), hasChildren: z.boolean(), defaultClosed: z.boolean() }),
  z.object({ type: z.literal("set-node"), key: z.string(), open: z.boolean(), defaultClosed: z.boolean() }),
  z.object({ type: z.literal("toggle-group"), key: z.string() }),
  z.object({ type: z.literal("toggle-level-pin"), key: z.string() }),
  z.object({ type: z.literal("set-top-pins"), keys: z.array(z.string()), pinned: z.boolean() }),
  z.object({ type: z.literal("pin-group"), action: pinGroupActionSchema }),
]);

export type SidebarAction = z.infer<typeof sidebarActionSchema>;

export const changeSidebarState = defineRpc({
  name: "sidebar.state.change",
  input: sidebarActionSchema,
  output: SidebarCollapseStateSchema,
});

export function applySidebarAction(state: SidebarCollapseState, change: SidebarAction): SidebarCollapseState {
  switch (change.type) {
    case "toggle-project": return toggleProjectCollapsed(state, change.key);
    case "set-projects": return setProjectsCollapsed(state, change.keys, change.collapsed);
    case "toggle-node": return toggleNodeOpenState(state, change.key, change.hasChildren, change.defaultClosed);
    case "set-node": return setNodeOpenState(state, change.key, change.open, change.defaultClosed);
    case "toggle-group": return toggleGroupOpen(state, change.key);
    case "toggle-level-pin": return toggleLevelPin(state, change.key);
    case "set-top-pins": return setTopPins(state, change.keys, change.pinned);
    case "pin-group": {
      const { action } = change;
      const groups = state.pinGroups ?? [];
      const pinGroups = editGroups(groups, action);
      if (pinGroups === groups) return state;
      const key = action.type === "create" || (action.type === "move-pin" && action.groupId !== null) ? action.key : null;
      // Grouping an unpinned session atomically pins it. Reordering never changes the original pin order.
      const topPins = key && !isWorkspacePin(key) && !state.topPins.includes(key) ? [...state.topPins, key] : state.topPins;
      return normalizeCollapseState({ ...state, pinGroups, topPins });
    }
  }
}

function dedupeCap(items: readonly string[], cap: number): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (let i = items.length - 1; i >= 0; i--) {
    const key = items[i];
    if (!key || seen.has(key)) continue;
    seen.add(key);
    out.push(key);
    if (out.length >= cap) break;
  }
  return out.reverse();
}

export function normalizeCollapseState(state: SidebarCollapseState): SidebarCollapseState {
  const expanded = new Set(state.expandedNodes);
  // A key cannot be both expanded and collapsed; collapsed list is filtered against expanded.
  const collapsedNodes = state.collapsedNodes.filter((k) => !expanded.has(k));
  const topPins = dedupeCap(state.topPins ?? [], MAX_SAVED_NODE_OVERRIDES);
  return {
    collapsedProjects: dedupeCap(state.collapsedProjects, MAX_SAVED_NODE_OVERRIDES),
    expandedNodes: dedupeCap(state.expandedNodes, MAX_SAVED_NODE_OVERRIDES),
    collapsedNodes: dedupeCap(collapsedNodes, MAX_SAVED_NODE_OVERRIDES),
    levelPins: dedupeCap(state.levelPins ?? [], MAX_SAVED_NODE_OVERRIDES),
    topPins,
    ...(state.pinGroups ? { pinGroups: normalizePinGroups(state.pinGroups, topPins) } : {}),
    agentPinsMigrated: state.agentPinsMigrated ?? false,
  };
}

/** Pins a row within its level, or unpins it; a new pin goes after the existing ones. */
export function toggleLevelPin(state: SidebarCollapseState, nodeKey: string): SidebarCollapseState {
  const pins = state.levelPins ?? [];
  const levelPins = pins.includes(nodeKey) ? pins.filter((k) => k !== nodeKey) : [...pins, nodeKey];
  return normalizeCollapseState({ ...state, levelPins });
}

/** Pins agents to the pinned section (as the newest pins), or unpins them. */
export function setTopPins(state: SidebarCollapseState, agentKeys: readonly string[], pinned: boolean): SidebarCollapseState {
  const drop = new Set(agentKeys);
  const kept = (state.topPins ?? []).filter((k) => !drop.has(k));
  return normalizeCollapseState({ ...state, topPins: pinned ? [...kept, ...agentKeys] : kept });
}

/**
 * Adds pins found in agent metadata, older than any pin saved here, oldest first, and marks the
 * move done. A later write from a client that has not seen the move cannot undo the mark.
 */
export function mergeMigratedPins(state: SidebarCollapseState, migrated: readonly string[]): SidebarCollapseState {
  return normalizeCollapseState({ ...state, topPins: [...migrated, ...(state.topPins ?? [])], agentPinsMigrated: true });
}

export function isProjectExplicitlyOpen(projectStableKey: string, state: SidebarCollapseState): boolean {
  return !state.collapsedProjects.includes(projectStableKey);
}

export function isNodeExplicitlyOpen(
  nodeKey: string,
  hasChildren: boolean,
  state: SidebarCollapseState,
  defaultCollapseSubagents: boolean,
): boolean {
  if (!hasChildren) return true;
  if (state.expandedNodes.includes(nodeKey)) return true;
  if (state.collapsedNodes.includes(nodeKey)) return false;
  return !defaultCollapseSubagents;
}

/** A group closed by default, such as a project's idle workspaces: open only while listed. */
export function isGroupOpen(key: string, state: SidebarCollapseState): boolean {
  return state.expandedNodes.includes(key);
}

export function toggleGroupOpen(state: SidebarCollapseState, key: string): SidebarCollapseState {
  const expandedNodes = isGroupOpen(key, state)
    ? state.expandedNodes.filter((k) => k !== key)
    : [...state.expandedNodes, key];
  return normalizeCollapseState({ ...state, expandedNodes });
}

export function toggleProjectCollapsed(
  state: SidebarCollapseState,
  projectStableKey: string,
): SidebarCollapseState {
  const isCollapsed = state.collapsedProjects.includes(projectStableKey);
  const collapsedProjects = isCollapsed
    ? state.collapsedProjects.filter((k) => k !== projectStableKey)
    : [...state.collapsedProjects, projectStableKey];
  return normalizeCollapseState({ ...state, collapsedProjects });
}

/** Collapses or expands every given project stable key in a single state update. */
export function setProjectsCollapsed(
  state: SidebarCollapseState,
  projectStableKeys: readonly string[],
  collapsed: boolean,
): SidebarCollapseState {
  if (projectStableKeys.length === 0) return state;
  const target = new Set(projectStableKeys);
  const kept = state.collapsedProjects.filter((k) => !target.has(k));
  return normalizeCollapseState({
    ...state,
    collapsedProjects: collapsed ? [...kept, ...projectStableKeys] : kept,
  });
}

export function setNodeOpenState(
  state: SidebarCollapseState,
  nodeKey: string,
  open: boolean,
  defaultCollapseSubagents: boolean,
): SidebarCollapseState {
  const expandedNodes = state.expandedNodes.filter((k) => k !== nodeKey);
  const collapsedNodes = state.collapsedNodes.filter((k) => k !== nodeKey);
  const defaultOpen = !defaultCollapseSubagents;
  if (open !== defaultOpen) {
    if (open) expandedNodes.push(nodeKey);
    else collapsedNodes.push(nodeKey);
  }
  return normalizeCollapseState({ ...state, expandedNodes, collapsedNodes });
}

export function toggleNodeOpenState(
  state: SidebarCollapseState,
  nodeKey: string,
  hasChildren: boolean,
  defaultCollapseSubagents: boolean,
): SidebarCollapseState {
  const currentlyOpen = isNodeExplicitlyOpen(nodeKey, hasChildren, state, defaultCollapseSubagents);
  return setNodeOpenState(state, nodeKey, !currentlyOpen, defaultCollapseSubagents);
}
