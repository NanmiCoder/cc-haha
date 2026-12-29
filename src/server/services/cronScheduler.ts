import { DesktopUiPreferencesService } from './desktopUiPreferencesService.js'
import { validateProjectAdditionalDirectories } from './projectDirectories.js'
import { ProjectDirectoryIoError, readProjectDirectory } from '../../services/mcp/projectDirectoryIo.js'
/**
 * CronScheduler — Execution engine for scheduled tasks
 *
 * Periodically checks all scheduled tasks and executes those whose cron
 * expression matches the current time. Tasks are run by spawning a CLI
 * subprocess with the task's prompt. Execution history is persisted to
 * ~/.claude/scheduled_tasks_log.json.
 */

import * as fs from 'fs/promises'
import { migrationMaintenance, waitForMigrationExit } from '../migrationMaintenance.js'
import { ApiError } from '../middleware/errorHandler.js'
import { existsSync, readFileSync } from 'node:fs'
import * as path from 'path'
import * as os from 'os'
import * as crypto from 'crypto'
import { isBlankFileContent } from './blankFileContent.js'
import { CronService, type CronTask } from './cronService.js'
import { getScheduledSessionTaskExecutor, type ScheduledSessionTaskStartRefusalReason } from './scheduledTaskExecution.js'
import { powerActivityClock } from './powerActivityClock.js'
import { nextScheduledTime } from './scheduledTaskSchedule.js'
import { claimScheduledTaskReceipt, finishScheduledTaskReceipt, readScheduledTaskReceipts, pruneScheduledTaskReceipts, isReceiptOwnerAlive, scheduledTaskReceiptsDir, type ScheduledTaskReceipt } from './scheduledTaskReceipts.js'
import { SessionService } from './sessionService.js'
import { sendTaskNotification } from './notificationService.js'
import { ProviderService } from './providerService.js'
import { SettingsService } from './settingsService.js'
import { stripBOM } from '../../utils/jsonRead.js'
import { isProviderManagedEnvVar } from '../../utils/managedEnvConstants.js'
import {
  buildClaudeCliArgs,
  resolveClaudeCliLauncher,
} from '../../utils/desktopBundledCli.js'
import { getProcessEnvWithTerminalShellEnvironment } from '../../utils/terminalShellEnvironment.js'
import { attributionHeaderEnvForModel } from './attributionHeaderPolicy.js'
import { diagnosticsService } from './diagnosticsService.js'
import {
  buildNetworkEnvironment,
  loadNetworkSettings,
  resolveProviderNetworkSettings,
} from './networkSettings.js'
import { resolveLocalIndexMode } from './localIndex/config.js'
import {
  captureScheduledRunReadModelTarget,
  deactivateScheduledRunReadModel,
  projectScheduledRunsAfterCanonicalWrite,
  readScheduledRunPage,
  type ScheduledRunReadModelTarget,
} from './localIndex/scheduledRunReadModel.js'
import {
  paginateScheduledRunRecords,
  type ScheduledRunSummary,
} from './localIndex/scheduledRunIndex.js'

// ─── Types ─────────────────────────────────────────────────────────────────────

export type TaskRun = {
  id: string // random ID
  taskId: string // references CronTask.id
  taskName: string
  startedAt: string // ISO timestamp
  completedAt?: string
  status: 'running' | 'completed' | 'failed' | 'timeout'
  prompt: string
  output?: string // captured stdout summary
  error?: string
  exitCode?: number
  durationMs?: number
  occurrenceId?: string
  scheduledFor?: string
  notificationDecision?: 'notify' | 'silent'
  notificationPolicy?: 'important' | 'all' | 'failed' | 'none'
  sessionId?: string // links to a session for rich output rendering
}

export function buildCronTaskSpawnOptions(
  cwd: string,
  env: NodeJS.ProcessEnv,
) {
  return {
    stdin: 'pipe',
    stdout: 'pipe',
    stderr: 'pipe',
    cwd,
    env,
    windowsHide: true,
  } as const
}

export function shouldNotifyScheduledRun(task: CronTask, run: TaskRun): boolean {
  if (task.notificationPolicy === 'none') return false
  if (task.notificationPolicy === 'failed') return run.status === 'failed' || run.status === 'timeout'
  if (task.notificationPolicy === 'important') return run.status !== 'completed' || run.notificationDecision !== 'silent'
  return true
}

// ─── Output extraction ────────────────────────────────────────────────────────

/**
 * Extract meaningful assistant text from raw CLI stream-json (NDJSON) output.
 *
 * The raw stdout contains system/init messages, tool_use blocks, tool_result
 * echoes, and thinking blocks — all of which are noise to the end user. The
 * actual AI answer (assistant text blocks + final result) is what matters.
 *
 * By extracting server-side we avoid the 10K naive truncation problem where
 * the useful content sits well past the first 10K characters.
 */
export function extractAssistantText(raw: string): string {
  if (!raw) return ''
  const lines = raw.split('\n')
  const parts: string[] = []

  for (const line of lines) {
    if (!line.trim()) continue
    let parsed: any
    try {
      parsed = JSON.parse(line)
    } catch {
      continue // skip non-JSON lines and truncated lines
    }

    const type = parsed?.type

    if (type === 'assistant') {
      const content = parsed?.message?.content
      if (!Array.isArray(content)) continue
      for (const block of content) {
        if (block.type === 'text' && block.text?.trim()) {
          parts.push(block.text.trim())
        }
        // Skip tool_use, thinking blocks
      }
    }

    if (type === 'result') {
      const result = parsed?.result
      if (typeof result === 'string' && result.trim()) {
        const text = result.trim()
        if (text !== parts.at(-1) && text !== parts.join('\n\n')) {
          parts.push(text)
        }
      } else if (result?.message?.trim()) {
        const text = result.message.trim()
        if (text !== parts.at(-1) && text !== parts.join('\n\n')) {
          parts.push(text)
        }
      }
    }
  }

  return parts.join('\n\n')
}

// ─── Cron expression matching ──────────────────────────────────────────────────

/**
 * Check whether a single cron field matches a given numeric value.
 *
 * Supported syntax per field:
 *   *          — any value
 *   5          — exact match
 *   1,3,5      — list
 *   1-5        — inclusive range
 *   *​/2        — step from 0
 *   1-10/3     — step within a range
 */
export function fieldMatches(field: string, value: number): boolean {
  if (field === '*') return true

  // Comma-separated list — each element can be a range or step
  const parts = field.split(',')
  return parts.some((part) => singleFieldMatches(part.trim(), value))
}

function singleFieldMatches(part: string, value: number): boolean {
  // Step: */n or range/n
  if (part.includes('/')) {
    const [rangePart, stepStr] = part.split('/')
    const step = parseInt(stepStr, 10)
    if (isNaN(step) || step <= 0) return false

    if (rangePart === '*') {
      return value % step === 0
    }
    // range/step  e.g. 1-10/3
    if (rangePart.includes('-')) {
      const [startStr, endStr] = rangePart.split('-')
      const start = parseInt(startStr, 10)
      const end = parseInt(endStr, 10)
      if (value < start || value > end) return false
      return (value - start) % step === 0
    }
    // single/step  e.g. 5/2  — treat as start with step
    const start = parseInt(rangePart, 10)
    if (value < start) return false
    return (value - start) % step === 0
  }

  // Range: a-b
  if (part.includes('-')) {
    const [startStr, endStr] = part.split('-')
    const start = parseInt(startStr, 10)
    const end = parseInt(endStr, 10)
    return value >= start && value <= end
  }

  // Exact number
  return parseInt(part, 10) === value
}

