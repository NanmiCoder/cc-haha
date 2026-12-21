import { useEffect, useState } from 'react'
import { Palette } from 'lucide-react'
import { useTranslation, type Locale } from '@/i18n'
import { useSettingsStore } from '@/stores/settingsStore'
import { useUIStore, type SidebarPosition } from '@/stores/uiStore'
import { useCustomThemeStore } from '@/stores/customThemeStore'
import { settingsApi } from '@/api/settings'
import { modelsApi } from '@/api/models'
import { SettingsBlock, SettingsGroup, SettingsRow, SettingsSection, SettingsSwitchRow } from '@/components/settings/SettingsSection'
import { Button } from '@/components/ui/Button'
import { SelectField, type SelectFieldProps } from '@/components/ui/SelectField'
import type { ChatSendBehavior, ThemeMode, UserSettings, EffortLevel } from '@/types/settings'
import { isDarkTheme } from '@/types/settings'
import { isPublicAccessRuntime } from '@/lib/publicAccessRuntime'
import { getServerBaseUrl } from '@/lib/desktopRuntime'
import { isTouchH5Document } from '@/lib/touchH5'
import { AUTO_QUESTION_TIMEOUT_OPTIONS } from '../../../../src/shared/autoQuestionSettings'
import { CustomThemeGallery } from '@/features/themeDiy/CustomThemeGallery'
import { SettingsHelpTopic } from './SettingsHelpTopic'

function isLocalLoopbackServer(): boolean {
  if (isPublicAccessRuntime()) return false
  try {
    const { hostname } = new URL(getServerBaseUrl())
    return hostname === 'localhost' || hostname === '127.0.0.1' || hostname === '::1' || hostname === '[::1]'
  } catch {
    return false
  }
}

type H5AppearanceOption = 'system' | ThemeMode

