import { basename } from 'node:path'
import { z } from 'zod/v4'
import {
  buildPromptOptimizeUserMessage,
  cleanOptimizedPrompt,
} from '../../utils/promptOptimize.js'
import { ApiError } from '../middleware/errorHandler.js'
import type { SavedProvider } from '../types/provider.js'
import { ANTIGRAVITY_PROVIDER_ID, AntigravityError } from './antigravityAcp.js'
import { powerActivityClock } from './powerActivityClock.js'
import {
  providerTextCompletion,
  type ProviderTextCompletionRequest,
  type ProviderTextCompletionResult,
} from './providerTextCompletion.js'

export const promptOptimizeInputSchema = z.strictObject({
  requestId: z.uuid(),
  prompt: z.string().trim().min(1).max(32_000),
})
export type PromptOptimizeInput = z.infer<typeof promptOptimizeInputSchema>

export const draftPromptOptimizeInputSchema = z.strictObject({
  requestId: z.uuid(),
  prompt: z.string().trim().min(1).max(32_000),
  workDir: z.string().trim().max(4_096).optional(),
  providerId: z.string().trim().min(1).max(200).nullable().optional(),
  modelId: z.string().trim().min(1).max(200).optional(),
})
export type DraftPromptOptimizeInput = z.infer<typeof draftPromptOptimizeInputSchema>

const DRAFT_OPTIMIZE_MAX_TOKENS = 4_096

export function buildDraftPromptOptimizeSystemPrompt(workDir?: string): string {
  const trimmedDir = workDir?.trim()
  const projectName = trimmedDir ? basename(trimmedDir.replace(/[\\/]+$/, '')) : ''
  return [
    'You are an expert prompt optimizer for an AI coding assistant.',
    'Follow the instructions inside the user message strictly: rewrite the draft prompt so it is clearer, more specific, and easier to execute accurately.',
    'Reply with ONLY the rewritten prompt text — no preamble, no commentary, no surrounding quotes, and no outer markdown code fence.',
    ...(projectName ? [`Current project workspace name: ${projectName}`] : []),
  ].join('\n')
}

type Dependencies = {
  ensure: (sessionId: string, url: URL) => Promise<void>
  control: (
    sessionId: string,
    request: Record<string, unknown>,
    timeoutMs: number,
    signal?: AbortSignal,
  ) => Promise<Record<string, unknown>>
  isAntigravitySession?: (sessionId: string) => Promise<boolean>
  runAntigravity?: (options: {
    sessionId: string
    requestId: string
    prompt: string
    signal: AbortSignal
    timeoutMs: number
  }) => Promise<string>
}

export function mapAntigravityPromptOptimizeError(error: AntigravityError): ApiError {
  switch (error.code) {
    case 'ANTIGRAVITY_LOGIN_REQUIRED':
      return new ApiError(401, error.message, error.code)
    case 'ANTIGRAVITY_NOT_INSTALLED':
    case 'ANTIGRAVITY_UNSUPPORTED':
      return new ApiError(409, error.message, error.code)
    case 'ANTIGRAVITY_MODEL_UNAVAILABLE':
      return new ApiError(400, error.message, error.code)
    default:
      return new ApiError(502, error.message, error.code)
  }
}

type Pending = {
  id: string
  controller: AbortController
  started: boolean
  useControlCancel: boolean
  cancel?: Promise<void>
}

// Ephemeral control work only. Never sends user messages, touches the queue,
// writes a transcript, or interrupts the session's main controller.
export class PromptOptimizeService {
  private pending = new Map<string, Pending>()
  private seen = new Map<string, Set<string>>()

  constructor(
    private dependencies: Dependencies,
    private timeoutMs = 120_000,
  ) {}

  hasPendingWork(): boolean {
    return this.pending.size > 0
  }

  private remember(sessionId: string, requestId: string): void {
    const seen = this.seen.get(sessionId) ?? new Set<string>()
    seen.add(requestId)
    if (seen.size > 1000) seen.delete(seen.values().next().value!)
    this.seen.set(sessionId, seen)
  }

  private abort(sessionId: string, entry: Pending): Promise<void> {
    if (entry.cancel) return entry.cancel
    entry.controller.abort()
    entry.cancel = entry.started && entry.useControlCancel
      ? this.dependencies
          .control(
            sessionId,
            { subtype: 'cancel_optimize_prompt', request_id: entry.id },
            10_000,
          )
          .then(
            () => {},
            () => {},
          )
      : Promise.resolve()
    return entry.cancel
  }

