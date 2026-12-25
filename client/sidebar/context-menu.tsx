import { Fragment, useEffect, useRef, useState, type ReactNode, type Ref } from "react";
import { Modal as RNModal, Platform, Pressable, ScrollView, Text, View, type ViewStyle } from "react-native";
import { useAgent, useTranslation, type AgentRef, type PluginSerializableIcon } from "@getpaseo/plugin/client";
import { Icon, Modal } from "@getpaseo/plugin/client/ui";
import type { Palette } from "../look";
import { contextMenuPages } from "./context-menu-pages";
import { contextMenuText } from "./context-menu-strings";

export interface ContextMenuItem {
  readonly id: string;
  readonly label: string;
  readonly description?: string;
  /** Full action description even when the visible name is shortened. */
  readonly accessibilityHint?: string;
  readonly icon?: PluginSerializableIcon;
  readonly disabled?: boolean;
  readonly disabledReason?: string;
  /** Only the open menu subscribes to the referenced chat's title. */
  readonly agentTitle?: {
    ref: AgentRef;
    format(title: string): { label: string; accessibilityHint: string };
  };
  readonly danger?: boolean;
  readonly separatorBefore?: boolean;
  onPress(): void;
}

export interface ContextMenuState {
  readonly title: string;
  readonly x: number;
  readonly y: number;
  readonly items: readonly ContextMenuItem[];
  /** Read-only row details shown at the top of the sheet on compact / touch layouts (or on desktop when `showDetailsOnWeb` is true). */
  readonly details?: ReactNode;
  readonly showDetailsOnWeb?: boolean;
}

interface WebContextEvent {
  preventDefault(): void;
  stopPropagation(): void;
  clientX: number;
  clientY: number;
}

/**
 * Wraps a sidebar row/header so right-clicking on web opens the unified context menu
 * without interfering with native press or drag gestures.
 */
export function ContextMenuArea({
  onContextMenu,
  style,
  children,
}: {
  onContextMenu?: (x: number, y: number) => void;
  style?: ViewStyle;
  children: ReactNode;
}) {
  if (Platform.OS !== "web" || !onContextMenu) {
    return style ? <View style={style}>{children}</View> : <>{children}</>;
  }
  const webProps = {
    onContextMenu: (e: WebContextEvent) => {
      e.preventDefault();
      e.stopPropagation();
      onContextMenu(e.clientX, e.clientY);
    },
  } as Record<string, unknown>;
  return (
    <View style={style} {...webProps}>
      {children}
    </View>
  );
}

const MENU_WIDTH = 224;
const DETAIL_MENU_WIDTH = 280;
const ROW_ESTIMATE = 34;
const VIEWPORT_PAD = 8;

function clampMenuPosition(x: number, y: number, itemCount: number, preferredWidth: number, extraHeight: number) {
  const win = typeof globalThis !== "undefined" ? (globalThis as { innerWidth?: number; innerHeight?: number }) : {};
  const vw = typeof win.innerWidth === "number" ? win.innerWidth : 1200;
  const vh = typeof win.innerHeight === "number" ? win.innerHeight : 800;
  const width = Math.max(1, Math.min(preferredWidth, vw - 2 * VIEWPORT_PAD));
  const estHeight = 36 + extraHeight + itemCount * ROW_ESTIMATE + 16;
  const left = Math.max(VIEWPORT_PAD, Math.min(x, vw - width - VIEWPORT_PAD));
  const top = Math.max(VIEWPORT_PAD, Math.min(y, vh - estHeight - VIEWPORT_PAD));
  return { left, top, width, maxHeight: Math.max(1, vh - top - VIEWPORT_PAD) };
}

/**
 * Renders the active context menu:
 * - On desktop web: floating popover at the cursor position with click-away and Escape dismissal.
 * - On compact/mobile layouts: Paseo's native Modal sheet with touch-sized rows.
 */
