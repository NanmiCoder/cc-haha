import { useEffect, useMemo, useState } from 'react'
import { Check, Copy, ExternalLink, KeyRound, Pencil, RefreshCw, Settings, ShieldAlert, Trash2 } from 'lucide-react'
import { Badge, type Tone } from '@/components/ui/Badge'
import { Button } from '@/components/ui/Button'
import { CopyButton } from '@/components/ui/CopyButton'
import { ErrorState } from '@/components/ui/ErrorState'
import { Modal } from '@/components/ui/Modal'
import { SegmentedControl, type SegmentedItem } from '@/components/ui/SegmentedControl'
import { ConnectorToolsList } from '@/components/connectors/ConnectorToolsList'
import { UserConfigForm } from '@/components/connectors/UserConfigForm'
import {
  getEffectiveAuthMode,
  getEffectiveConfigFields,
  getEffectiveEndpoint,
  hasStoredCredentials,
  isCliConnector,
  isCustomConnector,
  isPluginConnector,
  needsTrustApproval,
  primaryAction,
  safeConnectorUrl,
} from '@/components/connectors/model'
import { useTranslation, type TranslationKey } from '@/i18n'
import type {
  ConnectorAction,
  ConnectorConfiguration,
  ConnectorConfigurationValue,
  ConnectorDto,
  ConnectorPluginMcpServer,
  RemoteConnectorAuthMode,
} from '@/types/connector'

const PLATFORM_LABELS: Record<string, string> = {
  'darwin-arm64': 'macOS · Apple Silicon',
  'darwin-x64': 'macOS · Intel',
  'win32-x64': 'Windows · x64',
  'win32-arm64': 'Windows · ARM64',
}

const LEGACY_GENERIC_SETUP_ERROR = 'Connector setup failed. Retry or check the connection.'

type DetailTab = 'overview' | 'connection' | 'tools' | 'skills'

function hasConfigValue(value: ConnectorConfigurationValue | undefined): boolean {
  if (typeof value === 'string') return value.trim().length > 0
  if (typeof value === 'number') return Number.isFinite(value)
  return typeof value === 'boolean'
}

