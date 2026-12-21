import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import '@testing-library/jest-dom'

const viewportMocks = vi.hoisted(() => ({
  isMobile: false,
}))

vi.mock('../../hooks/useMobileViewport', () => ({
  useMobileViewport: () => viewportMocks.isMobile,
}))

vi.mock('../../lib/desktopRuntime', () => ({
  isTauriRuntime: () => false,
  isDesktopRuntime: () => false,
}))

vi.mock('../../i18n', () => ({
  useTranslation: () => (key: string, params?: Record<string, string | number>) => {
    const table: Record<string, string> = {
      'permMode.askPermissions': 'Ask permissions',
      'permMode.askPermDesc': 'Ask before changing files or running commands',
      'permMode.autoAccept': 'Auto accept edits',
      'permMode.autoAcceptDesc': 'Automatically accept edit operations',
      'permMode.autoMode': 'Auto mode',
      'permMode.autoModeDesc': 'Automatically review tool calls before running them',
      'permMode.planMode': 'Plan mode',
      'permMode.planModeDesc': 'Plan before executing',
      'permMode.bypass': 'Bypass permissions',
      'permMode.bypassDesc': 'Run without permission prompts',
      'permMode.executionPermissions': 'Execution Permissions',
      'permMode.label.default': 'Ask permissions',
      'permMode.label.acceptEdits': 'Auto accept edits',
      'permMode.label.auto': 'Auto mode',
      'permMode.label.plan': 'Plan mode',
      'permMode.label.bypassPermissions': 'Bypass permissions',
      'permMode.label.dontAsk': 'Bypass permissions',
      'permMode.enableBypassTitle': 'Enable bypass mode',
      'permMode.enableBypassSubtitle': 'This is risky',
      'permMode.enableBypassBody': 'Bypass permissions for this workspace.',
      'permMode.permReadWrite': 'Read and write files',
      'permMode.permShell': 'Run shell commands',
      'permMode.permPackages': 'Install packages',
      'permMode.enableBypassBtn': 'Enable bypass',
      'permMode.enableAutoTitle': 'Enable Auto mode?',
      'permMode.enableAutoBody': 'Auto mode reduces prompts but does not guarantee safety.',
      'permMode.enableAutoDetail': 'Claude reviews tool calls and blocks actions it considers risky.',
      'permMode.enableAutoBtn': 'Enable Auto mode',
      'permMode.badge.optIn': 'Opt-in required',
      'permMode.badge.risky': 'High risk',
      'permMode.badge.pending': 'Next turn',
      'permMode.switchingTo': 'Switching to {mode}…',
      'permMode.pendingAfterTurn': 'Will switch to {mode} after this turn',
      'permMode.antigravity.default': 'Default',
      'permMode.antigravity.defaultDesc': 'Ask before edits and commands, per your Antigravity permission settings',
      'permMode.antigravity.acceptEdits': 'Accept edits',
      'permMode.antigravity.acceptEditsDesc': 'Approve file edits in the workspace without asking',
      'permMode.antigravity.auto': 'Auto',
      'permMode.antigravity.autoDesc': 'Approve edits and safe commands; ask before irreversible actions',
      'permMode.antigravity.plan': 'Plan',
      'permMode.antigravity.planDesc': 'Plan carefully before executing a task without editing files',
      'permMode.antigravity.bypass': 'Turbo (Bypass all)',
      'permMode.antigravity.bypassDesc': 'Run all edits and commands without restrictions (auto-approved per session)',
      'permMode.antigravity.enableBypassBody': 'Antigravity will have unrestricted access to execute shell commands and modify files within:',
      'permMode.antigravity.label.bypassPermissions': 'Turbo',
      'common.cancel': 'Cancel',
      'tabs.close': 'Close',
    }
    let text = table[key] ?? key
    if (params) {
      for (const [k, v] of Object.entries(params)) {
        text = text.replace(new RegExp(`\\{${k}\\}`, 'g'), String(v))
      }
    }
    return text
  },
}))

import { createRef } from 'react'
import { PermissionModeSelector, type PermissionModeSelectorHandle } from './PermissionModeSelector'
import { useChatStore, type PerSessionState } from '../../stores/chatStore'
import { useSettingsStore } from '../../stores/settingsStore'
import { useSessionStore } from '../../stores/sessionStore'
import { useTabStore } from '../../stores/tabStore'
import { useUIStore } from '../../stores/uiStore'

const initialSetSessionPermissionMode = useChatStore.getState().setSessionPermissionMode
const initialAcceptAutoModeOptIn = useSettingsStore.getState().acceptAutoModeOptIn

function makeChatSession(chatState: PerSessionState['chatState']): PerSessionState {
  return {
    messages: [],
    chatState,
    connectionState: 'connected',
    streamingText: '',
    streamingToolInput: '',
    activeToolUseId: null,
    activeToolName: null,
    activeThinkingId: null,
    pendingPermission: null,
    pendingComputerUsePermission: null,
    tokenUsage: { input_tokens: 0, output_tokens: 0 },
    streamingResponseChars: 0,
    elapsedSeconds: 0,
    statusVerb: '',
    slashCommands: [],
    agentTaskNotifications: {},
    elapsedTimer: null,
  }
}

