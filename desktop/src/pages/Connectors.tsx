import { forwardRef, useEffect, useRef, useState, type ButtonHTMLAttributes } from 'react'
import { Check, ChevronDown } from 'lucide-react'
import { useTranslation, type TranslationKey } from '@/i18n'
import { Dropdown } from '@/components/ui/Dropdown'
import { SearchField } from '@/components/ui/SearchField'
import { Button } from '@/components/ui/Button'
import { type Tone } from '@/components/ui/Badge'
import { cx } from '@/lib/cx'
import { EXTENSION_CARD_GRID, EXTENSION_PAGE_COLUMN } from '@/components/market/pageLayout'
import { ConfirmDialog } from '@/components/ui/ConfirmDialog'
import { Skeleton } from '@/components/ui/Skeleton'
import { EmptyState } from '@/components/ui/EmptyState'
import { ErrorState } from '@/components/ui/ErrorState'
import { ConnectorRow, type ConnectorRowBadge } from '@/components/connectors/ConnectorRow'
import { ConnectorDetailModal, type PluginMcpRuntimeState } from '@/components/connectors/ConnectorDetailModal'
import { CustomConnectorModal } from '@/components/connectors/CustomConnectorModal'
import { mcpApi } from '@/api/mcp'
import { pluginsApi } from '@/api/plugins'
import { useConnectorStore } from '@/stores/connectorStore'
import { usePluginStore } from '@/stores/pluginStore'
import { useSessionStore } from '@/stores/sessionStore'
import { useChatStore } from '@/stores/chatStore'
import { SETTINGS_TAB_ID, useTabStore } from '@/stores/tabStore'
import { useUIStore } from '@/stores/uiStore'
import { getDesktopHost } from '@/lib/desktopHost'
import {
  getEffectiveAuthMode,
  getEffectiveConfigFields,
  hasStoredCredentials,
  isCustomConnector,
  isPluginConnector,
  needsTrustApproval,
  safeConnectorUrl,
} from '@/components/connectors/model'
import type {
  ConnectorAction,
  ConnectorActionOptions,
  ConnectorConfiguration,
  ConnectorConfigurationValue,
  ConnectorDto,
  ConnectorId,
  ConnectorPluginMcpServer,
  RemoteConnectorAuthMode,
} from '@/types/connector'

const CATEGORIES = ['office', 'development', 'search', 'maps', 'data', 'design', 'productivity', 'finance', 'legal'] as const
const PHASE_KEYS: Record<string, TranslationKey> = {
  downloading: 'connectors.phase.downloading', extracting: 'connectors.phase.extracting', verifying: 'connectors.phase.verifying',
  'awaiting-authorization': 'connectors.phase.awaiting-authorization', 'configuring-account': 'connectors.phase.configuring-account',
  'installing-plugin': 'connectors.phase.installing-plugin', checking: 'connectors.phase.checking',
  'enabling-plugin': 'connectors.phase.enabling-plugin', 'refreshing-sessions': 'connectors.phase.refreshing-sessions',
  'verifying-runtime': 'connectors.phase.verifying-runtime', persistence: 'connectors.phase.persistence', cancelling: 'connectors.phase.cancelling',
  authorizing: 'connectors.phase.authorizing', prepare: 'connectors.status.preparing', authenticate: 'connectors.status.authorizing',
  check: 'connectors.action.check', deactivate: 'connectors.action.deactivate', remove: 'connectors.action.remove',
}

const TOOL_PLUGIN_IDS = new Set(['hyperframes', 'obsidian', 'drawio', 'remotion'])

export type ConnectorScopeFilter = 'all' | 'connectors' | 'plugins'

function isConfigValueEntered(value: ConnectorConfigurationValue | undefined): boolean {
  if (typeof value === 'string') return value.trim().length > 0
  if (typeof value === 'number') return Number.isFinite(value)
  return typeof value === 'boolean'
}

type FilterChipTriggerProps = ButtonHTMLAttributes<HTMLButtonElement> & {
  label: string
  value: string
  active: boolean
}

const FilterChipTrigger = forwardRef<HTMLButtonElement, FilterChipTriggerProps>(function FilterChipTrigger(
  { label, value, active, className, ...props },
  ref,
) {
  return (
    <button
      ref={ref}
      type="button"
      className={cx(
        'group v6c-pressable inline-flex h-8 items-center gap-1.5 rounded-[var(--radius-control)] border px-2.5 text-[13px] transition-[background-color,color,border-color,box-shadow] duration-150 ease-out focus-visible:outline-none focus-visible:shadow-[var(--shadow-focus-ring)] motion-reduce:transition-none',
        active
          ? 'border-[var(--color-outline)] bg-[var(--color-surface-selected)] text-[var(--color-text-primary)]'
          : 'v6c-raised border-[var(--color-border)] text-[var(--color-text-primary)] hover:border-[var(--color-outline)]',
        className,
      )}
      {...props}
    >
      <span className="text-[var(--color-text-tertiary)]">{label}</span>
      <span className="font-medium">{value}</span>
      <ChevronDown
        size={14}
        strokeWidth={1.75}
        aria-hidden="true"
        className="text-[var(--color-text-tertiary)] transition-transform duration-150 group-aria-expanded:rotate-180"
      />
    </button>
  )
})

