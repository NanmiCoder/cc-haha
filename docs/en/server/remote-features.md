---
title: After Connecting: Sync Config, Headless OAuth, and Remote Browser
nav_title: Remote Features
description: Onboard a brand-new server in minutes — one-click local config sync for providers, Skills, and MCP, headless remote OAuth sign-in, Remote Browser Use with Live View takeover, IM bots, and capability comparison.
order: 4
---

# After Connecting: Sync Config, Headless OAuth, and Remote Browser

A freshly deployed Linux or Docker server starts empty with zero providers, Skills, or MCP servers. Right after pairing and switching to the remote node, follow these steps to bring your setup over in two minutes.

## One-Click Local → Server Config Sync {#sync}

When you switch to a remote server that has zero configured providers, **Settings → Server & Cloud** shows an onboarding banner automatically — click **Sync Now** (or click **Sync Local Config** on the active node row anytime):

### 1. API Key Model Providers

- Pick which third-party API providers to import in batch; duplicates are skipped automatically by name and base URL.
- **Unreachable local targets filtered**: local-only runtimes such as Ollama and LM Studio are excluded automatically, and any `127.0.0.1` loopback proxy configured on a provider is stripped so the server does not fail trying to call your laptop's proxy.
- **Private LAN IP reminder**: if a provider's base URL or manual proxy points to a private home/office IP (such as `192.168.x.x`), a public cloud VM cannot reach it — update it to a server-reachable address before syncing.
- **Per-item fault tolerance**: if one legacy entry fails validation, the rest of the batch still imports cleanly while the failed item reports its exact reason.

### 2. Skills (Automatic Compatibility Routing)

The wizard scans your local Skills and categorizes them so host-specific scripts don't silently break on a Linux VM:

- **Marketplace reinstall**: Skills installed from the catalog carry their source and author metadata so the remote server reinstalls a clean, platform-appropriate copy.
- **Pure Markdown upload**: custom Markdown-only Skills (with ASCII alphanumeric / `._-` directory names) are selected by default and uploaded straight to remote `~/.claude/skills/`.
- **Script review required**: Skills containing `.sh` / `.py` / `.js` scripts or OS-specific commands (such as macOS `osascript` or `open`) stay **unchecked by default** with warnings so you can verify remote runtime dependencies first.

### 3. MCP Servers (With Remote Preflight)

Opening the wizard runs `POST /api/mcp/preflight` against the remote server:

- **Remote `http` / `sse` MCP**: endpoints without a local shell `headersHelper` show as **Ready**; entries using `headersHelper` require manual review to verify the script exists on the server.
- **Local `stdio` MCP**: preflight checks whether required binaries (`npx`, `uvx`, `python3`, etc.) exist on the remote host and flags arguments or environment variables pointing at local laptop paths (`/Users/...`, `C:\Users\...`) that won't exist on Linux.

### 4. Portable Preferences

Optionally sync language, default permission mode, and effort level without touching server workspace paths.

:::tip Hit HTTP 413 when syncing a large Skill through Nginx?
Base64-encoded Skill bundles with images can exceed Nginx's default 1 MB limit. Make sure `client_max_body_size 32m;` is set in your Nginx config — see [Nginx Reverse Proxy](./network-https.md#https-proxy).
:::

## Headless Remote Official Sign-In (OAuth) {#oauth}

For security, local **Claude / ChatGPT / Grok / DeepSeek** OAuth tokens are never copied between machines. Instead, stay connected to the remote server, open **Settings → Providers**, and sign in directly — no browser is required on the Linux server:

- **Claude Official**: clicking Sign In opens the authorization page in your **laptop's browser** (use **Copy authorization link** if it does not open automatically). Complete authorization, then paste the displayed `code#state` code back into Desktop to finish remote sign-in.
- **ChatGPT / Grok / DeepSeek Official**: Desktop opens a temporary local callback relay (Loopback Relay) on your laptop. After you sign in in your laptop's browser, Desktop securely forwards the callback to the remote server automatically. If a strict network blocks the automatic redirect, paste the full callback URL from your browser address bar into the fallback input.

