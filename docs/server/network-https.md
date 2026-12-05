---
title: 公网安全接入：CF Tunnel、Tailscale 与 HTTPS
nav_title: 安全与公网接入
description: 为什么不要长期裸用公网 IP 明文 HTTP，以及 Cloudflare Tunnel、Tailscale 私网、Caddy 自动 HTTPS 和 Nginx 反向代理的完整手把手配置。
order: 3
---

# 公网安全接入：CF Tunnel、Tailscale 与 HTTPS

当你把 cc-haha 跑在公网云服务器或家里的 Mac mini 上时，管理员令牌（`cch_srv_...`）和同步过去的模型 API Key 都具备极高权限。

:::danger 为什么不要长期裸用 `http://公网IP:3456`？
1. **令牌与密钥明文裸奔**：普通 `http://` 流量在运营商、公司路由器或咖啡馆 Wi-Fi 节点上未经加密，管理员令牌、模型 API Key 和代码对话内容都有泄露风险。
2. **端口暴露面大**：把 `3456` 对全网开放容易被自动化扫描器持续探测。

因此，除了同一家庭 / 办公室可信局域网和 Tailscale / WireGuard 加密私网外，公网访问请务必选用下面三种加密方案之一。
:::

## 三种安全方案怎么选？

| 方案 | 是否需要域名 | 是否要开安全组端口 | 最适合谁 |
|---|---|---|---|
| **Cloudflare Tunnel** | Quick 模式不需要；Named 模式需要托管在 CF 的域名（免国内备案） | **零入站端口** | 想零配置快速试玩、或不想折腾防火墙和备案 |
| **Tailscale 私网（国内首选）** | 不需要 | **零入站端口** | **没有域名、希望国内低延迟长期稳定使用**的个人与小团队 |
| **自有域名 + Caddy / Nginx** | 需要域名（国内大陆机房 `80` / `443` 需备案） | 仅开 `80`、`443` | 已有域名，追求直连带宽上限与零第三方中转 |

## 方案一：Cloudflare Tunnel（免开端口 · 免备案） {#cloudflare-tunnel}

Cloudflare Tunnel 由服务器主动向 Cloudflare 建立一条加密出站隧道，**服务器安全组不需要开放任何入站端口**，也不需要国内 ICP 备案，自带免费 HTTPS 证书。

:::info 与「手机连接」内置网关的区别
cc-haha 的 **设置 → 手机连接** 内置的 Cloudflare 隧道指向受限手机网关（本机端口 `17463`），会主动拦截桌面端管理接口，**不能直接拿手机连接出来的地址给笔记本桌面端用**。
桌面端远程连接必须把 Cloudflare Tunnel 指向主服务端口（独立服务端 `3456`，或 Mac mini 共享模式内置的桌面主机隧道）。
:::

### 方式 A：Quick Tunnel（零账号、30 秒试玩）

适合临时体验或快速验证。不需要注册 Cloudflare 账号，但每次重启容器 / 进程都会分配一个新的随机 `https://*.trycloudflare.com` 地址：

