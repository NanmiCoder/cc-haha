import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { THEME_BACKGROUNDS } from '../theme/systemAppearance'

type Listener = (event: { matches: boolean }) => void

/**
 * The shipped index.html carries this meta; jsdom starts without it. It colors
 * the iOS status bar and the Android address bar, which under viewport-fit=cover
 * sit directly against the app's own background.
 */
function installThemeColorMeta() {
  document.querySelector('meta[name="theme-color"]')?.remove()
  const meta = document.createElement('meta')
  meta.setAttribute('name', 'theme-color')
  meta.setAttribute('content', '#000000')
  document.head.appendChild(meta)
}

function readThemeColor(): string | null {
  return document.querySelector('meta[name="theme-color"]')?.getAttribute('content') ?? null
}

/** jsdom ships no matchMedia; the theme layer treats its absence as light. */
function stubMatchMedia(prefersDark: boolean) {
  const listeners = new Set<Listener>()
  Object.defineProperty(window, 'matchMedia', {
    value: () => ({
      matches: prefersDark,
      media: '(prefers-color-scheme: dark)',
      addEventListener: (_type: string, listener: Listener) => listeners.add(listener),
      removeEventListener: (_type: string, listener: Listener) => listeners.delete(listener),
    }),
    configurable: true,
    writable: true,
  })
  return {
    emit: (matches: boolean) => {
      for (const listener of listeners) listener({ matches })
    },
  }
}

afterEach(() => {
  Reflect.deleteProperty(window as unknown as Record<string, unknown>, 'matchMedia')
  document.querySelector('meta[name="theme-color"]')?.remove()
})

