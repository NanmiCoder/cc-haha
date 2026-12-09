import { dirname } from 'path'
import {
  clearMcpClientConfig,
  clearServerTokensFromLocalStorage,
  performMCPOAuthFlow,
} from '../../services/mcp/auth.js'
import {
  clearServerCache,
  connectToServer,
  getServerCacheKey,
  reconnectMcpServerImpl,
} from '../../services/mcp/client.js'
import {
  addMcpConfig,
  findProjectMcpConfigPath,
  getAllMcpConfigs,
  getMcpConfigByName,
  isMcpServerDisabled,
  isMcpServerDisabledForExecution,
  parseMcpConfig,
  projectDirDeclaresMcpServers,
  registerCwdProjectIfDeclaresMcpServers,
  resolveProjectMcpDirectorySync,
  removeMcpConfig,
  setMcpServerEnabled,
} from '../../services/mcp/config.js'
import { inspectMcpHostCommand } from '../services/mcpHostPreflight.js'
import { listProjectMcpSelections, updateProjectMcpSelections, type ProjectMcpSelectionTarget } from '../../services/mcp/projectSharing.js'
import type {
  ConfigScope,
  McpHTTPServerConfig,
  McpSSEServerConfig,
  McpServerConfig,
  McpStdioServerConfig,
  ScopedMcpServerConfig,
} from '../../services/mcp/types.js'
import { describeMcpConfigFilePath, ensureConfigScope } from '../../services/mcp/utils.js'
import { enableConfigs, getGlobalConfig, getProjectPathForConfig } from '../../utils/config.js'
import { getCwd, runWithCwdOverride } from '../../utils/cwd.js'
import { normalizePathForConfigKey } from '../../utils/path.js'
import { ApiError, errorResponse } from '../middleware/errorHandler.js'
import { conversationService } from '../services/conversationService.js'
import { sessionService } from '../services/sessionService.js'

type McpEditableConfigDto =
  | {
      type: 'stdio'
      command: string
      args: string[]
      env: Record<string, string>
    }
  | {
      type: 'http' | 'sse'
      url: string
      headers: Record<string, string>
      headersHelper?: string
      oauth?: {
        clientId?: string
        callbackPort?: number
      }
    }
  | {
      type: string
    }

type McpServerDto = {
  name: string
  scope: string
  transport: string
  enabled: boolean
  status: 'connected' | 'needs-auth' | 'failed' | 'disabled' | 'checking'
  statusLabel: string
  statusDetail?: string
  configLocation: string
  summary: string
  canEdit: boolean
  canRemove: boolean
  canReconnect: boolean
  canToggle: boolean
  config: McpEditableConfigDto
  projectPath?: string
  error?: string
}

type McpMutationBody = {
  cwd?: string
  previousCwd?: string
  scope?: string
  sessionId?: string
  config?: unknown
}

type McpSessionSyncDto = {
  applied: boolean
  reason?: 'not_running' | 'different_project' | 'failed' | 'no_session' | 'lean_profile' | 'unsupported_runtime'
  error?: string
}

type McpServerIdentity = {
  name: string
  scope: string
  projectPath?: string
}

type McpSessionAction =
  | { subtype: 'mcp_reconnect'; serverName: string }
  | { subtype: 'mcp_toggle'; serverName: string; enabled: boolean; alreadyPersisted: true }

export type McpAuthorizeStatusDto = {
  status: 'idle' | 'pending' | 'authorizing' | 'awaiting-authorization' | 'authorized' | 'connected' | 'failed' | 'error'
  authUrl?: string
  error?: string
  server?: McpServerDto
}

type McpAuthorizeEntry = {
  status: McpAuthorizeStatusDto['status']
  authUrl?: string
  error?: string
  server?: McpServerDto
  controller?: AbortController
  updatedAt: number
}

type McpOAuthRunner = (
  serverName: string,
  serverConfig: McpSSEServerConfig | McpHTTPServerConfig,
  onAuthorizationUrl: (url: string) => void,
  abortSignal?: AbortSignal,
  options?: { skipBrowserOpen?: boolean },
) => Promise<void>

const AUTHORIZE_STATE_TTL_MS = 10 * 60_000
const AUTHORIZE_FLOW_TIMEOUT_MS = 300_000
const AUTHORIZE_INITIAL_WAIT_MS = 250
const mcpAuthorizeStates = new Map<string, McpAuthorizeEntry>()
let mcpOAuthRunner: McpOAuthRunner = performMCPOAuthFlow

function validateOAuthAuthorizationUrl(candidate: string): string {
  let parsed: URL
  try {
    parsed = new URL(candidate)
  } catch {
    throw new Error('Invalid OAuth authorization URL returned by server')
  }
  if ((parsed.protocol !== 'https:' && parsed.protocol !== 'http:') || parsed.username || parsed.password) {
    throw new Error('Invalid OAuth authorization URL returned by server')
  }
  return parsed.toString()
}

export function __setMcpOAuthRunnerForTests(runner?: McpOAuthRunner): void {
  mcpOAuthRunner = runner ?? performMCPOAuthFlow
  for (const entry of mcpAuthorizeStates.values()) {
    entry.controller?.abort()
  }
  mcpAuthorizeStates.clear()
}

