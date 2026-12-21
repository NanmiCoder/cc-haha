import { describe, expect, test } from 'bun:test'
import {
  appendFollowPage,
  appendPendingUserMessage,
  chatReducer,
  createChatState,
  mergeHistoryPages,
  normalizeHistory,
  parseServerEvent,
} from './chat'
import type { HistoryEntry, HistoryPage, ServerEvent } from './types'

const run = (events: ServerEvent[], state = createChatState('session')) =>
  events.reduce(chatReducer, state)

test('desktop upload replay confirms the existing mobile bubble and retains image bytes', () => {
  const attachment = { type: 'image' as const, name: 'photo.png', data: 'aGk=', mimeType: 'image/png' }
  const pending = appendPendingUserMessage(createChatState('session'), 'Read this.', [attachment])
  const event = { type: 'user_message_replay' as const, content: '@"/tmp/.claude/uploads/session/photo.png" Read this.' }
  const confirmed = chatReducer(pending, event)
  expect(confirmed.items.filter(item => item.type === 'user')).toHaveLength(1)
  expect(confirmed.items[0]).toMatchObject({ text: 'Read this.', pending: false, delivery: 'confirmed', attachments: [attachment] })
  const otherClient = chatReducer(createChatState('session'), event)
  expect(otherClient.items[0]).toMatchObject({ text: 'Read this.', attachments: [{ type: 'image', name: 'photo.png', path: '/tmp/.claude/uploads/session/photo.png' }] })
  const materialOnly = chatReducer(appendPendingUserMessage(createChatState('session'), '', [attachment]), { type: 'user_message_replay', content: 'Please analyze the attached image.' })
  expect(materialOnly.items).toHaveLength(1)
  expect(materialOnly.items[0]).toMatchObject({ text: '', pending: false, attachments: [attachment] })
  const reloaded = normalizeHistory([{ id: 'image-only', type: 'user', timestamp: '2026-10-24T00:00:00Z', content: [
    { type: 'image', source: { type: 'base64', data: 'aGk=', media_type: 'image/png' } },
    { type: 'text', text: 'Please analyze the attached image.' },
  ] }])
  expect(reloaded).toHaveLength(1)
  expect(reloaded[0].attachments?.[0].data).toBe('aGk=')
})
const entry = (
  id: string,
  type: HistoryEntry['type'],
  content: unknown
): HistoryEntry => ({ id, type, content, timestamp: '2026-01-01T00:00:00Z' })
const page = (
  messages: HistoryEntry[],
  nextCursor: string | null,
  sourceVersion = 'version-a'
): HistoryPage => ({
  messages,
  page: {
    nextCursor,
    hasMore: !!nextCursor,
    historyComplete: !nextCursor,
    sourceVersion,
    scannedBytes: 100,
    omittedOversizedEntries: 0,
  },
})

