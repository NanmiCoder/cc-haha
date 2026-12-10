import { useEffect, useId, useState } from 'react'
import {
  ArrowUpCircle,
  Check,
  Copy,
  ExternalLink,
  LogIn,
  LogOut,
  MonitorSmartphone,
  RefreshCw,
  User,
} from 'lucide-react'
import { computerUseApi } from '@/api/computerUse'
import { ModelBrandIcon } from '@/components/composite/ModelBrandIcon'
import { PermissionModeSelector } from '@/components/controls/PermissionModeSelector'
import {
  SettingsGroup,
  SettingsRow,
  SettingsSection,
  SettingsSwitchRow,
} from '@/components/settings/SettingsSection'
import { Badge, StatusDot, type Tone } from '@/components/ui/Badge'
import { Button } from '@/components/ui/Button'
import { CopyButton } from '@/components/ui/CopyButton'
import {
  ANTIGRAVITY_ACP_LOGIN_COMMAND,
  ANTIGRAVITY_ACP_PERMISSION_MODES,
  ANTIGRAVITY_ACP_PROVIDER_ID,
  ANTIGRAVITY_ACP_UPDATE_COMMAND,
  ANTIGRAVITY_CLI_CHANGELOG_URL,
  compareAntigravitySemver,
} from '@/constants/antigravityAcp'
import { useTranslation } from '@/i18n'
import { getDesktopHost } from '@/lib/desktopHost'
import { useProviderStore } from '@/stores/providerStore'
import { useSettingsStore } from '@/stores/settingsStore'
import { useUIStore } from '@/stores/uiStore'
import type { AntigravityStatusState } from '@/types/provider'
import { AntigravityLoginModal } from './AntigravityLoginModal'

const STATUS_BADGE_TONE: Record<AntigravityStatusState, Tone> = {
  ready: 'success',
  login_required: 'warning',
  error: 'danger',
  unchecked: 'neutral',
  not_installed: 'neutral',
}

