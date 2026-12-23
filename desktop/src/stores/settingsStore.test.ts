import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ApiError } from '../api/client'
import type { Locale } from '../i18n/locale'
import terminalSettingsV1 from '../test/fixtures/terminal-settings-v1.json'
import { browserHost } from '../lib/desktopHost/browserHost'

function createDeferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise
    reject = rejectPromise
  })
  return { promise, resolve, reject }
}

function mockSystemLanguages(languages: string[], language = languages[0] ?? '') {
  vi.spyOn(window.navigator, 'languages', 'get').mockReturnValue(languages)
  vi.spyOn(window.navigator, 'language', 'get').mockReturnValue(language)
}

describe('settingsStore locale defaults', () => {
  beforeEach(() => {
    vi.restoreAllMocks()
    vi.resetModules()
    window.localStorage.clear()
  })

  afterEach(() => {
    delete window.desktopHost
  })

  it.each([
    ['en-GB', 'en'],
    ['zh-CN', 'zh'],
    ['zh-SG', 'zh'],
    ['zh-Hant', 'zh-TW'],
    ['zh-HK', 'zh-TW'],
    ['ja-JP', 'jp'],
    ['ko-KR', 'kr'],
  ] as const)('maps the system language %s to %s', async (systemLanguage, expectedLocale) => {
    mockSystemLanguages([systemLanguage])

    const { useSettingsStore } = await import('./settingsStore')

    expect(useSettingsStore.getState().locale).toBe(expectedLocale)
  })

  it('uses the first supported language in the system preference list', async () => {
    mockSystemLanguages(['fr-FR', 'ja-JP', 'en-US'])

    const { useSettingsStore } = await import('./settingsStore')

    expect(useSettingsStore.getState().locale).toBe('jp')
  })

  it('defaults to English when no system language is supported', async () => {
    mockSystemLanguages(['fr-FR', 'de-DE'])

    const { useSettingsStore } = await import('./settingsStore')

    expect(useSettingsStore.getState().locale).toBe('en')
  })

  it('keeps a stored locale override', async () => {
    mockSystemLanguages(['en-US'])
    window.localStorage.setItem('cc-haha-locale', 'zh-TW')

    const { useSettingsStore } = await import('./settingsStore')

    expect(useSettingsStore.getState().locale).toBe('zh-TW')
    expect(document.documentElement.lang).toBe('zh-TW')

    useSettingsStore.getState().setLocale('jp')

    expect(window.localStorage.getItem('cc-haha-locale')).toBe('jp')
    expect(document.documentElement.lang).toBe('ja')
  })

  it('persists a manual desktop choice and restores it after a simulated restart', async () => {
    mockSystemLanguages(['zh-CN'])
    const setLocalePreference = vi.fn().mockResolvedValue(undefined)
    window.desktopHost = {
      ...browserHost,
      kind: 'electron',
      isDesktop: true,
      app: {
        ...browserHost.app,
        setLocalePreference,
      },
    }

    const firstLoad = await import('./settingsStore')
    firstLoad.useSettingsStore.getState().setLocale('jp')

    await vi.waitFor(() => {
      expect(setLocalePreference).toHaveBeenCalledWith('jp')
    })
    expect(window.localStorage.getItem('cc-haha-locale')).toBe('jp')

    vi.resetModules()
    mockSystemLanguages(['ko-KR'])
    const restarted = await import('./settingsStore')

    expect(restarted.useSettingsStore.getState().locale).toBe('jp')
    expect(document.documentElement.lang).toBe('ja')
  })

  it('keeps the local choice when desktop persistence fails', async () => {
    mockSystemLanguages(['en-US'])
    const persistenceError = new Error('disk unavailable')
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {})
    window.desktopHost = {
      ...browserHost,
      kind: 'electron',
      isDesktop: true,
      app: {
        ...browserHost.app,
        setLocalePreference: vi.fn().mockRejectedValue(persistenceError),
      },
    }

    const { useSettingsStore } = await import('./settingsStore')
    useSettingsStore.getState().setLocale('kr')

    await vi.waitFor(() => {
      expect(consoleError).toHaveBeenCalledWith(
        '[desktop] Failed to persist locale preference',
        persistenceError,
      )
    })
    expect(useSettingsStore.getState().locale).toBe('kr')
    expect(window.localStorage.getItem('cc-haha-locale')).toBe('kr')
  })

  it('applies a locale event from another desktop window', async () => {
    mockSystemLanguages(['en-US'])
    let emitLocale: ((locale: Locale) => void) | undefined
    window.desktopHost = {
      ...browserHost,
      kind: 'electron',
      isDesktop: true,
      app: {
        ...browserHost.app,
        getLocalePreference: vi.fn().mockResolvedValue('en'),
        onLocaleChanged: vi.fn(async (handler) => {
          emitLocale = handler
          return () => {}
        }),
      },
    }

    const { useSettingsStore } = await import('./settingsStore')
    const { initializeLocale } = await import('../i18n/locale')
    await initializeLocale(window.desktopHost.app)

    emitLocale?.('zh-TW')

    expect(useSettingsStore.getState().locale).toBe('zh-TW')
    expect(document.documentElement.lang).toBe('zh-TW')
  })
})

describe('settingsStore effort default', () => {
  it('starts at low before the server value loads', async () => {
    vi.resetModules()
    const { useSettingsStore } = await import('./settingsStore')

    expect(useSettingsStore.getState().effortLevel).toBe('low')
  })
})

describe('settingsStore UI zoom', () => {
  beforeEach(() => {
    vi.resetModules()
    window.localStorage.clear()
    document.documentElement.removeAttribute('data-app-zoom-percent')
    document.documentElement.style.removeProperty('--app-zoom')
    document.body.style.removeProperty('zoom')
  })

  it('hydrates from the app zoom storage key', async () => {
    window.localStorage.setItem('cc-haha-app-zoom', '1.25')

    const { useSettingsStore } = await import('./settingsStore')

    expect(useSettingsStore.getState().uiZoom).toBe(1.25)
  })

  it('applies and persists UI zoom changes through the shared app zoom controller', async () => {
    const { useSettingsStore } = await import('./settingsStore')

    useSettingsStore.getState().setUiZoom(1.25)

    await vi.waitFor(() => {
      expect(window.localStorage.getItem('cc-haha-app-zoom')).toBe('1.25')
    })
    expect(useSettingsStore.getState().uiZoom).toBe(1.25)
    expect(document.documentElement.getAttribute('data-app-zoom-percent')).toBe('125')
  })

  it('clamps UI zoom changes to the supported range', async () => {
    const { useSettingsStore } = await import('./settingsStore')

    useSettingsStore.getState().setUiZoom(9)

    await vi.waitFor(() => {
      expect(window.localStorage.getItem('cc-haha-app-zoom')).toBe('2')
    })
    expect(useSettingsStore.getState().uiZoom).toBe(2)
  })
})

describe('settingsStore Auto mode consent', () => {
  beforeEach(() => {
    vi.resetModules()
    vi.clearAllMocks()
  })

  it('persists first-use Auto consent in user settings', async () => {
    const updateUser = vi.fn().mockResolvedValue({})
    vi.doMock('../api/settings', () => ({
      settingsApi: {
        getUser: vi.fn(),
        updateUser,
        getPermissionMode: vi.fn(),
        setPermissionMode: vi.fn(),
        getCliLauncherStatus: vi.fn(),
      },
    }))

    const { useSettingsStore } = await import('./settingsStore')

    await useSettingsStore.getState().acceptAutoModeOptIn()

    expect(updateUser).toHaveBeenCalledWith({ skipAutoPermissionPrompt: true })
    expect(useSettingsStore.getState().autoModeOptInAccepted).toBe(true)
  })
})

describe('settingsStore lean mode preference', () => {
  function installSettingsFixture(user: Record<string, unknown> = {}, updateUser = vi.fn().mockResolvedValue({ ok: true })) {
    vi.doMock('../api/settings', () => ({
      settingsApi: {
        getUser: vi.fn(async () => ({ ...user })),
        updateUser,
        getPermissionMode: vi.fn().mockResolvedValue({ mode: 'default' }),
      },
    }))
    vi.doMock('../api/models', () => ({
      modelsApi: {
        list: vi.fn().mockResolvedValue({ models: [] }),
        getCurrent: vi.fn().mockResolvedValue({ model: null }),
        getEffort: vi.fn().mockResolvedValue({ level: 'medium' }),
      },
    }))
    vi.doMock('../api/h5Access', () => ({
      h5AccessApi: { get: vi.fn().mockResolvedValue({ settings: { enabled: false } }) },
    }))
    return updateUser
  }

  beforeEach(() => {
    vi.resetModules()
    vi.clearAllMocks()
    window.localStorage.clear()
  })

  it('migrates an old fixture to off and restores an explicitly saved choice after restart', async () => {
    const user: Record<string, unknown> = { unknownFuturePreference: { keep: true } }
    const updateUser = vi.fn(async (patch: Record<string, unknown>) => {
      Object.assign(user, patch)
      return { ok: true }
    })
    installSettingsFixture(user, updateUser)
    const { useSettingsStore } = await import('./settingsStore')
    await useSettingsStore.getState().fetchAll()
    expect(useSettingsStore.getState().leanModeEnabled).toBe(false)
    expect(updateUser).not.toHaveBeenCalled()
    await useSettingsStore.getState().setLeanModeEnabled(true)
    vi.resetModules()
    const restarted = await import('./settingsStore')
    await restarted.useSettingsStore.getState().fetchAll()
    expect(restarted.useSettingsStore.getState().leanModeEnabled).toBe(true)
    expect(user).toEqual({ unknownFuturePreference: { keep: true }, leanModeEnabled: true })
    await restarted.useSettingsStore.getState().setLeanModeEnabled(false)
    expect(updateUser).toHaveBeenLastCalledWith({ leanModeEnabled: false })
  })
  it('does not change availability when a save fails', async () => {
    installSettingsFixture({ leanModeEnabled: true }, vi.fn().mockRejectedValue(new Error('fixture failure')))
    const { useSettingsStore } = await import('./settingsStore')
    await useSettingsStore.getState().fetchAll()
    await expect(useSettingsStore.getState().setLeanModeEnabled(false)).rejects.toThrow('fixture failure')
    expect(useSettingsStore.getState().leanModeEnabled).toBe(true)
  })
  it('does not let an earlier settings fetch overwrite a completed save', async () => {
    installSettingsFixture({ leanModeEnabled: false })
    const { settingsApi } = await import('../api/settings')
    let finishRead!: (value: Record<string, unknown>) => void
    vi.mocked(settingsApi.getUser).mockImplementationOnce(() => new Promise(resolve => { finishRead = resolve }))
    const { useSettingsStore } = await import('./settingsStore')
    const fetch = useSettingsStore.getState().fetchAll()
    await useSettingsStore.getState().setLeanModeEnabled(true)
    finishRead({ leanModeEnabled: false })
    await fetch
    expect(useSettingsStore.getState().leanModeEnabled).toBe(true)
  })
  it('serializes overlapping saves and publishes only persisted choices', async () => {
    let finishFirst!: () => void
    const updateUser = vi.fn()
      .mockImplementationOnce(() => new Promise<void>(resolve => { finishFirst = resolve }))
      .mockResolvedValue({ ok: true })
    installSettingsFixture({}, updateUser)
    const { useSettingsStore } = await import('./settingsStore')
    const first = useSettingsStore.getState().setLeanModeEnabled(true)
    const second = useSettingsStore.getState().setLeanModeEnabled(false)
    await Promise.resolve()
    expect(updateUser).toHaveBeenCalledTimes(1)
    expect(useSettingsStore.getState().leanModeEnabled).toBe(false)
    finishFirst()
    await Promise.all([first, second])
    expect(updateUser.mock.calls).toEqual([[{ leanModeEnabled: true }], [{ leanModeEnabled: false }]])
    expect(useSettingsStore.getState().leanModeEnabled).toBe(false)
  })
})