describe('real WebSocket event state transitions', () => {
  test('an updated real question deadline replaces the pending request without fabricating duration', () => {
    const question = {
      type: 'permission_request' as const,
      requestId: 'question',
      toolName: 'AskUserQuestion',
      input: { questions: [] },
    }
    const waiting = chatReducer(createChatState('session'), question)
    expect(waiting.permissions[0].autoAnswerDeadline).toBeUndefined()
    const scheduled = chatReducer(waiting, {
      ...question,
      autoAnswerDeadline: 90_000,
    })
    expect(scheduled.permissions).toHaveLength(1)
    expect(scheduled.permissions[0].autoAnswerDeadline).toBe(90_000)
    const cancelled = chatReducer(scheduled, {
      ...question,
      autoAnswerDeadline: null,
    })
    expect(cancelled.permissions[0].autoAnswerDeadline).toBeNull()
    expect(cancelled.turnActive).toBe(true)
    expect(
      parseServerEvent({ ...question, autoAnswerDeadline: 'soon' })
    ).toBeNull()
  })
  test('streams thinking, text and tools through the real completion event', () => {
    const events: ServerEvent[] = [
      { type: 'connected', sessionId: 'session' },
      { type: 'status', state: 'thinking', attemptStart: true },
      { type: 'thinking', text: 'First ' },
      { type: 'thinking', text: 'thought.' },
      { type: 'content_start', blockType: 'text' },
      { type: 'content_delta', text: 'Hello ' },
      { type: 'content_delta', text: 'world' },
      {
        type: 'content_start',
        blockType: 'tool_use',
        toolUseId: 'tool-1',
        toolName: 'Read',
      },
      { type: 'content_delta', toolInput: '{"path":' },
      { type: 'content_delta', toolInput: '"file"}' },
      {
        type: 'tool_use_complete',
        toolUseId: 'tool-1',
        toolName: 'Read',
        input: { path: 'file' },
      },
      {
        type: 'tool_result',
        toolUseId: 'tool-1',
        content: [{ type: 'text', text: 'file contents' }],
        isError: false,
      },
      {
        type: 'message_complete',
        usage: { input_tokens: 20, output_tokens: 12 },
      },
    ]
    const state = run(events)
    expect(state.items.map((i) => [i.type, i.text])).toEqual([
      ['thinking', 'First thought.'],
      ['assistant', 'Hello world'],
      ['tool', 'file contents'],
    ])
    expect(state.items[2]).toMatchObject({
      input: { path: 'file' },
      pending: false,
      toolUseId: 'tool-1',
    })
    expect(state).toMatchObject({
      connected: true,
      status: 'idle',
      turnActive: false,
      usage: { input_tokens: 20, output_tokens: 12 },
    })
    expect(state.activeTextId).toBeUndefined()
  })

  test('confirms a locally sent message once but preserves a later repeated prompt', () => {
    const sent = appendPendingUserMessage(createChatState('session'), 'Again')
    const confirmed = chatReducer(sent, {
      type: 'user_message_replay',
      content: 'Again',
    })
    expect(confirmed.items).toHaveLength(1)
    expect(confirmed.items[0].pending).toBe(false)
    expect(
      chatReducer(confirmed, { type: 'user_message_replay', content: 'Again' })
        .items
    ).toHaveLength(2)
    expect(sent.items[0].pending).toBe(true)
  })

  test('reconnect snapshots reconcile permissions without fabricating approval payloads', () => {
    const state = run([
      {
        type: 'permission_request',
        requestId: 'one',
        toolName: 'Bash',
        input: { command: 'pwd' },
      },
      {
        type: 'permission_request',
        requestId: 'two',
        toolName: 'Write',
        input: { path: 'file' },
      },
      {
        type: 'permission_request',
        requestId: 'one',
        toolName: 'Bash',
        input: { command: 'ls' },
      },
      {
        type: 'permission_requests_snapshot',
        toolRequestIds: ['one', 'unknown'],
        computerUseRequestIds: [],
        turnActive: true,
      },
    ])
    expect(state.permissions.map((p) => p.requestId)).toEqual(['one'])
    expect(state.permissions[0].input).toEqual({ command: 'ls' })
    expect(state.status).toBe('permission_pending')
    expect(
      chatReducer(state, {
        type: 'permission_resolved',
        requestId: 'one',
        permissionType: 'tool',
        allowed: true,
      })
    ).toMatchObject({ permissions: [], status: 'thinking', turnActive: true })
    expect(
      chatReducer(state, {
        type: 'permission_requests_snapshot',
        toolRequestIds: [],
        computerUseRequestIds: [],
        turnActive: false,
      })
    ).toMatchObject({ permissions: [], status: 'idle', turnActive: false })
  })

  test('root completion preserves still-running background tasks', () => {
    const state = run([
      {
        type: 'session_state',
        turnState: 'running',
        activeBackgroundTaskIds: ['task-a'],
      },
      {
        type: 'message_complete',
        usage: { input_tokens: 1, output_tokens: 1 },
      },
    ])
    expect(state.backgroundTaskIds).toEqual(['task-a'])
    expect(state.turnActive).toBe(false)
  })

  test('background lifecycle notifications update IDs without reviving the foreground turn', () => {
    const started: ServerEvent = {
      type: 'system_notification',
      subtype: 'task_started',
      message: 'Detached task started',
      data: { task_id: ' task-a ', task_type: 'local_agent' },
    }
    const state = run([
      started,
      started,
      {
        type: 'system_notification',
        subtype: 'task_notification',
        data: { task_id: 'task-b', status: 'running' },
      },
    ])
    expect(state.backgroundTaskIds).toEqual(['task-a', 'task-b'])
    expect(state).toMatchObject({ turnActive: false, status: 'idle' })
    // 任务通知的说明文字不进主对话流，只有任务 id 的增减。
    expect(state.items).toEqual([])
    for (const status of ['completed', 'failed', 'stopped', 'killed']) {
      const settled = chatReducer(state, {
        type: 'system_notification',
        subtype: 'task_notification',
        // Production stop bookends can contain summary without message.
        data: { task_id: 'task-a', status, summary: 'Task settled' },
      })
      expect(settled.backgroundTaskIds).toEqual(['task-b'])
      expect(settled.items).toEqual(state.items)
      expect(settled.turnActive).toBe(false)
    }
    expect(state.backgroundTaskIds).toEqual(['task-a', 'task-b'])
  })

  test('task started, progress and finish messages stay out of the transcript, other notices do not', () => {
    const state = run([
      { type: 'system_notification', subtype: 'task_started', message: 'Summarize src/todo.ts', data: { task_id: 'a' } },
      { type: 'system_notification', subtype: 'task_progress', message: 'Reading src/todo.ts', data: { task_id: 'a', status: 'running' } },
      { type: 'system_notification', subtype: 'task_notification', message: 'Done', data: { task_id: 'a', status: 'completed' } },
      { type: 'system_notification', subtype: 'status', message: 'Compacted context' },
    ])
    expect(state.items.map((item) => item.text)).toEqual(['Compacted context'])
  })

  test('team plan updates for this session signal a re-read; others and malformed ones do not', () => {
    const update = (patch: Record<string, unknown> = {}) =>
      parseServerEvent(JSON.stringify({
        type: 'team_plan_updated', teamName: 'taskboard', sessionId: 'session',
        planId: 'p1', incarnationId: 'i1', revision: 2, state: 'review_pending', ...patch,
      }))
    expect(update({ revision: '2' })).toBeNull()
    expect(update({ sessionId: undefined })).toBeNull()
    const pending = run([update()!])
    expect(pending.teamPlanSignal).toBe('p1:2:review_pending')
    // 同一版本重复推送不产生新状态，避免无谓地重读。
    expect(chatReducer(pending, update()!)).toBe(pending)
    expect(chatReducer(pending, update({ revision: 3, state: 'launching' })!).teamPlanSignal).toBe('p1:3:launching')
    expect(chatReducer(pending, update({ sessionId: 'other', revision: 9 })!)).toBe(pending)
    expect(pending.items).toEqual([])
  })

  test('a deleted team of this session signals a re-read, since its plan is gone too', () => {
    const deleted = (patch: Record<string, unknown> = {}) =>
      parseServerEvent(JSON.stringify({ type: 'team_deleted', teamName: 'taskboard', incarnationId: 'i1', leadSessionId: 'session', ...patch }))
    expect(deleted({ teamName: 7 })).toBeNull()
    const pending = run([parseServerEvent(JSON.stringify({
      type: 'team_plan_updated', teamName: 'taskboard', sessionId: 'session',
      planId: 'p1', incarnationId: 'i1', revision: 2, state: 'review_pending',
    }))!])
    const gone = chatReducer(pending, deleted()!)
    expect(gone.teamPlanSignal).not.toBe(pending.teamPlanSignal)
    expect(chatReducer(gone, deleted()!)).toBe(gone)
    expect(chatReducer(pending, deleted({ leadSessionId: 'other' })!)).toBe(pending)
    expect(gone.items).toEqual([])
  })

  test('unknown or malformed task notifications cannot remove active IDs', () => {
    const state = run([
      {
        type: 'session_state',
        turnState: 'running',
        activeBackgroundTaskIds: ['task-a'],
      },
    ])
    for (const data of [
      undefined,
      [],
      { task_id: '' },
      { task_id: '   ', status: 'stopped' },
      { task_id: 7, status: 'stopped' },
      { task_id: 'task-a' },
      { task_id: 'task-a', status: 'pending' },
    ]) {
      expect(
        chatReducer(state, {
          type: 'system_notification',
          subtype: 'task_notification',
          data,
        }).backgroundTaskIds
      ).toEqual(['task-a'])
    }
    const progress = chatReducer(state, {
      type: 'system_notification',
      subtype: 'task_progress',
      data: { task_id: 'untracked-task', status: 'running' },
    })
    expect(progress.backgroundTaskIds).toEqual(['task-a'])
    expect(progress.turnActive).toBe(true)
  })

  test('idle after stop settles partial output and clears every active stream block', () => {
    const streaming = run([
      { type: 'user_message_replay', content: 'Slow task' },
      { type: 'content_delta', text: 'Partial answer' },
      {
        type: 'content_start',
        blockType: 'tool_use',
        toolUseId: 'tool',
        toolName: 'Read',
      },
      { type: 'content_delta', toolInput: '{"path":' },
      { type: 'thinking', text: 'Still thinking' },
    ])
    const stopped = chatReducer(streaming, { type: 'status', state: 'idle' })
    expect(
      stopped.items.find((item) => item.type === 'assistant')
    ).toMatchObject({ text: 'Partial answer', pending: false })
    expect(stopped.items.find((item) => item.type === 'tool')).toMatchObject({
      partialInput: '{"path":',
      pending: false,
    })
    expect(stopped.items.find((item) => item.type === 'user')?.delivery).toBe(
      'confirmed'
    )
    expect(stopped).toMatchObject({
      status: 'idle',
      turnActive: false,
      activeTextId: undefined,
      activeToolId: undefined,
      activeThinkingId: undefined,
    })
    expect(
      streaming.items.find((item) => item.type === 'assistant')?.pending
    ).toBe(true)
  })

  test('idle cannot confirm a user message whose replay never arrived', () => {
    const pending = appendPendingUserMessage(
      createChatState('session'),
      'Was this received?'
    )
    const stopped = chatReducer(pending, { type: 'status', state: 'idle' })
    expect(stopped.items[0]).toMatchObject({
      text: 'Was this received?',
      pending: false,
      delivery: 'uncertain',
    })
  })

  test('runtime and permission mode only change from server acknowledgements', () => {
    const state = run([
      {
        type: 'runtime_config_applied',
        providerId: 'provider-a',
        modelId: 'model-a',
        effortLevel: 'high',
      },
      { type: 'permission_mode_changed', mode: 'plan' },
    ])
    expect(state.runtime).toEqual({
      providerId: 'provider-a',
      modelId: 'model-a',
      effortLevel: 'high',
      openAIFastMode: undefined,
    })
    expect(state.permissionMode).toBe('plan')
  })

  test('identical thinking blocks in separate turns are not globally deduplicated', () => {
    const state = run([
      { type: 'thinking', text: 'Check this', complete: true },
      {
        type: 'message_complete',
        usage: { input_tokens: 1, output_tokens: 1 },
      },
      { type: 'thinking', text: 'Check this', complete: true },
    ])
    expect(state.items.map((item) => item.text)).toEqual([
      'Check this',
      'Check this',
    ])
  })

  test('permission mode rejection does not end a running turn', () => {
    const state = run([
      { type: 'content_delta', text: 'Working' },
      {
        type: 'error',
        code: 'PERMISSION_MODE_CHANGE_FAILED',
        message: 'Unsupported mode',
      },
    ])
    expect(state.turnActive).toBe(true)
    expect(state.status).toBe('streaming')
  })

  test('malformed computer-use app entries cannot reach the UI', () => {
    expect(
      parseServerEvent({
        type: 'computer_use_permission_request',
        requestId: 'request',
        request: {
          requestId: 'request',
          reason: 'Test',
          apps: [null],
          requestedFlags: {},
          screenshotFiltering: 'native',
        },
      })
    ).toBeNull()
  })

  test('terminal errors settle the run; invalid runtime selection preserves it', () => {
    const state = run([
      { type: 'content_delta', text: 'Partial' },
      {
        type: 'permission_request',
        requestId: 'one',
        toolName: 'Read',
        input: {},
      },
    ])
    const rejected = chatReducer(state, {
      type: 'error',
      message: 'Unknown model',
      code: 'RUNTIME_CONFIG_INVALID',
    })
    expect(rejected.turnActive).toBe(true)
    expect(rejected.permissions).toHaveLength(1)
    const failed = chatReducer(state, {
      type: 'error',
      message: 'Connection failed',
      code: 'API_ERROR',
    })
    expect(failed).toMatchObject({
      status: 'idle',
      turnActive: false,
      permissions: [],
    })
    expect(failed.items[0].text).toBe('Partial')
    expect(failed.items[0].pending).toBe(false)
  })

  test('tool result can precede its complete event without losing output', () => {
    const state = run([
      {
        type: 'tool_result',
        toolUseId: 'tool',
        content: 'result',
        isError: false,
      },
      {
        type: 'tool_use_complete',
        toolUseId: 'tool',
        toolName: 'Read',
        input: {},
      },
    ])
    expect(state.items).toHaveLength(1)
    expect(state.items[0]).toMatchObject({
      toolName: 'Read',
      text: 'result',
      pending: false,
    })
  })

  test('subagent streams do not enter the parent transcript', () => {
    const state = createChatState('session')
    expect(
      chatReducer(state, {
        type: 'agent_run_event',
        runAgentId: 'run',
        streamId: 'stream',
        targetAgentId: 'agent',
        event: { type: 'content_delta', text: 'subagent' },
      })
    ).toBe(state)
    expect(
      chatReducer(state, { type: 'connected', sessionId: 'another-session' })
    ).toBe(state)
  })

  test('accepts real events and rejects invented or malformed events', () => {
    expect(parseServerEvent('{"type":"content_delta","text":"hello"}')).toEqual(
      { type: 'content_delta', text: 'hello' }
    )
    for (const raw of [
      '{',
      { type: 'text_delta', text: 'fake' },
      { type: 'done' },
      { type: 'content_delta', text: 2 },
      { type: 'content_start', blockType: 'tool_use' },
      { type: 'status', state: 'complete' },
      {
        type: 'message_complete',
        usage: { input_tokens: '2', output_tokens: 1 },
      },
    ])
      expect(parseServerEvent(raw)).toBeNull()
  })
})

