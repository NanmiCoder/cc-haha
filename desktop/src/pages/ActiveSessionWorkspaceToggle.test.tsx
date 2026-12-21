import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import '@testing-library/jest-dom'

vi.mock('../components/agentTeams/AgentTeamsPlanCard', () => ({
  AgentTeamsPlanCard: ({ sessionId }: { sessionId: string }) => <div data-testid="durable-team-plan" data-session-id={sessionId} />,
}))

vi.mock('@/lib/workspace/openSideChat', () => ({
  openSideChat: vi.fn(async () => 'tab-side'),
}))

vi.mock('../components/chat/MessageList', () => ({
  MessageList: ({ compact, sessionId }: { compact?: boolean; sessionId?: string }) => (
    <div data-testid="message-list" data-compact={compact ? 'true' : 'false'} data-session-id={sessionId} />
  ),
}))

vi.mock('../components/trajectory/TrajectoryView', () => ({
  default: ({ sessionId }: { sessionId: string }) => <div data-testid="trajectory-view" data-session-id={sessionId} />,
}))

vi.mock('../components/chat/ChatInput', () => ({
  ChatInput: ({ sessionId }: { sessionId?: string }) => <div data-testid="chat-input" data-session-id={sessionId} />,
}))

vi.mock('./TerminalSettings', () => ({
  TerminalSettings: ({ testId }: { testId: string }) => <div data-testid={testId} />,
}))

vi.mock('../api/sessions', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../api/sessions')>()
  return {
    ...actual,
    sessionsApi: {
      ...actual.sessionsApi,
      getGitInfo: vi.fn(async () => ({
        branch: 'main',
        repoName: 'project',
        workDir: '/workspace/project',
        changedFiles: 0,
        worktree: null,
      })),
    },
  }
})

vi.mock('../api/teams', () => ({
  teamsApi: {
    getMemberTranscript: vi.fn(async () => ({ messages: [] })),
    get: vi.fn(),
    list: vi.fn(),
    getWorkbenchForSession: vi.fn(async () => {
      throw new Error('not a team session')
    }),
    getWorkbench: vi.fn(),
    sendMemberMessage: vi.fn(),
  },
}))

import { ActiveSession } from './ActiveSession'
import { TabBar } from '../components/layout/TabBar'
import { WorkspaceHeaderProvider } from '../components/layout/WorkspaceHeaderContext'
import { useMobileShellLayout } from '../components/mobile/mobileShellLayout'
import { useMobileViewport } from '../hooks/useMobileViewport'
import { TOUCH_H5_ATTRIBUTE, initializeTouchH5 } from '../lib/touchH5'
import { createDefaultSessionState, useChatStore } from '../stores/chatStore'
import { useSessionStore } from '../stores/sessionStore'
import { useSettingsStore } from '../stores/settingsStore'
import { useTabStore } from '../stores/tabStore'
import { useTeamStore } from '../stores/teamStore'
import { useUIStore } from '../stores/uiStore'
import { useWorkspaceStore } from '../stores/workspaceStore'

const WINDOWS_EDGE_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 Edg/131.0.0.0'

const originalDescriptors: Array<{ target: object; key: string; descriptor: PropertyDescriptor | undefined }> = []

function defineMocked(target: object, key: string, value: unknown) {
  originalDescriptors.push({ target, key, descriptor: Object.getOwnPropertyDescriptor(target, key) })
  Object.defineProperty(target, key, { value, configurable: true, writable: true })
}

function mockBrowserEnvironment({
  coarsePointer = false,
  finePointer = false,
  narrow = false,
  maxTouchPoints = 0,
  userAgent = WINDOWS_EDGE_UA,
  platform = 'Win32',
}: {
  coarsePointer?: boolean
  finePointer?: boolean
  narrow?: boolean
  maxTouchPoints?: number
  userAgent?: string
  platform?: string
}) {
  let isNarrow = narrow
  const narrowListeners = new Set<(event: MediaQueryListEvent) => void>()
  defineMocked(window, 'desktopHost', undefined)
  defineMocked(window, 'matchMedia', (query: string) => {
    const isNarrowQuery = query === '(max-width: 767px)'
    return {
      get matches() {
        return query === '(pointer: coarse)' ? coarsePointer
          : query === '(pointer: fine)' ? finePointer
            : isNarrowQuery ? isNarrow
              : false
      },
      media: query,
      onchange: null,
      addEventListener: vi.fn((type: string, listener: (event: MediaQueryListEvent) => void) => {
        if (isNarrowQuery && type === 'change') narrowListeners.add(listener)
      }),
      removeEventListener: vi.fn((type: string, listener: (event: MediaQueryListEvent) => void) => {
        if (isNarrowQuery && type === 'change') narrowListeners.delete(listener)
      }),
      addListener: vi.fn(),
      removeListener: vi.fn(),
      dispatchEvent: vi.fn(),
    }
  })
  defineMocked(navigator, 'maxTouchPoints', maxTouchPoints)
  defineMocked(navigator, 'userAgent', userAgent)
  defineMocked(navigator, 'platform', platform)
  return {
    setNarrow(next: boolean) {
      isNarrow = next
      const event = { matches: next, media: '(max-width: 767px)' } as MediaQueryListEvent
      narrowListeners.forEach((listener) => listener(event))
    },
  }
}

