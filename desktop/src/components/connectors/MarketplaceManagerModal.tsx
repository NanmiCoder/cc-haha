import { useCallback, useEffect, useState } from 'react'
import { Download, Plus, RefreshCw, Store, Trash2 } from 'lucide-react'
import { pluginsApi } from '@/api/plugins'
import { Badge } from '@/components/ui/Badge'
import { Button } from '@/components/ui/Button'
import { ConfirmDialog } from '@/components/ui/ConfirmDialog'
import { EmptyState } from '@/components/ui/EmptyState'
import { ErrorState } from '@/components/ui/ErrorState'
import { IconButton } from '@/components/ui/IconButton'
import { Input } from '@/components/ui/Input'
import { LoadingState } from '@/components/ui/LoadingState'
import { Modal } from '@/components/ui/Modal'
import { SegmentedControl } from '@/components/ui/SegmentedControl'
import { useTranslation } from '@/i18n'
import { useConnectorStore } from '@/stores/connectorStore'
import { usePluginStore } from '@/stores/pluginStore'
import { useSessionStore } from '@/stores/sessionStore'
import { useUIStore } from '@/stores/uiStore'
import type { PluginMarketplaceSummary, PluginScope } from '@/types/plugin'

export type MarketplaceManagerModalProps = {
  open: boolean
  onClose: () => void
  onChanged?: () => void
}

