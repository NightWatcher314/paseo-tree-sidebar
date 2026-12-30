# Client Rendering & Performance Architecture

See [Design principles](principles.md) for the interaction rules and regression checks.

This document defines the client-side state and rendering invariants for Tree Sidebar. It exists because Paseo's mobile runtime amplifies any violation of these boundaries into UI-thread freezes.

## 1. Host Runtime Realities (First Principles)

Every architectural rule below follows from four properties of Paseo's host runtime:

1. **The mobile sidebar stays mounted when closed.** Paseo's `MobilePanelOverlay` hides the drawer with `opacity: 0, pointerEvents: "none"` to preserve scroll offsets. On hosts that supply `visible` (getpaseo/paseo#11457), an explicit `false` pauses worktree, host and AI rename polling, terminal indexing, detail timers and status animations. Keep the tree and session lifecycle subscriptions mounted so folds, scroll and archive protection survive. Background work panels follow their own visibility and host connection. Older hosts omit the flag and retain the previous behavior.
2. **Host SDK hooks do not guarantee referential stability.**
   - `useSettings()` executes Zod `safeParse()` on every render and returns a brand-new `values` object reference even when no setting changed.
   - `toPluginTheme(theme)` constructs a brand-new `{ colors }` wrapper on host re-renders.
   - Any downstream `useMemo` or `Ctx` depending directly on raw host objects loses `React.memo` protection across the entire tree.
3. **Collection queries re-evaluate eagerly and sort with `localeCompare`.**
   - `@getpaseo/plugin/client` passes an inline selector to `useSyncExternalStoreWithSelector`, so every render of a component calling `useWorkspaces` / `useAgents` / `useProjects` re-runs its filter/sort/group pass.
   - Tuple `orderBy: ["field", "desc"]` uses `String.prototype.localeCompare()`, which is orders of magnitude slower than `< / >` on ISO-8601 timestamps.
   - `PluginClientStateSource` subscribes to Paseo's global `useSessionStore` (including streaming token updates), so redundant per-row entity subscriptions (`useWorkspace` / `useAgent`) add work on every stream tick.
4. **Mobile JS threads cannot absorb unbounded synchronous mounts.** Large workspaces (100+ sessions) rendered inside `<ScrollView>` will freeze the UI thread if an uncapped group expands at once or spawns an `Animated.timing` per row.

## 2. The Four-Tier Client State Architecture

Client state is strictly partitioned by update frequency and blast radius:

| Tier | What lives here | Mechanism | Blast radius on change |
| :--- | :--- | :--- | :--- |
| **1. Stabilized Host Boundaries** | `settings`, `g` (geometry), `p` (palette) | Value-comparison refs (`sameSidebarSettings` in `useSidebarSettingsValues`, `useStablePalette` in `client/look.ts`); `g` depends on density, font scale, base font size and whether host headings are visible | Recomputes only when an actual value changes |
| **2. Cold Structural `Ctx`** | Tree topology (`blocks`, `*Refs`, `agentWorkspace`, `workspaceProject`), layout flags (`compact`, `selectionActive`, `canDragSessions`), stable store handles & callbacks | `useMemo` in `client/nested-sidebar.tsx` | Full tree when a structural prop changes |
| **3. Per-Key Reactive Stores** | Active row/path, descendant summaries, urgency, pending permissions, background work, worktrees, terminals, lanes, branches below, batch caps, list pages (`listPages`), project partitions, project index, collapse/open state (`projectOpen`, `nodeOpen`, `groupOpen`), pins (`levelPinned`, `topPinned`, `projectPinned`), selection, drag offsets | Per-key bucketed `KeyedStore` (`client/keyed-store.ts`): `useKeyedStore`, `useDerivedKeyedStore`, `createKeyedStore`, `mapKeyedStoreKey` | **O(changed keys)** — only the 1–2 rows subscribed to changed keys re-render; `Ctx` stays identical |
| **4. Headless Bridges & Ref Callbacks** | 60s worktree polling (`WorktreeBridge`), 30s retitle polling (`RetitleBridge`), terminal stream (`TerminalIndexWatcher`), provider sub-agents (`useProviderSubagents`), event handlers (`toggle*`, `moveProject`, `drag*`, `markRead`) | Null-rendering sibling components writing directly to `MutableKeyedStore` / ref stores; stable callbacks from `useRowActions` | **0 renders of `NestedSidebar`** for background polling, terminal churn, and sub-agent events |