/**
 * Check whether a standard 5-field cron expression matches the given date.
 * Fields: minute hour day-of-month month day-of-week
 */
export function cronMatches(cronExpr: string, date: Date): boolean {
  const fields = cronExpr.trim().split(/\s+/)
  if (fields.length !== 5) return false

  const [minute, hour, dayOfMonth, month, dayOfWeek] = fields
  return (
    fieldMatches(minute, date.getMinutes()) &&
    fieldMatches(hour, date.getHours()) &&
    fieldMatches(dayOfMonth, date.getDate()) &&
    fieldMatches(month, date.getMonth() + 1) &&
    fieldMatches(dayOfWeek, date.getDay())
  )
}

// ─── Log file I/O ──────────────────────────────────────────────────────────────

type RunsFile = { runs: TaskRun[] }
type RunsFilePageSource = { data: RunsFile; cursorRevision: string }
type RunsFileMutationTarget = {
  sourcePath: string
  projectionTarget: ScheduledRunReadModelTarget
}

// Two tasks can finish in the same second. Serialize the whole read/modify/write
// cycle per log file so neither completion can replace the other's record.
const runLogMutationQueues = new Map<string, Promise<void>>()

function mutateRunsFile(
  target: RunsFileMutationTarget,
  mutation: (data: RunsFile) => void,
): Promise<void> {
  const previous = runLogMutationQueues.get(target.sourcePath) ?? Promise.resolve()
  const result = previous.then(async () => {
    const data = await readRunsFile(target.sourcePath)
    mutation(data)
    trimRuns(data)
    await writeRunsFile(data, target)
  })
  const settled = result.catch(() => {})
  runLogMutationQueues.set(target.sourcePath, settled)
  void settled.then(() => {
    if (runLogMutationQueues.get(target.sourcePath) === settled) {
      runLogMutationQueues.delete(target.sourcePath)
    }
  })
  return result
}

function getLogFilePath(): string {
  const configDir =
    process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude')
  return path.join(configDir, 'scheduled_tasks_log.json')
}

function captureRunsFileMutationTarget(): RunsFileMutationTarget {
  const sourcePath = getLogFilePath()
  return {
    sourcePath,
    projectionTarget: captureScheduledRunReadModelTarget(sourcePath),
  }
}

/**
 * Same tolerance as the task file (CronService.readTasksFile): a BOM is stripped and
 * a blank file — empty, whitespace or NUL padding — means no runs. Content that has
 * data but will not parse still throws, so a later write cannot replace it unseen.
 */
function parseRunsFile(raw: string): RunsFile {
  if (isBlankFileContent(raw)) return { runs: [] }
  const parsed = JSON.parse(stripBOM(raw)) as RunsFile
  return Array.isArray(parsed.runs) ? parsed : { runs: [] }
}

async function readRunsFile(filePath = getLogFilePath()): Promise<RunsFile> {
  try {
    const raw = await fs.readFile(filePath, 'utf-8')
    return parseRunsFile(raw)
  } catch (err: unknown) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
      return { runs: [] }
    }
    throw err
  }
}

async function readRunsFilePageSource(
  filePath = getLogFilePath(),
): Promise<RunsFilePageSource> {
  try {
    const raw = await fs.readFile(filePath, 'utf-8')
    return {
      data: parseRunsFile(raw),
      cursorRevision: `file:${crypto.createHash('sha256').update(raw).digest('base64url')}`,
    }
  } catch (err: unknown) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
      return { data: { runs: [] }, cursorRevision: 'file:missing' }
    }
    throw err
  }
}

async function writeRunsFile(
  data: RunsFile,
  target = captureRunsFileMutationTarget(),
): Promise<void> {
  const filePath = target.sourcePath
  const dir = path.dirname(filePath)
  await fs.mkdir(dir, { recursive: true })

  const tmpFile = `${filePath}.tmp.${process.pid}.${crypto.randomBytes(6).toString('hex')}`
  const serialized = JSON.stringify(data, null, 2) + '\n'
  try {
    await fs.writeFile(tmpFile, serialized, 'utf-8')
    await fs.rename(tmpFile, filePath)
  } catch (err) {
    await fs.unlink(tmpFile).catch(() => {})
    throw err
  }

  // The file is canonical. A derived-index failure must never turn a
  // successful task-history write into a failed business operation.
  if (resolveLocalIndexMode().mode === 'off') {
    deactivateScheduledRunReadModel(filePath)
  } else {
    void projectScheduledRunsAfterCanonicalWrite(
      filePath,
      serialized,
      data.runs,
      target.projectionTarget,
    ).catch(() => {})
  }
}

type ScheduledRunPageOptions = {
  taskId?: string
  limit?: number
  cursor?: string
  summaryOnly?: boolean
  nonterminalOnly?: boolean
  completedAfterMs?: number
}

type ScheduledRunPageResult = {
  runs: Array<TaskRun | ScheduledRunSummary>
  nextCursor?: string
  revision?: number
  revisionToken?: string
  reset?: boolean
}

function scheduledRunShadowDigest(value: unknown): string {
  return crypto.createHash('sha256').update(JSON.stringify(value)).digest('hex')
}

async function recordScheduledRunShadowComparison(
  operation: string,
  canonical: unknown[],
  projected: unknown[] | null,
): Promise<void> {
  const matched = projected !== null && JSON.stringify(canonical) === JSON.stringify(projected)
  if (matched) return
  await diagnosticsService.recordEvent({
    type: 'local_index_scheduled_run_shadow_comparison',
    severity: 'warn',
    summary: 'Scheduled-run index shadow comparison differed',
    details: {
      operation,
      fileCount: canonical.length,
      indexedCount: projected?.length ?? 0,
      fileHash: scheduledRunShadowDigest(canonical),
      indexedHash: scheduledRunShadowDigest(projected),
    },
  })
}

async function compareScheduledRunPageInShadow(
  sourcePath: string,
  source: RunsFilePageSource,
  options: ScheduledRunPageOptions,
  operation: string,
): Promise<void> {
  const comparisonOptions: ScheduledRunPageOptions = {
    ...(options.taskId ? { taskId: options.taskId } : {}),
    ...(options.nonterminalOnly ? { nonterminalOnly: true } : {}),
    ...(options.completedAfterMs === undefined
      ? {}
      : { completedAfterMs: options.completedAfterMs }),
    limit: 2_147_483_647,
    summaryOnly: true,
  }
  const canonical = paginateScheduledRunRecords(
    source.data.runs,
    comparisonOptions,
    source.cursorRevision,
  ).runs
  const projected = await readScheduledRunPage(sourcePath, comparisonOptions)
  await recordScheduledRunShadowComparison(
    operation,
    canonical,
    projected?.runs ?? null,
  )
}

/** Append a run to the log and trim to keep at most MAX_RUNS_PER_TASK per task. */
async function appendRun(
  run: TaskRun,
  target = captureRunsFileMutationTarget(),
): Promise<void> {
  await mutateRunsFile(target, data => { data.runs.push(run) })
}

/** Update an existing run in the log (matched by run.id). */
async function updateRun(
  run: TaskRun,
  target = captureRunsFileMutationTarget(),
): Promise<void> {
  await mutateRunsFile(target, data => {
    const idx = data.runs.findIndex((r) => r.id === run.id)
    if (idx !== -1) data.runs[idx] = run
    else data.runs.push(run)
  })
}