- **Docker Compose 用户**：直接用 `--profile tunnel` 启动，见 [云服务器 Docker 部署](./cloud-vps.md#docker)。
- **Linux 宿主机一键脚本用户**：安装 [cloudflared](https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/downloads/) 后执行：

```bash
cloudflared tunnel --no-autoupdate --protocol http2 --url http://127.0.0.1:3456
```

- **Mac mini 桌面共享模式用户**：直接在 **设置 → 服务端连接 → 共享本机给其他设备** 中开启内置的 Cloudflare 公网隧道，无需手动装命令行。

拿到终端或界面显示的 `https://随机名称.trycloudflare.com` 后，在服务端运行：

```bash
claude-haha server pair --public-url https://随机名称.trycloudflare.com
```

把输出的 `cchaha://connect?...` 粘贴到笔记本桌面端即可。

### 方式 B：Named Tunnel（免费账号 + 固定域名）

如果你有一个域名（托管到免费的 Cloudflare DNS），即可拿到永久不变的 HTTPS 地址（如 `https://code.example.com`），且依然无需开 `80` / `443` 安全组端口、免国内备案：

1. 登录 [Cloudflare Zero Trust 控制台](https://one.dash.cloudflare.com/)，进入 **Networks → Tunnels → Create a tunnel**，选择 **Cloudflared** 并命名（例如 `cc-haha-vps`）。
2. 复制页面给出的 Tunnel Token（`eyJ...` 开头那段，或直接复制整条安装命令）。
3. 在 **Public Hostname** 添加一条路由：
   - **Subdomain / Domain**：填入你的域名，如 `code.example.com`。
   - **Service**：Type 选 `HTTP`，URL 填 `127.0.0.1:3456`（Docker `--profile tunnel` 下填 `cc-haha-server:3456`）。
4. 启动隧道：
   - **Docker 用户**：在 `deploy/server/.env` 中写入 `CF_TUNNEL_TOKEN=<你的Token>` 和 `CC_HAHA_PUBLIC_URL=https://code.example.com`，再执行：
     ```bash
     docker compose -f deploy/server/docker-compose.yml --profile tunnel up -d
     ```
   - **Linux 宿主机用户**：按 Cloudflare 页面提示安装系统服务，或运行：
     ```bash
     cloudflared tunnel --no-autoupdate --protocol http2 run --token <你的Token>
     ```
5. 把服务端监听收口到 `127.0.0.1:3456`，并生成配对串 `claude-haha server pair --public-url https://code.example.com`。

### Cloudflare Tunnel 使用限制须知

- **国内网络延迟**：免费版 Cloudflare 流量通常绕行海外节点，国内直连时延迟会高于国内直连或 Tailscale；务必带上 `--protocol http2` 避免国内运营商对 UDP / QUIC 限速。
- **100 秒空闲超时**：Cloudflare 对单次 HTTP 请求与空闲连接有 100 秒超时限制（cc-haha 的 WebSocket 每 30 秒发送心跳保活，正常对话不会断，但单个极慢同步请求超时时建议改用 Tailscale 或直连 HTTPS）。
- **单请求 100 MB 上传上限**：足够日常拖拽图片与文档（cc-haha 默认单请求上限 32 MB），但不要通过它传输超大压缩包。

## 方案二：Tailscale 私网直连（国内无域名长期首选） {#tailscale}

Tailscale 会在你的笔记本和云服务器（或 Mac mini）之间建立点对点加密虚拟局域网（底层 WireGuard），每台设备拿到一个固定的 `100.x.y.z` 私有 IP：

- **不用买域名、不用备案、不用配 SSL 证书**；
- **云服务器安全组不用开 `3456` 公网端口**，互联网上任何陌生人都扫不到你的服务；
- **端到端加密**：虽然连接地址写的是 `http://100.x.y.z:3456`，但底层隧道本身就是 WireGuard 强加密，桌面端识别到 `100.64.0.0/10` 网段不会报明文风险警告，且国内走直连 P2P 延迟极低。

### 4 步完成配置

1. **在 Linux 云服务器上安装并登录 Tailscale**：
   ```bash
   curl -fsSL https://tailscale.com/install.sh | sh
   sudo tailscale up
   ```
   终端会打印一个登录链接，在浏览器打开并用同一个账号（GitHub / Google / Microsoft 均可）确认授权。
2. **查看服务器的 Tailscale IP**：
   ```bash
   tailscale ip -4
   # 示例输出：100.88.12.34
   ```
3. **在你的笔记本上也安装并登录同一个 Tailscale 账号**：
   - 前往 [tailscale.com/download](https://tailscale.com/download) 安装 macOS / Windows 客户端并登录同一账号。
   - 如连接 Mac mini，同样在 Mac mini 上安装 Tailscale 并登录。
4. **用 Tailscale 地址生成配对串并连入**：
   ```bash
   # Linux 宿主机
   cc-haha-server pair --public-url http://100.88.12.34:3456

   # Docker 容器
   docker exec -it cc-haha-server claude-haha server pair --public-url http://100.88.12.34:3456
   ```
   （Mac mini 用户直接在 **设置 → 服务端连接** 里点击切换到自动识别出的 `100.x.y.z` 地址即可。）

:::tip 进一步收紧安全边界
使用 Tailscale 时，在云控制台安全组完全不要放行 `3456`。如果你希望更彻底，还可以把服务端的监听地址改为 Tailscale 网卡 IP（例如 `--host 100.88.12.34`），彻底杜绝非私网接口访问。
:::

## 方案三：自有域名 + Caddy / Nginx 反向代理 HTTPS {#https-proxy}

如果你已经有域名（例如 `code.example.com`），先把域名 A 记录解析到你的云服务器公网 IP，并在安全组仅放行 TCP `80` 和 `443` 端口。

:::warning 国内大陆机房域名备案提醒
使用腾讯云 / 阿里云**中国大陆地域**服务器对外开放 `80` / `443` 端口绑定域名，必须先完成对应云厂商的 **ICP 备案**，否则云厂商会直接拦截 HTTP / HTTPS 流量。若不想备案，请改用上面的 **Tailscale** 或 **Cloudflare Named Tunnel**，或选择中国香港 / 海外地域服务器。
:::

### 第 1 步：把 cc-haha 服务端锁死在 `127.0.0.1:3456`

反向代理跑在同一台服务器上时，让 cc-haha 只监听本机回环地址，防止有人绕过 HTTPS 直接打 `3456` 端口：

- **Docker Compose**：在 `deploy/server/.env` 中写入：
  ```env
  CC_HAHA_BIND=127.0.0.1:3456
  CC_HAHA_PUBLIC_URL=https://code.example.com
  ```
  然后重建容器：`docker compose -f deploy/server/docker-compose.yml up -d`。
- **一键安装脚本**：安装或重跑时传入 `--host 127.0.0.1 --public-url https://code.example.com`。

### 第 2 步：配置 Caddy（最推荐，自动申请和续期 HTTPS 证书）

Ubuntu / Debian 安装 Caddy：

```bash
sudo apt-get update && sudo apt-get install -y debian-keyring debian-archive-keyring apt-transport-https curl
curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/gpg.key' | sudo gpg --dearmor -o /usr/share/keyrings/caddy-stable-archive-keyring.gpg
curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/debian.deb.txt' | sudo tee /etc/apt/sources.list.d/caddy-stable.list
sudo apt-get update && sudo apt-get install -y caddy
```

编辑 `/etc/caddy/Caddyfile`（与仓库内置的 `deploy/server/Caddyfile` 一致，替换成你的域名）：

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

重载生效：

```bash
sudo systemctl reload caddy
```

Caddy 会自动向 Let's Encrypt 申请并定期续期 TLS 证书，且原生支持 `/ws/*` WebSocket 升级与流式输出（`flush_interval -1`）。

### 备选：配置 Nginx 反向代理

如果服务器已经装了 Nginx，先用 `certbot` 申请 TLS 证书，再参考仓库内置的 `deploy/server/nginx.conf` 写入站点配置（关键点：**必须放行 `/ws/` WebSocket Upgrade、调大 `client_max_body_size 32m` 避免同步大 Skill 或传图报 413、拦截内部 `/sdk/` 路径**）：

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

    # 允许桌面端远程上传图片、文档与同步较大 Skill（base64 编码后可能超过 20MB）
    client_max_body_size 32m;

    # 严禁将内部 CLI SDK 通道暴露到公网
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

检查配置并重载：

```bash
sudo nginx -t && sudo systemctl reload nginx
```

### 关于 frp 等自建内网穿透的补充

如果你已有自建 `frp` 中转服务器，同样可以使用：务必在公网入口侧（`frps` 前面的 Caddy / Nginx）终止 HTTPS 并开启 WebSocket Upgrade，不要通过 `frp` 的纯 TCP 隧道裸露明文 HTTP。

## 下一步

安全通道就绪并完成配对后，前往 [连上之后：同步配置、远程登录与远程浏览器](./remote-features.md) 让远端服务器立刻具备本机的全套能力。