describe('paged transcript normalization', () => {
  test('normalizes real tool entries and preserves text roles, deduplicating record IDs', () => {
    const entries = [
      entry('u', 'user', 'Read file'),
      entry('a', 'tool_use', [
        { type: 'text', text: 'Reading file' },
        { type: 'tool_use', id: 'tool', name: 'Read', input: { path: 'file' } },
      ]),
      entry('r', 'tool_result', [
        {
          type: 'tool_result',
          tool_use_id: 'tool',
          content: [{ type: 'text', text: 'data' }],
          is_error: false,
        },
      ]),
      entry('a', 'tool_use', 'duplicate'),
    ]
    const items = normalizeHistory(entries)
    expect(items.map((i) => [i.type, i.text])).toEqual([
      ['user', 'Read file'],
      ['assistant', 'Reading file'],
      ['tool', 'data'],
    ])
    expect(items[2]).toMatchObject({
      toolUseId: 'tool',
      toolName: 'Read',
      pending: false,
    })
    expect(
      normalizeHistory([entry('r2', 'tool_result', 'user context')])[0].type
    ).toBe('user')
  })

  test('keeps tool-result images from references and from older computers that inline them', () => {
    const ref = { type: 'image', source: { type: 'ref', media_type: 'image/png', url: '/api/sessions/s/tool-images/toolu_shot/0', bytes: 1692780, width: 1920, height: 1139 } }
    const inline = { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'aGk=' } }
    const items = normalizeHistory([
      entry('a', 'tool_use', [{ type: 'tool_use', id: 'toolu_shot', name: 'Read', input: { file_path: '/tmp/shot.png' } }]),
      entry('r', 'tool_result', [{ type: 'tool_result', tool_use_id: 'toolu_shot', content: [ref, inline, { type: 'text', text: 'note' }] }]),
    ])
    expect(items).toHaveLength(1)
    expect(items[0]).toMatchObject({
      toolName: 'Read',
      text: 'note',
      images: [
        { mimeType: 'image/png', url: '/api/sessions/s/tool-images/toolu_shot/0', width: 1920, height: 1139 },
        { mimeType: 'image/png', data: 'aGk=' },
      ],
    })
    // A reference may only point at the tool-image route.
    const hostile = { type: 'image', source: { type: 'ref', media_type: 'image/png', url: 'https://evil.example/x.png' } }
    const live = run([
      { type: 'tool_use_complete', toolUseId: 't', toolName: 'Read', input: {} },
      { type: 'tool_result', toolUseId: 't', content: [ref, hostile], isError: false },
    ])
    expect(live.items[0]?.images).toEqual([{ mimeType: 'image/png', url: '/api/sessions/s/tool-images/toolu_shot/0', width: 1920, height: 1139 }])
    const textOnly = run([{ type: 'tool_result', toolUseId: 'x', content: [{ type: 'text', text: 'plain' }], isError: false }])
    expect(textOnly.items[0]).not.toHaveProperty('images')
  })

  test('prepends older pages, deduplicates overlap and enforces source version', () => {
    const one = entry('one', 'user', 'First')
    const two = entry('two', 'assistant', 'Second')
    const current = page([two], 'cursor')
    const merged = mergeHistoryPages(current, page([one, two], null))
    expect(merged.messages.map((m) => m.id)).toEqual(['one', 'two'])
    expect(merged.page).toMatchObject({
      nextCursor: null,
      hasMore: false,
      historyComplete: true,
      scannedBytes: 200,
    })
    expect(() =>
      mergeHistoryPages(current, page([one], null, 'changed-version'))
    ).toThrow('HISTORY_PAGE_STALE')
    expect(current.messages).toHaveLength(1)
  })

  test('loading an older page keeps the latest replay at its chronological position', () => {
    const original = entry('reply', 'assistant', 'original')
    const corrected = { ...original, content: 'corrected', model: 'updated-model' }
    const between = entry('between', 'user', 'Question')
    const earlier = entry('earlier', 'user', 'Start')
    const current = page([between, corrected], 'cursor')
    const merged = mergeHistoryPages(current, page([earlier, original], null))

    expect(merged.messages).toEqual([earlier, between, corrected])
  })

  test.each(['', ' '])('retains both records when the ID is blank (%j)', (id) => {
    const first = entry(id, 'assistant', 'First')
    const second = entry(id, 'assistant', 'Second')
    expect(mergeHistoryPages(page([second], 'cursor'), page([first], null)).messages)
      .toEqual([first, second])
  })

  test('truncated or omitted history is never marked complete', () => {
    const current = page([], 'cursor')
    const older = page([], null)
    older.page!.contentTruncated = true
    expect(mergeHistoryPages(current, older).page?.historyComplete).toBe(false)
  })

  test('direct tool_use_complete without content_start (Antigravity ACP) activates tool_executing status', () => {
    const started = run([
      { type: 'tool_use_complete', toolUseId: 'agy-1', toolName: 'Edit', input: { file_path: '/repo/a.ts' } },
    ])
    expect(started.turnActive).toBe(true)
    expect(started.status).toBe('tool_executing')
    expect(started.items[0]).toMatchObject({ type: 'tool', toolUseId: 'agy-1', toolName: 'Edit', pending: true })

    // Late enrichment updates the same tool item in place without losing its result.
    const enriched = [
      { type: 'tool_result' as const, toolUseId: 'agy-1', content: 'ok', isError: false },
      {
        type: 'tool_use_complete' as const,
        toolUseId: 'agy-1',
        toolName: 'Edit',
        input: { file_path: '/repo/a.ts', old_string: 'a', new_string: 'b' },
      },
    ].reduce(chatReducer, started)
    expect(enriched.items).toHaveLength(1)
    expect(enriched.items[0]).toMatchObject({
      pending: false,
      text: 'ok',
      input: { file_path: '/repo/a.ts', old_string: 'a', new_string: 'b' },
    })
  })

  test('subagent tool_use_complete with parentToolUseId never hijacks idle turnActive or splits active text stream', () => {
    // 1. Idle main session + background subagent tool activity must remain idle.
    const idleAfterSubagent = run([
      {
        type: 'tool_use_complete',
        toolUseId: 'sub-1',
        parentToolUseId: 'parent-agent',
        toolName: 'Read',
        input: { file_path: '/repo/a.ts' },
      },
      {
        type: 'tool_result',
        toolUseId: 'sub-1',
        parentToolUseId: 'parent-agent',
        content: 'ok',
        isError: false,
      },
    ])
    expect(idleAfterSubagent.turnActive).toBe(false)
    expect(idleAfterSubagent.status).toBe('idle')

    // 2. Streaming root text interrupted by a parallel subagent tool_use_complete stays one intact bubble.
    const streamed = run([
      { type: 'content_start', blockType: 'text' },
      { type: 'content_delta', text: '![对比图](/Users/nanmi/' },
      {
        type: 'tool_use_complete',
        toolUseId: 'sub-2',
        parentToolUseId: 'parent-agent',
        toolName: 'Bash',
        input: { command: 'ls' },
      },
      { type: 'content_delta', text: 'brain/01.png)' },
    ])
    const assistantTexts = streamed.items.filter((item) => item.type === 'assistant').map((item) => item.text)
    expect(assistantTexts).toEqual(['![对比图](/Users/nanmi/brain/01.png)'])
  })

  test('switching from streaming text to a root tool clears activeTextId so earlier settled reply stops streaming', () => {
    const state = run([
      { type: 'content_start', blockType: 'text' },
      { type: 'content_delta', text: '![图](/Users/nanmi/brain/01.png)' },
      { type: 'tool_use_complete', toolUseId: 'root-1', toolName: 'TodoWrite', input: { todos: [] } },
    ])
    const assistant = state.items.find((item) => item.type === 'assistant')
    expect(assistant).toBeDefined()
    expect(state.activeTextId).toBeUndefined()
  })
})

