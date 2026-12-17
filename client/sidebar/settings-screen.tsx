import { useState, type ReactNode } from "react";
import { Pressable, Text, View, type ViewStyle } from "react-native";
import { useTranslation, type PluginSurfaceProps } from "@getpaseo/plugin/client";
import {
  Icon,
  Modal,
  SettingsAction,
  SettingsCard,
  SettingsRow,
  SettingsSection,
  SettingsSwitch,
  Shortcut,
} from "@getpaseo/plugin/client/ui";
import {
  HOVER_ACTIONS,
  SIDEBAR_LIMITS,
  SIDEBAR_STEPPER_PRESETS,
  countCustomizedSettings,
  effectiveOlderScope,
  type DensityPreset,
  type FontScale,
  type HoverAction,
  type OlderSessionsScope,
  type RowLayout,
  type SearchBarShape,
  type SearchBarSurface,
  type SelectionStyle,
  type SidebarSortMode,
  type TerminalDisplayMode,
  type WorktreeBadgeMode,
} from "../../shared/sidebar-settings";
import { palette, selectionColors, type Palette } from "../look";
import { useOwnHost } from "../own-host";
import { useRetitleAvailable } from "../retitle";
import { HOVER_ICON } from "../tree/row";
import { extText } from "./ext-strings";
import { LivePreview } from "./live-preview";
import { useSidebarSettingsValues } from "./use-sidebar-prefs";

const STEPPER_DEBOUNCE_MS = 250;

function SelectionSwatch({ style: kind, p }: { style: SelectionStyle; p: Palette }) {
  const sel = selectionColors(p, kind);
  return (
    <View
      style={{
        width: 14,
        height: 14,
        borderRadius: 4,
        overflow: "hidden",
        backgroundColor: sel.backgroundColor,
        borderWidth: 1,
        borderColor: sel.borderColor !== "transparent" ? sel.borderColor : p.guide,
      }}
    >
      {sel.barColor ? (
        <View
          style={{
            position: "absolute",
            left: 1.5,
            top: 2,
            bottom: 2,
            width: 2.5,
            borderRadius: 1.5,
            backgroundColor: sel.barColor,
          }}
        />
      ) : null}
    </View>
  );
}

function SegmentedControl<Value extends string>({
  value,
  options,
  disabled,
  onValueChange,
  p,
}: {
  value: Value;
  options: readonly { readonly value: Value; readonly label: string; readonly leading?: ReactNode }[];
  disabled?: boolean;
  onValueChange(next: Value): void;
  p: Palette;
}) {
  return (
    <View
      accessibilityRole="radiogroup"
      style={{
        flexDirection: "row",
        flexWrap: "wrap",
        alignItems: "center",
        justifyContent: "flex-end",
        gap: 2,
        padding: 2,
        borderRadius: 8,
        borderWidth: 1,
        borderColor: p.guide,
        backgroundColor: p.hover,
        opacity: disabled ? 0.5 : 1,
      }}
    >
      {options.map((opt) => {
        const active = value === opt.value;
        return (
          <Pressable
            key={opt.value}
            accessibilityRole="radio"
            accessibilityLabel={opt.label}
            accessibilityState={{ checked: active, disabled: Boolean(disabled) }}
            disabled={disabled}
            onPress={() => {
              if (!active) onValueChange(opt.value);
            }}
            style={({ pressed }) => ({
              flexDirection: "row",
              alignItems: "center",
              gap: 5,
              paddingHorizontal: 10,
              paddingVertical: 5,
              borderRadius: 6,
              borderWidth: 1,
              borderColor: active ? p.accentBorder : "transparent",
              backgroundColor: active
                ? p.accentTint
                : !disabled && pressed
                  ? p.pressed
                  : "transparent",
            })}
          >
            {opt.leading}
            <Text
              numberOfLines={1}
              style={{
                fontSize: 12.5,
                fontWeight: active ? "600" : "400",
                color: active ? p.foreground : p.muted,
              }}
            >
              {opt.label}
            </Text>
          </Pressable>
        );
      })}
    </View>
  );
}

