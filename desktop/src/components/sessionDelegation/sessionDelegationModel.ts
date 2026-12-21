import type { SessionDelegationSnapshot } from '@/api/sessionCollaboration'
import type { SelectOption } from '@/components/ui/SelectField'
import type { useTranslation } from '@/i18n'
import type {
  SessionDelegationBatch,
  SessionDelegationEntry,
  SessionDelegationWorkspaceContext,
  SessionModelChange,
  SessionRuntimeSelection,
  SessionWorktreeMode,
} from '../../../../src/shared/sessionDelegation'

export type WorkspaceDraft = {
  workDir: string | null
  worktreeMode: SessionWorktreeMode
}

export type DelegationSessionState = NonNullable<SessionDelegationSnapshot['sessions']>[number]

export type DelegationEntryView = {
  key: string
  batch: SessionDelegationBatch
  /** The batch entry with the child's actual runtime and error merged in. */
  entry: SessionDelegationEntry
  actual?: DelegationSessionState
  started: boolean
}

export type DelegatedSessionStatus = 'review' | 'launching' | 'queued' | 'running' | 'blocked' | 'idle' | 'completed' | 'failed' | 'paused'

/** One delegated session as the Activity rail lists it. Plain data, compared by value. */
export type DelegatedSessionRow = {
  key: string
  sessionId?: string
  title: string
  status: DelegatedSessionStatus
  /** The model the session will run: a pending switch's target, else what it runs now. */
  modelLabel?: string
  pendingSwitch?: {
    phase: 'afterTurn' | 'waiting' | 'applying'
    /** Set only when the session still runs something other than the target. */
    currentModelLabel?: string
  }
}

export type DelegationChangeSummary = {
  id: string
  revision: number
  state: 'pending' | 'applying' | 'failed'
  sessionCount: number
  error?: string
}

/** Cancelled batches keep only the sessions that already started; they stay manageable. */
export function delegationEntries(snapshot: SessionDelegationSnapshot | null | undefined): DelegationEntryView[] {
  if (!snapshot) return []
  return snapshot.batches
    .map(batch => batch.state === 'cancelled' ? { ...batch, sessions: batch.sessions.filter(entry => entry.launched) } : batch)
    .filter(batch => batch.sessions.length > 0)
    .flatMap(batch => batch.sessions.map(original => {
      const actual = original.sessionId ? snapshot.sessions?.find(item => item.sessionId === original.sessionId) : undefined
      const entry = actual ? { ...original, runtime: actual.runtime, error: actual.error ?? original.error } : original
      return { key: `${batch.id}:${original.id}`, batch, entry, actual, started: !!original.launched || batch.state === 'launched' }
    }))
}

/** A session in an unfinished change cannot take another one until it settles. */
export function activeModelChange(snapshot: SessionDelegationSnapshot | null | undefined, sessionId: string | undefined): SessionModelChange | undefined {
  if (!snapshot || !sessionId) return undefined
  return snapshot.changes.find(change => (change.state === 'pending' || change.state === 'applying') && change.selections.some(item => item.sessionId === sessionId))
}

export function pendingRuntime(snapshot: SessionDelegationSnapshot | null | undefined, sessionId: string | undefined): SessionRuntimeSelection | undefined {
  return activeModelChange(snapshot, sessionId)?.selections.find(item => item.sessionId === sessionId)?.runtime
}

export function sameRuntimeModel(a: SessionRuntimeSelection | undefined, b: SessionRuntimeSelection | undefined): boolean {
  return !!a && !!b && a.providerId === b.providerId && a.modelId === b.modelId
}

export function isRuntimeAvailable(snapshot: SessionDelegationSnapshot, runtime: SessionRuntimeSelection | undefined): boolean {
  return !!runtime && snapshot.models.some(model => model.providerId === runtime.providerId && model.modelId === runtime.modelId)
}

function runtimeModelName(snapshot: SessionDelegationSnapshot, runtime: SessionRuntimeSelection | undefined): string | undefined {
  if (!runtime?.modelId) return undefined
  return snapshot.models.find(item => item.providerId === runtime.providerId && item.modelId === runtime.modelId)?.modelName || runtime.modelId
}

export function runtimeLabel(snapshot: SessionDelegationSnapshot, runtime: SessionRuntimeSelection | undefined): string | undefined {
  if (!runtime?.modelId) return undefined
  const model = snapshot.models.find(item => item.providerId === runtime.providerId && item.modelId === runtime.modelId)
  const providerName = model?.providerName ?? snapshot.models.find(item => item.providerId === runtime.providerId)?.providerName
  const modelName = model?.modelName || runtime.modelId
  return providerName ? `${modelName} · ${providerName}` : modelName
}

