import { afterAll, afterEach, beforeEach, expect, spyOn, test } from 'bun:test'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createSandboxedTestEnvironment } from '../../scripts/pr/test-environment.js'
import type { QueryParams } from '../query.js'
import type { QueuedCommand } from '../types/textInputTypes.js'

const home = mkdtempSync(join(tmpdir(), 'print-synthetic-batch-'))
const originalEnv = { ...process.env }
const buildMacros = globalThis as { MACRO?: unknown }
const previousMacro = buildMacros.MACRO
buildMacros.MACRO = { VERSION: 'fixture', BUILD_TIME: 'fixture' }
for (const key of Object.keys(process.env)) delete process.env[key]
Object.assign(
  process.env,
  createSandboxedTestEnvironment(
    home,
    {
      TEST_ENABLE_SESSION_PERSISTENCE: '1',
      ANTHROPIC_API_KEY: 'fixture-synthetic-batch-key',
      DISABLE_TELEMETRY: '1',
      CLAUDE_CODE_EAGER_FLUSH: '1',
    },
    originalEnv,
  ),
)

const queryModule = await import('../query.js')
const { __runHeadlessStreamingForTests, partitionBatchSegments } = await import('./print.js')
const { StructuredIO } = await import('./structuredIO.js')
const { Stream } = await import('../utils/stream.js')
const { getDefaultAppState } = await import('../state/AppStateStore.js')
const { createAssistantMessage, normalizeMessagesForAPI } = await import('../utils/messages.js')
const { clearCommandQueue, enqueue } = await import('../utils/messageQueueManager.js')
const {
  clearSessionMessagesCache,
  flushSessionStorage,
  getTranscriptPathForSession,
  resetProjectForTesting,
} = await import('../utils/sessionStorage.js')
const { resetSettingsCache, setSessionSettingsCache } = await import('../utils/settings/settingsCache.js')
const {
  getIsInteractive,
  getSessionId,
  setIsInteractive,
  switchSession,
} = await import('../bootstrap/state.js')
const { teamLaunchedNotice, teamStoppedNotice } = await import('../utils/swarm/teamLeadNotice.js')
const { sessionService } = await import('../server/services/sessionService.js')

const wasInteractive = getIsInteractive()
const previousSessionId = getSessionId()
setIsInteractive(false)

const entriesToMessages = (
  sessionService as unknown as { entriesToMessages: (entries: unknown[]) => { content: unknown }[] }
).entriesToMessages.bind(sessionService)

let querySpy: ReturnType<typeof spyOn<typeof queryModule, 'query'>> | undefined

beforeEach(() => {
  clearCommandQueue()
  resetProjectForTesting()
  clearSessionMessagesCache()
  resetSettingsCache()
  setSessionSettingsCache({ settings: { cleanupPeriodDays: 365 }, errors: [] })
  switchSession(crypto.randomUUID() as ReturnType<typeof getSessionId>)
})

afterEach(async () => {
  querySpy?.mockRestore()
  querySpy = undefined
  clearCommandQueue()
  await flushSessionStorage()
})

afterAll(async () => {
  querySpy?.mockRestore()
  clearCommandQueue()
  await flushSessionStorage()
  resetProjectForTesting()
  clearSessionMessagesCache()
  resetSettingsCache()
  switchSession(previousSessionId)
  setIsInteractive(wasInteractive)
  for (const key of Object.keys(process.env)) delete process.env[key]
  Object.assign(process.env, originalEnv)
  if (previousMacro === undefined) delete buildMacros.MACRO
  else buildMacros.MACRO = previousMacro
  rmSync(home, { recursive: true, force: true })
})

type TranscriptUserEntry = {
  type: 'user'
  uuid?: string
  isSynthetic?: boolean
  origin?: Record<string, unknown>
  message: { role: 'user'; content: unknown }
}

function readTranscriptEntries(sessionId: string): Record<string, unknown>[] {
  const path = getTranscriptPathForSession(sessionId)
  return readFileSync(path, 'utf8')
    .trim()
    .split('\n')
    .filter(Boolean)
    .map(line => JSON.parse(line) as Record<string, unknown>)
}

function readUserEntries(sessionId: string): TranscriptUserEntry[] {
  return readTranscriptEntries(sessionId).filter(
    (entry): entry is TranscriptUserEntry => entry.type === 'user',
  )
}

function textOf(content: unknown): string {
  if (typeof content === 'string') return content
  if (Array.isArray(content)) {
    return content
      .filter((block): block is { type: 'text'; text: string } => block?.type === 'text' && typeof block.text === 'string')
      .map(block => block.text)
      .join('\n')
  }
  return ''
}