describe('uiStore theme handling', () => {
  beforeEach(() => {
    vi.resetModules()
    window.localStorage.clear()
    document.documentElement.removeAttribute('data-theme')
    document.documentElement.style.colorScheme = ''
    installThemeColorMeta()
  })

  it('defaults new installs to the pure white theme', async () => {
    const { initializeTheme, useUIStore } = await import('./uiStore')

    expect(useUIStore.getState().theme).toBe('white')
    initializeTheme()
    expect(document.documentElement.getAttribute('data-theme')).toBe('white')
    expect(document.documentElement.style.colorScheme).toBe('light')
  })

  it('hydrates and applies the pure white theme as a light color scheme', async () => {
    window.localStorage.setItem('cc-haha-theme', 'white')

    const { initializeTheme, useUIStore } = await import('./uiStore')

    expect(useUIStore.getState().theme).toBe('white')
    initializeTheme()
    expect(document.documentElement.getAttribute('data-theme')).toBe('white')
    expect(document.documentElement.style.colorScheme).toBe('light')
  })

  it('cycles between light and dark palettes and wraps back to light', async () => {
    const { useUIStore } = await import('./uiStore')

    const cycle = ['dark', 'white']
    for (const expected of cycle) {
      useUIStore.getState().toggleTheme()
      expect(useUIStore.getState().theme).toBe(expected)
    }
  })

  it('reports matching colorScheme for dark and light palettes', async () => {
    const { useUIStore } = await import('./uiStore')

    useUIStore.setState({ followSystemTheme: false })
    useUIStore.getState().setTheme('dark')
    expect(document.documentElement.getAttribute('data-theme')).toBe('dark')
    expect(document.documentElement.style.colorScheme).toBe('dark')

    useUIStore.getState().setTheme('white')
    expect(document.documentElement.getAttribute('data-theme')).toBe('white')
    expect(document.documentElement.style.colorScheme).toBe('light')
  })

  // Under viewport-fit=cover the page runs under the status bar, so a stale
  // theme-color reads as a mismatched band above the header on every switch.
  it('repaints the browser chrome for every palette', async () => {
    const { useUIStore } = await import('./uiStore')
    useUIStore.setState({ followSystemTheme: false })

    for (const [theme, background] of Object.entries(THEME_BACKGROUNDS)) {
      useUIStore.getState().setTheme(theme as keyof typeof THEME_BACKGROUNDS)
      expect(readThemeColor(), `${theme} left the browser chrome unpainted`).toBe(background)
    }
  })

  it('applies a theme even when the document carries no theme-color meta', async () => {
    document.querySelector('meta[name="theme-color"]')?.remove()

    const { useUIStore } = await import('./uiStore')
    useUIStore.setState({ followSystemTheme: false })
    useUIStore.getState().setTheme('dark')

    expect(document.documentElement.getAttribute('data-theme')).toBe('dark')
  })

  it('retains dark across a restart and round trips with light', async () => {
    const first = await import('./uiStore')
    first.useUIStore.getState().setFollowSystemTheme(false)
    first.useUIStore.getState().setTheme('dark')
    expect(window.localStorage.getItem('cc-haha-theme')).toBe('dark')
    first.teardownTheme()

    vi.resetModules()
    const restarted = await import('./uiStore')
    restarted.initializeTheme()
    expect(restarted.useUIStore.getState().theme).toBe('dark')
    expect(document.documentElement.style.colorScheme).toBe('dark')
    expect(readThemeColor()).toBe('#181818')

    restarted.useUIStore.getState().setTheme('white')
    expect(document.documentElement.getAttribute('data-theme')).toBe('white')
    expect(document.documentElement.style.colorScheme).toBe('light')
    expect(readThemeColor()).toBe('#FFFFFF')

    restarted.useUIStore.getState().setTheme('dark')
    expect(document.documentElement.getAttribute('data-theme')).toBe('dark')
    expect(readThemeColor()).toBe('#181818')
    restarted.teardownTheme()
  })

  it('sends the dark ground and dark appearance to the native host', async () => {
    const setApplied = vi.fn().mockResolvedValue(undefined)
    vi.doMock('../lib/desktopHost', () => ({ desktopHost: { appearance: { setApplied } } }))
    try {
      const { useUIStore } = await import('./uiStore')
      await vi.dynamicImportSettled()
      useUIStore.setState({ followSystemTheme: false })
      useUIStore.getState().setTheme('dark')
      await vi.dynamicImportSettled()
      expect(setApplied).toHaveBeenLastCalledWith({
        isDark: true,
        background: '#181818',
        lightBackground: '#FFFFFF',
        darkBackground: '#181818',
        followSystem: false,
      })
    } finally {
      vi.doUnmock('../lib/desktopHost')
    }
  })

  it('reports the dark preference to the host while a light system is active', async () => {
    const setApplied = vi.fn().mockResolvedValue(undefined)
    vi.doMock('../lib/desktopHost', () => ({ desktopHost: { appearance: { setApplied } } }))
    try {
      stubMatchMedia(false)
      const { useUIStore } = await import('./uiStore')
      await vi.dynamicImportSettled()
      useUIStore.setState({ followSystemTheme: true, lightTheme: 'white', theme: 'white' })
      useUIStore.getState().setTheme('dark')
      await vi.dynamicImportSettled()
      expect(setApplied).toHaveBeenLastCalledWith({
        isDark: false,
        background: '#FFFFFF',
        lightBackground: '#FFFFFF',
        darkBackground: '#181818',
        followSystem: true,
      })
    } finally {
      vi.doUnmock('../lib/desktopHost')
    }
  })
})

