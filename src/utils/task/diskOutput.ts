import {
  constants as fsConstants,
  mkdirSync,
  symlinkSync,
  unlinkSync,
} from 'fs'
import {
  type FileHandle,
  mkdir,
  open,
  stat,
  symlink,
  unlink,
} from 'fs/promises'
import { join } from 'path'
import { getSessionId } from '../../bootstrap/state.js'
import { getErrnoCode } from '../errors.js'
import { readFileRange, tailFile } from '../fsOperations.js'
import { logError } from '../log.js'
import { getProjectTempDir } from '../permissions/filesystem.js'

// SECURITY: O_NOFOLLOW prevents following symlinks when opening task output files.
// Without this, an attacker in the sandbox could create symlinks in the tasks directory
// pointing to arbitrary files, causing Claude Code on the host to write to those files.
// O_NOFOLLOW is not available on Windows, but the sandbox attack vector is Unix-only.
const O_NOFOLLOW = fsConstants.O_NOFOLLOW ?? 0
const O_NONBLOCK = fsConstants.O_NONBLOCK ?? 0

// Identity of the file created by initTaskOutput before the sandboxed command
// starts. A command that replaces its own .output (hardlink to a host file,
// FIFO) is detected by comparing dev/ino on every reopen.
const capturedOutputIdentities = new Map<string, { dev: number; ino: number }>()

const DEFAULT_MAX_READ_BYTES = 8 * 1024 * 1024 // 8MB

// Hard cap for a single streamed task log, including the truncation notice. Structured snapshots bypass this append queue.
export const MAX_TASK_OUTPUT_BYTES = 64 * 1024 * 1024
export const MAX_TASK_OUTPUT_BYTES_DISPLAY = `${MAX_TASK_OUTPUT_BYTES / 1024 / 1024} MiB`

/**
 * Get the task output directory for this session.
 * Uses project temp directory so reads are auto-allowed by checkReadableInternalPath.
 *
 * The session ID is included so concurrent sessions in the same project don't
 * clobber each other's output files. Startup cleanup in one session previously
 * unlinked in-flight output files from other sessions — the writing process's fd
 * keeps the inode alive but reads via path fail ENOENT, and getStdout() returned
 * empty string (inc-4586 / boris-20260309-060423).
 *
 * The session ID is captured at FIRST CALL, not re-read on every invocation.
 * /clear calls regenerateSessionId(), which would otherwise cause
 * ensureOutputDir() to create a new-session path while existing TaskOutput
 * instances still hold old-session paths — open() would ENOENT. Background
 * bash tasks surviving /clear need their output files to stay reachable.
 */
let _taskOutputDir: string | undefined
export function getTaskOutputDir(): string {
  if (_taskOutputDir === undefined) {
    _taskOutputDir = join(getProjectTempDir(), getSessionId(), 'tasks')
  }
  return _taskOutputDir
}

/** Test helper — clears the memoized dir. */
export function _resetTaskOutputDirForTest(): void {
  _taskOutputDir = undefined
  _symlinkCapable = undefined
  outputPathRedirects.clear()
}

/**
 * Ensure the task output directory exists
 */
async function ensureOutputDir(): Promise<void> {
  await mkdir(getTaskOutputDir(), { recursive: true })
}

/**
 * taskId → the file that actually holds this task's output, for tasks whose
 * .output could not be symlinked to it (see initTaskOutputAsSymlink).
 *
 * Agent tasks never write their .output file — it is a symlink to the agent
 * transcript. When the symlink can't be created we can't fabricate the
 * content either, so reads (and the path handed to the model) are redirected
 * to the real file instead of pointing at a placeholder that stays empty
 * forever (#1141).
 */
const outputPathRedirects = new Map<string, string>()

/**
 * The task's own file inside the tasks directory.
 *
 * Writes and deletes MUST use this, never getTaskOutputPath() — a redirected
 * path points at a file this module doesn't own (an agent transcript), and
 * truncating or unlinking it would destroy the agent's history.
 */
