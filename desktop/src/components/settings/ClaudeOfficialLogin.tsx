// desktop/src/components/settings/ClaudeOfficialLogin.tsx
//
// 显示当前 Claude Official OAuth 登录状态,提供 Login / Logout 按钮。
// 点击 Login 调 desktop host shell.open 打开浏览器走 OAuth flow;浏览器回 callback
// 到 haha server 后,store 的 polling 自动刷新 UI 展示"已登录"。

import { useEffect, useState } from 'react'
import { CircleCheck, Copy } from 'lucide-react'
import { Button } from '@/components/ui/Button'
import { Input } from '@/components/ui/Input'
import { copyTextToClipboard } from '@/lib/clipboard'
import { hahaOAuthApi } from '../../api/hahaOAuth'
import { useHahaOAuthStore } from '../../stores/hahaOAuthStore'
import { useServerConnectionStore } from '../../stores/serverConnectionStore'
import { useTranslation } from '../../i18n'
import { getDesktopHost } from '../../lib/desktopHost'
import { OfficialLoginRiskDialog } from './OfficialLoginRiskDialog'

export function ClaudeOfficialLogin() {
  const t = useTranslation()
  const remoteMode = useServerConnectionStore((s) => s.activeMode === 'remote')
  const [riskDialogOpen, setRiskDialogOpen] = useState(false)
  const [awaitingManualCode, setAwaitingManualCode] = useState(false)
  const [manualAuthorizeUrl, setManualAuthorizeUrl] = useState<string | null>(null)
  const [manualCode, setManualCode] = useState('')
  const [completingManual, setCompletingManual] = useState(false)
  const {
    status,
    isLoading,
    error,
    fetchStatus,
    login,
    logout,
    startPolling,
    stopPolling,
  } = useHahaOAuthStore()

  useEffect(() => {
    fetchStatus()
    return () => stopPolling()
  }, [fetchStatus, stopPolling])

  useEffect(() => {
    if (status?.loggedIn) {
      setManualAuthorizeUrl(null)
      setAwaitingManualCode(false)
    }
  }, [status?.loggedIn])

  const handleLogin = async () => {
    setManualAuthorizeUrl(null)
    try {
      if (remoteMode) {
        useHahaOAuthStore.setState({ isLoading: true, error: null })
        try {
          const { authorizeUrl } = await hahaOAuthApi.start({ manual: true })
          useHahaOAuthStore.setState({ isLoading: false })
          setManualAuthorizeUrl(authorizeUrl)
          setAwaitingManualCode(true)
          try {
            await getDesktopHost().shell.open(authorizeUrl)
          } catch (err) {
            console.error('[ClaudeOfficialLogin] shellOpen failed:', err)
            useHahaOAuthStore.setState({
              error: t('settings.claudeOfficialLogin.openBrowserFailed'),
            })
          }
        } catch (err) {
          useHahaOAuthStore.setState({
            isLoading: false,
            error: err instanceof Error ? err.message : t('settings.claudeOfficialLogin.openBrowserFailed'),
          })
        }
        return
      }
      const { authorizeUrl } = await login()
      try {
        await getDesktopHost().shell.open(authorizeUrl)
        startPolling()
      } catch (err) {
        console.error('[ClaudeOfficialLogin] shellOpen failed:', err)
        setManualAuthorizeUrl(authorizeUrl)
        useHahaOAuthStore.setState({
          error: t('settings.claudeOfficialLogin.openBrowserFailed'),
        })
      }
    } catch {
      // store.login() errors are already captured into store.error
    }
  }

  const handleCopyAuthorizeUrl = async () => {
    if (!manualAuthorizeUrl) return
    const copied = await copyTextToClipboard(manualAuthorizeUrl)
    if (copied) {
      useHahaOAuthStore.setState({ error: null })
      if (!remoteMode) {
        startPolling()
      }
      return
    }
    useHahaOAuthStore.setState({
      error: t('settings.chatgptOfficialLogin.copyLinkFailed'),
    })
  }

  const handleCompleteManual = async () => {
    const trimmed = manualCode.trim()
    if (!trimmed) return
    setCompletingManual(true)
    useHahaOAuthStore.setState({ error: null })
    try {
      await hahaOAuthApi.complete({ callbackInput: trimmed })
      setAwaitingManualCode(false)
      setManualAuthorizeUrl(null)
      setManualCode('')
      await fetchStatus()
    } catch (err) {
      useHahaOAuthStore.setState({
        error: err instanceof Error ? err.message : String(err),
      })
    } finally {
      setCompletingManual(false)
    }
  }

  if (status === null) {
    if (error) {
      return (
        <div className="text-xs text-[var(--color-error)]">
          {t('settings.claudeOfficialLogin.errorPrefix')}{error}
        </div>
      )
    }
    return (
      <div className="text-xs text-[var(--color-text-tertiary)]">
        {t('common.loading')}
      </div>
    )
  }

  if (status.loggedIn) {
    const subTypeLabel = status.subscriptionType
      ? status.subscriptionType.toUpperCase()
      : t('settings.claudeOfficialLogin.subTypeUnknown')
    return (
      <div className="flex flex-wrap items-center gap-3 text-[13px]">
        <span className="inline-flex items-center gap-1.5 text-[var(--color-success)]">
          <CircleCheck size={14} strokeWidth={1.75} aria-hidden="true" />
          {t('settings.claudeOfficialLogin.loggedInPrefix')} {subTypeLabel})
        </span>
        <Button variant="secondary" size="sm" onClick={logout} disabled={isLoading}>
          {isLoading
            ? t('settings.claudeOfficialLogin.logoutProcessing')
            : t('settings.claudeOfficialLogin.logoutButton')}
        </Button>
      </div>
    )
  }

  return (
    <div className="flex flex-col gap-2">
      <div className="text-[13px] leading-5 text-[var(--color-text-secondary)]">
        {t('settings.claudeOfficialLogin.intro')}
      </div>
      <Button
        size="base"
        onClick={() => setRiskDialogOpen(true)}
        disabled={isLoading}
        className="self-start"
      >
        {isLoading
          ? t('settings.claudeOfficialLogin.loginStarting')
          : t('settings.claudeOfficialLogin.loginButton')}
      </Button>
      {awaitingManualCode && (
        <div className="mt-1 flex flex-col gap-2 rounded-[var(--radius-md)] border border-[var(--color-border)] bg-[var(--color-surface-container)] p-3">
          <div className="text-xs leading-5 text-[var(--color-text-secondary)]">
            {t('settings.remoteOAuth.claudeManualHint')}
          </div>
          <div className="flex items-center gap-2">
            <Input
              value={manualCode}
              onChange={(e) => setManualCode(e.target.value)}
              placeholder={t('settings.remoteOAuth.claudeManualPlaceholder')}
              aria-label={t('settings.remoteOAuth.claudeManualPlaceholder')}
              className="flex-1 font-mono text-xs"
            />
            <Button
              size="sm"
              onClick={() => { void handleCompleteManual() }}
              disabled={completingManual || !manualCode.trim()}
            >
              {completingManual ? t('common.loading') : t('settings.remoteOAuth.submitCode')}
            </Button>
          </div>
        </div>
      )}
      {error && (
        <div className="text-xs text-[var(--color-error)]">
          {t('settings.claudeOfficialLogin.errorPrefix')}{error}
        </div>
      )}
      {manualAuthorizeUrl && (
        <Button
          variant="secondary"
          size="sm"
          onClick={() => { void handleCopyAuthorizeUrl() }}
          icon={<Copy className="h-3.5 w-3.5" aria-hidden="true" />}
          className="self-start"
        >
          {t('settings.chatgptOfficialLogin.copyAuthorizeUrl')}
        </Button>
      )}
      <OfficialLoginRiskDialog
        open={riskDialogOpen}
        provider="claude"
        onClose={() => setRiskDialogOpen(false)}
        onConfirm={() => {
          setRiskDialogOpen(false)
          void handleLogin()
        }}
      />
    </div>
  )
}