function Stepper({
  value,
  min,
  max,
  step,
  unit,
  formatValue,
  decreaseLabel,
  increaseLabel,
  disabled,
  onChange,
  p,
}: {
  value: number;
  min: number;
  max: number;
  step: number;
  unit?: string;
  formatValue?: (value: number) => string;
  decreaseLabel: string;
  increaseLabel: string;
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
        accessibilityLabel={decreaseLabel}
        disabled={decDisabled}
        onPress={() => onChange(Math.max(min, value - step))}
        style={({ pressed }) => btnStyle(decDisabled, pressed)}
      >
        <Icon name="Minus" size={13} color={p.foreground} />
      </Pressable>
      <Text
        style={{
          minWidth: 48,
          textAlign: "center",
          color: p.foreground,
          fontSize: 13,
          fontWeight: "600",
          fontVariant: ["tabular-nums"],
        }}
      >
        {formatValue ? formatValue(value) : `${value}${unit ?? ""}`}
      </Text>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={increaseLabel}
        disabled={incDisabled}
        onPress={() => onChange(Math.min(max, value + step))}
        style={({ pressed }) => btnStyle(incDisabled, pressed)}
      >
        <Icon name="Plus" size={13} color={p.foreground} />
      </Pressable>
    </View>
  );
}

function PresetStepper({
  value,
  min,
  max,
  step,
  presets,
  formatValue,
  decreaseLabel,
  increaseLabel,
  disabled,
  onStepChange,
  onPresetSelect,
  p,
}: {
  value: number;
  min: number;
  max: number;
  step: number;
  presets: readonly number[];
  formatValue: (value: number) => string;
  decreaseLabel: string;
  increaseLabel: string;
  disabled?: boolean;
  onStepChange(next: number): void;
  onPresetSelect(next: number): void;
  p: Palette;
}) {
  return (
    <View style={{ alignItems: "flex-end", gap: 6 }}>
      <Stepper
        value={value}
        min={min}
        max={max}
        step={step}
        formatValue={formatValue}
        decreaseLabel={decreaseLabel}
        increaseLabel={increaseLabel}
        disabled={disabled}
        onChange={onStepChange}
        p={p}
      />
      <View style={{ flexDirection: "row", flexWrap: "wrap", justifyContent: "flex-end", gap: 4 }}>
        {presets.map((preset) => {
          const active = value === preset;
          const label = formatValue(preset);
          return (
            <Pressable
              key={preset}
              accessibilityRole="button"
              accessibilityLabel={label}
              accessibilityState={{ selected: active, disabled }}
              disabled={disabled}
              onPress={() => onPresetSelect(preset)}
              style={({ pressed }) => ({
                paddingHorizontal: 8,
                paddingVertical: 3,
                borderRadius: 6,
                borderWidth: 1,
                borderColor: active ? p.accentBorder : p.guide,
                backgroundColor: active ? p.accentTint : pressed ? p.pressed : p.hover,
                opacity: disabled ? 0.45 : 1,
              })}
            >
              <Text
                style={{
                  fontSize: 11.5,
                  fontWeight: active ? "600" : "400",
                  color: active ? p.accent : p.muted,
                  fontVariant: ["tabular-nums"],
                }}
              >
                {label}
              </Text>
            </Pressable>
          );
        })}
      </View>
    </View>
  );
}

