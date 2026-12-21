import { createHash, randomUUID } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { delimiter, isAbsolute, join } from 'node:path'
import { stripVTControlCharacters } from 'node:util'
import { cleanSessionTitleSource } from '../../utils/sessionTitleText.js'
import { killWindowsProcessTree, type WindowsTaskkillSpawn } from '../../utils/windowsProcessTree.js'
import {
  buildNetworkEnvironment,
  getNetworkProxyFetchOptions,
  loadNetworkSettings,
} from './networkSettings.js'
import { antigravityBrainDir, isSafeAntigravityId } from './antigravityTranscriptAdapter.js'

export const ANTIGRAVITY_PROVIDER_ID = 'antigravity-acp'
export const ANTIGRAVITY_DEFAULT_MODEL = 'agent-default'
export const ANTIGRAVITY_CLIENT_INFO = { name: 'cc-haha', version: '0.8.0' } as const
export const ANTIGRAVITY_CLI_MANIFEST_BASE_URL =
  'https://antigravity-cli-auto-updater-974169037036.us-central1.run.app/manifests'
export const ANTIGRAVITY_CLI_CHANGELOG_URL = 'https://antigravity.google/docs/changelog'

const REQUEST_TIMEOUT = 15_000
const DISCOVERY_EXIT_TIMEOUT_MS = 2_000
const DISCOVERY_KILL_GRACE_MS = 1_000
const VERSION_CMD_TIMEOUT_MS = 5_000
const UPDATE_CHECK_TIMEOUT_MS = 10_000
const UPDATE_CHECK_TTL_MS = 20 * 60_000
const CLI_UPDATE_TIMEOUT_MS = 180_000
const LOGIN_STARTUP_TIMEOUT_MS = 30_000
const LOGIN_COMPLETE_TIMEOUT_MS = 30_000
const LOGIN_FLOW_TTL_MS = 5 * 60_000
const ANTIGRAVITY_OAUTH_CALLBACK_URI = 'https://antigravity.google/oauth-callback'
const SEMVER_RE = /\b(\d+\.\d+\.\d+)\b/
const STRICT_SEMVER_RE = /^\d+\.\d+\.\d+$/
const MAX_FRAME_CHARS = 16 * 1024 * 1024
const MAX_SESSION_TITLE_CHARS = 120
const LOGIN_MESSAGE = 'Antigravity CLI is not signed in. Run `agy acp --login` in a terminal on the server machine, then retry.'
export const ANTIGRAVITY_BYPASS_EXIT_REQUIRES_RESTART =
  'Cannot leave bypassPermissions in-process because the Antigravity session was launched with --dangerously-skip-permissions'

type RpcObject = Record<string, unknown>
type RpcId = string | number

export type AntigravityErrorCode =
  | 'ANTIGRAVITY_NOT_INSTALLED'
  | 'ANTIGRAVITY_LOGIN_REQUIRED'
  | 'ANTIGRAVITY_LOGIN_INVALID_CODE'
  | 'ANTIGRAVITY_LOGIN_FLOW_EXPIRED'
  | 'ANTIGRAVITY_LOGIN_FAILED'
  | 'ANTIGRAVITY_CONNECTION_FAILED'
  | 'ANTIGRAVITY_MODEL_UNAVAILABLE'
  | 'ANTIGRAVITY_UNSUPPORTED'
  | 'ANTIGRAVITY_RESUME_FAILED'
  | 'ANTIGRAVITY_TURN_FAILED'

export class AntigravityError extends Error {
  constructor(readonly code: AntigravityErrorCode, message: string) {
    super(message)
  }
}

export type AntigravityModelInfo = {
  id: string
  name: string
  supportedReasoningEfforts?: string[]
  defaultReasoningEffort?: string
}

export type AntigravityTierInfo = {
  id?: string
  name?: string
}

export type AntigravityAccountInfo = {
  email?: string
  name?: string
  authMethod?: string
  fingerprint?: string
}

export type AntigravityAuthSnapshot = {
  authKey: string
  account?: AntigravityAccountInfo
}

export type AntigravityStatus = {
  id: typeof ANTIGRAVITY_PROVIDER_ID
  kind: 'acp'
  status: 'not_installed' | 'unchecked' | 'ready' | 'login_required' | 'error'
  models: AntigravityModelInfo[]
  currentModelId?: string
  currentEffortLevel?: string
  version?: string
  tier?: AntigravityTierInfo
  account?: AntigravityAccountInfo
}

export type AntigravityUpdateCheckResult = {
  status: 'up_to_date' | 'update_available' | 'not_installed' | 'error'
  currentVersion?: string
  latestVersion?: string
  checkedAt: string
  changelogUrl: string
  error?: string
}

export type AntigravityUpdateResult = {
  ok: boolean
  previousVersion?: string
  currentVersion?: string
  antigravity: AntigravityStatus
  error?: string
}

export type AntigravityLoginStartResult = {
  flowId: string
  authorizationUrl: string
  expiresAt: string
}

export type AntigravitySlashCommand = {
  name: string
  description: string
  argumentHint?: string
}

export type AntigravityInitialContextUsage = {
  used?: number
  size?: number
}

export type AntigravityMcpServerConfig =
  | {
      type: 'http'
      name: string
      url: string
      headers?: Array<{ name: string; value: string }>
    }
  | {
      name: string
      command: string
      args?: string[]
      env?: Array<{ name: string; value: string }>
    }

export type AntigravityAcpMode = 'default' | 'accept-edits' | 'auto' | 'plan'
export type AntigravityCcHahaPermissionMode = 'default' | 'acceptEdits' | 'auto' | 'plan' | 'bypassPermissions'

export type OpenAntigravityAcpOptions = {
  nativeSessionId?: string
  modelId?: string
  effortLevel?: string
  permissionMode?: string
  additionalDirectories?: string[]
  mcpServers?: AntigravityMcpServerConfig[]
  systemPromptAppend?: string
  /** System prompt instructions that depend on injected HTTP MCP servers; omitted when the CLI lacks `mcpCapabilities.http`. */
  httpMcpSystemPromptAppend?: string
  /** Wait for the spawned ACP process tree to exit before rejecting on startup failure (e.g. before removing a newly created worktree cwd). */
  waitForExitOnError?: boolean
}

export function ccHahaPermissionModeToAcpMode(mode: string | undefined): AntigravityAcpMode | undefined {
  switch (mode) {
    case 'default':
      return 'default'
    case 'acceptEdits':
      return 'accept-edits'
    case 'auto':
      return 'auto'
    case 'plan':
      return 'plan'
    default:
      return undefined
  }
}

export function parseAntigravityAcpMode(mode: string | undefined): AntigravityAcpMode | undefined {
  switch (mode) {
    case 'default':
    case 'accept-edits':
    case 'auto':
    case 'plan':
      return mode
    default:
      return undefined
  }
}

export function acpModeToCcHahaPermissionMode(mode: string | undefined): 'default' | 'acceptEdits' | 'auto' | 'plan' | undefined {
  switch (mode) {
    case 'default':
      return 'default'
    case 'accept-edits':
      return 'acceptEdits'
    case 'auto':
      return 'auto'
    case 'plan':
      return 'plan'
    default:
      return undefined
  }
}

export function isAntigravitySupportedPermissionMode(mode: string | undefined): mode is AntigravityCcHahaPermissionMode {
  return mode === 'default' || mode === 'acceptEdits' || mode === 'auto' || mode === 'plan' || mode === 'bypassPermissions'
}

export function acpObject(value: unknown): RpcObject | undefined {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as RpcObject : undefined
}

function executable(env: NodeJS.ProcessEnv = process.env): string | null {
  // 桌面端启动时 PATH 可能不含官方安装器的 ~/.local/bin 或 Windows %LOCALAPPDATA%\agy\bin。
  // 忽略相对路径，避免工作目录中的文件冒充 AGY；优先读 env.HOME/USERPROFILE，避免 Bun 缓存的 homedir 逃出测试沙箱。
  const dirs = (env.PATH ?? '').split(delimiter).filter(isAbsolute)
  const userHome =
    (process.platform === 'win32' ? env.USERPROFILE : env.HOME)?.trim() ||
    env.HOME?.trim() ||
    homedir()
  dirs.push(join(userHome, '.local', 'bin'))
  if (process.platform === 'win32' && env.LOCALAPPDATA) {
    dirs.push(join(env.LOCALAPPDATA, 'agy', 'bin'))
  }
  return Bun.which('agy', { PATH: dirs.join(delimiter) })
}

export function antigravityEnvironment(cwd: string, env: NodeJS.ProcessEnv = process.env): Record<string, string> {
  // 保留系统身份、CLI 配置位置及官方 ADC/自动压缩环境变量，不向外部 Agent 传入本应用的密钥或运行时配置。
  const allowed = /^(HOME|USER|LOGNAME|SHELL|PATH|TMPDIR|TMP|TEMP|LANG|LANGUAGE|LC_\w+|TERM|DISPLAY|WAYLAND_DISPLAY|DBUS_SESSION_BUS_ADDRESS|XDG_(CONFIG|DATA|STATE|CACHE|RUNTIME)_HOME|XDG_RUNTIME_DIR|USERPROFILE|HOMEDRIVE|HOMEPATH|LOCALAPPDATA|APPDATA|SYSTEMROOT|WINDIR|COMSPEC|PATHEXT|PROGRAMFILES(?:\(X86\))?|PROGRAMDATA|HTTPS?_PROXY|ALL_PROXY|NO_PROXY|SSL_CERT_(FILE|DIR)|GEMINI_HOME|SSH_CONNECTION|AGY_ADC_AUTH|GOOGLE_APPLICATION_CREDENTIALS|GOOGLE_CLOUD_PROJECT|GOOGLE_CLOUD_LOCATION|AGY_CLI_AUTO_COMPACT_OVERRIDE)$/i
  return {
    ...Object.fromEntries(Object.entries(env).filter(([key, value]) => allowed.test(key) && typeof value === 'string')) as Record<string, string>,
    PWD: cwd,
  }
}

type PendingRpc = {
  resolve(value: RpcObject): void
  reject(error: Error): void
  timer?: ReturnType<typeof setTimeout>
}

function connectionError(message = 'Lost the connection to Antigravity CLI. Check that `agy acp` runs on the server machine, then retry.'): AntigravityError {
  return new AntigravityError('ANTIGRAVITY_CONNECTION_FAILED', message)
}

function rpcError(value: unknown): AntigravityError {
  const error = acpObject(value)
  const text = typeof error?.message === 'string' ? error.message : ''
  if (error?.code === -32000 || (error?.code === -32603 && text.startsWith('No browser is available here'))) {
    return new AntigravityError('ANTIGRAVITY_LOGIN_REQUIRED', LOGIN_MESSAGE)
  }
  if (error?.code === -32002) {
    return new AntigravityError('ANTIGRAVITY_RESUME_FAILED', 'This Antigravity session no longer exists. Start a new chat to continue.')
  }
  if (/prepaid balance is insufficient|prepaid wallet is empty/i.test(text)) {
    return new AntigravityError('ANTIGRAVITY_TURN_FAILED', "Your organization's prepaid balance is insufficient. Contact your administrator to add funds.")
  }
  if (/exhausted your quota/i.test(text)) {
    return new AntigravityError('ANTIGRAVITY_TURN_FAILED', 'Antigravity model quota is exhausted. Try another model or wait for quota refresh.')
  }
  // AGY errors can contain account URLs or command output. Do not expose raw RPC errors.
  return connectionError(typeof error?.code === 'number' ? `Antigravity CLI rejected an ACP request (RPC ${error.code}).` : undefined)
}

class AntigravityRpc {
  readonly proc: Bun.Subprocess<'pipe', 'pipe', 'ignore'>
  readonly drained: Promise<void>
  private nextId = 0
  private pending = new Map<number, PendingRpc>()
  private failed?: Error
  onMessage?: (method: string, params: RpcObject, id?: RpcId) => void

