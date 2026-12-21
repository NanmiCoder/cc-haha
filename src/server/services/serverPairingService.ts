import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'
import * as os from 'node:os'
import { collectLocalIPv4Hosts, findPrivateLanAddress } from './h5AccessService.js'
import {
  ServerAdminAuthService,
  type CreateServerAdminTokenResult,
} from './serverAdminAuthService.js'

export const SERVER_PUBLIC_URL_ENV = 'CC_HAHA_PUBLIC_URL'

const CODE_ALPHABET = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ'
const CODE_GROUPS = 4
const GROUP_LENGTH = 4
const DEFAULT_PAIRING_TTL_MS = 5 * 60_000
const MIN_PAIRING_TTL_MS = 30_000
const MAX_PAIRING_TTL_MS = 15 * 60_000
const MAX_FAILED_ATTEMPTS = 5
const DEFAULT_WS_TICKET_TTL_MS = 30_000
const MIN_WS_TICKET_TTL_MS = 5_000
const MAX_WS_TICKET_TTL_MS = 60_000
const MAX_ACTIVE_WS_TICKETS = 512

export type CreatedPairingCode = {
  code: string
  expiresAt: string
  ttlSeconds: number
}

export type ClaimPairingResult =
  | ({ ok: true } & CreateServerAdminTokenResult)
  | {
    ok: false
    status: number
    code: 'PAIRING_NOT_ACTIVE' | 'PAIRING_EXPIRED' | 'PAIRING_LOCKED' | 'PAIRING_INVALID'
    error: string
  }

export type ReachableServerAddress = {
  address: string
  kind: 'public' | 'lan' | 'tailscale' | 'other'
  url: string
}

export type IssuedWsTicket = {
  ticket: string
  expiresAt: string
  ttlSeconds: number
}

export type ConsumedWsTicketResult =
  | { valid: true; tokenId: string | null }
  | { valid: false }

type StoredPairingSession = {
  codeHash: string
  createdAt: number
  expiresAt: number
  failedAttempts: number
}

function hashPairingCode(normalized: string): string {
  return createHash('sha256').update(normalized).digest('hex')
}

function hashesEqual(leftHex: string, rightHex: string): boolean {
  const left = Buffer.from(leftHex, 'utf8')
  const right = Buffer.from(rightHex, 'utf8')
  return left.length === right.length && timingSafeEqual(left, right)
}

export function normalizePairingCode(raw: string | null | undefined): string {
  if (!raw || typeof raw !== 'string') return ''
  return raw.toUpperCase().replace(/[^0-9A-Z]/g, '')
}

function generateGroupedCode(): string {
  const totalChars = CODE_GROUPS * GROUP_LENGTH
  const bytes = randomBytes(totalChars)
  let chars = ''
  for (let i = 0; i < totalChars; i += 1) {
    chars += CODE_ALPHABET[bytes[i]! % CODE_ALPHABET.length]
  }
  const groups: string[] = []
  for (let i = 0; i < CODE_GROUPS; i += 1) {
    groups.push(chars.slice(i * GROUP_LENGTH, (i + 1) * GROUP_LENGTH))
  }
  return groups.join('-')
}

function isTailscaleCgnatIPv4(address: string): boolean {
  const parts = address.split('.')
  if (parts.length !== 4) return false
  const first = Number(parts[0])
  const second = Number(parts[1])
  return first === 100 && second >= 64 && second <= 127
}

function isPrivateLanIPv4(address: string): boolean {
  if (address.startsWith('192.168.') || address.startsWith('10.')) return true
  const parts = address.split('.')
  if (parts.length !== 4) return false
  const first = Number(parts[0])
  const second = Number(parts[1])
  return first === 172 && second >= 16 && second <= 31
}

