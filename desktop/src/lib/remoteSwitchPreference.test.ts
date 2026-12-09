import { describe, expect, test } from 'vitest'
import {
  DEFAULT_REMOTE_SWITCH_PREFERENCE,
  REMOTE_SWITCH_PREFERENCE_STORAGE_KEY,
  REMOTE_SWITCH_PREFERENCE_VERSION,
  migrateRemoteSwitchPreferenceKey,
  normalizeRemoteSwitchPreference,
  persistRemoteSwitchPreference,
  readRemoteSwitchPreference,
  serializeRemoteSwitchPreference,
} from './remoteSwitchPreference'

function createStorage(initial: Record<string, string> = {}) {
  const data = new Map(Object.entries(initial))
  return {
    data,
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => {
      data.set(key, value)
    },
  }
}

describe('remote switch preference', () => {
  test('defaults both choices to ask when nothing is stored', () => {
    expect(readRemoteSwitchPreference(createStorage())).toEqual({
      busyPolicy: 'ask',
      windowMode: 'ask',
    })
    expect(DEFAULT_REMOTE_SWITCH_PREFERENCE).toEqual({ busyPolicy: 'ask', windowMode: 'ask' })
  })

  test('falls back to ask per field for invalid, damaged, or missing values', () => {
    expect(normalizeRemoteSwitchPreference(null)).toEqual({
      busyPolicy: 'ask',
      windowMode: 'ask',
    })
    expect(normalizeRemoteSwitchPreference({ busyPolicy: 'stop' })).toEqual({
      busyPolicy: 'stop',
      windowMode: 'ask',
    })
    expect(normalizeRemoteSwitchPreference({ busyPolicy: 'nope', windowMode: 'currentWindow' })).toEqual({
      busyPolicy: 'ask',
      windowMode: 'currentWindow',
    })
    expect(normalizeRemoteSwitchPreference({ busyPolicy: 42, windowMode: ['ask'] })).toEqual({
      busyPolicy: 'ask',
      windowMode: 'ask',
    })
  })

  test('reads a corrupt document as the defaults without throwing', () => {
    const storage = createStorage({ [REMOTE_SWITCH_PREFERENCE_STORAGE_KEY]: '{not json' })
    expect(readRemoteSwitchPreference(storage)).toEqual({
      busyPolicy: 'ask',
      windowMode: 'ask',
    })
  })

  test('persists and reads back the chosen values in the versioned shape', () => {
    const storage = createStorage()
    persistRemoteSwitchPreference({ busyPolicy: 'stop', windowMode: 'newWindow' }, storage)

    expect(JSON.parse(storage.data.get(REMOTE_SWITCH_PREFERENCE_STORAGE_KEY)!)).toEqual({
      version: REMOTE_SWITCH_PREFERENCE_VERSION,
      busyPolicy: 'stop',
      windowMode: 'newWindow',
    })
    expect(readRemoteSwitchPreference(storage)).toEqual({
      busyPolicy: 'stop',
      windowMode: 'newWindow',
    })
  })

  test('persist normalizes invalid input before writing', () => {
    const storage = createStorage()
    persistRemoteSwitchPreference(
      { busyPolicy: 'bogus', windowMode: 'newWindow' } as never,
      storage,
    )
    expect(readRemoteSwitchPreference(storage)).toEqual({
      busyPolicy: 'ask',
      windowMode: 'newWindow',
    })
  })

  test('reads a document from a newer schema as the defaults and leaves it in place', () => {
    const future = JSON.stringify({ version: REMOTE_SWITCH_PREFERENCE_VERSION + 1, busyPolicy: 'stop', windowMode: 'newWindow' })
    const storage = createStorage({ [REMOTE_SWITCH_PREFERENCE_STORAGE_KEY]: future })

    expect(readRemoteSwitchPreference(storage)).toEqual({
      busyPolicy: 'ask',
      windowMode: 'ask',
    })
    expect(storage.data.get(REMOTE_SWITCH_PREFERENCE_STORAGE_KEY)).toBe(future)
  })

  test('migration leaves canonical values untouched and rewrites invalid ones', () => {
    const missing = createStorage()
    expect(migrateRemoteSwitchPreferenceKey(missing)).toBe(false)
    expect(missing.data.has(REMOTE_SWITCH_PREFERENCE_STORAGE_KEY)).toBe(false)

    const canonical = serializeRemoteSwitchPreference({ busyPolicy: 'keep', windowMode: 'currentWindow' })
    const valid = createStorage({ [REMOTE_SWITCH_PREFERENCE_STORAGE_KEY]: canonical })
    expect(migrateRemoteSwitchPreferenceKey(valid)).toBe(false)
    expect(valid.data.get(REMOTE_SWITCH_PREFERENCE_STORAGE_KEY)).toBe(canonical)

    const legacy = createStorage({
      [REMOTE_SWITCH_PREFERENCE_STORAGE_KEY]: JSON.stringify({ busyPolicy: 'stop', windowMode: 'unknown' }),
    })
    expect(migrateRemoteSwitchPreferenceKey(legacy)).toBe(true)
    expect(JSON.parse(legacy.data.get(REMOTE_SWITCH_PREFERENCE_STORAGE_KEY)!)).toEqual({
      version: REMOTE_SWITCH_PREFERENCE_VERSION,
      busyPolicy: 'stop',
      windowMode: 'ask',
    })
  })

  test('migration preserves a newer document', () => {
    const future = JSON.stringify({ version: REMOTE_SWITCH_PREFERENCE_VERSION + 1, busyPolicy: 'stop', windowMode: 'newWindow' })
    const storage = createStorage({ [REMOTE_SWITCH_PREFERENCE_STORAGE_KEY]: future })

    expect(migrateRemoteSwitchPreferenceKey(storage)).toBe(false)
    expect(storage.data.get(REMOTE_SWITCH_PREFERENCE_STORAGE_KEY)).toBe(future)
  })
})
