---
title: Local Server and API
nav_title: Local Server
description: Startup flags, access control, REST surface, and chat WebSocket of the local server.
order: 2
---

# Local Server and API

The local server is the runtime boundary between Desktop, the H5 browser client, and the Claude CLI. It provides REST APIs, the chat WebSocket, provider protocol translation, and Desktop web assets. The packaged Desktop app manages it automatically. Start it manually only for source development, headless deployment, or a custom client.

## Start the server

From the repository root:

```bash
bun run src/server/index.ts
```

It listens on `127.0.0.1:3456` by default. Check readiness with:

```bash
curl http://127.0.0.1:3456/health
```

Response shape:

```json
{
  "status": "ok",
  "timestamp": "2026-01-01T00:00:00.000Z"
}
```

`/health` is an always-public startup probe. A successful response does not prove that another endpoint is authenticated.

## Startup order

`Bun.serve` binds the port before local index startup begins:

1. The port is bound; from here the operating system accepts TCP connections.
2. In the same synchronous call, background index startup begins. The session projection opens SQLite and reads `source_files` before its first `await`; the full-text backfill follows later.
3. `/health` is answered once that synchronous part returns to the event loop. It does not wait for discovery, projection, or backfill; the file watchers that follow open 25 project directories at a time and yield in between. REST requests that need the index await `localIndexCoordinator.start()` inside `fetch`.

Before any of this, `startServer` logs `[Server] modules loaded <ms> ms after process start; binding <host>:<port>`. In the desktop sidecar, the time between `[claude-sidecar] starting server mode` and that line is module loading; whatever follows until `[Server] Claude Code API server running` is startup work.

Binding first does not make `/health` answer sooner, because HTTP still waits for the synchronous part. What it changes is what the host can see: with the old order the port stayed unbound for the whole synchronous pass, which looked like a dead process. Now an open port with a silent `/health` reads as "alive but busy", and the desktop host words its timeout accordingly.

Index rebuilds are resumable: every transcript commits its own transaction, so work already committed survives a restart. The first launch after a parser version bump (for example v12 → v13) re-projects every transcript, which scales with transcript volume. The first full sweep after startup logs `[local-index]` phase lines: `opening`, `opened`, `ready to reconcile`, `rebuilding <n> sources`, `discovery start`, `reprojected <n> sources (<checked>/<known> checked)` at most every 5 s, `discovery complete`, and `activity backfill start/complete`. Progress counts only files that were actually re-read. The periodic safety sweeps that follow stay silent unless they re-read files, and then log a single `discovery complete` line. The lines go to stdout, which the desktop host keeps in its diagnostics log and in the `Recent server logs` section of the startup-failure dialog.

The index is also the read model for writers outside this server: a terminal `claude` on the same machine only appends to the JSONL. After a watcher-directed re-projection commits, `localIndexCoordinator` calls `setSourceChangeListener` once per batch, and `src/server/services/transcriptChangeNotifier.ts` folds those into a `session_transcript_changed` hint frame sent only to WebSocket clients subscribed to that session. The frame carries no message body — REST history stays authoritative — and is suppressed while this server is streaming a turn for the session (`hasLiveUserTurnForClient`), since the client would only reload output it is already receiving.

## Startup options

| Option | Environment variable | Default | Description |
|--------|----------------------|---------|-------------|
| `--host <host>` | `SERVER_HOST` | `127.0.0.1` | Listen address |
| `--port <port>` | `SERVER_PORT` | `3456` | HTTP and WebSocket port |
| `--mode <local\|remote>` | `CC_HAHA_SERVER_MODE` | `local` | Runtime mode; `remote` enables mandatory auth and remote desktop management |
| `--workspace-root <dir>` | `CC_HAHA_WORKSPACE_ROOTS` | Empty | Additional workspace root exposed to filesystem browse/mkdir APIs (repeatable) |
| `--cli-path <path>` | `CLAUDE_CLI_PATH` | Automatically resolved | CLI started by the server |
| `--auth-required` | `SERVER_AUTH_REQUIRED=1` | Off | Require explicit authentication for capability endpoints |

Command-line host and port values take precedence over environment variables. Keep the loopback address for development. Listening on `0.0.0.0` accepts external connections but does not configure H5 authorization, TLS, or a reverse proxy.