  async cancel(sessionId: string, requestId: string): Promise<boolean> {
    const entry = this.pending.get(sessionId)
    if (!entry || entry.id !== requestId) {
      // DELETE can arrive before POST finishes parsing/startup. Keep a recent
      // tombstone so that request cannot start after cancellation.
      if (z.uuid().safeParse(requestId).success) {
        this.remember(sessionId, requestId)
      }
      return false
    }
    await this.abort(sessionId, entry)
    return true
  }

  async optimize(
    sessionId: string,
    input: PromptOptimizeInput,
    url: URL,
    signal: AbortSignal,
  ) {
    if (signal.aborted) {
      throw new ApiError(
        499,
        'Prompt optimization cancelled',
        'PROMPT_OPTIMIZE_CANCELLED',
      )
    }
    if (this.pending.has(sessionId)) {
      throw ApiError.conflict(
        'Prompt optimization is already running in this session',
      )
    }
    const seen = this.seen.get(sessionId) ?? new Set<string>()
    if (seen.has(input.requestId)) {
      throw ApiError.conflict(
        'This prompt optimization request ID has already been used',
      )
    }
    this.remember(sessionId, input.requestId)
    const entry: Pending = {
      id: input.requestId,
      controller: new AbortController(),
      started: false,
      useControlCancel: true,
    }
    this.pending.set(sessionId, entry)
    powerActivityClock.changed()
    let timedOut = false
    const cancel = () => {
      void this.abort(sessionId, entry)
    }
    signal.addEventListener('abort', cancel, { once: true })
    const timer = setTimeout(() => {
      timedOut = true
      cancel()
    }, this.timeoutMs)
    let rejectAbort: (() => void) | undefined
    const aborted = new Promise<never>((_, reject) => {
      rejectAbort = () => reject(new Error('Prompt optimization aborted'))
      entry.controller.signal.addEventListener('abort', rejectAbort, {
        once: true,
      })
    })
    try {
      if (signal.aborted) cancel()
      const isAntigravity = this.dependencies.isAntigravitySession
        ? await Promise.race([this.dependencies.isAntigravitySession(sessionId), aborted])
        : false
      if (entry.controller.signal.aborted) {
        throw new Error('Prompt optimization aborted')
      }

      if (isAntigravity) {
        if (!this.dependencies.runAntigravity) {
          throw new ApiError(
            409,
            'Prompt optimization is unavailable in Antigravity sessions.',
            'ANTIGRAVITY_UNSUPPORTED',
          )
        }
        entry.useControlCancel = false
        entry.started = true
        const optimizedPrompt = await Promise.race([
          this.dependencies.runAntigravity({
            sessionId,
            requestId: input.requestId,
            prompt: input.prompt,
            signal: entry.controller.signal,
            timeoutMs: this.timeoutMs,
          }),
          aborted,
        ])
        if (entry.controller.signal.aborted) {
          throw new Error('Prompt optimization aborted')
        }
        if (typeof optimizedPrompt !== 'string' || !optimizedPrompt.trim()) {
          throw new Error('Model returned an empty optimized prompt')
        }
        powerActivityClock.completed()
        return {
          requestId: input.requestId,
          optimizedPrompt,
        }
      }

      await Promise.race([this.dependencies.ensure(sessionId, url), aborted])
      if (entry.controller.signal.aborted) {
        throw new Error('Prompt optimization aborted')
      }
      entry.started = true
      const result = await Promise.race([
        this.dependencies.control(
          sessionId,
          {
            subtype: 'optimize_prompt',
            request_id: input.requestId,
            prompt: input.prompt,
          },
          this.timeoutMs,
          entry.controller.signal,
        ),
        aborted,
      ])
      if (entry.controller.signal.aborted) {
        throw new Error('Prompt optimization aborted')
      }
      if (
        typeof result.optimizedPrompt !== 'string' ||
        !result.optimizedPrompt.trim()
      ) {
        throw new Error('CLI returned an invalid optimized prompt response')
      }
      powerActivityClock.completed()
      return {
        requestId: input.requestId,
        optimizedPrompt: result.optimizedPrompt,
      }
    } catch (error) {
      if (entry.controller.signal.aborted) {
        throw new ApiError(
          timedOut ? 504 : 499,
          timedOut
            ? 'Prompt optimization timed out'
            : 'Prompt optimization cancelled',
          timedOut ? 'PROMPT_OPTIMIZE_TIMEOUT' : 'PROMPT_OPTIMIZE_CANCELLED',
        )
      }
      if (error instanceof ApiError) throw error
      if (error instanceof AntigravityError) {
        throw mapAntigravityPromptOptimizeError(error)
      }
      throw new ApiError(
        502,
        error instanceof Error ? error.message : 'Prompt optimization failed',
        'PROMPT_OPTIMIZE_FAILED',
      )
    } finally {
      clearTimeout(timer)
      signal.removeEventListener('abort', cancel)
      if (rejectAbort) {
        entry.controller.signal.removeEventListener('abort', rejectAbort)
      }
      await entry.cancel
      if (this.pending.get(sessionId) === entry) {
        this.pending.delete(sessionId)
      }
      powerActivityClock.changed()
    }
  }
}

