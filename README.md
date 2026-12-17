# Tree Sidebar for Paseo

A [Paseo](https://paseo.sh) sidebar for running many coding agents at once. Sub-agents sit under the agent that started them, even when they work in another git worktree or another project, so a multi-agent run reads as one tree.

![Paseo's default sidebar next to Tree Sidebar: five agents across four worktrees, nested under the agent that started them](assets/listing-01-before-after.jpg)

## What it does

- **Inspect a count capsule.** Hover or long-press to see active tasks, then select one to open it. Click the capsule to fold as usual.
- **Group your pins.** Choose **Pin to group…** in a session menu. Each named group has its own order, activity summary and fold state. Removing a group keeps the sessions pinned.
- **Focus a branch.** Right-click or long-press a session to focus it, search its descendants or start a child. Return with the breadcrumb to restore your previous view.
- **Review closed branches.** Closed child sessions fold into their own group by default. Turn off **Group closed child sessions** to keep them in the regular list. Review and confirm an archive by last activity across each branch.
- **A tree by who started what.** Nested sessions, provider sub-agents, shells and heartbeats show under their parent. Work that lives in another project leaves a pointer row there.
- **Tabs for sub-agents and background work.** Press a provider sub-agent (Paseo 0.19+) or a background task on this host to open its own tab (or side pane), with live output logs for Claude Code shells and monitors and run history for heartbeats.
- **Quiet unless something needs you.** A finished sub-agent is not unread; its parent takes the result. One capsule per row counts what is busy below it and turns amber or red when something waits or failed.
- **Mark as read** clears a row, everything below it, or a whole project. **Mark workspace as unread** flags the most recently updated eligible root session on the plugin host.
- **Keep long lists tidy.** Each project and expanded parent caps visible sessions (5 by default) into a batch-expandable "N more" row while keeping active, running, waiting, failed and pinned rows visible. Quiet sessions and empty workspaces fold into an Inactive group per project, which archives as a whole.
- **Worktree badges** show the branch and worktree folder of each session, one color per worktree.
- **Search, filter, and sort in place.** Press `Mod+Shift+F` (or use the sidebar header) to search titles, branches, projects and providers, filter by status, provider or host, and sort projects or sessions by activity.
- **Pins, drag to reorder, rename, archive, hide projects**, and a General project for chats outside any project.

English, Simplified Chinese, and Korean. The full description is in [OVERVIEW.md](OVERVIEW.md) ([中文](OVERVIEW.zh-CN.md)).

## Install

Needs Paseo 0.21.0 or later, and `git` on the daemon host for worktree badges.

```bash
paseo plugin add git:https://github.com/NightWatcher314/paseo-tree-sidebar.git
```

Then pick **Settings → Sidebar → Sidebar view → Tree Sidebar**. Switch back the same way at any time.

## Privacy

No telemetry and no network requests of its own. It runs read-only `git` for badges, shares one local connection to its own daemon for calls the plugin API lacks (read and unread actions, agent rename, project removal, listing running sub-agents and heartbeat details), and reads a Claude Code task's local `.output` file only while its Background work tab is open. Its state lives in `$PASEO_HOME/tree-sidebar/`. Every command and file is listed in [OVERVIEW.md](OVERVIEW.md#data-access-and-limits).

## More Paseo plugins

Companion plugins from the same author that pair well with Tree Sidebar:

- **[Custom Title](https://github.com/NightWatcher314/paseo-custom-title)** — Customize global workspace title prompts across all workspaces (including non-Git directories), reusing Paseo's Metadata Generation model. Pairs directly with Tree Sidebar's **AI rename** action.
- **[Reply Quote](https://github.com/NightWatcher314/paseo-reply-quote)** — Quote any part of an agent's reply into the composer, with a selection bar on desktop/web and a quote sheet with turn outline on iOS and Android.
- **[Live Browser](https://github.com/NightWatcher314/paseo-live-browser)** — Shared live Chromium browser on the daemon host that agents drive while you watch and take over from desktop or phone.
- **[Usage Bridge](https://github.com/NightWatcher314/paseo-usage-bridge)** — Bridge any executable script into Paseo Usage to track quotas, rolling windows, and balances from relays or custom APIs.
- **[Paseo Loader](https://github.com/NightWatcher314/paseo-loader)** — Replace Paseo's working dot loader with a spinning symbol, cycling status words, and pulsing dots.

## Development

```bash
npm install && npm run typecheck && npm test
paseo plugin add /absolute/path/to/tree-sidebar   # try a local checkout
```

Releases: [RELEASING.md](RELEASING.md). Changes: [CHANGELOG.md](CHANGELOG.md). Client architecture & performance invariants: [docs/architecture-performance.md](docs/architecture-performance.md).

Tree Sidebar began as a fork of [Mr-DooSun/atrium](https://github.com/Mr-DooSun/atrium); Atrium's saved state is picked up on first run. Ideas for mark as read and shared animation loops came from the Project Groups, Agent Observatory and Workspace Organizer plugins.

## License

[MIT](LICENSE)