describe('settingsStore automatic update preference', () => {
  function installSettingsFixture(user: Record<string, unknown> = {}, updateUser = vi.fn().mockResolvedValue({ ok: true })) {
    vi.doMock('../api/settings', () => ({
      settingsApi: {
        getUser: vi.fn(async () => ({ ...user })),
        updateUser,
        getPermissionMode: vi.fn().mockResolvedValue({ mode: 'default' }),
      },
    }))
    vi.doMock('../api/models', () => ({
      modelsApi: {
        list: vi.fn().mockResolvedValue({ models: [] }),
        getCurrent: vi.fn().mockResolvedValue({ model: null }),
        getEffort: vi.fn().mockResolvedValue({ level: 'medium' }),
      },
    }))
    vi.doMock('../api/h5Access', () => ({
      h5AccessApi: { get: vi.fn().mockResolvedValue({ settings: { enabled: false } }) },
    }))
    return updateUser
  }

  beforeEach(() => {
    vi.resetModules()
    vi.clearAllMocks()
    window.localStorage.clear()
  })

  it('upgrades an old settings fixture without the preference to enabled', async () => {
    const original = { unknownFuturePreference: { keep: true }, updateProxy: { mode: 'system' } }
    const updateUser = installSettingsFixture(original)
    const { useSettingsStore } = await import('./settingsStore')

    expect(useSettingsStore.getState().autoUpdateEnabled).toBe(true)
    await useSettingsStore.getState().fetchAll()

    expect(useSettingsStore.getState().autoUpdateEnabled).toBe(true)
    expect(updateUser).not.toHaveBeenCalled()
    expect(original).toEqual({ unknownFuturePreference: { keep: true }, updateProxy: { mode: 'system' } })
  })

  it('persists disabled automatic updates and restores them on the next store startup', async () => {
    const user: Record<string, unknown> = { unknownFuturePreference: 'keep' }
    const updateUser = vi.fn(async (patch: Record<string, unknown>) => {
      Object.assign(user, patch)
      return { ok: true }
    })
    installSettingsFixture(user, updateUser)
    const { useSettingsStore } = await import('./settingsStore')
    await useSettingsStore.getState().fetchAll()
    await useSettingsStore.getState().setAutoUpdateEnabled(false)

    expect(updateUser).toHaveBeenCalledWith({ autoUpdateEnabled: false })
    expect(useSettingsStore.getState().autoUpdateEnabled).toBe(false)

    vi.resetModules()
    const restarted = await import('./settingsStore')
    await restarted.useSettingsStore.getState().fetchAll()

    expect(restarted.useSettingsStore.getState().autoUpdateEnabled).toBe(false)
    expect(user).toEqual({ unknownFuturePreference: 'keep', autoUpdateEnabled: false })
    await restarted.useSettingsStore.getState().setAutoUpdateEnabled(true)
    expect(updateUser).toHaveBeenLastCalledWith({ autoUpdateEnabled: true })
  })

  it.each([true, false])('rolls back to the persisted value %s when saving fails', async previous => {
    const failure = new Error('fixture write failed')
    const updateUser = vi.fn().mockRejectedValue(failure)
    installSettingsFixture({ autoUpdateEnabled: previous }, updateUser)
    const { useSettingsStore } = await import('./settingsStore')
    await useSettingsStore.getState().fetchAll()
    const saving = useSettingsStore.getState().setAutoUpdateEnabled(!previous)

    expect(useSettingsStore.getState().autoUpdateEnabled).toBe(!previous)
    await expect(saving).rejects.toBe(failure)
    expect(useSettingsStore.getState().autoUpdateEnabled).toBe(previous)
  })

  it('keeps overlapping saves ordered and does not restore a stale failed choice', async () => {
    let rejectFirst!: (error: Error) => void
    const updateUser = vi.fn()
      .mockImplementationOnce(() => new Promise((_resolve, reject) => { rejectFirst = reject }))
      .mockResolvedValueOnce({ ok: true })
    installSettingsFixture({}, updateUser)
    const { useSettingsStore } = await import('./settingsStore')
    const first = useSettingsStore.getState().setAutoUpdateEnabled(false)
    const firstRejected = expect(first).rejects.toThrow('fixture first save failed')
    await vi.waitFor(() => expect(updateUser).toHaveBeenCalledTimes(1))
    const second = useSettingsStore.getState().setAutoUpdateEnabled(true)
    rejectFirst(new Error('fixture first save failed'))
    await firstRejected
    await second

    expect(updateUser.mock.calls).toEqual([[{ autoUpdateEnabled: false }], [{ autoUpdateEnabled: true }]])
    expect(useSettingsStore.getState().autoUpdateEnabled).toBe(true)
  })

  it.each(['load-before-save', 'load-during-save', 'load-during-save-completes-after-save'] as const)('does not let %s restore automatic updates from a stale settings response', async timing => {
    let finishSave!: () => void
    let finishRead!: (settings: Record<string, unknown>) => void
    const user: Record<string, unknown> = { autoUpdateEnabled: true }
    const updateUser = vi.fn()
      .mockImplementationOnce(async (patch: Record<string, unknown>) => {
        await new Promise<void>(resolve => { finishSave = resolve })
        Object.assign(user, patch)
        return { ok: true }
      })
      .mockRejectedValueOnce(new Error('fixture later save failed'))
    installSettingsFixture(user, updateUser)
    const { useSettingsStore } = await import('./settingsStore')
    const { settingsApi } = await import('../api/settings')
    await useSettingsStore.getState().fetchAll()
    vi.mocked(settingsApi.getUser).mockImplementationOnce(() => new Promise(resolve => { finishRead = resolve }))
    let loading: Promise<void>
    let saving: Promise<void>
    if (timing === 'load-before-save') {
      loading = useSettingsStore.getState().fetchAll()
      saving = useSettingsStore.getState().setAutoUpdateEnabled(false)
      await vi.waitFor(() => expect(updateUser).toHaveBeenCalledTimes(1))
      finishSave()
      await saving
      finishRead({ autoUpdateEnabled: true })
      await loading
    } else {
      saving = useSettingsStore.getState().setAutoUpdateEnabled(false)
      await vi.waitFor(() => expect(updateUser).toHaveBeenCalledTimes(1))
      loading = useSettingsStore.getState().fetchAll()
      if (timing === 'load-during-save-completes-after-save') {
        finishSave()
        await saving
      }
      finishRead({ autoUpdateEnabled: true })
      await loading
      expect(useSettingsStore.getState().autoUpdateEnabled).toBe(false)
      if (timing === 'load-during-save') {
        finishSave()
        await saving
      }
    }

    expect(useSettingsStore.getState().autoUpdateEnabled).toBe(false)
    expect(user.autoUpdateEnabled).toBe(false)
    await expect(useSettingsStore.getState().setAutoUpdateEnabled(true)).rejects.toThrow('fixture later save failed')
    expect(useSettingsStore.getState().autoUpdateEnabled).toBe(false)
  })
})

describe('settingsStore update proxy persistence', () => {
  beforeEach(() => {
    vi.resetModules()
    vi.clearAllMocks()
    window.localStorage.clear()
  })

  it('defaults old user settings to automatic system proxy mode', async () => {
    vi.doMock('../api/settings', () => ({
      settingsApi: {
        getUser: vi.fn().mockResolvedValue({}),
        updateUser: vi.fn(),
        getPermissionMode: vi.fn().mockResolvedValue({ mode: 'default' }),
        setPermissionMode: vi.fn(),
        getCliLauncherStatus: vi.fn(),
      },
    }))
    vi.doMock('../api/models', () => ({
      modelsApi: {
        list: vi.fn().mockResolvedValue({ models: [] }),
        getCurrent: vi.fn().mockResolvedValue({ model: null }),
        setCurrent: vi.fn(),
        getEffort: vi.fn().mockResolvedValue({ level: 'medium' }),
        setEffort: vi.fn(),
      },
    }))
    vi.doMock('../api/h5Access', () => ({
      h5AccessApi: {
        get: vi.fn().mockResolvedValue({
          settings: {
            enabled: false,
            tokenPreview: null,
            allowedOrigins: [],
            publicBaseUrl: null,
          },
        }),
        enable: vi.fn(),
        disable: vi.fn(),
        regenerate: vi.fn(),
        update: vi.fn(),
      },
    }))

    const { useSettingsStore } = await import('./settingsStore')

    await useSettingsStore.getState().fetchAll()

    expect(useSettingsStore.getState().updateProxy).toEqual({
      mode: 'system',
      url: '',
    })
  })

  it('persists manual update proxy settings trimmed', async () => {
    const updateUser = vi.fn().mockResolvedValue({})
    vi.doMock('../api/settings', () => ({
      settingsApi: {
        getUser: vi.fn(),
        updateUser,
        getPermissionMode: vi.fn(),
        setPermissionMode: vi.fn(),
        getCliLauncherStatus: vi.fn(),
      },
    }))
    vi.doMock('../api/models', () => ({
      modelsApi: {
        list: vi.fn(),
        getCurrent: vi.fn(),
        setCurrent: vi.fn(),
        getEffort: vi.fn(),
        setEffort: vi.fn(),
      },
    }))
    vi.doMock('../api/h5Access', () => ({
      h5AccessApi: {
        get: vi.fn(),
        enable: vi.fn(),
        disable: vi.fn(),
        regenerate: vi.fn(),
        update: vi.fn(),
      },
    }))

    const { useSettingsStore } = await import('./settingsStore')

    await useSettingsStore.getState().setUpdateProxy({
      mode: 'manual',
      url: '  http://127.0.0.1:7890  ',
    })

    expect(useSettingsStore.getState().updateProxy).toEqual({
      mode: 'manual',
      url: 'http://127.0.0.1:7890',
    })
    expect(updateUser).toHaveBeenCalledWith({
      updateProxy: {
        mode: 'manual',
        url: 'http://127.0.0.1:7890',
      },
    })
  })
})

