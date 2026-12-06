# Uninstall

Agent Office 3D only touches three things on your machine:

1. **Hook entries** in the Claude Code settings files you chose (user and/or project scope).
2. **Its data folder**, `~/.agent-office-3d/` (or `$AGENT_OFFICE_HOME`): `config.json` (port and
   token), `bin/claude-code-hook.mjs`, `backups/`, `installations.json`.
3. **The cloned repository** folder.

## Remove everything (recommended)

From the repository folder:

```bash
npm run uninstall
```

It:

- finds every settings file where Agent Office hooks were installed (tracked in
  `~/.agent-office-3d/installations.json`, plus your user settings);
- **backs up** each file to `~/.agent-office-3d/backups/` before changing it;
- removes **only** hook handlers whose command contains `agent-office-3d`, and drops a matcher
  group, event list or `hooks` object only if our removal left it empty — your own hooks and other
  settings keep their values and key order. The file is rewritten as 2-space JSON with LF line
  endings, so custom whitespace is normalized (and an empty `"hooks": {}` you had before is
  dropped). Use the backup in `~/.agent-office-3d/backups/` for a byte-exact restore;
- deletes the copied hook script;
- asks before deleting the data folder (keep it if you want the backups).

Also delete the data folder (config, token, backups) without asking:

```bash
npm run uninstall -- --purge-data
```

Non-interactive: add `--yes`.

Finally, stop `npm start` if it is running and delete the cloned folder.

## Remove only the hooks

Keep the app (for demo mode, for example) but stop receiving Claude Code events:

```bash
npm run hooks:uninstall                                        # everywhere they were installed
npm run hooks:uninstall -- --scope user                        # only ~/.claude/settings.json
npm run hooks:uninstall -- --scope project --project ../my-app # only one project
npm run hooks:uninstall -- --purge                             # also delete the copied hook script
```

Check the result:

```bash
npm run hooks:status
```

Already running Claude Code sessions keep the hooks they loaded at startup until they are
restarted. Because the service is no longer running (or the hook script is gone), those hooks do
nothing in the meantime — they never block Claude Code.

## Temporarily disable instead

Set `AGENT_OFFICE_DISABLED=1` in the environment that launches Claude Code; the hook exits
immediately. Unset it to re-enable.

## Manual removal

If the repository is already gone:

1. Open your Claude Code settings file(s):
   - user: `~/.claude/settings.json` (or `$CLAUDE_CONFIG_DIR/settings.json`)
   - project: `<project>/.claude/settings.local.json` or `<project>/.claude/settings.json`
2. Inside `"hooks"`, delete every handler whose `"command"` contains `agent-office-3d`. Remove an
   event list only if it becomes empty. Keep the file valid JSON.
3. Delete `~/.agent-office-3d/` (Windows: `%USERPROFILE%\.agent-office-3d`).

```powershell
# Windows PowerShell
Remove-Item -Recurse -Force "$HOME\.agent-office-3d"
```

```bash
# macOS / Linux / Git Bash
rm -rf ~/.agent-office-3d
```

## Restoring a backup

Backups are named `<ISO timestamp>-<original path with separators replaced>.json` in
`~/.agent-office-3d/backups/`. To restore, copy one back over the original settings file. A
`*.missing.json` marker means the file did not exist before Agent Office created it — restoring
means deleting that file.