describe('uiStore following the system appearance', () => {
  beforeEach(() => {
    vi.resetModules()
    window.localStorage.clear()
    document.documentElement.removeAttribute('data-theme')
    document.documentElement.style.colorScheme = ''
    installThemeColorMeta()
  })

  it('starts a fresh install on the dark theme when the OS is dark', async () => {
    // The reported bug: at night the app opened white and had to be switched
    // by hand every time.
    stubMatchMedia(true)

    const { initializeTheme, useUIStore, teardownTheme } = await import('./uiStore')

    expect(useUIStore.getState().followSystemTheme).toBe(true)
    expect(useUIStore.getState().theme).toBe('dark')

    initializeTheme()
    expect(document.documentElement.getAttribute('data-theme')).toBe('dark')
    expect(document.documentElement.style.colorScheme).toBe('dark')
    teardownTheme()
  })

  it('leaves an existing install on its fixed theme', async () => {
    window.localStorage.setItem('cc-haha-theme', 'white')
    stubMatchMedia(true)

    const { useUIStore } = await import('./uiStore')

    expect(useUIStore.getState().followSystemTheme).toBe(false)
    expect(useUIStore.getState().theme).toBe('white')
  })

  it('repaints when the OS flips while the app is open', async () => {
    const media = stubMatchMedia(false)

    const { initializeTheme, useUIStore, teardownTheme } = await import('./uiStore')
    initializeTheme()
    expect(useUIStore.getState().theme).toBe('white')

    media.emit(true)
    expect(useUIStore.getState().theme).toBe('dark')
    expect(document.documentElement.getAttribute('data-theme')).toBe('dark')

    media.emit(false)
    expect(useUIStore.getState().theme).toBe('white')
    expect(document.documentElement.getAttribute('data-theme')).toBe('white')
    teardownTheme()
  })

  it('ignores OS flips once the user opts out', async () => {
    const media = stubMatchMedia(false)

    const { initializeTheme, useUIStore, teardownTheme } = await import('./uiStore')
    initializeTheme()
    useUIStore.getState().setFollowSystemTheme(false)

    media.emit(true)
    expect(useUIStore.getState().theme).toBe('white')
    teardownTheme()
  })

  it('freezes the theme on screen when the switch is turned off', async () => {
    stubMatchMedia(true)

    const { initializeTheme, useUIStore, teardownTheme } = await import('./uiStore')
    initializeTheme()
    expect(useUIStore.getState().theme).toBe('dark')

    useUIStore.getState().setFollowSystemTheme(false)
    expect(useUIStore.getState().theme).toBe('dark')
    expect(window.localStorage.getItem('cc-haha-theme')).toBe('dark')
    expect(window.localStorage.getItem('cc-haha-follow-system-theme')).toBe('0')
    teardownTheme()
  })

  it('stores a light pick as the light half without overriding a dark OS', async () => {
    stubMatchMedia(true)

    const { initializeTheme, useUIStore, teardownTheme } = await import('./uiStore')
    initializeTheme()

    useUIStore.getState().setTheme('white')

    expect(useUIStore.getState().theme).toBe('dark')
    expect(useUIStore.getState().lightTheme).toBe('white')
    expect(window.localStorage.getItem('cc-haha-light-theme')).toBe('white')
    teardownTheme()
  })

  it('stores a dark pick as the dark half without overriding a light OS', async () => {
    stubMatchMedia(false)

    const { initializeTheme, useUIStore, teardownTheme } = await import('./uiStore')
    initializeTheme()

    useUIStore.getState().setTheme('dark')

    expect(useUIStore.getState().theme).toBe('white')
    expect(useUIStore.getState().darkTheme).toBe('dark')
    expect(window.localStorage.getItem('cc-haha-dark-theme')).toBe('dark')
    teardownTheme()
  })

  it('applies a light pick immediately when the OS is already light', async () => {
    stubMatchMedia(false)

    const { initializeTheme, useUIStore, teardownTheme } = await import('./uiStore')
    initializeTheme()

    useUIStore.getState().setTheme('white')

    expect(useUIStore.getState().theme).toBe('white')
    expect(document.documentElement.getAttribute('data-theme')).toBe('white')
    teardownTheme()
  })

  it('remembers dark for system flips and a restarted dark session', async () => {
    const media = stubMatchMedia(false)
    const first = await import('./uiStore')
    first.initializeTheme()
    first.useUIStore.getState().setTheme('white')
    first.useUIStore.getState().setTheme('dark')
    expect(first.useUIStore.getState().theme).toBe('white')
    expect(window.localStorage.getItem('cc-haha-dark-theme')).toBe('dark')

    media.emit(true)
    expect(first.useUIStore.getState().theme).toBe('dark')
    expect(document.documentElement.style.colorScheme).toBe('dark')
    media.emit(false)
    expect(first.useUIStore.getState().theme).toBe('white')
    expect(document.documentElement.style.colorScheme).toBe('light')
    first.teardownTheme()

    vi.resetModules()
    stubMatchMedia(true)
    const restarted = await import('./uiStore')
    restarted.initializeTheme()
    expect(restarted.useUIStore.getState()).toMatchObject({ theme: 'dark', darkTheme: 'dark', lightTheme: 'white', followSystemTheme: true })
    expect(readThemeColor()).toBe('#181818')
    restarted.teardownTheme()
  })

  it('rehydrates the switch and the light half after a restart', async () => {
    stubMatchMedia(false)

    const first = await import('./uiStore')
    first.initializeTheme()
    first.useUIStore.getState().setTheme('white')
    first.teardownTheme()

    vi.resetModules()
    stubMatchMedia(true)
    const recreated = await import('./uiStore')

    expect(recreated.useUIStore.getState().followSystemTheme).toBe(true)
    expect(recreated.useUIStore.getState().lightTheme).toBe('white')
    expect(recreated.useUIStore.getState().theme).toBe('dark')
  })

  it('releases the switch when the theme is cycled by hand', async () => {
    const media = stubMatchMedia(false)

    const { initializeTheme, useUIStore, teardownTheme } = await import('./uiStore')
    initializeTheme()
    expect(useUIStore.getState().followSystemTheme).toBe(true)

    // white -> dark, the next palette in the rotation.
    useUIStore.getState().toggleTheme()

    expect(useUIStore.getState().followSystemTheme).toBe(false)
    media.emit(false)
    expect(useUIStore.getState().theme).toBe('dark')
    teardownTheme()
  })

  it('drops the OS listener from a previous initialize', async () => {
    const media = stubMatchMedia(false)

    const { initializeTheme, useUIStore, teardownTheme } = await import('./uiStore')
    initializeTheme()
    teardownTheme()

    media.emit(true)
    expect(useUIStore.getState().theme).toBe('white')
  })

  it('does not revive the switch from a window whose store went stale', async () => {
    const media = stubMatchMedia(false)

    const { initializeTheme, useUIStore, teardownTheme } = await import('./uiStore')
    initializeTheme()
    expect(useUIStore.getState().followSystemTheme).toBe(true)

    // Another window opted out; only storage reflects it.
    window.localStorage.setItem('cc-haha-follow-system-theme', '0')

    media.emit(true)

    expect(window.localStorage.getItem('cc-haha-follow-system-theme')).toBe('0')
    expect(useUIStore.getState().theme).toBe('white')
    teardownTheme()
  })

  it('picks up the ground preferences another window chose', async () => {
    const media = stubMatchMedia(true)

    const { initializeTheme, useUIStore, teardownTheme } = await import('./uiStore')
    initializeTheme()
    expect(useUIStore.getState().theme).toBe('dark')

    window.localStorage.setItem('cc-haha-light-theme', 'white')
    window.localStorage.setItem('cc-haha-dark-theme', 'dark')

    media.emit(false)
    expect(useUIStore.getState().theme).toBe('white')
    expect(useUIStore.getState().lightTheme).toBe('white')

    media.emit(true)
    expect(useUIStore.getState().theme).toBe('dark')
    expect(useUIStore.getState().darkTheme).toBe('dark')
    teardownTheme()
  })

  it('catches up when another window changes the appearance', async () => {
    stubMatchMedia(false)

    const { initializeTheme, useUIStore, teardownTheme } = await import('./uiStore')
    initializeTheme()
    expect(useUIStore.getState().theme).toBe('white')

    window.localStorage.setItem('cc-haha-follow-system-theme', '0')
    window.localStorage.setItem('cc-haha-theme', 'dark')
    window.dispatchEvent(new StorageEvent('storage', { key: 'cc-haha-theme' }))

    expect(useUIStore.getState().theme).toBe('dark')
    expect(document.documentElement.getAttribute('data-theme')).toBe('dark')
    expect(readThemeColor()).toBe(THEME_BACKGROUNDS.dark)
    teardownTheme()
  })

  it('ignores storage events for unrelated keys', async () => {
    stubMatchMedia(false)

    const { initializeTheme, useUIStore, teardownTheme } = await import('./uiStore')
    initializeTheme()

    window.localStorage.setItem('cc-haha-theme', 'dark')
    window.dispatchEvent(new StorageEvent('storage', { key: 'cc-haha-open-tabs' }))

    expect(useUIStore.getState().theme).toBe('white')
    teardownTheme()
  })
})

