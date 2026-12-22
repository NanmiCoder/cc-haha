---
title: 本地 Server 与 API
nav_title: 本地 Server
description: 本地 Server 的启动参数、访问控制、REST 与 WebSocket 接口范围。
order: 2
---

# 本地 Server 与 API

本地 Server 是桌面端、H5 页面和 Claude CLI 之间的运行时边界。它提供 REST API、聊天 WebSocket、Provider 协议代理和桌面 Web 静态资源。打包后的桌面应用会自动管理它；只有源码开发、无界面部署或自定义客户端才需要手工启动。

## 启动

在仓库根目录运行：

```bash
bun run src/server/index.ts
```

默认监听 `127.0.0.1:3456`。确认服务就绪：

```bash
curl http://127.0.0.1:3456/health
```

返回格式：

```json
{
  "status": "ok",
  "timestamp": "2026-01-01T00:00:00.000Z"
}
```

`/health` 是启动探针，始终公开，不代表其他接口已通过认证。

## 启动顺序

`Bun.serve` 先完成端口监听，之后才开始本地索引初始化：

1. 端口绑定，从这里开始操作系统就会接受 TCP 连接。
2. 在同一次同步调用里启动后台索引。会话投影在第一个 `await` 之前打开 SQLite、读取 `source_files`，全文检索回填随后才开始。
3. 这段同步工作交还事件循环后，`/health` 就能应答，不等待发现、投影或回填；随后建立文件监听时每处理 25 个项目目录就让出一次事件循环。需要索引的 REST 请求在 `fetch` 内等待 `localIndexCoordinator.start()`。

在这一切之前，`startServer` 会先打印 `[Server] modules loaded <ms> ms after process start; binding <host>:<port>`。在桌面 sidecar 里，`[claude-sidecar] starting server mode` 到这一行之间是模块加载耗时；之后到 `[Server] Claude Code API server running` 是启动工作。

先监听并不会让 `/health` 更早应答，HTTP 仍要等这段同步工作结束。它改变的是宿主能看到的状态：旧顺序下整个同步初始化期间端口都不监听，看起来像进程已死；现在端口已打开而 `/health` 没有应答，就能判断为「进程活着但很忙」，桌面端的超时文案也据此区分。

索引重建是可续跑的：每份 transcript 单独提交事务，进程重启后已提交的部分不会重做。首次启动遇到 parser 版本升级（例如 v12 → v13）会全量重投影，耗时随数据量线性增长。启动后的第一轮全量扫描会打印 `[local-index]` 前缀的分阶段日志：`opening`、`opened`、`ready to reconcile`、`rebuilding <n> sources`、`discovery start`、最多每 5 秒一行的 `reprojected <n> sources (<checked>/<known> checked)`、`discovery complete`、`activity backfill start/complete`。进度只统计真正重新读取的文件。之后定期的兜底扫描保持安静，只有确实重新读取了文件时才打印一行 `discovery complete`。日志写 stdout，桌面端会把它记进诊断日志，也会放进启动失败弹窗的 `Recent server logs`。

索引也是 Server 之外写者的读模型：同一台机器上的终端 `claude` 只往 JSONL 追加，不经过这个 Server。监听器把这类变更定向重投影后，`localIndexCoordinator` 会在这一批提交结束后回调一次 `setSourceChangeListener`，由 `src/server/services/transcriptChangeNotifier.ts` 按会话合并成 `session_transcript_changed` 提示帧，只发给订阅该会话的 WebSocket。提示不含消息体，渲染仍以 REST 历史为准；该会话正在由本 Server 出回合时（`hasLiveUserTurnForClient`）不推送，避免客户端重读自己正在流的回合。

## 启动参数

| 参数 | 环境变量 | 默认值 | 说明 |
|------|----------|--------|------|
| `--host <host>` | `SERVER_HOST` | `127.0.0.1` | 监听地址 |
| `--port <port>` | `SERVER_PORT` | `3456` | HTTP 和 WebSocket 端口 |
| `--mode <local\|remote>` | `CC_HAHA_SERVER_MODE` | `local` | 运行模式；`remote` 默认启用强制鉴权并允许远程桌面管理 |
| `--workspace-root <dir>` | `CC_HAHA_WORKSPACE_ROOTS` | 空 | 允许通过文件系统接口浏览的额外工作区根目录（可重复传入） |
| `--cli-path <path>` | `CLAUDE_CLI_PATH` | 自动解析 | 指定 Server 拉起的 CLI |
| `--auth-required` | `SERVER_AUTH_REQUIRED=1` | 关闭 | 对能力接口强制显式鉴权 |

