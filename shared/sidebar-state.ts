import { z } from "zod";
import { defineRpc } from "@getpaseo/plugin";
import { moveOrderedItem, moveOrderedItemReversed, toggleOrderedPin } from "./ordered-list";
import { editGroups, isProjectPin, isWorkspacePin, normalizePinGroups, projectPinKey, projectPinWorkspace, pinGroupActionSchema, pinGroupSchema, workspacePinKey, type PinGroup } from "./pin-groups";

export const MAX_SAVED_NODE_OVERRIDES = 500;

export const SidebarCollapseStateSchema = z.object({
  /** Stable project order keys (host + root) that the user explicitly collapsed. */
  collapsedProjects: z.array(z.string()).default([]),
  /** Tree node keys (workspace/agent ref keys) explicitly opened by the user. */
  expandedNodes: z.array(z.string()).default([]),
  /** Tree node keys explicitly collapsed by the user. */
  collapsedNodes: z.array(z.string()).default([]),
  /** Local conversations, explicit project pins and legacy priorities, oldest first. */
  levelPins: z.array(z.string()).default([]),
  /** Namespaced workspace pins, plus unresolved legacy agent pins. Oldest first. */
  topPins: z.array(z.string()).default([]),
  /** Optional so a write from an older client can be distinguished from deleting the last group. */
  pinGroups: z.array(pinGroupSchema).optional().catch(undefined),
  /** Host-scoped workspace refs. Resolve their dispatch origins against the live tree. */
  nestedWorkspaces: z.array(z.string()).optional().catch(undefined),
  /** Workspace ref key -> explicit chat ref key, scoped by host. Missing means automatic. */
  mainChats: z.record(z.string().min(1), z.string().min(1)).optional().catch(undefined),
  /** Project order keys (host + root) pinned above the other projects, oldest first, shown in this order. */
  pinnedProjects: z.array(z.string()).optional().catch(undefined),
  /** Host server ids pinned above the other hosts, stored and shown in this order. */
  pinnedHosts: z.array(z.string()).optional().catch(undefined),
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
  z.object({ type: z.literal("set-workspace-nesting"), workspaceKey: z.string().min(1), nested: z.boolean() }),
  z.object({ type: z.literal("set-main-chat"), workspaceKey: z.string().min(1), agentKey: z.string().min(1).nullable() }),
  z.object({ type: z.literal("set-top-pins"), keys: z.array(z.string()), pinned: z.boolean() }),
  z.object({ type: z.literal("set-pins"), keys: z.array(z.string()), pinned: z.boolean() }),
  z.object({
    type: z.literal("move-scoped-pin"), key: z.string().min(1), neighbor: z.string().min(1), after: z.boolean(),
    /** Loose top pins as displayed. Native pins missing from `topPins` are saved before the move. */
    visibleOrder: z.array(z.string().min(1)).optional(),
  }),
  z.object({ type: z.literal("resolve-pins"), entries: z.array(z.tuple([z.string(), z.string()])) }),
  z.object({ type: z.literal("pin-group"), action: pinGroupActionSchema }),
  z.object({ type: z.literal("toggle-project-pin"), key: z.string() }),
  z.object({ type: z.literal("move-project-pin"), key: z.string().min(1), neighbor: z.string().min(1), after: z.boolean() }),
  z.object({ type: z.literal("set-project-pins"), keys: z.array(z.string()) }),
  z.object({ type: z.literal("toggle-host-pin"), hostId: z.string().min(1) }),
  z.object({ type: z.literal("move-host-pin"), hostId: z.string().min(1), neighbor: z.string().min(1), after: z.boolean() }),
  z.object({ type: z.literal("set-host-pins"), hostIds: z.array(z.string().min(1)) }),
  /** Replaces the saved level pins, oldest first, as an order editor commits them. */
  z.object({ type: z.literal("set-level-pins"), keys: z.array(z.string()) }),
  /**
   * Reorders loose top pins, oldest first. Native workspace pins not yet saved join `topPins` in this
   * order. Saved pins left out keep their slots; other unknown keys are ignored.
   */
  z.object({ type: z.literal("set-top-pin-order"), keys: z.array(z.string()) }),
  /** Reorders pin groups and their members. Membership and names follow the latest state. */
  z.object({ type: z.literal("set-pin-groups"), groups: z.array(pinGroupSchema) }),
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
    case "set-main-chat": {
      const { workspaceKey, agentKey } = change;
      const mainChats = { ...state.mainChats };
      if (agentKey === null) delete mainChats[workspaceKey];
      else mainChats[workspaceKey] = agentKey;
      return { ...state, mainChats };
    }
    case "set-workspace-nesting": {
      const keys = state.nestedWorkspaces ?? [];
      if (keys.includes(change.workspaceKey) === change.nested) return state;
      return normalizeCollapseState({ ...state, nestedWorkspaces: toggleOrderedPin(keys, change.workspaceKey) });
    }
    case "set-top-pins": return setTopPins(state, change.keys, change.pinned);
    case "set-pins": return setScopedPins(state, change.keys, change.pinned);
    case "move-scoped-pin": return moveScopedPin(state, change.key, change.neighbor, change.after, change.visibleOrder);
    case "resolve-pins": return resolveWorkspacePins(state, new Map(change.entries));
    case "pin-group": {
      const { action } = change;
      const groups = state.pinGroups ?? [];
      const pinGroups = editGroups(groups, action);
      if (pinGroups === groups) return state;
      const key = action.type === "create" || (action.type === "move-pin" && action.groupId !== null) ? action.key : null;
      // A group contains workspace pins. Older clients may still send agent refs.
      const topPins = key && !state.topPins.includes(key) ? [...state.topPins, key] : state.topPins;
      return normalizeCollapseState({ ...state, pinGroups, topPins });
    }
    case "toggle-project-pin": return toggleProjectPin(state, change.key);
    case "move-project-pin": return moveProjectPin(state, change.key, change.neighbor, change.after);
    case "set-project-pins": return normalizeCollapseState({ ...state, pinnedProjects: change.keys });
    case "toggle-host-pin": return normalizeCollapseState({ ...state, pinnedHosts: toggleOrderedPin(state.pinnedHosts ?? [], change.hostId) });
    case "move-host-pin": {
      const pins = state.pinnedHosts ?? [];
      const pinnedHosts = moveOrderedItem(pins, change.hostId, change.neighbor, change.after);
      return pinnedHosts === pins ? state : { ...state, pinnedHosts: [...pinnedHosts] };
    }
    case "set-host-pins": return normalizeCollapseState({ ...state, pinnedHosts: change.hostIds });
    case "set-level-pins": return normalizeCollapseState({ ...state, levelPins: change.keys });
    case "set-top-pin-order": return normalizeCollapseState({ ...state, topPins: reorderTopPins(state, change.keys) });
    case "set-pin-groups": {
      if (!state.pinGroups) return state;
      return normalizeCollapseState({ ...state, pinGroups: reorderPinGroups(state.pinGroups, change.groups) });
    }
  }
}

