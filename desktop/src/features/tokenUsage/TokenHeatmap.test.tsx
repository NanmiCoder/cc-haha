import { beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen } from '@testing-library/react'
import '@testing-library/jest-dom'

import type { ActivityStatsResponse } from '../../api/activityStats'
import { useSettingsStore } from '../../stores/settingsStore'
import { TokenHeatmap } from './TokenHeatmap'

function makeStats(): ActivityStatsResponse {
  const today = new Date()
  const key = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}`
  return {
    range: 'all',
    source: 'all',
    generatedAt: today.toISOString(),
    totalSessions: 42,
    totalMessages: 400,
    totalDays: 1,
    activeDays: 1,
    streaks: {
      currentStreak: 1,
      longestStreak: 1,
      currentStreakStart: key,
      longestStreakStart: key,
      longestStreakEnd: key,
    },
    dailyActivity: [{ date: key, messageCount: 400, sessionCount: 42, toolCallCount: 120 }],
    dailyModelTokens: [{ date: key, tokensByModel: { 'group/auto-deepseek-v4-1-flash': 3_050_000_000 } }],
    longestSession: null,
    modelUsage: {
      'group/auto-deepseek-v4-1-flash': {
        inputTokens: 100_000_000,
        outputTokens: 50_000_000,
        cacheReadInputTokens: 2_900_000_000,
        cacheCreationInputTokens: 0,
        costUSD: 0,
      },
    },
    unpricedModels: ['group/auto-deepseek-v4-1-flash'],
    toolUsage: {},
    skillUsage: {},
    firstSessionDate: key,
    lastSessionDate: key,
    peakActivityDay: key,
    peakActivityHour: 10,
    totalSpeculationTimeSavedMs: 0,
  }
}

describe('TokenHeatmap tooltip clamping', () => {
  beforeEach(() => {
    useSettingsStore.setState({ locale: 'en' })
  })

  it('right-anchors and bounds the tooltip on rightmost weeks so wide content cannot overflow', () => {
    const clientWidthSpy = vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(600)
    try {
      render(<TokenHeatmap stats={makeStats()} locale="en" />)
      const cells = screen.getAllByRole('gridcell')
      const rightmostCell = cells.at(-1)!

      fireEvent.mouseEnter(rightmostCell)
      const tooltip = screen.getByRole('tooltip')
      expect(tooltip).toHaveClass('overflow-hidden')
      expect(tooltip.style.right).toBe('0px')
      expect(tooltip.style.left).toBe('')
      expect(Number.parseFloat(tooltip.style.maxWidth)).toBeLessThanOrEqual(280)
      for (const line of Array.from(tooltip.children)) {
        expect(line).toHaveClass('truncate')
      }

      // Weekly mode produces longer date-range headings and stays right-anchored on the last week.
      fireEvent.click(screen.getByRole('radio', { name: 'Weekly' }))
      fireEvent.mouseEnter(screen.getAllByRole('gridcell').at(-1)!)
      const weeklyTooltip = screen.getByRole('tooltip')
      expect(weeklyTooltip.style.right).toBe('0px')
      expect(weeklyTooltip.style.left).toBe('')
    } finally {
      clientWidthSpy.mockRestore()
    }
  })

  it('flips a near-right week to right-anchoring when the measured tooltip exceeds the remaining space', () => {
    const clientWidthSpy = vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(760)
    const offsetWidthSpy = vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(260)
    try {
      render(<TokenHeatmap stats={makeStats()} locale="en" />)
      const cells = screen.getAllByRole('gridcell')

      // A week well inside the left half stays anchored by `left`.
      const middleCell = cells[10 * 7]!
      fireEvent.mouseEnter(middleCell)
      const midTooltip = screen.getByRole('tooltip')
      expect(midTooltip.style.left).not.toBe('')
      expect(midTooltip.style.right).toBe('')

      // Week 40 sits close enough to the right edge that a 260px tooltip would overflow if left-anchored.
      const nearRightCell = cells[40 * 7]!
      fireEvent.mouseEnter(nearRightCell)
      const rightTooltip = screen.getByRole('tooltip')
      expect(rightTooltip.style.right).toBe('0px')
      expect(rightTooltip.style.left).toBe('')
    } finally {
      clientWidthSpy.mockRestore()
      offsetWidthSpy.mockRestore()
    }
  })
})
