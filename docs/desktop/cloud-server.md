---
title: 服务端独立部署与远程连接
nav_title: 云端服务端
description: 通过 Docker、一键脚本或 Mac mini 宿主模式运行 CC-Haha Server，并用桌面客户端 10 秒配对接入、同步模型与 Skills、使用远程浏览器和远程 Computer Use。
order: 10
---

# 服务端独立部署与远程连接

你可以把 CC-Haha 运行在局域网主机、Ubuntu 云服务器、Docker 容器或 24 小时开机的 Mac mini 上，再用笔记本上的 CC-Haha 桌面端远程连接。合上笔记本后，会话、子 Agent、定时任务和 IM 机器人继续在远端 24 小时运行，本机桌面端不会拉起本地后台服务，保持零 CPU 与内存占用。

## 选哪种部署方式？

先根据你的机器类型与需求选择最合适的运行方式：

| 方案 | 适用机器 | 启动方式 | 远程模型 / Skills / MCP | 远程 Browser Use | 远程 Computer Use |
|------|----------|----------|------------------------|------------------|-------------------|
| **方式 A：Docker Compose**（推荐新手） | Linux 云主机、NAS、局域网服务器 | `docker compose up -d` | 支持（支持一键同步与无头 OAuth） | 支持（加 `--profile browser` 自动附带 Chromium） | 不支持（无桌面 GUI） |
| **方式 B：Linux 一键安装脚本** | Ubuntu / Debian 宿主机（需要访问宿主机工具链） | 一行 `install.sh` + `systemd` | 支持（支持一键同步与无头 OAuth） | 支持（宿主机安装 Chromium 即可自动无头运行） | 仅带图形桌面时支持 |
| **方式 C：Mac mini 桌面宿主模式** | 24 小时开机的 Mac mini / 办公室 Mac | 直接运行签名版 CC-Haha 桌面端 | 直接复用宿主机配置 | 支持（宿主机 Chrome + 实时视图） | **原生支持**（通过签名 `cu-helper` 操控远端 macOS） |

## 局域网与远程通信是如何工作的？

桌面端和服务端之间通过 HTTP REST API（配置、文件、模型、Skills、MCP）与 WebSocket（流式对话、工具输出、远程浏览器实时视图）直接通信：

- **本地数据归服务端**：会话记录、工作区代码、模型配置、已安装的 Skills 与 MCP 服务都存放在服务端机器上，所有命令和工具都在服务端执行。
- **桌面端做交互窗口**：你的笔记本只负责展示界面、发送指令、拖拽/粘贴上传文件，以及在需要时把本机的模型配置、Skills 和 MCP 同步给空服务器。
- **配对令牌隔离权限**：每台配对的笔记本会拿到独立的管理员令牌（`cch_srv_...`），支持随时按设备吊销，且与受限的手机 H5 令牌隔离。

---

## 第 1 步：一键启动服务端

### 方式 A：Docker Compose 一键启动（推荐 Linux / NAS）

1. 在服务器上克隆仓库（或复制 `deploy/server/` 目录）并启动：

```bash
git clone https://github.com/NanmiCoder/cc-haha.git /opt/cc-haha
cd /opt/cc-haha

# 基础版（仅启动 CC-Haha 服务端，局域网默认监听 0.0.0.0:3456）
docker compose -f deploy/server/docker-compose.yml up -d --build

# 完整版（同时启动独立 Chromium 浏览器容器，开箱即用远程 Browser Use）
docker compose -f deploy/server/docker-compose.yml --profile browser up -d --build
```

常用可调环境变量（可在同目录 `.env` 或命令行传入）：

- `CC_HAHA_BIND`：默认 `0.0.0.0:3456`（方便局域网和 Tailscale 直连）；若前面挂公网 Nginx / Caddy 反向代理，建议改为 `127.0.0.1:3456`。
- `CC_HAHA_WORKSPACE_DIR`：宿主机挂载到容器 `/workspace` 的代码目录，默认 `./workspace`。
- `PUID` / `PGID`：容器内运行用户 `cchaha` 的 UID / GID，默认 `10001`。如果挂载宿主机上已有的代码目录（Linux 普通用户通常为 `1000:1000`），建议显式传入 `PUID=$(id -u) PGID=$(id -g)`，避免容器内写入文件时遇到权限不足。

2. 查看启动状态并生成一次性配对码（见第 2 步）：

```bash
docker exec -it cc-haha-server claude-haha server pair
```

### 方式 B：Linux 宿主机一键安装脚本（systemd 用户态常驻）

