import { createHash, randomUUID } from 'node:crypto'
import { copyFile, readFile, rename, unlink, writeFile } from 'node:fs/promises'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { effectiveTeamRuntimePauseCause, hasUnconfirmedTeamStops, teamRuntimeControlRecordSchema, type TeamRuntimeControlIdentity, type TeamRuntimeControlRecord } from '../../shared/teamRuntimeControl.js'
import { getErrnoCode } from '../errors.js'
import { sleep } from '../sleep.js'
import { getCanonicalTeamTaskListId, withTaskListLifecycleLock } from '../tasks.js'
import { getTeamDir, readTeamFile, type TeamFile } from './teamHelpers.js'
import { TeamPlanError } from './teamPlanStore.js'

const controlPath = (name: string) => join(getTeamDir(name), 'runtime-control.json')

export function teamControlIdentity(team: TeamFile): TeamRuntimeControlIdentity {
  return {
    leadSessionId: team.leadSessionId ?? '',
    incarnationId: createHash('sha256').update(JSON.stringify([team.name, team.leadSessionId ?? '', team.createdAt])).digest('hex'),
  }
}

function requireTeam(name: string, identity: TeamRuntimeControlIdentity): TeamFile {
  const team = readTeamFile(name)
  const actual = team && teamControlIdentity(team)
  if (!team || actual?.leadSessionId !== identity.leadSessionId || actual.incarnationId !== identity.incarnationId) throw new TeamPlanError('Team identity changed; refresh before continuing')
  return team
}

function hasStartedTeamMembers(team: TeamFile): boolean {
  return team.members.some(member => member.agentId !== team.leadAgentId)
}

function parseControl(raw: string, name: string, identity: TeamRuntimeControlIdentity): TeamRuntimeControlRecord {
  let parsed: ReturnType<typeof teamRuntimeControlRecordSchema.safeParse>
  try { parsed = teamRuntimeControlRecordSchema.safeParse(JSON.parse(raw)) }
  catch { throw new TeamPlanError('Unsupported or invalid persisted team runtime control') }
  if (!parsed.success) throw new TeamPlanError('Unsupported or invalid persisted team runtime control')
  const control = parsed.data
  if (control.teamName !== name || control.leadSessionId !== identity.leadSessionId || control.incarnationId !== identity.incarnationId) throw new TeamPlanError('Team control identity changed; refresh before continuing')
  return control
}

/** Read-only CLI check: unknown shapes fail closed and are never rewritten. */
export function readTeamRuntimeControlSync(name: string, identity: TeamRuntimeControlIdentity): TeamRuntimeControlRecord | null {
  requireTeam(name, identity)
  try { return parseControl(readFileSync(controlPath(name), 'utf8'), name, identity) }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
    throw error
  }
}

export async function readTeamRuntimeControl(name: string, identity: TeamRuntimeControlIdentity): Promise<TeamRuntimeControlRecord | null> {
  requireTeam(name, identity)
  try { return parseControl(await readFile(controlPath(name), 'utf8'), name, identity) }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
    throw error
  }
}

async function writeControl(name: string, value: TeamRuntimeControlRecord, assertHeld: () => void): Promise<TeamRuntimeControlRecord> {
  const parsed = teamRuntimeControlRecordSchema.parse(value)
  requireTeam(name, parsed)
  const path = controlPath(name)
  const temporary = `${path}.${randomUUID()}.tmp`
  try {
    await writeFile(temporary, JSON.stringify(parsed, null, 2))
    for (let attempt = 0; ; attempt++) {
      requireTeam(name, parsed)
      try {
        assertHeld()
        await rename(temporary, path)
        break
      } catch (error) {
        // A Windows reader can briefly block replacement. Keep the last control in place.
        if (process.platform !== 'win32' || attempt >= 5 || !['EPERM', 'EACCES', 'EBUSY'].includes(getErrnoCode(error) ?? '')) throw error
        await sleep(10 * (attempt + 1))
      }
    }
  } finally { await unlink(temporary).catch(() => {}) }
  return parsed
}

/**
 * A missing sidecar is a legacy fixture, not evidence of a fresh approval.
 * Back up the unmodified source files before adopting it in a paused state.
 * Each new server owner pauses an existing incarnation before supervising it.
 */
