import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { SavedProvider } from '../types/provider'

const {
  providersApiMock,
  chatStoreState,
  runtimeStoreState,
  setSessionRuntimeMock,
  setSelectionMock,
  settingsSetModelMock,
  settingsFetchAllMock,
  settingsRefreshModelStateMock,
} = vi.hoisted(() => ({
  providersApiMock: {
    list: vi.fn(),
    authStatus: vi.fn(),
    getSettings: vi.fn(),
    updateSettings: vi.fn(),
    create: vi.fn(),
    update: vi.fn(),
    delete: vi.fn(),
    reorder: vi.fn(),
    activate: vi.fn(),
    activateOfficial: vi.fn(),
    getOfficialModels: vi.fn(),
    updateOfficialModels: vi.fn(),
    test: vi.fn(),
    testConfig: vi.fn(),
    scanCcSwitch: vi.fn(),
    importCcSwitch: vi.fn(),
    fetchModels: vi.fn(),
    discoverAntigravity: vi.fn(),
    magpie: vi.fn(),
  },
  chatStoreState: {
    sessions: {} as Record<string, { connectionState: string; chatState: string }>,
    setSessionRuntime: vi.fn(),
  },
  runtimeStoreState: {
    selections: {} as Record<string, { providerId: string | null; modelId: string }>,
    setSelection: vi.fn(),
  },
  setSessionRuntimeMock: vi.fn(),
  setSelectionMock: vi.fn(),
  settingsSetModelMock: vi.fn(),
  settingsFetchAllMock: vi.fn(),
  settingsRefreshModelStateMock: vi.fn(),
}))

vi.mock('../api/providers', () => ({
  providersApi: providersApiMock,
}))

vi.mock('./chatStore', () => ({
  useChatStore: {
    getState: () => ({
      ...chatStoreState,
      setSessionRuntime: setSessionRuntimeMock,
    }),
  },
}))

vi.mock('./sessionRuntimeStore', () => ({
  useSessionRuntimeStore: {
    getState: () => ({
      ...runtimeStoreState,
      setSelection: setSelectionMock,
    }),
  },
}))

vi.mock('./settingsStore', () => ({
  useSettingsStore: {
    getState: () => ({
      setModel: settingsSetModelMock,
      fetchAll: settingsFetchAllMock,
      refreshModelState: settingsRefreshModelStateMock,
    }),
  },
}))

function makeProvider(overrides: Partial<SavedProvider> = {}): SavedProvider {
  return {
    id: 'provider-a',
    presetId: 'custom',
    name: 'Provider A',
    apiKey: 'key-a',
    baseUrl: 'https://example.invalid/api',
    apiFormat: 'anthropic',
    models: {
      main: 'model-main',
      haiku: 'model-haiku',
      sonnet: 'model-sonnet',
      opus: 'model-opus',
    },
    ...overrides,
  }
}

describe('providerStore presets', () => {
  it('starts with the provider presets bundled into the desktop app', async () => {
    const { useProviderStore } = await import('./providerStore')

    expect(useProviderStore.getState().presets).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: 'custom' }),
      expect.objectContaining({ id: 'deepseek' }),
    ]))
  })
})