function entryStatus(view: DelegationEntryView): DelegatedSessionStatus {
  if (!view.started) return view.batch.state === 'launching' ? 'launching' : 'review'
  const actual = view.actual
  if (!actual) return 'idle'
  if (actual.paused || actual.state === 'stopped') return 'paused'
  switch (actual.state) {
    case 'queued':
    case 'running':
    case 'blocked':
    case 'idle':
    case 'completed':
    case 'failed':
      return actual.state
    default:
      return 'idle'
  }
}

export function buildDelegatedSessionRows(snapshot: SessionDelegationSnapshot | null | undefined): DelegatedSessionRow[] {
  if (!snapshot) return []
  return delegationEntries(snapshot).map(view => {
    const { entry } = view
    const status = entryStatus(view)
    const change = activeModelChange(snapshot, entry.sessionId)
    const target = change?.selections.find(item => item.sessionId === entry.sessionId)?.runtime
    const row: DelegatedSessionRow = {
      key: view.key,
      ...(entry.sessionId ? { sessionId: entry.sessionId } : {}),
      title: entry.title ?? entry.prompt.slice(0, 80),
      status,
    }
    const modelLabel = runtimeLabel(snapshot, target ?? entry.runtime)
    if (modelLabel) row.modelLabel = modelLabel
    if (change && target) {
      const phase = change.state === 'applying' || change.mode === 'immediate'
        ? 'applying'
        : status === 'running' || status === 'blocked' ? 'afterTurn' : 'waiting'
      // The rail is narrow and the target already names the provider; the old model's name is enough.
      const currentModelLabel = sameRuntimeModel(entry.runtime, target) ? undefined : runtimeModelName(snapshot, entry.runtime)
      row.pendingSwitch = currentModelLabel ? { phase, currentModelLabel } : { phase }
    }
    return row
  })
}

export function delegationChangeSummaries(snapshot: SessionDelegationSnapshot | null | undefined): DelegationChangeSummary[] {
  if (!snapshot) return []
  return snapshot.changes.flatMap(change => change.state === 'pending' || change.state === 'applying' || change.state === 'failed'
    ? [{ id: change.id, revision: change.revision, state: change.state, sessionCount: change.selections.length, ...(change.error ? { error: change.error } : {}) }]
    : [])
}

/** Batches that wait on the user before any session starts: the only delegation state the composer dock shows. */
export function delegationDecisionBatches(snapshot: SessionDelegationSnapshot | null | undefined): SessionDelegationBatch[] {
  return snapshot?.batches.filter(batch => batch.state === 'review' || batch.state === 'failed' || batch.state === 'launching') ?? []
}

export function normalizeWorkspacePath(rawPath: string): string {
  const normalized = rawPath.trim().replaceAll('\\', '/')
  const withoutTrailing = normalized.replace(/\/+$/, '')
  const result = !withoutTrailing
    ? (normalized.startsWith('/') ? '/' : '')
    : /^[A-Za-z]:$/.test(withoutTrailing)
      ? `${withoutTrailing}/`
      : withoutTrailing
  return /^[A-Za-z]:/.test(result) ? `${result[0]!.toLowerCase()}${result.slice(1)}` : result
}

export function sameWorkspacePath(a: string | null | undefined, b: string | null | undefined): boolean {
  return !!a && !!b && normalizeWorkspacePath(a) === normalizeWorkspacePath(b)
}

function workspaceBasename(rawPath: string): string {
  const normalized = normalizeWorkspacePath(rawPath)
  const parts = normalized.split('/').filter(Boolean)
  return parts[parts.length - 1] ?? normalized
}

export function workspaceOptionValue(
  entry: Pick<SessionDelegationEntry, 'workDir' | 'worktreeMode'>,
  workspace: SessionDelegationWorkspaceContext | undefined,
  draft?: WorkspaceDraft,
): string {
  const mode = draft?.worktreeMode ?? entry.worktreeMode ?? 'direct'
  if (mode === 'new') return 'new'
  const dir = draft ? draft.workDir : (entry.workDir ?? null)
  if (!dir || sameWorkspacePath(dir, workspace?.workDir)) return 'current'
  const matched = workspace?.worktrees.find(worktree => sameWorkspacePath(dir, worktree.path))
  if (matched) return matched.current ? 'current' : `worktree:${matched.path}`
  return `worktree:${dir}`
}

export function parseWorkspaceOption(value: string): WorkspaceDraft {
  if (value === 'new') return { workDir: null, worktreeMode: 'new' }
  if (value.startsWith('worktree:')) return { workDir: value.slice('worktree:'.length), worktreeMode: 'direct' }
  return { workDir: null, worktreeMode: 'direct' }
}

type TranslationFn = ReturnType<typeof useTranslation>

