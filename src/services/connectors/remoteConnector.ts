import { connectToServer, fetchToolsForClientStrict, clearServerCache } from '../mcp/client.js'
import { classifyMcpConnectionError, getMcpConnectionError, McpConnectionError } from '../mcp/connectionErrors.js'
import { performMCPOAuthFlow, clearServerTokensFromLocalStorage, clearMcpClientConfig, hasStoredMcpOAuthTokens } from '../mcp/auth.js'
import type { MCPServerConnection, McpHTTPServerConfig, McpSSEServerConfig, ScopedMcpServerConfig } from '../mcp/types.js'
import { savePluginOptions, loadPluginOptions, deletePluginOptions, type PluginOptionSchema, type PluginOptionValues } from '../../utils/plugins/pluginOptionsStorage.js'
import { resolvePluginMcpEnvironment } from '../../utils/plugins/mcpPluginIntegration.js'

import type {
  ConnectorConfiguration,
  ConnectorToolInfo,
  ConnectorUserConfigField,
  RemoteConnectorAuth,
  RemoteConnectorAuthMode,
  RemoteConnectorRecipe,
} from './types.js'
export type { RemoteConnectorRecipe } from './types.js'

export type RemoteConnectorCheck = {
  authenticated: boolean
  verification: 'remote'
  toolCount: number
  tools?: ConnectorToolInfo[]
}
type RemoteConfig = McpHTTPServerConfig | McpSSEServerConfig
export type RemoteConnectorDependencies = {
  probe: (name: string, config: ScopedMcpServerConfig, signal: AbortSignal) => Promise<{ status: 'connected' | 'needs-auth' | 'failed' | 'disabled', toolCount: number, tools?: ConnectorToolInfo[] }>
  oauth: (name: string, config: RemoteConfig, onUrl: (url: string) => void, signal: AbortSignal) => Promise<void>
  disconnect: (name: string, config: ScopedMcpServerConfig) => Promise<void>
  loadOptions: (pluginId: string) => PluginOptionValues
  saveOptions: (pluginId: string, values: PluginOptionValues, schema: PluginOptionSchema) => void
  deleteOptions: (pluginId: string) => void
  clearOAuth: (name: string, config: RemoteConfig) => void
  hasOAuthTokens?: (name: string, config: RemoteConfig) => boolean
}

function ownedName(recipe: RemoteConnectorRecipe): string {
  if (!/^[a-z][a-z0-9-]*$/.test(recipe.id) || recipe.pluginId !== `office-${recipe.id}@haha-connectors`) throw new Error('Invalid managed remote connector identity')
  return `office-${recipe.id}`
}

function validateHttpsEndpoint(raw: string): void {
  const endpoint = new URL(raw)
  if (endpoint.protocol !== 'https:' || endpoint.username || endpoint.password || endpoint.hash || raw.includes('${')) {
    throw new Error('Remote connector requires an official HTTPS endpoint')
  }
}

function validateAuth(auth: RemoteConnectorAuth): void {
  if (auth.type === 'api-key') {
    if (!/^[A-Za-z][A-Za-z0-9_-]*$/.test(auth.name)) throw new Error('Invalid remote connector credential field')
    if (/[\r\n]/.test(auth.prefix ?? '')) throw new Error('Invalid remote connector credential prefix')
    if (auth.fieldKey && !/^[A-Za-z_]\w*$/.test(auth.fieldKey)) throw new Error('Invalid remote connector userConfig fieldKey')
  }
  if (auth.type === 'oauth') {
    if (auth.endpoint !== undefined) validateHttpsEndpoint(auth.endpoint)
    if (auth.authServerMetadataUrl !== undefined) validateHttpsEndpoint(auth.authServerMetadataUrl)
  }
}

function validateRecipe(recipe: RemoteConnectorRecipe): void {
  ownedName(recipe)
  validateHttpsEndpoint(recipe.endpoint)
  if (!['http', 'sse'].includes(recipe.transport)) throw new Error('Unsupported remote connector transport')
  validateAuth(recipe.auth)
  if (recipe.alternateAuth) {
    if (recipe.alternateAuth.type === recipe.auth.type) {
      throw new Error('Alternate remote connector auth mode must differ from primary auth mode')
    }
    validateAuth(recipe.alternateAuth)
  }
}

