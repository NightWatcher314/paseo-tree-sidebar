import { memo, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Platform, Pressable, ScrollView, Text, View, type TextStyle, type ViewStyle } from "react-native";
import { useTranslation } from "@getpaseo/plugin/client";
import { Icon, TextInput } from "@getpaseo/plugin/client/ui";
import {
  activeSidebarFilterCount,
  isSidebarFilterActive,
  type FilterStatusBucket,
  type SidebarFilter,
} from "../../shared/sidebar-logic";
import type {
  SearchBarShape,
  SearchBarSurface,
  SidebarGeometry,
  SidebarSettings,
} from "../../shared/sidebar-settings";
import { isDark, withAlpha, type Palette } from "../look";
import { HostMark, StatusGlyph } from "../marks";
import { extText } from "./ext-strings";
import { FilterGrid, type SidebarHostOption } from "./filter-grid";
import { HeaderSurface, ViewPanel, type ViewPage, type PatchView } from "./header-panel";
import type { EmptyProject, EmptyProjectScope } from "../sidebar-visibility";
import type { ViewOptionsProps } from "./view-options";
import type { OrderEditorData } from "./order-editor";

const ZERO_COUNTS = { running: 0, waiting: 0, needs_input: 0, failed: 0, attention: 0 };

/** Trailing idle delay so search runs after the user pauses typing instead of mid-word. */
export const SEARCH_DEBOUNCE_MS = 240;

const STATUS_LABELS = {
  running: "filterStatusRunning",
  waiting: "filterStatusWaiting",
  needs_input: "filterStatusNeedsInput",
  attention: "filterStatusUnread",
  failed: "filterStatusFailed",
} as const;