### Standalone server CLI and admin tokens

For headless deployments on Ubuntu, Docker, or a LAN server, use the `claude-haha server` subcommands to manage the server and remote desktop admin tokens:

```bash
# Create a named admin token (printed once in plaintext; persisted as a SHA-256 hash)
claude-haha server token create --name "macbook-pro"
claude-haha server token list
claude-haha server token revoke <token-id>

# Generate a 5-minute single-use pairing code, cchaha://connect URI, and terminal QR code
claude-haha server pair

# Start the standalone remote server (supervises configured IM adapters by default; pass --no-adapters to disable)
claude-haha server start --host 127.0.0.1 --port 3456 --workspace-root /workspace

# Probe a running server's health, protocol version, and host metadata
claude-haha server status --url http://127.0.0.1:3456 --token <admin-token>
```

You can also supply a static admin token via `CC_HAHA_SERVER_ADMIN_TOKEN`, or connect Browser Use to an external / Docker Chromium sidecar via `CC_HAHA_CHROME_CDP_URL` (for example `http://cc-haha-browser:9222`) and `CC_HAHA_CHROME_NO_SANDBOX=1`. When starting in `remote` mode or on a non-loopback address with zero configured admin tokens, the server automatically generates a one-time `bootstrap` token and prints it to stdout. For Docker, one-line installer, Mac mini Host Mode, and secure public access steps, see [Cloud Deployment and Remote Connection](../server/index.md).

### Remote mode architecture and communication flow

The 4-layer architecture and security boundaries between a remote Desktop client and `Bun.serve` (running either as a Mac Host Mode sidecar or a standalone Linux server):

![CC-Haha Server Mode 4-layer technical architecture diagram: Electron client, encrypted transport boundary, Bun.serve core, and remote runtime (Chinese diagram)](../../images/server/03-server-mode-architecture.png)

The end-to-end communication sequence covering one-time pairing, 30-second single-use `ws-ticket` WebSocket setup, Browser Live View, and headless OAuth loopback relay:

![CC-Haha Server Mode communication sequence diagram: 10-second pairing, REST and 30-second ws-ticket WebSocket flow, Browser Live View, and OAuth loopback relay (Chinese diagram)](../../images/server/02-server-mode-sequence.png)

## Serve the H5 client

For a source launch, build the Desktop web assets first:

```bash
cd desktop
bun run build
cd ..
bun run src/server/index.ts
```

`bun run build` ends by exporting the phone app (`mobile/`) as a web app into `desktop/dist/m`, so run `bun install` in `mobile/` first. Phone and tablet browsers move to `/m/` once the desktop H5 entry has verified the token or finished remote pairing; the server answers reloads under `/m/*` with `dist/m/index.html`. Without a `dist/m` build, pages under `/m/*` redirect back to `/` and the entry keeps the desktop app's own phone layout.

The server automatically finds `desktop/dist` in the repository. When starting from another directory, provide the absolute build path:

```bash
CLAUDE_H5_DIST_DIR=/absolute/path/to/desktop/dist \
  bun run /absolute/path/to/src/server/index.ts
```

| Variable | Description |
|----------|-------------|
| `CLAUDE_H5_DIST_DIR` | H5 build directory; it must contain `index.html` |
| `CLAUDE_H5_PUBLIC_BASE_URL` | Fixed public server URL |
| `CLAUDE_H5_AUTO_PUBLIC_URL=1` | Try to derive a LAN URL while H5 access is enabled |

Configure the H5 token and exact allowed browser origins in **Settings → Phone connection → Same Wi-Fi**. Treat the token like an API key and regenerate it to revoke existing browser access.

## Access control

The server classifies the source of each request before granting access to a capability path:

| Request | Default behavior |
|---------|------------------|
| `GET /health` | Public startup probe |
| H5 shell and static assets | Public bootstrap content; they do not contain session data |
| Direct loopback request | Trusted only when client address, Host, and Origin are local and no proxy-trace header is present |
| Remote capability request while H5 is disabled | Denied for `/api`, `/proxy`, `/ws`, and file capabilities |
| Remote capability request while H5 is enabled | Requires a valid H5 token and an allowed browser Origin (restricted browser boundary) |
| Remote Desktop request with Server Admin Token | Authenticated against `server-auth.json` or `CC_HAHA_SERVER_ADMIN_TOKEN` and granted `remote-desktop` management access independent of H5 toggle or Origin allowlist |
| `--auth-required` / `SERVER_AUTH_REQUIRED=1` | Requires explicit authentication for capability endpoints even when H5 is disabled |

