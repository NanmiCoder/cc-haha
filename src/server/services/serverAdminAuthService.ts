import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto'
import * as fs from 'node:fs/promises'
import * as os from 'node:os'
import * as path from 'node:path'
import { isLoopbackHost } from '../h5AccessPolicy.js'
import type { ServerMode } from './serverRuntimeMode.js'

export const SERVER_ADMIN_TOKEN_ENV = 'CC_HAHA_SERVER_ADMIN_TOKEN'
export const CURRENT_SERVER_AUTH_SCHEMA_VERSION = 1

export type ServerAdminTokenRecord = {
  id: string
  name: string
  tokenHash: string
  tokenPreview: string
  createdAt: string
  lastUsedAt: string | null
}

type StoredServerAuthDocument = Record<string, unknown> & {
  schemaVersion: number
  tokens: ServerAdminTokenRecord[]
}

export type CreateServerAdminTokenResult = {
  token: string
  record: ServerAdminTokenRecord
}

export type BootstrapServerAdminTokenResult =
  | { created: false }
  | ({ created: true } & CreateServerAdminTokenResult)

const TOKEN_HASH_RE = /^[a-f0-9]{64}$/
const TOKEN_PREFIX = 'cch_srv_'

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function getConfigDir(env: NodeJS.ProcessEnv = process.env): string {
  return env.CLAUDE_CONFIG_DIR?.trim() || path.join(os.homedir(), '.claude')
}

export function getServerAuthFilePath(env: NodeJS.ProcessEnv = process.env): string {
  return path.join(getConfigDir(env), 'cc-haha', 'server-auth.json')
}

export function hashAdminToken(token: string): string {
  return createHash('sha256').update(token).digest('hex')
}

export function createAdminTokenPreview(token: string): string {
  if (token.length <= 14) return `${token.slice(0, 4)}...`
  return `${token.slice(0, 11)}...${token.slice(-4)}`
}

function hashesEqual(leftHex: string, rightHex: string): boolean {
  const left = Buffer.from(leftHex, 'utf8')
  const right = Buffer.from(rightHex, 'utf8')
  return left.length === right.length && timingSafeEqual(left, right)
}

function normalizeTokenName(name: string | undefined): string {
  const trimmed = name?.trim().replace(/[\r\n\t]+/g, ' ') ?? ''
  if (!trimmed) return 'default'
  return trimmed.slice(0, 80)
}

function normalizeTokenRecord(value: unknown): ServerAdminTokenRecord | null {
  if (!isRecord(value)) return null
  if (typeof value.id !== 'string' || !value.id.trim()) return null
  let tokenHash = typeof value.tokenHash === 'string' && TOKEN_HASH_RE.test(value.tokenHash)
    ? value.tokenHash
    : null
  let derivedPreview: string | null = null
  if (!tokenHash && typeof value.token === 'string' && value.token.trim()) {
    const plain = value.token.trim()
    tokenHash = hashAdminToken(plain)
    derivedPreview = createAdminTokenPreview(plain)
  }
  if (!tokenHash) return null
  const name = typeof value.name === 'string' && value.name.trim() ? value.name.trim().slice(0, 80) : 'default'
  const tokenPreview = typeof value.tokenPreview === 'string' && value.tokenPreview.trim()
    ? value.tokenPreview.trim()
    : derivedPreview ?? 'cch_srv_...'
  const createdAt = typeof value.createdAt === 'string' && value.createdAt.trim()
    ? value.createdAt
    : new Date(0).toISOString()
  const lastUsedAt = typeof value.lastUsedAt === 'string' && value.lastUsedAt.trim()
    ? value.lastUsedAt
    : null
  const rest = { ...value }
  delete rest.token
  return {
    ...rest,
    id: value.id.trim(),
    name,
    tokenHash,
    tokenPreview,
    createdAt,
    lastUsedAt,
  }
}

export function migrateServerAuthDocument(value: unknown): StoredServerAuthDocument {
  if (!isRecord(value)) {
    return {
      schemaVersion: CURRENT_SERVER_AUTH_SCHEMA_VERSION,
      tokens: [],
    }
  }
  const seenIds = new Set<string>()
  const tokens: ServerAdminTokenRecord[] = []
  if (Array.isArray(value.tokens)) {
    for (const item of value.tokens) {
      const normalized = normalizeTokenRecord(item)
      if (!normalized || seenIds.has(normalized.id)) continue
      seenIds.add(normalized.id)
      tokens.push(normalized)
    }
  }
  return {
    ...value,
    schemaVersion: Math.max(
      CURRENT_SERVER_AUTH_SCHEMA_VERSION,
      typeof value.schemaVersion === 'number' ? value.schemaVersion : 0,
    ),
    tokens,
  }
}