如果希望 Agent 直接使用宿主机上已有的 Docker、Python、CUDA、Git 凭证等开发环境，推荐直接装在宿主机上：

```bash
# 从仓库执行一键安装脚本（支持 Ubuntu / Debian 与 macOS，自动安装 Bun、构建并注册常驻服务）
bash deploy/server/install.sh
```

脚本会在 `~/.local/bin/` 安装 `claude-haha` 与 `cc-haha-server` 快捷命令（Linux 下自动注册用户态 `systemd` 服务，macOS 下自动注册 `launchd` 服务）。常用运维命令：

```bash
systemctl --user status cc-haha-server
journalctl --user -u cc-haha-server -f
cc-haha-server pair    # 或 claude-haha server pair
```

### 方式 C：Mac mini 桌面端宿主模式（适合 24 小时挂机 + 远程 Computer Use）

如果你有一台常驻的 Mac mini（或办公室 Mac），**不需要**单独敲命令行部署 Server——直接打开签名版 **Claude Code Haha 桌面端**即可：

1. 在 Mac mini 上打开 CC-Haha 桌面端，确保本机处于 **本地（Local）** 运行模式。
2. 进入 **设置 → 服务端连接**，找到 **本机作为服务端宿主（局域网 / Tailscale）** 卡片。
3. 点击 **生成配对码 / 连接串**，页面会自动识别本机的局域网 IP 和 Tailscale IP，并生成 5 分钟有效的一次性连接串和二维码。

> 如需在 Mac mini 上使用无人值守的远程 Computer Use，请完成本文后半段的「Mac mini 24 小时宿主配置清单」。

---

## 第 2 步：桌面端 10 秒快速配对连接

无论采用上面哪种服务端，都无需手动拼凑地址和长 Token，使用一次性配对码 10 秒即可连上：

1. 在服务端生成一次性配对码（有效期 5 分钟，用完即焚，连续输错 5 次自动锁定）：
   - **Linux / Docker**：运行 `claude-haha server pair`（Docker 中运行 `docker exec -it cc-haha-server claude-haha server pair`），终端会打印 `cchaha://connect?url=...#pair=...` 连接串以及二维码。
   - **Mac mini 宿主端**：在 **设置 → 服务端连接 → 本机作为服务端宿主** 点击 **生成配对码 / 连接串** 并复制连接串（如果同时有局域网和 Tailscale 地址，可先点击切换对应地址）。
2. 在你的笔记本上打开 CC-Haha 桌面端，进入 **设置 → 服务端连接**（或点击左侧边栏顶部的环境胶囊 **本地 → 管理服务端连接...**）。
3. 点击 **添加远程服务器**，把刚才复制的 `cchaha://connect?...#pair=...` 粘贴到顶部的 **快捷连接串 / 配对码** 输入框，点击 **一键配对添加**。
   - 桌面端会自动向服务端兑换一枚该设备专属的 `cch_srv_...` 长期令牌，并加密存入本机系统钥匙串（macOS Keychain / Windows Credential Manager）。
4. 回到节点列表点击 **切换连接**，即可开始使用。以后可随时从左侧边栏顶部的环境胶囊在 **本地** 和多台 **云端 / Mac mini** 节点之间一键切换。

### 传统手动添加与多设备令牌管理

如果你更习惯手动发放令牌（例如写进脚本），仍可使用 CLI：

```bash
claude-haha server token create --name "my-macbook"
claude-haha server token list
claude-haha server token revoke <token-id>
```

在 Mac mini 宿主模式下，也可以直接在 **设置 → 服务端连接 → 已配对的远程桌面设备** 列表中查看每台设备的最近使用时间并一键吊销。

### 网络安全建议（局域网 vs 公网）

- **同一局域网 / Tailscale / WireGuard 私网**：直接使用 `http://192.168.x.x:3456` 或 `http://100.x.y.z:3456` 即可，跨出局域网最推荐装 Tailscale（零端口转发、端到端加密）。
- **公网域名访问**：管理员令牌具备完整的服务端命令执行权限，**切勿在公网使用明文 HTTP**。请使用 `deploy/server/Caddyfile` 或 `deploy/server/nginx.conf` 配置 HTTPS 证书、开启 `/ws/*` WebSocket 升级转发，并拦截内部 `/sdk/*` 路径。

---

## 第 3 步：空服务器快速就绪（同步模型、Skills 与 MCP）

刚搭好的 Linux / Docker 服务器是空的，没有任何模型、Skills 和 MCP。首次连上空服务器后，无需逐条重配：

