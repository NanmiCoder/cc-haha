/**
 * Tests for ConversationService and WebSocket chat integration
 *
 * ConversationService 管理 CLI 子进程的生命周期。
 * WebSocket 集成测试验证消息从客户端经过服务端到达 CLI 的完整流转。
 */

import { describe, it, expect, beforeAll, afterAll, afterEach, spyOn } from 'bun:test'
import * as fs from 'fs/promises'
import { readFileSync } from 'node:fs'
import * as path from 'path'
import * as os from 'os'
import { withResolvers } from '../../utils/withResolvers.js'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import {
  ConversationService,
  ConversationStartupError,
  MAX_CAPTURED_SDK_MESSAGE_BYTES,
  MAX_CAPTURED_SDK_TOTAL_BYTES,
  buildDenyMessage,
  conversationService,
} from '../services/conversationService.js'
import {
  ASK_USER_QUESTION_CLARIFY_MESSAGE,
  PLAN_REJECTION_MESSAGE,
  PLAN_REJECTION_WITH_REASON_PREFIX,
  REJECT_MESSAGE,
  REJECT_MESSAGE_WITH_REASON_PREFIX,
} from '../../constants/messages.js'
import { SessionService, sessionService } from '../services/sessionService.js'
import { HISTORY_SEMANTIC_RECORD_BYTES } from '../services/boundedSessionHistory.js'
import { createRepositoryBranch } from '../services/repositoryLaunchService.js'
import { ProviderService } from '../services/providerService.js'
import { SettingsService } from '../services/settingsService.js'
import { hahaOAuthService } from '../services/hahaOAuthService.js'
import { resetTerminalShellEnvironmentCacheForTests } from '../../utils/terminalShellEnvironment.js'
import * as openAIModelCatalog from '../../services/openaiAuth/modelCatalog.js'
import * as titleService from '../services/titleService.js'

async function rmWithRetry(targetPath: string): Promise<void> {
  const attempts = process.platform === 'win32' ? 5 : 1
  for (let attempt = 0; attempt < attempts; attempt++) {
    try {
      await fs.rm(targetPath, { recursive: true, force: true })
      return
    } catch (error) {
      if (
        attempt === attempts - 1 ||
        !['EBUSY', 'EPERM', 'ENOTEMPTY'].includes((error as NodeJS.ErrnoException).code || '')
      ) {
        throw error
      }
      await new Promise((resolve) => setTimeout(resolve, 100 * (attempt + 1)))
    }
  }
}

// ============================================================================
// ConversationService unit tests
// ============================================================================