describe('settingsStore network persistence', () => {
  beforeEach(() => {
    vi.resetModules()
    vi.clearAllMocks()
    window.localStorage.clear()
  })

  it.each([undefined, 14_400_000, 43_200_000, 2_147_483_000])('loads old defaults or a long saved request timeout (%s ms)', async timeoutMs => {
    vi.doMock('../api/settings', () => ({
      settingsApi: {
        getUser: vi.fn().mockResolvedValue(timeoutMs === undefined ? {} : { network: { aiRequestTimeoutMs: timeoutMs } }),
        updateUser: vi.fn(),
        getPermissionMode: vi.fn().mockResolvedValue({ mode: 'default' }),
        setPermissionMode: vi.fn(),
        getCliLauncherStatus: vi.fn(),
      },
    }))
    vi.doMock('../api/models', () => ({
      modelsApi: {
        list: vi.fn().mockResolvedValue({ models: [] }),
        getCurrent: vi.fn().mockResolvedValue({ model: null }),
        setCurrent: vi.fn(),
        getEffort: vi.fn().mockResolvedValue({ level: 'medium' }),
        setEffort: vi.fn(),
      },
    }))
    vi.doMock('../api/h5Access', () => ({
      h5AccessApi: {
        get: vi.fn().mockResolvedValue({
          settings: {
            enabled: false,
            tokenPreview: null,
            allowedOrigins: [],
            publicBaseUrl: null,
          },
        }),
        enable: vi.fn(),
        disable: vi.fn(),
        regenerate: vi.fn(),
        update: vi.fn(),
      },
    }))

    const { useSettingsStore } = await import('./settingsStore')

    await useSettingsStore.getState().fetchAll()

    expect(useSettingsStore.getState().network).toEqual({
      aiRequestTimeoutMs: timeoutMs ?? 1_800_000,
      proxy: {
        mode: 'system',
        url: '',
      },
    })
  })

  it('persists explicit system network mode without a stale manual URL', async () => {
    const updateUser = vi.fn().mockResolvedValue({})
    vi.doMock('../api/settings', () => ({
      settingsApi: {
        getUser: vi.fn(),
        updateUser,
        getPermissionMode: vi.fn(),
        setPermissionMode: vi.fn(),
        getCliLauncherStatus: vi.fn(),
      },
    }))
    vi.doMock('../api/models', () => ({
      modelsApi: {
        list: vi.fn(),
        getCurrent: vi.fn(),
        setCurrent: vi.fn(),
        getEffort: vi.fn(),
        setEffort: vi.fn(),
      },
    }))
    vi.doMock('../api/h5Access', () => ({
      h5AccessApi: {
        get: vi.fn(),
        enable: vi.fn(),
        disable: vi.fn(),
        regenerate: vi.fn(),
        update: vi.fn(),
      },
    }))

    const { useSettingsStore } = await import('./settingsStore')

    await useSettingsStore.getState().setNetwork({
      aiRequestTimeoutMs: 600_000,
      proxy: {
        mode: 'system',
        url: '  http://stale.example:8080  ',
      },
    })

    expect(useSettingsStore.getState().network).toEqual({
      aiRequestTimeoutMs: 600_000,
      proxy: {
        mode: 'system',
        url: '',
      },
    })
    expect(updateUser).toHaveBeenCalledWith({
      network: {
        aiRequestTimeoutMs: 600_000,
        proxy: {
          mode: 'system',
          url: '',
        },
      },
    })
  })

  it('persists direct network proxy mode without keeping stale proxy URLs active', async () => {
    const updateUser = vi.fn().mockResolvedValue({})
    vi.doMock('../api/settings', () => ({
      settingsApi: {
        getUser: vi.fn(),
        updateUser,
        getPermissionMode: vi.fn(),
        setPermissionMode: vi.fn(),
        getCliLauncherStatus: vi.fn(),
      },
    }))
    vi.doMock('../api/models', () => ({
      modelsApi: {
        list: vi.fn(),
        getCurrent: vi.fn(),
        setCurrent: vi.fn(),
        getEffort: vi.fn(),
        setEffort: vi.fn(),
      },
    }))
    vi.doMock('../api/h5Access', () => ({
      h5AccessApi: {
        get: vi.fn(),
        enable: vi.fn(),
        disable: vi.fn(),
        regenerate: vi.fn(),
        update: vi.fn(),
      },
    }))

    const { useSettingsStore } = await import('./settingsStore')

    await useSettingsStore.getState().setNetwork({
      aiRequestTimeoutMs: 600_000,
      proxy: {
        mode: 'direct',
        url: '  http://127.0.0.1:7890  ',
      },
    })

    expect(useSettingsStore.getState().network).toEqual({
      aiRequestTimeoutMs: 600_000,
      proxy: {
        mode: 'direct',
        url: '',
      },
    })
    expect(updateUser).toHaveBeenCalledWith({
      network: {
        aiRequestTimeoutMs: 600_000,
        proxy: {
          mode: 'direct',
          url: '',
        },
      },
    })
  })

  it.each([[14_400_000, 14_400_000], [43_200_000, 43_200_000], [2_147_483_000, 2_147_483_000], [Number.MAX_SAFE_INTEGER, 2_147_483_000]])('persists long request budgets and clamps timer overflow (%s ms)', async (inputMs, expectedMs) => {
    const updateUser = vi.fn().mockResolvedValue({})
    vi.doMock('../api/settings', () => ({
      settingsApi: {
        getUser: vi.fn(),
        updateUser,
        getPermissionMode: vi.fn(),
        setPermissionMode: vi.fn(),
        getCliLauncherStatus: vi.fn(),
      },
    }))
    vi.doMock('../api/models', () => ({
      modelsApi: {
        list: vi.fn(),
        getCurrent: vi.fn(),
        setCurrent: vi.fn(),
        getEffort: vi.fn(),
        setEffort: vi.fn(),
      },
    }))
    vi.doMock('../api/h5Access', () => ({
      h5AccessApi: {
        get: vi.fn(),
        enable: vi.fn(),
        disable: vi.fn(),
        regenerate: vi.fn(),
        update: vi.fn(),
      },
    }))

    const { useSettingsStore } = await import('./settingsStore')

    await useSettingsStore.getState().setNetwork({
      aiRequestTimeoutMs: inputMs,
      proxy: {
        mode: 'manual',
        url: '  http://127.0.0.1:7890  ',
      },
    })

    expect(useSettingsStore.getState().network).toEqual({
      aiRequestTimeoutMs: expectedMs,
      proxy: {
        mode: 'manual',
        url: 'http://127.0.0.1:7890',
      },
    })
    expect(updateUser).toHaveBeenCalledWith({
      network: {
        aiRequestTimeoutMs: expectedMs,
        proxy: {
          mode: 'manual',
          url: 'http://127.0.0.1:7890',
        },
      },
    })
  })

  it('persists chat send behavior and prompt history preferences with legacy defaults', async () => {
    const updateUser = vi.fn().mockResolvedValue({})
    vi.doMock('../api/settings', () => ({
      settingsApi: {
        getUser: vi.fn().mockResolvedValue({
          chatSendBehavior: 'unexpected',
        }),
        updateUser,
        getPermissionMode: vi.fn().mockResolvedValue({ mode: 'default' }),
        setPermissionMode: vi.fn(),
        getCliLauncherStatus: vi.fn(),
      },
    }))
    vi.doMock('../api/models', () => ({
      modelsApi: {
        list: vi.fn().mockResolvedValue({ models: [] }),
        getCurrent: vi.fn().mockResolvedValue({ model: null }),
        setCurrent: vi.fn(),
        getEffort: vi.fn().mockResolvedValue({ level: 'medium' }),
        setEffort: vi.fn(),
      },
    }))
    vi.doMock('../api/h5Access', () => ({
      h5AccessApi: {
        get: vi.fn().mockResolvedValue({
          settings: {
            enabled: false,
            tokenPreview: null,
            allowedOrigins: [],
            publicBaseUrl: null,
          },
        }),
        enable: vi.fn(),
        disable: vi.fn(),
        regenerate: vi.fn(),
        update: vi.fn(),
      },
    }))

    const { useSettingsStore } = await import('./settingsStore')

    await useSettingsStore.getState().fetchAll()
    expect(useSettingsStore.getState().chatSendBehavior).toBe('enter')

    await useSettingsStore.getState().setChatSendBehavior('modifierEnter')

    expect(useSettingsStore.getState().chatSendBehavior).toBe('modifierEnter')
    expect(updateUser).toHaveBeenCalledWith({ chatSendBehavior: 'modifierEnter' })

    expect(useSettingsStore.getState().promptHistoryNavigationEnabled).toBe(true)
    await useSettingsStore.getState().setPromptHistoryNavigationEnabled(false)
    expect(updateUser).toHaveBeenCalledWith({ promptHistoryNavigationEnabled: false })
    expect(useSettingsStore.getState().promptHistoryNavigationEnabled).toBe(false)

    const { settingsApi } = await import('../api/settings')
    vi.mocked(settingsApi.getUser).mockResolvedValueOnce({ promptHistoryNavigationEnabled: false })
    useSettingsStore.setState({ promptHistoryNavigationEnabled: true })
    await useSettingsStore.getState().fetchAll()
    expect(useSettingsStore.getState().promptHistoryNavigationEnabled).toBe(false)

    updateUser.mockRejectedValueOnce(new Error('offline'))
    await expect(useSettingsStore.getState().setPromptHistoryNavigationEnabled(true)).rejects.toThrow('offline')
    expect(useSettingsStore.getState().promptHistoryNavigationEnabled).toBe(false)
  })
})

