import { expect, test } from 'bun:test'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { createSandboxedTestEnvironment } from '../../scripts/pr/test-environment.js'
import type { AppState } from '../state/AppState.js'
import { getDefaultAppState } from '../state/AppStateStore.js'
import {
  hasPendingBackgroundAgentNotifications,
  hasRunningBackgroundAgentTasks,
} from './print.js'

function response(content: Record<string, unknown>[], stopReason: string) {
  const event = (type: string, fields: Record<string, unknown>) =>
    `event: ${type}\ndata: ${JSON.stringify({ type, ...fields })}\n\n`
  return new Response([
    event('message_start', { message: {
      id: crypto.randomUUID(), type: 'message', role: 'assistant',
      model: 'claude-sonnet-4-5', content: [], stop_reason: null,
      stop_sequence: null, usage: { input_tokens: 1, output_tokens: 0 },
    } }),
    ...content.flatMap((block, index) => [
      event('content_block_start', { index, content_block: block.type === 'tool_use' ? { ...block, input: {} } : { type: 'text', text: '' } }),
      event('content_block_delta', { index, delta: block.type === 'tool_use'
        ? { type: 'input_json_delta', partial_json: JSON.stringify(block.input) }
        : { type: 'text_delta', text: block.text } }),
      event('content_block_stop', { index }),
    ]),
    event('message_delta', { delta: { stop_reason: stopReason, stop_sequence: null }, usage: { output_tokens: 1 } }),
    event('message_stop', {}),
  ].join(''), { headers: { 'content-type': 'text/event-stream' } })
}

test('publishes real shell terminals while the model is still working, without repeating them on follow-up', async () => {
  const home = await mkdtemp(join(tmpdir(), 'shell-terminal-stream-'))
  let releaseModel!: () => void
  const modelBlocked = new Promise<void>(resolve => { releaseModel = resolve })
  let waitingForModel = false
  let requestCount = 0
  let sawModelNotification = false
  let sawNotificationGuidance = false
  const server = Bun.serve({ hostname: '127.0.0.1', port: 0, async fetch(request) {
    if (request.method !== 'POST') return new Response('ok')
    const body = await request.json() as { messages: unknown[] }
    if (new URL(request.url).pathname.includes('count_tokens')) return Response.json({ input_tokens: 1 })
    requestCount++
    if (requestCount === 1) {
      return response([0, 7].map(code => ({
        type: 'tool_use', id: `real-shell-${code}`, name: 'Bash',
        input: { command: `exit ${code}`, description: `real exit ${code}`, run_in_background: true },
      })), 'tool_use')
    }
    if (requestCount === 2) {
      waitingForModel = true
      await modelBlocked
    }
    if (JSON.stringify(body.messages).includes('<task-notification>')) {
      sawModelNotification = true
      sawNotificationGuidance = JSON.stringify(body.messages).includes('Treat background task notifications as internal lifecycle updates')
    }
    return response([{ type: 'text', text: 'Finished developing.' }], 'end_turn')
  } })
  const child = Bun.spawn([process.execPath, '--no-env-file', resolve('bin/claude-haha'),
    '--bare', '-p', '--verbose', '--input-format', 'stream-json', '--output-format', 'stream-json',
    '--dangerously-skip-permissions'], {
    cwd: home,
    env: createSandboxedTestEnvironment(home, {
      NODE_ENV: 'production', CI: '1', CC_HAHA_SKIP_DOTENV: '1',
      CALLER_DIR: home, ANTHROPIC_API_KEY: 'loopback-fixture-key',
      ANTHROPIC_BASE_URL: `http://127.0.0.1:${server.port}`,
      ANTHROPIC_MODEL: 'claude-sonnet-4-5',
      CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
      DISABLE_AUTOUPDATER: '1', DISABLE_TELEMETRY: '1', DISABLE_ERROR_REPORTING: '1',
    }), stdin: 'pipe', stdout: 'pipe', stderr: 'pipe',
  })
  const events: { type?: string; subtype?: string; task_id?: string; tool_use_id?: string; status?: string }[] = []
  const stdout = (async () => {
    let pending = ''
    for await (const chunk of child.stdout) {
      pending += new TextDecoder().decode(chunk)
      const lines = pending.split('\n')
      pending = lines.pop()!
      for (const line of lines) if (line.trim()) events.push(JSON.parse(line))
    }
  })()
  const stderr = new Response(child.stderr).text()
  const terminals = () => events.filter(event => event.subtype === 'task_notification')
  try {
    child.stdin.write(`${JSON.stringify({ type: 'user', message: { role: 'user', content: 'Run the checks and continue developing.' } })}\n`)
    const deadline = Date.now() + 15_000
    while ((!waitingForModel || terminals().length < 2) && Date.now() < deadline) await Bun.sleep(20)
    expect(waitingForModel).toBe(true)
    expect(events.filter(event => event.subtype === 'task_started')).toHaveLength(2)
    // The upstream is intentionally still pending: no model turn has ended,
    // and the later-priority notification commands have not been consumed.
    expect(terminals().map(event => [event.tool_use_id, event.status]).sort()).toEqual([
      ['real-shell-0', 'completed'], ['real-shell-7', 'failed'],
    ])
    expect(events.some(event => event.type === 'result')).toBe(false)
    for (const terminal of terminals()) {
      const startIndex = events.findIndex(event => event.subtype === 'task_started' && event.task_id === terminal.task_id)
      expect(startIndex).toBeGreaterThanOrEqual(0)
      expect(startIndex).toBeLessThan(events.indexOf(terminal))
    }
    releaseModel()
    child.stdin.end()
    expect(await child.exited).toBe(0)
    await stdout
    expect(terminals()).toHaveLength(2)
    expect(sawModelNotification).toBe(true)
    expect(sawNotificationGuidance).toBe(true)
    expect(await stderr).toBe('')
  } finally {
    releaseModel()
    child.kill()
    await child.exited
    await stdout
    server.stop(true)
    await rm(home, { recursive: true, force: true })
  }
}, 30_000)

