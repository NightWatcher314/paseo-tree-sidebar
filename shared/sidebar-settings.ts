import { z } from "zod";
import { defineSettings } from "@getpaseo/plugin";

export type DensityPreset = "compact" | "standard" | "relaxed";
export type FontScale = "small" | "standard" | "large";
/** "two-line": a row's branch, diff and project details move under its title. */
export type RowLayout = "quiet" | "single" | "two-line";
export type WorktreeBadgeMode = "full" | "icon" | "hidden";
export type SelectionStyle = "accent-bar" | "accent-fill" | "neutral";
export type SearchBarShape = "pill" | "rounded";
export type SearchBarSurface = "normal" | "glass";
export type SidebarSortMode = "last_prompt" | "last_activity" | "manual";
export type TerminalDisplayMode = "chip" | "rows";
/** Where quiet top-level sessions fold into an "Older" group: General only, every project, or nowhere. */
export type OlderSessionsScope = "general" | "all" | "off";

/** The scope in effect: with General hidden, "General only" folds nothing shown, so it is Off. */
export function effectiveOlderScope(settings: { olderSessions: OlderSessionsScope; showGeneral: boolean }): OlderSessionsScope {
  return !settings.showGeneral && settings.olderSessions === "general" ? "off" : settings.olderSessions;
}

export interface DensityValues {
  readonly indentStep: number;
  readonly maxIndentDepth: number;
  readonly rowMinHeight: number;
  readonly rowPaddingY: number;
  readonly rowGap: number;
  readonly projectGapBelow: number;
  readonly projectBlockGap: number;
  readonly titleFontSize: number;
}

/** Spacing and type size come from the density preset; there are no separate knobs for them. */
export const DENSITY_PRESETS: Record<DensityPreset, DensityValues> = {
  compact: {
    indentStep: 16,
    maxIndentDepth: 4,
    rowMinHeight: 32,
    rowPaddingY: 5,
    rowGap: 2,
    projectGapBelow: 2,
    projectBlockGap: 8,
    titleFontSize: 13,
  },
  standard: {
    indentStep: 22,
    maxIndentDepth: 5,
    rowMinHeight: 36,
    rowPaddingY: 7,
    rowGap: 2,
    projectGapBelow: 4,
    projectBlockGap: 12,
    titleFontSize: 14,
  },
  relaxed: {
    indentStep: 24,
    maxIndentDepth: 6,
    rowMinHeight: 40,
    rowPaddingY: 9,
    rowGap: 4,
    projectGapBelow: 6,
    projectBlockGap: 14,
    titleFontSize: 14,
  },
};

export const FONT_SCALE_FACTORS: Record<FontScale, number> = {
  small: 0.85,
  standard: 1,
  large: 1.2,
};

export const SIDEBAR_LIMITS = {
  maxRunningRows: { min: 1, max: 10, step: 1 },
  maxVisibleProjects: { min: 0, max: 20, step: 1 },
  maxVisibleSessions: { min: 0, max: 20, step: 1 },
  olderAfterDays: { min: 1, max: 60, step: 1 },
} as const;

export const SIDEBAR_STEPPER_PRESETS = {
  maxRunningRows: [2, 4, 6, 8],
  maxVisibleProjects: [0, 3, 5, 8, 10],
  maxVisibleSessions: [0, 3, 5, 8, 10],
  olderAfterDays: [3, 7, 14, 30],
} as const;

/** Hover buttons a row can show, in the order they appear; `hoverActions` picks which. */
export const HOVER_ACTIONS = ["level-pin", "rename", "ai-retitle", "copy-ref", "copy-path", "archive"] as const;
export type HoverAction = (typeof HOVER_ACTIONS)[number];
const isHoverAction = (value: unknown): value is HoverAction => (HOVER_ACTIONS as readonly unknown[]).includes(value);

const hostIcon = z.enum(["Server", "Laptop", "Cpu", "Bot", "SquareTerminal"]);
export type HostIcon = z.infer<typeof hostIcon>;

