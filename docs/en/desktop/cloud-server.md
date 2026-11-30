---
title: Standalone Server and Cloud Remote Mode
nav_title: Cloud Server
description: Deploy CC-Haha Server via Docker, one-line Linux script, or Mac mini Desktop Host Mode, pair in 10 seconds, sync local models and Skills, and use remote Browser Use and Computer Use.
order: 10
---

# Standalone Server and Cloud Remote Mode

You can run CC-Haha 24/7 on a LAN server, Ubuntu cloud VM, Docker host, or an always-on Mac mini, and connect from the CC-Haha Desktop app on your laptop. Sessions, subagents, scheduled tasks, and IM bots keep running after you close your laptop lid, while the Desktop client skips starting its local sidecar so your laptop uses zero local CPU or memory for agent execution.

## Choose your deployment mode

Pick the mode that fits your hardware and workload:

| Mode | Best for | Startup | Models / Skills / MCP | Remote Browser Use | Remote Computer Use |
|------|----------|---------|-----------------------|--------------------|---------------------|
| **Option A: Docker Compose** (Recommended) | Linux cloud VMs, NAS, LAN servers | `docker compose up -d` | Supported (one-click sync + headless OAuth) | Supported (`--profile browser` adds Chromium sidecar) | Not available (headless) |
| **Option B: Linux One-Line Installer** | Ubuntu / Debian hosts where agents need host toolchains | `install.sh` + `systemd` | Supported (one-click sync + headless OAuth) | Supported (install Chromium; auto-headless) | Only with desktop GUI |
| **Option C: Mac mini Desktop Host Mode** | Always-on Mac mini or office Mac | Signed CC-Haha Desktop app | Uses host's existing setup directly | Supported (host Chrome + Live View) | **Native support** (signed `cu-helper` controls remote macOS) |

## How LAN and remote communication work

Desktop communicates directly with the server over HTTP REST APIs (providers, filesystem, Skills, MCP, settings) and WebSockets (streaming chat, tool output, and Remote Browser Live View):

- **State lives on the server**: transcripts, workspace repositories, providers, installed Skills, and MCP servers live on the server host, and every tool executes there.
- **Desktop is your control window**: your laptop renders the UI, streams responses, uploads dragged or pasted attachments inline, and optionally syncs your local providers, Skills, and MCP config to a fresh server.
- **Per-device revocable tokens**: each paired laptop receives its own Server Admin Token (`cch_srv_...`) that can be revoked individually and stays separate from restricted mobile H5 tokens.

---

## Step 1: Start the server in one command

### Option A: Docker Compose (Recommended for Linux / NAS)

1. Clone the repository (or copy `deploy/server/`) and launch:

```bash
git clone https://github.com/NanmiCoder/cc-haha.git /opt/cc-haha
cd /opt/cc-haha

# Standard server (binds 0.0.0.0:3456 for easy LAN / Tailscale access)
docker compose -f deploy/server/docker-compose.yml up -d --build

# Full stack (adds an isolated Chromium CDP sidecar for zero-config Remote Browser Use)
docker compose -f deploy/server/docker-compose.yml --profile browser up -d --build
```

Key environment variables (set in `.env` or inline):

- `CC_HAHA_BIND`: defaults to `0.0.0.0:3456` for LAN / Tailscale access; set to `127.0.0.1:3456` when fronting with a public Nginx or Caddy TLS proxy.
- `CC_HAHA_WORKSPACE_DIR`: host path mounted at `/workspace` (defaults to `./workspace`).
- `PUID` / `PGID`: container runtime UID / GID for `cchaha` (defaults to `10001`). When mounting an existing host repository on Linux (typically UID `1000`), pass `PUID=$(id -u) PGID=$(id -g)` so the container can write to mounted files cleanly.

2. Generate a one-time pairing code (see Step 2):

```bash
docker exec -it cc-haha-server claude-haha server pair
```

### Option B: Linux host one-line installer (`systemd` user service)

When agents need direct access to host Docker, Python, CUDA, or Git credentials, install directly on Ubuntu / Debian:

```bash
bash deploy/server/install.sh
```

The installer sets up Bun, builds web assets, installs `~/.local/bin/claude-haha` and `~/.local/bin/cc-haha-server`, and registers a user-level `systemd` service on Linux (or `launchd` agent on macOS). Useful operations commands:

```bash
systemctl --user status cc-haha-server
journalctl --user -u cc-haha-server -f
cc-haha-server pair    # or: claude-haha server pair
```

### Option C: Mac mini Desktop Host Mode (always-on + Remote Computer Use)

On an always-on Mac mini or office Mac, you do **not** need a standalone CLI server — run the signed **Claude Code Haha Desktop** app directly:

1. Open CC-Haha Desktop on the Mac mini in **Local** mode.
2. Go to **Settings → Server & Cloud** and find the **This Computer as Host (LAN / Tailscale)** section.
3. Click **Generate Pairing Code**. The host automatically detects its LAN and Tailscale IP addresses and generates a 5-minute single-use connect string and QR code.

