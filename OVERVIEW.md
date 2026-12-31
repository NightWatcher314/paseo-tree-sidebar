Tree Sidebar organizes Paseo conversations by host, project and workspace. Expand a workspace to see its chats, provider sub-agents and background tasks.

## Agent tree sidebar

Choose Tree Sidebar under Settings → Sidebar → Sidebar view. Select a workspace title to open its main chat. Select a child row to open that chat or tab directly.

Right-click or long-press a conversation and choose **Set as main chat**. The workspace uses that chat’s provider icon. Selecting the main chat does not move or pin it. Use **Choose main chat automatically** on that conversation, or in **More actions** on the workspace, to reset the choice.

Automatic selection starts with the earliest top-level chat and keeps it while it remains a root. When a saved chat is unavailable, the sidebar uses the automatic choice until the chat returns. A workspace without chats opens its existing layout. Use **Return to last view** in the workspace menu to resume its last tab. Just after clicking a title this also returns to the previous open tab on the plugin host.

### Workspaces and open panels

- Press anywhere on the right-hand capsule to expand or collapse a workspace or chat. Its arrow stays visible even when the workspace is idle. Hover or long-press to see activity details and open a task. Each section lists up to six tasks per page. Idle and closed chats appear as counts.
- The main chat usually shares the workspace title. Its running work appears directly below. Pinned chats, nested branches and search results keep their own names and hierarchy.
- A workspace dispatched within the same project appears under the workspace that started it. Turn off **Nest dispatches in the same project** in settings to list them side by side in the project. Neither view adds a shortcut. If the parent disappears, its children return to project level. Archiving the parent leaves the child worktrees intact.
- Cross-project dispatches stay in their destination project. The caller shows a ↗ shortcut with the target provider and project. Shortcuts share the child page limit. Finished shortcuts can appear in **Closed** and are skipped by batch archive. The caller’s capsule includes urgent work across those links.
- Chats and dispatched work appear first. **Open panels** starts folded. Selecting a terminal or tab highlights it in place. The group stays open and keeps its count and page until you change them. HTML, Markdown, spreadsheets, JSON and images have distinct icons based on the file extension. Same-name files show their directories.
- Terminals and scripts appear in **Open panels** by default. For workspaces on the plugin host, the group also lists this device’s file tabs, HTML previews, browser panels, diffs and pull requests. Closing a file uses Paseo’s native close behavior.
- **Show open panels** is on by default. Turn it off to hide the group without closing tabs. Terminal and script rows then appear directly under the workspace. Count chips stay on the title. Archive checks still include open tabs and unsaved changes.
- Right-click or long-press a workspace to **Focus workspace**. Choose **Focus this session** on a chat to go deeper. Search stays within the branch and folds in search are temporary. The back arrow restores filters, expanded batches, folds and scroll position. Choose **All sessions** to exit focus.

### Activity and background tasks

- **Alerts and progress** share one capsule. An amber exclamation counts chats waiting for input and a red cross counts failures. Both can appear together. In the absence of either alert, a green dot indicates unread chats. A blue ring counts running items. When nothing is running, a gray clock indicates items waiting for results, with a number for two or more.
- **Scheduled tasks** show a calendar when the capsule has no other status marks. Hover or long-press for all states, totals and schedules, including the next run in device-local time when available. A schedule between runs contributes nothing to running counts, sorting or parent summaries. Offline hosts show a disconnected icon.
- A chat shows its own status separately. Its capsule summarizes nested chats, background tasks and terminals. When two of 27 items are busy, the ring shows 2 and the details show the total of 27. An idle capsule keeps only its arrow.
- Open a provider sub-agent or background task on the plugin host in a tab or side pane. The task panel shows live output from Claude Code shells and monitors, plus prompts and run history for heartbeats. You can copy a command or stop a task there.
- The workspace title shows the main chat’s own status outside the capsule. The capsule and its details cover the other chats, including those in nested workspaces, urgent cross-project dispatches and the main chat’s background tasks and provider sub-agents. Terminals and scripts have their own section in the details. Open panels fold with the workspace and keep a separate count.
- If the main chat and two other chats are running, the title shows a running ring and the capsule shows 2. The folded project counts one running workspace. Counts keep updating while the workspace is folded.
- Pin groups, folded projects and folded hosts count each workspace once per category. If a workspace has one chat waiting for input, two failures and three running chats, its project shows all three states, each for one workspace. Moving a pin out of a project also takes it out of that project's status and sort order.
- A sub-agent that finished is not marked unread, on its row or folded above it: the agent that started it takes the result. Its failures, questions and running turns still show.
- **Mark workspace as unread** appears for completed, read workspaces on the plugin host. Paseo marks the most recently updated eligible root session in that workspace.
- **Mark as read** applies to a chat branch, a workspace or the workspaces shown under a project. A pin moved out of its project keeps its own read action. Search limits the action to matching chats. This works on connected hosts and leaves closed sessions closed.

