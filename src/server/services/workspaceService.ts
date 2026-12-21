import { ApiError } from '../middleware/errorHandler.js'
import * as fs from 'node:fs/promises'
import { constants as fsConstants, watch, type FSWatcher } from 'node:fs'
import { execFile as execFileCallback } from 'node:child_process'
import * as path from 'node:path'
import { promisify } from 'node:util'
import { diffLines } from 'diff'
import type { MessageEntry } from './sessionService.js'
import type { FileHistorySnapshot } from '../../utils/fileHistory.js'
import { getClaudeConfigHomeDir } from '../../utils/envUtils.js'
import { expandTilde } from '../../utils/permissions/pathValidation.js'
import { resolveRelocatedAttachmentPath } from '../../utils/storageRelocations.js'
import { isAllowedFilesystemPath } from '../api/filesystem.js'
import { isWithinRegisteredFilesystemRoot } from './filesystemAccessRoots.js'
import {
  changedWorkspaceWatchEntries,
  createWorkspaceWatchScan,
  readWorkspaceWatchState,
  WORKSPACE_WATCH_RECONCILIATION,
  type WorkspaceWatchState,
} from './workspaceWatchState.js'
import { collectErroredToolUseIds } from './transcriptToolResults.js'
import {
  isSameOrInsidePathForPlatform,
  normalizeDriveRootPathForPlatform,
} from './windowsDrivePath.js'
import {
  documentFormatForPath,
  workspaceFileVersion,
  type WorkspaceDocumentFormat,
  type WorkspaceDocumentPreviewType,
} from './workspaceDocumentPreview.js'
import { issueWorkspaceMediaGrant } from './workspaceMediaGrant.js'

const MAX_PREVIEW_BYTES = 1024 * 1024
const MAX_IMAGE_PREVIEW_BYTES = 20 * 1024 * 1024
const MAX_VIDEO_PREVIEW_BYTES = 2 * 1024 * 1024 * 1024
export const MAX_WORKSPACE_DOWNLOAD_BYTES = 20 * 1024 * 1024
const MAX_UNTRACKED_STAT_BYTES = 256 * 1024
const MAX_UNTRACKED_STAT_CONCURRENCY = 16
const MAX_UNTRACKED_LINE_COUNT_FILES = 500
const MAX_STATUS_ENTRIES = 2_000
const MAX_TREE_ENTRIES = 1_000
const MAX_GIT_ERROR_DETAIL_CHARS = 1_024
const GIT_TIMEOUT_MS = 5_000
const MAX_GIT_BUFFER_BYTES = 2_000_000
const VCS_METADATA_DIRECTORY_NAMES = new Set(['.git', '.svn', '.hg', '.bzr', '.jj', '.sl'])
const execFile = promisify(execFileCallback)

async function mapWithConcurrency<T, R>(
  items: readonly T[],
  limit: number,
  worker: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  if (items.length === 0) return []
  const results = new Array<R>(items.length)
  let nextIndex = 0
  let failed = false
  const workerCount = Math.min(Math.max(1, limit), items.length)
  await Promise.all(
    Array.from({ length: workerCount }, async () => {
      while (!failed) {
        const index = nextIndex++
        if (index >= items.length) return
        try {
          results[index] = await worker(items[index]!, index)
        } catch (error) {
          failed = true
          throw error
        }
      }
    }),
  )
  return results
}

function isVcsMetadataDirectoryName(name: string): boolean {
  return VCS_METADATA_DIRECTORY_NAMES.has(name.toLowerCase())
}

/** Downloads may include arbitrary binary artifacts, but never known credential stores. */
function isProtectedDownloadPath(filePath: string): boolean {
  const parts = filePath.toLowerCase().split(/[\\/]/)
  return parts.some((name, index) => {
    // These agents keep authorized source checkouts under their config home.
    // Only that subtree is a workspace; sibling config/credential paths stay protected.
    if ((name === '.codex' || name === '.claude') && parts[index + 1] === 'worktrees') return false
    return isVcsMetadataDirectoryName(name) ||
      ['.claude', '.codex', '.ssh', '.aws', '.azure', '.kube', '.gnupg', '.config',
        '.npmrc', '.netrc', '.pypirc', '.git-credentials', 'credentials.json', '.credentials.json'].includes(name) ||
      name === '.env' || name.startsWith('.env.') ||
      /^id_(rsa|dsa|ecdsa|ed25519)(?:\.|$)/.test(name) ||
      /\.(pem|key|p12|pfx|keystore)$/.test(name)
  })
}

const LANGUAGE_MAP: Record<string, string> = {
  cjs: 'javascript',
  css: 'css',
  go: 'go',
  html: 'html',
  java: 'java',
  js: 'javascript',
  json: 'json',
  jsx: 'jsx',
  md: 'markdown',
  mjs: 'javascript',
  py: 'python',
  rs: 'rust',
  sh: 'bash',
  sql: 'sql',
  ts: 'typescript',
  tsx: 'tsx',
  txt: 'text',
  xml: 'xml',
  yaml: 'yaml',
  yml: 'yaml',
}

const IMAGE_MIME_BY_EXTENSION: Record<string, string> = {
  apng: 'image/apng',
  avif: 'image/avif',
  bmp: 'image/bmp',
  gif: 'image/gif',
  ico: 'image/x-icon',
  jpeg: 'image/jpeg',
  jpg: 'image/jpeg',
  png: 'image/png',
  svg: 'image/svg+xml',
  webp: 'image/webp',
}

/**
 * Video formats the workspace streams via HTTP byte-range routes (`/preview-fs`
 * or `/local-file`) rather than buffering into JSON. Mirrors
 * `WORKSPACE_VIDEO_EXTENSIONS` on the desktop and `CONTENT_TYPES` in `previewFs.ts`.
 */
const VIDEO_MIME_BY_EXTENSION: Record<string, string> = {
  mp4: 'video/mp4',
  webm: 'video/webm',
  mov: 'video/quicktime',
  m4v: 'video/x-m4v',
}

/**
 * Audio formats the workspace streams via HTTP byte-range routes (`/preview-fs`
 * or `/local-file`). Mirrors `WORKSPACE_AUDIO_EXTENSIONS` on the desktop and
 * `CONTENT_TYPES` in `previewFs.ts`.
 */
const AUDIO_MIME_BY_EXTENSION: Record<string, string> = {
  mp3: 'audio/mpeg',
  wav: 'audio/wav',
  m4a: 'audio/mp4',
  ogg: 'audio/ogg',
  flac: 'audio/flac',
  aac: 'audio/aac',
  opus: 'audio/ogg',
}

export function workspaceImageExtensions(): string[] {
  return Object.keys(IMAGE_MIME_BY_EXTENSION)
}

export function workspaceVideoExtensions(): string[] {
  return Object.keys(VIDEO_MIME_BY_EXTENSION)
}

export function workspaceAudioExtensions(): string[] {
  return Object.keys(AUDIO_MIME_BY_EXTENSION)
}

export type WorkspaceFileStatus =
  | 'modified'
  | 'added'
  | 'deleted'
  | 'renamed'
  | 'untracked'
  | 'copied'
  | 'type_changed'
  | 'unknown'

export type WorkspaceChangedFile = {
  path: string
  oldPath?: string
  status: WorkspaceFileStatus
  additions: number
  deletions: number
}

export type WorkspaceStatusResult = {
  state: 'ok' | 'not_git_repo' | 'missing_workdir' | 'error'
  workDir: string
  repoName: string | null
  branch: string | null
  isGitRepo: boolean
  changedFiles: WorkspaceChangedFile[]
  truncated?: boolean
  totalChangedFiles?: number
  error?: string
}

export type WorkspaceStatusOptions = {
  /** When false, return lightweight repository metadata without scanning git status or history. */
  includeChangedFiles?: boolean
}

export type WorkspaceReadFileResult = {
  state: 'ok' | 'binary' | 'too_large' | 'missing' | 'error'
  path: string
  /**
   * `text` and `image` carry their payload in this response. A document type
   * (`pdf`, `docx`, `xlsx`) carries metadata only — the bytes come from the `raw`
   * route, so a watcher-triggered reload never re-ships a large file as JSON.
   * `video` and `audio` carry metadata only and stream via HTTP byte-range routes.
   */
  previewType?: 'text' | 'image' | 'video' | 'audio' | WorkspaceDocumentPreviewType
  content?: string
  dataUrl?: string
  mimeType?: string
  language: string
  size: number
  truncated?: boolean
  readBytes?: number
  /** Document/media types only: changes whenever the bytes may have changed. */
  version?: string
  /** Video/audio only: short-lived single-file grant for HTTP byte-range streaming. */
  mediaToken?: string
  error?: string
}

/** A validated file the `raw` route may stream. */
export type WorkspaceRawFile = {
  /** Realpath of the file, already checked against the workspace boundary. */
  canonicalPath: string
  relativePath: string
  size: number
  format: WorkspaceDocumentFormat
}

export type WorkspaceTreeEntry = {
  name: string
  path: string
  isDirectory: boolean
}

export type WorkspaceFileStat = {
  /** The path exactly as requested. */
  path: string
  state: 'file' | 'missing' | 'unavailable'
  mtimeMs?: number
}

export type WorkspaceTreeResult = {
  state: 'ok' | 'missing' | 'error'
  path: string
  entries: WorkspaceTreeEntry[]
  truncated?: boolean
  totalCount?: number
  error?: string
}

export type WorkspaceWatchChange = { paths: string[]; directories: string[] }

export type WorkspaceDiffResult = {
  state: 'ok' | 'missing' | 'not_git_repo' | 'error'
  path: string
  diff?: string
  error?: string
}

type StatusEntry = {
  path: string
  oldPath?: string
  code: string
  status: WorkspaceFileStatus
}

type ScopedStatusEntry = {
  repoPath: string
  repoOldPath?: string
  path: string
  oldPath?: string
  status: WorkspaceFileStatus
  absolutePath: string
  canonicalWorkspaceRoot: string
}

type GitRepoInfo =
  | {
      kind: 'not_git_repo'
    }
  | {
      kind: 'ok'
      repoRoot: string
      branch: string | null
      diffBase: string
    }
  | {
      kind: 'error'
      message: string
    }

type ResolvedWorkspaceRoot = {
  workDir: string
  workspaceRoot: string
  canonicalWorkspaceRoot: string
}

type WorkspacePathResolution = {
  requestedPath: string
  relativePath: string
  absolutePath: string
  workspaceRoot: string
  canonicalWorkspaceRoot: string
  canonicalTargetPath: string
}

type WorkspaceStatResult =
  | {
      kind: 'ok'
      stat: Awaited<ReturnType<typeof fs.stat>>
    }
  | {
      kind: 'missing'
    }
  | {
      kind: 'error'
      message: string
    }

