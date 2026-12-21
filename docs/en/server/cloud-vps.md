---
title: Linux Cloud VM Deployment (Tencent Cloud / Alibaba Cloud / VPS)
nav_title: Cloud VM Setup
description: Deploy cc-haha standalone server on Tencent Cloud, Alibaba Cloud, or any Linux VPS via Docker Compose or the one-line installer, configure cloud security groups, and pair in 10 seconds.
order: 2
---

# Linux Cloud VM Deployment (Tencent Cloud / Alibaba Cloud / VPS)

This guide walks you through deploying the standalone cc-haha server on a Linux cloud VM — including Tencent Cloud (Lighthouse / CVM), Alibaba Cloud (ECS / Simple Application Server), or any standard Ubuntu / Debian / RHEL-family VPS — and pairing your laptop in 5 to 10 minutes.

## Before you start (3 quick checks)

1. **Recommended VM specs**:
   - **Coding & IM bots only**: at least `2 vCPU / 2 GB RAM` (`2 vCPU / 4 GB RAM` recommended for heavy builds), `40 GB+` disk.
   - **With Remote Browser Use (headless Chromium)**: start with `2 vCPU / 4 GB RAM` so Chromium does not trigger OOM kills.
   - **OS**: Ubuntu 22.04 / 24.04 LTS is the smoothest choice. The one-line installer also supports Debian and `dnf`/`yum` distros such as Alibaba Cloud Linux, CentOS Stream, and Rocky Linux.
