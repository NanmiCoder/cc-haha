import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import { RotateCw } from 'lucide-react'
import { SettingsGroup, SettingsSection, SettingsSwitchRow } from '@/components/settings/SettingsSection'
import { Button } from '@/components/ui/Button'
import { useTranslation } from '@/i18n'
import { getDesktopHost, type DesktopLaunchAtLoginOptions, type DesktopLaunchAtLoginStatus } from '@/lib/desktopHost'

export function LaunchAtLoginSettings({
  titleBadge,
  onAvailabilityChange,
}: {
  titleBadge?: ReactNode
  onAvailabilityChange?: (visible: boolean) => void
} = {}) {
  const t = useTranslation()
  const isDesktop = getDesktopHost().isDesktop
  const [status, setStatus] = useState<DesktopLaunchAtLoginStatus | null>(null)
  const [loading, setLoading] = useState(false)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<'load' | 'save' | null>(null)
  const savingRef = useRef(false)
  const mountedRef = useRef(true)

  const refresh = useCallback(async () => {
    if (!isDesktop || savingRef.current) return
    setLoading(true)
    try {
      const next = await getDesktopHost().app.getLaunchAtLoginStatus()
      if (!mountedRef.current || savingRef.current) return
      setStatus(next)
      setError((current) => (current === 'load' ? null : current))
    } catch {
      if (!mountedRef.current || savingRef.current) return
      setError('load')
    } finally {
      if (mountedRef.current) setLoading(false)
    }
  }, [isDesktop])

  useEffect(() => {
    mountedRef.current = true
    if (!isDesktop) return
    void refresh()
    // Refresh after returning from macOS System Settings -> Login Items.
    const handleFocus = () => { void refresh() }
    const handleVisibility = () => {
      if (document.visibilityState === 'visible') void refresh()
    }
    window.addEventListener('focus', handleFocus)
    document.addEventListener('visibilitychange', handleVisibility)
    return () => {
      mountedRef.current = false
      window.removeEventListener('focus', handleFocus)
      document.removeEventListener('visibilitychange', handleVisibility)
    }
  }, [isDesktop, refresh])

  const visible = isDesktop
    && !(status === null && error !== 'load')
    && !(status && !status.supported && status.reason === 'unsupported-platform')

  useEffect(() => {
    onAvailabilityChange?.(visible)
  }, [onAvailabilityChange, visible])

  if (!visible) return null

  async function update(options: DesktopLaunchAtLoginOptions) {
    if (savingRef.current || !status?.supported) return
    savingRef.current = true
    setSaving(true)
    setError(null)
    try {
      const next = await getDesktopHost().app.setLaunchAtLogin(options)
      if (!mountedRef.current) return
      setStatus(next)
    } catch {
      if (!mountedRef.current) return
      setError('save')
    } finally {
      savingRef.current = false
      if (mountedRef.current) setSaving(false)
    }
  }

  const disabled = saving || !status?.supported
  const errorText = error === 'load'
    ? t('settings.general.launchAtLoginLoadFailed')
    : error === 'save' ? t('settings.general.launchAtLoginSaveFailed') : null

  return (
    <SettingsSection
      title={titleBadge ? <span className="inline-flex flex-wrap items-center gap-1.5"><span>{t('settings.general.launchAtLoginTitle')}</span>{titleBadge}</span> : t('settings.general.launchAtLoginTitle')}
      action={error === 'load' ? (
        <Button
          variant="ghost"
          size="sm"
          icon={<RotateCw size={14} strokeWidth={1.75} aria-hidden="true" />}
          loading={loading}
          onClick={() => void refresh()}
        >
          {t('settings.general.launchAtLoginRetry')}
        </Button>
      ) : undefined}
    >
      <SettingsGroup>
        <SettingsSwitchRow
          title={t('settings.general.launchAtLoginEnabled')}
          description={t('settings.general.launchAtLoginDescription')}
          checked={status?.openAtLogin ?? false}
          disabled={disabled}
          onChange={(enabled) => void update({
            openAtLogin: enabled,
            openAsHidden: enabled ? Boolean(status?.openAsHidden) : false,
          })}
        />
        {status?.supported && status.openAsHiddenSupported && status.openAtLogin && (
          <SettingsSwitchRow
            title={t('settings.general.launchAtLoginHidden')}
            description={t('settings.general.launchAtLoginHiddenDescription')}
            checked={status.openAsHidden}
            disabled={saving}
            onChange={(hidden) => void update({
              openAtLogin: true,
              openAsHidden: hidden,
            })}
          />
        )}
      </SettingsGroup>
      {status?.reason === 'unpackaged' && (
        <p className="mt-2 text-xs text-[var(--color-text-secondary)]">
          {t('settings.general.launchAtLoginUnpackagedHint')}
        </p>
      )}
      {status?.requiresApproval && (
        <p className="mt-2 text-xs text-[var(--color-text-secondary)]">
          {t('settings.general.launchAtLoginRequiresApproval')}
        </p>
      )}
      {errorText && (
        <p role="alert" className="mt-2 text-xs text-[var(--color-error)]">
          {errorText}
        </p>
      )}
    </SettingsSection>
  )
}
