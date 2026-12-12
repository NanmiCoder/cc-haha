# cc-haha

<p align="center">
  <img src="docs/images/readme/cover-zh.webp" alt="cc-haha — Claude Code 桌面端 + 手机端" width="960">
</p>

<div align="center">

[![GitHub Stars](https://img.shields.io/github/stars/NanmiCoder/cc-haha?style=social)](https://github.com/NanmiCoder/cc-haha/stargazers)
[![GitHub Forks](https://img.shields.io/github/forks/NanmiCoder/cc-haha?style=social)](https://github.com/NanmiCoder/cc-haha/network/members)
[![GitHub Issues](https://img.shields.io/github/issues/NanmiCoder/cc-haha)](https://github.com/NanmiCoder/cc-haha/issues)
[![GitHub Pull Requests](https://img.shields.io/github/issues-pr/NanmiCoder/cc-haha)](https://github.com/NanmiCoder/cc-haha/pulls)
[![License](https://img.shields.io/badge/License-Community_Source-orange)](https://github.com/NanmiCoder/cc-haha/blob/main/LICENSE)
[![中文](https://img.shields.io/badge/🇨🇳_简体中文-当前-blue)](README.md)
[![English](https://img.shields.io/badge/🇺🇸_English-Available-green)](README.en.md)
[![Docs](https://img.shields.io/badge/📖_文档站点-Visit-FF7A00)](https://cchaha.ai)

**简体中文** · [English](README.en.md)

</div>

cc-haha 是一个**桌面端 Claude Code 工作台**：多会话与全局搜索、分支 / Worktree 启动、Diff 审阅、内置浏览器预览、图形化权限审批、模型自选（Claude / ChatGPT / Grok / 预设 / 本地端点）、图片生成、MCP 与 SubAgent 可视化管理、Agent Teams 协作工作台、动态 Workflow 编排、模型请求追踪、Computer Use、技能市场、多主题、桌面宠物、手机 App 与 H5 远程访问、IM 接入和定时任务，集中在一个 macOS / Windows / Linux APP 里。**Computer Use 在 macOS 上使用原有原生引擎，在 Windows / Linux 上复用 agent-desktop；支持的后台语义操作不移动真实鼠标，物理输入仍会占用前台。** 配套的 Android / iPhone App 扫码连上电脑，离开工位也能审批、派任务。

> [!TIP]
> **现已全面支持 Antigravity CLI (ACP) 集成！** 可直接在 cc-haha 桌面端、H5 与手机端接入本地 Antigravity CLI，无缝使用原生 Composer、内置 Browser Use、Native Swarm、斜杠技能与中途干预等全部工作台能力。

<p align="center"><b>白金赞助商 · Modelflare</b></p>

<p align="center">
  <a href="https://modelflare.dev/sign-up?utm_source=github&amp;utm_campaign=cchaha">
    <img src="docs/images/sponsors/modelflare-banner-zh.png" width="720" alt="Modelflare：满血稳定不掺水，低成本享受全球 SOTA 模型">
  </a>
</p>

<p><sub>感谢 <a href="https://modelflare.dev/sign-up?utm_source=github&amp;utm_campaign=cchaha">Modelflare</a> 赞助本项目！Modelflare：满血稳定不掺水，低成本享受全球 SOTA 模型。站点由美国 LLC 主体 Havenbyte LLC 运营，支持 GPT、Claude、Gemini、Grok 等主流模型和常用兼容协议，还支持 40 多种图片和视频模型，支持大陆正规商务合作。</sub></p>

<p><sub><b>缓存补偿是一大亮点：</b>部分 OpenAI 价格优先、稳定和高级分组提供每日 65%、75%、85% 的缓存命中率保障，符合条件的请求没达到目标的，平台补偿差额，结算后可在用量看板查看。</sub></p>

<p><sub><b>特惠活动：</b>单笔充值 US$20 即可解锁 0.015 倍价格倍率的 GPT 特惠分组，单笔充值 US$50 即可解锁 0.03 倍价格倍率的 Claude 特惠分组。通过 <a href="https://modelflare.dev/sign-up?utm_source=github&amp;utm_campaign=cchaha">专属链接注册</a>即可参与。</sub></p>

<p align="center">
  <a href="#功能预览">功能预览</a> · <a href="#安装">安装</a> · <a href="#桌面端亮点">桌面端亮点</a> · <a href="#更多文档">更多文档</a> · <a href="#赞助与合作">赞助与合作</a>
</p>

---

## 功能预览

<p align="center">
  <a href="https://github.com/NanmiCoder/cc-haha/releases"><img src="https://img.shields.io/badge/⬇_下载桌面端-macOS_%7C_Windows_%7C_Linux-FF7A00?style=for-the-badge" alt="下载桌面端"></a>
  <a href="https://github.com/NanmiCoder/cc-haha/releases/latest"><img src="https://img.shields.io/badge/Android-APK-3DDC84?style=for-the-badge&logo=android&logoColor=white" alt="下载 Android APK"></a>
  <a href="https://testflight.apple.com/join/Nd49JrWZ"><img src="https://img.shields.io/badge/iOS-TestFlight-1F1A17?style=for-the-badge&logo=apple&logoColor=white" alt="通过 TestFlight 安装 iOS App"></a>
</p>

<table>
  <tr>
    <td width="33%" align="center" valign="top">
      <img src="docs/images/readme/mobile-zh.webp" width="100%" alt="手机 App：离开电脑，也能审批、回答提问和派新任务">
      <br><sub><a href="docs/desktop/remote.md">手机 App</a></sub>
    </td>
    <td width="33%" align="center" valign="top">
      <img src="docs/images/readme/agent-teams-zh.webp" width="100%" alt="Agent Teams：队长拆分任务、指派成员，成员并行推进">
      <br><sub><a href="docs/internals/agent.md">Agent Teams</a></sub>
    </td>
    <td width="33%" align="center" valign="top">
      <img src="docs/images/readme/computer-use-zh.webp" width="100%" alt="Computer Use macOS 示例：Agent 用虚拟光标操作其他应用，真实鼠标仍可使用">
      <br><sub><a href="docs/desktop/computer-use.md">Computer Use（macOS 示例）</a></sub>
    </td>
  </tr>
  <tr>
    <td width="33%" align="center" valign="top">
      <img src="docs/images/readme/models-zh.webp" width="100%" alt="多模型：输入框里的模型菜单，DeepSeek、Kimi、智谱 GLM 等按服务商分组；也支持 Claude、ChatGPT、Grok 账号登录和本地模型">
      <br><sub><a href="docs/start/models.md">多模型</a></sub>
    </td>
    <td width="33%" align="center" valign="top">
      <img src="docs/images/readme/workbench-zh.webp" width="100%" alt="桌面工作台：多会话并行、内置浏览器预览、逐文件审阅改动">
      <br><sub><a href="docs/desktop/workspace.md">桌面工作台</a></sub>
    </td>
    <td width="33%" align="center" valign="top">
      <img src="docs/images/readme/skills-zh.webp" width="100%" alt="技能市场：浏览 ClawHub 与 SkillHub 的精选技能，来源和安全扫描状态摆在明处">
      <br><sub><a href="docs/desktop/skills.md">技能市场</a></sub>
    </td>
  </tr>
</table>

---

## 赞助与合作

本项目由个人利用业余时间维护，欢迎企业或个人赞助支持持续开发，也可洽谈定制、集成或商务合作。

<table>
  <thead>
    <tr>
      <th width="220">赞助商</th>
      <th align="left">介绍</th>
    </tr>
  </thead>
  <tbody>
    <tr>
      <td align="center" valign="middle">
        <a href="https://aruhub.com/sign-up?aff=Z54g">
          <img src="docs/images/sponsors/aruhub-logo.png" width="180" alt="AruHub">
        </a>
      </td>
      <td valign="middle">
        感谢 <a href="https://aruhub.com/sign-up?aff=Z54g">AruHub</a> 对本项目的赞助！AruHub 专注为开发者提供长期稳定的主力 API 上游服务。面向 Codex / Claude Code 等高频 AI Coding 场景，提供 GPT 企业分组官方接口、Claude 稳定企业分组，适合长时间持续调用；同时覆盖 GPT、Claude 等主流模型。Image 2 / 2.5 全天稳定供应，低至 0.04 元/张。按量付费，支持企业大用量、开发票及退款。通过 <a href="https://aruhub.com/sign-up?aff=Z54g">专属链接</a>注册即送 1 美元全模型通用额度，不限制模型使用。
      </td>
    </tr>
    <tr>
      <td align="center" valign="middle">
        <a href="https://modelgo.ai/?utm_source=cc-haha&amp;utm_medium=sponsorship&amp;utm_content=readme&amp;campaign_id=cc-haha&amp;ad_group_id=readme">
          <picture>
            <source media="(prefers-color-scheme: dark)" srcset="docs/images/sponsors/modelgo-logo-white.svg">
            <source media="(prefers-color-scheme: light)" srcset="docs/images/sponsors/modelgo-logo-black.svg">
            <img src="docs/images/sponsors/modelgo-logo-black.svg" width="180" alt="ModelGo">
          </picture>
        </a>
      </td>
      <td valign="middle">
        感谢 <a href="https://modelgo.ai/?utm_source=cc-haha&amp;utm_medium=sponsorship&amp;utm_content=readme&amp;campaign_id=cc-haha&amp;ad_group_id=readme">ModelGo</a> 对本项目的赞助！ModelGo 是面向开发者、团队和企业的一站式 AI 模型聚合平台，提供 Claude、GPT、Gemini、DeepSeek 等热门模型和图片、语音、视频最新多模态模型。兼容 OpenAI 和 Anthropic 协议，服务可用性 99.99%，并提供 7×24 小时技术支持。调用费用逐笔可查，提供可视化看板，支持预算与消费上限管理。<a href="https://modelgo.ai/?utm_source=cc-haha&amp;utm_medium=sponsorship&amp;utm_content=readme&amp;campaign_id=cc-haha&amp;ad_group_id=readme">注册</a>即享 6 折 DeepSeek V4.1 Flash，首次充值最高可享 25 美元奖励。
      </td>
    </tr>
    <tr>
      <td align="center" valign="middle">
        <a href="https://www.dynadot.com/zh/market?utm_source=github&amp;utm_medium=display&amp;utm_campaign=dm&amp;drefid=5638">
          <img src="docs/images/sponsors/dynadot-logo.png" width="180" alt="Dynadot">
        </a>
      </td>
      <td valign="middle">
        Dynadot 是 ICANN 认证域名注册商，域名保有量全球前五，首屈一指的国际域名交易平台，提供优质的以域名为中心的域名注册，域名交易，域名管理，以及企业邮箱及建站服务。为所有用户提供多种域名优惠，并支持免费提交域名抢注需求。访问集合多种类，低佣金，可分期且无保留价格的 <a href="https://www.dynadot.com/zh/market?utm_source=github&amp;utm_medium=display&amp;utm_campaign=dm&amp;drefid=5638">Dynadot 域名市场</a>，找到与您最匹配的心仪域名。
      </td>
    </tr>
    <tr>
      <td align="center" valign="middle">
        <a href="https://codeduo.ai/?utm_source=github&amp;utm_medium=sponsor&amp;utm_campaign=cc_haha_202612&amp;utm_content=readme">
          <picture>
            <source media="(prefers-color-scheme: dark)" srcset="docs/images/sponsors/codeduo-logo-white.png">
            <source media="(prefers-color-scheme: light)" srcset="docs/images/sponsors/codeduo-logo-black.png">
            <img src="docs/images/sponsors/codeduo-logo-black.png" width="180" alt="Code Duo">
          </picture>
        </a>
      </td>
      <td valign="middle">
        感谢 <a href="https://codeduo.ai/?utm_source=github&amp;utm_medium=sponsor&amp;utm_campaign=cc_haha_202612&amp;utm_content=readme">Code Duo</a> 对本项目的赞助！Code Duo 是面向开发者和团队的 AI 模型接入平台，一个账户即可调用 Claude、GPT、Gemini、Grok、DeepSeek、Kimi 等主流模型，支持 CC Switch 一键导入。价格低至官方 1.2 折，按项目建密钥、设额度，每次调用的用量和费用逐条可查。添加客服即可领取 5 额度体验金，随意测试模型真实度。支持对公开票，欢迎企业合作。
      </td>
    </tr>
    <tr>
      <td align="center" valign="middle">
        <a href="https://www.zuiquanapi.com/"><b>最全 API<br>中转站导航</b></a>
      </td>
      <td valign="middle">
        朋友做的一个 AI API 中转站导航——<a href="https://www.zuiquanapi.com/">最全 API 中转站导航</a>，汇总各家站点，方便按模型和价格查找、对比。如果你还不知道怎么选中转站，可以先来这里看看。
      </td>
    </tr>
  </tbody>
</table>

📧 **联系邮箱**：relakkes@gmail.com

---

## 安装

1. 前往 [Releases](https://github.com/NanmiCoder/cc-haha/releases) 下载 macOS / Windows / Linux 桌面端安装包。
2. 首次启动后，在桌面端设置里配置模型提供商、API Key 和默认模型。
3. 正式 macOS Release 需要经过签名和公证；如果安装的是 draft/unsigned 临时包，首次打开可能仍需手动放行。Windows 未签名安装包可能出现 SmartScreen 提示，点「更多信息」→「仍要运行」即可。详见 [桌面端安装指南](docs/start/install.md)。
4. 手机端（可选）：Android 在 Releases 下载 `cc-haha-mobile-*.apk` 安装；iPhone 先装 TestFlight，再打开[公开链接](https://testflight.apple.com/join/Nd49JrWZ)加入测试。手机 App 需要桌面端 v0.7.6 或更新版本。在桌面端「手机连接」里扫码配对，同一 Wi-Fi 直连，外出用 Cloudflare 连接，详见 [手机 App 与远程连接](docs/desktop/remote.md)。

发布可信度与隐私：[Code signing policy](docs/start/code-signing.md) · [隐私与联网说明](docs/start/privacy.md)

---

## ☕ 请作者喝杯咖啡

如果这个项目对您有帮助，欢迎打赏支持，您的每一份支持都是我持续更新的动力 ❤️

<table>
<tr>
<td align="center" width="33%">
<img src="docs/images/donate/wechat_pay.jpeg" width="250" alt="微信赞赏"><br>
<b>微信赞赏</b>
</td>
<td align="center" width="33%">
<img src="docs/images/donate/zfb_pay.png" width="250" alt="支付宝"><br>
<b>支付宝</b>
</td>
<td align="center" width="33%">
<a href="https://buymeacoffee.com/relakkes" target="_blank">
<img src="docs/images/donate/bmc_button.png" width="250" alt="Buy Me a Coffee">
</a><br>
<b>Buy Me a Coffee</b>
</td>
</tr>
</table>

---

## 桌面端亮点

- **多会话工作台**：标签页、项目切换、终端入口和会话历史集中管理，侧边栏宽度可拖拽。
- **全局搜索**：按 Cmd+K 跨所有会话全文搜索，一键跳到命中位置。
- **分支 / Worktree 启动**：新会话可以选择仓库分支，并决定用当前工作树还是隔离 Worktree。
- **改动逐个文件审阅**：右侧工作区列出本轮改动，点开就是带语法高亮的 Diff，整轮可撤销。
- **内置浏览器预览**：Agent 刚改完的页面直接在应用内渲染，登录态和 Cookie 真实可用。
- **五档权限模式**：从「询问权限」到「跳过权限」，危险命令、工具调用和 AI 反问都在桌面端审批。
- **模型自选**：Claude / ChatGPT / Grok 官方账号可直接登录；DeepSeek、Kimi、智谱 GLM 等第三方 API 有现成预设；LM Studio、Ollama 的本地模型也接得上。
- **图片生成**：聊天中直接生成和编辑图片——ChatGPT / Grok 授权登录即可使用，也支持接入任意 OpenAI 兼容的 Images API。
- **MCP 图形化管理**：界面化增删改 MCP Server，支持 STDIO / Streamable HTTP / SSE 三种传输方式与项目私有、共享、全局三种作用域。
- **七套配色主题**：纯白、纸墨、经典暖色、青瓷、墨夜、墨夜蓝、深灰，可跟随系统深浅色自动切换。
- **技能市场**：发现、预览、安装 ClawHub / SkillHub 的第三方技能，来源和安全状态摆在明处。
- **会话活动面板**：集中查看任务进度、后台任务、SubAgent 与来源。
- **可视化 SubAgent 管理**：图形界面创建和调校子代理，选择模型、工具与权限模式。
- **Agent Teams 协作工作台**：桌面端可视化多 Agent 协作团队——成员、任务、通信流和依赖泳道一目了然。
- **动态 Workflow 编排**：模型当场编写并运行编排脚本，并发或流水线调度多个子代理，支持阶段视图、中断与断点续跑。
- **模型请求追踪**：本地记录每轮模型请求的状态与耗时，可搜索筛选，快速定位卡死或失败调用。
- **Computer Use**：macOS / Windows / Linux 原生桌面控制，无需 Python；一次确认授权所有受支持应用。Windows / Linux 复用 agent-desktop，优先后台语义操作；需要物理输入时仍受系统与前台限制。
- **桌面宠物**：搭搭、弧弧、补补、回回随任务状态换动作，也能自己做一只（默认关闭）。
- **手机 App 与 H5**：Android / iPhone App 扫码连上电脑，在手机上审批工具调用、回答提问、派新任务、查看改动、随时停止；也可以直接用手机浏览器接入。任务始终在电脑上跑，手机锁屏切后台都不打断。
- **IM 接入**：通过 Telegram / 飞书 / 微信 / 钉钉 / WhatsApp / 企业微信 / QQ / Slack 远程对话、切换项目和审批权限。
- **定时任务与用量统计**：创建计划任务在独立会话执行，并查看本机 Token 使用趋势。

---

## 更多文档

完整文档站：<https://cchaha.ai>

| 分区 | 文档 |
|------|------|
| **开始使用** | [这是什么](docs/start/index.md) · [下载与安装](docs/start/install.md) · [连接模型服务](docs/start/models.md) · [跑通第一条会话](docs/start/first-session.md) · [故障排查](docs/start/troubleshooting.md) |
| **桌面端功能** | [功能总览](docs/desktop/index.md) · [Computer Use](docs/desktop/computer-use.md) · [桌面宠物](docs/desktop/pets.md) · [手机 App、H5 与 IM 接力](docs/desktop/remote.md) |
| **IM 接入** | [总览与配对流程](docs/im/index.md) · [飞书](docs/im/feishu.md) · [Telegram](docs/im/telegram.md) · [微信](docs/im/wechat.md) · [钉钉](docs/im/dingtalk.md) · [WhatsApp](docs/im/whatsapp.md) · [企业微信](docs/im/wecom.md) · [QQ](docs/im/qq.md) · [Slack](docs/im/slack.md) |
| **命令行** | [安装与启动](docs/cli/index.md) · [命令参考](docs/cli/reference.md) · [环境变量](docs/cli/env.md) |
| **深入原理** | [桌面端架构](docs/internals/desktop.md) · [多 Agent 系统](docs/internals/agent.md) · [Skills 系统](docs/internals/skills.md) · [记忆系统](docs/internals/memory.md) · [Computer Use 架构](docs/internals/computer-use.md) · [本地 Server 与 API](docs/internals/server.md) · [Channel 系统](docs/internals/channel.md) · [项目结构](docs/internals/structure.md) · [参与贡献与质量门禁](docs/internals/contributing.md) |

---

## 技术栈

| 类别 | 技术 |
|------|------|
| 语言 | TypeScript |
| 桌面 APP | Electron |
| 桌面 UI | React + Vite |
| 本地运行时 | [Bun](https://bun.sh) |
| 终端 UI | React + [Ink](https://github.com/vadimdemedes/ink) |
| CLI 解析 | Commander.js |
| API | Anthropic SDK |
| 协议 | MCP, LSP |

## 致谢

感谢以下开源项目和社区实践为本项目提供参考与启发：

- [React](https://github.com/facebook/react)：前端工程与组件化 UI 生态。
- [Electron](https://github.com/electron/electron)：跨端桌面应用能力与工程实践。
- [agent-desktop](https://github.com/vercel-labs/agent-desktop)（Vercel Labs）：Windows / Linux Computer Use 参考并直接复用其原生实现。固定版本 **1.0.2**，commit [`9eb9b296192fcb70bda25e918cd6dd66abfa3d0d`](https://github.com/vercel-labs/agent-desktop/tree/9eb9b296192fcb70bda25e918cd6dd66abfa3d0d)；保留 [Apache-2.0 许可](native/agent-desktop/LICENSE)、[来源与文件摘要](native/agent-desktop/UPSTREAM.json)及[本地改动说明](native/agent-desktop/PATCHES.md)。
- [cc-switch](https://github.com/farion1231/cc-switch)：模型供应商配置能力参考。
- [LINUX DO](https://linux.do/)：新的理想型开发者社区。
- [AtomGit](https://atomgit.com/NanmiCoder/cc-haha)：为本项目提供国内代码托管。

---

## ⭐ Star History

如果这个项目对你有帮助，欢迎点一个 ⭐ Star，让更多人发现 cc-haha。

<a href="https://www.repostars.dev/?repos=NanmiCoder%2Fcc-haha&theme=ocean">
  <img alt="Star History Chart" src="https://www.repostars.dev/api/embed?repo=NanmiCoder%2Fcc-haha&theme=ocean" />
</a>

---

## 许可说明

当前采用 [cc-haha Community Source License 1.0](LICENSE)。允许个人非商业使用及企业内部自用；接单、对外商业盈利、收费修改或二次开发、商业分发及付费服务须事先取得书面商业授权；二次分发须显著保留来源署名。历史 MIT 授权与第三方许可继续有效。详见[许可说明](LICENSING.md)。当前许可属于源码可用许可，不是 OSI 认可的开源许可证。

复用的 agent-desktop 原有代码继续适用 Apache-2.0，其原授权不受本项目 Community Source License 的额外限制；第三方依赖保留各自许可，见[第三方许可](THIRD_PARTY_LICENSES.md)。
