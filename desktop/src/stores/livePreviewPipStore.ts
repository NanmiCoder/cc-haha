import { create } from 'zustand'
import type {
  BrowserTakeoverState,
  BrowserUseActivityEvent,
} from '@/api/browserUse'
import {
  desktopUiPreferencesApi,
  type DesktopLivePreviewPipPreferences,
} from '@/api/desktopUiPreferences'

export type LivePreviewSource = 'computer' | 'browser'
export type LivePreviewTrackStatus = 'idle' | 'active' | 'takeover' | 'ended'

export type LivePreviewCursor = {
  x: number
  y: number
}

export type RecordedPreviewFrame = {
  dataUrl: string
  timestamp: number
  label?: string
  title?: string
  subtitle?: string
  width?: number
  height?: number
  cursor?: LivePreviewCursor | null
}

export type ComputerUsePreviewPayload = {
  sessionId: string
  status: 'active' | 'ended'
  platform: 'darwin' | 'win32' | 'linux'
  appName?: string
  bundleId?: string
  windowId?: string
  actionLabel?: string
  frameDataUrl?: string
  width?: number
  height?: number
  cursor?: LivePreviewCursor | null
  timestamp: number
}

export type BrowserLivePipFramePayload = {
  tabId: string
  target: 'workspace' | 'chrome'
  dataUrl: string
  url?: string
  title?: string
  width?: number
  height?: number
  controlState?: string
  timestamp?: number
}

export type LivePreviewTrack = {
  source: LivePreviewSource
  status: LivePreviewTrackStatus
  title: string
  subtitle?: string
  actionLabel?: string
  takeoverMessage?: string
  appBundleId?: string
  appWindowId?: string
  browserTabId?: string
  browserTarget?: 'workspace' | 'chrome'
  cursor?: LivePreviewCursor | null
  latestFrame: RecordedPreviewFrame | null
  frames: RecordedPreviewFrame[]
  startedAt: number | null
  endedAt: number | null
  updatedAt: number
  lastEventTimestamp?: number
}

export type SessionPipState = {
  activeSource: LivePreviewSource | null
  userPinnedSource: boolean
  collapsed: boolean
  dismissed: boolean
  tracks: Partial<Record<LivePreviewSource, LivePreviewTrack>>
}

export const MAX_RECORDED_PIP_FRAMES = 60
const MIN_FRAME_RECORD_INTERVAL_MS = 250
const TRAILING_ENDED_EVENT_WINDOW_MS = 2_000
const MAX_CACHED_SESSIONS = 8

let preferenceMutationSeq = 0

function normalizeCursor(cursor: LivePreviewCursor | null | undefined): LivePreviewCursor | null {
  if (!cursor) return null
  if (typeof cursor.x !== 'number' || typeof cursor.y !== 'number') return null
  if (!Number.isFinite(cursor.x) || !Number.isFinite(cursor.y)) return null
  return {
    x: Math.min(1, Math.max(0, cursor.x)),
    y: Math.min(1, Math.max(0, cursor.y)),
  }
}

function formatUrlHost(url: string | undefined): string {
  if (!url || url === 'about:blank') return ''
  try {
    return new URL(url).host || url
  } catch {
    return url
  }
}

function appendRecordedFrame(
  existing: RecordedPreviewFrame[],
  candidate: RecordedPreviewFrame,
  options?: { force?: boolean },
): RecordedPreviewFrame[] {
  const previous = existing[existing.length - 1]
  if (previous) {
    const sameImage = previous.dataUrl === candidate.dataUrl
    const sameLabel = previous.label === candidate.label
    if (sameImage && sameLabel) {
      return existing
    }
    if (sameImage) {
      if (!options?.force && candidate.timestamp - previous.timestamp < MIN_FRAME_RECORD_INTERVAL_MS) {
        return [...existing.slice(0, -1), { ...previous, label: candidate.label ?? previous.label }]
      }
      return existing
    }
    // Keep the last recorded keyframe anchored during rapid 160-180ms live
    // streams instead of replacing it in place (sliding `previous.timestamp`
    // forward on every frame collapsed entire runs down to a single keyframe).
    if (
      !options?.force
      && sameLabel
      && candidate.timestamp - previous.timestamp < MIN_FRAME_RECORD_INTERVAL_MS
    ) {
      return existing
    }
  }
  const next = [...existing, candidate]
  if (next.length > MAX_RECORDED_PIP_FRAMES) {
    return next.slice(next.length - MAX_RECORDED_PIP_FRAMES)
  }
  return next
}

