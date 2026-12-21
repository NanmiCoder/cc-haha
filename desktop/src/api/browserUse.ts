import { api, getAuthToken, getBaseUrl } from './client'
import { requestRemoteWsTicket } from './websocket'

export type BrowserTargetKind = 'workspace' | 'chrome'

export type BrowserPreferredTarget = 'auto' | BrowserTargetKind

export type BrowserControlState = 'idle' | 'active' | 'takeover'

export type BrowserTakeoverReason =
  | 'captcha'
  | 'login'
  | 'two_factor'
  | 'payment'
  | 'destructive'
  | 'permission'
  | 'user_requested'
  | 'manual'
  | 'other'

export type BrowserActionKind =
  | 'click'
  | 'dblclick'
  | 'fill'
  | 'type'
  | 'press'
  | 'select'
  | 'hover'
  | 'scroll'
  | 'wait'
  | 'dialog'

export type ChromeConnectionMode =
  | 'disconnected'
  | 'live_attach'
  | 'managed'
  | 'awaiting_approval'
  | 'remote_debugging_not_enabled'
  | 'error'

export type DetectedBrowserId =
  | 'chrome'
  | 'chrome-canary'
  | 'edge'
  | 'brave'
  | 'chromium'

export type DetectedBrowserInfo = {
  id: DetectedBrowserId
  name: string
  executablePath: string
  userDataDir: string
  devToolsActivePortPath: string
  hasDevToolsActivePort: boolean
  platform: string
}

export type ChromeConnectionState = {
  mode: ChromeConnectionMode
  browserId?: DetectedBrowserId
  browserName?: string
  browserVersion?: string
  wsEndpoint?: string
  userDataDir?: string
  port?: number
  pid?: number
  pinnedTabIds?: string[]
  detectedBrowsers: DetectedBrowserInfo[]
  error?: string
  guidance?: string
}

export type BrowserTabInfo = {
  tabId: string
  target: BrowserTargetKind
  url: string
  title: string
  active: boolean
  ownerSessionId?: string
  ownerAgentId?: string
  pinned?: boolean
  cdpSessionId?: string
  targetId?: string
  createdAt?: number
}

export type BrowserTakeoverState = {
  takeoverId: string
  tabId: string
  target: BrowserTargetKind
  sessionId?: string
  agentId?: string
  reason: BrowserTakeoverReason
  message: string
  url?: string
  createdAt: number
  status: 'pending' | 'resumed' | 'aborted'
}

export type BrowserUseConfig = {
  enabled: boolean
  preferredTarget: BrowserPreferredTarget
  showCursorOverlay: boolean
  autoOpenWorkspacePanel: boolean
  managedChromeHeadless: boolean
  autoLaunchManagedChrome?: boolean
  blockedLoopbackPorts?: number[]
  chromeBinaryPath?: string
  chromeUserDataDir?: string
  chromeCdpUrl?: string
  consentAcceptedAt?: string
  updatedAt?: string
}

export type BrowserUseStatus = {
  enabled: boolean
  preferredTarget: BrowserPreferredTarget
  activeTarget: BrowserTargetKind | null
  workspaceAvailable: boolean
  chrome: ChromeConnectionState
  controlState: BrowserControlState
  activeTabId?: string
  activeTakeover?: BrowserTakeoverState | null
  tabs: BrowserTabInfo[]
  config: BrowserUseConfig
}

export type BrowserUseActivityKind =
  | 'navigate'
  | 'snapshot'
  | 'act'
  | 'inspect'
  | 'tabs'
  | 'takeover'
  | 'dialog'
  | 'control_state'
  | 'error'

export type BrowserUseActivityEvent = {
  id: string
  timestamp: number
  sessionId?: string
  agentId?: string
  tabId: string
  target: BrowserTargetKind
  kind: BrowserUseActivityKind
  action?: BrowserActionKind | string
  humanLabel: string
  detail?: string
  maskedValue?: string
  url?: string
  title?: string
  status: 'running' | 'completed' | 'paused' | 'failed'
  screenshotDataUrl?: string
  takeover?: BrowserTakeoverState
  error?: string
}

export type ChromeConnectResult = {
  ok: boolean
  chrome: ChromeConnectionState
  status: BrowserUseStatus
  error?: string
}

