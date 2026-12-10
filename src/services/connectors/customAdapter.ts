import { mkdir, rm } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import {
  clearAllServerOAuthStateByName,
  clearMcpClientConfig,
  clearServerTokensFromLocalStorage,
  hasStoredMcpOAuthTokens,
  performMCPOAuthFlow,
} from '../mcp/auth.js'
import { clearServerCache, connectToServer } from '../mcp/client.js'
import { classifyMcpConnectionError, getMcpConnectionError, McpConnectionError } from '../mcp/connectionErrors.js'
import type {
  McpHTTPServerConfig,
  McpSSEServerConfig,
  McpServerConfig,
  McpStdioServerConfig,
  ScopedMcpServerConfig,
} from '../mcp/types.js'
import { resolvePluginMcpEnvironment } from '../../utils/plugins/mcpPluginIntegration.js'
import {
  deletePluginOptions,
  loadPluginOptions,
  savePluginOptions,
  type PluginOptionSchema,
  type PluginOptionValues,
} from '../../utils/plugins/pluginOptionsStorage.js'
import {
  CUSTOM_CONNECTOR_MARKETPLACE,
  validateCustomConnectorId,
  validateCustomConnectorInput,
} from './customRegistry.js'
import {
  extractUserConfigRefsFromHeaders,
  resolveBridgeRuntimeCommand,
  type BridgeRuntimeProbeOptions,
} from './httpApiBridge.js'
import {
  buildUserConfigSchema,
  fetchConnectorToolsDetailed,
  validateAndNormalizeConfigurationValues,
} from './remoteConnector.js'
import type {
  ConnectorAdapter,
  ConnectorCheck,
  ConnectorConfiguration,
  ConnectorInstallation,
  ConnectorToolInfo,
  CustomConnectorRecord,
} from './types.js'

type CustomRemoteConfig = McpHTTPServerConfig | McpSSEServerConfig
type CustomMcpConfig = CustomRemoteConfig | McpStdioServerConfig

export type CustomConnectorProbeResult = {
  status: 'connected' | 'needs-auth' | 'failed' | 'disabled'
  toolCount: number
  tools?: ConnectorToolInfo[]
}

export type CustomConnectorDependencies = {
  probe: (
    name: string,
    config: ScopedMcpServerConfig,
    signal: AbortSignal,
    disabledTools?: readonly string[],
  ) => Promise<CustomConnectorProbeResult>
  oauth: (
    name: string,
    config: CustomRemoteConfig,
    onUrl: (url: string) => void,
    signal: AbortSignal,
  ) => Promise<void>
  disconnect: (name: string, config: ScopedMcpServerConfig) => Promise<void>
  loadOptions: (pluginId: string) => PluginOptionValues
  saveOptions: (
    pluginId: string,
    values: PluginOptionValues,
    schema: PluginOptionSchema,
  ) => void
  deleteOptions: (pluginId: string) => void
  clearOAuth: (name: string, config: CustomRemoteConfig) => void
  clearAllOAuthByName?: (name: string) => void
  hasOAuthTokens?: (name: string, config: CustomRemoteConfig) => boolean
}

export type CustomAdapterDependencies = {
  createBridge: typeof createCustomConnectorBridge
  saveConfiguration: typeof saveCustomConnectorConfiguration
  pluginRoot?: string
  bridgeScriptPath?: string
}

export function resolveDefaultBridgeRuntimeCommand(
  options?: BridgeRuntimeProbeOptions,
): string {
  return resolveBridgeRuntimeCommand(undefined, options)
}

const USER_CONFIG_PLACEHOLDER_RE = /\$\{user_config\.([A-Za-z][A-Za-z0-9_]{0,63})\}/g

function extractUserConfigRefsFromStrings(values: Iterable<unknown>): string[] {
  const keys = new Set<string>()
  for (const value of values) {
    if (typeof value !== 'string') continue
    for (const match of value.matchAll(USER_CONFIG_PLACEHOLDER_RE)) {
      if (match[1]) keys.add(match[1])
    }
  }
  return [...keys]
}

