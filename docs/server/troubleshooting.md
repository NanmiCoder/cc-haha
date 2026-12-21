---
title: 云端部署与远程连接排障 FAQ
nav_title: 常见排障
description: 按报错现象速查：连接超时与安全组、401/403 与配对码锁定、WebSocket 断连、协议版本不兼容、国内镜像慢、远程 OAuth、无头浏览器与 Mac mini 休眠问题。
order: 5
---

# 云端部署与远程连接排障 FAQ

按你看到的报错或现象直接定位原因和解法。如果是桌面端本地安装、白屏或模型 API Key 报错，请看 [装不上 / 打不开 / 连不上](../start/troubleshooting.md)。

## 连接超时、无法到达或提示连不上 {#timeout}

**常见现象** — 点击「测试连接」或「一键配对添加」后一直转圈，最终报 `ETIMEDOUT`、`ECONNREFUSED`、`fetch failed` 或「无法连接到服务端」。

**按顺序排查以下 4 项：**

1. **云控制台安全组 / 防火墙未放行**：
   - 使用 Tailscale 或 Cloudflare Tunnel 时无需开入站端口；
   - 使用域名 HTTPS 时请确认安全组已放行 TCP `80` 和 `443`；
   - 仅临时直连测试时才放行 TCP `3456`，并同时检查 Linux 本机 `sudo ufw status` 或 `sudo firewall-cmd --list-all`。详细步骤见 [腾讯云与阿里云安全组设置](./cloud-vps.md#firewall)。
2. **连接串里生成了内网 IP 或 Docker 容器 IP**：
   - 看看粘贴的 `cchaha://connect?url=...` 里的地址是不是 `172.17.x.x`、`10.0.x.x` 或 `127.0.0.1`——云服务器网卡通常只绑定内网 IP，容器内也不感知外网域名。
   - 重新生成配对串时显式传入外部地址：
     ```bash
     claude-haha server pair --public-url https://code.example.com
     # 或 Tailscale IP：
     claude-haha server pair --public-url http://100.x.y.z:3456
     ```
3. **服务端只监听了 `127.0.0.1`**：
   - 只有在前面挂了同机 Caddy / Nginx 反代或 Cloudflare Tunnel 时才绑定 `127.0.0.1`。如果要通过局域网或 Tailscale 直接连端口，请确认启动参数为 `--host 0.0.0.0`（或 `CC_HAHA_BIND=0.0.0.0:3456`）。
4. **先在服务器本机自检进程是否活着**：
   ```bash
   curl -i http://127.0.0.1:3456/health
   ```
   正常会返回 `{"status":"ok",...}`。如果本机都没通，查看服务日志：`sudo journalctl -u cc-haha-server -n 50`（Docker 用 `docker logs --tail 50 cc-haha-server`）。

## 401 / 403、配对码过期或连续输错被锁定 {#auth}

| 现象 | 原因 | 怎么解决 |
|---|---|---|
| 提示 **配对码已过期 / 无效** | 一次性配对码默认 5 分钟有效、用完即焚；重新生成新码或重启服务端会让旧码立即作废 | 在服务端重新运行 `claude-haha server pair`（或 Mac mini 重新点「生成配对码」）再粘贴 |
| 提示 **`429 PAIRING_LOCKED`** | 连续 5 次输错配对码触发自动防爆破销毁 | 在服务端重新生成一枚新的配对码即可解锁 |
| 提示 **`401 Unauthorized`** | 管理员令牌（`cch_srv_...`）在服务端被吊销，或手动粘贴时漏了字符 / 带了空格 | 在 **设置 → 服务端连接** 编辑该节点重新配对，或用 `claude-haha server token create --name "laptop"` 生成新令牌 |
| 提示 **`403 Forbidden`** 且用的是 Cloudflare 地址 | 误把 **手机连接（`17463` 端口受限网关）** 生成的 Cloudflare URL 填进了桌面端服务端连接 | 手机网关只认手机 App / H5；桌面端请使用指向主服务端口（`3456`）的隧道或 Mac mini 共享卡片里的桌面主机隧道 |
| 顶部出现 **公网明文 HTTP 安全警告** | 你填了公网 IP 的 `http://` 地址（非局域网且非 `100.64.0.0/10` Tailscale 网段） | 切勿长期裸用公网明文 HTTP，按 [公网安全接入](./network-https.md) 改用 Tailscale、Cloudflare Tunnel 或 Caddy / Nginx HTTPS |

## WebSocket 反复断连、对话不流式输出或实时视图黑屏 {#websocket}

**常见现象** — 页面列表能打开，但发消息没有流式打字效果、右上角频繁提示重连，或远程浏览器 Live View 一直断线。

1. **反向代理没开 WebSocket Upgrade**：
   - Nginx 必须为 `location /ws/` 配置 `proxy_http_version 1.1;`、`Upgrade` 和 `Connection` 头，且建议把 `proxy_read_timeout` 调大到 `3600s`，同时在 `location /` 关闭 `proxy_buffering off;`。对照 [Nginx 完整模板](./network-https.md#https-proxy) 核对。
2. **Cloudflare 免费版 100 秒空闲与网络抖动**：
   - 确认启动 `cloudflared` 时带了 `--protocol http2`（国内网络不要走默认 QUIC/UDP）。
   - 如果国内运营商访问 Cloudflare 边缘节点丢包严重导致频繁重连，建议改用 [Tailscale 私网直连](./network-https.md#tailscale)。
3. **Token 被撤销后长连接主动断开**：
   - 服务端吊销某台设备的 `cch_srv_...` 令牌时，会立刻切断该设备所有活跃 WebSocket；属于正常安全行为，重新配对即可。

## 提示协议版本不兼容或功能异常 {#version}

**常见现象** — 连接状态栏提示桌面端与服务端版本不一致、协议不兼容，或部分新按钮灰掉 / 报错。

**原因** — 你的笔记本桌面端已经自动更新到最新版，而云端服务器上的 `cc-haha-server` 还停留在旧版本（或反过来）。

**怎么办：**
- **一键脚本部署的服务器**：直接重跑一次安装命令，脚本会自动拉取最新代码、重新构建并平滑重启服务：
  ```bash
  curl -fsSL https://raw.githubusercontent.com/NanmiCoder/cc-haha/main/deploy/server/install.sh | bash -s -- --cn
  ```
- **Docker Compose 部署的服务器**：
  ```bash
  cd /opt/cc-haha
  git pull --ff-only
  docker compose -f deploy/server/docker-compose.yml up -d --build
  ```
- **笔记本桌面端**：打开 **设置 → 关于** 检查并更新到最新正式版。

## 国内云服务器部署与远程能力常见坑

### 1. 拉取 GitHub / npm / Docker 镜像卡住、超时或报 `curl: (22) ... 502`

- **报 `curl: (22) The requested URL returned error: 502`**：通常是服务器登录环境里残留了已失效的本机代理（例如 `/etc/profile.d/proxy.sh` 里设了 `http_proxy=http://127.0.0.1:8080`）。先执行 `env | grep -i proxy` 检查，如代理不可用请临时清除后重试：
  ```bash
  unset http_proxy https_proxy HTTP_PROXY HTTPS_PROXY all_proxy ALL_PROXY
  ```
- **一键脚本**：务必附带 `--cn` 参数（会自动通过 `registry.npmmirror.com` 下载 Bun 与 npm 依赖）；如果 `raw.githubusercontent.com` 超时，可改用 jsDelivr 镜像地址拉取安装脚本：
  ```bash
  curl -fsSL https://fastly.jsdelivr.net/gh/NanmiCoder/cc-haha@main/deploy/server/install.sh | bash -s -- --cn
  ```
  若 GitHub `git clone` 也慢，可指定镜像仓库地址：`CC_HAHA_REPO_URL=<镜像地址> curl ... | bash -s -- --cn`。
- **Docker 镜像与构建**：先在 `/etc/docker/daemon.json` 配置云厂商官方加速源并执行 `sudo systemctl restart docker`，构建时加 `CN_MIRROR=1` 自动切换阿里云 Debian APT 源与 `npmmirror`：
  ```bash
  CN_MIRROR=1 docker compose -f deploy/server/docker-compose.yml up -d --build
  ```

### 2. 国内云主机远程登录 Claude / ChatGPT / Grok OAuth 失败或超时

浏览器授权完成后，最后一步由**云端服务器**去向海外上游换取 Token。大陆云主机如果直连不通海外接口，请先连上该云端节点，在 **设置 → 通用 → 网络** 配置**远端服务器可用**的 HTTP / HTTPS 代理后再重试登录。

### 3. 远程 Browser Use 启动失败，或实时视图中文显示成「豆腐块」方块

- **无浏览器或 Snap 权限受限**：推荐使用一键脚本的 `--with-browser` 参数，或 Docker 的 `--profile browser` 独立浏览器容器；若宿主机手动装了 Ubuntu Snap 版 Chromium，建议改装官方 `.deb` 版 Google Chrome / Chromium 或使用 Docker Sidecar。
- **中文页面显示方块（豆腐块）**：Linux 最小化镜像默认缺中文字体，安装 Noto CJK 字体后重启浏览器即可：
  ```bash
  sudo apt-get update && sudo apt-get install -y fonts-noto-cjk
  ```

### 4. Mac mini 远程一段时间后失联或 Computer Use 截屏黑屏

- **截屏黑屏 / 点不到按钮**：Mac mini 没接物理显示器时 macOS 会停止渲染窗口帧。安装 **BetterDisplay** 建一块虚拟屏，或插一枚 HDMI / USB-C 显卡欺骗器，详见 [Mac mini 无人值守清单](./mac-mini.md#unattended)。
- **隔天失联**：确认已跑过 `sudo pmset -a sleep 0 displaysleep 0 disksleep 0 autorestart 1`，并且已经在 Mac mini 的设置里配置了**固定端口**（避免重启后端口漂移）。
