import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { desktopUiPreferencesApi } from '@/api/desktopUiPreferences'
import {
  MAX_RECORDED_PIP_FRAMES,
  useLivePreviewPipStore,
} from './livePreviewPipStore'

describe('livePreviewPipStore', () => {
  beforeEach(() => {
    useLivePreviewPipStore.getState().reset()
  })

  afterEach(() => {
    vi.restoreAllMocks()
    useLivePreviewPipStore.getState().reset()
  })

  it('defaults to disabled and rolls back optimistic toggle on save failure', async () => {
    expect(useLivePreviewPipStore.getState().enabled).toBe(false)

    const updateSpy = vi
      .spyOn(desktopUiPreferencesApi, 'updateLivePreviewPipPreferences')
      .mockResolvedValueOnce({
        ok: true,
        preferences: {} as never,
        livePreviewPip: { enabled: true },
      })

    expect(await useLivePreviewPipStore.getState().setEnabled(true)).toBe(true)
    expect(useLivePreviewPipStore.getState().enabled).toBe(true)
    expect(updateSpy).toHaveBeenCalledWith({ enabled: true })

    // Record a frame, then fail disabling: rollback must restore BOTH enabled and recorded frames.
    useLivePreviewPipStore.getState().ingestComputerUseEvent({
      sessionId: 'sess-keep',
      status: 'active',
      platform: 'darwin',
      appName: 'Notes',
      frameDataUrl: 'data:image/jpeg;base64,KEEP',
      width: 400,
      height: 800,
      timestamp: 1_000,
    })
    expect(useLivePreviewPipStore.getState().bySession['sess-keep']?.tracks.computer?.frames).toHaveLength(1)

    updateSpy.mockRejectedValueOnce(new Error('network error'))
    expect(await useLivePreviewPipStore.getState().setEnabled(false)).toBe(false)
    expect(useLivePreviewPipStore.getState().enabled).toBe(true)
    expect(useLivePreviewPipStore.getState().bySession['sess-keep']?.tracks.computer?.frames).toHaveLength(1)
    expect(useLivePreviewPipStore.getState().bySession['sess-keep']?.tracks.computer?.latestFrame?.width).toBe(400)
    expect(useLivePreviewPipStore.getState().bySession['sess-keep']?.tracks.computer?.latestFrame?.height).toBe(800)
  })

  it('ignores preview events while disabled and records bounded replay frames when enabled', () => {
    useLivePreviewPipStore.getState().ingestComputerUseEvent({
      sessionId: 'sess-1',
      status: 'active',
      platform: 'darwin',
      appName: 'Notes',
      frameDataUrl: 'data:image/jpeg;base64,AAA',
      timestamp: 1_000,
    })
    expect(useLivePreviewPipStore.getState().bySession['sess-1']).toBeUndefined()

    useLivePreviewPipStore.setState({ enabled: true })
    for (let i = 0; i < MAX_RECORDED_PIP_FRAMES + 10; i++) {
      useLivePreviewPipStore.getState().ingestComputerUseEvent({
        sessionId: 'sess-1',
        status: 'active',
        platform: 'darwin',
        appName: 'Notes',
        bundleId: 'com.apple.Notes',
        actionLabel: `Step ${i}`,
        frameDataUrl: `data:image/jpeg;base64,FRAME_${i}`,
        cursor: { x: 0.4, y: 0.6 },
        timestamp: 10_000 + i * 400,
      })
    }

    const track = useLivePreviewPipStore.getState().bySession['sess-1']?.tracks.computer
    expect(track?.status).toBe('active')
    expect(track?.frames).toHaveLength(MAX_RECORDED_PIP_FRAMES)
    expect(track?.frames[0]?.label).toBe('Step 10')
    expect(track?.frames[track.frames.length - 1]?.label).toBe(`Step ${MAX_RECORDED_PIP_FRAMES + 9}`)

    // Turn ends -> transitions to replayable ended state and clears live cursor.
    useLivePreviewPipStore.getState().markSessionTurnEnded('sess-1')
    const ended = useLivePreviewPipStore.getState().bySession['sess-1']?.tracks.computer
    expect(ended?.status).toBe('ended')
    expect(ended?.cursor).toBeNull()
    expect(ended?.frames).toHaveLength(MAX_RECORDED_PIP_FRAMES)

    // Next turn resets recorded frames and un-dismisses.
    useLivePreviewPipStore.getState().dismissSession('sess-1')
    expect(useLivePreviewPipStore.getState().bySession['sess-1']?.dismissed).toBe(true)

    useLivePreviewPipStore.getState().ingestComputerUseEvent({
      sessionId: 'sess-1',
      status: 'active',
      platform: 'darwin',
      appName: 'Finder',
      actionLabel: 'Inspect Finder',
      frameDataUrl: 'data:image/jpeg;base64,NEW_TURN',
      timestamp: 99_000,
    })
    const restarted = useLivePreviewPipStore.getState().bySession['sess-1']
    expect(restarted?.dismissed).toBe(false)
    expect(restarted?.tracks.computer?.title).toBe('Finder')
    expect(restarted?.tracks.computer?.frames).toHaveLength(1)
  })

  it('tracks Browser Use activities, live screencast frames, and takeover transitions', () => {
    useLivePreviewPipStore.setState({ enabled: true })

    useLivePreviewPipStore.getState().ingestBrowserActivity('sess-b', {
      id: 'act-1',
      sessionId: 'sess-b',
      tabId: 'wb-1',
      target: 'workspace',
      kind: 'navigate',
      action: 'navigate',
      humanLabel: 'Opening example.com',
      url: 'https://example.com',
      title: 'Example Domain',
      status: 'running',
      timestamp: 1_000,
    })

    useLivePreviewPipStore.getState().ingestBrowserLiveFrame('sess-b', {
      tabId: 'wb-1',
      target: 'workspace',
      dataUrl: 'data:image/jpeg;base64,LIVE1',
      url: 'https://example.com',
      title: 'Example Domain',
      timestamp: 1_500,
    })

    const track = useLivePreviewPipStore.getState().bySession['sess-b']?.tracks.browser
    expect(track?.status).toBe('active')
    expect(track?.browserTabId).toBe('wb-1')
    expect(track?.frames).toHaveLength(1)

    useLivePreviewPipStore.getState().ingestBrowserTakeover('sess-b', {
      takeoverId: 'to-1',
      sessionId: 'sess-b',
      tabId: 'wb-1',
      target: 'workspace',
      reason: 'login',
      message: 'Please sign in',
      status: 'pending',
      createdAt: 2_000,
    })
    expect(useLivePreviewPipStore.getState().bySession['sess-b']?.tracks.browser?.status).toBe('takeover')
    expect(useLivePreviewPipStore.getState().bySession['sess-b']?.tracks.browser?.takeoverMessage).toBe('Please sign in')

    // Aborting takeover transitions to 'ended' (replay mode), never permanently 'active'.
    useLivePreviewPipStore.getState().ingestBrowserTakeover('sess-b', {
      takeoverId: 'to-1',
      sessionId: 'sess-b',
      tabId: 'wb-1',
      target: 'workspace',
      reason: 'login',
      message: 'User cancelled',
      status: 'aborted',
      createdAt: 2_000,
    })
    expect(useLivePreviewPipStore.getState().bySession['sess-b']?.tracks.browser?.status).toBe('ended')
    expect(useLivePreviewPipStore.getState().bySession['sess-b']?.tracks.browser?.takeoverMessage).toBeUndefined()

    // Resuming a pending takeover returns to 'active'.
    useLivePreviewPipStore.getState().ingestBrowserTakeover('sess-b', {
      takeoverId: 'to-2',
      sessionId: 'sess-b',
      tabId: 'wb-1',
      target: 'workspace',
      reason: 'login',
      message: 'Please sign in again',
      status: 'pending',
      createdAt: 3_000,
    })
    useLivePreviewPipStore.getState().ingestBrowserTakeover('sess-b', {
      takeoverId: 'to-2',
      sessionId: 'sess-b',
      tabId: 'wb-1',
      target: 'workspace',
      reason: 'login',
      message: 'Resumed',
      status: 'resumed',
      createdAt: 3_000,
    })
    expect(useLivePreviewPipStore.getState().bySession['sess-b']?.tracks.browser?.status).toBe('active')
  })

  it('preserves user manual source selection while the other source keeps streaming frames', () => {
    useLivePreviewPipStore.setState({ enabled: true })

    useLivePreviewPipStore.getState().ingestComputerUseEvent({
      sessionId: 'sess-dual',
      status: 'active',
      platform: 'darwin',
      appName: 'Notes',
      frameDataUrl: 'data:image/jpeg;base64,CU1',
      timestamp: 1_000,
    })
    useLivePreviewPipStore.getState().ingestBrowserActivity('sess-dual', {
      id: 'act-dual',
      sessionId: 'sess-dual',
      tabId: 'wb-dual',
      target: 'workspace',
      kind: 'navigate',
      action: 'navigate',
      humanLabel: 'Open docs',
      url: 'https://example.com',
      title: 'Docs',
      status: 'running',
      timestamp: 1_100,
    })

    // User manually pins Computer Use view; subsequent Browser activities must not steal focus.
    useLivePreviewPipStore.getState().setActiveSource('sess-dual', 'computer')
    expect(useLivePreviewPipStore.getState().bySession['sess-dual']?.activeSource).toBe('computer')

    useLivePreviewPipStore.getState().ingestBrowserActivity('sess-dual', {
      id: 'act-dual-2',
      sessionId: 'sess-dual',
      tabId: 'wb-dual',
      target: 'workspace',
      kind: 'act',
      action: 'click',
      humanLabel: 'Click docs',
      url: 'https://example.com/docs',
      title: 'Docs',
      status: 'running',
      timestamp: 1_400,
    })
    expect(useLivePreviewPipStore.getState().bySession['sess-dual']?.activeSource).toBe('computer')

    // User switches to Browser; 180ms Computer Use frames must not steal focus back.
    useLivePreviewPipStore.getState().setActiveSource('sess-dual', 'browser')
    useLivePreviewPipStore.getState().ingestComputerUseEvent({
      sessionId: 'sess-dual',
      status: 'active',
      platform: 'darwin',
      appName: 'Notes',
      frameDataUrl: 'data:image/jpeg;base64,CU2',
      timestamp: 1_600,
    })
    expect(useLivePreviewPipStore.getState().bySession['sess-dual']?.activeSource).toBe('browser')
  })

  it('samples multiple keyframes from rapid 160ms/180ms streams and captures the final live frame on turn end', () => {
    useLivePreviewPipStore.setState({ enabled: true })

    // Regression: previously replacing previous frame slid previous.timestamp forward
    // on every 160ms Browser PiP frame (< 250ms throttle), collapsing the entire run to 1 frame.
    useLivePreviewPipStore.getState().ingestBrowserActivity('sess-fast', {
      id: 'act-fast',
      sessionId: 'sess-fast',
      tabId: 'wb-fast',
      target: 'workspace',
      kind: 'act',
      action: 'click',
      humanLabel: '浏览订阅额度页面',
      url: 'https://modeldial.com',
      title: 'ModelDial',
      status: 'running',
      timestamp: 1_000,
    })

    for (let i = 0; i < 10; i++) {
      useLivePreviewPipStore.getState().ingestBrowserLiveFrame('sess-fast', {
        tabId: 'wb-fast',
        target: 'workspace',
        dataUrl: `data:image/jpeg;base64,STREAM_${i}`,
        url: 'https://modeldial.com',
        title: 'ModelDial',
        timestamp: 1_000 + i * 160,
      })
    }

    const activeTrack = useLivePreviewPipStore.getState().bySession['sess-fast']?.tracks.browser
    expect(activeTrack?.latestFrame?.dataUrl).toBe('data:image/jpeg;base64,STREAM_9')
    // Timestamps: 1000 (kept), 1160 (skip), 1320 (kept), 1480 (skip), 1640 (kept),
    // 1800 (skip), 1960 (kept), 2120 (skip), 2280 (kept), 2440 (skip) -> 5 keyframes.
    expect(activeTrack?.frames.length).toBeGreaterThanOrEqual(5)

    // Ending the turn appends the final latestFrame (STREAM_9) so replay ends on the exact final state.
    useLivePreviewPipStore.getState().markSessionTurnEnded('sess-fast')
    const endedTrack = useLivePreviewPipStore.getState().bySession['sess-fast']?.tracks.browser
    expect(endedTrack?.status).toBe('ended')
    expect(endedTrack?.frames.at(-1)?.dataUrl).toBe('data:image/jpeg;base64,STREAM_9')
  })

  it('preserves ended replay frames when trailing completed browser activities or out-of-order computer frames arrive', () => {
    useLivePreviewPipStore.setState({ enabled: true })

    useLivePreviewPipStore.getState().ingestBrowserActivity('sess-trail', {
      id: 'act-1',
      sessionId: 'sess-trail',
      tabId: 'wb-1',
      target: 'workspace',
      kind: 'navigate',
      action: 'navigate',
      humanLabel: '打开页面',
      url: 'https://example.com',
      title: 'Example',
      status: 'running',
      screenshotDataUrl: 'data:image/jpeg;base64,B1',
      timestamp: 1_000,
    })
    useLivePreviewPipStore.getState().ingestBrowserLiveFrame('sess-trail', {
      tabId: 'wb-1',
      target: 'workspace',
      dataUrl: 'data:image/jpeg;base64,B2',
      timestamp: 1_500,
    })
    useLivePreviewPipStore.getState().markSessionTurnEnded('sess-trail')

    // Trailing completed activity after message_complete must NOT wipe frames or reopen 'active'.
    useLivePreviewPipStore.getState().ingestBrowserActivity('sess-trail', {
      id: 'act-2',
      sessionId: 'sess-trail',
      tabId: 'wb-1',
      target: 'workspace',
      kind: 'snapshot',
      action: 'snapshot',
      humanLabel: '已读取页面结构',
      url: 'https://example.com',
      title: 'Example',
      status: 'completed',
      screenshotDataUrl: 'data:image/jpeg;base64,B3',
      timestamp: 1_600,
    })
    const browserEnded = useLivePreviewPipStore.getState().bySession['sess-trail']?.tracks.browser
    expect(browserEnded?.status).toBe('ended')
    expect(browserEnded?.frames.map((f) => f.dataUrl)).toEqual([
      'data:image/jpeg;base64,B1',
      'data:image/jpeg;base64,B2',
      'data:image/jpeg;base64,B3',
    ])

    // Out-of-order stale computer frame arriving after ended must also preserve replay mode.
    useLivePreviewPipStore.getState().ingestComputerUseEvent({
      sessionId: 'sess-trail',
      status: 'active',
      platform: 'darwin',
      appName: 'Notes',
      frameDataUrl: 'data:image/jpeg;base64,C1',
      timestamp: 2_000,
    })
    useLivePreviewPipStore.getState().ingestComputerUseEvent({
      sessionId: 'sess-trail',
      status: 'ended',
      platform: 'darwin',
      appName: 'Notes',
      timestamp: 2_500,
    })
    useLivePreviewPipStore.getState().ingestComputerUseEvent({
      sessionId: 'sess-trail',
      status: 'active',
      platform: 'darwin',
      appName: 'Notes',
      frameDataUrl: 'data:image/jpeg;base64,C_STALE',
      timestamp: 2_300,
    })
    const computerEnded = useLivePreviewPipStore.getState().bySession['sess-trail']?.tracks.computer
    expect(computerEnded?.status).toBe('ended')
    expect(computerEnded?.frames.map((f) => f.dataUrl)).toEqual([
      'data:image/jpeg;base64,C1',
      'data:image/jpeg;base64,C_STALE',
    ])
  })

  it('starts a new run for next-turn completed BrowserSnapshot/BrowserInspect activities and prevents post-stop Computer Use frames from wiping replay', () => {
    useLivePreviewPipStore.setState({ enabled: true })

    // Turn 1 ends and user dismisses PiP.
    useLivePreviewPipStore.getState().ingestBrowserActivity('sess-turns', {
      id: 'turn1-nav',
      sessionId: 'sess-turns',
      tabId: 'wb-1',
      target: 'workspace',
      kind: 'navigate',
      action: 'goto',
      humanLabel: '打开首页',
      url: 'https://example.com',
      title: 'Example',
      status: 'running',
      screenshotDataUrl: 'data:image/jpeg;base64,TURN1_F1',
      timestamp: 10_000,
    }, { turnActive: true })
    useLivePreviewPipStore.getState().markSessionTurnEnded('sess-turns')
    useLivePreviewPipStore.getState().dismissSession('sess-turns')

    // Turn 2 starts with a read-only BrowserSnapshot (only emits status: 'completed').
    useLivePreviewPipStore.getState().ingestBrowserActivity('sess-turns', {
      id: 'turn2-snap',
      sessionId: 'sess-turns',
      tabId: 'wb-1',
      target: 'workspace',
      kind: 'snapshot',
      action: 'snapshot',
      humanLabel: '已读取页面结构',
      url: 'https://example.com/quota',
      title: 'Quota',
      status: 'completed',
      screenshotDataUrl: 'data:image/jpeg;base64,TURN2_F1',
      timestamp: 10_050,
    }, { turnActive: true })

    const sessionTurn2 = useLivePreviewPipStore.getState().bySession['sess-turns']
    expect(sessionTurn2?.dismissed).toBe(false)
    expect(sessionTurn2?.tracks.browser?.status).toBe('active')
    expect(sessionTurn2?.tracks.browser?.frames.map((f) => f.dataUrl)).toEqual([
      'data:image/jpeg;base64,TURN2_F1',
    ])

    // Without turnActive option, a BrowserSnapshot past the trailing window also starts a new run.
    useLivePreviewPipStore.getState().markSessionTurnEnded('sess-turns')
    useLivePreviewPipStore.getState().ingestBrowserActivity('sess-turns', {
      id: 'turn3-snap',
      sessionId: 'sess-turns',
      tabId: 'wb-1',
      target: 'workspace',
      kind: 'inspect',
      action: 'console',
      humanLabel: '已检查页面 console',
      url: 'https://example.com/quota',
      title: 'Quota',
      status: 'completed',
      timestamp: 15_000,
    })
    expect(useLivePreviewPipStore.getState().bySession['sess-turns']?.tracks.browser?.status).toBe('active')

    // Computer Use: switching app without bundleId clears stale appBundleId,
    // and late active frames arriving while turnActive: false preserve replay frames.
    useLivePreviewPipStore.getState().ingestComputerUseEvent({
      sessionId: 'sess-turns',
      status: 'active',
      platform: 'darwin',
      appName: 'Notes',
      bundleId: 'com.apple.Notes',
      frameDataUrl: 'data:image/jpeg;base64,CU_1',
      timestamp: 100,
    }, { turnActive: true })
    useLivePreviewPipStore.getState().ingestComputerUseEvent({
      sessionId: 'sess-turns',
      status: 'active',
      platform: 'darwin',
      appName: 'Calculator',
      frameDataUrl: 'data:image/jpeg;base64,CU_2',
      timestamp: 500,
    }, { turnActive: true })
    expect(useLivePreviewPipStore.getState().bySession['sess-turns']?.tracks.computer?.appBundleId).toBeUndefined()

    useLivePreviewPipStore.getState().markSessionTurnEnded('sess-turns')

    // Late active frame arriving after Stop (turnActive: false) must preserve frames and ended status
    // even when its timestamp is later than the previous event's timestamp.
    useLivePreviewPipStore.getState().ingestComputerUseEvent({
      sessionId: 'sess-turns',
      status: 'active',
      platform: 'darwin',
      appName: 'Calculator',
      frameDataUrl: 'data:image/jpeg;base64,CU_LATE',
      timestamp: 900,
    }, { turnActive: false })

    const cuAfterLate = useLivePreviewPipStore.getState().bySession['sess-turns']?.tracks.computer
    expect(cuAfterLate?.status).toBe('ended')
    expect(cuAfterLate?.frames.map((f) => f.dataUrl)).toEqual([
      'data:image/jpeg;base64,CU_1',
      'data:image/jpeg;base64,CU_2',
      'data:image/jpeg;base64,CU_LATE',
    ])
  })
})
