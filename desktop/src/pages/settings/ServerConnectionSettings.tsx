import { useEffect, useMemo, useState } from 'react'
import {
  CircleAlert,
  CircleCheck,
  Cloud,
  Monitor,
  Pencil,
  Plus,
  PowerOff,
  RefreshCw,
  Trash2,
  TriangleAlert,
} from 'lucide-react'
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
import {
  LOCAL_SERVER_PROFILE_ID,
  isInsecurePublicHttpServerUrl,
  normalizeServerProfileUrl,
} from '@/lib/desktopHost/serverProfileConfiguration'
import type { ServerConnectionTestResult, ServerProfileSummary } from '@/lib/desktopHost/types'
import { useServerConnectionStore } from '@/stores/serverConnectionStore'

const ICON_STROKE = 1.75

type EditorState = {
  open: boolean
  profile: ServerProfileSummary | null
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
  const requestSwitchProfile = useServerConnectionStore((s) => s.requestSwitchProfile)
  const stopLocalSidecar = useServerConnectionStore((s) => s.stopLocalSidecar)

  const [editor, setEditor] = useState<EditorState>(INITIAL_EDITOR_STATE)
  const [rowTestResults, setRowTestResults] = useState<Record<string, ServerConnectionTestResult>>({})
  const [testingProfileId, setTestingProfileId] = useState<string | null>(null)
  const [pendingDelete, setPendingDelete] = useState<ServerProfileSummary | null>(null)
  const [deleting, setDeleting] = useState(false)
  const [stoppingLocal, setStoppingLocal] = useState(false)

  useEffect(() => {
    void hydrateFromHost()
    void refreshServerStatus()
  }, [hydrateFromHost, refreshServerStatus])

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
    if (editor.saving || editor.testing) return
    setEditor(INITIAL_EDITOR_STATE)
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
            <Button
              variant="secondary"
              size="base"
              icon={<RefreshCw size={14} strokeWidth={ICON_STROKE} aria-hidden="true" />}
              onClick={() => void refreshServerStatus()}
            >
              {t('serverConnection.sidebarRefreshStatus')}
            </Button>
          </SettingsRow>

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
    </div>
  )
}
