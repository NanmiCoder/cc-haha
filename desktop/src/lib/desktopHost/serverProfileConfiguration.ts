import type {
  ParsedServerConnectInput,
  ServerConnectionTestInput,
  ServerPairingClaimInput,
  ServerProfileSaveInput,
  ServerSwitchOptions,
  ServerWindowLocator,
} from './types'

export const LOCAL_SERVER_PROFILE_ID = 'local'

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

const hasOnlyKeys = (value: Record<string, unknown>, allowed: readonly string[]) =>
  Object.keys(value).every((key) => allowed.includes(key))

export function normalizeServerProfileUrl(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  if (!trimmed || trimmed.length > 2_048) return null
  let parsed: URL
  try {
    parsed = new URL(trimmed)
  } catch {
    return null
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null
  if (parsed.username || parsed.password) return null
  if (parsed.search || parsed.hash) return null
  const normalizedPath = parsed.pathname.replace(/\/+$/, '')
  return `${parsed.origin}${normalizedPath === '/' ? '' : normalizedPath}`
}

function isLoopbackHost(hostname: string): boolean {
  const normalized = hostname.trim().replace(/^\[/, '').replace(/\]$/, '').toLowerCase()
  if (normalized === 'localhost' || normalized === '::1') return true
  const parts = normalized.split('.')
  if (parts.length === 4 && parts[0] === '127') {
    return parts.every((part) => /^\d+$/.test(part) && Number(part) >= 0 && Number(part) <= 255)
  }
  return false
}

function isPrivateOrTailnetHost(hostname: string): boolean {
  const normalized = hostname.trim().replace(/^\[/, '').replace(/\]$/, '').toLowerCase()
  if (isLoopbackHost(normalized)) return true
  if (normalized.endsWith('.local') || normalized.endsWith('.ts.net') || normalized.endsWith('.internal') || normalized.endsWith('.lan')) {
    return true
  }
  if (!normalized.includes('.')) {
    // Single-label LAN / MagicDNS hostnames
    return true
  }
  const parts = normalized.split('.')
  if (parts.length === 4 && parts.every((part) => /^\d+$/.test(part) && Number(part) >= 0 && Number(part) <= 255)) {
    const [a = -1, b = -1] = parts.map(Number)
    if (a === 10) return true
    if (a === 192 && b === 168) return true
    if (a === 172 && b >= 16 && b <= 31) return true
    if (a === 169 && b === 254) return true
    // Tailscale / Carrier-Grade NAT space (100.64.0.0/10)
    if (a === 100 && b >= 64 && b <= 127) return true
  }
  if (normalized.startsWith('fd') || normalized.startsWith('fc') || normalized.startsWith('fe80:')) {
    return true
  }
  return false
}

/**
 * Warn when a remote server URL transmits bearer tokens over unencrypted HTTP
 * across a non-private / public network.
 */
export function isInsecurePublicHttpServerUrl(rawUrl: string): boolean {
  const normalized = normalizeServerProfileUrl(rawUrl)
  if (!normalized) return false
  try {
    const parsed = new URL(normalized)
    if (parsed.protocol !== 'http:') return false
    return !isPrivateOrTailnetHost(parsed.hostname)
  } catch {
    return false
  }
}

export function isValidProfileId(value: unknown): value is string {
  return typeof value === 'string' &&
    value.length > 0 &&
    value.length <= 128 &&
    /^[A-Za-z0-9._:-]+$/.test(value)
}

export function isServerProfileSaveInput(value: unknown): value is ServerProfileSaveInput {
  if (!isRecord(value)) return false
  if (!hasOnlyKeys(value, ['id', 'name', 'baseUrl', 'token', 'defaultWorkDir'])) return false
  if (value.id !== undefined && (!isValidProfileId(value.id) || value.id === LOCAL_SERVER_PROFILE_ID)) {
    return false
  }
  if (typeof value.name !== 'string' || value.name.trim().length === 0 || value.name.length > 80) {
    return false
  }
  if (!normalizeServerProfileUrl(value.baseUrl)) return false
  if (value.token !== undefined && (typeof value.token !== 'string' || value.token.length > 1_024)) {
    return false
  }
  if (
    value.defaultWorkDir !== undefined &&
    value.defaultWorkDir !== null &&
    (typeof value.defaultWorkDir !== 'string' || value.defaultWorkDir.length > 4_096 || value.defaultWorkDir.includes('\0'))
  ) {
    return false
  }
  return true
}

export function isServerConnectionTestInput(value: unknown): value is ServerConnectionTestInput {
  if (!isRecord(value)) return false
  if (!hasOnlyKeys(value, ['profileId', 'baseUrl', 'token'])) return false
  if (value.profileId !== undefined && !isValidProfileId(value.profileId)) return false
  if (!normalizeServerProfileUrl(value.baseUrl)) return false
  if (value.token !== undefined && (typeof value.token !== 'string' || value.token.length > 1_024)) {
    return false
  }
  return true
}

export function isServerProfileDeleteInput(value: unknown): value is { id: string } {
  return isRecord(value) &&
    hasOnlyKeys(value, ['id']) &&
    isValidProfileId(value.id) &&
    value.id !== LOCAL_SERVER_PROFILE_ID
}

export function isServerProfileSwitchInput(value: unknown): value is ServerSwitchOptions {
  if (!isRecord(value)) return false
  if (!hasOnlyKeys(value, ['profileId', 'localSidecarPolicy'])) return false
  if (!isValidProfileId(value.profileId)) return false
  if (
    value.localSidecarPolicy !== undefined &&
    value.localSidecarPolicy !== 'auto' &&
    value.localSidecarPolicy !== 'stop' &&
    value.localSidecarPolicy !== 'keep'
  ) {
    return false
  }
  return true
}

export function isServerPairingClaimInput(value: unknown): value is ServerPairingClaimInput {
  if (!isRecord(value)) return false
  if (!hasOnlyKeys(value, ['baseUrl', 'code', 'deviceName'])) return false
  if (!normalizeServerProfileUrl(value.baseUrl)) return false
  if (typeof value.code !== 'string' || value.code.trim().length < 4 || value.code.length > 128) {
    return false
  }
  if (value.deviceName !== undefined && (typeof value.deviceName !== 'string' || value.deviceName.length > 80)) {
    return false
  }
  return true
}

/**
 * The window kind a renderer names when it asks the host to open or focus one.
 * `local` is the single local window; `remote` names one remote profile, and the
 * profile id must not be the reserved local id.
 */
export function isServerWindowLocator(value: unknown): value is ServerWindowLocator {
  if (!isRecord(value)) return false
  if (!hasOnlyKeys(value, ['mode', 'profileId'])) return false
  if (value.mode === 'local') return value.profileId === undefined
  if (value.mode !== 'remote') return false
  return isValidProfileId(value.profileId) && value.profileId !== LOCAL_SERVER_PROFILE_ID
}

const ADMIN_TOKEN_RE = /\bcch_srv_[A-Za-z0-9_-]{16,}\b/
const GROUPED_PAIR_CODE_RE = /\b[2-9A-HJ-NP-Z]{4}-[2-9A-HJ-NP-Z]{4}-[2-9A-HJ-NP-Z]{4}-[2-9A-HJ-NP-Z]{4}\b/i
const HTTP_URL_RE = /https?:\/\/[^\s"'<>]+/i
const CCHAHA_URI_RE = /cchaha:\/\/connect[^\s"'<>]*/i

/**
 * Parse a one-line connect URI (`cchaha://connect?url=...#pair=...` or `#token=...`),
 * an HTTP(S) URL with `#pair=` / `#token=` fragment, or multi-line terminal output
 * containing a server URL plus a pairing code or admin token.
 */
export function parseServerConnectInput(raw: string): ParsedServerConnectInput | null {
  const trimmed = raw.trim()
  if (!trimmed || trimmed.length > 4_096) return null

  // 1. Direct or embedded `cchaha://connect?...#pair=...` URI
  const cchahaMatch = trimmed.match(CCHAHA_URI_RE)
  if (cchahaMatch) {
    try {
      const parsed = new URL(cchahaMatch[0])
      const targetUrl = normalizeServerProfileUrl(parsed.searchParams.get('url'))
      if (!targetUrl) return null
      const hashParams = new URLSearchParams(parsed.hash.replace(/^#/, ''))
      const pairCode = hashParams.get('pair')?.trim() || parsed.searchParams.get('pair')?.trim() || undefined
      const token = hashParams.get('token')?.trim() || parsed.searchParams.get('token')?.trim() || undefined
      const name = parsed.searchParams.get('name')?.trim().slice(0, 80) || undefined
      const defaultWorkDir = parsed.searchParams.get('workdir')?.trim().slice(0, 4_096) || undefined
      return {
        baseUrl: targetUrl,
        ...(name ? { name } : {}),
        ...(defaultWorkDir ? { defaultWorkDir } : {}),
        ...(pairCode ? { pairCode } : {}),
        ...(token ? { token } : {}),
      }
    } catch {
      return null
    }
  }

  // 2. HTTP(S) URL with `#pair=` or `#token=` fragment or multi-line terminal block
  const urlMatch = trimmed.match(HTTP_URL_RE)
  if (!urlMatch) return null
  try {
    const parsed = new URL(urlMatch[0])
    const baseUrl = normalizeServerProfileUrl(`${parsed.origin}${parsed.pathname}`)
    if (!baseUrl) return null
    const hashParams = new URLSearchParams(parsed.hash.replace(/^#/, ''))
    const pairFromHash = hashParams.get('pair')?.trim()
    const tokenFromHash = hashParams.get('token')?.trim()
    const nameFromQuery = parsed.searchParams.get('name')?.trim().slice(0, 80) || undefined
    const workdirFromQuery = parsed.searchParams.get('workdir')?.trim().slice(0, 4_096) || undefined

    const tokenFromText = tokenFromHash || trimmed.match(ADMIN_TOKEN_RE)?.[0]
    const pairFromText = pairFromHash || trimmed.match(GROUPED_PAIR_CODE_RE)?.[0]?.toUpperCase()

    // Require at least a token, pair code, or explicit fragment/query metadata so
    // pasting a plain URL into the URL input doesn't spuriously trigger autofill.
    if (!tokenFromText && !pairFromText && !nameFromQuery && !workdirFromQuery) {
      return null
    }

    return {
      baseUrl,
      ...(nameFromQuery ? { name: nameFromQuery } : {}),
      ...(workdirFromQuery ? { defaultWorkDir: workdirFromQuery } : {}),
      ...(pairFromText ? { pairCode: pairFromText } : {}),
      ...(tokenFromText ? { token: tokenFromText } : {}),
    }
  } catch {
    return null
  }
}
