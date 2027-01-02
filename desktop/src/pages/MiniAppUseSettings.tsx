import { useCallback, useEffect, useState, type ReactNode } from 'react'
import { BookOpen, CircleAlert, Info, QrCode, RefreshCw, TriangleAlert } from 'lucide-react'

import {
  miniAppUseApi,
  type MiniAppUseConfigPatch,
  type MiniAppUseStatus,
  type MiniAppTargetInfo,
} from '@/api/miniappUse'
import {
  SettingsBlock,
  SettingsGroup,
  SettingsPageHeader,
  SettingsRow,
  SettingsSection,
  SettingsSwitchRow,
} from '@/components/settings/SettingsSection'
import { Badge, type Tone } from '@/components/ui/Badge'
import { Button } from '@/components/ui/Button'
import { CopyButton } from '@/components/ui/CopyButton'
import { ErrorState } from '@/components/ui/ErrorState'
import { LoadingState } from '@/components/ui/LoadingState'
import { useSettingsStore } from '@/stores/settingsStore'
import { useTranslation } from '@/i18n'
import { getDocsUrl, openExternalHttpUrl } from '@/lib/docsLinks'

type LoadState = 'loading' | 'ready' | 'error'

const NOTICE_CLASSES: Record<'info' | 'warning' | 'danger', string> = {
  info: 'bg-[var(--color-info-container)] text-[var(--color-on-info-container)]',
  warning: 'bg-[var(--color-warning-container)] text-[var(--color-on-warning-container)]',
  danger: 'bg-[var(--color-error-container)] text-[var(--color-on-error-container)]',
}

function Notice({
  tone,
  children,
}: {
  tone: 'info' | 'warning' | 'danger'
  children: ReactNode
}) {
  const Icon = tone === 'info' ? Info : tone === 'warning' ? TriangleAlert : CircleAlert
  return (
    <div
      className={`flex items-start gap-2 rounded-[var(--radius-card-inner)] px-3 py-2 text-xs leading-[1.5] ${NOTICE_CLASSES[tone]}`}
    >
      <Icon size={14} strokeWidth={1.75} aria-hidden="true" className="mt-px shrink-0" />
      <div className="min-w-0 flex-1">{children}</div>
    </div>
  )
}

function sourceTone(source: MiniAppTargetInfo['source']): Tone {
  if (source === 'live') return 'success'
  if (source === 'log') return 'warning'
  return 'neutral'
}

function buildCommand(status: MiniAppUseStatus): string {
  return [
    'wmpfdebugger',
    `--cdp-port ${status.config.cdpPort}`,
    `--plugin "${status.paths.bridgePluginPath}"`,
    `--cc-haha-bridge-registry "${status.paths.registryPath}"`,
  ].join(' ')
}

