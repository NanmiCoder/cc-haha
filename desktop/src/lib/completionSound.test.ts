import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  COMPLETION_SOUND_STORAGE_KEY,
  persistCompletionSoundPreference,
  playCompletionSound,
  previewCompletionSound,
  primeCompletionSound,
  readCompletionSoundPreference,
  resetCompletionSoundForTests,
} from './completionSound'
import { useCompletionSoundStore } from '../stores/completionSoundStore'

type MockOscillator = {
  type: OscillatorType
  frequency: { setValueAtTime: ReturnType<typeof vi.fn> }
  connect: ReturnType<typeof vi.fn>
  disconnect: ReturnType<typeof vi.fn>
  start: ReturnType<typeof vi.fn>
  stop: ReturnType<typeof vi.fn>
  onended: (() => void) | null
}

type MockGain = {
  gain: {
    setValueAtTime: ReturnType<typeof vi.fn>
    linearRampToValueAtTime: ReturnType<typeof vi.fn>
    exponentialRampToValueAtTime: ReturnType<typeof vi.fn>
  }
  connect: ReturnType<typeof vi.fn>
  disconnect: ReturnType<typeof vi.fn>
}

type MockAudioContextInstance = {
  state: AudioContextState
  currentTime: number
  destination: object
  oscillators: MockOscillator[]
  gains: MockGain[]
  createOscillator: ReturnType<typeof vi.fn>
  createGain: ReturnType<typeof vi.fn>
  resume: ReturnType<typeof vi.fn>
  close: ReturnType<typeof vi.fn>
}

function createMockAudioContextClass(options?: {
  initialState?: AudioContextState
  resumeImpl?: (instance: MockAudioContextInstance) => Promise<void>
  throwOnConstruct?: boolean
  throwOnCreateOscillator?: boolean
}) {
  const instances: MockAudioContextInstance[] = []

  class MockAudioContext {
    state: AudioContextState
    currentTime = 1.5
    destination = {}
    oscillators: MockOscillator[] = []
    gains: MockGain[] = []
    createOscillator: ReturnType<typeof vi.fn>
    createGain: ReturnType<typeof vi.fn>
    resume: ReturnType<typeof vi.fn>
    close: ReturnType<typeof vi.fn>

    constructor() {
      if (options?.throwOnConstruct) {
        throw new Error('AudioContext blocked')
      }
      this.state = options?.initialState ?? 'running'
      this.createOscillator = vi.fn(() => {
        if (options?.throwOnCreateOscillator) {
          throw new Error('createOscillator failed')
        }
        const osc: MockOscillator = {
          type: 'sine',
          frequency: { setValueAtTime: vi.fn() },
          connect: vi.fn(),
          disconnect: vi.fn(),
          start: vi.fn(),
          stop: vi.fn(),
          onended: null,
        }
        this.oscillators.push(osc)
        return osc
      })
      this.createGain = vi.fn(() => {
        const gain: MockGain = {
          gain: {
            setValueAtTime: vi.fn(),
            linearRampToValueAtTime: vi.fn(),
            exponentialRampToValueAtTime: vi.fn(),
          },
          connect: vi.fn(),
          disconnect: vi.fn(),
        }
        this.gains.push(gain)
        return gain
      })
      this.resume = vi.fn(async () => {
        if (options?.resumeImpl) {
          await options.resumeImpl(this as unknown as MockAudioContextInstance)
          return
        }
        this.state = 'running'
      })
      this.close = vi.fn(async () => {
        this.state = 'closed'
      })
      instances.push(this as unknown as MockAudioContextInstance)
    }
  }

  return { MockAudioContext, instances }
}