export function getAvailableRemoteAuthModes(recipe: RemoteConnectorRecipe): RemoteConnectorAuthMode[] {
  return recipe.alternateAuth ? [recipe.auth.type, recipe.alternateAuth.type] : [recipe.auth.type]
}

export function getRemoteEndpointForAuthMode(
  recipe: RemoteConnectorRecipe,
  authMode?: RemoteConnectorAuthMode,
): string {
  return resolveRemoteRecipe(recipe, authMode).endpoint
}

export function resolveRemoteRecipe(
  recipe: RemoteConnectorRecipe,
  authMode?: RemoteConnectorAuthMode,
): RemoteConnectorRecipe {
  validateRecipe(recipe)
  let selectedAuth: RemoteConnectorAuth
  if (!authMode || authMode === recipe.auth.type) {
    selectedAuth = recipe.auth
  } else if (recipe.alternateAuth && authMode === recipe.alternateAuth.type) {
    selectedAuth = recipe.alternateAuth
  } else {
    throw new Error(`Unsupported authentication mode "${authMode}" for connector "${recipe.id}"`)
  }
  const effectiveEndpoint =
    selectedAuth.type === 'oauth' && selectedAuth.endpoint
      ? selectedAuth.endpoint
      : recipe.endpoint
  return {
    ...recipe,
    endpoint: effectiveEndpoint,
    auth: selectedAuth,
    alternateAuth: undefined,
  }
}

const apiKeySchema: PluginOptionSchema = {
  apiKey: { type: 'string', title: 'API Key', description: 'Service API key for this connector', sensitive: true, required: true },
}

export function buildUserConfigSchema(
  fields?: readonly ConnectorUserConfigField[],
  fallbackApiKey?: { fieldKey?: string },
): PluginOptionSchema {
  const schema: PluginOptionSchema = {}
  if (fields) {
    for (const field of fields) {
      schema[field.key] = {
        type: field.type,
        title: field.title,
        description: field.description ?? '',
        ...(field.required !== undefined ? { required: field.required } : {}),
        ...(field.sensitive !== undefined ? { sensitive: field.sensitive } : {}),
        ...(field.default !== undefined ? { default: field.default } : {}),
        ...(field.options !== undefined ? { options: [...field.options] } : {}),
        ...(field.placeholder !== undefined ? { placeholder: field.placeholder } : {}),
      }
    }
  }
  if (fallbackApiKey) {
    const key = fallbackApiKey.fieldKey ?? 'apiKey'
    if (!schema[key]) {
      schema[key] = {
        type: 'string',
        title: 'API Key',
        description: 'Service API key for this connector',
        sensitive: true,
        required: true,
      }
    }
  }
  return schema
}

function recipeUserConfigSchema(recipe: RemoteConnectorRecipe): PluginOptionSchema {
  if (recipe.userConfig && recipe.userConfig.length > 0) {
    return buildUserConfigSchema(
      recipe.userConfig,
      recipe.auth.type === 'api-key' ? { fieldKey: recipe.auth.fieldKey } : undefined,
    )
  }
  if (recipe.auth.type === 'api-key') {
    const key = recipe.auth.fieldKey ?? 'apiKey'
    if (key === 'apiKey') return apiKeySchema
    return buildUserConfigSchema(undefined, { fieldKey: key })
  }
  return {}
}

/**
 * Fetch detailed MCP tool metadata from a connected MCP server client,
 * capturing MCP annotations (`readOnlyHint`, `destructiveHint`, `openWorldHint`)
 * and projecting per-tool `enabled` state against `disabledTools`.
 */
