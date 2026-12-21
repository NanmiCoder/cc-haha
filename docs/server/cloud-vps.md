---
title: 腾讯云 / 阿里云 Linux 云服务器部署
nav_title: 云服务器部署
description: 从选机规格到 Docker Compose、一键安装脚本（支持国内加速与 root 运行）、腾讯云与阿里云安全组放行，手把手完成 Linux 云服务器部署与 10 秒配对。
order: 2
---

# 腾讯云 / 阿里云 Linux 云服务器部署

这篇教程面向已经在腾讯云（轻量应用服务器 / CVM）、阿里云（ECS / 轻量应用服务器）或其他 Linux VPS 上买好服务器的读者。按步骤操作，5 到 10 分钟就能把 cc-haha 独立服务端跑起来并用笔记本连上。

## 部署前准备（小白先看这 3 件事）

1. **推荐服务器规格**：
   - **纯代码开发 / IM 机器人**：`2 核 2 GB` 内存起（推荐 `2 核 4 GB`，跑 Node / Python / Rust 构建更宽裕），硬盘 `40 GB` 以上。
   - **同时启用远程 Browser Use（无头浏览器）**：建议 `2 核 4 GB` 起步，避免 Chromium 吃满内存被系统杀掉。
   - **推荐系统**：Ubuntu 22.04 / 24.04 LTS（最省心）；一键脚本同样兼容 Debian 以及基于 `dnf`/`yum` 的 Alibaba Cloud Linux、CentOS Stream、Rocky Linux。
