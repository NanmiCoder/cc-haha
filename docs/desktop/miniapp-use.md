---
title: 微信小程序操作
nav_title: 微信小程序
description: 通过 WMPFDebugger 把电脑微信里的小程序交给 Claude 读取和操作。
order: 8
---

# 微信小程序操作

桌面端可以让 Claude 读取并操作电脑微信里的小程序：截图、读可访问性树、点击、输入、滚动，跟内置浏览器和 Chrome 的操作方式一致。底层不打包微信或调试器，而是连接 [WMPFDebugger](https://github.com/evi0s/WMPFDebugger) 提供的本地 CDP 代理。

WMPFDebugger 是独立项目，按 GPLv2 发布，只用于学习与研究，会注入微信的小程序运行时。cc-haha 不修改也不分发它；你需要自己安装并启动它。项目与腾讯、微信官方无关，使用风险由你自行承担。

## 能力范围

| 可以做 | 暂时不做 |
|---|---|
| 列出电脑微信里已打开的小程序 | 自动打开或关闭小程序 |
| 读取页面结构、截图、可见文字、控制台与网络请求 | 操作手机上的微信 |
| 按可访问性引用点击、输入、滚动、等待 | 在小程序里跳转任意 URL |
| 在用户确认后操作登录、支付等敏感步骤 | 绕过小程序的登录、验证码或风控 |

小程序需要由你在电脑微信里打开。cc-haha 只附着到已经运行的小程序，每个小程序会建立一条独立的调试连接。

## 准备 WMPFDebugger

1. 安装最新版电脑微信，确认小程序可以在微信里打开。
2. 按 WMPFDebugger 的 [README](https://github.com/evi0s/WMPFDebugger/blob/main/README.zh.md) 安装。可以下载预编译版本，也可以用 `npx tsx src/index.ts` 运行源码。
3. 先按 WMPFDebugger 的说明确认版本受支持。微信升级后，旧版 WMPFDebugger 可能无法注入，需要等它适配。

cc-haha 会在配置目录里生成一个桥接插件，用来把当前连接的小程序登记到一个本地 JSON 文件。默认位置：

```text
~/.claude/cc-haha/wmpf-bridge/cc-haha-bridge.mjs
~/.claude/cc-haha/wmpf-miniapps.json
```

Windows 使用 `%USERPROFILE%\.claude\`。如果你设置了 `CLAUDE_CONFIG_DIR`，以该目录为准。

## 开启并启动

打开「设置 → 微信小程序」，开启「启用微信小程序操作」。这会打开功能开关并生成桥接插件；调试器仍需按下面的方式启动。也可以直接编辑 `~/.claude/cc-haha/miniapp-use-config.json`（不存在就新建）：

```json
{
  "enabled": true,
  "cdpPort": 62000,
  "autoStart": false
}
```

然后手动启动 WMPFDebugger，把 cc-haha 的桥接插件和登记文件传给它。可执行文件路径按你实际解压或安装的位置替换：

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

端口要和配置里的 `cdpPort` 一致。

如果你希望 cc-haha 自己拉起 WMPFDebugger，把 `autoStart` 设为 `true`，并在 `wmpfCommand` 里写启动命令：

```json
{
  "enabled": true,
  "cdpPort": 62000,
  "autoStart": true,
  "autoDetect": true,
  "wmpfCommand": ["C:\\Tools\\wmpfdebugger.exe"]
}
```

下次调用小程序工具时，cc-haha 会在端口未就绪时启动这个命令并等待。

`wmpfCommand` 是参数数组，不经过 shell；Windows 上建议直接写 `.exe` 的完整路径。`autoDetect` 只在 Windows x86_64 上使用，等价于 WMPFDebugger 的 `--auto-detect`。

启动成功后，在电脑微信里打开一个小程序，再对 Claude 说「看看这个微信小程序」。Claude 会先调用 `MiniAppTabs`，然后按需调用 `MiniAppSnapshot`、`MiniAppAct` 和 `MiniAppInspect`。

## 工具

| 工具 | 作用 |
|---|---|
| `MiniAppTabs` | 列出当前连接的小程序、CDP 端口和调试器状态 |
| `MiniAppSnapshot` | 生成带 `@eN` 引用的页面快照，可附截图 |
| `MiniAppAct` | 用快照引用点击、输入、滚动、等待，一次最多 10 步 |
| `MiniAppInspect` | 读取控制台、网络请求、文字、HTML，或执行受限 JS |

同时打开多个小程序时，在调用里传 `appId`；只开一个时可以省略。也可以在配置里写 `defaultAppId` 固定默认目标。`appId` 就是微信小程序的 AppID（`wx` 开头），调试器没有上报 AppID 时使用 `MiniAppTabs` 显示的会话编号。

页面快照会把微信原生 tabBar 显示为 `[tab]` 引用，可以直接点击切换；按钮、输入框等常见控件也会生成引用。

## 敏感操作

登录、密码、验证码、提交订单和支付步骤会被拦截，工具会返回 `sensitive_action_requires_confirmation`，要求先在对话里得到你的确认。确认后 Claude 才会带 `confirmSensitive=true` 重试同一步。

你也可以随时在微信里直接手动操作；cc-haha 不会锁住小程序窗口。涉及付款、账号安全或不可逆操作时，建议直接自己完成，再让 Claude 继续读取结果。

## 排障

- **`MiniAppTabs` 返回空列表**：确认 WMPFDebugger 正在运行、端口一致、启动时带了 `--plugin` 和 `--cc-haha-bridge-registry`，并且已经打开小程序。
- **提示 registry stale**：写登记的调试器进程已经退出。重启 WMPFDebugger，再重新打开小程序。
- **连接超时**：小程序没有在微信里打开，或调试器注入失败。先确认 WMPFDebugger 的控制台没有报错，再检查微信与 WMPFDebugger 的版本是否匹配。
- **能连上但快照为空**：部分小程序页面限制调试域或使用特殊渲染。先用 `MiniAppInspect` 的 `text` 或 `html` 看看页面是否可读。
- **端口被占用**：WMPFDebugger 默认 CDP 端口是 62000，另开一个会失败。关闭旧进程，或在两边同时改 `--cdp-port` 与配置里的 `cdpPort`。

调试器只监听 `127.0.0.1`，不要把 CDP 端口暴露到公网。

## 相关

- [Computer Use](./computer-use.md) — 操作原生桌面应用。
- [工作区](./workspace.md) — 内置浏览器与网页预览。