export const sidebarSettingsSchema = z.object({
  // "custom" (before 0.10.0, with its own spacing values) reads as compact; those values are ignored.
  densityPreset: z
    .preprocess((value) => (value === "custom" ? "compact" : value), z.enum(["compact", "standard", "relaxed"]))
    .default("compact")
    .catch("compact"),
  fontScale: z
    .preprocess((value) => (value === "larger" ? "large" : value), z.enum(["small", "standard", "large"]))
    .default("standard")
    .catch("standard"),
  rowLayout: z.enum(["quiet", "single", "two-line"]).default("quiet").catch("quiet"),
  worktreeBadgeMode: z.enum(["full", "icon", "hidden"]).default("full").catch("full"),
  selectionStyle: z.enum(["accent-bar", "accent-fill", "neutral"]).default("accent-bar").catch("accent-bar"),
  showSessionTime: z.boolean().default(false).catch(false),
  showProjectIcons: z.boolean().default(true).catch(true),
  showSearchBar: z.boolean().default(true).catch(true),
  searchBarShape: z.enum(["pill", "rounded"]).default("rounded").catch("rounded"),
  searchBarSurface: z.enum(["normal", "glass"]).default("normal").catch("normal"),
  boldActiveTitle: z.boolean().default(true).catch(true),
  keepActiveVisibleWhenCollapsed: z.boolean().default(true).catch(true),
  keepRunningVisibleWhenCollapsed: z.boolean().default(false).catch(false),
  defaultCollapseSubagents: z.boolean().default(true).catch(true),
  projectSortMode: z.enum(["manual", "last_prompt", "last_activity"]).default("manual").catch("manual"),
  sortMode: z.enum(["last_prompt", "last_activity", "manual"]).default("last_prompt").catch("last_prompt"),
  showHostHeaders: z.boolean().default(false).catch(false),
  /** Saved by server ID so renaming a host does not change its icon. */
  hostIcons: z.record(z.string(), hostIcon.catch("Server")).default({}).catch({}),
  showPinnedSection: z.boolean().default(true).catch(true),
  hideBackgroundOnlyProjects: z.boolean().default(true).catch(true),
  /** The General project for chats outside any project (~/.paseo-chat). Off: not shown, folder not created. */
  showGeneral: z.boolean().default(true).catch(true),
  nestSameProjectDispatches: z.boolean().default(true).catch(true),
  showRunningItems: z.boolean().default(true).catch(true),
  terminalDisplay: z.enum(["chip", "rows"]).default("rows").catch("rows"),
  maxRunningRows: z
    .number()
    .int()
    .min(SIDEBAR_LIMITS.maxRunningRows.min)
    .max(SIDEBAR_LIMITS.maxRunningRows.max)
    .default(4)
    .catch(4),
  maxVisibleProjects: z
    .number()
    .int()
    .min(SIDEBAR_LIMITS.maxVisibleProjects.min)
    .max(SIDEBAR_LIMITS.maxVisibleProjects.max)
    .default(5)
    .catch(5),
  /** Max top-level or direct child sessions shown before folding into "N more"; 0 disables folding. */
  maxVisibleSessions: z
    .number()
    .int()
    .min(SIDEBAR_LIMITS.maxVisibleSessions.min)
    .max(SIDEBAR_LIMITS.maxVisibleSessions.max)
    .default(5)
    .catch(5),
  showOpenPanels: z.boolean().default(true).catch(true),
  groupClosedSessions: z.boolean().default(true).catch(true),
  olderSessions: z.enum(["general", "all", "off"]).default("general").catch("general"),
  olderAfterDays: z
    .number()
    .int()
    .min(SIDEBAR_LIMITS.olderAfterDays.min)
    .max(SIDEBAR_LIMITS.olderAfterDays.max)
    .default(7)
    .catch(7),
  // Saved lists may name buttons that are gone ("panes", before 0.10.0); those are dropped.
  hoverActions: z
    .preprocess((value) => (Array.isArray(value) ? value.filter(isHoverAction) : value), z.array(z.enum(HOVER_ACTIONS)))
    .default(["level-pin", "rename", "archive"])
    .catch(["level-pin", "rename", "archive"]),
});

export type SidebarSettings = z.infer<typeof sidebarSettingsSchema>;

export const DEFAULT_SIDEBAR_SETTINGS: SidebarSettings = sidebarSettingsSchema.parse({});

export const sidebarSettings = defineSettings({
  id: "sidebar",
  scope: "host",
  version: 1,
  schema: sidebarSettingsSchema,
});

export function patchSidebarSetting<K extends keyof SidebarSettings>(
  current: SidebarSettings,
  key: K,
  value: SidebarSettings[K],
): SidebarSettings {
  return { ...current, [key]: value };
}

function sameHoverActions(a: readonly HoverAction[], b: readonly HoverAction[]): boolean {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  return HOVER_ACTIONS.every((id) => a.includes(id) === b.includes(id));
}

export function sameSidebarSettings(a: SidebarSettings, b: SidebarSettings): boolean {
  if (a === b) return true;
  const keys = Object.keys(DEFAULT_SIDEBAR_SETTINGS) as (keyof SidebarSettings)[];
  for (const key of keys) {
    if (key === "hoverActions") {
      if (!sameHoverActions(a.hoverActions, b.hoverActions)) return false;
    } else if (key === "hostIcons") {
      const ids = Object.keys(a.hostIcons);
      if (ids.length !== Object.keys(b.hostIcons).length || ids.some((id) => a.hostIcons[id] !== b.hostIcons[id])) return false;
    } else if (a[key] !== b[key]) {
      return false;
    }
  }
  return true;
}

