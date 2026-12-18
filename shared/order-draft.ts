import { mergeVisibleOrder, type NodeOrders } from "./project-order";
import type { ProjectTree, TreeNode } from "./tree";

export type OrderChanges =
  | { type: "project"; order: readonly string[] }
  | { type: "row"; nodes: NodeOrders };

export interface OrderSource {
  /** Before search, focus and pagination. Only these projects may be edited. */
  forest: readonly ProjectTree[];
  /** Before chat pins lift descendants out of their actual sibling lists. */
  originalTree: readonly ProjectTree[];
  /** Stable host + root keys, including hidden projects and offline hosts. */
  baseOrder: readonly string[];
  rootOf(projectKey: string): string;
  rootGroup(projectKey: string): string;
  nodeOrders(projectKey: string): NodeOrders;
  hostOf(projectKey: string): string | null;
  isLevelPinned(key: string): boolean;
  movedPins: ReadonlySet<string>;
  inactiveKeys?(projectKey: string): readonly string[] | undefined;
}

export interface OrderGroup {
  id: string;
  /** Only keys the user can move. */
  keys: readonly string[];
}

export interface ProjectSection extends OrderGroup {
  host: string | null;
}

export interface RowSection extends OrderGroup {
  /** All slots of this parent, including pinned, inactive and absent keys. */
  all: readonly string[];
  kind: "roots" | "inactive" | "chats";
  parent?: TreeNode;
}

export type OrderDraft = ReadonlyMap<string, readonly string[]>;

/** Start from the saved manual order even when the sidebar currently sorts by time. */
export function orderProjects({ forest, baseOrder, rootOf, hostOf }: OrderSource) {
  const projects = new Map<string, string>();
  const sections = new Map<string | null, string[]>();
  for (const { projectKey } of forest) {
    projects.set(rootOf(projectKey), projectKey);
    const host = hostOf(projectKey);
    if (!sections.has(host)) sections.set(host, []);
  }
  for (const root of baseOrder) {
    const project = projects.get(root);
    if (project) sections.get(hostOf(project))!.push(root);
  }
  const groups: ProjectSection[] = [];
  for (const [host, keys] of sections) {
    if (keys.length) groups.push({ id: "host:" + JSON.stringify(host), host, keys });
  }
  return { projects, groups };
}

/** Build only the selected project's levels. A pin changes presentation, never parentage. */
export function orderRows(source: OrderSource, project: ProjectTree): RowSection[] {
  const { projectKey, roots, idle = [] } = project;
  const orders = source.nodeOrders(projectKey);
  const inactive = new Set(source.inactiveKeys?.(projectKey) ?? idle.map((node) => node.key));
  const sections: RowSection[] = [];
  const add = (id: string, kind: RowSection["kind"], siblings: readonly TreeNode[], parent?: TreeNode) => {
    // Retain temporarily absent keys in their saved positions, following orderTree's
    // default placement for fresh roots (first) and fresh children (last).
    const saved = new Set(orders[id]);
    const fresh = siblings.map((n) => n.key).filter((key) => !saved.has(key));
    const all = kind === "roots" ? [...fresh, ...saved] : [...saved, ...fresh];
    const movable = new Set<string>();
    let primary: string | undefined;
    for (const node of siblings) {
      if (source.isLevelPinned(node.key) || source.movedPins.has(node.key)) continue;
      if (kind === "roots" && inactive.has(node.key)) continue;
      if (node.kind === "agent" && node.primary) primary = node.key;
      else movable.add(node.key);
    }
    const keys = all.filter((key) => movable.has(key));
    if (kind !== "roots" && keys.length < 2) return;
    // Older orders can put the primary chat after a peer. Keep pins and absent slots intact.
    const slots = primary ? mergeVisibleOrder(all, [primary, ...keys]) ?? all : all;
    sections.push({ id, kind, parent, all: slots, keys });
  };
  add(source.rootGroup(projectKey), "roots", roots);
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
  return sections;
}

/** Reapply an edit only to keys still movable in this group. New arrivals keep their slots. */
export function draftKeys(group: OrderGroup, draft: OrderDraft): readonly string[] {
  const edit = draft.get(group.id);
  if (!edit) return group.keys;
  const live = new Set(group.keys);
  return mergeVisibleOrder(group.keys, edit.filter((key) => live.has(key))) ?? group.keys;
}

export function collectOrderChanges(source: OrderSource, type: OrderChanges["type"], draft: OrderDraft): OrderChanges {
  if (type === "project") {
    let order = source.baseOrder;
    for (const group of orderProjects(source).groups) {
      if (draft.has(group.id)) order = mergeVisibleOrder(order, draftKeys(group, draft)) ?? order;
    }
    return { type, order };
  }
  const nodes: Record<string, readonly string[]> = {};
  if (!draft.size) return { type, nodes };
  const shown = new Set(source.forest.map((block) => block.projectKey));
  for (const project of source.originalTree) {
    if (!shown.has(project.projectKey)) continue;
    for (const group of orderRows(source, project)) {
      if (!draft.has(group.id)) continue;
      const keys = draftKeys(group, draft);
      if (keys.every((key, i) => key === group.keys[i])) continue;
      const order = mergeVisibleOrder(group.all, keys);
      if (order) nodes[group.id] = order;
    }
  }
  return { type, nodes };
}
