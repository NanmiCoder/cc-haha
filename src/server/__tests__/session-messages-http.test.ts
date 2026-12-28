/**
 * Route-level invariant: the HTTP surface never inlines linked subagent tool
 * messages.
 *
 * A real session merged its 44 linked subagent transcripts (527 MB of files)
 * into one 541,817,705-byte / 539,323,608-character response, past V8's
 * 536,870,888-character string limit — where Chromium silently turns the body
 * into an empty string and the app reports `Unexpected end of JSON input`.
 * The service still merges for its own consumers (rewind, teams, workspace),
 * so the only thing keeping the collapse away is the flag the two routes pass.
 * These tests fail if that flag is dropped.
 */

import { describe, it, expect, beforeEach, afterEach, spyOn } from 'bun:test'
import * as fs from 'node:fs/promises'
import * as os from 'node:os'
import * as path from 'node:path'
import { handleApiRequest } from '../router.js'
import { sessionService } from '../services/sessionService.js'

const SUBAGENT_SENTINEL = 'SUBPAGENT_ONLY_SENTINEL_read_alpha'

let tmpDir: string
let previousConfig: string | undefined

async function api(method: string, pathname: string): Promise<Response> {
  const url = new URL(pathname, 'http://localhost:3456')
  return handleApiRequest(new Request(url.toString(), { method }), url)
}

async function writeJsonl(filePath: string, entries: unknown[]): Promise<void> {
  await fs.mkdir(path.dirname(filePath), { recursive: true })
  await fs.writeFile(
    filePath,
    entries.map((entry) => JSON.stringify(entry)).join('\n') + '\n',
    'utf-8',
  )
}

async function seedSessionWithSubagent(): Promise<string> {
  const sessionId = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee'
  const projectDir = '-tmp-http-invariant'
  const agentId = 'httpinvariant1'

  await writeJsonl(path.join(tmpDir, 'projects', projectDir, `${sessionId}.jsonl`), [
    {
      type: 'file-history-snapshot',
      messageId: crypto.randomUUID(),
      snapshot: { messageId: crypto.randomUUID(), trackedFileBackups: {}, timestamp: '2026-01-01T00:00:00.000Z' },
      isSnapshotUpdate: false,
    },
    {
      parentUuid: null,
      isSidechain: false,
      type: 'user',
      message: { role: 'user', content: 'Dispatch an agent' },
      uuid: crypto.randomUUID(),
      timestamp: '2026-01-01T00:01:00.000Z',
      userType: 'external',
      cwd: '/tmp/test',
      sessionId,
    },
    {
      type: 'assistant',
      message: {
        role: 'assistant',
        content: [
          { type: 'tool_use', id: 'Agent:0', name: 'Agent', input: { description: 'Inspect alpha' } },
        ],
      },
      uuid: crypto.randomUUID(),
      timestamp: '2026-01-01T00:00:02.000Z',
    },
    {
      type: 'user',
      message: {
        role: 'user',
        content: [
          {
            type: 'tool_result',
            tool_use_id: 'Agent:0',
            content: [
              {
                type: 'text',
                text: `alpha summary\nagentId: ${agentId} (use SendMessage with to: '${agentId}' to continue this agent)`,
              },
            ],
          },
        ],
      },
      uuid: crypto.randomUUID(),
      timestamp: '2026-01-01T00:00:03.000Z',
    },
  ])

  await writeJsonl(
    path.join(tmpDir, 'projects', projectDir, sessionId, 'subagents', `agent-${agentId}.jsonl`),
    [
      {
        type: 'assistant',
        message: {
          role: 'assistant',
          content: [
            { type: 'tool_use', id: 'Read:0', name: 'Read', input: { file_path: `/${SUBAGENT_SENTINEL}.txt` } },
          ],
        },
        uuid: crypto.randomUUID(),
        timestamp: '2026-01-01T00:00:04.000Z',
      },
      {
        type: 'user',
        message: {
          role: 'user',
          content: [
            { type: 'tool_result', tool_use_id: 'Read:0', content: SUBAGENT_SENTINEL },
          ],
        },
        uuid: crypto.randomUUID(),
        timestamp: '2026-01-01T00:00:05.000Z',
      },
    ],
  )

  return sessionId
}

