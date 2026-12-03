import { useState } from "react";
import { Pressable, Text, View, type ViewStyle } from "react-native";
import { useTranslation, type PluginSurfaceProps } from "@getpaseo/plugin/client";
import {
  Icon,
  SettingsAction,
  SettingsCard,
  SettingsRow,
  SettingsSection,
  SettingsSelect,
  SettingsSwitch,
} from "@getpaseo/plugin/client/ui";
import {
  HOVER_ACTIONS,
  effectiveOlderScope,
  SIDEBAR_LIMITS,
  type DensityPreset,
  type OlderSessionsScope,
  type RowLayout,
  type SelectionStyle,
  type SidebarSortMode,
  type WorktreeBadgeMode,
} from "../../shared/sidebar-settings";
import { palette, type Palette } from "../look";
import { extText } from "./ext-strings";
import { LivePreview } from "./live-preview";
import { useSidebarSettingsValues } from "./use-sidebar-prefs";

function Stepper({
  value,
  min,
  max,
  step,
  unit,
  disabled,
  onChange,
  p,
}: {
  value: number;
  min: number;
  max: number;
  step: number;
  unit?: string;
  disabled?: boolean;
  onChange(next: number): void;
  p: Palette;
}) {
  const decDisabled = disabled || value <= min;
  const incDisabled = disabled || value >= max;
  const btnStyle = (off: boolean, pressed: boolean) => ({
    width: 28,
    height: 28,
    borderRadius: 6,
    borderWidth: 1,
    borderColor: p.guide,
    alignItems: "center" as const,
    justifyContent: "center" as const,
    opacity: off ? 0.4 : 1,
    backgroundColor: !off && pressed ? p.pressed : p.hover,
  });
  return (
    <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="Decrease"
        disabled={decDisabled}
        onPress={() => onChange(Math.max(min, value - step))}
        style={({ pressed }) => btnStyle(decDisabled, pressed)}
      >
        <Icon name="Minus" size={13} color={p.foreground} />
      </Pressable>
      <Text
        style={{
          minWidth: 44,
          textAlign: "center",
          color: p.foreground,
          fontSize: 13,
          fontWeight: "600",
          fontVariant: ["tabular-nums"],
        }}
      >
        {value}{unit ?? ""}
      </Text>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="Increase"
        disabled={incDisabled}
        onPress={() => onChange(Math.min(max, value + step))}
        style={({ pressed }) => btnStyle(incDisabled, pressed)}
      >
        <Icon name="Plus" size={13} color={p.foreground} />
      </Pressable>
    </View>
  );
}

