// Every reorderable sibling list in the sidebar, as a drag group and the channel that saves it.
// Drags and the Move up / Move down menu items go through the same channel, so both share one
// set of permissions and the same slot rules. Pure: no React, so tests import it directly.
import type { Band, BandIndex } from "../../shared/ordered-list";
import type { PinGroup, PinGroupAction } from "../../shared/pin-groups";
import { mergeVisibleOrder, placeAt } from "../../shared/project-order";
import { displayedOrder, reorderSection, sectionSaved } from "../sidebar-visibility";
import type { DragChannel, DragDrop } from "./use-sidebar-drag";

/** Loose workspace pins in the pinned section. */
export const PINNED_GROUP = "pinned";
/** The pin groups themselves. */
export const PIN_GROUPS = "pin-groups";
const PIN_MEMBERS = "pin-members:";
/** The visible members of one pin group. */
export const pinMembersGroup = (id: string) => PIN_MEMBERS + id;

const HOSTS = "hosts";
const PROJECTS = "projects:";
const ROWS = "rows:";
const BANDS: readonly Band[] = ["locked", "pinned", "normal"];

const bandGroup = (scope: string, band: Band) => `${scope}:${band}`;
const pinBand = (pinned: boolean): Band => pinned ? "pinned" : "normal";

/** `hosts:pinned` or `hosts:normal`. */
export const hostBandGroup = (pinned: boolean) => bandGroup(HOSTS, pinBand(pinned));
/** `projects:<host>:pinned|normal`. Without host sections the host part is empty. */
export const projectBandGroup = (host: string | null, pinned: boolean) => bandGroup(PROJECTS + (host ?? ""), pinBand(pinned));
/** `rows:<parent group>:locked|pinned|normal`. The parent group is the saved node order group. */
export const rowBandGroup = (parentGroup: string, band: Band) => bandGroup(ROWS + parentGroup, band);

/** Splits a band group into its scope and band. Pin section groups have no band. */
export function parseBandGroup(group: string): { scope: string; band: Band } | null {
  const at = group.lastIndexOf(":");
  const band = group.slice(at + 1) as Band;
  return at > 0 && BANDS.includes(band) ? { scope: group.slice(0, at), band } : null;
}

export interface SidebarChannelInput {
  /** Manual project sort, outside search, focus and selection. */
  readonly canDragProjects: boolean;
  /** Manual row sort, outside search, focus and selection. */
  readonly canDragSessions: boolean;
  /** Pinned bands follow their own order in every sort mode, outside search, focus and selection. */
  readonly canReorderPins: boolean;
  readonly showPinnedSection: boolean;
  /** Host sections are shown, outside search, focus and selection. Hosts have no automatic sort. */
  readonly canReorderHosts: boolean;

  /** Host server ids in display order, pinned first. */
  readonly hosts: readonly string[];
  readonly pinnedHosts: readonly string[];
  /** The saved manual host order. */
  readonly savedHosts: readonly string[];
  saveHosts(hosts: readonly string[]): void;
  moveHostPin(hostId: string, neighbor: string, after: boolean): void;

  /** Displayed projects, pinned first within each host. */
  readonly blocks: readonly { readonly projectKey: string }[];
  hostOf(projectKey: string): string | null;
  rootOf(projectKey: string): string;
  /** Every project order key where the sidebar puts it now, hidden ones included. */
  readonly baseOrder: readonly string[];
  readonly hiddenRoots: ReadonlySet<string>;
  readonly pinnedProjectRoots: ReadonlySet<string>;
  saveProjectOrder(order: readonly string[]): void;
  moveProjectPin(key: string, neighbor: string, after: boolean): void;

  /** Every sibling of a row group in its manual order, before pins are lifted. */
  rowSiblings(parentGroup: string, moving: readonly string[]): readonly string[];
  /** The rows a parent group shows now, in display order, for menu moves. */
  visibleRows(parentGroup: string): readonly string[];
  /** A row's band among its siblings. */
  rowBand(key: string): Band;
  saveRowOrder(parentGroup: string, order: readonly string[]): void;
  /** Chat pins are stored oldest first and shown newest first, like top pins. */
  isChatPin(key: string): boolean;
  /** Moves a level pin. `after` addresses the reversed (newest first) display. */
  moveLevelPin(key: string, neighbor: string, after: boolean): void;