export function ContextMenuHost({
  menu,
  compact,
  onClose,
  p,
}: {
  menu: ContextMenuState | null;
  compact: boolean;
  onClose(): void;
  p: Palette;
}) {
  const [moreFor, setMoreFor] = useState<ContextMenuState | null>(null);
  const inMore = !!menu && moreFor === menu;
  const navigation = useRef<View>(null);
  const pages = menu && contextMenuPages(menu.items);
  const paged = !!pages && pages.more.length > 1;

  useEffect(() => {
    if (moreFor && !inMore) setMoreFor(null);
  }, [moreFor, inMore]);

  useEffect(() => {
    if (!menu || Platform.OS !== "web" || (compact && !paged)) return;
    type KeyEvent = { key: string; repeat?: boolean; preventDefault(): void; stopPropagation(): void };
    const target = globalThis as unknown as {
      addEventListener?(type: string, fn: (e: KeyEvent) => void, capture?: boolean): void;
      removeEventListener?(type: string, fn: (e: KeyEvent) => void, capture?: boolean): void;
    };
    // React Native Web also dismisses modals on keyup. Consume both halves of a
    // single Escape so returning from More doesn't also dismiss the parent.
    const consumeEscape = (e: KeyEvent) => {
      if (e.key !== "Escape") return;
      e.preventDefault();
      e.stopPropagation();
    };
    const onKey = (e: KeyEvent) => {
      if (e.key !== "Escape") return;
      if (paged) consumeEscape(e);
      if (e.repeat) return;
      if (inMore) setMoreFor(null);
      else onClose();
    };
    target.addEventListener?.("keydown", onKey, paged);
    if (paged) target.addEventListener?.("keyup", consumeEscape, true);
    if (!compact) {
      target.addEventListener?.("resize", onClose);
      target.addEventListener?.("blur", onClose);
    }
    return () => {
      target.removeEventListener?.("keydown", onKey, paged);
      if (paged) target.removeEventListener?.("keyup", consumeEscape, true);
      if (!compact) {
        target.removeEventListener?.("resize", onClose);
        target.removeEventListener?.("blur", onClose);
      }
    };
  }, [menu, compact, paged, inMore, onClose]);

  const previous = useRef({ menu, inMore });
  useEffect(() => {
    if (menu && previous.current.menu === menu && previous.current.inMore !== inMore) {
      navigation.current?.focus();
    }
    previous.current = { menu, inMore };
  }, [menu, inMore]);

  if (!menu) return null;

  const sheet = compact || Platform.OS !== "web";
  const items = pages ? (inMore ? pages.more : pages.main) : menu.items;
  const divider = <View style={{ height: 1, backgroundColor: p.guide, marginVertical: 4, marginHorizontal: sheet ? 0 : 4 }} />;
  const rows = items.map((item) => typeof item === "string" ? (
    <Fragment key={item}>
      {item === "more" && items.some(entry => typeof entry !== "string" && entry.description) ? divider : null}
      <MenuNavigationRow direction={item} buttonRef={navigation} compact={sheet} p={p}
        onPress={() => setMoreFor(inMore ? null : menu)} />
    </Fragment>
  ) : (
    <Fragment key={item.id}>
      {item.separatorBefore ? (
        <View style={{ height: 1, backgroundColor: p.guide, marginVertical: 4, marginHorizontal: sheet ? 0 : 4 }} />
      ) : null}
      {item.agentTitle
        ? <AgentTitleRow item={item} title={item.agentTitle} compact={sheet} onClose={onClose} p={p} />
        : <MenuItemRow item={item} compact={sheet} onClose={onClose} p={p} />}
    </Fragment>
  ));

  if (sheet) {
    return (
      <Modal title={menu.title} open onOpenChange={(open) => { if (!open) onClose(); }}>
        <Modal.Content contentContainerStyle={paged ? { padding: 12, gap: 4 } : undefined}>
          {!paged && menu.details ? (
            <View style={{ paddingBottom: 8, marginBottom: 4, borderBottomWidth: 1, borderBottomColor: p.guide, gap: 4 }}>
              {menu.details}
            </View>
          ) : null}
          <View style={{ gap: paged ? 0 : 4 }}>{rows}</View>
          {inMore && menu.details ? (
            <View style={{ padding: 12, borderTopWidth: 1, borderTopColor: p.guide, gap: 4 }}>
              {menu.details}
            </View>
          ) : null}
        </Modal.Content>
      </Modal>
    );
  }

  const showWebDetails = Boolean(menu.details && menu.showDetailsOnWeb);
  const described = menu.items.filter(item => item.description).length;
  const width = showWebDetails || described ? DETAIL_MENU_WIDTH : MENU_WIDTH;
  // Keep the same anchor when switching pages, including near the viewport edge.
  const rowCount = pages ? Math.max(pages.main.length, pages.more.length) : items.length;
  const pos = clampMenuPosition(menu.x, menu.y, rowCount, width, (showWebDetails ? 72 : 0) + described * 60);
  const rootStyle = {
    flex: 1,
    width: "100%",
    height: "100%",
  } as ViewStyle;
  const backdropStyle = {
    position: "absolute",
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
  } as ViewStyle;
  const popoverStyle = {
    position: "absolute",
    left: pos.left,
    top: pos.top,
    width: pos.width,
    maxHeight: pos.maxHeight,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: p.guide,
    backgroundColor: p.background,
    padding: 5,
    shadowColor: "#000000",
    shadowOpacity: 0.28,
    shadowRadius: 18,
    shadowOffset: { width: 0, height: 8 },
    elevation: 16,
  } as ViewStyle;

  const stopBackdropContext = {
    onContextMenu: (e: WebContextEvent) => {
      e.preventDefault();
      onClose();
    },
  } as Record<string, unknown>;

  return (
    <RNModal transparent visible animationType="none" onRequestClose={inMore ? () => setMoreFor(null) : onClose}>
      <View style={rootStyle}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Close menu"
          focusable={!paged}
          onPress={onClose}
          style={backdropStyle}
          {...stopBackdropContext}
        />
        <View style={popoverStyle}>
          <ScrollView key={inMore ? "more" : "main"} style={{ flexGrow: 0, flexShrink: 1 }} keyboardShouldPersistTaps="handled">
            <View style={{ paddingHorizontal: 8, paddingTop: 4, paddingBottom: 6, borderBottomWidth: 1, borderBottomColor: p.guide, marginBottom: 4, gap: 4 }}>
              <Text numberOfLines={showWebDetails ? 4 : 1} style={{ color: showWebDetails ? p.foreground : p.muted, fontSize: showWebDetails ? 12.5 : 11, lineHeight: showWebDetails ? 17 : 15, fontWeight: "600" }}>
                {menu.title}
              </Text>
              {showWebDetails ? menu.details : null}
            </View>
            {rows}
          </ScrollView>
        </View>
      </View>
    </RNModal>
  );
}