const MAX_RUNS_PER_TASK = 100

/** Keep only the latest MAX_RUNS_PER_TASK entries per task. */
function trimRuns(data: RunsFile): void {
  const countByTask = new Map<string, number>()
  // Count from the end (newest first) and mark for removal
  const keep = new Array<boolean>(data.runs.length).fill(false)
  for (let i = data.runs.length - 1; i >= 0; i--) {
    const taskId = data.runs[i].taskId
    const count = countByTask.get(taskId) || 0
    if (count < MAX_RUNS_PER_TASK) {
      keep[i] = true
      countByTask.set(taskId, count + 1)
    }
  }
  data.runs = data.runs.filter((_, i) => keep[i])
}

// ─── Scheduler ─────────────────────────────────────────────────────────────────

const DEFAULT_TASK_TIMEOUT_MS = 10 * 60 * 1000 // 10 minutes

export function resolveCronTaskTimeoutMs(
  env: { CC_HAHA_TASK_TIMEOUT_MS?: string } = process.env,
): number {
  const raw = env.CC_HAHA_TASK_TIMEOUT_MS?.trim()
  if (!raw) return DEFAULT_TASK_TIMEOUT_MS

  const timeoutMs = Number(raw)
  return Number.isInteger(timeoutMs) && timeoutMs > 0
    ? timeoutMs
    : DEFAULT_TASK_TIMEOUT_MS
}

type CronCliResolutionOptions = {
  cliPath?: string | null
  execPath?: string
  appRoot?: string
  cwd?: string
  moduleDir?: string
  env?: NodeJS.ProcessEnv
}

function isSourceProjectRoot(root: string): boolean {
  return (
    existsSync(path.join(root, 'preload.ts')) &&
    existsSync(path.join(root, 'src', 'entrypoints', 'cli.tsx'))
  )
}

function findSourceProjectRoot(startDir: string): string | null {
  let current = path.resolve(startDir)

  while (true) {
    if (isSourceProjectRoot(current)) {
      return current
    }

    const parent = path.dirname(current)
    if (parent === current) {
      return null
    }
    current = parent
  }
}

export function resolveCronProjectRoot(
  options: CronCliResolutionOptions = {},
): string {
  const env = options.env ?? process.env
  const explicitRoot = env.CC_HAHA_ROOT?.trim()
  if (explicitRoot && isSourceProjectRoot(path.resolve(explicitRoot))) {
    return path.resolve(explicitRoot)
  }

  const cwdRoot = findSourceProjectRoot(options.cwd ?? process.cwd())
  if (cwdRoot) {
    return cwdRoot
  }

  const moduleRoot = findSourceProjectRoot(options.moduleDir ?? import.meta.dir)
  if (moduleRoot) {
    return moduleRoot
  }

  return path.resolve(options.moduleDir ?? import.meta.dir, '../../..')
}

export function buildCronCliArgs(
  baseArgs: string[],
  options: CronCliResolutionOptions = {},
): string[] {
  const launcher = resolveClaudeCliLauncher({
    cliPath: options.cliPath ?? process.env.CLAUDE_CLI_PATH,
    execPath: options.execPath ?? process.execPath,
  })

  if (launcher) {
    return buildClaudeCliArgs(
      launcher,
      baseArgs,
      options.appRoot ?? process.env.CLAUDE_APP_ROOT,
    )
  }

  const projectRoot = resolveCronProjectRoot(options)
  return [
    'bun',
    '--feature=TRANSCRIPT_CLASSIFIER',
    '--feature=POWERSHELL_AUTO_MODE',
    '--preload',
    path.join(projectRoot, 'preload.ts'),
    path.join(projectRoot, 'src', 'entrypoints', 'cli.tsx'),
    ...baseArgs,
  ]
}

// Reserve a target before asynchronous admission/claim work. Separate scheduler
// instances in the same host must not claim competing tasks for one conversation.
const sessionTaskTargets = new Set<string>()

// Only startup preparation enters the bounded directory pool. Release before
// waiting for CLI/model output, including across scheduler instances in one host.
let taskPreparationQueue = Promise.resolve()

async function acquireTaskPreparation(): Promise<() => void> {
  const previous = taskPreparationQueue
  let release!: () => void
  taskPreparationQueue = new Promise<void>(resolve => { release = resolve })
  await previous
  return release
}

export type ScheduledSessionTaskSkipCode =
  | ScheduledSessionTaskStartRefusalReason
  | 'task_already_running'
  | 'executor_unavailable'
  | 'target_task_active'
  | 'migration_active'
  | 'cancelled'
  | 'task_deleted'
  | 'task_disabled'
  | 'task_changed'
  | 'occurrence_claimed'

type SessionTaskExecutionOutcome =
  | { status: 'executed'; run: TaskRun }
  | { status: 'skipped'; code: ScheduledSessionTaskSkipCode; message: string }

function toSessionTaskRefusalError(code: ScheduledSessionTaskSkipCode, message: string): ApiError {
  if (code === 'task_deleted') return new ApiError(404, message, 'SCHEDULED_TASK_NOT_FOUND')
  if (code === 'migration_active') return new ApiError(503, message, 'MIGRATION_IN_PROGRESS')
  if (code === 'executor_unavailable') return new ApiError(503, message, 'SCHEDULED_TASK_EXECUTOR_UNAVAILABLE')
  return new ApiError(409, message, `SCHEDULED_TASK_${code.toUpperCase()}`)
}

export class CronScheduler {
  private intervalId: Timer | null = null
  private sessionTasks = new Map<string, AbortController>()
  private sessionTaskPromises = new Set<Promise<SessionTaskExecutionOutcome>>()
  private standaloneTaskPromises = new Map<string, Promise<TaskRun>>()
  private stopGeneration = 0
  private runningTasks = new Map<
    string,
    { proc: ReturnType<typeof Bun.spawn>; startedAt: number; runId: string; resultReceived?: boolean; resultSucceeded?: boolean; migrationInterrupted?: boolean }
  >()
  /** Track which minute each task last fired (prevents same-process duplicate within a minute). */
  private lastFiredMinuteKey = new Map<string, string>()
  private cronService: CronService
  private sessionService: SessionService
  private providerService = new ProviderService()

  constructor(cronService?: CronService) {
    this.cronService = cronService || new CronService()
    this.sessionService = new SessionService()
  }

  /** Return a string key representing the calendar minute of `date`. */
  private static minuteKey(date: Date): string {
    return `${date.getFullYear()}-${date.getMonth() + 1}-${date.getDate()}-${date.getHours()}-${date.getMinutes()}`
  }

  /** Start the scheduler (called on server boot). */
  start(): void {
    if (migrationMaintenance.isActive) return
    if (this.intervalId) return // already running
    console.log('[CronScheduler] Starting — checking every 60 s')
    // Clean up stale "running" entries left by previously crashed processes
    migrationMaintenance.track(this.cleanupStaleRuns()).catch((err) =>
      console.error('[CronScheduler] Error cleaning up stale runs:', err),
    )
    migrationMaintenance.track(this.recoverSessionTaskReceipts()).catch(error => console.error('[CronScheduler] Cannot recover scheduled receipts:', error))
    this.intervalId = setInterval(() => this.tick(), 60_000)
    // Immediate first check
    this.tick()
  }

