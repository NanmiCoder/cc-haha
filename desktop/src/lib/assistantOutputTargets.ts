import { resolveAssistantFileHref } from './assistantFileContext'
import { trimTrailingPunctuation } from './urlBoundary'
import {
  bareNameCandidates,
  findUnicodeExtensionNames,
  isLinkableFilePath,
  parseFilePathRef,
  splitTextByFilePaths,
} from './filePathBoundary'
import { isGeneratedArtifactFile, isOutputResourceFile, isShellProducedDeliverable } from './fileCapabilities'
import {
  isLocalAudioName,
  isMarkdownAudioDestination,
  normalizeMarkdownImageDestination,
} from './markdownImages'
import { classifyPreviewLink } from './previewLinkRouter'

export type AssistantOutputTargetKind =
  | 'local-html'
  | 'localhost-url'
  | 'image'
  | 'video'
  | 'markdown'
  | 'file'

export type AssistantOutputTargetSource =
  | 'markdown-link'
  | 'plain-url'
  | 'plain-path'
  | 'changed-file'

export type AssistantOutputTarget = {
  id: string
  kind: AssistantOutputTargetKind
  title: string
  subtitle?: string
  href: string
  normalizedPath?: string
  confidence: 'high'
  source: AssistantOutputTargetSource
  /** True for `![alt](...)` Markdown image embeds that MarkdownRenderer already renders inline. */
  isMarkdownImage?: boolean
  /**
   * Other names a bare prose mention may really be (`报告v2.docx` for `v2.docx`),
   * longest first, in the same directory. Text cannot choose between them; the
   * changed files or the disk can — see {@link useDiskConfirmedTargets}.
   */
  nameCandidates?: string[]
  /** Not to be shown until a changed file or the disk confirms one of its names. */
  awaitsConfirmation?: boolean
  /**
   * Named, but no changed file shows the turn wrote it. Not to be shown as an
   * output until the disk does — see {@link useTurnWrittenTargets}.
   */
  awaitsTurnWrite?: boolean
}

/** What a turn's checkpoint says about the files it could have produced. */
export type TurnOutputEvidence = {
  /**
   * The turn ran a tool whose writes the changed files may not list (a writing
   * shell command, an MCP tool). False means the changed files are the whole story.
   */
  unlistedWrites: boolean
  /** When the turn's prompt was recorded, epoch ms on the server's clock. */
  startedAt?: number
}

export type ExtractAssistantOutputTargetOptions = {
  workDir?: string | null
  limit?: number
  /**
   * The turn's REAL changed files (absolute paths from the turn checkpoint). When
   * provided, file chips are reconciled against this ground truth: a mentioned
   * file is corrected to the actual changed path (so `index.html` resolves to the
   * `todo-app/index.html` that was really written), and a mentioned source file
   * that the turn never changed is dropped instead of pointing at a non-existent
   * path. A mentioned *document deliverable* survives an unmatched lookup, because
   * the checkpoint cannot see files a shell command wrote.
   * Localhost URLs are unaffected. Omitted → fall back to text-only behavior;
   * an empty array provides no evidence for source-like mentions, but cannot disprove shell outputs.
   */
  changedFiles?: string[]
  /**
   * Whether generated artifacts from changedFiles may be appended when the prose
   * did not mention them. Reconciliation still runs when false. Defaults to true.
   */
  includeChangedFileFallback?: boolean
  /**
   * Also return names made only of CJK and an extension (`开题报告.docx`), marked
   * {@link AssistantOutputTarget.awaitsConfirmation}. Their text reads the same
   * as prose about formats (`后缀为.docx的文件`), so only a caller that confirms
   * them against the disk before showing them should ask. Defaults to false.
   */
  includeUnconfirmedNames?: boolean
  /**
   * Return only what the turn produced, for a caller presenting results as its
   * outputs. A mentioned file no changed file accounts for is dropped when the
   * turn could not have written it unseen, and otherwise marked
   * {@link AssistantOutputTarget.awaitsTurnWrite} for the disk to prove. A file
   * the reply merely talks about (a name quoted from a commit message) is not an
   * output. Omitted → every mention counts, as the inline galleries want.
   */
  outputEvidence?: Pick<TurnOutputEvidence, 'unlistedWrites'>
}

type FileTargetMatch = {
  kind: Exclude<AssistantOutputTargetKind, 'localhost-url'>
  normalizedPath: string
}

type LocalhostTargetMatch = {
  kind: 'localhost-url'
  href: string
}

export type AssistantOutputMention = {
  /** Parsed disk path before normalization, so explicit paths keep their identity. */
  path?: string
  key: string
  position: number
  order: number
  target: AssistantOutputTarget
}

type MarkdownLinkMatch = {
  title: string
  href: string
  isImage: boolean
  start: number
  end: number
}

type FencedCodeBlock = {
  start: number
  end: number
  contentStart: number
  text: string
}