type GitCommandResult = {
  stdout: string
  stderr: string
  code: number
  errorCode?: string
  maxBufferExceeded?: boolean
  timedOut?: boolean
}

type DiffStatsResult =
  | {
      kind: 'ok'
      additions: number
      deletions: number
    }
  | {
      kind: 'error'
      message: string
    }

type DiffStatsByRepoPathResult =
  | {
      kind: 'ok'
      statsByRepoPath: Map<string, { additions: number; deletions: number }>
      truncated?: boolean
    }
  | {
      kind: 'error'
      message: string
    }

type UntrackedDiffResult =
  | {
      kind: 'ok'
      diff: string
    }
  | {
      kind: 'missing'
    }
  | {
      kind: 'error'
      message: string
  }

type SessionFileChange = WorkspaceChangedFile & {
  diff?: string
}

export function parseStatus(code: string): WorkspaceFileStatus {
  const x = code[0] ?? ' '
  const y = code[1] ?? ' '

  if (code === '??') return 'untracked'
  if (x === 'R' || y === 'R') return 'renamed'
  if (x === 'C' || y === 'C') return 'copied'
  if (x === 'T' || y === 'T') return 'type_changed'
  if (x === 'D' || y === 'D') return 'deleted'
  if (x === 'A' || y === 'A') return 'added'
  if (x === 'M' || y === 'M') return 'modified'
  return 'unknown'
}

export class WorkspaceService {
  constructor(
    private readonly resolveSessionWorkDir: (
      sessionId: string,
    ) => Promise<string | null>,
    private readonly resolveSessionMessages: (
      sessionId: string,
    ) => Promise<MessageEntry[]> = async () => [],
    private readonly resolveSessionFileHistorySnapshots: (
      sessionId: string,
    ) => Promise<FileHistorySnapshot[]> = async () => [],
  ) {}

  async getStatus(
    sessionId: string,
    options?: WorkspaceStatusOptions,
  ): Promise<WorkspaceStatusResult> {
    const includeChangedFiles = options?.includeChangedFiles !== false
    const workDir = await this.requireWorkDir(sessionId)
    const workspaceInfo = await this.getWorkspaceRoot(workDir)
    if (workspaceInfo.kind === 'missing') {
      return {
        state: 'missing_workdir',
        workDir,
        repoName: null,
        branch: null,
        isGitRepo: false,
        changedFiles: [],
      }
    }
    if (workspaceInfo.kind === 'error') {
      return {
        state: 'error',
        workDir,
        repoName: null,
        branch: null,
        isGitRepo: false,
        changedFiles: [],
        error: workspaceInfo.message,
      }
    }

    const repoInfo = await this.getGitRepoInfo(workDir)
    if (!includeChangedFiles) {
      if (repoInfo.kind === 'not_git_repo') {
        return {
          state: 'ok',
          workDir,
          repoName: path.basename(workspaceInfo.workspaceRoot),
          branch: null,
          isGitRepo: false,
          changedFiles: [],
        }
      }
      if (repoInfo.kind === 'error') {
        return {
          state: 'error',
          workDir,
          repoName: null,
          branch: null,
          isGitRepo: false,
          changedFiles: [],
          error: repoInfo.message,
        }
      }
      return {
        state: 'ok',
        workDir,
        repoName: path.basename(repoInfo.repoRoot),
        branch: repoInfo.branch,
        isGitRepo: true,
        changedFiles: [],
      }
    }

    // Inside a repository git status is authoritative and recorded session
    // evidence only adds paths git cannot see, so evidence past its viewing
    // budget is dropped. Without git it is the only evidence, and an
    // incomplete record must fail rather than under-report.
    const sessionEvidence = (changes: Promise<SessionFileChange[]>) => changes.catch((error) => {
      if (repoInfo.kind === 'ok' && error instanceof ApiError && error.statusCode === 413) return []
      throw error
    })
    const sessionChanges = this.mergeSessionFileChanges(
      [
        ...await sessionEvidence(this.getSessionFileChanges(
          sessionId,
          workspaceInfo.workspaceRoot,
        )),
        ...await sessionEvidence(this.getFileHistoryChanges(
          sessionId,
          workspaceInfo.workspaceRoot,
        )),
      ],
    )

    if (repoInfo.kind === 'not_git_repo') {
      sessionChanges.sort((a, b) => a.path.localeCompare(b.path))
      return {
        state: 'ok',
        workDir,
        repoName: path.basename(workspaceInfo.workspaceRoot),
        branch: null,
        isGitRepo: false,
        changedFiles: sessionChanges.map(({ diff: _diff, ...change }) => change),
      }
    }
    if (repoInfo.kind === 'error') {
      return {
        state: 'error',
        workDir,
        repoName: null,
        branch: null,
        isGitRepo: false,
        changedFiles: [],
        error: repoInfo.message,
      }
    }

    const workspaceRepoRelPath = this.toRepoRelativePath(
      repoInfo.repoRoot,
      workspaceInfo.canonicalWorkspaceRoot,
    )
    const statusEntries = await this.getStatusEntries(repoInfo.repoRoot, {
      pathspec: workspaceRepoRelPath || undefined,
    })
    if (statusEntries.kind === 'error') {
      return {
        state: 'error',
        workDir,
        repoName: path.basename(repoInfo.repoRoot),
        branch: repoInfo.branch,
        isGitRepo: true,
        changedFiles: [],
        error: statusEntries.message,
      }
    }
    const scopedEntries = this.scopeStatusEntries(
      statusEntries.entries,
      repoInfo.repoRoot,
      workspaceInfo.canonicalWorkspaceRoot,
    )
    const totalScopedEntries = scopedEntries.length
    const limitedEntries = scopedEntries.length > MAX_STATUS_ENTRIES
      ? scopedEntries.slice(0, MAX_STATUS_ENTRIES)
      : scopedEntries
    const trackedStats = await this.getTrackedDiffStats(repoInfo.repoRoot, limitedEntries, repoInfo.diffBase)
    if (trackedStats.kind === 'error') {
      return {
        state: 'error',
        workDir,
        repoName: path.basename(repoInfo.repoRoot),
        branch: repoInfo.branch,
        isGitRepo: true,
        changedFiles: [],
        error: trackedStats.message,
      }
    }

    let untrackedOrdinal = 0
    const untrackedOrdinalByIndex = new Map<number, number>()
    for (let index = 0; index < limitedEntries.length; index++) {
      if (limitedEntries[index]?.status === 'untracked') {
        untrackedOrdinalByIndex.set(index, untrackedOrdinal++)
      }
    }
    const untrackedLineStatsTruncated = untrackedOrdinal > MAX_UNTRACKED_LINE_COUNT_FILES

    const changedFiles = await mapWithConcurrency(
      limitedEntries,
      MAX_UNTRACKED_STAT_CONCURRENCY,
      async (entry, index) => {
        let stats: DiffStatsResult
        if (entry.status === 'untracked') {
          const countLines = (untrackedOrdinalByIndex.get(index) ?? 0) < MAX_UNTRACKED_LINE_COUNT_FILES
          stats = await this.getUntrackedEntryStats(entry, countLines)
        } else {
          stats = {
            kind: 'ok' as const,
            ...(trackedStats.statsByRepoPath.get(entry.repoPath) ?? {
              additions: 0,
              deletions: 0,
            }),
          }
        }

        if (stats.kind === 'error') {
          throw new Error(stats.message)
        }

        return {
          path: entry.path,
          oldPath: entry.oldPath,
          status: entry.status,
          additions: stats.additions,
          deletions: stats.deletions,
        } satisfies WorkspaceChangedFile
      },
    ).catch((error) => error as Error)

    if (changedFiles instanceof Error) {
      return {
        state: 'error',
        workDir,
        repoName: path.basename(repoInfo.repoRoot),
        branch: repoInfo.branch,
        isGitRepo: true,
        changedFiles: [],
        error: changedFiles.message,
      }
    }

    changedFiles.sort((a, b) => a.path.localeCompare(b.path))
    const changedFileByPath = new Map(changedFiles.map((file) => [file.path, file]))
    for (const change of sessionChanges) {
      if (!changedFileByPath.has(change.path)) {
        changedFileByPath.set(change.path, {
          path: change.path,
          oldPath: change.oldPath,
          status: change.status,
          additions: change.additions,
          deletions: change.deletions,
        })
      }
    }
    const mergedChangedFiles = [...changedFileByPath.values()]
      .sort((a, b) => a.path.localeCompare(b.path))
    const truncated = Boolean(
      statusEntries.truncated
      || scopedEntries.length > MAX_STATUS_ENTRIES
      || trackedStats.truncated
      || untrackedLineStatsTruncated,
    )

    return {
      state: 'ok',
      workDir,
      repoName: path.basename(repoInfo.repoRoot),
      branch: repoInfo.branch,
      isGitRepo: true,
      changedFiles: mergedChangedFiles,
      ...(truncated ? { truncated: true, totalChangedFiles: Math.max(totalScopedEntries, mergedChangedFiles.length) } : {}),
    }
  }

