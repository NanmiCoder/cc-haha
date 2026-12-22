import { expect, test } from 'bun:test'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { getEmptyToolPermissionContext, type ToolUseContext } from '../../Tool.js'
import { createFileStateCacheWithSizeLimit } from '../../utils/fileStateCache.js'
import { FileReadTool } from './FileReadTool.js'

test('a repeated Read explains how to continue without replaying the page', async () => {
  const root = await mkdtemp(join(tmpdir(), 'read-pagination-'))
  const home = process.env.HOME
  const config = process.env.CLAUDE_CONFIG_DIR
  try {
    process.env.HOME = root
    process.env.CLAUDE_CONFIG_DIR = join(root, '.claude')
    const path = join(root, 'big.txt')
    await writeFile(path, Array.from({ length: 1500 }, (_, i) => `row ${i + 1}`).join('\n'))
    const ctx = {
      readFileState: createFileStateCacheWithSizeLimit(100),
      abortController: new AbortController(),
      getAppState: () => ({ toolPermissionContext: getEmptyToolPermissionContext() }),
    } as unknown as ToolUseContext
    for (const offset of [1, 81]) {
      const input = { file_path: path, limit: 80, ...(offset === 1 ? {} : { offset }) }
      const page = await FileReadTool.call(input, ctx)
      expect(page.data).toMatchObject({
        type: 'text',
        file: { startLine: offset, numLines: 80, totalLines: 1500 },
      })
      const repeat = await FileReadTool.call(input, ctx)
      expect(repeat.data.type).toBe('file_unchanged')
      const result = FileReadTool.mapToolResultToToolResultBlockParam(repeat.data, 'read')
      expect(result.content).toContain('last line number shown + 1')
      expect(result.content).toContain('offset=81')
      expect(result.content).not.toContain('row ')
    }
  } finally {
    if (home === undefined) delete process.env.HOME
    else process.env.HOME = home
    if (config === undefined) delete process.env.CLAUDE_CONFIG_DIR
    else process.env.CLAUDE_CONFIG_DIR = config
    await rm(root, { recursive: true, force: true })
  }
})
