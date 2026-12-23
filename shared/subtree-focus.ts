import type { ProjectTree, TreeNode } from "./tree";
import type { SidebarFilter } from "./sidebar-logic";
import type { SidebarCollapseState } from "./sidebar-state";

export interface FocusFrame {
  readonly key: string;
  readonly label: string;
  readonly folds: SidebarCollapseState;
  readonly previous: {
    readonly offset: number;
    readonly filter: SidebarFilter;
    readonly limits: ReadonlyMap<string, number>;
  };
}

/** Use the sorted, unfiltered forest so pinned and cross-project children retain their lineage. */
export function focusSubtree(blocks: readonly ProjectTree[], key: string): ProjectTree[] {
  function find(nodes: readonly TreeNode[]): TreeNode | undefined {
    for (const node of nodes) {
      if (node.key === key) return node;
      // A separately displayed single chat may live inside a compact workspace in the source.
      if (node.kind === "workspace" && node.agentKey === key) return { kind: "agent", key, children: [] };
      const child = find(node.children);
      if (child) return child;
    }
  }
  for (const block of blocks) {
    const node = find(block.roots);
    if (node) return [{ projectKey: block.projectKey, roots: [node] }];
  }
  return [];
}
