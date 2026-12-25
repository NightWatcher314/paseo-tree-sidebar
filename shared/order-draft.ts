// The order editor's model: every sibling list as a Pinned and a Normal band, drafts by band,
// and the changes a draft commits. Pure: no React or Node APIs.
import { projectPinWorkspace, type PinGroup } from "./pin-groups";
import { manualRowSlots, mergeVisibleOrder, type NodeOrders } from "./project-order";
import type { ProjectTree, TreeNode } from "./tree";
import { sessionBand } from "./tree";
import { workspaceChatSlots } from "./workspace-chats";

export type OrderTab = "pins" | "host" | "project" | "row";

export interface PinSource {
  /** Saved pin groups with every member, offline ones included. */
  readonly groups: readonly PinGroup[];
  /** The members each group shows, by group id. */
  readonly members: ReadonlyMap<string, readonly string[]>;
  /** Loose top pins as displayed, newest first. */
  readonly loose: readonly string[];
}

export interface HostSource {
  /** Host ids as displayed, pinned first. */
  readonly ids: readonly string[];
  /** Saved host pins, offline hosts included. */
  readonly pinned: readonly string[];
  /** The saved manual order. */
  readonly saved: readonly string[];
  /** The order without a saved one. Present only when there is a saved order to reset. */
  readonly defaults?: readonly string[];
}

export interface OrderSource {
  /** Before search, focus and pagination. Only these projects may be edited. */
  forest: readonly ProjectTree[];
  /** Projected sibling lists before chat pins lift descendants. */
  originalTree: readonly ProjectTree[];
  /** Reserve the project slots of nested workspaces, even on the first edit. */
  rootSlots?(projectKey: string): readonly TreeNode[] | undefined;
  /** Omit merged and Closed rows from a regular sibling band. */
  regularRows?(parent: string): readonly TreeNode[] | undefined;
  /** Stable host + root keys, including hidden projects and offline hosts. */
  baseOrder: readonly string[];
  /** The project order without a saved one. Present only when there is a saved order to reset. */
  defaultProjectOrder?: readonly string[];
  rootOf(projectKey: string): string;
  rootGroup(projectKey: string): string;
  nodeOrders(projectKey: string): NodeOrders;
  hostOf(projectKey: string): string | null;
  /** Rows pinned within their level, by display rank. */
  levelPinOrder: ReadonlyMap<string, number>;
  /** Saved level pins, oldest first. */
  levelPins?: readonly string[];
  /** Chat pins are shown newest first, workspace priorities oldest first. */
  isChatPin?(key: string): boolean;
  movedPins: ReadonlySet<string>;
  inactiveKeys?(projectKey: string): readonly string[] | undefined;
  /** Saved project pins, including those of hidden projects and offline hosts. */
  pinnedProjects?: readonly string[];
  /** Present while host sections are shown. */
  hosts?: HostSource;
  /** Present while the pinned section is shown. */
  pins?: PinSource;
}

export interface OrderGroup {
  id: string;
  /** Only keys the user can move. */
  keys: readonly string[];
  /** A Pinned band. It follows its own order in every sort mode. */
  pinned?: boolean;
}

export interface PinSection extends OrderGroup {
  kind: "groups" | "members" | "loose";
  /** The group whose members these are. */
  groupId?: string;
}

export interface ProjectSection extends OrderGroup {
  host: string | null;
}

export interface RowSection extends OrderGroup {
  /** All slots of this parent, including pinned, inactive and absent keys. */
  all: readonly string[];
}

export interface RowLevel {
  id: string;
  kind: "roots" | "inactive" | "chats";
  parent?: TreeNode;
  /** Rows pinned within this level, as displayed. */
  pinned?: OrderGroup;
  normal: RowSection;
}

export type OrderDraft = ReadonlyMap<string, readonly string[]>;

/** Reset previews: the Normal band of hosts or projects loses its saved order. Pins stay. */
export interface OrderResets {
  hosts?: boolean;
  projects?: boolean;
}

/** Only the fields a draft actually changed. */
export interface UnifiedOrderChanges {
  pinGroups?: readonly PinGroup[];
  /** Loose top pins, oldest first. */
  topPins?: readonly string[];
  pinnedHosts?: readonly string[];
  hostOrder?: readonly string[];
  pinnedProjects?: readonly string[];
  projectOrder?: readonly string[];
  /** Level pins, oldest first. */
  levelPins?: readonly string[];
  nodes?: NodeOrders;
}