function getOwnedTaskOutputPath(taskId: string): string {
  return join(getTaskOutputDir(), `${taskId}.output`)
}

/**
 * Get the output file path for a task — the path to READ from, and the one
 * handed to the model as `output_file`. Follows the redirect set up when a
 * symlink couldn't be created.
 */
export function getTaskOutputPath(taskId: string): string {
  return outputPathRedirects.get(taskId) ?? getOwnedTaskOutputPath(taskId)
}

// Tracks fire-and-forget promises (initTaskOutput, initTaskOutputAsSymlink,
// evictTaskOutput, #drain) so tests can drain before teardown. Prevents the
// async-ENOENT-after-teardown flake class (#24957, #25065): a voided async
// resumes after preload's afterEach nuked the temp dir → ENOENT → unhandled
// rejection → flaky test failure. allSettled so a rejection doesn't short-
// circuit the drain and leave other ops racing the rmSync.
const _pendingOps = new Set<Promise<unknown>>()
function track<T>(p: Promise<T>): Promise<T> {
  _pendingOps.add(p)
  void p.finally(() => _pendingOps.delete(p)).catch(() => {})
  return p
}

/**
 * Encapsulates async disk writes for a single task's output.
 *
 * Uses a flat array as a write queue processed by a single drain loop,
 * so each chunk can be GC'd immediately after its write completes.
 * This avoids the memory retention problem of chained .then() closures
 * where every reaction captures its data until the whole chain resolves.
 */
export class DiskTaskOutput {
  #path: string
  #fileHandle: FileHandle | null = null
  #queue: Buffer[] = []
  #remaining: number
  readonly #marker: Buffer
  #capped = false
  #flushPromise: Promise<void> | null = null
  #flushResolve: (() => void) | null = null
  #expectedIdentity: { dev: number; ino: number } | undefined

  constructor(taskId: string, maxBytes = MAX_TASK_OUTPUT_BYTES) {
    this.#path = getOwnedTaskOutputPath(taskId)
    this.#expectedIdentity = capturedOutputIdentities.get(taskId)
    const limit = maxBytes === MAX_TASK_OUTPUT_BYTES ? MAX_TASK_OUTPUT_BYTES_DISPLAY : `${maxBytes} bytes`
    this.#marker = Buffer.from(`\n[output truncated: ${limit} disk cap reached]\n`).subarray(0, maxBytes)
    this.#remaining = maxBytes - this.#marker.length
  }

  get capped(): boolean {
    return this.#capped
  }

  get needsDrain(): boolean {
    return this.#queue.length >= 16
  }

  append(content: string | Buffer): void {
    if (this.#capped || !content.length) return
    // Deduct actual bytes when enqueuing, not after the async write completes. The notice counts against the budget too.
    const chunk = typeof content === 'string' ? Buffer.from(content) : content
    if (chunk.length > this.#remaining) {
      this.#capped = true
      let end = this.#remaining
      while (end > 0 && (chunk[end]! & 0xc0) === 0x80) end--
      if (end) this.#queue.push(chunk.subarray(0, end))
      this.#queue.push(this.#marker)
    } else {
      this.#remaining -= chunk.length
      this.#queue.push(chunk)
    }
    if (!this.#flushPromise) {
      this.#flushPromise = new Promise<void>(resolve => {
        this.#flushResolve = resolve
      })
      void track(this.#drain())
    }
  }

  flush(): Promise<void> {
    return this.#flushPromise ?? Promise.resolve()
  }

  cancel(): void {
    this.#queue.length = 0
  }

