import { randomUUID } from 'node:crypto'
import { existsSync, readdirSync, readFileSync, realpathSync, rmSync, statSync } from 'node:fs'
import { basename, isAbsolute, join, relative, resolve, sep } from 'node:path'
import type {
  ConnectorAction,
  ConnectorActionOptions,
  ConnectorAdapter,
  ConnectorConfiguration,
  ConnectorDefinition,
  ConnectorDto,
  ConnectorImportFormat,
  ConnectorImportPreviewResult,
  ConnectorInstallation,
  ConnectorPluginComponents,
  ConnectorPluginMcpServer,
  ConnectorSkillInfo,
  ConnectorToolInfo,
  ConnectorUserConfigField,
  CustomConnectorInput,
  CustomConnectorRecord,
  RemoteConnectorAuthMode,
  RemoteConnectorRecipe,
} from '../../services/connectors/types.js'
import {
  createCustomConnectorAdapter,
  getCustomUserConfigSchema,
  saveCustomConnectorConfiguration,
} from '../../services/connectors/customAdapter.js'
import {
  CUSTOM_CONNECTOR_MARKETPLACE,
  createCustomConnector,
  customRecordToDefinition,
  getCustomConnector,
  listCustomConnectors,
  removeCustomConnector,
  sanitizeCustomConnectorId,
  setCustomConnectorDisabledTools,
  updateCustomConnector,
} from '../../services/connectors/customRegistry.js'
import {
  buildHttpApiBridgeAuth,
  materializeHttpApiBridge,
  validateHttpApiSpec,
} from '../../services/connectors/httpApiBridge.js'
import {
  previewConnectorImport,
  sanitizeConnectorImportPreview,
} from '../../services/connectors/importers.js'
import {
  BUILTIN_CONNECTOR_MARKETPLACE,
  type InstallConnectorPluginOptions,
} from '../../services/connectors/pluginBridge.js'
import { getRemoteCatalogEntry, getRemoteRecipe } from '../../services/connectors/remoteCatalog.js'
import {
  getAvailableRemoteAuthModes,
  getRemoteEndpointForAuthMode,
  resolveRemoteRecipe,
} from '../../services/connectors/remoteConnector.js'
import {
  approveTrust as approveTrustEntry,
  computeConnectorTrustHash,
  getTrustState,
  revokeTrust,
} from '../../services/connectors/trustStore.js'
import { clearAllServerOAuthStateByName } from '../../services/mcp/auth.js'
import { classifyMcpConnectionError, McpConnectionError } from '../../services/mcp/connectionErrors.js'
import { isEnabledPluginSettingValue } from '../../utils/plugins/dependencyResolver.js'
import { loadInstalledPluginsV2 } from '../../utils/plugins/installedPluginsManager.js'
import {
  normalizePortablePluginManifest,
  type PluginManifestFormat,
} from '../../utils/plugins/pluginLoader.js'
import {
  clearPluginOptionsCache,
  deletePluginOptions,
  getPluginOptionSummary,
  type PluginOptionSchema,
} from '../../utils/plugins/pluginOptionsStorage.js'
import { getSettingsForSource } from '../../utils/settings/settings.js'
import { resetSettingsCache } from '../../utils/settings/settingsCache.js'
import { ConnectorsPersistence, type ConnectorRecord } from './connectorsPersistence.js'

export class ConnectorServiceError extends Error {
  constructor(public statusCode: number, message: string) {
    super(message)
  }
  static notFound(message: string) {
    return new ConnectorServiceError(404, message)
  }
  static conflict(message: string) {
    return new ConnectorServiceError(409, message)
  }
  static badRequest(message: string) {
    return new ConnectorServiceError(400, message)
  }
  static forbidden(message: string) {
    return new ConnectorServiceError(403, message)
  }
}

type Bridge = {
  installConnectorPlugin(
    def: ConnectorDefinition,
    installation: ConnectorInstallation,
    options?: InstallConnectorPluginOptions,
  ): Promise<void>
  setConnectorPluginEnabled(def: ConnectorDefinition, enabled: boolean): Promise<void>
  removeConnectorPlugin(def: ConnectorDefinition): Promise<void>
  isConnectorPluginReady(def: ConnectorDefinition): Promise<boolean>
  reloadConnectorSessions(sessionId?: string, requiredConnector?: ConnectorDefinition): Promise<void>
}

export type ConnectorOptionStore = {
  getSummary(
    pluginId: string,
    schema?: PluginOptionSchema,
  ): {
    configuredFields: Record<string, string | number | boolean>
    configuredSecretKeys: string[]
  }
  saveCustomConfiguration(record: CustomConnectorRecord, configuration: ConnectorConfiguration): void
  deleteOptions(pluginId: string): void
}

export type ConnectorImportCommitPayload =
  | {
      items: CustomConnectorInput[]
      autoApproveTrust?: boolean
      secretsByIndex?: Record<number, Record<string, string>>
      selectedIndices?: number[]
    }
  | {
      content: string
      format?: ConnectorImportFormat
      autoApproveTrust?: boolean
      secretsByIndex?: Record<number, Record<string, string>>
      selectedIndices?: number[]
    }

export type ConnectorImportCommitResult = {
  items: ConnectorDto[]
  warnings: string[]
  errors: string[]
}

export type ConnectorServiceDependencies = {
  definitions: readonly ConnectorDefinition[]
  createAdapter(
    def: ConnectorDefinition,
    root: string,
    options?: { authMode?: RemoteConnectorAuthMode },
  ): ConnectorAdapter
  createCustomAdapter?(record: CustomConnectorRecord, root: string): ConnectorAdapter
  bridge: Bridge
  root: string
  platform?: string
  includeInstalledPlugins?: boolean
  readEnabledPlugins?: () => Record<string, unknown> | undefined
  listExternalPlugins?: (connectedUrls: ReadonlyMap<string, ConnectorDto>) => ConnectorDto[]
  optionStore?: ConnectorOptionStore
}

const defaultOptionStore: ConnectorOptionStore = {
  getSummary(pluginId, schema) {
    clearPluginOptionsCache()
    return getPluginOptionSummary(pluginId, schema)
  },
  saveCustomConfiguration(record, configuration) {
    saveCustomConnectorConfiguration(record, configuration)
    clearPluginOptionsCache()
  },
  deleteOptions(pluginId) {
    deletePluginOptions(pluginId)
    clearPluginOptionsCache()
  },
}

const MANAGED_MARKETPLACES = new Set([
  BUILTIN_CONNECTOR_MARKETPLACE,
  CUSTOM_CONNECTOR_MARKETPLACE,
])

function normalizeEndpointUrl(raw?: string): string | null {
  if (!raw || typeof raw !== 'string') return null
  const trimmed = raw.trim()
  if (!trimmed || trimmed.includes('${')) return null
  try {
    const parsed = new URL(trimmed)
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null
    const pathname = parsed.pathname.length > 1 ? parsed.pathname.replace(/\/+$/, '') : ''
    return `${parsed.origin.toLowerCase()}${pathname}`
  } catch {
    return null
  }
}

const VALID_USER_CONFIG_TYPES = new Set<ConnectorUserConfigField['type']>([
  'string',
  'number',
  'boolean',
  'directory',
  'file',
])

function normalizePluginUserConfigSchema(raw: unknown): PluginOptionSchema | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined
  const schema: PluginOptionSchema = {}
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    if (!key || key === '__proto__' || key === 'constructor' || key === 'prototype') continue
    if (!value || typeof value !== 'object' || Array.isArray(value)) continue
    const rec = value as Record<string, unknown>
    if (typeof rec.type !== 'string' || !VALID_USER_CONFIG_TYPES.has(rec.type as ConnectorUserConfigField['type'])) {
      continue
    }
    const defaultVal =
      typeof rec.default === 'string' ||
      typeof rec.default === 'number' ||
      typeof rec.default === 'boolean'
        ? rec.default
        : undefined
    const options = Array.isArray(rec.options)
      ? rec.options.filter((opt): opt is string => typeof opt === 'string')
      : undefined
    schema[key] = {
      type: rec.type as PluginOptionSchema[string]['type'],
      title: typeof rec.title === 'string' && rec.title.trim() ? rec.title.trim() : key,
      description: typeof rec.description === 'string' ? rec.description : '',
      ...(typeof rec.required === 'boolean' ? { required: rec.required } : {}),
      ...(typeof rec.sensitive === 'boolean' ? { sensitive: rec.sensitive } : {}),
      ...(defaultVal !== undefined ? { default: defaultVal } : {}),
      ...(options && options.length > 0 ? { options } : {}),
      ...(typeof rec.placeholder === 'string' ? { placeholder: rec.placeholder } : {}),
    }
  }
  return Object.keys(schema).length > 0 ? schema : undefined
}

function schemaToUserConfigFields(schema?: PluginOptionSchema): ConnectorUserConfigField[] {
  if (!schema || typeof schema !== 'object' || Array.isArray(schema)) return []
  const fields: ConnectorUserConfigField[] = []
  for (const [key, def] of Object.entries(schema)) {
    if (!def || typeof def !== 'object' || Array.isArray(def)) continue
    if (typeof def.type !== 'string' || !VALID_USER_CONFIG_TYPES.has(def.type)) continue
    fields.push({
      key,
      type: def.type,
      title: typeof def.title === 'string' && def.title.trim() ? def.title : key,
      ...(typeof def.description === 'string' && def.description ? { description: def.description } : {}),
      ...(typeof def.required === 'boolean' ? { required: def.required } : {}),
      ...(typeof def.sensitive === 'boolean' ? { sensitive: def.sensitive } : {}),
      ...(def.default !== undefined && typeof def.default !== 'object' ? { default: def.default } : {}),
      ...(Array.isArray((def as { options?: unknown }).options)
        ? { options: ((def as { options: unknown[] }).options).filter((opt): opt is string => typeof opt === 'string') }
        : {}),
      ...(typeof (def as { placeholder?: unknown }).placeholder === 'string'
        ? { placeholder: (def as { placeholder: string }).placeholder }
        : {}),
    })
  }
  return fields
}

const PORTABLE_MANIFEST_CANDIDATES: ReadonlyArray<{
  rel: string
  format: PluginManifestFormat
}> = [
  { rel: '.claude-plugin/plugin.json', format: 'claude' },
  { rel: 'plugin.json', format: 'agent-plugins' },
  { rel: '.codex-plugin/plugin.json', format: 'codex' },
  { rel: '.cursor-plugin/plugin.json', format: 'cursor' },
]

const DEFAULT_CONNECTOR_SETUP_ERROR = 'Connector setup failed. Retry or check the connection.'
const MAX_CONNECTOR_ERROR_LENGTH = 280

