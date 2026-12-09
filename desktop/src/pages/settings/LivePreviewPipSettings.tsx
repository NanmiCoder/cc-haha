import { useEffect, type ReactNode } from 'react'
import {
  SettingsGroup,
  SettingsSection,
  SettingsSwitchRow,
} from '@/components/settings/SettingsSection'
import { useTranslation } from '@/i18n'
import { isTouchH5Document } from '@/lib/touchH5'
import { useLivePreviewPipStore } from '@/stores/livePreviewPipStore'
import { useUIStore } from '@/stores/uiStore'

export function LivePreviewPipSettings({ titleBadge }: { titleBadge?: ReactNode } = {}) {
  const t = useTranslation()
  const isTouchH5 = isTouchH5Document()
  const enabled = useLivePreviewPipStore((s) => s.enabled)
  const preferencesLoaded = useLivePreviewPipStore((s) => s.preferencesLoaded)
  const saving = useLivePreviewPipStore((s) => s.saving)
  const hydratePreferences = useLivePreviewPipStore((s) => s.hydratePreferences)
  const setEnabled = useLivePreviewPipStore((s) => s.setEnabled)
  const addToast = useUIStore((s) => s.addToast)

  useEffect(() => {
    if (isTouchH5 || preferencesLoaded) return
    void hydratePreferences()
  }, [hydratePreferences, isTouchH5, preferencesLoaded])

  if (isTouchH5) return null

  return (
    <SettingsSection
      title={titleBadge
        ? (
            <span className="inline-flex flex-wrap items-center gap-1.5">
              <span>{t('settings.general.livePreviewPipTitle')}</span>
              {titleBadge}
            </span>
          )
        : t('settings.general.livePreviewPipTitle')}
      description={t('settings.general.livePreviewPipDescription')}
    >
      <SettingsGroup>
        <SettingsSwitchRow
          title={t('settings.general.livePreviewPipEnabled')}
          description={enabled
            ? t('settings.general.livePreviewPipHintOn')
            : t('settings.general.livePreviewPipHintOff')}
          checked={enabled}
          disabled={saving}
          onChange={(nextEnabled) => {
            void setEnabled(nextEnabled).then((ok) => {
              if (!ok) {
                addToast({
                  type: 'error',
                  message: t('settings.general.livePreviewPipSaveFailed'),
                })
              }
            })
          }}
        />
      </SettingsGroup>
    </SettingsSection>
  )
}
