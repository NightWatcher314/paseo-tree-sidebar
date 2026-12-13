import type { TreeNode } from "./tree";
import { workspacePinKey, type PinGroup } from "./pin-groups";
import { type AgentStatusEntry, type FilterStatusBucket } from "./session-status";

export interface PinItem {
  readonly key: string;
  readonly agentKey: string | null;
  readonly workspaceKey: string;
  readonly node: TreeNode;
}

export interface PinSection {
  readonly group: PinGroup;
  readonly members: readonly PinItem[];
}

export function buildPinLayout(
  groups: readonly PinGroup[],
  topPins: readonly string[],
  workspaces: readonly { key: string }[],
  agentWorkspace: ReadonlyMap<string, string>,
  carriers: ReadonlyMap<string, string>,
  nodes: ReadonlyMap<string, TreeNode>,
) {
  const available = new Map<string, PinItem>();
  const add = (key: string, agentKey: string | null, workspaceKey: string, nodeKey: string) => {
    // Hidden projects can still have pins. Their fallback rows have no visible children.
    const node = nodes.get(nodeKey) ?? (agentKey && nodeKey !== workspaceKey
      ? { kind: "agent" as const, key: agentKey, ownsWorkspace: false, children: [] }
      : { kind: "workspace" as const, key: workspaceKey, agentKey, children: [] });
    available.set(key, { key, agentKey, workspaceKey, node });
  };
  for (let i = topPins.length - 1; i >= 0; i--) {
    const key = topPins[i]!;
    const workspace = agentWorkspace.get(key);
    if (workspace) add(key, key, workspace, carriers.get(workspace) === key ? workspace : key);
  }
  for (const ref of workspaces) {
    const root = carriers.get(ref.key) ?? null;
    if (!root || !available.has(root)) add(workspacePinKey(ref.key), root, ref.key, ref.key);
  }
  const sections: PinSection[] = groups.map((group) => {
    const members: PinItem[] = [];
    for (const key of group.keys) {
      const item = available.get(key);
      if (item) {
        members.push(item);
        available.delete(key);
      }
    }
    return { group, members };
  });
  return { sections, loose: [...available.values()] };
}

/** Count each session once even when both a parent and a child are in the same group. */
export function pinActivity(members: readonly PinItem[], statuses: ReadonlyMap<string, AgentStatusEntry>) {
  const counts: Record<FilterStatusBucket, number> = { needs_input: 0, failed: 0, running: 0, waiting: 0, attention: 0 };
  const visited = new Set<string>();
  const visit = (node: TreeNode) => {
    if (visited.has(node.key)) return;
    visited.add(node.key);
    const key = node.kind === "agent" ? node.key : node.agentKey;
    const bucket = key ? statuses.get(key)?.bucket : undefined;
    if (bucket && bucket !== "done") counts[bucket]++;
    for (const child of node.children) visit(child);
  };
  for (const member of members) visit(member.node);
  return counts;
}

/** Move by one visible position, keeping unseen members in the saved list. */
export function neighborBefore(keys: readonly string[], key: string, direction: -1 | 1): string | null | undefined {
  const i = keys.indexOf(key);
  if (i < 0 || !keys[i + direction]) return undefined;
  return direction === -1 ? keys[i - 1] : keys[i + 2] ?? null;
}