test('flushes deferred local_agent follow-up while a local_bash task is still running', async () => {
  const home = await mkdtemp(join(tmpdir(), 'bg-agent-with-bash-'))
  let sawAgentFollowUpWhileBashRunning = false
  let bashTaskId: string | undefined
  let requestCount = 0

  const server = Bun.serve({ hostname: '127.0.0.1', port: 0, async fetch(request) {
    if (request.method !== 'POST') return new Response('ok')
    const body = await request.json() as { messages: unknown[] }
    if (new URL(request.url).pathname.includes('count_tokens')) return Response.json({ input_tokens: 1 })

    const serialized = JSON.stringify(body.messages)
    if (
      JSON.stringify(body.messages[0]).includes('QUICK_SUBAGENT_PROBE') &&
      !serialized.includes('LAUNCH_BOTH_TASKS')
    ) {
      return response([{ type: 'text', text: 'SUBAGENT_DONE_RESULT' }], 'end_turn')
    }

    requestCount++
    if (requestCount === 1) {
      return response([
        {
          type: 'tool_use', id: 'tool-bg-bash', name: 'Bash',
          input: { command: 'sleep 30', description: 'long-lived bg shell', run_in_background: true },
        },
        {
          type: 'tool_use', id: 'tool-bg-agent', name: 'Agent',
          input: {
            description: 'quick helper',
            prompt: 'QUICK_SUBAGENT_PROBE',
            subagent_type: 'general-purpose',
            run_in_background: true,
          },
        },
      ], 'tool_use')
    }

    if (serialized.includes('<task-notification>') && serialized.includes('SUBAGENT_DONE_RESULT')) {
      const bashNotified = events.some(
        event => event.subtype === 'task_notification' && event.tool_use_id === 'tool-bg-bash',
      )
      if (!bashNotified) {
        sawAgentFollowUpWhileBashRunning = true
      }
      return response([{ type: 'text', text: 'Processed subagent result while bash is still running.' }], 'end_turn')
    }

    return response([{ type: 'text', text: 'Acknowledged.' }], 'end_turn')
  } })

  const child = Bun.spawn([process.execPath, '--no-env-file', resolve('bin/claude-haha'),
    '-p', '--verbose', '--input-format', 'stream-json', '--output-format', 'stream-json',
    '--dangerously-skip-permissions'], {
    cwd: home,
    env: createSandboxedTestEnvironment(home, {
      NODE_ENV: 'production', CI: '1', CC_HAHA_SKIP_DOTENV: '1',
      CALLER_DIR: home, ANTHROPIC_API_KEY: 'loopback-fixture-key',
      ANTHROPIC_BASE_URL: `http://127.0.0.1:${server.port}`,
      ANTHROPIC_MODEL: 'claude-sonnet-4-5',
      CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
      DISABLE_AUTOUPDATER: '1', DISABLE_TELEMETRY: '1', DISABLE_ERROR_REPORTING: '1',
    }), stdin: 'pipe', stdout: 'pipe', stderr: 'pipe',
  })

  const events: {
    type?: string
    subtype?: string
    task_id?: string
    tool_use_id?: string
    status?: string
    task_type?: string
    result?: string
  }[] = []
  const stdout = (async () => {
    let pending = ''
    for await (const chunk of child.stdout) {
      pending += new TextDecoder().decode(chunk)
      const lines = pending.split('\n')
      pending = lines.pop()!
      for (const line of lines) if (line.trim()) events.push(JSON.parse(line))
    }
  })()
  const stderr = new Response(child.stderr).text()

  try {
    child.stdin.write(`${JSON.stringify({
      type: 'user',
      message: { role: 'user', content: 'LAUNCH_BOTH_TASKS: launch both background tasks.' },
    })}\n`)

    const followUpDeadline = Date.now() + 15_000
    while (
      (!sawAgentFollowUpWhileBashRunning || !events.some(event => event.type === 'result')) &&
      Date.now() < followUpDeadline
    ) {
      await Bun.sleep(25)
    }

    const bashStart = events.find(
      event => event.subtype === 'task_started' && event.tool_use_id === 'tool-bg-bash',
    )
    bashTaskId = bashStart?.task_id
    expect(bashTaskId).toBeTruthy()
    expect(events.some(
      event => event.subtype === 'task_notification' && event.tool_use_id === 'tool-bg-agent' && event.status === 'completed',
    )).toBe(true)
    expect(events.some(
      event => event.subtype === 'task_notification' && event.tool_use_id === 'tool-bg-bash',
    )).toBe(false)
    expect(sawAgentFollowUpWhileBashRunning).toBe(true)
    expect(events.some(event => event.type === 'result')).toBe(true)

    // The CLI wait loop must stay alive while local_bash is running, then exit
    // cleanly once the background bash task is stopped and stdin closes.
    child.stdin.write(`${JSON.stringify({
      type: 'control_request',
      request_id: 'stop-bg-bash',
      request: { subtype: 'stop_task', task_id: bashTaskId },
    })}\n`)
    child.stdin.end()

    const stopDeadline = Date.now() + 10_000
    while (
      !events.some(event => event.subtype === 'task_notification' && event.task_id === bashTaskId) &&
      Date.now() < stopDeadline
    ) {
      await Bun.sleep(25)
    }
    expect(await child.exited).toBe(0)
    await stdout
    expect(await stderr).toBe('')
  } finally {
    child.kill()
    await child.exited
    await stdout
    server.stop(true)
    await rm(home, { recursive: true, force: true })
  }
}, 30_000)

