import { useEffect, useId, useMemo, useRef, useState } from 'react'
import {
  BookOpen,
  ChevronDown,
  ChevronRight,
  CircleAlert,
  CircleCheck,
  Cloud,
  CloudUpload,
  Monitor,
  Pencil,
  Plus,
  PowerOff,
  RefreshCw,
  Trash2,
  TriangleAlert,
} from 'lucide-react'
import { api } from '@/api/client'
import { RemoteSyncWizardModal } from '@/components/settings/RemoteSyncWizardModal'
import { ServerHostModeSection } from '@/components/settings/ServerHostModeSection'
import {
  ServerSetupGuideModal,
  type ServerSetupGuideTab,
} from '@/components/settings/ServerSetupGuideModal'
import { SettingsHelp } from '@/components/settings/SettingsHelp'
import {
  SettingsBlock,
  SettingsGroup,
  SettingsPageHeader,
  SettingsRow,
  SettingsSection,
} from '@/components/settings/SettingsSection'
import { Badge, StatusDot, type Tone } from '@/components/ui/Badge'
import { Button } from '@/components/ui/Button'
import { Checkbox } from '@/components/ui/Checkbox'
import { ConfirmDialog } from '@/components/ui/ConfirmDialog'
import { IconButton } from '@/components/ui/IconButton'
import { Input } from '@/components/ui/Input'
import { Modal } from '@/components/ui/Modal'
import { useTranslation } from '@/i18n'
import { getDesktopHost } from '@/lib/desktopHost'
import {
  LOCAL_SERVER_PROFILE_ID,
  isInsecurePublicHttpServerUrl,
  normalizeServerProfileUrl,
  parseServerConnectInput,
} from '@/lib/desktopHost/serverProfileConfiguration'
import type { ServerConnectionTestResult, ServerProfileSummary } from '@/lib/desktopHost/types'
import { useServerConnectionStore } from '@/stores/serverConnectionStore'
import { useUIStore } from '@/stores/uiStore'

const ICON_STROKE = 1.75

type EditorState = {
  open: boolean
  profile: ServerProfileSummary | null
  quickPaste: string
  pairing: boolean
  manualExpanded: boolean
  switchAfterSave: boolean
  name: string
  baseUrl: string
  token: string
  defaultWorkDir: string
  saving: boolean
  testing: boolean
  error: string | null
  testResult: ServerConnectionTestResult | null
}

const INITIAL_EDITOR_STATE: EditorState = {
  open: false,
  profile: null,
  quickPaste: '',
  pairing: false,
  manualExpanded: false,
  switchAfterSave: true,
  name: '',
  baseUrl: '',
  token: '',
  defaultWorkDir: '',
  saving: false,
  testing: false,
  error: null,
  testResult: null,
}