describe('uiStore settings tab persistence', () => {
  beforeEach(() => {
    vi.resetModules()
    window.localStorage.clear()
  })

  it('hydrates the last selected Settings tab after the renderer store is recreated', async () => {
    const first = await import('./uiStore')

    first.useUIStore.getState().setActiveSettingsTab('general')

    expect(window.localStorage.getItem('cc-haha-active-settings-tab')).toBe('general')

    vi.resetModules()
    const recreated = await import('./uiStore')

    expect(recreated.useUIStore.getState().activeSettingsTab).toBe('general')
  })

  it('persists the pets Settings tab', async () => {
    const first = await import('./uiStore')

    first.useUIStore.getState().setActiveSettingsTab('pets')

    expect(window.localStorage.getItem('cc-haha-active-settings-tab')).toBe('pets')

    vi.resetModules()
    const recreated = await import('./uiStore')

    expect(recreated.useUIStore.getState().activeSettingsTab).toBe('pets')
  })

  it('ignores an invalid persisted Settings tab', async () => {
    window.localStorage.setItem('cc-haha-active-settings-tab', 'not-a-settings-tab')

    const { useUIStore } = await import('./uiStore')

    expect(useUIStore.getState().activeSettingsTab).toBe('providers')
  })

  it('lands a stale persisted Trace entry on General, where the capture toggle moved', async () => {
    window.localStorage.setItem('cc-haha-active-settings-tab', 'trace')

    const { useUIStore } = await import('./uiStore')

    expect(useUIStore.getState().activeSettingsTab).toBe('general')
  })
})