function extractCustomUserConfigRefs(record: CustomConnectorRecord): string[] {
  const keys = new Set<string>()
  if (record.kind === 'http-api' || record.kind === 'mcp-remote') {
    for (const key of extractUserConfigRefsFromHeaders(
      record.headers,
      record.auth?.type === 'headers' ? record.auth.headers : undefined,
    )) {
      keys.add(key)
    }
    for (const key of extractUserConfigRefsFromStrings([record.headersHelper])) {
      keys.add(key)
    }
  }
  if (record.kind === 'mcp-stdio' || record.kind === 'http-api') {
    for (const key of extractUserConfigRefsFromStrings([
      record.command,
      record.cwd,
      ...Object.values(record.env ?? {}),
      ...(record.args ?? []),
    ])) {
      keys.add(key)
    }
  }
  return [...keys]
}

function validateCustomRecord(record: CustomConnectorRecord): void {
  const validId = validateCustomConnectorId(record.id)
  if (record.pluginId !== `${validId}@${CUSTOM_CONNECTOR_MARKETPLACE}`) {
    throw new Error('Invalid custom connector plugin identity')
  }
  if (!/^\d+\.\d+\.\d+(?:[-+][A-Za-z0-9.-]+)?$/.test(record.version)) {
    throw new Error('Invalid custom connector version')
  }
  validateCustomConnectorInput(record)
}

export function getCustomUserConfigSchema(
  record: CustomConnectorRecord,
): PluginOptionSchema {
  const schema = buildUserConfigSchema(
    record.userConfig,
    record.auth?.type === 'api-key' ? { fieldKey: record.auth.fieldKey } : undefined,
  )
  for (const key of extractCustomUserConfigRefs(record)) {
    if (!schema[key]) {
      const sensitive = /token|key|secret|password|passwd|auth/i.test(key)
      schema[key] = {
        type: 'string',
        title: key,
        description: `Configuration value for ${key}`,
        required: true,
        ...(sensitive ? { sensitive: true } : {}),
      }
    }
  }
  return schema
}

function buildCustomMcpServerConfig(
  record: CustomConnectorRecord,
  options?: { bridgeScriptPath?: string },
): CustomMcpConfig {
  if (record.kind === 'mcp-stdio') {
    const config: McpStdioServerConfig = {
      type: 'stdio',
      command: record.command!.trim(),
      args: [...(record.args ?? [])],
    }
    if (record.env && Object.keys(record.env).length > 0) {
      config.env = { ...record.env }
    }
    if (record.cwd && record.cwd.trim()) {
      config.cwd = record.cwd.trim()
    }
    return config
  }

  if (record.kind === 'http-api') {
    const scriptPath =
      options?.bridgeScriptPath ??
      record.bridgeScriptPath ??
      '${CLAUDE_PLUGIN_ROOT}/bridge.mjs'
    const command = record.command?.trim() || resolveDefaultBridgeRuntimeCommand()
    const args =
      record.args && record.args.length > 0 ? [...record.args] : [scriptPath]
    const env: Record<string, string> = { ...(record.env ?? {}) }

    const schema = getCustomUserConfigSchema(record)
    const referencedKeys = new Set<string>([
      ...extractCustomUserConfigRefs(record),
      ...(record.auth?.type === 'api-key' ? [record.auth.fieldKey ?? 'apiKey'] : []),
    ])
    for (const [key, field] of Object.entries(schema)) {
      if (field.required === true || field.default !== undefined || referencedKeys.has(key)) {
        referencedKeys.add(key)
      }
    }
    for (const key of referencedKeys) {
      const bridgeEnvVar = `HAHA_HTTP_API_CFG_${key}`
      if (!(bridgeEnvVar in env)) {
        env[bridgeEnvVar] = `\${user_config.${key}}`
      }
    }

    return {
      type: 'stdio',
      command,
      args,
      ...(Object.keys(env).length > 0 ? { env } : {}),
    }
  }

  // mcp-remote (supports both intranet http:// and https://, plus http/sse transports)
  const transport = record.mcpTransport === 'sse' ? 'sse' : 'http'
  const endpoint = record.endpoint!.trim()
  const headers: Record<string, string> = { ...(record.headers ?? {}) }
  let urlString = endpoint

  if (record.auth?.type === 'headers') {
    Object.assign(headers, record.auth.headers)
  } else if (record.auth?.type === 'api-key') {
    const fieldKey = record.auth.fieldKey ?? 'apiKey'
    const placeholder = `\${user_config.${fieldKey}}`
    if (record.auth.in === 'header') {
      headers[record.auth.name] = `${record.auth.prefix ?? ''}${placeholder}`
    } else {
      const parsed = new URL(endpoint)
      parsed.searchParams.delete(record.auth.name)
      urlString = `${parsed.toString()}${parsed.search ? '&' : '?'}${encodeURIComponent(record.auth.name)}=${placeholder}`
    }
  }

  const config: CustomRemoteConfig = {
    type: transport,
    url: urlString,
    ...(Object.keys(headers).length > 0 ? { headers } : {}),
    ...(record.headersHelper?.trim()
      ? { headersHelper: record.headersHelper.trim() }
      : {}),
  }

  if (record.auth?.type === 'oauth') {
    const oauth: NonNullable<CustomRemoteConfig['oauth']> = {}
    if (record.auth.clientId) oauth.clientId = record.auth.clientId
    if (record.auth.authServerMetadataUrl?.startsWith('https://')) {
      oauth.authServerMetadataUrl = record.auth.authServerMetadataUrl
    }
    if (record.auth.scopes && record.auth.scopes.length > 0) {
      oauth.scopes = [...record.auth.scopes]
    }
    if (Object.keys(oauth).length > 0) {
      config.oauth = oauth
    }
  }

  return config
}

