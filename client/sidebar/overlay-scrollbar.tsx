import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";
import { View, type ScrollView, type ViewStyle } from "react-native";
import type { Palette } from "../look";
import { offsetForDrag, thumbGeometry, type ScrollMetrics } from "./overlay-scrollbar-geometry";

const WIDTH = 8;
const THUMB = 4;

// The repository builds without the DOM lib; these are the parts of the web objects used here.
type Listen = (kind: string, fn: (e: any) => void, options?: object) => void;
type ScrollNode = {
  scrollTop: number; clientHeight: number; scrollHeight: number; firstElementChild: object | null;
  style: { scrollbarWidth: string }; dataset: Record<string, string>;
  addEventListener: Listen; removeEventListener: Listen;
};
type PointerLike = { clientY: number; preventDefault(): void; stopPropagation(): void };
const web = globalThis as unknown as {
  addEventListener: Listen; removeEventListener: Listen;
  ResizeObserver: new (fn: () => void) => { observe(node: object): void; disconnect(): void };
};

/**
 * Web only. Hides the list's own scrollbar, which takes width from the rows when it appears,
 * and draws a thumb over the list's right padding instead, so rows never shift.
 */
export function OverlayScrollbar({ scrollRef, p }: { scrollRef: RefObject<ScrollView | null>; p: Palette }) {
  const nodeRef = useRef<ScrollNode | null>(null);
  const [m, setM] = useState<ScrollMetrics>({ offset: 0, viewport: 0, content: 0 });
  const [hovered, setHovered] = useState(false);
  const [drag, setDrag] = useState<{ y: number; offset: number } | null>(null);
  const g = thumbGeometry(m);
  const geometry = useRef(g);
  geometry.current = g;

  useLayoutEffect(() => {
    const node = (scrollRef.current as unknown as { getScrollableNode?(): ScrollNode } | null)?.getScrollableNode?.();
    if (!node) return;
    nodeRef.current = node;
    // Chromium ignores ::-webkit-scrollbar once scrollbar-width is set, which the host sets on `*`.
    node.style.scrollbarWidth = "none";
    node.dataset.overlayScrollbar = "true";
    const sync = () => setM({ offset: node.scrollTop, viewport: node.clientHeight, content: node.scrollHeight });
    sync();
    node.addEventListener("scroll", sync, { passive: true });
    const observer = new web.ResizeObserver(sync);
    observer.observe(node);
    if (node.firstElementChild) observer.observe(node.firstElementChild);
    return () => {
      node.removeEventListener("scroll", sync);
      observer.disconnect();
    };
  }, [scrollRef]);

  useEffect(() => {
    if (!drag) return;
    const move = (e: PointerLike) => {
      const node = nodeRef.current;
      if (node) node.scrollTop = offsetForDrag(drag.offset, e.clientY - drag.y, geometry.current);
    };
    const stop = () => setDrag(null);
    web.addEventListener("pointermove", move);
    web.addEventListener("pointerup", stop);
    web.addEventListener("pointercancel", stop);
    return () => {
      web.removeEventListener("pointermove", move);
      web.removeEventListener("pointerup", stop);
      web.removeEventListener("pointercancel", stop);
    };
  }, [drag]);

  if (g.maxScroll <= 0) return null;
  const active = hovered || drag !== null;
  const handlers = {
    onPointerDown: (e: PointerLike) => {
      e.preventDefault();
      e.stopPropagation();
      setDrag({ y: e.clientY, offset: m.offset });
    },
    onPointerEnter: () => setHovered(true),
    onPointerLeave: () => setHovered(false),
  };
  return (
    <View pointerEvents="box-none" style={{ position: "absolute", top: 0, right: 0, bottom: 0, width: WIDTH, zIndex: 10 }}>
      <View
        {...(handlers as object)}
        style={{
          position: "absolute", top: g.top, right: 0, width: WIDTH, height: g.size,
          alignItems: "center", cursor: drag ? "grabbing" : "grab", touchAction: "none", userSelect: "none",
        } as unknown as ViewStyle}
      >
        <View
          pointerEvents="none"
          style={{ width: THUMB, height: "100%", borderRadius: THUMB / 2, backgroundColor: p.muted, opacity: active ? 0.8 : 0.35 }}
        />
      </View>
    </View>
  );
}