describe('providerStore runtime refresh', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    chatStoreState.sessions = {}
    runtimeStoreState.selections = {}
    providersApiMock.list.mockResolvedValue({ providers: [], activeId: null })
    providersApiMock.getOfficialModels.mockImplementation(async (id: string) => ({
      models: id === 'openai-official'
        ? { main: 'gpt-6-astra', haiku: 'gpt-6-luna', sonnet: 'gpt-6-sol', opus: 'gpt-6-astra' }
        : id === 'grok-official'
          ? { main: 'grok-4.7-fast', haiku: 'grok-4.7-mini', sonnet: 'grok-4.7-fast', opus: 'grok-4.7' }
          : id === 'deepseek-account'
            ? { main: 'deepseek-v4-pro[1m]', haiku: 'deepseek-v4-flash', sonnet: 'deepseek-v4-pro[1m]', opus: 'deepseek-v4-pro[1m]' }
            : { main: 'claude-sonnet-5', haiku: 'claude-haiku-4-5', sonnet: 'claude-sonnet-5', opus: 'claude-opus-5-5' },
    }))
  })

  it('reapplies an updated active provider to idle connected sessions using default runtime', async () => {
    const provider = makeProvider()
    providersApiMock.update.mockResolvedValue({ provider })
    providersApiMock.list.mockResolvedValue({ providers: [provider], activeId: provider.id })
    chatStoreState.sessions = {
      'session-a': { connectionState: 'connected', chatState: 'idle' },
    }

    const { useProviderStore } = await import('./providerStore')
    await useProviderStore.getState().updateProvider(provider.id, { apiKey: 'new-key' })

    expect(setSelectionMock).toHaveBeenCalledWith('session-a', {
      providerId: provider.id,
      modelId: 'model-main',
    })
    expect(setSessionRuntimeMock).toHaveBeenCalledWith('session-a', {
      providerId: provider.id,
      modelId: 'model-main',
    })
    expect(settingsSetModelMock).not.toHaveBeenCalled()
  })

  it('keeps an explicit provider model selection when the model still exists', async () => {
    const provider = makeProvider()
    providersApiMock.update.mockResolvedValue({ provider })
    providersApiMock.list.mockResolvedValue({ providers: [provider], activeId: null })
    chatStoreState.sessions = {
      'session-a': { connectionState: 'connected', chatState: 'idle' },
    }
    runtimeStoreState.selections = {
      'session-a': { providerId: provider.id, modelId: 'model-opus' },
    }

    const { useProviderStore } = await import('./providerStore')
    await useProviderStore.getState().updateProvider(provider.id, { apiKey: 'new-key' })

    expect(setSessionRuntimeMock).toHaveBeenCalledWith('session-a', {
      providerId: provider.id,
      modelId: 'model-opus',
    })
  })

  it.each([true, false])('refreshes saved model capabilities for idle, disconnected and draft selections (1m=%s)', async (enabled) => {
    const provider = makeProvider({ model1mSupport: { main: enabled, fable: false, haiku: false, sonnet: false, opus: enabled } })
    providersApiMock.update.mockResolvedValue({ provider })
    providersApiMock.list.mockResolvedValue({ providers: [provider], activeId: provider.id })
    chatStoreState.sessions = {
      idle: { connectionState: 'connected', chatState: 'idle' },
      offline: { connectionState: 'disconnected', chatState: 'idle' },
      busy: { connectionState: 'connected', chatState: 'streaming' },
    }
    const previous = `model-opus${enabled ? '' : '[1m]'}`
    runtimeStoreState.selections = Object.fromEntries(
      ['idle', 'offline', 'busy', '__draft__', 'restored'].map((key) => [key, {
        providerId: provider.id,
        modelId: previous,
        effortLevel: 'high',
      }]),
    )

    const { useProviderStore } = await import('./providerStore')
    await useProviderStore.getState().updateProvider(provider.id, { model1mSupport: provider.model1mSupport })

    const selection = { providerId: provider.id, modelId: `model-opus${enabled ? '[1m]' : ''}`, effortLevel: 'high' }
    for (const key of ['idle', 'offline', '__draft__', 'restored']) {
      expect(setSelectionMock).toHaveBeenCalledWith(key, selection)
    }
    expect(setSelectionMock).not.toHaveBeenCalledWith('busy', expect.anything())
    expect(setSessionRuntimeMock.mock.calls).toEqual([['idle', selection]])
  })

  it('does not restart busy sessions while a provider update is saved', async () => {
    const provider = makeProvider()
    providersApiMock.update.mockResolvedValue({ provider })
    providersApiMock.list.mockResolvedValue({ providers: [provider], activeId: provider.id })
    chatStoreState.sessions = {
      'session-a': { connectionState: 'connected', chatState: 'streaming' },
      'session-b': { connectionState: 'disconnected', chatState: 'idle' },
    }

    const { useProviderStore } = await import('./providerStore')
    await useProviderStore.getState().updateProvider(provider.id, { apiKey: 'new-key' })

    expect(setSelectionMock).not.toHaveBeenCalled()
    expect(setSessionRuntimeMock).not.toHaveBeenCalled()
  })

  it('reconciles restored selections when provider capabilities arrive after connection', async () => {
    const provider = makeProvider({ model1mSupport: { main: true, fable: false, haiku: false, sonnet: false, opus: false } })
    providersApiMock.list.mockResolvedValue({ providers: [provider], activeId: provider.id })
    chatStoreState.sessions = { restored: { connectionState: 'connected', chatState: 'idle' } }
    runtimeStoreState.selections = { restored: { providerId: provider.id, modelId: 'model-main' } }
    const { useProviderStore } = await import('./providerStore')
    useProviderStore.setState({ hasLoadedProviders: false })

    await useProviderStore.getState().fetchProviders()

    expect(setSessionRuntimeMock).toHaveBeenCalledWith('restored', { providerId: provider.id, modelId: 'model-main[1m]' })
    expect(setSelectionMock).toHaveBeenCalledWith('restored', { providerId: provider.id, modelId: 'model-main[1m]' })
  })

  it('keeps the saved DeepSeek account mapping from the providers list', async () => {
    const saved = { main: 'deepseek-flash', haiku: 'deepseek-flash', sonnet: 'deepseek-v4-pro', opus: 'deepseek-v4-pro' }
    providersApiMock.list.mockResolvedValue({ providers: [], activeId: null, deepSeekAccountModels: saved })
    const { useProviderStore } = await import('./providerStore')

    await useProviderStore.getState().fetchProviders()
    expect(useProviderStore.getState().deepSeekAccountModels).toEqual(saved)

    // An older server without the field leaves the known mapping in place.
    providersApiMock.list.mockResolvedValue({ providers: [], activeId: null })
    await useProviderStore.getState().fetchProviders()
    expect(useProviderStore.getState().deepSeekAccountModels).toEqual(saved)
  })

  it('restores the configured OpenAI model when activating built-in ChatGPT Official', async () => {
    providersApiMock.activate.mockResolvedValue({ ok: true })
    providersApiMock.list.mockResolvedValue({
      providers: [],
      activeId: 'openai-official',
    })

    const { useProviderStore } = await import('./providerStore')
    await useProviderStore.getState().activateProvider('openai-official')

    expect(settingsSetModelMock).toHaveBeenCalledWith('gpt-6-astra')
    expect(settingsFetchAllMock).toHaveBeenCalled()
  })

  it('restores the configured Grok model when activating built-in Grok Official', async () => {
    providersApiMock.activate.mockResolvedValue({ ok: true })
    providersApiMock.list.mockResolvedValue({ providers: [], activeId: 'grok-official' })

    const { useProviderStore } = await import('./providerStore')
    await useProviderStore.getState().activateProvider('grok-official')

    expect(settingsSetModelMock).toHaveBeenCalledWith('grok-4.7-fast')
    expect(settingsFetchAllMock).toHaveBeenCalled()
  })

  it('restores the configured DeepSeek model when activating the built-in DeepSeek Account', async () => {
    providersApiMock.activate.mockResolvedValue({ ok: true })
    providersApiMock.list.mockResolvedValue({ providers: [], activeId: 'deepseek-account' })

    const { useProviderStore } = await import('./providerStore')
    await useProviderStore.getState().activateProvider('deepseek-account')

    expect(providersApiMock.getOfficialModels).toHaveBeenCalledWith('deepseek-account')
    expect(settingsSetModelMock).toHaveBeenCalledWith('deepseek-v4-pro[1m]')
    expect(settingsFetchAllMock).toHaveBeenCalled()
  })

  it('keeps the built-in DeepSeek Account in the display order when the server order omits it', async () => {
    providersApiMock.list.mockResolvedValue({ providers: [], activeId: null })

    const { useProviderStore } = await import('./providerStore')
    expect(useProviderStore.getInitialState().providerOrder).toContain('deepseek-account')
    await useProviderStore.getState().fetchProviders()

    expect(useProviderStore.getState().providerOrder).toContain('deepseek-account')
  })

  it('restores the configured Claude model when activating Claude Official', async () => {
    providersApiMock.activateOfficial.mockResolvedValue({ ok: true })
    providersApiMock.list.mockResolvedValue({ providers: [], activeId: null })

    const { useProviderStore } = await import('./providerStore')
    await useProviderStore.getState().activateOfficial()

    expect(settingsSetModelMock).toHaveBeenCalledWith('claude-sonnet-5')
    expect(settingsFetchAllMock).toHaveBeenCalled()
  })

  it('sets the provider main model when activating a saved provider', async () => {
    const provider = makeProvider()
    providersApiMock.activate.mockResolvedValue({ ok: true })
    providersApiMock.list.mockResolvedValue({
      providers: [provider],
      activeId: provider.id,
    })

    const { useProviderStore } = await import('./providerStore')
    await useProviderStore.getState().activateProvider(provider.id)

    expect(settingsSetModelMock).toHaveBeenCalledWith('model-main')
    expect(settingsFetchAllMock).toHaveBeenCalled()
  })

  it('sets the provider main model when updating the active saved provider', async () => {
    const provider = makeProvider({ models: { main: 'model-flash', haiku: 'model-flash', sonnet: 'model-pro', opus: 'model-pro' } })
    providersApiMock.update.mockResolvedValue({ provider })
    providersApiMock.list.mockResolvedValue({
      providers: [provider],
      activeId: provider.id,
    })

    const { useProviderStore } = await import('./providerStore')
    useProviderStore.setState({ providers: [makeProvider()], activeId: provider.id })
    await useProviderStore.getState().updateProvider(provider.id, { models: provider.models })

    expect(settingsSetModelMock).toHaveBeenCalledWith('model-flash')
    expect(settingsFetchAllMock).toHaveBeenCalled()
  })

  it.each(['name', 'other slot'])('keeps the picker model when saving %s with an unchanged main mapping', async (change) => {
    const previous = makeProvider()
    const provider = change === 'name'
      ? { ...previous, name: 'Renamed provider' }
      : { ...previous, models: { ...previous.models, haiku: 'new-small' } }
    providersApiMock.update.mockResolvedValue({ provider })
    providersApiMock.list.mockResolvedValue({ providers: [provider], activeId: provider.id })
    const { useProviderStore } = await import('./providerStore')
    useProviderStore.setState({ providers: [previous], activeId: previous.id })

    await useProviderStore.getState().updateProvider(provider.id, { name: provider.name, models: provider.models })

    expect(settingsSetModelMock).not.toHaveBeenCalled()
    expect(settingsFetchAllMock).not.toHaveBeenCalled()
  })
})