function getAuthorizeStateKey(name: string): string {
  return JSON.stringify([getProjectPathForConfig(getCwd()), name])
}

function pruneExpiredAuthorizeStates(): void {
  const now = Date.now()
  for (const [key, entry] of mcpAuthorizeStates.entries()) {
    if (!entry.controller && now - entry.updatedAt > AUTHORIZE_STATE_TTL_MS) {
      mcpAuthorizeStates.delete(key)
    }
  }
}

function toAuthorizeStatusDto(entry?: McpAuthorizeEntry): McpAuthorizeStatusDto {
  if (!entry) return { status: 'idle' }
  return {
    status: entry.status,
    ...(entry.authUrl ? { authUrl: entry.authUrl } : {}),
    ...(entry.error ? { error: entry.error } : {}),
    ...(entry.server ? { server: entry.server } : {}),
  }
}

function sanitizeOAuthError(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error)
  if (!message || /bearer|token|secret|password|authorization/i.test(message)) {
    return 'OAuth authorization failed. Verify the server OAuth settings and try again.'
  }
  return message.slice(0, 300)
}

const EDITABLE_SCOPES = new Set<ConfigScope>(['local', 'project', 'user'])

function parseJsonBody(req: Request): Promise<Record<string, unknown>> {
  return req
    .json()
    .then((body) => body as Record<string, unknown>)
    .catch(() => {
      throw ApiError.badRequest('Invalid JSON body')
    })
}

function optionalString(value: unknown): string | undefined {
  return typeof value === 'string' && value.length > 0 ? value : undefined
}

function parseScopeParam(value: string | null): ConfigScope {
  try {
    return ensureConfigScope(value || undefined)
  } catch (error) {
    throw ApiError.badRequest(error instanceof Error ? error.message : String(error))
  }
}

async function syncMcpActionToSession(
  sessionId: string | undefined,
  server: McpServerIdentity,
  action: McpSessionAction,
): Promise<McpSessionSyncDto> {
  if (!sessionId) return { applied: false, reason: 'no_session' }
  if (!conversationService.hasSession(sessionId)) {
    return { applied: false, reason: 'not_running' }
  }
  if (conversationService.isAntigravitySession?.(sessionId)) {
    return { applied: false, reason: 'unsupported_runtime' }
  }

  const sessionCwd = conversationService.getSessionWorkDir(sessionId)
  if (!sessionCwd || normalizePathForConfigKey(getProjectPathForConfig(sessionCwd)) !==
    normalizePathForConfigKey(getProjectPathForConfig(getCwd()))) {
    return { applied: false, reason: 'different_project' }
  }

  if (server.scope === 'local' || server.scope === 'project' || server.scope === 'user') {
    const sessionWorkDir = conversationService.getSessionWorkDir(sessionId)
    const sessionServer = sessionWorkDir
      ? runWithCwdOverride(sessionWorkDir, () => {
          const config = getMcpConfigByName(server.name)
          return config ? getServerIdentity(server.name, config) : null
        })
      : null

    if (!sessionServer || !isSameServerIdentity(sessionServer, server)) {
      return { applied: false, reason: 'different_project' }
    }
  }

  // A lean CLI has no MCP runtime; asking it would only come back as an
  // error that the desktop reports as a failed chat sync.
  const launchInfo = await sessionService.getSessionLaunchInfo(sessionId).catch(() => null)
  if (!conversationService.hasSession(sessionId)) {
    return { applied: false, reason: 'not_running' }
  }
  if (conversationService.isAntigravitySession?.(sessionId)) {
    return { applied: false, reason: 'unsupported_runtime' }
  }
  if (launchInfo?.agentProfile === 'lean') return { applied: false, reason: 'lean_profile' }

  try {
    await conversationService.requestControl(
      sessionId,
      action,
      120_000,
    )
    return { applied: true }
  } catch (error) {
    // Stopping a session cancels pending controls before removing its runtime.
    // That cancellation must not mask a successful sync in another session.
    if (!conversationService.hasSession(sessionId)) {
      return { applied: false, reason: 'not_running' }
    }
    if (
      error &&
      typeof error === 'object' &&
      'code' in error &&
      (error as { code?: unknown }).code === 'ANTIGRAVITY_UNSUPPORTED'
    ) {
      return { applied: false, reason: 'unsupported_runtime' }
    }
    return {
      applied: false,
      reason: 'failed',
      error: error instanceof Error ? error.message : String(error),
    }
  }
}

function resolveRequestCwd(url: URL, body?: Record<string, unknown>): string {
  const cwd = url.searchParams.get('cwd') || (typeof body?.cwd === 'string' ? body.cwd : undefined)
  return cwd || getCwd()
}

function stripScope(config: ScopedMcpServerConfig): McpServerConfig {
  const { scope: _scope, pluginSource: _pluginSource, ...rest } = config
  return rest
}

function isVisibleServer(name: string, config: ScopedMcpServerConfig): boolean {
  if (name === 'ide') return false
  if (config.type === 'sse-ide' || config.type === 'ws-ide') return false
  return true
}

