---
title: WeChat Mini Program Use
nav_title: WeChat Mini Programs
description: Let Claude read and operate mini programs running in WeChat for Windows or macOS through WMPFDebugger.
order: 8
---

# WeChat Mini Program Use

The desktop app can let Claude read and operate mini programs running inside WeChat on your computer: screenshots, accessibility trees, clicks, typing, and scrolling work like the built-in browser and Chrome. Nothing is bundled; cc-haha connects to the local CDP proxy provided by [WMPFDebugger](https://github.com/evi0s/WMPFDebugger).

WMPFDebugger is a separate GPLv2 project intended for learning and research. It injects the WeChat mini program runtime. cc-haha neither modifies nor redistributes it, so you install and run it yourself. The project is not affiliated with Tencent or the WeChat team; use it at your own risk.

## Scope

| Supported | Not supported yet |
|---|---|
| List mini programs already open in WeChat | Opening or closing mini programs |
| Read page structure, screenshots, visible text, console, and network requests | WeChat on phones |
| Click, type, scroll, and wait using accessibility refs | Navigating to arbitrary URLs inside a mini program |
| Act on sensitive login or payment steps after you confirm | Bypassing login, CAPTCHA, or risk checks |

You open the mini program in WeChat. cc-haha only attaches to a running mini program, with one independent debug connection per mini program.

## Prepare WMPFDebugger

1. Install the latest WeChat for Windows or macOS and confirm mini programs open normally.
2. Follow the WMPFDebugger [README](https://github.com/evi0s/WMPFDebugger/blob/main/README.md). Download the prebuilt executable or run it from source with `npx tsx src/index.ts`.
3. Confirm your WeChat version is supported. After a WeChat update, an older WMPFDebugger build may fail to inject until it adapts.

cc-haha generates a bridge plugin in its config directory. The plugin records connected mini programs in a local JSON registry. Default paths:

```text
~/.claude/cc-haha/wmpf-bridge/cc-haha-bridge.mjs
~/.claude/cc-haha/wmpf-miniapps.json
```

On Windows this is `%USERPROFILE%\.claude\...`. If `CLAUDE_CONFIG_DIR` is set, that directory wins.

## Enable and start

Open **Settings → WeChat Mini Programs** and turn on **Enable WeChat mini program use**. This enables the feature and generates the bridge plugin; the debugger still needs to be started as described below. You can also edit `~/.claude/cc-haha/miniapp-use-config.json` (create it if missing):

```json
{
  "enabled": true,
  "cdpPort": 62000,
  "autoStart": false
}
```

Then start WMPFDebugger yourself and pass the cc-haha bridge plugin and registry. Replace the executable path with wherever you unpacked it:

```powershell
# Windows PowerShell
& "C:\path\to\wmpfdebugger.exe" --cdp-port 62000 `
  --plugin "$env:USERPROFILE\.claude\cc-haha\wmpf-bridge\cc-haha-bridge.mjs" `
  --cc-haha-bridge-registry "$env:USERPROFILE\.claude\cc-haha\wmpf-miniapps.json"
```

```bash
# macOS
./wmpfdebugger --cdp-port 62000 \
  --plugin "$HOME/.claude/cc-haha/wmpf-bridge/cc-haha-bridge.mjs" \
  --cc-haha-bridge-registry "$HOME/.claude/cc-haha/wmpf-miniapps.json"
```

The port must match `cdpPort`.

To let cc-haha start WMPFDebugger itself, set `autoStart` to `true` and provide a command:

```json
{
  "enabled": true,
  "cdpPort": 62000,
  "autoStart": true,
  "autoDetect": true,
  "wmpfCommand": ["C:\\Tools\\wmpfdebugger.exe"]
}
```

The next mini program tool call starts that command when the port is not ready and waits for it.

`wmpfCommand` is an argument array and is not run through a shell; on Windows, prefer the full path to the `.exe`. `autoDetect` is Windows x86_64 only and maps to WMPFDebugger's `--auto-detect`.

Once the debugger is running, open a mini program in WeChat and ask Claude to look at it. Claude calls `MiniAppTabs` first, then `MiniAppSnapshot`, `MiniAppAct`, and `MiniAppInspect` as needed.

## Tools

| Tool | Purpose |
|---|---|
| `MiniAppTabs` | List connected mini programs, the CDP port, and debugger state |
| `MiniAppSnapshot` | Capture a page snapshot with `@eN` refs, optionally with a screenshot |
| `MiniAppAct` | Click, type, scroll, or wait using refs, up to 10 steps at a time |
| `MiniAppInspect` | Read console, network, text, HTML, or run bounded JS |

When several mini programs are open, pass `appId`; with one you can omit it. You can also pin a default with `defaultAppId`. The `appId` is the WeChat AppID (`wx...`); when the runtime does not report one, use the session identifier shown by `MiniAppTabs`.

Snapshots expose the native WeChat tab bar as `[tab]` refs, so you can switch tabs directly; common controls such as buttons and input fields also get refs.

## Sensitive actions

Login, password, CAPTCHA, order submission, and payment steps are blocked with `sensitive_action_requires_confirmation`. Confirm in the chat first; only then does Claude retry with `confirmSensitive=true`.

You can also operate the mini program directly in WeChat at any time; cc-haha does not lock the window. For payments, account security, or irreversible actions, do them yourself and let Claude read the result afterwards.

## Troubleshooting

- **`MiniAppTabs` is empty**: check that WMPFDebugger is running on the same port, that it was started with `--plugin` and `--cc-haha-bridge-registry`, and that the mini program is open.
- **Registry is stale**: the debugger process that wrote it has exited. Restart WMPFDebugger and reopen the mini program.
- **Connection timeout**: the mini program is not open, or injection failed. Check the WMPFDebugger console first, then the WeChat and WMPFDebugger versions.
- **Connected but snapshots are empty**: some pages restrict debug domains or use unusual rendering. Try `MiniAppInspect` with `text` or `html` to see whether the page is readable.
- **Port already in use**: WMPFDebugger defaults to CDP port 62000. Stop the old process, or change `--cdp-port` and `cdpPort` together.

The proxy only listens on `127.0.0.1`. Do not expose the CDP port to the public internet.

## Related

- [Computer Use](./computer-use.md) — operate native desktop apps.
- [Workspace](./workspace.md) — the built-in browser and page preview.