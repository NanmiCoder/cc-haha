import { useCallback, useEffect, useMemo, useRef, useState, type MouseEvent } from 'react'
import { clearWindowSelection, useSelectionPopoverDismiss } from '@/hooks/useSelectionPopoverDismiss'
import { MarkdownRenderer } from '@/components/markdown/MarkdownRenderer'
import { createWorkspaceMarkdownAudioResolver, createWorkspaceMarkdownImageResolver } from '@/lib/markdownImages'
import { getServerBaseUrl } from '@/lib/desktopRuntime'
import { isRootedLocalPath } from '@/lib/handlePreviewLink'
import { openPreviewLink } from '@/lib/openPreviewLink'
import type { PreviewLinkTarget } from '@/lib/previewLinkRouter'
import type { FileLinkVerifier } from '@/lib/markdownAutolink'
import { peekWorkspaceFileStats, statWorkspacePaths } from '@/lib/workspaceFileStats'
import { FloatingSelectionMenu } from './FloatingSelectionMenu'
import {
  getLineRangeForText,
  getTextSelectionFromContainer,
  type FloatingSelectionMenuState,
  type WorkspaceTextSelection,
} from './textSelection'

const LINE_FRAGMENT_RE = /^#L\d+(?:-L?\d+)?$/
const HOME_RELATIVE_RE = /^~(?:[\\/]|$)/

function stripQueryAndNonLineFragment(raw: string): string {
  const hashIndex = raw.indexOf('#')
  const beforeHash = hashIndex >= 0 ? raw.slice(0, hashIndex) : raw
  const hash = hashIndex >= 0 ? raw.slice(hashIndex) : ''
  const withoutQuery = beforeHash.split('?')[0] ?? beforeHash
  return LINE_FRAGMENT_RE.test(hash) ? `${withoutQuery}${hash}` : withoutQuery
}

function isExplicitRelativePath(linkPath: string): boolean {
  const normalized = linkPath.replaceAll('\\', '/')
  return normalized === '.' || normalized === '..' || normalized.startsWith('./') || normalized.startsWith('../')
}

function resolveRelativeLinkPath(documentPath: string, linkPath: string): string {
  const normalizedLink = linkPath.replaceAll('\\', '/')
  if (
    !normalizedLink
    || normalizedLink.startsWith('#')
    || isRootedLocalPath(normalizedLink)
    || /^[a-z][a-z0-9+.-]*:/i.test(normalizedLink)
  ) {
    return linkPath
  }
  const normalizedDoc = documentPath.replaceAll('\\', '/')
  const lastSlash = normalizedDoc.lastIndexOf('/')
  const baseSegments = lastSlash >= 0 ? normalizedDoc.slice(0, lastSlash).split('/').filter(Boolean) : []
  const leadingSlash = normalizedDoc.startsWith('/')
  const drivePrefix = !leadingSlash && /^[A-Za-z]:/.test(baseSegments[0] ?? '') ? baseSegments.shift()! : null
  const homePrefix = !leadingSlash && !drivePrefix && baseSegments[0] === '~' ? baseSegments.shift()! : null
  const combined = [...baseSegments]
  for (const segment of normalizedLink.split('/')) {
    if (!segment || segment === '.') continue
    if (segment === '..') {
      if (combined.length > 0 && combined[combined.length - 1] !== '..') {
        combined.pop()
      } else if (!leadingSlash && !drivePrefix) {
        combined.push('..')
      }
      continue
    }
    combined.push(segment)
  }
  if (drivePrefix) return `${drivePrefix}/${combined.join('/')}`
  if (homePrefix) return combined.length > 0 ? `${homePrefix}/${combined.join('/')}` : homePrefix
  return leadingSlash ? `/${combined.join('/')}` : combined.join('/')
}

