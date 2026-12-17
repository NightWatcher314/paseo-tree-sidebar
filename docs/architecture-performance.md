# Client Rendering & Performance Architecture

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
| **1. Stabilized Host Boundaries** | `settings`, `g` (geometry), `p` (palette) | Value-comparison refs (`sameSidebarSettings` in `useSidebarSettingsValues`, `useStablePalette` in `client/look.ts`); `g` depends only on `settings.densityPreset` and `settings.fontScale` | Recomputes only when an actual value changes |
| **2. Cold Structural `Ctx`** | Tree topology (`blocks`, `*Refs`, `agentWorkspace`, `workspaceProject`), layout flags (`compact`, `reordering`, `selectionActive`, `canDragSessions`), stable store handles & callbacks | `useMemo` in `client/nested-sidebar.tsx` | Full tree (only on structural topology or mode changes) |
| **3. Per-Key Reactive Stores** | Active row/path, descendant summaries, urgency, pending permissions, background work, worktrees, terminals, lanes, branches below, batch caps, project partitions, project index, collapse/open state (`projectOpen`, `nodeOpen`, `groupOpen`), pins (`levelPinned`, `topPinned`), selection, drag offsets, flash | Per-key bucketed `KeyedStore` (`client/keyed-store.ts`): `useKeyedStore`, `useDerivedKeyedStore`, `createKeyedStore`, `mapKeyedStoreKey` | **O(changed keys)** — only the 1–2 rows subscribed to changed keys re-render; `Ctx` stays identical |
| **4. Headless Bridges & Ref Callbacks** | 60s worktree polling (`WorktreeBridge`), 30s retitle polling (`RetitleBridge`), terminal stream (`TerminalIndexWatcher`), provider sub-agents (`useProviderSubagents`), event handlers (`toggle*`, `moveProject`, `drag*`, `markRead`, `reveal`) | Null-rendering sibling components writing directly to `MutableKeyedStore` / ref stores; zero-dep `useCallback` reading `ctxHandlersRef` | **0 renders of `NestedSidebar`** for background polling, terminal churn, and sub-agent events |

## 3. Hard Invariants

Follow these rules in every client change:

1. **Never pass raw host hook objects into `useMemo`, `Ctx`, or memoized children.** Always stabilize `useSettings()` via `sameSidebarSettings` and `theme.colors` via `useStablePalette`. Derive geometry from `settings.densityPreset`, not `settings`. Pass `getView` / `KeyedStore`s / stable callbacks to `PinnedSection`, `GeneralPlaceholder`, and rows instead of raw `view`.
2. **Never add per-key lookup closures backed by mutable state to `Ctx`.** Functions like `isProjectOpen(k)`, `isNodeOpen(k)`, `isLevelPinned(k)`, or `isTopPinned(k)` invalidate `Ctx` on every toggle. Expose a `KeyedStore` (or `useDerivedKeyedStore`) and read it with `useKeyed(store, key)`. Pass `""` when inactive so `useKeyed` registers zero listeners.
3. **Never put background polling, high-frequency streams, or per-row RPCs in `NestedSidebar` or tree rows.**
   - Isolate `useQuery` intervals and event streams in headless bridges (`WorktreeBridge`, `RetitleBridge`, `TerminalIndexWatcher`) or ref-backed per-key stores (`useProviderSubagents`). Never call `useRetitleAvailable()` inside `NestedSidebar`, `useBatchController`, or row components — read from `RetitleBridge`'s ref-backed callback instead.
   - Never call `useOwnHost()` inside row, project-header, or bridge hooks — compute `ownHost` once in `NestedSidebar` and pass `ctx.ownHost` / `ownHost`.
   - Never fire per-row `providerSubagents.list()` RPCs on mount (`useSeedSubagents` in rows causes an N+1 WebSocket storm on Paseo 0.19+); seed only active/non-done parent sessions from top-level batch/bounded sync hooks (`useSyncOwnHostSubagents`, `useSyncRemoteHostSubagents`) deduplicated per `syncEpoch`.
4. **Minimize Paseo collection & entity subscriptions and lazy-mount inactive surfaces.**
   - Pack immutable structural relations into one `useWorkspaces` and one `useAgents` query, and derive unread keys for `useMarkReadFromSet` from `agentsByStatus` instead of running a separate `useAgents` scan.
   - Use `< / >` comparator functions (`compareCreatedDesc`, `compareCreatedAsc`, `comparePinnedDesc`, `compareDisplayNameAsc`) instead of tuple `orderBy` strings.
   - Never call `useWorkspace` or `useAgent` unconditionally on rows that do not own that entity (split into conditional inner components, as in `WorkspaceRow`, `AgentRow`, `PinnedRow`, `PointerRow`, and `PointedAgentRow`).
   - Lazy-mount modals (`ArchiveModal`, `RenameModal`, `BatchArchiveModal`, `BatchBroadcastModal`) only while open, and skip mounting empty sections (`GeneralPlaceholder` once General exists, `HiddenProjects` when empty).