describe('settingsStore app mode', () => {
  const installElectronAppModeHost = (appMode: Partial<typeof browserHost.appMode>) => {
    window.desktopHost = {
      ...browserHost,
      kind: 'electron',
      isDesktop: true,
      capabilities: {
        ...browserHost.capabilities,
        appMode: true,
      },
      appMode: {
        ...browserHost.appMode,
        ...appMode,
      },
    }
  }

  beforeEach(() => {
    vi.resetModules()
    vi.clearAllMocks()
    delete (window as unknown as { __TAURI_INTERNALS__?: object }).__TAURI_INTERNALS__
    Reflect.deleteProperty(window, 'desktopHost')
    Reflect.deleteProperty(window, '__TAURI__')
  })

  it('hydrates app mode from the Electron desktop host', async () => {
    const getAppMode = vi.fn().mockResolvedValue({
      mode: 'portable',
      portableDir: 'D:\\cc-haha-data',
      activeConfigDir: 'D:\\cc-haha-data',
      configDirSource: 'portable',
    })
    installElectronAppModeHost({ get: getAppMode })

    const { useSettingsStore } = await import('./settingsStore')

    await useSettingsStore.getState().fetchAppMode()

    expect(getAppMode).toHaveBeenCalledTimes(1)
    expect(useSettingsStore.getState().appMode).toEqual({
      mode: 'portable',
      portableDir: 'D:\\cc-haha-data',
      activeConfigDir: 'D:\\cc-haha-data',
      configDirSource: 'portable',
    })
  })

  it('requires an explicit custom directory instead of inventing a default portable path', async () => {
    const setAppMode = vi.fn().mockResolvedValue(undefined)
    installElectronAppModeHost({ set: setAppMode })

    const { useSettingsStore } = await import('./settingsStore')
    useSettingsStore.setState({
      appMode: {
        mode: 'default',
        portableDir: null,
        activeConfigDir: 'C:\\Users\\test\\.claude',
        configDirSource: 'system',
      },
      appModeRequiresRestart: false,
    })

    await expect(useSettingsStore.getState().setAppMode('portable')).rejects.toThrow('Choose an absolute custom data directory')
    expect(setAppMode).not.toHaveBeenCalled()
    expect(useSettingsStore.getState().appModeRequiresRestart).toBe(false)
  })

  it('persists a user-selected custom directory', async () => {
    const setAppMode = vi.fn().mockResolvedValue(undefined)
    installElectronAppModeHost({ set: setAppMode })

    const { useSettingsStore } = await import('./settingsStore')
    useSettingsStore.setState({
      appMode: {
        mode: 'default',
        portableDir: null,
        activeConfigDir: 'C:\\Users\\test\\.claude',
        configDirSource: 'system',
      },
      appModeRequiresRestart: false,
    })

    await useSettingsStore.getState().setAppMode('portable', 'D:\\portable-data')

    expect(setAppMode).toHaveBeenCalledWith({
      mode: 'portable',
      portableDir: 'D:\\portable-data',
    })
    expect(useSettingsStore.getState().appMode).toMatchObject({
      mode: 'portable',
      portableDir: 'D:\\portable-data',
      activeConfigDir: 'C:\\Users\\test\\.claude',
      configDirSource: 'system',
    })
    expect(useSettingsStore.getState().appModeRequiresRestart).toBe(true)
  })

  it('rolls back and surfaces app mode persistence failures', async () => {
    const error = new Error('Data storage directory is not writable')
    const setAppMode = vi.fn().mockRejectedValue(error)
    installElectronAppModeHost({ set: setAppMode })

    const { useSettingsStore } = await import('./settingsStore')
    const prevAppMode = {
      mode: 'default' as const,
      portableDir: null,
      activeConfigDir: 'C:\\Users\\test\\.claude',
      configDirSource: 'system' as const,
    }
    useSettingsStore.setState({
      appMode: prevAppMode,
      appModeRequiresRestart: false,
    })

    await expect(useSettingsStore.getState().setAppMode('portable', 'D:\\blocked-data'))
      .rejects.toThrow('Data storage directory is not writable')
    expect(useSettingsStore.getState().appMode).toEqual(prevAppMode)
    expect(useSettingsStore.getState().appModeRequiresRestart).toBe(false)
  })

  it('switches app mode back to the system data source', async () => {
    const setAppMode = vi.fn().mockResolvedValue(undefined)
    installElectronAppModeHost({ set: setAppMode })

    const { useSettingsStore } = await import('./settingsStore')
    useSettingsStore.setState({
      appMode: {
        mode: 'portable',
        portableDir: 'D:\\portable-data',
        activeConfigDir: 'D:\\portable-data',
        configDirSource: 'portable',
      },
      appModeRequiresRestart: false,
    })

    await useSettingsStore.getState().setAppMode('default', null)

    expect(setAppMode).toHaveBeenCalledWith({
      mode: 'default',
      portableDir: null,
    })
    expect(useSettingsStore.getState().appMode).toEqual({
      mode: 'default',
      portableDir: null,
      activeConfigDir: 'D:\\portable-data',
      configDirSource: 'portable',
    })
    expect(useSettingsStore.getState().appModeRequiresRestart).toBe(true)
  })
})

describe('settingsStore desktop notification persistence', () => {
  beforeEach(() => {
    vi.resetModules()
    vi.clearAllMocks()
    window.localStorage.clear()
  })

  it('defaults desktop notifications to explicit opt-in', async () => {
    vi.doMock('../api/settings', () => ({
      settingsApi: {
        getUser: vi.fn(),
        updateUser: vi.fn(),
        getPermissionMode: vi.fn(),
        setPermissionMode: vi.fn(),
        getCliLauncherStatus: vi.fn(),
      },
    }))
    vi.doMock('../api/models', () => ({
      modelsApi: {
        list: vi.fn(),
        getCurrent: vi.fn(),
        setCurrent: vi.fn(),
        getEffort: vi.fn(),
        setEffort: vi.fn(),
      },
    }))
    vi.doMock('../api/h5Access', () => ({
      h5AccessApi: {
        get: vi.fn().mockResolvedValue({
          settings: {
            enabled: false,
            tokenPreview: null,
            allowedOrigins: [],
            publicBaseUrl: null,
          },
        }),
        enable: vi.fn(),
        disable: vi.fn(),
        regenerate: vi.fn(),
        update: vi.fn(),
      },
    }))

    const { useSettingsStore } = await import('./settingsStore')

    expect(useSettingsStore.getState().desktopNotificationsEnabled).toBe(false)
  })

  it('keeps desktop notifications disabled when user settings do not opt in', async () => {
    vi.doMock('../api/settings', () => ({
      settingsApi: {
        getUser: vi.fn().mockResolvedValue({}),
        updateUser: vi.fn(),
        getPermissionMode: vi.fn().mockResolvedValue({ mode: 'default' }),
        setPermissionMode: vi.fn(),
        getCliLauncherStatus: vi.fn(),
      },
    }))
    vi.doMock('../api/models', () => ({
      modelsApi: {
        list: vi.fn().mockResolvedValue({ models: [] }),
        getCurrent: vi.fn().mockResolvedValue({ model: null }),
        setCurrent: vi.fn(),
        getEffort: vi.fn().mockResolvedValue({ level: 'medium' }),
        setEffort: vi.fn(),
      },
    }))
    vi.doMock('../api/h5Access', () => ({
      h5AccessApi: {
        get: vi.fn().mockResolvedValue({
          settings: {
            enabled: false,
            tokenPreview: null,
            allowedOrigins: [],
            publicBaseUrl: null,
          },
        }),
        enable: vi.fn(),
        disable: vi.fn(),
        regenerate: vi.fn(),
        update: vi.fn(),
      },
    }))

    const { useSettingsStore } = await import('./settingsStore')

    await useSettingsStore.getState().fetchAll()

    expect(useSettingsStore.getState().desktopNotificationsEnabled).toBe(false)
  })

  it('persists the latest desktop notification toggle when saves overlap', async () => {
    const pendingSaves: Array<() => void> = []
    const updateUser = vi.fn(
      () =>
        new Promise<{ ok: true }>((resolve) => {
          pendingSaves.push(() => resolve({ ok: true }))
        }),
    )

    vi.doMock('../api/settings', () => ({
      settingsApi: {
        getUser: vi.fn(),
        updateUser,
        getPermissionMode: vi.fn(),
        setPermissionMode: vi.fn(),
        getCliLauncherStatus: vi.fn(),
      },
    }))
    vi.doMock('../api/models', () => ({
      modelsApi: {
        list: vi.fn(),
        getCurrent: vi.fn(),
        setCurrent: vi.fn(),
        getEffort: vi.fn(),
        setEffort: vi.fn(),
      },
    }))
    vi.doMock('../api/h5Access', () => ({
      h5AccessApi: {
        get: vi.fn().mockResolvedValue({
          settings: {
            enabled: false,
            tokenPreview: null,
            allowedOrigins: [],
            publicBaseUrl: null,
          },
        }),
        enable: vi.fn(),
        disable: vi.fn(),
        regenerate: vi.fn(),
        update: vi.fn(),
      },
    }))

    const { useSettingsStore } = await import('./settingsStore')

    const firstSave = useSettingsStore.getState().setDesktopNotificationsEnabled(false)
    await vi.waitFor(() => {
      expect(updateUser).toHaveBeenCalledWith({ desktopNotificationsEnabled: false })
    })

    const secondSave = useSettingsStore.getState().setDesktopNotificationsEnabled(true)
    expect(useSettingsStore.getState().desktopNotificationsEnabled).toBe(true)

    pendingSaves.shift()?.()
    await vi.waitFor(() => {
      expect(updateUser).toHaveBeenCalledWith({ desktopNotificationsEnabled: true })
    })
    pendingSaves.shift()?.()
    await Promise.all([firstSave, secondSave])

    expect(updateUser).toHaveBeenLastCalledWith({ desktopNotificationsEnabled: true })
    expect(useSettingsStore.getState().desktopNotificationsEnabled).toBe(true)
  })
})

describe('settingsStore thinking persistence', () => {
  beforeEach(() => {
    vi.resetModules()
    vi.clearAllMocks()
    window.localStorage.clear()
  })

  it('persists both enabled and disabled thinking states explicitly', async () => {
    const updateUser = vi.fn().mockResolvedValue({})

    vi.doMock('../api/settings', () => ({
      settingsApi: {
        getUser: vi.fn(),
        updateUser,
        getPermissionMode: vi.fn(),
        setPermissionMode: vi.fn(),
        getCliLauncherStatus: vi.fn(),
      },
    }))
    vi.doMock('../api/models', () => ({
      modelsApi: {
        list: vi.fn(),
        getCurrent: vi.fn(),
        setCurrent: vi.fn(),
        getEffort: vi.fn(),
        setEffort: vi.fn(),
      },
    }))
    vi.doMock('../api/h5Access', () => ({
      h5AccessApi: {
        get: vi.fn(),
        enable: vi.fn(),
        disable: vi.fn(),
        regenerate: vi.fn(),
        update: vi.fn(),
      },
    }))

    const { useSettingsStore } = await import('./settingsStore')

    await useSettingsStore.getState().setThinkingEnabled(false)
    await useSettingsStore.getState().setThinkingEnabled(true)

    expect(updateUser).toHaveBeenNthCalledWith(1, { alwaysThinkingEnabled: false })
    expect(updateUser).toHaveBeenNthCalledWith(2, { alwaysThinkingEnabled: true })
    expect(useSettingsStore.getState().thinkingEnabled).toBe(true)
  })

  it('rolls back the thinking toggle when persistence fails', async () => {
    vi.doMock('../api/settings', () => ({
      settingsApi: {
        getUser: vi.fn(),
        updateUser: vi.fn().mockRejectedValue(new Error('save failed')),
        getPermissionMode: vi.fn(),
        setPermissionMode: vi.fn(),
        getCliLauncherStatus: vi.fn(),
      },
    }))
    vi.doMock('../api/models', () => ({
      modelsApi: {
        list: vi.fn(),
        getCurrent: vi.fn(),
        setCurrent: vi.fn(),
        getEffort: vi.fn(),
        setEffort: vi.fn(),
      },
    }))
    vi.doMock('../api/h5Access', () => ({
      h5AccessApi: {
        get: vi.fn(),
        enable: vi.fn(),
        disable: vi.fn(),
        regenerate: vi.fn(),
        update: vi.fn(),
      },
    }))

    const { useSettingsStore } = await import('./settingsStore')

    await useSettingsStore.getState().setThinkingEnabled(false)

    expect(useSettingsStore.getState().thinkingEnabled).toBe(true)
  })
})