export const PIN_GROUP_ORDER = "pin-groups";
export const PIN_LOOSE_ORDER = "pinned-loose";
const PIN_MEMBERS = "pin-members:";
const HOST_PINS = "hosts:pinned";
const HOST_NORMAL = "hosts:normal";
const LEVEL_PINS = "level-pins:";

const same = (a: readonly string[], b: readonly string[]) => a.length === b.length && a.every((key, i) => key === b[i]);

/** The source as the reset previews show it. */
export function resetSource(source: OrderSource, resets: OrderResets): OrderSource {
  let next = source;
  if (resets.projects && source.defaultProjectOrder) next = { ...next, baseOrder: source.defaultProjectOrder };
  const hosts = source.hosts;
  if (resets.hosts && hosts?.defaults) {
    const pinned = new Set(hosts.pinned);
    const ids = [...hosts.ids.filter((id) => pinned.has(id)), ...hosts.defaults.filter((id) => !pinned.has(id))];
    next = { ...next, hosts: { ...hosts, ids, saved: [] } };
  }
  return next;
}

/** Pin groups, each group's members and the loose pins. Lists with fewer than two items are left out. */
export function orderPinSection({ pins }: OrderSource): PinSection[] {
  if (!pins) return [];
  const sections: PinSection[] = [];
  if (pins.groups.length > 1) {
    sections.push({ id: PIN_GROUP_ORDER, kind: "groups", pinned: true, keys: pins.groups.map((group) => group.id) });
  }
  for (const group of pins.groups) {
    const keys = pins.members.get(group.id) ?? [];
    if (keys.length > 1) sections.push({ id: PIN_MEMBERS + group.id, kind: "members", groupId: group.id, pinned: true, keys });
  }
  if (pins.loose.length > 1) sections.push({ id: PIN_LOOSE_ORDER, kind: "loose", pinned: true, keys: pins.loose });
  return sections;
}

/** Pinned hosts, then the others, while host sections are shown and there is more than one host. */
export function orderHosts({ hosts }: OrderSource): OrderGroup[] {
  if (!hosts || hosts.ids.length < 2) return [];
  const pinned = new Set(hosts.pinned);
  const groups: OrderGroup[] = [
    { id: HOST_PINS, pinned: true, keys: hosts.ids.filter((id) => pinned.has(id)) },
    { id: HOST_NORMAL, keys: hosts.ids.filter((id) => !pinned.has(id)) },
  ];
  return groups.filter((group) => group.keys.length > 0);
}

/**
 * Start from the saved manual order even when the sidebar currently sorts by time. Pinned projects
 * form their own group ahead of each section, in pin order; they keep their manual slots.
 */
export function orderProjects({ forest, baseOrder, rootOf, hostOf, pinnedProjects = [] }: OrderSource) {
  const projects = new Map<string, string>();
  const sections = new Map<string | null, { pinned: string[]; rest: string[] }>();
  for (const { projectKey } of forest) {
    projects.set(rootOf(projectKey), projectKey);
    const host = hostOf(projectKey);
    if (!sections.has(host)) sections.set(host, { pinned: [], rest: [] });
  }
  const pinned = new Set(pinnedProjects);
  for (const root of pinnedProjects) {
    const project = projects.get(root);
    if (project) sections.get(hostOf(project))!.pinned.push(root);
  }
  for (const root of baseOrder) {
    const project = projects.get(root);
    if (project && !pinned.has(root)) sections.get(hostOf(project))!.rest.push(root);
  }
  const groups: ProjectSection[] = [];
  for (const [host, section] of sections) {
    const id = JSON.stringify(host);
    if (section.pinned.length) groups.push({ id: "projects:pinned:" + id, host, pinned: true, keys: section.pinned });
    if (section.rest.length) groups.push({ id: "projects:" + id, host, keys: section.rest });
  }
  return { projects, groups };
}

/**
 * Normal bands usually start from the saved manual order. When a workspace header is
 * replaced, use the same displayed siblings for the editor and its final commit.
 */
