import { randomUUID } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type {
  ServerConnectionTestInput,
  ServerConnectionTestResult,
  ServerPairingClaimInput,
  ServerPairingClaimResult,
  ServerProfileSaveInput,
  ServerProfileSummary,
  ServerProfilesState,
} from '../../src/lib/desktopHost/types'
import {
  LOCAL_SERVER_PROFILE_ID,
  isInsecurePublicHttpServerUrl,
  normalizeServerProfileUrl,
} from '../../src/lib/desktopHost/serverProfileConfiguration'

export const SERVER_PROFILES_SCHEMA_VERSION = 1
const SERVER_PROFILES_FILE = 'server-profiles.json'
const SUPPORTED_PROTOCOL_VERSION = 1

export type SecretCipher = {
  isAvailable(): boolean
  encrypt(plainText: string): Buffer
  decrypt(encrypted: Buffer): string
}

type StoredRemoteProfile = Record<string, unknown> & {
  id: string
  name: string
  baseUrl: string
  defaultWorkDir: string | null
  encryptedToken: string | null
  tokenPreview: string | null
  lastConnectedAt: string | null
  lastKnownHost: string | null
  lastKnownOs: string | null
  lastKnownVersion: string | null
}

export type StoredServerProfilesSettings = Record<string, unknown> & {
  version: number
  activeProfileId: string
  profiles: StoredRemoteProfile[]
}