describe('settingsStore workflow keyword persistence', () => {
  beforeEach(() => {
    vi.resetModules()
    vi.clearAllMocks()
    window.localStorage.clear()
  })

  it('keeps the Ultracode trigger enabled for an old settings file with no field', async () => {
    vi.doMock('../api/settings', () => ({
      settingsApi: {
        getUser: vi.fn().mockResolvedValue({}),
        updateUser: vi.fn(),
        getPermissionMode: vi.fn().mockResolvedValue({ mode: 'default' }),
        setPermissionMode: vi.fn(),
        getCliLauncherStatus: vi.fn(),
      },
    }))
    vi.doMock('../api/models', () => ({
      modelsApi: {
        list: vi.fn().mockResolvedValue({ models: [] }),
        getCurrent: vi.fn().mockResolvedValue({ model: null }),
        setCurrent: vi.fn(),
        getEffort: vi.fn().mockResolvedValue({ level: 'medium' }),
        setEffort: vi.fn(),
      },
    }))
    vi.doMock('../api/h5Access', () => ({
      h5AccessApi: {
        get: vi.fn().mockResolvedValue({
          settings: {
            enabled: false,
            token: null,
            tokenPreview: null,
            allowedOrigins: [],
            publicBaseUrl: null,
            fixedPort: null,
            disconnectGraceSeconds: null,
          },
        }),
        enable: vi.fn(),
        disable: vi.fn(),
        regenerate: vi.fn(),
        update: vi.fn(),
      },
    }))

    const { useSettingsStore } = await import('./settingsStore')

    await useSettingsStore.getState().fetchAll()

    expect(useSettingsStore.getState().workflowKeywordTriggerEnabled).toBe(true)
  })

  it('persists both disabling and restoring the Ultracode trigger', async () => {
    const updateUser = vi.fn().mockResolvedValue({})
    vi.doMock('../api/settings', () => ({
      settingsApi: {
        getUser: vi.fn(),
        updateUser,
        getPermissionMode: vi.fn(),
        setPermissionMode: vi.fn(),
        getCliLauncherStatus: vi.fn(),
      },
    }))

    const { useSettingsStore } = await import('./settingsStore')

    await useSettingsStore.getState().setWorkflowKeywordTriggerEnabled(false)
    await useSettingsStore.getState().setWorkflowKeywordTriggerEnabled(true)

    expect(updateUser).toHaveBeenNthCalledWith(1, { workflowKeywordTriggerEnabled: false })
    expect(updateUser).toHaveBeenNthCalledWith(2, { workflowKeywordTriggerEnabled: true })
    expect(useSettingsStore.getState().workflowKeywordTriggerEnabled).toBe(true)
  })
})

describe('settingsStore next-prompt suggestions', () => {
  beforeEach(() => {
    vi.resetModules()
    vi.clearAllMocks()
    window.localStorage.clear()
  })

  // Each suggestion costs an extra model request, so only an explicit `true`
  // turns it on: an old settings file, or a malformed value, stays off.
  it.each([
    [{}, false],
    [{ nextPromptSuggestionsEnabled: 'true' }, false],
    [{ nextPromptSuggestionsEnabled: false }, false],
    [{ nextPromptSuggestionsEnabled: true }, true],
  ])('loads %j as enabled=%s', async (userSettings, expected) => {
    vi.doMock('../api/settings', () => ({
      settingsApi: {
        getUser: vi.fn().mockResolvedValue(userSettings),
        updateUser: vi.fn(),
        getPermissionMode: vi.fn().mockResolvedValue({ mode: 'default' }),
        setPermissionMode: vi.fn(),
        getCliLauncherStatus: vi.fn(),
      },
    }))
    vi.doMock('../api/models', () => ({
      modelsApi: {
        list: vi.fn().mockResolvedValue({ models: [] }),
        getCurrent: vi.fn().mockResolvedValue({ model: null }),
        setCurrent: vi.fn(),
        getEffort: vi.fn().mockResolvedValue({ level: 'medium' }),
        setEffort: vi.fn(),
      },
    }))
    vi.doMock('../api/h5Access', () => ({
      h5AccessApi: {
        get: vi.fn().mockResolvedValue({
          settings: {
            enabled: false,
            token: null,
            tokenPreview: null,
            allowedOrigins: [],
            publicBaseUrl: null,
            fixedPort: null,
            disconnectGraceSeconds: null,
          },
        }),
        enable: vi.fn(),
        disable: vi.fn(),
        regenerate: vi.fn(),
        update: vi.fn(),
      },
    }))

    const { useSettingsStore } = await import('./settingsStore')
    await useSettingsStore.getState().fetchAll()

    expect(useSettingsStore.getState().nextPromptSuggestionsEnabled).toBe(expected)
  })
})

describe('settingsStore Agent Teams persistence', () => {
  const updateUser = vi.fn()
  const getUser = vi.fn()

  beforeEach(() => {
    vi.resetModules()
    vi.clearAllMocks()
    window.localStorage.clear()
    updateUser.mockReset().mockResolvedValue({ ok: true })
    getUser.mockReset().mockResolvedValue({})
    vi.doMock('../api/settings', () => ({
      settingsApi: {
        getUser,
        updateUser,
        getPermissionMode: vi.fn().mockResolvedValue({ mode: 'default' }),
      },
    }))
    vi.doMock('../api/models', () => ({
      modelsApi: {
        list: vi.fn().mockResolvedValue({ models: [] }),
        getCurrent: vi.fn().mockResolvedValue({ model: null }),
        getEffort: vi.fn().mockResolvedValue({ level: 'medium' }),
      },
    }))
    vi.doMock('../api/h5Access', () => ({
      h5AccessApi: { get: vi.fn().mockResolvedValue({ settings: {} }) },
    }))
    vi.doMock('../api/traces', () => ({
      tracesApi: { getSettings: vi.fn().mockResolvedValue({ enabled: true, storageDir: '/tmp/test-traces' }) },
    }))
  })

  it.each([
    [{}, true],
    [{ agentTeamsEnabled: true }, true],
    [{ agentTeamsEnabled: false }, false],
  ])('loads Agent Teams from user settings %j', async (settings, expected) => {
    getUser.mockResolvedValue(settings)
    const { useSettingsStore } = await import('./settingsStore')
    expect(useSettingsStore.getState().agentTeamsEnabled).toBe(true)
    await useSettingsStore.getState().fetchAll()
    expect(useSettingsStore.getState().agentTeamsEnabled).toBe(expected)
  })

  it('persists disabling and re-enabling Agent Teams', async () => {
    const { useSettingsStore } = await import('./settingsStore')
    await useSettingsStore.getState().setAgentTeamsEnabled(false)
    expect(useSettingsStore.getState().agentTeamsEnabled).toBe(false)
    await useSettingsStore.getState().setAgentTeamsEnabled(true)
    expect(updateUser).toHaveBeenNthCalledWith(1, { agentTeamsEnabled: false })
    expect(updateUser).toHaveBeenNthCalledWith(2, { agentTeamsEnabled: true })
    expect(useSettingsStore.getState().agentTeamsEnabled).toBe(true)
  })

  it.each([true, false])('rolls back an optimistic update from %s and rejects on save failure', async (previous) => {
    const { useSettingsStore } = await import('./settingsStore')
    useSettingsStore.setState({ agentTeamsEnabled: previous })
    const deferred = createDeferred<{ ok: boolean }>()
    updateUser.mockReturnValueOnce(deferred.promise)
    const saving = useSettingsStore.getState().setAgentTeamsEnabled(!previous)
    expect(useSettingsStore.getState().agentTeamsEnabled).toBe(!previous)
    const failure = new Error('disk full')
    const rejected = expect(saving).rejects.toBe(failure)
    deferred.reject(failure)
    await rejected
    expect(useSettingsStore.getState().agentTeamsEnabled).toBe(previous)
  })

  it.each([
    [{}, false],
    [{ agentTeamsDefaultForNewSessions: 'true' }, false],
    [{ agentTeamsDefaultForNewSessions: false }, false],
    [{ agentTeamsDefaultForNewSessions: true }, true],
  ])('hydrates agentTeamsDefaultForNewSessions from user settings %j as %s', async (settings, expected) => {
    getUser.mockResolvedValue(settings)
    const { useSettingsStore } = await import('./settingsStore')
    expect(useSettingsStore.getState().agentTeamsDefaultForNewSessions).toBe(false)
    await useSettingsStore.getState().fetchAll()
    expect(useSettingsStore.getState().agentTeamsDefaultForNewSessions).toBe(expected)
  })

  it('persists toggling agentTeamsDefaultForNewSessions on and off', async () => {
    const { useSettingsStore } = await import('./settingsStore')
    await useSettingsStore.getState().setAgentTeamsDefaultForNewSessions(true)
    expect(useSettingsStore.getState().agentTeamsDefaultForNewSessions).toBe(true)
    await useSettingsStore.getState().setAgentTeamsDefaultForNewSessions(false)
    expect(updateUser).toHaveBeenNthCalledWith(1, { agentTeamsDefaultForNewSessions: true })
    expect(updateUser).toHaveBeenNthCalledWith(2, { agentTeamsDefaultForNewSessions: false })
    expect(useSettingsStore.getState().agentTeamsDefaultForNewSessions).toBe(false)
  })

  it.each([false, true])('rolls back optimistic agentTeamsDefaultForNewSessions from %s on save failure', async (previous) => {
    const { useSettingsStore } = await import('./settingsStore')
    useSettingsStore.setState({ agentTeamsDefaultForNewSessions: previous })
    const deferred = createDeferred<{ ok: boolean }>()
    updateUser.mockReturnValueOnce(deferred.promise)
    const saving = useSettingsStore.getState().setAgentTeamsDefaultForNewSessions(!previous)
    expect(useSettingsStore.getState().agentTeamsDefaultForNewSessions).toBe(!previous)
    const failure = new Error('disk full')
    const rejected = expect(saving).rejects.toBe(failure)
    deferred.reject(failure)
    await rejected
    expect(useSettingsStore.getState().agentTeamsDefaultForNewSessions).toBe(previous)
  })

  it('keeps a freshly saved agentTeamsDefaultForNewSessions toggle when an overlapping slow fetchAll resolves with stale data', async () => {
    const staleUserFetch = createDeferred<Record<string, unknown>>()
    getUser.mockReturnValueOnce(staleUserFetch.promise)
    const { useSettingsStore } = await import('./settingsStore')

    const fetching = useSettingsStore.getState().fetchAll()
    await useSettingsStore.getState().setAgentTeamsDefaultForNewSessions(true)
    expect(useSettingsStore.getState().agentTeamsDefaultForNewSessions).toBe(true)

    staleUserFetch.resolve({ agentTeamsDefaultForNewSessions: false })
    await fetching
    expect(useSettingsStore.getState().agentTeamsDefaultForNewSessions).toBe(true)
  })
})