export async function fetchConnectorToolsDetailed(
  client: MCPServerConnection,
  disabledTools: readonly string[] = [],
): Promise<ConnectorToolInfo[]> {
  const tools = await fetchToolsForClientStrict(client)
  const disabledSet = new Set(disabledTools)
  return Promise.all(
    tools.map(async tool => {
      const rawName = tool.mcpInfo?.toolName ?? tool.name
      let description: string | undefined
      if (typeof tool.description === 'function') {
        try {
          const text = await tool.description({} as never, {} as never)
          if (typeof text === 'string' && text.trim()) {
            description = text.trim()
          }
        } catch {
          // Ignore description lookup errors
        }
      }
      const readOnly = typeof tool.isReadOnly === 'function' ? Boolean(tool.isReadOnly({} as never)) : undefined
      const destructive = typeof tool.isDestructive === 'function' ? Boolean(tool.isDestructive({} as never)) : undefined
      const openWorld = typeof tool.isOpenWorld === 'function' ? Boolean(tool.isOpenWorld({} as never)) : undefined
      return {
        name: rawName,
        ...(description ? { description } : {}),
        enabled: !disabledSet.has(rawName) && !disabledSet.has(tool.name),
        ...(readOnly !== undefined ? { readOnly } : {}),
        ...(destructive !== undefined ? { destructive } : {}),
        ...(openWorld !== undefined ? { openWorld } : {}),
      }
    }),
  )
}

export function buildRemotePlugin(recipe: RemoteConnectorRecipe, authMode?: RemoteConnectorAuthMode) {
  const effective = resolveRemoteRecipe(recipe, authMode)
  const config: RemoteConfig = { type: effective.transport, url: effective.endpoint }
  if (effective.auth.type === 'oauth') {
    const oauth: NonNullable<RemoteConfig['oauth']> = {}
    if (effective.auth.clientId) oauth.clientId = effective.auth.clientId
    if (effective.auth.authServerMetadataUrl?.startsWith('https://')) {
      oauth.authServerMetadataUrl = effective.auth.authServerMetadataUrl
    }
    if (Object.keys(oauth).length > 0) config.oauth = oauth
  }
  if (effective.auth.type === 'api-key') {
    const fieldKey = effective.auth.fieldKey ?? 'apiKey'
    const placeholder = `\${user_config.${fieldKey}}`
    if (effective.auth.in === 'header') config.headers = { [effective.auth.name]: `${effective.auth.prefix ?? ''}${placeholder}` }
    else {
      // URLSearchParams would percent-encode the substitution marker itself.
      // Encode only the parameter name here. The saved value is URI encoded.
      const url = new URL(effective.endpoint)
      url.searchParams.delete(effective.auth.name)
      config.url = `${url.toString()}${url.search ? '&' : '?'}${encodeURIComponent(effective.auth.name)}=${placeholder}`
    }
  }
  const userConfig = recipeUserConfigSchema(effective)
  return {
    manifest: {
      name: ownedName(effective),
      version: effective.version,
      description: `Managed ${effective.id} connector`,
      ...(Object.keys(userConfig).length > 0 ? { userConfig } : {}),
    },
    mcpConfig: { mcpServers: { service: config } },
  }
}

async function abortable<T>(work: Promise<T>, signal: AbortSignal, cancel: () => Promise<void>): Promise<T> {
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
  try { return await Promise.race([work, aborted]) }
  finally { if (listener) signal.removeEventListener('abort', listener) }
}

const defaultDependencies: RemoteConnectorDependencies = {
  async probe(name, config, signal) {
    signal.throwIfAborted()
    const work = (async () => {
      const client = await connectToServer(name, config)
      if (client.type === 'failed') throw getMcpConnectionError(client) ?? new McpConnectionError('discovery')
      if (client.type !== 'connected') return { status: client.type === 'needs-auth' ? 'needs-auth' as const : client.type === 'disabled' ? 'disabled' as const : 'failed' as const, toolCount: 0 }
      const tools = await fetchConnectorToolsDetailed(client)
      return { status: 'connected' as const, toolCount: tools.length, tools }
    })()
    return abortable(work, signal, () => clearServerCache(name, config))
  },
  oauth: (name, config, onUrl, signal) => performMCPOAuthFlow(name, config, onUrl, signal, { skipBrowserOpen: true }),
  disconnect: clearServerCache,
  loadOptions: loadPluginOptions,
  saveOptions: savePluginOptions,
  deleteOptions: deletePluginOptions,
  clearOAuth(name, config) {
    clearServerTokensFromLocalStorage(name, config)
    clearMcpClientConfig(name, config)
  },
  hasOAuthTokens: hasStoredMcpOAuthTokens,
}