function finalizeRecordedFrames(
  frames: RecordedPreviewFrame[],
  latestFrame: RecordedPreviewFrame | null,
): RecordedPreviewFrame[] {
  if (!latestFrame) return frames
  return appendRecordedFrame(frames, latestFrame, { force: true })
}

function pruneSessions(
  bySession: Record<string, SessionPipState | undefined>,
  keepSessionId: string,
): Record<string, SessionPipState | undefined> {
  const entries = Object.entries(bySession).filter(
    (entry): entry is [string, SessionPipState] => Boolean(entry[1]),
  )
  if (entries.length <= MAX_CACHED_SESSIONS) return bySession

  const scored = entries
    .filter(([id]) => id !== keepSessionId)
    .map(([id, state]) => {
      const tracks = Object.values(state.tracks).filter(Boolean) as LivePreviewTrack[]
      const isActive = tracks.some((track) => track.status === 'active' || track.status === 'takeover')
      const lastUpdated = tracks.reduce((max, track) => Math.max(max, track.updatedAt), 0)
      return { id, isActive, lastUpdated }
    })
    .sort((a, b) => {
      if (a.isActive !== b.isActive) return a.isActive ? 1 : -1
      return a.lastUpdated - b.lastUpdated
    })

  const removeCount = entries.length - MAX_CACHED_SESSIONS
  const removeIds = new Set(scored.slice(0, removeCount).map((item) => item.id))
  const next: Record<string, SessionPipState | undefined> = {}
  for (const [id, state] of entries) {
    if (!removeIds.has(id)) next[id] = state
  }
  return next
}

function createEmptySessionState(): SessionPipState {
  return {
    activeSource: null,
    userPinnedSource: false,
    collapsed: false,
    dismissed: false,
    tracks: {},
  }
}

function resolveNextActiveSource(
  currentSession: SessionPipState,
  incomingSource: LivePreviewSource,
  options: { isNewRun: boolean; forceFocus?: boolean },
): { activeSource: LivePreviewSource; userPinnedSource: boolean } {
  if (options.forceFocus || (options.isNewRun && currentSession.dismissed)) {
    return { activeSource: incomingSource, userPinnedSource: false }
  }
  const currentSource = currentSession.activeSource
  if (!currentSource) {
    return { activeSource: incomingSource, userPinnedSource: false }
  }
  if (currentSession.userPinnedSource) {
    const pinnedTrack = currentSession.tracks[currentSource]
    if (pinnedTrack && pinnedTrack.status !== 'idle') {
      return { activeSource: currentSource, userPinnedSource: true }
    }
  }
  if (options.isNewRun || currentSource === incomingSource) {
    return { activeSource: incomingSource, userPinnedSource: false }
  }
  return { activeSource: currentSource, userPinnedSource: currentSession.userPinnedSource }
}

type LivePreviewPipStore = {
  enabled: boolean
  preferencesLoaded: boolean
  saving: boolean
  bySession: Record<string, SessionPipState | undefined>

  hydratePreferences: (initial?: DesktopLivePreviewPipPreferences | null) => Promise<void>
  setEnabled: (enabled: boolean) => Promise<boolean>
  ingestComputerUseEvent: (
    event: ComputerUsePreviewPayload,
    options?: { turnActive?: boolean },
  ) => void
  ingestBrowserActivity: (
    sessionId: string,
    activity: BrowserUseActivityEvent,
    options?: { turnActive?: boolean },
  ) => void
  ingestBrowserTakeover: (sessionId: string, takeover: BrowserTakeoverState) => void
  ingestBrowserLiveFrame: (sessionId: string, frame: BrowserLivePipFramePayload) => void
  syncBrowserStreamTab: (
    sessionId: string,
    info: { tabId: string; target?: 'workspace' | 'chrome'; url?: string; title?: string },
  ) => void
  markSessionTurnEnded: (sessionId: string) => void
  setActiveSource: (sessionId: string, source: LivePreviewSource) => void
  setCollapsed: (sessionId: string, collapsed: boolean) => void
  dismissSession: (sessionId: string) => void
  clearSession: (sessionId: string) => void
  reset: () => void
}

