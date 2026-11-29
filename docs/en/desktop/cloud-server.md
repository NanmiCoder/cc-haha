---
title: Standalone Server and Cloud Remote Mode
nav_title: Cloud Server
description: Deploy CC-Haha Server on Ubuntu, a LAN host, or Docker, and connect remotely from the Desktop app.
order: 10
---

# Standalone Server and Cloud Remote Mode

You can deploy CC-Haha Server as a standalone background service on an Ubuntu cloud VM, a home lab machine, or Docker, and connect to it from the macOS or Windows Desktop app. Sessions, scheduled tasks, and IM bots keep running 24/7 on the remote machine after you close your laptop, while the Desktop client skips starting its local sidecar and uses zero local CPU or memory for agent execution.

## Architecture and runtime modes

CC-Haha Desktop supports two runtime modes:

- **Local mode (`local`)**: Desktop automatically starts and supervises its built-in local server and local IM adapters on your computer.
- **Remote Server mode (`remote`)**: Desktop connects over HTTPS / WSS (or private-network HTTP / WS) to a standalone `claude-haha server` instance using a dedicated Server Admin Token.

In Remote Server mode, conversations, directory browsing and folder creation, drag-and-drop or pasted file attachments, model providers, MCP servers, skills, plugins, scheduled tasks, and remote IM adapters all run directly on the remote host. Open tabs are isolated per server profile so you can switch between **Local** and multiple **Cloud** servers from the sidebar at any time.

## Step 1: Deploy the server on Ubuntu or Docker

Ready-to-use templates for `Dockerfile`, `docker-compose.yml`, `systemd`, Nginx, and Caddy live under `deploy/server/` in the repository.

### Option A: Ubuntu source + systemd service

1. Install system prerequisites (Ubuntu 22.04 / 24.04):

```bash
sudo apt-get update && sudo apt-get install -y git ripgrep curl ca-certificates openssh-client python3 nodejs npm
curl -fsSL https://bun.sh/install | bash
source ~/.bashrc
```

2. Clone the repository, install dependencies, and build web assets:

```bash
git clone https://github.com/NanmiCoder/cc-haha.git /opt/cc-haha
cd /opt/cc-haha
bun install
(cd adapters && bun install)
(cd mobile && bun install)
(cd desktop && bun install && bun run build)
```

3. Generate a named Server Admin Token (printed once in plaintext; stored only as a SHA-256 hash on disk):

```bash
bun --no-env-file run ./bin/claude-haha server token create --name "my-macbook"
```

4. Test in the foreground or install the `systemd` unit:

```bash
bun --no-env-file run ./bin/claude-haha server start \
  --host 127.0.0.1 \
  --port 3456 \
  --workspace-root ~/projects
```

To run as a background service on boot, copy `deploy/server/cc-haha-server.service` to `/etc/systemd/system/cc-haha-server.service`, adjust the user and paths, and enable it:

```bash
sudo systemctl daemon-reload
sudo systemctl enable --now cc-haha-server
sudo journalctl -u cc-haha-server -f
```

### Option B: Docker Compose

From the repository root:

```bash
docker compose -f deploy/server/docker-compose.yml up -d --build
docker logs -f cc-haha-server
```

If no admin token exists yet in the persistent volume, the container automatically creates an initial `bootstrap` token on first launch and prints it once to the container logs. You can create, list, or revoke named tokens at any time:

```bash
docker exec cc-haha-server bun --no-env-file run ./bin/claude-haha server token create --name "office-pc"
docker exec cc-haha-server bun --no-env-file run ./bin/claude-haha server token list
docker exec cc-haha-server bun --no-env-file run ./bin/claude-haha server token revoke <token-id>
```

## Step 2: Secure network transport (HTTPS reverse proxy or private mesh)

A Server Admin Token grants full configuration and workspace execution privileges. Never send it over cleartext HTTP on the public internet:

- **Public domain**: Front `127.0.0.1:3456` with Nginx (`deploy/server/nginx.conf`) or Caddy (`deploy/server/Caddyfile`) to terminate TLS, enable WebSocket upgrades on `/ws/*`, and block `/sdk/*`.
- **Private mesh**: Connect over Tailscale or WireGuard (for example `http://100.x.y.z:3456`) without opening public firewall ports.

Desktop displays a security warning if a remote profile targets a non-private `http://` address.

## Step 3: Connect from CC-Haha Desktop

1. Open **Settings → Server & Cloud** (or click the **Local** environment pill at the top of the sidebar and choose **Manage server connections...**).
2. Click **Add Remote Server** and fill in:
   - **Profile Name**: e.g. `Ubuntu Cloud VM`
   - **Server URL**: e.g. `https://code.example.com` or `http://100.80.1.2:3456`
   - **Admin Token**: paste the `cch_srv_...` token from `claude-haha server token create` (use a Server Admin Token rather than a restricted phone H5 token)
   - **Default Remote Workspace (optional)**: e.g. `/workspace` or `/home/ubuntu/projects`
3. Click **Test Connection** to verify latency, protocol compatibility, and remote host metadata, then click **Save**.
4. Click **Connect** in Settings or switch directly from the sidebar environment pill.

### Local runtime lifecycle on switch

- Launching Desktop while a remote profile is active **skips starting** the local sidecar server and local IM adapters completely.
- Switching from **Local** to a **Remote** profile while Desktop is open:
  - Automatically stops the local sidecar if local has zero active sessions and no active Cloudflare tunnel;
  - Prompts whether to **Keep local running & switch** or **Stop local runtime & switch** when local tasks or a phone tunnel are active.

## Capability behavior in Remote Server mode

| Capability | Behavior when connected to a remote server |
|------------|--------------------------------------------|
| Sessions, subagents, workflows, scheduled tasks | Execute on the remote server; closing Desktop never interrupts running work |
| Project picker & folder creation | Switches to remote filesystem browsing with `--workspace-root` shortcuts and inline `mkdir` |
| Drag-and-drop / pasted images & documents | Automatically uploaded inline to the remote session without requiring shared local paths |
| Providers, MCP, Skills, remote IM bots | Full remote management; restarting IM bots in Settings restarts the remote server's supervised adapters |
| Interactive terminal panel | Agent Bash tools run remotely; the standalone terminal pane shows a remote notice with one-click **Copy SSH Command** |
| Open with local IDE / Finder | Hides local OS app targets while keeping in-app file preview, Diff review, and **Copy Remote Path** |
| Computer Use | Available in Local mode only; shows a clear notice while connected remotely |

For CLI flags, environment variables, and protocol details, see [Local Server and API](../internals/server.md).