2. **国内大陆机房的 2 个现实提醒**：
   - 拉取 GitHub 代码与 Docker Hub 镜像可能较慢或超时——下方已给出 `--cn` 国内加速参数与镜像配置。
   - 如果后续要在云主机上使用 **Claude / ChatGPT / Grok 官方账号**或海外 API，云主机本身需要能访问对应模型接口（可通过远端网络代理解决，见 [远程登录与网络代理](./remote-features.md#oauth)）；使用 DeepSeek、Kimi、智谱 GLM 等国内 API 则可直连无障碍。
3. **先想好连入方式（决定要不要开安全组端口）**：
   - **不想开公网 3456 端口、也没有域名**：推荐配 **Tailscale** 或 Docker 内置 **Cloudflare Tunnel**（免开安全组，安全且免备案）。
   - **有已备案域名（或海外服务器 + 域名）**：安全组只开 `80` 和 `443`，用 Caddy / Nginx 做 HTTPS 反代。
   - 详见 [公网安全接入全攻略](./network-https.md)。

## 方式一：Docker Compose 部署（推荐新手） {#docker}

Docker 方式把运行环境打包隔离，升级和清理最干净，也最容易一键附带独立的 Chromium 浏览器容器或 Cloudflare 隧道容器。

### 1. 确认服务器已安装 Docker

SSH 登录服务器后执行 `docker compose version`。如果提示未安装，Ubuntu / Debian 可执行：

```bash
curl -fsSL https://get.docker.com | sudo sh
sudo usermod -aG docker "$USER"
```

:::tip 国内服务器拉 Docker 镜像慢怎么办？
腾讯云和阿里云控制台都提供免费的官方 Docker 镜像加速地址（或使用可用的国内镜像源），写入 `/etc/docker/daemon.json` 的 `registry-mirrors` 后执行 `sudo systemctl restart docker` 即可显著提速。
:::

### 2. 拉取代码并启动容器

```bash
git clone https://github.com/NanmiCoder/cc-haha.git /opt/cc-haha
cd /opt/cc-haha
```

根据你的需要任选下面一种启动命令：

```bash
# 1) 基础版：启动 cc-haha 服务端（默认监听 0.0.0.0:3456）
docker compose -f deploy/server/docker-compose.yml up -d --build

# 国内大陆服务器强烈建议加 CN_MIRROR=1（自动切换阿里云 Debian APT 源与 npmmirror，加速镜像构建）：
CN_MIRROR=1 docker compose -f deploy/server/docker-compose.yml up -d --build

# 2) 带远程浏览器版：额外拉起独立 Chromium 容器，开箱即用 Browser Use
docker compose -f deploy/server/docker-compose.yml --profile browser up -d --build

# 3) 零安全组端口版：附带 Cloudflare Quick Tunnel，免开 3456 端口直接拿 HTTPS 地址
docker compose -f deploy/server/docker-compose.yml --profile tunnel up -d --build

# 4) 组合版：同时启用远程浏览器 + Cloudflare 隧道
docker compose -f deploy/server/docker-compose.yml --profile browser --profile tunnel up -d --build
```

常用环境变量（可写在 `deploy/server/.env` 或直接加在命令前）：

| 环境变量 | 默认值 | 说明 |
|---|---|---|
| `CC_HAHA_PUBLIC_URL` | 空 | **云服务器强烈建议设置**，例如 `https://code.example.com` 或 `http://100.x.y.z:3456`。设置后生成配对串时会自动填入这个外部地址，而不是容器内网 IP |
| `CN_MIRROR` | `0` | 设为 `1` 开启国内构建加速（容器构建时自动使用阿里云 Debian 镜像源与 `npmmirror` 下载 Node / npm 依赖，避免在 `deb.debian.org` 卡住） |
| `CC_HAHA_BIND` | `0.0.0.0:3456` | 宿主机监听地址。如果前面挂了 Caddy / Nginx 反代，改为 `127.0.0.1:3456` 锁死本机 |
| `CC_HAHA_WORKSPACE_DIR` | `./workspace` | 宿主机挂载到容器 `/workspace` 的项目目录 |
| `PUID` / `PGID` | `10001` | 容器运行用户 UID / GID。挂载宿主机已有代码目录（常见 `1000:1000`）时传 `PUID=$(id -u) PGID=$(id -g)` 防止无权写入 |
| `CF_TUNNEL_TOKEN` | 空 | 搭配 `--profile tunnel` 使用固定域名 Named Tunnel 时填入；留空则自动启动免账号的 Quick Tunnel |

如果用了 `--profile tunnel` 的免账号 Quick Tunnel，运行下面命令即可从日志里看到分配好的 `https://xxx.trycloudflare.com` 公网地址：

```bash
docker logs cc-haha-tunnel 2>&1 | grep -oE 'https://[a-z0-9-]+\.trycloudflare\.com' | tail -n 1
```

### 3. 生成一次性配对码

```bash
# 如果启动时已设 CC_HAHA_PUBLIC_URL，可直接运行：
docker exec -it cc-haha-server claude-haha server pair

# 或者在配对时临时指定对外访问地址（域名 / Tailscale IP / CF 隧道地址）：
docker exec -it cc-haha-server claude-haha server pair --public-url https://code.example.com
```

终端会输出一行 `cchaha://connect?url=...#pair=...`，跳到本文 [第 4 步：笔记本 10 秒配对](#pair-from-laptop) 即可连上。

## 方式二：Linux 一键安装脚本（直接用宿主机环境） {#install-script}

如果你希望 Agent 直接调用服务器上已经装好的 Python、CUDA、Docker、Go、Git 凭证等宿主机工具链，直接装在宿主机上最顺手。

### 1. 一键安装命令

```bash
# 海外服务器标准安装
curl -fsSL https://raw.githubusercontent.com/NanmiCoder/cc-haha/main/deploy/server/install.sh | bash

# 国内服务器（腾讯云 / 阿里云）推荐加上 --cn 开启国内镜像加速，并透传外部访问地址
curl -fsSL https://raw.githubusercontent.com/NanmiCoder/cc-haha/main/deploy/server/install.sh | bash -s -- \
  --cn \
  --public-url https://code.example.com
```

:::info 关于 root 用户与系统服务
腾讯云、阿里云新购服务器默认以 `root` 身份 SSH 登录。新版 `install.sh` 已完整兼容 `root`：以 `root` 运行时会自动创建（或复用）专用非特权系统账号 `cchaha`，并注册系统级 `/etc/systemd/system/cc-haha-server.service`；以普通用户运行时则注册用户态 `systemd` 服务。脚本默认跳过耗时的 H5 前端构建，几分钟内即可装完。
:::

常用安装参数：

| 参数 | 作用 |
|---|---|
| `--cn` | 开启国内加速：通过 `registry.npmmirror.com` 下载 Bun 运行时与 npm 依赖（如 GitHub 克隆仓库慢，可在命令前加 `CC_HAHA_REPO_URL=<镜像仓库地址>`；如 `raw.githubusercontent.com` 超时，可改用 jsDelivr 链接下载 `install.sh`） |
| `--public-url <url>` | 配置配对串使用的外部地址（如 `https://code.example.com` 或 `http://100.x.y.z:3456`） |
| `--no-browser` | 跳过无头 Chrome / Chromium 与中文字体安装（默认会自动安装，确保远程 Browser Use 开箱即用；极简小内存机器可用此参数跳过） |
| `--port <port>` | 修改默认监听端口（默认 `3456`） |
| `--host <host>` | 修改绑定地址（默认 `0.0.0.0`；配了 Caddy / Nginx 反代可设为 `127.0.0.1`） |
| `--uninstall` | 停止服务并干净卸载已注册的系统服务与安装目录 |

### 2. 日常运维：配对、查日志与升级

```bash
# 生成 5 分钟有效的一次性配对串（如安装时未传 --public-url，可在这里临时指定）
cc-haha-server pair --public-url http://100.x.y.z:3456

# 查看服务运行状态与实时日志（root 安装的系统级服务）
sudo systemctl status cc-haha-server
sudo journalctl -u cc-haha-server -f

# 普通用户安装的用户态服务请加 --user
systemctl --user status cc-haha-server
journalctl --user -u cc-haha-server -f

# 升级到最新版本：重新执行一次安装命令即可，脚本会自动拉取新代码并重启服务
curl -fsSL https://raw.githubusercontent.com/NanmiCoder/cc-haha/main/deploy/server/install.sh | bash -s -- --cn
```

## 腾讯云与阿里云安全组及防火墙设置 {#firewall}

云服务器的入站端口默认全部拦截。**在动手开端口前，先对照你的接入方式决定要放行哪个端口：**

:::danger 安全红线：不要长期把明文 3456 端口对全网（0.0.0.0/0）开放
管理员令牌拥有服务器完整命令行执行权限。
- **使用 Tailscale 或 Cloudflare Tunnel**：**不需要在云控制台放行任何入站端口**（直接跳过本节）。
- **使用自有域名 + Caddy / Nginx HTTPS**：只需放行 **TCP `80`**（用于自动申请证书）和 **TCP `443`**（HTTPS 流量），并把服务端绑定改为 `127.0.0.1:3456`。
- **仅限临时连通测试**：才临时放行 TCP `3456`，并尽量把来源 IP 限制为你自己当前的公网 IP（`<你的IP>/32`），测试完切到 Tailscale 或 HTTPS 后立即删掉规则。
:::

### 腾讯云轻量应用服务器（Lighthouse）

1. 登录腾讯云控制台，进入 **轻量应用服务器**，点击你的实例名称。
2. 切到顶部 **防火墙** 标签页，点击 **添加规则**。
3. 按以下内容填写并确定：
   - **应用类型**：自定义
   - **来源**：仅填 `80` / `443` 时选 `0.0.0.0/0`；若临时测试 `3456` 请填 `<你的公网IP>/32`
   - **协议**：`TCP`
   - **端口**：HTTPS 填 `80,443`（临时测试填 `3456`）
   - **策略**：允许

### 腾讯云 CVM（云服务器）

1. 进入 **云服务器 CVM → 实例**，点击实例 ID，切到 **安全组** 标签页，点击已绑定的安全组名称进入规则页。
2. 在 **入站规则** 点 **添加规则**：
   - **来源**：`0.0.0.0/0`（针对 `80,443`）或 `<你的公网IP>/32`（针对临时测试 `3456`）
   - **协议端口**：`TCP:80,443`（或临时测试 `TCP:3456`）
   - **策略**：允许，点击 **完成**。

### 阿里云 ECS / 轻量应用服务器

- **阿里云 ECS**：
  1. 登录阿里云控制台，进入 **云服务器 ECS → 实例**，找到目标实例，点击右侧 **更多 → 网络和安全组 → 安全组配置**。
  2. 点击目标安全组的 **配置规则**，在 **入方向** 点击 **手动添加**。
  3. 填写：**授权策略** 选 `允许`，**协议类型** 选 `自定义 TCP`，**目的端口范围** 填 `80/80` 和 `443/443`（需分两条添加；临时测试填 `3456/3456`），**授权对象** 填 `0.0.0.0/0`（临时测试 `3456` 填 `<你的公网IP>/32`），点击 **保存**。
- **阿里云轻量应用服务器**：进入实例详情 → 左侧 **安全 → 防火墙** → **添加规则**，按同样端口放行。

### 检查 Linux 系统自带防火墙（UFW / firewalld）

部分系统镜像自带系统防火墙，云控制台放行后系统内部仍可能拦住：

```bash
# Ubuntu / Debian（UFW）：先看状态，如果显示 active 再放行对应端口
sudo ufw status
sudo ufw allow 80/tcp
sudo ufw allow 443/tcp
# 若仅通过 Tailscale 访问，无需放行公网 3456，可放行 tailscale0 网卡：
sudo ufw allow in on tailscale0 to any port 3456 proto tcp

# Alibaba Cloud Linux / CentOS / Rocky（firewalld）
sudo firewall-cmd --state
sudo firewall-cmd --permanent --add-service=http --add-service=https
sudo firewall-cmd --reload
```

## 第 4 步：笔记本 10 秒配对连接 {#pair-from-laptop}

拿到终端打印的 `cchaha://connect?url=...#pair=...` 连接串后：

1. 打开笔记本上的 **cc-haha 桌面端**，进入 **设置 → 服务端连接**。
2. 点击 **添加远程节点**，将整段 `cchaha://connect?...#pair=...` 粘贴到顶部 **快捷连接串 / 配对码** 输入框。
3. 勾选 **保存 / 配对后立即切换到此节点**，点击 **一键配对添加**。
   - 如果终端打印的 `url=` 里不小心填成了内网 IP（例如 `172.17.0.2` 或 `10.0.x.x`），只需重新运行 `claude-haha server pair --public-url <真实外部地址>` 生成新串，或在弹窗里展开「手动配置」把地址改对。
4. 切换成功后，顶部会自动提示一键同步本机的模型与 Skills，接着看 [连上之后：同步配置、远程登录与远程浏览器](./remote-features.md)。

## 下一步

- 还没配好安全加密通道？立刻前往 [公网安全接入（CF Tunnel / Tailscale / HTTPS）](./network-https.md)。
- 遇到连接超时、401 或国内拉镜像失败？直接查 [常见排障 FAQ](./troubleshooting.md)。