export function buildCustomConnectorPlugin(
  record: CustomConnectorRecord,
  options?: { bridgeScriptPath?: string },
) {
  validateCustomRecord(record)
  const userConfigSchema = getCustomUserConfigSchema(record)
  const serverConfig = buildCustomMcpServerConfig(record, options)
  const serverName = `plugin:${record.id}:service`

  return {
    serverName,
    userConfigSchema,
    manifest: {
      name: record.id,
      version: record.version,
      description: record.description?.trim() || `${record.displayName} custom connector`,
      ...(Object.keys(userConfigSchema).length > 0
        ? { userConfig: userConfigSchema }
        : {}),
    },
    mcpConfig: {
      mcpServers: {
        service: serverConfig as McpServerConfig,
      },
    },
  }
}

async function abortable<T>(
  work: Promise<T>,
  signal: AbortSignal,
  cancel: () => Promise<void>,
): Promise<T> {
  signal.throwIfAborted()
  let listener: (() => void) | undefined
  const aborted = new Promise<never>((_resolve, reject) => {
    listener = () => {
      void cancel().catch(() => {})
      reject(signal.reason)
    }
    signal.addEventListener('abort', listener, { once: true })
    if (signal.aborted) listener()
  })
  try {
    return await Promise.race([work, aborted])
  } finally {
    if (listener) signal.removeEventListener('abort', listener)
  }
}

const defaultDependencies: CustomConnectorDependencies = {
  async probe(name, config, signal, disabledTools) {
    signal.throwIfAborted()
    const work = (async () => {
      const client = await connectToServer(name, config)
      if (client.type === 'failed') {
        throw getMcpConnectionError(client) ?? new McpConnectionError('discovery')
      }
      if (client.type !== 'connected') {
        return {
          status:
            client.type === 'needs-auth'
              ? ('needs-auth' as const)
              : client.type === 'disabled'
                ? ('disabled' as const)
                : ('failed' as const),
          toolCount: 0,
        }
      }
      const tools = await fetchConnectorToolsDetailed(client, disabledTools)
      return { status: 'connected' as const, toolCount: tools.length, tools }
    })()
    return abortable(work, signal, () => clearServerCache(name, config))
  },
  oauth: (name, config, onUrl, signal) =>
    performMCPOAuthFlow(name, config, onUrl, signal, { skipBrowserOpen: true }),
  disconnect: clearServerCache,
  loadOptions: loadPluginOptions,
  saveOptions: savePluginOptions,
  deleteOptions: deletePluginOptions,
  clearOAuth(name, config) {
    clearServerTokensFromLocalStorage(name, config)
    clearMcpClientConfig(name, config)
  },
  clearAllOAuthByName: clearAllServerOAuthStateByName,
  hasOAuthTokens: hasStoredMcpOAuthTokens,
}