export function ServerConnectionSettings() {
  const t = useTranslation()
  const activeProfileId = useServerConnectionStore((s) => s.activeProfileId)
  const activeMode = useServerConnectionStore((s) => s.activeMode)
  const localSidecarRunning = useServerConnectionStore((s) => s.localSidecarRunning)
  const profiles = useServerConnectionStore((s) => s.profiles)
  const connectionStatus = useServerConnectionStore((s) => s.connectionStatus)
  const lastError = useServerConnectionStore((s) => s.lastError)
  const latencyMs = useServerConnectionStore((s) => s.latencyMs)
  const serverVersion = useServerConnectionStore((s) => s.serverVersion)
  const protocolVersion = useServerConnectionStore((s) => s.protocolVersion)
  const protocolCompatible = useServerConnectionStore((s) => s.protocolCompatible)
  const hostInfo = useServerConnectionStore((s) => s.hostInfo)
  const workspaceRoots = useServerConnectionStore((s) => s.workspaceRoots)
  const insecurePublicHttp = useServerConnectionStore((s) => s.insecurePublicHttp)
  const switching = useServerConnectionStore((s) => s.switching)
  const hydrateFromHost = useServerConnectionStore((s) => s.hydrateFromHost)
  const refreshServerStatus = useServerConnectionStore((s) => s.refreshServerStatus)
  const saveProfile = useServerConnectionStore((s) => s.saveProfile)
  const deleteProfile = useServerConnectionStore((s) => s.deleteProfile)
  const windowsNeedingReconnect = useServerConnectionStore((s) => s.windowsNeedingReconnect)
  const reconnectProfileWindow = useServerConnectionStore((s) => s.reconnectProfileWindow)
  const dismissProfileReconnect = useServerConnectionStore((s) => s.dismissProfileReconnect)
  const testConnection = useServerConnectionStore((s) => s.testConnection)
  const claimPairing = useServerConnectionStore((s) => s.claimPairing)
  const requestSwitchProfile = useServerConnectionStore((s) => s.requestSwitchProfile)
  const stopLocalSidecar = useServerConnectionStore((s) => s.stopLocalSidecar)

  const [editor, setEditor] = useState<EditorState>(INITIAL_EDITOR_STATE)
  const [rowTestResults, setRowTestResults] = useState<Record<string, ServerConnectionTestResult>>({})
  const [testingProfileId, setTestingProfileId] = useState<string | null>(null)
  const [pendingDelete, setPendingDelete] = useState<ServerProfileSummary | null>(null)
  const [deleting, setDeleting] = useState(false)
  const [stoppingLocal, setStoppingLocal] = useState(false)
  const [syncWizardOpen, setSyncWizardOpen] = useState(false)
  const [remoteNeedsOnboardingSync, setRemoteNeedsOnboardingSync] = useState(false)
  const [pendingOnboardingProfileId, setPendingOnboardingProfileId] = useState<string | null>(null)
  const [guideOpen, setGuideOpen] = useState(false)
  const [guideInitialTab, setGuideInitialTab] = useState<ServerSetupGuideTab>('mac-mini')

  const quickPasteInputRef = useRef<HTMLInputElement>(null)
  const tokenInputId = useId()
  const workDirInputId = useId()

  const desktopHost = getDesktopHost()
  const canSyncLocalToRemote = activeMode === 'remote' && Boolean(desktopHost.localSync)

  useEffect(() => {
    void hydrateFromHost()
    void refreshServerStatus()
  }, [hydrateFromHost, refreshServerStatus])

  useEffect(() => {
    if (!canSyncLocalToRemote || connectionStatus !== 'online') {
      setRemoteNeedsOnboardingSync(false)
      return
    }
    let cancelled = false
    void api.get<{ providers?: unknown[] }>('/api/providers')
      .then((res) => {
        if (cancelled) return
        const isEmpty = Array.isArray(res?.providers) && res.providers.length === 0
        setRemoteNeedsOnboardingSync(isEmpty)
        if (isEmpty && pendingOnboardingProfileId && pendingOnboardingProfileId === activeProfileId) {
          setPendingOnboardingProfileId(null)
          setSyncWizardOpen(true)
        }
      })
      .catch(() => {
        if (!cancelled) setRemoteNeedsOnboardingSync(false)
      })
    return () => {
      cancelled = true
    }
  }, [canSyncLocalToRemote, connectionStatus, activeProfileId, pendingOnboardingProfileId])

  const remoteProfiles = useMemo(
    () => profiles.filter((entry) => entry.mode === 'remote'),
    [profiles],
  )

  const activeProfile = useMemo(
    () => profiles.find((entry) => entry.id === activeProfileId) ?? null,
    [activeProfileId, profiles],
  )

  // Only this window's own environment can refresh its own binding, so the
  // prompt is offered for the profile this window is bound to.
  const pendingReconnectProfile = useMemo(
    () => (windowsNeedingReconnect.includes(activeProfileId) ? activeProfile : null),
    [windowsNeedingReconnect, activeProfileId, activeProfile],
  )
  const reconnecting = false

  const statusTone: Tone =
    connectionStatus === 'online'
      ? 'success'
      : connectionStatus === 'connecting'
        ? 'info'
        : connectionStatus === 'error'
          ? 'danger'
          : 'neutral'

  const statusLabel =
    connectionStatus === 'online'
      ? t('serverConnection.statusOnline')
      : connectionStatus === 'connecting'
        ? t('serverConnection.statusConnecting')
        : t('serverConnection.statusOffline')

  const openGuide = (tab: ServerSetupGuideTab = 'mac-mini') => {
    setGuideInitialTab(tab)
    setGuideOpen(true)
  }

  const openCreateModal = () => {
    setEditor({
      ...INITIAL_EDITOR_STATE,
      open: true,
    })
  }

  const openEditModal = (profile: ServerProfileSummary) => {
    setEditor({
      open: true,
      profile,
      quickPaste: '',
      pairing: false,
      manualExpanded: true,
      switchAfterSave: false,
      name: profile.name,
      baseUrl: profile.baseUrl,
      token: '',
      defaultWorkDir: profile.defaultWorkDir ?? '',
      saving: false,
      testing: false,
      error: null,
      testResult: null,
    })
  }

  const handleReadyToAddFromGuide = () => {
    if (!editor.open) {
      openCreateModal()
    }
    window.setTimeout(() => {
      quickPasteInputRef.current?.focus()
    }, 0)
  }

  const closeEditor = () => {
    if (editor.saving || editor.testing || editor.pairing) return
    setEditor(INITIAL_EDITOR_STATE)
  }

  const maybeSwitchAfterSave = async (savedProfile: ServerProfileSummary | undefined, shouldSwitch: boolean) => {
    if (!shouldSwitch || !savedProfile?.id) return
    setPendingOnboardingProfileId(savedProfile.id)
    const switched = await requestSwitchProfile(savedProfile.id)
    if (!switched) {
      setPendingOnboardingProfileId(null)
    }
  }

  const applyQuickConnectString = async (rawInput: string) => {
    const parsed = parseServerConnectInput(rawInput)
    if (!parsed) {
      setEditor((current) => ({ ...current, error: t('serverConnection.quickPasteInvalid') }))
      return
    }

    const fallbackName = (() => {
      if (parsed.name) return parsed.name
      try {
        return new URL(parsed.baseUrl).hostname
      } catch {
        return parsed.baseUrl
      }
    })()

    if (parsed.pairCode) {
      const shouldSwitch = !editor.profile && editor.switchAfterSave
      setEditor((current) => ({
        ...current,
        pairing: true,
        error: null,
        baseUrl: parsed.baseUrl,
        name: current.name.trim() || fallbackName,
        defaultWorkDir: current.defaultWorkDir.trim() || parsed.defaultWorkDir || '',
      }))
      try {
        const result = await claimPairing({
          baseUrl: parsed.baseUrl,
          code: parsed.pairCode,
        })
        if (!result.ok || !result.token) {
          setEditor((current) => ({
            ...current,
            pairing: false,
            error: result.error ?? t('serverConnection.quickPastePairFailed'),
          }))
          return
        }
        const resolvedName =
          editor.name.trim()
          || parsed.name
          || result.hostInfo?.hostname
          || fallbackName
        const saved = await saveProfile({
          ...(editor.profile ? { id: editor.profile.id } : {}),
          name: resolvedName,
          baseUrl: result.serverUrl,
          token: result.token,
          defaultWorkDir: (editor.defaultWorkDir.trim() || parsed.defaultWorkDir || '') || null,
        })
        setEditor(INITIAL_EDITOR_STATE)
        await maybeSwitchAfterSave(saved, shouldSwitch)
      } catch (error) {
        setEditor((current) => ({
          ...current,
          pairing: false,
          error: error instanceof Error ? error.message : t('serverConnection.quickPastePairFailed'),
        }))
      }
      return
    }

    setEditor((current) => ({
      ...current,
      manualExpanded: true,
      name: current.name.trim() || fallbackName,
      baseUrl: parsed.baseUrl,
      token: parsed.token ?? current.token,
      defaultWorkDir: current.defaultWorkDir.trim() || parsed.defaultWorkDir || '',
      error: null,
      testResult: null,
    }))
  }

  const handleTestRow = async (profile: ServerProfileSummary) => {
    setTestingProfileId(profile.id)
    try {
      const result = await testConnection({
        profileId: profile.id,
        baseUrl: profile.baseUrl,
      })
      setRowTestResults((current) => ({ ...current, [profile.id]: result }))
    } catch (error) {
      setRowTestResults((current) => ({
        ...current,
        [profile.id]: {
          ok: false,
          latencyMs: 0,
          serverUrl: profile.baseUrl,
          error: error instanceof Error ? error.message : String(error),
        },
      }))
    } finally {
      setTestingProfileId(null)
    }
  }

  const handleEditorTest = async () => {
    const normalizedUrl = normalizeServerProfileUrl(editor.baseUrl)
    if (!normalizedUrl) {
      setEditor((current) => ({
        ...current,
        manualExpanded: true,
        error: t('serverConnection.formUrlInvalid'),
      }))
      return
    }
    setEditor((current) => ({ ...current, testing: true, error: null, testResult: null }))
    try {
      const result = await testConnection({
        profileId: editor.profile?.id,
        baseUrl: normalizedUrl,
        ...(editor.token.trim() ? { token: editor.token.trim() } : {}),
      })
      setEditor((current) => ({ ...current, testing: false, testResult: result }))
    } catch (error) {
      setEditor((current) => ({
        ...current,
        testing: false,
        error: error instanceof Error ? error.message : String(error),
      }))
    }
  }

  const handleEditorSave = async () => {
    const trimmedName = editor.name.trim()
    const normalizedUrl = normalizeServerProfileUrl(editor.baseUrl)
    const trimmedToken = editor.token.trim()
    if (!trimmedName) {
      setEditor((current) => ({
        ...current,
        manualExpanded: true,
        error: t('serverConnection.formNameRequired'),
      }))
      return
    }
    if (!normalizedUrl) {
      setEditor((current) => ({
        ...current,
        manualExpanded: true,
        error: t('serverConnection.formUrlInvalid'),
      }))
      return
    }
    if (!editor.profile && !trimmedToken) {
      setEditor((current) => ({
        ...current,
        manualExpanded: true,
        error: t('serverConnection.formTokenRequired'),
      }))
      return
    }

    const shouldSwitch = !editor.profile && editor.switchAfterSave
    setEditor((current) => ({ ...current, saving: true, error: null }))
    try {
      const saved = await saveProfile({
        ...(editor.profile ? { id: editor.profile.id } : {}),
        name: trimmedName,
        baseUrl: normalizedUrl,
        ...(trimmedToken ? { token: trimmedToken } : {}),
        defaultWorkDir: editor.defaultWorkDir.trim() || null,
      })
      setEditor(INITIAL_EDITOR_STATE)
      await maybeSwitchAfterSave(saved, shouldSwitch)
    } catch (error) {
      setEditor((current) => ({
        ...current,
        saving: false,
        error: error instanceof Error ? error.message : String(error),
      }))
    }
  }

  const handleConfirmDelete = async () => {
    if (!pendingDelete) return
    setDeleting(true)
    try {
      await deleteProfile(pendingDelete.id)
      setPendingDelete(null)
    } finally {
      setDeleting(false)
    }
  }

  const handleStopLocal = async () => {
    setStoppingLocal(true)
    try {
      await stopLocalSidecar()
    } finally {
      setStoppingLocal(false)
    }
  }

  const draftUrlNormalized = normalizeServerProfileUrl(editor.baseUrl)
  const draftInsecureHttp = draftUrlNormalized
    ? isInsecurePublicHttpServerUrl(draftUrlNormalized)
    : false
  const showManualForm = Boolean(editor.profile) || editor.manualExpanded

  return (
    <div className="min-w-0" data-testid="server-connection-settings">
      <SettingsPageHeader
        title={t('serverConnection.title')}
        description={t('serverConnection.description')}
        action={(
          // Adding a remote profile configures this machine's saved
          // connections, so a remote window offers no entry to it.
          activeMode === 'local' && (
          <>
            <Button
              variant="secondary"
              size="base"
              icon={<BookOpen size={14} strokeWidth={ICON_STROKE} aria-hidden="true" />}
              onClick={() => openGuide('mac-mini')}
              data-testid="server-setup-guide-button"
            >
              {t('serverConnection.guideOpenBtn')}
            </Button>
            <Button
              variant="primary"
              size="base"
              icon={<Plus size={14} strokeWidth={ICON_STROKE} aria-hidden="true" />}
              onClick={openCreateModal}
              data-testid="server-profile-add-button"
            >
              {t('serverConnection.addProfile')}
            </Button>
          </>
          )
        )}
      />

      <SettingsSection
        title={t('serverConnection.currentSectionTitle')}
        description={t('serverConnection.currentSectionDesc')}
      >
        <SettingsGroup>
          <SettingsRow
            title={(
              <span className="inline-flex flex-wrap items-center gap-2">
                {activeMode === 'remote' ? (
                  <Cloud size={15} strokeWidth={ICON_STROKE} aria-hidden="true" className="shrink-0 text-[var(--color-brand)]" />
                ) : (
                  <Monitor size={15} strokeWidth={ICON_STROKE} aria-hidden="true" className="shrink-0 text-[var(--color-text-tertiary)]" />
                )}
                <span>
                  {activeMode === 'local'
                    ? t('serverConnection.localProfileName')
                    : activeProfile?.name ?? t('serverConnection.remoteBadge')}
                </span>
                <Badge tone={activeMode === 'remote' ? 'brand' : 'neutral'} size="xs">
                  {activeMode === 'remote'
                    ? t('serverConnection.remoteBadge')
                    : t('serverConnection.localBadge')}
                </Badge>
              </span>
            )}
            description={(
              <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
                {activeMode === 'local' ? (
                  <span>{t('serverConnection.localProfileDesc')}</span>
                ) : activeProfile?.baseUrl ? (
                  <span className="font-mono text-xs">{activeProfile.baseUrl}</span>
                ) : null}
                {serverVersion ? (
                  <span className="font-mono text-xs text-[var(--color-text-tertiary)]">
                    · v{serverVersion}
                  </span>
                ) : null}
                {hostInfo ? (
                  <span className="font-mono text-xs text-[var(--color-text-tertiary)]">
                    · {hostInfo.platform}/{hostInfo.arch} · {hostInfo.hostname}
                  </span>
                ) : null}
              </span>
            )}
          >
            <span className="inline-flex items-center gap-1.5 text-xs text-[var(--color-text-secondary)]">
              <StatusDot
                tone={statusTone}
                size="sm"
                pulse={connectionStatus === 'connecting' || switching}
              />
              <span>{statusLabel}</span>
              {connectionStatus === 'online' && latencyMs !== null ? (
                <span className="font-mono tabular-nums text-[var(--color-text-tertiary)]">
                  ({t('serverConnection.latency', { ms: latencyMs })})
                </span>
              ) : null}
            </span>
            {canSyncLocalToRemote ? (
              <Button
                variant="secondary"
                size="base"
                icon={<CloudUpload size={14} strokeWidth={ICON_STROKE} aria-hidden="true" />}
                onClick={() => setSyncWizardOpen(true)}
                data-testid="server-sync-local-config-btn"
              >
                {t('serverConnection.syncOpenBtn')}
              </Button>
            ) : null}
            <Button
              variant="secondary"
              size="base"
              icon={<RefreshCw size={14} strokeWidth={ICON_STROKE} aria-hidden="true" />}
              onClick={() => void refreshServerStatus()}
            >
              {t('serverConnection.sidebarRefreshStatus')}
            </Button>
          </SettingsRow>

          {canSyncLocalToRemote && remoteNeedsOnboardingSync ? (
            <SettingsBlock data-testid="server-empty-sync-banner">
              <div className="flex flex-wrap items-center justify-between gap-3 rounded-[var(--radius-md)] bg-[var(--color-info-container)] px-3 py-2.5 text-xs leading-[1.5] text-[var(--color-on-info-container)]">
                <div className="flex min-w-0 flex-1 items-start gap-2">
                  <CloudUpload size={14} strokeWidth={ICON_STROKE} aria-hidden="true" className="mt-px shrink-0" />
                  <span>{t('serverConnection.syncEmptyServerPrompt')}</span>
                </div>
                <Button
                  variant="primary"
                  size="xs"
                  icon={<CloudUpload size={12} strokeWidth={ICON_STROKE} aria-hidden="true" />}
                  onClick={() => setSyncWizardOpen(true)}
                >
                  {t('serverConnection.syncStartBtn')}
                </Button>
              </div>
            </SettingsBlock>
          ) : null}

          {!protocolCompatible && protocolVersion !== null ? (
            <SettingsBlock>
              <div
                role="alert"
                className="flex items-start gap-2 rounded-[var(--radius-md)] bg-[var(--color-warning-container)] px-3 py-2 text-xs leading-[1.5] text-[var(--color-on-warning-container)]"
              >
                <TriangleAlert size={14} strokeWidth={ICON_STROKE} aria-hidden="true" className="mt-px shrink-0" />
                <span>{t('serverConnection.protocolMismatchWarning', { version: protocolVersion })}</span>
              </div>
            </SettingsBlock>
          ) : null}

          {insecurePublicHttp ? (
            <SettingsBlock>
              <div
                role="alert"
                className="flex flex-wrap items-center justify-between gap-2 rounded-[var(--radius-md)] bg-[var(--color-warning-container)] px-3 py-2 text-xs leading-[1.5] text-[var(--color-on-warning-container)]"
              >
                <div className="flex min-w-0 flex-1 items-start gap-2">
                  <TriangleAlert size={14} strokeWidth={ICON_STROKE} aria-hidden="true" className="mt-px shrink-0" />
                  <span>{t('serverConnection.insecureHttpWarning')}</span>
                </div>
                <Button
                  variant="secondary"
                  size="xs"
                  data-testid="server-insecure-http-guide-btn"
                  onClick={() => openGuide('secure-network')}
                >
                  {t('serverConnection.insecureHttpGuideBtn')}
                </Button>
              </div>
            </SettingsBlock>
          ) : null}

          {lastError ? (
            <SettingsBlock>
              <div
                role="alert"
                className="flex items-start gap-2 rounded-[var(--radius-md)] bg-[var(--color-error-container)] px-3 py-2 text-xs leading-[1.5] text-[var(--color-on-error-container)]"
              >
                <CircleAlert size={14} strokeWidth={ICON_STROKE} aria-hidden="true" className="mt-px shrink-0" />
                <span className="min-w-0 break-words">{lastError}</span>
              </div>
            </SettingsBlock>
          ) : null}

          <SettingsRow
            title={t('serverConnection.localProfileName')}
            description={
              localSidecarRunning
                ? t('serverConnection.localSidecarRunning')
                : t('serverConnection.localSidecarStopped')
            }
          >
            {activeMode === 'remote' && localSidecarRunning ? (
              <Button
                variant="secondary"
                size="base"
                loading={stoppingLocal}
                icon={<PowerOff size={14} strokeWidth={ICON_STROKE} aria-hidden="true" />}
                onClick={() => void handleStopLocal()}
              >
                {t('serverConnection.stopLocalSidecar')}
              </Button>
            ) : null}
            {activeMode === 'remote' ? (
              <Button
                variant="primary"
                size="base"
                loading={switching}
                onClick={() => void requestSwitchProfile(LOCAL_SERVER_PROFILE_ID)}
              >
                {t('serverConnection.switchBackToLocal')}
              </Button>
            ) : (
              <Badge tone="success" size="xs">
                {t('serverConnection.activeBadge')}
              </Badge>
            )}
          </SettingsRow>
        </SettingsGroup>
      </SettingsSection>

      <SettingsSection
        title={t('serverConnection.profilesSectionTitle')}
        description={t('serverConnection.profilesSectionDesc')}
      >
        <SettingsGroup>
          {remoteProfiles.length === 0 ? (
            <SettingsBlock className="py-5">
              <div
                data-testid="server-profiles-empty-guide"
                className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between"
              >
                <div className="min-w-0 space-y-1">
                  <div className="flex items-center gap-2 text-[13px] font-semibold text-[var(--color-text-primary)]">
                    <Cloud size={15} strokeWidth={ICON_STROKE} aria-hidden="true" className="shrink-0 text-[var(--color-brand)]" />
                    <span>{t('serverConnection.emptyTitle')}</span>
                  </div>
                  <p className="text-xs leading-5 text-[var(--color-text-secondary)]">
                    {t('serverConnection.emptyDesc')}
                  </p>
                </div>
                <div className="flex shrink-0 flex-wrap items-center gap-2">
                  <Button
                    variant="secondary"
                    size="base"
                    icon={<BookOpen size={14} strokeWidth={ICON_STROKE} aria-hidden="true" />}
                    onClick={() => openGuide('mac-mini')}
                    data-testid="server-empty-guide-button"
                  >
                    {t('serverConnection.emptyGuideBtn')}
                  </Button>
                  <Button
                    variant="primary"
                    size="base"
                    icon={<Plus size={14} strokeWidth={ICON_STROKE} aria-hidden="true" />}
                    onClick={openCreateModal}
                    data-testid="server-empty-add-button"
                  >
                    {t('serverConnection.addProfile')}
                  </Button>
                </div>
              </div>
            </SettingsBlock>
          ) : (
            remoteProfiles.map((profile) => {
              const isActive = profile.id === activeProfileId
              const testFeedback = rowTestResults[profile.id]
              return (
                <SettingsRow
                  key={profile.id}
                  data-testid={`server-profile-row-${profile.id}`}
                  title={(
                    <span className="inline-flex flex-wrap items-center gap-2">
                      <span>{profile.name}</span>
                      {isActive ? (
                        <Badge tone="brand" size="xs">
                          {t('serverConnection.activeBadge')}
                        </Badge>
                      ) : null}
                    </span>
                  )}
                  description={(
                    <span className="flex flex-wrap items-center gap-x-2 gap-y-0.5 font-mono text-xs text-[var(--color-text-tertiary)]">
                      <span>{profile.baseUrl}</span>
                      {profile.tokenPreview ? <span>· {profile.tokenPreview}</span> : null}
                      {profile.defaultWorkDir ? <span>· {profile.defaultWorkDir}</span> : null}
                    </span>
                  )}
                  footer={
                    testFeedback ? (
                      <div
                        role={testFeedback.ok ? 'status' : 'alert'}
                        className={`flex items-start gap-2 rounded-[var(--radius-md)] px-3 py-2 text-xs leading-[1.5] ${
                          testFeedback.ok
                            ? 'bg-[var(--color-success-container)] text-[var(--color-on-success-container)]'
                            : 'bg-[var(--color-error-container)] text-[var(--color-on-error-container)]'
                        }`}
                      >
                        {testFeedback.ok ? (
                          <CircleCheck size={14} strokeWidth={ICON_STROKE} aria-hidden="true" className="mt-px shrink-0" />
                        ) : (
                          <CircleAlert size={14} strokeWidth={ICON_STROKE} aria-hidden="true" className="mt-px shrink-0" />
                        )}
                        <span className="min-w-0 break-words">
                          {testFeedback.ok
                            ? t('serverConnection.testPassed', {
                                ms: testFeedback.latencyMs,
                                version: testFeedback.serverVersion ?? '?',
                                host: testFeedback.hostInfo
                                  ? `${testFeedback.hostInfo.platform}/${testFeedback.hostInfo.arch} (${testFeedback.hostInfo.hostname})`
                                  : profile.baseUrl,
                              })
                            : t('serverConnection.testFailed', {
                                error: testFeedback.error ?? 'Unknown error',
                              })}
                        </span>
                      </div>
                    ) : undefined
                  }
                >
                  <Button
                    variant="secondary"
                    size="base"
                    loading={testingProfileId === profile.id}
                    onClick={() => void handleTestRow(profile)}
                  >
                    {testingProfileId === profile.id
                      ? t('serverConnection.testing')
                      : t('serverConnection.testButton')}
                  </Button>
                  {!isActive ? (
                    <Button
                      variant="primary"
                      size="base"
                      loading={switching}
                      onClick={() => void requestSwitchProfile(profile.id)}
                    >
                      {t('serverConnection.switchButton')}
                    </Button>
                  ) : null}
                  {/* Editing or removing a saved profile is host-level state on
                      this machine, so a remote window offers neither. */}
                  {activeMode === 'local' && (
                    <>
                      <IconButton
                        icon={<Pencil size={15} strokeWidth={ICON_STROKE} aria-hidden="true" />}
                        label={t('serverConnection.editProfile')}
                        size="md"
                        tone="muted"
                        onClick={() => openEditModal(profile)}
                      />
                      <IconButton
                        icon={<Trash2 size={15} strokeWidth={ICON_STROKE} aria-hidden="true" />}
                        label={t('serverConnection.deleteProfile')}
                        size="md"
                        tone="muted"
                        hoverTone="danger"
                        onClick={() => setPendingDelete(profile)}
                      />
                    </>
                  )}
                </SettingsRow>
              )
            })
          )}
        </SettingsGroup>
      </SettingsSection>

      {activeMode === 'local' && desktopHost.isDesktop ? (
        <ServerHostModeSection />
      ) : null}

      <SettingsSection title={t('serverConnection.capabilitiesTitle')}>
        <SettingsGroup>
          <SettingsBlock className="flex flex-col gap-2.5">
            <p className="text-xs leading-5 text-[var(--color-text-secondary)]">
              {t('serverConnection.capabilitiesRemoteHint')}
            </p>
            {workspaceRoots.length > 0 ? (
              <div className="flex flex-wrap items-center gap-1.5">
                {workspaceRoots.map((root) => (
                  <Badge key={root} tone="neutral" size="xs" mono wrap>
                    {root}
                  </Badge>
                ))}
              </div>
            ) : null}
          </SettingsBlock>
        </SettingsGroup>
      </SettingsSection>

      <Modal
        open={editor.open}
        onClose={closeEditor}
        title={
          editor.profile
            ? t('serverConnection.editProfile')
            : t('serverConnection.addProfile')
        }
        width={540}
        footer={(
          <>
            {showManualForm ? (
              <Button
                variant="secondary"
                onClick={() => void handleEditorTest()}
                loading={editor.testing}
                disabled={editor.saving || editor.pairing}
              >
                {editor.testing
                  ? t('serverConnection.testing')
                  : t('serverConnection.testButton')}
              </Button>
            ) : null}
            <Button
              variant="ghost"
              onClick={closeEditor}
              disabled={editor.saving || editor.testing || editor.pairing}
            >
              {t('common.cancel')}
            </Button>
            {showManualForm ? (
              <Button
                variant="primary"
                onClick={() => void handleEditorSave()}
                loading={editor.saving}
                disabled={editor.testing || editor.pairing}
              >
                {t('common.save')}
              </Button>
            ) : null}
          </>
        )}
      >
        <div className="flex flex-col gap-4">
          {editor.error ? (
            <div
              role="alert"
              className="flex items-start gap-2 rounded-[var(--radius-md)] bg-[var(--color-error-container)] px-3 py-2 text-xs leading-[1.5] text-[var(--color-on-error-container)]"
            >
              <CircleAlert size={14} strokeWidth={ICON_STROKE} aria-hidden="true" className="mt-px shrink-0" />
              <span className="min-w-0 break-words">{editor.error}</span>
            </div>
          ) : null}

          {editor.testResult ? (
            <div
              role={editor.testResult.ok ? 'status' : 'alert'}
              className={`flex items-start gap-2 rounded-[var(--radius-md)] px-3 py-2 text-xs leading-[1.5] ${
                editor.testResult.ok
                  ? 'bg-[var(--color-success-container)] text-[var(--color-on-success-container)]'
                  : 'bg-[var(--color-error-container)] text-[var(--color-on-error-container)]'
              }`}
            >
              {editor.testResult.ok ? (
                <CircleCheck size={14} strokeWidth={ICON_STROKE} aria-hidden="true" className="mt-px shrink-0" />
              ) : (
                <CircleAlert size={14} strokeWidth={ICON_STROKE} aria-hidden="true" className="mt-px shrink-0" />
              )}
              <span className="min-w-0 break-words">
                {editor.testResult.ok
                  ? t('serverConnection.testPassed', {
                      ms: editor.testResult.latencyMs,
                      version: editor.testResult.serverVersion ?? '?',
                      host: editor.testResult.hostInfo
                        ? `${editor.testResult.hostInfo.platform}/${editor.testResult.hostInfo.arch} (${editor.testResult.hostInfo.hostname})`
                        : draftUrlNormalized ?? editor.baseUrl,
                    })
                  : t('serverConnection.testFailed', {
                      error: editor.testResult.error ?? 'Unknown error',
                    })}
              </span>
            </div>
          ) : null}

          {draftInsecureHttp ? (
            <div
              role="alert"
              className="flex flex-wrap items-center justify-between gap-2 rounded-[var(--radius-md)] bg-[var(--color-warning-container)] px-3 py-2 text-xs leading-[1.5] text-[var(--color-on-warning-container)]"
            >
              <div className="flex min-w-0 flex-1 items-start gap-2">
                <TriangleAlert size={14} strokeWidth={ICON_STROKE} aria-hidden="true" className="mt-px shrink-0" />
                <span>{t('serverConnection.insecureHttpWarning')}</span>
              </div>
              <Button
                variant="secondary"
                size="xs"
                data-testid="server-draft-insecure-http-guide-btn"
                onClick={() => openGuide('secure-network')}
              >
                {t('serverConnection.insecureHttpGuideBtn')}
              </Button>
            </div>
          ) : null}

          {!editor.profile ? (
            <div className="space-y-2.5 rounded-[var(--radius-card-inner)] border border-[var(--color-border)] bg-[var(--color-surface)] p-3.5">
              <div className="text-[13px] font-medium text-[var(--color-text-primary)]">
                {t('serverConnection.quickPasteTitle')}
              </div>
              <p className="text-xs leading-[1.5] text-[var(--color-text-tertiary)]">
                {t('serverConnection.quickPasteHint')}
              </p>
              <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
                <div className="min-w-0 flex-1">
                  <Input
                    ref={quickPasteInputRef}
                    placeholder={t('serverConnection.quickPastePlaceholder')}
                    aria-label={t('serverConnection.quickPasteTitle')}
                    mono
                    value={editor.quickPaste}
                    onChange={(event) =>
                      setEditor((current) => ({
                        ...current,
                        quickPaste: event.target.value,
                        error: null,
                      }))
                    }
                    data-testid="server-quick-paste-input"
                  />
                </div>
                <Button
                  variant="primary"
                  size="sm"
                  loading={editor.pairing}
                  disabled={!editor.quickPaste.trim() || editor.saving || editor.testing}
                  onClick={() => void applyQuickConnectString(editor.quickPaste)}
                  data-testid="server-quick-paste-apply-btn"
                >
                  {editor.pairing
                    ? t('serverConnection.quickPastePairing')
                    : t('serverConnection.quickPasteApplyBtn')}
                </Button>
              </div>
              <div className="pt-0.5">
                <Button
                  variant="link"
                  size="xs"
                  icon={<BookOpen size={12} strokeWidth={ICON_STROKE} aria-hidden="true" />}
                  onClick={() => openGuide('cloud-vps')}
                  data-testid="server-add-open-guide-btn"
                >
                  {t('serverConnection.openGuideFromAdd')}
                </Button>
              </div>
            </div>
          ) : null}

          {!editor.profile ? (
            <Checkbox
              size="sm"
              checked={editor.switchAfterSave}
              disabled={editor.saving || editor.pairing}
              onChange={(event) =>
                setEditor((current) => ({ ...current, switchAfterSave: event.target.checked }))
              }
              label={t('serverConnection.switchAfterSaveLabel')}
              data-testid="server-switch-after-save-checkbox"
            />
          ) : null}

          {!editor.profile ? (
            <button
              type="button"
              aria-expanded={editor.manualExpanded}
              data-testid="server-manual-config-toggle"
              onClick={() =>
                setEditor((current) => ({
                  ...current,
                  manualExpanded: !current.manualExpanded,
                }))
              }
              className="flex w-full items-center gap-1.5 rounded-[var(--radius-control)] py-1 text-left text-xs font-medium text-[var(--color-text-secondary)] transition-colors hover:text-[var(--color-text-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-border-focus)]"
            >
              {editor.manualExpanded ? (
                <ChevronDown size={14} strokeWidth={ICON_STROKE} aria-hidden="true" />
              ) : (
                <ChevronRight size={14} strokeWidth={ICON_STROKE} aria-hidden="true" />
              )}
              <span>{t('serverConnection.manualConfigToggle')}</span>
            </button>
          ) : null}

          {showManualForm ? (
            <div className="flex flex-col gap-4" data-testid="server-manual-config-fields">
              <Input
                label={t('serverConnection.formNameLabel')}
                placeholder={t('serverConnection.formNamePlaceholder')}
                required
                value={editor.name}
                onChange={(event) =>
                  setEditor((current) => ({ ...current, name: event.target.value, error: null }))
                }
              />

              <Input
                label={t('serverConnection.formUrlLabel')}
                placeholder={t('serverConnection.formUrlPlaceholder')}
                required
                mono
                value={editor.baseUrl}
                onPaste={(event) => {
                  const pasted = event.clipboardData.getData('text')
                  if (pasted && (pasted.trim().toLowerCase().startsWith('cchaha://') || pasted.includes('#pair=') || pasted.includes('#token='))) {
                    event.preventDefault()
                    setEditor((current) => ({ ...current, quickPaste: pasted }))
                    void applyQuickConnectString(pasted)
                  }
                }}
                onChange={(event) =>
                  setEditor((current) => ({
                    ...current,
                    baseUrl: event.target.value,
                    error: null,
                    testResult: null,
                  }))
                }
              />

              <div className="flex flex-col gap-1">
                <div className="flex items-center gap-1.5">
                  <label htmlFor={tokenInputId} className="text-sm font-medium text-[var(--color-text-primary)]">
                    {t('serverConnection.formTokenLabel')}
                    {!editor.profile ? <span className="ml-0.5 text-[var(--color-error)]">*</span> : null}
                  </label>
                  <SettingsHelp
                    title={t('serverConnection.helpTokenTitle')}
                    closeLabel={t('common.close')}
                    entries={[
                      { label: t('settings.help.label.what'), body: t('serverConnection.helpTokenWhat') },
                      { label: t('settings.help.label.when'), body: t('serverConnection.helpTokenWhen') },
                    ]}
                  />
                </div>
                <Input
                  id={tokenInputId}
                  placeholder={t('serverConnection.formTokenPlaceholder')}
                  type="password"
                  required={!editor.profile}
                  mono
                  hint={
                    editor.profile?.tokenPreview
                      ? t('serverConnection.formTokenKeepHint', {
                          preview: editor.profile.tokenPreview,
                        })
                      : undefined
                  }
                  value={editor.token}
                  onChange={(event) =>
                    setEditor((current) => ({
                      ...current,
                      token: event.target.value,
                      error: null,
                      testResult: null,
                    }))
                  }
                />
              </div>

              <div className="flex flex-col gap-1">
                <div className="flex items-center gap-1.5">
                  <label htmlFor={workDirInputId} className="text-sm font-medium text-[var(--color-text-primary)]">
                    {t('serverConnection.formWorkDirLabel')}
                  </label>
                  <SettingsHelp
                    title={t('serverConnection.helpWorkDirTitle')}
                    closeLabel={t('common.close')}
                    entries={[
                      { label: t('settings.help.label.what'), body: t('serverConnection.helpWorkDirWhat') },
                      { label: t('settings.help.label.when'), body: t('serverConnection.helpWorkDirWhen') },
                    ]}
                  />
                </div>
                <Input
                  id={workDirInputId}
                  placeholder={t('serverConnection.formWorkDirPlaceholder')}
                  mono
                  value={editor.defaultWorkDir}
                  onChange={(event) =>
                    setEditor((current) => ({ ...current, defaultWorkDir: event.target.value }))
                  }
                />
              </div>
            </div>
          ) : null}
        </div>
      </Modal>

      <ServerSetupGuideModal
        open={guideOpen}
        initialTab={guideInitialTab}
        onClose={() => setGuideOpen(false)}
        onReadyToAdd={handleReadyToAddFromGuide}
      />

      <ConfirmDialog
        open={pendingDelete !== null}
        onClose={() => {
          if (!deleting) setPendingDelete(null)
        }}
        onConfirm={handleConfirmDelete}
        title={t('serverConnection.deleteConfirmTitle')}
        body={
          pendingDelete
            ? t('serverConnection.deleteConfirmBody', { name: pendingDelete.name })
            : ''
        }
        confirmLabel={t('serverConnection.deleteProfile')}
        cancelLabel={t('common.cancel')}
        confirmVariant="danger"
        loading={deleting}
      />

      {/* A window whose saved profile changed underneath it keeps working on
          the connection it already has until the user chooses to reconnect. */}
      <ConfirmDialog
        open={pendingReconnectProfile !== null}
        onClose={() => {
          if (pendingReconnectProfile) dismissProfileReconnect(pendingReconnectProfile.id)
        }}
        onConfirm={() => {
          if (pendingReconnectProfile) {
            void reconnectProfileWindow(pendingReconnectProfile.id)
          }
        }}
        title={t('serverConnection.reconnectConfirmTitle')}
        body={
          pendingReconnectProfile
            ? t('serverConnection.reconnectConfirmBody', { name: pendingReconnectProfile.name })
            : ''
        }
        confirmLabel={t('serverConnection.reconnectConfirm')}
        cancelLabel={t('serverConnection.reconnectKeepOld')}
        loading={reconnecting}
      />

      <RemoteSyncWizardModal
        open={syncWizardOpen}
        onClose={() => setSyncWizardOpen(false)}
        onOpenProvidersSettings={() => {
          setSyncWizardOpen(false)
          useUIStore.getState().setPendingSettingsTab('providers')
        }}
        onCompleted={() => {
          setRemoteNeedsOnboardingSync(false)
          void refreshServerStatus()
        }}
      />
    </div>
  )
}