describe('settingsStore Auto-dream persistence', () => {
  beforeEach(() => {
    vi.resetModules()
    vi.clearAllMocks()
    window.localStorage.clear()
  })

  it('keeps Auto-dream off unless user settings opt in', async () => {
    vi.doMock('../api/settings', () => ({
      settingsApi: {
        getUser: vi.fn().mockResolvedValue({}),
        updateUser: vi.fn(),
        getPermissionMode: vi.fn().mockResolvedValue({ mode: 'default' }),
        setPermissionMode: vi.fn(),
        getCliLauncherStatus: vi.fn(),
      },
    }))
    vi.doMock('../api/models', () => ({
      modelsApi: {
        list: vi.fn().mockResolvedValue({ models: [] }),
        getCurrent: vi.fn().mockResolvedValue({ model: null }),
        setCurrent: vi.fn(),
        getEffort: vi.fn().mockResolvedValue({ level: 'medium' }),
        setEffort: vi.fn(),
      },
    }))
    vi.doMock('../api/h5Access', () => ({
      h5AccessApi: {
        get: vi.fn().mockResolvedValue({
          settings: {
            enabled: false,
            tokenPreview: null,
            allowedOrigins: [],
            publicBaseUrl: null,
          },
        }),
        enable: vi.fn(),
        disable: vi.fn(),
        regenerate: vi.fn(),
        update: vi.fn(),
      },
    }))

    const { useSettingsStore } = await import('./settingsStore')

    expect(useSettingsStore.getState().autoDreamEnabled).toBe(false)
    await useSettingsStore.getState().fetchAll()
    expect(useSettingsStore.getState().autoDreamEnabled).toBe(false)
  })

  it('hydrates and persists Auto-dream explicitly', async () => {
    const updateUser = vi.fn().mockResolvedValue({})

    vi.doMock('../api/settings', () => ({
      settingsApi: {
        getUser: vi.fn().mockResolvedValue({ autoDreamEnabled: true }),
        updateUser,
        getPermissionMode: vi.fn().mockResolvedValue({ mode: 'default' }),
        setPermissionMode: vi.fn(),
        getCliLauncherStatus: vi.fn(),
      },
    }))
    vi.doMock('../api/models', () => ({
      modelsApi: {
        list: vi.fn().mockResolvedValue({ models: [] }),
        getCurrent: vi.fn().mockResolvedValue({ model: null }),
        setCurrent: vi.fn(),
        getEffort: vi.fn().mockResolvedValue({ level: 'medium' }),
        setEffort: vi.fn(),
      },
    }))
    vi.doMock('../api/h5Access', () => ({
      h5AccessApi: {
        get: vi.fn().mockResolvedValue({
          settings: {
            enabled: false,
            tokenPreview: null,
            allowedOrigins: [],
            publicBaseUrl: null,
          },
        }),
        enable: vi.fn(),
        disable: vi.fn(),
        regenerate: vi.fn(),
        update: vi.fn(),
      },
    }))

    const { useSettingsStore } = await import('./settingsStore')

    await useSettingsStore.getState().fetchAll()
    expect(useSettingsStore.getState().autoDreamEnabled).toBe(true)

    await useSettingsStore.getState().setAutoDreamEnabled(false)

    expect(updateUser).toHaveBeenCalledWith({ autoDreamEnabled: false })
    expect(useSettingsStore.getState().autoDreamEnabled).toBe(false)
  })
})

describe('settingsStore desktop terminal persistence', () => {
  beforeEach(() => {
    vi.resetModules()
    vi.clearAllMocks()
    window.localStorage.clear()
  })

  it('hydrates desktop terminal settings from user settings and falls back to system defaults', async () => {
    vi.doMock('../api/settings', () => ({
      settingsApi: {
        getUser: vi.fn().mockResolvedValue(terminalSettingsV1),
        updateUser: vi.fn(),
        getPermissionMode: vi.fn().mockResolvedValue({ mode: 'default' }),
        setPermissionMode: vi.fn(),
        getCliLauncherStatus: vi.fn(),
      },
    }))
    vi.doMock('../api/models', () => ({
      modelsApi: {
        list: vi.fn().mockResolvedValue({ models: [] }),
        getCurrent: vi.fn().mockResolvedValue({ model: null }),
        setCurrent: vi.fn(),
        getEffort: vi.fn().mockResolvedValue({ level: 'medium' }),
        setEffort: vi.fn(),
      },
    }))
    vi.doMock('../api/h5Access', () => ({
      h5AccessApi: {
        get: vi.fn().mockResolvedValue({
          settings: {
            enabled: false,
            tokenPreview: null,
            allowedOrigins: [],
            publicBaseUrl: null,
          },
        }),
        enable: vi.fn(),
        disable: vi.fn(),
        regenerate: vi.fn(),
        update: vi.fn(),
      },
    }))

    const { useSettingsStore } = await import('./settingsStore')

    expect(useSettingsStore.getState().desktopTerminal).toEqual({
      startupShell: 'system',
      customShellPath: '',
      fontFamily: '',
      fontSize: 13,
    })

    await useSettingsStore.getState().fetchAll()

    expect(useSettingsStore.getState().desktopTerminal).toEqual({
      startupShell: 'pwsh',
      customShellPath: 'C:\\Program Files\\PowerShell\\7\\pwsh.exe',
      fontFamily: '',
      fontSize: 13,
    })
    const { settingsApi } = await import('../api/settings')
    expect(settingsApi.updateUser).not.toHaveBeenCalled()
    expect(terminalSettingsV1.desktopTerminal).not.toHaveProperty('fontFamily')

    vi.mocked(settingsApi.getUser).mockResolvedValue({ desktopTerminal: { fontFamily: ' Menlo ', fontSize: 18 } })
    await useSettingsStore.getState().fetchAll()
    expect(useSettingsStore.getState().desktopTerminal).toEqual({
      startupShell: 'system', customShellPath: '', fontFamily: 'Menlo', fontSize: 18,
    })
    vi.mocked(settingsApi.getUser).mockResolvedValue({})
    await useSettingsStore.getState().fetchAll()
    expect(useSettingsStore.getState().desktopTerminal).toEqual({
      startupShell: 'system', customShellPath: '', fontFamily: '', fontSize: 13,
    })
    expect(settingsApi.updateUser).not.toHaveBeenCalled()
  })

  it('preserves shell and font preferences across partial saves and rolls back failed typography', async () => {
    const updateUser = vi.fn().mockResolvedValue({ ok: true })
    vi.doMock('../api/settings', () => ({ settingsApi: { updateUser } }))
    const { useSettingsStore } = await import('./settingsStore')
    const save = useSettingsStore.getState().setDesktopTerminal
    await save({ startupShell: 'cmd' })
    await save({ fontFamily: ' MesloLGS NF ', fontSize: 18 })
    await save({ startupShell: 'pwsh' })
    const expected = { startupShell: 'pwsh', customShellPath: '', fontFamily: 'MesloLGS NF', fontSize: 18 }
    expect(updateUser).toHaveBeenLastCalledWith({ desktopTerminal: expected })
    expect(useSettingsStore.getState().desktopTerminal).toEqual(expected)
    updateUser.mockRejectedValueOnce(new Error('disk full'))
    await expect(save({ fontFamily: 'Hack Nerd Font Mono', fontSize: 24 })).rejects.toThrow('disk full')
    expect(useSettingsStore.getState().desktopTerminal).toEqual(expected)
    await save({ fontFamily: '', fontSize: 13 })
    expect(useSettingsStore.getState().desktopTerminal).toEqual({ ...expected, fontFamily: '', fontSize: 13 })
  })

  it('persists desktop terminal settings explicitly', async () => {
    const updateUser = vi.fn().mockResolvedValue({ ok: true })

    vi.doMock('../api/settings', () => ({
      settingsApi: {
        getUser: vi.fn(),
        updateUser,
        getPermissionMode: vi.fn(),
        setPermissionMode: vi.fn(),
        getCliLauncherStatus: vi.fn(),
      },
    }))
    vi.doMock('../api/models', () => ({
      modelsApi: {
        list: vi.fn(),
        getCurrent: vi.fn(),
        setCurrent: vi.fn(),
        getEffort: vi.fn(),
        setEffort: vi.fn(),
      },
    }))
    vi.doMock('../api/h5Access', () => ({
      h5AccessApi: {
        get: vi.fn().mockResolvedValue({
          settings: {
            enabled: false,
            tokenPreview: null,
            allowedOrigins: [],
            publicBaseUrl: null,
          },
        }),
        enable: vi.fn(),
        disable: vi.fn(),
        regenerate: vi.fn(),
        update: vi.fn(),
      },
    }))

    const { useSettingsStore } = await import('./settingsStore')

    await useSettingsStore.getState().setDesktopTerminal({
      startupShell: 'custom',
      customShellPath: 'C:\\tools\\pwsh.exe',
      fontFamily: '',
      fontSize: 13,
    })

    expect(updateUser).toHaveBeenCalledWith({
      desktopTerminal: {
        startupShell: 'custom',
        customShellPath: 'C:\\tools\\pwsh.exe',
        fontFamily: '',
        fontSize: 13,
      },
    })
    expect(useSettingsStore.getState().desktopTerminal).toEqual({
      startupShell: 'custom',
      customShellPath: 'C:\\tools\\pwsh.exe',
      fontFamily: '',
      fontSize: 13,
    })
  })

  it('does not let an older failed save roll back a newer successful selection', async () => {
    const firstSave = createDeferred<Record<string, unknown>>()
    const updateUser = vi.fn()
      .mockImplementationOnce(() => firstSave.promise)
      .mockResolvedValueOnce({ ok: true })

    vi.doMock('../api/settings', () => ({
      settingsApi: {
        getUser: vi.fn(),
        updateUser,
        getPermissionMode: vi.fn(),
        setPermissionMode: vi.fn(),
        getCliLauncherStatus: vi.fn(),
      },
    }))

    const { useSettingsStore } = await import('./settingsStore')
    const oldRequest = useSettingsStore.getState().setDesktopTerminal({
      startupShell: 'powershell',
      customShellPath: '',
      fontFamily: '',
      fontSize: 13,
    })
    const oldRequestResult = oldRequest.catch((error) => error)
    const newRequest = useSettingsStore.getState().setDesktopTerminal({
      startupShell: 'pwsh',
      customShellPath: '',
      fontFamily: '',
      fontSize: 13,
    })

    expect(useSettingsStore.getState().desktopTerminal).toEqual({
      startupShell: 'pwsh',
      customShellPath: '',
      fontFamily: '',
      fontSize: 13,
    })
    await vi.waitFor(() => {
      expect(updateUser).toHaveBeenCalledTimes(1)
    })

    const saveError = new Error('first save failed')
    firstSave.reject(saveError)

    expect(await oldRequestResult).toBe(saveError)
    await newRequest
    expect(updateUser).toHaveBeenNthCalledWith(2, {
      desktopTerminal: {
        startupShell: 'pwsh',
        customShellPath: '',
        fontFamily: '',
        fontSize: 13,
      },
    })
    expect(useSettingsStore.getState().desktopTerminal).toEqual({
      startupShell: 'pwsh',
      customShellPath: '',
      fontFamily: '',
      fontSize: 13,
    })
  })

  it('rolls back a latest failed save to the last successfully persisted terminal settings', async () => {
    const updateUser = vi.fn()
      .mockResolvedValueOnce({ ok: true })
      .mockRejectedValueOnce(new Error('second save failed'))

    vi.doMock('../api/settings', () => ({
      settingsApi: {
        getUser: vi.fn(),
        updateUser,
        getPermissionMode: vi.fn(),
        setPermissionMode: vi.fn(),
        getCliLauncherStatus: vi.fn(),
      },
    }))

    const { useSettingsStore } = await import('./settingsStore')
    const firstRequest = useSettingsStore.getState().setDesktopTerminal({
      startupShell: 'powershell',
      customShellPath: '',
      fontFamily: '',
      fontSize: 13,
    })
    const secondRequest = useSettingsStore.getState().setDesktopTerminal({
      startupShell: 'pwsh',
      customShellPath: '',
      fontFamily: '',
      fontSize: 13,
    })

    await firstRequest
    await expect(secondRequest).rejects.toThrow('second save failed')

    expect(useSettingsStore.getState().desktopTerminal).toEqual({
      startupShell: 'powershell',
      customShellPath: '',
      fontFamily: '',
      fontSize: 13,
    })
  })
})