export type PluginMcpRuntimeState = {
  status?: 'connected' | 'needs-auth' | 'failed' | 'disabled' | 'checking' | 'pending' | 'unknown'
  loading?: boolean
  authorizing?: boolean
  authUrl?: string
  error?: string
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
  selectedAuthMode?: RemoteConnectorAuthMode
  onAuthModeChange?: (mode: RemoteConnectorAuthMode) => void
  name: (item: ConnectorDto) => string
  nativeText: (item: ConnectorDto, field: 'name' | 'description' | 'example' | 'requirements' | 'credentialHint') => string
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
  onTogglePlugin?: (item: ConnectorDto, enabled: boolean) => Promise<void>
  onUninstallPlugin?: (item: ConnectorDto) => void
  pluginPending?: boolean
  pluginMcpStates?: Record<string, PluginMcpRuntimeState>
  onAuthorizePluginMcp?: (item: ConnectorDto, server: ConnectorPluginMcpServer) => void
  onReconnectPluginMcp?: (item: ConnectorDto, server: ConnectorPluginMcpServer) => void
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
  selectedAuthMode,
  onAuthModeChange,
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
  onTogglePlugin,
  onUninstallPlugin,
  pluginPending = false,
  pluginMcpStates,
  onAuthorizePluginMcp,
  onReconnectPluginMcp,
}: ConnectorDetailModalProps) {
  const t = useTranslation()
  const [activeTab, setActiveTab] = useState<DetailTab>('overview')
  const [localAuthMode, setLocalAuthMode] = useState<RemoteConnectorAuthMode | undefined>(undefined)
  const [approving, setApproving] = useState(false)
  const [savingTools, setSavingTools] = useState(false)
  const [savingPluginOptions, setSavingPluginOptions] = useState(false)
  const [toolError, setToolError] = useState<string | null>(null)

  useEffect(() => {
    setActiveTab('overview')
    setToolError(null)
  }, [detail?.id, open])

  useEffect(() => {
    setLocalAuthMode(detail?.selectedAuthMode)
  }, [detail?.id, detail?.selectedAuthMode, open])

  const activeSelectedAuthMode = selectedAuthMode ?? localAuthMode
  const handleSelectAuthMode = (next: RemoteConnectorAuthMode) => {
    setLocalAuthMode(next)
    onAuthModeChange?.(next)
  }

  const isPlugin = detail ? isPluginConnector(detail) : false
  const isNonMcpPlugin = Boolean(
    detail && isPlugin && detail.transport !== 'mcp' && (detail.pluginComponents?.mcpServers ?? 0) === 0,
  )
  const toolItem = detail ? isTool(detail) && !isPlugin : false
  const cliConnector = detail ? !toolItem && isCliConnector(detail) : false
  const effectiveAuthType = detail ? getEffectiveAuthMode(detail, activeSelectedAuthMode) : undefined
  const activeEndpoint = detail ? getEffectiveEndpoint(detail, activeSelectedAuthMode) : undefined
  const configFields = useMemo(
    () => (detail && (!toolItem || isPlugin) ? getEffectiveConfigFields(detail, activeSelectedAuthMode) : []),
    [detail, toolItem, isPlugin, activeSelectedAuthMode],
  )
  const availableAuthModes = useMemo<RemoteConnectorAuthMode[]>(
    () => (!toolItem && !isPlugin && detail?.availableAuthModes && detail.availableAuthModes.length > 1
      ? detail.availableAuthModes
      : []),
    [detail?.availableAuthModes, toolItem, isPlugin],
  )
  const authModeSwitched = Boolean(
    detail
    && detail.installed
    && !toolItem
    && !isPlugin
    && availableAuthModes.length > 1
    && effectiveAuthType
    && effectiveAuthType !== (detail.selectedAuthMode ?? detail.authType),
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
      const showConnectionTab = !isPluginConnector(detail)
        || configFields.length > 0
        || detail.transport === 'mcp'
        || (detail.pluginComponents?.mcpServers ?? 0) > 0
        || (detail.pluginMcpServers?.length ?? 0) > 0
        || Boolean(detail.endpoint || detail.command)
      if (showConnectionTab) {
        items.push({ value: 'connection', label: t('connectors.tabs.connection') })
      }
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
  }, [detail, toolItem, configFields.length, t])

  const formatDetailError = (rawError: string) =>
    rawError.trim() === LEGACY_GENERIC_SETUP_ERROR ? t('connectors.error.setupFailed') : rawError

  const pluginComponentBadges = useMemo(() => {
    const components = detail?.pluginComponents
    if (!components) return []
    const entries: Array<{ key: string; label: string }> = []
    if (components.skills > 0) {
      entries.push({ key: 'skills', label: t('settings.plugins.capability.skills', { count: String(components.skills) }) })
    }
    if (components.commands > 0) {
      entries.push({ key: 'commands', label: t('connectors.detail.pluginComponent.commands', { count: String(components.commands) }) })
    }
    if (components.agents > 0) {
      entries.push({ key: 'agents', label: t('settings.plugins.capability.agents', { count: String(components.agents) }) })
    }
    if (components.hooks > 0) {
      entries.push({ key: 'hooks', label: t('connectors.detail.pluginComponent.hooks', { count: String(components.hooks) }) })
    }
    if (components.mcpServers > 0) {
      entries.push({ key: 'mcpServers', label: t('settings.plugins.capability.mcpServers', { count: String(components.mcpServers) }) })
    }
    if (components.lspServers > 0) {
      entries.push({ key: 'lspServers', label: t('connectors.detail.pluginComponent.lspServers', { count: String(components.lspServers) }) })
    }
    return entries
  }, [detail?.pluginComponents, t])

  const actionLabel = (item: ConnectorDto, action: ReturnType<typeof primaryAction>) => {
    if (isTool(item) && action === 'check') return t('connectors.verifySkills')
    if (action === 'prepare') {
      if (item.installed) return t(item.updateAvailable ? 'connectors.update' : 'connectors.retry')
      if (item.transport === 'mcp' && !isCustomConnector(item) && !isPluginConnector(item)) {
        if (effectiveAuthType === 'oauth') return t('connectors.detail.addAndAuthorize')
        if (effectiveAuthType === 'none') return t('connectors.detail.addAndConnect')
        if (effectiveAuthType === 'api-key') {
          return t(activeTab === 'connection' ? 'connectors.detail.addAndVerify' : 'connectors.detail.configureAndAdd')
        }
      }
      return t('connectors.action.prepare')
    }
    if (action === 'authenticate' && item.transport === 'mcp') return t('connectors.connectService')
    return action ? t(`connectors.action.${action}` as TranslationKey) : t('connectors.details')
  }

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

  const detailAction = detail ? primaryAction(detail) : null
  const trustRequired = detail ? needsTrustApproval(detail) : false
  const hasActiveOperation = Boolean(detail?.operation)
  const isBuiltinMcpUninstalled = Boolean(
    detail
    && !detail.installed
    && !toolItem
    && !isPlugin
    && !isCustomConnector(detail)
    && detail.transport === 'mcp',
  )
  const isCliRecovery = Boolean(
    detail
    && cliConnector
    && detail.installed
    && !hasActiveOperation
    && !trustRequired
    && (detail.status === 'error' || detail.status === 'needs-auth' || detail.connection === 'needs-auth'),
  )
  const secondaryCliAction: 'authenticate' | 'check' | null = isCliRecovery
    ? detailAction === 'authenticate'
      ? 'check'
      : detailAction === 'check'
        ? 'authenticate'
        : null
    : null
  const showCliAuthInConnectionTab = Boolean(
    detail
    && activeTab === 'connection'
    && cliConnector
    && detail.installed
    && !hasActiveOperation
    && !trustRequired,
  )
  const isOAuthMode = Boolean(
    detail
    && !toolItem
    && !isPlugin
    && (
      effectiveAuthType === 'oauth'
      || (
        detail.transport === 'mcp'
        && detail.customKind !== 'mcp-stdio'
        && detail.customKind !== 'http-api'
        && effectiveAuthType !== 'none'
        && effectiveAuthType !== 'api-key'
        && effectiveAuthType !== 'headers'
        && configFields.length === 0
      )
    ),
  )
  const showOAuthInConnectionTab = Boolean(
    detail
    && activeTab === 'connection'
    && isOAuthMode
    && detail.installed
    && !hasActiveOperation
    && !trustRequired,
  )
  const showUninstalledOAuthInConnectionTab = Boolean(
    detail
    && activeTab === 'connection'
    && isBuiltinMcpUninstalled
    && effectiveAuthType === 'oauth'
    && !hasActiveOperation
    && !trustRequired,
  )
  const showUninstalledAnonymousInConnectionTab = Boolean(
    detail
    && activeTab === 'connection'
    && isBuiltinMcpUninstalled
    && effectiveAuthType === 'none'
    && configFields.length === 0
    && !hasActiveOperation
    && !trustRequired,
  )
  const showSwitchToAnonymousInConnectionTab = Boolean(
    detail
    && activeTab === 'connection'
    && authModeSwitched
    && effectiveAuthType === 'none'
    && !hasActiveOperation
    && !trustRequired,
  )
  const showAuthInConnectionTab =
    showCliAuthInConnectionTab
    || showOAuthInConnectionTab
    || showUninstalledOAuthInConnectionTab
    || showUninstalledAnonymousInConnectionTab
    || showSwitchToAnonymousInConnectionTab
  const canConfigureDetail = Boolean(
    detail
    && !toolItem
    && !isPlugin
    && detail.installed
    && configFields.length > 0
    && !hasActiveOperation
    && !trustRequired,
  )
  const hasNewDetailConfiguration = Object.values(configuration).some(hasConfigValue)
  const hasExistingSecretForApiKey = detail ? hasStoredCredentials(detail, activeSelectedAuthMode) : false
  const showSaveAndVerifyDetail =
    activeTab === 'connection'
    && canConfigureDetail
    && (detailAction !== 'authenticate' || hasNewDetailConfiguration || authModeSwitched)
  const showPrimaryFooterAction = Boolean(
    detailAction
    && !(detailAction === 'authenticate' && showSaveAndVerifyDetail && (hasNewDetailConfiguration || authModeSwitched))
    && !(detailAction === 'authenticate' && showAuthInConnectionTab)
    && !(detailAction === 'prepare' && (showUninstalledOAuthInConnectionTab || showUninstalledAnonymousInConnectionTab)),
  )
  const showSecondaryFooterAction = Boolean(
    secondaryCliAction
    && !(secondaryCliAction === 'authenticate' && showAuthInConnectionTab),
  )
  const footerHasCheckAction = (showPrimaryFooterAction && detailAction === 'check')
    || (showSecondaryFooterAction && secondaryCliAction === 'check')
  const configHintKey: TranslationKey = isPlugin
    ? (hasExistingSecretForApiKey && configFields.some((field) => field.sensitive)
      ? 'connectors.configurationPluginSavedHint'
      : 'connectors.configurationPluginHint')
    : !detail?.installed
      ? (isBuiltinMcpUninstalled
        ? 'connectors.configurationSetupHint'
        : 'connectors.configurationCustomSetupHint')
      : hasExistingSecretForApiKey
        ? 'connectors.configurationHint'
        : 'connectors.configurationEnterHint'
  const credentialHintText = detail ? nativeText(detail, 'credentialHint').trim() : ''
  const showCredentialGuide = Boolean(
    detail && !toolItem && !isPlugin && (detail.credentialUrl || credentialHintText) && configFields.length > 0,
  )
  const normalizedConfigFields = useMemo(() => {
    if (!showCredentialGuide || !detail?.credentialHint) return configFields
    return configFields.map((field) => (
      field.description === detail.credentialHint
        ? { ...field, description: undefined }
        : field
    ))
  }, [configFields, showCredentialGuide, detail?.credentialHint])

  const renderFooter = (item: ConnectorDto) => {
    const isPlugin = isPluginConnector(item)
    if (isPlugin) {
      const hasNewConfiguration = Object.values(configuration).some(hasConfigValue)
      const showSavePlugin = activeTab === 'connection' && configFields.length > 0 && Boolean(onSavePluginOptions)
      const showTogglePlugin = Boolean(onTogglePlugin)
      const showUninstallPlugin = Boolean(onUninstallPlugin)
      const showStart = item.enabled && (item.status === 'ready' || item.status === 'configured')
      if (!onManagePlugin && !showSavePlugin && !showStart && !showTogglePlugin && !showUninstallPlugin) return undefined
      return (
        <div className="flex w-full flex-wrap items-center justify-between gap-2 border-t border-[var(--color-border)] pt-3.5">
          <div className="flex flex-wrap items-center gap-1.5">
            {showUninstallPlugin && onUninstallPlugin && (
              <Button
                size="sm"
                variant="danger-ghost"
                icon={<Trash2 size={13} strokeWidth={1.75} aria-hidden="true" />}
                disabled={pending || pluginPending}
                onClick={() => onUninstallPlugin(item)}
              >
                {t('settings.plugins.uninstall')}
              </Button>
            )}
            {onManagePlugin && (
              <Button
                size="sm"
                variant="ghost"
                icon={<Settings size={13} strokeWidth={1.75} aria-hidden="true" />}
                disabled={pending || pluginPending}
                onClick={() => onManagePlugin(item)}
              >
                {t('connectors.detail.managePlugin')}
              </Button>
            )}
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {showTogglePlugin && onTogglePlugin && (
              <Button
                size="sm"
                variant={!item.enabled && !showSavePlugin ? 'primary' : 'secondary'}
                loading={pluginPending}
                disabled={pending || pluginPending}
                onClick={() => void onTogglePlugin(item, !item.enabled)}
              >
                {t(item.enabled ? 'settings.plugins.disable' : 'settings.plugins.enable')}
              </Button>
            )}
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
                disabled={!hasNewConfiguration || pending || pluginPending}
                onClick={() => void handleSavePluginOptions(item)}
              >
                {t('settings.plugins.optionsSave')}
              </Button>
            )}
          </div>
        </div>
      )
    }

    const action = detailAction
    const showSaveAndVerify = showSaveAndVerifyDetail
    const showAction = showPrimaryFooterAction
    const showSecondary = showSecondaryFooterAction
    const showStart = (item.status === 'ready' || item.status === 'configured') && !needsTrustApproval(item)
    const showEdit = Boolean(item.editable && onEditCustom && !item.operation)
    const showDeactivate = Boolean(item.installed && !item.operation && item.enabled)
    const showRemove = Boolean(item.installed && !item.operation && !item.removable)
    const showDelete = Boolean(item.removable && onDeleteCustom && !item.operation)

    const hasLeft = showEdit || showDeactivate || showRemove || showDelete
    const hasRight = showAction || showSecondary || showSaveAndVerify || showStart || Boolean(item.operation)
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
          {showSecondary && secondaryCliAction && (
            <Button
              size="sm"
              variant="secondary"
              disabled={pending}
              onClick={() => onRequestAction(item, secondaryCliAction, true)}
            >
              {actionLabel(item, secondaryCliAction)}
            </Button>
          )}
          {showAction && action && (
            <Button
              size="sm"
              variant={!showSaveAndVerify && !showStart ? 'primary' : 'secondary'}
              aria-describedby={error || localError ? 'connector-error' : undefined}
              disabled={pending}
              onClick={() => {
                if (
                  action === 'prepare'
                  && isBuiltinMcpUninstalled
                  && effectiveAuthType === 'api-key'
                  && activeTab !== 'connection'
                ) {
                  setActiveTab('connection')
                  return
                }
                onRequestAction(item, action, true)
              }}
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
              disabled={(!hasNewDetailConfiguration && !(authModeSwitched && hasExistingSecretForApiKey)) || pending || !item.supported}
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
  const requirementsText = detail ? nativeText(detail, 'requirements').trim() : ''
  const transportText = detail
    ? detail.customKind === 'http-api'
      ? 'HTTP API'
      : detail.mcpTransport
        ? detail.mcpTransport.toUpperCase()
        : toolItem
          ? t(mode === 'skills' ? 'extensions.skills' : 'connectors.toolKind')
          : isPlugin
            ? detail.transport === 'mcp' || (detail.pluginComponents?.mcpServers ?? 0) > 0
              ? 'MCP'
              : t('connectors.source.plugin')
            : detail.transport === 'mcp'
              ? 'MCP'
              : 'CLI'
    : ''
  const showOverviewTransportText = Boolean(transportText) && !isNonMcpPlugin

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

          {(error || localError) && (
            <div id="connector-error">
              <ErrorState size="sm" title={t('connectors.loadFailed')} detail={localError || error} />
            </div>
          )}

          {detail.error && (
            <ErrorState
              size="sm"
              title={detail.failedPhase ? `${t('connectors.phase.failed')}: ${phaseLabel(detail.failedPhase)}` : t('connectors.status.error')}
              detail={formatDetailError(detail.error)}
            />
          )}

          {activeTab === 'overview' && (
            <div className="space-y-4">
              <p className="text-[var(--color-text-secondary)]">{nativeText(detail, 'description')}</p>

              <div className="flex flex-wrap items-center gap-2">
                <Badge tone={statusTone(detail)} pill={false}>{statusLabel(detail)}</Badge>
                {showOverviewTransportText && (
                  <span className="text-xs text-[var(--color-text-tertiary)]">{transportText}</span>
                )}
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

              {requirementsText && (!isNonMcpPlugin || Boolean(detail.requirements?.trim())) && (
                <p className="text-xs text-[var(--color-text-tertiary)]">{requirementsText}</p>
              )}

              {!toolItem && configFields.length > 0 && !trustRequired && (
                <div className="flex flex-wrap items-center justify-between gap-2 rounded-[var(--radius-card-inner)] border border-[var(--color-border)] bg-[var(--color-surface-container-low)] px-3.5 py-2.5">
                  <div className="min-w-0 flex-1">
                    <p className="text-[13px] font-medium text-[var(--color-text-primary)]">
                      {t('connectors.configuration')}
                    </p>
                    <p className="mt-0.5 text-xs text-[var(--color-text-tertiary)]">
                      {t(configHintKey)}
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

              {!toolItem && !isPlugin && configFields.length === 0 && effectiveAuthType === 'oauth' && !trustRequired && (!detail.installed || detail.status === 'needs-auth' || detail.connection === 'needs-auth') && (
                <div className="flex flex-wrap items-center justify-between gap-2 rounded-[var(--radius-card-inner)] border border-[var(--color-border)] bg-[var(--color-surface-container-low)] px-3.5 py-2.5">
                  <div className="min-w-0 flex-1">
                    <p className="text-[13px] font-medium text-[var(--color-text-primary)]">
                      {t('connectors.detail.oauthCardTitle')}
                    </p>
                    <p className="mt-0.5 text-xs text-[var(--color-text-tertiary)]">
                      {t(availableAuthModes.length > 1 ? 'connectors.detail.oauthOverviewDualHint' : 'connectors.detail.oauthOverviewHint')}
                    </p>
                  </div>
                  {availableAuthModes.length > 1 && (
                    <Button
                      size="xs"
                      variant="secondary"
                      icon={<KeyRound size={12} strokeWidth={1.75} aria-hidden="true" />}
                      onClick={() => setActiveTab('connection')}
                    >
                      {t('connectors.detail.switchAuthMethod')}
                    </Button>
                  )}
                </div>
              )}

              {detailCapabilities.length > 0 && (
                <div>
                  <h3 className="mb-1 font-medium">{t('connectors.capabilities')}</h3>
                  <p className="text-[var(--color-text-secondary)]">{detailCapabilities.join(' · ')}</p>
                </div>
              )}

              <dl className="grid grid-cols-[auto_1fr] items-baseline gap-x-5 gap-y-2 border-y border-[var(--color-border)] py-3 [&>dt]:text-xs [&>dt]:text-[var(--color-text-tertiary)] [&>dd]:min-w-0 [&>dd]:break-words">
                {!toolItem && (!isPluginConnector(detail) || detail.transport === 'mcp' || (detail.pluginComponents?.mcpServers ?? 0) > 0) && (
                  <>
                    <dt>{t('connectors.account')}</dt>
                    <dd>{detail.accountLabel || t(detail.connection === 'connected' ? 'connectors.currentAccount' : 'connectors.noAccount')}</dd>
                  </>
                )}
                {activeEndpoint && (
                  <>
                    <dt>{t('connectors.detail.endpoint')}</dt>
                    <dd className="break-all font-mono text-xs">{activeEndpoint}</dd>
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
                        ? detail.pluginMarketplace
                          ? t('connectors.source.plugin')
                          : detail.packageName || t('connectors.source.plugin')
                        : detail.transport === 'mcp'
                          ? t('connectors.officialMcp')
                          : detail.packageName}
                  </span>
                  {detail.homepage && safeConnectorUrl(detail.homepage) && (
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
                {isPluginConnector(detail) ? (
                  <>
                    {detail.pluginMarketplace && (
                      <>
                        <dt>{t('connectors.detail.pluginMarketplace')}</dt>
                        <dd>{detail.pluginMarketplace}</dd>
                      </>
                    )}
                    {detail.pluginScope && (
                      <>
                        <dt>{t('connectors.detail.pluginScope')}</dt>
                        <dd>
                          <Badge variant="outline" size="xs" pill={false}>
                            {t(`settings.plugins.scope.${detail.pluginScope}` as TranslationKey)}
                          </Badge>
                        </dd>
                      </>
                    )}
                    {detail.pluginComponents && (
                      <>
                        <dt>{t('connectors.detail.pluginComponents')}</dt>
                        <dd>
                          {pluginComponentBadges.length > 0 ? (
                            <div className="flex flex-wrap gap-1.5">
                              {pluginComponentBadges.map((badge) => (
                                <Badge key={badge.key} variant="soft" size="xs" pill={false}>
                                  {badge.label}
                                </Badge>
                              ))}
                            </div>
                          ) : (
                            <span>{t('connectors.detail.pluginComponentsEmpty')}</span>
                          )}
                        </dd>
                      </>
                    )}
                  </>
                ) : isCustomConnector(detail) ? (
                  detail.skills && detail.skills.length > 0 ? (
                    <>
                      <dt>{t('connectors.skills')}</dt>
                      <dd>
                        <div className="flex flex-wrap gap-1.5">
                          {detail.skills.map((skill) => (
                            <Badge key={skill.name} variant="soft" size="xs" pill={false} mono>
                              {skill.name}
                            </Badge>
                          ))}
                        </div>
                      </dd>
                    </>
                  ) : null
                ) : (
                  <>
                    <dt>{t('connectors.skills')}</dt>
                    <dd>
                      {detail.skills && detail.skills.length > 0 ? (
                        <div className="flex flex-wrap gap-1.5">
                          {detail.skills.map((skill) => (
                            <Badge key={skill.name} variant="soft" size="xs" pill={false}>
                              {skill.name}
                            </Badge>
                          ))}
                        </div>
                      ) : (
                        <span>{t('connectors.detail.builtinCompanionSkills')}</span>
                      )}
                    </dd>
                  </>
                )}
              </dl>

              {(!isNonMcpPlugin || configFields.some((field) => field.sensitive)) && (
                <p className="text-xs text-[var(--color-text-tertiary)]">
                  {t(toolItem ? 'connectors.skillsRuntimeInfo' : detail.credentialMode === 'shared' ? 'connectors.shared' : 'connectors.isolated')}
                </p>
              )}

              {!toolItem && !isNonMcpPlugin && detail.status === 'configured' && <p>{t('connectors.localVerification')}</p>}

              {exampleText && (
                <div>
                  <h3 className="mb-1 font-medium">{t('connectors.example')}</h3>
                  <p className="text-[var(--color-text-secondary)]">{exampleText}</p>
                </div>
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
              <dl className="grid grid-cols-[auto_1fr] items-baseline gap-x-5 gap-y-2 rounded-[var(--radius-lg)] border border-[var(--color-border)] bg-[var(--color-surface-container-low)] p-3.5 [&>dt]:text-xs [&>dt]:text-[var(--color-text-tertiary)] [&>dd]:min-w-0 [&>dd]:break-words">
                <dt>{t('connectors.detail.transport')}</dt>
                <dd>{transportText}</dd>
                {cliConnector && (
                  <>
                    <dt>{t('connectors.account')}</dt>
                    <dd>{detail.accountLabel || t(detail.connection === 'connected' ? 'connectors.currentAccount' : 'connectors.noAccount')}</dd>
                    {detail.packageName && (
                      <>
                        <dt>{t('connectors.detail.cliPackage')}</dt>
                        <dd className="break-all font-mono text-xs">
                          {detail.packageName}
                          {(detail.installedVersion || detail.version) ? ` (${detail.installedVersion || detail.version})` : ''}
                        </dd>
                      </>
                    )}
                  </>
                )}
                {activeEndpoint && (
                  <>
                    <dt>{t('connectors.detail.endpoint')}</dt>
                    <dd className="break-all font-mono text-xs">{activeEndpoint}</dd>
                  </>
                )}
                {detail.command && (
                  <>
                    <dt>{t('connectors.detail.command')}</dt>
                    <dd className="break-all font-mono text-xs">{[detail.command, ...(detail.args ?? [])].join(' ')}</dd>
                  </>
                )}
                {effectiveAuthType && availableAuthModes.length === 0 && (
                  <>
                    <dt>{t('connectors.detail.authMode')}</dt>
                    <dd>{t(`connectors.detail.authType.${effectiveAuthType}` as TranslationKey)}</dd>
                  </>
                )}
              </dl>

              {availableAuthModes.length > 1 && effectiveAuthType && (effectiveAuthType === 'oauth' || effectiveAuthType === 'api-key' || effectiveAuthType === 'none') && (
                <div className="space-y-2 rounded-[var(--radius-lg)] border border-[var(--color-border)] bg-[var(--color-surface-container-low)] p-3.5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-xs font-medium text-[var(--color-text-secondary)]">
                      {t('connectors.detail.authMethodChoose')}
                    </span>
                    <SegmentedControl<RemoteConnectorAuthMode>
                      size="sm"
                      label={t('connectors.detail.authMode')}
                      value={effectiveAuthType}
                      onChange={handleSelectAuthMode}
                      items={availableAuthModes.map((modeOption, index) => ({
                        value: modeOption,
                        label: index === 0 && modeOption === 'oauth'
                          ? t('connectors.detail.authModeOAuthRecommended')
                          : t(`connectors.detail.authType.${modeOption}` as TranslationKey),
                      }))}
                    />
                  </div>
                </div>
              )}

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
                    <p className="mt-0.5 text-xs text-[var(--color-text-tertiary)]">{t(configHintKey)}</p>
                  </div>
                  {showCredentialGuide && (
                    <div className="flex flex-wrap items-center justify-between gap-2 rounded-[var(--radius-card-inner)] border border-[var(--color-border)] bg-[var(--color-surface)] px-3 py-2">
                      <p className="min-w-0 flex-1 text-xs leading-5 text-[var(--color-text-secondary)]">
                        {credentialHintText || t('connectors.detail.credentialGuideFallback')}
                      </p>
                      {detail.credentialUrl && (
                        <Button
                          size="xs"
                          variant="secondary"
                          icon={<ExternalLink size={12} strokeWidth={1.75} aria-hidden="true" />}
                          onClick={() => onOpenUrl(detail.credentialUrl!)}
                        >
                          {t('connectors.detail.getApiKey')}
                        </Button>
                      )}
                    </div>
                  )}
                  <UserConfigForm
                    fields={normalizedConfigFields}
                    values={configuration}
                    configuredSecretKeys={detail.configuredSecretKeys}
                    invalidFields={invalidFields}
                    disabled={pending || hasActiveOperation}
                    onChange={onConfigChange}
                  />
                </div>
              ) : isOAuthMode ? (
                <div className="space-y-2 rounded-[var(--radius-lg)] border border-[var(--color-border)] bg-[var(--color-surface-container-low)] p-3.5 text-xs leading-5 text-[var(--color-text-secondary)]">
                  <p className="text-[13px] font-medium text-[var(--color-text-primary)]">
                    {t('connectors.detail.oauthCardTitle')}
                  </p>
                  <p>{t('connectors.detail.oauthCardDesc')}</p>
                </div>
              ) : effectiveAuthType === 'none' && !cliConnector && !isPlugin ? (
                <div className="space-y-1.5 rounded-[var(--radius-lg)] border border-[var(--color-border)] bg-[var(--color-surface-container-low)] p-3.5 text-xs leading-5 text-[var(--color-text-secondary)]">
                  <p className="text-[13px] font-medium text-[var(--color-text-primary)]">
                    {t('connectors.detail.anonymousCardTitle')}
                  </p>
                  <p>
                    {t(availableAuthModes.includes('oauth')
                      ? 'connectors.detail.anonymousCardDualDesc'
                      : 'connectors.detail.anonymousCardDesc')}
                  </p>
                </div>
              ) : cliConnector ? (
                <div className="space-y-1.5 rounded-[var(--radius-lg)] border border-[var(--color-border)] bg-[var(--color-surface-container-low)] p-3.5 text-xs leading-5 text-[var(--color-text-secondary)]">
                  <p>{t('connectors.detail.cliConnectionHint')}</p>
                  <p className="text-[var(--color-text-tertiary)]">
                    {t(detail.credentialMode === 'shared' ? 'connectors.shared' : 'connectors.isolated')}
                  </p>
                  {!detail.accountLabel && detail.connection !== 'connected' && (
                    <p className="font-medium text-[var(--color-text-primary)]">
                      {t('connectors.detail.cliNeedsAuthHint')}
                    </p>
                  )}
                </div>
              ) : !(isPlugin && detail.pluginMcpServers && detail.pluginMcpServers.length > 0) ? (
                <p className="text-xs text-[var(--color-text-tertiary)]">
                  {t('connectors.detail.noConnectionSettings')}
                </p>
              ) : null}

              {isPlugin && detail.pluginMcpServers && detail.pluginMcpServers.length > 0 && (
                <div className="space-y-2.5 rounded-[var(--radius-lg)] border border-[var(--color-border)] bg-[var(--color-surface-container-low)] p-3.5">
                  <div>
                    <p className="text-[13px] font-medium text-[var(--color-text-primary)]">
                      {t('connectors.detail.pluginMcpServersTitle')}
                    </p>
                    <p className="mt-0.5 text-xs text-[var(--color-text-tertiary)]">
                      {t('connectors.detail.pluginMcpServersHint')}
                    </p>
                  </div>
                  <div className="divide-y divide-[var(--color-border)] overflow-hidden rounded-[var(--radius-card-inner)] border border-[var(--color-border)] bg-[var(--color-surface)]">
                    {detail.pluginMcpServers.map((srv) => {
                      const runtime = pluginMcpStates?.[srv.runtimeName]
                      const isRemote = srv.transport === 'http' || srv.transport === 'sse'
                      const missingEnvVars = srv.missingEnvVars ?? srv.requiresEnvVars ?? []
                      const usesAuthHeader = Boolean(srv.hasAuthHeader || srv.hasStaticAuthHeader)
                      const statusToneVal: Tone = runtime?.status === 'connected'
                        ? 'success'
                        : runtime?.status === 'needs-auth'
                          ? 'warning'
                          : runtime?.status === 'failed'
                            ? 'danger'
                            : 'neutral'
                      const statusKey: TranslationKey = runtime?.status === 'connected'
                        ? 'connectors.status.ready'
                        : runtime?.status === 'needs-auth'
                          ? 'connectors.needsService'
                          : runtime?.status === 'failed'
                            ? 'connectors.status.error'
                            : runtime?.status === 'disabled'
                              ? 'connectors.status.disabled'
                              : 'connectors.waiting'
                      return (
                        <div key={srv.runtimeName} className="space-y-2 px-3 py-2.5">
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <div className="min-w-0 flex-1">
                              <div className="flex flex-wrap items-center gap-1.5">
                                <span className="font-mono text-xs text-[var(--color-text-primary)]">{srv.name}</span>
                                <Badge variant="outline" size="xs" pill={false}>{srv.transport.toUpperCase()}</Badge>
                                {runtime?.status && runtime.status !== 'unknown' && (
                                  <Badge tone={statusToneVal} size="xs" pill={false}>
                                    {t(statusKey)}
                                  </Badge>
                                )}
                              </div>
                              {srv.url && (
                                <p className="mt-0.5 break-all font-mono text-[11px] text-[var(--color-text-tertiary)]">
                                  {srv.url}
                                </p>
                              )}
                            </div>
                            {detail.enabled && (
                              <div className="flex flex-wrap items-center gap-1.5">
                                {isRemote && onAuthorizePluginMcp && !usesAuthHeader && (
                                  <Button
                                    size="xs"
                                    variant={runtime?.status === 'connected' ? 'secondary' : 'primary'}
                                    icon={<KeyRound size={12} strokeWidth={1.75} aria-hidden="true" />}
                                    loading={Boolean(runtime?.authorizing)}
                                    disabled={pending || pluginPending || Boolean(runtime?.authorizing)}
                                    onClick={() => onAuthorizePluginMcp(detail, srv)}
                                  >
                                    {t('connectors.detail.oauthAuthorize')}
                                  </Button>
                                )}
                                {onReconnectPluginMcp && (
                                  <Button
                                    size="xs"
                                    variant="secondary"
                                    icon={<RefreshCw size={12} strokeWidth={1.75} aria-hidden="true" />}
                                    loading={Boolean(runtime?.loading)}
                                    disabled={pending || pluginPending || Boolean(runtime?.loading) || Boolean(runtime?.authorizing)}
                                    onClick={() => onReconnectPluginMcp(detail, srv)}
                                  >
                                    {t('connectors.detail.testConnection')}
                                  </Button>
                                )}
                              </div>
                            )}
                          </div>
                          {missingEnvVars.length > 0 && (
                            <p className="rounded-[var(--radius-sm)] bg-[var(--color-warning-container)] px-2.5 py-1.5 text-xs text-[var(--color-on-warning-container)]">
                              {t('connectors.detail.pluginMcpEnvVarsHint', { vars: missingEnvVars.join(', ') })}
                            </p>
                          )}
                          {runtime?.authUrl && (
                            <div className="flex flex-wrap items-center justify-between gap-2 rounded-[var(--radius-sm)] border border-[var(--color-border)] bg-[var(--color-surface-container)] px-2.5 py-1.5">
                              <span className="text-xs text-[var(--color-text-secondary)]">
                                {t('connectors.detail.oauthPending')}
                              </span>
                              <Button
                                size="xs"
                                variant="secondary"
                                icon={<ExternalLink size={12} strokeWidth={1.75} aria-hidden="true" />}
                                onClick={() => onOpenUrl(runtime.authUrl!)}
                              >
                                {t('connectors.detail.openAuthPage')}
                              </Button>
                            </div>
                          )}
                          {runtime?.error && (
                            <p role="alert" className="text-xs text-[var(--color-error)]">
                              {runtime.error}
                            </p>
                          )}
                        </div>
                      )
                    })}
                  </div>
                </div>
              )}

              <div className="flex flex-wrap items-center gap-2">
                {showUninstalledOAuthInConnectionTab && (
                  <Button
                    size="sm"
                    variant="primary"
                    icon={<KeyRound size={14} strokeWidth={1.75} aria-hidden="true" />}
                    disabled={pending || hasActiveOperation || trustRequired || !detail.supported}
                    onClick={() => onRequestAction(detail, 'prepare', true)}
                  >
                    {t('connectors.detail.addAndAuthorize')}
                  </Button>
                )}
                {showUninstalledAnonymousInConnectionTab && (
                  <Button
                    size="sm"
                    variant="primary"
                    disabled={pending || hasActiveOperation || trustRequired || !detail.supported}
                    onClick={() => onRequestAction(detail, 'prepare', true)}
                  >
                    {t('connectors.detail.addAndConnect')}
                  </Button>
                )}
                {showSwitchToAnonymousInConnectionTab && (
                  <Button
                    size="sm"
                    variant="primary"
                    disabled={pending || hasActiveOperation || trustRequired || !detail.supported}
                    onClick={() => onRequestAction(detail, 'authenticate', true)}
                  >
                    {t('connectors.connectService')}
                  </Button>
                )}
                {showOAuthInConnectionTab && (
                  <Button
                    size="sm"
                    variant="primary"
                    icon={<KeyRound size={14} strokeWidth={1.75} aria-hidden="true" />}
                    disabled={pending || hasActiveOperation || trustRequired || !detail.supported}
                    onClick={() => onRequestAction(detail, 'authenticate', true)}
                  >
                    {t('connectors.detail.oauthAuthorize')}
                  </Button>
                )}
                {showCliAuthInConnectionTab && (
                  <Button
                    size="sm"
                    variant="primary"
                    icon={<KeyRound size={14} strokeWidth={1.75} aria-hidden="true" />}
                    disabled={pending || hasActiveOperation || trustRequired || !detail.supported}
                    onClick={() => onRequestAction(detail, 'authenticate', true)}
                  >
                    {t('connectors.action.authenticate')}
                  </Button>
                )}
                {detail.installed && !isPlugin && !trustRequired && !hasActiveOperation && !footerHasCheckAction && !authModeSwitched && (
                  <Button
                    size="sm"
                    variant="secondary"
                    disabled={pending || hasActiveOperation || !detail.supported}
                    onClick={() => onRequestAction(detail, 'check', true)}
                  >
                    {t('connectors.detail.testConnection')}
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
                disabled={pending || hasActiveOperation || trustRequired || isPlugin}
                saving={savingTools}
                onToggle={(toolName, enabled) => void handleToggleTool(toolName, enabled)}
                onRefresh={detail.installed && !isPlugin && !trustRequired && !hasActiveOperation ? () => onRequestAction(detail, 'check', true) : undefined}
                refreshing={hasActiveOperation}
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
