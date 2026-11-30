import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'
import * as os from 'node:os'
import { collectLocalIPv4Hosts, findPrivateLanAddress } from './h5AccessService.js'
import {
  ServerAdminAuthService,
  type CreateServerAdminTokenResult,
} from './serverAdminAuthService.js'

const CODE_ALPHABET = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ'
const CODE_GROUPS = 4
const GROUP_LENGTH = 4
const DEFAULT_PAIRING_TTL_MS = 5 * 60_000
const MIN_PAIRING_TTL_MS = 30_000
const MAX_PAIRING_TTL_MS = 15 * 60_000
const MAX_FAILED_ATTEMPTS = 5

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
  kind: 'lan' | 'tailscale' | 'other'
  url: string
}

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

export function collectReachableServerAddresses(
  port: number,
  options: {
    protocol?: 'http' | 'https'
    networkInterfaces?: ReturnType<typeof os.networkInterfaces>
  } = {},
): ReachableServerAddress[] {
  const protocol = options.protocol ?? 'http'
  const interfaces = options.networkInterfaces ?? os.networkInterfaces()
  const preferredLan = findPrivateLanAddress(interfaces)
  const allHosts = collectLocalIPv4Hosts(interfaces)

  const ordered: Array<{ address: string; kind: ReachableServerAddress['kind'] }> = []
  const seen = new Set<string>()
  const push = (address: string | null | undefined, kind: ReachableServerAddress['kind']) => {
    if (!address || seen.has(address)) return
    seen.add(address)
    ordered.push({ address, kind })
  }

  if (preferredLan) {
    push(preferredLan, 'lan')
  }
  for (const host of allHosts) {
    if (isTailscaleCgnatIPv4(host)) {
      push(host, 'tailscale')
    }
  }
  for (const host of allHosts) {
    if (isPrivateLanIPv4(host)) {
      push(host, 'lan')
    }
  }
  for (const host of allHosts) {
    if (!host.startsWith('169.254.')) {
      push(host, 'other')
    }
  }

  return ordered.map((entry) => ({
    ...entry,
    url: `${protocol}://${entry.address}:${port}`,
  }))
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
