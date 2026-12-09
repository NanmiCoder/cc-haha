import { randomUUID } from 'node:crypto'
import { accessSync, chmodSync, constants as fsConstants, mkdirSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, join } from 'node:path'
import type {
  CustomConnectorAuth,
  HttpApiConnectorSpec,
  HttpApiEndpointSpec,
} from './types.js'

export const HTTP_API_BRIDGE_FILENAME = 'bridge.mjs'
export const HTTP_API_SPEC_FILENAME = 'http-api.spec.json'

const ALLOWED_METHODS = new Set<HttpApiEndpointSpec['method']>(['GET', 'POST', 'PUT', 'PATCH', 'DELETE'])
const TOOL_NAME_RE = /^[A-Za-z][A-Za-z0-9_-]{0,63}$/
const PATH_PARAM_RE = /\{([A-Za-z][A-Za-z0-9_]{0,63})\}/g
const QUERY_PARAM_NAME_RE = /^[A-Za-z0-9_.-]{1,64}$/
const USER_CONFIG_REF_RE = /\$\{user_config\.([A-Za-z][A-Za-z0-9_]{0,63})\}/g
const HEADER_NAME_RE = /^[A-Za-z0-9-]+$/

const DEFAULT_TIMEOUT_MS = 30_000
const MIN_TIMEOUT_MS = 1_000
const MAX_TIMEOUT_MS = 120_000

export type BridgeAuthSpec =
  | { type: 'none' }
  | {
      type: 'api-key'
      in: 'header' | 'query'
      name: string
      prefix?: string
      envVar: string
      headers?: Record<string, string>
      allowedEnvVars?: string[]
    }
  | {
      type: 'headers'
      headers: Record<string, string>
      allowedEnvVars: string[]
    }

export type MaterializedHttpApiSpec = {
  schemaVersion: 1
  serverName: string
  version: string
  baseUrl: string
  timeoutMs: number
  auth: BridgeAuthSpec
  endpoints: HttpApiEndpointSpec[]
}

export type MaterializeHttpApiBridgeInput = {
  id: string
  version?: string
  httpApi: HttpApiConnectorSpec
  auth?: CustomConnectorAuth
  headers?: Record<string, string>
  runtimeCommand?: string
}

export type MaterializedHttpApiBridge = {
  directory: string
  scriptPath: string
  specPath: string
  command: string
  args: string[]
  env: Record<string, string>
  spec: MaterializedHttpApiSpec
}

function assertValidBaseUrl(rawBaseUrl: string): string {
  const trimmed = typeof rawBaseUrl === 'string' ? rawBaseUrl.trim() : ''
  if (!trimmed) {
    throw new Error('HTTP API baseUrl is required')
  }
  let parsed: URL
  try {
    parsed = new URL(trimmed)
  } catch {
    throw new Error(`Invalid HTTP API baseUrl: "${trimmed}"`)
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error(`HTTP API baseUrl must use http:// or https:// protocol`)
  }
  if (parsed.username || parsed.password) {
    throw new Error('HTTP API baseUrl must not embed credentials; configure authentication via userConfig instead')
  }
  if (parsed.search || parsed.hash) {
    throw new Error('HTTP API baseUrl must not contain query parameters or fragments')
  }
  // Normalize trailing slash (keep root "/" or strip trailing "/" from subpaths)
  const normalizedPath = parsed.pathname.length > 1 ? parsed.pathname.replace(/\/+$/, '') : ''
  return `${parsed.origin}${normalizedPath}`
}