命令行的 host 和 port 优先于环境变量。开发时建议保留回环地址；`0.0.0.0` 只表示接受外部连接，并不会自动完成 H5 授权、TLS 或反向代理配置。

### 独立服务端 CLI 与管理员令牌

在 Ubuntu、Docker 或无界面服务器上独立部署时，推荐使用 `claude-haha server` 子命令管理服务端与远程桌面管理员令牌：

```bash
# 生成命名管理员令牌（仅在创建时输出一次明文，磁盘保存 SHA-256 哈希）
claude-haha server token create --name "macbook-pro"
claude-haha server token list
claude-haha server token revoke <token-id>

# 生成 5 分钟有效的一次性配对码、cchaha://connect 连接串与终端二维码
claude-haha server pair

# 启动独立远程服务端（默认同时拉起已配置的 IM 适配器；传入 --no-adapters 可禁用）
claude-haha server start --host 127.0.0.1 --port 3456 --workspace-root /workspace

# 探测运行中的服务端健康状态、协议版本与主机信息
claude-haha server status --url http://127.0.0.1:3456 --token <admin-token>
```

也可通过环境变量 `CC_HAHA_SERVER_ADMIN_TOKEN` 注入固定管理员令牌；若需要对接外部或 Docker Sidecar Chromium 容器，可设置 `CC_HAHA_CHROME_CDP_URL`（如 `http://cc-haha-browser:9222`）和 `CC_HAHA_CHROME_NO_SANDBOX=1`。若在 `remote` 模式或非回环地址启动且尚无任何管理员令牌，Server 会自动生成一枚初始 `bootstrap` 令牌并在终端打印一次。完整的 Docker、一键脚本、Mac mini 共享模式与公网安全接入步骤见 [云端部署与远程连接](../server/index.md)。

### 远程模式通信与分层架构

远程桌面端连接远端 `Bun.serve`（Mac 桌面共享 Sidecar 或 Linux 独立服务端）时的 4 层模块边界与安全隔离如下：

![CC-Haha 服务器模式技术分层架构图：笔记本 Electron 客户端、加密传输与安全边界、远端服务端核心与远端执行运行时](../images/server/03-server-mode-architecture.png)

从首次配对、30 秒短效 `ws-ticket` 换票建连到无头 OAuth 本机回环中继的完整时序见下图：

![CC-Haha 服务器模式具体通信时序图：首次 10 秒配对、REST 与 30 秒 ws-ticket WebSocket 长连接、远程浏览器实时视图与无头 OAuth 回环中继](../images/server/02-server-mode-sequence.png)

## 提供 H5 页面

源码运行时先构建桌面 Web 资源：

```bash
cd desktop
bun run build
cd ..
bun run src/server/index.ts
```

`bun run build` 最后会把手机 App（`mobile/`）导出成网页放进 `desktop/dist/m`，所以构建前要先在 `mobile/` 里 `bun install`。手机和平板浏览器在桌面 H5 入口完成令牌验证或远程配对后，会跳到 `/m/` 使用这套界面；`/m/*` 的刷新由 Server 回落到 `dist/m/index.html`。没有构建 `dist/m` 时，`/m/*` 的页面请求重定向回 `/`，入口保留桌面版自带的手机布局。

Server 会自动查找仓库的 `desktop/dist`。从其他目录启动时，用绝对路径指定构建产物：

```bash
CLAUDE_H5_DIST_DIR=/absolute/path/to/desktop/dist \
  bun run /absolute/path/to/src/server/index.ts
```

| 变量 | 说明 |
|------|------|
| `CLAUDE_H5_DIST_DIR` | H5 构建产物目录，目录内必须有 `index.html` |
| `CLAUDE_H5_PUBLIC_BASE_URL` | 固定的公开服务地址 |
| `CLAUDE_H5_AUTO_PUBLIC_URL=1` | 在启用 H5 时尝试生成局域网公开地址 |

完整的 Token、允许来源、手机访问和 Nginx 配置见 [H5 访问](../desktop/remote.md)。

## 访问控制

Server 根据请求来源和能力路径决定是否允许访问：

| 请求 | 默认行为 |
|------|----------|
| `GET /health` | 公开，用于启动探针 |
| H5 静态页面和 assets | 公开的启动外壳；页面本身不包含会话数据 |
| 直接回环请求 | 仅当客户端地址、Host 和 Origin 都是本机，且没有反向代理跟踪头时视为本机可信 |
| H5 关闭时的远程能力请求 | 拒绝 `/api`、`/proxy`、`/ws` 和文件能力 |
| H5 开启时的远程能力请求 | 要求有效 H5 Token，并校验浏览器 Origin（受限浏览器权限边界） |
| 携带管理员令牌的远程桌面请求 | 验证 `server-auth.json` 或 `CC_HAHA_SERVER_ADMIN_TOKEN` 后授予 `remote-desktop` 管理权限，不受 H5 浏览器开关或 Origin 列表限制 |
| `--auth-required` / `SERVER_AUTH_REQUIRED=1` | 即使 H5 未开启，也对能力接口要求显式认证 |

