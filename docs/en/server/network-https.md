---
title: Secure Public Access: CF Tunnel, Tailscale, and HTTPS
nav_title: Network & HTTPS
description: Why you should never leave cleartext HTTP exposed on a public IP, plus complete guides for Cloudflare Tunnel, Tailscale private mesh, Caddy auto-HTTPS, and Nginx reverse proxy.
order: 3
---

# Secure Public Access: CF Tunnel, Tailscale, and HTTPS

When cc-haha runs on a public cloud VM or your home Mac mini, both the Server Admin Token (`cch_srv_...`) and any synced provider API keys carry high privileges.

:::danger Why you shouldn't leave `http://<public-ip>:3456` open long-term
1. **Cleartext tokens and keys**: plain `http://` traffic crosses ISPs, hotel routers, and coffee-shop Wi-Fi unencrypted, exposing your admin token, model API keys, and code sessions.
2. **Large attack surface**: exposing port `3456` directly to the internet invites continuous automated scanning.

Outside a trusted home/office LAN or an encrypted Tailscale / WireGuard mesh, always use one of the three encrypted options below.
:::

## Which secure option fits you?

| Option | Domain required | Inbound firewall ports | Best for |
|---|---|---|---|
| **Cloudflare Tunnel** | Quick mode: no; Named mode: domain on Cloudflare DNS | **Zero inbound ports** | Fast zero-config tryouts, or skipping firewall rules and ICP filing |
| **Tailscale private mesh (Top pick without a domain)** | No | **Zero inbound ports** | **No domain, low-latency long-term access** for individuals and small teams |
| **Own domain + Caddy / Nginx** | Yes (Mainland China ports `80`/`443` require ICP filing) | Only `80` and `443` | Own a domain and want direct bandwidth with no third-party relay |

## Option 1: Cloudflare Tunnel (Zero Open Ports) {#cloudflare-tunnel}

Cloudflare Tunnel opens an encrypted outbound connection from your server to Cloudflare. **Your cloud security group needs zero inbound ports**, no ICP filing is needed, and HTTPS certificates are automatic.

:::info Isolated from the Phone Connection gateway
The Cloudflare tunnel under **Settings → Phone connection** fronts the restricted mobile gateway (local port `17463`), which intentionally blocks Desktop management endpoints. **Never paste a Phone Connection URL into Desktop's Server & Cloud settings.**
Remote Desktop connections must point Cloudflare Tunnel at the main server port (`3456` on standalone Linux, or the built-in Desktop Host Tunnel on Mac mini).
:::

### Mode A: Quick Tunnel (No Account, 30-Second Tryout)

Great for quick testing. No Cloudflare account required, though each restart assigns a fresh `https://*.trycloudflare.com` hostname:

- **Docker Compose**: start with `--profile tunnel` (see [Cloud VM Docker Setup](./cloud-vps.md#docker)).
- **Linux host install**: install [cloudflared](https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/downloads/) and run:

```bash
cloudflared tunnel --no-autoupdate --protocol http2 --url http://127.0.0.1:3456
```

- **Mac mini Desktop Host Mode**: toggle the built-in **Cloudflare Public Tunnel** directly inside **Settings → Server & Cloud → Share this computer with other devices**.

Copy the printed `https://<random>.trycloudflare.com` URL and generate a pairing string:

```bash
claude-haha server pair --public-url https://<random>.trycloudflare.com
```

### Mode B: Named Tunnel (Free Account + Fixed Domain)

With any domain managed on free Cloudflare DNS, you get a permanent HTTPS hostname (such as `https://code.example.com`) with zero open inbound ports:

1. Open the [Cloudflare Zero Trust dashboard](https://one.dash.cloudflare.com/) → **Networks → Tunnels → Create a tunnel** → **Cloudflared** (e.g. `cc-haha-vps`).
2. Copy the Tunnel Token (starting with `eyJ...`, or the full install command).
3. Under **Public Hostname**, add a route:
   - **Subdomain / Domain**: e.g. `code.example.com`.
   - **Service**: Type `HTTP`, URL `127.0.0.1:3456` (or `cc-haha-server:3456` inside Docker `--profile tunnel`).
4. Start the tunnel:
   - **Docker**: put `CF_TUNNEL_TOKEN=<your-token>` and `CC_HAHA_PUBLIC_URL=https://code.example.com` in `deploy/server/.env`, then run:
     ```bash
     docker compose -f deploy/server/docker-compose.yml --profile tunnel up -d
     ```
   - **Linux host**: install as a service from the Cloudflare dashboard, or run:
     ```bash
     cloudflared tunnel --no-autoupdate --protocol http2 run --token <your-token>
     ```
5. Bind the cc-haha server to `127.0.0.1:3456` and pair with `claude-haha server pair --public-url https://code.example.com`.

### Cloudflare Tunnel limits to keep in mind

- **Latency in Mainland China**: free Cloudflare routes often traverse overseas edge nodes; keep `--protocol http2` enabled so ISP UDP/QUIC throttling doesn't break connections.
- **100-second idle timeout**: Cloudflare enforces a 100s timeout on idle HTTP/WS connections (cc-haha sends WebSocket pings every 30s so active chat stays alive, though very slow single HTTP sync calls may time out).
- **100 MB request body limit**: plenty for images, documents, and Skills (cc-haha caps uploads at 32 MB by default), not meant for huge archives.

## Option 2: Tailscale Private Mesh (Best Without a Domain) {#tailscale}

Tailscale builds a peer-to-peer WireGuard mesh between your laptop and your cloud VM (or Mac mini), giving each machine a fixed private `100.x.y.z` IP:

- **No domain, no ICP filing, no TLS certificate maintenance**;
- **Zero public ports open on port `3456`** — invisible to internet scanners;
- **End-to-end encrypted**: although the URL reads `http://100.x.y.z:3456`, the WireGuard layer encrypts every packet. Desktop recognizes `100.64.0.0/10` as a private mesh and will not display cleartext public-HTTP warnings.

### 4-step setup

1. **Install and sign in to Tailscale on your Linux server**:
   ```bash
   curl -fsSL https://tailscale.com/install.sh | sh
   sudo tailscale up
   ```
   Open the printed login URL in your browser and approve with your account.
2. **Read the server's Tailscale IP**:
   ```bash
   tailscale ip -4
   # Example: 100.88.12.34
   ```
3. **Install Tailscale on your laptop (and Mac mini if applicable)** from [tailscale.com/download](https://tailscale.com/download) and sign in to the same account.
4. **Generate a pairing string with the Tailscale address**:
   ```bash
   # Linux host
   cc-haha-server pair --public-url http://100.88.12.34:3456

   # Docker container
   docker exec -it cc-haha-server claude-haha server pair --public-url http://100.88.12.34:3456
   ```
   (On Mac mini Host Mode, simply select the auto-detected `100.x.y.z` address in **Settings → Server & Cloud**.)

:::tip Lock the bind address even tighter
Keep port `3456` closed in your cloud security group. For maximum isolation, bind the server directly to the Tailscale interface IP (for example `--host 100.88.12.34`).
:::

## Option 3: Own Domain + Caddy or Nginx Reverse Proxy HTTPS {#https-proxy}

Point your domain's DNS A record (for example `code.example.com`) to your cloud VM's public IP and open only TCP `80` and `443` in your cloud security group.

:::warning Mainland China ICP filing notice
Cloud VMs hosted in **Mainland China** regions require an approved ICP filing before binding a domain on ports `80` / `443`. Without an ICP filing, use **Tailscale** or **Cloudflare Named Tunnel**, or host in Hong Kong / an overseas region.
:::

### Step 1: Lock cc-haha server to `127.0.0.1:3456`

When a reverse proxy runs on the same host, bind cc-haha to loopback so nobody can bypass HTTPS on port `3456`:

- **Docker Compose**: set in `deploy/server/.env`:
  ```env
  CC_HAHA_BIND=127.0.0.1:3456
  CC_HAHA_PUBLIC_URL=https://code.example.com
  ```
  Then apply: `docker compose -f deploy/server/docker-compose.yml up -d`.
- **One-line installer**: pass `--host 127.0.0.1 --public-url https://code.example.com`.

### Step 2: Caddy (Recommended — Automatic HTTPS)

Install Caddy on Ubuntu / Debian:

```bash
sudo apt-get update && sudo apt-get install -y debian-keyring debian-archive-keyring apt-transport-https curl
curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/gpg.key' | sudo gpg --dearmor -o /usr/share/keyrings/caddy-stable-archive-keyring.gpg
curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/debian.deb.txt' | sudo tee /etc/apt/sources.list.d/caddy-stable.list
sudo apt-get update && sudo apt-get install -y caddy
```

Write `/etc/caddy/Caddyfile` (matches `deploy/server/Caddyfile` in the repo — replace `code.example.com`):

```caddyfile
code.example.com {
    @internal_sdk path /sdk/*
    respond @internal_sdk 403

    request_body {
        max_size 32MB
    }

    reverse_proxy 127.0.0.1:3456 {
        flush_interval -1
    }
}
```

Reload Caddy:

```bash
sudo systemctl reload caddy
```

Caddy automatically obtains and renews Let's Encrypt certificates and handles `/ws/*` WebSocket upgrades and streaming responses (`flush_interval -1`).

### Alternative: Nginx Reverse Proxy

After issuing certificates with `certbot`, adapt `deploy/server/nginx.conf` (critical pieces: **WebSocket upgrade on `/ws/`, `client_max_body_size 32m` so large Skills/uploads don't hit 413, and blocking `/sdk/`**):

```nginx
map $http_upgrade $connection_upgrade {
    default upgrade;
    ''      close;
}

server {
    listen 80;
    listen [::]:80;
    server_name code.example.com;
    return 301 https://$host$request_uri;
}

server {
    listen 443 ssl;
    listen [::]:443 ssl;
    http2 on;
    server_name code.example.com;

    ssl_certificate     /etc/letsencrypt/live/code.example.com/fullchain.pem;
    ssl_certificate_key /etc/letsencrypt/live/code.example.com/privkey.pem;

    # Allow inline image/document uploads and Skill syncs (base64 payload up to ~27MB)
    client_max_body_size 32m;

    # Never expose internal CLI SDK callback endpoints publicly
    location /sdk/ {
        return 403;
    }

    location /ws/ {
        proxy_pass http://127.0.0.1:3456;
        proxy_http_version 1.1;
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection $connection_upgrade;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_read_timeout 3600s;
        proxy_send_timeout 3600s;
    }

    location / {
        proxy_pass http://127.0.0.1:3456;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_buffering off;
        proxy_read_timeout 600s;
    }
}
```

Test and reload:

```bash
sudo nginx -t && sudo systemctl reload nginx
```

### Using self-hosted frp or custom tunnels

If you already operate an `frp` relay, terminate HTTPS with WebSocket upgrade at the public Caddy/Nginx edge in front of `frps` rather than exposing raw cleartext HTTP over a TCP tunnel.

## Next steps

Once your secure connection is paired, continue to [After Connecting: Sync Config, Headless OAuth, and Remote Browser](./remote-features.md).
