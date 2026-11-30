import { describe, expect, it, vi, beforeEach } from 'vitest'
import { act, render, screen, fireEvent, within } from '@testing-library/react'
import { ThemeDiyStudio } from './ThemeDiyStudio'
import { CustomThemeGallery } from './CustomThemeGallery'
import { ThemeHeroMascot, ThemeVisualBackdrop } from './ThemeVisualBackdrop'
import { paintCustomThemeOverlay } from '@/theme/customThemeRuntime'
import { themesApi } from '@/api/themes'
import { getDesktopHost } from '@/lib/desktopHost'
import { writeLastComposerEngine } from '@/lib/antigravityPreferences'
import { ANTIGRAVITY_ACP_PROVIDER_ID } from '@/constants/antigravityAcp'
import { useCustomThemeStore } from '@/stores/customThemeStore'
import { useChatStore } from '@/stores/chatStore'
import { useProviderStore } from '@/stores/providerStore'
import { useSessionRuntimeStore } from '@/stores/sessionRuntimeStore'

vi.mock('@/components/chat/MessageList', () => ({
  MessageList: ({ sessionId }: { sessionId?: string }) => (
    <div data-testid="mock-message-list" data-session-id={sessionId} />
  ),
}))

vi.mock('@/components/chat/ChatInput', () => ({
  ChatInput: ({ sessionId, compact }: { sessionId?: string; compact?: boolean }) => (
    <div data-testid="mock-chat-input" data-session-id={sessionId} data-compact={String(Boolean(compact))} />
  ),
}))