export type DraftPromptOptimizeRunnerDeps = {
  providerLookup: {
    listProviders: () => Promise<{ activeId: string | null }>
    getProvider: (id: string) => Promise<SavedProvider>
  }
  completeText?: (request: ProviderTextCompletionRequest) => Promise<ProviderTextCompletionResult>
  runClaudeOfficial: (options: {
    requestId: string
    prompt: string
    workDir?: string
    modelId?: string
    url: URL
    signal: AbortSignal
    timeoutMs: number
  }) => Promise<string>
  runAntigravity?: (options: {
    requestId: string
    prompt: string
    workDir?: string
    modelId?: string
    signal: AbortSignal
    timeoutMs: number
  }) => Promise<string>
}

export async function resolveAndRunDraftPromptOptimize(
  input: DraftPromptOptimizeInput,
  url: URL,
  signal: AbortSignal,
  timeoutMs: number,
  deps: DraftPromptOptimizeRunnerDeps,
): Promise<string> {
  if (input.providerId === ANTIGRAVITY_PROVIDER_ID) {
    if (!deps.runAntigravity) {
      throw new ApiError(
        409,
        'Prompt optimization is unavailable in Antigravity sessions.',
        'ANTIGRAVITY_UNSUPPORTED',
      )
    }
    try {
      const optimized = await deps.runAntigravity({
        requestId: input.requestId,
        prompt: input.prompt,
        ...(input.workDir ? { workDir: input.workDir } : {}),
        ...(input.modelId ? { modelId: input.modelId } : {}),
        signal,
        timeoutMs,
      })
      const cleaned = cleanOptimizedPrompt(optimized)
      if (!cleaned) {
        throw new Error('Model returned an empty optimized prompt')
      }
      return cleaned
    } catch (error) {
      if (error instanceof ApiError) throw error
      if (error instanceof AntigravityError) {
        throw mapAntigravityPromptOptimizeError(error)
      }
      throw error
    }
  }

  let provider: SavedProvider | null = null
  if (input.providerId !== undefined) {
    provider = input.providerId === null
      ? null
      : await deps.providerLookup.getProvider(input.providerId)
  } else {
    const { activeId } = await deps.providerLookup.listProviders()
    provider = activeId ? await deps.providerLookup.getProvider(activeId) : null
  }

  if (signal.aborted) {
    throw new ApiError(
      499,
      'Prompt optimization cancelled',
      'PROMPT_OPTIMIZE_CANCELLED',
    )
  }

  if (!provider) {
    const optimized = await deps.runClaudeOfficial({
      requestId: input.requestId,
      prompt: input.prompt,
      ...(input.workDir ? { workDir: input.workDir } : {}),
      ...(input.modelId ? { modelId: input.modelId } : {}),
      url,
      signal,
      timeoutMs,
    })
    const cleaned = cleanOptimizedPrompt(optimized)
    if (!cleaned) {
      throw new Error('Model returned an empty optimized prompt')
    }
    return cleaned
  }

  const modelId =
    input.modelId?.trim() ||
    provider.models.main ||
    provider.models.sonnet ||
    provider.models.haiku
  if (!modelId) {
    throw ApiError.badRequest('No model is configured for the selected provider')
  }

  const completeText = deps.completeText ?? providerTextCompletion
  const result = await completeText({
    provider,
    modelId,
    system: buildDraftPromptOptimizeSystemPrompt(input.workDir),
    user: buildPromptOptimizeUserMessage(input.prompt),
    maxTokens: DRAFT_OPTIMIZE_MAX_TOKENS,
    signal,
    timeoutMs,
    attemptTimeoutMs: Math.min(timeoutMs, 60_000),
  })

  if (!result.ok) {
    if (result.reason === 'aborted') {
      throw new ApiError(
        499,
        'Prompt optimization cancelled',
        'PROMPT_OPTIMIZE_CANCELLED',
      )
    }
    if (result.reason === 'timeout') {
      throw new ApiError(
        504,
        'Prompt optimization timed out',
        'PROMPT_OPTIMIZE_TIMEOUT',
      )
    }
    if (result.reason === 'auth') {
      throw new ApiError(401, result.message, 'PROMPT_OPTIMIZE_AUTH_FAILED')
    }
    throw new ApiError(502, result.message, 'PROMPT_OPTIMIZE_FAILED')
  }

  const optimized = cleanOptimizedPrompt(result.text)
  if (!optimized) {
    throw new Error('Model returned an empty optimized prompt')
  }
  return optimized
}