export type ServerProfileManagerOptions = {
  directory: string
  cipher?: SecretCipher
  fetchFn?: typeof fetch
  now?: () => number
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

function makeTokenPreview(token: string): string {
  const trimmed = token.trim()
  if (trimmed.length <= 12) return `${trimmed.slice(0, 3)}...`
  return `${trimmed.slice(0, 8)}...${trimmed.slice(-4)}`
}

function encodeToken(plain: string, cipher?: SecretCipher): string {
  if (cipher?.isAvailable()) {
    return `v1:safe:${cipher.encrypt(plain).toString('base64')}`
  }
  return `v1:b64:${Buffer.from(plain, 'utf8').toString('base64')}`
}

function decodeToken(encoded: string | null | undefined, cipher?: SecretCipher): string | null {
  if (!encoded || typeof encoded !== 'string') return null
  try {
    if (encoded.startsWith('v1:safe:')) {
      if (!cipher?.isAvailable()) return null
      const buf = Buffer.from(encoded.slice('v1:safe:'.length), 'base64')
      return cipher.decrypt(buf) || null
    }
    if (encoded.startsWith('v1:b64:')) {
      const buf = Buffer.from(encoded.slice('v1:b64:'.length), 'base64')
      return buf.toString('utf8') || null
    }
    return null
  } catch {
    return null
  }
}

function normalizeOptionalString(value: unknown, maxLen = 256): string | null {
  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  return trimmed ? trimmed.slice(0, maxLen) : null
}

function normalizeStoredProfile(raw: unknown, cipher?: SecretCipher): StoredRemoteProfile | null {
  if (!isRecord(raw)) return null
  const id = normalizeOptionalString(raw.id, 128)
  if (!id || id === LOCAL_SERVER_PROFILE_ID || !/^[A-Za-z0-9._:-]+$/.test(id)) return null
  const name = normalizeOptionalString(raw.name, 80)
  const baseUrl = normalizeServerProfileUrl(raw.baseUrl)
  if (!name || !baseUrl) return null

  // Legacy plaintext migration support: if an early/hand-edited fixture stored `token`,
  // encrypt it into `encryptedToken` and strip `token` from the persisted shape.
  let encryptedToken = typeof raw.encryptedToken === 'string' && raw.encryptedToken
    ? raw.encryptedToken
    : null
  let tokenPreview = normalizeOptionalString(raw.tokenPreview, 64)
  if (!encryptedToken && typeof raw.token === 'string' && raw.token.trim()) {
    const plain = raw.token.trim()
    encryptedToken = encodeToken(plain, cipher)
    tokenPreview = makeTokenPreview(plain)
  }
  const rest = { ...raw }
  delete rest.token

  return {
    ...rest,
    id,
    name,
    baseUrl,
    defaultWorkDir: normalizeOptionalString(raw.defaultWorkDir, 4_096),
    encryptedToken,
    tokenPreview: encryptedToken ? (tokenPreview ?? '••••••') : null,
    lastConnectedAt: normalizeOptionalString(raw.lastConnectedAt, 64),
    lastKnownHost: normalizeOptionalString(raw.lastKnownHost, 256),
    lastKnownOs: normalizeOptionalString(raw.lastKnownOs, 128),
    lastKnownVersion: normalizeOptionalString(raw.lastKnownVersion, 64),
  }
}

export function migrateServerProfilesSettings(
  raw: unknown,
  cipher?: SecretCipher,
): StoredServerProfilesSettings {
  if (!isRecord(raw)) {
    return {
      version: SERVER_PROFILES_SCHEMA_VERSION,
      activeProfileId: LOCAL_SERVER_PROFILE_ID,
      profiles: [],
    }
  }
  const seen = new Set<string>()
  const profiles: StoredRemoteProfile[] = []
  if (Array.isArray(raw.profiles)) {
    for (const item of raw.profiles) {
      const normalized = normalizeStoredProfile(item, cipher)
      if (!normalized || seen.has(normalized.id)) continue
      seen.add(normalized.id)
      profiles.push(normalized)
    }
  }
  const requestedActive = typeof raw.activeProfileId === 'string' ? raw.activeProfileId.trim() : LOCAL_SERVER_PROFILE_ID
  const activeProfileId =
    requestedActive === LOCAL_SERVER_PROFILE_ID || seen.has(requestedActive)
      ? requestedActive
      : LOCAL_SERVER_PROFILE_ID

  return {
    ...raw,
    version: Math.max(SERVER_PROFILES_SCHEMA_VERSION, typeof raw.version === 'number' ? raw.version : 0),
    activeProfileId,
    profiles,
  }
}

function toSummary(profile: StoredRemoteProfile): ServerProfileSummary {
  return {
    id: profile.id,
    name: profile.name,
    mode: 'remote',
    baseUrl: profile.baseUrl,
    defaultWorkDir: profile.defaultWorkDir,
    tokenSet: Boolean(profile.encryptedToken),
    tokenPreview: profile.tokenPreview,
    lastConnectedAt: profile.lastConnectedAt,
    lastKnownHost: profile.lastKnownHost,
    lastKnownOs: profile.lastKnownOs,
    lastKnownVersion: profile.lastKnownVersion,
  }
}

function buildLocalProfileSummary(): ServerProfileSummary {
  return {
    id: LOCAL_SERVER_PROFILE_ID,
    name: 'Local',
    mode: 'local',
    baseUrl: 'http://127.0.0.1:3456',
    defaultWorkDir: null,
    tokenSet: true,
    tokenPreview: null,
    lastConnectedAt: null,
    lastKnownHost: null,
    lastKnownOs: process.platform,
    lastKnownVersion: null,
  }
}

export class ServerProfileManager {
  private readonly file: string
  private readonly cipher?: SecretCipher
  private readonly fetchFn: typeof fetch
  private readonly now: () => number
  private settings: StoredServerProfilesSettings

  constructor(options: ServerProfileManagerOptions) {
    this.file = path.join(options.directory, SERVER_PROFILES_FILE)
    this.cipher = options.cipher
    this.fetchFn = options.fetchFn ?? ((...args) => fetch(...args))
    this.now = options.now ?? Date.now
    this.settings = this.loadInitialSettings()
  }

  private loadInitialSettings(): StoredServerProfilesSettings {
    try {
      if (!fs.existsSync(this.file)) {
        return migrateServerProfilesSettings({}, this.cipher)
      }
      const parsed: unknown = JSON.parse(fs.readFileSync(this.file, 'utf8'))
      const migrated = migrateServerProfilesSettings(parsed, this.cipher)
      if (JSON.stringify(migrated) !== JSON.stringify(parsed)) {
        this.writeSettings(migrated)
      }
      return migrated
    } catch {
      return migrateServerProfilesSettings({}, this.cipher)
    }
  }

  private writeSettings(next: StoredServerProfilesSettings): void {
    const dir = path.dirname(this.file)
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
    const temp = path.join(dir, `.${SERVER_PROFILES_FILE}.${randomUUID()}.tmp`)
    try {
      const fd = fs.openSync(temp, 'wx', 0o600)
      try {
        fs.writeFileSync(fd, `${JSON.stringify(next, null, 2)}\n`, 'utf8')
        fs.fsyncSync(fd)
      } finally {
        fs.closeSync(fd)
      }
      fs.renameSync(temp, this.file)
    } finally {
      fs.rmSync(temp, { force: true })
    }
  }

  getActiveProfileId(): string {
    return this.settings.activeProfileId
  }

  getActiveMode(): 'local' | 'remote' {
    return this.settings.activeProfileId === LOCAL_SERVER_PROFILE_ID ? 'local' : 'remote'
  }

  listRemoteServerUrls(): string[] {
    return this.settings.profiles.map((entry) => entry.baseUrl)
  }

  getActiveRemoteConnection(): {
    profile: ServerProfileSummary
    serverUrl: string
    token: string | null
  } | null {
    if (this.settings.activeProfileId === LOCAL_SERVER_PROFILE_ID) return null
    const found = this.settings.profiles.find((entry) => entry.id === this.settings.activeProfileId)
    if (!found) return null
    return {
      profile: toSummary(found),
      serverUrl: found.baseUrl,
      token: decodeToken(found.encryptedToken, this.cipher),
    }
  }

  getRemoteConnectionById(profileId: string): {
    profile: ServerProfileSummary
    serverUrl: string
    token: string | null
  } | null {
    const found = this.settings.profiles.find((entry) => entry.id === profileId)
    if (!found) return null
    return {
      profile: toSummary(found),
      serverUrl: found.baseUrl,
      token: decodeToken(found.encryptedToken, this.cipher),
    }
  }

  getState(localSidecarRunning: boolean): ServerProfilesState {
    return {
      activeProfileId: this.settings.activeProfileId,
      activeMode: this.getActiveMode(),
      localSidecarRunning,
      profiles: [
        buildLocalProfileSummary(),
        ...this.settings.profiles.map(toSummary),
      ],
    }
  }

  saveProfile(
    input: ServerProfileSaveInput,
    localSidecarRunning: boolean,
  ): { profile: ServerProfileSummary; state: ServerProfilesState } {
    const normalizedUrl = normalizeServerProfileUrl(input.baseUrl)
    if (!normalizedUrl) {
      throw new Error('Invalid remote server URL')
    }
    const name = input.name.trim().slice(0, 80)
    if (!name) {
      throw new Error('Profile name is required')
    }
    const defaultWorkDir = normalizeOptionalString(input.defaultWorkDir, 4_096)
    const tokenInput = input.token?.trim() ?? ''

    const existingIndex = input.id
      ? this.settings.profiles.findIndex((entry) => entry.id === input.id)
      : -1
    const existing = existingIndex >= 0 ? this.settings.profiles[existingIndex] : undefined

    let encryptedToken = existing?.encryptedToken ?? null
    let tokenPreview = existing?.tokenPreview ?? null
    if (tokenInput) {
      encryptedToken = encodeToken(tokenInput, this.cipher)
      tokenPreview = makeTokenPreview(tokenInput)
    }

    const saved: StoredRemoteProfile = {
      ...(existing ?? {}),
      id: existing?.id ?? input.id ?? `srv-${randomUUID().slice(0, 8)}`,
      name,
      baseUrl: normalizedUrl,
      defaultWorkDir,
      encryptedToken,
      tokenPreview,
      lastConnectedAt: existing?.lastConnectedAt ?? null,
      lastKnownHost: existing?.lastKnownHost ?? null,
      lastKnownOs: existing?.lastKnownOs ?? null,
      lastKnownVersion: existing?.lastKnownVersion ?? null,
    }

    const nextProfiles = [...this.settings.profiles]
    if (existingIndex >= 0) {
      nextProfiles[existingIndex] = saved
    } else {
      nextProfiles.push(saved)
    }

    this.settings = {
      ...this.settings,
      profiles: nextProfiles,
    }
    this.writeSettings(this.settings)
    return {
      profile: toSummary(saved),
      state: this.getState(localSidecarRunning),
    }
  }

  deleteProfile(id: string): { deletedActive: boolean } {
    if (id === LOCAL_SERVER_PROFILE_ID) {
      throw new Error('Cannot delete the built-in local server profile')
    }
    const exists = this.settings.profiles.some((entry) => entry.id === id)
    if (!exists) {
      return { deletedActive: false }
    }
    const deletedActive = this.settings.activeProfileId === id
    this.settings = {
      ...this.settings,
      activeProfileId: deletedActive ? LOCAL_SERVER_PROFILE_ID : this.settings.activeProfileId,
      profiles: this.settings.profiles.filter((entry) => entry.id !== id),
    }
    this.writeSettings(this.settings)
    return { deletedActive }
  }

  setActiveProfileId(profileId: string): void {
    if (profileId !== LOCAL_SERVER_PROFILE_ID && !this.settings.profiles.some((entry) => entry.id === profileId)) {
      throw new Error(`Unknown server profile: ${profileId}`)
    }
    this.settings = {
      ...this.settings,
      activeProfileId: profileId,
    }
    this.writeSettings(this.settings)
  }

  recordConnectionMetadata(
    profileId: string,
    metadata: { host?: string | null; os?: string | null; version?: string | null },
  ): void {
    const index = this.settings.profiles.findIndex((entry) => entry.id === profileId)
    if (index < 0) return
    const current = this.settings.profiles[index]!
    const updated: StoredRemoteProfile = {
      ...current,
      lastConnectedAt: new Date(this.now()).toISOString(),
      lastKnownHost: metadata.host ?? current.lastKnownHost,
      lastKnownOs: metadata.os ?? current.lastKnownOs,
      lastKnownVersion: metadata.version ?? current.lastKnownVersion,
    }
    const nextProfiles = [...this.settings.profiles]
    nextProfiles[index] = updated
    this.settings = {
      ...this.settings,
      profiles: nextProfiles,
    }
    try {
      this.writeSettings(this.settings)
    } catch {
      // Non-fatal metadata update
    }
  }

  async testConnection(input: ServerConnectionTestInput): Promise<ServerConnectionTestResult> {
    const serverUrl = normalizeServerProfileUrl(input.baseUrl)
    if (!serverUrl) {
      return {
        ok: false,
        latencyMs: 0,
        serverUrl: input.baseUrl,
        error: 'Invalid server URL',
      }
    }

    const explicitToken = input.token?.trim()
    const savedToken = !explicitToken && input.profileId && input.profileId !== LOCAL_SERVER_PROFILE_ID
      ? this.getRemoteConnectionById(input.profileId)?.token ?? null
      : null
    const token = explicitToken || savedToken || null
    const insecurePublicHttp = isInsecurePublicHttpServerUrl(serverUrl)

    const startedAt = this.now()
    try {
      const healthRes = await this.fetchFn(`${serverUrl}/health`, {
        cache: 'no-store',
        signal: AbortSignal.timeout(8_000),
      })
      if (!healthRes.ok) {
        return {
          ok: false,
          latencyMs: Math.max(1, this.now() - startedAt),
          serverUrl,
          insecurePublicHttp,
          error: `Health probe failed with HTTP ${healthRes.status}`,
        }
      }
      const healthBody = await healthRes.json().catch(() => null) as Record<string, unknown> | null
      if (!healthBody || healthBody.status !== 'ok') {
        return {
          ok: false,
          latencyMs: Math.max(1, this.now() - startedAt),
          serverUrl,
          insecurePublicHttp,
          error: 'Target URL did not return a valid CC-Haha /health response',
        }
      }

      const headers: Record<string, string> = {}
      if (token) {
        headers.Authorization = `Bearer ${token}`
      }
      const statusRes = await this.fetchFn(`${serverUrl}/api/status`, {
        cache: 'no-store',
        headers,
        signal: AbortSignal.timeout(8_000),
      })
      const latencyMs = Math.max(1, this.now() - startedAt)

      if (statusRes.status === 401 || statusRes.status === 403) {
        const errBody = await statusRes.json().catch(() => null) as Record<string, unknown> | null
        const detail = typeof errBody?.message === 'string' ? errBody.message : `Authentication failed (HTTP ${statusRes.status})`
        return {
          ok: false,
          latencyMs,
          serverUrl,
          insecurePublicHttp,
          error: detail,
        }
      }
      if (!statusRes.ok) {
        return {
          ok: false,
          latencyMs,
          serverUrl,
          insecurePublicHttp,
          error: `Status check failed with HTTP ${statusRes.status}`,
        }
      }

      const statusBody = await statusRes.json().catch(() => null) as Record<string, unknown> | null
      const authKind = typeof statusBody?.authKind === 'string' ? statusBody.authKind : undefined
      if (authKind === 'h5-browser') {
        return {
          ok: false,
          latencyMs,
          serverUrl,
          authKind,
          insecurePublicHttp,
          error: 'This credential is a restricted mobile H5 token. Create a Server Admin token with `claude-haha server token create`.',
        }
      }

      const protocolVersion = typeof statusBody?.protocolVersion === 'number'
        ? statusBody.protocolVersion
        : typeof healthBody.protocolVersion === 'number'
          ? healthBody.protocolVersion
          : undefined
      const protocolCompatible = protocolVersion === undefined || protocolVersion === SUPPORTED_PROTOCOL_VERSION
      const serverVersion = typeof statusBody?.version === 'string' ? statusBody.version : undefined
      const serverMode = statusBody?.serverMode === 'remote' || statusBody?.serverMode === 'local'
        ? statusBody.serverMode
        : healthBody.serverMode === 'remote' || healthBody.serverMode === 'local'
          ? healthBody.serverMode
          : undefined

      const rawHost = isRecord(statusBody?.hostInfo) ? statusBody.hostInfo : null
      const hostInfo = rawHost && typeof rawHost.hostname === 'string'
        ? {
            hostname: rawHost.hostname,
            platform: typeof rawHost.platform === 'string' ? rawHost.platform : 'unknown',
            arch: typeof rawHost.arch === 'string' ? rawHost.arch : 'unknown',
            ...(typeof rawHost.osRelease === 'string' ? { osRelease: rawHost.osRelease } : {}),
          }
        : undefined

      const rawCaps = isRecord(statusBody?.capabilities) ? statusBody.capabilities : null
      const capabilities = rawCaps
        ? Object.fromEntries(
            Object.entries(rawCaps).filter(([, v]) => typeof v === 'boolean') as Array<[string, boolean]>,
          )
        : undefined
      const workspaceRoots = Array.isArray(statusBody?.workspaceRoots)
        ? statusBody.workspaceRoots.filter((item): item is string => typeof item === 'string')
        : undefined

      if (input.profileId && input.profileId !== LOCAL_SERVER_PROFILE_ID) {
        this.recordConnectionMetadata(input.profileId, {
          host: hostInfo?.hostname ?? null,
          os: hostInfo ? `${hostInfo.platform}/${hostInfo.arch}` : null,
          version: serverVersion ?? null,
        })
      }

      return {
        ok: true,
        latencyMs,
        serverUrl,
        serverVersion,
        protocolVersion,
        protocolCompatible,
        serverMode,
        authKind,
        hostInfo,
        capabilities,
        workspaceRoots,
        insecurePublicHttp,
      }
    } catch (error) {
      return {
        ok: false,
        latencyMs: Math.max(1, this.now() - startedAt),
        serverUrl,
        insecurePublicHttp,
        error: error instanceof Error ? error.message : String(error),
      }
    }
  }

  async claimPairing(input: ServerPairingClaimInput): Promise<ServerPairingClaimResult> {
    const serverUrl = normalizeServerProfileUrl(input.baseUrl)
    if (!serverUrl) {
      return {
        ok: false,
        latencyMs: 0,
        serverUrl: input.baseUrl,
        error: 'Invalid server URL',
      }
    }

    const insecurePublicHttp = isInsecurePublicHttpServerUrl(serverUrl)
    const deviceName = input.deviceName?.trim() || os.hostname() || 'CC-Haha Desktop'
    const startedAt = this.now()

    try {
      const res = await this.fetchFn(`${serverUrl}/api/server-pair/claim`, {
        method: 'POST',
        cache: 'no-store',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          code: input.code.trim(),
          deviceName,
        }),
        signal: AbortSignal.timeout(8_000),
      })
      const latencyMs = Math.max(1, this.now() - startedAt)
      const body = await res.json().catch(() => null) as Record<string, unknown> | null

      if (!res.ok || !body?.ok || typeof body.token !== 'string') {
        const errorMessage = typeof body?.error === 'string'
          ? body.error
          : `Pairing failed with HTTP ${res.status}`
        return {
          ok: false,
          latencyMs,
          serverUrl,
          insecurePublicHttp,
          code: typeof body?.code === 'string' ? body.code : undefined,
          error: errorMessage,
        }
      }

      const protocolVersion = typeof body.protocolVersion === 'number' ? body.protocolVersion : undefined
      const protocolCompatible = protocolVersion === undefined || protocolVersion === SUPPORTED_PROTOCOL_VERSION
      const serverVersion = typeof body.version === 'string' ? body.version : undefined
      const serverMode = body.serverMode === 'remote' || body.serverMode === 'local'
        ? body.serverMode
        : undefined
      const rawHost = isRecord(body.hostInfo) ? body.hostInfo : null
      const hostInfo = rawHost && typeof rawHost.hostname === 'string'
        ? {
            hostname: rawHost.hostname,
            platform: typeof rawHost.platform === 'string' ? rawHost.platform : 'unknown',
            arch: typeof rawHost.arch === 'string' ? rawHost.arch : 'unknown',
            ...(typeof rawHost.osRelease === 'string' ? { osRelease: rawHost.osRelease } : {}),
          }
        : undefined
      const rawCaps = isRecord(body.capabilities) ? body.capabilities : null
      const capabilities = rawCaps
        ? Object.fromEntries(
            Object.entries(rawCaps).filter(([, v]) => typeof v === 'boolean') as Array<[string, boolean]>,
          )
        : undefined
      const workspaceRoots = Array.isArray(body.workspaceRoots)
        ? body.workspaceRoots.filter((item): item is string => typeof item === 'string')
        : undefined

      return {
        ok: true,
        latencyMs,
        serverUrl,
        token: body.token,
        tokenId: typeof body.tokenId === 'string' ? body.tokenId : undefined,
        tokenName: typeof body.tokenName === 'string' ? body.tokenName : undefined,
        serverVersion,
        protocolVersion,
        protocolCompatible,
        serverMode,
        hostInfo,
        capabilities,
        workspaceRoots,
        insecurePublicHttp,
      }
    } catch (error) {
      return {
        ok: false,
        latencyMs: Math.max(1, this.now() - startedAt),
        serverUrl,
        insecurePublicHttp,
        error: error instanceof Error ? error.message : String(error),
      }
    }
  }
}