type DirectoryTreeFileMatch = {
  href: string
  position: number
}

// Stays localhost-only on purpose: cards are for the dev server / local output,
// not for every remote link the assistant mentions. The tail is handed to the
// shared trimTrailingPunctuation, which knows the full CJK terminator set.
const localhostUrlPattern =
  /https?:\/\/(?:localhost|127\.0\.0\.1|\[::1\])(?::\d+)?(?:\/[^\s`"'<>，。；、）\])}]*)?/gi

export function extractAssistantOutputTargets(
  content: string,
  options: ExtractAssistantOutputTargetOptions = {},
): AssistantOutputTarget[] {
  const mentions = collectAssistantOutputMentions(content, options)
  return selectAssistantOutputTargets(mentions, options)
}

export function collectAssistantOutputMentions(
  content: string,
  options: Pick<ExtractAssistantOutputTargetOptions, 'workDir' | 'includeUnconfirmedNames'>,
): AssistantOutputMention[] {
  const workDir = options.workDir ? resolveFilePath(options.workDir) : null
  const candidates: AssistantOutputMention[] = []
  const markdownLinks = extractMarkdownLinks(content)
  const codeBlocks = extractFencedCodeBlocks(content)
  let order = 0

  const queueTarget = (target: AssistantOutputTarget, key: string, position: number, path?: string) => {
    candidates.push({
      key,
      position,
      path,
      order,
      target,
    })
    order += 1
  }

  for (const match of markdownLinks) {
    const authoredTitle = match.title
    const href = resolveAssistantFileHref(match.href, content)
    const localhostTarget = toLocalhostTarget(href)
    const parsedHref = classifyPreviewLink(match.href)
    const filePath = parsedHref.path && !match.href.startsWith('file://')
      ? resolveAssistantFileHref({ path: parsedHref.path }, content).path
      : href
    const fileTarget = toWorkspaceFileTarget(filePath, workDir)

    if (isInCodeBlock(match.start, codeBlocks)) {
      continue
    }

    // Keep audio embeds in mentions so useWorkspacePathAliases can probe and
    // repair workspace-prefixed paths (e.g. `project/outputs/clip.wav`); the
    // message component suppresses duplicate output cards for inline players.
    if (!authoredTitle && !(match.isImage && (fileTarget?.kind === 'image' || isLocalAudioName(filePath)))) {
      continue
    }

    if (localhostTarget) {
      queueTarget({
        id: createId(localhostTarget.kind, localhostTarget.href),
        kind: localhostTarget.kind,
        title: authoredTitle,
        href: localhostTarget.href,
        confidence: 'high',
        source: 'markdown-link',
      }, createLocalhostKey(localhostTarget.href), match.start)
      continue
    }

    if (!fileTarget) {
      continue
    }

    const title = authoredTitle || getBasename(fileTarget.normalizedPath)

    queueTarget({
      id: createId(fileTarget.kind, fileTarget.normalizedPath),
      kind: fileTarget.kind,
      title,
      subtitle: fileTarget.normalizedPath,
      href,
      normalizedPath: fileTarget.normalizedPath,
      confidence: 'high',
      source: 'markdown-link',
      ...(match.isImage ? { isMarkdownImage: true } : {}),
    }, createFileKey(fileTarget), match.start, filePath)
  }

  for (const match of content.matchAll(localhostUrlPattern)) {
    const position = match.index ?? 0

    if (isInMarkdownLink(position, markdownLinks)) {
      continue
    }

    if (isInCodeBlock(position, codeBlocks)) {
      continue
    }

    const href = trimTrailingPunctuation(match[0] ?? '')

    if (!href) {
      continue
    }

    queueTarget({
      id: createId('localhost-url', href),
      kind: 'localhost-url',
      title: href,
      href,
      confidence: 'high',
      source: 'plain-url',
    }, createLocalhostKey(href), position)
  }

  for (const treeMatch of extractDirectoryTreeFileMatches(codeBlocks)) {
    const fileTarget = toWorkspaceFileTarget(treeMatch.href, workDir)

    if (!fileTarget) {
      continue
    }

    queueTarget({
      id: createId(fileTarget.kind, fileTarget.normalizedPath),
      kind: fileTarget.kind,
      title: getBasename(fileTarget.normalizedPath),
      subtitle: fileTarget.normalizedPath,
      href: treeMatch.href,
      normalizedPath: fileTarget.normalizedPath,
      confidence: 'high',
      source: 'plain-path',
    }, createFileKey(fileTarget), treeMatch.position, treeMatch.href)
  }

  const queuePlainPath = (
    path: string,
    position: number,
    nameCandidates?: string[],
    awaitsConfirmation = false,
  ) => {
    const href = resolveAssistantFileHref(path, content)
    const fileTarget = toWorkspaceFileTarget(href, workDir)

    if (!fileTarget) {
      return
    }

    queueTarget({
      id: createId(fileTarget.kind, fileTarget.normalizedPath),
      kind: fileTarget.kind,
      title: getBasename(fileTarget.normalizedPath),
      subtitle: fileTarget.normalizedPath,
      href,
      normalizedPath: fileTarget.normalizedPath,
      confidence: 'high',
      source: 'plain-path',
      ...(nameCandidates?.length ? { nameCandidates } : {}),
      ...(awaitsConfirmation ? { awaitsConfirmation } : {}),
    }, createFileKey(fileTarget), position, href)
  }

  // A code span is bounded by its backticks, not by the sentence, so a name in
  // one is read whole — CJK included, as the rendered chip does. The prose scan
  // below leaves CJK out on purpose (`修改了lib/foo.ts` must not swallow the
  // verb), and run over `开题报告2.docx` it kept only `2.docx`.
  const codeSpans = extractInlineCodeSpans(content, codeBlocks)
  for (const span of codeSpans) {
    if (!span.ref || isInMarkdownLink(span.start, markdownLinks)) {
      continue
    }

    queuePlainPath(span.ref.path, span.start)
  }

  let plainTextPosition = 0
  let previousPathEnd = 0
  const pathRanges: Array<{ start: number; end: number }> = []
  for (const segment of splitTextByFilePaths(content)) {
    const position = plainTextPosition
    plainTextPosition += segment.value.length

    if (segment.type !== 'path') {
      continue
    }
    const floor = previousPathEnd
    previousPathEnd = position + segment.value.length
    pathRanges.push({ start: position, end: previousPathEnd })

    if (isInMarkdownLink(position, markdownLinks)) {
      continue
    }

    if (isInCodeBlock(position, codeBlocks)) {
      continue
    }

    if (codeSpans.some((span) => position >= span.start && position < span.end)) {
      continue
    }

    // Only a bare name is ambiguous at its edges; a path with a directory is not.
    const nameCandidates = /[\\/]/.test(segment.ref.path)
      ? undefined
      : bareNameCandidates(content, position, position + segment.ref.path.length, floor)
    queuePlainPath(segment.ref.path, position, nameCandidates)
  }

  if (options.includeUnconfirmedNames) {
    const overlaps = (start: number, end: number) => [...pathRanges, ...codeSpans]
      .some((range) => start < range.end && end > range.start)
    for (const name of findUnicodeExtensionNames(content)) {
      if (overlaps(name.start, name.end)) continue
      if (isInMarkdownLink(name.start, markdownLinks) || isInCodeBlock(name.start, codeBlocks)) continue

      const nameCandidates = /[\\/]/.test(name.ref.path)
        ? undefined
        : bareNameCandidates(content, name.start, name.start + name.ref.path.length, 0)
      queuePlainPath(name.ref.path, name.start, nameCandidates, true)
    }
  }

  candidates.sort((left, right) => {
    if (left.position !== right.position) {
      return left.position - right.position
    }

    return left.order - right.order
  })

  return candidates
}

/** Use the same confirmed identity for the player, file card, and its open actions. */
export function resolveAssistantOutputMentions(
  mentions: AssistantOutputMention[],
  aliases: ReadonlyMap<string, string>,
  pending: ReadonlySet<string>,
  workDir?: string,
): AssistantOutputMention[] {
  if (!aliases.size && !pending.size) return mentions
  return mentions.flatMap((mention) => {
    if (!mention.path) return [mention]
    if (pending.has(mention.path)) return []
    const corrected = aliases.get(mention.path)
    if (!corrected) return [mention]
    const target = mention.target
    return [{
      ...mention,
      key: `file:${target.kind}:${corrected}`,
      target: {
        ...target,
        id: createId(target.kind, corrected),
        // Preserve the confirmed identity through changed-file reconciliation.
        href: workDir ? resolveFilePath(corrected, workDir) : corrected,
        normalizedPath: corrected,
        subtitle: corrected,
      },
    }]
  })
}

export function selectAssistantOutputTargets(
  mentions: AssistantOutputMention[],
  options: ExtractAssistantOutputTargetOptions,
): AssistantOutputTarget[] {
  const limit = options.limit ?? 6
  const workDir = options.workDir ? resolveFilePath(options.workDir) : null
  const results: AssistantOutputTarget[] = []
  const seen = new Set<string>()
  for (const candidate of mentions) {
    if (options.changedFiles === undefined && results.length >= limit) break
    if (candidate.target.awaitsConfirmation && !options.includeUnconfirmedNames) continue
    if (seen.has(candidate.key)) continue
    seen.add(candidate.key)
    results.push(candidate.target)
  }

  if (options.changedFiles !== undefined) {
    return reconcileTargetsWithChangedFiles(
      results,
      options.changedFiles,
      workDir,
      limit,
      options.includeChangedFileFallback !== false,
      options.outputEvidence,
    )
  }

  // Without a checkpoint nothing vouches for any file; each one must be proven.
  const evidence = options.outputEvidence
  if (evidence) {
    return results.flatMap((target) => target.kind === 'localhost-url'
      ? [target]
      : evidence.unlistedWrites ? [{ ...target, awaitsTurnWrite: true }] : [])
  }

  return results
}

/** Markdown-authored images already have a position inside the prose. */
export function extractMarkdownImageSources(content: string): string[] {
  const codeBlocks = extractFencedCodeBlocks(content)
  return extractMarkdownLinks(content)
    .filter((match) => match.isImage && !isInCodeBlock(match.start, codeBlocks))
    .map((match) => match.href)
}

const HTML_AUDIO_BLOCK_RE = /<audio\b[^>]*>[\s\S]*?<\/audio>|<audio\b[^>]*>/gi
const HTML_TAG_SRC_RE = /\bsrc\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+))/i
const HTML_SOURCE_TAG_RE = /<source\b[^>]*>/gi

/**
 * Local audio sources rendered inline by MarkdownRenderer — both `![label](clip.wav)`
 * embeds and raw `<audio>` / `<audio><source>` tags outside code blocks/spans — so
 * callers can suppress duplicate output cards without hiding audio mentions from
 * workspace-alias resolution.
 */
export function extractMarkdownAudioSources(content: string): string[] {
  const codeBlocks = extractFencedCodeBlocks(content)
  const codeSpans = extractInlineCodeSpans(content, codeBlocks)
  const sources: string[] = []

  for (const match of extractMarkdownLinks(content)) {
    if (!match.isImage || isInCodeBlock(match.start, codeBlocks)) continue
    const normalized = normalizeMarkdownImageDestination(match.href)
    if (isMarkdownAudioDestination(normalized)) {
      sources.push(match.href)
    }
  }

  if (/<audio\b/i.test(content)) {
    for (const match of content.matchAll(HTML_AUDIO_BLOCK_RE)) {
      const start = match.index ?? 0
      if (isInCodeBlock(start, codeBlocks)) continue
      if (codeSpans.some((span) => start >= span.start && start < span.end)) continue
      const block = match[0]
      const openEnd = block.indexOf('>')
      const openTag = openEnd === -1 ? block : block.slice(0, openEnd + 1)
      const directSrc = HTML_TAG_SRC_RE.exec(openTag)
      const audioSrc = directSrc?.[1] ?? directSrc?.[2] ?? directSrc?.[3]
      if (audioSrc && isMarkdownAudioDestination(normalizeMarkdownImageDestination(audioSrc))) {
        sources.push(audioSrc)
        continue
      }
      for (const sourceTag of block.matchAll(HTML_SOURCE_TAG_RE)) {
        const nestedSrc = HTML_TAG_SRC_RE.exec(sourceTag[0])
        const candidate = nestedSrc?.[1] ?? nestedSrc?.[2] ?? nestedSrc?.[3]
        if (candidate && isMarkdownAudioDestination(normalizeMarkdownImageDestination(candidate))) {
          sources.push(candidate)
          break
        }
      }
    }
  }

  return sources
}

/**
 * Place a bare filename in the directory this turn actually wrote into.
 *
 * A deliverable is usually named without one — the prose says where the batch
 * went once ("都在 /private/tmp/three_docs/") and then lists basenames in a
 * table. Resolved against the work dir instead, every one of those points at a
 * file that is not there, and the card is dead on arrival.
 *
 * The changed files are the evidence: whatever the shell command wrote, it wrote
 * next to the script the turn also created. Only used when every changed file
 * agrees on one directory — with the turn spread across several there is nothing
 * to infer, and guessing would produce the same dead card less predictably.
 */
function anchorToChangedDirectory(mentioned: string, changedFiles: string[]): string {
  if (/[\\/]/.test(mentioned)) return mentioned

  const directories = new Set(changedFiles.map((file) => {
    const posix = toPosixPath(file)
    const cut = posix.lastIndexOf('/')
    return cut === -1 ? '' : posix.slice(0, cut)
  }))
  if (directories.size !== 1) return mentioned

  const [directory] = [...directories]
  return directory ? `${directory}/${mentioned}` : mentioned
}

/** Express a changed file relative to the work dir, when it lives inside one. */
function correctedChangedFilePath(changedFile: string, workDir: string | null): string {
  const resolved = resolveFilePath(changedFile)
  return workDir && isWithinWorkDir(resolved, workDir)
    ? relativeFilePath(workDir, resolved)
    : toPosixPath(changedFile)
}

/**
 * Re-anchor file chips onto the turn's real changed files. A mentioned file that
 * matches a changed file (by exact relative-path suffix, else by basename) is
 * rewritten to that real path. Uncorroborated source-like relative mentions are
 * omitted; explicit absolute identities and document/media outputs are retained
 * because shell writes are invisible to the checkpoint.
 * Localhost URLs pass through untouched.
 */
function reconcileTargetsWithChangedFiles(
  targets: AssistantOutputTarget[],
  changedFiles: string[],
  workDir: string | null,
  limit: number,
  includeChangedFileFallback: boolean,
  outputEvidence?: Pick<TurnOutputEvidence, 'unlistedWrites'>,
): AssistantOutputTarget[] {
  if (limit <= 0) return []

  const out: AssistantOutputTarget[] = []
  const seen = new Set<string>()

  for (const target of targets) {
    if (target.kind === 'localhost-url') {
      out.push(target)
      if (out.length >= limit) break
      continue
    }

    const mentioned = target.normalizedPath ?? target.href
    // An authored absolute path (including an explicit prose root) is identity,
    // not a basename hint: it matches only the very same changed file. A
    // checkpoint cannot disprove a shell-created output.
    // normalizedPath is already decoded and may be workspace-relative. Rebuild
    // identity from it, never from the original URL-encoded authored href.
    const explicitPath = isAbsoluteFilePath(target.href)
      ? resolveFilePath(mentioned, workDir ?? '/')
      : null
    // The longer reading of an ambiguous name wins when the turn really wrote it
    // (`报告v2.docx`, not the `v2.docx` the prose scan settled on).
    const match = explicitPath
      ? findSameChangedFile(explicitPath, changedFiles)
      : [...(target.nameCandidates ?? []), mentioned]
        .sort((left, right) => getBasename(right).length - getBasename(left).length)
        .map((name) => matchChangedFile(name, changedFiles))
        .find(Boolean) ?? null
    // Checkpoints record editing tools, not arbitrary shell output. Explicit
    // identities and document/media deliverables survive absent evidence; bare
    // source-like mentions still need corroboration to avoid resource-strip noise.
    if (!match && !explicitPath && !isShellProducedDeliverable(mentioned)
      && target.kind !== 'video' && !/\.(?:mp3|wav|m4a|flac|aac|ogg|opus)$/i.test(mentioned)) {
      continue
    }
    // That exemption exists for writes the checkpoint cannot see. A turn that ran
    // nothing able to make one has no unseen output; the name is only quoted.
    if (!match && outputEvidence && !outputEvidence.unlistedWrites) {
      continue
    }

    const corrected = explicitPath
      ? explicitPath
      : match
        ? correctedChangedFilePath(match, workDir)
        : correctedChangedFilePath(anchorToChangedDirectory(mentioned, changedFiles), workDir)

    const key = `${target.kind}:${resolveFilePath(corrected, workDir ?? '/')}`
    if (seen.has(key)) {
      continue
    }
    seen.add(key)

    const { nameCandidates, awaitsConfirmation, ...rest } = target
    out.push({
      ...rest,
      id: createId(target.kind, corrected),
      ...(target.source === 'plain-path' ? { title: getBasename(corrected) } : {}),
      href: corrected,
      normalizedPath: corrected,
      subtitle: corrected,
      // A changed-file match is settled; only an unmatched guess stays open.
      ...(!match && nameCandidates ? { nameCandidates } : {}),
      ...(!match && awaitsConfirmation ? { awaitsConfirmation } : {}),
      ...(!match && outputEvidence ? { awaitsTurnWrite: true } : {}),
    })
    if (out.length >= limit) break
  }

  if (!includeChangedFileFallback) return out

  // A generated document is still a deliverable when the assistant forgets to
  // repeat its path in the final prose. The checkpoint is upstream identity:
  // unlike text extraction, it tells us which path this turn actually wrote.
  for (const changedFile of changedFiles) {
    if (out.length >= limit) break
    if (!isGeneratedArtifactFile(changedFile)) continue

    const corrected = correctedChangedFilePath(changedFile, workDir)
    const kind = classifyFileTarget(corrected) ?? 'file'
    const key = `${kind}:${resolveFilePath(corrected, workDir ?? '/')}`
    if (seen.has(key)) continue
    seen.add(key)

    out.push({
      id: createId(kind, corrected),
      kind,
      title: getBasename(corrected),
      subtitle: corrected,
      href: corrected,
      normalizedPath: corrected,
      confidence: 'high',
      source: 'changed-file',
    })
  }

  return out
}

function findSameChangedFile(absolutePath: string, changedFiles: string[]): string | null {
  const identity = absolutePath.toLowerCase()
  return changedFiles.find((file) => resolveFilePath(file).toLowerCase() === identity) ?? null
}

/**
 * Resolve a mentioned (often relative or bare) path against the turn's absolute
 * changed-file list. Prefer an unambiguous relative-suffix match, then fall back
 * to an unambiguous basename match. Ambiguous matches return null (we'd rather
 * keep the original text path than guess wrong).
 */
function matchChangedFile(mentioned: string, changedFiles: string[]): string | null {
  const normalized = toPosixPath(mentioned).replace(/^\.?\//, '').toLowerCase()
  if (!normalized) {
    return null
  }
  const basename = normalized.split('/').pop() ?? normalized

  const suffixMatches = changedFiles.filter((file) => {
    const normalizedFile = toPosixPath(file).toLowerCase()
    return normalizedFile === normalized || normalizedFile.endsWith(`/${normalized}`)
  })
  if (suffixMatches.length === 1) {
    return suffixMatches[0]!
  }
  if (suffixMatches.length > 1) {
    return null
  }

  const basenameMatches = changedFiles.filter(
    (file) => getBasename(file).toLowerCase() === basename,
  )
  if (basenameMatches.length === 1) {
    return basenameMatches[0]!
  }

  return null
}

function toWorkspaceFileTarget(candidate: string, workDir: string | null): FileTargetMatch | null {
  if (!candidate || candidate.startsWith('file://') || isExternalUrl(candidate)) {
    return null
  }

  const kind = classifyFileTarget(candidate)

  if (!kind) {
    return null
  }

  if (isAbsoluteFilePath(candidate)) {
    const absoluteCandidate = resolveFilePath(candidate)
    return {
      kind,
      normalizedPath: workDir && isWithinWorkDir(absoluteCandidate, workDir)
        ? relativeFilePath(workDir, absoluteCandidate)
        : absoluteCandidate,
    }
  }

  const baseDir = workDir ?? '.'
  const resolvedCandidate = resolveFilePath(candidate, baseDir)

  if (workDir && !isWithinWorkDir(resolvedCandidate, workDir)) {
    return null
  }

  const normalizedPath = workDir
    ? relativeFilePath(workDir, resolvedCandidate)
    : normalizeFilePath(candidate)

  if (!normalizedPath || normalizedPath === '.' || normalizedPath.startsWith('../')) {
    return null
  }

  return {
    kind,
    normalizedPath,
  }
}

function classifyFileTarget(candidate: string): FileTargetMatch['kind'] | null {
  const extension = getExtension(candidate).toLowerCase()

  if (extension === '.html' || extension === '.htm') {
    return 'local-html'
  }

  if (extension === '.md' || extension === '.markdown') {
    return 'markdown'
  }

  if (['.png', '.jpg', '.jpeg', '.gif', '.webp', '.svg'].includes(extension)) {
    return 'image'
  }

  if (['.mp4', '.webm', '.mov', '.m4v'].includes(extension)) {
    return 'video'
  }

  if (isLinkableFilePath(candidate) && isOutputResourceFile(candidate)) {
    return 'file'
  }

  return null
}

function toLocalhostTarget(candidate: string): LocalhostTargetMatch | null {
  const href = trimTrailingPunctuation(candidate)

  if (!localhostUrlPattern.test(href) || localhostUrlPattern.lastIndex !== href.length) {
    localhostUrlPattern.lastIndex = 0
    return null
  }

  localhostUrlPattern.lastIndex = 0

  return {
    kind: 'localhost-url',
    href,
  }
}

function isExternalUrl(candidate: string): boolean {
  return /^[a-z][a-z0-9+.-]*:\/\//i.test(candidate)
}

/** Whether an absolute path sits inside `workDir` (drive-letter and case aware). */
export function isWithinWorkDir(candidatePath: string, workDir: string): boolean {
  const relativePath = relativeFilePath(workDir, candidatePath)

  return relativePath === '' || (!relativePath.startsWith('..') && !isAbsoluteFilePath(relativePath))
}

function toPosixPath(value: string): string {
  return value.replace(/\\/g, '/')
}

function extractMarkdownLinks(content: string): MarkdownLinkMatch[] {
  const matches: MarkdownLinkMatch[] = []

  for (let index = 0; index < content.length; index += 1) {
    if (content[index] !== '[') {
      continue
    }

    const labelEnd = content.indexOf(']', index + 1)

    if (labelEnd === -1 || content[labelEnd + 1] !== '(') {
      continue
    }

    // Linked image syntax (`[![badge](img.png)](url)`) has an inner `[` before
    // the first `]`; skip the outer `[` so the loop parses the inner `![badge](img.png)`
    // with `isImage: true`.
    if (content.slice(index + 1, labelEnd).includes('[')) {
      continue
    }

    const destinationEnd = findMarkdownDestinationEnd(content, labelEnd + 2)

    if (destinationEnd === -1) {
      continue
    }

    const title = content.slice(index + 1, labelEnd).trim()
    const rawDestination = content.slice(labelEnd + 2, destinationEnd)
    const href = normalizeMarkdownDestination(rawDestination)
    const isImage = content[index - 1] === '!'

    matches.push({
      title,
      href,
      isImage,
      start: isImage ? index - 1 : index,
      end: destinationEnd + 1,
    })

    index = destinationEnd
  }

  return matches
}

function findMarkdownDestinationEnd(content: string, start: number): number {
  let inAngleBrackets = false

  for (let index = start; index < content.length; index += 1) {
    const character = content[index]

    if (character === '<') {
      inAngleBrackets = true
      continue
    }

    if (character === '>' && inAngleBrackets) {
      inAngleBrackets = false
      continue
    }

    if (character === ')' && !inAngleBrackets) {
      return index
    }
  }

  return -1
}

function normalizeMarkdownDestination(destination: string): string {
  let normalized = destination.trim()
  const titleMatch = normalized.match(
    /^(.*\S)\s+(?:"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|\((?:[^)\\]|\\.)*\))\s*$/,
  )
  if (titleMatch?.[1]) {
    normalized = titleMatch[1].trim()
  }

  if (normalized.startsWith('<') && normalized.endsWith('>')) {
    normalized = normalized.slice(1, -1).trim()
  }

  const lineSuffixMatch = normalized.match(/^(.*\.(?:html?|md|markdown|png|jpe?g|gif|webp|svg|mp4|webm|mov|m4v)):\d+$/i)
  const lineSuffixedPath = lineSuffixMatch?.[1]

  if (lineSuffixedPath && !isExternalUrl(lineSuffixedPath)) {
    normalized = lineSuffixedPath
  }

  return trimTrailingPunctuation(normalized)
}

type InlineCodeSpan = {
  start: number
  end: number
  ref: ReturnType<typeof parseFilePathRef>
}

/** Keep every span's bounds so the prose scan cannot turn part of its content into a file. */
function extractInlineCodeSpans(content: string, codeBlocks: FencedCodeBlock[]): InlineCodeSpan[] {
  const spans: InlineCodeSpan[] = []

  for (const match of content.matchAll(/(?<!`)`([^`\n]+)`(?!`)/g)) {
    const start = match.index ?? 0
    if (isInCodeBlock(start, codeBlocks)) {
      continue
    }

    const ref = parseFilePathRef(match[1] ?? '')
    spans.push({ start, end: start + match[0].length, ref })
  }

  return spans
}