function candidatesForDocumentPath(documentPath: string, linkPath: string): string[] {
  const cleaned = stripQueryAndNonLineFragment(linkPath)
  if (
    !cleaned
    || cleaned.startsWith('#')
    || isRootedLocalPath(cleaned)
    || /^[a-z][a-z0-9+.-]*:/i.test(cleaned)
  ) {
    return [cleaned]
  }
  const docRelative = resolveRelativeLinkPath(documentPath, cleaned)
  if (isExplicitRelativePath(cleaned) || isRootedLocalPath(documentPath) || docRelative === cleaned) {
    return [docRelative]
  }
  // Unprefixed relative paths in nested in-workspace docs may refer either to a
  // sibling asset (`img/hero.png`) or to a workspace-root path (`src/server/index.ts`).
  return [docRelative, cleaned]
}

function createDocumentFileLinkVerifier(sessionId: string, documentPath: string): FileLinkVerifier {
  const candidateMap = (paths: string[]) => paths.flatMap((rawPath) => {
    const candidates = candidatesForDocumentPath(documentPath, rawPath)
      .filter((candidate) => Boolean(candidate) && !HOME_RELATIVE_RE.test(candidate))
    return candidates.length > 0 ? [[rawPath, candidates] as const] : []
  })
  const missingFrom = (
    entries: (readonly [string, string[]])[],
    stats: Map<string, { state: string } | null>,
  ) => new Set(
    entries
      .filter(([, candidates]) => candidates.every((candidate) => stats.get(candidate)?.state === 'missing'))
      .map(([rawPath]) => rawPath),
  )

  return {
    peekMissing(paths) {
      const entries = candidateMap(paths)
      const allCandidates = [...new Set(entries.flatMap(([, candidates]) => candidates))]
      if (allCandidates.length === 0) return new Set()
      const stats = peekWorkspaceFileStats(sessionId, allCandidates)
      return stats ? missingFrom(entries, stats) : undefined
    },
    async findMissing(paths) {
      const entries = candidateMap(paths)
      const allCandidates = [...new Set(entries.flatMap(([, candidates]) => candidates))]
      if (allCandidates.length === 0) return new Set()
      return missingFrom(entries, await statWorkspacePaths(sessionId, allCandidates))
    },
  }
}