function assertValidEndpointPath(rawPath: string, toolName: string): string {
  const path = typeof rawPath === 'string' ? rawPath.trim() : ''
  if (!path.startsWith('/')) {
    throw new Error(`Endpoint "${toolName}" path must start with "/"`)
  }
  if (/[\r\n\0\\?#]/.test(path) || path.includes('://') || path.startsWith('//')) {
    throw new Error(`Endpoint "${toolName}" path contains disallowed URL characters or protocol override`)
  }
  const segments = path.split('/')
  for (const segment of segments) {
    if (segment === '.' || segment === '..') {
      throw new Error(`Endpoint "${toolName}" path must not contain path traversal segments`)
    }
    if (/%2e|%2f|%5c/i.test(segment)) {
      throw new Error(`Endpoint "${toolName}" path must not contain encoded traversal sequences`)
    }
  }
  // Check that braces only appear as valid {param} placeholders
  const stripped = path.replace(PATH_PARAM_RE, '')
  if (stripped.includes('{') || stripped.includes('}')) {
    throw new Error(`Endpoint "${toolName}" has malformed path parameter syntax`)
  }
  return path
}

export function validateHttpApiSpec(spec: HttpApiConnectorSpec): HttpApiConnectorSpec {
  if (!spec || typeof spec !== 'object' || Array.isArray(spec)) {
    throw new Error('HTTP API specification must be an object')
  }
  const baseUrl = assertValidBaseUrl(spec.baseUrl)
  if (!Array.isArray(spec.endpoints) || spec.endpoints.length === 0) {
    throw new Error('HTTP API specification must declare at least one endpoint')
  }
  if (spec.endpoints.length > 100) {
    throw new Error('HTTP API specification supports at most 100 endpoints')
  }

  let timeoutMs = DEFAULT_TIMEOUT_MS
  if (spec.timeoutMs !== undefined) {
    if (typeof spec.timeoutMs !== 'number' || !Number.isFinite(spec.timeoutMs)) {
      throw new Error('HTTP API timeoutMs must be a finite number')
    }
    timeoutMs = Math.min(MAX_TIMEOUT_MS, Math.max(MIN_TIMEOUT_MS, Math.round(spec.timeoutMs)))
  }

  const seenNames = new Set<string>()
  const endpoints: HttpApiEndpointSpec[] = []

  for (const raw of spec.endpoints) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      throw new Error('Each HTTP API endpoint must be an object')
    }
    const name = typeof raw.name === 'string' ? raw.name.trim() : ''
    if (!TOOL_NAME_RE.test(name)) {
      throw new Error(`Invalid HTTP API endpoint tool name "${name}": must match ${TOOL_NAME_RE.source}`)
    }
    if (seenNames.has(name)) {
      throw new Error(`Duplicate HTTP API endpoint tool name "${name}"`)
    }
    seenNames.add(name)

    const method = raw.method
    if (!ALLOWED_METHODS.has(method)) {
      throw new Error(`Endpoint "${name}" has unsupported HTTP method "${String(method)}"`)
    }

    const path = assertValidEndpointPath(raw.path, name)
    const description = typeof raw.description === 'string' && raw.description.trim()
      ? raw.description.trim()
      : `${method} ${path}`

    const queryParams: Array<{ name: string, description?: string, required?: boolean }> = []
    if (raw.queryParams !== undefined) {
      if (!Array.isArray(raw.queryParams)) {
        throw new Error(`Endpoint "${name}" queryParams must be an array`)
      }
      const seenQuery = new Set<string>()
      for (const qp of raw.queryParams) {
        if (!qp || typeof qp !== 'object' || Array.isArray(qp)) {
          throw new Error(`Endpoint "${name}" contains an invalid query parameter entry`)
        }
        const qName = typeof qp.name === 'string' ? qp.name.trim() : ''
        if (!QUERY_PARAM_NAME_RE.test(qName)) {
          throw new Error(`Endpoint "${name}" has invalid query parameter name "${qName}"`)
        }
        if (seenQuery.has(qName)) continue
        seenQuery.add(qName)
        queryParams.push({
          name: qName,
          ...(typeof qp.description === 'string' && qp.description.trim() ? { description: qp.description.trim() } : {}),
          ...(qp.required === true ? { required: true } : {}),
        })
      }
    }

    let bodySchema: Record<string, unknown> | undefined
    if (raw.bodySchema !== undefined) {
      if (!raw.bodySchema || typeof raw.bodySchema !== 'object' || Array.isArray(raw.bodySchema)) {
        throw new Error(`Endpoint "${name}" bodySchema must be a JSON Schema object`)
      }
      bodySchema = raw.bodySchema
    }

    endpoints.push({
      name,
      description,
      method,
      path,
      ...(queryParams.length > 0 ? { queryParams } : {}),
      ...(bodySchema ? { bodySchema } : {}),
    })
  }

  return {
    baseUrl,
    timeoutMs,
    endpoints,
  }
}

