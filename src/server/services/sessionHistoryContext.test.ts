import { afterEach, beforeEach, expect, test } from 'bun:test'
import { appendFile, mkdtemp, rename, rm, stat, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { readHistoryContexts } from './sessionHistoryContext.js'
import { withHistoryReadBudget } from './boundedSessionHistory.js'

let directory: string
let file: string
beforeEach(async () => { directory = await mkdtemp(join(tmpdir(), 'history-context-test-')); file = join(directory, 'session.jsonl') })
afterEach(async () => { await rm(directory, { recursive: true, force: true }) })
const row = (id: string, fields: object = {}) => JSON.stringify({ uuid: id, ...fields })
const version = async (filePath = file) => { const info = await stat(filePath, { bigint: true }); return `${info.dev}:${info.ino}:${info.size}:${info.mtimeNs}` }
const agentToolId = (entry: Record<string, unknown>) => typeof entry.agent === 'string' ? entry.agent : undefined
const messageAgentToolId = (entry: Record<string, unknown>) => {
  const content = (entry.message as { content?: unknown } | undefined)?.content
  const blocks = Array.isArray(content) ? content : []
  return blocks.find(block => block.type === 'tool_use' && ['Agent', 'Task'].includes(block.name))?.id as string | undefined
}

test('root reads hide unowned sidechains while a child transcript keeps them, from one shared scan', async () => {
  const entries = [
    row('owner', { agent: 'agent-tool' }),
    row('owned', { isSidechain: true, parentUuid: 'owner' }),
    row('orphan', { isSidechain: true }),
    row('root'),
  ]
  await writeFile(file, entries.join('\n') + '\n')
  const offsets = entries.map((_, index) => Buffer.byteLength(entries.slice(0, index).map(value => value + '\n').join('')))
  const options = { filePath: file, sourceVersion: await version(), offsets, agentToolId }
  const root = await readHistoryContexts(options)
  expect([...root.contexts.values()]).toEqual([
    { owner: undefined, hidden: false },
    { owner: 'agent-tool', hidden: false },
    { owner: undefined, hidden: true },
    { owner: undefined, hidden: false },
  ])
  const child = await readHistoryContexts({ ...options, includeUnownedSidechains: true })
  expect(child.scannedBytes).toBe(0)
  expect([...child.contexts.values()].map(context => context.hidden)).toEqual([false, false, false, false])
  expect([...((await readHistoryContexts(options)).contexts.values())].map(context => context.hidden)).toEqual([false, false, true, false])
})

test.each(['empty', 'truncated'] as const)('finishes %s zero-byte snapshots and indexes later appends', async state => {
  if (state === 'truncated') {
    await writeFile(file, row('side', { isSidechain: true }) + '\n')
    await readHistoryContexts({ filePath: file, sourceVersion: await version(), offsets: [0], agentToolId })
  }
  await writeFile(file, '')
  const options = { filePath: file, sourceVersion: await version(), offsets: [], agentToolId }
  const result = await readHistoryContexts({ ...options, signal: AbortSignal.timeout(500) })
  expect(result.contexts.size).toBe(0)
  expect(result.scannedBytes).toBe(0)
  expect((await readHistoryContexts({ ...options, signal: AbortSignal.timeout(500) })).scannedBytes).toBe(0)
  await expect(readHistoryContexts({ ...options, offsets: [0], signal: AbortSignal.timeout(500) })).rejects.toMatchObject({ statusCode: 409, code: 'HISTORY_CHANGED' })

  const appended = row('root') + '\n'
  await appendFile(file, appended)
  const fresh = await readHistoryContexts({ ...options, sourceVersion: await version(), offsets: [0] })
  expect(fresh.contexts.get(0)).toEqual({ owner: undefined, hidden: false })
  expect(fresh.scannedBytes).toBe(Buffer.byteLength(appended))
})

test('validates warm caches without waiting for a saturated context scan queue', async () => {
  await writeFile(file, row('side', { isSidechain: true }) + '\n')
  const options = { filePath: file, sourceVersion: await version(), offsets: [0], agentToolId }
  await readHistoryContexts(options)
  const entered = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  const blocker = withHistoryReadBudget(undefined, async () => { entered.resolve(); await release.promise }, 'context')
  await entered.promise
  const controller = new AbortController()
  const queued = Array.from({ length: 4 }, () => withHistoryReadBudget(controller.signal, async () => {}, 'context').catch(() => {}))
  try {
    const warm = await readHistoryContexts({ ...options, signal: AbortSignal.timeout(500) })
    expect(warm.scannedBytes).toBe(0)
    expect(warm.contexts.get(0)).toEqual({ owner: undefined, hidden: true })
    await writeFile(file, row('new') + '\n')
    await expect(readHistoryContexts({ ...options, signal: AbortSignal.timeout(500) })).rejects.toMatchObject({ statusCode: 409, code: 'HISTORY_CHANGED' })
  } finally {
    controller.abort()
    release.resolve()
    await Promise.all([blocker, ...queued])
  }
})

test('indexes EOF records and resumes at their boundary when a newline and new records are appended', async () => {
  const first = row('owner', { agent: 'agent-tool' }) + '\n'
  const partial = row('child', { isSidechain: true, parentUuid: 'owner' })
  await writeFile(file, first + partial)
  const before = await readHistoryContexts({ filePath: file, sourceVersion: await version(), offsets: [0, Buffer.byteLength(first)], agentToolId })
  expect(before.contexts.get(0)).toEqual({ owner: undefined, hidden: false })
  expect(before.contexts.get(Buffer.byteLength(first))).toEqual({ owner: 'agent-tool', hidden: false })
  const suffix = '\n' + row('assistant') + '\n'
  await appendFile(file, suffix)
  const after = await readHistoryContexts({ filePath: file, sourceVersion: await version(), offsets: [Buffer.byteLength(first + partial + '\n')], agentToolId })
  expect(after.scannedBytes).toBe(Buffer.byteLength(partial + suffix))
  expect([...after.contexts.values()]).toEqual([{ owner: undefined, hidden: false }])
})

test('joins concurrent builds and cancelling one subscriber does not cancel the remaining reader', async () => {
  await writeFile(file, Array.from({ length: 128 }, (_, index) => row(String(index)) + '\n').join(''))
  const sourceVersion = await version()
  const controller = new AbortController()
  let visits = 0
  const observed = (entry: Record<string, unknown>) => { visits++; if (visits === 1) controller.abort(); return agentToolId(entry) }
  const first = readHistoryContexts({ filePath: file, sourceVersion, offsets: [0], signal: controller.signal, agentToolId: observed }).catch(error => error)
  const second = readHistoryContexts({ filePath: file, sourceVersion, offsets: [0], agentToolId: observed })
  expect((await first).name).toBe('AbortError')
  expect((await second).contexts.get(0)?.hidden).toBe(false)
  expect(visits).toBe(128)
  expect((await readHistoryContexts({ filePath: file, sourceVersion, offsets: [0], agentToolId })).scannedBytes).toBe(0)
})

test('replacing a transcript invalidates old scalar state and rejects stale page identities', async () => {
  await writeFile(file, row('side', { isSidechain: true }) + '\n')
  const oldVersion = await version()
  expect((await readHistoryContexts({ filePath: file, sourceVersion: oldVersion, offsets: [0], agentToolId })).contexts.get(0)?.hidden).toBe(true)
  await writeFile(file + '.new', row('new') + '\n')
  await rename(file + '.new', file)
  const fresh = await readHistoryContexts({ filePath: file, sourceVersion: await version(), offsets: [0], agentToolId })
  expect(fresh.contexts.get(0)?.hidden).toBe(false)
  await expect(readHistoryContexts({ filePath: file, sourceVersion: oldVersion, offsets: [0], agentToolId })).rejects.toMatchObject({ statusCode: 409 })
})

test('bounds queued file builds and cleans a fully cancelled scan for subsequent retry', async () => {
  const files = Array.from({ length: 6 }, (_, index) => join(directory, `${index}.jsonl`))
  await Promise.all(files.map(filePath => writeFile(filePath, row('one') + '\n' + row('two') + '\n')))
  const versions = await Promise.all(files.map(filePath => version(filePath)))
  const requests = files.slice(0, 5).map((filePath, index) => readHistoryContexts({ filePath, sourceVersion: versions[index]!, offsets: [0], agentToolId }))
  await expect(readHistoryContexts({ filePath: files[5]!, sourceVersion: versions[5]!, offsets: [0], agentToolId })).rejects.toMatchObject({ statusCode: 429 })
  await Promise.all(requests)
  const controller = new AbortController()
  await expect(readHistoryContexts({ filePath: files[5]!, sourceVersion: versions[5]!, offsets: [0], signal: controller.signal, agentToolId: entry => { controller.abort(); return agentToolId(entry) } })).rejects.toThrow()
  expect((await readHistoryContexts({ filePath: files[5]!, sourceVersion: versions[5]!, offsets: [0], agentToolId })).contexts.get(0)?.hidden).toBe(false)
})


test('rebuilds scalar context after an in-place rewrite grows beyond the cached snapshot', async () => {
  await writeFile(file, row('side', { isSidechain: true }) + '\n')
  await readHistoryContexts({ filePath: file, sourceVersion: await version(), offsets: [0], agentToolId })
  await writeFile(file, row('replacement') + '\n' + row('more-records') + '\n')
  const rebuilt = await readHistoryContexts({ filePath: file, sourceVersion: await version(), offsets: [0], agentToolId })
  expect(rebuilt.contexts.get(0)?.hidden).toBe(false)
  expect(rebuilt.scannedBytes).toBe(Number((await stat(file)).size))
})

test('rebuilds context after an in-place rewrite shrinks the transcript', async () => {
  const initial = row('owner', { agent: 'old-agent', padding: 'x'.repeat(256) }) + '\n'
    + row('child', { isSidechain: true, parentUuid: 'owner' }) + '\n'
  await writeFile(file, initial)
  const before = await stat(file, { bigint: true })
  await readHistoryContexts({ filePath: file, sourceVersion: await version(), offsets: [0], agentToolId })

  const first = row('replacement') + '\n'
  const replacement = first + row('orphan', { isSidechain: true }) + '\n'
  await writeFile(file, replacement)
  const after = await stat(file, { bigint: true })
  expect(after.ino).toBe(before.ino)
  expect(after.size < before.size).toBe(true)

  const options = { filePath: file, sourceVersion: await version(), offsets: [0, Buffer.byteLength(first)], agentToolId }
  const rebuilt = await readHistoryContexts(options)
  expect([...rebuilt.contexts.values()]).toEqual([
    { owner: undefined, hidden: false },
    { owner: undefined, hidden: true },
  ])
  expect(rebuilt.scannedBytes).toBe(Buffer.byteLength(replacement))
  expect((await readHistoryContexts(options)).scannedBytes).toBe(0)
})

test('rejects stale cached snapshots after an equal-size in-place rewrite', async () => {
  const initial = row('root') + '\n'
  await writeFile(file, initial)
  const oldOptions = { filePath: file, sourceVersion: await version(), offsets: [0], agentToolId }
  await readHistoryContexts(oldOptions)
  const replacement = row('next') + '\n'
  expect(Buffer.byteLength(replacement)).toBe(Buffer.byteLength(initial))
  await writeFile(file, replacement)
  await utimes(file, new Date('2026-01-01T00:00:00Z'), new Date('2026-01-01T00:00:00Z'))

  await expect(readHistoryContexts(oldOptions)).rejects.toMatchObject({ statusCode: 409, code: 'HISTORY_CHANGED' })
  const rebuilt = await readHistoryContexts({ ...oldOptions, sourceVersion: await version() })
  expect(rebuilt.scannedBytes).toBe(Buffer.byteLength(replacement))
  expect(rebuilt.contexts.get(0)).toEqual({ owner: undefined, hidden: false })
})

test('reuses a newer context cache for a valid older page snapshot', async () => {
  const parent = row('owner', { agent: 'agent-tool' }) + '\n'
  const child = row('child', { isSidechain: true, parentUuid: 'owner' }) + '\n'
  await writeFile(file, parent + child)
  const oldOptions = { filePath: file, sourceVersion: await version(), offsets: [Buffer.byteLength(parent)], agentToolId }
  await readHistoryContexts(oldOptions)
  const suffix = row('later') + '\n'
  await appendFile(file, suffix)
  const currentOptions = { ...oldOptions, sourceVersion: await version() }
  expect((await readHistoryContexts(currentOptions)).scannedBytes).toBe(Buffer.byteLength(suffix))

  const older = await readHistoryContexts(oldOptions)
  expect(older.scannedBytes).toBe(0)
  expect(older.contexts.get(Buffer.byteLength(parent))).toEqual({ owner: 'agent-tool', hidden: false })
  expect((await readHistoryContexts(currentOptions)).scannedBytes).toBe(0)
}, 2000)

test('oversized Agent input preserves the sidechain owner for later small records', async () => {
  const parent = row('parent', { type: 'assistant', message: { role: 'assistant', content: [{ type: 'tool_use', id: 'agent-tool', name: 'Agent', input: { prompt: 'x'.repeat(9 * 1024 * 1024) } }] } }) + '\n'
  const child = row('child', { type: 'assistant', parentUuid: 'parent', isSidechain: true, message: { role: 'assistant', content: 'Child result' } }) + '\n'
  await writeFile(file, parent + child)
  const offset = Buffer.byteLength(parent)
  const contexts = await readHistoryContexts({ filePath: file, sourceVersion: await version(), offsets: [offset], agentToolId: messageAgentToolId })
  expect(contexts.contexts.get(offset)).toEqual({ owner: 'agent-tool', hidden: false })
})

test('a malformed oversized record does not disturb the records after it', async () => {
  const malformed = '{"message":{"content":"' + 'x'.repeat(9 * 1024 * 1024) + '\n'
  const reply = row('reply', { type: 'assistant', message: { role: 'assistant', content: 'Still visible' } }) + '\n'
  await writeFile(file, malformed + reply)
  const offset = Buffer.byteLength(malformed)
  const contexts = await readHistoryContexts({ filePath: file, sourceVersion: await version(), offsets: [offset], agentToolId: messageAgentToolId })
  expect(contexts.contexts.get(offset)).toEqual({ owner: undefined, hidden: false })
})
