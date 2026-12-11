import { memo, useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { Modal as RNModal, Platform, Pressable, ScrollView, Text, View, type TextStyle, type ViewStyle } from "react-native";
import { useTranslation } from "@getpaseo/plugin/client";
import { Icon, Modal, TextInput } from "@getpaseo/plugin/client/ui";
import {
  FILTER_STATUS_BUCKETS,
  activeSidebarFilterCount,
  isSidebarFilterActive,
  type FilterStatusBucket,
  type SidebarFilter,
} from "../../shared/sidebar-logic";
import type {
  SearchBarShape,
  SearchBarSurface,
  SidebarGeometry,
  SidebarSortMode,
} from "../../shared/sidebar-settings";
import { isDark, withAlpha, type Palette } from "../look";
import { ProviderMark } from "../marks";
import { extText } from "./ext-strings";

export interface SidebarHostOption {
  readonly id: string;
  readonly label: string;
}

export type ActivePopover = "filter" | "sort" | null;

const POPOVER_WIDTH = 252;
const VIEWPORT_PAD = 8;
/** Trailing idle delay so search runs after the user pauses typing instead of mid-word. */
export const SEARCH_DEBOUNCE_MS = 240;

function clampPopoverPosition(anchorRight: number, anchorBottom: number): { left: number; top: number } {
  const win = typeof globalThis !== "undefined" ? (globalThis as { innerWidth?: number; innerHeight?: number }) : {};
  const vw = typeof win.innerWidth === "number" ? win.innerWidth : 1200;
  const vh = typeof win.innerHeight === "number" ? win.innerHeight : 800;
  const rawLeft = anchorRight - POPOVER_WIDTH;
  const left = Math.max(VIEWPORT_PAD, Math.min(rawLeft, vw - POPOVER_WIDTH - VIEWPORT_PAD));
  const top = Math.max(VIEWPORT_PAD, Math.min(anchorBottom + 6, vh - 300));
  return { left, top };
}

function statusDotColor(bucket: FilterStatusBucket, p: Palette): string {
  switch (bucket) {
    case "running":
    case "waiting":
      return p.running;
    case "needs_input":
      return p.warning;
    case "attention":
      return p.success;
    case "failed":
      return p.danger;
  }
}

function statusLabelKey(bucket: FilterStatusBucket) {
  switch (bucket) {
    case "running":
      return "filterStatusRunning" as const;
    case "waiting":
      return "filterStatusWaiting" as const;
    case "needs_input":
      return "filterStatusNeedsInput" as const;
    case "attention":
      return "filterStatusUnread" as const;
    case "failed":
      return "filterStatusFailed" as const;
  }
}

function formatProviderLabel(provider: string): string {
  const trimmed = provider.trim();
  if (!trimmed) return provider;
  return trimmed.charAt(0).toUpperCase() + trimmed.slice(1);
}

/**
 * Shared visual tokens for the unified search bar (used by both `SidebarHeader` and `LivePreview`).
 * Supports pill (999px) vs softly rounded square (8px), and normal flat vs translucent Liquid Glass.
 */
export function searchBarVisualStyle({
  shape,
  surface,
  p,
  hovered = false,
  focused = false,
}: {
  shape: SearchBarShape;
  surface: SearchBarSurface;
  p: Palette;
  hovered?: boolean;
  focused?: boolean;
}): {
  capsule: ViewStyle;
  buttonRadius: number;
  chipRadius: number;
} {
  const pill = shape === "pill";
  const borderRadius = pill ? 999 : 8;
  const buttonRadius = pill ? 999 : 6;
  const chipRadius = pill ? 999 : 6;
  const paddingLeft = pill ? 12 : 9;
  const paddingRight = pill ? 5 : 4;
  const webTransition =
    Platform.OS === "web"
      ? { transition: "background-color 150ms ease, border-color 150ms ease, box-shadow 150ms ease" }
      : null;

  const dark = isDark(p.background);
  const focusRing = `0 0 0 2px ${withAlpha(p.accent, dark ? 0.18 : 0.13)}`;

  if (surface === "glass") {
    const baseBg = dark
      ? withAlpha(p.hover, focused ? 0.8 : hovered ? 0.72 : 0.6)
      : withAlpha(p.background, focused ? 0.92 : hovered ? 0.84 : 0.74);
    const baseBorder = dark
      ? withAlpha(p.foreground, hovered ? 0.18 : 0.12)
      : withAlpha(p.foreground, hovered ? 0.14 : 0.09);
    const baseShadow = dark
      ? "0 8px 22px rgba(0, 0, 0, 0.26), inset 0 1px 0 rgba(255, 255, 255, 0.14), inset 0 -1px 0 rgba(255, 255, 255, 0.03)"
      : "0 6px 18px rgba(15, 23, 42, 0.07), 0 1px 2px rgba(15, 23, 42, 0.04), inset 0 1px 0 rgba(255, 255, 255, 0.82)";
    const webGlass =
      Platform.OS === "web"
        ? {
            backdropFilter: "blur(18px) saturate(165%)",
            WebkitBackdropFilter: "blur(18px) saturate(165%)",
            boxShadow: focused ? `${baseShadow}, ${focusRing}` : baseShadow,
          }
        : {
            shadowColor: "#000000",
            shadowOpacity: dark ? 0.24 : 0.07,
            shadowRadius: 12,
            shadowOffset: { width: 0, height: 4 },
            elevation: 6,
          };
    return {
      capsule: {
        borderRadius,
        paddingLeft,
        paddingRight,
        borderWidth: 1,
        borderColor: focused ? p.accentBorder : baseBorder,
        backgroundColor: Platform.OS === "web" ? baseBg : withAlpha(p.background, 0.88),
        ...webGlass,
        ...webTransition,
      } as unknown as ViewStyle,
      buttonRadius,
      chipRadius,
    };
  }

  return {
    capsule: {
      borderRadius,
      paddingLeft,
      paddingRight,
      borderWidth: 1,
      borderColor: focused
        ? p.accentBorder
        : dark
          ? withAlpha(p.foreground, hovered ? 0.14 : 0.09)
          : withAlpha(p.foreground, hovered ? 0.16 : 0.1),
      backgroundColor: dark
        ? withAlpha(p.foreground, focused ? 0.08 : hovered ? 0.065 : 0.045)
        : focused
          ? withAlpha(p.background, 0.94)
          : withAlpha(p.foreground, hovered ? 0.055 : 0.038),
      ...(Platform.OS === "web" && focused ? { boxShadow: focusRing } : null),
      ...webTransition,
    } as unknown as ViewStyle,
    buttonRadius,
    chipRadius,
  };
}

/**
 * Unified sidebar search bar with two separate trailing icons (Filter + Sort) separated by a
 * subtle vertical hairline. Supports Pill vs Rounded Square shapes and Normal vs Liquid Glass
 * surfaces. Lives at index 0 of the list's ScrollView so normal mode scrolls away when idle and
 * sticks when filtering, while Liquid Glass floats gently over scrolling rows with real blur.
 */
export const SidebarHeader = memo(function SidebarHeader({
  filter,
  onChangeFilter,
  onCommitQuery,
  onClearFilter,
  clearToken = 0,
  matchedCount,
  projectSortMode,
  sortMode,
  onChangeProjectSort,
  onChangeSortMode,
  onStartReorder,
  hasProjects = false,
  allProjectsCollapsed = false,
  onToggleAllProjects,
  onOpenSettings,
  availableProviders,
  hosts,
  compact,
  p,
  g,
  shape = "rounded",
  surface = "normal",
  focusRef,
  onSearchFocusChange,
  onSearchBlur,
  onPopoverChange,
}: {
  filter: SidebarFilter;
  onChangeFilter(next: SidebarFilter): void;
  onCommitQuery?: (query: string) => void;
  onClearFilter(): void;
  clearToken?: number;
  matchedCount: number;
  projectSortMode: SidebarSortMode;
  sortMode: SidebarSortMode;
  onChangeProjectSort(mode: SidebarSortMode): void;
  onChangeSortMode(mode: SidebarSortMode): void;
  onStartReorder(): void;
  hasProjects?: boolean;
  allProjectsCollapsed?: boolean;
  onToggleAllProjects?: () => void;
  onOpenSettings?: () => void;
  availableProviders: readonly string[];
  hosts: readonly SidebarHostOption[];
  compact: boolean;
  p: Palette;
  g: SidebarGeometry;
  shape?: SearchBarShape;
  surface?: SearchBarSurface;
  focusRef?: { current: (() => void) | null };
  onSearchFocusChange?: (focused: boolean) => void;
  onSearchBlur?: () => void;
  onPopoverChange?: (popover: ActivePopover) => void;
}) {
  const { t } = useTranslation(extText);
  const [focused, setFocused] = useState(false);
  const [draftState, setDraftState] = useState<{ token: number; value: string }>(() => ({
    token: clearToken,
    value: filter.query,
  }));
  // Input state flows strictly one-way (SidebarHeader -> parent) so delayed parent
  // startTransition commits can never roll back newer keystrokes. Only an explicit
  // external clearToken bump resets the input cleanly without calling setState in render.
  const draftQuery = draftState.token === clearToken ? draftState.value : "";
  const [capsuleHovered, setCapsuleHovered] = useState(false);
  const [popover, setPopover] = useState<ActivePopover>(null);
  const [anchor, setAnchor] = useState<{ right: number; bottom: number }>({ right: 268, bottom: 72 });
  const filterBtnRef = useRef<View>(null);
  const sortBtnRef = useRef<View>(null);
  const inputRef = useRef<{ focus?: () => void; blur?: () => void } | null>(null);
  const filterRef = useRef(filter);
  filterRef.current = filter;
  const onChangeFilterRef = useRef(onChangeFilter);
  onChangeFilterRef.current = onChangeFilter;
  const onCommitQueryRef = useRef(onCommitQuery);
  onCommitQueryRef.current = onCommitQuery;
  const clearTokenRef = useRef(clearToken);
  clearTokenRef.current = clearToken;
  const draftQueryRef = useRef(draftQuery);
  draftQueryRef.current = draftQuery;
  const composingRef = useRef(false);
  const debounceTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const setDraftQuery = useCallback((next: string) => {
    draftQueryRef.current = next;
    setDraftState({ token: clearTokenRef.current, value: next });
  }, []);

  const cancelDebounce = useCallback(() => {
    if (debounceTimerRef.current !== null) {
      clearTimeout(debounceTimerRef.current);
      debounceTimerRef.current = null;
    }
  }, []);

  useEffect(() => {
    composingRef.current = false;
    cancelDebounce();
  }, [clearToken, cancelDebounce]);

  useEffect(() => () => cancelDebounce(), [cancelDebounce]);

  const commitQueryNow = useCallback(
    (next: string) => {
      cancelDebounce();
      if (onCommitQueryRef.current) {
        onCommitQueryRef.current(next);
      } else {
        onChangeFilterRef.current({ ...filterRef.current, query: next });
      }
    },
    [cancelDebounce],
  );

  const scheduleQueryCommit = useCallback(
    (next: string) => {
      cancelDebounce();
      if (next.length === 0) {
        commitQueryNow("");
        return;
      }
      const scheduledToken = clearTokenRef.current;
      debounceTimerRef.current = setTimeout(() => {
        debounceTimerRef.current = null;
        if (clearTokenRef.current !== scheduledToken) return;
        commitQueryNow(draftQueryRef.current);
      }, SEARCH_DEBOUNCE_MS);
    },
    [cancelDebounce, commitQueryNow],
  );

  const handleQueryChange = useCallback(
    (next: string) => {
      setDraftQuery(next);
      if (composingRef.current) {
        cancelDebounce();
        return;
      }
      scheduleQueryCommit(next);
    },
    [cancelDebounce, scheduleQueryCommit, setDraftQuery],
  );

  const clearQueryImmediate = useCallback(() => {
    composingRef.current = false;
    cancelDebounce();
    setDraftQuery("");
    if (onCommitQueryRef.current) {
      onCommitQueryRef.current("");
    } else if (filterRef.current.query.length > 0) {
      onChangeFilterRef.current({ ...filterRef.current, query: "" });
    }
  }, [cancelDebounce, setDraftQuery]);

  const submitQueryImmediate = useCallback(() => {
    if (composingRef.current) return;
    commitQueryNow(draftQueryRef.current);
  }, [commitQueryNow]);

  useEffect(() => {
    if (!focusRef) return;
    focusRef.current = () => inputRef.current?.focus?.();
    return () => {
      focusRef.current = null;
    };
  }, [focusRef]);

  const updatePopover = useCallback(
    (next: ActivePopover) => {
      setPopover(next);
      onPopoverChange?.(next);
    },
    [onPopoverChange],
  );

  const closePopover = useCallback(() => updatePopover(null), [updatePopover]);

  const openFrom = useCallback(
    (kind: Exclude<ActivePopover, null>, ref: { current: View | null }) => {
      if (popover === kind) {
        updatePopover(null);
        return;
      }
      if (!compact && Platform.OS === "web" && ref.current?.measureInWindow) {
        ref.current.measureInWindow((x, y, width, height) => {
          if (width > 0 || height > 0) setAnchor({ right: x + width, bottom: y + height });
          updatePopover(kind);
        });
      } else {
        updatePopover(kind);
      }
    },
    [popover, compact, updatePopover],
  );

  useEffect(() => {
    if (!popover || compact || Platform.OS !== "web") return;
    const target = globalThis as unknown as {
      addEventListener?: (type: string, fn: (e: { key?: string }) => void) => void;
      removeEventListener?: (type: string, fn: (e: { key?: string }) => void) => void;
    };
    const onKey = (e: { key?: string }) => {
      if (e.key === "Escape") closePopover();
    };
    const onDismiss = () => closePopover();
    target.addEventListener?.("keydown", onKey);
    target.addEventListener?.("resize", onDismiss);
    target.addEventListener?.("blur", onDismiss);
    return () => {
      target.removeEventListener?.("keydown", onKey);
      target.removeEventListener?.("resize", onDismiss);
      target.removeEventListener?.("blur", onDismiss);
    };
  }, [popover, compact, closePopover]);

  const filtering = isSidebarFilterActive(filter);
  const fCount = activeSidebarFilterCount(filter);
  const nonDefaultSort = projectSortMode !== "manual" || sortMode !== "last_prompt";
  const capsuleHeight = Math.max(34, Math.min(40, g.rowMinHeight + 2));
  const visual = searchBarVisualStyle({
    shape,
    surface,
    p,
    hovered: capsuleHovered,
    focused,
  });

  const toggleStatus = (bucket: FilterStatusBucket) => {
    cancelDebounce();
    const exists = filter.statuses.includes(bucket);
    const statuses = exists ? filter.statuses.filter((s) => s !== bucket) : [...filter.statuses, bucket];
    onChangeFilter({ ...filter, query: draftQueryRef.current, statuses });
  };

  const toggleProvider = (provider: string) => {
    cancelDebounce();
    const exists = filter.providers.includes(provider);
    const providers = exists ? filter.providers.filter((item) => item !== provider) : [...filter.providers, provider];
    onChangeFilter({ ...filter, query: draftQueryRef.current, providers });
  };

  const toggleHost = (hostId: string) => {
    cancelDebounce();
    onChangeFilter({ ...filter, query: draftQueryRef.current, hostId: filter.hostId === hostId ? null : hostId });
  };

  const resetStructuredFilters = () => {
    cancelDebounce();
    onChangeFilter({ ...filter, query: draftQueryRef.current, statuses: [], providers: [], hostId: null });
  };

  const inputStyle = {
    flex: 1,
    minWidth: 0,
    color: p.foreground,
    fontSize: g.titleFontSize,
    lineHeight: g.titleFontSize + 5,
    paddingVertical: 0,
    paddingHorizontal: 0,
    ...(Platform.OS === "web" ? { outlineStyle: "none", userSelect: "text" } : null),
  } as unknown as TextStyle;

  const webInputProps =
    Platform.OS === "web"
      ? ({
          onCompositionStart: () => {
            composingRef.current = true;
            cancelDebounce();
          },
          onCompositionEnd: (e?: { currentTarget?: { value?: string } }) => {
            composingRef.current = false;
            const latest =
              typeof e?.currentTarget?.value === "string" ? e.currentTarget.value : draftQueryRef.current;
            if (latest !== draftQueryRef.current) {
              draftQueryRef.current = latest;
              setDraftQuery(latest);
            }
            scheduleQueryCommit(latest);
          },
          onKeyDown: (e: { key?: string; isComposing?: boolean; nativeEvent?: { isComposing?: boolean } }) => {
            if (e.key === "Escape") {
              if (draftQueryRef.current.length > 0 || filterRef.current.query.length > 0) clearQueryImmediate();
              inputRef.current?.blur?.();
              return;
            }
            if (e.key === "Enter" && !composingRef.current && !e.isComposing && !e.nativeEvent?.isComposing) {
              submitQueryImmediate();
            }
          },
        } as Record<string, unknown>)
      : undefined;

  const filterContent = (
    <View style={{ gap: 10 }}>
      <View style={{ gap: 6 }}>
        <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", paddingHorizontal: 2 }}>
          <Text style={{ fontSize: 12, fontWeight: "600", color: p.muted }}>{t("filterStatusGroup")}</Text>
          {fCount > 0 ? (
            <Pressable accessibilityRole="button" onPress={resetStructuredFilters} hitSlop={6}>
              <Text style={{ fontSize: 11.5, fontWeight: "500", color: p.accent }}>{t("filterReset")}</Text>
            </Pressable>
          ) : null}
        </View>
        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
          {FILTER_STATUS_BUCKETS.map((bucket) => (
            <FilterChip
              key={bucket}
              selected={filter.statuses.includes(bucket)}
              label={t(statusLabelKey(bucket))}
              radius={visual.chipRadius}
              leading={
                bucket === "waiting" ? (
                  <View
                    style={{
                      width: 7,
                      height: 7,
                      borderRadius: 4,
                      borderWidth: 1.5,
                      borderStyle: "dashed",
                      borderColor: statusDotColor(bucket, p),
                    }}
                  />
                ) : (
                  <View
                    style={{
                      width: 7,
                      height: 7,
                      borderRadius: 4,
                      backgroundColor: statusDotColor(bucket, p),
                    }}
                  />
                )
              }
              onPress={() => toggleStatus(bucket)}
              p={p}
            />
          ))}
        </View>
      </View>

      {availableProviders.length > 0 ? (
        <>
          <View style={{ height: 1, backgroundColor: p.guide }} />
          <View style={{ gap: 6 }}>
            <Text style={{ fontSize: 12, fontWeight: "600", color: p.muted, paddingHorizontal: 2 }}>
              {t("filterProviderGroup")}
            </Text>
            <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
              {availableProviders.map((provider) => (
                <FilterChip
                  key={provider}
                  selected={filter.providers.includes(provider)}
                  label={formatProviderLabel(provider)}
                  radius={visual.chipRadius}
                  leading={<ProviderMark provider={provider} p={p} />}
                  onPress={() => toggleProvider(provider)}
                  p={p}
                />
              ))}
            </View>
          </View>
        </>
      ) : null}

      {hosts.length > 1 ? (
        <>
          <View style={{ height: 1, backgroundColor: p.guide }} />
          <View style={{ gap: 6 }}>
            <Text style={{ fontSize: 12, fontWeight: "600", color: p.muted, paddingHorizontal: 2 }}>
              {t("filterHostGroup")}
            </Text>
            <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
              {hosts.map((host) => (
                <FilterChip
                  key={host.id}
                  selected={filter.hostId === host.id}
                  label={host.label}
                  radius={visual.chipRadius}
                  leading={<Icon name="Server" size={11} color={p.muted} />}
                  onPress={() => toggleHost(host.id)}
                  p={p}
                />
              ))}
            </View>
          </View>
        </>
      ) : null}
    </View>
  );

  const projectSortOptions: readonly { readonly value: SidebarSortMode; readonly label: string }[] = [
    { value: "manual", label: t("sortManual") },
    { value: "last_prompt", label: t("sortLastPrompt") },
    { value: "last_activity", label: t("sortLastActivity") },
  ];
  const sessionSortOptions: readonly { readonly value: SidebarSortMode; readonly label: string }[] = [
    { value: "last_prompt", label: t("sortLastPrompt") },
    { value: "last_activity", label: t("sortLastActivity") },
    { value: "manual", label: t("sortManual") },
  ];

  const sortContent = (
    <View style={{ gap: 8 }}>
      <View style={{ gap: 2 }}>
        <Text style={{ fontSize: 11.5, fontWeight: "600", color: p.muted, paddingHorizontal: 8, paddingBottom: 2 }}>
          {t("sortProjectsGroup")}
        </Text>
        {projectSortOptions.map((opt) => (
          <SortOptionRow
            key={opt.value}
            label={opt.label}
            selected={projectSortMode === opt.value}
            compact={compact}
            onPress={() => {
              onChangeProjectSort(opt.value);
              closePopover();
            }}
            p={p}
          />
        ))}
        {projectSortMode === "manual" ? (
          <Pressable
            testID="sidebar-sort-reorder-projects"
            accessibilityRole="button"
            onPress={() => {
              closePopover();
              onStartReorder();
            }}
            style={({ pressed }) => ({
              flexDirection: "row",
              alignItems: "center",
              gap: 6,
              paddingHorizontal: 8,
              paddingVertical: 6,
              borderRadius: 7,
              backgroundColor: pressed ? p.pressed : "transparent",
            })}
          >
            <Icon name="ArrowUpDown" size={12} color={p.accent} />
            <Text style={{ fontSize: 12, fontWeight: "500", color: p.accent }}>{t("sortReorderProjects")}</Text>
          </Pressable>
        ) : null}
        {hasProjects && onToggleAllProjects ? (
          <Pressable
            testID="sidebar-sort-toggle-all-projects"
            accessibilityRole="button"
            onPress={() => {
              closePopover();
              onToggleAllProjects();
            }}
            style={({ pressed }) => ({
              flexDirection: "row",
              alignItems: "center",
              gap: 6,
              paddingHorizontal: 8,
              paddingVertical: 6,
              borderRadius: 7,
              backgroundColor: pressed ? p.pressed : "transparent",
            })}
          >
            <Icon name={allProjectsCollapsed ? "ChevronsUpDown" : "ChevronsDownUp"} size={12} color={p.muted} />
            <Text style={{ fontSize: 12, fontWeight: "500", color: p.foreground }}>
              {allProjectsCollapsed ? t("sortExpandAllProjects") : t("sortCollapseAllProjects")}
            </Text>
          </Pressable>
        ) : null}
      </View>

      <View style={{ height: 1, backgroundColor: p.guide }} />

      <View style={{ gap: 2 }}>
        <Text style={{ fontSize: 11.5, fontWeight: "600", color: p.muted, paddingHorizontal: 8, paddingBottom: 2 }}>
          {t("sortSessionsGroup")}
        </Text>
        {sessionSortOptions.map((opt) => (
          <SortOptionRow
            key={opt.value}
            label={opt.label}
            selected={sortMode === opt.value}
            compact={compact}
            onPress={() => {
              onChangeSortMode(opt.value);
              closePopover();
            }}
            p={p}
          />
        ))}
      </View>

      {onOpenSettings ? (
        <>
          <View style={{ height: 1, backgroundColor: p.guide }} />
          <Pressable
            testID="sidebar-sort-open-settings"
            accessibilityRole="button"
            onPress={() => {
              closePopover();
              onOpenSettings();
            }}
            style={({ pressed }) => ({
              flexDirection: "row",
              alignItems: "center",
              gap: 6,
              paddingHorizontal: 8,
              paddingVertical: compact ? 8 : 6,
              borderRadius: 7,
              backgroundColor: pressed ? p.pressed : "transparent",
            })}
          >
            <Icon name="SlidersHorizontal" size={12} color={p.muted} />
            <Text style={{ fontSize: 12, fontWeight: "500", color: p.foreground }}>{t("sortOpenSettings")}</Text>
          </Pressable>
        </>
      ) : null}
    </View>
  );

  const selectedHostLabel = filter.hostId ? hosts.find((h) => h.id === filter.hostId)?.label ?? filter.hostId : null;
  const dark = isDark(p.background);
  const glass = surface === "glass";
  const sticky = filtering || glass;
  const webStickyNormal = Platform.OS === "web" && filtering && !glass;

  const containerStyle = {
    marginHorizontal: -8,
    paddingHorizontal: 8,
    paddingTop: glass ? 6 : 4,
    paddingBottom: glass ? 8 : 6,
    marginBottom: 4,
    // Keep the web container transparent so it never clashes with Paseo's sidebar rail surface
    // (which differs from surface0 in light mode and many themes). When normal mode turns sticky
    // during filtering, blur softly softens rows scrolling behind without changing idle appearance.
    backgroundColor: Platform.OS !== "web" && filtering && !glass ? p.background : "transparent",
    gap: 6,
    ...(webStickyNormal
      ? {
          backdropFilter: "blur(14px) saturate(140%)",
          WebkitBackdropFilter: "blur(14px) saturate(140%)",
        }
      : null),
    ...(Platform.OS === "web" && sticky ? { position: "sticky", top: 0, zIndex: 20 } : null),
  } as unknown as ViewStyle;

  const glassSummaryPillStyle =
    glass
      ? ({
          paddingHorizontal: 8,
          height: 21,
          borderRadius: visual.chipRadius,
          borderWidth: 1,
          borderColor: withAlpha(p.foreground, dark ? 0.12 : 0.08),
          backgroundColor: dark ? withAlpha(p.hover, 0.76) : withAlpha(p.background, 0.8),
          ...(Platform.OS === "web"
            ? {
                backdropFilter: "blur(14px) saturate(155%)",
                WebkitBackdropFilter: "blur(14px) saturate(155%)",
              }
            : null),
        } as unknown as ViewStyle)
      : null;

  return (
    <View testID="sidebar-micro-header" style={containerStyle}>
      <View
        testID="sidebar-search-capsule"
        onPointerEnter={!compact && Platform.OS === "web" ? () => setCapsuleHovered(true) : undefined}
        onPointerLeave={!compact && Platform.OS === "web" ? () => setCapsuleHovered(false) : undefined}
        style={[
          {
            height: capsuleHeight,
            flexDirection: "row",
            alignItems: "center",
            gap: 6,
          },
          visual.capsule,
        ]}
      >
        <Icon
          name="Search"
          size={14}
          color={focused || draftQuery.length > 0 ? p.foreground : withAlpha(p.muted, 0.78)}
        />
        <TextInput
          ref={inputRef as never}
          testID="sidebar-search-input"
          accessibilityLabel={t("searchPlaceholder")}
          value={draftQuery}
          onChangeText={handleQueryChange}
          placeholder={t("searchPlaceholder")}
          placeholderTextColor={withAlpha(p.muted, 0.65)}
          autoCapitalize="none"
          autoCorrect={false}
          returnKeyType="search"
          onFocus={() => {
            setFocused(true);
            onSearchFocusChange?.(true);
          }}
          onBlur={() => {
            setFocused(false);
            onSearchFocusChange?.(false);
            if (draftQueryRef.current.length === 0) onSearchBlur?.();
          }}
          onSubmitEditing={Platform.OS !== "web" ? submitQueryImmediate : undefined}
          style={inputStyle}
          {...webInputProps}
        />
        {draftQuery.length > 0 ? (
          <Pressable
            testID="sidebar-search-clear"
            accessibilityRole="button"
            accessibilityLabel={t("searchClear")}
            hitSlop={6}
            onPress={clearQueryImmediate}
            style={({ pressed }) => ({
              width: 22,
              height: 22,
              borderRadius: visual.buttonRadius,
              alignItems: "center",
              justifyContent: "center",
              backgroundColor: pressed ? p.pressed : "transparent",
            })}
          >
            <Icon name="X" size={13} color={p.muted} />
          </Pressable>
        ) : null}

        <View style={{ width: 1, height: 14, backgroundColor: p.guide, marginHorizontal: 1 }} />

        <View style={{ flexDirection: "row", alignItems: "center", gap: 2 }}>
          <View ref={filterBtnRef} collapsable={false}>
            <HeaderIconButton
              testID="sidebar-filter-button"
              icon="ListFilter"
              label={t("filterButton")}
              active={fCount > 0 || popover === "filter"}
              badgeCount={fCount}
              radius={visual.buttonRadius}
              compact={compact}
              onPress={() => openFrom("filter", filterBtnRef)}
              p={p}
            />
          </View>
          <View ref={sortBtnRef} collapsable={false}>
            <HeaderIconButton
              testID="sidebar-sort-button"
              icon="ArrowUpDown"
              label={t("sortButton")}
              active={popover === "sort"}
              showDot={nonDefaultSort}
              radius={visual.buttonRadius}
              compact={compact}
              onPress={() => openFrom("sort", sortBtnRef)}
              p={p}
            />
          </View>
        </View>
      </View>

      {filtering ? (
        <View
          testID="sidebar-active-filter-strip"
          style={{
            flexDirection: "row",
            alignItems: "center",
            flexWrap: "wrap",
            gap: 4,
            paddingHorizontal: 2,
          }}
        >
          {filter.statuses.map((bucket) => (
            <ActiveChip
              key={`st:${bucket}`}
              label={t(statusLabelKey(bucket))}
              radius={visual.chipRadius}
              glass={glass}
              leading={
                <View style={{ width: 6, height: 6, borderRadius: 3, backgroundColor: statusDotColor(bucket, p) }} />
              }
              onRemove={() => toggleStatus(bucket)}
              p={p}
            />
          ))}
          {filter.providers.map((provider) => (
            <ActiveChip
              key={`pr:${provider}`}
              label={formatProviderLabel(provider)}
              radius={visual.chipRadius}
              glass={glass}
              onRemove={() => toggleProvider(provider)}
              p={p}
            />
          ))}
          {selectedHostLabel ? (
            <ActiveChip
              key="host"
              label={selectedHostLabel}
              radius={visual.chipRadius}
              glass={glass}
              onRemove={() => {
                cancelDebounce();
                onChangeFilter({ ...filter, query: draftQueryRef.current, hostId: null });
              }}
              p={p}
            />
          ) : null}
          <View
            style={[
              { marginLeft: "auto", flexDirection: "row", alignItems: "center", gap: 6 },
              glassSummaryPillStyle,
            ]}
          >
            <Text style={{ fontSize: 11, color: p.muted }}>{t("filterMatches", { n: matchedCount })}</Text>
            <Pressable
              testID="sidebar-filter-clear-all"
              accessibilityRole="button"
              hitSlop={6}
              onPress={() => {
                composingRef.current = false;
                cancelDebounce();
                draftQueryRef.current = "";
                setDraftQuery("");
                onClearFilter();
              }}
            >
              <Text style={{ fontSize: 11, fontWeight: "600", color: p.accent }}>{t("filterClearAll")}</Text>
            </Pressable>
          </View>
        </View>
      ) : null}

      {popover ? (
        <HeaderPopover
          title={popover === "filter" ? t("filterTitle") : t("sortTitle")}
          anchor={anchor}
          compact={compact}
          shape={shape}
          surface={surface}
          onClose={closePopover}
          p={p}
        >
          {popover === "filter" ? filterContent : sortContent}
        </HeaderPopover>
      ) : null}
    </View>
  );
});

export function SidebarFilterEmptyState({
  onClear,
  p,
}: {
  onClear(): void;
  p: Palette;
}) {
  const { t } = useTranslation(extText);
  return (
    <View
      testID="sidebar-filter-empty"
      style={{
        alignItems: "center",
        justifyContent: "center",
        paddingHorizontal: 16,
        paddingVertical: 32,
        gap: 6,
      }}
    >
      <Icon name="Search" size={18} color={p.idle} />
      <Text style={{ fontSize: 13, fontWeight: "600", color: p.foreground, textAlign: "center" }}>
        {t("filterEmptyTitle")}
      </Text>
      <Text style={{ fontSize: 12, color: p.muted, textAlign: "center" }}>{t("filterEmptyHint")}</Text>
      <Pressable
        accessibilityRole="button"
        onPress={onClear}
        style={({ pressed }) => ({
          marginTop: 6,
          paddingHorizontal: 12,
          paddingVertical: 6,
          borderRadius: 999,
          backgroundColor: pressed ? p.accentTintStrong : p.accentTint,
          borderWidth: 1,
          borderColor: p.accentBorder,
        })}
      >
        <Text style={{ fontSize: 12.5, fontWeight: "600", color: p.accent }}>{t("filterEmptyAction")}</Text>
      </Pressable>
    </View>
  );
}

function HeaderIconButton({
  testID,
  icon,
  label,
  active,
  badgeCount = 0,
  showDot = false,
  radius,
  compact,
  onPress,
  p,
}: {
  testID: string;
  icon: string;
  label: string;
  active: boolean;
  badgeCount?: number;
  showDot?: boolean;
  radius: number;
  compact: boolean;
  onPress(): void;
  p: Palette;
}) {
  const [hovered, setHovered] = useState(false);
  const dark = isDark(p.background);
  return (
    <Pressable
      testID={testID}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ selected: active }}
      hitSlop={4}
      onPress={onPress}
      onPointerEnter={!compact && Platform.OS === "web" ? () => setHovered(true) : undefined}
      onPointerLeave={!compact && Platform.OS === "web" ? () => setHovered(false) : undefined}
      style={({ pressed }) => ({
        width: 24,
        height: 24,
        borderRadius: radius,
        alignItems: "center",
        justifyContent: "center",
        backgroundColor: pressed
          ? withAlpha(p.foreground, dark ? 0.15 : 0.11)
          : active
            ? p.accentTint
            : hovered
              ? withAlpha(p.foreground, dark ? 0.1 : 0.07)
              : "transparent",
      })}
    >
      <Icon
        name={icon}
        size={14}
        color={active ? p.accent : hovered ? p.foreground : withAlpha(p.muted, 0.82)}
      />
      {badgeCount > 0 ? (
        <View
          style={{
            position: "absolute",
            top: 0,
            right: 0,
            minWidth: 13,
            height: 13,
            paddingHorizontal: 2.5,
            borderRadius: 6.5,
            backgroundColor: p.accent,
            alignItems: "center",
            justifyContent: "center",
          }}
        >
          <Text style={{ fontSize: 9, fontWeight: "700", color: p.accentForeground, lineHeight: 11 }}>
            {badgeCount}
          </Text>
        </View>
      ) : showDot ? (
        <View
          style={{
            position: "absolute",
            top: 2.5,
            right: 2.5,
            width: 5,
            height: 5,
            borderRadius: 2.5,
            backgroundColor: p.accent,
          }}
        />
      ) : null}
    </Pressable>
  );
}

