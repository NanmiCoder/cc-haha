import { join } from 'node:path'
import { homedir } from 'node:os'
import { listLeadTeamMemberIdentities } from '../../utils/swarm/teamHelpers.js'
import { sessionService } from './sessionService.js'
import { SearchService } from './searchService.js'
import { SettingsService } from './settingsService.js'
import { conversationService } from './conversationService.js'
import { getRepositoryContext } from './repositoryLaunchService.js'
import { BlankCollaborationStateError, SessionCollaborationService } from './sessionCollaborationService.js'
import { registerSessionTurnAdmissionGuard, observeSessionTurns, type SessionTurnEvent } from './sessionTurnEvents.js'
import { getSessionTurnState, isSessionTurnStopped, stopSessionTurn, submitSessionTurn, sendToSession } from '../ws/handler.js'
import { listSessionModels, resolveSessionRuntime, validateSessionRuntime, type SessionRuntimeInput } from './sessionModelCatalog.js'
import { matchesDelegationUserInstruction } from './sessionDelegationEvidence.js'
import { applyCollaborationRuntime, stopCollaborationRuntime, getCollaborationRuntime } from '../ws/handler.js'
import { ApiError } from '../middleware/errorHandler.js'
import { powerActivityClock } from './powerActivityClock.js'
import { migrationMaintenance } from '../migrationMaintenance.js'

/** Explicit choices do not depend on a parent provider that may have been removed. */
export async function resolveCollaborationRuntime(callerSessionId: string, input: SessionRuntimeInput) {
  const inherited = !input.runtime && input.model === undefined && input.providerId === undefined
  return resolveSessionRuntime(input, inherited ? await getCollaborationRuntime(callerSessionId) : { providerId: null, modelId: '' })
}

/** Resolve a session's effective execution workspace, preferring any planned/active isolated worktree over the parent placeholder dir. */
async function resolveEffectiveSessionWorkDir(sessionId: string, fallbackWorkDir?: string): Promise<string | null> {
  const launchInfo = await sessionService.getSessionLaunchInfo(sessionId)
  return launchInfo?.worktreeSession?.worktreePath
    ?? launchInfo?.repository?.worktreePath
    ?? launchInfo?.workDir
    ?? fallbackWorkDir
    ?? await sessionService.getSessionWorkDir(sessionId)
}

const searchService = new SearchService()
const settingsService = new SettingsService()

let endpoint = { serverHost: '127.0.0.1', serverPort: 0 }
type CollaborationOwner = { path: string; service: SessionCollaborationService; inspection: Promise<void>; loaded: boolean; recovery?: Promise<void>; recovering: boolean }
let current: CollaborationOwner | undefined
let unsubscribe: (() => void) | undefined
let pendingTurnEvents = 0

/** Startup reads persisted decisions; polling never recovers or dispatches work. */
export function hasSessionCollaborationPowerActivity(): boolean {
  return pendingTurnEvents > 0 || (!!current && (!current.loaded || current.recovering
    || (current.recovery ? current.service.hasPendingPowerWork() : current.service.hasPendingPowerDecisions(true))))
}

export function configureSessionCollaborationHost(serverHost: string, serverPort: number): () => void {
  endpoint = { serverHost, serverPort }
  unsubscribe?.()
  // A scheduled task may finish before the first renderer/session access.
  // Read persisted decisions now, including in migration validation mode.
  getSessionCollaborationOwner()
  let eventTail: Promise<void> = Promise.resolve()
  const removeGuard = registerSessionTurnAdmissionGuard(async (sessionId, canAdmit) => {
    // Previously emitted lifecycle events belong before this new reservation.
    await eventTail
    return (await getSessionCollaborationService()).admitUserTurn(sessionId, canAdmit)
  })
  let disposed = false
  unsubscribe = observeSessionTurns(event => {
    pendingTurnEvents += 1
    eventTail = eventTail.then(async () => {
      if (disposed) return
      await handleSessionCollaborationEvent(await getSessionCollaborationService(), event)
    }).catch(error => console.error('[SessionCollaboration] Event failed', error)).finally(() => {
      pendingTurnEvents -= 1
      if (pendingTurnEvents === 0) powerActivityClock.changed()
    })
  })
  return () => { disposed = true; removeGuard(); unsubscribe?.(); unsubscribe = undefined; current = undefined }
}