describe('ConversationService', () => {
  it('should report no session for unknown ID', () => {
    const svc = new ConversationService()
    const sid = crypto.randomUUID()
    expect(svc.hasSession(sid)).toBe(false)
  })

  it('should track active sessions as empty initially', () => {
    const svc = new ConversationService()
    expect(svc.getActiveSessions()).toEqual([])
  })

  it('should block startup after a session is deleted during prewarm', async () => {
    const svc = new ConversationService()
    const sid = crypto.randomUUID()

    svc.markSessionDeleted(sid)

    try {
      await svc.startSession(sid, process.cwd(), 'ws://127.0.0.1:1/sdk/test')
      throw new Error('expected startSession to reject')
    } catch (error) {
      expect(error).toBeInstanceOf(ConversationStartupError)
      expect((error as ConversationStartupError).code).toBe('SESSION_DELETED')
    }
  })

  it('should return false when sending message to non-existent session', async () => {
    const svc = new ConversationService()
    const result = await svc.sendMessage('no-such-session', 'hello')
    expect(result).toBe(false)
  })

  it('should return false when responding to permission for non-existent session', () => {
    const svc = new ConversationService()
    const result = svc.respondToPermission('no-such-session', 'req-1', true)
    expect(result).toBe(false)
  })

  it('should not queue control requests before the SDK socket connects', async () => {
    const svc = new ConversationService()
    const sid = crypto.randomUUID()
    const sent: unknown[] = []
    const session: any = {
      proc: { kill() {}, exited: Promise.resolve(0) },
      outputCallbacks: [],
      workDir: process.cwd(),
      permissionMode: 'default',
      sdkToken: 'token',
      sdkSocket: null,
      pendingOutbound: [],
      startupPending: false,
      startupExitCode: null,
      stdoutLines: [],
      stderrLines: [],
      outputDrain: Promise.resolve(),
      sdkMessages: [],
      initMessage: null,
      pendingPermissionRequests: new Map(),
    }
    ;(svc as any).sessions.set(sid, session)

    const request = svc.requestControl(sid, { subtype: 'get_context_usage' }, 1_000)
    await new Promise((resolve) => setTimeout(resolve, 75))

    expect(session.pendingOutbound).toHaveLength(0)
    expect(sent).toHaveLength(0)

    session.sdkSocket = {
      send(data: string) {
        sent.push(JSON.parse(data))
      },
    }

    await new Promise((resolve) => setTimeout(resolve, 75))
    expect(session.pendingOutbound).toHaveLength(0)
    expect(sent).toHaveLength(1)

    const requestId = (sent[0] as any).request_id
    for (const callback of [...session.outputCallbacks]) {
      callback({
        type: 'control_response',
        response: {
          subtype: 'success',
          request_id: requestId,
          response: { ok: true },
        },
      })
    }

    await expect(request).resolves.toEqual({ ok: true })
  })

  it('should remove a pending control callback when the HTTP request is aborted', async () => {
    const svc = new ConversationService()
    const sid = crypto.randomUUID()
    const sent: unknown[] = []
    const session: any = {
      proc: { kill() {}, exited: Promise.resolve(0) },
      outputCallbacks: [],
      workDir: process.cwd(),
      permissionMode: 'default',
      sdkToken: 'token',
      sdkSocket: {
        send(data: string) {
          sent.push(JSON.parse(data))
        },
      },
      pendingOutbound: [],
      startupPending: false,
      startupExitCode: null,
      stdoutLines: [],
      stderrLines: [],
      outputDrain: Promise.resolve(),
      sdkMessages: [],
      initMessage: null,
      pendingPermissionRequests: new Map(),
    }
    ;(svc as any).sessions.set(sid, session)
    const controller = new AbortController()

    const request = svc.requestControl(
      sid,
      { subtype: 'get_context_usage' },
      10_000,
      controller.signal,
    )
    await new Promise((resolve) => setTimeout(resolve, 0))

    expect(sent).toHaveLength(1)
    expect(session.outputCallbacks).toHaveLength(1)

    controller.abort(new Error('HTTP client disconnected'))

    await expect(request).rejects.toThrow('HTTP client disconnected')
    expect(session.outputCallbacks).toHaveLength(0)
  })

  it('should remove the abort listener when a control request times out', async () => {
    const svc = new ConversationService()
    const sid = crypto.randomUUID()
    const controller = new AbortController()
    const removeAbortListener = spyOn(controller.signal, 'removeEventListener')
    const session: any = {
      proc: { kill() {}, exited: Promise.resolve(0) },
      outputCallbacks: [],
      workDir: process.cwd(),
      permissionMode: 'default',
      sdkToken: 'token',
      sdkSocket: { send() {} },
      pendingOutbound: [],
      startupPending: false,
      startupExitCode: null,
      stdoutLines: [],
      stderrLines: [],
      outputDrain: Promise.resolve(),
      sdkMessages: [],
      initMessage: null,
      pendingPermissionRequests: new Map(),
    }
    ;(svc as any).sessions.set(sid, session)

    await expect(svc.requestControl(
      sid,
      { subtype: 'get_context_usage' },
      20,
      controller.signal,
    )).rejects.toThrow('Timed out waiting for get_context_usage response')

    expect(session.outputCallbacks).toHaveLength(0)
    expect(removeAbortListener).toHaveBeenCalledWith('abort', expect.any(Function))
  })

  it('should reject an in-flight control request when its CLI session is stopped', async () => {
    const svc = new ConversationService()
    const sid = crypto.randomUUID()
    const sent: unknown[] = []
    const session: any = {
      proc: { kill() {}, exited: Promise.resolve(0) },
      outputCallbacks: [],
      workDir: process.cwd(),
      permissionMode: 'default',
      sdkToken: 'token',
      sdkSocket: {
        send(data: string) {
          sent.push(JSON.parse(data))
        },
      },
      pendingOutbound: [],
      startupPending: false,
      startupExitCode: null,
      stdoutLines: [],
      stderrLines: [],
      outputDrain: Promise.resolve(),
      sdkMessages: [],
      initMessage: null,
      pendingPermissionRequests: new Map(),
    }
    ;(svc as any).sessions.set(sid, session)

    const request = svc.requestControl(
      sid,
      { subtype: 'get_context_usage' },
      50,
    )
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(sent).toHaveLength(1)

    svc.stopSession(sid)

    await expect(request).rejects.toThrow('CLI session stopped')
    expect(session.outputCallbacks).toHaveLength(0)
  })

  it('should ignore a stale SDK disconnect after a replacement socket attaches', () => {
    const svc = new ConversationService()
    const sessionId = crypto.randomUUID()
    const firstSocket = { send() {} }
    const replacementSocket = { send() {} }
    const session = {
      sdkSocket: null,
      pendingOutbound: [],
      resolveSdkAttached: null,
    }
    ;(svc as any).sessions.set(sessionId, session)

    svc.attachSdkConnection(sessionId, firstSocket)
    svc.attachSdkConnection(sessionId, replacementSocket)
    svc.detachSdkConnection(sessionId, firstSocket)

    expect(session.sdkSocket).toBe(replacementSocket)
  })

  it('should forward suggested permission updates for allow-for-session decisions', () => {
    const svc = new ConversationService()
    const sent: unknown[] = []

    ;(svc as any).sessions.set('session-1', {
      proc: null,
      outputCallbacks: [],
      workDir: process.cwd(),
      sdkToken: 'token',
      sdkSocket: {
        send(data: string) {
          sent.push(JSON.parse(data))
        },
      },
      pendingOutbound: [],
      stderrLines: [],
      sdkMessages: [],
      pendingPermissionRequests: new Map([
        ['req-1', {
          toolName: 'Bash',
          input: { command: 'ls src' },
          permissionSuggestions: [
            {
              type: 'addRules',
              rules: [{ toolName: 'Bash', ruleContent: 'ls src' }],
              behavior: 'allow',
              destination: 'localSettings',
            },
          ],
        }],
      ]),
    })

    const result = svc.respondToPermission('session-1', 'req-1', true, 'always')

    expect(result).toBe(true)
    expect(sent).toHaveLength(1)
    expect(sent[0]).toMatchObject({
      type: 'control_response',
      response: {
        response: {
          behavior: 'allow',
          updatedPermissions: [
            {
              type: 'addRules',
              rules: [{ toolName: 'Bash', ruleContent: 'ls src' }],
              behavior: 'allow',
              destination: 'session',
            },
          ],
        },
      },
    })
  })

  it('should forward explicit permission updates from desktop plan approval', () => {
    const svc = new ConversationService()
    const sent: unknown[] = []
    const permissionUpdates = [
      {
        type: 'addRules',
        rules: [{ toolName: 'Bash', ruleContent: 'prompt: run tests' }],
        behavior: 'allow',
        destination: 'session',
      },
    ]

    ;(svc as any).sessions.set('session-1', {
      proc: null,
      outputCallbacks: [],
      workDir: process.cwd(),
      sdkToken: 'token',
      sdkSocket: {
        send(data: string) {
          sent.push(JSON.parse(data))
        },
      },
      pendingOutbound: [],
      stderrLines: [],
      sdkMessages: [],
      pendingPermissionRequests: new Map(),
    })

    const result = svc.respondToPermission(
      'session-1',
      'req-1',
      true,
      undefined,
      undefined,
      undefined,
      permissionUpdates,
    )

    expect(result).toBe(true)
    expect(sent[0]).toMatchObject({
      type: 'control_response',
      response: {
        response: {
          behavior: 'allow',
          updatedPermissions: permissionUpdates,
        },
      },
    })
  })

  it('should forward explicit denial feedback from desktop plan rejection', () => {
    const svc = new ConversationService()
    const sent: unknown[] = []

    ;(svc as any).sessions.set('session-1', {
      proc: null,
      outputCallbacks: [],
      workDir: process.cwd(),
      sdkToken: 'token',
      sdkSocket: {
        send(data: string) {
          sent.push(JSON.parse(data))
        },
      },
      pendingOutbound: [],
      stderrLines: [],
      sdkMessages: [],
      pendingPermissionRequests: new Map([
        ['req-1', {
          toolName: 'ExitPlanMode',
          input: {},
          permissionSuggestions: [],
        }],
      ]),
    })

    const result = svc.respondToPermission(
      'session-1',
      'req-1',
      false,
      undefined,
      undefined,
      'Add rollback steps before implementation.',
    )

    expect(result).toBe(true)
    expect(sent[0]).toMatchObject({
      type: 'control_response',
      response: {
        response: {
          behavior: 'deny',
          message: `${PLAN_REJECTION_WITH_REASON_PREFIX}Add rollback steps before implementation.`,
        },
      },
    })
    expect((sent[0] as any).response.response.interrupt).toBeUndefined()
    // Bare feedback left the model without the "this was a plan rejection, keep
    // planning" framing — it reads "add rollback steps" as a go-ahead.
    expect((sent[0] as any).response.response.message).toContain(
      'stay in plan mode',
    )
  })

  it('should tell the model to keep planning when a plan is rejected without feedback', () => {
    const svc = new ConversationService()
    const sent: unknown[] = []

    ;(svc as any).sessions.set('session-1', {
      proc: null,
      outputCallbacks: [],
      workDir: process.cwd(),
      sdkToken: 'token',
      sdkSocket: {
        send(data: string) {
          sent.push(JSON.parse(data))
        },
      },
      pendingOutbound: [],
      stderrLines: [],
      sdkMessages: [],
      pendingPermissionRequests: new Map([
        ['req-1', {
          toolName: 'ExitPlanMode',
          input: { plan: '# Plan\n\nDo the thing.' },
          permissionSuggestions: [],
        }],
      ]),
    })

    const result = svc.respondToPermission('session-1', 'req-1', false)

    expect(result).toBe(true)
    expect(sent[0]).toMatchObject({
      type: 'control_response',
      response: {
        response: {
          behavior: 'deny',
          message: PLAN_REJECTION_MESSAGE,
        },
      },
    })
    expect((sent[0] as any).response.response.interrupt).toBeUndefined()
    // 'User denied via UI' was a debug string; the model had no way to tell a
    // plan rejection ("revise it") from a tool denial ("stop").
    expect((sent[0] as any).response.response.message).not.toBe(
      'User denied via UI',
    )
    // Rejecting a plan must never carry REJECT_MESSAGE's STOP instruction.
    expect((sent[0] as any).response.response.message).not.toContain('STOP')
  })

  describe('buildDenyMessage', () => {
    it('does not echo the plan back — both renderers read it from the tool input', () => {
      const plan = '# Plan\n\nStep one.\nStep two.'
      const message = buildDenyMessage('ExitPlanMode', undefined)

      expect(message).not.toContain(plan)
      expect(message).not.toContain('Rejected plan:')
    })

    it('treats whitespace-only feedback as no feedback', () => {
      expect(buildDenyMessage('ExitPlanMode', '   ')).toBe(PLAN_REJECTION_MESSAGE)
      expect(buildDenyMessage('Write', '  \n ')).toBe(REJECT_MESSAGE)
    })

    it('keeps plan and non-plan denials on opposite instructions', () => {
      expect(buildDenyMessage('Write', undefined)).toContain('STOP what you are doing')
      expect(buildDenyMessage('ExitPlanMode', undefined)).toContain(
        'Do not start implementing',
      )
    })

    // "Chat about this" rides the deny channel but means the opposite of a
    // denial: the model has to open the conversation, not stop and wait.
    it('tells the model to ask what needs clarifying when a question is handed back', () => {
      const message = buildDenyMessage('AskUserQuestion', undefined)

      expect(message).toBe(ASK_USER_QUESTION_CLARIFY_MESSAGE)
      expect(message).toContain('ask')
      expect(message).not.toContain('STOP what you are doing')
    })

    it('carries the partial answers back so handing off does not discard them', () => {
      const answered = '- "Persist data?"\n  Answer: Yes\n- "Which store?"\n  (No answer provided)'
      const message = buildDenyMessage('AskUserQuestion', answered)

      expect(message).toContain('Questions asked:')
      expect(message).toContain('Answer: Yes')
      expect(message).toContain('(No answer provided)')
      expect(message).not.toContain('STOP what you are doing')
    })

    it('treats whitespace-only clarify feedback as no feedback', () => {
      expect(buildDenyMessage('AskUserQuestion', '  \n ')).toBe(
        ASK_USER_QUESTION_CLARIFY_MESSAGE,
      )
    })
  })

  it('should let the model finish the turn when desktop denies a tool permission', () => {
    const svc = new ConversationService()
    const sent: unknown[] = []

    ;(svc as any).sessions.set('session-1', {
      proc: null,
      outputCallbacks: [],
      workDir: process.cwd(),
      sdkToken: 'token',
      sdkSocket: {
        send(data: string) {
          sent.push(JSON.parse(data))
        },
      },
      pendingOutbound: [],
      stderrLines: [],
      sdkMessages: [],
      pendingPermissionRequests: new Map([
        ['req-1', {
          toolName: 'Bash',
          input: { command: 'rm temp.txt' },
          permissionSuggestions: [],
        }],
      ]),
    })

    const result = svc.respondToPermission('session-1', 'req-1', false)

    expect(result).toBe(true)
    expect(sent[0]).toMatchObject({
      type: 'control_response',
      response: {
        response: {
          behavior: 'deny',
          message: REJECT_MESSAGE,
        },
      },
    })
    // Interrupting aborted the turn before the denial ever reached the model,
    // so a rejected tool ended the turn with no closing reply (#1051).
    expect((sent[0] as any).response.response.interrupt).toBeUndefined()
    expect((sent[0] as any).response.response.message).not.toBe(
      'User denied via UI',
    )
  })

  it('should prefix desktop denial feedback for non-plan tools', () => {
    const svc = new ConversationService()
    const sent: unknown[] = []

    ;(svc as any).sessions.set('session-1', {
      proc: null,
      outputCallbacks: [],
      workDir: process.cwd(),
      sdkToken: 'token',
      sdkSocket: {
        send(data: string) {
          sent.push(JSON.parse(data))
        },
      },
      pendingOutbound: [],
      stderrLines: [],
      sdkMessages: [],
      pendingPermissionRequests: new Map([
        ['req-1', {
          toolName: 'Write',
          input: { file_path: '/tmp/a.sh' },
          permissionSuggestions: [],
        }],
      ]),
    })

    const result = svc.respondToPermission(
      'session-1',
      'req-1',
      false,
      undefined,
      undefined,
      'Write it under /tmp/scratch instead.',
    )

    expect(result).toBe(true)
    expect(sent[0]).toMatchObject({
      type: 'control_response',
      response: {
        response: {
          behavior: 'deny',
          message: `${REJECT_MESSAGE_WITH_REASON_PREFIX}Write it under /tmp/scratch instead.`,
        },
      },
    })
    expect((sent[0] as any).response.response.interrupt).toBeUndefined()
  })

  it('should resolve a permission mode request only after the CLI confirms the change', async () => {
    const svc = new ConversationService()
    const sent: unknown[] = []

    const sessionId = 'session-2'
    ;(svc as any).sessions.set(sessionId, {
      proc: null,
      outputCallbacks: [],
      workDir: process.cwd(),
      permissionMode: 'default',
      sdkToken: 'token',
      sdkSocket: {
        send(data: string) {
          sent.push(JSON.parse(data))
        },
      },
      pendingOutbound: [],
      stderrLines: [],
      sdkMessages: [],
      pendingPermissionRequests: new Map(),
    })

    const change = svc.setPermissionMode(sessionId, 'auto')
    await new Promise((resolve) => setTimeout(resolve, 0))

    expect(sent).toHaveLength(1)
    expect(sent[0]).toMatchObject({
      type: 'control_request',
      request: {
        subtype: 'set_permission_mode',
        mode: 'auto',
      },
    })
    expect(svc.getSessionPermissionMode(sessionId)).toBe('default')

    const requestId = (sent[0] as { request_id: string }).request_id
    svc.handleSdkPayload(sessionId, `${JSON.stringify({
      type: 'control_response',
      response: {
        subtype: 'success',
        request_id: requestId,
        response: { mode: 'auto' },
      },
    })}\n`)
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(svc.getSessionPermissionMode(sessionId)).toBe('default')

    svc.handleSdkPayload(sessionId, `${JSON.stringify({
      type: 'system',
      subtype: 'status',
      status: null,
      permissionMode: 'auto',
    })}\n`)

    await expect(change).resolves.toBe(true)
    expect(svc.getSessionPermissionMode(sessionId)).toBe('default')
  })

  it('should preserve the previous permission mode when the CLI rejects the change', async () => {
    const svc = new ConversationService()
    const sent: Array<{ request_id: string }> = []
    const sessionId = 'session-permission-rejected'
    const session = {
      proc: null,
      outputCallbacks: [],
      workDir: process.cwd(),
      permissionMode: 'default',
      sdkToken: 'token',
      sdkSocket: {
        send(data: string) {
          sent.push(JSON.parse(data))
        },
      },
      pendingOutbound: [],
      stderrLines: [],
      sdkMessages: [],
      pendingPermissionRequests: new Map(),
    }
    ;(svc as any).sessions.set(sessionId, session)

    const change = svc.setPermissionMode(sessionId, 'auto')
    await new Promise((resolve) => setTimeout(resolve, 0))
    svc.handleSdkPayload(sessionId, `${JSON.stringify({
      type: 'control_response',
      response: {
        subtype: 'error',
        request_id: sent[0]!.request_id,
        error: 'auto mode unavailable',
      },
    })}\n`)

    await expect(change).rejects.toThrow('auto mode unavailable')
    expect(svc.getSessionPermissionMode(sessionId)).toBe('default')
    expect(session.outputCallbacks).toHaveLength(0)
    expect((svc as any).pendingPermissionModeChanges.size).toBe(0)
  })

  it('should time out without recording a mode when control succeeds without CLI confirmation', async () => {
    const svc = new ConversationService()
    const sent: Array<{ request_id: string }> = []
    const sessionId = 'session-permission-unconfirmed'
    ;(svc as any).sessions.set(sessionId, {
      proc: null,
      outputCallbacks: [],
      workDir: process.cwd(),
      permissionMode: 'default',
      sdkToken: 'token',
      sdkSocket: {
        send(data: string) {
          sent.push(JSON.parse(data))
        },
      },
      pendingOutbound: [],
      stderrLines: [],
      sdkMessages: [],
      pendingPermissionRequests: new Map(),
    })

    const change = svc.setPermissionMode(sessionId, 'auto', 25)
    await new Promise((resolve) => setTimeout(resolve, 0))
    svc.handleSdkPayload(sessionId, `${JSON.stringify({
      type: 'control_response',
      response: {
        subtype: 'success',
        request_id: sent[0]!.request_id,
        response: { mode: 'auto' },
      },
    })}\n`)

    await expect(change).rejects.toThrow('Timed out waiting for permission mode confirmation')
    expect(svc.getSessionPermissionMode(sessionId)).toBe('default')
  })

  it('resolves setModel only after the CLI acks the set_model control request', async () => {
    const svc = new ConversationService()
    const sent: unknown[] = []
    const sessionId = 'session-set-model'
    ;(svc as any).sessions.set(sessionId, {
      proc: null,
      outputCallbacks: [],
      workDir: process.cwd(),
      permissionMode: 'default',
      sdkToken: 'token',
      sdkSocket: {
        send(data: string) {
          sent.push(JSON.parse(data))
        },
      },
      pendingOutbound: [],
      stderrLines: [],
      sdkMessages: [],
      pendingPermissionRequests: new Map(),
    })

    const change = svc.setModel(sessionId, 'deepseek-v4-flash')
    await new Promise((resolve) => setTimeout(resolve, 0))

    expect(sent).toHaveLength(1)
    expect(sent[0]).toMatchObject({
      type: 'control_request',
      request: {
        subtype: 'set_model',
        model: 'deepseek-v4-flash',
      },
    })

    const requestId = (sent[0] as { request_id: string }).request_id
    svc.handleSdkPayload(sessionId, `${JSON.stringify({
      type: 'control_response',
      response: {
        subtype: 'success',
        request_id: requestId,
        response: {},
      },
    })}\n`)

    await expect(change).resolves.toBe(true)
  })

  it('rejects setModel when the CLI reports a set_model error', async () => {
    const svc = new ConversationService()
    const sent: Array<{ request_id: string }> = []
    const sessionId = 'session-set-model-rejected'
    ;(svc as any).sessions.set(sessionId, {
      proc: null,
      outputCallbacks: [],
      workDir: process.cwd(),
      permissionMode: 'default',
      sdkToken: 'token',
      sdkSocket: {
        send(data: string) {
          sent.push(JSON.parse(data))
        },
      },
      pendingOutbound: [],
      stderrLines: [],
      sdkMessages: [],
      pendingPermissionRequests: new Map(),
    })

    const change = svc.setModel(sessionId, 'unknown-model')
    await new Promise((resolve) => setTimeout(resolve, 0))
    svc.handleSdkPayload(sessionId, `${JSON.stringify({
      type: 'control_response',
      response: {
        subtype: 'error',
        request_id: sent[0]!.request_id,
        error: 'model unavailable',
      },
    })}\n`)

    await expect(change).rejects.toThrow('model unavailable')
  })

  it('should not inject a desktop-specific ask override in default permission mode', () => {
    const svc = new ConversationService()
    expect((svc as any).getPermissionArgs('default', false)).toEqual([
      '--allow-dangerously-skip-permissions',
      '--permission-mode',
      'default',
    ])
  })

  it('should keep an initially requested bypass session explicitly dangerous', () => {
    const svc = new ConversationService()
    expect((svc as any).getPermissionArgs('bypassPermissions', false)).toEqual([
      '--dangerously-skip-permissions',
    ])
    expect((svc as any).getPermissionArgs('default', true)).toEqual([
      '--dangerously-skip-permissions',
    ])
  })

  it('should pass disabled thinking to the CLI runtime args', () => {
    const svc = new ConversationService()
    expect((svc as any).getRuntimeArgs({
      model: 'deepseek-v4-pro',
      effort: 'medium',
      thinking: 'disabled',
    })).toEqual([
      '--model',
      'deepseek-v4-pro',
      '--effort',
      'medium',
      '--thinking',
      'disabled',
    ])
  })

  it('should keep OpenAI-native reasoning controls out of Claude CLI args', () => {
    const svc = new ConversationService()
    expect((svc as any).getRuntimeArgs({
      providerId: 'openai-official',
      model: 'gpt-5.6-sol',
      effort: 'xhigh',
      thinking: 'disabled',
    })).toEqual([
      '--model',
      'gpt-5.6-sol',
    ])
  })

  it('should send thinking token controls to active CLI sessions', () => {
    const svc = new ConversationService() as any
    const sent: string[] = []
    svc.sessions.set('session-thinking-control', {
      sdkSocket: { send: (data: string) => sent.push(data) },
      pendingOutbound: [],
    })

    expect(svc.setMaxThinkingTokens('session-thinking-control', 0)).toBe(true)
    expect(svc.setMaxThinkingTokens('session-thinking-control', null)).toBe(true)
    expect(svc.setMaxThinkingTokensForActiveSessions(0)).toBe(1)

    expect(sent.map((line) => JSON.parse(line).request)).toEqual([
      {
        subtype: 'set_max_thinking_tokens',
        max_thinking_tokens: 0,
      },
      {
        subtype: 'set_max_thinking_tokens',
        max_thinking_tokens: null,
      },
      {
        subtype: 'set_max_thinking_tokens',
        max_thinking_tokens: 0,
      },
    ])
  })

  it('should return false when sending interrupt to non-existent session', () => {
    const svc = new ConversationService()
    const result = svc.sendInterrupt('no-such-session')
    expect(result).toBe(false)
  })

  it('should not throw when stopping non-existent session', () => {
    const svc = new ConversationService()
    expect(() => svc.stopSession('no-such-session')).not.toThrow()
  })

  it('should not throw when registering callback for non-existent session', () => {
    const svc = new ConversationService()
    expect(() => svc.onOutput('no-such-session', () => {})).not.toThrow()
  })

  it('should ignore stale process exits after a session restarts', async () => {
    const svc = new ConversationService()
    const oldProc = { pid: 1 } as any
    const newProc = { pid: 2 } as any

    ;(svc as any).sessions.set('session-restart', {
      proc: newProc,
      outputCallbacks: [],
      workDir: process.cwd(),
      permissionMode: 'bypassPermissions',
      sdkToken: 'token',
      sdkSocket: null,
      pendingOutbound: [],
      stderrLines: [],
      sdkMessages: [],
      pendingPermissionRequests: new Map(),
    })

    await (svc as any).handleProcessExit('session-restart', oldProc, 143)
    expect(svc.hasSession('session-restart')).toBe(true)

    await (svc as any).handleProcessExit('session-restart', newProc, 0)
    expect(svc.hasSession('session-restart')).toBe(false)
  })

  it('should retain SDK init metadata after recent message trimming', () => {
    const svc = new ConversationService()

    ;(svc as any).sessions.set('session-init-retention', {
      proc: { pid: 1 },
      outputCallbacks: [],
      workDir: process.cwd(),
      permissionMode: 'default',
      sdkToken: 'token',
      sdkSocket: null,
      pendingOutbound: [],
      stderrLines: [],
      sdkMessages: [],
      initMessage: null,
      pendingPermissionRequests: new Map(),
    })

    ;(svc as any).handleSdkPayload('session-init-retention', JSON.stringify({
      type: 'system',
      subtype: 'init',
      model: 'mock-opus',
      claude_code_version: 'test-version',
      slash_commands: ['help', 'context'],
    }))

    for (let i = 0; i < 45; i++) {
      ;(svc as any).handleSdkPayload('session-init-retention', JSON.stringify({
        type: 'stream_event',
        event: { type: 'message_delta', index: i },
      }))
    }

    expect(svc.getRecentSdkMessages('session-init-retention').some((message) => message.subtype === 'init')).toBe(false)
    expect(svc.getSessionInitMessage('session-init-retention')).toMatchObject({
      model: 'mock-opus',
      claude_code_version: 'test-version',
      slash_commands: ['help', 'context'],
    })
  })

  it('should bound retained SDK payload bytes without truncating live callbacks', () => {
    const svc = new ConversationService()
    const liveMessages: any[] = []
    const oversizedText = 'x'.repeat(MAX_CAPTURED_SDK_MESSAGE_BYTES * 4)

    ;(svc as any).sessions.set('session-sdk-byte-limit', {
      proc: { pid: 1 },
      outputCallbacks: [(message: any) => liveMessages.push(message)],
      workDir: process.cwd(),
      permissionMode: 'default',
      sdkToken: 'token',
      sdkSocket: null,
      pendingOutbound: [],
      stderrLines: [],
      sdkMessages: [],
      initMessage: null,
      pendingPermissionRequests: new Map(),
    })

    ;(svc as any).handleSdkPayload('session-sdk-byte-limit', JSON.stringify({
      type: 'assistant',
      message: {
        content: [{ type: 'text', text: oversizedText }],
      },
    }))

    expect(liveMessages).toHaveLength(1)
    expect(liveMessages[0].message.content[0].text).toBe(oversizedText)
    const retained = svc.getRecentSdkMessages('session-sdk-byte-limit')
    expect(retained).toHaveLength(1)
    expect(retained[0]).toMatchObject({
      type: 'assistant',
      truncated: true,
      message: {
        content: [{ type: 'text' }],
      },
    })
    expect(retained[0].message.content[0].text).toEndWith('[truncated]')
    expect(Buffer.byteLength(JSON.stringify(retained[0]), 'utf-8'))
      .toBeLessThanOrEqual(MAX_CAPTURED_SDK_MESSAGE_BYTES)
  })

  it('should cap the total byte size of recent SDK diagnostics', () => {
    const svc = new ConversationService()
    let callbackCount = 0

    ;(svc as any).sessions.set('session-sdk-total-byte-limit', {
      proc: { pid: 1 },
      outputCallbacks: [() => { callbackCount += 1 }],
      workDir: process.cwd(),
      permissionMode: 'default',
      sdkToken: 'token',
      sdkSocket: null,
      pendingOutbound: [],
      stderrLines: [],
      sdkMessages: [],
      initMessage: null,
      pendingPermissionRequests: new Map(),
    })

    for (let index = 0; index < 40; index++) {
      ;(svc as any).handleSdkPayload('session-sdk-total-byte-limit', JSON.stringify({
        type: 'stream_event',
        index,
        output: `${index}:${'y'.repeat(32 * 1024)}`,
      }))
    }

    const retainedBytes = svc.getRecentSdkMessages('session-sdk-total-byte-limit')
      .reduce((total, message) => total + Buffer.byteLength(JSON.stringify(message), 'utf-8'), 0)
    expect(callbackCount).toBe(40)
    expect(retainedBytes).toBeLessThanOrEqual(MAX_CAPTURED_SDK_TOTAL_BYTES)
  })

  it('should expose live SDK permission requests for reconnecting clients', () => {
    const svc = new ConversationService()

    ;(svc as any).sessions.set('session-pending-permission', {
      proc: { pid: 1 },
      outputCallbacks: [],
      workDir: process.cwd(),
      permissionMode: 'default',
      sdkToken: 'token',
      sdkSocket: null,
      pendingOutbound: [],
      stderrLines: [],
      sdkMessages: [],
      initMessage: null,
      pendingPermissionRequests: new Map(),
    })

    ;(svc as any).handleSdkPayload('session-pending-permission', JSON.stringify({
      type: 'control_request',
      request_id: 'request-ask-1',
      request: {
        subtype: 'can_use_tool',
        tool_name: 'AskUserQuestion',
        tool_use_id: 'tool-ask-1',
        input: {
          questions: [
            {
              header: 'Scope',
              question: 'Which scope?',
              options: [{ label: 'A', description: 'First' }, { label: 'B', description: 'Second' }],
            },
          ],
        },
        description: 'Answer questions?',
      },
    }))

    expect(svc.getPendingPermissionRequests('session-pending-permission')).toEqual([
      {
        requestId: 'request-ask-1',
        toolName: 'AskUserQuestion',
        toolUseId: 'tool-ask-1',
        input: {
          questions: [
            {
              header: 'Scope',
              question: 'Which scope?',
              options: [{ label: 'A', description: 'First' }, { label: 'B', description: 'Second' }],
            },
          ],
        },
        description: 'Answer questions?',
      },
    ])
  })

  it('should reconstruct usage and metadata from a persisted transcript', async () => {
    const previousConfigDir = process.env.CLAUDE_CONFIG_DIR
    const previousAnthropicApiKey = process.env.ANTHROPIC_API_KEY
    const tmpConfigDir = await fs.mkdtemp(path.join(os.tmpdir(), 'claude-transcript-'))
    const workDir = await fs.mkdtemp(path.join(os.tmpdir(), 'claude-workdir-'))
    process.env.CLAUDE_CONFIG_DIR = tmpConfigDir
    process.env.ANTHROPIC_API_KEY = 'test-key'

    try {
      const svc = new SessionService()
      const { sessionId } = await svc.createSession(workDir)
      const found = await svc.findSessionFile(sessionId)
      expect(found).not.toBeNull()

      await fs.appendFile(found!.filePath, JSON.stringify({
        type: 'assistant',
        uuid: crypto.randomUUID(),
        timestamp: '2026-04-27T12:00:00.000Z',
        cwd: workDir,
        version: '999.0.0-test',
        message: {
          role: 'assistant',
          model: 'mock-model',
          content: [{ type: 'text', text: 'hello' }],
          usage: {
            input_tokens: 1234,
            output_tokens: 56,
            cache_read_input_tokens: 7,
            cache_creation_input_tokens: 8,
            server_tool_use: { web_search_requests: 1 },
          },
        },
      }) + '\n')

      const metadata = await svc.getTranscriptMetadata(sessionId)
      const usage = await svc.getTranscriptUsage(sessionId)

      expect(metadata).toMatchObject({
        cwd: workDir,
        version: '999.0.0-test',
        model: 'mock-model',
      })
      expect(usage).toMatchObject({
        source: 'transcript',
        totalInputTokens: 1234,
        totalOutputTokens: 56,
        totalCacheReadInputTokens: 7,
        totalCacheCreationInputTokens: 8,
        totalWebSearchRequests: 1,
      })
      expect(usage?.models[0]?.model).toBe('mock-model')
    } finally {
      if (previousConfigDir === undefined) {
        delete process.env.CLAUDE_CONFIG_DIR
      } else {
        process.env.CLAUDE_CONFIG_DIR = previousConfigDir
      }
      if (previousAnthropicApiKey === undefined) {
        delete process.env.ANTHROPIC_API_KEY
      } else {
        process.env.ANTHROPIC_API_KEY = previousAnthropicApiKey
      }
      await fs.rm(tmpConfigDir, { recursive: true, force: true })
      await fs.rm(workDir, { recursive: true, force: true })
    }
  })

  it('should reconstruct Sonnet 4.6 transcript usage before CLI config is initialized', async () => {
    const previousConfigDir = process.env.CLAUDE_CONFIG_DIR
    const previousNodeEnv = process.env.NODE_ENV
    const tmpConfigDir = await fs.mkdtemp(path.join(os.tmpdir(), 'claude-transcript-sonnet-'))
    const workDir = await fs.mkdtemp(path.join(os.tmpdir(), 'claude-workdir-sonnet-'))
    process.env.CLAUDE_CONFIG_DIR = tmpConfigDir
    process.env.NODE_ENV = 'development'

    try {
      const svc = new SessionService()
      const { sessionId } = await svc.createSession(workDir)
      const found = await svc.findSessionFile(sessionId)
      expect(found).not.toBeNull()

      await fs.appendFile(found!.filePath, JSON.stringify({
        type: 'assistant',
        uuid: crypto.randomUUID(),
        timestamp: '2026-04-27T12:00:00.000Z',
        cwd: workDir,
        version: '999.0.0-test',
        message: {
          role: 'assistant',
          model: 'claude-sonnet-4-6',
          content: [{ type: 'text', text: 'hello' }],
          usage: {
            input_tokens: 100,
            output_tokens: 20,
          },
        },
      }) + '\n')

      const usage = await svc.getTranscriptUsage(sessionId)
      const contextEstimate = await svc.getTranscriptContextEstimate(sessionId)

      expect(usage?.models[0]?.model).toBe('claude-sonnet-4-6')
      expect(usage?.models[0]?.contextWindow).toBe(200_000)
      expect(contextEstimate?.model).toBe('claude-sonnet-4-6')
      expect(contextEstimate?.totalTokens).toBe(120)
      expect(contextEstimate?.rawMaxTokens).toBe(200_000)
      expect(contextEstimate?.categories.some((category) => category.name === 'Output tokens' && category.tokens === 20)).toBe(true)
    } finally {
      if (previousConfigDir === undefined) {
        delete process.env.CLAUDE_CONFIG_DIR
      } else {
        process.env.CLAUDE_CONFIG_DIR = previousConfigDir
      }
      if (previousNodeEnv === undefined) {
        delete process.env.NODE_ENV
      } else {
        process.env.NODE_ENV = previousNodeEnv
      }
      await fs.rm(tmpConfigDir, { recursive: true, force: true })
      await fs.rm(workDir, { recursive: true, force: true })
    }
  })

  it('should fall back to transcript estimates when provider usage is empty or zero', async () => {
    const previousConfigDir = process.env.CLAUDE_CONFIG_DIR
    const previousNodeEnv = process.env.NODE_ENV
    const tmpConfigDir = await fs.mkdtemp(path.join(os.tmpdir(), 'claude-transcript-zero-usage-'))
    const workDir = await fs.mkdtemp(path.join(os.tmpdir(), 'claude-workdir-zero-usage-'))
    process.env.CLAUDE_CONFIG_DIR = tmpConfigDir
    process.env.NODE_ENV = 'development'

    try {
      const svc = new SessionService()

      for (const usage of [
        {},
        {
          input_tokens: 0,
          output_tokens: 0,
          cache_read_input_tokens: 0,
          cache_creation_input_tokens: 0,
        },
      ]) {
        const { sessionId } = await svc.createSession(workDir)
        const found = await svc.findSessionFile(sessionId)
        expect(found).not.toBeNull()

        await fs.appendFile(found!.filePath, JSON.stringify({
          type: 'user',
          uuid: crypto.randomUUID(),
          timestamp: '2026-07-20T12:00:00.000Z',
          cwd: workDir,
          message: {
            role: 'user',
            content: [{ type: 'text', text: 'Estimate this transcript even when the provider does not report token counts.' }],
          },
        }) + '\n')
        await fs.appendFile(found!.filePath, JSON.stringify({
          type: 'assistant',
          uuid: crypto.randomUUID(),
          timestamp: '2026-07-20T12:00:01.000Z',
          cwd: workDir,
          message: {
            role: 'assistant',
            model: 'claude-sonnet-4-6',
            content: [{ type: 'text', text: 'The local transcript estimate should remain available.' }],
            usage,
          },
        }) + '\n')

        const contextEstimate = await svc.getTranscriptContextEstimate(sessionId)
        const inspectionSnapshot = await svc.getInspectionTranscriptSnapshot(sessionId)

        expect(contextEstimate?.model).toBe('claude-sonnet-4-6')
        expect(contextEstimate?.totalTokens).toBeGreaterThan(0)
        expect(inspectionSnapshot?.contextEstimate).toEqual(contextEstimate)
      }
    } finally {
      if (previousConfigDir === undefined) {
        delete process.env.CLAUDE_CONFIG_DIR
      } else {
        process.env.CLAUDE_CONFIG_DIR = previousConfigDir
      }
      if (previousNodeEnv === undefined) {
        delete process.env.NODE_ENV
      } else {
        process.env.NODE_ENV = previousNodeEnv
      }
      await fs.rm(tmpConfigDir, { recursive: true, force: true })
      await fs.rm(workDir, { recursive: true, force: true })
    }
  })

  it('should reset context estimates at compact boundaries and ignore encrypted reasoning bytes', async () => {
    const previousConfigDir = process.env.CLAUDE_CONFIG_DIR
    const previousNodeEnv = process.env.NODE_ENV
    const tmpConfigDir = await fs.mkdtemp(path.join(os.tmpdir(), 'claude-transcript-compact-context-'))
    const workDir = await fs.mkdtemp(path.join(os.tmpdir(), 'claude-workdir-compact-context-'))
    process.env.CLAUDE_CONFIG_DIR = tmpConfigDir
    process.env.NODE_ENV = 'development'

    try {
      const svc = new SessionService()
      const { sessionId } = await svc.createSession(workDir)
      const found = await svc.findSessionFile(sessionId)
      expect(found).not.toBeNull()

      const encryptedReasoning =
        `cc-haha:openai-reasoning:v1:${JSON.stringify({
          summary: [],
          encrypted_content: 'x'.repeat(400_000),
        })}`
      const entries = [
        {
          type: 'assistant',
          uuid: crypto.randomUUID(),
          timestamp: '2026-08-07T00:00:00.000Z',
          cwd: workDir,
          message: {
            role: 'assistant',
            model: 'gpt-5.6-terra',
            content: [{ type: 'redacted_thinking', data: encryptedReasoning }],
            usage: {
              input_tokens: 8_000,
              output_tokens: 1_000,
              cache_read_input_tokens: 331_000,
              cache_creation_input_tokens: 0,
            },
          },
        },
        {
          type: 'system',
          subtype: 'compact_boundary',
          uuid: crypto.randomUUID(),
          timestamp: '2026-08-07T00:00:01.000Z',
          content: 'Conversation compacted',
        },
        {
          type: 'user',
          uuid: crypto.randomUUID(),
          timestamp: '2026-08-07T00:00:02.000Z',
          cwd: workDir,
          message: {
            role: 'user',
            content: [{ type: 'text', text: 'summary'.repeat(100) }],
          },
        },
        {
          type: 'assistant',
          uuid: crypto.randomUUID(),
          timestamp: '2026-08-07T00:00:03.000Z',
          cwd: workDir,
          message: {
            role: 'assistant',
            model: 'gpt-5.6-terra',
            content: [{ type: 'text', text: 'continued' }],
            usage: {
              input_tokens: 8_000,
              output_tokens: 100,
              cache_read_input_tokens: 2_000,
              cache_creation_input_tokens: 0,
            },
          },
        },
        {
          type: 'assistant',
          uuid: crypto.randomUUID(),
          timestamp: '2026-08-07T00:00:04.000Z',
          cwd: workDir,
          message: {
            role: 'assistant',
            model: 'gpt-5.6-terra',
            content: [{ type: 'redacted_thinking', data: encryptedReasoning }],
            usage: {
              input_tokens: 0,
              output_tokens: 0,
              cache_read_input_tokens: 0,
              cache_creation_input_tokens: 0,
            },
          },
        },
      ]
      await fs.appendFile(
        found!.filePath,
        entries.map(entry => JSON.stringify(entry)).join('\n') + '\n',
      )

      const contextEstimate = await svc.getTranscriptContextEstimate(sessionId)
      const inspectionSnapshot = await svc.getInspectionTranscriptSnapshot(sessionId)

      expect(contextEstimate?.model).toBe('gpt-5.6-terra')
      expect(contextEstimate?.totalTokens).toBe(10_100)
      expect(contextEstimate?.percentage).toBe(3)
      expect(contextEstimate?.categories.reduce(
        (sum, category) => sum + category.tokens,
        0,
      )).toBe(contextEstimate?.rawMaxTokens)
      expect(inspectionSnapshot?.contextEstimate).toEqual(contextEstimate)
    } finally {
      if (previousConfigDir === undefined) {
        delete process.env.CLAUDE_CONFIG_DIR
      } else {
        process.env.CLAUDE_CONFIG_DIR = previousConfigDir
      }
      if (previousNodeEnv === undefined) {
        delete process.env.NODE_ENV
      } else {
        process.env.NODE_ENV = previousNodeEnv
      }
      await fs.rm(tmpConfigDir, { recursive: true, force: true })
      await fs.rm(workDir, { recursive: true, force: true })
    }
  })

  it('should use active provider model context windows for transcript estimates', async () => {
    const previousConfigDir = process.env.CLAUDE_CONFIG_DIR
    const previousNodeEnv = process.env.NODE_ENV
    const previousModelContextWindows = process.env.CLAUDE_CODE_MODEL_CONTEXT_WINDOWS
    const tmpConfigDir = await fs.mkdtemp(path.join(os.tmpdir(), 'claude-transcript-provider-'))
    const workDir = await fs.mkdtemp(path.join(os.tmpdir(), 'claude-workdir-provider-'))
    process.env.CLAUDE_CONFIG_DIR = tmpConfigDir
    process.env.NODE_ENV = 'development'
    delete process.env.CLAUDE_CODE_MODEL_CONTEXT_WINDOWS

    try {
      const providerService = new ProviderService()
      const provider = await providerService.addProvider({
        presetId: 'minimax',
        name: 'MiniMax',
        apiKey: 'provider-key',
        authStrategy: 'auth_token',
        baseUrl: 'https://api.minimaxi.com/anthropic',
        apiFormat: 'anthropic',
        models: {
          main: 'MiniMax-M3',
          haiku: 'MiniMax-M3',
          sonnet: 'MiniMax-M3',
          opus: 'MiniMax-M3',
        },
        modelContextWindows: {
          'MiniMax-M3': 1_000_000,
        },
      })
      await providerService.activateProvider(provider.id)

      const svc = new SessionService()
      const { sessionId } = await svc.createSession(workDir)
      const found = await svc.findSessionFile(sessionId)
      expect(found).not.toBeNull()

      await fs.appendFile(found!.filePath, JSON.stringify({
        type: 'assistant',
        uuid: crypto.randomUUID(),
        timestamp: '2026-04-27T12:00:00.000Z',
        cwd: workDir,
        version: '999.0.0-test',
        message: {
          role: 'assistant',
          model: 'MiniMax-M3',
          content: [{ type: 'text', text: 'hello' }],
          usage: {
            input_tokens: 100,
            output_tokens: 20,
          },
        },
      }) + '\n')

      const contextEstimate = await svc.getTranscriptContextEstimate(sessionId)

      expect(contextEstimate?.model).toBe('MiniMax-M3')
      expect(contextEstimate?.rawMaxTokens).toBe(1_000_000)

      // No transcript append: provider edits alone must invalidate inspection data.
      await providerService.updateProvider(provider.id, {
        modelContextWindows: { 'MiniMax-M3': 64_000 },
      })
      const changed = await svc.getInspectionTranscriptSnapshot(sessionId)
      expect(changed?.contextEstimate?.rawMaxTokens).toBe(64_000)
      expect(changed?.usage?.models[0]?.contextWindow).toBe(64_000)
    } finally {
      if (previousConfigDir === undefined) {
        delete process.env.CLAUDE_CONFIG_DIR
      } else {
        process.env.CLAUDE_CONFIG_DIR = previousConfigDir
      }
      if (previousNodeEnv === undefined) {
        delete process.env.NODE_ENV
      } else {
        process.env.NODE_ENV = previousNodeEnv
      }
      if (previousModelContextWindows === undefined) {
        delete process.env.CLAUDE_CODE_MODEL_CONTEXT_WINDOWS
      } else {
        process.env.CLAUDE_CODE_MODEL_CONTEXT_WINDOWS = previousModelContextWindows
      }
      await fs.rm(tmpConfigDir, { recursive: true, force: true })
      await fs.rm(workDir, { recursive: true, force: true })
    }
  })

  it('should prefer the persisted runtime model when provider responses use aliased model names', async () => {
    const previousConfigDir = process.env.CLAUDE_CONFIG_DIR
    const previousNodeEnv = process.env.NODE_ENV
    const previousAnthropicApiKey = process.env.ANTHROPIC_API_KEY
    const previousModelContextWindows = process.env.CLAUDE_CODE_MODEL_CONTEXT_WINDOWS
    const tmpConfigDir = await fs.mkdtemp(path.join(os.tmpdir(), 'claude-transcript-runtime-model-'))
    const workDir = await fs.mkdtemp(path.join(os.tmpdir(), 'claude-workdir-runtime-model-'))
    process.env.CLAUDE_CONFIG_DIR = tmpConfigDir
    process.env.NODE_ENV = 'development'
    process.env.ANTHROPIC_API_KEY = 'test-api-key'
    delete process.env.CLAUDE_CODE_MODEL_CONTEXT_WINDOWS

    try {
      const providerService = new ProviderService()
      const provider = await providerService.addProvider({
        presetId: 'custom',
        name: 'Aliased Runtime Provider',
        apiKey: 'provider-key',
        authStrategy: 'auth_token',
        baseUrl: 'https://api.example.com/anthropic',
        apiFormat: 'anthropic',
        models: {
          main: 'provider-main',
          haiku: 'provider-fast',
          sonnet: 'provider-sonnet',
          opus: 'provider-opus',
        },
        modelContextWindows: {
          'provider-main': 200_000,
          'provider-fast': 64_000,
        },
      })
      await providerService.activateProvider(provider.id)

      const svc = new SessionService()
      const { sessionId } = await svc.createSession(workDir)
      await svc.appendSessionMetadata(sessionId, {
        workDir,
        runtimeProviderId: provider.id,
        runtimeModelId: 'provider-fast',
      })
      const found = await svc.findSessionFile(sessionId)
      expect(found).not.toBeNull()

      await fs.appendFile(found!.filePath, JSON.stringify({
        type: 'assistant',
        uuid: crypto.randomUUID(),
        timestamp: '2026-06-15T12:00:00.000Z',
        cwd: workDir,
        version: '999.0.0-test',
        message: {
          role: 'assistant',
          model: 'provider-returned-fast-alias',
          content: [{ type: 'text', text: 'hello' }],
          usage: {
            input_tokens: 100,
            output_tokens: 20,
          },
        },
      }) + '\n')

      const contextEstimate = await svc.getTranscriptContextEstimate(sessionId)
      const usage = await svc.getTranscriptUsage(sessionId)

      expect(contextEstimate?.model).toBe('provider-returned-fast-alias')
      expect(contextEstimate?.rawMaxTokens).toBe(64_000)
      expect(usage?.models[0]?.contextWindow).toBe(64_000)
    } finally {
      if (previousConfigDir === undefined) {
        delete process.env.CLAUDE_CONFIG_DIR
      } else {
        process.env.CLAUDE_CONFIG_DIR = previousConfigDir
      }
      if (previousNodeEnv === undefined) {
        delete process.env.NODE_ENV
      } else {
        process.env.NODE_ENV = previousNodeEnv
      }
      if (previousAnthropicApiKey === undefined) {
        delete process.env.ANTHROPIC_API_KEY
      } else {
        process.env.ANTHROPIC_API_KEY = previousAnthropicApiKey
      }
      if (previousModelContextWindows === undefined) {
        delete process.env.CLAUDE_CODE_MODEL_CONTEXT_WINDOWS
      } else {
        process.env.CLAUDE_CODE_MODEL_CONTEXT_WINDOWS = previousModelContextWindows
      }
      await fs.rm(tmpConfigDir, { recursive: true, force: true })
      await fs.rm(workDir, { recursive: true, force: true })
    }
  })

  it('should keep transcript usage context windows tied to runtime metadata order', async () => {
    const previousConfigDir = process.env.CLAUDE_CONFIG_DIR
    const previousNodeEnv = process.env.NODE_ENV
    const previousAnthropicApiKey = process.env.ANTHROPIC_API_KEY
    const previousModelContextWindows = process.env.CLAUDE_CODE_MODEL_CONTEXT_WINDOWS
    const tmpConfigDir = await fs.mkdtemp(path.join(os.tmpdir(), 'claude-transcript-runtime-switch-'))
    const workDir = await fs.mkdtemp(path.join(os.tmpdir(), 'claude-workdir-runtime-switch-'))
    process.env.CLAUDE_CONFIG_DIR = tmpConfigDir
    process.env.NODE_ENV = 'development'
    process.env.ANTHROPIC_API_KEY = 'test-api-key'
    delete process.env.CLAUDE_CODE_MODEL_CONTEXT_WINDOWS

    try {
      const providerService = new ProviderService()
      const provider = await providerService.addProvider({
        presetId: 'custom',
        name: 'Runtime Switch Provider',
        apiKey: 'provider-key',
        authStrategy: 'auth_token',
        baseUrl: 'https://api.example.com/anthropic',
        apiFormat: 'anthropic',
        models: {
          main: 'provider-big',
          haiku: 'provider-fast',
          sonnet: 'provider-big',
          opus: 'provider-big',
        },
        modelContextWindows: {
          'provider-big': 1_000_000,
          'provider-fast': 64_000,
        },
      })
      await providerService.activateProvider(provider.id)

      const svc = new SessionService()
      const { sessionId, workDir: sessionWorkDir } = await svc.createSession(workDir)
      await svc.appendSessionMetadata(sessionId, {
        workDir: sessionWorkDir,
        runtimeProviderId: provider.id,
        runtimeModelId: 'provider-fast',
      })
      const found = await svc.findSessionFile(sessionId)
      expect(found).not.toBeNull()
      await fs.appendFile(found!.filePath, JSON.stringify({
        type: 'assistant',
        uuid: crypto.randomUUID(),
        timestamp: '2026-06-15T12:00:00.000Z',
        cwd: sessionWorkDir,
        version: '999.0.0-test',
        message: {
          role: 'assistant',
          model: 'provider-returned-fast-alias',
          content: [{ type: 'text', text: 'fast' }],
          usage: {
            input_tokens: 100,
            output_tokens: 20,
          },
        },
      }) + '\n')
      await svc.appendSessionMetadata(sessionId, {
        workDir: sessionWorkDir,
        runtimeProviderId: provider.id,
        runtimeModelId: 'provider-big',
      })
      await fs.appendFile(found!.filePath, JSON.stringify({
        type: 'assistant',
        uuid: crypto.randomUUID(),
        timestamp: '2026-06-15T12:01:00.000Z',
        cwd: sessionWorkDir,
        version: '999.0.0-test',
        message: {
          role: 'assistant',
          model: 'provider-returned-big-alias',
          content: [{ type: 'text', text: 'big' }],
          usage: {
            input_tokens: 100,
            output_tokens: 20,
          },
        },
      }) + '\n')

      const usage = await svc.getTranscriptUsage(sessionId)
      const windows = new Map(usage?.models.map((model) => [model.model, model.contextWindow]))

      expect(windows.get('provider-returned-fast-alias')).toBe(64_000)
      expect(windows.get('provider-returned-big-alias')).toBe(1_000_000)
    } finally {
      if (previousConfigDir === undefined) {
        delete process.env.CLAUDE_CONFIG_DIR
      } else {
        process.env.CLAUDE_CONFIG_DIR = previousConfigDir
      }
      if (previousNodeEnv === undefined) {
        delete process.env.NODE_ENV
      } else {
        process.env.NODE_ENV = previousNodeEnv
      }
      if (previousAnthropicApiKey === undefined) {
        delete process.env.ANTHROPIC_API_KEY
      } else {
        process.env.ANTHROPIC_API_KEY = previousAnthropicApiKey
      }
      if (previousModelContextWindows === undefined) {
        delete process.env.CLAUDE_CODE_MODEL_CONTEXT_WINDOWS
      } else {
        process.env.CLAUDE_CODE_MODEL_CONTEXT_WINDOWS = previousModelContextWindows
      }
      await fs.rm(tmpConfigDir, { recursive: true, force: true })
      await fs.rm(workDir, { recursive: true, force: true })
    }
  })

  it('should infer a unique saved provider context window for sessions missing runtime metadata', async () => {
    const previousConfigDir = process.env.CLAUDE_CONFIG_DIR
    const previousNodeEnv = process.env.NODE_ENV
    const previousModelContextWindows = process.env.CLAUDE_CODE_MODEL_CONTEXT_WINDOWS
    const tmpConfigDir = await fs.mkdtemp(path.join(os.tmpdir(), 'claude-transcript-provider-infer-'))
    const workDir = await fs.mkdtemp(path.join(os.tmpdir(), 'claude-workdir-provider-infer-'))
    process.env.CLAUDE_CONFIG_DIR = tmpConfigDir
    process.env.NODE_ENV = 'development'
    delete process.env.CLAUDE_CODE_MODEL_CONTEXT_WINDOWS

    try {
      const providerService = new ProviderService()
      await providerService.addProvider({
        presetId: 'custom',
        name: 'Xiaomi MiMo',
        apiKey: 'provider-key',
        authStrategy: 'auth_token',
        baseUrl: 'https://token-plan-sgp.xiaomimimo.com/anthropic',
        apiFormat: 'anthropic',
        models: {
          main: 'mimo-v2.5-pro[1m]',
          haiku: 'mimo-v2.5-pro[1m]',
          sonnet: 'mimo-v2.5-pro[1m]',
          opus: 'mimo-v2.5-pro[1m]',
        },
        modelContextWindows: {
          'mimo-v2.5-pro[1m]': 1_000_000,
        },
      })
      const activeProvider = await providerService.addProvider({
        presetId: 'custom',
        name: 'Active DeepSeek',
        apiKey: 'provider-key',
        authStrategy: 'auth_token',
        baseUrl: 'https://api.deepseek.com/anthropic',
        apiFormat: 'anthropic',
        models: {
          main: 'deepseek-v4-pro',
          haiku: 'deepseek-v4-flash',
          sonnet: 'deepseek-v4-pro',
          opus: 'deepseek-v4-pro',
        },
        modelContextWindows: {
          'deepseek-v4-pro': 1_000_000,
        },
      })
      await providerService.activateProvider(activeProvider.id)

      const svc = new SessionService()
      const { sessionId } = await svc.createSession(workDir)
      const found = await svc.findSessionFile(sessionId)
      expect(found).not.toBeNull()

      await fs.appendFile(found!.filePath, JSON.stringify({
        type: 'assistant',
        uuid: crypto.randomUUID(),
        timestamp: '2026-06-15T12:00:00.000Z',
        cwd: workDir,
        version: '999.0.0-test',
        message: {
          role: 'assistant',
          model: 'mimo-v2.5-pro',
          content: [{ type: 'text', text: 'hello' }],
          usage: {
            input_tokens: 100,
            output_tokens: 20,
          },
        },
      }) + '\n')

      const contextEstimate = await svc.getTranscriptContextEstimate(sessionId)

      expect(contextEstimate?.model).toBe('mimo-v2.5-pro')
      expect(contextEstimate?.rawMaxTokens).toBe(1_000_000)
    } finally {
      if (previousConfigDir === undefined) {
        delete process.env.CLAUDE_CONFIG_DIR
      } else {
        process.env.CLAUDE_CONFIG_DIR = previousConfigDir
      }
      if (previousNodeEnv === undefined) {
        delete process.env.NODE_ENV
      } else {
        process.env.NODE_ENV = previousNodeEnv
      }
      if (previousModelContextWindows === undefined) {
        delete process.env.CLAUDE_CODE_MODEL_CONTEXT_WINDOWS
      } else {
        process.env.CLAUDE_CODE_MODEL_CONTEXT_WINDOWS = previousModelContextWindows
      }
      await fs.rm(tmpConfigDir, { recursive: true, force: true })
      await fs.rm(workDir, { recursive: true, force: true })
    }
  })

  it('should not infer saved provider context windows for unrelated response model names', async () => {
    const previousConfigDir = process.env.CLAUDE_CONFIG_DIR
    const previousNodeEnv = process.env.NODE_ENV
    const previousModelContextWindows = process.env.CLAUDE_CODE_MODEL_CONTEXT_WINDOWS
    const tmpConfigDir = await fs.mkdtemp(path.join(os.tmpdir(), 'claude-transcript-provider-unrelated-'))
    const workDir = await fs.mkdtemp(path.join(os.tmpdir(), 'claude-workdir-provider-unrelated-'))
    process.env.CLAUDE_CONFIG_DIR = tmpConfigDir
    process.env.NODE_ENV = 'development'
    delete process.env.CLAUDE_CODE_MODEL_CONTEXT_WINDOWS

    try {
      const providerService = new ProviderService()
      await providerService.addProvider({
        presetId: 'custom',
        name: 'Only Saved Provider',
        apiKey: 'provider-key',
        authStrategy: 'auth_token',
        baseUrl: 'https://api.example.com/anthropic',
        apiFormat: 'anthropic',
        models: {
          main: 'configured-provider-main',
          haiku: 'configured-provider-main',
          sonnet: 'configured-provider-main',
          opus: 'configured-provider-main',
        },
        modelContextWindows: {
          'configured-provider-main': 1_000_000,
        },
      })

      const svc = new SessionService()
      const { sessionId } = await svc.createSession(workDir)
      const found = await svc.findSessionFile(sessionId)
      expect(found).not.toBeNull()

      await fs.appendFile(found!.filePath, JSON.stringify({
        type: 'assistant',
        uuid: crypto.randomUUID(),
        timestamp: '2026-06-15T12:00:00.000Z',
        cwd: workDir,
        version: '999.0.0-test',
        message: {
          role: 'assistant',
          model: 'unrelated-response-model',
          content: [{ type: 'text', text: 'hello' }],
          usage: {
            input_tokens: 100,
            output_tokens: 20,
          },
        },
      }) + '\n')

      const contextEstimate = await svc.getTranscriptContextEstimate(sessionId)

      expect(contextEstimate?.model).toBe('unrelated-response-model')
      expect(contextEstimate?.rawMaxTokens).toBe(200_000)
    } finally {
      if (previousConfigDir === undefined) {
        delete process.env.CLAUDE_CONFIG_DIR
      } else {
        process.env.CLAUDE_CONFIG_DIR = previousConfigDir
      }
      if (previousNodeEnv === undefined) {
        delete process.env.NODE_ENV
      } else {
        process.env.NODE_ENV = previousNodeEnv
      }
      if (previousModelContextWindows === undefined) {
        delete process.env.CLAUDE_CODE_MODEL_CONTEXT_WINDOWS
      } else {
        process.env.CLAUDE_CODE_MODEL_CONTEXT_WINDOWS = previousModelContextWindows
      }
      await fs.rm(tmpConfigDir, { recursive: true, force: true })
      await fs.rm(workDir, { recursive: true, force: true })
    }
  })

  describe('transcript estimates for sessions whose recorded provider cannot supply the window (#1547)', () => {
    async function estimateWindow(options: {
      responseModel: string
      runtimeProviderId: string | null
      providerModels: Record<'main' | 'haiku' | 'sonnet' | 'opus', string>
      modelContextWindows: Record<string, number>
      inputTokens: number
    }) {
      const previousConfigDir = process.env.CLAUDE_CONFIG_DIR
      const previousNodeEnv = process.env.NODE_ENV
      const previousModelContextWindows = process.env.CLAUDE_CODE_MODEL_CONTEXT_WINDOWS
      const tmpConfigDir = await fs.mkdtemp(path.join(os.tmpdir(), 'claude-transcript-1547-'))
      const workDir = await fs.mkdtemp(path.join(os.tmpdir(), 'claude-workdir-1547-'))
      process.env.CLAUDE_CONFIG_DIR = tmpConfigDir
      process.env.NODE_ENV = 'development'
      delete process.env.CLAUDE_CODE_MODEL_CONTEXT_WINDOWS

      try {
        const providerService = new ProviderService()
        const provider = await providerService.addProvider({
          presetId: 'custom',
          name: 'DeepSeek',
          apiKey: 'provider-key',
          authStrategy: 'auth_token',
          baseUrl: 'https://api.deepseek.com/anthropic',
          apiFormat: 'anthropic',
          models: options.providerModels,
          modelContextWindows: options.modelContextWindows,
        })
        await providerService.activateProvider(provider.id)

        const svc = new SessionService()
        const { sessionId, workDir: sessionWorkDir } = await svc.createSession(workDir)
        await svc.appendSessionMetadata(sessionId, {
          workDir: sessionWorkDir,
          runtimeProviderId: options.runtimeProviderId,
          runtimeModelId: options.responseModel,
        })
        const found = await svc.findSessionFile(sessionId)
        expect(found).not.toBeNull()
        await fs.appendFile(found!.filePath, JSON.stringify({
          type: 'assistant',
          uuid: crypto.randomUUID(),
          timestamp: '2026-10-13T12:00:00.000Z',
          cwd: sessionWorkDir,
          version: '999.0.0-test',
          message: {
            role: 'assistant',
            model: options.responseModel,
            content: [{ type: 'text', text: 'hello' }],
            usage: { input_tokens: options.inputTokens, output_tokens: 20 },
          },
        }) + '\n')

        return await svc.getTranscriptContextEstimate(sessionId)
      } finally {
        if (previousConfigDir === undefined) delete process.env.CLAUDE_CONFIG_DIR
        else process.env.CLAUDE_CONFIG_DIR = previousConfigDir
        if (previousNodeEnv === undefined) delete process.env.NODE_ENV
        else process.env.NODE_ENV = previousNodeEnv
        if (previousModelContextWindows === undefined) delete process.env.CLAUDE_CODE_MODEL_CONTEXT_WINDOWS
        else process.env.CLAUDE_CODE_MODEL_CONTEXT_WINDOWS = previousModelContextWindows
        await fs.rm(tmpConfigDir, { recursive: true, force: true })
        await fs.rm(workDir, { recursive: true, force: true })
      }
    }

    const deepseekModels = {
      main: 'deepseek-v4-flash-vision-exp',
      haiku: 'deepseek-v4-flash',
      sonnet: 'deepseek-v4-flash-vision-exp',
      opus: 'deepseek-v4-pro',
    }
    const deepseekWindows = {
      'deepseek-v4-flash-vision-exp': 1_048_576,
      'deepseek-v4-flash': 1_048_576,
      'deepseek-v4-pro': 1_048_576,
    }

    it('uses the active provider when the recorded provider id no longer exists', async () => {
      const estimate = await estimateWindow({
        responseModel: 'deepseek-v4-flash-vision-exp',
        runtimeProviderId: 'deleted-provider-id',
        providerModels: deepseekModels,
        modelContextWindows: deepseekWindows,
        inputTokens: 418_457,
      })

      expect(estimate?.rawMaxTokens).toBe(1_048_576)
      // Not clamped to a 200K guess: the real prompt size is preserved.
      expect(estimate?.totalTokens).toBeGreaterThan(400_000)
      expect(estimate?.percentage).toBeLessThan(100)
    })

    it('infers the saved provider window for a non-Claude model recorded without a provider', async () => {
      const estimate = await estimateWindow({
        responseModel: 'deepseek-v4-flash-vision-exp',
        runtimeProviderId: null,
        providerModels: deepseekModels,
        modelContextWindows: deepseekWindows,
        inputTokens: 418_457,
      })

      expect(estimate?.rawMaxTokens).toBe(1_048_576)
      expect(estimate?.totalTokens).toBeGreaterThan(400_000)
    })

    it('keeps the built-in window for a Claude model recorded as Claude Official', async () => {
      const estimate = await estimateWindow({
        responseModel: 'claude-sonnet-4-6',
        runtimeProviderId: null,
        providerModels: {
          main: 'claude-sonnet-4-6',
          haiku: 'claude-sonnet-4-6',
          sonnet: 'claude-sonnet-4-6',
          opus: 'claude-sonnet-4-6',
        },
        modelContextWindows: { 'claude-sonnet-4-6': 1_000_000 },
        inputTokens: 1_000,
      })

      expect(estimate?.rawMaxTokens).toBe(200_000)
    })

    it('keeps the catalog window for an OpenAI model another provider configures differently', async () => {
      const estimate = await estimateWindow({
        responseModel: 'gpt-5.6-terra',
        runtimeProviderId: null,
        providerModels: {
          main: 'gpt-5.6-terra',
          haiku: 'gpt-5.6-terra',
          sonnet: 'gpt-5.6-terra',
          opus: 'gpt-5.6-terra',
        },
        modelContextWindows: { 'gpt-5.6-terra': 64_000 },
        inputTokens: 1_000,
      })

      expect(estimate?.rawMaxTokens).not.toBe(64_000)
      expect(estimate?.rawMaxTokens).toBeGreaterThan(200_000)
    })
  })

  it('should not report transcript context as full for low-trust media usage spikes', async () => {
    const previousConfigDir = process.env.CLAUDE_CONFIG_DIR
    const previousNodeEnv = process.env.NODE_ENV
    const previousUseBedrock = process.env.CLAUDE_CODE_USE_BEDROCK
    const tmpConfigDir = await fs.mkdtemp(path.join(os.tmpdir(), 'claude-transcript-media-'))
    const workDir = await fs.mkdtemp(path.join(os.tmpdir(), 'claude-workdir-media-'))
    process.env.CLAUDE_CONFIG_DIR = tmpConfigDir
    process.env.NODE_ENV = 'development'
    process.env.CLAUDE_CODE_USE_BEDROCK = '1'

    try {
      const svc = new SessionService()
      const { sessionId } = await svc.createSession(workDir)
      const found = await svc.findSessionFile(sessionId)
      expect(found).not.toBeNull()

      await fs.appendFile(found!.filePath, JSON.stringify({
        type: 'user',
        uuid: crypto.randomUUID(),
        timestamp: '2026-04-27T12:00:00.000Z',
        cwd: workDir,
        message: {
          role: 'user',
          content: [{
            type: 'image',
            source: {
              type: 'base64',
              media_type: 'image/png',
              data: 'a'.repeat(1024),
            },
          }],
        },
      }) + '\n')
      await fs.appendFile(found!.filePath, JSON.stringify({
        type: 'assistant',
        uuid: crypto.randomUUID(),
        timestamp: '2026-04-27T12:00:01.000Z',
        cwd: workDir,
        version: '999.0.0-test',
        message: {
          role: 'assistant',
          model: 'claude-sonnet-4-6',
          content: [{ type: 'text', text: 'ok' }],
          usage: {
            input_tokens: 1_000_000,
            output_tokens: 10,
          },
        },
      }) + '\n')

      const contextEstimate = await svc.getTranscriptContextEstimate(sessionId)

      expect(contextEstimate?.rawMaxTokens).toBe(200_000)
      expect(contextEstimate?.totalTokens).toBeLessThan(200_000)
      expect(contextEstimate?.percentage).toBeLessThan(100)
      expect(contextEstimate?.categories[0]?.name).toBe('Estimated context')
    } finally {
      if (previousConfigDir === undefined) {
        delete process.env.CLAUDE_CONFIG_DIR
      } else {
        process.env.CLAUDE_CONFIG_DIR = previousConfigDir
      }
      if (previousNodeEnv === undefined) {
        delete process.env.NODE_ENV
      } else {
        process.env.NODE_ENV = previousNodeEnv
      }
      if (previousUseBedrock === undefined) {
        delete process.env.CLAUDE_CODE_USE_BEDROCK
      } else {
        process.env.CLAUDE_CODE_USE_BEDROCK = previousUseBedrock
      }
      await fs.rm(tmpConfigDir, { recursive: true, force: true })
      await fs.rm(workDir, { recursive: true, force: true })
    }
  })
})