function isInMarkdownLink(position: number, markdownLinks: MarkdownLinkMatch[]): boolean {
  return markdownLinks.some((link) => position >= link.start && position < link.end)
}

function isInCodeBlock(position: number, codeBlocks: FencedCodeBlock[]): boolean {
  return codeBlocks.some((block) => position >= block.start && position < block.end)
}

function extractFencedCodeBlocks(content: string): FencedCodeBlock[] {
  const blocks: FencedCodeBlock[] = []
  const lines = content.match(/[^\n]*\n|[^\n]+$/g) ?? []
  let offset = 0
  let active:
    | { marker: '```' | '~~~'; start: number; contentStart: number }
    | null = null

  for (const line of lines) {
    const trimmed = line.trimStart()

    if (!active && (trimmed.startsWith('```') || trimmed.startsWith('~~~'))) {
      active = {
        marker: trimmed.startsWith('```') ? '```' : '~~~',
        start: offset,
        contentStart: offset + line.length,
      }
      offset += line.length
      continue
    }

    if (active && trimmed.startsWith(active.marker)) {
      blocks.push({
        start: active.start,
        end: offset + line.length,
        contentStart: active.contentStart,
        text: content.slice(active.contentStart, offset),
      })
      active = null
    }

    offset += line.length
  }

  return blocks
}