  constructor(
    private readonly binary: string,
    args: string[],
    cwd: string,
    env: NodeJS.ProcessEnv,
    private readonly epoch: number = statusEpoch,
    private readonly authKey: string = readLocalAntigravityAuthSnapshot(env).authKey,
  ) {
    try {
      this.proc = Bun.spawn([binary, ...args], {
        cwd,
        env: antigravityEnvironment(cwd, env),
        stdin: 'pipe',
        stdout: 'pipe',
        stderr: 'ignore',
        windowsHide: true,
      })
    } catch {
      throw connectionError('Could not launch Antigravity CLI. Check that `agy acp` runs on the server machine.')
    }
    this.drained = this.read()
  }

  private async read(): Promise<void> {
    const reader = this.proc.stdout.getReader()
    const decoder = new TextDecoder()
    let buffer = ''
    try {
      while (true) {
        const { done, value } = await reader.read()
        if (done) break
        buffer += decoder.decode(value, { stream: true })
        let newline: number
        while ((newline = buffer.indexOf('\n')) >= 0) {
          if (newline > MAX_FRAME_CHARS) throw connectionError('Antigravity sent an oversized ACP frame.')
          const line = buffer.slice(0, newline).trim()
          buffer = buffer.slice(newline + 1)
          if (line) this.receive(line)
          if (this.failed) return
        }
        if (buffer.length > MAX_FRAME_CHARS) throw connectionError('Antigravity sent an oversized ACP frame.')
      }
      const lastLine = (buffer + decoder.decode()).trim()
      if (lastLine) this.receive(lastLine)
      this.fail(connectionError())
    } catch (error) {
      this.fail(error instanceof AntigravityError ? error : connectionError())
      this.proc.kill()
    } finally {
      reader.releaseLock()
    }
  }

  private receive(line: string): void {
    if (line.startsWith('Open the following link to authenticate the ACP server:')) {
      this.requireLogin(new AntigravityError('ANTIGRAVITY_LOGIN_REQUIRED', LOGIN_MESSAGE))
      this.proc.kill()
      return
    }
    let frame: RpcObject | undefined
    try { frame = acpObject(JSON.parse(line)) } catch { return }
    if (frame?.jsonrpc !== '2.0') return
    const id = typeof frame.id === 'number' || typeof frame.id === 'string' ? frame.id : undefined
    if (typeof frame.method === 'string') {
      const params = acpObject(frame.params)
      if (this.onMessage && params) this.onMessage(frame.method, params, id)
      else if (id !== undefined) this.reply(id, undefined, -32601)
    } else if (typeof id === 'number') {
      const waiter = this.pending.get(id)
      if (!waiter) return
      this.pending.delete(id)
      clearTimeout(waiter.timer)
      if ('error' in frame) {
        const error = rpcError(frame.error)
        if (error.code === 'ANTIGRAVITY_LOGIN_REQUIRED') this.requireLogin(error)
        waiter.reject(error)
      } else {
        waiter.resolve(acpObject(frame.result) ?? {})
      }
    }
  }

  private requireLogin(error: AntigravityError): void {
    if (this.epoch === statusEpoch) {
      lastStatus = { binary: this.binary, authKey: this.authKey, report: report('login_required') }
    }
    this.fail(error)
  }

  private fail(error: Error): void {
    this.failed ??= error
    for (const waiter of this.pending.values()) {
      clearTimeout(waiter.timer)
      waiter.reject(this.failed)
    }
    this.pending.clear()
  }

  private send(frame: RpcObject): boolean {
    if (this.failed || this.proc.exitCode !== null) return false
    try {
      this.proc.stdin.write(JSON.stringify({ jsonrpc: '2.0', ...frame }) + '\n')
      void Promise.resolve(this.proc.stdin.flush()).catch(() => this.fail(connectionError()))
      return true
    } catch {
      this.fail(connectionError())
      return false
    }
  }

  request(method: string, params: RpcObject, timeout = REQUEST_TIMEOUT): Promise<RpcObject> {
    if (this.failed) return Promise.reject(this.failed)
    const id = ++this.nextId
    return new Promise((resolve, reject) => {
      const timer = timeout > 0 ? setTimeout(() => {
        this.pending.delete(id)
        reject(connectionError(`Antigravity did not respond to ${method}.`))
      }, timeout) : undefined
      this.pending.set(id, { resolve, reject, timer })
      if (!this.send({ id, method, params })) this.fail(connectionError())
    })
  }

  notify(method: string, params: RpcObject): boolean {
    return this.send({ method, params })
  }

  reply(id: RpcId, result?: RpcObject, errorCode?: number): boolean {
    return this.send({
      id,
      ...(errorCode
        ? { error: { code: errorCode, message: errorCode === -32602 ? 'Invalid ACP params' : 'Unsupported ACP request' } }
        : { result }),
    })
  }

  get isOpen(): boolean { return !this.failed && this.proc.exitCode === null }

  end(): void { this.fail(connectionError()) }

  close(signal?: NodeJS.Signals): void {
    this.end()
    if (this.proc.exitCode === null) this.proc.kill(signal)
  }
}

export function configOption(result: RpcObject, category: string): RpcObject | undefined {
  return Array.isArray(result.configOptions)
    ? result.configOptions.map(acpObject).find(option => option?.type === 'select' && (option.category === category || option.id === category))
    : undefined
}

function selectOptionEntries(value: unknown): Array<{ id: string; name: string }> {
  if (!Array.isArray(value)) return []
  return value.flatMap((entry: unknown) => {
    const option = acpObject(entry)
    if (typeof option?.value === 'string' && typeof option.name === 'string') return [{ id: option.value, name: option.name }]
    return Array.isArray(option?.options) ? option.options.flatMap((item: unknown) => {
      const child = acpObject(item)
      return typeof child?.value === 'string' && typeof child.name === 'string' ? [{ id: child.value, name: child.name }] : []
    }) : []
  })
}

export function parseAntigravitySessionTitle(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  const clean = cleanSessionTitleSource(value)
  if (!clean) return undefined
  return clean.length > MAX_SESSION_TITLE_CHARS
    ? `${clean.slice(0, MAX_SESSION_TITLE_CHARS - 1)}\u2026`
    : clean
}

export function parseAvailableCommands(value: unknown): AntigravitySlashCommand[] {
  if (!Array.isArray(value)) return []
  const commands: AntigravitySlashCommand[] = []
  for (const item of value) {
    const entry = acpObject(item)
    const rawName = typeof entry?.name === 'string' ? entry.name.trim() : ''
    if (!rawName) continue
    const name = rawName.startsWith('/') ? rawName.slice(1) : rawName
    if (!name) continue
    const description = typeof entry?.description === 'string' ? entry.description : ''
    const inputObj = acpObject(entry?.input)
    const argumentHint = typeof inputObj?.hint === 'string' && inputObj.hint.trim()
      ? inputObj.hint.trim()
      : typeof entry?.argumentHint === 'string' && entry.argumentHint.trim()
        ? entry.argumentHint.trim()
        : undefined
    commands.push({ name, description, ...(argumentHint ? { argumentHint } : {}) })
  }
  return commands
}

function parseTier(result: RpcObject): AntigravityTierInfo | undefined {
  const direct = acpObject(result.tier)
  const metaTier = acpObject(acpObject(acpObject(result._meta)?.antigravity)?.tier)
  const raw = direct ?? metaTier
  if (!raw) return undefined
  const id = typeof raw.id === 'string' && raw.id.trim() ? raw.id.trim() : undefined
  const name = typeof raw.name === 'string' && raw.name.trim() ? raw.name.trim() : undefined
  if (!id && !name) return undefined
  return { ...(id ? { id } : {}), ...(name ? { name } : {}) }
}

const MAX_ACCOUNT_EMAIL_CHARS = 320
const MAX_ACCOUNT_FIELD_CHARS = 128
const MAX_LOCAL_AUTH_FILE_BYTES = 64 * 1024

function sha256Hex(value: string): string {
  return createHash('sha256').update(value).digest('hex')
}

function shortFingerprint(value: string): string {
  return sha256Hex(value).slice(0, 8)
}

function isTruthyEnvFlag(value: string | undefined): boolean {
  if (!value) return false
  const normalized = value.trim().toLowerCase()
  return normalized !== '' && normalized !== '0' && normalized !== 'false' && normalized !== 'no' && normalized !== 'off'
}

function normalizeAccountEmail(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  const trimmed = value.trim()
  if (!trimmed || trimmed.length > MAX_ACCOUNT_EMAIL_CHARS || /\s/.test(trimmed) || !trimmed.includes('@')) {
    return undefined
  }
  return trimmed
}

function normalizeAccountField(value: unknown, maxChars = MAX_ACCOUNT_FIELD_CHARS): string | undefined {
  if (typeof value !== 'string') return undefined
  const trimmed = value.trim()
  if (!trimmed || trimmed.length > maxChars) return undefined
  return trimmed
}

export function resolveAntigravityAppDataDir(env: NodeJS.ProcessEnv = process.env): string {
  const configured = env.CC_HAHA_ANTIGRAVITY_APP_DATA_DIR?.trim()
  if (configured) return configured
  const home = env.HOME?.trim() || env.USERPROFILE?.trim() || homedir()
  return join(home, '.gemini', 'antigravity-cli')
}

/**
 * Strictly read-only inspection of the local Antigravity CLI credential state.
 * Extracts only non-secret identity metadata (`email`, `authMethod`, short hash
 * `fingerprint`) and a stable `authKey` that ignores routine OAuth access-token
 * refreshes for the same account.
 */
export function readLocalAntigravityAuthSnapshot(
  env: NodeJS.ProcessEnv = process.env,
): AntigravityAuthSnapshot {
  if (isTruthyEnvFlag(env.AGY_ADC_AUTH)) {
    const credsPath = env.GOOGLE_APPLICATION_CREDENTIALS?.trim() ?? ''
    const project = env.GOOGLE_CLOUD_PROJECT?.trim() ?? ''
    const location = env.GOOGLE_CLOUD_LOCATION?.trim() ?? ''
    let clientEmail: string | undefined
    if (credsPath) {
      try {
        const raw = readFileSync(credsPath, 'utf8')
        if (raw.length <= MAX_LOCAL_AUTH_FILE_BYTES) {
          const parsed = acpObject(JSON.parse(raw))
          clientEmail = normalizeAccountEmail(parsed?.client_email)
        }
      } catch {
        // ADC credentials file may be missing, unreadable, or metadata-server backed.
      }
    }
    const material = ['adc', credsPath, project, location, clientEmail?.toLowerCase() ?? ''].join('\0')
    return {
      authKey: `adc:${sha256Hex(material)}`,
      account: {
        ...(clientEmail ? { email: clientEmail } : {}),
        authMethod: 'adc',
        fingerprint: shortFingerprint(clientEmail?.toLowerCase() || material),
      },
    }
  }

  const tokenPath = join(resolveAntigravityAppDataDir(env), 'antigravity-oauth-token')
  let raw: string
  try {
    raw = readFileSync(tokenPath, 'utf8')
  } catch {
    return { authKey: 'none' }
  }
  if (!raw || raw.length > MAX_LOCAL_AUTH_FILE_BYTES) {
    return { authKey: 'none' }
  }

  let parsed: RpcObject | undefined
  try {
    parsed = acpObject(JSON.parse(raw))
  } catch {
    return { authKey: 'none' }
  }
  if (!parsed) return { authKey: 'none' }

  const email = normalizeAccountEmail(parsed.id_token_email)
  const authMethod = normalizeAccountField(parsed.auth_method, 64)
  const writerId = normalizeAccountField(parsed.writer_id, 256)
  const tokenObj = acpObject(parsed.token)
  const refreshToken = typeof tokenObj?.refresh_token === 'string' && tokenObj.refresh_token.trim()
    ? tokenObj.refresh_token.trim()
    : undefined
  const accessToken = typeof tokenObj?.access_token === 'string' && tokenObj.access_token.trim()
    ? tokenObj.access_token.trim()
    : undefined

  let authKey: string
  if (refreshToken) {
    // Key on auth_method + email + refresh_token so routine access_token / expiry / writer_id
    // refreshes for the same account keep the same authKey while account switches or re-logins change it.
    authKey = `oauth:${sha256Hex(['refresh', authMethod ?? '', (email ?? '').toLowerCase(), refreshToken].join('\0'))}`
  } else if (email) {
    authKey = `oauth-email:${sha256Hex(['email', authMethod ?? '', email.toLowerCase()].join('\0'))}`
  } else if (accessToken) {
    authKey = `oauth-access:${sha256Hex(['access', authMethod ?? '', accessToken].join('\0'))}`
  } else if (writerId) {
    authKey = `oauth-writer:${sha256Hex(['writer', authMethod ?? '', writerId].join('\0'))}`
  } else {
    return { authKey: 'none' }
  }

  const fingerprintSeed = email ? email.toLowerCase() : (refreshToken ?? accessToken ?? writerId)!
  return {
    authKey,
    account: {
      ...(email ? { email } : {}),
      ...(authMethod ? { authMethod } : {}),
      fingerprint: shortFingerprint(fingerprintSeed),
    },
  }
}

