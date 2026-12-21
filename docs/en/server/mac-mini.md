---
title: Mac mini and LAN Host Mode
nav_title: Mac mini Host
description: Share an always-on Mac mini or office computer with your laptop with zero CLI commands — over LAN, built-in Cloudflare Tunnel, or Tailscale, with 24/7 unattended Remote Computer Use.
order: 1
---

# Mac mini and LAN Host Mode

If you have an always-on Mac mini at home or a desktop machine at the office, you do **not** need to run a standalone CLI server. Open the signed cc-haha Desktop app on that machine and pair your laptop in three quick steps.

Compared with a headless Linux VM, Desktop Host Mode gives you two big advantages:
- **Zero deployment overhead**: reuse the models, Git credentials, repositories, and local toolchains already set up on that computer.
- **Native Remote Computer Use**: control GUI apps like Xcode, Figma, WeChat, or internal desktop tools on your remote Mac mini. Native macOS `cu-helper` verifies the signed bundle chain (`Desktop → Sidecar → cu-helper`), which only works in Desktop Host Mode — never under headless CLI or `launchd` standalone mode.

## Step 1: Share your host computer (Mac mini)

1. Open **cc-haha Desktop** on the Mac mini and make sure it is running in **Local** mode.
2. Go to **Settings → Server & Cloud** and open the **Share this computer with other devices (LAN / Public Tunnel / Tailscale)** section.
3. Pick how your laptop will reach it:
   - **Same Wi-Fi / Office LAN**: keep the automatically detected LAN address (for example `http://192.168.1.20:3456`).
   - **Away from home · Built-in Cloudflare Tunnel (no extra software)**: enable the built-in **Cloudflare Public Tunnel** right inside the card (Quick Tunnel needs no account; Named Tunnel accepts your Cloudflare token for a fixed HTTPS hostname) and turn on Keep Awake. This tunnel fronts the main desktop server port and stays strictly isolated from the restricted phone gateway.
   - **Away from home · Tailscale private mesh (recommended long-term)**: install [Tailscale](./network-https.md#tailscale) on both machines; the card detects the `100.x.y.z` address automatically so you can select it in one click.
   - **Custom public address (optional)**: if you run your own reverse proxy or tunnel domain, enter it in the custom public URL field.
4. Click **Generate Pairing Code** and copy the `cchaha://connect?...#pair=...` connect string (valid for 5 minutes, single-use).

:::info
Desktop pairs by pasting the connect string — do not scan a Desktop pairing string with a phone camera or WeChat. To connect your phone to your computer, use **Settings → Phone connection** instead.
:::

## Step 2: Pair from your laptop in 10 seconds

1. On your laptop, open **cc-haha Desktop** and go to **Settings → Server & Cloud** (or click the **Local** environment pill in the sidebar → **Connect to remote / cloud server...**).
2. Click **Add Remote Node** and paste `cchaha://connect?...#pair=...` into **Quick Connect String / Pairing Code**.
3. Keep **Switch to this node immediately after saving / pairing** checked and click **Pair & Add**.
   - Desktop exchanges the one-time code for a per-device `cch_srv_...` admin token and saves it in your OS keychain (macOS Keychain / Windows Credential Manager).
4. Once switched, jump back and forth between **Local** and your **Mac mini** anytime from the sidebar environment pill.

### Managing and revoking paired devices

On the Mac mini under **Settings → Server & Cloud → Paired Remote Desktops**, you can inspect every paired laptop and its last-used timestamp. Click **Revoke** anytime to immediately invalidate that device's token and disconnect its active WebSocket sessions.

## 24/7 Unattended Host & Remote Computer Use Checklist {#unattended}

To leave a headless Mac mini running unattended in a closet or on a desk — and trigger **Remote Computer Use** reliably from anywhere — complete all five items below:

### 1. Attach a virtual display (critical)

Without an active display, macOS suspends GPU window rendering, causing screenshots to come back black and clicks to miss. Choose one:

- **Software (recommended)**: install **BetterDisplay**, create a `1920×1080` virtual display, and set it to connect automatically at login.
- **Hardware**: plug an inexpensive **HDMI or USB-C dummy plug** into the Mac mini.

### 2. Disable sleep and enable auto-restart after power loss

Run once in Terminal on the Mac mini:

```bash
sudo pmset -a sleep 0 displaysleep 0 disksleep 0 autorestart 1
```

While the built-in Cloudflare Tunnel is active, cc-haha also holds an app-level power-save blocker; system-level `pmset` ensures macOS itself never enters deep sleep during idle periods and boots back up automatically after a power outage.

### 3. Enable Launch at Login and pin a fixed port

- **Automatic login** (optional): for hands-free recovery after power outages, turn off FileVault under **System Settings → Privacy & Security** and enable automatic login under **Users & Groups**. If physical security requires FileVault, keep it enabled and unlock once after reboots.
- **Launch at Login**: add **Claude Code Haha** under **System Settings → General → Login Items**.
- **Pin the host port (strongly recommended)**: under **Settings → Phone connection → Same Wi-Fi** (Advanced connection settings) on the Mac mini, set a fixed port such as `3456` and restart the app. Without a fixed port, a reboot can pick a different port and break existing laptop profiles.

:::warning Remote Computer Use requires Desktop Host Mode
Do not replace Desktop Host Mode with a headless `launchd` `claude-haha server start` daemon if you need Remote Computer Use. Native macOS `cu-helper` verifies the signed Desktop app chain and will not run under a standalone CLI daemon.
:::

### 4. Grant macOS TCC permissions once

1. Directly on the Mac mini (or via Tailscale + macOS **Screen Sharing** / VNC), open cc-haha Desktop.
2. Go to **Settings → Computer Use → Open Permission Card** and grant both **Accessibility** and **Screen Recording**.
3. **Fully quit and relaunch cc-haha** so macOS applies the permissions to the running process.

### 5. Control remotely from your laptop

After switching your laptop to the Mac mini node, **Settings → Computer Use** (and the composer `+` menu) displays the Mac mini's permission status with a prominent remote-host banner. Turning it on uses the single global consent dialog, explicitly confirming that the agent will control the remote Mac mini rather than your local laptop.

## Next steps

- Want low-latency private access to your Mac mini from anywhere? See [Tailscale setup](./network-https.md#tailscale).
- Want to sync Skills or use Remote Browser Live View? See [After Connecting: Sync, OAuth, and Remote Browser](./remote-features.md).
- Seeing black screenshots or connection drops? Check the [Troubleshooting FAQ](./troubleshooting.md).