### Search, filters and ordering

- Open **Sort and display** beside search and enable **Group by host** when multiple hosts are connected. Select a host to fold all its projects and sessions. The heading keeps alerts and progress visible. Expanding it restores individual project folds. Search and filters temporarily reveal matching hosts.
- With **Group by host**, drag a host heading to reorder hosts, or use **Move up** and **Move down** on its menu. Click the pin after the host name, or choose **Pin host to top**, to keep it above the other hosts. Pinned hosts move among themselves; the manual host order is saved separately, so an unpinned host returns to its place. On mobile, a pinned host shows a mark and its long-press menu changes it.
- Search titles, branches, projects and providers from the bar or `Mod+Shift+F`. Choose any number of statuses and providers and a single host. A chat must match one choice from each active group. Counts beside statuses are distinct workspaces. Results include inactive items and exclude context-only parents from chat totals. **Clear filters** keeps the search text.
- Pin the filter panel on this device to keep it visible. The filter button can then fold the panel temporarily. It starts unpinned. On desktop, hover for a single choice or click for several. On mobile, a choice closes the sheet unless you pin it.
- **Sort and display** controls workspaces and chats independently of projects. **Last input** follows the most recent prompt. **Last activity** includes replies and subtask progress. Changes apply immediately. **Show last activity** independently displays the latest local time or date on each row. It starts off. Long-press a row on mobile for the full timestamp.
- With **Last activity**, expand a workspace that has several independent chats to see them in activity order. Each chat includes activity from its own branch. Pins stay first and the workspace title still opens the same main chat.
- Every sibling list has a pinned band and a normal band: hosts, projects, the workspaces and Inactive entries of a project, the chats of a workspace, and the pinned section. Pinned items keep their own order in every sort mode. Normal items follow the level's sort and move only in Manual. Neither band crosses into the other or takes its places. The primary chat stays first.
- Drag within a band on desktop. On any device, **Move up** and **Move down** move hosts and projects from their menu, and workspaces, chats and pinned-section entries from **More actions**. The items stay among the ones currently shown in that band. Use **Move to group…** to change pin groups.
- Choose **Reorder…** under **Sort and display** to edit full lists while keeping your filters. Its tabs cover the pinned section (groups, the members of each group and ungrouped pins), hosts while they are grouped, projects, and the workspaces and chats of one project at a time. A tab appears only when it has something to move. Pinned items form a group of their own above the others. Use arrows on any device or drag on desktop. Drafts stay while you switch tabs, and **Done** saves them together. Moving normal projects or rows switches that level to Manual; pins, the pinned section and hosts never change a sort mode. **Reset** restores only the normal order of hosts or projects. Going back or cancelling discards every draft and reset. The original root retains its position when the main chat changes.
- The same menu previews pinned workspace placement and inactive grouping. Expand or collapse the current results without changing normal folds. Use **More sidebar settings** to change the persistent search field, General, folding defaults, project icons and group size. Search, filters and display controls remain available with the field hidden.
- Turn on **Keep running sessions visible when collapsed** in settings to keep rows with running turns or input/permission requests visible inside folded projects. Wait-only rows (such as scheduled heartbeats) stay folded, and a row tucks away again once its work finishes.
- **Projects per list** and **Rows per group** each default to five. Adjust them independently in **More sidebar settings** or Settings. Choose **Off** for no limit. **Group by host** gives each host its own project limit. Search and filters show matches in batches of 25.
- Use **N more** to expand one batch and **Show less** to return to the first page. A single extra item appears directly. Pins take no slots. Selected, running, waiting and failed rows stay visible. The current project and projects with activity, input requests, failures or unread chats also stay visible. Moving visible projects preserves the places of hidden and folded projects.
- Empty projects, including projects whose workspaces were all archived, keep a single header. Use **+** to start a workspace. **Hide projects with only background workspaces** is on by default. A foreground workspace in a linked checkout counts toward its main project. Automatic hiding leaves **Hidden projects** unchanged. Turning it off keeps manual hides in effect.
- **Sort and display → Remove empty projects (N)…** previews names and paths on the plugin’s host. It respects current filters and includes projects behind **N more**. General, No project, hidden and pinned projects are excluded. Any workspace counts, including sidebar pins, linked checkouts, background workspaces and those being archived. Confirmation rechecks the list and skips projects that no longer qualify. Removal affects Paseo only. Folders and files stay on disk. If Paseo archives a workspace restored during removal, cleanup stops and names the affected project. Check any unconfirmed results before retrying.