export function saveCustomConnectorConfiguration(
  record: CustomConnectorRecord,
  configuration: ConnectorConfiguration,
  dependencies: CustomConnectorDependencies = defaultDependencies,
): void {
  validateCustomRecord(record)
  const schema = getCustomUserConfigSchema(record)
  const queryEncodedKeys = new Set<string>()
  if (
    record.kind === 'mcp-remote' &&
    record.auth?.type === 'api-key' &&
    record.auth.in === 'query'
  ) {
    queryEncodedKeys.add(record.auth.fieldKey ?? 'apiKey')
  }
  const values = validateAndNormalizeConfigurationValues(
    configuration,
    schema,
    queryEncodedKeys,
  )
  if (Object.keys(values).length === 0) return
  dependencies.saveOptions(record.pluginId, values, schema)
}

export function createCustomConnectorBridge(
  record: CustomConnectorRecord,
  dependencies: CustomConnectorDependencies = defaultDependencies,
  options?: { pluginRoot?: string; bridgeScriptPath?: string },
) {
  const built = buildCustomConnectorPlugin(record, {
    bridgeScriptPath: options?.bridgeScriptPath,
  })
  const template = built.mcpConfig.mcpServers.service
  const schema = built.userConfigSchema
  const serverName = built.serverName

  function loadOptionsWithDefaults(): PluginOptionValues {
    const defaults: PluginOptionValues = {}
    for (const [key, field] of Object.entries(schema)) {
      if (field.default !== undefined) {
        defaults[key] = field.default
      }
    }
    return { ...defaults, ...dependencies.loadOptions(record.pluginId) }
  }

  function isConfigured(): boolean {
    const requiredKeys = Object.entries(schema)
      .filter(([, field]) => field.required === true)
      .map(([key]) => key)
    if (requiredKeys.length === 0) return true
    const stored = loadOptionsWithDefaults()
    return requiredKeys.every(key => {
      const value = stored[key]
      if (typeof value === 'string') return Boolean(value)
      return value !== undefined
    })
  }

  function config(): ScopedMcpServerConfig {
    if (!isConfigured()) {
      throw new Error('Configure the required connector fields first')
    }
    const resolved = resolvePluginMcpEnvironment(
      template,
      { path: options?.pluginRoot ?? '', source: record.pluginId },
      loadOptionsWithDefaults(),
    )
    return {
      ...resolved,
      scope: 'dynamic',
      pluginSource: record.pluginId,
    } as ScopedMcpServerConfig
  }

  return {
    serverName,
    isConfigured,
    async check(signal: AbortSignal): Promise<ConnectorCheck> {
      const serverConfig = config()
      if (
        record.kind === 'mcp-remote' &&
        record.auth?.type === 'oauth' &&
        dependencies.hasOAuthTokens &&
        !dependencies.hasOAuthTokens(serverName, serverConfig as CustomRemoteConfig)
      ) {
        return { authenticated: false, verification: 'remote', toolCount: 0 }
      }
      let result: CustomConnectorProbeResult
      try {
        signal.throwIfAborted()
        await dependencies.disconnect(serverName, serverConfig)
        signal.throwIfAborted()
        result = await dependencies.probe(
          serverName,
          serverConfig,
          AbortSignal.any([signal, AbortSignal.timeout(30_000)]),
          record.disabledTools,
        )
        signal.throwIfAborted()
      } catch (error) {
        signal.throwIfAborted()
        const safeError = classifyMcpConnectionError(error)
        if (safeError.kind === 'authentication') {
          return { authenticated: false, verification: 'remote', toolCount: 0 }
        }
        throw safeError
      }
      if (result.status === 'needs-auth') {
        return { authenticated: false, verification: 'remote', toolCount: 0 }
      }
      if (result.status !== 'connected' || result.toolCount < 1) {
        throw new McpConnectionError('discovery')
      }
      return {
        authenticated: true,
        verification: 'remote',
        toolCount: result.toolCount,
        ...(result.tools ? { tools: result.tools } : {}),
      }
    },
    async authenticate(
      signal: AbortSignal,
      progress: (phase: string, authUrl?: string) => void,
    ): Promise<void> {
      if (record.kind !== 'mcp-remote' || record.auth?.type !== 'oauth') {
        if (!isConfigured()) {
          throw new Error('Configure the required connector fields first')
        }
        return
      }
      progress('authorizing')
      const serverConfig = config() as ScopedMcpServerConfig & CustomRemoteConfig
      try {
        await dependencies.oauth(
          serverName,
          serverConfig,
          candidate => {
            const parsed = new URL(candidate)
            if (
              parsed.protocol !== 'https:' ||
              parsed.username ||
              parsed.password
            ) {
              throw new Error('Invalid custom connector authorization URL')
            }
            progress('awaiting-authorization', parsed.toString())
          },
          AbortSignal.any([signal, AbortSignal.timeout(300_000)]),
        )
      } catch (error) {
        signal.throwIfAborted()
        throw classifyMcpConnectionError(error, 'authentication')
      }
      await dependencies.disconnect(serverName, serverConfig)
    },
    async deactivate(): Promise<void> {
      if (isConfigured()) {
        await dependencies.disconnect(serverName, config())
      }
    },
    async removeCredentials(): Promise<void> {
      if (isConfigured()) {
        const serverConfig = config()
        await dependencies.disconnect(serverName, serverConfig)
        if (record.kind === 'mcp-remote' && record.auth?.type === 'oauth') {
          dependencies.clearOAuth(
            serverName,
            serverConfig as CustomRemoteConfig,
          )
        }
      }
      // Clear any OAuth tokens/client registrations stored under prior endpoint,
      // header, or auth-mode hashes even if the connector is currently unconfigured
      // or no longer uses OAuth.
      dependencies.clearAllOAuthByName?.(serverName)
      dependencies.deleteOptions(record.pluginId)
    },
  }
}

