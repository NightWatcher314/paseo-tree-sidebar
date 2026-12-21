import { Platform, Pressable, Text, View, useWindowDimensions } from "react-native";
import { useTranslation } from "@getpaseo/plugin/client";
import { Icon } from "@getpaseo/plugin/client/ui";
import { SIDEBAR_LIMITS, SIDEBAR_STEPPER_PRESETS, effectiveOlderScope, type ProjectSortMode, type SidebarSettings, type SidebarSortMode } from "../../shared/sidebar-settings";
import { isDark, withAlpha, type Palette } from "../look";
import type { PatchSettingOptions } from "./use-sidebar-prefs";
import { extText } from "./ext-strings";
import { viewOptionsText } from "./view-options-strings";

// React Native Web can discard checked state and title when rendering a Pressable.
function checkedRef(checked?: boolean, title?: string) {
  if (Platform.OS !== "web" || checked === undefined) return;
  return (node: View | null) => {
    const button = node as unknown as { setAttribute(key: string, value: string): void } | null;
    button?.setAttribute("aria-checked", String(checked));
    if (title) button?.setAttribute("title", title);
  };
}

type Radio = { focus(): void; click(): void };
const radioKeys = Platform.OS === "web" ? {
  onKeyDown(e: { key: string; target: Radio; currentTarget: { querySelectorAll(s: string): ArrayLike<Radio> };
    preventDefault(): void; stopPropagation(): void }) {
    const delta = e.key === "ArrowRight" || e.key === "ArrowDown" ? 1 :
      e.key === "ArrowLeft" || e.key === "ArrowUp" ? -1 : 0;
    if (!delta) return;
    const items = Array.from(e.currentTarget.querySelectorAll("[role=radio]"));
    const index = items.indexOf(e.target);
    if (index === -1) return;
    e.preventDefault();
    e.stopPropagation();
    const next = items[(index + delta + items.length) % items.length];
    next.focus();
    next.click();
  },
} : {};

export interface ViewOptionsProps {
  p: Palette;
  compact: boolean;
  settings: SidebarSettings;
  page: "view" | "pins" | "idle" | "settings";
  onPage(page: "pins" | "idle"): void;
  onPatch(patch: Partial<SidebarSettings>, options?: PatchSettingOptions): void;
  onOrder?(kind: "project" | "row"): void;
  focusedSubtree: boolean;
  filtering: boolean;
  multiHost: boolean;
  hasProjects?: boolean;
  allProjectsCollapsed?: boolean;
  onToggleAllProjects?(): void;
  onOpenSettings?(): void;
  affected?: { count: number; items: readonly { title: string; detail?: string; days?: number }[] };
}

const row = { flexDirection: "row", alignItems: "center" } as const;
const rowOrder = ["last_prompt", "last_activity", "manual"] as const;
const projectOrder = ["last_prompt", "last_activity", "frecency", "manual"] as const;
const sortHints = {
  last_prompt: "inputHint",
  last_activity: "activityHint",
  frecency: "frecencyHint",
  manual: "manualHint",
} as const;
const pinHints = { top: "topHint", both: "bothHint", local: "localHint" } as const;
const dayPresets = [1, 3, 7, 14] as const;
type PressState = { pressed: boolean; hovered?: boolean };

function Affected({ p, compact, page, affected }: Pick<ViewOptionsProps, "p" | "compact" | "page" | "affected">) {
  const { t } = useTranslation(viewOptionsText);
  const { t: text } = useTranslation(extText);
  if (!affected) return null;
  const { count, items } = affected;
  const preview = items.slice(0, 3);
  const pins = page === "pins";
  const muted = { color: p.muted, fontSize: 12, lineHeight: 18 };
  return (
    <View style={{ marginTop: 13, marginHorizontal: 10, borderTopWidth: 1, borderTopColor: p.guide, paddingTop: 8 }}>
      <Text accessibilityLiveRegion="polite" style={{ ...muted, fontWeight: "500", marginBottom: 3 }}>
        {t(pins ? "pinned" : "matching")} · {count === 1 ? t("workspace") : t("workspaces", { n: count })}
      </Text>
      {preview.map(({ title, detail, days }, i) => (
        <View key={i} style={{ ...row, gap: 8, minHeight: compact ? 33 : 30 }}>
          <Icon name={pins ? "Layers" : "History"} size={14} color={p.muted} />
          <Text numberOfLines={1} style={{ color: p.foreground, fontSize: 12.5, flex: 1 }}>{title}</Text>
          {days !== undefined || detail ? (
            <Text numberOfLines={1} style={{ ...muted, fontSize: 11.5, maxWidth: "42%" }}>
              {days !== undefined ? text("daysAgo", { n: days }) : detail}
            </Text>
          ) : null}
        </View>
      ))}
      {count > preview.length ? <Text style={muted}>{t("more", { n: count - preview.length })}</Text> : null}
    </View>
  );
}

