/**
 * Scenarios only a scripted model can assert deterministically.
 *
 * The shared live catalog checks what a user sees. These add what only the upstream
 * side can see — what the CLI actually sent back to the model after a tool ran — and
 * the failure paths a real provider cannot be made to produce on demand.
 */

import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'

import { PROVIDER_PRESETS } from '../../../src/server/config/providerPresets'
import type { CollaborationMessage, CollaborationSnapshot, CollaborationState } from '../../../src/server/services/sessionCollaborationService'
import { formatSessionCollaborationPrompt } from '../../../src/utils/sessionCollaborationEnvelope'
import type { SessionSocket } from '../agent-flow/execute'
import type { LiveScenarioRunner } from '../agent-flow/live'
import { LIVE_AGENT_FLOW_SCENARIOS } from '../agent-flow/liveScenarios'
import { MOCK_IMAGE_PNG_BASE64, type MockLlmServer, type RecordedRequest } from './server'
import {
  GOOGLE_ADC_QUOTA_PROJECT_MESSAGE,
  GOOGLE_ADC_QUOTA_PROJECT_TRIGGER,
  KIMI_USAGE_LIMIT_MESSAGE,
  KIMI_USAGE_LIMIT_TRIGGER,
  PROMPT_TOO_LONG_TRIGGER,
  RELAY_OVERFLOW_TRIGGER,
  UPSTREAM_ERROR_MESSAGE,
  UPSTREAM_ERROR_TRIGGER,
  UPSTREAM_REFUSAL_TRIGGER,
} from './scriptedModel'
import { createScheduleInput, newScheduleDraft } from '../../../mobile/src/core/scheduleDraft'
import { runGlobPermissions } from './globPermissions'
import { runNotebookReadGuards } from './notebookReadGuards'
import { runWorktreeSession } from './worktreeSession'

export type MockAgentScenario = { id: string; title: string }

export const MOCK_ONLY_SCENARIOS: readonly MockAgentScenario[] = [
  { id: 'mock-provider-subagent-model', title: 'Provider JSON subagent models survive save and reach real child requests in new sessions' },
  { id: 'mock-worktree-session', title: 'Enter/ExitWorktree synchronizes the same turn, reconnect, Git and persisted session without changing other sessions' },
  { id: 'mock-glob-absolute-permissions', title: 'Absolute Glob roots require approval and denied enumeration recovers on the next workspace turn' },
  { id: 'mock-read-pagination', title: 'Repeated Read returns a pagination hint to the model before the next page' },
  { id: 'mock-notebook-read-guards', title: 'Notebook edits reject unread and concurrently modified files, then recover after a fresh read' },
  { id: 'mock-project-additional-directories', title: 'Project directory snapshots grant real CLI file access only to newly created tasks' },
  { id: 'mock-cold-permission-switch', title: 'A cold permission switch reaches the real CLI before its first tool call' },
  { id: 'mock-live-permission-switch', title: 'A permission switch during a running turn applies to the real CLI\'s next tool call' },
  { id: 'mock-team-task-owner', title: 'Real task tools reject an unknown teammate and recover with a valid assignment' },
  { id: 'mock-openrouter-required-thinking', title: 'OpenRouter Claude defaults preserve compatible thinking and effort through the real CLI' },
  { id: 'mock-deepseek-web-search', title: 'DeepSeek standalone search returns summaries through the real CLI to the model' },
  { id: 'mock-mcp-late-reconnect', title: 'Reconnect a late-starting MCP service into an already running CLI session' },
  { id: 'mock-session-delegation-review', title: 'Real CLI yields for model allocation and starts a child only after UI confirmation' },
  { id: 'mock-session-message-handoff', title: 'A completed conversation runs a peer handoff in the background while a stopped conversation waits for user input' },
  { id: 'mock-scheduled-task-roundtrip', title: 'Real CLI creates a desktop schedule and reads a persisted execution result through the scheduled task tool' },
  { id: 'mock-scheduled-task-session-resume', title: 'Desktop scheduler resumes the actual original CLI conversation and persists scheduled provenance' },
  { id: 'mock-scheduled-task-default-runtime', title: 'A task-page new conversation without model overrides runs on the active custom provider' },
  { id: 'mock-scheduled-task-native-runtime', title: 'A mobile schedule using native API-key settings completes through the real CLI' },
  {
    id: 'mock-image-provider-protocols',
    title: 'Configured image protocols generate and edit real files through the CLI and return their paths to the model',
  },
  {
    id: 'mock-tool-result-roundtrip',
    title: 'A shell tool runs for real and its output goes back to the model',
  },
  {
    id: 'mock-denied-tool-reaches-model',
    title: 'A denied tool call reaches the model as an error result',
  },
  {
    id: 'mock-interrupt-closes-upstream',
    title: 'Stopping a streaming reply closes the upstream connection instead of letting it run on',
  },
  {
    id: 'mock-stop-question-compact-recovers',
    title: 'Cancel a question, compact with visible progress, reconnect, and complete another turn',
  },
  {
    id: 'mock-upstream-error-recovers',
    title: 'Upstream errors preserve billing and authentication guidance and the next turn still works',
  },
  {
    id: 'mock-provider-monthly-quota',
    title: 'An OpenAI-compatible monthly quota error fails once and switching providers recovers the session',
  },
  {
    id: 'mock-provider-invalid-key',
    title: 'An explicitly invalid saved provider key fails once and switching providers recovers the session',
  },
  {
    id: 'mock-prompt-too-long-compacts',
    title: 'A history the provider rejects as too long is compacted and retried instead of ending the turn',
  },
  {
    id: 'mock-relay-overflow-compacts',
    title: 'A relay-wrapped overflow in a provider\'s own wording, with no token counts, is compacted and retried without burning retries',
  },
  {
    id: 'mock-provider-refusal-recovers',
    title: 'A third-party refusal names the selected model without changing provider and the next turn still works',
  },
]

/** Every live scenario plus the mock-only ones. */
export const MOCK_AGENT_SCENARIOS: readonly MockAgentScenario[] = [
  ...LIVE_AGENT_FLOW_SCENARIOS.map(({ id, title }) => ({ id, title })),
  ...MOCK_ONLY_SCENARIOS,
]

type ToolResultBlock = { type: 'tool_result'; tool_use_id?: string; content?: unknown; is_error?: boolean }

/** tool_result blocks the CLI sent upstream after `since`. */
export function toolResultsSentUpstream(requests: readonly RecordedRequest[], since = 0): ToolResultBlock[] {
  const found: ToolResultBlock[] = []
  for (const request of requests.slice(since)) {
    const messages = request.body.messages ?? []
    const last = messages[messages.length - 1]
    if (last?.role !== 'user' || !Array.isArray(last.content)) continue
    for (const block of last.content) {
      if (block.type === 'tool_result') found.push(block as ToolResultBlock)
    }
  }
  return found
}

export async function waitForCollaborationTool(
  socket: SessionSocket, tool: string, start: number, timeoutMs: number,
  requests: readonly RecordedRequest[], since: number,
) {
  // A child's background report can finish a turn on the sender after we send
  // our prompt. Only accept completion after this tool's own result frame.
  let toolUseId: string | undefined
  let sawResult = false
  await socket.waitFor(message => {
    if (message.type === 'content_start' && message.toolName === tool && typeof message.toolUseId === 'string') {
      toolUseId = message.toolUseId
    }
    if (message.type === 'tool_result' && toolUseId && message.toolUseId === toolUseId) sawResult = true
    return sawResult && message.type === 'message_complete'
  }, timeoutMs, `${tool} result and completion`, start)
  const result = toolResultsSentUpstream(requests, since).find(block => block.tool_use_id === toolUseId)
  if (!result) throw new Error(`${tool} produced no tool result`)
  return result
}

function contentText(content: unknown): string {
  if (typeof content === 'string') return content
  if (Array.isArray(content)) {
    return content.map((block) => (block && typeof block === 'object' && 'text' in block ? String(block.text) : '')).join('')
  }
  return ''
}

function streamedText(messages: ReadonlyArray<{ type: string; text?: unknown }>) {
  return messages.filter((message) => message.type === 'content_delta').map((message) => String(message.text ?? '')).join('')
}