export function buildHttpApiBridgeAuth(
  auth?: CustomConnectorAuth,
  extraHeaders?: Record<string, string>,
): { authSpec: BridgeAuthSpec, env: Record<string, string> } {
  const env: Record<string, string> = {}

  if (!auth || auth.type === 'none' || auth.type === 'oauth') {
    if (extraHeaders && Object.keys(extraHeaders).length > 0) {
      return buildHeaderAuthSpec(extraHeaders, env)
    }
    return { authSpec: { type: 'none' }, env }
  }

  if (auth.type === 'api-key') {
    const fieldKey = auth.fieldKey?.trim() || 'apiKey'
    if (!/^[A-Za-z][A-Za-z0-9_]{0,63}$/.test(fieldKey)) {
      throw new Error(`Invalid auth fieldKey "${fieldKey}"`)
    }
    const targetName = auth.name.trim()
    if (!targetName || /[\r\n\0]/.test(targetName)) {
      throw new Error('Invalid api-key header/query name')
    }
    if (auth.in === 'header' && !HEADER_NAME_RE.test(targetName)) {
      throw new Error(`Invalid HTTP header name "${targetName}"`)
    }
    const envVar = `HAHA_HTTP_API_CFG_${fieldKey}`
    env[envVar] = `\${user_config.${fieldKey}}`
    let extraSpec: { headers: Record<string, string>, allowedEnvVars: string[] } | undefined
    if (extraHeaders && Object.keys(extraHeaders).length > 0) {
      const builtExtra = buildHeaderAuthSpec(extraHeaders, env)
      if (builtExtra.authSpec.type === 'headers') {
        extraSpec = {
          headers: builtExtra.authSpec.headers,
          allowedEnvVars: builtExtra.authSpec.allowedEnvVars,
        }
      }
    }
    return {
      authSpec: {
        type: 'api-key',
        in: auth.in,
        name: targetName,
        ...(auth.prefix ? { prefix: auth.prefix } : {}),
        envVar,
        ...(extraSpec ? { headers: extraSpec.headers, allowedEnvVars: extraSpec.allowedEnvVars } : {}),
      },
      env,
    }
  }

  if (auth.type === 'headers') {
    const merged = { ...(extraHeaders ?? {}), ...(auth.headers ?? {}) }
    return buildHeaderAuthSpec(merged, env)
  }

  return { authSpec: { type: 'none' }, env }
}

function buildHeaderAuthSpec(
  headers: Record<string, string>,
  env: Record<string, string>,
): { authSpec: BridgeAuthSpec, env: Record<string, string> } {
  const normalized: Record<string, string> = {}
  const allowedEnvVars = new Set<string>()

  for (const [rawName, rawValue] of Object.entries(headers)) {
    const name = rawName.trim()
    if (!name || !HEADER_NAME_RE.test(name)) {
      throw new Error(`Invalid HTTP header name "${rawName}"`)
    }
    if (typeof rawValue !== 'string' || /[\r\n\0]/.test(rawValue)) {
      throw new Error(`Invalid HTTP header value for "${name}"`)
    }
    const rewritten = rawValue.replace(USER_CONFIG_REF_RE, (_full, fieldKey: string) => {
      const envVar = `HAHA_HTTP_API_CFG_${fieldKey}`
      env[envVar] = `\${user_config.${fieldKey}}`
      allowedEnvVars.add(envVar)
      return `\${${envVar}}`
    })
    normalized[name] = rewritten
  }

  return {
    authSpec: {
      type: 'headers',
      headers: normalized,
      allowedEnvVars: [...allowedEnvVars],
    },
    env,
  }
}

export function extractUserConfigRefsFromHeaders(
  ...headerMaps: Array<Record<string, string> | undefined>
): string[] {
  const keys: string[] = []
  const seen = new Set<string>()
  for (const headers of headerMaps) {
    if (!headers) continue
    for (const value of Object.values(headers)) {
      if (typeof value !== 'string') continue
      for (const match of value.matchAll(USER_CONFIG_REF_RE)) {
        const key = match[1]
        if (key && !seen.has(key)) {
          seen.add(key)
          keys.push(key)
        }
      }
    }
  }
  return keys
}

export type BridgeRuntimeProbeOptions = {
  execPath?: string
  pathEnv?: string
  homeDir?: string
  platform?: NodeJS.Platform
  fallbackCandidates?: readonly string[]
  isExecutable?: (candidate: string) => boolean
}