  async #drainAllChunks(): Promise<void> {
    while (true) {
      try {
        if (!this.#fileHandle) {
          await ensureOutputDir()
          const handle = await open(
            this.#path,
            process.platform === 'win32'
              ? 'a'
              : fsConstants.O_WRONLY |
                  fsConstants.O_APPEND |
                  fsConstants.O_CREAT |
                  O_NOFOLLOW |
                  O_NONBLOCK,
          )
          // The sandboxed command can see and replace its .output while it runs.
          // Refuse anything that is not the regular file created before spawn
          // (a FIFO would block the fs thread; a hardlink would write elsewhere).
          try {
            const stats = await handle.stat()
            const expected = this.#expectedIdentity
            if (!stats.isFile() || (expected && (stats.dev !== expected.dev || stats.ino !== expected.ino))) {
              throw new Error('Task output path was replaced by another file')
            }
          } catch (error) {
            await handle.close().catch(() => {})
            throw error
          }
          this.#fileHandle = handle
        }
        while (true) {
          await this.#writeAllChunks()
          if (this.#queue.length === 0) {
            break
          }
        }
      } finally {
        if (this.#fileHandle) {
          const fileHandle = this.#fileHandle
          this.#fileHandle = null
          await fileHandle.close()
        }
      }
      // you could have another .append() while we're waiting for the file to close, so we check the queue again before fully exiting
      if (this.#queue.length) {
        continue
      }

      break
    }
  }

  #writeAllChunks(): Promise<void> {
    // This code is extremely precise.
    // You **must not** add an await here!! That will cause memory to balloon as the queue grows.
    // It's okay to add an `await` to the caller of this method (e.g. #drainAllChunks) because that won't cause Buffer[] to be kept alive in memory.
    return this.#fileHandle!.appendFile(
      // This variable needs to get GC'd ASAP.
      this.#queueToBuffers(),
    )
  }

  /** Keep this in a separate method so that GC doesn't keep it alive for any longer than it should. */
  #queueToBuffers(): Buffer {
    const queue = this.#queue
    this.#queue = []
    return queue.length === 1 ? queue[0]! : Buffer.concat(queue)
  }

  async #drain(): Promise<void> {
    try {
      await this.#drainAllChunks()
    } catch (e) {
      // Transient fs errors (EMFILE on busy CI, EPERM on Windows pending-
      // delete) previously rode up through `void this.#drain()` as an
      // unhandled rejection while the flush promise resolved anyway — callers
      // saw an empty file with no error. Retry once for the transient case
      // (queue is intact if open() failed), then log and give up.
      logError(e)
      if (this.#queue.length > 0) {
        try {
          await this.#drainAllChunks()
        } catch (e2) {
          logError(e2)
        }
      }
    } finally {
      const resolve = this.#flushResolve!
      this.#flushPromise = null
      this.#flushResolve = null
      resolve()
    }
  }
}

const outputs = new Map<string, DiskTaskOutput>()

/**
 * Test helper — cancel pending writes, await in-flight ops, clear the map.
 * backgroundShells.test.ts and other task tests spawn real shells that
 * write through this module without afterEach cleanup; their entries
 * leak into diskOutput.test.ts on the same shard.
 *
 * Awaits all tracked promises until the set stabilizes — a settling promise
 * may spawn another (initTaskOutputAsSymlink's catch → initTaskOutput).
 * Call this in afterEach BEFORE rmSync to avoid async-ENOENT-after-teardown.
 */
export async function _clearOutputsForTest(): Promise<void> {
  for (const output of outputs.values()) {
    output.cancel()
  }
  while (_pendingOps.size > 0) {
    await Promise.allSettled([..._pendingOps])
  }
  outputs.clear()
  outputPathRedirects.clear()
  capturedOutputIdentities.clear()
}

function getOrCreateOutput(taskId: string): DiskTaskOutput {
  let output = outputs.get(taskId)
  if (!output) {
    output = new DiskTaskOutput(taskId)
    outputs.set(taskId, output)
  }
  return output
}

/**
 * Append output to a task's disk file asynchronously.
 * Creates the file if it doesn't exist.
 */
export function appendTaskOutput(taskId: string, content: string): void {
  getOrCreateOutput(taskId).append(content)
}

/**
 * Replace a task's owned output with one durable snapshot.
 *
 * Workflow tasks publish structured JSON only once they settle. Keep that
 * write behind the same directory creation and no-symlink boundary as streamed
 * task output so the first task in a clean session cannot lose its snapshot.
 */