export function saveRemoteApiKey(
  recipe: RemoteConnectorRecipe,
  rawKey: string,
  dependencies: RemoteConnectorDependencies = defaultDependencies,
  authMode?: RemoteConnectorAuthMode,
): void {
  const effective = resolveRemoteRecipe(recipe, authMode)
  if (effective.auth.type !== 'api-key') throw new Error('This connector does not use an API key')
  const key = rawKey.trim()
  if (!key || key.length > 8192 || /[\u0000-\u001f\u007f]/.test(key) || key.includes('${')) throw new Error('A valid connector API key is required')
  const fieldKey = effective.auth.fieldKey ?? 'apiKey'
  const schema = recipeUserConfigSchema(effective)
  // Query values must be encoded before the existing plugin substitution path;
  // both the probe and normal plugin loader read this same sensitive slot.
  dependencies.saveOptions(effective.pluginId, { [fieldKey]: effective.auth.in === 'query' ? encodeURIComponent(key) : key }, schema)
}

export function validateAndNormalizeConfigurationValues(
  configuration: ConnectorConfiguration,
  schema: PluginOptionSchema,
  queryEncodedKeys: ReadonlySet<string> = new Set(),
): PluginOptionValues {
  const allowedKeys = new Set(Object.keys(schema))
  const toSave: PluginOptionValues = {}

  for (const [key, rawValue] of Object.entries(configuration)) {
    if (!allowedKeys.has(key)) {
      throw new Error(`Unsupported connector configuration field "${key}"`)
    }
    const field = schema[key]!
    if (field.type === 'boolean') {
      if (typeof rawValue !== 'boolean') {
        throw new Error(`Configuration field "${key}" must be a boolean`)
      }
      toSave[key] = rawValue
      continue
    }
    if (field.type === 'number') {
      const num = typeof rawValue === 'number' ? rawValue : typeof rawValue === 'string' && rawValue.trim() !== '' ? Number(rawValue) : Number.NaN
      if (!Number.isFinite(num)) {
        throw new Error(`Configuration field "${key}" must be a valid number`)
      }
      toSave[key] = num
      continue
    }
    if (typeof rawValue !== 'string') {
      throw new Error(`Configuration field "${key}" must be a string`)
    }
    const trimmed = rawValue.trim()
    // Blank sensitive fields retain existing secrets rather than overwriting.
    if (field.sensitive && !trimmed) {
      continue
    }
    if (trimmed.length > 8192 || /[\u0000-\u001f\u007f]/.test(trimmed) || trimmed.includes('${')) {
      throw new Error(`A valid value is required for configuration field "${key}"`)
    }
    if (field.options && field.options.length > 0 && trimmed && !field.options.includes(trimmed)) {
      throw new Error(`Configuration field "${key}" must be one of: ${field.options.join(', ')}`)
    }
    toSave[key] = queryEncodedKeys.has(key) ? encodeURIComponent(trimmed) : trimmed
  }

  return toSave
}

export function saveRemoteConfiguration(
  recipe: RemoteConnectorRecipe,
  configuration: ConnectorConfiguration,
  dependencies: RemoteConnectorDependencies = defaultDependencies,
  authMode?: RemoteConnectorAuthMode,
): void {
  const effective = resolveRemoteRecipe(recipe, authMode)
  const schema = recipeUserConfigSchema(effective)
  const queryEncodedKeys = new Set<string>()
  if (effective.auth.type === 'api-key' && effective.auth.in === 'query') {
    queryEncodedKeys.add(effective.auth.fieldKey ?? 'apiKey')
  }
  const values = validateAndNormalizeConfigurationValues(configuration, schema, queryEncodedKeys)
  if (Object.keys(values).length === 0) return
  dependencies.saveOptions(effective.pluginId, values, schema)
}

