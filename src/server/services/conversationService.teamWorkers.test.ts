import { afterEach, beforeEach, expect, test } from 'bun:test'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ConversationService } from './conversationService.js'
import { ProviderService } from './providerService.js'
import { resetTerminalShellEnvironmentCacheForTests } from '../../utils/terminalShellEnvironment.js'

let home: string
let originalEnv: NodeJS.ProcessEnv

async function removeTempHome(dir: string): Promise<void> {
  for (let attempt = 0; ; attempt++) {
    try {
      await rm(dir, { recursive: true, force: true })
      return
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code
      if (attempt >= 20 || !['EBUSY', 'EPERM', 'ENOTEMPTY'].includes(code ?? '')) throw error
      await Bun.sleep(100 * (attempt + 1))
    }
  }
}

beforeEach(async () => {
  originalEnv = { ...process.env }
  home = await mkdtemp(join(tmpdir(), 'team-workers-'))
  process.env.HOME = home
  process.env.CLAUDE_CONFIG_DIR = home
  process.env.CC_HAHA_DISABLE_TERMINAL_SHELL_ENV = '1'
  resetTerminalShellEnvironmentCacheForTests()
})
afterEach(async () => {
  for (const key of Object.keys(process.env)) if (!(key in originalEnv)) delete process.env[key]
  Object.assign(process.env, originalEnv)
  resetTerminalShellEnvironmentCacheForTests()
  await removeTempHome(home)
})

const worker = { parentSessionId: 'parent', teamName: 'approved', memberId: 'research', name: 'researcher', systemPrompt: 'Read only research', tools: ['Read'], agentDefinition: { disallowedTools: ['Bash'], maxTurns: 3 } }

test('a physical worker stop revokes late permissions and stays pending until exit confirmation', async () => {
  const service = new ConversationService() as any
  let finish!: () => void
  let stops = 0
  const sdk: string[] = []
  const stopped = new Promise<void>(resolve => { finish = resolve })
  const pending = new Map([['late-permission', { toolName: 'Read', input: {} }]])
  service.sessions.set('child', { teamWorker: worker, sdkToken: 'fake-token', pendingOutbound: [JSON.stringify({ type: 'user', message: { role: 'user', content: 'queued before Stop' } })], sdkMessages: [], sdkMessagesBytes: 0, outputCallbacks: [], pendingPermissionRequests: pending, pendingControlRequests: new Map(), sdkSocket: { send: (value: string) => sdk.push(value) } })
  service.stopProcessAndWait = async (_id: string, _session: unknown, _timeout: number, requireExit: boolean) => {
    expect(requireExit).toBe(true)
    stops++
    await stopped
  }
  const first = service.stopSessionAndWait('child', 1000, { requireExit: true })
  const repeated = service.stopSessionAndWait('child', 1000, { requireExit: true })
  expect(service.hasSession('child')).toBe(true)
  expect(pending.size).toBe(0)
  service.handleSdkPayload('child', JSON.stringify({ type: 'control_request', request_id: 'arrived-after-stop', request: { subtype: 'can_use_tool', tool_name: 'Read', input: {} } }))
  expect(pending.size).toBe(0)
  expect(service.respondToPermission('parent', 'late-permission', true)).toBe(false)
  expect(service.sendSdkMessage('child', { type: 'user', content: 'late admission' })).toBe(false)
  expect(sdk).toEqual([])
  expect(service.authorizeSdkConnection('child', 'fake-token')).toBe(false)
  expect(service.attachSdkConnection('child', { send: (value: string) => sdk.push(value) })).toBe(false)
  expect(sdk).toEqual([])
  expect(stops).toBe(1)
  finish()
  await Promise.all([first, repeated])
  expect(service.hasSession('child')).toBe(false)
})

test('worker CLI has its own SDK identity and applies the approved preset and model', () => {
  const service = new ConversationService() as any
  service.resolveCliArgs = (args: string[]) => args
  const args = service.buildSessionCliArgs('child', 'ws://127.0.0.1/sdk/child?token=fake', false, { model: 'vendor/precise', providerId: 'provider-b', teamWorker: worker }) as string[]
  expect(args).not.toContain('--no-session-persistence')
  expect(args[args.indexOf('--agent-id') + 1]).toBe('researcher@approved')
  expect(args[args.indexOf('--parent-session-id') + 1]).toBe('parent')
  expect(args[args.indexOf('--model') + 1]).toBe('vendor/precise')
  const agent = JSON.parse(args[args.indexOf('--agents') + 1]!).researcher
  expect(agent.prompt).toBe('Read only research')
  expect(agent.disallowedTools).toEqual(['Bash'])
  expect(args[args.indexOf('--max-turns') + 1]).toBe('3')
  expect(args[args.indexOf('--disallowedTools') + 1]).toBe('Bash')
  expect(args[args.indexOf('--tools') + 1]).toContain('SendMessage')
})

test('worker deny flags remove tools and enforce permissions even with no allowlist', async () => {
  const service = new ConversationService() as any
  service.resolveCliArgs = (args: string[]) => args
  const args = service.buildSessionCliArgs('child', 'ws://127.0.0.1/sdk/child?token=fake', false, { teamWorker: { ...worker, tools: undefined, agentDefinition: { disallowedTools: ['Edit'], maxTurns: 2 } } }) as string[]
  expect(args).not.toContain('--tools')
  expect(args[args.indexOf('--max-turns') + 1]).toBe('2')
  const { parseToolListFromCLI } = await import('../../utils/permissions/permissionSetup.js')
  const { getEmptyToolPermissionContext } = await import('../../Tool.js')
  const { getTools } = await import('../../tools.js')
  const { FileEditTool } = await import('../../tools/FileEditTool/FileEditTool.js')
  const { checkRuleBasedPermissions } = await import('../../utils/permissions/permissions.js')
  const permission = getEmptyToolPermissionContext()
  permission.alwaysDenyRules = { cliArg: parseToolListFromCLI([args[args.indexOf('--disallowedTools') + 1]!]) }
  expect(getTools(permission).map(tool => tool.name)).not.toContain('Edit')
  expect(await checkRuleBasedPermissions(FileEditTool, {}, { getAppState: () => ({ toolPermissionContext: permission }) } as any)).toMatchObject({ behavior: 'deny' })
})

