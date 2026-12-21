import { existsSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { z } from 'zod/v4'
import { conversationService } from '../services/conversationService.js'
import { sessionService } from '../services/sessionService.js'
import { ProviderService } from '../services/providerService.js'
import { resolveClaudeOfficialRuntimeModel } from '../services/claudeOfficialRuntime.js'
import { ANTIGRAVITY_PROVIDER_ID } from '../services/antigravityAcp.js'
import { antigravityAuxSessionManager } from '../services/antigravityAuxSession.js'
import {
  deleteSideChat,
  registerSideChat,
  SIDE_CHAT_PREFIX,
  type SideChat,
} from '../services/sideChatRegistry.js'
import {
  buildDraftPromptOptimizeSystemPrompt,
  DraftPromptOptimizeService,
  draftPromptOptimizeInputSchema,
  PromptOptimizeService,
  promptOptimizeInputSchema,
  resolveAndRunDraftPromptOptimize,
} from '../services/promptOptimizeService.js'
import { ensureCliSessionStartedForControl } from '../ws/handler.js'
import { ApiError, errorResponse } from '../middleware/errorHandler.js'

const DRAFT_PROMPT_OPTIMIZE_PARENT_SENTINEL = '__prompt_optimize_draft__'

function resolveEffectiveDraftWorkDir(workDir?: string): string {
  const candidates = [workDir?.trim(), homedir(), process.cwd()]
  for (const candidate of candidates) {
    if (!candidate) continue
    try {
      if (existsSync(candidate) && statSync(candidate).isDirectory()) {
        return candidate
      }
    } catch {
      // Fall through to the next candidate directory.
    }
  }
  return process.cwd()
}

async function runEphemeralClaudeOfficialPromptOptimize(options: {
  requestId: string
  prompt: string
  workDir?: string
  modelId?: string
  url: URL
  signal: AbortSignal
  timeoutMs: number
}): Promise<string> {
  const resolvedModelId = await resolveClaudeOfficialRuntimeModel(options.modelId)
  if (!resolvedModelId) {
    throw new ApiError(
      401,
      'Sign in to Claude or configure an active provider to optimize prompts.',
      'PROMPT_OPTIMIZE_NO_PROVIDER',
    )
  }

  const effectiveWorkDir = resolveEffectiveDraftWorkDir(options.workDir)
  const cliSessionId = crypto.randomUUID()
  const tempSessionId = SIDE_CHAT_PREFIX + cliSessionId
  const entry: SideChat = {
    sessionId: tempSessionId,
    parentSessionId: DRAFT_PROMPT_OPTIMIZE_PARENT_SENTINEL,
    cliSessionId,
    resumePath: '',
    resumeAt: '',
    launchInfo: {
      workDir: effectiveWorkDir,
      projectDir: effectiveWorkDir,
      filePath: '',
      transcriptMessageCount: 0,
      customTitle: 'Draft prompt optimize',
      runtimeProviderId: null,
      runtimeModelId: resolvedModelId,
    },
    createdAt: new Date().toISOString(),
    started: false,
    closed: false,
  }
  registerSideChat(entry)

  let started = false
  const onAbort = () => {
    if (!started) return
    void conversationService
      .requestControl(
        tempSessionId,
        { subtype: 'cancel_optimize_prompt', request_id: options.requestId },
        5_000,
      )
      .catch(() => {})
  }
  options.signal.addEventListener('abort', onAbort, { once: true })

  try {
    if (options.signal.aborted) {
      throw new ApiError(499, 'Prompt optimization cancelled', 'PROMPT_OPTIMIZE_CANCELLED')
    }
    await ensureCliSessionStartedForControl(tempSessionId, options.url)
    started = true
    if (options.signal.aborted) {
      onAbort()
      throw new ApiError(499, 'Prompt optimization cancelled', 'PROMPT_OPTIMIZE_CANCELLED')
    }
    const result = await conversationService.requestControl(
      tempSessionId,
      {
        subtype: 'optimize_prompt',
        request_id: options.requestId,
        prompt: options.prompt,
      },
      options.timeoutMs,
      options.signal,
    )
    if (
      typeof result.optimizedPrompt !== 'string' ||
      !result.optimizedPrompt.trim()
    ) {
      throw new Error('CLI returned an invalid optimized prompt response')
    }
    return result.optimizedPrompt
  } finally {
    options.signal.removeEventListener('abort', onAbort)
    entry.closed = true
    await conversationService.stopSessionAndWait(tempSessionId).catch(() => {})
    deleteSideChat(tempSessionId)
  }
}

function assertAntigravityHistoryAllowed(): void {
  if (!sessionService.shouldPersistSession()) {
    throw new ApiError(
      409,
      'Antigravity CLI keeps its own history and is unavailable when session history is disabled.',
      'ANTIGRAVITY_UNSUPPORTED',
    )
  }
}

async function isAntigravitySession(sessionId: string): Promise<boolean> {
  if (conversationService.getSessionRuntimeSelection(sessionId)?.providerId === ANTIGRAVITY_PROVIDER_ID) {
    return true
  }
  const launchInfo = await sessionService.getSessionLaunchInfo(sessionId)
  return launchInfo?.runtimeProviderId === ANTIGRAVITY_PROVIDER_ID
}

async function runAntigravitySessionPromptOptimize(options: {
  sessionId: string
  requestId: string
  prompt: string
  signal: AbortSignal
  timeoutMs: number
}): Promise<string> {
  assertAntigravityHistoryAllowed()
  const launchInfo = await sessionService.getSessionLaunchInfo(options.sessionId)
  const liveSelection = conversationService.getSessionRuntimeSelection(options.sessionId)
  const liveWorkDir = conversationService.getSessionWorkDir(options.sessionId)
  const workDir = resolveEffectiveDraftWorkDir(liveWorkDir ?? launchInfo?.workDir)
  const modelId = liveSelection?.modelId ?? launchInfo?.runtimeModelId
  const result = await antigravityAuxSessionManager.optimizeSessionPrompt({
    sessionId: options.sessionId,
    workDir,
    ...(launchInfo?.filePath ? { transcriptPath: launchInfo.filePath } : {}),
    ...(modelId ? { modelId } : {}),
    prompt: options.prompt,
    signal: options.signal,
  })
  return result.optimizedPrompt
}

async function runAntigravityDraftPromptOptimize(options: {
  requestId: string
  prompt: string
  workDir?: string
  modelId?: string
  signal: AbortSignal
  timeoutMs: number
}): Promise<string> {
  assertAntigravityHistoryAllowed()
  const effectiveWorkDir = resolveEffectiveDraftWorkDir(options.workDir)
  const result = await antigravityAuxSessionManager.optimizeDraftPrompt({
    workDir: effectiveWorkDir,
    ...(options.modelId ? { modelId: options.modelId } : {}),
    systemPrompt: buildDraftPromptOptimizeSystemPrompt(options.workDir),
    prompt: options.prompt,
    signal: options.signal,
  })
  return result.optimizedPrompt
}

const service = new PromptOptimizeService({
  ensure: ensureCliSessionStartedForControl,
  control: (id, request, timeout, signal) =>
    conversationService.requestControl(id, request, timeout, signal),
  isAntigravitySession,
  runAntigravity: runAntigravitySessionPromptOptimize,
})

const draftService = new DraftPromptOptimizeService({
  optimize: (input, url, signal, timeoutMs) =>
    resolveAndRunDraftPromptOptimize(input, url, signal, timeoutMs, {
      providerLookup: new ProviderService(),
      runClaudeOfficial: runEphemeralClaudeOfficialPromptOptimize,
      runAntigravity: runAntigravityDraftPromptOptimize,
    }),
})

export const hasPromptOptimizePowerActivity = () =>
  service.hasPendingWork() || draftService.hasPendingWork()

const MAX_BODY_BYTES = 256 * 1024

async function readBody(req: Request): Promise<unknown> {
  const reader = req.body?.getReader()
  if (!reader) throw ApiError.badRequest('JSON body is required')
  const chunks: Uint8Array[] = []
  let size = 0
  try {
    for (;;) {
      const { value, done } = await reader.read()
      if (done) break
      size += value.byteLength
      if (size > MAX_BODY_BYTES) {
        await reader.cancel()
        throw new ApiError(
          413,
          'Prompt optimization body is too large',
          'BODY_TOO_LARGE',
        )
      }
      chunks.push(value)
    }
  } finally {
    reader.releaseLock()
  }
  const bytes = new Uint8Array(size)
  let offset = 0
  for (const chunk of chunks) {
    bytes.set(chunk, offset)
    offset += chunk.byteLength
  }
  try {
    return JSON.parse(new TextDecoder().decode(bytes))
  } catch {
    throw ApiError.badRequest('Invalid JSON body')
  }
}

export async function handlePromptOptimizeRoute(
  req: Request,
  url: URL,
  sessionId: string,
  requestId?: string,
): Promise<Response> {
  if (!conversationService.hasSession(sessionId)) {
    const summary = await sessionService.getSessionSummary(sessionId)
    if (!summary) throw ApiError.notFound(`Session not found: ${sessionId}`)
  }
  if (req.method === 'POST' && requestId === undefined) {
    const parsed = promptOptimizeInputSchema.safeParse(await readBody(req))
    if (!parsed.success) {
      throw ApiError.badRequest(
        'Invalid prompt optimization request: requestId UUID and nonempty prompt are required',
      )
    }
    return Response.json(
      await service.optimize(sessionId, parsed.data, url, req.signal),
    )
  }
  if (req.method === 'DELETE' && requestId !== undefined) {
    if (!z.uuid().safeParse(requestId).success) {
      throw ApiError.badRequest('Invalid requestId')
    }
    return Response.json({
      requestId,
      cancelled: await service.cancel(sessionId, requestId),
    })
  }
  return Response.json(
    {
      error: 'METHOD_NOT_ALLOWED',
      message: 'Unsupported prompt optimization route',
    },
    { status: 405 },
  )
}

export async function handleDraftPromptOptimizeRoute(
  req: Request,
  url: URL,
  segments: string[],
): Promise<Response> {
  try {
    if (segments.length > 3) {
      throw ApiError.notFound('Prompt optimization route not found')
    }
    const requestId = segments[2]
    if (req.method === 'POST' && requestId === undefined) {
      const parsed = draftPromptOptimizeInputSchema.safeParse(await readBody(req))
      if (!parsed.success) {
        throw ApiError.badRequest(
          'Invalid prompt optimization request: requestId UUID and nonempty prompt are required',
        )
      }
      return Response.json(
        await draftService.optimize(parsed.data, url, req.signal),
      )
    }
    if (req.method === 'DELETE' && requestId !== undefined) {
      if (!z.uuid().safeParse(requestId).success) {
        throw ApiError.badRequest('Invalid requestId')
      }
      return Response.json({
        requestId,
        cancelled: await draftService.cancel(requestId),
      })
    }
    return Response.json(
      {
        error: 'METHOD_NOT_ALLOWED',
        message: 'Unsupported prompt optimization route',
      },
      { status: 405 },
    )
  } catch (error) {
    return errorResponse(error)
  }
}