function parseAccount(result: RpcObject): AntigravityAccountInfo | undefined {
  const agyMeta = acpObject(acpObject(result._meta)?.antigravity)
  const raw = acpObject(result.account) ?? acpObject(agyMeta?.account) ?? acpObject(agyMeta?.user)
  if (!raw) return undefined
  const email = normalizeAccountEmail(raw.email)
  const name = normalizeAccountField(raw.name ?? raw.displayName)
  const authMethod = normalizeAccountField(raw.authMethod ?? raw.auth_method, 64)
  const fingerprint = normalizeAccountField(raw.fingerprint, 32)
    ?? (email ? shortFingerprint(email.toLowerCase()) : undefined)
  if (!email && !name && !authMethod && !fingerprint) return undefined
  return {
    ...(email ? { email } : {}),
    ...(name ? { name } : {}),
    ...(authMethod ? { authMethod } : {}),
    ...(fingerprint ? { fingerprint } : {}),
  }
}

function mergeAntigravityAccount(
  acpAccount?: AntigravityAccountInfo,
  localAccount?: AntigravityAccountInfo,
): AntigravityAccountInfo | undefined {
  if (!acpAccount && !localAccount) return undefined
  const email = acpAccount?.email ?? localAccount?.email
  const name = acpAccount?.name ?? localAccount?.name
  const authMethod = acpAccount?.authMethod ?? localAccount?.authMethod
  const fingerprint = acpAccount?.fingerprint
    ?? localAccount?.fingerprint
    ?? (email ? shortFingerprint(email.toLowerCase()) : undefined)
  if (!email && !name && !authMethod && !fingerprint) return undefined
  return {
    ...(email ? { email } : {}),
    ...(name ? { name } : {}),
    ...(authMethod ? { authMethod } : {}),
    ...(fingerprint ? { fingerprint } : {}),
  }
}

export function formatAntigravityAccountLabel(account?: AntigravityAccountInfo): string | undefined {
  if (!account) return undefined
  if (account.email?.trim()) return account.email.trim()
  if (account.name?.trim()) return account.name.trim()
  if (account.authMethod === 'adc') return 'ADC'
  if (account.fingerprint?.trim()) return `#${account.fingerprint.trim()}`
  return undefined
}

function sameAntigravityAccount(a?: AntigravityAccountInfo, b?: AntigravityAccountInfo): boolean {
  return (
    (a?.email ?? undefined) === (b?.email ?? undefined) &&
    (a?.name ?? undefined) === (b?.name ?? undefined) &&
    (a?.authMethod ?? undefined) === (b?.authMethod ?? undefined) &&
    (a?.fingerprint ?? undefined) === (b?.fingerprint ?? undefined)
  )
}

let lastStatus: { binary: string; authKey: string; report: AntigravityStatus } | undefined
let lastDiscoveredCommands: { binary: string; commands: AntigravitySlashCommand[] } | undefined
let pendingDiscovery: Promise<AntigravityStatus> | undefined
let pendingDiscoveryEpoch = -1
let statusEpoch = 0
let authEpoch = 0
let lastUpdateCheck: { binary: string; cachedAt: number; result: AntigravityUpdateCheckResult } | undefined
let pendingUpdateCheck: Promise<AntigravityUpdateCheckResult> | undefined
let pendingCliUpdate: Promise<AntigravityUpdateResult> | undefined
let loginFlowGeneration = 0

export function getAntigravityAuthEpoch(): number {
  return authEpoch
}

function invalidateAntigravityStatusCache(): void {
  statusEpoch += 1
  lastStatus = undefined
  lastDiscoveredCommands = undefined
  pendingDiscovery = undefined
  pendingDiscoveryEpoch = -1
}

type ActiveAntigravityLoginFlow = {
  flowId: string
  binary: string
  cwd: string
  authorizationUrl: string
  state: string
  expiresAtMs: number
  expiresAt: string
  proc: Bun.Subprocess<'pipe', 'pipe', 'pipe'>
  completing: boolean
  outputTail: string
  stderrTail: string
  drained: Promise<unknown>
  timer: ReturnType<typeof setTimeout>
  disposed: boolean
}

let activeLoginFlow: ActiveAntigravityLoginFlow | undefined

function disposeActiveLoginFlow(flow: ActiveAntigravityLoginFlow | undefined): void {
  if (!flow || flow.disposed) return
  flow.disposed = true
  clearTimeout(flow.timer)
  if (activeLoginFlow === flow) activeLoginFlow = undefined
  if (flow.proc.exitCode === null) {
    try { flow.proc.kill() } catch { /* process already exited */ }
  }
  void waitForSubprocessExit(flow.proc)
    .catch(() => {})
    .finally(() => {
      void rm(flow.cwd, { recursive: true, force: true }).catch(() => {})
    })
}

function report(status: AntigravityStatus['status'], extra?: Partial<AntigravityStatus>): AntigravityStatus {
  return { id: ANTIGRAVITY_PROVIDER_ID, kind: 'acp', status, models: [], ...extra }
}

export function getAntigravityStatus(): AntigravityStatus {
  const binary = executable()
  if (!binary) return report('not_installed')
  const auth = readLocalAntigravityAuthSnapshot()
  if (lastStatus?.binary === binary) {
    if (lastStatus.authKey === auth.authKey) {
      return lastStatus.report
    }
    invalidateAntigravityStatusCache()
  }
  return report('unchecked', auth.account ? { account: auth.account } : undefined)
}

export function getAntigravityDiscoveredCommands(): AntigravitySlashCommand[] {
  const binary = executable()
  if (!binary || lastDiscoveredCommands?.binary !== binary) return []
  return lastDiscoveredCommands.commands
}

export function resetAntigravityStatusForTests(): void {
  invalidateAntigravityStatusCache()
  authEpoch = 0
  lastUpdateCheck = undefined
  pendingUpdateCheck = undefined
  pendingCliUpdate = undefined
  loginFlowGeneration += 1
  disposeActiveLoginFlow(activeLoginFlow)
}

type AntigravityAcpInitState = {
  sessionId: string
  modelId: string | undefined
  effortLevel: string | undefined
  permissionMode: AntigravityCcHahaPermissionMode
  /** Raw ACP `mode` configOption `currentValue` reported by `agy acp` (preserved even if unrecognized). */
  acpMode?: string
  launchedWithBypassPermissions: boolean
  supportsImages: boolean
  supportsHttpMcp: boolean
  supportsSystemPromptAppend: boolean
  supportsSessionClose: boolean
  supportsNativeFork: boolean
  version?: string
  tier?: AntigravityTierInfo
  account?: AntigravityAccountInfo
  authKey: string
  authEpoch: number
  modelConfigId?: string
  effortConfigId?: string
  modeConfigId?: string
  availableModels: AntigravityModelInfo[]
  availableEfforts: string[]
  availableModes: string[]
  initialAvailableCommands: AntigravitySlashCommand[]
  initialContextUsage?: AntigravityInitialContextUsage
  initialSessionTitle?: string
}

export class AntigravityAcp {
  modelId: string | undefined
  effortLevel: string | undefined
  permissionMode: AntigravityCcHahaPermissionMode
  readonly sessionId: string
  readonly launchedWithBypassPermissions: boolean
  readonly supportsImages: boolean
  readonly supportsHttpMcp: boolean
  readonly supportsSystemPromptAppend: boolean
  readonly supportsSessionClose: boolean
  /** Reserved capability flag for future native ACP `session/fork` support. */
  readonly supportsNativeFork: boolean
  readonly version?: string
  readonly tier?: AntigravityTierInfo
  readonly account?: AntigravityAccountInfo
  readonly authKey: string
  readonly authEpoch: number
  initialAvailableCommands: AntigravitySlashCommand[]
  initialContextUsage?: AntigravityInitialContextUsage
  initialSessionTitle?: string
  availableEfforts: string[]
  private modelConfigId?: string
  private effortConfigId?: string
  private modeConfigId?: string
  private acpMode?: string
  private pendingVirtualBypass = false
  private availableModels: AntigravityModelInfo[]
  private availableModes: string[]

  constructor(
    private readonly rpc: AntigravityRpc,
    state: AntigravityAcpInitState,
  ) {
    this.sessionId = state.sessionId
    this.modelId = state.modelId
    this.effortLevel = state.effortLevel
    this.permissionMode = state.permissionMode
    this.acpMode = state.acpMode !== undefined
      ? state.acpMode
      : state.modeConfigId
        ? ccHahaPermissionModeToAcpMode(state.permissionMode)
        : undefined
    this.launchedWithBypassPermissions = state.launchedWithBypassPermissions
    this.supportsImages = state.supportsImages
    this.supportsHttpMcp = state.supportsHttpMcp
    this.supportsSystemPromptAppend = state.supportsSystemPromptAppend
    this.supportsSessionClose = state.supportsSessionClose
    this.supportsNativeFork = state.supportsNativeFork
    this.version = state.version
    this.tier = state.tier
    this.account = state.account
    this.authKey = state.authKey
    this.authEpoch = state.authEpoch
    this.modelConfigId = state.modelConfigId
    this.effortConfigId = state.effortConfigId
    this.modeConfigId = state.modeConfigId
    this.availableModels = state.availableModels
    this.availableEfforts = state.availableEfforts
    this.availableModes = state.availableModes
    this.initialAvailableCommands = state.initialAvailableCommands
    this.initialContextUsage = state.initialContextUsage
    this.initialSessionTitle = state.initialSessionTitle
  }

  get proc() { return this.rpc.proc }
  get drained() { return this.rpc.drained }
  get isOpen() { return this.rpc.isOpen }
  get hasEffortConfig() { return Boolean(this.effortConfigId) }
  get advertisedModels(): readonly AntigravityModelInfo[] { return this.availableModels }
  set onMessage(handler: AntigravityRpc['onMessage']) { this.rpc.onMessage = handler }
  prompt(prompt: unknown[]) { return this.rpc.request('session/prompt', { sessionId: this.sessionId, prompt }, 0) }
  cancel() { return this.rpc.notify('session/cancel', { sessionId: this.sessionId }) }
  reply(id: RpcId, result?: RpcObject, errorCode?: number) { return this.rpc.reply(id, result, errorCode) }
  end() { this.rpc.end() }
  close(signal?: NodeJS.Signals) { this.rpc.close(signal) }

  async closeSession(timeoutMs = 1_500): Promise<void> {
    if (!this.supportsSessionClose || !this.isOpen) return
    try {
      await this.rpc.request('session/close', { sessionId: this.sessionId }, timeoutMs)
    } catch {
      // Best-effort cleanup before terminating the ACP subprocess.
    }
  }

