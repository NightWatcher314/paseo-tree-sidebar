import type { TreeNode } from "./tree";
import { workspacePinKey, isWorkspacePin, type PinGroup } from "./pin-groups";
import { countWorkspaces, type Activity } from "./workspace-activity";

export interface PinItem {
  readonly key: string;
  readonly workspaceKey: string;
  readonly node: TreeNode;
}

export interface PinSection {
  readonly group: PinGroup;
  readonly members: readonly PinItem[];
}

/** Preserve pin order through upgrades and cold starts. Offline entries stay on disk. */
export function pinnedWorkspaceKeys(
  topPins: readonly string[],
  native: readonly { key: string }[],
  owners: ReadonlyMap<string, string>,
): ReadonlySet<string> {
  const keys = new Set<string>();
  for (let i = topPins.length - 1; i >= 0; i--) {
    const key = topPins[i]!;
    const workspace = isWorkspacePin(key) ? key.slice(3) : owners.get(key);
    if (workspace) keys.add(workspace);
  }
  for (const ref of native) keys.add(ref.key);
  return keys;
}

export function buildPinLayout(
  groups: readonly PinGroup[],
  pinned: ReadonlySet<string>,
  nodes: ReadonlyMap<string, TreeNode>,
) {
  const available = new Map<string, PinItem>();
  for (const workspaceKey of pinned) {
    const node = nodes.get(workspaceKey);
    if (node?.kind !== "workspace") continue;
    const key = workspacePinKey(workspaceKey);
    available.set(key, { key, workspaceKey, node });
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

/** A member is a workspace, regardless of how many chats it contains. */
export function pinActivity(members: readonly PinItem[], buckets: ReadonlyMap<string, Activity>) {
  return countWorkspaces(members.map((member) => member.node), buckets);
}

/** Move by one visible position, keeping unseen members in the saved list. */
export function neighborBefore(keys: readonly string[], key: string, direction: -1 | 1): string | null | undefined {
  const i = keys.indexOf(key);
  if (i < 0 || !keys[i + direction]) return undefined;
  return direction === -1 ? keys[i - 1] : keys[i + 2] ?? null;
}
