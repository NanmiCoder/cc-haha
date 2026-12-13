import { useEffect, useMemo, useState } from 'react'
import { SettingsRow } from '@/components/settings/SettingsSection'
import { Button } from '@/components/ui/Button'
import { SegmentedControl } from '@/components/ui/SegmentedControl'
import { TextArea } from '@/components/ui/TextArea'
import { useTranslation } from '@/i18n'
import { useSettingsStore } from '@/stores/settingsStore'
import { useUIStore } from '@/stores/uiStore'
import type { CustomSystemPromptMode } from '../../../../src/shared/customSystemPromptSettings'

/**
 * Settings-level system prompt. The CLI reads it at process start, so a save
 * reaches new sessions (and sessions resumed in a new process) but leaves a
 * running session on the prompt it started with.
 */
export function SystemPromptSettings() {
  const t = useTranslation()
  const addToast = useUIStore((s) => s.addToast)
  const saved = useSettingsStore((state) => state.customSystemPrompt)
  const setCustomSystemPrompt = useSettingsStore((state) => state.setCustomSystemPrompt)
  const [modeDraft, setModeDraft] = useState<CustomSystemPromptMode>(saved.mode)
  const [textDraft, setTextDraft] = useState(saved.text)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)

  // Follow settings that arrive later (initial fetchAll) or from another
  // window. Typing only touches the drafts, so this never fights the editor.
  useEffect(() => {
    setModeDraft(saved.mode)
    setTextDraft(saved.text)
  }, [saved.mode, saved.text])

  const modeItems = useMemo(
    () => (['off', 'append', 'replace'] as const).map((mode) => ({
      value: mode,
      label: t(
        mode === 'off'
          ? 'settings.general.systemPromptModeOff'
          : mode === 'append'
            ? 'settings.general.systemPromptModeAppend'
            : 'settings.general.systemPromptModeReplace',
      ),
      disabled: saving,
    })),
    [saving, t],
  )

  const normalizedText = textDraft.trim()
  const dirty = modeDraft !== saved.mode || normalizedText !== saved.text
  const textMissing = modeDraft !== 'off' && normalizedText.length === 0

  async function save() {
    setError(null)
    setSaving(true)
    try {
      await setCustomSystemPrompt({ mode: modeDraft, text: normalizedText })
      addToast({ type: 'success', message: t('settings.general.systemPromptSaved') })
    } catch {
      setError(t('settings.general.systemPromptSaveFailed'))
    } finally {
      setSaving(false)
    }
  }

  return (
    <SettingsRow
      title={t('settings.general.systemPromptTitle')}
      description={t('settings.general.systemPromptDescription')}
      layout="stack"
      data-testid="system-prompt-setting"
      footer={(
        <div className="space-y-3">
          {modeDraft !== 'off' && (
            <TextArea
              label={t('settings.general.systemPromptTextLabel')}
              hint={t('settings.general.systemPromptTextHint')}
              rows={6}
              spellCheck={false}
              value={textDraft}
              disabled={saving}
              onChange={(event) => setTextDraft(event.target.value)}
            />
          )}
          <div className="flex flex-wrap items-center gap-2">
            <Button
              size="base"
              variant="secondary"
              className="shrink-0 whitespace-nowrap"
              disabled={!dirty || textMissing}
              loading={saving}
              onClick={() => void save()}
            >
              {t('common.save')}
            </Button>
            <span
              className="min-w-0 text-xs leading-[1.5] text-[var(--color-text-tertiary)]"
              role="status"
              aria-live="polite"
            >
              {t(saving
                ? 'settings.general.systemPromptSaving'
                : dirty
                  ? 'settings.general.systemPromptUnsaved'
                  : 'settings.general.systemPromptRestartHint')}
            </span>
          </div>
          {error && (
            <p role="alert" className="text-xs leading-[1.5] text-[var(--color-error)]">
              {error}
            </p>
          )}
        </div>
      )}
    >
      <SegmentedControl
        label={t('settings.general.systemPromptModeLabel')}
        items={modeItems}
        value={modeDraft}
        onChange={setModeDraft}
        size="sm"
        layout="auto"
      />
    </SettingsRow>
  )
}
