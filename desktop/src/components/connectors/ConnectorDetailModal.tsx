import { useEffect, useMemo, useState } from 'react'
import { Check, Copy, ExternalLink, KeyRound, Pencil, Settings, ShieldAlert, Trash2 } from 'lucide-react'
import { Badge, type Tone } from '@/components/ui/Badge'
import { Button } from '@/components/ui/Button'
import { CopyButton } from '@/components/ui/CopyButton'
import { ErrorState } from '@/components/ui/ErrorState'
import { Modal } from '@/components/ui/Modal'
import { SegmentedControl, type SegmentedItem } from '@/components/ui/SegmentedControl'
import { ConnectorToolsList } from '@/components/connectors/ConnectorToolsList'
import { UserConfigForm } from '@/components/connectors/UserConfigForm'
import {
  getEffectiveConfigFields,
  isCustomConnector,
  isPluginConnector,
  needsTrustApproval,
  primaryAction,
} from '@/components/connectors/model'
import { useTranslation, type TranslationKey } from '@/i18n'
import type {
  ConnectorAction,
  ConnectorConfiguration,
  ConnectorConfigurationValue,
  ConnectorDto,
} from '@/types/connector'

const PLATFORM_LABELS: Record<string, string> = {
  'darwin-arm64': 'macOS · Apple Silicon',
  'darwin-x64': 'macOS · Intel',
  'win32-x64': 'Windows · x64',
  'win32-arm64': 'Windows · ARM64',
}

type DetailTab = 'overview' | 'connection' | 'tools' | 'skills'

function hasConfigValue(value: ConnectorConfigurationValue | undefined): boolean {
  if (typeof value === 'string') return value.trim().length > 0
  if (typeof value === 'number') return Number.isFinite(value)
  return typeof value === 'boolean'
}

export type ConnectorDetailModalProps = {
  detail: ConnectorDto | null
  open: boolean
  mode: 'plugins' | 'skills'
  error: string | null
  localError: string | null
  pending: boolean
  starting: boolean
  configuration: ConnectorConfiguration
  invalidFields: Record<string, string>
  name: (item: ConnectorDto) => string
  nativeText: (item: ConnectorDto, field: 'name' | 'description' | 'example' | 'requirements') => string
  isTool: (item: ConnectorDto) => boolean
  statusLabel: (item: ConnectorDto) => string
  statusTone: (item: ConnectorDto) => Tone
  phaseLabel: (phase: string) => string
  onClose: () => void
  onConfigChange: (key: string, value: ConnectorConfigurationValue) => void
  onRequestAction: (item: ConnectorDto, action: ConnectorAction, fromDetail?: boolean) => void
  onDirectAction: (id: string, action: ConnectorAction) => void
  onStart: (item: ConnectorDto) => void
  onOpenUrl: (url: string) => void
  onApproveTrust: (item: ConnectorDto) => Promise<void>
  onToggleTool: (item: ConnectorDto, toolName: string, enabled: boolean) => Promise<void>
  onEditCustom?: (item: ConnectorDto) => void
  onDeleteCustom?: (item: ConnectorDto) => void
  onSavePluginOptions?: (item: ConnectorDto) => Promise<void>
  onManagePlugin?: (item: ConnectorDto) => void
}

