import { partitionWorkspaceRoots, type WorkspaceGrouping } from "./sidebar-logic";
import type { ProjectTree, TreeInput, TreeNode } from "./tree";

type Relations = Pick<TreeInput, "agents" | "workspaceProject" | "workspaceParentAgent" | "agentWorkspace" | "agentParent">;
type Workspace = Extract<TreeNode, { kind: "workspace" }>;

/** Only a missing creator permits fallback. Multiple children naming the same
 * chat agree. An unresolved second parent is still a conflicting claim. */
export function workspaceOrigins({ agents, workspaceProject, workspaceParentAgent, agentWorkspace, agentParent }: Relations) {
  const fallback = new Map<string, string | null>();
  for (const [child, parent] of agentParent) {
    const target = agentWorkspace.get(child);
    if (!target || !parent || agentWorkspace.get(parent) === target || workspaceParentAgent.get(target)) continue;
    const previous = fallback.get(target);
    fallback.set(target, previous === undefined || previous === parent ? parent : null);
  }
  const origins = new Map<string, string>();
  for (const [key, project] of workspaceProject) {
    const chat = workspaceParentAgent.get(key) ?? fallback.get(key);
    const owner = chat && agentWorkspace.get(chat);
    if (chat && owner && owner !== key && project && workspaceProject.get(owner) === project) origins.set(key, chat);
  }

  // The ordered chat list and the ownership index can arrive in separate host
  // updates. Never remove a root before its destination exists in the tree.
  if (!origins.size) return origins;
  const present = new Set(agents);
  for (const [key, chat] of origins) if (!present.has(chat)) origins.delete(key);

  // Reject the entire cycle before consulting preferences or pins, so even the
  // first menu in a cycle cannot offer nesting. Preserve incoming branches.
  const visited = new Map<string, string>();
  for (const start of origins.keys()) {
    let key: string | undefined = start;
    while (key && origins.has(key) && !visited.has(key)) {
      visited.set(key, start);
      key = agentWorkspace.get(origins.get(key)!);
    }
    while (key && visited.get(key) === start && origins.has(key)) {
      const parent = origins.get(key)!;
      origins.delete(key);
      key = agentWorkspace.get(parent);
    }
  }
  return origins;
}

export interface WorkspaceNesting {
  /** A saved choice whose creator disappeared can still be cleared. */
  readonly parent: string | null;
  readonly nested: boolean;
}

/** Share eligibility between the menu and the projection. Fixed rows on either
 * end keep their native placement, including both copies of a pinned workspace. */
export function workspaceNesting(
  blocks: readonly ProjectTree[], origins: ReadonlyMap<string, string>, owners: ReadonlyMap<string, string>,
  saved: ReadonlySet<string>, grouping: WorkspaceGrouping, suspended: boolean,
) {
  const choices = new Map<string, WorkspaceNesting>();
  if (suspended || (!origins.size && !saved.size)) return choices;
  const fixed = (key: string) => grouping.isLevelPinned(key) || grouping.isTopPinned(key);
  for (const block of blocks) {
    if (!block.roots.some(node => origins.has(node.key) || saved.has(node.key))) continue;
    const { activeRoots } = partitionWorkspaceRoots(block, grouping);
    const active = new Set(activeRoots.map(node => node.key));
    for (const node of block.roots) {
      const { key } = node;
      if (fixed(key) || !active.has(key)) continue;
      const chat = origins.get(key);
      const owner = chat && owners.get(chat);
      if (owner && (fixed(owner) || !active.has(owner))) continue;
      const parent = owner && chat ? chat : null;
      const nested = saved.has(key);
      if (parent || nested) choices.set(key, { parent, nested });
    }
  }
  return choices;
}

/** Project complete workspace rows, before sorting, folds and pagination.
 * placements contains only live, acyclic choices from workspaceNesting. */
export function projectDisplayTree(
  blocks: readonly ProjectTree[], placements: ReadonlyMap<string, string>,
  agentParent: Relations["agentParent"], pins: ReadonlyMap<string, number>,
): readonly ProjectTree[] {
  if (!placements.size) return blocks;
  return blocks.map(block => {
    const attached = new Map<string, Workspace[]>();
    for (const row of block.roots) {
      const parent = placements.get(row.key);
      if (!parent || row.kind !== "workspace") continue;
      const list = attached.get(parent) ?? [];
      list.push(row);
      attached.set(parent, list);
    }
    if (!attached.size) return block;

    function visit(row: TreeNode): TreeNode {
      let children = row.children;
      if (row.kind === "workspace") {
        if (row.agentKey && attached.has(row.agentKey)) {
          children = [{ kind: "agent", key: row.agentKey, primary: true, children }];
          row = { ...row, agentKey: null, primaryAgentKey: row.agentKey, children };
        }
        // A single initiator normally shares the header and lifts its workers.
        // Once it has a row, show its direct workers beside the dispatched workspaces.
        const primary = !row.multipleRoots && children.find(child => child.kind === "agent" && child.primary);
        if (primary && attached.has(primary.key)) {
          const worker = (child: TreeNode) => child !== primary && !pins.has(child.key) && agentParent.get(child.key) === primary.key;
          const workers = children.filter(worker);
          if (workers.length) children = children.filter(child => !worker(child)).map(child =>
            child === primary ? { ...child, children: [...child.children, ...workers] } : child);
        }
        if (row.linkedWorkspaces?.some(key => placements.has(key))) {
          row = { ...row, linkedWorkspaces: row.linkedWorkspaces.filter(key => !placements.has(key)) };
        }
      }
      const extra = row.kind === "agent" ? attached.get(row.key) : undefined;
      if (!children.length && !extra) return row;
      const next = children.map(visit);
      if (extra) next.push(...extra.map(visit));
      if (!extra && children === row.children && next.every((child, i) => child === children[i])) return row;
      return { ...row, children: next };
    }
    return { ...block, roots: block.roots.filter(node => !placements.has(node.key)).map(visit) };
  });
}
