/**
 * Settings-level system prompt customisation.
 *
 * Mirrors the CLI flags so the desktop setting and a terminal invocation mean
 * the same thing: `append` is `--append-system-prompt`, `replace` is
 * `--system-prompt`, and `off` leaves the default prompt untouched.
 */
export type CustomSystemPromptMode = 'off' | 'append' | 'replace'

export type CustomSystemPromptSettings = {
  mode: CustomSystemPromptMode
  text: string
}

export const CUSTOM_SYSTEM_PROMPT_MODES = ['off', 'append', 'replace'] as const

export const DEFAULT_CUSTOM_SYSTEM_PROMPT_SETTINGS: CustomSystemPromptSettings = {
  mode: 'off',
  text: '',
}

/**
 * Missing or malformed values fall back per field, so a half-written settings
 * entry keeps whatever part is still readable instead of dropping both.
 */
export function normalizeCustomSystemPromptSettings(
  value: unknown,
): CustomSystemPromptSettings {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return { ...DEFAULT_CUSTOM_SYSTEM_PROMPT_SETTINGS }
  }
  const record = value as Record<string, unknown>
  return {
    mode: CUSTOM_SYSTEM_PROMPT_MODES.find(mode => mode === record.mode) ?? 'off',
    text: typeof record.text === 'string' ? record.text.trim() : '',
  }
}