function defaultIsExecutable(candidate: string): boolean {
  try {
    accessSync(candidate, process.platform === 'win32' ? fsConstants.F_OK : fsConstants.X_OK)
    return statSync(candidate).isFile()
  } catch {
    return false
  }
}

export function resolveBridgeRuntimeCommand(
  override?: string,
  options?: BridgeRuntimeProbeOptions,
): string {
  if (override && override.trim()) return override.trim()
  const execPath = options?.execPath ?? process.execPath
  const platform = options?.platform ?? process.platform
  const execBase = basename(execPath).toLowerCase()
  if (/^(?:bun|node)(?:\.exe)?$/.test(execBase)) {
    return execPath
  }

  const isExecutable = options?.isExecutable ?? defaultIsExecutable
  const pathEnv = options?.pathEnv ?? process.env.PATH ?? ''
  const homeDir = options?.homeDir ?? homedir()
  const delimiter = platform === 'win32' ? ';' : ':'
  const binaryNames = platform === 'win32' ? ['bun.exe', 'node.exe'] : ['bun', 'node']
  const candidates: string[] = []
  const seen = new Set<string>()
  const pushCandidate = (candidate: string) => {
    if (!candidate || seen.has(candidate)) return
    seen.add(candidate)
    candidates.push(candidate)
  }

  const pathDirs = pathEnv
    .split(delimiter)
    .map((dir) => dir.trim().replace(/^"(.*)"$/, '$1').trim())
    .filter(Boolean)
  for (const bin of binaryNames) {
    for (const dir of pathDirs) {
      pushCandidate(join(dir, bin))
    }
  }

  const standardCandidates =
    options?.fallbackCandidates ??
    (platform === 'win32'
      ? [
          ...(homeDir ? [join(homeDir, '.bun', 'bin', 'bun.exe')] : []),
          'C:\\Program Files\\nodejs\\node.exe',
          'C:\\Program Files (x86)\\nodejs\\node.exe',
        ]
      : [
          '/opt/homebrew/bin/bun',
          '/opt/homebrew/bin/node',
          '/usr/local/bin/bun',
          '/usr/local/bin/node',
          ...(homeDir ? [join(homeDir, '.bun', 'bin', 'bun')] : []),
          '/usr/bin/node',
        ])
  for (const candidate of standardCandidates) {
    pushCandidate(candidate)
  }

  for (const candidate of candidates) {
    if (isExecutable(candidate)) {
      return candidate
    }
  }

  return 'node'
}