export type RemoteServerCspOrigins = {
  httpOrigins: string[]
  wsOrigins: string[]
}

/**
 * Extract exact HTTP(S) and matching WS(S) origins for configured remote server
 * URLs so Electron Main can allowlist only those specific origins in CSP without
 * opening arbitrary plaintext origins.
 */
export function buildRemoteServerCspOrigins(
  serverUrls: ReadonlyArray<string | null | undefined>,
): RemoteServerCspOrigins {
  const httpOrigins: string[] = []
  const wsOrigins: string[] = []
  const seenHttp = new Set<string>()
  const seenWs = new Set<string>()

  for (const raw of serverUrls) {
    const normalized = normalizeServerProfileUrl(raw)
    if (!normalized) continue
    try {
      const parsed = new URL(normalized)
      const httpOrigin = parsed.origin
      const wsOrigin = `${parsed.protocol === 'https:' ? 'wss:' : 'ws:'}//${parsed.host}`
      if (!seenHttp.has(httpOrigin)) {
        seenHttp.add(httpOrigin)
        httpOrigins.push(httpOrigin)
      }
      if (!seenWs.has(wsOrigin)) {
        seenWs.add(wsOrigin)
        wsOrigins.push(wsOrigin)
      }
    } catch {
      // Ignore unparseable URLs
    }
  }

  return { httpOrigins, wsOrigins }
}

