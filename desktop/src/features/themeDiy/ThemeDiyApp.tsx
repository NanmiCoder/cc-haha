import { useEffect, useState } from 'react'
import { getAuthToken, getBaseUrl } from '@/api/client'
import { settingsApi } from '@/api/settings'
import { initializeDesktopServerUrl } from '@/lib/desktopRuntime'
import { ToastContainer } from '@/components/layout/Toast'
import { Spinner } from '@/components/ui/Spinner'
import { useTranslation } from '@/i18n'
import { attachThemeStateBroadcastSync, useCustomThemeStore } from '@/stores/customThemeStore'
import { useProviderStore } from '@/stores/providerStore'
import { useSettingsStore } from '@/stores/settingsStore'
import { ThemeDiyStudio } from './ThemeDiyStudio'
import { ThemeVisualBackdrop } from './ThemeVisualBackdrop'

export function ThemeDiyApp() {
  const t = useTranslation()
  const [ready, setReady] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => attachThemeStateBroadcastSync(), [])

  useEffect(() => {
    let cancelled = false
    async function boot() {
      try {
        await initializeDesktopServerUrl()
        if (cancelled) return
        // Show the DIY Studio immediately so built-in Claude skins and preview controls
        // are interactive right away instead of blocking on slow ACP/H5 probes.
        setReady(true)

        // Hydrate only fast local metadata before creating the ephemeral DIY session;
        // run heavy background discovery (Antigravity ACP spawn, H5/tunnel probes) asynchronously.
        await Promise.all([
          settingsApi.getPermissionMode()
            .then(({ mode }) => {
              useSettingsStore.setState({ permissionMode: mode })
            })
            .catch(() => undefined),
          useProviderStore.getState().fetchProviders().catch(() => undefined),
          useCustomThemeStore.getState().loadThemes().catch(() => undefined),
        ])
        if (cancelled) return

        void useSettingsStore.getState().fetchAll().catch(() => undefined)
        void useProviderStore.getState().discoverAntigravity().catch(() => undefined)
        await useCustomThemeStore.getState().openStudio({ preferWindow: false })
      } catch (err) {
        if (!cancelled) {
          setError(err instanceof Error ? err.message : String(err))
        }
      }
    }
    void boot()
    const handleUnload = () => {
      const sessionId = useCustomThemeStore.getState().diySessionId
      if (!sessionId) return
      const token = getAuthToken()
      const headers: Record<string, string> = token ? { Authorization: `Bearer ${token}` } : {}
      void fetch(`${getBaseUrl()}/api/themes/diy-session/${encodeURIComponent(sessionId)}`, {
        method: 'DELETE',
        headers,
        keepalive: true,
      }).catch(() => undefined)
    }
    window.addEventListener('beforeunload', handleUnload)
    return () => {
      cancelled = true
      window.removeEventListener('beforeunload', handleUnload)
      void useCustomThemeStore.getState().disposeDiySession()
    }
  }, [])

  if (error) {
    return (
      <div className="v6c-main-canvas flex h-screen items-center justify-center p-6 text-[13px] text-[var(--color-error)]" role="alert">
        {error}
      </div>
    )
  }

  if (!ready) {
    return (
      <div className="v6c-main-canvas flex h-screen items-center justify-center gap-2 text-[13px] text-[var(--color-text-tertiary)]">
        <Spinner size={16} />
        <span>{t('app.launching')}</span>
      </div>
    )
  }

  return (
    <div className="relative h-screen w-screen overflow-hidden bg-[var(--color-surface)]">
      <ThemeVisualBackdrop surface="canvas" />
      <div className="relative z-[1] h-full w-full">
        <ThemeDiyStudio standalone visible />
      </div>
      <ToastContainer />
    </div>
  )
}
