import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { SessionListItem } from '../types/session'
import {
  isRuntimeSelectionConfirmed,
  isRuntimeSelectionPending,
  useSessionRuntimeStore,
} from './sessionRuntimeStore'
import { registerSideChatSession, unregisterSideChatSession } from '../lib/sideChatSessions'

const EXPECTED_GROK_SELECTION = {
  providerId: 'grok-official',
  modelId: 'grok-4.7',
  effortLevel: 'high',
}

describe('sessionRuntimeStore runtime cleanup', () => {
  beforeEach(() => {
    localStorage.clear()
    useSessionRuntimeStore.setState({ selections: {} })
  })

  it('keeps side-chat models in memory without changing the stored parent choice, even after close', () => {
    const store = useSessionRuntimeStore.getState()
    const parent = { providerId: 'example', modelId: 'parent-model' }
    store.setSelection('parent', parent)
    registerSideChatSession('side-runtime-test', 'parent')
    store.setSelection('side-runtime-test', { providerId: 'example', modelId: 'side-model' })
    expect(useSessionRuntimeStore.getState().selections['side-runtime-test']?.modelId).toBe('side-model')
    expect(JSON.parse(localStorage.getItem('cc-haha-session-runtime')!)).toEqual({ parent })
    unregisterSideChatSession('side-runtime-test')
    store.setSelection('side-runtime-test', { providerId: 'example', modelId: 'late-update' })
    expect(JSON.parse(localStorage.getItem('cc-haha-session-runtime')!)).toEqual({ parent })
  })

  it('keeps an explicit model choice through stale, matching, then stale metadata refreshes', () => {
    const store = useSessionRuntimeStore.getState()
    const oldSession = {
      id: 'switch-session', runtimeProviderId: 'kimi', runtimeModelId: 'k3[1m]',
    } as SessionListItem
    store.syncFromSessions([oldSession])
    const next = { providerId: 'deepseek', modelId: 'deepseek-v4-flash' }
    store.setSelection(oldSession.id, next)
    const startedWith = useSessionRuntimeStore.getState().selections

    for (const metadata of [oldSession, {
      ...oldSession, runtimeProviderId: next.providerId, runtimeModelId: next.modelId,
    }, oldSession]) {
      store.syncFromSessions([metadata], startedWith)
      expect(useSessionRuntimeStore.getState().selections[oldSession.id]).toEqual(next)
      expect(JSON.parse(localStorage.getItem('cc-haha-session-runtime')!)[oldSession.id]).toEqual(next)
    }
  })

  it('accepts later remote changes after confirmation but ignores pre-confirmation requests', () => {
    const store = useSessionRuntimeStore.getState()
    const next = { providerId: 'deepseek', modelId: 'deepseek-v4-flash' }
    store.setSelection('confirmed', next)
    const oldRequest = useSessionRuntimeStore.getState().selections
    store.settleSelection('confirmed')
    const remote = { id: 'confirmed', runtimeProviderId: 'kimi', runtimeModelId: 'k3' } as SessionListItem
    store.syncFromSessions([remote], oldRequest)
    expect(useSessionRuntimeStore.getState().selections.confirmed).toEqual(next)
    store.syncFromSessions([remote], useSessionRuntimeStore.getState().selections)
    expect(useSessionRuntimeStore.getState().selections.confirmed).toEqual({ providerId: 'kimi', modelId: 'k3' })
  })

  it('marks confirmed settlements separately from pending or rejected ones without churning on repeat acks', () => {
    const store = useSessionRuntimeStore.getState()
    const choice = { providerId: 'magpie', modelId: 'sensenova-token-plan/deepseek-flash', effortLevel: 'low' as const }

    // Rejection settle clears pending without marking confirmed.
    store.setSelection('rejected', choice)
    expect(isRuntimeSelectionPending(useSessionRuntimeStore.getState().selections.rejected)).toBe(true)
    store.settleSelection('rejected')
    expect(isRuntimeSelectionPending(useSessionRuntimeStore.getState().selections.rejected)).toBe(false)
    expect(isRuntimeSelectionConfirmed(useSessionRuntimeStore.getState().selections.rejected)).toBe(false)

    // Confirmed settle clears pending, marks confirmed, and invalidates pre-confirmation requests.
    store.setSelection('applied', choice)
    const beforeConfirm = useSessionRuntimeStore.getState().selections
    store.settleSelection('applied', { confirmed: true })
    const confirmedSelection = useSessionRuntimeStore.getState().selections.applied
    expect(isRuntimeSelectionPending(confirmedSelection)).toBe(false)
    expect(isRuntimeSelectionConfirmed(confirmedSelection)).toBe(true)
    expect(confirmedSelection).not.toBe(beforeConfirm.applied)

    // Repeat confirmed ack keeps the same object identity so fresh requests stay valid.
    store.settleSelection('applied', { confirmed: true })
    expect(useSessionRuntimeStore.getState().selections.applied).toBe(confirmedSelection)

    // Confirming an already-loaded (non-pending) localStorage selection also marks it confirmed.
    useSessionRuntimeStore.setState({ selections: { restored: choice } })
    const beforeRestoredConfirm = useSessionRuntimeStore.getState().selections
    store.settleSelection('restored', { confirmed: true })
    const restoredConfirmed = useSessionRuntimeStore.getState().selections.restored
    expect(isRuntimeSelectionConfirmed(restoredConfirmed)).toBe(true)
    expect(restoredConfirmed).not.toBe(beforeRestoredConfirm.restored)
  })

  it('preserves a moved draft choice and releases local ownership when cleared', () => {
    const store = useSessionRuntimeStore.getState()
    const next = { providerId: 'deepseek', modelId: 'deepseek-v4-flash' }
    const metadata = {
      id: 'new-session', runtimeProviderId: 'kimi', runtimeModelId: 'k3',
    } as SessionListItem
    store.setSelection('__draft__', next)
    store.moveSelection('__draft__', metadata.id)
    store.syncFromSessions([metadata])
    expect(useSessionRuntimeStore.getState().selections[metadata.id]).toEqual(next)
    store.clearSelection(metadata.id)
    store.syncFromSessions([metadata])
    expect(useSessionRuntimeStore.getState().selections[metadata.id]).toEqual({ providerId: 'kimi', modelId: 'k3' })
  })

  it.each(['grok-build', 'grok-composer-2.5-fast'])(
    'discards the retired Grok model %s before persisting it',
    (retiredModelId) => {
      useSessionRuntimeStore.getState().setSelection('session-grok', {
        providerId: 'grok-official',
        modelId: retiredModelId,
        effortLevel: 'max',
      })

      expect(useSessionRuntimeStore.getState().selections['session-grok']).toEqual(
        EXPECTED_GROK_SELECTION,
      )
      expect(JSON.parse(localStorage.getItem('cc-haha-session-runtime')!)).toEqual({
        'session-grok': EXPECTED_GROK_SELECTION,
      })
    },
  )

  it('does not let retired Grok session metadata restore the removed model', () => {
    useSessionRuntimeStore.getState().syncFromSessions([{
      id: 'session-restored-grok',
      runtimeProviderId: 'grok-official',
      runtimeModelId: 'grok-build',
      effortLevel: 'max',
    } as SessionListItem])

    expect(useSessionRuntimeStore.getState().selections['session-restored-grok']).toEqual(
      EXPECTED_GROK_SELECTION,
    )
  })

  it('cleans a retired Grok selection loaded from localStorage', async () => {
    localStorage.setItem('cc-haha-session-runtime', JSON.stringify({
      'session-loaded-grok': {
        providerId: 'grok-official',
        modelId: 'grok-build',
        effortLevel: 'max',
      },
    }))
    vi.resetModules()

    const { useSessionRuntimeStore: loadedStore } = await import('./sessionRuntimeStore')

    expect(loadedStore.getState().selections['session-loaded-grok']).toEqual(
      EXPECTED_GROK_SELECTION,
    )
    expect(JSON.parse(localStorage.getItem('cc-haha-session-runtime')!)).toEqual({
      'session-loaded-grok': EXPECTED_GROK_SELECTION,
    })
  })

  it('preserves a custom-provider xhigh selection loaded from localStorage', async () => {
    localStorage.setItem('cc-haha-session-runtime', JSON.stringify({
      'session-loaded-kimi': {
        providerId: 'kimi-provider',
        modelId: 'k3',
        effortLevel: 'xhigh',
      },
    }))
    vi.resetModules()

    const { useSessionRuntimeStore: loadedStore } = await import('./sessionRuntimeStore')

    const expectedSelection = {
      providerId: 'kimi-provider',
      modelId: 'k3',
      effortLevel: 'xhigh',
    }
    expect(loadedStore.getState().selections['session-loaded-kimi']).toEqual(
      expectedSelection,
    )
    expect(JSON.parse(localStorage.getItem('cc-haha-session-runtime')!)).toEqual({
      'session-loaded-kimi': expectedSelection,
    })
  })

  it('drops only the legacy Claude Official opus[1m] default and preserves the same suffix for third-party providers', async () => {
    localStorage.setItem('cc-haha-session-runtime', JSON.stringify({
      'session-loaded-claude': {
        providerId: null,
        modelId: 'opus[1m]',
        effortLevel: 'max',
      },
      'session-loaded-minimax': {
        providerId: 'provider-minimax',
        modelId: 'MiniMax-M3[1m]',
        effortLevel: 'max',
      },
    }))
    vi.resetModules()

    const { useSessionRuntimeStore: loadedStore } = await import('./sessionRuntimeStore')

    expect(loadedStore.getState().selections['session-loaded-claude']).toBeUndefined()
    expect(loadedStore.getState().selections['session-loaded-minimax']).toEqual({
      providerId: 'provider-minimax',
      modelId: 'MiniMax-M3[1m]',
      effortLevel: 'max',
    })
    expect(JSON.parse(localStorage.getItem('cc-haha-session-runtime')!)).toEqual({
      'session-loaded-minimax': {
        providerId: 'provider-minimax',
        modelId: 'MiniMax-M3[1m]',
        effortLevel: 'max',
      },
    })
  })

  it('migrates legacy selections without Fast to standard mode and strips Fast from non-OAuth providers', async () => {
    localStorage.setItem('cc-haha-session-runtime', JSON.stringify({
      legacy: { providerId: 'openai-official', modelId: 'gpt-6-sol', effortLevel: 'high' },
      invalid: { providerId: 'api-provider', modelId: 'gpt-6-sol', effortLevel: 'high', openAIFastMode: true },
      enabled: { providerId: 'openai-official', modelId: 'gpt-6-sol', effortLevel: 'high', openAIFastMode: true },
    }))
    vi.resetModules()
    const { useSessionRuntimeStore: loadedStore } = await import('./sessionRuntimeStore')
    expect(loadedStore.getState().selections.legacy?.openAIFastMode).toBeUndefined()
    expect(loadedStore.getState().selections.invalid?.openAIFastMode).toBeUndefined()
    expect(loadedStore.getState().selections.enabled?.openAIFastMode).toBe(true)
    expect(JSON.parse(localStorage.getItem('cc-haha-session-runtime')!).invalid.openAIFastMode).toBeUndefined()
  })

  it('keeps Fast through stale session-list refreshes and accepts an explicit remote disable', () => {
    const store = useSessionRuntimeStore.getState()
    store.setSelection('fast', { providerId: 'openai-official', modelId: 'gpt-6-sol', effortLevel: 'high', openAIFastMode: true })
    store.syncFromSessions([{ id: 'fast', runtimeProviderId: 'openai-official', runtimeModelId: 'gpt-6-sol', effortLevel: 'high' } as SessionListItem])
    expect(useSessionRuntimeStore.getState().selections.fast?.openAIFastMode).toBe(true)
    store.settleSelection('fast')
    store.syncFromSessions([{
      id: 'fast', runtimeProviderId: 'openai-official', runtimeModelId: 'gpt-6-sol', effortLevel: 'high', openAIFastMode: false,
    } as SessionListItem])
    expect(useSessionRuntimeStore.getState().selections.fast?.openAIFastMode).toBe(false)
  })

  it('does not restore a legacy Claude Official default from old session metadata', () => {
    useSessionRuntimeStore.getState().syncFromSessions([{
      id: 'legacy-claude-session',
      runtimeProviderId: null,
      runtimeModelId: 'opus[1m]',
      effortLevel: 'max',
    } as SessionListItem])

    expect(useSessionRuntimeStore.getState().selections['legacy-claude-session']).toBeUndefined()
  })
})