### Pins and appearance

- Hover a project header and click the pin after its name, or choose **Pin project to top** from its menu, to keep the project above the others in every project sort mode. With host sections, pinned projects lead their host's section. Pinned projects keep the order they were pinned in. Drag them, use **Move up** and **Move down**, or reorder them in the **Projects** tab of **Reorder…**, which lists them in their own group. Their order is separate from the manual project order, so unpinning returns a project to its earlier place. **Reset** on that tab restores only the unpinned order. On mobile the pin shows as a mark after the name; use the long-press menu to change it.
- Each workspace appears once. Right-click or long-press and choose **Pin to this project** to move it to the project’s pinned band, even if it was nested. **Pin workspace to sidebar** moves the workspace and its branch above the divider. Unpin it or hide the pinned section to restore its saved project rank or its place under the initiator. Folds, pages and tasks follow the row. Find selection, focus, pin groups and copy commands in **More actions**.
- Choose **Pin chat in this workspace** on a chat to move its branch to the top of that workspace. Nested pins name their original parent. Unpinning restores the original branch. Workspace and chat pins are independent and preserve tab order.
- Choose **More actions** and **Pin to group…** from a workspace menu. Use **Move to group…** to switch groups, reorder or return a pin to Ungrouped. Groups fold independently and summarize workspace activity. Drag groups or workspaces to reorder them on desktop. Removing a group keeps its pins.
- Legacy priorities on empty workspaces move into **Inactive** until a chat, document or terminal returns. Pin an empty workspace explicitly to keep it visible, or remove its saved priority from **More actions**.
- Worktree badges show which `git worktree` and branch each session works in, with one color per worktree. Paseo’s default sidebar can also show the badge from its Show menu.
- Renaming a grouped workspace preserves its chat names. A compact workspace row can still rename the workspace and its local chat together. Remote agents keep their names.
- Choose hover buttons for pinning, rename, AI rename, copy reference, copy path and archive. Pinned chats have an unpin button on the right. The settings screen previews appearance, text size and folding.
- Rows that appear when you open something fade in; the running mark turns on one shared animation. Both hold still when the system asks for reduced motion.

### Closed and inactive workspaces

