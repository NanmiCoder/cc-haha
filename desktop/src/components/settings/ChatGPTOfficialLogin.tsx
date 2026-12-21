// desktop/src/components/settings/ChatGPTOfficialLogin.tsx

import { useEffect, useRef, useState } from 'react'
import { CircleCheck, Copy, LogIn, LogOut } from 'lucide-react'
import { Button } from '@/components/ui/Button'
import { Input } from '@/components/ui/Input'
import { hahaOpenAIOAuthApi } from '../../api/hahaOpenAIOAuth'
import { useHahaOpenAIOAuthStore } from '../../stores/hahaOpenAIOAuthStore'
import { useServerConnectionStore } from '../../stores/serverConnectionStore'
import { useTranslation } from '../../i18n'
import { copyTextToClipboard } from '@/lib/clipboard'
import { getDesktopHost } from '../../lib/desktopHost'
import { startRemoteLoopbackOAuthFlow } from '../../lib/remoteOAuthFlow'
import { OfficialLoginRiskDialog } from './OfficialLoginRiskDialog'

export function ChatGPTOfficialLogin() {
  const t = useTranslation()
  const remoteMode = useServerConnectionStore((s) => s.activeMode === 'remote')
  const [manualAuthorizeUrl, setManualAuthorizeUrl] = useState<string | null>(null)
  const [riskDialogOpen, setRiskDialogOpen] = useState(false)
  const [awaitingRemoteCallback, setAwaitingRemoteCallback] = useState(false)
  const [remoteRelayActive, setRemoteRelayActive] = useState(false)
  const [callbackInput, setCallbackInput] = useState('')
  const [completingManual, setCompletingManual] = useState(false)
  const activeRelayIdRef = useRef<string | null>(null)
  const {
    status,
    isLoading,
    error,
    fetchStatus,
    login,
    logout,
    startPolling,
    stopPolling,
  } = useHahaOpenAIOAuthStore()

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

  const handleLogin = async () => {
    setManualAuthorizeUrl(null)
    try {
      if (remoteMode) {
        if (activeRelayIdRef.current) {
          await getDesktopHost().localSync?.cancelOAuthRelay(activeRelayIdRef.current).catch(() => {})
          activeRelayIdRef.current = null
        }
        useHahaOpenAIOAuthStore.setState({ isLoading: true, error: null })
        try {
          const started = await startRemoteLoopbackOAuthFlow({
            callbackPath: '/auth/callback',
            preferredPort: 1455,
            startRemote: (opts) => hahaOpenAIOAuthApi.start(opts),
            completeRemote: (payload) => hahaOpenAIOAuthApi.complete(payload),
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
              useHahaOpenAIOAuthStore.setState({ error: msg })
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
          useHahaOpenAIOAuthStore.setState({ isLoading: false })
        } catch (err) {
          useHahaOpenAIOAuthStore.setState({
            isLoading: false,
            error: err instanceof Error ? err.message : t('settings.chatgptOfficialLogin.openBrowserFailed'),
          })
        }
        return
      }
      const { authorizeUrl } = await login()
      setManualAuthorizeUrl(authorizeUrl)
      try {
        await getDesktopHost().shell.open(authorizeUrl)
        setManualAuthorizeUrl(null)
        startPolling()
      } catch (err) {
        console.error('[ChatGPTOfficialLogin] shellOpen failed:', err)
        useHahaOpenAIOAuthStore.setState({
          error: t('settings.chatgptOfficialLogin.openBrowserFailed'),
        })
      }
    } catch {
      // store.login() errors are already captured into store.error
    }
  }

  const handleCompleteRemoteCallback = async () => {
    const trimmed = callbackInput.trim()
    if (!trimmed) return
    setCompletingManual(true)
    useHahaOpenAIOAuthStore.setState({ error: null })
    try {
      await hahaOpenAIOAuthApi.complete({ callbackUrl: trimmed })
      if (activeRelayIdRef.current) {
        void getDesktopHost().localSync?.cancelOAuthRelay(activeRelayIdRef.current).catch(() => {})
        activeRelayIdRef.current = null
      }
      setAwaitingRemoteCallback(false)
      setRemoteRelayActive(false)
      setCallbackInput('')
      await fetchStatus()
    } catch (err) {
      useHahaOpenAIOAuthStore.setState({
        error: err instanceof Error ? err.message : String(err),
      })
    } finally {
      setCompletingManual(false)
    }
  }

  const handleCopyAuthorizeUrl = async () => {
    if (!manualAuthorizeUrl) return
    const copied = await copyTextToClipboard(manualAuthorizeUrl)
    if (copied) {
      setManualAuthorizeUrl(null)
      useHahaOpenAIOAuthStore.setState({ error: null })
      startPolling()
      return
    }
    useHahaOpenAIOAuthStore.setState({
      error: t('settings.chatgptOfficialLogin.copyLinkFailed'),
    })
  }

  const manualAuthorizeButton = manualAuthorizeUrl ? (
    <Button
      variant="secondary"
      size="sm"
      onClick={handleCopyAuthorizeUrl}
      icon={<Copy className="h-3.5 w-3.5" aria-hidden="true" />}
      className="self-start"
    >
      {t('settings.chatgptOfficialLogin.copyAuthorizeUrl')}
    </Button>
  ) : null

  if (status === null) {
    if (error) {
      return (
        <div data-testid="chatgpt-official-login" className="flex flex-col gap-2">
          <div className="text-xs text-[var(--color-error)]">
            {t('settings.chatgptOfficialLogin.errorPrefix')}{error}
          </div>
          {manualAuthorizeButton}
        </div>
      )
    }
    return (
      <div data-testid="chatgpt-official-login" className="text-xs text-[var(--color-text-tertiary)]">
        {t('common.loading')}
      </div>
    )
  }

  if (status.loggedIn) {
    const accountLabel = status.email || status.accountId || t('settings.chatgptOfficialLogin.accountUnknown')
    return (
      <div data-testid="chatgpt-official-login" className="flex flex-wrap items-center gap-3 text-[13px]">
        <span className="inline-flex min-w-0 items-center gap-1.5 text-[var(--color-success)]">
          <CircleCheck size={14} strokeWidth={1.75} aria-hidden="true" className="shrink-0" />
          {t('settings.chatgptOfficialLogin.loggedInPrefix')} {accountLabel}
        </span>
        <Button
          variant="secondary"
          size="sm"
          onClick={logout}
          disabled={isLoading}
          icon={<LogOut className="h-3.5 w-3.5" aria-hidden="true" />}
        >
          {isLoading
            ? t('settings.chatgptOfficialLogin.logoutProcessing')
            : t('settings.chatgptOfficialLogin.logoutButton')}
        </Button>
        {error && (
          <div role="alert" className="basis-full text-xs text-[var(--color-error)]">
            {t('settings.chatgptOfficialLogin.errorPrefix')}{error}
          </div>
        )}
      </div>
    )
  }

  return (
    <div data-testid="chatgpt-official-login" className="flex flex-col gap-2">
      <div className="text-[13px] leading-5 text-[var(--color-text-secondary)]">
        {t('settings.chatgptOfficialLogin.intro')}
      </div>
      <Button
        size="base"
        onClick={() => setRiskDialogOpen(true)}
        disabled={isLoading}
        icon={<LogIn size={14} strokeWidth={1.75} aria-hidden="true" />}
        className="self-start"
      >
        {isLoading
          ? t('settings.chatgptOfficialLogin.loginStarting')
          : t('settings.chatgptOfficialLogin.loginButton')}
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
      {error && (
        <div className="text-xs text-[var(--color-error)]">
          {t('settings.chatgptOfficialLogin.errorPrefix')}{error}
        </div>
      )}
      {manualAuthorizeButton}
      <OfficialLoginRiskDialog
        open={riskDialogOpen}
        provider="chatgpt"
        onClose={() => setRiskDialogOpen(false)}
        onConfirm={() => {
          setRiskDialogOpen(false)
          void handleLogin()
        }}
      />
    </div>
  )
}
