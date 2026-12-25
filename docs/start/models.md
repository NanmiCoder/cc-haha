---
title: 连接模型服务
nav_title: 连接模型
description: 官方账号、第三方 API、本地模型，三种接法任选一种，十分钟内跑起来。
order: 2
---

# 连接模型服务

cc-haha 自己不带模型，它只是那个替你干活的壳。装完之后第一件事，是给它接一个能思考的大脑。

点侧边栏最底部的「设置」，选左边第一栏「服务商」。接下来你有三条路：

- **有官方账号** — Claude、ChatGPT、Grok、DeepSeek 四张内置卡，点一下走浏览器登录，不用填 API 密钥。
- **有第三方 API 密钥** — DeepSeek、Kimi、智谱 GLM 这些都有现成预设，填个密钥就能用。
- **想完全免费** — 本机跑 LM Studio 或 Ollama，模型在你自己的显卡上，一分钱不花，断网也能用。

三条路可以同时配好，在服务商列表里随时切换。

## 官方账号登录

「设置 → 服务商」页面顶部有四张卡：

| 卡片 | 需要什么 |
|---|---|
| **Claude 官方** | 一个 Claude.ai 账号（Pro / Max 订阅，或有额度的 API 账号） |
| **ChatGPT 官方** | 一个 ChatGPT 账号，走 OpenAI OAuth |
| **Grok 官方** | 一个 xAI 账号，走 Grok 官方 OAuth |
| **DeepSeek 账号** | 一个 DeepSeek 开放平台账号，用账号余额计费，不需要 API 密钥 |

点卡片上的登录按钮（「登录 Claude 账号」/「登录 ChatGPT」/「登录 Grok」/「登录 DeepSeek」），系统浏览器会打开对应的授权页面。用同一个账号完成授权后，浏览器会自动跳回应用，卡片上显示「已登录」。

三条注意事项：

- 授权全程别关掉 cc-haha，回调要落回正在运行的应用。
- 浏览器没自动打开，就点「复制授权链接」，自己粘到浏览器里。
- 挂了代理或装了拦截类扩展时，授权页和本机回调都可能被挡住。授权失败先把它们关掉再试。

登录之后能用哪些模型，取决于你的账号权限和订阅档位——文档里出现过某个模型名，不代表你的账号一定能调。

## 第三方 API 服务商

有 API 密钥的话，这条路最省事：点「添加服务商」，在「预设」里选一个，接口地址和默认模型会自动填好，你只需要粘贴密钥。

内置预设（按弹窗里的排列）：

- **DeepSeek** · **Zhipu GLM** · **Kimi** · **MiniMax** — 国内主流模型厂商，接口地址是各家的 Anthropic 兼容端点。
- **AruHub** · **Modelflare** · **ModelGo** · **Code Duo** · **OpenCode Go** · **OpenRouter** · **MartLLM** — 聚合或中转平台：一个密钥调多家模型，部分平台按模型路由不同协议。
- **Magpie** — 本机多模型网关，见下文「Magpie」一节。
- **LM Studio** · **Ollama** — 本地模型，见下一节。
- **Custom** — 上面都没有，自己填。

如果某家服务商能用的模型取决于你买的套餐、或者目录经常更新，粘好密钥后点「拉取模型」，从实时列表里挑一个即可。

选中预设后，如果这家服务商有申请密钥的页面，密钥输入框下面会出现一颗「获取 API Key」按钮，点开就是注册/取密钥的地址。

### OpenRouter

OpenRouter 是聚合平台，一个密钥就能调 Claude、DeepSeek、GLM、Kimi 等多家厂商的模型。预设把接口地址填成 `https://openrouter.ai/api`：它在这条地址上提供 Anthropic 原生协议，应用直连、不经过本地代理，thinking、工具调用和提示词缓存都按原生语义走。和本地模型一样，这个地址后面不要再补 `/v1`。

三点需要留意：

- **模型 ID 带 `author/slug` 命名空间**，例如 `anthropic/claude-sonnet-5.5`、`deepseek/deepseek-v4-pro`。预设的四个槽位预填的都是 Claude 5.5；想换别的模型就点「拉取模型」从实时列表里挑，别照抄别处的名字——模型一多，手写很容易拼错。
- **Claude Code 只保证 Anthropic 第一方服务商的完全兼容。** 经 OpenRouter 调其他厂商的模型，工具调用、thinking 或参数形态可能对不上；报 400 时先勾「关闭实验性 Beta 头」，再考虑换模型。
- **要用 `/fast`**，模型槽位得固定写一个具体的 Opus ID（`~…-latest` 这类别名不会带上 fast 参数），并在「设置 JSON」的 `env` 里加 `CLAUDE_CODE_SKIP_FAST_MODE_ORG_CHECK=1`。

