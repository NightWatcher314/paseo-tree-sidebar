import type { TreeNode } from "./tree";
import type { SidebarBucket } from "./session-status";
import { isWaitingEntry, type RunningEntry } from "./running-items";

export type DetailBucket = Exclude<SidebarBucket, "done">;
export type DetailItem =
  | { kind: "session"; key: string; node: TreeNode; agentKey: string }
  | { kind: "work"; key: string; entry: RunningEntry };

/** The same population as capsuleCounts: every descendant, plus this agent's own work. */
export function groupCapsuleItems(
  parent: TreeNode,
  bucket: (agentKey: string) => SidebarBucket | undefined,
  closed: (agentKey: string) => boolean | undefined,
  entries: readonly RunningEntry[],
) {
  const groups: Record<DetailBucket, DetailItem[]> = {
    needs_input: [], failed: [], running: [], waiting: [], attention: [],
  };
  let idle = 0;
  let ended = 0;

  function visit(node: TreeNode) {
    const agentKey = node.kind === "agent" ? node.key : node.agentKey;
    const status = agentKey ? bucket(agentKey) : undefined;
    if (agentKey && status && status !== "done") {
      groups[status].push({ kind: "session", key: node.key, node, agentKey });
    } else if (agentKey && closed(agentKey)) {
      ended++;
    } else {
      idle++;
    }
    node.children.forEach(visit);
  }
  parent.children.forEach(visit);
  for (const entry of entries) {
    const failed = entry.type === "subagent" && entry.subagent.status === "failed";
    const status = failed ? "failed" : isWaitingEntry(entry) ? "waiting" : "running";
    groups[status].push({ kind: "work", key: entry.key, entry });
  }
  return { groups, idle, ended };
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