function FilterChip({
  selected,
  label,
  radius,
  leading,
  onPress,
  p,
}: {
  selected: boolean;
  label: string;
  radius: number;
  leading?: ReactNode;
  onPress(): void;
  p: Palette;
}) {
  return (
    <Pressable
      accessibilityRole="checkbox"
      accessibilityState={{ checked: selected }}
      onPress={onPress}
      style={({ pressed }) => ({
        flexDirection: "row",
        alignItems: "center",
        gap: 5,
        paddingHorizontal: 9,
        paddingVertical: 5,
        borderRadius: radius,
        borderWidth: 1,
        borderColor: selected ? p.accentBorder : p.guide,
        backgroundColor: pressed ? p.pressed : selected ? p.accentTint : p.hover,
      })}
    >
      {leading}
      <Text numberOfLines={1} style={{ fontSize: 12, fontWeight: selected ? "600" : "400", color: p.foreground }}>
        {label}
      </Text>
    </Pressable>
  );
}

function ActiveChip({
  label,
  radius,
  glass = false,
  leading,
  onRemove,
  p,
}: {
  label: string;
  radius: number;
  glass?: boolean;
  leading?: ReactNode;
  onRemove(): void;
  p: Palette;
}) {
  const dark = isDark(p.background);
  const glassBackdrop =
    glass && Platform.OS === "web"
      ? ({
          backdropFilter: "blur(14px) saturate(155%)",
          WebkitBackdropFilter: "blur(14px) saturate(155%)",
        } as unknown as ViewStyle)
      : null;
  const glassBg = dark ? withAlpha(p.hover, 0.84) : withAlpha(p.background, 0.88);
  return (
    <Pressable
      accessibilityRole="button"
      onPress={onRemove}
      style={({ pressed }) => [
        {
          flexDirection: "row",
          alignItems: "center",
          gap: 4,
          height: 21,
          paddingHorizontal: 7,
          borderRadius: radius,
          borderWidth: 1,
          borderColor: p.accentBorder,
          backgroundColor: glass ? (pressed ? p.pressed : glassBg) : pressed ? p.accentTintStrong : p.accentTint,
        },
        glassBackdrop,
      ]}
    >
      {leading}
      <Text numberOfLines={1} style={{ fontSize: 11, color: p.foreground, maxWidth: 96 }}>
        {label}
      </Text>
      <Icon name="X" size={10} color={p.muted} />
    </Pressable>
  );
}

