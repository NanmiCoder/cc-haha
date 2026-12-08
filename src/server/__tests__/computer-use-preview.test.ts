import { afterEach, describe, expect, test } from 'bun:test'
import {
  ComputerUsePreviewService,
  handleComputerUseLivePreviewApi,
  sanitizeComputerUsePreviewEvent,
} from '../services/computerUsePreviewService.js'
import type { ComputerUsePreviewEvent } from '../ws/events.js'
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
})