export function buildMainRendererCsp(
  remoteServerUrls: ReadonlyArray<string | null | undefined> = [],
): string {
  const { httpOrigins, wsOrigins } = buildRemoteServerCspOrigins(remoteServerUrls)
  const extraHttp = httpOrigins.length > 0 ? ` ${httpOrigins.join(' ')}` : ''
  const extraConnect = [...httpOrigins, ...wsOrigins]
  const extraConnectSuffix = extraConnect.length > 0 ? ` ${extraConnect.join(' ')}` : ''

  return [
    "default-src 'self'",
    "script-src 'self' 'unsafe-inline' 'unsafe-eval'",
    "style-src 'self' 'unsafe-inline'",
    "font-src 'self' data:",
    `img-src 'self' data: blob: https: http://127.0.0.1:* http://localhost:*${extraHttp}`,
    `connect-src 'self' https: wss: http://127.0.0.1:* http://localhost:* ws://127.0.0.1:* ws://localhost:*${extraConnectSuffix}`,
    "worker-src 'self' blob:",
    `media-src 'self' data: blob: https: http://127.0.0.1:* http://localhost:*${extraHttp}`,
    "object-src 'none'",
    "base-uri 'self'",
  ].join('; ')
}

export type MainRendererCspDetails = {
  url: string
  resourceType: string
  webContentsId?: number
  responseHeaders?: Record<string, string[]>
}