describe('providerStore reorderProviders', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    chatStoreState.sessions = {}
    runtimeStoreState.selections = {}
    providersApiMock.list.mockResolvedValue({ providers: [], activeId: null })
  })

  it('optimistically applies the new order before the request resolves', async () => {
    const a = makeProvider({ id: 'a', name: 'A' })
    const b = makeProvider({ id: 'b', name: 'B' })
    const c = makeProvider({ id: 'c', name: 'C' })

    let resolveReorder: (value: { providers: SavedProvider[]; providerOrder?: string[] }) => void = () => {}
    providersApiMock.reorder.mockReturnValue(
      new Promise((resolve) => {
        resolveReorder = resolve
      }),
    )

    const { useProviderStore } = await import('./providerStore')
    useProviderStore.setState({ providers: [a, b, c], activeId: null })

    const promise = useProviderStore.getState().reorderProviders(['c', 'a', 'b'])

    // Optimistic update is visible immediately, before the API resolves.
    expect(useProviderStore.getState().providers.map((p) => p.id)).toEqual(['c', 'a', 'b'])

    resolveReorder({ providers: [c, a, b] })
    await promise

    expect(providersApiMock.reorder).toHaveBeenCalledWith(['c', 'a', 'b'])
    expect(useProviderStore.getState().providers.map((p) => p.id)).toEqual(['c', 'a', 'b'])
  })

  it('optimistically applies full display order including built-in providers', async () => {
    const a = makeProvider({ id: 'a', name: 'A' })
    const b = makeProvider({ id: 'b', name: 'B' })
    providersApiMock.reorder.mockResolvedValue({
      providers: [b, a],
      providerOrder: ['openai-official', 'b', 'claude-official', 'a', 'grok-official', 'deepseek-account'],
    })

    const { useProviderStore } = await import('./providerStore')
    useProviderStore.setState({
      providers: [a, b],
      providerOrder: ['a', 'b', 'claude-official', 'openai-official', 'grok-official', 'deepseek-account'],
      activeId: null,
    })

    const reordered = ['openai-official', 'b', 'claude-official', 'a', 'grok-official', 'deepseek-account']
    await useProviderStore.getState().reorderProviders(reordered)

    expect(providersApiMock.reorder).toHaveBeenCalledWith(reordered)
    expect(useProviderStore.getState().providerOrder).toEqual(reordered)
    expect(useProviderStore.getState().providers.map((p) => p.id)).toEqual(['b', 'a'])
  })

  it('keeps the dragged order and active provider after settings refetches the list', async () => {
    const a = makeProvider({ id: 'a', name: 'A' })
    const b = makeProvider({ id: 'b', name: 'B' })
    const draggedOrder = ['openai-official', 'b', 'claude-official', 'a', 'grok-official', 'deepseek-account']
    providersApiMock.reorder.mockResolvedValue({ providers: [b, a], providerOrder: draggedOrder })
    providersApiMock.list.mockResolvedValue({ providers: [b, a], activeId: a.id, providerOrder: draggedOrder })

    const { useProviderStore } = await import('./providerStore')
    useProviderStore.setState({
      providers: [a, b],
      providerOrder: ['a', 'b', 'claude-official', 'openai-official', 'grok-official', 'deepseek-account'],
      activeId: a.id,
    })

    await useProviderStore.getState().reorderProviders(draggedOrder)
    expect(providersApiMock.reorder).toHaveBeenCalledWith(draggedOrder)
    expect(useProviderStore.getState().activeId).toBe(a.id)
    // Closing and reopening Settings mounts the page and calls fetchProviders again.
    await useProviderStore.getState().fetchProviders()

    expect(useProviderStore.getState().providerOrder).toEqual(draggedOrder)
    expect(useProviderStore.getState().providers.map((p) => p.id)).toEqual(['b', 'a'])
    expect(useProviderStore.getState().activeId).toBe(a.id)
  })

  it('falls back to saved providers plus built-ins when an older server omits providerOrder', async () => {
    const a = makeProvider({ id: 'a', name: 'A' })
    const b = makeProvider({ id: 'b', name: 'B' })
    providersApiMock.list.mockResolvedValue({ providers: [b, a], activeId: a.id })

    const { useProviderStore } = await import('./providerStore')
    useProviderStore.setState({
      providers: [],
      providerOrder: ['openai-official', 'claude-official', 'grok-official', 'deepseek-account'],
      activeId: null,
    })

    await useProviderStore.getState().fetchProviders()

    expect(useProviderStore.getState().providerOrder).toEqual([
      'b', 'a', 'claude-official', 'openai-official', 'grok-official', 'deepseek-account',
    ])
    expect(useProviderStore.getState().providers.map((p) => p.id)).toEqual(['b', 'a'])
    expect(useProviderStore.getState().activeId).toBe(a.id)
  })

  it('rolls back to the previous order when the request fails', async () => {
    const a = makeProvider({ id: 'a', name: 'A' })
    const b = makeProvider({ id: 'b', name: 'B' })
    providersApiMock.reorder.mockRejectedValue(new Error('network down'))

    const { useProviderStore } = await import('./providerStore')
    useProviderStore.setState({ providers: [a, b], activeId: null })

    await useProviderStore.getState().reorderProviders(['b', 'a'])

    // Rolls back to the pre-drag order and surfaces the error.
    expect(useProviderStore.getState().providers.map((p) => p.id)).toEqual(['a', 'b'])
    expect(useProviderStore.getState().error).toBe('network down')
  })

  it('refetches instead of reordering when the id set is stale', async () => {
    const a = makeProvider({ id: 'a', name: 'A' })
    const b = makeProvider({ id: 'b', name: 'B' })
    providersApiMock.list.mockResolvedValue({ providers: [a, b], activeId: null })

    const { useProviderStore } = await import('./providerStore')
    useProviderStore.setState({ providers: [a, b], activeId: null })

    // Only one id supplied — the list changed under us, so don't persist a bad order.
    await useProviderStore.getState().reorderProviders(['a'])

    expect(providersApiMock.reorder).not.toHaveBeenCalled()
    expect(providersApiMock.list).toHaveBeenCalled()
  })
})