describe('PermissionModeSelector', () => {
  beforeEach(() => {
    viewportMocks.isMobile = false
    useSettingsStore.setState({
      permissionMode: 'default',
      autoModeOptInAccepted: false,
      acceptAutoModeOptIn: initialAcceptAutoModeOptIn,
    })
    useChatStore.setState({
      sessions: {},
      setSessionPermissionMode: initialSetSessionPermissionMode,
    })
    useSessionStore.setState({ sessions: [], activeSessionId: null })
    useTabStore.setState({ activeTabId: null, tabs: [] })
    useUIStore.setState({ toasts: [] })
  })

  it('hides plan for lean drafts while preserving other permission options', () => {
    render(<PermissionModeSelector lean value="default" onChange={vi.fn()} />)
    fireEvent.click(screen.getByRole('button', { name: 'Ask permissions' }))
    expect(screen.queryByRole('menuitem', { name: /Plan mode/ })).not.toBeInTheDocument()
    expect(screen.getByRole('menuitem', { name: /Auto accept edits/ })).toBeInTheDocument()
  })

  it('explicit child scope ignores a busy selected parent and updates only the child', () => {
    const update = vi.fn()
    useTabStore.setState({ activeTabId: 'parent' })
    useChatStore.setState({ sessions: { parent: makeChatSession('streaming'), child: { ...makeChatSession('idle'), permissionMode: 'default' } }, setSessionPermissionMode: update })
    render(<PermissionModeSelector sessionId="child" workDir="/child" />)
    fireEvent.click(screen.getByRole('button', { name: 'Ask permissions' }))
    fireEvent.click(screen.getByRole('menuitem', { name: /Auto accept edits/ }))
    expect(update).toHaveBeenCalledWith('child', 'acceptEdits')
    expect(update).toHaveBeenCalledTimes(1)
    act(() => useChatStore.setState({ sessions: { child: { ...makeChatSession('idle'), permissionMode: 'acceptEdits' } } }))
    expect(screen.getByRole('button', { name: 'Auto accept edits' })).toBeInTheDocument()
  })

  it('updates the active session without writing the global default mode', () => {
    const setGlobalPermissionMode = vi.fn()
    const setSessionPermissionMode = vi.fn()
    useSettingsStore.setState({
      permissionMode: 'default',
      setPermissionMode: setGlobalPermissionMode,
    })
    useChatStore.setState({
      setSessionPermissionMode,
    } as Partial<ReturnType<typeof useChatStore.getState>>)
    useSessionStore.setState({
      activeSessionId: 'current-tab',
      sessions: [
        {
          id: 'current-tab',
          title: 'Current',
          createdAt: '2026-05-24T00:00:00.000Z',
          modifiedAt: '2026-05-24T00:00:00.000Z',
          messageCount: 1,
          projectPath: '/repo',
          projectRoot: '/repo',
          workDir: '/repo',
          workDirExists: true,
          permissionMode: 'default',
        },
      ],
    })
    useTabStore.setState({
      activeTabId: 'current-tab',
      tabs: [{ sessionId: 'current-tab', title: 'Current', type: 'session', status: 'idle' }],
    })

    render(<PermissionModeSelector />)

    fireEvent.click(screen.getByRole('button', { name: 'Ask permissions' }))
    fireEvent.click(screen.getByRole('menuitem', { name: /Auto accept edits/ }))

    expect(setGlobalPermissionMode).not.toHaveBeenCalled()
    expect(setSessionPermissionMode).toHaveBeenCalledWith('current-tab', 'acceptEdits')
  })

  it('labels the compact mobile trigger and opens a phone-sized menu sheet', () => {
    viewportMocks.isMobile = true

    render(<PermissionModeSelector compact workDir="/repo" />)

    const trigger = screen.getByRole('button', { name: 'Ask permissions' })
    expect(trigger).toHaveClass('h-11', 'w-11')
    expect(trigger).toHaveAttribute('aria-haspopup', 'menu')
    expect(trigger).toHaveAttribute('aria-expanded', 'false')

    fireEvent.click(trigger)

    expect(trigger).toHaveAttribute('aria-expanded', 'true')
    // The id is generated per instance rather than hard-coded, so assert the
    // relationship: `aria-controls` must resolve to the one menu on the page.
    // The literal it replaced was rendered twice, leaving this pointer ambiguous.
    const menu = screen.getByRole('menu')
    expect(menu.id).not.toBe('')
    expect(trigger).toHaveAttribute('aria-controls', menu.id)
    expect(screen.getByRole('dialog', { name: 'Execution Permissions' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Close' })).toBeInTheDocument()
    expect(screen.getByRole('menuitem', { name: /Auto accept edits/ })).toBeInTheDocument()
  })

  it('keeps the phone toolbar free of the trigger until some writes run unattended', () => {
    viewportMocks.isMobile = true
    useTabStore.setState({ activeTabId: 'tab', tabs: [] })
    useChatStore.setState({ sessions: { tab: { ...makeChatSession('idle'), permissionMode: 'default' } } })

    render(<PermissionModeSelector compact trigger="elevatedOnly" />)
    expect(screen.queryByRole('button', { name: 'Ask permissions' })).not.toBeInTheDocument()

    act(() => useChatStore.setState({ sessions: { tab: { ...makeChatSession('idle'), permissionMode: 'bypassPermissions' } } }))
    expect(screen.getByRole('button', { name: 'Bypass permissions' })).toHaveClass('h-11', 'w-11')
  })

  it('opens from its handle with no trigger on screen, mid-turn included', () => {
    viewportMocks.isMobile = true
    useTabStore.setState({ activeTabId: 'tab', tabs: [] })
    useChatStore.setState({ sessions: { tab: makeChatSession('idle') } })
    const handle = createRef<PermissionModeSelectorHandle>()

    render(<PermissionModeSelector ref={handle} compact trigger="elevatedOnly" />)
    act(() => handle.current?.open())
    expect(screen.getByRole('dialog', { name: 'Execution Permissions' })).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'Close' }))
    act(() => useChatStore.setState({ sessions: { tab: makeChatSession('streaming') } }))
    act(() => handle.current?.open())
    expect(screen.getByRole('dialog', { name: 'Execution Permissions' })).toBeInTheDocument()
  })

  it('uses the active tab workspace when showing the bypass confirmation path', () => {
    useSessionStore.setState({
      activeSessionId: 'previous-session',
      sessions: [
        {
          id: 'previous-session',
          title: 'Previous',
          createdAt: '2026-05-24T00:00:00.000Z',
          modifiedAt: '2026-05-24T00:00:00.000Z',
          messageCount: 1,
          projectPath: 'C:\\Users\\LinTan',
          projectRoot: 'C:\\Users\\LinTan',
          workDir: 'C:\\Users\\LinTan',
          workDirExists: true,
        },
        {
          id: 'current-tab',
          title: 'Current',
          createdAt: '2026-05-24T00:00:00.000Z',
          modifiedAt: '2026-05-24T00:00:00.000Z',
          messageCount: 1,
          projectPath: 'C:\\Users\\LinTan\\MyScript\\test5',
          projectRoot: 'C:\\Users\\LinTan\\MyScript\\test5',
          workDir: 'C:\\Users\\LinTan\\MyScript\\test5',
          workDirExists: true,
        },
      ],
    })
    useTabStore.setState({
      activeTabId: 'current-tab',
      tabs: [{ sessionId: 'current-tab', title: 'Current', type: 'session', status: 'idle' }],
    })

    render(<PermissionModeSelector compact />)

    fireEvent.click(screen.getByRole('button', { name: 'Ask permissions' }))
    fireEvent.click(screen.getByRole('menuitem', { name: /Bypass permissions/ }))

    expect(screen.getByRole('dialog', { name: 'Enable bypass mode' })).toBeInTheDocument()
    expect(screen.getByText('C:\\Users\\LinTan\\MyScript\\test5')).toBeInTheDocument()
    expect(screen.queryByText('C:\\Users\\LinTan')).not.toBeInTheDocument()
  })

  it('switches the session mode while its turn is running', () => {
    const setSessionPermissionMode = vi.fn()
    useChatStore.setState({
      setSessionPermissionMode,
      sessions: {
        'current-tab': makeChatSession('tool_executing'),
      },
    })
    useSessionStore.setState({
      activeSessionId: 'current-tab',
      sessions: [
        {
          id: 'current-tab',
          title: 'Current',
          createdAt: '2026-05-24T00:00:00.000Z',
          modifiedAt: '2026-05-24T00:00:00.000Z',
          messageCount: 1,
          projectPath: '/repo',
          projectRoot: '/repo',
          workDir: '/repo',
          workDirExists: true,
          permissionMode: 'default',
        },
      ],
    })
    useTabStore.setState({
      activeTabId: 'current-tab',
      tabs: [{ sessionId: 'current-tab', title: 'Current', type: 'session', status: 'running' }],
    })

    render(<PermissionModeSelector />)

    const trigger = screen.getByRole('button', { name: 'Ask permissions' })
    expect(trigger).toBeEnabled()
    fireEvent.click(trigger)
    fireEvent.click(screen.getByRole('menuitem', { name: /Auto accept edits/ }))

    expect(setSessionPermissionMode).toHaveBeenCalledWith('current-tab', 'acceptEdits')
  })

  it('keeps an open permission menu usable when the session turn starts', () => {
    const setSessionPermissionMode = vi.fn()
    useChatStore.setState({
      setSessionPermissionMode,
      sessions: {
        'current-tab': makeChatSession('idle'),
      },
    })
    useTabStore.setState({
      activeTabId: 'current-tab',
      tabs: [{ sessionId: 'current-tab', title: 'Current', type: 'session', status: 'idle' }],
    })

    render(<PermissionModeSelector />)

    fireEvent.click(screen.getByRole('button', { name: 'Ask permissions' }))
    act(() => {
      useChatStore.setState({
        sessions: {
          'current-tab': makeChatSession('thinking'),
        },
      })
    })
    fireEvent.click(screen.getByRole('menuitem', { name: /Auto accept edits/ }))

    expect(setSessionPermissionMode).toHaveBeenCalledWith('current-tab', 'acceptEdits')
  })

  it('confirms bypass for a session whose turn started behind the dialog', () => {
    const setSessionPermissionMode = vi.fn()
    useChatStore.setState({
      setSessionPermissionMode,
      sessions: {
        'current-tab': makeChatSession('idle'),
      },
    })
    useTabStore.setState({
      activeTabId: 'current-tab',
      tabs: [{ sessionId: 'current-tab', title: 'Current', type: 'session', status: 'idle' }],
    })

    render(<PermissionModeSelector />)

    fireEvent.click(screen.getByRole('button', { name: 'Ask permissions' }))
    fireEvent.click(screen.getByRole('menuitem', { name: /Bypass permissions/ }))
    act(() => {
      useChatStore.setState({
        sessions: {
          'current-tab': makeChatSession('permission_pending'),
        },
      })
    })
    fireEvent.click(screen.getByRole('button', { name: 'Enable bypass' }))

    expect(setSessionPermissionMode).toHaveBeenCalledWith('current-tab', 'bypassPermissions')
    expect(screen.queryByRole('dialog', { name: 'Enable bypass mode' })).not.toBeInTheDocument()
  })

  it('rejects a stale menu action after the active tab changes', () => {
    const setSessionPermissionMode = vi.fn()
    useChatStore.setState({
      setSessionPermissionMode,
      sessions: {
        'current-tab': makeChatSession('idle'),
        'next-tab': makeChatSession('idle'),
      },
    })
    useTabStore.setState({
      activeTabId: 'current-tab',
      tabs: [{ sessionId: 'current-tab', title: 'Current', type: 'session', status: 'idle' }],
    })

    render(<PermissionModeSelector />)
    fireEvent.click(screen.getByRole('button', { name: 'Ask permissions' }))
    const menuItem = screen.getByRole('menuitem', { name: /Auto accept edits/ })

    act(() => {
      useTabStore.setState({
        activeTabId: 'next-tab',
        tabs: [{ sessionId: 'next-tab', title: 'Next', type: 'session', status: 'idle' }],
      })
      menuItem.click()
    })

    expect(setSessionPermissionMode).not.toHaveBeenCalled()
  })

  it('rejects a stale bypass confirmation after the active tab changes', () => {
    const setSessionPermissionMode = vi.fn()
    useChatStore.setState({
      setSessionPermissionMode,
      sessions: {
        'current-tab': makeChatSession('idle'),
        'next-tab': makeChatSession('idle'),
      },
    })
    useTabStore.setState({
      activeTabId: 'current-tab',
      tabs: [{ sessionId: 'current-tab', title: 'Current', type: 'session', status: 'idle' }],
    })

    render(<PermissionModeSelector />)
    fireEvent.click(screen.getByRole('button', { name: 'Ask permissions' }))
    fireEvent.click(screen.getByRole('menuitem', { name: /Bypass permissions/ }))
    const confirmButton = screen.getByRole('button', { name: 'Enable bypass' })

    act(() => {
      useTabStore.setState({
        activeTabId: 'next-tab',
        tabs: [{ sessionId: 'next-tab', title: 'Next', type: 'session', status: 'idle' }],
      })
      confirmButton.click()
    })

    expect(setSessionPermissionMode).not.toHaveBeenCalled()
    expect(screen.queryByRole('dialog', { name: 'Enable bypass mode' })).not.toBeInTheDocument()
  })

  it('reports controlled permission changes through onChange', () => {
    const onChange = vi.fn()

    render(<PermissionModeSelector value="default" onChange={onChange} />)

    fireEvent.click(screen.getByRole('button', { name: 'Ask permissions' }))
    fireEvent.click(screen.getByRole('menuitem', { name: /Auto accept edits/ }))

    expect(onChange).toHaveBeenCalledWith('acceptEdits')
  })

  it('opens the desktop menu from the trigger start edge by default', () => {
    render(<PermissionModeSelector value="default" onChange={vi.fn()} />)

    fireEvent.click(screen.getByRole('button', { name: 'Ask permissions' }))

    const menu = screen.getByRole('menu')
    expect(menu).toHaveClass('left-0')
    expect(menu).not.toHaveClass('right-0')
  })

  it('anchors the desktop menu to the trigger end edge when asked to align right', () => {
    render(<PermissionModeSelector value="default" onChange={vi.fn()} menuAlign="right" />)

    fireEvent.click(screen.getByRole('button', { name: 'Ask permissions' }))

    const menu = screen.getByRole('menu')
    expect(menu).toHaveClass('right-0')
    expect(menu).not.toHaveClass('left-0')
  })

  it('caps height under the top bar or flips below when room above is tight', () => {
    const origRect = HTMLElement.prototype.getBoundingClientRect
    const origOffsetParent = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'offsetParent')
    const makeRect = (top: number, bottom: number) => ({
      top,
      bottom,
      left: 0,
      right: 340,
      width: 340,
      height: bottom - top,
      x: 0,
      y: top,
      toJSON: () => ({}),
    } as DOMRect)

    try {
      let anchorTop = 331
      let anchorBottom = 359
      HTMLElement.prototype.getBoundingClientRect = function getBoundingClientRect(this: HTMLElement) {
        if (this.dataset.testid === 'clip-page') return makeRect(52, 626)
        if (this.className.includes('relative')) return makeRect(anchorTop, anchorBottom)
        return makeRect(0, 0)
      }
      Object.defineProperty(HTMLElement.prototype, 'offsetParent', {
        configurable: true,
        get(this: HTMLElement) {
          return this.parentElement
        },
      })

      const { unmount } = render(
        <div data-testid="clip-page" style={{ overflowY: 'hidden' }}>
          <PermissionModeSelector value="default" onChange={vi.fn()} />
        </div>,
      )
      fireEvent.click(screen.getByRole('button', { name: 'Ask permissions' }))
      const aboveMenu = screen.getByRole('menu')
      expect(aboveMenu).toHaveClass('bottom-full', 'overflow-y-auto')
      // 331 - 8 (gap) - 52 (topbar) - 8 (edge) = 263px, keeping top edge below the 52px tab bar.
      expect(aboveMenu.style.maxHeight).toBe('263px')
      unmount()

      // When the composer sits higher up in a short window, flip cleanly below.
      anchorTop = 220
      anchorBottom = 248
      render(
        <div data-testid="clip-page" style={{ overflowY: 'hidden' }}>
          <PermissionModeSelector value="default" onChange={vi.fn()} />
        </div>,
      )
      fireEvent.click(screen.getByRole('button', { name: 'Ask permissions' }))
      const belowMenu = screen.getByRole('menu')
      expect(belowMenu).toHaveClass('top-full', 'overflow-y-auto')
      expect(belowMenu.style.maxHeight).toBe('362px')
    } finally {
      HTMLElement.prototype.getBoundingClientRect = origRect
      if (origOffsetParent) Object.defineProperty(HTMLElement.prototype, 'offsetParent', origOffsetParent)
      else delete (HTMLElement.prototype as { offsetParent?: unknown }).offsetParent
    }
  })

  it('shows Auto beside the existing permission modes', () => {
    render(<PermissionModeSelector value="default" onChange={vi.fn()} />)

    fireEvent.click(screen.getByRole('button', { name: 'Ask permissions' }))

    expect(screen.getByRole('menuitem', { name: /Auto mode/ })).toBeInTheDocument()
  })

  it('uses the automatic-execution glyph for Auto mode', () => {
    const { rerender } = render(
      <PermissionModeSelector value="default" onChange={vi.fn()} />,
    )

    fireEvent.click(screen.getByRole('button', { name: 'Ask permissions' }))
    const autoItem = screen.getByRole('menuitem', { name: /Auto mode/ })
    expect(autoItem.querySelector('svg.lucide-circle-play')).toBeInTheDocument()
    expect(autoItem.querySelector('svg.lucide-sparkles')).not.toBeInTheDocument()

    // The full trigger states the mode as a risk-coloured dot, not the glyph —
    // the glyph identifies the mode in the menu, the colour ranks it on the
    // toolbar. The compact trigger has no label, so it keeps the glyph.
    rerender(<PermissionModeSelector value="auto" onChange={vi.fn()} />)
    const trigger = screen.getByRole('button', { name: 'Auto mode' })
    expect(trigger.querySelector('svg.lucide-circle-play')).not.toBeInTheDocument()
    expect(trigger.querySelector('[data-testid="permission-mode-dot"]')).toBeInTheDocument()

    rerender(<PermissionModeSelector value="auto" onChange={vi.fn()} compact />)
    expect(screen.getByRole('button', { name: 'Auto mode' }).querySelector('svg.lucide-circle-play'))
      .toBeInTheDocument()
  })

  it('ranks permission modes by risk on the toolbar trigger', () => {
    const { rerender } = render(<PermissionModeSelector value="default" onChange={vi.fn()} />)
    const dotClass = () =>
      screen
        .getByRole('button')
        .querySelector('[data-testid="permission-mode-dot"]')
        ?.className ?? ''

    // Every write still asks first: the safe (green) end of the scale.
    expect(dotClass()).toContain('--color-success')

    rerender(<PermissionModeSelector value="acceptEdits" onChange={vi.fn()} />)
    expect(dotClass()).toContain('--color-warning')

    // Skipping permissions is the one mode that can do anything unattended.
    rerender(<PermissionModeSelector value="bypassPermissions" onChange={vi.fn()} />)
    expect(dotClass()).toContain('--color-error')
  })

  it('draws every menu glyph and the compact trigger glyph on the same 16px/14px lucide grid', () => {
    const { rerender } = render(
      <PermissionModeSelector value="default" onChange={vi.fn()} />,
    )

    fireEvent.click(screen.getByRole('button', { name: 'Ask permissions' }))
    for (const item of screen.getAllByRole('menuitem')) {
      expect(item.querySelector('[data-mode-icon] svg')).toHaveAttribute('width', '16')
    }

    rerender(<PermissionModeSelector value="auto" onChange={vi.fn()} compact />)
    expect(screen.getByRole('button', { name: 'Auto mode' }).querySelector('svg'))
      .toHaveAttribute('width', '14')
  })

  it('keeps every row on one text column whatever the glyph', () => {
    render(<PermissionModeSelector value="default" onChange={vi.fn()} />)

    fireEvent.click(screen.getByRole('button', { name: 'Ask permissions' }))
    const icons = screen
      .getAllByRole('menuitem')
      .map((item) => item.querySelector('[data-mode-icon]'))

    expect(icons).toHaveLength(5)
    // The box, not the glyph, sets where the title starts.
    for (const icon of icons) {
      expect(icon).toHaveClass('w-5', 'shrink-0', 'justify-center')
    }
  })

  it('marks the current mode with the terracotta check, not a filled row', () => {
    render(<PermissionModeSelector value="default" onChange={vi.fn()} />)

    fireEvent.click(screen.getByRole('button', { name: 'Ask permissions' }))
    const current = screen.getByRole('menuitem', { name: /Ask permissions/ })
    expect(current.querySelector('svg.lucide-check')).toHaveClass('text-[var(--color-brand)]')
    expect(current).toHaveClass('v6c-row-highlight')
    expect(screen.getByRole('menuitem', { name: /Auto accept edits/ }).querySelector('svg.lucide-check'))
      .not.toBeInTheDocument()
  })

  it('does not change mode when first-use Auto confirmation is cancelled', () => {
    const onChange = vi.fn()
    useSettingsStore.setState({ autoModeOptInAccepted: false } as never)

    render(<PermissionModeSelector value="default" onChange={onChange} />)

    fireEvent.click(screen.getByRole('button', { name: 'Ask permissions' }))
    fireEvent.click(screen.getByRole('menuitem', { name: /Auto mode/ }))

    expect(screen.getByRole('dialog', { name: 'Enable Auto mode?' })).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))

    expect(onChange).not.toHaveBeenCalled()
    expect(screen.queryByRole('dialog', { name: 'Enable Auto mode?' })).not.toBeInTheDocument()
  })

  it('persists first-use consent before selecting Auto', async () => {
    const onChange = vi.fn()
    const acceptAutoModeOptIn = vi.fn().mockResolvedValue(undefined)
    useSettingsStore.setState({
      autoModeOptInAccepted: false,
      acceptAutoModeOptIn,
    } as never)

    render(<PermissionModeSelector value="default" onChange={onChange} />)

    fireEvent.click(screen.getByRole('button', { name: 'Ask permissions' }))
    fireEvent.click(screen.getByRole('menuitem', { name: /Auto mode/ }))
    fireEvent.click(screen.getByRole('button', { name: 'Enable Auto mode' }))

    await waitFor(() => {
      expect(acceptAutoModeOptIn).toHaveBeenCalledOnce()
      expect(onChange).toHaveBeenCalledWith('auto')
    })
  })

  it('confirms every entry into Auto without rewriting prior consent', async () => {
    const onChange = vi.fn()
    const acceptAutoModeOptIn = vi.fn().mockResolvedValue(undefined)
    useSettingsStore.setState({
      autoModeOptInAccepted: true,
      acceptAutoModeOptIn,
    } as never)

    render(<PermissionModeSelector value="default" onChange={onChange} />)

    fireEvent.click(screen.getByRole('button', { name: 'Ask permissions' }))
    fireEvent.click(screen.getByRole('menuitem', { name: /Auto mode/ }))

    expect(onChange).not.toHaveBeenCalled()
    expect(screen.getByRole('dialog', { name: 'Enable Auto mode?' })).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'Enable Auto mode' }))

    await waitFor(() => expect(onChange).toHaveBeenCalledWith('auto'))
    expect(acceptAutoModeOptIn).not.toHaveBeenCalled()
  })

  it('applies first-use Auto consent to the active session', async () => {
    const setSessionPermissionMode = vi.fn()
    const acceptAutoModeOptIn = vi.fn().mockResolvedValue(undefined)
    useSettingsStore.setState({
      autoModeOptInAccepted: false,
      acceptAutoModeOptIn,
    } as never)
    useChatStore.setState({
      setSessionPermissionMode,
      sessions: {
        'current-tab': makeChatSession('idle'),
      },
    } as Partial<ReturnType<typeof useChatStore.getState>>)
    useTabStore.setState({
      activeTabId: 'current-tab',
      tabs: [{ sessionId: 'current-tab', title: 'Current', type: 'session', status: 'idle' }],
    })

    render(<PermissionModeSelector />)

    fireEvent.click(screen.getByRole('button', { name: 'Ask permissions' }))
    fireEvent.click(screen.getByRole('menuitem', { name: /Auto mode/ }))
    fireEvent.click(screen.getByRole('button', { name: 'Enable Auto mode' }))

    await waitFor(() => {
      expect(setSessionPermissionMode).toHaveBeenCalledWith('current-tab', 'auto')
    })
  })

  it('does not apply Auto when the active tab changes while consent is saving', async () => {
    let resolveConsent!: () => void
    const onChange = vi.fn()
    const acceptAutoModeOptIn = vi.fn(() => new Promise<void>((resolve) => {
      resolveConsent = resolve
    }))
    useSettingsStore.setState({
      autoModeOptInAccepted: false,
      acceptAutoModeOptIn,
    } as never)
    useTabStore.setState({
      activeTabId: 'current-tab',
      tabs: [{ sessionId: 'current-tab', title: 'Current', type: 'session', status: 'idle' }],
    })

    render(<PermissionModeSelector value="default" onChange={onChange} />)

    fireEvent.click(screen.getByRole('button', { name: 'Ask permissions' }))
    fireEvent.click(screen.getByRole('menuitem', { name: /Auto mode/ }))
    fireEvent.click(screen.getByRole('button', { name: 'Enable Auto mode' }))
    act(() => {
      useTabStore.setState({
        activeTabId: 'next-tab',
        tabs: [{ sessionId: 'next-tab', title: 'Next', type: 'session', status: 'idle' }],
      })
      resolveConsent()
    })

    await waitFor(() => expect(acceptAutoModeOptIn).toHaveBeenCalledOnce())
    expect(onChange).not.toHaveBeenCalled()
  })

  it('keeps the Auto confirmation open and reports a consent persistence failure', async () => {
    const onChange = vi.fn()
    const acceptAutoModeOptIn = vi.fn().mockRejectedValue(new Error('Could not save Auto consent'))
    useSettingsStore.setState({
      autoModeOptInAccepted: false,
      acceptAutoModeOptIn,
    } as never)

    render(<PermissionModeSelector value="default" onChange={onChange} />)

    fireEvent.click(screen.getByRole('button', { name: 'Ask permissions' }))
    fireEvent.click(screen.getByRole('menuitem', { name: /Auto mode/ }))
    fireEvent.click(screen.getByRole('button', { name: 'Enable Auto mode' }))

    await waitFor(() => {
      expect(useUIStore.getState().toasts.at(-1)).toMatchObject({
        type: 'error',
        message: 'Could not save Auto consent',
      })
    })
    expect(screen.getByRole('dialog', { name: 'Enable Auto mode?' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Enable Auto mode' })).toBeEnabled()
    expect(onChange).not.toHaveBeenCalled()
  })

  it('applies Auto to a running session through its opt-in confirmation', async () => {
    const setSessionPermissionMode = vi.fn()
    useSettingsStore.setState({ autoModeOptInAccepted: true } as never)
    useChatStore.setState({
      setSessionPermissionMode,
      sessions: {
        'current-tab': makeChatSession('thinking'),
      },
    } as Partial<ReturnType<typeof useChatStore.getState>>)
    useTabStore.setState({
      activeTabId: 'current-tab',
      tabs: [{ sessionId: 'current-tab', title: 'Current', type: 'session', status: 'running' }],
    })

    render(<PermissionModeSelector />)

    fireEvent.click(screen.getByRole('button', { name: 'Ask permissions' }))
    fireEvent.click(screen.getByRole('menuitem', { name: /Auto mode/ }))
    expect(setSessionPermissionMode).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'Enable Auto mode' }))

    await waitFor(() => {
      expect(setSessionPermissionMode).toHaveBeenCalledWith('current-tab', 'auto')
    })
  })

  it('closes the permission menu when its trigger is clicked again', () => {
    render(<PermissionModeSelector />)

    const trigger = screen.getByRole('button', { name: 'Ask permissions' })
    fireEvent.click(trigger)
    expect(trigger).toHaveAttribute('aria-expanded', 'true')

    fireEvent.click(trigger)

    expect(trigger).toHaveAttribute('aria-expanded', 'false')
  })

  it('closes the permission menu when the active tab changes', () => {
    useChatStore.setState({
      sessions: {
        'current-tab': makeChatSession('idle'),
        'next-tab': makeChatSession('idle'),
      },
    })
    useTabStore.setState({
      activeTabId: 'current-tab',
      tabs: [{ sessionId: 'current-tab', title: 'Current', type: 'session', status: 'idle' }],
    })

    render(<PermissionModeSelector />)
    fireEvent.click(screen.getByRole('button', { name: 'Ask permissions' }))

    act(() => {
      useTabStore.setState({
        activeTabId: 'next-tab',
        tabs: [{ sessionId: 'next-tab', title: 'Next', type: 'session', status: 'idle' }],
      })
    })

    expect(screen.queryByRole('menu')).not.toBeInTheDocument()
  })

  it('closes bypass confirmation through both dialog close actions', () => {
    render(<PermissionModeSelector />)

    const openDialog = () => {
      fireEvent.click(screen.getByRole('button', { name: 'Ask permissions' }))
      fireEvent.click(screen.getByRole('menuitem', { name: /Bypass permissions/ }))
    }

    openDialog()
    fireEvent.click(screen.getByRole('button', { name: 'Close dialog' }))
    expect(screen.queryByRole('dialog', { name: 'Enable bypass mode' })).not.toBeInTheDocument()

    openDialog()
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(screen.queryByRole('dialog', { name: 'Enable bypass mode' })).not.toBeInTheDocument()
  })
})

