import { createHash, randomUUID } from 'node:crypto'
import {
  chmodSync,
  mkdirSync,
  readFileSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs'
import { dirname, isAbsolute, join } from 'node:path'
import { getClaudeConfigHomeDir } from '../../utils/envUtils.js'
import { getErrnoCode } from '../../utils/errors.js'
import { ALL_CONNECTORS } from './catalog.js'
import { computeConnectorTrustHash, getTrustState } from './trustStore.js'
import type {
  ConnectorDefinition,
  ConnectorTrustState,
  ConnectorUserConfigField,
  CustomConnectorAuth,
  CustomConnectorInput,
  CustomConnectorKind,
  CustomConnectorRecord,
  CustomConnectorStoreFile,
  HttpApiConnectorSpec,
  McpTransportKind,
} from './types.js'

export const CUSTOM_CONNECTOR_MARKETPLACE = 'haha-custom'
export const CUSTOM_STORE_SCHEMA_VERSION = 1

const SLUG_RE = /^[a-z0-9][a-z0-9-]{0,62}$/
const USER_CONFIG_KEY_RE = /^[A-Za-z][A-Za-z0-9_]{0,63}$/
const HEADER_NAME_RE = /^[A-Za-z0-9!#$%&'*+.^_`|~-]+$/
const HTTP_METHOD_SET = new Set(['GET', 'POST', 'PUT', 'PATCH', 'DELETE'])
const TOOL_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/
const BUILTIN_IDS = new Set(ALL_CONNECTORS.map(connector => connector.id))
const RESERVED_CONNECTOR_IDS = new Set(['__proto__', 'constructor', 'prototype'])

const ALL_PLATFORMS = [
  'darwin-arm64',
  'darwin-x64',
  'win32-x64',
  'win32-arm64',
  'linux-x64',
  'linux-arm64',
]

export function getCustomConnectorsFilePath(rootDir?: string): string {
  const base = rootDir ?? join(getClaudeConfigHomeDir(), 'connectors')
  return join(base, 'custom.json')
}

export function sanitizeCustomConnectorId(raw: string): string {
  const base = raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 63)
    .replace(/-+$/g, '')

  if (
    base &&
    SLUG_RE.test(base) &&
    !base.startsWith('office-') &&
    !BUILTIN_IDS.has(base) &&
    !RESERVED_CONNECTOR_IDS.has(base)
  ) {
    return base
  }

  const hash = createHash('sha256')
    .update(raw.trim() || randomUUID())
    .digest('hex')
    .slice(0, 8)
  const fallback =
    base && !base.startsWith('office-') && !RESERVED_CONNECTOR_IDS.has(base)
      ? `${base.slice(0, 54)}-${hash}`.replace(/-+/g, '-')
      : `custom-${hash}`
  return fallback.slice(0, 63).replace(/-+$/g, '')
}

export function validateCustomConnectorId(id: string): string {
  const trimmed = id.trim()
  if (!SLUG_RE.test(trimmed)) {
    throw new Error(
      `Invalid custom connector id "${id}": must match ^[a-z0-9][a-z0-9-]{0,62}$`,
    )
  }
  if (RESERVED_CONNECTOR_IDS.has(trimmed)) {
    throw new Error(`Custom connector id "${trimmed}" is reserved`)
  }
  if (trimmed.startsWith('office-')) {
    throw new Error(
      `Custom connector id "${trimmed}" cannot start with reserved prefix "office-"`,
    )
  }
  if (BUILTIN_IDS.has(trimmed)) {
    throw new Error(
      `Custom connector id "${trimmed}" collides with a built-in connector`,
    )
  }
  return trimmed
}

function validateHeadersMap(headers: Record<string, string> | undefined): void {
  if (!headers) return
  for (const [key, value] of Object.entries(headers)) {
    if (!HEADER_NAME_RE.test(key)) {
      throw new Error(`Invalid HTTP header name "${key}"`)
    }
    if (typeof value !== 'string' || /[\r\n\u0000]/.test(value)) {
      throw new Error(`Invalid HTTP header value for "${key}"`)
    }
  }
}

function validateUserConfigFields(
  fields: readonly ConnectorUserConfigField[] | undefined,
): void {
  if (!fields) return
  const seen = new Set<string>()
  for (const field of fields) {
    if (!USER_CONFIG_KEY_RE.test(field.key)) {
      throw new Error(
        `Invalid userConfig key "${field.key}": must be a valid identifier (letters, digits, underscore; no leading digit)`,
      )
    }
    if (seen.has(field.key)) {
      throw new Error(`Duplicate userConfig key "${field.key}"`)
    }
    seen.add(field.key)
    if (
      !['string', 'number', 'boolean', 'directory', 'file'].includes(field.type)
    ) {
      throw new Error(`Unsupported userConfig type "${field.type}" for "${field.key}"`)
    }
    if (!field.title || !field.title.trim()) {
      throw new Error(`userConfig field "${field.key}" requires a non-empty title`)
    }
    if (field.options !== undefined) {
      if (
        !Array.isArray(field.options) ||
        field.options.some(opt => typeof opt !== 'string' || !opt.trim())
      ) {
        throw new Error(`Invalid options array for userConfig field "${field.key}"`)
      }
    }
  }
}

function validateAuth(auth: CustomConnectorAuth | undefined): void {
  if (!auth || auth.type === 'none') return
  if (auth.type === 'api-key') {
    if (auth.in !== 'header' && auth.in !== 'query') {
      throw new Error('API key auth must specify in: "header" or "query"')
    }
    if (!/^[A-Za-z][A-Za-z0-9_-]*$/.test(auth.name)) {
      throw new Error(`Invalid API key field name "${auth.name}"`)
    }
    if (/[\r\n\u0000]/.test(auth.prefix ?? '')) {
      throw new Error('Invalid API key prefix')
    }
    if (auth.fieldKey && !USER_CONFIG_KEY_RE.test(auth.fieldKey)) {
      throw new Error(`Invalid API key userConfig fieldKey "${auth.fieldKey}"`)
    }
    return
  }
  if (auth.type === 'headers') {
    validateHeadersMap(auth.headers)
    return
  }
  if (auth.type === 'oauth') {
    if (auth.clientId !== undefined) {
      if (
        typeof auth.clientId !== 'string' ||
        !auth.clientId.trim() ||
        auth.clientId.length > 256 ||
        /[\r\n\u0000]/.test(auth.clientId)
      ) {
        throw new Error('Invalid OAuth clientId')
      }
    }
    if (auth.authServerMetadataUrl !== undefined) {
      if (typeof auth.authServerMetadataUrl !== 'string') {
        throw new Error('Invalid OAuth authServerMetadataUrl')
      }
      if (auth.authServerMetadataUrl.trim()) {
        let parsed: URL
        try {
          parsed = new URL(auth.authServerMetadataUrl)
        } catch {
          throw new Error('Invalid OAuth authServerMetadataUrl')
        }
        if (parsed.protocol !== 'https:' || parsed.username || parsed.password) {
          throw new Error('OAuth authServerMetadataUrl must use https:// without embedded credentials')
        }
      }
    }
    if (auth.scopes !== undefined) {
      if (
        !Array.isArray(auth.scopes) ||
        auth.scopes.some(
          scope =>
            typeof scope !== 'string' ||
            !scope.trim() ||
            scope.length > 256 ||
            /[\s\u0000]/.test(scope),
        )
      ) {
        throw new Error('Invalid OAuth scopes: must be an array of non-empty strings without whitespace')
      }
    }
    return
  }
  throw new Error('Unsupported custom connector auth type')
}

function safeHttpsUrl(raw: string | undefined): string | undefined {
  if (!raw || typeof raw !== 'string') return undefined
  const trimmed = raw.trim()
  if (!trimmed) return undefined
  try {
    const parsed = new URL(trimmed)
    if (parsed.protocol !== 'https:' || parsed.username || parsed.password) {
      return undefined
    }
    return parsed.href
  } catch {
    return undefined
  }
}

function validateHttpUrl(raw: string, label: string): void {
  let parsed: URL
  try {
    parsed = new URL(raw)
  } catch {
    throw new Error(`Invalid ${label}: must be a valid URL`)
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new Error(`${label} must use http:// or https://`)
  }
  if (parsed.username || parsed.password || parsed.hash) {
    throw new Error(`${label} must not embed credentials or URL fragments`)
  }
  if (raw.includes('${')) {
    throw new Error(`${label} must not contain template placeholders`)
  }
}

function validateHttpApiSpec(spec: HttpApiConnectorSpec | undefined): void {
  if (!spec) {
    throw new Error('http-api custom connector requires httpApi specification')
  }
  validateHttpUrl(spec.baseUrl, 'httpApi.baseUrl')
  if (!Array.isArray(spec.endpoints) || spec.endpoints.length === 0) {
    throw new Error('http-api custom connector requires at least one endpoint')
  }
  const seenNames = new Set<string>()
  for (const endpoint of spec.endpoints) {
    if (!TOOL_NAME_RE.test(endpoint.name)) {
      throw new Error(`Invalid HTTP API endpoint tool name "${endpoint.name}"`)
    }
    if (seenNames.has(endpoint.name)) {
      throw new Error(`Duplicate HTTP API endpoint tool name "${endpoint.name}"`)
    }
    seenNames.add(endpoint.name)
    if (!HTTP_METHOD_SET.has(endpoint.method)) {
      throw new Error(`Unsupported HTTP method "${endpoint.method}" on endpoint "${endpoint.name}"`)
    }
    if (
      typeof endpoint.path !== 'string' ||
      !endpoint.path.startsWith('/') ||
      endpoint.path.includes('..') ||
      /[\r\n\u0000]/.test(endpoint.path)
    ) {
      throw new Error(`Invalid path "${endpoint.path}" on endpoint "${endpoint.name}"`)
    }
  }
}

export function validateCustomConnectorInput(input: CustomConnectorInput): void {
  if (!input.displayName || !input.displayName.trim()) {
    throw new Error('Custom connector requires a non-empty displayName')
  }
  const kind: CustomConnectorKind = input.kind
  if (!['mcp-remote', 'mcp-stdio', 'http-api'].includes(kind)) {
    throw new Error(`Unsupported custom connector kind "${String(kind)}"`)
  }

  validateHeadersMap(input.headers)
  validateUserConfigFields(input.userConfig)
  validateAuth(input.auth)

  if (input.homepage !== undefined) {
    if (typeof input.homepage !== 'string') {
      throw new Error('Invalid homepage: must be a valid https:// URL')
    }
    const trimmedHomepage = input.homepage.trim()
    if (trimmedHomepage && !safeHttpsUrl(trimmedHomepage)) {
      throw new Error('Invalid homepage: must use https:// without embedded credentials')
    }
  }

  if (input.headersHelper && /[\r\n\u0000]/.test(input.headersHelper)) {
    throw new Error('Invalid headersHelper command')
  }

  if (kind === 'mcp-remote') {
    if (!input.endpoint || !input.endpoint.trim()) {
      throw new Error('mcp-remote custom connector requires an endpoint URL')
    }
    validateHttpUrl(input.endpoint.trim(), 'endpoint')
    const transport = input.mcpTransport ?? 'http'
    if (transport !== 'http' && transport !== 'sse') {
      throw new Error('mcp-remote connector mcpTransport must be "http" or "sse"')
    }
  } else if (kind === 'mcp-stdio') {
    if (
      !input.command ||
      !input.command.trim() ||
      /[\r\n\u0000]/.test(input.command)
    ) {
      throw new Error('mcp-stdio custom connector requires a valid command')
    }
    if (
      input.args !== undefined &&
      (!Array.isArray(input.args) ||
        input.args.some(arg => typeof arg !== 'string' || /[\u0000]/.test(arg)))
    ) {
      throw new Error('mcp-stdio args must be an array of strings')
    }
    if (input.cwd !== undefined) {
      if (typeof input.cwd !== 'string' || /[\r\n\u0000]/.test(input.cwd)) {
        throw new Error('Invalid cwd for mcp-stdio connector')
      }
      const trimmedCwd = input.cwd.trim()
      if (trimmedCwd) {
        const hasTemplate = /^\$\{(?:CLAUDE_PLUGIN_ROOT|CLAUDE_PLUGIN_DATA|user_config\.[A-Za-z][A-Za-z0-9_]{0,63})\}/.test(trimmedCwd)
        if (!isAbsolute(trimmedCwd) && !hasTemplate) {
          throw new Error('mcp-stdio cwd must be an absolute path or start with ${CLAUDE_PLUGIN_ROOT}/${user_config.*}')
        }
        if (/(?:^|[\\/])\.\.(?:[\\/]|$)/.test(trimmedCwd)) {
          throw new Error('mcp-stdio cwd must not contain path traversal segments')
        }
      }
    }
  } else if (kind === 'http-api') {
    validateHttpApiSpec(input.httpApi)
  }
}

function normalizeDisabledTools(tools: readonly string[] | undefined): string[] | undefined {
  if (!tools) return undefined
  const seen = new Set<string>()
  const normalized: string[] = []
  for (const tool of tools) {
    const trimmed = tool.trim()
    if (!trimmed || seen.has(trimmed)) continue
    seen.add(trimmed)
    normalized.push(trimmed)
  }
  return normalized
}

function bumpPatchVersion(version: string): string {
  const match = /^(\d+)\.(\d+)\.(\d+)(.*)$/.exec(version)
  if (!match) return '1.0.1'
  return `${match[1]}.${match[2]}.${Number(match[3]) + 1}${match[4] ?? ''}`
}

function setPosixMode(filePath: string, mode: number): void {
  if (process.platform === 'win32') return
  chmodSync(filePath, mode)
}

function readCustomStoreFile(filePath: string): CustomConnectorStoreFile {
  let raw: string
  try {
    raw = readFileSync(filePath, 'utf8')
  } catch (error) {
    if (getErrnoCode(error) === 'ENOENT') {
      return { schemaVersion: CUSTOM_STORE_SCHEMA_VERSION, connectors: [] }
    }
    throw error
  }

  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    return { schemaVersion: CUSTOM_STORE_SCHEMA_VERSION, connectors: [] }
  }

  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { schemaVersion: CUSTOM_STORE_SCHEMA_VERSION, connectors: [] }
  }

  const obj = parsed as Record<string, unknown>
  const rawList = Array.isArray(obj.connectors) ? obj.connectors : []
  const connectors: CustomConnectorRecord[] = []

  for (const item of rawList) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue
    const rec = item as Record<string, unknown>
    if (typeof rec.id !== 'string' || typeof rec.displayName !== 'string') continue
    const kind =
      rec.kind === 'mcp-remote' ||
      rec.kind === 'mcp-stdio' ||
      rec.kind === 'http-api'
        ? rec.kind
        : 'mcp-remote'
    const mcpTransport: McpTransportKind =
      kind === 'mcp-remote'
        ? rec.mcpTransport === 'sse'
          ? 'sse'
          : 'http'
        : 'stdio'

    connectors.push({
      ...(rec as CustomConnectorRecord),
      id: rec.id,
      pluginId:
        typeof rec.pluginId === 'string' && rec.pluginId
          ? rec.pluginId
          : `${rec.id}@${CUSTOM_CONNECTOR_MARKETPLACE}`,
      kind,
      mcpTransport,
      version: typeof rec.version === 'string' && rec.version ? rec.version : '1.0.0',
      createdAt:
        typeof rec.createdAt === 'string'
          ? rec.createdAt
          : new Date(0).toISOString(),
      updatedAt:
        typeof rec.updatedAt === 'string'
          ? rec.updatedAt
          : new Date(0).toISOString(),
    })
  }

  return {
    ...obj,
    schemaVersion: CUSTOM_STORE_SCHEMA_VERSION,
    connectors,
  }
}