describe('settingsStore theme persistence', () => {
  beforeEach(() => {
    vi.resetModules()
    vi.clearAllMocks()
    window.localStorage.clear()
    document.documentElement.removeAttribute('data-theme')
    document.documentElement.style.colorScheme = ''
  })

  it('falls back to the pure white theme when user settings have no theme', async () => {
    vi.doMock('../api/settings', () => ({
      settingsApi: {
        getUser: vi.fn().mockResolvedValue({}),
        updateUser: vi.fn(),
        getPermissionMode: vi.fn().mockResolvedValue({ mode: 'default' }),
        setPermissionMode: vi.fn(),
        getCliLauncherStatus: vi.fn(),
      },
    }))
    vi.doMock('../api/models', () => ({
      modelsApi: {
        list: vi.fn().mockResolvedValue({ models: [] }),
        getCurrent: vi.fn().mockResolvedValue({ model: null }),
        setCurrent: vi.fn(),
        getEffort: vi.fn().mockResolvedValue({ level: 'medium' }),
        setEffort: vi.fn(),
      },
    }))
    vi.doMock('../api/h5Access', () => ({
      h5AccessApi: {
        get: vi.fn().mockResolvedValue({
          settings: {
            enabled: false,
            tokenPreview: null,
            allowedOrigins: [],
            publicBaseUrl: null,
          },
        }),
        enable: vi.fn(),
        disable: vi.fn(),
        regenerate: vi.fn(),
        update: vi.fn(),
      },
    }))

    const { useSettingsStore } = await import('./settingsStore')
    const { useUIStore, initializeTheme, teardownTheme } = await import('./uiStore')
    // The renderer bootstrap applies the theme; fetchAll must not disturb it.
    initializeTheme()

    await useSettingsStore.getState().fetchAll()

    expect(useUIStore.getState().theme).toBe('white')
    expect(document.documentElement.getAttribute('data-theme')).toBe('white')
    expect(document.documentElement.style.colorScheme).toBe('light')
    teardownTheme()
  })

  it('keeps the desktop theme independent from the Claude user theme', async () => {
    window.localStorage.setItem('cc-haha-theme', 'dark')
    const updateUser = vi.fn()
    vi.doMock('../api/settings', () => ({
      settingsApi: {
        getUser: vi.fn().mockResolvedValue({ theme: 'light', unknownField: 'keep-me' }),
        updateUser,
        getPermissionMode: vi.fn().mockResolvedValue({ mode: 'default' }),
        setPermissionMode: vi.fn(),
        getCliLauncherStatus: vi.fn(),
      },
    }))
    vi.doMock('../api/models', () => ({
      modelsApi: {
        list: vi.fn().mockResolvedValue({ models: [] }),
        getCurrent: vi.fn().mockResolvedValue({ model: null }),
        setCurrent: vi.fn(),
        getEffort: vi.fn().mockResolvedValue({ level: 'medium' }),
        setEffort: vi.fn(),
      },
    }))
    vi.doMock('../api/h5Access', () => ({
      h5AccessApi: {
        get: vi.fn().mockResolvedValue({
          settings: {
            enabled: false,
            tokenPreview: null,
            allowedOrigins: [],
            publicBaseUrl: null,
          },
        }),
        enable: vi.fn(),
        disable: vi.fn(),
        regenerate: vi.fn(),
        update: vi.fn(),
      },
    }))

    const { useSettingsStore } = await import('./settingsStore')
    const { useUIStore, initializeTheme, teardownTheme } = await import('./uiStore')
    // The renderer bootstrap applies the theme; fetchAll must not disturb it.
    initializeTheme()

    await useSettingsStore.getState().fetchAll()

    expect(useUIStore.getState().theme).toBe('dark')
    expect(document.documentElement.getAttribute('data-theme')).toBe('dark')
    expect(document.documentElement.style.colorScheme).toBe('dark')

    await useSettingsStore.getState().setTheme('white')

    expect(window.localStorage.getItem('cc-haha-theme')).toBe('white')
    expect(updateUser).not.toHaveBeenCalled()
    teardownTheme()
  })
})