function serializeEditableConfig(config: ScopedMcpServerConfig): McpEditableConfigDto {
  if (!config.type || config.type === 'stdio') {
    const stdioConfig = config as McpStdioServerConfig
    return {
      type: 'stdio',
      command: stdioConfig.command,
      args: Array.isArray(stdioConfig.args) ? stdioConfig.args : [],
      env: stdioConfig.env ?? {},
    }
  }

  if (config.type === 'http' || config.type === 'sse') {
    const remoteConfig = config as McpHTTPServerConfig | McpSSEServerConfig
    return {
      type: config.type,
      url: remoteConfig.url,
      headers: remoteConfig.headers ?? {},
      headersHelper: remoteConfig.headersHelper,
      oauth: remoteConfig.oauth
        ? {
            clientId: remoteConfig.oauth.clientId,
            callbackPort: remoteConfig.oauth.callbackPort,
          }
        : undefined,
    }
  }

  return { type: config.type }
}

function describeServerConfigLocation(name: string, scope: ConfigScope): string {
  // Project scope inherits from parent directories, so the cwd's .mcp.json is
  // not necessarily the file that declares this server. Point at the real one.
  if (scope === 'project') {
    return findProjectMcpConfigPath(name) ?? describeMcpConfigFilePath(scope)
  }

  return describeMcpConfigFilePath(scope)
}

function describeServerProjectLocation(name: string, scope: string): { projectPath?: string; error?: string } {
  if (scope === 'project') {
    const configPath = findProjectMcpConfigPath(name)
    if (!configPath) return {}
    const directory = dirname(configPath)
    try {
      return { projectPath: resolveProjectMcpDirectorySync(directory) }
    } catch (error) {
      return { projectPath: directory, error: error instanceof Error ? error.message : 'Project directory is unavailable' }
    }
  }
  if (scope === 'local') {
    return { projectPath: normalizePathForConfigKey(getProjectPathForConfig(getCwd())) }
  }
  return {}
}

function getServerIdentity(name: string, config: ScopedMcpServerConfig): McpServerIdentity {
  return {
    name,
    scope: config.scope,
    projectPath: describeServerProjectLocation(name, config.scope).projectPath,
  }
}

function isSameServerIdentity(left: McpServerIdentity, right: McpServerIdentity): boolean {
  return (
    left.name === right.name &&
    left.scope === right.scope &&
    (left.projectPath ?? '') === (right.projectPath ?? '')
  )
}

function getSummary(config: ScopedMcpServerConfig): string {
  if (!config.type || config.type === 'stdio') {
    const stdioConfig = config as McpStdioServerConfig
    return [stdioConfig.command, ...(stdioConfig.args ?? [])].join(' ').trim()
  }

  if ('url' in config && typeof config.url === 'string') {
    return config.url
  }

  return config.type
}

function getStatusLabel(status: McpServerDto['status']): string {
  switch (status) {
    case 'connected':
      return 'Connected'
    case 'needs-auth':
      return 'Needs auth'
    case 'failed':
      return 'Unavailable'
    case 'disabled':
      return 'Disabled'
    case 'checking':
      return 'Checking'
    default:
      return status
  }
}

function getInitialStatus(
  enabled: boolean,
): Pick<McpServerDto, 'status' | 'statusDetail' | 'statusLabel'> {
  if (!enabled) {
    return {
      status: 'disabled',
      statusLabel: getStatusLabel('disabled'),
      statusDetail: 'Server disabled for the current project',
    }
  }

  return {
    status: 'checking',
    statusLabel: getStatusLabel('checking'),
  }
}

async function getHostPreflightStatus(
  config: ScopedMcpServerConfig | McpServerConfig,
  enabled: boolean,
): Promise<Pick<McpServerDto, 'status' | 'statusDetail' | 'statusLabel'> | null> {
  if (!enabled) {
    return null
  }

  if ((config.type ?? 'stdio') !== 'stdio') {
    return null
  }

  const stdioConfig = config as McpStdioServerConfig
  const result = await inspectMcpHostCommand(
    stdioConfig.command,
    getCwd(),
    stdioConfig.env,
  )
  if (result.ok) {
    return null
  }

  return {
    status: 'failed',
    statusLabel: getStatusLabel('failed'),
    statusDetail: result.message,
  }
}

async function inspectServerStatus(
  name: string,
  config: ScopedMcpServerConfig,
  enabled: boolean,
): Promise<Pick<McpServerDto, 'status' | 'statusDetail' | 'statusLabel'>> {
  if (!enabled) {
    return {
      status: 'disabled',
      statusLabel: getStatusLabel('disabled'),
      statusDetail: 'Server disabled for the current project',
    }
  }

  const hostPreflightStatus = await getHostPreflightStatus(config, enabled)
  if (hostPreflightStatus) {
    return hostPreflightStatus
  }

  const cacheKey = getServerCacheKey(name, config)
  let cachedProbe: ReturnType<typeof connectToServer> | undefined
  try {
    const connecting = connectToServer(name, config)
    cachedProbe = connectToServer.cache?.get(cacheKey)
    const client = await connecting
    if (client.type === 'connected') await client.cleanup().catch(() => {})

    const status: McpServerDto['status'] =
      client.type === 'connected'
        ? 'connected'
        : client.type === 'needs-auth'
          ? 'needs-auth'
          : 'failed'

    return {
      status,
      statusLabel: getStatusLabel(status),
      statusDetail: 'error' in client ? client.error : undefined,
    }
  } catch (error) {
    return {
      status: 'failed',
      statusLabel: getStatusLabel('failed'),
      statusDetail: error instanceof Error ? error.message : String(error),
    }
  } finally {
    // Failed probes must be retried, but a slow old probe may have been replaced
    // by a reconnect. Check its cached promise immediately before detaching it.
    if (cachedProbe && connectToServer.cache?.get(cacheKey) === cachedProbe) {
      await clearServerCache(name, config).catch(() => {})
    }
  }
}