describe('Agent 团队成员之间的消息', () => {
  // Shapes from a real DeepSeek Flash team run: the member's report reaches the
  // lead as an envelope; idle notices carry a JSON lifecycle body.
  const report = '<teammate-message teammate_id="builder">\ntodo.py 写好了，add/list/done 都能用。\n</teammate-message>'
  const idle = '<teammate-message teammate_id="tester">\n{"type":"idle_notification","from":"tester","idleReason":"available","result":"Task complete"}\n</teammate-message>'

  test('队长的主对话不把它当成用户发言：历史记录和实时回放都不出气泡', () => {
    const history = normalizeHistory([
      entry('u1', 'user', '做一个待办'),
      entry('t1', 'user', report),
      entry('t2', 'user', [{ type: 'text', text: idle }]),
      entry('a1', 'assistant', [{ type: 'text', text: '两个成员都完成了。' }]),
    ])
    expect(history.map((item) => [item.type, item.text])).toEqual([
      ['user', '做一个待办'],
      ['assistant', '两个成员都完成了。'],
    ])
    const replayed = chatReducer(createChatState('session'), { type: 'user_message_replay', content: report })
    expect(replayed.items).toEqual([])
    // 队长开始处理这条消息：这一轮照样算在跑。
    expect(replayed.turnActive).toBe(true)
  })

  test('成员页显示正文和发送者，生命周期通知不显示', () => {
    const lead = '<teammate-message teammate_id="team-lead">\n#1 好了，开始 #2。\n</teammate-message>'
    const items = normalizeHistory([entry('p', 'user', '你是 tester。'), entry('m1', 'user', lead), entry('m2', 'user', idle)], { teammates: 'show' })
    expect(items.map((item) => [item.text, item.teammateFrom])).toEqual([
      ['你是 tester。', undefined],
      ['#1 好了，开始 #2。', 'team-lead'],
    ])
  })

  test('普通消息里只是提到标签名，照常显示', () => {
    const text = '解释一下 <teammate-message 这个标签是做什么的'
    expect(normalizeHistory([entry('u', 'user', text)])[0]?.text).toBe(text)
    expect(chatReducer(createChatState('session'), { type: 'user_message_replay', content: text }).items).toHaveLength(1)
  })
})