describe('settingsStore H5 access behavior', () => {
  beforeEach(() => {
    vi.resetModules()
    vi.clearAllMocks()
    window.localStorage.clear()
  })

  it.each([404, 405])('falls back to disabled defaults only for legacy H5 endpoint status %s', async (status) => {
    vi.doMock('../api/settings', () => ({
      settingsApi: {
        getUser: vi.fn().mockResolvedValue({}),
        updateUser: vi.fn(),
        getPermissionMode: vi.fn().mockResolvedValue({ mode: 'default' }),
        setPermissionMode: vi.fn(),
        getCliLauncherStatus: vi.fn(),
      },
    }))
    vi.doMock('../api/models', () => ({
      modelsApi: {
        list: vi.fn().mockResolvedValue({ models: [] }),
        getCurrent: vi.fn().mockResolvedValue({ model: null }),
        setCurrent: vi.fn(),
        getEffort: vi.fn().mockResolvedValue({ level: 'medium' }),
        setEffort: vi.fn(),
      },
    }))
    vi.doMock('../api/h5Access', () => ({
      h5AccessApi: {
        get: vi.fn().mockRejectedValue(new ApiError(status, { message: 'legacy' })),
        enable: vi.fn(),
        disable: vi.fn(),
        regenerate: vi.fn(),
        update: vi.fn(),
      },
    }))

    const { useSettingsStore } = await import('./settingsStore')
    useSettingsStore.setState({
      h5Access: {
        enabled: true,
        token: null,
        tokenPreview: 'h5_prev',
        allowedOrigins: ['https://prev.example'],
        publicBaseUrl: 'https://prev.example/app',
        fixedPort: null,
        disconnectGraceSeconds: null,
      },
    })

    await useSettingsStore.getState().fetchAll()

    expect(useSettingsStore.getState().h5Access).toEqual({
      enabled: false,
      token: null,
      tokenPreview: null,
      allowedOrigins: [],
      publicBaseUrl: null,
      fixedPort: null,
      disconnectGraceSeconds: null,
    })
    expect(useSettingsStore.getState().h5AccessError).toBeNull()
  })

  it('preserves the last known H5 state and surfaces an H5 error on non-legacy load failures', async () => {
    vi.doMock('../api/settings', () => ({
      settingsApi: {
        getUser: vi.fn().mockResolvedValue({}),
        updateUser: vi.fn(),
        getPermissionMode: vi.fn().mockResolvedValue({ mode: 'default' }),
        setPermissionMode: vi.fn(),
        getCliLauncherStatus: vi.fn(),
      },
    }))
    vi.doMock('../api/models', () => ({
      modelsApi: {
        list: vi.fn().mockResolvedValue({ models: [] }),
        getCurrent: vi.fn().mockResolvedValue({ model: null }),
        setCurrent: vi.fn(),
        getEffort: vi.fn().mockResolvedValue({ level: 'medium' }),
        setEffort: vi.fn(),
      },
    }))
    vi.doMock('../api/h5Access', () => ({
      h5AccessApi: {
        get: vi.fn().mockRejectedValue(new ApiError(500, { message: 'H5 unavailable' })),
        enable: vi.fn(),
        disable: vi.fn(),
        regenerate: vi.fn(),
        update: vi.fn(),
      },
    }))

    const { useSettingsStore } = await import('./settingsStore')
    useSettingsStore.setState({
      h5Access: {
        enabled: true,
        token: null,
        tokenPreview: 'h5_prev',
        allowedOrigins: ['https://prev.example'],
        publicBaseUrl: 'https://prev.example/app',
        fixedPort: null,
        disconnectGraceSeconds: null,
      },
    })

    await useSettingsStore.getState().fetchAll()

    expect(useSettingsStore.getState().h5Access).toEqual({
      enabled: true,
      token: null,
      tokenPreview: 'h5_prev',
      allowedOrigins: ['https://prev.example'],
      publicBaseUrl: 'https://prev.example/app',
      fixedPort: null,
      disconnectGraceSeconds: null,
    })
    expect(useSettingsStore.getState().h5AccessError).toBe('H5 unavailable')
  })

  // Since issue #767 the server persists the token and returns it inside
  // settings for local-trusted callers, so the store keeps it too — that is
  // what lets the QR code survive desktop restarts.
  it('handles H5 enable, regenerate, and disable transitions and mirrors the persisted token', async () => {
    vi.doMock('../api/settings', () => ({
      settingsApi: {
        getUser: vi.fn(),
        updateUser: vi.fn(),
        getPermissionMode: vi.fn(),
        setPermissionMode: vi.fn(),
        getCliLauncherStatus: vi.fn(),
      },
    }))
    vi.doMock('../api/models', () => ({
      modelsApi: {
        list: vi.fn(),
        getCurrent: vi.fn(),
        setCurrent: vi.fn(),
        getEffort: vi.fn(),
        setEffort: vi.fn(),
      },
    }))
    vi.doMock('../api/h5Access', () => ({
      h5AccessApi: {
        get: vi.fn(),
        enable: vi.fn().mockResolvedValue({
          settings: {
            enabled: true,
            token: 'raw-enable-token',
            tokenPreview: 'h5_first',
            allowedOrigins: [],
            publicBaseUrl: null,
            fixedPort: null,
            disconnectGraceSeconds: null,
          },
          token: 'raw-enable-token',
        }),
        disable: vi.fn().mockResolvedValue({
          settings: {
            enabled: false,
            token: 'raw-regenerated-token',
            tokenPreview: 'h5_second',
            allowedOrigins: [],
            publicBaseUrl: null,
            fixedPort: null,
            disconnectGraceSeconds: null,
          },
        }),
        regenerate: vi.fn().mockResolvedValue({
          settings: {
            enabled: true,
            token: 'raw-regenerated-token',
            tokenPreview: 'h5_second',
            allowedOrigins: ['https://phone.example'],
            publicBaseUrl: 'https://phone.example/app',
            fixedPort: null,
            disconnectGraceSeconds: null,
          },
          token: 'raw-regenerated-token',
        }),
        update: vi.fn(),
      },
    }))

    const { useSettingsStore } = await import('./settingsStore')

    await expect(useSettingsStore.getState().enableH5Access()).resolves.toBe('raw-enable-token')
    expect(useSettingsStore.getState().h5Access).toEqual({
      enabled: true,
      token: 'raw-enable-token',
      tokenPreview: 'h5_first',
      allowedOrigins: [],
      publicBaseUrl: null,
      fixedPort: null,
      disconnectGraceSeconds: null,
    })

    await expect(useSettingsStore.getState().regenerateH5AccessToken()).resolves.toBe('raw-regenerated-token')
    expect(useSettingsStore.getState().h5Access).toEqual({
      enabled: true,
      token: 'raw-regenerated-token',
      tokenPreview: 'h5_second',
      allowedOrigins: ['https://phone.example'],
      publicBaseUrl: 'https://phone.example/app',
      fixedPort: null,
      disconnectGraceSeconds: null,
    })

    // Disable keeps the token so a later re-enable restores paired devices.
    await expect(useSettingsStore.getState().disableH5Access()).resolves.toBeUndefined()
    expect(useSettingsStore.getState().h5Access).toEqual({
      enabled: false,
      token: 'raw-regenerated-token',
      tokenPreview: 'h5_second',
      allowedOrigins: [],
      publicBaseUrl: null,
      fixedPort: null,
      disconnectGraceSeconds: null,
    })
    expect(useSettingsStore.getState().h5AccessError).toBeNull()
    expect('h5AccessGeneratedToken' in useSettingsStore.getState()).toBe(false)
  })
})

describe('settingsStore session retention persistence', () => {
  beforeEach(() => {
    vi.resetModules()
    vi.clearAllMocks()
    window.localStorage.clear()
  })

  function mockApis(
    updateUser: ReturnType<typeof vi.fn>,
    getUser: ReturnType<typeof vi.fn> = vi.fn().mockResolvedValue({}),
  ) {
    vi.doMock('../api/settings', () => ({
      settingsApi: {
        getUser,
        updateUser,
        getPermissionMode: vi.fn().mockResolvedValue({ mode: 'default' }),
        setPermissionMode: vi.fn(),
        getCliLauncherStatus: vi.fn(),
      },
    }))
    vi.doMock('../api/models', () => ({
      modelsApi: {
        list: vi.fn().mockResolvedValue({ models: [] }),
        getCurrent: vi.fn().mockResolvedValue({ model: null }),
        setCurrent: vi.fn(),
        getEffort: vi.fn().mockResolvedValue({ level: 'medium' }),
        setEffort: vi.fn(),
      },
    }))
    vi.doMock('../api/h5Access', () => ({
      h5AccessApi: {
        get: vi.fn().mockResolvedValue({
          settings: {
            enabled: false,
            tokenPreview: null,
            allowedOrigins: [],
            publicBaseUrl: null,
          },
        }),
        enable: vi.fn(),
        disable: vi.fn(),
        regenerate: vi.fn(),
        update: vi.fn(),
      },
    }))
  }

  it('treats 0 as an explicit value and persists it', async () => {
    const updateUser = vi.fn().mockResolvedValue({})
    mockApis(updateUser)
    const { useSettingsStore } = await import('./settingsStore')

    await useSettingsStore.getState().setCleanupPeriodDays(0)

    expect(useSettingsStore.getState().cleanupPeriodDays).toBe(0)
    expect(updateUser).toHaveBeenCalledWith({ cleanupPeriodDays: 0 })
  })

  it('rolls the optimistic value back when persisting fails', async () => {
    const updateUser = vi.fn().mockRejectedValue(new Error('offline'))
    mockApis(updateUser)
    const { useSettingsStore } = await import('./settingsStore')

    await expect(
      useSettingsStore.getState().setCleanupPeriodDays(90),
    ).rejects.toThrow('offline')
    expect(useSettingsStore.getState().cleanupPeriodDays).toBeNull()
  })

  it('rejects out-of-range values without calling the API', async () => {
    const updateUser = vi.fn()
    mockApis(updateUser)
    const { useSettingsStore } = await import('./settingsStore')

    await expect(useSettingsStore.getState().setCleanupPeriodDays(-1)).rejects.toThrow()
    await expect(useSettingsStore.getState().setCleanupPeriodDays(3651)).rejects.toThrow()
    expect(updateUser).not.toHaveBeenCalled()
  })

  it('reads the stored retention and falls back to null for invalid values', async () => {
    const getUser = vi.fn().mockResolvedValue({ cleanupPeriodDays: 30 })
    mockApis(vi.fn(), getUser)
    const { useSettingsStore } = await import('./settingsStore')

    await useSettingsStore.getState().fetchAll()
    expect(useSettingsStore.getState().cleanupPeriodDays).toBe(30)

    getUser.mockResolvedValue({ cleanupPeriodDays: 'thirty' })
    await useSettingsStore.getState().fetchAll()
    expect(useSettingsStore.getState().cleanupPeriodDays).toBeNull()
  })
})

describe('settingsStore responseLanguage persistence', () => {
  beforeEach(() => {
    vi.resetModules()
    vi.clearAllMocks()
  })

  it('sends an explicit empty string when resetting responseLanguage to default English and rolls back on failure', async () => {
    const updateUser = vi.fn().mockResolvedValue({ ok: true })
    vi.doMock('../api/settings', () => ({
      settingsApi: {
        getUser: vi.fn().mockResolvedValue({ language: 'chinese' }),
        updateUser,
        getPermissionMode: vi.fn().mockResolvedValue({ mode: 'default' }),
      },
    }))

    const { useSettingsStore } = await import('./settingsStore')
    await useSettingsStore.getState().setResponseLanguage('chinese')
    expect(updateUser).toHaveBeenLastCalledWith({ language: 'chinese' })
    expect(useSettingsStore.getState().responseLanguage).toBe('chinese')

    await useSettingsStore.getState().setResponseLanguage('')
    expect(updateUser).toHaveBeenLastCalledWith({ language: '' })
    expect(useSettingsStore.getState().responseLanguage).toBe('')

    updateUser.mockRejectedValueOnce(new Error('disk error'))
    await useSettingsStore.getState().setResponseLanguage('japanese')
    expect(useSettingsStore.getState().responseLanguage).toBe('')
  })

  it('hydrates fallback effort and responseLanguage in fetchAll while keeping proxyManagedSettingsWarning true', async () => {
    vi.doMock('../api/settings', () => ({
      settingsApi: {
        getUser: vi.fn().mockResolvedValue({
          $schema: 'https://json.schemastore.org/claude-code-settings.json',
          env: {
            ANTHROPIC_API_KEY: 'PROXY_MANAGED',
            ANTHROPIC_BASE_URL: 'http://127.0.0.1:15721',
          },
          outputStyle: 'engineer-professional',
          effort: 'xhigh',
          language: 'chinese',
          ccHahaFallbackKeys: ['language', 'effort'],
          leanModeEnabled: false,
          autoUpdateEnabled: true,
          agentTeamsEnabled: true,
          maxConcurrentSubagents: null,
        }),
        updateUser: vi.fn().mockResolvedValue({ ok: true }),
        getPermissionMode: vi.fn().mockResolvedValue({ mode: 'default' }),
        setPermissionMode: vi.fn(),
        getCliLauncherStatus: vi.fn(),
      },
    }))
    vi.doMock('../api/models', () => ({
      modelsApi: {
        list: vi.fn().mockResolvedValue({ models: [] }),
        getCurrent: vi.fn().mockResolvedValue({ model: null }),
        setCurrent: vi.fn(),
        getEffort: vi.fn().mockResolvedValue({ level: 'xhigh' }),
        setEffort: vi.fn(),
      },
    }))
    vi.doMock('../api/h5Access', () => ({
      h5AccessApi: {
        get: vi.fn().mockResolvedValue({
          settings: {
            enabled: false,
            tokenPreview: null,
            allowedOrigins: [],
            publicBaseUrl: null,
          },
        }),
      },
    }))

    const { useSettingsStore } = await import('./settingsStore')
    await useSettingsStore.getState().fetchAll()

    expect(useSettingsStore.getState().effortLevel).toBe('xhigh')
    expect(useSettingsStore.getState().responseLanguage).toBe('chinese')
    expect(useSettingsStore.getState().proxyManagedSettingsWarning).toBe(true)
  })
})