export function isProjectPinned(state: SidebarCollapseState, projectKey: string): boolean {
  return state.pinnedProjects?.includes(projectKey) ?? false;
}

export function isHostPinned(state: SidebarCollapseState, hostId: string): boolean {
  return state.pinnedHosts?.includes(hostId) ?? false;
}

/** The saved keys named in `order` take their slots in that order. Others keep theirs. */
function reorderSaved(saved: readonly string[], order: readonly string[]): string[] {
  const kept = new Set(saved);
  const named = [...new Set(order)].filter((key) => kept.has(key));
  const moving = new Set(named);
  let i = 0;
  return saved.map((key) => moving.has(key) ? named[i++]! : key);
}

/** Native pins named in `order` are saved at the oldest end first, then every named pin takes its slot. */
function reorderTopPins(state: SidebarCollapseState, order: readonly string[]): string[] {
  const saved = new Set(state.topPins);
  const grouped = new Set(state.pinGroups?.flatMap((group) => group.keys));
  const native = [...new Set(order)].filter((key) => isWorkspacePin(key) && !saved.has(key) && !grouped.has(key));
  return reorderSaved([...native, ...state.topPins], order);
}

/** Groups and members named in `order` take each other's slots. Others, such as offline members, stay put. */
function reorderPinGroups(groups: readonly PinGroup[], order: readonly PinGroup[]): PinGroup[] {
  const byId = new Map(groups.map((group) => [group.id, group]));
  const wanted = new Map(order.map((group) => [group.id, group.keys]));
  return reorderSaved(groups.map((group) => group.id), order.map((group) => group.id)).map((id) => {
    const group = byId.get(id)!;
    const keys = wanted.get(id);
    return keys ? { ...group, keys: reorderSaved(group.keys, keys) } : group;
  });
}

/** Pins a project after the existing pins, or unpins it. The manual project order is untouched. */
export function toggleProjectPin(state: SidebarCollapseState, projectKey: string): SidebarCollapseState {
  return normalizeCollapseState({ ...state, pinnedProjects: toggleOrderedPin(state.pinnedProjects ?? [], projectKey) });
}

/**
 * Rebase a drag on the latest pins: place `key` after (`after`) or before `neighbor`.
 * Pins of offline or hidden projects keep their relative positions.
 */
export function moveProjectPin(state: SidebarCollapseState, key: string, neighbor: string, after: boolean): SidebarCollapseState {
  const pins = state.pinnedProjects ?? [];
  const pinnedProjects = moveOrderedItem(pins, key, neighbor, after);
  return pinnedProjects === pins ? state : { ...state, pinnedProjects: [...pinnedProjects] };
}

/**
 * Rebase a drag on the latest state. Both pin lists are stored oldest first, shown newest first.
 * Loose top pins shown after the saved ones are native Paseo pins. `visibleOrder` saves them at
 * the oldest end in their displayed order first, so every loose pin can move.
 */