test('independent configured providers produce disjoint child credentials and routes without changing parent environment', async () => {
  const providers = new ProviderService()
  const models = { main: 'cheap', sonnet: 'cheap', opus: 'capable', haiku: 'cheap' }
  const first = await providers.addProvider({ presetId: 'custom', name: 'A', baseUrl: 'http://127.0.0.1:32111', apiKey: 'fake-key-a', models })
  const second = await providers.addProvider({ presetId: 'custom', name: 'B', baseUrl: 'http://127.0.0.1:32112', apiKey: 'fake-key-b', models })
  process.env.ANTHROPIC_API_KEY = 'parent-key'
  process.env.ANTHROPIC_BASE_URL = 'http://127.0.0.1:32110'
  const service = new ConversationService() as any
  const [a, b] = await Promise.all([
    service.buildChildEnv(home, 'ws://127.0.0.1/sdk/a?token=a', { providerId: first.id, model: 'cheap', teamWorker: worker }),
    service.buildChildEnv(home, 'ws://127.0.0.1/sdk/b?token=b', { providerId: second.id, model: 'capable', teamWorker: worker }),
  ])
  expect(a.ANTHROPIC_MODEL).toBe('cheap')
  expect(b.ANTHROPIC_MODEL).toBe('capable')
  expect(a.ANTHROPIC_BASE_URL).not.toBe(b.ANTHROPIC_BASE_URL)
  expect(JSON.stringify(a)).not.toContain('fake-key-b')
  expect(JSON.stringify(b)).not.toContain('fake-key-a')
  expect(a.CC_HAHA_SESSION_COLLABORATION_TOKEN).toBe('a')
  expect(b.CC_HAHA_SESSION_COLLABORATION_TOKEN).toBe('b')
  expect(a.CC_HAHA_TEAM_REVIEW_REQUIRED).toBe('1')
  expect(process.env.ANTHROPIC_API_KEY).toBe('parent-key')
})

test('never leaks browser bridge credentials into spawned CLI child environments', async () => {
  const originalToken = process.env.CC_HAHA_BROWSER_BRIDGE_TOKEN
  const originalUrl = process.env.CC_HAHA_BROWSER_BRIDGE_URL
  process.env.CC_HAHA_BROWSER_BRIDGE_TOKEN = 'super-secret-browser-bridge-token'
  process.env.CC_HAHA_BROWSER_BRIDGE_URL = 'http://127.0.0.1:49999'
  try {
    const service = new ConversationService() as any
    const childEnv = await service.buildChildEnv(home, 'ws://127.0.0.1/sdk/browser-child?token=sdk-tok')
    expect(childEnv.CC_HAHA_BROWSER_BRIDGE_TOKEN).toBeUndefined()
    expect(childEnv.CC_HAHA_BROWSER_BRIDGE_URL).toBeUndefined()
    expect(process.env.CC_HAHA_BROWSER_BRIDGE_TOKEN).toBe('super-secret-browser-bridge-token')
    expect(process.env.CC_HAHA_BROWSER_BRIDGE_URL).toBe('http://127.0.0.1:49999')
  } finally {
    if (originalToken === undefined) delete process.env.CC_HAHA_BROWSER_BRIDGE_TOKEN
    else process.env.CC_HAHA_BROWSER_BRIDGE_TOKEN = originalToken
    if (originalUrl === undefined) delete process.env.CC_HAHA_BROWSER_BRIDGE_URL
    else process.env.CC_HAHA_BROWSER_BRIDGE_URL = originalUrl
  }
})

test('parent permission responses route exclusively to the requesting worker', () => {
  const service = new ConversationService() as any
  const responses: unknown[] = []
  const parent = { pendingPermissionRequests: new Map(), outputCallbacks: [] }
  const child = { teamWorker: worker, pendingPermissionRequests: new Map([['permission-1', { toolName: 'Read', input: {} }]]), sdkSocket: { send: (message: string) => responses.push(JSON.parse(message)) } }
  service.sessions.set('parent', parent)
  service.sessions.set('child', child)
  expect(service.getPendingPermissionToolName('parent', 'permission-1')).toBe('Read')
  expect(service.getPendingPermissionRequests('parent')).toHaveLength(1)
  expect(service.respondToPermission('parent', 'permission-1', true, undefined, { file_path: '/fixture' })).toBe(true)
  expect(responses).toHaveLength(1)
  expect((responses[0] as any).response.response.updatedInput).toEqual({ file_path: '/fixture' })
  expect(child.pendingPermissionRequests.size).toBe(0)
})

test('worker permission identity remains available for replay after leader completion', () => {
  const service = new ConversationService() as any
  const output: any[] = []
  const state = () => ({ pendingPermissionRequests: new Map(), sdkMessages: [], outputCallbacks: [] })
  service.sessions.set('parent', { ...state(), outputCallbacks: [(message: any) => output.push(message)] })
  service.sessions.set('child', { ...state(), teamWorker: worker })
  service.handleSdkPayload('child', JSON.stringify({ type: 'control_request', request_id: 'pending-child', request: { subtype: 'can_use_tool', tool_name: 'Read', input: {} } }))
  service.handleSdkPayload('parent', JSON.stringify({ type: 'result', subtype: 'success', result: 'leader done' }))
  expect(service.getPendingPermissionRequests('parent')).toEqual([{ requestId: 'pending-child', toolName: 'Read', input: {}, displayName: 'researcher', agentId: 'researcher@approved' }])
  expect(output[0].request.agent_id).toBe('researcher@approved')
})

test('own-session pending permission query excludes team worker permissions while preserving default UI aggregation', () => {
  const service = new ConversationService() as any
  const state = () => ({ pendingPermissionRequests: new Map(), sdkMessages: [], outputCallbacks: [] })
  service.sessions.set('parent', state())
  service.sessions.set('child', { ...state(), teamWorker: worker })
  service.handleSdkPayload('child', JSON.stringify({ type: 'control_request', request_id: 'pending-child', request: { subtype: 'can_use_tool', tool_name: 'Read', input: {} } }))
  // Default UI query still surfaces child worker permission on the lead session.
  expect(service.getPendingPermissionRequests('parent')).toEqual([
    expect.objectContaining({ requestId: 'pending-child', toolName: 'Read', agentId: 'researcher@approved' }),
  ])
  // Lead-only query excludes child worker permissions.
  expect(service.getPendingPermissionRequests('parent', { includeTeamWorkers: false })).toEqual([])
  // Lead's own pending permission IS returned by the lead-only query.
  service.handleSdkPayload('parent', JSON.stringify({ type: 'control_request', request_id: 'pending-lead', request: { subtype: 'can_use_tool', tool_name: 'Bash', input: { command: 'ls' } } }))
  expect(service.getPendingPermissionRequests('parent', { includeTeamWorkers: false })).toEqual([
    expect.objectContaining({ requestId: 'pending-lead', toolName: 'Bash' }),
  ])
  expect(service.getPendingPermissionRequests('parent')).toHaveLength(2)
})