function startSession(opts?: {
  replayUserMessages?: boolean
  commands?: Array<Record<string, unknown>>
}) {
  let state = getDefaultAppState()
  const input = new Stream<string>()
  const output = __runHeadlessStreamingForTests(
    new StructuredIO(input),
    [],
    (opts?.commands ?? []) as never,
    [],
    [],
    (async () => ({ behavior: 'allow', updatedInput: {} })) as never,
    {},
    () => state,
    update => { state = update(state) },
    [],
    {
      outputFormat: 'stream-json',
      replayUserMessages: opts?.replayUserMessages,
      systemPrompt: 'fixture',
      userSpecifiedModel: 'claude-sonnet-4-5',
    } as never,
  )
  const iterator = output[Symbol.asyncIterator]()
  const emitted: Record<string, unknown>[] = []

  async function nextResult(): Promise<Record<string, unknown>> {
    while (true) {
      const next = await iterator.next()
      if (next.done) throw new Error('Headless session ended before a result')
      const msg = next.value as Record<string, unknown>
      emitted.push(msg)
      if (msg.type === 'result') return msg
    }
  }

  return {
    sendUser(content: string, extra?: { uuid?: string; isSynthetic?: boolean }) {
      input.enqueue(`${JSON.stringify({ type: 'user', message: { role: 'user', content }, ...extra })}\n`)
    },
    nextResult,
    emitted,
    async close() {
      input.done()
      while (true) {
        const next = await iterator.next()
        if (next.done) break
        emitted.push(next.value as Record<string, unknown>)
      }
      await flushSessionStorage()
    },
  }
}

test('unbatched synthetic notice writes top-level isSynthetic: true and stays hidden on history restore', async () => {
  const sessionId = getSessionId()
  const notice = teamStoppedNotice('alpha-team', 'user', ['- worker: #1 Build (pending)'])
  const noticeUuid = crypto.randomUUID()
  const seenTurns: QueryParams['messages'][] = []
  querySpy = spyOn(queryModule, 'query').mockImplementation(async function* (params: QueryParams) {
    seenTurns.push([...params.messages])
    yield createAssistantMessage({ content: 'ack' })
    return { reason: 'completed' } as never
  })

  const session = startSession({ replayUserMessages: true })
  try {
    session.sendUser(notice, { uuid: noticeUuid, isSynthetic: true })
    await session.nextResult()
  } finally {
    await session.close()
  }

  expect(seenTurns).toHaveLength(1)
  const userEntries = readUserEntries(sessionId)
  expect(userEntries).toHaveLength(1)
  expect(userEntries[0]!.uuid).toBe(noticeUuid)
  expect(userEntries[0]!.isSynthetic).toBe(true)
  expect(textOf(userEntries[0]!.message.content)).toBe(notice)

  const replays = session.emitted.filter(msg => msg.type === 'user' && msg.isReplay === true)
  expect(replays).toHaveLength(1)
  expect(replays[0]!.uuid).toBe(noticeUuid)
  expect(replays[0]!.isSynthetic).toBe(true)

  expect(entriesToMessages(userEntries)).toEqual([])
  const restored = entriesToMessages(readTranscriptEntries(sessionId))
  expect(restored).toHaveLength(1)
  expect(textOf(restored[0]!.content)).toBe('ack')
})

