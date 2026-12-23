import assert from "node:assert/strict";
import { test } from "node:test";
import {
  computeBandIndex, LEVEL_SORT_MODES, moveOrderedItem, moveOrderedItemReversed, orderBandList, SORT_STRATEGIES, sortNeeds,
  toggleOrderedPin,
} from "../shared/ordered-list.ts";
import { computeProjectIndex } from "../shared/sidebar-perf.ts";
import { plain } from "./helpers/client-sandbox.ts";

const id = (key: string) => key;

test("orderBandList lays out Locked, then Pinned in their own order, then Normal", () => {
  const items = ["a", "b", "anchor", "c", "d"];
  const out = orderBandList(items, id, { locked: (k) => k === "anchor", pins: ["d", "b", "gone"] });
  assert.deepEqual(out, ["anchor", "d", "b", "a", "c"]);
  const ranked = orderBandList(items, id, { pins: new Map([["c", 2], ["a", 1]]) });
  assert.deepEqual(ranked, ["a", "c", "b", "anchor", "d"]);
});

test("the normal band follows a manual order with new keys first or last, or a comparator", () => {
  const items = ["n1", "x", "y", "z", "n2"];
  assert.deepEqual(orderBandList(items, id, { normal: { order: ["z", "gone", "x", "y"], fresh: "last" } }), ["z", "x", "y", "n1", "n2"]);
  assert.deepEqual(orderBandList(items, id, { normal: { order: ["z", "x", "y"] } }), ["n1", "n2", "z", "x", "y"]);
  assert.deepEqual(orderBandList(items, id, { pins: ["y"], normal: (a, b) => a.localeCompare(b) }), ["y", "n1", "n2", "x", "z"]);
  // Pins keep their own order whatever the normal band does, and never take a manual slot.
  assert.deepEqual(orderBandList(items, id, { pins: ["z", "x"], normal: { order: ["x", "y", "z"], fresh: "last" } }), ["z", "x", "y", "n1", "n2"]);
});

test("orderBandList returns the same array when nothing moves", () => {
  const items = ["a", "b", "c"];
  assert.equal(orderBandList(items, id, {}), items);
  assert.equal(orderBandList(items, id, { pins: [] }), items);
  assert.equal(orderBandList(items, id, { pins: new Map() }), items);
  assert.equal(orderBandList(items, id, { pins: ["a"] }), items, "already first");
  assert.equal(orderBandList(items, id, { normal: { order: [] } }), items);
  assert.equal(orderBandList(items, id, { normal: { order: ["a", "b", "c"] } }), items);
  assert.notEqual(orderBandList(items, id, { pins: ["c"] }), items);
});

test("toggleOrderedPin appends a new pin and removes an existing one", () => {
  assert.deepEqual(toggleOrderedPin(["a", "b"], "c"), ["a", "b", "c"]);
  assert.deepEqual(toggleOrderedPin(["a", "b", "c"], "b"), ["a", "c"]);
  assert.deepEqual(toggleOrderedPin([], "a"), ["a"]);
});

test("moveOrderedItem places a key next to a neighbor and keeps unseen entries in place", () => {
  const list = ["a", "offline", "b", "c"];
  assert.deepEqual(moveOrderedItem(list, "c", "a", false), ["c", "a", "offline", "b"]);
  assert.deepEqual(moveOrderedItem(list, "a", "b", true), ["offline", "b", "a", "c"]);
  assert.equal(moveOrderedItem(list, "a", "gone", true), list);
  assert.equal(moveOrderedItem(list, "gone", "a", true), list);
  assert.equal(moveOrderedItem(list, "a", "a", true), list);
});

test("moveOrderedItemReversed addresses lists stored oldest first and shown newest first", () => {
  // Stored [old, mid, new] shows [new, mid, old]. Moving `old` before `new` in the display stores it last.
  const stored = ["old", "mid", "new"];
  assert.deepEqual(moveOrderedItemReversed(stored, "old", "new", false), ["mid", "new", "old"]);
  assert.deepEqual(moveOrderedItemReversed(stored, "new", "old", true), ["new", "old", "mid"]);
  assert.equal(moveOrderedItemReversed(stored, "old", "gone", true), stored);
});

test("computeBandIndex counts each band apart in one pass, and project positions build on it", () => {
  const items = ["h1", "h2", "p1", "h3", "p2"];
  const index = computeBandIndex(items, id, (k) => k[0]!);
  assert.deepEqual(plain(Object.fromEntries(index)), {
    h1: { index: 0, last: 2 }, h2: { index: 1, last: 2 }, h3: { index: 2, last: 2 },
    p1: { index: 0, last: 1 }, p2: { index: 1, last: 1 },
  });
  const blocks = ["a1", "a2", "b1"].map((projectKey) => ({ projectKey }));
  assert.deepEqual(plain(Object.fromEntries(computeProjectIndex(blocks, (k) => k[0]!, (k) => k === "a2"))), {
    a1: { index: 0, last: 0 }, a2: { index: 0, last: 0 }, b1: { index: 0, last: 0 },
  });
});

test("sort strategies declare what data each level needs", () => {
  assert.deepEqual([...LEVEL_SORT_MODES.host], ["manual"]);
  assert.deepEqual([...LEVEL_SORT_MODES.project], ["last_prompt", "last_activity", "manual"]);
  assert.deepEqual([...LEVEL_SORT_MODES.row], ["last_prompt", "last_activity", "manual"]);
  assert.equal(SORT_STRATEGIES.manual.manual, true);
  assert.deepEqual(sortNeeds(["manual", "manual"]), { timestamps: false, activity: false, creationGroups: false });
  assert.deepEqual(sortNeeds(["manual", "last_prompt"]), { timestamps: true, activity: false, creationGroups: true });
  assert.deepEqual(sortNeeds(["last_prompt", "last_activity"]), { timestamps: true, activity: true, creationGroups: false });
});
