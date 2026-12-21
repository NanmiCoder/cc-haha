import { useCallback, useEffect, useRef, useState } from 'react'
import { sessionsApi } from '@/api/sessions'
import { useTranslation } from '@/i18n'
import {
  reconcileMentionsAfterRewrite,
  type ComposerMention,
} from '@/lib/composerMentions'
import { useUIStore } from '@/stores/uiStore'

export type PromptOptimizeRestoreSnapshot = {
  id: number
  text: string
  mentions: ComposerMention[]
}

export type DraftPromptOptimizeContext = {
  workDir?: string
  providerId?: string | null
  modelId?: string
}

export type UsePromptOptimizeOptions = {
  sessionId: string | null
  /** Identifies a stateless draft composer when `sessionId` is null. */
  draftContextKey?: string | null
  /** Supplies optional workspace/runtime metadata for stateless draft optimization. */
  getDraftContext?: () => DraftPromptOptimizeContext
  disabled: boolean
  getDraft: () => { text: string; mentions: ComposerMention[] }
  applyDraft: (text: string, mentions: ComposerMention[], options?: { flash?: boolean }) => void
}

export type PromptOptimizeController = {
  isOptimizing: boolean
  restoreSnapshot: PromptOptimizeRestoreSnapshot | null
  optimize: () => Promise<void>
  cancel: () => void
  restore: () => void
  dismissRestore: () => void
  notifyDraftChanged: () => void
}

function isAbortError(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false
  const candidate = error as { name?: string; code?: string }
  return (
    candidate.name === 'AbortError' ||
    candidate.code === 'ABORT_ERR' ||
    candidate.code === 'PROMPT_OPTIMIZE_CANCELLED'
  )
}

function createRequestId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID()
  }
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, char => {
    const rand = Math.floor(Math.random() * 16)
    const value = char === 'x' ? rand : (rand & 0x3) | 0x8
    return value.toString(16)
  })
}

export function isOptimizablePrompt(text: string): boolean {
  const trimmed = text.trim()
  return trimmed.length > 0 && !trimmed.startsWith('/')
}