  syncConfigOptionsFromResponse(response: RpcObject): void {
    const hasConfigOptions = Array.isArray(response.configOptions)
    const model = configOption(response, 'model')
    if (typeof model?.id === 'string') this.modelConfigId = model.id
    if (typeof model?.currentValue === 'string') this.modelId = model.currentValue
    const effort = configOption(response, 'thought_level')
    if (effort) {
      this.effortConfigId = typeof effort.id === 'string' ? effort.id : undefined
      this.effortLevel = typeof effort.currentValue === 'string' ? effort.currentValue : undefined
      this.availableEfforts = selectOptionEntries(effort.options).map(o => o.id)
    } else if (hasConfigOptions) {
      this.effortConfigId = undefined
      this.effortLevel = undefined
      this.availableEfforts = []
    }
    const prevById = new Map(this.availableModels.map(entry => [entry.id, entry]))
    const modelChoices = selectOptionEntries(model?.options)
    if (modelChoices.length > 0) {
      this.availableModels = modelChoices.map(entry => {
        if (entry.id === this.modelId) {
          return {
            ...entry,
            supportedReasoningEfforts: [...this.availableEfforts],
            ...(this.effortLevel ? { defaultReasoningEffort: this.effortLevel } : {}),
          }
        }
        const prev = prevById.get(entry.id)
        return {
          ...entry,
          ...(prev?.supportedReasoningEfforts !== undefined
            ? { supportedReasoningEfforts: [...prev.supportedReasoningEfforts] }
            : {}),
          ...(prev?.defaultReasoningEffort ? { defaultReasoningEffort: prev.defaultReasoningEffort } : {}),
        }
      })
    }
    const mode = configOption(response, 'mode')
    if (typeof mode?.id === 'string') this.modeConfigId = mode.id
    const modeChoices = selectOptionEntries(mode?.options).map(o => o.id)
    if (modeChoices.length > 0) this.availableModes = modeChoices
    if (typeof mode?.currentValue === 'string') {
      this.applyObservedAcpMode(mode.currentValue)
    }
  }

  /**
   * Reconciles an ACP `mode` update from `agy acp` against our effective
   * cc-haha `permissionMode`.
   *
   * Virtual Turbo (`bypassPermissions` overlaid on ACP `default`) keeps the
   * subprocess alive across Turbo <-> non-Turbo transitions:
   * - `default` updates while entering/holding virtual Turbo are expected
   *   echoes (including model/effort `config_option_update` frames) and must
   *   not downgrade `permissionMode` back to `default`.
   * - Non-`default` updates (such as the agent entering `plan` via `/plan`)
   *   are explicit mode transitions and are mirrored to `permissionMode`.
   */
  applyObservedAcpMode(modeValue: string | undefined): AntigravityCcHahaPermissionMode | undefined {
    if (typeof modeValue !== 'string' || !modeValue) return undefined
    // Preserve raw ACP mode string even when unrecognized so future switches
    // to 'default' or virtual Turbo never falsely short-circuit.
    this.acpMode = modeValue
    const nextAcpMode = parseAntigravityAcpMode(modeValue)
    if (!nextAcpMode) return undefined
    if (this.launchedWithBypassPermissions) return undefined
    if (this.pendingVirtualBypass && nextAcpMode === 'default') return undefined
    if (this.permissionMode === 'bypassPermissions' && nextAcpMode === 'default') return undefined
    const mapped = acpModeToCcHahaPermissionMode(nextAcpMode)
    if (!mapped) return undefined
    const changed = this.permissionMode !== mapped
    this.permissionMode = mapped
    return changed ? mapped : undefined
  }

  /**
   * Probes each advertised model's `thought_level` options via local in-memory
   * `session/set_config_option` calls (only used during short-lived discovery).
   */
  async probeAllModelEfforts(): Promise<AntigravityModelInfo[]> {
    if (!this.modelConfigId || this.availableModels.length <= 1) {
      return this.availableModels
    }
    const probed: AntigravityModelInfo[] = []
    const initialModelId = this.modelId
    for (const entry of this.availableModels) {
      if (entry.id === initialModelId) {
        probed.push({
          id: entry.id,
          name: entry.name,
          supportedReasoningEfforts: [...this.availableEfforts],
          ...(this.effortLevel ? { defaultReasoningEffort: this.effortLevel } : {}),
        })
        continue
      }
      try {
        const selection = await this.rpc.request('session/set_config_option', {
          sessionId: this.sessionId,
          configId: this.modelConfigId,
          value: entry.id,
        })
        const effortOpt = configOption(selection, 'thought_level')
        const efforts = selectOptionEntries(effortOpt?.options).map(o => o.id)
        const defaultEffort = typeof effortOpt?.currentValue === 'string' ? effortOpt.currentValue : undefined
        probed.push({
          id: entry.id,
          name: entry.name,
          supportedReasoningEfforts: efforts,
          ...(defaultEffort ? { defaultReasoningEffort: defaultEffort } : {}),
        })
      } catch {
        probed.push(entry)
      }
    }
    this.availableModels = probed
    return probed
  }

  async setModel(modelId: string): Promise<void> {
    if (modelId === ANTIGRAVITY_DEFAULT_MODEL || modelId === this.modelId) return
    if (!this.modelConfigId || (this.availableModels.length > 0 && !this.availableModels.some(option => option.id === modelId))) {
      throw new AntigravityError('ANTIGRAVITY_MODEL_UNAVAILABLE', 'The selected model is not available to Antigravity. Refresh its models or choose the CLI default.')
    }
    const selection = await this.rpc.request('session/set_config_option', {
      sessionId: this.sessionId,
      configId: this.modelConfigId,
      value: modelId,
    })
    if (configOption(selection, 'model')?.currentValue !== modelId) {
      throw new AntigravityError('ANTIGRAVITY_MODEL_UNAVAILABLE', 'Antigravity did not confirm the selected model. Refresh its models and try again.')
    }
    this.syncConfigOptionsFromResponse(selection)
  }

  async setEffortLevel(effortLevel: string): Promise<void> {
    if (!effortLevel || effortLevel === this.effortLevel) return
    if (!this.effortConfigId) {
      throw new AntigravityError('ANTIGRAVITY_UNSUPPORTED', 'This Antigravity CLI does not expose thought_level configuration.')
    }
    if (this.availableEfforts.length > 0 && !this.availableEfforts.includes(effortLevel)) {
      throw new AntigravityError('ANTIGRAVITY_UNSUPPORTED', `Reasoning effort "${effortLevel}" is not available for the selected Antigravity model.`)
    }
    const selection = await this.rpc.request('session/set_config_option', {
      sessionId: this.sessionId,
      configId: this.effortConfigId,
      value: effortLevel,
    })
    const confirmed = configOption(selection, 'thought_level')?.currentValue
    if (confirmed !== effortLevel) {
      throw new AntigravityError('ANTIGRAVITY_UNSUPPORTED', 'Antigravity did not confirm the selected thinking level.')
    }
    this.syncConfigOptionsFromResponse(selection)
  }

  async setPermissionMode(mode: string): Promise<void> {
    if (mode === 'bypassPermissions') {
      if (this.launchedWithBypassPermissions) {
        this.permissionMode = 'bypassPermissions'
        return
      }
      if (this.permissionMode === 'bypassPermissions' && this.acpMode === 'default') {
        return
      }
      // Virtual Turbo rides on ACP `default` with host-side `allow_once`
      // approval (`antigravityConversation.ts`), avoiding a full `agy acp`
      // subprocess restart when entering or leaving Turbo.
      this.pendingVirtualBypass = true
      try {
        if (this.modeConfigId && this.acpMode !== 'default') {
          const selection = await this.rpc.request('session/set_config_option', {
            sessionId: this.sessionId,
            configId: this.modeConfigId,
            value: 'default',
          })
          const confirmed = configOption(selection, 'mode')?.currentValue
          if (confirmed !== 'default') {
            throw connectionError(`Antigravity did not confirm permission mode "${mode}".`)
          }
          this.syncConfigOptionsFromResponse(selection)
          this.acpMode = 'default'
        }
        this.permissionMode = 'bypassPermissions'
      } finally {
        this.pendingVirtualBypass = false
      }
      return
    }
    const acpMode = ccHahaPermissionModeToAcpMode(mode)
    if (!acpMode) {
      throw new AntigravityError('ANTIGRAVITY_UNSUPPORTED', `Permission mode "${mode}" is not supported by Antigravity.`)
    }
    if (this.launchedWithBypassPermissions) {
      throw new Error(ANTIGRAVITY_BYPASS_EXIT_REQUIRES_RESTART)
    }
    if (!this.modeConfigId) {
      if (acpMode === 'default') {
        this.acpMode = 'default'
        this.permissionMode = 'default'
        return
      }
      throw new AntigravityError('ANTIGRAVITY_UNSUPPORTED', 'This Antigravity CLI does not support changing permission modes.')
    }
    if (this.availableModes.length > 0 && !this.availableModes.includes(acpMode)) {
      throw new AntigravityError('ANTIGRAVITY_UNSUPPORTED', `Permission mode "${mode}" is not supported by this Antigravity CLI.`)
    }
    if (this.acpMode === acpMode) {
      this.permissionMode = mode as AntigravityCcHahaPermissionMode
      return
    }
    const selection = await this.rpc.request('session/set_config_option', {
      sessionId: this.sessionId,
      configId: this.modeConfigId,
      value: acpMode,
    })
    const confirmed = configOption(selection, 'mode')?.currentValue
    if (confirmed !== acpMode) {
      throw connectionError(`Antigravity did not confirm permission mode "${mode}".`)
    }
    this.acpMode = acpMode
    this.permissionMode = mode as AntigravityCcHahaPermissionMode
    this.syncConfigOptionsFromResponse(selection)
  }
}