  /** Stop the scheduler and kill any running task processes. */
  stop(): void {
    this.stopGeneration++
    const wasRunning = this.intervalId !== null || this.hasActiveWork()
    if (!wasRunning) return

    if (this.intervalId) {
      clearInterval(this.intervalId)
      this.intervalId = null
    }
    for (const controller of this.sessionTasks.values()) controller.abort(new Error('Scheduler stopped'))
    for (const [taskId, entry] of this.runningTasks) {
      try {
        entry.proc.kill()
      } catch {
        // process may have already exited
      }
      this.runningTasks.delete(taskId)
    }
    console.log('[CronScheduler] Stopped')
  }

  /** One tick of the scheduler — evaluate all tasks against the current time. */
  async tick(now = new Date()): Promise<void> {
    if (migrationMaintenance.isActive) return
    const generation = this.stopGeneration
    try {
      const tasks = await this.cronService.listTasks()
      const currentKey = CronScheduler.minuteKey(now)

      for (const task of tasks) {
        if (migrationMaintenance.isActive || generation !== this.stopGeneration) return
        // Skip disabled tasks
        if (task.enabled === false) continue

        if (task.execution) {
          if (task.schedule?.kind === 'once' && task.lastFiredAt && Date.parse(task.lastFiredAt) >= (task.scheduleAnchorAt ?? task.createdAt)) continue
          const due = task.schedule
            ? nextScheduledTime(task.schedule, Math.max(task.scheduleAnchorAt ?? task.createdAt, task.lastFiredAt ? Date.parse(task.lastFiredAt) : 0))
            : cronMatches(task.cron, now) ? Math.floor(now.getTime() / 60_000) * 60_000 : null
          if (due !== null && due <= now.getTime() && !this.sessionTasks.has(task.id)) {
            void this.launchSessionTask(task, new Date(due).toISOString()).catch(error => console.error('[CronScheduler] Session task failed:', error))
          }
          continue
        }

        // Skip if already running (in-memory guard — same process)
        if (this.runningTasks.has(task.id) || this.standaloneTaskPromises.has(task.id)) continue

        // Skip if this process already fired the task in the current minute
        if (this.lastFiredMinuteKey.get(task.id) === currentKey) continue

        // Skip if ANY process already fired the task in the current minute
        // (cross-process guard via file-persisted lastFiredAt)
        if (task.lastFiredAt) {
          const lastFiredKey = CronScheduler.minuteKey(new Date(task.lastFiredAt))
          if (lastFiredKey === currentKey) continue
        }

        const scheduledDue = task.schedule ? nextScheduledTime(task.schedule, Math.max(task.scheduleAnchorAt ?? task.createdAt, task.lastFiredAt ? Date.parse(task.lastFiredAt) : 0)) : null
        if (task.schedule ? scheduledDue !== null && scheduledDue <= now.getTime() : cronMatches(task.cron, now)) {
          // Record the minute key BEFORE firing to prevent double-fire
          this.lastFiredMinuteKey.set(task.id, currentKey)
          // Fire and forget — don't await; we want all matching tasks to start
          this.executeTask(task).catch((err) => {
            console.error(
              `[CronScheduler] Unhandled error executing task ${task.id}:`,
              err,
            )
          })
        }
      }
    } catch (err) {
      console.error('[CronScheduler] Error during tick:', err)
    }
  }

  /**
   * Execute a single task by spawning a CLI subprocess.
   * @param task The task to execute
   * @param options.createSession When true, creates a Session for rich output viewing (used for manual "Run Now")
   */
  executeTask(task: CronTask, options?: { createSession?: boolean }): Promise<TaskRun> {
    if (migrationMaintenance.isActive) return Promise.reject(new ApiError(503, 'Data migration is in progress', 'MIGRATION_IN_PROGRESS'))
    if (task.execution) return migrationMaintenance.track(this.launchSessionTask(task, new Date().toISOString(), true).then(outcome => {
      if (outcome.status === 'skipped') {
        console.warn(`[CronScheduler] Refused manual run for task ${task.id} (${outcome.code}): ${outcome.message}`)
        throw toSessionTaskRefusalError(outcome.code, outcome.message)
      }
      return outcome.run
    }))
    const existing = this.standaloneTaskPromises.get(task.id)
    if (existing) return existing
    powerActivityClock.changed()
    const promise = migrationMaintenance.track(this.executeTaskOnce(task, this.stopGeneration, options))
    this.standaloneTaskPromises.set(task.id, promise)
    void promise.finally(() => {
      this.standaloneTaskPromises.delete(task.id)
      powerActivityClock.changed()
    }).catch(() => {})
    return promise
  }

  /** Includes admission, session creation and durable completion bookkeeping. */
  hasActiveWork(): boolean {
    return this.sessionTasks.size > 0 || this.sessionTaskPromises.size > 0
      || this.runningTasks.size > 0 || this.standaloneTaskPromises.size > 0
  }

  getProcessIds(): number[] {
    return [...this.runningTasks.values()].map(entry => entry.proc.pid).filter(pid => pid > 0)
  }

  async stopAndWait(): Promise<void> {
    this.stopGeneration++
    for (const controller of this.sessionTasks.values()) controller.abort(new Error('Data migration is in progress'))
    await Promise.allSettled([...this.sessionTaskPromises])
    const entries = [...this.runningTasks.values()]
    for (const entry of entries) {
      if (!entry.resultReceived) entry.migrationInterrupted = true
    }
    const processes = entries.map(entry => entry.proc)
    if (this.intervalId) clearInterval(this.intervalId)
    this.intervalId = null
    for (const proc of processes) {
      try {
        proc.stdin.write(JSON.stringify({ type: 'control_request', request_id: crypto.randomUUID(), request: { subtype: 'end_session', reason: 'data_migration' } }) + '\n')
        proc.stdin.end()
      } catch {
        // A completed run may already have closed stdin; exit still must be confirmed.
      }
    }
    for (const proc of processes) {
      const exited = await waitForMigrationExit(proc.exited)
      if (!exited) throw new Error('Scheduled task process did not exit')
    }
    await Promise.allSettled([...this.standaloneTaskPromises.values()])
  }

  private launchSessionTask(task: CronTask, scheduledFor: string, manual = false): Promise<SessionTaskExecutionOutcome> {
    powerActivityClock.changed()
    const promise = migrationMaintenance.track(this.executeSessionTask(task, scheduledFor, manual))
    this.sessionTaskPromises.add(promise)
    void promise.then(outcome => {
      if (outcome.status === 'executed' && outcome.run.status === 'completed') powerActivityClock.completed(true)
    }).finally(() => {
      this.sessionTaskPromises.delete(promise)
      powerActivityClock.changed()
    }).catch(() => {})
    return promise
  }