export function moveScopedPin(
  state: SidebarCollapseState, key: string, neighbor: string, after: boolean, visibleOrder?: readonly string[],
): SidebarCollapseState {
  const top = isWorkspacePin(key);
  if (key === neighbor || top !== isWorkspacePin(neighbor)) return state;
  const grouped = (k: string) => state.pinGroups?.some((g) => g.keys.includes(k)) ?? false;
  if (top && (grouped(key) || grouped(neighbor))) return state;
  const field = top ? "topPins" : "levelPins";
  let list = state[field];
  if (!top) {
    if (list.includes(projectPinKey(key))) key = projectPinKey(key);
    if (list.includes(projectPinKey(neighbor))) neighbor = projectPinKey(neighbor);
  } else if (visibleOrder && (!list.includes(key) || !list.includes(neighbor))) {
    const native = visibleOrder.filter((k) => isWorkspacePin(k) && !list.includes(k) && !grouped(k));
    list = [...native.reverse(), ...list];
  }
  // Another client may have unpinned a member while we were dragging.
  const next = moveOrderedItemReversed(list, key, neighbor, after);
  return next === list ? state : { ...state, [field]: [...next] };
}

/** Resolve only refs the client can see, rebasing against the latest saved pins. */
export function resolveWorkspacePins(state: SidebarCollapseState, owners: ReadonlyMap<string, string>): SidebarCollapseState {
  const resolve = (key: string) => {
    const workspace = !isWorkspacePin(key) && owners.get(key);
    return workspace ? workspacePinKey(workspace) : key;
  };
  if (!state.topPins.some((key) => resolve(key) !== key)) return state;
  return normalizeCollapseState({
    ...state,
    topPins: state.topPins.map(resolve),
    pinGroups: state.pinGroups?.map((group) => ({ ...group, keys: group.keys.map(resolve) })),
  });
}

/** One batch can contain workspaces and chats. Neither list overrides the other. */
export function setScopedPins(state: SidebarCollapseState, keys: readonly string[], pinned: boolean): SidebarCollapseState {
  // Explicit project gestures replace both encodings for this workspace only.
  // Reading state, archiving a chat and disconnecting a host never rewrite old pins.
  const legacy = new Set(keys.filter(isProjectPin).map(projectPinWorkspace));
  const targets = new Set(keys);
  const apply = (saved: string[], global: boolean) => pinned
    ? [...saved, ...keys.filter((key) => isWorkspacePin(key) === global && !saved.includes(key))]
    : saved.filter((key) => !targets.has(key));
  return normalizeCollapseState({
    ...state,
    topPins: apply(state.topPins, true),
    levelPins: apply(legacy.size ? state.levelPins.filter(k => !legacy.has(k)) : state.levelPins, false),
    pinGroups: pinned ? state.pinGroups : state.pinGroups?.map((group) => ({
      ...group, keys: group.keys.filter((key) => !targets.has(key)),
    })),
  });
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

/** Group folds once saved separately for the pinned copy of a row. Both copies now share one key. */
const PINNED_COPY_FOLD = /^pin:(?=(?:closed|run|panels):)/;

export function normalizeCollapseState(state: SidebarCollapseState): SidebarCollapseState {
  const expandedNodes = state.expandedNodes.map((key) => key.replace(PINNED_COPY_FOLD, ""));
  const expanded = new Set(expandedNodes);
  // A key cannot be both expanded and collapsed; collapsed list is filtered against expanded.
  const collapsedNodes = state.collapsedNodes.filter((k) => !expanded.has(k));
  const topPins = dedupeCap(state.topPins ?? [], MAX_SAVED_NODE_OVERRIDES);
  const pinnedProjects = dedupeCap(state.pinnedProjects ?? [], MAX_SAVED_NODE_OVERRIDES);
  const pinnedHosts = dedupeCap(state.pinnedHosts ?? [], MAX_SAVED_NODE_OVERRIDES);
  const nestedWorkspaces = dedupeCap(state.nestedWorkspaces ?? [], MAX_SAVED_NODE_OVERRIDES);
  return {
    collapsedProjects: dedupeCap(state.collapsedProjects, MAX_SAVED_NODE_OVERRIDES),
    expandedNodes: dedupeCap(expandedNodes, MAX_SAVED_NODE_OVERRIDES),
    collapsedNodes: dedupeCap(collapsedNodes, MAX_SAVED_NODE_OVERRIDES),
    levelPins: dedupeCap(state.levelPins ?? [], MAX_SAVED_NODE_OVERRIDES),
    topPins,
    ...(state.pinGroups ? { pinGroups: normalizePinGroups(state.pinGroups, topPins) } : {}),
    ...(nestedWorkspaces.length ? { nestedWorkspaces } : {}),
    ...(state.mainChats && Object.keys(state.mainChats).length ? { mainChats: state.mainChats } : {}),
    ...(pinnedProjects.length ? { pinnedProjects } : {}),
    ...(pinnedHosts.length ? { pinnedHosts } : {}),
    agentPinsMigrated: state.agentPinsMigrated ?? false,
  };
}

/** Pins a row within its level, or unpins it; a new pin goes after the existing ones. */
export function toggleLevelPin(state: SidebarCollapseState, nodeKey: string): SidebarCollapseState {
  return normalizeCollapseState({ ...state, levelPins: toggleOrderedPin(state.levelPins ?? [], nodeKey) });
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
