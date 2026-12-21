import { describe, expect, it } from 'vitest'
import {
  boundActivityText,
  copyChatPreview,
  didBoundActivityEvict,
  truncateActivityPreview,
} from './chatHistoryBudget'
import type { AgentTaskNotification } from '../types/chat'

describe('chat activity retention', () => {
  it('retains recent terminal records and every active lifecycle, including active-to-terminal transitions', () => {
    const records = Object.fromEntries(Array.from({ length: 700 }, (_, index) => [String(index), {
      taskId: String(index), status: 'completed', updatedAt: index,
    }]))
    records.active = { taskId: 'active', status: 'running', updatedAt: 0 }
    const bounded = boundActivityText(records, 1024 * 1024)!
    expect(Object.keys(bounded)).toHaveLength(501)
    expect(bounded['199']).toBeUndefined()
    expect(bounded['200']).toBe(records['200'])
    expect(bounded.active).toBe(records.active)
    expect(didBoundActivityEvict(bounded)).toBe(true)
    const completed = boundActivityText({ ...bounded, active: { ...bounded.active!, status: 'completed', updatedAt: 999 } }, 1024 * 1024)!
    expect(Object.keys(completed)).toHaveLength(500)
    expect(completed.active).toMatchObject({ taskId: 'active', status: 'completed', updatedAt: 999 })
    expect(completed['200']).toBeUndefined()
    const allRunning = Object.fromEntries(Array.from({ length: 1000 }, (_, index) => [String(index), { taskId: String(index), status: 'running' }]))
    expect(boundActivityText(allRunning, 1024, 2)).toBe(allRunning)
    expect(didBoundActivityEvict(allRunning)).toBe(false)
  })

  it('memoizes unchanged activity records by identity and budgets instead of scanning on each delta', () => {
    let enumerations = 0
    const records = new Proxy({ task: { status: 'completed', result: 'result' } }, {
      ownKeys(target) { enumerations++; return Reflect.ownKeys(target) },
    })
    const first = boundActivityText(records, 1024, 500)
    for (let index = 0; index < 100; index++) expect(boundActivityText(records, 1024, 500)).toBe(first)
    expect(enumerations).toBe(1)
    boundActivityText(records, 512, 500)
    expect(enumerations).toBe(2)
    boundActivityText(records, 512, 100)
    expect(enumerations).toBe(3)
  })

  it('allocates budget across populated fields via water-filling so 75 subagent reports fit untruncated in 256 KiB (#2156)', () => {
    // Regression: previously `budget / (2 * retained.length * 4)` divided across
    // all 4 fields including absent prompt/description, chopping 75 1264-char
    // reports down to 436 chars even though total text was well under 256 KiB.
    const report = `${'A'.repeat(1200)}\n\n${'B'.repeat(62)}`
    const records: Record<string, AgentTaskNotification> = Object.fromEntries(
      Array.from({ length: 75 }, (_, index) => [
        `tool-${index}`,
        {
          taskId: `task-${index}`,
          toolUseId: `tool-${index}`,
          status: 'completed' as const,
          summary: `Subagent ${index} finished audit`,
          result: report,
        },
      ]),
    )
    const bounded = boundActivityText(records, 256 * 1024, 500)!
    expect(bounded).toBe(records)
    expect(bounded['tool-0']?.result).toBe(report)
    expect(bounded['tool-0']?.truncatedFields).toBeUndefined()
  })

  it('enforces the byte budget under tight multi-session pressure and marks truncated fields with ellipsis', () => {
    const budget = 128 * 1024 // 16-session activityBudget (65,536 UTF-16 chars)
    const report = Array.from({ length: 40 }, (_, row) => `| item-${row} | path/section-${row} | detail-${row} |`).join('\n')
    const records: Record<string, AgentTaskNotification> = Object.fromEntries(
      Array.from({ length: 75 }, (_, index) => [
        `tool-${index}`,
        {
          taskId: `task-${index}`,
          toolUseId: `tool-${index}`,
          status: 'completed' as const,
          summary: `Finished task ${index}`,
          result: report,
        },
      ]),
    )
    const bounded = boundActivityText(records, budget, 125)!
    let totalChars = 0
    for (const entry of Object.values(bounded)) {
      totalChars += (entry.summary?.length ?? 0) + (entry.result?.length ?? 0)
      // Short summaries fit untouched; unused budget flows to results.
      expect(entry.summary).toMatch(/^Finished task \d+$/)
      expect(entry.truncatedFields).toEqual({ result: true })
      expect(entry.result!.endsWith('…')).toBe(true)
      // Nearly 4x more retained context than the old 218-char uniform formula.
      expect(entry.result!.length).toBeGreaterThan(700)
    }
    expect(totalChars * 2).toBeLessThanOrEqual(budget)
    // Original input objects are never mutated.
    expect(records['tool-0']?.result).toBe(report)
    expect(records['tool-0']?.truncatedFields).toBeUndefined()
  })

  it('preserves prior truncatedFields and eviction metadata across subsequent tighter budget passes', () => {
    const records: Record<string, AgentTaskNotification> = Object.fromEntries(
      Array.from({ length: 5 }, (_, index) => [
        `tool-${index}`,
        {
          taskId: `task-${index}`,
          toolUseId: `tool-${index}`,
          status: 'completed' as const,
          summary: 's'.repeat(80),
          result: 'r'.repeat(400),
          timestamp: new Date(index + 1).toISOString(),
        },
      ]),
    )
    const first = boundActivityText(records, 1000, 3)!
    expect(Object.keys(first)).toHaveLength(3)
    expect(didBoundActivityEvict(first)).toBe(true)
    expect(first['tool-4']?.truncatedFields).toEqual({ result: true })

    // Re-bounding an already-evicted result with an even tighter budget retains
    // both earlier truncatedFields and eviction provenance.
    const second = boundActivityText(first, 240, 3)!
    expect(didBoundActivityEvict(second)).toBe(true)
    expect(second['tool-4']?.truncatedFields).toEqual({ result: true, summary: true })

    // Re-passing the untouched source records with a generous terminalLimit does not inherit eviction.
    const generous = boundActivityText(records, 1024 * 1024, 500)!
    expect(didBoundActivityEvict(generous)).toBe(false)
  })
})

