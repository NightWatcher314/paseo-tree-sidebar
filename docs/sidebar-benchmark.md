# Sidebar list sizing and virtualization

Keep the existing capped tree for now. In the 300-session fixture, the ordinary view exposes
32 session rows. The focused branch exposes eight. A 48-row render window saves no session
mounts in either case. The strongest case for windowing is a long list of simultaneous active
turns, because those rows deliberately bypass the cap.

## Reproduce

Run after `npm ci` in the repository root.

```sh
node --import tsx scripts/benchmark-sidebar.ts
```

Each synthetic project has five root workspaces with 85, 54, 52, 52 and 52 children respectively.
All branches are open. Ordinary children are idle, with two running children at the end of the
first branch. Each expansion adds five ordinary slots using `nextSessionBatchLimit`. The
focused case projects just the first root and its children, with the initial cap. The last
three cases change which children are running. An assertion fails if row counts drift, keys
repeat or a running child disappears.

The script constructs the tree once with `buildTree`. It measures three operations separately.

- **Derive keys** recomputes descendant summaries for the whole forest, calls
  `capSessionNodes` for each traversed group, and builds the flat selection index with
  `flattenVisibleRowKeys`. Both render strategies need the full visible order for range selection.
- **All** registers then releases one `createKeyedStore` listener per visible session.
- **Window** repeats the listener operation on at most 48 keys (24 visible rows plus 12 buffered
  on either side). This is a sizing assumption, not a configured viewport. Both listener runs
  use precomputed keys and a fresh store. Neither models recycling on scroll.

## Measurements

Node 26.14.0, Linux x64, Intel Core Ultra 7 270K Plus. Each cell gives p50 / p95 in **microseconds**
per operation, after 500 warm-ups and 200 samples. Values are the median of each percentile
across three process runs on 2026-12-13.

| Scenario | Session rows | Window rows | Derive keys | All | Window |
| --- | ---: | ---: | ---: | ---: | ---: |
| Initial cap | 32 | 32 | 15.1 / 17.2 | 3.5 / 4.2 | 3.3 / 3.6 |
| Focus first branch | 8 | 8 | 11.4 / 13.1 | 1.4 / 1.5 | 1.4 / 1.6 |
| Two more batches on first branch | 42 | 42 | 16.8 / 18.5 | 4.1 / 4.4 | 4.1 / 4.4 |
| All 85 children expanded | 110 | 48 | 15.2 / 16.7 | 9.2 / 10.0 | 4.4 / 4.9 |
| All 85 children running | 110 | 48 | 14.6 / 16.2 | 8.4 / 9.1 | 4.1 / 4.5 |
| All 295 children running | 300 | 48 | 15.2 / 16.6 | 24.8 / 30.2 | 4.9 / 5.5 |
| Ten projects, 2,950 children running | 3,000 | 48 | 192.6 / 230.0 | 263.5 / 385.0 | 4.9 / 6.0 |

These measurements cover session keys and one subscription per key. They exclude SDK work,
React commits, native layout, list measurement, animations, project headers, pins, group headers,
closed-session partitioning, terminals and provider work. They cannot predict device frame rates.
Flattening alone leaves the number of mounted rows unchanged. Windowing would retain 48 of 300
session subscriptions in the single-project stress case while still computing the full index.

## When to revisit

Profile an actual mobile build and desktop client with the same data and expansion sequence.
Capture mounted rows, React commit durations, input-to-paint latency, scroll frame drops and
memory before and after a windowed prototype. Adopt windowing if row mounting or offscreen
subscriptions drive a reproducible bottleneck and the prototype improves those traces without
regressing ordinary navigation. Include these checks in that comparison.

- Offscreen rows remain selectable and available to batch confirmation even when their row
  descriptors have unmounted.
- Variable-height rows, tree connectors, drag target measurement and auto-scroll still work.
- Reveal, focus, return and pinned copies restore their intended location and fold state.
- Mobile keeps its bounded animation and scroll-event budget.
