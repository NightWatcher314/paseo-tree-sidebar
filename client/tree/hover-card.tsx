// A row's details card. On web, resting the pointer on a row for a moment opens a card beside the
// sidebar with the row's full title and what the row itself leaves out: branch, folder, diff and
// terminals. It floats outside the sidebar, so it never covers the row's title or the rows around it.
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { Platform, Text, View, type ViewStyle } from "react-native";
import { Icon } from "@getpaseo/plugin/client/ui";
import type { Palette } from "../look";

const OPEN_DELAY_MS = 450;
/** Once a card was open this recently, the next row's card opens at once, as tooltips do. */
const WARM_MS = 400;
const CARD_WIDTH = 280;
const GAP = 8;
let lastClosedAt = 0;

export interface CardAnchor {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

type WindowEvents = {
  addEventListener?: (type: string, fn: () => void, capture?: boolean) => void;
  removeEventListener?: (type: string, fn: () => void, capture?: boolean) => void;
};

/**
 * The card's open state for one row: call `open` when the pointer enters the row and `close` when
 * it leaves or presses. Off on native and touch layouts, which have no hover.
 */
export function useRowCard(enabled: boolean) {
  const ref = useRef<View>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [anchor, setAnchor] = useState<CardAnchor | null>(null);
  const shown = useRef(false);
  const measureGeneration = useRef(0);
  const on = enabled && Platform.OS === "web";

  const close = useCallback(() => {
    // A capsule can take over while measureInWindow is still resolving.
    measureGeneration.current++;
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
    if (shown.current) lastClosedAt = Date.now();
    shown.current = false;
    setAnchor(null);
  }, []);

  const open = useCallback(() => {
    if (!on) return;
    if (timer.current) clearTimeout(timer.current);
    const generation = ++measureGeneration.current;
    const delay = Date.now() - lastClosedAt < WARM_MS ? 0 : OPEN_DELAY_MS;
    timer.current = setTimeout(() => {
      timer.current = null;
      ref.current?.measureInWindow((x, y, width, height) => {
        if (generation !== measureGeneration.current) return;
        shown.current = true;
        setAnchor({ x, y, width, height });
      });
    }, delay);
  }, [on]);

  // A scroll moves the row out from under the card, so any scroll, key or leaving the window closes it.
  useEffect(() => {
    if (!anchor) return;
    const target = globalThis as unknown as WindowEvents;
    target.addEventListener?.("scroll", close, true);
    target.addEventListener?.("keydown", close);
    target.addEventListener?.("blur", close);
    return () => {
      target.removeEventListener?.("scroll", close, true);
      target.removeEventListener?.("keydown", close);
      target.removeEventListener?.("blur", close);
    };
  }, [anchor, close]);

  useEffect(() => {
    if (!on) close();
  }, [on, close]);
  useEffect(() => () => {
    measureGeneration.current++;
    if (timer.current) clearTimeout(timer.current);
  }, []);

  return { ref, open, close, anchor: on ? anchor : null };
}

type CardNode = {
  cloneNode(deep: boolean): CardNode;
  replaceWith?(next: CardNode): void;
  remove(): void;
  setAttribute(name: string, value: string): void;
  readonly offsetHeight: number;
  readonly style: Record<string, string>;
};
type CardDocument = { body?: { appendChild(node: CardNode): void } };
type CardMutationObserver = {
  observe(target: CardNode, options: Record<string, boolean>): void;
  disconnect(): void;
};
type CardMutationObserverCtor = new (callback: () => void) => CardMutationObserver;

/**
 * The floating card, beside the row it belongs to: right of the sidebar, or left when there is no
 * room. The sidebar sits in transformed, clipped containers, so neither "fixed" nor a z-index gets
 * a card out of it, and plugins have no portal. The card is drawn hidden inside the row, and a copy
 * of its page element is shown on the page's body, outside React's tree, while the card is open.
 */
export function RowCard({ anchor, p, children }: { anchor: CardAnchor; p: Palette; children: ReactNode }) {
  const ref = useRef<View>(null);
  useLayoutEffect(() => {
    const globals = globalThis as {
      document?: CardDocument;
      innerWidth?: number;
      innerHeight?: number;
      MutationObserver?: CardMutationObserverCtor;
    };
    const doc = globals.document;
    const node = ref.current as unknown as CardNode | null;
    if (!doc?.body || !node || typeof node.cloneNode !== "function") return;

    const buildCopy = (): CardNode => {
      const vw = typeof globals.innerWidth === "number" ? globals.innerWidth : 1200;
      const vh = typeof globals.innerHeight === "number" ? globals.innerHeight : 800;
      // Rows end a few pixels inside the sidebar; the card clears its edge.
      const beside = anchor.x + anchor.width + GAP + 6;
      const left = beside + CARD_WIDTH <= vw - GAP ? beside : Math.max(GAP, anchor.x - GAP - CARD_WIDTH);
      // Level with the row, moved up as far as it takes to stay in view.
      const top = Math.max(GAP, Math.min(anchor.y, vh - node.offsetHeight - GAP));
      const next = node.cloneNode(true);
      Object.assign(next.style, {
        position: "fixed",
        left: `${left}px`,
        top: `${top}px`,
        zIndex: "2147483000",
        pointerEvents: "none",
      });
      // Pointer-only, like the hidden original: screen readers skip both.
      next.setAttribute("aria-hidden", "true");
      return next;
    };

    let current = buildCopy();
    doc.body.appendChild(current);

    // Child components inside `children` (such as live elapsed timers or branch/diff badges) can
    // re-render without re-rendering `RowCard` itself; keep the body clone in sync with mutations.
    const Observer = globals.MutationObserver;
    const observer = Observer
      ? new Observer(() => {
          const next = buildCopy();
          if (typeof current.replaceWith === "function") {
            current.replaceWith(next);
          } else {
            current.remove();
            doc.body?.appendChild(next);
          }
          current = next;
        })
      : null;
    observer?.observe(node, { subtree: true, childList: true, characterData: true, attributes: true });

    return () => {
      observer?.disconnect();
      current.remove();
    };
  });
  const frame = {
    width: CARD_WIDTH,
    borderRadius: 9,
    borderWidth: 1,
    borderColor: p.guide,
    backgroundColor: p.background,
    paddingVertical: 9,
    paddingHorizontal: 11,
    gap: 5,
    shadowColor: "#000000",
    shadowOpacity: 0.28,
    shadowRadius: 18,
    shadowOffset: { width: 0, height: 8 },
  } as ViewStyle;
  return (
    // Lays the card out without showing it or taking room in the row.
    <View
      aria-hidden
      pointerEvents="none"
      style={{ position: "absolute", left: 0, top: 0, width: CARD_WIDTH, height: 0, overflow: "hidden", opacity: 0 }}
    >
      <View ref={ref} style={frame}>
        {children}
      </View>
    </View>
  );
}

/** The card's first line: the row's mark and its whole title. */
export function CardTitle({ mark, title, p }: { mark: ReactNode; title: string; p: Palette }) {
  return (
    <View style={{ flexDirection: "row", alignItems: "flex-start", gap: 7, marginBottom: 2 }}>
      {mark}
      <Text numberOfLines={4} style={{ flex: 1, minWidth: 0, color: p.foreground, fontSize: 13, lineHeight: 18, fontWeight: "600" }}>
        {title}
      </Text>
    </View>
  );
}

/** One detail under the title: an icon and its text. */
export function CardLine({ icon, color, p, children }: { icon: string; color?: string; p: Palette; children: ReactNode }) {
  return (
    <View style={{ flexDirection: "row", alignItems: "flex-start", gap: 7, paddingLeft: 2 }}>
      <View style={{ width: 14, height: 17, alignItems: "center", justifyContent: "center" }}>
        <Icon name={icon} size={12} color={color ?? p.muted} />
      </View>
      <Text numberOfLines={3} style={{ flex: 1, minWidth: 0, color: p.muted, fontSize: 12, lineHeight: 17 }}>
        {children}
      </Text>
    </View>
  );
}

/** "+12,345 −678", exact, for the card. */
export function CardDiff({ additions, deletions, p }: { additions: number; deletions: number; p: Palette }) {
  return (
    <CardLine icon="FileDiff" p={p}>
      <Text style={{ color: p.success, fontVariant: ["tabular-nums"] }}>+{additions.toLocaleString()}</Text>
      <Text style={{ color: p.danger, fontVariant: ["tabular-nums"] }}> −{deletions.toLocaleString()}</Text>
    </CardLine>
  );
}
