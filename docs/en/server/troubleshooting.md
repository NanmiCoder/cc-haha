---
title: Cloud Server & Remote Connection Troubleshooting
nav_title: Troubleshooting
description: Symptom-based fixes for timeouts and cloud firewalls, 401/403 and locked pairing codes, WebSocket drops, protocol version mismatches, China mirrors, remote OAuth, headless browsers, and Mac mini sleep.
order: 5
---

# Cloud Server & Remote Connection Troubleshooting

Look up the error or symptom you see below. For local desktop installation, blank windows, or provider API key issues, see [Won't install, won't open, won't connect](../start/troubleshooting.md).

## Connection Timed Out or Unreachable {#timeout}

**What you see** — Clicking **Test Connection** or **Pair & Add** spins and fails with `ETIMEDOUT`, `ECONNREFUSED`, `fetch failed`, or "Cannot reach server".

**Check these four items in order:**

1. **Cloud security group or host firewall is blocking the port**:
   - Tailscale and Cloudflare Tunnel need **no** inbound ports.
   - Domain HTTPS requires TCP `80` and `443` open.
   - Only open TCP `3456` for temporary direct testing, and check OS firewalls (`sudo ufw status` or `sudo firewall-cmd --list-all`). See [Cloud Security Groups & Firewalls](./cloud-vps.md#firewall).
2. **Pairing string contains a private or Docker bridge IP**:
   - Inspect `url=` inside `cchaha://connect?url=...`. If it says `172.17.x.x`, `10.0.x.x`, or `127.0.0.1`, the server only saw its internal interface.
   - Regenerate the pairing string with `--public-url`:
     ```bash
     claude-haha server pair --public-url https://code.example.com
     # Or Tailscale IP:
     claude-haha server pair --public-url http://100.x.y.z:3456
     ```
3. **Server is bound only to `127.0.0.1`**:
   - Binding `127.0.0.1` is only for local Caddy/Nginx reverse proxies or Cloudflare Tunnel on the same machine. For direct LAN or Tailscale connections, ensure `--host 0.0.0.0` (or `CC_HAHA_BIND=0.0.0.0:3456`).
4. **Verify the server is alive locally on the host**:
   ```bash
   curl -i http://127.0.0.1:3456/health
   ```
   A healthy server returns `{"status":"ok",...}`. If it fails locally, inspect logs with `sudo journalctl -u cc-haha-server -n 50` (or `docker logs --tail 50 cc-haha-server`).

## 401 / 403, Expired Pairing Code, or Locked Out {#auth}

| Symptom | Cause | Fix |
|---|---|---|
| **Pairing code expired or invalid** | Single-use pairing codes expire after 5 minutes, and generating a new code or restarting the server invalidates the previous code | Run `claude-haha server pair` again (or click **Generate Pairing Code** on Mac mini) and paste the fresh string |
| **`429 PAIRING_LOCKED`** | 5 consecutive failed attempts destroyed the active code to block brute-forcing | Generate a fresh pairing code on the server |
| **`401 Unauthorized`** | The device's `cch_srv_...` admin token was revoked on the server, or a manual paste lost characters / added whitespace | Re-pair the profile in **Settings → Server & Cloud**, or create a fresh token with `claude-haha server token create --name "laptop"` |
| **`403 Forbidden` on a Cloudflare URL** | You pasted a **Phone connection** URL (restricted port `17463` mobile gateway) into Desktop Server settings | Use a tunnel pointing at the main server port (`3456`) or the Desktop Host Tunnel inside Mac mini's Server & Cloud card |
| **Cleartext public HTTP warning banner** | You entered a public-IP `http://` URL outside LAN and outside Tailscale's `100.64.0.0/10` range | Switch to Tailscale, Cloudflare Tunnel, or Caddy/Nginx HTTPS following [Secure Public Access](./network-https.md) |

## WebSocket Disconnects, Missing Streaming, or Blank Live View {#websocket}

**What you see** — Sessions load over REST, but replies don't stream, the header keeps reconnecting, or Remote Browser Live View disconnects immediately.

1. **Reverse proxy missing WebSocket Upgrade headers**:
   - In Nginx, `location /ws/` must set `proxy_http_version 1.1;`, `Upgrade`, `Connection`, and a long `proxy_read_timeout 3600s;`, and `location /` should disable `proxy_buffering off;`. Compare with the [Nginx template](./network-https.md#https-proxy).
2. **Cloudflare 100s timeout or ISP packet loss**:
   - Make sure `cloudflared` runs with `--protocol http2` instead of QUIC/UDP.
   - If edge latency or packet loss in Mainland China still causes drops, switch to [Tailscale](./network-https.md#tailscale).
3. **Token revoked while connected**:
   - Revoking a device's `cch_srv_...` token intentionally closes all active WebSocket connections for that device immediately. Re-pair the device to reconnect.

## Protocol Version Mismatch {#version}

**What you see** — The status bar warns that Desktop and Server protocol versions do not match, or newer remote features fail or stay disabled.

**Cause** — Desktop auto-updated to a newer version while `cc-haha-server` on the remote host is still older (or vice versa).

**Fix:**
- **One-line installer hosts**: re-run the installer to pull updates, rebuild, and restart the service cleanly:
  ```bash
  curl -fsSL https://raw.githubusercontent.com/NanmiCoder/cc-haha/main/deploy/server/install.sh | bash -s -- --cn
  ```
- **Docker Compose hosts**:
  ```bash
  cd /opt/cc-haha
  git pull --ff-only
  docker compose -f deploy/server/docker-compose.yml up -d --build
  ```
- **Laptop Desktop app**: open **Settings → About** and update to the latest release.

## Common Deployment & Remote Feature Pitfalls

### 1. Slow GitHub, npm, or Docker pulls in Mainland China, or `curl: (22) ... 502`

- **`curl: (22) The requested URL returned error: 502`**: Usually caused by a stale local proxy in the server's shell profile (for example `/etc/profile.d/proxy.sh` setting `http_proxy=http://127.0.0.1:8080` whose upstream is down). Run `env | grep -i proxy` and clear stale proxy variables before retrying:
  ```bash
  unset http_proxy https_proxy HTTP_PROXY HTTPS_PROXY all_proxy ALL_PROXY
  ```
- **One-line installer**: pass `--cn` (downloads both Bun runtime and npm packages from `registry.npmmirror.com`). If `raw.githubusercontent.com` times out, fetch `install.sh` via jsDelivr:
  ```bash
  curl -fsSL https://fastly.jsdelivr.net/gh/NanmiCoder/cc-haha@main/deploy/server/install.sh | bash -s -- --cn
  ```
  If `git clone` is also slow, set `CC_HAHA_REPO_URL=<git-mirror>` beforehand.
- **Docker pulls & builds**: configure your cloud provider's registry mirror in `/etc/docker/daemon.json`, run `sudo systemctl restart docker`, and pass `CN_MIRROR=1` when building to use Aliyun APT mirrors and `npmmirror`:
  ```bash
  CN_MIRROR=1 docker compose -f deploy/server/docker-compose.yml up -d --build
  ```

### 2. Remote Claude / ChatGPT / Grok OAuth times out on a Mainland China VM

After browser authorization, the **remote server** exchanges the code with Anthropic / OpenAI / xAI. While connected to the remote node, open **Settings → General → Network**, configure an HTTP/HTTPS proxy reachable from the server, and retry sign-in.

### 3. Remote Browser Use fails to launch or renders tofu boxes for CJK text

- **Missing browser or Ubuntu Snap confinement**: prefer `--with-browser` in `install.sh` or Docker's `--profile browser` sidecar. If Ubuntu's Snap Chromium hits AppArmor errors, install the `.deb` Google Chrome package or use the Docker sidecar instead.
- **Missing CJK fonts (tofu boxes in screenshots/Live View)**: install Noto CJK fonts and restart Chromium:
  ```bash
  sudo apt-get update && sudo apt-get install -y fonts-noto-cjk
  ```

### 4. Mac mini goes unreachable overnight or Remote Computer Use shows a black screen

- **Black screen / missed clicks**: macOS pauses GPU rendering without an active display. Install **BetterDisplay** for a virtual display or plug in an HDMI / USB-C dummy plug — see the [Mac mini Unattended Checklist](./mac-mini.md#unattended).
- **Unreachable next day**: make sure you ran `sudo pmset -a sleep 0 displaysleep 0 disksleep 0 autorestart 1` and pinned a **fixed port** so reboots never drift away from the port saved on your laptop.