  async readFile(
    sessionId: string,
    filePath: string,
  ): Promise<WorkspaceReadFileResult> {
    const resolvedPath = await this.resolveWorkspacePath(sessionId, filePath, {
      allowAllowedLocalMedia: true,
    })

    const stat = await this.safeStat(resolvedPath.absolutePath)
    if (stat.kind === 'error') {
      return {
        state: 'error',
        path: resolvedPath.relativePath,
        language: this.detectLanguage(resolvedPath.absolutePath),
        size: 0,
        error: stat.message,
      }
    }
    if (stat.kind === 'missing' || !stat.stat.isFile()) {
      return {
        state: 'missing',
        path: resolvedPath.relativePath,
        language: this.detectLanguage(resolvedPath.absolutePath),
        size: 0,
      }
    }

    const language = this.detectLanguage(resolvedPath.absolutePath)
    const imageMimeType = this.detectImageMimeType(resolvedPath.absolutePath)

    // Decided from the extension, before any byte is read. Sniffing the head for
    // a NUL used to be the only gate, so a small PDF whose first MiB happened to
    // hold none was shown as garbled text; and a document must never be shipped
    // through this JSON response (see `WorkspaceReadFileResult.previewType`).
    const documentFormat = documentFormatForPath(resolvedPath.absolutePath)
    if (documentFormat) {
      return {
        state: stat.stat.size > documentFormat.maxBytes ? 'too_large' : 'ok',
        path: resolvedPath.relativePath,
        previewType: documentFormat.previewType,
        mimeType: documentFormat.mimeType,
        language: documentFormat.previewType,
        size: stat.stat.size,
        version: workspaceFileVersion(stat.stat),
      }
    }

    // Videos and audio stream via byte-range HTTP routes instead of buffering into JSON.
    const videoMimeType = this.detectVideoMimeType(resolvedPath.absolutePath)
    if (videoMimeType) {
      const tooLarge = stat.stat.size > MAX_VIDEO_PREVIEW_BYTES
      const isOutsideWorkDir = this.isRootedRequestPath(resolvedPath.relativePath)
      return {
        state: tooLarge ? 'too_large' : 'ok',
        path: resolvedPath.relativePath,
        previewType: 'video',
        mimeType: videoMimeType,
        language: 'video',
        size: stat.stat.size,
        version: workspaceFileVersion(stat.stat),
        ...(tooLarge ? {} : {
          mediaToken: issueWorkspaceMediaGrant({
            route: isOutsideWorkDir ? 'local-file' : 'preview-fs',
            canonicalPath: resolvedPath.canonicalTargetPath,
            ...(isOutsideWorkDir ? {} : { sessionId }),
          }),
        }),
      }
    }

    const audioMimeType = this.detectAudioMimeType(resolvedPath.absolutePath)
    if (audioMimeType) {
      const tooLarge = stat.stat.size > MAX_VIDEO_PREVIEW_BYTES
      const isOutsideWorkDir = this.isRootedRequestPath(resolvedPath.relativePath)
      return {
        state: tooLarge ? 'too_large' : 'ok',
        path: resolvedPath.relativePath,
        previewType: 'audio',
        mimeType: audioMimeType,
        language: 'audio',
        size: stat.stat.size,
        version: workspaceFileVersion(stat.stat),
        ...(tooLarge ? {} : {
          mediaToken: issueWorkspaceMediaGrant({
            route: isOutsideWorkDir ? 'local-file' : 'preview-fs',
            canonicalPath: resolvedPath.canonicalTargetPath,
            ...(isOutsideWorkDir ? {} : { sessionId }),
          }),
        }),
      }
    }

    if (imageMimeType && stat.stat.size > MAX_IMAGE_PREVIEW_BYTES) {
      return {
        state: 'too_large',
        path: resolvedPath.relativePath,
        previewType: 'image',
        mimeType: imageMimeType,
        language: 'image',
        size: stat.stat.size,
      }
    }

    let content: Buffer
    try {
      if (!imageMimeType && stat.stat.size > MAX_PREVIEW_BYTES) {
        const fileHandle = await fs.open(resolvedPath.absolutePath, 'r')
        try {
          const previewBuffer = Buffer.alloc(MAX_PREVIEW_BYTES)
          const { bytesRead } = await fileHandle.read(previewBuffer, 0, MAX_PREVIEW_BYTES, 0)
          content = previewBuffer.subarray(0, bytesRead)
        } finally {
          await fileHandle.close()
        }
      } else {
        content = await fs.readFile(resolvedPath.absolutePath)
      }
    } catch (error) {
      return {
        state: 'error',
        path: resolvedPath.relativePath,
        language,
        size: stat.stat.size,
        error: this.formatFsError(
          'Failed to read workspace file',
          resolvedPath.absolutePath,
          error,
        ),
      }
    }
    if (imageMimeType) {
      return {
        state: 'ok',
        path: resolvedPath.relativePath,
        previewType: 'image',
        dataUrl: `data:${imageMimeType};base64,${content.toString('base64')}`,
        mimeType: imageMimeType,
        language: 'image',
        size: stat.stat.size,
      }
    }

    if (content.includes(0)) {
      return {
        state: 'binary',
        path: resolvedPath.relativePath,
        language: 'binary',
        size: stat.stat.size,
      }
    }

    return {
      state: 'ok',
      path: resolvedPath.relativePath,
      previewType: 'text',
      content: content.toString('utf8'),
      language,
      size: stat.stat.size,
      truncated: content.length < stat.stat.size,
      readBytes: content.length,
    }
  }

  /**
   * Validate a file for the `raw` route and describe it; the route streams it.
   *
   * The boundary is the one {@link readFile} enforces, but the caller gets the
   * canonical path back, so what is streamed is the file that passed the check
   * rather than a path a symlink could be swapped under. The extension allowlist
   * is the only reason a workspace file may leave through this route at all —
   * the JSON route already serves text, and nothing else should be readable in
   * bulk by design.
   */
  async resolveRawFile(sessionId: string, requestedPath: string): Promise<WorkspaceRawFile> {
    const resolvedPath = await this.resolveWorkspacePath(sessionId, requestedPath)
    const format = documentFormatForPath(resolvedPath.absolutePath)
    if (!format) {
      throw new ApiError(
        415,
        `Unsupported preview type: ${resolvedPath.relativePath}`,
        'UNSUPPORTED_MEDIA_TYPE',
      )
    }

    const stat = await this.safeStat(resolvedPath.canonicalTargetPath)
    if (stat.kind === 'error') throw ApiError.internal(stat.message)
    if (stat.kind === 'missing' || !stat.stat.isFile()) {
      throw ApiError.notFound(`File not found: ${resolvedPath.relativePath}`)
    }
    if (stat.stat.size > format.maxBytes) {
      throw new ApiError(
        413,
        `File exceeds the ${format.maxBytes} byte preview limit: ${resolvedPath.relativePath}`,
        'PAYLOAD_TOO_LARGE',
      )
    }

    return {
      canonicalPath: resolvedPath.canonicalTargetPath,
      relativePath: resolvedPath.relativePath,
      size: stat.stat.size,
      format,
    }
  }

  /** Explicit attachment download; independent of the document preview allowlist. */
  async readDownloadFile(sessionId: string, requestedPath: string, signal?: AbortSignal) {
    signal?.throwIfAborted()
    const resolved = await this.resolveWorkspacePath(sessionId, requestedPath)
    if (isProtectedDownloadPath(resolved.absolutePath) || isProtectedDownloadPath(resolved.canonicalTargetPath)) {
      throw new ApiError(403, 'Credential and configuration files cannot be downloaded', 'FORBIDDEN')
    }
    const stat = await this.safeStat(resolved.canonicalTargetPath)
    if (stat.kind === 'error') throw ApiError.internal(stat.message)
    if (stat.kind === 'missing' || !stat.stat.isFile()) {
      throw ApiError.notFound(`File not found: ${resolved.relativePath}`)
    }
    const tooLarge = () => new ApiError(413, 'File exceeds the 20 MiB download limit', 'PAYLOAD_TOO_LARGE')
    if (stat.stat.size > MAX_WORKSPACE_DOWNLOAD_BYTES) throw tooLarge()

    // Pin the checked inode. NOFOLLOW prevents a final-component symlink swap;
    // fstat detects replacement through an ancestor while opening. NONBLOCK
    // prevents a swapped FIFO from hanging before its file type can be checked.
    const file = await fs.open(resolved.canonicalTargetPath,
      fsConstants.O_RDONLY | fsConstants.O_NOFOLLOW | fsConstants.O_NONBLOCK)
    try {
      const opened = await file.stat()
      if (!opened.isFile() || opened.dev !== stat.stat.dev || opened.ino !== stat.stat.ino) {
        throw ApiError.conflict('File changed while preparing the download; retry')
      }
      // Resolution preceded stat/open. Recheck the path against the workspace
      // after opening too, so swapping an ancestor before stat cannot authorize
      // an outside inode merely because stat and fstat then happen to agree.
      const checked = await this.resolveWorkspacePath(sessionId, requestedPath)
      if (checked.canonicalTargetPath !== resolved.canonicalTargetPath ||
        isProtectedDownloadPath(checked.absolutePath) || isProtectedDownloadPath(checked.canonicalTargetPath)) {
        throw ApiError.conflict('File changed while preparing the download; retry')
      }
      const checkedStat = await this.safeStat(checked.canonicalTargetPath)
      if (checkedStat.kind !== 'ok' || checkedStat.stat.dev !== opened.dev || checkedStat.stat.ino !== opened.ino) {
        throw ApiError.conflict('File changed while preparing the download; retry')
      }
      if (opened.size > MAX_WORKSPACE_DOWNLOAD_BYTES) throw tooLarge()
      const chunks: Buffer[] = []
      let total = 0
      while (true) {
        signal?.throwIfAborted()
        const chunk = Buffer.allocUnsafe(Math.min(64 * 1024, MAX_WORKSPACE_DOWNLOAD_BYTES + 1 - total))
        const { bytesRead } = await file.read(chunk, 0, chunk.length, null)
        if (bytesRead === 0) break
        total += bytesRead
        // Enforce the limit while reading too: the file may grow after stat.
        if (total > MAX_WORKSPACE_DOWNLOAD_BYTES) throw tooLarge()
        chunks.push(chunk.subarray(0, bytesRead))
      }
      const name = path.basename(resolved.absolutePath)
      return {
        bytes: Buffer.concat(chunks, total),
        name,
        mimeType: documentFormatForPath(name)?.mimeType ?? this.detectImageMimeType(name) ?? this.detectVideoMimeType(name) ?? this.detectAudioMimeType(name) ??
          (path.extname(name).toLowerCase() === '.txt' ? 'text/plain' : 'application/octet-stream'),
      }
    } finally {
      await file.close()
    }
  }