type DraftDependencies = {
  optimize: (
    input: DraftPromptOptimizeInput,
    url: URL,
    signal: AbortSignal,
    timeoutMs: number,
  ) => Promise<string>
}

type DraftPending = {
  id: string
  controller: AbortController
}

/**
 * Stateless draft prompt optimization for the new-session composer before any
 * session has been created. Never allocates a persisted session or transcript.
 */
export class DraftPromptOptimizeService {
  private pending = new Map<string, DraftPending>()
  private seen = new Set<string>()

  constructor(
    private dependencies: DraftDependencies,
    private timeoutMs = 120_000,
  ) {}

  hasPendingWork(): boolean {
    return this.pending.size > 0
  }

  private remember(requestId: string): void {
    this.seen.add(requestId)
    if (this.seen.size > 1000) this.seen.delete(this.seen.values().next().value!)
  }

  async cancel(requestId: string): Promise<boolean> {
    const entry = this.pending.get(requestId)
    if (!entry) {
      if (z.uuid().safeParse(requestId).success) {
        this.remember(requestId)
      }
      return false
    }
    entry.controller.abort()
    return true
  }

  async optimize(
    input: DraftPromptOptimizeInput,
    url: URL,
    signal: AbortSignal,
  ): Promise<{ requestId: string; optimizedPrompt: string }> {
    if (signal.aborted) {
      throw new ApiError(
        499,
        'Prompt optimization cancelled',
        'PROMPT_OPTIMIZE_CANCELLED',
      )
    }
    if (this.seen.has(input.requestId)) {
      throw ApiError.conflict(
        'This prompt optimization request ID has already been used',
      )
    }
    this.remember(input.requestId)
    const entry: DraftPending = {
      id: input.requestId,
      controller: new AbortController(),
    }
    this.pending.set(input.requestId, entry)
    powerActivityClock.changed()

    let timedOut = false
    const cancel = () => {
      entry.controller.abort()
    }
    signal.addEventListener('abort', cancel, { once: true })
    const timer = setTimeout(() => {
      timedOut = true
      entry.controller.abort()
    }, this.timeoutMs)

    let rejectAbort: (() => void) | undefined
    const aborted = new Promise<never>((_, reject) => {
      rejectAbort = () => reject(new Error('Prompt optimization aborted'))
      entry.controller.signal.addEventListener('abort', rejectAbort, {
        once: true,
      })
    })

    try {
      if (signal.aborted) cancel()
      const optimizedPrompt = await Promise.race([
        this.dependencies.optimize(
          input,
          url,
          entry.controller.signal,
          this.timeoutMs,
        ),
        aborted,
      ])
      if (entry.controller.signal.aborted) {
        throw new Error('Prompt optimization aborted')
      }
      if (typeof optimizedPrompt !== 'string' || !optimizedPrompt.trim()) {
        throw new Error('Model returned an invalid optimized prompt response')
      }
      powerActivityClock.completed()
      return {
        requestId: input.requestId,
        optimizedPrompt,
      }
    } catch (error) {
      if (entry.controller.signal.aborted) {
        throw new ApiError(
          timedOut ? 504 : 499,
          timedOut
            ? 'Prompt optimization timed out'
            : 'Prompt optimization cancelled',
          timedOut ? 'PROMPT_OPTIMIZE_TIMEOUT' : 'PROMPT_OPTIMIZE_CANCELLED',
        )
      }
      if (error instanceof ApiError) throw error
      if (error instanceof AntigravityError) {
        throw mapAntigravityPromptOptimizeError(error)
      }
      throw new ApiError(
        502,
        error instanceof Error ? error.message : 'Prompt optimization failed',
        'PROMPT_OPTIMIZE_FAILED',
      )
    } finally {
      clearTimeout(timer)
      signal.removeEventListener('abort', cancel)
      if (rejectAbort) {
        entry.controller.signal.removeEventListener('abort', rejectAbort)
      }
      if (this.pending.get(input.requestId) === entry) {
        this.pending.delete(input.requestId)
      }
      powerActivityClock.changed()
    }
  }
}
