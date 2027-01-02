import {
  normalizeCustomSystemPromptSettings,
  type CustomSystemPromptSettings,
} from '../../shared/customSystemPromptSettings.js'
import { getInitialSettings } from './settings.js'
import type { SettingsJson } from './types.js'

export type {
  CustomSystemPromptMode,
  CustomSystemPromptSettings,
} from '../../shared/customSystemPromptSettings.js'

export function readCustomSystemPromptSetting(
  settings: SettingsJson = getInitialSettings(),
): CustomSystemPromptSettings {
  return normalizeCustomSystemPromptSettings(settings.customSystemPrompt)
}

/**
 * Lay the settings-level prompt over the flag-driven chain.
 *
 * Precedence follows the CLI flags: an explicit `--system-prompt` keeps the
 * replacement slot, and append text lands after every other append segment
 * (side-chat and teammate boundaries, teammate addendum, proactive and
 * assistant addenda) so those stay next to the scope they describe.
 */
export function applyCustomSystemPrompt({
  systemPrompt,
  appendSystemPrompt,
  setting,
  allowReplace = true,
}: {
  systemPrompt: string | undefined
  appendSystemPrompt: string | undefined
  setting: CustomSystemPromptSettings
  /**
   * The lean agent profile rejects `--system-prompt` (and resumes sessions on
   * their own profile), so its replacement layer stays closed here too while
   * appending keeps working, exactly like `--append-system-prompt`.
   */
  allowReplace?: boolean
}): {
  systemPrompt: string | undefined
  appendSystemPrompt: string | undefined
} {
  if (setting.mode === 'off' || setting.text.length === 0) {
    return { systemPrompt, appendSystemPrompt }
  }
  if (setting.mode === 'replace') {
    if (!allowReplace) return { systemPrompt, appendSystemPrompt }
    if (systemPrompt && systemPrompt.trim().length > 0) {
      return { systemPrompt, appendSystemPrompt }
    }
    return { systemPrompt: setting.text, appendSystemPrompt }
  }
  return {
    systemPrompt,
    appendSystemPrompt: appendSystemPrompt
      ? `${appendSystemPrompt}\n\n${setting.text}`
      : setting.text,
  }
}
