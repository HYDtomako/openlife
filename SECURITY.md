# Security Policy

## Security Model & Boundaries

OpenLife is a **local-first** personal workbench. Please understand its trust boundaries before running it:

1. **Loopback-only binding**: The local HTTP server and internal MCP bridge listen exclusively on `127.0.0.1` and require a per-process session token (`x-openlife`) plus same-origin checks and strict CSP headers. Nothing is exposed to the public internet.
2. **Local data & zero telemetry**: All state, memory files, and logs remain on your machine (default `%LOCALAPPDATA%\OpenLife\data\` on Windows). OpenLife does not collect analytics, usage heartbeats, or telemetry.
3. **Outbound traffic**: OpenLife itself does not call cloud backends on your behalf except:
   - Invoking the local AI CLI you choose and sign in to (`codex`, `claude`, or `agy`), which communicates with its respective model provider.
   - Optional user-initiated GitHub integrations and read-only web fetch/search tools (which enforce SSRF protection blocking loopback, `localhost`, `file://`, and private IP ranges).
4. **Self-editing workbench (optional, enabled by default)**:
   - When **Allow assistant to edit workbench source code (self-evolution)** is enabled, proposed edits are generated in an isolated git worktree, statically validated, rehearsed twice in a disposable data directory under Node.js `--permission` filesystem restrictions, and checked by automated tests.
   - Changes are presented as a confirmation card before applying, and can be reverted anytime via the system tray (**Undo last source change** / **Reset to factory baseline**) without losing personal data.
   - However, once you approve a source change, the updated code runs with your local OS user privileges. If you prefer not to let assistants modify application code, disable self-editing in **Settings** (`配置`).
5. **External content & prompt injection**: Because assistants can read web pages, GitHub issues/PRs, or local history when asked, untrusted external text could attempt prompt injection. High-risk operations remain behind explicit approval cards, and sensitive patterns (API keys, tokens, passwords) are redacted from logs and fetched snippets.

## Reporting a Vulnerability

If you discover a security vulnerability in OpenLife, **please do not open a public GitHub issue**.

Instead, use GitHub's **Security Advisories** ("Report a vulnerability") on the repository, or contact the maintainer privately with:
- A clear description of the issue and potential impact
- Steps to reproduce or a minimal proof of concept
- Any suggested fix or mitigation (optional)

We will acknowledge receipt and work on a fix as promptly as possible.