export function createRemoteConnectorBridge(
  recipe: RemoteConnectorRecipe,
  dependencies: RemoteConnectorDependencies = defaultDependencies,
  authMode?: RemoteConnectorAuthMode,
) {
  const effective = resolveRemoteRecipe(recipe, authMode)
  const built = buildRemotePlugin(effective)
  const template = built.mcpConfig.mcpServers.service
  const schema = recipeUserConfigSchema(effective)
  const serverName = `plugin:${ownedName(effective)}:service`
  function isConfigured(): boolean {
    const requiredKeys = Object.entries(schema)
      .filter(([, field]) => field.required === true)
      .map(([key]) => key)
    if (requiredKeys.length === 0) return true
    const options = dependencies.loadOptions(effective.pluginId)
    return requiredKeys.every(key => {
      const value = options[key]
      if (typeof value === 'string') return Boolean(value)
      return value !== undefined
    })
  }
  function config(): ScopedMcpServerConfig & RemoteConfig {
    if (!isConfigured()) throw new Error('Configure the connector API key first')
    const resolved = resolvePluginMcpEnvironment(template, { path: '', source: effective.pluginId }, dependencies.loadOptions(effective.pluginId)) as RemoteConfig
    return { ...resolved, scope: 'dynamic', pluginSource: effective.pluginId }
  }
  return {
    serverName,
    isConfigured,
    async check(signal: AbortSignal): Promise<RemoteConnectorCheck> {
      const remote = config()
      if (effective.auth.type === 'oauth' && dependencies.hasOAuthTokens && !dependencies.hasOAuthTokens(serverName, remote)) {
        return { authenticated: false, verification: 'remote', toolCount: 0 }
      }
      let result: Awaited<ReturnType<RemoteConnectorDependencies['probe']>>
      try {
        signal.throwIfAborted()
        // Explicit checks must not reuse a cached connection/tool list: this
        // revalidates the same owned server without invoking business tools.
        await dependencies.disconnect(serverName, remote)
        signal.throwIfAborted()
        result = await dependencies.probe(serverName, remote, AbortSignal.any([signal, AbortSignal.timeout(30_000)]))
        signal.throwIfAborted()
      }
      catch (error) {
        signal.throwIfAborted()
        const safeError = classifyMcpConnectionError(error)
        if (safeError.kind === 'authentication') return { authenticated: false, verification: 'remote', toolCount: 0 }
        throw safeError
      }
      if (result.status === 'needs-auth') return { authenticated: false, verification: 'remote', toolCount: 0 }
      if (result.status !== 'connected' || result.toolCount < 1) throw new McpConnectionError('discovery')
      return {
        authenticated: true,
        verification: 'remote',
        toolCount: result.toolCount,
        ...(result.tools ? { tools: result.tools } : {}),
      }
    },
    async authenticate(signal: AbortSignal, progress: (phase: string, authUrl?: string) => void): Promise<void> {
      if (effective.auth.type !== 'oauth') { if (!isConfigured()) throw new Error('Configure the connector API key first'); return }
      progress('authorizing')
      const remote = config()
      try { await dependencies.oauth(serverName, remote, (candidate) => {
        const url = new URL(candidate)
        if (url.protocol !== 'https:' || url.username || url.password) throw new Error('Invalid remote connector authorization URL')
        progress('awaiting-authorization', url.toString())
      }, AbortSignal.any([signal, AbortSignal.timeout(300_000)])) }
      catch (error) {
        signal.throwIfAborted()
        throw classifyMcpConnectionError(error, 'authentication')
      }
      await dependencies.disconnect(serverName, remote)
    },
    async deactivate(): Promise<void> {
      if (isConfigured()) await dependencies.disconnect(serverName, config())
    },
    async removeCredentials(): Promise<void> {
      // Identity was validated as an application-owned plugin. No user/global
      // MCP config is deleted and no remote service-wide revoke is performed.
      if (isConfigured()) {
        const remote = config()
        await dependencies.disconnect(serverName, remote)
        if (effective.auth.type === 'oauth') dependencies.clearOAuth(serverName, remote)
      }
      // Also clear OAuth tokens if the recipe supports OAuth in an alternate mode.
      if (effective.auth.type !== 'oauth' && (recipe.auth.type === 'oauth' || recipe.alternateAuth?.type === 'oauth')) {
        const oauthPlugin = buildRemotePlugin(recipe, 'oauth')
        const oauthRemote: ScopedMcpServerConfig & RemoteConfig = {
          ...oauthPlugin.mcpConfig.mcpServers.service,
          scope: 'dynamic',
          pluginSource: effective.pluginId,
        }
        await dependencies.disconnect(serverName, oauthRemote)
        dependencies.clearOAuth(serverName, oauthRemote)
      }
      dependencies.deleteOptions(effective.pluginId)
    },
  }
}