  private async executeSessionTask(task: CronTask, scheduledFor: string, manual = false): Promise<SessionTaskExecutionOutcome> {
    if (this.sessionTasks.has(task.id)) {
      return { status: 'skipped', code: 'task_already_running', message: 'Scheduled task is already running' }
    }
    const executor = getScheduledSessionTaskExecutor()
    if (!executor) {
      return { status: 'skipped', code: 'executor_unavailable', message: 'Scheduled session task executor is unavailable' }
    }
    const directory = scheduledTaskReceiptsDir()
    const targetKey = task.execution?.kind === 'session' ? `${directory}\0${task.execution.targetSessionId}` : undefined
    if (targetKey && sessionTaskTargets.has(targetKey)) {
      return { status: 'skipped', code: 'target_task_active', message: 'Another scheduled task is already running in the target session' }
    }
    if (targetKey) sessionTaskTargets.add(targetKey)
    const controller = new AbortController()
    this.sessionTasks.set(task.id, controller)
    const logTarget = captureRunsFileMutationTarget()
    let releasePreparation: (() => void) | undefined
    try {
      if (task.execution?.kind === 'new-session') {
        releasePreparation = await acquireTaskPreparation()
        if (migrationMaintenance.isActive) {
          return { status: 'skipped', code: 'migration_active', message: 'Data migration is in progress' }
        }
        if (controller.signal.aborted) {
          return { status: 'skipped', code: 'cancelled', message: 'Scheduled task execution was cancelled' }
        }
      }
      let preflightError: string | undefined
      try {
        if (executor.checkStart) {
          const check = await executor.checkStart(task)
          if (!check.allowed) return { status: 'skipped', code: check.reason, message: check.message }
        } else if (!await executor.canStart(task)) {
          return { status: 'skipped', code: 'target_busy', message: 'Scheduled task target session is busy' }
        }
      } catch (error) { preflightError = String(error) }
      const current = await this.cronService.getTask(task.id)
      if (controller.signal.aborted) {
        return { status: 'skipped', code: 'cancelled', message: 'Scheduled task execution was cancelled' }
      }
      if (!current) {
        return { status: 'skipped', code: 'task_deleted', message: 'Scheduled task no longer exists' }
      }
      if (!manual && current.enabled === false) {
        return { status: 'skipped', code: 'task_disabled', message: 'Scheduled task is disabled' }
      }
      if ((current.revision ?? 1) !== (task.revision ?? 1)) {
        return { status: 'skipped', code: 'task_changed', message: 'Scheduled task changed before execution started' }
      }
      const occurrenceId = manual ? `manual:${task.id}:${crypto.randomUUID()}` : `${task.id}:${task.revision ?? 1}:${scheduledFor}`
      const runId = crypto.createHash('sha256').update(occurrenceId).digest('hex').slice(0, 24)
      const startedAt = new Date().toISOString()
      const receipt: ScheduledTaskReceipt = { version: 1, occurrenceId, taskId: task.id, taskRevision: task.revision ?? 1, runId, scheduledFor, claimedAt: startedAt, ownerPid: process.pid, state: 'claimed' }
      if (!await claimScheduledTaskReceipt(receipt, directory)) {
        return { status: 'skipped', code: 'occurrence_claimed', message: 'This scheduled task occurrence was already claimed' }
      }
      const run: TaskRun = {
        id: runId, taskId: task.id, taskName: task.name || task.prompt.slice(0, 60), prompt: task.prompt,
        startedAt, scheduledFor, occurrenceId, status: 'running', notificationPolicy: task.notificationPolicy,
        ...(task.execution?.kind === 'session' ? { sessionId: task.execution.targetSessionId } : {}),
      }
      await appendRun(run, logTarget)
      await this.cronService.updateLastFired(task.id, startedAt, { expectedRevision: task.revision ?? 1 })
      const timeout = setTimeout(() => controller.abort(new Error('Scheduled task timed out')), resolveCronTaskTimeoutMs())
      let completed: TaskRun
      try {
        if (preflightError) throw new Error(preflightError)
        controller.signal.throwIfAborted()
        migrationMaintenance.assertAvailable()
        const latest = await this.cronService.getTask(task.id)
        if (!latest || (!manual && latest.enabled === false) || (latest.revision ?? 1) !== (task.revision ?? 1)) throw new Error('Task changed before delivery')
        const result = await executor.execute({ task, runId, occurrenceId, scheduledFor, signal: controller.signal, onSessionResolved: async sessionId => {
          releasePreparation?.()
          run.sessionId = sessionId
          await updateRun(run, logTarget)
        }, canSend: async () => {
          const fresh = await this.cronService.getTask(task.id)
          return !controller.signal.aborted && !migrationMaintenance.isActive && !!fresh && (manual || fresh.enabled !== false) && (fresh.revision ?? 1) === (task.revision ?? 1)
        } })
        completed = { ...run, ...result, completedAt: new Date().toISOString(), durationMs: Date.now() - Date.parse(startedAt) }
      } catch (error) {
        completed = { ...run, status: 'failed', error: error instanceof Error ? error.message : String(error), completedAt: new Date().toISOString(), durationMs: Date.now() - Date.parse(startedAt) }
      } finally { clearTimeout(timeout) }
      // Receipt first: a crash before the history write is repaired without resending a turn.
      await finishScheduledTaskReceipt(receipt, completed, directory)
      await updateRun(completed, logTarget)
      if (task.notification?.enabled && task.notification.channels.length > 0 && shouldNotifyScheduledRun(task, completed)) {
        void sendTaskNotification(completed, task.notification).catch(error => console.error('[CronScheduler] Notification error:', error))
      }
      if (task.schedule?.kind === 'once' || !task.recurring) {
        const latest = await this.cronService.getTask(task.id)
        const sameSchedule = latest && JSON.stringify(latest.schedule) === JSON.stringify(task.schedule) && latest.scheduleAnchorAt === task.scheduleAnchorAt
        if (sameSchedule && latest.enabled !== false) await this.cronService.updateTask(task.id, { enabled: false, completedAt: completed.completedAt }, { expectedRevision: latest.revision ?? 1 }).catch(() => {})
      }
      await finishScheduledTaskReceipt(receipt, completed, directory, true)
      await pruneScheduledTaskReceipts(task.id, directory).catch(error => console.error('[CronScheduler] Receipt retention failed:', error))
      return { status: 'executed', run: completed }
    } finally {
      releasePreparation?.()
      this.sessionTasks.delete(task.id)
      if (targetKey) sessionTaskTargets.delete(targetKey)
    }
  }

  private async recoverSessionTaskReceipts(): Promise<void> {
    const directory = scheduledTaskReceiptsDir()
    const target = captureRunsFileMutationTarget()
    for (const receipt of await readScheduledTaskReceipts(directory)) {
      if (receipt.state === 'finished' && receipt.historyWritten) continue
      if (receipt.state === 'claimed' && isReceiptOwnerAlive(receipt.ownerPid)) continue
      const existing = await this.getRunDetail(receipt.runId)
      const task = await this.cronService.getTask(receipt.taskId)
      const run: TaskRun = receipt.run ?? (existing && existing.status !== 'running' ? existing : undefined) ?? {
        id: receipt.runId, taskId: receipt.taskId, taskName: task?.name ?? existing?.taskName ?? receipt.taskId,
        prompt: task?.prompt ?? existing?.prompt ?? '', startedAt: receipt.claimedAt, completedAt: new Date().toISOString(),
        scheduledFor: receipt.scheduledFor, occurrenceId: receipt.occurrenceId, status: 'failed',
        error: 'Execution was interrupted. Delivery may have occurred; automatic replay was suppressed.',
        ...(existing?.sessionId ? { sessionId: existing.sessionId } : task?.execution?.kind === 'session' ? { sessionId: task.execution.targetSessionId } : {}),
      }
      if (receipt.state !== 'finished') await finishScheduledTaskReceipt(receipt, run, directory)
      // Upsert under the log mutation queue: concurrent recovery must not append duplicates.
      await updateRun(run, target)
      // A process can die after exclusive claim but before appendRun/updateLastFired.
      // Advance only the claimed task revision, otherwise its next tick gets stuck
      // on the receipt forever (or an old receipt overwrites a newly edited schedule).
      const recoveryAnchor = new Date(Math.max(Date.parse(receipt.claimedAt), Date.parse(receipt.scheduledFor))).toISOString()
      await this.cronService.updateLastFired(receipt.taskId, recoveryAnchor, { expectedRevision: receipt.taskRevision })
      if (task && (task.schedule?.kind === 'once' || !task.recurring)) {
        await this.cronService.updateTask(task.id, { enabled: false, completedAt: run.completedAt }, { expectedRevision: receipt.taskRevision }).catch(() => {})
      }
      await finishScheduledTaskReceipt(receipt, run, directory, true)
    }
  }