function extractBearerToken(req: Request): string | null {
  const authorization = req.headers.get('Authorization')
  if (!authorization) return null
  const [scheme, token] = authorization.split(' ')
  return scheme === 'Bearer' && token ? token.trim() : null
}

function configuredEnvAdminToken(env: NodeJS.ProcessEnv = process.env): string | null {
  const raw = env[SERVER_ADMIN_TOKEN_ENV]?.trim()
  return raw && raw.length >= 16 ? raw : null
}

const LAST_USED_WRITE_INTERVAL_MS = 60_000
const lastUsedWriteTimestamps = new Map<string, number>()
const fileMutationQueues = new Map<string, Promise<void>>()

function enqueueFileMutation<T>(filePath: string, task: () => Promise<T>): Promise<T> {
  const previous = fileMutationQueues.get(filePath) ?? Promise.resolve()
  const next = previous.catch(() => undefined).then(task)
  const tracked = next.then(
    () => undefined,
    () => undefined,
  )
  fileMutationQueues.set(filePath, tracked)
  void tracked.finally(() => {
    if (fileMutationQueues.get(filePath) === tracked) {
      fileMutationQueues.delete(filePath)
    }
  })
  return next
}

export class ServerAdminAuthService {
  private readonly env: NodeJS.ProcessEnv

  constructor(env: NodeJS.ProcessEnv = process.env) {
    this.env = env
  }

  private filePath(): string {
    return getServerAuthFilePath(this.env)
  }

  private async readDocument(): Promise<StoredServerAuthDocument> {
    try {
      const raw = await fs.readFile(this.filePath(), 'utf8')
      return migrateServerAuthDocument(JSON.parse(raw))
    } catch (error) {
      if ((error as NodeJS.ErrnoException)?.code === 'ENOENT') {
        return migrateServerAuthDocument({})
      }
      throw error
    }
  }