export function writeTaskOutput(taskId: string, content: string): Promise<void> {
  return track(
    (async () => {
      await ensureOutputDir()
      const handle = await open(
        getOwnedTaskOutputPath(taskId),
        process.platform === 'win32'
          ? 'w'
          : fsConstants.O_WRONLY |
              fsConstants.O_CREAT |
              fsConstants.O_TRUNC |
              O_NOFOLLOW,
      )
      try {
        await handle.writeFile(content, 'utf8')
      } finally {
        await handle.close()
      }
    })(),
  )
}

/**
 * Wait for all pending writes for a task to complete.
 * Useful before reading output to ensure all data is flushed.
 */
export async function flushTaskOutput(taskId: string): Promise<void> {
  const output = outputs.get(taskId)
  if (output) {
    await output.flush()
  }
}

/**
 * Evict a task's DiskTaskOutput from the in-memory map after flushing.
 * Unlike cleanupTaskOutput, this does not delete the output file on disk.
 * Call this when a task completes and its output has been consumed.
 */
export function evictTaskOutput(taskId: string): Promise<void> {
  return track(
    (async () => {
      const output = outputs.get(taskId)
      if (output) {
        await output.flush()
        outputs.delete(taskId)
      }
    })(),
  )
}

/**
 * Get delta (new content) since last read.
 * Reads only from the byte offset, up to maxBytes — never loads the full file.
 */
export async function getTaskOutputDelta(
  taskId: string,
  fromOffset: number,
  maxBytes: number = DEFAULT_MAX_READ_BYTES,
): Promise<{ content: string; newOffset: number }> {
  try {
    const result = await readFileRange(
      getTaskOutputPath(taskId),
      fromOffset,
      maxBytes,
    )
    if (!result) {
      return { content: '', newOffset: fromOffset }
    }
    return {
      content: result.content,
      newOffset: fromOffset + result.bytesRead,
    }
  } catch (e) {
    const code = getErrnoCode(e)
    if (code === 'ENOENT') {
      return { content: '', newOffset: fromOffset }
    }
    logError(e)
    return { content: '', newOffset: fromOffset }
  }
}

/**
 * Get output for a task, reading the tail of the file.
 * Caps at maxBytes to avoid loading multi-GB files into memory.
 */
export async function getTaskOutput(
  taskId: string,
  maxBytes: number = DEFAULT_MAX_READ_BYTES,
): Promise<string> {
  try {
    const { content, bytesTotal, bytesRead } = await tailFile(
      getTaskOutputPath(taskId),
      maxBytes,
    )
    if (bytesTotal > bytesRead) {
      return `[${Math.round((bytesTotal - bytesRead) / 1024)}KB of earlier output omitted]\n${content}`
    }
    return content
  } catch (e) {
    const code = getErrnoCode(e)
    if (code === 'ENOENT') {
      return ''
    }
    logError(e)
    return ''
  }
}

/**
 * Get the current size (offset) of a task's output file.
 */
export async function getTaskOutputSize(taskId: string): Promise<number> {
  try {
    return (await stat(getTaskOutputPath(taskId))).size
  } catch (e) {
    const code = getErrnoCode(e)
    if (code === 'ENOENT') {
      return 0
    }
    logError(e)
    return 0
  }
}

/**
 * Clean up a task's output file and write queue.
 */
export async function cleanupTaskOutput(taskId: string): Promise<void> {
  const output = outputs.get(taskId)
  if (output) {
    output.cancel()
    outputs.delete(taskId)
  }
  // Drop the redirect before unlinking so a redirected task can never route
  // this delete at the agent transcript it was pointing to.
  outputPathRedirects.delete(taskId)
  capturedOutputIdentities.delete(taskId)

  try {
    await unlink(getOwnedTaskOutputPath(taskId))
  } catch (e) {
    const code = getErrnoCode(e)
    if (code === 'ENOENT') {
      return
    }
    logError(e)
  }
}

/**
 * Initialize output file for a new task.
 * Creates an empty file to ensure the path exists.
 */