export function H5GeneralSettings() {
  const t = useTranslation()
  const settings = useSettingsStore()
  const theme = useUIStore((state) => state.theme)
  const followSystemTheme = useUIStore((state) => state.followSystemTheme)
  const sidebarPosition = useUIStore((state) => state.sidebarPosition)
  const setSidebarPosition = useUIStore((state) => state.setSidebarPosition)
  const customThemeState = useCustomThemeStore((state) => state.state)
  const customThemesLoaded = useCustomThemeStore((state) => state.loaded)
  const loadCustomThemes = useCustomThemeStore((state) => state.loadThemes)
  const openThemeDiyStudio = useCustomThemeStore((state) => state.openStudio)
  const selectCustomTheme = useCustomThemeStore((state) => state.selectCustomTheme)
  const selectBuiltinTheme = useCustomThemeStore((state) => state.selectBuiltinTheme)
  const themeDiyAvailable = isLocalLoopbackServer()
  useEffect(() => {
    if (themeDiyAvailable && !customThemesLoaded) {
      void loadCustomThemes()
    }
  }, [themeDiyAvailable, customThemesLoaded, loadCustomThemes])
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState(false)
  const save = async (patch: Partial<UserSettings>) => {
    setBusy(true)
    setFailed(false)
    try {
      await settingsApi.updateUser(patch)
      await settings.fetchAll()
    } catch { setFailed(true) }
    finally { setBusy(false) }
  }
  const effort = async (level: EffortLevel) => {
    setBusy(true)
    setFailed(false)
    try { await modelsApi.setEffort(level); useSettingsStore.setState({ effortLevel: level }) }
    catch { setFailed(true) }
    finally { setBusy(false) }
  }
  const languages: { value: Locale, label: string }[] = [
    { value: 'en', label: 'English' }, { value: 'zh', label: '简体中文' }, { value: 'zh-TW', label: '繁體中文' }, { value: 'jp', label: '日本語' }, { value: 'kr', label: '한국어' },
  ]
  const appearanceValue: H5AppearanceOption = followSystemTheme ? 'system' : theme
  const themes: { value: H5AppearanceOption, label: string }[] = [
    { value: 'system', label: t('settings.general.appearance.followSystem') },
    { value: 'white', label: t('settings.general.appearance.white') },
    { value: 'dark', label: t('settings.general.appearance.dark') },
  ]
  const effortLabels = {
    low: t('settings.general.effort.low'), medium: t('settings.general.effort.medium'), high: t('settings.general.effort.high'),
    xhigh: t('settings.general.effort.xhigh'), max: t('settings.general.effort.max'),
  }
  const levels: EffortLevel[] = ['low', 'medium', 'high', 'xhigh', 'max']
  const supported = settings.currentModel?.supportedReasoningEfforts
  const effortOptions = !settings.currentModel ? [] : levels.filter((value) => supported ? supported.includes(value) : value !== 'xhigh')
  const selectedEffort = effortOptions.includes(settings.effortLevel) ? settings.effortLevel : effortOptions[0] ?? settings.effortLevel
  const responseLanguages = [{ value: '', label: t('settings.general.responseLangDefault') },
    { value: 'english', label: 'English' }, { value: 'chinese', label: '中文' }, { value: 'japanese', label: '日本語' }, { value: 'korean', label: '한국어' }]
  if (settings.responseLanguage && !responseLanguages.some((item) => item.value === settings.responseLanguage)) responseLanguages.push({ value: settings.responseLanguage, label: settings.responseLanguage })
  const styles = [{ value: 'default', label: t('settings.general.outputStyleBuiltin.default.label') },
    { value: 'Explanatory', label: t('settings.general.outputStyleBuiltin.explanatory.label') }, { value: 'Learning', label: t('settings.general.outputStyleBuiltin.learning.label') }]
  if (settings.outputStyle && !styles.some((item) => item.value === settings.outputStyle)) styles.push({ value: settings.outputStyle, label: settings.outputStyle })
  // Native selects on purpose: this pane renders on a phone, where the OS
  // picker is the usable one. Each sits in a settings row, named by its title.
  const select = <T extends string>(label: string, field: Omit<SelectFieldProps<T>, 'label' | 'labelHidden' | 'size'>) => (
    <SettingsRow title={label}>
      <SelectField<T> {...field} label={label} labelHidden size="md" containerClassName="w-full sm:w-[220px]" />
    </SettingsRow>
  )
  return <div className="w-full min-w-0">
    {failed && <p role="alert" className="mb-4 text-[13px] text-[var(--color-error)]">{t('publicAccess.genericError')}</p>}
    <SettingsSection
      className="mt-0"
      title={t('settings.general.appearanceTitle')}
      description={t('h5Settings.browserOnly')}
      action={
        themeDiyAvailable ? (
          <Button
            size="sm"
            variant="tonal-outline"
            data-testid="open-theme-diy-button"
            icon={<Palette className="h-3.5 w-3.5" strokeWidth={1.75} />}
            onClick={() => void openThemeDiyStudio({ preferWindow: false })}
          >
            {t('themeDiy.entryButton')}
          </Button>
        ) : undefined
      }
    >
      <SettingsGroup>
        {select<H5AppearanceOption>(t('settings.general.appearanceTitle'), {
          value: appearanceValue,
          options: themes,
          onChange: (value) => {
            if (value === 'system') {
              useUIStore.getState().setFollowSystemTheme(true)
              useCustomThemeStore.getState().syncAppliedOverlay()
              return
            }
            useUIStore.getState().setFollowSystemTheme(false)
            if (themeDiyAvailable) void selectBuiltinTheme(value)
            void settings.setTheme(value)
          },
        })}
        {themeDiyAvailable && (
          <SettingsBlock className="px-4 pb-4 pt-1">
            <CustomThemeGallery
              preferWindow={false}
              groundFilter={followSystemTheme ? (isDarkTheme(theme) ? 'dark' : 'light') : undefined}
              selectedThemeId={
                followSystemTheme
                  ? (isDarkTheme(theme) ? customThemeState.darkCustomThemeId : customThemeState.lightCustomThemeId)
                  : customThemeState.activeCustomThemeId
              }
              onSelect={(themeId) =>
                void selectCustomTheme(
                  themeId,
                  followSystemTheme ? (isDarkTheme(theme) ? 'dark' : 'light') : 'active',
                )
              }
            />
          </SettingsBlock>
        )}
        {!isTouchH5Document() && select<SidebarPosition>(t('settings.general.appearance.sidebarPosition'), {
          value: sidebarPosition,
          options: [
            { value: 'left', label: t('settings.general.appearance.sidebarPositionLeft') },
            { value: 'right', label: t('settings.general.appearance.sidebarPositionRight') },
          ],
          onChange: setSidebarPosition,
        })}
        {select<Locale>(t('settings.general.languageTitle'), { value: settings.locale, options: languages, onChange: settings.setLocale })}
      </SettingsGroup>
    </SettingsSection>
    <SettingsSection title={t('h5Settings.agentPreferences')} description={t('h5Settings.agentPreferencesHint')}>
      <SettingsGroup>
        {select(t('settings.general.responseLangTitle'), { disabled: busy, value: settings.responseLanguage, options: responseLanguages, onChange: (language) => void save({ language }) })}
        {select(t('settings.general.outputStyleTitle'), { disabled: busy, value: settings.outputStyle || 'default', options: styles, onChange: (outputStyle) => void save({ outputStyle }) })}
        {select<EffortLevel>(t('h5Settings.effort'), { disabled: busy || !effortOptions.length, value: selectedEffort, options: effortOptions.map((value) => ({ value, label: effortLabels[value] })), onChange: (value) => void effort(value) })}
        {select<ChatSendBehavior>(t('h5Settings.sendBehavior'), { disabled: busy, value: settings.chatSendBehavior, options: [{ value: 'enter', label: t('h5Settings.enter') }, { value: 'modifierEnter', label: t('h5Settings.modifierEnter') }], onChange: (chatSendBehavior) => void save({ chatSendBehavior }) })}
        <SettingsSwitchRow disabled={busy} checked={settings.thinkingEnabled} title={t('settings.general.thinkingEnabled')} description={t('settings.general.thinkingDescription')} help={<SettingsHelpTopic topic="thinking" />} onChange={(alwaysThinkingEnabled) => void save({ alwaysThinkingEnabled })} />
        <SettingsSwitchRow disabled={busy} checked={settings.workflowKeywordTriggerEnabled} title={t('settings.general.workflowKeywordEnabled')} description={t('settings.general.workflowKeywordDescription')} help={<SettingsHelpTopic topic="ultracode" />} onChange={(workflowKeywordTriggerEnabled) => void save({ workflowKeywordTriggerEnabled })} />
        <SettingsSwitchRow
          disabled={busy}
          checked={settings.autoQuestion.enabled}
          title={t('settings.general.autoQuestionEnabled')}
          description={t('settings.general.autoQuestionHint')}
          help={<SettingsHelpTopic topic="autoQuestion" />}
          onChange={(enabled) => void save({ autoQuestion: { ...settings.autoQuestion, enabled } })}
        />
        {settings.autoQuestion.enabled && select(t('settings.general.autoQuestionTimeout'), {
          disabled: busy,
          value: String(settings.autoQuestion.timeoutMinutes),
          options: AUTO_QUESTION_TIMEOUT_OPTIONS.map((minutes) => ({
            value: String(minutes),
            label: t('settings.general.autoQuestionMinutes', { count: minutes }),
          })),
          onChange: (value) => void save({
            autoQuestion: { ...settings.autoQuestion, timeoutMinutes: Number(value) },
          }),
        })}
      </SettingsGroup>
    </SettingsSection>
  </div>
}
