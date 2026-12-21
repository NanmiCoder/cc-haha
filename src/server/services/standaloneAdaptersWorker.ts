/**
 * Standalone IM adapters worker used by `claude-haha server start`.
 *
 * Mirrors the adapter credential gating in `desktop/sidecars/claude-sidecar.ts`
 * without importing from `desktop/`, so headless Linux / Docker deployments can
 * supervise configured IM bots directly from `src/`.
 */

type AdapterConfigShape = Awaited<
  ReturnType<typeof import('../../../adapters/common/config.js')['loadConfig']>
>

const ADAPTERS: ReadonlyArray<{
  flag: string
  name: string
  label: string
  missingCredentials: string
  isConfigured: (config: AdapterConfigShape) => boolean | Promise<boolean>
  start: () => Promise<unknown>
}> = [
  {
    flag: '--feishu',
    name: 'feishu',
    label: 'Feishu',
    missingCredentials: 'FEISHU_APP_ID / FEISHU_APP_SECRET missing',
    isConfigured: (config) => Boolean(config.feishu.appId && config.feishu.appSecret),
    start: () => import('../../../adapters/feishu/index.js'),
  },
  {
    flag: '--telegram',
    name: 'telegram',
    label: 'Telegram',
    missingCredentials: 'TELEGRAM_BOT_TOKEN missing',
    isConfigured: (config) => Boolean(config.telegram.botToken),
    start: () => import('../../../adapters/telegram/index.js'),
  },
  {
    flag: '--wechat',
    name: 'wechat',
    label: 'WeChat',
    missingCredentials: 'no QR-bound WeChat account found',
    isConfigured: (config) => Boolean(config.wechat.accountId && config.wechat.botToken),
    start: () => import('../../../adapters/wechat/index.js'),
  },
  {
    flag: '--dingtalk',
    name: 'dingtalk',
    label: 'DingTalk',
    missingCredentials: 'DINGTALK_CLIENT_ID / DINGTALK_CLIENT_SECRET missing',
    isConfigured: (config) => Boolean(config.dingtalk.clientId && config.dingtalk.clientSecret),
    start: () => import('../../../adapters/dingtalk/index.js'),
  },
  {
    flag: '--whatsapp',
    name: 'whatsapp',
    label: 'WhatsApp',
    missingCredentials: 'no QR-linked WhatsApp account found',
    isConfigured: async (config) => {
      const { hasWhatsAppAuth } = await import('../../../adapters/whatsapp/session.js')
      return hasWhatsAppAuth(config.whatsapp.authDir)
    },
    start: () => import('../../../adapters/whatsapp/index.js'),
  },
  {
    flag: '--wecom',
    name: 'wecom',
    label: 'WeCom',
    missingCredentials: 'WECOM_BOT_ID / WECOM_BOT_SECRET missing',
    isConfigured: (config) => Boolean(config.wecom.botId && config.wecom.secret),
    start: () => import('../../../adapters/wecom/index.js'),
  },
  {
    flag: '--qq',
    name: 'qq',
    label: 'QQ',
    missingCredentials: 'QQ_APP_ID / QQ_APP_SECRET missing',
    isConfigured: (config) => Boolean(config.qq.appId && config.qq.appSecret),
    start: () => import('../../../adapters/qq/index.js'),
  },
  {
    flag: '--slack',
    name: 'slack',
    label: 'Slack',
    missingCredentials: 'SLACK_BOT_TOKEN / SLACK_APP_TOKEN missing',
    isConfigured: (config) => Boolean(config.slack.botToken && config.slack.appToken),
    start: () => import('../../../adapters/slack/index.js'),
  },
]

export const STANDALONE_ADAPTER_NAMES = ADAPTERS.map((entry) => entry.name)

export async function runStandaloneAdaptersWorker(rawArgs: readonly string[]): Promise<void> {
  const knownFlags = new Set(ADAPTERS.map((entry) => entry.flag))
  const requested = new Set<string>()
  for (const arg of rawArgs) {
    if (knownFlags.has(arg)) requested.add(arg)
  }
  const targetAdapters = requested.size > 0
    ? ADAPTERS.filter((entry) => requested.has(entry.flag))
    : ADAPTERS

  const { loadConfig } = await import('../../../adapters/common/config.js')
  const config = loadConfig()

  let started = 0
  for (const adapter of targetAdapters) {
    if (!(await adapter.isConfigured(config))) {
      continue
    }
    console.log(`[server-adapters] starting ${adapter.label} adapter`)
    await adapter.start()
    started += 1
  }

  if (started === 0) {
    process.exit(0)
  }
}

if (import.meta.main) {
  await runStandaloneAdaptersWorker(process.argv.slice(2))
}