function HoverActionChips({
  selected,
  disabled,
  retitleReady,
  onToggle,
  p,
  t,
}: {
  selected: readonly HoverAction[];
  disabled: boolean;
  retitleReady: boolean;
  onToggle(id: HoverAction, on: boolean): void;
  p: Palette;
  t: (key: HoverActionLabelKey | "hoverActionsHint" | "hoverPinHint" | "hoverAiRetitleNeedsPlugin") => string;
}) {
  return (
    <View style={{ paddingHorizontal: 14, paddingVertical: 12, gap: 10 }}>
      <Text style={{ color: p.muted, fontSize: 12, lineHeight: 17 }}>{t("hoverActionsHint")}</Text>
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
        {HOVER_ACTIONS.map((id) => {
          const on = selected.includes(id);
          const label = t(HOVER_ACTION_LABEL[id]);
          return (
            <Pressable
              key={id}
              accessibilityRole="checkbox"
              accessibilityLabel={label}
              accessibilityState={{ checked: on, disabled }}
              disabled={disabled}
              onPress={() => onToggle(id, !on)}
              style={({ pressed }) => ({
                flexDirection: "row",
                alignItems: "center",
                gap: 6,
                paddingHorizontal: 10,
                paddingVertical: 6,
                borderRadius: 8,
                borderWidth: 1,
                borderColor: on ? p.accentBorder : p.guide,
                backgroundColor: on ? p.accentTint : pressed ? p.pressed : p.hover,
                opacity: disabled ? 0.45 : 1,
              })}
            >
              <Icon name={HOVER_ICON[id]} size={13} color={on ? p.accent : p.muted} />
              <Text style={{ fontSize: 12.5, fontWeight: on ? "600" : "400", color: on ? p.foreground : p.muted }}>
                {label}
              </Text>
            </Pressable>
          );
        })}
      </View>
      {selected.includes("level-pin") ? (
        <Text style={{ color: p.muted, fontSize: 11.5, lineHeight: 16 }}>{t("hoverPinHint")}</Text>
      ) : null}
      {selected.includes("ai-retitle") && !retitleReady ? (
        <Text style={{ color: p.muted, fontSize: 11.5, lineHeight: 16 }}>{t("hoverAiRetitleNeedsPlugin")}</Text>
      ) : null}
    </View>
  );
}

function ResetConfirmModal({
  customizedCount,
  pending,
  onCancel,
  onConfirm,
  p,
  t,
}: {
  customizedCount: number;
  pending: boolean;
  onCancel(): void;
  onConfirm(): void;
  p: Palette;
  t: (
    key: "resetConfirmTitle" | "resetConfirmMessage" | "resetConfirmAction" | "resetCancel" | "resetting",
    params?: Record<string, unknown>,
  ) => string;
}) {
  return (
    <Modal
      title={t("resetConfirmTitle")}
      icon={<Icon name="RotateCcw" size={16} color={p.danger} />}
      open
      onOpenChange={(open) => {
        if (!open && !pending) onCancel();
      }}
    >
      <Modal.Content>
        <Text style={{ color: p.muted, fontSize: 13, lineHeight: 19 }}>
          {t("resetConfirmMessage", { n: customizedCount })}
        </Text>
        <View style={{ flexDirection: "row", justifyContent: "flex-end", gap: 8, marginTop: 4 }}>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={t("resetCancel")}
            disabled={pending}
            onPress={onCancel}
            style={({ pressed }) => ({
              paddingHorizontal: 14,
              paddingVertical: 8,
              borderRadius: 7,
              backgroundColor: pressed ? p.pressed : p.hover,
              opacity: pending ? 0.5 : 1,
            })}
          >
            <Text style={{ color: p.foreground, fontSize: 13, fontWeight: "500" }}>{t("resetCancel")}</Text>
          </Pressable>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={t("resetConfirmAction")}
            disabled={pending}
            onPress={onConfirm}
            style={({ pressed }) => ({
              paddingHorizontal: 14,
              paddingVertical: 8,
              borderRadius: 7,
              backgroundColor: p.danger,
              opacity: pending ? 0.5 : pressed ? 0.85 : 1,
            })}
          >
            <Text style={{ color: "#ffffff", fontSize: 13, fontWeight: "600" }}>
              {pending ? t("resetting") : t("resetConfirmAction")}
            </Text>
          </Pressable>
        </View>
      </Modal.Content>
    </Modal>
  );
}