function extractDirectoryTreeFileMatches(codeBlocks: FencedCodeBlock[]): DirectoryTreeFileMatch[] {
  const matches: DirectoryTreeFileMatch[] = []

  for (const block of codeBlocks) {
    matches.push(...extractDirectoryTreeFileMatchesFromBlock(block))
  }

  return matches
}

function extractDirectoryTreeFileMatchesFromBlock(block: FencedCodeBlock): DirectoryTreeFileMatch[] {
  const matches: DirectoryTreeFileMatch[] = []
  const lines = block.text.match(/[^\n]*\n|[^\n]+$/g) ?? []
  const directoryStack: string[] = []
  let rootPath: string | null = null
  let offset = 0

  for (const line of lines) {
    const trimmed = line.trim()

    if (!rootPath) {
      const rootMatch = trimmed.match(/^((?:\/|[A-Za-z]:\/).*[\\/])$/)
      if (rootMatch) {
        rootPath = normalizeFilePath(rootMatch[1] ?? '')
      }
      offset += line.length
      continue
    }

    const entryMatch = line.match(/^(\s*)(?:[│|]\s*)*[├└]──\s+(.+?)\s*$/u)
    if (!entryMatch) {
      offset += line.length
      continue
    }

    const rawPrefix = entryMatch[1] ?? ''
    const level = Math.floor(rawPrefix.replace(/[│|]/g, ' ').length / 4)
    const entryName = stripTreeEntryComment(entryMatch[2] ?? '')

    if (!entryName || entryName === '.' || entryName === '..') {
      offset += line.length
      continue
    }

    if (entryName.endsWith('/')) {
      directoryStack[level] = entryName.replace(/\/+$/g, '')
      directoryStack.length = level + 1
      offset += line.length
      continue
    }

    const relativeSegments = [...directoryStack.slice(0, level), entryName]
    const href = resolveFilePath(relativeSegments.join('/'), rootPath)
    if (classifyFileTarget(href)) {
      matches.push({
        href,
        position: block.contentStart + offset,
      })
    }

    offset += line.length
  }

  return matches
}

