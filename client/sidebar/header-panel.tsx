import { useCallback, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { Modal, Platform, Pressable, ScrollView, Text, View, useWindowDimensions, type ViewStyle } from "react-native";
import { useQueryClient } from "@tanstack/react-query";
import { useRpc, useTranslation } from "@getpaseo/plugin/client";
import { Icon } from "@getpaseo/plugin/client/ui";
import { saveNodeOrders, setHostOrder, setProjectOrder, mergeNodeOrders } from "../../shared/project-order";
import type { SidebarSettings } from "../../shared/sidebar-settings";
import { isDark, type Palette } from "../look";
import { PROJECT_ORDER_KEY, type Saved } from "../project-order";
import { sidebarText } from "../sidebar-strings";
import { extText } from "./ext-strings";
import { OrderEditor, type OrderEditorData, type UnifiedOrderChanges } from "./order-editor";
import { orderText } from "./order-strings";
import { ViewOptions, type ViewOptionsProps } from "./view-options";
import { useEmptyProjects } from "./empty-projects";
import type { EmptyProject, EmptyProjectScope } from "../sidebar-visibility";
import { viewOptionsText } from "./view-options-strings";
import type { PatchSettingOptions } from "./use-sidebar-prefs";

export type ViewPage = ViewOptionsProps["page"] | "order";
export type PatchView = (patch: Partial<SidebarSettings>, options?: PatchSettingOptions) => Promise<boolean>;

interface Trigger { current: View | null }
type WebBox = {
  contains(node: unknown): boolean;
  querySelector(selector: string): { focus(options: { preventScroll: boolean }): void } | null;
  getBoundingClientRect(): { right: number; bottom: number; top: number; width: number };
  style: Record<string, string>;
  offsetHeight: number;
  setAttribute(name: string, value: string): void;
  showPopover(): void;
  hidePopover(): void;
};
interface SurfaceProps {
  anchor: Trigger;
  compact: boolean;
  p: Palette;
  onClose(): void;
  onBack?(): void;
  filter?: boolean;
  focus?: ViewPage | "filters";
  onEnter?(): void;
  onLeave?(): void;
  children: ReactNode;
}

/** Use the web top layer so the sidebar's scroll clip cannot cut the menu off.
 * On touch devices the menu owns the bottom sheet, including its scroll area. */
export function HeaderSurface({
  anchor, compact, p, onClose, onBack, filter, focus, onEnter, onLeave, children,
}: SurfaceProps) {
  const ref = useRef<View>(null);
  const { width, height } = useWindowDimensions();
  const sheet = compact || Platform.OS !== "web";
  const floating = !sheet && typeof (globalThis as { HTMLElement?: { prototype: { showPopover?: unknown } } })
    .HTMLElement?.prototype.showPopover === "function";
  const latest = useRef({ onClose, onBack });
  latest.current = { onClose, onBack };
  const w = Math.min(filter ? 368 : 335, width - 16);
  const space = Math.max(128, height - 24);
  const dark = isDark(p.background);
  const shadow = dark ? "0 12px 32px rgba(0,0,0,0.32)" : "0 8px 25px rgba(15,23,42,0.12), 0 1px 4px rgba(15,23,42,0.05)";
  const style: ViewStyle = {
    maxHeight: space, width: sheet ? "100%" : w,
    height: sheet && !filter ? Math.min(height <= 650 ? 464 : 522, space) : undefined,
    borderRadius: sheet ? 18 : 13, borderBottomLeftRadius: sheet ? 0 : 13, borderBottomRightRadius: sheet ? 0 : 13,
    borderWidth: sheet || filter ? 0 : 1, borderColor: p.guide, backgroundColor: p.background,
    paddingHorizontal: filter ? 0 : sheet ? 10 : 7, paddingTop: filter ? 0 : 6, paddingBottom: filter ? 0 : sheet ? 12 : 6,
    overflow: "hidden", ...(!sheet ? { boxShadow: shadow } : null),
  };
  useLayoutEffect(() => {
    if (!floating) return;
    const node = ref.current as unknown as WebBox;
    const trigger = anchor.current as unknown as WebBox;
    if (!node || !trigger) return;
    const win = globalThis as unknown as {
      addEventListener(kind: string, fn: (e: any) => void, capture?: boolean): void;
      removeEventListener(kind: string, fn: (e: any) => void, capture?: boolean): void;
      ResizeObserver?: new (fn: () => void) => { observe(n: WebBox): void; disconnect(): void };
    };
    node.setAttribute("popover", "manual");
    Object.assign(node.style, { position: "fixed", inset: "auto", margin: "0" });
    node.showPopover();
    const place = () => {
      const rect = trigger.getBoundingClientRect();
      const beside = !filter && rect.right + 22 + w <= width;
      const left = beside ? rect.right + 14 : Math.min(width - w - 8, rect.right - w + (filter ? 34 : 0));
      const top = beside ? rect.top - 7 : rect.bottom + 7;
      node.style.left = Math.max(8, left) + "px";
      node.style.top = Math.max(8, Math.min(top, height - node.offsetHeight - 12)) + "px";
    };
    place();
    const observer = win.ResizeObserver ? new win.ResizeObserver(place) : null;
    observer?.observe(node);
    const outside = (e: { target: unknown }) => {
      if (!node.contains(e.target) && !trigger.contains(e.target)) latest.current.onClose();
    };
    const key = (e: { key: string; preventDefault(): void; stopPropagation(): void }) => {
      if (e.key !== "Escape") return;
      e.preventDefault();
      e.stopPropagation();
      if (latest.current.onBack) latest.current.onBack();
      else {
        latest.current.onClose();
        trigger.querySelector("button, [role=button]")?.focus({ preventScroll: true });
      }
    };
    win.addEventListener("pointerdown", outside, true);
    win.addEventListener("keydown", key, true);
    win.addEventListener("scroll", outside, true);
    return () => {
      win.removeEventListener("pointerdown", outside, true);
      win.removeEventListener("keydown", key, true);
      win.removeEventListener("scroll", outside, true);
      observer?.disconnect();
      node.hidePopover();
    };
  }, [floating, filter, anchor, width, height, w]);
  const previous = useRef<typeof focus>(undefined);
  useLayoutEffect(() => {
    if (!floating || !focus) return; // Hover previews never take focus from the search field.
    const node = ref.current as unknown as WebBox;
    const from = previous.current;
    previous.current = focus;
    const restore = focus === "view" && from && from !== "view" && from !== "filters";
    const control = restore ? node.querySelector(`[data-testid="sidebar-${
      from === "order" ? "sort-reorder" : "view-" + from
    }"]`) : null;
    const start = focus === "filters" ? "[data-testid^=sidebar-filter-status-]" : "[aria-checked=true]";
    (control ?? node.querySelector(start) ?? node.querySelector("button, [role=button]"))?.focus({ preventScroll: true });
  }, [floating, focus]);
  if (floating) return (
    <View testID={filter ? "sidebar-filter-popup" : "sidebar-view-popup"} ref={ref} style={style}
      onPointerEnter={onEnter} onPointerLeave={onLeave}>{children}</View>
  );
  return (
    <Modal visible transparent animationType="none" onRequestClose={onBack ?? onClose}>
      <View style={{ flex: 1, justifyContent: sheet ? "flex-end" : "center", alignItems: "center",
        backgroundColor: "rgba(16,18,23,0.24)" }}>
        <Pressable accessible={false} onPress={onClose} style={{ position: "absolute", inset: 0 } as ViewStyle} />
        <View testID={filter ? "sidebar-filter-popup" : "sidebar-view-popup"} style={style}>
          {sheet && !filter && <View style={{ width: 33, height: 4, borderRadius: 3, alignSelf: "center", backgroundColor: p.guide }} />}
          {children}
        </View>
      </View>
    </Modal>
  );
}

interface ViewPanelProps extends Pick<ViewOptionsProps, "p" | "compact" | "settings" | "focusedSubtree" |
  "filtering" | "multiHost" | "hasProjects" | "allProjectsCollapsed" | "onOpenSettings" | "affected"> {
  onToggleAllProjects(): void;
  emptyProjectScope?: EmptyProjectScope;
  onReviewProjects(projects: readonly EmptyProject[]): void;
  anchor: Trigger;
  page: ViewPage;
  navigate(page: ViewPage | null): void;
  onPatch: PatchView;
  orderData?: OrderEditorData;
  savingOrder: { current: boolean };
}

/**
 * Stay in the editor until the daemon has persisted the draft. Pins apply in every sort mode, so
 * only a Normal project or row order switches its mode to Manual, last and in one patch.
 */
function CommitEditor({ data, options, back, busy }: {
  data: OrderEditorData; options: ViewPanelProps; back(): void; busy(value: boolean): void;
}) {
  const { t } = useTranslation(orderText);
  const saveHosts = useRpc(setHostOrder);
  const saveProjects = useRpc(setProjectOrder);
  const saveRows = useRpc(saveNodeOrders);
  const client = useQueryClient();
  const { settings } = options;
  const manual = { project: settings.projectSortMode === "manual", row: settings.sortMode === "manual" };
  const submit = async (changes: UnifiedOrderChanges) => {
    busy(true);
    try {
      if (changes.pinGroups) data.setPinGroups(changes.pinGroups);
      if (changes.topPins) data.setTopPinOrder(changes.topPins);
      if (changes.pinnedHosts) data.setHostPins(changes.pinnedHosts);
      if (changes.pinnedProjects) data.setProjectPins(changes.pinnedProjects);
      if (changes.levelPins) data.setLevelPins(changes.levelPins);
      if (changes.hostOrder) {
        const { hosts } = await saveHosts({ hosts: [...changes.hostOrder] });
        client.setQueryData<Saved>(PROJECT_ORDER_KEY, (current) => current ? { ...current, hosts } : undefined);
      }
      if (changes.projectOrder) {
        const { order } = await saveProjects({ order: [...changes.projectOrder] });
        client.setQueryData<Saved>(PROJECT_ORDER_KEY, (current) => current ? { ...current, order } : undefined);
      }
      const nodes = changes.nodes && Object.keys(changes.nodes).length
        ? Object.fromEntries(Object.entries(changes.nodes).map(([key, list]) => [key, [...list]])) : null;
      if (nodes) {
        await saveRows({ nodes });
        client.setQueryData<Saved>(PROJECT_ORDER_KEY, (current) =>
          current ? { ...current, nodes: mergeNodeOrders(current.nodes, nodes) } : undefined);
      }
      // The order is durable now. If switching modes fails, offer Manual in the
      // parent panel instead of offering to cancel or resubmit an already-saved draft.
      const patch: Partial<SidebarSettings> = {};
      if (changes.projectOrder && !manual.project) patch.projectSortMode = "manual";
      if (nodes && !manual.row) patch.sortMode = "manual";
      if (Object.keys(patch).length) void options.onPatch(patch, { failureMessage: t("modeFailed") });
      back();
      return true;
    } finally {
      busy(false);
    }
  };
  return <OrderEditor compact={options.compact} p={options.p} data={data}
    manual={manual} filtering={options.filtering} onCancel={back} onCommit={submit} />;
}

function ProjectViewOptions({ scope, review, ...props }: ViewOptionsProps & {
  scope: EmptyProjectScope;
  review(projects: readonly EmptyProject[]): void;
}) {
  const projects = useEmptyProjects(scope);
  return <ViewOptions {...props} emptyProjectCount={projects.length} onRemoveEmptyProjects={() => review(projects)} />;
}

export function ViewPanel(props: ViewPanelProps) {
  const { anchor, compact, p, page, navigate, orderData, onOpenSettings } = props;
  const { t } = useTranslation(viewOptionsText);
  const { t: ts } = useTranslation(sidebarText);
  const { t: te } = useTranslation(extText);
  const [busy, setBusy] = useState(false);
  const lockEditor = (value: boolean) => {
    props.savingOrder.current = value;
    setBusy(value);
  };
  const close = useCallback(() => { if (!busy) navigate(null); }, [navigate, busy]);
  const back = useCallback(() => navigate("view"), [navigate]);
  const moving = page === "order";
  const backButton = page === "view" ? undefined : () => { if (!busy) back(); };
  const title = t(moving ? "reorder" : page);
  const size = compact ? 38 : 32;
  const options: ViewOptionsProps | null = moving ? null : {
    ...props, page, onPage: navigate, onOrder: () => navigate("order"),
    onOpenSettings: page === "settings" ? onOpenSettings && (() => { close(); onOpenSettings(); }) : () => navigate("settings"),
    onToggleAllProjects: () => { props.onToggleAllProjects(); if (compact) close(); },
  };
  return (
    <HeaderSurface anchor={anchor} compact={compact} p={p} focus={page} onClose={close} onBack={backButton}>
      <View style={{ flexDirection: "row", alignItems: "center", minHeight: size + 2, paddingLeft: backButton ? 0 : 10 }}>
        {backButton ? (
          <Pressable testID="sidebar-view-back" disabled={busy} accessibilityRole="button" accessibilityLabel={te("viewBack")}
            style={{ width: size, height: size, alignItems: "center", justifyContent: "center" }} onPress={backButton}>
            <Icon name="ChevronLeft" size={18} color={p.muted} />
          </Pressable>
        ) : null}
        <Text numberOfLines={1} accessibilityRole="header" style={{ flex: 1, color: p.foreground,
          fontSize: compact ? 15 : 14, fontWeight: "600" }}>{title}</Text>
        <Pressable testID="sidebar-view-close" disabled={busy} accessibilityRole="button" accessibilityLabel={ts("close")}
          style={{ width: size, height: size, alignItems: "center", justifyContent: "center" }} onPress={close}>
          <Icon name="X" size={16} color={p.muted} />
        </Pressable>
      </View>
      {!options ? orderData && <CommitEditor data={orderData} options={props} busy={lockEditor} back={back} /> :
        <ScrollView key={page} style={{ flexShrink: 1 }} showsVerticalScrollIndicator={false} keyboardShouldPersistTaps="handled">
          {props.emptyProjectScope ? <ProjectViewOptions {...options} scope={props.emptyProjectScope}
            review={projects => { close(); props.onReviewProjects(projects); }} /> : <ViewOptions {...options} />}
        </ScrollView>}
    </HeaderSurface>
  );
}