5. **Every expandable list must be bounded.** Both active project roots, child sub-trees, and `Inactive` groups must go through `capSessionNodes` + `SessionBatchRow`. When an explicit bulk action ("Archive all") requires all descriptors, expand via `expandGroupAll`.
6. **Cap animations and share native drivers.**
   - `StatusRing` shares one `Animated.Value` and one cached `rotate` interpolation across all running rows — never call `.interpolate()` inside render.
   - `useReveal` enforces `MAX_CONCURRENT_REVEALS` per toggle window so bulk expansions never spawn dozens of concurrent `Animated.timing` loops.
7. **Disable desktop-only interaction overhead on `compact` (mobile) and keep clicks zero-overhead.**
   - When `compact` is true: do not attach `PanResponder`, `useDragSource`, `DragItem` subscriptions/refs, `scrollEventThrottle={16}` `onScroll` handlers (use `onMomentumScrollEnd`/`onScrollEndDrag`), or pointer hover handlers (including in `PinnedRow`).
   - On desktop, measure sibling drag rects (`measureGroup`) only inside `onPanResponderGrant` once drag crosses threshold — never on pointer-down (`pressed`).
   - Route row switches through `createRowNavigationController` (`client/row-navigation.ts`): paint the optimistic active row immediately in `activeRowStore`, trigger `view.dismiss()` immediately on compact layouts, yield one animation frame so feedback paints before heavy route/workspace mounts block JS, and use Paseo's lightweight `navigation.openWorkspace` for cross-workspace switches into single-agent workspaces.
   - Keep Shift+Click `anchor` updates in a ref when outside selection mode (`shouldCommitSelectionState`), and defer full-tree `activePath` derivations with `useDeferredValue` so switching sessions never triggers synchronous full-tree recomputation on the navigation frame.

## 4. Verification Checklist

Before merging any client change:

- Run `npm run typecheck && npm run typecheck:tests && npm test`.
- Verify `tests/sidebar-optimizations.test.ts` (Sections 9, 10, and 11) and `tests/running-items.test.ts` pass without loosening invariants.
- For any new field added to `Ctx`, confirm which tier it belongs to: if it changes per-row or more often than tree topology, it must be a `KeyedStore` or a stable ref-backed callback.

## 5. Session views

- `useTreeData` builds the complete forest. `useSessionStatus` groups agent snapshots using
  `shared/session-status.ts`. Only closed sessions include the activity time in their group key.
  Display buckets drive filter matches. Lifecycle flags independently block unsafe archive actions.
  A tab can update labels and initialize a provider without starting a turn. The previous committed
  status map preserves closed membership across that transition for the mounted sidebar. The original
  activity time controls sorting only. Loaded history and its ancestors cannot be group-archived.
- Background work has two independent properties. Presence in `backgroundWorkMap` protects
  a cached task from archive. Its boolean value controls whether its host can be subscribed to.
  A host can disappear between React render and effect setup. Handle that race at the SDK
  call for each host so healthy hosts continue delivering events.
- Focus projects a branch from the sorted forest before hiding pinned roots or applying search.
  Each frame keeps local fold overrides and the previous filter, page limits and scroll offset.
  Pin changes still persist. The full forest owns manual order cleanup, even while focused.
- `useSessionVisibility` partitions closed branches before pagination and provides the same
  visible order to selection. Search and disabling `groupClosedSessions` bypass this partition. `closed-archive.tsx` resolves
  the chosen agent references without mounting hidden rows and rechecks branch membership and
  eligibility before each archive. The dialog never targets a workspace.
- `useSidebarNavigation` owns optimistic highlights. `useSidebarSelection` owns selection,
  descriptors and batch actions. `useSidebarDrag` writes directly to the drag item store.
  `renderSessionContent` and `SessionCapsule` are shared by real rows and the settings preview.

See [list sizing and virtualization](sidebar-benchmark.md) for the benchmark and its limits.

## 6. Pinned groups and capsule details

- `shared/pin-layout.ts` projects saved member keys onto the complete tree. Agent ref keys
  are host-scoped. Legacy workspace pins have a separate `ws:` prefix. Missing hosts leave
  their keys in storage. Each group's activity counts a shared descendant once. Manual group
  and member ordering uses separate drag targets and never writes project or sibling order.
- `sidebar.state.change` applies gestures to the latest daemon state. The client serializes
  its pending gestures and reapplies them after each acknowledgement. The older whole-state
  RPC preserves group definitions when the payload omits them.
- Capsule details subscribe to descendant status keys only while open. The existing agent
  directory subscription keeps start times, wait counts and recognized failure categories
  in a keyed store. Elapsed timers belong to the current detail page. The desktop popover
  uses the browser top layer to retain React handlers outside the clipped sidebar. Compact
  layouts and browsers without that facility use a long-press sheet.