describe('providerStore cc-switch import', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    chatStoreState.sessions = {}
    runtimeStoreState.selections = {}
    providersApiMock.list.mockResolvedValue({ providers: [], activeId: null })
  })

  it('returns the scan result untouched', async () => {
    const scan = {
      available: true,
      source: 'json' as const,
      configDir: '/Users/tester/.cc-switch',
      candidates: [],
    }
    providersApiMock.scanCcSwitch.mockResolvedValue(scan)

    const { useProviderStore } = await import('./providerStore')

    await expect(useProviderStore.getState().scanCcSwitch()).resolves.toEqual(scan)
  })

  it('refreshes the provider list through the shared path after importing', async () => {
    const imported = makeProvider({ id: 'imported-1', name: 'Imported' })
    providersApiMock.importCcSwitch.mockResolvedValue({ imported: [imported], skipped: [] })
    providersApiMock.list.mockResolvedValue({ providers: [imported], activeId: null })

    const { useProviderStore } = await import('./providerStore')
    const result = await useProviderStore.getState().importCcSwitch(['source-1'])

    expect(providersApiMock.importCcSwitch).toHaveBeenCalledWith(['source-1'])
    expect(providersApiMock.list).toHaveBeenCalled()
    expect(result.imported).toEqual([imported])
    expect(useProviderStore.getState().providers).toEqual([imported])
  })

  // Refetching after a wholly skipped import would only churn the list and drop
  // any in-flight optimistic order for nothing.
  it('skips the refresh when the server imported nothing', async () => {
    providersApiMock.importCcSwitch.mockResolvedValue({
      imported: [],
      skipped: [{ sourceId: 'source-1', reason: 'no-api-key' }],
    })

    const { useProviderStore } = await import('./providerStore')
    const result = await useProviderStore.getState().importCcSwitch(['source-1'])

    expect(providersApiMock.list).not.toHaveBeenCalled()
    expect(result.skipped).toHaveLength(1)
  })

  it('propagates an import failure to the caller instead of swallowing it', async () => {
    providersApiMock.importCcSwitch.mockRejectedValue(new Error('config locked'))

    const { useProviderStore } = await import('./providerStore')

    await expect(useProviderStore.getState().importCcSwitch(['source-1'])).rejects.toThrow('config locked')
    expect(providersApiMock.list).not.toHaveBeenCalled()
  })
})

