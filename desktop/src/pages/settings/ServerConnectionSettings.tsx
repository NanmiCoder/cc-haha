import { useEffect, useMemo, useState } from 'react'
import {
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
  SettingsBlock,
  SettingsGroup,
  SettingsPageHeader,
  SettingsRow,
  SettingsSection,
} from '@/components/settings/SettingsSection'
import { Badge, StatusDot, type Tone } from '@/components/ui/Badge'
import { Button } from '@/components/ui/Button'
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
        if (!cancelled) {
          setRemoteNeedsOnboardingSync(Array.isArray(res?.providers) && res.providers.length === 0)
        }
      })
      .catch(() => {
        if (!cancelled) setRemoteNeedsOnboardingSync(false)
      })
    return () => {
      cancelled = true
    }
  }, [canSyncLocalToRemote, connectionStatus, activeProfileId])

  const remoteProfiles = useMemo(
    () => profiles.filter((entry) => entry.mode === 'remote'),
    [profiles],
  )

  const activeProfile = useMemo(
    () => profiles.find((entry) => entry.id === activeProfileId) ?? null,
    [activeProfileId, profiles],
  )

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

  const closeEditor = () => {
    if (editor.saving || editor.testing || editor.pairing) return
    setEditor(INITIAL_EDITOR_STATE)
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
        await saveProfile({
          ...(editor.profile ? { id: editor.profile.id } : {}),
          name: resolvedName,
          baseUrl: result.serverUrl,
          token: result.token,
          defaultWorkDir: (editor.defaultWorkDir.trim() || parsed.defaultWorkDir || '') || null,
        })
        setEditor(INITIAL_EDITOR_STATE)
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
      setEditor((current) => ({ ...current, error: t('serverConnection.formUrlLabel') }))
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
      setEditor((current) => ({ ...current, error: t('serverConnection.formNameLabel') }))
      return
    }
    if (!normalizedUrl) {
      setEditor((current) => ({ ...current, error: t('serverConnection.formUrlLabel') }))
      return
    }
    if (!editor.profile && !trimmedToken) {
      setEditor((current) => ({ ...current, error: t('serverConnection.formTokenLabel') }))
      return
    }

    setEditor((current) => ({ ...current, saving: true, error: null }))
    try {
      await saveProfile({
        ...(editor.profile ? { id: editor.profile.id } : {}),
        name: trimmedName,
        baseUrl: normalizedUrl,
        ...(trimmedToken ? { token: trimmedToken } : {}),
        defaultWorkDir: editor.defaultWorkDir.trim() || null,
      })
      setEditor(INITIAL_EDITOR_STATE)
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

  return (
    <div className="min-w-0" data-testid="server-connection-settings">
      <SettingsPageHeader
        title={t('serverConnection.title')}
        description={t('serverConnection.description')}
        action={
          <Button
            variant="primary"
            size="base"
            icon={<Plus size={14} strokeWidth={ICON_STROKE} aria-hidden="true" />}
            onClick={openCreateModal}
            data-testid="server-profile-add-button"
          >
            {t('serverConnection.addProfile')}
          </Button>
        }
      />

      <SettingsSection
        title={t('serverConnection.currentSectionTitle')}
        description={t('serverConnection.currentSectionDesc')}
      >
        <SettingsGroup>
          <SettingsRow
            title={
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
            }
            description={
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
            }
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
                className="flex items-start gap-2 rounded-[var(--radius-md)] bg-[var(--color-warning-container)] px-3 py-2 text-xs leading-[1.5] text-[var(--color-on-warning-container)]"
              >
                <TriangleAlert size={14} strokeWidth={ICON_STROKE} aria-hidden="true" className="mt-px shrink-0" />
                <span>{t('serverConnection.insecureHttpWarning')}</span>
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
            <SettingsBlock className="flex flex-wrap items-center justify-between gap-3 py-4">
              <p className="text-xs leading-5 text-[var(--color-text-tertiary)]">
                {t('serverConnection.profilesSectionDesc')}
              </p>
              <Button
                variant="secondary"
                size="base"
                icon={<Plus size={14} strokeWidth={ICON_STROKE} aria-hidden="true" />}
                onClick={openCreateModal}
              >
                {t('serverConnection.addProfile')}
              </Button>
            </SettingsBlock>
          ) : (
            remoteProfiles.map((profile) => {
              const isActive = profile.id === activeProfileId
              const testFeedback = rowTestResults[profile.id]
              return (
                <SettingsRow
                  key={profile.id}
                  data-testid={`server-profile-row-${profile.id}`}
                  title={
                    <span className="inline-flex flex-wrap items-center gap-2">
                      <span>{profile.name}</span>
                      {isActive ? (
                        <Badge tone="brand" size="xs">
                          {t('serverConnection.activeBadge')}
                        </Badge>
                      ) : null}
                    </span>
                  }
                  description={
                    <span className="flex flex-wrap items-center gap-x-2 gap-y-0.5 font-mono text-xs text-[var(--color-text-tertiary)]">
                      <span>{profile.baseUrl}</span>
                      {profile.tokenPreview ? <span>· {profile.tokenPreview}</span> : null}
                      {profile.defaultWorkDir ? <span>· {profile.defaultWorkDir}</span> : null}
                    </span>
                  }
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
        width={520}
        footer={
          <>
            <Button
              variant="secondary"
              onClick={() => void handleEditorTest()}
              loading={editor.testing}
              disabled={editor.saving}
            >
              {editor.testing
                ? t('serverConnection.testing')
                : t('serverConnection.testButton')}
            </Button>
            <Button
              variant="ghost"
              onClick={closeEditor}
              disabled={editor.saving || editor.testing}
            >
              {t('common.cancel')}
            </Button>
            <Button
              variant="primary"
              onClick={() => void handleEditorSave()}
              loading={editor.saving}
              disabled={editor.testing}
            >
              {t('common.save')}
            </Button>
          </>
        }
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
              className="flex items-start gap-2 rounded-[var(--radius-md)] bg-[var(--color-warning-container)] px-3 py-2 text-xs leading-[1.5] text-[var(--color-on-warning-container)]"
            >
              <TriangleAlert size={14} strokeWidth={ICON_STROKE} aria-hidden="true" className="mt-px shrink-0" />
              <span>{t('serverConnection.insecureHttpWarning')}</span>
            </div>
          ) : null}

          {!editor.profile ? (
            <div className="space-y-2 rounded-[var(--radius-card-inner)] border border-[var(--color-border)] bg-[var(--color-surface)] p-3">
              <div className="text-xs font-medium text-[var(--color-text-primary)]">
                {t('serverConnection.quickPasteTitle')}
              </div>
              <p className="text-xs leading-[1.5] text-[var(--color-text-tertiary)]">
                {t('serverConnection.quickPasteHint')}
              </p>
              <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
                <div className="min-w-0 flex-1">
                  <Input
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
                  variant="secondary"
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
            </div>
          ) : null}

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

          <Input
            label={t('serverConnection.formTokenLabel')}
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

          <Input
            label={t('serverConnection.formWorkDirLabel')}
            placeholder={t('serverConnection.formWorkDirPlaceholder')}
            mono
            value={editor.defaultWorkDir}
            onChange={(event) =>
              setEditor((current) => ({ ...current, defaultWorkDir: event.target.value }))
            }
          />
        </div>
      </Modal>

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