### 1. 一键同步本机配置

连上远程节点后，打开 **设置 → 服务端连接**：

- 若检测到远端还没有配置任何模型供应商，页面顶部会自动出现提示条，点击 **立即同步**（或随时点击当前连接行的 **同步本机配置**）打开同步向导。
- **API Key 模型供应商**：勾选要同步的供应商即可批量导入远端（自动按名称与地址去重，不会重复导入；如果本机配置了 `127.0.0.1` 本地代理，同步时会自动清除回环代理，避免远端请求失败）。
- **Skills 技能包（自动 4 类分流）**：
  - **商店重装**：原本来自技能市场的 Skill，直接让远端服务器从市场重新安装，保证平台兼容。
  - **纯文件上传**：你自己写的纯 Markdown 提示词类 Skill，默认勾选并直接上传到远端 `~/.claude/skills/`。
  - **含脚本需确认**：包含 `.sh` / `.py` / `.js` 脚本的 Skill 默认不自动勾选，勾选前会提示你确认远端环境是否具备对应解释器或依赖。
  - **仅限本机**：检测到依赖 `osascript` 等 macOS 专属命令的 Skill 会标出提醒，避免误传到 Linux 报错。
- **MCP 服务（带远端预检）**：打开向导时会自动在远端执行预检（`POST /api/mcp/preflight`）：
  - `http` / `sse` 类型的远程 MCP 标记为 **远端就绪**，可直接同步；
  - `stdio` 类型的本地进程 MCP 会检测远端是否存在对应的命令（如 `npx`、`uvx`、`python3`），并过滤指向你本机磁盘绝对路径（如 `/Users/...`）的配置。
- **通用偏好设置**：可选同步语言、权限模式与推理强度，不会覆盖远端的工作目录路径。

### 2. 在远程服务器上登录 OAuth 官方账号（无头 OAuth）

出于安全与风控考虑，本机已登录的 **Claude / ChatGPT / Grok / DeepSeek** OAuth 账号令牌**不会**跨机复制。你可以直接在连接远程服务器的状态下进入 **设置 → 模型配置** 点击登录：

- **Claude 官方账号**：点击登录会在你本机浏览器打开官方授权页；完成授权后，复制页面显示的授权码（`code#state`）粘贴回桌面端输入框并提交即可。
- **ChatGPT / Grok / DeepSeek 官方账号**：桌面端会在你当前电脑临时起一个本地回调监听（Loopback Relay），你在本机浏览器完成登录后，回调会自动中转提交给远端服务器，无需在服务器上开浏览器。如果因为特殊网络环境未能自动跳回，也可以把浏览器地址栏的完整回调链接复制粘贴到输入框中手动完成。

---

## 第 4 步：在服务器上使用 Browser Use（远程浏览器与实时视图）

连接远程服务器时，内置的「工作区浏览器」不可用（它依赖本地 Electron 窗口），Browser Use 会自动使用远端的 **托管 Chrome / Chromium**：

1. **Docker 用户**：启动时带上 `--profile browser`，`docker-compose.yml` 会自动拉起 `cc-haha-browser` 容器，并默认通过 `CC_HAHA_CHROME_CDP_URL=http://cc-haha-browser:9222` 连上（服务端会自动把容器服务名解析为 IP 字面量以通过 Chromium DevTools 校验），无需额外配置。
2. **Linux 宿主机用户**：在宿主机安装 Chromium 或 Google Chrome 后，在 **设置 → Browser Use** 打开开关，并开启 **按需自动启动托管 Chrome**。无桌面的 Linux 服务器会自动以 `--headless=new` 无头模式启动并附加容器兼容参数。
3. **外部 CDP 容器**：也可以在 **设置 → Browser Use → 外部 / Sidecar CDP 地址** 手动填入任意 `http://<host>:9222` 地址并点击 **连接 CDP**。
4. **需要登录网站或过验证码怎么办？—— 使用实时视图（Live View）**：
   - 当 Agent 正在操作远端 Chrome，或触发需要人工接管的登录 / 验证码卡片时，点击 **实时视图**（或 **打开实时视图接管**）。
   - 桌面端会直接流式渲染远端 Chrome 的画面，你可以在窗口内直接点击按钮、输入账号密码、滚动页面或切换网址。
   - 登录完成后点击 **完成，继续**，AI 会立即基于你登录好的 Cookie 继续执行任务。

---

## 第 5 步：Mac mini 24 小时宿主模式与远程 Computer Use