export function generateHttpApiBridgeScript(): string {
  return `#!/usr/bin/env node
// Auto-generated by cc-haha Declarative Intranet HTTP API Bridge.
// Zero external dependencies; enforces strict baseUrl + declared endpoint containment.

import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { createInterface } from 'node:readline'
import { fileURLToPath } from 'node:url'

const __dirname = dirname(fileURLToPath(import.meta.url))
const SPEC_PATH = join(__dirname, ${JSON.stringify(HTTP_API_SPEC_FILENAME)})
const MAX_RESPONSE_BYTES = 512 * 1024
const ALLOWED_METHODS = new Set(['GET', 'POST', 'PUT', 'PATCH', 'DELETE'])
const PATH_PARAM_RE = /\\{([A-Za-z][A-Za-z0-9_]{0,63})\\}/g

function loadSpec() {
  const raw = JSON.parse(readFileSync(SPEC_PATH, 'utf8'))
  if (!raw || typeof raw !== 'object' || !raw.baseUrl || !Array.isArray(raw.endpoints)) {
    throw new Error('Invalid http-api.spec.json')
  }
  const baseParsed = new URL(raw.baseUrl)
  if (baseParsed.protocol !== 'http:' && baseParsed.protocol !== 'https:') {
    throw new Error('Unsupported baseUrl protocol')
  }
  const baseOrigin = baseParsed.origin
  const basePathname = baseParsed.pathname.length > 1 ? baseParsed.pathname.replace(/\\/+$/, '') : ''
  const endpointMap = new Map()
  for (const ep of raw.endpoints) {
    if (!ep || typeof ep.name !== 'string' || !ALLOWED_METHODS.has(ep.method) || typeof ep.path !== 'string') {
      continue
    }
    if (!ep.path.startsWith('/') || ep.path.includes('://') || ep.path.startsWith('//') || /[\\r\\n\\0\\\\?#]/.test(ep.path)) {
      continue
    }
    endpointMap.set(ep.name, ep)
  }
  const timeoutMs = typeof raw.timeoutMs === 'number' && Number.isFinite(raw.timeoutMs)
    ? Math.min(120000, Math.max(1000, Math.round(raw.timeoutMs)))
    : 30000
  return {
    serverName: typeof raw.serverName === 'string' && raw.serverName ? raw.serverName : 'http-api-bridge',
    version: typeof raw.version === 'string' && raw.version ? raw.version : '1.0.0',
    baseOrigin,
    basePathname,
    timeoutMs,
    auth: raw.auth && typeof raw.auth === 'object' ? raw.auth : { type: 'none' },
    endpointMap,
  }
}

const spec = loadSpec()

function extractPathParams(pathTemplate) {
  const names = []
  const seen = new Set()
  for (const match of pathTemplate.matchAll(PATH_PARAM_RE)) {
    const name = match[1]
    if (!seen.has(name)) {
      seen.add(name)
      names.push(name)
    }
  }
  return names
}

function buildToolDefinition(ep) {
  const properties = {}
  const required = []

  for (const paramName of extractPathParams(ep.path)) {
    properties[paramName] = {
      type: 'string',
      description: 'Path parameter: ' + paramName,
    }
    required.push(paramName)
  }

  if (Array.isArray(ep.queryParams)) {
    for (const qp of ep.queryParams) {
      if (!qp || typeof qp.name !== 'string') continue
      if (!(qp.name in properties)) {
        properties[qp.name] = {
          type: 'string',
          ...(qp.description ? { description: qp.description } : {}),
        }
      }
      if (qp.required && !required.includes(qp.name)) {
        required.push(qp.name)
      }
    }
  }

  if (ep.method === 'POST' || ep.method === 'PUT' || ep.method === 'PATCH') {
    properties.body = ep.bodySchema && typeof ep.bodySchema === 'object'
      ? ep.bodySchema
      : { type: 'object', description: 'JSON request body' }
  }

  return {
    name: ep.name,
    description: ep.description || (ep.method + ' ' + ep.path),
    inputSchema: {
      type: 'object',
      properties,
      ...(required.length > 0 ? { required } : {}),
      additionalProperties: false,
    },
    annotations: {
      title: ep.name,
      readOnlyHint: ep.method === 'GET',
      destructiveHint: ep.method === 'DELETE',
      idempotentHint: ep.method === 'GET' || ep.method === 'PUT' || ep.method === 'DELETE',
      openWorldHint: true,
    },
  }
}

function validatePathParamValue(name, rawValue) {
  if (rawValue === undefined || rawValue === null) {
    throw new Error('Missing required path parameter: ' + name)
  }
  const str = String(rawValue)
  if (!str || str === '.' || str === '..') {
    throw new Error('Invalid path parameter value for ' + name)
  }
  if (/[\\/\\\\\\0\\r\\n?#]/.test(str) || /%2e|%2f|%5c/i.test(str)) {
    throw new Error('Path traversal or disallowed characters in parameter: ' + name)
  }
  return encodeURIComponent(str)
}

function buildTargetUrl(ep, args) {
  const resolvedPath = ep.path.replace(PATH_PARAM_RE, (_full, paramName) => {
    return validatePathParamValue(paramName, args[paramName])
  })
  const fullPath = spec.basePathname + resolvedPath
  const target = new URL(fullPath, spec.baseOrigin)

  // Strict origin & base path containment check (SSRF & traversal defense)
  if (target.origin !== spec.baseOrigin) {
    throw new Error('Target URL escaped configured baseUrl origin')
  }
  if (
    spec.basePathname &&
    target.pathname !== spec.basePathname &&
    !target.pathname.startsWith(spec.basePathname + '/')
  ) {
    throw new Error('Target URL escaped configured baseUrl path prefix')
  }

  if (Array.isArray(ep.queryParams)) {
    for (const qp of ep.queryParams) {
      if (!qp || typeof qp.name !== 'string') continue
      const val = args[qp.name]
      if (val === undefined || val === null || val === '') {
        if (qp.required) {
          throw new Error('Missing required query parameter: ' + qp.name)
        }
        continue
      }
      target.searchParams.set(qp.name, String(val))
    }
  }

  return target
}

function applyHeaderTemplates(headerTemplates, allowedEnvVars, headers, secrets) {
  if (!headerTemplates || typeof headerTemplates !== 'object') return
  const allowed = new Set(Array.isArray(allowedEnvVars) ? allowedEnvVars : [])
  for (const [headerName, template] of Object.entries(headerTemplates)) {
    if (typeof template !== 'string') continue
    let missing = false
    const resolved = template.replace(/\\$\\{([A-Za-z_][A-Za-z0-9_]*)\\}/g, (full, envVar) => {
      if (!allowed.has(envVar)) return full
      const val = process.env[envVar]
      if (!val) {
        missing = true
        return ''
      }
      secrets.push(val)
      return val
    })
    if (missing) {
      throw new Error('Missing required authentication configuration for header ' + headerName)
    }
    headers[headerName] = resolved
  }
}

function applyAuth(targetUrl, headers) {
  const secrets = []
  const auth = spec.auth
  if (!auth || auth.type === 'none') return secrets

  if (auth.type === 'api-key') {
    applyHeaderTemplates(auth.headers, auth.allowedEnvVars, headers, secrets)
    const secret = typeof auth.envVar === 'string' ? process.env[auth.envVar] : undefined
    if (!secret) {
      throw new Error('Missing required authentication configuration')
    }
    secrets.push(secret)
    if (auth.in === 'header') {
      headers[auth.name] = (auth.prefix || '') + secret
    } else if (auth.in === 'query') {
      targetUrl.searchParams.set(auth.name, (auth.prefix || '') + secret)
    }
    return secrets
  }

  if (auth.type === 'headers') {
    applyHeaderTemplates(auth.headers, auth.allowedEnvVars, headers, secrets)
  }

  return secrets
}

function redactSecrets(text, secrets) {
  let out = text
  for (const secret of secrets) {
    if (secret && secret.length >= 4) {
      out = out.split(secret).join('[REDACTED]')
    }
  }
  return out
}

async function readBoundedText(response) {
  const reader = response.body?.getReader()
  if (!reader) return ''
  const chunks = []
  let total = 0
  let truncated = false
  while (true) {
    const { done, value } = await reader.read()
    if (done) break
    if (!value) continue
    if (total + value.byteLength > MAX_RESPONSE_BYTES) {
      const remaining = MAX_RESPONSE_BYTES - total
      if (remaining > 0) chunks.push(value.subarray(0, remaining))
      truncated = true
      await reader.cancel().catch(() => {})
      break
    }
    chunks.push(value)
    total += value.byteLength
  }
  const merged = new Uint8Array(chunks.reduce((acc, c) => acc + c.byteLength, 0))
  let offset = 0
  for (const chunk of chunks) {
    merged.set(chunk, offset)
    offset += chunk.byteLength
  }
  const decoded = new TextDecoder().decode(merged)
  return truncated ? decoded + '\\n...[truncated]' : decoded
}

async function executeToolCall(name, rawArgs) {
  const ep = spec.endpointMap.get(name)
  if (!ep) {
    return { rpcError: { code: -32602, message: 'Unknown tool: ' + String(name) } }
  }
  const args = rawArgs && typeof rawArgs === 'object' && !Array.isArray(rawArgs) ? rawArgs : {}
  let secrets = []
  try {
    const targetUrl = buildTargetUrl(ep, args)
    const headers = { Accept: 'application/json, text/plain;q=0.9, */*;q=0.8' }
    secrets = applyAuth(targetUrl, headers)

    let body
    if ((ep.method === 'POST' || ep.method === 'PUT' || ep.method === 'PATCH') && args.body !== undefined) {
      if (!Object.keys(headers).some((k) => k.toLowerCase() === 'content-type')) {
        headers['Content-Type'] = 'application/json'
      }
      body = typeof args.body === 'string' ? args.body : JSON.stringify(args.body)
    }

    const res = await fetch(targetUrl, {
      method: ep.method,
      headers,
      ...(body !== undefined ? { body } : {}),
      redirect: 'manual',
      signal: AbortSignal.timeout(spec.timeoutMs),
    })

    if (res.status >= 300 && res.status < 400) {
      return {
        result: {
          isError: true,
          content: [{ type: 'text', text: 'HTTP ' + res.status + ': Redirects are blocked by the HTTP API bridge security policy.' }],
        },
      }
    }

    const rawText = await readBoundedText(res)
    const safeText = redactSecrets(rawText, secrets)
    const headerSummary = 'HTTP ' + res.status + ' ' + (res.statusText || '')
    const payload = safeText ? (res.ok ? safeText : headerSummary + '\\n' + safeText) : headerSummary

    return {
      result: {
        isError: !res.ok,
        content: [{ type: 'text', text: payload }],
      },
    }
  } catch (err) {
    const msg = redactSecrets(err instanceof Error ? err.message : String(err), secrets)
    return {
      result: {
        isError: true,
        content: [{ type: 'text', text: 'Request failed: ' + msg }],
      },
    }
  }
}

function send(message) {
  process.stdout.write(JSON.stringify(message) + '\\n')
}

async function handleMessage(msg) {
  if (!msg || typeof msg !== 'object') return
  const hasId = Object.prototype.hasOwnProperty.call(msg, 'id') && msg.id !== undefined
  const method = msg.method

  // Notifications have no id and expect no reply.
  if (!hasId) return

  if (method === 'initialize') {
    const protocolVersion =
      msg.params && typeof msg.params.protocolVersion === 'string'
        ? msg.params.protocolVersion
        : '2025-03-26'
    send({
      jsonrpc: '2.0',
      id: msg.id,
      result: {
        protocolVersion,
        capabilities: { tools: {} },
        serverInfo: { name: spec.serverName, version: spec.version },
      },
    })
    return
  }

  if (method === 'ping') {
    send({ jsonrpc: '2.0', id: msg.id, result: {} })
    return
  }

  if (method === 'tools/list') {
    const tools = [...spec.endpointMap.values()].map(buildToolDefinition)
    send({ jsonrpc: '2.0', id: msg.id, result: { tools } })
    return
  }

  if (method === 'tools/call') {
    const toolName = msg.params?.name
    const outcome = await executeToolCall(toolName, msg.params?.arguments)
    if (outcome.rpcError) {
      send({ jsonrpc: '2.0', id: msg.id, error: outcome.rpcError })
    } else {
      send({ jsonrpc: '2.0', id: msg.id, result: outcome.result })
    }
    return
  }

  send({
    jsonrpc: '2.0',
    id: msg.id,
    error: { code: -32601, message: 'Method not found: ' + String(method) },
  })
}

const rl = createInterface({ input: process.stdin, crlfDelay: Infinity })
rl.on('line', (line) => {
  const trimmed = line.trim()
  if (!trimmed) return
  let parsed
  try {
    parsed = JSON.parse(trimmed)
  } catch {
    send({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } })
    return
  }
  void handleMessage(parsed)
})
`
}

