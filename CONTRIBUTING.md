# Contributing to Agent Office 3D

Thanks for wanting to help! Contributions of every size are welcome: bug reports, fixes, new
provider adapters, translations, office props, documentation and ideas.

By participating you agree to follow our [Code of Conduct](CODE_OF_CONDUCT.md).
Questions and ideas are also welcome in the [community Discord](https://discord.gg/bMq8GC7dJV).

## Ground rules

These are non-negotiable, because they are why people can trust this project:

1. **Privacy first.** Never forward prompts, tool inputs (commands, file contents, edits, search
   patterns, URLs), tool outputs, assistant messages or raw error texts — not even to the local
   service. Whitelist fields; never blacklist.
2. **No telemetry, no runtime network requests.** No analytics, CDNs, remote fonts, remote HDRs or
   remote models. Everything ships in the bundle. (drei `<Environment preset>` and the default
   troika `Text` font fetch from CDNs — do not use them.)
3. **Never interfere with the agent.** Hooks must stay async, exit `0`, print nothing to stdout and
   time out quickly.
4. **Honest states.** `error` only for real failure events; missing information is `unknown`.
5. **Demo data is always labeled** "DEMO MODE — SIMULATED DATA" / "MODO DEMONSTRAÇÃO — DADOS
   SIMULADOS".
6. **Never touch real user settings in tests.** Use temp dirs via `AGENT_OFFICE_HOME` and
   `CLAUDE_CONFIG_DIR` (see `tests/helpers/tmp.ts`).
7. **Original assets only.** 3D models are procedural code. Do not add third-party models,
   textures or code unless the license is compatible and it is listed in
   [ATTRIBUTIONS.md](ATTRIBUTIONS.md).

## Development setup

Requirements: Node.js 22.22.2+ or 24.15+ for development (the tests use vitest 5 and jsdom 31;
CI uses 22 and 24), Git. Running the app alone needs Node.js >= 20.19.

```bash
git clone https://github.com/vitormenoli/agent-office-3d.git
cd agent-office-3d
npm install
npm run dev        # service (auto-restart) + Vite (hot reload) on http://127.0.0.1:5173
```

Without Claude Code you can drive the office with simulated traffic:

```bash
npm run simulate   # clearly simulated events to the running service
```

…or open the in-browser demo at `http://127.0.0.1:5173/#/office?demo=1`.

## Quality checks

```bash
npm run lint
npm run typecheck
npm test
npm run build
npm run build:pages
npm run check      # all of the above
```

CI runs the same steps on Ubuntu (Node 22 and 24) and Windows (Node 22). Please make sure
`npm run check` passes before opening a pull request.

## Project layout

| Path | What lives there |
| --- | --- |
| `shared/` | `protocol.ts` (types) and `engine.ts` (state machine) — shared by server and browser |
| `server/` | Local service, security checks, WebSocket hub, provider adapters |
| `integrations/` | Provider-side integrations (the Claude Code hook script) |
| `scripts/` | setup, start, dev, hooks installer, uninstall, simulator |
| `src/` | React app: `landing/`, `app/` (office UI), `office/` (3D scene), `data/`, `state/`, `i18n/` |
| `tests/` | Node-side tests and fixtures (real, anonymized Claude Code hook payloads) |
| `docs/` | User and contributor documentation |

## Common contributions

### A new provider adapter

Read [docs/adapters.md](docs/adapters.md). In short: implement `ProviderAdapter` in
`server/adapters/<provider>/`, register it in `server/adapters/index.ts`, map only to documented
`NormalizedEvent` kinds, add a fixture with **anonymized** real payloads and tests in `tests/`, and
document installation and the exact fields sent. Open an
[adapter request](https://github.com/vitormenoli/agent-office-3d/issues/new?template=adapter_request.yml)
first so we can discuss the event mapping.

### Translations

UI strings live in `src/i18n/common.ts`, `src/i18n/app.ts` and `src/i18n/landing.ts`
(`en` and `pt-BR`). Every key must exist in every locale; tests check this. The slogan
"Your AI agents. Your virtual office." stays in English on purpose.

### 3D office

Everything is procedural (geometry + materials in code). Keep draw calls and triangle counts modest,
respect the `quality` setting and `prefers-reduced-motion`, and never load remote assets.

## Pull requests

- Keep PRs focused; one topic per PR.
- Describe **what** and **why**, and how you tested it (OS, shell, Node version).
- Add or update tests for behavior changes, and docs for user-visible changes.
- Update [CHANGELOG.md](CHANGELOG.md) under **Unreleased**.
- Use clear commit messages (Conventional Commits are appreciated, e.g. `feat(adapter): …`).

## Reporting bugs

Use the [bug report template](https://github.com/vitormenoli/agent-office-3d/issues/new?template=bug_report.yml).
Include `npm run hooks:status` output, OS, shell, Node and Claude Code versions.
**Never paste your token, prompts or private code.**

Security issues: do **not** open a public issue — see [SECURITY.md](SECURITY.md).

## License

By contributing, you agree that your contributions are licensed under the [MIT License](LICENSE).
