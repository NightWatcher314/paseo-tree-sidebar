// Which projects Tree Sidebar shows, and where hidden ones keep their place (U-1). Pure: no
// React or react-native, so tests import it directly.
import { legacyRoot, projectOrderKey } from "../shared/project-order";
import { hiddenProjectKey, type HiddenProject } from "../shared/project-rpc";
import { capSessionNodes } from "../shared/sidebar-logic";
import type { Activity } from "../shared/workspace-activity";
import { isNoProjectKey, type ProjectTree } from "../shared/tree";
export { foldedHostStatus } from "../shared/workspace-activity";

/** Host-scoped keys of the hidden projects: ids alone can repeat across hosts. */
export function hiddenKeySet(hidden: readonly HiddenProject[]): ReadonlySet<string> {
  return new Set(hidden.map((h) => hiddenProjectKey(h.hostId, h.projectId)));
}

/** Whether a project is hidden, by host AND id. */
export function isHiddenProject(ref: { hostId: string; id: string }, hiddenKeys: ReadonlySet<string>): boolean {
  return hiddenKeys.has(hiddenProjectKey(ref.hostId, ref.id));
}

/** The project blocks to draw: known projects that are not hidden, in the given order. */
export function visibleProjectBlocks<B extends { projectKey: string }>(
  blocks: readonly B[],
  projectRefs: ReadonlyMap<string, { hostId: string; id: string }>,
  hiddenKeys: ReadonlySet<string>,
  hiddenGeneral?: ReadonlyMap<string, boolean>,
  backgroundOnly?: ReadonlySet<string>,
): B[] {
  return blocks.filter((b) => {
    if (isNoProjectKey(b.projectKey)) return true;
    const ref = projectRefs.get(b.projectKey);
    return ref !== undefined && !hiddenGeneral?.has(b.projectKey)
      && !isHiddenProject(ref, hiddenKeys) && !backgroundOnly?.has(b.projectKey);
  });
}

export interface EmptyProjectScope {
  ownHost: string | null;
  /** After manual hides and filters, before folding hosts or paging projects. */
  blocks: readonly ProjectTree[];
  aliases: ReadonlyMap<string, string>;
  chatProjects: ReadonlyMap<string, boolean>;
  pinnedProjects: ReadonlySet<string>;
}

export interface EmptyProject {
  key: string;
  hostId: string;
  projectId: string;
  name: string;
  rootPath: string;
}

/** Workspace ownership includes rows moved to the sidebar, background work and archives in flight. */
export function emptyProjects(
  scope: EmptyProjectScope,
  projects: readonly { key: string; title: string | null; items: readonly { key: string; hostId: string; id: string }[] }[],
  workspaceOwners: readonly { key: string }[],
): EmptyProject[] {
  const { ownHost, aliases, blocks, pinnedProjects, chatProjects } = scope;
  if (ownHost === null) return [];
  const occupied = new Set(workspaceOwners.map(({ key }) => aliases.get(key) ?? key));
  const local = new Map<string, EmptyProject>();
  for (const { key: rootPath, title, items } of projects) {
    if (!rootPath || pinnedProjects.has(projectOrderKey(ownHost, rootPath))) continue;
    for (const { hostId, key, id } of items) {
      if (hostId !== ownHost || isNoProjectKey(key) || chatProjects.has(key) || aliases.has(key) || occupied.has(key)) continue;
      local.set(key, { key, hostId, projectId: id, rootPath, name: title || id });
    }
  }
  const result: EmptyProject[] = [];
  for (const { projectKey, roots, idle } of blocks) {
    const project = local.get(projectKey);
    if (project && !roots.length && !idle?.length) result.push(project);
  }
  return result;
}

// Hosts start open. Save only explicit folds alongside the other group flags.
const HOST_FOLD = "host-folded:";
export const hostFoldKey = (hostId: string) => HOST_FOLD + hostId;

/** Opening a child group must not rebuild the host layout or the selection index. */
export function foldedHostIds(groupKeys: readonly string[], previous: ReadonlySet<string>): ReadonlySet<string> {
  const ids = groupKeys.filter((key) => key.startsWith(HOST_FOLD)).map((key) => key.slice(HOST_FOLD.length));
  return ids.length === previous.size && ids.every((id) => previous.has(id)) ? previous : new Set(ids);
}

/**
 * Keep a header for folded hosts, but exclude their projects from both rendering and selection.
 * Sections follow `hostOrder` (pinned and manually ordered hosts); hosts it does not list follow.
 */
export function projectSections<B extends { projectKey: string }>(
  blocks: readonly B[],
  hostOf: ((projectKey: string) => string | null) | null,
  folded: ReadonlySet<string>,
  generalHosts: readonly string[] = [],
  hostOrder: readonly string[] = [],
) {
  if (!hostOf) return { sections: [{ host: null, projects: blocks, collapsed: false }], displayBlocks: blocks };
  const byHost = new Map<string | null, B[]>();
  for (const block of blocks) {
    const host = hostOf(block.projectKey);
    const group = byHost.get(host);
    if (group) group.push(block);
    else byHost.set(host, [block]);
  }
  for (const host of generalHosts) if (!byHost.has(host)) byHost.set(host, []);
  const rank = new Map(hostOrder.map((host, i) => [host, i]));
  const rankOf = (host: string | null) => rank.get(host ?? "") ?? hostOrder.length;
  const sections = Array.from(byHost, ([host, projects]) => ({
    host, projects, collapsed: host !== null && folded.has(host),
  })).sort((a, b) => rankOf(a.host) - rankOf(b.host));
  const displayBlocks = sections.flatMap((s) => s.collapsed ? [] : s.projects);
  return { sections, displayBlocks };
}

