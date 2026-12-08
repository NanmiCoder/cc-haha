import type {
  ConnectorCategory,
  ConnectorImportDetectedFormat,
  ConnectorImportFormat,
  ConnectorImportPreviewItem,
  ConnectorImportPreviewResult,
  ConnectorUserConfigField,
  CustomConnectorAuth,
  CustomConnectorInput,
  McpTransportKind,
} from './types.js'

const VALID_CONFIG_KEY_RE = /^[A-Za-z][A-Za-z0-9_]{0,63}$/
const DISALLOWED_OBJECT_KEYS = new Set(['__proto__', 'constructor', 'prototype'])
const SECRET_HEADER_NAME_RE = /^(?:authorization|proxy-authorization|x-api-key|api-key|apikey|x-auth-token|x-access-token|x-token|token|x-secret|secret|x-csrf-token|cookie|x-private-key|private-key)$/i
const SECRET_KEY_HINT_RE = /(?:token|api[_-]?key|apikey|secret|pass(?:word)?|auth|credential|private[_-]?key|access[_-]?key|cookie|bearer|signature)/i
const AUTH_PREFIX_RE = /^(Bearer|Basic|Token|ApiKey)\s+(.+)$/i
const SECRET_VALUE_PREFIX_RE = /^(?:sk-|ghp_|gho_|ghu_|ghs_|glpat-|xoxb-|xoxp-|xapp-|AKIA[0-9A-Z]{16}|eyJ[A-Za-z0-9_-]+\.)/
const USER_CONFIG_PLACEHOLDER_RE = /\$\{user_config\.[A-Za-z][A-Za-z0-9_]{0,63}\}/
const ENV_PLACEHOLDER_RE = /\$\{([A-Za-z_][A-Za-z0-9_]*)(?::-([^}]*))?\}/g

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value))
}

export function slugifyConnectorId(raw: string): string {
  const normalized = raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .replace(/-{2,}/g, '-')
  if (!normalized) return 'custom-connector'
  return normalized.slice(0, 63).replace(/-+$/, '') || 'custom-connector'
}

function toConfigFieldKey(raw: string): string {
  let key = raw
    .trim()
    .replace(/[^A-Za-z0-9_]+/g, '_')
    .replace(/^_+|_+$/g, '')
  if (!key) key = 'secret_value'
  if (!/^[A-Za-z]/.test(key)) key = `k_${key}`
  key = key.slice(0, 64)
  return VALID_CONFIG_KEY_RE.test(key) ? key : 'secret_value'
}