function getSessionCollaborationOwner(): CollaborationOwner {
  const path = join(process.env.CLAUDE_CONFIG_DIR || join(homedir(), '.claude'), 'cc-haha', 'session-collaboration', 'state.json')
  if (!current || current.path !== path) {
    const service = new SessionCollaborationService({
      statePath: path,
      models: {
        list: listSessionModels,
        parentRuntime: getCollaborationRuntime,
        resolve: resolveCollaborationRuntime,
        validate: validateSessionRuntime,
      },
      sessions: {
        async verifyUserInstruction(sessionId, evidence) {
          const page = await sessionService.getSessionHistoryPage(sessionId, { limit: 100, projectContext: false })
          return matchesDelegationUserInstruction(page.messages, evidence)
        },
        async list({ query, limit, offset, signal }) {
          const needle = query?.trim() ?? ''
          // Metadata ranking and the body lookup are both synchronous SQLite.
          // Whichever is still pending once this elapses is skipped so the
          // picker cannot hold the process while other requests wait.
          const deadlineMs = Date.now() + 300
          const metadata = await sessionService.searchSessionMetadata(needle, { limit, offset, signal, deadlineMs })
          signal?.throwIfAborted()
          // A full metadata page already answers the picker. Do not wait for
          // full-text matches (or canonical transcript validation) to display it.
          if (!needle) return metadata
          if (metadata.truncated || metadata.sessions.length === limit || Date.now() > deadlineMs) {
            return { ...metadata, truncated: true, totalIsLowerBound: true }
          }
          const content = await searchService.searchSessionSuggestions(needle, { limit: 100, signal, deadlineMs })
          signal?.throwIfAborted()
          const details = new Map(sessionService.getSessionSuggestionMetadata(content.sessions.map(item => item.sessionId)).map(item => [item.id, item]))
          const normalized = needle.toLowerCase()
          const seen = new Set(metadata.sessions.map(session => session.id))
          const bodyOnly = content.sessions.flatMap(item => {
            const detail = details.get(item.sessionId)
            // The metadata page is authoritative for title/project matches;
            // filter these from content pages too so pagination cannot repeat them.
            if (seen.has(item.sessionId)) return []
            seen.add(item.sessionId)
            if (detail && [detail.id, detail.title, detail.workDir ?? '', detail.projectPath].some(value => value.toLowerCase().includes(normalized))) return []
            return [detail ?? { id: item.sessionId, title: item.sessionId, projectPath: item.projectPath, modifiedAt: item.modifiedAt }]
          })
          const bodyOffset = Math.max(0, offset - metadata.total)
          return {
            sessions: [...metadata.sessions, ...bodyOnly.slice(bodyOffset, bodyOffset + limit - metadata.sessions.length)],
            total: metadata.total + bodyOnly.length,
            truncated: content.truncated,
            totalIsLowerBound: content.truncated || content.indexUnavailable,
            indexUnavailable: content.indexUnavailable,
          }
        },
        listByIds: (sessionIds, options) => sessionService.listSessionMetadataByIds(sessionIds, options),
        referencedSessionIds: (sessionId, signal) => sessionService.getSessionReferencedIds(sessionId, signal),
        read: (sessionId, options) => sessionService.getSessionHistoryPage(sessionId, { ...options, projectContext: false }),
        exists: async sessionId => Boolean(await sessionService.getSessionSummary(sessionId)),
        existsForPower: sessionId => sessionService.hasSessionStrict(sessionId),
        titles: sessionIds => {
          const titles: Record<string, string> = {}
          // The index can briefly contain both the source placeholder and the
          // worktree transcript. Rows are newest-first; keep the first useful
          // title instead of letting an older duplicate or Untitled overwrite it.
          for (const item of sessionService.getSessionSuggestionMetadata(sessionIds)) {
            const title = item.title.trim()
            if (!title) continue
            if (!(item.id in titles) || titles[item.id] === 'Untitled Session') {
              titles[item.id] = title
            }
          }
          return titles
        },
        teamMemberIdentities: listLeadTeamMemberIdentities,
        workDir: sessionId => resolveEffectiveSessionWorkDir(sessionId),
        async workspaceContext(callerSessionId) {
          const workDir = await sessionService.getSessionWorkDir(callerSessionId)
          if (!workDir) return { workDir: null, isGitRepo: false, worktrees: [] }
          const repository = await getRepositoryContext(workDir, { worktreesOnly: true })
          if (repository.state === 'ok') {
            return {
              workDir: repository.workDir,
              isGitRepo: true,
              worktrees: repository.worktrees,
            }
          }
          return {
            workDir: repository.workDir || workDir,
            isGitRepo: false,
            worktrees: [],
          }
        },
        async create(callerSessionId, input) {
          const workDir = input.workDir ?? await sessionService.getSessionWorkDir(callerSessionId)
          if (!workDir) throw new ApiError(409, 'The source session working directory is unavailable', 'SESSION_WORKSPACE_UNAVAILABLE')
          // Inherit permissions independently of model selection: a removed parent
          // provider must not block a valid replacement chosen for this child.
          const [repository, source] = await Promise.all([getRepositoryContext(workDir), sessionService.getSessionLaunchInfo(callerSessionId)])
          const permissionMode = source?.permissionMode ?? await settingsService.getPermissionMode()
          if (repository.state !== 'ok' && repository.state !== 'not_git_repo') throw new ApiError(400, `Cannot resolve the target repository (${repository.state}); no session was created`, 'SESSION_REPOSITORY_UNAVAILABLE')
          const selection = input.runtime
            ? await validateSessionRuntime(input.runtime)
            : await resolveCollaborationRuntime(callerSessionId, input)
          const useNewWorktree = repository.state === 'ok' && input.worktreeMode === 'new'
          const created = await sessionService.createSession(workDir, useNewWorktree ? { worktree: true } : undefined, permissionMode)
          await sessionService.appendSessionMetadata(created.sessionId, {
            workDir: created.workDir, customTitle: input.title ?? input.prompt.slice(0, 80),
            permissionMode, runtimeProviderId: selection.providerId,
            runtimeModelId: selection.modelId, effortLevel: selection.effortLevel, openAIFastMode: selection.openAIFastMode ?? false,
          })
          const effectiveWorkDir = useNewWorktree
            ? (await resolveEffectiveSessionWorkDir(created.sessionId, created.workDir)) ?? created.workDir
            : created.workDir
          return { ...created, workDir: effectiveWorkDir }
        },
      },
      runtime: {
        apply: applyCollaborationRuntime,
        stopAndWait: sessionId => stopCollaborationRuntime(sessionId, 'system'),
        getState: getSessionTurnState,
        async start(sessionId, message) {
          if (!endpoint.serverPort) throw new Error('Desktop session host is not running')
          await getCollaborationRuntime(sessionId)
          const ack = await submitSessionTurn(sessionId, message.content, { ...endpoint, messageId: message.id, sourceSessionId: message.sourceSessionId, canSend: () => service.canDeliver(message.id) })
          if (ack.status === 'consumed') {
            await service.onMessageConsumed(message.id, sessionId)
            await service.onSessionState(sessionId, 'idle')
          }
        },
        async enqueue(sessionId, message) {
          const result = await conversationService.requestControl(sessionId, {
            subtype: 'enqueue_session_message', message_id: message.id,
            sender_session_id: message.sourceSessionId, text: message.content,
          }, 10_000, undefined, () => !isSessionTurnStopped(sessionId) && service.canDeliver(message.id))
          if (result.status !== 'queued' && result.status !== 'consumed') throw new Error('CLI did not acknowledge the session message')
          if (result.status === 'consumed') await service.onMessageConsumed(message.id, sessionId)
          else if (getSessionTurnState(sessionId) === 'idle' && service.canDeliver(message.id)) {
            const ack = await submitSessionTurn(sessionId, message.content, { ...endpoint, messageId: message.id, sourceSessionId: message.sourceSessionId, canSend: () => service.canDeliver(message.id) })
            if (ack.status === 'consumed') {
              await service.onMessageConsumed(message.id, sessionId)
              await service.onSessionState(sessionId, 'idle')
            }
          }
        },
        async stop(sessionId) { stopSessionTurn(sessionId, 'user') },
      },
    })
    const owner: CollaborationOwner = { path, service, inspection: Promise.resolve(), loaded: false, recovering: false }
    current = owner
    powerActivityClock.changed()
    owner.inspection = inspectForPower(owner).catch(error => {
      // Keep power busy. Normal access retries from disk and can quarantine a blank file.
      if (!(error instanceof BlankCollaborationStateError)) console.error('[SessionCollaboration] State load failed', error)
    })
  }
  return current
}

