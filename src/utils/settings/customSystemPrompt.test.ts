import { describe, expect, test } from 'bun:test'
import {
  CUSTOM_SYSTEM_PROMPT_MODES,
  DEFAULT_CUSTOM_SYSTEM_PROMPT_SETTINGS,
  normalizeCustomSystemPromptSettings,
} from '../../shared/customSystemPromptSettings.js'
import {
  applyCustomSystemPrompt,
  readCustomSystemPromptSetting,
} from './customSystemPrompt.js'
import { validateSettingsFileContent } from './validation.js'
import type { SettingsJson } from './types.js'

const SETTING_TEXT = 'Always answer in terse bullet points.'

describe('normalizeCustomSystemPromptSettings', () => {
  test('treats a missing or non-object value as off', () => {
    expect(normalizeCustomSystemPromptSettings(undefined)).toEqual(
      DEFAULT_CUSTOM_SYSTEM_PROMPT_SETTINGS,
    )
    expect(normalizeCustomSystemPromptSettings(null)).toEqual(
      DEFAULT_CUSTOM_SYSTEM_PROMPT_SETTINGS,
    )
    expect(normalizeCustomSystemPromptSettings('replace')).toEqual(
      DEFAULT_CUSTOM_SYSTEM_PROMPT_SETTINGS,
    )
    expect(normalizeCustomSystemPromptSettings(['replace'])).toEqual(
      DEFAULT_CUSTOM_SYSTEM_PROMPT_SETTINGS,
    )
  })

  test('keeps a chosen mode readable before any text is typed', () => {
    expect(normalizeCustomSystemPromptSettings({ mode: 'replace' })).toEqual({
      mode: 'replace',
      text: '',
    })
  })

  test('trims text and drops an unknown mode but keeps the text', () => {
    expect(
      normalizeCustomSystemPromptSettings({
        mode: 'append',
        text: `  ${SETTING_TEXT}  `,
      }),
    ).toEqual({ mode: 'append', text: SETTING_TEXT })
    expect(
      normalizeCustomSystemPromptSettings({ mode: 'prepend', text: SETTING_TEXT }),
    ).toEqual({ mode: 'off', text: SETTING_TEXT })
    expect(normalizeCustomSystemPromptSettings({ mode: 'append', text: 42 })).toEqual({
      mode: 'append',
      text: '',
    })
  })

  test('exposes every mode the schema accepts', () => {
    expect([...CUSTOM_SYSTEM_PROMPT_MODES]).toEqual(['off', 'append', 'replace'])
  })
})

describe('readCustomSystemPromptSetting', () => {
  test('reads the customSystemPrompt entry from merged settings', () => {
    const settings = {
      customSystemPrompt: { mode: 'replace', text: SETTING_TEXT },
    } satisfies SettingsJson
    expect(readCustomSystemPromptSetting(settings)).toEqual({
      mode: 'replace',
      text: SETTING_TEXT,
    })
  })

  test('is off when the settings file predates the key', () => {
    expect(readCustomSystemPromptSetting({} satisfies SettingsJson)).toEqual(
      DEFAULT_CUSTOM_SYSTEM_PROMPT_SETTINGS,
    )
  })
})

describe('settings file validation', () => {
  test('accepts the customSystemPrompt entry so the file stays editable', () => {
    expect(
      validateSettingsFileContent(
        JSON.stringify({ customSystemPrompt: { mode: 'append', text: SETTING_TEXT } }),
      ),
    ).toEqual({ isValid: true })
  })

  test('rejects an unknown mode, matching the runtime normalizer', () => {
    expect(
      validateSettingsFileContent(
        JSON.stringify({ customSystemPrompt: { mode: 'prepend', text: SETTING_TEXT } }),
      ).isValid,
    ).toBe(false)
  })
})

describe('applyCustomSystemPrompt', () => {
  test('leaves the chain untouched when the setting is off', () => {
    expect(
      applyCustomSystemPrompt({
        systemPrompt: undefined,
        appendSystemPrompt: 'boundary',
        setting: DEFAULT_CUSTOM_SYSTEM_PROMPT_SETTINGS,
      }),
    ).toEqual({ systemPrompt: undefined, appendSystemPrompt: 'boundary' })
  })

  test('leaves the chain untouched when the mode is set but no text is typed', () => {
    expect(
      applyCustomSystemPrompt({
        systemPrompt: undefined,
        appendSystemPrompt: 'boundary',
        setting: { mode: 'replace', text: '' },
      }),
    ).toEqual({ systemPrompt: undefined, appendSystemPrompt: 'boundary' })
  })

  test('appends the setting text at the end of the existing append chain', () => {
    expect(
      applyCustomSystemPrompt({
        systemPrompt: undefined,
        appendSystemPrompt: 'side chat boundary',
        setting: { mode: 'append', text: SETTING_TEXT },
      }),
    ).toEqual({
      systemPrompt: undefined,
      appendSystemPrompt: `side chat boundary\n\n${SETTING_TEXT}`,
    })
  })

  test('appends the setting text when the chain has no append segment', () => {
    expect(
      applyCustomSystemPrompt({
        systemPrompt: undefined,
        appendSystemPrompt: undefined,
        setting: { mode: 'append', text: SETTING_TEXT },
      }),
    ).toEqual({ systemPrompt: undefined, appendSystemPrompt: SETTING_TEXT })
  })

  test('replaces the default prompt when no --system-prompt flag was given', () => {
    expect(
      applyCustomSystemPrompt({
        systemPrompt: undefined,
        appendSystemPrompt: undefined,
        setting: { mode: 'replace', text: SETTING_TEXT },
      }),
    ).toEqual({ systemPrompt: SETTING_TEXT, appendSystemPrompt: undefined })
  })

  test('keeps an explicit --system-prompt flag authoritative', () => {
    expect(
      applyCustomSystemPrompt({
        systemPrompt: 'from --system-prompt',
        appendSystemPrompt: undefined,
        setting: { mode: 'replace', text: SETTING_TEXT },
      }),
    ).toEqual({
      systemPrompt: 'from --system-prompt',
      appendSystemPrompt: undefined,
    })
  })

  test('does not treat a blank flag value as an override', () => {
    expect(
      applyCustomSystemPrompt({
        systemPrompt: '  ',
        appendSystemPrompt: undefined,
        setting: { mode: 'replace', text: SETTING_TEXT },
      }),
    ).toEqual({ systemPrompt: SETTING_TEXT, appendSystemPrompt: undefined })
  })

  test('replace mode leaves append segments alone', () => {
    expect(
      applyCustomSystemPrompt({
        systemPrompt: undefined,
        appendSystemPrompt: 'teammate addendum',
        setting: { mode: 'replace', text: SETTING_TEXT },
      }),
    ).toEqual({
      systemPrompt: SETTING_TEXT,
      appendSystemPrompt: 'teammate addendum',
    })
  })

  test('the lean profile keeps its replacement layer closed but still appends', () => {
    expect(
      applyCustomSystemPrompt({
        systemPrompt: undefined,
        appendSystemPrompt: undefined,
        setting: { mode: 'replace', text: SETTING_TEXT },
        allowReplace: false,
      }),
    ).toEqual({ systemPrompt: undefined, appendSystemPrompt: undefined })

    expect(
      applyCustomSystemPrompt({
        systemPrompt: undefined,
        appendSystemPrompt: undefined,
        setting: { mode: 'append', text: SETTING_TEXT },
        allowReplace: false,
      }),
    ).toEqual({ systemPrompt: undefined, appendSystemPrompt: SETTING_TEXT })
  })
})
