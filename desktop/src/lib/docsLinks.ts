import { getDesktopHost } from '@/lib/desktopHost'

export const DOCS_ORIGIN = 'https://cchaha.ai'

export const SERVER_DOCS_PATHS = {
  overview: '/server',
  macMini: '/server/mac-mini',
  macMiniUnattended: '/server/mac-mini#unattended',
  cloudVps: '/server/cloud-vps',
  cloudVpsFirewall: '/server/cloud-vps#firewall',
  cloudVpsDocker: '/server/cloud-vps#docker',
  cloudVpsInstallScript: '/server/cloud-vps#install-script',
  networkHttps: '/server/network-https',
  networkCloudflareTunnel: '/server/network-https#cloudflare-tunnel',
  networkTailscale: '/server/network-https#tailscale',
  networkHttpsProxy: '/server/network-https#https-proxy',
  remoteFeatures: '/server/remote-features',
  remoteFeaturesSync: '/server/remote-features#sync',
  remoteFeaturesOauth: '/server/remote-features#oauth',
  remoteFeaturesBrowserUse: '/server/remote-features#browser-use',
  troubleshooting: '/server/troubleshooting',
  troubleshootingTimeout: '/server/troubleshooting#timeout',
  troubleshootingAuth: '/server/troubleshooting#auth',
  troubleshootingWebsocket: '/server/troubleshooting#websocket',
} as const

export type ServerDocsKey = keyof typeof SERVER_DOCS_PATHS

function isChineseDocsLocale(locale?: string): boolean {
  if (!locale) return true
  const normalized = locale.trim().toLowerCase()
  return normalized === 'zh' || normalized.startsWith('zh-') || normalized.startsWith('zh_')
}

/**
 * Build an absolute documentation URL for the official cchaha.ai docs site.
 * Chinese locales (`zh`, `zh-TW`, `zh-*`) use root routes; all other locales
 * route under `/en/...`.
 */
export function getDocsUrl(path: string, locale?: string): string {
  const trimmed = path.trim()
  const normalizedPath = trimmed.startsWith('/') ? trimmed : `/${trimmed}`
  if (isChineseDocsLocale(locale)) {
    return `${DOCS_ORIGIN}${normalizedPath}`
  }
  if (normalizedPath === '/en' || normalizedPath.startsWith('/en/')) {
    return `${DOCS_ORIGIN}${normalizedPath}`
  }
  return `${DOCS_ORIGIN}/en${normalizedPath}`
}

export function getServerDocsUrl(key: ServerDocsKey, locale?: string): string {
  return getDocsUrl(SERVER_DOCS_PATHS[key], locale)
}

export function sanitizeExternalHttpUrl(url: string | null | undefined): string | null {
  if (!url) return null
  const trimmed = url.trim()
  if (!trimmed) return null
  try {
    const parsed = new URL(trimmed)
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return null
    return parsed.toString()
  } catch {
    return null
  }
}

export async function openExternalHttpUrl(url: string): Promise<void> {
  const safeUrl = sanitizeExternalHttpUrl(url)
  if (!safeUrl) return
  try {
    await getDesktopHost().shell.open(safeUrl)
  } catch {
    if (typeof window !== 'undefined' && typeof window.open === 'function') {
      window.open(safeUrl, '_blank', 'noopener,noreferrer')
    }
  }
}

export async function openExternalDocsUrl(url: string): Promise<void> {
  const safeUrl = sanitizeExternalHttpUrl(url)
  if (!safeUrl) return
  try {
    await getDesktopHost().shell.open(safeUrl)
  } catch {
    if (typeof window !== 'undefined' && typeof window.open === 'function') {
      window.open(safeUrl, '_blank', 'noopener,noreferrer')
    }
  }
}

export function openServerDocs(key: ServerDocsKey, locale?: string): Promise<void> {
  return openExternalDocsUrl(getServerDocsUrl(key, locale))
}