export async function openAntigravityAcp(
  cwd: string,
  options: OpenAntigravityAcpOptions = {},
): Promise<AntigravityAcp> {
  const {
    nativeSessionId,
    modelId = ANTIGRAVITY_DEFAULT_MODEL,
    effortLevel,
    permissionMode = 'default',
    additionalDirectories = [],
    mcpServers = [],
    systemPromptAppend,
    httpMcpSystemPromptAppend,
    waitForExitOnError = false,
  } = options

  const epoch = statusEpoch
  const sessionAuthEpoch = authEpoch
  const authSnapshot = readLocalAntigravityAuthSnapshot()
  const binary = executable()
  if (!binary) {
    throw new AntigravityError('ANTIGRAVITY_NOT_INSTALLED', 'Install Antigravity CLI so `agy` is available on the server machine.')
  }
  if (!isAntigravitySupportedPermissionMode(permissionMode)) {
    throw new AntigravityError('ANTIGRAVITY_UNSUPPORTED', `Permission mode "${permissionMode}" is not supported by Antigravity.`)
  }
  let networkEnv: Record<string, string>
  try {
    // 复用系统或手动网络代理；这不改变 AGY 的官方 API 端点或认证。
    networkEnv = buildNetworkEnvironment(await loadNetworkSettings())
  } catch {
    throw connectionError('Check the network proxy in Settings before connecting to Antigravity CLI.')
  }

  // Never bake `--dangerously-skip-permissions` into the subprocess argv:
  // `agy acp` has no `--allow-dangerously-skip-permissions` flag, so baking it
  // in forced a multi-second process restart on every Turbo <-> non-Turbo switch.
  // Instead, Turbo runs in-process over ACP `default` with host-side `allow_once`.
  const launchedWithBypassPermissions = false
  const spawnArgs = [
    'acp',
    '--process-per-session',
  ]
  const rpc = new AntigravityRpc(binary, spawnArgs, cwd, { ...process.env, ...networkEnv }, epoch, authSnapshot.authKey)
  let initialAvailableCommands: AntigravitySlashCommand[] = []
  let initialContextUsage: AntigravityInitialContextUsage | undefined
  let initialSessionTitle: string | undefined
  let acp: AntigravityAcp | undefined
  rpc.onMessage = (method, params, id) => {
    if (id !== undefined) {
      rpc.reply(id, undefined, -32601)
      return
    }
    if (method !== 'session/update') return
    const update = acpObject(params.update)
    if (update?.sessionUpdate === 'available_commands_update') {
      const commands = parseAvailableCommands(update.availableCommands)
      initialAvailableCommands = commands
      if (acp) {
        acp.initialAvailableCommands = commands
      }
    } else if (update?.sessionUpdate === 'usage_update') {
      const used = typeof update.used === 'number' && Number.isFinite(update.used) ? update.used : undefined
      const size = typeof update.size === 'number' && Number.isFinite(update.size) && update.size > 0 ? update.size : undefined
      if (used !== undefined || size !== undefined) {
        initialContextUsage = {
          used: used ?? initialContextUsage?.used,
          size: size ?? initialContextUsage?.size,
        }
        if (acp) {
          acp.initialContextUsage = initialContextUsage
        }
      }
    } else if (update?.sessionUpdate === 'session_info_update') {
      const title = parseAntigravitySessionTitle(update.title)
      if (title) {
        initialSessionTitle = title
        if (acp) {
          acp.initialSessionTitle = title
        }
      }
    }
  }

  try {
    const init = await rpc.request('initialize', {
      protocolVersion: 1,
      clientInfo: ANTIGRAVITY_CLIENT_INFO,
      clientCapabilities: {
        elicitation: {
          form: {},
        },
      },
    })
    if (init.protocolVersion !== 1) {
      throw new AntigravityError('ANTIGRAVITY_UNSUPPORTED', 'This version of Antigravity CLI did not negotiate ACP version 1. Update the CLI and retry.')
    }
    const capabilities = acpObject(init.agentCapabilities)
    const version = acpObject(init.agentInfo)?.version
    const sessionCaps = acpObject(capabilities?.sessionCapabilities ?? capabilities?.session_capabilities)
    const mcpCaps = acpObject(capabilities?.mcpCapabilities ?? capabilities?.mcp_capabilities)
    const agyMetaCaps = acpObject(acpObject(capabilities?._meta)?.antigravity)
    const supportsHttpMcp = mcpCaps?.http === true
    const supportsSystemPromptAppend = acpObject(agyMetaCaps?.systemPrompt)?.append === true
    const filteredMcpServers = mcpServers.filter(server => !('type' in server && server.type === 'http') || supportsHttpMcp)
    const extraDirs = additionalDirectories.filter((dir): dir is string => typeof dir === 'string' && dir.trim().length > 0)
    const effectiveSystemPromptParts = [
      supportsHttpMcp ? httpMcpSystemPromptAppend : undefined,
      systemPromptAppend,
    ].filter((part): part is string => Boolean(part && part.trim()))
    const effectiveSystemPromptAppend = effectiveSystemPromptParts.length > 0
      ? effectiveSystemPromptParts.join('\n\n')
      : undefined
    const metaPayload = effectiveSystemPromptAppend && supportsSystemPromptAppend
      ? { antigravity: { systemPrompt: { append: effectiveSystemPromptAppend } } }
      : undefined

    let result: RpcObject
    if (nativeSessionId) {
      if (!sessionCaps?.resume) {
        throw new AntigravityError('ANTIGRAVITY_RESUME_FAILED', 'This CLI cannot resume the saved Antigravity session. Start a new chat or update Antigravity CLI.')
      }
      try {
        result = await rpc.request('session/resume', {
          sessionId: nativeSessionId,
          cwd,
          mcpServers: filteredMcpServers,
          ...(extraDirs.length > 0 ? { additionalDirectories: extraDirs } : {}),
          ...(metaPayload ? { _meta: metaPayload } : {}),
        })
      } catch (error) {
        if (error instanceof AntigravityError && error.code === 'ANTIGRAVITY_LOGIN_REQUIRED') throw error
        throw new AntigravityError('ANTIGRAVITY_RESUME_FAILED', 'Antigravity could not resume this saved session. Open a new chat if the original CLI history was removed.')
      }
    } else {
      // authMethods are offered even when signed in; session/new is authoritative.
      result = await rpc.request('session/new', {
        cwd,
        mcpServers: filteredMcpServers,
        ...(extraDirs.length > 0 ? { additionalDirectories: extraDirs } : {}),
        ...(metaPayload ? { _meta: metaPayload } : {}),
      })
    }

    const nativeId = nativeSessionId ?? result.sessionId
    if (typeof nativeId !== 'string' || !nativeId || nativeId.length > 512) {
      throw connectionError('Antigravity did not return a valid ACP session ID.')
    }

    const modelOpt = configOption(result, 'model')
    const effortOpt = configOption(result, 'thought_level')
    const modeOpt = configOption(result, 'mode')

    const rawModels = selectOptionEntries(modelOpt?.options)
    const availableEfforts = selectOptionEntries(effortOpt?.options).map(o => o.id)
    const availableModes = selectOptionEntries(modeOpt?.options).map(o => o.id)
    const currentModelId = typeof modelOpt?.currentValue === 'string' ? modelOpt.currentValue : undefined
    const currentEffortLevel = typeof effortOpt?.currentValue === 'string' ? effortOpt.currentValue : undefined
    const tier = parseTier(result)
    const parsedAccount = parseAccount(result)

    const previous = lastStatus?.binary === binary && lastStatus.authKey === authSnapshot.authKey && lastStatus.report.status === 'ready'
      ? lastStatus.report
      : undefined
    const resolvedTier = tier ?? (nativeSessionId ? previous?.tier : undefined)
    const resolvedAccount = mergeAntigravityAccount(parsedAccount, authSnapshot.account) ?? (nativeSessionId ? previous?.account : undefined)
    const previousById = new Map((previous?.models ?? []).map(entry => [entry.id, entry]))
    const enrichedModels: AntigravityModelInfo[] = rawModels.map(entry => {
      if (entry.id === currentModelId) {
        return {
          id: entry.id,
          name: entry.name,
          supportedReasoningEfforts: [...availableEfforts],
          ...(currentEffortLevel ? { defaultReasoningEffort: currentEffortLevel } : {}),
        }
      }
      const prev = previousById.get(entry.id)
      return {
        id: entry.id,
        name: entry.name,
        ...(prev?.supportedReasoningEfforts !== undefined
          ? { supportedReasoningEfforts: [...prev.supportedReasoningEfforts] }
          : {}),
        ...(prev?.defaultReasoningEffort ? { defaultReasoningEffort: prev.defaultReasoningEffort } : {}),
      }
    })

    if (epoch === statusEpoch) {
      lastStatus = {
        binary,
        authKey: authSnapshot.authKey,
        report: report('ready', {
          models: enrichedModels.length > 0 ? enrichedModels : previous?.models ?? [],
          currentModelId: nativeSessionId ? previous?.currentModelId ?? currentModelId : currentModelId,
          currentEffortLevel: nativeSessionId ? previous?.currentEffortLevel ?? currentEffortLevel : currentEffortLevel,
          ...(typeof version === 'string' ? { version } : previous?.version ? { version: previous.version } : {}),
          ...(resolvedTier ? { tier: resolvedTier } : {}),
          ...(resolvedAccount ? { account: resolvedAccount } : {}),
        }),
      }
    }

    const currentAcpMode = typeof modeOpt?.currentValue === 'string' ? modeOpt.currentValue : undefined
    const initialMode: AntigravityCcHahaPermissionMode =
      acpModeToCcHahaPermissionMode(currentAcpMode) ?? 'default'

    acp = new AntigravityAcp(rpc, {
      sessionId: nativeId,
      modelId: currentModelId,
      effortLevel: currentEffortLevel,
      permissionMode: initialMode,
      acpMode: currentAcpMode,
      launchedWithBypassPermissions,
      supportsImages: acpObject(capabilities?.promptCapabilities)?.image === true,
      supportsHttpMcp,
      supportsSystemPromptAppend,
      supportsSessionClose: Boolean(sessionCaps?.close),
      supportsNativeFork: Boolean(sessionCaps?.fork),
      ...(typeof version === 'string' ? { version } : {}),
      ...(resolvedTier ? { tier: resolvedTier } : {}),
      ...(resolvedAccount ? { account: resolvedAccount } : {}),
      authKey: authSnapshot.authKey,
      authEpoch: sessionAuthEpoch,
      modelConfigId: typeof modelOpt?.id === 'string' ? modelOpt.id : undefined,
      effortConfigId: typeof effortOpt?.id === 'string' ? effortOpt.id : undefined,
      modeConfigId: typeof modeOpt?.id === 'string' ? modeOpt.id : undefined,
      availableModels: enrichedModels,
      availableEfforts,
      availableModes,
      initialAvailableCommands,
      ...(initialContextUsage ? { initialContextUsage } : {}),
      ...(initialSessionTitle ? { initialSessionTitle } : {}),
    })

    if (modelId !== ANTIGRAVITY_DEFAULT_MODEL && modelId !== acp.modelId) {
      await acp.setModel(modelId)
    }
    if (effortLevel && effortLevel !== acp.effortLevel) {
      if (acp.availableEfforts.length > 0 && acp.availableEfforts.includes(effortLevel)) {
        await acp.setEffortLevel(effortLevel)
      }
    }
    if (permissionMode === 'bypassPermissions') {
      await acp.setPermissionMode('bypassPermissions')
    } else {
      const targetAcpMode = ccHahaPermissionModeToAcpMode(permissionMode) ?? 'default'
      if (typeof modeOpt?.id === 'string') {
        if (currentAcpMode !== targetAcpMode) {
          await acp.setPermissionMode(permissionMode)
        } else {
          acp.permissionMode = permissionMode as AntigravityCcHahaPermissionMode
        }
      } else if (targetAcpMode !== 'default') {
        throw new AntigravityError(
          'ANTIGRAVITY_UNSUPPORTED',
          'This Antigravity CLI does not support changing permission modes.',
        )
      } else {
        acp.permissionMode = 'default'
      }
    }

    return acp
  } catch (error) {
    await terminateAcpSubprocess(rpc, { waitForExit: waitForExitOnError })
    if (error instanceof AntigravityError && error.code === 'ANTIGRAVITY_LOGIN_REQUIRED' && epoch === statusEpoch) {
      lastStatus = { binary, authKey: authSnapshot.authKey, report: report('login_required') }
    }
    throw error
  }
}

export type DiscoverAntigravityOptions = {
  force?: boolean
  exitTimeoutMs?: number
  /** @internal Test hooks for deterministic Windows process-tree and temp-dir cleanup coverage. */
  platform?: NodeJS.Platform
  env?: NodeJS.ProcessEnv
  spawnTaskkill?: WindowsTaskkillSpawn
  removeDir?: (dir: string) => Promise<void>
}

const DISCOVERY_RM_MAX_RETRIES = 5
const DISCOVERY_RM_RETRY_DELAY_MS = 100

export async function terminateAntigravityAcpSubprocess(
  target: {
    end(): void
    close(signal?: NodeJS.Signals): void
    proc: Bun.Subprocess<'pipe', 'pipe', 'ignore'>
  },
  options?: {
    waitForExit?: boolean
    exitTimeoutMs?: number
    platform?: NodeJS.Platform
    env?: NodeJS.ProcessEnv
    spawnTaskkill?: WindowsTaskkillSpawn
  },
): Promise<void> {
  return terminateAcpSubprocess(target, options)
}