function buildServerDto(
  name: string,
  config: ScopedMcpServerConfig,
  status: Pick<McpServerDto, 'status' | 'statusDetail' | 'statusLabel'>,
): McpServerDto {
  const enabled = !isMcpServerDisabledForExecution(name)
  if (!enabled) status = getInitialStatus(false)
  const location = describeServerProjectLocation(name, config.scope)
  if (location.error) status = { status: 'failed', statusLabel: getStatusLabel('failed'), statusDetail: location.error }
  const transport = config.type ?? 'stdio'
  const canEdit = EDITABLE_SCOPES.has(config.scope) && (transport === 'stdio' || transport === 'http' || transport === 'sse')

  return {
    name,
    scope: config.scope,
    transport,
    enabled,
    status: status.status,
    statusLabel: status.statusLabel,
    statusDetail: status.statusDetail,
    configLocation: describeServerConfigLocation(name, config.scope),
    summary: getSummary(config),
    canEdit: canEdit && !location.error,
    canRemove: EDITABLE_SCOPES.has(config.scope) && !location.error,
    canReconnect: enabled && !location.error,
    canToggle: !location.error,
    config: serializeEditableConfig(config),
    ...location,
  }
}

function serializeServerSnapshot(
  name: string,
  config: ScopedMcpServerConfig,
): McpServerDto {
  return buildServerDto(name, config, getInitialStatus(!isMcpServerDisabled(name)))
}

async function serializeServerWithLiveStatus(
  name: string,
  config: ScopedMcpServerConfig,
): Promise<McpServerDto> {
  const enabled = !isMcpServerDisabled(name)
  const status = await inspectServerStatus(name, config, enabled)
  return buildServerDto(name, config, status)
}

async function resolveServerForRuntimeAction(
  name: string,
): Promise<ScopedMcpServerConfig | null> {
  const configured = getMcpConfigByName(name)
  if (configured) {
    return configured
  }

  const { servers } = await getAllMcpConfigs()
  return servers[name] ?? null
}

function buildServerConfig(config: unknown): McpServerConfig {
  if (!config || typeof config !== 'object') {
    throw ApiError.badRequest('Missing or invalid "config" in request body')
  }

  const raw = config as Record<string, unknown>
  const type = raw.type

  if (!type || type === 'stdio') {
    const command = typeof raw.command === 'string' ? raw.command.trim() : ''
    if (!command) {
      throw ApiError.badRequest('Command is required for stdio MCP servers')
    }

    const args = Array.isArray(raw.args)
      ? raw.args.filter((value): value is string => typeof value === 'string' && value.trim().length > 0)
      : []

    const envEntries = raw.env && typeof raw.env === 'object'
      ? Object.entries(raw.env as Record<string, unknown>).filter(
          (entry): entry is [string, string] => typeof entry[0] === 'string' && typeof entry[1] === 'string' && entry[0].trim().length > 0,
        )
      : []

    return {
      type: 'stdio',
      command,
      args,
      ...(envEntries.length > 0 ? { env: Object.fromEntries(envEntries) } : {}),
    }
  }

  if (type === 'http' || type === 'sse') {
    const url = typeof raw.url === 'string' ? raw.url.trim() : ''
    if (!url) {
      throw ApiError.badRequest('URL is required for remote MCP servers')
    }

    const headersEntries = raw.headers && typeof raw.headers === 'object'
      ? Object.entries(raw.headers as Record<string, unknown>).filter(
          (entry): entry is [string, string] => typeof entry[0] === 'string' && typeof entry[1] === 'string' && entry[0].trim().length > 0,
        )
      : []

    const oauthRaw = raw.oauth && typeof raw.oauth === 'object' ? (raw.oauth as Record<string, unknown>) : undefined
    const clientId = typeof oauthRaw?.clientId === 'string' ? oauthRaw.clientId.trim() : ''
    const callbackPort =
      typeof oauthRaw?.callbackPort === 'number'
        ? oauthRaw.callbackPort
        : typeof oauthRaw?.callbackPort === 'string' && oauthRaw.callbackPort.trim()
          ? Number(oauthRaw.callbackPort)
          : undefined

    return {
      type,
      url,
      ...(headersEntries.length > 0 ? { headers: Object.fromEntries(headersEntries) } : {}),
      ...(typeof raw.headersHelper === 'string' && raw.headersHelper.trim()
        ? { headersHelper: raw.headersHelper.trim() }
        : {}),
      ...(clientId || callbackPort
        ? {
            oauth: {
              ...(clientId ? { clientId } : {}),
              ...(callbackPort ? { callbackPort } : {}),
            },
          }
        : {}),
    }
  }

  throw ApiError.badRequest(`Unsupported MCP transport: ${String(type)}`)
}

function cleanupSecureStorage(name: string, config: ScopedMcpServerConfig) {
  if (config.type !== 'sse' && config.type !== 'http') return
  clearServerTokensFromLocalStorage(name, config)
  clearMcpClientConfig(name, config)
}

