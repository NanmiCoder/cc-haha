import type { CatalogResolution } from '../../services/modelCatalogCache.js'
import { readCachedGrokModelCatalog, resolveGrokModelCatalog } from '../../services/grokAuth/modelCatalog.js'
import { GROK_MODEL_CATALOG, type GrokModelCatalogEntry } from '../../services/grokAuth/models.js'
import { oauthTokenIdentity } from '../../services/oauth/refresh-coordinator.js'
import { hahaGrokOAuthService } from './hahaGrokOAuthService.js'
import { getNetworkProxyUrl, loadNetworkSettings } from './networkSettings.js'

/** Share the desktop account and network policy between settings and runtime selection. */
export async function resolveDesktopGrokModelCatalog(options?: {
  fetchOverride?: typeof fetch
  forceRefresh?: boolean
  waitForInitial?: boolean
  throwOnError?: boolean
}): Promise<CatalogResolution<GrokModelCatalogEntry[]>> {
  // A blocking lookup must follow a login change before returning account-specific
  // models or reporting an upstream error from the previous login.
  const verifyAccount = options?.forceRefresh || options?.waitForInitial
  for (let attempt = 0; attempt < 2; attempt++) {
    const tokenFile = hahaGrokOAuthService.getOAuthFilePath()
    const tokens = await hahaGrokOAuthService.ensureFreshTokens().catch(() => null)
    const result = await resolveGrokModelCatalog({
      ...options,
      // Explicit null prevents a logged-out desktop from using CLI credentials.
      accessToken: tokens?.accessToken ?? null,
      resolveProxyUrl: async () => getNetworkProxyUrl(await loadNetworkSettings()),
    }).then(resolution => ({ resolution }), (error: unknown) => ({ error }))
    if (verifyAccount && tokens) {
      const current = await hahaGrokOAuthService.loadTokens().catch(() => null)
      if (tokenFile !== hahaGrokOAuthService.getOAuthFilePath() ||
        oauthTokenIdentity(tokens) !== oauthTokenIdentity(current)) continue
    }
    if ('resolution' in result) return result.resolution
    throw result.error
  }
  if (options?.throwOnError) throw new Error('Grok login changed during model catalog refresh')
  return { models: GROK_MODEL_CATALOG, isFallback: true }
}

export async function getDesktopGrokModelCatalog(
  options?: Parameters<typeof resolveDesktopGrokModelCatalog>[0],
) {
  return (await resolveDesktopGrokModelCatalog(options)).models
}

export async function readCachedDesktopGrokModelCatalog() {
  const tokens = await hahaGrokOAuthService.loadTokens().catch(() => null)
  return readCachedGrokModelCatalog(tokens?.accessToken ?? null)
}