  /** Watch only the requested directory levels, never the whole repository. */
  async watchDirectories(
    sessionId: string,
    directoryPaths: string[],
    onChange: (event: WorkspaceWatchChange) => void,
    signal: AbortSignal,
    onError?: (error: Error) => void,
  ): Promise<() => void> {
    const requested = [...new Set(directoryPaths)]
    if (requested.length === 0 || requested.length > 64) throw new Error('Watch requires 1 to 64 directory paths')
    const targets = new Map<string, { absolutePath: string; relativePath: string }>()
    // Validate the entire request before registering anything, so a bad later
    // path cannot leak watchers attached for earlier paths.
    for (const directoryPath of requested) {
      signal.throwIfAborted()
      let resolved = await this.resolveWorkspacePath(sessionId, directoryPath)
      let stat = await this.safeStat(resolved.canonicalTargetPath)
      // A previously loaded directory may have been deleted. Its nearest live
      // parent still tells us when it is recreated.
      while (stat.kind === 'missing' && resolved.relativePath !== '') {
        const parent = path.dirname(resolved.absolutePath)
        if (parent === resolved.absolutePath) break
        resolved = await this.resolveWorkspacePath(sessionId, parent)
        stat = await this.safeStat(resolved.canonicalTargetPath)
      }
      if (stat.kind !== 'ok' || !stat.stat.isDirectory()) throw new Error(`Watch directory is unavailable: ${directoryPath}`)
      targets.set(resolved.canonicalTargetPath, {
        absolutePath: resolved.canonicalTargetPath,
        relativePath: resolved.relativePath,
      })
    }
    signal.throwIfAborted()

    const watchers: FSWatcher[] = []
    const paths = new Set<string>()
    const directories = new Set<string>()
    let timer: ReturnType<typeof setTimeout> | undefined
    let reconciliationTimer: ReturnType<typeof setTimeout> | undefined
    const scanAbort = new AbortController()
    let stopped = false
    const stop = () => {
      if (stopped) return
      stopped = true
      if (timer !== undefined) clearTimeout(timer)
      if (reconciliationTimer !== undefined) clearTimeout(reconciliationTimer)
      scanAbort.abort()
      for (const scan of scans.values()) void scan.close().catch(() => {})
      scans.clear()
      signal.removeEventListener('abort', stop)
      for (const watcher of watchers) watcher.close()
      paths.clear()
      directories.clear()
    }
    signal.addEventListener('abort', stop, { once: true })
    const notify = (directory: string, names: string[]) => {
      if (stopped || signal.aborted) return
      directories.add(directory)
      for (const name of names) paths.add(this.normalizeRelativePath(path.join(directory, name)))
      if (timer !== undefined) return
      timer = setTimeout(() => {
        timer = undefined
        if (stopped || signal.aborted) return
        const event = { paths: [...paths], directories: [...directories] }
        paths.clear()
        directories.clear()
        onChange(event)
      }, 60)
    }
    const targetList = [...targets.values()]
    const states = new Map<string, WorkspaceWatchState>()
    const scans = new Map<string, ReturnType<typeof createWorkspaceWatchScan>>()
    const validate = async (target: typeof targetList[number]) => {
      scanAbort.signal.throwIfAborted()
      // Use the original workspace spelling too: a replaced symlink or a
      // changed session root must not keep scanning the former watch target.
      const resolved = await this.resolveWorkspacePath(sessionId, target.relativePath)
      if (resolved.canonicalTargetPath !== target.absolutePath) {
        throw new Error(`Watch directory changed its canonical path: ${target.relativePath}`)
      }
      scanAbort.signal.throwIfAborted()
    }
    const snapshot = async (target: typeof targetList[number]) => {
      await validate(target)
      const state = await readWorkspaceWatchState(target.absolutePath, scanAbort.signal, isVcsMetadataDirectoryName)
      await validate(target)
      return state
    }
    const reconcile = async (target: typeof targetList[number]) => {
      await validate(target)
      let scan = scans.get(target.absolutePath)
      if (!scan) {
        scan = createWorkspaceWatchScan(target.absolutePath, scanAbort.signal, isVcsMetadataDirectoryName)
        scans.set(target.absolutePath, scan)
      }
      const state = await scan.readChunk()
      await validate(target)
      if (stopped || signal.aborted) return
      if (!state) return
      scans.delete(target.absolutePath)
      const before = states.get(target.absolutePath)!
      const names = changedWorkspaceWatchEntries(before, state)
      // A dead/replaced native watch must move to a live ancestor (and then
      // back to the restored target). A coarse dirty directory alone is also
      // used for ordinary child edits, so explicitly name the target itself.
      if (before.identity !== state.identity && target.relativePath !== '') names.push('')
      if (names.length || before.identity !== state.identity || before.fingerprint !== state.fingerprint) {
        notify(target.relativePath, names)
      }
      states.set(target.absolutePath, state)
    }
    let cursor = 0
    const scheduleReconciliation = () => {
      if (stopped || signal.aborted) return
      reconciliationTimer = setTimeout(async () => {
        reconciliationTimer = undefined
        try {
          const count = Math.min(targetList.length, WORKSPACE_WATCH_RECONCILIATION.directoriesPerTick)
          for (let index = 0; index < count; index++) {
            if (stopped || signal.aborted) return
            await reconcile(targetList[cursor]!)
            cursor = (cursor + 1) % targetList.length
          }
          // Schedule after completion, so slow disks cannot accumulate scans.
          scheduleReconciliation()
        } catch (error) {
          if (stopped || signal.aborted) return
          stop()
          onError?.(error instanceof Error ? error : new Error(String(error)))
        }
      }, WORKSPACE_WATCH_RECONCILIATION.intervalMs)
    }
    try {
      // Capture before registration, then reconcile once before ready. Ongoing
      // reconciliation also covers native stream rebuild gaps after startup.
      for (const target of targetList) states.set(target.absolutePath, await snapshot(target))
      for (const target of targetList) {
        scanAbort.signal.throwIfAborted()
        const watcher = watch(target.absolutePath, { recursive: false }, (_eventType, filename) => {
          if (stopped || signal.aborted) return
          const name = filename?.toString()
          if (name && isVcsMetadataDirectoryName(name.split(/[\\/]/)[0]!)) return
          notify(target.relativePath, name ? [name] : [])
        })
        watchers.push(watcher)
        watcher.on('error', (error) => {
          stop()
          onError?.(error)
        })
      }
      for (const target of targetList) await reconcile(target)
      scheduleReconciliation()
    } catch (error) {
      stop()
      throw error
    }
    if (signal.aborted) stop()
    return stop
  }

  /**
   * Whether each path is a file, and when it was last written. Paths resolve
   * under the same boundary as {@link readFile}, so this tells a caller nothing
   * the file route would not; a path that boundary refuses is `unavailable`.
   */
  async statFiles(
    sessionId: string,
    filePaths: string[],
  ): Promise<WorkspaceFileStat[]> {
    // One reply's links arrive together; look the workspace up once for all of them.
    let root: ResolvedWorkspaceRoot
    try {
      root = await this.resolveWorkspaceRoot(sessionId)
    } catch {
      return filePaths.map((filePath) => ({ path: filePath, state: 'unavailable' }))
    }
    return Promise.all(filePaths.map(async (filePath): Promise<WorkspaceFileStat> => {
      try {
        const resolvedPath = await this.resolveWorkspacePathIn(root, filePath, {
          allowAllowedLocalMedia: true,
        })
        const stat = await this.safeStat(resolvedPath.absolutePath)
        if (stat.kind === 'error') return { path: filePath, state: 'unavailable' }
        if (stat.kind === 'missing' || !stat.stat.isFile()) return { path: filePath, state: 'missing' }
        return { path: filePath, state: 'file', mtimeMs: stat.stat.mtimeMs }
      } catch {
        return { path: filePath, state: 'unavailable' }
      }
    }))
  }

  async readTree(
    sessionId: string,
    treePath = '',
  ): Promise<WorkspaceTreeResult> {
    const resolvedPath = await this.resolveWorkspacePath(sessionId, treePath)

    const stat = await this.safeStat(resolvedPath.absolutePath)
    if (stat.kind === 'error') {
      return {
        state: 'error',
        path: resolvedPath.relativePath,
        entries: [],
        error: stat.message,
      }
    }
    if (stat.kind === 'missing' || !stat.stat.isDirectory()) {
      return { state: 'missing', path: resolvedPath.relativePath, entries: [] }
    }

    let entries: import('node:fs').Dirent[]
    try {
      entries = await fs.readdir(resolvedPath.absolutePath, { withFileTypes: true })
    } catch (error) {
      return {
        state: 'error',
        path: resolvedPath.relativePath,
        entries: [],
        error: this.formatFsError(
          'Failed to read workspace directory',
          resolvedPath.absolutePath,
          error,
        ),
      }
    }
    const sortedEntries = entries
      .filter((entry) => !(entry.isDirectory() && isVcsMetadataDirectoryName(entry.name)))
      .sort((a, b) => {
        if (a.isDirectory() !== b.isDirectory()) {
          return a.isDirectory() ? -1 : 1
        }
        return a.name.localeCompare(b.name)
      })
    const totalCount = sortedEntries.length
    const truncated = totalCount > MAX_TREE_ENTRIES
    const limitedEntries = truncated ? sortedEntries.slice(0, MAX_TREE_ENTRIES) : sortedEntries
    const visibleEntries = limitedEntries.map((entry) => ({
      name: entry.name,
      path: this.normalizeRelativePath(
        path.relative(
          resolvedPath.workspaceRoot,
          path.join(resolvedPath.absolutePath, entry.name),
        ),
      ),
      isDirectory: entry.isDirectory(),
    }))

    return {
      state: 'ok',
      path: resolvedPath.relativePath,
      entries: visibleEntries,
      ...(truncated ? { truncated: true, totalCount } : {}),
    }
  }

  async getDiff(
    sessionId: string,
    filePath: string,
  ): Promise<WorkspaceDiffResult> {
    let resolvedPath: WorkspacePathResolution
    try {
      resolvedPath = await this.resolveWorkspacePath(sessionId, filePath)
    } catch (error) {
      return {
        state: 'error',
        path: this.normalizeRequestedPath(filePath),
        error: error instanceof Error ? error.message : String(error),
      }
    }

    const repoInfo = await this.getGitRepoInfo(resolvedPath.workspaceRoot)
    if (repoInfo.kind === 'not_git_repo') {
      const storedDiff = await this.getStoredWorkspaceDiff(
        sessionId,
        resolvedPath.workspaceRoot,
        resolvedPath.relativePath,
      )
      if (storedDiff) {
        return { state: 'ok', path: resolvedPath.relativePath, diff: storedDiff }
      }
      return { state: 'not_git_repo', path: resolvedPath.relativePath }
    }
    if (repoInfo.kind === 'error') {
      const storedDiff = await this.getStoredWorkspaceDiff(
        sessionId,
        resolvedPath.workspaceRoot,
        resolvedPath.relativePath,
      )
      if (storedDiff) {
        return { state: 'ok', path: resolvedPath.relativePath, diff: storedDiff }
      }
      return {
        state: 'error',
        path: resolvedPath.relativePath,
        error: repoInfo.message,
      }
    }

    const repoRelativePath = this.toRepoRelativePath(
      repoInfo.repoRoot,
      resolvedPath.canonicalTargetPath,
    )
    const statusEntries = await this.getStatusEntries(repoInfo.repoRoot, {
      pathspec: repoRelativePath || undefined,
    })
    if (statusEntries.kind === 'error') {
      const storedDiff = await this.getStoredWorkspaceDiff(
        sessionId,
        resolvedPath.workspaceRoot,
        resolvedPath.relativePath,
      )
      if (storedDiff) {
        return { state: 'ok', path: resolvedPath.relativePath, diff: storedDiff }
      }
      return {
        state: 'error',
        path: resolvedPath.relativePath,
        error: statusEntries.message,
      }
    }
    const scopedEntries = this.scopeStatusEntries(
      statusEntries.entries,
      repoInfo.repoRoot,
      resolvedPath.canonicalWorkspaceRoot,
    )

    const statusEntry = scopedEntries.find(
      (entry) =>
        entry.repoPath === repoRelativePath ||
        entry.repoOldPath === repoRelativePath,
    )

    if (!statusEntry) {
      const storedDiff = await this.getStoredWorkspaceDiff(
        sessionId,
        resolvedPath.workspaceRoot,
        resolvedPath.relativePath,
      )
      if (storedDiff) {
        return { state: 'ok', path: resolvedPath.relativePath, diff: storedDiff }
      }
      return { state: 'missing', path: resolvedPath.relativePath }
    }

    if (statusEntry.status === 'untracked') {
      const diff = await this.buildUntrackedDiff(
        resolvedPath.canonicalTargetPath,
        resolvedPath.relativePath,
      )
      if (diff.kind === 'missing') {
        return { state: 'missing', path: resolvedPath.relativePath }
      }
      if (diff.kind === 'error') {
        return {
          state: 'error',
          path: resolvedPath.relativePath,
          error: diff.message,
        }
      }
      return { state: 'ok', path: resolvedPath.relativePath, diff: diff.diff }
    }

    const targetPath = statusEntry.repoPath
    const diff = await this.runGitDiff(repoInfo.repoRoot, targetPath, repoInfo.diffBase)
    if (diff.kind === 'error') {
      return {
        state: 'error',
        path: resolvedPath.relativePath,
        error: diff.message,
      }
    }
    if (!diff.diff.trim()) {
      return { state: 'missing', path: resolvedPath.relativePath }
    }

    return { state: 'ok', path: resolvedPath.relativePath, diff: diff.diff }
  }