async function listServers(): Promise<Response> {
  // Self-heal the project registry: .mcp.json files written before target
  // registration existed (pre-GH#1126 desktop builds, hand-edited files)
  // become rediscoverable the first time their project is browsed.
  registerCwdProjectIfDeclaresMcpServers()

  const { servers } = await getAllMcpConfigs()
  const visibleServers = Object.entries(servers)
    .filter(([name, config]) => isVisibleServer(name, config))
    .sort((a, b) => a[0].localeCompare(b[0]))
  return Response.json({
    servers: visibleServers.map(([name, config]) => serializeServerSnapshot(name, config)),
  })
}

// Every project path the settings page must query to see all configured MCP
// servers: local-scope servers live in the registry entry itself
// (projects[path].mcpServers), project-scope servers live in the path's
// .mcp.json on disk. Missing the latter made shared servers vanish from the
// list after an app restart (GH #1126).
function listProjectPathsWithConfiguredMcp(): Response {
  const projects = getGlobalConfig().projects ?? {}
  const projectPaths = Object.entries(projects)
    .filter(
      ([projectPath, projectConfig]) =>
        Object.keys(projectConfig.mcpServers ?? {}).length > 0 ||
        projectDirDeclaresMcpServers(projectPath),
    )
    .map(([projectPath]) => projectPath)
    .sort((a, b) => a.localeCompare(b))

  return Response.json({ projectPaths })
}

async function getServerStatus(name: string): Promise<Response> {
  const existing = await resolveServerForRuntimeAction(name)
  if (!existing) {
    throw ApiError.notFound(`MCP server not found: ${name}`)
  }

  return Response.json({
    server: await serializeServerWithLiveStatus(name, existing),
  })
}

async function assertHostPrerequisites(config: McpServerConfig) {
  const hostPreflightStatus = await getHostPreflightStatus(config, true)
  if (hostPreflightStatus?.statusDetail) {
    throw ApiError.badRequest(hostPreflightStatus.statusDetail)
  }
}

async function checkProjectHostPrerequisites(name: string, config: McpServerConfig, cwd: string): Promise<boolean> {
  if ((config.type ?? 'stdio') !== 'stdio') return true
  return runWithCwdOverride(cwd, async () => {
    try {
      // Inspect the same expanded in-memory view used by runtime loading. The
      // service keeps the separate raw configuration for the actual file write.
      const parsed = parseMcpConfig({ configObject: { mcpServers: { [name]: config } }, expandVars: true, scope: 'project' })
      const expanded = parsed.config?.mcpServers[name]
      return !!expanded && await getHostPreflightStatus(expanded, true) === null
    } catch {
      // Expanded commands and environment values must not reach target errors.
      return false
    }
  })
}

const PREFLIGHT_HARDCODED_DESKTOP_PATH_RE = /(?:^|[\s"'=])(?:\/Users\/|\/opt\/homebrew\/|\/Applications\/|[A-Za-z]:\\)/

async function preflightServers(body: Record<string, unknown>): Promise<Response> {
  const rawServers = body.servers
  if (!Array.isArray(rawServers) || rawServers.length > 100) {
    throw ApiError.badRequest('Missing or invalid "servers" array (max 100)')
  }

  const results: Array<{
    name: string
    ok: boolean
    statusDetail?: string
  }> = []

  for (const entry of rawServers) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
      continue
    }
    const rec = entry as Record<string, unknown>
    const name = typeof rec.name === 'string' ? rec.name.trim() : ''
    if (!name) continue
    try {
      const config = buildServerConfig(rec.config)
      if ((config.type === 'http' || config.type === 'sse') && config.headersHelper) {
        results.push({
          name,
          ok: false,
          statusDetail: 'Uses a local headersHelper shell command that cannot be automatically verified on this server.',
        })
        continue
      }
      if ((config.type ?? 'stdio') === 'stdio') {
        const stdioConfig = config as McpStdioServerConfig
        const hasDesktopPathInArgs = (stdioConfig.args ?? []).some((arg) =>
          PREFLIGHT_HARDCODED_DESKTOP_PATH_RE.test(arg),
        )
        const hasDesktopPathInEnv = Object.values(stdioConfig.env ?? {}).some((val) =>
          PREFLIGHT_HARDCODED_DESKTOP_PATH_RE.test(val),
        )
        if (hasDesktopPathInArgs || hasDesktopPathInEnv) {
          results.push({
            name,
            ok: false,
            statusDetail: 'References a hardcoded desktop path in args or env that may not exist on this server.',
          })
          continue
        }
      }
      const status = await getHostPreflightStatus(config, true)
      results.push({
        name,
        ok: status === null,
        ...(status?.statusDetail ? { statusDetail: status.statusDetail } : {}),
      })
    } catch (error) {
      results.push({
        name,
        ok: false,
        statusDetail: error instanceof Error ? error.message : String(error),
      })
    }
  }

  return Response.json({ results })
}