export function initTaskOutput(taskId: string): Promise<string> {
  return track(
    (async () => {
      await ensureOutputDir()
      const outputPath = getOwnedTaskOutputPath(taskId)
      // SECURITY: O_NOFOLLOW prevents symlink-following attacks from the sandbox.
      // O_EXCL ensures we create a new file and fail if something already exists at this path.
      // On Windows, use string flags — numeric O_EXCL can produce EINVAL through libuv.
      const fh = await open(
        outputPath,
        process.platform === 'win32'
          ? 'wx'
          : fsConstants.O_WRONLY |
              fsConstants.O_CREAT |
              fsConstants.O_EXCL |
              O_NOFOLLOW,
      )
      const stats = await fh.stat()
      capturedOutputIdentities.set(taskId, { dev: stats.dev, ino: stats.ino })
      await fh.close()
      return outputPath
    })(),
  )
}

/**
 * Whether this machine lets us create file symlinks at all.
 *
 * Windows only grants SeCreateSymbolicLinkPrivilege to administrators unless
 * Developer Mode is on, so symlink() throws EPERM for ordinary users. A
 * junction is not a substitute — junctions only work for directories, and the
 * link target here is a file (the agent transcript).
 *
 * Probed once, synchronously, because callers need the answer in the same tick
 * (see initTaskOutputAsSymlink).
 */
let _symlinkCapable: boolean | undefined
function canCreateSymlink(): boolean {
  if (_symlinkCapable !== undefined) {
    return _symlinkCapable
  }
  if (process.platform !== 'win32') {
    _symlinkCapable = true
    return true
  }
  const probeLink = join(getTaskOutputDir(), `.symlink-probe-${process.pid}`)
  try {
    mkdirSync(getTaskOutputDir(), { recursive: true })
    // Target intentionally doesn't exist — a dangling link is enough to prove
    // the privilege, and it matches how the real links are created (the
    // transcript doesn't exist yet when the agent is registered).
    symlinkSync(`${probeLink}.target`, probeLink, 'file')
    _symlinkCapable = true
  } catch {
    _symlinkCapable = false
  }
  try {
    unlinkSync(probeLink)
  } catch {
    // Nothing to clean up when the probe never created the link.
  }
  return _symlinkCapable
}

/** Test helper — forces the probed answer. */
export function _setSymlinkCapableForTest(value: boolean | undefined): void {
  _symlinkCapable = value
}

/**
 * Initialize output file as a symlink to another file (e.g., agent transcript).
 * Tries to create the symlink first; if a file already exists, removes it and retries.
 *
 * When symlinks are unavailable we register a redirect instead of leaving a
 * placeholder behind. Agent tasks never append to their .output file — the
 * symlink IS the delivery mechanism — so a placeholder would stay 0 bytes for
 * the lifetime of the task and the agent's result would be silently lost
 * (#1141).
 */
export function initTaskOutputAsSymlink(
  taskId: string,
  targetPath: string,
): Promise<string> {
  // Synchronous, because the caller (registerAsyncAgent) is sync and the model
  // is handed getTaskOutputPath() in the same tick — a redirect registered from
  // inside the async body below would land after the model already had the
  // placeholder path.
  if (!canCreateSymlink()) {
    outputPathRedirects.set(taskId, targetPath)
    return Promise.resolve(targetPath)
  }

  return track(
    (async () => {
      try {
        await ensureOutputDir()
        const outputPath = getOwnedTaskOutputPath(taskId)

        // 'file' is explicit because the target usually doesn't exist yet —
        // the transcript appears once the agent starts producing output. Left
        // to infer, Windows stats the missing target on every call.
        try {
          await symlink(targetPath, outputPath, 'file')
        } catch {
          await unlink(outputPath)
          await symlink(targetPath, outputPath, 'file')
        }

        return outputPath
      } catch (error) {
        logError(error)
        // Read-only mount, SELinux, a filesystem without symlink support —
        // redirect reads at the real file. Still create the placeholder so the
        // path stays valid for anyone who already captured it.
        outputPathRedirects.set(taskId, targetPath)
        return initTaskOutput(taskId)
      }
    })(),
  )
}