  private async getStoredWorkspaceDiff(
    sessionId: string,
    workspaceRoot: string,
    relativePath: string,
  ): Promise<string | null> {
    const sessionDiff = await this.getSessionDiff(sessionId, relativePath)
    if (sessionDiff) return sessionDiff

    return await this.getFileHistoryDiff(
      sessionId,
      workspaceRoot,
      relativePath,
    )
  }

  private async getSessionDiff(
    sessionId: string,
    relativePath: string,
  ): Promise<string | null> {
    const workDir = await this.requireWorkDir(sessionId)
    const changes = await this.getSessionFileChanges(sessionId, workDir)
    const change = changes.find((entry) => entry.path === relativePath)
    if (!change) return null
    if (change.diff?.trim()) return change.diff

    const file = await this.readFile(sessionId, relativePath)
    // Only text has a line diff. Images and documents are opaque, and a document
    // result carries no `content` at all.
    if (file.state !== 'ok' || file.previewType !== 'text' || typeof file.content !== 'string') {
      return null
    }
    return this.buildSyntheticDiff('/dev/null', relativePath, '', file.content)
  }

  private async getSessionFileChanges(
    sessionId: string,
    workspaceRoot: string,
  ): Promise<SessionFileChange[]> {
    let messages: MessageEntry[]
    try {
      messages = await this.resolveSessionMessages(sessionId)
    } catch (error) {
      if (error instanceof ApiError && error.statusCode === 413) throw error
      return []
    }

    const changes = new Map<string, SessionFileChange>()
    const erroredToolUseIds = collectErroredToolUseIds(messages)

    for (const message of messages) {
      if (message.type !== 'tool_use' || !Array.isArray(message.content)) continue

      for (const block of message.content) {
        if (!block || typeof block !== 'object') continue
        const record = block as Record<string, unknown>
        if (record.type !== 'tool_use' || typeof record.name !== 'string') continue
        if (typeof record.id === 'string' && erroredToolUseIds.has(record.id)) continue
        const input = record.input
        if (!input || typeof input !== 'object') continue

        for (const change of this.extractSessionChangesFromTool(
          record.name,
          input as Record<string, unknown>,
          workspaceRoot,
        )) {
          const existing = changes.get(change.path)
          if (!existing) {
            changes.set(change.path, change)
            continue
          }

          changes.set(change.path, {
            ...existing,
            status: existing.status === 'added' ? existing.status : change.status,
            additions: existing.additions + change.additions,
            deletions: existing.deletions + change.deletions,
            diff: [existing.diff, change.diff].filter(Boolean).join('\n'),
          })
        }
      }
    }

    return [...changes.values()]
  }

  private async getFileHistoryChanges(
    sessionId: string,
    workspaceRoot: string,
  ): Promise<SessionFileChange[]> {
    let snapshots: FileHistorySnapshot[]
    try {
      snapshots = await this.resolveSessionFileHistorySnapshots(sessionId)
    } catch (error) {
      if (error instanceof ApiError && error.statusCode === 413) throw error
      return []
    }
    if (snapshots.length === 0) return []

    const changes: SessionFileChange[] = []
    const trackedPaths = this.collectFileHistoryTrackedPaths(snapshots)

    for (const trackingPath of trackedPaths) {
      const relativePath = this.resolveFileHistoryRelativePath(trackingPath, workspaceRoot)
      if (!relativePath) continue

      const beforeContent = await this.readFileHistoryBackupContent(
        sessionId,
        this.getEarliestFileHistoryBackupName(trackingPath, snapshots),
      )
      if (beforeContent === undefined) continue

      const absolutePath = path.resolve(workspaceRoot, relativePath)
      const afterContent = await this.readTextFileOrNull(absolutePath)
      if (beforeContent === afterContent) continue

      const stats = this.countDiffStats(beforeContent ?? '', afterContent ?? '')
      changes.push({
        path: relativePath,
        status: beforeContent === null
          ? 'added'
          : afterContent === null
            ? 'deleted'
            : 'modified',
        additions: stats.additions,
        deletions: stats.deletions,
        diff: this.buildSyntheticDiff(
          beforeContent === null ? '/dev/null' : relativePath,
          afterContent === null ? '/dev/null' : relativePath,
          beforeContent ?? '',
          afterContent ?? '',
        ),
      })
    }

    return changes
  }

  private async getFileHistoryDiff(
    sessionId: string,
    workspaceRoot: string,
    relativePath: string,
  ): Promise<string | null> {
    const changes = await this.getFileHistoryChanges(sessionId, workspaceRoot)
    return changes.find((change) => change.path === relativePath)?.diff ?? null
  }

  private mergeSessionFileChanges(changes: SessionFileChange[]): SessionFileChange[] {
    const merged = new Map<string, SessionFileChange>()
    for (const change of changes) {
      const existing = merged.get(change.path)
      if (!existing) {
        merged.set(change.path, change)
        continue
      }

      merged.set(change.path, {
        ...existing,
        status: change.status,
        additions: change.additions,
        deletions: change.deletions,
        diff: change.diff ?? existing.diff,
      })
    }
    return [...merged.values()]
  }

  private collectFileHistoryTrackedPaths(snapshots: FileHistorySnapshot[]): Set<string> {
    const trackedPaths = new Set<string>()
    for (const snapshot of snapshots) {
      for (const trackingPath of Object.keys(snapshot.trackedFileBackups)) {
        trackedPaths.add(trackingPath)
      }
    }
    return trackedPaths
  }

  private getEarliestFileHistoryBackupName(
    trackingPath: string,
    snapshots: FileHistorySnapshot[],
  ): string | null | undefined {
    for (const snapshot of snapshots) {
      const backup = snapshot.trackedFileBackups[trackingPath]
      if (backup !== undefined) {
        return backup.backupFileName
      }
    }
    return undefined
  }

  private resolveFileHistoryRelativePath(
    trackingPath: string,
    workspaceRoot: string,
  ): string | null {
    const absolutePath = path.isAbsolute(trackingPath)
      ? path.resolve(trackingPath)
      : path.resolve(workspaceRoot, trackingPath)
    if (!this.isWithinRoot(absolutePath, workspaceRoot)) return null
    return this.normalizeRelativePath(path.relative(workspaceRoot, absolutePath))
  }

  private async readFileHistoryBackupContent(
    sessionId: string,
    backupFileName: string | null | undefined,
  ): Promise<string | null | undefined> {
    if (backupFileName === undefined) return undefined
    if (backupFileName === null) return null
    return await this.readTextFileOrNull(
      path.join(getClaudeConfigHomeDir(), 'file-history', sessionId, backupFileName),
    )
  }

  private async readTextFileOrNull(filePath: string): Promise<string | null> {
    try {
      const content = await fs.readFile(filePath)
      if (content.includes(0)) return null
      return content.toString('utf8')
    } catch {
      return null
    }
  }

  private countDiffStats(oldContent: string, newContent: string): { additions: number; deletions: number } {
    let additions = 0
    let deletions = 0
    for (const change of diffLines(oldContent, newContent)) {
      if (change.added) additions += change.count || 0
      if (change.removed) deletions += change.count || 0
    }
    return { additions, deletions }
  }

  private extractSessionChangesFromTool(
    toolName: string,
    input: Record<string, unknown>,
    workspaceRoot: string,
  ): SessionFileChange[] {
    const normalizedToolName = toolName.toLowerCase()
    if (normalizedToolName === 'write') {
      const filePath = this.resolveSessionToolPath(input.file_path ?? input.path, workspaceRoot)
      if (!filePath) return []
      const content = typeof input.content === 'string' ? input.content : ''
      return [{
        path: filePath,
        status: 'added',
        additions: this.countChangedLines(content),
        deletions: 0,
        diff: this.buildSyntheticDiff('/dev/null', filePath, '', content),
      }]
    }

    if (normalizedToolName === 'edit') {
      const filePath = this.resolveSessionToolPath(input.file_path ?? input.path, workspaceRoot)
      if (!filePath) return []
      return [this.buildEditSessionChange(filePath, input)]
    }

    if (normalizedToolName === 'multiedit') {
      const filePath = this.resolveSessionToolPath(input.file_path ?? input.path, workspaceRoot)
      if (!filePath || !Array.isArray(input.edits)) return []
      return input.edits
        .filter((edit): edit is Record<string, unknown> => !!edit && typeof edit === 'object')
        .map((edit) => this.buildEditSessionChange(filePath, edit))
    }

    if (normalizedToolName === 'notebookedit') {
      const filePath = this.resolveSessionToolPath(
        input.notebook_path ?? input.file_path ?? input.path,
        workspaceRoot,
      )
      if (!filePath) return []
      const oldString = typeof input.old_source === 'string' ? input.old_source : ''
      const newString = typeof input.new_source === 'string' ? input.new_source : ''
      return [{
        path: filePath,
        status: oldString ? 'modified' : 'added',
        additions: this.countChangedLines(newString),
        deletions: this.countChangedLines(oldString),
        diff: this.buildSyntheticDiff(filePath, filePath, oldString, newString),
      }]
    }

    if (normalizedToolName === 'apply_patch') {
      return this.extractApplyPatchSessionChanges(input.patch, workspaceRoot)
    }

    return []
  }

  private buildEditSessionChange(
    filePath: string,
    input: Record<string, unknown>,
  ): SessionFileChange {
    const oldString = typeof input.old_string === 'string' ? input.old_string : ''
    const newString = typeof input.new_string === 'string' ? input.new_string : ''
    return {
      path: filePath,
      status: oldString ? 'modified' : 'added',
      additions: this.countChangedLines(newString),
      deletions: this.countChangedLines(oldString),
      diff: this.buildSyntheticDiff(filePath, filePath, oldString, newString),
    }
  }

