import { useMemo } from 'react'
import { AssistantOutputTargetCard } from '@/components/chat/AssistantOutputTargetCard'
import { selectAssistantOutputTargets, collectAssistantOutputMentions, type AssistantOutputMention } from '../../lib/assistantOutputTargets'
import { isAbsoluteLocalPath } from '../../lib/handlePreviewLink'
import { isWorkspaceVideoFile } from '../../lib/fileCapabilities'
import { useFileLinkVerification } from '@/hooks/useFileLinkVerification'
import { createWorkspaceFileLinkVerifier } from '@/lib/workspaceFileStats'

function filePathComparisonKey(filePath: string): string {
  const normalized = filePath.trim().replaceAll('\\', '/')
  const isWindowsPath = /^[A-Za-z]:\//.test(normalized) || normalized.startsWith('//')
  return isWindowsPath ? normalized.toLocaleLowerCase('en-US') : normalized
}

function targetPathComparisonKey(filePath: string, workDir?: string | null): string {
  if (isAbsoluteLocalPath(filePath) || !workDir) return filePathComparisonKey(filePath)
  return filePathComparisonKey(
    `${workDir.replace(/[\\/]+$/, '')}/${filePath.replace(/^[\\/]+/, '')}`,
  )
}

function isMentionedAbsoluteVideo(text: string, filePath: string): boolean {
  if (!isAbsoluteLocalPath(filePath) || !isWorkspaceVideoFile(filePath)) return false

  const normalizedPath = filePath.replaceAll('\\', '/')
  const normalizedText = text.replaceAll('\\', '/')
  const isWindowsPath = /^[A-Za-z]:\//.test(normalizedPath)
  return isWindowsPath
    ? normalizedText.toLocaleLowerCase('en-US').includes(normalizedPath.toLocaleLowerCase('en-US'))
    : normalizedText.includes(normalizedPath)
}

type GalleryVideo = {
  name: string
  href: string
}

type Props = {
  text: string
  /**
   * Required to verify workspace paths and route clicks to the session's
   * right-side workspace preview. When absent (e.g. tool-log usage) nothing
   * renders — we deliberately keep media cards out of tool logs.
   */
  sessionId?: string
  workDir?: string | null
  mentions?: AssistantOutputMention[]
  changedFiles?: string[]
}

/**
 * Renders AI-output video paths (mp4/webm/mov/m4v) as clickable output cards
 * that open the video in the right-side workspace preview pane rather than
 * embedding heavy `<video>` players inline inside the chat stream.
 */
export function InlineVideoGallery({ text, sessionId, workDir, mentions, changedFiles }: Props) {
  const videos = useMemo<GalleryVideo[]>(() => {
    if (!sessionId) {
      return []
    }

    // An empty changedFiles only means "no TRACKED file changed" (Bash writes are
    // invisible to the checkpoint), so it is treated as "no evidence" and falls
    // back to text-only extraction instead of filtering every mention away.
    const changedFileEvidence =
      changedFiles !== undefined && changedFiles.length === 0 ? undefined : changedFiles

    const targets = selectAssistantOutputTargets(
      mentions ?? collectAssistantOutputMentions(text, { workDir }),
      { workDir, changedFiles: changedFileEvidence },
    ).filter(
      (target) => target.kind === 'video',
    )
    const representedPathKeys = new Set(
      targets.map((target) =>
        targetPathComparisonKey(target.normalizedPath ?? target.href, workDir)
      ),
    )
    const seenKeys = new Set<string>()
    const result: GalleryVideo[] = []

    for (const filePath of changedFiles ?? []) {
      if (
        !isMentionedAbsoluteVideo(text, filePath) ||
        representedPathKeys.has(filePathComparisonKey(filePath))
      ) {
        continue
      }

      const key = filePathComparisonKey(filePath)
      if (seenKeys.has(key)) continue
      seenKeys.add(key)
      result.push({ name: filePath.split(/[\\/]/).pop() ?? filePath, href: filePath })
    }

    for (const target of targets) {
      const relPath = target.normalizedPath ?? target.href
      const key = targetPathComparisonKey(relPath, workDir)
      if (seenKeys.has(key)) {
        continue
      }
      seenKeys.add(key)
      result.push({ name: relPath.split(/[\\/]/).pop() ?? relPath, href: relPath })
    }

    return result
  }, [changedFiles, mentions, sessionId, text, workDir])

  const paths = useMemo(() => videos.map((video) => video.href), [videos])
  const verifier = useMemo(
    () => (sessionId && paths.length > 0 ? createWorkspaceFileLinkVerifier(sessionId, (path) => path) : undefined),
    [paths.length, sessionId],
  )
  const missing = useFileLinkVerification(verifier, paths)

  if (!sessionId || videos.length === 0 || !missing) return null

  const visibleVideos = videos.filter((video) => !missing.has(video.href))
  if (visibleVideos.length === 0) return null

  return (
    <div className="mt-3 flex flex-col gap-2">
      {visibleVideos.map((video) => (
        <AssistantOutputTargetCard
          key={`${sessionId}|${video.href}`}
          target={{
            id: `video:${video.href}`,
            kind: 'video',
            title: video.name,
            href: video.href,
            normalizedPath: video.href,
            confidence: 'high',
            source: 'plain-path',
          }}
          sessionId={sessionId}
          workDir={workDir ?? undefined}
        />
      ))}
    </div>
  )
}
