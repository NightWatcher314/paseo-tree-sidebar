import { latestActivityDay } from "../../shared/sidebar-logic";
import type { TreeNode } from "../../shared/tree";
import type { SidebarSearchIndex } from "./use-sidebar-index";
import type { ViewOptionsProps } from "./view-options";
import type { ViewPage } from "./header-panel";

/** A bounded preview built from the actual membership, never the current search results or page. */
export function activityPreview(page: ViewPage | null, data: {
  inactiveByProject: ReadonlyMap<string, readonly TreeNode[]> | null;
  topPinSet: ReadonlySet<string>;
  workspaceProject: ReadonlyMap<string, string>;
  searchIndex: SidebarSearchIndex;
  agentDay: ReadonlyMap<string, number>;
  backgroundWorkMap: ReadonlyMap<string, number>;
}): ViewOptionsProps["affected"] {
  if (page !== "pins" && page !== "idle") return;
  const { inactiveByProject, topPinSet, workspaceProject, searchIndex, agentDay, backgroundWorkMap } = data;
  const items: { title: string; detail?: string; days?: number }[] = [];
  let count = 0;
  if (page === "pins") {
    for (const key of topPinSet) {
      const meta = searchIndex.rowMeta.get(key);
      if (!meta) continue;
      count++;
      if (items.length < 3) items.push({
        title: meta.title, detail: searchIndex.projectMeta.get(workspaceProject.get(key) ?? "")?.name,
      });
    }
  } else if (inactiveByProject) {
    const today = Math.floor(Date.now() / 86_400_000);
    for (const [project, rows] of inactiveByProject) {
      count += rows.length;
      for (const node of rows) {
        if (items.length === 3) break;
        const title = searchIndex.rowMeta.get(node.key)?.title;
        if (!title) continue;
        const last = latestActivityDay(node, agentDay, backgroundWorkMap);
        items.push(Number.isFinite(last)
          ? { title, days: Math.max(0, today - last) }
          : { title, detail: searchIndex.projectMeta.get(project)?.name });
      }
    }
  }
  return { count, items };
}
