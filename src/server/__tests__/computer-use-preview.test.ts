import { afterEach, describe, expect, mock, spyOn, test } from 'bun:test'
import type { ServerWebSocket } from 'bun'
import {
  ComputerUsePreviewService,
  handleComputerUseLivePreviewApi,
  sanitizeComputerUsePreviewEvent,
} from '../services/computerUsePreviewService.js'
import { authenticateCollaborationCaller } from '../sessionCollaborationAuth.js'
import { conversationService } from '../services/conversationService.js'
import type { ComputerUsePreviewEvent, ServerMessage } from '../ws/events.js'
import { handleWebSocket, sendToSession, type WebSocketData } from '../ws/handler.js'
import { createResumableSocketHandler, type ResumeRequest } from '../ws/resumableStreams.js'
import {
  __resetLivePreviewBridgeForTests,
  beginComputerUsePreviewToolCall,
  completeComputerUsePreviewToolCall,
  endComputerUsePreviewTurn,
  extractPreviewFrameFromToolContent,
  registerInProcessComputerUsePreviewRuntime,
  summarizeComputerUseAction,
} from '../../utils/computerUse/livePreviewBridge.js'

describe('ComputerUsePreviewService & livePreviewBridge', () => {
  afterEach(() => {
    __resetLivePreviewBridgeForTests()
  })

  test('gates active broadcasts on livePreviewPip preference and sanitizes payloads', async () => {
    let enabled = false
    const sent: Array<{ sessionId: string; event: ComputerUsePreviewEvent }> = []
    const service = new ComputerUsePreviewService({
      isEnabled: () => enabled,
      broadcastToSession: (sessionId, event) => {
        sent.push({ sessionId, event })
        return true
      },
    })

    // Disabled by default: active frames are dropped.
    expect(
      await service.publish('sess-1', {
        status: 'active',
        appName: 'Notes',
        actionLabel: 'Click button',
        frameDataUrl: 'data:image/jpeg;base64,/9j/4AAQ',
      }),
    ).toBe(false)
    expect(sent).toHaveLength(0)

    // Enable preference: valid frame is sanitized and broadcast.
    enabled = true
    expect(
      await service.publish('sess-1', {
        status: 'active',
        platform: 'darwin',
        appName: '  Notes  ',
        bundleId: 'com.apple.Notes',
        actionLabel: 'Click button',
        frameDataUrl: 'data:image/jpeg;base64,/9j/4AAQ',
        width: 560,
        height: 350,
        cursor: { x: 1.5, y: -0.2 },
      }),
    ).toBe(true)

    expect(sent).toHaveLength(1)
    expect(sent[0]).toMatchObject({
      sessionId: 'sess-1',
      event: {
        sessionId: 'sess-1',
        status: 'active',
        platform: 'darwin',
        appName: 'Notes',
        bundleId: 'com.apple.Notes',
        actionLabel: 'Click button',
        frameDataUrl: 'data:image/jpeg;base64,/9j/4AAQ',
        width: 560,
        height: 350,
        cursor: { x: 1, y: 0 },
      },
    })

    // Reject non-image data URLs (XSS/arbitrary data URI defense).
    const sanitized = sanitizeComputerUsePreviewEvent('sess-1', {
      status: 'active',
      frameDataUrl: 'data:text/html;base64,PHNjcmlwdD4=',
    })
    expect(sanitized?.frameDataUrl).toBeUndefined()

    // Accept valid windowId and image data URLs; reject invalid base64 or unsafe windowId.
    const validWindow = sanitizeComputerUsePreviewEvent('sess-1', {
      status: 'active',
      platform: 'win32',
      windowId: 'w-8623',
      frameDataUrl: 'data:image/jpeg;base64,/9j/4AAQ',
      width: 640,
      height: 400,
    })
    expect(validWindow?.windowId).toBe('w-8623')
    expect(validWindow?.frameDataUrl).toBe('data:image/jpeg;base64,/9j/4AAQ')

    const badFields = sanitizeComputerUsePreviewEvent('sess-1', {
      status: 'active',
      windowId: 'bad;rm -rf /',
      frameDataUrl: 'data:image/jpeg;base64,not valid base64!!!',
    })
    expect(badFields?.windowId).toBeUndefined()
    expect(badFields?.frameDataUrl).toBeUndefined()
  })

  test('handleComputerUseLivePreviewApi serves GET status and scoped POST events', async () => {
    const sent: ComputerUsePreviewEvent[] = []
    const service = new ComputerUsePreviewService({
      isEnabled: () => true,
      broadcastToSession: (_sessionId, event) => {
        sent.push(event)
        return true
      },
    })

    const getRes = await handleComputerUseLivePreviewApi(
      new Request('http://127.0.0.1:3456/api/computer-use/live-preview', { method: 'GET' }),
      { sessionId: 'sess-caller' },
      service,
    )
    expect(getRes.status).toBe(200)
    expect(await getRes.json()).toEqual({ enabled: true })

    // Spoofed sessionId in body must be ignored in favor of authenticated caller.sessionId.
    const postRes = await handleComputerUseLivePreviewApi(
      new Request('http://127.0.0.1:3456/api/computer-use/live-preview', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          sessionId: 'spoofed-other-session',
          status: 'active',
          appName: 'Finder',
          actionLabel: 'Inspect Finder',
        }),
      }),
      { sessionId: 'sess-caller' },
      service,
    )
    expect(postRes.status).toBe(200)
    expect(await postRes.json()).toEqual({ ok: true, published: true, enabled: true })
    expect(sent).toHaveLength(1)
    expect(sent[0]?.sessionId).toBe('sess-caller')
    expect(sent[0]?.appName).toBe('Finder')

    // Disabled service returns enabled: false so CLI subprocesses halt mid-turn uploads.
    const disabledService = new ComputerUsePreviewService({
      isEnabled: () => false,
      broadcastToSession: () => true,
    })
    const disabledPostRes = await handleComputerUseLivePreviewApi(
      new Request('http://127.0.0.1:3456/api/computer-use/live-preview', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ status: 'active', appName: 'Finder' }),
      }),
      { sessionId: 'sess-caller' },
      disabledService,
    )
    expect(disabledPostRes.status).toBe(200)
    expect(await disabledPostRes.json()).toEqual({ ok: true, published: false, enabled: false })
  })

  test('summarizes macOS js and Windows/Linux desktop tool actions cleanly', () => {
    expect(
      summarizeComputerUseAction('js', {
        code: 'var app = await cua.getApp("Notes")\nawait app.click("g1:2")',
      }),
    ).toEqual({
      appName: 'Notes',
      actionLabel: 'Click in Notes',
    })

    expect(
      summarizeComputerUseAction('desktop', {
        command: 'click',
        app: 'Calculator',
      }),
    ).toEqual({
      appName: 'Calculator',
      actionLabel: 'click · Calculator',
    })

    expect(
      extractPreviewFrameFromToolContent([
        { type: 'text', text: 'ok' },
        { type: 'image', mimeType: 'image/png', data: 'iVBORw0KGgo=' },
      ]),
    ).toBe('data:image/png;base64,iVBORw0KGgo=')
  })

  test('in-process bridge publishes active start, result frame, and turn-ended events', async () => {
    const events: ComputerUsePreviewEvent[] = []
    registerInProcessComputerUsePreviewRuntime({
      isEnabled: () => true,
      publish: (event) => {
        events.push(event)
      },
    })

    const state = await beginComputerUsePreviewToolCall({
      sessionId: 'sess-inproc',
      toolName: 'js',
      args: { code: 'var app = await cua.getApp("Safari")\nawait app.getScreenshot()' },
    })
    expect(state.enabled).toBe(true)

    await completeComputerUsePreviewToolCall({
      enabled: state.enabled,
      sessionId: state.sessionId,
      appName: state.appName,
      actionLabel: state.actionLabel,
      content: [{ type: 'image', mimeType: 'image/jpeg', data: '/9j/4AAQ' }],
    })

    await endComputerUsePreviewTurn('sess-inproc')

    expect(events.map((e) => e.status)).toEqual(['active', 'active', 'ended'])
    expect(events[0]?.appName).toBe('Safari')
    expect(events[1]?.frameDataUrl).toBe('data:image/jpeg;base64,/9j/4AAQ')
    expect(events[2]?.status).toBe('ended')
  })

  test('CLI HTTP preview client authenticates through authenticateCollaborationCaller (POST + x-session-id) and publishes frames end-to-end', async () => {
    const origUrl = process.env.CC_HAHA_DESKTOP_SERVER_URL
    const origToken = process.env.CC_HAHA_SESSION_COLLABORATION_TOKEN
    const origSession = process.env.CC_HAHA_SESSION_ID
    const origFetch = globalThis.fetch

    process.env.CC_HAHA_DESKTOP_SERVER_URL = 'http://127.0.0.1:41998'
    process.env.CC_HAHA_SESSION_COLLABORATION_TOKEN = 'sdk-secret-token'
    process.env.CC_HAHA_SESSION_ID = 'sess-cli-auth'

    const published: ComputerUsePreviewEvent[] = []
    const service = new ComputerUsePreviewService({
      isEnabled: () => true,
      broadcastToSession: (_sessionId, event) => {
        published.push(event)
        return true
      },
    })

    // Route fetch through the EXACT server auth + API handler used by src/server/index.ts.
    globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
      const req = new Request(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url, init)
      const caller = authenticateCollaborationCaller(
        req,
        (id, token) => id === 'sess-cli-auth' && token === 'sdk-secret-token',
      )
      if (!caller) return Response.json({ error: 'Invalid session credential' }, { status: 401 })
      return handleComputerUseLivePreviewApi(req, { sessionId: caller }, service)
    }) as typeof fetch

    try {
      const state = await beginComputerUsePreviewToolCall({
        toolName: 'js',
        args: { code: 'var app = await cua.getApp("Notes")\nawait app.click("g1:1")' },
      })
      expect(state.enabled).toBe(true)

      await completeComputerUsePreviewToolCall({
        enabled: state.enabled,
        sessionId: state.sessionId,
        appName: state.appName,
        actionLabel: state.actionLabel,
        content: [{ type: 'image', mimeType: 'image/jpeg', data: '/9j/4AAQ' }],
      })

      await endComputerUsePreviewTurn()

      expect(published.map((e) => e.status)).toEqual(['active', 'active', 'ended'])
      expect(published[0]?.sessionId).toBe('sess-cli-auth')
      expect(published[1]?.frameDataUrl).toBe('data:image/jpeg;base64,/9j/4AAQ')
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
})