test('forwarded permission rights follow the live worker process, not a reused session or request id', () => {
  const service = new ConversationService() as any
  const output: Array<{ request_id?: unknown }> = []
  const state = () => ({ pendingPermissionRequests: new Map(), sdkMessages: [], outputCallbacks: [] })
  service.sessions.set('parent', { ...state(), outputCallbacks: [(message: { request_id?: unknown }) => output.push(message)] })
  const original = { ...state(), teamWorker: worker, controlRevoked: false }
  service.sessions.set('child', original)
  const permission = JSON.stringify({ type: 'control_request', request_id: 'worker-request', request: { subtype: 'can_use_tool', tool_name: 'Bash', input: {} } })
  service.handleSdkPayload('child', permission)
  const first = output[0]!
  expect(service.isLiveTeamWorkerPermission('parent', first)).toBe(true)
  expect(service.isLiveTeamWorkerPermission('other-parent', first)).toBe(false)
  expect(service.isLiveTeamWorkerPermission('parent', { ...first })).toBe(false)
  original.controlRevoked = true
  expect(service.isLiveTeamWorkerPermission('parent', first)).toBe(false)
  service.handleSdkPayload('child', permission)
  expect(output).toEqual([first])

  service.sessions.set('child', { ...state(), teamWorker: worker })
  service.handleSdkPayload('child', permission)
  expect(output).toHaveLength(2)
  expect(service.isLiveTeamWorkerPermission('parent', first)).toBe(false)
  expect(service.isLiveTeamWorkerPermission('parent', output[1]!)).toBe(true)
})

test('real independent CLI processes send their first request to the approved provider after the barrier', async () => {
  const calls: Array<{ provider: string; model: string; credential: string | null; subagentOverride?: string; omitClaudeMd?: string; presetType?: string; presetSource?: string }> = []
  const upstream = (provider: string) => Bun.serve({ hostname: '127.0.0.1', port: 0, async fetch(request) {
    const body = await request.json() as any
    calls.push({ provider, model: body.model, credential: request.headers.get('x-api-key') || request.headers.get('authorization'), subagentOverride: body.subagentOverride, omitClaudeMd: body.omitClaudeMd, presetType: body.presetType, presetSource: body.presetSource })
    return new Response('fixture result')
  } })
  const a = upstream('a')
  const b = upstream('b')
  const service = new ConversationService()
  const bridge = Bun.serve<{ id: string }>({ hostname: '127.0.0.1', port: 0,
    fetch(request, server) {
      const url = new URL(request.url)
      const id = url.pathname.split('/').pop()!
      if (!service.authorizeSdkConnection(id, url.searchParams.get('token'))) return new Response('denied', { status: 401 })
      return server.upgrade(request, { data: { id } }) ? undefined : new Response('upgrade failed', { status: 400 })
    },
    websocket: { open(ws) { service.attachSdkConnection(ws.data.id, ws) }, message(ws, message) { service.handleSdkPayload(ws.data.id, String(message)) }, close(ws) { service.detachSdkConnection(ws.data.id, ws) } },
  })
  try {
    process.env.CLAUDE_CLI_PATH = join(import.meta.dir, '__fixtures__', 'team-worker-cli.ts')
    process.env.FIXTURE_LOAD_MANAGED_ENV = '1'
    process.env.CLAUDE_CODE_SUBAGENT_MODEL = 'wrong-inherited-model'
    process.env.CC_HAHA_TEAM_WORKER_OMIT_CLAUDE_MD = '1'
    const providers = new ProviderService()
    const models = { main: 'cheap', sonnet: 'cheap', opus: 'capable', haiku: 'cheap' }
    const pa = await providers.addProvider({ presetId: 'custom', name: 'A', baseUrl: a.url.toString(), apiKey: 'fake-a', models })
    const pb = await providers.addProvider({ presetId: 'custom', name: 'B', baseUrl: b.url.toString(), apiKey: 'fake-b', models })
    await providers.activateProvider(pa.id)
    await providers.updateManagedSettings({ env: { CLAUDE_CODE_SUBAGENT_MODEL: 'wrong-saved-model' } }, pa.id)
    for (const [id, provider, model] of [['worker-a', pa.id, 'cheap'], ['worker-b', pb.id, 'capable']]) {
      await service.startSession(id!, home, `ws://127.0.0.1:${bridge.port}/sdk/${id}?token=fixture-${id}`, { providerId: provider, model, teamWorker: { ...worker, agentDefinition: { ...worker.agentDefinition, omitClaudeMd: id === 'worker-a', agentType: 'fixture:researcher', source: 'plugin' } } })
      await service.requestControl(id!, { subtype: 'set_model', model }, 5000)
    }
    expect(calls).toEqual([])
    const results = ['worker-a', 'worker-b'].map(id => new Promise<void>((resolve, reject) => {
      const timeout = setTimeout(() => reject(new Error('fixture result timeout')), 5000)
      service.onOutput(id, message => { if (message.type === 'result') { clearTimeout(timeout); resolve() } })
    }))
    await Promise.all(['worker-a', 'worker-b'].map(id => service.sendMessage(id, 'Start approved task')))
    await Promise.all(results)
    const { writeTeamFileAsync } = await import('../../utils/swarm/teamHelpers.js')
    const { TeamService } = await import('./teamService.js')
    await writeTeamFileAsync('approved', { name: 'approved', createdAt: 1, leadSessionId: 'parent', leadAgentId: 'team-lead@approved', members: [{ agentId: 'researcher@approved', name: 'researcher', joinedAt: 1, cwd: home, sessionId: 'worker-a', tmuxPaneId: '', subscriptions: [], backendType: 'process' }] })
    const transcript = await new TeamService().getMemberTranscript('approved', 'researcher@approved')
    expect(JSON.stringify(transcript)).toContain('fixture result')
    expect(calls.sort((x, y) => x.provider.localeCompare(y.provider))).toEqual([
      { provider: 'a', model: 'cheap', credential: 'fake-a', subagentOverride: undefined, omitClaudeMd: '1', presetType: 'fixture:researcher', presetSource: 'plugin' },
      { provider: 'b', model: 'capable', credential: 'fake-b', subagentOverride: undefined, omitClaudeMd: '0', presetType: 'fixture:researcher', presetSource: 'plugin' },
    ])
  } finally {
    await service.stopAllSessionsAndWait(1000)
    bridge.stop(true)
    a.stop(true)
    b.stop(true)
  }
}, 20_000)