export function orderRows(
  source: OrderSource, project: ProjectTree,
  shown = source.forest.find(block => block.projectKey === project.projectKey),
): RowLevel[] {
  const { projectKey } = project;
  const projected = shown?.roots.some(node => node.kind === "agent" && node.separateWorkspace) ? shown : undefined;
  const { roots, idle = [] } = projected ?? project;
  const saved = source.nodeOrders(projectKey);
  const rootId = source.rootGroup(projectKey);
  const orders = projected ? { ...saved, [rootId]: workspaceChatSlots(roots, saved[rootId]) } : saved;
  const inactive = new Set(source.inactiveKeys?.(projectKey) ?? idle.map((node) => node.key));
  const pinned = (key: string) => source.levelPinOrder.has(key) && !source.movedPins.has(key);
  const levels = new Map<string, RowLevel>();
  const add = (id: string, kind: RowLevel["kind"], siblings: readonly TreeNode[], parent?: TreeNode) => {
    // Retain temporarily absent keys in their saved positions, following orderTree's
    // default placement for fresh roots (first) and fresh children (last).
    const slotsFor = kind === "roots" ? source.rootSlots?.(projectKey) ?? siblings : siblings;
    const all = manualRowSlots(slotsFor, orders[id], kind === "roots");
    const regular = parent && source.regularRows?.(parent.key);
    const visible = regular && new Set(regular.map(row => row.key));
    const movable = new Set<string>();
    let primary: string | undefined;
    for (const node of siblings) {
      if (visible && !visible.has(node.key)) continue;
      if (pinned(node.key) || source.movedPins.has(node.key)) continue;
      if (kind === "roots" && inactive.has(node.key)) continue;
      if (sessionBand(node, false) === "locked") primary = node.key;
      else movable.add(node.key);
    }
    const keys = projected && kind !== "inactive" ? [...movable] : all.filter((key) => movable.has(key));
    // Older orders can put the primary chat after a peer. Keep pins and absent slots intact.
    const slots = primary ? mergeVisibleOrder(all, [primary, ...keys]) ?? all : all;
    levels.set(id, { id, kind, parent, normal: { id, keys, all: slots } });
  };
  add(rootId, "roots", roots);
  if (inactive.size) {
    const byKey = new Map([...roots, ...idle].map((node) => [node.key, node]));
    const rows = [...inactive].map((key) => byKey.get(key)).filter((node): node is TreeNode => !!node);
    add("idle:" + projectKey, "inactive", rows);
  }
  const collect = (node: TreeNode) => {
    if (node.children.length > 1) add(node.key, "chats", node.children, node);
    node.children.forEach(collect);
  };
  roots.forEach(collect);

  const lift = (id: string, siblings: readonly TreeNode[], parent?: TreeNode) => {
    const keys = siblings.filter(node => sessionBand(node, pinned(node.key)) === "pinned").map(node => node.key);
    if (keys.length) {
      const level = levels.get(id) ?? { id, kind: "chats" as const, parent, normal: { id, keys: [], all: [] } };
      levels.set(id, { ...level, pinned: { id: LEVEL_PINS + id, pinned: true, keys } });
    }
    for (const node of siblings) if (node.children.length) lift(node.key, node.children, node);
  };
  if (shown && source.levelPinOrder.size) lift(rootId, shown.roots);
  // A level is worth listing when it has two rows to move in either band. Top rows are always listed.
  return [...levels.values()].filter((level) =>
    level.kind === "roots" || level.normal.keys.length > 1 || (level.pinned?.keys.length ?? 0) > 1);
}

/** The bands of one level as the editor lists them: Pinned first. */
export function levelGroups(level: RowLevel): OrderGroup[] {
  return level.pinned ? [level.pinned, level.normal] : [level.normal];
}

/** Tabs with something to arrange, in display order. */
export function availableOrderTabs(source: OrderSource): OrderTab[] {
  const tabs: OrderTab[] = [];
  if (orderPinSection(source).length) tabs.push("pins");
  if (orderHosts(source).length) tabs.push("host");
  if (source.forest.length) tabs.push("project", "row");
  return tabs;
}

