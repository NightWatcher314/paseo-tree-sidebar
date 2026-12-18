// Which unread agents a "Mark as read" covers: the row's own agent and every agent below it.
import type { TreeNode } from "./tree";

const ownAgent = (node: TreeNode): string | null => (node.kind === "agent" ? node.key : node.agentKey);

/** Unread agent keys in these rows and below them, each once, in tree order. */
export function unreadAgentsIn(nodes: readonly TreeNode[], unread: ReadonlySet<string>): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  const walk = (list: readonly TreeNode[]) => {
    for (const node of list) {
      const agent = node.contextOnly ? null : ownAgent(node);
      if (agent !== null && unread.has(agent) && !seen.has(agent)) {
        seen.add(agent);
        out.push(agent);
      }
      walk(node.children);
    }
  };
  walk(nodes);
  return out;
}