### MartLLM

MartLLM 是带 Anthropic Messages 接口的聚合平台，一个预付费密钥就能调 DeepSeek、GLM、Kimi、通义等多家模型。MartLLM 不提供 Claude 和 OpenAI 的 GPT 对话模型；只要每个模型变量都填上它能调用工具的对话模型（预设已经填好），Claude Code 就能在上面运行。预设把接口地址填成 `https://api.martllm.com`，应用直连，Claude Code 会自己补上 `/v1/messages`，地址后面不要再加 `/v1`。

- **模型 ID 是 `vendor/model` 格式**，例如 `z-ai/glm-5.3`、`deepseek/deepseek-v4.1-flash`。槽位预填 `z-ai/glm-5.3`（主模型和 Sonnet）、`moonshotai/kimi-k3`（Opus）、`deepseek/deepseek-v4.1-flash`（Haiku）；想换别的模型就点「拉取模型」从实时列表里挑。
- **和 OpenRouter 一样**，经 Messages 接口调非 Anthropic 模型时，工具调用或 thinking 可能对不上；报 400 时先勾「关闭实验性 Beta 头」，再考虑换模型。
- 各模型价格见 https://martllm.com/models?ref=agent:cc-haha；剩余额度可用同一个密钥请求 `GET https://api.martllm.com/v1/balance`。

## 本地模型

想彻底不花钱、不联网，就在本机跑一个模型服务，让应用连过去。

**LM Studio**：在 LM Studio 里加载好模型并启动本地服务器，然后在「添加服务商」里选 `LM Studio` 预设，接口地址填 `http://localhost:1234`。

**Ollama**：`ollama serve` 起来之后，选 `Ollama` 预设，接口地址填 `http://localhost:11434`。

连接时注意两点：

1. **接口地址后面不要加 `/v1`。** 这两家都提供 Anthropic 兼容协议，应用走的是那条路径，多加 `/v1` 会直接 404。
2. **按模型实际支持的大小配置上下文窗口。** 200K 不是统一的最低门槛；窗口需要容纳系统提示词、工具定义、已加载的 Skills 和当前任务。较小窗口可能容纳不下这些内容，长任务也更容易触发压缩。服务端的实际窗口在 LM Studio 或 Ollama 自己的模型配置里设置，不要声明超出实际支持范围的数值。

本地模型能否完成 Agent 工作流，取决于模型的工具调用能力、接口兼容性、配置和任务。如果出现只输出文字却不调用工具，应结合请求、响应和工具配置排查，不能仅凭模型参数量判断原因。

## Magpie

