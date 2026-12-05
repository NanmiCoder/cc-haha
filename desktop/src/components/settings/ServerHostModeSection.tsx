import { useCallback, useEffect, useMemo, useState } from 'react'
import {
  Check,
  CircleAlert,
  Copy,
  Globe,
  KeyRound,
  Link2,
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
import { SettingsHelp } from '@/components/settings/SettingsHelp'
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
import { Input } from '@/components/ui/Input'
import { SegmentedControl } from '@/components/ui/SegmentedControl'
import { Switch } from '@/components/ui/Switch'
import { useTranslation } from '@/i18n'
import { getDesktopHost } from '@/lib/desktopHost'
import { normalizeServerProfileUrl } from '@/lib/desktopHost/serverProfileConfiguration'

const ICON_STROKE = 1.75

type HostTunnelMode = 'quick' | 'named'

type HostTunnelStatus = {
  running: boolean
  mode: HostTunnelMode
  publicUrl: string | null
  keepAwake: boolean
  error?: string | null
}

type HostTunnelBridge = {
  getStatus(): Promise<HostTunnelStatus>
  start(options: { mode: HostTunnelMode; tunnelToken?: string; keepAwake?: boolean }): Promise<HostTunnelStatus>
  stop(): Promise<HostTunnelStatus>
  setKeepAwake(enabled: boolean): Promise<HostTunnelStatus>
}

type AddressOption = {
  url: string
  kind: 'lan' | 'tailscale' | 'other' | 'custom' | 'tunnel'
  connectUri?: string
}

function getOptionalHostTunnel(): HostTunnelBridge | null {
  const host = getDesktopHost() as { hostTunnel?: HostTunnelBridge }
  return host.hostTunnel ?? null
}

function extractUrlFromConnectUri(connectUri: string): string | null {
  try {
    const parsed = new URL(connectUri)
    return normalizeServerProfileUrl(parsed.searchParams.get('url'))
  } catch {
    return null
  }
}

export function ServerHostModeSection() {
  const t = useTranslation()
  const hostTunnel = getOptionalHostTunnel()

  const [status, setStatus] = useState<ServerAuthTokensResponse | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [pairing, setPairing] = useState<ServerPairingCreateResponse | null>(null)
  const [selectedAddressUrl, setSelectedAddressUrl] = useState<string | null>(null)
  const [customBaseUrl, setCustomBaseUrl] = useState('')
  const [customUrlError, setCustomUrlError] = useState<string | null>(null)
  const [creatingPair, setCreatingPair] = useState(false)
  const [cancelingPair, setCancelingPair] = useState(false)
  const [revokingId, setRevokingId] = useState<string | null>(null)

  const [tunnelStatus, setTunnelStatus] = useState<HostTunnelStatus | null>(null)
  const [tunnelMode, setTunnelMode] = useState<HostTunnelMode>('quick')
  const [tunnelToken, setTunnelToken] = useState('')
  const [tunnelBusy, setTunnelBusy] = useState(false)
  const [keepAwakeBusy, setKeepAwakeBusy] = useState(false)
  const [tunnelError, setTunnelError] = useState<string | null>(null)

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

  const refreshTunnel = useCallback(async () => {
    if (!hostTunnel) return
    try {
      const next = await hostTunnel.getStatus()
      setTunnelStatus(next)
      setTunnelMode(next.mode)
      setTunnelError(next.error ?? null)
    } catch (err) {
      setTunnelError(err instanceof Error ? err.message : t('serverConnection.hostModeTunnelActionFailed'))
    }
  }, [hostTunnel, t])

  useEffect(() => {
    void refresh()
  }, [refresh])

  useEffect(() => {
    void refreshTunnel()
  }, [refreshTunnel])

  const selectableAddresses = useMemo<AddressOption[]>(() => {
    if (pairing) {
      const options: AddressOption[] = pairing.connectUrls.map((entry) => ({
        url: entry.url,
        kind: entry.kind,
        connectUri: entry.connectUri,
      }))
      const primaryUrl = extractUrlFromConnectUri(pairing.connectUri)
      if (primaryUrl && !options.some((entry) => entry.url === primaryUrl)) {
        const isTunnel = Boolean(tunnelStatus?.publicUrl && normalizeServerProfileUrl(tunnelStatus.publicUrl) === primaryUrl)
        options.unshift({
          url: primaryUrl,
          kind: isTunnel ? 'tunnel' : 'custom',
          connectUri: pairing.connectUri,
        })
      }
      return options
    }
    return (status?.addresses ?? []).map((entry) => ({
      url: entry.url,
      kind: entry.kind,
    }))
  }, [pairing, status?.addresses, tunnelStatus?.publicUrl])

  const effectiveSelectedUrl = useMemo(() => {
    if (selectedAddressUrl && selectableAddresses.some((entry) => entry.url === selectedAddressUrl)) {
      return selectedAddressUrl
    }
    if (pairing) {
      return extractUrlFromConnectUri(pairing.connectUri) ?? selectableAddresses[0]?.url ?? null
    }
    return selectableAddresses[0]?.url ?? null
  }, [pairing, selectableAddresses, selectedAddressUrl])

  const activeConnectUri = useMemo(() => {
    if (!pairing) return null
    if (effectiveSelectedUrl) {
      const matched = selectableAddresses.find((entry) => entry.url === effectiveSelectedUrl)
      if (matched?.connectUri) return matched.connectUri
    }
    return pairing.connectUri
  }, [effectiveSelectedUrl, pairing, selectableAddresses])

  const handleCreatePairing = async (overrideBaseUrl?: string) => {
    const rawBaseUrl = (overrideBaseUrl ?? customBaseUrl).trim()
    let normalizedOverride: string | undefined
    if (rawBaseUrl) {
      const normalized = normalizeServerProfileUrl(rawBaseUrl)
      if (!normalized) {
        setCustomUrlError(t('serverConnection.hostModeCustomUrlInvalid'))
        return
      }
      normalizedOverride = normalized
    }

    setCustomUrlError(null)
    setCreatingPair(true)
    setError(null)
    try {
      const created = await remoteSyncApi.createPairingCode(
        normalizedOverride ? { baseUrl: normalizedOverride } : undefined,
      )
      setPairing(created)
      setSelectedAddressUrl(
        normalizedOverride ?? extractUrlFromConnectUri(created.connectUri) ?? created.connectUrls[0]?.url ?? null,
      )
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
      setSelectedAddressUrl(null)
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

  const handleStartTunnel = async () => {
    if (!hostTunnel) return
    setTunnelBusy(true)
    setTunnelError(null)
    try {
      const next = await hostTunnel.start({
        mode: tunnelMode,
        ...(tunnelMode === 'named' && tunnelToken.trim() ? { tunnelToken: tunnelToken.trim() } : {}),
        keepAwake: tunnelStatus?.keepAwake ?? true,
      })
      setTunnelStatus(next)
      setTunnelError(next.error ?? null)
      if (tunnelMode === 'named') {
        setTunnelToken('')
      }
    } catch (err) {
      setTunnelError(err instanceof Error ? err.message : t('serverConnection.hostModeTunnelActionFailed'))
    } finally {
      setTunnelBusy(false)
    }
  }

  const handleStopTunnel = async () => {
    if (!hostTunnel) return
    setTunnelBusy(true)
    setTunnelError(null)
    try {
      const next = await hostTunnel.stop()
      setTunnelStatus(next)
      setTunnelError(next.error ?? null)
    } catch (err) {
      setTunnelError(err instanceof Error ? err.message : t('serverConnection.hostModeTunnelActionFailed'))
    } finally {
      setTunnelBusy(false)
    }
  }

  const handleToggleKeepAwake = async (enabled: boolean) => {
    if (!hostTunnel) return
    setKeepAwakeBusy(true)
    setTunnelError(null)
    try {
      const next = await hostTunnel.setKeepAwake(enabled)
      setTunnelStatus(next)
      setTunnelError(next.error ?? null)
    } catch (err) {
      setTunnelError(err instanceof Error ? err.message : t('serverConnection.hostModeTunnelActionFailed'))
    } finally {
      setKeepAwakeBusy(false)
    }
  }

  const tokens = status?.tokens ?? []

  const getAddressBadgeLabel = (kind: AddressOption['kind']) => {
    if (kind === 'tailscale') return t('serverConnection.hostModeNetTailscale')
    if (kind === 'lan') return t('serverConnection.hostModeNetLan')
    if (kind === 'tunnel') return t('serverConnection.hostModeNetTunnel')
    if (kind === 'custom') return t('serverConnection.hostModeNetCustom')
    return t('serverConnection.hostModeNetOther')
  }

  return (
    <SettingsSection
      title={(
        <span className="inline-flex items-center gap-1.5">
          <span>{t('serverConnection.hostModeTitle')}</span>
          <SettingsHelp
            title={t('serverConnection.helpHostModeTitle')}
            closeLabel={t('common.close')}
            entries={[
              { label: t('settings.help.label.what'), body: t('serverConnection.helpHostModeWhat') },
              { label: t('settings.help.label.when'), body: t('serverConnection.helpHostModeWhen') },
            ]}
          />
        </span>
      )}
      description={t('serverConnection.hostModeDesc')}
      action={(
        <Button
          variant="ghost"
          size="sm"
          loading={loading}
          onClick={() => void refresh()}
          icon={<RefreshCw size={13} strokeWidth={ICON_STROKE} aria-hidden="true" />}
        >
          {t('serverConnection.sidebarRefreshStatus')}
        </Button>
      )}
    >
      <SettingsGroup>
        <SettingsRow
          title={(
            <span className="inline-flex flex-wrap items-center gap-2">
              <ShieldCheck size={15} strokeWidth={ICON_STROKE} aria-hidden="true" className="shrink-0 text-[var(--color-brand)]" />
              <span>{t('serverConnection.hostModePairTitle')}</span>
              {status?.hostModeActive ? (
                <Badge tone="success" size="xs">
                  {t('serverConnection.hostModeActiveBadge')}
                </Badge>
              ) : null}
            </span>
          )}
          description={t('serverConnection.hostModePairDesc')}
        >
          <Button
            variant="primary"
            size="base"
            loading={creatingPair}
            onClick={() => void handleCreatePairing()}
            icon={<Link2 size={14} strokeWidth={ICON_STROKE} aria-hidden="true" />}
            data-testid="host-mode-generate-pair-btn"
          >
            {t('serverConnection.hostModeGeneratePairBtn')}
          </Button>
        </SettingsRow>

        <SettingsBlock className="space-y-2">
          <Input
            label={t('serverConnection.hostModeCustomUrlLabel')}
            placeholder={t('serverConnection.hostModeCustomUrlPlaceholder')}
            hint={t('serverConnection.hostModeCustomUrlHint')}
            error={customUrlError ?? undefined}
            size="md"
            mono
            value={customBaseUrl}
            onChange={(event) => {
              setCustomBaseUrl(event.target.value)
              setCustomUrlError(null)
            }}
            data-testid="host-mode-custom-url-input"
          />
        </SettingsBlock>

        {error ? (
          <SettingsBlock>
            <div className="flex items-start gap-2 rounded-[var(--radius-md)] bg-[var(--color-error-container)] px-3 py-2 text-xs leading-[1.5] text-[var(--color-on-error-container)]">
              <CircleAlert size={14} strokeWidth={ICON_STROKE} aria-hidden="true" className="mt-px shrink-0" />
              <span className="min-w-0 break-words">{error}</span>
            </div>
          </SettingsBlock>
        ) : null}

        {selectableAddresses.length > 0 ? (
          <SettingsBlock className="flex flex-col gap-2">
            <span className="text-xs font-medium text-[var(--color-text-secondary)]">
              {t('serverConnection.hostModeAddressesLabel')}
            </span>
            <div className="flex flex-wrap items-center gap-2">
              {selectableAddresses.map((entry) => {
                const selected = entry.url === effectiveSelectedUrl
                return (
                  <button
                    key={entry.url}
                    type="button"
                    aria-pressed={selected}
                    onClick={() => setSelectedAddressUrl(entry.url)}
                    className={`inline-flex items-center gap-1.5 rounded-[var(--radius-control)] border px-2.5 py-1 text-xs font-mono transition-colors ${
                      selected
                        ? 'border-[var(--color-brand)] bg-[var(--color-brand-soft)] text-[var(--color-text-primary)]'
                        : 'border-[var(--color-border)] bg-[var(--color-surface)] text-[var(--color-text-secondary)] hover:border-[var(--color-outline)]'
                    }`}
                  >
                    <Badge
                      tone={entry.kind === 'tailscale' || entry.kind === 'tunnel' ? 'brand' : 'neutral'}
                      size="xs"
                    >
                      {getAddressBadgeLabel(entry.kind)}
                    </Badge>
                    <span>{entry.url}</span>
                  </button>
                )
              })}
            </div>
          </SettingsBlock>
        ) : null}

        {pairing && activeConnectUri ? (
          <SettingsBlock>
            <div
              data-testid="host-mode-pairing-card"
              className="space-y-2.5 rounded-[var(--radius-card-inner)] border border-[var(--color-border)] bg-[var(--color-surface)] p-3.5"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-xs text-[var(--color-text-tertiary)]">
                    {t('serverConnection.hostModePairCodeLabel')}
                  </span>
                  <code
                    data-testid="host-mode-pairing-code"
                    className="rounded-[var(--radius-sm)] bg-[var(--color-surface-container)] px-2 py-0.5 font-mono text-sm font-medium text-[var(--color-text-primary)]"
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
                <code
                  data-testid="host-mode-connect-uri"
                  className="min-w-0 flex-1 break-all rounded-[var(--radius-sm)] border border-[var(--color-border)] bg-[var(--color-surface-container)] px-2.5 py-1.5 font-mono text-xs text-[var(--color-text-primary)]"
                >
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
                  displayCopiedLabel={(
                    <span className="inline-flex items-center gap-1.5 text-[var(--color-success)]">
                      <Check size={12} strokeWidth={ICON_STROKE} aria-hidden="true" />
                      {t('serverConnection.hostModeCopiedUriBtn')}
                    </span>
                  )}
                  className="v6c-raised v6c-pressable inline-flex h-8 shrink-0 items-center rounded-[var(--radius-control)] border border-[var(--color-border)] px-2.5 text-xs font-medium text-[var(--color-text-primary)] transition-colors hover:border-[var(--color-outline)]"
                />
              </div>
            </div>
          </SettingsBlock>
        ) : null}

        {hostTunnel ? (
          <SettingsBlock>
            <div className="space-y-3" data-testid="host-mode-tunnel-section">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div className="min-w-0 flex-1">
                <div className="inline-flex flex-wrap items-center gap-2 text-[13px] font-medium text-[var(--color-text-primary)]">
                  <Globe size={14} strokeWidth={ICON_STROKE} aria-hidden="true" className="shrink-0 text-[var(--color-brand)]" />
                  <span>{t('serverConnection.hostModeTunnelTitle')}</span>
                  {tunnelStatus?.running ? (
                    <Badge tone="success" size="xs">
                      {t('serverConnection.hostModeTunnelRunningBadge')}
                    </Badge>
                  ) : null}
                </div>
                <p className="mt-0.5 text-xs leading-[1.5] text-[var(--color-text-tertiary)]">
                  {t('serverConnection.hostModeTunnelDesc')}
                </p>
              </div>
              {tunnelStatus?.running ? (
                <Button
                  variant="secondary"
                  size="sm"
                  loading={tunnelBusy}
                  onClick={() => void handleStopTunnel()}
                  data-testid="host-mode-tunnel-stop-btn"
                >
                  {tunnelBusy
                    ? t('serverConnection.hostModeTunnelStopping')
                    : t('serverConnection.hostModeTunnelStopBtn')}
                </Button>
              ) : (
                <Button
                  variant="secondary"
                  size="sm"
                  loading={tunnelBusy}
                  disabled={tunnelMode === 'named' && !tunnelToken.trim()}
                  onClick={() => void handleStartTunnel()}
                  data-testid="host-mode-tunnel-start-btn"
                >
                  {tunnelBusy
                    ? t('serverConnection.hostModeTunnelStarting')
                    : t('serverConnection.hostModeTunnelStartBtn')}
                </Button>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-3">
              <SegmentedControl<HostTunnelMode>
                size="sm"
                label={t('serverConnection.hostModeTunnelModeLabel')}
                value={tunnelMode}
                onChange={setTunnelMode}
                items={[
                  { value: 'quick', label: t('serverConnection.hostModeTunnelQuick'), disabled: tunnelBusy || Boolean(tunnelStatus?.running) },
                  { value: 'named', label: t('serverConnection.hostModeTunnelNamed'), disabled: tunnelBusy || Boolean(tunnelStatus?.running) },
                ]}
              />
            </div>

            {tunnelMode === 'named' && !tunnelStatus?.running ? (
              <Input
                label={t('serverConnection.hostModeTunnelTokenLabel')}
                placeholder={t('serverConnection.hostModeTunnelTokenPlaceholder')}
                type="password"
                size="md"
                mono
                value={tunnelToken}
                onChange={(event) => setTunnelToken(event.target.value)}
                data-testid="host-mode-tunnel-token-input"
              />
            ) : null}

            {tunnelStatus?.running && tunnelStatus.publicUrl ? (
              <div className="flex flex-wrap items-center gap-2 rounded-[var(--radius-sm)] border border-[var(--color-border)] bg-[var(--color-surface)] px-2.5 py-2">
                <code
                  data-testid="host-mode-tunnel-url"
                  className="min-w-0 flex-1 break-all font-mono text-xs text-[var(--color-text-primary)]"
                >
                  {tunnelStatus.publicUrl}
                </code>
                <Button
                  variant="secondary"
                  size="xs"
                  loading={creatingPair}
                  data-testid="host-mode-tunnel-use-url-btn"
                  onClick={() => {
                    const url = tunnelStatus.publicUrl
                    if (!url) return
                    setCustomBaseUrl(url)
                    void handleCreatePairing(url)
                  }}
                >
                  {t('serverConnection.hostModeTunnelUseUrlBtn')}
                </Button>
              </div>
            ) : null}

            {tunnelError ? (
              <div
                role="alert"
                className="flex items-start gap-2 rounded-[var(--radius-md)] bg-[var(--color-error-container)] px-3 py-2 text-xs leading-[1.5] text-[var(--color-on-error-container)]"
              >
                <CircleAlert size={14} strokeWidth={ICON_STROKE} aria-hidden="true" className="mt-px shrink-0" />
                <span className="min-w-0 break-words">{tunnelError}</span>
              </div>
            ) : null}

            <Switch
              checked={Boolean(tunnelStatus?.keepAwake)}
              disabled={keepAwakeBusy || tunnelBusy}
              onChange={(checked) => void handleToggleKeepAwake(checked)}
              label={t('serverConnection.hostModeKeepAwakeLabel')}
              description={t('serverConnection.hostModeKeepAwakeDesc')}
              size="sm"
            />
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