export type ChromeDisconnectResult = {
  ok: true
  status: BrowserUseStatus
}

export type TakeoverResumeResult = {
  ok: true
  resumed: boolean
  takeover?: BrowserTakeoverState
}

export type TakeoverAbortResult = {
  ok: true
  takeover?: BrowserTakeoverState
}

export const CHROME_CONNECT_TIMEOUT_MS = 45_000

export const browserUseApi = {
  getStatus() {
    return api.get<BrowserUseStatus>('/api/browser-use/status')
  },
  getConfig() {
    return api.get<BrowserUseConfig>('/api/browser-use/config')
  },
  updateConfig(patch: Partial<BrowserUseConfig>) {
    return api.put<BrowserUseConfig>('/api/browser-use/config', patch)
  },
  connectChrome(options?: { browserId?: DetectedBrowserId; timeoutMs?: number }) {
    return api.post<ChromeConnectResult>(
      '/api/browser-use/chrome/connect',
      options ?? {},
      { timeout: CHROME_CONNECT_TIMEOUT_MS },
    )
  },
  launchManagedChrome(options?: { browserId?: DetectedBrowserId; headless?: boolean }) {
    return api.post<ChromeConnectResult>(
      '/api/browser-use/chrome/launch-managed',
      options ?? {},
      { timeout: CHROME_CONNECT_TIMEOUT_MS },
    )
  },
  connectRemoteCdp(cdpUrl?: string) {
    return api.post<ChromeConnectResult>(
      '/api/browser-use/chrome/connect-cdp',
      cdpUrl ? { cdpUrl } : {},
      { timeout: CHROME_CONNECT_TIMEOUT_MS },
    )
  },
  disconnectChrome() {
    return api.post<ChromeDisconnectResult>('/api/browser-use/chrome/disconnect', {})
  },
  requestTakeover(payload: { tabId?: string; sessionId?: string; reason?: string }) {
    return api.post<{ ok: true; takeover: BrowserTakeoverState; sessionId: string; tabId: string }>(
      '/api/browser-use/takeover/request',
      payload,
    )
  },
  resumeTakeover(payload: { sessionId: string; takeoverId?: string; note?: string }) {
    return api.post<TakeoverResumeResult>('/api/browser-use/takeover/resume', payload)
  },
  abortTakeover(payload: { sessionId: string; takeoverId?: string; reason?: string }) {
    return api.post<TakeoverAbortResult>('/api/browser-use/takeover/abort', payload)
  },
  buildLiveViewWsUrl(
    tabId?: string,
    options?: {
      ticket?: string | null
      sessionId?: string | null
      target?: 'workspace' | 'chrome' | null
      mode?: 'live' | 'pip' | null
    },
  ) {
    const base = getBaseUrl().replace(/\/+$/, '')
    const wsBase = base.replace(/^http:/i, 'ws:').replace(/^https:/i, 'wss:')
    const targetTab = encodeURIComponent(tabId?.trim() || 'active')
    const params = new URLSearchParams()
    const ticket = options?.ticket?.trim() || null
    if (ticket) {
      params.set('ticket', ticket)
    } else {
      const token = getAuthToken()
      if (token) params.set('token', token)
    }
    const sessionId = options?.sessionId?.trim() || null
    if (sessionId) {
      params.set('sessionId', sessionId)
    }
    if (options?.target === 'workspace' || options?.target === 'chrome') {
      params.set('target', options.target)
    }
    if (options?.mode === 'pip') {
      params.set('mode', 'pip')
    }
    const qs = params.toString()
    return `${wsBase}/ws/browser-use-live/${targetTab}${qs ? `?${qs}` : ''}`
  },
  async resolveLiveViewWsUrl(
    tabId?: string,
    options?: {
      sessionId?: string | null
      target?: 'workspace' | 'chrome' | null
      mode?: 'live' | 'pip' | null
    },
  ): Promise<string> {
    const ticket = await requestRemoteWsTicket()
    return this.buildLiveViewWsUrl(tabId, {
      ticket,
      ...(options?.sessionId ? { sessionId: options.sessionId } : {}),
      ...(options?.target ? { target: options.target } : {}),
      ...(options?.mode ? { mode: options.mode } : {}),
    })
  },
}
