import { afterEach, beforeEach, expect, setSystemTime, spyOn, test } from 'bun:test'
import { mkdtemp, mkdir, realpath, rm } from 'node:fs/promises'
import * as nodeCrypto from 'crypto'
import * as os from 'node:os'
import { join } from 'node:path'
import { Worker } from 'node:worker_threads'
import { setProjectDirectoryWorkerFactoryForTests } from '../../services/mcp/projectDirectoryIo.js'
import { createSandboxedTestEnvironment } from '../../../scripts/pr/test-environment.js'
import { migrationMaintenance } from '../migrationMaintenance.js'
import { CronService, type CronTask } from './cronService.js'
import { CronScheduler, type TaskRun } from './cronScheduler.js'
import { resetScheduledRunReadModelForTests } from './localIndex/scheduledRunReadModel.js'
import { configureScheduledTaskHost } from './scheduledTaskHost.js'
import { setScheduledSessionTaskExecutor } from './scheduledTaskExecution.js'
import { claimScheduledTaskReceipt, scheduledTaskReceiptsDir } from './scheduledTaskReceipts.js'
import { conversationService } from './conversationService.js'
import { sessionService } from './sessionService.js'
import * as handler from '../ws/handler.js'
import * as catalog from './sessionModelCatalog.js'
import { emitSessionTurnEvent } from './sessionTurnEvents.js'
import { DesktopUiPreferencesService } from './desktopUiPreferencesService.js'
import { handleScheduledTasksApi } from '../api/scheduled-tasks.js'
import { sessionMessageUuid } from '../../utils/sessionMessageInbox.js'

let root: string
let savedEnv: NodeJS.ProcessEnv
const restores: Array<() => void> = []

beforeEach(async () => {
  root = await realpath(await mkdtemp(join(os.tmpdir(), 'cron-admission-')))
  savedEnv = { ...process.env }
  const environment = createSandboxedTestEnvironment(root, {
    CC_HAHA_LOCAL_INDEX: 'off',
    CLAUDE_CLI_PATH: join(root, 'fixture-cli.ts'),
  })
  for (const key of Object.keys(process.env)) delete process.env[key]
  Object.assign(process.env, environment)
  const home = spyOn(os, 'homedir').mockReturnValue(root)
  const fetch = spyOn(globalThis, 'fetch').mockRejectedValue(new Error('Forbidden network call'))
  restores.push(() => home.mockRestore(), () => fetch.mockRestore())
})

afterEach(async () => {
  await migrationMaintenance.drain()
  for (const restore of restores.splice(0).reverse()) restore()
  await setProjectDirectoryWorkerFactoryForTests()
  await resetScheduledRunReadModelForTests()
  migrationMaintenance.resetForTests()
  for (const key of Object.keys(process.env)) delete process.env[key]
  Object.assign(process.env, savedEnv)
  await rm(root, { recursive: true, force: true })
})

function deferred<T = void>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>(done => { resolve = done })
  return { promise, resolve }
}

async function until(check: () => boolean) {
  const deadline = performance.now() + 12_000
  while (!check() && performance.now() < deadline) await Bun.sleep(5)
  expect(check()).toBe(true)
}

async function tasks(cron: CronService, recurring: boolean, kind?: 'new-session' | 'session', prefix = 'project') {
  const created: CronTask[] = []
  for (let i = 0; i < 24; i++) {
    const folderPath = join(root, `${prefix}-${i}`)
    await mkdir(folderPath)
    created.push(await cron.createTask({
      cron: '* * * * *', prompt: 'fixture only', recurring, folderPath,
      notification: { enabled: false, channels: [] },
      ...(kind ? {
        execution: kind === 'session' ? { kind, targetSessionId: `target-${i}` } : { kind },
        sourceSessionId: kind === 'new-session' ? 'fixture-source' : undefined,
      } : {}),
    }))
  }
  return created
}