export const useLivePreviewPipStore = create<LivePreviewPipStore>((set, get) => ({
  enabled: false,
  preferencesLoaded: false,
  saving: false,
  bySession: {},

  hydratePreferences: async (initial) => {
    const seq = preferenceMutationSeq
    if (initial && typeof initial.enabled === 'boolean') {
      set({ enabled: initial.enabled, preferencesLoaded: true })
      return
    }
    try {
      const result = await desktopUiPreferencesApi.getLivePreviewPipPreferences()
      if (seq !== preferenceMutationSeq) return
      const nextEnabled = result.livePreviewPip?.enabled === true
      set((state) => ({
        enabled: nextEnabled,
        preferencesLoaded: true,
        bySession: nextEnabled ? state.bySession : {},
      }))
    } catch {
      if (seq !== preferenceMutationSeq) return
      set({ preferencesLoaded: true })
    }
  },

  setEnabled: async (enabled) => {
    const seq = ++preferenceMutationSeq
    const previous = get().enabled
    const previousBySession = get().bySession
    set((state) => ({
      enabled,
      preferencesLoaded: true,
      saving: true,
      bySession: enabled ? state.bySession : {},
    }))
    try {
      const response = await desktopUiPreferencesApi.updateLivePreviewPipPreferences({ enabled })
      if (seq !== preferenceMutationSeq) return true
      const savedEnabled = response.livePreviewPip?.enabled === true
      set((state) => ({
        enabled: savedEnabled,
        preferencesLoaded: true,
        saving: false,
        bySession: savedEnabled ? state.bySession : {},
      }))
      return true
    } catch {
      if (seq === preferenceMutationSeq) {
        set({ enabled: previous, bySession: previousBySession, saving: false })
      }
      return false
    }
  },

  ingestComputerUseEvent: (event, options) => {
    if (!get().enabled || !event.sessionId) return
    const now = typeof event.timestamp === 'number' && Number.isFinite(event.timestamp)
      ? event.timestamp
      : Date.now()
    set((state) => {
      const currentSession = state.bySession[event.sessionId] ?? createEmptySessionState()
      const previous = currentSession.tracks.computer
      const isTimestampOlder = previous?.lastEventTimestamp !== undefined
        && (options?.turnActive === true
          ? now < previous.lastEventTimestamp
          : now <= previous.lastEventTimestamp)
      const isStaleTrailingActive = event.status === 'active'
        && previous?.status === 'ended'
        && (options?.turnActive === false || isTimestampOlder)
      const isNewRun = event.status === 'active'
        && !isStaleTrailingActive
        && (!previous || previous.status === 'idle' || previous.status === 'ended')
      const baseFrames = isNewRun ? [] : (previous?.frames ?? [])
      const incomingAppName = event.appName?.trim() || ''
      const switchedApp = !isNewRun
        && Boolean(incomingAppName)
        && Boolean(previous?.title)
        && incomingAppName !== previous?.title
      const nextTitle = incomingAppName || (isNewRun ? '' : previous?.title) || ''
      const nextBundleId = event.bundleId?.trim()
        || (isNewRun || switchedApp ? undefined : previous?.appBundleId)
      const nextWindowId = event.windowId?.trim()
        || (isNewRun || switchedApp ? undefined : previous?.appWindowId)
      const nextActionLabel = event.actionLabel?.trim() || (isNewRun ? undefined : previous?.actionLabel)
      const nextCursor = event.cursor !== undefined
        ? normalizeCursor(event.cursor)
        : (isNewRun ? null : previous?.cursor ?? null)
      const nextWidth = typeof event.width === 'number' && Number.isFinite(event.width) && event.width > 0
        ? Math.round(event.width)
        : undefined
      const nextHeight = typeof event.height === 'number' && Number.isFinite(event.height) && event.height > 0
        ? Math.round(event.height)
        : undefined

      let latestFrame = isNewRun ? null : (previous?.latestFrame ?? null)
      let frames = baseFrames
      if (event.frameDataUrl) {
        const frame: RecordedPreviewFrame = {
          dataUrl: event.frameDataUrl,
          timestamp: now,
          label: nextActionLabel,
          title: nextTitle || undefined,
          ...(nextWidth !== undefined ? { width: nextWidth } : {}),
          ...(nextHeight !== undefined ? { height: nextHeight } : {}),
          cursor: nextCursor,
        }
        latestFrame = frame
        frames = appendRecordedFrame(baseFrames, frame, { force: isStaleTrailingActive })
      }
      const nextStatus: LivePreviewTrackStatus =
        event.status === 'ended' || isStaleTrailingActive ? 'ended' : 'active'
      if (nextStatus === 'ended') {
        frames = finalizeRecordedFrames(frames, latestFrame)
      }

      const nextTrack: LivePreviewTrack = {
        source: 'computer',
        status: nextStatus,
        title: nextTitle,
        subtitle: nextActionLabel,
        actionLabel: nextActionLabel,
        appBundleId: nextBundleId,
        appWindowId: nextWindowId,
        cursor: nextStatus === 'ended' ? null : nextCursor,
        latestFrame,
        frames,
        startedAt: isNewRun ? now : (previous?.startedAt ?? now),
        endedAt: nextStatus === 'ended' ? (isStaleTrailingActive ? (previous?.endedAt ?? now) : now) : null,
        updatedAt: now,
        lastEventTimestamp: Math.max(now, isNewRun ? now : (previous?.lastEventTimestamp ?? now)),
      }

      const sourceSelection = nextStatus === 'active'
        ? resolveNextActiveSource(currentSession, 'computer', { isNewRun })
        : {
            activeSource: currentSession.activeSource ?? 'computer',
            userPinnedSource: currentSession.userPinnedSource,
          }

      const nextSession: SessionPipState = {
        ...currentSession,
        activeSource: sourceSelection.activeSource,
        userPinnedSource: sourceSelection.userPinnedSource,
        dismissed: isNewRun ? false : currentSession.dismissed,
        tracks: {
          ...currentSession.tracks,
          computer: nextTrack,
        },
      }

      return {
        bySession: pruneSessions(
          { ...state.bySession, [event.sessionId]: nextSession },
          event.sessionId,
        ),
      }
    })
  },

  ingestBrowserActivity: (sessionId, activity, options) => {
    if (!get().enabled) return
    const targetSessionId = activity.sessionId || sessionId
    if (!targetSessionId) return
    const now = typeof activity.timestamp === 'number' && Number.isFinite(activity.timestamp)
      ? activity.timestamp
      : Date.now()
    set((state) => {
      const currentSession = state.bySession[targetSessionId] ?? createEmptySessionState()
      const previous = currentSession.tracks.browser
      const endedAnchor = previous?.lastEventTimestamp
      const withinTrailingWindow = endedAnchor !== undefined
        && now <= endedAnchor + TRAILING_ENDED_EVENT_WINDOW_MS
      const isTrailingEndedActivity = previous?.status === 'ended'
        && activity.takeover?.status !== 'pending'
        && activity.status !== 'running'
        && (
          options?.turnActive === false
          || (options?.turnActive === undefined && withinTrailingWindow)
        )
      const nextStatus: LivePreviewTrackStatus = activity.takeover?.status === 'pending'
        ? 'takeover'
        : isTrailingEndedActivity
          ? 'ended'
          : 'active'
      const isNewRun = !isTrailingEndedActivity
        && (!previous || previous.status === 'idle' || previous.status === 'ended')
      const baseFrames = isNewRun ? [] : (previous?.frames ?? [])
      const nextTitle = activity.title?.trim()
        || formatUrlHost(activity.url)
        || (isNewRun ? '' : previous?.title)
        || ''
      const nextActionLabel = activity.humanLabel?.trim() || activity.action || previous?.actionLabel

      let latestFrame = isNewRun ? null : (previous?.latestFrame ?? null)
      let frames = baseFrames
      if (activity.screenshotDataUrl) {
        const frame: RecordedPreviewFrame = {
          dataUrl: activity.screenshotDataUrl,
          timestamp: now,
          label: nextActionLabel,
          title: nextTitle || undefined,
          subtitle: activity.url,
        }
        latestFrame = frame
        frames = appendRecordedFrame(baseFrames, frame, { force: isTrailingEndedActivity })
      }

      const nextTrack: LivePreviewTrack = {
        source: 'browser',
        status: nextStatus,
        title: nextTitle,
        subtitle: activity.url || (isNewRun ? undefined : previous?.subtitle),
        actionLabel: nextActionLabel,
        takeoverMessage: activity.takeover?.status === 'pending'
          ? activity.takeover.message
          : undefined,
        browserTabId: activity.tabId || (isNewRun ? undefined : previous?.browserTabId),
        browserTarget: activity.target || (isNewRun ? undefined : previous?.browserTarget),
        latestFrame,
        frames,
        startedAt: isNewRun ? now : (previous?.startedAt ?? now),
        endedAt: nextStatus === 'ended' ? (previous?.endedAt ?? now) : null,
        updatedAt: now,
        lastEventTimestamp: Math.max(now, isNewRun ? now : (previous?.lastEventTimestamp ?? now)),
      }

      const sourceSelection = isTrailingEndedActivity
        ? {
            activeSource: currentSession.activeSource ?? 'browser',
            userPinnedSource: currentSession.userPinnedSource,
          }
        : resolveNextActiveSource(currentSession, 'browser', {
            isNewRun,
            forceFocus: nextStatus === 'takeover',
          })

      const nextSession: SessionPipState = {
        ...currentSession,
        activeSource: sourceSelection.activeSource,
        userPinnedSource: sourceSelection.userPinnedSource,
        dismissed: isNewRun ? false : currentSession.dismissed,
        tracks: {
          ...currentSession.tracks,
          browser: nextTrack,
        },
      }

      return {
        bySession: pruneSessions(
          { ...state.bySession, [targetSessionId]: nextSession },
          targetSessionId,
        ),
      }
    })
  },

  ingestBrowserTakeover: (sessionId, takeover) => {
    if (!get().enabled) return
    const targetSessionId = takeover.sessionId || sessionId
    if (!targetSessionId) return
    const now = Date.now()
    set((state) => {
      const currentSession = state.bySession[targetSessionId] ?? createEmptySessionState()
      const previous = currentSession.tracks.browser
      const isPending = takeover.status === 'pending'
      const isResumed = takeover.status === 'resumed'
      if (!previous && !isPending) return state

      const nextStatus: LivePreviewTrackStatus = isPending
        ? 'takeover'
        : isResumed
          ? (previous?.status === 'takeover' ? 'active' : (previous?.status ?? 'active'))
          : 'ended'

      const nextTrack: LivePreviewTrack = {
        source: 'browser',
        status: nextStatus,
        title: previous?.title || formatUrlHost(takeover.url) || '',
        subtitle: takeover.url || previous?.subtitle,
        actionLabel: isPending ? takeover.message : previous?.actionLabel,
        takeoverMessage: isPending ? takeover.message : undefined,
        browserTabId: takeover.tabId || previous?.browserTabId,
        browserTarget: takeover.target || previous?.browserTarget,
        latestFrame: previous?.latestFrame ?? null,
        frames: nextStatus === 'ended'
          ? finalizeRecordedFrames(previous?.frames ?? [], previous?.latestFrame ?? null)
          : (previous?.frames ?? []),
        startedAt: previous?.startedAt ?? now,
        endedAt: nextStatus === 'ended' ? now : (isResumed ? null : (previous?.endedAt ?? null)),
        updatedAt: now,
        lastEventTimestamp: previous?.lastEventTimestamp,
      }

      const sourceSelection = isPending
        ? { activeSource: 'browser' as const, userPinnedSource: false }
        : {
            activeSource: currentSession.activeSource ?? 'browser',
            userPinnedSource: currentSession.userPinnedSource,
          }

      return {
        bySession: pruneSessions(
          {
            ...state.bySession,
            [targetSessionId]: {
              ...currentSession,
              activeSource: sourceSelection.activeSource,
              userPinnedSource: sourceSelection.userPinnedSource,
              dismissed: isPending ? false : currentSession.dismissed,
              tracks: {
                ...currentSession.tracks,
                browser: nextTrack,
              },
            },
          },
          targetSessionId,
        ),
      }
    })
  },

  ingestBrowserLiveFrame: (sessionId, payload) => {
    if (!get().enabled || !sessionId || !payload.dataUrl) return
    const now = payload.timestamp ?? Date.now()
    set((state) => {
      const currentSession = state.bySession[sessionId]
      const previous = currentSession?.tracks.browser
      if (!currentSession || !previous) return state
      if (previous.status === 'ended' || previous.status === 'idle') return state

      const nextTitle = payload.title?.trim() || formatUrlHost(payload.url) || previous.title
      const nextWidth = typeof payload.width === 'number' && Number.isFinite(payload.width) && payload.width > 0
        ? Math.round(payload.width)
        : undefined
      const nextHeight = typeof payload.height === 'number' && Number.isFinite(payload.height) && payload.height > 0
        ? Math.round(payload.height)
        : undefined
      const frame: RecordedPreviewFrame = {
        dataUrl: payload.dataUrl,
        timestamp: now,
        label: previous.actionLabel,
        title: nextTitle || undefined,
        subtitle: payload.url || previous.subtitle,
        ...(nextWidth !== undefined ? { width: nextWidth } : {}),
        ...(nextHeight !== undefined ? { height: nextHeight } : {}),
      }

      const nextTrack: LivePreviewTrack = {
        ...previous,
        title: nextTitle,
        subtitle: payload.url || previous.subtitle,
        browserTabId: payload.tabId || previous.browserTabId,
        browserTarget: payload.target || previous.browserTarget,
        latestFrame: frame,
        frames: appendRecordedFrame(previous.frames, frame),
        updatedAt: now,
      }

      return {
        bySession: {
          ...state.bySession,
          [sessionId]: {
            ...currentSession,
            tracks: {
              ...currentSession.tracks,
              browser: nextTrack,
            },
          },
        },
      }
    })
  },

  syncBrowserStreamTab: (sessionId, info) => {
    if (!get().enabled || !sessionId || !info.tabId) return
    set((state) => {
      const currentSession = state.bySession[sessionId]
      const previous = currentSession?.tracks.browser
      if (!currentSession || !previous) return state
      const nextTitle = info.title?.trim() || formatUrlHost(info.url) || previous.title
      const nextSubtitle = info.url || previous.subtitle
      const nextTarget = info.target || previous.browserTarget
      if (
        previous.browserTabId === info.tabId
        && previous.title === nextTitle
        && previous.subtitle === nextSubtitle
        && previous.browserTarget === nextTarget
      ) {
        return state
      }
      return {
        bySession: {
          ...state.bySession,
          [sessionId]: {
            ...currentSession,
            tracks: {
              ...currentSession.tracks,
              browser: {
                ...previous,
                browserTabId: info.tabId,
                browserTarget: nextTarget,
                title: nextTitle,
                subtitle: nextSubtitle,
                updatedAt: Date.now(),
              },
            },
          },
        },
      }
    })
  },

  markSessionTurnEnded: (sessionId) => {
    if (!sessionId) return
    const now = Date.now()
    set((state) => {
      const currentSession = state.bySession[sessionId]
      if (!currentSession) return state
      let changed = false
      const nextTracks: Partial<Record<LivePreviewSource, LivePreviewTrack>> = {
        ...currentSession.tracks,
      }
      for (const source of ['computer', 'browser'] as const) {
        const track = nextTracks[source]
        if (track && track.status === 'active') {
          changed = true
          nextTracks[source] = {
            ...track,
            status: 'ended',
            cursor: null,
            frames: finalizeRecordedFrames(track.frames, track.latestFrame),
            endedAt: now,
            updatedAt: now,
          }
        }
      }
      if (!changed) return state
      return {
        bySession: {
          ...state.bySession,
          [sessionId]: {
            ...currentSession,
            tracks: nextTracks,
          },
        },
      }
    })
  },

  setActiveSource: (sessionId, source) => {
    set((state) => {
      const currentSession = state.bySession[sessionId]
      if (!currentSession || (currentSession.activeSource === source && currentSession.userPinnedSource)) {
        return state
      }
      return {
        bySession: {
          ...state.bySession,
          [sessionId]: {
            ...currentSession,
            activeSource: source,
            userPinnedSource: true,
          },
        },
      }
    })
  },

  setCollapsed: (sessionId, collapsed) => {
    set((state) => {
      const currentSession = state.bySession[sessionId]
      if (!currentSession || currentSession.collapsed === collapsed) return state
      return {
        bySession: {
          ...state.bySession,
          [sessionId]: {
            ...currentSession,
            collapsed,
          },
        },
      }
    })
  },

  dismissSession: (sessionId) => {
    set((state) => {
      const currentSession = state.bySession[sessionId]
      if (!currentSession || currentSession.dismissed) return state
      return {
        bySession: {
          ...state.bySession,
          [sessionId]: {
            ...currentSession,
            dismissed: true,
          },
        },
      }
    })
  },

  clearSession: (sessionId) => {
    set((state) => {
      if (!(sessionId in state.bySession)) return state
      const { [sessionId]: _removed, ...rest } = state.bySession
      return { bySession: rest }
    })
  },

  reset: () => {
    preferenceMutationSeq = 0
    set({
      enabled: false,
      preferencesLoaded: false,
      saving: false,
      bySession: {},
    })
  },
}))
