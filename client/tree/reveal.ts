// Rows that appear because you just opened something fade in and drop into place; rows on first load, or that come
// and go with the sessions themselves, appear at once. Reduced motion turns it off, and a per-toggle
// budget caps concurrent Animated.timing drivers so expanding a large group never stalls mobile.
import { useEffect, useRef } from "react";
import { Animated, Easing, Platform } from "react-native";
import { useReduceMotion } from "../marks";

const FADE_MS = 160;
/** Revealed rows start this far above their place. */
const DROP_PX = 4;
/** A row mounted this soon after a fold or unfold counts as revealed by it. */
const WINDOW_MS = 250;
/** Maximum simultaneous row fade-in animations per toggle window to keep mobile frame times bounded. */
export const MAX_CONCURRENT_REVEALS = 12;

let lastToggleAt = -Infinity;
let toggleRevealsUsed = 0;

/** Call when the user opens or folds a row, project or group. */
export function markToggle(): void {
  lastToggleAt = Date.now();
  toggleRevealsUsed = 0;
}

/** Claims one reveal-animation slot for the active toggle window; returns false once budget is spent. */
export function claimRevealSlot(now = Date.now()): boolean {
  if (now - lastToggleAt >= WINDOW_MS) return false;
  if (toggleRevealsUsed >= MAX_CONCURRENT_REVEALS) return false;
  toggleRevealsUsed += 1;
  return true;
}

export interface Reveal {
  opacity: Animated.Value;
  translateY: Animated.AnimatedInterpolation<number>;
}

/** Fade-and-drop styles for a row just revealed within budget, else null. */
export function useReveal(): Reveal | null {
  const reduceMotion = useReduceMotion();
  const revealedRef = useRef<boolean | null>(null);
  if (revealedRef.current === null) {
    revealedRef.current = !reduceMotion && claimRevealSlot();
  }
  const reveal = useRef<Reveal | null>(null);
  if (revealedRef.current && !reveal.current) {
    const opacity = new Animated.Value(0);
    reveal.current = { opacity, translateY: opacity.interpolate({ inputRange: [0, 1], outputRange: [-DROP_PX, 0] }) };
  }
  const opacity = reveal.current?.opacity;
  useEffect(() => {
    if (!opacity) return;
    if (reduceMotion) {
      opacity.setValue(1);
      return;
    }
    const fade = Animated.timing(opacity, { toValue: 1, duration: FADE_MS, easing: Easing.out(Easing.cubic), useNativeDriver: Platform.OS !== "web" });
    fade.start();
    return () => fade.stop();
  }, [opacity, reduceMotion]);
  return reveal.current;
}
