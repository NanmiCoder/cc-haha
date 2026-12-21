import { beforeEach, describe, expect, it } from 'vitest'
import {
  DEFAULT_SIDEBAR_POSITION,
  SIDEBAR_POSITION_STORAGE_KEY,
  normalizeSidebarPosition,
  readStoredSidebarPosition,
  writeStoredSidebarPosition,
} from './sidebarPosition'

describe('sidebarPosition', () => {
  beforeEach(() => {
    window.localStorage.clear()
  })

  it('normalizes left and right values and defaults anything else to left', () => {
    expect(normalizeSidebarPosition('left')).toBe('left')
    expect(normalizeSidebarPosition('right')).toBe('right')
    expect(normalizeSidebarPosition('top')).toBe(DEFAULT_SIDEBAR_POSITION)
    expect(normalizeSidebarPosition(null)).toBe(DEFAULT_SIDEBAR_POSITION)
    expect(normalizeSidebarPosition(undefined)).toBe(DEFAULT_SIDEBAR_POSITION)
  })

  it('reads and writes values via storage and handles null or throwing storage safely', () => {
    expect(readStoredSidebarPosition()).toBe('left')
    writeStoredSidebarPosition('right')
    expect(window.localStorage.getItem(SIDEBAR_POSITION_STORAGE_KEY)).toBe('right')
    expect(readStoredSidebarPosition()).toBe('right')

    expect(readStoredSidebarPosition(null)).toBe('left')
    expect(() => writeStoredSidebarPosition('right', null)).not.toThrow()

    const throwingStorage = {
      getItem: () => { throw new Error('blocked') },
      setItem: () => { throw new Error('blocked') },
    }
    expect(readStoredSidebarPosition(throwingStorage)).toBe('left')
    expect(() => writeStoredSidebarPosition('right', throwingStorage)).not.toThrow()
  })
})
