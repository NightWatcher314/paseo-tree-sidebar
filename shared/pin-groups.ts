import { z } from "zod";

export const PIN_GROUP_NAME_LIMIT = 64;
const groupName = z.string().trim().min(1).max(PIN_GROUP_NAME_LIMIT);
const key = z.string().min(1);

/** Keep workspace pins distinct from legacy host-scoped agent keys. */
export const workspacePinKey = (workspaceKey: string) => `ws:${workspaceKey}`;
/** Project pins apply to a workspace even when empty. Older, unscoped priorities
 * applied to the conversation then occupying its row. */
export const projectPinKey = (workspaceKey: string) => `project:${workspaceKey}`;
export const isProjectPin = (key: string) => key.startsWith("project:");
export const projectPinWorkspace = (key: string) => isProjectPin(key) ? key.slice(8) : key;
export const isWorkspacePin = (pinKey: string) => pinKey.startsWith("ws:");
export const newPinGroupId = () => `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;

export const pinGroupSchema = z.object({
  id: key,
  name: groupName,
  collapsed: z.boolean().default(false),
  keys: z.array(key).default([]),
});

export type PinGroup = z.infer<typeof pinGroupSchema>;

export const pinGroupActionSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("create"), id: key, name: groupName, key: key.optional() }),
  z.object({ type: z.literal("rename"), id: key, name: groupName }),
  z.object({ type: z.literal("delete"), id: key }),
  z.object({ type: z.literal("toggle"), id: key }),
  z.object({ type: z.literal("move-group"), id: key, beforeId: key.nullable() }),
  z.object({ type: z.literal("move-pin"), key, groupId: key.nullable(), beforeKey: key.nullable().optional() }),
]);

export type PinGroupAction = z.infer<typeof pinGroupActionSchema>;

export function validPinGroupName(groups: readonly PinGroup[], name: string, exceptId?: string): boolean {
  const trimmed = name.trim();
  return trimmed.length > 0 && trimmed.length <= PIN_GROUP_NAME_LIMIT &&
    !groups.some((group) => group.id !== exceptId && group.name.toLowerCase() === trimmed.toLowerCase());
}

/** Keep one assignment per pin, including pins on disconnected hosts. */
export function normalizePinGroups(groups: readonly PinGroup[], topPins: readonly string[]): PinGroup[] {
  const pinned = new Set(topPins);
  const ids = new Set<string>();
  const names = new Set<string>();
  const claimed = new Set<string>();
  const result: PinGroup[] = [];
  for (const group of groups) {
    const name = group.name.trim();
    if (!group.id || ids.has(group.id) || !name || name.length > PIN_GROUP_NAME_LIMIT || names.has(name.toLowerCase())) continue;
    ids.add(group.id);
    names.add(name.toLowerCase());
    const keys = group.keys.filter((member) => {
      if (claimed.has(member) || (!isWorkspacePin(member) && !pinned.has(member))) return false;
      claimed.add(member);
      return true;
    });
    result.push({ ...group, name, keys });
  }
  return result;
}

/** Insert by stable neighbor key so an offline member does not disappear during a reorder. */
function movePin(groups: PinGroup[], key: string, groupId: string | null, beforeKey?: string | null): PinGroup[] {
  if (key === beforeKey || (groupId !== null && !groups.some((group) => group.id === groupId))) return groups;
  return groups.map((group) => {
    if (group.id !== groupId && !group.keys.includes(key)) return group;
    const keys = group.keys.filter((member) => member !== key);
    if (group.id === groupId) {
      const index = beforeKey ? keys.indexOf(beforeKey) : -1;
      keys.splice(index < 0 ? keys.length : index, 0, key);
    }
    return { ...group, keys };
  });
}

export function editGroups(groups: PinGroup[], action: PinGroupAction): PinGroup[] {
  switch (action.type) {
    case "create": {
      if (groups.some((g) => g.id === action.id) || !validPinGroupName(groups, action.name)) return groups;
      const next = [...groups, { id: action.id, name: action.name.trim(), collapsed: false, keys: [] }];
      return action.key ? movePin(next, action.key, action.id) : next;
    }
    case "rename":
      if (!validPinGroupName(groups, action.name, action.id)) return groups;
      return groups.map((g) => g.id === action.id ? { ...g, name: action.name.trim() } : g);
    case "delete":
      return groups.filter((g) => g.id !== action.id);
    case "toggle":
      return groups.map((g) => g.id === action.id ? { ...g, collapsed: !g.collapsed } : g);
    case "move-group": {
      const group = groups.find((g) => g.id === action.id);
      if (!group || action.beforeId === action.id) return groups;
      const next = groups.filter((g) => g !== group);
      const index = next.findIndex((g) => g.id === action.beforeId);
      next.splice(index < 0 ? next.length : index, 0, group);
      return next;
    }
    case "move-pin":
      return movePin(groups, action.key, action.groupId, action.beforeKey);
  }
}