test('approval resolves preset snapshots and model aliases against the selected provider', async () => {
  const { validateTeamPlanRuntime } = await import('./teamPlanRuntime.js')
  const provider = await new ProviderService().addProvider({ presetId: 'custom', name: 'Selected', baseUrl: 'http://127.0.0.1:32111', apiKey: 'fake', models: { main: 'selected-main', sonnet: 'selected-sonnet', opus: 'selected-capable', haiku: 'selected-cheap' } })
  const plan = {
    workDir: home, agentCatalog: { researcher: { systemPrompt: 'Approved read-only role', tools: ['Read'], source: 'flagSettings', sourceIdentity: { kind: 'session' } } },
    members: [{ id: 'a', name: 'reader', agentType: 'researcher', prompt: 'research', runtime: { providerId: provider.id, modelId: 'opus' }, agentSnapshot: { systemPrompt: 'untrusted altered snapshot', tools: ['Bash'] } }],
  } as any
  const validated = await validateTeamPlanRuntime(plan)
  expect(validated.members[0]!.runtime.modelId).toBe('selected-capable')
  expect(validated.members[0]!.agentSnapshot?.systemPrompt).toBe('Approved read-only role')
  expect(validated.members[0]!.agentSnapshot?.tools).toEqual(['Read'])
  await expect(validateTeamPlanRuntime({ ...plan, members: [{ ...plan.members[0], runtime: { providerId: provider.id, modelId: 'opus', effortLevel: 'invalid' } }] })).rejects.toThrow('Unsupported reasoning effort')
  await expect(validateTeamPlanRuntime({ ...plan, members: [{ ...plan.members[0], agentType: 'missing' }] })).rejects.toThrow('unavailable')
  for (const setting of [{ isolation: 'worktree' }]) {
    await expect(validateTeamPlanRuntime({ ...plan, agentCatalog: { researcher: { ...plan.agentCatalog.researcher, ...setting } } })).rejects.toThrow('unsupported team worker settings')
  }
  await expect(validateTeamPlanRuntime({ ...plan, agentCatalog: { researcher: { ...plan.agentCatalog.researcher, configurationError: 'Inline MCP servers are unsupported' } } })).rejects.toThrow('Inline MCP servers are unsupported')
  for (const permissionMode of ['plan', 'bypassPermissions']) {
    await expect(validateTeamPlanRuntime({ ...plan, agentCatalog: { researcher: { ...plan.agentCatalog.researcher, permissionMode } } })).rejects.toThrow('requires permission mode')
  }
  await expect(validateTeamPlanRuntime({ ...plan, agentCatalog: { researcher: { ...plan.agentCatalog.researcher, permissionMode: 'default' } } })).resolves.toBeDefined()
  await expect(validateTeamPlanRuntime({ ...plan, members: [{ ...plan.members[0], runtime: { providerId: 'missing-provider', modelId: 'cheap' } }] })).rejects.toThrow()
  const { createHash } = await import('node:crypto')
  const { writeTeamFileAsync } = await import('../../utils/swarm/teamHelpers.js')
  const team = { name: 'conflict-check', createdAt: Date.now(), leadSessionId: 'conflict-parent', leadAgentId: 'team-lead@conflict-check', members: [{ agentId: 'reader@conflict-check', name: 'reader', agentType: 'researcher', joinedAt: Date.now(), backendType: 'process', terminated: true }] } as any
  await writeTeamFileAsync(team.name, team)
  await expect(validateTeamPlanRuntime({ ...plan, teamName: team.name, sessionId: team.leadSessionId, incarnationId: createHash('sha256').update(JSON.stringify([team.name, team.leadSessionId, team.createdAt])).digest('hex') })).rejects.toThrow('Member already exists: reader')
})

test('stopping a parent stops its workers and cancels relayed pending approvals', () => {
  const service = new ConversationService() as any
  const killed: string[] = []
  const events: any[] = []
  service.killProcess = (id: string) => killed.push(id)
  service.sessions.set('parent', { outputCallbacks: [(message: any) => events.push(message)], pendingPermissionRequests: new Map() })
  service.sessions.set('child', { teamWorker: worker, pendingPermissionRequests: new Map([['approval', { toolName: 'Bash', input: {} }]]) })
  service.stopSession('parent')
  expect(killed).toEqual(['child', 'parent'])
  expect(service.hasSession('child')).toBe(false)
  expect(events).toContainEqual({ type: 'control_cancel_request', request_id: 'approval' })
})

test("Stop asks a lead whose team was paused to hold its teammates' mail, and interrupts any other session plainly", () => {
  const service = new ConversationService() as any
  const requests: Array<[string, string]> = []
  service.sendSdkMessage = (id: string, message: any) => {
    requests.push([id, message.request.subtype])
    return true
  }
  const remove = service.addTeamRuntimeListener({ leadInterrupted: (id: string) => id === 'lead' })
  try {
    service.sendInterrupt('lead')
    service.sendInterrupt('solo')
  } finally {
    remove()
  }
  expect(requests).toEqual([['lead', 'team_plan_pause'], ['solo', 'interrupt']])
})

test('a runtime interruption leaves members of an authorized resume running', async () => {
  const service = new ConversationService() as any
  const stopped: string[] = []
  service.stopSessionAndWait = async (id: string) => {
    stopped.push(id)
    if (id === 'other') service.sessions.delete(id)
  }
  service.sessions.set('resuming', { teamWorker: worker, pendingPermissionRequests: new Map() })
  service.sessions.set('other', { teamWorker: worker, pendingPermissionRequests: new Map() })
  const remove = service.addTeamRuntimeListener({
    leadInterrupted: (_id, cause) => cause === 'system'
      ? { paused: false, preservedSessionIds: new Set(['resuming']) }
      : true,
  })
  try {
    expect(service.pauseTeamWorkers('parent', 'system')).toBe(false)
    await service.waitForTeamWorkersStopped('parent')
    expect(service.hasSession('resuming')).toBe(true)
    expect(stopped).toEqual(['other'])

    stopped.length = 0
    service.sessions.set('resuming', { teamWorker: worker, pendingPermissionRequests: new Map() })
    service.sessions.set('other', { teamWorker: worker, pendingPermissionRequests: new Map() })
    expect(service.pauseTeamWorkers('parent', 'user')).toBe(true)
    await service.waitForTeamWorkersStopped('parent')
    expect(stopped.sort()).toEqual(['other', 'resuming'])
  } finally {
    remove()
  }
})