test('hasRunningBackgroundAgentTasks ignores local_bash and non-background or finished tasks', () => {
  const base = getDefaultAppState()
  const makeState = (tasks: Record<string, Partial<AppState['tasks'][string]>>): AppState => ({
    ...base,
    tasks: tasks as AppState['tasks'],
  })

  expect(hasRunningBackgroundAgentTasks(makeState({
    bash1: { id: 'bash1', type: 'local_bash', status: 'running', isBackgrounded: true },
    mate1: { id: 'mate1', type: 'in_process_teammate', status: 'running' },
    doneAgent: { id: 'doneAgent', type: 'local_agent', status: 'completed', isBackgrounded: true },
    fgAgent: { id: 'fgAgent', type: 'local_agent', status: 'running', isBackgrounded: false },
  }))).toBe(false)

  expect(hasRunningBackgroundAgentTasks(makeState({
    bash1: { id: 'bash1', type: 'local_bash', status: 'running', isBackgrounded: true },
    agent1: { id: 'agent1', type: 'local_agent', status: 'running', isBackgrounded: true },
  }))).toBe(true)

  expect(hasRunningBackgroundAgentTasks(makeState({
    workflow1: { id: 'workflow1', type: 'local_workflow', status: 'running', isBackgrounded: true },
  }))).toBe(true)

  expect(hasPendingBackgroundAgentNotifications(makeState({
    bash1: { id: 'bash1', type: 'local_bash', status: 'killed', isBackgrounded: true, notified: false },
    pausedWf: { id: 'pausedWf', type: 'local_workflow', status: 'paused', notified: false },
    childAgent: { id: 'childAgent', type: 'local_agent', status: 'killed', isBackgrounded: true, notified: false, ownerAgentId: 'parent-1' },
    fgAgent: { id: 'fgAgent', type: 'local_agent', status: 'killed', isBackgrounded: false, notified: false },
    notifiedAgent: { id: 'notifiedAgent', type: 'local_agent', status: 'killed', isBackgrounded: true, notified: true },
  }))).toBe(false)

  expect(hasPendingBackgroundAgentNotifications(makeState({
    unnotifiedKilledAgent: { id: 'unnotifiedKilledAgent', type: 'local_agent', status: 'killed', isBackgrounded: true, notified: false },
  }))).toBe(true)

  expect(hasPendingBackgroundAgentNotifications(makeState({
    unnotifiedCompletedWf: { id: 'unnotifiedCompletedWf', type: 'local_workflow', status: 'completed', notified: false },
  }))).toBe(true)
})

