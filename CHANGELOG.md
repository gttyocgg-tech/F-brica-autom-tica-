# Changelog

All notable changes to this project are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [0.1.0] — 2026-12-05

First public release.

### Added

- **3D office**: isometric, fully procedural office with 10 desks and a lounge, built with
  React Three Fiber; one stylized character per agent and per subagent, with deterministic colors.
- **Agent states**: available, working, waiting, done, error, disconnected and unknown, derived by
  the shared `OfficeEngine` state machine. Errors only come from real failure events; inactivity
  becomes `unknown`.
- **Claude Code integration** through official async command hooks (14 events, including
  `SubagentStart` / `SubagentStop`), with a zero-dependency, privacy-preserving hook script.
- **Local service** (`node:http` + `ws`) on `127.0.0.1:4317`: token-protected ingest
  (`POST /api/events/:provider`), Host/Origin checks, rate and size limits, WebSocket stream at
  `/ws`, `GET /api/health` and `GET /api/state`.
- **Provider adapter interface** with the Claude Code adapter; Codex, OpenCode, Gemini CLI and
  OpenClaw registered as planned stubs.
- **Guided setup** (`npm run setup`): Node check, build, local config with a random token, Claude
  Code detection and hook installation for all projects, one project or skip — with backups.
- **Hook management**: `hooks:install`, `hooks:uninstall`, `hooks:status` with `--scope`,
  `--project`, `--yes` and `--dry-run`; `npm run uninstall` with optional `--purge-data`.
- **Demo mode**: in-browser simulator using the same engine, always labeled
  "DEMO MODE — SIMULATED DATA"; `npm run simulate` for simulated traffic to a running service.
- **Office UI**: sidebar with agents grouped by project/session, filters, agent detail panel with
  recent activity, follow camera, camera controls, settings (quality, animations, labels, language),
  offline overlay with automatic reconnect.
- **Landing page** with an interactive demo preview, install tutorial and Claude Code integration
  guide; GitHub Pages build (`npm run build:pages`, demo only).
- **Internationalization**: English and Brazilian Portuguese.
- **Documentation**: installation, troubleshooting, architecture, privacy, uninstall, Claude Code
  integration, adapters, release checklist.
- **CI** (Ubuntu Node 22/24, Windows Node 22) and GitHub Pages deployment workflows, issue and PR
  templates, Dependabot.

[Unreleased]: https://github.com/vitormenoli/agent-office-3d/compare/v0.1.0...HEAD
[0.1.0]: https://github.com/vitormenoli/agent-office-3d/releases/tag/v0.1.0