test('a lead process that exits on its own or restarts keeps its approved workers', async () => {
  const service = new ConversationService() as any
  const killed: string[] = []
  service.killProcess = (id: string) => killed.push(id)
  service.waitForProcessOutputDrain = async () => {}
  service.buildRuntimeExitMessage = () => 'CLI exited'
  const proc = { exited: Promise.resolve(1) }
  const results: any[] = []
  service.sessions.set('parent', { proc, outputCallbacks: [(message: any) => results.push(message)], pendingPermissionRequests: new Map(), sdkMessages: [], workDir: home, permissionMode: 'default' })
  service.sessions.set('child', { teamWorker: worker, pendingPermissionRequests: new Map() })
  await service.handleProcessExit('parent', proc, 1)
  expect(killed).toEqual([])
  expect(service.hasSession('child')).toBe(true)
  expect(results.at(-1)).toMatchObject({ type: 'result', is_error: true })

  service.sessions.set('parent', { proc, outputCallbacks: [], pendingPermissionRequests: new Map() })
  service.stopSession('parent', { keepTeamWorkers: true })
  expect(killed).toEqual(['parent'])
  expect(service.hasSession('child')).toBe(true)
})

test('approved roster launches, materializes canonical tasks, wakes an idle member, and cleans up', async () => {
  const { createHash } = await import('node:crypto')
  const { conversationService: runtimeService } = await import('./conversationService.js')
  const { launchTeamPlanRuntime, stopTeamPlanRuntime, stopTeamPlanRuntimesForParent } = await import('./teamPlanRuntime.js')
  const { writeTeamFileAsync, readTeamFile } = await import('../../utils/swarm/teamHelpers.js')
  const { beginTaskListLifecycle, withTaskListLifecycleLock, getCanonicalTeamTaskListId, listTasks } = await import('../../utils/tasks.js')
  const { writeToMailbox } = await import('../../utils/teammateMailbox.js')
  let requests = 0
  const definitions: any[] = []
  const upstream = Bun.serve({ hostname: '127.0.0.1', port: 0, async fetch(request) { requests++; definitions.push(await request.json()); return new Response('done') } })
  const bridge = Bun.serve<{ id: string }>({ hostname: '127.0.0.1', port: 0,
    fetch(request, server) {
      const url = new URL(request.url)
      const id = url.pathname.split('/').pop()!
      if (!runtimeService.authorizeSdkConnection(id, url.searchParams.get('token'))) return new Response('denied', { status: 401 })
      return server.upgrade(request, { data: { id } }) ? undefined : new Response('bad', { status: 400 })
    },
    websocket: { open(ws) { runtimeService.attachSdkConnection(ws.data.id, ws) }, message(ws, msg) { runtimeService.handleSdkPayload(ws.data.id, String(msg)) }, close(ws) { runtimeService.detachSdkConnection(ws.data.id, ws) } },
  })
  const oldPort = ProviderService.getServerPort()
  ProviderService.setServerPort(bridge.port!)
  const planId = 'integration-plan'
  try {
    process.env.CLAUDE_CLI_PATH = join(import.meta.dir, '__fixtures__', 'team-worker-cli.ts')
    const provider = await new ProviderService().addProvider({ presetId: 'custom', name: 'local', baseUrl: upstream.url.toString(), apiKey: 'fake', models: { main: 'cheap', sonnet: 'cheap', opus: 'capable', haiku: 'cheap' } })
    const teamName = 'Approval.Team'
    const createdAt = Date.now()
    const team = { name: teamName, createdAt, leadAgentId: `team-lead@${teamName}`, leadSessionId: 'runtime-parent', members: [] }
    await writeTeamFileAsync(teamName, team)
    const taskListId = getCanonicalTeamTaskListId(teamName)
    await withTaskListLifecycleLock(taskListId, () => beginTaskListLifecycle(taskListId, { teamName, createdAt, leadSessionId: 'runtime-parent' }))
    await runtimeService.startSession('runtime-parent', home, `ws://127.0.0.1:${bridge.port}/sdk/runtime-parent?token=parent`, { providerId: provider.id, model: 'cheap', teamWorker: { ...worker, parentSessionId: 'external', name: 'leader' } })
    const member = { id: 'm1', name: 'reader', agentType: 'research', prompt: 'Do research', runtime: { providerId: provider.id, modelId: 'cheap' }, agentSnapshot: { systemPrompt: 'Read only', tools: ['Read'], effortLevel: 'high' } }
    const tasks = [{ id: 'proposal-task', subject: 'Inspect', ownerId: 'm1', dependencies: [] }]
    const plan = { schemaVersion: 1, planId, sessionId: 'runtime-parent', teamName, incarnationId: createHash('sha256').update(JSON.stringify([teamName, 'runtime-parent', createdAt])).digest('hex'), revision: 2, state: 'launching', workDir: home, members: [member], tasks, leaderRuntime: member.runtime, createdAt, updatedAt: createdAt, approvedSnapshot: { revision: 1, members: [member], tasks, leaderRuntime: member.runtime, approvedAt: Date.now(), requestId: 'approve' } } as any
    const { writeFile } = await import('node:fs/promises')
    const { getTeamDir } = await import('../../utils/swarm/teamHelpers.js')
    await writeFile(join(getTeamDir(teamName), 'plan.json'), JSON.stringify(plan))
    const cancelledLaunch = launchTeamPlanRuntime(plan).then(() => { throw new Error('Stopped launch unexpectedly succeeded') }, error => error)
    const admissionDeadline = Date.now() + 5000
    while (runtimeService.getActiveSessions().length < 2 && Date.now() < admissionDeadline) await new Promise(resolve => setTimeout(resolve, 1))
    runtimeService.sendInterrupt('runtime-parent')
    await runtimeService.waitForTeamWorkersStopped('runtime-parent')
    expect(await cancelledLaunch).toBeInstanceOf(Error)
    expect(requests).toBe(0)
    expect(runtimeService.getActiveSessions()).toEqual(['runtime-parent'])
    // A new explicit approval can retry a batch which never released any work.
    plan.revision = 4
    plan.approvedSnapshot.revision = 3
    plan.approvedSnapshot.requestId = 'new-approval'
    await writeFile(join(getTeamDir(teamName), 'plan.json'), JSON.stringify(plan))
    const externallyCancelled = launchTeamPlanRuntime(plan).then(() => { throw new Error('Revoked launch unexpectedly succeeded') }, error => error)
    const readyDeadline = Date.now() + 5000
    while (runtimeService.getActiveSessions().length < 2 && Date.now() < readyDeadline) await new Promise(resolve => setTimeout(resolve, 1))
    const { mutateTeamPlan } = await import('../../utils/swarm/teamPlanStore.js')
    await mutateTeamPlan(teamName, { ...plan, expectedRevision: plan.revision }, current => ({ ...current, state: 'cancelled' }))
    expect(await externallyCancelled).toBeInstanceOf(Error)
    expect(requests).toBe(0)
    expect(readTeamFile(teamName)?.members).toHaveLength(0)
    plan.revision = 6
    plan.approvedSnapshot.revision = 5
    plan.approvedSnapshot.requestId = 'final-approval'
    await writeFile(join(getTeamDir(teamName), 'plan.json'), JSON.stringify(plan))
    const result = await launchTeamPlanRuntime(plan)
    expect(result.memberIds.m1).toBeTruthy()
    expect((await listTasks(taskListId))[0]?.owner).toBe('reader')
    expect(readTeamFile(teamName)?.members[0]?.model).toBe('cheap')
    const waitFor = async (condition: () => boolean) => {
      const end = Date.now() + 5000
      while (!condition() && Date.now() < end) await new Promise(resolve => setTimeout(resolve, 20))
      expect(condition()).toBe(true)
    }
    await waitFor(() => requests >= 2)
    expect(definitions.find(body => body.preset.reader)?.preset.reader.effort).toBeUndefined()
    const previous = requests
    await writeToMailbox('reader', { from: 'team-lead', timestamp: new Date().toISOString(), text: 'Continue with another check' }, teamName)
    await waitFor(() => requests > previous)
    await runtimeService.sendMessage(result.memberIds.m1!, 'FIXTURE_SHUTDOWN')
    await waitFor(() => readTeamFile(teamName)?.members[0]?.terminated === true)
    await stopTeamPlanRuntime(planId)
    expect(runtimeService.hasSession(result.memberIds.m1!)).toBe(false)
    expect(readTeamFile(teamName)?.members[0]?.isActive).toBe(false)
  } finally {
    await stopTeamPlanRuntime(planId)
    await runtimeService.stopAllSessionsAndWait(1000)
    ProviderService.setServerPort(oldPort)
    bridge.stop(true)
    upstream.stop(true)
  }
}, 20_000)