describe('appending a follow read', () => {
  const at = (id: string, text: string): HistoryEntry => ({
    id,
    type: 'assistant',
    content: [{ type: 'text', text }],
    timestamp: '2026-01-01T00:00:00Z',
  })
  const page = (
    messages: HistoryEntry[],
    extra: Partial<NonNullable<HistoryPage['page']>> = {}
  ): HistoryPage => ({
    messages,
    taskNotifications: [],
    page: {
      nextCursor: null,
      hasMore: false,
      historyComplete: true,
      sourceVersion: 'v1',
      scannedBytes: 10,
      omittedOversizedEntries: 0,
      ...extra,
    },
  })

  test('appends new records and lets a re-read unfinished record replace its partial copy', () => {
    const loaded = page([at('a', 'one'), at('b', 'two (partial)')], {
      nextCursor: 'older',
      hasMore: true,
      historyComplete: false,
      tailCursor: 't1',
    })
    const delta = page([at('b', 'two'), at('c', 'three')], {
      sourceVersion: 'v2',
      nextCursor: 'other-chain',
      tailCursor: 't2',
      tailComplete: true,
    })
    const merged = appendFollowPage(loaded, delta)
    expect(merged.messages.map((entry) => entry.id)).toEqual(['a', 'b', 'c'])
    expect(merged.messages[1]!.content).toEqual([{ type: 'text', text: 'two' }])
    expect(merged.page).toMatchObject({
      sourceVersion: 'v1',
      nextCursor: 'older',
      hasMore: true,
      tailCursor: 't2',
      tailComplete: true,
    })
  })

  test('older pages still merge after a follow read', () => {
    const loaded = appendFollowPage(
      page([at('b', 'two')], { nextCursor: 'older', hasMore: true, historyComplete: false, tailCursor: 't1' }),
      page([at('c', 'three')], { sourceVersion: 'v2', tailCursor: 't2' })
    )
    const merged = mergeHistoryPages(loaded, page([at('a', 'one')]))
    expect(merged.messages.map((entry) => entry.id)).toEqual(['a', 'b', 'c'])
    expect(merged.page?.tailCursor).toBe('t2')
  })
})