`useRowContext` compares the actual fields passed to rows by identity. Keep each input stable
and replace maps on content changes. `useRowActions` owns the ref-backed event and lookup
functions. A fold or drag must read current state without replacing every row’s callbacks.

## 3. Hard Invariants

Follow these rules in every client change:

1. **Never pass raw host hook objects into `useMemo`, `Ctx`, or memoized children.** Always stabilize `useSettings()` via `sameSidebarSettings` and `theme.colors` via `useStablePalette`. Derive geometry from `settings.densityPreset`, not `settings`. Pass `beginNavigation` / `KeyedStore`s / stable callbacks to `PinnedSection`, `GeneralPlaceholder`, and rows instead of raw `view`.
2. **Never add per-key lookup closures backed by mutable state to `Ctx`.** Functions like `isProjectOpen(k)`, `isNodeOpen(k)`, `isLevelPinned(k)`, or `isTopPinned(k)` invalidate `Ctx` on every toggle. Expose a `KeyedStore` (or `useDerivedKeyedStore`) and read it with `useKeyed(store, key)`. Pass `""` when inactive so `useKeyed` registers zero listeners.
3. **Never put background polling, high-frequency streams, or per-row RPCs in `NestedSidebar` or tree rows.**
   - Isolate `useQuery` intervals and event streams in headless bridges (`WorktreeBridge`, `RetitleBridge`, `TerminalIndexWatcher`) or ref-backed per-key stores (`useProviderSubagents`). Never call `useRetitleAvailable()` inside `NestedSidebar`, `useBatchController`, or row components — read from `RetitleBridge`'s ref-backed callback instead.
   - Never call `useOwnHost()` inside row, project-header, or bridge hooks — compute `ownHost` once in `NestedSidebar` and pass `ctx.ownHost` / `ownHost`.
   - Never fire per-row `providerSubagents.list()` RPCs on mount (`useSeedSubagents` in rows causes an N+1 WebSocket storm on Paseo 0.19+); seed active and tracked parent sessions through `useSyncHostSubagents` in batches of up to 200, deduplicated per host and `syncEpoch`.
4. **Minimize Paseo collection & entity subscriptions and lazy-mount inactive surfaces.**
   - Pack immutable structural relations into one `useWorkspaces` and one `useAgents` query, and derive unread keys for `useMarkRead` from `agentsByStatus` instead of running a separate `useAgents` scan.
   - Use `< / >` comparator functions (`compareCreatedDesc`, `compareCreatedAsc`, `comparePinnedDesc`, `compareDisplayNameAsc`) instead of tuple `orderBy` strings.
   - Never call `useWorkspace` or `useAgent` unconditionally on rows that do not own that entity. Workspace actions and terminal subscriptions belong to workspace rows. A conversation only subscribes to its own agent.
   - Lazy-mount modals (`ArchiveModal`, `RenameModal`, `BatchArchiveModal`, `BatchBroadcastModal`) only while open, and skip mounting empty sections (`GeneralPlaceholder` once General exists, `HiddenProjects` when empty).
5. **Every expandable list must be bounded.** Project lists, active workspace roots, child sub-trees and `Inactive` groups must go through `capSessionNodes` + `SessionBatchRow`. When an explicit bulk action ("Archive all") requires all descriptors, expand via `expandGroupAll`.
6. **Cap animations and share native drivers.**
   - `StatusRing` shares one `Animated.Value` and one cached `rotate` interpolation across all running rows — never call `.interpolate()` inside render.
   - `useReveal` enforces `MAX_CONCURRENT_REVEALS` per toggle window so bulk expansions never spawn dozens of concurrent `Animated.timing` loops.