describe('uiStore new-session draft navigation', () => {
  // An empty draft is only a seed: "New session" in another project has to
  // land there. It used to keep the first project, which was usually the
  // project-less draft made at launch before the tabs were restored.
  it('moves an empty draft to the requested project in place', async () => {
    vi.resetModules()
    const { useUIStore } = await import('./uiStore')
    useUIStore.getState().startNewSessionDraft('/workspace/first')
    const draft = useUIStore.getState().newSessionDraft!
    expect(draft).toMatchObject({ workDir: '/workspace/first', hasContent: false })

    useUIStore.getState().startNewSessionDraft('/workspace/other')
    // Same revision: the composer is moved, not remounted, so its mode and
    // permission picks survive.
    expect(useUIStore.getState().newSessionDraft).toEqual({ ...draft, workDir: '/workspace/other' })

    // No target (a page with no chat of its own) returns to the draft as it is.
    useUIStore.getState().startNewSessionDraft()
    expect(useUIStore.getState().newSessionDraft?.workDir).toBe('/workspace/other')
    useUIStore.setState({ newSessionDraft: null })
  })

  it('keeps the project of a draft holding unsent content', async () => {
    vi.resetModules()
    const { useUIStore } = await import('./uiStore')
    useUIStore.getState().startNewSessionDraft('/workspace/first')
    const { revision } = useUIStore.getState().newSessionDraft!
    useUIStore.getState().setNewSessionDraftContent(revision, true)
    const draft = useUIStore.getState().newSessionDraft
    expect(draft).toMatchObject({ workDir: '/workspace/first', hasContent: true })

    useUIStore.getState().startNewSessionDraft('/workspace/other')
    expect(useUIStore.getState().newSessionDraft).toBe(draft)

    // Emptied again, it follows the next request.
    useUIStore.getState().setNewSessionDraftContent(revision, false)
    useUIStore.getState().startNewSessionDraft('/workspace/other')
    expect(useUIStore.getState().newSessionDraft).toMatchObject({ workDir: '/workspace/other', revision })
    useUIStore.setState({ newSessionDraft: null })
  })

  it('ignores a content report from a composer of an older draft', async () => {
    vi.resetModules()
    const { useUIStore } = await import('./uiStore')
    useUIStore.getState().startNewSessionDraft('/workspace/first')
    const first = useUIStore.getState().newSessionDraft!
    // Successful first send consumes this draft. The next request is a new chat.
    useUIStore.setState({ newSessionDraft: null })
    useUIStore.getState().startNewSessionDraft('/workspace/next')
    const next = useUIStore.getState().newSessionDraft!
    expect(next.workDir).toBe('/workspace/next')
    expect(next.revision).not.toBe(first.revision)

    useUIStore.getState().setNewSessionDraftContent(first.revision, true)
    expect(useUIStore.getState().newSessionDraft).toBe(next)
    useUIStore.setState({ newSessionDraft: null })
  })
})

