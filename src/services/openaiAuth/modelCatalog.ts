import { createHash } from 'node:crypto'
import { getProxyFetchOptions } from '../../utils/proxy.js'
import {
  OPENAI_CODEX_API_ENDPOINT,
  OPENAI_CODEX_ORIGINATOR,
} from './client.js'
import {
  clearOpenAICodexClientVersionCache,
  resolveOpenAICodexClientVersion,
} from './clientVersion.js'
import { createModelCatalogCache, type CatalogResolution } from '../modelCatalogCache.js'
import { ensureFreshOpenAITokens } from './index.js'
import { getOpenAIOAuthTokens } from './storage.js'
import {
  OPENAI_CODEX_EFFECTIVE_CONTEXT_PERCENT,
  OPENAI_CODEX_MODEL_CATALOG,
  getOpenAIModelCatalogEntry,
  isOpenAIReasoningEffort,
  type OpenAIModelCatalogEntry,
} from './models.js'

export const OPENAI_CODEX_MODELS_ENDPOINT = new URL(
  'models',
  `${OPENAI_CODEX_API_ENDPOINT.replace(/\/responses$/, '')}/`,
).toString()

const MODEL_CATALOG_TTL_MS = 5 * 60_000
const MODEL_CATALOG_TIMEOUT_MS = 5_000
const MODEL_CATALOG_FAILURE_BACKOFF_MS = 60_000
const catalogCache = createModelCatalogCache<OpenAIModelCatalogEntry[]>({
  ttlMs: MODEL_CATALOG_TTL_MS,
  failureBackoffMs: MODEL_CATALOG_FAILURE_BACKOFF_MS,
})

type RemoteReasoningLevel = {
  effort?: unknown
}

type RemoteModelInfo = {
  slug?: unknown
  display_name?: unknown
  description?: unknown
  default_reasoning_level?: unknown
  supported_reasoning_levels?: unknown
  visibility?: unknown
  context_window?: unknown
  max_context_window?: unknown
  effective_context_window_percent?: unknown
}

/** A catalog window scaled by the effective-context percent, or undefined when absent. */
function effectiveWindow(window: unknown, percent: unknown): number | undefined {
  if (typeof window !== 'number' || !Number.isFinite(window)) return undefined
  return Math.floor(
    window *
      (typeof percent === 'number' ? percent : OPENAI_CODEX_EFFECTIVE_CONTEXT_PERCENT) /
      100,
  )
}

function normalizeRemoteModel(model: RemoteModelInfo): OpenAIModelCatalogEntry | null {
  if (
    !model ||
    typeof model.slug !== 'string' ||
    !model.slug.trim() ||
    model.visibility !== 'list'
  ) {
    return null
  }

  const fallback = getOpenAIModelCatalogEntry(model.slug)
  const supportedReasoningEfforts = Array.isArray(model.supported_reasoning_levels)
    ? model.supported_reasoning_levels
        .map((level) => (level as RemoteReasoningLevel)?.effort)
        .filter(isOpenAIReasoningEffort)
    : []
  const defaultReasoningEffort = isOpenAIReasoningEffort(
    model.default_reasoning_level,
  )
    ? model.default_reasoning_level
    : fallback?.defaultReasoningEffort ?? supportedReasoningEfforts[0] ?? 'medium'
  const contextWindow =
    effectiveWindow(model.context_window, model.effective_context_window_percent)
    ?? fallback?.contextWindow
  const maxContextWindow =
    effectiveWindow(model.max_context_window, model.effective_context_window_percent)
    ?? fallback?.maxContextWindow

  return {
    value: model.slug,
    label:
      typeof model.display_name === 'string' && model.display_name.trim()
        ? model.display_name
        : fallback?.label ?? model.slug,
    description:
      typeof model.description === 'string'
        ? model.description.replace(/\.$/, '')
        : fallback?.description ?? '',
    defaultReasoningEffort,
    supportedReasoningEfforts:
      supportedReasoningEfforts.length > 0
        ? supportedReasoningEfforts
        : fallback?.supportedReasoningEfforts ?? ['low', 'medium', 'high'],
    ...(contextWindow ? { contextWindow } : {}),
    ...(maxContextWindow ? { maxContextWindow } : {}),
  }
}

export type OpenAIModelCatalogTokens = {
  accessToken: string
  accountId?: string | null
  email?: string | null
}