/** Folded hosts still summarize every project. Only open pages contribute rows to selection. */
export function capProjectSections(
  sections: readonly { host: string | null; collapsed: boolean; projects: readonly ProjectTree[] }[],
  options: {
    threshold: number;
    limits: ReadonlyMap<string, number>;
    isLevelPinned(key: string): boolean;
    isActive(key: string): boolean;
    activity: ReadonlyMap<string, Activity>;
  },
) {
  const displayBlocks: ProjectTree[] = [];
  const pages = sections.map(section => {
    const group = `projects:${section.host ?? ""}`;
    const cap = capSessionNodes(section.projects, {
      threshold: section.collapsed ? 0 : options.threshold,
      limit: options.limits.get(group),
      isLevelPinned: options.isLevelPinned,
      isActive: options.isActive,
      // All project marks, including unread, qualify for automatic reveal.
      isUrgent: project => options.activity.has(project.projectKey),
    });
    if (!section.collapsed) displayBlocks.push(...cap.visible);
    return { ...section, group, cap };
  });
  return { sections: pages, displayBlocks };
}

/** Only the displayed page may move. This also fixes unsaved auto-hidden and offline slots. */
export function hiddenProjectRoots(
  baseOrder: readonly string[],
  displayed: readonly { projectKey: string }[],
  rootOf: (key: string) => string,
) {
  const hidden = new Set(baseOrder);
  for (const block of displayed) hidden.delete(rootOf(block.projectKey));
  return hidden;
}

/**
 * Keeps hidden projects where they were in the saved order. Reordering only sees the shown
 * projects, so the order built from them (move / placeAt) would push every hidden one to the end.
 * Here each hidden key keeps its old slot and the shown keys fill the other slots in their new
 * order; anything left over follows. Keys are project root folders, as in the saved order.
 */
export function keepHiddenSlots(next: readonly string[], previous: readonly string[], hidden: ReadonlySet<string>): string[] {
  if (hidden.size === 0) return [...next];
  const rest = next.filter((key) => !hidden.has(key));
  const out: string[] = [];
  const seen = new Set<string>();
  let i = 0;
  for (const key of previous) {
    if (hidden.has(key)) {
      if (!seen.has(key)) {
        seen.add(key);
        out.push(key);
      }
    } else if (i < rest.length) {
      out.push(rest[i++]);
    }
  }
  out.push(...rest.slice(i));
  for (const key of next) {
    if (hidden.has(key) && !seen.has(key)) {
      seen.add(key);
      out.push(key);
    }
  }
  return out;
}

/** The host an order key names (`projectOrderKey`); null for a key saved before hosts were told apart. */
export function orderKeyHost(key: string): string | null {
  if (legacyRoot(key) !== null) return null;
  const [hostId] = JSON.parse(key) as [string, string];
  return hostId;
}

/**
 * The saved order after reordering one host's section. `next` is that section's new order (the
 * shown keys first, as move / placeAt build it from `sectionSaved`); `host` is the section's host,
 * or null when the sidebar has no sections and every key is in the one list.
 *
 * Only the slots of the section's own keys are refilled, hidden ones keeping theirs
 * (`keepHiddenSlots`); every other host's keys, hidden or not, stay exactly where they were.
 * Section keys the saved order did not have yet follow at the end.
 */
export function reorderSection(
  saved: readonly string[],
  next: readonly string[],
  host: string | null,
  hidden: ReadonlySet<string>,
): string[] {
  if (host === null) return keepHiddenSlots(next, saved, hidden);
  const inSection = (key: string) => orderKeyHost(key) === host;
  const filled = keepHiddenSlots(next.filter(inSection), saved.filter(inSection), hidden);
  const out: string[] = [];
  let i = 0;
  for (const key of saved) {
    if (!inSection(key)) out.push(key);
    else if (i < filled.length) out.push(filled[i++]);
  }
  out.push(...filled.slice(i));
  return out;
}

/** The section-only part of the saved order, to build a section's `next` from (move / placeAt). */
export function sectionSaved(saved: readonly string[], host: string | null): string[] {
  return host === null ? [...saved] : saved.filter((key) => orderKeyHost(key) === host);
}

/**
 * Every project's order key where the sidebar shows it now, hidden ones included: the projects
 * the saved order itself, keys no project has now (an offline host's) staying in place, then the
 * projects it does not name yet, in their default order (`keys`), last as the sidebar puts them.
 * Reordering starts from this rather than the saved order alone, which may not name a project
 * (never saved, or added since): a hidden project it did not name would lose its slot and come
 * back last, as a new project does.
 */
export function displayedOrder(keys: readonly string[], saved: readonly string[]): string[] {
  const named = new Set(saved);
  const fresh = [...new Set(keys)].filter((key) => !named.has(key));
  return [...named, ...fresh];
}

/**
 * Moves the items whose order key is in `last` to the end, unless the saved order names them: the
 * General project sits under every project until it is moved (then its place is saved).
 */
export function unsavedLast<T>(items: readonly T[], keyOf: (item: T) => string, last: ReadonlySet<string>, saved: readonly string[]): T[] {
  if (last.size === 0) return [...items];
  const named = new Set(saved);
  const moves = (item: T) => last.has(keyOf(item)) && !named.has(keyOf(item));
  return [...items.filter((item) => !moves(item)), ...items.filter(moves)];
}