/** Content only. The parent owns navigation and mounts this while the panel is visible. */
export function ViewOptions(props: ViewOptionsProps) {
  const {
    p, compact, settings, page, onPatch, onPage, onOrder, focusedSubtree, filtering, multiHost,
    hasProjects, allProjectsCollapsed, onToggleAllProjects, onOpenSettings, affected,
  } = props;
  const { t } = useTranslation(viewOptionsText);
  const { t: text } = useTranslation(extText);
  const { width, height } = useWindowDimensions();
  const narrow = compact && width <= 360;
  const short = compact && height <= 650;
  const dark = isDark(p.background);
  const labelSize = compact && !narrow ? 13 : 12;
  const subline = { ...row, minHeight: compact && !short ? 32 : 29, gap: 8 };
  const subtitle = { flex: 1, paddingLeft: 1, fontWeight: "500", color: p.muted, fontSize: compact ? 13 : 12 } as const;
  const note = { marginTop: 12, marginHorizontal: 11, color: p.muted, fontSize: 12, lineHeight: 20 };
  const divider = { borderTopColor: p.guide, borderTopWidth: 1 };
  const placement = !settings.showPinnedSection ? "local" : settings.pinnedLeaveProject ? "top" : "both";
  const scope = effectiveOlderScope(settings);
  const days = settings.olderAfterDays;
  const dayLabel = (n: number) => n === 1 ? t("day") : t("days", { n });
  const background = ({ pressed, hovered }: PressState) => pressed ? p.pressed : !compact && hovered ? p.hover : "transparent";

  function segments<T extends string | number>(
    id: string, title: string, choices: readonly T[], value: T, label: (v: T) => string,
    onChange: (v: T) => void, hint?: (v: T) => string,
  ) {
    return (
      <View {...radioKeys} accessibilityRole="radiogroup" accessibilityLabel={title}
        style={{ ...row, alignItems: "stretch", gap: 2, padding: 3, borderRadius: 9, backgroundColor: dark ? withAlpha("#000", 0.25) : p.pressed }}>
        {choices.map((choice) => {
          const checked = choice === value;
          const text = label(choice);
          const help = hint?.(choice);
          return (
            <Pressable key={choice} testID={`${id}-${choice}`} accessibilityRole="radio" accessibilityLabel={text}
              accessibilityState={{ checked }} accessibilityHint={help} ref={checkedRef(checked, help)}
              onPress={() => { if (!checked) onChange(choice); }}
              style={(state: PressState) => ({
                flex: 1, minWidth: 0, minHeight: compact ? (short ? 32 : 35) : 27, justifyContent: "center", borderRadius: 6,
                backgroundColor: checked ? (dark ? p.pressed : p.background) : background(state),
                boxShadow: checked ? "0 1px 4px rgba(22,29,35,0.12)" : undefined,
              })}>
              <Text style={{ textAlign: "center", fontSize: compact ? labelSize : 12.5,
                fontWeight: checked ? "600" : "400", color: checked ? p.accentText : p.muted }}>{text}</Text>
            </Pressable>
          );
        })}
      </View>
    );
  }

  if (page === "pins") {
    return (
      <>
        <View {...radioKeys} accessibilityRole="radiogroup" accessibilityLabel={t("pins")} style={{ gap: 4, marginTop: 6, marginHorizontal: 1 }}>
          {(["top", "both", "local"] as const).map((value) => {
            const checked = placement === value;
            const hint = t(pinHints[value]);
            return (
              <Pressable key={value} testID={`sidebar-pins-${value}`} accessibilityRole="radio" accessibilityLabel={t(value)}
                accessibilityHint={hint} accessibilityState={{ checked }} ref={checkedRef(checked)}
                onPress={() => {
                  if (!checked) onPatch({ showPinnedSection: value !== "local", pinnedLeaveProject: value === "top" });
                }}
                style={(state: PressState) => ({ ...row, padding: 10, gap: 12, borderRadius: 8,
                  backgroundColor: checked ? p.accentTint : background(state) })}>
                <View style={{ flex: 1, gap: 4 }}>
                  <Text style={{ color: checked ? p.accentText : p.foreground, fontWeight: "500", fontSize: 13, lineHeight: 18 }}>{t(value)}</Text>
                  <Text style={{ color: checked ? p.foreground : p.muted, fontSize: 12, lineHeight: 19 }}>{hint}</Text>
                </View>
                {checked ? <Icon name="Check" size={16} color={p.accentText} /> : null}
              </Pressable>
            );
          })}
        </View>
        <Text style={note}>{t(filtering ? "filteredPins" : "chatPins")}</Text>
        {affected ? <Affected p={p} compact={compact} page={page} affected={affected} /> : null}
      </>
    );
  }

  if (page === "idle" || page === "settings") {
    const idle = page === "idle";
    const field = idle ? "olderAfterDays" : "maxVisibleSessions";
    const { min, max, step } = SIDEBAR_LIMITS[field];
    const update = (n: number) => onPatch({ [field]: n }, { debounceMs: 250 });
    const format = (n: number) => idle ? dayLabel(n) : n ? String(n) : text("maxVisibleSessionsOff");
    const current = settings[field];
    const buttonSize = compact ? 37 : 29;
    const stepper = (direction: "decrease" | "increase") => {
      const next = current + (direction === "increase" ? step : -step);
      const disabled = next < min || next > max;
      return (
        <Pressable testID={`sidebar-${idle ? "idle" : "limit"}-${direction}`} accessibilityRole="button" accessibilityLabel={idle ? t(direction) : text(direction === "decrease" ? "stepperDecrease" : "stepperIncrease")}
          disabled={disabled} accessibilityState={{ disabled }} onPress={() => { if (!disabled) update(next); }}
          style={({ pressed }) => ({ ...row, justifyContent: "center", width: buttonSize, height: buttonSize,
            borderRadius: 7, opacity: disabled ? 0.37 : 1, backgroundColor: pressed ? p.pressed : p.hover })}>
          <Icon name={direction === "increase" ? "Plus" : "Minus"} size={14} color={p.foreground} />
        </Pressable>
      );
    };
    const stepperView = (
      <View style={{ ...divider, gap: 9, marginTop: 14, paddingTop: 11 }}>
        <View style={subline}>
          <Text style={{ ...subtitle, fontSize: 13, color: p.foreground }}>{idle ? t("quietDays") : text("maxVisibleSessions")}</Text>
          <View style={{ ...row, gap: 4 }}>
            {stepper("decrease")}
            <Text accessibilityLiveRegion="polite" style={{ minWidth: 47, textAlign: "center", fontSize: 13,
              fontVariant: ["tabular-nums"], color: p.foreground }}>{format(current)}</Text>
            {stepper("increase")}
          </View>
        </View>
        {segments(idle ? "sidebar-days" : "sidebar-limit", idle ? t("presets") : text("maxVisibleSessions"),
          idle ? dayPresets : SIDEBAR_STEPPER_PRESETS.maxVisibleSessions, current, format, update)}
      </View>
    );
    if (!idle) return (
      <>
        {toggle("sidebar-extra-search", "Search", text("showSearchBar"), "showSearchBar")}
        {toggle("sidebar-extra-general", "Folder", text("showGeneral"), "showGeneral")}
        {toggle("sidebar-extra-keep", "Eye", text("keepActiveVisible"), "keepActiveVisibleWhenCollapsed")}
        {toggle("sidebar-extra-fold", "Layers", text("defaultCollapseSubagents"), "defaultCollapseSubagents")}
        {toggle("sidebar-extra-icons", "LayoutList", text("showProjectIcons"), "showProjectIcons")}
        <View style={{ marginHorizontal: 10 }}>{stepperView}</View>
        <Text style={note}>{text("listLimitHint")}</Text>
        {onOpenSettings ? <View style={{ ...divider, marginTop: 10, paddingTop: 5 }}>
          {option("sidebar-sort-open-settings", "Settings", text("viewMore"), onOpenSettings, { next: true })}
        </View> : null}
      </>
    );
    return (
      <>
        <View style={{ marginTop: 6, marginHorizontal: 10 }}>
          <View style={subline}><Text style={subtitle}>{t("scope")}</Text></View>
          {segments("sidebar-idle", t("scope"), settings.showGeneral ? ["all", "general", "off"] : ["all", "off"],
            scope, (v) => t(v), (olderSessions) => onPatch({ olderSessions }))}
          {scope !== "off" ? stepperView : null}
        </View>
        <Text style={note}>{t(scope === "off" ? "idleOff" : "idleHint")}{filtering ? " " + t("filteredIdle") : ""}</Text>
        {scope !== "off" && affected ? <Affected p={p} compact={compact} page={page} affected={affected} /> : null}
      </>
    );
  }

  function sortGroup(kind: "row" | "project") {
    const projects = kind === "project";
    return (
      <View style={{ marginTop: projects ? (short ? 4 : 7) : 0 }}>
        <View style={subline}>
          <Text style={subtitle}>{t(kind)}</Text>
          {onOrder && !focusedSubtree ? <Pressable testID={projects ? "sidebar-sort-reorder-projects" : "sidebar-sort-reorder-rows"}
            accessibilityRole="button" accessibilityLabel={t(projects ? "reorderProjects" : "reorderRows")}
            onPress={() => onOrder(kind)} style={(state: PressState) => ({
              ...row, minHeight: subline.minHeight, gap: 3, borderRadius: 6, backgroundColor: background(state),
            })}>
            <Text style={{ fontSize: compact ? 13 : 12, fontWeight: "500", color: p.accentText }}>{t("reorder")}</Text>
            <Icon name="ChevronRight" size={12} color={p.muted} />
          </Pressable> : null}
        </View>
        {projects
          ? segments<ProjectSortMode>(
              `sidebar-sort-${kind}`,
              t("projectSort"),
              projectOrder,
              settings.projectSortMode,
              (v) => t(v),
              (v) => onPatch({ projectSortMode: v }),
              (v) => t(sortHints[v]),
            )
          : segments<SidebarSortMode>(
              `sidebar-sort-${kind}`,
              t("rowSort"),
              rowOrder,
              settings.sortMode,
              (v) => t(v),
              (v) => onPatch({ sortMode: v }),
              (v) => t(sortHints[v]),
            )}
      </View>
    );
  }

  function toggle(id: string, icon: string, title: string, field:
    "showSearchBar" | "showGeneral" | "keepActiveVisibleWhenCollapsed" | "defaultCollapseSubagents" |
    "showProjectIcons" | "showHostHeaders" | "showSessionTime") {
    const checked = settings[field];
    return option(id, icon, title, () => onPatch({ [field]: !checked }), { checked });
  }

  function option(id: string, icon: string, title: string, onPress: () => void,
    { checked, summary, next, disabled }: { checked?: boolean; summary?: string; next?: boolean; disabled?: boolean } = {}) {
    const thumb = compact ? 16 : 14;
    return (
      <Pressable testID={id} accessibilityRole={checked === undefined ? "button" : "switch"}
        accessibilityLabel={title} accessibilityValue={summary ? { text: summary } : undefined}
        ref={checkedRef(checked)} accessibilityState={{ checked, disabled }} disabled={disabled} onPress={onPress}
        style={(state: PressState) => ({ ...row, minHeight: compact ? (short ? 40 : 44) : 36, gap: narrow ? 7 : 10,
          paddingHorizontal: 9, borderRadius: 7, opacity: disabled ? 0.37 : 1, backgroundColor: background(state) })}>
        <Icon name={icon} size={16} color={p.muted} />
        <Text style={{ flex: 1, fontSize: labelSize + 1, color: p.foreground }}>{title}</Text>
        {summary ? <Text style={{ maxWidth: "50%", fontSize: labelSize, color: p.muted }}>{summary}</Text> : null}
        {checked !== undefined ? (
          <View style={{ width: compact ? 34 : 30, padding: 2, borderRadius: 12, alignItems: checked ? "flex-end" : "flex-start",
            backgroundColor: checked ? p.accent : withAlpha(p.muted, 0.55) }}>
            <View style={{ width: thumb, height: thumb, borderRadius: thumb / 2, backgroundColor: "#fff" }} />
          </View>
        ) : null}
        {next ? <Icon name="ChevronRight" size={14} color={p.muted} /> : null}
      </Pressable>
    );
  }

  const group = { ...divider, paddingTop: short ? 4 : 6, marginTop: short ? 5 : 7, marginHorizontal: 2 };
  const toggleProjects = !focusedSubtree && onToggleAllProjects;
  const foldLabel = filtering
    ? t(allProjectsCollapsed ? "expandFiltered" : "collapseFiltered")
    : t(allProjectsCollapsed ? "sortExpandAllProjects" : "sortCollapseAllProjects");
  return (
    <>
      <View style={{ paddingHorizontal: 9, paddingTop: 1, paddingBottom: short ? 2 : 6 }}>
        {sortGroup("row")}
        {!focusedSubtree ? sortGroup("project") : null}
      </View>
      <View style={group}>
        {!focusedSubtree && multiHost ? toggle("sidebar-view-group", "Server", t("group"), "showHostHeaders") : null}
        {toggle("sidebar-view-time", "Clock3", t("time"), "showSessionTime")}
        {!focusedSubtree ? option("sidebar-view-pins", "Pin", t("pins"), () => onPage("pins"),
          { summary: t(placement), next: true }) : null}
        {!focusedSubtree ? option("sidebar-view-idle", "Archive", t("idle"), () => onPage("idle"),
          { summary: scope === "off" ? t("off") : `${t(scope)} · ${dayLabel(days)}`, next: true }) : null}
      </View>
      {toggleProjects || onOpenSettings ? (
        <View style={group}>
          {toggleProjects ? option("sidebar-sort-toggle-all-projects", allProjectsCollapsed ? "ChevronsUpDown" : "ChevronsDownUp",
            foldLabel, toggleProjects, { disabled: !hasProjects }) : null}
          {onOpenSettings ? option("sidebar-view-settings", "Settings", t("settings"), onOpenSettings, { next: true }) : null}
        </View>
      ) : null}
    </>
  );
}