function toggle<T>(items: readonly T[], item: T): T[] {
  return items.includes(item) ? items.filter(value => value !== item) : [...items, item];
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
} {
  const pill = shape === "pill";
  const borderRadius = pill ? 999 : 8;
  const buttonRadius = pill ? 999 : 6;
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
  clearToken = 0,
  matchedWorkspaces,
  matchedChats,
  focused: focusedSubtree = false,
  settings,
  onPatch,
  viewPage,
  onViewPage,
  counts,
  filtersPinned,
  onTogglePin,
  onFilterVisible,
  orderData,
  affected,
  hasProjects = false,
  allProjectsCollapsed = false,
  onToggleAllProjects,
  emptyProjectScope,
  onReviewProjects,
  onOpenSettings,
  availableProviders,
  hosts,
  compact,
  p,
  g,
  focusRef,
  onSearchFocusChange,
}: {
  filter: SidebarFilter;
  onChangeFilter(next: SidebarFilter): void;
  onCommitQuery?: (query: string) => void;
  clearToken?: number;
  matchedWorkspaces: number;
  matchedChats: number;
  /** A focused subtree has no project sections to manage. */
  focused?: boolean;
  settings: SidebarSettings;
  onPatch: PatchView;
  viewPage: ViewPage | null;
  onViewPage(page: ViewPage | null): void;
  counts?: Readonly<Record<FilterStatusBucket, number>>;
  filtersPinned: boolean;
  onTogglePin(): void;
  onFilterVisible(visible: boolean): void;
  orderData?: OrderEditorData;
  affected?: ViewOptionsProps["affected"];
  hasProjects?: boolean;
  allProjectsCollapsed?: boolean;
  onToggleAllProjects: () => void;
  emptyProjectScope?: EmptyProjectScope;
  onReviewProjects(projects: readonly EmptyProject[]): void;
  onOpenSettings?: () => void;
  availableProviders: readonly string[];
  hosts: readonly SidebarHostOption[];
  compact: boolean;
  p: Palette;
  g: SidebarGeometry;
  focusRef?: { current: (() => void) | null };
  onSearchFocusChange?: (focused: boolean) => void;
}) {
  const { t } = useTranslation(extText);
  const { searchBarShape: shape, searchBarSurface: surface, showSearchBar } = settings;
  const [revealed, reveal] = useState(false);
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
  const [filterOpen, showFilters] = useState<"hover" | "click" | null>(null);
  const [folded, fold] = useState(false);
  const docked = filtersPinned && !folded;
  const floating = !filtersPinned && filterOpen !== null && !viewPage;
  const visible = docked || floating;
  const searchVisible = showSearchBar || revealed || !!draftQuery;
  const hoverTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const filterBtnRef = useRef<View>(null);
  const sortBtnRef = useRef<View>(null);
  const savingOrder = useRef(false);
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

  useEffect(() => cancelDebounce, [cancelDebounce]);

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
    setDraftQuery("");
    if (onCommitQueryRef.current || filterRef.current.query) commitQueryNow("");
    else cancelDebounce();
  }, [cancelDebounce, commitQueryNow, setDraftQuery]);

  const submitQueryImmediate = useCallback(() => {
    if (composingRef.current) return;
    commitQueryNow(draftQueryRef.current);
  }, [commitQueryNow]);

  const focusSearch = useCallback(() => {
    if (inputRef.current) inputRef.current.focus?.();
    else reveal(true);
  }, []);
  useEffect(() => {
    if (!focusRef) return;
    focusRef.current = focusSearch;
    return () => { focusRef.current = null; };
  }, [focusRef, focusSearch]);
  useEffect(() => {
    if (revealed) inputRef.current?.focus?.();
  }, [revealed]);
  useEffect(() => { onFilterVisible(visible); }, [visible, onFilterVisible]);

  const stopHover = useCallback(() => {
    if (hoverTimer.current !== null) clearTimeout(hoverTimer.current);
    hoverTimer.current = null;
  }, []);
  useEffect(() => stopHover, [stopHover]);
  const dismissFilter = useCallback(() => {
    stopHover();
    showFilters(null);
  }, [stopHover]);
  useEffect(() => { if (filtersPinned || viewPage) dismissFilter(); }, [filtersPinned, viewPage, dismissFilter]);
  const canHover = !compact && Platform.OS === "web" && !filtersPinned;
  const previewFilter = () => {
    stopHover();
    if (!filterOpen && !viewPage) hoverTimer.current = setTimeout(() => showFilters("hover"), 160);
  };
  const leaveFilter = () => {
    stopHover();
    if (filterOpen === "hover") hoverTimer.current = setTimeout(dismissFilter, 200);
  };
  const toggleFilter = () => {
    if (savingOrder.current) return;
    stopHover();
    if (viewPage) onViewPage(null);
    if (filtersPinned) fold(!folded);
    else showFilters(filterOpen === "click" ? null : "click");
  };
  const toggleView = () => {
    if (savingOrder.current) return;
    dismissFilter();
    onViewPage(viewPage ? null : "view");
  };
  const filtering = isSidebarFilterActive(filter);
  const fCount = activeSidebarFilterCount(filter);
  const capsuleHeight = compact ? 42 : Math.max(36, Math.min(40, g.rowMinHeight + 3));
  const visual = searchBarVisualStyle({
    shape,
    surface,
    p,
    hovered: capsuleHovered,
    focused,
  });

  const applyFilter = useCallback((changes: Partial<SidebarFilter>) => {
    cancelDebounce();
    const next = { ...filterRef.current, query: draftQueryRef.current, ...changes };
    filterRef.current = next;
    onChangeFilter(next);
    if (compact || filterOpen === "hover") dismissFilter();
  }, [cancelDebounce, onChangeFilter, compact, filterOpen, dismissFilter]);
  const toggleStatus = useCallback((bucket: FilterStatusBucket) => {
    applyFilter({ statuses: toggle(filterRef.current.statuses, bucket) });
  }, [applyFilter]);
  const toggleProvider = useCallback((provider: string) => {
    applyFilter({ providers: toggle(filterRef.current.providers, provider) });
  }, [applyFilter]);
  const resetStructuredFilters = () => applyFilter({ statuses: [], providers: [], hostId: null });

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
            if (latest !== draftQueryRef.current) setDraftQuery(latest);
            scheduleQueryCommit(latest);
          },
          // React Native Web's TextInput routes keydown events to onKeyPress.
          onKeyPress: (e: { key?: string; isComposing?: boolean; nativeEvent?: { isComposing?: boolean } }) => {
            if (composingRef.current || e.isComposing || e.nativeEvent?.isComposing) return;
            if (e.key === "Escape") {
              if (draftQueryRef.current.length > 0 || filterRef.current.query.length > 0) clearQueryImmediate();
              inputRef.current?.blur?.();
              return;
            }
            if (e.key === "Enter") submitQueryImmediate();
          },
        } as Record<string, unknown>)
      : undefined;

  const selectedHost = filter.hostId ? hosts.find((h) => h.id === filter.hostId) : undefined;
  const glass = surface === "glass";
  const sticky = !docked && (filtering || glass);
  const webStickyNormal = Platform.OS === "web" && sticky && !glass;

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

  // Typing changes only the local draft. Keep the docked choices and their web refs mounted as-is.
  const grid = useMemo(() => visible ? (
    <FilterGrid p={p} filter={filter} counts={counts ?? ZERO_COUNTS} compact={compact}
      hosts={selectedHost || !filter.hostId ? hosts : [...hosts, { id: filter.hostId, label: filter.hostId }]}
      availableProviders={filter.providers.length
        ? [...new Set([...availableProviders, ...filter.providers])] : availableProviders}
      pinned={filtersPinned} onTogglePin={() => { stopHover(); fold(false); onTogglePin(); }}
      onToggleStatus={toggleStatus} onToggleProvider={toggleProvider}
      onToggleHost={(id) => applyFilter({ hostId: id === filterRef.current.hostId ? null : id })} />
  ) : null, [visible, p, filter, counts, compact, selectedHost, hosts, availableProviders, filtersPinned,
    stopHover, onTogglePin, toggleStatus, toggleProvider, applyFilter]);

  function activeChips() {
    const chips: ReactNode[] = [];
    const style = { radius: visual.buttonRadius, glass, p };
    for (const bucket of filter.statuses) {
      if (chips.length === 2) return chips;
      chips.push(<ActiveChip key={"status-" + bucket} label={t(STATUS_LABELS[bucket])}
        leading={<StatusGlyph bucket={bucket} p={p} compact />} onRemove={() => toggleStatus(bucket)} {...style} />);
    }
    if (filter.hostId && chips.length < 2) {
      chips.push(<ActiveChip key="host" label={selectedHost?.label ?? filter.hostId}
        leading={<HostMark name={selectedHost?.icon} size={12} p={p} />} onRemove={() => applyFilter({ hostId: null })} {...style} />);
    }
    for (const provider of filter.providers) {
      if (chips.length === 2) break;
      chips.push(<ActiveChip key={"provider-" + provider} label={formatProviderLabel(provider)}
        onRemove={() => toggleProvider(provider)} {...style} />);
    }
    return chips;
  }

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
        {searchVisible ? <>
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
            reveal(false);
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

        <View style={{ width: 1, height: 15, backgroundColor: p.guide, marginHorizontal: 1 }} />
        </> : <>
          <Text numberOfLines={1} style={{ flex: 1, color: p.foreground, fontSize: g.titleFontSize, fontWeight: "600" }}>
            {t("toolbarTitle")}
          </Text>
          <HeaderIconButton testID="sidebar-search-reveal" icon="Search" label={t("searchButton")}
            active={false} radius={visual.buttonRadius} compact={compact} onPress={focusSearch} p={p} />
        </>}

        <View style={{ flexDirection: "row", alignItems: "center", gap: 2 }}>
          <View ref={filterBtnRef} collapsable={false}
            onPointerEnter={canHover ? previewFilter : undefined}
            onPointerLeave={canHover ? leaveFilter : undefined}>
            <HeaderIconButton
              testID="sidebar-filter-button"
              icon="ListFilter"
              label={t("filterButton")}
              active={fCount > 0 || visible}
              badgeCount={docked ? 0 : fCount}
              radius={visual.buttonRadius}
              compact={compact}
              onPress={toggleFilter}
              p={p}
            />
          </View>
          <View ref={sortBtnRef} collapsable={false}>
            <HeaderIconButton
              testID="sidebar-sort-button"
              icon="SlidersHorizontal"
              label={t("sortTitle")}
              active={!!viewPage}
              radius={visual.buttonRadius}
              compact={compact}
              onPress={toggleView}
              p={p}
            />
          </View>
        </View>
      </View>

      {docked ? grid : null}
      {!docked && fCount > 0 ? (
        <View style={{ flexDirection: "row", alignItems: "center", gap: 5, paddingHorizontal: 2 }}>
          {activeChips()}
          {fCount > 2 ? (
            <Pressable testID="sidebar-filter-more" accessibilityRole="button" accessibilityLabel={t("filterMore")}
              hitSlop={5} onPress={toggleFilter} style={{ paddingHorizontal: 5 }}>
              <Text style={{ color: p.accentText, fontSize: 11 }}>+{fCount - 2}</Text>
            </Pressable>
          ) : null}
        </View>
      ) : null}
      {filtering || docked ? (
        <View testID="sidebar-active-filter-strip" style={{
          flexDirection: "row", alignItems: "center", gap: 4, paddingHorizontal: 4, minHeight: compact ? 27 : 22,
        }}>
          <Text accessibilityLiveRegion="polite" numberOfLines={1} style={{ flex: 1, fontSize: 12, color: p.muted }}>
            {matchedChats ? t("filterMatchesWithChats", { n: matchedWorkspaces, chats: matchedChats })
              : t("filterMatches", { n: matchedWorkspaces })}
          </Text>
          {filtering ? (
            <Pressable testID="sidebar-filter-clear-all" accessibilityRole="button" hitSlop={6}
              onPress={fCount ? resetStructuredFilters : clearQueryImmediate}>
              <Text style={{ fontSize: 12, fontWeight: "500", color: p.accentText }}>{t(fCount ? "filterClear" : "searchClear")}</Text>
            </Pressable>
          ) : null}
        </View>
      ) : null}
      {floating ? (
        <HeaderSurface anchor={filterBtnRef} filter compact={compact} p={p} onClose={dismissFilter}
          focus={filterOpen === "click" ? "filters" : undefined}
          onEnter={canHover ? stopHover : undefined} onLeave={canHover ? leaveFilter : undefined}>
          <ScrollView keyboardShouldPersistTaps="handled" style={{ flexShrink: 1 }}>{grid}</ScrollView>
        </HeaderSurface>
      ) : null}
      {viewPage ? (
        <ViewPanel anchor={sortBtnRef} p={p} compact={compact} settings={settings} onPatch={onPatch}
          page={viewPage} navigate={onViewPage} savingOrder={savingOrder} orderData={orderData} affected={affected}
          focusedSubtree={focusedSubtree} filtering={filtering} multiHost={hosts.length > 1}
          hasProjects={hasProjects} allProjectsCollapsed={allProjectsCollapsed}
          emptyProjectScope={emptyProjectScope} onReviewProjects={onReviewProjects}
          onToggleAllProjects={onToggleAllProjects} onOpenSettings={onOpenSettings} />
      ) : null}
    </View>
  );
});

export function SidebarFilterEmptyState({ p }: { p: Palette }) {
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
    </View>
  );
}

function HeaderIconButton({
  testID,
  icon,
  label,
  active,
  badgeCount = 0,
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
      hitSlop={compact ? 2 : 3}
      onPress={onPress}
      onPointerEnter={!compact && Platform.OS === "web" ? () => setHovered(true) : undefined}
      onPointerLeave={!compact && Platform.OS === "web" ? () => setHovered(false) : undefined}
      style={({ pressed }) => ({
        width: compact ? 36 : 28,
        height: compact ? 36 : 28,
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
        size={compact ? 17 : 16}
        color={active ? p.accentText : hovered ? p.foreground : withAlpha(p.muted, 0.82)}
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
      ) : null}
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
          flexDirection: "row", flexShrink: 1, minWidth: 0,
          alignItems: "center",
          gap: 4,
          minHeight: 22,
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
      <Text numberOfLines={1} style={{ fontSize: 11, color: p.foreground, flexShrink: 1, maxWidth: 96 }}>
        {label}
      </Text>
      <Icon name="X" size={10} color={p.muted} />
    </Pressable>
  );
}
