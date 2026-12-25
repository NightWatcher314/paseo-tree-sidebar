// Workspace tree types and worktree presentation. Keys are entity ref keys.
import { orderBandList, type Band } from "./ordered-list";

const NO_PROJECT_PREFIX = "no-project:";

/** Synthetic project key for Paseo 0.22 workspaces that belong to no project, scoped per host. */
export const noProjectKey = (hostId: string) => `${NO_PROJECT_PREFIX}${hostId}`;

/** Host ID for a synthetic no-project key, or null for real project keys. */
export const noProjectHostId = (projectKey: string): string | null =>
  projectKey.startsWith(NO_PROJECT_PREFIX) ? projectKey.slice(NO_PROJECT_PREFIX.length) : null;

/** Whether a project key represents a host's synthetic project-less workspace group. */
export const isNoProjectKey = (projectKey: string) => projectKey.startsWith(NO_PROJECT_PREFIX);

export interface TreeInput {
  /** Workspace keys in display order. */
  readonly workspaces: readonly string[];
  /** Agent keys in display order. */
  readonly agents: readonly string[];
  readonly workspaceProject: ReadonlyMap<string, string>;
  /** The agent that created the workspace, when Paseo recorded one. */
  readonly workspaceParentAgent: ReadonlyMap<string, string | null>;
  readonly agentWorkspace: ReadonlyMap<string, string>;
  readonly agentParent: ReadonlyMap<string, string | null>;
}

export type TreeNode = {
  /** Search kept this row only to show the path to a matching conversation. */
  readonly contextOnly?: boolean;
  /** Dispatch shortcuts stay with the workspace, or its main chat when shown separately. */
  readonly linkedWorkspaces?: readonly string[];
} & (
  | {
      readonly kind: "workspace";
      readonly key: string;
      /** The chat carried by a compact row. Empty and grouped workspaces use null. */
      readonly agentKey: string | null;
      /** The chat a grouped workspace opens. It may be nested below another chat. */
      readonly primaryAgentKey?: string;
      /** Independent root chats, excluding workers lifted for a single initiator. */
      readonly multipleRoots?: boolean;
      /** Shallow display row only. Never register a second owner or selection. */
      readonly shortcut?: true;
      readonly children: readonly TreeNode[];
    }
  | {
      readonly kind: "agent";
      readonly key: string;
      /** A locally pinned conversation can be displayed above its original parent. */
      readonly sourceParent?: string;
      /** The original initiator stays independent of the chosen navigation target. */
      readonly primary?: boolean;
      /** Only independent chats promoted in place of their workspace header. */
      readonly separateWorkspace?: string;
      /** Exactly one chat carries the workspace panels, possibly below another chat. */
      readonly panelWorkspace?: string;
      readonly children: readonly TreeNode[];
    }
);

/** Shortcuts share the page but have no draggable slot in the sending chat. */
export function sessionRowKeys(rows: readonly TreeNode[] = []): string[] {
  return rows.filter(node => node.kind !== "workspace" || !node.shortcut).map(node => node.key);
}

export interface ProjectTree {
  readonly projectKey: string;
  readonly roots: readonly TreeNode[];
  /** Empty workspace rows no agent claims, drawn in a collapsible group after the rest. */
  readonly idle?: readonly TreeNode[];
}

export function sessionBand(node: TreeNode | undefined, pinned: boolean): Band {
  if (node?.kind === "agent" && node.separateWorkspace) return "normal";
  if (pinned) return "pinned";
  return node?.kind === "agent" && node.primary ? "locked" : "normal";
}

/** Workspaces a root dispatched into, following chained dispatches once each. */
export function linkedTargets(root: TreeNode, resolve: (key: string) => TreeNode | undefined): TreeNode[] {
  const seen = new Set([root.key]);
  if (root.kind === "agent" && root.panelWorkspace) seen.add(root.panelWorkspace);
  const out: TreeNode[] = [];
  const pending = [...(root.linkedWorkspaces ?? [])];
  while (pending.length) {
    const target = resolve(pending.shift()!);
    if (!target || seen.has(target.key)) continue;
    seen.add(target.key);
    out.push(target);
    if (target.kind === "workspace") pending.push(...(target.linkedWorkspaces ?? []));
  }
  return out;
}

/** Index workspace and chat rows once for menus, workspace links and pins. */
export function indexNodes(blocks: readonly ProjectTree[]): ReadonlyMap<string, TreeNode> {
  const map = new Map<string, TreeNode>();
  const walk = (list: readonly TreeNode[]) => {
    for (const node of list) {
      map.set(node.key, node);
      walk(node.children);
    }
  };
  for (const block of blocks) {
    walk(block.roots);
    if (block.idle) walk(block.idle);
  }
  return map;
}

/** How a row's worktree color bar meets its neighbours on screen; see `checkoutLanes`. */
export interface Lane {
  /** The bar runs on into the row above: same checkout there. */
  readonly joinAbove: boolean;
  /** The bar runs on into the row below: same checkout there. */
  readonly joinBelow: boolean;
}

