<p align="center">
  <img src="web/mark.svg" alt="OpenLife logo" width="88" />
</p>

<h1 align="center">OpenLife</h1>

<p align="center">
  <strong>A local-first, safely self-editing personal AI workbench (Windows-first · Bring your own local AI CLI)</strong>
</p>

<p align="center">
  <a href="README.md">简体中文</a> | English
</p>

[![Watch the OpenLife demo, 2 minutes 16 seconds](docs/openlife-demo.jpg)](https://raw.githubusercontent.com/HYDtomako/openlife/main/docs/openlife-demo.mp4)

[Watch the demo (MP4, 2:16, Mandarin with Chinese subtitles)](https://raw.githubusercontent.com/HYDtomako/openlife/main/docs/openlife-demo.mp4) · See chef delegate tasks and OpenLife add shared bookmarks across assistants.

---

OpenLife is a local-first personal AI workbench that runs directly on your computer. Talk to your default coordinator assistant (`chef`) or a team of specialized assistants, review outcomes and confirmations on focused cards, and manage goals, schedules, and living memory—all stored locally in SQLite and Markdown on `127.0.0.1`, with no cloud backend and zero telemetry.

> **Status**: OpenLife is an early `v0.1.0` open-source release. It is currently **Windows-first** (the primary UI is in Chinese, with Electron packaging tuned for Windows 10/11). Contributions for **macOS / Linux** support and localization are warmly welcome.

## Highlights

- **Cards, not noisy chat threads**: Organized around `Sessions`, `Suggestions`, `Calendar`, and `Settings`, supporting multi-assistant delegation, scheduled jobs, goal reviews, and tiered proactive check-ins.
- **Bring your own local AI CLI**: Automatically detects and uses local CLIs you are already signed in to—**Codex CLI** (`codex`), **Claude Code** (`claude`), or **Antigravity CLI** (`agy` / `antigravity`)—with live engine re-detection and switching in Settings.
- **Safe self-editing workbench (enabled by default, toggleable anytime)**: Ask your assistant to tweak the UI or build custom personal modules. Edits are prepared in an isolated git worktree, statically validated, rehearsed twice in a disposable data directory under Node.js `--permission` filesystem restrictions, verified by automated tests, and applied only after you confirm on a card. Prefer a static app? Turn self-editing off with one toggle in Settings.
- **Built-in rollback & factory reset**: Failed updates automatically roll back to the previous stable version. The system tray also offers one-click **Undo last source change** and **Reset to factory baseline (keep data)** without touching your personal database.
- **Local living memory**: Assistants silently maintain structured Markdown memory (both bot-scoped and shared, with undo support).
- **Zero telemetry, bundled desktop runtime**: The Windows desktop installer bundles Node.js 24 so you can get started in minutes, and OpenLife sends no analytics or heartbeats.

## Quick Start

### Option 1: Windows Desktop App (Recommended)

1. Download the latest `OpenLife-Setup-x.x.x.exe` (or portable build) from **[GitHub Releases](https://github.com/HYDtomako/openlife/releases)**.
   > Note: Because builds are not yet code-signed, Windows SmartScreen may show a warning on first launch (`More info → Run anyway`). You can also inspect and run directly from source below.
2. Launch OpenLife—it initializes a clean local workbench with the default assistant `chef` and automatically detects installed local AI CLIs.
3. Closing the window minimizes OpenLife to the system tray so schedules and proactive check-ins keep running. Right-click the tray icon to open, roll back, reset to baseline, or quit completely.

### Option 2: Run from Source (Web Mode)

Prerequisites: **Node.js >= 24** and **Git**.

```bash
npm ci
npm run build
npm start
```

On Windows, you can also double-click **OpenLife.cmd** to start and open the local workbench automatically, and stop it with **Stop-OpenLife.cmd** (or `node launcher.mjs --stop`).

### Prerequisite: Local AI CLI Engine

Install and sign in to at least one supported CLI on your machine:

- **Codex CLI** (`codex`)
- **Claude Code** (`claude`)
- **Antigravity CLI** (`agy` / `antigravity`)

If you install or sign in to a CLI after first launch, click **Re-detect engines** on the onboarding card or in Settings.

## Security Model

See [SECURITY.md](SECURITY.md) for the full security model and vulnerability reporting process. Key safeguards:

- **Loopback-only**: Server and internal MCP bridge bind strictly to `127.0.0.1` with a per-process session token (`x-openlife`), same-origin checks, and strict CSP.
- **Layered self-edit gates**: Isolated git worktree → static parse/bundle validation → two cold-start rehearsals under Node.js `--permission` sandbox → automated test suite → human confirmation card → automatic rollback on startup failure.
- **Explicit trade-off**: Once you approve a source edit, the landed code runs with your local OS user privileges. Disable self-editing in Settings if you only want conversation, memory, calendar, and reminders.
- **SSRF & secret redaction**: Built-in web fetch blocks loopback, `localhost`, `file://`, and private IP ranges; logs and snippets redact common API key / token / password patterns.

## Data, Backup & Reset

- **Data directory**:
  - Windows: `%LOCALAPPDATA%\OpenLife\data\` (`openlife.sqlite`, Markdown memory files, `server.log`)
  - macOS: `~/Library/Application Support/OpenLife/data/`
  - Linux: `${XDG_DATA_HOME:-~/.local/share}/openlife/data/`
  - Override anytime via `OPENLIFE_DATA=/path/to/data` (useful for development or clean demo environments).
- **Backup**: Quit OpenLife completely, then copy the entire `data` directory.
- **Rollback / Reset**: Use the system tray menu (**Undo last source change** / **Reset to factory baseline**) or run `Undo-OpenLife.cmd`. Both preserve all personal data.

## Development & Packaging

Requires **Node.js >= 24**:

```bash
npm ci
npm run build
npm test

# Electron desktop development
npm --prefix desktop ci
npm run desktop:dev

# Package Windows desktop builds
npm run desktop:pack
npm run desktop:dist
```

See [CONTRIBUTING.md](CONTRIBUTING.md) for architecture details and contribution guidelines.

## Inspiration & Acknowledgements

OpenLife's card-based multi-agent workflow, approval gates, and self-editing workbench philosophy are heavily inspired by **[mattabate/life-distributable](https://github.com/mattabate/life-distributable)** by [Matt Abate](https://mattabate.com) (MIT License). Huge thanks for the original design inspiration.

Building on that inspiration, OpenLife is an independent implementation written on **Node.js 24 + SQLite + React 19 + Electron**, with its own architecture and design choices:

| Area | `life-distributable` | `OpenLife` |
| --- | --- | --- |
| Platform & setup | Always-on Mac/Linux hub + Tailscale + native Apple apps (requires Xcode / Apple Developer account) | **Windows-first, out of the box**: Electron desktop app with bundled Node 24, no Tailscale required |
| AI engines | Built on Claude Code | Auto-detects and switches across **Codex CLI**, **Claude Code**, and **Antigravity CLI** |
| Self-editing flow | Sessions land commits locally and rebuild | Isolated git worktree + Node `--permission` dual rehearsal + automated tests + approval card + tray rollback/factory reset + one-click toggle to disable |
| Memory & privacy | Tailscale remote access with optional usage heartbeat | Built-in Markdown living memory; **loopback-only (`127.0.0.1`), zero telemetry** |

> Note: OpenLife is an independent open-source project and is not affiliated with `mattabate/life-distributable` or its author.

## License

Released under the [MIT License](LICENSE).