function sanitizeConnectorErrorMessage(
  rawMessage: string,
  configuration?: ConnectorConfiguration,
): string | null {
  let cleaned = rawMessage.replace(/\s+/g, ' ').trim()
  if (!cleaned) return null

  if (configuration) {
    for (const [key, value] of Object.entries(configuration)) {
      if (typeof value !== 'string') continue
      const trimmed = value.trim()
      const isSensitiveKey = /token|key|secret|password|passwd|auth|credential|cookie|private/i.test(key)
      const minLen = isSensitiveKey ? 4 : 8
      if (trimmed.length < minLen) continue
      const candidates = new Set([value, trimmed].filter((v) => v.length >= minLen))
      for (const secret of candidates) {
        if (cleaned.includes(secret)) {
          cleaned = cleaned.split(secret).join('[REDACTED]')
        }
      }
    }
  }

  cleaned = cleaned
    .replace(/(?:authorization\s*[:=]\s*)?(?:bearer|basic)\s+[^\s,;'"`]+/gi, '[REDACTED]')
    .replace(/\b(?:sk|pk|rk|ak)[_-][A-Za-z0-9._-]{8,}\b/g, '[REDACTED]')
    .replace(
      /\b(?:ghp_|gho_|ghu_|ghs_|ghr_|github_pat_|glpat-|xox[baprs]-|AIza[0-9A-Za-z_-]{16,}|AKIA[0-9A-Z]{16}|ya29\.[0-9A-Za-z_-]{10,}|eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}(?:\.[A-Za-z0-9_-]*)?)[A-Za-z0-9._-]*\b/g,
      '[REDACTED]',
    )
    .replace(
      /\b(?:api[_-]?key|apikey|access[_-]?token|refresh[_-]?token|auth[_-]?token|client[_-]?secret|password|passwd|secret|token|private[_-]?key)\s*[:=]\s*['"]?[^\s,;'"`]+['"]?/gi,
      '[REDACTED]',
    )
    .replace(/([?&](?:api[_-]?key|apikey|token|access_token|secret|key|password|auth)=)[^&#\s]+/gi, '$1[REDACTED]')
    .replace(
      /\b[A-Za-z0-9_.-]*(?:(?:secret|private|passwd|password|token)[_-][A-Za-z0-9_.-]+|[A-Za-z0-9_.-]+[_-](?:secret|token|password|passwd|api[_-]?key|private[_-]?key))\b/gi,
      '[REDACTED]',
    )
    .replace(/\s+/g, ' ')
    .trim()

  const meaningful = cleaned.replace(/\[REDACTED\]/g, '').replace(/[\s:;,.!?()[\]{}'"`-]+/g, '')
  if (!meaningful) return null

  if (cleaned.length > MAX_CONNECTOR_ERROR_LENGTH) {
    return `${cleaned.slice(0, MAX_CONNECTOR_ERROR_LENGTH - 3).trimEnd()}...`
  }
  return cleaned
}

function resolveContainedPluginFileSync(pluginRoot: string, relPath: string): string | null {
  if (!relPath || isAbsolute(relPath) || relPath.includes('\0')) return null
  const absRoot = resolve(pluginRoot)
  const candidate = resolve(absRoot, relPath)
  const rel = relative(absRoot, candidate)
  if (!rel || rel.startsWith('..') || isAbsolute(rel)) return null
  if (!existsSync(candidate)) return null
  try {
    const realRoot = realpathSync(absRoot)
    const realCandidate = realpathSync(candidate)
    if (realCandidate !== realRoot && !realCandidate.startsWith(realRoot + sep)) {
      return null
    }
    if (!statSync(realCandidate).isFile()) return null
    return realCandidate
  } catch {
    return null
  }
}

function resolveContainedPluginDirSync(pluginRoot: string, relPath: string): string | null {
  if (!relPath || isAbsolute(relPath) || relPath.includes('\0')) return null
  const absRoot = resolve(pluginRoot)
  const candidate = resolve(absRoot, relPath)
  const rel = relative(absRoot, candidate)
  if (rel.startsWith('..') || isAbsolute(rel)) return null
  if (!existsSync(candidate)) return null
  try {
    const realRoot = realpathSync(absRoot)
    const realCandidate = realpathSync(candidate)
    if (realCandidate !== realRoot && !realCandidate.startsWith(realRoot + sep)) {
      return null
    }
    if (!statSync(realCandidate).isDirectory()) return null
    return realCandidate
  } catch {
    return null
  }
}

function resolvePluginManifestPathSync(
  installPath: string,
): { manifestPath: string, format: PluginManifestFormat } | null {
  for (const candidate of PORTABLE_MANIFEST_CANDIDATES) {
    const safePath = resolveContainedPluginFileSync(installPath, candidate.rel)
    if (safePath) {
      return { manifestPath: safePath, format: candidate.format }
    }
  }
  return null
}

function safeHttpsHomepage(raw: unknown): string | undefined {
  if (typeof raw !== 'string' || !raw.trim()) return undefined
  try {
    const url = new URL(raw.trim())
    if (url.protocol !== 'https:' || url.username || url.password) return undefined
    return url.href
  } catch {
    return undefined
  }
}

function extractEnvVarPlaceholders(value: unknown): string[] {
  const vars = new Set<string>()
  const scan = (input: unknown) => {
    if (typeof input === 'string') {
      // Only extract required ${VAR} placeholders without a :-default fallback,
      // matching expandEnvVarsInString in src/services/mcp/envExpansion.ts.
      for (const match of input.matchAll(/\$\{([A-Za-z_][A-Za-z0-9_]*)\}/g)) {
        const name = match[1]
        if (name && name !== 'CLAUDE_PLUGIN_ROOT' && name !== 'CLAUDE_PLUGIN_DATA') {
          vars.add(name)
        }
      }
      return
    }
    if (Array.isArray(input)) {
      for (const item of input) scan(item)
      return
    }
    if (input && typeof input === 'object') {
      for (const v of Object.values(input as Record<string, unknown>)) scan(v)
    }
  }
  scan(value)
  return [...vars]
}

function readPluginMcpEndpoints(installPath: string, manifestMcpServers: unknown, pluginName: string): {
  hasMcp: boolean
  serverCount: number
  remoteUrls: string[]
  transport?: 'http' | 'sse' | 'stdio'
  servers: ConnectorPluginMcpServer[]
} {
  const remoteUrls: string[] = []
  const seenUrls = new Set<string>()
  const serversByName = new Map<string, ConnectorPluginMcpServer>()
  let transport: 'http' | 'sse' | 'stdio' | undefined

  const inspectServersMap = (servers: unknown, wrapped: boolean) => {
    if (!servers || typeof servers !== 'object' || Array.isArray(servers)) return
    for (const [serverName, cfg] of Object.entries(servers as Record<string, unknown>)) {
      if (!cfg || typeof cfg !== 'object' || Array.isArray(cfg)) continue
      const rec = cfg as Record<string, unknown>
      const looksLikeMcpServer =
        typeof rec.url === 'string' ||
        typeof rec.command === 'string' ||
        typeof rec.type === 'string'
      if (!wrapped && !looksLikeMcpServer) continue
      const requiresEnvVars = extractEnvVarPlaceholders({
        url: rec.url,
        headers: rec.headers,
        env: rec.env,
        args: rec.args,
      })
      const missingEnvVars = requiresEnvVars.filter((varName) => !process.env[varName]?.trim())
      const headers = rec.headers && typeof rec.headers === 'object' && !Array.isArray(rec.headers)
        ? (rec.headers as Record<string, unknown>)
        : undefined
      const authHeaderEntries = headers
        ? Object.entries(headers).filter(
            ([k, v]) =>
              /^(?:authorization|x-api-key|api-key|open-authorization)$/i.test(k) &&
              typeof v === 'string' &&
              v.trim().length > 0,
          )
        : []
      const hasAuthHeader = authHeaderEntries.length > 0
      const hasStaticAuthHeader = authHeaderEntries.some(([, v]) => !(v as string).includes('${'))
      if (typeof rec.url === 'string') {
        const normalized = normalizeEndpointUrl(rec.url)
        if (normalized && !seenUrls.has(normalized)) {
          seenUrls.add(normalized)
          remoteUrls.push(normalized)
        }
        const serverTransport: 'http' | 'sse' = rec.type === 'sse' ? 'sse' : 'http'
        if (!transport) {
          transport = serverTransport
        }
        serversByName.set(serverName, {
          name: serverName,
          runtimeName: `plugin:${pluginName}:${serverName}`,
          transport: serverTransport,
          ...(normalized ? { url: normalized } : {}),
          ...(requiresEnvVars.length > 0 ? { requiresEnvVars, missingEnvVars } : {}),
          ...(hasStaticAuthHeader ? { hasStaticAuthHeader } : {}),
          ...(hasAuthHeader ? { hasAuthHeader } : {}),
        })
      } else if (typeof rec.command === 'string') {
        if (!transport) {
          transport = 'stdio'
        }
        serversByName.set(serverName, {
          name: serverName,
          runtimeName: `plugin:${pluginName}:${serverName}`,
          transport: 'stdio',
          ...(requiresEnvVars.length > 0 ? { requiresEnvVars, missingEnvVars } : {}),
        })
      }
    }
  }

  const readContainedJsonFile = (relPath: string) => {
    const safePath = resolveContainedPluginFileSync(installPath, relPath)
    if (!safePath) return
    try {
      const parsed = JSON.parse(readFileSync(safePath, 'utf8')) as Record<string, unknown>
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        if (parsed.mcpServers && typeof parsed.mcpServers === 'object' && !Array.isArray(parsed.mcpServers)) {
          inspectServersMap(parsed.mcpServers, true)
        } else {
          inspectServersMap(parsed, false)
        }
      }
    } catch {
      // Ignore malformed third-party MCP files during discovery
    }
  }

  if (typeof manifestMcpServers === 'string') {
    readContainedJsonFile(manifestMcpServers)
  } else if (Array.isArray(manifestMcpServers)) {
    for (const item of manifestMcpServers) {
      if (typeof item === 'string') readContainedJsonFile(item)
      else if (item && typeof item === 'object') inspectServersMap(item, true)
    }
  } else if (manifestMcpServers && typeof manifestMcpServers === 'object') {
    inspectServersMap(manifestMcpServers, true)
  }

  // Also check standard .mcp.json and portable root mcp.json
  readContainedJsonFile('.mcp.json')
  readContainedJsonFile('mcp.json')

  const servers = [...serversByName.values()]
  return { hasMcp: servers.length > 0, serverCount: servers.length, remoteUrls, transport, servers }
}

function readPluginSkills(installPath: string, manifestSkills?: unknown): ConnectorSkillInfo[] {
  const skills: ConnectorSkillInfo[] = []
  const seenFiles = new Set<string>()

  const pushSkillFile = (relPath: string, fallbackName: string) => {
    const safeSkillFile = resolveContainedPluginFileSync(installPath, relPath)
    if (!safeSkillFile || seenFiles.has(safeSkillFile)) return
    seenFiles.add(safeSkillFile)
    try {
      const content = readFileSync(safeSkillFile, 'utf8')
      const nameMatch = content.match(/^name:\s*(.+)$/m)
      const descMatch = content.match(/^description:\s*(.+)$/m)
      const name = nameMatch?.[1]?.trim().replace(/^['"]|['"]$/g, '') || fallbackName
      const description = descMatch?.[1]?.trim().replace(/^['"]|['"]$/g, '')
      skills.push({
        name,
        ...(description ? { description } : {}),
      })
    } catch {
      // Ignore unreadable skill files during discovery
    }
  }

  const scanSkillsDir = (relDir: string) => {
    const safeDir = resolveContainedPluginDirSync(installPath, relDir)
    if (!safeDir) return
    // Single skill directory containing SKILL.md directly
    pushSkillFile(join(relDir, 'SKILL.md'), basename(safeDir))
    try {
      const entries = readdirSync(safeDir)
      for (const entry of entries) {
        pushSkillFile(join(relDir, entry, 'SKILL.md'), entry)
      }
    } catch {
      // Ignore unreadable directories
    }
  }

  scanSkillsDir('skills')
  if (typeof manifestSkills === 'string') {
    scanSkillsDir(manifestSkills)
  } else if (Array.isArray(manifestSkills)) {
    for (const item of manifestSkills) {
      if (typeof item === 'string') scanSkillsDir(item)
    }
  }

  return skills
}

function collectContainedMarkdownFilesSync(
  realRoot: string,
  dirPath: string,
  outFiles: Set<string>,
  depth = 0,
): void {
  if (depth > 5) return
  let entries: string[]
  try {
    entries = readdirSync(dirPath)
  } catch {
    return
  }
  for (const entry of entries) {
    const full = join(dirPath, entry)
    let realEntry: string
    try {
      realEntry = realpathSync(full)
      if (realEntry !== realRoot && !realEntry.startsWith(realRoot + sep)) {
        continue
      }
      const stat = statSync(realEntry)
      if (stat.isDirectory()) {
        collectContainedMarkdownFilesSync(realRoot, realEntry, outFiles, depth + 1)
      } else if (stat.isFile() && entry.toLowerCase().endsWith('.md')) {
        outFiles.add(realEntry)
      }
    } catch {
      continue
    }
  }
}

function countPluginCommands(installPath: string, manifestCommands: unknown): number {
  let realRoot: string
  try {
    realRoot = realpathSync(resolve(installPath))
  } catch {
    return 0
  }
  const files = new Set<string>()
  let inlineCount = 0

  const standardDir = resolveContainedPluginDirSync(installPath, 'commands')
  if (standardDir) {
    collectContainedMarkdownFilesSync(realRoot, standardDir, files)
  }

  const inspectPath = (relPath: string) => {
    const safeFile = resolveContainedPluginFileSync(installPath, relPath)
    if (safeFile) {
      files.add(safeFile)
      return
    }
    const safeDir = resolveContainedPluginDirSync(installPath, relPath)
    if (safeDir) {
      collectContainedMarkdownFilesSync(realRoot, safeDir, files)
    }
  }

  if (typeof manifestCommands === 'string') {
    inspectPath(manifestCommands)
  } else if (Array.isArray(manifestCommands)) {
    for (const item of manifestCommands) {
      if (typeof item === 'string') inspectPath(item)
    }
  } else if (manifestCommands && typeof manifestCommands === 'object') {
    for (const meta of Object.values(manifestCommands as Record<string, unknown>)) {
      if (!meta || typeof meta !== 'object' || Array.isArray(meta)) continue
      const rec = meta as Record<string, unknown>
      if (typeof rec.source === 'string') {
        const safeFile = resolveContainedPluginFileSync(installPath, rec.source)
        if (safeFile) files.add(safeFile)
      } else if (typeof rec.content === 'string' && rec.content.trim().length > 0) {
        inlineCount++
      }
    }
  }

  return files.size + inlineCount
}

function countPluginAgents(installPath: string, manifestAgents: unknown): number {
  let realRoot: string
  try {
    realRoot = realpathSync(resolve(installPath))
  } catch {
    return 0
  }
  const files = new Set<string>()

  const standardDir = resolveContainedPluginDirSync(installPath, 'agents')
  if (standardDir) {
    collectContainedMarkdownFilesSync(realRoot, standardDir, files)
  }

  const inspectPath = (relPath: string) => {
    const safeFile = resolveContainedPluginFileSync(installPath, relPath)
    if (safeFile) {
      files.add(safeFile)
      return
    }
    const safeDir = resolveContainedPluginDirSync(installPath, relPath)
    if (safeDir) {
      collectContainedMarkdownFilesSync(realRoot, safeDir, files)
    }
  }

  if (typeof manifestAgents === 'string') {
    inspectPath(manifestAgents)
  } else if (Array.isArray(manifestAgents)) {
    for (const item of manifestAgents) {
      if (typeof item === 'string') inspectPath(item)
    }
  }

  return files.size
}

function countHooksInConfig(raw: unknown): number {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return 0
  const obj = raw as Record<string, unknown>
  const hooksMap =
    obj.hooks && typeof obj.hooks === 'object' && !Array.isArray(obj.hooks)
      ? (obj.hooks as Record<string, unknown>)
      : obj
  let count = 0
  for (const matchers of Object.values(hooksMap)) {
    if (!Array.isArray(matchers)) continue
    for (const matcher of matchers) {
      if (!matcher || typeof matcher !== 'object') continue
      const actions = (matcher as { hooks?: unknown }).hooks
      if (Array.isArray(actions)) {
        count += actions.length
      } else {
        count += 1
      }
    }
  }
  return count
}

function countPluginHooks(installPath: string, manifestHooks: unknown): number {
  const seenFiles = new Set<string>()
  let count = 0

  const inspectFile = (relPath: string) => {
    const safeFile = resolveContainedPluginFileSync(installPath, relPath)
    if (!safeFile || seenFiles.has(safeFile)) return
    seenFiles.add(safeFile)
    try {
      const parsed = JSON.parse(readFileSync(safeFile, 'utf8')) as unknown
      count += countHooksInConfig(parsed)
    } catch {
      // Ignore malformed hooks files during discovery
    }
  }

  inspectFile('hooks/hooks.json')

  const specs = Array.isArray(manifestHooks)
    ? manifestHooks
    : manifestHooks !== undefined
      ? [manifestHooks]
      : []
  for (const spec of specs) {
    if (typeof spec === 'string') {
      inspectFile(spec)
    } else if (spec && typeof spec === 'object' && !Array.isArray(spec)) {
      count += countHooksInConfig(spec)
    }
  }

  return count
}

function countPluginLspServers(installPath: string, manifestLspServers: unknown): number {
  const serverNames = new Set<string>()

  const inspectMap = (raw: unknown) => {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return
    const obj = raw as Record<string, unknown>
    const map =
      obj.lspServers && typeof obj.lspServers === 'object' && !Array.isArray(obj.lspServers)
        ? (obj.lspServers as Record<string, unknown>)
        : obj
    for (const [name, cfg] of Object.entries(map)) {
      if (cfg && typeof cfg === 'object' && !Array.isArray(cfg)) {
        serverNames.add(name)
      }
    }
  }

  const inspectFile = (relPath: string) => {
    const safeFile = resolveContainedPluginFileSync(installPath, relPath)
    if (!safeFile) return
    try {
      const parsed = JSON.parse(readFileSync(safeFile, 'utf8')) as unknown
      inspectMap(parsed)
    } catch {
      // Ignore malformed LSP files during discovery
    }
  }

  inspectFile('.lsp.json')

  const specs = Array.isArray(manifestLspServers)
    ? manifestLspServers
    : manifestLspServers !== undefined
      ? [manifestLspServers]
      : []
  for (const spec of specs) {
    if (typeof spec === 'string') {
      inspectFile(spec)
    } else if (spec && typeof spec === 'object' && !Array.isArray(spec)) {
      inspectMap(spec)
    }
  }

  return serverNames.size
}

function resolveInstalledPluginEnabled(
  pluginId: string,
  scope: 'user' | 'project' | 'local',
  projectPath: string | undefined,
  userEnabledPlugins: Record<string, unknown>,
): boolean {
  let effective: unknown = userEnabledPlugins[pluginId]
  if ((scope === 'project' || scope === 'local') && projectPath) {
    try {
      const projectVal = getSettingsForSource('projectSettings', projectPath)?.enabledPlugins?.[pluginId]
      if (projectVal !== undefined) effective = projectVal
    } catch {
      // Ignore unreadable project settings
    }
    try {
      const localVal = getSettingsForSource('localSettings', projectPath)?.enabledPlugins?.[pluginId]
      if (localVal !== undefined) effective = localVal
    } catch {
      // Ignore unreadable local settings
    }
  }
  return isEnabledPluginSettingValue(effective)
}

function discoverThirdPartyPluginConnectors(
  existingPluginIds: ReadonlySet<string>,
  connectedUrls: ReadonlyMap<string, ConnectorDto>,
  optionStore: ConnectorOptionStore,
  userEnabledPluginsSnapshot?: Record<string, unknown> | null,
): ConnectorDto[] {
  let installedV2
  try {
    installedV2 = loadInstalledPluginsV2()
  } catch {
    return []
  }
  let enabledPlugins: Record<string, unknown>
  if (userEnabledPluginsSnapshot !== undefined && userEnabledPluginsSnapshot !== null) {
    enabledPlugins = userEnabledPluginsSnapshot
  } else {
    try {
      resetSettingsCache()
      enabledPlugins = (getSettingsForSource('userSettings')?.enabledPlugins as Record<string, unknown> | undefined) ?? {}
    } catch {
      enabledPlugins = {}
    }
  }
  const results: ConnectorDto[] = []

  for (const [pluginId, entries] of Object.entries(installedV2.plugins)) {
    try {
      if (!entries?.length) continue
      if (existingPluginIds.has(pluginId)) continue
      const atIndex = pluginId.lastIndexOf('@')
      const pluginName = atIndex > 0 ? pluginId.slice(0, atIndex) : pluginId
      const marketplace = atIndex > 0 ? pluginId.slice(atIndex + 1) : ''
      if (MANAGED_MARKETPLACES.has(marketplace)) continue

      const entry = entries.find((item) => item?.installPath && existsSync(item.installPath)) ?? entries[0]!
      const installPath = entry?.installPath
      if (!installPath || !existsSync(installPath)) continue

      let manifest: Record<string, unknown> = {}
      try {
        const resolved = resolvePluginManifestPathSync(installPath)
        if (resolved) {
          const raw = JSON.parse(readFileSync(resolved.manifestPath, 'utf8')) as Record<string, unknown>
          const normalized = normalizePortablePluginManifest(raw, {
            fallbackName: pluginName,
            format: resolved.format,
          })
          if (normalized && typeof normalized === 'object' && !Array.isArray(normalized)) {
            manifest = normalized as Record<string, unknown>
          }
        }
      } catch {
        manifest = {}
      }

      const displayName = typeof manifest.name === 'string' && manifest.name.trim() ? manifest.name.trim() : pluginName
      const mcpInfo = readPluginMcpEndpoints(installPath, manifest.mcpServers, displayName)
      const skills = readPluginSkills(installPath, manifest.skills)
      const pluginComponents: ConnectorPluginComponents = {
        skills: skills.length,
        commands: countPluginCommands(installPath, manifest.commands),
        agents: countPluginAgents(installPath, manifest.agents),
        hooks: countPluginHooks(installPath, manifest.hooks),
        mcpServers: mcpInfo.serverCount,
        lspServers: countPluginLspServers(installPath, manifest.lspServers),
      }

      const pluginScope: 'user' | 'project' | 'local' =
        entry.scope === 'project' || entry.scope === 'local' ? entry.scope : 'user'
      const pluginProjectPath =
        typeof entry.projectPath === 'string' && entry.projectPath.trim()
          ? entry.projectPath.trim()
          : undefined
      const enabled = resolveInstalledPluginEnabled(
        pluginId,
        pluginScope,
        pluginProjectPath,
        enabledPlugins,
      )
      const schema = normalizePluginUserConfigSchema(manifest.userConfig)
      const userConfigFields = schemaToUserConfigFields(schema)
      let summary: {
        configuredFields: Record<string, string | number | boolean>
        configuredSecretKeys: string[]
      } = { configuredFields: {}, configuredSecretKeys: [] }
      try {
        summary = optionStore.getSummary(pluginId, schema)
      } catch {
        // Keep plugin discoverable even if option storage is unreadable
      }
      const configuredSecretSet = new Set(summary.configuredSecretKeys)
      const hasMissingRequiredConfig = userConfigFields.some((field) => {
        if (field.required !== true) return false
        if (field.default !== undefined) return false
        if (configuredSecretSet.has(field.key)) return false
        const value = summary.configuredFields[field.key]
        if (typeof value === 'string') return value.trim().length === 0
        return value === undefined
      })

      // Anthropic-style URL deduplication: reuse existing connected connector session
      let linkedConnector: ConnectorDto | undefined
      for (const url of mcpInfo.remoteUrls) {
        const matched = connectedUrls.get(url)
        if (matched) {
          linkedConnector = matched
          break
        }
      }

      const version =
        (typeof entry.version === 'string' && entry.version) ||
        (typeof manifest.version === 'string' && manifest.version) ||
        '1.0.0'
      const description = typeof manifest.description === 'string' ? manifest.description : ''
      const homepage =
        safeHttpsHomepage(manifest.homepage) ?? 'https://github.com/NanmiCoder/cc-haha'

      const hasMissingEnvVars = mcpInfo.servers.some((srv) => (srv.missingEnvVars?.length ?? 0) > 0)

      let connection: ConnectorDto['connection']
      let status: ConnectorDto['status']
      let runtime: ConnectorDto['runtime']
      if (!enabled) {
        connection = 'disconnected'
        status = 'disabled'
        runtime = 'missing'
      } else if (hasMissingRequiredConfig || hasMissingEnvVars) {
        connection = 'needs-auth'
        status = 'needs-auth'
        runtime = 'missing'
      } else if (linkedConnector) {
        connection = 'connected'
        status = 'ready'
        runtime = 'ready'
      } else {
        connection = 'connected'
        status = 'configured'
        runtime = 'ready'
      }

      results.push({
        id: pluginId,
        displayName,
        description,
        category: 'development',
        collection: mcpInfo.hasMcp ? 'services' : 'tools',
        transport: mcpInfo.hasMcp ? 'mcp' : 'skills',
        pluginId,
        packageName: pluginName,
        version,
        homepage,
        credentialMode: 'isolated',
        platforms: [`${process.platform}-${process.arch}`],
        supported: true,
        installed: true,
        installedVersion: version,
        updateAvailable: false,
        enabled,
        connection,
        runtime,
        status,
        ...(linkedConnector
          ? {
              accountLabel:
                linkedConnector.accountLabel ??
                `Linked via ${linkedConnector.displayName ?? linkedConnector.id}`,
            }
          : {}),
        source: 'plugin',
        ...(mcpInfo.transport ? { mcpTransport: mcpInfo.transport } : {}),
        editable: false,
        removable: false,
        ...(userConfigFields.length > 0 ? { userConfigFields } : {}),
        ...(Object.keys(summary.configuredFields).length > 0 ? { configuredFields: summary.configuredFields } : {}),
        ...(summary.configuredSecretKeys.length > 0 ? { configuredSecretKeys: summary.configuredSecretKeys } : {}),
        ...(skills.length > 0 ? { skills } : {}),
        ...(mcpInfo.remoteUrls[0] ? { endpoint: mcpInfo.remoteUrls[0] } : {}),
        pluginScope,
        ...(pluginProjectPath ? { pluginProjectPath } : {}),
        ...(marketplace ? { pluginMarketplace: marketplace } : {}),
        pluginComponents,
        ...(mcpInfo.servers.length > 0 ? { pluginMcpServers: mcpInfo.servers } : {}),
      })
    } catch {
      // Never let a single malformed third-party plugin crash connector discovery
      continue
    }
  }

  return results
}

function applyDisabledToolsOverlay(
  tools: ConnectorToolInfo[] | undefined,
  disabledTools: readonly string[] | undefined,
): ConnectorToolInfo[] | undefined {
  if (!tools) return undefined
  const disabledSet = new Set(disabledTools ?? [])
  return tools.map((tool) => ({
    ...tool,
    enabled: !disabledSet.has(tool.name),
  }))
}

function hasNonEmptyConfigurationValue(configuration: ConnectorConfiguration): boolean {
  return Object.values(configuration).some((value) =>
    typeof value === 'string' ? value.trim().length > 0 : value !== undefined,
  )
}

export class ConnectorService {
  private persistence: ConnectorsPersistence
  private operations = new Map<string, AbortController>()
  private storageFailures = new Map<string, ConnectorRecord>()
  private optionStore: ConnectorOptionStore

  constructor(private deps: ConnectorServiceDependencies) {
    this.persistence = new ConnectorsPersistence(deps.root)
    this.optionStore = deps.optionStore ?? defaultOptionStore
  }

  private getCustomRecord(id: string): CustomConnectorRecord | undefined {
    return getCustomConnector(id, this.deps.root)
  }

  private resolveManagedDefinition(id: string): {
    def: ConnectorDefinition
    customRecord?: CustomConnectorRecord
  } {
    const builtin = this.deps.definitions.find((item) => item.id === id)
    if (builtin) return { def: builtin }
    const custom = this.getCustomRecord(id)
    if (custom) return { def: customRecordToDefinition(custom), customRecord: custom }
    throw ConnectorServiceError.notFound('Unknown connector')
  }

  private readUserEnabledPlugins(refresh = false): Record<string, unknown> | null {
    if (this.deps.readEnabledPlugins) {
      return this.deps.readEnabledPlugins() ?? {}
    }
    if (!this.deps.includeInstalledPlugins) {
      return null
    }
    try {
      if (refresh) {
        resetSettingsCache()
      }
      return (getSettingsForSource('userSettings')?.enabledPlugins as Record<string, unknown> | undefined) ?? {}
    } catch {
      return null
    }
  }

  private resolveRemoteAuthMode(
    def: ConnectorDefinition,
    state: ConnectorRecord,
    remoteRecipe: RemoteConnectorRecipe | undefined,
    optionSummary?: { configuredSecretKeys: string[] },
  ): RemoteConnectorAuthMode | undefined {
    if (!remoteRecipe) return undefined
    const allowed = getAvailableRemoteAuthModes(remoteRecipe)
    if (state.selectedAuthMode && allowed.includes(state.selectedAuthMode)) {
      return state.selectedAuthMode
    }
    // Backward compatibility: preserve existing v1 API-key installs when a
    // catalog entry upgrades its primary mode to OAuth with an API-key fallback.
    if (
      state.installed &&
      !state.selectedAuthMode &&
      remoteRecipe.alternateAuth?.type === 'api-key' &&
      optionSummary &&
      optionSummary.configuredSecretKeys.length > 0
    ) {
      return 'api-key'
    }
    return remoteRecipe.auth.type
  }

  private buildBuiltinDto(
    def: ConnectorDefinition,
    enabledPluginsSnapshot?: Record<string, unknown> | null,
  ): ConnectorDto {
    const state = { ...this.persistence.get(def.id), ...this.storageFailures.get(def.id) }
    const disabledTools = state.disabledTools
    const tools = applyDisabledToolsOverlay(state.tools, disabledTools)
    const remoteRecipe = getRemoteRecipe(def.id)
    const catalogEntry = remoteRecipe ? getRemoteCatalogEntry(def.id) : undefined
    const availableAuthModes = remoteRecipe ? getAvailableRemoteAuthModes(remoteRecipe) : undefined
    const supportsApiKey = Boolean(
      remoteRecipe &&
      (remoteRecipe.auth.type === 'api-key' || remoteRecipe.alternateAuth?.type === 'api-key'),
    )
    const apiKeyField: ConnectorUserConfigField | undefined = supportsApiKey
      ? {
          key: 'apiKey',
          type: 'string',
          title: 'API Key / Token',
          ...(catalogEntry?.apiKeyPlaceholder ? { placeholder: catalogEntry.apiKeyPlaceholder } : {}),
          ...(catalogEntry?.credentialHint ? { description: catalogEntry.credentialHint } : {}),
          sensitive: true,
          required: true,
        }
      : undefined
    const shouldReadOptionSummary = Boolean(
      (this.deps.includeInstalledPlugins || this.deps.optionStore) &&
      (supportsApiKey || (remoteRecipe?.userConfig && remoteRecipe.userConfig.length > 0) || (def.setupFields && def.setupFields.length > 0)),
    )
    const optionSummary = shouldReadOptionSummary ? this.optionStore.getSummary(def.pluginId) : undefined
    const effectiveAuthMode = this.resolveRemoteAuthMode(def, state, remoteRecipe, optionSummary)
    const effectiveEndpoint = remoteRecipe ? getRemoteEndpointForAuthMode(remoteRecipe, effectiveAuthMode) : undefined

    const userConfigFields: ConnectorUserConfigField[] | undefined =
      remoteRecipe?.userConfig && remoteRecipe.userConfig.length > 0
        ? remoteRecipe.userConfig
        : remoteRecipe
          ? effectiveAuthMode === 'api-key' && apiKeyField
            ? [apiKeyField]
            : undefined
          : def.setupFields?.map((field) => ({
              key: field.key,
              type: 'string' as const,
              title: field.label,
              ...(field.placeholder ? { placeholder: field.placeholder } : {}),
              ...(field.description ? { description: field.description } : {}),
              ...(field.secret ? { sensitive: true } : {}),
              required: true,
            }))

    const alternateConfigFields =
      availableAuthModes && availableAuthModes.length > 1 && apiKeyField
        ? { 'api-key': [apiKeyField] }
        : undefined
    const authEndpoints =
      remoteRecipe && availableAuthModes && availableAuthModes.length > 1
        ? Object.fromEntries(
            availableAuthModes.map((mode) => [mode, getRemoteEndpointForAuthMode(remoteRecipe, mode)]),
          )
        : undefined

    const enabledPlugins =
      enabledPluginsSnapshot !== undefined ? enabledPluginsSnapshot : this.readUserEnabledPlugins()
    const settingsOutOfSync =
      enabledPlugins !== null &&
      !state.operation &&
      Boolean(state.installed) &&
      Boolean(state.enabled) &&
      !isEnabledPluginSettingValue(enabledPlugins[def.pluginId])
    const enabled = settingsOutOfSync ? false : (state.enabled ?? false)
    const runtime = settingsOutOfSync ? 'missing' : (state.runtime ?? 'missing')
    const status = settingsOutOfSync ? 'disabled' : (state.status ?? 'not-installed')
    const resolvedTransport: ConnectorDto['transport'] =
      def.transport ?? (remoteRecipe ? 'mcp' : def.collection === 'tools' ? 'skills' : 'cli')
    return {
      ...def,
      ...(remoteRecipe && effectiveAuthMode !== 'api-key' ? { setupFields: undefined } : {}),
      transport: resolvedTransport,
      source: 'builtin',
      editable: false,
      removable: false,
      ...(remoteRecipe
        ? {
            mcpTransport: remoteRecipe.transport,
            authType: effectiveAuthMode ?? remoteRecipe.auth.type,
            selectedAuthMode: effectiveAuthMode ?? remoteRecipe.auth.type,
            endpoint: effectiveEndpoint ?? remoteRecipe.endpoint,
          }
        : {}),
      ...(availableAuthModes && availableAuthModes.length > 1 ? { availableAuthModes } : {}),
      ...(authEndpoints ? { authEndpoints } : {}),
      ...(alternateConfigFields ? { alternateConfigFields } : {}),
      supported: def.platforms.includes(this.deps.platform ?? `${process.platform}-${process.arch}`),
      installed: state.installed ?? false,
      installedVersion: state.installedVersion,
      updateAvailable: !!state.installed && state.installedVersion !== def.version,
      enabled,
      connection: state.connection ?? 'disconnected',
      runtime,
      status,
      operation: state.operation,
      error: state.error,
      lastCheckedAt: state.lastCheckedAt,
      accountLabel: state.accountLabel,
      verification: state.verification,
      failedPhase: state.failedPhase,
      ...(userConfigFields && userConfigFields.length > 0 ? { userConfigFields } : {}),
      ...(optionSummary && Object.keys(optionSummary.configuredFields).length > 0
        ? { configuredFields: optionSummary.configuredFields }
        : {}),
      ...(optionSummary && optionSummary.configuredSecretKeys.length > 0
        ? { configuredSecretKeys: optionSummary.configuredSecretKeys }
        : {}),
      ...(tools ? { tools } : {}),
      ...(disabledTools && disabledTools.length > 0 ? { disabledTools } : {}),
    }
  }

  private buildCustomDto(
    record: CustomConnectorRecord,
    enabledPluginsSnapshot?: Record<string, unknown> | null,
  ): ConnectorDto {
    const def = customRecordToDefinition(record)
    const state = { ...this.persistence.get(record.id), ...this.storageFailures.get(record.id) }
    const configHash = computeConnectorTrustHash(record)
    const trustState = getTrustState(record.id, configHash, this.deps.root)
    const schema = getCustomUserConfigSchema(record)
    const schemaFields = schemaToUserConfigFields(schema)
    const userConfigFields = record.userConfig && record.userConfig.length > 0
      ? [
          ...record.userConfig,
          ...schemaFields.filter((sf) => !record.userConfig!.some((uf) => uf.key === sf.key)),
        ]
      : schemaFields
    const optionSummary = this.optionStore.getSummary(record.pluginId, schema)
    const disabledTools = record.disabledTools ?? state.disabledTools ?? []
    const tools = applyDisabledToolsOverlay(state.tools, disabledTools)

    // If a previously approved connector's security-critical config changed,
    // never report ready until re-approved.
    const staleUntrusted = trustState !== 'trusted' && (state.status === 'ready' || state.status === 'configured')
    const enabledPlugins =
      enabledPluginsSnapshot !== undefined ? enabledPluginsSnapshot : this.readUserEnabledPlugins()
    const settingsOutOfSync =
      !staleUntrusted &&
      enabledPlugins !== null &&
      !state.operation &&
      Boolean(state.installed) &&
      Boolean(state.enabled) &&
      !isEnabledPluginSettingValue(enabledPlugins[record.pluginId])
    const status = staleUntrusted
      ? 'needs-auth'
      : settingsOutOfSync
        ? 'disabled'
        : (state.status ?? 'not-installed')
    const runtime = staleUntrusted || settingsOutOfSync ? 'missing' : (state.runtime ?? 'missing')
    const connection = staleUntrusted ? 'needs-auth' : (state.connection ?? 'disconnected')
    const enabled = staleUntrusted || settingsOutOfSync ? false : (state.enabled ?? false)

    const skills: ConnectorSkillInfo[] = record.skillMarkdown?.trim()
      ? [{ name: record.id, description: record.description || record.displayName }]
      : []

    return {
      ...def,
      source: 'custom',
      trustState,
      configHash,
      mcpTransport: record.mcpTransport,
      customKind: record.kind,
      editable: true,
      removable: true,
      supported: true,
      installed: state.installed ?? false,
      installedVersion: state.installedVersion,
      updateAvailable: !!state.installed && state.installedVersion !== record.version,
      enabled,
      connection,
      runtime,
      status,
      operation: state.operation,
      error: state.error,
      lastCheckedAt: state.lastCheckedAt,
      accountLabel: state.accountLabel,
      verification: state.verification,
      failedPhase: state.failedPhase,
      ...(userConfigFields.length > 0 ? { userConfigFields } : {}),
      ...(Object.keys(optionSummary.configuredFields).length > 0
        ? { configuredFields: optionSummary.configuredFields }
        : {}),
      ...(optionSummary.configuredSecretKeys.length > 0
        ? { configuredSecretKeys: optionSummary.configuredSecretKeys }
        : {}),
      ...(tools ? { tools } : {}),
      disabledTools,
      ...(skills.length > 0 ? { skills } : {}),
      ...(record.endpoint !== undefined ? { endpoint: record.endpoint } : {}),
      ...(record.command !== undefined ? { command: record.command } : {}),
      ...(record.args !== undefined ? { args: record.args } : {}),
      ...(record.cwd !== undefined ? { cwd: record.cwd } : {}),
      ...(record.env !== undefined ? { env: record.env } : {}),
      ...(record.headers !== undefined ? { headers: record.headers } : {}),
      ...(record.headersHelper !== undefined ? { headersHelper: record.headersHelper } : {}),
      authType: record.auth?.type ?? 'none',
      ...(record.auth ? { auth: record.auth } : {}),
      ...(record.skillMarkdown !== undefined ? { skillMarkdown: record.skillMarkdown } : {}),
      ...(record.httpApi !== undefined ? { httpApi: record.httpApi } : {}),
    }
  }

  private listPluginDtos(
    known: ConnectorDto[],
    enabledPluginsSnapshot?: Record<string, unknown> | null,
  ): ConnectorDto[] {
    const connectedUrls = new Map<string, ConnectorDto>()
    const existingPluginIds = new Set<string>()
    for (const item of known) {
      existingPluginIds.add(item.pluginId)
      if (item.connection === 'connected') {
        const endpointUrls = [
          ...(item.endpoint ? [item.endpoint] : []),
          ...Object.values(item.authEndpoints ?? {}),
        ]
        const candidates = endpointUrls.length > 0 ? endpointUrls : [item.homepage]
        for (const candidate of candidates) {
          const normalized = normalizeEndpointUrl(candidate)
          if (normalized && !connectedUrls.has(normalized)) {
            connectedUrls.set(normalized, item)
          }
        }
      }
    }
    if (this.deps.listExternalPlugins) {
      return this.deps.listExternalPlugins(connectedUrls).filter((item) => !existingPluginIds.has(item.pluginId))
    }
    if (!this.deps.includeInstalledPlugins) return []
    return discoverThirdPartyPluginConnectors(
      existingPluginIds,
      connectedUrls,
      this.optionStore,
      enabledPluginsSnapshot,
    )
  }

  get(id: string): ConnectorDto {
    const enabledPluginsSnapshot = this.readUserEnabledPlugins(true)
    const builtin = this.deps.definitions.find((item) => item.id === id)
    if (builtin) return this.buildBuiltinDto(builtin, enabledPluginsSnapshot)
    const custom = this.getCustomRecord(id)
    if (custom) return this.buildCustomDto(custom, enabledPluginsSnapshot)
    const known = [
      ...this.deps.definitions.map((def) => this.buildBuiltinDto(def, enabledPluginsSnapshot)),
      ...listCustomConnectors(this.deps.root).map((rec) => this.buildCustomDto(rec, enabledPluginsSnapshot)),
    ]
    const external = this.listPluginDtos(known, enabledPluginsSnapshot).find(
      (item) => item.id === id || item.pluginId === id,
    )
    if (external) return external
    throw ConnectorServiceError.notFound('Unknown connector')
  }

  list(): ConnectorDto[] {
    const enabledPluginsSnapshot = this.readUserEnabledPlugins(true)
    const builtins = this.deps.definitions.map((def) => this.buildBuiltinDto(def, enabledPluginsSnapshot))
    const customs = listCustomConnectors(this.deps.root).map((rec) => this.buildCustomDto(rec, enabledPluginsSnapshot))
    const known = [...builtins, ...customs]
    const plugins = this.listPluginDtos(known, enabledPluginsSnapshot)
    return [...known, ...plugins]
  }

  private materializeHttpApiForRecord(record: CustomConnectorRecord): void {
    if (record.kind !== 'http-api' || !record.httpApi) return
    const targetDir = join(this.deps.root, 'custom', record.id, record.version)
    materializeHttpApiBridge(targetDir, {
      id: record.id,
      version: record.version,
      httpApi: record.httpApi,
      auth: record.auth,
      headers: record.headers,
      runtimeCommand: record.command,
    })
  }

  createCustom(input: CustomConnectorInput): ConnectorDto {
    if (input.kind === 'http-api') {
      try {
        validateHttpApiSpec(input.httpApi!)
      } catch (error) {
        throw ConnectorServiceError.badRequest(error instanceof Error ? error.message : String(error))
      }
    }
    let record: CustomConnectorRecord
    try {
      record = createCustomConnector(input, this.deps.root)
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error)
      if (msg.includes('already exists') || msg.includes('collides')) {
        throw ConnectorServiceError.conflict(msg)
      }
      throw ConnectorServiceError.badRequest(msg)
    }
    try {
      this.materializeHttpApiForRecord(record)
    } catch (error) {
      removeCustomConnector(record.id, this.deps.root)
      throw ConnectorServiceError.badRequest(error instanceof Error ? error.message : String(error))
    }
    if (input.autoApproveTrust === true) {
      approveTrustEntry(record.id, computeConnectorTrustHash(record), this.deps.root)
    }
    return this.buildCustomDto(record)
  }

  async updateCustom(
    id: string,
    patch: Partial<CustomConnectorInput>,
    sessionId?: string,
  ): Promise<ConnectorDto> {
    const existing = this.getCustomRecord(id)
    if (!existing) throw ConnectorServiceError.notFound('Unknown custom connector')
    if (this.operations.has(id)) {
      throw ConnectorServiceError.conflict('Cannot edit a connector while an operation is running')
    }
    const nextKind = patch.kind ?? existing.kind
    const nextHttpApi = patch.httpApi ?? existing.httpApi
    if (nextKind === 'http-api') {
      try {
        validateHttpApiSpec(nextHttpApi!)
        const nextAuth = patch.auth !== undefined ? patch.auth : existing.auth
        const nextHeaders = patch.headers !== undefined ? patch.headers : existing.headers
        buildHttpApiBridgeAuth(nextAuth, nextHeaders)
      } catch (error) {
        throw ConnectorServiceError.badRequest(error instanceof Error ? error.message : String(error))
      }
    }
    let updated: CustomConnectorRecord
    try {
      updated = updateCustomConnector(id, patch, this.deps.root)
    } catch (error) {
      throw ConnectorServiceError.badRequest(error instanceof Error ? error.message : String(error))
    }
    try {
      this.materializeHttpApiForRecord(updated)
    } catch (error) {
      // Roll back custom.json if HTTP API bridge materialization rejects headers/fieldKeys.
      try {
        updateCustomConnector(id, existing, this.deps.root)
      } catch {
        // Best-effort rollback
      }
      throw ConnectorServiceError.badRequest(error instanceof Error ? error.message : String(error))
    }

    const oauthConnectionChanged =
      existing.auth?.type === 'oauth' &&
      (updated.kind !== existing.kind ||
        updated.auth?.type !== 'oauth' ||
        updated.endpoint !== existing.endpoint ||
        updated.mcpTransport !== existing.mcpTransport ||
        JSON.stringify(updated.headers ?? {}) !== JSON.stringify(existing.headers ?? {}))
    if (oauthConnectionChanged) {
      try {
        clearAllServerOAuthStateByName(`plugin:${existing.id}:service`)
      } catch {
        // Best-effort cleanup of stale OAuth state for previous endpoint/auth mode
      }
    }

    const newHash = computeConnectorTrustHash(updated)
    if (patch.autoApproveTrust === true) {
      approveTrustEntry(id, newHash, this.deps.root)
    } else {
      const trustState = getTrustState(id, newHash, this.deps.root)
      const persisted = this.persistence.get(id)
      if (trustState !== 'trusted' && persisted.enabled) {
        const def = customRecordToDefinition(updated)
        await this.deps.bridge.setConnectorPluginEnabled(def, false).catch(() => {})
        await this.deps.bridge.reloadConnectorSessions(sessionId).catch(() => {})
        this.patch(id, {
          enabled: false,
          runtime: 'missing',
          connection: 'needs-auth',
          status: 'needs-auth',
        })
      }
    }
    return this.buildCustomDto(updated)
  }

  async deleteCustom(id: string, sessionId?: string): Promise<void> {
    const existing = this.getCustomRecord(id)
    if (!existing) throw ConnectorServiceError.notFound('Unknown custom connector')
    if (this.operations.has(id)) {
      throw ConnectorServiceError.conflict('Cannot delete a connector while an operation is running')
    }
    const def = customRecordToDefinition(existing)
    const persisted = this.persistence.get(id)
    if (persisted.installed || persisted.installation) {
      await this.deps.bridge.setConnectorPluginEnabled(def, false).catch(() => {})
      await this.deps.bridge.reloadConnectorSessions(sessionId).catch(() => {})
      await this.deps.bridge.removeConnectorPlugin(def).catch(() => {})
      if (persisted.installation) {
        try {
          const adapter = this.createAdapterForCustom(existing, persisted)
          await adapter.deactivate().catch(() => {})
          await adapter.remove(persisted.installation).catch(() => {})
        } catch {
          // Best-effort cleanup of runtime directory and credentials
        }
      }
    }
    try {
      clearAllServerOAuthStateByName(`plugin:${existing.id}:service`)
    } catch {
      // Best-effort cleanup of any stored OAuth tokens/client configs
    }
    try {
      this.optionStore.deleteOptions(existing.pluginId)
    } catch {
      // Best-effort cleanup
    }
    try {
      rmSync(join(this.deps.root, 'custom', id), { recursive: true, force: true })
    } catch {
      // Best-effort cleanup of materialized bridge files even if never prepared
    }
    revokeTrust(id, this.deps.root)
    removeCustomConnector(id, this.deps.root)
    this.persistence.delete(id)
    this.storageFailures.delete(id)
  }

  approveTrust(id: string, expectedConfigHash?: string): ConnectorDto {
    const record = this.getCustomRecord(id)
    if (!record) throw ConnectorServiceError.notFound('Unknown custom connector')
    const currentHash = computeConnectorTrustHash(record)
    if (expectedConfigHash && expectedConfigHash.trim().toLowerCase() !== currentHash.toLowerCase()) {
      throw ConnectorServiceError.conflict(
        'Connector configuration has changed; review the latest configuration before approving trust',
      )
    }
    approveTrustEntry(id, currentHash, this.deps.root)
    return this.buildCustomDto(record)
  }

  async setDisabledTools(
    id: string,
    disabledTools: string[],
    sessionId?: string,
  ): Promise<ConnectorDto> {
    const { customRecord } = this.resolveManagedDefinition(id)
    const seen = new Set<string>()
    const normalized: string[] = []
    for (const raw of disabledTools) {
      if (typeof raw !== 'string') throw ConnectorServiceError.badRequest('disabledTools must contain strings')
      const trimmed = raw.trim()
      if (!trimmed || trimmed.length > 128 || /[\r\n\0]/.test(trimmed)) {
        throw ConnectorServiceError.badRequest('Invalid tool name in disabledTools')
      }
      if (!seen.has(trimmed)) {
        seen.add(trimmed)
        normalized.push(trimmed)
      }
    }
    if (customRecord) {
      setCustomConnectorDisabledTools(id, normalized, this.deps.root)
    }
    const existingState = this.persistence.get(id)
    const updatedTools = applyDisabledToolsOverlay(existingState.tools, normalized)
    this.patch(id, {
      disabledTools: normalized,
      ...(updatedTools ? { tools: updatedTools } : {}),
    })
    await this.deps.bridge.reloadConnectorSessions(sessionId).catch(() => {})
    return this.get(id)
  }

  importPreview(
    content: string,
    format: ConnectorImportFormat = 'auto',
  ): ConnectorImportPreviewResult {
    return sanitizeConnectorImportPreview(previewConnectorImport(content, format))
  }

  async importCommit(payload: ConnectorImportCommitPayload): Promise<ConnectorImportCommitResult> {
    const warnings: string[] = []
    const errors: string[] = []
    const created: ConnectorDto[] = []

    let entries: Array<{
      index: number
      input: CustomConnectorInput
      secrets: Record<string, string>
    }> = []

    if ('content' in payload) {
      const preview = previewConnectorImport(payload.content, payload.format ?? 'auto')
      warnings.push(...preview.warnings)
      errors.push(...preview.errors)
      entries = preview.items.map((item, idx) => {
        const secrets: Record<string, string> = {}
        for (const extracted of item.extractedSecrets) {
          if (extracted.value) secrets[extracted.key] = extracted.value
        }
        const overrides = payload.secretsByIndex?.[idx]
        if (overrides) {
          for (const [k, v] of Object.entries(overrides)) {
            if (typeof v === 'string' && v.length > 0) secrets[k] = v
          }
        }
        return { index: idx, input: item.input, secrets }
      })
      if (payload.selectedIndices === undefined) {
        for (const item of preview.items) warnings.push(...item.warnings)
      } else {
        const selectedSet = new Set(payload.selectedIndices)
        preview.items.forEach((item, idx) => {
          if (selectedSet.has(idx)) warnings.push(...item.warnings)
        })
      }
    } else {
      entries = payload.items.map((input, idx) => {
        const secrets: Record<string, string> = {}
        const overrides = payload.secretsByIndex?.[idx]
        if (overrides) {
          for (const [k, v] of Object.entries(overrides)) {
            if (typeof v === 'string' && v.length > 0) secrets[k] = v
          }
        }
        return { index: idx, input, secrets }
      })
    }

    if (payload.selectedIndices !== undefined) {
      const seenIndices = new Set<number>()
      const selected: typeof entries = []
      for (const idx of payload.selectedIndices) {
        if (!Number.isInteger(idx) || idx < 0 || idx >= entries.length) {
          throw ConnectorServiceError.badRequest(`Invalid selectedIndices value: ${String(idx)}`)
        }
        if (seenIndices.has(idx)) continue
        seenIndices.add(idx)
        selected.push(entries[idx]!)
      }
      entries = selected
    }

    if (entries.length === 0) {
      throw ConnectorServiceError.badRequest(
        errors[0] ?? 'No valid connectors to import',
      )
    }

    const existingIds = new Set([
      ...this.deps.definitions.map((d) => d.id),
      ...listCustomConnectors(this.deps.root).map((c) => c.id),
    ])

    for (const entry of entries) {
      let candidateId = entry.input.id ? sanitizeCustomConnectorId(entry.input.id) : undefined
      if (candidateId && existingIds.has(candidateId)) {
        const base = candidateId
        let suffix = 2
        while (existingIds.has(`${base}-${suffix}`)) suffix++
        candidateId = `${base}-${suffix}`
        warnings.push(`Connector id "${base}" already exists; imported as "${candidateId}".`)
      }

      const nextInput: CustomConnectorInput = {
        ...entry.input,
        ...(candidateId ? { id: candidateId } : {}),
        autoApproveTrust: payload.autoApproveTrust ?? entry.input.autoApproveTrust ?? false,
      }

      try {
        const dto = this.createCustom(nextInput)
        existingIds.add(dto.id)
        if (Object.keys(entry.secrets).length > 0) {
          const record = this.getCustomRecord(dto.id)
          if (record) {
            this.optionStore.saveCustomConfiguration(record, entry.secrets)
          }
        }
        created.push(this.get(dto.id))
      } catch (error) {
        errors.push(
          `Failed to import "${entry.input.displayName}": ${error instanceof Error ? error.message : String(error)}`,
        )
      }
    }

    return { items: created, warnings, errors }
  }

  private installedDefinition(def: ConnectorDefinition, record: ConnectorRecord): ConnectorDefinition {
    const legacyVersion = record.installation && basename(record.installation.directory).match(/^(.+)-(?:darwin|win32)-(?:arm64|x64)$/)?.[1]
    const version = record.installedVersion ?? legacyVersion ?? def.version
    if (!/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-[0-9A-Za-z]+(?:[.-][0-9A-Za-z]+)*)?(?:\+[0-9A-Za-z]+(?:[.-][0-9A-Za-z]+)*)?$/.test(version)) {
      throw new Error('Invalid installed connector version')
    }
    return { ...def, version }
  }

  private createAdapterForCustom(
    record: CustomConnectorRecord,
    persisted: ConnectorRecord,
    useLatestVersion = false,
  ): ConnectorAdapter {
    const version = useLatestVersion
      ? record.version
      : (persisted.installedVersion ?? record.version)
    const effectiveRecord: CustomConnectorRecord = { ...record, version }
    if (this.deps.createCustomAdapter) {
      return this.deps.createCustomAdapter(effectiveRecord, this.deps.root)
    }
    return createCustomConnectorAdapter(effectiveRecord, this.deps.root)
  }

  private patch(id: string, state: ConnectorRecord): void {
    try {
      this.persistence.set(id, state)
      this.storageFailures.delete(id)
    } catch {
      this.storageFailures.set(id, {
        enabled: false,
        runtime: 'error',
        status: 'error',
        operation: undefined,
        failedPhase: 'persistence',
        error: 'Could not save connector state. Check available disk space and retry.',
      })
      throw new Error('Could not save connector state')
    }
  }

  action(id: string, action: ConnectorAction, options: ConnectorActionOptions = {}): ConnectorDto {
    const { def, customRecord } = this.resolveManagedDefinition(id)
    const current = this.get(id)
    if (action === 'cancel') {
      const controller = this.operations.get(id)
      if (!controller) throw ConnectorServiceError.conflict('No operation to cancel')
      controller.abort()
      this.patch(id, { operation: { ...current.operation!, phase: 'cancelling', authUrl: undefined } })
      return this.get(id)
    }
    if (this.operations.has(id)) throw ConnectorServiceError.conflict('A connector operation is already running')
    if (!current.supported && action !== 'remove' && action !== 'deactivate') {
      throw ConnectorServiceError.badRequest('Connector is not supported on this platform')
    }
    // Enforce SHA-256 McpTrustStore gate for custom connectors before prepare/authenticate/check!
    if (customRecord && ['prepare', 'authenticate', 'check'].includes(action)) {
      const trustState = getTrustState(id, computeConnectorTrustHash(customRecord), this.deps.root)
      if (trustState !== 'trusted') {
        throw ConnectorServiceError.forbidden(
          trustState === 'stale'
            ? 'Custom connector configuration changed; review and re-approve trust before connecting'
            : 'Approve trust for this custom connector before connecting',
        )
      }
    }
    if (
      (action === 'authenticate' || (action === 'check' && !this.persistence.get(id).sharedCredentialsAcknowledged)) &&
      def.credentialMode === 'shared' &&
      options.acknowledgeSharedCredentials !== true
    ) {
      throw ConnectorServiceError.badRequest('Confirm shared credentials before connecting')
    }
    if (action === 'prepare' && current.installed && !current.updateAvailable && current.status !== 'error') {
      throw ConnectorServiceError.conflict('Connector is already installed')
    }
    if (['authenticate', 'check'].includes(action) && !this.persistence.get(id).installation) {
      throw ConnectorServiceError.conflict('Prepare this connector first')
    }
    if (options.configuration && !['prepare', 'authenticate'].includes(action)) {
      throw ConnectorServiceError.badRequest('Configuration is only accepted during setup or authentication')
    }
    if (options.authMode !== undefined) {
      if (!['prepare', 'authenticate'].includes(action)) {
        throw ConnectorServiceError.badRequest('authMode is only accepted during setup or authentication')
      }
      const remoteRecipe = customRecord ? undefined : getRemoteRecipe(def.id)
      if (!remoteRecipe || !getAvailableRemoteAuthModes(remoteRecipe).includes(options.authMode)) {
        throw ConnectorServiceError.badRequest('Unsupported authentication mode for this connector')
      }
      if (action === 'authenticate' && options.authMode === 'api-key') {
        const storedState = this.persistence.get(id)
        const optionSummary =
          this.deps.includeInstalledPlugins || this.deps.optionStore
            ? this.optionStore.getSummary(def.pluginId)
            : { configuredFields: {}, configuredSecretKeys: [] }
        const previousAuthMode = this.resolveRemoteAuthMode(def, storedState, remoteRecipe, optionSummary)
        if (previousAuthMode !== 'api-key') {
          const resolvedApiKey = resolveRemoteRecipe(remoteRecipe, 'api-key')
          const fieldKey = resolvedApiKey.auth.type === 'api-key' ? (resolvedApiKey.auth.fieldKey ?? 'apiKey') : 'apiKey'
          const provided = options.configuration?.[fieldKey]
          const hasProvided = typeof provided === 'string' ? provided.trim().length > 0 : provided !== undefined
          const hasStored =
            optionSummary.configuredSecretKeys.includes(fieldKey) ||
            optionSummary.configuredFields[fieldKey] !== undefined
          if (!hasProvided && !hasStored) {
            throw ConnectorServiceError.badRequest('Configure the connector API key first')
          }
        }
      }
    }
    if (options.autoAuthenticate !== undefined && action !== 'prepare') {
      throw ConnectorServiceError.badRequest('autoAuthenticate is only accepted during setup')
    }
    if (
      action === 'prepare' &&
      current.installed &&
      options.configuration &&
      hasNonEmptyConfigurationValue(options.configuration)
    ) {
      throw ConnectorServiceError.badRequest('Use authentication to change credentials on an installed connector')
    }
    const previous = { ...this.persistence.get(id) }
    const controller = new AbortController()
    this.patch(id, {
      operation: { id: randomUUID(), kind: action, phase: action, startedAt: new Date().toISOString() },
      error: undefined,
      failedPhase: undefined,
      ...(action === 'prepare' ? { status: 'preparing' as const } : {}),
      ...(action === 'authenticate' ? { status: 'authorizing' as const } : {}),
    })
    this.operations.set(id, controller)
    void this.run(def, customRecord, action, options, controller, previous).catch(async () => {
      try {
        await this.deps.bridge.setConnectorPluginEnabled(def, false)
        await this.deps.bridge.reloadConnectorSessions(options.sessionId)
      } catch { /* runtime remains explicitly non-ready */ }
      this.operations.delete(id)
    })
    return this.get(id)
  }

  private async run(
    def: ConnectorDefinition,
    customRecord: CustomConnectorRecord | undefined,
    action: ConnectorAction,
    options: ConnectorActionOptions,
    controller: AbortController,
    previous: ConnectorRecord,
  ): Promise<void> {
    const { id } = def
    let adapter: ConnectorAdapter | undefined
    let published = false
    let inAutoAuthPhase = false
    const bridge = this.deps.bridge
    const signal = controller.signal
    const assertActive = () => {
      if (signal.aborted) throw new Error('Operation cancelled')
    }
    const remoteRecipe = customRecord ? undefined : getRemoteRecipe(def.id)
    const previousOptionSummary =
      remoteRecipe && (this.deps.includeInstalledPlugins || this.deps.optionStore)
        ? this.optionStore.getSummary(def.pluginId)
        : undefined
    const previousAuthMode = this.resolveRemoteAuthMode(def, previous, remoteRecipe, previousOptionSummary)
    // Backward compatibility: when a dual-auth connector defaults to OAuth/none
    // and an API caller passes configuration.apiKey without an explicit authMode,
    // infer 'api-key' mode rather than failing with "does not use an API key".
    const inferredApiKeyAuthMode: RemoteConnectorAuthMode | undefined =
      remoteRecipe &&
      !options.authMode &&
      (action === 'prepare' || action === 'authenticate') &&
      typeof options.configuration?.apiKey === 'string' &&
      options.configuration.apiKey.trim().length > 0 &&
      getAvailableRemoteAuthModes(remoteRecipe).includes('api-key')
        ? 'api-key'
        : undefined
    const requestedAuthMode = options.authMode ?? inferredApiKeyAuthMode
    const effectiveAuthMode = remoteRecipe ? (requestedAuthMode ?? previousAuthMode) : undefined
    const authModeChanged = Boolean(
      remoteRecipe && requestedAuthMode && previous.installed && requestedAuthMode !== previousAuthMode,
    )
    // Legacy v1 installations persisted `installed: true` without `selectedAuthMode`.
    // When a connector upgrades from v1 api-key to default oauth with no stored key,
    // rewrite the disk `.mcp.json` / `plugin.json` so sessions load the OAuth template.
    const needsLegacyAuthRewrite = Boolean(
      remoteRecipe &&
      previous.installed &&
      !previous.selectedAuthMode &&
      effectiveAuthMode &&
      effectiveAuthMode !== 'api-key',
    )
    const shouldRewritePluginForAuth = Boolean(
      effectiveAuthMode && (authModeChanged || needsLegacyAuthRewrite),
    )
    const progress = (phase: string, authUrl?: string) => {
      if (
        ![
          'downloading',
          'extracting',
          'verifying',
          'awaiting-authorization',
          'configuring-account',
          'authorizing',
          'installing-plugin',
          'preparing-plugin',
          'checking',
          'enabling-plugin',
          'refreshing-sessions',
          'verifying-runtime',
        ].includes(phase)
      ) {
        return
      }
      if (!signal.aborted) {
        try {
          this.patch(id, { operation: { ...this.get(id).operation!, phase, authUrl } })
        } catch {
          controller.abort()
        }
      }
    }
    const runAuthAndVerify = async (
      installation: ConnectorInstallation,
      forceInteractiveAuth: boolean,
    ): Promise<void> => {
      if (!adapter) throw new Error('Connector adapter not initialized')
      let checked
      if (forceInteractiveAuth) {
        progress('authorizing')
        assertActive()
        await adapter.authenticate(installation, signal, progress)
        assertActive()
        progress('checking')
        assertActive()
        checked = await adapter.check(installation, signal)
        assertActive()
      } else {
        progress('checking')
        assertActive()
        checked = await adapter.check(installation, signal)
        assertActive()
        if ((action === 'authenticate' || options.autoAuthenticate) && checked.authenticated === false) {
          progress('authorizing')
          assertActive()
          await adapter.authenticate(installation, signal, progress)
          assertActive()
          progress('checking')
          assertActive()
          checked = await adapter.check(installation, signal)
          assertActive()
        }
      }
      const disabledTools = customRecord?.disabledTools ?? this.persistence.get(id).disabledTools
      this.patch(id, {
        lastCheckedAt: new Date().toISOString(),
        accountLabel: checked.accountLabel,
        verification: checked.verification,
        ...(checked.tools ? { tools: applyDisabledToolsOverlay(checked.tools, disabledTools) } : {}),
      })
      if (!checked.authenticated) {
        this.patch(id, {
          connection: 'needs-auth',
          runtime: 'missing',
          enabled: false,
          status: 'needs-auth',
          error:
            def.transport === 'mcp' && checked.verification === 'remote'
              ? new McpConnectionError('authentication').message
              : undefined,
        })
      } else {
        this.patch(id, {
          connection: 'connected',
          sharedCredentialsAcknowledged: def.credentialMode === 'shared' ? true : undefined,
        })
        progress('enabling-plugin')
        assertActive()
        await bridge.setConnectorPluginEnabled(def, true)
        assertActive()
        progress('refreshing-sessions')
        assertActive()
        await bridge.reloadConnectorSessions(options.sessionId, def)
        assertActive()
        progress('verifying-runtime')
        assertActive()
        if (!(await bridge.isConnectorPluginReady(def))) throw new Error('Connector runtime is not ready')
        assertActive()
        this.patch(id, {
          enabled: true,
          runtime: 'ready',
          status: checked.verification === 'remote' ? 'ready' : 'configured',
        })
      }
    }
    try {
      if (customRecord) {
        adapter = this.createAdapterForCustom(customRecord, previous, action === 'prepare')
      } else {
        adapter = this.deps.createAdapter(
          action === 'prepare' ? def : this.installedDefinition(def, previous),
          this.deps.root,
          effectiveAuthMode ? { authMode: effectiveAuthMode } : undefined,
        )
      }
      if (action === 'authenticate' || action === 'check') {
        this.patch(id, {
          runtime: 'missing',
          connection: 'needs-auth',
          enabled: false,
          verification: undefined,
          accountLabel: undefined,
          status: action === 'authenticate' ? 'authorizing' : 'needs-auth',
        })
        await bridge.setConnectorPluginEnabled(def, false)
        await bridge.reloadConnectorSessions(options.sessionId)
        assertActive()
      }
      if ((action === 'authenticate' || action === 'check') && shouldRewritePluginForAuth && effectiveAuthMode) {
        const installation = this.persistence.get(id).installation!
        // Detach any cached MCP transport for the previous auth mode before rewriting .mcp.json.
        const prevAdapter = this.deps.createAdapter(
          this.installedDefinition(def, previous),
          this.deps.root,
          previousAuthMode ? { authMode: previousAuthMode } : undefined,
        )
        await prevAdapter.deactivate().catch(() => {})
        progress('installing-plugin')
        assertActive()
        await bridge.installConnectorPlugin(
          this.installedDefinition(def, previous),
          installation,
          { authMode: effectiveAuthMode },
        )
        this.patch(id, { selectedAuthMode: effectiveAuthMode })
        await bridge.setConnectorPluginEnabled(def, false)
        await bridge.reloadConnectorSessions(options.sessionId)
        assertActive()
      } else if (
        action === 'authenticate' &&
        remoteRecipe &&
        previous.installed &&
        !previous.selectedAuthMode &&
        effectiveAuthMode
      ) {
        this.patch(id, { selectedAuthMode: effectiveAuthMode })
      }
      if (options.configuration && Object.keys(options.configuration).length) {
        if (!adapter.configure || !['prepare', 'authenticate'].includes(action)) {
          throw new Error('Connector does not accept configuration for this action')
        }
        await adapter.configure(options.configuration)
        clearPluginOptionsCache()
        assertActive()
      }
      if (action === 'prepare') {
        if (customRecord?.kind === 'http-api') {
          this.materializeHttpApiForRecord(customRecord)
        }
        const installation = await adapter.prepare(signal, progress)
        assertActive()
        progress('installing-plugin')
        assertActive()
        const installOptions: InstallConnectorPluginOptions | undefined =
          customRecord || effectiveAuthMode
            ? {
                ...(customRecord ? { customRecord } : {}),
                ...(effectiveAuthMode ? { authMode: effectiveAuthMode } : {}),
              }
            : undefined
        await bridge.installConnectorPlugin(def, installation, installOptions)
        published = true
        await bridge.setConnectorPluginEnabled(def, false)
        assertActive()
        await bridge.reloadConnectorSessions(options.sessionId)
        assertActive()
        this.patch(id, {
          installation,
          installed: true,
          installedVersion: def.version,
          ...(effectiveAuthMode ? { selectedAuthMode: effectiveAuthMode } : {}),
          sharedCredentialsAcknowledged: previous.sharedCredentialsAcknowledged ?? false,
          enabled: false,
          connection: 'needs-auth',
          runtime: 'missing',
          status: 'needs-auth',
          verification: undefined,
          lastCheckedAt: undefined,
          accountLabel: undefined,
        })
        if (def.transport === 'skills') {
          const checked = await adapter.check(installation, signal)
          assertActive()
          if (!checked.authenticated) throw new Error('Skill package validation failed')
          progress('enabling-plugin')
          await bridge.setConnectorPluginEnabled(def, true)
          assertActive()
          await bridge.reloadConnectorSessions(options.sessionId, def)
          assertActive()
          if (!(await bridge.isConnectorPluginReady(def))) throw new Error('Skill package could not load')
          assertActive()
          this.patch(id, {
            enabled: true,
            connection: 'connected',
            runtime: 'ready',
            status: 'configured',
            verification: 'local',
          })
        } else if (options.autoAuthenticate && def.transport === 'mcp' && !customRecord) {
          inAutoAuthPhase = true
          this.patch(id, { status: 'authorizing' })
          await runAuthAndVerify(installation, effectiveAuthMode === 'oauth')
        }
      } else if (action === 'authenticate' || action === 'check') {
        const installation = this.persistence.get(id).installation!
        const isOAuthConnector = Boolean(
          (remoteRecipe && effectiveAuthMode === 'oauth') ||
          (customRecord?.kind === 'mcp-remote' && customRecord.auth?.type === 'oauth'),
        )
        const forceOAuth = Boolean(action === 'authenticate' && isOAuthConnector)
        await runAuthAndVerify(installation, forceOAuth)
      } else {
        await bridge.setConnectorPluginEnabled(def, false)
        this.patch(id, { enabled: false, runtime: 'missing', status: 'disabled' })
        await bridge.reloadConnectorSessions(options.sessionId)
        assertActive()
        await adapter.deactivate()
        if (action === 'remove') {
          await bridge.removeConnectorPlugin(def)
          const installation = this.persistence.get(id).installation
          if (installation) await adapter.remove(installation)
          this.patch(id, {
            installed: false,
            installedVersion: undefined,
            installation: undefined,
            selectedAuthMode: undefined,
            sharedCredentialsAcknowledged: false,
            connection: 'disconnected',
            status: 'not-installed',
            accountLabel: undefined,
            lastCheckedAt: undefined,
            tools: undefined,
          })
        }
      }
    } catch (error) {
      const cancelled = signal.aborted
      const persistenceFailed = this.storageFailures.has(id)
      const setupError = !persistenceFailed && error instanceof McpConnectionError
        ? classifyMcpConnectionError(error).message
        : !persistenceFailed && error instanceof Error && error.message.trim()
          ? (sanitizeConnectorErrorMessage(error.message, options.configuration) ?? DEFAULT_CONNECTOR_SETUP_ERROR)
          : DEFAULT_CONNECTOR_SETUP_ERROR
      const failedPhase = persistenceFailed ? 'persistence' : this.get(id).operation?.phase ?? action
      if (!cancelled) {
        console.error(`[ConnectorService] ${action} failed for ${id} (phase=${failedPhase}): ${setupError}`)
      }
      const rollbackNeeded = action === 'prepare' && !inAutoAuthPhase && !!previous.installed && !!previous.installation
      let restored = false
      if (rollbackNeeded) {
        try {
          const oldDefinition = this.installedDefinition(def, previous)
          await bridge.installConnectorPlugin(
            oldDefinition,
            previous.installation!,
            customRecord
              ? { customRecord: { ...customRecord, version: oldDefinition.version } }
              : previousAuthMode
                ? { authMode: previousAuthMode }
                : undefined,
          )
          await bridge.setConnectorPluginEnabled(oldDefinition, previous.enabled ?? false)
          await bridge.reloadConnectorSessions(options.sessionId, previous.enabled ? oldDefinition : undefined)
          restored = true
        } catch { /* failed rollback must remain disabled */ }
      }
      let cleanupFailed = false
      if (!restored) {
        const publishedToSettings = published || !!previous.installation
        try {
          if (publishedToSettings) await bridge.setConnectorPluginEnabled(def, false)
          await bridge.reloadConnectorSessions(options.sessionId)
        } catch {
          cleanupFailed = true
        }
      }
      if (cancelled && !restored) {
        try {
          await adapter?.deactivate()
        } catch {
          cleanupFailed = true
        }
      }
      if (cancelled && !persistenceFailed && !cleanupFailed) {
        if (action === 'prepare' && !inAutoAuthPhase && (restored || (!rollbackNeeded && !published))) {
          this.patch(
            id,
            restored
              ? { ...previous }
              : {
                  ...previous,
                  enabled: false,
                  runtime: 'missing',
                  status: previous.installed ? 'disabled' : 'not-installed',
                  connection: previous.installed ? 'needs-auth' : 'disconnected',
                },
          )
        } else if (action === 'authenticate' || action === 'check' || inAutoAuthPhase) {
          this.patch(id, {
            connection: 'needs-auth',
            runtime: 'missing',
            enabled: false,
            status: 'needs-auth',
            verification: undefined,
            accountLabel: undefined,
            error: undefined,
            failedPhase: undefined,
          })
        } else {
          this.patch(id, {
            enabled: false,
            runtime: 'error',
            status: 'error',
            failedPhase,
            error: 'Operation cancelled. Check the connector before using it.',
          })
        }
      } else {
        this.patch(id, {
          ...(action === 'prepare' && !inAutoAuthPhase ? previous : {}),
          enabled: restored ? previous.enabled ?? false : false,
          runtime: 'error',
          status: 'error',
          failedPhase,
          error: cancelled ? 'Operation cancelled. Check the connector before using it.' : setupError,
        })
      }
    } finally {
      this.patch(id, { operation: undefined })
      this.operations.delete(id)
    }
  }
}

let defaultService: Promise<ConnectorService> | undefined
export function getConnectorService(): Promise<ConnectorService> {
  return defaultService ??= Promise.all([
    import('../../services/connectors/catalog.js'),
    import('../../services/connectors/cliAdapter.js'),
    import('../../services/connectors/pluginBridge.js'),
    import('../../utils/envUtils.js'),
    import('../../services/connectors/remoteCatalog.js'),
    import('../../services/connectors/remoteAdapter.js'),
    import('../../services/connectors/skillCatalog.js'),
    import('../../services/connectors/skillAdapter.js'),
  ]).then(
    ([catalog, adapter, bridge, { getClaudeConfigHomeDir }, remoteCatalog, remoteAdapter, skillCatalog, skillAdapter]) =>
      new ConnectorService({
        definitions: catalog.ALL_CONNECTORS,
        createAdapter: (definition, root, adapterOptions) => {
          const bundle = skillCatalog.getSkillRecipe(definition.id, definition.version)
          if (bundle) return skillAdapter.createSkillBundleAdapter(definition, root, bundle)
          const remote = remoteCatalog.getRemoteRecipe(definition.id)
          return remote
            ? remoteAdapter.createRemoteConnectorAdapter(definition, root, remote, undefined, adapterOptions?.authMode)
            : adapter.createConnectorAdapter(definition, root)
        },
        bridge,
        root: join(getClaudeConfigHomeDir(), 'connectors'),
        includeInstalledPlugins: true,
      }),
  )
}
