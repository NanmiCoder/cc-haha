import { useEffect, useRef, useState } from 'react'
import { CircleCheck, Copy, LogIn, LogOut } from 'lucide-react'
import { Button } from '@/components/ui/Button'
import { Input } from '@/components/ui/Input'
import { useHahaGrokOAuthStore } from '../../stores/hahaGrokOAuthStore'
import { useServerConnectionStore } from '../../stores/serverConnectionStore'
import { useTranslation } from '../../i18n'
import { copyTextToClipboard } from '@/lib/clipboard'
import { getDesktopHost } from '../../lib/desktopHost'
import { hahaGrokOAuthApi } from '../../api/hahaGrokOAuth'
import { startRemoteLoopbackOAuthFlow } from '../../lib/remoteOAuthFlow'
import { OfficialLoginRiskDialog } from './OfficialLoginRiskDialog'

export function GrokOfficialLogin() {
  const t = useTranslation()
  const remoteMode = useServerConnectionStore((s) => s.activeMode === 'remote')
  const [manualAuthorizeUrl, setManualAuthorizeUrl] = useState<string | null>(null)
  const [riskDialogOpen, setRiskDialogOpen] = useState(false)
  const [isAwaitingAuthorization, setIsAwaitingAuthorization] = useState(false)
  const [awaitingRemoteCallback, setAwaitingRemoteCallback] = useState(false)
  const [remoteRelayActive, setRemoteRelayActive] = useState(false)
  const [callbackInput, setCallbackInput] = useState('')
  const [completingManual, setCompletingManual] = useState(false)
  const activeRelayIdRef = useRef<string | null>(null)
  const { status, isLoading, error, fetchStatus, login, logout, startPolling, stopPolling } =
    useHahaGrokOAuthStore()

  useEffect(() => {
    void fetchStatus()
    return () => {
      stopPolling()
      if (activeRelayIdRef.current) {
        void getDesktopHost().localSync?.cancelOAuthRelay(activeRelayIdRef.current).catch(() => {})
        activeRelayIdRef.current = null
      }
    }
  }, [fetchStatus, stopPolling])

  useEffect(() => {
    if (status?.loggedIn) {
      setManualAuthorizeUrl(null)
      setAwaitingRemoteCallback(false)
      setRemoteRelayActive(false)
    }
  }, [status?.loggedIn])

  useEffect(() => {
    if (!status?.loggedIn || !isAwaitingAuthorization) return
    setIsAwaitingAuthorization(false)
    if (remoteMode) return
    void getDesktopHost().shell.open(hahaGrokOAuthApi.successUrl()).catch((err) => {
      console.error('[GrokOfficialLogin] success page open failed:', err)
    })
  }, [isAwaitingAuthorization, remoteMode, status?.loggedIn])

  const handleLogin = async () => {
    setManualAuthorizeUrl(null)
    try {
      if (remoteMode) {
        if (activeRelayIdRef.current) {
          await getDesktopHost().localSync?.cancelOAuthRelay(activeRelayIdRef.current).catch(() => {})
          activeRelayIdRef.current = null
        }
        useHahaGrokOAuthStore.setState({ isLoading: true, error: null })
        try {
          const started = await startRemoteLoopbackOAuthFlow({
            callbackPath: '/callback',
            startRemote: (opts) => hahaGrokOAuthApi.start(opts),
            completeRemote: (payload) => hahaGrokOAuthApi.complete(payload),
            onAuthorized: async () => {
              activeRelayIdRef.current = null
              setAwaitingRemoteCallback(false)
              setRemoteRelayActive(false)
              setManualAuthorizeUrl(null)
              await fetchStatus()
            },
            onError: (msg) => {
              activeRelayIdRef.current = null
              setRemoteRelayActive(false)
              useHahaGrokOAuthStore.setState({ error: msg })
            },
            onRequireManualPaste: () => {
              setAwaitingRemoteCallback(true)
              setRemoteRelayActive(false)
            },
          })
          activeRelayIdRef.current = started.relayId
          setManualAuthorizeUrl(started.authorizeUrl)
          setRemoteRelayActive(started.usedLocalRelay)
          setAwaitingRemoteCallback(true)
          useHahaGrokOAuthStore.setState({ isLoading: false })
        } catch (err) {
          useHahaGrokOAuthStore.setState({
            isLoading: false,
            error: err instanceof Error ? err.message : t('settings.grokOfficialLogin.openBrowserFailed'),
          })
        }
        return
      }
      const { authorizeUrl } = await login()
      setManualAuthorizeUrl(authorizeUrl)
      try {
        await getDesktopHost().shell.open(authorizeUrl)
        setManualAuthorizeUrl(null)
        setIsAwaitingAuthorization(true)
        startPolling()
      } catch (err) {
        console.error('[GrokOfficialLogin] shellOpen failed:', err)
        useHahaGrokOAuthStore.setState({
          error: t('settings.grokOfficialLogin.openBrowserFailed'),
        })
      }
    } catch {
      // Store owns request errors.
    }
  }

  const handleCompleteRemoteCallback = async () => {
    const trimmed = callbackInput.trim()
    if (!trimmed) return
    setCompletingManual(true)
    useHahaGrokOAuthStore.setState({ error: null })
    try {
      await hahaGrokOAuthApi.complete({ callbackUrl: trimmed })
      if (activeRelayIdRef.current) {
        void getDesktopHost().localSync?.cancelOAuthRelay(activeRelayIdRef.current).catch(() => {})
        activeRelayIdRef.current = null
      }
      setAwaitingRemoteCallback(false)
      setRemoteRelayActive(false)
      setCallbackInput('')
      await fetchStatus()
    } catch (err) {
      useHahaGrokOAuthStore.setState({
        error: err instanceof Error ? err.message : String(err),
      })
    } finally {
      setCompletingManual(false)
    }
  }

  const handleCopyAuthorizeUrl = async () => {
    if (!manualAuthorizeUrl) return
    if (await copyTextToClipboard(manualAuthorizeUrl)) {
      setManualAuthorizeUrl(null)
      setIsAwaitingAuthorization(true)
      useHahaGrokOAuthStore.setState({ error: null })
      startPolling()
    } else {
      useHahaGrokOAuthStore.setState({
        error: t('settings.grokOfficialLogin.copyLinkFailed'),
      })
    }
  }

  const manualAuthorizeButton = manualAuthorizeUrl ? (
    <Button
      variant="secondary"
      size="sm"
      onClick={handleCopyAuthorizeUrl}
      icon={<Copy className="h-3.5 w-3.5" aria-hidden="true" />}
      className="self-start"
    >
      {t('settings.grokOfficialLogin.copyAuthorizeUrl')}
    </Button>
  ) : null

  if (status === null) {
    return (
      <div data-testid="grok-official-login" className="flex flex-col gap-2 text-xs">
        {error ? (
          <div className="text-[var(--color-error)]">{t('settings.grokOfficialLogin.errorPrefix')}{error}</div>
        ) : (
          <div className="text-[var(--color-text-tertiary)]">{t('common.loading')}</div>
        )}
        {manualAuthorizeButton}
      </div>
    )
  }

  if (status.loggedIn) {
    return (
      <div data-testid="grok-official-login" className="flex flex-wrap items-center gap-3 text-[13px]">
        <span className="inline-flex min-w-0 items-center gap-1.5 text-[var(--color-success)]">
          <CircleCheck size={14} strokeWidth={1.75} aria-hidden="true" className="shrink-0" />
          {t('settings.grokOfficialLogin.loggedInPrefix')} {status.email || t('settings.grokOfficialLogin.accountUnknown')}
        </span>
        <Button
          variant="secondary"
          size="sm"
          onClick={logout}
          disabled={isLoading}
          icon={<LogOut className="h-3.5 w-3.5" aria-hidden="true" />}
        >
          {isLoading ? t('settings.grokOfficialLogin.logoutProcessing') : t('settings.grokOfficialLogin.logoutButton')}
        </Button>
      </div>
    )
  }

  return (
    <div data-testid="grok-official-login" className="flex flex-col gap-2">
      <div className="text-[13px] leading-5 text-[var(--color-text-secondary)]">{t('settings.grokOfficialLogin.intro')}</div>
      <Button
        size="base"
        onClick={() => setRiskDialogOpen(true)}
        disabled={isLoading}
        icon={<LogIn size={14} strokeWidth={1.75} aria-hidden="true" />}
        className="self-start"
      >
        {isLoading ? t('settings.grokOfficialLogin.loginStarting') : t('settings.grokOfficialLogin.loginButton')}
      </Button>
      {awaitingRemoteCallback && (
        <div className="mt-1 flex flex-col gap-2 rounded-[var(--radius-md)] border border-[var(--color-border)] bg-[var(--color-surface-container)] p-3">
          <div className="text-xs leading-5 text-[var(--color-text-secondary)]">
            {remoteRelayActive
              ? t('settings.remoteOAuth.relayWaitingHint')
              : t('settings.remoteOAuth.callbackPasteHint')}
          </div>
          <div className="flex items-center gap-2">
            <Input
              value={callbackInput}
              onChange={(e) => setCallbackInput(e.target.value)}
              placeholder={t('settings.remoteOAuth.callbackPlaceholder')}
              aria-label={t('settings.remoteOAuth.callbackPlaceholder')}
              className="flex-1 font-mono text-xs"
            />
            <Button
              size="sm"
              onClick={() => { void handleCompleteRemoteCallback() }}
              disabled={completingManual || !callbackInput.trim()}
            >
              {completingManual ? t('common.loading') : t('settings.remoteOAuth.submitCode')}
            </Button>
          </div>
        </div>
      )}
      {error && <div className="text-xs text-[var(--color-error)]">{t('settings.grokOfficialLogin.errorPrefix')}{error}</div>}
      {manualAuthorizeButton}
      <OfficialLoginRiskDialog
        open={riskDialogOpen}
        provider="grok"
        onClose={() => setRiskDialogOpen(false)}
        onConfirm={() => {
          setRiskDialogOpen(false)
          void handleLogin()
        }}
      />
    </div>
  )
}