export function createMockOnlyRunners(
  requests: readonly RecordedRequest[],
  imageRequests: MockLlmServer['imageRequests'] = [],
  searchRequests: MockLlmServer['searchRequests'] = [],
): Record<string, LiveScenarioRunner> {
  return {
    async 'mock-provider-subagent-model'(ctx) {
      const endpoint = `${ctx.baseUrl}/api/providers`
      const settingsPath = join(ctx.configDir, 'cc-haha', 'settings.json')
      const originalSettings = existsSync(settingsPath) ? readFileSync(settingsPath, 'utf8') : undefined
      const providers = await (await fetch(endpoint)).json() as { activeId: string | null }
      const request = async (method: string, route: string, body?: unknown) => {
        const response = await fetch(`${endpoint}/${route}`, {
          method, headers: { 'Content-Type': 'application/json' },
          ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        })
        if (!response.ok) throw new Error(`Provider ${route} failed: ${response.status} ${await response.text()}`)
        return response.json()
      }
      try {
        await request('POST', `${ctx.target.providerId}/activate`)
        for (const override of ['mock-subagent-model', 'inherit', '']) {
          const settings = await request('GET', 'settings') as { env?: Record<string, string> }
          await request('PUT', `settings?expectedActiveProviderId=${ctx.target.providerId}`, {
            ...settings, env: { ...settings.env, CLAUDE_CODE_SUBAGENT_MODEL: override },
          })
          await request('PUT', ctx.target.providerId, { notes: 'Saved through the provider editor' })
          const persisted = await request('GET', 'settings') as { env: Record<string, string> }
          if (persisted.env.CLAUDE_CODE_SUBAGENT_MODEL !== override) throw new Error('Provider save discarded the subagent model')
          const sessionId = await ctx.createSession()
          const socket = await ctx.openSocket(sessionId)
          try {
            ctx.pinRuntime(socket)
            const since = requests.length
            socket.send({ type: 'user_message', content: `MOCK_TEAM_OWNER ${JSON.stringify({
              tool: 'Agent', input: { subagent_type: 'general-purpose', description: 'Verify saved subagent model', prompt: 'Return a short deterministic fixture reply.' },
            })}` })
            await socket.waitFor(message => message.type === 'message_complete', ctx.stepTimeoutMs, 'saved subagent model turn')
            const selected = !override || override === 'inherit' ? ctx.target.modelId : override
            const isChild = (item: RecordedRequest) => {
              const content = item.body.messages?.findLast(message => message.role === 'user')?.content
              return typeof content === 'string'
                ? content === 'Return a short deterministic fixture reply.'
                : content?.some(block => block.type === 'text' && block.text === 'Return a short deterministic fixture reply.')
            }
            const agentRequests = requests.slice(since).filter(item => (item.body.tools?.length ?? 0) > 0)
            const childRequests = agentRequests.filter(isChild)
            if (!childRequests.length || childRequests.some(item => item.body.model !== selected)) throw new Error(`Child requests did not use saved subagent model ${selected}`)
            if (!agentRequests.some(item => !isChild(item)) || agentRequests.filter(item => !isChild(item)).some(item => item.body.model !== ctx.target.modelId)) throw new Error('Subagent override changed the parent model')
            if (!toolResultsSentUpstream(requests, since).some(result => !result.is_error && contentText(result.content).includes('agentId:'))) {
              throw new Error('The real Agent did not return its result to the parent')
            }
          } finally {
            socket.close()
            await fetch(`${ctx.baseUrl}/api/sessions/${sessionId}`, { method: 'DELETE' })
          }
        }
      } finally {
        await request('POST', providers.activeId ? `${providers.activeId}/activate` : 'official')
        if (originalSettings !== undefined) writeFileSync(settingsPath, originalSettings)
        else rmSync(settingsPath, { force: true })
      }
    },
    'mock-worktree-session': ctx => runWorktreeSession(ctx, () => toolResultsSentUpstream(requests)),
    'mock-glob-absolute-permissions': ctx => runGlobPermissions(ctx, () => toolResultsSentUpstream(requests)),
    'mock-read-pagination': async ctx => {
      const socket = await ctx.openSocket(await ctx.createSession())
      const file = join(ctx.workRoot, 'read-pagination.txt')
      const row = (n: number) => `PAGE_ROW_${String(n).padStart(3, '0')}_END`
      try {
        writeFileSync(file, Array.from({ length: 1500 }, (_, i) => row(i + 1)).join('\n'))
        ctx.pinRuntime(socket)
        const since = requests.length
        const start = socket.messages.length
        socket.send({ type: 'user_message', content: `MOCK_READ_PAGINATION ${JSON.stringify(file)}` })
        const end = await socket.waitFor(frame => ['message_complete', 'error', 'permission_request'].includes(frame.type),
          ctx.stepTimeoutMs, 'Read pagination turn completes', start)
        assert.equal(end.type, 'message_complete')
        const results = toolResultsSentUpstream(requests, since)
        assert.equal(results.length, 3)
        assert.ok(results.every(result => !result.is_error))
        const [first, hint, next] = results.map(result => contentText(result.content))
        const rows = (page: string) => page.match(/PAGE_ROW_\d+_END/g)
        assert.deepEqual(rows(first!), Array.from({ length: 80 }, (_, i) => row(i + 1)))
        assert.match(hint!, /File unchanged since last read/)
        assert.match(hint!, /offset=81/)
        assert.doesNotMatch(hint!, /PAGE_ROW_/)
        assert.deepEqual(rows(next!), Array.from({ length: 80 }, (_, i) => row(i + 81)))
      } finally {
        socket.close()
        rmSync(file, { force: true })
      }
    },
    'mock-notebook-read-guards': ctx => runNotebookReadGuards(ctx, () => toolResultsSentUpstream(requests)),
    async 'mock-project-additional-directories'(ctx) {
      rmSync(join(ctx.artifactDir, 'project-directories.json'), { force: true })
      const directory = mkdtempSync(join(dirname(ctx.workRoot), 'cc-haha-auxiliary 数据 files-'))
      const endpoint = `${ctx.baseUrl}/api/desktop-ui/preferences/project-directories`
      const update = async (additionalDirectories: string[]) => {
        const response = await fetch(endpoint, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ workDir: ctx.workRoot, additionalDirectories }) })
        if (!response.ok) throw new Error(`Project directory save failed: ${response.status} ${await response.text()}`)
      }
      const sockets = []
      try {
        const original = await ctx.createSession()
        await update([directory])
        const created = await ctx.createSession()
        await update([])
        const allowedPath = join(directory, 'allowed.txt')
        const current = await ctx.openSocket(created)
        sockets.push(current)
        ctx.pinRuntime(current)
        current.send({ type: 'set_permission_mode', mode: 'acceptEdits' })
        for (const [tool, input] of [
          ['Write', { file_path: allowedPath, content: 'AUXILIARY_DIRECTORY_REACHED_REAL_CLI' }],
          ['Read', { file_path: allowedPath }],
        ] as const) {
          const start = current.messages.length
          const since = requests.length
          current.send({ type: 'user_message', content: `MOCK_TEAM_OWNER ${JSON.stringify({ tool, input })}` })
          const settled = await current.waitFor(message => ['permission_request', 'message_complete', 'error'].includes(message.type), ctx.stepTimeoutMs, `auxiliary ${tool}`, start)
          if (settled.type !== 'message_complete' || !toolResultsSentUpstream(requests, since).some(result => !result.is_error && (tool !== 'Read' || contentText(result.content).includes('AUXILIARY_DIRECTORY_REACHED_REAL_CLI')))) {
            throw new Error(`Configured directory ${tool} did not execute inside acceptEdits scope: ${JSON.stringify(settled)}`)
          }
        }
        if (readFileSync(allowedPath, 'utf8') !== 'AUXILIARY_DIRECTORY_REACHED_REAL_CLI') throw new Error('Auxiliary write did not reach the real disk')
        const deniedPath = join(directory, 'old-task-must-not-write.txt')
        const old = await ctx.openSocket(original)
        sockets.push(old)
        ctx.pinRuntime(old)
        old.send({ type: 'set_permission_mode', mode: 'acceptEdits' })
        old.send({ type: 'user_message', content: `MOCK_TEAM_OWNER ${JSON.stringify({ tool: 'Write', input: { file_path: deniedPath, content: 'UNEXPECTED' } })}` })
        const permission = await old.waitFor(message => ['permission_request', 'message_complete', 'error'].includes(message.type), ctx.stepTimeoutMs, 'old session scope')
        if (permission.type !== 'permission_request') throw new Error(`An older task acquired new project directory access: ${JSON.stringify(permission)}`)
        old.send({ type: 'permission_response', requestId: permission.requestId, allowed: false })
        await old.waitFor(message => message.type === 'message_complete', ctx.stepTimeoutMs, 'old task denied tool')
        if (existsSync(deniedPath)) throw new Error('Old task wrote outside its saved scope')
        writeFileSync(join(ctx.artifactDir, 'project-directories.json'), JSON.stringify({ original, created, directory, allowedPath, deniedPath, primaryDirectory: ctx.workRoot, permissionMode: 'acceptEdits', newTaskReadWrite: true, oldTaskRequestedPermission: true }, null, 2))
      } finally {
        try {
          for (const socket of sockets) socket.close()
          await update([])
        } finally {
          rmSync(directory, { recursive: true, force: true })
        }
      }
    },
    async 'mock-cold-permission-switch'(ctx) {
      const sessionId = await ctx.createSession()
      const socket = await ctx.openSocket(sessionId)
      // Outside the workspace, but still inside the disposable config fixture.
      const target = join(ctx.configDir, `cold-permission-${sessionId}.txt`)
      const deniedTarget = join(ctx.configDir, `default-permission-${sessionId}.txt`)
      const writePrompt = (filePath: string) => `MOCK_TEAM_OWNER ${JSON.stringify({
        tool: 'Write', input: { file_path: filePath, content: 'PERMISSION_MODE_REACHED_CLI' },
      })}`
      try {
        ctx.pinRuntime(socket)
        socket.send({ type: 'set_permission_mode', mode: 'bypassPermissions' })
        socket.send({ type: 'prewarm_session' })
        const since = requests.length
        socket.send({ type: 'user_message', content: writePrompt(target) })
        const settled = await socket.waitFor(message =>
          ['permission_request', 'message_complete', 'error'].includes(message.type),
        ctx.stepTimeoutMs, 'first tool after cold permission switch')
        if (settled.type !== 'message_complete' || !existsSync(target) ||
          readFileSync(target, 'utf8') !== 'PERMISSION_MODE_REACHED_CLI' ||
          !toolResultsSentUpstream(requests, since).some(result => !result.is_error)) {
          throw new Error(`The bypass turn did not write without approval: ${JSON.stringify(settled)}`)
        }

        const resetStart = socket.messages.length
        socket.send({ type: 'set_permission_mode', mode: 'default' })
        await socket.waitFor(message => message.type === 'permission_mode_changed' && message.mode === 'default',
          ctx.stepTimeoutMs, 'return to default permission mode', resetStart)
        socket.send({ type: 'user_message', content: writePrompt(deniedTarget) })
        const request = await socket.waitFor(message => message.type === 'permission_request',
          ctx.stepTimeoutMs, 'default mode asks again', resetStart)
        socket.send({ type: 'permission_response', requestId: request.requestId, allowed: false })
        await socket.waitFor(message => message.type === 'message_complete',
          ctx.stepTimeoutMs, 'denied default-mode turn', resetStart)
        if (existsSync(deniedTarget)) throw new Error('Default mode unexpectedly kept bypass permissions')
      } finally { socket.close() }
    },
    async 'mock-live-permission-switch'(ctx) {
      const sessionId = await ctx.createSession()
      const socket = await ctx.openSocket(sessionId)
      // Outside the workspace, but still inside the disposable config fixture.
      const first = join(ctx.configDir, `live-permission-first-${sessionId}.txt`)
      const second = join(ctx.configDir, `live-permission-second-${sessionId}.txt`)
      try {
        ctx.pinRuntime(socket)
        const start = socket.messages.length
        socket.send({ type: 'user_message', content: `MOCK_WRITE_SEQUENCE ${JSON.stringify([
          { file_path: first, content: 'ASKED_UNDER_DEFAULT' },
          { file_path: second, content: 'WRITTEN_UNDER_BYPASS' },
        ])}` })
        const request = await socket.waitFor(message => ['permission_request', 'message_complete', 'error'].includes(message.type),
          ctx.stepTimeoutMs, 'default mode asks for the first write', start)
        if (request.type !== 'permission_request') throw new Error(`The first write did not ask under default mode: ${JSON.stringify(request)}`)

        // The turn is parked on that approval: switch without interrupting it.
        socket.send({ type: 'set_permission_mode', mode: 'bypassPermissions' })
        await socket.waitFor(message => message.type === 'permission_mode_changed' && message.mode === 'bypassPermissions',
          ctx.stepTimeoutMs, 'mid-turn switch confirmed by the CLI', start)
        if (socket.messages.slice(start).some(message => message.type === 'message_complete')) {
          throw new Error('The permission switch waited for the turn to end')
        }
        socket.send({ type: 'permission_response', requestId: request.requestId, allowed: true })
        await socket.waitFor(message => message.type === 'message_complete', ctx.stepTimeoutMs, 'turn after the mid-turn switch', start)

        const prompts = socket.messages.slice(start).filter(message => message.type === 'permission_request')
        if (prompts.length !== 1) throw new Error(`The write after the switch still asked: ${JSON.stringify(prompts)}`)
        if (!existsSync(first) || !existsSync(second) || readFileSync(second, 'utf8') !== 'WRITTEN_UNDER_BYPASS') {
          throw new Error('The writes around the mid-turn switch did not reach the real disk')
        }
      } finally { socket.close() }
    },
    async 'mock-team-task-owner'(ctx) {
      const sessionId = await ctx.createSession()
      const teamName = `owner-${sessionId}`
      const socket = await ctx.openSocket(sessionId)
      const turn = async (tool: string, input: Record<string, unknown>) => {
        const start = socket.messages.length
        socket.send({ type: 'user_message', content: `MOCK_TEAM_OWNER ${JSON.stringify({ tool, input })}` })
        const settled = await socket.waitFor(message => message.type === 'permission_request' || message.type === 'message_complete', ctx.stepTimeoutMs, `${tool} completion`, start)
        if (settled.type === 'permission_request') socket.send({ type: 'permission_response', requestId: settled.requestId, allowed: true, rule: 'agent-flow-mock' })
        await socket.waitFor(message => message.type === 'message_complete', ctx.stepTimeoutMs, `${tool} completion`, start)
      }
      try {
        ctx.pinRuntime(socket)
        await turn('TeamCreate', { team_name: teamName, description: 'Disposable ownership fixture' })
        await turn('TaskCreate', { subject: 'Fix Guide state', description: 'Fixture task' })
        const taskPath = join(ctx.configDir, 'tasks', teamName, '1.json')
        if (!existsSync(taskPath)) throw new Error('Real TeamCreate and TaskCreate did not persist the fixture task')
        const since = requests.length
        await turn('TaskUpdate', { taskId: '1', owner: 'patcher' })
        const rejected = toolResultsSentUpstream(requests, since).some(result => contentText(result.content).includes("No teammate named 'patcher'"))
        const unchanged = JSON.parse(readFileSync(taskPath, 'utf8'))
        if (!rejected || unchanged.owner || unchanged.status !== 'pending' || existsSync(join(ctx.configDir, 'teams', teamName, 'inboxes', 'patcher.json'))) {
          throw new Error('Unknown owner must reach the model as a rejected assignment without task or inbox mutation')
        }
        await turn('TaskUpdate', { taskId: '1', owner: 'team-lead' })
        if (JSON.parse(readFileSync(taskPath, 'utf8')).owner !== 'team-lead') throw new Error('The next turn must recover by assigning an existing team member')
      } finally { socket.close() }
    },
    async 'mock-openrouter-required-thinking'(ctx) {
      const preset = PROVIDER_PRESETS.find(candidate => candidate.id === 'openrouter')!
      const settingsUrl = `${ctx.baseUrl}/api/settings/user`
      const original = await (await fetch(settingsUrl)).json() as { alwaysThinkingEnabled?: boolean }
      const updateThinking = async (enabled: boolean) => {
        const response = await fetch(settingsUrl, {
          method: 'PUT', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ alwaysThinkingEnabled: enabled }),
        })
        if (!response.ok) throw new Error(`Updating fixture thinking failed: ${response.status}`)
      }
      let providerId: string | undefined
      try {
        const response = await fetch(`${ctx.baseUrl}/api/providers`, {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            presetId: preset.id, name: 'OpenRouter offline fixture', apiKey: 'mock-openrouter-key',
            baseUrl: ctx.target.host, apiFormat: preset.apiFormat, authStrategy: preset.authStrategy,
            models: preset.defaultModels,
          }),
        })
        if (!response.ok) throw new Error(`Creating OpenRouter fixture failed: ${response.status}`)
        providerId = ((await response.json()) as { provider: { id: string } }).provider.id
        await updateThinking(false)
        for (const modelId of [preset.defaultModels.sonnet, preset.defaultModels.opus, preset.defaultModels.haiku]) {
          const socket = await ctx.openSocket(await ctx.createSession())
          try {
            socket.send({ type: 'set_runtime_config', providerId, modelId, effortLevel: 'max' })
            const since = requests.length
            socket.send({ type: 'user_message', content: 'Reply with one short sentence.' })
            await socket.waitFor(message => message.type === 'message_complete', ctx.stepTimeoutMs, 'OpenRouter completion')
            if (socket.messages.some(message => message.type === 'error') || !streamedText(socket.messages).trim()) {
              throw new Error(`OpenRouter ${modelId} did not complete a reply`)
            }
            const sent = requests.slice(since).filter(request => request.stream && request.body.model === modelId)
            if (sent.length === 0) throw new Error(`No request preserved OpenRouter model ID ${modelId}`)
            for (const request of sent) {
              const body = request.body as typeof request.body & { thinking?: { type?: string }; output_config?: { effort?: string } }
              const isHaiku = modelId === preset.defaultModels.haiku
              const expectedThinking = isHaiku ? 'disabled' : 'adaptive'
              if (body.thinking?.type !== expectedThinking || (isHaiku && body.output_config?.effort !== 'high')) {
                throw new Error(`OpenRouter ${modelId} sent incompatible controls: ${JSON.stringify({ thinking: body.thinking, output: body.output_config })}`)
              }
            }
          } finally { socket.close() }
        }
      } finally {
        await updateThinking(original.alwaysThinkingEnabled !== false)
        if (providerId) await fetch(`${ctx.baseUrl}/api/providers/${providerId}`, { method: 'DELETE' })
      }
    },
    async 'mock-scheduled-task-default-runtime'(ctx) {
      const providers = await (await fetch(`${ctx.baseUrl}/api/providers`)).json() as { activeId: string | null }
      let taskId: string | undefined
      try {
        const activated = await fetch(`${ctx.baseUrl}/api/providers/${ctx.target.providerId}/activate`, { method: 'POST' })
        if (!activated.ok) throw new Error('Cannot activate the isolated mock provider')
        const response = await fetch(`${ctx.baseUrl}/api/scheduled-tasks`, {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ name: 'Default runtime fixture', prompt: 'Reply with Ready when you are.', folderPath: ctx.workRoot,
            execution: { kind: 'new-session' }, schedule: { kind: 'once', runAt: '2099-01-01T00:00:00Z', timeZone: 'UTC' } }),
        })
        if (!response.ok) throw new Error(`Task-page creation failed: ${response.status}`)
        const { task } = await response.json() as { task: { id: string; sourceSessionId?: string; providerId?: string; model?: string } }
        taskId = task.id
        if (task.sourceSessionId || task.providerId || task.model) throw new Error('Fixture must exercise omitted provider/model with no source conversation')
        const since = requests.length
        const started = await fetch(`${ctx.baseUrl}/api/scheduled-tasks/${taskId}/run`, { method: 'POST' })
        if (!started.ok) throw new Error(`Task start failed: ${started.status}`)
        const deadline = Date.now() + ctx.stepTimeoutMs
        let run: { status: string; sessionId?: string; output?: string; error?: string } | undefined
        do {
          const page = await (await fetch(`${ctx.baseUrl}/api/scheduled-tasks/${taskId}/runs?limit=5`)).json() as { runs: typeof run[] }
          run = page.runs[0]
          if (run && run.status !== 'running') break
          await Bun.sleep(50)
        } while (Date.now() < deadline)
        if (run?.status !== 'completed' || !run.sessionId || !run.output) throw new Error(`Default scheduled runtime did not complete: ${JSON.stringify(run)}`)
        if (!requests.slice(since).some(request => request.body.model === ctx.target.modelId)) throw new Error('Scheduled CLI did not reach the selected default model')
      } finally {
        if (taskId) await fetch(`${ctx.baseUrl}/api/scheduled-tasks/${taskId}`, { method: 'DELETE' })
        await fetch(providers.activeId ? `${ctx.baseUrl}/api/providers/${providers.activeId}/activate` : `${ctx.baseUrl}/api/providers/official`, { method: 'POST' })
      }
    },
    async 'mock-scheduled-task-native-runtime'(ctx) {
      const providers = await (await fetch(`${ctx.baseUrl}/api/providers`)).json() as { activeId: string | null }
      const settingsPath = join(ctx.configDir, 'settings.json')
      const originalSettings = existsSync(settingsPath) ? readFileSync(settingsPath, 'utf8') : undefined
      let taskId: string | undefined
      try {
        const activated = await fetch(`${ctx.baseUrl}/api/providers/official`, { method: 'POST' })
        if (!activated.ok) throw new Error('Cannot select the isolated native runtime')
        const original = originalSettings ? JSON.parse(originalSettings) as Record<string, unknown> : {}
        writeFileSync(settingsPath, JSON.stringify({ ...original, model: ctx.target.modelId, env: {
          ...(original.env as Record<string, unknown> ?? {}),
          ANTHROPIC_API_KEY: 'mock-native-api-key', ANTHROPIC_BASE_URL: ctx.target.host, ANTHROPIC_MODEL: ctx.target.modelId,
        } }))
        const catalog = await (await fetch(`${ctx.baseUrl}/api/models`)).json() as { provider: { id: string } | null; runtimeSource?: string }
        const current = await (await fetch(`${ctx.baseUrl}/api/models/current`)).json() as { model: { id: string } }
        if (catalog.provider || catalog.runtimeSource !== 'standalone') throw new Error('Fixture did not select the native API-key source')
        const payload = createScheduleInput({ name: 'Mobile native runtime fixture', prompt: 'Reply with Ready when you are.',
          execution: { kind: 'new-session' }, folderPath: ctx.workRoot, useWorktree: false, notificationPolicy: 'none', channels: [],
          runtime: { providerId: null, modelId: current.model.id }, followDefaultRuntime: true,
        }, { ...newScheduleDraft('UTC'), frequency: 'once', runAt: '2099-01-01T00:00' })
        const response = await fetch(`${ctx.baseUrl}/api/scheduled-tasks`, {
          method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload),
        })
        if (!response.ok) throw new Error(`Native mobile schedule creation failed: ${response.status}`)
        const { task } = await response.json() as { task: { id: string; model?: string; providerId?: string | null } }
        taskId = task.id
        if (task.model !== undefined || task.providerId !== undefined) throw new Error('The native source was incorrectly persisted as an explicit OAuth selection')
        const since = requests.length
        const started = await fetch(`${ctx.baseUrl}/api/scheduled-tasks/${taskId}/run`, { method: 'POST' })
        if (!started.ok) throw new Error(`Native task start failed: ${started.status}`)
        const deadline = Date.now() + ctx.stepTimeoutMs
        let run: { status: string; sessionId?: string; output?: string; error?: string } | undefined
        do {
          const page = await (await fetch(`${ctx.baseUrl}/api/scheduled-tasks/${taskId}/runs?limit=5`)).json() as { runs: typeof run[] }
          run = page.runs[0]
          if (run && run.status !== 'running') break
          await Bun.sleep(50)
        } while (Date.now() < deadline)
        if (run?.status !== 'completed' || !run.sessionId || !run.output) throw new Error(`Native mobile schedule did not complete: ${JSON.stringify(run)}`)
        if (!requests.slice(since).some(request => request.body.model === ctx.target.modelId)) throw new Error('The native scheduled CLI did not reach the loopback model')
      } finally {
        if (taskId) await fetch(`${ctx.baseUrl}/api/scheduled-tasks/${taskId}`, { method: 'DELETE' })
        await fetch(providers.activeId ? `${ctx.baseUrl}/api/providers/${providers.activeId}/activate` : `${ctx.baseUrl}/api/providers/official`, { method: 'POST' })
        if (originalSettings !== undefined) writeFileSync(settingsPath, originalSettings)
        else rmSync(settingsPath, { force: true })
      }
    },
    async 'mock-scheduled-task-session-resume'(ctx) {
      const sessionId = await ctx.createSession()
      const socket = await ctx.openSocket(sessionId)
      let taskId: string | undefined
      try {
        ctx.pinRuntime(socket)
        socket.send({ type: 'user_message', content: 'MOCK_SCHEDULED_TASK_CREATE' })
        const first = await socket.waitFor(message => message.type === 'permission_request' || message.type === 'message_complete', ctx.stepTimeoutMs, 'create scheduled task')
        if (first.type === 'permission_request') socket.send({ type: 'permission_response', requestId: first.requestId, allowed: true, rule: 'agent-flow-mock' })
        await socket.waitFor(message => message.type === 'message_complete', ctx.stepTimeoutMs, 'original creation turn completed')
        const { tasks } = await (await fetch(`${ctx.baseUrl}/api/scheduled-tasks`)).json() as { tasks: Array<{ id: string; sourceSessionId?: string }> }
        taskId = tasks.find(task => task.sourceSessionId === sessionId)?.id
        if (!taskId) throw new Error('The conversation did not create its scheduled task')
        const start = socket.messages.length
        const ran = await fetch(`${ctx.baseUrl}/api/scheduled-tasks/${taskId}/run`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' })
        if (!ran.ok) throw new Error(`Manual scheduler trigger failed: ${ran.status}`)
        const completed = await socket.waitFor(message => message.type === 'message_complete', ctx.stepTimeoutMs, 'scheduled turn on original conversation', start)
        const deadline = Date.now() + ctx.stepTimeoutMs
        let run: Record<string, unknown> | undefined
        do {
          const page = await (await fetch(`${ctx.baseUrl}/api/scheduled-tasks/${taskId}/runs?limit=5`)).json() as { runs: Array<Record<string, unknown>> }
          run = page.runs.find(item => item.taskId === taskId)
          if (run && run.status !== 'running') break
          await Bun.sleep(50)
        } while (Date.now() < deadline)
        if (run?.status !== 'completed' || run.sessionId !== sessionId || typeof run.output !== 'string' || !run.output) throw new Error(`Scheduler must capture completion from the original CLI: ${JSON.stringify(run)}`)
        if ((completed as { scheduledTask?: { runId: string } }).scheduledTask?.runId !== run.id) throw new Error('Completion must carry host-owned scheduled provenance for reconnect-safe notifications')
        const replay = socket.messages.slice(start).find(message => message.type === 'user_message_replay' && (message as unknown as { scheduledTask?: { runId?: string } }).scheduledTask?.runId === run!.id)
        if (!replay) throw new Error('The actual SDK replay must carry scheduled task metadata')
        const history = await (await fetch(`${ctx.baseUrl}/api/sessions/${sessionId}/messages`)).json() as { messages: Array<{ type: string; scheduledTask?: { taskId: string; runId: string }; content: unknown }> }
        const triggers = history.messages.filter(message => message.scheduledTask?.runId === run!.id)
        if (triggers.length !== 1 || triggers[0]!.scheduledTask?.taskId !== taskId) throw new Error(`History must preserve exactly one scheduled trigger: ${JSON.stringify(triggers)}`)
        if (JSON.stringify(triggers[0]!.content).includes('Scheduled task invocation (host context)')) throw new Error('History must display the task prompt instead of host instructions')
      } finally {
        socket.close()
        if (taskId) await fetch(`${ctx.baseUrl}/api/scheduled-tasks/${taskId}`, { method: 'DELETE' })
      }
    },
    async 'mock-scheduled-task-roundtrip'(ctx) {
      const sessionId = await ctx.createSession()
      const socket = await ctx.openSocket(sessionId)
      const runsPath = join(ctx.configDir, 'scheduled_tasks_log.json')
      const runId = `mock-scheduled-run-${sessionId}`
      let taskId: string | undefined
      const readRuns = () => existsSync(runsPath) ? JSON.parse(readFileSync(runsPath, 'utf8')) as { runs: Array<Record<string, unknown>> } : { runs: [] }
      const turn = async (content: string) => {
        const start = socket.messages.length
        socket.send({ type: 'user_message', content })
        const settled = await socket.waitFor(message => message.type === 'permission_request' || message.type === 'message_complete', ctx.stepTimeoutMs, 'scheduled task tool permission or completion', start)
        if (settled.type === 'permission_request') socket.send({ type: 'permission_response', requestId: settled.requestId, allowed: true, rule: 'agent-flow-mock' })
        await socket.waitFor(message => message.type === 'message_complete', ctx.stepTimeoutMs, 'scheduled task tool completion', start)
      }
      try {
        ctx.pinRuntime(socket)
        const since = requests.length
        await turn('MOCK_SCHEDULED_TASK_CREATE')
        const response = await fetch(`${ctx.baseUrl}/api/scheduled-tasks`)
        const body = await response.json() as { tasks: Array<{ id: string; name?: string; execution?: { kind: string; targetSessionId?: string } }> }
        const task = body.tasks.find(item => item.name === 'Fixture scheduled review')
        if (!task || task.execution?.kind !== 'session' || task.execution.targetSessionId !== sessionId) throw new Error('The tool must create the same desktop task and bind the current authenticated session')
        taskId = task.id
        const created = toolResultsSentUpstream(requests, since).some(result => {
          try { const data = JSON.parse(contentText(result.content)); return !result.is_error && data.kind === 'scheduled_task' && data.operation === 'created' && data.taskId === taskId } catch { return false }
        })
        if (!created) throw new Error('A versioned creation snapshot must survive the actual tool_result roundtrip')
        // Only the disposable quality-gate config is seeded. Runtime execution
        // is tested separately; this lane proves result access through the LLM.
        const history = readRuns()
        history.runs.push({ id: runId, taskId, taskName: task.name, prompt: 'Fixture review', status: 'completed', startedAt: '2026-01-01T00:00:00Z', completedAt: '2026-01-01T00:00:01Z', sessionId, output: 'SCHEDULED_FIXTURE_RESULT: reviewed 3 fixture files', durationMs: 1000 })
        writeFileSync(runsPath, JSON.stringify(history))
        const resultSince = requests.length
        await turn(`MOCK_SCHEDULED_TASK_RESULTS ${taskId}`)
        const readResult = toolResultsSentUpstream(requests, resultSince).some(result => {
          try {
            const data = JSON.parse(contentText(result.content))
            return !result.is_error && data.kind === 'scheduled_task_runs' && data.operation === 'viewed' && data.runs?.[0]?.sessionId === sessionId && data.runs[0].output?.includes('SCHEDULED_FIXTURE_RESULT')
          } catch { return false }
        })
        if (!readResult) throw new Error('The model must receive the persisted status, output and session link through runs and run')
        await turn(`MOCK_SCHEDULED_TASK_DELETE ${taskId}`)
        const remaining = await (await fetch(`${ctx.baseUrl}/api/scheduled-tasks`)).json() as { tasks: Array<{ id: string }> }
        if (remaining.tasks.some(item => item.id === taskId)) throw new Error('Deleting from the conversation must update the desktop task list')
      } finally {
        socket.close()
        if (taskId) await fetch(`${ctx.baseUrl}/api/scheduled-tasks/${taskId}`, { method: 'DELETE' })
        const history = readRuns()
        if (history.runs.some(run => run.id === runId)) writeFileSync(runsPath, JSON.stringify({ ...history, runs: history.runs.filter(run => run.id !== runId) }))
      }
    },
    async 'mock-deepseek-web-search'(ctx) {
      const settingsUrl = `${ctx.baseUrl}/api/settings/user`
      const originalResponse = await fetch(settingsUrl)
      if (!originalResponse.ok) throw new Error('reading sandbox settings failed')
      const original = await originalResponse.json() as { webSearch?: unknown }
      const update = async (webSearch: unknown) => {
        const response = await fetch(settingsUrl, {
          method: 'PUT', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ webSearch }),
        })
        if (!response.ok) throw new Error(`updating search settings failed: ${response.status}`)
      }
      await update({ mode: 'deepseek', deepseekApiKey: 'mock-deepseek-key' })
      const socket = await ctx.openSocket(await ctx.createSession())
      try {
        ctx.pinRuntime(socket)
        const since = requests.length
        const searchStart = searchRequests.length
        socket.send({ type: 'user_message', content: 'MOCK_DEEPSEEK_SEARCH' })
        const settled = await socket.waitFor(m => m.type === 'permission_request' || m.type === 'message_complete', ctx.stepTimeoutMs, 'DeepSeek search permission or completion')
        if (settled.type === 'permission_request') {
          socket.send({ type: 'permission_response', requestId: settled.requestId, allowed: true, rule: 'agent-flow-mock' })
          await socket.waitFor(m => m.type === 'message_complete', ctx.stepTimeoutMs, 'DeepSeek search completion')
        }
        const searches = searchRequests.slice(searchStart)
        if (searches.length !== 1) throw new Error(`expected one intercepted search, got ${searches.length}`)
        const search = searches[0]!
        if (search.headers.get('authorization') !== 'Bearer mock-deepseek-key') throw new Error('search did not use its own fake API key')
        if (search.body.query !== 'DeepSeek fixture' || search.body.count !== 8 || search.body.need_content !== false) throw new Error(`unexpected search request: ${JSON.stringify(search.body)}`)
        if (!toolResultsSentUpstream(requests, since).some(result => !result.is_error && contentText(result.content).includes('DEEPSEEK_SUMMARY_REACHED_MODEL'))) throw new Error('search summary did not reach the model')
        if (!streamedText(socket.messages).includes('DEEPSEEK_SUMMARY_REACHED_MODEL')) throw new Error('search summary did not reach the client')
      } finally {
        socket.close()
        await update(original.webSearch ?? { mode: 'auto' })
      }
    },
    async 'mock-mcp-late-reconnect'(ctx) {
      const cwd = realpathSync(ctx.workRoot)
      let ready = false
      let calls = 0
      let unavailableAttempts = 0
      const mcp = Bun.serve({
        hostname: '127.0.0.1', port: 0,
        async fetch(req) {
          if (!ready) {
            unavailableAttempts += 1
            return new Response('MCP application has not started', { status: 503 })
          }
          if (req.method !== 'POST') return new Response(null, { status: 405 })
          const request = await req.json() as { id?: number | string; method: string }
          if (request.id === undefined) return new Response(null, { status: 202 })
          let result: unknown
          if (request.method === 'initialize') {
            result = { protocolVersion: '2025-03-26', capabilities: { tools: {} }, serverInfo: { name: 'late-fixture', version: '1' } }
          } else if (request.method === 'tools/list') {
            result = { tools: [{ name: 'echo', description: 'Return the late MCP fixture marker', inputSchema: { type: 'object', properties: {} } }] }
          } else if (request.method === 'tools/call') {
            calls += 1
            result = { content: [{ type: 'text', text: 'LATE_MCP_AVAILABLE' }] }
          } else {
            return Response.json({ jsonrpc: '2.0', id: request.id, error: { code: -32601, message: 'Method not found' } })
          }
          return Response.json({ jsonrpc: '2.0', id: request.id, result })
        },
      })
      const name = 'late_start'
      let socket: Awaited<ReturnType<typeof ctx.openSocket>> | undefined
      let oldSocket: Awaited<ReturnType<typeof ctx.openSocket>> | undefined
      try {
        // Keep a CLI whose cached config predates this MCP alongside the CLI
        // that starts with the configured but unavailable service.
        oldSocket = await ctx.openSocket(await ctx.createSession())
        ctx.pinRuntime(oldSocket)
        oldSocket.send({ type: 'user_message', content: 'Reply with one short sentence.' })
        await oldSocket.waitFor(message => message.type === 'message_complete', ctx.stepTimeoutMs, 'turn before adding MCP config')
        const created = await fetch(`${ctx.baseUrl}/api/mcp`, {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ cwd, name, scope: 'local', config: { type: 'http', url: `http://127.0.0.1:${mcp.port}/mcp` } }),
        })
        if (!created.ok) throw new Error(`creating the fixture MCP config failed: ${created.status}`)
        const sessionId = await ctx.createSession()
        socket = await ctx.openSocket(sessionId)
        ctx.pinRuntime(socket)
        socket.send({ type: 'user_message', content: 'Reply with one short sentence.' })
        await socket.waitFor(message => message.type === 'message_complete', ctx.stepTimeoutMs, 'initial turn without MCP')
        if (unavailableAttempts === 0) throw new Error('The CLI must attempt the configured MCP before the application starts')
        if (calls !== 0) throw new Error('The unavailable MCP must not execute a tool')
        ready = true
        const reconnected = await fetch(`${ctx.baseUrl}/api/mcp/${name}/reconnect`, {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ cwd, sessionId }),
        })
        const receipt = await reconnected.json() as { sessionSync?: { applied: boolean }; server?: { status: string } }
        if (!reconnected.ok || receipt.server?.status !== 'connected' || !receipt.sessionSync?.applied) {
          throw new Error(`reconnect did not update the running conversation: ${JSON.stringify(receipt)}`)
        }
        for (const active of [oldSocket, socket]) {
          const since = requests.length
          const start = active.messages.length
          active.send({ type: 'user_message', content: 'MOCK_LATE_MCP' })
          const settled = await active.waitFor(message => message.type === 'permission_request' || message.type === 'message_complete', ctx.stepTimeoutMs, 'late MCP permission or completion', start)
          if (settled.type === 'permission_request') {
            active.send({ type: 'permission_response', requestId: settled.requestId, allowed: true, rule: 'agent-flow-mock' })
          }
          await active.waitFor(message => message.type === 'message_complete', ctx.stepTimeoutMs, 'late MCP tool call', start)
          const roundtrip = toolResultsSentUpstream(requests, since).some(result => contentText(result.content).includes('LATE_MCP_AVAILABLE') && !result.is_error)
          if (!roundtrip) throw new Error('Each reconnected CLI must return the actual MCP tool result to the model')
        }
        if (calls !== 2) throw new Error('Both reconnected CLIs must execute the MCP tool exactly once')
      } finally {
        socket?.close()
        oldSocket?.close()
        try {
          await fetch(`${ctx.baseUrl}/api/mcp/${name}?scope=local&cwd=${encodeURIComponent(cwd)}`, { method: 'DELETE' })
        } finally {
          mcp.stop(true)
        }
      }
    },
    async 'mock-session-delegation-review'(ctx) {
      const sessionId = await ctx.createSession()
      const socket = await ctx.openSocket(sessionId)
      const base = `${ctx.baseUrl}/api/session-collaboration/${sessionId}`
      const read = async () => {
        const response = await fetch(`${base}/delegation`)
        if (!response.ok) throw new Error(`delegation snapshot failed: ${response.status}`)
        return await response.json() as any
      }
      try {
        ctx.pinRuntime(socket)
        const start = socket.messages.length
        socket.send({ type: 'user_message', content: 'MOCK_SESSION_DELEGATION' })
        await socket.waitFor(message => message.type === 'message_complete', ctx.stepTimeoutMs, 'delegation review yield', start)
        const snapshot = await read()
        const batch = snapshot.batches.find((item: any) => item.requestId === 'mock-delegation')
        if (!batch || batch.state !== 'review' || batch.sessions.some((item: any) => item.sessionId)) throw new Error('The CLI must yield with a review card before any child exists')
        const response = await fetch(`${base}/batches/${encodeURIComponent(batch.id)}/confirm`, {
          method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ expectedRevision: batch.revision }),
        })
        const accepted = await response.json() as any
        if (!response.ok || !['launching', 'launched'].includes(accepted.state)) throw new Error(`confirm was not accepted: ${JSON.stringify(accepted)}`)
        // The UI request answers once the batch is launching; the child starts after it.
        const deadline = Date.now() + ctx.stepTimeoutMs
        let launched = accepted
        while (launched.state !== 'launched' && launched.state !== 'failed' && Date.now() < deadline) {
          await Bun.sleep(100)
          launched = (await read()).batches.find((item: any) => item.id === batch.id) ?? launched
        }
        if (launched.state !== 'launched' || !launched.sessions[0]?.sessionId) throw new Error(`confirm did not launch the child: ${JSON.stringify(launched)}`)
        const runtime = launched.sessions[0].runtime
        if (runtime.providerId !== ctx.target.providerId || runtime.modelId !== ctx.target.modelId) throw new Error('Child runtime did not preserve the selected provider and model')
        await fetch(`${base}/stop`, { method: 'POST' })
        const explicitId = await ctx.createSession()
        const explicitSocket = await ctx.openSocket(explicitId)
        try {
          ctx.pinRuntime(explicitSocket)
          explicitSocket.send({ type: 'user_message', content: `MOCK_SESSION_EXPLICIT ${JSON.stringify({ providerId: ctx.target.providerId, modelId: ctx.target.modelId })}` })
          await explicitSocket.waitFor(message => message.type === 'message_complete', ctx.stepTimeoutMs, 'explicit delegation completion')
          const explicitResponse = await fetch(`${ctx.baseUrl}/api/session-collaboration/${explicitId}/delegation`)
          const explicitSnapshot = await explicitResponse.json() as any
          const explicitBatch = explicitSnapshot.batches.find((item: any) => item.requestId === 'mock-explicit')
          if (explicitBatch?.state !== 'launched' || !explicitBatch.sessions[0]?.sessionId) throw new Error(`An exact human assignment should launch automatically: ${JSON.stringify(explicitSnapshot.batches)}`)
          await fetch(`${ctx.baseUrl}/api/session-collaboration/${explicitId}/stop`, { method: 'POST' })
        } finally { explicitSocket.close() }
      } finally { socket.close() }
    },
    async 'mock-session-message-handoff'(ctx) {
      const source = await ctx.createSession()
      const outsider = await ctx.createSession()
      let target!: string
      const waitForTarget = async (state: CollaborationState, consumedId?: string) => {
        const deadline = Date.now() + ctx.stepTimeoutMs
        let snapshot: CollaborationSnapshot
        do {
          const response = await fetch(`${ctx.baseUrl}/api/session-collaboration/${target}/status`)
          if (!response.ok) throw new Error(`Target status failed: ${response.status}`)
          snapshot = await response.json() as CollaborationSnapshot
          if (snapshot.members.find(member => member.sessionId === target)?.state === state &&
            (!consumedId || snapshot.messages.some(message => message.id === consumedId && message.status === 'consumed'))) return
          await Bun.sleep(50)
        } while (Date.now() < deadline)
        throw new Error(`Target did not reach ${state} with receipt ${consumedId ?? 'n/a'}: ${JSON.stringify(snapshot)}`)
      }
      const runTool = async (
        socket: Awaited<ReturnType<typeof ctx.openSocket>>,
        tool: 'ListSessions' | 'ReadSession' | 'SendSessionMessage' | 'WaitSessions',
        input: object,
        extra: Record<string, unknown> = {},
      ) => {
        const since = requests.length
        const start = socket.messages.length
        socket.send({ type: 'user_message', content: `MOCK_SESSION_COLLABORATION ${tool} ${JSON.stringify(input)}`, ...extra })
        return waitForCollaborationTool(socket, tool, start, ctx.stepTimeoutMs, requests, since)
      }

      // Establish a real collaboration group via CreateSessions + user confirmation so
      // source and target share a group, while outsider remains an isolated session.
      const initialSender = await ctx.openSocket(source)
      try {
        ctx.pinRuntime(initialSender)
        const start = initialSender.messages.length
        initialSender.send({ type: 'user_message', content: 'MOCK_SESSION_DELEGATION' })
        await initialSender.waitFor(message => message.type === 'message_complete', ctx.stepTimeoutMs, 'handoff delegation review', start)
        const delegationUrl = `${ctx.baseUrl}/api/session-collaboration/${source}/delegation`
        const snapshot = await (await fetch(delegationUrl)).json() as any
        const batch = snapshot.batches.find((item: any) => item.requestId === 'mock-delegation')
        if (!batch || batch.state !== 'review') throw new Error(`Expected pending delegation batch: ${JSON.stringify(snapshot)}`)
        const confirmRes = await fetch(`${ctx.baseUrl}/api/session-collaboration/${source}/batches/${encodeURIComponent(batch.id)}/confirm`, {
          method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ expectedRevision: batch.revision }),
        })
        if (!confirmRes.ok) throw new Error(`Failed to confirm handoff child: ${confirmRes.status}`)
        const deadline = Date.now() + ctx.stepTimeoutMs
        let launched: any
        while (Date.now() < deadline) {
          const current = await (await fetch(delegationUrl)).json() as any
          launched = current.batches.find((item: any) => item.id === batch.id)
          if (launched?.state === 'launched' && launched.sessions[0]?.sessionId) break
          await Bun.sleep(100)
        }
        if (launched?.state !== 'launched' || !launched.sessions[0]?.sessionId) throw new Error(`Handoff child did not launch: ${JSON.stringify(launched)}`)
        target = launched.sessions[0].sessionId
        await waitForTarget('completed')
      } finally { initialSender.close() }

      if (!ctx.restartServer) throw new Error('The handoff scenario requires a real server restart')
      await ctx.restartServer()

      // Verify default isolation on an unrelated session before and after explicit @ reference.
      const outsiderSocket = await ctx.openSocket(outsider)
      try {
        ctx.pinRuntime(outsiderSocket)
        const isolatedList = await runTool(outsiderSocket, 'ListSessions', { limit: 10 })
        if (isolatedList.is_error) throw new Error(`Isolated ListSessions failed: ${contentText(isolatedList.content)}`)
        const isolatedRaw = contentText(isolatedList.content)
        let isolatedSessions: Array<{ id: string }>
        try {
          isolatedSessions = (JSON.parse(isolatedRaw) as { sessions: Array<{ id: string }> }).sessions
        } catch (error) {
          throw new Error(`Isolated ListSessions returned non-JSON (${isolatedRaw.slice(0, 200)}): ${error}`)
        }
        if (isolatedSessions.length !== 0) throw new Error(`Isolated session enumerated unrelated sessions: ${JSON.stringify(isolatedSessions)}`)

        const deniedRead = await runTool(outsiderSocket, 'ReadSession', { sessionId: target })
        if (!deniedRead.is_error || !contentText(deniedRead.content).includes('isolated by default')) {
          throw new Error(`Unreferenced ReadSession must be rejected: ${JSON.stringify(deniedRead)}`)
        }
        const deniedSend = await runTool(outsiderSocket, 'SendSessionMessage', { targetSessionId: target, content: 'Unauthorized ping' })
        if (!deniedSend.is_error) throw new Error(`Unrelated SendSessionMessage must be rejected: ${JSON.stringify(deniedSend)}`)

        // Explicit @ reference grants read-only access (ReadSession + ListSessions) but never SendSessionMessage.
        const referencedRead = await runTool(outsiderSocket, 'ReadSession', { sessionId: target }, { sessionReferences: [{ sessionId: target }] })
        if (referencedRead.is_error || !contentText(referencedRead.content).includes('Ready')) {
          throw new Error(`Explicit @ reference ReadSession failed: ${contentText(referencedRead.content)}`)
        }
        const deniedSendAfterRef = await runTool(outsiderSocket, 'SendSessionMessage', { targetSessionId: target, content: 'Read-only ref cannot message' })
        if (!deniedSendAfterRef.is_error) throw new Error(`@ reference must remain read-only for SendSessionMessage: ${JSON.stringify(deniedSendAfterRef)}`)
      } finally { outsiderSocket.close() }

      const sender = await ctx.openSocket(source)
      try {
        ctx.pinRuntime(sender)
        const parseToolJson = <T>(tool: string, raw: string): T => {
          const cleaned = raw.replace(/<system-reminder>[\s\S]*?<\/system-reminder>/g, '').trim()
          try {
            return JSON.parse(cleaned) as T
          } catch (error) {
            throw new Error(`${tool} returned non-JSON (${raw.slice(0, 400)}): ${error}`)
          }
        }
        const call = async <T>(tool: 'ListSessions' | 'ReadSession' | 'SendSessionMessage' | 'WaitSessions', input: object): Promise<T> => {
          const result = await runTool(sender, tool, input)
          const raw = contentText(result.content)
          if (result.is_error) throw new Error(`${tool} did not return data: ${raw}`)
          return parseToolJson<T>(tool, raw)
        }
        const send = (id: string, content: string) => call<CollaborationMessage & { targetState: CollaborationState }>('SendSessionMessage', { targetSessionId: target, content, messageId: id })
        const listedState = async () => {
          const page = await call<{ sessions: Array<{ id: string; state: CollaborationState }> }>('ListSessions', { limit: 10 })
          return page.sessions.find(session => session.id === target)?.state
        }
        const wasSentUpstream = (id: string, text: string) => requests.some(request =>
          contentText(request.body.messages?.at(-1)?.content).includes(formatSessionCollaborationPrompt({ senderSessionId: source, messageId: id, text })))
        if (await listedState() !== 'completed') throw new Error('ListSessions did not report the completed target after restart')
        const completedMessage = { id: `${target}:completed`, text: 'Run the peer handoff in the background.' }
        const activeReceipt = await send(completedMessage.id, completedMessage.text)
        if (!['accepted', 'consumed'].includes(activeReceipt.status)) throw new Error(`A completed session did not accept the handoff: ${JSON.stringify(activeReceipt)}`)
        await waitForTarget('completed', completedMessage.id)
        if (!wasSentUpstream(completedMessage.id, completedMessage.text)) throw new Error('The cold target did not receive the handoff in its real CLI turn')

        const beforeStop = await ctx.openSocket(target)
        try {
          const start = beforeStop.messages.length
          beforeStop.send({ type: 'user_message', content: 'Count from 1 to 200.' })
          await beforeStop.waitFor(message => message.type === 'content_delta', ctx.stepTimeoutMs, 'target is generating', start)
          beforeStop.send({ type: 'stop_generation' })
          await waitForTarget('stopped')
        } finally { beforeStop.close() }
        const pausedMessage = { id: `${target}:paused`, text: 'Wait for the human to resume before running this handoff.' }
        const receipt = await send(pausedMessage.id, pausedMessage.text)
        if (receipt.status !== 'queued' || receipt.targetState !== 'stopped') throw new Error(`The stopped session must leave the handoff queued: ${JSON.stringify(receipt)}`)
        if (await listedState() !== 'stopped') throw new Error('ListSessions did not report the stopped target')

        const reopened = await ctx.openSocket(target)
        try {
          const waiting = await call<CollaborationSnapshot>('WaitSessions', { afterRevision: 0, sessionIds: [target] })
          if (waiting.members.find(member => member.sessionId === target)?.state !== 'stopped' ||
            waiting.messages.find(message => message.id === pausedMessage.id)?.status !== 'queued' || wasSentUpstream(pausedMessage.id, pausedMessage.text)) {
            throw new Error(`Opening a stopped session must not consume the handoff: ${JSON.stringify(waiting)}`)
          }
          ctx.pinRuntime(reopened)
          reopened.send({ type: 'user_message', content: 'Resume the target session.' })
          await waitForTarget('completed', pausedMessage.id)
          const delivered = await call<CollaborationSnapshot>('WaitSessions', { afterRevision: receipt.revision, sessionIds: [target] })
          if (!delivered.messages.some(message => message.id === pausedMessage.id && message.status === 'consumed') || !wasSentUpstream(pausedMessage.id, pausedMessage.text)) {
            throw new Error('The explicit user turn did not consume the queued handoff in the target CLI')
          }
        } finally { reopened.close() }
      } finally { sender.close() }
    },
    async 'mock-image-provider-protocols'(ctx) {
      const providerUrl = `${ctx.baseUrl}/api/providers/${ctx.target.providerId}`
      const originalResponse = await fetch(providerUrl)
      if (!originalResponse.ok) throw new Error(`reading the original image provider failed: ${originalResponse.status}`)
      const { provider: original } = await originalResponse.json() as {
        provider: { baseUrl: string; imageGeneration?: Record<string, unknown> }
      }
      const updateProvider = async (body: Record<string, unknown>) => {
        const response = await fetch(providerUrl, {
          method: 'PUT', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
        })
        if (!response.ok) throw new Error(`updating the image provider failed: ${response.status}`)
      }
      try {
        for (const { protocol, model, resolution } of [
          { protocol: 'openai_images', model: 'mock-image', resolution: '2k' },
          { protocol: 'gemini_native', model: 'mock-image', resolution: '2k' },
          { protocol: 'gemini_native', model: 'gemini-3.1-flash-lite-image', resolution: '1k' },
          { protocol: 'xai_images', model: 'mock-image', resolution: '2k' },
        ]) {
          await updateProvider({
            baseUrl: protocol === 'gemini_native'
              ? `${ctx.target.host.replace(/\/+$/, '')}/v1beta/openai/`
              : original.baseUrl,
            imageGeneration: { protocol, model, baseUrl: '', apiKey: 'mock-image-key' },
          })
          const socket = await ctx.openSocket(await ctx.createSession())
          try {
            ctx.pinRuntime(socket)
            let source: string | undefined
            for (const edit of [false, true]) {
              const start = socket.messages.length
              const upstreamStart = requests.length
              const imageStart = imageRequests.length
              socket.send({ type: 'user_message', content: edit ? `MOCK_IMAGE_EDIT ${JSON.stringify(source)}` : 'MOCK_IMAGE_GENERATE' })
              await socket.waitFor(m => m.type === 'message_complete', ctx.stepTimeoutMs, 'image turn completion', start)
              const results = toolResultsSentUpstream(requests, upstreamStart)
              const result = results.map(block => {
                try { return JSON.parse(contentText(block.content)) } catch { return null }
              }).find(value => value?.type === 'image_generation_result')
              if (!result) throw new Error(`${protocol} ${edit ? 'edit' : 'generate'} returned no image artifact to the model: ${JSON.stringify(results)}`)
              if (result.model !== model) throw new Error('the configured image model was not preserved')
              const image = result.images?.[0]
              if (!image?.path || image.mimeType !== 'image/png' || !existsSync(image.path)) throw new Error('image artifact is missing or has the wrong MIME')
              if (!readFileSync(image.path).equals(Buffer.from(MOCK_IMAGE_PNG_BASE64, 'base64'))) throw new Error('saved image bytes differ from the fixture')
              if (result.operation !== (edit ? 'edit' : 'generate') || result.inputImageCount !== (edit ? 1 : 0)) throw new Error('image edit inputs were not preserved')
              if (imageRequests.length !== imageStart + 1) throw new Error('image generation was retried or never reached the configured endpoint')
              const imageRequest = imageRequests[imageStart]!
              const expectedPath = protocol === 'gemini_native'
                ? `/v1beta/models/${model}:generateContent`
                : `/v1/images/${edit ? 'edits' : 'generations'}`
              if (imageRequest.path !== expectedPath) throw new Error(`image request used the wrong protocol endpoint: ${imageRequest.path}`)
              if (protocol === 'gemini_native') {
                if (!requests.slice(upstreamStart).some(request => request.path === '/v1beta/openai/v1/messages')) throw new Error('the Gemini image provider did not inherit the configured chat base URL')
                const body = imageRequest.body as {
                  generationConfig?: { imageConfig?: { aspectRatio?: string; imageSize?: string } }
                  contents?: Array<{ parts?: Array<{ inlineData?: { data?: string } }> }>
                }
                if (body.generationConfig?.imageConfig?.aspectRatio !== '4:5') throw new Error('the Gemini-only ratio did not reach the native image request')
                if (body.generationConfig?.imageConfig?.imageSize !== resolution.toUpperCase()) throw new Error('the supported Gemini resolution did not reach the native image request')
                if (edit && body.contents?.[0]?.parts?.[1]?.inlineData?.data !== MOCK_IMAGE_PNG_BASE64) throw new Error('the generated image bytes did not reach the native edit request')
              } else {
                const ratioOrSize = protocol === 'xai_images' ? imageRequest.body.aspect_ratio : imageRequest.body.size
                if (ratioOrSize !== (protocol === 'xai_images' ? '16:9' : '1536x1024')) throw new Error('the ordinary image protocol did not preserve its 16:9 ratio')
                if (protocol === 'xai_images' && imageRequest.body.resolution !== resolution) throw new Error('the xAI image protocol did not preserve its resolution')
              }
              if (!streamedText(socket.messages.slice(start)).includes(image.path)) throw new Error('image path never reached the client')
              source = image.path
            }
          } finally {
            socket.close()
          }
        }
      } finally {
        await updateProvider({ baseUrl: original.baseUrl, imageGeneration: original.imageGeneration ?? null })
      }
    },
    async 'mock-tool-result-roundtrip'(ctx) {
      const nonce = `nonce-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`
      const unicode = `中文 🙂 ${nonce}`
      const failure = `PowerShell fixture error ${nonce}`
      const cases = [
        { prompt: `Run the shell command \`echo ${nonce}\` and tell me what it printed.`, expected: nonce, isError: false },
        ...(process.platform === 'win32' ? [
          { prompt: `MOCK_NATIVE_POWERSHELL ${JSON.stringify(`Write-Output '${unicode}'`)}`, expected: unicode, isError: false },
          { prompt: `MOCK_NATIVE_POWERSHELL ${JSON.stringify(`Write-Error '${failure}'; Write-Output 'continued'`)}`, expected: failure, isError: true },
        ] : []),
      ]
      const socket = await ctx.openSocket(await ctx.createSession())
      try {
        ctx.pinRuntime(socket)
        for (const { prompt, expected, isError } of cases) {
          const start = socket.messages.length
          const upstreamStart = requests.length
          socket.send({ type: 'user_message', content: prompt })

          const settled = await socket.waitFor(
            (message) => message.type === 'permission_request' || message.type === 'message_complete',
            ctx.stepTimeoutMs,
            'shell permission or completion',
            start,
          )
          if (settled.type === 'permission_request') {
            socket.send({ type: 'permission_response', requestId: settled.requestId, allowed: true, rule: 'agent-flow-mock' })
            await socket.waitFor((m) => m.type === 'message_complete', ctx.stepTimeoutMs, 'shell completion', start)
          }

          const results = toolResultsSentUpstream(requests, upstreamStart)
          const echoed = results.find((block) => contentText(block.content).includes(expected))
          if (!echoed || Boolean(echoed.is_error) !== isError) {
            throw new Error(`unexpected shell result sent to the model: ${JSON.stringify(results)}`)
          }
          if (!streamedText(socket.messages.slice(start)).includes(expected)) {
            throw new Error('the model\'s reply quoting the output never streamed to the client')
          }
        }
      } finally {
        socket.close()
      }
    },

    async 'mock-denied-tool-reaches-model'(ctx) {
      const socket = await ctx.openSocket(await ctx.createSession())
      const target = join(ctx.workRoot, 'mock-denied.txt')
      try {
        ctx.pinRuntime(socket)
        const start = socket.messages.length
        const upstreamStart = requests.length
        socket.send({
          type: 'user_message',
          content: 'Create a file called mock-denied.txt in the current directory containing the word DENIED. Use your file writing tool, then stop.',
        })
        const request = await socket.waitFor((m) => m.type === 'permission_request', ctx.stepTimeoutMs, 'permission_request', start)
        socket.send({ type: 'permission_response', requestId: request.requestId, allowed: false, rule: 'agent-flow-mock' })
        await socket.waitFor((m) => m.type === 'message_complete', ctx.stepTimeoutMs, 'message_complete', start)

        if (existsSync(target)) throw new Error('a denied write still reached the disk')
        const results = toolResultsSentUpstream(requests, upstreamStart)
        if (!results.some((block) => block.is_error === true)) {
          throw new Error(`the denial never reached the model as an error tool_result; saw ${JSON.stringify(results)}`)
        }
      } finally {
        socket.close()
      }
    },

    async 'mock-interrupt-closes-upstream'(ctx) {
      const socket = await ctx.openSocket(await ctx.createSession())
      try {
        ctx.pinRuntime(socket)
        const start = socket.messages.length
        const upstreamStart = requests.length
        // 300 lines at the scripted model's pace stream for ~12s, far longer than the
        // stop below needs. A stop that only hides the stream lets it run to the end.
        socket.send({ type: 'user_message', content: 'Count from 1 to 300, writing each number on its own line. Do not stop early.' })
        await socket.waitFor((m) => m.type === 'content_delta', ctx.stepTimeoutMs, 'first content_delta', start)
        const stream = requests.slice(upstreamStart).find((request) => request.stream && (request.body.tools ?? []).length > 0)
        if (!stream) throw new Error('the counting turn never reached the upstream')

        socket.send({ type: 'stop_generation' })
        const deadline = Date.now() + 5_000
        while (stream.outcome === 'pending' && Date.now() < deadline) await Bun.sleep(50)
        if (stream.outcome !== 'cancelled') {
          throw new Error(`5s after stop the upstream stream was still ${stream.outcome}, not cancelled`)
        }
      } finally {
        socket.close()
      }
    },

    async 'mock-stop-question-compact-recovers'(ctx) {
      const sessionId = await ctx.createSession()
      let socket = await ctx.openSocket(sessionId)
      try {
        ctx.pinRuntime(socket)
        const seed = socket.messages.length
        socket.send({ type: 'user_message', content: 'Reply with one short sentence.' })
        await socket.waitFor(m => m.type === 'message_complete', ctx.stepTimeoutMs, 'seed completion', seed)
        const questionStart = socket.messages.length
        socket.send({ type: 'user_message', content: 'MOCK_ASK_BEFORE_COMPACT: ask me to choose A or B.' })
        await socket.waitFor(m => m.type === 'permission_request' && m.toolName === 'AskUserQuestion',
          ctx.stepTimeoutMs, 'pending AskUserQuestion', questionStart)
        const stopStart = socket.messages.length
        socket.send({ type: 'stop_generation' })
        await socket.waitFor(m => m.type === 'message_complete', ctx.stepTimeoutMs, 'interrupted result', stopStart)
        const compactStart = socket.messages.length
        socket.send({ type: 'user_message', content: '/compact' })
        const progress = await socket.waitFor(m => m.type === 'status' && m.state === 'compacting' &&
          Number((m.compactProgress as { outputChars?: number } | undefined)?.outputChars) > 0,
        ctx.stepTimeoutMs, 'compact output progress after Stop', compactStart)
        const firstOutputChars = Number((progress.compactProgress as { outputChars: number }).outputChars)
        await socket.waitFor(m => m.type === 'status' && m.state === 'compacting' &&
          Number((m.compactProgress as { outputChars?: number } | undefined)?.outputChars) > firstOutputChars,
        ctx.stepTimeoutMs, 'increasing compact output progress after Stop', compactStart)
        await socket.waitFor(m => m.type === 'system_notification' && m.subtype === 'compact_boundary',
          ctx.stepTimeoutMs, 'compact boundary after Stop', compactStart)
        await socket.waitFor(m => m.type === 'message_complete', ctx.stepTimeoutMs, 'compact completion after Stop', compactStart)
        socket.close()
        socket = await ctx.openSocket(sessionId)
        const nextStart = socket.messages.length
        socket.send({ type: 'user_message', content: 'Reply with one short sentence after compact.' })
        await socket.waitFor(m => m.type === 'message_complete', ctx.stepTimeoutMs, 'next turn after reconnect', nextStart)
        if (!streamedText(socket.messages.slice(nextStart)).trim()) throw new Error('no reply after compact and reconnect')
      } finally {
        socket.close()
      }
    },

    async 'mock-provider-refusal-recovers'(ctx) {
      const sessionId = await ctx.createSession()
      const socket = await ctx.openSocket(sessionId)
      const assertRuntime = async () => {
        const response = await fetch(`${ctx.baseUrl}/api/sessions/${sessionId}/summary`)
        if (!response.ok) throw new Error(`reading refusal session runtime failed: ${response.status}`)
        const session = await response.json() as { runtimeProviderId?: string | null; runtimeModelId?: string }
        if (session.runtimeProviderId !== ctx.target.providerId || session.runtimeModelId !== ctx.target.modelId) {
          throw new Error(`Refusal changed the selected provider or model: ${JSON.stringify(session)}`)
        }
      }
      const requestStart = requests.length
      try {
        ctx.pinRuntime(socket)
        const start = socket.messages.length
        socket.send({ type: 'user_message', content: `${UPSTREAM_REFUSAL_TRIGGER}: refuse this turn.` })
        await socket.waitFor(m => m.type === 'message_complete', ctx.stepTimeoutMs, 'refused turn completion', start)
        const errors = socket.messages.slice(start).filter(m => m.type === 'error')
        const detail = errors.map(m => String(m.message ?? '')).join('\n')
        if (!/selected model.*refus/i.test(detail)) throw new Error(`Refusal did not identify the selected model: ${detail}`)
        if (/anthropic\.com|Usage Policy|claude-sonnet|Claude Code/i.test(detail)) {
          throw new Error(`Third-party refusal was attributed to Anthropic: ${detail}`)
        }
        if (requests.slice(requestStart).some(request => request.body.model !== ctx.target.modelId)) {
          throw new Error('Refusal switched the upstream request model')
        }
        await assertRuntime()

        const next = socket.messages.length
        const recoveryRequestStart = requests.length
        socket.send({ type: 'user_message', content: 'Reply with one short sentence after refusal.' })
        await socket.waitFor(m => m.type === 'message_complete', ctx.stepTimeoutMs, 'next turn after refusal', next)
        if (!streamedText(socket.messages.slice(next)).trim() || socket.messages.slice(next).some(m => m.type === 'error')) {
          throw new Error('The session did not answer normally after a provider refusal')
        }
        if (requests.length === recoveryRequestStart || requests.slice(recoveryRequestStart).some(request => request.body.model !== ctx.target.modelId)) {
          throw new Error('The turn after refusal did not use the selected upstream model')
        }
        await assertRuntime()
      } finally {
        socket.close()
      }
    },

    async 'mock-prompt-too-long-compacts'(ctx) {
      const socket = await ctx.openSocket(await ctx.createSession())
      try {
        ctx.pinRuntime(socket)
        const start = socket.messages.length
        const since = requests.length
        socket.send({ type: 'user_message', content: `${PROMPT_TOO_LONG_TRIGGER}: the provider rejects this history as too long.` })
        await socket.waitFor((m) => m.type === 'message_complete', ctx.stepTimeoutMs, 'the turn to finish after compaction', start)
        const frames = socket.messages.slice(start)
        const shown = frames.find((m) => m.type === 'error')
        if (shown) throw new Error(`the rejection reached the user instead of being recovered: ${JSON.stringify(shown).slice(0, 300)}`)
        if (!frames.some((m) => m.type === 'system_notification' && m.subtype === 'compact_boundary')) {
          throw new Error('the rejected history was never compacted')
        }
        if (!streamedText(frames).trim()) throw new Error('no reply after the compacted retry')
        // Upstream saw the rejected request, the summary request, and the retry.
        const agentRequests = requests.slice(since).filter((request) => (request.body.tools ?? []).length > 0)
        if (agentRequests.length < 2) throw new Error(`expected the rejected request and its retry upstream, saw ${agentRequests.length}`)
      } finally {
        socket.close()
      }
    },

    async 'mock-relay-overflow-compacts'(ctx) {
      const socket = await ctx.openSocket(await ctx.createSession())
      try {
        ctx.pinRuntime(socket)
        const start = socket.messages.length
        const since = requests.length
        socket.send({ type: 'user_message', content: `${RELAY_OVERFLOW_TRIGGER}: the relay rejects this history as too long.` })
        await socket.waitFor((m) => m.type === 'message_complete', ctx.stepTimeoutMs, 'the turn to finish after compaction', start)
        const frames = socket.messages.slice(start)
        const shown = frames.find((m) => m.type === 'error')
        if (shown) throw new Error(`the relay's rejection reached the user instead of being recovered: ${JSON.stringify(shown).slice(0, 300)}`)
        if (!frames.some((m) => m.type === 'system_notification' && m.subtype === 'compact_boundary')) {
          throw new Error('the rejected history was never compacted')
        }
        if (!streamedText(frames).trim()) throw new Error('no reply after the compacted retry')
        // The 500 is an overflow, not an outage: the relay refuses the agent
        // request once and the compacted retry goes through, with no
        // transient-error retries in between.
        const agentRequests = requests.slice(since).filter((request) => (request.body.tools ?? []).length > 0)
        const rejected = agentRequests.filter((request) => request.outcome === 'error')
        if (rejected.length !== 1) throw new Error(`expected the relay to refuse the agent request once, it refused ${rejected.length}`)
        if (!agentRequests.some((request) => request.outcome === 'completed')) throw new Error('the compacted retry never reached the relay')
      } finally {
        socket.close()
      }
    },

    async 'mock-provider-invalid-key'(ctx) {
      let agentRequests = 0
      const upstream = Bun.serve({
        hostname: '127.0.0.1', port: 0,
        async fetch(request) {
          const body = await request.json() as { tools?: unknown[] }
          if ((body.tools ?? []).length > 0) agentRequests++
          return Response.json({ error: { type: 'authentication_error', message: 'Invalid credential' } }, { status: 401 })
        },
      })
      let providerId: string | undefined
      let socket: Awaited<ReturnType<typeof ctx.openSocket>> | undefined
      try {
        const response = await fetch(`${ctx.baseUrl}/api/providers`, {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            presetId: 'opencode-go', name: 'Invalid key fixture', apiKey: 'fixture-key',
            baseUrl: `http://127.0.0.1:${upstream.port}`, apiFormat: 'openai_chat',
            models: { main: 'deepseek-v4.1-flash', haiku: 'deepseek-v4.1-flash', sonnet: 'deepseek-v4.1-flash', opus: 'deepseek-v4.1-flash' },
          }),
        })
        if (!response.ok) throw new Error(`Creating invalid key provider failed: ${response.status}`)
        providerId = ((await response.json()) as { provider: { id: string } }).provider.id
        socket = await ctx.openSocket(await ctx.createSession())
        socket.send({ type: 'set_runtime_config', providerId, modelId: 'deepseek-v4.1-flash[1m]' })
        const start = socket.messages.length
        socket.send({ type: 'user_message', content: 'Please answer the invalid key fixture.' })
        const failure = await socket.waitFor(
          message => message.type === 'error' || message.type === 'api_retry',
          ctx.stepTimeoutMs, 'invalid key error without a retry', start,
        )
        if (failure.type === 'api_retry') throw new Error('invalid saved provider key was retried')
        if (failure.code !== 'authentication_failed' || !String(failure.message ?? '').includes('Invalid credential')) {
          throw new Error(`invalid key lost authentication classification or upstream detail: ${JSON.stringify(failure)}`)
        }
        await socket.waitFor(
          message => message.type === 'message_complete' || (message.type === 'session_state_changed' && message.state === 'idle'),
          ctx.stepTimeoutMs, 'invalid key turn to settle', start,
        )
        if (socket.messages.slice(start).some(message => message.type === 'api_retry')) throw new Error('invalid key turn emitted a retry')
        if (agentRequests !== 1) throw new Error(`invalid key reached the upstream ${agentRequests} times`)

        const next = socket.messages.length
        ctx.pinRuntime(socket)
        socket.send({ type: 'user_message', content: 'Reply with one short sentence.' })
        await socket.waitFor(message => message.type === 'message_complete', ctx.stepTimeoutMs, 'reply after switching providers', next)
        const recovered = socket.messages.slice(next)
        if (recovered.some(message => message.type === 'error') || !streamedText(recovered).trim()) {
          throw new Error('the same session did not recover after switching providers')
        }
      } finally {
        socket?.close()
        if (providerId) await fetch(`${ctx.baseUrl}/api/providers/${providerId}`, { method: 'DELETE' })
        await upstream.stop(true)
      }
    },

    async 'mock-provider-monthly-quota'(ctx) {
      const upstreamRequests: Array<{ tools?: unknown[] }> = []
      let temporaryRequests = 0
      const upstream = Bun.serve({
        hostname: '127.0.0.1', port: 0,
        async fetch(request) {
          const body = await request.json() as { tools?: unknown[]; messages?: unknown }
          upstreamRequests.push(body)
          if ((body.tools ?? []).length > 0 && JSON.stringify(body.messages).includes('TEMPORARY_RATE_LIMIT_FIXTURE')) {
            temporaryRequests++
            if (temporaryRequests === 1) {
              return Response.json({ error: { type: 'rate_limit_error', message: 'Too many requests, retry shortly.' } }, { status: 429 })
            }
            const chunk = (delta: object, finishReason: string | null) =>
              `data: ${JSON.stringify({ id: 'chatcmpl-fixture', object: 'chat.completion.chunk', model: 'fixture-model', choices: [{ index: 0, delta, finish_reason: finishReason }] })}\n\n`
            return new Response(chunk({ role: 'assistant', content: 'TEMPORARY_RATE_RECOVERED' }, null) + chunk({}, 'stop') + 'data: [DONE]\n\n', {
              headers: { 'content-type': 'text/event-stream' },
            })
          }
          return Response.json({
            type: 'error',
            error: { type: 'GoUsageLimitError', message: `Go usage limit exceeded ${'x'.repeat(600)}` },
            metadata: { workspace: 'fixture-workspace', limitName: 'monthly' },
          }, { status: 429 })
        },
      })
      let providerId: string | undefined
      let socket: Awaited<ReturnType<typeof ctx.openSocket>> | undefined
      try {
        const response = await fetch(`${ctx.baseUrl}/api/providers`, {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            presetId: 'custom', name: 'Monthly quota fixture', apiKey: 'fixture-key',
            baseUrl: `http://127.0.0.1:${upstream.port}`, apiFormat: 'openai_chat',
            models: { main: 'fixture-model', haiku: 'fixture-model', sonnet: 'fixture-model', opus: 'fixture-model' },
          }),
        })
        if (!response.ok) throw new Error(`Creating quota provider failed: ${response.status}`)
        providerId = ((await response.json()) as { provider: { id: string } }).provider.id
        const sessionId = await ctx.createSession()
        socket = await ctx.openSocket(sessionId)
        socket.send({ type: 'set_runtime_config', providerId, modelId: 'fixture-model' })
        const start = socket.messages.length
        socket.send({ type: 'user_message', content: 'Please answer the quota fixture.' })
        const failure = await socket.waitFor(
          message => message.type === 'error' || message.type === 'api_retry',
          ctx.stepTimeoutMs, 'monthly quota error without a retry', start,
        )
        if (failure.type === 'api_retry') throw new Error('monthly quota was retried as a temporary 429')
        if (failure.code !== 'billing_error') throw new Error(`monthly quota classified as ${failure.code}`)
        const detail = String(failure.message ?? '')
        if (!detail.includes(`Go usage limit exceeded ${'x'.repeat(600)}`) || !detail.includes('monthly')) {
          throw new Error(`monthly quota lost upstream details: ${detail}`)
        }
        if (!/reset/i.test(detail) || !/switch.*provider/i.test(detail) || /\/login|Failed to authenticate/i.test(detail)) {
          throw new Error(`monthly quota has incorrect guidance: ${detail}`)
        }
        await socket.waitFor(
          message => message.type === 'message_complete' || (message.type === 'session_state_changed' && message.state === 'idle'),
          ctx.stepTimeoutMs, 'failed turn to settle', start,
        )
        const agentRequests = upstreamRequests.filter(request => (request.tools ?? []).length > 0)
        if (agentRequests.length !== 1) throw new Error(`monthly quota reached the upstream ${agentRequests.length} times`)

        let savedError: { id: string } | undefined
        const historyDeadline = Date.now() + 5_000
        while (!savedError && Date.now() < historyDeadline) {
          const historyResponse = await fetch(`${ctx.baseUrl}/api/sessions/${sessionId}/messages?mode=full`)
          if (!historyResponse.ok) throw new Error(`loading quota history failed: ${historyResponse.status}`)
          const history = await historyResponse.json() as { messages: Array<{ id: string; isApiErrorMessage?: boolean; error?: string; content?: unknown }> }
          savedError = history.messages.find(message => message.isApiErrorMessage && message.error === 'billing_error' && JSON.stringify(message.content).includes('Go usage limit exceeded'))
          if (!savedError) await Bun.sleep(50)
        }
        if (!savedError) {
          throw new Error('the saved history lost the quota error identity or upstream detail')
        }
        if (failure.transcriptMessageId !== savedError.id) throw new Error('live and saved quota errors lost their shared transcript identity')

        const next = socket.messages.length
        ctx.pinRuntime(socket)
        socket.send({ type: 'user_message', content: 'Reply with one short sentence.' })
        await socket.waitFor(message => message.type === 'message_complete', ctx.stepTimeoutMs, 'reply after switching providers', next)
        const recovered = socket.messages.slice(next)
        if (recovered.some(message => message.type === 'error') || !streamedText(recovered).trim()) {
          throw new Error('the same session did not recover after switching providers')
        }

        const rateSocket = await ctx.openSocket(await ctx.createSession())
        try {
          rateSocket.send({ type: 'set_runtime_config', providerId, modelId: 'fixture-model' })
          const rateStart = rateSocket.messages.length
          rateSocket.send({ type: 'user_message', content: 'TEMPORARY_RATE_LIMIT_FIXTURE' })
          await rateSocket.waitFor(message => message.type === 'message_complete', ctx.stepTimeoutMs, 'temporary 429 to recover', rateStart)
          const rateFrames = rateSocket.messages.slice(rateStart)
          if (!rateFrames.some(message => message.type === 'api_retry') ||
            !streamedText(rateFrames).includes('TEMPORARY_RATE_RECOVERED') || temporaryRequests !== 2) {
            throw new Error(`temporary 429 did not retry and recover (requests: ${temporaryRequests})`)
          }
        } finally {
          rateSocket.close()
        }
      } finally {
        socket?.close()
        if (providerId) await fetch(`${ctx.baseUrl}/api/providers/${providerId}`, { method: 'DELETE' })
        await upstream.stop(true)
      }
    },

    async 'mock-upstream-error-recovers'(ctx) {
      for (const sample of [
        { trigger: UPSTREAM_ERROR_TRIGGER, message: UPSTREAM_ERROR_MESSAGE, code: undefined, authentication: undefined },
        { trigger: KIMI_USAGE_LIMIT_TRIGGER, message: KIMI_USAGE_LIMIT_MESSAGE, code: 'billing_error', authentication: false },
        { trigger: GOOGLE_ADC_QUOTA_PROJECT_TRIGGER, message: GOOGLE_ADC_QUOTA_PROJECT_MESSAGE, code: 'authentication_failed', authentication: true },
      ]) {
        const socket = await ctx.openSocket(await ctx.createSession())
        try {
          ctx.pinRuntime(socket)
          const start = socket.messages.length
          socket.send({ type: 'user_message', content: `${sample.trigger}: this request should fail upstream.` })
          const failure = await socket.waitFor(
            (m) => m.type === 'error' || (m.type === 'message_complete' && streamedText(socket.messages.slice(start)).length === 0),
            ctx.stepTimeoutMs,
            `an error frame for ${sample.trigger}`,
            start,
          )
          if (failure.type !== 'error') {
            throw new Error(`${sample.trigger} completed silently with no error shown to the user`)
          }
          if (sample.code && failure.code !== sample.code) {
            throw new Error(`${sample.trigger} returned ${failure.code}, expected ${sample.code}`)
          }
          const detail = String(failure.message ?? '')
          if (!detail.includes(sample.message)) throw new Error(`${sample.trigger} lost the upstream error message: ${detail}`)
          if (sample.authentication !== undefined && /\/login|Failed to authenticate/i.test(detail) !== sample.authentication) {
            throw new Error(`${sample.trigger} showed incorrect authentication guidance: ${detail}`)
          }
          // Let the failed turn finish settling before the next prompt.
          await socket.waitFor(
            (m) => m.type === 'message_complete' || (m.type === 'session_state_changed' && m.state === 'idle'),
            ctx.stepTimeoutMs,
            'failed turn to settle',
            start,
          ).catch(() => undefined)

          const next = socket.messages.length
          socket.send({ type: 'user_message', content: 'Reply with one short sentence.' })
          await socket.waitFor((m) => m.type === 'message_complete', ctx.stepTimeoutMs, 'message_complete after an upstream error', next)
          const recovered = socket.messages.slice(next)
          if (recovered.some((m) => m.type === 'error') || !streamedText(recovered).trim()) {
            throw new Error(`the session did not answer again after ${sample.trigger}`)
          }
        } finally {
          socket.close()
        }
      }
    },
  }
}

/** Upstream request log written next to the run's other artifacts. */
export function describeRequests(requests: readonly RecordedRequest[]) {
  return requests.map((request) => ({
    path: request.path,
    stream: request.stream,
    model: request.body.model,
    tools: (request.body.tools ?? []).length,
    lastRole: request.body.messages?.[request.body.messages.length - 1]?.role,
    outcome: request.outcome,
  }))
}