beforeEach(async () => {
  previousConfig = process.env.CLAUDE_CONFIG_DIR
  tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'session-messages-http-'))
  process.env.CLAUDE_CONFIG_DIR = tmpDir
})

afterEach(async () => {
  if (previousConfig === undefined) delete process.env.CLAUDE_CONFIG_DIR
  else process.env.CLAUDE_CONFIG_DIR = previousConfig
  await fs.rm(tmpDir, { recursive: true, force: true })
})

describe('session messages HTTP surface', () => {
  it('keeps a transcript readable when checkpoint previews exceed their budget (#1373)', async () => {
    const sessionId = await seedSessionWithSubagent()
    const filePath = path.join(tmpDir, 'projects', '-tmp-http-invariant', `${sessionId}.jsonl`)
    const content = 'x'.repeat(8 * 1024)
    const count = 2700
    // Unlike tool output, checkpoints retain every other record while parsing.
    await fs.appendFile(filePath, Array.from({ length: 400 }, () => JSON.stringify({
      type: 'progress', padding: content,
    })).join('\n') + '\n')
    await fs.appendFile(filePath, Array.from({ length: count }, (_, n) => JSON.stringify({
      type: 'assistant', uuid: `issue-1373-${n}`, timestamp: '2026-01-02T00:00:00Z',
      message: { role: 'assistant', content },
    })).join('\n') + '\n')
    expect((await fs.stat(filePath)).size).toBeGreaterThan(24 * 1024 * 1024)

    const checkpoint = await api('GET', `/api/sessions/${sessionId}/turn-checkpoints`)
    expect(checkpoint.status).toBe(413)
    expect((await checkpoint.json() as { error: string }).error).toBe('HISTORY_CHECKPOINT_PREVIEW_LIMIT')

    for (const suffix of ['', '/messages', '/messages?mode=full']) {
      const response = await api('GET', `/api/sessions/${sessionId}${suffix}`)
      expect(response.status).toBe(200)
      const body = await response.json() as {
        messages: Array<{ id: string; content: unknown }>
        page: { historyComplete: boolean; hasMore: boolean }
      }
      expect(body.messages.at(-1)?.id).toBe(`issue-1373-${count - 1}`)
      if (suffix.endsWith('mode=full')) {
        expect(body.messages.filter(message => message.id.startsWith('issue-1373-'))).toHaveLength(count)
        expect(body.page.historyComplete).toBe(true)
      } else {
        expect(body.page.hasMore).toBe(true)
      }
    }
  })

  it('bounds both public history endpoints and returns a continuation without canonical hydration', async () => {
    const sessionId = await seedSessionWithSubagent()
    const filePath = path.join(tmpDir, 'projects', '-tmp-http-invariant', `${sessionId}.jsonl`)
    const content = 'x'.repeat(256 * 1024)
    for (let n = 0; n < 20; n++) await fs.appendFile(filePath, JSON.stringify({ type: 'assistant', uuid: `large-${n}`, timestamp: '2026-01-02T00:00:00Z', message: { role: 'assistant', content } }) + '\n')
    const full = spyOn(sessionService, 'getSession').mockImplementation(() => { throw new Error('canonical hydration is forbidden on UI routes') })
    try {
      for (const suffix of ['/messages', '']) {
        const response = await api('GET', `/api/sessions/${sessionId}${suffix}`)
        expect(response.status).toBe(200)
        const raw = await response.text()
        expect(Buffer.byteLength(raw)).toBeLessThan(2 * 1024 * 1024)
        const body = JSON.parse(raw)
        expect(body.page.hasMore).toBe(true)
        expect(body.page.nextCursor).toBeString()
        expect(body.messages.at(-1).id).toBe('large-19')
      }
      expect(full).not.toHaveBeenCalled()
    } finally { full.mockRestore() }
  })

  it('batches full-history continuations without changing ordinary or media pages', async () => {
    const sessionId = await seedSessionWithSubagent()
    const filePath = path.join(tmpDir, 'projects', '-tmp-http-invariant', `${sessionId}.jsonl`)
    const content = 'x'.repeat(256 * 1024)
    const rows = Array.from({ length: 16 }, (_, n) => JSON.stringify({
      type: 'assistant', uuid: `batch-${n}`, timestamp: '2026-01-02T00:00:00Z', message: { role: 'assistant', content },
    }))
    await fs.appendFile(filePath, rows.join('\n') + '\n')
    const read = async (params: Record<string, string>) => {
      const response = await api('GET', `/api/sessions/${sessionId}/messages?${new URLSearchParams(params)}`)
      expect(response.status).toBe(200)
      return await response.json() as { messages: { id: string }[]; page: { nextCursor: string } }
    }
    const { page: { nextCursor: cursor } } = await read({ batch: 'large' })
    expect((await read({ cursor })).messages.map(m => m.id)).toEqual(['batch-14'])
    expect((await read({ cursor, batch: 'large', media: 'ref' })).messages).toHaveLength(1)
    const older = await read({ cursor, batch: 'large' })
    expect(older.messages.map(m => m.id)).toEqual(['batch-8', 'batch-9', 'batch-10', 'batch-11', 'batch-12', 'batch-13', 'batch-14'])
    const next = await read({ cursor: older.page.nextCursor, batch: 'large' })
    expect(next.messages.at(-1)?.id).toBe('batch-7')
  })

  it('rejects oversized automatic checkpoint previews before canonical history loading', async () => {
    const sessionId = await seedSessionWithSubagent()
    const filePath = path.join(tmpDir, 'projects', '-tmp-http-invariant', `${sessionId}.jsonl`)
    // Sparse and newline-free: reading it would build one 256 MiB line.
    await fs.truncate(filePath, 256 * 1024 * 1024 + 1)
    const hydrate = spyOn(sessionService as unknown as { entriesToMessages: () => unknown }, 'entriesToMessages')
      .mockImplementation(() => { throw new Error('full history must not be hydrated') })
    try {
      const response = await api('GET', `/api/sessions/${sessionId}/turn-checkpoints`)
      expect(response.status).toBe(413)
      expect((await response.json() as { error: string }).error).toBe('HISTORY_CHECKPOINT_PREVIEW_LIMIT')
      expect(hydrate).not.toHaveBeenCalled()
    } finally { hydrate.mockRestore() }
  })

  it('ships a tool result without the file body the transcript already carries twice', async () => {
    // A real 25 MB transcript was 14.1 MB of `toolUseResult` file bodies that the
    // timeline never reads: `Read` repeats the text in `file.content`, `Edit`
    // repeats the pre-edit file in `originalFile`. A full-history load carried
    // both copies, and every reload of the shell pulled them again.
    const sessionId = await seedSessionWithSubagent()
    const filePath = path.join(tmpDir, 'projects', '-tmp-http-invariant', `${sessionId}.jsonl`)
    const body = 'a'.repeat(900 * 1024)
    await fs.appendFile(filePath, [
      {
        type: 'assistant',
        message: { role: 'assistant', content: [{ type: 'tool_use', id: 'Read:1', name: 'Read', input: { file_path: '/tmp/big.ts' } }] },
        uuid: 'read-big', timestamp: '2026-01-02T00:00:01.000Z',
      },
      {
        type: 'user',
        message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'Read:1', content: body }] },
        uuid: 'read-big-result', timestamp: '2026-01-02T00:00:02.000Z',
        toolUseResult: { type: 'text', file: { filePath: '/tmp/big.ts', numLines: 4000, startLine: 1, totalLines: 4000, content: body } },
      },
      {
        type: 'user',
        message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'Edit:1', content: 'The file /tmp/big.ts has been updated.' }] },
        uuid: 'edit-big', timestamp: '2026-01-02T00:00:03.000Z',
        toolUseResult: { filePath: '/tmp/big.ts', originalFile: body, structuredPatch: [{ oldStart: 1, oldLines: 1, newStart: 1, newLines: 1, lines: ['-a', '+b'] }], backgroundTaskId: 'bg-1' },
      },
    ].map(entry => JSON.stringify(entry)).join('\n') + '\n')

    const response = await api('GET', `/api/sessions/${sessionId}/messages?mode=full`)
    expect(response.status).toBe(200)
    const raw = await response.text()
    const messages = (JSON.parse(raw) as {
      messages: Array<{ id: string; type: string; content: unknown; toolUseResult?: Record<string, unknown> }>
    }).messages
    const read = messages.find(message => message.id === 'read-big-result')!
    expect(read.toolUseResult).toEqual({ type: 'text', file: { filePath: '/tmp/big.ts', numLines: 4000, startLine: 1, totalLines: 4000 } })
    // The tool_result block the timeline renders is untouched.
    expect(read.content).toEqual([{ type: 'tool_result', tool_use_id: 'Read:1', content: body }])
    const edit = messages.find(message => message.id === 'edit-big')!
    expect(edit.toolUseResult).toMatchObject({ filePath: '/tmp/big.ts', backgroundTaskId: 'bg-1' })
    expect('originalFile' in edit.toolUseResult!).toBe(false)
    // Two megabytes of duplicated bodies left the payload; the rest still arrives.
    expect(Buffer.byteLength(raw)).toBeLessThan(1024 * 1024)
  })

  it('returns the whole bounded transcript in one response for mode=full', async () => {
    const sessionId = await seedSessionWithSubagent()
    const filePath = path.join(tmpDir, 'projects', '-tmp-http-invariant', `${sessionId}.jsonl`)
    const content = 'x'.repeat(16 * 1024)
    for (let n = 0; n < 60; n++) await fs.appendFile(filePath, JSON.stringify({ type: 'assistant', uuid: `full-${n}`, timestamp: '2026-01-02T00:00:00Z', message: { role: 'assistant', content } }) + '\n')
    const response = await api('GET', `/api/sessions/${sessionId}/messages?mode=full`)
    expect(response.status).toBe(200)
    const body = await response.json() as { messages: Array<{ id?: string }>; page: { historyComplete: boolean; nextCursor: string | null } }
    // Every appended record arrives without a cursor walk, oldest first.
    const ids = body.messages.map(message => message.id ?? '').filter(id => id.startsWith('full-'))
    expect(ids).toEqual(Array.from({ length: 60 }, (_, n) => `full-${n}`))
    expect(body.page.historyComplete).toBe(true)
    expect(body.page.nextCursor).toBeNull()
  })

  it('adds only a tail cursor to the paged response, and nothing to mode=full', async () => {
    const sessionId = await seedSessionWithSubagent()
    const paged = await (await api('GET', `/api/sessions/${sessionId}/messages`)).json() as { page: Record<string, unknown> }
    expect(Object.keys(paged).sort()).toEqual(['messages', 'page', 'taskNotifications'])
    expect(Object.keys(paged.page).sort()).toEqual([
      'contextScanBytes', 'hasMore', 'historyComplete', 'nextCursor', 'omittedOversizedEntries',
      'previousCursor', 'scannedBytes', 'sourceVersion', 'tailComplete', 'tailCursor',
    ])
    const full = await (await api('GET', `/api/sessions/${sessionId}/messages?mode=full`)).json() as { page: Record<string, unknown> }
    expect(full.page.tailCursor).toBeUndefined()
    expect(full.page.tailComplete).toBeUndefined()
  })

  it('a reconnecting client downloads only what was appended since its tail cursor', async () => {
    const sessionId = await seedSessionWithSubagent()
    const filePath = path.join(tmpDir, 'projects', '-tmp-http-invariant', `${sessionId}.jsonl`)
    const first = await (await api('GET', `/api/sessions/${sessionId}/messages?media=ref`)).json() as {
      messages: Array<{ id: string }>
      page: { tailCursor: string }
    }
    expect(first.messages.length).toBeGreaterThan(0)
    await fs.appendFile(filePath, [
      { type: 'user', uuid: 'follow-user', timestamp: '2026-01-03T00:00:00Z', message: { role: 'user', content: 'next question' } },
      { type: 'assistant', uuid: 'follow-answer', timestamp: '2026-01-03T00:00:01Z', message: { role: 'assistant', content: [{ type: 'text', text: 'next answer' }] } },
    ].map(entry => JSON.stringify(entry)).join('\n') + '\n')
    const response = await api('GET', `/api/sessions/${sessionId}/messages?media=ref&cursor=${encodeURIComponent(first.page.tailCursor)}`)
    expect(response.status).toBe(200)
    const delta = await response.json() as { messages: Array<{ id: string }>; page: { tailCursor: string; tailComplete: boolean } }
    expect(delta.messages.map(message => message.id)).toEqual(['follow-user', 'follow-answer'])
    expect(delta.page.tailComplete).toBe(true)
    const idle = await (await api('GET', `/api/sessions/${sessionId}/messages?media=ref&cursor=${encodeURIComponent(delta.page.tailCursor)}`)).json() as { messages: unknown[] }
    expect(idle.messages).toEqual([])
  })

  it('rejects an unknown history mode', async () => {
    const sessionId = await seedSessionWithSubagent()
    const response = await api('GET', `/api/sessions/${sessionId}/messages?mode=sideways`)
    expect(response.status).toBe(400)
  })

  it('returns messages and task notifications without a second transcript scan', async () => {
    const sessionId = await seedSessionWithSubagent()
    await fs.appendFile(path.join(tmpDir, 'projects', '-tmp-http-invariant', `${sessionId}.jsonl`),
      JSON.stringify({
        type: 'cc-haha-task-notification',
        taskNotification: { taskId: 'task-1', toolUseId: 'Agent:0', status: 'completed', summary: 'Done' },
        timestamp: '2026-01-01T00:02:00.000Z',
      }) + '\n')
    const separateNotifications = spyOn(sessionService, 'getSessionTaskNotifications')
    try {
      const response = await api('GET', `/api/sessions/${sessionId}/messages`)
      expect(response.status).toBe(200)
      const body = await response.json() as { messages: unknown[]; taskNotifications: unknown[] }
      expect(body.messages.length).toBeGreaterThan(0)
      expect(body.taskNotifications).toEqual([{
        taskId: 'task-1', toolUseId: 'Agent:0', status: 'completed', summary: 'Done',
        timestamp: '2026-01-01T00:02:00.000Z',
      }])
      expect(separateNotifications).not.toHaveBeenCalled()
    } finally {
      separateNotifications.mockRestore()
    }
  })

  it('never inlines linked subagent tool messages in /messages', async () => {
    const sessionId = await seedSessionWithSubagent()

    const response = await api('GET', `/api/sessions/${sessionId}/messages`)
    expect(response.status).toBe(200)

    const body = await response.json() as {
      messages: Array<{ parentToolUseId?: string }>
    }
    // The root Agent call is still there — only its child tool stream moved to
    // `/subagents/by-tool`. (Sidechain entries written into the root file
    // itself are not covered by this flag; they are part of root-size, not the
    // link-and-merge path this guards.)
    expect(body.messages.length).toBeGreaterThan(0)
    expect(JSON.stringify(body)).not.toContain(SUBAGENT_SENTINEL)
    expect(body.messages.some((message) => message.parentToolUseId === 'Agent:0')).toBe(false)
  })

  it('never inlines linked subagent tool messages in the session detail', async () => {
    const sessionId = await seedSessionWithSubagent()

    const response = await api('GET', `/api/sessions/${sessionId}`)
    expect(response.status).toBe(200)

    const body = await response.json() as {
      messages: Array<{ parentToolUseId?: string }>
    }
    expect(body.messages.length).toBeGreaterThan(0)
    expect(JSON.stringify(body)).not.toContain(SUBAGENT_SENTINEL)
    expect(body.messages.some((message) => message.parentToolUseId === 'Agent:0')).toBe(false)
  })
})