/**
 * Walks a project's rows in the order they are drawn (children under their parent, nothing under a
 * collapsed row) and tells each row how its checkout relates to the rows drawn right above and below
 * it. Consecutive rows in one checkout form a run: one bar from top to bottom, the badge on its first
 * row. Runs only follow what is on screen, so a row after a parent's last child continues that child.
 */
export function checkoutLanes(
  roots: readonly TreeNode[],
  isOpen: (key: string, hasChildren: boolean) => boolean,
  checkout: (key: string) => string | null,
): Map<string, Lane> {
  const lanes = new Map<string, Lane>();
  let previous: { joinBelow: boolean } | undefined;
  let lastCheckout: string | null = null;
  function walk(nodes: readonly TreeNode[]) {
    for (const node of nodes) {
      const own = checkout(node.key);
      const joinAbove = own !== null && own === lastCheckout;
      if (joinAbove && previous) previous.joinBelow = true;
      const lane = { joinAbove, joinBelow: false };
      lanes.set(node.key, lane);
      previous = lane;
      lastCheckout = own;
      if (node.children.length && isOpen(node.key, true)) walk(node.children);
    }
  }
  walk(roots);
  return lanes;
}

/** One branch among a row's nested sessions, and how many of them work on it. */
export interface BranchCount {
  readonly key: string;
  readonly count: number;
}

/**
 * For each row, the branches its nested sessions (children, grandchildren, collapsed or not) work
 * on, most used first (ties keep the order they are drawn in). A row gets an entry only when some
 * nested session is on a branch other than the row's own, so a parent and children all in one
 * checkout say nothing: the color bar already shows that. Sessions with no known branch are left out.
 */
export function branchesBelow(
  roots: readonly TreeNode[],
  branchOf: (key: string) => string | null,
): Map<string, BranchCount[]> {
  const result = new Map<string, BranchCount[]>();
  // Accumulate directly into the parent's counts. Leaves need no map of their own.
  function visit(node: TreeNode, parent?: Map<string, number>) {
    const own = branchOf(node.key);
    if (parent && own !== null && !node.contextOnly) parent.set(own, (parent.get(own) ?? 0) + 1);
    if (!node.children.length) return;
    const below = new Map<string, number>();
    for (const child of node.children) visit(child, below);
    if (below.size > 1 || (below.size === 1 && (own === null || !below.has(own)))) {
      // Stable sort preserves traversal order for ties.
      result.set(node.key, Array.from(below, ([key, count]) => ({ key, count })).sort((a, b) => b.count - a.count));
    }
    if (parent) for (const [key, count] of below) parent.set(key, (parent.get(key) ?? 0) + count);
  }
  for (const root of roots) visit(root);
  return result;
}

/** A project as `worktreeProjectAliases` needs it: its key, host and root folder. */
export interface ProjectRoot {
  readonly key: string;
  readonly hostId: string;
  readonly rootPath: string;
}

/**
 * Projects Paseo opened on a linked Git worktree (a folder an agent made with `git worktree add`
 * and then worked in), each mapped to the project of that worktree's main checkout on the same
 * host. The sidebar draws such a project's sessions inside the main project, so one repository is
 * one block and parentage inside it nests. `mainCheckoutOf` gives a folder's main checkout, or
 * null when it is not a Git worktree or is not known yet. A project whose main checkout has no
 * project of its own, or that is the main checkout, keeps its own block.
 */
export function worktreeProjectAliases(
  projects: readonly ProjectRoot[],
  mainCheckoutOf: (hostId: string, rootPath: string) => string | null,
): Map<string, string> {
  const at = (hostId: string, path: string) => `${hostId}\u0000${trimSlash(path)}`;
  const byRoot = new Map<string, string>();
  for (const p of projects) if (!byRoot.has(at(p.hostId, p.rootPath))) byRoot.set(at(p.hostId, p.rootPath), p.key);
  const aliases = new Map<string, string>();
  for (const p of projects) {
    const main = mainCheckoutOf(p.hostId, p.rootPath);
    if (!main || trimSlash(main) === trimSlash(p.rootPath)) continue;
    const target = byRoot.get(at(p.hostId, main));
    if (target && target !== p.key) aliases.set(p.key, target);
  }
  return aliases;
}

function trimSlash(path: string): string {
  return path.length > 1 ? path.replace(/\/+$/u, "") : path;
}

/**
 * Puts rows pinned within their level first among their siblings, at every depth. `pins` gives
 * each key its rank. The pinned band always follows its own order, in manual and automatic sorts
 * alike; the other rows keep the order they arrive in. Returns the same arrays when no pin applies.
 */
export function hoistLevelPins(
  nodes: readonly TreeNode[],
  pins: ReadonlyMap<string, number>,
): readonly TreeNode[] {
  if (pins.size === 0) return nodes;
  let changed = false;
  const withChildren = nodes.map((node) => {
    const children = hoistLevelPins(node.children, pins);
    if (children === node.children) return node;
    changed = true;
    return { ...node, children };
  });
  const result = orderBandList(withChildren, (node) => node.key, { pins });
  return changed || result !== withChildren ? result : nodes;
}