A TCP peer address of `127.0.0.1` does not prove that the end user is local. A reverse proxy must preserve the public `Host` or send at least one of `Forwarded`, `X-Forwarded-*`, `X-Real-IP`, or `Via`, allowing the server to distinguish proxied traffic from direct loopback traffic.

### Passing tokens

- REST, provider proxy, and file endpoints: `Authorization: Bearer <token>`
- Browser WebSocket: `/ws/<session-id>?token=<token>`

H5 mode uses the token generated in Settings. Explicit `--auth-required` mode can also accept a bearer token equal to the server's `ANTHROPIC_API_KEY`, but exposing a model credential for remote access is discouraged. Prefer H5 with its separate token.

CORS restricts browser access to responses; it is not authentication. It does not make a non-browser client safe.

## HTTP API surface

Business REST APIs live under `/api/*` and cover:

- sessions, conversations, search, and filesystem access;
- settings, permissions, models, effort, and providers (including batch import `POST /api/providers/import` and headless OAuth completion endpoints);
- agents, tasks, teams, and scheduled tasks;
- skills (including `POST /api/skills/upload` and delete), plugins, the market, and MCP (including `POST /api/mcp/preflight`);
- IM adapters, Browser Use (including `POST /api/browser-use/chrome/connect-cdp`, `POST /api/browser-use/takeover/request`, and `/ws/browser-use-live/:tabId`), and Computer Use;
- one-time server pairing and admin token management (`/api/server-pair/*`, `/api/server-auth/tokens*`);
- diagnostics, Doctor, activity statistics, memory, and traces;
- H5 access control.

For exact request and response shapes, use the current handlers under `src/server/api/`. The internal `/sdk/<session-id>` WebSocket is used by the Claude CLI process started by the server; it is not a third-party client API.

`/proxy/*` is the provider protocol-translation boundary and depends on runtime authentication and model-routing state. Do not expose it as a general-purpose stateless OpenAI proxy.

## Chat WebSocket

Clients connect to:

```text
ws://127.0.0.1:3456/ws/<session-id>
```

Common client messages include:

- `user_message` and `stop_generation`;
- `permission_response` and `computer_use_permission_response`;
- `set_permission_mode` and `set_runtime_config`;
- `sync_state` and `prewarm_session`;
- `ping`.

The server sends connection and session state, text deltas, thinking, tool calls and results, permission requests, retry or fallback state, errors, task or team updates, and `pong`. Use `src/server/ws/events.ts` as the complete field contract.

The Desktop client sends a ping every 30 seconds and reconnects if no pong arrives within 10 seconds. Reconnect delay is capped at 30 seconds; it does not stop permanently after a fixed number of attempts. A custom client should reconnect, resynchronize state, and ignore unknown fields added to future messages.

## Reverse-proxy checklist

For remote use:

1. Enable H5 on the server, generate a separate token, and configure exact allowed origins.
2. Use HTTPS so the token is never sent over a public network in cleartext.
3. Proxy static assets, `/api/*`, `/proxy/*`, and `/ws/*`.
4. Enable WebSocket upgrade for `/ws/*`.
5. Preserve the public Host and standard proxy headers.
6. Do not expose the internal `/sdk/*` path.

## Troubleshooting

| Symptom | Check |
|---------|-------|
| Port does not bind | Whether `SERVER_PORT` is occupied and contains a valid number |
| `/health` works but an API returns `403` | The request is classified as remote while H5 is disabled |
| API or WebSocket returns `401` | H5 token is missing or stale, or the WebSocket lacks a query token |
| Browser reports CORS | The page's exact Origin is in the H5 allowed-origin list |
| WebSocket reconnects repeatedly | Proxy upgrade support, token forwarding, and proxy idle timeouts |
| Page returns `404` | `desktop/dist` was not built or `CLAUDE_H5_DIST_DIR` is wrong |
| Remote traffic is treated as local | The proxy removed both the public Host and every proxy-trace header |
