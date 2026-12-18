# Sidebar performance

## Compare with Paseo's built-in sidebar

**Use Paseo's built-in sidebar as the control for every user-facing performance comparison.**
Record the previous plugin revision as an additional reference when fixing a regression.
The list sizing script below isolates algorithm costs. It cannot establish how quickly the
drawer responds or how smoothly a conversation opens.

1. Keep the Paseo build, device, viewport, refresh rate, host connection, data, starting route,
   destination and cache state fixed. Alternate which sidebar goes first. Use the same gesture.
   Compare a workspace title with the corresponding built-in workspace row. Test direct chat,
   terminal and sub-agent actions separately when the built-in sidebar lacks an equivalent.
2. Separate initial resume, a fresh screen with a warm cache, and switching back to a mounted
   screen. Exercise short histories, many turns, a large last turn and long Markdown. Include
   both a small list and a representative large list. Check a connected host separately when
   host synchronization or latency matters.
3. Measure opening the drawer and choosing a row separately. Report input to first feedback,
   drawer movement and completion, destination content, next usable interaction and worst
   frame gap. Include the sample count, median and raw samples for each case. Use longer runs
   for tail estimates such as p95. Check the destination, active tab and the next tap too.
4. Report the two sides together with the difference for each stage. Investigate repeatable
   slowdowns against the built-in control, even if the previous plugin was slower. Re-run
   noisy cases in reverse order. Keep any remaining trade-off visible in the change report.

### Run the compact web comparison

The [fixture](../scripts/mobile-benchmark/fixture.mjs) uses an npm installation of the Paseo CLI
with the bundled server, web client and test utilities. Tested on Paseo 0.21.3 and Node 26.
It creates a temporary Paseo home with fake providers, synthetic chats and a loopback listener.
It uses the current plugin checkout by default with General turned off. No production
account or conversations are needed. As with any local plugin, use a trusted checkout.
Older builds may still initialize their General folder in the user's home directory.

```sh
node scripts/mobile-benchmark/fixture.mjs "$(command -v paseo)" 340
```

Open the printed `bench.html` link in a foreground Chromium window.
Allow the local Tree Sidebar build in the test frame if prompted. Keep the app language set
to English for the row labels. Start a run and leave the frame visible. Save the JSON samples
before stopping the daemon with Ctrl+C. Repeat with `0` instead of `340` for a small list.
The optional last argument accepts a different plugin checkout or `--native-only` to verify
the stock client with no Tree Sidebar code loaded. To check optional features such as
**Show last activity**, enable them in **Sort and display** in the test frame, run the
same cases and enter the revision and options in **Build and settings**. The JSON includes
this note, the host and plugin versions, browser, case sizes, input mode and sample rows.

For changes to the header, check collapsed search, a pinned filter panel, and selection after clearing filters separately. Keep the benchmark target visible in both sidebars. A pin for the filter panel is specific to the device. Record its state with the other options.

The default paired run switches the selected view on the same daemon, keeping plugin
installation constant. The fixture starts with five workspaces. The extra 340 chats add
170 workspaces under ten projects. Each measurement starts at Bench-Start in a fresh
390 × 844 frame and checks that the target deck entry is absent. Browser caches and the
daemon persist. The retained option returns through Start and measures the same target
again while its deck entry is still present.

**Warm up first** runs the same cases once with scripted clicks and excludes them from the
measurement. To isolate the first resume, turn it off and do one round each on two fresh
daemons, using **Reverse starting order** on the second. Compare only the first visit per
destination in that experiment. The second visit can inherit a live agent and cached history.

| Destination | Turns | Entries in the initial tail on 0.21.3 | What varies |
| --- | ---: | ---: | --- |
| Short | 2 | 4 | Small chat |
| Long | 600 | 40 | Long history with an ordinary last turn |
| Dense | 600 | 101 | One question and 100 response blocks in the final turn |
| Report | 600 | 40 | Last answer contains 64 sections of Markdown |

The [probe](../scripts/mobile-benchmark/probe.js) opens the drawer with a DOM click. By default it
also clicks the workspace row. Select **Tap rows manually** to time a trusted pointer release on
the requested workspace. Use the same input mode for both views.
`open` measures menu click to fully open. `openGap` is the longest frame gap during that step.
`quietGap` samples the 180 ms idle period before input. If both views show very long idle gaps,
check browser throttling and system load, keep the original samples and repeat in reverse order.
The remaining times start at the workspace click or pointer release and use milliseconds.

| Sample | Observation |
| --- | --- |
| `handler`, `firstFrame`, `routed` | Synchronous scripted click time, first frame callback and first frame with the destination URL |
| `moved`, `closed` | First change in the drawer transform and fully off-screen with no backdrop |
| `mounted` | Last message marker in the destination chat, possibly still behind the drawer |
| `ready` | Drawer closed, target marker text inside the visible chat and uncovered at the sample point |
| `reopenMoved`, `reopened` | In the immediate reopen test, time from the next menu click to first motion and fully open |
| `drawerGap`, `maxGap`, `over50` | Largest frame interval through dismissal, largest interval over the full sample, and count over 50 ms |
| `longTasks`, `blocking` | Browser long-task count and summed time above 50 ms per task, when available |

Normally the sampler runs for at least one second after the click and 300 ms after
`ready`. **Reopen immediately** ends sampling at `ready`, checks the menu button is reachable
and clicks it. Compare frame gaps only within the same mode. Reopening and measuring a
retained workspace are separate runs.

A frame callback can precede paint. `ready` approximates visibility. The scripted reopen
checks that a subsequent input works. Verify real taps, rapid changes, long-press menus, scrolling and
reopening on a physical phone for native performance claims. Native rendering, mounted
workspace budgets and transport delays can differ from compact web.

## Sidebar list sizing and virtualization

Keep the existing capped tree for now. In the 300-session fixture, the ordinary view exposes
32 session rows. The focused branch exposes eight. A 48-row render window saves no session
mounts in either case. The strongest case for windowing is a long list of simultaneous active
turns, because those rows deliberately bypass the cap.

### Reproduce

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

The script constructs the tree with the sidebar’s `buildWorkspaceTree`. Each expanded workspace now includes its main chat as a separate row. It measures three operations separately.

- **Derive keys** recomputes descendant summaries for the whole forest, calls
  `capSessionNodes` for each traversed group, and builds the flat selection index with
  `flattenVisibleRowKeys`. Both render strategies need the full visible order for range selection.
- **All** registers then releases one `createKeyedStore` listener per visible session.
- **Window** repeats the listener operation on at most 48 keys (24 visible rows plus 12 buffered
  on either side). This is a sizing assumption, not a configured viewport. Both listener runs
  use precomputed keys and a fresh store. Neither models recycling on scroll.

The final two cases isolate tree construction and last-activity sorting for a 300-agent
chain and ten wide projects (3,000 agents). Times exclude layout, rendering, host I/O and
the SDK selectors. Equal timestamps preserve the input order. The last column counts how
many top-level objects remain identical when their descendants did not move.

### Historical measurements before workspace grouping

The December 13 fixture merged each main chat with its workspace. The current fixture adds one
row per fully expanded workspace (111, 305 and 3,050 rows in the corresponding large cases).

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

### When to revisit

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
