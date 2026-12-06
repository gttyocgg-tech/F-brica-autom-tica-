# Installation

This guide installs Agent Office 3D and connects it to Claude Code. Windows (PowerShell) comes
first; macOS and Linux follow. The commands are the same everywhere — only prerequisites differ.

> Just want to look? The [hosted demo](https://vitormenoli.github.io/agent-office-3d/) runs
> entirely in your browser and needs no installation.

## Prerequisites

| Tool | Version | Needed for |
| --- | --- | --- |
| Node.js | **>= 20.19** (LTS 22 or 24 recommended) | everything; the test suite (`npm test`, `npm run check`) needs **22.22.2+ or 24.15+** |
| npm | comes with Node.js | everything |
| Git | any recent version | cloning the repository |
| Claude Code | **>= 2.1** | live mode (real agents). Not needed for demo mode |
| Browser | recent Chrome, Edge, Firefox or Safari with **WebGL** enabled | viewing the office |

Check what you have:

```bash
node --version
npm --version
git --version
claude --version
```

## Windows (PowerShell)

1. **Install Node.js** (LTS) from <https://nodejs.org/> or with winget:

   ```powershell
   winget install OpenJS.NodeJS.LTS
   winget install Git.Git
   ```

   Close and reopen the terminal so `node`, `npm` and `git` are on your `PATH`.

2. **Clone and install**:

   ```powershell
   git clone https://github.com/vitormenoli/agent-office-3d.git
   cd agent-office-3d
   npm install
   ```

   If PowerShell reports `npm.ps1 cannot be loaded because running scripts is disabled on this
   system`, either use `npm.cmd` (for example `npm.cmd install`, `npm.cmd run setup`,
   `npm.cmd start`) or allow locally created scripts for your user:

   ```powershell
   Set-ExecutionPolicy -Scope CurrentUser -ExecutionPolicy RemoteSigned
   ```

3. **Run the guided setup**:

   ```powershell
   npm run setup
   ```

4. **Start the office**:

   ```powershell
   npm start
   ```

5. **Open a new Claude Code session** in another terminal, in any project folder:

   ```powershell
   cd C:\path\to\your\project
   claude
   ```

Notes for Windows:

- Claude Code runs hooks through its own shell (Git Bash when available, otherwise PowerShell
  depending on your setup). The hook command is `node "C:/Users/you/.agent-office-3d/bin/claude-code-hook.mjs" --agent-office-3d`
  — forward slashes and quotes make it work in both. `node` must be on the `PATH` of that shell:
  run `node --version` in Git Bash to confirm.
- The service listens on `127.0.0.1` only, so Windows Defender Firewall should not need an
  exception. If it asks anyway, you can deny access to public networks.
- Paths with spaces or non-ASCII characters in your user folder are supported. If you ever hit a
  path issue, set `AGENT_OFFICE_HOME` to a simple folder **inside your user profile**, such as
  `%LOCALAPPDATA%\agent-office-3d`, and run setup again. Do not use a new folder directly under
  `C:\` (like `C:\agent-office`): it inherits permissions that let every signed-in user modify it,
  so another account could replace the hook script that Claude Code runs as you, or read your
  token.

## macOS and Linux

1. Install Node.js >= 20.19 (for example with [nvm](https://github.com/nvm-sh/nvm),
   [fnm](https://github.com/Schniz/fnm), Homebrew `brew install node`, or your distribution's
   NodeSource package) and Git.
2. Then:

   ```bash
   git clone https://github.com/vitormenoli/agent-office-3d.git
   cd agent-office-3d
   npm install
   npm run setup
   npm start
   ```

3. Open a new Claude Code session in another terminal (`claude`).

> **nvm / fnm users:** Claude Code runs hooks in a non-interactive shell. Make sure `node` is
> available there too (for example by having your version manager initialize in `~/.zshenv` /
> `~/.bashrc`, or by setting a default version: `nvm alias default 22`).

## What `npm run setup` does

1. Checks Node.js (>= 20.19) and npm.
2. Builds the web app (`dist/`) and the local service (`dist-server/`).
3. Creates `~/.agent-office-3d/config.json` with the port (`4317`) and a **random local token**.
   The token is never printed.
4. Detects Claude Code.
5. Asks where to install the hooks:
   - **All projects** → `~/.claude/settings.json` (or `$CLAUDE_CONFIG_DIR/settings.json`)
   - **One project** → `<project>/.claude/settings.local.json` (personal settings, normally
     git-ignored; the installer does not edit `.gitignore`, so check `git status` if the file is
     new)
   - **Skip** → nothing is written; run `npm run hooks:install` later
6. Before writing, shows exactly which file changes and **backs it up** to
   `~/.agent-office-3d/backups/`.
7. Prints the next steps.

Non-interactive options:

```bash
npm run setup -- --yes --scope user
npm run setup -- --yes --scope project --project ../my-app
npm run setup -- --skip-hooks
```

Hooks can also be managed directly:

```bash
npm run hooks:install -- --scope project --project ../my-app
npm run hooks:install -- --scope user --dry-run   # preview, write nothing
npm run hooks:status
```

All flags and the exact JSON that gets added are documented in
[claude-code-integration.md](claude-code-integration.md).

## Verifying the installation

1. Check the hooks and the service:

   ```bash
   npm run hooks:status
   ```

   It shows where hooks are installed, the config path and whether the service answers on
   `127.0.0.1:4317`.

2. Inside a **new** Claude Code session, run `/hooks`. You should see entries whose command ends
   with `--agent-office-3d`.

3. With `npm start` running, open `http://127.0.0.1:4317/#/office`. When you send a prompt in
   Claude Code, a character appears and starts working.

4. Optional — test the UI without Claude Code:

   ```bash
   npm run simulate
   ```

   This sends clearly simulated events to the running service.

## Updating

```bash
cd agent-office-3d
git pull
npm install
npm run setup -- --rebuild
```

`--rebuild` forces a fresh build (setup otherwise reuses an existing one). Your config and token
are kept. Choose the same hook scope as before: reinstalling refreshes the copied hook script and
never duplicates entries. Then restart `npm start` and start new Claude Code sessions.

## Next steps

- [Troubleshooting](troubleshooting.md)
- [Claude Code integration](claude-code-integration.md)
- [Privacy](privacy.md)
- [Uninstall](uninstall.md)