  private extractApplyPatchSessionChanges(
    patch: unknown,
    workspaceRoot: string,
  ): SessionFileChange[] {
    if (typeof patch !== 'string') return []
    const changes: SessionFileChange[] = []

    for (const line of patch.split('\n')) {
      const match = line.match(/^\*\*\* (?:Add|Update|Delete) File: (.+)$/)
      if (!match?.[1]) continue
      const filePath = this.resolveSessionToolPath(match[1], workspaceRoot)
      if (!filePath) continue
      const status: WorkspaceFileStatus = line.includes('Add File')
        ? 'added'
        : line.includes('Delete File')
          ? 'deleted'
          : 'modified'
      changes.push({
        path: filePath,
        status,
        additions: 0,
        deletions: 0,
      })
    }

    return changes
  }

  private resolveSessionToolPath(
    filePath: unknown,
    workspaceRoot: string,
  ): string | null {
    if (typeof filePath !== 'string' || !filePath.trim()) return null
    const absolutePath = path.isAbsolute(filePath)
      ? path.resolve(filePath)
      : path.resolve(workspaceRoot, filePath)
    if (!this.isWithinRoot(absolutePath, workspaceRoot)) return null
    return this.normalizeRelativePath(path.relative(workspaceRoot, absolutePath))
  }

  private countChangedLines(value: string): number {
    if (!value) return 0
    return value.endsWith('\n')
      ? value.split('\n').length - 1
      : value.split('\n').length
  }

  private buildSyntheticDiff(
    oldPath: string,
    newPath: string,
    oldContent: string,
    newContent: string,
  ): string {
    const oldLines = oldContent ? oldContent.split('\n') : []
    const newLines = newContent ? newContent.split('\n') : []
    if (oldLines.at(-1) === '') oldLines.pop()
    if (newLines.at(-1) === '') newLines.pop()

    return [
      `diff --session ${
        oldPath === '/dev/null' ? '/dev/null' : `a/${oldPath}`
      } ${
        newPath === '/dev/null' ? '/dev/null' : `b/${newPath}`
      }`,
      `--- ${oldPath === '/dev/null' ? '/dev/null' : `a/${oldPath}`}`,
      `+++ ${newPath === '/dev/null' ? '/dev/null' : `b/${newPath}`}`,
      `@@ -1,${oldLines.length} +1,${newLines.length} @@`,
      ...oldLines.map((line) => `-${line}`),
      ...newLines.map((line) => `+${line}`),
    ].join('\n')
  }

  private async requireWorkDir(sessionId: string): Promise<string> {
    const workDir = await this.resolveSessionWorkDir(sessionId)
    if (!workDir) {
      throw new Error(`Session not found: ${sessionId}`)
    }
    return path.resolve(normalizeDriveRootPathForPlatform(workDir))
  }

  private async getWorkspaceRoot(
    workDir: string,
  ): Promise<
    | { kind: 'ok'; workspaceRoot: string; canonicalWorkspaceRoot: string }
    | { kind: 'missing' }
    | { kind: 'error'; message: string }
  > {
    const stat = await this.safeStat(workDir)
    if (stat.kind === 'missing') {
      return { kind: 'missing' }
    }
    if (stat.kind === 'error') {
      return { kind: 'error', message: stat.message }
    }

    try {
      return {
        kind: 'ok',
        workspaceRoot: workDir,
        canonicalWorkspaceRoot: normalizeDriveRootPathForPlatform(await fs.realpath(workDir)),
      }
    } catch (error) {
      return {
        kind: 'error',
        message: this.formatFsError(
          'Failed to canonicalize workspace root',
          workDir,
          error,
        ),
      }
    }
  }

  private async resolveWorkspacePath(
    sessionId: string,
    requestedPath: string,
    options?: { allowAllowedLocalMedia?: boolean },
  ): Promise<WorkspacePathResolution> {
    return this.resolveWorkspacePathIn(await this.resolveWorkspaceRoot(sessionId), requestedPath, options)
  }

  /** The session's workdir and its canonical root — the same for every path a request names. */
  private async resolveWorkspaceRoot(sessionId: string): Promise<ResolvedWorkspaceRoot> {
    const workDir = await this.requireWorkDir(sessionId)
    const workspaceRoot = await this.getWorkspaceRoot(workDir)
    if (workspaceRoot.kind === 'missing') {
      throw new Error(`Workspace root is missing: ${workDir}`)
    }
    if (workspaceRoot.kind === 'error') {
      throw new Error(workspaceRoot.message)
    }
    return { workDir, ...workspaceRoot }
  }

  private async resolveWorkspacePathIn(
    { workDir, ...workspaceRoot }: ResolvedWorkspaceRoot,
    requestedPath: string,
    options?: { allowAllowedLocalMedia?: boolean },
  ): Promise<WorkspacePathResolution> {
    const isTildePath = this.isTildeRequestPath(requestedPath)
    const requestedAbsolutePath = isTildePath
      ? resolveRelocatedAttachmentPath(path.resolve(normalizeDriveRootPathForPlatform(expandTilde(requestedPath))))
      : path.resolve(workDir, requestedPath || '.')
    if (!this.isWithinRoot(requestedAbsolutePath, workDir)) {
      // Files this session changed outside its workdir (the user pointed the
      // model at an absolute path elsewhere, possibly another drive) are
      // registered as access roots when the turn checkpoint is built. Preview
      // those by absolute path — they have no workspace-relative form — instead
      // of rejecting them as out-of-sandbox.
      if (this.isRootedRequestPath(requestedPath) && isWithinRegisteredFilesystemRoot(requestedAbsolutePath)) {
        return this.resolveOutsideWorkspacePath(requestedAbsolutePath, requestedPath)
      }
      // Shell-generated media (ffmpeg / Remotion / screenshots saved under
      // $HOME or /tmp) never go through the file-edit checkpoint that registers
      // access roots, yet `/local-file/` and `/api/filesystem/file` already
      // serve them. Allow read-only media preview & stat for rooted local media
      // paths inside `isAllowedFilesystemPath`, while keeping text/code/config
      // and relative traversals strictly confined to the workspace.
      if (
        options?.allowAllowedLocalMedia
        && this.isRootedRequestPath(requestedPath)
        && this.isLocalMediaPreviewPath(requestedAbsolutePath)
        && isAllowedFilesystemPath(requestedAbsolutePath)
      ) {
        return this.resolveAllowedOutsideMediaPath(requestedAbsolutePath, requestedPath)
      }
      throw new Error(`Path is outside workspace: ${requestedPath}`)
    }
    const absolutePath = await this.matchUnicodeNormalization(workDir, requestedAbsolutePath)

    const canonicalTargetPath = await this.resolveCanonicalTargetPath(
      workspaceRoot.canonicalWorkspaceRoot,
      absolutePath,
      requestedPath,
    )

    return {
      absolutePath,
      requestedPath,
      workspaceRoot: workspaceRoot.workspaceRoot,
      canonicalWorkspaceRoot: workspaceRoot.canonicalWorkspaceRoot,
      canonicalTargetPath,
      relativePath: this.normalizeRelativePath(
        path.relative(workspaceRoot.workspaceRoot, absolutePath),
      ),
    }
  }

  /**
   * Models emit NFC names while some tools and file systems persist NFD (and
   * vice versa). APFS treats both spellings as one file, but ext4 and NTFS
   * compare bytes, so a missing path is matched segment by segment against
   * the directory entries in a common normalization form. Anything that does
   * not match keeps the requested spelling and stays missing.
   */
  private async matchUnicodeNormalization(workDir: string, absolutePath: string): Promise<string> {
    const relativePath = path.relative(workDir, absolutePath)
    if (!relativePath || /^[\x00-\x7f]*$/.test(relativePath)) return absolutePath
    const exists = (candidate: string) => fs.lstat(candidate).then(() => true, () => false)
    if (await exists(absolutePath)) return absolutePath

    let current = workDir
    for (const segment of relativePath.split(path.sep)) {
      const exact = path.join(current, segment)
      if (await exists(exact)) {
        current = exact
        continue
      }
      const wanted = segment.normalize('NFC')
      let entries: string[]
      try {
        entries = await fs.readdir(current)
      } catch {
        return absolutePath
      }
      const match = entries.find((entry) => entry !== segment && entry.normalize('NFC') === wanted)
      if (!match) return absolutePath
      current = path.join(current, match)
    }
    return current
  }

  /**
   * Resolve a path that sits OUTSIDE the session workdir but inside a registered
   * access root (a file this turn actually changed elsewhere). Such a file has no
   * meaningful workspace-relative form, so it is keyed by its absolute request
   * path and rooted at its own containing directory — enough for `readFile`
   * (and a best-effort git diff if that directory happens to be a repo).
   */
  private async resolveOutsideWorkspacePath(
    absolutePath: string,
    requestedPath: string,
  ): Promise<WorkspacePathResolution> {
    let canonicalTargetPath = normalizeDriveRootPathForPlatform(absolutePath)
    try {
      canonicalTargetPath = normalizeDriveRootPathForPlatform(await fs.realpath(absolutePath))
    } catch {
      // File may not exist yet, or realpath is unavailable — keep the raw path.
    }
    return {
      absolutePath,
      requestedPath,
      workspaceRoot: path.dirname(absolutePath),
      canonicalWorkspaceRoot: path.dirname(canonicalTargetPath),
      canonicalTargetPath,
      relativePath: this.normalizeRequestedPath(requestedPath),
    }
  }

  private async resolveAllowedOutsideMediaPath(
    absolutePath: string,
    requestedPath: string,
  ): Promise<WorkspacePathResolution> {
    const canonicalTargetPath = await this.resolveCanonicalPathAllowingMissingTail(absolutePath)
    if (
      !isAllowedFilesystemPath(canonicalTargetPath)
      || !this.isLocalMediaPreviewPath(canonicalTargetPath)
      || isProtectedDownloadPath(absolutePath)
      || isProtectedDownloadPath(canonicalTargetPath)
    ) {
      throw new Error(`Path is outside workspace: ${requestedPath}`)
    }
    return {
      absolutePath,
      requestedPath,
      workspaceRoot: path.dirname(absolutePath),
      canonicalWorkspaceRoot: path.dirname(canonicalTargetPath),
      canonicalTargetPath,
      relativePath: this.normalizeRequestedPath(requestedPath),
    }
  }

  private async resolveCanonicalPathAllowingMissingTail(absolutePath: string): Promise<string> {
    let probePath = absolutePath
    const missingSuffix: string[] = []

    for (;;) {
      try {
        const canonicalBase = await fs.realpath(probePath)
        return normalizeDriveRootPathForPlatform(path.resolve(canonicalBase, ...missingSuffix))
      } catch (error) {
        const err = error as NodeJS.ErrnoException
        if (err.code === 'ENOENT' || err.code === 'ENOTDIR') {
          missingSuffix.unshift(path.basename(probePath))
          const parentPath = path.dirname(probePath)
          if (parentPath === probePath) {
            return normalizeDriveRootPathForPlatform(absolutePath)
          }
          probePath = parentPath
          continue
        }
        throw error
      }
    }
  }

