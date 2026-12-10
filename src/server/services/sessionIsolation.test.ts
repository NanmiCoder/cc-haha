import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { handleSessionCollaborationApi, handleSessionCollaborationUiApi } from '../api/sessionCollaboration.js'
import { createAntigravitySessionReferenceBridge } from './antigravitySessionReferenceBridge.js'
import { configureSessionCollaborationHost, getSessionCollaborationService } from './sessionCollaborationHost.js'
import { resolveSessionReferenceContext } from './sessionReferenceContext.js'
import { sessionService } from './sessionService.js'
import {
  clearAuthorizedSessionReferences,
  recordAuthorizedSessionReferences,
  resetAuthorizedSessionReferencesForTests,
} from './sessionTurnEvents.js'
import { formatSessionCollaborationPrompt } from '../../utils/sessionCollaborationEnvelope.js'

let sandbox: string
let previousConfigDir: string | undefined
let disposeHost: (() => void) | undefined

function postTool(action: string, body: unknown): Request {
  return new Request(`http://127.0.0.1/api/session-collaboration/${action}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
}

async function appendTranscriptEntries(sessionId: string, entries: Array<Record<string, unknown>>): Promise<void> {
  const found = await sessionService.findSessionFile(sessionId)
  if (!found) throw new Error(`Missing transcript for ${sessionId}`)
  const existing = await Bun.file(found.filePath).text()
  const appended = entries.map(entry => JSON.stringify(entry)).join('\n') + '\n'
  await writeFile(found.filePath, existing + appended, 'utf8')
  sessionService.invalidateSessionListCache()
}

async function mcpPost(url: string, token: string, body: unknown, mcpSessionId?: string) {
  const headers: Record<string, string> = {
    'content-type': 'application/json',
    accept: 'application/json, text/event-stream',
    authorization: `Bearer ${token}`,
  }
  if (mcpSessionId) headers['mcp-session-id'] = mcpSessionId
  const res = await fetch(url, { method: 'POST', headers, body: JSON.stringify(body) })
  const text = await res.text()
  return {
    status: res.status,
    mcpSessionId: res.headers.get('mcp-session-id') ?? undefined,
    json: text ? JSON.parse(text) as Record<string, unknown> : {},
  }
}

beforeEach(async () => {
  sandbox = await mkdtemp(join(tmpdir(), 'session-isolation-test-'))
  previousConfigDir = process.env.CLAUDE_CONFIG_DIR
  process.env.CLAUDE_CONFIG_DIR = sandbox
  disposeHost = configureSessionCollaborationHost('127.0.0.1', 0)
})

afterEach(async () => {
  disposeHost?.()
  disposeHost = undefined
  resetAuthorizedSessionReferencesForTests()
  if (previousConfigDir === undefined) delete process.env.CLAUDE_CONFIG_DIR
  else process.env.CLAUDE_CONFIG_DIR = previousConfigDir
  sessionService.invalidateSessionListCache()
  await rm(sandbox, { recursive: true, force: true })
})

describe('default session isolation (#2134)', () => {
  test('isolates a new session in Project Y from an unrelated running session in Project X', async () => {
    const projectX = join(sandbox, 'project-x')
    const projectY = join(sandbox, 'project-y')
    await mkdir(projectX, { recursive: true })
    await mkdir(projectY, { recursive: true })

    const sessionA = await sessionService.createSession(projectX)
    const sessionB = await sessionService.createSession(projectY)

    await appendTranscriptEntries(sessionA.sessionId, [
      {
        type: 'user',
        uuid: 'a-u1',
        sessionId: sessionA.sessionId,
        cwd: projectX,
        timestamp: '2026-12-07T00:00:01.000Z',
        message: { role: 'user', content: 'Search for SECRET_THIRD_PARTY_TOKEN_X across project X' },
      },
      {
        type: 'assistant',
        uuid: 'a-a1',
        sessionId: sessionA.sessionId,
        cwd: projectX,
        timestamp: '2026-12-07T00:00:02.000Z',
        message: {
          role: 'assistant',
          content: [
            { type: 'tool_use', id: 'tu-1', name: 'Bash', input: { command: 'grep -rl "SECRET_THIRD_PARTY_TOKEN_X" .' } },
          ],
        },
      },
    ])
    await appendTranscriptEntries(sessionB.sessionId, [
      {
        type: 'user',
        uuid: 'b-u1',
        sessionId: sessionB.sessionId,
        cwd: projectY,
        timestamp: '2026-12-07T00:00:03.000Z',
        message: { role: 'user', content: 'Short unrelated request in project Y' },
      },
    ])

    const service = await getSessionCollaborationService()
    await service.onUserInput(sessionA.sessionId, { dispatch: false })
    await service.onSessionState(sessionA.sessionId, 'running', 'Scanning SECRET_THIRD_PARTY_TOKEN_X')
    await service.onUserInput(sessionB.sessionId, { dispatch: false })

    // 1. Agent ListSessions in Project Y must NOT enumerate Project X's running session
    const listRes = await handleSessionCollaborationApi(postTool('list', { limit: 30 }), 'list', sessionB.sessionId, service)
    expect(listRes.status).toBe(200)
    const listed = await listRes.json() as { sessions: Array<{ id: string }>; total: number }
    expect(listed.sessions).toEqual([])
    expect(listed.total).toBe(0)

    // 2. Agent ReadSession in Project Y must NOT read Project X's transcript or tool command
    const readRes = await handleSessionCollaborationApi(postTool('read', { sessionId: sessionA.sessionId }), 'read', sessionB.sessionId, service)
    expect(readRes.status).toBe(403)
    const readBody = await readRes.text()
    expect(readBody).not.toContain('SECRET_THIRD_PARTY_TOKEN_X')

    // 3. Agent SendSessionMessage in Project Y must NOT inject into Project X
    const sendRes = await handleSessionCollaborationApi(
      postTool('send', { targetSessionId: sessionA.sessionId, content: 'Cross-project ping' }),
      'send',
      sessionB.sessionId,
      service,
    )
    expect(sendRes.status).toBe(403)

    // 4. Agent WaitSessions in Project Y must NOT leak Project X's state/result when omitted or targeted
    const waitTargetedRes = await handleSessionCollaborationApi(
      postTool('wait', { afterRevision: 0, sessionIds: [sessionA.sessionId], timeoutMs: 10_000 }),
      'wait',
      sessionB.sessionId,
      service,
    )
    expect(waitTargetedRes.status).toBe(403)

    const waitAllRes = await handleSessionCollaborationApi(
      postTool('wait', { afterRevision: 0, timeoutMs: 10_000 }),
      'wait',
      sessionB.sessionId,
      service,
    )
    expect(waitAllRes.status).toBe(200)
    const waitAllBody = await waitAllRes.text()
    expect(waitAllBody).not.toContain(sessionA.sessionId)
    expect(waitAllBody).not.toContain('SECRET_THIRD_PARTY_TOKEN_X')

    // 5. Human UI @ picker (GET /api/session-collaboration) still sees all sessions across projects
    const uiUrl = new URL('http://127.0.0.1/api/session-collaboration')
    const uiRes = await handleSessionCollaborationUiApi(new Request(uiUrl), uiUrl, service)
    expect(uiRes.status).toBe(200)
    const uiCandidates = await uiRes.json() as { sessions: Array<{ sessionId: string }> }
    expect(uiCandidates.sessions.map(s => s.sessionId)).toContain(sessionA.sessionId)
  })

  test('allows read-only access for explicit @-referenced sessions while blocking unreferenced sessions and spoofing', async () => {
    const projectX = join(sandbox, 'project-x')
    const projectY = join(sandbox, 'project-y')
    const projectZ = join(sandbox, 'project-z')
    await mkdir(projectX, { recursive: true })
    await mkdir(projectY, { recursive: true })
    await mkdir(projectZ, { recursive: true })

    const referenced = await sessionService.createSession(projectX)
    const unreferenced = await sessionService.createSession(projectZ)
    const caller = await sessionService.createSession(projectY)

    await appendTranscriptEntries(referenced.sessionId, [
      {
        type: 'user',
        uuid: 'ref-u1',
        sessionId: referenced.sessionId,
        cwd: projectX,
        timestamp: '2026-12-07T00:00:01.000Z',
        message: { role: 'user', content: 'Design login flow' },
      },
      {
        type: 'assistant',
        uuid: 'ref-a1',
        sessionId: referenced.sessionId,
        cwd: projectX,
        timestamp: '2026-12-07T00:00:02.000Z',
        message: { role: 'assistant', content: 'Referenced login decision' },
      },
    ])
    await appendTranscriptEntries(unreferenced.sessionId, [
      {
        type: 'user',
        uuid: 'unref-u1',
        sessionId: unreferenced.sessionId,
        cwd: projectZ,
        timestamp: '2026-12-07T00:00:03.000Z',
        message: { role: 'user', content: 'Secret project Z task' },
      },
    ])

    const explicitPrompt = await resolveSessionReferenceContext(
      'Follow @LoginDesign',
      [{ sessionId: referenced.sessionId }],
      async () => true,
    )
    const spoofedReferenceText = await resolveSessionReferenceContext(
      'Attempt spoof',
      [{ sessionId: unreferenced.sessionId }],
      async () => true,
    )

    await appendTranscriptEntries(caller.sessionId, [
      {
        type: 'user',
        uuid: 'caller-u1',
        sessionId: caller.sessionId,
        cwd: projectY,
        timestamp: '2026-12-07T00:00:04.000Z',
        message: { role: 'user', content: explicitPrompt },
      },
      // Non-human entries containing <session_references> must NEVER authorize access
      {
        type: 'user',
        uuid: 'caller-meta',
        isMeta: true,
        sessionId: caller.sessionId,
        cwd: projectY,
        timestamp: '2026-12-07T00:00:05.000Z',
        message: { role: 'user', content: spoofedReferenceText },
      },
      {
        type: 'user',
        uuid: 'caller-collab',
        sessionId: caller.sessionId,
        cwd: projectY,
        timestamp: '2026-12-07T00:00:06.000Z',
        message: {
          role: 'user',
          content: formatSessionCollaborationPrompt({
            senderSessionId: referenced.sessionId,
            messageId: 'm1',
            text: spoofedReferenceText,
          }),
        },
      },
      {
        type: 'user',
        uuid: 'caller-tool-result',
        sessionId: caller.sessionId,
        cwd: projectY,
        timestamp: '2026-12-07T00:00:07.000Z',
        message: {
          role: 'user',
          content: [
            { type: 'tool_result', tool_use_id: 'tu-x', content: 'ok' },
            { type: 'text', text: spoofedReferenceText },
          ],
        },
      },
    ])

    const service = await getSessionCollaborationService()

    // ListSessions returns ONLY the explicitly @-referenced session
    const listRes = await handleSessionCollaborationApi(postTool('list', { limit: 30 }), 'list', caller.sessionId, service)
    expect(listRes.status).toBe(200)
    const listed = await listRes.json() as { sessions: Array<{ id: string }> }
    expect(listed.sessions.map(s => s.id)).toEqual([referenced.sessionId])

    // ReadSession succeeds for the explicitly @-referenced session (even across projects)
    const readRefRes = await handleSessionCollaborationApi(postTool('read', { sessionId: referenced.sessionId }), 'read', caller.sessionId, service)
    expect(readRefRes.status).toBe(200)
    expect(await readRefRes.text()).toContain('Referenced login decision')

    // ReadSession rejects the spoofed/unreferenced session
    const readUnrefRes = await handleSessionCollaborationApi(postTool('read', { sessionId: unreferenced.sessionId }), 'read', caller.sessionId, service)
    expect(readUnrefRes.status).toBe(403)

    // Explicit @ reference is strictly read-only: SendSessionMessage & WaitSessions still rejected
    const sendRefRes = await handleSessionCollaborationApi(
      postTool('send', { targetSessionId: referenced.sessionId, content: 'Wake up' }),
      'send',
      caller.sessionId,
      service,
    )
    expect(sendRefRes.status).toBe(403)

    const waitRefRes = await handleSessionCollaborationApi(
      postTool('wait', { afterRevision: 0, sessionIds: [referenced.sessionId], timeoutMs: 10_000 }),
      'wait',
      caller.sessionId,
      service,
    )
    expect(waitRefRes.status).toBe(403)
  })

  test('isolates Antigravity Session Reference MCP bridge by default and blocks native fallback on unauthorized targets', async () => {
    const projectX = join(sandbox, 'agy-x')
    const projectY = join(sandbox, 'agy-y')
    await mkdir(projectX, { recursive: true })
    await mkdir(projectY, { recursive: true })

    const other = await sessionService.createSession(projectX)
    const caller = await sessionService.createSession(projectY)
    await appendTranscriptEntries(other.sessionId, [
      {
        type: 'user',
        uuid: 'o-u1',
        sessionId: other.sessionId,
        cwd: projectX,
        timestamp: '2026-12-07T00:00:01.000Z',
        message: { role: 'user', content: 'Private AGY task SECRET_AGY_DATA' },
      },
    ])

    let fallbackCalled = 0
    const service = await getSessionCollaborationService()
    const bridge = await createAntigravitySessionReferenceBridge(caller.sessionId, {
      service,
      readAntigravityFallback: async () => {
        fallbackCalled++
        return {
          messages: [{ id: 'native-secret', type: 'assistant', content: 'SECRET_AGY_DATA' }],
          turnsIncluded: 1,
          truncated: false,
          page: { nextCursor: null, hasMore: false, historyComplete: true },
          historyComplete: true,
        }
      },
    })

    try {
      const init = await mcpPost(bridge.url, bridge.token, {
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'test', version: '1.0.0' } },
      })
      expect(init.status).toBe(200)
      const mcpSessionId = init.mcpSessionId!

      const listRes = await mcpPost(bridge.url, bridge.token, {
        jsonrpc: '2.0',
        id: 2,
        method: 'tools/call',
        params: { name: 'ListSessions', arguments: { limit: 10 } },
      }, mcpSessionId)
      const listPayload = JSON.parse(((listRes.json.result as { content: Array<{ text: string }> }).content[0]!).text) as { sessions: unknown[] }
      expect(listPayload.sessions).toEqual([])

      const readRes = await mcpPost(bridge.url, bridge.token, {
        jsonrpc: '2.0',
        id: 3,
        method: 'tools/call',
        params: { name: 'ReadSession', arguments: { sessionId: other.sessionId } },
      }, mcpSessionId)
      const readResult = readRes.json.result as { isError?: boolean; content: Array<{ text: string }> }
      expect(readResult.isError).toBe(true)
      expect(readResult.content[0]!.text).not.toContain('SECRET_AGY_DATA')
      expect(fallbackCalled).toBe(0)

      // Once explicitly @-referenced, ReadSession and ListSessions succeed ONLY for the referenced session
      recordAuthorizedSessionReferences(caller.sessionId, [other.sessionId])
      const listAfterRes = await mcpPost(bridge.url, bridge.token, {
        jsonrpc: '2.0',
        id: 4,
        method: 'tools/call',
        params: { name: 'ListSessions', arguments: { limit: 10 } },
      }, mcpSessionId)
      const listAfter = JSON.parse(((listAfterRes.json.result as { content: Array<{ text: string }> }).content[0]!).text) as { sessions: Array<{ id: string }> }
      expect(listAfter.sessions.map(s => s.id)).toEqual([other.sessionId])

      const readAfterRes = await mcpPost(bridge.url, bridge.token, {
        jsonrpc: '2.0',
        id: 5,
        method: 'tools/call',
        params: { name: 'ReadSession', arguments: { sessionId: other.sessionId } },
      }, mcpSessionId)
      const readAfter = readAfterRes.json.result as { isError?: boolean; content: Array<{ text: string }> }
      expect(readAfter.isError).toBeUndefined()
      expect(readAfter.content[0]!.text).toContain('SECRET_AGY_DATA')
    } finally {
      await bridge.close()
    }
  })

  test('supports live @ reference grants before disk flush, long prompts, and revokes access after /clear', async () => {
    const projectX = join(sandbox, 'live-x')
    const projectY = join(sandbox, 'live-y')
    await mkdir(projectX, { recursive: true })
    await mkdir(projectY, { recursive: true })

    const target = await sessionService.createSession(projectX)
    const caller = await sessionService.createSession(projectY)
    await appendTranscriptEntries(target.sessionId, [
      {
        type: 'user',
        uuid: 't-u1',
        sessionId: target.sessionId,
        cwd: projectX,
        timestamp: '2026-12-07T00:00:01.000Z',
        message: { role: 'user', content: 'Long-form target context' },
      },
    ])

    const service = await getSessionCollaborationService()

    // Live in-memory grant works immediately before caller transcript has the message on disk
    recordAuthorizedSessionReferences(caller.sessionId, [target.sessionId])
    const liveRead = await handleSessionCollaborationApi(postTool('read', { sessionId: target.sessionId }), 'read', caller.sessionId, service)
    expect(liveRead.status).toBe(200)
    expect(await liveRead.text()).toContain('Long-form target context')

    // Clearing in-memory grant without persisted reference revokes access
    clearAuthorizedSessionReferences(caller.sessionId)
    const revokedRead = await handleSessionCollaborationApi(postTool('read', { sessionId: target.sessionId }), 'read', caller.sessionId, service)
    expect(revokedRead.status).toBe(403)

    // Persisted >45 KB user prompt with trailing <session_references> still authorizes read across restart
    const longPrompt = await resolveSessionReferenceContext(
      'Long prompt body. '.repeat(2600),
      [{ sessionId: target.sessionId }],
      async () => true,
    )
    await appendTranscriptEntries(caller.sessionId, [
      {
        type: 'user',
        uuid: 'c-long',
        sessionId: caller.sessionId,
        cwd: projectY,
        timestamp: '2026-12-07T00:00:02.000Z',
        message: { role: 'user', content: longPrompt },
      },
    ])
    const persistedLongRead = await handleSessionCollaborationApi(postTool('read', { sessionId: target.sessionId }), 'read', caller.sessionId, service)
    expect(persistedLongRead.status).toBe(200)

    // /clear clears transcript + in-memory grant -> access revoked
    await sessionService.clearSessionTranscript(caller.sessionId, projectY)
    clearAuthorizedSessionReferences(caller.sessionId)
    const afterClearRead = await handleSessionCollaborationApi(postTool('read', { sessionId: target.sessionId }), 'read', caller.sessionId, service)
    expect(afterClearRead.status).toBe(403)
  })

  test('isolates separate collaboration groups while keeping peers inside the same group connected', async () => {
    const groupOneDir = join(sandbox, 'group-1')
    const groupTwoDir = join(sandbox, 'group-2')
    await mkdir(groupOneDir, { recursive: true })
    await mkdir(groupTwoDir, { recursive: true })

    const root1 = await sessionService.createSession(groupOneDir)
    const child1 = await sessionService.createSession(groupOneDir)
    const child2 = await sessionService.createSession(groupOneDir)
    const root2 = await sessionService.createSession(groupTwoDir)
    const child3 = await sessionService.createSession(groupTwoDir)

    await appendTranscriptEntries(child1.sessionId, [
      {
        type: 'user',
        uuid: 'g1-c1',
        sessionId: child1.sessionId,
        cwd: groupOneDir,
        timestamp: '2026-12-07T00:00:01.000Z',
        message: { role: 'user', content: 'Group 1 child 1 work' },
      },
    ])
    await appendTranscriptEntries(child3.sessionId, [
      {
        type: 'user',
        uuid: 'g2-c3',
        sessionId: child3.sessionId,
        cwd: groupTwoDir,
        timestamp: '2026-12-07T00:00:02.000Z',
        message: { role: 'user', content: 'Group 2 private secret' },
      },
    ])

    // Seed two independent collaboration groups cleanly on disk before host service loads
    disposeHost?.()
    await mkdir(join(sandbox, 'cc-haha', 'session-collaboration'), { recursive: true })
    await writeFile(
      join(sandbox, 'cc-haha', 'session-collaboration', 'state.json'),
      JSON.stringify({
        version: 1,
        revision: 3,
        members: {
          [root1.sessionId]: { sessionId: root1.sessionId, rootSessionId: root1.sessionId, parentSessionId: null, state: 'idle', stopped: false, title: 'Root 1' },
          [child1.sessionId]: { sessionId: child1.sessionId, rootSessionId: root1.sessionId, parentSessionId: root1.sessionId, state: 'completed', stopped: false, title: 'Child 1', result: 'Group 1 done' },
          [child2.sessionId]: { sessionId: child2.sessionId, rootSessionId: root1.sessionId, parentSessionId: root1.sessionId, state: 'stopped', stopped: true, title: 'Child 2' },
          [root2.sessionId]: { sessionId: root2.sessionId, rootSessionId: root2.sessionId, parentSessionId: null, state: 'idle', stopped: false, title: 'Root 2' },
          [child3.sessionId]: { sessionId: child3.sessionId, rootSessionId: root2.sessionId, parentSessionId: root2.sessionId, state: 'completed', stopped: false, title: 'Child 3', result: 'Group 2 private result' },
        },
        messages: [
          { id: 'm-g1', sourceSessionId: root1.sessionId, targetSessionId: child1.sessionId, content: 'Group 1 task', kind: 'assignment', status: 'consumed', createdAt: '2026-12-07T00:00:01.000Z', revision: 1 },
          { id: 'm-g2', sourceSessionId: root2.sessionId, targetSessionId: child3.sessionId, content: 'Group 2 private task', kind: 'assignment', status: 'consumed', createdAt: '2026-12-07T00:00:02.000Z', revision: 2 },
        ],
      }),
    )
    disposeHost = configureSessionCollaborationHost('127.0.0.1', 0)
    const service = await getSessionCollaborationService()

    // Group 1 peer sees ONLY its own group peers (not self, not Group 2)
    const listG1 = await handleSessionCollaborationApi(postTool('list', { limit: 30 }), 'list', child2.sessionId, service)
    expect(listG1.status).toBe(200)
    const listedG1 = await listG1.json() as { sessions: Array<{ id: string }> }
    expect(listedG1.sessions.map(s => s.id).sort()).toEqual([root1.sessionId, child1.sessionId].sort())

    // Group 1 peer CAN read sibling, send to stopped sibling (queues cleanly), and wait on group
    const readSibling = await handleSessionCollaborationApi(postTool('read', { sessionId: child1.sessionId }), 'read', child2.sessionId, service)
    expect(readSibling.status).toBe(200)
    expect(await readSibling.text()).toContain('Group 1 child 1 work')

    const sendSibling = await handleSessionCollaborationApi(
      postTool('send', { targetSessionId: child2.sessionId, content: 'Peer update', messageId: 'peer-msg-1' }),
      'send',
      root1.sessionId,
      service,
    )
    expect(sendSibling.status).toBe(200)
    expect(await sendSibling.json()).toMatchObject({ id: 'peer-msg-1', status: 'queued', targetState: 'stopped' })

    const waitG1 = await handleSessionCollaborationApi(postTool('wait', { afterRevision: 0, timeoutMs: 10_000 }), 'wait', root1.sessionId, service)
    expect(waitG1.status).toBe(200)
    const waitG1Text = await waitG1.text()
    expect(waitG1Text).toContain(child1.sessionId)
    expect(waitG1Text).not.toContain(root2.sessionId)
    expect(waitG1Text).not.toContain(child3.sessionId)
    expect(waitG1Text).not.toContain('Group 2 private')

    // Cross-group access from Group 1 -> Group 2 is rejected across read, send, wait
    expect((await handleSessionCollaborationApi(postTool('read', { sessionId: child3.sessionId }), 'read', root1.sessionId, service)).status).toBe(403)
    expect((await handleSessionCollaborationApi(postTool('send', { targetSessionId: child3.sessionId, content: 'Cross-group' }), 'send', root1.sessionId, service)).status).toBe(403)
    expect((await handleSessionCollaborationApi(postTool('wait', { afterRevision: 0, sessionIds: [child3.sessionId], timeoutMs: 10_000 }), 'wait', root1.sessionId, service)).status).toBe(403)
  })
})