  readonly pinGroups?: readonly PinGroup[];
  /** The members a pin group shows, in order. Offline members stay out. */
  pinMembers(groupId: string): readonly string[];
  editPinGroups(action: PinGroupAction): void;
  /** Loose top pins as displayed, newest first. */
  readonly loosePins: readonly string[];
  moveTopPin(key: string, neighbor: string, after: boolean, visibleOrder: readonly string[]): void;
}

export interface SidebarChannels {
  resolveChannel(group: string): DragChannel | null;
  canMove(group: string): boolean;
  /** Moves `key` one place up (-1) or down (+1) among the keys its band shows. */
  moveItem(group: string, key: string, delta: -1 | 1): void;
  /** Where `key` sits among the keys its band shows. Computed on demand, for menus. */
  placeOf(group: string, key: string): BandIndex | null;
}

/** A drop next to the crossed sibling. The end of a visible batch goes before its first hidden member. */
function beforeKey(keys: readonly string[], { neighbor, after }: DragDrop): string | null | undefined {
  const index = keys.indexOf(neighbor);
  if (index < 0) return undefined;
  return after ? keys[index + 1] ?? null : neighbor;
}

export function createSidebarChannels(input: SidebarChannelInput): SidebarChannels {
  const pinnedHosts = new Set(input.pinnedHosts);
  const projectPinned = (projectKey: string) => input.pinnedProjectRoots.has(input.rootOf(projectKey));
  // Pinned and hidden projects keep their manual slots, so unpinning returns a project to its place.
  const fixedRoots = input.pinnedProjectRoots.size
    ? new Set([...input.hiddenRoots, ...input.pinnedProjectRoots]) : input.hiddenRoots;

  const hostChannel = (band: Band): DragChannel | null => {
    if (band === "pinned") {
      return { canReorder: input.canReorderHosts, onDrop: ({ key, neighbor, after }) => input.moveHostPin(key, neighbor, after) };
    }
    if (band !== "normal") return null;
    return {
      canReorder: input.canReorderHosts,
      // Pinned and offline hosts keep their saved slots.
      onDrop({ key, visibleKeys, toIndex }) {
        const all = displayedOrder(input.hosts.filter((host) => !pinnedHosts.has(host)), input.savedHosts);
        const next = mergeVisibleOrder(all, placeAt(visibleKeys, [], key, toIndex));
        if (next) input.saveHosts(next);
      },
    };
  };

  const projectChannel = (scope: string, band: Band): DragChannel | null => {
    const host = scope.slice(PROJECTS.length) || null;
    if (band === "pinned") {
      return {
        canReorder: input.canReorderPins,
        onDrop: ({ key, neighbor, after }) => input.moveProjectPin(input.rootOf(key), input.rootOf(neighbor), after),
      };
    }
    if (band !== "normal") return null;
    return {
      canReorder: input.canDragProjects,
      // Within the project's host section; other hosts' places are left as they are.
      onDrop({ key, visibleKeys, toIndex }) {
        const next = placeAt(visibleKeys.map(input.rootOf), sectionSaved(input.baseOrder, host), input.rootOf(key), toIndex);
        input.saveProjectOrder(reorderSection(input.baseOrder, next, host, fixedRoots));
      },
    };
  };

  const rowChannel = (parentGroup: string, band: Band): DragChannel | null => {
    // Closed groups and focus frames have no saved order of their own.
    if (band === "locked" || parentGroup.startsWith("closed:") || parentGroup === "focus") return null;
    if (band === "pinned") {
      return {
        canReorder: input.canReorderPins,
        // Workspace priorities show oldest first, as stored. The move addresses the reversed display.
        onDrop: ({ key, neighbor, after }) => input.moveLevelPin(key, neighbor, input.isChatPin(key) ? after : !after),
      };
    }
    return {
      canReorder: input.canDragSessions,
      // Pinned, paged and inactive rows keep their manual slots.
      onDrop({ key, visibleKeys, toIndex }) {
        const next = mergeVisibleOrder(input.rowSiblings(parentGroup, visibleKeys), placeAt(visibleKeys, [], key, toIndex));
        if (next) input.saveRowOrder(parentGroup, next);
      },
    };
  };

  const pinListChannel = (group: string): DragChannel | null => {
    const groups = input.pinGroups;
    const usable = input.canReorderPins && input.showPinnedSection && !!groups;
    if (group === PIN_GROUPS) {
      return {
        canReorder: usable,
        onDrop(drop) {
          if (!groups) return;
          const ids = groups.map((g) => g.id);
          const before = ids.includes(drop.key) ? beforeKey(ids, drop) : undefined;
          if (before !== undefined) input.editPinGroups({ type: "move-group", id: drop.key, beforeId: before });
        },
      };
    }
    const groupId = group.slice(PIN_MEMBERS.length);
    return {
      canReorder: usable,
      onDrop(drop) {
        const keys = groups?.find((g) => g.id === groupId)?.keys;
        const before = keys?.includes(drop.key) ? beforeKey(keys, drop) : undefined;
        if (before !== undefined) input.editPinGroups({ type: "move-pin", key: drop.key, groupId, beforeKey: before });
      },
    };
  };

  const resolveChannel = (group: string): DragChannel | null => {
    if (group === PINNED_GROUP) {
      return {
        canReorder: input.canReorderPins,
        onDrop: ({ key, neighbor, after }) => input.moveTopPin(key, neighbor, after, input.loosePins),
      };
    }
    if (group === PIN_GROUPS || group.startsWith(PIN_MEMBERS)) return pinListChannel(group);
    const parsed = parseBandGroup(group);
    if (!parsed) return null;
    const { scope, band } = parsed;
    if (scope === HOSTS) return hostChannel(band);
    if (scope.startsWith(PROJECTS)) return projectChannel(scope, band);
    if (scope.startsWith(ROWS)) return rowChannel(scope.slice(ROWS.length), band);
    return null;
  };

  /** What a band shows, for menu moves. */
  const bandKeys = (group: string): readonly string[] => {
    if (group === PINNED_GROUP) return input.loosePins;
    if (group === PIN_GROUPS) return input.pinGroups?.map((g) => g.id) ?? [];
    if (group.startsWith(PIN_MEMBERS)) return input.pinMembers(group.slice(PIN_MEMBERS.length));
    const parsed = parseBandGroup(group);
    if (!parsed || parsed.band === "locked") return [];
    const { scope, band } = parsed;
    const pinned = band === "pinned";
    if (scope === HOSTS) return input.hosts.filter((host) => pinnedHosts.has(host) === pinned);
    if (scope.startsWith(PROJECTS)) {
      return input.blocks
        .filter((b) => projectBandGroup(input.hostOf(b.projectKey), projectPinned(b.projectKey)) === group)
        .map((b) => b.projectKey);
    }
    if (scope.startsWith(ROWS)) return input.visibleRows(scope.slice(ROWS.length)).filter((key) => input.rowBand(key) === band);
    return [];
  };

  return {
    resolveChannel,
    canMove: (group) => resolveChannel(group)?.canReorder === true,
    moveItem(group, key, delta) {
      const channel = resolveChannel(group);
      if (!channel?.canReorder) return;
      const visibleKeys = bandKeys(group);
      const fromIndex = visibleKeys.indexOf(key);
      const toIndex = fromIndex + delta;
      const neighbor = visibleKeys[toIndex];
      if (fromIndex < 0 || neighbor === undefined) return;
      channel.onDrop({ key, neighbor, after: delta > 0, visibleKeys, fromIndex, toIndex });
    },
    placeOf(group, key) {
      const keys = bandKeys(group);
      const index = keys.indexOf(key);
      return index < 0 ? null : { index, last: keys.length - 1 };
    },
  };
}