function stubCli(scheduler: CronScheduler, completion = deferred<number>()) {
  const launched: string[] = []
  const environment = spyOn(scheduler as any, 'buildTaskChildEnv').mockResolvedValue({ HOME: root, CLAUDE_CONFIG_DIR: process.env.CLAUDE_CONFIG_DIR })
  const spawn = spyOn(Bun, 'spawn').mockImplementation(((_args: unknown, options: { cwd: string }) => {
    launched.push(options.cwd)
    return {
      pid: -1,
      stdin: { write() {}, end() {} },
      stdout: new ReadableStream({ async start(controller) {
        await completion.promise
        controller.enqueue(new TextEncoder().encode(JSON.stringify({ type: 'result', is_error: false, result: 'fixture only' }) + '\n'))
        controller.close()
      } }),
      stderr: new ReadableStream({ start(controller) { controller.close() } }),
      exited: completion.promise,
      kill() { completion.resolve(0) },
    }
  }) as any)
  restores.push(() => environment.mockRestore(), () => spawn.mockRestore())
  return { launched, completion }
}

function observeStandalone(scheduler: CronScheduler) {
  const pending: Promise<TaskRun>[] = []
  const finished: TaskRun[] = []
  const execute = scheduler.executeTask.bind(scheduler)
  const spy = spyOn(scheduler, 'executeTask').mockImplementation((...args) => {
    const result = execute(...args)
    pending.push(result)
    void result.then(run => finished.push(run), () => {})
    return result
  })
  restores.push(() => spy.mockRestore())
  return { pending, finished }
}

async function holdDirectoryWorkers() {
  const gate = new Int32Array(new SharedArrayBuffer(8))
  await setProjectDirectoryWorkerFactoryForTests(script => new Worker(`
    const { workerData } = require('node:worker_threads');
    const nativeFs = require('node:fs');
    const gate = new Int32Array(workerData.gate);
    const original = nativeFs.statSync;
    nativeFs.statSync = function(path, ...args) {
      Atomics.store(gate, 0, 1);
      Atomics.wait(gate, 1, 0);
      return original.call(nativeFs, path, ...args);
    };
    ${script}
  `, { eval: true, workerData: { gate: gate.buffer } }))
  return {
    entered: () => !!Atomics.load(gate, 0),
    release: () => { Atomics.store(gate, 1, 1); Atomics.notify(gate, 1) },
  }
}

test.each([true, false])('one tick admits all valid standalone tasks while their CLI remains concurrent (recurring=%s)', async recurring => {
  const cron = new CronService()
  const scheduler = new CronScheduler(cron)
  const created = await tasks(cron, recurring)
  const cli = stubCli(scheduler)
  const observed = observeStandalone(scheduler)
  const now = new Date()
  try {
    await scheduler.tick(now)
    expect(observed.pending).toHaveLength(created.length)
    expect(scheduler.hasActiveWork()).toBe(true)
    await scheduler.tick(now)
    expect(observed.pending).toHaveLength(created.length)
    await until(() => cli.launched.length + observed.finished.length === created.length)
    // Every CLI starts before any CLI is released: only preparation may queue.
    expect(cli.launched.toSorted()).toEqual(created.map(task => task.folderPath!).toSorted())
    expect(observed.finished).toHaveLength(0)
    cli.completion.resolve(0)
    expect((await Promise.all(observed.pending)).every(run => run.status === 'completed')).toBe(true)
    expect((await cron.listTasks()).every(task => recurring ? task.enabled !== false : task.enabled === false)).toBe(true)
    await scheduler.tick(now)
    // A separate scheduler must honor the persisted lastFiredAt as well.
    await new CronScheduler(cron).tick(now)
    expect(cli.launched).toHaveLength(created.length)
    await until(() => !scheduler.hasActiveWork())
    expect(await scheduler.getRecentRuns(100)).toHaveLength(created.length)
  } finally {
    cli.completion.resolve(0)
    await Promise.allSettled(observed.pending)
    scheduler.stop()
  }
})