async function createServer(body: Record<string, unknown>): Promise<Response> {
  const name = typeof body.name === 'string' ? body.name.trim() : ''
  if (!name) {
    throw ApiError.badRequest('Missing or invalid "name" in request body')
  }

  const scope = ensureConfigScope(typeof body.scope === 'string' ? body.scope : undefined)
  const config = buildServerConfig(body.config)
  await assertHostPrerequisites(config)

  try {
    await addMcpConfig(name, config, scope)
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    if (message.includes('already exists')) {
      throw ApiError.conflict(message)
    }
    throw ApiError.badRequest(message)
  }

  const created = getMcpConfigByName(name)
  if (!created) {
    throw ApiError.internal(`Created MCP server "${name}" could not be reloaded`)
  }

  return Response.json({ server: serializeServerSnapshot(name, created) }, { status: 201 })
}

async function listServerProjects(name: string, url: URL): Promise<Response> {
  const result = await listProjectMcpSelections(
    name,
    url.searchParams.getAll('projectPath'),
    optionalString(url.searchParams.get('sourceCwd')),
    url.searchParams.has('configHash') ? url.searchParams.getAll('configHash') : undefined,
  )
  return Response.json({
    projects: result.projects,
    ...(result.config ? { config: serializeEditableConfig({ ...result.config, scope: 'project' }) } : {}),
    ...(result.sourceConfig ? { sourceConfig: result.sourceConfig } : {}),
  })
}

async function updateServerProjects(name: string, body: Record<string, unknown>): Promise<Response> {
  if (!Array.isArray(body.targets)) throw ApiError.badRequest('Missing or invalid project targets')
  const targets = body.targets.map((entry): ProjectMcpSelectionTarget => {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) throw ApiError.badRequest('Invalid project target')
    const target = entry as Record<string, unknown>
    if (typeof target.projectPath !== 'string' || typeof target.selected !== 'boolean' ||
      !(target.expectedRevision === null || typeof target.expectedRevision === 'string')) {
      throw ApiError.badRequest('Project targets require projectPath, selected and expectedRevision')
    }
    return { projectPath: target.projectPath, selected: target.selected, expectedRevision: target.expectedRevision }
  })
  if (!targets.length) return Response.json({ results: [] })
  const config = buildServerConfig(body.config)
  try {
    const results = await updateProjectMcpSelections(
      name,
      config,
      targets,
      optionalString(body.sourceCwd),
      body.sourceConfig,
      (rawConfig, projectPath) => checkProjectHostPrerequisites(name, rawConfig, projectPath),
    )
    return Response.json({ results })
  } catch {
    throw ApiError.badRequest('MCP server name or configuration is not allowed')
  }
}

async function updateServer(name: string, body: Record<string, unknown>): Promise<Response> {
  const targetCwd = getCwd()
  const previousCwd = optionalString(body.previousCwd)
  const previousLookupCwd = previousCwd ?? targetCwd
  const existing = runWithCwdOverride(previousLookupCwd, () => getMcpConfigByName(name))
  if (!existing) {
    throw ApiError.notFound(`MCP server not found: ${name}`)
  }

  if (!EDITABLE_SCOPES.has(existing.scope)) {
    throw ApiError.badRequest(`MCP server "${name}" cannot be edited from scope "${existing.scope}"`)
  }

  const nextScope = ensureConfigScope(typeof body.scope === 'string' ? body.scope : existing.scope)
  const nextConfig = buildServerConfig(body.config)
  await assertHostPrerequisites(nextConfig)
  const previousConfig = stripScope(existing)
  const previousScope = existing.scope

  try {
    await runWithCwdOverride(previousLookupCwd, () => removeMcpConfig(name, previousScope))
    await addMcpConfig(name, nextConfig, nextScope)
  } catch (error) {
    try {
      const restored = runWithCwdOverride(previousLookupCwd, () => getMcpConfigByName(name))
      if (!restored) {
        await runWithCwdOverride(previousLookupCwd, () => addMcpConfig(name, previousConfig, previousScope))
      }
    } catch {
      // Preserve the original update error below.
    }

    const message = error instanceof Error ? error.message : String(error)
    if (message.includes('already exists')) {
      throw ApiError.conflict(message)
    }
    throw ApiError.badRequest(message)
  }

  const updated = getMcpConfigByName(name)
  if (!updated) {
    throw ApiError.internal(`Updated MCP server "${name}" could not be reloaded`)
  }

  return Response.json({ server: serializeServerSnapshot(name, updated) })
}

async function deleteServer(name: string, url: URL): Promise<Response> {
  const scope = parseScopeParam(url.searchParams.get('scope'))
  const existing = getMcpConfigByName(name)
  if (!existing) {
    throw ApiError.notFound(`MCP server not found: ${name}`)
  }

  if (!EDITABLE_SCOPES.has(scope)) {
    throw ApiError.badRequest(`MCP server "${name}" cannot be removed from scope "${scope}"`)
  }

  try {
    await removeMcpConfig(name, scope)
  } catch (error) {
    // Report why the config file could not be rewritten. Falling through to the
    // generic handler would surface an opaque 500 with no actionable detail.
    throw ApiError.badRequest(error instanceof Error ? error.message : String(error))
  }

  cleanupSecureStorage(name, existing)
  await clearServerCache(name, existing).catch(() => {})

  return Response.json({ ok: true })
}

// Serialize enable probes so a stale probe's cleanup cannot close the next
// enable's connection. Persisting a disable never waits behind a slow probe.
const enableProbeQueues = new Map<string, Promise<Response>>()

