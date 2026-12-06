import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  ACTIVITY_DISPLAY_MODE_STORAGE_KEY,
  DEFAULT_ACTIVITY_DISPLAY_MODE,
  initializeActivityDisplayMode,
  normalizeActivityDisplayMode,
  persistActivityDisplayMode,
  readActivityDisplayMode,
  useActivityDisplayModeStore,
} from './activityDisplayModeStore'

const CHAT_APPEARANCE_KEY = 'cc-haha-chat-appearance'

describe('activity display mode preference', () => {
  beforeEach(() => {
    localStorage.clear()
    useActivityDisplayModeStore.setState({ mode: DEFAULT_ACTIVITY_DISPLAY_MODE })
  })

  afterEach(() => {
    localStorage.clear()
    useActivityDisplayModeStore.setState({ mode: DEFAULT_ACTIVITY_DISPLAY_MODE })
  })

  it('defaults to compact and rejects unknown values', () => {
    expect(DEFAULT_ACTIVITY_DISPLAY_MODE).toBe('compact')
    expect(normalizeActivityDisplayMode(undefined)).toBe('compact')
    expect(normalizeActivityDisplayMode('verbose')).toBe('compact')
    expect(normalizeActivityDisplayMode({ mode: 'detailed' })).toBe('compact')
    expect(normalizeActivityDisplayMode('detailed')).toBe('detailed')
  })

  it('reads compact when the preference was never set', () => {
    expect(readActivityDisplayMode()).toBe('compact')
  })

  it('writes only its own key, leaving chat reading preferences untouched', () => {
    const appearance = { version: 1, font: 'serif', fontSize: 18, width: 'full' }
    localStorage.setItem(CHAT_APPEARANCE_KEY, JSON.stringify(appearance))

    useActivityDisplayModeStore.getState().setMode('detailed')

    expect(useActivityDisplayModeStore.getState().mode).toBe('detailed')
    expect(localStorage.getItem(ACTIVITY_DISPLAY_MODE_STORAGE_KEY)).toBe('detailed')
    expect(JSON.parse(localStorage.getItem(CHAT_APPEARANCE_KEY)!)).toEqual(appearance)
  })

  it('round trips a saved preference and syncs across storage events', () => {
    persistActivityDisplayMode('detailed')
    expect(readActivityDisplayMode()).toBe('detailed')

    const dispose = initializeActivityDisplayMode()
    try {
      expect(useActivityDisplayModeStore.getState().mode).toBe('detailed')

      localStorage.setItem(ACTIVITY_DISPLAY_MODE_STORAGE_KEY, 'compact')
      window.dispatchEvent(new StorageEvent('storage', {
        key: ACTIVITY_DISPLAY_MODE_STORAGE_KEY,
        storageArea: localStorage,
      }))
      expect(useActivityDisplayModeStore.getState().mode).toBe('compact')

      localStorage.setItem(ACTIVITY_DISPLAY_MODE_STORAGE_KEY, 'detailed')
      window.dispatchEvent(new StorageEvent('storage', {
        key: null,
        storageArea: localStorage,
      }))
      expect(useActivityDisplayModeStore.getState().mode).toBe('detailed')
    } finally {
      dispose()
    }
  })

  it('falls back safely when storage is corrupt or blocked', () => {
    localStorage.setItem(ACTIVITY_DISPLAY_MODE_STORAGE_KEY, 'constructor')
    expect(readActivityDisplayMode()).toBe('compact')

    const blocked = {
      getItem: () => { throw new Error('blocked') },
      setItem: () => { throw new Error('blocked') },
    }
    expect(readActivityDisplayMode(blocked)).toBe('compact')
    expect(() => persistActivityDisplayMode('detailed', blocked)).not.toThrow()
  })
})