function installSessionHost(blockProcesses = true) {
  const blockSpawn = blockProcesses ? spyOn(Bun, 'spawn').mockImplementation(() => { throw new Error('Forbidden process spawn') }) : undefined
  const state = spyOn(handler, 'getSessionTurnState').mockReturnValue('idle')
  const runtime = spyOn(handler, 'getCollaborationRuntime').mockResolvedValue({ providerId: 'fixture', modelId: 'fixture-model' })
  const validate = spyOn(catalog, 'validateSessionRuntime').mockImplementation(async value => value)
  const resolve = spyOn(catalog, 'resolveSessionRuntime').mockResolvedValue({ providerId: 'fixture', modelId: 'fixture-model' } as any)
  const source = spyOn(sessionService, 'getSessionLaunchInfo').mockImplementation(async () => ({ workDir: root, permissionMode: 'default' }) as any)
  const summary = spyOn(sessionService, 'getSessionSummary').mockResolvedValue({ id: 'fixture-target' } as any)
  const directory = spyOn(sessionService, 'getSessionWorkDir').mockResolvedValue(root)
  const deliveries: Array<() => void> = []
  const send = spyOn(handler, 'submitScheduledTaskTurn').mockImplementation(async (id, _content, options) => {
    emitSessionTurnEvent({ type: 'output', sessionId: id, message: { type: 'system', subtype: 'session_message_receipt', message_id: options.messageId, status: 'consumed' } })
    deliveries.push(() => emitSessionTurnEvent({ type: 'output', sessionId: id, message: { type: 'result', is_error: false, result: 'fixture only' } }))
    return { status: 'queued' }
  })
  restores.push(...[state, runtime, validate, resolve, source, summary, directory, send].map(spy => () => spy.mockRestore()))
  restores.push(configureScheduledTaskHost('127.0.0.1', 1))
  if (blockSpawn) restores.push(() => blockSpawn.mockRestore())
  return { deliveries, blockSpawn }
}

test.each(['new-session', 'session'] as const)('one tick admits all %s tasks through the real session host without serializing turns', async kind => {
  const cron = new CronService()
  const scheduler = new CronScheduler(cron)
  const created = await tasks(cron, true, kind)
  const { deliveries, blockSpawn } = installSessionHost()
  const workers = kind === 'new-session' ? await holdDirectoryWorkers() : undefined
  const create = spyOn(sessionService, 'createSession')
  restores.push(() => create.mockRestore())
  try {
    await scheduler.tick(new Date())
    expect(scheduler.hasActiveWork()).toBe(true)
    if (workers) {
      await until(workers.entered)
      // Give receipt/history I/O time to expose every competing preparation.
      await Bun.sleep(150)
      expect(create).toHaveBeenCalledTimes(1)
      workers.release()
    }
    await until(() => deliveries.length === created.length || !scheduler.hasActiveWork())
    expect(deliveries).toHaveLength(created.length)
    expect((await scheduler.getRecentRuns(100)).every(run => run.status === 'running')).toBe(true)
    deliveries.forEach(deliver => deliver())
    await migrationMaintenance.drain()
    const runs = await scheduler.getRecentRuns(100)
    expect(runs).toHaveLength(created.length)
    expect(runs.every(run => run.status === 'completed' && !!run.sessionId)).toBe(true)
    expect(blockSpawn).not.toHaveBeenCalled()
    expect(scheduler.hasActiveWork()).toBe(false)
  } finally {
    workers?.release()
    deliveries.forEach(deliver => deliver())
    scheduler.stop()
    await migrationMaintenance.drain()
  }
})

test('standalone and new-session preparations share admission across scheduler instances', async () => {
  const cron = new CronService()
  const standalone = new CronScheduler(cron)
  const sessions = new CronScheduler(cron)
  const standaloneTasks = await tasks(cron, true)
  const sessionTasks = await tasks(cron, true, 'new-session', 'session-project')
  const { deliveries } = installSessionHost(false)
  const cli = stubCli(standalone)
  const pending = standaloneTasks.map(task => standalone.executeTask(task))
  const sessionPending = sessionTasks.map(task => sessions.executeTask(task))
  try {
    await until(() => cli.launched.length === standaloneTasks.length && deliveries.length === sessionTasks.length)
    expect(standalone.hasActiveWork()).toBe(true)
    expect(sessions.hasActiveWork()).toBe(true)
    cli.completion.resolve(0)
    deliveries.forEach(deliver => deliver())
    const runs = await Promise.all([...pending, ...sessionPending])
    expect(runs.every(run => run.status === 'completed')).toBe(true)
    await migrationMaintenance.drain()
    expect(await standalone.getRecentRuns(100)).toHaveLength(48)
  } finally {
    cli.completion.resolve(0)
    deliveries.forEach(deliver => deliver())
    standalone.stop()
    sessions.stop()
    await Promise.allSettled([...pending, ...sessionPending])
  }
})