// ============================================================================
// WebSocket integration tests (with mock CLI using the SDK websocket protocol)
// ============================================================================

describe('WebSocket Chat Integration', () => {
  let server: ReturnType<typeof Bun.serve>
  let baseUrl: string
  let wsUrl: string
  let tmpDir: string

  function git(cwd: string, ...args: string[]): string {
    return execFileSync('git', args, {
      cwd,
      encoding: 'utf8',
    })
  }

  async function createCleanGitRepo(): Promise<string> {
    const workDir = path.join(
      tmpDir,
      `repo-${Date.now()}-${Math.random().toString(36).slice(2)}`,
    )

    await fs.mkdir(workDir, { recursive: true })
    git(workDir, 'init')
    git(workDir, 'config', 'user.email', 'conversations@example.com')
    git(workDir, 'config', 'user.name', 'Conversations Test')
    git(workDir, 'checkout', '-b', 'main')
    await fs.writeFile(path.join(workDir, 'README.md'), 'main\n')
    git(workDir, 'add', 'README.md')
    git(workDir, 'commit', '-m', 'initial')
    git(workDir, 'checkout', '-b', 'feature/rail')
    await fs.writeFile(path.join(workDir, 'feature.txt'), 'feature\n')
    git(workDir, 'add', 'feature.txt')
    git(workDir, 'commit', '-m', 'feature')
    git(workDir, 'checkout', 'main')

    return workDir
  }

  async function withMockInitMode<T>(
    mode: string | undefined,
    callback: () => Promise<T>,
  ): Promise<T> {
    const previousMode = process.env.MOCK_SDK_INIT_MODE

    if (mode) {
      process.env.MOCK_SDK_INIT_MODE = mode
    } else {
      delete process.env.MOCK_SDK_INIT_MODE
    }

    try {
      return await callback()
    } finally {
      if (previousMode === undefined) {
        delete process.env.MOCK_SDK_INIT_MODE
      } else {
        process.env.MOCK_SDK_INIT_MODE = previousMode
      }
    }
  }

  async function withMockStreamDelay<T>(
    delayMs: number | undefined,
    callback: () => Promise<T>,
  ): Promise<T> {
    const previousDelay = process.env.MOCK_SDK_STREAM_DELAY_MS

    if (delayMs && delayMs > 0) {
      process.env.MOCK_SDK_STREAM_DELAY_MS = String(delayMs)
    } else {
      delete process.env.MOCK_SDK_STREAM_DELAY_MS
    }

    try {
      return await callback()
    } finally {
      if (previousDelay === undefined) {
        delete process.env.MOCK_SDK_STREAM_DELAY_MS
      } else {
        process.env.MOCK_SDK_STREAM_DELAY_MS = previousDelay
      }
    }
  }

  async function withMockPermissionModeBehavior<T>(
    behavior: 'confirm' | 'reject' | 'acknowledge' | 'status-before-reject' | 'unavailable',
    callback: () => Promise<T>,
  ): Promise<T> {
    const previousBehavior = process.env.MOCK_SDK_PERMISSION_MODE_BEHAVIOR
    process.env.MOCK_SDK_PERMISSION_MODE_BEHAVIOR = behavior
    resetTerminalShellEnvironmentCacheForTests()

    try {
      return await callback()
    } finally {
      if (previousBehavior === undefined) {
        delete process.env.MOCK_SDK_PERMISSION_MODE_BEHAVIOR
      } else {
        process.env.MOCK_SDK_PERMISSION_MODE_BEHAVIOR = previousBehavior
      }
      resetTerminalShellEnvironmentCacheForTests()
    }
  }

  async function withMockMcpStatusDelay<T>(
    delayMs: number | undefined,
    callback: () => Promise<T>,
  ): Promise<T> {
    const previousDelay = process.env.MOCK_SDK_MCP_STATUS_DELAY_MS

    if (delayMs && delayMs > 0) {
      process.env.MOCK_SDK_MCP_STATUS_DELAY_MS = String(delayMs)
    } else {
      delete process.env.MOCK_SDK_MCP_STATUS_DELAY_MS
    }

    try {
      return await callback()
    } finally {
      if (previousDelay === undefined) {
        delete process.env.MOCK_SDK_MCP_STATUS_DELAY_MS
      } else {
        process.env.MOCK_SDK_MCP_STATUS_DELAY_MS = previousDelay
      }
    }
  }

  async function withMockExitAfterFirstUser<T>(
    delayMs: number | undefined,
    callback: () => Promise<T>,
  ): Promise<T> {
    const previousDelay = process.env.MOCK_SDK_EXIT_AFTER_FIRST_USER_MS

    if (delayMs && delayMs > 0) {
      process.env.MOCK_SDK_EXIT_AFTER_FIRST_USER_MS = String(delayMs)
    } else {
      delete process.env.MOCK_SDK_EXIT_AFTER_FIRST_USER_MS
    }

    try {
      return await callback()
    } finally {
      if (previousDelay === undefined) {
        delete process.env.MOCK_SDK_EXIT_AFTER_FIRST_USER_MS
      } else {
        process.env.MOCK_SDK_EXIT_AFTER_FIRST_USER_MS = previousDelay
      }
    }
  }

  async function runTurn(sessionId: string, content: string, allowError = false): Promise<any[]> {
    const messages: any[] = []
    const ws = new WebSocket(`${wsUrl}/ws/${sessionId}`)

    await new Promise<void>((resolve, reject) => {
      const timeout = setTimeout(() => {
        ws.close()
        reject(new Error(`Timed out waiting for completion for session ${sessionId}`))
      }, 30000)

      ws.onmessage = (e) => {
        const msg = JSON.parse(e.data as string)
        messages.push(msg)
        if (msg.type === 'connected') {
          ws.send(JSON.stringify({ type: 'user_message', content }))
        }
        if (msg.type === 'error') {
          clearTimeout(timeout)
          ws.close()
          if (allowError) {
            resolve()
          } else {
            reject(new Error(msg.message))
          }
        }
        if (msg.type === 'message_complete') {
          clearTimeout(timeout)
          ws.close()
          resolve()
        }
      }

      ws.onerror = () => {
        clearTimeout(timeout)
        ws.close()
        reject(new Error(`WebSocket error for session ${sessionId}`))
      }
    })

    return messages
  }

  async function runTurnUntilComplete(sessionId: string, content: string, onMessage?: (message: any) => void): Promise<any[]> {
    const messages: any[] = []
    const ws = new WebSocket(`${wsUrl}/ws/${sessionId}`)

    await new Promise<void>((resolve, reject) => {
      const timeout = setTimeout(() => {
        ws.close()
        reject(new Error(`Timed out waiting for terminal event for session ${sessionId}`))
      }, 10000)

      ws.onmessage = (e) => {
        const msg = JSON.parse(e.data as string)
        messages.push(msg)
        onMessage?.(msg)
        if (msg.type === 'connected') {
          ws.send(JSON.stringify({ type: 'user_message', content }))
        }
        if (msg.type === 'message_complete') {
          clearTimeout(timeout)
          ws.close()
          resolve()
        }
      }

      ws.onerror = () => {
        clearTimeout(timeout)
        ws.close()
        reject(new Error(`WebSocket error for session ${sessionId}`))
      }
    })

    return messages
  }

  async function waitUntil(
    predicate: () => boolean | Promise<boolean>,
    label: string,
    timeoutMs = 8000,
  ): Promise<void> {
    const startedAt = Date.now()
    while (Date.now() - startedAt < timeoutMs) {
      if (await predicate()) return
      await new Promise((resolve) => setTimeout(resolve, 50))
    }
    throw new Error(`Timed out waiting for ${label}`)
  }
  const originalCliPath = process.env.CLAUDE_CLI_PATH
  const originalConfigDir = process.env.CLAUDE_CONFIG_DIR

  beforeAll(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'claude-conv-'))
    process.env.CLAUDE_CONFIG_DIR = tmpDir
    process.env.CLAUDE_CLI_PATH = fileURLToPath(
      new URL('./fixtures/mock-sdk-cli.ts', import.meta.url)
    )
    await fs.mkdir(path.join(tmpDir, 'projects'), { recursive: true })

    const { startServer } = await import('../index.js')
    server = startServer(0, '127.0.0.1')
    baseUrl = `http://127.0.0.1:${server.port}`
    wsUrl = `ws://127.0.0.1:${server.port}`
  })

  afterEach(async () => {
    await conversationService.stopAllSessionsAndWait(1_000)
  })

  afterAll(async () => {
    server?.stop(true)
    const { stopServerRuntimeForShutdown } = await import('../index.js')
    await stopServerRuntimeForShutdown()
    if (tmpDir) {
      await rmWithRetry(tmpDir)
    }
    if (originalCliPath) {
      process.env.CLAUDE_CLI_PATH = originalCliPath
    } else {
      delete process.env.CLAUDE_CLI_PATH
    }
    if (originalConfigDir === undefined) {
      delete process.env.CLAUDE_CONFIG_DIR
    } else {
      process.env.CLAUDE_CONFIG_DIR = originalConfigDir
    }
  })

  it('should connect and receive connected event', async () => {
    const messages: any[] = []
    const ws = new WebSocket(`${wsUrl}/ws/chat-test-1`)

    await new Promise<void>((resolve) => {
      ws.onmessage = (e) => {
        messages.push(JSON.parse(e.data as string))
        if (messages.length >= 1) {
          ws.close()
          resolve()
        }
      }
      ws.onerror = () => {
        ws.close()
        resolve()
      }
      setTimeout(() => {
        ws.close()
        resolve()
      }, 3000)
    })

    expect(messages[0].type).toBe('connected')
    expect(messages[0].sessionId).toBe('chat-test-1')
  })

  it('should handle stop_generation and return idle status', async () => {
    const messages: any[] = []
    const ws = new WebSocket(`${wsUrl}/ws/chat-test-2`)

    await new Promise<void>((resolve) => {
      ws.onmessage = (e) => {
        const msg = JSON.parse(e.data as string)
        messages.push(msg)
        if (msg.type === 'connected') {
          ws.send(JSON.stringify({ type: 'stop_generation' }))
        }
        if (msg.type === 'status' && msg.state === 'idle') {
          ws.close()
          resolve()
        }
      }
      ws.onerror = () => {
        ws.close()
        resolve()
      }
      setTimeout(() => {
        ws.close()
        resolve()
      }, 3000)
    })

    expect(messages.some((m) => m.type === 'status' && m.state === 'idle')).toBe(true)
  })

  it('preserves delayed initial and guide replays without resubmitting user input (#1360)', async () => {
    const createRes = await fetch(`${baseUrl}/api/sessions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ workDir: tmpDir }),
    })
    expect(createRes.status).toBe(201)
    const { sessionId } = await createRes.json() as { sessionId: string }
    const initial = 'MOCK_GUIDE_REPLAY original request'
    const guide = 'Keep the answer concise'
    const messages: any[] = []
    const ws = new WebSocket(`${wsUrl}/ws/${sessionId}`)
    let guideSent = false
    await new Promise<void>((resolve, reject) => {
      const finish = (error?: Error) => {
        clearTimeout(timeout)
        ws.close()
        error ? reject(error) : resolve()
      }
      const timeout = setTimeout(() => finish(new Error('Timed out waiting for delayed guide replay')), 10000)
      ws.onerror = () => finish(new Error('Guide replay WebSocket failed'))
      ws.onmessage = (event) => {
        const message = JSON.parse(event.data as string)
        messages.push(message)
        if (message.type === 'connected') ws.send(JSON.stringify({ type: 'user_message', content: initial }))
        if (message.type === 'thinking' && !guideSent) {
          guideSent = true
          ws.send(JSON.stringify({ type: 'user_message', content: guide }))
        }
        if (message.type === 'error') finish(new Error(message.message))
        if (message.type === 'message_complete') finish()
      }
    })
    expect(guideSent).toBe(true)
    expect(messages.filter(message => message.type === 'user_message_replay').map(message => message.content))
      .toEqual([initial, guide])
    expect(messages.findIndex(message => message.type === 'thinking'))
      .toBeLessThan(messages.findIndex(message => message.type === 'user_message_replay'))
    const reply = `GUIDE_REPLAY_RECEIVED ${JSON.stringify([initial, guide])}`
    expect(messages.filter(message => message.type === 'content_delta').map(message => message.text).join(''))
      .toBe(reply)
    const transcript = await sessionService.findSessionFile(sessionId)
    expect(transcript).toBeTruthy()
    const entries = (await fs.readFile(transcript!.filePath, 'utf8')).trim().split('\n').map(line => JSON.parse(line))
    const userEntries = entries.filter(entry => entry.type === 'user')
    expect(userEntries.map(entry => entry.message.content.filter((block: any) => block.type === 'text').map((block: any) => block.text).join(' ')))
      .toEqual([initial, guide])
    expect(entries.filter(entry => entry.type === 'assistant').map(entry => entry.message.content[0].text))
      .toEqual([reply])
  }, 15000)

  it('should send user_message and receive streamed SDK response', async () => {
    const messages: any[] = []
    const ws = new WebSocket(`${wsUrl}/ws/chat-test-3`)

    await new Promise<void>((resolve) => {
      ws.onmessage = (e) => {
        const msg = JSON.parse(e.data as string)
        messages.push(msg)
        if (msg.type === 'connected') {
          ws.send(
            JSON.stringify({ type: 'user_message', content: 'Hello from test' })
          )
        }
        // Wait until we receive completion after the streamed response
        if (
          msg.type === 'message_complete' &&
          messages.some((entry) => entry.type === 'thinking')
        ) {
          ws.close()
          resolve()
        }
      }
      ws.onerror = () => {
        ws.close()
        resolve()
      }
      setTimeout(() => {
        ws.close()
        resolve()
      }, 5000)
    })

    const types = messages.map((m) => m.type)
    expect(types).toContain('connected')
    expect(types).toContain('status')
    // Mock SDK flow produces text streaming, thinking, and completion events.
    expect(types).toContain('content_start')
    expect(types).toContain('content_delta')
    expect(types).toContain('thinking')
    expect(types).toContain('message_complete')

    // Verify thinking was first status
    const statusMsgs = messages.filter((m) => m.type === 'status')
    expect(statusMsgs[0].state).toBe('thinking')
  })

  it('emits a worktree startup status before launching a repository session', async () => {
    const repoDir = await createCleanGitRepo()
    const { sessionId } = await sessionService.createSession(repoDir, {
      branch: 'feature/rail',
      worktree: true,
    })

    const messages = await runTurn(sessionId, 'Hello from repository launch test')
    const statusVerbs = messages
      .filter((msg) => msg.type === 'status')
      .map((msg) => msg.verb)

    expect(statusVerbs).toContain('Creating worktree')
  })

  it('starts the mock SDK on a newly created same-HEAD branch', async () => {
    const repoDir = await createCleanGitRepo()
    const created = await createRepositoryBranch(repoDir, {
      name: 'qa/launch-picker',
      from: 'main',
    })
    await fs.writeFile(path.join(repoDir, 'README.md'), 'main\nlocal change\n')
    const { sessionId } = await sessionService.createSession(repoDir, {
      branch: created.branch,
      worktree: false,
    })

    expect(git(repoDir, 'branch', '--show-current')).toBe('main\n')
    await runTurn(sessionId, 'Report the current branch')

    expect(git(repoDir, 'branch', '--show-current')).toBe('qa/launch-picker\n')
    expect(await fs.readFile(path.join(repoDir, 'README.md'), 'utf8'))
      .toBe('main\nlocal change\n')
  })

  it('does not emit worktree startup status for an already materialized worktree session', async () => {
    const repoDir = await createCleanGitRepo()
    const { sessionId } = await sessionService.createSession(repoDir, {
      branch: 'feature/rail',
      worktree: true,
    })

    const launchInfo = await sessionService.getSessionLaunchInfo(sessionId)
    const worktreePath = launchInfo?.repository?.worktreePath
    expect(worktreePath).toBeTruthy()
    await fs.mkdir(worktreePath!, { recursive: true })
    await sessionService.appendSessionMetadata(sessionId, {
      workDir: worktreePath!,
      repository: launchInfo!.repository,
    })
    await sessionService.deletePlaceholderSessionFiles(sessionId, worktreePath!)

    const messages = await runTurn(sessionId, 'Continue in the existing worktree')
    const statusVerbs = messages
      .filter((msg) => msg.type === 'status')
      .map((msg) => msg.verb)

    expect(statusVerbs).toContain('Thinking')
    expect(statusVerbs).not.toContain('Creating worktree')
  })

  it('keeps the default startup status for current-worktree repository sessions', async () => {
    const repoDir = await createCleanGitRepo()
    const { sessionId } = await sessionService.createSession(repoDir, {
      branch: 'main',
      worktree: false,
    })

    const messages = await runTurn(sessionId, 'Hello from current worktree launch test')
    const statusVerbs = messages
      .filter((msg) => msg.type === 'status')
      .map((msg) => msg.verb)

    expect(statusVerbs).toContain('Thinking')
    expect(statusVerbs).not.toContain('Creating worktree')
  })

  it('launches in place when a current-branch session enters a rebase conflict before its first turn', async () => {
    const repoDir = await createCleanGitRepo()
    // Create diverging edits on `upstream` and `main` so `git rebase upstream` stops in a conflict.
    git(repoDir, 'checkout', '-b', 'upstream')
    await fs.writeFile(path.join(repoDir, 'README.md'), 'upstream change\n')
    git(repoDir, 'add', 'README.md')
    git(repoDir, 'commit', '-m', 'upstream edit')
    git(repoDir, 'checkout', 'main')
    await fs.writeFile(path.join(repoDir, 'README.md'), 'local main change\n')
    git(repoDir, 'add', 'README.md')
    git(repoDir, 'commit', '-m', 'local edit')

    // Session materialized while on `main` (e.g. opening the docked terminal on a new draft).
    const { sessionId } = await sessionService.createSession(repoDir, {
      branch: 'main',
      worktree: false,
    })

    // User runs a conflicting rebase in the terminal before sending the first chat message.
    expect(() => git(repoDir, 'rebase', 'upstream')).toThrow()
    expect(git(repoDir, 'branch', '--show-current')).toBe('')

    const messages = await runTurn(sessionId, 'Help me resolve this rebase conflict')
    const types = messages.map((msg) => msg.type)
    expect(types).not.toContain('error')
    expect(types).toContain('message_complete')
    // Must not abort or leave the in-progress rebase state.
    expect(git(repoDir, 'branch', '--show-current')).toBe('')
  })

  it('does not revert a checkout switched in a terminal before the first turn of a current-branch session', async () => {
    const repoDir = await createCleanGitRepo()
    const { sessionId } = await sessionService.createSession(repoDir, {
      branch: 'main',
      worktree: false,
    })

    git(repoDir, 'switch', 'feature/rail')
    expect(git(repoDir, 'branch', '--show-current')).toBe('feature/rail\n')

    const messages = await runTurn(sessionId, 'Work on the switched branch')
    expect(messages.map((msg) => msg.type)).toContain('message_complete')
    expect(git(repoDir, 'branch', '--show-current')).toBe('feature/rail\n')
  })

  it('emits the derived session title before the first response completes', async () => {
    const sessionId = `title-fast-${crypto.randomUUID()}`
    const messages: any[] = []
    const ws = new WebSocket(`${wsUrl}/ws/${sessionId}`)

    await new Promise<void>((resolve, reject) => {
      const timeout = setTimeout(() => {
        ws.close()
        reject(new Error('Timed out waiting for derived session title'))
      }, 5000)

      ws.onmessage = (event) => {
        const msg = JSON.parse(event.data as string)
        messages.push(msg)
        if (msg.type === 'connected') {
          ws.send(JSON.stringify({
            type: 'user_message',
            content: '开始优化UI',
          }))
          return
        }
        if (msg.type === 'message_complete') {
          clearTimeout(timeout)
          ws.close()
          resolve()
        }
      }
      ws.onerror = () => {
        clearTimeout(timeout)
        reject(new Error(`WebSocket error for title session ${sessionId}`))
      }
    })

    const titleIndex = messages.findIndex((msg) => msg.type === 'session_title_updated')
    const completionIndex = messages.findIndex((msg) => msg.type === 'message_complete')
    expect(titleIndex).toBeGreaterThan(-1)
    expect(completionIndex).toBeGreaterThan(-1)
    expect(messages[titleIndex].title).toBe('开始优化UI')
    expect(titleIndex).toBeLessThan(completionIndex)
  })

  it('refreshes the first-turn AI title from the completed assistant transcript', async () => {
    const providerConfigPath = path.join(tmpDir, 'cc-haha', 'providers.json')
    const originalProviderConfig = await fs.readFile(providerConfigPath, 'utf-8').catch(() => null)
    const upstreamInputs: string[] = []
    const titleModelServer = Bun.serve({
      hostname: '127.0.0.1',
      port: 0,
      async fetch(req) {
        const body = await req.json() as {
          messages?: Array<{ content?: unknown }>
        }
        const input = String(body.messages?.[0]?.content ?? '')
        upstreamInputs.push(input)
        const title = input.includes('Echo: 看一下这个搜索结果')
          ? 'Google 搜索企查查结果'
          : 'Premature user title'
        return Response.json({
          content: [{ type: 'text', text: JSON.stringify({ title }) }],
        })
      },
    })

    try {
      await fs.mkdir(path.dirname(providerConfigPath), { recursive: true })
      await fs.writeFile(
        providerConfigPath,
        JSON.stringify({
          activeId: 'title-transcript-provider',
          providers: [
            {
              id: 'title-transcript-provider',
              presetId: 'minimax',
              name: 'Title Transcript Provider',
              apiKey: 'test-key',
              baseUrl: `http://127.0.0.1:${titleModelServer.port}/anthropic`,
              apiFormat: 'anthropic',
              models: {
                main: 'minimax-main',
                haiku: 'minimax-haiku',
                sonnet: 'minimax-main',
                opus: 'minimax-main',
              },
            },
          ],
        }, null, 2),
        'utf-8',
      )

      const sessionId = `title-transcript-${crypto.randomUUID()}`
      const messages: any[] = []
      const ws = new WebSocket(`${wsUrl}/ws/${sessionId}`)

      await new Promise<void>((resolve, reject) => {
        const timeout = setTimeout(() => {
          ws.close()
          reject(new Error('Timed out waiting for transcript-backed session title'))
        }, 8000)

        ws.onmessage = (event) => {
          const msg = JSON.parse(event.data as string)
          messages.push(msg)
          if (msg.type === 'connected') {
            ws.send(JSON.stringify({
              type: 'user_message',
              content: '看一下这个搜索结果，请一条一条给我列出来',
            }))
            return
          }
          if (msg.type === 'session_title_updated' && msg.title === 'Google 搜索企查查结果') {
            clearTimeout(timeout)
            ws.close()
            resolve()
          }
          if (msg.type === 'error') {
            clearTimeout(timeout)
            ws.close()
            reject(new Error(msg.message))
          }
        }
        ws.onerror = () => {
          clearTimeout(timeout)
          reject(new Error(`WebSocket error for title transcript session ${sessionId}`))
        }
      })

      const titleMessages = messages.filter((msg) => msg.type === 'session_title_updated')
      expect(titleMessages[0]?.title).toBe('看一下这个搜索结果，请一条一条给我列出来')
      expect(titleMessages.map((msg) => msg.title)).toContain('Google 搜索企查查结果')
      expect(upstreamInputs.some((input) => input.includes('Echo: 看一下这个搜索结果'))).toBe(true)
      expect(upstreamInputs.some((input) => input.includes('Return the title in Chinese.'))).toBe(true)
    } finally {
      titleModelServer.stop(true)
      if (originalProviderConfig === null) {
        await fs.rm(providerConfigPath, { force: true })
      } else {
        await fs.writeFile(providerConfigPath, originalProviderConfig, 'utf-8')
      }
    }
  }, 10000)

  it('uses the /goal objective for the derived session title', async () => {
    const sessionId = `title-goal-${crypto.randomUUID()}`
    const messages: any[] = []
    const ws = new WebSocket(`${wsUrl}/ws/${sessionId}`)

    await new Promise<void>((resolve, reject) => {
      const timeout = setTimeout(() => {
        ws.close()
        reject(new Error('Timed out waiting for goal title'))
      }, 5000)

      ws.onmessage = (event) => {
        const msg = JSON.parse(event.data as string)
        messages.push(msg)
        if (msg.type === 'connected') {
          ws.send(JSON.stringify({
            type: 'user_message',
            content: '/goal ship the desktop goal card',
          }))
          return
        }
        if (msg.type === 'session_title_updated') {
          clearTimeout(timeout)
          ws.close()
          resolve()
        }
      }
      ws.onerror = () => {
        clearTimeout(timeout)
        reject(new Error(`WebSocket error for goal title session ${sessionId}`))
      }
    })

    const title = messages.find((msg) => msg.type === 'session_title_updated')?.title
    expect(title).toBe('ship the desktop goal card')
  })

  it('should start desktop sessions with disabled thinking when configured', async () => {
    const sessionId = `chat-thinking-disabled-${crypto.randomUUID()}`
    const originalStartSession = conversationService.startSession.bind(conversationService)
    const startOptions: Array<{ thinking?: string; model?: string }> = []

    conversationService.startSession = (async function patchedStartSession(
      sid: string,
      workDir: string,
      sdkUrl: string,
      options?: { permissionMode?: string; model?: string; effort?: string; thinking?: 'enabled' | 'adaptive' | 'disabled'; providerId?: string | null },
    ) {
      if (sid === sessionId) {
        startOptions.push({ thinking: options?.thinking, model: options?.model })
      }
      return originalStartSession(sid, workDir, sdkUrl, options)
    }) as typeof conversationService.startSession

    try {
      await fs.writeFile(
        path.join(tmpDir, 'settings.json'),
        JSON.stringify({ alwaysThinkingEnabled: false }, null, 2),
        'utf-8',
      )

      const messages = await runTurn(sessionId, 'Hello without thinking')

      expect(messages.some((m) => m.type === 'message_complete')).toBe(true)
      expect(startOptions).toEqual([{ thinking: 'disabled', model: undefined }])
    } finally {
      conversationService.startSession = originalStartSession as typeof conversationService.startSession
      conversationService.stopSession(sessionId)
      await fs.writeFile(path.join(tmpDir, 'settings.json'), '{}\n', 'utf-8')
    }
  })

  it('should let the global Thinking setting control DeepSeek desktop sessions', async () => {
    const providerService = new ProviderService()
    const provider = await providerService.addProvider({
      presetId: 'deepseek',
      name: 'DeepSeek Thinking Toggle',
      apiKey: 'key-deepseek-toggle',
      baseUrl: 'https://api.deepseek.com/anthropic',
      apiFormat: 'anthropic',
      models: {
        main: 'deepseek-v4-pro',
        haiku: 'deepseek-v4-flash',
        sonnet: 'deepseek-v4-pro',
        opus: 'deepseek-v4-pro',
      },
    })
    await providerService.activateProvider(provider.id)

    const originalStartSession = conversationService.startSession.bind(conversationService)
    const startOptions: Array<{
      sessionId: string
      thinking?: string
      providerId?: string | null
    }> = []
    const sessionIds: string[] = []

    conversationService.startSession = (async function patchedStartSession(
      sid: string,
      workDir: string,
      sdkUrl: string,
      options?: { permissionMode?: string; model?: string; effort?: string; thinking?: 'enabled' | 'adaptive' | 'disabled'; providerId?: string | null },
    ) {
      if (sessionIds.includes(sid)) {
        startOptions.push({
          sessionId: sid,
          thinking: options?.thinking,
          providerId: options?.providerId,
        })
      }
      return originalStartSession(sid, workDir, sdkUrl, options)
    }) as typeof conversationService.startSession

    try {
      const disabledSessionId = `ds-think-off-${crypto.randomUUID()}`
      sessionIds.push(disabledSessionId)
      await fs.writeFile(
        path.join(tmpDir, 'settings.json'),
        JSON.stringify({ alwaysThinkingEnabled: false }, null, 2),
        'utf-8',
      )
      const disabledMessages = await runTurn(disabledSessionId, 'DeepSeek with global thinking off')
      expect(disabledMessages.some((m) => m.type === 'message_complete')).toBe(true)

      const enabledSessionId = `ds-think-on-${crypto.randomUUID()}`
      sessionIds.push(enabledSessionId)
      await fs.writeFile(
        path.join(tmpDir, 'settings.json'),
        JSON.stringify({ alwaysThinkingEnabled: true }, null, 2),
        'utf-8',
      )
      const enabledMessages = await runTurn(enabledSessionId, 'DeepSeek with global thinking on')
      expect(enabledMessages.some((m) => m.type === 'message_complete')).toBe(true)

      expect(startOptions).toEqual([
        {
          sessionId: disabledSessionId,
          thinking: 'disabled',
          providerId: provider.id,
        },
        {
          sessionId: enabledSessionId,
          thinking: undefined,
          providerId: provider.id,
        },
      ])
    } finally {
      conversationService.startSession = originalStartSession as typeof conversationService.startSession
      for (const sessionId of sessionIds) {
        conversationService.stopSession(sessionId)
      }
      await providerService.activateOfficial()
      await providerService.deleteProvider(provider.id)
      await fs.writeFile(path.join(tmpDir, 'settings.json'), '{}\n', 'utf-8')
    }
  }, 20_000)

  it('should continue chat when SDK init arrives only after the first user turn', async () => {
    const messages = await withMockInitMode('on_first_user', () =>
      runTurn('chat-test-lazy-init', 'Hello after lazy init'),
    )

    expect(messages.some((m) => m.type === 'message_complete')).toBe(true)
    expect(messages.some((m) => m.type === 'error')).toBe(false)
    expect(
      messages.some(
        (m) => m.type === 'system_notification' && m.subtype === 'init',
      ),
    ).toBe(true)
  })

  it('should display CLI /cost local command output', async () => {
    const messages = await runTurn(`chat-cost-${crypto.randomUUID()}`, '/cost')

    expect(messages.some((m) => m.type === 'error')).toBe(false)
    expect(
      messages.some(
        (m) =>
          m.type === 'content_delta' &&
          typeof m.text === 'string' &&
          m.text.includes('Total cost: $0.0000'),
      ),
    ).toBe(true)
    expect(messages.some((m) => m.type === 'message_complete')).toBe(true)
  })

  it('should display CLI /context local command output', async () => {
    const messages = await runTurn(`chat-context-${crypto.randomUUID()}`, '/context')

    expect(messages.some((m) => m.type === 'error')).toBe(false)
    expect(
      messages.some(
        (m) =>
          m.type === 'content_delta' &&
          typeof m.text === 'string' &&
          m.text.includes('## Context Usage'),
      ),
    ).toBe(true)
    expect(messages.some((m) => m.type === 'message_complete')).toBe(true)
  })

  it('should expose structured session inspection data from the active CLI', async () => {
    const sessionId = `chat-inspection-${crypto.randomUUID()}`
    await runTurn(sessionId, 'hello before inspection')

    const res = await fetch(`${baseUrl}/api/sessions/${sessionId}/inspection`)
    expect(res.status).toBe(200)
    const body = await res.json() as any

    expect(body.active).toBe(true)
    expect(body.status.model).toBe('mock-opus')
    expect(body.status.slashCommandCount).toBe(1)
    expect(body.usage.costDisplay).toBe('$0.1234')
    expect(body.usage.source).toBe('current_process')
    expect(body.context.model).toBe('mock-opus')
    expect(body.context.estimateOnly).toBe(true)
    expect(body.status.mcpServers).toEqual([{ name: 'mock', status: 'connected' }])

    const basicRes = await fetch(`${baseUrl}/api/sessions/${sessionId}/inspection?includeContext=0`)
    expect(basicRes.status).toBe(200)
    const basicBody = await basicRes.json() as any
    expect(basicBody.usage.source).toBe('current_process')
    expect(basicBody.context).toBeUndefined()
  })

  it('keeps inspection status available after an oversized screenshot is recorded', async () => {
    const workDir = await fs.realpath(await fs.mkdtemp(path.join(tmpDir, 'inspection-')))
    const created = await fetch(`${baseUrl}/api/sessions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ workDir, permissionMode: 'acceptEdits' }),
    })
    expect(created.status).toBe(201)
    const { sessionId } = await created.json() as { sessionId: string }
    await runTurn(sessionId, 'hello before inspection')

    const transcript = await sessionService.findSessionFile(sessionId)
    expect(transcript).not.toBeNull()
    const image = {
      type: 'image',
      source: { type: 'base64', media_type: 'image/png', data: 'A'.repeat(HISTORY_SEMANTIC_RECORD_BYTES / 2) },
    }
    const screenshot = {
      type: 'user',
      uuid: crypto.randomUUID(),
      message: {
        role: 'user',
        content: [{
          type: 'tool_result',
          tool_use_id: 'screenshot',
          content: [image],
        }],
      },
      toolUseResult: [image],
      version: '9.9.9',
    }
    const reply = {
      type: 'assistant',
      uuid: crypto.randomUUID(),
      message: { role: 'assistant', model: 'mock-opus', usage: { input_tokens: 50_000, output_tokens: 10 } },
    }
    await fs.appendFile(transcript!.filePath, `${JSON.stringify(screenshot)}\n${JSON.stringify(reply)}\n`)

    const inspectionUrl = `${baseUrl}/api/sessions/${sessionId}/inspection`
    const readStatus = async () => {
      const snapshot = spyOn(sessionService, 'getInspectionTranscriptSnapshot')
      try {
        const response = await fetch(`${inspectionUrl}?statusOnly=1`)
        expect(response.status).toBe(200)
        expect(snapshot).not.toHaveBeenCalled()
        const body = await response.json()
        expect(body).not.toHaveProperty('usage')
        expect(body).not.toHaveProperty('contextEstimate')
        return body
      } finally {
        snapshot.mockRestore()
      }
    }
    const control = spyOn(conversationService, 'requestControl')
    try {
      expect(await readStatus()).toMatchObject({
        active: true,
        status: { sessionId, workDir, model: 'mock-opus', contextWindow: expect.any(Number), mcpServers: [{ name: 'mock', status: 'connected' }] },
      })
      expect(control.mock.calls.map(([, request]) => request.subtype)).toEqual(['mcp_status'])
    } finally {
      control.mockRestore()
    }

    const live = await fetch(`${inspectionUrl}?includeContext=0`)
    expect(live.status).toBe(200)
    const liveBody = await live.json()
    expect(liveBody).toMatchObject({
      active: true,
      status: { sessionId, workDir, model: 'mock-opus', mcpServers: [{ name: 'mock', status: 'connected' }] },
      usage: { source: 'current_process', totalInputTokens: 27_000 },
    })
    expect(liveBody.errors).toEqual({})

    const context = await fetch(`${inspectionUrl}?contextOnly=1`)
    expect(context.status).toBe(200)
    expect(await context.json()).toMatchObject({ context: { model: 'mock-opus', estimateOnly: true } })

    await conversationService.stopSessionAndWait(sessionId)
    expect(await readStatus()).toMatchObject({
      active: false,
      status: { sessionId, workDir, permissionMode: 'acceptEdits', model: 'mock-opus', version: '9.9.9' },
    })
    const stopped = await fetch(inspectionUrl)
    expect(stopped.status).toBe(200)
    const stoppedBody = await stopped.json()
    expect(stoppedBody).toMatchObject({
      active: false,
      status: { sessionId, workDir, permissionMode: 'acceptEdits' },
      errors: {
        usage: expect.stringContaining('semantic read limit'),
        context: expect.stringContaining('semantic read limit'),
      },
    })
    expect(stoppedBody).not.toHaveProperty('usage')
    expect(stoppedBody).not.toHaveProperty('contextEstimate')
  })

  it('should expose context-only inspection without waiting on mcp status', async () => {
    await withMockMcpStatusDelay(2_000, async () => {
      const sessionId = `chat-context-only-${crypto.randomUUID()}`
      await runTurn(sessionId, 'hello before context-only inspection')

      const startedAt = performance.now()
      const res = await fetch(`${baseUrl}/api/sessions/${sessionId}/inspection?includeContext=1&contextOnly=1`)
      const elapsedMs = performance.now() - startedAt
      expect(res.status).toBe(200)
      const body = await res.json() as any

      expect(body.context.model).toBe('mock-opus')
      expect(body.context.estimateOnly).toBe(true)
      expect(body.usage).toBeUndefined()
      expect(elapsedMs).toBeLessThan(1_500)
    })
  })

  it('should avoid transcript scans for active context-only inspection', async () => {
    const usageSpy = spyOn(sessionService, 'getTranscriptUsage')
    const estimateSpy = spyOn(sessionService, 'getTranscriptContextEstimate')
    try {
      const sessionId = `chat-context-only-fast-${crypto.randomUUID()}`
      await runTurn(sessionId, 'hello before fast context-only inspection')

      const res = await fetch(`${baseUrl}/api/sessions/${sessionId}/inspection?includeContext=1&contextOnly=1`)
      expect(res.status).toBe(200)
      const body = await res.json() as any

      expect(body.context.model).toBe('mock-opus')
      expect(body.contextEstimate).toBeUndefined()
      expect(body.usage).toBeUndefined()
      expect(usageSpy).not.toHaveBeenCalled()
      expect(estimateSpy).not.toHaveBeenCalled()
    } finally {
      usageSpy.mockRestore()
      estimateSpy.mockRestore()
    }
  })

  it('should return initial context for a prewarmed empty session on the first inspection request', async () => {
    await withMockInitMode('on_first_user', async () => {
      const createRes = await fetch(`${baseUrl}/api/sessions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ workDir: process.cwd() }),
      })
      expect(createRes.status).toBe(201)
      const { sessionId } = await createRes.json() as { sessionId: string }
      const sdkAttached = withResolvers<void>()
      const inspectionStarted = withResolvers<void>()
      const originalAttach = conversationService.attachSdkConnection.bind(conversationService)
      const originalRequestControl = conversationService.requestControl.bind(conversationService)
      let releaseSdkConnection: (() => void) | undefined
      const attachSpy = spyOn(conversationService, 'attachSdkConnection').mockImplementation((id, socket) => {
        if (id !== sessionId) return originalAttach(id, socket)
        // Hold the real SDK transport until the first inspection is already waiting.
        releaseSdkConnection = () => { originalAttach(id, socket) }
        sdkAttached.resolve()
        return true
      })
      const controlSpy = spyOn(conversationService, 'requestControl').mockImplementation((...args) => {
        const result = originalRequestControl(...args)
        if (args[0] === sessionId && args[1].subtype === 'get_context_usage') {
          inspectionStarted.resolve()
        }
        return result
      })
      const ws = new WebSocket(`${wsUrl}/ws/${sessionId}`)
      const inspectionAbort = new AbortController()

      try {
        await new Promise<void>((resolve, reject) => {
          const timeout = setTimeout(() => {
            ws.close()
            reject(new Error(`Timed out waiting for prewarm connection for ${sessionId}`))
          }, 5_000)

          ws.onmessage = (event) => {
            const msg = JSON.parse(event.data as string)
            if (msg.type === 'connected') {
              clearTimeout(timeout)
              ws.send(JSON.stringify({ type: 'prewarm_session' }))
              resolve()
            }
          }

          ws.onerror = () => {
            clearTimeout(timeout)
            ws.close()
            reject(new Error(`WebSocket error for prewarm context session ${sessionId}`))
          }
        })

        await sdkAttached.promise
        expect(conversationService.getSessionInitMessage(sessionId)).toBeNull()

        const startedAt = performance.now()
        const inspection = fetch(`${baseUrl}/api/sessions/${sessionId}/inspection?includeContext=1&contextOnly=1`, {
          signal: inspectionAbort.signal,
        })
        await inspectionStarted.promise
        releaseSdkConnection!()
        const res = await inspection
        const elapsedMs = performance.now() - startedAt
        expect(res.status).toBe(200)
        const body = await res.json() as any

        expect(conversationService.getSessionInitMessage(sessionId)).toBeNull()
        expect(body.context.model).toBe('mock-opus')
        expect(body.context.totalTokens).toBeGreaterThan(0)
        expect(body.context.percentage).toBe(13)
        expect(body.context.categories.some((category: any) => category.name === 'System prompt')).toBe(true)
        expect(body.errors).toEqual({})
        expect(elapsedMs).toBeLessThan(2_000)
      } finally {
        inspectionAbort.abort()
        attachSpy.mockRestore()
        controlSpy.mockRestore()
        ws.close()
        conversationService.stopSession(sessionId)
      }
    })
  }, 10_000)

  it('should complete the client turn when the CLI exits after startup', async () => {
    const messages = await withMockExitAfterFirstUser(50, () =>
      runTurnUntilComplete(`chat-late-exit-${crypto.randomUUID()}`, 'trigger late exit'),
    )

    expect(
      messages.some(
        (m) =>
          m.type === 'error' &&
          m.code === 'CLI_ERROR' &&
          typeof m.message === 'string' &&
          m.message.includes('CLI process exited unexpectedly'),
      ),
    ).toBe(true)
    expect(messages.some((m) => m.type === 'message_complete')).toBe(true)
    expect(messages.at(-1)?.type).toBe('message_complete')
  }, 15_000)

  it('should not duplicate SDK API errors with the final error result', async () => {
    const messages = await runTurnUntilComplete(
      `chat-api-error-${crypto.randomUUID()}`,
      'trigger api error',
    )

    const errors = messages.filter((m) => m.type === 'error')
    expect(errors).toHaveLength(1)
    expect(errors[0]).toMatchObject({
      code: 'invalid_request',
      message: 'Prompt is too long',
    })
    expect(messages.some((m) => m.type === 'message_complete')).toBe(true)
    expect(messages.at(-1)?.type).toBe('message_complete')
  }, 15_000)

  it('should not add a CLI exit error after a reported SDK API error', async () => {
    const sessionId = `chat-api-error-exit-${crypto.randomUUID()}`
    const messages = await runTurnUntilComplete(
      sessionId,
      'trigger api error then exit',
      (message) => {
        if (message.type === 'error' && message.code === 'invalid_request') {
          // Prove the error was reported before asking the fixture to exit.
          // Transport flushing alone does not settle the async SDK handler.
          void conversationService.requestControl(sessionId, {
            subtype: 'mock_exit_after_api_error_ack',
          }).catch(() => undefined)
        }
      },
    )

    const errors = messages.filter((m) => m.type === 'error')
    expect(errors).toHaveLength(1)
    expect(errors[0]).toMatchObject({
      code: 'invalid_request',
      message: 'Prompt is too long',
    })
    expect(messages.some((m) => m.type === 'message_complete')).toBe(true)
    expect(messages.at(-1)?.type).toBe('message_complete')
  }, 15_000)

  it('tells a caller waiting on a control request why the CLI exited', async () => {
    const sessionId = `chat-control-exit-${crypto.randomUUID()}`
    let rejection: Promise<string> | undefined
    await runTurnUntilComplete(sessionId, 'hello', (message) => {
      if (rejection || message.type === 'connected' || !conversationService.hasSession(sessionId)) return
      rejection = conversationService.requestControl(sessionId, {
        subtype: 'mock_exit_with_stderr', code: 3, stderr: 'Error: provider settings are unreadable',
      }).then(() => 'resolved', (error: Error) => error.message)
    })

    expect(rejection).toBeDefined()
    const reason = await rejection!
    expect(reason).toContain('CLI session exited before the control request completed')
    expect(reason).toContain('code 3')
    expect(reason).toContain('Error: provider settings are unreadable')
  }, 15_000)

  it('should handle permission_response without error', async () => {
    const messages: any[] = []
    const ws = new WebSocket(`${wsUrl}/ws/chat-test-4`)

    await new Promise<void>((resolve) => {
      ws.onmessage = (e) => {
        const msg = JSON.parse(e.data as string)
        messages.push(msg)
        if (msg.type === 'connected') {
          // Send a permission response (no active session, should not crash)
          ws.send(
            JSON.stringify({
              type: 'permission_response',
              requestId: 'test-req-1',
              allowed: true,
            })
          )
          // Give a moment then close
          setTimeout(() => {
            ws.close()
            resolve()
          }, 500)
        }
      }
      ws.onerror = () => {
        ws.close()
        resolve()
      }
      setTimeout(() => {
        ws.close()
        resolve()
      }, 3000)
    })

    // Should have received connected and no error
    expect(messages[0].type).toBe('connected')
    expect(messages.some((m) => m.type === 'error')).toBe(false)
  })

  it('should handle ping/pong', async () => {
    const messages: any[] = []
    const ws = new WebSocket(`${wsUrl}/ws/chat-test-5`)

    await new Promise<void>((resolve) => {
      ws.onmessage = (e) => {
        const msg = JSON.parse(e.data as string)
        messages.push(msg)
        if (msg.type === 'connected') {
          ws.send(JSON.stringify({ type: 'ping' }))
        }
        if (msg.type === 'pong') {
          ws.close()
          resolve()
        }
      }
      ws.onerror = () => {
        ws.close()
        resolve()
      }
      setTimeout(() => {
        ws.close()
        resolve()
      }, 3000)
    })

    expect(messages.some((m) => m.type === 'pong')).toBe(true)
  })

  it('should start a placeholder REST session and continue it on a later reconnect', async () => {
    const createRes = await fetch(`${baseUrl}/api/sessions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ workDir: process.cwd() }),
    })
    expect(createRes.status).toBe(201)
    const { sessionId } = await createRes.json() as { sessionId: string }

    const firstTurn = await runTurn(sessionId, 'reply with first')
    expect(firstTurn.some((m) => m.type === 'message_complete')).toBe(true)
    expect(firstTurn.some((m) => m.type === 'error')).toBe(false)

    await new Promise((resolve) => setTimeout(resolve, 1000))

    const secondTurn = await runTurn(sessionId, 'reply with second')
    expect(secondTurn.some((m) => m.type === 'message_complete')).toBe(true)
    expect(secondTurn.some((m) => m.type === 'error')).toBe(false)
  })

  it('should keep a long desktop session alive in a /tmp project across engineering turns', async () => {
    const projectDir = await fs.mkdtemp(path.join(os.tmpdir(), 'cc-haha-issue247-project-'))
    let sessionId: string | undefined

    try {
      await fs.writeFile(
        path.join(projectDir, 'package.json'),
        JSON.stringify({ name: 'issue-247-repro', type: 'module' }, null, 2),
      )
      await fs.mkdir(path.join(projectDir, 'src'), { recursive: true })
      await fs.writeFile(
        path.join(projectDir, 'src', 'index.ts'),
        'export function greet(name: string) { return `hello ${name}` }\n',
      )

      const createRes = await fetch(`${baseUrl}/api/sessions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ workDir: projectDir }),
      })
      expect(createRes.status).toBe(201)
      ;({ sessionId } = await createRes.json() as { sessionId: string })

      const prompts = [
        'Inspect this TypeScript project and summarize what you see.',
        'Plan a small change to add a farewell helper.',
        'Implement the helper in src/index.ts.',
        'Review whether the exported functions are easy to test.',
        'Suggest the next regression test for this project.',
      ]

      for (const prompt of prompts) {
        const messages = await runTurn(sessionId, prompt)
        expect(messages.some((m) => m.type === 'error')).toBe(false)
        expect(messages.some((m) => m.type === 'message_complete')).toBe(true)
      }
    } finally {
      if (sessionId) {
        await conversationService.stopSession(sessionId)
      }
      await rmWithRetry(projectDir)
    }
  }, 20_000)

  it('should clear a desktop session without sending /clear to the CLI turn loop', async () => {
    const createRes = await fetch(`${baseUrl}/api/sessions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ workDir: process.cwd(), permissionMode: 'acceptEdits' }),
    })
    expect(createRes.status).toBe(201)
    const { sessionId } = await createRes.json() as { sessionId: string }

    const firstTurn = await runTurn(sessionId, 'message before clear')
    expect(firstTurn.some((m) => m.type === 'message_complete')).toBe(true)

    const clearTurn = await runTurn(sessionId, '/clear')
    expect(
      clearTurn.some(
        (m) => m.type === 'system_notification' && m.subtype === 'session_cleared',
      ),
    ).toBe(true)
    expect(clearTurn.some((m) => m.type === 'content_delta')).toBe(false)

    const messagesRes = await fetch(`${baseUrl}/api/sessions/${sessionId}/messages`)
    expect(messagesRes.status).toBe(200)
    const body = await messagesRes.json() as { messages: unknown[] }
    expect(body.messages).toEqual([])

    const inspectionRes = await fetch(`${baseUrl}/api/sessions/${sessionId}/inspection?includeContext=0`)
    expect(inspectionRes.status).toBe(200)
    const inspection = await inspectionRes.json() as { status?: { permissionMode?: string } }
    expect(inspection.status?.permissionMode).toBe('acceptEdits')
  })

  it('should preserve permission mode when clearing an inactive desktop session', async () => {
    const createRes = await fetch(`${baseUrl}/api/sessions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ workDir: process.cwd(), permissionMode: 'acceptEdits' }),
    })
    expect(createRes.status).toBe(201)
    const { sessionId } = await createRes.json() as { sessionId: string }
    expect(conversationService.hasSession(sessionId)).toBe(false)

    const clearTurn = await runTurn(sessionId, '/clear')
    expect(
      clearTurn.some(
        (m) => m.type === 'system_notification' && m.subtype === 'session_cleared',
      ),
    ).toBe(true)
    expect(clearTurn.some((m) => m.type === 'content_delta')).toBe(false)

    const inspectionRes = await fetch(`${baseUrl}/api/sessions/${sessionId}/inspection?includeContext=0`)
    expect(inspectionRes.status).toBe(200)
    const inspection = await inspectionRes.json() as { status?: { permissionMode?: string } }
    expect(inspection.status?.permissionMode).toBe('acceptEdits')
  })

  it('should reject /clear arguments without clearing the desktop session', async () => {
    const createRes = await fetch(`${baseUrl}/api/sessions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ workDir: process.cwd() }),
    })
    expect(createRes.status).toBe(201)
    const { sessionId } = await createRes.json() as { sessionId: string }

    await runTurn(sessionId, 'message before invalid clear')

    const clearTurn = await runTurn(sessionId, '/clear please keep this', true)
    expect(
      clearTurn.some(
        (m) => m.type === 'error' && m.code === 'INVALID_SLASH_COMMAND_ARGS',
      ),
    ).toBe(true)
    expect(
      clearTurn.some(
        (m) => m.type === 'system_notification' && m.subtype === 'session_cleared',
      ),
    ).toBe(false)

    const nextTurn = await runTurn(sessionId, 'message after invalid clear')
    expect(nextTurn.some((m) => m.type === 'message_complete')).toBe(true)
  })

  it('should include desktop service diagnostics when CLI startup fails', async () => {
    const workDir = await fs.mkdtemp(path.join(os.tmpdir(), 'claude-startup-missing-workdir-'))
    const canonicalWorkDir = await fs.realpath(workDir)
    const createRes = await fetch(`${baseUrl}/api/sessions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ workDir }),
    })
    expect(createRes.status).toBe(201)
    const { sessionId } = await createRes.json() as { sessionId: string }

    await fs.rm(workDir, { recursive: true, force: true })

    const messages = await runTurn(sessionId, 'trigger startup diagnostics', true)
    const error = messages.find((msg) => msg.type === 'error')

    expect(error).toMatchObject({
      code: 'WORKDIR_INVALID',
    })
    expect(error?.message).toContain('Desktop service diagnostics:')
    expect(error?.message).toContain(`sessionId: ${sessionId}`)
    expect(error?.message).toContain(`workDir: ${canonicalWorkDir}`)
    expect(error?.message).toContain('runtimeOverride: (none)')
    expect(error?.message).toContain('activeProviderId:')
    expect(error?.message).toContain('configuredProviders:')
  })

  it('should prewarm the CLI before the first user turn and reuse that process', async () => {
    const createRes = await fetch(`${baseUrl}/api/sessions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ workDir: process.cwd() }),
    })
    expect(createRes.status).toBe(201)
    const { sessionId } = await createRes.json() as { sessionId: string }

    const originalStartSession = conversationService.startSession.bind(conversationService)
    const startCalls: Array<{ sessionId: string; options?: Record<string, unknown> }> = []

    conversationService.startSession = (async function patchedStartSession(
      sid: string,
      workDir: string,
      sdkUrl: string,
      options?: { permissionMode?: string; model?: string; effort?: string; thinking?: 'enabled' | 'adaptive' | 'disabled'; providerId?: string | null },
    ) {
      startCalls.push({ sessionId: sid, options: options as Record<string, unknown> | undefined })
      return originalStartSession(sid, workDir, sdkUrl, options)
    }) as typeof conversationService.startSession

    const messages: any[] = []
    const ws = new WebSocket(`${wsUrl}/ws/${sessionId}`)
    let connected = false
    let awaitingCompletion = false
    let preUserMessageCount = 0
    let resolveCompletion: (() => void) | null = null
    let rejectCompletion: ((err: Error) => void) | null = null

    try {
      await new Promise<void>((resolve, reject) => {
        const timeout = setTimeout(() => {
          reject(new Error(`Timed out waiting for prewarm connection for session ${sessionId}`))
        }, 5000)

        ws.onmessage = (event) => {
          const msg = JSON.parse(event.data as string)
          messages.push(msg)

          if (msg.type === 'connected' && !connected) {
            connected = true
            clearTimeout(timeout)
            ws.send(JSON.stringify({ type: 'prewarm_session' }))
            resolve()
            return
          }

          if (msg.type === 'error') {
            const err = new Error(msg.message)
            clearTimeout(timeout)
            rejectCompletion?.(err)
            reject(err)
            return
          }

          if (awaitingCompletion && msg.type === 'message_complete') {
            resolveCompletion?.()
          }
        }

        ws.onerror = () => {
          const err = new Error(`WebSocket error for prewarm session ${sessionId}`)
          clearTimeout(timeout)
          rejectCompletion?.(err)
          reject(err)
        }
      })

      await waitUntil(
        () => startCalls.length === 1 && conversationService.hasSession(sessionId),
        `prewarmed CLI process for ${sessionId}`,
      )
      await waitUntil(async () => {
        const commandsRes = await fetch(`${baseUrl}/api/sessions/${sessionId}/slash-commands`)
        if (!commandsRes.ok) return false
        const { commands } = await commandsRes.json() as { commands?: Array<{ name: string }> }
        if (!Array.isArray(commands)) return false
        return commands.some((command) => command.name === 'help')
      }, `prewarmed slash commands for ${sessionId}`)

      preUserMessageCount = messages.length
      expect(
        messages
          .slice(0, preUserMessageCount)
          .some((msg) => ['content_start', 'content_delta', 'thinking', 'message_complete'].includes(msg.type)),
      ).toBe(false)

      awaitingCompletion = true
      const completion = new Promise<void>((resolve, reject) => {
        const timeout = setTimeout(() => {
          reject(new Error(`Timed out waiting for completion after prewarm for session ${sessionId}`))
        }, 10_000)
        resolveCompletion = () => {
          clearTimeout(timeout)
          resolve()
        }
        rejectCompletion = (err) => {
          clearTimeout(timeout)
          reject(err)
        }
      })

      ws.send(JSON.stringify({ type: 'user_message', content: 'first turn after prewarm' }))
      await completion

      expect(startCalls).toHaveLength(1)
      expect(startCalls[0]!.sessionId).toBe(sessionId)
      expect(startCalls[0]!.options?.resumeInterruptedTurn).toBe(false)
      expect(messages.some((msg) => msg.type === 'content_delta')).toBe(true)
      expect(messages.some((msg) => msg.type === 'message_complete')).toBe(true)
      expect(messages.some((msg) => msg.type === 'error')).toBe(false)
    } finally {
      ws.close()
      conversationService.startSession = originalStartSession
      conversationService.stopSession(sessionId)
    }
  }, 20_000)

  it('does not strand the first MiniMax provider turn when prewarm and user message flush together (#844)', async () => {
    const providerService = new ProviderService()
    const provider = await providerService.addProvider({
      presetId: 'minimax',
      name: 'MiniMax first-turn race',
      apiKey: 'key-minimax-first-turn-race',
      baseUrl: 'https://api.minimaxi.com/anthropic',
      apiFormat: 'anthropic',
      models: {
        main: 'MiniMax-M3',
        haiku: 'MiniMax-M3',
        sonnet: 'MiniMax-M3',
        opus: 'MiniMax-M3',
      },
      model1mSupport: {
        main: true,
        haiku: true,
        sonnet: true,
        opus: true,
      },
    })
    await providerService.activateProvider(provider.id)

    const createRes = await fetch(`${baseUrl}/api/sessions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ workDir: process.cwd() }),
    })
    expect(createRes.status).toBe(201)
    const { sessionId } = await createRes.json() as { sessionId: string }

    const originalStartSession = conversationService.startSession.bind(conversationService)
    const startCalls: Array<{
      sessionId: string
      options: { providerId?: string | null } | undefined
    }> = []

    conversationService.startSession = (async function patchedStartSession(
      sid: string,
      workDir: string,
      sdkUrl: string,
      options?: { permissionMode?: string; model?: string; effort?: string; thinking?: 'enabled' | 'adaptive' | 'disabled'; providerId?: string | null },
    ) {
      startCalls.push({ sessionId: sid, options })
      return originalStartSession(sid, workDir, sdkUrl, options)
    }) as typeof conversationService.startSession

    const messages: any[] = []
    const ws = new WebSocket(`${wsUrl}/ws/${sessionId}`)

    try {
      await new Promise<void>((resolve, reject) => {
        const timeout = setTimeout(() => {
          ws.close()
          reject(new Error(`Timed out waiting for first MiniMax provider turn for session ${sessionId}`))
        }, 10_000)

        ws.onmessage = (event) => {
          const msg = JSON.parse(event.data as string)
          messages.push(msg)

          if (msg.type === 'connected') {
            ws.send(JSON.stringify({ type: 'prewarm_session' }))
            ws.send(JSON.stringify({ type: 'user_message', content: 'first turn without provider test' }))
            return
          }

          if (msg.type === 'error') {
            clearTimeout(timeout)
            ws.close()
            reject(new Error(msg.message))
            return
          }

          if (msg.type === 'message_complete') {
            clearTimeout(timeout)
            ws.close()
            resolve()
          }
        }

        ws.onerror = () => {
          clearTimeout(timeout)
          ws.close()
          reject(new Error(`WebSocket error for first MiniMax provider turn ${sessionId}`))
        }
      })

      expect(startCalls).toHaveLength(1)
      expect(startCalls[0]).toMatchObject({
        sessionId,
        options: {
          providerId: provider.id,
        },
      })
      expect(messages.some((msg) => msg.type === 'content_delta')).toBe(true)
      expect(messages.some((msg) => msg.type === 'message_complete')).toBe(true)
      expect(messages.some((msg) => msg.type === 'error')).toBe(false)
    } finally {
      ws.close()
      conversationService.startSession = originalStartSession
      conversationService.stopSession(sessionId)
    }
  }, 20_000)

  it('should migrate a persisted opus[1m] Claude OAuth Pro session before starting the CLI', async () => {
    const providerService = new ProviderService()
    await providerService.activateOfficial()
    await hahaOAuthService.saveTokens({
      accessToken: 'persisted-pro-access',
      refreshToken: 'persisted-pro-refresh',
      expiresAt: Date.now() + 60 * 60_000,
      scopes: ['user:inference'],
      subscriptionType: 'pro',
    })
    // Starting the CLI looks the account up through the profile endpoint.
    hahaOAuthService.setFetchAccountUuidFn(async () => 'account-uuid-from-profile')
    const settingsService = new SettingsService()
    const previousSettings = await settingsService.getUserSettings()
    await settingsService.updateUserSettings({ model: 'opus[1m]' })

    const createRes = await fetch(`${baseUrl}/api/sessions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ workDir: process.cwd() }),
    })
    expect(createRes.status).toBe(201)
    const { sessionId } = await createRes.json() as { sessionId: string }
    await sessionService.appendSessionMetadata(sessionId, {
      workDir: process.cwd(),
      runtimeProviderId: null,
      runtimeModelId: 'opus[1m]',
    })

    const originalStartSession = conversationService.startSession.bind(conversationService)
    const startCalls: Array<{
      sessionId: string
      options: { model?: string; providerId?: string | null } | undefined
    }> = []
    conversationService.startSession = (async function patchedStartSession(
      sid: string,
      workDir: string,
      sdkUrl: string,
      options?: { permissionMode?: string; model?: string; effort?: string; thinking?: 'enabled' | 'adaptive' | 'disabled'; providerId?: string | null },
    ) {
      startCalls.push({ sessionId: sid, options })
      return originalStartSession(sid, workDir, sdkUrl, options)
    }) as typeof conversationService.startSession

    try {
      const messages = await runTurn(sessionId, 'resume the migrated Claude session')
      expect(messages.some((message) => message.type === 'message_complete')).toBe(true)
      expect(startCalls).toHaveLength(1)
      expect(startCalls[0]).toMatchObject({
        sessionId,
        options: {
          providerId: null,
          model: 'claude-sonnet-5-5',
        },
      })
      await expect(sessionService.getSessionLaunchInfo(sessionId)).resolves.toMatchObject({
        runtimeProviderId: null,
        runtimeModelId: 'claude-sonnet-5-5',
      })
    } finally {
      conversationService.startSession = originalStartSession
      conversationService.stopSession(sessionId)
      await hahaOAuthService.deleteTokens()
      hahaOAuthService.setFetchAccountUuidFn()
      await fs.writeFile(
        path.join(tmpDir, 'settings.json'),
        JSON.stringify(previousSettings, null, 2),
        'utf-8',
      )
    }
  }, 20_000)

  it('should pass the active provider id into default desktop sessions', async () => {
    const providerService = new ProviderService()
    const provider = await providerService.addProvider({
      presetId: 'shengsuanyun',
      name: 'Active Default Provider',
      apiKey: 'key-active-default',
      baseUrl: 'https://router.shengsuanyun.com/api',
      apiFormat: 'anthropic',
      models: {
        main: 'active-main',
        haiku: 'active-haiku',
        sonnet: 'active-sonnet',
        opus: 'active-opus',
      },
    })
    await providerService.activateProvider(provider.id)

    const createRes = await fetch(`${baseUrl}/api/sessions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ workDir: process.cwd() }),
    })
    expect(createRes.status).toBe(201)
    const { sessionId } = await createRes.json() as { sessionId: string }

    const originalStartSession = conversationService.startSession.bind(conversationService)
    const startCalls: Array<{
      sessionId: string
      options: { permissionMode?: string; model?: string; effort?: string; providerId?: string | null } | undefined
    }> = []

    conversationService.startSession = (async function patchedStartSession(
      sid: string,
      workDir: string,
      sdkUrl: string,
      options?: { permissionMode?: string; model?: string; effort?: string; thinking?: 'enabled' | 'adaptive' | 'disabled'; providerId?: string | null },
    ) {
      startCalls.push({ sessionId: sid, options })
      return originalStartSession(sid, workDir, sdkUrl, options)
    }) as typeof conversationService.startSession

    try {
      const messages = await runTurn(sessionId, 'first turn with active provider')
      expect(messages.some((msg) => msg.type === 'message_complete')).toBe(true)
      expect(startCalls).toHaveLength(1)
      expect(startCalls[0]).toMatchObject({
        sessionId,
        options: {
          providerId: provider.id,
        },
      })
      const launchInfo = await sessionService.getSessionLaunchInfo(sessionId)
      expect(launchInfo).toMatchObject({
        runtimeProviderId: provider.id,
      })
    } finally {
      conversationService.startSession = originalStartSession
      conversationService.stopSession(sessionId)
      await providerService.activateOfficial()
    }
  }, 20_000)

  it('should normalize default and persisted GLM 5.3 standard API effort to max', async () => {
    const providerService = new ProviderService()
    const settingsService = new SettingsService()
    const previousSettings = await settingsService.getUserSettings()
    const provider = await providerService.addProvider({
      presetId: 'zhipuglm',
      name: `GLM 5.3 Default ${crypto.randomUUID()}`,
      apiKey: 'key-glm-default',
      authStrategy: 'auth_token',
      baseUrl: 'https://open.bigmodel.cn/api/anthropic',
      apiFormat: 'anthropic',
      models: {
        main: 'glm-5.3[1m]',
        haiku: 'glm-5.3-flash[1m]',
        sonnet: 'glm-5.3[1m]',
        opus: 'glm-5.3[1m]',
      },
    })
    await providerService.activateProvider(provider.id)
    await settingsService.updateUserSettings({ effort: 'medium' })

    const createRes = await fetch(`${baseUrl}/api/sessions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ workDir: process.cwd() }),
    })
    expect(createRes.status).toBe(201)
    const { sessionId } = await createRes.json() as { sessionId: string }
    const persistedCreateRes = await fetch(`${baseUrl}/api/sessions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ workDir: process.cwd() }),
    })
    expect(persistedCreateRes.status).toBe(201)
    const { sessionId: persistedSessionId } = await persistedCreateRes.json() as { sessionId: string }
    await sessionService.appendSessionMetadata(persistedSessionId, {
      workDir: process.cwd(),
      runtimeProviderId: provider.id,
      runtimeModelId: 'glm-5.3-flash[1m]',
      effortLevel: 'medium',
    })
    const originalStartSession = conversationService.startSession.bind(conversationService)
    const startCalls: Array<{
      options?: { model?: string; effort?: string; providerId?: string | null }
    }> = []
    conversationService.startSession = (async function patchedStartSession(
      sid: string,
      workDir: string,
      sdkUrl: string,
      options?: { permissionMode?: string; model?: string; effort?: string; thinking?: 'enabled' | 'adaptive' | 'disabled'; providerId?: string | null },
    ) {
      startCalls.push({ options })
      return originalStartSession(sid, workDir, sdkUrl, options)
    }) as typeof conversationService.startSession

    try {
      const messages = await runTurn(sessionId, 'use the GLM default effort')
      const persistedMessages = await runTurn(
        persistedSessionId,
        'resume the old GLM effort selection',
      )

      expect(messages.some((message) => message.type === 'message_complete')).toBe(true)
      expect(persistedMessages.some((message) => message.type === 'message_complete')).toBe(true)
      expect(startCalls).toHaveLength(2)
      expect(startCalls.map((call) => call.options)).toEqual([
        expect.objectContaining({ providerId: provider.id, effort: 'max' }),
        expect.objectContaining({
          providerId: provider.id,
          model: 'glm-5.3-flash[1m]',
          effort: 'max',
        }),
      ])
    } finally {
      conversationService.startSession = originalStartSession
      conversationService.stopSession(sessionId)
      conversationService.stopSession(persistedSessionId)
      await providerService.activateOfficial()
      await fs.writeFile(
        path.join(tmpDir, 'settings.json'),
        JSON.stringify(previousSettings, null, 2),
        'utf-8',
      )
    }
  }, 20_000)

  it('should isolate provider runtime overrides across parallel sessions', async () => {
    const providerService = new ProviderService()
    const providerA = await providerService.addProvider({
      presetId: 'custom',
      name: 'Parallel Provider A',
      apiKey: 'key-parallel-a',
      baseUrl: 'http://127.0.0.1:1/anthropic',
      apiFormat: 'anthropic',
      models: {
        main: 'parallel-a-main',
        haiku: 'parallel-a-haiku',
        sonnet: 'parallel-a-sonnet',
        opus: 'parallel-a-opus',
      },
    })
    const providerB = await providerService.addProvider({
      presetId: 'custom',
      name: 'Parallel Provider B',
      apiKey: 'key-parallel-b',
      baseUrl: 'http://127.0.0.1:1/anthropic',
      apiFormat: 'anthropic',
      models: {
        main: 'parallel-b-main',
        haiku: 'parallel-b-haiku',
        sonnet: 'parallel-b-sonnet',
        opus: 'parallel-b-opus',
      },
    })

    const createSession = async () => {
      const createRes = await fetch(`${baseUrl}/api/sessions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ workDir: process.cwd() }),
      })
      expect(createRes.status).toBe(201)
      const { sessionId } = await createRes.json() as { sessionId: string }
      return sessionId
    }
    const [sessionA, sessionB] = await Promise.all([createSession(), createSession()])

    const originalStartSession = conversationService.startSession.bind(conversationService)
    const startCalls: Array<{
      sessionId: string
      options: { permissionMode?: string; model?: string; effort?: string; providerId?: string | null } | undefined
    }> = []

    conversationService.startSession = (async function patchedStartSession(
      sid: string,
      workDir: string,
      sdkUrl: string,
      options?: { permissionMode?: string; model?: string; effort?: string; thinking?: 'enabled' | 'adaptive' | 'disabled'; providerId?: string | null },
    ) {
      startCalls.push({ sessionId: sid, options })
      return originalStartSession(sid, workDir, sdkUrl, options)
    }) as typeof conversationService.startSession

    const runRuntimeTurn = (
      sessionId: string,
      providerId: string,
      modelId: string,
      content: string,
    ) => new Promise<void>((resolve, reject) => {
      const ws = new WebSocket(`${wsUrl}/ws/${sessionId}`)
      const timeout = setTimeout(() => {
        ws.close()
        reject(new Error(`Timed out waiting for parallel runtime turn for ${sessionId}`))
      }, 10_000)

      ws.onmessage = (event) => {
        const msg = JSON.parse(event.data as string)
        if (msg.type === 'connected') {
          ws.send(JSON.stringify({
            type: 'set_runtime_config',
            providerId,
            modelId,
          }))
          ws.send(JSON.stringify({ type: 'user_message', content }))
          return
        }
        if (msg.type === 'error') {
          clearTimeout(timeout)
          ws.close()
          reject(new Error(msg.message))
          return
        }
        if (msg.type === 'message_complete') {
          clearTimeout(timeout)
          ws.close()
          resolve()
        }
      }
      ws.onerror = () => {
        clearTimeout(timeout)
        reject(new Error(`WebSocket error for parallel runtime session ${sessionId}`))
      }
    })

    try {
      await Promise.all([
        runRuntimeTurn(sessionA, providerA.id, 'parallel-a-sonnet', 'turn on provider a'),
        runRuntimeTurn(sessionB, providerB.id, 'parallel-b-opus', 'turn on provider b'),
      ])

      expect(startCalls).toHaveLength(2)
      expect(startCalls.find((call) => call.sessionId === sessionA)).toMatchObject({
        options: {
          providerId: providerA.id,
          model: 'parallel-a-sonnet',
        },
      })
      expect(startCalls.find((call) => call.sessionId === sessionB)).toMatchObject({
        options: {
          providerId: providerB.id,
          model: 'parallel-b-opus',
        },
      })
    } finally {
      conversationService.startSession = originalStartSession
      conversationService.stopSession(sessionA)
      conversationService.stopSession(sessionB)
    }
  }, 20_000)

  it('should restart a prewarm that began before runtime config arrived', async () => {
    const providerService = new ProviderService()
    const provider = await providerService.addProvider({
      presetId: 'custom',
      name: 'Provider Late Runtime',
      apiKey: 'key-late-runtime',
      baseUrl: 'http://127.0.0.1:1/anthropic',
      apiFormat: 'anthropic',
      models: {
        main: 'late-main',
        haiku: 'late-haiku',
        sonnet: 'late-sonnet',
        opus: 'late-opus',
      },
    })

    const createRes = await fetch(`${baseUrl}/api/sessions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ workDir: process.cwd() }),
    })
    expect(createRes.status).toBe(201)
    const { sessionId } = await createRes.json() as { sessionId: string }

    const originalStartSession = conversationService.startSession.bind(conversationService)
    const startCalls: Array<{
      sessionId: string
      options: { permissionMode?: string; model?: string; effort?: string; providerId?: string | null } | undefined
    }> = []
    let releaseFirstStart!: () => void
    const firstStartGate = new Promise<void>((resolve) => {
      releaseFirstStart = resolve
    })
    let markFirstStart!: () => void
    const firstStartEntered = new Promise<void>((resolve) => {
      markFirstStart = resolve
    })

    conversationService.startSession = (async function patchedStartSession(
      sid: string,
      workDir: string,
      sdkUrl: string,
      options?: { permissionMode?: string; model?: string; effort?: string; thinking?: 'enabled' | 'adaptive' | 'disabled'; providerId?: string | null },
    ) {
      startCalls.push({ sessionId: sid, options })
      if (startCalls.length === 1) {
        markFirstStart()
        await firstStartGate
      }
      return originalStartSession(sid, workDir, sdkUrl, options)
    }) as typeof conversationService.startSession

    const ws = new WebSocket(`${wsUrl}/ws/${sessionId}`)
    const messages: any[] = []
    try {
      await new Promise<void>((resolve, reject) => {
        const timeout = setTimeout(() => {
          reject(new Error(`Timed out waiting for late runtime prewarm connection for session ${sessionId}`))
        }, 5000)
        ws.onmessage = (event) => {
          const msg = JSON.parse(event.data as string)
          messages.push(msg)
          if (msg.type === 'connected') {
            clearTimeout(timeout)
            resolve()
          }
          if (msg.type === 'error') {
            clearTimeout(timeout)
            reject(new Error(msg.message))
          }
        }
        ws.onerror = () => {
          clearTimeout(timeout)
          reject(new Error(`WebSocket error for late runtime prewarm session ${sessionId}`))
        }
      })

      ws.send(JSON.stringify({ type: 'prewarm_session' }))
      await firstStartEntered

      ws.send(JSON.stringify({
        type: 'set_runtime_config',
        providerId: provider.id,
        modelId: 'late-sonnet',
      }))
      releaseFirstStart()

      await waitUntil(async () => startCalls.length >= 2, `runtime restart for ${sessionId}`)
      await waitUntil(
        async () => messages.some((msg) => msg.type === 'status' && msg.state === 'idle'),
        `runtime restart idle status for ${sessionId}`,
      )

      expect(startCalls[0]).toMatchObject({ sessionId })
      expect(startCalls[0]?.options?.providerId).toBeNull()
      expect(startCalls[1]).toMatchObject({
        sessionId,
        options: {
          providerId: provider.id,
          model: 'late-sonnet',
        },
      })
    } finally {
      ws.close()
      conversationService.startSession = originalStartSession
      conversationService.stopSession(sessionId)
    }
  }, 20_000)

  it('should wait for a runtime restart queued during first-turn startup before sending that turn', async () => {
    const providerService = new ProviderService()
    const provider = await providerService.addProvider({
      presetId: 'custom',
      name: 'Provider First Turn Runtime',
      apiKey: 'key-first-turn-runtime',
      baseUrl: 'http://127.0.0.1:1/anthropic',
      apiFormat: 'anthropic',
      models: {
        main: 'first-turn-main',
        haiku: 'first-turn-haiku',
        sonnet: 'first-turn-sonnet',
        opus: 'first-turn-opus',
      },
    })

    const createRes = await fetch(`${baseUrl}/api/sessions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ workDir: process.cwd() }),
    })
    expect(createRes.status).toBe(201)
    const { sessionId } = await createRes.json() as { sessionId: string }

    const originalStartSession = conversationService.startSession.bind(conversationService)
    const originalSendMessage = conversationService.sendMessage.bind(conversationService)
    const originalStopSession = conversationService.stopSession.bind(conversationService)
    const originalAppendMetadata = sessionService.appendSessionMetadata.bind(sessionService)
    let firstStartPending = true
    let stoppedDuringFirstStart = false
    let markRuntimePersisted!: () => void
    const runtimePersisted = new Promise<void>((resolve) => { markRuntimePersisted = resolve })
    conversationService.stopSession = ((sid: string) => {
      if (sid === sessionId && firstStartPending) stoppedDuringFirstStart = true
      return originalStopSession(sid)
    }) as typeof conversationService.stopSession
    sessionService.appendSessionMetadata = (async (sid, metadata) => {
      await originalAppendMetadata(sid, metadata)
      if (sid === sessionId && metadata.runtimeModelId === 'first-turn-sonnet') markRuntimePersisted()
    }) as typeof sessionService.appendSessionMetadata
    const startCalls: Array<{
      sessionId: string
      options: { permissionMode?: string; model?: string; effort?: string; providerId?: string | null } | undefined
    }> = []
    const sendCalls: Array<{ content: string; startCallCount: number }> = []
    let releaseFirstStart!: () => void
    const firstStartGate = new Promise<void>((resolve) => {
      releaseFirstStart = resolve
    })
    let markFirstStart!: () => void
    const firstStartEntered = new Promise<void>((resolve) => {
      markFirstStart = resolve
    })

    conversationService.startSession = (async function patchedStartSession(
      sid: string,
      workDir: string,
      sdkUrl: string,
      options?: { permissionMode?: string; model?: string; effort?: string; thinking?: 'enabled' | 'adaptive' | 'disabled'; providerId?: string | null },
    ) {
      startCalls.push({ sessionId: sid, options })
      if (startCalls.length === 1) {
        // Expose a registered process while the public startup promise is
        // deliberately unresolved. hasSession alone must not admit a restart.
        await originalStartSession(sid, workDir, sdkUrl, options)
        markFirstStart()
        await firstStartGate
        firstStartPending = false
        return
      }
      return originalStartSession(sid, workDir, sdkUrl, options)
    }) as typeof conversationService.startSession

    conversationService.sendMessage = (function patchedSendMessage(
      sid: string,
      content: string,
      attachments?: any,
    ) {
      sendCalls.push({ content, startCallCount: startCalls.length })
      return originalSendMessage(sid, content, attachments)
    }) as typeof conversationService.sendMessage

    const ws = new WebSocket(`${wsUrl}/ws/${sessionId}`)
    const messages: any[] = []
    try {
      await new Promise<void>((resolve, reject) => {
        const timeout = setTimeout(() => {
          reject(new Error(`Timed out waiting for first-turn runtime synchronization for session ${sessionId}`))
        }, 15_000)

        ws.onmessage = (event) => {
          const msg = JSON.parse(event.data as string)
          messages.push(msg)

          if (msg.type === 'connected') {
            ws.send(JSON.stringify({ type: 'prewarm_session' }))
            void firstStartEntered.then(async () => {
              ws.send(JSON.stringify({ type: 'user_message', content: 'first turn while runtime changes' }))
              ws.send(JSON.stringify({
                type: 'set_runtime_config',
                providerId: provider.id,
                modelId: 'first-turn-sonnet',
              }))
              await runtimePersisted
              // Drain the transition continuation after its controlled metadata
              // write, without depending on a wall-clock delay or SDK timing.
              await new Promise<void>((resolve) => setImmediate(resolve))
              releaseFirstStart()
            })
            return
          }

          if (msg.type === 'error') {
            clearTimeout(timeout)
            reject(new Error(msg.message))
            return
          }

          if (msg.type === 'message_complete') {
            clearTimeout(timeout)
            resolve()
          }
        }

        ws.onerror = () => {
          clearTimeout(timeout)
          reject(new Error(`WebSocket error for first-turn runtime synchronization session ${sessionId}`))
        }
      })

      expect(stoppedDuringFirstStart).toBe(false)
      expect(startCalls).toHaveLength(2)
      expect(startCalls[0]).toMatchObject({ sessionId })
      expect(startCalls[0]?.options?.providerId).toBeNull()
      expect(startCalls[1]).toMatchObject({
        sessionId,
        options: {
          providerId: provider.id,
          model: 'first-turn-sonnet',
        },
      })
      expect(sendCalls).toEqual([{
        content: 'first turn while runtime changes',
        startCallCount: 2,
      }])
      expect(messages.some((msg) => msg.type === 'content_delta')).toBe(true)
    } finally {
      ws.close()
      conversationService.startSession = originalStartSession
      conversationService.sendMessage = originalSendMessage
      conversationService.stopSession = originalStopSession
      sessionService.appendSessionMetadata = originalAppendMetadata
      releaseFirstStart()
      conversationService.stopSession(sessionId)
    }
  }, 20_000)

  it('should not send a turn to the custom runtime while OpenAI runtime validation is pending', async () => {
    const providerService = new ProviderService()
    const customProvider = await providerService.addProvider({
      presetId: 'custom',
      name: 'Custom Images Before OpenAI',
      apiKey: 'custom-chat-key',
      baseUrl: 'https://custom-chat.example.test',
      apiFormat: 'anthropic',
      models: {
        main: 'custom-main',
        haiku: 'custom-main',
        sonnet: 'custom-main',
        opus: 'custom-main',
      },
      imageGeneration: {
        model: 'custom-image-model',
        baseUrl: 'https://custom-images.example.test/v1',
        apiKey: 'custom-image-key',
      },
    })
    await providerService.activateProvider(customProvider.id)

    const createRes = await fetch(`${baseUrl}/api/sessions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ workDir: process.cwd() }),
    })
    expect(createRes.status).toBe(201)
    const { sessionId } = await createRes.json() as { sessionId: string }

    const originalStartSession = conversationService.startSession.bind(conversationService)
    const originalSendMessage = conversationService.sendMessage.bind(conversationService)
    const startCalls: Array<{
      providerId: string | null | undefined
      model: string | undefined
      imageProviderKind: string | undefined
    }> = []
    const sendCalls: Array<{
      content: string
      activeProviderId: string | null | undefined
    }> = []

    conversationService.startSession = (async function patchedStartSession(
      sid: string,
      workDir: string,
      sdkUrl: string,
      options?: { permissionMode?: string; model?: string; effort?: string; thinking?: 'enabled' | 'adaptive' | 'disabled'; providerId?: string | null },
    ) {
      const env = await (conversationService as any).buildChildEnv(
        workDir,
        sdkUrl,
        options,
      ) as Record<string, string>
      startCalls.push({
        providerId: options?.providerId,
        model: options?.model,
        imageProviderKind: env.CC_HAHA_IMAGE_PROVIDER_KIND,
      })
      return originalStartSession(sid, workDir, sdkUrl, options)
    }) as typeof conversationService.startSession

    conversationService.sendMessage = (function patchedSendMessage(
      sid: string,
      content: string,
      attachments?: any,
    ) {
      sendCalls.push({
        content,
        activeProviderId: startCalls.at(-1)?.providerId,
      })
      return originalSendMessage(sid, content, attachments)
    }) as typeof conversationService.sendMessage

    let markValidationStarted!: () => void
    const validationStarted = new Promise<void>((resolve) => {
      markValidationStarted = resolve
    })
    let releaseValidation!: () => void
    const validationGate = new Promise<Awaited<ReturnType<typeof openAIModelCatalog.getOpenAICodexModelCatalog>>>((resolve) => {
      releaseValidation = () => resolve([{
        value: 'gpt-5.6-sol',
        label: 'GPT-5.6 Sol',
        description: 'Test model',
        defaultReasoningEffort: 'medium',
        supportedReasoningEfforts: ['low', 'medium', 'high'],
      }])
    })
    const modelCatalogSpy = spyOn(
      openAIModelCatalog,
      'getOpenAICodexModelCatalog',
    ).mockImplementation(() => {
      markValidationStarted()
      return validationGate
    })

    const ws = new WebSocket(`${wsUrl}/ws/${sessionId}`)
    try {
      await new Promise<void>((resolve, reject) => {
        const timeout = setTimeout(() => {
          reject(new Error(`Timed out connecting runtime validation session ${sessionId}`))
        }, 5_000)
        ws.onmessage = (event) => {
          const msg = JSON.parse(event.data as string)
          if (msg.type === 'connected') {
            clearTimeout(timeout)
            ws.send(JSON.stringify({ type: 'prewarm_session' }))
            resolve()
          }
        }
        ws.onerror = () => {
          clearTimeout(timeout)
          reject(new Error(`WebSocket error for runtime validation session ${sessionId}`))
        }
      })

      await waitUntil(
        () => startCalls.length === 1 && conversationService.hasSession(sessionId),
        `prewarmed custom runtime for ${sessionId}`,
      )
      expect(startCalls[0]).toEqual({
        providerId: customProvider.id,
        model: undefined,
        imageProviderKind: 'openai_images',
      })

      const completion = new Promise<void>((resolve, reject) => {
        const timeout = setTimeout(() => {
          reject(new Error(`Timed out waiting for OpenAI runtime turn ${sessionId}`))
        }, 15_000)
        ws.onmessage = (event) => {
          const msg = JSON.parse(event.data as string)
          if (msg.type === 'error') {
            clearTimeout(timeout)
            reject(new Error(msg.message))
            return
          }
          if (msg.type === 'message_complete') {
            clearTimeout(timeout)
            resolve()
          }
        }
      })

      ws.send(JSON.stringify({
        type: 'set_runtime_config',
        providerId: 'openai-official',
        modelId: 'gpt-5.6-sol',
        effortLevel: 'low',
      }))
      ws.send(JSON.stringify({
        type: 'set_runtime_config',
        providerId: 'openai-official',
        modelId: 'gpt-5.6-sol',
        effortLevel: 'low',
      }))
      ws.send(JSON.stringify({
        type: 'user_message',
        content: 'generate only after OpenAI runtime validation',
      }))

      await validationStarted
      await new Promise((resolve) => setTimeout(resolve, 50))
      expect(startCalls).toHaveLength(1)
      expect(sendCalls).toHaveLength(0)

      releaseValidation()
      await completion

      expect(startCalls).toHaveLength(2)
      expect(startCalls[1]).toEqual({
        providerId: 'openai-official',
        model: 'gpt-5.6-sol',
        imageProviderKind: 'openai_oauth',
      })
      expect(sendCalls).toEqual([{
        content: 'generate only after OpenAI runtime validation',
        activeProviderId: 'openai-official',
      }])
    } finally {
      releaseValidation()
      modelCatalogSpy.mockRestore()
      ws.close()
      conversationService.startSession = originalStartSession
      conversationService.sendMessage = originalSendMessage
      conversationService.stopSession(sessionId)
      await providerService.activateOfficial()
      await providerService.deleteProvider(customProvider.id)
    }
  }, 20_000)

  it('should keep the session idle in the UI while applying a runtime-only model switch', async () => {
    const providerService = new ProviderService()
    const provider = await providerService.addProvider({
      presetId: 'custom',
      name: 'Provider Idle Runtime',
      apiKey: 'key-idle-runtime',
      baseUrl: 'http://127.0.0.1:1/anthropic',
      apiFormat: 'anthropic',
      models: {
        main: 'idle-main',
        haiku: 'idle-haiku',
        sonnet: 'idle-sonnet',
        opus: 'idle-opus',
      },
    })

    const createRes = await fetch(`${baseUrl}/api/sessions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ workDir: process.cwd() }),
    })
    expect(createRes.status).toBe(201)
    const { sessionId } = await createRes.json() as { sessionId: string }

    const originalStartSession = conversationService.startSession.bind(conversationService)
    const startCalls: Array<{
      sessionId: string
      options: { permissionMode?: string; model?: string; effort?: string; providerId?: string | null } | undefined
    }> = []

    conversationService.startSession = (async function patchedStartSession(
      sid: string,
      workDir: string,
      sdkUrl: string,
      options?: { permissionMode?: string; model?: string; effort?: string; thinking?: 'enabled' | 'adaptive' | 'disabled'; providerId?: string | null },
    ) {
      startCalls.push({ sessionId: sid, options })
      return originalStartSession(sid, workDir, sdkUrl, options)
    }) as typeof conversationService.startSession

    const ws = new WebSocket(`${wsUrl}/ws/${sessionId}`)
    const messages: any[] = []
    try {
      await new Promise<void>((resolve, reject) => {
        const timeout = setTimeout(() => {
          reject(new Error(`Timed out waiting for idle runtime switch connection for session ${sessionId}`))
        }, 5000)
        ws.onmessage = (event) => {
          const msg = JSON.parse(event.data as string)
          messages.push(msg)
          if (msg.type === 'connected') {
            clearTimeout(timeout)
            ws.send(JSON.stringify({ type: 'prewarm_session' }))
            resolve()
          }
          if (msg.type === 'error') {
            clearTimeout(timeout)
            reject(new Error(msg.message))
          }
        }
        ws.onerror = () => {
          clearTimeout(timeout)
          reject(new Error(`WebSocket error for idle runtime switch session ${sessionId}`))
        }
      })

      await waitUntil(
        () => startCalls.length === 1 && conversationService.hasSession(sessionId),
        `prewarmed CLI process for idle runtime switch ${sessionId}`,
      )
      await waitUntil(async () => {
        const commandsRes = await fetch(`${baseUrl}/api/sessions/${sessionId}/slash-commands`)
        if (!commandsRes.ok) return false
        const { commands } = await commandsRes.json() as { commands?: Array<{ name: string }> }
        return Array.isArray(commands) && commands.some((command) => command.name === 'help')
      }, `prewarmed slash commands for idle runtime switch ${sessionId}`)

      const switchStartIndex = messages.length
      ws.send(JSON.stringify({
        type: 'set_runtime_config',
        providerId: provider.id,
        modelId: 'idle-sonnet',
      }))

      await waitUntil(
        async () => {
          const switchMessages = messages.slice(switchStartIndex)
          return switchMessages.some((msg) => msg.type === 'runtime_config_applied') &&
            switchMessages.some((msg) => msg.type === 'status' && msg.state === 'idle')
        },
        `idle runtime switch completion for ${sessionId}`,
      )

      expect(startCalls).toHaveLength(2)
      expect(startCalls[1]).toMatchObject({
        sessionId,
        options: {
          providerId: provider.id,
          model: 'idle-sonnet',
        },
      })
      expect(
        messages
          .slice(switchStartIndex)
          .filter((msg) => msg.type === 'status')
          .map((msg) => msg.state),
      ).toEqual(['idle'])
      expect(
        messages
          .slice(switchStartIndex)
          .find((msg) => msg.type === 'runtime_config_applied'),
      ).toMatchObject({
        type: 'runtime_config_applied',
        providerId: provider.id,
        modelId: 'idle-sonnet',
      })
      expect(messages.slice(switchStartIndex).some((msg) => msg.type === 'error')).toBe(false)
    } finally {
      ws.close()
      conversationService.startSession = originalStartSession
      conversationService.stopSession(sessionId)
    }
  }, 20_000)

  it('should clear active turn tracking when sending a user message fails after startup', async () => {
    const providerService = new ProviderService()
    const provider = await providerService.addProvider({
      presetId: 'custom',
      name: 'Provider Send Failure Runtime',
      apiKey: 'key-send-failure-runtime',
      baseUrl: 'http://127.0.0.1:1/anthropic',
      apiFormat: 'anthropic',
      models: {
        main: 'send-failure-main',
        haiku: 'send-failure-haiku',
        sonnet: 'send-failure-sonnet',
        opus: 'send-failure-opus',
      },
    })

    const createRes = await fetch(`${baseUrl}/api/sessions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ workDir: process.cwd() }),
    })
    expect(createRes.status).toBe(201)
    const { sessionId } = await createRes.json() as { sessionId: string }

    const originalStartSession = conversationService.startSession.bind(conversationService)
    const originalSendMessage = conversationService.sendMessage.bind(conversationService)
    const startCalls: Array<{
      sessionId: string
      options: { permissionMode?: string; model?: string; effort?: string; providerId?: string | null } | undefined
    }> = []

    conversationService.startSession = (async function patchedStartSession(
      sid: string,
      workDir: string,
      sdkUrl: string,
      options?: { permissionMode?: string; model?: string; effort?: string; thinking?: 'enabled' | 'adaptive' | 'disabled'; providerId?: string | null },
    ) {
      startCalls.push({ sessionId: sid, options })
      return originalStartSession(sid, workDir, sdkUrl, options)
    }) as typeof conversationService.startSession
    conversationService.sendMessage = (async () => false) as typeof conversationService.sendMessage

    const ws = new WebSocket(`${wsUrl}/ws/${sessionId}`)
    const messages: any[] = []
    let sendFailureIdle = false
    try {
      await new Promise<void>((resolve, reject) => {
        const timeout = setTimeout(() => {
          ws.close()
          reject(new Error(`Timed out waiting for send-failure runtime switch for session ${sessionId}`))
        }, 10_000)

        ws.onmessage = (event) => {
          const msg = JSON.parse(event.data as string)
          messages.push(msg)

          if (msg.type === 'connected') {
            ws.send(JSON.stringify({ type: 'user_message', content: 'send failure active turn cleanup' }))
            return
          }

          if (msg.type === 'error' && msg.code !== 'CLI_NOT_RUNNING') {
            clearTimeout(timeout)
            ws.close()
            reject(new Error(msg.message))
            return
          }

          if (msg.type === 'status' && msg.state === 'idle' && !sendFailureIdle) {
            if (!messages.some((item) => item.type === 'error' && item.code === 'CLI_NOT_RUNNING')) {
              return
            }
            sendFailureIdle = true
            ws.send(JSON.stringify({
              type: 'set_runtime_config',
              providerId: provider.id,
              modelId: 'send-failure-sonnet',
            }))
            return
          }

          if (msg.type === 'status' && msg.state === 'idle' && sendFailureIdle && startCalls.length > 1) {
            clearTimeout(timeout)
            ws.close()
            resolve()
          }
        }

        ws.onerror = () => {
          clearTimeout(timeout)
          reject(new Error(`WebSocket error for send-failure runtime switch session ${sessionId}`))
        }
      })

      expect(startCalls).toHaveLength(2)
      expect(startCalls[1]).toMatchObject({
        sessionId,
        options: {
          providerId: provider.id,
          model: 'send-failure-sonnet',
        },
      })
    } finally {
      ws.close()
      conversationService.startSession = originalStartSession
      conversationService.sendMessage = originalSendMessage
      conversationService.stopSession(sessionId)
    }
  }, 20_000)

  it('should defer runtime model switches until the active turn completes', async () => {
    await withMockStreamDelay(350, async () => {
      const providerService = new ProviderService()
      const providerA = await providerService.addProvider({
        presetId: 'custom',
        name: 'Provider Active Runtime A',
        apiKey: 'key-active-runtime-a',
        baseUrl: 'http://127.0.0.1:1/anthropic',
        apiFormat: 'anthropic',
        models: {
          main: 'active-a-main',
          haiku: 'active-a-haiku',
          sonnet: 'active-a-sonnet',
          opus: 'active-a-opus',
        },
      })
      const providerB = await providerService.addProvider({
        presetId: 'custom',
        name: 'Provider Active Runtime B',
        apiKey: 'key-active-runtime-b',
        baseUrl: 'http://127.0.0.1:1/anthropic',
        apiFormat: 'anthropic',
        models: {
          main: 'active-b-main',
          haiku: 'active-b-haiku',
          sonnet: 'active-b-sonnet',
          opus: 'active-b-opus',
        },
      })

      const createRes = await fetch(`${baseUrl}/api/sessions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ workDir: process.cwd() }),
      })
      expect(createRes.status).toBe(201)
      const { sessionId } = await createRes.json() as { sessionId: string }

      const originalStartSession = conversationService.startSession.bind(conversationService)
      let terminalSdkResultReceived = false
      let restartedBeforeTerminalResult = false
      const originalHandleSdkPayload = conversationService.handleSdkPayload.bind(conversationService)
      const sdkPayloadSpy = spyOn(conversationService, 'handleSdkPayload').mockImplementation((sid, payload, options) => {
        if (sid === sessionId && payload.split('\n').some((line) => {
          try { return JSON.parse(line).type === 'result' } catch { return false }
        })) terminalSdkResultReceived = true
        originalHandleSdkPayload(sid, payload, options)
      })
      const startCalls: Array<{
        sessionId: string
        options: { permissionMode?: string; model?: string; effort?: string; providerId?: string | null } | undefined
      }> = []

      conversationService.startSession = (async function patchedStartSession(
        sid: string,
        workDir: string,
        sdkUrl: string,
        options?: { permissionMode?: string; model?: string; effort?: string; thinking?: 'enabled' | 'adaptive' | 'disabled'; providerId?: string | null },
      ) {
        if (startCalls.length > 0 && !terminalSdkResultReceived) restartedBeforeTerminalResult = true
        startCalls.push({ sessionId: sid, options })
        return originalStartSession(sid, workDir, sdkUrl, options)
      }) as typeof conversationService.startSession

      const ws = new WebSocket(`${wsUrl}/ws/${sessionId}`)
      let switchTriggered = false
      let turnComplete = false
      try {
        await new Promise<void>((resolve, reject) => {
          const timeout = setTimeout(() => {
            ws.close()
            reject(new Error(`Timed out waiting for active-turn runtime switch for session ${sessionId}`))
          }, 10_000)

          ws.onmessage = (event) => {
            const msg = JSON.parse(event.data as string)

            if (msg.type === 'connected') {
              ws.send(JSON.stringify({
                type: 'set_runtime_config',
                providerId: providerA.id,
                modelId: 'active-a-sonnet',
              }))
              ws.send(JSON.stringify({ type: 'user_message', content: 'active turn runtime switch' }))
              return
            }

            if (msg.type === 'error') {
              clearTimeout(timeout)
              ws.close()
              reject(new Error(msg.message))
              return
            }

            if (
              msg.type === 'content_delta' &&
              typeof msg.text === 'string' &&
              msg.text.includes('active turn runtime switch') &&
              !switchTriggered
            ) {
              switchTriggered = true
              ws.send(JSON.stringify({
                type: 'set_runtime_config',
                providerId: providerB.id,
                modelId: 'active-b-opus',
              }))
              return
            }

            if (
              msg.type === 'status' &&
              msg.state === 'idle' &&
              switchTriggered &&
              !turnComplete &&
              startCalls.length > 1
            ) {
              clearTimeout(timeout)
              ws.close()
              reject(new Error('Runtime restarted before the active turn completed'))
              return
            }

            if (msg.type === 'message_complete' && switchTriggered && !turnComplete) {
              turnComplete = true
              // The server may already have restarted by the time this queued
              // client event arrives; ordering is checked at SDK receipt above.
              return
            }

            if (msg.type === 'status' && msg.state === 'idle' && turnComplete) {
              clearTimeout(timeout)
              ws.close()
              resolve()
            }
          }

          ws.onerror = () => {
            clearTimeout(timeout)
            reject(new Error(`WebSocket error for active-turn runtime switch session ${sessionId}`))
          }
        })

        expect(restartedBeforeTerminalResult).toBe(false)
        expect(startCalls).toHaveLength(2)
        expect(startCalls[0]).toMatchObject({
          sessionId,
          options: {
            providerId: providerA.id,
            model: 'active-a-sonnet',
          },
        })
        expect(startCalls[1]).toMatchObject({
          sessionId,
          options: {
            providerId: providerB.id,
            model: 'active-b-opus',
          },
        })
      } finally {
        ws.close()
        sdkPayloadSpy.mockRestore()
        conversationService.startSession = originalStartSession
        conversationService.stopSession(sessionId)
      }
    })
  }, 20_000)

  it('should surface deferred runtime restart failures after the active turn completes', async () => {
    await withMockStreamDelay(350, async () => {
      const providerService = new ProviderService()
      const providerA = await providerService.addProvider({
        presetId: 'custom',
        name: 'Provider Deferred Failure A',
        apiKey: 'key-deferred-failure-a',
        baseUrl: 'http://127.0.0.1:1/anthropic',
        apiFormat: 'anthropic',
        models: {
          main: 'deferred-failure-a-main',
          haiku: 'deferred-failure-a-haiku',
          sonnet: 'deferred-failure-a-sonnet',
          opus: 'deferred-failure-a-opus',
        },
      })
      const providerB = await providerService.addProvider({
        presetId: 'custom',
        name: 'Provider Deferred Failure B',
        apiKey: 'key-deferred-failure-b',
        baseUrl: 'http://127.0.0.1:1/anthropic',
        apiFormat: 'anthropic',
        models: {
          main: 'deferred-failure-b-main',
          haiku: 'deferred-failure-b-haiku',
          sonnet: 'deferred-failure-b-sonnet',
          opus: 'deferred-failure-b-opus',
        },
      })

      const createRes = await fetch(`${baseUrl}/api/sessions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ workDir: process.cwd() }),
      })
      expect(createRes.status).toBe(201)
      const { sessionId } = await createRes.json() as { sessionId: string }

      const originalStartSession = conversationService.startSession.bind(conversationService)
      let terminalSdkResultReceived = false
      let restartedBeforeTerminalResult = false
      const originalHandleSdkPayload = conversationService.handleSdkPayload.bind(conversationService)
      const sdkPayloadSpy = spyOn(conversationService, 'handleSdkPayload').mockImplementation((sid, payload, options) => {
        if (sid === sessionId && payload.split('\n').some((line) => {
          try { return JSON.parse(line).type === 'result' } catch { return false }
        })) terminalSdkResultReceived = true
        originalHandleSdkPayload(sid, payload, options)
      })
      const startCalls: Array<{
        sessionId: string
        options: { permissionMode?: string; model?: string; effort?: string; providerId?: string | null } | undefined
      }> = []

      conversationService.startSession = (async function patchedStartSession(
        sid: string,
        workDir: string,
        sdkUrl: string,
        options?: { permissionMode?: string; model?: string; effort?: string; thinking?: 'enabled' | 'adaptive' | 'disabled'; providerId?: string | null },
      ) {
        if (startCalls.length > 0 && !terminalSdkResultReceived) restartedBeforeTerminalResult = true
        startCalls.push({ sessionId: sid, options })
        if (startCalls.length > 1) {
          throw new Error('deferred restart failed')
        }
        return originalStartSession(sid, workDir, sdkUrl, options)
      }) as typeof conversationService.startSession

      const ws = new WebSocket(`${wsUrl}/ws/${sessionId}`)
      let switchTriggered = false
      let turnComplete = false
      let restartError = false
      try {
        await new Promise<void>((resolve, reject) => {
          const timeout = setTimeout(() => {
            ws.close()
            reject(new Error(`Timed out waiting for deferred restart failure for session ${sessionId}`))
          }, 10_000)

          ws.onmessage = (event) => {
            const msg = JSON.parse(event.data as string)

            if (msg.type === 'connected') {
              ws.send(JSON.stringify({
                type: 'set_runtime_config',
                providerId: providerA.id,
                modelId: 'deferred-failure-a-sonnet',
              }))
              ws.send(JSON.stringify({ type: 'user_message', content: 'deferred runtime restart failure' }))
              return
            }

            if (
              msg.type === 'content_delta' &&
              typeof msg.text === 'string' &&
              msg.text.includes('deferred runtime restart failure') &&
              !switchTriggered
            ) {
              switchTriggered = true
              ws.send(JSON.stringify({
                type: 'set_runtime_config',
                providerId: providerB.id,
                modelId: 'deferred-failure-b-opus',
              }))
              return
            }

            if (msg.type === 'message_complete' && switchTriggered && !turnComplete) {
              turnComplete = true
              // The server may already have restarted by the time this queued
              // client event arrives; ordering is checked at SDK receipt above.
              return
            }

            if (msg.type === 'error') {
              if (!turnComplete) {
                clearTimeout(timeout)
                ws.close()
                reject(new Error(`Deferred restart failed before turn completion: ${msg.message}`))
                return
              }
              restartError = msg.code === 'CLI_RESTART_FAILED' &&
                typeof msg.message === 'string' &&
                msg.message.includes('deferred restart failed')
              return
            }

            if (msg.type === 'status' && msg.state === 'idle' && restartError) {
              clearTimeout(timeout)
              ws.close()
              resolve()
            }
          }

          ws.onerror = () => {
            clearTimeout(timeout)
            reject(new Error(`WebSocket error for deferred restart failure session ${sessionId}`))
          }
        })

        expect(switchTriggered).toBe(true)
        expect(turnComplete).toBe(true)
        expect(restartError).toBe(true)
        expect(restartedBeforeTerminalResult).toBe(false)
        expect(startCalls).toHaveLength(2)
        expect(startCalls[1]).toMatchObject({
          sessionId,
          options: {
            providerId: providerB.id,
            model: 'deferred-failure-b-opus',
          },
        })
      } finally {
        ws.close()
        sdkPayloadSpy.mockRestore()
        conversationService.startSession = originalStartSession
        conversationService.stopSession(sessionId)
      }
    })
  }, 20_000)

  it('should apply a permission change to the running CLI during an active turn', async () => {
    // The switch must land while the turn is still streaming. 350ms left too
    // little headroom on a busy CI runner, where the turn could finish first.
    await withMockStreamDelay(1_500, async () => {
      await fetch(`${baseUrl}/api/permissions/mode`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ mode: 'default' }),
      })

      const createRes = await fetch(`${baseUrl}/api/sessions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ workDir: process.cwd() }),
      })
      expect(createRes.status).toBe(201)
      const { sessionId } = await createRes.json() as { sessionId: string }

      const originalStartSession = conversationService.startSession.bind(conversationService)
      const startCalls: Array<{
        sessionId: string
        options: { permissionMode?: string; model?: string; effort?: string; providerId?: string | null } | undefined
      }> = []

      conversationService.startSession = (async function patchedStartSession(
        sid: string,
        workDir: string,
        sdkUrl: string,
        options?: { permissionMode?: string; model?: string; effort?: string; thinking?: 'enabled' | 'adaptive' | 'disabled'; providerId?: string | null },
      ) {
        startCalls.push({ sessionId: sid, options })
        return originalStartSession(sid, workDir, sdkUrl, options)
      }) as typeof conversationService.startSession

      const ws = new WebSocket(`${wsUrl}/ws/${sessionId}`)
      const events: string[] = []
      let switchTriggered = false
      let midTurnInspectionMode: string | undefined
      try {
        await new Promise<void>((resolve, reject) => {
          const timeout = setTimeout(() => {
            ws.close()
            reject(new Error(`Timed out waiting for active-turn permission switch for session ${sessionId}: ${events.join(',')}`))
          }, 10_000)

          ws.onmessage = async (event) => {
            const msg = JSON.parse(event.data as string)

            if (msg.type === 'connected') {
              ws.send(JSON.stringify({ type: 'user_message', content: 'active turn permission switch' }))
              return
            }

            if (msg.type === 'error') {
              clearTimeout(timeout)
              ws.close()
              reject(new Error(msg.message))
              return
            }

            if (
              msg.type === 'content_delta' &&
              typeof msg.text === 'string' &&
              msg.text.includes('active turn permission switch') &&
              !switchTriggered
            ) {
              switchTriggered = true
              events.push('switch_sent')
              ws.send(JSON.stringify({
                type: 'set_permission_mode',
                mode: 'bypassPermissions',
              }))
              return
            }

            if (msg.type === 'permission_mode_changed' && msg.mode === 'bypassPermissions') {
              events.push('mode_changed')
              if (!events.includes('message_complete')) {
                const inspectionRes = await fetch(`${baseUrl}/api/sessions/${sessionId}/inspection?includeContext=0`)
                const inspectionBody = await inspectionRes.json() as { status?: { permissionMode?: string } }
                midTurnInspectionMode = inspectionBody.status?.permissionMode
              }
              return
            }

            if (msg.type === 'message_complete' && switchTriggered) {
              events.push('message_complete')
              clearTimeout(timeout)
              resolve()
            }
          }

          ws.onerror = () => {
            clearTimeout(timeout)
            reject(new Error(`WebSocket error for active-turn permission switch session ${sessionId}`))
          }
        })

        // The running CLI confirmed the switch before the turn ended, so tool
        // calls later in the same turn are checked under the new mode.
        expect(events).toEqual(['switch_sent', 'mode_changed', 'message_complete'])
        expect(midTurnInspectionMode).toBe('bypassPermissions')
        expect(startCalls).toHaveLength(1)
        expect(startCalls[0]).toMatchObject({
          sessionId,
          options: {
            permissionMode: 'default',
          },
        })
        expect(conversationService.getSessionPermissionMode(sessionId)).toBe('bypassPermissions')
      } finally {
        ws.close()
        conversationService.startSession = originalStartSession
        conversationService.stopSession(sessionId)
        await fetch(`${baseUrl}/api/permissions/mode`, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ mode: 'default' }),
        })
      }
    })
  }, 20_000)

  it('should defer a legacy bypass restart until the active turn completes', async () => {
    await withMockPermissionModeBehavior('unavailable', async () => {
      await withMockStreamDelay(1_500, async () => {
        const createRes = await fetch(`${baseUrl}/api/sessions`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ workDir: process.cwd(), permissionMode: 'default' }),
        })
        expect(createRes.status).toBe(201)
        const { sessionId } = await createRes.json() as { sessionId: string }

        const originalStartSession = conversationService.startSession.bind(conversationService)
        const startModes: Array<string | undefined> = []
        conversationService.startSession = (async function patchedStartSession(
          sid: string,
          workDir: string,
          sdkUrl: string,
          options?: { permissionMode?: string; model?: string; effort?: string; thinking?: 'enabled' | 'adaptive' | 'disabled'; providerId?: string | null },
        ) {
          startModes.push(options?.permissionMode)
          return originalStartSession(sid, workDir, sdkUrl, options)
        }) as typeof conversationService.startSession

        const ws = new WebSocket(`${wsUrl}/ws/${sessionId}`)
        const messages: any[] = []
        let switchTriggered = false
        let midTurnStartModes: Array<string | undefined> | undefined
        try {
          await new Promise<void>((resolve, reject) => {
            const timeout = setTimeout(() => reject(new Error(`Timed out waiting for legacy turn ${sessionId}`)), 10_000)
            ws.onmessage = (event) => {
              const msg = JSON.parse(event.data as string)
              messages.push(msg)
              if (msg.type === 'connected') {
                ws.send(JSON.stringify({ type: 'user_message', content: 'legacy active turn permission switch' }))
                return
              }
              if (
                msg.type === 'content_delta' &&
                typeof msg.text === 'string' &&
                msg.text.includes('legacy active turn permission switch') &&
                !switchTriggered
              ) {
                switchTriggered = true
                ws.send(JSON.stringify({ type: 'set_permission_mode', mode: 'bypassPermissions' }))
                // The mock holds the turn open for 1.5s after this delta; an
                // immediate restart would have started a second CLI by now.
                setTimeout(() => {
                  if (!messages.some((m) => m.type === 'message_complete')) midTurnStartModes = [...startModes]
                }, 400)
                return
              }
              if (msg.type === 'message_complete' && switchTriggered) {
                clearTimeout(timeout)
                resolve()
              }
            }
            ws.onerror = () => {
              clearTimeout(timeout)
              reject(new Error(`WebSocket error for legacy turn ${sessionId}`))
            }
          })
          await waitUntil(
            () => messages.some((msg) =>
              msg.type === 'permission_mode_changed' && msg.mode === 'bypassPermissions'
            ),
            `legacy bypass restart after the turn ${sessionId}`,
          )

          // Restarting mid-turn would have ended the turn the user was watching.
          expect(midTurnStartModes).toEqual(['default'])
          expect(startModes).toEqual(['default', 'bypassPermissions'])
          expect(messages.some((msg) => msg.type === 'error')).toBe(false)
          expect(conversationService.getSessionPermissionMode(sessionId)).toBe('bypassPermissions')
        } finally {
          ws.close()
          conversationService.startSession = originalStartSession
          conversationService.stopSession(sessionId)
        }
      })
    })
  }, 20_000)

  it('should drop a deferred legacy bypass restart when the user switches back mid-turn', async () => {
    await withMockPermissionModeBehavior('unavailable', async () => {
      await withMockStreamDelay(1_500, async () => {
        const createRes = await fetch(`${baseUrl}/api/sessions`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ workDir: process.cwd(), permissionMode: 'default' }),
        })
        expect(createRes.status).toBe(201)
        const { sessionId } = await createRes.json() as { sessionId: string }

        const originalStartSession = conversationService.startSession.bind(conversationService)
        const startModes: Array<string | undefined> = []
        conversationService.startSession = (async function patchedStartSession(
          sid: string,
          workDir: string,
          sdkUrl: string,
          options?: { permissionMode?: string; model?: string; effort?: string; thinking?: 'enabled' | 'adaptive' | 'disabled'; providerId?: string | null },
        ) {
          startModes.push(options?.permissionMode)
          return originalStartSession(sid, workDir, sdkUrl, options)
        }) as typeof conversationService.startSession

        const ws = new WebSocket(`${wsUrl}/ws/${sessionId}`)
        const messages: any[] = []
        let switchTriggered = false
        try {
          await new Promise<void>((resolve, reject) => {
            const timeout = setTimeout(() => reject(new Error(`Timed out waiting for legacy turn ${sessionId}`)), 10_000)
            ws.onmessage = (event) => {
              const msg = JSON.parse(event.data as string)
              messages.push(msg)
              if (msg.type === 'connected') {
                ws.send(JSON.stringify({ type: 'user_message', content: 'legacy switch back mid-turn' }))
                return
              }
              if (
                msg.type === 'content_delta' &&
                typeof msg.text === 'string' &&
                msg.text.includes('legacy switch back mid-turn') &&
                !switchTriggered
              ) {
                switchTriggered = true
                ws.send(JSON.stringify({ type: 'set_permission_mode', mode: 'bypassPermissions' }))
                ws.send(JSON.stringify({ type: 'set_permission_mode', mode: 'default' }))
                return
              }
              if (msg.type === 'message_complete' && switchTriggered) {
                clearTimeout(timeout)
                resolve()
              }
            }
            ws.onerror = () => {
              clearTimeout(timeout)
              reject(new Error(`WebSocket error for legacy turn ${sessionId}`))
            }
          })
          // Give a stale deferred restart the chance to run after the turn.
          await new Promise((resolve) => setTimeout(resolve, 500))

          expect(startModes).toEqual(['default'])
          expect(messages.some((msg) => msg.type === 'permission_mode_changed' && msg.mode === 'bypassPermissions')).toBe(false)
          expect(conversationService.getSessionPermissionMode(sessionId)).toBe('default')
        } finally {
          ws.close()
          conversationService.startSession = originalStartSession
          conversationService.stopSession(sessionId)
        }
      })
    })
  }, 20_000)

  it('should enter bypass permissions without restarting the CLI', async () => {
    await fetch(`${baseUrl}/api/permissions/mode`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ mode: 'default' }),
    })

    const createRes = await fetch(`${baseUrl}/api/sessions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ workDir: process.cwd() }),
    })
    expect(createRes.status).toBe(201)
    const { sessionId } = await createRes.json() as { sessionId: string }

    const originalStartSession = conversationService.startSession.bind(conversationService)
    const startCalls: Array<{
      sessionId: string
      options: { permissionMode?: string; model?: string; effort?: string; providerId?: string | null } | undefined
    }> = []

    conversationService.startSession = (async function patchedStartSession(
      sid: string,
      workDir: string,
      sdkUrl: string,
      options?: { permissionMode?: string; model?: string; effort?: string; thinking?: 'enabled' | 'adaptive' | 'disabled'; providerId?: string | null },
    ) {
      startCalls.push({ sessionId: sid, options })
      return originalStartSession(sid, workDir, sdkUrl, options)
    }) as typeof conversationService.startSession

    const ws = new WebSocket(`${wsUrl}/ws/${sessionId}`)
    const messages: any[] = []
    try {
      await new Promise<void>((resolve, reject) => {
        const timeout = setTimeout(() => {
          reject(new Error(`Timed out waiting for idle permission switch connection for session ${sessionId}`))
        }, 5000)
        ws.onmessage = (event) => {
          const msg = JSON.parse(event.data as string)
          messages.push(msg)
          if (msg.type === 'connected') {
            clearTimeout(timeout)
            ws.send(JSON.stringify({ type: 'prewarm_session' }))
            resolve()
          }
          if (msg.type === 'error') {
            clearTimeout(timeout)
            reject(new Error(msg.message))
          }
        }
        ws.onerror = () => {
          clearTimeout(timeout)
          reject(new Error(`WebSocket error for idle permission switch session ${sessionId}`))
        }
      })

      await waitUntil(
        () => startCalls.length === 1 && conversationService.hasSession(sessionId),
        `prewarmed CLI process for idle permission switch ${sessionId}`,
      )
      await waitUntil(async () => {
        const commandsRes = await fetch(`${baseUrl}/api/sessions/${sessionId}/slash-commands`)
        if (!commandsRes.ok) return false
        const { commands } = await commandsRes.json() as { commands?: Array<{ name: string }> }
        return Array.isArray(commands) && commands.some((command) => command.name === 'help')
      }, `prewarmed slash commands for idle permission switch ${sessionId}`)

      const switchStartIndex = messages.length
      const switchStartedAt = performance.now()
      ws.send(JSON.stringify({
        type: 'set_permission_mode',
        mode: 'bypassPermissions',
      }))

      await waitUntil(
        () => messages.slice(switchStartIndex).some((msg) =>
          msg.type === 'permission_mode_changed' && msg.mode === 'bypassPermissions'
        ),
        `in-process bypass permission switch completion for ${sessionId}`,
      )

      expect(performance.now() - switchStartedAt).toBeLessThan(1_000)
      expect(startCalls).toHaveLength(1)
      expect(
        messages
          .slice(switchStartIndex)
          .some((msg) => msg.type === 'permission_mode_changed' && msg.mode === 'bypassPermissions'),
      ).toBe(true)
      expect(messages.slice(switchStartIndex).some((msg) => msg.type === 'error')).toBe(false)
    } finally {
      ws.close()
      conversationService.startSession = originalStartSession
      conversationService.stopSession(sessionId)
      await fetch(`${baseUrl}/api/permissions/mode`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ mode: 'default' }),
      })
    }
  }, 20_000)

  it('should restart an already-running legacy session only when bypass capability is unavailable', async () => {
    await withMockPermissionModeBehavior('unavailable', async () => {
      const createRes = await fetch(`${baseUrl}/api/sessions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ workDir: process.cwd(), permissionMode: 'default' }),
      })
      expect(createRes.status).toBe(201)
      const { sessionId } = await createRes.json() as { sessionId: string }

      const originalStartSession = conversationService.startSession.bind(conversationService)
      const startModes: Array<string | undefined> = []
      conversationService.startSession = (async function patchedStartSession(
        sid: string,
        workDir: string,
        sdkUrl: string,
        options?: { permissionMode?: string; model?: string; effort?: string; thinking?: 'enabled' | 'adaptive' | 'disabled'; providerId?: string | null },
      ) {
        startModes.push(options?.permissionMode)
        return originalStartSession(sid, workDir, sdkUrl, options)
      }) as typeof conversationService.startSession

      const ws = new WebSocket(`${wsUrl}/ws/${sessionId}`)
      const messages: any[] = []
      try {
        await new Promise<void>((resolve, reject) => {
          const timeout = setTimeout(() => reject(new Error(`Timed out prewarming ${sessionId}`)), 5_000)
          ws.onmessage = (event) => {
            const msg = JSON.parse(event.data as string)
            messages.push(msg)
            if (msg.type === 'connected') {
              clearTimeout(timeout)
              ws.send(JSON.stringify({ type: 'prewarm_session' }))
              resolve()
            }
          }
          ws.onerror = () => {
            clearTimeout(timeout)
            reject(new Error(`WebSocket error prewarming ${sessionId}`))
          }
        })
        await waitUntil(
          () => Boolean((conversationService as any).sessions.get(sessionId)?.sdkSocket),
          `SDK control channel for legacy bypass fallback ${sessionId}`,
        )

        ws.send(JSON.stringify({ type: 'set_permission_mode', mode: 'bypassPermissions' }))
        await waitUntil(
          () => messages.some((msg) =>
            msg.type === 'permission_mode_changed' && msg.mode === 'bypassPermissions'
          ),
          `legacy bypass restart confirmation ${sessionId}`,
        )

        expect(startModes).toEqual(['default', 'bypassPermissions'])
        expect(messages.some((msg) => msg.type === 'error')).toBe(false)
        expect(conversationService.getSessionPermissionMode(sessionId)).toBe('bypassPermissions')
      } finally {
        ws.close()
        conversationService.startSession = originalStartSession
        conversationService.stopSession(sessionId)
      }
    })
  }, 20_000)

  it('should persist permission changes made before the CLI starts', async () => {
    await fetch(`${baseUrl}/api/permissions/mode`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ mode: 'default' }),
    })

    const createRes = await fetch(`${baseUrl}/api/sessions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ workDir: process.cwd(), permissionMode: 'default' }),
    })
    expect(createRes.status).toBe(201)
    const { sessionId } = await createRes.json() as { sessionId: string }

    const originalStartSession = conversationService.startSession.bind(conversationService)
    const startCalls: Array<{
      sessionId: string
      options: { permissionMode?: string; model?: string; effort?: string; providerId?: string | null } | undefined
    }> = []

    conversationService.startSession = (async function patchedStartSession(
      sid: string,
      workDir: string,
      sdkUrl: string,
      options?: { permissionMode?: string; model?: string; effort?: string; thinking?: 'enabled' | 'adaptive' | 'disabled'; providerId?: string | null },
    ) {
      startCalls.push({ sessionId: sid, options })
      return originalStartSession(sid, workDir, sdkUrl, options)
    }) as typeof conversationService.startSession

    const ws = new WebSocket(`${wsUrl}/ws/${sessionId}`)
    const messages: any[] = []
    try {
      await new Promise<void>((resolve, reject) => {
        const timeout = setTimeout(() => {
          reject(new Error(`Timed out waiting for inactive permission switch connection for session ${sessionId}`))
        }, 5000)
        ws.onmessage = (event) => {
          const msg = JSON.parse(event.data as string)
          messages.push(msg)
          if (msg.type === 'connected') {
            clearTimeout(timeout)
            ws.send(JSON.stringify({
              type: 'set_permission_mode',
              mode: 'acceptEdits',
            }))
            resolve()
          }
          if (msg.type === 'error') {
            clearTimeout(timeout)
            reject(new Error(msg.message))
          }
        }
        ws.onerror = () => {
          clearTimeout(timeout)
          reject(new Error(`WebSocket error for inactive permission switch session ${sessionId}`))
        }
      })

      await waitUntil(async () => {
        const res = await fetch(`${baseUrl}/api/sessions/${sessionId}/inspection?includeContext=0`)
        if (!res.ok) return false
        const body = await res.json() as { status?: { permissionMode?: string } }
        return body.status?.permissionMode === 'acceptEdits'
      }, `persisted inactive permission switch for ${sessionId}`)
      expect(messages.some((msg) =>
        msg.type === 'permission_mode_changed' &&
        msg.mode === 'acceptEdits'
      )).toBe(true)

      await new Promise<void>((resolve, reject) => {
        const timeout = setTimeout(() => {
          reject(new Error(`Timed out waiting for first turn after inactive permission switch for session ${sessionId}`))
        }, 10_000)
        ws.onmessage = (event) => {
          const msg = JSON.parse(event.data as string)
          if (msg.type === 'message_complete') {
            clearTimeout(timeout)
            resolve()
          }
          if (msg.type === 'error') {
            clearTimeout(timeout)
            reject(new Error(msg.message))
          }
        }
        ws.send(JSON.stringify({ type: 'user_message', content: 'first turn after permission switch' }))
      })

      expect(startCalls).toHaveLength(1)
      expect(startCalls[0]).toMatchObject({
        sessionId,
        options: {
          permissionMode: 'acceptEdits',
        },
      })
    } finally {
      ws.close()
      conversationService.startSession = originalStartSession
      conversationService.stopSession(sessionId)
      await fetch(`${baseUrl}/api/permissions/mode`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ mode: 'default' }),
      })
    }
  }, 20_000)

  for (const stopDuringTitle of [false, true]) {
    it(`should ${stopDuringTitle ? 'cancel startup' : 'finish the first turn'} after a pending placeholder title save`, async () => {
      const createRes = await fetch(`${baseUrl}/api/sessions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ workDir: process.cwd(), permissionMode: 'acceptEdits' }),
      })
      expect(createRes.status).toBe(201)
      const { sessionId } = await createRes.json() as { sessionId: string }
      const titleStarted = withResolvers<void>()
      const releaseTitle = withResolvers<void>()
      const titleFinished = withResolvers<void>()
      let titlePending = false
      let startupReadDuringTitle = false
      let startupReads = 0
      const originalSaveTitle = titleService.saveAiTitle
      const originalWorkDir = sessionService.getSessionWorkDir.bind(sessionService)
      const titleSpy = spyOn(titleService, 'saveAiTitle').mockImplementation(async (...args) => {
        if (args[0] !== sessionId) return originalSaveTitle(...args)
        titlePending = true
        titleStarted.resolve()
        try {
          await releaseTitle.promise
          return await originalSaveTitle(...args)
        } finally {
          titlePending = false
          titleFinished.resolve()
        }
      })
      const workDirSpy = spyOn(sessionService, 'getSessionWorkDir').mockImplementation(async (sid) => {
        if (sid === sessionId) {
          startupReads++
          startupReadDuringTitle ||= titlePending
        }
        return originalWorkDir(sid)
      })
      const ws = new WebSocket(`${wsUrl}/ws/${sessionId}`)
      const messages: any[] = []
      const connected = withResolvers<void>()
      ws.onmessage = (event) => {
        const message = JSON.parse(event.data as string)
        messages.push(message)
        if (message.type === 'connected') connected.resolve()
      }
      try {
        await connected.promise
        ws.send(JSON.stringify({ type: 'user_message', content: 'first turn after permission switch' }))
        await titleStarted.promise
        if (stopDuringTitle) {
          ws.send(JSON.stringify({ type: 'stop_generation' }))
          await waitUntil(() => messages.some(message => message.type === 'status' && message.state === 'idle'), 'stop while saving placeholder title')
        }
        releaseTitle.resolve()
        await titleFinished.promise
        if (!stopDuringTitle) {
          await waitUntil(() => messages.some(message => message.type === 'message_complete'), 'first turn after placeholder title save')
          expect(conversationService.getSessionPermissionMode(sessionId)).toBe('acceptEdits')
          expect(startupReads).toBeGreaterThan(0)
        } else {
          // Let the handler resume from the completed save before observing it.
          await new Promise<void>(resolve => setImmediate(resolve))
          expect(startupReads).toBe(0)
          expect(conversationService.hasSession(sessionId)).toBe(false)
        }
        expect(startupReadDuringTitle).toBe(false)
        expect(messages.filter(message => message.type === 'error')).toEqual([])
      } finally {
        releaseTitle.resolve()
        ws.close()
        titleSpy.mockRestore()
        workDirSpy.mockRestore()
        conversationService.stopSession(sessionId)
      }
    }, 20_000)
  }

  it('should finish the first turn when saving the placeholder title fails', async () => {
    const sessionId = `title-save-failure-${crypto.randomUUID()}`
    const titleSpy = spyOn(titleService, 'saveAiTitle').mockRejectedValue(new Error('fixture title write failed'))
    try {
      const messages = await runTurnUntilComplete(sessionId, 'continue despite a title write failure')
      expect(titleSpy).toHaveBeenCalled()
      expect(messages.some(message => message.type === 'message_complete')).toBe(true)
      expect(messages.filter(message => message.type === 'error')).toEqual([])
    } finally {
      titleSpy.mockRestore()
      conversationService.stopSession(sessionId)
    }
  })

  it('should switch from bypass permissions back to default without restarting', async () => {
    const createRes = await fetch(`${baseUrl}/api/sessions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ workDir: process.cwd(), permissionMode: 'bypassPermissions' }),
    })
    expect(createRes.status).toBe(201)
    const { sessionId } = await createRes.json() as { sessionId: string }

    const originalStartSession = conversationService.startSession.bind(conversationService)
    const startCalls: Array<{
      sessionId: string
      options: { permissionMode?: string; model?: string; effort?: string; providerId?: string | null } | undefined
    }> = []

    conversationService.startSession = (async function patchedStartSession(
      sid: string,
      workDir: string,
      sdkUrl: string,
      options?: { permissionMode?: string; model?: string; effort?: string; thinking?: 'enabled' | 'adaptive' | 'disabled'; providerId?: string | null },
    ) {
      startCalls.push({ sessionId: sid, options })
      return originalStartSession(sid, workDir, sdkUrl, options)
    }) as typeof conversationService.startSession

    const ws = new WebSocket(`${wsUrl}/ws/${sessionId}`)
    const messages: any[] = []
    try {
      await new Promise<void>((resolve, reject) => {
        const timeout = setTimeout(() => {
          reject(new Error(`Timed out waiting for bypass-to-default permission switch connection for session ${sessionId}`))
        }, 5000)
        ws.onmessage = (event) => {
          const msg = JSON.parse(event.data as string)
          messages.push(msg)
          if (msg.type === 'connected') {
            clearTimeout(timeout)
            ws.send(JSON.stringify({ type: 'prewarm_session' }))
            resolve()
          }
          if (msg.type === 'error') {
            clearTimeout(timeout)
            reject(new Error(msg.message))
          }
        }
        ws.onerror = () => {
          clearTimeout(timeout)
          reject(new Error(`WebSocket error for bypass-to-default permission switch session ${sessionId}`))
        }
      })

      await waitUntil(
        () => startCalls.length === 1 && conversationService.hasSession(sessionId),
        `prewarmed CLI process for bypass-to-default permission switch ${sessionId}`,
      )
      expect(startCalls[0]).toMatchObject({
        sessionId,
        options: {
          permissionMode: 'bypassPermissions',
        },
      })

      const switchStartIndex = messages.length
      ws.send(JSON.stringify({
        type: 'set_permission_mode',
        mode: 'default',
      }))

      await waitUntil(async () => {
        const res = await fetch(`${baseUrl}/api/sessions/${sessionId}/inspection?includeContext=0`)
        if (!res.ok) return false
        const body = await res.json() as { status?: { permissionMode?: string } }
        return body.status?.permissionMode === 'default'
      }, `persisted bypass-to-default permission switch for ${sessionId}`)
      expect(startCalls).toHaveLength(1)
      expect(conversationService.getSessionPermissionMode(sessionId)).toBe('default')
      expect(messages.slice(switchStartIndex).some((msg) => msg.type === 'error')).toBe(false)
    } finally {
      ws.close()
      conversationService.startSession = originalStartSession
      conversationService.stopSession(sessionId)
    }
  }, 20_000)

  it('should confirm a permission switch as soon as the SDK control channel connects', async () => {
    await withMockInitMode('on_first_user', async () => {
      const createRes = await fetch(`${baseUrl}/api/sessions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ workDir: process.cwd(), permissionMode: 'default' }),
      })
      expect(createRes.status).toBe(201)
      const { sessionId } = await createRes.json() as { sessionId: string }
      const ws = new WebSocket(`${wsUrl}/ws/${sessionId}`)

      try {
        await new Promise<void>((resolve, reject) => {
          const timeout = setTimeout(() => {
            reject(new Error(`Timed out connecting startup permission session ${sessionId}`))
          }, 5_000)
          ws.onmessage = (event) => {
            const msg = JSON.parse(event.data as string)
            if (msg.type === 'connected') {
              clearTimeout(timeout)
              ws.send(JSON.stringify({ type: 'prewarm_session' }))
              resolve()
            }
          }
          ws.onerror = () => {
            clearTimeout(timeout)
            reject(new Error(`WebSocket error for startup permission session ${sessionId}`))
          }
        })

        await waitUntil(
          () => Boolean((conversationService as any).sessions.get(sessionId)?.sdkSocket),
          `SDK control channel for startup permission session ${sessionId}`,
        )
        expect(conversationService.getSessionInitMessage(sessionId)).toBeNull()

        const switchStartedAt = performance.now()
        const confirmation = new Promise<'confirmed'>((resolve, reject) => {
          ws.onmessage = (event) => {
            const msg = JSON.parse(event.data as string)
            if (msg.type === 'permission_mode_changed' && msg.mode === 'auto') {
              resolve('confirmed')
            }
            if (msg.type === 'error') {
              reject(new Error(msg.message))
            }
          }
        })
        ws.send(JSON.stringify({ type: 'set_permission_mode', mode: 'auto' }))

        const outcome = await Promise.race([
          confirmation,
          new Promise<'timeout'>((resolve) => setTimeout(() => resolve('timeout'), 1_000)),
        ])

        expect(outcome).toBe('confirmed')
        expect(performance.now() - switchStartedAt).toBeLessThan(1_000)
      } finally {
        ws.close()
        conversationService.stopSession(sessionId)
      }
    })
  }, 10_000)

  it('should not persist or broadcast a rejected auto permission switch', async () => {
    await withMockPermissionModeBehavior('status-before-reject', async () => {
      const createRes = await fetch(`${baseUrl}/api/sessions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ workDir: process.cwd(), permissionMode: 'default' }),
      })
      expect(createRes.status).toBe(201)
      const { sessionId } = await createRes.json() as { sessionId: string }
      const ws = new WebSocket(`${wsUrl}/ws/${sessionId}`)
      const messages: any[] = []

      try {
        await new Promise<void>((resolve, reject) => {
          const timeout = setTimeout(() => {
            reject(new Error(`Timed out connecting rejected auto switch session ${sessionId}`))
          }, 5_000)
          ws.onmessage = (event) => {
            const msg = JSON.parse(event.data as string)
            messages.push(msg)
            if (msg.type === 'connected') {
              clearTimeout(timeout)
              ws.send(JSON.stringify({ type: 'prewarm_session' }))
              resolve()
            }
          }
          ws.onerror = () => {
            clearTimeout(timeout)
            reject(new Error(`WebSocket error for rejected auto switch session ${sessionId}`))
          }
        })

        ws.send(JSON.stringify({
          type: 'user_message',
          content: 'finish a turn before rejected auto switch',
        }))
        await waitUntil(
          () => messages.some((msg) => msg.type === 'message_complete'),
          `completed turn before rejected auto switch ${sessionId}`,
        )
        const switchStartIndex = messages.length
        ws.send(JSON.stringify({ type: 'set_permission_mode', mode: 'auto' }))
        await new Promise((resolve) => setTimeout(resolve, 200))

        const inspectionRes = await fetch(
          `${baseUrl}/api/sessions/${sessionId}/inspection?includeContext=0`,
        )
        expect(inspectionRes.status).toBe(200)
        const inspection = await inspectionRes.json() as {
          status?: { permissionMode?: string }
        }
        expect(inspection.status?.permissionMode).toBe('default')
        expect(
          messages.slice(switchStartIndex).some((msg) =>
            msg.type === 'permission_mode_changed' && msg.mode === 'auto'
          ),
        ).toBe(false)
        expect(
          messages.slice(switchStartIndex).some((msg) =>
            msg.type === 'error' && msg.code === 'PERMISSION_MODE_CHANGE_FAILED'
          ),
        ).toBe(true)
      } finally {
        ws.close()
        conversationService.stopSession(sessionId)
      }
    })
  }, 20_000)

  it('should explicitly persist and broadcast a confirmed mode switch while prewarmed', async () => {
    const createRes = await fetch(`${baseUrl}/api/sessions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ workDir: process.cwd(), permissionMode: 'default' }),
    })
    expect(createRes.status).toBe(201)
    const { sessionId } = await createRes.json() as { sessionId: string }
    const ws = new WebSocket(`${wsUrl}/ws/${sessionId}`)
    const messages: any[] = []

    try {
      await new Promise<void>((resolve, reject) => {
        const timeout = setTimeout(() => reject(new Error(`Timed out prewarming ${sessionId}`)), 5_000)
        ws.onmessage = (event) => {
          const msg = JSON.parse(event.data as string)
          messages.push(msg)
          if (msg.type === 'connected') {
            clearTimeout(timeout)
            ws.send(JSON.stringify({ type: 'prewarm_session' }))
            resolve()
          }
        }
        ws.onerror = () => {
          clearTimeout(timeout)
          reject(new Error(`WebSocket error prewarming ${sessionId}`))
        }
      })
      await waitUntil(
        () => conversationService.hasSession(sessionId),
        `prewarmed session ${sessionId}`,
      )

      const switchStartIndex = messages.length
      ws.send(JSON.stringify({ type: 'set_permission_mode', mode: 'auto' }))
      await waitUntil(
        () => messages.slice(switchStartIndex).some((msg) =>
          msg.type === 'permission_mode_changed' && msg.mode === 'auto'
        ),
        `confirmed prewarm permission switch ${sessionId}`,
      )

      conversationService.stopSession(sessionId)
      const inspectionRes = await fetch(
        `${baseUrl}/api/sessions/${sessionId}/inspection?includeContext=0`,
      )
      const inspection = await inspectionRes.json() as { status?: { permissionMode?: string } }
      expect(inspection.status?.permissionMode).toBe('auto')
    } finally {
      ws.close()
      conversationService.stopSession(sessionId)
    }
  }, 20_000)

  it('should preserve safe permission metadata when a bypass change is rejected', async () => {
    await withMockPermissionModeBehavior('reject', async () => {
      const createRes = await fetch(`${baseUrl}/api/sessions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ workDir: process.cwd(), permissionMode: 'default' }),
      })
      expect(createRes.status).toBe(201)
      const { sessionId } = await createRes.json() as { sessionId: string }
      const ws = new WebSocket(`${wsUrl}/ws/${sessionId}`)
      const messages: any[] = []

      try {
        await new Promise<void>((resolve, reject) => {
          const timeout = setTimeout(() => reject(new Error(`Timed out prewarming ${sessionId}`)), 5_000)
          ws.onmessage = (event) => {
            const msg = JSON.parse(event.data as string)
            messages.push(msg)
            if (msg.type === 'connected') {
              clearTimeout(timeout)
              ws.send(JSON.stringify({ type: 'prewarm_session' }))
              resolve()
            }
          }
          ws.onerror = () => {
            clearTimeout(timeout)
            reject(new Error(`WebSocket error prewarming ${sessionId}`))
          }
        })
        await waitUntil(
          () => Boolean((conversationService as any).sessions.get(sessionId)?.sdkSocket),
          `SDK control channel for rejected bypass change ${sessionId}`,
        )

        ws.send(JSON.stringify({ type: 'set_permission_mode', mode: 'bypassPermissions' }))
        await waitUntil(
          () => messages.some((msg) =>
            msg.type === 'error' && msg.code === 'PERMISSION_MODE_CHANGE_FAILED'
          ),
          `rejected bypass change for ${sessionId}`,
        )

        const inspectionRes = await fetch(
          `${baseUrl}/api/sessions/${sessionId}/inspection?includeContext=0`,
        )
        const inspection = await inspectionRes.json() as { status?: { permissionMode?: string } }
        expect(inspection.status?.permissionMode).toBe('default')
        expect(messages.some((msg) =>
          msg.type === 'permission_mode_changed' && msg.mode === 'bypassPermissions'
        )).toBe(false)
      } finally {
        ws.close()
        conversationService.stopSession(sessionId)
      }
    })
  }, 20_000)

  it('should persist CLI-originated permission-mode broadcasts', async () => {
    const createRes = await fetch(`${baseUrl}/api/sessions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ workDir: process.cwd(), permissionMode: 'default' }),
    })
    expect(createRes.status).toBe(201)
    const { sessionId } = await createRes.json() as { sessionId: string }

    const ws = new WebSocket(`${wsUrl}/ws/${sessionId}`)
    const messages: any[] = []
    try {
      await new Promise<void>((resolve, reject) => {
        const timeout = setTimeout(() => {
          reject(new Error(`Timed out waiting for CLI permission broadcast turn for session ${sessionId}`))
        }, 10_000)
        ws.onmessage = (event) => {
          const msg = JSON.parse(event.data as string)
          messages.push(msg)
          if (msg.type === 'connected') {
            ws.send(JSON.stringify({ type: 'user_message', content: 'turn before CLI permission broadcast' }))
            return
          }
          if (msg.type === 'message_complete') {
            clearTimeout(timeout)
            resolve()
          }
          if (msg.type === 'error') {
            clearTimeout(timeout)
            reject(new Error(msg.message))
          }
        }
        ws.onerror = () => {
          clearTimeout(timeout)
          reject(new Error(`WebSocket error for CLI permission broadcast session ${sessionId}`))
        }
      })
      expect(conversationService.hasSession(sessionId)).toBe(true)

      conversationService.handleSdkPayload(sessionId, `${JSON.stringify({
        type: 'system',
        subtype: 'status',
        status: null,
        permissionMode: 'acceptEdits',
      })}\n`)

      await waitUntil(
        () => messages.some((msg) =>
          msg.type === 'permission_mode_changed' &&
          msg.mode === 'acceptEdits'
        ),
        `forwarded CLI permission broadcast for ${sessionId}`,
      )
      expect(conversationService.getSessionPermissionMode(sessionId)).toBe('acceptEdits')
      await waitUntil(async () => {
        const res = await fetch(`${baseUrl}/api/sessions/${sessionId}/inspection?includeContext=0`)
        if (!res.ok) return false
        const body = await res.json() as { status?: { permissionMode?: string } }
        return body.status?.permissionMode === 'acceptEdits'
      }, `persisted CLI permission broadcast for ${sessionId}`)
    } finally {
      ws.close()
      conversationService.stopSession(sessionId)
    }
  }, 20_000)

  it.each([[undefined, true], ['high', true], [undefined, false], ['high', false]] as const)(
    'should recover a deleted runtime provider with saved effort %s (replayed %s) and acknowledge the effective runtime',
    async (savedEffort, replaySelection) => {
    const providerService = new ProviderService()
    const expectedModelId = savedEffort ? 'current-main[1m]' : 'current-main'
    const settingsService = new SettingsService()
    const previousSettings = await settingsService.getUserSettings()
    const previousManagedSettings = await providerService.getManagedSettings()
    await settingsService.updateUserSettings({ effort: 'medium' })
    await providerService.updateManagedSettings({ model: undefined, modelContext: undefined })
    const activeProvider = await providerService.addProvider({
      presetId: 'custom',
      name: 'Current Valid Provider',
      apiKey: 'key-current-valid',
      baseUrl: 'http://127.0.0.1:1/anthropic',
      apiFormat: 'anthropic',
      ...(savedEffort ? { model1mSupport: { main: true, haiku: false, sonnet: false, opus: false } } : {}),
      models: {
        main: 'current-main',
        haiku: 'current-haiku',
        sonnet: 'current-sonnet',
        opus: 'current-opus',
      },
    })
    await providerService.activateProvider(activeProvider.id)

    const createRes = await fetch(`${baseUrl}/api/sessions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ workDir: process.cwd() }),
    })
    expect(createRes.status).toBe(201)
    const { sessionId } = await createRes.json() as { sessionId: string }

    const staleProviderId = crypto.randomUUID()
    await sessionService.appendSessionMetadata(sessionId, {
      workDir: process.cwd(),
      runtimeProviderId: staleProviderId,
      runtimeModelId: 'stale-model',
      ...(savedEffort ? { effortLevel: savedEffort } : {}),
    })
    const originalStartSession = conversationService.startSession.bind(conversationService)
    const startCalls: Array<{
      sessionId: string
      options: { permissionMode?: string; model?: string; effort?: string; providerId?: string | null } | undefined
    }> = []

    conversationService.startSession = (async function patchedStartSession(
      sid: string,
      workDir: string,
      sdkUrl: string,
      options?: { permissionMode?: string; model?: string; effort?: string; thinking?: 'enabled' | 'adaptive' | 'disabled'; providerId?: string | null },
    ) {
      startCalls.push({ sessionId: sid, options })
      return originalStartSession(sid, workDir, sdkUrl, options)
    }) as typeof conversationService.startSession

    const ws = new WebSocket(`${wsUrl}/ws/${sessionId}`)
    const messages: any[] = []
    try {
      await new Promise<void>((resolve, reject) => {
        const timeout = setTimeout(() => {
          ws.close()
          reject(new Error(`Timed out waiting for stale runtime resume for session ${sessionId}`))
        }, 10_000)

        ws.onmessage = (event) => {
          const msg = JSON.parse(event.data as string)
          messages.push(msg)

          if (msg.type === 'connected') {
            if (replaySelection) {
              // A reconnect can replay the same saved selection more than once.
              for (let replay = 0; replay < 2; replay++) ws.send(JSON.stringify({
                type: 'set_runtime_config',
                providerId: staleProviderId,
                modelId: 'stale-model',
                ...(savedEffort ? { effortLevel: savedEffort } : {}),
              }))
            }
            ws.send(JSON.stringify({ type: 'user_message', content: 'resume old session' }))
            return
          }

          if (msg.type === 'error') {
            clearTimeout(timeout)
            ws.close()
            reject(new Error(msg.message))
            return
          }

          if (msg.type === 'message_complete') {
            clearTimeout(timeout)
            ws.close()
            resolve()
          }
        }

        ws.onerror = () => {
          clearTimeout(timeout)
          reject(new Error(`WebSocket error for stale runtime resume session ${sessionId}`))
        }
      })

      expect(startCalls).toHaveLength(1)
      expect(startCalls[0]).toMatchObject({
        sessionId,
        options: {
          providerId: activeProvider.id,
          model: expectedModelId,
          effort: 'medium',
        },
      })
      if (replaySelection) expect(messages.filter((message) => message.type === 'runtime_config_applied')).toHaveLength(2)
      if (replaySelection) expect(messages.find((message) => message.type === 'runtime_config_applied')).toMatchObject({
        requestedConfig: {
          providerId: staleProviderId,
          modelId: 'stale-model',
          ...(savedEffort ? { effortLevel: savedEffort } : {}),
        },
        providerId: activeProvider.id,
        modelId: expectedModelId,
        effortLevel: 'medium',
      })
      const launchInfo = await sessionService.getSessionLaunchInfo(sessionId)
      expect(launchInfo).toMatchObject({
        runtimeProviderId: activeProvider.id,
        runtimeModelId: expectedModelId,
        effortLevel: 'medium',
      })
      expect(messages.some((msg) => msg.type === 'message_complete')).toBe(true)
    } finally {
      ws.close()
      conversationService.startSession = originalStartSession
      conversationService.stopSession(sessionId)
      await providerService.activateOfficial()
      await providerService.deleteProvider(activeProvider.id)
      await fs.writeFile(path.join(tmpDir, 'settings.json'), JSON.stringify(previousSettings), 'utf-8')
      await providerService.updateManagedSettings({ model: undefined, modelContext: undefined, ...previousManagedSettings })
    }
  }, 20_000)

  it('should normalize saved ChatGPT effort when the restored model no longer supports it', async () => {
    const createRes = await fetch(`${baseUrl}/api/sessions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ workDir: process.cwd() }),
    })
    expect(createRes.status).toBe(201)
    const { sessionId } = await createRes.json() as { sessionId: string }
    await sessionService.appendSessionMetadata(sessionId, {
      workDir: process.cwd(),
      runtimeProviderId: 'openai-official',
      runtimeModelId: 'gpt-5.5',
      effortLevel: 'max',
    })
    const originalStartSession = conversationService.startSession.bind(conversationService)
    const startCalls: Array<{ options?: { model?: string; effort?: string; providerId?: string | null } }> = []
    conversationService.startSession = (async function patchedStartSession(
      sid: string,
      workDir: string,
      sdkUrl: string,
      options?: { permissionMode?: string; model?: string; effort?: string; thinking?: 'enabled' | 'adaptive' | 'disabled'; providerId?: string | null },
    ) {
      startCalls.push({ options })
      return originalStartSession(sid, workDir, sdkUrl, options)
    }) as typeof conversationService.startSession

    try {
      const messages = await runTurn(sessionId, 'resume the saved ChatGPT runtime')
      expect(messages.some((message) => message.type === 'message_complete')).toBe(true)
      expect(startCalls).toHaveLength(1)
      expect(startCalls[0]?.options).toMatchObject({
        providerId: 'openai-official',
        model: 'gpt-5.5',
        effort: 'medium',
      })
      expect(await sessionService.getSessionLaunchInfo(sessionId)).toMatchObject({
        runtimeProviderId: 'openai-official',
        runtimeModelId: 'gpt-5.5',
        effortLevel: 'medium',
      })
    } finally {
      conversationService.startSession = originalStartSession
      conversationService.stopSession(sessionId)
    }
  }, 20_000)

  it('should preserve ChatGPT Official as the active default runtime after restart', async () => {
    const providerService = new ProviderService()
    await providerService.activateProvider('openai-official')

    const createRes = await fetch(`${baseUrl}/api/sessions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ workDir: process.cwd() }),
    })
    expect(createRes.status).toBe(201)
    const { sessionId } = await createRes.json() as { sessionId: string }

    const originalStartSession = conversationService.startSession.bind(conversationService)
    const startCalls: Array<{
      sessionId: string
      options: { permissionMode?: string; model?: string; effort?: string; providerId?: string | null } | undefined
    }> = []

    conversationService.startSession = (async function patchedStartSession(
      sid: string,
      workDir: string,
      sdkUrl: string,
      options?: { permissionMode?: string; model?: string; effort?: string; thinking?: 'enabled' | 'adaptive' | 'disabled'; providerId?: string | null },
    ) {
      startCalls.push({ sessionId: sid, options })
      return originalStartSession(sid, workDir, sdkUrl, options)
    }) as typeof conversationService.startSession

    try {
      const messages = await runTurn(sessionId, 'default ChatGPT Official runtime')

      expect(startCalls).toHaveLength(1)
      expect(startCalls[0]).toMatchObject({
        sessionId,
        options: {
          providerId: 'openai-official',
          model: 'gpt-6-sol',
          effort: 'medium',
        },
      })
      expect(startCalls[0]?.options?.thinking).toBeUndefined()
      expect(messages.some((msg) => msg.type === 'message_complete')).toBe(true)
      await expect(providerService.listProviders()).resolves.toMatchObject({
        activeId: 'openai-official',
      })
    } finally {
      conversationService.startSession = originalStartSession
      conversationService.stopSession(sessionId)
      await providerService.activateOfficial()
    }
  }, 20_000)

  it('should accept xhigh for GPT-5.6 and pass it to the OpenAI runtime', async () => {
    const providerService = new ProviderService()
    await providerService.activateProvider('openai-official')

    const createRes = await fetch(`${baseUrl}/api/sessions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ workDir: process.cwd() }),
    })
    const { sessionId } = await createRes.json() as { sessionId: string }
    const originalStartSession = conversationService.startSession.bind(conversationService)
    const startCalls: Array<{ options?: { model?: string; effort?: string; providerId?: string | null } }> = []
    conversationService.startSession = (async function patchedStartSession(
      sid: string,
      workDir: string,
      sdkUrl: string,
      options?: { permissionMode?: string; model?: string; effort?: string; thinking?: 'enabled' | 'adaptive' | 'disabled'; providerId?: string | null },
    ) {
      startCalls.push({ options })
      return originalStartSession(sid, workDir, sdkUrl, options)
    }) as typeof conversationService.startSession

    try {
      await new Promise<void>((resolve, reject) => {
        const ws = new WebSocket(`${wsUrl}/ws/${sessionId}`)
        const timeout = setTimeout(() => {
          ws.close()
          reject(new Error('Timed out waiting for GPT-5.6 xhigh runtime turn'))
        }, 10_000)

        ws.onmessage = (event) => {
          const message = JSON.parse(event.data as string)
          if (message.type === 'connected') {
            ws.send(JSON.stringify({
              type: 'set_runtime_config',
              providerId: 'openai-official',
              modelId: 'gpt-5.6-sol',
              effortLevel: 'xhigh',
            }))
            ws.send(JSON.stringify({ type: 'user_message', content: 'use xhigh' }))
          } else if (message.type === 'error') {
            clearTimeout(timeout)
            ws.close()
            reject(new Error(message.message))
          } else if (message.type === 'message_complete') {
            clearTimeout(timeout)
            ws.close()
            resolve()
          }
        }
        ws.onerror = () => reject(new Error('WebSocket failed for GPT-5.6 xhigh runtime'))
      })

      expect(startCalls[0]?.options).toMatchObject({
        providerId: 'openai-official',
        model: 'gpt-5.6-sol',
        effort: 'xhigh',
      })
    } finally {
      conversationService.startSession = originalStartSession
      conversationService.stopSession(sessionId)
      await providerService.activateOfficial()
    }
  }, 20_000)

  it('should pass an inherited xhigh effort to a K3 provider without remapping it', async () => {
    const providerService = new ProviderService()
    const provider = await providerService.addProvider({
      presetId: 'kimi',
      name: `Kimi K3 ${crypto.randomUUID()}`,
      apiKey: 'test-kimi-key',
      authStrategy: 'api_key',
      baseUrl: 'https://api.kimi.com/coding/',
      apiFormat: 'anthropic',
      models: {
        main: 'k3',
        haiku: 'k3',
        sonnet: 'k3',
        opus: 'k3',
      },
    })
    const sessionId = `chat-k3-effort-${crypto.randomUUID()}`
    const originalStartSession = conversationService.startSession.bind(conversationService)
    const startCalls: Array<{
      options?: { model?: string; effort?: string; providerId?: string | null }
    }> = []
    conversationService.startSession = (async function patchedStartSession(
      sid: string,
      workDir: string,
      sdkUrl: string,
      options?: { permissionMode?: string; model?: string; effort?: string; thinking?: 'enabled' | 'adaptive' | 'disabled'; providerId?: string | null },
    ) {
      startCalls.push({ options })
      return originalStartSession(sid, workDir, sdkUrl, options)
    }) as typeof conversationService.startSession

    try {
      await new Promise<void>((resolve, reject) => {
        const ws = new WebSocket(`${wsUrl}/ws/${sessionId}`)
        const timeout = setTimeout(() => {
          ws.close()
          reject(new Error('Timed out waiting for K3 runtime turn'))
        }, 10_000)

        ws.onmessage = (event) => {
          const message = JSON.parse(event.data as string)
          if (message.type === 'connected') {
            ws.send(JSON.stringify({
              type: 'set_runtime_config',
              providerId: provider.id,
              modelId: 'k3',
              effortLevel: 'xhigh',
            }))
            ws.send(JSON.stringify({ type: 'user_message', content: 'use K3 xhigh effort' }))
          } else if (message.type === 'error') {
            clearTimeout(timeout)
            ws.close()
            reject(new Error(message.message))
          } else if (message.type === 'message_complete') {
            clearTimeout(timeout)
            ws.close()
            resolve()
          }
        }
        ws.onerror = () => reject(new Error('WebSocket failed for K3 runtime'))
      })

      expect(startCalls.find((call) => call.options?.providerId === provider.id)?.options).toMatchObject({
        providerId: provider.id,
        model: 'k3',
        effort: 'xhigh',
      })
    } finally {
      conversationService.startSession = originalStartSession
      conversationService.stopSession(sessionId)
      await providerService.deleteProvider(provider.id)
    }
  }, 20_000)

  it('should preserve xhigh for an unlisted Claude model on a compatible provider', async () => {
    const providerService = new ProviderService()
    const provider = await providerService.addProvider({
      presetId: 'xuanshuapi',
      name: `XuanShu Claude ${crypto.randomUUID()}`,
      apiKey: 'test-xuanshu-key',
      authStrategy: 'auth_token',
      baseUrl: 'https://www.xuanshuapi.com',
      apiFormat: 'anthropic',
      models: {
        main: 'claude-opus-5',
        haiku: 'claude-haiku-4-5',
        sonnet: 'claude-sonnet-5',
        opus: 'claude-opus-5',
      },
    })
    const sessionId = `chat-claude-effort-${crypto.randomUUID()}`
    const originalStartSession = conversationService.startSession.bind(conversationService)
    const startCalls: Array<{
      options?: { model?: string; effort?: string; providerId?: string | null }
    }> = []
    conversationService.startSession = (async function patchedStartSession(
      sid: string,
      workDir: string,
      sdkUrl: string,
      options?: { permissionMode?: string; model?: string; effort?: string; thinking?: 'enabled' | 'adaptive' | 'disabled'; providerId?: string | null },
    ) {
      startCalls.push({ options })
      return originalStartSession(sid, workDir, sdkUrl, options)
    }) as typeof conversationService.startSession

    try {
      await new Promise<void>((resolve, reject) => {
        const ws = new WebSocket(`${wsUrl}/ws/${sessionId}`)
        const timeout = setTimeout(() => {
          ws.close()
          reject(new Error('Timed out waiting for Claude effort runtime turn'))
        }, 10_000)

        ws.onmessage = (event) => {
          const message = JSON.parse(event.data as string)
          if (message.type === 'connected') {
            ws.send(JSON.stringify({
              type: 'set_runtime_config',
              providerId: provider.id,
              modelId: 'claude-opus-5',
              effortLevel: 'xhigh',
            }))
            ws.send(JSON.stringify({ type: 'user_message', content: 'use Claude xhigh effort' }))
          } else if (message.type === 'error') {
            clearTimeout(timeout)
            ws.close()
            reject(new Error(message.message))
          } else if (message.type === 'message_complete') {
            clearTimeout(timeout)
            ws.close()
            resolve()
          }
        }
        ws.onerror = () => reject(new Error('WebSocket failed for Claude effort runtime'))
      })

      expect(startCalls.at(-1)?.options).toMatchObject({
        providerId: provider.id,
        model: 'claude-opus-5',
        effort: 'xhigh',
      })
    } finally {
      conversationService.startSession = originalStartSession
      conversationService.stopSession(sessionId)
      await providerService.deleteProvider(provider.id)
    }
  }, 20_000)

  it.each(['max', 'not-an-effort'])('should reject an explicitly requested ChatGPT effort %s that the selected model does not support', async (effortLevel) => {
    const sessionId = `chat-openai-invalid-effort-${crypto.randomUUID()}`
    await new Promise<void>((resolve, reject) => {
      const ws = new WebSocket(`${wsUrl}/ws/${sessionId}`)
      const timeout = setTimeout(() => {
        ws.close()
        reject(new Error('Timed out waiting for invalid OpenAI effort rejection'))
      }, 5_000)

      ws.onmessage = (event) => {
        const message = JSON.parse(event.data as string)
        if (message.type === 'connected') {
          ws.send(JSON.stringify({
            type: 'set_runtime_config',
            providerId: 'openai-official',
            modelId: 'gpt-5.5',
            effortLevel,
          }))
        } else if (message.type === 'error') {
          clearTimeout(timeout)
          expect(message).toMatchObject({ code: 'RUNTIME_CONFIG_INVALID' })
          ws.close()
          resolve()
        }
      }
      ws.onerror = () => reject(new Error('WebSocket failed for invalid OpenAI effort'))
    })
  }, 10_000)

  it.each([
    { providerId: null, modelId: '', effortLevel: 'high' },
    { providerId: null, modelId: 'mock-next', effortLevel: 'invalid' },
    { providerId: 'openai-official', modelId: 'gpt-5.5', effortLevel: 'max' },
  ])('does not send queued or subsequent user messages to the old runtime after rejected selection %j', async (invalidSelection) => {
    const createRes = await fetch(`${baseUrl}/api/sessions`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ workDir: process.cwd() }),
    })
    const { sessionId } = await createRes.json() as { sessionId: string }
    let ws = new WebSocket(`${wsUrl}/ws/${sessionId}`)
    const messages: any[] = []
    ws.onmessage = event => messages.push(JSON.parse(String(event.data)))
    const originalSendMessage = conversationService.sendMessage.bind(conversationService)
    const sentContents: string[] = []
    conversationService.sendMessage = (function (sid, content, attachments, options) {
      if (sid === sessionId) sentContents.push(content)
      return originalSendMessage(sid, content, attachments, options)
    }) as typeof conversationService.sendMessage
    const hasTurnOutcome = (since: number) => messages.slice(since).some(message =>
      message.type === 'message_complete' || message.code === 'USER_TURN_FAILED')

    try {
      await waitUntil(() => messages.some(message => message.type === 'connected'), 'runtime rejection connection')
      ws.send(JSON.stringify({ type: 'set_runtime_config', providerId: null, modelId: 'mock-old', effortLevel: 'high' }))
      await waitUntil(() => messages.some(message => message.type === 'runtime_config_applied'), 'original runtime accepted')
      ws.send(JSON.stringify({ type: 'user_message', content: 'warm original runtime' }))
      await waitUntil(() => messages.some(message => message.type === 'message_complete'), 'original runtime completed')

      for (const [index, content] of ['queued after invalid selection', 'retry while selection remains invalid'].entries()) {
        const since = messages.length
        if (index === 0) ws.send(JSON.stringify({ type: 'set_runtime_config', ...invalidSelection }))
        ws.send(JSON.stringify({ type: 'user_message', content }))
        await waitUntil(() => hasTurnOutcome(since), 'rejected runtime user turn settled')
        expect(sentContents).toEqual(['warm original runtime'])
        expect(messages.slice(since)).toContainEqual(expect.objectContaining({ type: 'error', code: 'USER_TURN_FAILED' }))
        expect(messages.slice(since)).toContainEqual({ type: 'status', state: 'idle' })
        expect(conversationService.hasSession(sessionId)).toBe(true)
      }

      ws.send(JSON.stringify({ type: 'set_runtime_config', providerId: null, modelId: 'mock-new', effortLevel: 'medium' }))
      await waitUntil(() => messages.some(message => message.type === 'runtime_config_applied' && message.modelId === 'mock-new'), 'corrected runtime applied')
      const since = messages.length
      ws.send(JSON.stringify({ type: 'user_message', content: 'send with corrected runtime' }))
      await waitUntil(() => hasTurnOutcome(since), 'corrected runtime user turn settled')
      expect(messages.slice(since).some(message => message.type === 'message_complete')).toBe(true)
      expect(sentContents).toEqual(['warm original runtime', 'send with corrected runtime'])
      expect(await sessionService.getSessionLaunchInfo(sessionId)).toMatchObject({ runtimeModelId: 'mock-new', effortLevel: 'medium' })
      const rejectedSince = messages.length
      ws.send(JSON.stringify({ type: 'set_runtime_config', ...invalidSelection }))
      await waitUntil(() => messages.slice(rejectedSince).some(message => message.code === 'RUNTIME_CONFIG_INVALID'), 'another rejected selection')
      const { closeSessionConnection } = await import('../ws/handler.js')
      closeSessionConnection(sessionId)
      const reconnectSince = messages.length
      ws = new WebSocket(`${wsUrl}/ws/${sessionId}`)
      ws.onmessage = event => messages.push(JSON.parse(String(event.data)))
      await waitUntil(() => messages.slice(reconnectSince).some(message => message.type === 'connected'), 'connection after cleanup')
      ws.send(JSON.stringify({ type: 'user_message', content: 'send after session cleanup' }))
      await waitUntil(() => hasTurnOutcome(reconnectSince), 'turn after cleanup settled')
      expect(messages.slice(reconnectSince).some(message => message.type === 'message_complete')).toBe(true)
      expect(sentContents).toEqual(['warm original runtime', 'send with corrected runtime', 'send after session cleanup'])
    } finally {
      ws.close()
      conversationService.sendMessage = originalSendMessage
      conversationService.stopSession(sessionId)
    }
  }, 20_000)

  it('should reject unsupported GLM 5.3 standard API effort aliases', async () => {
    const providerService = new ProviderService()
    const provider = await providerService.addProvider({
      presetId: 'zhipuglm',
      name: `Zhipu GLM 5.3 ${crypto.randomUUID()}`,
      apiKey: 'test-zhipu-key',
      authStrategy: 'auth_token',
      baseUrl: 'https://open.bigmodel.cn/api/anthropic',
      apiFormat: 'anthropic',
      models: {
        main: 'glm-5.3-flash[1m]',
        haiku: 'glm-5.3-flash[1m]',
        sonnet: 'glm-5.3[1m]',
        opus: 'glm-5.3[1m]',
      },
    })
    const sessionId = `chat-glm-5-3-invalid-effort-${crypto.randomUUID()}`

    try {
      await new Promise<void>((resolve, reject) => {
        const ws = new WebSocket(`${wsUrl}/ws/${sessionId}`)
        const timeout = setTimeout(() => {
          ws.close()
          reject(new Error('Timed out waiting for invalid GLM 5.3 effort rejection'))
        }, 5_000)

        ws.onmessage = (event) => {
          const message = JSON.parse(event.data as string)
          if (message.type === 'connected') {
            ws.send(JSON.stringify({
              type: 'set_runtime_config',
              providerId: provider.id,
              modelId: 'glm-5.3-flash[1m]',
              effortLevel: 'medium',
            }))
          } else if (message.type === 'error') {
            clearTimeout(timeout)
            expect(message).toMatchObject({ code: 'RUNTIME_CONFIG_INVALID' })
            ws.close()
            resolve()
          }
        }
        ws.onerror = () => reject(new Error('WebSocket failed for invalid GLM 5.3 effort'))
      })
    } finally {
      conversationService.stopSession(sessionId)
      await providerService.deleteProvider(provider.id)
    }
  }, 10_000)

  it('should resume streaming to a reconnected client during an active turn', async () => {
    await withMockStreamDelay(150, async () => {
      const sessionId = `chat-reconnect-${crypto.randomUUID()}`
      const firstMessages: any[] = []
      const secondMessages: any[] = []

      await new Promise<void>((resolve, reject) => {
        let reconnected = false
        let ws2: WebSocket | null = null
        const timeout = setTimeout(() => {
          ws2?.close()
          reject(new Error(`Timed out waiting for reconnect completion for session ${sessionId}`))
        }, 10_000)

        const cleanup = () => {
          clearTimeout(timeout)
          ws2?.close()
          resolve()
        }

        const handleFailure = (message: string) => {
          clearTimeout(timeout)
          ws2?.close()
          reject(new Error(message))
        }

        const ws1 = new WebSocket(`${wsUrl}/ws/${sessionId}`)
        ws1.onmessage = (event) => {
          const msg = JSON.parse(event.data as string)
          firstMessages.push(msg)

          if (msg.type === 'connected') {
            ws1.send(JSON.stringify({ type: 'user_message', content: 'MOCK_RECONNECT_GATE resume after reconnect' }))
            return
          }

          if (msg.type === 'thinking' && !reconnected) {
            reconnected = true
            ws1.onclose = () => {
              ws2 = new WebSocket(`${wsUrl}/ws/${sessionId}`)
              ws2.onmessage = (reconnectEvent) => {
                const reconnectMsg = JSON.parse(reconnectEvent.data as string)
                secondMessages.push(reconnectMsg)
                if (reconnectMsg.type === 'connected') {
                  void conversationService.requestControl(sessionId, {
                    subtype: 'mock_release_reconnect_stream',
                  }).catch(error => handleFailure(String(error)))
                }
                if (reconnectMsg.type === 'error') {
                  handleFailure(reconnectMsg.message)
                  return
                }
                if (reconnectMsg.type === 'message_complete') {
                  cleanup()
                }
              }
              ws2.onerror = () => handleFailure(`WebSocket reconnect error for session ${sessionId}`)
            }
            ws1.close()
          }
        }

        ws1.onerror = () => handleFailure(`Initial WebSocket error for session ${sessionId}`)
      })

      expect(firstMessages.some((msg) => msg.type === 'thinking')).toBe(true)
      expect(secondMessages.some((msg) => msg.type === 'connected')).toBe(true)
      expect(secondMessages.some((msg) => msg.type === 'content_delta')).toBe(true)
      expect(secondMessages.some((msg) => msg.type === 'message_complete')).toBe(true)
    })
  })

  it('should reconcile an idle turn that completed while the client was disconnected', async () => {
    await withMockStreamDelay(75, async () => {
      const sessionId = `chat-reconnect-completed-${crypto.randomUUID()}`
      const firstMessages: any[] = []
      const reconnectMessages: any[] = []
      let firstSocket: WebSocket | null = null
      let reconnectSocket: WebSocket | null = null

      try {
        await new Promise<void>((resolve, reject) => {
          const timeout = setTimeout(() => {
            reject(new Error(`Timed out waiting for disconnected completion for session ${sessionId}`))
          }, 10_000)

          const fail = (error: unknown) => {
            clearTimeout(timeout)
            reject(error instanceof Error ? error : new Error(String(error)))
          }

          firstSocket = new WebSocket(`${wsUrl}/ws/${sessionId}`)
          firstSocket.onmessage = (event) => {
            const message = JSON.parse(event.data as string)
            firstMessages.push(message)
            if (message.type === 'connected') {
              firstSocket?.send(JSON.stringify({
                type: 'user_message',
                content: 'finish while disconnected',
              }))
              return
            }
            if (message.type !== 'thinking') return

            firstSocket?.close()
            void (async () => {
              const deadline = Date.now() + 5_000
              while (
                Date.now() < deadline &&
                !conversationService.getRecentSdkMessages(sessionId).some(
                  (entry) => entry?.type === 'result',
                )
              ) {
                await new Promise((pollResolve) => setTimeout(pollResolve, 25))
              }
              if (!conversationService.getRecentSdkMessages(sessionId).some(
                (entry) => entry?.type === 'result',
              )) {
                fail(new Error(`CLI did not finish while disconnected for session ${sessionId}`))
                return
              }

              reconnectSocket = new WebSocket(`${wsUrl}/ws/${sessionId}`)
              reconnectSocket.onmessage = (reconnectEvent) => {
                const reconnectMessage = JSON.parse(reconnectEvent.data as string)
                reconnectMessages.push(reconnectMessage)
                if (reconnectMessage.type === 'connected') {
                  reconnectSocket?.send(JSON.stringify({ type: 'sync_state' }))
                  return
                }
                if (
                  reconnectMessage.type === 'session_state' &&
                  reconnectMessage.turnState === 'idle'
                ) {
                  clearTimeout(timeout)
                  resolve()
                }
              }
              reconnectSocket.onerror = () => fail(
                new Error(`Reconnect WebSocket error for session ${sessionId}`),
              )
            })().catch(fail)
          }
          firstSocket.onerror = () => fail(
            new Error(`Initial WebSocket error for session ${sessionId}`),
          )
        })

        expect(firstMessages.some((message) => message.type === 'thinking')).toBe(true)
        expect(reconnectMessages).toContainEqual({
          type: 'session_state',
          turnState: 'idle',
          activeBackgroundTaskIds: [],
        })
        expect(reconnectMessages.some((message) => message.type === 'message_complete')).toBe(false)
      } finally {
        firstSocket?.close()
        reconnectSocket?.close()
        conversationService.stopSession(sessionId)
      }
    })
  })

  it('should stream one active turn to multiple connected clients', async () => {
    await withMockStreamDelay(150, async () => {
      const sessionId = `chat-multi-client-${crypto.randomUUID()}`
      const firstMessages: any[] = []
      const secondMessages: any[] = []

      await new Promise<void>((resolve, reject) => {
        let secondConnected = false
        let firstComplete = false
        let secondComplete = false
        let ws2: WebSocket | null = null

        const timeout = setTimeout(() => {
          ws1.close()
          ws2?.close()
          reject(new Error(`Timed out waiting for both clients to complete for session ${sessionId}`))
        }, 10_000)

        const cleanup = () => {
          if (!firstComplete || !secondComplete) return
          clearTimeout(timeout)
          ws1.close()
          ws2?.close()
          resolve()
        }

        const handleFailure = (message: string) => {
          clearTimeout(timeout)
          ws1.close()
          ws2?.close()
          reject(new Error(message))
        }

        const ws1 = new WebSocket(`${wsUrl}/ws/${sessionId}`)
        ws1.onmessage = (event) => {
          const msg = JSON.parse(event.data as string)
          firstMessages.push(msg)

          if (msg.type === 'connected') {
            ws1.send(JSON.stringify({ type: 'user_message', content: 'multi client stream' }))
            return
          }

          if (msg.type === 'thinking' && !secondConnected) {
            secondConnected = true
            ws2 = new WebSocket(`${wsUrl}/ws/${sessionId}`)
            ws2.onmessage = (secondEvent) => {
              const secondMsg = JSON.parse(secondEvent.data as string)
              secondMessages.push(secondMsg)
              if (secondMsg.type === 'error') {
                handleFailure(secondMsg.message)
                return
              }
              if (secondMsg.type === 'message_complete') {
                secondComplete = true
                cleanup()
              }
            }
            ws2.onerror = () => handleFailure(`Second WebSocket error for session ${sessionId}`)
          }

          if (msg.type === 'message_complete') {
            firstComplete = true
            cleanup()
          }
        }

        ws1.onerror = () => handleFailure(`First WebSocket error for session ${sessionId}`)
      })

      expect(firstMessages.some((msg) => msg.type === 'content_delta')).toBe(true)
      expect(firstMessages.some((msg) => msg.type === 'message_complete')).toBe(true)
      expect(secondMessages.some((msg) => msg.type === 'connected')).toBe(true)
      expect(secondMessages.some((msg) => msg.type === 'content_delta')).toBe(true)
      expect(secondMessages.some((msg) => msg.type === 'message_complete')).toBe(true)
    })
  })

  it('should keep using the selected runtime config across the whole session until changed', async () => {
    const providerService = new ProviderService()
    const providerA = await providerService.addProvider({
      presetId: 'custom',
      name: 'Provider A',
      apiKey: 'key-a',
      baseUrl: 'http://127.0.0.1:1/anthropic',
      apiFormat: 'anthropic',
      models: {
        main: 'deepseek-v4-pro',
        haiku: 'deepseek-v4-flash',
        sonnet: 'deepseek-v4-pro',
        opus: 'deepseek-v4-pro',
      },
    })
    const providerB = await providerService.addProvider({
      presetId: 'custom',
      name: 'Provider B',
      apiKey: 'key-b',
      baseUrl: 'http://127.0.0.1:1/anthropic',
      apiFormat: 'anthropic',
      models: {
        main: 'k3',
        haiku: 'k3',
        sonnet: 'k3',
        opus: 'k3',
      },
    })

    const createRes = await fetch(`${baseUrl}/api/sessions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ workDir: process.cwd() }),
    })
    expect(createRes.status).toBe(201)
    const { sessionId } = await createRes.json() as { sessionId: string }

    const originalStartSession = conversationService.startSession.bind(conversationService)
    const startCalls: Array<{
      sessionId: string
      options: { permissionMode?: string; model?: string; effort?: string; providerId?: string | null } | undefined
    }> = []

    conversationService.startSession = (async function patchedStartSession(
      sid: string,
      workDir: string,
      sdkUrl: string,
      options?: { permissionMode?: string; model?: string; effort?: string; thinking?: 'enabled' | 'adaptive' | 'disabled'; providerId?: string | null },
    ) {
      startCalls.push({ sessionId: sid, options })
      return originalStartSession(sid, workDir, sdkUrl, options)
    }) as typeof conversationService.startSession

    try {
      const ws = new WebSocket(`${wsUrl}/ws/${sessionId}`)
      let phase: 'boot' | 'turn1' | 'switching' | 'turn2' | 'turn3' | 'done' = 'boot'
      let switchingTriggered = false

      await new Promise<void>((resolve, reject) => {
        const timeout = setTimeout(() => {
          ws.close()
          reject(new Error(`Timed out waiting for runtime persistence flow for session ${sessionId}`))
        }, 15_000)

        ws.onmessage = (event) => {
          const msg = JSON.parse(event.data as string)

          if (msg.type === 'connected' && phase === 'boot') {
            ws.send(JSON.stringify({
              type: 'set_runtime_config',
              providerId: providerA.id,
              modelId: 'deepseek-v4-pro',
              effortLevel: 'medium',
            }))
            ws.send(JSON.stringify({ type: 'user_message', content: 'first turn' }))
            phase = 'turn1'
            return
          }

          if (msg.type === 'error') {
            clearTimeout(timeout)
            ws.close()
            reject(new Error(msg.message))
            return
          }

          if (msg.type === 'message_complete' && phase === 'turn1' && !switchingTriggered) {
            switchingTriggered = true
            phase = 'switching'
            ws.send(JSON.stringify({
              type: 'set_runtime_config',
              providerId: providerB.id,
              modelId: 'k3',
              effortLevel: 'max',
            }))
            return
          }

          if (
            msg.type === 'status' &&
            msg.state === 'idle' &&
            phase === 'switching'
          ) {
            ws.send(JSON.stringify({ type: 'user_message', content: 'second turn' }))
            phase = 'turn2'
            return
          }

          if (msg.type === 'message_complete' && phase === 'turn2') {
            ws.send(JSON.stringify({ type: 'user_message', content: 'third turn' }))
            phase = 'turn3'
            return
          }

          if (msg.type === 'message_complete' && phase === 'turn3') {
            clearTimeout(timeout)
            phase = 'done'
            ws.close()
            resolve()
          }
        }

        ws.onerror = () => {
          reject(new Error(`WebSocket error for runtime persistence session ${sessionId}`))
        }
      })

      expect(startCalls).toHaveLength(2)
      expect(startCalls[0]).toMatchObject({
        sessionId,
        options: {
          providerId: providerA.id,
          model: 'deepseek-v4-pro',
          effort: 'medium',
        },
      })
      expect(startCalls[1]).toMatchObject({
        sessionId,
        options: {
          providerId: providerB.id,
          model: 'k3',
          effort: 'max',
        },
      })
    } finally {
      conversationService.startSession = originalStartSession
      conversationService.stopSession(sessionId)
    }
  }, 20_000)

  it('should wait for an in-flight runtime restart before sending the next user turn', async () => {
    const providerService = new ProviderService()
    const providerA = await providerService.addProvider({
      presetId: 'custom',
      name: 'Provider Restart A',
      apiKey: 'key-a',
      baseUrl: 'http://127.0.0.1:1/anthropic',
      apiFormat: 'anthropic',
      models: {
        main: 'restart-a-main',
        haiku: 'restart-a-haiku',
        sonnet: 'restart-a-sonnet',
        opus: 'restart-a-opus',
      },
    })
    const providerB = await providerService.addProvider({
      presetId: 'custom',
      name: 'Provider Restart B',
      apiKey: 'key-b',
      baseUrl: 'http://127.0.0.1:1/anthropic',
      apiFormat: 'anthropic',
      models: {
        main: 'restart-b-main',
        haiku: 'restart-b-haiku',
        sonnet: 'restart-b-sonnet',
        opus: 'restart-b-opus',
      },
    })

    const createRes = await fetch(`${baseUrl}/api/sessions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ workDir: process.cwd() }),
    })
    expect(createRes.status).toBe(201)
    const { sessionId } = await createRes.json() as { sessionId: string }

    const originalStartSession = conversationService.startSession.bind(conversationService)
    const startCalls: Array<{
      sessionId: string
      options: { permissionMode?: string; model?: string; effort?: string; providerId?: string | null } | undefined
    }> = []

    conversationService.startSession = (async function patchedStartSession(
      sid: string,
      workDir: string,
      sdkUrl: string,
      options?: { permissionMode?: string; model?: string; effort?: string; thinking?: 'enabled' | 'adaptive' | 'disabled'; providerId?: string | null },
    ) {
      startCalls.push({ sessionId: sid, options })
      return originalStartSession(sid, workDir, sdkUrl, options)
    }) as typeof conversationService.startSession

    try {
      const ws = new WebSocket(`${wsUrl}/ws/${sessionId}`)
      let phase: 'boot' | 'turn1' | 'turn2' | 'turn3' | 'done' = 'boot'

      await new Promise<void>((resolve, reject) => {
        const timeout = setTimeout(() => {
          ws.close()
          reject(new Error(`Timed out waiting for runtime restart synchronization flow for session ${sessionId}`))
        }, 15_000)

        ws.onmessage = (event) => {
          const msg = JSON.parse(event.data as string)

          if (msg.type === 'connected' && phase === 'boot') {
            ws.send(JSON.stringify({
              type: 'set_runtime_config',
              providerId: providerA.id,
              modelId: 'restart-a-sonnet',
            }))
            ws.send(JSON.stringify({ type: 'user_message', content: 'first turn' }))
            phase = 'turn1'
            return
          }

          if (msg.type === 'error') {
            clearTimeout(timeout)
            ws.close()
            reject(new Error(msg.message))
            return
          }

          if (msg.type === 'message_complete' && phase === 'turn1') {
            ws.send(JSON.stringify({
              type: 'set_runtime_config',
              providerId: providerB.id,
              modelId: 'restart-b-opus',
            }))
            ws.send(JSON.stringify({ type: 'user_message', content: 'second turn immediately after switch' }))
            phase = 'turn2'
            return
          }

          if (msg.type === 'message_complete' && phase === 'turn2') {
            ws.send(JSON.stringify({ type: 'user_message', content: 'third turn should reuse restarted runtime' }))
            phase = 'turn3'
            return
          }

          if (msg.type === 'message_complete' && phase === 'turn3') {
            clearTimeout(timeout)
            phase = 'done'
            ws.close()
            resolve()
          }
        }

        ws.onerror = () => {
          reject(new Error(`WebSocket error for runtime restart synchronization session ${sessionId}`))
        }
      })

      expect(startCalls).toHaveLength(2)
      expect(startCalls[0]).toMatchObject({
        sessionId,
        options: {
          providerId: providerA.id,
          model: 'restart-a-sonnet',
        },
      })
      expect(startCalls[1]).toMatchObject({
        sessionId,
        options: {
          providerId: providerB.id,
          model: 'restart-b-opus',
        },
      })
    } finally {
      conversationService.startSession = originalStartSession
      conversationService.stopSession(sessionId)
    }
  }, 20_000)

  it('should wait for an in-flight permission change before sending the next user turn', async () => {
    await fetch(`${baseUrl}/api/permissions/mode`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ mode: 'default' }),
    })

    const createRes = await fetch(`${baseUrl}/api/sessions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ workDir: process.cwd() }),
    })
    expect(createRes.status).toBe(201)
    const { sessionId } = await createRes.json() as { sessionId: string }

    const originalStartSession = conversationService.startSession.bind(conversationService)
    const originalSendMessage = conversationService.sendMessage.bind(conversationService)
    const startCalls: Array<{
      sessionId: string
      options: { permissionMode?: string; model?: string; effort?: string; providerId?: string | null } | undefined
    }> = []
    const sendCalls: Array<{
      content: string
      startCallCount: number
      permissionMode: string
    }> = []

    conversationService.startSession = (async function patchedStartSession(
      sid: string,
      workDir: string,
      sdkUrl: string,
      options?: { permissionMode?: string; model?: string; effort?: string; thinking?: 'enabled' | 'adaptive' | 'disabled'; providerId?: string | null },
    ) {
      startCalls.push({ sessionId: sid, options })
      return originalStartSession(sid, workDir, sdkUrl, options)
    }) as typeof conversationService.startSession

    conversationService.sendMessage = (function patchedSendMessage(
      sid: string,
      content: string,
      attachments?: any,
    ) {
      sendCalls.push({
        content,
        startCallCount: startCalls.length,
        permissionMode: conversationService.getSessionPermissionMode(sid),
      })
      return originalSendMessage(sid, content, attachments)
    }) as typeof conversationService.sendMessage

    try {
      const ws = new WebSocket(`${wsUrl}/ws/${sessionId}`)
      let phase: 'boot' | 'turn1' | 'turn2' | 'done' = 'boot'

      await new Promise<void>((resolve, reject) => {
        const timeout = setTimeout(() => {
          ws.close()
          reject(new Error(`Timed out waiting for permission restart synchronization flow for session ${sessionId}`))
        }, 15_000)

        ws.onmessage = (event) => {
          const msg = JSON.parse(event.data as string)

          if (msg.type === 'connected' && phase === 'boot') {
            ws.send(JSON.stringify({ type: 'user_message', content: 'first turn before permission switch' }))
            phase = 'turn1'
            return
          }

          if (msg.type === 'error') {
            clearTimeout(timeout)
            ws.close()
            reject(new Error(msg.message))
            return
          }

          if (msg.type === 'message_complete' && phase === 'turn1') {
            ws.send(JSON.stringify({
              type: 'set_permission_mode',
              mode: 'bypassPermissions',
            }))
            ws.send(JSON.stringify({ type: 'user_message', content: 'second turn immediately after permission switch' }))
            phase = 'turn2'
            return
          }

          if (msg.type === 'message_complete' && phase === 'turn2') {
            clearTimeout(timeout)
            phase = 'done'
            ws.close()
            resolve()
          }
        }

        ws.onerror = () => {
          reject(new Error(`WebSocket error for permission restart synchronization session ${sessionId}`))
        }
      })

      expect(startCalls).toHaveLength(1)
      expect(startCalls[0]).toMatchObject({
        sessionId,
        options: {
          permissionMode: 'default',
        },
      })
      expect(sendCalls).toMatchObject([
        {
          content: 'first turn before permission switch',
          startCallCount: 1,
          permissionMode: 'default',
        },
        {
          content: 'second turn immediately after permission switch',
          startCallCount: 1,
          permissionMode: 'bypassPermissions',
        },
      ])
    } finally {
      conversationService.startSession = originalStartSession
      conversationService.sendMessage = originalSendMessage
      conversationService.stopSession(sessionId)
      await fetch(`${baseUrl}/api/permissions/mode`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ mode: 'default' }),
      })
    }
  }, 20_000)

  it('should persist a completed turn before a runtime restart resumes the next turn (#1033)', async () => {
    const requestBodies: Array<Record<string, any>> = []
    const sseEvent = (event: string, data: unknown) =>
      `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`
    const upstream = Bun.serve({
      hostname: '127.0.0.1',
      port: 0,
      async fetch(request) {
        const body = await request.json() as Record<string, any>
        requestBodies.push(body)
        const serialized = JSON.stringify(body)
        const responseText = serialized.includes('SECOND_TURN_1033')
          ? 'SECOND_REPLY_1033'
          : serialized.includes('FIRST_TURN_1033')
            ? 'FIRST_REPLY_1033'
            : 'AUXILIARY_REPLY_1033'
        const responseBody = [
          sseEvent('message_start', {
            type: 'message_start',
            message: {
              id: `msg_${requestBodies.length}`,
              type: 'message',
              role: 'assistant',
              model: 'resume-model',
              content: [],
              stop_reason: null,
              stop_sequence: null,
              usage: { input_tokens: 10, output_tokens: 0 },
            },
          }),
          sseEvent('content_block_start', {
            type: 'content_block_start',
            index: 0,
            content_block: { type: 'text', text: '' },
          }),
          sseEvent('content_block_delta', {
            type: 'content_block_delta',
            index: 0,
            delta: { type: 'text_delta', text: responseText },
          }),
          sseEvent('content_block_stop', { type: 'content_block_stop', index: 0 }),
          sseEvent('message_delta', {
            type: 'message_delta',
            delta: { stop_reason: 'end_turn', stop_sequence: null },
            usage: { output_tokens: 3 },
          }),
          sseEvent('message_stop', { type: 'message_stop' }),
        ].join('')
        return new Response(responseBody, {
          headers: { 'Content-Type': 'text/event-stream' },
        })
      },
    })
    const providerService = new ProviderService()
    const provider = await providerService.addProvider({
      presetId: 'custom',
      name: 'Issue 1033 resume provider',
      apiKey: 'loopback-test-key',
      baseUrl: `http://127.0.0.1:${upstream.port}`,
      apiFormat: 'anthropic',
      models: {
        main: 'resume-model-a',
        haiku: 'resume-model-a',
        sonnet: 'resume-model-a',
        opus: 'resume-model-a',
      },
    })
    await providerService.activateProvider(provider.id)

    const workDir = await fs.mkdtemp(path.join(os.tmpdir(), 'issue-1033-resume-'))
    const originalCliPathForTest = process.env.CLAUDE_CLI_PATH
    const originalResumeTranscriptPath = process.env.MOCK_SDK_RESUME_TRANSCRIPT_PATH
    const originalResumeUpstreamUrl = process.env.MOCK_SDK_RESUME_UPSTREAM_URL
    const originalStartSession = conversationService.startSession.bind(conversationService)
    const launchTranscriptCounts: number[] = []
    let sessionId: string | undefined
    let transcriptAtFirstCompletion = ''

    process.env.CLAUDE_CLI_PATH = fileURLToPath(
      new URL('./fixtures/mock-sdk-cli.ts', import.meta.url),
    )
    conversationService.startSession = (async function patchedStartSession(
      sid: string,
      sessionWorkDir: string,
      sdkUrl: string,
      options?: { permissionMode?: string; model?: string; effort?: string; thinking?: 'enabled' | 'adaptive' | 'disabled'; providerId?: string | null },
    ) {
      const launchInfo = await sessionService.getSessionLaunchInfo(sid)
      launchTranscriptCounts.push(launchInfo?.transcriptMessageCount ?? 0)
      return originalStartSession(sid, sessionWorkDir, sdkUrl, options)
    }) as typeof conversationService.startSession

    try {
      const createRes = await fetch(`${baseUrl}/api/sessions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ workDir }),
      })
      expect(createRes.status).toBe(201)
      ;({ sessionId } = await createRes.json() as { sessionId: string })
      const transcriptPath = (await sessionService.findSessionFile(sessionId))?.filePath
      expect(transcriptPath).toBeTruthy()
      process.env.MOCK_SDK_RESUME_TRANSCRIPT_PATH = transcriptPath!
      process.env.MOCK_SDK_RESUME_UPSTREAM_URL = `http://127.0.0.1:${upstream.port}/v1/messages`

      const ws = new WebSocket(`${wsUrl}/ws/${sessionId}`)
      let phase: 'boot' | 'first' | 'switching' | 'second' | 'done' = 'boot'
      await new Promise<void>((resolve, reject) => {
        const timeout = setTimeout(() => {
          ws.close()
          reject(new Error(`Timed out waiting for issue #1033 resume flow in phase ${phase}`))
        }, 60_000)

        ws.onmessage = (event) => {
          const message = JSON.parse(event.data as string)
          if (message.type === 'error') {
            clearTimeout(timeout)
            ws.close()
            reject(new Error(`${message.code}: ${message.message}`))
            return
          }
          if (message.type === 'connected' && phase === 'boot') {
            phase = 'first'
            ws.send(JSON.stringify({
              type: 'set_runtime_config',
              providerId: provider.id,
              modelId: 'resume-model-a',
            }))
            ws.send(JSON.stringify({
              type: 'user_message',
              content: 'FIRST_TURN_1033 remember cobalt-orchid',
            }))
            return
          }
          if (message.type === 'message_complete' && phase === 'first') {
            transcriptAtFirstCompletion = readFileSync(transcriptPath!, 'utf-8')
            phase = 'switching'
            ws.send(JSON.stringify({
              type: 'set_runtime_config',
              providerId: provider.id,
              modelId: 'resume-model-b',
            }))
            return
          }
          if (message.type === 'status' && message.state === 'idle' && phase === 'switching') {
            phase = 'second'
            ws.send(JSON.stringify({
              type: 'user_message',
              content: 'SECOND_TURN_1033 recall the marker',
            }))
            return
          }
          if (message.type === 'message_complete' && phase === 'second') {
            clearTimeout(timeout)
            phase = 'done'
            ws.close()
            resolve()
          }
        }
        ws.onerror = () => {
          clearTimeout(timeout)
          reject(new Error(`WebSocket failed for issue #1033 session ${sessionId}`))
        }
      })

      const secondRequest = requestBodies.find((body) =>
        JSON.stringify(body).includes('SECOND_TURN_1033'),
      )
      const serializedSecondRequest = JSON.stringify(secondRequest)
      expect(transcriptAtFirstCompletion).toContain('FIRST_TURN_1033')
      expect(transcriptAtFirstCompletion).toContain('FIRST_REPLY_1033')
      expect(launchTranscriptCounts).toEqual([0, 2])
      expect(serializedSecondRequest).toContain('FIRST_TURN_1033')
      expect(serializedSecondRequest).toContain('cobalt-orchid')
      expect(serializedSecondRequest).toContain('FIRST_REPLY_1033')
    } finally {
      conversationService.startSession = originalStartSession
      if (sessionId) conversationService.stopSession(sessionId)
      if (originalCliPathForTest === undefined) delete process.env.CLAUDE_CLI_PATH
      else process.env.CLAUDE_CLI_PATH = originalCliPathForTest
      if (originalResumeTranscriptPath === undefined) delete process.env.MOCK_SDK_RESUME_TRANSCRIPT_PATH
      else process.env.MOCK_SDK_RESUME_TRANSCRIPT_PATH = originalResumeTranscriptPath
      if (originalResumeUpstreamUrl === undefined) delete process.env.MOCK_SDK_RESUME_UPSTREAM_URL
      else process.env.MOCK_SDK_RESUME_UPSTREAM_URL = originalResumeUpstreamUrl
      await providerService.activateOfficial()
      await providerService.deleteProvider(provider.id)
      upstream.stop(true)
      await fs.rm(workDir, { recursive: true, force: true })
    }
  }, 70_000)
})
