import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react'
import { Check, Copy, ExternalLink, RefreshCw } from 'lucide-react'
import { ApiError } from '@/api/client'
import { providersApi } from '@/api/providers'
import { Button } from '@/components/ui/Button'
import { CopyButton } from '@/components/ui/CopyButton'
import { Input } from '@/components/ui/Input'
import { Modal } from '@/components/ui/Modal'
import { Spinner } from '@/components/ui/Spinner'
import { useTranslation } from '@/i18n'
import { getDesktopHost } from '@/lib/desktopHost'
import { useProviderStore } from '@/stores/providerStore'

type Props = {
  open: boolean
  onClose: () => void
  onSuccess?: () => void
}

type ModalPhase = 'starting' | 'waiting' | 'submitting' | 'error'

function openAuthorizationLink(url: string) {
  void getDesktopHost().shell.open(url).catch(() => {
    window.open(url, '_blank', 'noopener,noreferrer')
  })
}

export function AntigravityLoginModal({ open, onClose, onSuccess }: Props) {
  const t = useTranslation()
  const applyAntigravityStatus = useProviderStore((state) => state.applyAntigravityStatus)
  const [phase, setPhase] = useState<ModalPhase>('starting')
  const [flowId, setFlowId] = useState<string | null>(null)
  const [authorizationUrl, setAuthorizationUrl] = useState<string | null>(null)
  const [code, setCode] = useState('')
  const [errorMessage, setErrorMessage] = useState<string | null>(null)
  const activeFlowIdRef = useRef<string | null>(null)
  const startingRef = useRef(false)
  const requestSeqRef = useRef(0)

  const cancelActiveFlow = useCallback(() => {
    const id = activeFlowIdRef.current
    if (id) {
      activeFlowIdRef.current = null
      startingRef.current = false
      void providersApi.cancelAntigravityLogin(id).catch(() => {})
      return
    }
    if (startingRef.current) {
      startingRef.current = false
      void providersApi.cancelAntigravityLogin().catch(() => {})
    }
  }, [])

  const startFlow = useCallback(async () => {
    const seq = ++requestSeqRef.current
    cancelActiveFlow()
    startingRef.current = true
    setPhase('starting')
    setFlowId(null)
    setAuthorizationUrl(null)
    setCode('')
    setErrorMessage(null)

    try {
      const started = await providersApi.startAntigravityLogin()
      if (seq !== requestSeqRef.current) {
        void providersApi.cancelAntigravityLogin(started.flowId).catch(() => {})
        return
      }
      startingRef.current = false
      activeFlowIdRef.current = started.flowId
      setFlowId(started.flowId)
      setAuthorizationUrl(started.authorizationUrl)
      setPhase('waiting')
      openAuthorizationLink(started.authorizationUrl)
    } catch (error) {
      if (seq !== requestSeqRef.current) return
      startingRef.current = false
      setPhase('error')
      setErrorMessage(
        error instanceof Error && error.message
          ? error.message
          : t('settings.providers.antigravity.login.startFailed'),
      )
    }
  }, [cancelActiveFlow, t])

  useEffect(() => {
    if (!open) {
      requestSeqRef.current += 1
      cancelActiveFlow()
      return
    }
    void startFlow()
    return () => {
      requestSeqRef.current += 1
      cancelActiveFlow()
    }
  }, [cancelActiveFlow, open, startFlow])

  const handleClose = () => {
    if (phase === 'submitting') return
    cancelActiveFlow()
    onClose()
  }

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault()
    const trimmed = code.trim()
    if (!flowId || !trimmed || phase === 'submitting') return
    setPhase('submitting')
    setErrorMessage(null)
    try {
      const { antigravity } = await providersApi.completeAntigravityLogin(flowId, trimmed)
      activeFlowIdRef.current = null
      applyAntigravityStatus(antigravity)
      onSuccess?.()
      onClose()
    } catch (error) {
      const bodyErrorCode =
        error instanceof ApiError &&
        error.body &&
        typeof error.body === 'object' &&
        'error' in error.body
          ? (error.body as { error?: unknown }).error
          : undefined
      const isInvalidCode = error instanceof ApiError && (
        bodyErrorCode === 'ANTIGRAVITY_LOGIN_INVALID_CODE' || error.status === 400
      )
      const message = error instanceof Error && error.message
        ? error.message
        : t('settings.providers.antigravity.login.completeFailed')
      setErrorMessage(message)
      if (isInvalidCode) {
        setPhase('waiting')
      } else {
        activeFlowIdRef.current = null
        setFlowId(null)
        setPhase('error')
      }
    }
  }

  return (
    <Modal
      open={open}
      onClose={handleClose}
      title={t('settings.providers.antigravity.login.modalTitle')}
      width={500}
      typography="interface"
      footer={(
        <div className="flex items-center justify-end gap-2">
          <Button variant="ghost" size="sm" onClick={handleClose} disabled={phase === 'submitting'}>
            {t('common.cancel')}
          </Button>
          {phase === 'error' ? (
            <Button
              variant="primary"
              size="sm"
              onClick={() => void startFlow()}
              icon={<RefreshCw size={13} strokeWidth={1.75} aria-hidden="true" />}
            >
              {t('settings.providers.antigravity.login.retry')}
            </Button>
          ) : (
            <Button
              variant="primary"
              size="sm"
              type="submit"
              form="antigravity-login-form"
              loading={phase === 'submitting'}
              disabled={phase !== 'waiting' || !code.trim()}
            >
              {t('settings.providers.antigravity.login.submit')}
            </Button>
          )}
        </div>
      )}
    >
      <div className="space-y-4">
        <p className="text-[13px] leading-[1.55] text-[var(--color-text-secondary)]">
          {t('settings.providers.antigravity.login.description')}
        </p>

        {phase === 'starting' ? (
          <div className="flex items-center gap-2.5 rounded-[var(--radius-md)] border border-[var(--color-border)] bg-[var(--color-surface-container-low)] px-3.5 py-3 text-[13px] text-[var(--color-text-secondary)]">
            <Spinner size={15} tone="brand" label={t('settings.providers.antigravity.login.starting')} />
            <span>{t('settings.providers.antigravity.login.starting')}</span>
          </div>
        ) : null}

        {authorizationUrl && (phase === 'waiting' || phase === 'submitting') ? (
          <form id="antigravity-login-form" onSubmit={handleSubmit} className="space-y-4">
            <div className="rounded-[var(--radius-md)] border border-[var(--color-border)] bg-[var(--color-surface-container-low)] p-3 space-y-2.5">
              <p className="text-xs font-medium text-[var(--color-text-primary)]">
                {t('settings.providers.antigravity.login.step1')}
              </p>
              <div className="flex flex-wrap items-center gap-2">
                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  onClick={() => openAuthorizationLink(authorizationUrl)}
                  icon={<ExternalLink size={13} strokeWidth={1.75} aria-hidden="true" />}
                >
                  {t('settings.providers.antigravity.login.openBrowser')}
                </Button>
                <CopyButton
                  text={authorizationUrl}
                  label={t('settings.providers.antigravity.login.copyLink')}
                  copiedLabel={t('common.copied')}
                  displayLabel={(
                    <span className="inline-flex items-center gap-1.5">
                      <Copy size={12} strokeWidth={1.75} aria-hidden="true" />
                      <span>{t('settings.providers.antigravity.login.copyLink')}</span>
                    </span>
                  )}
                  displayCopiedLabel={(
                    <span className="inline-flex items-center gap-1.5">
                      <Check size={12} strokeWidth={1.75} aria-hidden="true" />
                      <span>{t('common.copied')}</span>
                    </span>
                  )}
                  className="inline-flex h-8 items-center rounded-[var(--radius-sm)] border border-[var(--color-border)] bg-[var(--color-surface)] px-2.5 text-xs font-medium text-[var(--color-text-secondary)] transition-colors hover:bg-[var(--color-surface-hover)] hover:text-[var(--color-text-primary)]"
                />
              </div>
            </div>

            <Input
              label={t('settings.providers.antigravity.login.step2')}
              hint={t('settings.providers.antigravity.login.codeHint')}
              error={errorMessage ?? undefined}
              size="sm"
              mono
              value={code}
              onChange={(event) => {
                setCode(event.target.value)
                if (errorMessage) setErrorMessage(null)
              }}
              placeholder={t('settings.providers.antigravity.login.codePlaceholder')}
              disabled={phase === 'submitting'}
              autoComplete="off"
              spellCheck={false}
            />
          </form>
        ) : null}

        {phase === 'error' && errorMessage ? (
          <div
            role="alert"
            className="rounded-[var(--radius-md)] bg-[var(--color-error-container)] px-3 py-2 text-xs leading-[1.5] text-[var(--color-on-error-container)]"
          >
            {errorMessage}
          </div>
        ) : null}
      </div>
    </Modal>
  )
}