export function SidebarSettingsScreen(props: PluginSurfaceProps) {
  const p = palette(props.theme.colors);
  const { t } = useTranslation(extText);
  const { settings, ready, patch, reset } = useSidebarSettingsValues();
  const ownHost = useOwnHost();
  const retitleAvailable = useRetitleAvailable();
  const retitleReady = retitleAvailable(ownHost);

  const olderScope = effectiveOlderScope(settings);
  const quietLayout = settings.rowLayout === "quiet";
  const customizedCount = countCustomizedSettings(settings);
  const disabled = !ready;

  const [width, setWidth] = useState(0);
  const [confirmingReset, setConfirmingReset] = useState(false);
  const [resetting, setResetting] = useState(false);

  const handleConfirmReset = () => {
    if (resetting) return;
    setResetting(true);
    void reset().finally(() => {
      setResetting(false);
      setConfirmingReset(false);
    });
  };

  // Wide enough for two columns: settings scroll on the left while the preview stays sticky on the
  // right. Narrow: collapsible preview at the top (collapsed by default) so settings stay reachable.
  const hostBaseFontSize = props.theme.fontSize?.base;
  const wide = width >= TWO_COLUMN_MIN_WIDTH;
  const preview = (
    <LivePreview
      settings={settings}
      p={p}
      hostBaseFontSize={hostBaseFontSize}
      collapsible={!wide}
      defaultExpanded={false}
    />
  );

  const decLabel = t("stepperDecrease");
  const incLabel = t("stepperIncrease");
  const formatMaxSessions = (v: number) => (v === 0 ? t("maxVisibleSessionsOff") : String(v));
  const formatDays = (v: number) => t("daysShort", { n: v });

  return (
    // Paseo's plugin page scrolls; a scroll view of our own would also trap the sticky preview.
    // Measured on a full-width wrapper: the inner column's own width depends on `wide`.
    <View onLayout={(e) => setWidth(e.nativeEvent.layout.width)} style={{ width: "100%" }}>
      <View style={{ padding: 16, maxWidth: wide ? 1160 : 720, width: "100%", alignSelf: "center" }}>
        <View style={{ flexDirection: wide ? "row" : "column", alignItems: wide ? "flex-start" : "stretch", gap: wide ? 24 : 16 }}>
          {wide ? null : preview}
          <View style={{ flex: wide ? 1 : undefined, minWidth: 0, gap: 16 }}>
            <SettingsSection title={t("settingsSectionAppearance")}>
              <SettingsCard>
                <SettingsRow label={t("densityPreset")} hint={t("densityPresetHint")}>
                  <SegmentedControl<DensityPreset>
                    value={settings.densityPreset}
                    disabled={disabled}
                    options={[
                      { value: "compact", label: t("densityCompact") },
                      { value: "standard", label: t("densityStandard") },
                      { value: "relaxed", label: t("densityRelaxed") },
                    ]}
                    onValueChange={(value) => { void patch("densityPreset", value); }}
                    p={p}
                  />
                </SettingsRow>
                <SettingsRow label={t("fontScale")} hint={t("fontScaleHint")}>
                  <SegmentedControl<FontScale>
                    value={settings.fontScale}
                    disabled={disabled}
                    options={[
                      { value: "small", label: t("fontScaleSmall") },
                      { value: "standard", label: t("fontScaleStandard") },
                      { value: "large", label: t("fontScaleLarge") },
                    ]}
                    onValueChange={(value) => { void patch("fontScale", value); }}
                    p={p}
                  />
                </SettingsRow>
                <SettingsRow label={t("rowLayout")} hint={t("rowLayoutHint")}>
                  <SegmentedControl<RowLayout>
                    value={settings.rowLayout}
                    disabled={disabled}
                    options={[
                      { value: "quiet", label: t("rowLayoutQuiet") },
                      { value: "single", label: t("rowLayoutSingle") },
                      { value: "two-line", label: t("rowLayoutTwoLine") },
                    ]}
                    onValueChange={(value) => { void patch("rowLayout", value); }}
                    p={p}
                  />
                </SettingsRow>
                <SettingsRow
                  label={t("worktreeBadgeMode")}
                  hint={quietLayout ? t("worktreeBadgeModeQuietHint") : t("worktreeBadgeModeHint")}
                >
                  <SegmentedControl<WorktreeBadgeMode>
                    value={settings.worktreeBadgeMode}
                    disabled={disabled || quietLayout}
                    options={[
                      { value: "full", label: t("worktreeFull") },
                      { value: "icon", label: t("worktreeIcon") },
                      { value: "hidden", label: t("worktreeHidden") },
                    ]}
                    onValueChange={(value) => { void patch("worktreeBadgeMode", value); }}
                    p={p}
                  />
                </SettingsRow>
                <SettingsRow label={t("selectionStyle")} hint={t("selectionStyleHint")}>
                  <SegmentedControl<SelectionStyle>
                    value={settings.selectionStyle}
                    disabled={disabled}
                    options={[
                      {
                        value: "accent-bar",
                        label: t("selectionAccentBar"),
                        leading: <SelectionSwatch style="accent-bar" p={p} />,
                      },
                      {
                        value: "accent-fill",
                        label: t("selectionAccentFill"),
                        leading: <SelectionSwatch style="accent-fill" p={p} />,
                      },
                      {
                        value: "neutral",
                        label: t("selectionNeutral"),
                        leading: <SelectionSwatch style="neutral" p={p} />,
                      },
                    ]}
                    onValueChange={(value) => { void patch("selectionStyle", value); }}
                    p={p}
                  />
                </SettingsRow>
                <SettingsSwitch
                  label={t("boldActiveTitle")}
                  hint={t("boldActiveTitleHint")}
                  value={settings.boldActiveTitle}
                  disabled={disabled}
                  onValueChange={(v) => { void patch("boldActiveTitle", v); }}
                />
                <SettingsSwitch
                  label={t("showProjectIcons")}
                  hint={t("showProjectIconsHint")}
                  value={settings.showProjectIcons}
                  disabled={disabled}
                  onValueChange={(v) => { void patch("showProjectIcons", v); }}
                />
              </SettingsCard>
            </SettingsSection>

            <SettingsSection
              title={t("settingsSectionSearchBar")}
              trailing={<Shortcut action="focus-search" />}
            >
              <SettingsCard>
                <SettingsSwitch
                  label={t("showSearchBar")}
                  hint={t("showSearchBarHint")}
                  value={settings.showSearchBar}
                  disabled={disabled}
                  onValueChange={(v) => { void patch("showSearchBar", v); }}
                />
                {settings.showSearchBar ? (
                  <>
                    <SettingsRow label={t("searchBarShape")} hint={t("searchBarShapeHint")}>
                      <SegmentedControl<SearchBarShape>
                        value={settings.searchBarShape}
                        disabled={disabled}
                        options={[
                          { value: "rounded", label: t("searchBarShapeRounded") },
                          { value: "pill", label: t("searchBarShapePill") },
                        ]}
                        onValueChange={(value) => { void patch("searchBarShape", value); }}
                        p={p}
                      />
                    </SettingsRow>
                    <SettingsRow label={t("searchBarSurface")} hint={t("searchBarSurfaceHint")}>
                      <SegmentedControl<SearchBarSurface>
                        value={settings.searchBarSurface}
                        disabled={disabled}
                        options={[
                          { value: "normal", label: t("searchBarSurfaceNormal") },
                          { value: "glass", label: t("searchBarSurfaceGlass") },
                        ]}
                        onValueChange={(value) => { void patch("searchBarSurface", value); }}
                        p={p}
                      />
                    </SettingsRow>
                  </>
                ) : null}
              </SettingsCard>
            </SettingsSection>

            <SettingsSection title={t("settingsSectionSections")}>
              <SettingsCard>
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
                {settings.showPinnedSection ? (
                  <SettingsSwitch
                    label={t("pinnedLeaveProject")}
                    hint={t("pinnedLeaveProjectHint")}
                    value={settings.pinnedLeaveProject}
                    disabled={disabled}
                    onValueChange={(v) => { void patch("pinnedLeaveProject", v); }}
                  />
                ) : null}
                <SettingsSwitch
                  label={t("showGeneral")}
                  hint={t("showGeneralHint")}
                  value={settings.showGeneral}
                  disabled={disabled}
                  onValueChange={(v) => { void patch("showGeneral", v); }}
                />
              </SettingsCard>
            </SettingsSection>

            <SettingsSection title={t("settingsSectionFolding")}>
              <SettingsCard>
                <SettingsRow label={t("projectSortMode")} hint={t("projectSortModeHint")}>
                  <SegmentedControl<SidebarSortMode>
                    value={settings.projectSortMode}
                    disabled={disabled}
                    options={[
                      { value: "manual", label: t("sortShortManual") },
                      { value: "last_prompt", label: t("sortShortLastPrompt") },
                      { value: "last_activity", label: t("sortShortLastActivity") },
                    ]}
                    onValueChange={(value) => { void patch("projectSortMode", value); }}
                    p={p}
                  />
                </SettingsRow>
                <SettingsRow label={t("sortMode")} hint={t("sortModeHint")}>
                  <SegmentedControl<SidebarSortMode>
                    value={settings.sortMode}
                    disabled={disabled}
                    options={[
                      { value: "last_prompt", label: t("sortShortLastPrompt") },
                      { value: "last_activity", label: t("sortShortLastActivity") },
                      { value: "manual", label: t("sortShortManual") },
                    ]}
                    onValueChange={(value) => { void patch("sortMode", value); }}
                    p={p}
                  />
                </SettingsRow>
                <SettingsSwitch
                  label={t("defaultCollapseSubagents")}
                  hint={t("defaultCollapseSubagentsHint")}
                  value={settings.defaultCollapseSubagents}
                  disabled={disabled}
                  onValueChange={(v) => { void patch("defaultCollapseSubagents", v); }}
                />
                <SettingsSwitch
                  label={t("keepActiveVisible")}
                  hint={t("keepActiveVisibleHint")}
                  value={settings.keepActiveVisibleWhenCollapsed}
                  disabled={disabled}
                  onValueChange={(v) => { void patch("keepActiveVisibleWhenCollapsed", v); }}
                />
                <SettingsRow label={t("maxVisibleSessions")} hint={t("maxVisibleSessionsHint")}>
                  <PresetStepper
                    value={settings.maxVisibleSessions}
                    {...SIDEBAR_LIMITS.maxVisibleSessions}
                    presets={SIDEBAR_STEPPER_PRESETS.maxVisibleSessions}
                    formatValue={formatMaxSessions}
                    decreaseLabel={decLabel}
                    increaseLabel={incLabel}
                    disabled={disabled}
                    onStepChange={(v) => { void patch("maxVisibleSessions", v, { debounceMs: STEPPER_DEBOUNCE_MS }); }}
                    onPresetSelect={(v) => { void patch("maxVisibleSessions", v); }}
                    p={p}
                  />
                </SettingsRow>
                <SettingsSwitch
                  label={t("groupClosedSessions")}
                  hint={t("groupClosedSessionsHint")}
                  value={settings.groupClosedSessions}
                  disabled={disabled}
                  onValueChange={(v) => { void patch("groupClosedSessions", v); }}
                />
                <SettingsRow label={t("olderSessions")} hint={t("olderSessionsHint")}>
                  <SegmentedControl<OlderSessionsScope>
                    value={olderScope}
                    disabled={disabled}
                    options={[
                      ...(settings.showGeneral ? [{ value: "general" as const, label: t("olderSessionsGeneral") }] : []),
                      { value: "all", label: t("olderSessionsAll") },
                      { value: "off", label: t("olderSessionsOff") },
                    ]}
                    onValueChange={(value) => { void patch("olderSessions", value); }}
                    p={p}
                  />
                </SettingsRow>
                {olderScope !== "off" ? (
                  <SettingsRow label={t("olderAfterDays")} hint={t("olderAfterDaysHint")}>
                    <PresetStepper
                      value={settings.olderAfterDays}
                      {...SIDEBAR_LIMITS.olderAfterDays}
                      presets={SIDEBAR_STEPPER_PRESETS.olderAfterDays}
                      formatValue={formatDays}
                      decreaseLabel={decLabel}
                      increaseLabel={incLabel}
                      disabled={disabled}
                      onStepChange={(v) => { void patch("olderAfterDays", v, { debounceMs: STEPPER_DEBOUNCE_MS }); }}
                      onPresetSelect={(v) => { void patch("olderAfterDays", v); }}
                      p={p}
                    />
                  </SettingsRow>
                ) : null}
              </SettingsCard>
            </SettingsSection>

            <SettingsSection title={t("settingsSectionRunning")}>
              <SettingsCard>
                <SettingsSwitch
                  label={t("showRunningItems")}
                  hint={t("showRunningItemsHint")}
                  value={settings.showRunningItems}
                  disabled={disabled}
                  onValueChange={(v) => { void patch("showRunningItems", v); }}
                />
                <SettingsRow label={t("terminalDisplay")} hint={t("terminalDisplayHint")}>
                  <SegmentedControl<TerminalDisplayMode>
                    value={settings.terminalDisplay}
                    disabled={disabled}
                    options={[
                      { value: "rows", label: t("terminalDisplayRows") },
                      { value: "chip", label: t("terminalDisplayChip") },
                    ]}
                    onValueChange={(value) => { void patch("terminalDisplay", value); }}
                    p={p}
                  />
                </SettingsRow>
                {settings.showRunningItems || settings.terminalDisplay === "rows" ? (
                  <SettingsRow label={t("maxRunningRows")} hint={t("maxRunningRowsHint")}>
                    <PresetStepper
                      value={settings.maxRunningRows}
                      {...SIDEBAR_LIMITS.maxRunningRows}
                      presets={SIDEBAR_STEPPER_PRESETS.maxRunningRows}
                      formatValue={String}
                      decreaseLabel={decLabel}
                      increaseLabel={incLabel}
                      disabled={disabled}
                      onStepChange={(v) => { void patch("maxRunningRows", v, { debounceMs: STEPPER_DEBOUNCE_MS }); }}
                      onPresetSelect={(v) => { void patch("maxRunningRows", v); }}
                      p={p}
                    />
                  </SettingsRow>
                ) : null}
              </SettingsCard>
            </SettingsSection>

            <SettingsSection
              title={t("settingsSectionHoverActions")}
              trailing={
                <Text style={{ color: p.muted, fontSize: 12, fontVariant: ["tabular-nums"] }}>
                  {settings.hoverActions.length} / {HOVER_ACTIONS.length}
                </Text>
              }
            >
              <SettingsCard>
                <HoverActionChips
                  selected={settings.hoverActions}
                  disabled={disabled}
                  retitleReady={retitleReady}
                  onToggle={(id, on) => {
                    const next = HOVER_ACTIONS.filter((a) => (a === id ? on : settings.hoverActions.includes(a)));
                    void patch("hoverActions", next);
                  }}
                  p={p}
                  t={t}
                />
              </SettingsCard>
            </SettingsSection>

            <SettingsSection
              title={t("settingsSectionReset")}
              trailing={
                <Text style={{ color: customizedCount > 0 ? p.accent : p.muted, fontSize: 12, fontVariant: ["tabular-nums"] }}>
                  {customizedCount > 0 ? t("customizedCount", { n: customizedCount }) : t("allDefaults")}
                </Text>
              }
            >
              <SettingsCard>
                <SettingsAction
                  label={t("resetDefaults")}
                  hint={customizedCount > 0 ? t("resetDefaultsHint") : t("resetDefaultsAllDefaultHint")}
                  actionLabel={t("resetAction")}
                  disabled={disabled || resetting || customizedCount === 0}
                  onPress={() => setConfirmingReset(true)}
                />
              </SettingsCard>
            </SettingsSection>
          </View>
          {wide ? <View style={{ width: PREVIEW_COLUMN_WIDTH, ...STICKY }}>{preview}</View> : null}
        </View>
      </View>
      {confirmingReset ? (
        <ResetConfirmModal
          customizedCount={customizedCount}
          pending={resetting}
          onCancel={() => setConfirmingReset(false)}
          onConfirm={handleConfirmReset}
          p={p}
          t={t}
        />
      ) : null}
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

type HoverActionLabelKey = (typeof HOVER_ACTION_LABEL)[HoverAction];
