# Changelog

All notable changes to this project are recorded here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and versions follow
[Semantic Versioning](https://semver.org/). Before 1.0, bug fixes go in a patch release (0.1.x), and new
features or behavior changes go in a minor release (0.2.0).

## [Unreleased]

## [0.23.0] - 2026-12-31

### Added

- Cap project lists (`maxVisibleProjects`, default `5`, configurable in **Sort and display** and Settings, or **Off**) with per-host paging when grouped by host. Pinned projects, the active workspace's project, and projects with running, waiting, failed, or unread activity stay visible; remaining projects fold into **N more** with anti-orphan batching across every expansion and preserved manual-order slots during drag (#64).
- Add **Hide background-only projects** (on by default) to hide projects whose workspaces all run in the background while keeping foreground indexes stable across background churn and preserving manual-order slots (#60, #64).
- Add **Remove empty projects (N)…** in **Sort and display** to bulk-remove own-host projects that have strictly zero workspaces (foreground, background, archiving, or linked worktree activity), skipping General, pinned, and hidden projects, with a confirmation list, fresh pre-removal re-checks, chunked execution, and disk files kept untouched (#65).

### Changed

- Keep empty projects as a single compact header row with the `+` button instead of expanding a redundant **Start new chat** row, fold arrow, or guide rail (#64).

## [0.22.1] - 2026-12-27

### Fixed

- Connect over Unix sockets and Windows named pipes using `net.connect` (`createConnection`) so `ownerEndpoint` works with `ws://localhost/ws`.

## [0.22.0] - 2026-12-27

### Added

- Add **Keep running sessions visible when collapsed** (off by default) to keep rows with running turns or input/permission requests visible inside folded projects, tucking them back away once work finishes. Wait-only rows (such as scheduled heartbeats) stay folded (#36).
- Pin projects above the others and unify reordering into one order editor with **Reorder…** and **Move up** / **Move down** on every band (#1089).
- Display project-less workspaces on Paseo 0.22 (#54).
- Allow hiding open panels while keeping terminal sub-rows, heartbeat fold state, and archive protection (#55).
- Nest same-project dispatches under their initiator by default (toggleable) and keep each workspace in a single location in the sidebar.

### Changed

- Show the workspace main chat's own status outside the workspace capsule.
- Move **Copy reference** to the primary level of workspace and conversation context menus.

### Removed

- Remove Live Browser status checks, archive warnings, and dedicated panel handling.

### Fixed

- Connect to the local Paseo daemon via `ownerEndpoint` on Paseo 0.22+ instead of failing with `Password required` on TCP `listen`.
- Identify General projects per host, unify remote UNC path matching, and keep the first-chat entry under same-prefix directories (#58).
- Fix pinned-branch highlighting, nested chat counts, and workspace capsule details.

## [0.21.1] - 2026-12-21

### Changed

- The overview no longer carries the note on switching from Atrium.

### Fixed

- Load the sidebar on Paseo 0.22 when a workspace has no project (#49).
- Show running, input-waiting and failed chats from workspaces dispatched into another project in the dispatching workspace's capsule and details, and keep that workspace out of **Inactive** while they last. Totals, filters and unread stay with the target's project (#45).

## [0.21.0] - 2026-12-20

### Changed

- Animate folding: every fold arrow turns between right and down, and rows revealed by an unfold slide down a few pixels as they fade in. Collapsing stays instant, and the system's reduced-motion setting turns both off (#41).

### Fixed

- Show the same status marks, task counts and rows for a workspace or chat in the pinned section and under its project. **N more**, **Closed**, running work and **Open panels** now fold and page together in both places, and folds saved for a pinned copy carry over (#37).
- Keep rows at the same width when the list grows long enough to scroll. On web and desktop the sidebar now draws a thin scrollbar over its right margin instead of letting the browser's scrollbar take width from the rows (#39).

## [0.20.1] - 2026-12-18

### Fixed

- Sort independent chats in a workspace by each branch’s activity when **Last activity** is selected. The workspace title keeps opening the same chat (#29).
- Dismiss an archive confirmation when its target changes. Show the chat name alongside a different workspace name when confirming an archive of a single-chat row (#29).

## [0.20.0] - 2026-12-18

### Added

- Open a workspace’s main chat from its title, choose another main chat or return to the previous view.
- Switch between open panels from the tree. Files have type-specific icons and duplicate filenames show their directories. Selecting a panel keeps the list open and preserves the page.
- Fold hosts independently, combine filters in a pinnable panel and show optional activity times. Reorder projects and conversations separately with a preview before saving.
- Inspect scheduled tasks alongside alerts and progress. Follow cross-workspace shortcuts with the destination provider, project and activity visible.
- Return to a recently visited workspace after archiving and undo workspace archives on supported hosts.

### Changed

- Group conversations by workspace. A main chat normally shares the workspace title. Cross-workspace tasks remain in their own projects and appear as shortcuts in the source tree.
- Pin workspaces to the sidebar, their project or both. Pin individual chats within their workspace. Existing top-level chat pins resolve to their workspace and duplicates merge.
- Check open panels and browser activity before batch archiving inactive workspaces. Closed-group archive skips shortcuts.
- Reuse sidebar indexes, refresh worktree badges when turns finish and keep log polling separate from task rendering.

### Fixed

- Keep running and failed task counts visible on a folded workspace title when it also represents the main chat.
- Keep quiet workspaces and finished shortcuts in their groups while you read them. Group archive skips the workspace or branch you are viewing.
- Keep workspace shortcuts usable in a focused branch and align provider icons, activity marks and project names at different text sizes.
- Preserve the selected main chat when resuming a session changes its timestamp.

## [0.19.0] - 2026-12-17

### Added

- Mark a completed workspace as unread on the plugin host. Paseo selects its most recently
  updated eligible root session (#24).
- Turn off **Group closed child sessions** to show closed children in the regular list with
  the same row limit. Grouping stays on by default (#25).

### Changed

- Pause polling and animations when Paseo reports a hidden sidebar or background work panel
  (getpaseo/paseo#11457). Older hosts keep their existing behavior.
- Resume background work panels after a host reconnects, even when the task count is unchanged (#26).

## [0.18.3] - 2026-12-17

### Fixed

- Keep the sidebar usable when a host disconnects while a filter hides a running session.
  Background tasks stay protected from group archive. Live subscriptions resume on reconnect (#26).

## [0.18.2] - 2026-12-14

### Fixed

- Keep a closed child in its group when opening its tab starts the provider just to load history.
  A new turn moves it back to the regular list. Loaded branches stay out of group archive (#19).

## [0.18.1] - 2026-12-14

### Fixed

- Opening history keeps a closed session and its ancestors in place. Group archive skips the
  branch being viewed. Closed titles now match the muted group heading (#19).

## [0.18.0] - 2026-12-14

Requires Paseo 0.21.0 or later. Upgrade Paseo before installing this release.

### Added

- Open workspace terminals and scripts from individual child rows. The count capsule folds them
  with the branch. The compact count chip remains available in settings (#9).
- Open Tree Sidebar settings from the sort menu or Command Center.
- Inspect the tasks in a count capsule on hover or long-press and jump to a session or running
  task. Session time and failure details use the existing host directory subscription (#15).
- Create named groups in the pinned section. Fold, rename or reorder groups, move pins between
  them and see activity across their branches. Removing a group keeps its pins (#15).
- Focus a session and its descendants, search that branch and create a child from the focus bar.
  Back restores each level's folds, filter, batch limits and scroll offset (#13).
- Group closed child branches separately with an optional, confirmed archive by last activity.
  Titles in the Closed group use muted text until hovered or selected. A running or protected
  descendant keeps its branch visible (#13).

### Changed

- Filters and session marks share status rules and icons. A turn awaiting approval appears in
  the input filter and still blocks archival. The settings preview uses the live layout and capsule.
- Separate tree data, status, visibility, selection, navigation and drag handling. Drag frames
  update only the affected row keys. See [list sizing measurements](docs/sidebar-benchmark.md).
- Session marks show the agent's own activity even when folded. A gray hourglass indicates pending
  finish notifications or active background work. The count capsule shows a smaller hollow spinner
  for work below the row and keeps input requests visible first (#10).
- The sidebar follows Paseo's interface font size and uses native project icons. Pins now sit
  beside the branch connector on the left.

### Fixed

- Hovering a sub-agent at small font sizes keeps adjacent rows in place. Background tasks
  reserve room for both the split and stop buttons (#17).
- The pin button returns to its normal state when the pointer leaves.

## [0.17.1] - 2026-12-10

### Fixed

- Windows: Git lookups no longer open a console window (`windowsHide`), and a Git process that has
  already exited is no longer reported as timed out while its pipes drain.
- Windows: worktree lookups allow 20s instead of 2s, because Git for Windows startup can take
  several seconds when many lookups run at once; other platforms keep 2s.
- Windows: saving sidebar state and project order retries a briefly locked file (`EPERM`, `EACCES`,
  `EBUSY`) instead of failing, and removes the temporary file when the save still fails.
- The test suite runs on Windows (native paths, junctions instead of file symlinks, Git fixtures
  without `sh`).

## [0.17.0] - 2026-12-09

### Added

- Inline sidebar search, filter, and sort bar at the top of the tree:
  - Keyword search across session titles, workspace names, project names/paths, git branches, and
    provider identifiers, keeping ancestor chains visible while dimming non-matching ancestor rows
    (`filterDimmed`) and temporarily expanding matching folded branches without mutating saved
    collapse state.
  - Multi-select status filters (running, waiting for input, unread, failed), provider filters, and
    multi-host filters, with a compact active filter strip, match count, and one-click clear.
  - Project sorting (`projectSortMode`: `manual`, `last_prompt`, `last_activity`) alongside session
    sorting, plus quick "Collapse all / Expand all projects" and "Reorder projects" actions in the
    sort popover (native sheet on mobile).
  - Global `focus-search` Paseo Action (`Mod+Shift+F`, also available in the Command Center) that
    focuses the search input.
- Dedicated **Search Bar** settings section: show/hide toggle (`showSearchBar`), rounded vs. pill
  shape (`searchBarShape`), standard vs. Liquid Glass surface (`searchBarSurface`), and a live
  shortcut badge, all reflected in `LivePreview`.
- Independent **Text Size** (`fontScale`: Small `0.85x`, Standard `1.0x`, Large `1.2x`) setting
  scaling titles, metadata, row heights, and preview proportionally across the tree.

### Improved

- Modernized the plugin settings screen by replacing dropdowns with `SegmentedControl` (including
  theme swatch previews for `selectionStyle`), adding `[2, 4, 6, 8]` quick presets for
  `maxRunningRows`, and tightening hint copy across English, Simplified Chinese, and Korean.
- Kept search index subscriptions strictly lazy (`where: NEVER` when idle and unfocused), warmed up
  the index on focus, batched filtered rendering (`FILTER_BATCH_CAP = 25`), and wrapped filter
  commits in React transitions so normal scrolling incurs zero extra overhead.
- Unified search-bar appearance across idle, focused, and active states in both light and dark
  modes, keeping the bar visually integrated with Paseo's sidebar rail.

### Fixed

- Decoupled search input state from parent `startTransition` filter commits (`clearToken` +
  functional `onCommitQuery`) to eliminate dropped or rolled-back characters during rapid typing.
- Added a 240 ms trailing idle debounce, Web IME composition guards (`onCompositionStart` /
  `onCompositionEnd`), immediate `Enter` submit, and `Esc` clear-and-blur handling.

## [0.16.0] - 2026-12-09

### Added

- Built-in provider marks for Hermes (contributed by @patagate86 in `paseo-tree-sidebar#5`) and
  other common Paseo native, bundled-plugin, and ACP providers (OpenCode, Pi, Oh My Pi, GitHub
  Copilot, Kiro, MiniMax, fx, Goose, Hoplite, Muse, Gemini, Cursor, Cline, Kimi, Qwen, GLM/Z.ai,
  Grok, Amp, Kilo, Auggie, Devin, Factory Droid, Mistral Vibe, Junie, Trae, Codebuddy, and Qoder),
  with compound-prefix alias matching (such as `github-copilot-cli` and `hermes-local`).
- Automatic fallback to Paseo 0.20's native `ProviderIcon` (with `hostId`) for any additional ACP
  catalog or third-party plugin provider not in the built-in table, retaining the generic `Bot`
  fallback on older hosts.

### Improved

- Adopted Paseo 0.20 background-work panel `params` (`itemId`), per-item tab `identity`, `minWidth`
  (320px), and dynamic tab titles via `tab.setTitle`, with backward-compatible retry/fallback on
  older Paseo 0.16–0.19 hosts.
- Polished 6 Korean strings in `client/sidebar/ext-strings.ts` for terminology and descriptive-hint
  consistency (contributed by @morra1026 in `paseo-tree-sidebar#7`).

## [0.15.0] - 2026-12-08

### Added

- Korean translations for the sidebar, plugin settings, General chat, and listing description
  (contributed by @morra1026 in `paseo-tree-sidebar#3`, synced with the `0.14.x` settings and
  session folding keys).
- Expanded locale parity and quality tests to cover `ext-strings.ts`, formal Korean sentence
  endings, and Windows path handling in `tests/client-korean-literals.test.ts`.

## [0.14.3] - 2026-12-08

### Improved

- Made sidebar session switching respond immediately on the first frame: clicking a session row now
  updates `activeRowStore` optimistically (`O(2)` rows, zero `NestedSidebar` renders), starts the
  mobile drawer close animation via `dismiss()` immediately on compact layouts, and yields one
  animation frame before route navigation (coalescing rapid taps).
- Switched cross-workspace navigation into single-agent workspaces from `openAgent` to Paseo's
  lightweight `openWorkspace` path (matching Paseo's native sidebar), reserving `openAgent` for
  multi-agent workspaces, sub-agent/agent rows, and intra-workspace focus changes.
- Eliminated a synchronous `NestedSidebar` re-render on every plain row click by keeping the
  Shift+Click selection `anchor` in a ref when outside multi-select mode (`shouldCommitSelectionState`).
- Deferred full-tree `activePath`, `projectPartitionsMap`, `groupCapsMap`, and `visibleRowKeys`
  recomputations with `useDeferredValue`, and moved desktop sibling layout measurement
  (`measureGroup`) from pointer-down to `onPanResponderGrant` so plain clicks do zero
  `measureInWindow` reflows.

## [0.14.2] - 2026-12-08

### Fixed

- Eliminated the Paseo 0.19+ per-row `providerSubagents.list()` WebSocket RPC storm on mount and
  expansion by removing per-row `useSeedSubagents` calls in `useRunning` and seeding only active or
  non-done remote-host parents through a bounded, `syncEpoch`-deduplicated `useSyncRemoteHostSubagents`
  hook (while own-host parents continue to batch-seed through `useSyncOwnHostSubagents`).
- Removed remaining 30s `useRetitleAvailable()` polling inside `useBatchController` and `PinnedRow`
  by reusing `RetitleBridge`'s ref-backed callback.
- Eliminated 100+ redundant per-row/per-project `useOwnHost()` (`useHosts` + `useQuery`) observers
  by passing `ctx.ownHost` directly into `useAgentRename`, `useCarrierRename`, `useDeleteProject`,
  and `useWorktreesFromCwds`.
- Lazy-mounted `BatchArchiveModal`, `BatchBroadcastModal`, `GeneralPlaceholder` (omitted once the
  General project exists), and `HiddenProjects` (omitted when empty).
- Stabilized `PinnedSection` and `PinnedRow` by removing raw `view` props, skipping `useAgents` when
  `topPins` is empty, skipping `useAgent` on workspace-only pinned rows, and disabling pointer hover
  handlers on compact layouts.
- Replaced project `orderBy: ["displayName", "asc"]` (`localeCompare`) with `compareDisplayNameAsc`,
  reused `agentsByStatus` unread flags in `useMarkReadFromSet` to eliminate a separate full
  `useAgents` scan, and split `PointerRow` / `PointedAgentRow` to skip empty entity subscriptions.

## [0.14.1] - 2026-12-08

### Fixed

- Fixed mobile UI-thread freezes by stabilizing Paseo host hook objects (`useSettings` and
  `theme.colors`) by value, deriving layout geometry solely from `densityPreset`, upgrading
  `KeyedStore` to per-key listener buckets, and moving collapse, pin, partition and index state into
  `KeyedStore` with stable ref-backed callbacks so `Ctx` stays cold and `React.memo` holds across
  the tree.
- Isolated 60s worktree polling (`WorktreeBridge`), 30s retitle polling (`RetitleBridge`), terminal
  index updates (`TerminalIndexWatcher`) and provider sub-agent streams (`useProviderSubagents`) out
  of `NestedSidebar` React state so hidden mobile drawers do not churn the JS thread.
- Consolidated structural workspace/agent queries, replaced ISO timestamp `localeCompare` sorting
  with `< / >` comparators, skipped unconditional `useAgent`/`useWorkspace` subscriptions on rows
  that do not own those entities, capped `Inactive` groups with batch expansion (auto-expanding on
  "Archive all"), bounded concurrent reveal animations (`MAX_CONCURRENT_REVEALS`), shared a single
  `StatusRing` rotate interpolation, and disabled desktop drag/hover/60fps `onScroll` work in
  compact (mobile) layouts.

### Changed

- Documented client rendering boundaries and performance invariants in
  `docs/architecture-performance.md` and `AGENTS.md`.

## [0.14.0] - 2026-12-07

### Added

- Per-group session folding threshold (`Sessions shown per group`, default `5`, configurable `0–20`
  or Off): each project and expanded parent session caps visible rows and folds overflow into an
  `"N more"` row with hidden unread/waiting/failed counts, batch expansion, and one-click `"Show
  less"`. Active, running, waiting, failed and level-pinned rows always stay visible (level-pinned
  rows do not count toward the quota), and a single extra row shows directly instead of folding into
  `"1 more"`.

### Changed

- Stabilized the shared sidebar render context by moving active-row, active-path, focused-subagent,
  group-cap, background-work, pending-permission and drag state into keyed subscriptions
  (`KeyedStore`), sharing one reduced-motion listener across the tree, skipping `Animated.View` on
  resting rows, and lazy-mounting archive/rename dialogs only while open.
- Reorganized the Tree Sidebar settings screen into focused sections (Appearance & Highlight,
  Sections & Pinning, Sorting & Folding, Running Work, Hover Buttons, Reset), added optimistic
  coalesced saving with debounced numeric steppers and quick presets, hid inactive dependent rows,
  disabled Worktree badge with an explanatory hint in Minimal layout, replaced the six hover-action
  switches with a compact icon chip grid, added a customized-settings counter and Reset confirmation
  dialog, made the live preview collapsible on narrow viewports, and synced the preview with
  `pinnedLeaveProject`, `maxRunningRows`, `maxVisibleSessions` and `olderAfterDays`.

## [0.13.0] - 2026-12-04

### Added

- Provider sub-agent rows on this plugin's host now open their own `paseo/subagent` tab on Paseo
  0.19+ (with an Open in side pane button/menu action, active-row highlight while focused, and
  initial seeding on load and reconnect via the local daemon connection).
- Background task (`shell`, `monitor`, `heartbeat`) rows on this plugin's host now open a custom
  `tree-sidebar/background-work` tab (and Open in side pane on Paseo 0.19+), streaming live
  `.output` logs for Claude Code shells/monitors, showing prompt, cadence and run history for
  heartbeats, retaining finished task details and exit output after completion (with per-pill
  dismiss), and highlighting the active row in the sidebar; hover cards and remote-host popovers
  still show full command text, live elapsed runtime, Copy command and Stop controls.
- Sub-agent rows that own their own git worktree workspace now offer Clean up worktree in their
  menu and report worktree / uncommitted-change risks in batch archive.
- On compact and touch layouts (which have no hover card), long-pressing a row shows its project,
  branch, folder, diff and open terminals at the top of the action sheet.
- Sessions listed under a cross-project pointer row now have a menu (jump to parent session, mark
  as read, copy path, copy reference) and a hover details card.

### Changed

- Renaming an agent, following Custom Title updates and Remove from Paseo now share the plugin's
  existing local daemon connection instead of spawning `paseo` CLI subprocesses.
- Worktree branch badges refresh promptly when switching active sessions or when an agent turn on
  this host finishes, instead of waiting for the 60-second poll.
- Selection, jump highlights, terminal counts and worktree badges subscribe per row so changes no
  longer re-render the entire tree, and archived parent session order entries are pruned.

### Fixed

- Parallel provider sub-agents now name each row by its task description rather than repeating the
  agent type (`Explore`), and a sub-agent that fails while viewing its parent session stays visible
  until dismissed or until leaving and returning.
- Hovering a sub-agent row waiting on permission keeps its waiting mark visible beside the hover
  buttons, and matches workspace rows' pin and worktree icon order.
- Hover details cards now update live while open when child elements change (such as ticking runtime
  counters or refreshed branch/diff badges).

## [0.12.0] - 2026-12-03

### Added

- Row layout setting (Layout & Density), three choices:
  - Minimal, the new default: a session row shows only its title, pins, status and capsule.
    Resting the pointer on a row opens a card beside the sidebar with the full title, branch,
    folder, exact diff and terminals. Worktrees still show as the colored bar on the left. Phones
    and tablets have no hover; there the card does not open.
  - Single line: everything beside the title, as before.
  - Two lines: the branch (or project) and a shortened diff such as +575k −273k go in a quiet
    grey line under the title, with no boxes. Only rows that have them get the second line.

### Fixed

- A large diff count no longer wraps inside the row.

## [0.11.1] - 2026-12-02

### Removed

- Next unread, added in 0.11.0: the row at the top of the tree, its Command Center item and its
  hand-off screen.

## [0.11.0] - 2026-12-02

### Added

- Mark as read in a row's menu clears the unread mark of the row and every session below it; a
  project's menu clears the whole project. It covers sessions on this plugin's host and does not
  start closed sessions.
- Next unread at the top of the tree, shown while something waits on you, opens the session that
  needs you most (questions, then failures, then finished turns; the one waiting longest first).
  The same command is in the Command Center where the app lists plugin commands.
- Rows revealed by opening a row, project or group fade in. Reduced motion turns it off.
- The Inactive group has an archive button (on hover, or its right-click / long-press menu) that
  selects every row in the group and opens the batch archive dialog. Running rows are skipped;
  cancelling clears the selection.

### Changed

- Running marks turn on one shared animation instead of one per row, and hold still under
  reduced motion.
- The README is shorter; the full description stays in OVERVIEW.md.
- A sub-agent that finished no longer shows as unread, on its own row, its workspace row or a
  folded project header: the agent that started it takes the result. Failed, waiting and running
  sub-agents still show, and a top-level session that finished is still unread.

## [0.10.1] - 2026-11-29

### Changed

- The plugin name is "Tree Sidebar" in every language: the Chinese listing, settings screen and
  overview no longer use a translated name. The description is still translated.

## [0.10.0] - 2026-11-28

### Removed

- Interface languages other than English and Simplified Chinese (Korean, Japanese, Spanish, French, Portuguese, Russian, Arabic). Those app languages now show English.
- The eight spacing and font-size settings: spacing comes from the density preset (compact, standard, relaxed). A saved "custom" density reads as compact.
- Panes: the Panes screen, its sidebar entry and Command Center items, "Open in panes" in hover buttons and menus, and dragging a session out of the sidebar. Paseo's own split panes cover side-by-side chats. A saved hover-button choice that named "panes" keeps the rest of its buttons.

### Changed

- General is a project in the tree instead of a separate section pinned at the bottom: its chats use the same rows as everywhere else (capsule, nested sessions, context menu, rename, both pins, hover buttons, multi-select), and it scrolls with the tree. It sits last until you move it, and offers no "Remove from Paseo". Its chats with no activity for 7 days fold into its Inactive group; empty chat workspaces are not listed. Before the first chat, a General header starts one.
- One Inactive group at the end of each project replaces the Idle workspaces group: it holds the empty workspaces, and sessions quiet for 1 to 60 days (default 7) in General only (default), every project, or none. A row counts as inactive only when neither its own session nor any below it was active in that time. A group someone opened stays open.
- The settings preview shows more of the tree and follows the settings: the pinned section, host headers, the capsule (busy, and amber when folded over a session waiting for you), status marks, both pins, running work, a hovered row with the chosen hover buttons, and the Inactive group.
- A "Show General" setting (on by default). Off: General is not shown and `~/.paseo-chat` is not created; chats already there stay and are in Paseo's history.
- The settings screen has two columns on a wide window: the settings scroll on the left while the preview stays in view on the right. Narrow windows keep one column with the preview first.
- The branch line under a parent row ("● feat/x 2 · ● main 1 · +2") shows only while the row is collapsed. Expanded, the nested rows already carry their own badges and color bars.
- With "Show General" off, the Inactive setting no longer offers "General only"; a saved "General only" shows and acts as Off, since General is not on screen.
- New listing images, made from sample data: a before/after of Paseo's default sidebar and Tree Sidebar with one agent fanning work out to several worktrees, the tree with its parts labeled, and the two-column settings screen. They replace the three older images, which still showed General as a section at the bottom.

## [0.9.0] - 2026-11-28

### Removed

- Usage cards for additional Claude and Codex accounts, and the `/mcp` and `/plugins` toolbox (with its Command Center items). Both came from Atrium and have nothing to do with the sidebar. Tree Sidebar no longer reads account credentials or session logs, calls Anthropic's usage endpoint, reads the macOS Keychain, or runs the `claude`, `codex` and `agy` CLIs. It now makes no network requests of its own. Panes and General chats stay.

## [0.8.2] - 2026-11-28

### Fixed

- "Pin to top" no longer disappears when the app reloads (#36). The pins were saved in agent metadata, which the app did not always send back after a reload; they now live in the sidebar state with the level pins. Pins saved by earlier versions move there once, on the first load, and are removed from the agents.

## [0.8.1] - 2026-11-28

### Changed

- One capsule per row with one fold: it counts nested sessions and the agent's own running work (provider sub-agents, shells, monitors, heartbeats) as one set, "● busy / total". Waiting heartbeats count as idle. It is quieter: no border, no state bar, a tinted background only when something below waits or failed.
- Two kinds of pin. "Pin within this level" puts a row first among its siblings (any depth, every sort mode; oldest pin first, or your order in manual sorting) and shows a grey pin. "Pin to top" puts it in the pinned section with a pin in the accent color; a project's top row pinned this way leaves the project (setting "Pinned rows leave their project", on by default), while nested rows stay under their parent.
- Hover buttons are configurable under Settings → Hover buttons: pin within this level, open in panes, rename, AI rename, copy reference, copy path and archive (default: level pin, panes, rename, archive). On hover a row's pins join the buttons and unpin on press.
- A row without nested sessions folds its running work too, from its capsule. It starts open while a shell, monitor or sub-agent works, and folded when it only holds heartbeats. Heartbeats between runs no longer spin.

### Documentation

- New listing images for the capsule and the two kinds of pin. The README no longer describes the removed Paseo plugin manager or its catalog request, and has a short FAQ.

## [0.8.0] - 2026-11-28

### Changed

- Rows keep their provider's logo; folding moved to the capsule on the right, which now reads "● running / total" with a thin bar of its sessions' states. The "running nested sessions" line is gone, and the branch line lists the two busiest branches and "+N".
- The pinned section draws the tree's own rows: a pinned row shows its capsule and nested sessions and folds independently of its copy in the project.
- The in-session background task capsule uses a layers icon.
- Once you have ordered projects, a new project joins at the end instead of the top.

### Performance

- Status changes and provider sub-agent updates no longer re-render every row: rows read their own summary and sub-agents from keyed stores, and unchanged summaries keep their objects.

## [0.7.2] - 2026-11-28

### Fixed

- The Simplified Chinese overview matches the English one again; it no longer describes the Paseo plugin manager that moved to Paseo's Settings → Plugins. Both overviews say Atrium and Tree Sidebar cannot be enabled together.

## [0.7.1] - 2026-11-28

### Changed

- README says Atrium and Tree Sidebar cannot be enabled together, and how to switch. RELEASING describes publishing to the public repository and the registry.

## [0.7.0] - 2026-11-28

### Renamed

- New icon and listing images; the Atrium artwork is gone. Published from `github.com/NightWatcher314/paseo-tree-sidebar`.

- Atrium is now **Tree Sidebar** (plugin id `tree-sidebar`), maintained separately from Mr-DooSun/atrium. Its files move to `$PASEO_HOME/tree-sidebar/`; project order and folded rows saved under `atrium/` (or the older `nested-agents/`) are copied over on first run and the old files are left in place. Pins (agent metadata), open panes and folded rows (browser storage) saved under `atrium.*` keys move to `tree-sidebar.*` keys the first time they are read, and the old keys are removed. To switch, install `tree-sidebar`, choose it under Settings → Sidebar → Sidebar view, then remove `atrium`.

### Added

- Lineage-first tree: sub-agents stay under the agent that started them across projects as well as worktrees. The project they run in gets a pointer row; pressing it jumps to the root row and highlights it, and its chevron lists the sessions.
- Idle workspaces: empty workspaces no agent claims fold into a group at the end of their project, which remembers whether it is open.
- Rows count their workspace's open terminals and scripts; press a count to open one.
- Remove from Paseo in a project's menu (projects on this plugin's host): after a confirmation that counts running sessions, the project's sessions are archived, its terminals close and Paseo forgets the project. Files stay. Hide stays as the sidebar-only option.
- A pointer row reads "1 in acme-web · …" instead of the ungrammatical "1 sessions in …".
- When Custom Title writes an AI title to a workspace, the agent its row stands for takes the same name, so Paseo's tabs match the sidebar.
- Session rows list what the session is running under them: provider sub-agents and workflows (Claude Code Agent/Task/Workflow, Codex sub-threads) and background work (shells, monitors, heartbeats). Rows appear while the work runs and disappear when it ends. A failed sub-agent stays, in red, until you open its session. Background shells can be stopped from the row's hover button or right-click menu. A folded row shows a running count instead, red when a sub-agent failed. Settings → Tree Sidebar adds "Show running background work and sub-agents" (on by default) and the number of running rows per session (extra items fold into one "N more running" row).
- Known limit: Paseo does not yet let plugins list provider sub-agents, so a sub-agent that started before the sidebar loaded appears at its next status change. `docs/upstream-provider-subagents-pr.md` drafts the Paseo change that removes this limit; Tree Sidebar uses it automatically once available.

### Changed

- A workspace row stands for its first agent; other top-level agents in the workspace get their own rows, and each row shows one title. Rename sets the workspace title and the agent's name; pin pins the agent. Archiving an agent row no longer removes its workspace; "Clean up worktree" does that, after asking.
- Renaming an agent on another host is unavailable (the plugin renames through its own host's CLI); for such a workspace row only the workspace title changes.
- Terminal counts no longer re-render the whole sidebar, and a host whose terminal list fails no longer breaks the sidebar.
- AI Rename appears only when a title plugin can answer it. On this daemon's sessions, the row menu, the rename dialog and the multi-select bar offer it only while Paseo plugins are on and Custom Title (`paseo-custom-title`) is enabled; sessions on other hosts still offer it, since Tree Sidebar cannot read their configuration. After a press Tree Sidebar waits up to 8 seconds for the title plugin to pick the request up and says "No title plugin answered" instead of claiming success when nothing did.

## [0.6.0] - 2026-11-23

### Added

- A listing image of the usage cards for additional accounts (`assets/listing-05-usage.jpg`), made from sample data.
- "Hide from sidebar" replaces "Remove from sidebar": the current sidebar daemon saves visibility for projects on any host alongside sidebar order, keyed by project host and ID, and "Hidden projects" at the bottom shows a project again. Paseo projects, workspaces, sessions and files stay intact.
- Paseo's own sidebar can show Atrium's worktree badge too (Show menu > Worktree (Atrium)).
- Panes show who sent an instruction to a sub-agent ("From <name>"), the project and workspace under the pane title, and a banner with "Answer in Paseo" while the agent waits for permission.

### Changed

- A worktree's color bar runs unbroken through consecutive rows in the same checkout, so a run reads as one line instead of dashes. Runs follow the rows as drawn: a row after a parent's last child continues that child, and a collapsed row's hidden children do not count. The full badge shows on the first row of each run; a row in another checkout between two rows breaks the run, and the next one shows the badge again.
- A parent row can list the branches its nested sessions work on, under its title, led by an arrow and their count so it never reads as the row's own branch: `5 nested: feat/x` when collapsed, `3 nested: feat/x 2 · main 1` when they span several branches. An expanded row whose nested sessions are all on one branch shows nothing, since their badge and color bar already say it. Branches are in each worktree's color, most used first, collapsed sessions included.
- Panes send every message through the guarded `chat.send`: an archived or vanished session's pane keeps its history, shows its state, and takes no input; a host the server can't confirm gets a notice with "Open in Paseo" instead of a send. Sends keep steer behavior; attachments and interrupts are refused with an explicit error instead of dropping data or interrupting a turn.
- Folded projects, sub-trees and General stay folded across reloads (web, Electron).
- A workspace with no name of its own and one agent is named after that agent, so several workspaces on one branch no longer all read `main`.

### Fixed

- Claude Code messages in the toolbox (missing profile, timeouts, scope and marketplace warnings, sign-in status and MCP sign-in steps) were always shown in Korean. The Claude adapter now sends English like the other adapters, and the app shows them in its own language.
- The Simplified Chinese toolbox used two words for "agent". It now uses one.
- Compact layouts can rename workspaces from the long-press menu, and the empty panes screen explains the long press; compact web panes snap to a pane.
- Archive confirmations put each consequence on its own line, no longer claim shared or externally added worktrees are deleted, and always warn about unpushed changes; a toast says where an archived session went.
- Toolbox: refused source installs say why in the app's language and keep what was typed; MCP names are checked before the preview; MCP confirmations show the entry and what an add writes; the project line shows only where scopes apply.
- Accessibility labels for rows, folding and status marks are translated, and Arabic row text stays beside its icon.
- Pane move arrows are disabled when the family can't move; a workspace with no agent says why it can't open in panes.
- Additional usage cards retain full profile names in account labels and error attribution, show a Profile detail, and use distinct “Claude profiles” / “Codex profiles” source headings so they follow each provider's default card in native default order. Usage failures give concise login or retry steps. Server usage APIs expose no client locale, so these messages use English; per-account card titles and status-based ordering remain controlled by Paseo, and saved user order takes precedence.
- Usage reports include quota window lengths and original observation times, including cached Claude readings and Codex logs past reset, on Paseo 0.17.1 while retaining 0.16.1 support. Default and extra logins with the same known quota identity, and profile path aliases, no longer produce duplicate cards. Unknown identities remain separate rather than merging by email; Codex logins without a user claim stay separate even when they share a team account ID.

### Removed

- Atrium no longer manages Paseo plugins. The `/plugins` Paseo tab points to Settings > Plugins on the host, and the toolbox no longer fetches the Paseo plugin registry or runs Paseo plugin discovery, installation, updates or lifecycle commands. Claude Code, Codex and Antigravity tabs keep their profile, validation and preview behavior.
- Atrium no longer deletes Paseo projects. Removing a project from Paseo is done from Paseo's own sidebar; Atrium only hides it (see Added).

## [0.5.0] - 2026-11-22

### Changed

- A worktree badge shows in full once per run of sessions in the same checkout. A row whose parent or the sibling just above it works in the same worktree and branch shows only the badge's icon, in the worktree's color, on its title line. Before, five sub-agents started in one worktree repeated the same badge five times. A row with no badge or icon still means the main checkout on its default branch.

## [0.4.0] - 2026-11-21

### Changed

- With more than one host connected, the Atrium sidebar is split into a section per host, each headed by the host's name, so every project and session sits under the host it runs on. Projects move and drag within their host's section. The host name beside each project header, added in 0.3.2, is replaced by the section headers. With a single host nothing changes.

## [0.3.2] - 2026-11-21

### Fixed

- With more than one host connected, a folder open on two hosts showed as two project blocks with the same name. Each project header now shows its host's name next to the project name, and the menu and remove dialog name the host too. With a single host nothing changes.
- Two hosts' projects in the same folder shared one place in the hand-set order and moved together. The order now keeps each host's project separately. An order saved before this update still applies to every host's project in that folder until you reorder.

## [0.3.1] - 2026-11-21

Listing and documentation update. The plugin's behavior is unchanged.

### Added

- Simplified Chinese listing: `OVERVIEW.zh-CN.md` and a `zh-CN` name and description in the manifest.

### Changed

- Rewrote the marketplace listing (`OVERVIEW.md`) to be shorter, with the data access section grouped by network requests, commands, files and safeguards. It also corrects two errors carried over from earlier listings: the Paseo CLI subcommands Atrium runs (`plugin add`, `project ls`, `project delete`, not `plugin install`), and `/mcp` sign-in, which happens in each CLI with the toolbox showing the steps.
- The one-line description in the manifest and `package.json` now says what the plugin is for instead of listing its features.
- Replaced the listing images with four screenshots of the real interface, taken with sample data (1600x900 JPG): the agent tree with worktree badges, panes, the plugins screen and the command check before a change. The earlier banner and screenshots are removed, and the README uses the new images.

## [0.3.0] - 2026-11-21

### Added

- Plugin icon (`assets/icon.png`) and a store banner (`assets/hero-dark-1600.jpg`). The manifest now sets `icon` and puts the banner first in `media`.
- Plugin store redesign in `/plugins`: cards with icons (initials when a plugin has none), search, category chips, sort options per ecosystem, a Featured badge, and a detail sheet with version, installs, license, scope, source and homepage.
- Clear install states on cards and in the detail sheet: installing, updating, removing, enabling and disabling with a spinner; installed; update available; and failures with Retry and Dismiss. A running action can continue in the background.
- Installed tab filters (All, Updates, Errors, Enabled, Disabled with counts) and a "Needs attention" sort.
- Install from source: Paseo plugins from a git repository (`owner/repo` or https URL, with an optional branch, tag, commit and subfolder), an npm package or a local folder. Antigravity plugins from a GitHub https URL or a local folder. Claude Code plugins from a marketplace that has not been added yet.
- Install scopes (user, project, local) for Claude Code plugins.
- Previews before adding, removing or updating a marketplace.
- Catalog metadata: author, version, installs, license, featured, updated date, categories and update availability.

### Changed

- A pane whose live updates stopped (daemon restart, lost connection) now reconnects by itself shortly after its host is back online, instead of waiting for the retry button. If that retry fails too, the button stays until the next reconnect.
- A source install is pinned at preview time (git refs to a commit, npm tags to an exact version) and runs only with that single-use preview, within 10 minutes, so it installs exactly what was shown.
- Claude Code marketplace sources must be `owner/repo`, an https or `git@` URL, or an absolute path. Relative paths such as `./foo` are now rejected.
- Commands and errors shown in the app no longer include credentials, query strings or fragments from URLs.
- More natural wording in every toolbox language, including French typography (no-break spaces before `:`, `;`, `?` and `!`) and consistent terms in Russian and Japanese.
- Reworded the General and panes screen text in every non-English language to read like native app text: Korean, Japanese and Simplified Chinese now use one word for "pane" as the sidebar does, French uses its spacing rules and apostrophes, and dashes in sentences are replaced by normal punctuation.

### Fixed

- Panes screen text was only translated into English, Korean and part of Japanese. It is now available in all nine languages the sidebar supports.
- Pane rows no longer show English text made on the server: tool calls show the tool name once with a translated status, and context compaction, plugin and unknown rows are translated in the app. Raw error messages are logged instead of shown.
- Separate assistant replies loaded from history were joined into one paragraph. Only live streaming pieces of the same reply are joined now.
- After a reconnect, retrying a pane keeps the history already loaded, clears the old error, and ignores late events from the previous subscription. While the server is reconnecting by itself, a pane that already shows messages says so instead of offering a retry button.
- Reordering or resizing a pane in the web app was silently cancelled when text was selected on the page.
- A closed pane's width came back when the same session was reopened before a restart. Sessions whose parent links form a loop could disappear from the panes screen.
- Worktree badges disappeared with git older than 2.36.
- With more than one host connected, a remote session could show the worktree badge of a local folder with the same path. Badges are now looked up per host, and are not shown when the plugin cannot tell which host it runs on.
- The Claude Code installed list showed project and local installs from every project on the machine, often many times over. It now shows user-wide installs, plus the project and local installs of the open project, and the catalog marks a plugin installed only on that basis.

## [0.2.1] - 2026-11-21

### Fixed

- Managed installs and updates now build without local development dependencies.

## [0.2.0] - 2026-11-20

### Added

- Panes screen: open many agent chats side by side. Only the panes near the viewport are mounted and subscribed, so there is no fixed limit on how many can be open.
- Drag a session out of the sidebar to open it as a pane. If the panes screen is closed, it opens with the session added. Sessions can also be opened from a hover button, the long-press menu on mobile, and the Command Center.
- Parent and child sessions are grouped: they sit next to each other, parents first, share a color and a connecting line, and move together. Dropping a parent offers to add its sub-agents that are not open yet.
- A composer in each pane. A message sent while the agent is working is added to the current turn instead of interrupting it, and Enter during IME composition (Korean, Japanese, Chinese) does not send.
- Reorder panes by dragging the grip in the pane header, resize panes from their right edge (double-click resets), and keep both across restarts.
- Plugin RPCs `chat.timelines` (live timelines for many agents), `chat.timeline.older` (older history) and `chat.links` (parent and child links).
- Worktree badges on sidebar sessions: a session in a linked `git worktree` shows its branch, the worktree folder and a color bar shared by every session in that worktree. A session in the main checkout shows its branch only when it is off the default branch or on a detached HEAD. Needs `git` on the daemon host; folders outside git show no badge.

### Fixed

- Light themes whose surface color is not a six-digit hex value (for example `#fff` or `rgb(...)`) were treated as dark.

## [0.1.0] - 2026-11-20

First public release.

### Added

- Agent tree sidebar ("Nested agents"): workspaces and agents shown as a tree, with sub-agents nested under the agent that started them, fold and unfold, provider marks, and status and running counts.
- Project and session ordering by drag and drop on desktop and a long-press menu on mobile. The order is kept on the daemon.
- Removing a project from the sidebar, a pinned General section for conversations outside any project, and archiving a session's workspace when nothing else runs there.
- Usage cards for additional Claude and Codex accounts: plan, limit windows with reset times, and local token totals.
- MCP and plugin toolbox: `/mcp` and `/plugins` screens for Claude Code, Codex, Antigravity and Paseo, with a confirmation that shows the exact command before any change.
- Sidebar and toolbox text in nine languages (English, Korean, Japanese, Simplified Chinese, Spanish, French, Brazilian Portuguese, Russian, Arabic), falling back to English.
- Screenshots, `LICENSE` (MIT) and `README.md`.

### Changed

- Renamed from `paseo-nested-agents` to Atrium (plugin ID `atrium`). The sidebar view is now named Atrium.
- Project and session order is stored in `$PASEO_HOME/atrium/project-order.json`. If that file does not exist, the order from the old `nested-agents/project-order.json` is copied once and the old file is kept.
- Rewrote `OVERVIEW.md` for the plugin listing, including the data access it needs.

### Fixed

- Agents waiting for permission, including sub-agents, are shown in amber and are no longer counted as running.
- The toolbox confirmation shows the full command and no longer repeats warnings.
- Calls to the Paseo CLI pass `--home` explicitly, and displayed paths are shortened to `~` only inside the home folder.

[Unreleased]: https://github.com/NightWatcher314/paseo-tree-sidebar/compare/v0.22.1...HEAD
[0.22.1]: https://github.com/NightWatcher314/paseo-tree-sidebar/releases/tag/v0.22.1
[0.22.0]: https://github.com/NightWatcher314/paseo-tree-sidebar/releases/tag/v0.22.0
[0.21.1]: https://github.com/NightWatcher314/paseo-tree-sidebar/releases/tag/v0.21.1
[0.21.0]: https://github.com/NightWatcher314/paseo-tree-sidebar/releases/tag/v0.21.0
[0.20.1]: https://github.com/NightWatcher314/paseo-tree-sidebar/releases/tag/v0.20.1
[0.20.0]: https://github.com/NightWatcher314/paseo-tree-sidebar/releases/tag/v0.20.0
[0.19.0]: https://github.com/NightWatcher314/paseo-tree-sidebar/releases/tag/v0.19.0
[0.18.3]: https://github.com/NightWatcher314/paseo-tree-sidebar/releases/tag/v0.18.3
[0.18.2]: https://github.com/NightWatcher314/paseo-tree-sidebar/releases/tag/v0.18.2
[0.18.1]: https://github.com/NightWatcher314/paseo-tree-sidebar/releases/tag/v0.18.1
[0.18.0]: https://github.com/NightWatcher314/paseo-tree-sidebar/releases/tag/v0.18.0
[0.17.1]: https://github.com/NightWatcher314/paseo-tree-sidebar/releases/tag/v0.17.1
[0.6.0]: https://github.com/Mr-DooSun/atrium/releases/tag/v0.6.0
[0.5.0]: https://github.com/Mr-DooSun/atrium/releases/tag/v0.5.0
[0.4.0]: https://github.com/Mr-DooSun/atrium/releases/tag/v0.4.0
[0.3.2]: https://github.com/Mr-DooSun/atrium/releases/tag/v0.3.2
[0.3.1]: https://github.com/Mr-DooSun/atrium/releases/tag/v0.3.1
[0.3.0]: https://github.com/Mr-DooSun/atrium/releases/tag/v0.3.0
[0.2.1]: https://github.com/Mr-DooSun/atrium/releases/tag/v0.2.1
[0.2.0]: https://github.com/Mr-DooSun/atrium/releases/tag/v0.2.0
[0.1.0]: https://github.com/Mr-DooSun/atrium/releases/tag/v0.1.0