  private async writeDocument(doc: StoredServerAuthDocument): Promise<void> {
    const target = this.filePath()
    const dir = path.dirname(target)
    await fs.mkdir(dir, { recursive: true, mode: 0o700 })
    const temp = `${target}.tmp.${process.pid}.${Date.now()}-${randomBytes(4).toString('hex')}`
    // If a CLI subcommand runs as root (e.g. `docker exec` without `-u cchaha`),
    // preserve the existing non-root owner of server-auth.json (or its parent dir)
    // so the unprivileged server process does not lose read access (EACCES -> 401).
    let preserveOwner: { uid: number; gid: number } | null = null
    if (typeof process.getuid === 'function' && process.getuid() === 0) {
      const existingStat = await fs.stat(target).catch(() => null)
      const dirStat = existingStat ?? await fs.stat(dir).catch(() => null)
      if (dirStat && (dirStat.uid !== 0 || dirStat.gid !== 0)) {
        preserveOwner = { uid: dirStat.uid, gid: dirStat.gid }
      }
    }
    try {
      await fs.writeFile(temp, `${JSON.stringify(doc, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 })
      await fs.chmod(temp, 0o600).catch(() => undefined)
      if (preserveOwner) {
        await fs.chown(temp, preserveOwner.uid, preserveOwner.gid).catch(() => undefined)
      }
      await fs.rename(temp, target)
    } catch (error) {
      await fs.unlink(temp).catch(() => undefined)
      throw error
    }
  }

  hasEnvToken(): boolean {
    return configuredEnvAdminToken(this.env) !== null
  }

  async hasConfiguredAuth(): Promise<boolean> {
    if (this.hasEnvToken()) return true
    const doc = await this.readDocument().catch(() => migrateServerAuthDocument({}))
    return doc.tokens.length > 0
  }

  async listTokens(): Promise<{
    envTokenConfigured: boolean
    tokens: ServerAdminTokenRecord[]
  }> {
    const doc = await this.readDocument()
    return {
      envTokenConfigured: this.hasEnvToken(),
      tokens: doc.tokens,
    }
  }

  async createToken(name?: string): Promise<CreateServerAdminTokenResult> {
    return enqueueFileMutation(this.filePath(), async () => {
      const doc = await this.readDocument()
      const token = `${TOKEN_PREFIX}${randomBytes(32).toString('base64url')}`
      const record: ServerAdminTokenRecord = {
        id: randomUUID(),
        name: normalizeTokenName(name),
        tokenHash: hashAdminToken(token),
        tokenPreview: createAdminTokenPreview(token),
        createdAt: new Date().toISOString(),
        lastUsedAt: null,
      }
      await this.writeDocument({
        ...doc,
        schemaVersion: CURRENT_SERVER_AUTH_SCHEMA_VERSION,
        tokens: [...doc.tokens, record],
      })
      return { token, record }
    })
  }

  async revokeToken(idOrPrefix: string): Promise<ServerAdminTokenRecord> {
    const needle = idOrPrefix.trim()
    if (!needle) {
      throw new Error('Token ID is required')
    }
    return enqueueFileMutation(this.filePath(), async () => {
      const doc = await this.readDocument()
      const exact = doc.tokens.find((entry) => entry.id === needle)
      const matches = exact ? [exact] : doc.tokens.filter((entry) => entry.id.startsWith(needle))
      if (matches.length === 0) {
        throw new Error(`No admin token found matching "${needle}"`)
      }
      if (matches.length > 1) {
        throw new Error(`Token ID prefix "${needle}" is ambiguous (${matches.length} matches)`)
      }
      const target = matches[0]!
      await this.writeDocument({
        ...doc,
        schemaVersion: CURRENT_SERVER_AUTH_SCHEMA_VERSION,
        tokens: doc.tokens.filter((entry) => entry.id !== target.id),
      })
      lastUsedWriteTimestamps.delete(target.id)
      return target
    })
  }

  async ensureBootstrapToken(options: {
    host: string
    serverMode: ServerMode
  }): Promise<BootstrapServerAdminTokenResult> {
    if (options.serverMode !== 'remote' && isLoopbackHost(options.host)) {
      return { created: false }
    }
    if (await this.hasConfiguredAuth()) {
      return { created: false }
    }
    const created = await this.createToken('bootstrap')
    return { created: true, ...created }
  }

  async validateToken(candidate: string | null | undefined): Promise<boolean> {
    const trimmed = candidate?.trim()
    if (!trimmed) return false
    const candidateHash = hashAdminToken(trimmed)
    const envToken = configuredEnvAdminToken(this.env)
    if (envToken && hashesEqual(candidateHash, hashAdminToken(envToken))) {
      return true
    }
    let doc: StoredServerAuthDocument
    try {
      doc = await this.readDocument()
    } catch {
      return false
    }
    const matched = doc.tokens.find((record) => hashesEqual(candidateHash, record.tokenHash))
    if (!matched) return false
    this.touchTokenLastUsed(matched.id)
    return true
  }

  private touchTokenLastUsed(tokenId: string): void {
    const now = Date.now()
    const previous = lastUsedWriteTimestamps.get(tokenId) ?? 0
    if (now - previous < LAST_USED_WRITE_INTERVAL_MS) return
    lastUsedWriteTimestamps.set(tokenId, now)
    const targetPath = this.filePath()
    void enqueueFileMutation(targetPath, async () => {
      try {
        const beforeStat = await fs.stat(targetPath).catch(() => null)
        if (!beforeStat) return
        const doc = await this.readDocument()
        const index = doc.tokens.findIndex((entry) => entry.id === tokenId)
        if (index < 0) return
        const currentStat = await fs.stat(targetPath).catch(() => null)
        if (
          !currentStat ||
          currentStat.mtimeMs !== beforeStat.mtimeMs ||
          currentStat.size !== beforeStat.size
        ) {
          return
        }
        const nextTokens = [...doc.tokens]
        nextTokens[index] = {
          ...nextTokens[index]!,
          lastUsedAt: new Date(now).toISOString(),
        }
        await this.writeDocument({ ...doc, tokens: nextTokens })
      } catch {
        // Best-effort metadata update; never fail an authenticated request.
      }
    })
  }
}

export async function isRemoteDesktopAuthorized(
  req: Request,
  tokenOverride?: string | null,
  env: NodeJS.ProcessEnv = process.env,
): Promise<boolean> {
  const candidate = tokenOverride?.trim() || extractBearerToken(req)
  if (!candidate) return false
  return new ServerAdminAuthService(env).validateToken(candidate)
}