/** Number of settings whose current value differs from `DEFAULT_SIDEBAR_SETTINGS`. */
export function countCustomizedSettings(settings: SidebarSettings): number {
  const keys = Object.keys(DEFAULT_SIDEBAR_SETTINGS) as (keyof SidebarSettings)[];
  let count = 0;
  for (const key of keys) {
    if (key === "hoverActions") {
      if (!sameHoverActions(settings.hoverActions, DEFAULT_SIDEBAR_SETTINGS.hoverActions)) count += 1;
    } else if (key === "hostIcons") {
      if (Object.keys(settings.hostIcons).length) count += 1;
    } else if (settings[key] !== DEFAULT_SIDEBAR_SETTINGS[key]) {
      count += 1;
    }
  }
  return count;
}

export interface SidebarGeometry {
  readonly titleLine: number;
  readonly titleFontSize: number;
  readonly subFontSize: number;
  readonly subLine: number;
  readonly rowMinHeight: number;
  readonly rowPaddingY: number;
  readonly rowGap: number;
  readonly lineGap: number;
  readonly projectGapBelow: number;
  readonly projectBlockGap: number;
  readonly indentStep: number;
  readonly maxIndentDepth: number;
  /** Center of a host, an ungrouped project or a top pin. */
  readonly outerX: number;
  /** Project column, also the origin of its tree connectors. */
  readonly x0: number;
  readonly elbowY: number;
  clampedDepth(depth: number): number;
  connectorX(column: number): number;
  slotX(depth: number): number;
}

/** Give active and worktree stripes room to the left of a top pin's provider. */
export const PINNED_GUTTER = 6;

export function pinnedGeometry(g: SidebarGeometry): SidebarGeometry {
  const root = g.outerX + PINNED_GUTTER;
  // There is no parent connector above a top pin. Its first child starts under the provider.
  return {
    ...g,
    x0: 0,
    connectorX: (column) => column === 0 ? 0 : root + (g.clampedDepth(column) - 1) * g.indentStep,
    slotX: (depth) => root + g.clampedDepth(depth) * g.indentStep - 8,
  };
}

/** Paseo's default `theme.fontSize.base` when Interface font size is at Standard (14px). */
export const HOST_DEFAULT_BASE_FONT_SIZE = 14;

export function computeGeometry(
  settings: Pick<SidebarSettings, "densityPreset"> & {
    readonly fontScale?: FontScale;
    readonly hostBaseFontSize?: number;
    readonly showHostHeaders?: boolean;
  },
): SidebarGeometry {
  const density = DENSITY_PRESETS[settings.densityPreset] ?? DENSITY_PRESETS.compact;
  const pluginScale = FONT_SCALE_FACTORS[settings.fontScale ?? "standard"] ?? 1;
  const hostBase = settings.hostBaseFontSize;
  const hostScale =
    typeof hostBase === "number" && Number.isFinite(hostBase) && hostBase > 0
      ? Math.max(0.75, Math.min(1.75, hostBase / HOST_DEFAULT_BASE_FONT_SIZE))
      : 1;
  const scale = pluginScale * hostScale;
  const titleFontSize = scale === 1 ? density.titleFontSize : Math.max(11, Math.round(density.titleFontSize * scale));
  const subFontSize = scale === 1 ? 11 : Math.max(10, Math.round(11 * scale));
  const titleLine =
    scale === 1
      ? Math.max(18, titleFontSize + 6)
      : Math.max(16, Math.round(titleFontSize * 1.45));
  const subLine = scale === 1 ? 16 : Math.max(14, subFontSize + (scale < 1 ? 4 : 5));
  const rowMinHeight =
    scale < 1
      ? Math.max(28, titleLine + density.rowPaddingY * 2)
      : Math.max(density.rowMinHeight, titleLine + density.rowPaddingY * 2);
  const lineGap = density.rowPaddingY <= 5 ? 2 : 4;
  const outerX = 10;
  const x0 = outerX + (settings.showHostHeaders ? density.indentStep : 0);
  const elbowY = density.rowPaddingY + titleLine / 2;
  const maxIndentDepth = density.maxIndentDepth;
  const indentStep = density.indentStep;

  const clampedDepth = (depth: number) => Math.max(0, Math.min(depth, maxIndentDepth));
  // Columns: 0 is the project icon center (x0); c >= 1 aligns under depth c-1's leading slot.
  // Depth is capped at maxIndentDepth, so valid connector columns run 0..maxIndentDepth.
  const connectorX = (column: number) => x0 + Math.max(0, Math.min(column, maxIndentDepth)) * indentStep;
  // Leading 16px slot at `depth`: its center lands on column `clampedDepth(depth) + 1`,
  // except when already clamped beyond maxIndentDepth where it stays at maxIndentDepth's slot.
  const slotX = (depth: number) => x0 + (clampedDepth(depth) + 1) * indentStep - 8;

  return {
    titleLine,
    titleFontSize,
    subFontSize,
    subLine,
    rowMinHeight,
    rowPaddingY: density.rowPaddingY,
    rowGap: density.rowGap,
    lineGap,
    projectGapBelow: density.projectGapBelow,
    projectBlockGap: density.projectBlockGap,
    indentStep,
    maxIndentDepth,
    outerX,
    x0,
    elbowY,
    clampedDepth,
    connectorX,
    slotX,
  };
}