describe('providerStore fetchModels', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    providersApiMock.list.mockResolvedValue({ providers: [], activeId: null })
  })

  it('passes the typed request through and returns the model list', async () => {
    providersApiMock.fetchModels.mockResolvedValue({
      ok: true,
      models: [{ id: 'gpt-5', ownedBy: 'openai' }],
      endpoint: 'https://api.example.invalid/v1/models',
    })

    const { useProviderStore } = await import('./providerStore')
    const result = await useProviderStore.getState().fetchModels({
      baseUrl: 'https://api.example.invalid',
      apiKey: 'sk-test',
    })

    expect(providersApiMock.fetchModels).toHaveBeenCalledWith({
      baseUrl: 'https://api.example.invalid',
      apiKey: 'sk-test',
    })
    expect(result).toEqual(expect.objectContaining({ ok: true }))
  })

  // An upstream failure is a resolved `ok: false`, not a rejection — resolving
  // it as an error would hide the code the UI switches on.
  it('resolves an upstream failure rather than throwing', async () => {
    providersApiMock.fetchModels.mockResolvedValue({
      ok: false,
      errorCode: 'auth-failed',
      message: '401 Unauthorized',
      httpStatus: 401,
      endpointsTried: ['https://api.example.invalid/v1/models'],
    })

    const { useProviderStore } = await import('./providerStore')
    const result = await useProviderStore.getState().fetchModels({
      baseUrl: 'https://api.example.invalid',
      apiKey: 'sk-bad',
    })

    expect(result).toEqual(expect.objectContaining({ ok: false, errorCode: 'auth-failed' }))
  })
})