test('a member that dies while starting fails the launch by name and reason, and the launch takes its tasks back', async () => {
  const { createHash } = await import('node:crypto')
  const { writeFile } = await import('node:fs/promises')
  const { conversationService: runtimeService } = await import('./conversationService.js')
  const { launchTeamPlanRuntime, stopTeamPlanRuntime } = await import('./teamPlanRuntime.js')
  const { writeTeamFileAsync, readTeamFile, getTeamDir } = await import('../../utils/swarm/teamHelpers.js')
  const { beginTaskListLifecycle, withTaskListLifecycleLock, getCanonicalTeamTaskListId, listTasks } = await import('../../utils/tasks.js')
  let requests = 0
  const upstream = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch() { requests++; return new Response('done') } })
  const bridge = Bun.serve<{ id: string }>({ hostname: '127.0.0.1', port: 0,
    fetch(request, server) {
      const url = new URL(request.url)
      const id = url.pathname.split('/').pop()!
      if (!runtimeService.authorizeSdkConnection(id, url.searchParams.get('token'))) return new Response('denied', { status: 401 })
      return server.upgrade(request, { data: { id } }) ? undefined : new Response('bad', { status: 400 })
    },
    websocket: { open(ws) { runtimeService.attachSdkConnection(ws.data.id, ws) }, message(ws, msg) { runtimeService.handleSdkPayload(ws.data.id, String(msg)) }, close(ws) { runtimeService.detachSdkConnection(ws.data.id, ws) } },
  })
  const oldPort = ProviderService.getServerPort()
  ProviderService.setServerPort(bridge.port!)
  const planId = 'failing-plan'
  try {
    process.env.CLAUDE_CLI_PATH = join(import.meta.dir, '__fixtures__', 'team-worker-cli.ts')
    process.env.FIXTURE_EXIT_ON_SET_MODEL = 'writer'
    const provider = await new ProviderService().addProvider({ presetId: 'custom', name: 'local', baseUrl: upstream.url.toString(), apiKey: 'fake', models: { main: 'cheap', sonnet: 'cheap', opus: 'capable', haiku: 'cheap' } })
    const teamName = 'failing-team'
    const createdAt = Date.now()
    await writeTeamFileAsync(teamName, { name: teamName, createdAt, leadAgentId: `team-lead@${teamName}`, leadSessionId: 'failing-parent', members: [] })
    const taskListId = getCanonicalTeamTaskListId(teamName)
    await withTaskListLifecycleLock(taskListId, () => beginTaskListLifecycle(taskListId, { teamName, createdAt, leadSessionId: 'failing-parent' }))
    await runtimeService.startSession('failing-parent', home, `ws://127.0.0.1:${bridge.port}/sdk/failing-parent?token=parent`, { providerId: provider.id, model: 'cheap', teamWorker: { ...worker, parentSessionId: 'external', name: 'leader' } })
    const member = (id: string, name: string) => ({ id, name, agentType: 'research', prompt: `Work as ${name}`, runtime: { providerId: provider.id, modelId: 'cheap' }, agentSnapshot: { systemPrompt: 'Read only', tools: ['Read'] } })
    const members = [member('m1', 'reader'), member('m2', 'writer')]
    const tasks = [
      { id: 'read', subject: 'Read the notes', ownerId: 'm1', dependencies: [] },
      { id: 'write', subject: 'Write the summary', ownerId: 'm2', dependencies: ['read'] },
    ]
    const plan = { schemaVersion: 1, planId, sessionId: 'failing-parent', teamName, incarnationId: createHash('sha256').update(JSON.stringify([teamName, 'failing-parent', createdAt])).digest('hex'), revision: 2, state: 'launching', workDir: home, members, tasks, leaderRuntime: members[0]!.runtime, createdAt, updatedAt: createdAt, approvedSnapshot: { revision: 1, members, tasks, leaderRuntime: members[0]!.runtime, approvedAt: Date.now(), requestId: 'approve' } } as any
    await writeFile(join(getTeamDir(teamName), 'plan.json'), JSON.stringify(plan))

    const failure = await launchTeamPlanRuntime(plan).then(() => { throw new Error('A launch with a dying member unexpectedly succeeded') }, (error: Error) => error.message)
    // Of possibly many members, the one that failed, and what it said.
    expect(failure).toContain('writer did not start')
    expect(failure).toContain('code 2')
    expect(failure).toContain('Error: fixture member could not load its settings')
    // Nothing started: no member was instructed, none is left on the roster,
    // and no task is left to read as work in progress.
    expect(requests).toBe(0)
    expect(readTeamFile(teamName)?.members).toEqual([])
    expect(await listTasks(taskListId)).toEqual([])

    // The plan is revised (the writer's task dropped) and approved again: only
    // the revised tasks exist, so the team can finish.
    delete process.env.FIXTURE_EXIT_ON_SET_MODEL
    const revisedTasks = [{ id: 'read-again', subject: 'Read the notes again', ownerId: 'm1', dependencies: [] }]
    Object.assign(plan, { revision: 4, tasks: revisedTasks, members: [members[0]] })
    plan.approvedSnapshot = { ...plan.approvedSnapshot, revision: 3, requestId: 'second-approval', members: [members[0]], tasks: revisedTasks }
    await writeFile(join(getTeamDir(teamName), 'plan.json'), JSON.stringify(plan))
    await launchTeamPlanRuntime(plan)
    expect((await listTasks(taskListId)).map(task => task.subject)).toEqual(['Read the notes again'])
  } finally {
    await stopTeamPlanRuntime(planId)
    await runtimeService.stopAllSessionsAndWait(1000)
    ProviderService.setServerPort(oldPort)
    bridge.stop(true)
    upstream.stop(true)
  }
}, 20_000)