function MenuNavigationRow({ direction, buttonRef, compact, p, onPress }: {
  direction: "more" | "back";
  buttonRef: Ref<View>;
  compact: boolean;
  p: Palette;
  onPress(): void;
}) {
  const { t } = useTranslation(contextMenuText);
  return (
    <MenuItemRow buttonRef={buttonRef} compact={compact} p={p} forward={direction === "more"}
      item={{ id: direction, label: t(direction), icon: direction === "more" ? "Ellipsis" : "ChevronLeft", onPress }} />
  );
}

function AgentTitleRow({ title, item, ...props }: Parameters<typeof MenuItemRow>[0] & {
  title: NonNullable<ContextMenuItem["agentTitle"]>;
}) {
  const name = useAgent(title.ref, agent => agent.title)?.trim();
  return <MenuItemRow {...props} item={name ? { ...item, ...title.format(name) } : item} />;
}

function MenuItemRow({
  item,
  buttonRef,
  forward,
  compact,
  onClose,
  p,
}: {
  item: ContextMenuItem;
  buttonRef?: Ref<View>;
  forward?: boolean;
  compact: boolean;
  onClose?(): void;
  p: Palette;
}) {
  const [hovered, setHovered] = useState(false);
  const color = item.disabled ? p.muted : item.danger ? p.danger : p.foreground;
  const reason = item.disabled ? item.disabledReason : undefined;
  const subtitle = reason || item.description;
  return (
    <Pressable
      ref={buttonRef}
      accessibilityRole="button"
      accessibilityLabel={item.label}
      accessibilityHint={reason || item.accessibilityHint || item.description}
      accessibilityState={{ disabled: !!item.disabled }}
      disabled={item.disabled}
      onPress={() => {
        if (item.disabled) return;
        onClose?.();
        item.onPress();
      }}
      onPointerEnter={compact ? undefined : () => setHovered(true)}
      onPointerLeave={compact ? undefined : () => setHovered(false)}
      style={({ pressed }) => ({
        minHeight: compact ? 44 : 30,
        paddingHorizontal: compact ? 12 : 8,
        paddingVertical: compact ? 10 : 5,
        borderRadius: 6,
        flexDirection: "row",
        alignItems: "center",
        gap: 8,
        opacity: item.disabled ? 0.5 : 1,
        backgroundColor: !item.disabled && pressed
          ? p.pressed
          : !item.disabled && hovered
            ? p.hover
            : "transparent",
      })}
    >
      {item.icon ? <Icon icon={item.icon} size={14} color={item.danger && !item.disabled ? p.danger : p.muted} /> : null}
      <View style={{ flex: 1, minWidth: 0 }}>
        <Text numberOfLines={item.description ? undefined : 1} style={{ color, fontSize: compact ? 14 : 13 }}>
          {item.label}
        </Text>
        {subtitle ? (
          <Text style={{ color: p.muted, fontSize: compact ? 12 : 11, marginTop: 1 }}>
            {subtitle}
          </Text>
        ) : null}
      </View>
      {forward ? <Icon name="ChevronRight" size={14} color={p.muted} /> : null}
    </Pressable>
  );
}
