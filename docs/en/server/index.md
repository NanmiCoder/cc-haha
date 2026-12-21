---
title: Cloud Deployment and Remote Connection Overview
nav_title: Overview
description: Choose the right remote setup in 30 seconds — zero-CLI Mac mini host sharing, Linux cloud VM deployment, Cloudflare Tunnel, Tailscale, or your own HTTPS domain.
order: 0
---

# Cloud Deployment and Remote Connection Overview

You can run cc-haha 24/7 on an always-on Mac mini, a LAN machine, or a Linux cloud VM (Tencent Cloud, Alibaba Cloud, AWS, Hetzner, DigitalOcean, etc.), then connect from the cc-haha Desktop app on your laptop. Sessions, subagents, scheduled tasks, and IM bots keep running after you close your laptop lid, while the Desktop client skips starting its local sidecar so your laptop stays cool and light.

If you only want to check progress and approve tasks from your phone while your computer stays on, see [Phone app, H5, and IM handoff](../desktop/remote.md) — that covers **phone → this computer**. This section covers **your laptop's Desktop app → another computer or cloud server**.

![CC-Haha Server Mode overview diagram: your laptop acts as a lightweight remote controller connected over an encrypted channel to another Mac or a Linux cloud server (Chinese diagram)](../../images/server/01-server-mode-overview.png)

## 30-second decision tree

Pick your path based on the hardware you have and whether you own a domain:

```mermaid
flowchart TD
    A["Where do you want cc-haha to run?"] --> B["Another computer / Mac mini"]
    A --> C["Linux cloud VM / VPS"]

    B --> B1["Need Remote Computer Use or zero-CLI setup?"]
    B1 --> B2["Mac mini Desktop Host Mode (Recommended)"]

    C --> C1["How will your laptop reach the cloud VM?"]
    C1 --> D1["Zero-config tryout / no inbound ports"]
    C1 --> D2["No domain, want fast private mesh long-term"]
    C1 --> D3["Own a domain and want direct HTTPS"]

    D1 --> E1["Cloudflare Tunnel"]
    D2 --> E2["Tailscale Private Mesh (Recommended)"]
    D3 --> E3["Caddy / Nginx Reverse Proxy HTTPS"]
```

- **Have an always-on Mac mini or office computer** → Go straight to [Mac mini and LAN Host Mode](./mac-mini.md) (zero CLI, native Remote Computer Use).
- **Renting a Linux cloud VM (Tencent Cloud / Alibaba Cloud / VPS)** → Start with [Linux Cloud VM Deployment](./cloud-vps.md), then pick your encrypted tunnel in [Secure Public Access (CF Tunnel / Tailscale / HTTPS)](./network-https.md).
- **Already connected to a fresh server** → Jump to [After Connecting: Sync Config, Headless OAuth, and Remote Browser](./remote-features.md).

## Comparison of deployment and access options

| Option | Best for | Domain / ICP required | Inbound firewall ports | Latency & stability | Remote Browser Use | Remote Computer Use |
|---|---|---|---|---|---|---|
| **Mac mini / Desktop Host Mode** | Always-on Mac or office machine | No | None on LAN or built-in tunnel | Lowest on LAN; built-in CF tunnel or Tailscale remotely | Supported (host Chrome + Live View) | **Native support** (signed Desktop controls remote macOS) |
| **Cloud VM + Tailscale** | Long-term daily use without a domain (**Top pick**) | No | **No public port 3456 needed** | End-to-end encrypted P2P, low latency | Supported (Docker sidecar or headless Chromium) | Not available (headless Linux) |
| **Cloud VM + Cloudflare Quick Tunnel** | Zero-config testing & quick tryouts | No | **Zero inbound ports** | No account needed; URL changes on restart; higher latency in Mainland China | Supported | Not available |
| **Cloud VM + Cloudflare Named Tunnel** | Own a domain, don't want open ports or ICP filing | Domain on Cloudflare DNS | **Zero inbound ports** | Fixed HTTPS URL; subject to CF 100s idle timeout & 100 MB upload limit | Supported | Not available |
| **Cloud VM + Caddy / Nginx HTTPS** | Own a domain, want direct full-speed bandwidth | Yes (ports 80 / 443 in Mainland China require ICP filing) | Only `80` / `443`; lock `3456` to `127.0.0.1` | Direct connection, lowest latency | Supported | Not available |
| **Phone connection (for contrast)** | Checking your local computer from phone app / browser | Quick mode: no; Fixed domain: yes | Managed automatically | Uses restricted phone gateway (port `17463`), phone-only | N/A | N/A |

:::tip Don't confuse Server Connection with Phone Connection
**Settings → Phone connection** serves only the phone app and mobile browser through a restricted gateway (port `17463`) that intentionally rejects Desktop clients. To connect one cc-haha Desktop app to another computer or cloud server, always use **Settings → Server & Cloud**.
:::

## How remote mode works

Desktop communicates directly with the remote server over HTTP REST APIs (providers, filesystem, Skills, MCP, settings) and WebSockets (streaming chat, tool output, and Remote Browser Live View). The sequence below shows the end-to-end flow from initial pairing to daily chat, Live View takeover, and headless OAuth:

![CC-Haha Server Mode communication sequence diagram: 10-second pairing, REST and 30-second ws-ticket WebSocket flow, Browser Live View, and OAuth loopback relay (Chinese diagram)](../../images/server/02-server-mode-sequence.png)

1. **All code and state stay on the server**: transcripts, repositories, model configs, installed Skills, and MCP servers live on the remote host, and every tool executes there.
2. **Your laptop is a lightweight control window**: Desktop renders the UI, streams responses, uploads dragged or pasted attachments inline, and can sync your local setup to a fresh server in one click.
3. **Per-device revocable tokens**: a 5-minute single-use pairing string (`cchaha://connect?...#pair=...`) exchanges for a per-device Server Admin Token (`cch_srv_...`), stored encrypted in your OS keychain and revocable per device anytime.

For the 4-layer technical breakdown across the Electron client, encrypted ingress boundary, `Bun.serve` server core, and remote runtime (also covered in [Local Server and API](../internals/server.md)):

![CC-Haha Server Mode 4-layer technical architecture diagram: Electron client, encrypted transport boundary, Bun.serve core, and remote runtime (Chinese diagram)](../../images/server/03-server-mode-architecture.png)

## Follow in order

1. [Mac mini and LAN Host Mode](./mac-mini.md) — share another computer with your laptop with zero CLI commands.
2. [Linux Cloud VM Deployment](./cloud-vps.md) — Docker Compose, one-line installer, and Tencent Cloud / Alibaba Cloud firewall walkthrough.
3. [Secure Public Access (CF Tunnel / Tailscale / HTTPS)](./network-https.md) — avoid cleartext HTTP on the internet and pick the right encrypted path.
4. [After Connecting: Sync, Headless OAuth, and Remote Browser](./remote-features.md) — get a brand-new server ready in two minutes.
5. [Troubleshooting FAQ](./troubleshooting.md) — fix timeouts, firewalls, 401/403, WebSocket drops, version mismatches, and China mirror issues.