  private async validateCanonicalWorkspacePath(
    canonicalWorkspaceRoot: string,
    absolutePath: string,
    requestedPath: string,
  ): Promise<
    | { kind: 'ok'; canonicalTargetPath: string }
    | { kind: 'error'; message: string }
  > {
    try {
      return {
        kind: 'ok',
        canonicalTargetPath: await this.resolveCanonicalTargetPath(
          canonicalWorkspaceRoot,
          absolutePath,
          requestedPath,
        ),
      }
    } catch (error) {
      return {
        kind: 'error',
        message: error instanceof Error ? error.message : String(error),
      }
    }
  }

  private async resolveCanonicalTargetPath(
    canonicalWorkspaceRoot: string,
    absolutePath: string,
    requestedPath: string,
  ): Promise<string> {
    let probePath = absolutePath
    const missingSuffix: string[] = []

    for (;;) {
      try {
        const canonicalBase = await fs.realpath(probePath)
        const canonicalTarget = path.resolve(canonicalBase, ...missingSuffix)
        if (!this.isWithinRoot(canonicalTarget, canonicalWorkspaceRoot)) {
          throw new Error(`Path is outside workspace: ${requestedPath}`)
        }
        return canonicalTarget
      } catch (error) {
        const err = error as NodeJS.ErrnoException
        if (err.code === 'ENOENT' || err.code === 'ENOTDIR') {
          if (probePath === canonicalWorkspaceRoot) {
            const candidate = path.resolve(canonicalWorkspaceRoot, ...missingSuffix)
            if (!this.isWithinRoot(candidate, canonicalWorkspaceRoot)) {
              throw new Error(`Path is outside workspace: ${requestedPath}`)
            }
            return candidate
          }

          missingSuffix.unshift(path.basename(probePath))
          const parentPath = path.dirname(probePath)
          if (parentPath === probePath) {
            throw err
          }
          probePath = parentPath
          continue
        }

        throw new Error(
          this.formatFsError(
            'Failed to canonicalize workspace path',
            absolutePath,
            error,
          ),
        )
      }
    }
  }

  private isWithinRoot(targetPath: string, rootPath: string): boolean {
    return isSameOrInsidePathForPlatform(targetPath, rootPath)
  }

  private isAbsoluteRequestPath(requestedPath: string): boolean {
    const pathApi = process.platform === 'win32' ? path.win32 : path
    return pathApi.isAbsolute(normalizeDriveRootPathForPlatform(requestedPath))
  }

  private isTildeRequestPath(requestedPath: string): boolean {
    return requestedPath === '~' || requestedPath.startsWith('~/') || requestedPath.startsWith('~\\')
  }

  private isRootedRequestPath(requestedPath: string): boolean {
    return this.isTildeRequestPath(requestedPath) || this.isAbsoluteRequestPath(requestedPath)
  }

  private isLocalMediaPreviewPath(filePath: string): boolean {
    return Boolean(
      this.detectVideoMimeType(filePath)
      || this.detectAudioMimeType(filePath)
      || this.detectImageMimeType(filePath),
    )
  }

  private normalizeRelativePath(filePath: string): string {
    if (!filePath || filePath === '.') return ''
    return filePath.split(path.sep).join('/')
  }

  private normalizeRequestedPath(filePath: string): string {
    if (!filePath) return ''
    return filePath.split(path.sep).join('/')
  }

  private scopeStatusEntries(
    entries: StatusEntry[],
    repoRoot: string,
    workDir: string,
  ): ScopedStatusEntry[] {
    const workDirFromRepo = this.normalizeRelativePath(path.relative(repoRoot, workDir))

    return entries.flatMap((entry) => {
      const scopedPath = this.rebaseRepoPathToWorkspacePath(entry.path, workDirFromRepo)
      if (scopedPath === null) {
        return []
      }

      const scopedOldPath = entry.oldPath
        ? this.rebaseRepoPathToWorkspacePath(entry.oldPath, workDirFromRepo)
        : undefined

      return [{
        repoPath: entry.path,
        repoOldPath: entry.oldPath,
        path: scopedPath,
        oldPath: scopedOldPath ?? undefined,
        status: entry.status,
        absolutePath: path.resolve(repoRoot, entry.path),
        canonicalWorkspaceRoot: workDir,
      }]
    })
  }

  private rebaseRepoPathToWorkspacePath(
    repoPath: string,
    workDirFromRepo: string,
  ): string | null {
    const normalizedRepoPath = this.normalizeRelativePath(repoPath)
    if (!workDirFromRepo) {
      return normalizedRepoPath
    }

    const rebasedPath = path.posix.relative(workDirFromRepo, normalizedRepoPath)
    if (
      !rebasedPath ||
      rebasedPath === '.' ||
      rebasedPath === '..' ||
      rebasedPath.startsWith('../')
    ) {
      return null
    }

    return rebasedPath
  }

  private toRepoRelativePath(
    repoRoot: string,
    canonicalTargetPath: string,
  ): string {
    return this.normalizeRelativePath(path.relative(repoRoot, canonicalTargetPath))
  }

  private detectLanguage(filePath: string): string {
    const ext = path.extname(filePath).slice(1).toLowerCase()
    return LANGUAGE_MAP[ext] || 'text'
  }

  private detectImageMimeType(filePath: string): string | null {
    const ext = path.extname(filePath).slice(1).toLowerCase()
    return IMAGE_MIME_BY_EXTENSION[ext] ?? null
  }

  private detectVideoMimeType(filePath: string): string | null {
    const ext = path.extname(filePath).slice(1).toLowerCase()
    return VIDEO_MIME_BY_EXTENSION[ext] ?? null
  }

  private detectAudioMimeType(filePath: string): string | null {
    const ext = path.extname(filePath).slice(1).toLowerCase()
    return AUDIO_MIME_BY_EXTENSION[ext] ?? null
  }

  private async safeStat(targetPath: string): Promise<WorkspaceStatResult> {
    try {
      return {
        kind: 'ok',
        stat: await fs.stat(targetPath),
      }
    } catch (error) {
      const err = error as NodeJS.ErrnoException
      if (err.code === 'ENOENT' || err.code === 'ENOTDIR') {
        return { kind: 'missing' }
      }
      return {
        kind: 'error',
        message: this.formatFsError('Failed to stat workspace path', targetPath, error),
      }
    }
  }

  private async getGitRepoInfo(workDir: string): Promise<GitRepoInfo> {
    const rootResult = await this.runGit(workDir, ['rev-parse', '--show-toplevel'])

    if (rootResult.code !== 0) {
      const stderr = rootResult.stderr.trim()
      if (stderr.includes('not a git repository')) {
        return { kind: 'not_git_repo' }
      }
      return {
        kind: 'error',
        message: this.formatGitError(
          'Failed to inspect git repository',
          ['rev-parse', '--show-toplevel'],
          workDir,
          rootResult,
        ),
      }
    }

    let repoRoot: string
    try {
      repoRoot = await fs.realpath(path.resolve(rootResult.stdout.trim()))
    } catch (error) {
      return {
        kind: 'error',
        message: this.formatFsError(
          'Failed to canonicalize git repository root',
          path.resolve(rootResult.stdout.trim()),
          error,
        ),
      }
    }
    const branchArgs = [
      'rev-parse',
      '--abbrev-ref',
      '--verify',
      '--quiet',
      'HEAD',
    ]
    const branchResult = await this.runGit(workDir, branchArgs)
    if (branchResult.timedOut || branchResult.errorCode || branchResult.maxBufferExceeded) {
      return {
        kind: 'error',
        message: this.formatGitError('Failed to inspect git HEAD', branchArgs, workDir, branchResult),
      }
    }

    let diffBase = 'HEAD'
    if (branchResult.code === 1) {
      // An unborn HEAD has no commit. Git supplies the empty tree's id for
      // this repository's object format without writing any object.
      const emptyTreeArgs = ['hash-object', '-t', 'tree', '/dev/null']
      const emptyTree = await this.runGit(workDir, emptyTreeArgs)
      const emptyTreeSha = emptyTree.stdout.trim()
      if (emptyTree.code !== 0 || !emptyTreeSha) {
        return { kind: 'error', message: this.formatGitError('Failed to resolve empty tree', emptyTreeArgs, workDir, emptyTree) }
      }
      diffBase = emptyTreeSha
    }

    return {
      kind: 'ok',
      repoRoot,
      diffBase,
      branch:
        branchResult.code === 0
          ? branchResult.stdout.trim() || null
          : null,
    }
  }

  private parseStatusPorcelain(
    stdout: string,
    completeRecordsOnly: boolean,
  ): { entries: StatusEntry[]; truncated: boolean } {
    const safeStdout = completeRecordsOnly
      ? (() => {
          const lastTerminator = stdout.lastIndexOf('\0')
          return lastTerminator >= 0 ? stdout.slice(0, lastTerminator + 1) : ''
        })()
      : stdout
    const parts = safeStdout.split('\0')
    const entries: StatusEntry[] = []
    let truncated = false

    for (let i = 0; i < parts.length; i++) {
      const record = parts[i]
      if (!record) continue

      const code = record.slice(0, 2)
      const rawPath = record.slice(3)
      const status = parseStatus(code)

      // `--untracked-files=normal` collapses untracked directories into `?? dir/` entries.
      // Never emit collapsed directory markers as clickable file changes; mark truncated instead.
      if (status === 'untracked' && rawPath.endsWith('/')) {
        truncated = true
        continue
      }

      const currentPath = this.normalizeRelativePath(rawPath)

      if (status === 'renamed' || status === 'copied') {
        const rawOldPath = parts[++i]
        if (!rawOldPath) {
          // A buffered 2MB truncation can split between the new and old NUL records.
          truncated = true
          break
        }
        const oldPath = this.normalizeRelativePath(rawOldPath)
        entries.push({
          path: currentPath,
          oldPath,
          code,
          status,
        })
        continue
      }

      entries.push({
        path: currentPath,
        code,
        status,
      })
    }

    return { entries, truncated }
  }

