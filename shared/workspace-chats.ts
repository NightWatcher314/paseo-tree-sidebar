import { orderBandList, type Band } from "./ordered-list";
import { orderTree, type NodeOrders } from "./project-order";
import { partitionWorkspaceRoots, sortTreeNodesByMode, type NodeMeta, type WorkspaceGrouping } from "./sidebar-logic";
import type { SidebarSortMode } from "./sidebar-settings";
import { hoistLevelPins, type ProjectTree, type TreeNode } from "./tree";

type Workspace = Extract<TreeNode, { kind: "workspace" }>;

/** Resolve preferences against whole workspaces, before any chat competes for a root slot. */
export function separateWorkspaceKeys(
  blocks: readonly ProjectTree[], saved: readonly string[], grouping: WorkspaceGrouping, filtering: boolean, focused: boolean,
): ReadonlySet<string> {
  const keys = new Set<string>();
  if (filtering || focused || !saved.length) return keys;
  const requested = new Set(saved);
  for (const block of blocks) {
    if (!block.roots.some(node => requested.has(node.key))) continue;
    for (const root of partitionWorkspaceRoots(block, grouping).activeRoots) {
      if (root.kind === "workspace" && requested.has(root.key) && (root.agentKey || root.children.length) &&
          !grouping.isTopPinned(root.key) && !grouping.isLevelPinned(root.key)) keys.add(root.key);
    }
  }
  return keys;
}

/** Workspace-local priorities are dormant while the workspace has no sibling list. */
export function displayedLevelPins(
  pins: ReadonlyMap<string, number>, separate: ReadonlySet<string>, owners: ReadonlyMap<string, string>,
) {
  if (!separate.size || !pins.size) return pins;
  return new Map([...pins].filter(([key]) => !separate.has(owners.get(key) ?? "")));
}

export function sessionBand(node: TreeNode | undefined, pinned: boolean): Band {
  if (node?.kind === "agent" && node.separateWorkspace) return "normal";
  if (pinned) return "pinned";
  return node?.kind === "agent" && node.primary ? "locked" : "normal";
}

/** Shortcuts share the page but have no draggable slot in the sending chat. */
export function sessionRowKeys(rows: readonly TreeNode[] = []): string[] {
  return rows.filter(node => node.kind !== "workspace" || !node.shortcut).map(node => node.key);
}

/** Start before placeConversationPins. With a single initiator buildWorkspaceTree places
 * direct workers alongside it for the first expansion. Restore that one edge here. */
function independentChats(root: Workspace): readonly TreeNode[] {
  if (root.agentKey) return [{ kind: "agent", key: root.agentKey, children: [] }];
  if (root.multipleRoots || root.children.length < 2) return root.children;
  const first = root.children.find(node => node.kind === "agent" && node.primary);
  return first ? [{ ...first, children: root.children.filter(node => node !== first) }] : root.children;
}

/** Project only chosen workspace branches. Keep the true owner, agent keys and archive graph intact. */
export function separateChatRows(blocks: readonly ProjectTree[], separate: ReadonlySet<string>) {
  const rows = new Map<string, readonly TreeNode[]>();
  if (!separate.size) return rows;
  for (const block of blocks) for (const root of block.roots) {
    if (root.kind !== "workspace" || !separate.has(root.key)) continue;
    const main = root.agentKey ?? root.primaryAgentKey;
    function attach(node: TreeNode, top: boolean): TreeNode {
      const children = node.children.length ? node.children.map(child => attach(child, false)) : node.children;
      const panels = node.key === main;
      if (!top && !panels && children.every((child, i) => child === node.children[i])) return node;
      return {
        ...node, children,
        ...(top && { primary: undefined, separateWorkspace: root.key }),
        ...(panels && { panelWorkspace: root.key, linkedWorkspaces: root.linkedWorkspaces }),
      };
    }
    const chats = independentChats(root).map(chat => attach(chat, true));
    if (chats.length) rows.set(root.key, chats);
  }
  return rows;
}

/** Keep hidden slots across grouping changes. New independent chats start at the header's
 * position. Once moved they have their own saved slots in the same project order. */
export function manualRowSlots(rows: readonly TreeNode[], saved: readonly string[] = [], roots = false): string[] {
  const known = new Set(saved);
  const fresh: string[] = [];
  const additions = new Map<string, string[]>();
  for (const node of rows) {
    const owner = roots && node.kind === "agent" && node.separateWorkspace;
    if (owner) {
      if (!known.has(owner)) {
        known.add(owner);
        fresh.push(owner);
      }
      if (!known.has(node.key)) {
        const group = additions.get(owner) ?? [];
        group.push(node.key);
        additions.set(owner, group);
      }
    } else if (!known.has(node.key)) fresh.push(node.key);
  }
  const slots = roots ? [...fresh, ...saved] : [...saved, ...fresh];
  return additions.size ? slots.flatMap(key => [key, ...(additions.get(key) ?? [])]) : slots;
}

/** The input is the sorted workspace forest. Last input keeps the workspace's position
 * because the host supplies lastPromptAt only for the workspace. Last activity re-scores
 * the displayed branches before folding, paging or hiding pins. */
export function projectWorkspaceChats(
  block: ProjectTree, chats: ReadonlyMap<string, readonly TreeNode[]>, mode: SidebarSortMode,
  meta: ReadonlyMap<string, NodeMeta>, pins: ReadonlyMap<string, number>, group: string, orders: NodeOrders,
): ProjectTree {
  if (!chats.size || !block.roots.some(root => chats.has(root.key))) return block;
  const rows = block.roots.flatMap(root => {
    const branch = chats.get(root.key);
    if (!branch) return [root];
    if (mode === "last_prompt") return sortTreeNodesByMode(branch, mode, meta);
    if (mode === "manual") return orderTree(branch, root.key, orders);
    return branch;
  });
  if (mode === "last_activity") return { ...block, roots: hoistLevelPins(sortTreeNodesByMode(rows, mode, meta), pins) };
  const normal = mode === "manual" ? { order: manualRowSlots(rows, orders[group], true) } : undefined;
  return { ...block, roots: orderBandList(rows, node => node.key, { pins, normal }) };
}