async function syncMcpActionToSessions(
  sessionId: string | undefined,
  server: McpServerIdentity,
  action: McpSessionAction,
): Promise<McpSessionSyncDto> {
  const sessionIds = [...new Set([
    ...(sessionId ? [sessionId] : []),
    ...conversationService.getActiveSessions(),
  ])]
  const results = await Promise.all(sessionIds.map(id => syncMcpActionToSession(id, server, action)))
  const failure = results.find(result => result.reason === 'failed')
  return failure ?? (sessionId ? results[sessionIds.indexOf(sessionId)]! : { applied: false, reason: 'no_session' })
}

async function toggleServer(name: string, sessionId?: string): Promise<Response> {
  const existing = await resolveServerForRuntimeAction(name)
  if (!existing) {
    throw ApiError.notFound(`MCP server not found: ${name}`)
  }

  const serverIdentity = getServerIdentity(name, existing)
  const enabled = isMcpServerDisabledForExecution(name)
  setMcpServerEnabled(name, enabled)
  if (!enabled) await clearServerCache(name, existing).catch(() => {})
  const sessionSync = await syncMcpActionToSessions(sessionId, serverIdentity, {
    subtype: 'mcp_toggle', serverName: name, enabled, alreadyPersisted: true,
  })

  if (!enabled) {
    const updated = serializeServerSnapshot(name, existing)
    return Response.json({ server: updated, sessionSync })
  }

  const key = JSON.stringify([getProjectPathForConfig(getCwd()), name])
  const previous = enableProbeQueues.get(key)
  const next = (previous ?? Promise.resolve()).catch(() => {}).then(async () => {
    if (isMcpServerDisabledForExecution(name)) {
      return Response.json({ server: serializeServerSnapshot(name, existing), sessionSync })
    }
    await clearServerCache(name, existing).catch(() => {})
    const updated = await serializeServerWithLiveStatus(name, existing)
    return Response.json({ server: updated, sessionSync })
  })
  enableProbeQueues.set(key, next)
  void next.finally(() => {
    if (enableProbeQueues.get(key) === next) enableProbeQueues.delete(key)
  }).catch(() => {})
  return next
}

async function reconnectServer(name: string, sessionId?: string): Promise<Response> {
  const existing = await resolveServerForRuntimeAction(name)
  if (!existing) {
    throw ApiError.notFound(`MCP server not found: ${name}`)
  }

  const hostPreflightStatus = await getHostPreflightStatus(existing, !isMcpServerDisabled(name))
  if (hostPreflightStatus) {
    await clearServerCache(name, existing).catch(() => {})
    return Response.json({
      server: buildServerDto(name, existing, hostPreflightStatus),
    })
  }

  const result = await reconnectMcpServerImpl(name, existing)
  await clearServerCache(name, existing).catch(() => {})

  // The settings probe runs in the server process. Each active conversation
  // owns a separate CLI connection and tool pool, so it must reconnect too.
  const sessionSync = await syncMcpActionToSessions(sessionId, getServerIdentity(name, existing), {
    subtype: 'mcp_reconnect', serverName: name,
  })

  const server = await serializeServerWithLiveStatus(name, existing)
  const statusDetail =
    result.client.type === 'failed' && 'error' in result.client ? result.client.error : undefined

  return Response.json({
    server: {
      ...server,
      ...(statusDetail ? { statusDetail } : {}),
    },
    sessionSync,
  })
}