export function SidebarSettingsScreen(props: PluginSurfaceProps) {
  const p = palette(props.theme.colors);
  const { t } = useTranslation(extText);
  const { settings, saving, ready, patch, reset } = useSidebarSettingsValues();
  const olderScope = effectiveOlderScope(settings);
  const disabled = !ready || saving;
  const [width, setWidth] = useState(0);

  // Wide enough for two columns: the settings scroll on the left while the preview stays in view
  // on the right (sticky, so it holds whichever container scrolls). Narrow: preview first, one column.
  const wide = width >= TWO_COLUMN_MIN_WIDTH;
  const preview = <LivePreview settings={settings} p={p} />;

  return (
    // Paseo's plugin page scrolls; a scroll view of our own would also trap the sticky preview.
    // Measured on a full-width wrapper: the inner column's own width depends on `wide`.
    <View onLayout={(e) => setWidth(e.nativeEvent.layout.width)} style={{ width: "100%" }}>
    <View style={{ padding: 16, maxWidth: wide ? 1160 : 720, width: "100%", alignSelf: "center" }}>
      <View style={{ flexDirection: wide ? "row" : "column", alignItems: wide ? "flex-start" : "stretch", gap: wide ? 24 : 16 }}>
        {wide ? null : preview}
        <View style={{ flex: wide ? 1 : undefined, minWidth: 0, gap: 16 }}>
          <SettingsSection title={t("settingsSectionLayout")}>
            <SettingsCard>
              <SettingsSelect<DensityPreset>
                label={t("densityPreset")}
                hint={t("densityPresetHint")}
                value={settings.densityPreset}
                disabled={disabled}
                options={[
                  { value: "compact", label: t("densityCompact") },
                  { value: "standard", label: t("densityStandard") },
                  { value: "relaxed", label: t("densityRelaxed") },
                ]}
                onValueChange={(value) => { void patch("densityPreset", value); }}
              />
              <SettingsSelect<RowLayout>
                label={t("rowLayout")}
                hint={t("rowLayoutHint")}
                value={settings.rowLayout}
                disabled={disabled}
                options={[
                  { value: "quiet", label: t("rowLayoutQuiet") },
                  { value: "single", label: t("rowLayoutSingle") },
                  { value: "two-line", label: t("rowLayoutTwoLine") },
                ]}
                onValueChange={(value) => { void patch("rowLayout", value); }}
              />
              <SettingsSelect<WorktreeBadgeMode>
                label={t("worktreeBadgeMode")}
                hint={t("worktreeBadgeModeHint")}
                value={settings.worktreeBadgeMode}
                disabled={disabled}
                options={[
                  { value: "full", label: t("worktreeFull") },
                  { value: "icon", label: t("worktreeIcon") },
                  { value: "hidden", label: t("worktreeHidden") },
                ]}
                onValueChange={(value) => { void patch("worktreeBadgeMode", value); }}
              />
            </SettingsCard>
          </SettingsSection>

          <SettingsSection title={t("settingsSectionHighlight")}>
            <SettingsCard>
              <SettingsSelect<SelectionStyle>
                label={t("selectionStyle")}
                hint={t("selectionStyleHint")}
                value={settings.selectionStyle}
                disabled={disabled}
                options={[
                  { value: "accent-bar", label: t("selectionAccentBar") },
                  { value: "accent-fill", label: t("selectionAccentFill") },
                  { value: "neutral", label: t("selectionNeutral") },
                ]}
                onValueChange={(value) => { void patch("selectionStyle", value); }}
              />
              <SettingsSwitch
                label={t("boldActiveTitle")}
                hint={t("boldActiveTitleHint")}
                value={settings.boldActiveTitle}
                disabled={disabled}
                onValueChange={(v) => { void patch("boldActiveTitle", v); }}
              />
              <SettingsSwitch
                label={t("keepActiveVisible")}
                hint={t("keepActiveVisibleHint")}
                value={settings.keepActiveVisibleWhenCollapsed}
                disabled={disabled}
                onValueChange={(v) => { void patch("keepActiveVisibleWhenCollapsed", v); }}
              />
            </SettingsCard>
          </SettingsSection>

          <SettingsSection title={t("settingsSectionBehavior")}>
            <SettingsCard>
              <SettingsSelect<SidebarSortMode>
                label={t("sortMode")}
                hint={t("sortModeHint")}
                value={settings.sortMode}
                disabled={disabled}
                options={[
                  { value: "last_prompt", label: t("sortLastPrompt") },
                  { value: "last_activity", label: t("sortLastActivity") },
                  { value: "manual", label: t("sortManual") },
                ]}
                onValueChange={(value) => { void patch("sortMode", value); }}
              />
              <SettingsSwitch
                label={t("defaultCollapseSubagents")}
                hint={t("defaultCollapseSubagentsHint")}
                value={settings.defaultCollapseSubagents}
                disabled={disabled}
                onValueChange={(v) => { void patch("defaultCollapseSubagents", v); }}
              />
              <SettingsSwitch
                label={t("showHostHeaders")}
                hint={t("showHostHeadersHint")}
                value={settings.showHostHeaders}
                disabled={disabled}
                onValueChange={(v) => { void patch("showHostHeaders", v); }}
              />
              <SettingsSwitch
                label={t("showPinnedSection")}
                hint={t("showPinnedSectionHint")}
                value={settings.showPinnedSection}
                disabled={disabled}
                onValueChange={(v) => { void patch("showPinnedSection", v); }}
              />
              <SettingsSwitch
                label={t("pinnedLeaveProject")}
                hint={t("pinnedLeaveProjectHint")}
                value={settings.pinnedLeaveProject}
                disabled={disabled || !settings.showPinnedSection}
                onValueChange={(v) => { void patch("pinnedLeaveProject", v); }}
              />
              <SettingsSwitch
                label={t("groupByWorkspace")}
                hint={t("groupByWorkspaceHint")}
                value={settings.groupByWorkspace}
                disabled={disabled}
                onValueChange={(v) => { void patch("groupByWorkspace", v); }}
              />
              <SettingsSwitch
                label={t("showGeneral")}
                hint={t("showGeneralHint")}
                value={settings.showGeneral}
                disabled={disabled}
                onValueChange={(v) => { void patch("showGeneral", v); }}
              />
              <SettingsSwitch
                label={t("showRunningItems")}
                hint={t("showRunningItemsHint")}
                value={settings.showRunningItems}
                disabled={disabled}
                onValueChange={(v) => { void patch("showRunningItems", v); }}
              />
              <SettingsRow label={t("maxRunningRows")} hint={t("maxRunningRowsHint")}>
                <Stepper
                  value={settings.maxRunningRows}
                  {...SIDEBAR_LIMITS.maxRunningRows}
                  disabled={disabled || !settings.showRunningItems}
                  onChange={(v) => { void patch("maxRunningRows", v); }}
                  p={p}
                />
              </SettingsRow>
              <SettingsSelect<OlderSessionsScope>
                label={t("olderSessions")}
                hint={t("olderSessionsHint")}
                value={olderScope}
                disabled={disabled}
                options={[
                  ...(settings.showGeneral ? [{ value: "general" as const, label: t("olderSessionsGeneral") }] : []),
                  { value: "all", label: t("olderSessionsAll") },
                  { value: "off", label: t("olderSessionsOff") },
                ]}
                onValueChange={(value) => { void patch("olderSessions", value); }}
              />
              <SettingsRow label={t("olderAfterDays")} hint={t("olderAfterDaysHint")}>
                <Stepper
                  value={settings.olderAfterDays}
                  {...SIDEBAR_LIMITS.olderAfterDays}
                  disabled={disabled || olderScope === "off"}
                  onChange={(v) => { void patch("olderAfterDays", v); }}
                  p={p}
                />
              </SettingsRow>
            </SettingsCard>
          </SettingsSection>

          <SettingsSection title={t("settingsSectionHoverActions")}>
            <SettingsCard>
              {HOVER_ACTIONS.map((id) => (
                <SettingsSwitch
                  key={id}
                  label={t(HOVER_ACTION_LABEL[id])}
                  hint={id === "level-pin" ? t("hoverPinHint") : undefined}
                  value={settings.hoverActions.includes(id)}
                  disabled={disabled}
                  onValueChange={(on) => {
                    const next = HOVER_ACTIONS.filter((a) => (a === id ? on : settings.hoverActions.includes(a)));
                    void patch("hoverActions", next);
                  }}
                />
              ))}
            </SettingsCard>
          </SettingsSection>

          <SettingsSection title={t("settingsSectionReset")}>
            <SettingsCard>
              <SettingsAction
                label={t("resetDefaults")}
                hint={t("resetDefaultsHint")}
                actionLabel={t("resetAction")}
                disabled={disabled}
                onPress={() => { void reset(); }}
              />
            </SettingsCard>
          </SettingsSection>
        </View>
        {wide ? <View style={{ width: PREVIEW_COLUMN_WIDTH, ...STICKY }}>{preview}</View> : null}
      </View>
    </View>
    </View>
  );
}

const TWO_COLUMN_MIN_WIDTH = 900;
/** About the width of a sidebar, so the preview wraps and truncates as the real one does. */
const PREVIEW_COLUMN_WIDTH = 360;
// react-native-web passes `position: sticky` through to the page; React Native's types leave it out.
const STICKY = { position: "sticky", top: 0 } as unknown as ViewStyle;

const HOVER_ACTION_LABEL = {
  "level-pin": "hoverPin",
  rename: "hoverRename",
  "ai-retitle": "hoverAiRetitle",
  "copy-ref": "hoverCopyRef",
  "copy-path": "hoverCopyPath",
  archive: "hoverArchive",
} as const;
