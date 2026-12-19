export const MIN_THUMB = 36;

export interface ScrollMetrics {
  offset: number;
  viewport: number;
  content: number;
}

export interface ThumbGeometry {
  /** 0 when the content fits and no thumb is drawn. */
  maxScroll: number;
  size: number;
  top: number;
  maxTop: number;
}

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

export function thumbGeometry({ offset, viewport, content }: ScrollMetrics): ThumbGeometry {
  const maxScroll = Math.max(0, content - viewport);
  if (maxScroll <= 0 || viewport <= 0) return { maxScroll: 0, size: 0, top: 0, maxTop: 0 };
  const size = clamp((viewport * viewport) / content, MIN_THUMB, viewport);
  const maxTop = viewport - size;
  return { maxScroll, size, top: (clamp(offset, 0, maxScroll) / maxScroll) * maxTop, maxTop };
}

/** Scroll offset after dragging the thumb `delta` pixels from where it was grabbed. */
export function offsetForDrag(start: number, delta: number, g: ThumbGeometry): number {
  if (g.maxTop <= 0) return clamp(start, 0, g.maxScroll);
  return clamp(start + delta * (g.maxScroll / g.maxTop), 0, g.maxScroll);
}
