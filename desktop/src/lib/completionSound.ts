export const COMPLETION_SOUND_STORAGE_KEY = 'cc-haha-completion-sound'

const DEFAULT_COOLDOWN_MS = 750
const PLAYED_HISTORY_LIMIT = 1024
const RESUME_TIMEOUT_MS = 250

export type PlayCompletionSoundOptions = {
  dedupeKey?: string
  cooldownMs?: number
  /** Bypass preference, dedupe, and cooldown checks (used for settings preview). */
  force?: boolean
}

type StorageLike = Pick<Storage, 'getItem' | 'setItem'>

type AudioContextConstructorLike = new () => AudioContext

const playedKeys = new Set<string>()
const pendingKeys = new Set<string>()
let lastPlayedAt: number | null = null
let cachedAudioContext: AudioContext | null = null

function getDefaultStorage(): StorageLike | null {
  try {
    return globalThis.localStorage ?? null
  } catch {
    return null
  }
}

function trimPlayedHistory(): void {
  while (playedKeys.size > PLAYED_HISTORY_LIMIT) {
    const oldest = playedKeys.keys().next()
    if (oldest.done) break
    playedKeys.delete(oldest.value)
  }
}

function rememberPlayedKey(dedupeKey: string | undefined): void {
  if (!dedupeKey) return
  playedKeys.add(dedupeKey)
  trimPlayedHistory()
}

export function readCompletionSoundPreference(storage: StorageLike | null = getDefaultStorage()): boolean {
  try {
    return storage?.getItem(COMPLETION_SOUND_STORAGE_KEY) === '1'
  } catch {
    return false
  }
}

export function persistCompletionSoundPreference(
  enabled: boolean,
  storage: StorageLike | null = getDefaultStorage(),
): boolean {
  try {
    if (!storage) return false
    storage.setItem(COMPLETION_SOUND_STORAGE_KEY, enabled ? '1' : '0')
    return true
  } catch {
    // Best-effort persistence: storage may be unavailable in restricted contexts.
    return false
  }
}

function resolveAudioContextConstructor(): AudioContextConstructorLike | null {
  const scope = (typeof window !== 'undefined' ? window : globalThis) as unknown as {
    AudioContext?: AudioContextConstructorLike
    webkitAudioContext?: AudioContextConstructorLike
  }
  const ctor = scope.AudioContext ?? scope.webkitAudioContext
  return typeof ctor === 'function' ? ctor : null
}

function getOrCreateAudioContext(): AudioContext | null {
  if (cachedAudioContext && (cachedAudioContext.state as string) !== 'closed') {
    return cachedAudioContext
  }
  const AudioContextCtor = resolveAudioContextConstructor()
  if (!AudioContextCtor) return null
  try {
    cachedAudioContext = new AudioContextCtor()
    return cachedAudioContext
  } catch {
    cachedAudioContext = null
    return null
  }
}

/**
 * Unlock/create the shared AudioContext synchronously inside a user gesture
 * (e.g. enabling the sound toggle or submitting a prompt) so Safari / iOS
 * WebKit H5 allows subsequent async WebSocket completion chimes without
 * playing a sound or modifying dedupe/cooldown state.
 */
export function primeCompletionSound(): void {
  if (!readCompletionSoundPreference()) return
  const ctx = getOrCreateAudioContext()
  if (!ctx) return
  const state = ctx.state as string
  if (state === 'running' || state === 'closed' || typeof ctx.resume !== 'function') return
  try {
    Promise.resolve(ctx.resume()).catch(() => {})
  } catch {
    // Best-effort gesture unlock; never throw into UI handlers.
  }
}

/**
 * Bound `ctx.resume()` so a completion sound triggered before any user gesture
 * cannot hang pending and wake up minutes later to fire a stale chime on an
 * unrelated click. Also covers WebKit's `'interrupted'` state.
 */