“连接来自 `127.0.0.1`”本身不足以证明是本机用户。反向代理必须保留公开 `Host`，或传递 `Forwarded`、`X-Forwarded-*`、`X-Real-IP`、`Via` 中至少一种，让 Server 能区分反代流量和直接回环流量。

### Token 传递

- REST、协议代理和文件接口：`Authorization: Bearer <token>`
- 浏览器 WebSocket：`/ws/<session-id>?token=<token>`

H5 模式使用设置页生成的 H5 Token。显式 `--auth-required` 模式也能接受与服务端 `ANTHROPIC_API_KEY` 相同的 Bearer Token，但不建议为了远程访问暴露模型密钥；优先启用 H5 并使用独立 Token。

CORS 只限制浏览器读取响应，不是身份认证。非浏览器客户端不会因为 CORS 而安全。

## HTTP 接口范围

业务 REST API 位于 `/api/*`，主要覆盖：

- 会话、对话、搜索和文件系统；
- 设置、权限、模型、effort 和 Providers（含批量导入 `POST /api/providers/import` 与无头 OAuth 完成接口）；
- Agents、任务、团队和计划任务；
- Skills（含上传 `POST /api/skills/upload` 与删除）、插件、市场和 MCP（含远端预检 `POST /api/mcp/preflight`）；
- IM 适配器、Browser Use（含外部 CDP 连接 `POST /api/browser-use/chrome/connect-cdp`、人工接管请求 `POST /api/browser-use/takeover/request` 与实时画面流 `/ws/browser-use-live/:tabId`）和 Computer Use；
- 服务端一次性配对与管理员令牌管理（`/api/server-pair/*`、`/api/server-auth/tokens*`）；
- 诊断、Doctor、活动统计、记忆和 traces；
- H5 访问控制。

具体请求与响应以 `src/server/api/` 的当前处理器为准。内部 `/sdk/<session-id>` WebSocket 是 Server 为自己拉起的 Claude CLI 使用的通道，不是第三方客户端 API。

`/proxy/*` 是 Provider 的协议转换入口，包含运行时认证和模型路由状态。不要把它当成通用的、无状态 OpenAI 代理公开出去。

## 聊天 WebSocket

客户端连接：

```text
ws://127.0.0.1:3456/ws/<session-id>
```

常用客户端消息包括：

- `user_message`、`stop_generation`
- `permission_response`、`computer_use_permission_response`
- `set_permission_mode`、`set_runtime_config`
- `sync_state`、`prewarm_session`
- `ping`

服务端会发送连接与会话状态、文本增量、思考、工具调用与结果、权限请求、重试/降级状态、错误、任务/团队更新和 `pong`。完整字段以 `src/server/ws/events.ts` 为准。

桌面客户端每 30 秒发送一次 ping；等待 pong 10 秒后会主动重连。重连退避上限为 30 秒，并不会在固定次数后永久停止。自定义客户端应能重复连接、重新同步状态，并忽略未知的新增消息字段。

## 反向代理清单

远程使用时至少完成：

1. 在 Server 端启用 H5，生成独立 Token，并配置精确的允许来源。
2. 使用 HTTPS，不在公开网络传输明文 Token。
3. 转发静态页面、`/api/*`、`/proxy/*` 和 `/ws/*`。
4. 为 `/ws/*` 开启 WebSocket upgrade。
5. 保留公开 Host 和标准代理头。
6. 不向公网转发内部 `/sdk/*`。

## 排查

| 现象 | 检查 |
|------|------|
| 端口无法监听 | `SERVER_PORT` 是否被占用；是否传入了有效数字 |
| `/health` 正常但 API 为 `403` | 请求被判定为远程，而 H5 尚未启用 |
| API 或 WebSocket 为 `401` | H5 Token 过期、缺失，或 WebSocket 没有 query token |
| 浏览器提示 CORS | 当前页面的精确 Origin 是否在 H5 允许列表 |
| WebSocket 反复重连 | 代理是否支持 upgrade、Token 是否传入、空闲连接是否被代理关闭 |
| 页面 `404` | 尚未构建 `desktop/dist`，或 `CLAUDE_H5_DIST_DIR` 指向错误 |
| 远程请求被当成本机 | 反向代理是否删除了公开 Host 和全部代理跟踪头 |
