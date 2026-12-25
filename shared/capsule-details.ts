import type { ScheduledTask } from "./heartbeat-index";
import { linkedTargets, type TreeNode } from "./tree";
import type { SidebarBucket } from "./session-status";
import { isWaitingEntry, type RunningEntry } from "./running-items";

export type DetailBucket = Exclude<SidebarBucket, "done">;
export type DetailItem =
  | { kind: "session"; key: string; node: TreeNode; agentKey: string }
  | { kind: "work"; key: string; entry: RunningEntry };

export interface ScheduledDetail extends ScheduledTask {
  readonly entry?: Extract<RunningEntry, { type: "background" }>;
}

/** The detail list and its subscriptions skip the title chat but follow its children. */
export function visitCapsuleChats(
  parent: TreeNode,
  resolve: (key: string) => TreeNode | undefined,
  visit: (node: TreeNode, linked: boolean) => void,
) {
  const primary = parent.kind === "workspace" ? parent.primaryAgentKey : undefined;
  function walk(node: TreeNode, linked: boolean) {
    // A nested workspace header represents its own child chat. Count that chat once below.
    const header = node.kind === "workspace" && node.primaryAgentKey;
    if (!node.contextOnly && !header && !(node.kind === "agent" && node.key === primary)) visit(node, linked);
    for (const child of node.children) walk(child, linked);
  }
  for (const child of parent.children) walk(child, false);
  for (const target of linkedTargets(parent, resolve)) walk(target, true);
}

/** Other chats, the title chat's own work and urgent sessions in dispatch targets. */
export function groupCapsuleItems(
  parent: TreeNode,
  bucket: (agentKey: string) => SidebarBucket | undefined,
  closed: (agentKey: string) => boolean | undefined,
  entries: readonly RunningEntry[],
  timers: readonly ScheduledTask[] = [],
  resolve: (key: string) => TreeNode | undefined = () => undefined,
) {
  const groups: Record<DetailBucket, DetailItem[]> = {
    needs_input: [], failed: [], running: [], waiting: [], attention: [],
  };
  let idle = 0;
  let ended = 0;

  visitCapsuleChats(parent, resolve, (node, linked) => {
    const agentKey = node.kind === "agent" ? node.key : node.agentKey;
    const status = agentKey ? bucket(agentKey) : undefined;
    if (linked && status !== "running" && status !== "needs_input" && status !== "failed") return;
    if (agentKey && status && status !== "done") {
      groups[status].push({ kind: "session", key: node.key, node, agentKey });
    } else if (agentKey && closed(agentKey)) {
      ended++;
    } else {
      idle++;
    }
  });
  // Folded chats have directory data only. An expanded chat can also supply the live task.
  const parentKey = parent.kind === "agent" ? parent.key : parent.agentKey ?? parent.primaryAgentKey;
  const scheduled: ScheduledDetail[] = [];
  const live = new Map<string, Extract<RunningEntry, { type: "background" }>>();
  for (const entry of entries) {
    if (entry.type === "background" && entry.item.kind === "heartbeat") {
      live.set(entry.item.id, entry);
      continue;
    }
    const failed = entry.type === "subagent" && entry.subagent.status === "failed";
    const status = failed ? "failed" : isWaitingEntry(entry) ? "waiting" : "running";
    groups[status].push({ kind: "work", key: entry.key, entry });
  }
  for (const timer of timers) {
    const entry = timer.agentKey === parentKey ? live.get(timer.itemId) : undefined;
    scheduled.push(entry ? { ...timer, entry } : timer);
    if (entry) live.delete(timer.itemId);
  }
  if (parentKey) for (const [itemId, entry] of live) {
    scheduled.push({ agentKey: parentKey, itemId, entry, name: entry.item.description, createdAt: entry.item.startedAt, nextRunAt: null });
  }
  return { groups, idle, ended, scheduled };
}

// Show only recognizable categories. Daemon errors can contain terminal output or credentials.
export function failureCategory(error?: string) {
  if (!error) return null;
  if (/\brate[ -]?limit(?:ed)?\b|\b429\b|\btoo many requests\b/i.test(error)) return "capsuleRateLimit";
  if (/\b(?:timed? ?out|etimedout)\b/i.test(error)) return "capsuleTimeout";
  if (/\b(?:unauthorized|forbidden|permission denied|access denied)\b/i.test(error)) return "capsuleDenied";
  if (/\b(?:econnreset|econnrefused|enotfound|network error|connection refused)\b/i.test(error)) return "capsuleNetwork";
  return null;
}