test.each(['stop', 'migration'] as const)('%s revokes queued new-session creation and cannot deliver a late turn', async mode => {
  const cron = new CronService()
  const scheduler = new CronScheduler(cron)
  const created = await tasks(cron, false, 'new-session')
  const { deliveries, blockSpawn } = installSessionHost()
  const workers = await holdDirectoryWorkers()
  const create = spyOn(sessionService, 'createSession')
  restores.push(() => create.mockRestore())
  let stopped: Promise<void> | undefined
  try {
    await scheduler.tick(new Date())
    await until(workers.entered)
    expect(scheduler.hasActiveWork()).toBe(true)
    let drained = false
    if (mode === 'migration') {
      migrationMaintenance.begin()
      stopped = scheduler.stopAndWait().then(() => { drained = true })
    } else scheduler.stop()
    await Bun.sleep(20)
    expect(drained).toBe(false)
    expect(scheduler.hasActiveWork()).toBe(true)
    workers.release()
    await stopped
    await migrationMaintenance.drain()
    expect(create).toHaveBeenCalledTimes(1)
    expect(deliveries).toHaveLength(0)
    expect(blockSpawn).not.toHaveBeenCalled()
    const runs = await scheduler.getRecentRuns(100)
    expect(runs).toHaveLength(1)
    expect(runs[0]?.status).not.toBe('running')
    const untouched = (await cron.listTasks()).filter(task => !task.lastFiredAt)
    expect(untouched).toHaveLength(created.length - 1)
    expect(untouched.every(task => task.enabled !== false)).toBe(true)
    expect(scheduler.hasActiveWork()).toBe(false)
  } finally {
    workers.release()
    scheduler.stop()
    await stopped
    await migrationMaintenance.drain()
  }
})

test.each(['stop', 'migration'] as const)('%s cancels queued standalone preparation and waits for admission bookkeeping', async mode => {
  const cron = new CronService()
  const scheduler = new CronScheduler(cron)
  const created = await tasks(cron, false)
  const cli = stubCli(scheduler)
  const gate = deferred()
  let entered = false
  const original = DesktopUiPreferencesService.prototype.getProjectDirectories
  const preferences = spyOn(DesktopUiPreferencesService.prototype, 'getProjectDirectories').mockImplementation(async function(workDir) {
    entered = true
    await gate.promise
    return original.call(this, workDir)
  })
  const create = spyOn((scheduler as any).sessionService, 'createSession')
  restores.push(() => preferences.mockRestore(), () => create.mockRestore())
  const pending = created.map(task => scheduler.executeTask(task, { createSession: true }))
  const results = Promise.allSettled(pending)
  let stopped: Promise<void> | undefined
  try {
    await until(() => entered)
    expect(scheduler.hasActiveWork()).toBe(true)
    let drained = false
    if (mode === 'migration') {
      migrationMaintenance.begin()
      stopped = scheduler.stopAndWait().then(() => { drained = true })
    } else scheduler.stop()
    await Bun.sleep(20)
    expect(scheduler.hasActiveWork()).toBe(true)
    expect(drained).toBe(false)
    gate.resolve()
    await stopped
    expect((await results).every(result => result.status === 'rejected')).toBe(true)
    await migrationMaintenance.drain()
    expect(scheduler.hasActiveWork()).toBe(false)
    expect(cli.launched).toHaveLength(0)
    expect(create).not.toHaveBeenCalled()
    expect((await cron.listTasks()).every(task => task.enabled !== false && !task.lastFiredAt)).toBe(true)
    expect(await scheduler.getRecentRuns()).toHaveLength(0)
  } finally {
    gate.resolve()
    cli.completion.resolve(0)
    await results
    await stopped
    scheduler.stop()
  }
})

test('stop while tick is loading tasks cannot enqueue later preparation', async () => {
  const cron = new CronService()
  const scheduler = new CronScheduler(cron)
  await tasks(cron, true)
  const gate = deferred()
  const original = cron.listTasks.bind(cron)
  const list = spyOn(cron, 'listTasks').mockImplementation(async () => { await gate.promise; return original() })
  restores.push(() => list.mockRestore())
  const cli = stubCli(scheduler)
  const tick = scheduler.tick(new Date())
  scheduler.stop()
  gate.resolve()
  await tick
  await migrationMaintenance.drain()
  expect(cli.launched).toHaveLength(0)
  expect(scheduler.hasActiveWork()).toBe(false)
})