function writeCustomStoreFile(
  filePath: string,
  store: CustomConnectorStoreFile,
): void {
  const dir = dirname(filePath)
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  const tmpPath = `${filePath}.${process.pid}.${randomUUID()}.tmp`
  try {
    writeFileSync(tmpPath, JSON.stringify(store, null, 2), {
      encoding: 'utf8',
      mode: 0o600,
    })
    setPosixMode(tmpPath, 0o600)
    renameSync(tmpPath, filePath)
  } catch (error) {
    try {
      unlinkSync(tmpPath)
    } catch {
      // Best-effort cleanup
    }
    throw error
  }
}

export function customRecordToDefinition(
  record: CustomConnectorRecord,
): ConnectorDefinition {
  const setupFields = record.userConfig?.map(field => ({
    key: field.key,
    label: field.title,
    ...(field.placeholder ? { placeholder: field.placeholder } : {}),
    ...(field.sensitive ? { secret: true } : {}),
  }))

  return {
    id: record.id,
    displayName: record.displayName,
    description: record.description ?? '',
    category: record.category ?? 'development',
    capabilities: record.capabilities ?? [],
    ...(setupFields && setupFields.length > 0 ? { setupFields } : {}),
    collection: 'services',
    region: 'global',
    transport: 'mcp',
    ...(record.example ? { example: record.example } : {}),
    ...(record.requirements ? { requirements: record.requirements } : {}),
    pluginId: record.pluginId,
    packageName: record.id,
    version: record.version,
    homepage:
      safeHttpsUrl(record.homepage) ??
      safeHttpsUrl(record.endpoint) ??
      safeHttpsUrl(record.httpApi?.baseUrl) ??
      '',
    credentialMode: 'isolated',
    platforms: ALL_PLATFORMS,
  }
}

