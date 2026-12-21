import type { CatalogResolution } from '../../services/modelCatalogCache.js'
import {
  getGrokModelCatalog,
  readCachedGrokModelCatalog,
  resolveGrokModelCatalog,
} from '../../services/grokAuth/modelCatalog.js'
import { GROK_MODEL_CATALOG, type GrokModelCatalogEntry } from '../../services/grokAuth/models.js'
import { oauthTokenIdentity } from '../../services/oauth/refresh-coordinator.js'
import { hahaGrokOAuthService } from './hahaGrokOAuthService.js'
import { getNetworkProxyUrl, loadNetworkSettings } from './networkSettings.js'

type DesktopGrokCatalogOptions = {
  fetchOverride?: typeof fetch
  forceRefresh?: boolean
  waitForInitial?: boolean
  throwOnError?: boolean
}

async function withDesktopGrokAccount<T>(
  options: DesktopGrokCatalogOptions | undefined,
  run: (accessToken: string | null) => Promise<T>,
  fallback: T,
): Promise<T> {
  // A blocking lookup must follow a login change before returning account-specific
  // models or reporting an upstream error from the previous login.
  const verifyAccount = options?.forceRefresh || options?.waitForInitial
  for (let attempt = 0; attempt < 2; attempt++) {
    const tokenFile = hahaGrokOAuthService.getOAuthFilePath()
    const tokens = await hahaGrokOAuthService.ensureFreshTokens().catch(() => null)
    // Explicit null prevents a logged-out desktop from using CLI credentials.
    const result = await run(tokens?.accessToken ?? null).then(value => ({ value }), (error: unknown) => ({ error }))
    if (verifyAccount && tokens) {
      const current = await hahaGrokOAuthService.loadTokens().catch(() => null)
      if (tokenFile !== hahaGrokOAuthService.getOAuthFilePath() ||
        oauthTokenIdentity(tokens) !== oauthTokenIdentity(current)) continue
    }
    if ('value' in result) return result.value
    throw result.error
  }
  if (options?.throwOnError) throw new Error('Grok login changed during model catalog refresh')
  return fallback
}

/** Share the desktop account and network policy between settings and runtime selection. */
export async function resolveDesktopGrokModelCatalog(
  options?: DesktopGrokCatalogOptions,
): Promise<CatalogResolution<GrokModelCatalogEntry[]>> {
  return withDesktopGrokAccount(
    options,
    accessToken => resolveGrokModelCatalog({
      ...options,
      accessToken,
      resolveProxyUrl: async () => getNetworkProxyUrl(await loadNetworkSettings()),
    }),
    { models: GROK_MODEL_CATALOG, isFallback: true },
  )
}

export async function getDesktopGrokModelCatalog(
  options?: DesktopGrokCatalogOptions,
) {
  return withDesktopGrokAccount(
    options,
    accessToken => getGrokModelCatalog({
      ...options,
      accessToken,
      resolveProxyUrl: async () => getNetworkProxyUrl(await loadNetworkSettings()),
    }),
    GROK_MODEL_CATALOG,
  )
}

export async function readCachedDesktopGrokModelCatalog() {
  const tokens = await hahaGrokOAuthService.loadTokens().catch(() => null)
  return readCachedGrokModelCatalog(tokens?.accessToken ?? null)
}