describe('providerStore Antigravity ACP status', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    window.localStorage.clear()
    providersApiMock.list.mockResolvedValue({ providers: [], activeId: null })
  })

  it('pre-warms Antigravity discovery on fetchProviders and caches discovered models for instant cold-start hydration', async () => {
    const initial = {
      id: 'antigravity-acp' as const,
      kind: 'acp' as const,
      status: 'unchecked' as const,
      models: [],
    }
    const discovered = {
      id: 'antigravity-acp' as const,
      kind: 'acp' as const,
      status: 'ready' as const,
      models: [
        { id: 'gemini-3.8-pro', name: 'Gemini 3.8 Pro', supportedReasoningEfforts: ['low', 'high'], defaultReasoningEffort: 'high' },
        { id: 'gemini-3.8-flash', name: 'Gemini 3.8 Flash', supportedReasoningEfforts: ['low', 'medium', 'high'], defaultReasoningEffort: 'medium' },
      ],
      currentModelId: 'gemini-3.8-pro',
      currentEffortLevel: 'high' as const,
      version: '1.5.18',
    }
    let resolveDiscover: (value: { antigravity: typeof discovered }) => void = () => {}
    providersApiMock.list.mockResolvedValue({ providers: [], activeId: null, antigravity: initial })
    providersApiMock.discoverAntigravity.mockReturnValue(
      new Promise((resolve) => { resolveDiscover = resolve }),
    )

    const { useProviderStore } = await import('./providerStore')
    useProviderStore.setState({ antigravity: undefined, antigravityEnabled: true, antigravityDiscovering: false })
    await useProviderStore.getState().fetchProviders()
    expect(providersApiMock.discoverAntigravity).toHaveBeenCalledTimes(1)
    expect(useProviderStore.getState().antigravityDiscovering).toBe(true)

    // Calling discoverAntigravity again while in flight reuses the single pending request.
    const joined = useProviderStore.getState().discoverAntigravity()
    expect(providersApiMock.discoverAntigravity).toHaveBeenCalledTimes(1)

    resolveDiscover({ antigravity: discovered })
    const result = await joined
    expect(result).toEqual(discovered)
    expect(useProviderStore.getState().antigravity).toEqual(discovered)
    expect(useProviderStore.getState().antigravityDiscovering).toBe(false)

    // On a subsequent cold start when /api/providers returns unchecked with empty models,
    // the cached catalog is hydrated immediately so ModelSelector shows all models right away.
    let resolveColdRefresh: (value: { antigravity: typeof discovered }) => void = () => {}
    providersApiMock.discoverAntigravity.mockReturnValue(
      new Promise((resolve) => { resolveColdRefresh = resolve }),
    )
    useProviderStore.setState({ antigravity: undefined, hasLoadedProviders: false })
    await useProviderStore.getState().fetchProviders()
    expect(useProviderStore.getState().antigravity?.models).toEqual(discovered.models)
    expect(useProviderStore.getState().antigravity?.currentModelId).toBe('gemini-3.8-pro')
    resolveColdRefresh({ antigravity: discovered })
    await Promise.resolve()
  })

  it('does not overwrite a fresher discoverAntigravity result with an earlier stale list() response', async () => {
    let resolveList: (value: unknown) => void = () => {}
    providersApiMock.list.mockReturnValue(new Promise((resolve) => { resolveList = resolve }))
    const discovered = {
      id: 'antigravity-acp' as const,
      kind: 'acp' as const,
      status: 'ready' as const,
      models: [{ id: 'gemini-3.8-pro', name: 'Gemini 3.8 Pro' }],
    }
    providersApiMock.discoverAntigravity.mockResolvedValue({ antigravity: discovered })

    const { useProviderStore } = await import('./providerStore')
    const fetchPromise = useProviderStore.getState().fetchProviders()
    await useProviderStore.getState().discoverAntigravity()
    resolveList({
      providers: [],
      activeId: null,
      antigravity: { id: 'antigravity-acp', kind: 'acp', status: 'unchecked', models: [] },
    })
    await fetchPromise

    expect(useProviderStore.getState().antigravity).toEqual(discovered)
  })

  it('persists antigravityEnabled via setAntigravityEnabled', async () => {
    const { useProviderStore } = await import('./providerStore')
    useProviderStore.getState().setAntigravityEnabled(false)
    expect(useProviderStore.getState().antigravityEnabled).toBe(false)
    expect(window.localStorage.getItem('cc-haha-antigravity-enabled')).toBe('0')

    useProviderStore.getState().setAntigravityEnabled(true)
    expect(useProviderStore.getState().antigravityEnabled).toBe(true)
    expect(window.localStorage.getItem('cc-haha-antigravity-enabled')).toBe('1')
  })

  it('auto-rediscovers Antigravity on syncExternalChanges when an external account switch invalidates status to unchecked and lets force refresh supersede an in-flight probe', async () => {
    const accountA = {
      id: 'antigravity-acp' as const,
      kind: 'acp' as const,
      status: 'ready' as const,
      models: [{ id: 'claude-opus-5-5', name: 'Claude Opus 5.5' }],
      tier: { id: 'pro', name: 'Google AI Pro' },
      account: { email: 'alice@example.com', authMethod: 'consumer', fingerprint: '1111aaaa' },
    }
    const accountBUnchecked = {
      id: 'antigravity-acp' as const,
      kind: 'acp' as const,
      status: 'unchecked' as const,
      models: [],
      account: { email: 'bob@example.com', authMethod: 'consumer', fingerprint: '2222bbbb' },
    }
    const accountBReady = {
      id: 'antigravity-acp' as const,
      kind: 'acp' as const,
      status: 'ready' as const,
      models: [{ id: 'claude-opus-5-5', name: 'Claude Opus 5.5' }],
      tier: { id: 'ultra', name: 'Google AI Ultra' },
      account: { email: 'bob@example.com', authMethod: 'consumer', fingerprint: '2222bbbb' },
    }

    let resolveAuto: (value: { antigravity: typeof accountA }) => void = () => {}
    providersApiMock.list.mockResolvedValue({ providers: [], activeId: null, antigravity: accountBUnchecked })
    providersApiMock.discoverAntigravity
      .mockReturnValueOnce(new Promise((resolve) => { resolveAuto = resolve }))
      .mockResolvedValueOnce({ antigravity: accountBReady })

    const { useProviderStore } = await import('./providerStore')
    useProviderStore.setState({ antigravity: accountA, antigravityEnabled: true, hasLoadedProviders: true })

    await useProviderStore.getState().syncExternalChanges()
    expect(providersApiMock.discoverAntigravity).toHaveBeenCalledTimes(1)
    expect(providersApiMock.discoverAntigravity).toHaveBeenLastCalledWith()

    // A manual force refresh bypasses the in-flight probe and wins even if the older probe settles later.
    const forced = await useProviderStore.getState().discoverAntigravity({ force: true })
    expect(providersApiMock.discoverAntigravity).toHaveBeenCalledTimes(2)
    expect(providersApiMock.discoverAntigravity).toHaveBeenLastCalledWith({ force: true })
    expect(forced).toEqual(accountBReady)
    expect(useProviderStore.getState().antigravity).toEqual(accountBReady)

    resolveAuto({ antigravity: accountA })
    await Promise.resolve()
    expect(useProviderStore.getState().antigravity).toEqual(accountBReady)
  })
})