export function listCustomConnectors(rootDir?: string): CustomConnectorRecord[] {
  const store = readCustomStoreFile(getCustomConnectorsFilePath(rootDir))
  return store.connectors.map(record => ({ ...record }))
}

export function getCustomConnector(
  id: string,
  rootDir?: string,
): CustomConnectorRecord | undefined {
  const store = readCustomStoreFile(getCustomConnectorsFilePath(rootDir))
  const found = store.connectors.find(record => record.id === id)
  return found ? { ...found } : undefined
}

export function createCustomConnector(
  input: CustomConnectorInput,
  rootDir?: string,
): CustomConnectorRecord {
  validateCustomConnectorInput(input)
  const filePath = getCustomConnectorsFilePath(rootDir)
  const store = readCustomStoreFile(filePath)
  const existingIds = new Set(store.connectors.map(item => item.id))

  let id: string
  if (input.id !== undefined && input.id.trim() !== '') {
    id = validateCustomConnectorId(input.id)
    if (existingIds.has(id)) {
      throw new Error(`Custom connector "${id}" already exists`)
    }
  } else {
    const base = sanitizeCustomConnectorId(input.displayName)
    id = base
    let suffix = 2
    while (existingIds.has(id) || BUILTIN_IDS.has(id) || id.startsWith('office-')) {
      const candidate = `${base.slice(0, 62 - String(suffix).length)}-${suffix}`
      id = candidate
      suffix++
    }
  }

  const now = new Date().toISOString()
  const { id: _ignoredId, autoApproveTrust: _ignoredAuto, homepage: rawHomepage, ...rest } = input
  const trimmedHomepage = typeof rawHomepage === 'string' ? rawHomepage.trim() : ''
  const mcpTransport: McpTransportKind =
    input.kind === 'mcp-remote'
      ? input.mcpTransport === 'sse'
        ? 'sse'
        : 'http'
      : 'stdio'

  const record: CustomConnectorRecord = {
    ...rest,
    displayName: input.displayName.trim(),
    ...(trimmedHomepage ? { homepage: trimmedHomepage } : {}),
    ...(input.endpoint !== undefined ? { endpoint: input.endpoint.trim() } : {}),
    ...(input.command !== undefined ? { command: input.command.trim() } : {}),
    ...(input.disabledTools !== undefined
      ? { disabledTools: normalizeDisabledTools(input.disabledTools) }
      : {}),
    id,
    pluginId: `${id}@${CUSTOM_CONNECTOR_MARKETPLACE}`,
    mcpTransport,
    version: '1.0.0',
    createdAt: now,
    updatedAt: now,
  }

  store.connectors.push(record)
  writeCustomStoreFile(filePath, store)
  return { ...record }
}