function writeAtomicSync(filePath: string, content: string, mode: number): void {
  const tempPath = `${filePath}.${randomUUID()}.tmp`
  try {
    writeFileSync(tempPath, content, { mode })
    chmodSync(tempPath, mode)
    renameSync(tempPath, filePath)
  } finally {
    rmSync(tempPath, { force: true })
  }
}

export function materializeHttpApiBridge(
  directory: string,
  input: MaterializeHttpApiBridgeInput,
): MaterializedHttpApiBridge {
  const validatedHttpApi = validateHttpApiSpec(input.httpApi)
  const { authSpec, env } = buildHttpApiBridgeAuth(input.auth, input.headers)

  const spec: MaterializedHttpApiSpec = {
    schemaVersion: 1,
    serverName: input.id,
    version: input.version ?? '1.0.0',
    baseUrl: validatedHttpApi.baseUrl,
    timeoutMs: validatedHttpApi.timeoutMs ?? DEFAULT_TIMEOUT_MS,
    auth: authSpec,
    endpoints: validatedHttpApi.endpoints,
  }

  mkdirSync(directory, { recursive: true, mode: 0o700 })
  const specPath = join(directory, HTTP_API_SPEC_FILENAME)
  const scriptPath = join(directory, HTTP_API_BRIDGE_FILENAME)

  writeAtomicSync(specPath, JSON.stringify(spec, null, 2) + '\n', 0o600)
  writeAtomicSync(scriptPath, generateHttpApiBridgeScript(), 0o700)

  const command = resolveBridgeRuntimeCommand(input.runtimeCommand)

  return {
    directory,
    scriptPath,
    specPath,
    command,
    args: [scriptPath],
    env,
    spec,
  }
}