export function normalizePublicServerUrl(raw: string | null | undefined): string | null {
  if (!raw || typeof raw !== 'string') return null
  const trimmed = raw.trim()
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

export function resolveConfiguredPublicServerUrl(
  env: NodeJS.ProcessEnv = process.env,
): string | null {
  return normalizePublicServerUrl(env[SERVER_PUBLIC_URL_ENV])
}

export function hasOnlyPrivateOrContainerAddresses(
  addresses: ReadonlyArray<ReachableServerAddress>,
): boolean {
  if (addresses.length === 0) return true
  return addresses.every((entry) => entry.kind === 'lan')
}

export function collectReachableServerAddresses(
  port: number,
  options: {
    protocol?: 'http' | 'https'
    publicUrl?: string | null
    networkInterfaces?: ReturnType<typeof os.networkInterfaces>
  } = {},
): ReachableServerAddress[] {
  const protocol = options.protocol ?? 'http'
  const normalizedPublicUrl = normalizePublicServerUrl(options.publicUrl)
  const interfaces = options.networkInterfaces ?? os.networkInterfaces()
  const preferredLan = findPrivateLanAddress(interfaces)
  const allHosts = collectLocalIPv4Hosts(interfaces)

  const results: ReachableServerAddress[] = []
  const seenUrls = new Set<string>()
  const seenHosts = new Set<string>()

  if (normalizedPublicUrl) {
    try {
      const parsed = new URL(normalizedPublicUrl)
      seenUrls.add(normalizedPublicUrl)
      results.push({
        address: parsed.host,
        kind: 'public',
        url: normalizedPublicUrl,
      })
    } catch {
      // Ignore unparseable publicUrl (already normalized above)
    }
  }

  const pushHost = (address: string | null | undefined, kind: 'lan' | 'tailscale' | 'other') => {
    if (!address || seenHosts.has(address)) return
    seenHosts.add(address)
    const url = `${protocol}://${address}:${port}`
    if (seenUrls.has(url)) return
    seenUrls.add(url)
    results.push({ address, kind, url })
  }

  if (preferredLan) {
    pushHost(preferredLan, 'lan')
  }
  for (const host of allHosts) {
    if (isTailscaleCgnatIPv4(host)) {
      pushHost(host, 'tailscale')
    }
  }
  for (const host of allHosts) {
    if (isPrivateLanIPv4(host)) {
      pushHost(host, 'lan')
    }
  }
  for (const host of allHosts) {
    if (!host.startsWith('169.254.')) {
      pushHost(host, 'other')
    }
  }

  return results
}

export function buildServerConnectUri(options: {
  baseUrl: string
  name?: string | null
  defaultWorkDir?: string | null
  pairCode?: string | null
  token?: string | null
}): string {
  const query = new URLSearchParams()
  query.set('url', options.baseUrl.replace(/\/+$/, ''))
  const trimmedName = options.name?.trim()
  if (trimmedName) query.set('name', trimmedName.slice(0, 80))
  const trimmedDir = options.defaultWorkDir?.trim()
  if (trimmedDir) query.set('workdir', trimmedDir)

  const fragment = new URLSearchParams()
  if (options.pairCode?.trim()) {
    fragment.set('pair', options.pairCode.trim())
  } else if (options.token?.trim()) {
    fragment.set('token', options.token.trim())
  }
  const hash = fragment.toString()
  return `cchaha://connect?${query.toString()}${hash ? `#${hash}` : ''}`
}

export class ServerPairingService {
  private activeSession: StoredPairingSession | null = null
  private readonly now: () => number

  constructor(options: { now?: () => number } = {}) {
    this.now = options.now ?? Date.now
  }

  createPairingCode(options: { ttlMs?: number } = {}): CreatedPairingCode {
    const requestedTtl = typeof options.ttlMs === 'number' && Number.isFinite(options.ttlMs)
      ? Math.round(options.ttlMs)
      : DEFAULT_PAIRING_TTL_MS
    const ttlMs = Math.min(MAX_PAIRING_TTL_MS, Math.max(MIN_PAIRING_TTL_MS, requestedTtl))
    const createdAt = this.now()
    const expiresAt = createdAt + ttlMs
    const code = generateGroupedCode()
    const normalized = normalizePairingCode(code)

    this.activeSession = {
      codeHash: hashPairingCode(normalized),
      createdAt,
      expiresAt,
      failedAttempts: 0,
    }

    return {
      code,
      expiresAt: new Date(expiresAt).toISOString(),
      ttlSeconds: Math.round(ttlMs / 1000),
    }
  }

  hasActivePairing(): boolean {
    if (!this.activeSession) return false
    if (this.now() >= this.activeSession.expiresAt) {
      this.activeSession = null
      return false
    }
    return true
  }

  getActivePairingSummary(): { active: false } | { active: true; expiresAt: string; remainingSeconds: number } {
    if (!this.hasActivePairing() || !this.activeSession) {
      return { active: false }
    }
    return {
      active: true,
      expiresAt: new Date(this.activeSession.expiresAt).toISOString(),
      remainingSeconds: Math.max(0, Math.ceil((this.activeSession.expiresAt - this.now()) / 1000)),
    }
  }

  clear(): void {
    this.activeSession = null
  }

  async claimPairingCode(
    input: { code: string; deviceName?: string | null },
    authService: ServerAdminAuthService = new ServerAdminAuthService(),
  ): Promise<ClaimPairingResult> {
    if (!this.activeSession) {
      return {
        ok: false,
        status: 401,
        code: 'PAIRING_NOT_ACTIVE',
        error: 'No active pairing session. Generate a new pairing code on the server.',
      }
    }

    if (this.now() >= this.activeSession.expiresAt) {
      this.activeSession = null
      return {
        ok: false,
        status: 401,
        code: 'PAIRING_EXPIRED',
        error: 'Pairing code expired. Generate a new pairing code on the server.',
      }
    }

    const normalized = normalizePairingCode(input.code)
    if (!normalized) {
      return {
        ok: false,
        status: 400,
        code: 'PAIRING_INVALID',
        error: 'Pairing code is required.',
      }
    }

    const candidateHash = hashPairingCode(normalized)
    if (!hashesEqual(candidateHash, this.activeSession.codeHash)) {
      this.activeSession.failedAttempts += 1
      if (this.activeSession.failedAttempts >= MAX_FAILED_ATTEMPTS) {
        this.activeSession = null
        return {
          ok: false,
          status: 429,
          code: 'PAIRING_LOCKED',
          error: 'Too many failed pairing attempts. The pairing code has been invalidated.',
        }
      }
      return {
        ok: false,
        status: 401,
        code: 'PAIRING_INVALID',
        error: 'Invalid pairing code.',
      }
    }

    // Single-use: invalidate immediately before issuing the admin token.
    this.activeSession = null
    const tokenName = input.deviceName?.trim() || 'Remote Desktop'
    const created = await authService.createToken(tokenName)
    return {
      ok: true,
      ...created,
    }
  }
}

export const serverPairingService = new ServerPairingService()

type StoredWsTicket = {
  tokenId: string | null
  expiresAt: number
}

export class ServerWsTicketService {
  private readonly tickets = new Map<string, StoredWsTicket>()
  private readonly now: () => number

  constructor(options: { now?: () => number } = {}) {
    this.now = options.now ?? Date.now
  }

  private pruneExpired(): void {
    const current = this.now()
    for (const [key, entry] of this.tickets) {
      if (current >= entry.expiresAt) {
        this.tickets.delete(key)
      }
    }
  }

  issueTicket(options: { tokenId?: string | null; ttlMs?: number } = {}): IssuedWsTicket {
    this.pruneExpired()
    const requestedTtl = typeof options.ttlMs === 'number' && Number.isFinite(options.ttlMs)
      ? Math.round(options.ttlMs)
      : DEFAULT_WS_TICKET_TTL_MS
    const ttlMs = Math.min(MAX_WS_TICKET_TTL_MS, Math.max(MIN_WS_TICKET_TTL_MS, requestedTtl))
    const expiresAt = this.now() + ttlMs
    const ticket = `wst_${randomBytes(24).toString('base64url')}`
    const ticketHash = hashPairingCode(ticket)

    while (this.tickets.size >= MAX_ACTIVE_WS_TICKETS) {
      const oldestKey = this.tickets.keys().next().value
      if (oldestKey === undefined) break
      this.tickets.delete(oldestKey)
    }

    this.tickets.set(ticketHash, {
      tokenId: options.tokenId ?? null,
      expiresAt,
    })

    return {
      ticket,
      expiresAt: new Date(expiresAt).toISOString(),
      ttlSeconds: Math.round(ttlMs / 1000),
    }
  }

  consumeTicket(candidate: string | null | undefined): ConsumedWsTicketResult {
    const trimmed = candidate?.trim()
    if (!trimmed) return { valid: false }
    this.pruneExpired()
    const candidateHash = hashPairingCode(trimmed)
    const entry = this.tickets.get(candidateHash)
    if (!entry) return { valid: false }
    this.tickets.delete(candidateHash)
    if (this.now() >= entry.expiresAt) {
      return { valid: false }
    }
    return {
      valid: true,
      tokenId: entry.tokenId,
    }
  }

  revokeByTokenId(tokenId: string): void {
    for (const [key, entry] of this.tickets) {
      if (entry.tokenId === tokenId) {
        this.tickets.delete(key)
      }
    }
  }

  clear(): void {
    this.tickets.clear()
  }
}

export const serverWsTicketService = new ServerWsTicketService()