export function updateCustomConnector(
  id: string,
  patch: Partial<CustomConnectorInput>,
  rootDir?: string,
): CustomConnectorRecord {
  const filePath = getCustomConnectorsFilePath(rootDir)
  const store = readCustomStoreFile(filePath)
  const index = store.connectors.findIndex(item => item.id === id)
  if (index === -1) {
    throw new Error(`Custom connector "${id}" not found`)
  }

  const existing = store.connectors[index]!
  const { id: _ignoredId, autoApproveTrust: _ignoredAuto, ...cleanPatch } = patch

  const nextRecord: Record<string, unknown> = {
    ...existing,
    ...cleanPatch,
  }

  // Handle kind transitions by clearing stale transport-specific fields that
  // were not explicitly supplied in the patch.
  const nextKind = (cleanPatch.kind ?? existing.kind) as CustomConnectorKind
  const kindChanged = nextKind !== existing.kind
  if (nextKind === 'mcp-remote') {
    delete nextRecord.command
    delete nextRecord.args
    delete nextRecord.cwd
    delete nextRecord.env
    delete nextRecord.httpApi
    delete nextRecord.bridgeScriptPath
  } else if (nextKind === 'mcp-stdio') {
    delete nextRecord.endpoint
    delete nextRecord.headers
    delete nextRecord.headersHelper
    delete nextRecord.httpApi
    delete nextRecord.bridgeScriptPath
    if (kindChanged && !Object.hasOwn(cleanPatch, 'auth')) {
      delete nextRecord.auth
    }
  } else if (nextKind === 'http-api') {
    delete nextRecord.endpoint
    delete nextRecord.cwd
    if (kindChanged && !Object.hasOwn(cleanPatch, 'command')) {
      delete nextRecord.command
    }
    if (kindChanged && !Object.hasOwn(cleanPatch, 'args')) {
      delete nextRecord.args
    }
  }

  // Explicit clearing of optional fields when patch provides empty/null/undefined values.
  const clearableStringFields = [
    'cwd',
    'headersHelper',
    'skillMarkdown',
    'description',
    'homepage',
    'example',
    'requirements',
    'bridgeScriptPath',
  ] as const
  for (const key of clearableStringFields) {
    if (Object.hasOwn(cleanPatch, key)) {
      const value = cleanPatch[key]
      if (value === undefined || value === null || (typeof value === 'string' && !value.trim())) {
        delete nextRecord[key]
      }
    }
  }

  for (const key of ['headers', 'env'] as const) {
    if (Object.hasOwn(cleanPatch, key)) {
      const value = cleanPatch[key]
      if (
        value === undefined ||
        value === null ||
        (typeof value === 'object' && !Array.isArray(value) && Object.keys(value).length === 0)
      ) {
        delete nextRecord[key]
      }
    }
  }

  for (const key of ['args', 'userConfig', 'capabilities'] as const) {
    if (Object.hasOwn(cleanPatch, key)) {
      const value = cleanPatch[key]
      if (value === undefined || value === null || (Array.isArray(value) && value.length === 0)) {
        delete nextRecord[key]
      }
    }
  }

  if (Object.hasOwn(cleanPatch, 'auth') && (cleanPatch.auth === undefined || cleanPatch.auth === null)) {
    delete nextRecord.auth
  }

  const mergedInput = {
    ...(nextRecord as CustomConnectorInput),
    id: existing.id,
  }
  validateCustomConnectorInput(mergedInput)

  const mcpTransport: McpTransportKind =
    mergedInput.kind === 'mcp-remote'
      ? mergedInput.mcpTransport === 'sse'
        ? 'sse'
        : 'http'
      : 'stdio'

  const updated: CustomConnectorRecord = {
    ...(nextRecord as CustomConnectorRecord),
    displayName: mergedInput.displayName.trim(),
    ...(typeof mergedInput.endpoint === 'string'
      ? { endpoint: mergedInput.endpoint.trim() }
      : {}),
    ...(typeof mergedInput.command === 'string'
      ? { command: mergedInput.command.trim() }
      : {}),
    ...(typeof mergedInput.cwd === 'string'
      ? { cwd: mergedInput.cwd.trim() }
      : {}),
    ...(typeof mergedInput.homepage === 'string' && mergedInput.homepage.trim()
      ? { homepage: mergedInput.homepage.trim() }
      : {}),
    ...(cleanPatch.disabledTools !== undefined
      ? { disabledTools: normalizeDisabledTools(cleanPatch.disabledTools) }
      : {}),
    id: existing.id,
    pluginId: `${existing.id}@${CUSTOM_CONNECTOR_MARKETPLACE}`,
    mcpTransport,
    version: bumpPatchVersion(existing.version),
    createdAt: existing.createdAt,
    updatedAt: new Date().toISOString(),
  }

  store.connectors[index] = updated
  writeCustomStoreFile(filePath, store)
  return { ...updated }
}

