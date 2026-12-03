import { Fragment, useEffect, useState, type ReactNode } from "react";
import { Modal as RNModal, Platform, Pressable, Text, View, type ViewStyle } from "react-native";
import { Icon, Modal } from "@getpaseo/plugin/client/ui";
import type { Palette } from "../look";

export interface ContextMenuItem {
  readonly id: string;
  readonly label: string;
  readonly icon?: string;
  readonly checked?: boolean;
  readonly disabled?: boolean;
  readonly disabledReason?: string;
  readonly danger?: boolean;
  readonly separatorBefore?: boolean;
  onPress(): void;
}

export interface ContextMenuState {
  readonly title: string;
  readonly x: number;
  readonly y: number;
  readonly items: readonly ContextMenuItem[];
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
const ROW_ESTIMATE = 34;
const VIEWPORT_PAD = 8;

function clampMenuPosition(x: number, y: number, itemCount: number): { left: number; top: number } {
  const win = typeof globalThis !== "undefined" ? (globalThis as { innerWidth?: number; innerHeight?: number }) : {};
  const vw = typeof win.innerWidth === "number" ? win.innerWidth : 1200;
  const vh = typeof win.innerHeight === "number" ? win.innerHeight : 800;
  const estHeight = 36 + itemCount * ROW_ESTIMATE + 16;
  const left = Math.max(VIEWPORT_PAD, Math.min(x, vw - MENU_WIDTH - VIEWPORT_PAD));
  const top = Math.max(VIEWPORT_PAD, Math.min(y, vh - estHeight - VIEWPORT_PAD));
  return { left, top };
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
  useEffect(() => {
    if (!menu || Platform.OS !== "web" || compact) return;
    const target = globalThis as unknown as {
      addEventListener?: (type: string, fn: (e: { key?: string }) => void) => void;
      removeEventListener?: (type: string, fn: (e: { key?: string }) => void) => void;
    };
    const onKey = (e: { key?: string }) => {
      if (e.key === "Escape") onClose();
    };
    const onDismiss = () => onClose();
    target.addEventListener?.("keydown", onKey);
    target.addEventListener?.("resize", onDismiss);
    target.addEventListener?.("blur", onDismiss);
    return () => {
      target.removeEventListener?.("keydown", onKey);
      target.removeEventListener?.("resize", onDismiss);
      target.removeEventListener?.("blur", onDismiss);
    };
  }, [menu, compact, onClose]);

  if (!menu) return null;

  if (compact || Platform.OS !== "web") {
    return (
      <Modal title={menu.title} open onOpenChange={(open) => { if (!open) onClose(); }}>
        <Modal.Content>
          <View style={{ gap: 4 }}>
            {menu.items.map((item) => (
              <Fragment key={item.id}>
                {item.separatorBefore ? (
                  <View style={{ height: 1, backgroundColor: p.guide, marginVertical: 4 }} />
                ) : null}
                <MenuItemRow item={item} compact onClose={onClose} p={p} />
              </Fragment>
            ))}
          </View>
        </Modal.Content>
      </Modal>
    );
  }

  const pos = clampMenuPosition(menu.x, menu.y, menu.items.length);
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
    width: MENU_WIDTH,
    maxHeight: "75vh",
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
  } as unknown as ViewStyle;

  const stopBackdropContext = {
    onContextMenu: (e: WebContextEvent) => {
      e.preventDefault();
      onClose();
    },
  } as Record<string, unknown>;

  return (
    <RNModal transparent visible animationType="none" onRequestClose={onClose}>
      <View style={rootStyle}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Close menu"
          onPress={onClose}
          style={backdropStyle}
          {...stopBackdropContext}
        />
        <View style={popoverStyle}>
          <View style={{ paddingHorizontal: 8, paddingTop: 4, paddingBottom: 6, borderBottomWidth: 1, borderBottomColor: p.guide, marginBottom: 4 }}>
            <Text numberOfLines={1} style={{ color: p.muted, fontSize: 11, fontWeight: "600" }}>
              {menu.title}
            </Text>
          </View>
          {menu.items.map((item) => (
            <Fragment key={item.id}>
              {item.separatorBefore ? (
                <View style={{ height: 1, backgroundColor: p.guide, marginVertical: 4, marginHorizontal: 4 }} />
              ) : null}
              <MenuItemRow item={item} compact={false} onClose={onClose} p={p} />
            </Fragment>
          ))}
        </View>
      </View>
    </RNModal>
  );
}

function MenuItemRow({
  item,
  compact,
  onClose,
  p,
}: {
  item: ContextMenuItem;
  compact: boolean;
  onClose(): void;
  p: Palette;
}) {
  const [hovered, setHovered] = useState(false);
  const color = item.disabled ? p.muted : item.danger ? p.danger : p.foreground;
  const icon = item.checked === undefined ? item.icon : item.checked ? "SquareCheck" : "Square";
  return (
    <Pressable
      accessibilityRole={item.checked === undefined ? "button" : "checkbox"}
      accessibilityLabel={item.label}
      accessibilityState={{ disabled: !!item.disabled, checked: item.checked }}
      disabled={item.disabled}
      onPress={() => {
        if (item.disabled) return;
        onClose();
        item.onPress();
      }}
      onPointerEnter={() => setHovered(true)}
      onPointerLeave={() => setHovered(false)}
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
      {icon ? <Icon name={icon} size={14} color={item.danger && !item.disabled ? p.danger : p.muted} /> : null}
      <View style={{ flex: 1, minWidth: 0 }}>
        <Text numberOfLines={1} style={{ color, fontSize: compact ? 14 : 13 }}>
          {item.label}
        </Text>
        {item.disabled && item.disabledReason ? (
          <Text numberOfLines={1} style={{ color: p.muted, fontSize: 11, marginTop: 1 }}>
            {item.disabledReason}
          </Text>
        ) : null}
      </View>
    </Pressable>
  );
}
