import type { CatalogResolution } from '../../services/modelCatalogCache.js'
import {
  getOpenAICodexModelCatalog,
  readCachedOpenAICodexModelCatalog,
  resolveOpenAICodexModelCatalog,
} from '../../services/openaiAuth/modelCatalog.js'
import { OPENAI_CODEX_MODEL_CATALOG, type OpenAIModelCatalogEntry } from '../../services/openaiAuth/models.js'
import { oauthTokenIdentity } from '../../services/oauth/refresh-coordinator.js'
import { hahaOpenAIOAuthService } from './hahaOpenAIOAuthService.js'
import { getNetworkProxyUrl, loadNetworkSettings } from './networkSettings.js'

type DesktopOpenAICatalogOptions = {
  fetchOverride?: typeof fetch
  forceRefresh?: boolean
  waitForInitial?: boolean
  throwOnError?: boolean
}

async function withDesktopOpenAIAccount<T>(
  options: DesktopOpenAICatalogOptions | undefined,
  run: (tokens: Awaited<ReturnType<typeof hahaOpenAIOAuthService.ensureFreshTokens>> | null) => Promise<T>,
  fallback: T,
): Promise<T> {
  // A blocking lookup must follow a login change before returning account-specific
  // models or reporting an upstream error from the previous login.
  const verifyAccount = options?.forceRefresh || options?.waitForInitial
  for (let attempt = 0; attempt < 2; attempt++) {
    const tokenFile = hahaOpenAIOAuthService.getOAuthFilePath()
    const tokens = await hahaOpenAIOAuthService.ensureFreshTokens().catch(() => null)
    const result = await run(tokens).then(value => ({ value }), (error: unknown) => ({ error }))
    if (verifyAccount && tokens) {
      const current = await hahaOpenAIOAuthService.loadTokens().catch(() => null)
      if (tokenFile !== hahaOpenAIOAuthService.getOAuthFilePath() ||
        oauthTokenIdentity(tokens) !== oauthTokenIdentity(current)) continue
    }
    if ('value' in result) return result.value
    throw result.error
  }
  if (options?.throwOnError) throw new Error('ChatGPT login changed during model catalog refresh')
  return fallback
}

/** Desktop discovery must use the same account as its official provider runtime. */
export async function resolveDesktopOpenAICodexModelCatalog(
  options?: DesktopOpenAICatalogOptions,
): Promise<CatalogResolution<OpenAIModelCatalogEntry[]>> {
  return withDesktopOpenAIAccount(
    options,
    tokens => resolveOpenAICodexModelCatalog({
      ...options,
      tokens,
      resolveProxyUrl: async () => getNetworkProxyUrl(await loadNetworkSettings()),
    }),
    { models: OPENAI_CODEX_MODEL_CATALOG, isFallback: true },
  )
}

export async function getDesktopOpenAICodexModelCatalog(
  options?: DesktopOpenAICatalogOptions,
) {
  return withDesktopOpenAIAccount(
    options,
    tokens => getOpenAICodexModelCatalog({
      ...options,
      tokens,
      resolveProxyUrl: async () => getNetworkProxyUrl(await loadNetworkSettings()),
    }),
    OPENAI_CODEX_MODEL_CATALOG,
  )
}

export async function readCachedDesktopOpenAICodexModelCatalog() {
  const tokens = await hahaOpenAIOAuthService.loadTokens().catch(() => null)
  return readCachedOpenAICodexModelCatalog(tokens)
}
