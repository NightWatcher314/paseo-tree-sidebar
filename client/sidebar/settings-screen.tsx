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
  type DensityPreset,
  type FontScale,
  type HoverAction,
  type RowLayout,
  type SearchBarShape,
  type SearchBarSurface,
  type SelectionStyle,
  type SidebarSettings,
  type TerminalDisplayMode,
  type WorktreeBadgeMode,
} from "../../shared/sidebar-settings";
import { palette, selectionColors, type Palette } from "../look";
import { useOwnHost } from "../own-host";
import { useRetitleAvailable } from "../retitle";
import { HOVER_ICON } from "../tree/row";
import { extText } from "./ext-strings";
import { ViewOptions } from "./view-options";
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

function PresetStepper({
  field, value, disabled, patch, p,
}: {
  field: "maxVisibleProjects" | "maxVisibleSessions" | "maxRunningRows";
  value: number;
  disabled: boolean;
  patch: ReturnType<typeof useSidebarSettingsValues>["patch"];
  p: Palette;
}) {
  const { t } = useTranslation(extText);
  const { min, max, step } = SIDEBAR_LIMITS[field];
  const presets = SIDEBAR_STEPPER_PRESETS[field];
  const formatValue = (n: number) => n === 0 ? t("maxVisibleSessionsOff") : String(n);

  function button(direction: "increase" | "decrease") {
    const increase = direction === "increase";
    const next = increase ? Math.min(max, value + step) : Math.max(min, value - step);
    const off = disabled || next === value;
    return (
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={t(increase ? "stepperIncrease" : "stepperDecrease")}
        disabled={off}
        onPress={() => { void patch(field, next, { debounceMs: STEPPER_DEBOUNCE_MS }); }}
        style={({ pressed }) => ({
          width: 28, height: 28, borderRadius: 6, borderWidth: 1, borderColor: p.guide,
          alignItems: "center", justifyContent: "center", opacity: off ? 0.4 : 1,
          backgroundColor: !off && pressed ? p.pressed : p.hover,
        })}
      >
        <Icon name={increase ? "Plus" : "Minus"} size={13} color={p.foreground} />
      </Pressable>
    );
  }

  return (
    <View style={{ alignItems: "flex-end", gap: 6 }}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
        {button("decrease")}
        <Text style={{
          minWidth: 48, textAlign: "center", color: p.foreground,
          fontSize: 13, fontWeight: "600", fontVariant: ["tabular-nums"],
        }}>
          {formatValue(value)}
        </Text>
        {button("increase")}
      </View>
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
              onPress={() => { void patch(field, preset); }}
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
  const { settings, ready, patch, patchMany, reset } = useSidebarSettingsValues();
  const ownHost = useOwnHost();
  const retitleAvailable = useRetitleAvailable();
  const retitleReady = retitleAvailable(ownHost);

  const [viewPage, showView] = useState<"view" | "pins" | "idle" | null>(null);
  const quietLayout = settings.rowLayout === "quiet";
  const customizedCount = countCustomizedSettings(settings);
  const disabled = !ready;

  const [wide, setWide] = useState(false);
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
  const preview = (
    <LivePreview
      settings={settings}
      p={p}
      hostBaseFontSize={hostBaseFontSize}
      collapsible={!wide}
      defaultExpanded={false}
    />
  );

  function control<K extends keyof SidebarSettings>(key: K, locked = false) {
    return {
      value: settings[key],
      disabled: disabled || locked,
      onValueChange: (next: SidebarSettings[K]) => { void patch(key, next); },
    };
  }

  return (
    // Paseo's plugin page scrolls; a scroll view of our own would also trap the sticky preview.
    // Measured on a full-width wrapper: the inner column's own width depends on `wide`.
    <View onLayout={(e) => setWide(e.nativeEvent.layout.width >= TWO_COLUMN_MIN_WIDTH)} style={{ width: "100%" }}>
      <View style={{ padding: 16, maxWidth: wide ? 1160 : 720, width: "100%", alignSelf: "center" }}>
        <View style={{ flexDirection: wide ? "row" : "column", alignItems: wide ? "flex-start" : "stretch", gap: wide ? 24 : 16 }}>
          {wide ? null : preview}
          <View style={{ flex: wide ? 1 : undefined, minWidth: 0, gap: 16 }}>
            <SettingsSection title={t("settingsSectionAppearance")}>
              <SettingsCard>
                <SettingsRow label={t("densityPreset")} hint={t("densityPresetHint")}>
                  <SegmentedControl<DensityPreset>
                    {...control("densityPreset")}
                    options={[
                      { value: "compact", label: t("densityCompact") },
                      { value: "standard", label: t("densityStandard") },
                      { value: "relaxed", label: t("densityRelaxed") },
                    ]}
                    p={p}
                  />
                </SettingsRow>
                <SettingsRow label={t("fontScale")} hint={t("fontScaleHint")}>
                  <SegmentedControl<FontScale>
                    {...control("fontScale")}
                    options={[
                      { value: "small", label: t("fontScaleSmall") },
                      { value: "standard", label: t("fontScaleStandard") },
                      { value: "large", label: t("fontScaleLarge") },
                    ]}
                    p={p}
                  />
                </SettingsRow>
                <SettingsRow label={t("rowLayout")} hint={t("rowLayoutHint")}>
                  <SegmentedControl<RowLayout>
                    {...control("rowLayout")}
                    options={[
                      { value: "quiet", label: t("rowLayoutQuiet") },
                      { value: "single", label: t("rowLayoutSingle") },
                      { value: "two-line", label: t("rowLayoutTwoLine") },
                    ]}
                    p={p}
                  />
                </SettingsRow>
                <SettingsRow
                  label={t("worktreeBadgeMode")}
                  hint={quietLayout ? t("worktreeBadgeModeQuietHint") : t("worktreeBadgeModeHint")}
                >
                  <SegmentedControl<WorktreeBadgeMode>
                    {...control("worktreeBadgeMode", quietLayout)}
                    options={[
                      { value: "full", label: t("worktreeFull") },
                      { value: "icon", label: t("worktreeIcon") },
                      { value: "hidden", label: t("worktreeHidden") },
                    ]}
                    p={p}
                  />
                </SettingsRow>
                <SettingsRow label={t("selectionStyle")} hint={t("selectionStyleHint")}>
                  <SegmentedControl<SelectionStyle>
                    {...control("selectionStyle")}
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
                    p={p}
                  />
                </SettingsRow>
                <SettingsSwitch
                  label={t("boldActiveTitle")}
                  hint={t("boldActiveTitleHint")}
                  {...control("boldActiveTitle")}
                />
                <SettingsSwitch
                  label={t("showProjectIcons")}
                  hint={t("showProjectIconsHint")}
                  {...control("showProjectIcons")}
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
                  {...control("showSearchBar")}
                />
                {settings.showSearchBar ? (
                  <>
                    <SettingsRow label={t("searchBarShape")} hint={t("searchBarShapeHint")}>
                      <SegmentedControl<SearchBarShape>
                        {...control("searchBarShape")}
                        options={[
                          { value: "rounded", label: t("searchBarShapeRounded") },
                          { value: "pill", label: t("searchBarShapePill") },
                        ]}
                        p={p}
                      />
                    </SettingsRow>
                    <SettingsRow label={t("searchBarSurface")} hint={t("searchBarSurfaceHint")}>
                      <SegmentedControl<SearchBarSurface>
                        {...control("searchBarSurface")}
                        options={[
                          { value: "normal", label: t("searchBarSurfaceNormal") },
                          { value: "glass", label: t("searchBarSurfaceGlass") },
                        ]}
                        p={p}
                      />
                    </SettingsRow>
                  </>
                ) : null}
              </SettingsCard>
            </SettingsSection>

            <SettingsSection title={t("settingsSectionSections")}>
              <SettingsCard>
                <SettingsRow label={t("sortTitle")} hint={t("viewHelp")}>
                  <Pressable testID="sidebar-settings-view" accessibilityRole="button" disabled={disabled}
                    accessibilityState={{ expanded: !!viewPage, disabled }}
                    onPress={() => showView(viewPage ? null : "view")}
                    style={({ pressed }) => ({ flexDirection: "row", alignItems: "center", gap: 5, minHeight: 34,
                      paddingHorizontal: 8, borderRadius: 7, backgroundColor: pressed ? p.pressed : p.accentTint })}>
                    <Text style={{ fontSize: 12, fontWeight: "500", color: p.accentText }}>{t(viewPage ? "hideView" : "showView")}</Text>
                    <Icon name={viewPage ? "ChevronUp" : "ChevronDown"} size={14} color={p.accentText} />
                  </Pressable>
                </SettingsRow>
                {viewPage ? (
                  <View style={{ padding: 8, alignSelf: "stretch" }}>
                    {viewPage !== "view" ? (
                      <Pressable testID="sidebar-settings-view-back" accessibilityRole="button" onPress={() => showView("view")}
                        style={{ alignSelf: "flex-start", minHeight: 34, flexDirection: "row", alignItems: "center", gap: 6 }}>
                        <Icon name="ChevronLeft" size={15} color={p.accentText} />
                        <Text style={{ color: p.accentText, fontSize: 13 }}>{t("viewBack")}</Text>
                      </Pressable>
                    ) : null}
                    <ViewOptions p={p} compact={props.layout.compact} page={viewPage} onPage={showView}
                      settings={settings} onPatch={patchMany} multiHost focusedSubtree={false} filtering={false} />
                  </View>
                ) : null}
                <SettingsSwitch
                  label={t("showGeneral")}
                  hint={t("showGeneralHint")}
                  {...control("showGeneral")}
                />
                <SettingsSwitch
                  label={t("hideBackgroundOnlyProjects")}
                  hint={t("hideBackgroundOnlyProjectsHint")}
                  {...control("hideBackgroundOnlyProjects")}
                />
              </SettingsCard>
            </SettingsSection>

            <SettingsSection title={t("settingsSectionFolding")}>
              <SettingsCard>
                <SettingsSwitch
                  label={t("defaultCollapseSubagents")}
                  hint={t("defaultCollapseSubagentsHint")}
                  {...control("defaultCollapseSubagents")}
                />
                <SettingsSwitch
                  label={t("keepActiveVisible")}
                  hint={t("keepActiveVisibleHint")}
                  {...control("keepActiveVisibleWhenCollapsed")}
                />
                <SettingsSwitch
                  label={t("keepRunningVisible")}
                  hint={t("keepRunningVisibleHint")}
                  {...control("keepRunningVisibleWhenCollapsed")}
                />
                <SettingsRow label={t("maxVisibleSessions")} hint={t("maxVisibleSessionsHint")}>
                  <PresetStepper field="maxVisibleSessions" value={settings.maxVisibleSessions} disabled={disabled} patch={patch} p={p} />
                </SettingsRow>
                <SettingsRow label={t("maxVisibleProjects")} hint={t("maxVisibleProjectsHint")}>
                  <PresetStepper field="maxVisibleProjects" value={settings.maxVisibleProjects} disabled={disabled} patch={patch} p={p} />
                </SettingsRow>
                <SettingsSwitch
                  label={t("nestSameProjectDispatches")}
                  hint={t("nestSameProjectDispatchesHint")}
                  {...control("nestSameProjectDispatches")}
                />
                <SettingsSwitch
                  label={t("groupClosedSessions")}
                  hint={t("groupClosedSessionsHint")}
                  {...control("groupClosedSessions")}
                />
              </SettingsCard>
            </SettingsSection>

            <SettingsSection title={t("settingsSectionRunning")}>
              <SettingsCard>
                <SettingsSwitch
                  label={t("showRunningItems")}
                  hint={t("showRunningItemsHint")}
                  {...control("showRunningItems")}
                />
                <SettingsSwitch
                  label={t("showOpenPanels")}
                  hint={t("showOpenPanelsHint")}
                  {...control("showOpenPanels")}
                />
                <SettingsRow label={t("terminalDisplay")} hint={t("terminalDisplayHint")}>
                  <SegmentedControl<TerminalDisplayMode>
                    {...control("terminalDisplay")}
                    options={[
                      { value: "rows", label: t("terminalDisplayRows") },
                      { value: "chip", label: t("terminalDisplayChip") },
                    ]}
                    p={p}
                  />
                </SettingsRow>
                {settings.showRunningItems || settings.terminalDisplay === "rows" ? (
                  <SettingsRow label={t("maxRunningRows")} hint={t("maxRunningRowsHint")}>
                    <PresetStepper field="maxRunningRows" value={settings.maxRunningRows} disabled={disabled} patch={patch} p={p} />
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