describe('out-of-order child tool_result, browser takeover, session references & system notifications', () => {
  test('out-of-order child tool_result with parentToolUseId does not split active assistant text', () => {
    const streamed = run([
      { type: 'content_start', blockType: 'text' },
      { type: 'content_delta', text: '第一段' },
      {
        type: 'tool_result',
        toolUseId: 'orphan-sub-1',
        parentToolUseId: 'parent-agent',
        content: 'done',
        isError: false,
      },
      { type: 'content_delta', text: '第二段' },
    ])
    const assistantTexts = streamed.items
      .filter((item) => item.type === 'assistant')
      .map((item) => item.text)
    expect(assistantTexts).toEqual(['第一段第二段'])
    expect(streamed.activeTextId).toBeDefined()
  })

  test('parses and tracks browser_use_takeover lifecycle across turn completion and resume/abort', () => {
    const rawPending = {
      type: 'browser_use_takeover',
      takeover: {
        takeoverId: 'tk-1',
        tabId: 'tab-1',
        target: 'chrome',
        sessionId: 'session',
        reason: 'login',
        message: '请先登录 GitHub',
        url: 'https://github.com/login',
        createdAt: 1000,
        status: 'pending',
      },
    }
    const parsed = parseServerEvent(rawPending)
    expect(parsed?.type).toBe('browser_use_takeover')
    expect(parseServerEvent({ type: 'browser_use_takeover', takeover: { status: 'invalid' } })).toBeNull()

    let state = chatReducer(createChatState('session'), parsed!)
    expect(state.browserTakeover).toEqual({
      takeoverId: 'tk-1',
      reason: 'login',
      message: '请先登录 GitHub',
      url: 'https://github.com/login',
    })

    // A takeover belonging to another session must be ignored.
    state = chatReducer(state, {
      type: 'browser_use_takeover',
      takeover: { ...rawPending.takeover, sessionId: 'other-session', status: 'aborted' },
    } as ServerEvent)
    expect(state.browserTakeover?.takeoverId).toBe('tk-1')

    // Turn ending while waiting on human takeover keeps the banner visible.
    state = chatReducer(state, {
      type: 'message_complete',
      usage: { input_tokens: 10, output_tokens: 5 },
    })
    expect(state.browserTakeover?.takeoverId).toBe('tk-1')

    // Resuming clears it.
    state = chatReducer(state, {
      type: 'browser_use_takeover',
      takeover: { ...rawPending.takeover, status: 'resumed' },
    } as ServerEvent)
    expect(state.browserTakeover).toBeNull()
  })

  test('normalizes and replays <session_references> cleanly into ChatItem.sessionReferences', () => {
    const wrapped =
      '对比上次方案\n\n<session_references>\nReferenced sessions:\n[{"sessionId":"sess-prev"}]\n</session_references>'
    const history = normalizeHistory([
      entry('u-xml', 'user', wrapped),
      {
        ...entry('u-meta', 'user', '继续上次修改'),
        sessionReferences: [{ sessionId: 'sess-meta', title: '权限梳理' }],
      },
    ])
    expect(history[0]).toMatchObject({
      type: 'user',
      text: '对比上次方案',
      sessionReferences: [{ sessionId: 'sess-prev' }],
    })
    expect(history[1]).toMatchObject({
      type: 'user',
      text: '继续上次修改',
      sessionReferences: [{ sessionId: 'sess-meta', title: '权限梳理' }],
    })

    const pending = appendPendingUserMessage(createChatState('session'), '对比上次方案', undefined, [
      { sessionId: 'sess-prev', title: '旧方案' },
    ])
    const replayed = chatReducer(pending, {
      type: 'user_message_replay',
      content: wrapped,
      sessionReferences: [{ sessionId: 'sess-prev' }],
    })
    expect(replayed.items).toHaveLength(1)
    expect(replayed.items[0]).toMatchObject({
      text: '对比上次方案',
      delivery: 'confirmed',
      sessionReferences: [{ sessionId: 'sess-prev', title: '旧方案' }],
    })
  })

  test('antigravity_account_switched sets localized systemNotice without polluting items', () => {
    const switched = chatReducer(createChatState('session'), {
      type: 'system_notification',
      subtype: 'antigravity_account_switched',
      message: 'Switched Antigravity account from a@example.com to b@example.com',
      data: { previousAccount: 'a@example.com', currentAccount: 'b@example.com' },
    })
    expect(switched.items).toEqual([])
    expect(switched.systemNotice?.text).toBe(
      '已切换 Antigravity 账号（a@example.com → b@example.com），当前会话已重连。'
    )

    const reconnected = chatReducer(switched, {
      type: 'system_notification',
      subtype: 'antigravity_account_switched',
      data: { currentAccount: 'b@example.com' },
    })
    expect(reconnected.items).toEqual([])
    expect(reconnected.systemNotice?.text).toBe(
      '已切换 Antigravity 账号至 b@example.com，当前会话已重连。'
    )
    expect(reconnected.systemNotice?.id).not.toBe(switched.systemNotice?.id)
  })

  test('session_state_changed updates cliRunState without inserting system bubbles', () => {
    const running = chatReducer(createChatState('session'), {
      type: 'system_notification',
      subtype: 'session_state_changed',
      message: 'running',
      data: { type: 'system', subtype: 'session_state_changed', state: 'running' },
    })
    expect(running.items).toEqual([])
    expect(running.cliRunState).toBe('running')

    const idle = chatReducer(running, {
      type: 'system_notification',
      subtype: 'session_state_changed',
      message: 'idle',
      data: { type: 'system', subtype: 'session_state_changed', state: 'idle' },
    })
    expect(idle.items).toEqual([])
    expect(idle.cliRunState).toBe('idle')
  })
})