export function MiniAppUseSettings() {
  const t = useTranslation()
  const locale = useSettingsStore((state) => state.locale)
  const [status, setStatus] = useState<MiniAppUseStatus | null>(null)
  const [loadState, setLoadState] = useState<LoadState>('loading')
  const [saving, setSaving] = useState(false)
  const [saveError, setSaveError] = useState<string | null>(null)
  const [disconnecting, setDisconnecting] = useState(false)

  const fetchStatus = useCallback(async () => {
    setLoadState('loading')
    try {
      setStatus(await miniAppUseApi.getStatus())
      setLoadState('ready')
    } catch {
      setLoadState('error')
    }
  }, [])

  useEffect(() => {
    void fetchStatus()
  }, [fetchStatus])

  const patchConfig = async (patch: MiniAppUseConfigPatch): Promise<boolean> => {
    setSaving(true)
    setSaveError(null)
    try {
      const saved = await miniAppUseApi.updateConfig(patch)
      setStatus((previous) =>
        previous
          ? { ...previous, enabled: saved.enabled, config: { ...previous.config, ...saved } }
          : previous,
      )
      await fetchStatus()
      return true
    } catch {
      setSaveError(t('settings.miniappUse.saveFailed'))
      return false
    } finally {
      setSaving(false)
    }
  }

  const handleToggle = (enabled: boolean) => {
    void patchConfig({ enabled })
  }

  const handleDisconnect = async () => {
    setDisconnecting(true)
    try {
      await miniAppUseApi.disconnect()
      await fetchStatus()
    } catch {
      setSaveError(t('settings.miniappUse.saveFailed'))
    } finally {
      setDisconnecting(false)
    }
  }

  const enabled = status?.config.enabled ?? false
  const command = status ? buildCommand(status) : ''
  const miniApps = status?.miniapps ?? []
  const launcher = status?.launcher
  const bridgeReady = status?.paths.bridgePluginExists ?? false
  const docsUrl = getDocsUrl('/desktop/miniapp-use', locale)

  return (
    <div data-testid="miniapp-use-settings">
      <SettingsPageHeader
        title={t('settings.miniappUse.title')}
        description={t('settings.miniappUse.description')}
        action={
          <Button
            variant="ghost"
            size="sm"
            onClick={() => {
              void fetchStatus()
            }}
          >
            <RefreshCw size={14} strokeWidth={1.75} aria-hidden="true" />
            {t('settings.miniappUse.refresh')}
          </Button>
        }
      />

      {loadState === 'loading' && !status ? (
        <LoadingState label={t('settings.miniappUse.loading')} />
      ) : loadState === 'error' && !status ? (
        <ErrorState
          title={t('settings.miniappUse.loadFailed')}
          onRetry={() => {
            void fetchStatus()
          }}
          retryLabel={t('settings.miniappUse.retry')}
        />
      ) : status ? (
        <>
          <SettingsSection title={t('settings.miniappUse.setup.title')}>
            <SettingsGroup>
              <SettingsSwitchRow
                title={t('settings.miniappUse.enable.title')}
                description={t('settings.miniappUse.enable.description')}
                checked={enabled}
                onChange={handleToggle}
                disabled={saving}
              />
              <SettingsBlock>
                <Notice tone={enabled ? 'warning' : 'info'}>
                  {t('settings.miniappUse.warning')}
                </Notice>
              </SettingsBlock>
              <SettingsRow
                title={t('settings.miniappUse.debuggerPort')}
                description={t('settings.miniappUse.debuggerPortDescription')}
              >
                <span className="font-mono text-[13px] text-[var(--color-text-secondary)]">
                  {status.config.cdpPort}
                </span>
              </SettingsRow>
              <SettingsRow
                title={t('settings.miniappUse.bridgePlugin')}
                description={status.paths.bridgePluginPath}
              >
                <Badge tone={bridgeReady ? 'success' : 'warning'}>
                  {bridgeReady
                    ? t('settings.miniappUse.bridgeExists')
                    : t('settings.miniappUse.bridgeMissing')}
                </Badge>
              </SettingsRow>
              <SettingsRow
                title={t('settings.miniappUse.launcher')}
                description={
                  launcher?.configured
                    ? t('settings.miniappUse.launcherConfigured')
                    : t('settings.miniappUse.launcherNotConfigured')
                }
              >
                <Badge tone={launcher?.running ? 'success' : 'neutral'}>
                  {t(`settings.miniappUse.launcherState.${launcher?.status ?? 'stopped'}`)}
                </Badge>
              </SettingsRow>
              {launcher?.error ? (
                <SettingsBlock>
                  <Notice tone="danger">{launcher.error}</Notice>
                </SettingsBlock>
              ) : null}
            </SettingsGroup>
          </SettingsSection>

          {enabled ? (
            <SettingsSection
              title={t('settings.miniappUse.miniapps.title')}
              action={
                miniApps.length > 0 ? (
                  <Button
                    variant="secondary"
                    size="sm"
                    loading={disconnecting}
                    onClick={() => {
                      void handleDisconnect()
                    }}
                  >
                    {t('settings.miniappUse.disconnectAll')}
                  </Button>
                ) : null
              }
            >
              <SettingsGroup>
                {status.registry.stale ? (
                  <SettingsBlock>
                    <Notice tone="warning">
                      {t('settings.miniappUse.registryStale')}
                    </Notice>
                  </SettingsBlock>
                ) : null}
                {miniApps.length === 0 ? (
                  <SettingsBlock>
                    <div className="flex items-start gap-2">
                      <QrCode
                        size={16}
                        strokeWidth={1.75}
                        aria-hidden="true"
                        className="mt-0.5 shrink-0 text-[var(--color-text-tertiary)]"
                      />
                      <div className="min-w-0 flex-1">
                        <div className="text-[13px] font-medium text-[var(--color-text-primary)]">
                          {t('settings.miniappUse.emptyTitle')}
                        </div>
                        <p className="mt-0.5 text-xs leading-[1.5] text-[var(--color-text-tertiary)]">
                          {t('settings.miniappUse.emptyDescription')}
                        </p>
                        <div className="mt-2 flex flex-wrap items-center gap-2">
                          <code className="min-w-0 break-all rounded-[var(--radius-sm)] bg-[var(--color-surface-container)] px-2 py-1 font-mono text-[11px] leading-[1.5] text-[var(--color-text-secondary)]">
                            {command}
                          </code>
                          <CopyButton
                            text={command}
                            label={t('settings.miniappUse.copyCommand')}
                            copiedLabel={t('settings.miniappUse.copied')}
                          />
                        </div>
                      </div>
                    </div>
                  </SettingsBlock>
                ) : (
                  miniApps.map((miniApp) => (
                    <SettingsRow
                      key={miniApp.key}
                      title={miniApp.title || miniApp.key}
                      description={
                        <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
                          <span className="font-mono text-[11px]">{miniApp.key}</span>
                          {miniApp.url ? <span className="break-all">{miniApp.url}</span> : null}
                        </span>
                      }
                    >
                      <Badge tone={miniApp.connected ? 'success' : sourceTone(miniApp.source)}>
                        {miniApp.connected
                          ? t('settings.miniappUse.connected')
                          : t(`settings.miniappUse.source.${miniApp.source}`)}
                      </Badge>
                    </SettingsRow>
                  ))
                )}
              </SettingsGroup>
              <div className="mt-2 flex flex-wrap items-center justify-between gap-2 px-0.5">
                <span className="break-all font-mono text-[11px] text-[var(--color-text-tertiary)]">
                  {status.paths.registryPath}
                </span>
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() => {
                    void openExternalHttpUrl(docsUrl)
                  }}
                >
                  <BookOpen size={14} strokeWidth={1.75} aria-hidden="true" />
                  {t('settings.miniappUse.openDocs')}
                </Button>
              </div>
            </SettingsSection>
          ) : null}

          {saveError ? (
            <div className="mt-3">
              <Notice tone="danger">{saveError}</Notice>
            </div>
          ) : null}
        </>
      ) : null}
    </div>
  )
}