import { createHash } from 'node:crypto'
import { getProxyFetchOptions } from '../../utils/proxy.js'
import {
  buildGrokIdentityHeaders,
  GROK_CLI_BASE_URL,
} from './fetch.js'
import { createModelCatalogCache, type CatalogResolution } from '../modelCatalogCache.js'
import { ensureFreshGrokTokens } from './refresh.js'
import { getGrokOAuthTokens } from './storage.js'
import {
  GROK_MODEL_CATALOG,
  setGrokRuntimeModelCatalog,
  type GrokModelCatalogEntry,
} from './models.js'

export const GROK_MODELS_ENDPOINT = `${GROK_CLI_BASE_URL}/models`
const MODEL_CATALOG_TTL_MS = 5 * 60_000
const MODEL_CATALOG_FAILURE_BACKOFF_MS = 60_000
const catalogCache = createModelCatalogCache<GrokModelCatalogEntry[]>({
  ttlMs: MODEL_CATALOG_TTL_MS,
  failureBackoffMs: MODEL_CATALOG_FAILURE_BACKOFF_MS,
  onChange: setGrokRuntimeModelCatalog,
})

export async function fetchGrokModelCatalog(
  fetchOverride: typeof fetch = globalThis.fetch,
  accessToken?: string | null,
  proxyUrl?: string | null,
): Promise<GrokModelCatalogEntry[]> {
  const token = accessToken === undefined
    ? (await ensureFreshGrokTokens({ fetchOverride }))?.accessToken
    : accessToken
  if (!token) throw new Error('Grok OAuth token is unavailable')
  const response = await fetchOverride(GROK_MODELS_ENDPOINT, {
    method: 'GET',
    headers: buildGrokIdentityHeaders(token),
    redirect: 'error',
    signal: AbortSignal.timeout(5_000),
    ...(proxyUrl === undefined ? {} : getProxyFetchOptions({ proxyUrl, targetUrl: GROK_MODELS_ENDPOINT })),
  })
  if (!response.ok) {
    throw new Error(`Grok models endpoint returned HTTP ${response.status}`)
  }
  const body = await response.json() as unknown
  const rows = extractModelRows(body)
  const seen = new Set<string>()
  const models = rows
    .map(normalizeRemoteModel)
    .filter((model): model is GrokModelCatalogEntry => model !== null)
    .filter((model) => {
      if (seen.has(model.value)) return false
      seen.add(model.value)
      return true
    })
  if (!models.length) throw new Error('Grok models endpoint returned no models')
  return models
}

function grokCatalogAccountKey(
  accessToken?: string | null,
  accountKey?: string,
): string {
  return accessToken
    ? createHash('sha256').update(accessToken).digest('hex')
    : accessToken === null ? 'logged-out' : accountKey ?? 'default'
}

export function readCachedGrokModelCatalog(
  accessToken?: string | null,
  accountKey?: string,
): GrokModelCatalogEntry[] {
  return catalogCache.peek(grokCatalogAccountKey(accessToken, accountKey)) ?? GROK_MODEL_CATALOG
}

export async function resolveGrokModelCatalog(options?: {
  fetchOverride?: typeof fetch
  forceRefresh?: boolean
  waitForInitial?: boolean
  throwOnError?: boolean
  resolveProxyUrl?: () => Promise<string | null | undefined>
  accessToken?: string | null
  accountKey?: string
}): Promise<CatalogResolution<GrokModelCatalogEntry[]>> {
  const hasToken = options?.accessToken === undefined
    ? !!getGrokOAuthTokens()?.accessToken
    : !!options.accessToken
  const accountKey = grokCatalogAccountKey(options?.accessToken, options?.accountKey)
  return catalogCache.resolveDetailed({
    accountKey,
    fetchCatalog: async () => fetchGrokModelCatalog(
      options?.fetchOverride, options?.accessToken, await options?.resolveProxyUrl?.(),
    ),
    fallback: GROK_MODEL_CATALOG,
    ...(options?.forceRefresh ? { forceRefresh: true } : {}),
    ...(hasToken && options?.waitForInitial ? { waitForInitial: true } : {}),
    ...(options?.throwOnError ? { throwOnError: true } : {}),
  })
}