describe('the quiet trigger', () => {
  it('is a bare glyph while every write asks first, and the named chip once some run unattended', () => {
    viewportMocks.isMobile = false
    useTabStore.setState({ activeTabId: 'tab', tabs: [] })
    useChatStore.setState({ sessions: { tab: { ...makeChatSession('idle'), permissionMode: 'default' } } })

    render(<PermissionModeSelector trigger="quiet" />)
    const glyph = screen.getByRole('button', { name: 'Ask permissions' })
    expect(glyph.textContent).toBe('')
    expect(glyph).toHaveClass('h-7', 'w-7')
    expect(screen.queryByTestId('permission-mode-dot')).not.toBeInTheDocument()

    act(() => useChatStore.setState({ sessions: { tab: { ...makeChatSession('idle'), permissionMode: 'bypassPermissions' } } }))
    const chip = screen.getByRole('button', { name: 'Bypass permissions' })
    expect(chip).toHaveTextContent('Bypass permissions')
    expect(chip).not.toHaveClass('w-7')
    expect(screen.getByTestId('permission-mode-dot')).toBeInTheDocument()
  })

  it('names plan mode too: it shares the default\'s dot colour but is not the default', () => {
    viewportMocks.isMobile = false
    useTabStore.setState({ activeTabId: 'tab', tabs: [] })
    useChatStore.setState({ sessions: { tab: { ...makeChatSession('idle'), permissionMode: 'plan' } } })
    render(<PermissionModeSelector trigger="quiet" />)
    const chip = screen.getByRole('button', { name: 'Plan mode' })
    expect(chip).toHaveTextContent('Plan mode')
    expect(chip).not.toHaveClass('w-7')
  })

  it('still opens the mode menu from the glyph', () => {
    viewportMocks.isMobile = false
    useTabStore.setState({ activeTabId: 'tab', tabs: [] })
    useChatStore.setState({ sessions: { tab: { ...makeChatSession('idle'), permissionMode: 'default' } } })
    render(<PermissionModeSelector trigger="quiet" />)
    fireEvent.click(screen.getByRole('button', { name: 'Ask permissions' }))
    expect(screen.getByRole('menuitem', { name: /Auto accept edits/ })).toBeInTheDocument()
  })

  it('uses Antigravity ACP modes including Turbo, omits Claude copy, and applies native Auto without Claude opt-in dialog', () => {
    viewportMocks.isMobile = false
    useSettingsStore.setState({ locale: 'en' })
    const onChange = vi.fn()
    render(
      <PermissionModeSelector
        antigravity
        allowedModes={['default', 'acceptEdits', 'auto', 'plan', 'bypassPermissions']}
        value="default"
        onChange={onChange}
      />,
    )

    fireEvent.click(screen.getByRole('button', { name: 'Ask permissions' }))
    const trigger = screen.getByRole('button', { name: 'Ask permissions' })
    expect(trigger).toHaveAttribute('type', 'button')
    const menu = screen.getByRole('menu')
    for (const item of within(menu).getAllByRole('menuitem')) {
      expect(item).toHaveAttribute('type', 'button')
    }
    expect(menu.textContent).not.toContain('Claude')
    expect(menu.textContent).not.toContain('Opt-in required')
    expect(screen.getByRole('menuitem', { name: /Accept edits/ })).toBeInTheDocument()
    expect(screen.getByRole('menuitem', { name: /^Auto\b/ })).toBeInTheDocument()
    expect(screen.getByRole('menuitem', { name: /Turbo \(Bypass all\)/ })).toBeInTheDocument()

    // Antigravity native Auto switches directly without Claude Code's AutoModeOptInDialog
    fireEvent.click(screen.getByRole('menuitem', { name: /^Auto\b/ }))
    expect(onChange).toHaveBeenCalledWith('auto')
    expect(screen.queryByText(/Enable Auto mode/i)).not.toBeInTheDocument()

    // Turbo (bypassPermissions) opens confirmation dialog with Antigravity copy and applies on confirm
    fireEvent.click(screen.getByRole('button', { name: 'Ask permissions' }))
    fireEvent.click(screen.getByRole('menuitem', { name: /Turbo \(Bypass all\)/ }))
    const dialog = screen.getByRole('dialog')
    expect(dialog.querySelector('code')?.parentElement).toHaveClass('rounded-[var(--radius-card-inner)]')
    expect(dialog.textContent).toContain('Antigravity')
    expect(dialog.textContent).not.toContain('Claude')
    fireEvent.click(screen.getByRole('button', { name: 'Enable bypass' }))
    expect(onChange).toHaveBeenCalledWith('bypassPermissions')
  })

  it('shifts horizontally inside a clipping ancestor when a right-aligned menu would overflow left', () => {
    viewportMocks.isMobile = false
    const origRect = HTMLElement.prototype.getBoundingClientRect
    try {
      HTMLElement.prototype.getBoundingClientRect = function getBoundingClientRect(this: HTMLElement) {
        if (this.dataset.testid === 'narrow-drawer') {
          return { left: 400, right: 860, top: 0, bottom: 800, width: 460, height: 800, x: 400, y: 0, toJSON: () => ({}) } as DOMRect
        }
        if (this.getAttribute('role') === 'menu') {
          // Menu spills 180px past the drawer's left edge (400px)
          return { left: 220, right: 560, top: 400, bottom: 700, width: 340, height: 300, x: 220, y: 400, toJSON: () => ({}) } as DOMRect
        }
        return { left: 530, right: 560, top: 710, bottom: 738, width: 30, height: 28, x: 530, y: 710, toJSON: () => ({}) } as DOMRect
      }

      render(
        <div data-testid="narrow-drawer" style={{ overflowX: 'hidden' }}>
          <PermissionModeSelector value="default" onChange={vi.fn()} menuAlign="right" />
        </div>,
      )
      fireEvent.click(screen.getByRole('button', { name: 'Ask permissions' }))
      const menu = screen.getByRole('menu')
      // Drawer minLeft = 408; menu left = 220 -> needs translateX(188px)
      expect(menu.style.transform).toBe('translateX(188px)')
    } finally {
      HTMLElement.prototype.getBoundingClientRect = origRect
    }
  })

  it('shows the target mode immediately while applying, reveals a spinner only after 150ms, and settles or rolls back cleanly', () => {
    vi.useFakeTimers()
    try {
      viewportMocks.isMobile = false
      const requestedAt = Date.now()
      useTabStore.setState({ activeTabId: 'agy-tab' })
      useChatStore.setState({
        sessions: {
          'agy-tab': {
            ...makeChatSession('idle'),
            permissionMode: 'plan',
            pendingPermissionMode: {
              target: 'bypassPermissions',
              status: 'applying',
              requestedAt,
            },
          },
        },
      })

      render(
        <PermissionModeSelector
          antigravity
          allowedModes={['default', 'acceptEdits', 'auto', 'plan', 'bypassPermissions']}
          sessionId="agy-tab"
        />,
      )

      // 0ms: immediately renders target label ('Turbo') with pulsing dot and NO spinner yet (flicker-free for fast switches)
      const trigger = screen.getByRole('button', { name: 'Turbo' })
      expect(trigger).toHaveAttribute('aria-busy', 'true')
      expect(trigger).toHaveAttribute('title', 'Switching to Turbo…')
      expect(screen.getByTestId('permission-mode-dot')).toHaveClass('animate-pulse-dot')
      expect(screen.queryByTestId('permission-mode-spinner')).not.toBeInTheDocument()

      // Menu shows spinner on the in-flight target item while retaining the authoritative check on Plan
      fireEvent.click(trigger)
      expect(screen.getByTestId('permission-mode-item-spinner')).toBeInTheDocument()
      fireEvent.click(trigger)

      // After 150ms: slow switch reveals the inline spinner
      act(() => {
        vi.advanceTimersByTime(160)
      })
      expect(screen.getByTestId('permission-mode-spinner')).toBeInTheDocument()
      expect(screen.queryByTestId('permission-mode-dot')).not.toBeInTheDocument()

      // Rollback (pending cleared without mode change) returns immediately to Plan with solid dot
      act(() => {
        useChatStore.setState({
          sessions: {
            'agy-tab': {
              ...makeChatSession('idle'),
              permissionMode: 'plan',
              pendingPermissionMode: null,
            },
          },
        })
      })
      const rolledBack = screen.getByRole('button', { name: 'Plan mode' })
      expect(rolledBack).not.toHaveAttribute('aria-busy')
      expect(screen.getByTestId('permission-mode-dot')).not.toHaveClass('animate-pulse-dot')
      expect(screen.queryByTestId('permission-mode-spinner')).not.toBeInTheDocument()
    } finally {
      vi.useRealTimers()
    }
  })

  it('keeps the active high-risk mode visible when a downgrade is deferred until turn end and marks the queued mode in the menu', () => {
    viewportMocks.isMobile = false
    useTabStore.setState({ activeTabId: 'agy-deferred' })
    useChatStore.setState({
      sessions: {
        'agy-deferred': {
          ...makeChatSession('streaming'),
          permissionMode: 'bypassPermissions',
          pendingPermissionMode: {
            target: 'plan',
            status: 'deferred',
            requestedAt: Date.now(),
          },
        },
      },
    })

    render(
      <PermissionModeSelector
        antigravity
        allowedModes={['default', 'acceptEdits', 'auto', 'plan', 'bypassPermissions']}
        sessionId="agy-deferred"
      />,
    )

    // Must NOT claim Plan is already active while Turbo is still executing the running turn
    const trigger = screen.getByRole('button', { name: 'Turbo' })
    expect(trigger).not.toHaveAttribute('aria-busy')
    expect(trigger).toHaveAttribute('title', 'Will switch to Plan mode after this turn')
    expect(screen.getByTestId('permission-mode-dot')).toHaveClass('animate-pulse-dot')
    expect(screen.getByTestId('permission-mode-deferred-icon')).toBeInTheDocument()

    // Opening the menu marks the queued target with a 'Next turn' badge
    fireEvent.click(trigger)
    expect(screen.getByTestId('permission-mode-deferred-badge')).toHaveTextContent('Next turn')
  })

  it('holds the active high-risk mode during an active turn downgrade until confirmed, and shows a compact deferred dot cue', () => {
    vi.useFakeTimers()
    try {
      viewportMocks.isMobile = false
      const requestedAt = Date.now()
      useTabStore.setState({ activeTabId: 'agy-downgrade' })
      useChatStore.setState({
        sessions: {
          'agy-downgrade': {
            ...makeChatSession('streaming'),
            permissionMode: 'bypassPermissions',
            pendingPermissionMode: {
              target: 'plan',
              status: 'applying',
              requestedAt,
            },
          },
        },
      })

      const { rerender } = render(
        <PermissionModeSelector
          antigravity
          allowedModes={['default', 'acceptEdits', 'auto', 'plan', 'bypassPermissions']}
          sessionId="agy-downgrade"
        />,
      )

      // Mid-turn Turbo -> Plan while applying must still display 'Turbo' (not premature green 'Plan')
      const trigger = screen.getByRole('button', { name: 'Turbo' })
      expect(trigger).toHaveAttribute('aria-busy', 'true')
      expect(trigger).toHaveAttribute('title', 'Switching to Plan mode…')
      expect(screen.getByTestId('permission-mode-dot')).toHaveClass('animate-pulse-dot')

      // After 150ms, spinner replaces dot while still holding 'Turbo'
      act(() => {
        vi.advanceTimersByTime(160)
      })
      expect(screen.getByTestId('permission-mode-spinner')).toBeInTheDocument()

      // Compact glyphOnly mode with deferred state still shows a visible pulsing dot cue
      act(() => {
        useChatStore.setState({
          sessions: {
            'agy-downgrade': {
              ...makeChatSession('streaming'),
              permissionMode: 'bypassPermissions',
              pendingPermissionMode: {
                target: 'plan',
                status: 'deferred',
                requestedAt,
              },
            },
          },
        })
      })
      rerender(
        <PermissionModeSelector
          antigravity
          compact
          allowedModes={['default', 'acceptEdits', 'auto', 'plan', 'bypassPermissions']}
          sessionId="agy-downgrade"
        />,
      )
      expect(screen.getByTestId('permission-mode-dot')).toHaveClass('animate-pulse-dot')
    } finally {
      vi.useRealTimers()
    }
  })
})
