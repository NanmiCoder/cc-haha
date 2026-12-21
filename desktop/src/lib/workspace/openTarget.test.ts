import { beforeEach, describe, expect, it, vi } from 'vitest'

type HoistedVi = typeof vi & { hoisted?: <T>(factory: () => T) => T }
if (typeof (vi as HoistedVi).hoisted !== 'function') {
  ;(vi as HoistedVi).hoisted = <T>(factory: () => T) => factory()
}

const mocks = vi.hoisted(() => ({
  destroyTerminalRuntime: vi.fn(),
  releaseWorkspaceBrowserTab: vi.fn(),
}))

vi.mock('../terminalRuntime', () => ({ destroyTerminalRuntime: mocks.destroyTerminalRuntime }))
vi.mock('./browserHost', () => ({ releaseWorkspaceBrowserTab: mocks.releaseWorkspaceBrowserTab }))

import { useTabStore } from '../../stores/tabStore'
import { useWorkspaceStore } from '../../stores/workspaceStore'
import {
  registerSideChatSession,
  THEME_DIY_PARENT_SENTINEL,
  unregisterSideChatSession,
} from '../sideChatSessions'
import { openWorkspaceTarget, workspaceOpen } from './openTarget'

const FOREGROUND = 'session-foreground'
const BACKGROUND = 'session-background'

beforeEach(() => {
  useWorkspaceStore.setState({ bySession: {} })
  useTabStore.setState({ tabs: [], activeTabId: FOREGROUND })
})

