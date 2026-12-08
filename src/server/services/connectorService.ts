import { randomUUID } from 'node:crypto'
import { existsSync, readdirSync, readFileSync, realpathSync, statSync } from 'node:fs'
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
  ConnectorSkillInfo,
  ConnectorToolInfo,
  ConnectorUserConfigField,
  CustomConnectorInput,
  CustomConnectorRecord,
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
import { getRemoteRecipe } from '../../services/connectors/remoteCatalog.js'
import {
  approveTrust as approveTrustEntry,
  computeConnectorTrustHash,
  getTrustState,
  revokeTrust,
} from '../../services/connectors/trustStore.js'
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
  createAdapter(def: ConnectorDefinition, root: string): ConnectorAdapter
  createCustomAdapter?(record: CustomConnectorRecord, root: string): ConnectorAdapter
  bridge: Bridge
  root: string
  platform?: string
  includeInstalledPlugins?: boolean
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

function schemaToUserConfigFields(schema?: PluginOptionSchema): ConnectorUserConfigField[] {
  if (!schema) return []
  return Object.entries(schema).map(([key, def]) => ({
    key,
    type: def.type,
    title: def.title,
    ...(def.description ? { description: def.description } : {}),
    ...(def.required !== undefined ? { required: def.required } : {}),
    ...(def.sensitive !== undefined ? { sensitive: def.sensitive } : {}),
    ...(def.default !== undefined && typeof def.default !== 'object' ? { default: def.default } : {}),
    ...(Array.isArray((def as { options?: unknown }).options)
      ? { options: (def as { options: string[] }).options }
      : {}),
    ...(typeof (def as { placeholder?: unknown }).placeholder === 'string'
      ? { placeholder: (def as { placeholder: string }).placeholder }
      : {}),
  }))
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

function readPluginMcpEndpoints(installPath: string, manifestMcpServers: unknown): {
  hasMcp: boolean
  remoteUrls: string[]
  transport?: 'http' | 'sse' | 'stdio'
} {
  const remoteUrls: string[] = []
  let hasMcp = false
  let transport: 'http' | 'sse' | 'stdio' | undefined

  const inspectServersMap = (servers: unknown) => {
    if (!servers || typeof servers !== 'object' || Array.isArray(servers)) return
    for (const cfg of Object.values(servers as Record<string, unknown>)) {
      if (!cfg || typeof cfg !== 'object' || Array.isArray(cfg)) continue
      hasMcp = true
      const rec = cfg as Record<string, unknown>
      if (typeof rec.url === 'string') {
        const normalized = normalizeEndpointUrl(rec.url)
        if (normalized) remoteUrls.push(normalized)
        if (!transport) {
          transport = rec.type === 'sse' ? 'sse' : 'http'
        }
      } else if (typeof rec.command === 'string' && !transport) {
        transport = 'stdio'
      }
    }
  }

  const readContainedJsonFile = (relPath: string) => {
    const safePath = resolveContainedPluginFileSync(installPath, relPath)
    if (!safePath) return
    try {
      const parsed = JSON.parse(readFileSync(safePath, 'utf8')) as Record<string, unknown>
      if (parsed && typeof parsed === 'object') {
        inspectServersMap(parsed.mcpServers ?? parsed)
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
      else if (item && typeof item === 'object') inspectServersMap(item)
    }
  } else if (manifestMcpServers && typeof manifestMcpServers === 'object') {
    inspectServersMap(manifestMcpServers)
  }

  // Also check standard .mcp.json and portable root mcp.json
  readContainedJsonFile('.mcp.json')
  readContainedJsonFile('mcp.json')

  return { hasMcp, remoteUrls, transport }
}

function readPluginSkills(installPath: string): ConnectorSkillInfo[] {
  const absRoot = resolve(installPath)
  const skillsDir = join(absRoot, 'skills')
  if (!existsSync(skillsDir)) return []
  try {
    const realRoot = realpathSync(absRoot)
    const realSkillsDir = realpathSync(skillsDir)
    if (realSkillsDir !== realRoot && !realSkillsDir.startsWith(realRoot + sep)) {
      return []
    }
  } catch {
    return []
  }
  const skills: ConnectorSkillInfo[] = []
  try {
    const entries = readdirSync(skillsDir)
    for (const entry of entries) {
      const safeSkillFile = resolveContainedPluginFileSync(installPath, join('skills', entry, 'SKILL.md'))
      if (!safeSkillFile) continue
      try {
        const content = readFileSync(safeSkillFile, 'utf8')
        const descMatch = content.match(/^description:\s*(.+)$/m)
        const description = descMatch?.[1]?.trim().replace(/^['"]|['"]$/g, '')
        skills.push({
          name: entry,
          ...(description ? { description } : {}),
        })
      } catch {
        continue
      }
    }
  } catch {
    return []
  }
  return skills
}

function discoverThirdPartyPluginConnectors(
  existingPluginIds: ReadonlySet<string>,
  connectedUrls: ReadonlyMap<string, ConnectorDto>,
  optionStore: ConnectorOptionStore,
): ConnectorDto[] {
  let installedV2
  try {
    installedV2 = loadInstalledPluginsV2()
  } catch {
    return []
  }
  const userSettings = getSettingsForSource('userSettings')
  const enabledPlugins = userSettings?.enabledPlugins ?? {}
  const results: ConnectorDto[] = []

  for (const [pluginId, entries] of Object.entries(installedV2.plugins)) {
    if (!entries?.length) continue
    if (existingPluginIds.has(pluginId)) continue
    const atIndex = pluginId.lastIndexOf('@')
    const pluginName = atIndex > 0 ? pluginId.slice(0, atIndex) : pluginId
    const marketplace = atIndex > 0 ? pluginId.slice(atIndex + 1) : ''
    if (MANAGED_MARKETPLACES.has(marketplace)) continue

    const entry = entries[0]!
    const installPath = entry.installPath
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

    const mcpInfo = readPluginMcpEndpoints(installPath, manifest.mcpServers)
    const skills = readPluginSkills(installPath)
    if (!mcpInfo.hasMcp && skills.length === 0) continue

    const enabled = isEnabledPluginSettingValue(enabledPlugins[pluginId])
    const schema = manifest.userConfig as PluginOptionSchema | undefined
    const userConfigFields = schemaToUserConfigFields(schema)
    const summary = optionStore.getSummary(pluginId, schema)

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
    const displayName = typeof manifest.name === 'string' && manifest.name.trim() ? manifest.name.trim() : pluginName
    const homepage =
      typeof manifest.homepage === 'string' && manifest.homepage.trim()
        ? manifest.homepage.trim()
        : 'https://github.com/NanmiCoder/cc-haha'

    const connection: ConnectorDto['connection'] = !enabled
      ? 'disconnected'
      : linkedConnector || !mcpInfo.hasMcp
        ? 'connected'
        : 'connected'
    const status: ConnectorDto['status'] = !enabled
      ? 'disabled'
      : linkedConnector
        ? 'ready'
        : 'configured'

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
      runtime: enabled ? 'ready' : 'missing',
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
    })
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

  private buildBuiltinDto(def: ConnectorDefinition): ConnectorDto {
    const state = { ...this.persistence.get(def.id), ...this.storageFailures.get(def.id) }
    const disabledTools = state.disabledTools
    const tools = applyDisabledToolsOverlay(state.tools, disabledTools)
    const remoteRecipe = getRemoteRecipe(def.id)
    const userConfigFields = remoteRecipe?.userConfig && remoteRecipe.userConfig.length > 0
      ? remoteRecipe.userConfig
      : def.setupFields?.map((field) => ({
          key: field.key,
          type: 'string' as const,
          title: field.label,
          ...(field.placeholder ? { placeholder: field.placeholder } : {}),
          ...(field.secret ? { sensitive: true } : {}),
          required: true,
        }))
    const optionSummary =
      (this.deps.includeInstalledPlugins || this.deps.optionStore) &&
      userConfigFields &&
      userConfigFields.length > 0
        ? this.optionStore.getSummary(def.pluginId)
        : undefined
    return {
      ...def,
      source: 'builtin',
      editable: false,
      removable: false,
      ...(remoteRecipe ? { mcpTransport: remoteRecipe.transport, authType: remoteRecipe.auth.type, endpoint: remoteRecipe.endpoint } : {}),
      supported: def.platforms.includes(this.deps.platform ?? `${process.platform}-${process.arch}`),
      installed: state.installed ?? false,
      installedVersion: state.installedVersion,
      updateAvailable: !!state.installed && state.installedVersion !== def.version,
      enabled: state.enabled ?? false,
      connection: state.connection ?? 'disconnected',
      runtime: state.runtime ?? 'missing',
      status: state.status ?? 'not-installed',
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

  private buildCustomDto(record: CustomConnectorRecord): ConnectorDto {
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
    const status = staleUntrusted ? 'needs-auth' : (state.status ?? 'not-installed')
    const runtime = staleUntrusted ? 'missing' : (state.runtime ?? 'missing')
    const connection = staleUntrusted ? 'needs-auth' : (state.connection ?? 'disconnected')
    const enabled = staleUntrusted ? false : (state.enabled ?? false)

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

  private listPluginDtos(known: ConnectorDto[]): ConnectorDto[] {
    const connectedUrls = new Map<string, ConnectorDto>()
    const existingPluginIds = new Set<string>()
    for (const item of known) {
      existingPluginIds.add(item.pluginId)
      if (item.connection === 'connected') {
        const normalized = normalizeEndpointUrl(item.endpoint ?? item.homepage)
        if (normalized && !connectedUrls.has(normalized)) {
          connectedUrls.set(normalized, item)
        }
      }
    }
    if (this.deps.listExternalPlugins) {
      return this.deps.listExternalPlugins(connectedUrls).filter((item) => !existingPluginIds.has(item.pluginId))
    }
    if (!this.deps.includeInstalledPlugins) return []
    return discoverThirdPartyPluginConnectors(existingPluginIds, connectedUrls, this.optionStore)
  }

  get(id: string): ConnectorDto {
    const builtin = this.deps.definitions.find((item) => item.id === id)
    if (builtin) return this.buildBuiltinDto(builtin)
    const custom = this.getCustomRecord(id)
    if (custom) return this.buildCustomDto(custom)
    const known = [
      ...this.deps.definitions.map((def) => this.buildBuiltinDto(def)),
      ...listCustomConnectors(this.deps.root).map((rec) => this.buildCustomDto(rec)),
    ]
    const external = this.listPluginDtos(known).find((item) => item.id === id || item.pluginId === id)
    if (external) return external
    throw ConnectorServiceError.notFound('Unknown connector')
  }

  list(): ConnectorDto[] {
    const builtins = this.deps.definitions.map((def) => this.buildBuiltinDto(def))
    const customs = listCustomConnectors(this.deps.root).map((rec) => this.buildCustomDto(rec))
    const known = [...builtins, ...customs]
    const plugins = this.listPluginDtos(known)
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
    this.materializeHttpApiForRecord(updated)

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
      this.optionStore.deleteOptions(existing.pluginId)
    } catch {
      // Best-effort cleanup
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
    const bridge = this.deps.bridge
    const signal = controller.signal
    const assertActive = () => {
      if (signal.aborted) throw new Error('Operation cancelled')
    }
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
    try {
      if (customRecord) {
        adapter = this.createAdapterForCustom(customRecord, previous, action === 'prepare')
      } else {
        adapter = this.deps.createAdapter(
          action === 'prepare' ? def : this.installedDefinition(def, previous),
          this.deps.root,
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
        await bridge.installConnectorPlugin(
          def,
          installation,
          customRecord ? { customRecord } : undefined,
        )
        published = true
        await bridge.setConnectorPluginEnabled(def, false)
        assertActive()
        await bridge.reloadConnectorSessions(options.sessionId)
        assertActive()
        this.patch(id, {
          installation,
          installed: true,
          installedVersion: def.version,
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
        }
      } else if (action === 'authenticate' || action === 'check') {
        const installation = this.persistence.get(id).installation!
        progress('checking')
        assertActive()
        let checked = await adapter.check(installation, signal)
        assertActive()
        if (action === 'authenticate' && checked.authenticated === false) {
          progress('authorizing')
          assertActive()
          await adapter.authenticate(installation, signal, progress)
          assertActive()
          progress('checking')
          assertActive()
          checked = await adapter.check(installation, signal)
          assertActive()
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
        : 'Connector setup failed. Retry or check the connection.'
      const failedPhase = persistenceFailed ? 'persistence' : this.get(id).operation?.phase ?? action
      const rollbackNeeded = action === 'prepare' && !!previous.installed && !!previous.installation
      let restored = false
      if (rollbackNeeded) {
        try {
          const oldDefinition = this.installedDefinition(def, previous)
          await bridge.installConnectorPlugin(
            oldDefinition,
            previous.installation!,
            customRecord ? { customRecord: { ...customRecord, version: oldDefinition.version } } : undefined,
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
        if (action === 'prepare' && (restored || (!rollbackNeeded && !published))) {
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
        } else if (action === 'authenticate' || action === 'check') {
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
          ...(action === 'prepare' ? previous : {}),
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
        createAdapter: (definition, root) => {
          const bundle = skillCatalog.getSkillRecipe(definition.id, definition.version)
          if (bundle) return skillAdapter.createSkillBundleAdapter(definition, root, bundle)
          const remote = remoteCatalog.getRemoteRecipe(definition.id)
          return remote
            ? remoteAdapter.createRemoteConnectorAdapter(definition, root, remote)
            : adapter.createConnectorAdapter(definition, root)
        },
        bridge,
        root: join(getClaudeConfigHomeDir(), 'connectors'),
        includeInstalledPlugins: true,
      }),
  )
}