> To use unattended Remote Computer Use on a Mac mini, complete the "Mac mini 24/7 Host Checklist" in Step 5 below.

---

## Step 2: Pair from your laptop in 10 seconds

No manual URL assembly or long token copy-pasting is required:

1. Generate a one-time pairing code on the server (valid for 5 minutes, single-use, auto-locks after 5 failed attempts):
   - **Linux / Docker**: run `claude-haha server pair` (in Docker: `docker exec -it cc-haha-server claude-haha server pair`) to display the `cchaha://connect?url=...#pair=...` connect string and terminal QR code.
   - **Mac mini Host**: click **Generate Pairing Code** in **Settings → Server & Cloud → This Computer as Host** and click **Copy Connect String** (switch between LAN and Tailscale pills if multiple addresses exist).
2. On your laptop, open **Settings → Server & Cloud** (or click the **Local** environment pill in the sidebar and choose **Manage server connections...**).
3. Click **Add Remote Server**, paste `cchaha://connect?...#pair=...` into **Quick Connect String / Pairing Code**, and click **Pair & Add**.
   - Desktop exchanges the one-time code for a per-device `cch_srv_...` admin token and stores it in your OS keychain (macOS Keychain / Windows Credential Manager).
4. Click **Connect** in Settings, or switch anytime between **Local** and multiple **Cloud / Mac mini** hosts from the sidebar environment pill.

### Manual tokens and per-device revocation

For automation or scripted setups, you can still manage tokens via CLI:

```bash
claude-haha server token create --name "my-macbook"
claude-haha server token list
claude-haha server token revoke <token-id>
```

In Mac mini Host Mode, you can also view every paired remote desktop and revoke its token in one click under **Settings → Server & Cloud → Paired Remote Desktops**.

### Network security (LAN / Tailscale vs. public internet)

- **LAN / Tailscale / WireGuard private mesh**: connect directly over `http://192.168.x.x:3456` or `http://100.x.y.z:3456`. For remote access outside your home or office LAN, Tailscale is strongly recommended (zero open ports, end-to-end encrypted).
- **Public domain**: a Server Admin Token grants full workspace execution privileges. **Never expose cleartext HTTP on the public internet.** Use `deploy/server/Caddyfile` or `deploy/server/nginx.conf` to terminate HTTPS, forward `/ws/*` WebSocket upgrades, and block internal `/sdk/*` routes.

---

## Step 3: Onboard a fresh server (Sync Models, Skills & MCP)

A brand-new Linux or Docker server starts with zero providers, Skills, or MCP servers. Right after connecting:

### 1. One-click Local → Server Sync Wizard

Open **Settings → Server & Cloud** while connected to the remote server:

- If the remote server has zero providers configured, a prompt banner appears automatically — click **Sync Now** (or click **Sync Local Config** anytime).
- **API Key Model Providers**: pick which local providers to import in batch. Duplicates are skipped automatically, and local `127.0.0.1` loopback proxy settings are stripped so the server does not fail trying to reach your laptop's proxy.
- **Skills (automatic 4-lane routing)**:
  - **Marketplace**: Skills originally installed from the catalog are cleanly reinstalled on the server.
  - **Pure Upload**: Custom Markdown-only Skills are selected by default and uploaded to remote `~/.claude/skills/`.
  - **Review Scripts**: Skills containing `.sh` / `.py` / `.js` scripts are unchecked by default with warnings so you can verify remote runtime dependencies first.
  - **Local Only**: Skills referencing macOS-only commands such as `osascript` are flagged so you do not break Linux runs.
- **MCP Servers (with remote preflight)**: Opening the wizard runs `POST /api/mcp/preflight` on the server:
  - `http` / `sse` endpoints are marked **Ready**;
  - `stdio` servers are checked for required binaries (`npx`, `uvx`, `python3`, etc.) on the remote host, and configs referencing local laptop paths (`/Users/...`) are filtered out.
- **Portable Preferences**: Optionally sync language, permission mode, and effort level without touching server workspace paths.

### 2. Sign in to Official OAuth Accounts remotely (Headless OAuth)

For security, local **Claude / ChatGPT / Grok / DeepSeek** OAuth tokens are never copied across machines. Instead, open **Settings → Model Providers** while connected to the remote server and sign in directly:

- **Claude Official**: Click Sign In to open the official authorization page in your laptop's browser, then paste the displayed authorization code (`code#state`) into Desktop to finish remote sign-in.
- **ChatGPT / Grok / DeepSeek Official**: Desktop opens a temporary local callback relay (Loopback Relay) on your laptop. After you finish signing in in your browser, Desktop forwards the callback directly to the remote server automatically — no browser needed on the server. If a network restriction blocks the automatic redirect, paste the full callback URL from your browser address bar into the fallback input.

---

## Step 4: Remote Browser Use and Interactive Live View

Because the built-in Workspace Browser only exists inside a local Electron window, Remote Server mode uses **Managed Chrome / Chromium** on the server:

1. **Docker users**: Start with `--profile browser`. `docker-compose.yml` launches the `cc-haha-browser` sidecar and defaults `CC_HAHA_CHROME_CDP_URL=http://cc-haha-browser:9222` (the server resolves container DNS hostnames to IP literals automatically to satisfy Chromium's DevTools `Host` validation).
2. **Linux host users**: Install Chromium or Google Chrome on the server, enable Browser Use in **Settings → Browser Use**, and turn on **Auto-launch Managed Chrome on demand**. Headless Linux hosts automatically launch with `--headless=new` and container-safe flags.
3. **External CDP endpoint**: You can also enter any `http://<host>:9222` endpoint under **Settings → Browser Use → External / Sidecar CDP Endpoint** and click **Connect CDP**.
4. **Logins & CAPTCHAs via Interactive Live View**:
   - Whenever an agent controls remote Chrome or pauses for a login/verification takeover, click **Live View** (or **Open Live View to Take Over**).
   - Desktop streams the remote Chrome viewport interactively over WebSocket — click buttons, scroll, navigate, and type credentials directly inside the modal.
   - Click **Done, continue** to hand the logged-in session back to the agent.

---

## Step 5: Mac mini 24/7 Host Mode & Remote Computer Use

If you want to control GUI desktop apps (Xcode, Figma, WeChat, internal enterprise apps) on a remote Mac mini from your laptop, use **Option C: Mac mini Desktop Host Mode**. Native macOS `cu-helper` verifies the signed bundle chain (`Desktop -> Sidecar -> cu-helper`), so standalone CLI `claude-haha server` cannot invoke macOS Computer Use.

### Mac mini unattended 5-item checklist

1. **Attach a virtual display (critical)**: macOS suspends GPU window rendering without an active display, causing screenshots and clicks to fail.
   - Install **BetterDisplay** to create a 1920×1080 virtual display, or plug in an inexpensive **HDMI / USB-C dummy plug**.
2. **Disable sleep and enable auto-restart on power loss**:

```bash
sudo pmset -a sleep 0 displaysleep 0 disksleep 0 autorestart 1
```

3. **Auto-login and Launch at Login**:
   - For fully hands-free recovery after power outages, turn off FileVault in **System Settings → Privacy & Security** and enable automatic login under **Users & Groups** (if physical security requires FileVault, keep it enabled and unlock once after reboots).
   - Add **Claude Code Haha** under **System Settings → General → Login Items**.
   - **Pin the host port (recommended)**: Set a fixed port (such as `3456`) under **Settings → Phone connection → Same Wi-Fi** on the Mac mini so reboots never drift to a different port for paired laptops.
4. **One-time macOS TCC permissions**:
   - Directly on the Mac mini (or via Tailscale + macOS **Screen Sharing** / VNC), open CC-Haha Desktop → **Settings → Computer Use** → **Open Permission Card**, and grant both **Accessibility** and **Screen Recording**.
5. **Control remotely from your laptop**:
   - Once your laptop is paired and switched to the Mac mini profile, **Settings → Computer Use** (and the composer `+` menu) unlocks with a clear warning banner naming the remote Mac mini host.
   - Enabling Computer Use still uses the single global consent dialog, explicitly confirming that the agent will control the remote host rather than your local laptop.

---

## Local runtime lifecycle on switch

- Launching Desktop while a remote profile is active **skips starting** the local sidecar server and local IM adapters completely.
- Switching from **Local** to a **Remote** profile while Desktop is open:
  - Automatically stops the local sidecar if local has zero active sessions and no active Cloudflare tunnel;
  - Prompts whether to **Keep local running & switch** or **Stop local runtime & switch** when local tasks or a phone tunnel are active.

## Capability comparison in Remote mode

| Capability | Linux / Docker Standalone Server | Mac mini Desktop Host Mode |
|------------|----------------------------------|----------------------------|
| Sessions, subagents, workflows, scheduled tasks | Runs on remote server; closing Desktop never interrupts work | Runs on Mac mini; closing Desktop never interrupts work |
| Project picker & folder creation | Remote filesystem tree + inline `mkdir` | Remote filesystem tree + inline `mkdir` |
| Drag-and-drop / pasted images & documents | Uploaded inline to the remote session | Uploaded inline to the remote session |
| Providers, Skills, MCP | One-click local sync + remote Headless OAuth | Uses Mac mini's existing config; also supports local sync |
| Remote IM bots (Feishu / WeChat / DingTalk, etc.) | Supervised by standalone server; remote restart supported | Supervised by Electron host; remote restart supported |
| Browser Use | Headless Chrome / Docker Chromium sidecar + **Interactive Live View** | Host Chrome + **Interactive Live View** |
| Computer Use (desktop GUI) | Not available (headless) | **Native support** (controls remote Mac mini screen & apps) |
| Interactive terminal panel | Agent Bash runs remotely; terminal pane offers **Copy SSH Command** | Agent Bash runs remotely; terminal pane offers **Copy SSH Command** |

For CLI flags, pairing protocol, and API details, see [Local Server and API](../internals/server.md).