describe('truncateActivityPreview', () => {
  it('snaps Markdown tables to the last complete row instead of chopping mid-row', () => {
    const table = [
      '| 模块 | 路径 | 说明 |',
      '| --- | --- | --- |',
      '| 核心 | 10-核心/主流程 | 第一行说明 |',
      '| 共享 | 90-基础设施/共享代码/共享语义 | 第二行说明 |',
      '| 尾部 | 99-尾项/额外模块 | 第三行说明 |',
    ].join('\n')
    const maxChars = table.indexOf('共享语义') + 2
    const preview = truncateActivityPreview(table, maxChars)
    expect(preview.length).toBeLessThanOrEqual(maxChars)
    expect(preview.endsWith('\n\n…')).toBe(true)
    expect(preview).toContain('| 核心 | 10-核心/主流程 | 第一行说明 |')
    expect(preview).not.toContain('90-基础设施')
  })

  it('closes unclosed fenced code blocks cleanly within maxChars', () => {
    const fenced = [
      'Summary header',
      '```ts',
      'const alpha = 1',
      'const beta = 2',
      'const gamma = 3',
      'const delta = 4',
      '```',
    ].join('\n')
    const maxChars = fenced.indexOf('const delta') + 5
    const preview = truncateActivityPreview(fenced, maxChars)
    expect(preview.length).toBeLessThanOrEqual(maxChars)
    expect(preview.endsWith('\n```\n\n…')).toBe(true)
    const fenceMatches = preview.match(/^```/gm) ?? []
    expect(fenceMatches.length % 2).toBe(0)
  })

  it('never splits UTF-16 surrogate pairs and respects tiny limits', () => {
    const emojis = '🎉'.repeat(10)
    const preview = truncateActivityPreview(emojis, 10)
    expect(preview.length).toBeLessThanOrEqual(10)
    expect(preview.endsWith('…')).toBe(true)
    expect(preview).not.toContain('\uFFFD')
    expect(truncateActivityPreview('abcdef', 0)).toBe('')
    expect(truncateActivityPreview('abcdef', 1)).toBe('…')
    expect(truncateActivityPreview('abcdef', 2)).toBe('a…')
    expect(copyChatPreview('abcdef', 0)).toBe('')
    expect(copyChatPreview('abcdef', 3, true)).toBe('def')
    expect(copyChatPreview(emojis, 5)).toBe('🎉🎉')
  })

  it('snaps prose cleanly to nearby word or CJK clause boundaries and preserves closed fences', () => {
    const english = 'Alpha beta gamma delta epsilon zeta eta theta iota kappa'
    const cutEnglish = truncateActivityPreview(english, 32)
    expect(cutEnglish.length).toBeLessThanOrEqual(32)
    expect(cutEnglish).toBe('Alpha beta gamma delta epsilon…')

    const cjk = '第一段分析完成，第二段检查通过，第三段继续补充细节内容直到超出上限'
    const cutCjk = truncateActivityPreview(cjk, 18)
    expect(cutCjk.length).toBeLessThanOrEqual(18)
    expect(cutCjk).toBe('第一段分析完成，第二段检查通过，…')

    const closedFence = '```ts\nconst x = 1\n```\nSecond paragraph with extra details beyond limit'
    const cutClosed = truncateActivityPreview(closedFence, 45)
    expect(cutClosed.length).toBeLessThanOrEqual(45)
    expect(cutClosed.endsWith('…')).toBe(true)
    expect((cutClosed.match(/^```/gm) ?? []).length).toBe(2)
  })
})