async function resumeAudioContextBounded(ctx: AudioContext, timeoutMs: number): Promise<boolean> {
  if (typeof ctx.resume !== 'function') return false
  let resumePromise: Promise<void>
  try {
    resumePromise = Promise.resolve(ctx.resume())
  } catch {
    return false
  }
  // Prevent unhandled rejections if the browser rejects after our timeout drops the chime.
  resumePromise.catch(() => {})

  let timer: ReturnType<typeof setTimeout> | null = null
  const outcome = await new Promise<'resolved' | 'rejected' | 'timeout'>((resolve) => {
    let settled = false
    const finish = (value: 'resolved' | 'rejected' | 'timeout') => {
      if (settled) return
      settled = true
      if (timer !== null) {
        clearTimeout(timer)
        timer = null
      }
      resolve(value)
    }
    timer = setTimeout(() => finish('timeout'), timeoutMs)
    resumePromise.then(
      () => finish('resolved'),
      () => finish('rejected'),
    )
  })

  if (outcome !== 'resolved') return false
  return (ctx.state as string) === 'running'
}

function scheduleTwoToneChime(ctx: AudioContext): boolean {
  try {
    const now = typeof ctx.currentTime === 'number' && Number.isFinite(ctx.currentTime) ? ctx.currentTime : 0
    // Gentle ascending fifth (C5 -> G5) with soft attack and exponential decay.
    const tones = [
      { frequency: 523.25, offset: 0, duration: 0.24, peakGain: 0.12 },
      { frequency: 783.99, offset: 0.095, duration: 0.34, peakGain: 0.10 },
    ]
    for (const tone of tones) {
      const start = now + tone.offset
      const end = start + tone.duration
      const oscillator = ctx.createOscillator()
      const gainNode = ctx.createGain()
      oscillator.type = 'sine'
      oscillator.frequency.setValueAtTime(tone.frequency, start)
      gainNode.gain.setValueAtTime(0.0001, start)
      gainNode.gain.linearRampToValueAtTime(tone.peakGain, start + 0.012)
      gainNode.gain.exponentialRampToValueAtTime(0.0001, end)
      oscillator.connect(gainNode)
      gainNode.connect(ctx.destination)
      oscillator.onended = () => {
        try {
          oscillator.disconnect()
          gainNode.disconnect()
        } catch {
          // Ignore cleanup errors on already-disconnected nodes.
        }
      }
      oscillator.start(start)
      oscillator.stop(end + 0.02)
    }
    return true
  } catch {
    return false
  }
}

export async function playCompletionSound(options: PlayCompletionSoundOptions = {}): Promise<boolean> {
  const force = options.force === true
  const dedupeKey = options.dedupeKey
  const cooldownMs = options.cooldownMs ?? DEFAULT_COOLDOWN_MS

  if (!force) {
    if (!readCompletionSoundPreference()) return false
    if (dedupeKey && (playedKeys.has(dedupeKey) || pendingKeys.has(dedupeKey))) {
      return false
    }
    if (lastPlayedAt !== null && Date.now() - lastPlayedAt < cooldownMs) {
      // Coalesce into the active chime so a retried poll cannot ring late for this key.
      rememberPlayedKey(dedupeKey)
      return false
    }
  }

  const ctx = getOrCreateAudioContext()
  if (!ctx) return false

  const initialState = ctx.state as string
  if (initialState === 'closed') return false
  if (initialState !== 'running') {
    if (!force && dedupeKey) pendingKeys.add(dedupeKey)
    let resumed = false
    try {
      resumed = await resumeAudioContextBounded(ctx, RESUME_TIMEOUT_MS)
    } finally {
      if (!force && dedupeKey) pendingKeys.delete(dedupeKey)
    }
    if (!resumed) return false
    if (!force) {
      if (!readCompletionSoundPreference()) return false
      if (dedupeKey && playedKeys.has(dedupeKey)) return false
      if (lastPlayedAt !== null && Date.now() - lastPlayedAt < cooldownMs) {
        rememberPlayedKey(dedupeKey)
        return false
      }
    }
  }

  if (!scheduleTwoToneChime(ctx)) return false

  if (!force) {
    rememberPlayedKey(dedupeKey)
    lastPlayedAt = Date.now()
  }

  return true
}

export function previewCompletionSound(): Promise<boolean> {
  return playCompletionSound({ force: true })
}

export function resetCompletionSoundForTests(): void {
  playedKeys.clear()
  pendingKeys.clear()
  lastPlayedAt = null
  const ctx = cachedAudioContext
  cachedAudioContext = null
  if (ctx && typeof ctx.close === 'function') {
    try {
      void Promise.resolve(ctx.close()).catch(() => {})
    } catch {
      // Ignore cleanup failures in test teardown.
    }
  }
}