describe('uiStore prompt history navigation', () => {
  beforeEach(() => {
    vi.resetModules()
    window.localStorage.clear()
  })

  it('defaults to enabled for existing installations and persists both choices locally', async () => {
    const first = await import('./uiStore')
    expect(first.useUIStore.getState().promptHistoryNavigationEnabled).toBe(true)
    first.useUIStore.getState().setPromptHistoryNavigationEnabled(false)
    vi.resetModules()
    const reloaded = await import('./uiStore')
    expect(reloaded.useUIStore.getState().promptHistoryNavigationEnabled).toBe(false)
    reloaded.useUIStore.getState().setPromptHistoryNavigationEnabled(true)
    vi.resetModules()
    expect((await import('./uiStore')).useUIStore.getState().promptHistoryNavigationEnabled).toBe(true)
  })

  it('ignores an unknown stored value', async () => {
    window.localStorage.setItem('cc-haha-prompt-history-navigation', 'bad')
    expect((await import('./uiStore')).useUIStore.getState().promptHistoryNavigationEnabled).toBe(true)
  })
})

describe('uiStore primary sidebar position persistence', () => {
  beforeEach(() => {
    vi.resetModules()
    window.localStorage.clear()
  })

  it('defaults to left, persists right, and rehydrates across store reloads', async () => {
    const first = await import('./uiStore')
    expect(first.useUIStore.getState().sidebarPosition).toBe('left')

    first.useUIStore.getState().setSidebarPosition('right')
    expect(first.useUIStore.getState().sidebarPosition).toBe('right')
    expect(window.localStorage.getItem('cc-haha-sidebar-position')).toBe('right')

    vi.resetModules()
    const reloaded = await import('./uiStore')
    expect(reloaded.useUIStore.getState().sidebarPosition).toBe('right')

    reloaded.useUIStore.getState().setSidebarPosition('left')
    expect(window.localStorage.getItem('cc-haha-sidebar-position')).toBe('left')
  })

  it('falls back to left when storage holds an invalid value', async () => {
    window.localStorage.setItem('cc-haha-sidebar-position', 'bottom')
    const { useUIStore } = await import('./uiStore')
    expect(useUIStore.getState().sidebarPosition).toBe('left')
  })
})