/** Reapply an edit only to keys still movable in this group. New arrivals keep their slots. */
export function draftKeys(group: OrderGroup, draft: OrderDraft): readonly string[] {
  const edit = draft.get(group.id);
  if (!edit) return group.keys;
  const live = new Set(group.keys);
  return mergeVisibleOrder(group.keys, edit.filter((key) => live.has(key))) ?? group.keys;
}

/** The edited keys, or null when the draft leaves the group as it is. */
function edited(group: OrderGroup, draft: OrderDraft): readonly string[] | null {
  if (!draft.has(group.id)) return null;
  const keys = draftKeys(group, draft);
  return same(keys, group.keys) ? null : keys;
}

/** Saved level pins take the slots of the pins a level displays, in their new order. */
function reorderLevelPins(saved: readonly string[], shown: readonly string[], isChatPin?: (key: string) => boolean): readonly string[] {
  const stored = shown.some((key) => isChatPin?.(key)) ? [...shown].reverse() : shown;
  const entries = stored.flatMap((key) => saved.filter((entry) => projectPinWorkspace(entry) === key));
  return mergeVisibleOrder(saved, entries) ?? saved;
}

/** Each draft fills only its own slots: hidden, offline, inactive and other-band items keep theirs. */
export function collectAllOrderChanges(source: OrderSource, draft: OrderDraft, resets: OrderResets = {}): UnifiedOrderChanges {
  const src = resetSource(source, resets);
  const changes: UnifiedOrderChanges = {};

  if (src.pins) {
    let groups = src.pins.groups;
    for (const section of orderPinSection(src)) {
      const keys = edited(section, draft);
      if (!keys) continue;
      if (section.kind === "loose") changes.topPins = [...keys].reverse();
      else if (section.kind === "groups") {
        const byId = new Map(groups.map((group) => [group.id, group]));
        const ids = mergeVisibleOrder(groups.map((group) => group.id), keys);
        if (ids) groups = ids.map((id) => byId.get(id)!);
      } else {
        groups = groups.map((group) => group.id === section.groupId
          ? { ...group, keys: mergeVisibleOrder(group.keys, keys) ?? group.keys } : group);
      }
    }
    if (groups !== src.pins.groups) changes.pinGroups = groups;
  }

  if (src.hosts) {
    const { pinned, saved } = src.hosts;
    for (const group of orderHosts(src)) {
      const keys = edited(group, draft);
      if (!keys) continue;
      if (group.pinned) changes.pinnedHosts = mergeVisibleOrder(pinned, keys) ?? pinned;
      else {
        // Pinned and offline hosts keep their saved slots.
        const all = [...saved, ...group.keys.filter((id) => !saved.includes(id))];
        changes.hostOrder = mergeVisibleOrder(all, keys) ?? all;
      }
    }
    if (resets.hosts && source.hosts?.defaults && !changes.hostOrder) changes.hostOrder = [];
  }

  let order = src.baseOrder;
  const savedProjectPins = src.pinnedProjects ?? [];
  let projectPins = savedProjectPins;
  for (const group of orderProjects(src).groups) {
    const keys = edited(group, draft);
    if (!keys) continue;
    if (group.pinned) projectPins = mergeVisibleOrder(projectPins, keys) ?? projectPins;
    else order = mergeVisibleOrder(order, keys) ?? order;
  }
  if (projectPins !== savedProjectPins) changes.pinnedProjects = projectPins;
  if (order !== src.baseOrder) changes.projectOrder = order;
  else if (resets.projects && source.defaultProjectOrder) changes.projectOrder = [];

  const nodes: Record<string, readonly string[]> = {};
  const savedLevelPins = src.levelPins ?? [];
  let levelPins = savedLevelPins;
  const shown = new Map(src.forest.map(block => [block.projectKey, block]));
  for (const project of src.originalTree) {
    const displayed = shown.get(project.projectKey);
    if (!displayed) continue;
    for (const level of orderRows(src, project, displayed)) {
      const pins = level.pinned && edited(level.pinned, draft);
      if (pins) levelPins = reorderLevelPins(levelPins, pins, src.isChatPin);
      const keys = edited(level.normal, draft);
      const next = keys && mergeVisibleOrder(level.normal.all, keys);
      if (next) nodes[level.id] = next;
    }
  }
  if (levelPins !== savedLevelPins) changes.levelPins = levelPins;
  if (Object.keys(nodes).length) changes.nodes = nodes;
  return changes;
}