test('a later minute cannot enqueue standalone tasks again while their preparation is pending', async () => {
  const cron = new CronService()
  const scheduler = new CronScheduler(cron)
  const created = await tasks(cron, true)
  const workers = await holdDirectoryWorkers()
  const cli = stubCli(scheduler)
  const observed = observeStandalone(scheduler)
  const now = new Date()
  try {
    await scheduler.tick(now)
    await until(workers.entered)
    await scheduler.tick(new Date(now.getTime() + 60_000))
    expect(observed.pending).toHaveLength(created.length)
    // A concurrent manual request also joins the reserved task.
    expect(scheduler.executeTask(created[0]!)).toBe(observed.pending[0])
    workers.release()
    await until(() => cli.launched.length === created.length)
    expect(cli.launched.toSorted()).toEqual(created.map(task => task.folderPath!).toSorted())
    cli.completion.resolve(0)
    expect((await Promise.all(observed.pending)).every(run => run.status === 'completed')).toBe(true)
  } finally {
    workers.release()
    cli.completion.resolve(0)
    scheduler.stop()
    await Promise.allSettled(observed.pending)
  }
})

test.each(['stop', 'migration'] as const)('%s after a running log is persisted finalizes without a late CLI launch', async mode => {
  const cron = new CronService()
  const scheduler = new CronScheduler(cron)
  const project = join(root, 'project')
  await mkdir(project)
  const task = await cron.createTask({ cron: '* * * * *', prompt: 'fixture only', recurring: false, folderPath: project })
  const cli = stubCli(scheduler)
  const gate = deferred()
  let entered = false
  const env = spyOn(scheduler as any, 'buildTaskChildEnv').mockImplementation(async () => {
    entered = true
    await gate.promise
    return { HOME: root }
  })
  restores.push(() => env.mockRestore())
  const pending = scheduler.executeTask(task)
  let stopped: Promise<void> | undefined
  try {
    await until(() => entered)
    expect((await scheduler.getTaskRuns(task.id))[0]?.status).toBe('running')
    let drained = false
    if (mode === 'migration') {
      migrationMaintenance.begin()
      stopped = scheduler.stopAndWait().then(() => { drained = true })
    } else scheduler.stop()
    await Bun.sleep(20)
    expect(drained).toBe(false)
    expect(scheduler.hasActiveWork()).toBe(true)
    gate.resolve()
    const run = await pending
    await stopped
    expect(run.status).toBe('failed')
    expect(run.error).toContain(mode === 'migration' ? 'migration' : 'stopped')
    expect((await scheduler.getTaskRuns(task.id))[0]).toEqual(run)
    expect((await cron.getTask(task.id))?.enabled).not.toBe(false)
    expect(cli.launched).toHaveLength(0)
    await migrationMaintenance.drain()
    expect(scheduler.hasActiveWork()).toBe(false)
  } finally {
    gate.resolve()
    cli.completion.resolve(0)
    await pending
    await stopped
    scheduler.stop()
  }
})