async function terminateAcpSubprocess(
  target: {
    end(): void
    close(signal?: NodeJS.Signals): void
    proc: Bun.Subprocess<'pipe', 'pipe', 'ignore'>
  },
  options?: {
    waitForExit?: boolean
    exitTimeoutMs?: number
    platform?: NodeJS.Platform
    env?: NodeJS.ProcessEnv
    spawnTaskkill?: WindowsTaskkillSpawn
  },
): Promise<void> {
  const platform = options?.platform ?? process.platform
  target.end()
  if (platform === 'win32' && target.proc.exitCode === null) {
    // `agy acp --process-per-session` spawns a worker process (and any user
    // MCP servers) inheriting cwd. On Windows, proc.kill() terminates only the
    // front process and orphans children holding temp cwd handles (EBUSY on rm).
    const stoppedTree = await killWindowsProcessTree(target.proc.pid, {
      env: options?.env,
      spawn: options?.spawnTaskkill,
    })
    if (!stoppedTree && target.proc.exitCode === null) {
      target.close()
    }
  } else {
    target.close()
  }
  if (options?.waitForExit !== false) {
    await waitForSubprocessExit(target.proc, options?.exitTimeoutMs ?? DISCOVERY_EXIT_TIMEOUT_MS)
  }
}

async function removeDiscoveryTempDir(
  dir: string,
  removeDir?: (dir: string) => Promise<void>,
): Promise<void> {
  try {
    if (removeDir) {
      await removeDir(dir)
    } else {
      await rm(dir, {
        recursive: true,
        force: true,
        maxRetries: DISCOVERY_RM_MAX_RETRIES,
        retryDelay: DISCOVERY_RM_RETRY_DELAY_MS,
      })
    }
  } catch {
    // Best-effort temp directory cleanup; transient OS locks (e.g. Windows EBUSY/EPERM)
    // must never turn a completed Antigravity discovery into an unhandled HTTP 500.
  }
}

type KillableSubprocess = {
  readonly exitCode: number | null
  readonly exited: Promise<number>
  kill(signal?: NodeJS.Signals | number): void
}

async function waitForSubprocessExit(
  proc: KillableSubprocess,
  termTimeoutMs = DISCOVERY_EXIT_TIMEOUT_MS,
  killGraceMs = DISCOVERY_KILL_GRACE_MS,
): Promise<void> {
  if (proc.exitCode !== null) return
  let termTimer: ReturnType<typeof setTimeout> | undefined
  let killTimer: ReturnType<typeof setTimeout> | undefined
  try {
    const exitedBeforeTerm = await Promise.race([
      proc.exited.then(() => true),
      new Promise<false>(resolve => {
        termTimer = setTimeout(() => resolve(false), termTimeoutMs)
      }),
    ])
    if (exitedBeforeTerm) return
    if (proc.exitCode === null) {
      try { proc.kill('SIGKILL') } catch { /* process already exited */ }
    }
    await Promise.race([
      proc.exited.then(() => undefined),
      new Promise<void>(resolve => {
        killTimer = setTimeout(resolve, killGraceMs)
      }),
    ])
  } finally {
    if (termTimer) clearTimeout(termTimer)
    if (killTimer) clearTimeout(killTimer)
  }
}

export function discoverAntigravity(options?: DiscoverAntigravityOptions): Promise<AntigravityStatus> {
  const previousReady = lastStatus?.report.status === 'ready' ? lastStatus.report : undefined
  const previousAuthKey = lastStatus?.authKey
  const currentAuth = readLocalAntigravityAuthSnapshot()
  const authKeyChanged = previousAuthKey !== undefined && previousAuthKey !== currentAuth.authKey
  if (options?.force || authKeyChanged) {
    invalidateAntigravityStatusCache()
  }
  const bumpedEpochForForce = Boolean(options?.force && (currentAuth.authKey === 'none' || authKeyChanged))
  if (bumpedEpochForForce) {
    authEpoch += 1
  }
  const epoch = statusEpoch
  if (pendingDiscovery && pendingDiscoveryEpoch === epoch) return pendingDiscovery
  const tracked = (async () => {
    const binary = executable()
    if (!binary) return report('not_installed')
    const cwd = await mkdtemp(join(tmpdir(), 'cchaha-agy-'))
    try {
      const acp = await openAntigravityAcp(cwd)
      const initialModelId = acp.modelId
      const initialEffortLevel = acp.effortLevel
      const probedModels = await acp.probeAllModelEfforts()
      if (epoch === statusEpoch) {
        if (acp.initialAvailableCommands.length > 0) {
          lastDiscoveredCommands = { binary, commands: acp.initialAvailableCommands }
        }
        if (probedModels.length > 0 && lastStatus?.binary === binary && lastStatus.report.status === 'ready') {
          lastStatus = {
            binary,
            authKey: lastStatus.authKey,
            report: {
              ...lastStatus.report,
              models: probedModels,
              ...(initialModelId ? { currentModelId: initialModelId } : {}),
              ...(initialEffortLevel ? { currentEffortLevel: initialEffortLevel } : {}),
            },
          }
        }
        const latestReady = lastStatus?.binary === binary && lastStatus.report.status === 'ready'
          ? lastStatus.report
          : undefined
        if (
          !bumpedEpochForForce &&
          previousReady &&
          latestReady &&
          (
            !sameAntigravityAccount(previousReady.account, latestReady.account) ||
            (previousReady.tier?.id ?? undefined) !== (latestReady.tier?.id ?? undefined) ||
            (previousReady.tier?.name ?? undefined) !== (latestReady.tier?.name ?? undefined)
          )
        ) {
          authEpoch += 1
        }
      }
      await acp.closeSession()
      await terminateAcpSubprocess(acp, options)
      return getAntigravityStatus()
    } catch (error) {
      const status = error instanceof AntigravityError && error.code === 'ANTIGRAVITY_LOGIN_REQUIRED' ? 'login_required' : 'error'
      const previousVersion = lastStatus?.binary === binary ? lastStatus.report.version : undefined
      const failed = report(status, previousVersion ? { version: previousVersion } : undefined)
      if (epoch === statusEpoch) {
        lastStatus = { binary, authKey: readLocalAntigravityAuthSnapshot().authKey, report: failed }
        if (!bumpedEpochForForce && previousReady && status === 'login_required') {
          authEpoch += 1
        }
      }
      return epoch === statusEpoch ? failed : getAntigravityStatus()
    } finally {
      await removeDiscoveryTempDir(cwd, options?.removeDir)
    }
  })().finally(() => {
    if (pendingDiscovery === tracked) {
      pendingDiscovery = undefined
      pendingDiscoveryEpoch = -1
    }
  })
  pendingDiscovery = tracked
  pendingDiscoveryEpoch = epoch
  return tracked
}

function isLinuxMusl(): boolean {
  return process.platform === 'linux' && (
    existsSync('/lib/libc.musl-x86_64.so.1') ||
    existsSync('/lib/libc.musl-aarch64.so.1')
  )
}

export function resolveAntigravityManifestPlatform(
  platform: NodeJS.Platform = process.platform,
  arch: string = process.arch,
  musl: boolean = isLinuxMusl(),
): string | null {
  if ((platform !== 'darwin' && platform !== 'linux' && platform !== 'win32') || (arch !== 'x64' && arch !== 'arm64')) {
    return null
  }
  const os = platform === 'win32' ? 'windows' : platform
  const cpu = arch === 'x64' ? 'amd64' : 'arm64'
  return `${os}_${cpu}${platform === 'linux' && musl ? '_musl' : ''}`
}

export function compareAntigravitySemver(a: string, b: string): -1 | 0 | 1 {
  const pa = a.trim().split('.').map(part => Number.parseInt(part, 10))
  const pb = b.trim().split('.').map(part => Number.parseInt(part, 10))
  for (let i = 0; i < 3; i++) {
    const na = Number.isFinite(pa[i]) ? pa[i]! : 0
    const nb = Number.isFinite(pb[i]) ? pb[i]! : 0
    if (na < nb) return -1
    if (na > nb) return 1
  }
  return 0
}

function sanitizeCliOutputTail(raw: string, maxChars = 320): string {
  const lines = stripVTControlCharacters(raw)
    .split('\n')
    .map(line => line.slice(line.lastIndexOf('\r') + 1).trim())
    .filter(line => line.length > 0 && !line.includes('accounts.google.com'))
  const joined = lines.slice(-3).join(' ')
  return joined.length > maxChars ? `${joined.slice(0, maxChars - 1).trimEnd()}…` : joined
}

async function readStreamBounded(stream: ReadableStream<Uint8Array>, maxBytes = 8192): Promise<string> {
  const reader = stream.getReader()
  const decoder = new TextDecoder()
  let text = ''
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      text += decoder.decode(value, { stream: true })
      if (text.length > maxBytes) text = text.slice(-maxBytes)
    }
    text += decoder.decode()
    if (text.length > maxBytes) text = text.slice(-maxBytes)
    return text
  } catch {
    return text
  } finally {
    reader.releaseLock()
  }
}

async function readLocalAntigravityVersion(binary: string): Promise<string | undefined> {
  const cwd = tmpdir()
  let proc: Bun.Subprocess<'ignore', 'pipe', 'ignore'> | undefined
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    proc = Bun.spawn([binary, '--version'], {
      cwd,
      env: antigravityEnvironment(cwd, process.env),
      stdin: 'ignore',
      stdout: 'pipe',
      stderr: 'ignore',
      windowsHide: true,
    })
    const stdoutPromise = readStreamBounded(proc.stdout, 512)
    const exitedInTime = await Promise.race([
      proc.exited.then(code => code === 0),
      new Promise<false>(resolve => {
        timer = setTimeout(() => resolve(false), VERSION_CMD_TIMEOUT_MS)
      }),
    ])
    if (!exitedInTime) {
      if (proc.exitCode === null) {
        try { proc.kill('SIGKILL') } catch { /* already exited */ }
      }
      return undefined
    }
    const output = (await stdoutPromise).trim()
    const match = output.match(SEMVER_RE)
    return match?.[1]
  } catch {
    return undefined
  } finally {
    if (timer) clearTimeout(timer)
  }
}

export type CheckAntigravityUpdateOptions = {
  force?: boolean
  manifestBaseUrl?: string
  platform?: NodeJS.Platform
  arch?: string
  isMusl?: boolean
  fetchImpl?: typeof fetch
}