如果你想在出差或通勤时，用轻薄本远程指挥家里或办公室的 Mac mini 去操作微信、Xcode、Figma、企业内部桌面软件等 GUI 应用，必须使用 **方式 C：Mac mini 桌面宿主模式**（因为 macOS 原生 `cu-helper` 校验签名链 `Desktop -> Sidecar -> cu-helper`，命令行独立运行的 `claude-haha server` 无法通过签名校验）。

### Mac mini 无人值守 5 步配置清单

1. **准备虚拟显示器（关键！）**：macOS 在没有连接物理显示器时不会正常渲染窗口帧，截屏和点击会失效。
   - 推荐安装 **BetterDisplay** 创建一块 1920×1080 虚拟屏，或者插一枚十几块钱的 **HDMI / USB-C 显卡欺骗器**。
2. **防止系统休眠与断电恢复**：在 Mac mini 终端运行：

```bash
sudo pmset -a sleep 0 displaysleep 0 disksleep 0 autorestart 1
```

3. **开启自动登录与开机自启**：
   - 若希望停电重启后完全免人工恢复，需在 **系统设置 → 隐私与安全性** 关闭 FileVault 磁盘加密，并在 **用户与群组** 开启当前账号自动登录（若对物理安全要求高，保持 FileVault 开启并在重启后手动解锁一次即可）。
   - 在 **系统设置 → 通用 → 登录项** 中添加 **Claude Code Haha** 为开机自启。
   - **固定宿主端口（推荐）**：在 Mac mini 的 CC-Haha **设置 → 手机连接 → 同 Wi-Fi 访问** 中配置一个固定端口（如 `3456`），避免重启时临时端口被占导致已配对的笔记本需要更新端口。
4. **一次性授予 macOS 权限（TCC）**：
   - 在 Mac mini 本机（或通过 Tailscale + macOS 自带「屏幕共享」/ VNC 远程连上 Mac mini 的桌面）打开 CC-Haha 桌面端。
   - 进入 **设置 → Computer Use**，点击 **打开权限卡片**，依次授予 **辅助功能（Accessibility）** 和 **屏幕录制（Screen Recording）** 权限。
5. **从笔记本远程控制**：
   - 笔记本配对并切换到 Mac mini 节点后，进入 **设置 → Computer Use**（或对话输入框的 `+` 能力菜单），就能看到 Mac mini 的 Computer Use 开关与权限状态，并带有明确的远端主机横幅提示。
   - 开启时仍遵循统一的单一全局授权弹窗，并明确标注本次授权控制的是远端主机（而非你手上的笔记本）。

---

## 切换时的本地进程策略

- 如果以远程模式冷启动桌面端，应用**完全不会拉起**本地后台 Server 与本地 IM 适配器。
- 从本地切换到远程时：
  - 若本机当前没有运行中的会话，且未开启本机 Cloudflare 外出连接，桌面端会自动停止本地后台服务，释放本机资源；
  - 若本机仍有任务运行或开启了外出连接，会弹窗让你选择「保持本机后台运行并切换」或「停止本机服务并切换」。

## 远程模式下的能力对照

| 能力 | Linux / Docker 独立服务端 | Mac mini 桌面宿主模式 |
|------|---------------------------|----------------------|
| 会话、子 Agent、工作流、定时任务 | 完全在远端执行，合盖不中断 | 完全在 Mac mini 执行，合盖不中断 |
| 项目选择与新建目录 | 远端目录树浏览 + 在线新建文件夹 | 远端目录树浏览 + 在线新建文件夹 |
| 拖拽 / 粘贴图片与文档 | 自动内联上传到远端会话 | 自动内联上传到远端会话 |
| 模型供应商、Skills、MCP | 支持一键从本机同步 + 远端无头 OAuth | 直接使用 Mac mini 已有配置，也支持从本机同步 |
| 远端 IM 机器人（飞书 / 微信 / 钉钉等） | 服务端自动托管，支持远程重启 | Electron 宿主自动托管，支持远程重启 |
| Browser Use | 无头 Chrome / Docker Chromium Sidecar + **交互式实时视图** | 宿主机 Chrome + **交互式实时视图** |
| Computer Use（桌面 GUI 操控） | 不支持（无图形桌面） | **原生支持**（操控远端 Mac mini 屏幕与所有应用） |
| 交互式终端面板 | 对话内 Bash 在远端执行；终端页提供一键复制 `ssh` | 对话内 Bash 在远端执行；终端页提供一键复制 `ssh` |

更多命令行参数、配对协议与 API 接口细节，见 [本地 Server 与 API](../internals/server.md)。