  private async getStatusEntries(
    workDir: string,
    options?: { pathspec?: string },
  ): Promise<{ kind: 'ok'; entries: StatusEntry[]; truncated?: boolean } | { kind: 'error'; message: string }> {
    const pathspecArgs = options?.pathspec ? ['--', options.pathspec] : []
    const args = ['status', '--porcelain=v1', '-z', '--untracked-files=all', ...pathspecArgs]
    const result = await this.runGit(workDir, args)

    if (result.code === 0) {
      const parsed = this.parseStatusPorcelain(result.stdout, false)
      return { kind: 'ok', entries: parsed.entries, truncated: parsed.truncated }
    }

    // Huge untracked trees can exceed MAX_GIT_BUFFER_BYTES (2MB) or timeout under
    // `--untracked-files=all`. Retry with `--untracked-files=normal` (collapsing
    // untracked directories) before gracefully falling back to buffered records.
    if (result.maxBufferExceeded || result.timedOut) {
      const fallbackArgs = ['status', '--porcelain=v1', '-z', '--untracked-files=normal', ...pathspecArgs]
      const fallback = await this.runGit(workDir, fallbackArgs)
      if (fallback.code === 0) {
        const parsed = this.parseStatusPorcelain(fallback.stdout, false)
        return { kind: 'ok', entries: parsed.entries, truncated: true }
      }
      if (fallback.maxBufferExceeded || fallback.timedOut) {
        const parsed = this.parseStatusPorcelain(fallback.stdout, true)
        return { kind: 'ok', entries: parsed.entries, truncated: true }
      }
      return {
        kind: 'error',
        message: this.formatGitError(
          'Failed to read git status',
          fallbackArgs,
          workDir,
          fallback,
        ),
      }
    }

    return {
      kind: 'error',
      message: this.formatGitError(
        'Failed to read git status',
        args,
        workDir,
        result,
      ),
    }
  }

  private async getUntrackedEntryStats(
    entry: ScopedStatusEntry,
    countLines: boolean,
  ): Promise<DiffStatsResult> {
    const validatedPath = await this.validateCanonicalWorkspacePath(
      entry.canonicalWorkspaceRoot,
      entry.absolutePath,
      entry.path,
    )
    if (validatedPath.kind === 'error') {
      return { kind: 'error', message: validatedPath.message }
    }
    if (!countLines) {
      return { kind: 'ok', additions: 0, deletions: 0 }
    }
    return this.getUntrackedStats(validatedPath.canonicalTargetPath)
  }

  private async getDiffStats(
    workDir: string,
    entry: ScopedStatusEntry,
  ): Promise<DiffStatsResult> {
    if (entry.status === 'untracked') {
      const validatedPath = await this.validateCanonicalWorkspacePath(
        entry.canonicalWorkspaceRoot,
        entry.absolutePath,
        entry.path,
      )
      if (validatedPath.kind === 'error') {
        return { kind: 'error', message: validatedPath.message }
      }

      return this.getUntrackedStats(validatedPath.canonicalTargetPath)
    }

    const result = await this.runGit(workDir, [
      'diff',
      '--numstat',
      '--find-renames',
      '--find-copies',
      'HEAD',
      '--',
      entry.repoPath,
    ])

    if (result.code !== 0) {
      return {
        kind: 'error',
        message: this.formatGitError(
          'Failed to read git diff stats',
          [
            'diff',
            '--numstat',
            '--find-renames',
            '--find-copies',
            'HEAD',
            '--',
            entry.repoPath,
          ],
          workDir,
          result,
        ),
      }
    }

    const line = result.stdout.trim().split('\n').find(Boolean)
    if (!line) {
      return {
        kind: 'ok',
        additions: 0,
        deletions: 0,
      }
    }

    const [additions, deletions] = line.split('\t')
    return {
      kind: 'ok',
      additions: additions === '-' ? 0 : parseInt(additions || '0', 10) || 0,
      deletions: deletions === '-' ? 0 : parseInt(deletions || '0', 10) || 0,
    }
  }

  private async getTrackedDiffStats(
    workDir: string,
    entries: ScopedStatusEntry[],
    diffBase: string,
  ): Promise<DiffStatsByRepoPathResult> {
    if (!entries.some((entry) => entry.status !== 'untracked')) {
      return { kind: 'ok', statsByRepoPath: new Map() }
    }

    const result = await this.runGit(workDir, [
      'diff',
      '--numstat',
      '--find-renames',
      '--find-copies',
      diffBase,
      '--',
    ])

    if (result.code !== 0 && !result.maxBufferExceeded && !result.timedOut) {
      return {
        kind: 'error',
        message: this.formatGitError(
          'Failed to read git diff stats',
          [
            'diff',
            '--numstat',
            '--find-renames',
            '--find-copies',
            diffBase,
            '--',
          ],
          workDir,
          result,
        ),
      }
    }

    const statsByRepoPath = new Map<string, { additions: number; deletions: number }>()
    const rawStdout = (result.maxBufferExceeded || result.timedOut) && !result.stdout.endsWith('\n')
      ? result.stdout.slice(0, Math.max(0, result.stdout.lastIndexOf('\n')))
      : result.stdout
    for (const line of rawStdout.trim().split('\n')) {
      if (!line) continue
      const [additions, deletions, repoPath] = line.split('\t')
      if (!repoPath) continue
      statsByRepoPath.set(this.normalizeRelativePath(repoPath), {
        additions: additions === '-' ? 0 : parseInt(additions || '0', 10) || 0,
        deletions: deletions === '-' ? 0 : parseInt(deletions || '0', 10) || 0,
      })
    }

    return {
      kind: 'ok',
      statsByRepoPath,
      ...(result.code !== 0 ? { truncated: true } : {}),
    }
  }

  private async getUntrackedStats(
    absolutePath: string,
  ): Promise<DiffStatsResult> {
    try {
      const stat = await fs.stat(absolutePath)
      if (!stat.isFile()) {
        return { kind: 'ok', additions: 0, deletions: 0 }
      }
      if (stat.size > MAX_UNTRACKED_STAT_BYTES) {
        return { kind: 'ok', additions: 0, deletions: 0 }
      }

      const content = await fs.readFile(absolutePath, 'utf8')
      return {
        kind: 'ok',
        additions: this.countTextLines(content),
        deletions: 0,
      }
    } catch (error) {
      return {
        kind: 'error',
        message: this.formatFsError(
          'Failed to read untracked workspace file',
          absolutePath,
          error,
        ),
      }
    }
  }

  private countTextLines(content: string): number {
    if (!content) return 0
    const lines = content.split(/\r\n|\r|\n/)
    if (lines[lines.length - 1] === '') {
      lines.pop()
    }
    return lines.length
  }

  private async runGitDiff(
    workDir: string,
    relativePath: string,
    diffBase: string,
  ): Promise<{ kind: 'ok'; diff: string } | { kind: 'error'; message: string }> {
    const result = await this.runGit(workDir, [
      'diff',
      '--no-ext-diff',
      '--binary',
      '--find-renames',
      '--find-copies',
      diffBase,
      '--',
      relativePath,
    ])

    if (result.code !== 0) {
      return {
        kind: 'error',
        message: this.formatGitError(
          'Failed to read git diff',
          [
            'diff',
            '--no-ext-diff',
            '--binary',
            '--find-renames',
            '--find-copies',
            diffBase,
            '--',
            relativePath,
          ],
          workDir,
          result,
        ),
      }
    }

    return { kind: 'ok', diff: result.stdout }
  }

  private async runGit(
    workDir: string,
    args: string[],
  ): Promise<GitCommandResult> {
    try {
      const result = await execFile('git', args, {
        cwd: workDir,
        timeout: GIT_TIMEOUT_MS,
        windowsHide: true,
        maxBuffer: MAX_GIT_BUFFER_BYTES,
        encoding: 'utf8',
      })

      return {
        stdout: result.stdout,
        stderr: result.stderr,
        code: 0,
      }
    } catch (error) {
      const err = error as NodeJS.ErrnoException & {
        stdout?: string | Buffer
        stderr?: string | Buffer
        code?: number | string
        killed?: boolean
        signal?: string | null
      }
      const errorCode = typeof err.code === 'string' ? err.code : undefined

      return {
        stdout:
          typeof err.stdout === 'string'
            ? err.stdout
            : Buffer.isBuffer(err.stdout)
              ? err.stdout.toString('utf8')
              : '',
        stderr:
          typeof err.stderr === 'string'
            ? err.stderr
            : Buffer.isBuffer(err.stderr)
              ? err.stderr.toString('utf8')
              : '',
        code: typeof err.code === 'number' ? err.code : 1,
        errorCode,
        maxBufferExceeded: errorCode === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER',
        timedOut: Boolean(err.killed && err.signal),
      }
    }
  }

  private async buildUntrackedDiff(
    absolutePath: string,
    relativePath: string,
  ): Promise<UntrackedDiffResult> {
    const stat = await this.safeStat(absolutePath)
    if (stat.kind === 'error') {
      return { kind: 'error', message: stat.message }
    }
    if (stat.kind === 'missing' || !stat.stat.isFile()) {
      return { kind: 'missing' }
    }

    let buffer: Buffer
    try {
      buffer = await fs.readFile(absolutePath)
    } catch (error) {
      return {
        kind: 'error',
        message: this.formatFsError(
          'Failed to read untracked workspace file',
          absolutePath,
          error,
        ),
      }
    }
    if (buffer.includes(0)) {
      return {
        kind: 'ok',
        diff: [
          `diff --git a/${relativePath} b/${relativePath}`,
          'new file mode 100644',
          `Binary files /dev/null and b/${relativePath} differ`,
          '',
        ].join('\n'),
      }
    }

    const content = buffer.toString('utf8')
    const lines = content.split(/\r\n|\r|\n/)
    if (lines[lines.length - 1] === '') {
      lines.pop()
    }

    const hunkLines = lines.map((line) => `+${line}`)
    if (hunkLines.length === 0) {
      hunkLines.push('+')
    }

    return {
      kind: 'ok',
      diff: [
        `diff --git a/${relativePath} b/${relativePath}`,
        'new file mode 100644',
        '--- /dev/null',
        `+++ b/${relativePath}`,
        `@@ -0,0 +1,${hunkLines.length} @@`,
        ...hunkLines,
        '',
      ].join('\n'),
    }
  }

  private formatFsError(
    prefix: string,
    targetPath: string,
    error: unknown,
  ): string {
    const err = error as NodeJS.ErrnoException
    const code = err.code ? `${err.code}: ` : ''
    return `${prefix} (${targetPath}): ${code}${err.message || 'unknown error'}`
  }

  private sanitizeGitErrorDetail(raw: string): string {
    const cleaned = raw.replace(/\0/g, ' ').trim()
    if (!cleaned) return ''
    if (cleaned.length <= MAX_GIT_ERROR_DETAIL_CHARS) return cleaned
    return `${cleaned.slice(0, MAX_GIT_ERROR_DETAIL_CHARS - 1)}…`
  }

  private formatGitError(
    prefix: string,
    args: string[],
    workDir: string,
    result: GitCommandResult,
  ): string {
    let detail: string
    if (result.maxBufferExceeded || result.errorCode === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER') {
      detail = `git output exceeded buffer limit (${MAX_GIT_BUFFER_BYTES} bytes)`
    } else if (result.timedOut) {
      detail = `git command timed out after ${GIT_TIMEOUT_MS}ms`
    } else {
      detail = this.sanitizeGitErrorDetail(result.stderr)
        || this.sanitizeGitErrorDetail(result.stdout)
        || 'unknown git failure'
    }
    return `${prefix} (git ${args.join(' ')} in ${workDir}): ${detail}`
  }
}
