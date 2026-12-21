import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { useFocusEffect } from 'expo-router'
import type { ApiClient } from './client'
import {
  cancelOptimizeDraftPrompt,
  cancelOptimizePrompt,
  optimizeDraftPrompt,
  optimizePrompt,
} from './promptOptimizeApi'
import {
  createPromptOptimize,
  initialPromptOptimizeState,
  PROMPT_OPTIMIZE_NOTICE_MS,
  PROMPT_OPTIMIZE_RESTORE_MS,
  type PromptOptimizeController,
  type PromptOptimizeDraftContext,
} from './promptOptimize'
import { randomRequestId } from './requestId'

type Options = {
  client: ApiClient | null
  sessionId?: string
  draftContext?: PromptOptimizeDraftContext
  contextKey: string
  draft: string
  blocked: boolean
  onDraft(text: string): void
  focus(): void
  newRequestId?: () => string
}

function draftScopeSuffix(
  sessionId: string | undefined,
  draftContext: PromptOptimizeDraftContext | undefined,
): string {
  if (sessionId?.trim() || !draftContext) return ''
  const provider =
    draftContext.providerId === null
      ? '__null__'
      : draftContext.providerId === undefined
        ? '__undef__'
        : draftContext.providerId
  return `\0draft\0${draftContext.workDir ?? ''}\0${provider}\0${draftContext.modelId ?? ''}`
}

function defaultRequestId(): string {
  if (
    typeof globalThis.crypto?.randomUUID === 'function' ||
    typeof globalThis.crypto?.getRandomValues === 'function'
  ) {
    return randomRequestId(globalThis.crypto)
  }
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (char) => {
    const rand = Math.floor(Math.random() * 16)
    const value = char === 'x' ? rand : (rand & 0x3) | 0x8
    return value.toString(16)
  })
}

export function usePromptOptimize(options: Options) {
  const scopeKey = `${options.contextKey}${draftScopeSuffix(options.sessionId, options.draftContext)}`
  const [state, setState] = useState(initialPromptOptimizeState)
  const latest = useRef({ options, scopeKey })
  const mounted = useRef(true)
  const pendingWrite = useRef<{ next: string } | null>(null)
  const previousDraft = useRef(options.draft)
  const previousContext = useRef(scopeKey)
  const controller = useRef<PromptOptimizeController<ApiClient> | null>(null)

  useLayoutEffect(() => {
    latest.current = { options, scopeKey }
    controller.current ??= createPromptOptimize<ApiClient>({
      read: () => {
        const current = latest.current.options
        const normalizedSessionId = current.sessionId?.trim() || null
        return {
          key: latest.current.scopeKey,
          client: current.client,
          sessionId: normalizedSessionId,
          draftContext: normalizedSessionId ? undefined : current.draftContext,
          text: current.draft,
          blocked: current.blocked || !current.client,
        }
      },
      write: (text) => {
        pendingWrite.current = { next: text }
        latest.current.options.onDraft(text)
      },
      focus: () => latest.current.options.focus(),
      changed: (next) => {
        if (mounted.current) setState(next)
      },
      newRequestId: () => (latest.current.options.newRequestId ?? defaultRequestId)(),
      optimize: (client, sessionId, body, signal) =>
        optimizePrompt(client, sessionId, body, signal),
      cancel: (client, sessionId, requestId) =>
        cancelOptimizePrompt(client, sessionId, requestId),
      optimizeDraft: (client, body, signal) =>
        optimizeDraftPrompt(client, body, signal),
      cancelDraft: (client, requestId) =>
        cancelOptimizeDraftPrompt(client, requestId),
    })

    if (previousContext.current !== scopeKey) {
      previousContext.current = scopeKey
      previousDraft.current = options.draft
      pendingWrite.current = null
      return
    }

    if (previousDraft.current !== options.draft) {
      previousDraft.current = options.draft
      if (pendingWrite.current?.next === options.draft) {
        pendingWrite.current = null
      } else {
        pendingWrite.current = null
        controller.current.edited()
      }
    }
  }, [options, scopeKey])

  const abandon = useCallback(() => {
    pendingWrite.current = null
    controller.current?.abandon()
  }, [])

  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
      abandon()
    }
  }, [abandon])

  // Leaving the chat screen (e.g. pushing /files or /changes) aborts any
  // in-flight optimization so it cannot mutate offscreen state or focus input.
  useFocusEffect(useCallback(() => abandon, [abandon]))

  // Switching session, host, or draft directory/model aborts synchronously
  // before any late response can land on the new draft.
  useLayoutEffect(() => abandon, [abandon, options.client, scopeKey])

  const restoreId = state.restoreSnapshot?.id
  useEffect(() => {
    if (restoreId === undefined) return
    const timer = setTimeout(() => {
      controller.current?.dismissRestore()
    }, PROMPT_OPTIMIZE_RESTORE_MS)
    return () => clearTimeout(timer)
  }, [restoreId])

  useEffect(() => {
    if (!state.notice) return
    const timer = setTimeout(() => {
      controller.current?.dismissNotice()
    }, PROMPT_OPTIMIZE_NOTICE_MS)
    return () => clearTimeout(timer)
  }, [state.notice])

  return {
    ...state,
    optimizing: state.phase === 'optimizing',
    optimize: () => {
      void controller.current?.optimize()
    },
    cancel: () => controller.current?.cancel(),
    restore: () => controller.current?.restore(),
    edited: () => {
      pendingWrite.current = null
      controller.current?.edited()
    },
    dismissRestore: () => controller.current?.dismissRestore(),
    dismissNotice: () => controller.current?.dismissNotice(),
    dismissIssue: () => controller.current?.dismissIssue(),
  }
}

export type ComposerPromptOptimize = ReturnType<typeof usePromptOptimize>