const defaultAdapterDependencies: CustomAdapterDependencies = {
  createBridge: createCustomConnectorBridge,
  saveConfiguration: saveCustomConnectorConfiguration,
}

export function createCustomConnectorAdapter(
  record: CustomConnectorRecord,
  rootDirectory: string,
  dependencies: Partial<CustomAdapterDependencies> = {},
): ConnectorAdapter {
  validateCustomRecord(record)
  const deps: CustomAdapterDependencies = {
    ...defaultAdapterDependencies,
    ...dependencies,
  }
  const directory = join(resolve(rootDirectory), 'custom', record.id, record.version)
  const bridge = deps.createBridge(record, undefined, {
    pluginRoot: deps.pluginRoot ?? directory,
    bridgeScriptPath: deps.bridgeScriptPath ?? record.bridgeScriptPath,
  })

  function validateInstallation(value: ConnectorInstallation): void {
    if (resolve(value.directory) !== directory) {
      throw new Error('Invalid custom connector installation')
    }
  }

  return {
    async configure(configuration) {
      const schema = getCustomUserConfigSchema(record)
      const queryEncoded = new Set<string>()
      if (
        record.kind === 'mcp-remote' &&
        record.auth?.type === 'api-key' &&
        record.auth.in === 'query'
      ) {
        queryEncoded.add(record.auth.fieldKey ?? 'apiKey')
      }
      const normalized = validateAndNormalizeConfigurationValues(
        configuration,
        schema,
        queryEncoded,
      )
      if (Object.keys(normalized).length === 0) return
      await bridge.deactivate()
      deps.saveConfiguration(record, configuration)
    },
    async prepare(signal, progress) {
      signal.throwIfAborted()
      progress('preparing-plugin')
      await mkdir(directory, { recursive: true, mode: 0o700 })
      signal.throwIfAborted()
      return {
        directory,
        command: record.command ?? '',
        args: [...(record.args ?? [])],
        env: { ...(record.env ?? {}) },
      }
    },
    async authenticate(installation, signal, progress) {
      validateInstallation(installation)
      signal.throwIfAborted()
      if (!bridge.isConfigured()) {
        throw new Error('Configure the required connector fields first')
      }
      await bridge.authenticate(signal, progress)
    },
    async check(installation, signal) {
      validateInstallation(installation)
      signal.throwIfAborted()
      if (!bridge.isConfigured()) {
        return { authenticated: false, verification: 'remote' }
      }
      return bridge.check(signal)
    },
    async deactivate() {
      await bridge.deactivate()
    },
    async remove(installation) {
      validateInstallation(installation)
      await bridge.removeCredentials()
      await rm(dirname(directory), { recursive: true, force: true })
    },
  }
}