export function usePromptOptimize({
  sessionId,
  draftContextKey = null,
  getDraftContext,
  disabled,
  getDraft,
  applyDraft,
}: UsePromptOptimizeOptions): PromptOptimizeController {
  const t = useTranslation()
  const [isOptimizing, setIsOptimizing] = useState(false)
  const [restoreSnapshot, setRestoreSnapshot] = useState<PromptOptimizeRestoreSnapshot | null>(null)
  const activeRef = useRef<{
    requestId: string
    mode: 'session' | 'draft'
    sessionId: string | null
    scopeKey: string
    controller: AbortController
    baselineText: string
    baselineMentions: ComposerMention[]
  } | null>(null)
  const applyingRef = useRef(false)
  const noticeIdRef = useRef(0)
  const scopeKey = sessionId ? `session:${sessionId}` : draftContextKey !== null ? `draft:${draftContextKey}` : null
  const scopeKeyRef = useRef(scopeKey)
  scopeKeyRef.current = scopeKey
  const sessionIdRef = useRef(sessionId)
  sessionIdRef.current = sessionId
  const getDraftContextRef = useRef(getDraftContext)
  getDraftContextRef.current = getDraftContext

  const cancel = useCallback(() => {
    const active = activeRef.current
    if (!active) return
    activeRef.current = null
    active.controller.abort()
    setIsOptimizing(false)
    if (active.mode === 'session' && active.sessionId) {
      void sessionsApi.cancelOptimizePrompt(active.sessionId, active.requestId).catch(() => {})
    } else {
      void sessionsApi.cancelOptimizeDraftPrompt(active.requestId).catch(() => {})
    }
  }, [])

  const dismissRestore = useCallback(() => {
    setRestoreSnapshot(null)
  }, [])

  const notifyDraftChanged = useCallback(() => {
    if (applyingRef.current) return
    if (activeRef.current) cancel()
    setRestoreSnapshot(null)
  }, [cancel])

  // Switching tabs/sessions/drafts or unmounting aborts any in-flight optimization
  // so a late response can never overwrite another chat's composer draft.
  useEffect(() => {
    setRestoreSnapshot(null)
    return () => {
      cancel()
    }
  }, [scopeKey, cancel])

  const optimize = useCallback(async () => {
    const targetSessionId = sessionIdRef.current
    const targetScopeKey = scopeKeyRef.current
    const draftContextGetter = getDraftContextRef.current
    const isDraftMode = !targetSessionId && Boolean(draftContextGetter) && targetScopeKey !== null
    if ((!targetSessionId && !isDraftMode) || !targetScopeKey || disabled || activeRef.current) return
    const draft = getDraft()
    if (!isOptimizablePrompt(draft.text)) return

    const requestId = createRequestId()
    const controller = new AbortController()
    const active = {
      requestId,
      mode: (isDraftMode ? 'draft' : 'session') as 'session' | 'draft',
      sessionId: targetSessionId,
      scopeKey: targetScopeKey,
      controller,
      baselineText: draft.text,
      baselineMentions: draft.mentions,
    }
    activeRef.current = active
    setRestoreSnapshot(null)
    setIsOptimizing(true)

    try {
      const response = isDraftMode
        ? await (() => {
            const ctx = draftContextGetter?.() ?? {}
            return sessionsApi.optimizeDraftPrompt(
              {
                requestId,
                prompt: draft.text,
                ...(ctx.workDir ? { workDir: ctx.workDir } : {}),
                ...(ctx.providerId !== undefined ? { providerId: ctx.providerId } : {}),
                ...(ctx.modelId ? { modelId: ctx.modelId } : {}),
              },
              controller.signal,
            )
          })()
        : await sessionsApi.optimizePrompt(
            targetSessionId!,
            { requestId, prompt: draft.text },
            controller.signal,
          )
      if (activeRef.current !== active || controller.signal.aborted) return
      if (scopeKeyRef.current !== targetScopeKey) return
      // Guard against any edit that slipped in without going through onChange.
      if (getDraft().text !== active.baselineText) return

      const optimizedText = response.optimizedPrompt.trim()
      if (!optimizedText) return

      if (optimizedText === active.baselineText.trim()) {
        useUIStore.getState().addToast({
          type: 'info',
          message: t('chat.promptOptimize.unchanged'),
        })
        return
      }

      const reconciledMentions = reconcileMentionsAfterRewrite(
        optimizedText,
        active.baselineMentions,
      )
      applyingRef.current = true
      try {
        applyDraft(optimizedText, reconciledMentions, { flash: true })
      } finally {
        applyingRef.current = false
      }
      setRestoreSnapshot({
        id: ++noticeIdRef.current,
        text: active.baselineText,
        mentions: active.baselineMentions,
      })
    } catch (error) {
      if (activeRef.current !== active || controller.signal.aborted || isAbortError(error)) {
        return
      }
      const message =
        error instanceof Error && error.message.trim()
          ? error.message
          : t('chat.promptOptimize.failed')
      useUIStore.getState().addToast({ type: 'error', message })
    } finally {
      if (activeRef.current === active) {
        activeRef.current = null
        setIsOptimizing(false)
      }
    }
  }, [applyDraft, disabled, getDraft, t])

  const restore = useCallback(() => {
    if (!restoreSnapshot) return
    const snapshot = restoreSnapshot
    setRestoreSnapshot(null)
    applyingRef.current = true
    try {
      applyDraft(snapshot.text, snapshot.mentions)
    } finally {
      applyingRef.current = false
    }
  }, [applyDraft, restoreSnapshot])

  return {
    isOptimizing,
    restoreSnapshot,
    optimize,
    cancel,
    restore,
    dismissRestore,
    notifyDraftChanged,
  }
}