7. **Disable desktop-only interaction overhead on `compact` (mobile) and keep clicks zero-overhead.**
   - When `compact` is true: do not attach `PanResponder`, `useDragSource`, `DragItem` subscriptions/refs, `scrollEventThrottle={16}` `onScroll` handlers (use `onMomentumScrollEnd`/`onScrollEndDrag`), or pointer hover handlers (including in `PinnedRow`).
   - On desktop, measure sibling drag rects (`measureGroup`) only inside `onPanResponderGrant` once drag crosses threshold — never on pointer-down (`pressed`).
   - Route row switches through `createRowNavigationController` (`client/row-navigation.ts`). Update `activeRowStore` immediately. Desktop navigates on the next frame. On compact layouts call `view.dismiss()` right away, let the drawer start, then queue navigation outside the second frame callback. A new tap or disposal cancels pending work at any stage. Call `beginNavigation()` before a direct action such as opening a terminal or provider sub-agent. Use `navigation.openWorkspace` for workspace titles and `navigation.openAgent` for explicit chat actions. A single `useSidebarFocus` subscription to the active local layout distinguishes terminal, file and diff focus from chat focus. Connected hosts fall back to the host-provided active reference.
   - Keep Shift+Click `anchor` updates in a ref when outside selection mode (`shouldCommitSelectionState`), and defer full-tree `activePath` derivations with `useDeferredValue` so switching sessions never triggers synchronous full-tree recomputation on the navigation frame.

## 4. Verification Checklist

Before merging any client change:

- Run `npm run typecheck && npm run typecheck:tests && npm test`.
- **Use Paseo's built-in sidebar as the performance baseline.** Follow the
  [paired comparison](sidebar-benchmark.md#compare-with-paseos-built-in-sidebar) for navigation,
  rendering, subscription and list changes. Compare the same task on the same build and data.
  Record the native results alongside Tree Sidebar, including any slower stage.
- Verify `tests/sidebar-optimizations.test.ts` (Sections 9, 10, and 11) and `tests/running-items.test.ts` pass without loosening invariants.
- For any new field added to `Ctx`, confirm which tier it belongs to: if it changes per-row or more often than tree topology, it must be a `KeyedStore` or a stable ref-backed callback.

## 5. Session views

- Index workspace and agent groups separately. A chat arriving or changing its parent must not
  invalidate workspace references and restart the full panel layout scan. Reuse the ordered
  project array while every project object remains in its original position. Reuse the node
  index for pins, workspace links and read actions. Only search needs a separate match index.
- `useTreeData` builds one root per workspace. Resuming a chat can change the timestamp reported by
  the host. The tree depends on sibling order within each workspace. A chat moving past a chat in
  another workspace must not invalidate the whole tree or its workspace-to-project map. `shared/workspace-tree.ts` attaches conversations
  directly in display order, cutting cycles within a workspace. Resolve dispatches against aliased
  projects and cut workspace cycles separately.
  Keep the flat ownership index for panel and chat pins. After those projections,
  `nestWorkspaceDispatches` attaches same-project rows except for project and sidebar pins.
  Only cross-project dispatches create shortcuts. Multi-chat roots expose a primary
  child. `placeConversationPins` projects the pinned branch once before filtering and pagination.
  `archiveLineage` independently follows the original agent graph for cascade counts and guards.
- `useSessionStatus` collects active turn keys and per-host subagent candidates during the
  status pass. `WorktreeBridge` watches those keys and refreshes local directories when a
  turn finishes. Keep this state in the bridge so an unchanged Git result costs no root render.
- `useSessionStatus` groups agent snapshots using
  `shared/session-status.ts`. Only closed sessions include the activity time in their group key.
  Display buckets drive filter matches. Lifecycle flags independently block unsafe archive actions.
  A tab can update labels and initialize a provider without starting a turn. The previous committed
  status map preserves closed membership across that transition for the mounted sidebar. The original
  activity time drives display, sorting and inactivity. Archive cutoffs use the host timestamp.
  A full reload discards this observation. If the host stamped `lastActivityAt` on open, the new
  snapshot cannot distinguish that stamp from a turn. A workspace's `lastPromptAt` cannot tell
  which chat ran. Loaded history and its ancestors cannot be group-archived.
- `leadingActivity` in `shared/workspace-activity.ts` returns ordered marks for input and failure,
  falling back to unread when both are absent. Progress adds one mark, running before waiting.
  Descendant summaries count chats across nested workspaces. The optional `local` summary
  covers only owned chat children for archive scope, status filters and `workspaceBuckets`.
  Project, host and pin group headers count each workspace
  once per displayed category.
  The native indicator covers cold starts. Projects use their visible roots after pin placement
  and filtering, before pagination and host folding. The host sums workspace counts across
  projects. `useKeyedStore(source, same)` compares entries only on a change of source.
- `SessionTimeBridge` only mounts when **Show last activity** is enabled. One SDK collection
  groups chat activity by minute. Preserve the observed timestamp of closed chats opened for
  reading. Each workspace displays the latest activity among its own chats, including folded
  chats. Cross-workspace links, terminals and scheduled tasks do not contribute. One timer
  updates calendar labels at local midnight. The `times` store publishes changed keys without
  feeding minute changes into the tree or sort index. A host can also update activity on
  metadata changes. These timestamps are distinct from the last user prompt.
- `HeartbeatBridge` queries only online hosts with live background work. The plugin projects
  active agent-targeted schedules to task identity, display name, creation and next firing time.
  Trigger changes are refreshed just after the next firing, with a five-minute fallback for
  cadence edits. On a failed read the bridge retries and can reuse the same host's last successful
  records for up to ten minutes. Offline hosts are removed immediately. The schedule index follows
  each visible chat to its workspace, including folded rows and excluding search-only ancestors.
  It never changes activity sorting or project counts. A live item is required for a stop action.
- Grouping creation times lets last-input sorting reuse the primary chat order query.
  Other modes use a direct reference sort. An unrelated branch change preserves project aliases.
  A postorder pass scores each node once and retains nodes whose child order is unchanged.
  Nested pages are keyed by node and survive a move to or from the pinned section.
- Focus projects a branch from the sorted forest before hiding pinned roots or applying search.
  Each frame keeps local fold overrides and the previous filter, page limits and scroll offset.
  Pin changes still persist. The full forest owns manual order cleanup, even while focused.
- Cached background task counts remain in `backgroundWorkMap` for archive protection when a host disconnects. Only the per-agent online flag controls live subscriptions. Recheck availability at subscription setup to cover connections lost since render.
- `useWorkspacePinsAndBackground` groups native foreground pins separately from background-only
  project owners. Resolve checkout aliases on both sides and exclude mixed projects before
  grouping. Reuse the owner set while its membership is unchanged so background workspace
  counts cannot trigger a forest sort. Keep `workspacesStructure`, workspace refs and tab scans
  independent of this query.
- `capProjectSections` uses project marks after pin placement and filtering. Each open host has
  its own `projects:<host>` page in the focus frame’s batch limits. The flat list uses `projects:`.
  Share the visible project array until membership or order changes. Range selection and menu
  moves follow that page. Manual order and folded host totals still use the complete lists.
  Include a lone remaining item in every batch. Project headers and Collapse all share
  `foldableProjectKeys` across batches so unstarted General chats alone never add a fold.
- `useSessionVisibility` partitions closed branches before pagination and provides the same
  visible order to selection. Search and disabling `groupClosedSessions` bypass this partition.
  `protectViewedHistory` applies the active path to archive eligibility after grouping.
  `closed-archive.tsx` resolves
  the chosen agent references without mounting hidden rows and rechecks branch membership and
  eligibility before each archive. The dialog never targets a workspace.
- `useSidebarNavigation` owns optimistic highlights. `useSidebarSelection` owns selection,
  descriptors and batch actions. `useSidebarDrag` writes directly to the drag item store.
  `renderSessionContent` and `SessionCapsule` are shared by real rows and the settings preview.

### Background output and batch operations

- Only the elapsed label ticks each second. `TaskOutput` owns follow mode and the scroll
  position. Schedule the next output read after the current one settles. Keep the offset
  while hidden or offline. Ignore late replies from a previous task and allow the final
  file write to settle before reading the tail.
- `BatchDialog` shares confirmation and result controls. Retry explicit errors only. Archive
  still rechecks the reviewed scope, runs sequentially and records undo for successful
  workspaces. Broadcast refreshes each target before sending and uses at most three workers.
- The settings page shares field bindings and presets with the quick controls. Keep the
  filter grid stable during local text edits and apply filtering on the existing commit delay.

### Workspace tabs and archive checks

- A workspace title opens its main chat through native agent navigation. The automatic
  root stays stable during timestamp refreshes. The optional `mainChats` mapping uses
  host-scoped workspace and chat ref keys. Only resolve choices against the full current
  ownership index. Retain absent choices so undo and reconnect can restore them.
  `primaryAgentKey` points to the chosen destination, which can be nested. Keep the
  original root's structural flag and ordering separate from the visible main-chat label.
  Workspace icons and fallback titles follow the destination. A direct resume uses the
  host layout or a still-open tab remembered just before the most recent title click.
  Workspace archive navigation, document selection and pinned order remain independent.
- `useWorkspaceTabs` shares the active layout subscription with focus. Seed local layouts
  in batches of 24 on topology changes. Opening or closing the first or last document changes
  tree membership. All other title, dirty and focus updates go to that workspace's keyed store.
  Never look up another host's workspace by local ID. Mount panel lists only
  when their group opens. Page all documents in sets of 24 and highlight the focused item
  in place. The page and terminal batch live in `listPages` under the workspace key. Only the group header toggles disclosure. Keep panel counts separate from chat counts.
  With `showOpenPanels` off, skip the row's tab subscription and group header. Render
  terminal and script rows directly under the workspace with the same batch key.
  When the only child is merged into the title and there are no dispatch links,
  keep the leaf fold for terminals and tasks, including sleeping heartbeats.
  Keep layout membership, focus and archive checks on the complete tab index.
- Bind a single archive review to its original target kind and host-scoped key. An identity
  change or unmount invalidates pending checks. A new snapshot of the same target stays valid.
- `ranksWorkspaceChats` gives independent roots their own positions in Last activity order.
  Count roots before promoting workers or pins. A workspace title keeps its original destination.
  A separately listed main chat owns its task subscription while visible. `MainWorkBridge`
  shares its entries with the title through a keyed store local to that workspace.
  The title takes over when the chat is folded or paged out. Only the title capsule
  subtracts the main chat from descendant counts. Keep the full summary for all other consumers.
- Outside search and that activity order, `workspaceRows` merges an unpinned direct main chat
  without children into its workspace title. Resolve the main chat for `useRunning` even when folded. Derive
  counts and the calendar from all entries before limiting the visible rows. Dispatch shortcuts
  share the child cap, observe the target’s keyed activity and stay outside range selection.
  Only fully closed, unoccupied destinations can move to Closed. Their shortcuts carry a
  null archive time. Neither these display rows nor the merged title change the source tree.
- Resolve tab IDs again before focusing or closing them. Preserve Paseo's close confirmation
  and its Explorer overlay. Use the existing paint-first row controller on compact screens.
- `useWorkspaceActivityIndex` tracks workspace terminal membership and renders only
  membership changes at the root. Verify archive candidates at review and confirmation.
- Archive each workspace once, including when one of its chats is selected too. Direct
  conversation archives leave workspace navigation to Paseo. Only confirmed workspace results
  participate in recent-workspace navigation and native undo. Do not override later navigation.

See [sidebar benchmarks](sidebar-benchmark.md) for the built-in comparison and list sizing measurements.

## 6. Pinned groups and capsule details

- The `sidebar` settings document stores `hostIcons` by server ID. Supported marks are
  `Laptop`, `Cpu`, `Bot`, `SquareTerminal` and the default `Server`. The mapping is shared
  by the section headers and filters. Paseo's per-device host appearance is separate.
- `outerX` anchors host headings and ungrouped pins. Project headers and their tree rails
  start at `x0`, one density step inward when host sections are visible and at `outerX` otherwise.
  Host and project labels share the same size and line height. Only host icons are two
  points larger. Host labels use weight 500, projects 600. Desktop and web register a
  private Inter Medium Latin face for host names. Native clients use the system font.
- `pinnedGeometry` positions the provider and descendants together. Pin roots omit elbow
  buttons and expose Unpin on hover or in their menu. Pinned chats show a trailing button.
  Selection outlines are absolute so they never shift the tree.
- `shared/pin-layout.ts` resolves plugin and native pins against the complete tree. Top pins and
  group members use `ws:` followed by a host-scoped workspace key. `resolve-pins` converts known
  legacy agent refs on the daemon, preserving unknown refs and coalescing duplicate workspaces.
  `levelPins` holds chat refs, explicit `project:<workspace key>` entries and earlier raw workspace
  priorities. Empty legacy rows fall back to Inactive until content returns. Keep the record for
  undo, skip it in inactive archives, and allow an explicit project pin to keep an empty workspace.
  Apply workspace priorities before capping. A sidebar pin moves the branch out of the project
  while retaining its saved project rank. Only the visible row registers drags and selection.
  Search shows matching pins above the projects even when their group is folded.
  The pinned section renders the same `Node` with `pinnedCtx`, which changes position only:
  geometry, connectors, drag targets, the project name and the unpin control. Node folds,
  child pages (`node:<key>`), Closed groups (`closed:<key>`), running-work folds
  (`run:<key>:open|closed`) and panel groups (`panels:<key>`) are keyed by node across moves.
  `listPages` holds the session-only positions that are not saved: all running
  work shown, the panel page and the terminal batch. Never add a surface prefix to these keys.
  `normalizeCollapseState` renames saved `pin:closed:`, `pin:run:` and `pin:panels:` folds to
  the shared keys. Checkout lanes join neighbouring rows of a project, so the pinned section
  omits them and each pinned row draws its own bar and full badge. Range selection follows the
  visible pages and skips shortcuts.
- `sidebar.state.change` applies gestures to the latest daemon state. The client serializes
  its pending gestures and reapplies them after each acknowledgement. The older whole-state
  RPC preserves group definitions when the payload omits them.
- Capsule details subscribe to descendant status keys only while open. The existing agent
  directory subscription keeps start times, wait counts and recognized failure categories
  in a keyed store. Elapsed timers belong to the current detail page. The desktop popover
  uses the browser top layer to retain React handlers outside the clipped sidebar. Compact
  layouts and browsers without that facility use a sheet. Each workspace and chat has a
  single fold button in its trailing capsule. Apply hover and press colors to that button alone.
  A calendar appears only when there are no activity marks. Keep totals and the full set of
  states and schedules in the details opened by hover or long press.

## 7. Row layout, search and dragging

- Single-line dispatch and panel rows center their icons, text and actions vertically. Multi-line
  session rows align to the first line so additional details stay below the provider mark.
- The first line in `renderSessionContent` reserves at least the status mark height, including
  while hover actions replace that mark. The chat pin comes before the capsule so the click
  target stays put. Group hover controls use the scaled title line. The Inactive and Closed
  headers therefore stay the same height with or without the archive action.
- `useSearchCollapse` starts new results expanded and isolates changes to that query. The
  activity capsule, worktree summary and read actions skip ancestors marked `contextOnly` while
  following their children. Archive checks use the complete tree.
  Hidden projects contribute only their visible pins to focus and search.
- The header subscribes to provider names only when needed. The dock preference is a
  separate device setting. Search, previews and the order editor share one lazy metadata
  index. Count statuses on the complete in-scope tree before pins move or results paginate.
  Reuse descendant summaries when no query or provider needs individual chat matches.
  `partitionWorkspaceRoots` in `shared/sidebar-logic.ts` governs the list, inactive preview
  and sibling editor. Keep the active path out of `WorkspaceGrouping`. Pagination can reveal
  a selected row within its group. The inactive archive guard checks the current workspace
  both during preview and before execution.
- Mount the sort panel and its order editor on demand. Use the same controls in settings, which
  omit the **Reorder…** entry. `ViewOptions` reads the strategies of each level from
  `LEVEL_SORT_MODES` in `shared/ordered-list.ts`. Up to three share one segmented bar; more wrap
  into a two-column grid. Both keep one radio group with arrow-key navigation.
- One `OrderEditor` (`viewPage === "order"`) edits every sibling list. `shared/order-draft.ts`
  derives its tabs and bands: `orderPinSection` (pin groups, each group's shown members, loose
  pins), `orderHosts`, `orderProjects` and `orderRows`. `availableOrderTabs` lists only tabs with
  something to move. Each band is a group with its own draft key, so drafts survive switching
  tabs, projects and levels. Pinned row bands follow the display, where chat pins are lifted into
  their workspace; normal row bands follow the actual tree. `resetSource` previews a reset of the
  normal host or project order. Edit a 30-row page at a time.
- `collectAllOrderChanges` returns only changed fields. Each draft fills its own slots in the
  latest list, so offline, hidden, inactive and other-band keys keep their places. Level pins
  and top pins are written oldest first; chat pins and loose top pins are displayed newest
  first. `CommitEditor` applies pin changes through `sidebar.state.change`
  (`set-pin-groups`, `set-top-pin-order`, `set-host-pins`, `set-project-pins`,
  `set-level-pins`), then saves the host, project and node orders. `project.order.nodes.commit`
  saves all touched groups in one serialized update. After acknowledgement, one settings patch
  switches to Manual only the levels whose normal order changed. Pins and host order never
  change a sort mode. If the patch fails, keep the order and explain how to activate it.
  `set-top-pin-order` saves the native pins it names before reordering, and `set-pin-groups`
  reorders the latest groups and members without replacing names, folds or membership.
- Every sibling list (hosts, projects, workspaces, chats) is ordered by `orderBandList` in
  `shared/ordered-list.ts`: Locked anchors, then Pinned items in their explicit order, then Normal
  items in a manual or strategy order. A pinned band ignores the sort mode and never takes a manual
  slot. `SORT_STRATEGIES` declares the data each sort mode needs.
- `useSidebarDrag` knows geometry and gestures only. Each drag group is one band, encoded in
  `client/sidebar/drag-channels.ts` (`hosts:<band>`, `projects:<host>:<band>`,
  `rows:<parent group>:<band>`, `pinned`, `pin-groups`, `pin-members:<id>`), and
  `createSidebarChannels` resolves it to a channel with `canReorder` and `onDrop`. Move up / Move
  down go through the same channel, so both share permissions and slot rules. A view change that
  disables the active channel cancels the drag.
- Menus build their Move up / Move down items only when opened. `channels.placeOf` reads the band's
  shown keys at that moment: hosts, projects, loose pins, a group's shown members, and rows after
  paging and Closed grouping (`visibleRows` and `rowBand` in `NestedSidebar`). Rows reach it
  through the ref-backed `ctx.itemPlace`, so no row subscribes to an index. Workspace and chat
  menus list the items under **More actions**. Projects keep `projectIndex`, which their header
  already reads. Rows always read `levelPinned` for their band, compact layouts included, and pin
  roots keep their pinned-section target on compact layouts for menu moves.
- On desktop, take the original web rectangles at drag grant before applying transforms.
  `mergeVisibleOrder` preserves the slots for rows outside the visible page. Normal rows merge into
  their manual order rebuilt before pins are lifted, so pinned rows keep their saved slots. An
  Inactive group reads its own `idle:<projectKey>` order before capping. Pinned workspaces, chats
  and loose top pins move relative to a neighbor in their band through `move-scoped-pin`, in every
  sort mode. The daemon applies it to the latest saved list and skips a stale gesture after an
  unpin. Native-only top pins are saved at the oldest end in displayed order (`visibleOrder`) before
  they move. The primary chat is a locked band. Compact layouts use menus.
- Project pins (`pinnedProjects`) and host pins (`pinnedHosts`) in `sidebar-state.json` are separate
  from `project-order.json`, which keeps the manual project order and, under `hosts`, the manual host
  order. Pinned lists are stabilized by value, so a fold never reorders the forest. Drags and Move
  up/down stay within the pinned or unpinned band of a host. Unpinned project drags refill only
  the slots measured at drag grant. Newly visible projects keep their slots, and a measured
  project leaving the band cancels the drop. The order editor shows the pins of every list as
  their own group. Reset restores only the normal order of hosts or projects.