function setupRealSessionHost(targetSessionId: string) {
  const callbacks = new Set<(message: any) => void>()
  const deliveredIds: string[] = []
  const wsSent: any[] = []
  const ws: any = {
    data: { sessionId: targetSessionId, connectedAt: Date.now(), channel: 'client' as const, sdkToken: null, serverHost: '127.0.0.1', serverPort: 1234 },
    send(value: string) { wsSent.push(JSON.parse(value)); return 1 },
    close() {},
  }
  const shouldPersist = spyOn(sessionService, 'shouldPersistSession').mockReturnValue(false)
  const customTitle = spyOn(sessionService, 'getCustomTitle').mockResolvedValue('Main session')
  const summary = spyOn(sessionService, 'getSessionSummary').mockResolvedValue({ id: targetSessionId } as any)
  const workDir = spyOn(sessionService, 'getSessionWorkDir').mockResolvedValue(root)
  const hasSession = spyOn(conversationService, 'hasSession').mockReturnValue(true)
  const sendInterrupt = spyOn(conversationService, 'sendInterrupt').mockReturnValue(true)
  const onOutput = spyOn(conversationService, 'onOutput').mockImplementation((_id, cb) => { callbacks.add(cb) })
  const removeOutput = spyOn(conversationService, 'removeOutputCallback').mockImplementation((_id, cb) => { callbacks.delete(cb) })
  const runtime = spyOn(handler, 'getCollaborationRuntime').mockResolvedValue({ providerId: 'fixture', modelId: 'fixture-model' })
  const validate = spyOn(catalog, 'validateSessionRuntime').mockImplementation(async value => value)
  const control = spyOn(conversationService, 'requestControl').mockImplementation(async (_id, request: any) => {
    if (request?.subtype === 'enqueue_scheduled_task') {
      const messageId = String(request.message_id)
      deliveredIds.push(messageId)
      queueMicrotask(() => {
        for (const cb of [...callbacks]) cb({ type: 'system', subtype: 'session_message_receipt', status: 'consumed', message_id: messageId, source_uuid: sessionMessageUuid(messageId) })
        for (const cb of [...callbacks]) cb({ type: 'system', subtype: 'init', session_id: targetSessionId, model: 'fixture-model' })
        for (const cb of [...callbacks]) cb({ type: 'result', subtype: 'success', is_error: false, result: `completed:${messageId}` })
      })
      return { status: 'queued' }
    }
    return {}
  })
  const dispatch = (msg: any) => { for (const cb of [...callbacks]) cb(msg) }
  const unregisterHost = configureScheduledTaskHost('127.0.0.1', 1234)
  handler.handleWebSocket.open(ws)
  restores.push(
    () => unregisterHost(),
    () => handler.__resetWebSocketHandlerStateForTests(),
    ...[shouldPersist, customTitle, summary, workDir, hasSession, sendInterrupt, onOutput, removeOutput, runtime, validate, control].map(spy => () => spy.mockRestore()),
  )
  return { ws, wsSent, callbacks, deliveredIds, dispatch }
}

test('cron tick and manual run succeed while target session awaits background tasks and after Stop (H2/H4)', async () => {
  const targetSessionId = 'lead-bg-wait'
  const host = setupRealSessionHost(targetSessionId)
  const cron = new CronService()
  const scheduler = new CronScheduler(cron)
  try {
    setSystemTime(new Date('2026-12-28T00:05:00.000Z'))
    const created = await cron.createTask({
      name: 'Every 10m check',
      prompt: 'Check status',
      schedule: { kind: 'cron', expression: '*/10 * * * *', timeZone: 'Asia/Shanghai' },
      execution: { kind: 'session', targetSessionId },
      notification: { enabled: false, channels: [] },
    })

    // Enter H2 state: CLI running -> background shell started -> root result without idle.
    host.dispatch({ type: 'system', subtype: 'session_state_changed', state: 'running' })
    host.dispatch({ type: 'system', subtype: 'task_started', task_id: 'bg-1', tool_use_id: 'tool-bg-1', task_type: 'local_bash' })
    host.dispatch({ type: 'result', subtype: 'success', is_error: false, result: 'background started' })

    // H2: Scheduled tick MUST fire and complete cleanly.
    const due1 = new Date('2026-12-28T00:10:01.000Z')
    setSystemTime(due1)
    await scheduler.tick(due1)
    await until(() => host.deliveredIds.length === 1 && !scheduler.hasActiveWork())
    expect((await scheduler.getTaskRuns(created.id))[0]?.status).toBe('completed')

    // H2: Manual Run Now MUST also succeed while still awaiting background task.
    const manualRun1 = await scheduler.executeTask(created)
    expect(manualRun1.status).toBe('completed')
    expect(host.deliveredIds).toHaveLength(2)

    // H4: User clicks Stop while still in background-task wait; both tick and manual run MUST succeed.
    handler.handleWebSocket.message(host.ws, JSON.stringify({ type: 'stop_generation' }))
    expect(handler.getSessionChatActivityState(targetSessionId)).toBe('idle')
    expect(handler.getSessionTurnState(targetSessionId)).toBe('running')
    const due2 = new Date('2026-12-28T00:20:01.000Z')
    setSystemTime(due2)
    await scheduler.tick(due2)
    await until(() => host.deliveredIds.length === 3 && !scheduler.hasActiveWork())
    const updated = (await cron.getTask(created.id))!
    const manualRun2 = await scheduler.executeTask(updated)
    expect(manualRun2.status).toBe('completed')
    expect(host.deliveredIds).toHaveLength(4)
  } finally {
    setSystemTime()
    scheduler.stop()
    await migrationMaintenance.drain()
  }
})

