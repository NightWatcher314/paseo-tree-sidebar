import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useRef, useState } from "react";
import { Platform, ScrollView, Text, View, type GestureResponderEvent, type ViewStyle } from "react-native";
import { Modal } from "@getpaseo/plugin/client/ui";
import type { TreeNode } from "../../shared/tree";
import type { Ctx, RunningBadge } from "./context";
import { CapsuleDetails } from "./capsule-details";
import type { CardAnchor } from "./hover-card";

const OPEN_MS = 350;
const LEAVE_MS = 200;
const GAP = 8;
const WIDTH = 304;

export const DismissRowCard = createContext<(() => void) | null>(null);

export interface CapsuleSource {
  node: TreeNode;
  ctx: Ctx;
  running: RunningBadge | null;
}

type CardElement = {
  setAttribute(name: string, value: string): void;
  showPopover(): void;
  hidePopover(): void;
  contains(target: unknown): boolean;
  style: Record<string, string>;
  offsetHeight: number;
};

type WebEvent = { target?: unknown; key?: string };
type WebWindow = {
  innerWidth: number;
  innerHeight: number;
  addEventListener(type: string, handler: (event: WebEvent) => void, capture?: boolean): void;
  removeEventListener(type: string, handler: (event: WebEvent) => void, capture?: boolean): void;
  ResizeObserver?: new (callback: () => void) => { observe(node: CardElement): void; disconnect(): void };
};

function cardPosition(anchor: CardAnchor, height: number, viewport: WebWindow) {
  const width = Math.min(WIDTH, viewport.innerWidth - 2 * GAP);
  const right = anchor.x + anchor.width + GAP;
  const left = right + width <= viewport.innerWidth - GAP ? right : Math.max(GAP, anchor.x - GAP - width);
  const top = Math.max(GAP, Math.min(anchor.y - GAP, viewport.innerHeight - height - GAP));
  return { left: `${left}px`, top: `${top}px`, width: `${width}px` };
}

/** The native browser top layer keeps React's event handlers and escapes clipped sidebar ancestors. */
function FloatingDetails({
  anchor, title, source, close, enter, leave,
}: {
  anchor: CardAnchor;
  title: string;
  source: CapsuleSource;
  close(): void;
  enter(): void;
  leave(): void;
}) {
  const ref = useRef<View>(null);
  const { p } = source.ctx;
  const viewport = globalThis as unknown as WebWindow;
  useLayoutEffect(() => {
    const node = ref.current as unknown as CardElement | null;
    if (!node) return;
    node.setAttribute("popover", "manual");
    Object.assign(node.style, { position: "fixed", inset: "auto", margin: "0" });
    node.showPopover();
    const position = () => Object.assign(node.style, cardPosition(anchor, node.offsetHeight, viewport));
    position();
    const observer = viewport.ResizeObserver ? new viewport.ResizeObserver(position) : null;
    observer?.observe(node);
    const scroll = (event: WebEvent) => {
      if (event.target === viewport || !node.contains(event.target)) close();
    };
    const key = (event: WebEvent) => {
      if (event.key === "Escape") close();
    };
    viewport.addEventListener("scroll", scroll, true);
    viewport.addEventListener("keydown", key, true);
    viewport.addEventListener("blur", close);
    viewport.addEventListener("resize", close);
    return () => {
      viewport.removeEventListener("scroll", scroll, true);
      viewport.removeEventListener("keydown", key, true);
      viewport.removeEventListener("blur", close);
      viewport.removeEventListener("resize", close);
      observer?.disconnect();
      node.hidePopover();
    };
  }, [anchor, close, viewport]);
  const stop = (event: { stopPropagation(): void }) => event.stopPropagation();
  return (
    <View
      ref={ref}
      onPointerEnter={enter}
      onPointerLeave={leave}
      {...{ onClick: stop, onContextMenu: stop }}
      style={{
        position: "absolute", width: WIDTH, padding: 10, gap: 6, borderRadius: 12, borderWidth: 1,
        borderColor: p.guide, backgroundColor: p.background, boxShadow: "0 5px 20px rgba(0,0,0,0.15)",
      }}
    >
      <Text style={{ color: p.foreground, fontSize: 13, fontWeight: "600", paddingHorizontal: 4 }}>{title}</Text>
      <ScrollView style={{ maxHeight: Math.min(380, viewport.innerHeight - 70), overscrollBehavior: "contain" } as ViewStyle}>
        <CapsuleDetails {...source} onClose={close} />
      </ScrollView>
    </View>
  );
}

export function useCapsulePopover(source: CapsuleSource | undefined, getTitle: () => string) {
  const dismissRow = useContext(DismissRowCard);
  const ref = useRef<View>(null);
  const [open, setOpen] = useState<CardAnchor | "sheet" | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const clear = useCallback(() => {
    if (timer.current !== null) clearTimeout(timer.current);
    timer.current = null;
  }, []);
  const close = useCallback(() => {
    clear();
    setOpen(null);
  }, [clear]);
  // Older browser shells can still use the same long-press sheet as a tablet.
  const web = globalThis as { HTMLElement?: { prototype: { showPopover?: unknown } } };
  const desktop = Platform.OS === "web" && !source?.ctx.compact && typeof web.HTMLElement?.prototype.showPopover === "function";
  useEffect(() => clear, [clear, desktop]);
  useEffect(() => {
    if (open && (desktop ? open === "sheet" : open !== "sheet")) close();
  }, [desktop, open, close]);
  if (!source) return null;

  const enter = () => {
    dismissRow?.();
    clear();
  };
  const leave = () => {
    clear();
    if (open) timer.current = setTimeout(close, LEAVE_MS);
  };
  const show = () => {
    enter();
    const trigger = ref.current as unknown as { getBoundingClientRect(): CardAnchor } | null;
    setOpen(desktop && trigger ? trigger.getBoundingClientRect() : "sheet");
  };
  const hover = () => {
    enter();
    if (!open) timer.current = setTimeout(show, OPEN_MS);
  };
  const longPress = (event: GestureResponderEvent) => {
    event.stopPropagation();
    clear();
    setOpen("sheet");
  };
  const title = open ? getTitle() : "";
  return {
    trigger: desktop ? { ref, onPointerEnter: hover, onPointerLeave: leave } : { onLongPress: longPress },
    close,
    popover: open === "sheet" ? (
      <Modal open title={title} onOpenChange={(value) => { if (!value) close(); }}>
        <Modal.Content contentContainerStyle={{ padding: 12, gap: 4 }}>
          <CapsuleDetails {...source} onClose={close} />
        </Modal.Content>
      </Modal>
    ) : open ? (
      <FloatingDetails anchor={open} source={source} title={title} close={close} enter={enter} leave={leave} />
    ) : null,
  };
}
