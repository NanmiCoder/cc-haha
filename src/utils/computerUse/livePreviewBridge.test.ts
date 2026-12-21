import { EventEmitter } from 'node:events'
import { afterEach, describe, expect, test } from 'bun:test'
import type { ComputerUsePreviewEvent } from '../../server/ws/events.js'
import {
  __resetDaemonClientForTests,
  __setDaemonSocketForTests,
} from './cuHelperDaemon.js'
import {
  __resetLivePreviewBridgeForTests,
  beginComputerUsePreviewToolCall,
  completeComputerUsePreviewToolCall,
  endComputerUsePreviewTurn,
  extractPreviewFrameFromToolContent,
  isComputerUseLivePreviewEnabled,
  publishComputerUseObservedFrame,
  publishComputerUsePreviewEvent,
  registerInProcessComputerUsePreviewRuntime,
  summarizeComputerUseAction,
  updateComputerUsePreviewTarget,
} from './livePreviewBridge.js'

describe('livePreviewBridge', () => {
  afterEach(() => {
    __resetLivePreviewBridgeForTests()
    __resetDaemonClientForTests()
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
      const headers = new Headers(init?.headers)
      expect(headers.get('x-session-id')).toBe('sess-cli')
      const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>
      if (body.action === 'status') {
        return new Response(JSON.stringify({ enabled: true }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        })
      }
      expect(url).toContain('/api/computer-use/live-preview')
      const event = body as unknown as ComputerUsePreviewEvent
      const idx = ++postIndex
      if (idx === 1) {
        await firstPostGate
      }
      received.push({ status: event.status, hasFrame: Boolean(event.frameDataUrl) })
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
      const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>
      if (body.action === 'status') {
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

  test('publishes observed get_app_state screenshots even when tool result content has no image block', async () => {
    const published: ComputerUsePreviewEvent[] = []
    registerInProcessComputerUsePreviewRuntime({
      isEnabled: () => true,
      publish: (event) => {
        published.push(event)
      },
    })

    const state = await beginComputerUsePreviewToolCall({
      sessionId: 'sess-obs',
      toolName: 'js',
      args: { code: 'var app = await cua.getApp("Calculator")\nawait app.getAXState()' },
    })
    expect(state.enabled).toBe(true)

    await publishComputerUseObservedFrame({
      base64: '/9j/OBSERVED',
      mimeType: 'image/jpeg',
      width: 640,
      height: 480,
      appName: 'Calculator',
      bundleId: 'com.apple.calculator',
    })

    await completeComputerUsePreviewToolCall({
      enabled: state.enabled,
      sessionId: state.sessionId,
      appName: state.appName,
      actionLabel: state.actionLabel,
      content: [{ type: 'text', text: 'App=Calculator' }],
    })

    await endComputerUsePreviewTurn('sess-obs')

    const frameEvents = published.filter((e) => Boolean(e.frameDataUrl))
    expect(frameEvents).toHaveLength(1)
    expect(frameEvents[0]).toMatchObject({
      sessionId: 'sess-obs',
      appName: 'Calculator',
      bundleId: 'com.apple.calculator',
      frameDataUrl: 'data:image/jpeg;base64,/9j/OBSERVED',
      width: 640,
      height: 480,
    })
  })

  test('compresses oversized fallback screenshots (>1.8 MB) to JPEG instead of dropping them', async () => {
    const { getImageProcessor } = await import('../../tools/FileReadTool/imageProcessor.js')
    const processor = await getImageProcessor()
    // Generate deterministic high-entropy RGB pixels wider than 1280px so
    // uncompressed PNG exceeds 1.8 MB base64 and rescales cleanly to 1280px JPEG.
    const width = 1600
    const height = 1000
    const raw = Buffer.allocUnsafe(width * height * 3)
    let seed = 0x12345678
    for (let i = 0; i < raw.length; i++) {
      seed = (seed * 1664525 + 1013904223) >>> 0
      raw[i] = seed >>> 24
    }
    const oversizedPng = await processor(raw, { raw: { width, height, channels: 3 } })
      .png({ compressionLevel: 0 })
      .toBuffer()
    const oversizedBase64 = oversizedPng.toString('base64')
    expect(`data:image/png;base64,${oversizedBase64}`.length).toBeGreaterThan(1_800_000)

    const published: ComputerUsePreviewEvent[] = []
    registerInProcessComputerUsePreviewRuntime({
      isEnabled: () => true,
      publish: (event) => {
        published.push(event)
      },
    })

    const state = await beginComputerUsePreviewToolCall({
      sessionId: 'sess-big',
      toolName: 'js',
      args: { code: 'var app = await cua.getApp("Preview")' },
    })

    await completeComputerUsePreviewToolCall({
      enabled: state.enabled,
      sessionId: state.sessionId,
      appName: state.appName,
      actionLabel: state.actionLabel,
      content: [{ type: 'image', mimeType: 'image/png', data: oversizedBase64 }],
    })
    await endComputerUsePreviewTurn('sess-big')

    const frameEvents = published.filter((e) => Boolean(e.frameDataUrl))
    expect(frameEvents).toHaveLength(1)
    expect(frameEvents[0]?.frameDataUrl?.startsWith('data:image/jpeg;base64,')).toBe(true)
    expect(frameEvents[0]!.frameDataUrl!.length).toBeLessThan(1_800_000)
    expect(frameEvents[0]?.width).toBe(1280)
  })

  test('drops in-flight observed or result frames if the turn ends during async compression', async () => {
    const { getImageProcessor } = await import('../../tools/FileReadTool/imageProcessor.js')
    const processor = await getImageProcessor()
    const width = 1280
    const height = 800
    const raw = Buffer.allocUnsafe(width * height * 3)
    let seed = 0x87654321
    for (let i = 0; i < raw.length; i++) {
      seed = (seed * 1664525 + 1013904223) >>> 0
      raw[i] = seed >>> 24
    }
    const oversizedPng = await processor(raw, { raw: { width, height, channels: 3 } })
      .png({ compressionLevel: 0 })
      .toBuffer()
    const oversizedBase64 = oversizedPng.toString('base64')

    const published: ComputerUsePreviewEvent[] = []
    registerInProcessComputerUsePreviewRuntime({
      isEnabled: () => true,
      publish: (event) => {
        published.push(event)
      },
    })

    const state = await beginComputerUsePreviewToolCall({
      sessionId: 'sess-race',
      toolName: 'js',
      args: { code: 'var app = await cua.getApp("Preview")' },
    })

    // Fire-and-forget observed frame begins async sharp compression while turn ends.
    const obsPromise = publishComputerUseObservedFrame({
      base64: oversizedBase64,
      mimeType: 'image/png',
      width,
      height,
      appName: 'Preview',
      bundleId: 'com.apple.Preview',
    })
    await endComputerUsePreviewTurn('sess-race')
    await obsPromise

    // A late completeComputerUsePreviewToolCall after turn end must also be ignored.
    await completeComputerUsePreviewToolCall({
      enabled: state.enabled,
      sessionId: state.sessionId,
      appName: state.appName,
      actionLabel: state.actionLabel,
      content: [{ type: 'image', mimeType: 'image/png', data: '/9j/LATE' }],
    })

    const endedIndex = published.findIndex((e) => e.status === 'ended')
    expect(endedIndex).toBeGreaterThanOrEqual(0)
    expect(published.slice(endedIndex + 1)).toEqual([])
  })

  test('clears stale bundleId on app switch, defaults omitted observed mimeType to PNG, extracts desktop args, and suppresses clipboard-get images', async () => {
    const published: ComputerUsePreviewEvent[] = []
    registerInProcessComputerUsePreviewRuntime({
      isEnabled: () => true,
      publish: (event) => {
        published.push(event)
      },
    })

    // 1. Notes with explicit bundleId, then switch to Calculator without bundleId.
    await beginComputerUsePreviewToolCall({
      sessionId: 'sess-meta',
      toolName: 'js',
      args: { code: 'var app = await cua.getApp("Notes")' },
    })
    await publishComputerUseObservedFrame({
      base64: 'iVBORw0KGgo=',
      appName: 'Notes',
      bundleId: 'com.apple.Notes',
    })
    await beginComputerUsePreviewToolCall({
      sessionId: 'sess-meta',
      toolName: 'js',
      args: { code: 'var app = await cua.getApp("Calculator")' },
    })

    const notesObs = published.find((e) => e.frameDataUrl === 'data:image/png;base64,iVBORw0KGgo=')
    expect(notesObs).toMatchObject({
      appName: 'Notes',
      bundleId: 'com.apple.Notes',
    })

    const calcEvent = published.find((e) => e.appName === 'Calculator')
    expect(calcEvent).toBeDefined()
    expect(calcEvent?.bundleId).toBeUndefined()

    // 2. Windows/Linux desktop tool parses --app from args and never leaks clipboard-get images.
    expect(summarizeComputerUseAction('desktop', {
      command: 'click',
      args: ['--app', 'Notepad', '@e4'],
    })).toEqual({
      appName: 'Notepad',
      actionLabel: 'click · Notepad',
    })

    const clipState = await beginComputerUsePreviewToolCall({
      sessionId: 'sess-meta',
      toolName: 'desktop',
      args: { command: 'clipboard-get', args: ['--app', 'Notepad'] },
    })
    expect(clipState.suppressResultFrame).toBe(true)
    await completeComputerUsePreviewToolCall({
      enabled: clipState.enabled,
      sessionId: clipState.sessionId,
      appName: clipState.appName,
      actionLabel: clipState.actionLabel,
      content: [{ type: 'image', mimeType: 'image/png', data: 'SECRET_CLIPBOARD_PNG' }],
    })
    await endComputerUsePreviewTurn('sess-meta')

    expect(published.some((e) => e.frameDataUrl?.includes('SECRET_CLIPBOARD_PNG'))).toBe(false)
  })

  test('extracts bundleId from reverse-DNS cua.getApp selectors, upgrades to localized displayName without downgrading, and preserves metadata across CLI coalescing', async () => {
    expect(
      summarizeComputerUseAction('js', {
        code: 'var app = await cua.getApp("com.netease.163music")\nawait app.getScreenshot()',
      }),
    ).toEqual({
      appName: 'com.netease.163music',
      bundleId: 'com.netease.163music',
      actionLabel: 'Inspect com.netease.163music',
    })

    const published: ComputerUsePreviewEvent[] = []
    registerInProcessComputerUsePreviewRuntime({
      isEnabled: () => true,
      publish: (event) => {
        published.push(event)
      },
    })

    await beginComputerUsePreviewToolCall({
      sessionId: 'sess-upgrade',
      toolName: 'js',
      args: { code: 'var app = await cua.getApp("com.anthropic.claudefordesktop")' },
    })
    expect(published.at(-1)).toMatchObject({
      appName: 'com.anthropic.claudefordesktop',
      bundleId: 'com.anthropic.claudefordesktop',
    })

    // Switching target via resolve_app_target / AX-only get_app_state updates both displayName and bundleId.
    await updateComputerUsePreviewTarget({
      appName: '网易云音乐',
      bundleId: 'com.netease.163music',
    })
    expect(published.at(-1)).toMatchObject({
      appName: '网易云音乐',
      bundleId: 'com.netease.163music',
    })

    // Re-calling cua.getApp("com.netease.163music") keeps the localized displayName instead of regressing to bundleId.
    await beginComputerUsePreviewToolCall({
      sessionId: 'sess-upgrade',
      toolName: 'js',
      args: { code: 'var app = await cua.getApp("com.netease.163music")\nawait app.click([10, 20])' },
    })
    expect(published.at(-1)).toMatchObject({
      appName: '网易云音乐',
      bundleId: 'com.netease.163music',
      actionLabel: 'Click in com.netease.163music',
    })

    await endComputerUsePreviewTurn('sess-upgrade')
  })

  test('CLI queue coalescing preserves queued frame appName, bundleId, and cursor when a frameless metadata update follows', async () => {
    const origUrl = process.env.CC_HAHA_DESKTOP_SERVER_URL
    const origToken = process.env.CC_HAHA_SESSION_COLLABORATION_TOKEN
    const origSession = process.env.CC_HAHA_SESSION_ID
    const origFetch = globalThis.fetch

    process.env.CC_HAHA_DESKTOP_SERVER_URL = 'http://127.0.0.1:41999'
    process.env.CC_HAHA_SESSION_COLLABORATION_TOKEN = 'tok-coalesce'
    process.env.CC_HAHA_SESSION_ID = 'sess-coalesce'

    const received: ComputerUsePreviewEvent[] = []
    let releaseFirst!: () => void
    const firstGate = new Promise<void>((resolve) => {
      releaseFirst = resolve
    })
    let postCount = 0

    globalThis.fetch = (async (_input: string | URL | Request, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>
      if (body.action === 'status') {
        return new Response(JSON.stringify({ enabled: true }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        })
      }
      if (++postCount === 1) {
        await firstGate
      }
      received.push(body as unknown as ComputerUsePreviewEvent)
      return new Response(JSON.stringify({ ok: true, published: true, enabled: true }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })
    }) as typeof fetch

    try {
      await beginComputerUsePreviewToolCall({
        toolName: 'js',
        args: { code: 'var app = await cua.getApp("网易云音乐")' },
      })
      await publishComputerUseObservedFrame({
        base64: '/9j/FRAME',
        mimeType: 'image/jpeg',
        width: 640,
        height: 400,
        appName: '网易云音乐',
        bundleId: 'com.netease.163music',
      })
      // Next frameless tool call coalesces onto the queued frame and must preserve bundleId/frame.
      await beginComputerUsePreviewToolCall({
        toolName: 'js',
        args: { code: 'await app.click([20, 30])' },
      })

      releaseFirst()
      await endComputerUsePreviewTurn()

      const frameEvent = received.find((event) => Boolean(event.frameDataUrl))
      expect(frameEvent).toMatchObject({
        appName: '网易云音乐',
        bundleId: 'com.netease.163music',
        actionLabel: 'Click',
        frameDataUrl: 'data:image/jpeg;base64,/9j/FRAME',
      })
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

  test('CLI queue applies latest-frame-wins backpressure when multiple JPEG frames queue while HTTP POST is in flight', async () => {
    const origUrl = process.env.CC_HAHA_DESKTOP_SERVER_URL
    const origToken = process.env.CC_HAHA_SESSION_COLLABORATION_TOKEN
    const origSession = process.env.CC_HAHA_SESSION_ID
    const origFetch = globalThis.fetch

    process.env.CC_HAHA_DESKTOP_SERVER_URL = 'http://127.0.0.1:41998'
    process.env.CC_HAHA_SESSION_COLLABORATION_TOKEN = 'tok-lfw'
    process.env.CC_HAHA_SESSION_ID = 'sess-lfw'

    const received: ComputerUsePreviewEvent[] = []
    let releaseFirst!: () => void
    const firstGate = new Promise<void>((resolve) => {
      releaseFirst = resolve
    })
    let postCount = 0

    globalThis.fetch = (async (_input: string | URL | Request, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>
      if (body.action === 'status') {
        return new Response(JSON.stringify({ enabled: true }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        })
      }
      if (++postCount === 1) {
        await firstGate
      }
      received.push(body as unknown as ComputerUsePreviewEvent)
      return new Response(JSON.stringify({ ok: true, published: true, enabled: true }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })
    }) as typeof fetch

    try {
      await beginComputerUsePreviewToolCall({
        toolName: 'js',
        args: { code: 'var app = await cua.getApp("Notes")' },
      })
      await publishComputerUsePreviewEvent({
        sessionId: 'sess-lfw',
        status: 'active',
        frameDataUrl: 'data:image/jpeg;base64,FRAME1',
        width: 640,
        height: 400,
      })
      await publishComputerUsePreviewEvent({
        sessionId: 'sess-lfw',
        status: 'active',
        frameDataUrl: 'data:image/jpeg;base64,FRAME2',
        width: 640,
        height: 400,
      })
      await publishComputerUsePreviewEvent({
        sessionId: 'sess-lfw',
        status: 'active',
        frameDataUrl: 'data:image/jpeg;base64,FRAME3',
        width: 640,
        height: 400,
      })

      releaseFirst()
      await endComputerUsePreviewTurn()

      const frameUrls = received
        .map((e) => e.frameDataUrl)
        .filter((d): d is string => Boolean(d))
      expect(frameUrls).toEqual(['data:image/jpeg;base64,FRAME3'])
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

  test('summarizes Windows desktop launch/focus-window targets and propagates windowId metadata', async () => {
    expect(summarizeComputerUseAction('desktop', {
      command: 'launch',
      args: ['Notepad'],
    })).toEqual({
      appName: 'Notepad',
      actionLabel: 'launch · Notepad',
    })
    expect(summarizeComputerUseAction('desktop', {
      command: 'focus-window',
      args: ['w-0x1020'],
    })).toEqual({
      windowId: 'w-0x1020',
      actionLabel: 'focus-window · w-0x1020',
    })

    const published: ComputerUsePreviewEvent[] = []
    registerInProcessComputerUsePreviewRuntime({
      isEnabled: () => true,
      publish: (event) => {
        published.push(event)
      },
    })

    await beginComputerUsePreviewToolCall({
      sessionId: 'sess-win-meta',
      toolName: 'desktop',
      args: { command: 'launch', args: ['Notepad'] },
    })
    await updateComputerUsePreviewTarget({
      appName: 'Notepad',
      windowId: 'w-0x2040',
    })
    expect(published.at(-1)).toMatchObject({
      appName: 'Notepad',
      windowId: 'w-0x2040',
    })
    await endComputerUsePreviewTurn('sess-win-meta')
  })

  test('suppresses competing observed and tool-result frames once live daemon stream is active, while keeping metadata updates and post-switch fallbacks', async () => {
    if (process.platform !== 'darwin') return

    class FakeDaemonSocket extends EventEmitter {
      destroyed = false
      write(_data: string) {
        return true
      }
      destroy() {
        this.destroyed = true
      }
    }

    const socket = new FakeDaemonSocket()
    __setDaemonSocketForTests(socket as never, 1_000)

    const published: ComputerUsePreviewEvent[] = []
    registerInProcessComputerUsePreviewRuntime({
      isEnabled: () => true,
      publish: (event) => {
        published.push(event)
      },
    })

    const state = await beginComputerUsePreviewToolCall({
      sessionId: 'sess-dedup',
      toolName: 'js',
      args: { code: 'var app = await cua.getApp("com.netease.163music")\nawait app.getAXStateAndScreenshot()' },
    })

    // Seed-only frame (sequence 0) does NOT suppress observed fallback frames yet.
    socket.emit('data', Buffer.from(`${JSON.stringify({
      event: 'preview_frame',
      data: '/9j/SEED0',
      mimeType: 'image/jpeg',
      width: 1280,
      height: 911,
      sequence: 0,
      windowId: 8623,
      appName: 'com.netease.163music',
      bundleId: 'com.netease.163music',
    })}\n`))
    await new Promise((r) => setTimeout(r, 10))

    await publishComputerUseObservedFrame({
      base64: '/9j/OBS_BEFORE_LIVE',
      mimeType: 'image/jpeg',
      width: 1057,
      height: 752,
      appName: 'com.netease.163music',
      bundleId: 'com.netease.163music',
    })
    expect(published.some((e) => e.frameDataUrl === 'data:image/jpeg;base64,/9j/OBS_BEFORE_LIVE')).toBe(true)

    // Live SCStream frame (sequence >= 1) takes ownership for this target.
    socket.emit('data', Buffer.from(`${JSON.stringify({
      event: 'preview_frame',
      data: '/9j/LIVE_STREAM_1',
      mimeType: 'image/jpeg',
      width: 1280,
      height: 911,
      sequence: 1,
      windowId: 8623,
      appName: 'com.netease.163music',
      bundleId: 'com.netease.163music',
    })}\n`))
    await new Promise((r) => setTimeout(r, 10))

    // Subsequent get_app_state screenshot for the SAME bundleId must NOT overwrite
    // the live stream frame, while still upgrading localized appName metadata.
    await publishComputerUseObservedFrame({
      base64: '/9j/OBS_SUPPRESSED',
      mimeType: 'image/jpeg',
      width: 1057,
      height: 752,
      appName: '网易云音乐',
      bundleId: 'com.netease.163music',
    })
    expect(published.some((e) => e.frameDataUrl === 'data:image/jpeg;base64,/9j/OBS_SUPPRESSED')).toBe(false)
    expect(published.at(-1)).toMatchObject({
      appName: '网易云音乐',
      bundleId: 'com.netease.163music',
    })
    expect(published.at(-1)?.frameDataUrl).toBeUndefined()

    // Tool-result screenshot for the SAME target must also be suppressed.
    await completeComputerUsePreviewToolCall({
      enabled: state.enabled,
      sessionId: state.sessionId,
      appName: state.appName,
      actionLabel: state.actionLabel,
      content: [{ type: 'image', mimeType: 'image/jpeg', data: '/9j/RESULT_SUPPRESSED' }],
    })
    expect(published.some((e) => e.frameDataUrl === 'data:image/jpeg;base64,/9j/RESULT_SUPPRESSED')).toBe(false)

    // Switching to another app clears live-stream suppression so the new app's
    // initial observed screenshot displays immediately before its SCStream ticks.
    await publishComputerUseObservedFrame({
      base64: '/9j/CALC_FALLBACK',
      mimeType: 'image/jpeg',
      width: 600,
      height: 800,
      appName: 'Calculator',
      bundleId: 'com.apple.calculator',
    })
    expect(published.some((e) => e.frameDataUrl === 'data:image/jpeg;base64,/9j/CALC_FALLBACK')).toBe(true)

    await endComputerUsePreviewTurn('sess-dedup')
  })
})