export function checkAntigravityUpdate(options?: CheckAntigravityUpdateOptions): Promise<AntigravityUpdateCheckResult> {
  const useSharedFlight = !options?.manifestBaseUrl && !options?.platform && !options?.arch && options?.isMusl === undefined && !options?.fetchImpl
  if (useSharedFlight && !options?.force && pendingUpdateCheck) return pendingUpdateCheck

  const run = (async (): Promise<AntigravityUpdateCheckResult> => {
    const checkedAt = new Date().toISOString()
    const binary = executable()
    if (!binary) {
      return {
        status: 'not_installed',
        checkedAt,
        changelogUrl: ANTIGRAVITY_CLI_CHANGELOG_URL,
      }
    }

    if (
      useSharedFlight &&
      !options?.force &&
      lastUpdateCheck &&
      lastUpdateCheck.binary === binary &&
      Date.now() - lastUpdateCheck.cachedAt < UPDATE_CHECK_TTL_MS
    ) {
      return lastUpdateCheck.result
    }

    const currentVersion = options?.force
      ? (await readLocalAntigravityVersion(binary)) ?? (lastStatus?.binary === binary ? lastStatus.report.version : undefined)
      : (lastStatus?.binary === binary ? lastStatus.report.version : undefined) ?? (await readLocalAntigravityVersion(binary))

    if (currentVersion && lastStatus?.binary === binary && lastStatus.report.version !== currentVersion) {
      lastStatus = {
        binary,
        authKey: lastStatus.authKey,
        report: { ...lastStatus.report, version: currentVersion },
      }
    }

    const target = resolveAntigravityManifestPlatform(options?.platform, options?.arch, options?.isMusl)
    if (!target) {
      return {
        status: 'error',
        ...(currentVersion ? { currentVersion } : {}),
        checkedAt,
        changelogUrl: ANTIGRAVITY_CLI_CHANGELOG_URL,
        error: 'Unsupported platform for automatic CLI update checks.',
      }
    }

    const baseUrl = (options?.manifestBaseUrl ?? ANTIGRAVITY_CLI_MANIFEST_BASE_URL).replace(/\/+$/, '')
    const manifestUrl = `${baseUrl}/${target}.json`

    try {
      const proxyOptions = options?.fetchImpl
        ? {}
        : getNetworkProxyFetchOptions(await loadNetworkSettings(), manifestUrl)
      const fetchFn = options?.fetchImpl ?? fetch
      const response = await fetchFn(manifestUrl, {
        ...proxyOptions,
        headers: { accept: 'application/json' },
        signal: AbortSignal.timeout(UPDATE_CHECK_TIMEOUT_MS),
      })
      if (!response.ok) {
        return {
          status: 'error',
          ...(currentVersion ? { currentVersion } : {}),
          checkedAt,
          changelogUrl: ANTIGRAVITY_CLI_CHANGELOG_URL,
          error: `Release manifest returned HTTP ${response.status}.`,
        }
      }
      const payload = acpObject(await response.json())
      const latestVersion = typeof payload?.version === 'string' && STRICT_SEMVER_RE.test(payload.version.trim())
        ? payload.version.trim()
        : undefined
      if (!latestVersion) {
        return {
          status: 'error',
          ...(currentVersion ? { currentVersion } : {}),
          checkedAt,
          changelogUrl: ANTIGRAVITY_CLI_CHANGELOG_URL,
          error: 'Release manifest did not include a valid CLI version.',
        }
      }
      if (!currentVersion) {
        return {
          status: 'error',
          latestVersion,
          checkedAt,
          changelogUrl: ANTIGRAVITY_CLI_CHANGELOG_URL,
          error: 'Could not determine the installed Antigravity CLI version.',
        }
      }

      const result: AntigravityUpdateCheckResult = {
        status: compareAntigravitySemver(currentVersion, latestVersion) < 0 ? 'update_available' : 'up_to_date',
        currentVersion,
        latestVersion,
        checkedAt,
        changelogUrl: ANTIGRAVITY_CLI_CHANGELOG_URL,
      }
      if (useSharedFlight) {
        lastUpdateCheck = { binary, cachedAt: Date.now(), result }
      }
      return result
    } catch (error) {
      return {
        status: 'error',
        ...(currentVersion ? { currentVersion } : {}),
        checkedAt,
        changelogUrl: ANTIGRAVITY_CLI_CHANGELOG_URL,
        error: error instanceof Error && error.message ? error.message : 'Failed to check for Antigravity CLI updates.',
      }
    }
  })()

  if (useSharedFlight) {
    const tracked = run.finally(() => {
      if (pendingUpdateCheck === tracked) pendingUpdateCheck = undefined
    })
    pendingUpdateCheck = tracked
    return tracked
  }
  return run
}

export function updateAntigravityCli(options?: { timeoutMs?: number }): Promise<AntigravityUpdateResult> {
  if (pendingCliUpdate) return pendingCliUpdate

  const run = (async (): Promise<AntigravityUpdateResult> => {
    const binary = executable()
    if (!binary) {
      throw new AntigravityError('ANTIGRAVITY_NOT_INSTALLED', 'Install Antigravity CLI so `agy` is available on the server machine.')
    }

    const previousVersion =
      (lastStatus?.binary === binary ? lastStatus.report.version : undefined) ??
      (await readLocalAntigravityVersion(binary))

    let networkEnv: Record<string, string>
    try {
      networkEnv = buildNetworkEnvironment(await loadNetworkSettings())
    } catch {
      return {
        ok: false,
        ...(previousVersion ? { previousVersion, currentVersion: previousVersion } : {}),
        antigravity: getAntigravityStatus(),
        error: 'Check the network proxy in Settings before updating Antigravity CLI.',
      }
    }

    const cwd = await mkdtemp(join(tmpdir(), 'cchaha-agy-update-'))
    let timer: ReturnType<typeof setTimeout> | undefined
    try {
      const proc = Bun.spawn([binary, 'update'], {
        cwd,
        env: antigravityEnvironment(cwd, { ...process.env, ...networkEnv }),
        stdin: 'ignore',
        stdout: 'pipe',
        stderr: 'pipe',
        windowsHide: true,
      })

      const stdoutPromise = readStreamBounded(proc.stdout)
      const stderrPromise = readStreamBounded(proc.stderr)
      const timeoutMs = options?.timeoutMs ?? CLI_UPDATE_TIMEOUT_MS

      const exitCode = await Promise.race([
        proc.exited,
        new Promise<'timeout'>(resolve => {
          timer = setTimeout(() => resolve('timeout'), timeoutMs)
        }),
      ])

      if (exitCode === 'timeout') {
        if (proc.exitCode === null) {
          try { proc.kill('SIGKILL') } catch { /* already exited */ }
        }
        await waitForSubprocessExit(proc)
        return {
          ok: false,
          ...(previousVersion ? { previousVersion, currentVersion: previousVersion } : {}),
          antigravity: getAntigravityStatus(),
          error: 'Antigravity CLI update timed out. Try running `agy update` in a terminal.',
        }
      }

      const [stdoutText, stderrText] = await Promise.all([stdoutPromise, stderrPromise])
      if (exitCode !== 0) {
        const detail = sanitizeCliOutputTail(stderrText) || sanitizeCliOutputTail(stdoutText)
        return {
          ok: false,
          ...(previousVersion ? { previousVersion, currentVersion: previousVersion } : {}),
          antigravity: getAntigravityStatus(),
          error: detail || `agy update exited with code ${exitCode}.`,
        }
      }

      // Invalidate stale caches and in-flight discovery so the next probe reads the newly installed binary.
      const previousKnownLatest = lastUpdateCheck?.result.latestVersion
      invalidateAntigravityStatusCache()
      lastUpdateCheck = undefined

      let antigravity = await discoverAntigravity()
      const currentVersion = antigravity.version ?? (await readLocalAntigravityVersion(binary))
      if (currentVersion && !antigravity.version) {
        antigravity = { ...antigravity, version: currentVersion }
        if (lastStatus?.binary === binary) {
          lastStatus = { binary, authKey: lastStatus.authKey, report: antigravity }
        }
      }
      if (currentVersion && previousKnownLatest) {
        const isUpToDate = compareAntigravitySemver(currentVersion, previousKnownLatest) >= 0
        lastUpdateCheck = {
          binary,
          cachedAt: Date.now(),
          result: {
            status: isUpToDate ? 'up_to_date' : 'update_available',
            currentVersion,
            latestVersion: previousKnownLatest,
            checkedAt: new Date().toISOString(),
            changelogUrl: ANTIGRAVITY_CLI_CHANGELOG_URL,
          },
        }
        if (!isUpToDate) {
          return {
            ok: false,
            ...(previousVersion ? { previousVersion } : {}),
            currentVersion,
            antigravity,
            error: `\`agy update\` finished, but the installed CLI is still ${currentVersion} (expected ${previousKnownLatest}). Check PATH or run \`agy update\` in a terminal.`,
          }
        }
      }

      return {
        ok: true,
        ...(previousVersion ? { previousVersion } : {}),
        ...(currentVersion ? { currentVersion } : {}),
        antigravity,
      }
    } catch (error) {
      return {
        ok: false,
        ...(previousVersion ? { previousVersion, currentVersion: previousVersion } : {}),
        antigravity: getAntigravityStatus(),
        error: error instanceof Error && error.message ? error.message : 'Failed to run `agy update`.',
      }
    } finally {
      if (timer) clearTimeout(timer)
      await rm(cwd, { recursive: true, force: true }).catch(() => {})
    }
  })()

  const tracked = run.finally(() => {
    if (pendingCliUpdate === tracked) pendingCliUpdate = undefined
  })
  pendingCliUpdate = tracked
  return tracked
}

export function parseAntigravityAuthorizationUrl(raw: string): { authorizationUrl: string; state: string } | null {
  const trimmed = raw.trim()
  if (!trimmed || trimmed.length > 16_384 || /\s/.test(trimmed)) return null
  let parsed: URL
  try {
    parsed = new URL(trimmed)
  } catch {
    return null
  }
  const state = parsed.searchParams.get('state')
  const redirectUri = parsed.searchParams.get('redirect_uri')
  if (
    parsed.origin !== 'https://accounts.google.com' ||
    parsed.pathname !== '/o/oauth2/auth' ||
    parsed.username !== '' ||
    parsed.password !== '' ||
    parsed.hash !== '' ||
    parsed.searchParams.getAll('response_type').length !== 1 ||
    parsed.searchParams.get('response_type') !== 'code' ||
    parsed.searchParams.getAll('state').length !== 1 ||
    !state ||
    state.length > 512 ||
    /\s/.test(state) ||
    parsed.searchParams.getAll('redirect_uri').length !== 1 ||
    redirectUri !== ANTIGRAVITY_OAUTH_CALLBACK_URI
  ) {
    return null
  }
  return { authorizationUrl: trimmed, state }
}

export function parseAntigravityLoginCode(raw: string, expectedState: string): string | null {
  const value = raw.trim()
  if (!value || value.length > 16_384 || /[\r\n]/.test(value)) return null
  if (/^[\w./~+=%-]{1,2048}$/.test(value)) return value
  if (/\s/.test(value)) return null
  let parsed: URL
  try {
    parsed = new URL(value)
  } catch {
    return null
  }
  if (
    `${parsed.origin}${parsed.pathname}` !== ANTIGRAVITY_OAUTH_CALLBACK_URI ||
    parsed.username !== '' ||
    parsed.password !== '' ||
    parsed.searchParams.getAll('state').length !== 1 ||
    parsed.searchParams.get('state') !== expectedState ||
    parsed.searchParams.getAll('code').length !== 1 ||
    !parsed.searchParams.get('code')
  ) {
    return null
  }
  return value
}