function makeClientSocket(
  sessionId: string,
  extra: Partial<WebSocketData> & { resume?: ResumeRequest } = {},
) {
  const sent: string[] = []
  return {
    data: {
      sessionId,
      connectedAt: Date.now(),
      channel: 'client',
      clientKind: 'full',
      sdkToken: null,
      serverPort: 0,
      serverHost: '127.0.0.1',
      ...extra,
    },
    send: mock((payload: string) => {
      sent.push(payload)
      return payload.length
    }),
    close: mock(() => {}),
    sent,
    frames: () => sent.map((payload) => JSON.parse(payload) as Record<string, unknown>),
  } as unknown as ServerWebSocket<WebSocketData> & {
    sent: string[]
    frames: () => Record<string, unknown>[]
  }
}

describe('WebSocket livePreview opt-in gating', () => {
  afterEach(() => {
    mock.restore()
  })

  test('delivers computer_use_preview only to livePreview sockets and strips browser_use_activity.screenshotDataUrl for mediaRefs sockets without livePreview', () => {
    const sessionId = `preview-gate-${crypto.randomUUID()}`
    spyOn(conversationService, 'hasSession').mockReturnValue(false)
    spyOn(conversationService, 'getPendingPermissionRequests').mockReturnValue([])

    const desktopOptIn = makeClientSocket(sessionId, { livePreview: true })
    const desktopNoOptIn = makeClientSocket(sessionId, { livePreview: false })
    const mobileMediaRef = makeClientSocket(sessionId, { mediaRefs: true, livePreview: false })

    handleWebSocket.open(desktopOptIn)
    handleWebSocket.open(desktopNoOptIn)
    handleWebSocket.open(mobileMediaRef)
    desktopOptIn.sent.length = 0
    desktopNoOptIn.sent.length = 0
    mobileMediaRef.sent.length = 0

    const previewMsg: ServerMessage = {
      type: 'computer_use_preview',
      preview: {
        sessionId,
        status: 'active',
        platform: 'darwin',
        appName: 'Notes',
        actionLabel: 'Click button',
        frameDataUrl: 'data:image/jpeg;base64,/9j/4AAQ',
        timestamp: 1234,
      },
    }
    const browserActivityMsg: ServerMessage = {
      type: 'browser_use_activity',
      activity: {
        id: 'act-1',
        timestamp: 1235,
        sessionId,
        tabId: 'tab-1',
        target: 'chrome',
        kind: 'snapshot',
        humanLabel: 'Snapshot page',
        url: 'https://example.test',
        status: 'completed',
        screenshotDataUrl: 'data:image/png;base64,iVBORw0KGgo=',
      },
    }

    sendToSession(sessionId, previewMsg)
    sendToSession(sessionId, browserActivityMsg)

    expect(desktopOptIn.frames().map((f) => f.type)).toEqual([
      'computer_use_preview',
      'browser_use_activity',
    ])
    expect((desktopOptIn.frames()[1]?.activity as Record<string, unknown>).screenshotDataUrl).toBe(
      'data:image/png;base64,iVBORw0KGgo=',
    )

    expect(desktopNoOptIn.frames().map((f) => f.type)).toEqual(['browser_use_activity'])
    expect((desktopNoOptIn.frames()[0]?.activity as Record<string, unknown>).screenshotDataUrl).toBe(
      'data:image/png;base64,iVBORw0KGgo=',
    )

    expect(mobileMediaRef.frames().map((f) => f.type)).toEqual(['browser_use_activity'])
    const mobileActivity = mobileMediaRef.frames()[0]?.activity as Record<string, unknown>
    expect(mobileActivity.humanLabel).toBe('Snapshot page')
    expect('screenshotDataUrl' in mobileActivity).toBe(false)

    handleWebSocket.close(desktopOptIn, 1000, '')
    handleWebSocket.close(desktopNoOptIn, 1000, '')
    handleWebSocket.close(mobileMediaRef, 1000, '')
  })

  test('resumable mobile socket never receives computer_use_preview or inline browser_use_activity screenshots across detach/resume', () => {
    const sessionId = `preview-resume-${crypto.randomUUID()}`
    const streamId = 'PPPPPPPPPPPPPPPPPPPPPP'
    spyOn(conversationService, 'hasSession').mockReturnValue(false)
    spyOn(conversationService, 'getPendingPermissionRequests').mockReturnValue([])

    const resumable = createResumableSocketHandler(handleWebSocket, { epoch: 'preview-epoch' })
    const first = makeClientSocket(sessionId, {
      mediaRefs: true,
      livePreview: false,
      resume: { streamId, ack: 0 },
    })
    resumable.open(first as never)
    const lastSeq = first.frames().reduce(
      (max, frame) => (typeof frame.seq === 'number' ? Math.max(max, frame.seq) : max),
      0,
    )
    resumable.close(first as never, 1006, '')

    sendToSession(sessionId, {
      type: 'computer_use_preview',
      preview: {
        sessionId,
        status: 'active',
        platform: 'darwin',
        appName: 'Safari',
        frameDataUrl: 'data:image/jpeg;base64,' + 'A'.repeat(2048),
        timestamp: 2000,
      },
    })
    sendToSession(sessionId, {
      type: 'browser_use_activity',
      activity: {
        id: 'act-resume',
        timestamp: 2001,
        sessionId,
        tabId: 'tab-1',
        target: 'workspace',
        kind: 'act',
        humanLabel: 'Click submit',
        status: 'completed',
        screenshotDataUrl: 'data:image/jpeg;base64,' + 'B'.repeat(2048),
      },
    })

    const second = makeClientSocket(sessionId, {
      mediaRefs: true,
      livePreview: false,
      resume: { streamId, ack: lastSeq, epoch: 'preview-epoch' },
    })
    resumable.open(second as never)

    const replayed = second.frames()
    expect(replayed[0]).toMatchObject({ type: 'stream_attached', resumed: true })
    expect(replayed.some((frame) => frame.type === 'computer_use_preview')).toBe(false)
    const activityFrame = replayed.find((frame) => frame.type === 'browser_use_activity')
    expect(activityFrame).toBeDefined()
    expect('screenshotDataUrl' in (activityFrame!.activity as Record<string, unknown>)).toBe(false)

    resumable.message(second as never, '{"type":"stream_end"}')
  })
})
