# Tree Sidebar for Paseo

Find a conversation, follow the work it started and switch back to an open file in [Paseo](https://paseo.sh). Each workspace has one home in its project. A task sent to another workspace leaves a shortcut under the workspace that started it.

![Release dashboard with two tasks sent to the API project and release-notes.md selected in Open panels](assets/listing-01-workspace.jpg)

[User guide](OVERVIEW.md) · [中文使用说明](OVERVIEW.zh-CN.md) · [Changelog](CHANGELOG.md)

## Install

Requires Paseo 0.21.0 or later. Worktree badges also need Git on the daemon host.

```bash
paseo plugin add git:https://github.com/NightWatcher314/paseo-tree-sidebar.git
```

Choose **Settings → Sidebar → Sidebar view → Tree Sidebar**. Switch back from the same menu. The interface follows Paseo’s language in English, Simplified Chinese and Korean.

## Navigate a workspace

| To do this | Use this control |
| --- | --- |
| Open the main chat | Select the workspace title. Right-click or long-press another chat and choose **Set as main chat** to change the destination. |
| Resume a file or browser | Choose **Return to last view** from the workspace menu. |
| Inspect a task | Hover over or long-press the activity button on the right. Select the button to expand or collapse the tree. |
| Follow work into another project | Select the shortcut marked ↗. Its icon identifies the destination chat’s provider. |
| Switch files or terminals | Expand **Open panels**. The selected item stays in place and the list stays open. Matching filenames show their directories. |

**Open panels** includes terminals and scripts in the default child-row mode. For workspaces on the plugin host it also shows this device’s open files, HTML previews, browser panels, diffs and pull requests. Live Browser manages the web pages inside its panel.

## Find and organize work

- Search with `Mod+Shift+F`. Combine status, provider and host filters, or focus a branch to search just its descendants. Status counts show distinct workspaces.
- Pin a workspace above projects to move it out of the tree. Unpin it to restore its project pin or original branch. Individual chat pins stay inside their workspace.
- Same-project dispatches nest under the workspace that started them. Turn off **Nest dispatches in the same project** to show them side by side. Cross-project dispatches use ↗ shortcuts.
- Open **Sort and display** to order projects separately from workspaces and chats. Choose **Reorder** to try a manual order and **Done** to save it. [See the controls](assets/listing-02-order.jpg).
- Enable **Show last activity** in **Sort and display**. Open **More sidebar settings → All sidebar settings** for density, text size and folding. [Preview the settings](assets/listing-03-settings.jpg).

## Review activity and archives

The activity button shows requests for input, failures and progress together. Open its details for scheduled tasks and next run times. Open a background task to inspect Claude Code shell or monitor output, or review heartbeat history.

**Closed** groups finished branches. **Inactive** collects empty or quiet workspaces. Review the scope before archiving. Closed-group archive skips cross-workspace shortcuts. Inactive batches skip open panels, active browsers and workspaces whose browser activity could not be verified. Supported hosts offer **Undo** for ten seconds after a workspace archive.

## Privacy

Tree Sidebar collects no telemetry. It uses Paseo’s daemon and connected hosts for workspace data and task actions, runs read-only Git commands for worktree badges and reads local Claude Code output while the task panel is open. Sidebar state lives in `$PASEO_HOME/tree-sidebar/`. See [Data access and limits](OVERVIEW.md#data-access-and-limits).

## More Paseo plugins

Companion plugins from the same author that pair well with Tree Sidebar:

- **[Custom Title](https://github.com/NightWatcher314/paseo-custom-title)** — Customize global workspace title prompts across all workspaces (including non-Git directories), reusing Paseo's Metadata Generation model. Pairs directly with Tree Sidebar's **AI rename** action.
- **[Reply Quote](https://github.com/NightWatcher314/paseo-reply-quote)** — Quote any part of an agent's reply into the composer, with a selection bar on desktop/web and a quote sheet with turn outline on iOS and Android.
- **[Live Browser](https://github.com/NightWatcher314/paseo-live-browser)** — Shared live Chromium browser on the daemon host that agents drive while you watch and take over from desktop or phone.
- **[Usage Bridge](https://github.com/NightWatcher314/paseo-usage-bridge)** — Bridge any executable script into Paseo Usage to track quotas, rolling windows, and balances from relays or custom APIs.
- **[Paseo Loader](https://github.com/NightWatcher314/paseo-loader)** — Replace Paseo's working dot loader with a spinning symbol, cycling status words, and pulsing dots.

## Development

```bash
npm ci
npm run typecheck && npm run typecheck:tests && npm test
paseo plugin add /absolute/path/to/tree-sidebar   # try a local checkout
```

See the [release process](RELEASING.md) and [client architecture guide](docs/architecture-performance.md).

For performance work, [compare with Paseo's built-in sidebar](docs/sidebar-benchmark.md) on the same client and data.

Tree Sidebar began as a fork of [Mr-DooSun/atrium](https://github.com/Mr-DooSun/atrium); Atrium's saved state is picked up on first run. Ideas for mark as read and shared animation loops came from the Project Groups, Agent Observatory and Workspace Organizer plugins.

## License

[MIT](LICENSE)