[Magpie](https://usemagpie.ai) 是一个本机网关：你在它里面配好的 API Key、订阅、本地模型和路由组，都从同一个地址转给各个 Agent。已经在用 Magpie 的话，不用再在这里重复填一遍，以下两种接法任选其一，底层共享同一条 Magpie 服务商配置：

- **在 cc-haha 内接入**：打开 Magpie，在「设置 → 服务商」的 API Key 列表最上面会出现「Magpie 正在本机运行」，点「接入」，选一个主模型后点「接入并设为默认」（不需要密钥，也不用填地址）。
- **在 Magpie 内一键接入**：Magpie 已内置 `cc-haha` Agent 支持，可直接在 Magpie 的 Agents 页一键接入、切换模型或断开，或在终端运行 `magpie cc-haha <model>` / `magpie cc-haha default`。切回正在运行的桌面端窗口、打开模型选择器或新建会话时，会自动同步最新配置。

接入后，输入框的模型选择里会列出 Magpie 的全部模型，每个对话随时换。每个模型的上下文长度和最大输出都直接用 Magpie 给的值，压缩点和上下文百分比跟着模型走；Magpie 没给出上下文长度的模型（本地模型常见）先按 200K 计算，最好在 Magpie 里给它填上。默认在上下文快用满时压缩，想省用量可以在 Magpie 配置的「编辑」里改成「到 272K 时」。

Magpie 没开时，这条配置会显示「没有运行」，发消息也会提示去打开 Magpie；它不会自动换到别的配置。本机改了端口，下次检测时自动跟上；如果是通过 `MAGPIE_ADDR` 指向自定义地址或局域网网关，也会保留原有地址和网关密钥。

## 「添加服务商」弹窗逐个字段

![添加服务商弹窗：预设、接口地址、认证变量、API 密钥、模型映射](../images/app/zh-CN/settings-provider-add.webp)

**名称**（必填）— 显示在服务商列表里的名字。选了预设会自动填，可以改成你认得出的，比如「DeepSeek-工作号」。

**备注** — 给自己看的一句话，比如"月底到期"。不影响任何请求。

**接口地址**（必填）— 服务商的 API 根地址，不是它的官网地址。预设会自动填对。自己填的时候注意别把接口路径写重复了：如果地址里已经有 `/anthropic`，后面就不要再补 `/v1/messages`。

**认证变量** — 决定密钥以什么形式发出去，五个选项：

| 选项 | 什么时候用 |
|---|---|
| API Key (`ANTHROPIC_API_KEY`) | 直连 Anthropic 官方 API，发 `x-api-key` 头 |
| Bearer Token (`ANTHROPIC_AUTH_TOKEN`) | 绝大多数第三方 Anthropic 兼容服务，发 `Authorization: Bearer` |
| Bearer + 清空 API_KEY | OpenRouter、Ollama 这类，必须避免回退到 Anthropic 密钥 |
| 两个变量写同一个 Token | Hugging Face Router 这类同时检查两个变量的服务 |
| 两个变量写 dummy | 本地 vLLM 这类只需要占位认证值的服务 |

预设会自动选对。自己填的时候拿不准就先用 Bearer Token，401 了再换 API Key。

**启用 Tool Search**（默认关闭）— 开启后，MCP 工具和一部分工具定义按需加载，能省下首轮很大一块 schema token。但它依赖模型支持 `tool_reference`。**接的是能力较弱的模型或不支持该形态的服务商时，保持关闭即可。**

**关闭实验性 Beta 头** — 给这个服务商设置 `CLAUDE_CODE_DISABLE_EXPERIMENTAL_BETAS=1`。有些第三方通道见到 beta 形态的 API 请求会直接报错，勾上它就不发这些头了。**报 400 或者"不支持的参数"时优先试这个。**

**API 密钥**（必填，本地模型除外）— 从服务商控制台复制过来的密钥。粘贴时注意别带上前后的空格。密钥存在本机，不会上传到任何地方。

**模型映射** — 四个槽位，填的是**模型 ID**，不是模型的中文名：

- **主模型**（必填）— 日常对话用的模型，必须支持工具调用。
- **Haiku 模型** — 留空则跟随主模型。这个槽位承担标题生成、文件摘要这类轻量活儿，映射到一个便宜的小模型能省不少钱。
- **Sonnet 模型 / Opus 模型** — 留空则跟随主模型。用得上分档时再填。

每个槽位下面有个 `1M` 复选框，只有当这个模型确实支持一百万 token 上下文时才勾。

**API 格式** — 除少数按模型自动路由协议的预设外，新建和编辑服务商时都会显示这一项。除 Anthropic Messages（原生直连）外，还支持 OpenAI Chat Completions、OpenAI Responses API、Google Gemini / Vertex 等代理转换格式；选非原生格式时，应用会在本机起一个回环代理完成协议转换，你不用自己部署任何东西。

填完点「添加」。

## 保存之后

回到服务商列表，对着刚加的这一条：

1. 点「测试」。Anthropic 原生格式只测一步「① 连通」；OpenAI 格式会多测一步「② 代理转换」。两步都绿了才算通。
2. 点「设为默认」，让新会话默认用它。
3. 多个服务商可以拖动排序，顺序只影响列表显示。

然后新建一条会话，**在输入框右下角的模型选择器里挑具体模型**——那里列出的才是当前服务商真正能用的模型。旁边那颗按钮是推理强度，不确定就保持默认。

模型选择器也支持纯键盘操作：在搜索框输入后按 `↓` 高亮第一条结果，用 `↑` / `↓` 切换，按 `Enter` 选中并关闭，焦点会回到对话输入框；按 `Esc` 取消并关闭。

:::tip
测试通过不等于万事大吉。它只证明接口通、认证对，不代表这个模型能撑住工具调用和长上下文。真正的验收是发一条会真的改文件的任务，看它有没有动手。
:::

连不上、401、模型列表是空的？去 [装不上 / 打不开 / 连不上](./troubleshooting.md) 的「模型连不通」一节。

模型接好了，就可以 [跑通第一条会话](./first-session.md) 了。
