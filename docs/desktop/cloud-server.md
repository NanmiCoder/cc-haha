---
title: 服务端独立部署与远程连接
nav_title: 云端服务端
description: 在 Ubuntu、局域网服务器或 Docker 中独立运行 CC-Haha Server，并用桌面客户端远程接入。
order: 10
---

# 服务端独立部署与远程连接

你可以将 CC-Haha Server 独立部署在 Ubuntu 云主机、家庭服务器或 Docker 容器中全天候运行，再用 macOS 或 Windows 桌面客户端远程连接。合上笔记本后，会话、定时任务和 IM 机器人仍继续在远端服务器执行，本机桌面端不会启动本地后台服务，保持零 CPU 与内存占用。

## 适用场景与架构

CC-Haha 桌面端内置两种运行环境：

- **本机运行（Local）**：桌面端自动启动本地内置 Server 与本地 IM 适配器进程，直接在当前电脑读写代码并执行命令。
- **远程服务端（Cloud / Remote）**：桌面端通过 HTTPS / WSS（或内网 HTTP / WS）连接独立部署的 `claude-haha server`，使用独立的管理员令牌（Admin Token）完成鉴权。

在远程模式下，会话执行、工作目录浏览与新建文件夹、文件拖拽与粘贴上传、模型供应商（Providers）、MCP 服务、技能与插件、定时任务及远端 IM 机器人都运行在远端服务器上。同时，不同服务端节点的打开标签页在桌面端彼此独立记忆，随时可以在侧边栏一键切换「本地」与多台「云端」节点。

## 第 1 步：在 Ubuntu 或 Docker 部署服务端

仓库在 `deploy/server/` 目录下提供了完整的 `Dockerfile`、`docker-compose.yml`、`systemd` 服务单元以及 Nginx / Caddy 反向代理模板。

### 方式 A：Ubuntu 源码与 systemd 部署

1. 安装基础依赖（Ubuntu 22.04 / 24.04）：

```bash
sudo apt-get update && sudo apt-get install -y git ripgrep curl ca-certificates openssh-client python3 nodejs npm
curl -fsSL https://bun.sh/install | bash
source ~/.bashrc
```

2. 拉取仓库并安装依赖、构建 Web 静态资源（供浏览器 H5 同时使用）：

```bash
git clone https://github.com/NanmiCoder/cc-haha.git /opt/cc-haha
cd /opt/cc-haha
bun install
(cd adapters && bun install)
(cd mobile && bun install)
(cd desktop && bun install && bun run build)
```

3. 生成一枚管理员令牌（仅在首次创建时明文打印一次，磁盘只保存 SHA-256 哈希）：

```bash
bun --no-env-file run ./bin/claude-haha server token create --name "my-macbook"
```

4. 前台试运行或配置 `systemd` 常驻：

```bash
bun --no-env-file run ./bin/claude-haha server start \
  --host 127.0.0.1 \
  --port 3456 \
  --workspace-root ~/projects
```

如需开机自启，将 `deploy/server/cc-haha-server.service` 复制到 `/etc/systemd/system/cc-haha-server.service`，按实际用户名和路径调整后执行：

```bash
sudo systemctl daemon-reload
sudo systemctl enable --now cc-haha-server
sudo journalctl -u cc-haha-server -f
```

### 方式 B：Docker Compose 一键部署

在仓库根目录或复制配置后执行：

```bash
docker compose -f deploy/server/docker-compose.yml up -d --build
docker logs -f cc-haha-server
```

若数据卷中尚未创建过管理员令牌，容器首次启动会自动生成一枚 `bootstrap` 令牌并在日志中打印一次。后续也可在容器内随时管理多枚命名令牌：

```bash
docker exec cc-haha-server bun --no-env-file run ./bin/claude-haha server token create --name "office-pc"
docker exec cc-haha-server bun --no-env-file run ./bin/claude-haha server token list
docker exec cc-haha-server bun --no-env-file run ./bin/claude-haha server token revoke <token-id>
```

## 第 2 步：配置安全访问（HTTPS 反向代理或组建内网）

管理员令牌具备完整的服务端管理与命令执行权限，请勿在公网裸奔明文 HTTP：

- **公网域名访问**：使用 `deploy/server/nginx.conf` 或 `deploy/server/Caddyfile` 配置 TLS 证书、`/ws/*` WebSocket 升级转发，并拦截内部 `/sdk/*` 路径。
- **内网穿透 / 虚拟局域网**：使用 Tailscale 或 WireGuard 组建私网，服务端绑定内网 IP（例如 `100.x.y.z:3456`），无需公网暴露端口。

桌面端检测到非内网地址仍在使用 `http://` 时，会在设置页给出安全告警。

## 第 3 步：在桌面客户端添加并切换远程节点

1. 打开桌面端 **设置 → 服务端连接**（或点击左侧边栏顶部的环境胶囊 **本地 → 管理服务端连接...**）。
2. 点击 **添加远程节点**，填写：
   - **节点名称**：例如 `个人 Ubuntu 云主机`
   - **服务端地址**：例如 `https://code.example.com` 或 `http://100.80.1.2:3456`
   - **管理员令牌**：粘贴 `claude-haha server token create` 生成的 `cch_srv_...` 令牌（注意：请使用服务端 Admin Token，不要填写受限的手机 H5 令牌）
   - **默认远端工作目录（可选）**：例如 `/workspace` 或 `/home/ubuntu/projects`
3. 点击 **测试连通性**，确认返回延迟、服务端版本号与远端系统信息后点击 **保存**。
4. 在节点列表中点击 **切换连接**，或随时从左侧边栏顶部的环境切换器一键切换。

### 切换时的本地进程策略

- 如果以远程模式冷启动桌面端，应用**完全不会拉起**本地后台 Server 与本地 IM 适配器。
- 从本地切换到远程时：
  - 若本机当前没有运行中的会话，且未开启本机 Cloudflare 外出连接，桌面端会自动停止本地后台服务，释放本机资源；
  - 若本机仍有任务运行或开启了外出连接，会弹窗让你选择「保持本机后台运行并切换」或「停止本机服务并切换」。

## 远程模式下的能力差异与替代方式

| 能力 | 远程服务端模式表现 |
|------|-------------------|
| 会话、子 Agent、工作流、定时任务 | 完全在远端服务器执行；关闭桌面端不会中断任务 |
| 项目选择与新建目录 | 自动切换为远端目录树浏览，支持一键切换 `--workspace-root` 根目录与在线新建文件夹 |
| 输入框拖拽 / 粘贴图片与文档 | 自动通过内联附件上传到远端会话，无需本机与远端共享磁盘路径 |
| 模型供应商、MCP、技能、远端 IM 机器人 | 完整读写远端配置；IM 页面重启按钮会直接重启远端受管 IM 适配器 |
| 内嵌交互式终端 | 对话内 Bash 工具照常在远端运行；独立终端面板展示远端提示并提供一键复制 `ssh` 命令 |
| 用本机 IDE / Finder 打开 | 自动隐藏本机应用列表，保留应用内文件预览、Diff 审阅与「复制远端路径」 |
| Computer Use（桌面 GUI 操控） | 仅在本地运行模式可用；远程模式下展示说明提示 |

更多命令行参数与接口细节见 [本地 Server 与 API](../internals/server.md)。
