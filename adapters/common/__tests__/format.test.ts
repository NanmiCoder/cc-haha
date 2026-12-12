import { describe, it, expect } from 'bun:test'
import {
  convertMarkdownTablesToBullets,
  formatImHelp,
  formatImStatus,
  splitMessage,
  splitMessageByBytes,
  utf8Length,
  formatToolUse,
  formatPermissionRequest,
  truncateInput,
  escapeMarkdownV2,
} from '../format.js'

describe('splitMessage', () => {
  it('returns single chunk for short text', () => {
    expect(splitMessage('hello', 100)).toEqual(['hello'])
  })

  it('splits at paragraph boundary', () => {
    const text = 'First paragraph.\n\nSecond paragraph.'
    const chunks = splitMessage(text, 20)
    expect(chunks.length).toBeGreaterThan(1)
    expect(chunks.join(' ').replace(/\s+/g, ' ')).toContain('First paragraph')
    expect(chunks.join(' ').replace(/\s+/g, ' ')).toContain('Second paragraph')
  })

  it('splits at newline if no paragraph break', () => {
    const text = 'Line one\nLine two\nLine three\nLine four'
    const chunks = splitMessage(text, 20)
    expect(chunks.length).toBeGreaterThan(1)
  })

  it('hard-splits at limit if no natural break', () => {
    const text = 'a'.repeat(50)
    const chunks = splitMessage(text, 20)
    expect(chunks.length).toBe(3) // 20 + 20 + 10
    expect(chunks.every((c) => c.length <= 20)).toBe(true)
  })

  it('keeps supplementary Unicode characters intact at hard split boundaries', () => {
    for (const text of ['abc🙂def𠮷ghi', '🙂'.repeat(8), 'a𐐷🙂b中🙂文']) {
      for (let limit = 2; limit <= 9; limit += 1) {
        const chunks = splitMessage(text, limit)
        expect(chunks.join('')).toBe(text)
        for (const chunk of chunks) {
          expect(chunk.length).toBeLessThanOrEqual(limit)
          expect(Buffer.from(chunk, 'utf8').toString('utf8')).toBe(chunk)
        }
      }
    }
  })

  it('makes progress with whole code points when limit one cannot hold a surrogate pair', () => {
    expect(splitMessage('a🙂b𐐷', 1)).toEqual(['a', '🙂', 'b', '𐐷'])
  })

  it('does not exceed the budget to include a sentence delimiter', () => {
    const text = 'abcd. efgh'
    const chunks = splitMessage(text, 4)
    expect(chunks.every((chunk) => chunk.length <= 4)).toBe(true)
    expect(chunks.join('').replace(/\s/g, '')).toBe(text.replace(/\s/g, ''))
  })

  it('keeps paragraph, line, sentence, and word splitting priorities', () => {
    expect(splitMessage('🙂 first\n\nsecond. third last', 22)[0]).toBe('🙂 first')
    expect(splitMessage('🙂 first\nsecond. third last', 22)[0]).toBe('🙂 first')
    expect(splitMessage('🙂 first. second third last', 22)[0]).toBe('🙂 first.')
    expect(splitMessage('🙂 first second third last', 22)[0]).toBe('🙂 first second third')
  })

  it('preserves all content after splitting', () => {
    const text = 'Hello world. This is a test. Foo bar baz.'
    const chunks = splitMessage(text, 15)
    const joined = chunks.join(' ')
    // All words should be present
    expect(joined).toContain('Hello')
    expect(joined).toContain('test')
    expect(joined).toContain('baz')
  })
})

describe('convertMarkdownTablesToBullets', () => {
  it('converts pipe tables into row-labeled bullets', () => {
    const markdown = [
      'Before',
      '',
      '| Feature | Status | Notes |',
      '| --- | --- | --- |',
      '| Auth | Done | OAuth2 |',
      '| API | WIP | REST only |',
      '',
      'After',
    ].join('\n')

    expect(convertMarkdownTablesToBullets(markdown)).toBe([
      'Before',
      '',
      'Auth',
      '• Status: Done',
      '• Notes: OAuth2',
      '',
      'API',
      '• Status: WIP',
      '• Notes: REST only',
      '',
      'After',
    ].join('\n'))
  })

  it('skips empty table cells', () => {
    const markdown = [
      '| Item | Value | Notes |',
      '| --- | --- | --- |',
      '| One | 1 | |',
    ].join('\n')

    expect(convertMarkdownTablesToBullets(markdown)).toBe([
      'One',
      '• Value: 1',
    ].join('\n'))
  })

  it('leaves non-table pipe text unchanged', () => {
    const markdown = 'Use foo | bar as plain text.'
    expect(convertMarkdownTablesToBullets(markdown)).toBe(markdown)
  })

  it('does not rewrite pipe tables inside fenced code blocks', () => {
    const markdown = [
      '```',
      '| Feature | Status |',
      '| --- | --- |',
      '| Auth | Done |',
      '```',
    ].join('\n')

    expect(convertMarkdownTablesToBullets(markdown)).toBe(markdown)
  })
})

describe('formatToolUse', () => {
  it('includes tool name and input preview', () => {
    const result = formatToolUse('Bash', { command: 'npm test' })
    expect(result).toContain('🔧 Bash')
    expect(result).toContain('npm test')
  })

  it('summarizes file tools with a shortened path', () => {
    const result = formatToolUse('Read', { file_path: '/Users/test/project/src/index.ts' })

    expect(result).toBe('🔧 Read  …/project/src/index.ts')
  })

  it('shortens Windows paths in file tool summaries', () => {
    const result = formatToolUse('Read', { file_path: 'C:\\Users\\test\\project\\src\\index.ts' })
    expect(result).toBe('🔧 Read  …/project/src/index.ts')
  })
})