/**
 * Whether an origin only works because it was added to the CSP dynamically.
 *
 * The baseline policy already allows `https:`/`wss:` and loopback HTTP, so only
 * a plaintext, non-loopback origin depends on the exact-origin additions. Only
 * a change to those can require a reload.
 */
function requiresExactCspOrigin(origin: string): boolean {
  try {
    const parsed = new URL(origin)
    if (parsed.protocol !== 'http:') return false
    const host = parsed.hostname
    return host !== '127.0.0.1' && host !== 'localhost' && host !== '[::1]'
  } catch {
    return false
  }
}

/**
 * Whether the CSP already applied to live documents must be replaced to match
 * `nextServerUrls`.
 *
 * A document keeps the policy it was loaded under, so widening the set (a
 * window opened or rebound onto a new remote origin) and narrowing it (the last
 * window for an origin was destroyed) both need a reload before the other
 * windows see the new policy. `applied` is the last set handed to the response
 * handler; each reload response refreshes it. Origins already allowed by the
 * baseline policy are ignored, so an HTTPS window closing never reloads every
 * other window for no gain.
 */
export function remoteCspNeedsReload(
  appliedHttpOrigins: ReadonlySet<string> | null,
  nextServerUrls: ReadonlyArray<string | null | undefined>,
): boolean {
  if (!appliedHttpOrigins) return false
  const desired = new Set(
    buildRemoteServerCspOrigins(nextServerUrls).httpOrigins.filter(requiresExactCspOrigin),
  )
  const applied = [...appliedHttpOrigins].filter(requiresExactCspOrigin)
  if (desired.size !== applied.length) return true
  for (const origin of applied) {
    if (!desired.has(origin)) return true
  }
  return false
}