export function AntigravityProviderCard({ browserMode = false }: { browserMode?: boolean }) {
  const t = useTranslation()
  const titleId = useId()
  const statusId = useId()
  const antigravity = useProviderStore((state) => state.antigravity)
  const antigravityEnabled = useProviderStore((state) => state.antigravityEnabled)
  const updateCheck = useProviderStore((state) => state.antigravityUpdateCheck)
  const updating = useProviderStore((state) => state.antigravityUpdating)
  const loggingOut = useProviderStore((state) => state.antigravityLoggingOut)
  const discover = useProviderStore((state) => state.discoverAntigravity)
  const checkAntigravityUpdate = useProviderStore((state) => state.checkAntigravityUpdate)
  const updateAntigravityCli = useProviderStore((state) => state.updateAntigravityCli)
  const logoutAntigravity = useProviderStore((state) => state.logoutAntigravity)
  const setAntigravityEnabled = useProviderStore((state) => state.setAntigravityEnabled)
  const permissionMode = useSettingsStore((state) => state.permissionMode)
  const setPermissionMode = useSettingsStore((state) => state.setPermissionMode)
  const setActiveSettingsTab = useUIStore((state) => state.setActiveSettingsTab)
  const [checking, setChecking] = useState(false)
  const [failed, setFailed] = useState(false)
  const [loginModalOpen, setLoginModalOpen] = useState(false)
  const [logoutError, setLogoutError] = useState<string | null>(null)
  const [updateError, setUpdateError] = useState<string | null>(null)
  const [updatedToVersion, setUpdatedToVersion] = useState<string | null>(null)
  const [computerUseEnabled, setComputerUseEnabled] = useState<boolean | null>(null)

  const isInstalled = Boolean(antigravity && antigravity.status !== 'not_installed')

  useEffect(() => {
    setFailed(false)
  }, [antigravity])

  useEffect(() => {
    if (!antigravity || browserMode) return
    let active = true
    void computerUseApi.getAuthorizedApps()
      .then((config) => {
        if (active) setComputerUseEnabled(config.enabled === true)
      })
      .catch(() => {
        if (active) setComputerUseEnabled(null)
      })
    return () => {
      active = false
    }
  }, [antigravity, browserMode])

  useEffect(() => {
    if (!isInstalled || typeof checkAntigravityUpdate !== 'function') return
    void checkAntigravityUpdate()
  }, [checkAntigravityUpdate, isInstalled])

  if (!antigravity) return null

  const status: AntigravityStatusState = failed ? 'error' : antigravity.status
  const tone = STATUS_BADGE_TONE[status]
  const installedVersion = antigravity.version ?? updateCheck?.currentVersion
  const hasUpdate = Boolean(
    isInstalled &&
    updateCheck?.status === 'update_available' &&
    updateCheck.latestVersion &&
    (!installedVersion || compareAntigravitySemver(installedVersion, updateCheck.latestVersion) < 0),
  )
  const accountLabel = status === 'ready'
    ? antigravity.account?.email
      || antigravity.account?.name
      || (antigravity.account?.authMethod === 'adc' ? t('settings.providers.antigravity.accountAdc') : undefined)
      || (antigravity.account?.fingerprint ? `#${antigravity.account.fingerprint}` : undefined)
    : undefined
  const changelogUrl = updateCheck?.changelogUrl ?? ANTIGRAVITY_CLI_CHANGELOG_URL

  const openExternalUrl = (url: string) => {
    if (browserMode) {
      window.open(url, '_blank', 'noopener,noreferrer')
      return
    }
    void getDesktopHost().shell.open(url).catch(() => {
      window.open(url, '_blank', 'noopener,noreferrer')
    })
  }

  const checkConnection = async () => {
    setChecking(true)
    setFailed(false)
    setLogoutError(null)
    setUpdateError(null)
    setUpdatedToVersion(null)
    try {
      const next = await discover({ force: true })
      const installedAfterDiscover = Boolean(next ? next.status !== 'not_installed' : isInstalled)
      if (installedAfterDiscover && typeof checkAntigravityUpdate === 'function') {
        await checkAntigravityUpdate({ force: true })
      }
    } catch {
      setFailed(true)
    } finally {
      setChecking(false)
    }
  }

  const handleUpdateCli = async () => {
    setUpdateError(null)
    setUpdatedToVersion(null)
    try {
      const result = await updateAntigravityCli()
      const knownLatest = updateCheck?.latestVersion
      const upgraded = result.ok && (
        !knownLatest ||
        !result.currentVersion ||
        compareAntigravitySemver(result.currentVersion, knownLatest) >= 0
      )
      if (upgraded) {
        setFailed(false)
        setUpdatedToVersion(result.currentVersion ?? knownLatest ?? null)
      } else {
        setUpdateError(result.error ?? t('settings.providers.antigravity.update.failed'))
      }
    } catch (error) {
      setUpdateError(
        error instanceof Error && error.message
          ? error.message
          : t('settings.providers.antigravity.update.failed'),
      )
    }
  }

  const handleLogout = async () => {
    setLogoutError(null)
    try {
      await logoutAntigravity()
      setFailed(false)
    } catch (error) {
      setLogoutError(
        error instanceof Error && error.message
          ? error.message
          : t('settings.providers.antigravity.logoutFailed'),
      )
    }
  }

  const statusText = status === 'ready' && antigravity.models.length > 0
    ? t('settings.providers.antigravity.status.readyWithModels', { count: antigravity.models.length })
    : t(`settings.providers.antigravity.status.${status}`, { command: ANTIGRAVITY_ACP_LOGIN_COMMAND })

  const computerUseDescription = computerUseEnabled === true
    ? t('settings.providers.antigravity.computerUseActive')
    : computerUseEnabled === false
      ? t('settings.providers.antigravity.computerUseInactive')
      : t('settings.providers.antigravity.computerUseNote')

  return (
    <SettingsSection
      title={t('settings.providers.localRuntimes.title')}
      description={t('settings.providers.localRuntimes.description')}
    >
      <SettingsGroup aria-labelledby={titleId} data-testid="antigravity-provider-card">
        <SettingsRow
          titleId={titleId}
          title={(
            <div className="flex flex-wrap items-center gap-2">
              <ModelBrandIcon
                providerId={ANTIGRAVITY_ACP_PROVIDER_ID}
                size={15}
                className="text-[var(--color-text-secondary)]"
              />
              <span>{t('settings.providers.antigravity.name')}</span>
              <Badge
                tone={tone}
                pill={false}
                icon={status === 'ready' || status === 'login_required' || status === 'error'
                  ? <StatusDot tone={tone} />
                  : undefined}
              >
                {t(`settings.providers.antigravity.badge.${status}`)}
              </Badge>
              {installedVersion ? (
                <Badge tone="neutral" pill={false} mono>{installedVersion}</Badge>
              ) : null}
              {hasUpdate && updateCheck?.latestVersion ? (
                <Badge tone="info" pill={false} mono data-testid="antigravity-update-badge">
                  {t('settings.providers.antigravity.update.badge', { version: updateCheck.latestVersion })}
                </Badge>
              ) : null}
              {antigravity.tier?.name ? (
                <Badge tone="info" pill={false}>{antigravity.tier.name}</Badge>
              ) : null}
              {accountLabel ? (
                <Badge
                  tone="neutral"
                  variant="outline"
                  pill={false}
                  icon={<User size={11} strokeWidth={1.75} aria-hidden="true" className="shrink-0" />}
                  title={t('settings.providers.antigravity.accountTooltip', { account: accountLabel })}
                  data-testid="antigravity-account-badge"
                  className="max-w-[260px]"
                >
                  <span className="truncate">{accountLabel}</span>
                </Badge>
              ) : null}
            </div>
          )}
          description={t('settings.providers.antigravity.description')}
          footer={(
            <div className="space-y-2">
              <p
                id={statusId}
                role={status === 'error' ? 'alert' : 'status'}
                className={`text-xs leading-[1.5] ${
                  status === 'error'
                    ? 'text-[var(--color-error)]'
                    : status === 'login_required'
                      ? 'text-[var(--color-on-warning-container)]'
                      : 'text-[var(--color-text-secondary)]'
                }`}
              >
                {statusText}
              </p>

              {status === 'login_required' ? (
                <div className="flex flex-wrap items-center gap-2">
                  <div className="inline-flex items-center gap-1.5 rounded-[var(--radius-sm)] border border-[var(--color-border)] bg-[var(--color-surface-container-low)] px-2.5 py-1 font-mono text-xs text-[var(--color-text-primary)]">
                    <span>{ANTIGRAVITY_ACP_LOGIN_COMMAND}</span>
                    <CopyButton
                      text={ANTIGRAVITY_ACP_LOGIN_COMMAND}
                      label={t('common.copy')}
                      copiedLabel={t('common.copied')}
                      displayLabel={<Copy size={12} strokeWidth={1.75} aria-hidden="true" />}
                      displayCopiedLabel={<Check size={12} strokeWidth={1.75} aria-hidden="true" />}
                      className="inline-flex items-center text-[var(--color-text-tertiary)] transition-colors hover:text-[var(--color-text-primary)]"
                    />
                  </div>
                </div>
              ) : null}

              {logoutError ? (
                <p
                  role="alert"
                  className="rounded-[var(--radius-md)] bg-[var(--color-error-container)] px-3 py-2 text-xs leading-[1.5] text-[var(--color-on-error-container)]"
                >
                  {logoutError}
                </p>
              ) : null}

              {hasUpdate && updateCheck?.latestVersion ? (
                <div
                  data-testid="antigravity-update-banner"
                  className="flex flex-wrap items-center justify-between gap-2.5 rounded-[var(--radius-md)] bg-[var(--color-info-container)] px-3 py-2 text-xs leading-[1.5] text-[var(--color-on-info-container)]"
                >
                  <div className="flex flex-wrap items-center gap-2">
                    <span>
                      {t('settings.providers.antigravity.update.available', {
                        latest: updateCheck.latestVersion,
                        current: installedVersion ?? '',
                      })}
                    </span>
                    <button
                      type="button"
                      onClick={() => openExternalUrl(changelogUrl)}
                      className="inline-flex items-center gap-1 font-medium underline underline-offset-2 opacity-90 hover:opacity-100"
                    >
                      <span>{t('settings.providers.antigravity.update.changelog')}</span>
                      <ExternalLink size={11} strokeWidth={1.75} aria-hidden="true" />
                    </button>
                  </div>
                  {!browserMode ? (
                    <Button
                      variant="secondary"
                      size="sm"
                      loading={updating}
                      disabled={checking || loggingOut}
                      onClick={() => void handleUpdateCli()}
                      icon={<ArrowUpCircle size={13} strokeWidth={1.75} aria-hidden="true" />}
                    >
                      {updating
                        ? t('settings.providers.antigravity.update.updating')
                        : t('settings.providers.antigravity.update.action')}
                    </Button>
                  ) : (
                    <div className="inline-flex items-center gap-1.5 rounded-[var(--radius-sm)] border border-[var(--color-border)] bg-[var(--color-surface)] px-2 py-0.5 font-mono text-[11px] text-[var(--color-text-primary)]">
                      <span>{ANTIGRAVITY_ACP_UPDATE_COMMAND}</span>
                      <CopyButton
                        text={ANTIGRAVITY_ACP_UPDATE_COMMAND}
                        label={t('common.copy')}
                        copiedLabel={t('common.copied')}
                        displayLabel={<Copy size={11} strokeWidth={1.75} aria-hidden="true" />}
                        displayCopiedLabel={<Check size={11} strokeWidth={1.75} aria-hidden="true" />}
                        className="inline-flex items-center text-[var(--color-text-tertiary)] hover:text-[var(--color-text-primary)]"
                      />
                    </div>
                  )}
                </div>
              ) : null}

              {updatedToVersion ? (
                <div
                  role="status"
                  data-testid="antigravity-update-success"
                  className="rounded-[var(--radius-md)] bg-[var(--color-success-container)] px-3 py-2 text-xs leading-[1.5] text-[var(--color-on-success-container)]"
                >
                  {t('settings.providers.antigravity.update.success', { version: updatedToVersion })}
                </div>
              ) : null}

              {updateError ? (
                <div
                  role="alert"
                  data-testid="antigravity-update-error"
                  className="space-y-1.5 rounded-[var(--radius-md)] bg-[var(--color-error-container)] px-3 py-2 text-xs leading-[1.5] text-[var(--color-on-error-container)]"
                >
                  <p>{updateError}</p>
                  <div className="inline-flex items-center gap-1.5 rounded-[var(--radius-sm)] border border-[var(--color-border)] bg-[var(--color-surface)] px-2 py-0.5 font-mono text-[11px] text-[var(--color-text-primary)]">
                    <span>{ANTIGRAVITY_ACP_UPDATE_COMMAND}</span>
                    <CopyButton
                      text={ANTIGRAVITY_ACP_UPDATE_COMMAND}
                      label={t('common.copy')}
                      copiedLabel={t('common.copied')}
                      displayLabel={<Copy size={11} strokeWidth={1.75} aria-hidden="true" />}
                      displayCopiedLabel={<Check size={11} strokeWidth={1.75} aria-hidden="true" />}
                      className="inline-flex items-center text-[var(--color-text-tertiary)] hover:text-[var(--color-text-primary)]"
                    />
                  </div>
                </div>
              ) : null}
            </div>
          )}
        >
          <div className="flex flex-wrap items-center justify-end gap-1.5">
            {!browserMode && status === 'login_required' ? (
              <Button
                variant="primary"
                size="sm"
                disabled={checking || updating}
                onClick={() => setLoginModalOpen(true)}
                icon={<LogIn size={13} strokeWidth={1.75} aria-hidden="true" />}
              >
                {t('settings.providers.antigravity.login.action')}
              </Button>
            ) : null}
            {!browserMode && status === 'ready' ? (
              <Button
                variant="ghost"
                size="sm"
                loading={loggingOut}
                disabled={checking || updating}
                onClick={() => void handleLogout()}
                icon={<LogOut size={13} strokeWidth={1.75} aria-hidden="true" />}
              >
                {t('settings.providers.antigravity.logout')}
              </Button>
            ) : null}
            <Button
              variant="secondary"
              size="sm"
              loading={checking}
              disabled={updating || loggingOut}
              onClick={checkConnection}
              aria-describedby={statusId}
              icon={<RefreshCw size={13} strokeWidth={1.75} aria-hidden="true" />}
            >
              {t('settings.providers.antigravity.check')}
            </Button>
          </div>
        </SettingsRow>

        <SettingsSwitchRow
          title={t('settings.providers.antigravity.enableLabel')}
          description={t('settings.providers.antigravity.enableDesc')}
          checked={antigravityEnabled && isInstalled}
          disabled={!isInstalled}
          onChange={setAntigravityEnabled}
          data-testid="antigravity-enable-row"
        />

        <SettingsRow
          title={t('settings.providers.antigravity.defaultPermissionTitle')}
          description={t('settings.providers.antigravity.defaultPermissionDesc')}
          data-testid="antigravity-default-permission-row"
        >
          <PermissionModeSelector
            antigravity
            allowedModes={ANTIGRAVITY_ACP_PERMISSION_MODES}
            value={permissionMode}
            onChange={(mode) => void setPermissionMode(mode)}
            workDir={t('settings.general.defaultPermissionScope')}
            menuPlacement="bottom"
            menuAlign="right"
          />
        </SettingsRow>

        <SettingsRow
          title={(
            <span className="inline-flex items-center gap-1.5">
              <MonitorSmartphone size={14} strokeWidth={1.75} aria-hidden="true" className="text-[var(--color-text-tertiary)]" />
              <span>{t('settings.providers.antigravity.computerUseTitle')}</span>
              {computerUseEnabled !== null ? (
                <Badge tone={computerUseEnabled ? 'success' : 'neutral'} pill={false}>
                  {t(computerUseEnabled
                    ? 'settings.providers.antigravity.computerUseBadgeOn'
                    : 'settings.providers.antigravity.computerUseBadgeOff')}
                </Badge>
              ) : null}
            </span>
          )}
          description={computerUseDescription}
          layout="inline"
          data-testid="antigravity-computer-use-row"
        >
          {!browserMode ? (
            <Button
              variant="ghost"
              size="sm"
              onClick={() => setActiveSettingsTab('computerUse')}
            >
              {t('settings.providers.antigravity.openComputerUseSettings')}
            </Button>
          ) : null}
        </SettingsRow>
      </SettingsGroup>

      {!browserMode ? (
        <AntigravityLoginModal
          open={loginModalOpen}
          onClose={() => setLoginModalOpen(false)}
          onSuccess={() => setFailed(false)}
        />
      ) : null}
    </SettingsSection>
  )
}
