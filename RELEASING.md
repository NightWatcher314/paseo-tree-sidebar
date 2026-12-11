# Releasing

Development and releases happen directly on `github.com/NightWatcher314/paseo-tree-sidebar`, which is what the Paseo plugin registry lists.

1. Work on a branch in its own worktree; open a pull request against `main` on GitHub.
2. Before merging: `npm run typecheck`, `npm run typecheck:tests`, and `npm test`.
3. To try a branch on a host before merging: `paseo plugin update tree-sidebar --ref <commit>`.
4. After merging: `paseo plugin update tree-sidebar --ref <main commit>`, then check `paseo plugin ls` shows it running.

If `plugin update` fails with "Plugin compiler worker disconnected", the daemon is older than the
installed Paseo CLI; restart the daemon (`paseo restart`) and update again.

## Publishing a release

1. Bump `version` in `package.json` and `package-lock.json`, and turn `[Unreleased]` in
   `CHANGELOG.md` into the new version. Merge to `main`.
2. Tag `main` and push the tag to GitHub:

   ```bash
   git fetch origin
   git tag -a v<version> origin/main -m "Tree Sidebar <version>"
   git push origin v<version>
   ```

3. Try it: `paseo plugin add git:https://github.com/NightWatcher314/paseo-tree-sidebar.git --ref v<version>`
   on a throwaway daemon home. Start that daemon with `paseo daemon start --home <dir>` and unset
   `PASEO_AGENT_ID`/`PASEO_WORKSPACE_ID` when running inside Paseo. A fresh home has no
   `"pluginsEnabled": true` in `config.json`, so the plugin lists as `disabled` until you add it
   and restart; `paseo plugin ls --home <dir>` should then show `running`.
4. Registry: Git listings do not update themselves. While a review PR is open, reply on it with
   the new tag and commit; after the listing is published, submit the update with the
   "Submit a plugin" form at `github.com/getpaseo/plugins` (title "Update Tree Sidebar to v<version>").

The release process of the upstream project this began from (Mr-DooSun/atrium) does not apply here.