export function MarkdownSurface({
  value,
  path,
  sessionId,
  workDir,
  onAddSelection,
}: {
  value: string
  path: string
  sessionId: string
  workDir?: string | null
  onAddSelection: (selection: WorkspaceTextSelection) => void
}) {
  const surfaceRef = useRef<HTMLDivElement>(null)
  const selectionMenuRef = useRef<HTMLButtonElement>(null)
  const [selectionMenu, setSelectionMenu] = useState<FloatingSelectionMenuState | null>(null)

  // The document is user-owned local content, so its images are trusted:
  // relative paths resolve against the file's directory (served sandboxed via
  // /preview-fs or /local-file) and remote URLs are left to CSP. Untrusted
  // assistant Markdown gets no resolver and keeps the blob:/data:-only policy.
  const resolveImageSrc = useMemo(
    () => createWorkspaceMarkdownImageResolver({
      baseUrl: getServerBaseUrl(),
      sessionId,
      filePath: path,
      workDir,
    }),
    [path, sessionId, workDir],
  )
  const resolveAudioSrc = useMemo(
    () => createWorkspaceMarkdownAudioResolver({
      baseUrl: getServerBaseUrl(),
      sessionId,
      filePath: path,
      workDir,
    }),
    [path, sessionId, workDir],
  )
  const fileLinkVerifier = useMemo(
    () => createDocumentFileLinkVerifier(sessionId, path),
    [path, sessionId],
  )

  const handleLinkClick = useCallback(
    (href: PreviewLinkTarget, event: MouseEvent<HTMLDivElement>): boolean => {
      if (typeof href === 'string') {
        const trimmed = href.trim()
        if (!trimmed || trimmed.startsWith('#')) return false
        if (/^[a-z][a-z0-9+.-]*:/i.test(trimmed) || isRootedLocalPath(trimmed)) {
          const handled = openPreviewLink(trimmed, sessionId)
          if (handled) event.preventDefault()
          return handled
        }
        const cleaned = stripQueryAndNonLineFragment(trimmed)
        const candidates = candidatesForDocumentPath(path, cleaned)
        if (candidates.length === 1) {
          const handled = openPreviewLink(candidates[0]!, sessionId)
          if (handled) event.preventDefault()
          return handled
        }
        const [docRelative, rootRelative] = candidates as [string, string]
        const cached = peekWorkspaceFileStats(sessionId, [docRelative, rootRelative])
        if (cached) {
          const chosen = cached.get(docRelative)?.state === 'file'
            ? docRelative
            : cached.get(rootRelative)?.state === 'file'
              ? rootRelative
              : docRelative
          const handled = openPreviewLink(chosen, sessionId)
          if (handled) event.preventDefault()
          return handled
        }
        event.preventDefault()
        void statWorkspacePaths(sessionId, [docRelative, rootRelative]).then((stats) => {
          const chosen = stats.get(docRelative)?.state === 'file'
            ? docRelative
            : stats.get(rootRelative)?.state === 'file'
              ? rootRelative
              : docRelative
          openPreviewLink(chosen, sessionId)
        })
        return true
      }

      const cleanedPath = stripQueryAndNonLineFragment(href.path)
      const candidates = candidatesForDocumentPath(path, cleanedPath)
      if (candidates.length === 1) {
        const handled = openPreviewLink({ ...href, path: candidates[0]! }, sessionId)
        if (handled) event.preventDefault()
        return handled
      }
      const [docRelative, rootRelative] = candidates as [string, string]
      const cached = peekWorkspaceFileStats(sessionId, [docRelative, rootRelative])
      if (cached) {
        const chosen = cached.get(docRelative)?.state === 'file'
          ? docRelative
          : cached.get(rootRelative)?.state === 'file'
            ? rootRelative
            : docRelative
        const handled = openPreviewLink({ ...href, path: chosen }, sessionId)
        if (handled) event.preventDefault()
        return handled
      }
      event.preventDefault()
      void statWorkspacePaths(sessionId, [docRelative, rootRelative]).then((stats) => {
        const chosen = stats.get(docRelative)?.state === 'file'
          ? docRelative
          : stats.get(rootRelative)?.state === 'file'
            ? rootRelative
            : docRelative
        openPreviewLink({ ...href, path: chosen }, sessionId)
      })
      return true
    },
    [path, sessionId],
  )

  useEffect(() => {
    setSelectionMenu(null)
  }, [value])

  const dismissSelectionMenu = useCallback(() => {
    setSelectionMenu(null)
  }, [])

  useSelectionPopoverDismiss({
    active: Boolean(selectionMenu),
    popoverRef: selectionMenuRef,
    onDismiss: dismissSelectionMenu,
  })

  const handleSelectionMouseUp = (event: MouseEvent<HTMLDivElement>) => {
    if (event.button !== 0 || event.ctrlKey) {
      setSelectionMenu(null)
      return
    }
    setSelectionMenu(getTextSelectionFromContainer(
      surfaceRef.current,
      (text) => getLineRangeForText(value, text),
      event,
    ))
  }

  const addCurrentSelectionToChat = () => {
    if (!selectionMenu) return
    onAddSelection({
      text: selectionMenu.text,
      startLine: selectionMenu.startLine,
      endLine: selectionMenu.endLine,
    })
    setSelectionMenu(null)
    clearWindowSelection()
  }

  return (
    <div
      ref={surfaceRef}
      data-workspace-scroll-surface=""
      className="min-h-0 flex-1 overflow-auto bg-[var(--color-surface)]"
      onMouseUp={handleSelectionMouseUp}
      onKeyDown={(event) => {
        if (event.key === 'Escape') setSelectionMenu(null)
      }}
    >
      <div className="mx-auto w-full max-w-[860px] px-6 py-5">
        <MarkdownRenderer
          content={value}
          variant="document"
          onLinkClick={handleLinkClick}
          fileLinkVerifier={fileLinkVerifier}
          resolveImageSrc={resolveImageSrc}
          resolveAudioSrc={resolveAudioSrc}
          className="workspace-markdown-preview prose-p:text-[14px] prose-p:leading-7 prose-h1:text-[22px] prose-h2:text-[18px] prose-h3:text-[15px] prose-code:text-[12px] prose-pre:my-4"
        />
      </div>
      <FloatingSelectionMenu selection={selectionMenu} onAdd={addCurrentSelectionToChat} popoverRef={selectionMenuRef} />
    </div>
  )
}