- **Closed** groups child branches whose processes have all stopped. Turn off **Group closed child sessions** to keep them with other children under the same row limit. A restart can also close a process. Check the work before archiving. When opening a closed tab loads an idle runtime, the sidebar keeps the row in place until a new turn starts. Group archive skips viewed or loaded branches. A sidebar that first sees an already idle session treats it as ordinary idle. Pinned, failed and active branches stay outside the group. Search includes closed rows. Open the group menu to review all closed branches or those last active more than 1, 7 or 30 days ago. The cutoff applies to the newest activity anywhere in each branch. Archiving requires confirmation.
- **Inactive** holds empty workspaces and those where every chat has been quiet for the configured time. The default is one week in General. Project priorities and workspaces with busy, waiting, failed or unread chats or live background work stay outside the group. Reading a quiet chat keeps it in place. Group archive skips the workspace you are viewing and asks for confirmation.
- If the archive target changes while you review it, the dialog closes. Start the action again on the intended row. For a workspace with one chat, the workspace confirmation shows both names when they differ.
- **Archive conversation** targets a chat and its descendants. For compact rows, use **More actions** to archive the chat alone. **Archive workspace** targets the entire workspace. Save or close modified files first. Check the worktree warning before confirming.
- **Inactive** batch archive rechecks eligibility at confirmation, skipping the current workspace, open documents and terminals. Archiving the current workspace returns to the last visited workspace on the same host and project during this sidebar session, or opens that project’s new workspace page. Background archives preserve your current tab. On supported hosts, undo from the sidebar within ten seconds.
- Hide a project from the Tree Sidebar and bring it back from Hidden projects; nothing in Paseo changes. Remove from Paseo (projects on this plugin's host) archives the project's sessions, stopping running ones, closes its terminals and removes the project from Paseo. Folders and files on disk stay.
- Each connected host has its own General for chats in its `~/.paseo-chat` folder. Use the + on that host to start its first chat. It sits last until you move it, and its quiet chats fold into its Inactive group. Turning off **Show General** hides it on every host and prevents folder creation. Existing chats stay in Paseo.
- On Paseo 0.22, workspaces that belong to no project gather under **No project** on each host, shown only while such workspaces exist. The group folds, pins and moves like a project. It has no new-workspace button, path or hide action, and General's setting does not affect it. Archiving the current one returns to another project-less workspace visited on that host, then to any workspace visited there.

## Setup

Requires Paseo 0.21.0 or later. Only the tree needs to be turned on (see above).

- Worktree badges need `git` on the daemon host and are left out without it.

The sidebar is available in English, Simplified Chinese, and Korean, following the app language; other languages show English.

## Data access and limits

Tree Sidebar runs on the daemon host with your user's permissions. It sends nothing to its author and collects no telemetry.

**Network requests**

None of its own. It reads sessions, workspaces and projects through the Paseo plugin API.

**Commands it runs on the daemon host** (separate processes, no shell, each argument passed on its own)

- Read-only `git` (`rev-parse`, `worktree list`, `symbolic-ref`, `for-each-ref`) in each session's folder for worktree badges and the default branch. It runs against the session's folder, not any `GIT_DIR` or similar variables set for the daemon, and each folder's answer is reused for a few seconds.

**Connection to its own daemon**

- Listing existing provider sub-agents on load, inspecting agent and heartbeat schedule details for the Background work tab, read and unread actions, agent rename (manual or when an AI title arrives) and Remove from Paseo need calls the plugin API lacks, so the plugin shares one local connection to the daemon it runs in, using Paseo's own client from the installed Paseo. Paseo routes read actions, provider sub-agent lists and heartbeat summaries over the existing connected-host link. The sidebar receives only active task identifiers, names, creation times and next firing times for the requested agents. The task panel fetches prompts and run history separately.

- The sidebar reads panel IDs, file paths, titles and modified flags from this device’s Paseo layout. Archive undo uses the target host’s Paseo connection.

**Files it reads**

- `~/.paseo/config.json` (or `$PASEO_HOME/config.json`) to see whether the Custom Title plugin is enabled, for AI rename. Tree Sidebar checks `$PASEO_HOME/server-id` when the daemon API cannot provide its host ID for worktree badges and project visibility changes.
- `/tmp/claude-<uid>/<project>/<session>/tasks/<task>.output` (or under `$TMPDIR` / `$CLAUDE_CODE_TMPDIR`, owned by the daemon user) when the Background work tab is open for a Claude Code background shell or monitor.

**Files it writes**

- `~/.paseo/tree-sidebar/project-order.json` (or under `$PASEO_HOME`) stores project and session order, the manual host order (`hosts`, by server ID) and `hiddenProjects`, a list of host and project IDs. If the file does not exist yet, the copy saved under an earlier name in the same daemon home (`atrium/`, then `nested-agents/`) is copied once; the old file is left in place.
- `~/.paseo/tree-sidebar/sidebar-state.json` (or under `$PASEO_HOME`) stores folds, groups, pins, pinned projects (`pinnedProjects`, by host and root folder), pinned hosts (`pinnedHosts`, by server ID) and main chat choices. Older top chat pins resolve to their workspace when the host syncs. Multiple pins in the same workspace merge. Unresolved references and existing project priorities remain saved.
- The `~/.paseo-chat` folder for General chats (not created while General is turned off).

## More Paseo plugins

Companion plugins from the same author that pair well with Tree Sidebar:

- **[Custom Title](https://github.com/NightWatcher314/paseo-custom-title)** — Customize global workspace title prompts across all workspaces (including non-Git directories), reusing Paseo's Metadata Generation model. Pairs directly with Tree Sidebar's **AI rename** action.
- **[Reply Quote](https://github.com/NightWatcher314/paseo-reply-quote)** — Quote any part of an agent's reply into the composer, with a selection bar on desktop/web and a quote sheet with turn outline on iOS and Android.
- **[Live Browser](https://github.com/NightWatcher314/paseo-live-browser)** — Shared live Chromium browser on the daemon host that agents drive while you watch and take over from desktop or phone.
- **[Usage Bridge](https://github.com/NightWatcher314/paseo-usage-bridge)** — Bridge any executable script into Paseo Usage to track quotas, rolling windows, and balances from relays or custom APIs.
- **[Paseo Loader](https://github.com/NightWatcher314/paseo-loader)** — Replace Paseo's working dot loader with a spinning symbol, cycling status words, and pulsing dots.