function humanizeFieldTitle(key: string): string {
  return key
    .replace(/[_-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/\b\w/g, (ch) => ch.toUpperCase())
}

function ensureUserConfigField(
  fields: Map<string, ConnectorUserConfigField>,
  key: string,
  opts: {
    title?: string
    description?: string
    sensitive?: boolean
    required?: boolean
    defaultValue?: string
    placeholder?: string
  } = {},
): string {
  const fieldKey = toConfigFieldKey(key)
  const existing = fields.get(fieldKey)
  if (existing) {
    if (opts.sensitive) existing.sensitive = true
    if (opts.required === true) existing.required = true
    return fieldKey
  }
  const sensitive = opts.sensitive ?? SECRET_KEY_HINT_RE.test(fieldKey)
  fields.set(fieldKey, {
    key: fieldKey,
    type: 'string',
    title: opts.title ?? humanizeFieldTitle(fieldKey),
    ...(opts.description ? { description: opts.description } : {}),
    required: opts.required ?? true,
    sensitive,
    ...(!sensitive && opts.defaultValue !== undefined ? { default: opts.defaultValue } : {}),
    ...(opts.placeholder ? { placeholder: opts.placeholder } : {}),
  })
  return fieldKey
}

type SecretExtraction = {
  key: string
  value?: string
  source?: string
}

type ValueProcessContext = {
  userConfig: Map<string, ConnectorUserConfigField>
  extractedSecrets: SecretExtraction[]
  warnings: string[]
}

function recordExtractedSecret(ctx: ValueProcessContext, secret: SecretExtraction): void {
  const existing = ctx.extractedSecrets.find((item) => item.key === secret.key)
  if (!existing) {
    ctx.extractedSecrets.push(secret)
  } else if (secret.value && !existing.value) {
    existing.value = secret.value
  }
}

function processConfigValue(
  rawValue: unknown,
  location: string,
  ctx: ValueProcessContext,
  options: {
    keyHint?: string
    isSecretHeader?: boolean
    isSecretEnvKey?: boolean
  } = {},
): string | undefined {
  if (typeof rawValue === 'number' || typeof rawValue === 'boolean') {
    return String(rawValue)
  }
  if (typeof rawValue !== 'string') {
    return undefined
  }

  const value = rawValue
  if (USER_CONFIG_PLACEHOLDER_RE.test(value)) {
    for (const match of value.matchAll(/\$\{user_config\.([A-Za-z][A-Za-z0-9_]{0,63})\}/g)) {
      const key = match[1]!
      ensureUserConfigField(ctx.userConfig, key, {
        sensitive: Boolean(options.isSecretHeader || options.isSecretEnvKey || SECRET_KEY_HINT_RE.test(key)),
        description: `Referenced by ${location}`,
      })
    }
    return value
  }

  // Convert ${ENV_VAR} or ${ENV_VAR:-default} into ${user_config.ENV_VAR}
  let hasEnvPlaceholder = false
  const converted = value.replace(ENV_PLACEHOLDER_RE, (_full, varName: string, fallback?: string) => {
    hasEnvPlaceholder = true
    const fieldKey = toConfigFieldKey(varName)
    const sensitive = Boolean(options.isSecretHeader || options.isSecretEnvKey || SECRET_KEY_HINT_RE.test(varName))
    ensureUserConfigField(ctx.userConfig, fieldKey, {
      sensitive,
      required: fallback === undefined,
      ...(fallback !== undefined && !sensitive ? { defaultValue: fallback } : {}),
      description: `Imported from placeholder \${${varName}} at ${location}`,
    })
    if (sensitive) {
      recordExtractedSecret(ctx, {
        key: fieldKey,
        source: `${location}:\${${varName}}`,
      })
    }
    return `\${user_config.${fieldKey}}`
  })
  if (hasEnvPlaceholder) {
    return converted
  }

  // Extract static secret-like header values into userConfig
  const trimmed = value.trim()
  if (!trimmed) return value

  if (options.isSecretHeader || SECRET_VALUE_PREFIX_RE.test(trimmed)) {
    const authMatch = trimmed.match(AUTH_PREFIX_RE)
    const prefix = authMatch ? `${authMatch[1]} ` : ''
    const secretVal = authMatch ? authMatch[2]! : trimmed
    const baseKey = options.keyHint ? toConfigFieldKey(options.keyHint) : 'api_key'
    const fieldKey = ensureUserConfigField(ctx.userConfig, baseKey, {
      sensitive: true,
      required: true,
      description: `Extracted secret from ${location}`,
    })
    recordExtractedSecret(ctx, {
      key: fieldKey,
      value: secretVal,
      source: `${location} (static secret extracted)`,
    })
    ctx.warnings.push(`Extracted static secret from ${location} into secure userConfig field "${fieldKey}".`)
    return `${prefix}\${user_config.${fieldKey}}`
  }

  if (options.isSecretEnvKey && !/^(?:true|false|0|1)$/i.test(trimmed)) {
    const fieldKey = ensureUserConfigField(ctx.userConfig, options.keyHint ?? 'secret', {
      sensitive: true,
      required: true,
      description: `Extracted secret env variable from ${location}`,
    })
    recordExtractedSecret(ctx, {
      key: fieldKey,
      value: trimmed,
      source: `${location} (static secret extracted)`,
    })
    ctx.warnings.push(`Extracted static secret env "${options.keyHint}" into secure userConfig field "${fieldKey}".`)
    return `\${user_config.${fieldKey}}`
  }

  return value
}

function normalizeTransport(raw: unknown, hasCommand: boolean, hasUrl: boolean): McpTransportKind | null {
  if (typeof raw === 'string') {
    const lower = raw.trim().toLowerCase()
    if (lower === 'streamable-http' || lower === 'streamablehttp' || lower === 'http') return 'http'
    if (lower === 'sse') return 'sse'
    if (lower === 'stdio') return 'stdio'
    return null
  }
  if (hasCommand) return 'stdio'
  if (hasUrl) return 'http'
  return null
}

function parseServerConfigToItem(
  rawName: string,
  config: Record<string, unknown>,
  meta: { idHint?: string, description?: string, category?: ConnectorCategory } = {},
): ConnectorImportPreviewItem | null {
  const ctx: ValueProcessContext = {
    userConfig: new Map(),
    extractedSecrets: [],
    warnings: [],
  }

  const rawCommand = config.command
  const rawUrl = config.url
  const hasCommand = typeof rawCommand === 'string' && rawCommand.trim().length > 0
  const hasUrl = typeof rawUrl === 'string' && rawUrl.trim().length > 0
  const rawTransport = config.transport ?? config.type
  const transport = normalizeTransport(rawTransport, hasCommand, hasUrl)
  if (!transport) {
    return null
  }

  const id = slugifyConnectorId(meta.idHint || rawName)
  const displayName = rawName.trim() || id

  const input: CustomConnectorInput = {
    id,
    displayName,
    ...(meta.description ? { description: meta.description } : {}),
    ...(meta.category ? { category: meta.category } : {}),
    kind: transport === 'stdio' ? 'mcp-stdio' : 'mcp-remote',
    mcpTransport: transport,
    importedFrom: 'mcp-json',
  }

  const rawTimeout = config.toolCallTimeoutMs ?? config.timeout
  if (typeof rawTimeout === 'number' && Number.isFinite(rawTimeout) && rawTimeout > 0) {
    input.toolCallTimeoutMs = Math.round(rawTimeout)
  }

  if (transport === 'stdio') {
    const command = processConfigValue(config.command, `${rawName}.command`, ctx)
    if (!command || !command.trim()) return null
    input.command = command.trim()

    if (Array.isArray(config.args)) {
      const args: string[] = []
      for (let i = 0; i < config.args.length; i++) {
        const processed = processConfigValue(config.args[i], `${rawName}.args[${i}]`, ctx)
        if (processed !== undefined) args.push(processed)
      }
      if (args.length > 0) input.args = args
    }

    if (config.cwd !== undefined) {
      const cwd = processConfigValue(config.cwd, `${rawName}.cwd`, ctx)
      if (cwd && cwd.trim()) input.cwd = cwd.trim()
    }

    if (isPlainObject(config.env)) {
      const env: Record<string, string> = {}
      for (const [envKey, envVal] of Object.entries(config.env)) {
        if (DISALLOWED_OBJECT_KEYS.has(envKey)) continue
        const processed = processConfigValue(envVal, `${rawName}.env.${envKey}`, ctx, {
          keyHint: envKey,
          isSecretEnvKey: SECRET_KEY_HINT_RE.test(envKey),
        })
        if (processed !== undefined) {
          env[envKey] = processed
        }
      }
      if (Object.keys(env).length > 0) input.env = env
    }

    input.auth = { type: 'none' }
  } else {
    const endpoint = processConfigValue(config.url, `${rawName}.url`, ctx)
    if (!endpoint || !endpoint.trim()) return null
    input.endpoint = endpoint.trim()

    if (USER_CONFIG_PLACEHOLDER_RE.test(input.endpoint) || input.endpoint.includes('${')) {
      ctx.warnings.push(
        `Endpoint "${input.endpoint}" contains template placeholders; replace them with a concrete http:// or https:// URL before saving.`,
      )
    } else if (/^http:\/\//i.test(input.endpoint)) {
      ctx.warnings.push(
        `Endpoint "${input.endpoint}" uses plain HTTP (intranet/local). Explicit trust approval is required before connecting.`,
      )
    }

    const headers: Record<string, string> = {}
    if (isPlainObject(config.headers)) {
      for (const [headerName, headerVal] of Object.entries(config.headers)) {
        if (DISALLOWED_OBJECT_KEYS.has(headerName)) continue
        const isSecretHeader = SECRET_HEADER_NAME_RE.test(headerName) || SECRET_KEY_HINT_RE.test(headerName)
        const processed = processConfigValue(headerVal, `${rawName}.headers.${headerName}`, ctx, {
          keyHint: headerName,
          isSecretHeader,
        })
        if (processed !== undefined) {
          headers[headerName] = processed
        }
      }
    }
    if (Object.keys(headers).length > 0) {
      input.headers = headers
    }

    if (typeof config.headersHelper === 'string' && config.headersHelper.trim()) {
      input.headersHelper = config.headersHelper.trim()
      ctx.warnings.push(`Server "${rawName}" declares a headersHelper shell command. Verify and approve trust before connecting.`)
    }

    let auth: CustomConnectorAuth = { type: 'none' }
    if (isPlainObject(config.oauth)) {
      const oauth = config.oauth
      auth = {
        type: 'oauth',
        ...(typeof oauth.clientId === 'string' && oauth.clientId.trim() ? { clientId: oauth.clientId.trim() } : {}),
        ...(typeof oauth.authServerMetadataUrl === 'string' && oauth.authServerMetadataUrl.trim()
          ? { authServerMetadataUrl: oauth.authServerMetadataUrl.trim() }
          : {}),
        ...(Array.isArray(oauth.scopes)
          ? { scopes: oauth.scopes.filter((s): s is string => typeof s === 'string' && s.trim().length > 0) }
          : {}),
      }
    } else if (Object.keys(headers).length > 0) {
      auth = { type: 'headers', headers }
    }
    input.auth = auth
  }

  if (ctx.userConfig.size > 0) {
    input.userConfig = [...ctx.userConfig.values()]
  }

  return {
    input,
    warnings: ctx.warnings,
    extractedSecrets: ctx.extractedSecrets,
  }
}

function isMcpServerEntryLike(value: unknown): value is Record<string, unknown> {
  if (!isPlainObject(value)) return false
  return (
    typeof value.command === 'string' ||
    typeof value.url === 'string' ||
    typeof value.transport === 'string' ||
    typeof value.type === 'string'
  )
}

function importMcpJson(parsed: unknown): ConnectorImportPreviewResult {
  const warnings: string[] = []
  const errors: string[] = []
  const items: ConnectorImportPreviewItem[] = []

  if (!isPlainObject(parsed)) {
    errors.push('Expected a JSON object with "mcpServers" or a map of MCP server definitions.')
    return { detectedFormat: 'mcp-json', items, warnings, errors }
  }

  let serverMap: Record<string, unknown>
  if (isPlainObject(parsed.mcpServers)) {
    serverMap = parsed.mcpServers
  } else if (isMcpServerEntryLike(parsed)) {
    const singleName =
      (typeof parsed.name === 'string' && parsed.name.trim()) ||
      (typeof parsed.serverName === 'string' && parsed.serverName.trim()) ||
      'custom-mcp'
    serverMap = { [singleName]: parsed }
  } else {
    serverMap = parsed
  }

  const entries = Object.entries(serverMap)
  if (entries.length === 0) {
    errors.push('No MCP servers found in input.')
    return { detectedFormat: 'mcp-json', items, warnings, errors }
  }

  for (const [serverName, rawConfig] of entries) {
    if (DISALLOWED_OBJECT_KEYS.has(serverName)) continue
    if (!isPlainObject(rawConfig)) {
      warnings.push(`Skipped non-object entry "${serverName}".`)
      continue
    }
    const rawType = rawConfig.type ?? rawConfig.transport
    if (
      typeof rawType === 'string' &&
      !['stdio', 'http', 'streamable-http', 'streamablehttp', 'sse'].includes(rawType.trim().toLowerCase())
    ) {
      warnings.push(`Skipped server "${serverName}": unsupported MCP transport "${rawType}".`)
      continue
    }
    const converted = parseServerConfigToItem(serverName, rawConfig, {
      idHint: serverName,
      description: typeof rawConfig.description === 'string' ? rawConfig.description : undefined,
    })
    if (converted) {
      items.push(converted)
    } else {
      errors.push(`Server "${serverName}" is missing a valid command (for stdio) or url (for http/sse).`)
    }
  }

  return {
    detectedFormat: 'mcp-json',
    items,
    warnings,
    errors,
  }
}

function detectFormat(parsed: unknown): ConnectorImportDetectedFormat {
  if (!isPlainObject(parsed)) return 'unknown'
  if (isPlainObject(parsed.mcpServers)) return 'mcp-json'
  if (isMcpServerEntryLike(parsed)) return 'mcp-json'
  const values = Object.values(parsed)
  if (values.length > 0 && values.every((v) => isMcpServerEntryLike(v))) {
    return 'mcp-json'
  }
  return 'unknown'
}

export function previewConnectorImport(
  content: string,
  format: ConnectorImportFormat = 'auto',
): ConnectorImportPreviewResult {
  const trimmed = typeof content === 'string' ? content.trim() : ''
  if (!trimmed) {
    return {
      detectedFormat: 'unknown',
      items: [],
      warnings: [],
      errors: ['Import content is empty. Paste a standard mcp.json configuration.'],
    }
  }

  if (format !== 'auto' && format !== 'mcp-json') {
    return {
      detectedFormat: 'unknown',
      items: [],
      warnings: [],
      errors: [`Unsupported import format "${String(format)}". Supported format: mcp-json.`],
    }
  }

  let parsed: unknown
  try {
    parsed = JSON.parse(trimmed)
  } catch (error) {
    return {
      detectedFormat: format === 'auto' ? 'unknown' : format,
      items: [],
      warnings: [],
      errors: [`Failed to parse JSON input: ${error instanceof Error ? error.message : String(error)}`],
    }
  }

  const resolvedFormat: ConnectorImportDetectedFormat =
    format === 'auto' ? detectFormat(parsed) : format

  if (resolvedFormat === 'mcp-json') {
    return importMcpJson(parsed)
  }

  return {
    detectedFormat: 'unknown',
    items: [],
    warnings: [],
    errors: [
      'Unrecognized import format. Paste a standard mcp.json object (with "mcpServers" or a server map).',
    ],
  }
}

export function sanitizeConnectorImportPreview(
  preview: ConnectorImportPreviewResult,
): ConnectorImportPreviewResult {
  return {
    ...preview,
    items: preview.items.map((item) => ({
      ...item,
      extractedSecrets: item.extractedSecrets.map(({ key, source }) => ({
        key,
        ...(source ? { source } : {}),
      })),
    })),
  }
}
