import type { CatalogResolution } from '../../services/modelCatalogCache.js'
import {
  readCachedOpenAICodexModelCatalog,
  resolveOpenAICodexModelCatalog,
} from '../../services/openaiAuth/modelCatalog.js'
import { OPENAI_CODEX_MODEL_CATALOG, type OpenAIModelCatalogEntry } from '../../services/openaiAuth/models.js'
import { oauthTokenIdentity } from '../../services/oauth/refresh-coordinator.js'
import { hahaOpenAIOAuthService } from './hahaOpenAIOAuthService.js'
import { getNetworkProxyUrl, loadNetworkSettings } from './networkSettings.js'

/** Desktop discovery must use the same account as its official provider runtime. */
export async function resolveDesktopOpenAICodexModelCatalog(options?: {
  fetchOverride?: typeof fetch
  forceRefresh?: boolean
  waitForInitial?: boolean
  throwOnError?: boolean
}): Promise<CatalogResolution<OpenAIModelCatalogEntry[]>> {
  // A blocking lookup must follow a login change before returning account-specific
  // models or reporting an upstream error from the previous login.
  const verifyAccount = options?.forceRefresh || options?.waitForInitial
  for (let attempt = 0; attempt < 2; attempt++) {
    const tokenFile = hahaOpenAIOAuthService.getOAuthFilePath()
    const tokens = await hahaOpenAIOAuthService.ensureFreshTokens().catch(() => null)
    const result = await resolveOpenAICodexModelCatalog({
      ...options,
      tokens,
      resolveProxyUrl: async () => getNetworkProxyUrl(await loadNetworkSettings()),
    }).then(resolution => ({ resolution }), (error: unknown) => ({ error }))
    if (verifyAccount && tokens) {
      const current = await hahaOpenAIOAuthService.loadTokens().catch(() => null)
      if (tokenFile !== hahaOpenAIOAuthService.getOAuthFilePath() ||
        oauthTokenIdentity(tokens) !== oauthTokenIdentity(current)) continue
    }
    if ('resolution' in result) return result.resolution
    throw result.error
  }
  if (options?.throwOnError) throw new Error('ChatGPT login changed during model catalog refresh')
  return { models: OPENAI_CODEX_MODEL_CATALOG, isFallback: true }
}

export async function getDesktopOpenAICodexModelCatalog(
  options?: Parameters<typeof resolveDesktopOpenAICodexModelCatalog>[0],
) {
  return (await resolveDesktopOpenAICodexModelCatalog(options)).models
}

export async function readCachedDesktopOpenAICodexModelCatalog() {
  const tokens = await hahaOpenAIOAuthService.loadTokens().catch(() => null)
  return readCachedOpenAICodexModelCatalog(tokens)
}