test('a worker that times out on set_model records startup diagnostics, resets runtime-control, and retries cleanly after owner change', async () => {
  const { createHash } = await import('node:crypto')
  const { readFile, writeFile } = await import('node:fs/promises')
  const { conversationService: runtimeService } = await import('./conversationService.js')
  const { diagnosticsService } = await import('./diagnosticsService.js')
  const { launchTeamPlanRuntime, setTeamRuntimeTimingForTests, stopTeamPlanRuntime } = await import('./teamPlanRuntime.js')
  const { writeTeamFileAsync, readTeamFile, getTeamDir } = await import('../../utils/swarm/teamHelpers.js')
  const { ensureTeamRuntimeControl, readTeamRuntimeControl, teamControlIdentity } = await import('../../utils/swarm/teamRuntimeControlStore.js')
  const { beginTaskListLifecycle, withTaskListLifecycleLock, getCanonicalTeamTaskListId, listTasks } = await import('../../utils/tasks.js')
  let requests = 0
  const upstream = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch() { requests++; return new Response('done') } })
  const bridge = Bun.serve<{ id: string }>({ hostname: '127.0.0.1', port: 0,
    fetch(request, server) {
      const url = new URL(request.url)
      const id = url.pathname.split('/').pop()!
      if (!runtimeService.authorizeSdkConnection(id, url.searchParams.get('token'))) return new Response('denied', { status: 401 })
      return server.upgrade(request, { data: { id } }) ? undefined : new Response('bad', { status: 400 })
    },
    websocket: {
      open(ws) { runtimeService.attachSdkConnection(ws.data.id, ws) },
      message(ws, msg) { runtimeService.handleSdkPayload(ws.data.id, String(msg)) },
      close(ws, code, reason) { runtimeService.detachSdkConnection(ws.data.id, ws, { code, reason }) },
    },
  })
  const oldPort = ProviderService.getServerPort()
  ProviderService.setServerPort(bridge.port!)
  const planId = 'timeout-retry-plan'
  setTeamRuntimeTimingForTests({ workerSetModelTimeoutMs: 250 })
  try {
    process.env.CLAUDE_CLI_PATH = join(import.meta.dir, '__fixtures__', 'team-worker-cli.ts')
    process.env.FIXTURE_HANG_ON_SET_MODEL = 'worker'
    const provider = await new ProviderService().addProvider({ presetId: 'custom', name: 'local', baseUrl: upstream.url.toString(), apiKey: 'fake', models: { main: 'cheap', sonnet: 'cheap', opus: 'capable', haiku: 'cheap' } })
    const teamName = 'timeout-retry-team'
    const createdAt = Date.now()
    const team = { name: teamName, createdAt, leadAgentId: `team-lead@${teamName}`, leadSessionId: 'timeout-parent', members: [] }
    await writeTeamFileAsync(teamName, team)
    const identity = teamControlIdentity(team)
    const taskListId = getCanonicalTeamTaskListId(teamName)
    await withTaskListLifecycleLock(taskListId, () => beginTaskListLifecycle(taskListId, { teamName, createdAt, leadSessionId: 'timeout-parent' }))
    await runtimeService.startSession('timeout-parent', home, `ws://127.0.0.1:${bridge.port}/sdk/timeout-parent?token=parent`, { providerId: provider.id, model: 'cheap', teamWorker: { ...worker, parentSessionId: 'external', name: 'leader' } })
    const member = { id: 'm1', name: 'worker', agentType: 'research', prompt: 'Work as worker', runtime: { providerId: provider.id, modelId: 'cheap' }, agentSnapshot: { systemPrompt: 'Read only', tools: ['Read'] } }
    const tasks = [{ id: 't1', subject: 'Inspect', ownerId: 'm1', dependencies: [] }]
    const plan = { schemaVersion: 1, planId, sessionId: 'timeout-parent', teamName, incarnationId: createHash('sha256').update(JSON.stringify([teamName, 'timeout-parent', createdAt])).digest('hex'), revision: 2, state: 'launching', workDir: home, members: [member], tasks, leaderRuntime: member.runtime, createdAt, updatedAt: createdAt, approvedSnapshot: { revision: 1, members: [member], tasks, leaderRuntime: member.runtime, approvedAt: Date.now(), requestId: 'approve-timeout' } } as any
    await writeFile(join(getTeamDir(teamName), 'plan.json'), JSON.stringify(plan))

    const failure = await launchTeamPlanRuntime(plan).then(() => { throw new Error('Hung worker launch unexpectedly succeeded') }, (error: Error) => error.message)
    expect(failure).toContain('worker did not start')
    expect(failure).toContain('Timed out waiting for set_model response')
    expect(failure).toContain('fixture worker stalled before set_model reply')
    expect(requests).toBe(0)
    expect(readTeamFile(teamName)?.members).toEqual([])
    expect(await listTasks(taskListId)).toEqual([])
    // Unstarted launch failure cleans up runtime-control.json instead of trapping retries.
    expect(await readTeamRuntimeControl(teamName, identity)).toBeNull()

    await diagnosticsService.drainForMigration()
    const diagLines = (await readFile(diagnosticsService.getDiagnosticsPath(), 'utf8')).trim().split('\n').map(line => JSON.parse(line))
    const startFailure = diagLines.find(event => event.type === 'team_worker_start_failed')
    expect(startFailure).toMatchObject({
      severity: 'error',
      details: expect.objectContaining({
        teamName,
        memberName: 'worker',
        phase: 'set_model',
        sdkConnected: true,
        controlFailure: expect.objectContaining({
          subtype: 'set_model',
          phase: 'wait_response',
        }),
        capturedOutput: expect.stringContaining('fixture worker stalled before set_model reply'),
      }),
    })

    // Simulate a legacy/restarted stuck sidecar left from another server owner before retrying.
    await ensureTeamRuntimeControl(teamName, identity, 'previous-server-owner', { approvedLaunch: true })
    delete process.env.FIXTURE_HANG_ON_SET_MODEL
    plan.revision = 4
    plan.approvedSnapshot = { ...plan.approvedSnapshot, revision: 3, requestId: 'retry-after-restart' }
    await writeFile(join(getTeamDir(teamName), 'plan.json'), JSON.stringify(plan))

    const retried = await launchTeamPlanRuntime(plan)
    expect(retried.memberIds.m1).toBeTruthy()
    expect(readTeamFile(teamName)?.members).toHaveLength(1)
  } finally {
    setTeamRuntimeTimingForTests(null)
    delete process.env.FIXTURE_HANG_ON_SET_MODEL
    await stopTeamPlanRuntime(planId)
    await runtimeService.stopAllSessionsAndWait(1000)
    ProviderService.setServerPort(oldPort)
    bridge.stop(true)
    upstream.stop(true)
  }
}, 20_000)

