import { isProjectPin, projectPinWorkspace } from "./pin-groups";
import type { ProjectTree, TreeInput, TreeNode } from "./tree";

type AgentNode = Extract<TreeNode, { kind: "agent" }>;

function cutCycles(parents: Map<string, string>) {
  // Cut one edge per cycle, keeping any prefix leading into the cycle attached.
  const visited = new Map<string, string>();
  for (const start of parents.keys()) {
    if (visited.has(start)) continue;
    let key: string | undefined = start;
    while (key && !visited.has(key)) {
      visited.set(key, start);
      key = parents.get(key);
    }
    if (key && visited.get(key) === start) parents.delete(key);
  }
}

/** Resolve ownership before projecting pins, panels or workspace nesting. */
export function buildWorkspaceTree(input: TreeInput, nestSameProjectDispatches = true): ProjectTree[] {
  const { workspaces, agentWorkspace, workspaceProject } = input;
  const known = new Set(workspaces);
  const dispatches = new Map<string, string>();
  const links = new Map<string, Set<string>>();
  function link(parent: string | null, target: string | undefined) {
    const source = parent && agentWorkspace.get(parent);
    if (!source || !target || source === target || !known.has(source) || !known.has(target)) return;
    const project = workspaceProject.get(source);
    if (!project || !workspaceProject.has(target)) return;
    if (project === workspaceProject.get(target)) {
      // Workspace creation wins over later chats dispatched into the same checkout.
      const creator = input.workspaceParentAgent.get(target);
      if (!dispatches.has(target) && (!creator || creator === parent)) dispatches.set(target, source);
      return;
    }
    let targets = links.get(source);
    if (!targets) links.set(source, targets = new Set());
    targets.add(target);
  }
  for (const [ws, parent] of input.workspaceParentAgent) link(parent, ws);
  for (const agent of input.agents) link(input.agentParent.get(agent) ?? null, agentWorkspace.get(agent));
  cutCycles(dispatches);

  // Allocate once, then attach in display order. A child may arrive before its parent.
  const nodes = new Map<string, AgentNode & { children: TreeNode[] }>();
  for (const key of input.agents) {
    if (agentWorkspace.has(key)) nodes.set(key, { kind: "agent", key, children: [] });
  }
  const parents = new Map<string, string>();
  for (const key of nodes.keys()) {
    const parent = input.agentParent.get(key);
    if (parent && parent !== key && nodes.has(parent) && agentWorkspace.get(key) === agentWorkspace.get(parent)) {
      parents.set(key, parent);
    }
  }
  cutCycles(parents);
  const roots = new Map<string, AgentNode[]>();
  for (const [key, node] of nodes) {
    const parent = parents.get(key);
    if (parent) nodes.get(parent)!.children.push(node);
    else {
      const workspace = agentWorkspace.get(key)!;
      const siblings = roots.get(workspace);
      if (siblings) siblings.push(node);
      else roots.set(workspace, [node]);
    }
  }

  const projects = new Map<string, { projectKey: string; roots: TreeNode[]; idle: TreeNode[] }>();
  for (const key of workspaces) {
    const projectKey = workspaceProject.get(key);
    if (!projectKey) continue;
    let block = projects.get(projectKey);
    if (!block) projects.set(projectKey, block = { projectKey, roots: [], idle: [] });
    const dispatchParent = dispatches.get(key);
    const workspace = { kind: "workspace", key, ...(dispatchParent && { dispatchParent }) } as const;
    const chats = roots.get(key);
    if (!chats) {
      block.idle.push({ ...workspace, agentKey: null, children: [] });
      continue;
    }
    const first = chats[0]!;
    const outgoing = links.get(key);
    if (chats.length === 1 && !first.children.length && !outgoing) {
      block.roots.push({ ...workspace, agentKey: first.key, children: [] });
      continue;
    }
    // With a single initiator, its direct workers appear on the first expansion.
    const children = chats.length === 1
      ? [{ ...first, primary: true, children: [] }, ...first.children]
      : [{ ...first, primary: true }, ...chats.slice(1)];
    block.roots.push({ ...workspace, agentKey: null, primaryAgentKey: first.key, multipleRoots: chats.length > 1,
      children, ...(outgoing && { linkedWorkspaces: [...outgoing] }) });
  }
  const blocks = [...projects.values()];
  return nestSameProjectDispatches ? nestWorkspaceDispatches(blocks) : blocks;
}

/** Lower ranks come first in both the ordinary sibling sort and the projected tree. */
export function levelPinRanks(
  keys: readonly string[], owners: ReadonlyMap<string, string>, blocks?: readonly ProjectTree[],
  panels?: ReadonlySet<string>, background?: ReadonlySet<string>,
): ReadonlyMap<string, number> {
  // Preserve older priorities in their saved order. An empty legacy carrier loses
  // its priority until its chat returns. Keep the saved record for undo/reconnect.
  const order = new Map<string, number>();
  const explicit = new Set<string>();
  keys.forEach((saved, index) => {
    const key = projectPinWorkspace(saved);
    if (isProjectPin(saved)) explicit.add(key);
    order.set(key, owners.has(key) ? -index : index);
  });
  if (blocks && order.size > explicit.size) {
    for (const block of blocks) for (const { key } of block.idle ?? []) {
      if (order.has(key) && !explicit.has(key) && !panels?.has(key) && !background?.has(key)) order.delete(key);
    }
  }
  return order;
}

