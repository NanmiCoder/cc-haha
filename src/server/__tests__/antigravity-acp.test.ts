import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { existsSync } from 'node:fs'
import { appendFile, chmod, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  ANTIGRAVITY_BYPASS_EXIT_REQUIRES_RESTART,
  ANTIGRAVITY_CLIENT_INFO,
  ANTIGRAVITY_DEFAULT_MODEL,
  ANTIGRAVITY_PROVIDER_ID,
  acpModeToCcHahaPermissionMode,
  ccHahaPermissionModeToAcpMode,
  discoverAntigravity,
  formatAntigravityAccountLabel,
  getAntigravityDiscoveredCommands,
  getAntigravityStatus,
  openAntigravityAcp,
  parseAntigravitySessionTitle,
  readLocalAntigravityAuthSnapshot,
  resetAntigravityStatusForTests,
  AntigravityAcp,
} from '../services/antigravityAcp.js'
import { listAntigravitySkillSlashCommands } from '../api/skills.js'
import {
  AntigravityConversation,
  parseSubagentToolCallPrefix,
} from '../services/antigravityConversation.js'
import type { AntigravityBrowserUseBridge } from '../services/antigravityBrowserUseBridge.js'
import type { AntigravityComputerUseBridge } from '../services/antigravityComputerUseBridge.js'
import type { AntigravitySessionReferenceBridge } from '../services/antigravitySessionReferenceBridge.js'
import { resolveSessionReferenceContext, splitSessionReferenceContext } from '../services/sessionReferenceContext.js'
import { clearAuthorizedSessionReferences, recordAuthorizedSessionReferences } from '../services/sessionTurnEvents.js'
import { invalidateBrowserUseConfigCache, saveBrowserUseConfig } from '../../services/browserUse/config.js'
import { handleProvidersApi } from '../api/providers.js'
import { startServer } from '../index.js'
import { sessionService } from '../services/sessionService.js'
import { conversationService } from '../services/conversationService.js'
import { getSessionTurnState, stopSessionTurn, submitSessionTurn, translateCliMessage, waitForSessionTurnIdle } from '../ws/handler.js'
import type { ClientMessage, ServerMessage } from '../ws/events.js'

const BANNED_FLAGS = [
  '--cloud_code_endpoint',
  '--override_user_agent_name',
  '--use_stubby_auth',
]

type WireRecord = {
  pid: number
  argv?: string[]
  hasAnthropicApiKey?: boolean
  envSnapshot?: Record<string, string | undefined>
  jsonrpc?: string
  id?: string | number
  method?: string
  params?: Record<string, unknown>
  result?: unknown
  error?: { code: number; message?: string }
}

const FAKE_AGY_SCRIPT = String.raw`
import { appendFileSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { createInterface } from 'node:readline'

const dir = import.meta.dir
const modeFile = join(dir, 'agy-mode')
const wireFile = join(dir, 'agy-wire.jsonl')
const mode = readFileSync(modeFile, 'utf8').trim()
if (mode === 'hang-sigterm') {
  process.on('SIGTERM', () => {})
}

const record = (entry) => appendFileSync(wireFile, JSON.stringify({ pid: process.pid, ...entry }) + '\n')
const send = (frame) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...frame }) + '\n')
const reply = (id, result) => send({ id, result })
const update = (sessionId, sessionUpdate, data) =>
  send({ method: 'session/update', params: { sessionId, update: { ...data, sessionUpdate } } })

record({
  argv: process.argv.slice(2),
  hasAnthropicApiKey: process.env.ANTHROPIC_API_KEY !== undefined,
  envSnapshot: {
    AGY_ADC_AUTH: process.env.AGY_ADC_AUTH,
    GOOGLE_APPLICATION_CREDENTIALS: process.env.GOOGLE_APPLICATION_CREDENTIALS,
    GOOGLE_CLOUD_PROJECT: process.env.GOOGLE_CLOUD_PROJECT,
    GOOGLE_CLOUD_LOCATION: process.env.GOOGLE_CLOUD_LOCATION,
    AGY_CLI_AUTO_COMPACT_OVERRIDE: process.env.AGY_CLI_AUTO_COMPACT_OVERRIDE,
  },
})

let currentModel = 'gemini-4-neon'
let currentEffort = 'high'
let currentMode = 'default'
let sessionId = mode === 'fresh' ? 'native-session-fresh-2' : 'native-session-1'
let pendingPermission = null
let activeSlowPrompt = null
let swarmPermSeq = 0

const buildConfigOptions = () => [
  {
    id: 'model',
    name: 'Model',
    category: 'model',
    type: 'select',
    currentValue: currentModel,
    options: [
      { value: 'gemini-4-neon', name: 'Gemini 4 Neon' },
      { value: 'gemini-3.8-flash', name: 'Gemini 3.8 Flash' },
      ...(mode === 'v1518' ? [{ value: 'gemini-pro-orchestrator-neon', name: 'Orchestrator (Neon)' }] : []),
    ],
  },
  ...(currentModel === 'gemini-pro-orchestrator-neon' ? [] : [{
    id: 'thought_level',
    name: 'Thinking Level',
    category: 'thought_level',
    type: 'select',
    currentValue: currentEffort,
    options: [
      { value: 'low', name: 'Low' },
      { value: 'medium', name: 'Medium' },
      { value: 'high', name: 'High' },
      { value: 'xhigh', name: 'Extra' },
    ],
  }]),
  ...(mode === 'no-mode-config' ? [] : [{
    id: 'mode',
    name: 'Mode',
    category: 'mode',
    type: 'select',
    currentValue: currentMode,
    options: [
      { value: 'default', name: 'Default' },
      { value: 'accept-edits', name: 'Accept edits' },
      { value: 'auto', name: 'Auto' },
      { value: 'plan', name: 'Plan' },
    ],
  }]),
]

const tier = {
  id: 'g1-ultra-lite-tier',
  name: 'Google AI Ultra',
  upgradeUri: 'https://antigravity.google/g1-upgrade',
}

const initialCommands = [
  { name: 'swarm', description: 'Run a multi-agent swarm.' },
  { name: 'plan', description: 'Plan carefully before executing.' },
  { name: 'boost', description: 'Invoke Boost orchestrator.' },
]

for await (const line of createInterface({ input: process.stdin, crlfDelay: Infinity })) {
  if (!line.trim()) continue
  const rpc = JSON.parse(line)
  record(rpc)

  if (!rpc.method && pendingPermission && rpc.id === pendingPermission.rpcId) {
    const p = pendingPermission
    pendingPermission = null
    if (p.kind === 'sequence' && p.next) {
      p.next(rpc.result)
    } else if (p.kind === 'elicitation') {
      const action = rpc.result?.action ?? (rpc.error ? 'error:' + rpc.error.code : 'unknown')
      const content = rpc.result?.content ?? null
      update(sessionId, 'tool_call_update', {
        toolCallId: p.toolCallId,
        name: 'ask_question',
        status: action === 'accept' ? 'completed' : 'failed',
        rawOutput: { action, content },
      })
      update(sessionId, 'agent_message_chunk', {
        content: { type: 'text', text: 'Elicited:' + action + ':' + JSON.stringify(content) },
      })
      update(sessionId, 'usage_update', { used: 14000, size: 200000 })
      reply(p.promptId, { stopReason: 'end_turn', usage: { inputTokens: 130, outputTokens: 50 } })
    } else {
      const outcome = rpc.result?.outcome?.outcome
      const optionId = rpc.result?.outcome?.optionId ?? ''
      update(sessionId, 'tool_call_update', {
        toolCallId: p.toolCallId,
        name: p.toolName,
        status: outcome === 'selected' && optionId.startsWith('allow') ? 'completed' : 'failed',
        rawOutput: { output: 'perm:' + optionId },
      })
      update(sessionId, 'agent_message_chunk', {
        content: { type: 'text', text: 'Done:' + optionId },
      })
      update(sessionId, 'usage_update', { used: 12345, size: 200000 })
      reply(p.promptId, { stopReason: 'end_turn', usage: { inputTokens: 120, outputTokens: 45 } })
    }
    continue
  }

  switch (rpc.method) {
    case 'initialize':
      reply(rpc.id, {
        protocolVersion: 1,
        agentInfo: { name: 'Antigravity ACP Server', version: mode === 'v1518' ? '1.5.18' : '1.5.17' },
        agentCapabilities: {
          promptCapabilities: { image: mode !== 'no-images', embeddedContext: true },
          sessionCapabilities: {
            resume: {},
            ...(mode === 'v1518' ? { close: {} } : {}),
            additionalDirectories: {},
          },
          mcpCapabilities: { http: mode !== 'no-http-mcp' },
          _meta: { antigravity: { tier: true, systemPrompt: { append: true } } },
        },
        authMethods: [{ id: 'oauth-personal' }],
      })
      break
    case 'session/close':
      reply(rpc.id, {})
      break
    case 'session/new':
      if (mode === 'login') {
        process.stdout.write('Open the following link to authenticate the ACP server: https://accounts.invalid/login\n')
        break
      }
      if (mode === 'rpc-login') {
        send({ id: rpc.id, error: { code: -32000, message: 'Login required' } })
        break
      }
      if (mode === 'rpc-not-found') {
        send({ id: rpc.id, error: { code: -32002, message: 'Session not found' } })
        break
      }
      if (mode === 'rpc-prepaid-empty') {
        send({ id: rpc.id, error: { code: -32603, message: "Your organization's prepaid balance is insufficient. Contact your administrator to add funds." } })
        break
      }
      if (mode === 'rpc-quota-exhausted') {
        send({ id: rpc.id, error: { code: -32603, message: 'You have exhausted your quota on this model.' } })
        break
      }
      if (mode === 'error-discover') {
        send({ id: rpc.id, error: { code: -32603, message: 'Backend exploded' } })
        break
      }
      if (mode === 'slow-new') {
        const delayedSessionId = sessionId
        setTimeout(() => {
          update(delayedSessionId, 'available_commands_update', { availableCommands: initialCommands })
          reply(rpc.id, { sessionId: delayedSessionId, configOptions: buildConfigOptions(), tier })
        }, 250)
        break
      }
      if (mode !== 'late-commands') {
        update(sessionId, 'available_commands_update', { availableCommands: initialCommands })
      }
      reply(rpc.id, { sessionId, configOptions: buildConfigOptions(), tier })
      break
    case 'session/resume':
      if (mode === 'rpc-not-found') {
        send({ id: rpc.id, error: { code: -32002, message: 'Session not found' } })
        break
      }
      sessionId = rpc.params.sessionId
      update(sessionId, 'available_commands_update', { availableCommands: initialCommands })
      if (mode === 'resume-title') {
        update(sessionId, 'session_info_update', { title: 'Resumed Native Title', updatedAt: new Date().toISOString() })
      }
      reply(rpc.id, { configOptions: buildConfigOptions(), tier })
      break
    case 'session/set_config_option':
      if (rpc.params.configId === 'thought_level' && mode === 'effort-fail' && rpc.params.value === 'xhigh') {
        send({ id: rpc.id, error: { code: -32602, message: 'Effort not supported for model' } })
        break
      }
      if (mode === 'late-commands') {
        update(sessionId, 'available_commands_update', {
          availableCommands: [
            ...initialCommands,
            { name: 'agy-customizations', description: 'AGY built-in customization guide' },
            { name: 'skill-vetter', description: 'Security vetter skill' },
          ],
        })
      }
      if (rpc.params.configId === 'model') currentModel = rpc.params.value
      if (rpc.params.configId === 'thought_level') currentEffort = rpc.params.value
      if (rpc.params.configId === 'mode') currentMode = rpc.params.value
      reply(rpc.id, { configOptions: buildConfigOptions() })
      break
    case 'session/prompt': {
      const promptText = rpc.params?.prompt?.[0]?.text ?? ''
      if (activeSlowPrompt) {
        // Matches real agy acp v1.5.18 steering handoff: immediately resolves the
        // superseded prompt with stopReason: 'end_turn' (no usage), continues
        // streaming, and settles the turn on the steering prompt with final usage.
        const prev = activeSlowPrompt
        clearTimeout(prev.timer)
        activeSlowPrompt = null
        reply(prev.id, { stopReason: 'end_turn' })
        update(sessionId, 'usage_update', { used: 20_791, size: 200_000 })
        if (promptText.includes('[hold-steer]')) {
          update(sessionId, 'agent_message_chunk', { content: { type: 'text', text: 'SteerStep:' + promptText } })
          const timer = setTimeout(() => {
            if (activeSlowPrompt?.id !== rpc.id) return
            activeSlowPrompt = null
            update(sessionId, 'usage_update', { used: 22_000, size: 200_000 })
            reply(rpc.id, { stopReason: 'end_turn', usage: { inputTokens: 250, outputTokens: 60 } })
          }, 250)
          activeSlowPrompt = { id: rpc.id, timer }
        } else {
          setTimeout(() => {
            update(sessionId, 'agent_message_chunk', { content: { type: 'text', text: 'Steered:' + promptText } })
            update(sessionId, 'usage_update', { used: 22_500, size: 200_000 })
            reply(rpc.id, { stopReason: 'end_turn', usage: { inputTokens: 250, outputTokens: 60, cachedReadTokens: 80 } })
          }, 30)
        }
        break
      }
      if (/^\/compact(?:\s|$)/i.test(promptText.trim())) {
        if (promptText.includes('[fail]')) {
          reply(rpc.id, { stopReason: 'refusal' })
          break
        }
        if (promptText.includes('[checkpoint-usage]')) {
          // Matches real agy 1.5.27 CHECKPOINT summarization usage_update (pre-compact prompt + summary output).
          update(sessionId, 'usage_update', { used: 512_967, size: 1_048_576 })
          reply(rpc.id, {
            stopReason: 'end_turn',
            usage: {
              inputTokens: 3_132,
              cachedReadTokens: 506_292,
              outputTokens: 3_543,
              thoughtTokens: 65,
              totalTokens: 512_967,
            },
          })
          break
        }
        // Matches real agy 1.5.18 silent /compact behavior: only usage_update + end_turn, zero text chunks.
        update(sessionId, 'usage_update', { used: 4200, size: 200000 })
        reply(rpc.id, { stopReason: 'end_turn', usage: { inputTokens: 0, outputTokens: 0 } })
        break
      }
      if (promptText.includes('[slow-turn-mode-update]')) {
        update(sessionId, 'agent_message_chunk', { content: { type: 'text', text: 'Working with mode flip...' } })
        setTimeout(() => {
          currentMode = 'accept-edits'
          update(sessionId, 'config_option_update', { configOptions: buildConfigOptions() })
        }, 60)
        const timer = setTimeout(() => {
          if (activeSlowPrompt?.id !== rpc.id) return
          activeSlowPrompt = null
          reply(rpc.id, { stopReason: 'end_turn', usage: { inputTokens: 15, outputTokens: 5 } })
        }, 220)
        activeSlowPrompt = { id: rpc.id, timer }
        break
      }
      if (promptText.includes('[subagent-steps-and-dup-plan]')) {
        // Subagent update_steps must NOT project as root TodoWrite
        const subStepsTool = {
          sessionUpdate: 'tool_call',
          toolCallId: 'child-conv-7777:call_steps_sub',
          name: 'update_steps',
          rawInput: { steps: [{ title: 'Subagent internal step', status: 'in_progress' }] },
          status: 'in_progress',
          kind: 'other',
          title: 'Subagent steps',
        }
        update(sessionId, 'tool_call', subStepsTool)
        update(sessionId, 'tool_call_update', { ...subStepsTool, status: 'completed', rawOutput: 'OK' })
        // Root update_steps followed by an identical ACP plan update must deduplicate
        const rootStepsTool = {
          sessionUpdate: 'tool_call',
          toolCallId: 'call_steps_root_dup',
          name: 'update_steps',
          rawInput: {
            steps: [
              { title: 'Shared step A', status: 'done' },
              { title: 'Shared step B', status: 'in_progress' },
            ],
          },
          status: 'in_progress',
          kind: 'other',
          title: 'Root steps',
        }
        update(sessionId, 'tool_call', rootStepsTool)
        update(sessionId, 'tool_call_update', { ...rootStepsTool, status: 'completed', rawOutput: 'OK' })
        update(sessionId, 'plan', {
          entries: [
            { content: 'Shared step A', status: 'completed' },
            { content: 'Shared step B', status: 'in_progress' },
          ],
        })
        update(sessionId, 'agent_message_chunk', { content: { type: 'text', text: 'Dedup done' } })
        update(sessionId, 'usage_update', { used: 4700, size: 200000 })
        reply(rpc.id, { stopReason: 'end_turn', usage: { inputTokens: 80, outputTokens: 20 } })
        break
      }
      if (promptText.includes('[swarm-subagent-perm]')) {
        swarmPermSeq += 1
        const toolCallId = 'child-conv-t05:call_swarm_' + swarmPermSeq
        const rpcPermId = 'perm-swarm-' + swarmPermSeq
        const childCmd = {
          sessionUpdate: 'tool_call',
          toolCallId,
          name: 'run_command',
          rawInput: { CommandLine: 'ls -la', WaitMsBeforeAsync: 5000, toolSummary: 'List files' },
          status: 'pending',
          kind: 'execute',
          title: 'ls -la',
        }
        update(sessionId, 'tool_call', childCmd)
        pendingPermission = {
          rpcId: rpcPermId,
          promptId: rpc.id,
          toolCallId,
          toolName: 'run_command',
        }
        send({
          id: rpcPermId,
          method: 'session/request_permission',
          params: {
            sessionId,
            toolCall: childCmd,
            options: [
              { optionId: 'allow_once_swarm', name: 'Allow once', kind: 'allow_once' },
              { optionId: 'allow_always_swarm', name: 'Always allow ls', kind: 'allow_always' },
              { optionId: 'reject_once_swarm', name: 'Deny', kind: 'reject_once' },
            ],
          },
        })
        break
      }
      if (promptText.includes('[subagent-perm-pause]')) {
        const invokeTool = {
          sessionUpdate: 'tool_call',
          toolCallId: 'call_sub_perm_parent',
          name: 'invoke_subagent',
          rawInput: { Prompt: 'Check file', Role: 'Perm Worker', TypeName: 'research' },
          status: 'in_progress',
          kind: 'other',
          title: 'Run invoke_subagent',
        }
        update(sessionId, 'tool_call', invokeTool)
        const childCmd = {
          sessionUpdate: 'tool_call',
          toolCallId: 'child-conv-8888:call_cmd_1',
          name: 'run_command',
          rawInput: { CommandLine: 'echo hi' },
          status: 'pending',
          kind: 'execute',
          title: 'echo hi',
        }
        update(sessionId, 'tool_call', childCmd)
        pendingPermission = {
          rpcId: 'perm-sub-pause-1',
          kind: 'sequence',
          next: () => {
            update(sessionId, 'tool_call_update', { ...childCmd, status: 'completed', rawOutput: { output: 'hi' } })
            setTimeout(() => {
              update(sessionId, 'tool_call_update', { ...invokeTool, status: 'completed', rawOutput: { output: 'done' } })
              update(sessionId, 'agent_message_chunk', { content: { type: 'text', text: 'Perm worker done' } })
              update(sessionId, 'usage_update', { used: 19000, size: 200000 })
              reply(rpc.id, { stopReason: 'end_turn', usage: { inputTokens: 200, outputTokens: 500 } })
            }, 30)
          },
        }
        send({
          id: 'perm-sub-pause-1',
          method: 'session/request_permission',
          params: {
            sessionId,
            toolCall: childCmd,
            options: [
              { optionId: 'allow_once_id', name: 'Allow once', kind: 'allow_once' },
              { optionId: 'reject_once_id', name: 'Deny', kind: 'reject_once' },
            ],
          },
        })
        break
      }
      if (promptText.includes('[config-update]')) {
        currentModel = 'gemini-3.8-flash'
        currentEffort = 'medium'
        update(sessionId, 'config_option_update', { configOptions: buildConfigOptions() })
        update(sessionId, 'agent_message_chunk', { content: { type: 'text', text: 'Config synced' } })
        update(sessionId, 'usage_update', { used: 3000, size: 200000 })
        reply(rpc.id, { stopReason: 'end_turn', usage: { inputTokens: 80, outputTokens: 20 } })
        break
      }
      if (promptText.includes('[session-title]')) {
        update(sessionId, 'agent_message_chunk', { content: { type: 'text', text: 'Title sync reply' } })
        update(sessionId, 'session_info_update', { title: null, updatedAt: new Date().toISOString() })
        update(sessionId, 'session_info_update', { title: 'Antigravity 顶部标题同步', updatedAt: new Date().toISOString() })
        update(sessionId, 'session_info_update', { title: 'Antigravity 顶部标题同步', updatedAt: new Date().toISOString() })
        update(sessionId, 'usage_update', { used: 3000, size: 200000 })
        reply(rpc.id, { stopReason: 'end_turn', usage: { inputTokens: 80, outputTokens: 20 } })
        break
      }
      if (promptText.includes('[post-turn-title]')) {
        const delayedTitleSessionId = sessionId
        update(sessionId, 'agent_message_chunk', { content: { type: 'text', text: 'Fast reply' } })
        update(sessionId, 'usage_update', { used: 3200, size: 200000 })
        reply(rpc.id, { stopReason: 'end_turn', usage: { inputTokens: 60, outputTokens: 15 } })
        setTimeout(() => {
          update(delayedTitleSessionId, 'session_info_update', { title: 'Post-Turn Generated Title', updatedAt: new Date().toISOString() })
        }, 60)
        break
      }
      if (promptText.includes('[update-steps]')) {
        const stepsTool = {
          sessionUpdate: 'tool_call',
          toolCallId: 'call_steps_1',
          name: 'update_steps',
          rawInput: {
            steps: [
              { title: 'Audit ACP adapter', status: 'done' },
              { title: 'Implement plan projection', status: 'in_progress' },
              { title: 'Optional cleanup', status: 'skipped' },
              { title: 'Verify failure label', status: 'failed' },
              { title: 'Run E2E tests', status: 'pending' },
            ],
          },
          status: 'in_progress',
          kind: 'other',
          title: 'Update steps',
        }
        update(sessionId, 'tool_call', stepsTool)
        update(sessionId, 'tool_call_update', { ...stepsTool, status: 'completed', rawOutput: 'OK' })
        update(sessionId, 'agent_message_chunk', { content: { type: 'text', text: 'Steps updated' } })
        update(sessionId, 'usage_update', { used: 4500, size: 200000 })
        reply(rpc.id, { stopReason: 'end_turn', usage: { inputTokens: 100, outputTokens: 30 } })
        break
      }
      if (promptText.includes('[acp-plan]')) {
        update(sessionId, 'plan', {
          entries: [
            { content: 'Read protocol', status: 'completed' },
            { content: 'Wire live checklist', status: 'in_progress' },
            { content: 'Run verify', status: 'pending' },
          ],
        })
        // Identical duplicate update should be deduplicated
        update(sessionId, 'plan', {
          entries: [
            { content: 'Read protocol', status: 'completed' },
            { content: 'Wire live checklist', status: 'in_progress' },
            { content: 'Run verify', status: 'pending' },
          ],
        })
        update(sessionId, 'agent_message_chunk', { content: { type: 'text', text: 'Plan projected' } })
        update(sessionId, 'usage_update', { used: 4600, size: 200000 })
        reply(rpc.id, { stopReason: 'end_turn', usage: { inputTokens: 90, outputTokens: 25 } })
        break
      }
      if (promptText.includes('[subagent-interaction]')) {
        const qTool = {
          sessionUpdate: 'tool_call',
          toolCallId: 'child-conv-5678:interaction_q2',
          name: 'ask_user',
          rawInput: { question: 'Which environment should the worker target?' },
          status: 'pending',
          title: 'Which environment should the worker target?',
        }
        update(sessionId, 'tool_call', qTool)
        pendingPermission = { rpcId: 'perm-sub-q2', promptId: rpc.id, toolCallId: qTool.toolCallId, toolName: 'ask_user' }
        send({
          id: 'perm-sub-q2',
          method: 'session/request_permission',
          params: {
            sessionId,
            toolCall: qTool,
            options: [
              { optionId: 'opt_staging', name: 'Staging', kind: 'allow_once' },
              { optionId: 'opt_prod', name: 'Production', kind: 'allow_once' },
            ],
          },
        })
        break
      }
      if (promptText.includes('[scoped-allow-always]')) {
        const toolCall = {
          sessionUpdate: 'tool_call',
          toolCallId: 'call_scoped_edit_1',
          name: 'edit_file',
          args: { Path: '/repo/shared/config.ts', Target: 'a', Replacement: 'b' },
          rawInput: { Path: '/repo/shared/config.ts', Target: 'a', Replacement: 'b' },
          status: 'pending',
          kind: 'edit',
          title: 'File config.ts',
          content: [{ type: 'diff', path: '/repo/shared/config.ts', oldText: 'a', newText: 'b' }],
        }
        update(sessionId, 'tool_call', toolCall)
        pendingPermission = { rpcId: 'perm-scoped-1', promptId: rpc.id, toolCallId: toolCall.toolCallId, toolName: 'edit_file' }
        send({
          id: 'perm-scoped-1',
          method: 'session/request_permission',
          params: {
            sessionId,
            toolCall,
            options: [
              { optionId: 'allow_once_id', name: 'Allow once', kind: 'allow_once' },
              { optionId: 'allow_always_repo', name: 'Always allow edits in /repo/shared', kind: 'allow_always' },
              { optionId: 'reject_once_id', name: 'Deny', kind: 'reject_once' },
            ],
          },
        })
        break
      }
      if (promptText.includes('[subagent-usage]')) {
        update(sessionId, 'agent_message_chunk', { content: { type: 'text', text: 'Spawning worker...' } })
        const invokeTool = {
          sessionUpdate: 'tool_call',
          toolCallId: 'call_sub_usage_1',
          name: 'invoke_subagent',
          rawInput: { Prompt: 'Do heavy work', Role: 'Heavy Worker', TypeName: 'research' },
          status: 'in_progress',
          kind: 'other',
          title: 'Run invoke_subagent',
        }
        update(sessionId, 'tool_call', invokeTool)
        setTimeout(() => {
          update(sessionId, 'tool_call_update', {
            ...invokeTool,
            status: 'completed',
            rawOutput: { conversationId: 'child-usage-9999', output: 'done' },
          })
          update(sessionId, 'agent_message_chunk', { content: { type: 'text', text: 'Worker finished.' } })
          update(sessionId, 'usage_update', { used: 18000, size: 200000 })
          // Simulated agy 1.5.18 combined parent + subagent token usage (> context window inputTokens & large outputTokens)
          reply(rpc.id, {
            stopReason: 'end_turn',
            usage: { inputTokens: 280000, outputTokens: 1200, cachedReadTokens: 40000 },
          })
        }, 90)
        break
      }
      if (mode === 'edit-perm' || promptText.includes('[edit-perm]')) {
        const toolCall = {
          sessionUpdate: 'tool_call',
          toolCallId: 'call_edit_1',
          name: 'edit_file',
          args: { Path: '/tmp/demo.txt', Target: 'world', Replacement: 'antigravity' },
          rawInput: { Path: '/tmp/demo.txt', Target: 'world', Replacement: 'antigravity' },
          status: 'pending',
          kind: 'edit',
          title: 'File demo.txt',
          content: [{ type: 'diff', path: '/tmp/demo.txt', oldText: 'world', newText: 'antigravity' }],
        }
        update(sessionId, 'tool_call', toolCall)
        pendingPermission = { rpcId: 'perm-edit-1', promptId: rpc.id, toolCallId: toolCall.toolCallId, toolName: 'edit_file' }
        send({
          id: 'perm-edit-1',
          method: 'session/request_permission',
          params: {
            sessionId,
            toolCall,
            options: [
              { optionId: 'allow_once_id', name: 'Allow once', kind: 'allow_once' },
              { optionId: 'allow_always_id', name: 'Allow always', kind: 'allow_always' },
              { optionId: 'reject_once_id', name: 'Deny', kind: 'reject_once' },
              { optionId: 'reject_always_id', name: 'Never allow', kind: 'reject_always' },
            ],
          },
        })
        break
      }
      if (mode === 'write-bash-subagent') {
        // Test write_file, run_command from subagent, and invoke_subagent
        const writeTool = {
          sessionUpdate: 'tool_call',
          toolCallId: 'call_write_1',
          name: 'write_file',
          args: { Path: '/tmp/new.txt', Content: 'hello\n', Overwrite: true },
          rawInput: { Path: '/tmp/new.txt', Content: 'hello\n', Overwrite: true },
          status: 'pending',
          kind: 'edit',
          title: 'File new.txt',
          content: [{ type: 'diff', path: '/tmp/new.txt', newText: 'hello\n' }],
        }
        update(sessionId, 'tool_call', writeTool)
        pendingPermission = {
          rpcId: 'perm-write-1',
          kind: 'sequence',
          next: () => {
            update(sessionId, 'tool_call_update', { ...writeTool, status: 'completed', rawOutput: {} })
            // Emit invoke_subagent
            const invokeTool = {
              sessionUpdate: 'tool_call',
              toolCallId: 'call_sub_invoke',
              name: 'invoke_subagent',
              args: { Prompt: 'Inspect files', Role: 'Code Explorer', TypeName: 'research' },
              rawInput: { Prompt: 'Inspect files', Role: 'Code Explorer', TypeName: 'research' },
              status: 'in_progress',
              kind: 'other',
              title: 'Run invoke_subagent',
            }
            update(sessionId, 'tool_call', invokeTool)
            update(sessionId, 'tool_call_update', { ...invokeTool, status: 'completed' })
            // Emit child permission with <childId>:call_<digits>
            const subBashTool = {
              sessionUpdate: 'tool_call',
              toolCallId: 'child-conv-1234:call_999',
              name: 'run_command',
              args: { CommandLine: 'ls -la', WaitMsBeforeAsync: 5000, toolSummary: 'List files' },
              rawInput: { CommandLine: 'ls -la', WaitMsBeforeAsync: 5000, toolSummary: 'List files' },
              status: 'pending',
              kind: 'execute',
              title: 'ls -la',
            }
            update(sessionId, 'tool_call', subBashTool)
            pendingPermission = {
              rpcId: 'perm-sub-bash',
              promptId: rpc.id,
              toolCallId: subBashTool.toolCallId,
              toolName: 'run_command',
            }
            send({
              id: 'perm-sub-bash',
              method: 'session/request_permission',
              params: {
                sessionId,
                toolCall: subBashTool,
                options: [
                  { optionId: 'allow', name: 'Allow', kind: 'allow_once' },
                  { optionId: 'deny', name: 'Deny', kind: 'reject_once' },
                ],
              },
            })
          },
        }
        send({
          id: 'perm-write-1',
          method: 'session/request_permission',
          params: {
            sessionId,
            toolCall: writeTool,
            options: [
              { optionId: 'allow', name: 'Allow', kind: 'allow_once' },
              { optionId: 'deny', name: 'Deny', kind: 'reject_once' },
            ],
          },
        })
        break
      }
      if (mode === 'cu-auto-approve') {
        const cuTool = {
          sessionUpdate: 'tool_call',
          toolCallId: 'call_cu_1',
          name: 'mcp_cc-haha-computer-use_js',
          args: { code: 'return 1', toolSummary: 'Inspect app' },
          rawInput: { code: 'return 1', toolSummary: 'Inspect app' },
          status: 'pending',
          kind: 'other',
          title: 'Run mcp_cc-haha-computer-use_js',
        }
        update(sessionId, 'tool_call', cuTool)
        pendingPermission = {
          rpcId: 'perm-cu-1',
          kind: 'sequence',
          next: (cuRes) => {
            update(sessionId, 'tool_call_update', {
              ...cuTool,
              status: 'completed',
              rawOutput: { output: 'cu:' + (cuRes?.outcome?.optionId ?? '') },
            })
            const otherMcp = {
              sessionUpdate: 'tool_call',
              toolCallId: 'call_other_mcp_1',
              name: 'mcp_thirdparty_tool',
              args: { query: 'x' },
              rawInput: { query: 'x' },
              status: 'pending',
              kind: 'other',
              title: 'Run mcp_thirdparty_tool',
            }
            update(sessionId, 'tool_call', otherMcp)
            pendingPermission = {
              rpcId: 'perm-other-1',
              promptId: rpc.id,
              toolCallId: otherMcp.toolCallId,
              toolName: otherMcp.name,
            }
            send({
              id: 'perm-other-1',
              method: 'session/request_permission',
              params: {
                sessionId,
                toolCall: otherMcp,
                options: [
                  { optionId: 'allow_other', name: 'Allow', kind: 'allow_once' },
                  { optionId: 'deny_other', name: 'Deny', kind: 'reject_once' },
                ],
              },
            })
          },
        }
        send({
          id: 'perm-cu-1',
          method: 'session/request_permission',
          params: {
            sessionId,
            toolCall: cuTool,
            options: [
              { optionId: 'allow_cu', name: 'Allow', kind: 'allow_once' },
              { optionId: 'deny_cu', name: 'Deny', kind: 'reject_once' },
            ],
          },
        })
        break
      }
      if (mode === 'sparse-perm') {
        const cuTool = {
          sessionUpdate: 'tool_call',
          toolCallId: 'call_sparse_cu',
          name: 'mcp_cc-haha-computer-use_js',
          rawInput: { code: 'return 42' },
          status: 'pending',
          kind: 'other',
          title: 'Run CU',
        }
        update(sessionId, 'tool_call', cuTool)
        pendingPermission = {
          rpcId: 'perm-sparse-cu',
          kind: 'sequence',
          next: () => {
            update(sessionId, 'tool_call_update', { toolCallId: 'call_sparse_cu', status: 'completed', rawOutput: { output: 'ok' } })
            const editTool = {
              sessionUpdate: 'tool_call',
              toolCallId: 'call_sparse_edit',
              name: 'edit_file',
              rawInput: { Path: '/tmp/sparse.txt', Target: 'old', Replacement: 'new' },
              status: 'pending',
              kind: 'edit',
              title: 'Edit sparse.txt',
              content: [{ type: 'diff', path: '/tmp/sparse.txt', oldText: 'old', newText: 'new' }],
            }
            update(sessionId, 'tool_call', editTool)
            pendingPermission = { rpcId: 'perm-sparse-edit', promptId: rpc.id, toolCallId: 'call_sparse_edit', toolName: 'edit_file' }
            // Sparse permission payload omitting name/rawInput/content
            send({
              id: 'perm-sparse-edit',
              method: 'session/request_permission',
              params: {
                sessionId,
                toolCall: { toolCallId: 'call_sparse_edit', status: 'pending' },
                options: [
                  { optionId: 'allow_edit', name: 'Allow', kind: 'allow_once' },
                  { optionId: 'deny_edit', name: 'Deny', kind: 'reject_once' },
                ],
              },
            })
          },
        }
        // Sparse permission payload omitting name/rawInput
        send({
          id: 'perm-sparse-cu',
          method: 'session/request_permission',
          params: {
            sessionId,
            toolCall: { toolCallId: 'call_sparse_cu', status: 'pending' },
            options: [
              { optionId: 'allow_sparse_cu', name: 'Allow', kind: 'allow_once' },
              { optionId: 'deny_sparse_cu', name: 'Deny', kind: 'reject_once' },
            ],
          },
        })
        break
      }
      if (mode === 'subagent-filter-flush') {
        const invokeFromContent = {
          sessionUpdate: 'tool_call',
          toolCallId: 'call_sub_content',
          name: 'invoke_subagent',
          rawInput: { Prompt: 'Check JSON content', Role: 'Verifier', TypeName: 'verify' },
          status: 'in_progress',
          kind: 'other',
          title: 'Run invoke_subagent',
        }
        update(sessionId, 'tool_call', invokeFromContent)
        // Pause on a permission request BEFORE finishing the turn so test can verify invoke_subagent was already flushed!
        const gateTool = {
          sessionUpdate: 'tool_call',
          toolCallId: 'call_gate_perm',
          name: 'run_command',
          rawInput: { CommandLine: 'echo gate', toolSummary: 'Gate command' },
          status: 'pending',
          kind: 'execute',
          title: 'echo gate',
        }
        update(sessionId, 'tool_call', gateTool)
        pendingPermission = {
          rpcId: 'perm-gate',
          kind: 'sequence',
          next: () => {
            update(sessionId, 'tool_call_update', { toolCallId: 'call_gate_perm', status: 'completed', rawOutput: { output: 'gate' } })
            update(sessionId, 'tool_call_update', {
              toolCallId: 'call_sub_content',
              status: 'completed',
              content: [{ type: 'content', content: { type: 'text', text: '{"conversationId":"child-from-json-1234","status":"ok"}' } }],
            })
            const invokeMismatch = {
              sessionUpdate: 'tool_call',
              toolCallId: 'call_sub_mismatch',
              name: 'invoke_subagent',
              rawInput: { Prompt: 'Should not match wrong role or swarm worker', Role: 'Security Auditor', TypeName: 'research' },
              status: 'in_progress',
              kind: 'other',
              title: 'Run invoke_subagent',
            }
            update(sessionId, 'tool_call', invokeMismatch)
            update(sessionId, 'tool_call_update', { toolCallId: 'call_sub_mismatch', status: 'completed' })
            reply(rpc.id, { stopReason: 'end_turn', usage: { inputTokens: 10, outputTokens: 10 } })
          },
        }
        send({
          id: 'perm-gate',
          method: 'session/request_permission',
          params: {
            sessionId,
            toolCall: gateTool,
            options: [
              { optionId: 'allow_gate', name: 'Allow', kind: 'allow_once' },
              { optionId: 'deny_gate', name: 'Deny', kind: 'reject_once' },
            ],
          },
        })
        break
      }
      if (promptText.includes('[detached-after]')) {
        update(sessionId, 'agent_message_chunk', { content: { type: 'text', text: 'Initial done' } })
        reply(rpc.id, { stopReason: 'end_turn', usage: { inputTokens: 10, outputTokens: 5 } })
        setTimeout(() => {
          update(sessionId, 'agent_message_chunk', { content: { type: 'text', text: 'Detached follow-up...' } })
          setTimeout(() => {
            update(sessionId, 'usage_update', { used: 30000, size: 200000 })
          }, 250)
        }, 40)
        break
      }
      if (promptText.includes('[real-file-edits-1]')) {
        const fs = await import('node:fs/promises')
        const path = await import('node:path')
        const appPath = path.join(process.cwd(), 'app.ts')
        const createdPath = path.join(process.cwd(), 'helper.ts')
        await fs.writeFile(appPath, 'export const version = 2\nexport const ready = true\n', 'utf8')
        await fs.writeFile(createdPath, 'export const helper = () => 42\n', 'utf8')
        update(sessionId, 'tool_call', {
          sessionUpdate: 'tool_call',
          toolCallId: 'call_real_edit_1',
          name: 'edit_file',
          status: 'in_progress',
          kind: 'edit',
          title: 'Edit app.ts',
        })
        // Late diff + rawInput arriving only on tool_call_update
        update(sessionId, 'tool_call_update', {
          toolCallId: 'call_real_edit_1',
          status: 'completed',
          rawInput: { Path: appPath, Target: 'export const version = 1', Replacement: 'export const version = 2\nexport const ready = true' },
          content: [{ type: 'diff', path: appPath, oldText: 'export const version = 1', newText: 'export const version = 2\nexport const ready = true' }],
        })
        update(sessionId, 'tool_call', {
          sessionUpdate: 'tool_call',
          toolCallId: 'call_real_write_1',
          name: 'write_file',
          rawInput: { Path: createdPath, Content: 'export const helper = () => 42\n', Overwrite: true },
          status: 'completed',
          kind: 'edit',
          title: 'Write helper.ts',
          content: [{ type: 'diff', path: createdPath, newText: 'export const helper = () => 42\n' }],
        })
        update(sessionId, 'agent_message_chunk', { content: { type: 'text', text: 'Updated app.ts and created helper.ts.' } })
        reply(rpc.id, { stopReason: 'end_turn', usage: { inputTokens: 20, outputTokens: 10 } })
        break
      }
      if (promptText.includes('[real-file-edits-2]')) {
        const fs = await import('node:fs/promises')
        const path = await import('node:path')
        const bashCreated = path.join(process.cwd(), 'generated.txt')
        await fs.writeFile(bashCreated, 'generated by shell\n', 'utf8')
        update(sessionId, 'tool_call', {
          sessionUpdate: 'tool_call',
          toolCallId: 'call_real_bash_2',
          name: 'run_command',
          rawInput: { CommandLine: 'printf "generated by shell\\n" > generated.txt' },
          status: 'completed',
          kind: 'execute',
          title: 'Generate file',
        })
        update(sessionId, 'agent_message_chunk', { content: { type: 'text', text: 'Generated file via shell.' } })
        reply(rpc.id, { stopReason: 'end_turn', usage: { inputTokens: 15, outputTokens: 8 } })
        break
      }
      if (promptText.includes('[hold-until-cancel]')) {
        update(sessionId, 'agent_message_chunk', { content: { type: 'text', text: 'Working...' } })
        const timer = setTimeout(() => {
          if (activeSlowPrompt?.id !== rpc.id) return
          activeSlowPrompt = null
          reply(rpc.id, { stopReason: 'end_turn', usage: { inputTokens: 15, outputTokens: 5 } })
        }, 15_000)
        activeSlowPrompt = { id: rpc.id, timer }
        break
      }
      if (promptText.includes('[slow-turn]')) {
        update(sessionId, 'agent_message_chunk', { content: { type: 'text', text: 'Working...' } })
        const timer = setTimeout(() => {
          if (activeSlowPrompt?.id !== rpc.id) return
          activeSlowPrompt = null
          reply(rpc.id, { stopReason: 'end_turn', usage: { inputTokens: 15, outputTokens: 5 } })
        }, 250)
        activeSlowPrompt = { id: rpc.id, timer }
        break
      }
      if (mode === 'elicitation-multi' || promptText.includes('[elicitation-multi]')) {
        const askTool = {
          sessionUpdate: 'tool_call',
          toolCallId: 'call_elicit_multi',
          name: 'ask_question',
          title: 'Run ask_question',
          kind: 'other',
          status: 'in_progress',
          rawInput: {
            questions: [
              { question: 'Choose implementation plan', is_multi_select: false, options: ['(Recommended) Plan A', 'Plan B'] },
              { question: 'Enable extra features', is_multi_select: true, options: ['Strict TypeScript', 'Lint, format, and checks', 'Unit tests'] },
              { question: 'How to verify?', is_multi_select: false, options: ['Run locally', 'Skip tests'] },
              { question: 'Any extra notes?', is_multi_select: false, options: [] },
            ],
          },
        }
        update(sessionId, 'tool_call', askTool)
        update(sessionId, 'tool_call_update', { toolCallId: askTool.toolCallId, status: 'pending' })
        pendingPermission = { rpcId: 'elicit-multi-1', promptId: rpc.id, toolCallId: askTool.toolCallId, kind: 'elicitation' }
        send({
          id: 'elicit-multi-1',
          method: 'elicitation/create',
          params: {
            sessionId,
            toolCallId: askTool.toolCallId,
            mode: 'form',
            message: 'The agent has 4 questions.',
            requestedSchema: {
              type: 'object',
              properties: {
                q1: {
                  type: 'string',
                  title: 'Choose implementation plan',
                  oneOf: [
                    { const: 'opt_plan_a', title: '(Recommended) Plan A' },
                    { const: 'opt_plan_b', title: 'Plan B' },
                  ],
                },
                q1_other: {
                  type: 'string',
                  title: 'Other',
                  description: 'Optional free-form answer to: Choose implementation plan',
                },
                q2: {
                  type: 'array',
                  title: 'Enable extra features',
                  items: {
                    anyOf: [
                      { const: 'opt_ts', title: 'Strict TypeScript' },
                      { const: 'opt_lint', title: 'Lint, format, and checks' },
                      { const: 'opt_tests', title: 'Unit tests' },
                    ],
                  },
                },
                q2_other: {
                  type: 'string',
                  title: 'Other',
                  description: 'Optional free-form answer to: Enable extra features',
                },
                q3: {
                  type: 'string',
                  title: 'How to verify?',
                  oneOf: [
                    { const: 'opt_local', title: 'Run locally' },
                    { const: 'opt_skip', title: 'Skip tests' },
                  ],
                },
                q3_other: {
                  type: 'string',
                  title: 'Other',
                  description: 'Optional free-form answer to: How to verify?',
                },
                q4_other: {
                  type: 'string',
                  title: 'Any extra notes?',
                },
              },
            },
          },
        })
        break
      }
      if (mode === 'fixed-options') {
        const qTool = {
          sessionUpdate: 'tool_call',
          toolCallId: 'interaction_q1',
          title: 'Pick target',
          status: 'pending',
          rawInput: { question: 'Pick target' },
        }
        update(sessionId, 'tool_call', qTool)
        pendingPermission = { rpcId: 'perm-q1', promptId: rpc.id, toolCallId: qTool.toolCallId, toolName: 'interaction' }
        send({
          id: 'perm-q1',
          method: 'session/request_permission',
          params: {
            sessionId,
            toolCall: qTool,
            options: [
              { optionId: 'opt_desktop', name: 'Desktop', kind: 'allow_once' },
              { optionId: 'opt_mobile', name: 'Mobile', kind: 'allow_once' },
            ],
          },
        })
        break
      }
      update(sessionId, 'agent_thought_chunk', { content: { type: 'text', text: 'Thinking...' } })
      update(sessionId, 'agent_message_chunk', { content: { type: 'text', text: 'Reply:' + currentModel + ':' + currentEffort + ':' + currentMode + ':' + sessionId } })
      update(sessionId, 'usage_update', { used: 24000, size: 200000 })
      reply(rpc.id, { stopReason: 'end_turn', usage: { inputTokens: 200, outputTokens: 50, cachedReadTokens: 100 } })
      break
    }
    case 'session/cancel':
      if (activeSlowPrompt) {
        const prev = activeSlowPrompt
        clearTimeout(prev.timer)
        activeSlowPrompt = null
        reply(prev.id, { stopReason: 'cancelled' })
      }
      break
  }
}
`

async function installFakeAgy(sandboxDir: string, mode = 'ready'): Promise<{
  binDir: string
  modeFile: string
  wireFile: string
  readWire: () => Promise<WireRecord[]>
}> {
  const binDir = join(sandboxDir, 'bin')
  await mkdir(binDir, { recursive: true })
  const scriptPath = join(binDir, 'fake-agy.ts')
  const wrapperPath = join(binDir, 'agy')
  const modeFile = join(binDir, 'agy-mode')
  const wireFile = join(binDir, 'agy-wire.jsonl')
  await writeFile(scriptPath, FAKE_AGY_SCRIPT, 'utf8')
  await writeFile(modeFile, mode, 'utf8')
  await writeFile(wrapperPath, `#!/bin/sh\nexec "${process.execPath}" "${scriptPath}" "$@"\n`, 'utf8')
  await chmod(wrapperPath, 0o755)
  return {
    binDir,
    modeFile,
    wireFile,
    readWire: async () => {
      try {
        const raw = await readFile(wireFile, 'utf8')
        return raw.split('\n').filter(Boolean).map(line => JSON.parse(line) as WireRecord)
      } catch {
        return []
      }
    },
  }
}

describe('Antigravity ACP server core & integration', () => {
  let sandboxDir = ''
  let savedEnv: Record<string, string | undefined> = {}

  beforeEach(async () => {
    sandboxDir = await realpath(await mkdtemp(join(tmpdir(), 'cchaha-agy-test-')))
    savedEnv = {
      PATH: process.env.PATH,
      CLAUDE_CONFIG_DIR: process.env.CLAUDE_CONFIG_DIR,
      ANTHROPIC_API_KEY: process.env.ANTHROPIC_API_KEY,
      CC_HAHA_ANTIGRAVITY_APP_DATA_DIR: process.env.CC_HAHA_ANTIGRAVITY_APP_DATA_DIR,
      AGY_ADC_AUTH: process.env.AGY_ADC_AUTH,
      GOOGLE_APPLICATION_CREDENTIALS: process.env.GOOGLE_APPLICATION_CREDENTIALS,
      GOOGLE_CLOUD_PROJECT: process.env.GOOGLE_CLOUD_PROJECT,
      GOOGLE_CLOUD_LOCATION: process.env.GOOGLE_CLOUD_LOCATION,
    }
    process.env.CLAUDE_CONFIG_DIR = join(sandboxDir, '.claude')
    process.env.CC_HAHA_ANTIGRAVITY_APP_DATA_DIR = join(sandboxDir, '.gemini', 'antigravity-cli')
    delete process.env.AGY_ADC_AUTH
    delete process.env.GOOGLE_APPLICATION_CREDENTIALS
    delete process.env.GOOGLE_CLOUD_PROJECT
    delete process.env.GOOGLE_CLOUD_LOCATION
    await mkdir(process.env.CLAUDE_CONFIG_DIR, { recursive: true })
    await mkdir(process.env.CC_HAHA_ANTIGRAVITY_APP_DATA_DIR, { recursive: true })
    resetAntigravityStatusForTests()
  })

  afterEach(async () => {
    await conversationService.stopAllSessionsAndWait(2_000)
    resetAntigravityStatusForTests()
    for (const [key, value] of Object.entries(savedEnv)) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
    await rm(sandboxDir, { recursive: true, force: true })
  })

  test('mode mapping helpers and subagent prefix parser cover all valid and invalid cases', () => {
    expect(ccHahaPermissionModeToAcpMode('default')).toBe('default')
    expect(ccHahaPermissionModeToAcpMode('acceptEdits')).toBe('accept-edits')
    expect(ccHahaPermissionModeToAcpMode('auto')).toBe('auto')
    expect(ccHahaPermissionModeToAcpMode('plan')).toBe('plan')
    expect(ccHahaPermissionModeToAcpMode('bypassPermissions')).toBeUndefined()
    expect(ccHahaPermissionModeToAcpMode('dontAsk')).toBeUndefined()

    expect(acpModeToCcHahaPermissionMode('default')).toBe('default')
    expect(acpModeToCcHahaPermissionMode('accept-edits')).toBe('acceptEdits')
    expect(acpModeToCcHahaPermissionMode('auto')).toBe('auto')
    expect(acpModeToCcHahaPermissionMode('plan')).toBe('plan')
    expect(acpModeToCcHahaPermissionMode('unknown')).toBeUndefined()

    expect(parseSubagentToolCallPrefix('cbce3c87-0047-4ac1-83a6-683ca132ffcc:call_123')).toBe('cbce3c87-0047-4ac1-83a6-683ca132ffcc')
    expect(parseSubagentToolCallPrefix('call_123')).toBeUndefined()
    expect(parseSubagentToolCallPrefix('bad:call_1')).toBeUndefined()
  })

  test('discovery, Providers API contract, compliance guardrails, and login_required detection', async () => {
    const fake = await installFakeAgy(sandboxDir, 'ready')
    process.env.PATH = `${fake.binDir}:/usr/bin:/bin`
    process.env.ANTHROPIC_API_KEY = 'sk-should-never-leak'

    // Before discovery, status is unchecked
    const beforeRes = await handleProvidersApi(
      new Request('http://127.0.0.1/api/providers', { method: 'GET' }),
      new URL('http://127.0.0.1/api/providers'),
      ['api', 'providers'],
    )
    expect(beforeRes.status).toBe(200)
    const beforeBody = await beforeRes.json() as { antigravity: ReturnType<typeof getAntigravityStatus> }
    expect(beforeBody.antigravity.id).toBe(ANTIGRAVITY_PROVIDER_ID)
    expect(beforeBody.antigravity.kind).toBe('acp')
    expect(beforeBody.antigravity.status).toBe('unchecked')

    // POST /api/providers/antigravity-acp/discover returns { antigravity }
    const discoverRes = await handleProvidersApi(
      new Request(`http://127.0.0.1/api/providers/${ANTIGRAVITY_PROVIDER_ID}/discover`, { method: 'POST' }),
      new URL(`http://127.0.0.1/api/providers/${ANTIGRAVITY_PROVIDER_ID}/discover`),
      ['api', 'providers', ANTIGRAVITY_PROVIDER_ID, 'discover'],
    )
    expect(discoverRes.status).toBe(200)
    const discoverBody = await discoverRes.json() as { antigravity: ReturnType<typeof getAntigravityStatus> }
    expect(discoverBody.antigravity).toEqual({
      id: ANTIGRAVITY_PROVIDER_ID,
      kind: 'acp',
      status: 'ready',
      version: '1.5.17',
      currentModelId: 'gemini-4-neon',
      currentEffortLevel: 'high',
      tier: { id: 'g1-ultra-lite-tier', name: 'Google AI Ultra' },
      models: [
        {
          id: 'gemini-4-neon',
          name: 'Gemini 4 Neon',
          supportedReasoningEfforts: ['low', 'medium', 'high', 'xhigh'],
          defaultReasoningEffort: 'high',
        },
        {
          id: 'gemini-3.8-flash',
          name: 'Gemini 3.8 Flash',
          supportedReasoningEfforts: ['low', 'medium', 'high', 'xhigh'],
          defaultReasoningEffort: 'high',
        },
      ],
    })

    // Verify compliance guardrails on the ACP wire
    const wire = await fake.readWire()
    const spawnRecord = wire.find(w => Array.isArray(w.argv))
    expect(spawnRecord?.argv).toEqual(['acp', '--process-per-session'])
    for (const banned of BANNED_FLAGS) {
      expect(spawnRecord?.argv).not.toContain(banned)
    }
    expect(spawnRecord?.hasAnthropicApiKey).toBe(false)
    const initRecord = wire.find(w => w.method === 'initialize')
    expect(initRecord?.params?.clientInfo).toEqual(ANTIGRAVITY_CLIENT_INFO)
    expect(initRecord?.params?.clientCapabilities).toEqual({ elicitation: { form: {} } })

    // Login required mode transitions status to login_required and auth-status reports hasAuth: false
    await writeFile(fake.modeFile, 'login', 'utf8')
    const loginStatus = await discoverAntigravity()
    expect(loginStatus.status).toBe('login_required')

    const authRes = await handleProvidersApi(
      new Request(`http://127.0.0.1/api/providers/auth-status?providerId=${ANTIGRAVITY_PROVIDER_ID}`),
      new URL(`http://127.0.0.1/api/providers/auth-status?providerId=${ANTIGRAVITY_PROVIDER_ID}`),
      ['api', 'providers', 'auth-status'],
    )
    expect(await authRes.json()).toMatchObject({
      hasAuth: false,
      localAgentStatus: 'login_required',
    })
  })

  test('openAntigravityAcp passes additionalDirectories, mcpServers, systemPrompt.append, and switches Turbo (bypassPermissions) in-process without --dangerously-skip-permissions', async () => {
    const fake = await installFakeAgy(sandboxDir, 'ready')
    process.env.PATH = `${fake.binDir}:/usr/bin:/bin`
    const workDir = join(sandboxDir, 'work')
    const extraDir = join(sandboxDir, 'extra')
    await mkdir(workDir, { recursive: true })
    await mkdir(extraDir, { recursive: true })

    const acp = await openAntigravityAcp(workDir, {
      modelId: 'gemini-3.8-flash',
      effortLevel: 'low',
      permissionMode: 'acceptEdits',
      additionalDirectories: [extraDir],
      mcpServers: [{ type: 'http', name: 'cc-haha-computer-use', url: 'http://127.0.0.1:9999/mcp', headers: [{ name: 'Authorization', value: 'Bearer tok' }] }],
      systemPromptAppend: 'USE_CU_PROMPT',
    })
    try {
      expect(acp.modelId).toBe('gemini-3.8-flash')
      expect(acp.effortLevel).toBe('low')
      expect(acp.permissionMode).toBe('acceptEdits')
      expect(acp.launchedWithBypassPermissions).toBe(false)
      expect(acp.initialAvailableCommands.map(c => c.name)).toEqual(['swarm', 'plan', 'boost'])

      // Switching between all supported modes (including plan -> bypassPermissions -> default) works in-process
      await acp.setPermissionMode('auto')
      expect(acp.permissionMode).toBe('auto')
      await acp.setPermissionMode('plan')
      expect(acp.permissionMode).toBe('plan')

      // Entering Turbo from plan resets underlying ACP mode to default and holds virtual bypassPermissions
      await acp.setPermissionMode('bypassPermissions')
      expect(acp.permissionMode).toBe('bypassPermissions')

      // Switching model while in virtual Turbo must NOT downgrade permissionMode back to default
      await acp.setModel('gemini-4-neon')
      expect(acp.modelId).toBe('gemini-4-neon')
      expect(acp.permissionMode).toBe('bypassPermissions')

      // Leaving Turbo back to default succeeds in-process with zero extra mode RPC
      const modeWritesBeforeLeave = (await fake.readWire()).filter(
        w => w.method === 'session/set_config_option' && w.params?.configId === 'mode',
      ).length
      await acp.setPermissionMode('default')
      expect(acp.permissionMode).toBe('default')
      const modeWritesAfterLeave = (await fake.readWire()).filter(
        w => w.method === 'session/set_config_option' && w.params?.configId === 'mode',
      ).length
      expect(modeWritesAfterLeave).toBe(modeWritesBeforeLeave)

      // Agent-initiated non-default mode update (e.g. /plan) transitions out of virtual Turbo cleanly
      await acp.setPermissionMode('bypassPermissions')
      expect(acp.permissionMode).toBe('bypassPermissions')
      expect(acp.applyObservedAcpMode('default')).toBeUndefined()
      expect(acp.permissionMode).toBe('bypassPermissions')
      expect(acp.applyObservedAcpMode('plan')).toBe('plan')
      expect(acp.permissionMode).toBe('plan')
    } finally {
      acp.close()
      await acp.proc.exited
    }

    const wire = await fake.readWire()
    const newCall = wire.find(w => w.method === 'session/new')
    expect(newCall?.params?.additionalDirectories).toEqual([extraDir])
    expect(newCall?.params?.mcpServers).toEqual([
      { type: 'http', name: 'cc-haha-computer-use', url: 'http://127.0.0.1:9999/mcp', headers: [{ name: 'Authorization', value: 'Bearer tok' }] },
    ])
    expect(newCall?.params?._meta).toEqual({
      antigravity: { systemPrompt: { append: 'USE_CU_PROMPT' } },
    })

    // Explicit bypassPermissions launch also uses virtual Turbo (no --dangerously-skip-permissions argv)
    // so leaving Turbo later never requires restarting the subprocess.
    const bypassAcp = await openAntigravityAcp(workDir, { permissionMode: 'bypassPermissions' })
    try {
      expect(bypassAcp.launchedWithBypassPermissions).toBe(false)
      expect(bypassAcp.permissionMode).toBe('bypassPermissions')
    } finally {
      bypassAcp.close()
      await bypassAcp.proc.exited
    }
    const wireAfter = await fake.readWire()
    const bypassSpawn = wireAfter.filter(w => Array.isArray(w.argv)).at(-1)
    expect(bypassSpawn?.argv).toEqual(['acp', '--process-per-session'])
  })

  test('projects Edit/Write/Bash previews, allow_always, invoke_subagent -> Agent with childId, and subagent permission attribution', async () => {
    const fake = await installFakeAgy(sandboxDir, 'write-bash-subagent')
    process.env.PATH = `${fake.binDir}:/usr/bin:/bin`
    const workDir = join(sandboxDir, 'work-sub')
    const appDataDir = join(sandboxDir, 'agy-appdata')
    await mkdir(workDir, { recursive: true })
    // Seed read-only Antigravity disk registry matching Phase 0 verified schema
    const subagentsDir = join(appDataDir, 'brain', 'native-session-1', '.system_generated', 'subagents')
    await mkdir(subagentsDir, { recursive: true })
    await writeFile(join(subagentsDir, 'child-conv-1234.json'), JSON.stringify({
      conversationId: 'child-conv-1234',
      subagentDescriptor: { typeName: 'research', role: 'Code Explorer' },
      state: 'SUBAGENT_STATE_ALIVE',
      spawnStepIndex: 2,
    }), 'utf8')

    const acp = await openAntigravityAcp(workDir)
    const emitted: Record<string, unknown>[] = []
    const appended: Record<string, unknown>[] = []
    const conv = new AntigravityConversation(
      acp,
      msg => emitted.push(msg),
      async entries => { appended.push(...entries) },
      { antigravityAppDataDir: appDataDir },
    )

    try {
      expect(conv.send([{ type: 'text', text: 'do work' }], 'u1')).toBe(true)

      // Wait for Write permission request
      await waitUntil(() => emitted.some(m => m.type === 'control_request'))
      const writePerm = emitted.find(m => m.type === 'control_request') as { request_id: string; request: Record<string, unknown> }
      expect(writePerm.request.tool_name).toBe('Write')
      expect(writePerm.request.display_name).toBe('Antigravity')
      expect(writePerm.request.description).toBe('File new.txt')
      expect(writePerm.request.antigravity_tool_name).toBe('write_file')
      expect(writePerm.request.supports_allow_always).toBe(false)
      expect(writePerm.request.input).toMatchObject({ file_path: '/tmp/new.txt', content: 'hello\n' })
      expect(conv.respond(writePerm.request_id, true)).toBe(true)

      // Wait for child subagent Bash permission request
      await waitUntil(() => emitted.filter(m => m.type === 'control_request').length >= 2)
      const subBashPerm = emitted.filter(m => m.type === 'control_request')[1] as { request_id: string; request: Record<string, unknown> }
      expect(subBashPerm.request.tool_name).toBe('Bash')
      expect(subBashPerm.request.display_name).toBe('Antigravity')
      expect(subBashPerm.request.description).toBe('List files')
      expect(subBashPerm.request.antigravity_tool_name).toBe('run_command')
      expect(subBashPerm.request.subagent_name).toBe('Code Explorer')
      expect(subBashPerm.request.agent_id).toBe('child-conv-1234')
      expect(subBashPerm.request.input).toMatchObject({ command: 'ls -la', description: 'List files' })
      expect(conv.respond(subBashPerm.request_id, true)).toBe(true)

      await conv.pendingTurnCompletion

      // Verify invoke_subagent projected to Agent tool_use + tool_result with agentId
      const agentUse = appended.find(e =>
        e.type === 'assistant' &&
        Array.isArray((e.message as { content?: unknown[] })?.content) &&
        ((e.message as { content: Array<Record<string, unknown>> }).content[0]?.name === 'Agent'),
      )
      expect(agentUse).toBeDefined()
      const agentBlock = ((agentUse!.message as { content: Array<Record<string, unknown>> }).content[0])!
      expect(agentBlock.input).toMatchObject({
        description: 'Code Explorer',
        prompt: 'Inspect files',
        subagent_type: 'research',
        antigravityToolName: 'invoke_subagent',
      })
      const agentResult = appended.find(e =>
        e.type === 'user' &&
        Array.isArray((e.message as { content?: unknown[] })?.content) &&
        ((e.message as { content: Array<Record<string, unknown>> }).content[0]?.tool_use_id === agentBlock.id),
      )
      expect(agentResult).toBeDefined()
      const resultContent = ((agentResult!.message as { content: Array<Record<string, unknown>> }).content[0]?.content)
      expect(String(resultContent)).toContain('agentId: child-conv-1234')
    } finally {
      acp.close()
      await acp.proc.exited
    }
  })

  test('auto-approves injected Computer Use MCP permissions when enabled while prompting for other MCP tools', async () => {
    const fake = await installFakeAgy(sandboxDir, 'cu-auto-approve')
    process.env.PATH = `${fake.binDir}:/usr/bin:/bin`
    const workDir = join(sandboxDir, 'work-cu')
    await mkdir(workDir, { recursive: true })

    let lockReleased = 0
    const mockBridge = {
      serverName: 'cc-haha-computer-use' as const,
      url: 'http://127.0.0.1:12345/mcp',
      token: 'tok',
      mcpServerConfig: { type: 'http' as const, name: 'cc-haha-computer-use', url: 'http://127.0.0.1:12345/mcp' },
      systemPromptAppend: 'prompt',
      isEnabled: () => true,
      abortCurrentTurn: () => {},
      resetTurnAbort: () => {},
      releaseLock: async () => { lockReleased++ },
      close: async () => {},
    } satisfies AntigravityComputerUseBridge

    const acp = await openAntigravityAcp(workDir)
    const emitted: Record<string, unknown>[] = []
    const conv = new AntigravityConversation(
      acp,
      msg => emitted.push(msg),
      async () => {},
      { computerUseBridge: mockBridge },
    )

    try {
      expect(conv.send([{ type: 'text', text: 'use cu' }], 'u-cu')).toBe(true)

      // Only the unrelated third-party MCP tool should emit a control_request
      await waitUntil(() => emitted.some(m => m.type === 'control_request'))
      const perms = emitted.filter(m => m.type === 'control_request') as Array<{ request_id: string; request: Record<string, unknown> }>
      expect(perms).toHaveLength(1)
      expect(perms[0]!.request.antigravity_tool_name).toBe('mcp_thirdparty_tool')
      expect(conv.respond(perms[0]!.request_id, true)).toBe(true)

      await conv.pendingTurnCompletion
      expect(lockReleased).toBeGreaterThanOrEqual(1)

      // Verify Computer Use tool was auto-approved on the wire with allow_cu
      const wire = await fake.readWire()
      const cuReply = wire.find(w => w.id === 'perm-cu-1')
      expect(cuReply?.result).toEqual({ outcome: { outcome: 'selected', optionId: 'allow_cu' } })
    } finally {
      acp.close()
      await acp.proc.exited
    }
  })

  test('end-to-end WS lifecycle: Edit preview + allow_always, in-process config switch, slash commands, usage inspection, /clear detach, and resume', async () => {
    const fake = await installFakeAgy(sandboxDir, 'ready')
    process.env.PATH = `${fake.binDir}:/usr/bin:/bin`
    const workDir = join(sandboxDir, 'ws-project')
    await mkdir(workDir, { recursive: true })

    const server = startServer(0, '127.0.0.1')
    const baseUrl = `http://127.0.0.1:${server.port}`
    const wsBaseUrl = `ws://127.0.0.1:${server.port}`

    try {
      // Create Antigravity session
      const createRes = await fetch(`${baseUrl}/api/sessions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          workDir,
          providerId: ANTIGRAVITY_PROVIDER_ID,
          modelId: ANTIGRAVITY_DEFAULT_MODEL,
          effortLevel: 'high',
          permissionMode: 'default',
        }),
      })
      expect(createRes.status).toBe(201)
      const { sessionId } = await createRes.json() as { sessionId: string }

      // Connect WS
      const received: ServerMessage[] = []
      const ws = new WebSocket(`${wsBaseUrl}/ws/${sessionId}`)
      await new Promise<void>((resolve, reject) => {
        ws.onopen = () => resolve()
        ws.onerror = () => reject(new Error('WS failed to connect'))
      })
      ws.onmessage = (event) => {
        received.push(JSON.parse(String(event.data)) as ServerMessage)
      }
      const send = (msg: ClientMessage) => ws.send(JSON.stringify(msg))

      // Turn 1: sends prompt, receives slash commands + usage + reply
      send({ type: 'user_message', content: 'Hello Antigravity' })
      await waitUntil(() => received.some(m => m.type === 'message_complete'))

      // Slash commands come authoritatively from ACP available_commands_update (no Claude fallback)
      const slashRes = await fetch(`${baseUrl}/api/sessions/${sessionId}/slash-commands`)
      expect(slashRes.status).toBe(200)
      const slashBody = await slashRes.json() as { commands: Array<{ name: string }> }
      expect(slashBody.commands.map(c => c.name)).toEqual(['swarm', 'plan', 'boost'])

      // Context usage reflects ACP usage_update
      const inspRes = await fetch(`${baseUrl}/api/sessions/${sessionId}/inspection?contextOnly=1&summaryOnly=1`)
      expect(inspRes.status).toBe(200)
      const inspBody = await inspRes.json() as { context?: { totalTokens?: number; maxTokens?: number } }
      expect(inspBody.context?.totalTokens).toBe(24000)
      expect(inspBody.context?.maxTokens).toBe(200000)

      // nativeSessionId persisted in launchInfo
      const launchAfterTurn1 = await sessionService.getSessionLaunchInfo(sessionId)
      expect(launchAfterTurn1?.runtimeProviderId).toBe(ANTIGRAVITY_PROVIDER_ID)
      expect(launchAfterTurn1?.nativeSessionId).toBe('native-session-1')

      // Switch model + effort in-process and permission mode to acceptEdits
      send({ type: 'set_runtime_config', providerId: ANTIGRAVITY_PROVIDER_ID, modelId: 'gemini-3.8-flash', effortLevel: 'low' })
      await waitUntil(() => received.some(m => m.type === 'runtime_config_applied' && m.modelId === 'gemini-3.8-flash'))

      send({ type: 'set_permission_mode', mode: 'acceptEdits' })
      await waitUntil(() => received.some(m => m.type === 'permission_mode_changed' && m.mode === 'acceptEdits'))

      // Unsupported mode dontAsk returns error
      send({ type: 'set_permission_mode', mode: 'dontAsk' })
      await waitUntil(() => received.some(m => m.type === 'error' && m.code === 'ANTIGRAVITY_UNSUPPORTED'))

      // Turn 2: Edit permission with allow_always!
      const countBeforeTurn2 = received.filter(m => m.type === 'message_complete').length
      send({ type: 'user_message', content: 'Please edit [edit-perm]' })
      await waitUntil(() => received.some(m => m.type === 'permission_request'))
      const permMsg = received.find(m => m.type === 'permission_request') as Extract<ServerMessage, { type: 'permission_request' }>
      expect(permMsg.toolName).toBe('Edit')
      expect(permMsg.displayName).toBe('Antigravity')
      expect(permMsg.description).toBe('File demo.txt')
      expect(permMsg.antigravityToolName).toBe('edit_file')
      expect(permMsg.supportsAllowAlways).toBe(true)
      expect(permMsg.input).toMatchObject({ file_path: '/tmp/demo.txt', old_string: 'world', new_string: 'antigravity' })

      send({ type: 'permission_response', requestId: permMsg.requestId, allowed: true, rule: 'always' })
      await waitUntil(() => received.filter(m => m.type === 'message_complete').length > countBeforeTurn2)

      // Verify allow_always_id was sent on the ACP wire
      const wireBeforeClear = await fake.readWire()
      const editReply = wireBeforeClear.find(w => w.id === 'perm-edit-1')
      expect(editReply?.result).toEqual({ outcome: { outcome: 'selected', optionId: 'allow_always_id' } })

      // /clear detaches old nativeSessionId and next turn creates a fresh session/new
      await writeFile(fake.modeFile, 'fresh', 'utf8')
      const countBeforeClear = received.filter(m => m.type === 'message_complete').length
      send({ type: 'user_message', content: '/clear' })
      await waitUntil(() => received.some(m => m.type === 'system_notification' && m.subtype === 'session_cleared'))
      await waitUntil(() => received.filter(m => m.type === 'message_complete').length > countBeforeClear)

      const launchAfterClear = await sessionService.getSessionLaunchInfo(sessionId)
      expect(launchAfterClear?.nativeSessionId).toBeUndefined()

      const countBeforeFresh = received.filter(m => m.type === 'message_complete').length
      send({ type: 'user_message', content: 'Fresh start after clear' })
      await waitUntil(() => received.filter(m => m.type === 'message_complete').length > countBeforeFresh)

      const launchAfterFresh = await sessionService.getSessionLaunchInfo(sessionId)
      expect(launchAfterFresh?.nativeSessionId).toBe('native-session-fresh-2')

      // Stop process and send another turn -> resumes persisted native-session-fresh-2 via session/resume
      await conversationService.stopSessionAndWait(sessionId, 2_000, { requireExit: true })
      const countBeforeResume = received.filter(m => m.type === 'message_complete').length
      send({ type: 'user_message', content: 'Continue after restart' })
      await waitUntil(() => received.filter(m => m.type === 'message_complete').length > countBeforeResume)

      const wireAfterResume = await fake.readWire()
      const resumeCall = wireAfterResume.find(w => w.method === 'session/resume')
      expect(resumeCall?.params?.sessionId).toBe('native-session-fresh-2')

      ws.close()
    } finally {
      await conversationService.stopAllSessionsAndWait(2_000)
      server.stop(true)
    }
  }, 20_000)

  test('fixed-option AskUserQuestion rejects free text and resolves chosen option on wire', async () => {
    const fake = await installFakeAgy(sandboxDir, 'fixed-options')
    process.env.PATH = `${fake.binDir}:/usr/bin:/bin`
    const workDir = join(sandboxDir, 'work-q')
    await mkdir(workDir, { recursive: true })

    const acp = await openAntigravityAcp(workDir)
    const emitted: Record<string, unknown>[] = []
    const conv = new AntigravityConversation(acp, msg => emitted.push(msg), async () => {})
    try {
      expect(conv.send([{ type: 'text', text: 'ask me' }], 'u-q')).toBe(true)
      await waitUntil(() => emitted.some(m => m.type === 'control_request'))
      const req = emitted.find(m => m.type === 'control_request') as { request_id: string; request: Record<string, unknown> }
      expect(req.request.tool_name).toBe('AskUserQuestion')
      expect((req.request.input as { allowFreeText?: boolean }).allowFreeText).toBe(false)

      // Free-text option not in provided list is rejected
      expect(conv.respond(req.request_id, true, { answers: { 'Pick target': 'Custom Free Text' } })).toBe(false)
      // Provided option succeeds
      expect(conv.respond(req.request_id, true, { answers: { 'Pick target': 'Mobile' } })).toBe(true)
      await conv.pendingTurnCompletion

      const wire = await fake.readWire()
      const qReply = wire.find(w => w.id === 'perm-q1')
      expect(qReply?.result).toEqual({ outcome: { outcome: 'selected', optionId: 'opt_mobile' } })
    } finally {
      acp.close()
      await acp.proc.exited
    }
  })

  test('ACP elicitation/create projects multi-question single/multi-select + write-in to native AskUserQuestion over WS and supports Chat about this, decline, cancel, subagent attribution, and invalid-schema fallback', async () => {
    const fake = await installFakeAgy(sandboxDir, 'elicitation-multi')
    process.env.PATH = `${fake.binDir}:/usr/bin:/bin`
    const workDir = join(sandboxDir, 'work-elicit')
    await mkdir(workDir, { recursive: true })

    const server = startServer(0, '127.0.0.1')
    const baseUrl = `http://127.0.0.1:${server.port}`
    const wsBaseUrl = `ws://127.0.0.1:${server.port}`

    let ws: WebSocket | undefined
    try {
      const createRes = await fetch(`${baseUrl}/api/sessions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          workDir,
          providerId: ANTIGRAVITY_PROVIDER_ID,
          modelId: ANTIGRAVITY_DEFAULT_MODEL,
          effortLevel: 'high',
          permissionMode: 'default',
        }),
      })
      expect(createRes.status).toBe(201)
      const { sessionId } = await createRes.json() as { sessionId: string }

      const received: ServerMessage[] = []
      ws = new WebSocket(`${wsBaseUrl}/ws/${sessionId}`)
      await new Promise<void>((resolve, reject) => {
        ws!.onopen = () => resolve()
        ws!.onerror = () => reject(new Error('WS failed to connect'))
      })
      ws.onmessage = (event) => {
        received.push(JSON.parse(String(event.data)) as ServerMessage)
      }
      const send = (msg: ClientMessage) => ws!.send(JSON.stringify(msg))

      // Turn 1: multi-question mixed single-select, multi-select (with comma in label), custom write-in, and free-text-only
      send({ type: 'user_message', content: 'Ask multiple questions [elicitation-multi]' })
      await waitUntil(() => received.some(m => m.type === 'permission_request'))

      const permReq = received.find(m => m.type === 'permission_request') as Extract<ServerMessage, { type: 'permission_request' }>
      expect(permReq.toolName).toBe('AskUserQuestion')
      expect(permReq.toolUseId).toBe('call_elicit_multi')
      expect(permReq.input).toEqual({
        allowFreeText: true,
        allowImages: false,
        questions: [
          {
            question: 'Choose implementation plan',
            header: 'Q1',
            multiSelect: false,
            options: [{ label: '(Recommended) Plan A' }, { label: 'Plan B' }],
          },
          {
            question: 'Enable extra features',
            header: 'Q2',
            multiSelect: true,
            options: [{ label: 'Strict TypeScript' }, { label: 'Lint, format, and checks' }, { label: 'Unit tests' }],
          },
          {
            question: 'How to verify?',
            header: 'Q3',
            multiSelect: false,
            options: [{ label: 'Run locally' }, { label: 'Skip tests' }],
          },
          {
            question: 'Any extra notes?',
            header: 'Q4',
            multiSelect: false,
          },
        ],
      })

      // Held ask_question must NOT have emitted a duplicate raw "Antigravity: Run ask_question" tool_use
      const toolUses = received.filter(m => m.type === 'tool_use_complete') as Array<Extract<ServerMessage, { type: 'tool_use_complete' }>>
      expect(toolUses.map(t => t.toolName)).toEqual(['AskUserQuestion'])

      // Submitting empty answers is rejected cleanly with PERMISSION_RESPONSE_INVALID
      const errCountBeforeEmpty = received.filter(m => m.type === 'error').length
      send({ type: 'permission_response', requestId: permReq.requestId, allowed: true, updatedInput: { answers: {} } })
      await waitUntil(() => received.filter(m => m.type === 'error').length > errCountBeforeEmpty)
      expect((received.filter(m => m.type === 'error').at(-1) as Extract<ServerMessage, { type: 'error' }>).code).toBe('PERMISSION_RESPONSE_INVALID')

      // Submit mixed answers: Q1 option + additional note, Q2 multi-select (with comma in option label), Q3 pure free text, Q4 free-text-only
      send({
        type: 'permission_response',
        requestId: permReq.requestId,
        allowed: true,
        updatedInput: {
          answers: {
            'Choose implementation plan': '(Recommended) Plan A',
            'Enable extra features': 'Strict TypeScript, Lint, format, and checks',
            'How to verify?': 'Run CI smoke only',
            'Any extra notes?': 'Keep diff small',
          },
          annotations: {
            'Choose implementation plan': { notes: 'Prefer zero new deps' },
          },
        },
      })
      await waitUntil(() => received.some(m => m.type === 'message_complete'))

      const wire = await fake.readWire()
      const elicitReply = wire.find(w => w.id === 'elicit-multi-1')
      expect(elicitReply?.result).toEqual({
        action: 'accept',
        content: {
          q1: 'opt_plan_a',
          q1_other: 'Prefer zero new deps',
          q2: ['opt_ts', 'opt_lint'],
          q3_other: 'Run CI smoke only',
          q4_other: 'Keep diff small',
        },
      })

      // Reloaded session transcript preserves structured AskUserQuestion answers + annotations
      const detailRes = await fetch(`${baseUrl}/api/sessions/${sessionId}`)
      expect(detailRes.status).toBe(200)
      const detail = await detailRes.json() as { messages?: Array<{ type: string; content: unknown }> }
      const toolResultEntry = (detail.messages ?? []).find(m =>
        (m.type === 'user' || m.type === 'tool_result') &&
        Array.isArray(m.content) &&
        m.content.some((b: Record<string, unknown>) => b.type === 'tool_result' && b.tool_use_id === 'call_elicit_multi'),
      )
      const resultBlock = ((toolResultEntry?.content as Array<Record<string, unknown>> | undefined) ?? [])
        .find(b => b.type === 'tool_result' && b.tool_use_id === 'call_elicit_multi')
      expect(resultBlock?.content).toMatchObject({
        answers: {
          'Choose implementation plan': '(Recommended) Plan A',
          'Enable extra features': 'Strict TypeScript, Lint, format, and checks',
          'How to verify?': 'Run CI smoke only',
          'Any extra notes?': 'Keep diff small',
        },
        annotations: {
          'Choose implementation plan': { notes: 'Prefer zero new deps' },
        },
      })

      // Turn 2: "Chat about this" (allowed: false + denyMessage) forwards clarify prompt via q1_other and persists handedOff result
      const permsBeforeChat = received.filter(m => m.type === 'permission_request').length
      const completesBeforeChat = received.filter(m => m.type === 'message_complete').length
      send({ type: 'user_message', content: 'Ask again [elicitation-multi]' })
      await waitUntil(() => received.filter(m => m.type === 'permission_request').length > permsBeforeChat)
      const permReq2 = received.filter(m => m.type === 'permission_request').at(-1) as Extract<ServerMessage, { type: 'permission_request' }>
      send({
        type: 'permission_response',
        requestId: permReq2.requestId,
        allowed: false,
        denyMessage: '- "Choose implementation plan"\n  Answer: (Recommended) Plan A',
      })
      await waitUntil(() => received.filter(m => m.type === 'message_complete').length > completesBeforeChat)

      const wireAfterChat = await fake.readWire()
      const chatReply = wireAfterChat.filter(w => w.id === 'elicit-multi-1').at(-1)
      const chatResult = chatReply?.result as { action?: string; content?: { q1_other?: string } } | undefined
      expect(chatResult?.action).toBe('accept')
      expect(typeof chatResult?.content?.q1_other).toBe('string')
      expect(chatResult?.content?.q1_other).toContain('The user wants to clarify these questions.')
      expect(chatResult?.content?.q1_other).toContain('Answer: (Recommended) Plan A')
      const handedOffResult = received
        .filter(m => m.type === 'tool_result' && m.toolUseId === 'call_elicit_multi')
        .at(-1) as Extract<ServerMessage, { type: 'tool_result' }>
      expect(handedOffResult?.content).toMatchObject({ handedOff: true })

      ws.close()
    } finally {
      ws?.close()
      await conversationService.stopAllSessionsAndWait(2_000)
      server.stop(true)
    }

    // Direct unit checks: generic decline (no denyMessage), turn cancel -> { action: 'cancel' }, unsupported mode -> -32602, subagent attribution
    const replies: Array<{ id: number | string; result?: Record<string, unknown>; errorCode?: number }> = []
    const emitted: Array<Record<string, unknown>> = []
    let onMessage: ((method: string, params: Record<string, unknown>, id?: number | string) => void) | undefined
    let resolvePrompt!: (value: Record<string, unknown>) => void

    const appDataDir = join(sandboxDir, 'elicit-sub-appdata')
    const subagentsDir = join(appDataDir, 'brain', 'native-elicit-unit', '.system_generated', 'subagents')
    await mkdir(subagentsDir, { recursive: true })
    await writeFile(join(subagentsDir, 'child-elicit-1234.json'), JSON.stringify({
      conversationId: 'child-elicit-1234',
      subagentDescriptor: { typeName: 'research', role: 'Planner Helper' },
      state: 'SUBAGENT_STATE_ALIVE',
      spawnStepIndex: 1,
    }), 'utf8')

    const unitAcp = {
      sessionId: 'native-elicit-unit',
      modelId: 'gemini-4-neon',
      supportsImages: true,
      isOpen: true,
      initialAvailableCommands: [],
      launchedWithBypassPermissions: false,
      permissionMode: 'default' as const,
      drained: Promise.resolve(),
      set onMessage(fn: typeof onMessage) { onMessage = fn },
      get onMessage() { return onMessage },
      prompt: () => new Promise<Record<string, unknown>>(resolve => { resolvePrompt = resolve }),
      reply: (id: number | string, result?: Record<string, unknown>, errorCode?: number) => {
        replies.push({ id, result, errorCode })
        return true
      },
      cancel: () => {
        setTimeout(() => resolvePrompt({ stopReason: 'cancelled' }), 5)
        return true
      },
      end: () => {},
      close: () => {},
    }

    const conv = new AntigravityConversation(
      unitAcp as unknown as ConstructorParameters<typeof AntigravityConversation>[0],
      msg => emitted.push(msg),
      async () => {},
      { antigravityAppDataDir: appDataDir },
    )

    expect(conv.send([{ type: 'text', text: 'start' }], 'u-elicit-unit')).toBe(true)
    await waitUntil(() => typeof resolvePrompt === 'function')

    // 1. Non-form elicitation (e.g. mode: 'url') returns JSON-RPC -32602 so AGY can fall back safely
    onMessage?.('elicitation/create', {
      sessionId: 'native-elicit-unit',
      mode: 'url',
      message: 'Open URL',
      url: 'https://example.invalid',
    }, 'elicit-url')
    expect(replies.at(-1)).toEqual({ id: 'elicit-url', result: undefined, errorCode: -32602 })

    // 2. Unrecognized non-question form schema also returns -32602
    onMessage?.('elicitation/create', {
      sessionId: 'native-elicit-unit',
      mode: 'form',
      message: 'Enter API token',
      requestedSchema: {
        type: 'object',
        properties: { apiToken: { type: 'string', title: 'API Token' } },
      },
    }, 'elicit-unknown-field')
    expect(replies.at(-1)).toEqual({ id: 'elicit-unknown-field', result: undefined, errorCode: -32602 })

    // 3. Subagent elicitation carries subagent_name + agent_id, and generic decline (no denyMessage) replies { action: 'decline' }
    onMessage?.('elicitation/create', {
      sessionId: 'native-elicit-unit',
      toolCallId: 'child-elicit-1234:call_7',
      mode: 'form',
      message: 'The agent has a question.',
      requestedSchema: {
        type: 'object',
        properties: {
          q1: { type: 'string', title: 'Target branch?', oneOf: [{ const: 'main', title: 'main' }] },
          q1_other: { type: 'string', title: 'Other' },
        },
      },
    }, 'elicit-sub-decline')
    const subReq = emitted.filter(m => m.type === 'control_request').at(-1) as { request_id: string; request: Record<string, unknown> }
    expect(subReq.request.tool_name).toBe('AskUserQuestion')
    expect(subReq.request.subagent_name).toBe('Planner Helper')
    expect(subReq.request.agent_id).toBe('child-elicit-1234')
    expect(conv.respond(subReq.request_id, false)).toBe(true)
    expect(replies.at(-1)).toEqual({ id: 'elicit-sub-decline', result: { action: 'decline' }, errorCode: undefined })

    // 4. Turn cancel replies { action: 'cancel' } to pending elicitation
    onMessage?.('elicitation/create', {
      sessionId: 'native-elicit-unit',
      toolCallId: 'call_cancel_elicit',
      mode: 'form',
      message: 'The agent has a question.',
      requestedSchema: {
        type: 'object',
        properties: {
          q1: { type: 'string', title: 'Proceed?', oneOf: [{ const: 'yes', title: 'Yes' }] },
          q1_other: { type: 'string', title: 'Other' },
        },
      },
    }, 'elicit-cancel-1')
    expect(conv.cancel()).toBe(true)
    await conv.pendingTurnCompletion
    expect(replies.find(r => r.id === 'elicit-cancel-1')).toEqual({
      id: 'elicit-cancel-1',
      result: { action: 'cancel' },
      errorCode: undefined,
    })
  }, 20_000)

  test('auth-status hasAuth is true ONLY on ready (false on unchecked/error/login_required) and discoverAntigravity enforces bounded SIGKILL exit timeout', async () => {
    const fake = await installFakeAgy(sandboxDir, 'error-discover')
    process.env.PATH = `${fake.binDir}:/usr/bin:/bin`

    // Unchecked before discovery -> hasAuth: false
    const uncheckedRes = await handleProvidersApi(
      new Request(`http://127.0.0.1/api/providers/auth-status?providerId=${ANTIGRAVITY_PROVIDER_ID}`),
      new URL(`http://127.0.0.1/api/providers/auth-status?providerId=${ANTIGRAVITY_PROVIDER_ID}`),
      ['api', 'providers', 'auth-status'],
    )
    expect(await uncheckedRes.json()).toMatchObject({ hasAuth: false, antigravityStatus: 'unchecked' })

    // Error after failed discovery -> hasAuth: false
    const errStatus = await discoverAntigravity()
    expect(errStatus.status).toBe('error')
    const errAuthRes = await handleProvidersApi(
      new Request(`http://127.0.0.1/api/providers/auth-status?providerId=${ANTIGRAVITY_PROVIDER_ID}`),
      new URL(`http://127.0.0.1/api/providers/auth-status?providerId=${ANTIGRAVITY_PROVIDER_ID}`),
      ['api', 'providers', 'auth-status'],
    )
    expect(await errAuthRes.json()).toMatchObject({ hasAuth: false, antigravityStatus: 'error' })

    // Hung agy that ignores SIGTERM -> discoverAntigravity force-kills with SIGKILL in bounded time and returns ready
    await writeFile(fake.modeFile, 'hang-sigterm', 'utf8')
    const started = Date.now()
    const readyStatus = await discoverAntigravity({ exitTimeoutMs: 120 })
    const elapsedMs = Date.now() - started
    expect(readyStatus.status).toBe('ready')
    expect(elapsedMs).toBeLessThan(3_000)

    const readyAuthRes = await handleProvidersApi(
      new Request(`http://127.0.0.1/api/providers/auth-status?providerId=${ANTIGRAVITY_PROVIDER_ID}`),
      new URL(`http://127.0.0.1/api/providers/auth-status?providerId=${ANTIGRAVITY_PROVIDER_ID}`),
      ['api', 'providers', 'auth-status'],
    )
    expect(await readyAuthRes.json()).toMatchObject({ hasAuth: true, antigravityStatus: 'ready' })
  })

  test('discoverAntigravity tolerates Windows temp-dir EBUSY cleanup errors and terminates Windows process trees via taskkill', async () => {
    const fake = await installFakeAgy(sandboxDir, 'ready')
    process.env.PATH = `${fake.binDir}:/usr/bin:/bin`

    // 1. A locked temp directory (e.g. Windows EBUSY/EPERM) must not turn a
    // completed discovery into an unhandled rejection / HTTP 500.
    const leakedDirs: string[] = []
    try {
      const readyStatus = await discoverAntigravity({
        removeDir: async (dir) => {
          leakedDirs.push(dir)
          throw Object.assign(new Error(`EBUSY: resource busy or locked, rmdir '${dir}'`), { code: 'EBUSY' })
        },
      })
      expect(readyStatus.status).toBe('ready')
      expect(readyStatus.version).toBe('1.5.17')
      expect(readyStatus.models.length).toBe(2)
      expect(leakedDirs).toHaveLength(1)

      // Same resilience when discovery reports login_required while temp cleanup fails.
      await writeFile(fake.modeFile, 'login', 'utf8')
      const loginStatus = await discoverAntigravity({
        removeDir: async (dir) => {
          leakedDirs.push(dir)
          throw Object.assign(new Error(`EPERM: operation not permitted, rmdir '${dir}'`), { code: 'EPERM' })
        },
      })
      expect(loginStatus.status).toBe('login_required')
      expect(leakedDirs).toHaveLength(2)
    } finally {
      for (const dir of leakedDirs) {
        await rm(dir, { recursive: true, force: true })
      }
    }

    // 2. On Windows, discovery stops the whole agy process tree with System32 taskkill
    // before falling back to direct process termination.
    await writeFile(fake.modeFile, 'ready', 'utf8')
    const taskkillCalls: Array<{ cmd: string[]; options: unknown }> = []
    const winStatus = await discoverAntigravity({
      platform: 'win32',
      env: { SystemRoot: 'C:\\Windows' },
      exitTimeoutMs: 120,
      spawnTaskkill: (cmd, options) => {
        taskkillCalls.push({ cmd, options })
        const pid = Number(cmd[2])
        if (Number.isInteger(pid) && pid > 0) {
          try { process.kill(pid, 'SIGTERM') } catch { /* already exited */ }
        }
        return { exited: Promise.resolve(0) }
      },
    })
    expect(winStatus.status).toBe('ready')
    expect(taskkillCalls).toHaveLength(1)
    expect(taskkillCalls[0]?.cmd[0]).toBe('C:\\Windows\\System32\\taskkill.exe')
    expect(taskkillCalls[0]?.cmd[1]).toBe('/PID')
    expect(Number(taskkillCalls[0]?.cmd[2])).toBeGreaterThan(0)
    expect(taskkillCalls[0]?.cmd.slice(3)).toEqual(['/T', '/F'])
    expect(taskkillCalls[0]?.options).toEqual({
      stdin: 'ignore',
      stdout: 'ignore',
      stderr: 'ignore',
      windowsHide: true,
    })

    // 3. When taskkill fails on Windows, discovery falls back to direct kill and still resolves ready.
    const fallbackCalls: string[][] = []
    const fallbackStatus = await discoverAntigravity({
      platform: 'win32',
      env: { SystemRoot: 'C:\\Windows' },
      exitTimeoutMs: 120,
      spawnTaskkill: (cmd) => {
        fallbackCalls.push(cmd)
        return { exited: Promise.resolve(128) }
      },
    })
    expect(fallbackStatus.status).toBe('ready')
    expect(fallbackCalls).toHaveLength(1)
  })

  test('openAntigravityAcp rejects non-default mode when mode configOption is absent, allows in-process Turbo, and retains legacy launchedWithBypassPermissions exit guard', async () => {
    const fake = await installFakeAgy(sandboxDir, 'no-mode-config')
    process.env.PATH = `${fake.binDir}:/usr/bin:/bin`
    const workDir = join(sandboxDir, 'work-no-mode')
    await mkdir(workDir, { recursive: true })

    // Requesting acceptEdits when CLI exposes no mode configOption must throw ANTIGRAVITY_UNSUPPORTED
    await expect(
      openAntigravityAcp(workDir, { permissionMode: 'acceptEdits' }),
    ).rejects.toMatchObject({ code: 'ANTIGRAVITY_UNSUPPORTED' })

    // Default mode still succeeds when mode configOption is absent
    const defaultAcp = await openAntigravityAcp(workDir, { permissionMode: 'default' })
    try {
      expect(defaultAcp.permissionMode).toBe('default')
    } finally {
      defaultAcp.close()
      await defaultAcp.proc.exited
    }

    // Virtual bypassPermissions succeeds even without mode configOption and leaves cleanly to default
    const bypassAcp = await openAntigravityAcp(workDir, { permissionMode: 'bypassPermissions' })
    try {
      expect(bypassAcp.permissionMode).toBe('bypassPermissions')
      await bypassAcp.setPermissionMode('default')
      expect(bypassAcp.permissionMode).toBe('default')
      await expect(bypassAcp.setPermissionMode('acceptEdits')).rejects.toMatchObject({ code: 'ANTIGRAVITY_UNSUPPORTED' })
      await expect(bypassAcp.setPermissionMode('dontAsk')).rejects.toMatchObject({ code: 'ANTIGRAVITY_UNSUPPORTED' })
    } finally {
      bypassAcp.close()
      await bypassAcp.proc.exited
    }
    const wire = await fake.readWire()
    expect(wire.filter(w => w.method === 'session/set_config_option' && w.params?.configId === 'mode')).toHaveLength(0)

    // Defensive compatibility: a legacy process explicitly marked launchedWithBypassPermissions still refuses in-process exit
    const rpcCalls: string[] = []
    const legacyBypass = new AntigravityAcp(
      {
        request: async (method: string) => {
          rpcCalls.push(method)
          return {}
        },
      } as never,
      {
        sessionId: 'legacy-bypass-session',
        modelId: 'gemini-4-neon',
        effortLevel: 'high',
        permissionMode: 'bypassPermissions',
        launchedWithBypassPermissions: true,
        supportsImages: true,
        supportsHttpMcp: true,
        supportsSystemPromptAppend: true,
        supportsSessionClose: true,
        supportsNativeFork: false,
        authKey: 'test',
        authEpoch: 0,
        modeConfigId: 'mode',
        availableModels: [],
        availableEfforts: [],
        availableModes: ['default', 'accept-edits', 'auto', 'plan'],
        initialAvailableCommands: [],
      },
    )
    await expect(legacyBypass.setPermissionMode('default')).rejects.toThrow(ANTIGRAVITY_BYPASS_EXIT_REQUIRES_RESTART)
    await expect(legacyBypass.setPermissionMode('acceptEdits')).rejects.toThrow(ANTIGRAVITY_BYPASS_EXIT_REQUIRES_RESTART)
    expect(rpcCalls).toHaveLength(0)

    // Unknown initial ACP mode value (e.g. a future CLI mode 'review') must NOT be short-circuited as 'default'
    const unknownRpcCalls: Array<{ method: string; params: Record<string, unknown> }> = []
    const unknownModeAcp = new AntigravityAcp(
      {
        request: async (method: string, params: Record<string, unknown>) => {
          unknownRpcCalls.push({ method, params })
          return { configOptions: [{ id: 'mode', category: 'mode', type: 'select', currentValue: String(params.value) }] }
        },
      } as never,
      {
        sessionId: 'unknown-mode-session',
        modelId: 'gemini-4-neon',
        effortLevel: 'high',
        permissionMode: 'default',
        acpMode: 'review',
        launchedWithBypassPermissions: false,
        supportsImages: true,
        supportsHttpMcp: true,
        supportsSystemPromptAppend: true,
        supportsSessionClose: true,
        supportsNativeFork: false,
        authKey: 'test',
        authEpoch: 0,
        modeConfigId: 'mode',
        availableModels: [],
        availableEfforts: [],
        availableModes: ['default', 'accept-edits', 'auto', 'plan'],
        initialAvailableCommands: [],
      },
    )
    await unknownModeAcp.setPermissionMode('bypassPermissions')
    expect(unknownModeAcp.permissionMode).toBe('bypassPermissions')
    expect(unknownRpcCalls).toHaveLength(1)
    expect(unknownRpcCalls[0]?.params).toMatchObject({ configId: 'mode', value: 'default' })

    // Re-observing an unknown ACP mode also prevents a subsequent default switch from short-circuiting
    expect(unknownModeAcp.applyObservedAcpMode('review')).toBeUndefined()
    await unknownModeAcp.setPermissionMode('default')
    expect(unknownModeAcp.permissionMode).toBe('default')
    expect(unknownRpcCalls).toHaveLength(2)
    expect(unknownRpcCalls[1]?.params).toMatchObject({ configId: 'mode', value: 'default' })
  })

  test('requestPermission merges prior tool_call fields for sparse permission payloads (CU auto-approve + Edit diff)', async () => {
    const fake = await installFakeAgy(sandboxDir, 'sparse-perm')
    process.env.PATH = `${fake.binDir}:/usr/bin:/bin`
    const workDir = join(sandboxDir, 'work-sparse')
    await mkdir(workDir, { recursive: true })

    const mockBridge = {
      serverName: 'cc-haha-computer-use' as const,
      url: 'http://127.0.0.1:12345/mcp',
      token: 'tok',
      mcpServerConfig: { type: 'http' as const, name: 'cc-haha-computer-use', url: 'http://127.0.0.1:12345/mcp' },
      systemPromptAppend: 'prompt',
      isEnabled: () => true,
      abortCurrentTurn: () => {},
      resetTurnAbort: () => {},
      releaseLock: async () => {},
      close: async () => {},
    } satisfies AntigravityComputerUseBridge

    const acp = await openAntigravityAcp(workDir)
    const emitted: Record<string, unknown>[] = []
    const conv = new AntigravityConversation(
      acp,
      msg => emitted.push(msg),
      async () => {},
      { computerUseBridge: mockBridge },
    )
    try {
      expect(conv.send([{ type: 'text', text: 'sparse test' }], 'u-sparse')).toBe(true)
      await waitUntil(() => emitted.some(m => m.type === 'control_request'))
      const perms = emitted.filter(m => m.type === 'control_request') as Array<{ request_id: string; request: Record<string, unknown> }>
      // Sparse CU permission was auto-approved because name was merged from prior tool_call!
      expect(perms).toHaveLength(1)
      expect(perms[0]!.request.tool_name).toBe('Edit')
      expect(perms[0]!.request.display_name).toBe('Antigravity')
      expect(perms[0]!.request.description).toBe('Edit sparse.txt')
      expect(perms[0]!.request.antigravity_tool_name).toBe('edit_file')
      expect(perms[0]!.request.input).toMatchObject({ file_path: '/tmp/sparse.txt', old_string: 'old', new_string: 'new' })
      expect(conv.respond(perms[0]!.request_id, true)).toBe(true)
      await conv.pendingTurnCompletion

      const wire = await fake.readWire()
      expect(wire.find(w => w.id === 'perm-sparse-cu')?.result).toEqual({ outcome: { outcome: 'selected', optionId: 'allow_sparse_cu' } })
    } finally {
      acp.close()
      await acp.proc.exited
    }
  })

  test('flushes invoke_subagent tool_use before turn ends, parses conversationId from tool.content, and excludes Swarm workers & mismatched roles', async () => {
    const fake = await installFakeAgy(sandboxDir, 'subagent-filter-flush')
    process.env.PATH = `${fake.binDir}:/usr/bin:/bin`
    const workDir = join(sandboxDir, 'work-sub-filter')
    const appDataDir = join(sandboxDir, 'agy-appdata-filter')
    await mkdir(workDir, { recursive: true })
    const subagentsDir = join(appDataDir, 'brain', 'native-session-1', '.system_generated', 'subagents')
    await mkdir(subagentsDir, { recursive: true })
    // Seed a Swarm worker and a mismatched role subagent — neither should match (research, Security Auditor)
    await writeFile(join(subagentsDir, 'swarm-worker-1111.json'), JSON.stringify({
      conversationId: 'swarm-worker-1111',
      subagentDescriptor: { typeName: 'worker', role: 'Swarm Worker (reader)' },
      state: 'SUBAGENT_STATE_ALIVE',
      spawnStepIndex: 1,
    }), 'utf8')
    await writeFile(join(subagentsDir, 'wrong-role-2222.json'), JSON.stringify({
      conversationId: 'wrong-role-2222',
      subagentDescriptor: { typeName: 'research', role: 'Code Explorer' },
      state: 'SUBAGENT_STATE_ALIVE',
      spawnStepIndex: 2,
    }), 'utf8')

    const acp = await openAntigravityAcp(workDir)
    const emitted: Record<string, unknown>[] = []
    const appended: Record<string, unknown>[] = []
    const conv = new AntigravityConversation(
      acp,
      msg => emitted.push(msg),
      async entries => { appended.push(...entries) },
      { antigravityAppDataDir: appDataDir },
    )
    try {
      expect(conv.send([{ type: 'text', text: 'run subagents' }], 'u-sub-f')).toBe(true)
      await waitUntil(() => emitted.some(m => m.type === 'control_request'))

      // BEFORE answering gate permission (parent turn is still in progress!), invoke_subagent tool_use was ALREADY flushed!
      await waitUntil(() => appended.some(e =>
        e.type === 'assistant' &&
        Array.isArray((e.message as { content?: unknown[] })?.content) &&
        (e.message as { content: Array<Record<string, unknown>> }).content[0]?.id === 'call_sub_content',
      ))
      expect(conv.isResponding).toBe(true)

      const gatePerm = emitted.find(m => m.type === 'control_request') as { request_id: string }
      expect(conv.respond(gatePerm.request_id, true)).toBe(true)
      await conv.pendingTurnCompletion

      // call_sub_content parsed conversationId from tool.content JSON
      const contentResult = appended.find(e =>
        e.type === 'user' &&
        Array.isArray((e.message as { content?: unknown[] })?.content) &&
        (e.message as { content: Array<Record<string, unknown>> }).content[0]?.tool_use_id === 'call_sub_content',
      )
      expect(String((contentResult?.message as { content: Array<Record<string, unknown>> })?.content[0]?.content)).toContain('agentId: child-from-json-1234')

      // call_sub_mismatch must NOT claim swarm-worker-1111 or wrong-role-2222!
      const mismatchResult = appended.find(e =>
        e.type === 'user' &&
        Array.isArray((e.message as { content?: unknown[] })?.content) &&
        (e.message as { content: Array<Record<string, unknown>> }).content[0]?.tool_use_id === 'call_sub_mismatch',
      )
      const mismatchText = String((mismatchResult?.message as { content: Array<Record<string, unknown>> })?.content[0]?.content)
      expect(mismatchText).not.toContain('swarm-worker-1111')
      expect(mismatchText).not.toContain('wrong-role-2222')
    } finally {
      acp.close()
      await acp.proc.exited
    }
  })

  test('WS bypass enter/leave restarts cleanly with nativeSessionId resume, defers during detached turn, rolls back config failures, handles AntigravityError without leaking callbacks, and returns 409 on subagent POST', async () => {
    const fake = await installFakeAgy(sandboxDir, 'effort-fail')
    process.env.PATH = `${fake.binDir}:/usr/bin:/bin`
    const workDir = join(sandboxDir, 'ws-review-fixes')
    await mkdir(workDir, { recursive: true })

    const server = startServer(0, '127.0.0.1')
    const baseUrl = `http://127.0.0.1:${server.port}`
    const wsBaseUrl = `ws://127.0.0.1:${server.port}`

    try {
      const createRes = await fetch(`${baseUrl}/api/sessions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          workDir,
          providerId: ANTIGRAVITY_PROVIDER_ID,
          modelId: ANTIGRAVITY_DEFAULT_MODEL,
          effortLevel: 'high',
          permissionMode: 'default',
        }),
      })
      expect(createRes.status).toBe(201)
      const { sessionId } = await createRes.json() as { sessionId: string }

      const received: ServerMessage[] = []
      const ws = new WebSocket(`${wsBaseUrl}/ws/${sessionId}`)
      await new Promise<void>((resolve, reject) => {
        ws.onopen = () => resolve()
        ws.onerror = () => reject(new Error('WS failed to connect'))
      })
      ws.onmessage = (event) => {
        received.push(JSON.parse(String(event.data)) as ServerMessage)
      }
      const send = (msg: ClientMessage) => ws.send(JSON.stringify(msg))

      // Turn 1 starts the ACP process
      send({ type: 'user_message', content: 'Init session' })
      await waitUntil(() => received.some(m => m.type === 'message_complete'))

      // #8 Partial failure: setModel(gemini-3.8-flash) succeeds, then setEffortLevel(xhigh) fails!
      send({ type: 'set_runtime_config', providerId: ANTIGRAVITY_PROVIDER_ID, modelId: 'gemini-3.8-flash', effortLevel: 'xhigh' })
      await waitUntil(() => received.some(m => m.type === 'error' && m.code === 'ANTIGRAVITY_CONNECTION_FAILED'))
      // session.runtimeSelection & initMessage MUST already reflect gemini-3.8-flash (not stale gemini-4-neon!)
      expect(conversationService.getSessionRuntimeSelection(sessionId)?.modelId).toBe('gemini-3.8-flash')
      expect(conversationService.getSessionInitMessage(sessionId)?.model).toBe('gemini-3.8-flash')

      // Retrying gemini-3.8-flash with a valid effort ('low') must NOT be treated as a no-op!
      send({ type: 'set_runtime_config', providerId: ANTIGRAVITY_PROVIDER_ID, modelId: 'gemini-3.8-flash', effortLevel: 'low' })
      await waitUntil(() => received.some(m => m.type === 'runtime_config_applied' && m.modelId === 'gemini-3.8-flash' && m.effortLevel === 'low'))

      // #8 Full failure (unavailable model) rolls back runtimeOverrides so re-selecting gemini-3.8-flash/low isn't poisoned
      const errCountBeforeUnavailable = received.filter(m => m.type === 'error').length
      send({ type: 'set_runtime_config', providerId: ANTIGRAVITY_PROVIDER_ID, modelId: 'no-such-model', effortLevel: 'low' })
      await waitUntil(() => received.filter(m => m.type === 'error').length > errCountBeforeUnavailable)
      const modelErr = received.filter(m => m.type === 'error').at(-1) as Extract<ServerMessage, { type: 'error' }>
      expect(modelErr.code).toBe('ANTIGRAVITY_MODEL_UNAVAILABLE')
      expect(conversationService.getSessionRuntimeSelection(sessionId)?.modelId).toBe('gemini-3.8-flash')

      // #4 Enter plan -> bypassPermissions (Turbo) stays IN-PROCESS on the same ACP PID (zero restart / resume)
      const initialWire = await fake.readWire()
      const initialSpawns = initialWire.filter(w => Array.isArray(w.argv))
      expect(initialSpawns).toHaveLength(1)
      const initialPid = initialSpawns[0]!.pid

      const planEventsBeforeSwitch = received.filter(m => m.type === 'permission_mode_changed' && m.mode === 'plan').length
      send({ type: 'set_permission_mode', mode: 'plan' })
      await waitUntil(() => received.filter(m => m.type === 'permission_mode_changed' && m.mode === 'plan').length > planEventsBeforeSwitch)
      // Give any duplicate in-flight current_mode_update a chance to surface and assert exactly one broadcast
      await new Promise(resolve => setTimeout(resolve, 40))
      expect(received.filter(m => m.type === 'permission_mode_changed' && m.mode === 'plan')).toHaveLength(planEventsBeforeSwitch + 1)

      const defaultEventsBeforeTurbo = received.filter(m => m.type === 'permission_mode_changed' && m.mode === 'default').length
      send({ type: 'set_permission_mode', mode: 'bypassPermissions' })
      await waitUntil(() => received.some(m => m.type === 'permission_mode_changed' && m.mode === 'bypassPermissions'))
      // Must NOT flash a transient 'default' mode broadcast while resetting ACP mode from plan -> default for virtual Turbo
      expect(received.filter(m => m.type === 'permission_mode_changed' && m.mode === 'default')).toHaveLength(defaultEventsBeforeTurbo)
      let wire = await fake.readWire()
      expect(wire.filter(w => Array.isArray(w.argv))).toHaveLength(1)
      expect(wire.some(w => w.method === 'session/resume')).toBe(false)

      // #4 Trigger a detached turn, then request leaving bypassPermissions while detached turn is active -> applies IN-PROCESS without killing or deferring the process!
      const completionsBeforeDetached = received.filter(m => m.type === 'message_complete').length
      send({ type: 'user_message', content: 'start [detached-after]' })
      await waitUntil(() => received.filter(m => m.type === 'message_complete').length > completionsBeforeDetached)
      await waitUntil(() => conversationService.getAntigravityTurnCompletion(sessionId) !== undefined)
      send({ type: 'set_permission_mode', mode: 'default' })
      await waitUntil(() => received.filter(m => m.type === 'permission_mode_changed' && m.mode === 'default').length > defaultEventsBeforeTurbo)
      // Wait for the detached turn to settle cleanly on the same subprocess
      await waitUntil(() => conversationService.getAntigravityTurnCompletion(sessionId) === undefined)
      wire = await fake.readWire()
      expect(wire.filter(w => Array.isArray(w.argv))).toHaveLength(1)
      expect(wire.filter(w => Array.isArray(w.argv))[0]?.pid).toBe(initialPid)

      // #12c steerAntigravitySwarmMember steers mid-turn while responding, returns busy while a permission prompt is pending, and routes + emits session_state_changed when idle
      const busyTurnDoneBefore = received.filter(m => m.type === 'message_complete').length
      send({ type: 'user_message', content: 'hold [slow-turn]' })
      await waitUntil(() =>
        conversationService.isAntigravityResponding(sessionId) &&
        received.some(m => m.type === 'content_delta' && typeof m.text === 'string' && m.text.includes('Working...')),
      )
      const midTurnSteerRes = await conversationService.steerAntigravitySwarmMember({
        teamName: 'agy-swarm-native-session-1',
        nativeSessionId: 'native-session-1',
        sessionId,
        memberName: 'reader',
        agentId: 'reader@agy-swarm-native-session-1',
        content: 'ping',
        formattedPrompt: '@reader ping',
      })
      expect(midTurnSteerRes).toEqual({ routed: true, delivery: 'steering', formattedPrompt: '@reader ping' })
      await waitUntil(() => received.filter(m => m.type === 'message_complete').length > busyTurnDoneBefore)
      expect(received.some(m => m.type === 'content_delta' && typeof m.text === 'string' && m.text.includes('Steered:@reader ping'))).toBe(true)

      const permBusyBefore = received.filter(m => m.type === 'permission_request').length
      const permDoneBefore = received.filter(m => m.type === 'message_complete').length
      send({ type: 'user_message', content: 'Edit file [edit-perm]' })
      await waitUntil(() => received.filter(m => m.type === 'permission_request').length > permBusyBefore)
      const busyPermRes = await conversationService.steerAntigravitySwarmMember({
        teamName: 'agy-swarm-native-session-1',
        nativeSessionId: 'native-session-1',
        sessionId,
        memberName: 'reader',
        agentId: 'reader@agy-swarm-native-session-1',
        content: 'blocked while perm open',
        formattedPrompt: '@reader blocked while perm open',
      })
      expect(busyPermRes).toEqual({ routed: false, reason: 'busy' })
      const permBusyReq = received.filter(m => m.type === 'permission_request').at(-1) as Extract<ServerMessage, { type: 'permission_request' }>
      send({ type: 'permission_response', requestId: permBusyReq.requestId, allowed: true })
      await waitUntil(() => received.filter(m => m.type === 'message_complete').length > permDoneBefore)

      const steerRes = await conversationService.steerAntigravitySwarmMember({
        teamName: 'agy-swarm-native-session-1',
        nativeSessionId: 'native-session-1',
        sessionId,
        memberName: 'reader',
        agentId: 'reader@agy-swarm-native-session-1',
        content: 'check file',
        formattedPrompt: '@reader check file',
      })
      expect(steerRes).toEqual({ routed: true, delivery: 'steering', formattedPrompt: '@reader check file' })
      await waitUntil(() => !conversationService.isAntigravityResponding(sessionId))
      await waitUntil(() => received.some(m => m.type === 'system_notification' && m.subtype === 'session_state_changed' && (m.data as { state?: string })?.state === 'idle'))

      // #9 Unsupported attachment in handleUserMessage -> emits ANTIGRAVITY_UNSUPPORTED with retryable: false and leaks NO output callbacks
      await writeFile(fake.modeFile, 'no-images', 'utf8')
      await conversationService.stopSessionAndWait(sessionId, 2_000, { requireExit: true })
      const okAfterNoImagesBefore = received.filter(m => m.type === 'message_complete').length
      send({ type: 'user_message', content: 'Boot no-images' })
      await waitUntil(() => received.filter(m => m.type === 'message_complete').length > okAfterNoImagesBefore)

      const activeSessInternal = (conversationService as unknown as { sessions: Map<string, { outputCallbacks: unknown[] }> }).sessions.get(sessionId)
      const callbacksBeforeThrow = activeSessInternal!.outputCallbacks.length
      const errCountBeforeAttach = received.filter(m => m.type === 'error').length
      // Send a base64 image attachment to a no-images Antigravity session -> throws AntigravityError('ANTIGRAVITY_UNSUPPORTED')
      const attachPath = join(workDir, 'tiny.png')
      await writeFile(attachPath, Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64'))
      send({
        type: 'user_message',
        content: 'Look at this image',
        attachments: [{ id: 'att-1', kind: 'image', mediaType: 'image/png', name: 'tiny.png', path: attachPath }],
      } as unknown as ClientMessage)
      await waitUntil(() => received.filter(m => m.type === 'error').length > errCountBeforeAttach)
      const attachErr = received.filter(m => m.type === 'error').at(-1) as Extract<ServerMessage, { type: 'error' }>
      expect(attachErr.code).toBe('ANTIGRAVITY_UNSUPPORTED')
      expect(attachErr.message).toContain('attachments')
      expect(attachErr.retryable).toBe(false)
      // Verify outputCallbacks did NOT leak!
      expect(activeSessInternal!.outputCallbacks.length).toBeLessThanOrEqual(callbacksBeforeThrow)

      // Subsequent normal turn still works cleanly
      const completionsBeforeNormal = received.filter(m => m.type === 'message_complete').length
      send({ type: 'user_message', content: 'Normal text after attachment error' })
      await waitUntil(() => received.filter(m => m.type === 'message_complete').length > completionsBeforeNormal)

      // #12b POST /api/sessions/:id/subagents/by-tool/:toolUseId/messages on Antigravity returns 409 (not 500)
      await sessionService.appendAntigravityMessages(sessionId, 'native-session-1', [
        {
          type: 'assistant',
          uuid: 'sub-post-u1',
          timestamp: '2026-11-26T12:00:00.000Z',
          message: {
            role: 'assistant',
            content: [{
              type: 'tool_use',
              id: 'call_readonly_sub',
              name: 'Agent',
              input: { Prompt: 'Check', Role: 'Explorer', TypeName: 'research', antigravityToolName: 'invoke_subagent' },
            }],
          },
        },
        {
          type: 'user',
          uuid: 'sub-post-u2',
          timestamp: '2026-11-26T12:00:02.500Z',
          durationMs: 2500,
          message: {
            role: 'user',
            content: [{
              type: 'tool_result',
              tool_use_id: 'call_readonly_sub',
              content: 'agentId: child-readonly-9999\ndone',
            }],
          },
        },
      ], () => true)
      const persistedMessages = await sessionService.getSessionMessages(sessionId)
      const persistedSubTool = persistedMessages.find(m => m.id === 'sub-post-u1')
      const persistedSubRes = persistedMessages.find(m => m.id === 'sub-post-u2')
      expect(persistedSubTool?.timestamp).toBe('2026-11-26T12:00:00.000Z')
      expect(persistedSubRes?.timestamp).toBe('2026-11-26T12:00:02.500Z')
      expect(persistedSubRes?.durationMs).toBe(2500)
      const postSubRes = await fetch(`${baseUrl}/api/sessions/${sessionId}/subagents/by-tool/call_readonly_sub/messages`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ content: 'Follow up' }),
      })
      expect(postSubRes.status).toBe(409)

      ws.close()
    } finally {
      await conversationService.stopAllSessionsAndWait(2_000)
      server.stop(true)
    }
  }, 25_000)

  test('AntigravityConversation projects read_file/list_dir/grep_search to Read/Glob/Grep with timestamp and durationMs', async () => {
    const emitted: Array<Record<string, unknown>> = []
    const appended: Array<Record<string, unknown>> = []
    let onMessage: ((method: string, params: Record<string, unknown>, id?: number | string) => void) | undefined

    const fakeAcp = {
      sessionId: 'native-proj-1',
      modelId: 'gemini-3.8-flash',
      supportsImages: true,
      isOpen: true,
      initialAvailableCommands: [],
      launchedWithBypassPermissions: false,
      permissionMode: 'default' as const,
      drained: Promise.resolve(),
      set onMessage(fn: ((method: string, params: Record<string, unknown>, id?: number | string) => void) | undefined) {
        onMessage = fn
      },
      get onMessage() {
        return onMessage
      },
      async prompt() {
        onMessage?.('session/update', {
          sessionId: 'native-proj-1',
          update: {
            sessionUpdate: 'tool_call',
            toolCallId: 'call_read_1',
            name: 'read_file',
            title: 'File AGENTS.md',
            status: 'in_progress',
            rawInput: { Path: '/repo/AGENTS.md' },
          },
        })
        onMessage?.('session/update', {
          sessionId: 'native-proj-1',
          update: {
            sessionUpdate: 'tool_call',
            toolCallId: 'call_glob_1',
            name: 'list_dir',
            title: 'List /repo',
            status: 'completed',
            rawInput: { DirectoryPath: '/repo' },
            rawOutput: 'AGENTS.md\nREADME.md',
          },
        })
        onMessage?.('session/update', {
          sessionId: 'native-proj-1',
          update: {
            sessionUpdate: 'tool_call',
            toolCallId: 'call_grep_1',
            name: 'grep_search',
            title: 'Grep foo',
            status: 'completed',
            rawInput: { Query: 'foo', SearchPath: '/repo/src' },
            rawOutput: 'src/a.ts:1:foo',
          },
        })
        await new Promise(resolve => setTimeout(resolve, 25))
        onMessage?.('session/update', {
          sessionId: 'native-proj-1',
          update: {
            sessionUpdate: 'tool_call_update',
            toolCallId: 'call_read_1',
            status: 'completed',
            rawOutput: '# AGENTS',
          },
        })
        return { stopReason: 'end_turn', usage: { inputTokens: 10, outputTokens: 5 } }
      },
      reply: () => true,
      cancel: () => true,
      end: () => {},
      close: () => {},
    }

    const conv = new AntigravityConversation(
      fakeAcp as unknown as ConstructorParameters<typeof AntigravityConversation>[0],
      (msg) => emitted.push(msg),
      async (entries) => { appended.push(...entries) },
    )

    expect(conv.send([{ type: 'text', text: 'Inspect repo' }], 'u-proj-1')).toBe(true)
    await conv.pendingTurnCompletion

    const toolUses = emitted
      .filter((m) => m.type === 'assistant')
      .flatMap((m) => ((m.message as { content?: Array<Record<string, unknown>> })?.content ?? []))
      .filter((b) => b.type === 'tool_use')

    expect(toolUses.map((b) => b.name)).toEqual(['Read', 'Glob', 'Grep'])
    expect((toolUses[0]?.input as Record<string, unknown>)?.file_path).toBe('/repo/AGENTS.md')
    expect((toolUses[1]?.input as Record<string, unknown>)?.path).toBe('/repo')
    expect((toolUses[2]?.input as Record<string, unknown>)?.pattern).toBe('foo')

    const readResultMsg = emitted.find((m) => {
      if (m.type !== 'user') return false
      const blocks = (m.message as { content?: Array<Record<string, unknown>> })?.content ?? []
      return blocks.some((b) => b.type === 'tool_result' && b.tool_use_id === 'call_read_1')
    })
    expect(typeof readResultMsg?.timestamp).toBe('string')
    expect(typeof readResultMsg?.durationMs).toBe('number')
    expect((readResultMsg?.durationMs as number)).toBeGreaterThanOrEqual(15)
    expect(appended.some((m) => typeof m.timestamp === 'string')).toBe(true)
  })

  test('/compact emits compacting status -> compact_boundary over WS, persists reloadable boundary without raw /compact user entry, and clears status on failure or cancel', async () => {
    const fake = await installFakeAgy(sandboxDir, 'ready')
    process.env.PATH = `${fake.binDir}:/usr/bin:/bin`
    const workDir = join(sandboxDir, 'ws-compact-project')
    await mkdir(workDir, { recursive: true })

    const server = startServer(0, '127.0.0.1')
    const baseUrl = `http://127.0.0.1:${server.port}`
    const wsBaseUrl = `ws://127.0.0.1:${server.port}`

    try {
      const createRes = await fetch(`${baseUrl}/api/sessions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          workDir,
          providerId: ANTIGRAVITY_PROVIDER_ID,
          modelId: ANTIGRAVITY_DEFAULT_MODEL,
          effortLevel: 'high',
          permissionMode: 'default',
        }),
      })
      expect(createRes.status).toBe(201)
      const { sessionId } = await createRes.json() as { sessionId: string }

      const received: ServerMessage[] = []
      const ws = new WebSocket(`${wsBaseUrl}/ws/${sessionId}`)
      await new Promise<void>((resolve, reject) => {
        ws.onopen = () => resolve()
        ws.onerror = () => reject(new Error('WS failed to connect'))
      })
      ws.onmessage = (event) => {
        received.push(JSON.parse(String(event.data)) as ServerMessage)
      }
      const send = (msg: ClientMessage) => ws.send(JSON.stringify(msg))

      // Turn 1 populates context usage to 24000
      send({ type: 'user_message', content: 'Build the widget' })
      await waitUntil(() => received.some(m => m.type === 'message_complete'))

      // Turn 2: manual /compact
      const beforeCompactIdx = received.length
      const completionsBeforeCompact = received.filter(m => m.type === 'message_complete').length
      send({ type: 'user_message', content: '/compact' })
      await waitUntil(() => received.filter(m => m.type === 'message_complete').length > completionsBeforeCompact)

      const compactMessages = received.slice(beforeCompactIdx)
      const compactingIdx = compactMessages.findIndex(m => m.type === 'status' && m.state === 'compacting' && m.verb === 'Compacting conversation')
      const boundaryIdx = compactMessages.findIndex(m => m.type === 'system_notification' && m.subtype === 'compact_boundary')
      const completeIdx = compactMessages.findIndex(m => m.type === 'message_complete')

      expect(compactingIdx).toBeGreaterThanOrEqual(0)
      expect(boundaryIdx).toBeGreaterThan(compactingIdx)
      expect(completeIdx).toBeGreaterThan(boundaryIdx)

      const boundaryMsg = compactMessages[boundaryIdx] as Extract<ServerMessage, { type: 'system_notification' }>
      expect(boundaryMsg.message).toBe('Context compacted')
      expect(boundaryMsg.data).toEqual({ trigger: 'manual', pre_tokens: 24000 })

      // Must NOT emit a raw '/compact' user replay bubble
      const compactReplays = compactMessages.filter(m => m.type === 'user_message_replay')
      expect(compactReplays).toHaveLength(0)

      // Context inspection reflects compacted token count
      const inspRes = await fetch(`${baseUrl}/api/sessions/${sessionId}/inspection?contextOnly=1&summaryOnly=1`)
      expect(inspRes.status).toBe(200)
      const inspBody = await inspRes.json() as { context?: { totalTokens?: number; percentage?: number } }
      expect(inspBody.context?.totalTokens).toBe(4200)

      // Turn 2b: /compact when agy emits pre-compact CHECKPOINT summarization usage_update (512,967 / 1M = 49%)
      // still drops Composer context inspection down to post-compact baseline + summary output (~3%).
      const completionsBeforeCheckpointCompact = received.filter(m => m.type === 'message_complete').length
      send({ type: 'user_message', content: '/compact [checkpoint-usage]' })
      await waitUntil(() => received.filter(m => m.type === 'message_complete').length > completionsBeforeCheckpointCompact)
      const checkpointInspRes = await fetch(`${baseUrl}/api/sessions/${sessionId}/inspection?contextOnly=1&summaryOnly=1`)
      expect(checkpointInspRes.status).toBe(200)
      const checkpointInspBody = await checkpointInspRes.json() as { context?: { totalTokens?: number; maxTokens?: number; percentage?: number } }
      // baseline from Turn 1 (~24,000 - ceil(16 / 3.5) = 23,995) + responseOutput (3,543 - 65 = 3,478) = 27,473 (~3% of 1M, NOT 49%!)
      expect(checkpointInspBody.context?.totalTokens).toBe(27_473)
      expect(checkpointInspBody.context?.maxTokens).toBe(1_048_576)
      expect(checkpointInspBody.context?.percentage).toBe(3)

      // Reload persistence: sessionService.getSessionMessages returns the compact boundary as a system message and omits raw '/compact' user entry
      const reloaded = await sessionService.getSessionMessages(sessionId)
      const boundaryEntry = reloaded.find(m => m.type === 'system' && m.content === 'Conversation compacted')
      expect(boundaryEntry).toBeDefined()
      const rawCompactUser = reloaded.find(m => m.type === 'user' && JSON.stringify(m.content).includes('/compact'))
      expect(rawCompactUser).toBeUndefined()

      // Failed /compact emits status: null (no compact_boundary) so UI cannot get stuck in compacting
      const beforeFailIdx = received.length
      const completionsBeforeFail = received.filter(m => m.type === 'message_complete').length
      send({ type: 'user_message', content: '/compact [fail]' })
      await waitUntil(() => received.filter(m => m.type === 'message_complete').length > completionsBeforeFail)

      const failMessages = received.slice(beforeFailIdx)
      expect(failMessages.some(m => m.type === 'status' && m.state === 'compacting')).toBe(true)
      expect(failMessages.some(m => m.type === 'system_notification' && m.subtype === 'compact_boundary')).toBe(false)
      expect(failMessages.some(m => m.type === 'status' && m.state === 'thinking')).toBe(true)

      ws.close()
    } finally {
      await conversationService.stopAllSessionsAndWait(2_000)
      server.stop(true)
    }

    // Direct unit test for cancelled /compact resetting status: null without persisting compact_boundary
    let resolvePrompt!: (value: Record<string, unknown>) => void
    const emitted: Array<Record<string, unknown>> = []
    const appended: Array<Record<string, unknown>> = []
    const cancelAcp = {
      sessionId: 'native-compact-cancel',
      modelId: 'gemini-3.8-flash',
      supportsImages: true,
      isOpen: true,
      initialAvailableCommands: [],
      launchedWithBypassPermissions: false,
      permissionMode: 'default' as const,
      drained: Promise.resolve(),
      onMessage: undefined as ((method: string, params: Record<string, unknown>, id?: number | string) => void) | undefined,
      prompt: () => new Promise<Record<string, unknown>>(resolve => { resolvePrompt = resolve }),
      reply: () => true,
      cancel: () => {
        setTimeout(() => resolvePrompt({ stopReason: 'cancelled' }), 5)
        return true
      },
      end: () => {},
      close: () => {},
    }
    const conv = new AntigravityConversation(
      cancelAcp as unknown as ConstructorParameters<typeof AntigravityConversation>[0],
      msg => emitted.push(msg),
      async entries => { appended.push(...entries) },
    )
    expect(conv.send([{ type: 'text', text: '/compact' }], 'u-cancel-compact')).toBe(true)
    await waitUntil(() => emitted.some(m => m.type === 'system' && m.subtype === 'status' && m.status === 'compacting'))
    expect(conv.cancel()).toBe(true)
    await conv.pendingTurnCompletion

    expect(emitted.some(m => m.type === 'system' && m.subtype === 'compact_boundary')).toBe(false)
    expect(emitted.some(m => m.type === 'system' && m.subtype === 'status' && m.status === null)).toBe(true)
    expect(appended).toHaveLength(0)
  }, 20_000)

  test('tracks real model-active API/decode/TTFT timing excluding non-daemon tool & permission wait and sums thoughtTokens into outputTokens', async () => {
    const emitted: Array<Record<string, unknown>> = []
    let onMessage: ((method: string, params: Record<string, unknown>, id?: number | string) => void) | undefined
    let resolvePerm!: () => void

    const fakeAcp = {
      sessionId: 'native-timing-1',
      modelId: 'gemini-4-neon',
      supportsImages: true,
      isOpen: true,
      initialAvailableCommands: [],
      launchedWithBypassPermissions: false,
      permissionMode: 'default' as const,
      drained: Promise.resolve(),
      set onMessage(fn: ((method: string, params: Record<string, unknown>, id?: number | string) => void) | undefined) {
        onMessage = fn
      },
      get onMessage() {
        return onMessage
      },
      async prompt() {
        // Prefill / TTFT phase (~35ms)
        await new Promise(resolve => setTimeout(resolve, 35))
        onMessage?.('session/update', {
          sessionId: 'native-timing-1',
          update: { sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: 'Planning...' } },
        })
        // Decode phase 1 (~30ms)
        await new Promise(resolve => setTimeout(resolve, 30))
        onMessage?.('session/update', {
          sessionId: 'native-timing-1',
          update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Running command...' } },
        })
        // Non-daemon tool + permission prompt -> MUST pause API timer!
        const bashTool = {
          sessionUpdate: 'tool_call',
          toolCallId: 'call_bash_slow',
          name: 'run_command',
          status: 'pending',
          rawInput: { CommandLine: 'sleep 0.2', toolSummary: 'Slow bash' },
          title: 'sleep 0.2',
        }
        onMessage?.('session/update', { sessionId: 'native-timing-1', update: bashTool })
        const permDone = new Promise<void>(resolve => { resolvePerm = resolve })
        onMessage?.('session/request_permission', {
          sessionId: 'native-timing-1',
          toolCall: bashTool,
          options: [{ optionId: 'allow_1', name: 'Allow', kind: 'allow_once' }],
        }, 'perm-slow-1')
        await permDone
        // Simulate 160ms of Bash tool execution AFTER user approves -> still paused!
        await new Promise(resolve => setTimeout(resolve, 160))
        onMessage?.('session/update', {
          sessionId: 'native-timing-1',
          update: {
            sessionUpdate: 'tool_call_update',
            toolCallId: 'call_bash_slow',
            status: 'completed',
            rawOutput: { output: 'done' },
          },
        })
        // Daemon tool starts while model continues generating -> MUST NOT pause API timer
        onMessage?.('session/update', {
          sessionId: 'native-timing-1',
          update: {
            sessionUpdate: 'tool_call',
            toolCallId: 'call_daemon_1',
            name: 'run_command',
            status: 'in_progress',
            rawInput: { CommandLine: 'vite', IsDaemon: true },
            title: 'Dev server',
          },
        })
        // Model phase 2 (~35ms)
        await new Promise(resolve => setTimeout(resolve, 15))
        onMessage?.('session/update', {
          sessionId: 'native-timing-1',
          update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'All ' } },
        })
        await new Promise(resolve => setTimeout(resolve, 25))
        onMessage?.('session/update', {
          sessionId: 'native-timing-1',
          update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'done.' } },
        })
        return {
          stopReason: 'end_turn',
          usage: { inputTokens: 300, outputTokens: 120, thoughtTokens: 80, cachedReadTokens: 100 },
        }
      },
      reply: () => {
        resolvePerm?.()
        return true
      },
      cancel: () => true,
      end: () => {},
      close: () => {},
    }

    const conv = new AntigravityConversation(
      fakeAcp as unknown as ConstructorParameters<typeof AntigravityConversation>[0],
      msg => emitted.push(msg),
      async () => {},
    )

    expect(conv.send([{ type: 'text', text: 'Run slow bash' }], 'u-timing-1')).toBe(true)
    await waitUntil(() => emitted.some(m => m.type === 'control_request'))
    // Hold permission open for ~100ms before approving -> MUST be excluded from API duration!
    await new Promise(resolve => setTimeout(resolve, 100))
    const permReq = emitted.find(m => m.type === 'control_request') as { request_id: string }
    expect(conv.respond(permReq.request_id, true)).toBe(true)
    await conv.pendingTurnCompletion

    const resultFrame = emitted.find(m => m.type === 'result') as Record<string, unknown>
    expect(resultFrame).toBeDefined()
    expect((resultFrame.usage as Record<string, unknown>).output_tokens).toBe(200)
    expect(typeof resultFrame.duration_api_ms).toBe('number')
    expect(typeof resultFrame.duration_ms).toBe('number')

    const apiMs = resultFrame.duration_api_ms as number
    const totalMs = resultFrame.duration_ms as number
    // Total wall-clock includes ~260ms of permission + Bash wait; API duration excludes it
    expect(totalMs).toBeGreaterThanOrEqual(280)
    expect(apiMs).toBeGreaterThanOrEqual(60)
    expect(totalMs - apiMs).toBeGreaterThanOrEqual(200)

    const snapshot = conv.getSessionUsageSnapshot() as Record<string, unknown>
    expect(snapshot.totalOutputTokens).toBe(200)
    expect(snapshot.totalAPIDuration).toBe(apiMs)
    expect(snapshot.totalDuration).toBe(totalMs)
    expect(snapshot.totalDecodeDuration as number).toBeGreaterThanOrEqual(35)
    // Both Step 1 (~35ms prefill) and Step 2 (~15ms prefill after Bash completed) are sampled,
    // excluding the ~260ms permission + Bash tool wait.
    expect(snapshot.totalTtftCount).toBe(2)
    expect(snapshot.totalTtftDuration as number).toBeGreaterThanOrEqual(35)
    expect(snapshot.totalTtftDuration as number).toBeLessThan(200)
    expect(snapshot.lastTtftDuration as number).toBeGreaterThanOrEqual(8)
    expect((snapshot.models as Array<Record<string, unknown>>)[0]?.outputTokens).toBe(200)
  })

  test('exposes Antigravity ACP TTFT live mid-turn before output tokens settle and skips untimed detached chunks', async () => {
    let onMessage: ((method: string, params: Record<string, unknown>, id?: number | string) => void) | undefined
    let releasePrompt!: (result: Record<string, unknown>) => void
    const promptHold = new Promise<Record<string, unknown>>(resolve => { releasePrompt = resolve })
    let releaseFirstChunk!: () => void
    const firstChunkSent = new Promise<void>(resolve => { releaseFirstChunk = resolve })

    const fakeAcp = {
      sessionId: 'native-ttft-live-1',
      modelId: 'gemini-4-neon',
      supportsImages: true,
      isOpen: true,
      initialAvailableCommands: [],
      launchedWithBypassPermissions: false,
      permissionMode: 'default' as const,
      drained: Promise.resolve(),
      set onMessage(fn: ((method: string, params: Record<string, unknown>, id?: number | string) => void) | undefined) {
        onMessage = fn
      },
      get onMessage() {
        return onMessage
      },
      async prompt() {
        await new Promise(resolve => setTimeout(resolve, 45))
        onMessage?.('session/update', {
          sessionId: 'native-ttft-live-1',
          update: { sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: 'Thinking...' } },
        })
        releaseFirstChunk()
        return await promptHold
      },
      reply: () => true,
      cancel: () => true,
      end: () => {},
      close: () => {},
    }

    const conv = new AntigravityConversation(
      fakeAcp as unknown as ConstructorParameters<typeof AntigravityConversation>[0],
      () => {},
      async () => {},
    )

    expect(conv.send([{ type: 'text', text: 'Measure live TTFT' }], 'u-ttft-live-1')).toBe(true)
    await firstChunkSent

    // Even before prompt resolves or transcript flushes output tokens, TTFT is already final.
    const liveSnap = conv.getSessionUsageSnapshot() as Record<string, unknown>
    expect(liveSnap.totalTtftCount).toBe(1)
    expect(liveSnap.totalTtftDuration as number).toBeGreaterThanOrEqual(30)
    expect(liveSnap.lastTtftDuration).toBe(liveSnap.totalTtftDuration)

    releasePrompt({ stopReason: 'end_turn', usage: { inputTokens: 100, outputTokens: 50 } })
    await conv.pendingTurnCompletion

    const settledSnap = conv.getSessionUsageSnapshot() as Record<string, unknown>
    expect(settledSnap.totalTtftCount).toBe(1)
    expect(settledSnap.totalTtftDuration).toBe(liveSnap.totalTtftDuration)

    // A detached background chunk arriving with no observed modelPhaseStart must NOT record a fake 0ms TTFT.
    onMessage?.('session/update', {
      sessionId: 'native-ttft-live-1',
      update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Detached note' } },
    })
    const afterDetached = conv.getSessionUsageSnapshot() as Record<string, unknown>
    expect(afterDetached.totalTtftCount).toBe(1)
    expect(afterDetached.totalTtftDuration).toBe(settledSnap.totalTtftDuration)
  })

  test('samples Antigravity ACP TTFT for pure tool-call steps without double-counting mixed steps', async () => {
    let onMessage: ((method: string, params: Record<string, unknown>, id?: number | string) => void) | undefined

    const fakeAcp = {
      sessionId: 'native-ttft-tool-only-1',
      modelId: 'gemini-4-neon',
      supportsImages: true,
      isOpen: true,
      initialAvailableCommands: [],
      launchedWithBypassPermissions: false,
      permissionMode: 'default' as const,
      drained: Promise.resolve(),
      set onMessage(fn: ((method: string, params: Record<string, unknown>, id?: number | string) => void) | undefined) {
        onMessage = fn
      },
      get onMessage() {
        return onMessage
      },
      async prompt() {
        // Step 1: pure tool call (no thinking or text chunk first) after ~40ms
        await new Promise(resolve => setTimeout(resolve, 40))
        onMessage?.('session/update', {
          sessionId: 'native-ttft-tool-only-1',
          update: {
            sessionUpdate: 'tool_call',
            toolCallId: 'call_read_1',
            name: 'read_file',
            status: 'in_progress',
            rawInput: { Path: '/tmp/a.ts' },
            title: 'Read a.ts',
          },
        })
        await new Promise(resolve => setTimeout(resolve, 30))
        onMessage?.('session/update', {
          sessionId: 'native-ttft-tool-only-1',
          update: {
            sessionUpdate: 'tool_call_update',
            toolCallId: 'call_read_1',
            status: 'completed',
            rawOutput: { content: 'ok' },
          },
        })
        // Step 2: thought chunk after ~30ms followed immediately by tool_call (must count ONCE, not twice)
        await new Promise(resolve => setTimeout(resolve, 30))
        onMessage?.('session/update', {
          sessionId: 'native-ttft-tool-only-1',
          update: { sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: 'Editing...' } },
        })
        onMessage?.('session/update', {
          sessionId: 'native-ttft-tool-only-1',
          update: {
            sessionUpdate: 'tool_call',
            toolCallId: 'call_edit_2',
            name: 'edit_file',
            status: 'in_progress',
            rawInput: { Path: '/tmp/a.ts' },
            title: 'Edit a.ts',
          },
        })
        await new Promise(resolve => setTimeout(resolve, 20))
        onMessage?.('session/update', {
          sessionId: 'native-ttft-tool-only-1',
          update: {
            sessionUpdate: 'tool_call_update',
            toolCallId: 'call_edit_2',
            status: 'completed',
            rawOutput: { ok: true },
          },
        })
        // Step 3: pure plan update after ~25ms
        await new Promise(resolve => setTimeout(resolve, 25))
        onMessage?.('session/update', {
          sessionId: 'native-ttft-tool-only-1',
          update: {
            sessionUpdate: 'plan',
            entries: [{ content: 'Verify', status: 'completed' }],
          },
        })
        return { stopReason: 'end_turn', usage: { inputTokens: 200, outputTokens: 80 } }
      },
      reply: () => true,
      cancel: () => true,
      end: () => {},
      close: () => {},
    }

    const conv = new AntigravityConversation(
      fakeAcp as unknown as ConstructorParameters<typeof AntigravityConversation>[0],
      () => {},
      async () => {},
    )

    expect(conv.send([{ type: 'text', text: 'Tool only turn' }], 'u-tool-only-1')).toBe(true)
    await conv.pendingTurnCompletion

    const snap = conv.getSessionUsageSnapshot() as Record<string, unknown>
    expect(snap.totalTtftCount).toBe(3)
    expect(snap.totalTtftDuration as number).toBeGreaterThanOrEqual(65)
    expect(snap.lastTtftDuration as number).toBeGreaterThanOrEqual(12)
  })

  test('does not let child subagent tool calls wake parent modelPhaseStart or pollute parent TTFT during waiting_subagent', async () => {
    let onMessage: ((method: string, params: Record<string, unknown>, id?: number | string) => void) | undefined

    const fakeAcp = {
      sessionId: 'native-ttft-subagent-1',
      modelId: 'gemini-4-neon',
      supportsImages: true,
      isOpen: true,
      initialAvailableCommands: [],
      launchedWithBypassPermissions: false,
      permissionMode: 'default' as const,
      drained: Promise.resolve(),
      set onMessage(fn: ((method: string, params: Record<string, unknown>, id?: number | string) => void) | undefined) {
        onMessage = fn
      },
      get onMessage() {
        return onMessage
      },
      async prompt() {
        // Parent step 1: ~25ms prefill -> thought -> invoke_subagent completes (launches async child)
        await new Promise(resolve => setTimeout(resolve, 25))
        onMessage?.('session/update', {
          sessionId: 'native-ttft-subagent-1',
          update: { sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: 'Delegating...' } },
        })
        onMessage?.('session/update', {
          sessionId: 'native-ttft-subagent-1',
          update: {
            sessionUpdate: 'tool_call',
            toolCallId: 'call_sub_invoke',
            name: 'invoke_subagent',
            status: 'in_progress',
            rawInput: { TypeName: 'research', Role: 'Researcher', Prompt: 'Inspect' },
            title: 'Researcher',
          },
        })
        onMessage?.('session/update', {
          sessionId: 'native-ttft-subagent-1',
          update: {
            sessionUpdate: 'tool_call_update',
            toolCallId: 'call_sub_invoke',
            status: 'completed',
            rawOutput: { conversationId: 'child-conv-1' },
          },
        })
        // Parent goes idle waiting for subagent (> subagentWaitFlushMs = 30ms)
        await new Promise(resolve => setTimeout(resolve, 50))
        // Child subagent runs a tool call (<childId>:<toolId>) while parent is still asleep
        onMessage?.('session/update', {
          sessionId: 'native-ttft-subagent-1',
          update: {
            sessionUpdate: 'tool_call',
            toolCallId: 'child-conv-1:call_c1',
            name: 'read_file',
            status: 'in_progress',
            rawInput: { Path: '/tmp/x.ts' },
            title: 'Read x.ts',
          },
        })
        await new Promise(resolve => setTimeout(resolve, 20))
        onMessage?.('session/update', {
          sessionId: 'native-ttft-subagent-1',
          update: {
            sessionUpdate: 'tool_call_update',
            toolCallId: 'child-conv-1:call_c1',
            status: 'completed',
            rawOutput: { content: 'ok' },
          },
        })
        // Child continues background reasoning for ~90ms before waking parent
        await new Promise(resolve => setTimeout(resolve, 90))
        onMessage?.('session/update', {
          sessionId: 'native-ttft-subagent-1',
          update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Done.' } },
        })
        return { stopReason: 'end_turn', usage: { inputTokens: 300, outputTokens: 120 } }
      },
      reply: () => true,
      cancel: () => true,
      end: () => {},
      close: () => {},
    }

    const conv = new AntigravityConversation(
      fakeAcp as unknown as ConstructorParameters<typeof AntigravityConversation>[0],
      () => {},
      async () => {},
      { subagentPollIntervalMs: 15, subagentWaitFlushMs: 30 },
    )

    expect(conv.send([{ type: 'text', text: 'Delegate to subagent' }], 'u-subagent-ttft-1')).toBe(true)
    await conv.pendingTurnCompletion

    const snap = conv.getSessionUsageSnapshot() as Record<string, unknown>
    // Only parent step 1 (~25ms) should be sampled; the child's 90ms background work must NOT
    // be recorded as a second parent TTFT.
    expect(snap.totalTtftCount).toBe(1)
    expect(snap.totalTtftDuration as number).toBeGreaterThanOrEqual(15)
    expect(snap.totalTtftDuration as number).toBeLessThan(80)
  })

  test('context breakdown splits System & tools, MCP tools (Computer Use), and Messages using turn-1 baseline and read-only disk fallback for resumed sessions', async () => {
    const makeFakeAcp = (sessionId: string, usedByTurn: number[]) => {
      let onMessage: ((method: string, params: Record<string, unknown>, id?: number | string) => void) | undefined
      let turnIndex = 0
      return {
        sessionId,
        modelId: 'gemini-4-neon',
        supportsImages: true,
        isOpen: true,
        initialAvailableCommands: [],
        launchedWithBypassPermissions: false,
        permissionMode: 'default' as const,
        drained: Promise.resolve(),
        set onMessage(fn: ((method: string, params: Record<string, unknown>, id?: number | string) => void) | undefined) {
          onMessage = fn
        },
        get onMessage() {
          return onMessage
        },
        async prompt() {
          const used = usedByTurn[turnIndex++] ?? usedByTurn.at(-1) ?? 0
          onMessage?.('session/update', { sessionId, update: { sessionUpdate: 'usage_update', used, size: 200_000 } })
          return { stopReason: 'end_turn', usage: { inputTokens: 100, outputTokens: 20 } }
        },
        reply: () => true,
        cancel: () => true,
        end: () => {},
        close: () => {},
      }
    }

    // Case 1: Without Computer Use bridge
    const acpNoCu = makeFakeAcp('native-ctx-nocu', [20_100, 35_000])
    const convNoCu = new AntigravityConversation(
      acpNoCu as unknown as ConstructorParameters<typeof AntigravityConversation>[0],
      () => {},
      async () => {},
      { antigravityAppDataDir: join(sandboxDir, 'empty-appdata') },
    )
    // Before any usage, fallback keeps estimateOnly: false
    const initialSnap = convNoCu.getContextUsageSnapshot() as { estimateOnly: boolean; categories: Array<{ name: string; tokens: number }> }
    expect(initialSnap.estimateOnly).toBe(false)
    expect(initialSnap.categories.map(c => c.name)).toEqual(['Messages', 'Free space'])

    // Turn 1: 350 chars => ceil(350 / 3.5) = 100 estimated user tokens => baseline = 20_000
    expect(convNoCu.send([{ type: 'text', text: 'a'.repeat(350) }], 'u-ctx-1')).toBe(true)
    await convNoCu.pendingTurnCompletion
    const snapT1 = convNoCu.getContextUsageSnapshot() as {
      estimateOnly: boolean
      totalTokens: number
      maxTokens: number
      categories: Array<{ name: string; tokens: number; color: string }>
    }
    expect(snapT1.estimateOnly).toBe(true)
    expect(snapT1.totalTokens).toBe(20_100)
    expect(snapT1.maxTokens).toBe(200_000)
    expect(snapT1.categories).toEqual([
      { name: 'System & tools', tokens: 20_000, color: '#6366f1' },
      { name: 'Messages', tokens: 100, color: '#7c3aed' },
      { name: 'Free space', tokens: 179_900, color: '#a1a1aa' },
    ])

    // Turn 2: used grows to 35_000 -> System & tools stays 20_000, Messages becomes 15_000
    expect(convNoCu.send([{ type: 'text', text: 'more context' }], 'u-ctx-2')).toBe(true)
    await convNoCu.pendingTurnCompletion
    const snapT2 = convNoCu.getContextUsageSnapshot() as { categories: Array<{ name: string; tokens: number; color: string }> }
    expect(snapT2.categories).toEqual([
      { name: 'System & tools', tokens: 20_000, color: '#6366f1' },
      { name: 'Messages', tokens: 15_000, color: '#7c3aed' },
      { name: 'Free space', tokens: 165_000, color: '#a1a1aa' },
    ])

    // Case 2: With Computer Use bridge enabled
    const mockBridge = {
      serverName: 'cc-haha-computer-use' as const,
      url: 'http://127.0.0.1:12345/mcp',
      token: 'tok',
      mcpServerConfig: { type: 'http' as const, name: 'cc-haha-computer-use', url: 'http://127.0.0.1:12345/mcp' },
      systemPromptAppend: 'x'.repeat(3500),
      isEnabled: () => true,
      abortCurrentTurn: () => {},
      resetTurnAbort: () => {},
      releaseLock: async () => {},
      close: async () => {},
    } satisfies AntigravityComputerUseBridge

    const acpWithCu = makeFakeAcp('native-ctx-cu', [30_100])
    const convWithCu = new AntigravityConversation(
      acpWithCu as unknown as ConstructorParameters<typeof AntigravityConversation>[0],
      () => {},
      async () => {},
      { computerUseBridge: mockBridge, antigravityAppDataDir: join(sandboxDir, 'empty-appdata') },
    )
    expect(convWithCu.send([{ type: 'text', text: 'b'.repeat(350) }], 'u-ctx-cu-1')).toBe(true)
    await convWithCu.pendingTurnCompletion

    const snapCu = convWithCu.getContextUsageSnapshot() as {
      estimateOnly: boolean
      totalTokens: number
      maxTokens: number
      categories: Array<{ name: string; tokens: number; color: string }>
    }
    expect(snapCu.estimateOnly).toBe(true)
    const sysCat = snapCu.categories.find(c => c.name === 'System & tools')
    const cuCat = snapCu.categories.find(c => c.name === 'MCP tools (Computer Use)')
    const msgCat = snapCu.categories.find(c => c.name === 'Messages')
    const freeCat = snapCu.categories.find(c => c.name === 'Free space')
    expect(sysCat).toBeDefined()
    expect(cuCat).toBeDefined()
    expect(cuCat!.color).toBe('#0ea5e9')
    expect(cuCat!.tokens).toBeGreaterThan(0)
    expect(sysCat!.tokens + cuCat!.tokens).toBe(30_000)
    expect(msgCat?.tokens).toBe(100)
    expect(freeCat?.tokens).toBe(169_900)

    // Case 3: Resumed session reads turn-1 baseline from read-only Antigravity transcript.jsonl
    const appDataDir = join(sandboxDir, 'resumed-appdata')
    const logsDir = join(appDataDir, 'brain', 'native-resumed-1', '.system_generated', 'logs')
    await mkdir(logsDir, { recursive: true })
    await writeFile(
      join(logsDir, 'transcript.jsonl'),
      [
        JSON.stringify({ step_index: 0, type: 'USER_INPUT', source: 'USER_EXPLICIT', content: 'q'.repeat(700) }),
        JSON.stringify({ step_index: 1, type: 'PLANNER_RESPONSE', input_tokens: 15_000, cache_read_tokens: 5_200, output_tokens: 300 }),
      ].join('\n') + '\n',
      'utf8',
    )
    const acpResumed = makeFakeAcp('native-resumed-1', [45_000])
    const convResumed = new AntigravityConversation(
      acpResumed as unknown as ConstructorParameters<typeof AntigravityConversation>[0],
      () => {},
      async () => {},
      { antigravityAppDataDir: appDataDir },
    )
    expect(convResumed.send([{ type: 'text', text: 'Continue later turn' }], 'u-resumed-1')).toBe(true)
    await convResumed.pendingTurnCompletion

    const snapResumed = convResumed.getContextUsageSnapshot() as {
      estimateOnly: boolean
      categories: Array<{ name: string; tokens: number; color: string }>
    }
    expect(snapResumed.estimateOnly).toBe(true)
    // step 1: 15000 + 5200 - ceil(700 / 3.5) = 20000 baseline; 45000 - 20000 = 25000 Messages
    expect(snapResumed.categories).toEqual([
      { name: 'System & tools', tokens: 20_000, color: '#6366f1' },
      { name: 'Messages', tokens: 25_000, color: '#7c3aed' },
      { name: 'Free space', tokens: 155_000, color: '#a1a1aa' },
    ])

    // Case 4: Resumed Gemini 4 session before any new turn restores latest native step usage over 1M window
    const geminiAppDataDir = join(sandboxDir, 'resumed-gemini4-appdata')
    const geminiLogsDir = join(geminiAppDataDir, 'brain', 'native-gemini4-resumed', '.system_generated', 'logs')
    await mkdir(geminiLogsDir, { recursive: true })
    await writeFile(
      join(geminiLogsDir, 'transcript.jsonl'),
      [
        JSON.stringify({ step_index: 0, type: 'USER_INPUT', source: 'USER_EXPLICIT', content: 'start' }),
        JSON.stringify({
          step_index: 1,
          type: 'PLANNER_RESPONSE',
          status: 'DONE',
          model: 'gemini-4-neon-high',
          input_tokens: 2_848,
          cache_read_tokens: 331_626,
          output_tokens: 1_668,
        }),
      ].join('\n') + '\n',
      'utf8',
    )
    const acpGeminiResumed = {
      ...makeFakeAcp('native-gemini4-resumed', []),
      modelId: 'gemini-4-neon',
    }
    const convGeminiResumed = new AntigravityConversation(
      acpGeminiResumed as unknown as ConstructorParameters<typeof AntigravityConversation>[0],
      () => {},
      async () => {},
      { antigravityAppDataDir: geminiAppDataDir },
    )
    const snapBeforeTurn = convGeminiResumed.getContextUsageSnapshot() as {
      totalTokens: number
      maxTokens: number
      percentage: number
    }
    expect(snapBeforeTurn.totalTokens).toBe(336_142)
    expect(snapBeforeTurn.maxTokens).toBe(1_048_576)
    expect(snapBeforeTurn.percentage).toBe(32)

    // Case 5: Buffered initialContextUsage without explicit size falls back to model context window (not 200K)
    const acpBuffered = {
      ...makeFakeAcp('native-gemini4-buffered', []),
      modelId: 'gemini-4-hydrogen',
      initialContextUsage: { used: 228_741 },
    }
    const convBuffered = new AntigravityConversation(
      acpBuffered as unknown as ConstructorParameters<typeof AntigravityConversation>[0],
      () => {},
      async () => {},
      { antigravityAppDataDir: join(sandboxDir, 'empty-appdata') },
    )
    const snapBuffered = convBuffered.getContextUsageSnapshot() as {
      totalTokens: number
      maxTokens: number
      percentage: number
    }
    expect(snapBuffered.totalTokens).toBe(228_741)
    expect(snapBuffered.maxTokens).toBe(1_048_576)
    expect(snapBuffered.percentage).toBe(22)
  })

  test('supports mid-turn steering over WS, preserves transcript order, rejects blocked states without ending the turn, and accounts superseded-prompt usage', async () => {
    const fake = await installFakeAgy(sandboxDir, 'ready')
    process.env.PATH = `${fake.binDir}:/usr/bin:/bin`
    const workDir = join(sandboxDir, 'ws-steer-project')
    await mkdir(workDir, { recursive: true })

    const server = startServer(0, '127.0.0.1')
    const baseUrl = `http://127.0.0.1:${server.port}`
    const wsBaseUrl = `ws://127.0.0.1:${server.port}`

    const received: ServerMessage[] = []
    let ws: WebSocket | undefined
    try {
      const createRes = await fetch(`${baseUrl}/api/sessions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          workDir,
          providerId: ANTIGRAVITY_PROVIDER_ID,
          modelId: 'gemini-4-neon',
          effortLevel: 'high',
          permissionMode: 'default',
        }),
      })
      expect(createRes.status).toBe(201)
      const { sessionId } = await createRes.json() as { sessionId: string }

      ws = new WebSocket(`${wsBaseUrl}/ws/${sessionId}`)
      await new Promise<void>((resolve, reject) => {
        ws!.onopen = () => resolve()
        ws!.onerror = () => reject(new Error('ws open failed'))
      })
      ws.onmessage = (event) => {
        received.push(JSON.parse(String(event.data)) as ServerMessage)
      }
      const send = (msg: ClientMessage) => ws!.send(JSON.stringify(msg))

      // 1. Mid-turn WS steering: send slow turn, then steer with "怎么样了"
      send({ type: 'user_message', content: 'Deploy release [slow-turn]' })
      await waitUntil(() =>
        conversationService.isAntigravityResponding(sessionId) &&
        received.some(m => m.type === 'content_delta' && m.text.includes('Working...')),
      )

      const completesBeforeSteer = received.filter(m => m.type === 'message_complete').length
      const errorsBeforeSteer = received.filter(m => m.type === 'error').length
      send({ type: 'user_message', content: '怎么样了' })

      await waitUntil(() => received.filter(m => m.type === 'message_complete').length > completesBeforeSteer)
      // Must NOT emit ANTIGRAVITY_TURN_BUSY or premature message_complete
      expect(received.filter(m => m.type === 'error').slice(errorsBeforeSteer)).toHaveLength(0)
      expect(received.filter(m => m.type === 'message_complete')).toHaveLength(completesBeforeSteer + 1)
      expect(received.some(m => m.type === 'user_message_replay' && m.content === '怎么样了')).toBe(true)
      expect(received.some(m => m.type === 'content_delta' && m.text.includes('Steered:怎么样了'))).toBe(true)

      const completeMsg = received.filter(m => m.type === 'message_complete').at(-1) as Extract<ServerMessage, { type: 'message_complete' }>
      expect(completeMsg.usage).toMatchObject({ input_tokens: 250, output_tokens: 60, cache_read_tokens: 80 })

      // Verify wire sent two session/prompt RPCs and transcript preserved visual order
      const wire = await fake.readWire()
      const promptTexts = wire
        .filter(w => w.method === 'session/prompt')
        .map(w => ((w.params?.prompt as Array<{ text?: string }> | undefined)?.[0]?.text ?? ''))
      expect(promptTexts).toEqual(['Deploy release [slow-turn]', '怎么样了'])

      const detailRes = await fetch(`${baseUrl}/api/sessions/${sessionId}`)
      expect(detailRes.status).toBe(200)
      const detail = await detailRes.json() as { messages?: Array<{ type: string; content: unknown }> }
      const transcriptSummary = (detail.messages ?? []).map(entry => {
        const blocks = Array.isArray(entry.content) ? entry.content : []
        const text = typeof entry.content === 'string'
          ? entry.content
          : blocks.map(b => (typeof b === 'object' && b && 'text' in b ? String((b as { text?: unknown }).text ?? '') : '')).join('')
        return `${entry.type}:${text}`
      })
      expect(transcriptSummary).toEqual([
        'user:Deploy release [slow-turn]',
        'assistant:Working...',
        'user:怎么样了',
        'assistant:Steered:怎么样了',
      ])

      // 2. Mid-turn /compact is rejected with ANTIGRAVITY_TURN_BUSY without cancelling the active turn
      const completesBeforeCompactReject = received.filter(m => m.type === 'message_complete').length
      send({ type: 'user_message', content: 'Keep working [slow-turn]' })
      await waitUntil(() => conversationService.isAntigravityResponding(sessionId))
      const errorsBeforeCompactReject = received.filter(m => m.type === 'error').length
      send({ type: 'user_message', content: '/compact' })
      await waitUntil(() => received.filter(m => m.type === 'error').length > errorsBeforeCompactReject)
      const busyErr = received.filter(m => m.type === 'error').at(-1) as Extract<ServerMessage, { type: 'error' }>
      expect(busyErr.code).toBe('ANTIGRAVITY_TURN_BUSY')
      // Active slow turn still completes naturally afterwards
      await waitUntil(() => received.filter(m => m.type === 'message_complete').length > completesBeforeCompactReject)

      // 3. Steering while a permission prompt is pending returns ANTIGRAVITY_TURN_BUSY and leaves the permission intact
      const permsBefore = received.filter(m => m.type === 'permission_request').length
      const completesBeforePerm = received.filter(m => m.type === 'message_complete').length
      const errorsBeforePerm = received.filter(m => m.type === 'error').length
      send({ type: 'user_message', content: 'Needs edit approval [edit-perm]' })
      await waitUntil(() => received.filter(m => m.type === 'permission_request').length > permsBefore)
      send({ type: 'user_message', content: 'Steer during perm' })
      await waitUntil(() => received.filter(m => m.type === 'error').length > errorsBeforePerm)
      expect((received.filter(m => m.type === 'error').at(-1) as Extract<ServerMessage, { type: 'error' }>).code).toBe('ANTIGRAVITY_TURN_BUSY')
      const permReq = received.filter(m => m.type === 'permission_request').at(-1) as Extract<ServerMessage, { type: 'permission_request' }>
      send({ type: 'permission_response', requestId: permReq.requestId, allowed: true })
      await waitUntil(() => received.filter(m => m.type === 'message_complete').length > completesBeforePerm)
    } finally {
      ws?.close()
      await conversationService.stopAllSessionsAndWait(2_000)
      server.stop(true)
    }

    // 4. Direct unit test: double steering + superseded prompt finishing naturally with usage + cancel after steer
    const resolvers: Array<(value: Record<string, unknown>) => void> = []
    const emitted: Array<Record<string, unknown>> = []
    const appended: Array<Record<string, unknown>> = []
    const unitAcp = {
      sessionId: 'native-steer-unit',
      modelId: 'gemini-4-neon',
      supportsImages: true,
      isOpen: true,
      initialAvailableCommands: [],
      launchedWithBypassPermissions: false,
      permissionMode: 'default' as const,
      drained: Promise.resolve(),
      onMessage: undefined as ((method: string, params: Record<string, unknown>, id?: number | string) => void) | undefined,
      prompt: () => new Promise<Record<string, unknown>>(resolve => { resolvers.push(resolve) }),
      reply: () => true,
      cancel: () => {
        const last = resolvers.at(-1)
        if (last) setTimeout(() => last({ stopReason: 'cancelled' }), 5)
        return true
      },
      end: () => {},
      close: () => {},
    }

    const conv = new AntigravityConversation(
      unitAcp as unknown as ConstructorParameters<typeof AntigravityConversation>[0],
      (msg) => emitted.push(msg),
      async (entries) => { appended.push(...entries) },
    )

    expect(conv.send([{ type: 'text', text: 'First prompt' }], 'u-1')).toBe(true)
    await waitUntil(() => resolvers.length === 1)
    // First steer while prompt 1 is still in flight
    expect(conv.steer([{ type: 'text', text: 'Steer 1' }], 'u-2')).toBe(true)
    await waitUntil(() => resolvers.length === 2)
    // Prompt 1 finished naturally with its own usage just before steer 1 landed
    resolvers[0]!({ stopReason: 'end_turn', usage: { inputTokens: 100, outputTokens: 20, cachedReadTokens: 10 } })
    await new Promise(resolve => setTimeout(resolve, 15))
    expect(conv.isResponding).toBe(true)
    expect(emitted.filter(m => m.type === 'result')).toHaveLength(0)

    // Second steer while steer 1 is in flight
    expect(conv.steer([{ type: 'text', text: 'Steer 2' }], 'u-3')).toBe(true)
    await waitUntil(() => resolvers.length === 3)
    // Prompt 2 superseded immediately with no usage (matching real agy acp)
    resolvers[1]!({ stopReason: 'end_turn' })
    await new Promise(resolve => setTimeout(resolve, 15))
    expect(conv.isResponding).toBe(true)
    expect(emitted.filter(m => m.type === 'result')).toHaveLength(0)

    // Prompt 3 completes with combined usage -> total = 100+300, 20+50, 10+40
    resolvers[2]!({ stopReason: 'end_turn', usage: { inputTokens: 300, outputTokens: 50, cachedReadTokens: 40 } })
    await conv.pendingTurnCompletion
    expect(conv.isResponding).toBe(false)
    const results = emitted.filter(m => m.type === 'result')
    expect(results).toHaveLength(1)
    expect(results[0]?.usage).toEqual({
      input_tokens: 400,
      output_tokens: 70,
      cache_read_input_tokens: 50,
    })

    // Cancel after steer settles cleanly without dangling timers
    resolvers.length = 0
    expect(conv.send([{ type: 'text', text: 'Run before cancel' }], 'u-4')).toBe(true)
    await waitUntil(() => resolvers.length === 1)
    expect(conv.steer([{ type: 'text', text: 'Steer before cancel' }], 'u-5')).toBe(true)
    await waitUntil(() => resolvers.length === 2)
    resolvers[0]!({ stopReason: 'end_turn' })
    expect(conv.cancel()).toBe(true)
    await conv.pendingTurnCompletion
    expect(conv.isResponding).toBe(false)
  })

  test('retains late available_commands_update arriving after session/new during model setup and caches discovered AGY skills for draft/cold-start slash menus', async () => {
    const fake = await installFakeAgy(sandboxDir, 'late-commands')
    process.env.PATH = `${fake.binDir}:/usr/bin:/bin`
    const workDir = join(sandboxDir, 'work-late-commands')
    await mkdir(join(workDir, '.git'), { recursive: true })
    await mkdir(join(workDir, '.agents', 'skills', 'repo-local-skill'), { recursive: true })
    await writeFile(
      join(workDir, '.agents', 'skills', 'repo-local-skill', 'SKILL.md'),
      '---\ndescription: Repo AGY skill\n---\nBody',
      'utf8',
    )

    // 1. openAntigravityAcp with explicit model triggers set_config_option after session/new.
    // Late available_commands_update during that window must NOT be dropped.
    const acp = await openAntigravityAcp(workDir, { modelId: 'gemini-3.8-flash' })
    try {
      expect(acp.initialAvailableCommands.map(c => c.name)).toEqual([
        'swarm',
        'plan',
        'boost',
        'agy-customizations',
        'skill-vetter',
      ])
    } finally {
      acp.close()
      await acp.proc.exited
    }

    // 2. discoverAntigravity captures global/builtin commands during model effort probing
    // so draft /api/skills/commands?providerId=antigravity-acp exposes both disk & discovered skills.
    const status = await discoverAntigravity()
    expect(status.status).toBe('ready')
    expect(getAntigravityDiscoveredCommands().map(c => c.name)).toContain('agy-customizations')

    const draftSkills = await listAntigravitySkillSlashCommands(workDir)
    expect(draftSkills).toContainEqual({
      name: 'repo-local-skill',
      description: 'Repo AGY skill',
      kind: 'skill',
      source: 'project',
    })
    expect(draftSkills).toContainEqual({
      name: 'agy-customizations',
      description: 'AGY built-in customization guide',
      kind: 'skill',
      source: 'user',
    })
    // Built-in AGY commands stay separate from skill entries
    expect(draftSkills.map(c => c.name)).not.toContain('swarm')

    // 3. Cold-start Antigravity session slash-commands endpoint falls back to AGY skills before ACP starts.
    const server = startServer(0, '127.0.0.1')
    const baseUrl = `http://127.0.0.1:${server.port}`
    try {
      const createRes = await fetch(`${baseUrl}/api/sessions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          workDir,
          title: 'Cold Start AGY',
          providerId: ANTIGRAVITY_PROVIDER_ID,
          modelId: 'gemini-3.8-pro',
        }),
      })
      expect(createRes.status).toBe(201)
      const { sessionId } = await createRes.json() as { sessionId: string }

      const coldSlashRes = await fetch(`${baseUrl}/api/sessions/${sessionId}/slash-commands`)
      expect(coldSlashRes.status).toBe(200)
      const coldSlashBody = await coldSlashRes.json() as { commands: Array<{ name: string; kind?: string }> }
      expect(coldSlashBody.commands.map(c => c.name)).toContain('repo-local-skill')
      expect(coldSlashBody.commands.map(c => c.name)).toContain('agy-customizations')
    } finally {
      server.stop(true)
    }
  })

  test('projects cc-haha-browser-use MCP tools to canonical Browser* names, preserves image blocks, auto-approves permissions, cleans up after turn, and attributes context tokens', async () => {
    const emitted: Record<string, unknown>[] = []
    const replies: Array<{ id: number | string; result?: Record<string, unknown>; errorCode?: number }> = []
    let onMessage: ((method: string, params: Record<string, unknown>, id?: number | string) => void) | undefined
    let resolvePrompt!: (result: Record<string, unknown>) => void

    let browserEnabled = true
    let cleanupCount = 0
    let abortCount = 0
    let resetCount = 0

    const mockBrowserBridge: AntigravityBrowserUseBridge = {
      serverName: 'cc-haha-browser-use',
      url: 'http://127.0.0.1:23456/mcp',
      token: 'tok-bu',
      mcpServerConfig: { type: 'http', name: 'cc-haha-browser-use', url: 'http://127.0.0.1:23456/mcp' },
      systemPromptAppend: 'a'.repeat(700),
      isEnabled: () => browserEnabled,
      abortCurrentTurn: () => { abortCount++ },
      resetTurnAbort: () => { resetCount++ },
      cleanupAfterTurn: async () => { cleanupCount++ },
      close: async () => {},
    }

    const unitAcp = {
      sessionId: 'native-bu-unit',
      modelId: 'gemini-3.8-pro',
      supportsImages: true,
      isOpen: true,
      initialAvailableCommands: [],
      launchedWithBypassPermissions: false,
      permissionMode: 'default' as const,
      drained: Promise.resolve(),
      set onMessage(fn: typeof onMessage) { onMessage = fn },
      get onMessage() { return onMessage },
      prompt: () => new Promise<Record<string, unknown>>(resolve => { resolvePrompt = resolve }),
      reply: (id: number | string, result?: Record<string, unknown>, errorCode?: number) => {
        replies.push({ id, result, errorCode })
        return true
      },
      cancel: () => {
        setTimeout(() => resolvePrompt({ stopReason: 'cancelled' }), 5)
        return true
      },
      end: () => {},
      close: () => {},
    }

    const conv = new AntigravityConversation(
      unitAcp as unknown as ConstructorParameters<typeof AntigravityConversation>[0],
      msg => emitted.push(msg),
      async () => {},
      { browserUseBridge: mockBrowserBridge },
    )

    expect(conv.send([{ type: 'text', text: 'open example.com and screenshot' }], 'u-bu-1')).toBe(true)
    expect(resetCount).toBe(1)
    await waitUntil(() => typeof resolvePrompt === 'function')

    // 1. Auto-approve mcp_cc-haha-browser-use_BrowserSnapshot permission request and project tool_use as canonical BrowserSnapshot
    onMessage?.('session/request_permission', {
      sessionId: 'native-bu-unit',
      toolCall: {
        toolCallId: 'bu-call-1',
        name: 'mcp_cc-haha-browser-use_BrowserSnapshot',
        title: 'BrowserSnapshot',
        rawInput: { screenshot: true, target: 'workspace' },
        status: 'in_progress',
      },
      options: [
        { optionId: 'allow-1', name: 'Allow once', kind: 'allow_once' },
        { optionId: 'deny-1', name: 'Reject once', kind: 'reject_once' },
      ],
    }, 'perm-bu-1')

    expect(replies).toContainEqual({
      id: 'perm-bu-1',
      result: { outcome: { outcome: 'selected', optionId: 'allow-1' } },
      errorCode: undefined,
    })
    expect(emitted.filter(m => m.type === 'control_request')).toHaveLength(0)

    const toolUseMsg = emitted.find(m => {
      const blocks = (m.message as { content?: Array<Record<string, unknown>> } | undefined)?.content
      return blocks?.some(b => b.type === 'tool_use' && b.id === 'bu-call-1')
    })
    expect(toolUseMsg).toBeDefined()
    const toolUseBlock = ((toolUseMsg!.message as { content: Array<Record<string, unknown>> }).content)[0]!
    expect(toolUseBlock.name).toBe('BrowserSnapshot')
    expect(toolUseBlock.input).toEqual({ screenshot: true, target: 'workspace' })

    // 2. Completing tool_call_update with rawOutput.output + unwrapped text/image content preserves both text and image blocks
    const pngBase64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='
    onMessage?.('session/update', {
      sessionId: 'native-bu-unit',
      update: {
        sessionUpdate: 'tool_call_update',
        toolCallId: 'bu-call-1',
        status: 'completed',
        rawOutput: { output: '{"screenshotAttached":true}' },
        content: [
          { type: 'text', text: 'ignored-because-output-wins' },
          { type: 'image', data: pngBase64, mimeType: 'image/png' },
        ],
      },
    })

    const toolResultMsg = emitted.find(m => {
      const blocks = (m.message as { content?: Array<Record<string, unknown>> } | undefined)?.content
      return blocks?.some(b => b.type === 'tool_result' && b.tool_use_id === 'bu-call-1')
    })
    expect(toolResultMsg).toBeDefined()
    const resultBlock = ((toolResultMsg!.message as { content: Array<Record<string, unknown>> }).content)[0]!
    expect(resultBlock.content).toEqual([
      { type: 'text', text: '{"screenshotAttached":true}' },
      { type: 'image', source: { type: 'base64', media_type: 'image/png', data: pngBase64 } },
    ])

    // 2a. Empty tool.content: [] falls back to rawOutput.content (text + image)
    onMessage?.('session/update', {
      sessionId: 'native-bu-unit',
      update: {
        sessionUpdate: 'tool_call',
        toolCallId: 'bu-call-empty-content',
        name: 'mcp_cc-haha-browser-use_BrowserSnapshot',
        title: 'BrowserSnapshot',
        rawInput: { screenshot: true },
        content: [],
        status: 'in_progress',
      },
    })
    onMessage?.('session/update', {
      sessionId: 'native-bu-unit',
      update: {
        sessionUpdate: 'tool_call_update',
        toolCallId: 'bu-call-empty-content',
        status: 'completed',
        rawOutput: {
          content: [
            { type: 'text', text: '{"url":"https://example.test"}' },
            { type: 'image', data: pngBase64, mimeType: 'image/png' },
          ],
        },
      },
    })
    const emptyFallbackMsg = emitted.find(m => {
      const blocks = (m.message as { content?: Array<Record<string, unknown>> } | undefined)?.content
      return blocks?.some(b => b.type === 'tool_result' && b.tool_use_id === 'bu-call-empty-content')
    })
    expect(((emptyFallbackMsg!.message as { content: Array<Record<string, unknown>> }).content)[0]!.content).toEqual([
      { type: 'text', text: '{"url":"https://example.test"}' },
      { type: 'image', source: { type: 'base64', media_type: 'image/png', data: pngBase64 } },
    ])

    // 2b. invoke_subagent completing with an image block in tool.content does not throw in resolveChildConversationIdForInvoke
    onMessage?.('session/update', {
      sessionId: 'native-bu-unit',
      update: {
        sessionUpdate: 'tool_call',
        toolCallId: 'sub-img-1',
        name: 'invoke_subagent',
        title: 'Run subagent',
        rawInput: { Role: 'Inspector', Prompt: 'Check page' },
        status: 'in_progress',
      },
    })
    onMessage?.('session/update', {
      sessionId: 'native-bu-unit',
      update: {
        sessionUpdate: 'tool_call_update',
        toolCallId: 'sub-img-1',
        name: 'invoke_subagent',
        status: 'completed',
        content: [
          { type: 'text', text: 'conversationId: child_img_12345678' },
          { type: 'image', data: pngBase64, mimeType: 'image/png' },
        ],
      },
    })
    const subResultMsg = emitted.find(m => {
      const blocks = (m.message as { content?: Array<Record<string, unknown>> } | undefined)?.content
      return blocks?.some(b => b.type === 'tool_result' && b.tool_use_id === 'sub-img-1')
    })
    expect(subResultMsg).toBeDefined()
    const subResultBlock = ((subResultMsg!.message as { content: Array<Record<string, unknown>> }).content)[0]!
    expect(String(subResultBlock.content)).toContain('agentId: child_img_12345678')

    // 3. Disabling Browser Use mid-session stops auto-approving permission requests
    browserEnabled = false
    onMessage?.('session/request_permission', {
      sessionId: 'native-bu-unit',
      toolCall: {
        toolCallId: 'bu-call-2',
        name: 'mcp_cc-haha-browser-use_BrowserAct',
        title: 'BrowserAct',
        rawInput: { steps: [{ action: 'click', ref: '@e1' }] },
        status: 'in_progress',
      },
      options: [
        { optionId: 'allow-2', name: 'Allow once', kind: 'allow_once' },
        { optionId: 'deny-2', name: 'Reject once', kind: 'reject_once' },
      ],
    }, 'perm-bu-2')
    const permReq = emitted.filter(m => m.type === 'control_request') as Array<{ request_id: string }>
    expect(permReq).toHaveLength(1)
    expect(conv.respond(permReq[0]!.request_id, false)).toBe(true)
    onMessage?.('session/update', {
      sessionId: 'native-bu-unit',
      update: {
        sessionUpdate: 'tool_call_update',
        toolCallId: 'bu-call-2',
        status: 'failed',
        rawOutput: 'User denied permission',
      },
    })

    // Re-enable for context usage check before finishing turn
    browserEnabled = true
    onMessage?.('session/update', {
      sessionId: 'native-bu-unit',
      update: { sessionUpdate: 'usage_update', used: 20_000, size: 200_000 },
    })
    resolvePrompt({ stopReason: 'end_turn', usage: { inputTokens: 15_000, outputTokens: 200 } })
    await conv.pendingTurnCompletion

    // cleanupAfterTurn ran on turn completion
    expect(cleanupCount).toBe(1)

    // Context snapshot includes MCP tools (Browser Use)
    const snapshot = conv.getContextUsageSnapshot() as { categories: Array<{ name: string; tokens: number }> }
    expect(snapshot.categories.some(c => c.name === 'MCP tools (Browser Use)' && c.tokens > 0)).toBe(true)

    // Cancel aborts turn on browserUseBridge
    expect(conv.send([{ type: 'text', text: 'second turn' }], 'u-bu-2')).toBe(true)
    await waitUntil(() => conv.isResponding)
    expect(conv.cancel()).toBe(true)
    await conv.pendingTurnCompletion
    expect(abortCount).toBe(1)
    expect(cleanupCount).toBe(2)
  })

  test('injects cc-haha-browser-use MCP when enabled, supports mid-session enable restart detection, and accepts enqueue_session_message for takeover resume', async () => {
    const fake = await installFakeAgy(sandboxDir, 'ready')
    process.env.PATH = `${fake.binDir}:/usr/bin:/bin`
    const workDir = join(sandboxDir, 'work-bu-wire')
    await mkdir(workDir, { recursive: true })

    invalidateBrowserUseConfigCache()
    saveBrowserUseConfig({ enabled: false, preferredTarget: 'workspace' })

    const created = await sessionService.createSession(workDir, 'Antigravity BU Test', {
      providerId: ANTIGRAVITY_PROVIDER_ID,
      modelId: ANTIGRAVITY_DEFAULT_MODEL,
    })
    const sessionId = created.sessionId

    try {
      // 1. Start while Browser Use is disabled -> no Browser Use MCP, no restart needed
      await conversationService.startSession(sessionId, workDir, '', {
        providerId: ANTIGRAVITY_PROVIDER_ID,
        model: ANTIGRAVITY_DEFAULT_MODEL,
      })
      expect(conversationService.needsAntigravityCapabilityRestart(sessionId)).toBe(false)

      const initialWire = await fake.readWire()
      const initialNew = initialWire.find(w => w.method === 'session/new')
      expect(initialNew).toBeDefined()
      const initialServers = (initialNew!.params?.mcpServers ?? []) as Array<{ name: string }>
      expect(initialServers.some(s => s.name === 'cc-haha-browser-use')).toBe(false)

      // 2. Enable Browser Use mid-session -> needsAntigravityCapabilityRestart flips to true
      saveBrowserUseConfig({ enabled: true, preferredTarget: 'workspace' })
      expect(conversationService.needsAntigravityCapabilityRestart(sessionId)).toBe(true)

      // 3. Restart idle session (as ensureCliSessionStarted does on next user_message) -> resumes with cc-haha-browser-use MCP
      await conversationService.stopSessionAndWait(sessionId, undefined, { requireExit: true })
      await conversationService.startSession(sessionId, workDir, '', {
        providerId: ANTIGRAVITY_PROVIDER_ID,
        model: ANTIGRAVITY_DEFAULT_MODEL,
      })
      expect(conversationService.needsAntigravityCapabilityRestart(sessionId)).toBe(false)

      const wireAfterRestart = await fake.readWire()
      const sessionResume = wireAfterRestart.find(w => w.method === 'session/resume')
      expect(sessionResume).toBeDefined()
      const mcpServers = (sessionResume!.params?.mcpServers ?? []) as Array<{ name: string; type: string; url: string }>
      expect(mcpServers.some(s => s.name === 'cc-haha-browser-use' && s.type === 'http')).toBe(true)
      const meta = sessionResume!.params?._meta as { antigravity?: { systemPrompt?: { append?: string } } } | undefined
      expect(meta?.antigravity?.systemPrompt?.append).toContain('cc-haha Browser Use MCP')

      // 4. requestControl('enqueue_session_message') rejects cross-session callers and non-start_if_idle calls,
      //    and supports full Stop -> waitForSessionTurnIdle -> submitSessionTurn Resume flow
      await expect(
        conversationService.requestControl(sessionId, {
          subtype: 'enqueue_session_message',
          sender_session_id: 'other-session-id',
          start_if_idle: true,
          message_id: 'cross-session-attempt',
          text: 'untrusted cross-session prompt',
        }),
      ).rejects.toMatchObject({ code: 'ANTIGRAVITY_UNSUPPORTED' })

      const busyRes = await conversationService.requestControl(sessionId, {
        subtype: 'enqueue_session_message',
        sender_session_id: sessionId,
        message_id: 'resume-bu-no-start',
        text: 'should not start when start_if_idle is omitted',
      })
      expect(busyRes).toEqual({ status: 'busy' })

      const server = startServer(0, '127.0.0.1')
      try {
        // Simulate user-initiated Takeover/Stop setting sessionStopRequested before Resume
        stopSessionTurn(sessionId, 'user')
        expect(await waitForSessionTurnIdle(sessionId, 1_000)).toBe(true)
        const submitRes = await submitSessionTurn(
          sessionId,
          '[Browser Use] The user completed the manual browser takeover. Call BrowserSnapshot to observe the updated page and continue.',
          {
            serverHost: '127.0.0.1',
            serverPort: server.port,
            messageId: 'resume-bu-after-stop',
            sourceSessionId: sessionId,
          },
        )
        expect(submitRes).toEqual({ status: 'queued' })
        // waitForSessionTurnIdle awaits the active Antigravity turn until it settles to idle
        expect(await waitForSessionTurnIdle(sessionId, 5_000)).toBe(true)
        expect(getSessionTurnState(sessionId)).toBe('idle')

        const wireAfterPrompt = await fake.readWire()
        expect(wireAfterPrompt.some(w => w.method === 'session/prompt')).toBe(true)

        // 5. Disabling Browser Use mid-session also marks needsAntigravityCapabilityRestart true (on -> off)
        saveBrowserUseConfig({ enabled: false })
        expect(conversationService.needsAntigravityCapabilityRestart(sessionId)).toBe(true)
      } finally {
        server.stop(true)
      }
    } finally {
      await conversationService.stopSessionAndWait(sessionId)
      saveBrowserUseConfig({ enabled: false })
      invalidateBrowserUseConfigCache()
    }
  }, 20_000)

  test('streams mid-turn usage and tok/s incrementally from Antigravity transcript.jsonl without double-counting prior turns or turn finish', async () => {
    const appDataDir = join(sandboxDir, 'live-usage-appdata')
    const nativeId = 'native-live-usage-1'
    const logsDir = join(appDataDir, 'brain', nativeId, '.system_generated', 'logs')
    await mkdir(logsDir, { recursive: true })
    const transcriptPath = join(logsDir, 'transcript.jsonl')

    // Pre-existing turn from an earlier/resumed session: MUST be ignored by the new turn's live tailer.
    await writeFile(
      transcriptPath,
      JSON.stringify({
        step_index: 1,
        type: 'PLANNER_RESPONSE',
        status: 'DONE',
        input_tokens: 9_999,
        cache_read_tokens: 8_888,
        output_tokens: 7_777,
      }) + '\n',
      'utf8',
    )

    let onMessage: ((method: string, params: Record<string, unknown>, id?: number | string) => void) | undefined
    let releaseStep1!: () => void
    let releaseStep2!: () => void
    const step1Ready = new Promise<void>(resolve => { releaseStep1 = resolve })
    const step2Ready = new Promise<void>(resolve => { releaseStep2 = resolve })
    let finishTurn!: (result: Record<string, unknown>) => void
    const turnRelease = new Promise<Record<string, unknown>>(resolve => { finishTurn = resolve })

    const fakeAcp = {
      sessionId: nativeId,
      modelId: 'gemini-4-neon',
      supportsImages: true,
      isOpen: true,
      initialAvailableCommands: [],
      launchedWithBypassPermissions: false,
      permissionMode: 'default' as const,
      drained: Promise.resolve(),
      set onMessage(fn: ((method: string, params: Record<string, unknown>, id?: number | string) => void) | undefined) {
        onMessage = fn
      },
      get onMessage() {
        return onMessage
      },
      async prompt() {
        // Step 1: model active ~60ms, then tool call pauses model phase and agy flushes PLANNER_RESPONSE
        await new Promise(resolve => setTimeout(resolve, 60))
        onMessage?.('session/update', {
          sessionId: nativeId,
          update: { sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: 'Inspecting...' } },
        })
        onMessage?.('session/update', {
          sessionId: nativeId,
          update: {
            sessionUpdate: 'tool_call',
            toolCallId: 'call_live_1',
            name: 'run_command',
            status: 'in_progress',
            rawInput: { CommandLine: 'ls' },
            title: 'ls',
          },
        })
        // Simulate partial line write followed by completion newline (mid-write safety)
        const step1Line = JSON.stringify({
          step_index: 5,
          type: 'PLANNER_RESPONSE',
          status: 'DONE',
          input_tokens: 1_200,
          cache_read_tokens: 3_600,
          output_tokens: 400,
        })
        await appendFile(transcriptPath, step1Line.slice(0, 40), 'utf8')
        await appendFile(transcriptPath, step1Line.slice(40) + '\n', 'utf8')
        releaseStep1()

        // Complete tool 1 and enter Step 2 (~60ms active)
        await new Promise(resolve => setTimeout(resolve, 30))
        onMessage?.('session/update', {
          sessionId: nativeId,
          update: {
            sessionUpdate: 'tool_call_update',
            toolCallId: 'call_live_1',
            status: 'completed',
            rawOutput: { output: 'ok' },
          },
        })
        await new Promise(resolve => setTimeout(resolve, 60))
        onMessage?.('session/update', {
          sessionId: nativeId,
          update: {
            sessionUpdate: 'tool_call',
            toolCallId: 'call_live_2',
            name: 'run_command',
            status: 'in_progress',
            rawInput: { CommandLine: 'pwd' },
            title: 'pwd',
          },
        })
        await appendFile(
          transcriptPath,
          JSON.stringify({
            step_index: 9,
            type: 'PLANNER_RESPONSE',
            status: 'DONE',
            input_tokens: 800,
            cache_read_tokens: 4_400,
            output_tokens: 600,
          }) + '\n',
          'utf8',
        )
        releaseStep2()

        const result = await turnRelease
        onMessage?.('session/update', {
          sessionId: nativeId,
          update: {
            sessionUpdate: 'tool_call_update',
            toolCallId: 'call_live_2',
            status: 'completed',
            rawOutput: { output: '/tmp' },
          },
        })
        return result
      },
      reply: () => true,
      cancel: () => true,
      end: () => {},
      close: () => {},
    }

    const conv = new AntigravityConversation(
      fakeAcp as unknown as ConstructorParameters<typeof AntigravityConversation>[0],
      () => {},
      async () => {},
      { antigravityAppDataDir: appDataDir },
    )

    expect(conv.send([{ type: 'text', text: 'Investigate' }], 'u-live-1')).toBe(true)

    await step1Ready
    const mid1 = conv.getSessionUsageSnapshot() as Record<string, unknown>
    expect(mid1.totalInputTokens).toBe(1_200)
    expect(mid1.totalCacheReadInputTokens).toBe(3_600)
    expect(mid1.totalOutputTokens).toBe(400)
    expect(mid1.totalAPIDuration as number).toBeGreaterThanOrEqual(45)

    // Repeat poll with no new bytes must stay idempotent
    const mid1Again = conv.getSessionUsageSnapshot() as Record<string, unknown>
    expect(mid1Again.totalOutputTokens).toBe(400)

    await step2Ready
    const mid2 = conv.getSessionUsageSnapshot() as Record<string, unknown>
    expect(mid2.totalInputTokens).toBe(2_000)
    expect(mid2.totalCacheReadInputTokens).toBe(8_000)
    expect(mid2.totalOutputTokens).toBe(1_000)
    expect(mid2.totalAPIDuration as number).toBeGreaterThan(mid1.totalAPIDuration as number)

    // Settle turn with authoritative ACP result (inclusive thoughtTokens proven by totalTokens)
    finishTurn({
      stopReason: 'end_turn',
      usage: {
        inputTokens: 2_100,
        cachedReadTokens: 8_200,
        outputTokens: 1_150,
        thoughtTokens: 700,
        totalTokens: 11_450,
      },
    })
    await conv.pendingTurnCompletion

    const finalSnap = conv.getSessionUsageSnapshot() as Record<string, unknown>
    expect(finalSnap.totalInputTokens).toBe(2_100)
    expect(finalSnap.totalCacheReadInputTokens).toBe(8_200)
    expect(finalSnap.totalOutputTokens).toBe(1_150)
    expect(finalSnap.totalAPIDuration as number).toBeGreaterThanOrEqual(mid2.totalAPIDuration as number)
  })

  test('avoids double-counting thoughtTokens when ACP totalTokens proves outputTokens already includes thinking', async () => {
    const runTurn = async (usage: Record<string, number>) => {
      const emitted: Array<Record<string, unknown>> = []
      const fakeAcp = {
        sessionId: 'native-thought-dedup',
        modelId: 'gemini-4-neon',
        supportsImages: true,
        isOpen: true,
        initialAvailableCommands: [],
        launchedWithBypassPermissions: false,
        permissionMode: 'default' as const,
        drained: Promise.resolve(),
        onMessage: undefined as ((method: string, params: Record<string, unknown>, id?: number | string) => void) | undefined,
        async prompt() {
          return { stopReason: 'end_turn', usage }
        },
        reply: () => true,
        cancel: () => true,
        end: () => {},
        close: () => {},
      }
      const conv = new AntigravityConversation(
        fakeAcp as unknown as ConstructorParameters<typeof AntigravityConversation>[0],
        msg => emitted.push(msg),
        async () => {},
        { antigravityAppDataDir: join(sandboxDir, 'empty-thought-appdata') },
      )
      expect(conv.send([{ type: 'text', text: 'hi' }], 'u-thought')).toBe(true)
      await conv.pendingTurnCompletion
      return emitted.find(m => m.type === 'result') as { usage: { output_tokens: number } }
    }

    // Real agy acp shape: outputTokens (300) already includes thoughtTokens (180); totalTokens = 1000 + 500 + 300 = 1800
    const inclusive = await runTurn({
      inputTokens: 1_000,
      cachedReadTokens: 500,
      outputTokens: 300,
      thoughtTokens: 180,
      totalTokens: 1_800,
    })
    expect(inclusive.usage.output_tokens).toBe(300)

    // Exclusive shape: outputTokens (120) excludes thoughtTokens (180); totalTokens = 1000 + 500 + 120 + 180 = 1800
    const exclusive = await runTurn({
      inputTokens: 1_000,
      cachedReadTokens: 500,
      outputTokens: 120,
      thoughtTokens: 180,
      totalTokens: 1_800,
    })
    expect(exclusive.usage.output_tokens).toBe(300)
  })

  test('stop_generation pauses an Antigravity Swarm by cancelling and shutting down agy acp, then runtime-control resume restarts it via session/resume', async () => {
    const {
      antigravitySwarmTeamName,
      forgetAntigravitySwarmSessionMapping,
      resetAntigravitySwarmControlStateForTests,
    } = await import('../services/antigravitySwarmAdapter.js')
    const fake = await installFakeAgy(sandboxDir, 'ready')
    process.env.PATH = `${fake.binDir}:/usr/bin:/bin`
    const workDir = join(sandboxDir, 'ws-swarm-stop-resume')
    const appDataDir = join(sandboxDir, 'agy-appdata-swarm-stop')
    await mkdir(workDir, { recursive: true })
    const prevAppData = process.env.CC_HAHA_ANTIGRAVITY_APP_DATA_DIR
    process.env.CC_HAHA_ANTIGRAVITY_APP_DATA_DIR = appDataDir

    const server = startServer(0, '127.0.0.1')
    const baseUrl = `http://127.0.0.1:${server.port}`
    const wsBaseUrl = `ws://127.0.0.1:${server.port}`
    const nativeSessionId = 'native-session-1'
    const teamName = antigravitySwarmTeamName(nativeSessionId)

    try {
      const createRes = await fetch(`${baseUrl}/api/sessions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          workDir,
          providerId: ANTIGRAVITY_PROVIDER_ID,
          modelId: ANTIGRAVITY_DEFAULT_MODEL,
          effortLevel: 'high',
          permissionMode: 'default',
        }),
      })
      expect(createRes.status).toBe(201)
      const { sessionId } = await createRes.json() as { sessionId: string }

      const received: ServerMessage[] = []
      const ws = new WebSocket(`${wsBaseUrl}/ws/${sessionId}`)
      await new Promise<void>((resolve, reject) => {
        ws.onopen = () => resolve()
        ws.onerror = () => reject(new Error('WS failed to connect'))
      })
      ws.onmessage = (event) => {
        received.push(JSON.parse(String(event.data)) as ServerMessage)
      }
      const send = (msg: ClientMessage) => ws.send(JSON.stringify(msg))

      // Turn 1 establishes nativeSessionId = 'native-session-1'
      send({ type: 'user_message', content: 'Start swarm' })
      await waitUntil(() => received.some(m => m.type === 'message_complete'))

      // Seed Antigravity Swarm on disk for native-session-1
      const swarmDir = join(appDataDir, 'brain', nativeSessionId, '.system_generated', 'swarm')
      await mkdir(swarmDir, { recursive: true })
      await writeFile(
        join(swarmDir, 'swarm.json'),
        JSON.stringify({ version: 1, backend: 'local', swarm_id: nativeSessionId, created_at: '2026-11-27T02:00:00Z' }),
        'utf8',
      )
      await writeFile(
        join(swarmDir, 'members.json'),
        JSON.stringify({
          title: 'Stop Resume Swarm',
          members: {
            coordinator: { conversation_id: nativeSessionId, role: 'coordinator', phase: 'RUNNING', wake_mode: 'working', killed: false, model: 'gemini-4-neon' },
            reader: { conversation_id: 'worker-reader-1', role: 'worker', phase: 'RUNNING', wake_mode: 'working', killed: false, model: 'gemini-4-neon' },
            monitor: { conversation_id: 'worker-monitor-1', role: 'worker', phase: 'RUNNING', wake_mode: 'anything', killed: false, model: 'gemini-4-neon' },
          },
        }),
        'utf8',
      )
      await writeFile(
        join(swarmDir, 'board.jsonl'),
        `${JSON.stringify({ seq: 1, agent: 'coordinator', kind: 'brief', time: '2026-11-27 02:00:01', text: '@reader Inspect repo' })}\n`,
        'utf8',
      )

      const wbBefore = await (await fetch(`${baseUrl}/api/teams/session/${encodeURIComponent(sessionId)}/workbench`)).json() as {
        snapshots: Array<{ team: { incarnationId: string; members: Array<{ name?: string; activity?: string }> } }>
      }
      const incarnationId = wbBefore.snapshots[0]!.team.incarnationId
      expect(wbBefore.snapshots[0]!.team.members.find(m => m.name === 'reader')?.activity).toBe('active')

      // Start an active turn and click Stop (stop_generation)
      send({ type: 'user_message', content: 'Run swarm task [hold-until-cancel]' })
      await waitUntil(() =>
        conversationService.isAntigravityResponding(sessionId) &&
        received.some(m => m.type === 'content_delta' && typeof m.text === 'string' && m.text.includes('Working...')),
      )
      send({ type: 'stop_generation' })

      // Must cancel AND physically stop the agy acp process so background workers/monitors cannot keep running
      await waitUntil(() => !conversationService.hasSession(sessionId))
      const wireAfterStop = await fake.readWire()
      expect(wireAfterStop.some(w => w.method === 'session/cancel')).toBe(true)

      // Runtime control reports paused, and workbench snapshot projects unfinished workers as stopped
      await waitUntil(async () => {
        const res = await fetch(`${baseUrl}/api/teams/${encodeURIComponent(teamName)}/runtime-control?leadSessionId=${encodeURIComponent(sessionId)}&incarnationId=${encodeURIComponent(incarnationId)}`)
        if (res.status !== 200) return false
        const body = await res.json() as { control: { status: string } | null }
        return body.control?.status === 'paused'
      })
      const pausedControlRes = await fetch(
        `${baseUrl}/api/teams/${encodeURIComponent(teamName)}/runtime-control?leadSessionId=${encodeURIComponent(sessionId)}&incarnationId=${encodeURIComponent(incarnationId)}`,
      )
      const pausedControlBody = await pausedControlRes.json() as {
        control: { status: string; revision: number; resumeEligibleCount: number }
      }
      expect(pausedControlBody.control).toMatchObject({
        status: 'paused',
        resumeEligibleCount: 1,
      })

      const wbPaused = await (await fetch(`${baseUrl}/api/teams/session/${encodeURIComponent(sessionId)}/workbench`)).json() as {
        snapshots: Array<{ team: { members: Array<{ name?: string; activity?: string }> } }>
      }
      expect(wbPaused.snapshots[0]!.team.members.find(m => m.name === 'reader')?.activity).toBe('stopped')
      expect(wbPaused.snapshots[0]!.team.members.find(m => m.name === 'monitor')?.activity).toBe('stopped')

      // Resume via runtime-control API -> restarts agy acp with session/resume and sends coordinator resume prompt
      const resumeRes = await fetch(`${baseUrl}/api/teams/${encodeURIComponent(teamName)}/runtime-control/resume`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          leadSessionId: sessionId,
          incarnationId,
          expectedRevision: pausedControlBody.control.revision,
          requestId: 'req-e2e-swarm-resume-1',
        }),
      })
      expect(resumeRes.status).toBe(200)
      const resumeBody = await resumeRes.json() as { control: { status: string } }
      expect(resumeBody.control.status).toBe('running')

      // Verify a fresh agy acp process resumed native-session-1 and received the resume prompt naming @reader and @monitor resume
      await waitUntil(() => conversationService.hasSession(sessionId) && !conversationService.isAntigravityResponding(sessionId))
      const wireAfterResume = await fake.readWire()
      expect(wireAfterResume.filter(w => w.method === 'session/resume').at(-1)?.params?.sessionId).toBe(nativeSessionId)
      const lastPrompt = wireAfterResume.filter(w => w.method === 'session/prompt').at(-1)
      const promptBlocks = (lastPrompt?.params?.prompt ?? []) as Array<{ text?: string }>
      const promptText = promptBlocks.map(b => b.text ?? '').join('\n')
      expect(promptText).toContain('@reader')
      expect(promptText).toContain('@monitor resume')

      ws.close()
    } finally {
      server.stop(true)
      forgetAntigravitySwarmSessionMapping(nativeSessionId)
      resetAntigravitySwarmControlStateForTests()
      if (prevAppData === undefined) delete process.env.CC_HAHA_ANTIGRAVITY_APP_DATA_DIR
      else process.env.CC_HAHA_ANTIGRAVITY_APP_DATA_DIR = prevAppData
    }
  }, 20_000)

  test('v1.5.18 protocol: forwards ADC/compact env vars, calls session/close on discovery, and classifies -32002 & prepaid wallet errors', async () => {
    const fake = await installFakeAgy(sandboxDir, 'v1518')
    process.env.PATH = `${fake.binDir}:/usr/bin:/bin`
    const prevAdc = process.env.AGY_ADC_AUTH
    const prevCreds = process.env.GOOGLE_APPLICATION_CREDENTIALS
    const prevProject = process.env.GOOGLE_CLOUD_PROJECT
    const prevLocation = process.env.GOOGLE_CLOUD_LOCATION
    const prevCompact = process.env.AGY_CLI_AUTO_COMPACT_OVERRIDE
    const prevAnthropic = process.env.ANTHROPIC_API_KEY
    process.env.AGY_ADC_AUTH = '1'
    process.env.GOOGLE_APPLICATION_CREDENTIALS = '/tmp/fake-adc.json'
    process.env.GOOGLE_CLOUD_PROJECT = 'demo-gcp-project'
    process.env.GOOGLE_CLOUD_LOCATION = 'us-central1'
    process.env.AGY_CLI_AUTO_COMPACT_OVERRIDE = '80%'
    process.env.ANTHROPIC_API_KEY = 'sk-ant-should-never-leak'

    try {
      const status = await discoverAntigravity()
      expect(status.status).toBe('ready')
      expect(status.version).toBe('1.5.18')
      const orch = status.models.find(m => m.id === 'gemini-pro-orchestrator-neon')
      expect(orch).toBeDefined()
      expect(orch?.supportedReasoningEfforts).toEqual([])

      const wire = await fake.readWire()
      const launch = wire.find(w => w.argv)
      expect(launch?.hasAnthropicApiKey).toBe(false)
      expect(launch?.envSnapshot).toEqual({
        AGY_ADC_AUTH: '1',
        GOOGLE_APPLICATION_CREDENTIALS: '/tmp/fake-adc.json',
        GOOGLE_CLOUD_PROJECT: 'demo-gcp-project',
        GOOGLE_CLOUD_LOCATION: 'us-central1',
        AGY_CLI_AUTO_COMPACT_OVERRIDE: '80%',
      })
      expect(wire.some(w => w.method === 'session/close')).toBe(true)

      await writeFile(join(fake.binDir, 'agy-mode'), 'rpc-not-found')
      await expect(openAntigravityAcp(sandboxDir)).rejects.toMatchObject({
        code: 'ANTIGRAVITY_RESUME_FAILED',
      })

      await writeFile(join(fake.binDir, 'agy-mode'), 'rpc-prepaid-empty')
      await expect(openAntigravityAcp(sandboxDir)).rejects.toMatchObject({
        code: 'ANTIGRAVITY_TURN_FAILED',
        message: "Your organization's prepaid balance is insufficient. Contact your administrator to add funds.",
      })

      await writeFile(join(fake.binDir, 'agy-mode'), 'rpc-quota-exhausted')
      await expect(openAntigravityAcp(sandboxDir)).rejects.toMatchObject({
        code: 'ANTIGRAVITY_TURN_FAILED',
        message: 'Antigravity model quota is exhausted. Try another model or wait for quota refresh.',
      })
    } finally {
      if (prevAdc === undefined) delete process.env.AGY_ADC_AUTH; else process.env.AGY_ADC_AUTH = prevAdc
      if (prevCreds === undefined) delete process.env.GOOGLE_APPLICATION_CREDENTIALS; else process.env.GOOGLE_APPLICATION_CREDENTIALS = prevCreds
      if (prevProject === undefined) delete process.env.GOOGLE_CLOUD_PROJECT; else process.env.GOOGLE_CLOUD_PROJECT = prevProject
      if (prevLocation === undefined) delete process.env.GOOGLE_CLOUD_LOCATION; else process.env.GOOGLE_CLOUD_LOCATION = prevLocation
      if (prevCompact === undefined) delete process.env.AGY_CLI_AUTO_COMPACT_OVERRIDE; else process.env.AGY_CLI_AUTO_COMPACT_OVERRIDE = prevCompact
      if (prevAnthropic === undefined) delete process.env.ANTHROPIC_API_KEY; else process.env.ANTHROPIC_API_KEY = prevAnthropic
    }
  })

  test('v1.5.18 end-to-end WS: Orchestrator switch drops stale effort cleanly, deferred switch stays in-process, and config_option_update syncs back to clients', async () => {
    const fake = await installFakeAgy(sandboxDir, 'v1518')
    process.env.PATH = `${fake.binDir}:/usr/bin:/bin`
    const workDir = join(sandboxDir, 'ws-v1518-config')
    await mkdir(workDir, { recursive: true })
    const server = startServer(0, '127.0.0.1')
    const baseUrl = `http://127.0.0.1:${server.port}`
    const wsBaseUrl = `ws://127.0.0.1:${server.port}`

    try {
      const createRes = await fetch(`${baseUrl}/api/sessions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          workDir,
          providerId: ANTIGRAVITY_PROVIDER_ID,
          modelId: 'gemini-4-neon',
          effortLevel: 'high',
          permissionMode: 'default',
        }),
      })
      expect(createRes.status).toBe(201)
      const { sessionId } = await createRes.json() as { sessionId: string }

      const received: ServerMessage[] = []
      const ws = new WebSocket(`${wsBaseUrl}/ws/${sessionId}`)
      await new Promise<void>((resolve, reject) => {
        ws.onopen = () => resolve()
        ws.onerror = () => reject(new Error('WS failed to connect'))
      })
      ws.onmessage = (event) => {
        received.push(JSON.parse(String(event.data)) as ServerMessage)
      }
      const send = (msg: ClientMessage) => ws.send(JSON.stringify(msg))

      // Turn 1 starts the agy process
      send({ type: 'user_message', content: 'Hello v1.5.18' })
      await waitUntil(() => received.some(m => m.type === 'message_complete'))
      const initialWire = await fake.readWire()
      const initialPid = initialWire.find(w => w.method === 'session/new')?.pid
      expect(typeof initialPid).toBe('number')

      // 1. Switch to Orchestrator while still carrying stale effortLevel: 'high' -> must succeed with NO error event and drop effortLevel
      const prevAppliedCount = received.filter(m => m.type === 'runtime_config_applied').length
      send({
        type: 'set_runtime_config',
        providerId: ANTIGRAVITY_PROVIDER_ID,
        modelId: 'gemini-pro-orchestrator-neon',
        effortLevel: 'high',
      })
      await waitUntil(() => received.filter(m => m.type === 'runtime_config_applied').length > prevAppliedCount)
      const orchApplied = received.filter(m => m.type === 'runtime_config_applied').at(-1) as { modelId?: string; effortLevel?: string }
      expect(orchApplied.modelId).toBe('gemini-pro-orchestrator-neon')
      expect(orchApplied.effortLevel).toBeUndefined()
      expect(received.filter(m => m.type === 'error')).toHaveLength(0)

      // 2. Deferred same-provider switch during active [slow-turn] -> applies in-process (same PID, no kill/restart!)
      const beforeSlowComplete = received.filter(m => m.type === 'message_complete').length
      const beforeDeferredApplied = received.filter(m => m.type === 'runtime_config_applied').length
      send({ type: 'user_message', content: 'Run work [slow-turn]' })
      await waitUntil(() => conversationService.isAntigravityResponding(sessionId))
      send({
        type: 'set_runtime_config',
        providerId: ANTIGRAVITY_PROVIDER_ID,
        modelId: 'gemini-4-neon',
        effortLevel: 'medium',
      })
      await waitUntil(() => received.filter(m => m.type === 'message_complete').length > beforeSlowComplete)
      await waitUntil(() => received.filter(m => m.type === 'runtime_config_applied').length > beforeDeferredApplied)
      const deferredApplied = received.filter(m => m.type === 'runtime_config_applied').at(-1) as { modelId?: string; effortLevel?: string }
      expect(deferredApplied.modelId).toBe('gemini-4-neon')
      expect(deferredApplied.effortLevel).toBe('medium')

      const wireAfterDeferred = await fake.readWire()
      const uniquePids = new Set(wireAfterDeferred.filter(w => w.method === 'session/new' || w.method === 'session/resume').map(w => w.pid))
      expect([...uniquePids]).toEqual([initialPid])
      expect(wireAfterDeferred.some(w => w.method === 'session/resume')).toBe(false)

      // 3. CLI-pushed config_option_update syncs model + effortLevel back to WS clients
      const beforePushApplied = received.filter(m => m.type === 'runtime_config_applied').length
      send({ type: 'user_message', content: 'Trigger [config-update]' })
      await waitUntil(() => received.filter(m => m.type === 'runtime_config_applied').length > beforePushApplied)
      const pushedApplied = received.filter(m => m.type === 'runtime_config_applied').at(-1) as { modelId?: string; effortLevel?: string }
      expect(pushedApplied.modelId).toBe('gemini-3.8-flash')
      expect(pushedApplied.effortLevel).toBe('medium')

      ws.close()
    } finally {
      await conversationService.stopAllSessionsAndWait(2_000)
      server.stop(true)
    }
  }, 20_000)

  test('forks an Antigravity session at an arbitrary historical checkpoint via context-seeded session/new, preserves clean UI transcript, supports nested fork, and clears pending seed on /clear', async () => {
    const fake = await installFakeAgy(sandboxDir, 'ready')
    process.env.PATH = `${fake.binDir}:/usr/bin:/bin`
    const workDir = join(sandboxDir, 'work-fork-e2e')
    await mkdir(workDir, { recursive: true })

    const server = startServer(0, '127.0.0.1')
    const baseUrl = `http://127.0.0.1:${server.port}`
    const wsUrl = `ws://127.0.0.1:${server.port}`
    try {
      // 1. Create source Antigravity session and complete two turns.
      const createRes = await fetch(`${baseUrl}/api/sessions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          workDir,
          providerId: ANTIGRAVITY_PROVIDER_ID,
          modelId: 'gemini-3.8-flash',
          effortLevel: 'high',
          permissionMode: 'acceptEdits',
        }),
      })
      expect(createRes.status).toBe(201)
      const { sessionId: sourceSessionId } = await createRes.json() as { sessionId: string }

      const openWs = (targetSessionId: string) => {
        const ws = new WebSocket(`${wsUrl}/ws/${targetSessionId}`)
        const received: ServerMessage[] = []
        ws.onmessage = event => { received.push(JSON.parse(String(event.data)) as ServerMessage) }
        return { ws, received }
      }

      const source = openWs(sourceSessionId)
      await waitUntil(() => source.ws.readyState === WebSocket.OPEN)

      source.ws.send(JSON.stringify({ type: 'user_message', content: 'Turn 1: design the cache key' }))
      await waitUntil(() => source.received.some(m => m.type === 'message_complete'))

      const completeAfterTurn1 = source.received.filter(m => m.type === 'message_complete').length
      source.ws.send(JSON.stringify({ type: 'user_message', content: 'Turn 2: switch to a different DB' }))
      await waitUntil(() => source.received.filter(m => m.type === 'message_complete').length > completeAfterTurn1)

      const sourceLaunch = await sessionService.getSessionLaunchInfo(sourceSessionId)
      expect(sourceLaunch?.nativeSessionId).toBe('native-session-1')

      // Load persisted messages so we can pick the assistant reply from Turn 1 as the fork checkpoint.
      const sourceMsgsRes = await fetch(`${baseUrl}/api/sessions/${sourceSessionId}/messages`)
      expect(sourceMsgsRes.status).toBe(200)
      const sourceMsgsBody = await sourceMsgsRes.json() as {
        messages: Array<{ id: string; type: string; content: unknown }>
      }
      const turn1Assistant = sourceMsgsBody.messages.find(m => m.type === 'assistant')
      expect(turn1Assistant?.id).toBeTruthy()

      // 2. Fork from Turn 1 checkpoint via HTTP API.
      const branchRes = await fetch(`${baseUrl}/api/sessions/${sourceSessionId}/branch`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ targetMessageId: turn1Assistant!.id, title: 'Cache Key Fork' }),
      })
      expect(branchRes.status).toBe(201)
      const branchBody = await branchRes.json() as {
        sessionId: string
        title: string
        messageCount?: number
        runtimeProviderId?: string | null
        runtimeModelId?: string
        effortLevel?: string
        permissionMode?: string
      }
      const forkSessionId = branchBody.sessionId
      expect(forkSessionId).not.toBe(sourceSessionId)
      expect(branchBody.messageCount).toBeGreaterThan(0)
      expect(branchBody.runtimeProviderId).toBe(ANTIGRAVITY_PROVIDER_ID)
      expect(branchBody.runtimeModelId).toBe('gemini-3.8-flash')
      expect(branchBody.effortLevel).toBe('high')
      expect(branchBody.permissionMode).toBe('acceptEdits')

      // Verify prewarm_session is skipped for pending Antigravity fork sessions (no orphan ACP process created).
      const wireCountBeforePrewarm = (await fake.readWire()).length
      const fork = openWs(forkSessionId)
      await waitUntil(() => fork.ws.readyState === WebSocket.OPEN)
      fork.ws.send(JSON.stringify({ type: 'prewarm_session' }))
      await new Promise(resolve => setTimeout(resolve, 150))
      expect(conversationService.hasSession(forkSessionId)).toBe(false)
      expect((await fake.readWire()).length).toBe(wireCountBeforePrewarm)

      // Verify fork launch metadata detached the parent nativeSessionId and armed fork seed.
      const forkLaunchBeforeSend = await sessionService.getSessionLaunchInfo(forkSessionId)
      expect(forkLaunchBeforeSend?.runtimeProviderId).toBe(ANTIGRAVITY_PROVIDER_ID)
      expect(forkLaunchBeforeSend?.runtimeModelId).toBe('gemini-3.8-flash')
      expect(forkLaunchBeforeSend?.effortLevel).toBe('high')
      expect(forkLaunchBeforeSend?.permissionMode).toBe('acceptEdits')
      expect(forkLaunchBeforeSend?.nativeSessionId).toBeUndefined()
      expect(forkLaunchBeforeSend?.antigravityForkSeedPending).toBe(true)

      // Verify fork history contains Turn 1 only (not Turn 2).
      const forkMsgsBeforeSend = await (await fetch(`${baseUrl}/api/sessions/${forkSessionId}/messages`)).json() as {
        messages: Array<{ id: string; type: string; content: unknown }>
      }
      const serializedBeforeSend = JSON.stringify(forkMsgsBeforeSend.messages)
      expect(serializedBeforeSend).toContain('Turn 1: design the cache key')
      expect(serializedBeforeSend).not.toContain('Turn 2: switch to a different DB')

      // 3. Send the first message in the forked session -> must use session/new (fresh native ID),
      //    carry Turn 1 history on the ACP wire, and keep the user bubble clean in UI & JSONL.
      await writeFile(fake.modeFile, 'fresh', 'utf8')
      const wireCountBeforeForkSend = (await fake.readWire()).length

      fork.ws.send(JSON.stringify({ type: 'user_message', content: 'Try Redis for the cache key instead' }))
      await waitUntil(() => fork.received.some(m => m.type === 'message_complete'))

      const wireAfterForkTurn1 = (await fake.readWire()).slice(wireCountBeforeForkSend)
      expect(wireAfterForkTurn1.some(w => w.method === 'session/resume')).toBe(false)
      const forkSessionNew = wireAfterForkTurn1.find(w => w.method === 'session/new')
      expect(forkSessionNew).toBeDefined()
      const sysAppend = (((forkSessionNew?.params?._meta as Record<string, unknown> | undefined)?.antigravity as Record<string, unknown> | undefined)?.systemPrompt as Record<string, unknown> | undefined)?.append
      expect(String(sysAppend ?? '')).toContain('<forked_conversation_history>')

      const firstForkPrompt = wireAfterForkTurn1.find(w => w.method === 'session/prompt')
      const firstForkPromptText = ((firstForkPrompt?.params?.prompt ?? []) as Array<{ text?: string }>)
        .map(b => b.text ?? '')
        .join('\n')
      expect(firstForkPromptText).toContain('<forked_conversation_history>')
      expect(firstForkPromptText).toContain('Turn 1: design the cache key')
      expect(firstForkPromptText).not.toContain('Turn 2: switch to a different DB')
      expect(firstForkPromptText).toContain('Try Redis for the cache key instead')

      // Persisted launch info now has the new nativeSessionId and cleared antigravityForkSeedPending.
      const forkLaunchAfterTurn1 = await sessionService.getSessionLaunchInfo(forkSessionId)
      expect(forkLaunchAfterTurn1?.nativeSessionId).toBe('native-session-fresh-2')
      expect(forkLaunchAfterTurn1?.antigravityForkSeedPending).toBeUndefined()

      // Persisted UI transcript contains ONLY the clean user text, never the wrapper.
      const forkMsgsAfterTurn1 = await (await fetch(`${baseUrl}/api/sessions/${forkSessionId}/messages`)).json() as {
        messages: Array<{ id: string; type: string; content: unknown }>
      }
      const serializedAfterTurn1 = JSON.stringify(forkMsgsAfterTurn1.messages)
      expect(serializedAfterTurn1).toContain('Try Redis for the cache key instead')
      expect(serializedAfterTurn1).not.toContain('<forked_conversation_history>')

      // 4. Second turn in the fork must NOT re-inject the fork wrapper.
      const wireCountBeforeForkTurn2 = (await fake.readWire()).length
      const completeBeforeForkTurn2 = fork.received.filter(m => m.type === 'message_complete').length
      fork.ws.send(JSON.stringify({ type: 'user_message', content: 'Add TTL expiry too' }))
      await waitUntil(() => fork.received.filter(m => m.type === 'message_complete').length > completeBeforeForkTurn2)

      const wireAfterForkTurn2 = (await fake.readWire()).slice(wireCountBeforeForkTurn2)
      const secondForkPrompt = wireAfterForkTurn2.find(w => w.method === 'session/prompt')
      const secondForkPromptText = ((secondForkPrompt?.params?.prompt ?? []) as Array<{ text?: string }>)
        .map(b => b.text ?? '')
        .join('\n')
      expect(secondForkPromptText).toBe('Add TTL expiry too')
      expect(secondForkPromptText).not.toContain('<forked_conversation_history>')

      // 5. Restarting the fork process must resume the fork's own nativeSessionId without re-seeding.
      await conversationService.stopSessionAndWait(forkSessionId, 2_000, { requireExit: true })
      const wireCountBeforeForkResume = (await fake.readWire()).length
      const completeBeforeForkResume = fork.received.filter(m => m.type === 'message_complete').length
      fork.ws.send(JSON.stringify({ type: 'user_message', content: 'Resume after restart' }))
      await waitUntil(() => fork.received.filter(m => m.type === 'message_complete').length > completeBeforeForkResume)

      const wireAfterForkResume = (await fake.readWire()).slice(wireCountBeforeForkResume)
      const forkResumeCall = wireAfterForkResume.find(w => w.method === 'session/resume')
      expect(forkResumeCall?.params?.sessionId).toBe('native-session-fresh-2')
      const resumedPrompt = wireAfterForkResume.find(w => w.method === 'session/prompt')
      const resumedPromptText = ((resumedPrompt?.params?.prompt ?? []) as Array<{ text?: string }>)
        .map(b => b.text ?? '')
        .join('\n')
      expect(resumedPromptText).toBe('Resume after restart')

      // 6. Nested fork from a newly appended message in the fork preserves BOTH Turn 1 and the fork's new turn.
      const forkMsgsLatest = await (await fetch(`${baseUrl}/api/sessions/${forkSessionId}/messages`)).json() as {
        messages: Array<{ id: string; type: string; content: unknown }>
      }
      const lastAssistantInFork = [...forkMsgsLatest.messages].reverse().find(m => m.type === 'assistant')
      expect(lastAssistantInFork?.id).toBeTruthy()

      const nestedRes = await fetch(`${baseUrl}/api/sessions/${forkSessionId}/branch`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ targetMessageId: lastAssistantInFork!.id, title: 'Nested Fork' }),
      })
      expect(nestedRes.status).toBe(201)
      const { sessionId: nestedForkId } = await nestedRes.json() as { sessionId: string }

      const nestedMsgs = await (await fetch(`${baseUrl}/api/sessions/${nestedForkId}/messages`)).json() as {
        messages: Array<{ id: string; type: string; content: unknown }>
      }
      const serializedNested = JSON.stringify(nestedMsgs.messages)
      expect(serializedNested).toContain('Turn 1: design the cache key')
      expect(serializedNested).toContain('Try Redis for the cache key instead')
      expect(serializedNested).toContain('Add TTL expiry too')

      // 7. /clear on an unactivated fork clears antigravityForkSeedPending completely.
      const nestedWs = openWs(nestedForkId)
      await waitUntil(() => nestedWs.ws.readyState === WebSocket.OPEN)
      nestedWs.ws.send(JSON.stringify({ type: 'user_message', content: '/clear' }))
      await waitUntil(() => nestedWs.received.some(m => m.type === 'system_notification' && m.subtype === 'session_cleared'))
      const nestedLaunchAfterClear = await sessionService.getSessionLaunchInfo(nestedForkId)
      expect(nestedLaunchAfterClear?.antigravityForkSeedPending).toBeUndefined()
      expect(nestedLaunchAfterClear?.nativeSessionId).toBeUndefined()

      // Original parent session remains untouched with both Turn 1 and Turn 2.
      const parentLaunchAfter = await sessionService.getSessionLaunchInfo(sourceSessionId)
      expect(parentLaunchAfter?.nativeSessionId).toBe('native-session-1')

      source.ws.close()
      fork.ws.close()
      nestedWs.ws.close()
    } finally {
      await conversationService.stopAllSessionsAndWait(2_000)
      server.stop(true)
    }
  }, 25_000)

  test('consumes fork seed when first turn cancels after partial output so the next turn does not double-inject context, and always uses session/new while forkSeedPending is true', async () => {
    // Part A: unit-level check on AntigravityConversation cancel-after-partial-output vs zero-output failure
    const sentPrompts: unknown[][] = []
    let onMessage: ((method: string, params: Record<string, unknown>, id?: number | string) => void) | undefined
    let promptResolvers: Array<(value: Record<string, unknown>) => void> = []
    let failNextPrompt = false
    const fakeAcp = {
      sessionId: 'native-cancel-test',
      modelId: 'gemini-3.8-flash',
      effortLevel: 'high',
      permissionMode: 'default',
      launchedWithBypassPermissions: false,
      supportsImages: true,
      supportsNativeFork: false,
      isOpen: true,
      drained: Promise.resolve(),
      initialAvailableCommands: [],
      set onMessage(fn: typeof onMessage) { onMessage = fn },
      prompt: (blocks: unknown[]) => {
        sentPrompts.push(blocks)
        if (failNextPrompt) {
          failNextPrompt = false
          return Promise.reject(new AntigravityError('ANTIGRAVITY_TURN_FAILED', 'transient error'))
        }
        return new Promise<Record<string, unknown>>((resolve) => {
          promptResolvers.push(resolve)
        })
      },
      cancel: () => true,
      reply: () => true,
      end: () => {},
      close: () => {},
    } as unknown as AntigravityAcp

    let consumedCount = 0
    const conv = new AntigravityConversation(
      fakeAcp,
      () => {},
      async () => {},
      {
        pendingForkSeedContext: '<forked_conversation_history>\n[User]\nPrior context\n</forked_conversation_history>',
        onForkSeedConsumed: () => { consumedCount += 1 },
      },
    )

    // 1) Zero-output failure retains the fork seed for retry.
    failNextPrompt = true
    expect(conv.send([{ type: 'text', text: 'Attempt 1' }], 'u-fail-1')).toBe(true)
    await conv.pendingTurnCompletion
    expect(consumedCount).toBe(0)
    expect(String((sentPrompts[0]?.[0] as { text?: string })?.text ?? '')).toContain('<forked_conversation_history>')

    // 2) Partial output followed by user cancel MUST consume the fork seed.
    expect(conv.send([{ type: 'text', text: 'Attempt 2' }], 'u-cancel-2')).toBe(true)
    await waitUntil(() => sentPrompts.length === 2)
    expect(String((sentPrompts[1]?.[0] as { text?: string })?.text ?? '')).toContain('<forked_conversation_history>')
    onMessage?.('session/update', {
      sessionId: 'native-cancel-test',
      update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Partial answer before stop' } },
    })
    expect(conv.cancel()).toBe(true)
    promptResolvers.shift()?.({ stopReason: 'cancelled' })
    await conv.pendingTurnCompletion
    expect(consumedCount).toBe(1)

    // 3) Next turn after cancel must NOT re-inject the fork seed.
    expect(conv.send([{ type: 'text', text: 'Follow up after stop' }], 'u-next-3')).toBe(true)
    await waitUntil(() => sentPrompts.length === 3)
    const thirdText = String((sentPrompts[2]?.[0] as { text?: string })?.text ?? '')
    expect(thirdText).toBe('Follow up after stop')
    expect(thirdText).not.toContain('<forked_conversation_history>')
    promptResolvers.shift()?.({ stopReason: 'end_turn' })
    await conv.pendingTurnCompletion

    // Part B: even if an unprompted nativeSessionId was previously persisted alongside
    // antigravityForkSeedPending: true, starting the session must call session/new rather than session/resume.
    const fake = await installFakeAgy(sandboxDir, 'fresh')
    process.env.PATH = `${fake.binDir}:/usr/bin:/bin`
    const workDir = join(sandboxDir, 'work-stale-native-seed')
    await mkdir(workDir, { recursive: true })

    const server = startServer(0, '127.0.0.1')
    const baseUrl = `http://127.0.0.1:${server.port}`
    const wsUrl = `ws://127.0.0.1:${server.port}`
    try {
      const createRes = await fetch(`${baseUrl}/api/sessions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          workDir,
          providerId: ANTIGRAVITY_PROVIDER_ID,
          modelId: 'gemini-3.8-flash',
        }),
      })
      const { sessionId } = await createRes.json() as { sessionId: string }
      const launch = await sessionService.getSessionLaunchInfo(sessionId)
      await sessionService.appendSessionMetadata(sessionId, {
        workDir,
        runtimeProviderId: ANTIGRAVITY_PROVIDER_ID,
        runtimeModelId: 'gemini-3.8-flash',
        nativeSessionId: 'stale-empty-native-id',
        antigravityForkSeedPending: true,
      })
      // Append a copied historical message so fork context exists.
      await writeFile(
        launch!.filePath,
        `${await readFile(launch!.filePath, 'utf8')}${JSON.stringify({
          type: 'user',
          uuid: crypto.randomUUID(),
          parentUuid: null,
          sessionId,
          timestamp: new Date().toISOString(),
          message: { role: 'user', content: 'Copied checkpoint turn' },
        })}\n`,
        'utf8',
      )

      const ws = new WebSocket(`${wsUrl}/ws/${sessionId}`)
      const received: ServerMessage[] = []
      ws.onmessage = event => { received.push(JSON.parse(String(event.data)) as ServerMessage) }
      await waitUntil(() => ws.readyState === WebSocket.OPEN)
      ws.send(JSON.stringify({ type: 'user_message', content: 'Continue from stale pending fork' }))
      await waitUntil(() => received.some(m => m.type === 'message_complete'))

      const wire = await fake.readWire()
      expect(wire.some(w => w.method === 'session/resume')).toBe(false)
      expect(wire.some(w => w.method === 'session/new')).toBe(true)
      const prompt = wire.find(w => w.method === 'session/prompt')
      const promptText = ((prompt?.params?.prompt ?? []) as Array<{ text?: string }>).map(b => b.text ?? '').join('\n')
      expect(promptText).toContain('Copied checkpoint turn')
      expect(promptText).toContain('Continue from stale pending fork')

      ws.close()
    } finally {
      await conversationService.stopAllSessionsAndWait(2_000)
      server.stop(true)
    }
  }, 20_000)

  test('v1.5.18 end-to-end WS: update_steps & ACP plan -> TodoWrite, subagent <childId>:interaction_ question, scoped allowAlwaysLabel, and subagent usage/baseline protection', async () => {
    const fake = await installFakeAgy(sandboxDir, 'v1518')
    process.env.PATH = `${fake.binDir}:/usr/bin:/bin`
    const workDir = join(sandboxDir, 'ws-v1518-features')
    await mkdir(workDir, { recursive: true })
    const server = startServer(0, '127.0.0.1')
    const baseUrl = `http://127.0.0.1:${server.port}`
    const wsBaseUrl = `ws://127.0.0.1:${server.port}`

    try {
      const createRes = await fetch(`${baseUrl}/api/sessions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          workDir,
          providerId: ANTIGRAVITY_PROVIDER_ID,
          modelId: 'gemini-4-neon',
          effortLevel: 'high',
          permissionMode: 'default',
        }),
      })
      expect(createRes.status).toBe(201)
      const { sessionId } = await createRes.json() as { sessionId: string }

      const received: ServerMessage[] = []
      const ws = new WebSocket(`${wsBaseUrl}/ws/${sessionId}`)
      await new Promise<void>((resolve, reject) => {
        ws.onopen = () => resolve()
        ws.onerror = () => reject(new Error('WS failed to connect'))
      })
      ws.onmessage = (event) => {
        received.push(JSON.parse(String(event.data)) as ServerMessage)
      }
      const send = (msg: ClientMessage) => ws.send(JSON.stringify(msg))

      // Turn 1: Subagent aggregated usage must NOT inflate tok/s or poison /context baseline
      send({ type: 'user_message', content: 'Run worker [subagent-usage]' })
      await waitUntil(() => received.some(m => m.type === 'message_complete'))
      const turn1Complete = received.find(m => m.type === 'message_complete') as {
        usage?: { output_tokens?: number }
        timing?: { duration_api_ms?: number; decode_ms?: number }
      }
      expect(turn1Complete.usage?.output_tokens).toBe(1200)
      // Subagent took ~90ms; effective duration_api_ms & decode_ms must include subagentDurationMs instead of near-zero parent-only duration
      expect(turn1Complete.timing?.duration_api_ms ?? 0).toBeGreaterThanOrEqual(70)
      expect(turn1Complete.timing?.decode_ms ?? 0).toBeGreaterThanOrEqual(70)

      // Context snapshot baseline should come from parent usage_update (18000), NOT multi-agent summed 320000
      const ctxRes = await fetch(`${baseUrl}/api/sessions/${encodeURIComponent(sessionId)}/inspection?contextOnly=1&summaryOnly=1`)
      expect(ctxRes.status).toBe(200)
      const ctxBody = await ctxRes.json() as { context?: { totalTokens: number; maxTokens: number; categories: Array<{ name: string; tokens: number }> } }
      expect(ctxBody.context?.totalTokens).toBe(18000)
      expect(ctxBody.context?.maxTokens).toBe(200000)
      const sysCat = ctxBody.context?.categories.find(c => c.name === 'System & tools')
      expect(sysCat?.tokens ?? 0).toBeLessThanOrEqual(18000)

      // Turn 2: update_steps tool call -> TodoWrite with normalized todos
      const completeBeforeSteps = received.filter(m => m.type === 'message_complete').length
      send({ type: 'user_message', content: 'Track [update-steps]' })
      await waitUntil(() => received.filter(m => m.type === 'message_complete').length > completeBeforeSteps)
      const stepsToolUse = received.find(
        m => m.type === 'tool_use_complete' && m.toolName === 'TodoWrite' && (m.input as { antigravityToolName?: string })?.antigravityToolName === 'update_steps',
      ) as { input?: { todos?: Array<{ content: string; status: string }> } } | undefined
      expect(stepsToolUse?.input?.todos).toEqual([
        { content: 'Audit ACP adapter', status: 'completed' },
        { content: 'Implement plan projection', status: 'in_progress', activeForm: 'Implement plan projection' },
        { content: 'Optional cleanup (skipped)', status: 'completed' },
        { content: 'Verify failure label (failed)', status: 'pending' },
        { content: 'Run E2E tests', status: 'pending' },
      ])

      // Turn 3: ACP standard `plan` sessionUpdate -> deduplicated TodoWrite
      const completeBeforePlan = received.filter(m => m.type === 'message_complete').length
      send({ type: 'user_message', content: 'Track [acp-plan]' })
      await waitUntil(() => received.filter(m => m.type === 'message_complete').length > completeBeforePlan)
      const planToolUses = received.filter(
        m => m.type === 'tool_use_complete' && m.toolName === 'TodoWrite' && (m.input as { antigravityToolName?: string })?.antigravityToolName === 'plan',
      )
      expect(planToolUses).toHaveLength(1)
      expect((planToolUses[0] as { input?: { todos?: unknown[] } }).input?.todos).toEqual([
        { content: 'Read protocol', status: 'completed' },
        { content: 'Wire live checklist', status: 'in_progress', activeForm: 'Wire live checklist' },
        { content: 'Run verify', status: 'pending' },
      ])

      // Turn 4: Subagent forwarded `<childConvId>:interaction_q2` -> AskUserQuestion with subagentName & answer routing
      const completeBeforeSubQ = received.filter(m => m.type === 'message_complete').length
      send({ type: 'user_message', content: 'Ask [subagent-interaction]' })
      await waitUntil(() => received.some(m => m.type === 'permission_request' && m.toolName === 'AskUserQuestion'))
      const subQPerm = received.find(m => m.type === 'permission_request' && m.toolName === 'AskUserQuestion') as {
        requestId: string
        subagentName?: string
        input: { questions: Array<{ question: string; options: Array<{ label: string }> }> }
      }
      expect(subQPerm.subagentName).toBe('child-co')
      expect(subQPerm.input.questions[0]?.question).toBe('Which environment should the worker target?')
      send({
        type: 'permission_response',
        requestId: subQPerm.requestId,
        allowed: true,
        updatedInput: { answers: { 'Which environment should the worker target?': 'Staging' } },
      })
      await waitUntil(() => received.filter(m => m.type === 'message_complete').length > completeBeforeSubQ)
      const wireAfterSubQ = await fake.readWire()
      const subQReply = wireAfterSubQ.find(w => w.id === 'perm-sub-q2')
      expect(subQReply?.result).toEqual({ outcome: { outcome: 'selected', optionId: 'opt_staging' } })

      // Turn 5: Scoped allow_always option name flows as allowAlwaysLabel (and replays on reconnect)
      const completeBeforeScoped = received.filter(m => m.type === 'message_complete').length
      send({ type: 'user_message', content: 'Edit [scoped-allow-always]' })
      await waitUntil(() => received.some(m => m.type === 'permission_request' && m.toolName === 'Edit'))
      const scopedPerm = received.find(m => m.type === 'permission_request' && m.toolName === 'Edit') as {
        requestId: string
        supportsAllowAlways?: boolean
        allowAlwaysLabel?: string
      }
      expect(scopedPerm.supportsAllowAlways).toBe(true)
      expect(scopedPerm.allowAlwaysLabel).toBe('Always allow edits in /repo/shared')

      // Reconnect a second WS client and verify allowAlwaysLabel is replayed cleanly
      const replayReceived: ServerMessage[] = []
      const ws2 = new WebSocket(`${wsBaseUrl}/ws/${sessionId}`)
      await new Promise<void>((resolve, reject) => {
        ws2.onopen = () => resolve()
        ws2.onerror = () => reject(new Error('WS2 failed to connect'))
      })
      ws2.onmessage = (event) => {
        replayReceived.push(JSON.parse(String(event.data)) as ServerMessage)
      }
      await waitUntil(() => replayReceived.some(m => m.type === 'permission_request' && m.requestId === scopedPerm.requestId))
      const replayedPerm = replayReceived.find(m => m.type === 'permission_request' && m.requestId === scopedPerm.requestId) as {
        allowAlwaysLabel?: string
      }
      expect(replayedPerm.allowAlwaysLabel).toBe('Always allow edits in /repo/shared')
      ws2.close()

      send({
        type: 'permission_response',
        requestId: scopedPerm.requestId,
        allowed: true,
        rule: 'always',
      })
      await waitUntil(() => received.filter(m => m.type === 'message_complete').length > completeBeforeScoped)
      const wireAfterScoped = await fake.readWire()
      const scopedReply = wireAfterScoped.find(w => w.id === 'perm-scoped-1')
      expect(scopedReply?.result).toEqual({ outcome: { outcome: 'selected', optionId: 'allow_always_repo' } })

      ws.close()
    } finally {
      await conversationService.stopAllSessionsAndWait(2_000)
      server.stop(true)
    }
  }, 20_000)

  test('review regressions: mode-only config_option_update preserves deferred switch, failed deferred switch rolls back & notifies reconnected WS, plan IDs stay unique across instances, subagent update_steps stays isolated, and approval wait pauses subagent timer', async () => {
    const fake = await installFakeAgy(sandboxDir, 'v1518')
    process.env.PATH = `${fake.binDir}:/usr/bin:/bin`
    const workDir = join(sandboxDir, 'ws-review-regressions')
    await mkdir(workDir, { recursive: true })
    const server = startServer(0, '127.0.0.1')
    const baseUrl = `http://127.0.0.1:${server.port}`
    const wsBaseUrl = `ws://127.0.0.1:${server.port}`

    try {
      const createRes = await fetch(`${baseUrl}/api/sessions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          workDir,
          providerId: ANTIGRAVITY_PROVIDER_ID,
          modelId: 'gemini-4-neon',
          effortLevel: 'high',
          permissionMode: 'default',
        }),
      })
      expect(createRes.status).toBe(201)
      const { sessionId } = await createRes.json() as { sessionId: string }

      const received: ServerMessage[] = []
      const ws = new WebSocket(`${wsBaseUrl}/ws/${sessionId}`)
      await new Promise<void>((resolve, reject) => {
        ws.onopen = () => resolve()
        ws.onerror = () => reject(new Error('WS failed to connect'))
      })
      ws.onmessage = (event) => {
        received.push(JSON.parse(String(event.data)) as ServerMessage)
      }
      const send = (msg: ClientMessage) => ws.send(JSON.stringify(msg))

      // Boot ACP session
      send({ type: 'user_message', content: 'Boot' })
      await waitUntil(() => received.some(m => m.type === 'message_complete'))

      // Regression 1: Active turn emits mode-only config_option_update while a deferred switch is queued -> must NOT clobber deferred switch
      const completeBeforeModeTurn = received.filter(m => m.type === 'message_complete').length
      const appliedBeforeModeTurn = received.filter(m => m.type === 'runtime_config_applied').length
      send({ type: 'user_message', content: 'Work [slow-turn-mode-update]' })
      await waitUntil(() => conversationService.isAntigravityResponding(sessionId))
      send({
        type: 'set_runtime_config',
        providerId: ANTIGRAVITY_PROVIDER_ID,
        modelId: 'gemini-3.8-flash',
        effortLevel: 'medium',
      })
      await waitUntil(() => received.filter(m => m.type === 'message_complete').length > completeBeforeModeTurn)
      await waitUntil(() => received.filter(m => m.type === 'runtime_config_applied').length > appliedBeforeModeTurn)
      const afterModeApplied = received.filter(m => m.type === 'runtime_config_applied').at(-1) as { modelId?: string; effortLevel?: string }
      expect(afterModeApplied.modelId).toBe('gemini-3.8-flash')
      expect(afterModeApplied.effortLevel).toBe('medium')

      // Regression 2: Deferred switch to an unavailable model fails -> rolls back runtimeOverrides/disk, broadcasts live config, notifies newly connected WS, and retry still errors
      const ws2Received: ServerMessage[] = []
      const ws2 = new WebSocket(`${wsBaseUrl}/ws/${sessionId}`)
      await new Promise<void>((resolve, reject) => {
        ws2.onopen = () => resolve()
        ws2.onerror = () => reject(new Error('WS2 failed to connect'))
      })
      ws2.onmessage = (event) => {
        ws2Received.push(JSON.parse(String(event.data)) as ServerMessage)
      }

      const completeBeforeFailSwitch = received.filter(m => m.type === 'message_complete').length
      const errorsBeforeFailSwitch = ws2Received.filter(m => m.type === 'error').length
      send({ type: 'user_message', content: 'Work [slow-turn]' })
      await waitUntil(() => conversationService.isAntigravityResponding(sessionId))
      send({
        type: 'set_runtime_config',
        providerId: ANTIGRAVITY_PROVIDER_ID,
        modelId: 'nonexistent-model-v1518',
        effortLevel: 'low',
      })
      await waitUntil(() => received.filter(m => m.type === 'message_complete').length > completeBeforeFailSwitch)
      await waitUntil(() => ws2Received.filter(m => m.type === 'error').length > errorsBeforeFailSwitch)
      const rollbackApplied = ws2Received.filter(m => m.type === 'runtime_config_applied').at(-1) as { modelId?: string; effortLevel?: string }
      expect(rollbackApplied.modelId).toBe('gemini-3.8-flash')
      expect(rollbackApplied.effortLevel).toBe('medium')

      // Retrying the same unavailable model must still return an error (not hit stale prevOverride === nextOverride early return)
      const errorsBeforeRetry = received.filter(m => m.type === 'error').length
      send({
        type: 'set_runtime_config',
        providerId: ANTIGRAVITY_PROVIDER_ID,
        modelId: 'nonexistent-model-v1518',
        effortLevel: 'low',
      })
      await waitUntil(() => received.filter(m => m.type === 'error').length > errorsBeforeRetry)
      ws2.close()

      // Regression 4 & dedup: subagent update_steps must NOT project as root TodoWrite, and identical plan after root update_steps is deduplicated
      const completeBeforeSubSteps = received.filter(m => m.type === 'message_complete').length
      const todosBeforeSubSteps = received.filter(m => m.type === 'tool_use_complete' && m.toolName === 'TodoWrite').length
      send({ type: 'user_message', content: 'Check [subagent-steps-and-dup-plan]' })
      await waitUntil(() => received.filter(m => m.type === 'message_complete').length > completeBeforeSubSteps)
      const newTodos = received.filter(m => m.type === 'tool_use_complete' && m.toolName === 'TodoWrite').slice(todosBeforeSubSteps)
      expect(newTodos).toHaveLength(1)
      expect((newTodos[0] as { input?: { todos?: Array<{ content: string }> } }).input?.todos?.map(t => t.content)).toEqual([
        'Shared step A',
        'Shared step B',
      ])
      const subStepsRaw = received.find(m => m.type === 'tool_use_complete' && m.toolUseId === 'child-conv-7777:call_steps_sub') as { toolName?: string } | undefined
      expect(subStepsRaw?.toolName).not.toBe('TodoWrite')

      // Regression 6: Subagent permission wait time (~180ms) must NOT be counted into duration_api_ms / decode_ms
      const completeBeforePermPause = received.filter(m => m.type === 'message_complete').length
      send({ type: 'user_message', content: 'Check [subagent-perm-pause]' })
      await waitUntil(() => received.some(m => m.type === 'permission_request' && m.toolUseId === 'child-conv-8888:call_cmd_1'))
      const pausePerm = received.find(m => m.type === 'permission_request' && m.toolUseId === 'child-conv-8888:call_cmd_1') as { requestId: string }
      await new Promise(resolve => setTimeout(resolve, 180))
      send({ type: 'permission_response', requestId: pausePerm.requestId, allowed: true })
      await waitUntil(() => received.filter(m => m.type === 'message_complete').length > completeBeforePermPause)
      const permPauseComplete = received.filter(m => m.type === 'message_complete').at(-1) as {
        timing?: { duration_ms?: number; duration_api_ms?: number; decode_ms?: number }
      }
      expect(permPauseComplete.timing?.duration_ms ?? 0).toBeGreaterThanOrEqual(180)
      expect(permPauseComplete.timing?.duration_api_ms ?? 0).toBeLessThan(150)

      // Regression 3: ACP plan synthetic tool_use IDs remain globally unique across separate AntigravityConversation instances
      const makeStubAcp = () => {
        let onMessage: ((method: string, params: Record<string, unknown>, id?: string | number) => void) | undefined
        const acpStub = {
          sessionId: 'native-plan-uniq-1',
          modelId: 'gemini-4-neon',
          effortLevel: 'high',
          permissionMode: 'default',
          launchedWithBypassPermissions: false,
          supportsImages: true,
          initialAvailableCommands: [],
          isOpen: true,
          set onMessage(handler: typeof onMessage) { onMessage = handler },
          prompt: async () => {
            onMessage?.('session/update', {
              sessionId: 'native-plan-uniq-1',
              update: { sessionUpdate: 'plan', entries: [{ content: 'Step 1', status: 'in_progress' }] },
            })
            return { stopReason: 'end_turn', usage: { inputTokens: 10, outputTokens: 5 } }
          },
          cancel: () => true,
          reply: () => true,
          end: () => {},
          close: () => {},
          drained: Promise.resolve(),
        }
        return acpStub
      }
      const planIds: string[] = []
      for (let i = 0; i < 2; i++) {
        const emitted: Array<Record<string, unknown>> = []
        const conv = new AntigravityConversation(
          makeStubAcp() as never,
          frame => emitted.push(frame),
          async () => {},
        )
        conv.send([{ type: 'text', text: `plan turn ${i}` }], `u-plan-${i}`)
        await conv.pendingTurnCompletion
        const todoMsg = emitted.find(
          f => f.type === 'assistant' && Array.isArray((f.message as { content?: unknown[] })?.content) &&
            ((f.message as { content: Array<{ name?: string }> }).content[0]?.name === 'TodoWrite'),
        ) as { message?: { content?: Array<{ id?: string }> } } | undefined
        const id = todoMsg?.message?.content?.[0]?.id
        expect(typeof id).toBe('string')
        planIds.push(id!)
      }
      expect(planIds[0]).not.toBe(planIds[1])

      ws.close()
    } finally {
      await conversationService.stopAllSessionsAndWait(2_000)
      server.stop(true)
    }
  }, 20_000)

  test('records per-turn file changes and frozen diffs across multiple Antigravity ACP turns while keeping rewind blocked', async () => {
    const repoDir = join(sandboxDir, `agy-multiturn-repo-${crypto.randomUUID().slice(0, 8)}`)
    await mkdir(repoDir, { recursive: true })
    const runGit = async (args: string[]) => {
      const proc = Bun.spawn(['git', ...args], {
        cwd: repoDir,
        stdin: 'ignore',
        stdout: 'pipe',
        stderr: 'pipe',
        env: {
          ...process.env,
          GIT_AUTHOR_NAME: 'Test Author',
          GIT_AUTHOR_EMAIL: 'test@example.com',
          GIT_COMMITTER_NAME: 'Test Author',
          GIT_COMMITTER_EMAIL: 'test@example.com',
        },
      })
      expect(await proc.exited).toBe(0)
    }
    await runGit(['init', '-b', 'main'])
    await writeFile(join(repoDir, 'app.ts'), 'export const version = 1\n', 'utf8')
    await runGit(['add', 'app.ts'])
    await runGit(['commit', '-m', 'init'])

    const fake = await installFakeAgy(sandboxDir, 'ready')
    process.env.PATH = `${fake.binDir}:/usr/bin:/bin`
    const server = startServer(0, '127.0.0.1')
    const baseUrl = `http://127.0.0.1:${server.port}`
    try {
      const createRes = await fetch(`${baseUrl}/api/sessions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          workDir: repoDir,
          providerId: ANTIGRAVITY_PROVIDER_ID,
          modelId: ANTIGRAVITY_DEFAULT_MODEL,
          effortLevel: 'high',
          permissionMode: 'default',
        }),
      })
      expect(createRes.status).toBe(201)
      const { sessionId } = await createRes.json() as { sessionId: string }

      const ws = new WebSocket(`ws://127.0.0.1:${server.port}/ws/${encodeURIComponent(sessionId)}`)
      const received: Record<string, unknown>[] = []
      await new Promise<void>((resolve, reject) => {
        ws.addEventListener('open', () => resolve())
        ws.addEventListener('error', reject)
      })
      ws.addEventListener('message', (event) => {
        try { received.push(JSON.parse(String(event.data)) as Record<string, unknown>) } catch { /* ignore */ }
      })
      const send = (payload: Record<string, unknown>) => ws.send(JSON.stringify(payload))

      // Turn 1: edit_file (with late diff on tool_call_update) + write_file
      send({ type: 'user_message', content: '[real-file-edits-1]' })
      await waitUntil(() => received.filter(m => m.type === 'message_complete').length >= 1)

      // Turn 2: shell command creates generated.txt
      send({ type: 'user_message', content: '[real-file-edits-2]' })
      await waitUntil(() => received.filter(m => m.type === 'message_complete').length >= 2)

      // Fetch per-turn checkpoints via HTTP API
      const cpRes = await fetch(`${baseUrl}/api/sessions/${encodeURIComponent(sessionId)}/turn-checkpoints`)
      expect(cpRes.status).toBe(200)
      const { checkpoints } = await cpRes.json() as {
        checkpoints: Array<{
          target: { targetUserMessageId: string; userMessageIndex: number }
          code: { available: boolean; filesChanged: string[]; insertions: number; deletions: number }
          restoreAvailable: boolean
        }>
      }
      expect(checkpoints).toHaveLength(2)
      expect(checkpoints[0]!.restoreAvailable).toBe(false)
      expect(checkpoints[0]!.code.available).toBe(true)
      expect(checkpoints[0]!.code.filesChanged.sort()).toEqual([
        join(repoDir, 'app.ts'),
        join(repoDir, 'helper.ts'),
      ].sort())
      expect(checkpoints[0]!.code.insertions).toBe(3)
      expect(checkpoints[0]!.code.deletions).toBe(1)

      expect(checkpoints[1]!.restoreAvailable).toBe(false)
      expect(checkpoints[1]!.code.available).toBe(true)
      expect(checkpoints[1]!.code.filesChanged).toEqual([join(repoDir, 'generated.txt')])
      expect(checkpoints[1]!.code.insertions).toBe(1)
      expect(checkpoints[1]!.code.deletions).toBe(0)

      // Verify frozen per-turn diff endpoint for Turn 1 app.ts and Turn 2 generated.txt
      const turn1DiffRes = await fetch(
        `${baseUrl}/api/sessions/${encodeURIComponent(sessionId)}/turn-checkpoints/diff?frozen=true&targetUserMessageId=${encodeURIComponent(checkpoints[0]!.target.targetUserMessageId)}&path=app.ts`,
      )
      expect(turn1DiffRes.status).toBe(200)
      const turn1Diff = await turn1DiffRes.json() as { state: string; diff?: string }
      expect(turn1Diff.state).toBe('ok')
      expect(turn1Diff.diff).toContain('-export const version = 1')
      expect(turn1Diff.diff).toContain('+export const version = 2')
      expect(turn1Diff.diff).toContain('+export const ready = true')

      const turn2DiffRes = await fetch(
        `${baseUrl}/api/sessions/${encodeURIComponent(sessionId)}/turn-checkpoints/diff?frozen=true&targetUserMessageId=${encodeURIComponent(checkpoints[1]!.target.targetUserMessageId)}&path=generated.txt`,
      )
      expect(turn2DiffRes.status).toBe(200)
      const turn2Diff = await turn2DiffRes.json() as { state: string; diff?: string }
      expect(turn2Diff.state).toBe('ok')
      expect(turn2Diff.diff).toContain('+generated by shell')

      // Verify session usage snapshot tracks accumulated line changes
      const inspRes = await fetch(`${baseUrl}/api/sessions/${encodeURIComponent(sessionId)}/inspection?summaryOnly=1`)
      expect(inspRes.status).toBe(200)
      const inspBody = await inspRes.json() as { usage?: { totalLinesAdded?: number; totalLinesRemoved?: number } }
      expect(inspBody.usage?.totalLinesAdded).toBe(4)
      expect(inspBody.usage?.totalLinesRemoved).toBe(1)

      // Verify rewind endpoint remains blocked with 409 for Antigravity
      const rewindRes = await fetch(`${baseUrl}/api/sessions/${encodeURIComponent(sessionId)}/rewind`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ targetUserMessageId: checkpoints[0]!.target.targetUserMessageId }),
      })
      expect(rewindRes.status).toBe(409)

      ws.close()
      expect((await fake.readWire()).some(w => w.method === 'session/prompt')).toBe(true)
    } finally {
      await conversationService.stopAllSessionsAndWait(2_000)
      server.stop(true)
    }
  }, 20_000)

  test('cross-feature: switching a pending Antigravity fork to Orchestrator before first turn preserves fork seed and drops stale effortLevel', async () => {
    const fake = await installFakeAgy(sandboxDir, 'v1518')
    process.env.PATH = `${fake.binDir}:/usr/bin:/bin`
    const workDir = join(sandboxDir, 'ws-fork-orchestrator')
    await mkdir(workDir, { recursive: true })
    const server = startServer(0, '127.0.0.1')
    const baseUrl = `http://127.0.0.1:${server.port}`
    const wsBaseUrl = `ws://127.0.0.1:${server.port}`

    try {
      const createRes = await fetch(`${baseUrl}/api/sessions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          workDir,
          providerId: ANTIGRAVITY_PROVIDER_ID,
          modelId: 'gemini-4-neon',
          effortLevel: 'high',
          permissionMode: 'default',
        }),
      })
      expect(createRes.status).toBe(201)
      const { sessionId: sourceId } = await createRes.json() as { sessionId: string }

      const sourceWs = new WebSocket(`${wsBaseUrl}/ws/${sourceId}`)
      const sourceReceived: ServerMessage[] = []
      await new Promise<void>((resolve, reject) => {
        sourceWs.onopen = () => resolve()
        sourceWs.onerror = () => reject(new Error('Source WS failed'))
      })
      sourceWs.onmessage = (e) => sourceReceived.push(JSON.parse(String(e.data)) as ServerMessage)
      sourceWs.send(JSON.stringify({ type: 'user_message', content: 'Remember secret token ORCH-FORK-42' }))
      await waitUntil(() => sourceReceived.some(m => m.type === 'message_complete'))
      sourceWs.close()

      const msgsRes = await fetch(`${baseUrl}/api/sessions/${encodeURIComponent(sourceId)}/messages`)
      expect(msgsRes.status).toBe(200)
      const msgsBody = await msgsRes.json() as { messages: Array<{ id?: string; type?: string }> }
      const turn1Assistant = msgsBody.messages.find(m => m.type === 'assistant' && typeof m.id === 'string')
      expect(turn1Assistant?.id).toBeDefined()

      const forkRes = await fetch(`${baseUrl}/api/sessions/${encodeURIComponent(sourceId)}/branch`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ targetMessageId: turn1Assistant!.id }),
      })
      expect(forkRes.status).toBe(201)
      const { sessionId: forkId } = await forkRes.json() as { sessionId: string }

      const forkWs = new WebSocket(`${wsBaseUrl}/ws/${forkId}`)
      const forkReceived: ServerMessage[] = []
      await new Promise<void>((resolve, reject) => {
        forkWs.onopen = () => resolve()
        forkWs.onerror = () => reject(new Error('Fork WS failed'))
      })
      forkWs.onmessage = (e) => forkReceived.push(JSON.parse(String(e.data)) as ServerMessage)

      // Switch to Orchestrator before first turn while fork seed is still pending
      forkWs.send(JSON.stringify({
        type: 'set_runtime_config',
        providerId: ANTIGRAVITY_PROVIDER_ID,
        modelId: 'gemini-pro-orchestrator-neon',
        effortLevel: 'high',
      }))
      await waitUntil(() => forkReceived.some(m => m.type === 'runtime_config_applied'))
      const launchBeforeSend = await sessionService.getSessionLaunchInfo(forkId)
      expect(launchBeforeSend?.antigravityForkSeedPending).toBe(true)

      forkWs.send(JSON.stringify({ type: 'user_message', content: 'Continue on Orchestrator' }))
      await waitUntil(() => forkReceived.some(m => m.type === 'message_complete'))
      expect(forkReceived.filter(m => m.type === 'error')).toHaveLength(0)

      const launchAfterSend = await sessionService.getSessionLaunchInfo(forkId)
      expect(launchAfterSend?.antigravityForkSeedPending).toBeUndefined()
      expect(launchAfterSend?.runtimeModelId).toBe('gemini-pro-orchestrator-neon')
      expect(launchAfterSend?.effortLevel).toBeUndefined()

      const wire = await fake.readWire()
      const prompts = wire.filter(w => w.method === 'session/prompt')
      const forkPromptText = ((prompts.at(-1)?.params?.prompt ?? []) as Array<{ text?: string }>).map(b => b.text ?? '').join('\n')
      expect(forkPromptText).toContain('ORCH-FORK-42')
      expect(forkPromptText).toContain('Continue on Orchestrator')

      forkWs.close()
    } finally {
      await conversationService.stopAllSessionsAndWait(2_000)
      server.stop(true)
    }
  }, 20_000)

  test('bridges async invoke_subagent lifecycle, flushes idle interim text with accurate subagent duration, and preserves detached tool_call turns', async () => {
    const appDataDir = join(sandboxDir, 'agy-subagent-lifecycle-appdata')
    const parentSessionId = 'native-subagent-life-1'
    const childId = 'child-reviewer-life-1'
    const parentSubagentsDir = join(appDataDir, 'brain', parentSessionId, '.system_generated', 'subagents')
    const childLogsDir = join(appDataDir, 'brain', childId, '.system_generated', 'logs')
    await mkdir(parentSubagentsDir, { recursive: true })
    await mkdir(childLogsDir, { recursive: true })

    await writeFile(
      join(parentSubagentsDir, `${childId}.json`),
      JSON.stringify({
        conversationId: childId,
        subagentDescriptor: { typeName: 'research', role: 'Independent Code Reviewer' },
        state: 'SUBAGENT_STATE_ALIVE',
        spawnStepIndex: 10,
        workspaceUris: ['file:///tmp/fake'],
      }),
      'utf8',
    )

    const childTranscriptPath = join(childLogsDir, 'transcript.jsonl')
    await writeFile(
      childTranscriptPath,
      [
        JSON.stringify({ step_index: 0, type: 'SYSTEM_MESSAGE', status: 'DONE', created_at: '2026-11-28T07:48:03Z', content: 'Review diff' }),
        JSON.stringify({
          step_index: 1,
          type: 'PLANNER_RESPONSE',
          status: 'DONE',
          created_at: '2026-11-28T07:48:04Z',
          model: 'gemini-3.5-pro-high',
          input_tokens: 1000,
          output_tokens: 100,
          tool_calls: [{ id: 'c1', name: 'read_file', args: { Path: '"/tmp/a.ts"' } }],
        }),
        JSON.stringify({ step_index: 2, type: 'GENERIC', status: 'DONE', created_at: '2026-11-28T07:48:05Z', content: 'Showing lines 1-20' }),
      ].join('\n') + '\n',
      'utf8',
    )

    let onMessage: ((method: string, params: Record<string, unknown>, id?: string | number) => void) | undefined
    let resolvePrompt: ((result: Record<string, unknown>) => void) | undefined
    const acpStub = {
      sessionId: parentSessionId,
      modelId: 'gemini-3.5-pro-high',
      effortLevel: 'high',
      permissionMode: 'default',
      launchedWithBypassPermissions: false,
      supportsImages: true,
      initialAvailableCommands: [],
      isOpen: true,
      drained: new Promise<void>(() => {}),
      set onMessage(handler: typeof onMessage) { onMessage = handler },
      get onMessage() { return onMessage },
      prompt: () => new Promise<Record<string, unknown>>(resolve => { resolvePrompt = resolve }),
      cancel: () => true,
      reply: () => true,
      end: () => {},
      close: () => {},
      syncConfigOptionsFromResponse: () => {},
    } as unknown as AntigravityAcp

    const emittedCli: Array<Record<string, unknown>> = []
    const emittedWs: ServerMessage[] = []
    const persisted: Array<Record<string, unknown>> = []
    const wsSessionId = 'ws-subagent-life-1'
    const conv = new AntigravityConversation(
      acpStub,
      (msg) => {
        emittedCli.push(msg)
        emittedWs.push(...translateCliMessage(msg, wsSessionId))
      },
      async (entries) => { persisted.push(...entries) },
      {
        antigravityAppDataDir: appDataDir,
        subagentPollIntervalMs: 30,
        subagentWaitFlushMs: 80,
      },
    )

    // Bad Case 1: invoke_subagent async launch + idle interim text flush + live progress + completion
    expect(conv.send([{ type: 'text', text: '/ajiang-review' }], 'u-life-1')).toBe(true)
    await new Promise(resolve => setTimeout(resolve, 10))
    onMessage?.('session/update', {
      sessionId: parentSessionId,
      update: {
        sessionUpdate: 'tool_call',
        toolCallId: 'call_review_sub_1',
        name: 'invoke_subagent',
        title: 'Run invoke_subagent',
        status: 'in_progress',
        rawInput: { TypeName: 'research', Role: 'Independent Code Reviewer', Prompt: 'Review diff' },
      },
    })
    onMessage?.('session/update', {
      sessionId: parentSessionId,
      update: {
        sessionUpdate: 'tool_call_update',
        toolCallId: 'call_review_sub_1',
        status: 'completed',
        content: [{ type: 'text', text: `Created the following subagent:\n{"conversationId":"${childId}"}` }],
      },
    })

    // 1. tool_result marks async launch and immediately emits task_started
    const launchResult = emittedWs.find(m => m.type === 'tool_result' && m.toolUseId === 'call_review_sub_1') as Extract<ServerMessage, { type: 'tool_result' }> | undefined
    expect(String(launchResult?.content)).toContain('Async agent launched successfully.')
    expect(String(launchResult?.content)).toContain(`agentId: ${childId}`)
    expect(emittedWs.some(m => m.type === 'system_notification' && m.subtype === 'task_started' && (m.data as Record<string, unknown>)?.tool_use_id === 'call_review_sub_1')).toBe(true)

    // 2. Parent sends interim waiting message and goes silent -> poller detects task_progress and flushes chunk with flushStream
    onMessage?.('session/update', {
      sessionId: parentSessionId,
      update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: '已交给独立审查 Agent，等待返回。' } },
    })

    await waitUntil(() => emittedWs.some(m => m.type === 'system_notification' && m.subtype === 'task_progress'))
    await waitUntil(() => emittedWs.some(m => m.type === 'status' && m.flushStream === true))
    expect(persisted.some(e => JSON.stringify(e).includes('已交给独立审查 Agent，等待返回。'))).toBe(true)

    // Let subagent wait accumulate before completing on disk
    await new Promise(resolve => setTimeout(resolve, 120))
    await writeFile(
      childTranscriptPath,
      [
        JSON.stringify({ step_index: 0, type: 'SYSTEM_MESSAGE', status: 'DONE', created_at: '2026-11-28T07:48:03Z', content: 'Review diff' }),
        JSON.stringify({
          step_index: 1,
          type: 'PLANNER_RESPONSE',
          status: 'DONE',
          created_at: '2026-11-28T07:48:04Z',
          model: 'gemini-3.5-pro-high',
          input_tokens: 1000,
          output_tokens: 100,
          tool_calls: [{ id: 'c1', name: 'read_file', args: { Path: '"/tmp/a.ts"' } }],
        }),
        JSON.stringify({ step_index: 2, type: 'GENERIC', status: 'DONE', created_at: '2026-11-28T07:48:05Z', content: 'Showing lines 1-20' }),
        JSON.stringify({
          step_index: 3,
          type: 'PLANNER_RESPONSE',
          status: 'DONE',
          created_at: '2026-11-28T07:55:12Z',
          model: 'gemini-3.5-pro-high',
          input_tokens: 2000,
          output_tokens: 400,
          tool_calls: [{ id: 'c2', name: 'send_message', args: { Message: '"Found 1 real issue"', Recipient: `"${parentSessionId}"` } }],
        }),
        JSON.stringify({ step_index: 4, type: 'GENERIC', status: 'DONE', created_at: '2026-11-28T07:56:52Z', content: `Message sent to "${parentSessionId}".` }),
      ].join('\n') + '\n',
      'utf8',
    )

    await waitUntil(() => emittedWs.some(m => m.type === 'system_notification' && m.subtype === 'task_notification'))
    const taskNotif = emittedWs.find(m => m.type === 'system_notification' && m.subtype === 'task_notification') as Extract<ServerMessage, { type: 'system_notification' }>
    const taskNotifData = taskNotif.data as Record<string, unknown>
    expect(taskNotifData?.status).toBe('completed')
    expect(taskNotifData?.result).toBe('Found 1 real issue')
    expect(taskNotifData?.task_id).toBe(childId)
    expect(typeof taskNotifData?.uuid).toBe('string')
    // Task notifications are persisted by ws/handler.ts (persistCliTaskNotification), not double-appended here
    expect(persisted.some(e => e.type === 'cc-haha-task-notification')).toBe(false)

    // Parent wakes up, reads a file, outputs summary, and resolves prompt with aggregated subagent usage
    onMessage?.('session/update', {
      sessionId: parentSessionId,
      update: { sessionUpdate: 'tool_call', toolCallId: 'call_parent_verify', name: 'read_file', title: 'Read a.ts', status: 'in_progress', rawInput: { Path: '/tmp/a.ts' } },
    })
    onMessage?.('session/update', {
      sessionId: parentSessionId,
      update: { sessionUpdate: 'tool_call_update', toolCallId: 'call_parent_verify', status: 'completed', content: [{ type: 'text', text: 'ok' }] },
    })
    onMessage?.('session/update', {
      sessionId: parentSessionId,
      update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: '核实完成，共 1 个问题。' } },
    })
    resolvePrompt?.({ stopReason: 'end_turn', usage: { inputTokens: 8000, outputTokens: 1500 } })
    await conv.pendingTurnCompletion

    const turn1Result = emittedCli.find(m => m.type === 'result') as { duration_api_ms?: number; decode_ms?: number }
    // Both duration_api_ms and decode_ms must include the silent background subagent wait (~120ms+)
    expect(turn1Result.duration_api_ms ?? 0).toBeGreaterThanOrEqual(100)
    expect(turn1Result.decode_ms ?? 0).toBeGreaterThanOrEqual(100)

    // Bad Case 2: Detached wakeup starting with tool_call must NOT drop tool_use_complete or prematurely close before summary + usage_update
    const wsBeforeDetached = emittedWs.length
    onMessage?.('session/update', {
      sessionId: parentSessionId,
      update: { sessionUpdate: 'tool_call', toolCallId: 'call_detached_read', name: 'read_file', title: 'Read b.ts', status: 'in_progress', rawInput: { Path: '/tmp/b.ts' } },
    })
    onMessage?.('session/update', {
      sessionId: parentSessionId,
      update: { sessionUpdate: 'tool_call_update', toolCallId: 'call_detached_read', status: 'completed', content: [{ type: 'text', text: 'b contents' }] },
    })
    await new Promise(resolve => setTimeout(resolve, 40))

    const wsAfterDetachedRead = emittedWs.slice(wsBeforeDetached)
    expect(wsAfterDetachedRead.some(m => m.type === 'tool_use_complete' && m.toolUseId === 'call_detached_read')).toBe(true)
    expect(wsAfterDetachedRead.some(m => m.type === 'tool_result' && m.toolUseId === 'call_detached_read')).toBe(true)
    expect(wsAfterDetachedRead.some(m => m.type === 'message_complete')).toBe(false)
    expect(conv.isResponding).toBe(true)

    onMessage?.('session/update', {
      sessionId: parentSessionId,
      update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: '脱离唤醒核实结论。' } },
    })
    onMessage?.('session/update', {
      sessionId: parentSessionId,
      update: { sessionUpdate: 'usage_update', used: 12000, size: 200000 },
    })
    await conv.pendingTurnCompletion

    const wsAfterDetachedAll = emittedWs.slice(wsBeforeDetached)
    expect(wsAfterDetachedAll.filter(m => m.type === 'message_complete')).toHaveLength(1)
    expect(wsAfterDetachedAll.some(m => m.type === 'content_delta' && m.text === '脱离唤醒核实结论。')).toBe(true)

    // Review regressions: late childId keeps task_id immutable AND recoverable mid-run GENERIC ERROR does not fail an ALIVE subagent
    const lateChildId = 'child-late-recover-2'
    const lateChildLogsDir = join(appDataDir, 'brain', lateChildId, '.system_generated', 'logs')
    await mkdir(lateChildLogsDir, { recursive: true })
    const lateChildTranscriptPath = join(lateChildLogsDir, 'transcript.jsonl')
    const emittedBeforeLate = emittedWs.length

    expect(conv.send([{ type: 'text', text: 'Run second review' }], 'u-life-2')).toBe(true)
    await new Promise(resolve => setTimeout(resolve, 10))
    onMessage?.('session/update', {
      sessionId: parentSessionId,
      update: {
        sessionUpdate: 'tool_call',
        toolCallId: 'call_late_sub_2',
        name: 'invoke_subagent',
        title: 'Run invoke_subagent',
        status: 'in_progress',
        rawInput: { TypeName: 'research', Role: 'Recovery Reviewer', Prompt: 'Check recovery' },
      },
    })
    // Completes before registry file exists -> task_id falls back to toolUseId ('call_late_sub_2')
    onMessage?.('session/update', {
      sessionId: parentSessionId,
      update: {
        sessionUpdate: 'tool_call_update',
        toolCallId: 'call_late_sub_2',
        status: 'completed',
        content: [],
      },
    })

    // Registry and mid-run transcript with a recoverable GENERIC ERROR appear after launch
    await writeFile(
      join(parentSubagentsDir, `${lateChildId}.json`),
      JSON.stringify({
        conversationId: lateChildId,
        subagentDescriptor: { typeName: 'research', role: 'Recovery Reviewer' },
        state: 'SUBAGENT_STATE_ALIVE',
        spawnStepIndex: 20,
        workspaceUris: ['file:///tmp/fake'],
      }),
      'utf8',
    )
    await writeFile(
      lateChildTranscriptPath,
      [
        JSON.stringify({ step_index: 0, type: 'SYSTEM_MESSAGE', status: 'DONE', created_at: '2026-11-28T08:00:00Z', content: 'Check recovery' }),
        JSON.stringify({
          step_index: 1,
          type: 'PLANNER_RESPONSE',
          status: 'DONE',
          created_at: '2026-11-28T08:00:01Z',
          tool_calls: [{ id: 'rc1', name: 'run_command', args: { CommandLine: '"rg missing"' } }],
        }),
        JSON.stringify({ step_index: 2, type: 'GENERIC', status: 'ERROR', created_at: '2026-11-28T08:00:02Z', content: 'Command exited with code 1.' }),
      ].join('\n') + '\n',
      'utf8',
    )

    await waitUntil(() => emittedWs.slice(emittedBeforeLate).some(m => m.type === 'system_notification' && m.subtype === 'task_progress'))
    // Must NOT have failed on the recoverable GENERIC ERROR while SUBAGENT_STATE_ALIVE
    expect(emittedWs.slice(emittedBeforeLate).some(m => m.type === 'system_notification' && m.subtype === 'task_notification')).toBe(false)

    // Subagent recovers and finishes via send_message
    await writeFile(
      lateChildTranscriptPath,
      [
        JSON.stringify({ step_index: 0, type: 'SYSTEM_MESSAGE', status: 'DONE', created_at: '2026-11-28T08:00:00Z', content: 'Check recovery' }),
        JSON.stringify({
          step_index: 1,
          type: 'PLANNER_RESPONSE',
          status: 'DONE',
          created_at: '2026-11-28T08:00:01Z',
          tool_calls: [{ id: 'rc1', name: 'run_command', args: { CommandLine: '"rg missing"' } }],
        }),
        JSON.stringify({ step_index: 2, type: 'GENERIC', status: 'ERROR', created_at: '2026-11-28T08:00:02Z', content: 'Command exited with code 1.' }),
        JSON.stringify({
          step_index: 3,
          type: 'PLANNER_RESPONSE',
          status: 'DONE',
          created_at: '2026-11-28T08:00:03Z',
          tool_calls: [{ id: 'sm2', name: 'send_message', args: { Message: '"Recovered cleanly"', Recipient: `"${parentSessionId}"` } }],
        }),
        JSON.stringify({ step_index: 4, type: 'GENERIC', status: 'DONE', created_at: '2026-11-28T08:00:04Z', content: `Message sent to "${parentSessionId}".` }),
      ].join('\n') + '\n',
      'utf8',
    )

    await waitUntil(() => emittedWs.slice(emittedBeforeLate).some(m => m.type === 'system_notification' && m.subtype === 'task_notification'))
    const lateEvents = emittedWs.slice(emittedBeforeLate)
    const lateStarted = lateEvents.find(m => m.type === 'system_notification' && m.subtype === 'task_started') as Extract<ServerMessage, { type: 'system_notification' }>
    const lateProgress = lateEvents.find(m => m.type === 'system_notification' && m.subtype === 'task_progress') as Extract<ServerMessage, { type: 'system_notification' }>
    const lateDone = lateEvents.find(m => m.type === 'system_notification' && m.subtype === 'task_notification') as Extract<ServerMessage, { type: 'system_notification' }>
    // Immutable task_id across all lifecycle events prevents activeBackgroundTaskIds leaks on reconnect
    expect((lateStarted.data as Record<string, unknown>)?.task_id).toBe('call_late_sub_2')
    expect((lateProgress.data as Record<string, unknown>)?.task_id).toBe('call_late_sub_2')
    expect((lateDone.data as Record<string, unknown>)?.task_id).toBe('call_late_sub_2')
    expect((lateDone.data as Record<string, unknown>)?.status).toBe('completed')
    expect((lateDone.data as Record<string, unknown>)?.result).toBe('Recovered cleanly')

    resolvePrompt?.({ stopReason: 'end_turn', usage: { inputTokens: 100, outputTokens: 20 } })
    await conv.pendingTurnCompletion
  })

  test('persists incrementally without HoL blocking, preserves stable UUIDs across idle chunk checkpoints and sparse Edit enrichment, and reuses O(1) append target in sessionService', async () => {
    const workDir = join(sandboxDir, 'work-inc-o1')
    await mkdir(workDir, { recursive: true })
    const { sessionId } = await sessionService.createSession(workDir)
    await sessionService.appendSessionMetadata(sessionId, {
      workDir,
      runtimeProviderId: ANTIGRAVITY_PROVIDER_ID,
      runtimeModelId: 'gemini-4-neon',
      nativeSessionId: 'native-incremental-1',
    })

    let onMessage: ((method: string, params: Record<string, unknown>, id?: number | string) => void) | undefined
    let resolvePrompt: ((value: Record<string, unknown>) => void) | undefined
    const emitted: Array<Record<string, unknown>> = []
    const appended: Array<Record<string, unknown>> = []
    let launchInfoLookups = 0
    const origGetLaunchInfo = sessionService.getSessionLaunchInfo.bind(sessionService)
    sessionService.getSessionLaunchInfo = async (id: string) => {
      if (id === sessionId) launchInfoLookups += 1
      return origGetLaunchInfo(id)
    }

    const fakeAcp = {
      sessionId: 'native-incremental-1',
      modelId: 'gemini-4-neon',
      supportsImages: true,
      isOpen: true,
      initialAvailableCommands: [],
      launchedWithBypassPermissions: false,
      permissionMode: 'bypassPermissions' as const,
      drained: Promise.resolve(),
      set onMessage(fn: ((method: string, params: Record<string, unknown>, id?: number | string) => void) | undefined) {
        onMessage = fn
      },
      get onMessage() {
        return onMessage
      },
      prompt() {
        return new Promise<Record<string, unknown>>(resolve => {
          resolvePrompt = resolve
        })
      },
      reply: () => true,
      cancel: () => true,
      end: () => {},
      close: () => {},
    }

    try {
      const conv = new AntigravityConversation(
        fakeAcp as unknown as ConstructorParameters<typeof AntigravityConversation>[0],
        msg => emitted.push(msg),
        async entries => {
          appended.push(...entries)
          await sessionService.appendAntigravityMessages(sessionId, 'native-incremental-1', entries, () => true)
        },
        { incrementalFlushMs: 25, chunkIdleFlushMs: 45 },
      )

      expect(conv.send([{ type: 'text', text: 'Long running task' }], 'u-inc-1')).toBe(true)
      await waitUntil(() => resolvePrompt !== undefined)

      // 1. Thinking + Read tool call & result flush mid-turn via batched timer
      onMessage?.('session/update', {
        sessionId: 'native-incremental-1',
        update: { sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: 'Inspecting files first.' } },
      })
      onMessage?.('session/update', {
        sessionId: 'native-incremental-1',
        update: {
          sessionUpdate: 'tool_call',
          toolCallId: 'call_read_1',
          name: 'read_file',
          status: 'in_progress',
          title: 'Read README.md',
          rawInput: { Path: '/repo/README.md' },
        },
      })
      onMessage?.('session/update', {
        sessionId: 'native-incremental-1',
        update: {
          sessionUpdate: 'tool_call_update',
          toolCallId: 'call_read_1',
          status: 'completed',
          content: [{ type: 'content', content: { type: 'text', text: '# Hello' } }],
        },
      })

      await waitUntil(() => appended.some(e =>
        e.type === 'user' &&
        Array.isArray((e.message as { content?: unknown[] })?.content) &&
        (e.message as { content: Array<Record<string, unknown>> }).content[0]?.tool_use_id === 'call_read_1',
      ))
      expect(conv.isResponding).toBe(true)

      // 2. Sparse Edit must NOT head-of-line block subsequent steps from flushing mid-turn,
      //    and when it later completes it enriches under the SAME UUID.
      onMessage?.('session/update', {
        sessionId: 'native-incremental-1',
        update: {
          sessionUpdate: 'tool_call',
          toolCallId: 'call_sparse_edit',
          name: 'edit_file',
          kind: 'edit',
          status: 'in_progress',
          title: 'Edit app.ts',
        },
      })
      onMessage?.('session/update', {
        sessionId: 'native-incremental-1',
        update: {
          sessionUpdate: 'tool_call',
          toolCallId: 'call_after_sparse',
          name: 'read_file',
          status: 'completed',
          title: 'Read package.json',
          rawInput: { Path: '/repo/package.json' },
          content: [{ type: 'content', content: { type: 'text', text: '{}' } }],
        },
      })

      // Both the sparse Edit tool_use AND the following Read tool_result flush before sparse Edit completes
      await waitUntil(() => appended.some(e =>
        e.type === 'user' &&
        Array.isArray((e.message as { content?: unknown[] })?.content) &&
        (e.message as { content: Array<Record<string, unknown>> }).content[0]?.tool_use_id === 'call_after_sparse',
      ))
      const initialSparseEdit = appended.find(e =>
        e.type === 'assistant' &&
        (e.message as { content: Array<Record<string, unknown>> }).content[0]?.id === 'call_sparse_edit',
      )
      expect(initialSparseEdit).toBeDefined()

      // Stream a text chunk right before sparse Edit completes to verify flushChunk
      // runs BEFORE the enriched tool_use (preventing duplicate text broadcast in ws/handler.ts).
      onMessage?.('session/update', {
        sessionId: 'native-incremental-1',
        update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: '准备应用修改…' } },
      })

      // Late completion arrives for sparse Edit -> persists enriched Edit with the SAME UUID
      onMessage?.('session/update', {
        sessionId: 'native-incremental-1',
        update: {
          sessionUpdate: 'tool_call_update',
          toolCallId: 'call_sparse_edit',
          status: 'completed',
          content: [{ type: 'diff', path: '/repo/app.ts', oldText: 'old()', newText: 'new()' }],
        },
      })
      await waitUntil(() => appended.some(e =>
        e.type === 'user' &&
        Array.isArray((e.message as { content?: unknown[] })?.content) &&
        (e.message as { content: Array<Record<string, unknown>> }).content[0]?.tool_use_id === 'call_sparse_edit',
      ))
      const editEntries = appended.filter(e =>
        e.type === 'assistant' &&
        (e.message as { content: Array<Record<string, unknown>> }).content[0]?.id === 'call_sparse_edit',
      )
      expect(editEntries.length).toBeGreaterThanOrEqual(2)
      expect(editEntries.at(-1)?.uuid).toBe(initialSparseEdit!.uuid)
      // Live WS consumers must receive the flushed text BEFORE the enriched Edit tool_use
      // so ws/handler.ts does not clear `unidentifiedStreamScopes` prematurely and duplicate text.
      const flushedTextIdx = emitted.findLastIndex(e =>
        e.type === 'assistant' &&
        Array.isArray((e.message as { content?: unknown[] })?.content) &&
        (e.message as { content: Array<Record<string, unknown>> }).content[0]?.text === '准备应用修改…',
      )
      const liveEnrichedEditIdx = emitted.findLastIndex(e =>
        e.type === 'assistant' &&
        Array.isArray((e.message as { content?: unknown[] })?.content) &&
        (e.message as { content: Array<Record<string, unknown>> }).content[0]?.id === 'call_sparse_edit',
      )
      expect(flushedTextIdx).toBeGreaterThanOrEqual(0)
      expect(liveEnrichedEditIdx).toBeGreaterThan(flushedTextIdx)
      const liveEnrichedEdit = emitted[liveEnrichedEditIdx]
      expect((liveEnrichedEdit?.message as { content: Array<{ input?: Record<string, unknown> }> })?.content[0]?.input).toMatchObject({
        file_path: '/repo/app.ts',
        old_string: 'old()',
        new_string: 'new()',
      })

      // 3. Streaming text that pauses > chunkIdleFlushMs persists a cumulative checkpoint
      //    under a stable UUID without emitting content_block_stop, then merges cleanly when resumed.
      const stopsBeforePause = emitted.filter(m =>
        m.type === 'stream_event' && (m.event as Record<string, unknown>)?.type === 'content_block_stop',
      ).length
      onMessage?.('session/update', {
        sessionId: 'native-incremental-1',
        update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Part 1\n```ts\n' } },
      })
      await waitUntil(() => appended.some(e =>
        e.type === 'assistant' &&
        (e.message as { content: Array<Record<string, unknown>> }).content[0]?.text === 'Part 1\n```ts\n',
      ))
      const checkpointEntry = appended.find(e =>
        e.type === 'assistant' &&
        (e.message as { content: Array<Record<string, unknown>> }).content[0]?.text === 'Part 1\n```ts\n',
      )
      expect(checkpointEntry).toBeDefined()
      // Checkpoint must NOT have closed the live stream block
      const stopsAfterPause = emitted.filter(m =>
        m.type === 'stream_event' && (m.event as Record<string, unknown>)?.type === 'content_block_stop',
      ).length
      expect(stopsAfterPause).toBe(stopsBeforePause)

      // Model resumes streaming the rest of the code fence into the SAME block
      onMessage?.('session/update', {
        sessionId: 'native-incremental-1',
        update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'const x = 1\n```' } },
      })
      resolvePrompt?.({ stopReason: 'end_turn', usage: { inputTokens: 80, outputTokens: 25 } })
      await conv.pendingTurnCompletion

      // Session history deduplicates by stable UUID into ONE intact code block and ONE enriched Edit
      const history = await sessionService.getSessionHistoryPage(sessionId)
      const assistantTextMsgs = history.messages.filter(m =>
        m.type === 'assistant' &&
        Array.isArray(m.content) &&
        m.content.some(b => typeof b === 'object' && b !== null && (b as Record<string, unknown>).type === 'text'),
      )
      expect(
        assistantTextMsgs.map(m => (m.content as Array<{ text?: string }>)[0]?.text),
      ).toEqual(['准备应用修改…', 'Part 1\n```ts\nconst x = 1\n```'])
      const editHistoryMsgs = history.messages.filter(m =>
        m.type === 'tool_use' &&
        Array.isArray(m.content) &&
        m.content.some(b => typeof b === 'object' && b !== null && (b as Record<string, unknown>).id === 'call_sparse_edit'),
      )
      expect(editHistoryMsgs).toHaveLength(1)
      expect((editHistoryMsgs[0]!.content as Array<Record<string, unknown>>)[0]).toMatchObject({
        name: 'Edit',
        input: { file_path: '/repo/app.ts', old_string: 'old()', new_string: 'new()' },
      })

      // O(1) append target cache: despite multiple mid-turn appends, getSessionLaunchInfo only ran once!
      expect(launchInfoLookups).toBe(1)

      // Detaching/clearing session invalidates the cached append target and rejects stale nativeSessionId
      await sessionService.clearSessionTranscript(sessionId, workDir)
      await expect(
        sessionService.appendAntigravityMessages(sessionId, 'native-incremental-1', [{ type: 'assistant', uuid: 'stale-u', message: { role: 'assistant', content: [{ type: 'text', text: 'stale' }] } }], () => true),
      ).rejects.toThrow('Antigravity session is no longer active')
    } finally {
      sessionService.getSessionLaunchInfo = origGetLaunchInfo
    }
  })

  test('surfaces mid-turn incremental persistence errors when the turn settles', async () => {
    let onMessage: ((method: string, params: Record<string, unknown>, id?: number | string) => void) | undefined
    let resolvePrompt: ((value: Record<string, unknown>) => void) | undefined
    const emitted: Array<Record<string, unknown>> = []
    let appendCalls = 0

    const fakeAcp = {
      sessionId: 'native-inc-fail-1',
      modelId: 'gemini-4-neon',
      supportsImages: true,
      isOpen: true,
      initialAvailableCommands: [],
      launchedWithBypassPermissions: false,
      permissionMode: 'default' as const,
      drained: Promise.resolve(),
      set onMessage(fn: ((method: string, params: Record<string, unknown>, id?: number | string) => void) | undefined) {
        onMessage = fn
      },
      get onMessage() {
        return onMessage
      },
      prompt() {
        return new Promise<Record<string, unknown>>(resolve => {
          resolvePrompt = resolve
        })
      },
      reply: () => true,
      cancel: () => true,
      end: () => {},
      close: () => {},
    }

    const conv = new AntigravityConversation(
      fakeAcp as unknown as ConstructorParameters<typeof AntigravityConversation>[0],
      msg => emitted.push(msg),
      async () => {
        appendCalls += 1
        // Call 1 is the initial user prompt; fail Call 2 (the incremental mid-turn flush)
        if (appendCalls === 2) throw new Error('disk full')
      },
      { incrementalFlushMs: 10 },
    )

    expect(conv.send([{ type: 'text', text: 'Trigger flush error' }], 'u-inc-fail')).toBe(true)
    await waitUntil(() => resolvePrompt !== undefined)

    onMessage?.('session/update', {
      sessionId: 'native-inc-fail-1',
      update: {
        sessionUpdate: 'tool_call',
        toolCallId: 'call_fail_flush',
        name: 'read_file',
        status: 'completed',
        title: 'Read a.ts',
        rawInput: { Path: '/repo/a.ts' },
        content: [{ type: 'content', content: { type: 'text', text: 'ok' } }],
      },
    })
    await waitUntil(() => appendCalls >= 2)

    resolvePrompt?.({ stopReason: 'end_turn', usage: { inputTokens: 10, outputTokens: 5 } })
    await conv.pendingTurnCompletion

    const result = emitted.find(m => m.type === 'result')
    expect(result).toMatchObject({
      type: 'result',
      is_error: true,
      result: 'Could not save the Antigravity response.',
    })
  })

  test('supports ephemeral Antigravity side chats (/btw) with fixed-boundary context snapshot, in-process model/effort updates, isolation, and session/close cleanup', async () => {
    const fake = await installFakeAgy(sandboxDir, 'v1518')
    process.env.PATH = `${fake.binDir}:/usr/bin:/bin`
    const workDir = join(sandboxDir, 'ws-side-chat')
    await mkdir(workDir, { recursive: true })
    const server = startServer(0, '127.0.0.1')
    const baseUrl = `http://127.0.0.1:${server.port}`
    const wsBaseUrl = `ws://127.0.0.1:${server.port}`

    const openWs = async (sessionId: string) => {
      const ws = new WebSocket(`${wsBaseUrl}/ws/${sessionId}`)
      const received: ServerMessage[] = []
      ws.onmessage = (e) => received.push(JSON.parse(String(e.data)) as ServerMessage)
      await new Promise<void>((resolve, reject) => {
        ws.onopen = () => resolve()
        ws.onerror = () => reject(new Error(`WS failed for ${sessionId}`))
      })
      await waitUntil(() => received.some(m => m.type === 'connected'))
      return { ws, received }
    }

    try {
      // 1. Create parent Antigravity session. Empty session cannot open a side chat yet.
      const createRes = await fetch(`${baseUrl}/api/sessions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          workDir,
          launchProviderId: ANTIGRAVITY_PROVIDER_ID,
          providerId: ANTIGRAVITY_PROVIDER_ID,
          modelId: 'gemini-4-neon',
          effortLevel: 'high',
        }),
      })
      expect(createRes.status).toBe(201)
      const { sessionId: parentId } = await createRes.json() as { sessionId: string }

      const emptySideRes = await fetch(`${baseUrl}/api/sessions/${encodeURIComponent(parentId)}/side-chats`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: '{}',
      })
      expect(emptySideRes.status).toBe(409)

      // 2. Run Turn 1 on parent so it establishes native session & transcript history.
      const parent = await openWs(parentId)
      parent.ws.send(JSON.stringify({ type: 'user_message', content: 'Parent Turn 1: design JWT rotation' }))
      await waitUntil(() => parent.received.some(m => m.type === 'message_complete'))

      // 3. Open side chat at Turn 1 boundary.
      const sideRes = await fetch(`${baseUrl}/api/sessions/${encodeURIComponent(parentId)}/side-chats`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: '{}',
      })
      expect(sideRes.status).toBe(200)
      const side = await sideRes.json() as {
        sessionId: string
        parentSessionId: string
        workDir: string
        ephemeral: boolean
        runtimeProviderId: string
        runtimeModelId: string
        effortLevel?: string
      }
      expect(side.sessionId.startsWith('side-')).toBe(true)
      expect(side.parentSessionId).toBe(parentId)
      expect(side.ephemeral).toBe(true)
      expect(side.runtimeProviderId).toBe(ANTIGRAVITY_PROVIDER_ID)
      expect(side.runtimeModelId).toBe('gemini-4-neon')
      expect(side.effortLevel).toBe('high')

      // 4. Parent runs Turn 2 AFTER the side chat opened — must NOT leak into child's snapshot.
      const parentCompletedBefore = parent.received.filter(m => m.type === 'message_complete').length
      parent.ws.send(JSON.stringify({ type: 'user_message', content: 'Parent Turn 2: secret later turn excluded' }))
      await waitUntil(() => parent.received.filter(m => m.type === 'message_complete').length > parentCompletedBefore)

      const parentLaunchBefore = await sessionService.getSessionLaunchInfo(parentId)
      const parentTranscriptBefore = await readFile(parentLaunchBefore!.filePath, 'utf8')

      // 5. Connect to child side chat. Switching an unstarted Antigravity side chat to Claude Code must fail,
      // and selecting a valid Antigravity runtime clears the rejection before Turn 1.
      const child = await openWs(side.sessionId)
      child.ws.send(JSON.stringify({
        type: 'set_runtime_config',
        providerId: null,
        modelId: 'claude-sonnet-4-5',
      }))
      await waitUntil(() => child.received.some(m => m.type === 'error' && m.code === 'ANTIGRAVITY_UNSUPPORTED'))
      child.ws.send(JSON.stringify({
        type: 'set_runtime_config',
        providerId: ANTIGRAVITY_PROVIDER_ID,
        modelId: 'gemini-4-neon',
        effortLevel: 'high',
      }))
      await waitUntil(() => child.received.some(m => m.type === 'runtime_config_applied'))

      // 6. Send Turn 1 in the Antigravity side chat.
      const wireCountBeforeChild = (await fake.readWire()).length
      child.ws.send(JSON.stringify({ type: 'user_message', content: 'Why did we pick JWT rotation?' }))
      await waitUntil(() => child.received.some(m => m.type === 'message_complete'))

      const wireAfterChildTurn1 = (await fake.readWire()).slice(wireCountBeforeChild)
      const childSessionNew = wireAfterChildTurn1.find(w => w.method === 'session/new')
      expect(childSessionNew).toBeDefined()
      expect(wireAfterChildTurn1.some(w => w.method === 'session/resume')).toBe(false)
      const appendPrompt = (childSessionNew?.params?._meta as { antigravity?: { systemPrompt?: { append?: string } } } | undefined)
        ?.antigravity?.systemPrompt?.append ?? ''
      expect(appendPrompt).toContain('reference context only')
      expect(appendPrompt).toContain('<side_chat_parent_history>')

      const childPrompt1 = wireAfterChildTurn1.find(w => w.method === 'session/prompt')
      const childPrompt1Text = ((childPrompt1?.params?.prompt ?? []) as Array<{ text?: string }>).map(b => b.text ?? '').join('\n')
      expect(childPrompt1Text).toContain('<side_chat_parent_history>')
      expect(childPrompt1Text).toContain('Parent Turn 1: design JWT rotation')
      expect(childPrompt1Text).not.toContain('Parent Turn 2: secret later turn excluded')
      expect(childPrompt1Text).toContain('Why did we pick JWT rotation?')

      // Child UI events must not leak the wrapper; parent UI events must not receive child traffic.
      expect(JSON.stringify(child.received)).not.toContain('<side_chat_parent_history>')
      expect(JSON.stringify(parent.received)).not.toContain('Why did we pick JWT rotation?')

      // 7. In-process model + effort switch works on a live Antigravity side chat without restart.
      const appliedBefore = child.received.filter(m => m.type === 'runtime_config_applied').length
      child.ws.send(JSON.stringify({
        type: 'set_runtime_config',
        providerId: ANTIGRAVITY_PROVIDER_ID,
        modelId: 'gemini-3.8-flash',
        effortLevel: 'low',
      }))
      await waitUntil(() => child.received.filter(m => m.type === 'runtime_config_applied').length > appliedBefore)
      expect(conversationService.getSessionRuntimeSelection(side.sessionId)).toMatchObject({
        providerId: ANTIGRAVITY_PROVIDER_ID,
        modelId: 'gemini-3.8-flash',
        effortLevel: 'low',
      })

      // Cross-provider switch on a started side chat must be rejected safely without killing the child.
      child.ws.send(JSON.stringify({
        type: 'set_runtime_config',
        providerId: null,
        modelId: 'claude-sonnet-4-5',
      }))
      await waitUntil(() => child.received.some(m => m.type === 'error' && m.code === 'SIDE_CHAT_RUNTIME_RESTART_UNAVAILABLE'))
      expect(conversationService.hasSession(side.sessionId)).toBe(true)

      // Toggling Browser Use mid-session must never schedule a capability restart for an ephemeral side chat.
      await saveBrowserUseConfig({ enabled: true })
      invalidateBrowserUseConfigCache()
      expect(conversationService.needsAntigravityCapabilityRestart(side.sessionId)).toBe(false)

      // 8. Turn 2 on child must NOT re-inject the parent history wrapper.
      const wireCountBeforeChildTurn2 = (await fake.readWire()).length
      const childCompletedBefore = child.received.filter(m => m.type === 'message_complete').length
      child.ws.send(JSON.stringify({ type: 'user_message', content: 'And what about refresh tokens?' }))
      await waitUntil(() => child.received.filter(m => m.type === 'message_complete').length > childCompletedBefore)
      const wireAfterChildTurn2 = (await fake.readWire()).slice(wireCountBeforeChildTurn2)
      const childPrompt2 = wireAfterChildTurn2.find(w => w.method === 'session/prompt')
      const childPrompt2Text = ((childPrompt2?.params?.prompt ?? []) as Array<{ text?: string }>).map(b => b.text ?? '').join('\n')
      expect(childPrompt2Text).toBe('And what about refresh tokens?')
      expect(childPrompt2Text).not.toContain('<side_chat_parent_history>')

      // 9. Ephemeral guarantees: no transcript messages, no checkpoints, absent from session list, parent untouched.
      expect((await (await fetch(`${baseUrl}/api/sessions/${side.sessionId}/messages`)).json() as { messages: unknown[] }).messages).toEqual([])
      expect(await (await fetch(`${baseUrl}/api/sessions/${side.sessionId}/turn-checkpoints`)).json()).toEqual({ checkpoints: [] })
      const listed = await (await fetch(`${baseUrl}/api/sessions`)).json() as { sessions: Array<{ id: string }> }
      expect(listed.sessions.some(s => s.id === side.sessionId)).toBe(false)
      expect(await readFile(parentLaunchBefore!.filePath, 'utf8')).toBe(parentTranscriptBefore)

      // 10. Closing side chat sends session/close, stops only the child, and prevents restart.
      const wireCountBeforeClose = (await fake.readWire()).length
      const deleteSideRes = await fetch(`${baseUrl}/api/sessions/${encodeURIComponent(parentId)}/side-chats/${encodeURIComponent(side.sessionId)}`, {
        method: 'DELETE',
      })
      expect(deleteSideRes.status).toBe(200)
      expect(conversationService.hasSession(side.sessionId)).toBe(false)
      expect(conversationService.hasSession(parentId)).toBe(true)
      const wireAfterClose = (await fake.readWire()).slice(wireCountBeforeClose)
      expect(wireAfterClose.some(w => w.method === 'session/close')).toBe(true)

      await expect(
        conversationService.startSession(side.sessionId, workDir, 'ws://127.0.0.1:1/sdk/expired', {
          providerId: ANTIGRAVITY_PROVIDER_ID,
          model: 'gemini-4-neon',
        }),
      ).rejects.toThrow('expired')

      // 11. Deleting parent session stops any remaining Antigravity side chat.
      const secondSideRes = await fetch(`${baseUrl}/api/sessions/${encodeURIComponent(parentId)}/side-chats`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: '{}',
      })
      expect(secondSideRes.status).toBe(200)
      const secondSide = await secondSideRes.json() as { sessionId: string }
      const child2 = await openWs(secondSide.sessionId)
      child2.ws.send(JSON.stringify({ type: 'user_message', content: 'Quick check before parent delete' }))
      await waitUntil(() => child2.received.some(m => m.type === 'message_complete'))
      expect(conversationService.hasSession(secondSide.sessionId)).toBe(true)

      const delParentRes = await fetch(`${baseUrl}/api/sessions/${encodeURIComponent(parentId)}`, { method: 'DELETE' })
      expect(delParentRes.status).toBe(200)
      expect(conversationService.hasSession(secondSide.sessionId)).toBe(false)

      parent.ws.close()
      child.ws.close()
      child2.ws.close()
    } finally {
      await saveBrowserUseConfig({ enabled: false })
      invalidateBrowserUseConfigCache()
      await conversationService.stopAllSessionsAndWait(2_000)
      server.stop(true)
    }
  }, 25_000)

  test('ignores prewarm_session, handles set_runtime_config during Turn 1 startup in-process, and rejects /clear without killing a live Antigravity side chat', async () => {
    const fake = await installFakeAgy(sandboxDir, 'v1518')
    process.env.PATH = `${fake.binDir}:/usr/bin:/bin`
    const workDir = join(sandboxDir, 'ws-side-chat-edge')
    await mkdir(workDir, { recursive: true })
    const server = startServer(0, '127.0.0.1')
    const baseUrl = `http://127.0.0.1:${server.port}`
    const wsBaseUrl = `ws://127.0.0.1:${server.port}`

    const openWs = async (sessionId: string) => {
      const ws = new WebSocket(`${wsBaseUrl}/ws/${sessionId}`)
      const received: ServerMessage[] = []
      ws.onmessage = (e) => received.push(JSON.parse(String(e.data)) as ServerMessage)
      await new Promise<void>((resolve, reject) => {
        ws.onopen = () => resolve()
        ws.onerror = () => reject(new Error(`WS failed for ${sessionId}`))
      })
      await waitUntil(() => received.some(m => m.type === 'connected'))
      return { ws, received }
    }

    try {
      // Seed parent Antigravity session with one completed turn
      const createRes = await fetch(`${baseUrl}/api/sessions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          workDir,
          launchProviderId: ANTIGRAVITY_PROVIDER_ID,
          providerId: ANTIGRAVITY_PROVIDER_ID,
          modelId: 'gemini-4-neon',
          effortLevel: 'high',
        }),
      })
      expect(createRes.status).toBe(201)
      const { sessionId: parentId } = await createRes.json() as { sessionId: string }

      const parent = await openWs(parentId)
      parent.ws.send(JSON.stringify({ type: 'user_message', content: 'Parent Turn 1 seed' }))
      await waitUntil(() => parent.received.some(m => m.type === 'message_complete'))

      const sideRes = await fetch(`${baseUrl}/api/sessions/${encodeURIComponent(parentId)}/side-chats`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: '{}',
      })
      expect(sideRes.status).toBe(200)
      const { sessionId: sideId } = await sideRes.json() as { sessionId: string }

      const child = await openWs(sideId)

      // 1. prewarm_session must be a no-op for an unstarted side chat (must not spawn ACP or burn side.started)
      const wireCountBeforePrewarm = (await fake.readWire()).length
      child.ws.send(JSON.stringify({ type: 'prewarm_session' }))
      await new Promise(resolve => setTimeout(resolve, 120))
      expect(conversationService.hasSession(sideId)).toBe(false)
      expect((await fake.readWire()).slice(wireCountBeforePrewarm)).toEqual([])

      // 2. Send set_runtime_config while Turn 1 session/new is still in flight (pendingStartup race)
      await writeFile(fake.modeFile, 'slow-new', 'utf8')
      child.ws.send(JSON.stringify({ type: 'user_message', content: 'First side question' }))
      await new Promise(resolve => setTimeout(resolve, 40))
      child.ws.send(JSON.stringify({
        type: 'set_runtime_config',
        providerId: ANTIGRAVITY_PROVIDER_ID,
        modelId: 'gemini-3.8-flash',
        effortLevel: 'low',
      }))

      await waitUntil(() =>
        child.received.some(m => m.type === 'message_complete') &&
        child.received.some(m => m.type === 'runtime_config_applied' && m.modelId === 'gemini-3.8-flash'),
      )
      expect(child.received.filter(m => m.type === 'error')).toEqual([])
      expect(conversationService.hasSession(sideId)).toBe(true)
      expect(conversationService.getSessionRuntimeSelection(sideId)).toMatchObject({
        providerId: ANTIGRAVITY_PROVIDER_ID,
        modelId: 'gemini-3.8-flash',
        effortLevel: 'low',
      })

      // 3. /clear on a started Antigravity side chat must fail cleanly WITHOUT killing the live side chat
      child.ws.send(JSON.stringify({ type: 'user_message', content: '/clear' }))
      await waitUntil(() => child.received.some(m => m.type === 'error' && m.code === 'SESSION_CLEAR_FAILED'))
      expect(conversationService.hasSession(sideId)).toBe(true)

      // Follow-up turn still succeeds on the same live side chat
      const completesBeforeTurn2 = child.received.filter(m => m.type === 'message_complete').length
      child.ws.send(JSON.stringify({ type: 'user_message', content: 'Still alive after /clear' }))
      await waitUntil(() => child.received.filter(m => m.type === 'message_complete').length > completesBeforeTurn2)
      expect(conversationService.hasSession(sideId)).toBe(true)

      parent.ws.close()
      child.ws.close()
    } finally {
      await conversationService.stopAllSessionsAndWait(2_000)
      server.stop(true)
    }
  }, 25_000)

  test('materializes an isolated Git worktree for Antigravity ACP on first turn, broadcasts init cwd, and resumes in the same worktree without overwriting repository.worktree', async () => {
    const fake = await installFakeAgy(sandboxDir, 'v1518')
    process.env.PATH = `${fake.binDir}:/usr/bin:/bin`
    const repoDir = await realpath(await mkdtemp(join(sandboxDir, 'ws-agy-worktree-repo-')))
    const git = (...args: string[]) => Bun.spawnSync(['git', ...args], {
      cwd: repoDir,
      env: { ...process.env, GIT_CONFIG_GLOBAL: join(sandboxDir, 'empty-gitconfig'), GIT_CONFIG_NOSYSTEM: '1' },
      stdout: 'pipe',
      stderr: 'pipe',
    })
    expect(git('init', '--quiet', '--initial-branch=main').exitCode).toBe(0)
    await writeFile(join(repoDir, 'README.md'), 'hello\n', 'utf8')
    expect(git('add', 'README.md').exitCode).toBe(0)
    expect(git('-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '--quiet', '-m', 'init').exitCode).toBe(0)
    const headSha = git('rev-parse', 'HEAD').stdout.toString().trim()

    const server = startServer(0, '127.0.0.1')
    const baseUrl = `http://127.0.0.1:${server.port}`
    const wsBaseUrl = `ws://127.0.0.1:${server.port}`

    const openWs = async (sessionId: string) => {
      const ws = new WebSocket(`${wsBaseUrl}/ws/${sessionId}`)
      const received: ServerMessage[] = []
      ws.onmessage = (e) => received.push(JSON.parse(String(e.data)) as ServerMessage)
      await new Promise<void>((resolve, reject) => {
        ws.onopen = () => resolve()
        ws.onerror = () => reject(new Error(`WS failed for ${sessionId}`))
      })
      await waitUntil(() => received.some(m => m.type === 'connected'))
      return { ws, received }
    }

    try {
      const createRes = await fetch(`${baseUrl}/api/sessions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          workDir: repoDir,
          repository: { branch: 'main', worktree: true },
          launchProviderId: ANTIGRAVITY_PROVIDER_ID,
          providerId: ANTIGRAVITY_PROVIDER_ID,
          modelId: 'gemini-4-neon',
          effortLevel: 'high',
        }),
      })
      expect(createRes.status).toBe(201)
      const { sessionId } = await createRes.json() as { sessionId: string }

      // Deferred materialization: worktree does not exist yet before the first turn.
      const preLaunchInfo = await sessionService.getSessionLaunchInfo(sessionId)
      expect(preLaunchInfo?.workDir).toBe(repoDir)
      expect(preLaunchInfo?.repository?.worktree).toBe(true)
      const plannedWorktreePath = preLaunchInfo!.repository!.worktreePath!
      expect(existsSync(plannedWorktreePath)).toBe(false)

      // First turn materializes the worktree and launches `agy acp` inside it.
      const client = await openWs(sessionId)
      client.ws.send(JSON.stringify({ type: 'user_message', content: 'Hello from worktree' }))
      await waitUntil(() => client.received.some(m => m.type === 'message_complete'))

      expect(existsSync(plannedWorktreePath)).toBe(true)
      const initNotif = client.received.find(
        m => m.type === 'system_notification' && m.subtype === 'init',
      ) as { data?: { cwd?: string } } | undefined
      expect(initNotif?.data?.cwd).toBe(plannedWorktreePath)

      const wireAfterTurn1 = await fake.readWire()
      const newCall = wireAfterTurn1.find(frame => frame.method === 'session/new')
      expect((newCall?.params as { cwd?: string } | undefined)?.cwd).toBe(plannedWorktreePath)

      const postTurn1Info = await sessionService.getSessionLaunchInfo(sessionId)
      expect(postTurn1Info?.workDir).toBe(plannedWorktreePath)
      expect(postTurn1Info?.repository).toMatchObject({
        repoRoot: repoDir,
        branch: 'main',
        worktree: true,
        worktreePath: plannedWorktreePath,
      })
      expect(postTurn1Info?.worktreeSession).toMatchObject({
        originalCwd: repoDir,
        worktreePath: plannedWorktreePath,
        originalBranch: 'main',
        originalHeadCommit: headSha,
        sessionId,
      })

      // Old placeholder in original repo projectDir must be removed; only worktree transcript survives.
      const gitInfoRes = await fetch(`${baseUrl}/api/sessions/${encodeURIComponent(sessionId)}/git-info`)
      expect(gitInfoRes.status).toBe(200)
      const gitInfo = await gitInfoRes.json() as {
        branch: string | null
        workDir: string
        worktree: { enabled: boolean; path: string | null; sourceWorkDir: string | null } | null
      }
      expect(gitInfo.workDir).toBe(plannedWorktreePath)
      expect(gitInfo.branch).toBe('main')
      expect(gitInfo.worktree).toMatchObject({
        enabled: true,
        path: plannedWorktreePath,
        sourceWorkDir: repoDir,
      })

      const listRes = await fetch(`${baseUrl}/api/sessions?includeEmpty=true`)
      expect(listRes.status).toBe(200)
      const listBody = await listRes.json() as { sessions: Array<{ id: string; projectRoot?: string; workDir?: string }> }
      const listed = listBody.sessions.find(s => s.id === sessionId)
      expect(listed?.workDir).toBe(plannedWorktreePath)
      expect(listed?.projectRoot).toBe(repoDir)

      // Stop the ACP process and send Turn 2 -> resumes in the same worktree without resetting repository.worktree.
      await conversationService.stopSessionAndWait(sessionId, 2_000, { requireExit: true })
      const completesBeforeTurn2 = client.received.filter(m => m.type === 'message_complete').length
      client.ws.send(JSON.stringify({ type: 'user_message', content: 'Resume in same worktree' }))
      await waitUntil(() => client.received.filter(m => m.type === 'message_complete').length > completesBeforeTurn2)

      const wireAfterTurn2 = await fake.readWire()
      const resumeCall = wireAfterTurn2.find(frame => frame.method === 'session/resume')
      expect((resumeCall?.params as { cwd?: string } | undefined)?.cwd).toBe(plannedWorktreePath)

      const postResumeInfo = await sessionService.getSessionLaunchInfo(sessionId)
      expect(postResumeInfo?.workDir).toBe(plannedWorktreePath)
      expect(postResumeInfo?.repository?.worktree).toBe(true)
      expect(postResumeInfo?.worktreeSession?.worktreePath).toBe(plannedWorktreePath)

      client.ws.close()
    } finally {
      await conversationService.stopAllSessionsAndWait(2_000)
      server.stop(true)
    }
  }, 25_000)

  test('rolls back a newly created Antigravity worktree when ACP startup fails so retrying succeeds cleanly', async () => {
    const fake = await installFakeAgy(sandboxDir, 'rpc-login')
    process.env.PATH = `${fake.binDir}:/usr/bin:/bin`
    const repoDir = await realpath(await mkdtemp(join(sandboxDir, 'ws-agy-wt-rollback-')))
    const git = (...args: string[]) => Bun.spawnSync(['git', ...args], {
      cwd: repoDir,
      env: { ...process.env, GIT_CONFIG_GLOBAL: join(sandboxDir, 'empty-gitconfig'), GIT_CONFIG_NOSYSTEM: '1' },
      stdout: 'pipe',
      stderr: 'pipe',
    })
    expect(git('init', '--quiet', '--initial-branch=main').exitCode).toBe(0)
    await writeFile(join(repoDir, 'README.md'), 'hello\n', 'utf8')
    expect(git('add', 'README.md').exitCode).toBe(0)
    expect(git('-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '--quiet', '-m', 'init').exitCode).toBe(0)

    const server = startServer(0, '127.0.0.1')
    const baseUrl = `http://127.0.0.1:${server.port}`
    const wsBaseUrl = `ws://127.0.0.1:${server.port}`

    const openWs = async (sessionId: string) => {
      const ws = new WebSocket(`${wsBaseUrl}/ws/${sessionId}`)
      const received: ServerMessage[] = []
      ws.onmessage = (e) => received.push(JSON.parse(String(e.data)) as ServerMessage)
      await new Promise<void>((resolve, reject) => {
        ws.onopen = () => resolve()
        ws.onerror = () => reject(new Error(`WS failed for ${sessionId}`))
      })
      await waitUntil(() => received.some(m => m.type === 'connected'))
      return { ws, received }
    }

    try {
      const createRes = await fetch(`${baseUrl}/api/sessions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          workDir: repoDir,
          repository: { branch: 'main', worktree: true },
          launchProviderId: ANTIGRAVITY_PROVIDER_ID,
          providerId: ANTIGRAVITY_PROVIDER_ID,
          modelId: 'gemini-4-neon',
        }),
      })
      expect(createRes.status).toBe(201)
      const { sessionId } = await createRes.json() as { sessionId: string }
      const planned = (await sessionService.getSessionLaunchInfo(sessionId))!.repository!

      const client = await openWs(sessionId)
      client.ws.send(JSON.stringify({ type: 'user_message', content: 'First try before login' }))
      await waitUntil(() => client.received.some(m => m.type === 'error' && m.code === 'ANTIGRAVITY_LOGIN_REQUIRED'))

      // Failed startup must roll back the worktree directory and temporary branch.
      expect(existsSync(planned.worktreePath!)).toBe(false)
      expect(git('branch', '--list', planned.worktreeBranch!).stdout.toString().trim()).toBe('')
      const afterFailInfo = await sessionService.getSessionLaunchInfo(sessionId)
      expect(afterFailInfo?.workDir).toBe(repoDir)
      expect(afterFailInfo?.repository?.worktree).toBe(true)

      // After signing in, retrying the same session cleanly creates the worktree and completes.
      await writeFile(fake.modeFile, 'v1518', 'utf8')
      client.ws.send(JSON.stringify({ type: 'user_message', content: 'Retry after login' }))
      await waitUntil(() => client.received.some(m => m.type === 'message_complete'))

      expect(existsSync(planned.worktreePath!)).toBe(true)
      const afterRetryInfo = await sessionService.getSessionLaunchInfo(sessionId)
      expect(afterRetryInfo?.workDir).toBe(planned.worktreePath)
      expect(afterRetryInfo?.worktreeSession?.worktreePath).toBe(planned.worktreePath)

      client.ws.close()
    } finally {
      await conversationService.stopAllSessionsAndWait(2_000)
      server.stop(true)
    }
  }, 25_000)

  test('allows set_runtime_config to switch an empty worktree session to Antigravity before first turn', async () => {
    const fake = await installFakeAgy(sandboxDir, 'v1518')
    process.env.PATH = `${fake.binDir}:/usr/bin:/bin`
    const repoDir = await realpath(await mkdtemp(join(sandboxDir, 'ws-agy-wt-switch-')))
    const git = (...args: string[]) => Bun.spawnSync(['git', ...args], {
      cwd: repoDir,
      env: { ...process.env, GIT_CONFIG_GLOBAL: join(sandboxDir, 'empty-gitconfig'), GIT_CONFIG_NOSYSTEM: '1' },
      stdout: 'pipe',
      stderr: 'pipe',
    })
    expect(git('init', '--quiet', '--initial-branch=main').exitCode).toBe(0)
    await writeFile(join(repoDir, 'README.md'), 'hello\n', 'utf8')
    expect(git('add', 'README.md').exitCode).toBe(0)
    expect(git('-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '--quiet', '-m', 'init').exitCode).toBe(0)

    const server = startServer(0, '127.0.0.1')
    const baseUrl = `http://127.0.0.1:${server.port}`
    const wsBaseUrl = `ws://127.0.0.1:${server.port}`

    try {
      const createRes = await fetch(`${baseUrl}/api/sessions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          workDir: repoDir,
          repository: { branch: 'main', worktree: true },
        }),
      })
      expect(createRes.status).toBe(201)
      const { sessionId } = await createRes.json() as { sessionId: string }

      const ws = new WebSocket(`${wsBaseUrl}/ws/${sessionId}`)
      const received: ServerMessage[] = []
      ws.onmessage = (e) => received.push(JSON.parse(String(e.data)) as ServerMessage)
      await new Promise<void>((resolve, reject) => {
        ws.onopen = () => resolve()
        ws.onerror = () => reject(new Error(`WS failed for ${sessionId}`))
      })
      await waitUntil(() => received.some(m => m.type === 'connected'))

      ws.send(JSON.stringify({
        type: 'set_runtime_config',
        providerId: ANTIGRAVITY_PROVIDER_ID,
        modelId: 'gemini-4-neon',
        effortLevel: 'high',
      }))
      await waitUntil(() => received.some(m => m.type === 'runtime_config_applied' && m.providerId === ANTIGRAVITY_PROVIDER_ID))
      expect(received.filter(m => m.type === 'error')).toEqual([])

      ws.send(JSON.stringify({ type: 'user_message', content: 'Switched to Antigravity in worktree' }))
      await waitUntil(() => received.some(m => m.type === 'message_complete'))

      const launchInfo = await sessionService.getSessionLaunchInfo(sessionId)
      expect(launchInfo?.runtimeProviderId).toBe(ANTIGRAVITY_PROVIDER_ID)
      expect(launchInfo?.repository?.worktree).toBe(true)
      expect(launchInfo?.workDir).toBe(launchInfo?.repository?.worktreePath)
      expect(existsSync(launchInfo!.workDir)).toBe(true)

      ws.close()
    } finally {
      await conversationService.stopAllSessionsAndWait(2_000)
      server.stop(true)
    }
  }, 25_000)

  test('cleans up worktree, temporary branch, live process, and jsonl when a worktree session is deleted mid-startup', async () => {
    const fake = await installFakeAgy(sandboxDir, 'slow-new')
    process.env.PATH = `${fake.binDir}:/usr/bin:/bin`
    const repoDir = await realpath(await mkdtemp(join(sandboxDir, 'ws-agy-wt-delete-race-')))
    const git = (...args: string[]) => Bun.spawnSync(['git', ...args], {
      cwd: repoDir,
      env: { ...process.env, GIT_CONFIG_GLOBAL: join(sandboxDir, 'empty-gitconfig'), GIT_CONFIG_NOSYSTEM: '1' },
      stdout: 'pipe',
      stderr: 'pipe',
    })
    expect(git('init', '--quiet', '--initial-branch=main').exitCode).toBe(0)
    await writeFile(join(repoDir, 'README.md'), 'hello\n', 'utf8')
    expect(git('add', 'README.md').exitCode).toBe(0)
    expect(git('-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '--quiet', '-m', 'init').exitCode).toBe(0)

    const server = startServer(0, '127.0.0.1')
    const baseUrl = `http://127.0.0.1:${server.port}`
    const wsBaseUrl = `ws://127.0.0.1:${server.port}`

    try {
      const createRes = await fetch(`${baseUrl}/api/sessions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          workDir: repoDir,
          repository: { branch: 'main', worktree: true },
          launchProviderId: ANTIGRAVITY_PROVIDER_ID,
          providerId: ANTIGRAVITY_PROVIDER_ID,
          modelId: 'gemini-4-neon',
        }),
      })
      expect(createRes.status).toBe(201)
      const { sessionId } = await createRes.json() as { sessionId: string }
      const planned = (await sessionService.getSessionLaunchInfo(sessionId))!.repository!

      const ws = new WebSocket(`${wsBaseUrl}/ws/${sessionId}`)
      const received: ServerMessage[] = []
      ws.onmessage = (e) => received.push(JSON.parse(String(e.data)) as ServerMessage)
      await new Promise<void>((resolve, reject) => {
        ws.onopen = () => resolve()
        ws.onerror = () => reject(new Error(`WS failed for ${sessionId}`))
      })
      await waitUntil(() => received.some(m => m.type === 'connected'))

      ws.send(JSON.stringify({ type: 'user_message', content: 'Delete me while starting' }))
      // Wait until the physical worktree has been created while session/new is still in flight.
      await waitUntil(() => existsSync(planned.worktreePath!))

      const delRes = await fetch(`${baseUrl}/api/sessions/${encodeURIComponent(sessionId)}`, {
        method: 'DELETE',
      })
      expect(delRes.status).toBe(200)

      // Once startup settles, no live session, worktree directory, branch, or session file may remain.
      // cleanupDesktopWorktree removes the worktree directory before running `git branch -D`,
      // so wait for both the directory and the temporary branch to disappear.
      await waitUntil(
        () =>
          !existsSync(planned.worktreePath!) &&
          git('branch', '--list', planned.worktreeBranch!).stdout.toString().trim() === '',
        10_000,
      )
      expect(conversationService.hasSession(sessionId)).toBe(false)
      expect(existsSync(planned.worktreePath!)).toBe(false)
      expect(git('branch', '--list', planned.worktreeBranch!).stdout.toString().trim()).toBe('')
      expect(await sessionService.getSessionLaunchInfo(sessionId)).toBeNull()

      ws.close()
    } finally {
      await conversationService.stopAllSessionsAndWait(2_000)
      server.stop(true)
    }
  }, 25_000)

  test('parseAntigravitySessionTitle cleans whitespace/markup, ignores empty/null, and bounds excessive length', () => {
    expect(parseAntigravitySessionTitle(undefined)).toBeUndefined()
    expect(parseAntigravitySessionTitle(null)).toBeUndefined()
    expect(parseAntigravitySessionTitle('   \n\t  ')).toBeUndefined()
    expect(parseAntigravitySessionTitle('<system-reminder>hidden</system-reminder>')).toBeUndefined()
    expect(parseAntigravitySessionTitle('  Antigravity  顶部标题\n同步  ')).toBe('Antigravity 顶部标题 同步')
    const longTitle = 'A'.repeat(160)
    const parsedLong = parseAntigravitySessionTitle(longTitle)
    expect(parsedLong?.length).toBe(120)
    expect(parsedLong?.endsWith('\u2026')).toBe(true)
  })

  test('syncs ACP session_info_update titles (mid-turn, post-turn, and during session/resume) to WS/JSONL while preserving custom titles and deduplicating repeats', async () => {
    const fake = await installFakeAgy(sandboxDir, 'ready')
    process.env.PATH = `${fake.binDir}:/usr/bin:/bin`
    const workDir = join(sandboxDir, 'ws-agy-title-sync')
    await mkdir(workDir, { recursive: true })
    const server = startServer(0, '127.0.0.1')
    const baseUrl = `http://127.0.0.1:${server.port}`
    const wsBaseUrl = `ws://127.0.0.1:${server.port}`

    try {
      const createRes = await fetch(`${baseUrl}/api/sessions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          workDir,
          providerId: ANTIGRAVITY_PROVIDER_ID,
          modelId: 'gemini-4-neon',
          permissionMode: 'default',
        }),
      })
      expect(createRes.status).toBe(201)
      const { sessionId } = await createRes.json() as { sessionId: string }

      const received: ServerMessage[] = []
      const ws = new WebSocket(`${wsBaseUrl}/ws/${sessionId}`)
      ws.onmessage = (e) => received.push(JSON.parse(String(e.data)) as ServerMessage)
      await new Promise<void>((resolve, reject) => {
        ws.onopen = () => resolve()
        ws.onerror = () => reject(new Error('WS failed to connect'))
      })
      await waitUntil(() => received.some(m => m.type === 'connected'))

      // 1. Mid-turn session_info_update replaces the initial placeholder title, ignores null title, and deduplicates identical repeats.
      ws.send(JSON.stringify({ type: 'user_message', content: '请帮我分析这个问题 [session-title]' }))
      await waitUntil(() => received.some(m => m.type === 'message_complete'))
      await waitUntil(() =>
        received.some(m => m.type === 'session_title_updated' && m.title === 'Antigravity 顶部标题同步'),
      )

      const titleEventsAfterTurn1 = received.filter(
        (m): m is Extract<ServerMessage, { type: 'session_title_updated' }> => m.type === 'session_title_updated',
      )
      expect(titleEventsAfterTurn1.filter(e => e.title === 'Antigravity 顶部标题同步')).toHaveLength(1)

      const launchInfo = await sessionService.getSessionLaunchInfo(sessionId)
      expect(launchInfo?.filePath).toBeTruthy()
      const entriesAfterTurn1 = (await readFile(launchInfo!.filePath, 'utf8'))
        .trim()
        .split('\n')
        .map(line => JSON.parse(line) as Record<string, unknown>)
      expect(entriesAfterTurn1.filter(e => e.type === 'ai-title' && e.aiTitle === 'Antigravity 顶部标题同步')).toHaveLength(1)

      const listRes1 = await fetch(`${baseUrl}/api/sessions?limit=20`)
      expect(listRes1.status).toBe(200)
      const listData1 = await listRes1.json() as { sessions: Array<{ id: string; title: string }> }
      expect(listData1.sessions.find(s => s.id === sessionId)?.title).toBe('Antigravity 顶部标题同步')

      // 2. Post-turn async session_info_update (arriving after end_turn) still syncs and persists.
      const prevCompleteCount = received.filter(m => m.type === 'message_complete').length
      ws.send(JSON.stringify({ type: 'user_message', content: '继续跟进 [post-turn-title]' }))
      await waitUntil(() => received.filter(m => m.type === 'message_complete').length > prevCompleteCount)
      await waitUntil(() =>
        received.some(m => m.type === 'session_title_updated' && m.title === 'Post-Turn Generated Title'),
      )

      const listRes2 = await fetch(`${baseUrl}/api/sessions?limit=20`)
      const listData2 = await listRes2.json() as { sessions: Array<{ id: string; title: string }> }
      expect(listData2.sessions.find(s => s.id === sessionId)?.title).toBe('Post-Turn Generated Title')

      // 3. Initial session_info_update arriving during session/resume handshake updates when changed
      //    and does NOT append a duplicate ai-title entry when the same title is already persisted.
      await conversationService.stopSessionAndWait(sessionId, undefined, { requireExit: true })
      await writeFile(fake.modeFile, 'resume-title', 'utf8')
      const prevCompleteBeforeResume = received.filter(m => m.type === 'message_complete').length
      ws.send(JSON.stringify({ type: 'user_message', content: 'Resume check' }))
      await waitUntil(() => received.filter(m => m.type === 'message_complete').length > prevCompleteBeforeResume)
      await waitUntil(() =>
        received.some(m => m.type === 'session_title_updated' && m.title === 'Resumed Native Title'),
      )

      const entriesAfterResume1 = (await readFile(launchInfo!.filePath, 'utf8'))
        .trim()
        .split('\n')
        .map(line => JSON.parse(line) as Record<string, unknown>)
      expect(entriesAfterResume1.filter(e => e.type === 'ai-title' && e.aiTitle === 'Resumed Native Title')).toHaveLength(1)

      // Resuming again with the same native title must not append another ai-title entry.
      await conversationService.stopSessionAndWait(sessionId, undefined, { requireExit: true })
      const prevCompleteBeforeResume2 = received.filter(m => m.type === 'message_complete').length
      const prevResumeTitleCount = received.filter(
        m => m.type === 'session_title_updated' && m.title === 'Resumed Native Title',
      ).length
      ws.send(JSON.stringify({ type: 'user_message', content: 'Second resume check' }))
      await waitUntil(() => received.filter(m => m.type === 'message_complete').length > prevCompleteBeforeResume2)
      await new Promise(resolve => setTimeout(resolve, 60))
      const entriesAfterResume2 = (await readFile(launchInfo!.filePath, 'utf8'))
        .trim()
        .split('\n')
        .map(line => JSON.parse(line) as Record<string, unknown>)
      expect(entriesAfterResume2.filter(e => e.type === 'ai-title' && e.aiTitle === 'Resumed Native Title')).toHaveLength(1)
      expect(
        received.filter(m => m.type === 'session_title_updated' && m.title === 'Resumed Native Title'),
      ).toHaveLength(prevResumeTitleCount)

      // 4. User custom title (manual rename) must NEVER be overwritten by subsequent session_info_update.
      const renameRes = await fetch(`${baseUrl}/api/sessions/${encodeURIComponent(sessionId)}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ title: '用户自定义标题' }),
      })
      expect(renameRes.status).toBe(200)

      await writeFile(fake.modeFile, 'ready', 'utf8')
      const prevCompleteAfterRename = received.filter(m => m.type === 'message_complete').length
      const titleCountBeforeRenameTurn = received.filter(m => m.type === 'session_title_updated').length
      ws.send(JSON.stringify({ type: 'user_message', content: '不要覆盖我的自定义标题 [session-title]' }))
      await waitUntil(() => received.filter(m => m.type === 'message_complete').length > prevCompleteAfterRename)
      await new Promise(resolve => setTimeout(resolve, 80))

      expect(received.filter(m => m.type === 'session_title_updated')).toHaveLength(titleCountBeforeRenameTurn)
      const listResFinal = await fetch(`${baseUrl}/api/sessions?limit=20`)
      const listDataFinal = await listResFinal.json() as { sessions: Array<{ id: string; title: string }> }
      expect(listDataFinal.sessions.find(s => s.id === sessionId)?.title).toBe('用户自定义标题')

      ws.close()
    } finally {
      await conversationService.stopAllSessionsAndWait(2_000)
      server.stop(true)
    }
  }, 25_000)

  test('auto-approves Session Reference MCP tools, normalizes ReadSession/ListSessions, tracks tokens, and supports steer with session references', async () => {
    const emitted: Array<Record<string, unknown>> = []
    const replies: Array<{ id: number | string; result?: Record<string, unknown>; errorCode?: number }> = []
    const sentPrompts: Array<Array<Record<string, unknown>>> = []
    let onMessage: ((method: string, params: Record<string, unknown>, id?: number | string) => void) | undefined
    const promptResolvers: Array<(result: Record<string, unknown>) => void> = []

    let abortCount = 0
    let resetCount = 0
    const mockSessionRefBridge: AntigravitySessionReferenceBridge = {
      serverName: 'cc-haha-session-reference',
      url: 'http://127.0.0.1:24567/mcp',
      token: 'tok-sr',
      mcpServerConfig: { type: 'http', name: 'cc-haha-session-reference', url: 'http://127.0.0.1:24567/mcp' },
      systemPromptAppend: 's'.repeat(700),
      isEnabled: () => true,
      abortCurrentTurn: () => { abortCount++ },
      resetTurnAbort: () => { resetCount++ },
      close: async () => {},
    }

    const unitAcp = {
      sessionId: 'native-sr-unit',
      modelId: 'gemini-4-neon',
      supportsImages: true,
      supportsHttpMcp: true,
      supportsSystemPromptAppend: true,
      isOpen: true,
      initialAvailableCommands: [],
      launchedWithBypassPermissions: false,
      permissionMode: 'default' as const,
      drained: Promise.resolve(),
      set onMessage(fn: typeof onMessage) { onMessage = fn },
      get onMessage() { return onMessage },
      prompt: (blocks: Array<Record<string, unknown>>) => {
        sentPrompts.push(blocks)
        return new Promise<Record<string, unknown>>(resolve => { promptResolvers.push(resolve) })
      },
      reply: (id: number | string, result?: Record<string, unknown>, errorCode?: number) => {
        replies.push({ id, result, errorCode })
        return true
      },
      cancel: () => {
        const resolve = promptResolvers.pop()
        if (resolve) setTimeout(() => resolve({ stopReason: 'cancelled' }), 5)
        return true
      },
      end: () => {},
      close: () => {},
    }

    const conv = new AntigravityConversation(
      unitAcp as unknown as ConstructorParameters<typeof AntigravityConversation>[0],
      msg => emitted.push(msg),
      async () => {},
      { sessionReferenceBridge: mockSessionRefBridge },
    )

    const refPrompt = await resolveSessionReferenceContext(
      'Compare with @PrevSession',
      [{ sessionId: 'prev-claude-1' }],
      async () => true,
    )
    expect(conv.send([{ type: 'text', text: refPrompt }], 'u-sr-1')).toBe(true)
    expect(resetCount).toBe(1)
    await waitUntil(() => promptResolvers.length === 1)

    // Wire prompt keeps <session_references> with Call ReadSession when HTTP MCP is active
    expect(sentPrompts[0]?.[0]?.text).toContain('Call ReadSession once')
    expect(sentPrompts[0]?.[0]?.text).toContain('[{"sessionId":"prev-claude-1"}]')

    // Auto-approve ReadSession and normalize tool_use name
    onMessage?.('session/request_permission', {
      sessionId: 'native-sr-unit',
      toolCall: {
        toolCallId: 'sr-call-1',
        name: 'mcp_cc-haha-session-reference_ReadSession',
        title: 'ReadSession',
        rawInput: { sessionId: 'prev-claude-1' },
        status: 'in_progress',
      },
      options: [
        { optionId: 'allow-sr', name: 'Allow once', kind: 'allow_once' },
        { optionId: 'deny-sr', name: 'Reject once', kind: 'reject_once' },
      ],
    }, 'perm-sr-1')

    expect(replies).toContainEqual({
      id: 'perm-sr-1',
      result: { outcome: { outcome: 'selected', optionId: 'allow-sr' } },
      errorCode: undefined,
    })
    expect(emitted.filter(m => m.type === 'control_request')).toHaveLength(0)

    const readToolUse = emitted.find(m => {
      const blocks = (m.message as { content?: Array<Record<string, unknown>> } | undefined)?.content
      return blocks?.some(b => b.type === 'tool_use' && b.id === 'sr-call-1')
    })
    expect(readToolUse).toBeDefined()
    expect(((readToolUse!.message as { content: Array<Record<string, unknown>> }).content)[0]!.name).toBe('ReadSession')

    // ListSessions tool call also normalizes to canonical ListSessions
    onMessage?.('session/update', {
      sessionId: 'native-sr-unit',
      update: {
        sessionUpdate: 'tool_call',
        toolCallId: 'sr-call-2',
        name: 'mcp_cc-haha-session-reference_ListSessions',
        title: 'ListSessions',
        rawInput: { query: 'auth' },
        status: 'in_progress',
      },
    })
    const listToolUse = emitted.find(m => {
      const blocks = (m.message as { content?: Array<Record<string, unknown>> } | undefined)?.content
      return blocks?.some(b => b.type === 'tool_use' && b.id === 'sr-call-2')
    })
    expect(listToolUse).toBeDefined()
    expect(((listToolUse!.message as { content: Array<Record<string, unknown>> }).content)[0]!.name).toBe('ListSessions')

    onMessage?.('session/update', {
      sessionId: 'native-sr-unit',
      update: { sessionUpdate: 'tool_call_update', toolCallId: 'sr-call-1', status: 'completed', rawOutput: { output: '{"messages":[]}' } },
    })
    onMessage?.('session/update', {
      sessionId: 'native-sr-unit',
      update: { sessionUpdate: 'tool_call_update', toolCallId: 'sr-call-2', status: 'completed', rawOutput: { output: '{"sessions":[]}' } },
    })

    // Mid-turn steer with session references keeps envelope and resets bridge abort
    const steerRefPrompt = await resolveSessionReferenceContext(
      'Also check @OtherSession',
      [{ sessionId: 'other-agy-2' }],
      async () => true,
    )
    expect(conv.steer([{ type: 'text', text: steerRefPrompt }], 'u-sr-steer')).toBe(true)
    expect(resetCount).toBe(2)
    await waitUntil(() => promptResolvers.length === 2)
    expect(sentPrompts[1]?.[0]?.text).toContain('[{"sessionId":"other-agy-2"}]')
    expect(sentPrompts[1]?.[0]?.text).toContain('Call ReadSession once')

    // Settle superseded first prompt and finish steer turn with usage_update
    promptResolvers[0]!({ stopReason: 'end_turn' })
    onMessage?.('session/update', {
      sessionId: 'native-sr-unit',
      update: { sessionUpdate: 'usage_update', used: 20_000, size: 200_000 },
    })
    promptResolvers[1]!({ stopReason: 'end_turn' })
    await conv.pendingTurnCompletion

    const snapshot = conv.getContextUsageSnapshot() as { categories: Array<{ name: string; tokens: number }> }
    expect(snapshot.categories.some(c => c.name === 'MCP tools (Session Reference)' && c.tokens > 0)).toBe(true)

    // Cancel aborts bridge
    expect(conv.send([{ type: 'text', text: 'turn 2' }], 'u-sr-2')).toBe(true)
    await waitUntil(() => conv.isResponding)
    expect(conv.cancel()).toBe(true)
    await conv.pendingTurnCompletion
    expect(abortCount).toBe(1)
  })

  test('degrades safely to inline read-only session context when supportsHttpMcp is false without sending Call ReadSession', async () => {
    const persisted: Array<Record<string, unknown>> = []
    const sentPrompts: Array<Array<Record<string, unknown>>> = []
    const resolvedFallbackIds: string[][] = []
    const promptResolvers: Array<(result: Record<string, unknown>) => void> = []

    const legacyAcp = {
      sessionId: 'native-sr-legacy',
      modelId: 'gemini-4-neon',
      supportsImages: true,
      supportsHttpMcp: false,
      supportsSystemPromptAppend: true,
      isOpen: true,
      initialAvailableCommands: [],
      launchedWithBypassPermissions: false,
      permissionMode: 'default' as const,
      drained: Promise.resolve(),
      set onMessage(_fn: unknown) {},
      prompt: (blocks: Array<Record<string, unknown>>) => {
        sentPrompts.push(blocks)
        return new Promise<Record<string, unknown>>(resolve => { promptResolvers.push(resolve) })
      },
      reply: () => true,
      cancel: () => true,
      end: () => {},
      close: () => {},
    }

    const conv = new AntigravityConversation(
      legacyAcp as unknown as ConstructorParameters<typeof AntigravityConversation>[0],
      () => {},
      async (entries) => { persisted.push(...entries) },
      {
        sessionReferenceBridge: null,
        resolveInlineSessionReferences: async (sessionIds) => {
          resolvedFallbackIds.push(sessionIds)
          return `<referenced_sessions_context>\nSnapshot for ${sessionIds.join(',')}\n</referenced_sessions_context>`
        },
      },
    )

    const refPrompt = await resolveSessionReferenceContext(
      'Continue from @LegacyRef',
      [{ sessionId: 'legacy-claude-1' }],
      async () => true,
    )
    expect(conv.send([{ type: 'text', text: refPrompt }], 'u-legacy-1')).toBe(true)
    await waitUntil(() => sentPrompts.length === 1)

    const wireText = String(sentPrompts[0]?.[0]?.text ?? '')
    expect(wireText).toContain('Continue from @LegacyRef')
    expect(wireText).toContain('<referenced_sessions_context>')
    expect(wireText).toContain('Snapshot for legacy-claude-1')
    expect(wireText).not.toContain('Call ReadSession')
    expect(resolvedFallbackIds).toEqual([['legacy-claude-1']])

    // Mid-turn steer also degrades cleanly without Call ReadSession
    const steerPrompt = await resolveSessionReferenceContext(
      'Also compare @SteerRef',
      [{ sessionId: 'legacy-agy-2' }],
      async () => true,
    )
    expect(conv.steer([{ type: 'text', text: steerPrompt }], 'u-legacy-steer')).toBe(true)
    await waitUntil(() => sentPrompts.length === 2)
    const steerWireText = String(sentPrompts[1]?.[0]?.text ?? '')
    expect(steerWireText).toContain('Snapshot for legacy-agy-2')
    expect(steerWireText).not.toContain('Call ReadSession')

    promptResolvers[0]!({ stopReason: 'end_turn' })
    promptResolvers[1]!({ stopReason: 'end_turn' })
    await conv.pendingTurnCompletion

    // Persisted user entries retain canonical <session_references> so chips & edit-resend keep working
    const persistedUserTexts = persisted
      .filter(entry => entry.type === 'user')
      .map(entry => ((entry.message as { content: Array<{ text: string }> }).content)[0]!.text)
    expect(splitSessionReferenceContext(persistedUserTexts[0]!)).toEqual({
      content: 'Continue from @LegacyRef',
      sessionReferences: [{ sessionId: 'legacy-claude-1' }],
    })
    expect(splitSessionReferenceContext(persistedUserTexts[1]!)).toEqual({
      content: 'Also compare @SteerRef',
      sessionReferences: [{ sessionId: 'legacy-agy-2' }],
    })
  })

  test('legacy fallback rewrites session references alongside image attachments, handles empty trimmed text, aborts on cancel, and updates firstTurnUserChars', async () => {
    const sentPrompts: Array<Array<Record<string, unknown>>> = []
    const promptResolvers: Array<(result: Record<string, unknown>) => void> = []
    let onMessage: ((method: string, params: Record<string, unknown>, id?: number | string) => void) | undefined
    let closedBySigkill = false

    const legacyAcp = {
      sessionId: 'native-sr-legacy-img',
      modelId: 'gemini-4-neon',
      supportsImages: true,
      supportsHttpMcp: false,
      supportsSystemPromptAppend: true,
      isOpen: true,
      initialAvailableCommands: [],
      launchedWithBypassPermissions: false,
      permissionMode: 'default' as const,
      drained: Promise.resolve(),
      set onMessage(fn: typeof onMessage) { onMessage = fn },
      get onMessage() { return onMessage },
      prompt: (blocks: Array<Record<string, unknown>>) => {
        sentPrompts.push(blocks)
        return new Promise<Record<string, unknown>>(resolve => { promptResolvers.push(resolve) })
      },
      reply: () => true,
      cancel: () => true,
      end: () => {},
      close: () => { closedBySigkill = true },
    }

    let capturedAbortSignal: AbortSignal | undefined
    let resolveSlowFallback: ((value: string) => void) | undefined
    let mode: 'normal' | 'slow' = 'normal'

    const conv = new AntigravityConversation(
      legacyAcp as unknown as ConstructorParameters<typeof AntigravityConversation>[0],
      () => {},
      async () => {},
      {
        sessionReferenceBridge: null,
        resolveInlineSessionReferences: async (sessionIds, signal) => {
          capturedAbortSignal = signal
          if (mode === 'slow') {
            return await new Promise<string>((resolve, reject) => {
              resolveSlowFallback = resolve
              signal?.addEventListener('abort', () => reject(new Error('aborted')), { once: true })
            })
          }
          return `<referenced_sessions_context>\n${'S'.repeat(3_500)}:${sessionIds.join(',')}\n</referenced_sessions_context>`
        },
      },
    )

    // 1. Image attachment + trailing image metadata text block: must rewrite block[0], NOT stop at block[2]
    const refText = await resolveSessionReferenceContext(
      'Explain this screenshot with @LegacyRef',
      [{ sessionId: 'img-ref-1' }],
      async () => true,
    )
    const pngBase64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='
    expect(conv.send([
      { type: 'text', text: refText },
      { type: 'image', source: { type: 'base64', media_type: 'image/png', data: pngBase64 } },
      { type: 'text', text: '[Image source: /tmp/upload.png]' },
    ], 'u-img-1')).toBe(true)
    await waitUntil(() => sentPrompts.length === 1)

    expect(sentPrompts[0]).toHaveLength(3)
    expect(String(sentPrompts[0]![0]!.text)).toContain('<referenced_sessions_context>')
    expect(String(sentPrompts[0]![0]!.text)).toContain('img-ref-1')
    expect(String(sentPrompts[0]![0]!.text)).not.toContain('Call ReadSession')
    expect(sentPrompts[0]![1]).toEqual({ type: 'image', data: pngBase64, mimeType: 'image/png' })
    expect(sentPrompts[0]![2]).toEqual({ type: 'text', text: '[Image source: /tmp/upload.png]' })

    // Verify firstTurnUserChars reflected the expanded ~3500+ char inline context (so Messages gets ~1000+ tokens, not System & tools)
    onMessage?.('session/update', {
      sessionId: 'native-sr-legacy-img',
      update: { sessionUpdate: 'usage_update', used: 20_000, size: 200_000 },
    })
    promptResolvers[0]!({ stopReason: 'end_turn' })
    await conv.pendingTurnCompletion
    const usageSnap = conv.getContextUsageSnapshot() as { categories: Array<{ name: string; tokens: number }> }
    const messagesTokens = usageSnap.categories.find(c => c.name === 'Messages')?.tokens ?? 0
    expect(messagesTokens).toBeGreaterThanOrEqual(1_000)

    // 2. Empty trimmed text with leading <session_references> also rewrites cleanly
    const emptyTextRef = (await resolveSessionReferenceContext('', [{ sessionId: 'empty-ref-1' }], async () => true)).trim()
    expect(conv.send([{ type: 'text', text: emptyTextRef }], 'u-empty-ref')).toBe(true)
    await waitUntil(() => sentPrompts.length === 2)
    expect(String(sentPrompts[1]![0]!.text)).toContain('empty-ref-1')
    expect(String(sentPrompts[1]![0]!.text)).not.toContain('Call ReadSession')
    promptResolvers[1]!({ stopReason: 'end_turn' })
    await conv.pendingTurnCompletion

    // 3. Cancel aborts in-flight inline fallback read via AbortSignal and settles cleanly without SIGKILL
    mode = 'slow'
    expect(conv.send([{ type: 'text', text: refText }], 'u-abort-ref')).toBe(true)
    await waitUntil(() => Boolean(resolveSlowFallback))
    expect(capturedAbortSignal?.aborted).toBe(false)
    expect(conv.cancel()).toBe(true)
    expect(capturedAbortSignal?.aborted).toBe(true)
    await conv.pendingTurnCompletion
    expect(closedBySigkill).toBe(false)
    expect(sentPrompts).toHaveLength(2)
  })

  test('injects cc-haha-session-reference MCP on session/new and session/resume, reads cross-provider sessions over HTTP MCP, and falls back when CLI lacks HTTP MCP', async () => {
    const fake = await installFakeAgy(sandboxDir, 'ready')
    process.env.PATH = `${fake.binDir}:/usr/bin:/bin`
    const workDir = join(sandboxDir, 'work-sr-e2e')
    await mkdir(workDir, { recursive: true })

    // Create a historical Claude Code session and a historical Antigravity session
    const claudeRef = await sessionService.createSession(workDir, 'Prior Claude Session')
    const claudeFile = (await sessionService.getSessionLaunchInfo(claudeRef.sessionId))!.filePath
    await appendFile(
      claudeFile,
      [
        JSON.stringify({
          type: 'user',
          uuid: 'c-u1',
          timestamp: '2026-11-29T00:00:00.000Z',
          message: { role: 'user', content: 'What port does the metrics server use?' },
        }),
        JSON.stringify({
          type: 'assistant',
          uuid: 'c-a1',
          timestamp: '2026-11-29T00:00:01.000Z',
          message: { role: 'assistant', content: [{ type: 'text', text: 'Metrics server listens on port 9182.' }] },
        }),
      ].join('\n') + '\n',
      'utf8',
    )

    const agyRef = await sessionService.createSession(workDir, 'Prior AGY Session', {
      providerId: ANTIGRAVITY_PROVIDER_ID,
      modelId: ANTIGRAVITY_DEFAULT_MODEL,
    })
    await sessionService.appendSessionMetadata(agyRef.sessionId, {
      workDir,
      nativeSessionId: 'native-ref-agy-1',
      runtimeProviderId: ANTIGRAVITY_PROVIDER_ID,
      runtimeModelId: ANTIGRAVITY_DEFAULT_MODEL,
    })
    await sessionService.appendAntigravityMessages(agyRef.sessionId, 'native-ref-agy-1', [
      {
        type: 'user',
        uuid: 'a-u1',
        timestamp: '2026-11-29T00:01:00.000Z',
        message: { role: 'user', content: [{ type: 'text', text: 'Which cache driver did we pick?' }] },
      },
      {
        type: 'assistant',
        uuid: 'a-a1',
        timestamp: '2026-11-29T00:01:01.000Z',
        message: { role: 'assistant', content: [{ type: 'text', text: 'We picked Valkey with LRU eviction.' }] },
      },
    ], () => true)

    const mainSession = await sessionService.createSession(workDir, 'Main AGY Session', {
      providerId: ANTIGRAVITY_PROVIDER_ID,
      modelId: ANTIGRAVITY_DEFAULT_MODEL,
    })

    try {
      // 1. session/new injects cc-haha-session-reference HTTP MCP + systemPromptAppend
      await conversationService.startSession(mainSession.sessionId, workDir, '', {
        providerId: ANTIGRAVITY_PROVIDER_ID,
        model: ANTIGRAVITY_DEFAULT_MODEL,
      })

      const wireNew = await fake.readWire()
      const newReq = wireNew.find(w => w.method === 'session/new')
      expect(newReq).toBeDefined()
      const newServers = (newReq!.params?.mcpServers ?? []) as Array<{
        type: string
        name: string
        url: string
        headers?: Array<{ name: string; value: string }>
      }>
      const srServer = newServers.find(s => s.name === 'cc-haha-session-reference' && s.type === 'http')
      expect(srServer).toBeDefined()
      const newMeta = newReq!.params?._meta as { antigravity?: { systemPrompt?: { append?: string } } } | undefined
      expect(newMeta?.antigravity?.systemPrompt?.append).toContain('cc-haha Session Reference MCP')

      // Exercise the live loopback HTTP MCP bridge directly to read BOTH Claude Code and Antigravity sessions
      const authHeader = srServer!.headers?.find(h => h.name === 'Authorization')?.value ?? ''
      const initRes = await fetch(srServer!.url, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          accept: 'application/json, text/event-stream',
          authorization: authHeader,
        },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 1,
          method: 'initialize',
          params: { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'test', version: '1.0.0' } },
        }),
      })
      expect(initRes.status).toBe(200)
      const mcpSessionId = initRes.headers.get('mcp-session-id')!

      const callRead = async (id: number, targetSessionId: string) => {
        const res = await fetch(srServer!.url, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            accept: 'application/json, text/event-stream',
            authorization: authHeader,
            'mcp-session-id': mcpSessionId,
          },
          body: JSON.stringify({
            jsonrpc: '2.0',
            id,
            method: 'tools/call',
            params: { name: 'ReadSession', arguments: { sessionId: targetSessionId } },
          }),
        })
        const json = await res.json() as { result: { isError?: boolean; content: Array<{ text: string }> } }
        return { isError: json.result.isError, text: json.result.content[0]!.text }
      }

      // Default session isolation: unreferenced sessions cannot be read before explicit @ reference
      const unauthRead = await callRead(2, claudeRef.sessionId)
      expect(unauthRead.isError).toBe(true)
      expect(unauthRead.text).toContain('isolated by default')

      // Once explicitly @-referenced by the user, both Claude Code and Antigravity sessions are readable
      recordAuthorizedSessionReferences(mainSession.sessionId, [claudeRef.sessionId, agyRef.sessionId])
      const claudeRead = await callRead(3, claudeRef.sessionId)
      expect(claudeRead.isError).toBeUndefined()
      expect(claudeRead.text).toContain('Metrics server listens on port 9182.')
      const agyRead = await callRead(4, agyRef.sessionId)
      expect(agyRead.isError).toBeUndefined()
      expect(agyRead.text).toContain('We picked Valkey with LRU eviction.')
      clearAuthorizedSessionReferences(mainSession.sessionId)

      // 2. Restart -> session/resume also injects cc-haha-session-reference MCP + systemPromptAppend
      await conversationService.stopSessionAndWait(mainSession.sessionId, undefined, { requireExit: true })
      // Old bridge port must be closed after stop
      await expect(fetch(srServer!.url)).rejects.toThrow()

      await conversationService.startSession(mainSession.sessionId, workDir, '', {
        providerId: ANTIGRAVITY_PROVIDER_ID,
        model: ANTIGRAVITY_DEFAULT_MODEL,
      })
      const wireResume = await fake.readWire()
      const resumeReq = wireResume.find(w => w.method === 'session/resume')
      expect(resumeReq).toBeDefined()
      const resumeServers = (resumeReq!.params?.mcpServers ?? []) as Array<{ name: string; type: string }>
      expect(resumeServers.some(s => s.name === 'cc-haha-session-reference' && s.type === 'http')).toBe(true)
      const resumeMeta = resumeReq!.params?._meta as { antigravity?: { systemPrompt?: { append?: string } } } | undefined
      expect(resumeMeta?.antigravity?.systemPrompt?.append).toContain('cc-haha Session Reference MCP')
      await conversationService.stopSessionAndWait(mainSession.sessionId, undefined, { requireExit: true })

      // 3. Legacy CLI without HTTP MCP: filters out HTTP MCP & httpMcpSystemPromptAppend, closes unused bridges,
      //    does not loop needsAntigravityCapabilityRestart, and rewrites prompt to inline snapshot
      invalidateBrowserUseConfigCache()
      saveBrowserUseConfig({ enabled: true, preferredTarget: 'workspace' })
      const legacyDir = join(sandboxDir, 'legacy-bin-root')
      await mkdir(legacyDir, { recursive: true })
      const legacyFake = await installFakeAgy(legacyDir, 'no-http-mcp')
      process.env.PATH = `${legacyFake.binDir}:/usr/bin:/bin`
      resetAntigravityStatusForTests()

      const legacySession = await sessionService.createSession(workDir, 'Legacy AGY Session', {
        providerId: ANTIGRAVITY_PROVIDER_ID,
        modelId: ANTIGRAVITY_DEFAULT_MODEL,
      })
      await conversationService.startSession(legacySession.sessionId, workDir, '', {
        providerId: ANTIGRAVITY_PROVIDER_ID,
        model: ANTIGRAVITY_DEFAULT_MODEL,
      })
      expect(conversationService.needsAntigravityCapabilityRestart(legacySession.sessionId)).toBe(false)

      const legacyWireInit = await legacyFake.readWire()
      const legacyNew = legacyWireInit.find(w => w.method === 'session/new')
      expect(legacyNew).toBeDefined()
      expect((legacyNew!.params?.mcpServers as unknown[]) ?? []).toEqual([])
      const legacyMeta = legacyNew!.params?._meta as { antigravity?: { systemPrompt?: { append?: string } } } | undefined
      expect(legacyMeta?.antigravity?.systemPrompt?.append ?? '').not.toContain('cc-haha Session Reference MCP')
      expect(legacyMeta?.antigravity?.systemPrompt?.append ?? '').not.toContain('cc-haha Browser Use MCP')

      const promptWithRef = await resolveSessionReferenceContext(
        'Check @PriorClaude',
        [{ sessionId: claudeRef.sessionId }],
        async id => Boolean(await sessionService.getSessionSummary(id)),
      )
      expect(await conversationService.sendMessage(legacySession.sessionId, promptWithRef)).toBe(true)
      await waitUntil(async () => (await legacyFake.readWire()).some(w => w.method === 'session/prompt'))

      const legacyPromptReq = (await legacyFake.readWire()).find(w => w.method === 'session/prompt')
      const legacyPromptBlocks = (legacyPromptReq!.params?.prompt ?? []) as Array<{ type: string; text?: string }>
      const legacyWireText = legacyPromptBlocks.map(b => b.text ?? '').join('\n')
      expect(legacyWireText).toContain('Metrics server listens on port 9182.')
      expect(legacyWireText).toContain('<referenced_sessions_context>')
      expect(legacyWireText).not.toContain('Call ReadSession')

      await conversationService.stopSessionAndWait(legacySession.sessionId, undefined, { requireExit: true })
    } finally {
      saveBrowserUseConfig({ enabled: false })
      invalidateBrowserUseConfigCache()
      await conversationService.stopAllSessionsAndWait(2_000)
    }
  }, 25_000)

  test('readLocalAntigravityAuthSnapshot extracts non-secret identity, ignores access-token refreshes, and handles ADC and fingerprint fallbacks', async () => {
    const appDir = process.env.CC_HAHA_ANTIGRAVITY_APP_DATA_DIR!
    const tokenFile = join(appDir, 'antigravity-oauth-token')

    // Missing file -> authKey 'none'
    expect(readLocalAntigravityAuthSnapshot()).toEqual({ authKey: 'none' })

    // Consumer OAuth token with id_token_email
    await writeFile(tokenFile, JSON.stringify({
      token: {
        access_token: 'access-1',
        token_type: 'Bearer',
        refresh_token: 'refresh-alice',
        expiry: '2026-12-07T22:40:00Z',
      },
      auth_method: 'consumer',
      id_token_email: 'alice@example.com',
      writer_id: 'writer-1',
    }), 'utf8')

    const snapA1 = readLocalAntigravityAuthSnapshot()
    expect(snapA1.authKey).toMatch(/^oauth:[0-9a-f]{64}$/)
    expect(snapA1.account?.email).toBe('alice@example.com')
    expect(snapA1.account?.authMethod).toBe('consumer')
    expect(snapA1.account?.fingerprint).toMatch(/^[0-9a-f]{8}$/)
    expect(JSON.stringify(snapA1)).not.toContain('access-1')
    expect(JSON.stringify(snapA1)).not.toContain('refresh-alice')
    expect(formatAntigravityAccountLabel(snapA1.account)).toBe('alice@example.com')

    // Routine access_token / expiry / writer_id refresh for the SAME account keeps identical authKey
    await writeFile(tokenFile, JSON.stringify({
      token: {
        access_token: 'access-2-refreshed',
        token_type: 'Bearer',
        refresh_token: 'refresh-alice',
        expiry: '2026-12-07T23:40:00Z',
      },
      auth_method: 'consumer',
      id_token_email: 'alice@example.com',
      writer_id: 'writer-2',
    }), 'utf8')
    const snapA2 = readLocalAntigravityAuthSnapshot()
    expect(snapA2.authKey).toBe(snapA1.authKey)
    expect(snapA2.account).toEqual(snapA1.account)

    // Switching to Account B changes authKey and email
    await writeFile(tokenFile, JSON.stringify({
      token: {
        access_token: 'access-bob',
        token_type: 'Bearer',
        refresh_token: 'refresh-bob',
        expiry: '2026-12-07T23:40:00Z',
      },
      auth_method: 'consumer',
      id_token_email: 'bob@example.com',
      writer_id: 'writer-3',
    }), 'utf8')
    const snapB = readLocalAntigravityAuthSnapshot()
    expect(snapB.authKey).not.toBe(snapA1.authKey)
    expect(snapB.account?.email).toBe('bob@example.com')

    // Token without id_token_email falls back to non-secret short fingerprint
    await writeFile(tokenFile, JSON.stringify({
      token: { refresh_token: 'refresh-no-email', access_token: 'access-no-email' },
      auth_method: 'enterprise',
    }), 'utf8')
    const snapNoEmail = readLocalAntigravityAuthSnapshot()
    expect(snapNoEmail.account?.email).toBeUndefined()
    expect(snapNoEmail.account?.authMethod).toBe('enterprise')
    expect(snapNoEmail.account?.fingerprint).toMatch(/^[0-9a-f]{8}$/)
    expect(formatAntigravityAccountLabel(snapNoEmail.account)).toBe(`#${snapNoEmail.account!.fingerprint}`)

    // ADC environment mode with service account JSON
    const adcFile = join(sandboxDir, 'adc-sa.json')
    await writeFile(adcFile, JSON.stringify({ client_email: 'ci-bot@my-project.iam.gserviceaccount.com' }), 'utf8')
    const snapAdc = readLocalAntigravityAuthSnapshot({
      AGY_ADC_AUTH: '1',
      GOOGLE_APPLICATION_CREDENTIALS: adcFile,
      GOOGLE_CLOUD_PROJECT: 'my-project',
    })
    expect(snapAdc.authKey).toMatch(/^adc:[0-9a-f]{64}$/)
    expect(snapAdc.account?.email).toBe('ci-bot@my-project.iam.gserviceaccount.com')
    expect(snapAdc.account?.authMethod).toBe('adc')
    expect(formatAntigravityAccountLabel(snapAdc.account)).toBe('ci-bot@my-project.iam.gserviceaccount.com')
  })

  test('external Antigravity account switch invalidates cached status/tier, tags Account A quota error, and reconnects the same WS session onto Account B', async () => {
    const appDir = process.env.CC_HAHA_ANTIGRAVITY_APP_DATA_DIR!
    const tokenFile = join(appDir, 'antigravity-oauth-token')
    const binDir = join(sandboxDir, 'account-switch-bin')
    const wireFile = join(sandboxDir, 'account-switch-wire.jsonl')
    const stateFile = join(sandboxDir, 'account-switch-state.json')
    const workDir = join(sandboxDir, 'account-switch-work')
    await mkdir(binDir, { recursive: true })
    await mkdir(workDir, { recursive: true })

    // Fake agy binary that captures the OAuth token ONCE at process startup (matching real agy acp --process-per-session):
    // - Account A (alice@example.com): Google AI Pro tier, always returns Individual quota reached on session/prompt
    // - Account B (bob@example.com): no tier (verifies stale tier from Account A never leaks!), replies with bound email
    // - No token: returns -32000 Authentication required
    const fakeScript = String.raw`#!${process.execPath}
import { appendFileSync, readFileSync } from 'node:fs'
import { createInterface } from 'node:readline'

const wireFile = ${JSON.stringify(wireFile)}
const stateFile = ${JSON.stringify(stateFile)}
const tokenFile = ${JSON.stringify(tokenFile)}

function readTokenEmail() {
  try {
    const parsed = JSON.parse(readFileSync(tokenFile, 'utf8'))
    return typeof parsed?.id_token_email === 'string' ? parsed.id_token_email : null
  } catch {
    return null
  }
}

function readState() {
  try { return JSON.parse(readFileSync(stateFile, 'utf8')) } catch { return {} }
}

// Capture credentials ONCE at process start, just like real agy acp --process-per-session
const boundEmail = readTokenEmail()
const send = (frame) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...frame }) + '\n')
const log = (entry) => appendFileSync(wireFile, JSON.stringify({ pid: process.pid, boundEmail, ...entry }) + '\n')

for await (const line of createInterface({ input: process.stdin, crlfDelay: Infinity })) {
  if (!line.trim()) continue
  const rpc = JSON.parse(line)
  log({ method: rpc.method, params: rpc.params })
  if (rpc.method === 'initialize') {
    send({
      id: rpc.id,
      result: {
        protocolVersion: 1,
        agentInfo: { name: 'Antigravity ACP Server', version: '1.5.26' },
        agentCapabilities: {
          sessionCapabilities: { resume: {}, close: {} },
          mcpCapabilities: { http: true },
          _meta: { antigravity: { tier: true, systemPrompt: { append: true } } },
        },
      },
    })
    continue
  }
  if (rpc.method === 'session/new' || rpc.method === 'session/resume') {
    if (!boundEmail) {
      send({ id: rpc.id, error: { code: -32000, message: 'Authentication required' } })
      continue
    }
    const st = readState()
    if (rpc.method === 'session/resume' && st.rejectResume) {
      send({ id: rpc.id, error: { code: -32002, message: 'Session belongs to another account' } })
      continue
    }
    const meta = boundEmail === 'alice@example.com'
      ? { antigravity: { tier: { id: 'pro', name: 'Google AI Pro' } } }
      : {}
    send({
      id: rpc.id,
      result: {
        sessionId: rpc.method === 'session/resume' ? rpc.params.sessionId : 'native-acct-switch-1',
        ...(Object.keys(meta).length ? { _meta: meta } : {}),
        configOptions: [
          {
            id: 'model',
            category: 'model',
            type: 'select',
            currentValue: 'claude-opus-5-5',
            options: [{ value: 'claude-opus-5-5', name: 'Claude Opus 5.5' }],
          },
          {
            id: 'mode',
            category: 'mode',
            type: 'select',
            currentValue: 'default',
            options: [{ value: 'default', name: 'Default' }],
          },
        ],
      },
    })
    continue
  }
  if (rpc.method === 'session/prompt') {
    if (boundEmail === 'alice@example.com') {
      send({
        method: 'session/update',
        params: {
          sessionId: rpc.params.sessionId,
          update: {
            sessionUpdate: 'agent_message_chunk',
            content: {
              type: 'text',
              text: '\n⚠ Individual quota reached. Please upgrade your subscription to increase your limits. Resets in 1h23m51s.\n',
            },
          },
        },
      })
      send({ id: rpc.id, result: { stopReason: 'end_turn', usage: { inputTokens: 10, outputTokens: 0 } } })
      continue
    }
    send({
      method: 'session/update',
      params: {
        sessionId: rpc.params.sessionId,
        update: {
          sessionUpdate: 'agent_message_chunk',
          content: { type: 'text', text: 'Handled by ' + boundEmail },
        },
      },
    })
    send({ id: rpc.id, result: { stopReason: 'end_turn', usage: { inputTokens: 15, outputTokens: 8 } } })
    continue
  }
  send({ id: rpc.id, result: {} })
}
`
    const agyBin = join(binDir, 'agy')
    await writeFile(agyBin, fakeScript, 'utf8')
    await chmod(agyBin, 0o755)
    await writeFile(stateFile, JSON.stringify({ rejectResume: false }), 'utf8')
    process.env.PATH = `${binDir}:/usr/bin:/bin`

    // 1. Sign in as Account A (alice@example.com) and discover status
    await writeFile(tokenFile, JSON.stringify({
      token: { access_token: 'tok-a1', refresh_token: 'ref-a', expiry: '2026-12-07T23:00:00Z' },
      auth_method: 'consumer',
      id_token_email: 'alice@example.com',
      writer_id: 'w1',
    }), 'utf8')

    const statusA = await discoverAntigravity()
    expect(statusA.status).toBe('ready')
    expect(statusA.tier?.name).toBe('Google AI Pro')
    expect(statusA.account?.email).toBe('alice@example.com')

    // Routine access_token refresh for Account A must NOT invalidate cached ready status
    await writeFile(tokenFile, JSON.stringify({
      token: { access_token: 'tok-a2', refresh_token: 'ref-a', expiry: '2026-12-08T00:00:00Z' },
      auth_method: 'consumer',
      id_token_email: 'alice@example.com',
      writer_id: 'w2',
    }), 'utf8')
    expect(getAntigravityStatus().status).toBe('ready')
    expect(getAntigravityStatus().account?.email).toBe('alice@example.com')

    // 2. Start a real WS session under Account A -> Turn 1 hits Account A's quota error (tagged with alice@example.com)
    const server = startServer(0, '127.0.0.1')
    const baseUrl = `http://127.0.0.1:${server.port}`
    const wsBaseUrl = `ws://127.0.0.1:${server.port}`
    let ws: WebSocket | undefined
    try {
      const createRes = await fetch(`${baseUrl}/api/sessions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          workDir,
          providerId: ANTIGRAVITY_PROVIDER_ID,
          modelId: 'claude-opus-5-5',
          permissionMode: 'default',
        }),
      })
      expect(createRes.status).toBe(201)
      const { sessionId } = await createRes.json() as { sessionId: string }

      const received: ServerMessage[] = []
      ws = new WebSocket(`${wsBaseUrl}/ws/${sessionId}`)
      await new Promise<void>((resolve, reject) => {
        ws!.onopen = () => resolve()
        ws!.onerror = () => reject(new Error('WS failed to connect'))
      })
      ws.onmessage = (event) => {
        received.push(JSON.parse(String(event.data)) as ServerMessage)
      }
      const send = (msg: ClientMessage) => ws!.send(JSON.stringify(msg))

      send({ type: 'user_message', content: 'Turn 1 under Account A' })
      await waitUntil(() => received.some(m => m.type === 'message_complete'))

      const quotaErr = received.find(m => m.type === 'error' && m.code === 'ANTIGRAVITY_TURN_FAILED')
      expect(quotaErr).toBeDefined()
      expect((quotaErr as { message?: string }).message).toContain('Individual quota reached')
      expect((quotaErr as { message?: string }).message).toContain('Account: alice@example.com')
      expect(conversationService.needsAntigravityAccountRestart(sessionId)).toBe(false)

      // Routine access_token refresh for Account A must NOT request a session restart
      await writeFile(tokenFile, JSON.stringify({
        token: { access_token: 'tok-a3', refresh_token: 'ref-a', expiry: '2026-12-08T01:00:00Z' },
        auth_method: 'consumer',
        id_token_email: 'alice@example.com',
        writer_id: 'w3',
      }), 'utf8')
      expect(conversationService.needsAntigravityAccountRestart(sessionId)).toBe(false)

      // 3. Externally switch to Account B (bob@example.com)
      await writeFile(tokenFile, JSON.stringify({
        token: { access_token: 'tok-b1', refresh_token: 'ref-b', expiry: '2026-12-08T02:00:00Z' },
        auth_method: 'consumer',
        id_token_email: 'bob@example.com',
        writer_id: 'w4',
      }), 'utf8')

      // Status cache invalidates immediately and exposes Account B without Account A's stale tier
      const afterSwitchCached = getAntigravityStatus()
      expect(afterSwitchCached.status).toBe('unchecked')
      expect(afterSwitchCached.tier).toBeUndefined()
      expect(afterSwitchCached.account?.email).toBe('bob@example.com')

      // Refresh status probes Account B and does NOT carry over Account A's Google AI Pro tier
      const statusB = await discoverAntigravity({ force: true })
      expect(statusB.status).toBe('ready')
      expect(statusB.account?.email).toBe('bob@example.com')
      expect(statusB.tier).toBeUndefined()

      // Running idle session detects the account switch
      expect(conversationService.needsAntigravityAccountRestart(sessionId)).toBe(true)

      // 4. Send Turn 2 in the SAME session -> reconnects via session/resume under Account B!
      const completesBeforeTurn2 = received.filter(m => m.type === 'message_complete').length
      send({ type: 'user_message', content: 'Turn 2 under Account B' })
      await waitUntil(() => received.filter(m => m.type === 'message_complete').length > completesBeforeTurn2)

      expect(conversationService.needsAntigravityAccountRestart(sessionId)).toBe(false)
      expect(conversationService.getAntigravitySessionAccount(sessionId)?.email).toBe('bob@example.com')

      const switchNotice = received.find(
        m => m.type === 'system_notification' && m.subtype === 'antigravity_account_switched',
      ) as { data?: { previousAccount?: string; currentAccount?: string } } | undefined
      expect(switchNotice?.data).toEqual({
        previousAccount: 'alice@example.com',
        currentAccount: 'bob@example.com',
      })

      const assistantReplies = received
        .filter(m => m.type === 'content_delta' && typeof m.text === 'string')
        .map(m => (m as { text: string }).text)
        .join('')
      expect(assistantReplies).toContain('Handled by bob@example.com')

      const wireLines = (await readFile(wireFile, 'utf8'))
        .trim()
        .split('\n')
        .map(line => JSON.parse(line) as { pid: number; boundEmail: string | null; method: string })
      const turn1Prompt = wireLines.find(entry => entry.method === 'session/prompt' && entry.boundEmail === 'alice@example.com')
      const turn2Resume = wireLines.find(entry => entry.method === 'session/resume' && entry.boundEmail === 'bob@example.com')
      const turn2Prompt = wireLines.find(entry => entry.method === 'session/prompt' && entry.boundEmail === 'bob@example.com')
      expect(turn1Prompt).toBeDefined()
      expect(turn2Resume).toBeDefined()
      expect(turn2Prompt).toBeDefined()
      expect(turn2Prompt!.pid).not.toBe(turn1Prompt!.pid)

      // 5. Switch to Account C when CLI rejects cross-account session/resume -> clear actionable error naming the switch
      await writeFile(stateFile, JSON.stringify({ rejectResume: true }), 'utf8')
      await writeFile(tokenFile, JSON.stringify({
        token: { access_token: 'tok-c1', refresh_token: 'ref-c', expiry: '2026-12-08T03:00:00Z' },
        auth_method: 'consumer',
        id_token_email: 'carol@example.com',
        writer_id: 'w5',
      }), 'utf8')
      expect(conversationService.needsAntigravityAccountRestart(sessionId)).toBe(true)

      send({ type: 'user_message', content: 'Turn 3 with rejected resume' })
      await waitUntil(() => received.some(m => m.type === 'error' && m.code === 'ANTIGRAVITY_RESUME_FAILED'))
      const resumeErr = received.find(m => m.type === 'error' && m.code === 'ANTIGRAVITY_RESUME_FAILED') as { message?: string }
      expect(resumeErr.message).toContain('bob@example.com')
      expect(resumeErr.message).toContain('carol@example.com')
      expect(resumeErr.message).toContain('Start a new chat')
    } finally {
      ws?.close()
      await conversationService.stopAllSessionsAndWait(2_000)
      server.stop(true)
    }
  }, 25_000)
  test('bypassPermissions (Turbo) auto-approves non-interactive subagent permissions with allow_once while preserving interactive questions, allow_always safety, reject fallback, and file snapshots', async () => {
    const workDir = join(sandboxDir, 'work-turbo-unit')
    const appDataDir = join(sandboxDir, 'agy-appdata-turbo-unit')
    const targetFile = join(workDir, 'edited.txt')
    await mkdir(workDir, { recursive: true })
    await writeFile(targetFile, 'before\n', 'utf8')
    const swarmDir = join(appDataDir, 'brain', 'native-turbo-unit', '.system_generated', 'swarm')
    await mkdir(swarmDir, { recursive: true })
    await writeFile(join(swarmDir, 'members.json'), JSON.stringify({
      members: {
        't05-old-reduction': { conversation_id: 'child-conv-t05' },
      },
    }), 'utf8')

    let onMessage: ((method: string, params: Record<string, unknown>, id?: number | string) => void) | undefined
    const promptResolvers: Array<(value: Record<string, unknown>) => void> = []
    const replies: Array<{ id: number | string; result?: Record<string, unknown>; errorCode?: number }> = []
    const emitted: Record<string, unknown>[] = []
    const appended: Record<string, unknown>[] = []

    const unitAcp = {
      sessionId: 'native-turbo-unit',
      modelId: 'gemini-4-neon',
      supportsImages: true,
      supportsHttpMcp: true,
      supportsSystemPromptAppend: true,
      isOpen: true,
      initialAvailableCommands: [],
      launchedWithBypassPermissions: true,
      permissionMode: 'bypassPermissions' as 'default' | 'bypassPermissions',
      drained: Promise.resolve(),
      set onMessage(fn: typeof onMessage) { onMessage = fn },
      get onMessage() { return onMessage },
      prompt: () => new Promise<Record<string, unknown>>(resolve => { promptResolvers.push(resolve) }),
      reply: (id: number | string, result?: Record<string, unknown>, errorCode?: number) => {
        replies.push({ id, result, errorCode })
        return true
      },
      cancel: () => {
        const resolve = promptResolvers.pop()
        if (resolve) setTimeout(() => resolve({ stopReason: 'cancelled' }), 5)
        return true
      },
      end: () => {},
      close: () => {},
    }

    const conv = new AntigravityConversation(
      unitAcp as unknown as ConstructorParameters<typeof AntigravityConversation>[0],
      msg => emitted.push(msg),
      async entries => { appended.push(...entries) },
      {
        sessionId: 'turbo-unit-session',
        workDir,
        antigravityAppDataDir: appDataDir,
      },
    )

    expect(conv.send([{ type: 'text', text: 'Run swarm task in Turbo' }], 'u-turbo-1')).toBe(true)
    await waitUntil(() => promptResolvers.length === 1)

    // 1. Subagent run_command with both allow_once and allow_always auto-approves with allow_once ONLY
    onMessage?.('session/request_permission', {
      sessionId: 'native-turbo-unit',
      toolCall: {
        toolCallId: 'child-conv-t05:call_cmd_1',
        name: 'run_command',
        title: 'ls -la',
        rawInput: { CommandLine: 'ls -la', toolSummary: 'List files' },
        status: 'pending',
      },
      options: [
        { optionId: 'allow_always_cmd', name: 'Always allow ls', kind: 'allow_always' },
        { optionId: 'allow_once_cmd', name: 'Allow once', kind: 'allow_once' },
        { optionId: 'reject_once_cmd', name: 'Deny', kind: 'reject_once' },
      ],
    }, 'perm-cmd-1')

    expect(replies).toContainEqual({
      id: 'perm-cmd-1',
      result: { outcome: { outcome: 'selected', optionId: 'allow_once_cmd' } },
      errorCode: undefined,
    })
    expect(emitted.filter(m => m.type === 'control_request')).toHaveLength(0)
    const cmdToolUse = emitted.find(m => {
      const blocks = (m.message as { content?: Array<Record<string, unknown>> } | undefined)?.content
      return blocks?.some(b => b.type === 'tool_use' && b.id === 'child-conv-t05:call_cmd_1')
    })
    expect(cmdToolUse).toBeDefined()
    expect(((cmdToolUse!.message as { content: Array<Record<string, unknown>> }).content)[0]!).toMatchObject({
      name: 'Bash',
      input: {
        command: 'ls -la',
        description: 'List files',
      },
    })
    onMessage?.('session/update', {
      sessionId: 'native-turbo-unit',
      update: { sessionUpdate: 'tool_call_update', toolCallId: 'child-conv-t05:call_cmd_1', status: 'completed', rawOutput: { output: 'edited.txt' } },
    })

    // 2. Subagent edit_file after sparse tool_call auto-approves with allow_once AND records pre-edit file snapshot
    onMessage?.('session/update', {
      sessionId: 'native-turbo-unit',
      update: {
        sessionUpdate: 'tool_call',
        toolCallId: 'child-conv-t05:call_edit_1',
        name: 'edit_file',
        title: 'Edit edited.txt',
        status: 'in_progress',
      },
    })
    onMessage?.('session/request_permission', {
      sessionId: 'native-turbo-unit',
      toolCall: {
        toolCallId: 'child-conv-t05:call_edit_1',
        name: 'edit_file',
        rawInput: { Path: targetFile, Target: 'before', Replacement: 'after' },
        status: 'pending',
      },
      options: [
        { optionId: 'allow_once_edit', name: 'Allow once', kind: 'allow_once' },
        { optionId: 'allow_always_edit', name: 'Always allow edits', kind: 'allow_always' },
        { optionId: 'reject_once_edit', name: 'Deny', kind: 'reject_once' },
      ],
    }, 'perm-edit-1')

    expect(replies).toContainEqual({
      id: 'perm-edit-1',
      result: { outcome: { outcome: 'selected', optionId: 'allow_once_edit' } },
      errorCode: undefined,
    })
    expect(emitted.filter(m => m.type === 'control_request')).toHaveLength(0)
    await writeFile(targetFile, 'after\n', 'utf8')
    onMessage?.('session/update', {
      sessionId: 'native-turbo-unit',
      update: { sessionUpdate: 'tool_call_update', toolCallId: 'child-conv-t05:call_edit_1', status: 'completed', rawOutput: {} },
    })

    // 3. Subagent interactive <childId>:interaction_* question MUST still prompt even in Turbo
    onMessage?.('session/request_permission', {
      sessionId: 'native-turbo-unit',
      toolCall: {
        toolCallId: 'child-conv-t05:interaction_q1',
        title: 'Pick deploy target',
        rawInput: { question: 'Pick deploy target' },
        status: 'pending',
      },
      options: [
        { optionId: 'opt_staging', name: 'Staging', kind: 'allow_once' },
        { optionId: 'opt_prod', name: 'Production', kind: 'allow_once' },
      ],
    }, 'perm-inter-1')

    const interactionReqs = emitted.filter(m => m.type === 'control_request') as Array<{ request_id: string; request: Record<string, unknown> }>
    expect(interactionReqs).toHaveLength(1)
    expect(interactionReqs[0]!.request.tool_name).toBe('AskUserQuestion')
    expect(interactionReqs[0]!.request.subagent_name).toBe('t05-old-reduction')
    expect(conv.respond(interactionReqs[0]!.request_id, true, { answers: { 'Pick deploy target': 'Staging' } })).toBe(true)
    expect(replies).toContainEqual({
      id: 'perm-inter-1',
      result: { outcome: { outcome: 'selected', optionId: 'opt_staging' } },
      errorCode: undefined,
    })

    // 4. Native elicitation/create question MUST still prompt in Turbo
    onMessage?.('elicitation/create', {
      sessionId: 'native-turbo-unit',
      toolCallId: 'call_elicit_turbo',
      mode: 'form',
      message: 'The agent has a question.',
      requestedSchema: {
        type: 'object',
        properties: {
          q1: {
            type: 'string',
            title: 'Release channel',
            oneOf: [
              { const: 'beta', title: 'Beta' },
              { const: 'stable', title: 'Stable' },
            ],
          },
          q1_other: { type: 'string', title: 'Other' },
        },
        required: ['q1'],
      },
    }, 'elicit-turbo-1')
    const afterElicitReqs = emitted.filter(m => m.type === 'control_request') as Array<{ request_id: string; request: Record<string, unknown> }>
    expect(afterElicitReqs).toHaveLength(2)
    expect(afterElicitReqs[1]!.request.tool_name).toBe('AskUserQuestion')
    expect(conv.respond(afterElicitReqs[1]!.request_id, true, { answers: { 'Release channel': 'Beta' } })).toBe(true)
    expect(replies).toContainEqual({
      id: 'elicit-turbo-1',
      result: { action: 'accept', content: { q1: 'beta' } },
      errorCode: undefined,
    })

    // 5. Permission with ONLY allow_always (no allow_once) MUST NOT silently promote to persistent allow_always
    onMessage?.('session/request_permission', {
      sessionId: 'native-turbo-unit',
      toolCall: {
        toolCallId: 'child-conv-t05:call_perm_only_always',
        name: 'run_command',
        title: 'Persistent grant',
        rawInput: { CommandLine: 'chmod +x script.sh' },
        status: 'pending',
      },
      options: [
        { optionId: 'allow_always_only', name: 'Always allow chmod', kind: 'allow_always' },
        { optionId: 'reject_only', name: 'Deny', kind: 'reject_once' },
      ],
    }, 'perm-always-only')

    const afterAlwaysOnlyReqs = emitted.filter(m => m.type === 'control_request') as Array<{ request_id: string; request: Record<string, unknown> }>
    expect(afterAlwaysOnlyReqs).toHaveLength(3)
    expect(afterAlwaysOnlyReqs[2]!.request.tool_name).toBe('Bash')
    expect(afterAlwaysOnlyReqs[2]!.request.subagent_name).toBe('t05-old-reduction')
    expect(replies.some(r => r.id === 'perm-always-only')).toBe(false)
    expect(conv.respond(afterAlwaysOnlyReqs[2]!.request_id, false)).toBe(true)
    expect(replies).toContainEqual({
      id: 'perm-always-only',
      result: { outcome: { outcome: 'selected', optionId: 'reject_only' } },
      errorCode: undefined,
    })

    // 6. Permission with no allow options falls back to reject_once without emitting a card
    onMessage?.('session/request_permission', {
      sessionId: 'native-turbo-unit',
      toolCall: {
        toolCallId: 'child-conv-t05:call_reject_only',
        name: 'run_command',
        title: 'Blocked command',
        rawInput: { CommandLine: 'rm -rf /' },
        status: 'pending',
      },
      options: [
        { optionId: 'reject_blocked', name: 'Deny', kind: 'reject_once' },
      ],
    }, 'perm-reject-only')
    expect(emitted.filter(m => m.type === 'control_request')).toHaveLength(3)
    expect(replies).toContainEqual({
      id: 'perm-reject-only',
      result: { outcome: { outcome: 'selected', optionId: 'reject_blocked' } },
      errorCode: undefined,
    })

    // 7. Non-bypass mode still prompts for subagent commands
    unitAcp.permissionMode = 'default'
    onMessage?.('session/request_permission', {
      sessionId: 'native-turbo-unit',
      toolCall: {
        toolCallId: 'child-conv-t05:call_cmd_default',
        name: 'run_command',
        title: 'grep foo',
        rawInput: { CommandLine: 'grep foo .' },
        status: 'pending',
      },
      options: [
        { optionId: 'allow_once_default', name: 'Allow once', kind: 'allow_once' },
        { optionId: 'reject_once_default', name: 'Deny', kind: 'reject_once' },
      ],
    }, 'perm-default-1')
    const afterDefaultReqs = emitted.filter(m => m.type === 'control_request') as Array<{ request_id: string; request: Record<string, unknown> }>
    expect(afterDefaultReqs).toHaveLength(4)
    expect(afterDefaultReqs[3]!.request.tool_name).toBe('Bash')
    expect(afterDefaultReqs[3]!.request.subagent_name).toBe('t05-old-reduction')
    expect(conv.respond(afterDefaultReqs[3]!.request_id, true)).toBe(true)

    promptResolvers.pop()?.({ stopReason: 'end_turn', usage: { inputTokens: 100, outputTokens: 25 } })
    await conv.pendingTurnCompletion

    // Verify file-history-snapshot recorded the auto-approved sparse edit's pre-edit state
    const snapshotEntry = appended.find(e => e.type === 'file-history-snapshot') as {
      snapshot?: { trackedFileBackups?: Record<string, { backupFileName?: string | null }> }
    } | undefined
    expect(snapshotEntry).toBeDefined()
    const backups = snapshotEntry?.snapshot?.trackedFileBackups ?? {}
    expect(Object.keys(backups).some(key => key.endsWith('edited.txt'))).toBe(true)
  })

  test('WS Turbo (bypassPermissions) auto-approves subagent commands on initial launch and after mid-turn switch to Turbo, and restores approval prompts after leaving Turbo', async () => {
    const fake = await installFakeAgy(sandboxDir, 'ready')
    process.env.PATH = `${fake.binDir}:/usr/bin:/bin`
    const workDir = join(sandboxDir, 'work-turbo-ws')
    const appDataDir = join(sandboxDir, 'agy-appdata-turbo-ws')
    const prevAppDataDir = process.env.CC_HAHA_ANTIGRAVITY_APP_DATA_DIR
    process.env.CC_HAHA_ANTIGRAVITY_APP_DATA_DIR = appDataDir
    await mkdir(workDir, { recursive: true })
    const swarmDir = join(appDataDir, 'brain', 'native-session-1', '.system_generated', 'swarm')
    await mkdir(swarmDir, { recursive: true })
    await writeFile(join(swarmDir, 'members.json'), JSON.stringify({
      members: {
        't05-old-reduction': { conversation_id: 'child-conv-t05' },
      },
    }), 'utf8')

    const server = startServer(0, '127.0.0.1')
    const baseUrl = `http://127.0.0.1:${server.port}`
    const wsBaseUrl = `ws://127.0.0.1:${server.port}`

    let ws: WebSocket | undefined
    try {
      // 1. New Antigravity session created in Turbo (bypassPermissions)
      const createRes = await fetch(`${baseUrl}/api/sessions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          workDir,
          providerId: ANTIGRAVITY_PROVIDER_ID,
          modelId: ANTIGRAVITY_DEFAULT_MODEL,
          permissionMode: 'bypassPermissions',
        }),
      })
      expect(createRes.status).toBe(201)
      const { sessionId } = await createRes.json() as { sessionId: string }

      const received: ServerMessage[] = []
      ws = new WebSocket(`${wsBaseUrl}/ws/${sessionId}`)
      await new Promise<void>((resolve, reject) => {
        ws!.onopen = () => resolve()
        ws!.onerror = () => reject(new Error('WS failed to connect'))
      })
      ws.onmessage = (event) => {
        received.push(JSON.parse(String(event.data)) as ServerMessage)
      }
      const send = (msg: ClientMessage) => ws!.send(JSON.stringify(msg))

      // Turn 1 in Turbo: subagent run_command auto-approves with allow_once without emitting permission_request
      send({ type: 'user_message', content: 'Run team worker [swarm-subagent-perm]' })
      await waitUntil(() => received.some(m => m.type === 'message_complete'))

      expect(received.filter(m => m.type === 'permission_request')).toHaveLength(0)
      expect(received.some(m => m.type === 'tool_use_complete' && m.toolUseId === 'child-conv-t05:call_swarm_1')).toBe(true)
      expect(received.some(m => m.type === 'tool_result' && m.toolUseId === 'child-conv-t05:call_swarm_1')).toBe(true)

      const wireAfterTurn1 = await fake.readWire()
      const initialSpawns = wireAfterTurn1.filter(w => Array.isArray(w.argv))
      expect(initialSpawns).toHaveLength(1)
      expect(initialSpawns[0]?.argv).toEqual(['acp', '--process-per-session'])
      const initialPid = initialSpawns[0]!.pid
      const firstPermReply = wireAfterTurn1.find(w => w.id === 'perm-swarm-1')
      expect(firstPermReply?.result).toEqual({ outcome: { outcome: 'selected', optionId: 'allow_once_swarm' } })

      // 2. Leave Turbo -> default applies IN-PROCESS (same PID, zero restart) and restores subagent approval card
      send({ type: 'set_permission_mode', mode: 'default' })
      await waitUntil(() => received.some(m => m.type === 'permission_mode_changed' && m.mode === 'default'))
      expect((await fake.readWire()).filter(w => Array.isArray(w.argv))).toHaveLength(1)

      const completionsBeforeDefault = received.filter(m => m.type === 'message_complete').length
      send({ type: 'user_message', content: 'Run team worker in default [swarm-subagent-perm]' })
      await waitUntil(() => received.some(m => m.type === 'permission_request'))

      const defaultPerm = received.find(m => m.type === 'permission_request') as Extract<ServerMessage, { type: 'permission_request' }>
      expect(defaultPerm.toolName).toBe('Bash')
      expect(defaultPerm.subagentName).toBe('t05-old-reduction')

      // 3. Mid-turn switch from default -> Turbo applies IMMEDIATELY in-process without restarting the subprocess,
      // while the approval card already on screen remains pending until answered.
      send({ type: 'set_permission_mode', mode: 'bypassPermissions' })
      await waitUntil(() => received.some(m => m.type === 'permission_mode_changed' && m.mode === 'bypassPermissions'))
      expect((await fake.readWire()).filter(w => Array.isArray(w.argv))).toHaveLength(1)

      send({ type: 'permission_response', requestId: defaultPerm.requestId, allowed: true })
      await waitUntil(() => received.filter(m => m.type === 'message_complete').length > completionsBeforeDefault)

      // 4. Subsequent turn after switching back to Turbo auto-approves subagent commands on the SAME PID with zero new permission_request cards
      const permCountBeforeTurbo2 = received.filter(m => m.type === 'permission_request').length
      const completionsBeforeTurbo2 = received.filter(m => m.type === 'message_complete').length
      send({ type: 'user_message', content: 'Run team worker after Turbo switch [swarm-subagent-perm]' })
      await waitUntil(() => received.filter(m => m.type === 'message_complete').length > completionsBeforeTurbo2)

      expect(received.filter(m => m.type === 'permission_request')).toHaveLength(permCountBeforeTurbo2)
      const wireFinal = await fake.readWire()
      expect(wireFinal.filter(w => Array.isArray(w.argv))).toHaveLength(1)
      const permReplies = wireFinal.filter(w => w.pid === initialPid && w.id === 'perm-swarm-1')
      expect(permReplies.at(-1)?.result).toEqual({ outcome: { outcome: 'selected', optionId: 'allow_once_swarm' } })
    } finally {
      ws?.close()
      if (prevAppDataDir === undefined) delete process.env.CC_HAHA_ANTIGRAVITY_APP_DATA_DIR
      else process.env.CC_HAHA_ANTIGRAVITY_APP_DATA_DIR = prevAppDataDir
      await conversationService.stopAllSessionsAndWait(2_000)
      server.stop(true)
    }
  }, 20_000)

  test('current_mode_update while in virtual Turbo notifies onConfigOptionsUpdated so ConversationService stays synced even without WS clients', async () => {
    let onMessage: ((method: string, params: Record<string, unknown>, id?: string | number) => void) | undefined
    const acp = new AntigravityAcp(
      {
        set onMessage(handler: typeof onMessage) { onMessage = handler },
        get onMessage() { return onMessage },
        request: async () => ({}),
        reply: () => {},
        notify: () => true,
        close: () => {},
        end: () => {},
        isOpen: true,
        drained: Promise.resolve(),
        proc: { exited: Promise.resolve(0) },
      } as never,
      {
        sessionId: 'native-sync-1',
        modelId: 'gemini-4-neon',
        effortLevel: 'high',
        permissionMode: 'bypassPermissions',
        acpMode: 'default',
        launchedWithBypassPermissions: false,
        supportsImages: true,
        supportsHttpMcp: true,
        supportsSystemPromptAppend: true,
        supportsSessionClose: true,
        supportsNativeFork: false,
        authKey: 'test',
        authEpoch: 0,
        modeConfigId: 'mode',
        availableModels: [],
        availableEfforts: [],
        availableModes: ['default', 'accept-edits', 'auto', 'plan'],
        initialAvailableCommands: [],
      },
    )
    const configUpdates: Array<{ permissionMode?: string; runtimeChanged: boolean }> = []
    const emitted: Array<Record<string, unknown>> = []
    new AntigravityConversation(
      acp,
      msg => emitted.push(msg),
      async () => {},
      { onConfigOptionsUpdated: (cfg) => configUpdates.push(cfg) },
    )

    // Redundant default mode echo must NOT downgrade virtual Turbo
    onMessage?.('session/update', {
      sessionId: 'native-sync-1',
      update: { sessionUpdate: 'current_mode_update', currentModeId: 'default' },
    })
    expect(acp.permissionMode).toBe('bypassPermissions')
    expect(configUpdates).toHaveLength(0)

    // Agent-initiated /plan updates acp.permissionMode, emits status, and invokes onConfigOptionsUpdated
    onMessage?.('session/update', {
      sessionId: 'native-sync-1',
      update: { sessionUpdate: 'current_mode_update', currentModeId: 'plan' },
    })
    expect(acp.permissionMode).toBe('plan')
    expect(emitted).toContainEqual({ type: 'system', subtype: 'status', status: null, permissionMode: 'plan' })
    expect(configUpdates).toEqual([
      expect.objectContaining({ permissionMode: 'plan', runtimeChanged: false }),
    ])
  })

  test('manual /compact drops context usage when agy reports pre-compact CHECKPOINT summarization usage_update or omits usage_update, while preserving authoritative post-compact updates', async () => {
    // Case 1: Real agy 1.5.27 behavior — Turn 1 establishes baseline (~26K), Turn 2 grows context to 49% (508,514 / 1,048,576),
    // and /compact emits usage_update with the CHECKPOINT summarization call's totalTokens (512,967 = 49%!).
    const createHarness = (options: {
      sessionId?: string
      initialContextUsage?: { used?: number; size?: number }
      antigravityAppDataDir?: string
      onPrompt: (prompt: Array<Record<string, unknown>>, notify: (update: Record<string, unknown>) => void) => Promise<Record<string, unknown>>
    }) => {
      let onMessage: ((method: string, params: Record<string, unknown>, id?: string | number) => void) | undefined
      const nativeSessionId = options.sessionId ?? 'native-compact-ctx-1'
      const notify = (update: Record<string, unknown>) => {
        onMessage?.('session/update', { sessionId: nativeSessionId, update })
      }
      const acp = {
        sessionId: nativeSessionId,
        modelId: 'gemini-4-neon',
        supportsImages: true,
        isOpen: true,
        initialAvailableCommands: [],
        initialContextUsage: options.initialContextUsage,
        launchedWithBypassPermissions: false,
        permissionMode: 'default' as const,
        drained: Promise.resolve(),
        set onMessage(handler: typeof onMessage) { onMessage = handler },
        get onMessage() { return onMessage },
        prompt: (prompt: Array<Record<string, unknown>>) => options.onPrompt(prompt, notify),
        reply: () => true,
        cancel: () => true,
        end: () => {},
        close: () => {},
      }
      const emitted: Array<Record<string, unknown>> = []
      const snapshotOnBoundary: Array<Record<string, unknown>> = []
      const conv = new AntigravityConversation(
        acp as unknown as ConstructorParameters<typeof AntigravityConversation>[0],
        (msg) => {
          emitted.push(msg)
          if (msg.type === 'system' && msg.subtype === 'compact_boundary') {
            snapshotOnBoundary.push(conv.getContextUsageSnapshot())
          }
        },
        async () => {},
        {
          ...(options.antigravityAppDataDir ? { antigravityAppDataDir: options.antigravityAppDataDir } : {}),
        },
      )
      return { conv, emitted, snapshotOnBoundary, notify }
    }

    let turnIndex = 0
    const case1 = createHarness({
      onPrompt: async (prompt, notify) => {
        turnIndex += 1
        const text = String(prompt[0]?.text ?? '')
        if (turnIndex === 1) {
          // Turn 1: initial baseline ~25,809 (25,814 - ceil(15/3.5)=5)
          notify({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Initial reply' } })
          notify({ sessionUpdate: 'usage_update', used: 25_814, size: 1_048_576 })
          return { stopReason: 'end_turn', usage: { inputTokens: 25_814, outputTokens: 500, totalTokens: 26_314 } }
        }
        if (turnIndex === 2) {
          // Turn 2: context grows to 49% (508,514 / 1,048,576)
          notify({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Heavy analysis done' } })
          notify({ sessionUpdate: 'usage_update', used: 508_514, size: 1_048_576 })
          return {
            stopReason: 'end_turn',
            usage: { inputTokens: 2_406, cachedReadTokens: 505_181, outputTokens: 927, totalTokens: 508_514 },
          }
        }
        if (text === '/compact') {
          // Real agy 1.5.27 CHECKPOINT summarization usage_update & result.usage:
          // input + cache_read = pre-compact 509,424; output = 3,543 (thought = 65, summary = 3,478) -> total = 512,967 (49%!)
          notify({ sessionUpdate: 'usage_update', used: 512_967, size: 1_048_576 })
          return {
            stopReason: 'end_turn',
            usage: {
              inputTokens: 3_132,
              cachedReadTokens: 506_292,
              outputTokens: 3_543,
              thoughtTokens: 65,
              totalTokens: 512_967,
            },
          }
        }
        return { stopReason: 'end_turn', usage: { inputTokens: 0, outputTokens: 0 } }
      },
    })

    expect(case1.conv.send([{ type: 'text', text: 'Start task here' }], 'u-1')).toBe(true)
    await case1.conv.pendingTurnCompletion
    expect(case1.conv.send([{ type: 'text', text: 'Do heavy analysis' }], 'u-2')).toBe(true)
    await case1.conv.pendingTurnCompletion
    expect(case1.conv.getContextUsageSnapshot()).toMatchObject({ totalTokens: 508_514, percentage: 48 })

    expect(case1.conv.send([{ type: 'text', text: '/compact' }], 'u-3')).toBe(true)
    await case1.conv.pendingTurnCompletion

    // compact_boundary must preserve pre_tokens (508,514) AND context snapshot must ALREADY be compacted
    // at the exact moment compact_boundary is emitted so the UI's forced refresh reads the new value.
    const boundary = case1.emitted.find(m => m.type === 'system' && m.subtype === 'compact_boundary')
    expect(boundary?.compact_metadata).toEqual({ trigger: 'manual', pre_tokens: 508_514 })
    expect(case1.snapshotOnBoundary).toHaveLength(1)
    // baseline (25,809) + responseOutput (3,543 - 65 = 3,478) = 29,287 (~3% of 1,048,576)
    expect(case1.snapshotOnBoundary[0]).toMatchObject({
      totalTokens: 29_287,
      maxTokens: 1_048_576,
      percentage: 3,
    })
    expect(case1.conv.getContextUsageSnapshot()).toMatchObject({
      totalTokens: 29_287,
      percentage: 3,
    })

    // Case 2: Fallback /compact where agy sends NO usage_update and zero prompt usage,
    // but writes a CHECKPOINT step to native transcript.jsonl.
    const appDataDir = join(sandboxDir, 'compact-fallback-agy')
    const fallbackSessionId = 'native-compact-fallback-1'
    const logsDir = join(appDataDir, 'brain', fallbackSessionId, '.system_generated', 'logs')
    await mkdir(logsDir, { recursive: true })
    const transcriptFile = join(logsDir, 'transcript.jsonl')
    await writeFile(
      transcriptFile,
      [
        JSON.stringify({ step_index: 0, source: 'USER_EXPLICIT', type: 'USER_INPUT', status: 'DONE', content: 'Init' }),
        JSON.stringify({ step_index: 1, type: 'PLANNER_RESPONSE', status: 'DONE', model: 'gemini-4-neon-xhigh', input_tokens: 24_002, output_tokens: 400 }),
        JSON.stringify({ step_index: 50, type: 'PLANNER_RESPONSE', status: 'DONE', model: 'gemini-4-neon-xhigh', input_tokens: 2_000, cache_read_tokens: 500_000, output_tokens: 800 }),
      ].join('\n') + '\n',
      'utf8',
    )
    const case2 = createHarness({
      sessionId: fallbackSessionId,
      antigravityAppDataDir: appDataDir,
      initialContextUsage: { used: 502_800, size: 1_048_576 },
      onPrompt: async () => {
        await appendFile(
          transcriptFile,
          JSON.stringify({
            step_index: 52,
            source: 'SYSTEM',
            type: 'CHECKPOINT',
            status: 'DONE',
            content: 'Summary '.repeat(500),
          }) + '\n',
          'utf8',
        )
        // Zero usage_update emitted!
        return { stopReason: 'end_turn', usage: { inputTokens: 0, outputTokens: 0 } }
      },
    })
    expect(case2.conv.getContextUsageSnapshot()).toMatchObject({ totalTokens: 502_800, percentage: 48 })
    expect(case2.conv.send([{ type: 'text', text: '/compact' }], 'u-fb')).toBe(true)
    await case2.conv.pendingTurnCompletion
    // baseline (24,000) + ceil(4000 / 4 = 1000) = 25,000 -> 2%
    expect(case2.conv.getContextUsageSnapshot()).toMatchObject({ totalTokens: 25_000, percentage: 2 })

    // Case 3: `/compact <follow-up>` runs CHECKPOINT (stale 512,967) then answers with a real post-compact PLANNER_RESPONSE (33,299)
    let case3Turn = 0
    const case3 = createHarness({
      sessionId: 'native-compact-followup-1',
      onPrompt: async (_prompt, notify) => {
        case3Turn += 1
        if (case3Turn === 1) {
          notify({ sessionUpdate: 'usage_update', used: 26_000, size: 1_048_576 })
          return { stopReason: 'end_turn', usage: { inputTokens: 26_000, outputTokens: 200 } }
        }
        if (case3Turn === 2) {
          notify({ sessionUpdate: 'usage_update', used: 508_514, size: 1_048_576 })
          return { stopReason: 'end_turn', usage: { inputTokens: 2_406, cachedReadTokens: 505_181, outputTokens: 927 } }
        }
        // Compact + immediate answer
        notify({ sessionUpdate: 'usage_update', used: 512_967, size: 1_048_576 })
        notify({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Continuing after compact.' } })
        notify({ sessionUpdate: 'usage_update', used: 33_299, size: 1_048_576 })
        return {
          stopReason: 'end_turn',
          usage: { inputTokens: 35_680, cachedReadTokens: 506_292, outputTokens: 4_294, totalTokens: 546_266 },
        }
      },
    })
    expect(case3.conv.send([{ type: 'text', text: 'Hi' }], 'u-c3-1')).toBe(true)
    await case3.conv.pendingTurnCompletion
    expect(case3.conv.send([{ type: 'text', text: 'Grow' }], 'u-c3-2')).toBe(true)
    await case3.conv.pendingTurnCompletion
    expect(case3.conv.send([{ type: 'text', text: '/compact keep going' }], 'u-c3-3')).toBe(true)
    await case3.conv.pendingTurnCompletion
    expect(case3.conv.getContextUsageSnapshot()).toMatchObject({ totalTokens: 33_299, percentage: 3 })

    // Case 4: Future agy that directly sends authoritative post-compact usage_update (30,500) alongside summarization result.usage (512,967)
    let case4Turn = 0
    const case4 = createHarness({
      sessionId: 'native-compact-future-agy-1',
      onPrompt: async (_prompt, notify) => {
        case4Turn += 1
        if (case4Turn === 1) {
          notify({ sessionUpdate: 'usage_update', used: 26_000, size: 1_048_576 })
          return { stopReason: 'end_turn', usage: { inputTokens: 26_000, outputTokens: 200 } }
        }
        if (case4Turn === 2) {
          notify({ sessionUpdate: 'usage_update', used: 508_514, size: 1_048_576 })
          return { stopReason: 'end_turn', usage: { inputTokens: 2_406, cachedReadTokens: 505_181, outputTokens: 927 } }
        }
        notify({ sessionUpdate: 'usage_update', used: 30_500, size: 1_048_576 })
        return {
          stopReason: 'end_turn',
          usage: { inputTokens: 3_132, cachedReadTokens: 506_292, outputTokens: 3_543, thoughtTokens: 65, totalTokens: 512_967 },
        }
      },
    })
    expect(case4.conv.send([{ type: 'text', text: 'Hi' }], 'u-c4-1')).toBe(true)
    await case4.conv.pendingTurnCompletion
    expect(case4.conv.send([{ type: 'text', text: 'Grow' }], 'u-c4-2')).toBe(true)
    await case4.conv.pendingTurnCompletion
    expect(case4.conv.send([{ type: 'text', text: '/compact' }], 'u-c4-3')).toBe(true)
    await case4.conv.pendingTurnCompletion
    expect(case4.conv.getContextUsageSnapshot()).toMatchObject({ totalTokens: 30_500, percentage: 3 })

    // Case 5: Mid-turn auto-compaction CHECKPOINT updates live context usage before the next PLANNER_RESPONSE finishes
    const autoSessionId = 'native-auto-compact-live-1'
    const autoLogsDir = join(appDataDir, 'brain', autoSessionId, '.system_generated', 'logs')
    await mkdir(autoLogsDir, { recursive: true })
    const autoTranscriptFile = join(autoLogsDir, 'transcript.jsonl')
    await writeFile(
      autoTranscriptFile,
      [
        JSON.stringify({ step_index: 0, source: 'USER_EXPLICIT', type: 'USER_INPUT', status: 'DONE', content: 'Init' }),
        JSON.stringify({ step_index: 1, type: 'PLANNER_RESPONSE', status: 'DONE', model: 'gemini-4-neon-xhigh', input_tokens: 25_811, output_tokens: 400 }),
      ].join('\n') + '\n',
      'utf8',
    )
    let resolveAutoTurn!: (v: Record<string, unknown>) => void
    const case5 = createHarness({
      sessionId: autoSessionId,
      antigravityAppDataDir: appDataDir,
      initialContextUsage: { used: 510_393, size: 1_048_576 },
      onPrompt: () => new Promise(resolve => { resolveAutoTurn = resolve }),
    })
    expect(case5.conv.send([{ type: 'text', text: 'Continue long task' }], 'u-c5-1')).toBe(true)
    // Simulate agy auto-compacting mid-turn: emits CHECKPOINT usage_update (523,349 = 50%) and flushes CHECKPOINT step to transcript.jsonl
    case5.notify({ sessionUpdate: 'usage_update', used: 523_349, size: 1_048_576 })
    await appendFile(
      autoTranscriptFile,
      JSON.stringify({
        step_index: 703,
        source: 'SYSTEM',
        type: 'CHECKPOINT',
        status: 'DONE',
        input_tokens: 6_701,
        cache_read_tokens: 509_129,
        output_tokens: 7_519,
        content: 'Auto compacted summary',
      }) + '\n',
      'utf8',
    )
    // Live poll while next PLANNER_RESPONSE is still thinking drops from 50% to ~3% (baseline 25,809 + 7,519 = 33,328)
    expect(case5.conv.getContextUsageSnapshot()).toMatchObject({ totalTokens: 33_328, percentage: 3 })
    // When the post-compact PLANNER_RESPONSE finishes, live usage_update snaps to exact 35,627
    case5.notify({ sessionUpdate: 'usage_update', used: 35_627, size: 1_048_576 })
    resolveAutoTurn({ stopReason: 'end_turn', usage: { inputTokens: 34_956, outputTokens: 671 } })
    await case5.conv.pendingTurnCompletion
    expect(case5.conv.getContextUsageSnapshot()).toMatchObject({ totalTokens: 35_627, percentage: 3 })

    // Case 6: Resumed session ending on a CHECKPOINT where agy replays initialContextUsage=512,967 (49%)
    const resumedSessionId = 'native-compact-resumed-1'
    const resumedLogsDir = join(appDataDir, 'brain', resumedSessionId, '.system_generated', 'logs')
    await mkdir(resumedLogsDir, { recursive: true })
    await writeFile(
      join(resumedLogsDir, 'transcript.jsonl'),
      [
        JSON.stringify({ step_index: 0, source: 'USER_EXPLICIT', type: 'USER_INPUT', status: 'DONE', content: 'Init' }),
        JSON.stringify({ step_index: 1, type: 'PLANNER_RESPONSE', status: 'DONE', model: 'gemini-4-neon-xhigh', input_tokens: 25_811, output_tokens: 400 }),
        JSON.stringify({ step_index: 998, type: 'PLANNER_RESPONSE', status: 'DONE', model: 'gemini-4-neon-xhigh', input_tokens: 2_406, cache_read_tokens: 505_181, output_tokens: 927 }),
        JSON.stringify({ step_index: 1000, source: 'SYSTEM', type: 'CHECKPOINT', status: 'DONE', input_tokens: 3_132, cache_read_tokens: 506_292, output_tokens: 3_543, content: 'Summary' }),
      ].join('\n') + '\n',
      'utf8',
    )
    const case6 = createHarness({
      sessionId: resumedSessionId,
      antigravityAppDataDir: appDataDir,
      initialContextUsage: { used: 512_967, size: 1_048_576 },
      onPrompt: async () => ({ stopReason: 'end_turn' }),
    })
    // Reconciles stale replayed CHECKPOINT usage (49%) to baseline (25,809) + summary (3,543) = 29,352 (3%)
    expect(case6.conv.getContextUsageSnapshot()).toMatchObject({
      totalTokens: 29_352,
      maxTokens: 1_048_576,
      percentage: 3,
    })
  })
})

async function waitUntil(predicate: () => boolean | Promise<boolean>, timeoutMs = 8_000): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (await predicate()) return
    await new Promise(resolve => setTimeout(resolve, 15))
  }
  throw new Error('Timed out waiting for condition')
}
