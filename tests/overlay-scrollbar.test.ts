import assert from "node:assert/strict";
import { test } from "node:test";
import { MIN_THUMB, offsetForDrag, thumbGeometry } from "../client/sidebar/overlay-scrollbar-geometry.ts";

test("no thumb when the content fits", () => {
  assert.equal(thumbGeometry({ offset: 0, viewport: 500, content: 500 }).maxScroll, 0);
});

test("thumb size and position follow the scroll offset", () => {
  const g = thumbGeometry({ offset: 500, viewport: 500, content: 1000 });
  assert.equal(g.size, 250);
  assert.equal(g.top, 250);
});

test("thumb keeps a minimum size on long lists", () => {
  assert.equal(thumbGeometry({ offset: 0, viewport: 400, content: 40000 }).size, MIN_THUMB);
});

test("dragging maps thumb pixels to scroll pixels and clamps", () => {
  const g = thumbGeometry({ offset: 0, viewport: 500, content: 1000 });
  assert.equal(offsetForDrag(0, 125, g), 250);
  assert.equal(offsetForDrag(0, 9999, g), 500);
  assert.equal(offsetForDrag(100, -9999, g), 0);
});
