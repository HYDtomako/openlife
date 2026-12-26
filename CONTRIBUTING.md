# Contributing to OpenLife

Thank you for your interest in contributing to OpenLife!

## Prerequisites

- **Node.js 24+** (uses built-in `node:sqlite`, `node:test`, and `--permission` rehearsal sandbox)
- **Git** (required for isolated self-evolution worktrees and version history)
- At least one local AI CLI signed in if you want to test live assistant runs (`codex`, `claude`, or `agy`)
- Primary tested platform: **Windows 10/11**. Contributions improving **macOS** and **Linux** support are very welcome!

## Local Development

```bash
npm ci
npm run build
npm test
```

Start the local web workbench (default `http://127.0.0.1:4317`):

```bash
npm start
```

Stop the running background web service:

```bash
node launcher.mjs --stop
```

### Desktop App (Electron)

```bash
npm --prefix desktop ci
npm run desktop:dev
```

Package Windows builds when needed:

```bash
npm run desktop:pack   # unpacked directory
npm run desktop:dist   # Windows NSIS installer
```

> Tip: Use a separate `OPENLIFE_DATA` directory during development or testing so you do not touch your personal workbench data, e.g. `OPENLIFE_DATA=./.dev-data npm start`.

## Project Structure

- `server.mjs` — Local HTTP server, API routes, snapshot streaming, and scheduler loop
- `supervisor.mjs` / `launcher.mjs` — Managed process supervisor (supports safe hot-swap and automatic rollback) and CLI launcher
- `lib/` — Core modules:
  - `agent.mjs`, `conversation.mjs`, `engines.mjs` — Multi-engine CLI adapters and assistant orchestration
  - `domain.mjs`, `store.mjs`, `memory.mjs`, `goals.mjs`, `checkins.mjs` — SQLite storage, Markdown living memory, goals, schedules, and proactive check-ins
  - `evolution.mjs`, `trial.mjs`, `git.mjs`, `versions.mjs`, `features.mjs` — Isolated self-evolution workflow, `--permission` rehearsal, test gate, and rollback
  - `tools.mjs`, `mcp.mjs`, `github.mjs`, `history.mjs` — Local MCP tool bridge, SSRF-protected web tools, GitHub integration, and optional Obelisk history search
- `web/` — React 19 frontend bundled with `esbuild` (`build.mjs`)
- `desktop/` — Electron desktop wrapper with tray controls and bundled Node.js 24 runtime
- `tests/` — Automated tests runnable with `npm test`

## Pull Request Guidelines

1. Keep changes focused and well-scoped.
2. Add or update unit tests in `tests/` for backend logic, security boundaries, or runtime behavior changes.
3. Run `npm run build` and `npm test` before opening a PR and ensure all checks pass.
4. Do not commit local data (`data/`, `*.sqlite`), build outputs (`dist/`, `desktop/release/`), or personal credentials.
