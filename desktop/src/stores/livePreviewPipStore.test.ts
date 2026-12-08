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
})