test('child team worker pending permission does not block lead scheduled tasks, while lead own permission does (H3)', async () => {
  const leadId = 'lead-team-perm'
  const workerId = 'worker-team-perm'
  const host = setupRealSessionHost(leadId)
  const sessionsMap = (conversationService as any).sessions as Map<string, any>
  sessionsMap.set(leadId, {
    pendingPermissionRequests: new Map(),
    pendingControlRequests: new Map(),
    sdkMessages: [],
    outputCallbacks: [],
  })
  sessionsMap.set(workerId, {
    teamWorker: { parentSessionId: leadId, teamName: 'team-alpha', memberId: 'm1', name: 'researcher' },
    pendingPermissionRequests: new Map([['worker-perm-1', { toolName: 'Bash', input: { command: 'ls' }, agentId: 'researcher@team-alpha', displayName: 'researcher' }]]),
    pendingControlRequests: new Map(),
    sdkMessages: [],
    outputCallbacks: [],
  })
  restores.push(() => { sessionsMap.delete(leadId); sessionsMap.delete(workerId) })

  const cron = new CronService()
  const scheduler = new CronScheduler(cron)
  const created = await cron.createTask({
    name: 'Lead team check',
    prompt: 'Check team progress',
    schedule: { kind: 'cron', expression: '*/10 * * * *', timeZone: 'UTC' },
    execution: { kind: 'session', targetSessionId: leadId },
    notification: { enabled: false, channels: [] },
  })
  try {
    // UI permission aggregation for team workers MUST stay intact.
    expect(conversationService.getPendingPermissionRequests(leadId)).toHaveLength(1)

    // Scheduled tick and manual run targeting leadId MUST succeed despite worker permission.
    await scheduler.tick(new Date((created.nextRunAt ?? Date.now()) + 1_000))
    await until(() => host.deliveredIds.length === 1 && !scheduler.hasActiveWork())
    expect((await scheduler.getTaskRuns(created.id))[0]?.status).toBe('completed')
    expect((await scheduler.executeTask(created)).status).toBe('completed')
    expect(host.deliveredIds).toHaveLength(2)

    // Adding a pending permission directly on leadId MUST block scheduled execution with a clear error.
    sessionsMap.get(leadId).pendingPermissionRequests.set('lead-perm-1', { toolName: 'Edit', input: {} })
    const afterTwo = (await cron.getTask(created.id))!
    await scheduler.tick(new Date((afterTwo.nextRunAt ?? Date.now()) + 1_000))
    await Bun.sleep(25)
    expect(host.deliveredIds).toHaveLength(2)
    await expect(scheduler.executeTask(afterTwo)).rejects.toThrow(/blocked on a pending approval/i)

    // HTTP POST /api/scheduled-tasks/:id/run surfaces HTTP 409 with the specific blocked reason.
    const url = new URL(`http://127.0.0.1/api/scheduled-tasks/${created.id}/run`)
    const resp = await handleScheduledTasksApi(new Request(url, { method: 'POST' }), url, ['api', 'scheduled-tasks', created.id, 'run'])
    expect(resp.status).toBe(409)
    const body = await resp.json() as { error: string; message: string }
    expect(body.error).toBe('SCHEDULED_TASK_TARGET_BLOCKED')
    expect(body.message).toMatch(/pending approval/i)
  } finally {
    scheduler.stop()
    await migrationMaintenance.drain()
  }
})