export function removeCustomConnector(id: string, rootDir?: string): boolean {
  const filePath = getCustomConnectorsFilePath(rootDir)
  const store = readCustomStoreFile(filePath)
  const next = store.connectors.filter(item => item.id !== id)
  if (next.length === store.connectors.length) {
    return false
  }
  store.connectors = next
  writeCustomStoreFile(filePath, store)
  return true
}

export function setCustomConnectorDisabledTools(
  id: string,
  disabledTools: string[],
  rootDir?: string,
): CustomConnectorRecord {
  const filePath = getCustomConnectorsFilePath(rootDir)
  const store = readCustomStoreFile(filePath)
  const index = store.connectors.findIndex(item => item.id === id)
  if (index === -1) {
    throw new Error(`Custom connector "${id}" not found`)
  }
  const existing = store.connectors[index]!
  const updated: CustomConnectorRecord = {
    ...existing,
    disabledTools: normalizeDisabledTools(disabledTools) ?? [],
    updatedAt: new Date().toISOString(),
  }
  store.connectors[index] = updated
  writeCustomStoreFile(filePath, store)
  return { ...updated }
}

export function isCustomConnectorPluginId(pluginId: string): boolean {
  return pluginId.endsWith(`@${CUSTOM_CONNECTOR_MARKETPLACE}`)
}

