# Release checklist

Maintainer checklist for publishing Agent Office 3D to GitHub and releasing a version.

## 0. First publication of the repository

1. Create the repository **`vitormenoli/agent-office-3d`** on GitHub (public, no template, no
   README/license — they already exist here).
2. Push:

   ```bash
   git init
   git add .
   git commit -m "feat: Agent Office 3D v0.1.0"
   git branch -M main
   git remote add origin https://github.com/vitormenoli/agent-office-3d.git
   git push -u origin main
   ```

   Before the first commit, check that no local data is staged: `git status` must not list
   `.env*`, `.claude/settings.local.json`, `dist*/`, `node_modules/` or any `events*.jsonl`
   (all are in `.gitignore`).

3. Repository settings:
   - **About**: description "Your AI agents. Your virtual office. — Watch AI coding agents work as
     characters in a 3D office, in real time.", website
     `https://vitormenoli.github.io/agent-office-3d/`, topics `claude-code`, `ai-agents`,
     `threejs`, `react-three-fiber`, `3d`, `local-first`, `developer-tools`.
   - **Settings → General → Features**: enable Issues; Discussions optional.
   - **Settings → Code security**: enable **Private vulnerability reporting** (required by
     [SECURITY.md](../SECURITY.md)), Dependabot alerts and security updates.
   - **Settings → Branches**: protect `main` — require pull requests and the CI checks
     (`ci / test (ubuntu-latest, 22)`, `(ubuntu-latest, 24)`, `(windows-latest, 22)`).
   - **Social preview**: upload a 1280×640 image (e.g. a crop of `docs/screenshots/office.png`).

## 1. Enable GitHub Pages

1. **Settings → Pages → Build and deployment → Source: GitHub Actions**.
2. Run the **pages** workflow (Actions tab → *pages* → *Run workflow*), or
   push to `main`.
3. Open <https://vitormenoli.github.io/agent-office-3d/> and verify:
   - the landing page loads with no console errors and no external network requests
     (DevTools → Network, filter by domain);
   - **Try Live Demo** opens `#/office?demo=1` and shows **DEMO MODE — SIMULATED DATA**;
   - switching to PT-BR shows **MODO DEMONSTRAÇÃO — DADOS SIMULADOS**;
   - the "live" option explains that live mode needs the local install;
   - deep links like `#install` scroll to the right section.

## 2. Pre-release checks

- [ ] `npm ci` on a clean clone.
- [ ] `npm run check` passes (lint, typecheck, tests, build, build:pages).
- [ ] CI is green on Ubuntu (Node 22, 24) and Windows (Node 22).
- [ ] Manual test on **Windows** (PowerShell and Git Bash) and on macOS or Linux:
  - [ ] `npm run setup` → project scope on a scratch project → settings backup created;
  - [ ] `npm start` opens `http://127.0.0.1:4317/#/office`;
  - [ ] a new Claude Code session appears; prompts → working; a permission prompt → waiting;
        subagents appear and leave; `Stop` → done → available; closing the session → disconnected;
  - [ ] `npm run hooks:status` is accurate;
  - [ ] `npm run uninstall` removes only Agent Office entries; other hooks untouched.
- [ ] Demo mode and the landing page at 390 px, 768 px, 1280 px and 1920 px widths.
- [ ] Keyboard navigation and visible focus on the landing page and the office UI.
- [ ] No runtime requests to external hosts (DevTools Network) in live and demo mode.
- [ ] Screenshots in `docs/screenshots/` are up to date (see its README).
- [ ] Docs reflect any changed commands, flags or events.

## 3. Version and changelog

1. Pick the version (SemVer). For a release `X.Y.Z`:

   ```bash
   npm version X.Y.Z --no-git-tag-version
   ```

   This updates `package.json` and `package-lock.json` (the UI reads the version at build time).
2. In [CHANGELOG.md](../CHANGELOG.md), move **Unreleased** entries under `## [X.Y.Z] — YYYY-MM-DD`
   and update the compare links at the bottom.
3. Commit: `git commit -am "chore(release): vX.Y.Z"` and open a PR; merge when CI is green.

## 4. Tag and publish

```bash
git checkout main
git pull
git tag -a vX.Y.Z -m "Agent Office 3D vX.Y.Z"
git push origin vX.Y.Z
```

Then **Releases → Draft a new release** → choose the tag → title `vX.Y.Z` → paste the changelog
section → attach screenshots if useful → **Publish release**.

The Pages workflow deploys on every push to `main`; confirm the live demo shows the new version in
the footer.

## 5. After the release

- [ ] Announce in the community Discord (<https://discord.gg/bMq8GC7dJV>).
- [ ] Triage new issues; label adapter requests.
- [ ] Add a fresh `## [Unreleased]` section to the changelog if it was removed.