async function inspectForPower(owner: CollaborationOwner): Promise<void> {
  await owner.service.loadForPowerActivity()
  owner.loaded = true
  if (current === owner) powerActivityClock.changed()
}

async function recoverOwner(owner: CollaborationOwner): Promise<void> {
  owner.recovering = true
  powerActivityClock.changed()
  try {
    await owner.service.recover()
    owner.loaded = true
  } catch (error) {
    owner.loaded = false
    owner.recovery = undefined
    throw error
  } finally {
    owner.recovering = false
    if (current === owner) powerActivityClock.changed()
  }
}

export async function getSessionCollaborationService(): Promise<SessionCollaborationService> {
  const owner = getSessionCollaborationOwner()
  await owner.inspection
  // Validation may inspect the loaded state but must not rewrite it. Normal
  // API/admission access owns recovery, and migration drain waits for its writes.
  if (migrationMaintenance.isActive) {
    if (!owner.loaded && !owner.recovery) await inspectForPower(owner)
  } else if (!owner.recovery) {
    owner.recovery = migrationMaintenance.track(recoverOwner(owner))
  }
  await owner.recovery
  return owner.service
}

export async function handleSessionCollaborationEvent(service: SessionCollaborationService, event: SessionTurnEvent): Promise<boolean> {
  // A renderer input arrives before the CLI is started. Only reopen its fence
  // here; the shared admission's committed event proves the SDK can accept the
  // pending collaboration inbox without racing process startup.
  if (event.type === 'user-input') { await service.onUserInput(event.sessionId, { dispatch: false }); return false }
  if (event.type === 'input-committed') { await service.onSessionState(event.sessionId, 'running'); return false }
  if (event.type === 'stopped') { await service.onStopped(event.sessionId); return false }
  if (event.type === 'deleted') { await service.onDeleted(event.sessionId); return false }
  const message = event.message
  let collaborationStateChanged = false
  if (message.type === 'system' && message.subtype === 'session_message_receipt' && message.status === 'consumed') {
    await service.onMessageConsumed(message.message_id, event.sessionId)
    collaborationStateChanged = true
  } else if (message.type === 'result') {
    // Nested results and incomplete envelopes are not proof that the root turn succeeded.
    if (message.parent_tool_use_id || typeof message.is_error !== 'boolean') return false
    const succeeded = !message.is_error && (!message.subtype || message.subtype === 'success')
    await service.onSessionState(event.sessionId, succeeded ? 'completed' : 'failed',
      String(message.result ?? message.errors?.join('\n') ?? '').slice(0, 8000), message.uuid)
    collaborationStateChanged = true
  } else if (message.type === 'control_request' && message.request?.subtype === 'can_use_tool') {
    await service.onSessionState(event.sessionId, 'blocked', `Waiting for permission: ${message.request.tool_name ?? 'tool'}`, message.request_id)
    collaborationStateChanged = true
  } else if (message.type === 'control_response' || message.type === 'control_cancel_request') {
    if (getSessionTurnState(event.sessionId) === 'running') {
      await service.onSessionState(event.sessionId, 'running')
      collaborationStateChanged = true
    }
  }
  // The SDK emits every streaming assistant fragment through this observer.
  // Broadcasting a collaboration update for fragments that do not mutate the
  // collaboration state made every renderer refetch the full session list,
  // creating thousands of concurrent requests during multi-agent turns.
  if (!collaborationStateChanged) return false
  sendToSession(event.sessionId, { type: 'system_notification', subtype: 'session_collaboration_updated', data: { sessionId: event.sessionId } })
  return true
}