test('mixed batch [human, syntheticNotice] runs one turn, persists separate records, and hides only the notice', async () => {
  const sessionId = getSessionId()
  const notice = teamStoppedNotice('beta-team', 'user', ['- coder: #2 Fix (pending)'])
  const humanPrompt = '继续检查刚才失败的测试'
  const humanUuid = crypto.randomUUID()
  const noticeUuid = crypto.randomUUID()
  const seenTurns: QueryParams['messages'][] = []
  let queuedBatch = false

  querySpy = spyOn(queryModule, 'query').mockImplementation(async function* (params: QueryParams) {
    seenTurns.push([...params.messages])
    if (!queuedBatch) {
      queuedBatch = true
      enqueue({ mode: 'prompt', value: humanPrompt, uuid: humanUuid })
      enqueue({ mode: 'prompt', value: notice, uuid: noticeUuid, isSynthetic: true })
    }
    yield createAssistantMessage({ content: 'done' })
    return { reason: 'completed' } as never
  })

  const session = startSession({ replayUserMessages: true })
  try {
    session.sendUser('warmup')
    await session.nextResult()
    await session.nextResult()
  } finally {
    await session.close()
  }

  // Warmup + single combined turn for [human, syntheticNotice].
  expect(seenTurns).toHaveLength(2)
  const batchTurnUsers = seenTurns[1]!.filter(m => m.type === 'user').slice(1)
  expect(batchTurnUsers.map(m => textOf(m.message.content))).toEqual([humanPrompt, notice])
  const wireMessages = normalizeMessagesForAPI(batchTurnUsers, [])
  expect(wireMessages.filter(m => m.type === 'user')).toHaveLength(1)
  expect(textOf(wireMessages[0]!.message.content)).toContain(humanPrompt)
  expect(textOf(wireMessages[0]!.message.content)).toContain(notice)

  const userEntries = readUserEntries(sessionId).slice(1)
  expect(userEntries).toHaveLength(2)
  expect(userEntries[0]!.uuid).toBe(humanUuid)
  expect(userEntries[0]!.isSynthetic).toBeUndefined()
  expect(textOf(userEntries[0]!.message.content)).toBe(humanPrompt)
  expect(textOf(userEntries[0]!.message.content)).not.toContain('Team runtime notice')

  expect(userEntries[1]!.uuid).toBe(noticeUuid)
  expect(userEntries[1]!.isSynthetic).toBe(true)
  expect(textOf(userEntries[1]!.message.content)).toBe(notice)

  const replays = session.emitted.filter(
    msg => msg.type === 'user' && msg.isReplay === true && (msg.uuid === humanUuid || msg.uuid === noticeUuid),
  )
  expect(replays).toHaveLength(2)
  expect(replays.find(m => m.uuid === humanUuid)?.isSynthetic).toBeUndefined()
  expect(replays.find(m => m.uuid === noticeUuid)?.isSynthetic).toBe(true)

  const restored = entriesToMessages(userEntries)
  expect(restored.map(m => textOf(m.content))).toEqual([humanPrompt])
})

test('mixed batch [syntheticNotice, human] preserves arrival order and separation', async () => {
  const sessionId = getSessionId()
  const notice = teamLaunchedNotice('gamma-team', ['reviewer'])
  const humanPrompt = '把改动合并前再看一下'
  const noticeUuid = crypto.randomUUID()
  const humanUuid = crypto.randomUUID()
  const seenTurns: QueryParams['messages'][] = []
  let queuedBatch = false

  querySpy = spyOn(queryModule, 'query').mockImplementation(async function* (params: QueryParams) {
    seenTurns.push([...params.messages])
    if (!queuedBatch) {
      queuedBatch = true
      enqueue({ mode: 'prompt', value: notice, uuid: noticeUuid, isSynthetic: true })
      enqueue({ mode: 'prompt', value: humanPrompt, uuid: humanUuid })
    }
    yield createAssistantMessage({ content: 'done' })
    return { reason: 'completed' } as never
  })

  const session = startSession({ replayUserMessages: true })
  try {
    session.sendUser('warmup')
    await session.nextResult()
    await session.nextResult()
  } finally {
    await session.close()
  }

  expect(seenTurns).toHaveLength(2)
  const userEntries = readUserEntries(sessionId).slice(1)
  expect(userEntries).toHaveLength(2)
  expect(userEntries[0]!.uuid).toBe(noticeUuid)
  expect(userEntries[0]!.isSynthetic).toBe(true)
  expect(textOf(userEntries[0]!.message.content)).toBe(notice)

  expect(userEntries[1]!.uuid).toBe(humanUuid)
  expect(userEntries[1]!.isSynthetic).toBeUndefined()
  expect(textOf(userEntries[1]!.message.content)).toBe(humanPrompt)

  const replays = session.emitted.filter(
    msg => msg.type === 'user' && msg.isReplay === true && (msg.uuid === humanUuid || msg.uuid === noticeUuid),
  )
  expect(replays).toHaveLength(2)
  expect(replays.find(m => m.uuid === noticeUuid)?.isSynthetic).toBe(true)
  expect(replays.find(m => m.uuid === humanUuid)?.isSynthetic).toBeUndefined()

  const restored = entriesToMessages(userEntries)
  expect(restored.map(m => textOf(m.content))).toEqual([humanPrompt])
})