2. **Mainland China region caveats**:
   - Pulling from GitHub or Docker Hub can be slow — use the `--cn` flag and a Docker registry mirror shown below.
   - If you plan to use **Claude / ChatGPT / Grok official accounts** or overseas APIs on a Mainland China VM, the VM itself needs outbound access to those upstream endpoints (configure a remote network proxy in cc-haha; see [Headless OAuth](./remote-features.md#oauth)). Domestic APIs such as DeepSeek, Kimi, and Zhipu GLM work directly.
3. **Pick your network access strategy first (determines firewall ports)**:
   - **No domain, don't want port 3456 open**: use **Tailscale** or Docker's built-in **Cloudflare Tunnel** (zero inbound ports needed).
   - **Own a domain**: open only ports `80` and `443` and terminate HTTPS with Caddy or Nginx.
   - See [Secure Public Access](./network-https.md) for full details.

## Method 1: Docker Compose (Recommended for most users) {#docker}

Docker isolates dependencies cleanly and makes it trivial to add an isolated Chromium browser sidecar or a zero-port Cloudflare Tunnel sidecar.

### 1. Make sure Docker Compose is installed

SSH into your server and run `docker compose version`. If Docker is not installed yet on Ubuntu / Debian:

```bash
curl -fsSL https://get.docker.com | sudo sh
sudo usermod -aG docker "$USER"
```

:::tip Slow Docker pulls in Mainland China?
Configure your cloud provider's official Docker registry mirror in `/etc/docker/daemon.json` under `registry-mirrors`, then run `sudo systemctl restart docker`.
:::

### 2. Clone and launch

```bash
git clone https://github.com/NanmiCoder/cc-haha.git /opt/cc-haha
cd /opt/cc-haha
```

Choose the profile combination that matches your setup:

```bash
# 1) Standard server (binds 0.0.0.0:3456)
docker compose -f deploy/server/docker-compose.yml up -d --build

# Mainland China VMs: add CN_MIRROR=1 to use Aliyun APT + npmmirror during image build
CN_MIRROR=1 docker compose -f deploy/server/docker-compose.yml up -d --build

# 2) With Remote Browser Use (adds isolated Chromium CDP sidecar)
docker compose -f deploy/server/docker-compose.yml --profile browser up -d --build

# 3) Zero inbound firewall ports (adds Cloudflare Quick Tunnel for instant HTTPS)
docker compose -f deploy/server/docker-compose.yml --profile tunnel up -d --build

# 4) Full stack (Remote Browser + Cloudflare Tunnel)
docker compose -f deploy/server/docker-compose.yml --profile browser --profile tunnel up -d --build
```

Key environment variables (set in `deploy/server/.env` or inline):

| Variable | Default | Purpose |
|---|---|---|
| `CC_HAHA_PUBLIC_URL` | Empty | **Strongly recommended on cloud VMs**, e.g. `https://code.example.com` or `http://100.x.y.z:3456`. Ensures pairing strings carry your real external URL instead of a container bridge IP |
| `CN_MIRROR` | `0` | Set to `1` on Mainland China VMs to use Aliyun Debian APT mirrors and `npmmirror` for Node / npm downloads during image builds |
| `CC_HAHA_BIND` | `0.0.0.0:3456` | Host bind address. Change to `127.0.0.1:3456` when fronting with Caddy or Nginx on the same host |
| `CC_HAHA_WORKSPACE_DIR` | `./workspace` | Host directory mounted at `/workspace` inside the container |
| `PUID` / `PGID` | `10001` | Container runtime UID / GID. When mounting an existing host repo (often `1000:1000`), pass `PUID=$(id -u) PGID=$(id -g)` to avoid write-permission errors |
| `CF_TUNNEL_TOKEN` | Empty | Optional token for a fixed-domain Cloudflare Named Tunnel with `--profile tunnel`; leave blank for a zero-account Quick Tunnel |

When using `--profile tunnel` without a token (Quick Tunnel), print the generated `https://*.trycloudflare.com` URL from container logs:

```bash
docker logs cc-haha-tunnel 2>&1 | grep -oE 'https://[a-z0-9-]+\.trycloudflare\.com' | tail -n 1
```

### 3. Generate a one-time pairing code

```bash
# If CC_HAHA_PUBLIC_URL is already set:
docker exec -it cc-haha-server claude-haha server pair

# Or pass the external URL explicitly (domain, Tailscale IP, or CF Tunnel URL):
docker exec -it cc-haha-server claude-haha server pair --public-url https://code.example.com
```

Copy the printed `cchaha://connect?url=...#pair=...` string and jump to [Step 4: Pair from your laptop](#pair-from-laptop).

## Method 2: One-Line Linux Installer (Direct Host Access) {#install-script}

Install directly on the host when you want agents to use existing host Python, CUDA, Docker, Go, or Git credentials.

### 1. Run the installer

```bash
# Standard installation
curl -fsSL https://raw.githubusercontent.com/NanmiCoder/cc-haha/main/deploy/server/install.sh | bash

# Mainland China VMs: enable --cn mirrors and set your external URL
curl -fsSL https://raw.githubusercontent.com/NanmiCoder/cc-haha/main/deploy/server/install.sh | bash -s -- \
  --cn \
  --public-url https://code.example.com
```

:::info Running as `root` and systemd services
Many cloud VMs default to `root` SSH logins. `install.sh` handles `root` automatically by creating (or reusing) a dedicated non-privileged `cchaha` system account and registering a system-wide `/etc/systemd/system/cc-haha-server.service`. When run as a regular user, it installs a user-level `systemd` service instead. The installer skips building the H5 web bundle by default so installation finishes in just a few minutes.
:::

Common installer flags:

| Flag | Purpose |
|---|---|
| `--cn` | Use China-friendly `registry.npmmirror.com` for both Bun runtime and npm packages (set `CC_HAHA_REPO_URL=<mirror-url>` beforehand if GitHub cloning is slow) |
| `--public-url <url>` | Set the external URL embedded in pairing strings (such as `https://code.example.com` or `http://100.x.y.z:3456`) |
| `--no-browser` | Skip installing headless Chrome / Chromium and CJK fonts (installed by default so Remote Browser Use works out of the box; pass this on ultra-minimal VMs) |
| `--port <port>` | Override the listening port (default `3456`) |
| `--host <host>` | Override the bind address (default `0.0.0.0`; set `127.0.0.1` when fronting with Caddy / Nginx) |
| `--uninstall` | Stop and remove the registered systemd service and installation directory cleanly |

### 2. Daily operations: pairing, logs, and upgrades

```bash
# Generate a 5-minute single-use pairing string
cc-haha-server pair --public-url http://100.x.y.z:3456

# Check status and live logs (system service installed as root)
sudo systemctl status cc-haha-server
sudo journalctl -u cc-haha-server -f

# For user-level installs, add --user:
systemctl --user status cc-haha-server
journalctl --user -u cc-haha-server -f

# Upgrade in place: re-run the installer to pull updates and restart the service
curl -fsSL https://raw.githubusercontent.com/NanmiCoder/cc-haha/main/deploy/server/install.sh | bash -s -- --cn
```

## Cloud Security Groups and OS Firewalls {#firewall}

Cloud providers block inbound traffic by default. **Before opening any port, check which access method you chose:**

:::danger Security boundary: never leave cleartext port 3456 open to 0.0.0.0/0
A Server Admin Token grants full shell and file execution on the server.
- **Using Tailscale or Cloudflare Tunnel**: **do not open any inbound port** in your cloud console (skip this section).
- **Using a domain + Caddy / Nginx HTTPS**: open only **TCP `80`** (ACME certificate verification) and **TCP `443`** (HTTPS), and bind cc-haha to `127.0.0.1:3456`.
- **Short-lived connectivity test only**: if you temporarily open TCP `3456`, restrict the source CIDR to your own IP (`<your-ip>/32`) and delete the rule as soon as you switch to Tailscale or HTTPS.
:::

### Tencent Cloud Lighthouse

1. Open the Tencent Cloud Console → **Lighthouse** → select your instance.
2. Switch to the **Firewall** tab and click **Add Rule**.
3. Fill in:
   - **Application Type**: Custom
   - **Source**: `0.0.0.0/0` for `80,443` (or `<your-ip>/32` for temporary `3456` testing)
   - **Protocol**: `TCP`
   - **Port**: `80,443` for HTTPS (or `3456` for temporary testing)
   - **Action**: Allow

### Tencent Cloud CVM

1. Open **CVM → Instances**, click your instance ID, open the **Security Groups** tab, and click the attached security group name.
2. Under **Inbound Rules**, click **Add Rule**:
   - **Source**: `0.0.0.0/0` (for `80,443`) or `<your-ip>/32` (for temporary `3456` testing)
   - **Protocol & Port**: `TCP:80,443` (or temporary `TCP:3456`)
   - **Policy**: Allow, then save.

### Alibaba Cloud ECS / Simple Application Server

- **Alibaba Cloud ECS**:
  1. Open **ECS → Instances**, choose **More → Network and Security Group → Configure Security Group** on your instance.
  2. Click **Configure Rules** on the security group, switch to **Inbound**, and click **Add Rule**.
  3. Set **Action** to `Allow`, **Protocol Type** to `Custom TCP`, **Port Range** to `80/80` and `443/443` (two rules; or `3456/3456` for temporary testing), and **Authorization Object** to `0.0.0.0/0` (or `<your-ip>/32` for temporary `3456` testing), then click **Save**.
- **Simple Application Server**: open the instance → **Security → Firewall** → **Add Rule** with the same ports.

### Check Linux host firewall (UFW / firewalld)

Even after opening the cloud security group, an active OS firewall can still drop packets:

```bash
# Ubuntu / Debian (UFW)
sudo ufw status
sudo ufw allow 80/tcp
sudo ufw allow 443/tcp
# For Tailscale-only access without exposing public 3456:
sudo ufw allow in on tailscale0 to any port 3456 proto tcp

# Alibaba Cloud Linux / CentOS / Rocky (firewalld)
sudo firewall-cmd --state
sudo firewall-cmd --permanent --add-service=http --add-service=https
sudo firewall-cmd --reload
```

## Step 4: Pair from your laptop in 10 seconds {#pair-from-laptop}

Once the terminal prints `cchaha://connect?url=...#pair=...`:

1. On your laptop, open **cc-haha Desktop → Settings → Server & Cloud**.
2. Click **Add Remote Node** and paste the full `cchaha://connect?...#pair=...` string into **Quick Connect String / Pairing Code**.
3. Keep **Switch to this node immediately after saving / pairing** checked and click **Pair & Add**.
   - If the printed `url=` contains a private or container IP (`172.17.x.x` or `10.0.x.x`), re-run `claude-haha server pair --public-url <external-url>` or expand **Manual configuration** in the modal to correct the URL.
4. Right after switching, Desktop prompts you to sync your local providers and Skills — continue to [After Connecting: Sync, OAuth, and Remote Browser](./remote-features.md).

## Next steps

- Set up an encrypted connection in [Secure Public Access (CF Tunnel / Tailscale / HTTPS)](./network-https.md).
- Stuck on a timeout, 401, or mirror error? Check the [Troubleshooting FAQ](./troubleshooting.md).