:::warning Overseas official sign-in on Mainland China cloud VMs
The loopback relay only removes the need for a browser on the server; the **remote server itself** still exchanges the authorization code with Anthropic / OpenAI / xAI to obtain the token. If your cloud VM is in Mainland China and cannot reach those endpoints directly, first configure a working HTTP/HTTPS proxy for the remote server under **Settings → General → Network** while connected to the remote node, then sign in.
:::

## Remote Browser Use & Interactive Live View {#browser-use}

Because the built-in Workspace Browser only lives inside a local Electron window, Remote mode uses **Managed Chrome / Chromium** on the server paired with an interactive Live View modal for logins and CAPTCHAs:

### 1. Prepare Chrome / Chromium on the server

- **Docker Compose**: launch with `--profile browser` to run the isolated `cc-haha-browser` sidecar, pre-wired via `CC_HAHA_CHROME_CDP_URL=http://cc-haha-browser:9222` (the server resolves container DNS names to IP literals automatically to satisfy Chromium's DevTools `Host` header check).
- **One-line Linux installer**: pass `--with-browser` to install headless Chromium together with `fonts-noto-cjk` CJK fonts; or install Chromium / Google Chrome manually, then enable **Browser Use** and **Auto-launch Managed Chrome on demand** in **Settings → Browser Use**.
- **External CDP sidecar**: enter any `http://<host>:9222` endpoint under **Settings → Browser Use → External / Sidecar CDP Endpoint** and click **Connect CDP**.

### 2. Handle logins and CAPTCHAs with Live View

1. Whenever an agent operates remote Chrome or pauses for a login/verification takeover, click **Live View** (or **Open Live View to Take Over**).
2. Desktop streams the remote viewport over WebSocket — click buttons, drag sliders, type credentials, scroll, or change the URL right inside the modal.
3. Click **Done, continue** to hand the authenticated session back to the agent. If your network blips, the modal shows a clear disconnect overlay with a one-click reconnect button.

## Remote IM Bots and Local Runtime Lifecycle

- **Remote IM bots (Feishu / WeChat / DingTalk / Telegram / Slack, etc.)**: adapters configured while connected to a remote node are supervised by the remote server with automatic exponential-backoff restarts, staying online 24/7 after you close your laptop.
- **Zero local overhead on cold launch**: if a remote profile was active when you last quit Desktop, launching Desktop again **skips starting** the local sidecar server and local IM adapters completely.
- **Switching from Local to Remote**:
  - Automatically stops the local sidecar if local has zero active sessions and no active Cloudflare phone tunnel;
  - Prompts whether to **Keep local running & switch** or **Stop local runtime & switch** whenever local tasks or a phone tunnel are active.

## Full Capability Comparison in Remote Mode

| Capability | Linux / Docker Standalone Server | Mac mini Desktop Host Mode |
|---|---|---|
| Sessions, subagents, workflows, scheduled tasks | Runs on remote server; closing laptop never interrupts work | Runs on Mac mini; closing laptop never interrupts work |
| Project picker & folder creation | Remote filesystem tree + inline `mkdir` | Remote filesystem tree + inline `mkdir` |
| Drag-and-drop / pasted images & documents | Uploaded inline to the remote session | Uploaded inline to the remote session |
| Providers, Skills, MCP | One-click local sync + remote Headless OAuth | Reuses Mac mini's setup directly; also supports local sync |
| Remote IM bots | Supervised by standalone server with auto-restart | Supervised by Electron host with auto-restart |
| Browser Use | Headless Chrome / Docker sidecar + **Interactive Live View** | Host Chrome + **Interactive Live View** |
| Computer Use (desktop GUI) | Not available (headless Linux) | **Native support** (controls remote Mac mini screen & apps) |
| Interactive terminal panel | Agent Bash runs remotely; terminal pane offers **Copy SSH Command** | Agent Bash runs remotely; terminal pane offers **Copy SSH Command** |