describe('openWorkspaceTarget', () => {
  it('activates what the foreground task asked for', () => {
    const id = openWorkspaceTarget({ sessionId: FOREGROUND, target: { kind: 'file', path: 'a.ts' } })
    expect(useWorkspaceStore.getState().getSession(FOREGROUND).activeSideTabId).toBe(id)
    expect(useWorkspaceStore.getState().getSession(FOREGROUND).layout).toBe('split')
  })

  it('lands a request for another task in that task and never steals focus', () => {
    const foregroundTab = openWorkspaceTarget({
      sessionId: FOREGROUND,
      target: { kind: 'file', path: 'a.ts' },
    })
    const backgroundTab = openWorkspaceTarget({
      sessionId: BACKGROUND,
      target: { kind: 'file', path: 'b.ts' },
    })

    expect(useWorkspaceStore.getState().getTabs(BACKGROUND, 'side')).toHaveLength(1)
    // The background task's own workspace still activates the new tab — what it
    // must not do is disturb the task the user is looking at.
    expect(useWorkspaceStore.getState().getSession(BACKGROUND).activeSideTabId).toBe(backgroundTab)
    expect(useWorkspaceStore.getState().getSession(FOREGROUND).activeSideTabId).toBe(foregroundTab)
  })

  it('honours an explicit background request even in the foreground task', () => {
    const first = workspaceOpen.file(FOREGROUND, 'a.ts')
    workspaceOpen.file(FOREGROUND, 'b.ts', { background: true })
    expect(useWorkspaceStore.getState().getSession(FOREGROUND).activeSideTabId).toBe(first)
  })

  it('passes preview through so a single click stays replaceable', () => {
    workspaceOpen.file(FOREGROUND, 'a.ts', { preview: true })
    workspaceOpen.file(FOREGROUND, 'b.ts', { preview: true })
    expect(useWorkspaceStore.getState().getTabs(FOREGROUND, 'side')).toHaveLength(1)
  })

  it('carries a line reference into the tab', () => {
    const id = workspaceOpen.file(FOREGROUND, 'a.ts', { line: 42, column: 3 })!
    expect(useWorkspaceStore.getState().getTab(FOREGROUND, id)).toMatchObject({
      reveal: { line: 42, column: 3 },
    })
  })

  it('routes each helper to its own tab kind', () => {
    workspaceOpen.browser(FOREGROUND, 'http://localhost:3000/')
    workspaceOpen.review(FOREGROUND, { source: { kind: 'staged' } })
    workspaceOpen.terminal(FOREGROUND, '/repo', { dock: 'bottom' })

    expect(useWorkspaceStore.getState().getTabs(FOREGROUND, 'side').map((tab) => tab.kind))
      .toEqual(['browser', 'review'])
    expect(useWorkspaceStore.getState().getTabs(FOREGROUND, 'bottom').map((tab) => tab.kind))
      .toEqual(['terminal'])
  })

  it('opens a file from a side chat inside its parent workspace and activates it when the parent is foreground', () => {
    const sideChatId = 'side-open-preview'
    registerSideChatSession(sideChatId, FOREGROUND, '/repo')
    try {
      const sideTabId = workspaceOpen.sideChat(FOREGROUND, sideChatId)!
      expect(useWorkspaceStore.getState().getSession(FOREGROUND).activeSideTabId).toBe(sideTabId)

      const fileTabId = workspaceOpen.file(sideChatId, 'Step5-三平台发布文案.md', {
        origin: { sourceTurnKey: 'side-turn-1', sourceElementId: 'side-link-1' },
      })

      expect(fileTabId).toBeTruthy()
      expect(useWorkspaceStore.getState().getSession(FOREGROUND).activeSideTabId).toBe(fileTabId)
      expect(useWorkspaceStore.getState().getTabs(FOREGROUND, 'side').map((tab) => tab.kind))
        .toEqual(['side-chat', 'file'])
      expect(useWorkspaceStore.getState().getTab(FOREGROUND, fileTabId!)).toMatchObject({
        kind: 'file',
        path: 'Step5-三平台发布文案.md',
      })
      // Side chat must not create a phantom unrendered workspace or overwrite parent origin.
      expect(useWorkspaceStore.getState().bySession[sideChatId]).toBeUndefined()
      expect(useWorkspaceStore.getState().getSession(FOREGROUND).origin).toBeNull()
    } finally {
      unregisterSideChatSession(sideChatId)
    }
  })

  it('keeps a background parent side chat open inside that background parent without stealing foreground focus', () => {
    const sideChatId = 'side-bg-preview'
    registerSideChatSession(sideChatId, BACKGROUND, '/repo')
    try {
      const fgFileId = workspaceOpen.file(FOREGROUND, 'fg.md')
      const bgFileId = workspaceOpen.file(sideChatId, 'bg.md')

      expect(useWorkspaceStore.getState().getSession(BACKGROUND).activeSideTabId).toBe(bgFileId)
      expect(useWorkspaceStore.getState().getSession(FOREGROUND).activeSideTabId).toBe(fgFileId)
      expect(useWorkspaceStore.getState().bySession[sideChatId]).toBeUndefined()
    } finally {
      unregisterSideChatSession(sideChatId)
    }
  })

  it('does not route a Theme DIY side chat into the sentinel parent key', () => {
    const diyId = 'side-theme-diy-preview'
    registerSideChatSession(diyId, THEME_DIY_PARENT_SENTINEL, '/tmp/theme-diy')
    try {
      workspaceOpen.file(diyId, 'theme.css')
      expect(useWorkspaceStore.getState().bySession[THEME_DIY_PARENT_SENTINEL]).toBeUndefined()
    } finally {
      unregisterSideChatSession(diyId)
    }
  })

  it('ignores background-task workspace opens from a side chat instead of opening a broken parent tab', () => {
    const sideChatId = 'side-bg-task'
    registerSideChatSession(sideChatId, FOREGROUND, '/repo')
    try {
      expect(workspaceOpen.backgroundTask(sideChatId, 'task-1', { title: 'Run check' })).toBeNull()
      expect(useWorkspaceStore.getState().getTabs(FOREGROUND, 'side')).toEqual([])
      expect(useWorkspaceStore.getState().bySession[sideChatId]).toBeUndefined()
    } finally {
      unregisterSideChatSession(sideChatId)
    }
  })
})