  private assertTaskPreparationAvailable(generation: number): void {
    migrationMaintenance.assertAvailable()
    if (generation !== this.stopGeneration) throw new Error('Scheduler stopped')
  }

  private async executeTaskOnce(task: CronTask, generation: number, options?: { createSession?: boolean }): Promise<TaskRun> {
    const runLogTarget = captureRunsFileMutationTarget()

    // Prevent concurrent executions of the same task
    const existing = this.runningTasks.get(task.id)
    if (existing) {
      console.log(
        `[CronScheduler] Task ${task.id} is already running (runId=${existing.runId}), skipping`,
      )
      return {
        id: existing.runId,
        taskId: task.id,
        taskName: task.name || task.prompt.slice(0, 60),
        startedAt: new Date(existing.startedAt).toISOString(),
        status: 'running',
        prompt: task.prompt,
      }
    }

    const runId = crypto.randomBytes(6).toString('hex')
    const startedAt = new Date().toISOString()
    let workDir = task.folderPath || os.homedir()
    let additionalDirectories: string[] = []
    let directoryError: string | undefined
    let sessionId: string | undefined
    const releasePreparation = await acquireTaskPreparation()
    try {
      this.assertTaskPreparationAvailable(generation)
      try {
        try {
          workDir = (await readProjectDirectory({ kind: 'identity', path: path.resolve(workDir) })).directory
        } catch (error) {
          // Only a proven missing/non-directory legacy task target falls back.
          // A stalled or inaccessible target must never silently execute in HOME.
          if (!task.folderPath || !(error instanceof ProjectDirectoryIoError) ||
            (error.reason !== 'missing' && error.reason !== 'not-directory')) throw error
          console.warn(`[cron] task ${task.id}: folderPath "${task.folderPath}" is not a valid directory, falling back to homedir`)
          workDir = (await readProjectDirectory({ kind: 'identity', path: os.homedir() })).directory
        }
        const project = await new DesktopUiPreferencesService().getProjectDirectories(workDir)
        additionalDirectories = await validateProjectAdditionalDirectories(workDir, project.additionalDirectories)
      } catch (error) {
        directoryError = error instanceof Error ? error.message : String(error)
      }

      this.assertTaskPreparationAvailable(generation)
      // Only create a session when explicitly requested (manual "Run Now"),
      // not for automatic cron runs — avoids flooding the sidebar.
      if (options?.createSession && !directoryError) {
        try {
          const result = await this.sessionService.createSession(
            workDir,
            undefined,
            'bypassPermissions',
          )
          sessionId = result.sessionId
          // Delete the placeholder JSONL file so the CLI can create it fresh
          // with actual content. Same pattern as conversationService.ts.
          await this.sessionService.deleteSessionFile(sessionId)
        } catch (error) {
          // Session creation repeats directory admission. Its scope validation
          // failures must not grant a CLI launch without a session instead.
          if (error instanceof ProjectDirectoryIoError || error instanceof ApiError) {
            directoryError = error.message
          }
          // Other optional history failures retain the legacy no-session path.
        }
      }
    } finally {
      releasePreparation()
    }
    this.assertTaskPreparationAvailable(generation)

    const run: TaskRun = {
      id: runId,
      taskId: task.id,
      taskName: task.name || task.prompt.slice(0, 60),
      startedAt,
      status: 'running',
      prompt: task.prompt,
      notificationPolicy: task.notificationPolicy,
      sessionId,
    }

    // Update lastFiredAt IMMEDIATELY so other scheduler processes see it
    // and skip this task in the current minute (cross-process dedup).
    await this.cronService.updateLastFired(task.id, startedAt)

    // Persist the "running" state
    await appendRun(run, runLogTarget)
    let childEnv: Record<string, string | undefined> = {}
    try {
      this.assertTaskPreparationAvailable(generation)
      if (!directoryError) childEnv = await this.buildTaskChildEnv(workDir, task)
      this.assertTaskPreparationAvailable(generation)
    } catch (error) {
      // Preparation may have been stopped while durable bookkeeping or child
      // environment resolution awaited I/O. Never leave an unlaunched run running.
      const failedRun: TaskRun = {
        ...run, status: 'failed', error: error instanceof Error ? error.message : String(error),
        completedAt: new Date().toISOString(), durationMs: Date.now() - Date.parse(startedAt),
      }
      await updateRun(failedRun, runLogTarget)
      return failedRun
    }
    if (directoryError) {
      const failedRun: TaskRun = {
        ...run, status: 'failed', error: directoryError,
        completedAt: new Date().toISOString(), durationMs: Date.now() - Date.parse(startedAt),
      }
      await updateRun(failedRun, runLogTarget)
      if (task.notification?.enabled && task.notification.channels.length > 0 && shouldNotifyScheduledRun(task, failedRun)) {
        migrationMaintenance.track(sendTaskNotification(failedRun, task.notification)).catch((err) => {
          console.error(`[CronScheduler] Notification error for task ${task.id}:`, err)
        })
      }
      if (!task.recurring) {
        await this.cronService.updateTask(task.id, { enabled: false }).catch(() => {
          // Task may have been deleted.
        })
      }
      return failedRun
    }

    const inputPayload = JSON.stringify({
      type: 'user',
      message: {
        role: 'user',
        content: [{ type: 'text', text: task.prompt }],
      },
      parent_tool_use_id: null,
      session_id: sessionId || '',
    }) + '\n'

    const cliArgs = buildCronCliArgs([
      '--print',
      '--verbose',
      '--input-format',
      'stream-json',
      '--output-format',
      'stream-json',
      ...(sessionId ? ['--session-id', sessionId] : []),
      ...additionalDirectories.flatMap(directory => ['--add-dir', directory]),
      ...this.getRuntimeArgs(task),
    ])

    const taskTimeoutMs = resolveCronTaskTimeoutMs()
    const proc = Bun.spawn(
      cliArgs,
      buildCronTaskSpawnOptions(workDir, childEnv),
    )

    const runningEntry = { proc, startedAt: Date.now(), runId, resultReceived: false, resultSucceeded: false, migrationInterrupted: false }
    this.runningTasks.set(task.id, runningEntry)

    // Keep the control stream open until the terminal result so migration can
    // request a graceful stop even while this scheduled turn is running.
    try {
      proc.stdin.write(inputPayload)
    } catch {
      // If writing fails, the process may have already exited
    }

    // Set up a timeout
    const timeoutId = setTimeout(() => {
      if (this.runningTasks.has(task.id)) {
        try {
          proc.kill()
        } catch {
          // ignore
        }
      }
    }, taskTimeoutMs)

    try {
      // Collect stdout
      const stdoutChunks: string[] = []
      let pendingLine = ''
      if (proc.stdout) {
        const reader = proc.stdout.getReader()
        const decoder = new TextDecoder()
        try {
          while (true) {
            const { done, value } = await reader.read()
            if (done) break
            const chunk = decoder.decode(value, { stream: true })
            stdoutChunks.push(chunk)
            pendingLine += chunk
            const lines = pendingLine.split('\n')
            pendingLine = lines.pop() ?? ''
            for (const line of lines) {
              try {
                const message = JSON.parse(line)
                if (message.type === 'result' && !message.parent_tool_use_id) {
                  runningEntry.resultReceived = true
                  runningEntry.resultSucceeded = message.is_error === false && (!message.subtype || message.subtype === 'success')
                  proc.stdin.end()
                }
              } catch {
                // Non-JSON diagnostic output does not affect the run.
              }
            }
          }
        } catch {
          // stream may be interrupted on kill
        }
      }

      // Wait for exit
      const exitCode = await proc.exited

      clearTimeout(timeoutId)
      this.runningTasks.delete(task.id)

      const completedAt = new Date().toISOString()
      const rawOutput = stdoutChunks.join('')
      const durationMs =
        new Date(completedAt).getTime() - new Date(startedAt).getTime()

      // Determine if this was a timeout
      const wasTimeout = durationMs >= taskTimeoutMs

      // Extract only meaningful AI text responses from raw NDJSON output.
      // The raw stream contains system/init messages, tool_use blocks, and
      // tool_result echoes that consume thousands of chars before any actual
      // AI answer appears. A naive .slice(0, 10_000) would lose the answer.
      const output = extractAssistantText(rawOutput)

      const completedRun: TaskRun = {
        ...run,
        completedAt,
        status: runningEntry.migrationInterrupted ? 'failed' : wasTimeout ? 'timeout' : exitCode === 0 ? 'completed' : 'failed',
        ...(runningEntry.migrationInterrupted ? { error: 'Interrupted for data migration' } : {}),
        output: output.slice(0, 50_000), // cap after extraction
        exitCode,
        durationMs,
      }

      // Collect stderr for error field
      if (exitCode !== 0 && proc.stderr) {
        try {
          const stderrText = await new Response(proc.stderr).text()
          completedRun.error = stderrText.slice(0, 5_000)
        } catch {
          // ignore
        }
      }

      await this.persistScheduledSessionPermission(sessionId, workDir, additionalDirectories)
      await updateRun(completedRun, runLogTarget)

      // Send IM notification if configured
      if (task.notification?.enabled && task.notification.channels.length > 0 && shouldNotifyScheduledRun(task, completedRun)) {
        migrationMaintenance.track(sendTaskNotification(completedRun, task.notification)).catch((err) => {
          console.error(`[CronScheduler] Notification error for task ${task.id}:`, err)
        })
      }

      // If non-recurring, disable after first run
      if (!task.recurring && !runningEntry.migrationInterrupted) {
        await this.cronService.updateTask(task.id, { enabled: false }).catch(() => {
          // Task may have been deleted
        })
      }

      if (completedRun.status === 'completed' && runningEntry.resultSucceeded) powerActivityClock.completed(true)

      return completedRun
    } catch (err) {
      clearTimeout(timeoutId)
      this.runningTasks.delete(task.id)

      const completedAt = new Date().toISOString()
      const failedRun: TaskRun = {
        ...run,
        completedAt,
        status: 'failed',
        error: (err as Error).message,
        durationMs:
          new Date(completedAt).getTime() - new Date(startedAt).getTime(),
      }

      await this.persistScheduledSessionPermission(sessionId, workDir, additionalDirectories)
      await updateRun(failedRun, runLogTarget)

      return failedRun
    }
  }