export async function startAntigravityLogin(options?: {
  startupTimeoutMs?: number
  ttlMs?: number
}): Promise<AntigravityLoginStartResult> {
  const generation = ++loginFlowGeneration
  disposeActiveLoginFlow(activeLoginFlow)

  const binary = executable()
  if (!binary) {
    throw new AntigravityError('ANTIGRAVITY_NOT_INSTALLED', 'Install Antigravity CLI so `agy` is available on the server machine.')
  }

  let networkEnv: Record<string, string>
  try {
    networkEnv = buildNetworkEnvironment(await loadNetworkSettings())
  } catch {
    throw connectionError('Check the network proxy in Settings before signing in to Antigravity CLI.')
  }
  if (generation !== loginFlowGeneration) {
    throw new AntigravityError('ANTIGRAVITY_LOGIN_FLOW_EXPIRED', 'This sign-in session was superseded. Start sign-in again.')
  }

  const cwd = await mkdtemp(join(tmpdir(), 'cchaha-agy-login-'))
  if (generation !== loginFlowGeneration) {
    await rm(cwd, { recursive: true, force: true }).catch(() => {})
    throw new AntigravityError('ANTIGRAVITY_LOGIN_FLOW_EXPIRED', 'This sign-in session was superseded. Start sign-in again.')
  }
  const childEnv = antigravityEnvironment(cwd, { ...process.env, ...networkEnv })
  // Prevent the CLI from opening a browser window on headless/remote hosts;
  // our desktop client opens the validated authorizationUrl directly.
  delete childEnv.DISPLAY
  delete childEnv.WAYLAND_DISPLAY

  let proc: Bun.Subprocess<'pipe', 'pipe', 'pipe'>
  try {
    proc = Bun.spawn([binary, 'acp', '--login'], {
      cwd,
      env: childEnv,
      stdin: 'pipe',
      stdout: 'pipe',
      stderr: 'pipe',
      windowsHide: true,
    })
  } catch {
    await rm(cwd, { recursive: true, force: true }).catch(() => {})
    throw connectionError('Could not launch `agy acp --login`. Check your Antigravity CLI installation.')
  }

  let outputTail = ''
  let stderrTail = ''
  let resolveAuthUrl: ((parsed: { authorizationUrl: string; state: string }) => void) | undefined
  let rejectAuthUrl: ((error: Error) => void) | undefined
  const authUrlPromise = new Promise<{ authorizationUrl: string; state: string }>((resolve, reject) => {
    resolveAuthUrl = resolve
    rejectAuthUrl = reject
  })

  let flowRef: ActiveAntigravityLoginFlow | undefined

  const drainStdout = (async () => {
    const reader = proc.stdout.getReader()
    const decoder = new TextDecoder()
    let buffer = ''
    const inspectLine = (line: string) => {
      const trimmed = line.trim()
      if (!trimmed) return
      outputTail = `${outputTail}\n${trimmed}`.slice(-4096)
      if (flowRef) flowRef.outputTail = outputTail
      if (resolveAuthUrl && trimmed.startsWith('https://accounts.google.com/')) {
        const parsed = parseAntigravityAuthorizationUrl(trimmed)
        if (parsed) {
          const resolve = resolveAuthUrl
          resolveAuthUrl = undefined
          rejectAuthUrl = undefined
          resolve(parsed)
        }
      }
    }
    try {
      while (true) {
        const { done, value } = await reader.read()
        if (done) break
        buffer += decoder.decode(value, { stream: true })
        let newline: number
        while ((newline = buffer.indexOf('\n')) >= 0) {
          inspectLine(buffer.slice(0, newline))
          buffer = buffer.slice(newline + 1)
        }
      }
      const tail = buffer + decoder.decode()
      if (tail) inspectLine(tail)
    } catch {
      // Stream closed during cancellation
    } finally {
      reader.releaseLock()
    }
  })()

  const drainStderr = (async () => {
    const text = await readStreamBounded(proc.stderr, 4096)
    stderrTail = text
    if (flowRef) flowRef.stderrTail = text
  })()

  const drained = Promise.allSettled([drainStdout, drainStderr])

  void proc.exited.then(async (code) => {
    await drained
    if (rejectAuthUrl) {
      const reject = rejectAuthUrl
      resolveAuthUrl = undefined
      rejectAuthUrl = undefined
      const detail = sanitizeCliOutputTail(stderrTail) || sanitizeCliOutputTail(outputTail)
      reject(new AntigravityError(
        'ANTIGRAVITY_LOGIN_FAILED',
        detail || `Antigravity CLI login exited early (code ${code}).`,
      ))
    }
  })

  const startupTimeoutMs = options?.startupTimeoutMs ?? LOGIN_STARTUP_TIMEOUT_MS
  let startupTimer: ReturnType<typeof setTimeout> | undefined
  let parsed: { authorizationUrl: string; state: string }
  try {
    parsed = await Promise.race([
      authUrlPromise,
      new Promise<never>((_, reject) => {
        startupTimer = setTimeout(() => {
          reject(new AntigravityError(
            'ANTIGRAVITY_LOGIN_FAILED',
            'Antigravity CLI did not produce a Google sign-in link in time.',
          ))
        }, startupTimeoutMs)
      }),
    ])
  } catch (error) {
    if (proc.exitCode === null) {
      try { proc.kill() } catch { /* already exited */ }
    }
    await waitForSubprocessExit(proc)
    await rm(cwd, { recursive: true, force: true }).catch(() => {})
    throw error
  } finally {
    if (startupTimer) clearTimeout(startupTimer)
  }

  if (generation !== loginFlowGeneration) {
    if (proc.exitCode === null) {
      try { proc.kill() } catch { /* already exited */ }
    }
    await waitForSubprocessExit(proc)
    await rm(cwd, { recursive: true, force: true }).catch(() => {})
    throw new AntigravityError('ANTIGRAVITY_LOGIN_FLOW_EXPIRED', 'This sign-in session was superseded. Start sign-in again.')
  }

  const flowId = randomUUID()
  const ttlMs = options?.ttlMs ?? LOGIN_FLOW_TTL_MS
  const expiresAtMs = Date.now() + ttlMs
  const expiresAt = new Date(expiresAtMs).toISOString()

  const flow: ActiveAntigravityLoginFlow = {
    flowId,
    binary,
    cwd,
    authorizationUrl: parsed.authorizationUrl,
    state: parsed.state,
    expiresAtMs,
    expiresAt,
    proc,
    completing: false,
    outputTail,
    stderrTail,
    drained,
    disposed: false,
    timer: setTimeout(() => {
      disposeActiveLoginFlow(flow)
    }, ttlMs),
  }
  disposeActiveLoginFlow(activeLoginFlow)
  flowRef = flow
  activeLoginFlow = flow

  return {
    flowId,
    authorizationUrl: parsed.authorizationUrl,
    expiresAt,
  }
}

export async function completeAntigravityLogin(
  flowId: string,
  rawCode: string,
  options?: { completeTimeoutMs?: number },
): Promise<{ antigravity: AntigravityStatus }> {
  const flow = activeLoginFlow
  if (!flow || flow.flowId !== flowId || flow.disposed || Date.now() >= flow.expiresAtMs) {
    if (flow && Date.now() >= flow.expiresAtMs) disposeActiveLoginFlow(flow)
    throw new AntigravityError('ANTIGRAVITY_LOGIN_FLOW_EXPIRED', 'This sign-in session has expired. Start sign-in again.')
  }
  if (flow.completing) {
    throw new AntigravityError('ANTIGRAVITY_LOGIN_FAILED', 'Sign-in verification is already in progress.')
  }

  const validated = parseAntigravityLoginCode(rawCode, flow.state)
  if (!validated) {
    throw new AntigravityError(
      'ANTIGRAVITY_LOGIN_INVALID_CODE',
      'Paste the authorization code from the Antigravity page, or its full callback URL.',
    )
  }

  flow.completing = true
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    flow.proc.stdin.write(`${validated}\n`)
    await Promise.resolve(flow.proc.stdin.flush())
    flow.proc.stdin.end()

    const timeoutMs = options?.completeTimeoutMs ?? LOGIN_COMPLETE_TIMEOUT_MS
    const exitCode = await Promise.race([
      flow.proc.exited,
      new Promise<'timeout'>(resolve => {
        timer = setTimeout(() => resolve('timeout'), timeoutMs)
      }),
    ])

    if (exitCode === 'timeout') {
      throw new AntigravityError('ANTIGRAVITY_LOGIN_FAILED', 'Antigravity sign-in timed out while verifying the code.')
    }
    if (exitCode !== 0) {
      await Promise.race([flow.drained, new Promise<void>(resolve => setTimeout(resolve, 500))])
      const detail = sanitizeCliOutputTail(flow.stderrTail) || sanitizeCliOutputTail(flow.outputTail)
      throw new AntigravityError(
        'ANTIGRAVITY_LOGIN_FAILED',
        detail || 'Antigravity CLI rejected the authorization code. Start sign-in again.',
      )
    }
  } finally {
    if (timer) clearTimeout(timer)
    disposeActiveLoginFlow(flow)
  }

  authEpoch += 1
  invalidateAntigravityStatusCache()
  const antigravity = await discoverAntigravity()
  return { antigravity }
}

export function cancelAntigravityLogin(flowId?: string): { ok: true } {
  if (!flowId) {
    loginFlowGeneration += 1
    disposeActiveLoginFlow(activeLoginFlow)
    return { ok: true }
  }
  if (activeLoginFlow && activeLoginFlow.flowId === flowId) {
    disposeActiveLoginFlow(activeLoginFlow)
  }
  return { ok: true }
}

export async function logoutAntigravity(options?: { exitTimeoutMs?: number }): Promise<AntigravityStatus> {
  loginFlowGeneration += 1
  disposeActiveLoginFlow(activeLoginFlow)

  const binary = executable()
  if (!binary) return report('not_installed')

  const previousVersion = lastStatus?.binary === binary ? lastStatus.report.version : undefined
  let networkEnv: Record<string, string>
  try {
    networkEnv = buildNetworkEnvironment(await loadNetworkSettings())
  } catch {
    throw connectionError('Check the network proxy in Settings before signing out of Antigravity CLI.')
  }

  const cwd = await mkdtemp(join(tmpdir(), 'cchaha-agy-logout-'))
  const rpc = new AntigravityRpc(binary, ['acp', '--stdio'], cwd, { ...process.env, ...networkEnv })
  try {
    const init = await rpc.request('initialize', {
      protocolVersion: 1,
      clientInfo: ANTIGRAVITY_CLIENT_INFO,
      clientCapabilities: {},
    })
    const version = acpObject(init.agentInfo)?.version
    const resolvedVersion = typeof version === 'string' ? version : previousVersion
    const authCaps = acpObject(acpObject(init.agentCapabilities)?.auth)
    if (!authCaps || !('logout' in authCaps) || authCaps.logout === false || authCaps.logout === null) {
      throw new AntigravityError(
        'ANTIGRAVITY_UNSUPPORTED',
        'This version of Antigravity CLI does not support signing out from ACP. Update the CLI and retry.',
      )
    }
    await rpc.request('logout', {})
    rpc.close()
    await waitForSubprocessExit(rpc.proc, options?.exitTimeoutMs ?? DISCOVERY_EXIT_TIMEOUT_MS)

    authEpoch += 1
    invalidateAntigravityStatusCache()
    const next = report('login_required', resolvedVersion ? { version: resolvedVersion } : undefined)
    lastStatus = { binary, authKey: readLocalAntigravityAuthSnapshot().authKey, report: next }
    return next
  } catch (error) {
    rpc.close()
    await waitForSubprocessExit(rpc.proc, options?.exitTimeoutMs ?? DISCOVERY_EXIT_TIMEOUT_MS)
    throw error
  } finally {
    await rm(cwd, { recursive: true, force: true }).catch(() => {})
  }
}

const EPHEMERAL_CLEAN_TIMEOUT_MS = 5_000

/**
 * Best-effort cleanup for a short-lived Antigravity ACP conversation created
 * exclusively for internal helper work (prompt optimization / next-prompt
 * suggestions). Runs `agy conversations clean -y <id>` to remove the CLI DB
 * entry and removes the corresponding `brain/<id>` directory left on disk.
 * Never call with a user-owned conversation ID.
 */
export async function deleteAntigravityEphemeralConversation(
  nativeSessionId: string,
  options?: {
    appDataDir?: string
    env?: NodeJS.ProcessEnv
    timeoutMs?: number
    skipCliClean?: boolean
  },
): Promise<void> {
  if (!isSafeAntigravityId(nativeSessionId)) return
  const env = options?.env ?? process.env
  const binary = options?.skipCliClean ? null : executable(env)
  if (binary) {
    const cwd = tmpdir()
    let proc: Bun.Subprocess<'ignore', 'ignore', 'ignore'> | undefined
    let timer: ReturnType<typeof setTimeout> | undefined
    try {
      proc = Bun.spawn([binary, 'conversations', 'clean', '-y', nativeSessionId], {
        cwd,
        env: antigravityEnvironment(cwd, env),
        stdin: 'ignore',
        stdout: 'ignore',
        stderr: 'ignore',
        windowsHide: true,
      })
      const timeoutMs = options?.timeoutMs ?? EPHEMERAL_CLEAN_TIMEOUT_MS
      await Promise.race([
        proc.exited.then(() => undefined),
        new Promise<void>(resolve => {
          timer = setTimeout(resolve, timeoutMs)
        }),
      ])
      if (proc.exitCode === null) {
        try { proc.kill('SIGKILL') } catch { /* already exited */ }
        await waitForSubprocessExit(proc, 500, 500)
      }
    } catch {
      // Best-effort cleanup; never fail caller flows on CLI cleanup errors.
    } finally {
      if (timer) clearTimeout(timer)
    }
  }
  const brainDir = antigravityBrainDir(nativeSessionId, options?.appDataDir)
  if (brainDir) {
    await rm(brainDir, { recursive: true, force: true }).catch(() => {})
  }
}
