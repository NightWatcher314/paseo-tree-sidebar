import type { ContextMenuItem } from "./context-menu";

type Entry = ContextMenuItem | "more" | "back";

/** Only project headers, workspace rows and chat rows have a second page.
 * Keep the flat action descriptors (including disabled reasons and handlers) at the call site. */
export function contextMenuPages(items: readonly ContextMenuItem[]) {
  const actions = new Map(items.map((item) => [item.id, item]));
  const project = actions.has("new-session") && actions.has("toggle-project");
  const session = actions.has("project-pin") ||
    (actions.has("pin") && actions.has("rename") && actions.has("archive"));
  if (!project && !session) return null;

  const main: Entry[] = [];
  const more: Entry[] = ["back"];
  function append(page: Entry[], ids: readonly string[]) {
    let separate = page.length > 0;
    for (const id of ids) {
      const item = actions.get(id);
      if (!item) continue;
      page.push({ ...item, separatorBefore: separate });
      separate = false;
      actions.delete(id);
    }
  }

  if (project) {
    append(main, ["new-session", "toggle-project", "toggle-project-pin", "mark-read"]);
    append(more, ["move-up", "move-down"]);
  } else {
    actions.delete("toggle-children"); // Already available on the row.
    append(main, ["resume-workspace", "main-chat", "pin", "project-pin", "rename", "mark-read", "mark-unread"]);
    append(more, ["focus-session", "select", "ai-retitle"]);
    append(main, ["nest-workspace", "unnest-workspace"]);
    append(more, ["move-up", "move-down"]);
    append(more, ["workspace-main", "pin-group", "pin-chat", "level-pin"]);
  }
  append(more, ["copy-path", "copy-ref"]);
  // Preserve any additional row actions, keeping destructive actions at the end.
  const rest = [...actions.values()].filter((item) => item.id !== "archive");
  append(more, rest.filter((item) => !item.danger).map((item) => item.id));
  append(more, rest.filter((item) => item.danger).map((item) => item.id));
  if (more.length > 1) main.push("more");
  append(main, ["archive"]);
  return { main, more };
}