  private async persistScheduledSessionPermission(
    sessionId: string | undefined,
    workDir: string,
    additionalDirectories: string[],
  ): Promise<void> {
    if (!sessionId) return
    await this.sessionService.appendSessionMetadata(sessionId, {
      workDir,
      permissionMode: 'bypassPermissions',
      additionalDirectories,
    }).catch(() => {
      // The task result is still valid even if session metadata refresh fails.
    })
  }

  private getRuntimeArgs(task: CronTask): string[] {
    const model = task.model?.trim()
    return [
      ...(model ? ['--model', model] : []),
      '--dangerously-skip-permissions',
      '--permission-mode',
      'bypassPermissions',
    ]
  }

  private async buildTaskChildEnv(
    workDir: string,
    task: CronTask,
  ): Promise<Record<string, string | undefined>> {
    const cleanEnv = await getProcessEnvWithTerminalShellEnvironment()
    delete cleanEnv.CLAUDE_CODE_OAUTH_TOKEN
    delete cleanEnv.CLAUDE_CODE_ACCOUNT_UUID
    delete cleanEnv.CC_HAHA_AGENT_TEAMS_ENABLED

    if (this.shouldStripInheritedProviderEnv(task.providerId)) {
      for (const key of Object.keys(cleanEnv)) {
        if (isProviderManagedEnvVar(key)) {
          delete cleanEnv[key]
        }
      }
    }

    const explicitProviderEnv =
      typeof task.providerId === 'string'
        ? await this.providerService.getProviderRuntimeEnv(task.providerId)
        : null
    // The provider's own proxy override (direct / manual) wins over the global setting, the same
    // way an interactive session resolves it.
    const explicitProvider =
      typeof task.providerId === 'string'
        ? await this.providerService.getProvider(task.providerId).catch(() => null)
        : null
    if (explicitProviderEnv && task.model?.trim()) {
      explicitProviderEnv.ANTHROPIC_MODEL = task.model.trim()
    }
    const attributionHeaderEnv = attributionHeaderEnvForModel(
      task.model?.trim() ||
        explicitProviderEnv?.ANTHROPIC_MODEL ||
        cleanEnv.ANTHROPIC_MODEL,
    )
    const networkEnv = buildNetworkEnvironment(
      resolveProviderNetworkSettings(
        await loadNetworkSettings(),
        explicitProvider?.proxy,
      ),
      cleanEnv,
    )
    const agentTeamsEnabled = await new SettingsService().getAgentTeamsEnabled()

    return {
      ...cleanEnv,
      CLAUDE_CODE_ENABLE_TASKS: '1',
      CC_HAHA_AGENT_TEAMS_ENABLED: agentTeamsEnabled ? '1' : '0',
      CLAUDE_CODE_ENTRYPOINT: 'sdk-cli',
      CC_HAHA_TRANSCRIPT_ENTRYPOINT: 'claude-desktop',
      CALLER_DIR: workDir,
      PWD: workDir,
      CC_HAHA_SKIP_DOTENV: '1',
      ...(explicitProviderEnv
        ? {
            CLAUDE_CODE_PROVIDER_MANAGED_BY_HOST: '1',
            CLAUDE_CODE_ENTRYPOINT: 'sdk-cli',
          }
        : {}),
      ...(explicitProviderEnv ?? {}),
      ...(this.shouldMarkManagedOAuth(task.providerId)
        ? await this.buildOfficialOAuthEnv()
        : {}),
      ...networkEnv,
      ...attributionHeaderEnv,
    }
  }

  private getConfigDir(): string {
    return process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude')
  }