export function MarketplaceManagerModal({
  open,
  onClose,
  onChanged,
}: MarketplaceManagerModalProps) {
  const t = useTranslation()
  const addToast = useUIStore((s) => s.addToast)
  const sessions = useSessionStore((s) => s.sessions)
  const activeSessionId = useSessionStore((s) => s.activeSessionId)
  const currentWorkDir = sessions.find((session) => session.id === activeSessionId)?.workDir || undefined

  const [marketplaces, setMarketplaces] = useState<PluginMarketplaceSummary[]>([])
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [source, setSource] = useState('')
  const [adding, setAdding] = useState(false)
  const [busyName, setBusyName] = useState<string | null>(null)
  const [confirmRemove, setConfirmRemove] = useState<string | null>(null)

  const [installSpec, setInstallSpec] = useState('')
  const [installScope, setInstallScope] = useState<Extract<PluginScope, 'user' | 'project' | 'local'>>('user')
  const [installing, setInstalling] = useState(false)

  const loadMarketplaces = useCallback(async () => {
    setLoading(true)
    setError(null)
    try {
      const response = await pluginsApi.listMarketplaces(currentWorkDir)
      setMarketplaces(response.marketplaces)
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setLoading(false)
    }
  }, [currentWorkDir])

  useEffect(() => {
    if (!open) return
    void loadMarketplaces()
  }, [open, loadMarketplaces])

  const notifyRefresh = async () => {
    await Promise.allSettled([
      loadMarketplaces(),
      usePluginStore.getState().fetchPlugins(currentWorkDir),
      useConnectorStore.getState().refresh(),
    ])
    onChanged?.()
  }

  const handleAddMarketplace = async () => {
    const trimmedSource = source.trim()
    if (!trimmedSource) return
    setAdding(true)
    setError(null)
    try {
      await pluginsApi.addMarketplace({
        source: trimmedSource,
      })
      setSource('')
      addToast({ type: 'success', message: t('connectors.marketplaces.addedToast') })
      await notifyRefresh()
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setAdding(false)
    }
  }

  const handleUpdateMarketplace = async (marketplaceName: string) => {
    setBusyName(marketplaceName)
    setError(null)
    try {
      await pluginsApi.updateMarketplace(marketplaceName)
      addToast({ type: 'success', message: t('connectors.marketplaces.updatedToast', { name: marketplaceName }) })
      await notifyRefresh()
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setBusyName(null)
    }
  }

  const handleRemoveMarketplace = async (marketplaceName: string) => {
    setBusyName(marketplaceName)
    setError(null)
    try {
      await pluginsApi.removeMarketplace(marketplaceName)
      setConfirmRemove(null)
      addToast({ type: 'success', message: t('connectors.marketplaces.removedToast', { name: marketplaceName }) })
      await notifyRefresh()
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setBusyName(null)
    }
  }

  const handleInstallPlugin = async () => {
    const spec = installSpec.trim()
    if (!spec) return
    setInstalling(true)
    setError(null)
    try {
      await pluginsApi.installPlugin({
        spec,
        scope: installScope,
        ...(installScope !== 'user' && currentWorkDir ? { cwd: currentWorkDir } : {}),
      })
      setInstallSpec('')
      addToast({ type: 'success', message: t('connectors.marketplaces.installedToast', { spec }) })
      await notifyRefresh()
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setInstalling(false)
    }
  }

  return (
    <>
      <Modal
        open={open && confirmRemove === null}
        onClose={onClose}
        title={t('connectors.marketplaces.title')}
        width={640}
      >
        <div className="space-y-5 text-[13px] leading-5">
          {error && <ErrorState size="sm" title={error} />}

          <section className="space-y-2.5">
            <div className="flex items-center justify-between gap-2">
              <h3 className="text-[13px] font-semibold text-[var(--color-text-primary)]">
                {t('connectors.marketplaces.configuredTitle')}
              </h3>
              <Button
                size="xs"
                variant="ghost"
                icon={<RefreshCw size={12} strokeWidth={1.75} aria-hidden="true" />}
                onClick={() => void loadMarketplaces()}
                disabled={loading}
              >
                {t('settings.plugins.refresh')}
              </Button>
            </div>

            {loading && marketplaces.length === 0 ? (
              <LoadingState label={t('common.loading')} size="sm" />
            ) : marketplaces.length === 0 ? (
              <EmptyState
                variant="plain"
                size="sm"
                icon={<Store size={18} strokeWidth={1.75} aria-hidden="true" />}
                title={t('connectors.marketplaces.empty')}
                description={t('connectors.marketplaces.emptyHint')}
              />
            ) : (
              <div className="divide-y divide-[var(--color-border)] overflow-hidden rounded-[var(--radius-lg)] border border-[var(--color-border)] bg-[var(--color-surface)]">
                {marketplaces.map((marketplace) => {
                  const isBusy = busyName === marketplace.name
                  const isManagedMarketplace = marketplace.name === 'haha-connectors' || marketplace.name === 'haha-custom'
                  return (
                    <div key={marketplace.name} className="flex items-start justify-between gap-3 px-3 py-2.5">
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="text-[13px] font-medium text-[var(--color-text-primary)]">
                            {marketplace.name}
                          </span>
                          <Badge tone={marketplace.autoUpdate ? 'success' : 'neutral'} size="xs" pill={false}>
                            {marketplace.autoUpdate
                              ? t('settings.plugins.marketplaceAutoUpdateOn')
                              : t('settings.plugins.marketplaceAutoUpdateOff')}
                          </Badge>
                          <Badge variant="outline" size="xs" pill={false}>
                            {t('settings.plugins.marketplaceInstalledCount', { count: String(marketplace.installedCount) })}
                          </Badge>
                        </div>
                        <p className="mt-0.5 break-all font-mono text-[11px] text-[var(--color-text-secondary)]">
                          {marketplace.source}
                        </p>
                      </div>
                      <div className="flex shrink-0 items-center gap-1">
                        <IconButton
                          size="sm"
                          tone="muted"
                          label={t('connectors.marketplaces.updateAction')}
                          icon={<RefreshCw size={14} strokeWidth={1.75} aria-hidden="true" />}
                          disabled={isBusy}
                          onClick={() => void handleUpdateMarketplace(marketplace.name)}
                        />
                        {!isManagedMarketplace && (
                          <IconButton
                            size="sm"
                            tone="muted"
                            hoverTone="danger"
                            label={t('connectors.marketplaces.removeAction')}
                            icon={<Trash2 size={14} strokeWidth={1.75} aria-hidden="true" />}
                            disabled={isBusy}
                            onClick={() => setConfirmRemove(marketplace.name)}
                          />
                        )}
                      </div>
                    </div>
                  )
                })}
              </div>
            )}
          </section>

          <section className="space-y-3 rounded-[var(--radius-lg)] border border-[var(--color-border)] bg-[var(--color-surface-container-low)] p-4">
            <h3 className="text-[13px] font-semibold text-[var(--color-text-primary)]">
              {t('connectors.marketplaces.addTitle')}
            </h3>
            <Input
              size="md"
              label={t('connectors.marketplaces.sourceLabel')}
              placeholder={t('connectors.marketplaces.sourcePlaceholder')}
              value={source}
              onChange={(event) => setSource(event.target.value)}
              disabled={adding}
            />
            <div className="flex justify-end">
              <Button
                size="sm"
                variant="secondary"
                icon={<Plus size={14} strokeWidth={1.75} aria-hidden="true" />}
                loading={adding}
                disabled={!source.trim()}
                onClick={() => void handleAddMarketplace()}
              >
                {t('connectors.marketplaces.addAction')}
              </Button>
            </div>
          </section>

          <section className="space-y-3 rounded-[var(--radius-lg)] border border-[var(--color-border)] bg-[var(--color-surface-container-low)] p-4">
            <h3 className="text-[13px] font-semibold text-[var(--color-text-primary)]">
              {t('connectors.marketplaces.installTitle')}
            </h3>
            <div className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-end">
              <Input
                size="md"
                label={t('connectors.marketplaces.installSpecLabel')}
                placeholder={t('connectors.marketplaces.installSpecPlaceholder')}
                mono
                value={installSpec}
                onChange={(event) => setInstallSpec(event.target.value)}
                disabled={installing}
              />
              <div className="flex flex-col gap-1">
                <span className="text-sm font-medium text-[var(--color-text-primary)]">
                  {t('connectors.marketplaces.installScopeLabel')}
                </span>
                <SegmentedControl<Extract<PluginScope, 'user' | 'project' | 'local'>>
                  size="md"
                  label={t('connectors.marketplaces.installScopeLabel')}
                  value={installScope}
                  onChange={setInstallScope}
                  items={[
                    { value: 'user', label: t('settings.plugins.scope.user'), disabled: installing },
                    { value: 'project', label: t('settings.plugins.scope.project'), disabled: installing },
                    { value: 'local', label: t('settings.plugins.scope.local'), disabled: installing },
                  ]}
                />
              </div>
            </div>
            <div className="flex justify-end">
              <Button
                size="sm"
                variant="primary"
                icon={<Download size={14} strokeWidth={1.75} aria-hidden="true" />}
                loading={installing}
                disabled={!installSpec.trim()}
                onClick={() => void handleInstallPlugin()}
              >
                {t('connectors.marketplaces.installAction')}
              </Button>
            </div>
          </section>
        </div>
      </Modal>

      <ConfirmDialog
        open={confirmRemove !== null}
        onClose={() => setConfirmRemove(null)}
        title={t('connectors.marketplaces.removeAction')}
        body={confirmRemove ? t('connectors.marketplaces.removeConfirm', { name: confirmRemove }) : ''}
        confirmLabel={t('connectors.marketplaces.removeAction')}
        cancelLabel={t('common.cancel')}
        confirmVariant="danger"
        loading={busyName === confirmRemove}
        onConfirm={() => {
          if (confirmRemove) void handleRemoveMarketplace(confirmRemove)
        }}
      />
    </>
  )
}