function modelCatalogAccountKey(tokens: OpenAIModelCatalogTokens | null) {
  return tokens
    ? createHash('sha256').update(JSON.stringify([tokens.accessToken, tokens.accountId ?? null])).digest('hex')
    : 'logged-out'
}

export function readCachedOpenAICodexModelCatalog(tokens: OpenAIModelCatalogTokens | null) {
  return catalogCache.peek(modelCatalogAccountKey(tokens)) ?? OPENAI_CODEX_MODEL_CATALOG
}

export async function fetchOpenAICodexModelCatalog(
  fetchOverride: typeof fetch = globalThis.fetch,
  suppliedTokens?: OpenAIModelCatalogTokens | null,
  proxyUrl?: string | null,
  options?: { refreshClientVersion?: boolean },
): Promise<OpenAIModelCatalogEntry[]> {
  const tokens = suppliedTokens === undefined
    ? await ensureFreshOpenAITokens()
    : suppliedTokens
  if (!tokens) {
    throw new Error('OpenAI OAuth token is unavailable')
  }

  const clientVersion = await resolveOpenAICodexClientVersion({
    fetchOverride,
    proxyUrl,
    forceRefresh: options?.refreshClientVersion,
  })
  const url = new URL(OPENAI_CODEX_MODELS_ENDPOINT)
  url.searchParams.set('client_version', clientVersion)
  const headers = new Headers({
    Accept: 'application/json',
    Authorization: `Bearer ${tokens.accessToken}`,
    originator: OPENAI_CODEX_ORIGINATOR,
    'User-Agent': `codex-cli/${clientVersion}`,
  })
  if (tokens.accountId) {
    headers.set('ChatGPT-Account-Id', tokens.accountId)
  }

  const response = await fetchOverride(url, {
    method: 'GET',
    headers,
    redirect: 'error',
    signal: AbortSignal.timeout(MODEL_CATALOG_TIMEOUT_MS),
    ...(proxyUrl === undefined ? {} : getProxyFetchOptions({ proxyUrl, targetUrl: url })),
  })
  if (!response.ok) {
    throw new Error(`OpenAI models endpoint returned HTTP ${response.status}`)
  }

  const body = (await response.json()) as { models?: unknown }
  if (!Array.isArray(body.models)) {
    throw new Error('OpenAI models endpoint returned an invalid response')
  }

  return body.models
    .map((model) => normalizeRemoteModel(model as RemoteModelInfo))
    .filter((model): model is OpenAIModelCatalogEntry => model !== null)
}

export async function resolveOpenAICodexModelCatalog(options?: {
  fetchOverride?: typeof fetch
  forceRefresh?: boolean
  waitForInitial?: boolean
  throwOnError?: boolean
  resolveProxyUrl?: () => Promise<string | null | undefined>
  /** Explicit desktop credentials; null must never fall through to CLI storage. */
  tokens?: OpenAIModelCatalogTokens | null
}): Promise<CatalogResolution<OpenAIModelCatalogEntry[]>> {
  const tokens = options?.tokens === undefined ? getOpenAIOAuthTokens() : options.tokens
  return catalogCache.resolveDetailed({
    accountKey: modelCatalogAccountKey(tokens),
    fetchCatalog: async () => {
      const models = await fetchOpenAICodexModelCatalog(
        options?.fetchOverride, options?.tokens, await options?.resolveProxyUrl?.(),
        { refreshClientVersion: options?.forceRefresh },
      )
      if (models.length === 0) {
        throw new Error('OpenAI models endpoint returned no visible models')
      }
      return models
    },
    fallback: OPENAI_CODEX_MODEL_CATALOG,
    ...(options?.forceRefresh ? { forceRefresh: true } : {}),
    ...(tokens && options?.waitForInitial ? { waitForInitial: true } : {}),
    ...(options?.throwOnError ? { throwOnError: true } : {}),
  })
}

export async function getOpenAICodexModelCatalog(
  options?: Parameters<typeof resolveOpenAICodexModelCatalog>[0],
): Promise<OpenAIModelCatalogEntry[]> {
  return (await resolveOpenAICodexModelCatalog(options)).models
}

export function clearOpenAICodexModelCatalogCache(): void {
  catalogCache.clear()
  clearOpenAICodexClientVersionCache()
}