export function buildWorkspaceOptions(
  workspace: SessionDelegationWorkspaceContext | undefined,
  entry: Pick<SessionDelegationEntry, 'workDir' | 'worktreeMode'>,
  t: TranslationFn,
  draft?: WorkspaceDraft,
): SelectOption[] {
  const worktrees = workspace?.worktrees ?? []
  const currentWorktree = worktrees.find(worktree => worktree.current || sameWorkspacePath(worktree.path, workspace?.workDir))
  const otherWorktrees = worktrees.filter(worktree => !worktree.current && !sameWorkspacePath(worktree.path, workspace?.workDir))
  const basenameCounts = new Map<string, number>()
  for (const worktree of otherWorktrees) {
    const base = workspaceBasename(worktree.path)
    basenameCounts.set(base, (basenameCounts.get(base) ?? 0) + 1)
  }

  const options: SelectOption[] = [{
    value: 'current',
    label: currentWorktree?.branch
      ? t('delegation.workspaceCurrentBranch', { branch: currentWorktree.branch })
      : t('delegation.workspaceCurrent'),
  }]

  for (const worktree of otherWorktrees) {
    const base = workspaceBasename(worktree.path)
    const dirLabel = (basenameCounts.get(base) ?? 0) > 1 ? worktree.path : base
    options.push({
      value: `worktree:${worktree.path}`,
      label: worktree.branch ? `${worktree.branch} · ${dirLabel}` : dirLabel,
    })
  }

  const customCandidates = [
    workspaceOptionValue(entry, workspace),
    workspaceOptionValue(entry, workspace, draft),
  ]
  for (const candidate of customCandidates) {
    if (candidate.startsWith('worktree:') && !options.some(option => option.value === candidate)) {
      const customPath = candidate.slice('worktree:'.length)
      options.push({ value: candidate, label: customPath })
    }
  }

  if (workspace?.isGitRepo || entry.worktreeMode === 'new' || draft?.worktreeMode === 'new') {
    options.push({
      value: 'new',
      label: t('delegation.workspaceNewWorktree'),
    })
  }

  return options
}

/**
 * Compute the isolated (`worktreeMode: 'new'`) draft for a conflicting row when
 * using one-click isolation. Preserves a known linked worktree as the base
 * checkout so temporary worktrees branch from that worktree rather than silently
 * switching back to the parent branch, and returns `null` for custom paths
 * outside the current Git repository so one-click isolation never redirects a
 * task into the wrong repository.
 */
export function isolateWorkspaceDraft(
  entry: Pick<SessionDelegationEntry, 'workDir' | 'worktreeMode'>,
  workspace: SessionDelegationWorkspaceContext | undefined,
  draft?: WorkspaceDraft,
): WorkspaceDraft | null {
  if (!workspace?.isGitRepo) return null
  const effectiveDir = draft ? draft.workDir : (entry.workDir ?? null)
  if (!effectiveDir || sameWorkspacePath(effectiveDir, workspace.workDir)) {
    return { workDir: null, worktreeMode: 'new' }
  }
  const linked = workspace.worktrees.find(worktree => sameWorkspacePath(effectiveDir, worktree.path))
  if (!linked) return null
  return { workDir: linked.current ? null : linked.path, worktreeMode: 'new' }
}

/**
 * Return the unlaunched task keys in `batch` that run in `direct` mode on a
 * directory shared with another unlaunched task in the batch or an active child
 * session. Used for non-blocking concurrency guidance.
 */
export function sharedDirectEntryKeys(
  snapshot: SessionDelegationSnapshot | null | undefined,
  batch: SessionDelegationBatch,
  workspaceDrafts?: Record<string, WorkspaceDraft>,
): string[] {
  if (!snapshot) return []
  const activeDirs = new Set<string>()
  for (const session of snapshot.sessions ?? []) {
    if (!session.paused && (session.state === 'queued' || session.state === 'running' || session.state === 'blocked') && session.workDir) {
      activeDirs.add(normalizeWorkspacePath(session.workDir))
    }
  }
  const byDir = new Map<string, string[]>()
  for (const entry of batch.sessions) {
    if (entry.launched) continue
    const key = `${batch.id}:${entry.id}`
    const draft = workspaceDrafts?.[key]
    const mode = draft?.worktreeMode ?? entry.worktreeMode ?? 'direct'
    if (mode === 'new') continue
    const rawDir = (draft ? draft.workDir : entry.workDir) ?? snapshot.workspace?.workDir ?? null
    const bucket = rawDir ? normalizeWorkspacePath(rawDir) : '__current__'
    const list = byDir.get(bucket) ?? []
    list.push(key)
    byDir.set(bucket, list)
  }
  const conflicting: string[] = []
  for (const [bucket, keys] of byDir) {
    if (keys.length > 1 || (bucket !== '__current__' && activeDirs.has(bucket))) {
      conflicting.push(...keys)
    }
  }
  return conflicting
}