function stripTreeEntryComment(value: string): string {
  return value.replace(/\s+#.*$/g, '').trim()
}

function createFileKey(target: FileTargetMatch): string {
  return `file:${target.kind}:${target.normalizedPath}`
}

function createLocalhostKey(href: string): string {
  return `url:${href}`
}

function createId(kind: AssistantOutputTargetKind, value: string): string {
  return `${kind}:${value}`
}

function isAbsoluteFilePath(value: string): boolean {
  return value.startsWith('/') || /^[A-Za-z]:\//.test(toPosixPath(value))
}

function normalizeFilePath(value: string): string {
  const slashed = toPosixPath(value)
  const { prefix, segments } = splitFilePath(slashed)
  const normalizedSegments: string[] = []

  for (const segment of segments) {
    if (!segment || segment === '.') {
      continue
    }

    if (segment === '..') {
      const previous = normalizedSegments[normalizedSegments.length - 1]

      if (previous && previous !== '..') {
        normalizedSegments.pop()
      } else if (!prefix) {
        normalizedSegments.push('..')
      }

      continue
    }

    normalizedSegments.push(segment)
  }

  if (!prefix && normalizedSegments.length === 0) {
    return '.'
  }

  if (normalizedSegments.length === 0) {
    return prefix
  }

  return `${prefix}${normalizedSegments.join('/')}`
}

function resolveFilePath(value: string, baseDir = '/'): string {
  if (isAbsoluteFilePath(value)) {
    return normalizeFilePath(value)
  }

  const normalizedBaseDir = normalizeFilePath(baseDir)
  const separator = normalizedBaseDir === '/' || normalizedBaseDir.endsWith('/') ? '' : '/'

  return normalizeFilePath(`${normalizedBaseDir}${separator}${value}`)
}

function relativeFilePath(from: string, to: string): string {
  const fromParts = splitFilePath(normalizeFilePath(from))
  const toParts = splitFilePath(normalizeFilePath(to))

  if (fromParts.prefix.toLowerCase() !== toParts.prefix.toLowerCase()) {
    return normalizeFilePath(to)
  }

  let sharedLength = 0

  while (
    sharedLength < fromParts.segments.length &&
    sharedLength < toParts.segments.length &&
    arePathSegmentsEqual(
      fromParts.segments[sharedLength],
      toParts.segments[sharedLength],
      fromParts.prefix,
    )
  ) {
    sharedLength += 1
  }

  const parentSegments = Array.from(
    { length: fromParts.segments.length - sharedLength },
    () => '..',
  )
  const childSegments = toParts.segments.slice(sharedLength)

  return [...parentSegments, ...childSegments].join('/')
}

function getExtension(value: string): string {
  const basename = getBasename(value)
  const extensionIndex = basename.lastIndexOf('.')

  if (extensionIndex <= 0) {
    return ''
  }

  return basename.slice(extensionIndex)
}

function getBasename(value: string): string {
  const normalized = toPosixPath(value).replace(/\/+$/g, '')
  const segments = normalized.split('/')

  return segments[segments.length - 1] || ''
}

function splitFilePath(value: string): { prefix: string, segments: string[] } {
  const slashed = toPosixPath(value)

  if (slashed.startsWith('/')) {
    return {
      prefix: '/',
      segments: slashed.slice(1).split('/').filter(Boolean),
    }
  }

  const driveMatch = slashed.match(/^([A-Za-z]:)\/?(.*)$/)

  if (driveMatch) {
    const drivePrefix = driveMatch[1] ?? ''
    const driveSegments = driveMatch[2] ?? ''

    return {
      prefix: `${drivePrefix}/`,
      segments: driveSegments.split('/').filter(Boolean),
    }
  }

  return {
    prefix: '',
    segments: slashed.split('/').filter(Boolean),
  }
}

function arePathSegmentsEqual(left: string | undefined, right: string | undefined, prefix: string): boolean {
  if (!left || !right) {
    return left === right
  }

  if (/^[A-Za-z]:\/$/.test(prefix)) {
    return left.toLowerCase() === right.toLowerCase()
  }

  return left === right
}