test('flushes heldBackResult promptly when local_agent settles without a follow-up turn while local_bash stays alive', async () => {
  const home = await mkdtemp(join(tmpdir(), 'held-result-with-bash-'))
  let releaseSubagent!: () => void
  const subagentHold = new Promise<void>(resolve => { releaseSubagent = resolve })
  let requestCount = 0

  const server = Bun.serve({ hostname: '127.0.0.1', port: 0, async fetch(request) {
    if (request.method !== 'POST') return new Response('ok')
    const body = await request.json() as { messages: unknown[] }
    if (new URL(request.url).pathname.includes('count_tokens')) return Response.json({ input_tokens: 1 })

    const serialized = JSON.stringify(body.messages)
    if (
      JSON.stringify(body.messages[0]).includes('HOLD_SUBAGENT_PROBE') &&
      !serialized.includes('LAUNCH_HELD_RESULT_CASE')
    ) {
      await Promise.race([
        subagentHold,
        new Promise<void>(resolve => {
          if (request.signal.aborted) {
            resolve()
            return
          }
          request.signal.addEventListener('abort', () => resolve(), { once: true })
        }),
      ])
      return response([{ type: 'text', text: 'SUBAGENT_ABORTED' }], 'end_turn')
    }

    requestCount++
    if (requestCount === 1) {
      return response([
        {
          type: 'tool_use', id: 'tool-held-bash', name: 'Bash',
          input: { command: 'sleep 30', description: 'long-lived bg shell', run_in_background: true },
        },
        {
          type: 'tool_use', id: 'tool-held-agent', name: 'Agent',
          input: {
            description: 'slow helper',
            prompt: 'HOLD_SUBAGENT_PROBE',
            subagent_type: 'general-purpose',
            run_in_background: true,
          },
        },
      ], 'tool_use')
    }

    return response([{ type: 'text', text: 'Both tasks running in background.' }], 'end_turn')
  } })

  const child = Bun.spawn([process.execPath, '--no-env-file', resolve('bin/claude-haha'),
    '-p', '--verbose', '--input-format', 'stream-json', '--output-format', 'stream-json',
    '--dangerously-skip-permissions'], {
    cwd: home,
    env: createSandboxedTestEnvironment(home, {
      NODE_ENV: 'production', CI: '1', CC_HAHA_SKIP_DOTENV: '1',
      CALLER_DIR: home, ANTHROPIC_API_KEY: 'loopback-fixture-key',
      ANTHROPIC_BASE_URL: `http://127.0.0.1:${server.port}`,
      ANTHROPIC_MODEL: 'claude-sonnet-4-5',
      CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
      DISABLE_AUTOUPDATER: '1', DISABLE_TELEMETRY: '1', DISABLE_ERROR_REPORTING: '1',
    }), stdin: 'pipe', stdout: 'pipe', stderr: 'pipe',
  })

  const events: {
    type?: string
    subtype?: string
    task_id?: string
    tool_use_id?: string
    status?: string
  }[] = []
  const stdout = (async () => {
    let pending = ''
    for await (const chunk of child.stdout) {
      pending += new TextDecoder().decode(chunk)
      const lines = pending.split('\n')
      pending = lines.pop()!
      for (const line of lines) if (line.trim()) events.push(JSON.parse(line))
    }
  })()
  const stderr = new Response(child.stderr).text()

  try {
    child.stdin.write(`${JSON.stringify({
      type: 'user',
      message: { role: 'user', content: 'LAUNCH_HELD_RESULT_CASE: launch both tasks.' },
    })}\n`)

    const startDeadline = Date.now() + 15_000
    while (
      (!events.some(event => event.subtype === 'task_started' && event.tool_use_id === 'tool-held-bash') ||
        !events.some(event => event.subtype === 'task_started' && event.tool_use_id === 'tool-held-agent') ||
        requestCount < 2) &&
      Date.now() < startDeadline
    ) {
      await Bun.sleep(25)
    }

    const bashTaskId = events.find(
      event => event.subtype === 'task_started' && event.tool_use_id === 'tool-held-bash',
    )?.task_id
    const agentTaskId = events.find(
      event => event.subtype === 'task_started' && event.tool_use_id === 'tool-held-agent',
    )?.task_id
    expect(bashTaskId).toBeTruthy()
    expect(agentTaskId).toBeTruthy()
    // Give Turn 1 a moment to reach result hold-back while the background agent is still running.
    await Bun.sleep(250)
    expect(events.some(event => event.type === 'result')).toBe(false)

    // Interrupt suppresses background follow-ups while leaving local_bash running,
    // then stop_task settles the local_agent without starting a follow-up turn.
    child.stdin.write(`${JSON.stringify({
      type: 'control_request',
      request_id: 'interrupt-turn',
      request: { subtype: 'interrupt' },
    })}\n`)
    child.stdin.write(`${JSON.stringify({
      type: 'control_request',
      request_id: 'stop-held-agent',
      request: { subtype: 'stop_task', task_id: agentTaskId },
    })}\n`)

    const resultDeadline = Date.now() + 5_000
    while (!events.some(event => event.type === 'result') && Date.now() < resultDeadline) {
      await Bun.sleep(25)
    }

    expect(events.some(event => event.type === 'result')).toBe(true)
    expect(events.some(
      event => event.subtype === 'task_notification' && event.task_id === bashTaskId,
    )).toBe(false)

    // Cleanly stop the surviving local_bash task and close stdin.
    child.stdin.write(`${JSON.stringify({
      type: 'control_request',
      request_id: 'stop-held-bash',
      request: { subtype: 'stop_task', task_id: bashTaskId },
    })}\n`)
    child.stdin.end()

    const stopDeadline = Date.now() + 10_000
    while (
      !events.some(event => event.subtype === 'task_notification' && event.task_id === bashTaskId) &&
      Date.now() < stopDeadline
    ) {
      await Bun.sleep(25)
    }
    expect(await child.exited).toBe(0)
    await stdout
    expect(await stderr).toBe('')
  } finally {
    releaseSubagent()
    child.kill()
    await child.exited
    await stdout
    server.stop(true)
    await rm(home, { recursive: true, force: true })
  }
}, 30_000)