describe('formatPermissionRequest', () => {
  it('includes tool name, input preview, and request ID', () => {
    const result = formatPermissionRequest('Bash', { command: 'rm -rf /' }, 'abcde')
    expect(result).toContain('🔐')
    expect(result).toContain('Bash')
    expect(result).toContain('abcde')
    expect(result).toContain('rm -rf')
  })
})

describe('truncateInput', () => {
  it('returns short input as-is', () => {
    expect(truncateInput('hello', 100)).toBe('hello')
  })

  it('truncates long input with ellipsis', () => {
    const long = 'x'.repeat(300)
    const result = truncateInput(long, 100)
    expect(result.length).toBe(101) // 100 chars + '…'
    expect(result.endsWith('…')).toBe(true)
  })

  it('handles objects by stringifying', () => {
    const result = truncateInput({ key: 'value' }, 100)
    expect(result).toContain('key')
    expect(result).toContain('value')
  })

  it('handles unserializable input', () => {
    const circular: any = {}
    circular.self = circular
    expect(truncateInput(circular, 100)).toBe('(unserializable)')
  })
})

describe('escapeMarkdownV2', () => {
  it('escapes special characters', () => {
    expect(escapeMarkdownV2('hello_world')).toBe('hello\\_world')
    expect(escapeMarkdownV2('a*b*c')).toBe('a\\*b\\*c')
    expect(escapeMarkdownV2('test.md')).toBe('test\\.md')
  })

  it('leaves plain text unchanged', () => {
    expect(escapeMarkdownV2('hello world')).toBe('hello world')
  })
})

describe('formatImHelp', () => {
  it('lists the lightweight IM commands', () => {
    const text = formatImHelp()
    expect(text).toContain('/new')
    expect(text).toContain('/projects')
    expect(text).toContain('/status')
    expect(text).toContain('/clear')
    expect(text).toContain('/stop')
    expect(text).toContain('/help')
    expect(text).toContain('项目列表')
    expect(text).toContain('/allow <id>')
  })
})

describe('formatImStatus', () => {
  it('formats an active session summary for mobile reading', () => {
    const text = formatImStatus({
      sessionId: 'abc1234567890',
      projectName: 'claude-code-haha',
      branch: 'main',
      model: 'claude-sonnet',
      state: 'tool_executing',
      verb: 'Running tests',
      pendingPermissionCount: 1,
      taskCounts: {
        total: 4,
        pending: 1,
        inProgress: 2,
        completed: 1,
      },
    })

    expect(text).toContain('项目: claude-code-haha (main)')
    expect(text).toContain('会话: abc12345…')
    expect(text).toContain('模型: claude-sonnet')
    expect(text).toContain('状态: 执行工具中 (Running tests)')
    expect(text).toContain('审批: 1 个待确认')
    expect(text).toContain('任务: 总计 4 · 进行中 2 · 待处理 1 · 已完成 1')
  })

  it('returns a friendly empty-session message when nothing is active', () => {
    const text = formatImStatus(null)
    expect(text).toContain('当前没有活动会话')
    expect(text).toContain('/new')
    expect(text).toContain('/projects')
  })
})

describe('splitMessageByBytes', () => {
  it('returns a single chunk when the text already fits', () => {
    expect(splitMessageByBytes('hello', 100)).toEqual(['hello'])
  })

  // The reason this function exists: WeCom caps on UTF-8 bytes, and a
  // character-based split silently overflows the moment the text is Chinese.
  it('keeps every chunk inside the byte budget for CJK text', () => {
    const text = Array.from({ length: 200 }, (_, i) => `第 ${i} 段中文内容。`).join('\n')

    const chunks = splitMessageByBytes(text, 300)

    expect(chunks.length).toBeGreaterThan(1)
    for (const chunk of chunks) {
      expect(utf8Length(chunk)).toBeLessThanOrEqual(300)
    }
    expect(chunks.join('\n').replace(/\s+/g, '')).toBe(text.replace(/\s+/g, ''))
  })

  it('prefers a line boundary over cutting mid-line', () => {
    const chunks = splitMessageByBytes('first line\nsecond line', 12)

    expect(chunks[0]).toBe('first line')
  })

  it('never splits a surrogate pair into invalid UTF-8', () => {
    const text = '🙂'.repeat(50)

    const chunks = splitMessageByBytes(text, 9)

    for (const chunk of chunks) {
      expect(chunk).not.toContain('\uFFFD')
      expect(Buffer.from(chunk, 'utf8').toString('utf8')).toBe(chunk)
    }
    expect(chunks.join('')).toBe(text)
  })

  it('makes progress even when a single token exceeds the budget', () => {
    const chunks = splitMessageByBytes('这是一个没有空格的超长中文串', 4)

    expect(chunks.length).toBeGreaterThan(1)
    expect(chunks.join('')).toBe('这是一个没有空格的超长中文串')
  })
  it('keeps surrogate pairs intact when the byte budget is smaller than one emoji', () => {
    const text = '🙂a🙂b'

    const chunks = splitMessageByBytes(text, 3)

    for (const chunk of chunks) {
      expect(chunk).not.toContain('\uFFFD')
      expect(Buffer.from(chunk, 'utf8').toString('utf8')).toBe(chunk)
    }
    expect(chunks.join('')).toBe(text)
  })
})

describe('utf8Length', () => {
  it('counts bytes, not characters', () => {
    expect(utf8Length('abc')).toBe(3)
    expect(utf8Length('中文')).toBe(6)
  })
})