export function ConnectorDetailModal({
  detail,
  open,
  mode,
  error,
  localError,
  pending,
  starting,
  configuration,
  invalidFields,
  name,
  nativeText,
  isTool,
  statusLabel,
  statusTone,
  phaseLabel,
  onClose,
  onConfigChange,
  onRequestAction,
  onDirectAction,
  onStart,
  onOpenUrl,
  onApproveTrust,
  onToggleTool,
  onEditCustom,
  onDeleteCustom,
  onSavePluginOptions,
  onManagePlugin,
}: ConnectorDetailModalProps) {
  const t = useTranslation()
  const [activeTab, setActiveTab] = useState<DetailTab>('overview')
  const [approving, setApproving] = useState(false)
  const [savingTools, setSavingTools] = useState(false)
  const [savingPluginOptions, setSavingPluginOptions] = useState(false)
  const [toolError, setToolError] = useState<string | null>(null)

  useEffect(() => {
    setActiveTab('overview')
    setToolError(null)
  }, [detail?.id, open])

  const toolItem = detail ? isTool(detail) : false
  const configFields = useMemo(
    () => (detail && !toolItem ? getEffectiveConfigFields(detail) : []),
    [detail, toolItem],
  )

  useEffect(() => {
    if (!toolItem && Object.keys(invalidFields).length > 0) {
      setActiveTab('connection')
    }
  }, [invalidFields, toolItem])

  const tabs = useMemo<SegmentedItem<DetailTab>[]>(() => {
    if (!detail) return []
    const items: SegmentedItem<DetailTab>[] = [
      { value: 'overview', label: t('connectors.tabs.overview') },
    ]
    if (!toolItem) {
      items.push({ value: 'connection', label: t('connectors.tabs.connection') })
      const showToolsTab = isPluginConnector(detail)
        ? (detail.tools?.length ?? 0) > 0
        : detail.transport === 'mcp' || isCustomConnector(detail) || (detail.tools?.length ?? 0) > 0
      if (showToolsTab) {
        const count = detail.tools?.length
        items.push({
          value: 'tools',
          label: count ? `${t('connectors.tabs.tools')} (${count})` : t('connectors.tabs.tools'),
        })
      }
    }
    const hasSkills = toolItem || (detail.skills?.length ?? 0) > 0 || Boolean(detail.skillMarkdown?.trim())
    if (hasSkills) {
      items.push({ value: 'skills', label: t('connectors.tabs.skills') })
    }
    return items
  }, [detail, toolItem, t])

  const actionLabel = (item: ConnectorDto, action: ReturnType<typeof primaryAction>) =>
    isTool(item) && action === 'check'
      ? t('connectors.verifySkills')
      : action === 'prepare' && item.installed
        ? t(item.updateAvailable ? 'connectors.update' : 'connectors.retry')
        : action === 'authenticate' && item.transport === 'mcp'
          ? t('connectors.connectService')
          : action
            ? t(`connectors.action.${action}` as TranslationKey)
            : t('connectors.details')

  const handleApprove = async () => {
    if (!detail) return
    setApproving(true)
    try {
      await onApproveTrust(detail)
    } finally {
      setApproving(false)
    }
  }

  const handleToggleTool = async (toolName: string, enabled: boolean) => {
    if (!detail) return
    setSavingTools(true)
    setToolError(null)
    try {
      await onToggleTool(detail, toolName, enabled)
    } catch (err) {
      setToolError(err instanceof Error ? err.message : t('connectors.tools.saveFailed'))
    } finally {
      setSavingTools(false)
    }
  }

  const handleSavePluginOptions = async (item: ConnectorDto) => {
    if (!onSavePluginOptions) return
    setSavingPluginOptions(true)
    try {
      await onSavePluginOptions(item)
    } finally {
      setSavingPluginOptions(false)
    }
  }

  const renderFooter = (item: ConnectorDto) => {
    const isPlugin = isPluginConnector(item)
    if (isPlugin) {
      const hasNewConfiguration = Object.values(configuration).some(hasConfigValue)
      const showSavePlugin = activeTab === 'connection' && configFields.length > 0 && Boolean(onSavePluginOptions)
      const showStart = item.status === 'ready' || item.status === 'configured'
      if (!onManagePlugin && !showSavePlugin && !showStart) return undefined
      return (
        <div className="flex w-full flex-wrap items-center justify-between gap-2 border-t border-[var(--color-border)] pt-3.5">
          <div className="flex flex-wrap items-center gap-1.5">
            {onManagePlugin && (
              <Button
                size="sm"
                variant="ghost"
                icon={<Settings size={13} strokeWidth={1.75} aria-hidden="true" />}
                onClick={() => onManagePlugin(item)}
              >
                {t('connectors.detail.managePlugin')}
              </Button>
            )}
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {showStart && (
              <Button
                size="sm"
                variant={showSavePlugin ? 'secondary' : 'primary'}
                disabled={starting || !item.supported}
                onClick={() => onStart(item)}
              >
                {t('connectors.start')}
              </Button>
            )}
            {showSavePlugin && onSavePluginOptions && (
              <Button
                size="sm"
                variant="primary"
                loading={savingPluginOptions}
                disabled={!hasNewConfiguration || pending}
                onClick={() => void handleSavePluginOptions(item)}
              >
                {t('settings.plugins.optionsSave')}
              </Button>
            )}
          </div>
        </div>
      )
    }

    const action = primaryAction(item)
    const canConfigure = !toolItem && item.installed && configFields.length > 0 && !item.operation && !needsTrustApproval(item)
    const hasNewConfiguration = Object.values(configuration).some(hasConfigValue)
    const showSaveAndVerify = activeTab === 'connection' && canConfigure && (action !== 'authenticate' || hasNewConfiguration)
    const showAction = Boolean(action && !(action === 'authenticate' && showSaveAndVerify && hasNewConfiguration))
    const showStart = (item.status === 'ready' || item.status === 'configured') && !needsTrustApproval(item)
    const showEdit = Boolean(item.editable && onEditCustom && !item.operation)
    const showDeactivate = Boolean(item.installed && !item.operation && item.enabled)
    const showRemove = Boolean(item.installed && !item.operation && !item.removable)
    const showDelete = Boolean(item.removable && onDeleteCustom && !item.operation)

    const hasLeft = showEdit || showDeactivate || showRemove || showDelete
    const hasRight = showAction || showSaveAndVerify || showStart || Boolean(item.operation)
    if (!hasLeft && !hasRight) return undefined

    return (
      <div className="flex w-full flex-wrap items-center justify-between gap-2 border-t border-[var(--color-border)] pt-3.5">
        <div className="flex flex-wrap items-center gap-1.5">
          {showEdit && onEditCustom && (
            <Button
              size="sm"
              variant="ghost"
              icon={<Pencil size={13} strokeWidth={1.75} aria-hidden="true" />}
              disabled={pending}
              onClick={() => onEditCustom(item)}
            >
              {t('connectors.detail.edit')}
            </Button>
          )}
          {showDeactivate && (
            <Button size="sm" variant="ghost" disabled={pending} onClick={() => onDirectAction(item.id, 'deactivate')}>
              {t('connectors.action.deactivate')}
            </Button>
          )}
          {showRemove && (
            <Button size="sm" variant="ghost" disabled={pending} onClick={() => onRequestAction(item, 'remove', true)}>
              {t('connectors.action.remove')}
            </Button>
          )}
          {showDelete && onDeleteCustom && (
            <Button
              size="sm"
              variant="danger-ghost"
              icon={<Trash2 size={13} strokeWidth={1.75} aria-hidden="true" />}
              disabled={pending}
              onClick={() => onDeleteCustom(item)}
            >
              {t('connectors.detail.delete')}
            </Button>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {item.operation && (
            <Button size="sm" variant="secondary" disabled={pending} onClick={() => onDirectAction(item.id, 'cancel')}>
              {t('common.cancel')}
            </Button>
          )}
          {showAction && action && (
            <Button
              size="sm"
              variant={!showSaveAndVerify && !showStart ? 'primary' : 'secondary'}
              aria-describedby={error || localError ? 'connector-error' : undefined}
              disabled={pending}
              onClick={() => onRequestAction(item, action, true)}
            >
              {actionLabel(item, action)}
            </Button>
          )}
          {showStart && (
            <Button
              size="sm"
              variant={showSaveAndVerify ? 'secondary' : 'primary'}
              disabled={starting || !item.supported}
              onClick={() => onStart(item)}
            >
              {t('connectors.start')}
            </Button>
          )}
          {showSaveAndVerify && (
            <Button
              size="sm"
              variant="primary"
              disabled={!hasNewConfiguration || pending || !item.supported}
              onClick={() => onRequestAction(item, 'authenticate', true)}
            >
              {t('connectors.saveAndVerify')}
            </Button>
          )}
        </div>
      </div>
    )
  }

  const detailCapabilities = (detail?.capabilities || []).filter(
    (capability) => capability !== detail?.description,
  )
  const exampleText = detail ? nativeText(detail, 'example').trim() : ''
  const trustRequired = detail ? needsTrustApproval(detail) : false
  const effectiveAuthType = detail?.authType ?? detail?.auth?.type
  const transportText = detail
    ? detail.customKind === 'http-api'
      ? 'HTTP API'
      : detail.mcpTransport
        ? detail.mcpTransport.toUpperCase()
        : toolItem
          ? t(mode === 'skills' ? 'extensions.skills' : 'connectors.toolKind')
          : detail.transport === 'mcp'
            ? 'MCP'
            : 'CLI'
    : ''

  return (
    <Modal
      open={open && !!detail}
      onClose={onClose}
      title={detail ? name(detail) : ''}
      width={640}
      footer={detail ? renderFooter(detail) : undefined}
    >
      {detail && (
        <div className="space-y-4 text-[13px] leading-5">
          {tabs.length > 1 && (
            <SegmentedControl<DetailTab>
              as="tablist"
              size="sm"
              label={t('connectors.tabs.label')}
              value={activeTab}
              onChange={setActiveTab}
              items={tabs}
            />
          )}

          {activeTab === 'overview' && (
            <div className="space-y-4">
              <p className="text-[var(--color-text-secondary)]">{nativeText(detail, 'description')}</p>

              <div className="flex flex-wrap items-center gap-2">
                <Badge tone={statusTone(detail)} pill={false}>{statusLabel(detail)}</Badge>
                <span className="text-xs text-[var(--color-text-tertiary)]">{transportText}</span>
                {isCustomConnector(detail) && (
                  <Badge variant="outline" size="xs" pill={false}>{t('connectors.source.custom')}</Badge>
                )}
                {isPluginConnector(detail) && (
                  <Badge variant="outline" size="xs" pill={false}>{t('connectors.source.plugin')}</Badge>
                )}
              </div>

              {trustRequired && (
                <div
                  role="region"
                  aria-label={t(detail.trustState === 'stale' ? 'connectors.trust.bannerStaleTitle' : 'connectors.trust.bannerTitle')}
                  className="space-y-2.5 rounded-[var(--radius-lg)] border border-[var(--color-warning)] bg-[var(--color-warning-container)] p-3.5 text-[var(--color-on-warning-container)]"
                >
                  <div className="flex items-start gap-2.5">
                    <ShieldAlert size={16} strokeWidth={1.75} className="mt-0.5 shrink-0" aria-hidden="true" />
                    <div className="min-w-0 flex-1 space-y-1.5">
                      <p className="text-[13px] font-semibold">
                        {t(detail.trustState === 'stale' ? 'connectors.trust.bannerStaleTitle' : 'connectors.trust.bannerTitle')}
                      </p>
                      <p className="text-xs leading-5">
                        {t(detail.trustState === 'stale' ? 'connectors.trust.bannerStaleDesc' : 'connectors.trust.bannerDesc')}
                      </p>
                      {(detail.endpoint || detail.httpApi?.baseUrl || detail.command) && (
                        <p
                          title={detail.endpoint || detail.httpApi?.baseUrl || [detail.command, ...(detail.args ?? [])].join(' ')}
                          className="truncate font-mono text-xs"
                        >
                          {detail.endpoint || detail.httpApi?.baseUrl || [detail.command, ...(detail.args ?? [])].join(' ')}
                        </p>
                      )}
                      {detail.configHash && (
                        <div className="flex items-center gap-1.5 rounded-[var(--radius-sm)] border border-[var(--color-border)] bg-[var(--color-surface)] px-2.5 py-1 text-[var(--color-text-secondary)]">
                          <span className="shrink-0 text-[11px] font-medium text-[var(--color-text-tertiary)]">
                            {t('connectors.trust.hashLabel')}
                          </span>
                          <code
                            title={detail.configHash}
                            className="min-w-0 flex-1 truncate font-mono text-xs text-[var(--color-text-primary)]"
                          >
                            {detail.configHash}
                          </code>
                          <CopyButton
                            text={detail.configHash}
                            label={t('common.copy')}
                            copiedLabel={t('common.copied')}
                            displayLabel={<Copy size={12} strokeWidth={1.75} aria-hidden="true" />}
                            displayCopiedLabel={<Check size={12} strokeWidth={1.75} aria-hidden="true" />}
                            className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-[var(--radius-xs)] text-[var(--color-text-secondary)] transition-colors hover:bg-[var(--color-surface-hover)] hover:text-[var(--color-text-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-border-focus)]"
                          />
                        </div>
                      )}
                    </div>
                  </div>
                  <div className="flex justify-end">
                    <Button size="sm" variant="primary" loading={approving || pending} onClick={() => void handleApprove()}>
                      {t('connectors.trust.approve')}
                    </Button>
                  </div>
                </div>
              )}

              <p className="text-xs text-[var(--color-text-tertiary)]">{nativeText(detail, 'requirements')}</p>

              {(error || localError) && (
                <div id="connector-error">
                  <ErrorState size="sm" title={t('connectors.loadFailed')} detail={localError || error} />
                </div>
              )}

              {!toolItem && configFields.length > 0 && !trustRequired && (
                <div className="flex flex-wrap items-center justify-between gap-2 rounded-[var(--radius-card-inner)] border border-[var(--color-border)] bg-[var(--color-surface-container-low)] px-3.5 py-2.5">
                  <div className="min-w-0 flex-1">
                    <p className="text-[13px] font-medium text-[var(--color-text-primary)]">
                      {t('connectors.configuration')}
                    </p>
                    <p className="mt-0.5 text-xs text-[var(--color-text-tertiary)]">
                      {t('connectors.configurationHint')}
                    </p>
                  </div>
                  <Button
                    size="xs"
                    variant="secondary"
                    icon={<KeyRound size={12} strokeWidth={1.75} aria-hidden="true" />}
                    onClick={() => setActiveTab('connection')}
                  >
                    {t('connectors.detail.configureConnection')}
                  </Button>
                </div>
              )}

              {detailCapabilities.length > 0 && (
                <div>
                  <h3 className="mb-1 font-medium">{t('connectors.capabilities')}</h3>
                  <p className="text-[var(--color-text-secondary)]">{detailCapabilities.join(' · ')}</p>
                </div>
              )}

              <dl className="grid grid-cols-[auto_1fr] items-baseline gap-x-5 gap-y-2 border-y border-[var(--color-border)] py-3 [&>dt]:text-xs [&>dt]:text-[var(--color-text-tertiary)] [&>dd]:min-w-0 [&>dd]:break-words">
                {!toolItem && (
                  <>
                    <dt>{t('connectors.account')}</dt>
                    <dd>{detail.accountLabel || t(detail.connection === 'connected' ? 'connectors.currentAccount' : 'connectors.noAccount')}</dd>
                  </>
                )}
                {(detail.endpoint || detail.httpApi?.baseUrl) && (
                  <>
                    <dt>{t('connectors.detail.endpoint')}</dt>
                    <dd className="break-all font-mono text-xs">{detail.endpoint || detail.httpApi?.baseUrl}</dd>
                  </>
                )}
                {detail.command && (
                  <>
                    <dt>{t('connectors.detail.command')}</dt>
                    <dd className="break-all font-mono text-xs">
                      {[detail.command, ...(detail.args ?? [])].join(' ')}
                    </dd>
                  </>
                )}
                <dt>{t('connectors.platforms')}</dt>
                <dd>{detail.platforms.map((platform) => PLATFORM_LABELS[platform] || platform).join(', ')}</dd>
                <dt>{t('connectors.source')}</dt>
                <dd className="flex flex-wrap items-center gap-1.5">
                  <span>
                    {isCustomConnector(detail)
                      ? t('connectors.source.custom')
                      : isPluginConnector(detail)
                        ? detail.packageName || t('connectors.source.plugin')
                        : detail.transport === 'mcp'
                          ? t('connectors.officialMcp')
                          : detail.packageName}
                  </span>
                  {detail.homepage && (
                    <Button size="xs" variant="ghost" onClick={() => onOpenUrl(detail.homepage)}>
                      {t('connectors.homepage')}
                    </Button>
                  )}
                </dd>
                <dt>{t('connectors.version')}</dt>
                <dd>
                  {detail.installedVersion || detail.version}
                  {detail.updateAvailable && <p>{t('connectors.updateAvailable')}: {detail.version}</p>}
                </dd>
                <dt>{t('connectors.skills')}</dt>
                <dd>{name(detail)} · {detail.pluginId}</dd>
              </dl>

              <p className="text-xs text-[var(--color-text-tertiary)]">
                {t(toolItem ? 'connectors.skillsRuntimeInfo' : detail.credentialMode === 'shared' ? 'connectors.shared' : 'connectors.isolated')}
              </p>

              {!toolItem && detail.status === 'configured' && <p>{t('connectors.localVerification')}</p>}

              {exampleText && (
                <div>
                  <h3 className="mb-1 font-medium">{t('connectors.example')}</h3>
                  <p className="text-[var(--color-text-secondary)]">{exampleText}</p>
                </div>
              )}

              {detail.error && (
                <ErrorState
                  size="sm"
                  title={detail.failedPhase ? `${t('connectors.phase.failed')}: ${phaseLabel(detail.failedPhase)}` : t('connectors.status.error')}
                  detail={detail.error}
                />
              )}

              {detail.operation && (
                <div role="status" className="space-y-2 border-t border-[var(--color-border)] pt-3">
                  <p>{phaseLabel(detail.operation.phase)}</p>
                  {!toolItem && detail.operation.authUrl && (
                    <Button size="sm" variant="secondary" onClick={() => onOpenUrl(detail.operation!.authUrl!)}>
                      {t('connectors.authorize')}
                    </Button>
                  )}
                </div>
              )}
            </div>
          )}

          {activeTab === 'connection' && !toolItem && (
            <div className="space-y-4">
              {(error || localError) && (
                <div id="connector-error">
                  <ErrorState size="sm" title={t('connectors.loadFailed')} detail={localError || error} />
                </div>
              )}

              <dl className="grid grid-cols-[auto_1fr] items-baseline gap-x-5 gap-y-2 rounded-[var(--radius-lg)] border border-[var(--color-border)] bg-[var(--color-surface-container-low)] p-3.5 [&>dt]:text-xs [&>dt]:text-[var(--color-text-tertiary)] [&>dd]:min-w-0 [&>dd]:break-words">
                <dt>{t('connectors.detail.transport')}</dt>
                <dd>{transportText}</dd>
                {(detail.endpoint || detail.httpApi?.baseUrl) && (
                  <>
                    <dt>{t('connectors.detail.endpoint')}</dt>
                    <dd className="break-all font-mono text-xs">{detail.endpoint || detail.httpApi?.baseUrl}</dd>
                  </>
                )}
                {detail.command && (
                  <>
                    <dt>{t('connectors.detail.command')}</dt>
                    <dd className="break-all font-mono text-xs">{[detail.command, ...(detail.args ?? [])].join(' ')}</dd>
                  </>
                )}
                {effectiveAuthType && (
                  <>
                    <dt>{t('connectors.detail.authMode')}</dt>
                    <dd>{t(`connectors.detail.authType.${effectiveAuthType}` as TranslationKey)}</dd>
                  </>
                )}
              </dl>

              {detail.httpApi?.endpoints && detail.httpApi.endpoints.length > 0 && (
                <div className="space-y-2">
                  <h3 className="text-xs font-semibold text-[var(--color-text-secondary)]">
                    {t('connectors.detail.httpApiEndpoints')}
                  </h3>
                  <div className="divide-y divide-[var(--color-border)] overflow-hidden rounded-[var(--radius-card-inner)] border border-[var(--color-border)]">
                    {detail.httpApi.endpoints.map((ep) => (
                      <div key={ep.name} className="flex items-start justify-between gap-3 px-3 py-2">
                        <div className="min-w-0 flex-1">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <Badge variant="outline" size="xs" mono pill={false}>{ep.method}</Badge>
                            <span className="break-all font-mono text-xs text-[var(--color-text-primary)]">{ep.path}</span>
                          </div>
                          {ep.description && (
                            <p className="mt-0.5 text-xs text-[var(--color-text-secondary)]">{ep.description}</p>
                          )}
                        </div>
                        <span className="shrink-0 font-mono text-[11px] text-[var(--color-text-tertiary)]">{ep.name}</span>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {configFields.length > 0 ? (
                <div className="space-y-3 rounded-[var(--radius-lg)] border border-[var(--color-border)] bg-[var(--color-surface-container-low)] p-3.5">
                  <div>
                    <p className="text-[13px] font-medium text-[var(--color-text-primary)]">{t('connectors.configuration')}</p>
                    <p className="mt-0.5 text-xs text-[var(--color-text-tertiary)]">{t('connectors.configurationHint')}</p>
                  </div>
                  <UserConfigForm
                    fields={configFields}
                    values={configuration}
                    configuredSecretKeys={detail.configuredSecretKeys}
                    invalidFields={invalidFields}
                    disabled={pending}
                    onChange={onConfigChange}
                  />
                </div>
              ) : (
                <p className="text-xs text-[var(--color-text-tertiary)]">
                  {t('connectors.detail.noConnectionSettings')}
                </p>
              )}

              <div className="flex flex-wrap items-center gap-2">
                {detail.installed && !isPluginConnector(detail) && (effectiveAuthType === 'oauth' || (!configFields.length && detail.transport === 'mcp')) && (
                  <Button
                    size="sm"
                    variant="primary"
                    icon={<KeyRound size={14} strokeWidth={1.75} aria-hidden="true" />}
                    disabled={pending || trustRequired || !detail.supported}
                    onClick={() => onRequestAction(detail, 'authenticate', true)}
                  >
                    {t('connectors.detail.oauthAuthorize')}
                  </Button>
                )}
                {detail.installed && !isPluginConnector(detail) && !trustRequired && (
                  <Button
                    size="sm"
                    variant="secondary"
                    disabled={pending || !detail.supported}
                    onClick={() => onRequestAction(detail, 'check', true)}
                  >
                    {t('connectors.detail.testConnection')}
                  </Button>
                )}
                {isPluginConnector(detail) && onManagePlugin && (
                  <Button
                    size="sm"
                    variant="secondary"
                    icon={<Settings size={14} strokeWidth={1.75} aria-hidden="true" />}
                    onClick={() => onManagePlugin(detail)}
                  >
                    {t('connectors.detail.managePlugin')}
                  </Button>
                )}
              </div>

              {detail.operation && (
                <div role="status" className="flex flex-wrap items-center justify-between gap-2 rounded-[var(--radius-card-inner)] border border-[var(--color-border)] bg-[var(--color-surface-container)] px-3 py-2.5">
                  <span className="text-xs text-[var(--color-text-secondary)]">
                    {detail.operation.authUrl ? t('connectors.detail.oauthPending') : phaseLabel(detail.operation.phase)}
                  </span>
                  {detail.operation.authUrl && (
                    <Button
                      size="xs"
                      variant="secondary"
                      icon={<ExternalLink size={12} strokeWidth={1.75} aria-hidden="true" />}
                      onClick={() => onOpenUrl(detail.operation!.authUrl!)}
                    >
                      {t('connectors.detail.openAuthPage')}
                    </Button>
                  )}
                </div>
              )}
            </div>
          )}

          {activeTab === 'tools' && !toolItem && (
            <div className="space-y-3">
              {toolError && <ErrorState size="sm" title={toolError} />}
              <ConnectorToolsList
                tools={detail.tools ?? []}
                disabled={pending || trustRequired || isPluginConnector(detail)}
                saving={savingTools}
                onToggle={(toolName, enabled) => void handleToggleTool(toolName, enabled)}
                onRefresh={detail.installed && !isPluginConnector(detail) && !trustRequired ? () => onRequestAction(detail, 'check', true) : undefined}
                refreshing={Boolean(detail.operation)}
              />
            </div>
          )}

          {activeTab === 'skills' && (
            <div className="space-y-4">
              {detail.skills && detail.skills.length > 0 && (
                <div className="space-y-2">
                  <h3 className="text-xs font-semibold text-[var(--color-text-secondary)]">
                    {t('connectors.skillsTab.bundled')}
                  </h3>
                  <div className="divide-y divide-[var(--color-border)] overflow-hidden rounded-[var(--radius-card-inner)] border border-[var(--color-border)]">
                    {detail.skills.map((skill) => (
                      <div key={skill.name} className="px-3 py-2.5">
                        <p className="font-mono text-xs text-[var(--color-text-primary)]">{skill.name}</p>
                        {skill.description && (
                          <p className="mt-0.5 text-xs text-[var(--color-text-secondary)]">{skill.description}</p>
                        )}
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {detail.skillMarkdown?.trim() && (
                <div className="space-y-2">
                  <h3 className="text-xs font-semibold text-[var(--color-text-secondary)]">
                    {t('connectors.skillsTab.instructions')}
                  </h3>
                  <pre className="max-h-72 overflow-auto whitespace-pre-wrap break-words rounded-[var(--radius-card-inner)] border border-[var(--color-border)] bg-[var(--color-surface-container)] p-3 font-mono text-xs leading-5 text-[var(--color-text-secondary)]">
                    {detail.skillMarkdown}
                  </pre>
                </div>
              )}

              {!detail.skills?.length && !detail.skillMarkdown?.trim() && (
                <p className="text-xs text-[var(--color-text-tertiary)]">
                  {t('connectors.skillsTab.empty')}
                </p>
              )}
            </div>
          )}
        </div>
      )}
    </Modal>
  )
}