function SortOptionRow({
  label,
  selected,
  compact,
  onPress,
  p,
}: {
  label: string;
  selected: boolean;
  compact: boolean;
  onPress(): void;
  p: Palette;
}) {
  const [hovered, setHovered] = useState(false);
  return (
    <Pressable
      accessibilityRole="radio"
      accessibilityState={{ checked: selected }}
      onPress={onPress}
      onPointerEnter={!compact && Platform.OS === "web" ? () => setHovered(true) : undefined}
      onPointerLeave={!compact && Platform.OS === "web" ? () => setHovered(false) : undefined}
      style={({ pressed }) => ({
        flexDirection: "row",
        alignItems: "center",
        justifyContent: "space-between",
        gap: 8,
        paddingHorizontal: 8,
        paddingVertical: 6,
        borderRadius: 7,
        backgroundColor: pressed ? p.pressed : selected ? p.accentTint : hovered ? p.hover : "transparent",
      })}
    >
      <Text numberOfLines={1} style={{ flex: 1, fontSize: 12.5, fontWeight: selected ? "600" : "400", color: p.foreground }}>
        {label}
      </Text>
      {selected ? <Icon name="Check" size={13} color={p.accent} /> : null}
    </Pressable>
  );
}

function HeaderPopover({
  title,
  anchor,
  compact,
  shape,
  surface,
  onClose,
  p,
  children,
}: {
  title: string;
  anchor: { right: number; bottom: number };
  compact: boolean;
  shape: SearchBarShape;
  surface: SearchBarSurface;
  onClose(): void;
  p: Palette;
  children: ReactNode;
}) {
  if (compact || Platform.OS !== "web") {
    return (
      <Modal title={title} open onOpenChange={(open) => { if (!open) onClose(); }}>
        <Modal.Content>{children}</Modal.Content>
      </Modal>
    );
  }

  const pos = clampPopoverPosition(anchor.right, anchor.bottom);
  const dark = isDark(p.background);
  const glass = surface === "glass";
  const popoverStyle = {
    position: "absolute",
    left: pos.left,
    top: pos.top,
    width: POPOVER_WIDTH,
    maxHeight: "75vh",
    borderRadius: shape === "pill" ? 14 : 10,
    borderWidth: 1,
    borderColor: glass
      ? withAlpha(p.foreground, dark ? 0.14 : 0.1)
      : withAlpha(p.foreground, 0.12),
    backgroundColor: glass
      ? withAlpha(p.background, dark ? 0.84 : 0.88)
      : p.background,
    padding: 10,
    ...(glass
      ? {
          backdropFilter: "blur(22px) saturate(170%)",
          WebkitBackdropFilter: "blur(22px) saturate(170%)",
          boxShadow: dark
            ? "0 14px 36px rgba(0, 0, 0, 0.36), inset 0 1px 0 rgba(255, 255, 255, 0.14)"
            : "0 12px 32px rgba(15, 23, 42, 0.11), inset 0 1px 0 rgba(255, 255, 255, 0.85)",
        }
      : {
          boxShadow: dark
            ? "0 12px 32px rgba(0, 0, 0, 0.42), 0 2px 6px rgba(0, 0, 0, 0.22)"
            : "0 10px 28px rgba(15, 23, 42, 0.11), 0 2px 6px rgba(15, 23, 42, 0.05)",
        }),
  } as unknown as ViewStyle;

  return (
    <RNModal transparent visible animationType="none" onRequestClose={onClose}>
      <View style={{ flex: 1, width: "100%", height: "100%" }}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Close"
          onPress={onClose}
          style={{ position: "absolute", top: 0, left: 0, right: 0, bottom: 0 }}
        />
        <View style={popoverStyle}>
          <ScrollView showsVerticalScrollIndicator={false}>{children}</ScrollView>
        </View>
      </View>
    </RNModal>
  );
}