function withMainChat(node: Extract<TreeNode, { kind: "workspace" }>): TreeNode {
  if (!node.agentKey) return node;
  return { ...node, agentKey: null, primaryAgentKey: node.agentKey, children: [
    { kind: "agent", key: node.agentKey, primary: true, children: node.children },
  ] };
}

/** Only resolve a saved chat while it belongs to this exact host/workspace. Keep an
 * unavailable entry resettable, without forgetting it on disconnect or archive. */
export function resolveMainChats(
  saved: Readonly<Record<string, string>> | undefined,
  owners: ReadonlyMap<string, string>,
): ReadonlyMap<string, string | null> {
  const choices = new Map<string, string | null>();
  for (const [workspace, agent] of Object.entries(saved ?? {})) {
    choices.set(workspace, owners.get(agent) === workspace ? agent : null);
  }
  return choices;
}

/** A workspace with documents needs a distinct main-chat target. Documents never
 * become conversations or contribute to activity, search, or manual sibling order. */
export function withWorkspacePanels(
  blocks: readonly ProjectTree[], panels: ReadonlySet<string>, priorities: ReadonlyMap<string, number>,
  occupied?: ReadonlySet<string>,
  mainChats?: ReadonlyMap<string, string | null>,
): readonly ProjectTree[] {
  if (!panels.size && !priorities.size && !occupied?.size && !mainChats?.size) return blocks;
  const promote = (node: TreeNode) => panels.has(node.key) || priorities.has(node.key) || occupied?.has(node.key);
  return blocks.map(block => {
    const promoted = block.idle?.filter(promote);
    const roots = block.roots.map(node => {
      if (node.kind !== "workspace") return node;
      if (!node.primaryAgentKey) return panels.has(node.key) ? withMainChat(node) : node;
      // Change the destination and its icon, never the dispatch tree or sibling order.
      const choice = mainChats?.get(node.key);
      return choice && choice !== node.primaryAgentKey ? { ...node, primaryAgentKey: choice } : node;
    });
    if (promoted?.length) {
      return { ...block, roots: roots.concat(promoted),
        idle: block.idle?.filter(node => !promote(node)) };
    }
    return roots.some((node, i) => node !== block.roots[i]) ? { ...block, roots } : block;
  });
}

/** Place each workspace once. Only visible, populated parents can own a branch.
 * Project pins take a project slot. Top pins become independent roots for the pin layout. */
export function nestWorkspaceDispatches(
  blocks: readonly ProjectTree[], priorities?: ReadonlyMap<string, number>, moved?: ReadonlySet<string>,
  visibleProjects?: ReadonlySet<string>,
): ProjectTree[] {
  return blocks.map(block => {
    if (visibleProjects && !visibleProjects.has(block.projectKey)) return block;
    const parents = new Set(block.roots.map(node => node.key));
    const children = new Map<string, TreeNode[]>();
    const keep = (node: TreeNode) => {
      const parent = node.kind === "workspace" && node.dispatchParent;
      if (!parent || !parents.has(parent) || priorities?.has(node.key) || moved?.has(node.key)) return true;
      const siblings = children.get(parent);
      if (siblings) siblings.push(node);
      else children.set(parent, [node]);
      return false;
    };
    const roots = block.roots.filter(keep);
    const idle = block.idle?.filter(keep);
    if (!children.size) return block;
    const attach = (node: TreeNode): TreeNode => {
      const nested = children.get(node.key);
      return nested ? { ...node, children: [...node.children, ...nested.map(attach)] } : node;
    };
    return { ...block, roots: roots.map(attach), idle };
  });
}

export function withoutTopPins(blocks: readonly ProjectTree[], moved: ReadonlySet<string>): readonly ProjectTree[] {
  if (!moved.size) return blocks;
  return blocks.map(block => {
    const roots = block.roots.filter(node => !moved.has(node.key));
    const idle = block.idle?.filter(node => !moved.has(node.key));
    const movedOut = block.roots.length - roots.length + (block.idle?.length ?? 0) - (idle?.length ?? 0);
    return movedOut ? { ...block, roots, idle, movedOut } : block;
  });
}

/** A pin is a view change only. Keep the underlying dispatch tree and manual order intact. */
export function placeConversationPins(
  blocks: readonly ProjectTree[],
  order: ReadonlyMap<string, number>,
  agentWorkspace: ReadonlyMap<string, string>,
): readonly ProjectTree[] {
  if (!order.size) return blocks;
  const affected = new Set<string>();
  for (const key of order.keys()) {
    const ws = agentWorkspace.get(key);
    if (ws) affected.add(ws);
  }
  if (!affected.size) return blocks;
  const project = (node: TreeNode): TreeNode => {
    if (node.kind !== "workspace" || !affected.has(node.key)) return node;
    const pins: TreeNode[] = [];
    function collect(children: readonly TreeNode[], parent?: string): TreeNode[] {
      const kept: TreeNode[] = [];
      for (const child of children) {
        const descendants = collect(child.children, child.key);
        const item = { ...child, children: descendants };
        if (order.has(child.key)) pins.push(parent && item.kind === "agent" ? { ...item, sourceParent: parent } : item);
        else kept.push(item);
      }
      return kept;
    }
    if (node.agentKey && order.has(node.agentKey)) {
      // Even the only chat may be pinned without pinning its workspace.
      return withMainChat(node);
    }
    const others = collect(node.children);
    pins.sort((a, b) => order.get(a.key)! - order.get(b.key)!);
    return pins.length ? { ...node, children: [...pins, ...others] } : node;
  };
  return blocks.map((block) => {
    const roots = block.roots.map(project);
    return roots.some((node, i) => node !== block.roots[i]) ? { ...block, roots } : block;
  });
}