describe('providerStore Magpie live sync and session model preservation', () => {
  beforeEach(async () => {
    vi.clearAllMocks()
    chatStoreState.sessions = {}
    runtimeStoreState.selections = {}
    providersApiMock.magpie.mockResolvedValue({
      status: { installed: true, running: true, baseUrl: 'http://127.0.0.1:3425' },
      models: [],
    })
    const { useMagpieStore } = await import('./magpieStore')
    useMagpieStore.setState({ state: null, loading: false })
  })

  it('preserves non-slot Magpie catalog models across cold-start fetchProviders and updateProvider', async () => {
    const magpie = makeProvider({
      id: 'magpie',
      presetId: 'magpie',
      name: 'Magpie',
      apiKey: '',
      baseUrl: 'http://127.0.0.1:3425',
      models: { main: 'deepseek/pro', haiku: 'deepseek/pro', sonnet: 'deepseek/pro', opus: 'deepseek/pro' },
      modelContextWindows: { 'openai/gpt-5.4': 400_000, 'claude/claude-opus-5-5': 1_000_000 },
    })
    providersApiMock.list.mockResolvedValue({ providers: [magpie], activeId: 'magpie' })
    providersApiMock.update.mockResolvedValue({ provider: { ...magpie, autoCompactWindow: 272_000 } })

    // Session 1 runs a Magpie catalog model in modelContextWindows; Session 2 runs an Ollama model not in limits.
    runtimeStoreState.selections = {
      'session-1': { providerId: 'magpie', modelId: 'claude/claude-opus-5-5[1m]' },
      'session-2': { providerId: 'magpie', modelId: 'ollama/qwen3.6:27b' },
    }
    chatStoreState.sessions = {
      'session-1': { connectionState: 'connected', chatState: 'idle' },
      'session-2': { connectionState: 'connected', chatState: 'idle' },
    }

    const { useProviderStore } = await import('./providerStore')
    useProviderStore.setState({ providers: [], activeId: null, hasLoadedProviders: false })
    await useProviderStore.getState().fetchProviders()

    // Cold start must not reset either session back to deepseek/pro.
    expect(setSelectionMock).not.toHaveBeenCalled()
    expect(setSessionRuntimeMock).not.toHaveBeenCalled()

    // With live Magpie catalog loaded, saving an unrelated edit still keeps catalog models intact.
    const { useMagpieStore } = await import('./magpieStore')
    useMagpieStore.setState({
      state: {
        status: { installed: true, running: true, baseUrl: 'http://127.0.0.1:3425' },
        models: [
          { id: 'deepseek/pro', runtimeId: 'deepseek/pro', displayName: 'DeepSeek Pro', provider: 'deepseek', isGroup: false, reasoningEfforts: [] },
          { id: 'claude/claude-opus-5-5', runtimeId: 'claude/claude-opus-5-5[1m]', displayName: 'Claude Opus 5.5', provider: 'claude', isGroup: false, contextWindow: 1_000_000, reasoningEfforts: [] },
          { id: 'ollama/qwen3.6:27b', runtimeId: 'ollama/qwen3.6:27b', displayName: 'Qwen3.6 27B', provider: 'ollama', isGroup: false, reasoningEfforts: [] },
        ],
      },
    })

    await useProviderStore.getState().updateProvider('magpie', { autoCompactWindow: 272_000 })
    expect(setSelectionMock).toHaveBeenCalledWith('session-1', { providerId: 'magpie', modelId: 'claude/claude-opus-5-5[1m]' })
    expect(setSelectionMock).toHaveBeenCalledWith('session-2', { providerId: 'magpie', modelId: 'ollama/qwen3.6:27b' })
  })

  it('syncExternalChanges picks up external Magpie Connect/Switch/Disconnect and refreshes model state', async () => {
    const glm = makeProvider({ id: 'glm', name: 'GLM', models: { main: 'glm-5.1', haiku: 'glm-5.1', sonnet: 'glm-5.1', opus: 'glm-5.1' } })
    const magpieA = makeProvider({ id: 'magpie', presetId: 'magpie', name: 'Magpie', models: { main: 'deepseek/pro', haiku: 'deepseek/pro', sonnet: 'deepseek/pro', opus: 'deepseek/pro' } })
    const magpieB = makeProvider({ id: 'magpie', presetId: 'magpie', name: 'Magpie', models: { main: 'kimi/kimi-k3', haiku: 'kimi/kimi-k3', sonnet: 'kimi/kimi-k3', opus: 'kimi/kimi-k3' } })

    const { useProviderStore } = await import('./providerStore')
    useProviderStore.setState({ providers: [glm], activeId: 'glm', hasLoadedProviders: true })

    // No external change -> does not trigger model refresh.
    providersApiMock.list.mockResolvedValueOnce({ providers: [glm], activeId: 'glm' })
    expect(await useProviderStore.getState().syncExternalChanges()).toBe(false)
    expect(settingsRefreshModelStateMock).not.toHaveBeenCalled()

    // External Magpie Connect -> updates store, refreshes settings model state and Magpie catalog.
    providersApiMock.list.mockResolvedValueOnce({ providers: [glm, magpieA], activeId: 'magpie' })
    expect(await useProviderStore.getState().syncExternalChanges()).toBe(true)
    expect(useProviderStore.getState().activeId).toBe('magpie')
    expect(settingsRefreshModelStateMock).toHaveBeenCalledTimes(1)
    expect(providersApiMock.magpie).toHaveBeenCalledTimes(1)

    // External Magpie model switch -> updates main model and refreshes model state.
    providersApiMock.list.mockResolvedValueOnce({ providers: [glm, magpieB], activeId: 'magpie' })
    expect(await useProviderStore.getState().syncExternalChanges()).toBe(true)
    expect(useProviderStore.getState().providers.find((p) => p.id === 'magpie')?.models.main).toBe('kimi/kimi-k3')
    expect(settingsRefreshModelStateMock).toHaveBeenCalledTimes(2)

    // External Magpie Disconnect -> restores activeId back to glm.
    providersApiMock.list.mockResolvedValueOnce({ providers: [glm], activeId: 'glm' })
    expect(await useProviderStore.getState().syncExternalChanges()).toBe(true)
    expect(useProviderStore.getState().activeId).toBe('glm')
    expect(settingsRefreshModelStateMock).toHaveBeenCalledTimes(3)
  })
})
