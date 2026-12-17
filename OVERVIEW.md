Tree Sidebar is for people who run many coding agents at once in Paseo, such as Claude Code, Codex, OpenCode and Pi. Sub-agents nest under the agent that started them, so a multi-agent run reads as one tree.

## Agent tree sidebar

Turn it on under Settings, Sidebar, Sidebar view, Tree Sidebar. Lineage comes first: sub-agents show under the agent that started them, at any depth, even when they run in another worktree or another project. Rows show the provider and whether an agent is running, waiting for permission or failed.

- Hover over a count capsule on desktop or long-press it on mobile to inspect the tasks below a session. Select a task to open it. Active sections show up to six items per page. Idle and closed sessions appear as counts. The panel shows elapsed time, pending replies and failure categories when available. A click or tap on the capsule still folds the row.
- Choose **Pin to group…** from a session menu to create a group or pin the session to one. Use **Move to group…** to move a pin between groups, reorder it or return it to Ungrouped. Each group folds independently. Its header shows the number of visible pins and the activity of their branches, counting each session once. Drag group headers or members on desktop. The group options menu also offers move, rename and remove. Removing a group keeps its pins and their original parent relationships.
- Right-click a session or long-press on mobile and choose **Focus this session**. Focus again inside the branch to go deeper. Search stays within the branch. The back arrow restores the previous view, including filters, expanded batches, folds and scroll position. **All sessions** exits focus. Use **+** to enter a task and explicitly create a child with the parent's workspace and model.
- **Closed** groups child branches whose processes have all stopped. Turn off **Group closed child sessions** to keep them with other children under the same row limit. A restart can also close a process. Check the work before archiving. When opening a closed tab loads an idle runtime, the sidebar keeps the row in place until a new turn starts. Group archive skips viewed or loaded branches. A sidebar that first sees an already idle session treats it as ordinary idle. Pinned, failed and active branches stay outside the group. Search includes closed rows. Open the group menu to review all closed branches or those last active more than 1, 7 or 30 days ago. The cutoff applies to the newest activity anywhere in each branch. Archiving requires confirmation.
- A workspace row stands for the first agent in it; any other top-level agent in the same workspace gets its own row. Open terminals and scripts appear as child rows by default. Select one to open it, or switch to a count chip in settings. The workspace row also shows its diff.
- When a project's sessions sit under another project's agent, the project shows a pointer row instead ("2 in acme-web · Ship the checkout redesign"). Press it to jump to that agent's row, which lights up for a moment; its chevron lists the sessions here.
- Each project and expanded parent session shows up to 5 sessions by default (configurable in settings, or set to Off). Extra rows fold into one "N more" row that expands in batches and offers "Show less" to collapse back to the threshold; temporary batch expansion resets on reload. Active, running, waiting, failed and level-pinned rows stay visible (level-pinned rows do not count toward the quota), and a single overflow row is shown directly instead of folding into "1 more".
- Each project ends with one Inactive group, closed by default: empty workspaces that no agent claims, and sessions with no activity, theirs or below them, for a week (General only by default; settings can cover every project or none, and change the number of days). The open session and rows pinned in their level never fold, and folding archives nothing. The group's archive button (hover, or its menu) selects the whole group and opens the batch archive dialog. The group remembers whether it is open.
- A sub-agent that finished is not marked unread, on its row or folded above it: the agent that started it takes the result. Its failures, questions and running turns still show.
- **Mark workspace as unread** appears for completed, read workspaces on the plugin host. Paseo marks the most recently updated eligible root session in that workspace.
- Mark as read, in a row's menu, clears the unread mark of the row and everything below it; a project's menu does the whole project. It works for sessions on this plugin's host and does not start sessions that are closed.
- Rows that appear when you open something fade in; the running mark turns on one shared animation. Both hold still when the system asks for reduced motion.
- Worktree badges show which `git worktree` and branch each session works in, with one color per worktree. Paseo’s default sidebar can also show the badge from its Show menu.
- Drag projects and sessions to set your own order, which every client sees; a project added later joins at the end. On mobile, long-press a project header instead.
- Rename a row: the name becomes the workspace's Paseo title and the agent's name, so Paseo's tabs agree. Agents on other hosts keep their name (only this plugin's host can rename them). When the Custom Title plugin writes an AI title, the row's agent takes that name too.
- A session keeps its own status when folded. A spinning ring with a center dot means the session is running. A static gray hourglass means it is waiting for background work or a finish notification. A gray dot means idle.
- Press the capsule to fold or expand the row. A small hollow spinner beside “2 / 27” means two of the 27 nested sessions, background tasks and terminals are busy. An amber count of requests for input takes priority. A folded capsule turns amber for requests or red for failures.
- Work an agent runs inside its own session (provider sub-agents, shells, monitors, heartbeats) shows under its row. Pressing a provider sub-agent (Paseo 0.19+) or a background task on this plugin's host opens its own tab (or side pane on Paseo 0.19+) and highlights the row while focused: background task tabs stream live output for Claude Code shells and monitors, show prompt, cadence and run history for heartbeats, and provide full command copy and stop controls. On a row without nested sessions the list starts open while something works and folded when it only waits; heartbeats between runs do not spin.
- **Search, filter, and sort in place.** Use the sidebar search bar (or `Mod+Shift+F` / Command Center) to filter by keyword across titles, branches, projects, and providers, or narrow by status, provider, and host; non-matching ancestor rows stay visible in dimmed form to preserve tree context. Sort projects manually or by last prompt / last activity, and collapse or expand all projects from the sort menu.
- Choose the buttons a row shows on hover as compact icon chips in the plugin settings: pin within this level, rename, AI rename, copy reference, copy path and archive. On hover a row's pins join the buttons; press one to unpin. The settings screen groups options into Appearance & Highlight (including independent Small / Standard / Large text size), Search Bar (visibility, rounded or pill shape, standard or Liquid Glass surface), Sections & Pinning, Sorting & Folding, Running Work and Hover Buttons, with segmented controls, quick presets, a live preview (sticky on wide screens, collapsible on narrow screens) and a confirmation dialog before resetting customized settings.
- Pin a row within its level to keep it first among its siblings (grey pin), or pin it to the top to keep it in the pinned section (accent-colored pin). A project's top row pinned to the top shows only there; nested rows stay under their parent. Pinned rows are the same rows, nested sessions included, and fold on their own.
- Archiving a row archives its agent and leaves the workspace. Clean up worktree removes the workspace with its worktree folder, after asking; it is unavailable while something there is running.
- Hide a project from the Tree Sidebar and bring it back from Hidden projects; nothing in Paseo changes. Remove from Paseo (projects on this plugin's host) archives the project's sessions, stopping running ones, closes its terminals and removes the project from Paseo. Folders and files on disk stay.
- Chats that belong to no project live in General, drawn like any project with the same rows, menus and pins. It sits last until you move it, and its quiet chats fold into its Inactive group. New chats start from its + button. Settings can turn General off: it is then not shown and `~/.paseo-chat` is not created.

## Setup

Requires Paseo 0.21.0 or later. Only the tree needs to be turned on (see above).

- Worktree badges need `git` on the daemon host and are left out without it.
- To switch from Atrium, install Tree Sidebar, choose it as the sidebar view, then disable Atrium.

The sidebar is available in English, Simplified Chinese, and Korean, following the app language; other languages show English.

## Data access and limits

Tree Sidebar runs on the daemon host with your user's permissions. It sends nothing to its author and collects no telemetry.

**Network requests**

None of its own. It reads sessions, workspaces and projects through the Paseo plugin API.

**Commands it runs on the daemon host** (separate processes, no shell, each argument passed on its own)

- Read-only `git` (`rev-parse`, `worktree list`, `symbolic-ref`, `for-each-ref`) in each session's folder for worktree badges and the default branch. It runs against the session's folder, not any `GIT_DIR` or similar variables set for the daemon, and each folder's answer is reused for a few seconds.

**Connection to its own daemon**

- Listing existing provider sub-agents on load, inspecting agent and heartbeat schedule details for the Background work tab, read and unread actions, agent rename (manual or when an AI title arrives) and Remove from Paseo need calls the plugin API lacks, so the plugin shares one local connection to the daemon it runs in, using Paseo's own client from the installed Paseo. It never connects to other hosts.

**Files it reads**

- `~/.paseo/config.json` (or `$PASEO_HOME/config.json`) to see whether the Custom Title plugin is enabled, for AI rename. Tree Sidebar checks `$PASEO_HOME/server-id` when the daemon API cannot provide its host ID for worktree badges and project visibility changes.
- `/tmp/claude-<uid>/<project>/<session>/tasks/<task>.output` (or under `$TMPDIR` / `$CLAUDE_CODE_TMPDIR`, owned by the daemon user) when the Background work tab is open for a Claude Code background shell or monitor.

**Files it writes**

- `~/.paseo/tree-sidebar/project-order.json` (or under `$PASEO_HOME`) stores project and session order and `hiddenProjects`, a list of host and project IDs. If the file does not exist yet, the copy saved under an earlier name in the same daemon home (`atrium/`, then `nested-agents/`) is copied once; the old file is left in place.
- `~/.paseo/tree-sidebar/sidebar-state.json` (or under `$PASEO_HOME`) stores which rows and projects are folded or open, rows pinned within their level, and rows pinned to the top (agent references: host and agent IDs). Pins to the top saved by 0.8.1 and earlier in agent metadata (`tree-sidebar.pinnedAt`, or `atrium.pinnedAt`) move here once, and the key is then removed from those agents.
- The `~/.paseo-chat` folder for General chats (not created while General is turned off).

## More Paseo plugins

Companion plugins from the same author that pair well with Tree Sidebar:

- **[Custom Title](https://github.com/NightWatcher314/paseo-custom-title)** — Customize global workspace title prompts across all workspaces (including non-Git directories), reusing Paseo's Metadata Generation model. Pairs directly with Tree Sidebar's **AI rename** action.
- **[Reply Quote](https://github.com/NightWatcher314/paseo-reply-quote)** — Quote any part of an agent's reply into the composer, with a selection bar on desktop/web and a quote sheet with turn outline on iOS and Android.
- **[Live Browser](https://github.com/NightWatcher314/paseo-live-browser)** — Shared live Chromium browser on the daemon host that agents drive while you watch and take over from desktop or phone.
- **[Usage Bridge](https://github.com/NightWatcher314/paseo-usage-bridge)** — Bridge any executable script into Paseo Usage to track quotas, rolling windows, and balances from relays or custom APIs.
- **[Paseo Loader](https://github.com/NightWatcher314/paseo-loader)** — Replace Paseo's working dot loader with a spinning symbol, cycling status words, and pulsing dots.