function ShellAlignmentProbe() {
  const shellLayout = useMobileShellLayout(false)
  const mobileViewport = useMobileViewport()
  return (
    <div
      data-testid="shell-alignment-probe"
      data-shell-layout={shellLayout}
      data-mobile-viewport={mobileViewport ? 'true' : 'false'}
    />
  )
}

function seedActiveSession(sessionId: string) {
  useSettingsStore.setState({ locale: 'en' })
  useTabStore.setState({
    activeTabId: sessionId,
    tabs: [{ sessionId, title: 'Touch Laptop Session', type: 'session', status: 'idle' }],
  })
  useSessionStore.setState({
    activeSessionId: sessionId,
    isLoading: false,
    error: null,
    sessions: [{
      id: sessionId,
      title: 'Touch Laptop Session',
      createdAt: '2026-12-08T05:00:00.000Z',
      modifiedAt: '2026-12-08T05:00:00.000Z',
      messageCount: 1,
      projectPath: '/workspace/project',
      workDir: '/workspace/project',
      workDirExists: true,
    }],
  })
  useChatStore.setState({
    sessions: {
      [sessionId]: {
        ...createDefaultSessionState(),
        connectionState: 'connected',
        historyStatus: 'ready',
        historyHydrated: true,
        messages: [{ id: 'm1', type: 'user_text', content: 'hello', timestamp: 1 }],
      },
    },
  })
}

beforeEach(() => {
  document.documentElement.removeAttribute(TOUCH_H5_ATTRIBUTE)
  defineMocked(Element.prototype, 'scrollIntoView', vi.fn())
  vi.stubGlobal('ResizeObserver', class ResizeObserver {
    observe() {}
    unobserve() {}
    disconnect() {}
  })
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  while (originalDescriptors.length > 0) {
    const { target, key, descriptor } = originalDescriptors.pop()!
    if (descriptor) {
      Object.defineProperty(target, key, descriptor)
    } else {
      delete (target as Record<string, unknown>)[key]
    }
  }
  document.documentElement.removeAttribute(TOUCH_H5_ATTRIBUTE)
  useTabStore.setState({ tabs: [], activeTabId: null })
  useSessionStore.setState({ sessions: [], activeSessionId: null, isLoading: false, error: null })
  useChatStore.setState({ sessions: {} })
  useSettingsStore.setState({ locale: 'en' })
  useTeamStore.getState().stopMemberPolling()
  useTeamStore.setState(useTeamStore.getInitialState(), true)
  useWorkspaceStore.setState(useWorkspaceStore.getInitialState(), true)
  useUIStore.setState({ sidebarPosition: 'left' })
})