/**
 * Evaluate trust state for a `*@haha-custom` plugin against `<connectors>/custom.json`
 * and `<connectors>/trust.json`. Non-custom plugins always return `{ isCustom: false, trusted: true }`.
 * Custom plugins fail closed when missing from `custom.json`, unapproved, or stale (tampered).
 */
export function getCustomConnectorPluginTrustStatus(
  pluginId: string,
  rootDir?: string,
): {
  isCustom: boolean
  trusted: boolean
  id?: string
  trustState?: ConnectorTrustState
  reason?: string
} {
  if (!isCustomConnectorPluginId(pluginId)) {
    return { isCustom: false, trusted: true }
  }
  const id = pluginId.slice(0, -(`@${CUSTOM_CONNECTOR_MARKETPLACE}`).length)
  if (!id || RESERVED_CONNECTOR_IDS.has(id)) {
    return {
      isCustom: true,
      trusted: false,
      id,
      trustState: 'approval-required',
      reason: `Invalid custom connector plugin identity "${pluginId}"`,
    }
  }
  const record = getCustomConnector(id, rootDir)
  if (!record) {
    return {
      isCustom: true,
      trusted: false,
      id,
      trustState: 'approval-required',
      reason: `Custom connector "${id}" is not registered and cannot be enabled or loaded`,
    }
  }
  const configHash = computeConnectorTrustHash(record)
  const trustState = getTrustState(id, configHash, rootDir)
  if (trustState !== 'trusted') {
    return {
      isCustom: true,
      trusted: false,
      id,
      trustState,
      reason: `Custom connector "${id}" requires trust approval (${trustState})`,
    }
  }
  return {
    isCustom: true,
    trusted: true,
    id,
    trustState: 'trusted',
  }
}

export function createCustomConnectorRegistry(rootDir?: string) {
  return {
    filePath: getCustomConnectorsFilePath(rootDir),
    list: () => listCustomConnectors(rootDir),
    get: (id: string) => getCustomConnector(id, rootDir),
    create: (input: CustomConnectorInput) => createCustomConnector(input, rootDir),
    update: (id: string, patch: Partial<CustomConnectorInput>) =>
      updateCustomConnector(id, patch, rootDir),
    remove: (id: string) => removeCustomConnector(id, rootDir),
    setDisabledTools: (id: string, disabledTools: string[]) =>
      setCustomConnectorDisabledTools(id, disabledTools, rootDir),
  }
}