test('same-kind runs inside a mixed batch coalesce without duplicating replays or losing isSynthetic', async () => {
  const sessionId = getSessionId()
  const h1 = crypto.randomUUID()
  const h2 = crypto.randomUUID()
  const s1 = crypto.randomUUID()
  const s2 = crypto.randomUUID()
  const seenTurns: QueryParams['messages'][] = []
  let queuedBatch = false

  querySpy = spyOn(queryModule, 'query').mockImplementation(async function* (params: QueryParams) {
    seenTurns.push([...params.messages])
    if (!queuedBatch) {
      queuedBatch = true
      enqueue({ mode: 'prompt', value: 'first human', uuid: h1 })
      enqueue({ mode: 'prompt', value: 'second human', uuid: h2 })
      enqueue({ mode: 'prompt', value: 'notice one', uuid: s1, isSynthetic: true })
      enqueue({ mode: 'prompt', value: 'notice two', uuid: s2, isSynthetic: true })
    }
    yield createAssistantMessage({ content: 'done' })
    return { reason: 'completed' } as never
  })

  const session = startSession({ replayUserMessages: true })
  try {
    session.sendUser('warmup')
    await session.nextResult()
    await session.nextResult()
  } finally {
    await session.close()
  }

  expect(seenTurns).toHaveLength(2)
  const userEntries = readUserEntries(sessionId).slice(1)
  expect(userEntries).toHaveLength(2)
  expect(userEntries[0]!.uuid).toBe(h2)
  expect(userEntries[0]!.isSynthetic).toBeUndefined()
  expect(textOf(userEntries[0]!.message.content)).toBe('first human\nsecond human')
  expect(userEntries[1]!.uuid).toBe(s2)
  expect(userEntries[1]!.isSynthetic).toBe(true)
  expect(textOf(userEntries[1]!.message.content)).toBe('notice one\nnotice two')

  const replays = session.emitted.filter(
    msg => msg.type === 'user' && msg.isReplay === true && [h1, h2, s1, s2].includes(msg.uuid as string),
  )
  expect(replays.map(m => m.uuid).sort()).toEqual([h1, h2, s1, s2].sort())
  expect(replays.find(m => m.uuid === h1)?.isSynthetic).toBeUndefined()
  expect(replays.find(m => m.uuid === h2)?.isSynthetic).toBeUndefined()
  expect(replays.find(m => m.uuid === s1)?.isSynthetic).toBe(true)
  expect(replays.find(m => m.uuid === s2)?.isSynthetic).toBe(true)
})

test('synthetic notices never dispatch local slash commands', async () => {
  const sessionId = getSessionId()
  let localCommandRan = false
  const slashText = '/fixture-local arg'
  const seenTurns: QueryParams['messages'][] = []
  querySpy = spyOn(queryModule, 'query').mockImplementation(async function* (params: QueryParams) {
    seenTurns.push([...params.messages])
    yield createAssistantMessage({ content: 'done' })
    return { reason: 'completed' } as never
  })

  const session = startSession({
    commands: [{
      name: 'fixture-local',
      type: 'local',
      description: 'Fixture local command',
      isEnabled: () => true,
      load: async () => ({
        call: async () => {
          localCommandRan = true
          return { type: 'text', value: 'ran' }
        },
      }),
    }],
  })
  try {
    session.sendUser(slashText, { uuid: crypto.randomUUID(), isSynthetic: true })
    await session.nextResult()
  } finally {
    await session.close()
  }

  expect(localCommandRan).toBe(false)
  expect(seenTurns).toHaveLength(1)
  expect(session.emitted.some(msg => msg.type === 'system' && msg.subtype === 'local_command')).toBe(false)
  const userEntries = readUserEntries(sessionId)
  expect(userEntries).toHaveLength(1)
  expect(userEntries[0]!.isSynthetic).toBe(true)
  expect(textOf(userEntries[0]!.message.content)).toBe(slashText)
})

test('partitionBatchSegments splits on origin differences and normalizes key order', () => {
  const batch: QueuedCommand[] = [
    { mode: 'prompt', value: 'a', uuid: 'u1', origin: { kind: 'channel', server: 'srv-a' } as never },
    { mode: 'prompt', value: 'b', uuid: 'u2', origin: { server: 'srv-a', kind: 'channel' } as never },
    { mode: 'prompt', value: 'c', uuid: 'u3', origin: { kind: 'channel', server: 'srv-b' } as never },
    { mode: 'prompt', value: 'd', uuid: 'u4', isSynthetic: true, origin: { kind: 'channel', server: 'srv-b' } as never },
  ]
  const segments = partitionBatchSegments(batch)
  expect(segments).toHaveLength(3)
  expect(segments.map(s => s.uuid)).toEqual(['u2', 'u3', 'u4'])
  expect(segments[0]!.prompt).toBe('a\nb')
  expect(segments[1]!.isSynthetic).toBeUndefined()
  expect(segments[2]!.isSynthetic).toBe(true)
})