test('manual session task refusals distinguish target running, target blocked, task active, peer task active, task changed, deleted, missing executor, and claimed receipt', async () => {
  const targetSessionId = 'refusal-target'
  const cron = new CronService()
  const scheduler = new CronScheduler(cron)
  const taskA = await cron.createTask({
    name: 'Task A',
    prompt: 'Check A',
    schedule: { kind: 'cron', expression: '*/10 * * * *', timeZone: 'UTC' },
    execution: { kind: 'session', targetSessionId },
    notification: { enabled: false, channels: [] },
  })
  const taskB = await cron.createTask({
    name: 'Task B',
    prompt: 'Check B',
    schedule: { kind: 'cron', expression: '*/10 * * * *', timeZone: 'UTC' },
    execution: { kind: 'session', targetSessionId },
    notification: { enabled: false, channels: [] },
  })

  try {
    // 1. Missing executor -> 503 executor unavailable.
    await expect(scheduler.executeTask(taskA)).rejects.toMatchObject({
      statusCode: 503,
      code: 'SCHEDULED_TASK_EXECUTOR_UNAVAILABLE',
      message: expect.stringMatching(/executor is unavailable/i),
    })

    // 2. Active foreground turn -> 409 target running (distinct from blocked & claimed).
    const host = setupRealSessionHost(targetSessionId)
    host.dispatch({ type: 'system', subtype: 'session_state_changed', state: 'running' })
    await expect(scheduler.executeTask(taskA)).rejects.toMatchObject({
      statusCode: 409,
      code: 'SCHEDULED_TASK_TARGET_RUNNING',
      message: expect.stringMatching(/active turn/i),
    })

    // HTTP POST /run returns 409 with SCHEDULED_TASK_TARGET_RUNNING.
    const runningUrl = new URL(`http://127.0.0.1/api/scheduled-tasks/${taskA.id}/run`)
    const runningResp = await handleScheduledTasksApi(new Request(runningUrl, { method: 'POST' }), runningUrl, ['api', 'scheduled-tasks', taskA.id, 'run'])
    expect(runningResp.status).toBe(409)
    expect(await runningResp.json()).toMatchObject({
      error: 'SCHEDULED_TASK_TARGET_RUNNING',
      message: expect.stringMatching(/active turn/i),
    })

    // 3. Task already running + another task targeting the same session.
    const hold = deferred<void>()
    let started = false
    const unregisterHeld = setScheduledSessionTaskExecutor({
      canStart: async () => true,
      execute: async () => {
        started = true
        await hold.promise
        return { status: 'completed', sessionId: targetSessionId }
      },
    })
    restores.push(unregisterHeld)
    const inFlight = scheduler.executeTask(taskA)
    await until(() => started)
    await expect(scheduler.executeTask(taskA)).rejects.toMatchObject({
      statusCode: 409,
      code: 'SCHEDULED_TASK_TASK_ALREADY_RUNNING',
      message: expect.stringMatching(/already running/i),
    })
    await expect(scheduler.executeTask(taskB)).rejects.toMatchObject({
      statusCode: 409,
      code: 'SCHEDULED_TASK_TARGET_TASK_ACTIVE',
      message: expect.stringMatching(/another scheduled task/i),
    })
    hold.resolve()
    expect((await inFlight).status).toBe('completed')

    // 4. Stale task revision -> task changed.
    await cron.updateTask(taskA.id, { name: 'Task A v2' })
    await expect(scheduler.executeTask(taskA)).rejects.toMatchObject({
      statusCode: 409,
      code: 'SCHEDULED_TASK_TASK_CHANGED',
      message: expect.stringMatching(/changed before execution/i),
    })

    // 5. Deleted task -> 404 task not found.
    await cron.deleteTask(taskB.id)
    await expect(scheduler.executeTask(taskB)).rejects.toMatchObject({
      statusCode: 404,
      code: 'SCHEDULED_TASK_NOT_FOUND',
      message: expect.stringMatching(/no longer exists/i),
    })

    // 6. Duplicate claimed occurrence -> occurrence claimed.
    const latestA = (await cron.getTask(taskA.id))!
    const fixedUuid = '00000000-0000-4000-8000-000000002281'
    const occId = `manual:${latestA.id}:${fixedUuid}`
    await claimScheduledTaskReceipt({
      version: 1, occurrenceId: occId, taskId: latestA.id, taskRevision: latestA.revision ?? 1,
      runId: 'preclaimed-run', scheduledFor: new Date().toISOString(), claimedAt: new Date().toISOString(),
      ownerPid: process.pid, state: 'claimed',
    }, scheduledTaskReceiptsDir())
    const uuidSpy = spyOn(nodeCrypto, 'randomUUID').mockReturnValue(fixedUuid)
    restores.push(() => uuidSpy.mockRestore())
    await expect(scheduler.executeTask(latestA)).rejects.toMatchObject({
      statusCode: 409,
      code: 'SCHEDULED_TASK_OCCURRENCE_CLAIMED',
      message: expect.stringMatching(/already claimed/i),
    })
  } finally {
    scheduler.stop()
    await migrationMaintenance.drain()
  }
})