test('an unexpected SDK disconnect during set_model fails launch promptly instead of waiting for full timeout', async () => {
  const { createHash } = await import('node:crypto')
  const { writeFile } = await import('node:fs/promises')
  const { conversationService: runtimeService } = await import('./conversationService.js')
  const { launchTeamPlanRuntime, setTeamRuntimeTimingForTests, stopTeamPlanRuntime } = await import('./teamPlanRuntime.js')
  const { writeTeamFileAsync, readTeamFile, getTeamDir } = await import('../../utils/swarm/teamHelpers.js')
  const { readTeamRuntimeControl, teamControlIdentity } = await import('../../utils/swarm/teamRuntimeControlStore.js')
  const { beginTaskListLifecycle, withTaskListLifecycleLock, getCanonicalTeamTaskListId, listTasks } = await import('../../utils/tasks.js')
  const upstream = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch() { return new Response('done') } })
  const bridge = Bun.serve<{ id: string }>({ hostname: '127.0.0.1', port: 0,
    fetch(request, server) {
      const url = new URL(request.url)
      const id = url.pathname.split('/').pop()!
      if (!runtimeService.authorizeSdkConnection(id, url.searchParams.get('token'))) return new Response('denied', { status: 401 })
      return server.upgrade(request, { data: { id } }) ? undefined : new Response('bad', { status: 400 })
    },
    websocket: {
      open(ws) { runtimeService.attachSdkConnection(ws.data.id, ws) },
      message(ws, msg) { runtimeService.handleSdkPayload(ws.data.id, String(msg)) },
      close(ws, code, reason) { runtimeService.detachSdkConnection(ws.data.id, ws, { code, reason }) },
    },
  })
  const oldPort = ProviderService.getServerPort()
  ProviderService.setServerPort(bridge.port!)
  const planId = 'disconnect-plan'
  setTeamRuntimeTimingForTests({ workerSetModelTimeoutMs: 10_000 })
  try {
    process.env.CLAUDE_CLI_PATH = join(import.meta.dir, '__fixtures__', 'team-worker-cli.ts')
    process.env.FIXTURE_DISCONNECT_ON_SET_MODEL = 'worker'
    const provider = await new ProviderService().addProvider({ presetId: 'custom', name: 'local', baseUrl: upstream.url.toString(), apiKey: 'fake', models: { main: 'cheap', sonnet: 'cheap', opus: 'capable', haiku: 'cheap' } })
    const teamName = 'disconnect-team'
    const createdAt = Date.now()
    const team = { name: teamName, createdAt, leadAgentId: `team-lead@${teamName}`, leadSessionId: 'disconnect-parent', members: [] }
    await writeTeamFileAsync(teamName, team)
    const taskListId = getCanonicalTeamTaskListId(teamName)
    await withTaskListLifecycleLock(taskListId, () => beginTaskListLifecycle(taskListId, { teamName, createdAt, leadSessionId: 'disconnect-parent' }))
    await runtimeService.startSession('disconnect-parent', home, `ws://127.0.0.1:${bridge.port}/sdk/disconnect-parent?token=parent`, { providerId: provider.id, model: 'cheap', teamWorker: { ...worker, parentSessionId: 'external', name: 'leader' } })
    const member = { id: 'm1', name: 'worker', agentType: 'research', prompt: 'Work as worker', runtime: { providerId: provider.id, modelId: 'cheap' }, agentSnapshot: { systemPrompt: 'Read only', tools: ['Read'] } }
    const tasks = [{ id: 't1', subject: 'Inspect', ownerId: 'm1', dependencies: [] }]
    const plan = { schemaVersion: 1, planId, sessionId: 'disconnect-parent', teamName, incarnationId: createHash('sha256').update(JSON.stringify([teamName, 'disconnect-parent', createdAt])).digest('hex'), revision: 2, state: 'launching', workDir: home, members: [member], tasks, leaderRuntime: member.runtime, createdAt, updatedAt: createdAt, approvedSnapshot: { revision: 1, members: [member], tasks, leaderRuntime: member.runtime, approvedAt: Date.now(), requestId: 'approve-disconnect' } } as any
    await writeFile(join(getTeamDir(teamName), 'plan.json'), JSON.stringify(plan))

    const startedAt = Date.now()
    const failure = await launchTeamPlanRuntime(plan).then(() => { throw new Error('Disconnected worker launch unexpectedly succeeded') }, (error: Error) => error.message)
    expect(Date.now() - startedAt).toBeLessThan(4_000)
    expect(failure).toContain('worker did not start')
    expect(failure).toContain('CLI SDK connection closed')
    expect(failure).toContain('fixture worker dropped sdk socket during set_model')
    expect(readTeamFile(teamName)?.members).toEqual([])
    expect(await listTasks(taskListId)).toEqual([])
    expect(await readTeamRuntimeControl(teamName, teamControlIdentity(team))).toBeNull()
    expect(runtimeService.getActiveSessions()).toEqual(['disconnect-parent'])
  } finally {
    setTeamRuntimeTimingForTests(null)
    delete process.env.FIXTURE_DISCONNECT_ON_SET_MODEL
    await stopTeamPlanRuntime(planId)
    await runtimeService.stopAllSessionsAndWait(1000)
    ProviderService.setServerPort(oldPort)
    bridge.stop(true)
    upstream.stop(true)
  }
}, 20_000)