async function startAuthorizeServer(name: string, sessionId?: string): Promise<Response> {
  pruneExpiredAuthorizeStates()
  const existing = await resolveServerForRuntimeAction(name)
  if (!existing) {
    throw ApiError.notFound(`MCP server not found: ${name}`)
  }
  if (existing.type !== 'http' && existing.type !== 'sse') {
    throw ApiError.badRequest(`OAuth authorization is only supported for HTTP and SSE MCP servers (got "${existing.type ?? 'stdio'}")`)
  }

  const key = getAuthorizeStateKey(name)
  const active = mcpAuthorizeStates.get(key)
  if (
    active &&
    active.controller &&
    (active.status === 'pending' || active.status === 'authorizing' || active.status === 'awaiting-authorization')
  ) {
    return Response.json(toAuthorizeStatusDto(active), { status: 202 })
  }

  const controller = new AbortController()
  const entry: McpAuthorizeEntry = {
    status: 'authorizing',
    controller,
    updatedAt: Date.now(),
  }
  mcpAuthorizeStates.set(key, entry)

  const capturedCwd = getCwd()
  const serverIdentity = getServerIdentity(name, existing)
  let resolveInitialSignal!: () => void
  const initialSignal = new Promise<void>((resolve) => {
    resolveInitialSignal = resolve
  })

  const timeoutSignal = AbortSignal.timeout(AUTHORIZE_FLOW_TIMEOUT_MS)
  const flowSignal = AbortSignal.any([controller.signal, timeoutSignal])

  void (async () => {
    try {
      await mcpOAuthRunner(
        name,
        existing,
        (authUrl) => {
          if (mcpAuthorizeStates.get(key) !== entry) return
          let validatedUrl: string
          try {
            validatedUrl = validateOAuthAuthorizationUrl(authUrl)
          } catch (validationError) {
            entry.controller = undefined
            entry.authUrl = undefined
            entry.status = 'failed'
            entry.error = validationError instanceof Error ? validationError.message : 'Invalid OAuth authorization URL'
            entry.updatedAt = Date.now()
            controller.abort()
            resolveInitialSignal()
            return
          }
          entry.authUrl = validatedUrl
          entry.status = 'awaiting-authorization'
          entry.updatedAt = Date.now()
          resolveInitialSignal()
        },
        flowSignal,
        { skipBrowserOpen: true },
      )
      if (mcpAuthorizeStates.get(key) !== entry) return
      entry.controller = undefined
      entry.authUrl = undefined
      await runWithCwdOverride(capturedCwd, async () => {
        await clearServerCache(name, existing).catch(() => {})
        await syncMcpActionToSessions(sessionId, serverIdentity, {
          subtype: 'mcp_reconnect',
          serverName: name,
        }).catch(() => {})
        const server = await serializeServerWithLiveStatus(name, existing).catch(() =>
          serializeServerSnapshot(name, existing),
        )
        entry.server = server
        entry.status = server.status === 'connected' ? 'connected' : 'authorized'
        entry.updatedAt = Date.now()
      })
    } catch (error) {
      if (mcpAuthorizeStates.get(key) !== entry) return
      // Preserve a validation failure error already recorded by onAuthorizationUrl.
      const alreadyFailed = entry.status === 'failed' && Boolean(entry.error)
      entry.controller = undefined
      entry.authUrl = undefined
      entry.status = 'failed'
      if (!alreadyFailed) {
        entry.error = timeoutSignal.aborted
          ? 'OAuth authorization timed out. Try again.'
          : controller.signal.aborted
            ? 'OAuth authorization was cancelled.'
            : sanitizeOAuthError(error)
      }
      entry.updatedAt = Date.now()
    } finally {
      resolveInitialSignal()
    }
  })()

  await Promise.race([
    initialSignal,
    new Promise<void>((resolve) => setTimeout(resolve, AUTHORIZE_INITIAL_WAIT_MS)),
  ])

  const statusCode = entry.status === 'connected' || entry.status === 'authorized' ? 200 : 202
  return Response.json(toAuthorizeStatusDto(entry), { status: statusCode })
}

async function getAuthorizeServerStatus(name: string): Promise<Response> {
  pruneExpiredAuthorizeStates()
  const existing = await resolveServerForRuntimeAction(name)
  if (!existing) {
    throw ApiError.notFound(`MCP server not found: ${name}`)
  }
  const entry = mcpAuthorizeStates.get(getAuthorizeStateKey(name))
  return Response.json(toAuthorizeStatusDto(entry))
}

async function cancelAuthorizeServer(name: string): Promise<Response> {
  const key = getAuthorizeStateKey(name)
  const entry = mcpAuthorizeStates.get(key)
  // Delete BEFORE aborting so the rejected runner catch block sees
  // `mcpAuthorizeStates.get(key) !== entry` and cannot clobber status back to 'failed'.
  mcpAuthorizeStates.delete(key)
  entry?.controller?.abort()
  return Response.json({ status: 'idle' } satisfies McpAuthorizeStatusDto)
}

export async function handleMcpApi(
  req: Request,
  url: URL,
  segments: string[],
): Promise<Response> {
  try {
    enableConfigs()

    const serverName = segments[2] ? decodeURIComponent(segments[2]) : undefined
    const action = segments[3]
    const body =
      req.method === 'POST' || req.method === 'PUT'
        ? await parseJsonBody(req)
        : undefined

    return await runWithCwdOverride(resolveRequestCwd(url, body), async () => {
      if (req.method === 'GET' && serverName === 'project-paths' && !action) {
        return listProjectPathsWithConfiguredMcp()
      }

      if (req.method === 'GET' && !serverName) {
        return listServers()
      }

      if (serverName && action === 'projects') {
        if (req.method === 'GET') return listServerProjects(serverName, url)
        if (req.method === 'PUT') return updateServerProjects(serverName, body ?? {})
      }

      if (req.method === 'GET' && serverName && action === 'status') {
        return getServerStatus(serverName)
      }

      if (req.method === 'POST' && serverName === 'preflight' && !action) {
        return preflightServers(body ?? {})
      }

      if (req.method === 'POST' && !serverName) {
        return createServer(body ?? {})
      }

      if (req.method === 'PUT' && serverName) {
        return updateServer(serverName, body ?? {})
      }

      if (req.method === 'DELETE' && serverName && !action) {
        return deleteServer(serverName, url)
      }

      if (req.method === 'POST' && serverName && action === 'toggle') {
        return toggleServer(serverName, optionalString(body?.sessionId))
      }

      if (req.method === 'POST' && serverName && action === 'reconnect') {
        return reconnectServer(serverName, optionalString(body?.sessionId))
      }

      if (serverName && action === 'authorize') {
        if (req.method === 'POST') {
          return startAuthorizeServer(serverName, optionalString(body?.sessionId))
        }
        if (req.method === 'GET') {
          return getAuthorizeServerStatus(serverName)
        }
        if (req.method === 'DELETE') {
          return cancelAuthorizeServer(serverName)
        }
      }

      throw new ApiError(405, `Method ${req.method} not allowed`, 'METHOD_NOT_ALLOWED')
    })
  } catch (error) {
    return errorResponse(error)
  }
}