export async function ensureTeamRuntimeControl(
  name: string,
  identity: TeamRuntimeControlIdentity,
  ownerId: string,
  options: { approvedLaunch?: boolean; recoverOwner?: boolean } = {},
): Promise<TeamRuntimeControlRecord> {
  return withTaskListLifecycleLock(getCanonicalTeamTaskListId(name), async assertHeld => {
    const team = requireTeam(name, identity)
    const current = await readTeamRuntimeControl(name, identity)
    if (current) {
      if (options.approvedLaunch && !hasStartedTeamMembers(team)) {
        if (current.ownerId === ownerId && current.status === 'running' && !options.recoverOwner) return current
        const { pausedAt: _pausedAt, pauseCause: _pauseCause, pauseBarrier: _pauseBarrier, error: _error, memberErrors: _memberErrors, resume: _resume, ...rest } = current
        return writeControl(name, {
          ...rest,
          ownerId,
          status: 'running',
          epoch: current.epoch + 1,
          revision: current.revision + 1,
          updatedAt: Date.now(),
          pauseBarrier: false,
        }, assertHeld)
      }
      if (current.ownerId === ownerId && !options.recoverOwner) return current
      const now = Date.now()
      const nextEpoch = current.epoch + 1
      // A new owner fences the old one with a new epoch. An unfinished
      // resume on a non-running team still owns its request identity and
      // delivered-member receipts, so carry them into the new epoch instead
      // of letting recovery mistake them for a fresh attempt.
      const carryResume = current.resume !== undefined && current.resume.epoch === current.epoch && current.status !== 'running'
      const resume = carryResume ? { ...current.resume!, epoch: nextEpoch } : current.resume
      const effectiveCause = effectiveTeamRuntimePauseCause(current)
      if (current.status === 'partial' && effectiveCause === undefined) {
        // This resume finished with member failures; it is not a pause barrier.
        // Keep the record partial without accumulating pause metadata.
        const { pausedAt: _pausedAt, pauseCause: _pauseCause, ...rest } = current
        return writeControl(name, {
          ...rest, ownerId, status: 'partial', epoch: nextEpoch, revision: current.revision + 1,
          ...(resume !== undefined ? { resume } : {}),
          pauseBarrier: false,
          updatedAt: now,
        }, assertHeld)
      }
      if (current.status === 'partial' || (current.status === 'paused' && hasUnconfirmedTeamStops(current))) {
        // A barrier partial is an unfinished pause or resume. Preserve its
        // visible errors and live receipt instead of laundering it into a
        // clean paused record. A paused record with unconfirmed stops is a
        // barrier partial on takeover, even if an older owner stored the
        // failure while leaving its status paused. Legacy partials have no
        // completion marker and take this conservative path with the old
        // user-Stop meaning.
        return writeControl(name, {
          ...current, ownerId, status: 'partial', pauseCause: effectiveCause ?? 'user', pauseBarrier: true,
          pausedAt: current.pausedAt ?? now, epoch: nextEpoch, revision: current.revision + 1,
          ...(resume !== undefined ? { resume } : {}),
          updatedAt: now,
        }, assertHeld)
      }
      const pausedAt = current.status === 'running' ? now : current.pausedAt ?? now
      // Preserve a cause already recorded on a paused/resuming team. A
      // running team is being paused by this takeover; missing causes on
      // older paused records were the user's Stop and must stay that way.
      const pauseCause = current.pauseCause ?? (current.status === 'running' ? 'restart' : 'user')
      return writeControl(name, {
        ...current, ownerId, status: 'paused', pauseBarrier: true, epoch: nextEpoch, revision: current.revision + 1,
        pausedAt, pauseCause, ...(resume !== undefined ? { resume } : {}),
        updatedAt: now, error: undefined, memberErrors: undefined,
      }, assertHeld)
    }
    if (!options.approvedLaunch) {
      for (const file of ['config.json', 'plan.json']) {
        const path = join(getTeamDir(name), file)
        // COPYFILE_EXCL preserves the first pre-migration original on replay.
        assertHeld()
        await copyFile(path, `${path}.bak-before-runtime-control-v1`, 1).catch(error => {
          if (!['ENOENT', 'EEXIST'].includes((error as NodeJS.ErrnoException).code ?? '')) throw error
        })
      }
    }
    const now = Date.now()
    return writeControl(name, { schemaVersion: 1, teamName: name, ...identity, ownerId, revision: 1, epoch: options.approvedLaunch ? 0 : 1, status: options.approvedLaunch ? 'running' : 'paused', pauseBarrier: options.approvedLaunch ? false : true, updatedAt: now, ...(options.approvedLaunch ? {} : { pausedAt: now, pauseCause: 'restart' }) }, assertHeld)
  })
}

/**
 * Remove a runtime-control sidecar left behind by an approved launch that
 * failed or lost its owner before any member joined the team. Teams with
 * started members keep their durable control state untouched.
 */
export async function deleteTeamRuntimeControlIfUnstarted(
  name: string,
  identity: TeamRuntimeControlIdentity,
): Promise<boolean> {
  return withTaskListLifecycleLock(getCanonicalTeamTaskListId(name), async assertHeld => {
    const team = requireTeam(name, identity)
    if (hasStartedTeamMembers(team)) return false
    const current = await readTeamRuntimeControl(name, identity)
    if (!current) return false
    try {
      assertHeld()
      await unlink(controlPath(name))
      return true
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false
      throw error
    }
  })
}

/** The team/task lifecycle lock also serializes model snapshot and gate writes. */
export async function mutateTeamRuntimeControl(
  name: string,
  identity: TeamRuntimeControlIdentity & { expectedRevision?: number; expectedEpoch?: number },
  update: (current: TeamRuntimeControlRecord) => Promise<TeamRuntimeControlRecord | undefined> | TeamRuntimeControlRecord | undefined,
): Promise<TeamRuntimeControlRecord> {
  return withTaskListLifecycleLock(getCanonicalTeamTaskListId(name), async assertHeld => {
    const current = await readTeamRuntimeControl(name, identity)
    if (!current) throw new TeamPlanError('Team runtime control is unavailable; refresh before continuing')
    if ((identity.expectedRevision !== undefined && current.revision !== identity.expectedRevision) || (identity.expectedEpoch !== undefined && current.epoch !== identity.expectedEpoch)) throw new TeamPlanError('Team control changed; refresh before continuing')
    const next = await update(structuredClone(current))
    if (!next) return current
    return writeControl(name, { ...next, revision: current.revision + 1, updatedAt: Date.now() }, assertHeld)
  })
}