export function configureMainRendererCsp(
  webRequest: {
    onHeadersReceived(
      listener: (
        details: MainRendererCspDetails,
        callback: (response: { responseHeaders?: Record<string, string[]> }) => void,
      ) => void,
    ): void
  },
  options: {
    resolveAllowedRemoteUrls: () => ReadonlyArray<string | null | undefined>
    isMainRendererDocument: (details: MainRendererCspDetails) => boolean
    onPolicyApplied?: (origins: RemoteServerCspOrigins) => void
  },
): void {
  webRequest.onHeadersReceived((details, callback) => {
    if (!options.isMainRendererDocument(details)) {
      callback({ responseHeaders: details.responseHeaders })
      return
    }

    const remoteUrls = options.resolveAllowedRemoteUrls()
    const origins = buildRemoteServerCspOrigins(remoteUrls)
    options.onPolicyApplied?.(origins)
    const csp = buildMainRendererCsp(remoteUrls)

    const nextHeaders: Record<string, string[]> = {}
    for (const [key, value] of Object.entries(details.responseHeaders ?? {})) {
      if (key.toLowerCase() === 'content-security-policy') continue
      nextHeaders[key] = value
    }
    nextHeaders['Content-Security-Policy'] = [csp]
    callback({ responseHeaders: nextHeaders })
  })
}