describe('completionSound', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-12-03T08:00:00.000Z'))
    localStorage.clear()
    resetCompletionSoundForTests()
    useCompletionSoundStore.setState({ enabled: false })
  })

  afterEach(() => {
    resetCompletionSoundForTests()
    vi.unstubAllGlobals()
    vi.useRealTimers()
  })

  it('defaults to disabled and does not create AudioContext when off', async () => {
    const { MockAudioContext, instances } = createMockAudioContextClass()
    vi.stubGlobal('AudioContext', MockAudioContext)

    expect(readCompletionSoundPreference()).toBe(false)
    await expect(playCompletionSound({ dedupeKey: 'turn-1' })).resolves.toBe(false)
    expect(instances).toHaveLength(0)
  })

  it('persists preference via localStorage and store and handles invalid/blocked storage safely', () => {
    persistCompletionSoundPreference(true)
    expect(localStorage.getItem(COMPLETION_SOUND_STORAGE_KEY)).toBe('1')
    expect(readCompletionSoundPreference()).toBe(true)

    persistCompletionSoundPreference(false)
    expect(localStorage.getItem(COMPLETION_SOUND_STORAGE_KEY)).toBe('0')
    expect(readCompletionSoundPreference()).toBe(false)

    localStorage.setItem(COMPLETION_SOUND_STORAGE_KEY, 'yes')
    expect(readCompletionSoundPreference()).toBe(false)

    useCompletionSoundStore.getState().setEnabled(true)
    expect(useCompletionSoundStore.getState().enabled).toBe(true)
    expect(localStorage.getItem(COMPLETION_SOUND_STORAGE_KEY)).toBe('1')

    const brokenStorage = {
      getItem: () => { throw new Error('denied') },
      setItem: () => { throw new Error('denied') },
    }
    expect(readCompletionSoundPreference(brokenStorage)).toBe(false)
    expect(persistCompletionSoundPreference(true, brokenStorage)).toBe(false)

    // If localStorage.setItem fails, the store keeps enabled aligned with storage.
    useCompletionSoundStore.setState({ enabled: false })
    localStorage.setItem(COMPLETION_SOUND_STORAGE_KEY, '0')
    const setItemSpy = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('QuotaExceededError')
    })
    try {
      useCompletionSoundStore.getState().setEnabled(true)
      expect(useCompletionSoundStore.getState().enabled).toBe(false)
    } finally {
      setItemSpy.mockRestore()
    }
  })

  it('synthesizes a two-tone sine chime with exponential decay when enabled', async () => {
    const { MockAudioContext, instances } = createMockAudioContextClass()
    vi.stubGlobal('AudioContext', MockAudioContext)
    persistCompletionSoundPreference(true)

    await expect(playCompletionSound({ dedupeKey: 'turn-1' })).resolves.toBe(true)
    expect(instances).toHaveLength(1)
    const ctx = instances[0]!
    expect(ctx.oscillators).toHaveLength(2)
    expect(ctx.gains).toHaveLength(2)

    expect(ctx.oscillators[0]!.type).toBe('sine')
    expect(ctx.oscillators[0]!.frequency.setValueAtTime).toHaveBeenCalledWith(523.25, 1.5)
    expect(ctx.oscillators[1]!.frequency.setValueAtTime).toHaveBeenCalledWith(783.99, 1.595)
    expect(ctx.gains[0]!.gain.exponentialRampToValueAtTime).toHaveBeenCalled()
    expect(ctx.gains[1]!.gain.exponentialRampToValueAtTime).toHaveBeenCalled()
    expect(ctx.oscillators[0]!.connect).toHaveBeenCalledWith(ctx.gains[0])
    expect(ctx.gains[0]!.connect).toHaveBeenCalledWith(ctx.destination)
    expect(ctx.oscillators[0]!.start).toHaveBeenCalledWith(1.5)
    expect(ctx.oscillators[0]!.stop).toHaveBeenCalled()

    ctx.oscillators[0]!.onended?.()
    expect(ctx.oscillators[0]!.disconnect).toHaveBeenCalled()
    expect(ctx.gains[0]!.disconnect).toHaveBeenCalled()
  })

  it('plays preview chime even when disabled without activating completion cooldown', async () => {
    const { MockAudioContext, instances } = createMockAudioContextClass()
    vi.stubGlobal('AudioContext', MockAudioContext)

    await expect(previewCompletionSound()).resolves.toBe(true)
    expect(instances[0]!.oscillators).toHaveLength(2)

    // Enabling immediately after preview still allows a real completion chime right away.
    persistCompletionSoundPreference(true)
    await expect(playCompletionSound({ dedupeKey: 'turn-after-preview' })).resolves.toBe(true)
    expect(instances[0]!.oscillators).toHaveLength(4)
  })

  it('suppresses duplicate dedupeKeys and enforces the 750ms cooldown across completions', async () => {
    const { MockAudioContext, instances } = createMockAudioContextClass()
    vi.stubGlobal('AudioContext', MockAudioContext)
    persistCompletionSoundPreference(true)

    await expect(playCompletionSound({ dedupeKey: 'turn-1' })).resolves.toBe(true)
    expect(instances[0]!.oscillators).toHaveLength(2)

    // Within 750ms cooldown: another distinct turn is coalesced and recorded.
    vi.advanceTimersByTime(749)
    await expect(playCompletionSound({ dedupeKey: 'turn-2' })).resolves.toBe(false)
    expect(instances[0]!.oscillators).toHaveLength(2)

    // At 750ms: both the original key and the coalesced key stay suppressed, while a fresh key plays.
    vi.advanceTimersByTime(1)
    await expect(playCompletionSound({ dedupeKey: 'turn-1' })).resolves.toBe(false)
    await expect(playCompletionSound({ dedupeKey: 'turn-2' })).resolves.toBe(false)
    await expect(playCompletionSound({ dedupeKey: 'turn-3' })).resolves.toBe(true)
    expect(instances[0]!.oscillators).toHaveLength(4)
  })

  it('drops stale chimes when ctx.resume() hangs past timeout and handles WebKit interrupted state', async () => {
    persistCompletionSoundPreference(true)

    let releaseHangingResume!: () => void
    const hanging = createMockAudioContextClass({
      initialState: 'suspended',
      resumeImpl: (instance) => new Promise<void>((resolve) => {
        releaseHangingResume = () => {
          instance.state = 'running'
          resolve()
        }
      }),
    })
    vi.stubGlobal('AudioContext', hanging.MockAudioContext)

    const stalePlay = playCompletionSound({ dedupeKey: 'stale-turn' })
    await vi.advanceTimersByTimeAsync(250)
    await expect(stalePlay).resolves.toBe(false)
    expect(hanging.instances[0]!.oscillators).toHaveLength(0)

    // Minutes later, an unrelated gesture resolves the old resume(); the dropped call must NOT fire.
    await vi.advanceTimersByTimeAsync(120_000)
    releaseHangingResume()
    await Promise.resolve()
    expect(hanging.instances[0]!.oscillators).toHaveLength(0)

    // WebKit 'interrupted' state also resumes cleanly when allowed.
    resetCompletionSoundForTests()
    const interrupted = createMockAudioContextClass({
      initialState: 'interrupted' as AudioContextState,
    })
    vi.stubGlobal('AudioContext', interrupted.MockAudioContext)
    await expect(playCompletionSound({ dedupeKey: 'webkit-interrupted' })).resolves.toBe(true)
    expect(interrupted.instances[0]!.resume).toHaveBeenCalledTimes(1)
    expect(interrupted.instances[0]!.oscillators).toHaveLength(2)
  })

  it('resumes a suspended AudioContext when allowed and no-ops when still suspended or rejected', async () => {
    persistCompletionSoundPreference(true)

    const resumable = createMockAudioContextClass({ initialState: 'suspended' })
    vi.stubGlobal('AudioContext', resumable.MockAudioContext)
    await expect(playCompletionSound({ dedupeKey: 'turn-resume-ok' })).resolves.toBe(true)
    expect(resumable.instances[0]!.resume).toHaveBeenCalledTimes(1)
    expect(resumable.instances[0]!.oscillators).toHaveLength(2)

    resetCompletionSoundForTests()
    const stuckSuspended = createMockAudioContextClass({
      initialState: 'suspended',
      resumeImpl: async () => {
        // Autoplay policy kept context suspended.
      },
    })
    vi.stubGlobal('AudioContext', stuckSuspended.MockAudioContext)
    await expect(playCompletionSound({ dedupeKey: 'turn-stuck' })).resolves.toBe(false)
    expect(stuckSuspended.instances[0]!.oscillators).toHaveLength(0)

    resetCompletionSoundForTests()
    const rejectedResume = createMockAudioContextClass({
      initialState: 'suspended',
      resumeImpl: async () => {
        throw new Error('NotAllowedError')
      },
    })
    vi.stubGlobal('AudioContext', rejectedResume.MockAudioContext)
    await expect(playCompletionSound({ dedupeKey: 'turn-rejected' })).resolves.toBe(false)
    expect(rejectedResume.instances[0]!.oscillators).toHaveLength(0)
  })

  it('gracefully no-ops when AudioContext is missing or throws', async () => {
    persistCompletionSoundPreference(true)

    vi.stubGlobal('AudioContext', undefined)
    vi.stubGlobal('webkitAudioContext', undefined)
    await expect(playCompletionSound({ dedupeKey: 'no-audio' })).resolves.toBe(false)

    const throwingCtor = createMockAudioContextClass({ throwOnConstruct: true })
    vi.stubGlobal('AudioContext', throwingCtor.MockAudioContext)
    await expect(playCompletionSound({ dedupeKey: 'ctor-throw' })).resolves.toBe(false)

    resetCompletionSoundForTests()
    const throwingNode = createMockAudioContextClass({ throwOnCreateOscillator: true })
    vi.stubGlobal('AudioContext', throwingNode.MockAudioContext)
    await expect(playCompletionSound({ dedupeKey: 'node-throw' })).resolves.toBe(false)
  })

  it('primes AudioContext synchronously on user gesture without playing or tripping cooldown', async () => {
    const audio = createMockAudioContextClass({ initialState: 'suspended' })
    vi.stubGlobal('AudioContext', audio.MockAudioContext)

    // No-op when preference is disabled.
    primeCompletionSound()
    expect(audio.instances).toHaveLength(0)

    // Enabling via store primes AudioContext without scheduling oscillators or touching cooldown.
    useCompletionSoundStore.getState().setEnabled(true)
    expect(audio.instances).toHaveLength(1)
    expect(audio.instances[0]!.resume).toHaveBeenCalledTimes(1)
    expect(audio.instances[0]!.oscillators).toHaveLength(0)

    // Subsequent async completion chime plays immediately on the now-running context.
    await expect(playCompletionSound({ dedupeKey: 'post-prime-turn' })).resolves.toBe(true)
    expect(audio.instances[0]!.oscillators).toHaveLength(2)

    // Swallows synchronous or asynchronous resume failures cleanly.
    resetCompletionSoundForTests()
    const rejecting = createMockAudioContextClass({
      initialState: 'suspended',
      resumeImpl: () => Promise.reject(new Error('NotAllowedError')),
    })
    vi.stubGlobal('AudioContext', rejecting.MockAudioContext)
    expect(() => primeCompletionSound()).not.toThrow()
    expect(rejecting.instances[0]!.resume).toHaveBeenCalledTimes(1)
  })
})