describe('remote browser workspace toggle on touch-screen laptops (#2145)', () => {
  it('opens the workspace panel when clicking Show Workspace on a wide fine-pointer touch laptop', () => {
    // Regression anchor (#2145): Windows 11 Edge on a touch-screen laptop has
    // maxTouchPoints > 0 while primary pointer is mouse ((pointer: fine) === true,
    // (pointer: coarse) === false) on a wide viewport. Previously initializeTouchH5
    // set data-touch-h5 anyway, causing ActiveSession's isMobileLayout to suppress
    // workbench-panel even though AppShell rendered the desktop TabBar toggle.
    mockBrowserEnvironment({
      coarsePointer: false,
      finePointer: true,
      narrow: false,
      maxTouchPoints: 30,
    })
    const markedTouchH5 = initializeTouchH5(window)

    const sessionId = 'remote-touch-laptop-session'
    seedActiveSession(sessionId)

    render(
      <WorkspaceHeaderProvider>
        <ShellAlignmentProbe />
        <TabBar />
        <ActiveSession sessionId={sessionId} />
      </WorkspaceHeaderProvider>,
    )

    expect(screen.getByTestId('shell-alignment-probe')).toHaveAttribute('data-shell-layout', 'desktop')
    expect(screen.queryByTestId('workbench-panel')).not.toBeInTheDocument()

    const toggleButton = screen.getByTestId('workspace-toggle-side')
    fireEvent.click(toggleButton)

    expect(toggleButton).toHaveAttribute('aria-pressed', 'true')
    expect(screen.getByTestId('workbench-panel')).toBeInTheDocument()
    expect(screen.getByTestId('workbench-panel')).toHaveAttribute('data-workspace-layout', 'split')
    expect(markedTouchH5).toBe(false)
    expect(document.documentElement.hasAttribute(TOUCH_H5_ATTRIBUTE)).toBe(false)
    expect(screen.getByTestId('shell-alignment-probe')).toHaveAttribute('data-mobile-viewport', 'false')

    fireEvent.click(screen.getByTestId('workspace-toggle-fullscreen'))
    expect(screen.getByTestId('workbench-panel')).toHaveAttribute('data-workspace-layout', 'full')

    fireEvent.click(toggleButton)
    expect(screen.queryByTestId('workbench-panel')).not.toBeInTheDocument()

    const bottomToggle = screen.getByTestId('workspace-toggle-bottom')
    fireEvent.click(bottomToggle)
    expect(bottomToggle).toHaveAttribute('aria-pressed', 'true')
    expect(screen.getByTestId('workspace-surface-bottom')).toBeInTheDocument()
  })

  it('keeps shell layout and mobile viewport aligned when legacy touch fallback activates on a wide browser', () => {
    // When matchMedia supports neither (pointer: coarse) nor (pointer: fine),
    // maxTouchPoints > 0 still activates touch-H5. Shell layout must agree so
    // AppShell does not mount the desktop TabBar over a mobile ActiveSession.
    mockBrowserEnvironment({
      coarsePointer: false,
      finePointer: false,
      narrow: false,
      maxTouchPoints: 5,
    })
    expect(initializeTouchH5(window)).toBe(true)
    expect(document.documentElement.hasAttribute(TOUCH_H5_ATTRIBUTE)).toBe(true)

    render(<ShellAlignmentProbe />)

    expect(screen.getByTestId('shell-alignment-probe')).toHaveAttribute('data-shell-layout', 'tablet')
    expect(screen.getByTestId('shell-alignment-probe')).toHaveAttribute('data-mobile-viewport', 'true')
  })

  it('keeps coarse-pointer tablets on touch-H5 and tablet shell layout', () => {
    mockBrowserEnvironment({
      coarsePointer: true,
      finePointer: false,
      narrow: false,
      maxTouchPoints: 5,
      userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15',
      platform: 'MacIntel',
    })
    expect(initializeTouchH5(window)).toBe(true)
    expect(document.documentElement.hasAttribute(TOUCH_H5_ATTRIBUTE)).toBe(true)

    render(<ShellAlignmentProbe />)

    expect(screen.getByTestId('shell-alignment-probe')).toHaveAttribute('data-shell-layout', 'tablet')
    expect(screen.getByTestId('shell-alignment-probe')).toHaveAttribute('data-mobile-viewport', 'true')
  })

  it('transitions cleanly when a fine-pointer touch laptop window resizes below and back above 768px', () => {
    const env = mockBrowserEnvironment({
      coarsePointer: false,
      finePointer: true,
      narrow: false,
      maxTouchPoints: 30,
    })
    expect(initializeTouchH5(window)).toBe(false)

    const sessionId = 'remote-touch-laptop-resize'
    seedActiveSession(sessionId)

    render(
      <WorkspaceHeaderProvider>
        <ShellAlignmentProbe />
        <TabBar />
        <ActiveSession sessionId={sessionId} />
      </WorkspaceHeaderProvider>,
    )

    fireEvent.click(screen.getByTestId('workspace-toggle-side'))
    expect(screen.getByTestId('workbench-panel')).toBeInTheDocument()

    act(() => env.setNarrow(true))
    expect(screen.getByTestId('shell-alignment-probe')).toHaveAttribute('data-shell-layout', 'phone')
    expect(screen.getByTestId('shell-alignment-probe')).toHaveAttribute('data-mobile-viewport', 'true')
    expect(screen.queryByTestId('workbench-panel')).not.toBeInTheDocument()

    act(() => env.setNarrow(false))
    expect(screen.getByTestId('shell-alignment-probe')).toHaveAttribute('data-shell-layout', 'desktop')
    expect(screen.getByTestId('shell-alignment-probe')).toHaveAttribute('data-mobile-viewport', 'false')
    expect(screen.getByTestId('workbench-panel')).toBeInTheDocument()
  })
})