  private shouldStripInheritedProviderEnv(providerId?: string | null): boolean {
    if (providerId !== undefined) {
      return true
    }

    const ccHahaDir = path.join(this.getConfigDir(), 'cc-haha')
    if (existsSync(path.join(ccHahaDir, 'providers.json'))) {
      return true
    }

    try {
      const raw = readFileSync(path.join(ccHahaDir, 'settings.json'), 'utf-8')
      const parsed = JSON.parse(raw) as { env?: Record<string, string> }
      const env = parsed.env ?? {}
      return Object.entries(env).some(
        ([key, value]) =>
          isProviderManagedEnvVar(key) &&
          typeof value === 'string' &&
          value.trim().length > 0,
      )
    } catch {
      return false
    }
  }

  private shouldMarkManagedOAuth(providerId?: string | null): boolean {
    if (providerId === null) {
      return true
    }
    if (typeof providerId === 'string') {
      return false
    }

    try {
      const raw = readFileSync(
        path.join(this.getConfigDir(), 'cc-haha', 'settings.json'),
        'utf-8',
      )
      const parsed = JSON.parse(raw) as { env?: Record<string, string> }
      const env = parsed.env ?? {}
      const hasProviderEnv = [
        'ANTHROPIC_API_KEY',
        'ANTHROPIC_AUTH_TOKEN',
        'ANTHROPIC_BASE_URL',
      ].some(
        (key) =>
          typeof env[key] === 'string' && env[key]!.trim().length > 0,
      )
      return !hasProviderEnv
    } catch {
      return true
    }
  }

  private async buildOfficialOAuthEnv(): Promise<Record<string, string>> {
    const env: Record<string, string> = {
      CLAUDE_CODE_ENTRYPOINT: 'claude-desktop',
    }
    try {
      const { hahaOAuthService } = await import('./hahaOAuthService.js')
      const token = await hahaOAuthService.ensureFreshAccessToken()
      if (token) {
        env.CLAUDE_CODE_OAUTH_TOKEN = token
        const accountUuid = await hahaOAuthService.getAccountUuid(token)
        if (accountUuid) env.CLAUDE_CODE_ACCOUNT_UUID = accountUuid
      }
    } catch (err) {
      console.error(
        '[cronScheduler] ensureFreshAccessToken failed:',
        err instanceof Error ? err.message : err,
      )
    }
    return env
  }

  // ─── Cleanup ───────────────────────────────────────────────────────────────

  /**
   * Mark stale "running" entries as "failed" on startup.
   * These are leftover from previous process instances that crashed or were
   * killed before they could update the run log.
   */
  private async cleanupStaleRuns(): Promise<void> {
    const target = captureRunsFileMutationTarget()
    const data = await readRunsFile(target.sourcePath)
    let changed = false
    const now = Date.now()
    const taskTimeoutMs = resolveCronTaskTimeoutMs()

    for (const run of data.runs) {
      if (run.status !== 'running') continue
      const startedAt = new Date(run.startedAt).getTime()
      // If "running" for longer than the task timeout + 1-minute buffer,
      // the owning process is certainly dead.
      if (now - startedAt > taskTimeoutMs + 60_000) {
        run.status = 'failed'
        run.error = 'Process terminated before task could complete'
        run.completedAt = new Date().toISOString()
        run.durationMs = now - startedAt
        changed = true
        console.log(
          `[CronScheduler] Cleaned up stale run ${run.id} for task ${run.taskId}`,
        )
      }
    }

    if (changed) {
      await writeRunsFile(data, target)
    }
  }

  // ─── Query helpers ─────────────────────────────────────────────────────────

  /** Get execution history for a specific task. */
  async getTaskRuns(taskId: string): Promise<TaskRun[]> {
    const sourcePath = getLogFilePath()
    const mode = resolveLocalIndexMode().mode
    if (mode === 'off' || mode === 'shadow') {
      if (mode === 'off') deactivateScheduledRunReadModel(sourcePath)
      const source = await readRunsFilePageSource(sourcePath)
      const canonical = paginateScheduledRunRecords(
        source.data.runs,
        { taskId, limit: 2_147_483_647 },
        source.cursorRevision,
      ).runs as TaskRun[]
      if (mode === 'shadow') {
        await compareScheduledRunPageInShadow(
          sourcePath,
          source,
          { taskId },
          'getTaskRuns',
        )
      }
      return canonical
    }
    const projected = await readScheduledRunPage(sourcePath, {
      taskId,
      limit: 2_147_483_647,
    })
    if (projected) return projected.runs as TaskRun[]
    const data = await readRunsFile(sourcePath)
    return data.runs
      .filter((r) => r.taskId === taskId)
      .sort(
        (a, b) =>
          new Date(b.startedAt).getTime() - new Date(a.startedAt).getTime(),
      )
  }

  /** Get recent runs across all tasks. */
  async getRecentRuns(limit = 50): Promise<TaskRun[]> {
    const sourcePath = getLogFilePath()
    const mode = resolveLocalIndexMode().mode
    if (mode === 'off' || mode === 'shadow') {
      if (mode === 'off') deactivateScheduledRunReadModel(sourcePath)
      const source = await readRunsFilePageSource(sourcePath)
      const canonical = paginateScheduledRunRecords(
        source.data.runs,
        { limit },
        source.cursorRevision,
      ).runs as TaskRun[]
      if (mode === 'shadow') {
        await compareScheduledRunPageInShadow(
          sourcePath,
          source,
          {},
          'getRecentRuns',
        )
      }
      return canonical
    }
    const projected = await readScheduledRunPage(sourcePath, { limit })
    if (projected) return projected.runs as TaskRun[]
    const data = await readRunsFile(sourcePath)
    return data.runs
      .sort(
        (a, b) =>
          new Date(b.startedAt).getTime() - new Date(a.startedAt).getTime(),
      )
      .slice(0, limit)
  }

  async getRunsPage(options: ScheduledRunPageOptions = {}): Promise<ScheduledRunPageResult> {
    const sourcePath = getLogFilePath()
    const mode = resolveLocalIndexMode().mode
    if (mode === 'off' || mode === 'shadow') {
      if (mode === 'off') deactivateScheduledRunReadModel(sourcePath)
      const source = await readRunsFilePageSource(sourcePath)
      const canonical = paginateScheduledRunRecords(
        source.data.runs,
        options,
        source.cursorRevision,
      ) as ScheduledRunPageResult
      if (mode === 'shadow') {
        await compareScheduledRunPageInShadow(
          sourcePath,
          source,
          options,
          'getRunsPage',
        )
      }
      return canonical
    }
    const projected = await readScheduledRunPage(sourcePath, options)
    if (projected) return projected as {
      runs: Array<TaskRun | ScheduledRunSummary>
      nextCursor?: string
      revision: number
      revisionToken: string
      reset?: boolean
    }

    const source = await readRunsFilePageSource(sourcePath)
    return paginateScheduledRunRecords(
      source.data.runs,
      options,
      source.cursorRevision,
    ) as {
      runs: Array<TaskRun | ScheduledRunSummary>
      nextCursor?: string
      revisionToken?: string
      reset?: boolean
    }
  }

  async getRunDetail(runId: string): Promise<TaskRun | null> {
    const sourcePath = getLogFilePath()
    const mode = resolveLocalIndexMode().mode
    if (mode === 'off') deactivateScheduledRunReadModel(sourcePath)
    const data = await readRunsFile(sourcePath)
    return data.runs.find(run => run.id === runId) ?? null
  }
}

// ─── Singleton export ──────────────────────────────────────────────────────────

export const cronScheduler = new CronScheduler()
