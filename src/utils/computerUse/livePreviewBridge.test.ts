import { afterEach, describe, expect, test } from 'bun:test'
import type { ComputerUsePreviewEvent } from '../../server/ws/events.js'
import {
  __resetLivePreviewBridgeForTests,
  beginComputerUsePreviewToolCall,
  completeComputerUsePreviewToolCall,
  endComputerUsePreviewTurn,
  extractPreviewFrameFromToolContent,
  isComputerUseLivePreviewEnabled,
  registerInProcessComputerUsePreviewRuntime,
  summarizeComputerUseAction,
} from './livePreviewBridge.js'

describe('livePreviewBridge', () => {
  afterEach(() => {
    __resetLivePreviewBridgeForTests()
  })

  test('is disabled by default when neither in-process runtime nor desktop env is configured', async () => {
    expect(await isComputerUseLivePreviewEnabled()).toBe(false)
    const state = await beginComputerUsePreviewToolCall({
      sessionId: 'sess-disabled',
      toolName: 'js',
      args: { code: 'var app = await cua.getApp("Notes")' },
    })
    expect(state.enabled).toBe(false)
    expect(state.appName).toBe('Notes')
  })

  test('summarizes js and desktop tool actions across verbs', () => {
    expect(
      summarizeComputerUseAction('js', {
        code: 'var app = await cua.getApp("Calendar")\nawait app.typeText("Standup")',
      }),
    ).toEqual({
      appName: 'Calendar',
      actionLabel: 'Type in Calendar',
    })

    expect(
      summarizeComputerUseAction('js', {
        code: 'await app.drag([10, 20], [50, 60])',
      }),
    ).toEqual({
      appName: undefined,
      actionLabel: 'Drag',
    })

    expect(summarizeComputerUseAction('js_reset', {})).toEqual({
      actionLabel: 'Reset Computer Use session',
    })

    expect(
      summarizeComputerUseAction('desktop', {
        command: 'screenshot',
        title: 'Notepad',
      }),
    ).toEqual({
      appName: 'Notepad',
      actionLabel: 'screenshot · Notepad',
    })
  })

  test('extracts base64 data URLs from both MCP image and Anthropic image blocks', () => {
    expect(
      extractPreviewFrameFromToolContent([
        { type: 'image', mimeType: 'image/jpeg', data: 'AAA' },
        { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'BBB' } },
      ]),
    ).toBe('data:image/png;base64,BBB')
  })

  test('publishes active, frame, and ended lifecycle events through registered runtime', async () => {
    const published: ComputerUsePreviewEvent[] = []
    registerInProcessComputerUsePreviewRuntime({
      isEnabled: () => true,
      publish: (event) => {
        published.push(event)
      },
    })

    const state = await beginComputerUsePreviewToolCall({
      sessionId: 'sess-rt',
      toolName: 'js',
      args: { code: 'var app = await cua.getApp("Mail")\nawait app.getAXStateAndScreenshot()' },
    })
    expect(state.enabled).toBe(true)

    await completeComputerUsePreviewToolCall({
      enabled: state.enabled,
      sessionId: state.sessionId,
      appName: state.appName,
      actionLabel: state.actionLabel,
      content: [{ type: 'image', mimeType: 'image/jpeg', data: '/9j/4AAQ' }],
    })

    await endComputerUsePreviewTurn('sess-rt')
    // Calling end a second time is a no-op (no duplicate ended events).
    await endComputerUsePreviewTurn('sess-rt')

    expect(published).toHaveLength(3)
    expect(published[0]).toMatchObject({
      sessionId: 'sess-rt',
      status: 'active',
      appName: 'Mail',
      actionLabel: 'Inspect Mail',
    })
    expect(published[1]).toMatchObject({
      sessionId: 'sess-rt',
      status: 'active',
      frameDataUrl: 'data:image/jpeg;base64,/9j/4AAQ',
    })
    expect(published[2]).toMatchObject({
      sessionId: 'sess-rt',
      status: 'ended',
    })
  })

  test('serializes CLI HTTP preview posts so ended never overtakes in-flight or queued active frames', async () => {
    const origUrl = process.env.CC_HAHA_DESKTOP_SERVER_URL
    const origToken = process.env.CC_HAHA_SESSION_COLLABORATION_TOKEN
    const origSession = process.env.CC_HAHA_SESSION_ID
    const origFetch = globalThis.fetch

    process.env.CC_HAHA_DESKTOP_SERVER_URL = 'http://127.0.0.1:41999'
    process.env.CC_HAHA_SESSION_COLLABORATION_TOKEN = 'tok-test'
    process.env.CC_HAHA_SESSION_ID = 'sess-cli'

    const received: Array<{ status: string; hasFrame: boolean }> = []
    let releaseFirstPost!: () => void
    const firstPostGate = new Promise<void>((resolve) => {
      releaseFirstPost = resolve
    })
    let postIndex = 0

    globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
      if (init?.method !== 'POST') {
        return new Response(JSON.stringify({ enabled: true }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        })
      }
      expect(url).toContain('/api/computer-use/live-preview')
      const body = JSON.parse(String(init.body ?? '{}')) as ComputerUsePreviewEvent
      const idx = ++postIndex
      if (idx === 1) {
        await firstPostGate
      }
      received.push({ status: body.status, hasFrame: Boolean(body.frameDataUrl) })
      return new Response(JSON.stringify({ ok: true, published: true, enabled: true }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })
    }) as typeof fetch

    try {
      // 1. First active post stays in flight.
      const state = await beginComputerUsePreviewToolCall({
        toolName: 'js',
        args: { code: 'var app = await cua.getApp("Notes")\nawait app.click("g1:1")' },
      })
      expect(state.enabled).toBe(true)

      // 2. Final tool-result screenshot queues while post #1 is in flight.
      await completeComputerUsePreviewToolCall({
        enabled: true,
        sessionId: state.sessionId,
        appName: state.appName,
        actionLabel: state.actionLabel,
        content: [{ type: 'image', mimeType: 'image/jpeg', data: '/9j/FINAL' }],
      })

      // 3. Turn ends immediately; endComputerUsePreviewTurn awaits ordered drain.
      const endPromise = endComputerUsePreviewTurn()
      await new Promise((r) => setTimeout(r, 15))
      // While post #1 is still in flight, ended MUST NOT have jumped ahead.
      expect(received).toEqual([])

      releaseFirstPost()
      await endPromise

      expect(received).toEqual([
        { status: 'active', hasFrame: false },
        { status: 'active', hasFrame: true },
        { status: 'ended', hasFrame: false },
      ])
    } finally {
      globalThis.fetch = origFetch
      if (origUrl === undefined) delete process.env.CC_HAHA_DESKTOP_SERVER_URL
      else process.env.CC_HAHA_DESKTOP_SERVER_URL = origUrl
      if (origToken === undefined) delete process.env.CC_HAHA_SESSION_COLLABORATION_TOKEN
      else process.env.CC_HAHA_SESSION_COLLABORATION_TOKEN = origToken
      if (origSession === undefined) delete process.env.CC_HAHA_SESSION_ID
      else process.env.CC_HAHA_SESSION_ID = origSession
    }
  })

  test('stops CLI preview uploads mid-turn when server responds with enabled: false and isolates non-owning session end', async () => {
    const origUrl = process.env.CC_HAHA_DESKTOP_SERVER_URL
    const origToken = process.env.CC_HAHA_SESSION_COLLABORATION_TOKEN
    const origSession = process.env.CC_HAHA_SESSION_ID
    const origFetch = globalThis.fetch

    process.env.CC_HAHA_DESKTOP_SERVER_URL = 'http://127.0.0.1:41999'
    process.env.CC_HAHA_SESSION_COLLABORATION_TOKEN = 'tok-test'
    process.env.CC_HAHA_SESSION_ID = 'sess-cli-off'

    let postCount = 0
    globalThis.fetch = (async (_input: string | URL | Request, init?: RequestInit) => {
      if (init?.method !== 'POST') {
        return new Response(JSON.stringify({ enabled: true }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        })
      }
      postCount += 1
      // Server informs CLI that the user just toggled the preference OFF mid-turn.
      return new Response(JSON.stringify({ ok: true, published: false, enabled: false }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })
    }) as typeof fetch

    try {
      const state = await beginComputerUsePreviewToolCall({
        toolName: 'js',
        args: { code: 'var app = await cua.getApp("Safari")' },
      })
      expect(state.enabled).toBe(true)
      await new Promise((r) => setTimeout(r, 15))
      expect(postCount).toBe(1)

      // Subsequent tool completion sees cached disabled state and skips uploading.
      await completeComputerUsePreviewToolCall({
        enabled: true,
        sessionId: state.sessionId,
        appName: state.appName,
        actionLabel: state.actionLabel,
        content: [{ type: 'image', mimeType: 'image/jpeg', data: '/9j/DROPPED' }],
      })
      expect(postCount).toBe(1)
    } finally {
      globalThis.fetch = origFetch
      if (origUrl === undefined) delete process.env.CC_HAHA_DESKTOP_SERVER_URL
      else process.env.CC_HAHA_DESKTOP_SERVER_URL = origUrl
      if (origToken === undefined) delete process.env.CC_HAHA_SESSION_COLLABORATION_TOKEN
      else process.env.CC_HAHA_SESSION_COLLABORATION_TOKEN = origToken
      if (origSession === undefined) delete process.env.CC_HAHA_SESSION_ID
      else process.env.CC_HAHA_SESSION_ID = origSession
    }
  })

  test('does not let a non-owning session end another active session preview', async () => {
    const published: ComputerUsePreviewEvent[] = []
    registerInProcessComputerUsePreviewRuntime({
      isEnabled: () => true,
      publish: (event) => {
        published.push(event)
      },
    })

    await beginComputerUsePreviewToolCall({
      sessionId: 'sess-owner',
      toolName: 'js',
      args: { code: 'var app = await cua.getApp("Finder")' },
    })

    // Non-owning session ending must be a complete no-op.
    await endComputerUsePreviewTurn('sess-intruder')
    expect(published.filter((e) => e.status === 'ended')).toHaveLength(0)

    // Owner ending emits ended cleanly.
    await endComputerUsePreviewTurn('sess-owner')
    expect(published.filter((e) => e.status === 'ended')).toHaveLength(1)
    expect(published.at(-1)?.sessionId).toBe('sess-owner')
  })
})
