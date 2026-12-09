import { useEffect, useId, useState, type ReactNode } from 'react'
import {
  SettingsGroup,
  SettingsRow,
  SettingsSection,
} from '@/components/settings/SettingsSection'
import { Button } from '@/components/ui/Button'
import { SegmentedControl } from '@/components/ui/SegmentedControl'
import { useTranslation } from '@/i18n'
import { getDesktopHost } from '@/lib/desktopHost'
import {
  BUSY_POLICIES,
  REMOTE_SWITCH_PREFERENCE_STORAGE_KEY,
  WINDOW_MODES,
  persistRemoteSwitchPreference,
  readRemoteSwitchPreference,
  type BusyPolicy,
  type RemoteSwitchPreference,
  type WindowMode,
} from '@/lib/remoteSwitchPreference'
import { useServerConnectionStore } from '@/stores/serverConnectionStore'

/**
 * The two remote-switch preferences: what to do with the local service when
 * the machine is busy, and how a remote environment opens. The values live in
 * `localStorage`, so two windows stay in sync through the shared `storage`
 * event rather than a per-window cache.
 */
export function RemoteSwitchSettings({ titleBadge }: { titleBadge?: ReactNode } = {}) {
  const t = useTranslation()
  const isRemoteWindow = useServerConnectionStore((state) => state.activeMode === 'remote')
  const [preference, setPreference] = useState<RemoteSwitchPreference>(() => readRemoteSwitchPreference())
  const busyWarningId = useId()

  useEffect(() => {
    if (typeof window === 'undefined') return
    const onStorage = (event: StorageEvent) => {
      if (event.key !== null && event.key !== REMOTE_SWITCH_PREFERENCE_STORAGE_KEY) return
      setPreference(readRemoteSwitchPreference())
    }
    window.addEventListener('storage', onStorage)
    return () => window.removeEventListener('storage', onStorage)
  }, [])

  // Only the local window offers these settings; a remote window has no local
  // service to stop or keep, and its renderer is a different origin.
  if (!getDesktopHost().isDesktop || isRemoteWindow) return null

  const update = (patch: Partial<RemoteSwitchPreference>) => {
    persistRemoteSwitchPreference({ ...preference, ...patch })
    setPreference(readRemoteSwitchPreference())
  }

  const busyItems = BUSY_POLICIES.map((value) => ({
    value,
    label: t(
      value === 'ask'
        ? 'settings.remoteSwitch.busyPolicyAsk'
        : value === 'keep'
          ? 'settings.remoteSwitch.busyPolicyKeep'
          : 'settings.remoteSwitch.busyPolicyStop',
    ),
  }))

  const windowItems = WINDOW_MODES.map((value) => ({
    value,
    label: t(
      value === 'ask'
        ? 'settings.remoteSwitch.windowModeAsk'
        : value === 'newWindow'
          ? 'settings.remoteSwitch.windowModeNewWindow'
          : 'settings.remoteSwitch.windowModeCurrentWindow',
    ),
  }))

  return (
    <SettingsSection
      title={titleBadge ? <span className="inline-flex flex-wrap items-center gap-1.5"><span>{t('settings.remoteSwitch.title')}</span>{titleBadge}</span> : t('settings.remoteSwitch.title')}
      description={t('settings.remoteSwitch.description')}
    >
      <SettingsGroup>
        <SettingsRow
          title={t('settings.remoteSwitch.busyPolicyTitle')}
          description={t('settings.remoteSwitch.busyPolicyDescription')}
          layout="stack"
          footer={
            <div className="flex flex-wrap items-center justify-between gap-2">
              {preference.busyPolicy === 'keep' ? (
                <p className="max-w-[60ch] text-xs leading-5 text-[var(--color-text-tertiary)]">
                  {t('settings.remoteSwitch.busyPolicyKeepHint')}
                </p>
              ) : (
                <span />
              )}
              <Button
                variant="ghost"
                size="sm"
                aria-label={t('settings.remoteSwitch.resetBusy')}
                disabled={preference.busyPolicy === 'ask'}
                onClick={() => update({ busyPolicy: 'ask' })}
              >
                {t('settings.remoteSwitch.reset')}
              </Button>
            </div>
          }
        >
          <SegmentedControl<BusyPolicy>
            label={t('settings.remoteSwitch.busyPolicyTitle')}
            describedBy={preference.busyPolicy === 'stop' ? busyWarningId : undefined}
            value={preference.busyPolicy}
            items={busyItems}
            onChange={(busyPolicy) => update({ busyPolicy })}
          />
        </SettingsRow>
        <SettingsRow
          title={t('settings.remoteSwitch.windowModeTitle')}
          description={t('settings.remoteSwitch.windowModeDescription')}
          layout="stack"
          footer={
            <div className="flex justify-end">
              <Button
                variant="ghost"
                size="sm"
                aria-label={t('settings.remoteSwitch.resetWindow')}
                disabled={preference.windowMode === 'ask'}
                onClick={() => update({ windowMode: 'ask' })}
              >
                {t('settings.remoteSwitch.reset')}
              </Button>
            </div>
          }
        >
          <SegmentedControl<WindowMode>
            label={t('settings.remoteSwitch.windowModeTitle')}
            value={preference.windowMode}
            items={windowItems}
            onChange={(windowMode) => update({ windowMode })}
          />
        </SettingsRow>
      </SettingsGroup>
      {preference.busyPolicy === 'stop' ? (
        <p id={busyWarningId} role="alert" className="mt-2 px-0.5 text-xs leading-5 text-[var(--color-error)]">
          {t('settings.remoteSwitch.busyPolicyStopWarning')}
        </p>
      ) : null}
    </SettingsSection>
  )
}
