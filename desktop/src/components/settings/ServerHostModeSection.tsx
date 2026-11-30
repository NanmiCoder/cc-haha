import { useCallback, useEffect, useState } from 'react'
import QRCode from 'qrcode'
import {
  CircleAlert,
  Copy,
  KeyRound,
  QrCode,
  RefreshCw,
  ShieldCheck,
  Trash2,
  X,
} from 'lucide-react'
import {
  remoteSyncApi,
  type ServerAuthTokensResponse,
  type ServerPairingCreateResponse,
} from '@/api/remoteSync'
import {
  SettingsBlock,
  SettingsGroup,
  SettingsRow,
  SettingsSection,
} from '@/components/settings/SettingsSection'
import { Badge } from '@/components/ui/Badge'
import { Button } from '@/components/ui/Button'
import { CopyButton } from '@/components/ui/CopyButton'
import { IconButton } from '@/components/ui/IconButton'
import { useTranslation } from '@/i18n'

const ICON_STROKE = 1.75

export function ServerHostModeSection() {
  const t = useTranslation()
  const [status, setStatus] = useState<ServerAuthTokensResponse | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [pairing, setPairing] = useState<ServerPairingCreateResponse | null>(null)
  const [selectedAddressIdx, setSelectedAddressIdx] = useState(0)
  const [creatingPair, setCreatingPair] = useState(false)
  const [cancelingPair, setCancelingPair] = useState(false)
  const [revokingId, setRevokingId] = useState<string | null>(null)
  const [qrDataUrl, setQrDataUrl] = useState<string | null>(null)

  const refresh = useCallback(async () => {
    setLoading(true)
    setError(null)
    try {
      const next = await remoteSyncApi.getAuthTokens()
      setStatus(next)
      if (!next.pairing.active) {
        setPairing(null)
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : t('serverConnection.hostModeLoadFailed'))
    } finally {
      setLoading(false)
    }
  }, [t])

  useEffect(() => {
    void refresh()
  }, [refresh])

  const activeConnectUri = pairing
    ? pairing.connectUrls[selectedAddressIdx]?.connectUri ?? pairing.connectUri
    : null

  useEffect(() => {
    if (!activeConnectUri) {
      setQrDataUrl(null)
      return
    }
    let cancelled = false
    void QRCode.toDataURL(activeConnectUri, {
      width: 176,
      margin: 1,
      errorCorrectionLevel: 'M',
    })
      .then((dataUrl) => {
        if (!cancelled) setQrDataUrl(dataUrl)
      })
      .catch(() => {
        if (!cancelled) setQrDataUrl(null)
      })
    return () => {
      cancelled = true
    }
  }, [activeConnectUri])

  const handleCreatePairing = async () => {
    setCreatingPair(true)
    setError(null)
    try {
      const created = await remoteSyncApi.createPairingCode()
      setPairing(created)
      setSelectedAddressIdx(0)
      await refresh()
    } catch (err) {
      setError(err instanceof Error ? err.message : t('serverConnection.hostModePairFailed'))
    } finally {
      setCreatingPair(false)
    }
  }

  const handleCancelPairing = async () => {
    setCancelingPair(true)
    setError(null)
    try {
      await remoteSyncApi.cancelPairingCode()
      setPairing(null)
      await refresh()
    } catch (err) {
      setError(err instanceof Error ? err.message : t('serverConnection.hostModePairFailed'))
    } finally {
      setCancelingPair(false)
    }
  }

  const handleRevokeToken = async (id: string) => {
    setRevokingId(id)
    setError(null)
    try {
      await remoteSyncApi.revokeAuthToken(id)
      await refresh()
    } catch (err) {
      setError(err instanceof Error ? err.message : t('serverConnection.hostModeRevokeFailed'))
    } finally {
      setRevokingId(null)
    }
  }

  const addresses = status?.addresses ?? []
  const tokens = status?.tokens ?? []

  return (
    <SettingsSection
      title={t('serverConnection.hostModeTitle')}
      description={t('serverConnection.hostModeDesc')}
      action={
        <Button
          variant="ghost"
          size="sm"
          loading={loading}
          onClick={() => void refresh()}
          icon={<RefreshCw size={13} strokeWidth={ICON_STROKE} aria-hidden="true" />}
        >
          {t('serverConnection.sidebarRefreshStatus')}
        </Button>
      }
    >
      <SettingsGroup>
        <SettingsRow
          title={
            <span className="inline-flex flex-wrap items-center gap-2">
              <ShieldCheck size={15} strokeWidth={ICON_STROKE} aria-hidden="true" className="shrink-0 text-[var(--color-brand)]" />
              <span>{t('serverConnection.hostModePairTitle')}</span>
              {status?.hostModeActive ? (
                <Badge tone="success" size="xs">
                  {t('serverConnection.hostModeActiveBadge')}
                </Badge>
              ) : null}
            </span>
          }
          description={t('serverConnection.hostModePairDesc')}
        >
          <Button
            variant="primary"
            size="base"
            loading={creatingPair}
            onClick={() => void handleCreatePairing()}
            icon={<QrCode size={14} strokeWidth={ICON_STROKE} aria-hidden="true" />}
            data-testid="host-mode-generate-pair-btn"
          >
            {t('serverConnection.hostModeGeneratePairBtn')}
          </Button>
        </SettingsRow>

        {error ? (
          <SettingsBlock>
            <div className="flex items-start gap-2 rounded-[var(--radius-md)] bg-[var(--color-error-container)] px-3 py-2 text-xs leading-[1.5] text-[var(--color-on-error-container)]">
              <CircleAlert size={14} strokeWidth={ICON_STROKE} aria-hidden="true" className="mt-px shrink-0" />
              <span className="min-w-0 break-words">{error}</span>
            </div>
          </SettingsBlock>
        ) : null}

        {addresses.length > 0 ? (
          <SettingsBlock className="flex flex-col gap-2">
            <span className="text-xs font-medium text-[var(--color-text-secondary)]">
              {t('serverConnection.hostModeAddressesLabel')}
            </span>
            <div className="flex flex-wrap items-center gap-2">
              {addresses.map((entry, idx) => (
                <button
                  key={entry.url}
                  type="button"
                  onClick={() => setSelectedAddressIdx(idx)}
                  className={`inline-flex items-center gap-1.5 rounded-[var(--radius-control)] border px-2.5 py-1 text-xs font-mono transition-colors ${
                    idx === selectedAddressIdx
                      ? 'border-[var(--color-brand)] bg-[var(--color-brand-soft)] text-[var(--color-text-primary)]'
                      : 'border-[var(--color-border)] bg-[var(--color-surface)] text-[var(--color-text-secondary)] hover:border-[var(--color-outline)]'
                  }`}
                >
                  <Badge tone={entry.kind === 'tailscale' ? 'brand' : 'neutral'} size="xs">
                    {entry.kind === 'tailscale'
                      ? t('serverConnection.hostModeNetTailscale')
                      : entry.kind === 'lan'
                        ? t('serverConnection.hostModeNetLan')
                        : t('serverConnection.hostModeNetOther')}
                  </Badge>
                  <span>{entry.url}</span>
                </button>
              ))}
            </div>
          </SettingsBlock>
        ) : null}

        {pairing && activeConnectUri ? (
          <SettingsBlock data-testid="host-mode-pairing-card">
            <div className="flex flex-col gap-3 rounded-[var(--radius-card-inner)] border border-[var(--color-border)] bg-[var(--color-surface)] p-3.5 sm:flex-row sm:items-start">
              {qrDataUrl ? (
                <div className="shrink-0 self-center rounded-[var(--radius-md)] border border-[var(--color-border)] bg-[var(--color-surface-container-lowest)] p-2 sm:self-start">
                  <img
                    src={qrDataUrl}
                    alt={t('serverConnection.hostModeQrAlt')}
                    className="h-36 w-36 object-contain"
                  />
                </div>
              ) : null}
              <div className="min-w-0 flex-1 space-y-2.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <span className="text-xs text-[var(--color-text-tertiary)]">
                      {t('serverConnection.hostModePairCodeLabel')}
                    </span>
                    <code
                      data-testid="host-mode-pairing-code"
                      className="rounded-[var(--radius-sm)] bg-[var(--color-surface-container)] px-2 py-0.5 font-mono text-sm text-[var(--color-text-primary)]"
                    >
                      {pairing.code}
                    </code>
                  </div>
                  <Button
                    variant="ghost"
                    size="xs"
                    loading={cancelingPair}
                    onClick={() => void handleCancelPairing()}
                    icon={<X size={12} strokeWidth={ICON_STROKE} aria-hidden="true" />}
                  >
                    {t('serverConnection.hostModeCancelPairBtn')}
                  </Button>
                </div>

                <p className="text-xs leading-[1.5] text-[var(--color-text-secondary)]">
                  {t('serverConnection.hostModePairUsageHint', {
                    minutes: Math.max(1, Math.round(pairing.ttlSeconds / 60)),
                  })}
                </p>

                <div className="flex flex-wrap items-center gap-2">
                  <code className="min-w-0 flex-1 truncate rounded-[var(--radius-sm)] border border-[var(--color-border)] bg-[var(--color-surface-container)] px-2.5 py-1.5 font-mono text-xs text-[var(--color-text-primary)]">
                    {activeConnectUri}
                  </code>
                  <CopyButton
                    text={activeConnectUri}
                    label={t('serverConnection.hostModeCopyUriBtn')}
                    copiedLabel={t('serverConnection.hostModeCopiedUriBtn')}
                    displayLabel={(
                      <span className="inline-flex items-center gap-1.5">
                        <Copy size={12} strokeWidth={ICON_STROKE} aria-hidden="true" />
                        {t('serverConnection.hostModeCopyUriBtn')}
                      </span>
                    )}
                    className="v6c-raised v6c-pressable inline-flex h-8 shrink-0 items-center rounded-[var(--radius-control)] border border-[var(--color-border)] px-2.5 text-xs font-medium text-[var(--color-text-primary)] transition-colors hover:border-[var(--color-outline)]"
                  />
                </div>
              </div>
            </div>
          </SettingsBlock>
        ) : null}

        <SettingsBlock className="space-y-2">
          <div className="flex items-center justify-between gap-2">
            <span className="inline-flex items-center gap-1.5 text-xs font-medium text-[var(--color-text-secondary)]">
              <KeyRound size={13} strokeWidth={ICON_STROKE} aria-hidden="true" />
              {t('serverConnection.hostModePairedDevicesTitle', { count: tokens.length })}
            </span>
          </div>

          {tokens.length === 0 ? (
            <p className="text-xs text-[var(--color-text-tertiary)]">
              {t('serverConnection.hostModeNoPairedDevices')}
            </p>
          ) : (
            <div className="divide-y divide-[var(--color-border)] rounded-[var(--radius-card-inner)] border border-[var(--color-border)] bg-[var(--color-surface)]">
              {tokens.map((token) => (
                <div
                  key={token.id}
                  data-testid={`host-mode-token-${token.id}`}
                  className="flex items-center justify-between gap-3 px-3 py-2"
                >
                  <div className="min-w-0">
                    <div className="truncate text-[13px] font-medium text-[var(--color-text-primary)]">
                      {token.name}
                    </div>
                    <div className="flex flex-wrap items-center gap-x-2 text-xs text-[var(--color-text-tertiary)]">
                      <span className="font-mono">{token.tokenPreview}</span>
                      {token.lastUsedAt ? (
                        <span>
                          · {t('serverConnection.hostModeLastUsed', {
                            time: new Date(token.lastUsedAt).toLocaleString(),
                          })}
                        </span>
                      ) : null}
                    </div>
                  </div>
                  <IconButton
                    icon={<Trash2 size={14} strokeWidth={ICON_STROKE} aria-hidden="true" />}
                    label={t('serverConnection.hostModeRevokeBtn')}
                    size="sm"
                    tone="muted"
                    hoverTone="danger"
                    disabled={revokingId === token.id}
                    onClick={() => void handleRevokeToken(token.id)}
                  />
                </div>
              ))}
            </div>
          )}
        </SettingsBlock>
      </SettingsGroup>
    </SettingsSection>
  )
}