export function Connectors({
  mode = 'plugins',
  scopeFilter = 'all',
  embedded = false,
  scrollContainer = true,
  externalQuery,
  onQueryChange,
  installedFilter = 'all',
  management = false,
  focusConnectorId,
  onFocusHandled,
  onOpenMarketplaces,
}: {
  mode?: 'plugins' | 'skills'
  scopeFilter?: ConnectorScopeFilter
  embedded?: boolean
  scrollContainer?: boolean
  externalQuery?: string
  onQueryChange?: (query: string) => void
  installedFilter?: 'all' | 'installed' | 'installable'
  management?: boolean
  focusConnectorId?: string
  onFocusHandled?: () => void
  onOpenMarketplaces?: () => void
} = {}) {
  const t = useTranslation()
  const addToast = useUIStore((s) => s.addToast)
  const { items, loading, error, pending, refresh, act, deleteCustom, approveTrust, updateTools } = useConnectorStore()
  const [query, setQuery] = useState('')
  const [region, setRegion] = useState<'all' | 'china' | 'global'>('all')
  const [filter, setFilter] = useState<'all' | 'added'>('all')
  const [category, setCategory] = useState<string>('all')
  const activeFilters = [
    filter === 'added' ? t('connectors.added') : '',
    region !== 'all' ? t(`connectors.region.${region}`) : '',
    category !== 'all' ? t(`connectors.category.${category}` as TranslationKey) : '',
  ].filter(Boolean)
  const resetFilters = () => { setFilter('all'); setRegion('all'); setCategory('all') }

  const [selected, setSelected] = useState<ConnectorId | null>(null)
  const [selectedAuthMode, setSelectedAuthMode] = useState<RemoteConnectorAuthMode | undefined>(undefined)
  const [configuration, setConfiguration] = useState<ConnectorConfiguration>({})
  const [invalidFields, setInvalidFields] = useState<Record<string, string>>({})
  const [confirmation, setConfirmation] = useState<{ item: ConnectorDto, action: ConnectorAction, options: ConnectorActionOptions } | null>(null)
  const [deleteTarget, setDeleteTarget] = useState<ConnectorDto | null>(null)
  const [deletingCustom, setDeletingCustom] = useState(false)
  const [uninstallPluginTarget, setUninstallPluginTarget] = useState<ConnectorDto | null>(null)
  const [uninstallingPlugin, setUninstallingPlugin] = useState(false)
  const [pluginActionPending, setPluginActionPending] = useState<Record<string, boolean>>({})
  const [pluginMcpStates, setPluginMcpStates] = useState<Record<string, PluginMcpRuntimeState>>({})
  const [editingCustom, setEditingCustom] = useState<ConnectorDto | null>(null)
  const [localError, setLocalError] = useState<string | null>(null)
  const [starting, setStarting] = useState(false)
  const openedAuthKeysRef = useRef<Set<string>>(new Set())
  const mountedRef = useRef(true)
  const pluginMcpPollTimersRef = useRef<Map<string, ReturnType<typeof setTimeout>>>(new Map())
  const pluginMcpSessionGenRef = useRef(0)
  const activePluginMcpAuthRef = useRef<Map<string, { cwd?: string }>>(new Map())

  const resetPluginMcpAuthorizationSession = (updateState = true) => {
    pluginMcpSessionGenRef.current += 1
    for (const timer of pluginMcpPollTimersRef.current.values()) clearTimeout(timer)
    pluginMcpPollTimersRef.current.clear()
    const activeEntries = [...activePluginMcpAuthRef.current.entries()]
    activePluginMcpAuthRef.current.clear()
    for (const [runtimeName, { cwd }] of activeEntries) {
      void Promise.resolve(mcpApi.cancelMcpAuthorize?.(runtimeName, cwd)).catch(() => {})
    }
    if (updateState) {
      setPluginMcpStates((prev) => {
        let changed = false
        const next: Record<string, PluginMcpRuntimeState> = {}
        for (const [key, state] of Object.entries(prev)) {
          if (state.authorizing || state.loading || state.authUrl) {
            changed = true
            next[key] = { ...state, authorizing: false, loading: false, authUrl: undefined }
          } else {
            next[key] = state
          }
        }
        return changed ? next : prev
      })
    }
  }

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
      resetPluginMcpAuthorizationSession(false)
    }
  }, [])

  const handleQueryChange = (value: string) => {
    setQuery(value)
    onQueryChange?.(value)
  }

  const operating = items.some((item) => item.operation) || Object.values(pending).some(Boolean)

  useEffect(() => {
    const controller = new AbortController()
    void refresh(controller.signal)
    return () => controller.abort()
  }, [refresh])

  useEffect(() => {
    if (!operating) return
    const controller = new AbortController()
    let timer: ReturnType<typeof setTimeout>
    const poll = async () => {
      await refresh(controller.signal)
      if (!controller.signal.aborted) timer = setTimeout(() => { void poll() }, 1500)
    }
    timer = setTimeout(() => { void poll() }, 1500)
    return () => { clearTimeout(timer); controller.abort() }
  }, [operating, refresh])

  const nativeText = (item: ConnectorDto, field: 'name' | 'description' | 'example' | 'requirements' | 'credentialHint') => {
    if (!isCustomConnector(item) && !isPluginConnector(item)) {
      const key = `connectors.${item.id}.${field}` as TranslationKey
      const translated = t(key)
      if (translated !== key) return translated
      if (field !== 'credentialHint' && (item.id === 'feishu' || item.id === 'dingtalk' || item.id === 'wecom')) {
        return t(`connectors.${item.id}.${field}`)
      }
    }
    if (field === 'credentialHint') return item.credentialHint || ''
    if (field === 'name') return item.displayName || item.packageName || item.id
    if (field === 'description') return item.description || item.capabilities?.join(' · ') || ''
    if (field === 'example') return item.example?.trim() || t('connectors.remoteExample', { name: item.displayName || item.id })
    if (isPluginConnector(item) && item.transport !== 'mcp') return item.requirements || ''
    return item.requirements || t('connectors.remoteRequirements')
  }

  const name = (item: ConnectorDto) => nativeText(item, 'name')
  const isTool = (item: ConnectorDto) => !isPluginConnector(item) && (item.collection === 'tools' || item.transport === 'skills')

  const statusLabel = (item: ConnectorDto) => {
    if (needsTrustApproval(item)) {
      return t(item.trustState === 'stale' ? 'connectors.trust.stale' : 'connectors.trust.approvalRequired')
    }
    if (isTool(item) && ['ready', 'configured', 'needs-auth', 'not-installed'].includes(item.status)) {
      return t(item.enabled && (item.status === 'ready' || item.status === 'configured') ? 'connectors.skillsLoaded' : 'connectors.skillsPending')
    }
    if (item.transport === 'mcp' && item.status === 'needs-auth') return t('connectors.needsService')
    return t(`connectors.status.${item.status}`)
  }

  // One status vocabulary app-wide: working = info, needs you = warning,
  // usable = success, broken = danger.
  const statusTone = (item: ConnectorDto): Tone => {
    if (!item.supported) return 'neutral'
    if (item.operation) return 'info'
    if (needsTrustApproval(item)) return 'warning'
    if (item.status === 'error') return 'danger'
    if (item.status === 'ready' || item.status === 'configured') return isTool(item) && !item.enabled ? 'warning' : 'success'
    if (item.status === 'needs-auth' || (isTool(item) && item.status === 'not-installed')) return 'warning'
    return 'neutral'
  }

  const phaseLabel = (phase: string) => t(PHASE_KEYS[phase] || 'connectors.waiting')
  const detail = items.find((item) => item.id === selected) ?? null

  // Automatically open safe OAuth / CLI authorization URLs once per operation
  // when the user is actively viewing the connector modal (keeping the manual
  // button visible as a fallback if the browser tab was closed or blocked).
  useEffect(() => {
    if (!detail || !detail.operation?.authUrl) return
    const safe = safeConnectorUrl(detail.operation.authUrl)
    if (!safe) return
    const key = `${detail.id}:${detail.operation.id}:${safe}`
    if (openedAuthKeysRef.current.has(key)) return
    openedAuthKeysRef.current.add(key)
    void Promise.resolve(getDesktopHost().shell.open(safe)).catch(() => {})
  }, [detail?.id, detail?.operation?.id, detail?.operation?.authUrl])

  const pluginMcpServerKey =
    detail && isPluginConnector(detail) && detail.enabled && detail.pluginMcpServers?.length
      ? detail.pluginMcpServers.map((srv) => srv.runtimeName).join('\0')
      : ''

  // Load live MCP status for third-party plugins that declare MCP servers.
  useEffect(() => {
    if (!detail || !isPluginConnector(detail) || !detail.enabled || !pluginMcpServerKey) {
      return
    }
    let cancelled = false
    const runtimeNames = pluginMcpServerKey.split('\0').filter(Boolean)
    const state = useSessionStore.getState() as {
      sessions?: Array<{ id: string; workDir?: string }>
      activeSessionId?: string | null
    }
    const activeSession = state.sessions?.find((session) => session.id === state.activeSessionId)
    const cwd = detail.pluginProjectPath || activeSession?.workDir || undefined
    for (const runtimeName of runtimeNames) {
      if (activePluginMcpAuthRef.current.has(runtimeName)) continue
      setPluginMcpStates((prev) => ({
        ...prev,
        [runtimeName]: { ...prev[runtimeName], loading: true },
      }))
      void mcpApi.status(runtimeName, cwd)
        .then(({ server }) => {
          if (cancelled || !mountedRef.current) return
          setPluginMcpStates((prev) => ({
            ...prev,
            [runtimeName]: {
              ...prev[runtimeName],
              status: server.status,
              loading: false,
              error: server.status === 'failed' ? server.statusDetail : undefined,
            },
          }))
        })
        .catch(() => {
          if (cancelled || !mountedRef.current) return
          setPluginMcpStates((prev) => ({
            ...prev,
            [runtimeName]: {
              ...prev[runtimeName],
              status: prev[runtimeName]?.status ?? 'unknown',
              loading: false,
            },
          }))
        })
    }
    return () => {
      cancelled = true
    }
  }, [detail?.id, detail?.enabled, detail?.pluginProjectPath, pluginMcpServerKey])

  const initConfigForItem = (item: ConnectorDto): ConnectorConfiguration => {
    if (!item.configuredFields) return {}
    const initial: ConnectorConfiguration = {}
    const secretKeys = new Set(item.userConfigFields?.filter((f) => f.sensitive).map((f) => f.key) ?? [])
    for (const [key, value] of Object.entries(item.configuredFields)) {
      if (!secretKeys.has(key)) initial[key] = value
    }
    return initial
  }

  const resolveInitialAuthMode = (item?: ConnectorDto): RemoteConnectorAuthMode | undefined => {
    if (!item?.availableAuthModes?.length) return undefined
    const candidate = item.selectedAuthMode ?? item.authType
    if (candidate === 'none' || candidate === 'oauth' || candidate === 'api-key') {
      return candidate
    }
    return item.availableAuthModes[0]
  }

  const showDetail = (item: ConnectorDto) => {
    if (selected !== item.id) {
      resetPluginMcpAuthorizationSession(true)
      setConfiguration(initConfigForItem(item))
      setSelectedAuthMode(resolveInitialAuthMode(item))
      setInvalidFields({})
      setLocalError(null)
    }
    setSelected(item.id)
  }

  const closeDetail = () => {
    resetPluginMcpAuthorizationSession(true)
    setSelected(null)
    setSelectedAuthMode(undefined)
    setConfiguration({})
    setInvalidFields({})
    setLocalError(null)
  }

  // Opened from the composer at one connector: its detail shows as soon as the
  // catalog has it (the modal reads `items`, so an early id simply waits).
  useEffect(() => {
    if (!focusConnectorId) return
    resetPluginMcpAuthorizationSession(true)
    const target = items.find((item) => item.id === focusConnectorId)
    setConfiguration(target ? initConfigForItem(target) : {})
    setSelectedAuthMode(resolveInitialAuthMode(target))
    setInvalidFields({})
    setLocalError(null)
    setSelected(focusConnectorId)
    onFocusHandled?.()
  }, [focusConnectorId, onFocusHandled, items])

  const handleAuthModeChange = (nextMode: RemoteConnectorAuthMode) => {
    setSelectedAuthMode(nextMode)
    setInvalidFields({})
    setLocalError(null)
  }

  const handleConfigChange = (key: string, value: ConnectorConfigurationValue) => {
    setConfiguration((state) => ({ ...state, [key]: value }))
    setInvalidFields((state) => {
      if (!(key in state)) return state
      const next = { ...state }
      delete next[key]
      return next
    })
  }

  const requestAction = (item: ConnectorDto, action: ConnectorAction, fromDetail = false) => {
    if (!(management && action === 'remove' && !fromDetail)) showDetail(item)
    const activeAuthMode = item.id === selected ? selectedAuthMode : resolveInitialAuthMode(item)
    const effectiveAuthType = getEffectiveAuthMode(item, activeAuthMode)
    const fields = isTool(item) ? [] : getEffectiveConfigFields(item, activeAuthMode)
    const configAction = action === 'prepare' || action === 'authenticate'
    // Updating an already-installed connector runs `prepare` without changing
    // saved credentials; sending pre-populated non-sensitive fields there fails
    // the server guard ("Use authentication to change credentials on an installed connector").
    const sendConfigOnAction = action === 'authenticate' || (action === 'prepare' && !item.installed)
    if (fields.length && sendConfigOnAction && !fromDetail) return
    const values = fromDetail && sendConfigOnAction ? configuration : {}
    const isBuiltinRemotePrepareWithAuthType = Boolean(
      action === 'prepare'
      && !item.installed
      && !isTool(item)
      && !isCustomConnector(item)
      && !isPluginConnector(item)
      && item.transport === 'mcp'
      && effectiveAuthType !== undefined,
    )
    const requiresFieldValidation = Boolean(
      fields.length
      && configAction
      && (action === 'authenticate' || (isBuiltinRemotePrepareWithAuthType && effectiveAuthType === 'api-key')),
    )
    if (requiresFieldValidation) {
      // Any typed field selects the "replace the stored credential" path, so
      // every required setup field must be complete. An entirely blank form is
      // only valid when a credential is already stored; otherwise the missing
      // fields are reported instead of submitting an empty configuration.
      const entered = Object.values(values).some(isConfigValueEntered)
      const savedSecrets = new Set(item.configuredSecretKeys ?? [])
      const missing: Record<string, string> = {}
      if (entered || !hasStoredCredentials(item, activeAuthMode)) {
        for (const field of fields) {
          if (field.required === false) continue
          if (field.type === 'boolean') continue
          if (field.default !== undefined && isConfigValueEntered(field.default)) continue
          const val = values[field.key]
          const hasValue = isConfigValueEntered(val)
          const canKeepSavedSecret = Boolean(
            (item.userConfigFields?.length || item.alternateConfigFields?.['api-key']?.length)
            && field.sensitive
            && savedSecrets.has(field.key),
          )
          const canKeepSavedNonSecret = Boolean(
            !field.sensitive
            && !(field.key in values)
            && isConfigValueEntered(item.configuredFields?.[field.key]),
          )
          if (!hasValue && !canKeepSavedSecret && !canKeepSavedNonSecret) {
            missing[field.key] = t('connectors.fieldRequired')
          }
        }
      }
      setInvalidFields(missing)
      if (Object.keys(missing).length > 0) return
    }
    const nonemptyValues: ConnectorConfiguration = {}
    for (const [key, value] of Object.entries(values)) {
      if (typeof value === 'string') {
        if (value.trim()) nonemptyValues[key] = value
      } else if (typeof value === 'number') {
        if (Number.isFinite(value)) nonemptyValues[key] = value
      } else if (typeof value === 'boolean') {
        nonemptyValues[key] = value
      }
    }
    const options: ConnectorActionOptions = {
      ...(Object.keys(nonemptyValues).length ? { configuration: nonemptyValues } : {}),
      ...(configAction && item.availableAuthModes?.length && activeAuthMode ? { authMode: activeAuthMode } : {}),
      ...(isBuiltinRemotePrepareWithAuthType ? { autoAuthenticate: true } : {}),
    }
    if ((!isTool(item) && item.credentialMode === 'shared' && (action === 'authenticate' || action === 'check')) || action === 'remove') {
      setConfirmation({ item, action, options })
    } else {
      void act(item.id, action, options)
      if (action === 'deactivate') {
        setConfiguration({})
      } else {
        // Clear sensitive inputs after dispatch while keeping non-sensitive
        // fields populated across prepare -> authenticate flows in the modal.
        const secretKeys = new Set(fields.filter((field) => field.sensitive).map((field) => field.key))
        setConfiguration((current) => {
          const next: ConnectorConfiguration = {}
          for (const [key, value] of Object.entries(current)) {
            if (!secretKeys.has(key)) next[key] = value
          }
          return next
        })
      }
    }
  }

  const openUrl = async (url: string) => {
    const safe = safeConnectorUrl(url)
    if (!safe) { setLocalError(t('connectors.invalidUrl')); return }
    try { await getDesktopHost().shell.open(safe) } catch { setLocalError(t('connectors.openFailed')) }
  }

  const start = async (item: ConnectorDto) => {
    setStarting(true)
    try {
      const id = await useSessionStore.getState().createSession()
      useChatStore.getState().setComposerDraft(id, { input: nativeText(item, 'example'), attachments: [] })
      useSessionStore.getState().setActiveSession(id)
      useTabStore.getState().openTab(id, t('sidebar.newSession'))
    } catch { setLocalError(t('connectors.startFailed')) } finally { setStarting(false) }
  }

  const handleApproveTrust = async (item: ConnectorDto) => {
    try {
      await approveTrust(item.id, item.configHash)
      addToast({ type: 'success', message: t('connectors.trust.approvedToast', { name: name(item) }) })
    } catch (err) {
      setLocalError(err instanceof Error ? err.message : String(err))
    }
  }

  const handleToggleTool = async (item: ConnectorDto, toolName: string, enabled: boolean) => {
    const currentDisabled = new Set(item.disabledTools ?? [])
    if (enabled) currentDisabled.delete(toolName)
    else currentDisabled.add(toolName)
    await updateTools(item.id, [...currentDisabled])
  }

  const resolvePluginSessionContext = () => {
    const state = useSessionStore.getState() as {
      sessions?: Array<{ id: string; workDir?: string }>
      activeSessionId?: string | null
    }
    const activeSessionId = state.activeSessionId || undefined
    const activeSession = state.sessions?.find((session) => session.id === activeSessionId)
    return {
      cwd: activeSession?.workDir || undefined,
      sessionId: activeSessionId,
    }
  }

  const resolvePluginTarget = (item: ConnectorDto) => {
    const { cwd: sessionCwd, sessionId } = resolvePluginSessionContext()
    const scope = item.pluginScope ?? 'user'
    const cwd = item.pluginProjectPath || sessionCwd || undefined
    const mutationCwd = scope === 'project' || scope === 'local' ? cwd : undefined
    return { scope, cwd, mutationCwd, sessionId }
  }

  const handleSavePluginOptions = async (item: ConnectorDto) => {
    setLocalError(null)
    const fields = getEffectiveConfigFields(item)
    const payloadValues: ConnectorConfiguration = {}
    for (const field of fields) {
      const value = configuration[field.key]
      if (field.sensitive && typeof value === 'string' && value.trim() === '') continue
      if (typeof value === 'string') {
        if (value.trim()) payloadValues[field.key] = value
      } else if (typeof value === 'number') {
        if (Number.isFinite(value)) payloadValues[field.key] = value
      } else if (typeof value === 'boolean') {
        payloadValues[field.key] = value
      }
    }
    const { cwd, sessionId } = resolvePluginTarget(item)
    try {
      await pluginsApi.savePluginOptions({ id: item.pluginId, values: payloadValues, cwd })
      await Promise.resolve(pluginsApi.reload?.(cwd, sessionId)).catch(() => {})
      addToast({ type: 'success', message: t('settings.plugins.optionsSaved', { name: name(item) }) })
      const secretKeys = new Set(fields.filter((field) => field.sensitive).map((field) => field.key))
      setConfiguration((current) => {
        const next: ConnectorConfiguration = {}
        for (const [key, value] of Object.entries(current)) {
          if (!secretKeys.has(key)) next[key] = value
        }
        return next
      })
      await refresh()
    } catch (err) {
      setLocalError(err instanceof Error ? err.message : t('settings.plugins.optionsSaveFailed'))
    }
  }

  const handleTogglePlugin = async (item: ConnectorDto, enabled: boolean) => {
    setLocalError(null)
    setPluginActionPending((state) => ({ ...state, [item.id]: true }))
    const { scope, cwd, mutationCwd, sessionId } = resolvePluginTarget(item)
    const payload = {
      id: item.pluginId,
      scope,
      cwd: mutationCwd,
    }
    try {
      if (enabled) {
        await pluginsApi.enable(payload)
      } else {
        await pluginsApi.disable(payload)
      }
      await Promise.resolve(pluginsApi.reload?.(cwd, sessionId)).catch(() => {})
      addToast({
        type: 'success',
        message: t(enabled ? 'connectors.plugin.enabledToast' : 'connectors.plugin.disabledToast', {
          name: name(item),
        }),
      })
      await refresh()
      void usePluginStore.getState().fetchPlugins?.(cwd)
    } catch (err) {
      const message = err instanceof Error ? err.message : t('connectors.plugin.actionFailed')
      setLocalError(message)
      addToast({ type: 'error', message })
    } finally {
      setPluginActionPending((state) => ({ ...state, [item.id]: false }))
    }
  }

  const handleConfirmUninstallPlugin = async () => {
    if (!uninstallPluginTarget) return
    const target = uninstallPluginTarget
    setUninstallingPlugin(true)
    setLocalError(null)
    const { scope, cwd, mutationCwd, sessionId } = resolvePluginTarget(target)
    try {
      await pluginsApi.uninstall({
        id: target.pluginId,
        scope,
        keepData: false,
        cwd: mutationCwd,
      })
      await Promise.resolve(pluginsApi.reload?.(cwd, sessionId)).catch(() => {})
      addToast({
        type: 'success',
        message: t('connectors.plugin.uninstalledToast', { name: name(target) }),
      })
      if (selected === target.id) closeDetail()
      setUninstallPluginTarget(null)
      await refresh()
      void usePluginStore.getState().fetchPlugins?.(cwd)
    } catch (err) {
      const message = err instanceof Error ? err.message : t('connectors.plugin.actionFailed')
      setLocalError(message)
      addToast({ type: 'error', message })
    } finally {
      setUninstallingPlugin(false)
    }
  }

  const handleManagePlugin = (item: ConnectorDto) => {
    const { cwd } = resolvePluginTarget(item)
    closeDetail()
    useUIStore.getState().setPendingSettingsTab('plugins')
    useTabStore.getState().openTab(SETTINGS_TAB_ID, t('sidebar.settings'), 'settings')
    void usePluginStore.getState().fetchPluginDetail(item.pluginId, cwd)
  }

  const clearPluginMcpPollTimer = (runtimeName: string) => {
    const existing = pluginMcpPollTimersRef.current.get(runtimeName)
    if (existing) {
      clearTimeout(existing)
      pluginMcpPollTimersRef.current.delete(runtimeName)
    }
  }

  const handleAuthorizePluginMcp = async (item: ConnectorDto, server: ConnectorPluginMcpServer) => {
    const { cwd, sessionId } = resolvePluginTarget(item)
    const runtimeName = server.runtimeName
    const sessionGen = pluginMcpSessionGenRef.current
    const isSessionActive = () => mountedRef.current && pluginMcpSessionGenRef.current === sessionGen
    clearPluginMcpPollTimer(runtimeName)
    activePluginMcpAuthRef.current.set(runtimeName, { cwd })
    let openedUrl = false

    const maybeOpen = async (url?: string) => {
      if (!url || openedUrl || !isSessionActive()) return
      const safe = safeConnectorUrl(url)
      if (!safe) return
      openedUrl = true
      try {
        await getDesktopHost().shell.open(safe)
      } catch {
        // Keep manual Open Auth Page fallback visible.
      }
    }

    setPluginMcpStates((prev) => ({
      ...prev,
      [runtimeName]: { ...prev[runtimeName], authorizing: true, authUrl: undefined, error: undefined },
    }))

    const poll = (attemptsLeft: number) => {
      if (!isSessionActive() || attemptsLeft <= 0) {
        activePluginMcpAuthRef.current.delete(runtimeName)
        if (isSessionActive()) {
          setPluginMcpStates((prev) => ({
            ...prev,
            [runtimeName]: { ...prev[runtimeName], authorizing: false, authUrl: undefined },
          }))
        }
        return
      }
      const timer = setTimeout(async () => {
        pluginMcpPollTimersRef.current.delete(runtimeName)
        if (!isSessionActive()) return
        try {
          const status = await mcpApi.getMcpAuthorizeStatus(runtimeName, cwd)
          if (!isSessionActive()) return
          if (status.authUrl) {
            setPluginMcpStates((prev) => ({
              ...prev,
              [runtimeName]: { ...prev[runtimeName], authUrl: status.authUrl },
            }))
            await maybeOpen(status.authUrl)
            if (!isSessionActive()) return
          }
          if (status.status === 'authorized' || status.status === 'connected') {
            activePluginMcpAuthRef.current.delete(runtimeName)
            setPluginMcpStates((prev) => ({
              ...prev,
              [runtimeName]: {
                ...prev[runtimeName],
                authorizing: false,
                authUrl: undefined,
                status: status.server?.status ?? 'connected',
                error: undefined,
              },
            }))
            await refresh()
            return
          }
          if (status.status === 'failed' || status.status === 'error') {
            activePluginMcpAuthRef.current.delete(runtimeName)
            setPluginMcpStates((prev) => ({
              ...prev,
              [runtimeName]: {
                ...prev[runtimeName],
                authorizing: false,
                authUrl: undefined,
                status: 'failed',
                error: status.error || t('connectors.error.setupFailed'),
              },
            }))
            return
          }
          if (status.status === 'idle') {
            activePluginMcpAuthRef.current.delete(runtimeName)
            setPluginMcpStates((prev) => ({
              ...prev,
              [runtimeName]: { ...prev[runtimeName], authorizing: false, authUrl: undefined },
            }))
            return
          }
          poll(attemptsLeft - 1)
        } catch (err) {
          activePluginMcpAuthRef.current.delete(runtimeName)
          if (!isSessionActive()) return
          setPluginMcpStates((prev) => ({
            ...prev,
            [runtimeName]: {
              ...prev[runtimeName],
              authorizing: false,
              authUrl: undefined,
              error: err instanceof Error ? err.message : String(err),
            },
          }))
        }
      }, 1500)
      pluginMcpPollTimersRef.current.set(runtimeName, timer)
    }

    try {
      const started = await mcpApi.startMcpAuthorize(runtimeName, cwd, sessionId)
      if (!isSessionActive()) return
      if (started.authUrl) {
        setPluginMcpStates((prev) => ({
          ...prev,
          [runtimeName]: { ...prev[runtimeName], authUrl: started.authUrl },
        }))
        await maybeOpen(started.authUrl)
        if (!isSessionActive()) return
      }
      if (started.status === 'authorized' || started.status === 'connected') {
        activePluginMcpAuthRef.current.delete(runtimeName)
        setPluginMcpStates((prev) => ({
          ...prev,
          [runtimeName]: {
            ...prev[runtimeName],
            authorizing: false,
            authUrl: undefined,
            status: started.server?.status ?? 'connected',
            error: undefined,
          },
        }))
        await refresh()
        return
      }
      if (started.status === 'failed' || started.status === 'error') {
        activePluginMcpAuthRef.current.delete(runtimeName)
        setPluginMcpStates((prev) => ({
          ...prev,
          [runtimeName]: {
            ...prev[runtimeName],
            authorizing: false,
            authUrl: undefined,
            status: 'failed',
            error: started.error || t('connectors.error.setupFailed'),
          },
        }))
        return
      }
      poll(80)
    } catch (err) {
      activePluginMcpAuthRef.current.delete(runtimeName)
      if (!isSessionActive()) return
      setPluginMcpStates((prev) => ({
        ...prev,
        [runtimeName]: {
          ...prev[runtimeName],
          authorizing: false,
          authUrl: undefined,
          status: 'failed',
          error: err instanceof Error ? err.message : String(err),
        },
      }))
    }
  }

  const handleReconnectPluginMcp = async (item: ConnectorDto, server: ConnectorPluginMcpServer) => {
    const { cwd, sessionId } = resolvePluginTarget(item)
    const runtimeName = server.runtimeName
    const sessionGen = pluginMcpSessionGenRef.current
    setPluginMcpStates((prev) => ({
      ...prev,
      [runtimeName]: { ...prev[runtimeName], loading: true, error: undefined },
    }))
    try {
      const result = await mcpApi.reconnect(runtimeName, cwd, sessionId)
      if (!mountedRef.current || pluginMcpSessionGenRef.current !== sessionGen) return
      setPluginMcpStates((prev) => ({
        ...prev,
        [runtimeName]: {
          ...prev[runtimeName],
          loading: false,
          status: result.server.status,
          error: result.server.status === 'failed' ? result.server.statusDetail : undefined,
        },
      }))
      await refresh()
    } catch (err) {
      if (!mountedRef.current || pluginMcpSessionGenRef.current !== sessionGen) return
      setPluginMcpStates((prev) => ({
        ...prev,
        [runtimeName]: {
          ...prev[runtimeName],
          loading: false,
          status: 'failed',
          error: err instanceof Error ? err.message : String(err),
        },
      }))
    }
  }

  const handleConfirmDeleteCustom = async () => {
    if (!deleteTarget) return
    setDeletingCustom(true)
    try {
      await deleteCustom(deleteTarget.id)
      if (selected === deleteTarget.id) closeDetail()
      setDeleteTarget(null)
    } catch (err) {
      setLocalError(err instanceof Error ? err.message : String(err))
    } finally {
      setDeletingCustom(false)
    }
  }

  const inMode = (item: ConnectorDto) => {
    if (mode === 'skills') return isTool(item) && !TOOL_PLUGIN_IDS.has(item.id)
    if (scopeFilter === 'connectors') return !isTool(item) && !isPluginConnector(item)
    if (scopeFilter === 'plugins') return isPluginConnector(item) || TOOL_PLUGIN_IDS.has(item.id)
    return !isTool(item) || TOOL_PLUGIN_IDS.has(item.id) || isCustomConnector(item) || isPluginConnector(item)
  }

  const matchesScopeInManagement = (item: ConnectorDto) => {
    if (scopeFilter === 'connectors') return !isTool(item) && !isPluginConnector(item)
    if (scopeFilter === 'plugins') return isPluginConnector(item) || TOOL_PLUGIN_IDS.has(item.id)
    return true
  }

  const availableCategories = CATEGORIES.filter((value) =>
    items.some((item) => inMode(item) && (item.category || 'office') === value),
  )

  const visible = items.filter((item) => {
    const matchesQuery = `${name(item)} ${nativeText(item, 'description')} ${item.packageName} ${(item.capabilities || []).join(' ')}`
      .toLowerCase()
      .includes((externalQuery ?? query).toLowerCase())
    if (management) {
      return matchesQuery
        && matchesScopeInManagement(item)
        && (item.installed || !!item.operation || !!pending[item.id] || isCustomConnector(item) || isPluginConnector(item))
    }
    return matchesQuery && inMode(item)
      && (mode === 'skills' || region === 'all' || (!isTool(item) && !isCustomConnector(item) && !isPluginConnector(item) && (item.region || (['feishu', 'dingtalk', 'wecom'].includes(item.id) ? 'china' : 'global')) === region))
      && (filter === 'all' || item.installed)
      && (installedFilter === 'all' || (installedFilter === 'installed' ? item.installed : !item.installed && item.supported))
      && (category === 'all' || (item.category || 'office') === category)
  })

  const rowBadges = (item: ConnectorDto): ConnectorRowBadge[] | undefined => {
    const result: ConnectorRowBadge[] = []
    if (isCustomConnector(item)) {
      result.push({ label: t('connectors.source.custom'), variant: 'outline' })
    } else if (isPluginConnector(item)) {
      result.push({ label: t('connectors.source.plugin'), variant: 'outline' })
    }
    if (needsTrustApproval(item)) {
      result.push({
        label: t(item.trustState === 'stale' ? 'connectors.trust.stale' : 'connectors.trust.approvalRequired'),
        tone: 'warning',
        variant: 'soft',
      })
    }
    return result.length > 0 ? result : undefined
  }

  const searchPlaceholderKey: TranslationKey = mode === 'skills'
    ? 'extensions.searchSkills'
    : scopeFilter === 'connectors'
      ? 'extensions.searchConnectors'
      : scopeFilter === 'plugins'
        ? 'extensions.searchPlugins'
        : 'extensions.searchAll'

  const headingKey: TranslationKey = mode === 'skills'
    ? 'extensions.skills'
    : scopeFilter === 'connectors'
      ? 'extensions.connectors'
      : scopeFilter === 'plugins'
        ? 'extensions.plugins'
        : 'extensions.all'

  return (
    <section className={`${embedded || !scrollContainer ? '' : 'scrollbar-autohide h-full overflow-y-auto'} bg-[var(--color-surface)] text-[var(--color-text-primary)]`}>
      <div className={embedded ? 'py-4' : cx(EXTENSION_PAGE_COLUMN, scrollContainer ? 'pb-10 pt-5' : 'pb-6 pt-5')}>
        <h2 className="sr-only">{t(headingKey)}</h2>
        <header className={embedded ? '' : 'mb-4'}>
          {embedded && <h2 className="mb-3 text-[13px] font-semibold text-[var(--color-text-secondary)]">{t('extensions.featuredSkills')}</h2>}
          {!embedded && (
            <>
              <div className="flex flex-wrap items-center gap-2">
                <SearchField
                  size="md"
                  value={query}
                  onChange={handleQueryChange}
                  label={t(searchPlaceholderKey)}
                  placeholder={t(searchPlaceholderKey)}
                  clearLabel={t('connectors.clear')}
                  containerClassName="min-w-[220px] flex-1"
                />
                {!management && (
                  <div className="flex flex-wrap items-center gap-2">
                    {mode === 'plugins' && scopeFilter !== 'plugins' && (
                      <Dropdown<'all' | 'china' | 'global'>
                        portal
                        width={200}
                        label={t('connectors.region')}
                        value={region}
                        onChange={setRegion}
                        items={[
                          { value: 'all', label: t('connectors.region.all') },
                          { value: 'china', label: t('connectors.region.china') },
                          { value: 'global', label: t('connectors.region.global') },
                        ]}
                        trigger={(
                          <FilterChipTrigger
                            label={t('connectors.region')}
                            value={t(`connectors.region.${region}`)}
                            active={region !== 'all'}
                          />
                        )}
                      />
                    )}
                    <Dropdown<string>
                      portal
                      width={220}
                      label={t('extensions.categories')}
                      value={category}
                      onChange={setCategory}
                      items={[
                        { value: 'all', label: t('connectors.all') },
                        ...availableCategories.map((value) => ({
                          value,
                          label: t(`connectors.category.${value}` as TranslationKey),
                        })),
                      ]}
                      trigger={(
                        <FilterChipTrigger
                          label={t('extensions.categories')}
                          value={category === 'all' ? t('connectors.all') : t(`connectors.category.${category}` as TranslationKey)}
                          active={category !== 'all'}
                        />
                      )}
                    />
                    <button
                      type="button"
                      aria-pressed={filter === 'added'}
                      onClick={() => setFilter((value) => (value === 'added' ? 'all' : 'added'))}
                      className={cx(
                        'v6c-pressable inline-flex h-8 items-center gap-1.5 rounded-[var(--radius-control)] border px-2.5 text-[13px] font-medium transition-[background-color,color,border-color,box-shadow] duration-150 ease-out focus-visible:outline-none focus-visible:shadow-[var(--shadow-focus-ring)] motion-reduce:transition-none',
                        filter === 'added'
                          ? 'border-[var(--color-outline)] bg-[var(--color-surface-selected)] text-[var(--color-text-primary)]'
                          : 'v6c-raised border-[var(--color-border)] text-[var(--color-text-secondary)] hover:border-[var(--color-outline)] hover:text-[var(--color-text-primary)]',
                      )}
                    >
                      {filter === 'added' && (
                        <Check size={13} strokeWidth={1.75} aria-hidden="true" className="text-[var(--color-brand)]" />
                      )}
                      <span>{t('connectors.added')}</span>
                    </button>
                    {activeFilters.length > 0 && (
                      <Button size="sm" variant="ghost" onClick={resetFilters}>
                        {t('connectors.resetFilters')}
                      </Button>
                    )}
                  </div>
                )}
              </div>
            </>
          )}
        </header>

        {(error || localError) && (!detail || confirmation) && (
          <div id="connector-error" className="mb-4">
            <ErrorState
              size="sm"
              title={t('connectors.loadFailed')}
              detail={localError || error}
              onRetry={() => { setLocalError(null); void refresh() }}
              retryLabel={t('connectors.retry')}
            />
          </div>
        )}

        {loading ? (
          <div role="status" aria-label={t('connectors.loading')} className={EXTENSION_CARD_GRID}>
            {Array.from({ length: 8 }, (_, index) => (
              <div key={index} className="v6c-glass-card flex min-h-[104px] items-start gap-3 rounded-[var(--radius-lg)] border border-[var(--color-border)] p-4">
                <Skeleton shape="block" width="40px" height="40px" />
                <div className="flex-1 space-y-2 pt-1">
                  <Skeleton width="40%" />
                  <Skeleton />
                  <Skeleton width="72%" />
                </div>
              </div>
            ))}
          </div>
        ) : visible.length ? (
          <div className={EXTENSION_CARD_GRID}>
            {visible.map((item) => (
              <ConnectorRow
                key={item.id}
                id={item.id}
                name={name(item)}
                description={nativeText(item, 'description')}
                source={item.source}
                kind={isTool(item) && mode !== 'skills' && !isPluginConnector(item) ? t('connectors.toolKind') : undefined}
                badges={rowBadges(item)}
                status={!item.supported
                  ? t('connectors.unsupported')
                  : needsTrustApproval(item)
                    ? undefined
                    : item.installed || item.operation || item.status === 'error'
                      ? statusLabel(item)
                      : undefined}
                statusTone={statusTone(item)}
                added={item.installed || !!item.operation || management}
                actionLabel={t('connectors.details')}
                action={management && !item.operation ? (
                  isPluginConnector(item) ? (
                    <div className="flex shrink-0 items-center gap-1.5">
                      <Button
                        size="sm"
                        variant="secondary"
                        loading={Boolean(pluginActionPending[item.id])}
                        disabled={Boolean(pluginActionPending[item.id])}
                        onClick={() => void handleTogglePlugin(item, !item.enabled)}
                      >
                        {t(item.enabled ? 'settings.plugins.disable' : 'settings.plugins.enable')}
                      </Button>
                      <Button
                        size="sm"
                        variant="danger-ghost"
                        disabled={Boolean(pluginActionPending[item.id])}
                        onClick={() => setUninstallPluginTarget(item)}
                      >
                        {t('settings.plugins.uninstall')}
                      </Button>
                    </div>
                  ) : (item.installed || item.removable) ? (
                    <Button
                      size="sm"
                      variant="secondary"
                      disabled={pending[item.id]}
                      onClick={() => item.removable ? setDeleteTarget(item) : requestAction(item, 'remove')}
                    >
                      {t(item.removable ? 'connectors.detail.delete' : 'market.uninstall.action')}
                    </Button>
                  ) : undefined
                ) : undefined}
                onDetails={() => showDetail(item)}
                onAction={() => showDetail(item)}
              />
            ))}
          </div>
        ) : (
          <EmptyState
            variant="plain"
            size="md"
            title={t('extensions.empty')}
            description={t(
              management
                ? (externalQuery ?? query).trim() ? 'connectors.emptySearch' : 'connectors.emptyAdded'
                : scopeFilter === 'plugins' && !(externalQuery ?? query).trim() && activeFilters.length === 0
                  ? 'connectors.pluginsEmptyHint'
                  : filter === 'added' ? 'connectors.emptyAdded' : 'connectors.emptySearch',
            )}
            action={embedded || management
              ? undefined
              : scopeFilter === 'plugins' && onOpenMarketplaces && !(externalQuery ?? query).trim() && activeFilters.length === 0
                ? { label: t('connectors.openMarketplaces'), variant: 'secondary', onClick: onOpenMarketplaces }
                : { label: t('connectors.resetFilters'), variant: 'secondary', onClick: () => { setFilter('all'); setCategory('all'); setRegion('all'); handleQueryChange('') } }}
          />
        )}
      </div>

      <ConnectorDetailModal
        detail={detail}
        open={!!detail && !confirmation && !deleteTarget && !uninstallPluginTarget && !editingCustom}
        mode={mode}
        error={error}
        localError={localError}
        pending={detail ? Boolean(pending[detail.id]) : false}
        pluginPending={detail ? Boolean(pluginActionPending[detail.id]) : false}
        starting={starting}
        configuration={configuration}
        invalidFields={invalidFields}
        selectedAuthMode={selectedAuthMode}
        onAuthModeChange={handleAuthModeChange}
        name={name}
        nativeText={nativeText}
        isTool={isTool}
        statusLabel={statusLabel}
        statusTone={statusTone}
        phaseLabel={phaseLabel}
        onClose={closeDetail}
        onConfigChange={handleConfigChange}
        onRequestAction={requestAction}
        onDirectAction={(id, action) => void act(id, action)}
        onStart={(item) => void start(item)}
        onOpenUrl={(url) => void openUrl(url)}
        onApproveTrust={handleApproveTrust}
        onToggleTool={handleToggleTool}
        onEditCustom={(item) => setEditingCustom(item)}
        onDeleteCustom={(item) => setDeleteTarget(item)}
        onSavePluginOptions={handleSavePluginOptions}
        onTogglePlugin={handleTogglePlugin}
        onUninstallPlugin={(item) => setUninstallPluginTarget(item)}
        onManagePlugin={handleManagePlugin}
        pluginMcpStates={pluginMcpStates}
        onAuthorizePluginMcp={(item, srv) => void handleAuthorizePluginMcp(item, srv)}
        onReconnectPluginMcp={(item, srv) => void handleReconnectPluginMcp(item, srv)}
      />

      <CustomConnectorModal
        open={!!editingCustom}
        editingConnector={editingCustom}
        onClose={() => setEditingCustom(null)}
        onSaved={(saved) => {
          setEditingCustom(null)
          setSelected(saved.id)
        }}
      />

      <ConfirmDialog
        open={!!confirmation}
        onClose={() => setConfirmation(null)}
        title={t('connectors.confirm')}
        body={confirmation?.action === 'remove'
          ? t(confirmation && isTool(confirmation.item) ? 'connectors.toolsRemoveInfo' : 'connectors.removeInfo')
          : t('connectors.shared')}
        confirmLabel={t('connectors.continue')}
        cancelLabel={t('common.cancel')}
        confirmVariant="primary"
        onConfirm={() => {
          if (confirmation) void act(confirmation.item.id, confirmation.action, { ...confirmation.options, acknowledgeSharedCredentials: true })
          setConfiguration({})
          setConfirmation(null)
        }}
      />

      <ConfirmDialog
        open={!!deleteTarget}
        onClose={() => { if (!deletingCustom) setDeleteTarget(null) }}
        title={t('connectors.detail.delete')}
        body={deleteTarget ? t('connectors.detail.deleteConfirm', { name: name(deleteTarget) }) : ''}
        confirmLabel={t('connectors.detail.delete')}
        cancelLabel={t('common.cancel')}
        confirmVariant="danger"
        loading={deletingCustom}
        onConfirm={() => void handleConfirmDeleteCustom()}
      />

      <ConfirmDialog
        open={!!uninstallPluginTarget}
        onClose={() => { if (!uninstallingPlugin) setUninstallPluginTarget(null) }}
        title={t('settings.plugins.uninstall')}
        body={uninstallPluginTarget ? t('settings.plugins.confirmUninstall', { name: name(uninstallPluginTarget) }) : ''}
        confirmLabel={t('settings.plugins.uninstall')}
        cancelLabel={t('common.cancel')}
        confirmVariant="danger"
        loading={uninstallingPlugin}
        onConfirm={() => void handleConfirmUninstallPlugin()}
      />
    </section>
  )
}