describe('ThemeDiyStudio', () => {
  beforeEach(() => {
    useCustomThemeStore.setState({
      diySessionId: 'side-theme-test-1',
      diySessionLoading: false,
      diySessionError: null,
      previewEnabled: true,
      canUndoPreview: true,
      preview: {
        name: 'Warm Paper',
        baseGround: 'light',
        tokens: { '--cc-bg': '#F6EFE2' },
        windowBackground: '#F6EFE2',
        swatch: {
          sidebar: '#EDE3D2',
          background: '#F6EFE2',
          surface: '#E3D5BF',
          border: '#D9CBB5',
          borderStrong: '#C4B297',
          text: '#2A2118',
          mutedText: '#6E5D4C',
          accent: '#9E4B23',
        },
        compiledTokens: { '--cc-bg': '#F6EFE2' },
        contrast: { passed: true, checkedPairs: 16, issues: [] },
        updatedAt: new Date().toISOString(),
      },
    })
    useChatStore.setState({ sessions: {} })
  })

  it('reuses MessageList and ChatInput with the isolated DIY session id and shows preview controls', () => {
    render(<ThemeDiyStudio visible />)

    expect(screen.getByTestId('mock-message-list').getAttribute('data-session-id')).toBe('side-theme-test-1')
    expect(screen.getByTestId('mock-chat-input').getAttribute('data-session-id')).toBe('side-theme-test-1')
    expect(screen.getByTestId('mock-chat-input').getAttribute('data-compact')).toBe('true')
    const previewBar = screen.getByTestId('theme-diy-preview-bar')
    expect(previewBar).toBeTruthy()
    expect(previewBar.textContent).toContain('Warm Paper')
  })

  it('toggles previewEnabled when clicking the preview toggle button and re-enables on a new AI draft', () => {
    render(<ThemeDiyStudio visible />)

    const toggleButton = screen.getByRole('button', { name: /Preview On|预览已开/i })
    fireEvent.click(toggleButton)
    expect(useCustomThemeStore.getState().previewEnabled).toBe(false)

    // A newer preview revision re-enables live preview automatically
    act(() => {
      useCustomThemeStore.setState({ revision: 2, loaded: true })
      useCustomThemeStore.getState().applySnapshot({
        themes: [],
        state: { schemaVersion: 1, activeCustomThemeId: null, lightCustomThemeId: null, darkCustomThemeId: null },
        canUndoPreview: true,
        revision: 3,
        preview: {
          name: 'Warm Paper v2',
          baseGround: 'light',
          tokens: { '--cc-bg': '#F9F3E8' },
          windowBackground: '#F9F3E8',
          swatch: {
            sidebar: '#EDE3D2',
            background: '#F9F3E8',
            surface: '#E3D5BF',
            border: '#D9CBB5',
            borderStrong: '#C4B297',
            text: '#2A2118',
            mutedText: '#6E5D4C',
            accent: '#3E6B4F',
          },
          compiledTokens: { '--cc-bg': '#F9F3E8' },
          contrast: { passed: true, checkedPairs: 16, issues: [] },
          updatedAt: '2026-11-29T15:00:00.000Z',
        },
      })
    })
    expect(useCustomThemeStore.getState().previewEnabled).toBe(true)

    // Stale lower revision is ignored
    act(() => {
      useCustomThemeStore.getState().applySnapshot({
        themes: [],
        state: { schemaVersion: 1, activeCustomThemeId: null, lightCustomThemeId: null, darkCustomThemeId: null },
        canUndoPreview: false,
        revision: 2,
        preview: null,
      })
    })
    expect(useCustomThemeStore.getState().revision).toBe(3)
    expect(useCustomThemeStore.getState().preview?.name).toBe('Warm Paper v2')
  })

  it('gives CustomThemeGallery cards an accessible name and rejects non-theme JSON on import', async () => {
    useCustomThemeStore.setState({
      themes: [{
        schemaVersion: 1,
        id: 'forest-paper',
        name: 'Forest Paper',
        baseGround: 'light',
        tokens: { '--cc-bg': '#FAF6EF' },
        windowBackground: '#FAF6EF',
        swatch: {
          sidebar: '#F2ECE1',
          background: '#FAF6EF',
          surface: '#EDE5D8',
          border: '#E2D8C8',
          borderStrong: '#D3C5B0',
          text: '#4A3B2E',
          mutedText: '#7D6753',
          accent: '#3E6B4F',
        },
        createdAt: '2026-11-29T00:00:00.000Z',
        updatedAt: '2026-11-29T00:00:00.000Z',
        compiledTokens: { '--cc-bg': '#FAF6EF' },
        contrast: { passed: true, checkedPairs: 16, issues: [] },
      }],
    })
    render(<CustomThemeGallery selectedThemeId={null} onSelect={() => {}} />)
    expect(screen.getByRole('button', { name: 'Forest Paper' })).toBeTruthy()

    await expect(useCustomThemeStore.getState().importThemeJson('{}')).rejects.toThrow()
    await expect(useCustomThemeStore.getState().importThemeJson(JSON.stringify({ name: 'pkg', version: '1.0.0' }))).rejects.toThrow()
  })

  it('uses spacious non-compact ChatInput in standalone window mode', () => {
    render(<ThemeDiyStudio standalone visible />)
    expect(screen.getByTestId('mock-chat-input').getAttribute('data-compact')).toBe('false')
  })

  it('opens the standalone Theme DIY window directly on openStudio and falls back to drawer if blocked', async () => {
    useCustomThemeStore.setState({ studioOpen: false, diySessionId: null, loaded: true })
    const openWindowSpy = vi.spyOn(getDesktopHost().window, 'openThemeDiyWindow').mockResolvedValueOnce(undefined)

    await useCustomThemeStore.getState().openStudio()
    expect(openWindowSpy).toHaveBeenCalledTimes(1)
    expect(useCustomThemeStore.getState().studioOpen).toBe(false)

    // Falls back to drawer when popup/window open fails
    openWindowSpy.mockRejectedValueOnce(new Error('Popup blocked'))
    const createSpy = vi.spyOn(themesApi, 'createDiySession').mockResolvedValueOnce({
      sessionId: 'side-theme-fallback-1',
      workDir: '/tmp',
      title: 'Theme DIY Studio',
      ephemeral: true,
      runtimeProviderId: null,
      runtimeModelId: 'claude-sonnet-4-6',
    })
    const connectSpy = vi.spyOn(useChatStore.getState(), 'connectToSession').mockImplementation(() => {})

    await useCustomThemeStore.getState().openStudio()
    expect(useCustomThemeStore.getState().studioOpen).toBe(true)
    expect(createSpy).toHaveBeenCalledTimes(1)

    openWindowSpy.mockRestore()
    createSpy.mockRestore()
    connectSpy.mockRestore()
  })

  it('preserves Antigravity ACP runtime selection for Theme DIY sessions when Antigravity is available and preferred', async () => {
    useCustomThemeStore.setState({ studioOpen: false, diySessionId: null, loaded: true })
    writeLastComposerEngine('antigravity')
    useProviderStore.setState({
      providers: [],
      activeId: null,
      antigravityEnabled: true,
      antigravity: {
        id: ANTIGRAVITY_ACP_PROVIDER_ID,
        kind: 'acp',
        status: 'ready',
        currentModelId: 'gemini-4-neon',
        currentEffortLevel: 'high',
        models: [
          {
            id: 'gemini-4-neon',
            name: 'Gemini 4 Neon',
            supportedReasoningEfforts: ['low', 'medium', 'high'],
            defaultReasoningEffort: 'high',
          },
        ],
      },
    })
    const createSpy = vi.spyOn(themesApi, 'createDiySession').mockResolvedValueOnce({
      sessionId: 'side-theme-agy-1',
      workDir: '/tmp',
      title: 'Theme DIY Studio',
      ephemeral: true,
      runtimeProviderId: ANTIGRAVITY_ACP_PROVIDER_ID,
      runtimeModelId: 'gemini-4-neon',
      effortLevel: 'high',
    })
    const connectSpy = vi.spyOn(useChatStore.getState(), 'connectToSession').mockImplementation(() => {})

    await useCustomThemeStore.getState().openStudio({ preferWindow: false })
    expect(createSpy).toHaveBeenCalledWith({
      runtimeProviderId: ANTIGRAVITY_ACP_PROVIDER_ID,
      runtimeModelId: 'gemini-4-neon',
      effortLevel: 'high',
    })
    expect(useSessionRuntimeStore.getState().selections['side-theme-agy-1']).toEqual({
      providerId: ANTIGRAVITY_ACP_PROVIDER_ID,
      modelId: 'gemini-4-neon',
      effortLevel: 'high',
    })

    writeLastComposerEngine('cc-haha')
    createSpy.mockRestore()
    connectSpy.mockRestore()
  })

  it('renders Claude Fable & Opus showcase in empty state and mounts wallpaper/mascot layers when active', () => {
    render(<ThemeDiyStudio visible />)
    const showcase = screen.getByTestId('theme-diy-mascot-showcase')
    expect(within(showcase).getByText(/Claude 大小姐|Lady Claude/)).toBeTruthy()
    expect(within(showcase).getByText(/Claude 妹妹|Claude Tea Party/)).toBeTruthy()

    act(() => {
      paintCustomThemeOverlay({
        id: 'lady-claude',
        baseGround: 'dark',
        windowBackground: '#1B1316',
        compiledTokens: { '--cc-bg': '#1B1316' },
        visuals: {
          wallpaper: { source: 'starlight-study', scope: 'both', opacity: 0.26 },
          mascot: { assetId: 'claude-fable', placement: 'both', opacity: 0.38, scale: 'md' },
        },
      }, { persistCache: false, notifyHost: false })
    })

    const { unmount } = render(
      <>
        <ThemeVisualBackdrop surface="canvas" />
        <ThemeHeroMascot />
      </>,
    )
    expect(screen.getByTestId('theme-wallpaper-ambient-canvas')).toBeTruthy()
    expect(screen.getByTestId('theme-mascot-corner')).toBeTruthy()
    expect(screen.getByTestId('theme-mascot-hero')).toBeTruthy()

    unmount()
    act(() => {
      paintCustomThemeOverlay(null, { persistCache: false, notifyHost: false })
    })
  })
})