export async function getGrokModelCatalog(
  options?: Parameters<typeof resolveGrokModelCatalog>[0],
): Promise<GrokModelCatalogEntry[]> {
  return (await resolveGrokModelCatalog(options)).models
}

export function clearGrokModelCatalogCache(): void {
  catalogCache.clear()
  setGrokRuntimeModelCatalog(GROK_MODEL_CATALOG)
}

function extractModelRows(body: unknown): unknown[] {
  if (Array.isArray(body)) return body
  if (!body || typeof body !== 'object') return []
  const record = body as Record<string, unknown>
  if ('error' in record || record.success === false) {
    throw new Error('Grok models endpoint returned an error response')
  }
  if (Array.isArray(record.models)) return record.models
  if (isKeyedObject(record.models)) return keyedModelRows(record.models)
  if (Array.isArray(record.data)) return record.data
  if (isKeyedObject(record.data)) return keyedModelRows(record.data)
  return keyedModelRows(record)
}

function keyedModelRows(record: Record<string, unknown>): unknown[] {
  return Object.entries(record)
    .filter(([, value]) => value && typeof value === 'object' && !Array.isArray(value))
    .map(([key, value]) => ({ ...(value as Record<string, unknown>), __key: key }))
}

function normalizeRemoteModel(value: unknown): GrokModelCatalogEntry | null {
  if (!value || typeof value !== 'object') return null
  const outer = value as Record<string, unknown>
  const meta = isKeyedObject(outer._meta) ? outer._meta : isKeyedObject(outer.meta) ? outer.meta : {}
  const info = isKeyedObject(outer.info) ? outer.info : {}
  const record = { ...outer, ...meta, ...info }
  if (record.hidden === true || record.supported_in_api === false || record.supportedInApi === false) {
    return null
  }
  const id = firstString(record.model, record.modelId, record.model_id, record.id, record.slug, record.value, record.__key)
  if (!id) return null
  const fallback = GROK_MODEL_CATALOG.find((model) => model.value === id)
  const label = firstString(record.display_name, record.displayName, record.name, record.label) ?? fallback?.label ?? id
  const description = firstString(record.description) ?? fallback?.description ?? ''
  const contextWindow = firstNumber(
    record.totalContextTokens,
    record.total_context_tokens,
    record.context_window,
    record.contextWindow,
    record.context_length,
    record.contextLength,
  ) ?? fallback?.contextWindow
  const maxContextWindow = firstNumber(
    record.maxContextWindow,
    record.max_context_window,
    record.maxContextTokens,
    record.max_context_tokens,
    record.maxContextLength,
    record.max_context_length,
  ) ?? fallback?.maxContextWindow
  const supportsReasoningEffort = firstBoolean(
    record.supportsReasoningEffort,
    record.supports_reasoning_effort,
  )
  const reasoningEffort = firstString(
    record.reasoningEffort,
    record.reasoning_effort,
  )
  const reasoningEfforts = firstStringArray(
    record.reasoningEfforts,
    record.reasoning_efforts,
  )
  return {
    value: id,
    label,
    description,
    ...(contextWindow !== undefined && { contextWindow }),
    ...(maxContextWindow !== undefined && { maxContextWindow }),
    source: fallback?.source ?? 'official',
    ...(supportsReasoningEffort !== undefined && { supportsReasoningEffort }),
    ...(reasoningEffort && { reasoningEffort }),
    ...(reasoningEfforts && { reasoningEfforts }),
  }
}

function firstString(...values: unknown[]): string | undefined {
  return values.find((value): value is string => typeof value === 'string' && !!value.trim())?.trim()
}

function firstNumber(...values: unknown[]): number | undefined {
  return values.find((value): value is number => typeof value === 'number' && Number.isFinite(value) && value > 0)
}

function firstBoolean(...values: unknown[]): boolean | undefined {
  return values.find((value): value is boolean => typeof value === 'boolean')
}

function firstStringArray(...values: unknown[]): string[] | undefined {
  for (const value of values) {
    if (!Array.isArray(value)) continue
    const strings = value.flatMap((item) => {
      if (typeof item === 'string' && item.trim()) return [item.trim()]
      if (!isKeyedObject(item)) return []
      const candidate = firstString(item.value, item.id)
      return candidate ? [candidate] : []
    })
    if (strings.length) return strings
  }
  return undefined
}

function isKeyedObject(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value)
}
