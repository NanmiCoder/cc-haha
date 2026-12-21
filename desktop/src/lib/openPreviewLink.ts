import { handlePreviewLink, isAbsoluteLocalPath, isRootedLocalPath } from './handlePreviewLink'
import { getServerBaseUrl } from './desktopRuntime'
import { getDesktopHost } from './desktopHost'
import { isWithinWorkDir } from './assistantOutputTargets'
import { isWorkspaceAudioFile, isWorkspaceDocumentFile, isWorkspaceImageFile, isWorkspaceVideoFile } from './fileCapabilities'
import { useWorkspaceContentStore } from '../stores/workspaceContentStore'
import { useSessionStore } from '../stores/sessionStore'
import { useOpenTargetStore } from '../stores/openTargetStore'
import { DEFAULT_FILE_LINK_OPEN_MODE } from './openTargetPreferences'
import { sessionsApi } from '../api/sessions'
import { workspaceOpen } from './workspace/openTarget'
import {
  openLocalFileWithSystem,
  reportOpenFailure,
  resolveAbsoluteOpenPath,
  revealLocalFileInFileManager,
} from './systemFileOpen'
import { isWorkspaceFileMissing } from './workspaceFileStats'
import { getSideChatWorkDir, resolveWorkspaceSessionId } from './sideChatSessions'
import type { PreviewLinkTarget } from './previewLinkRouter'

/**
 * Cheap, synchronous guess at whether the workspace preview can reach this document.
 *
 * The file routes serve the session workdir and the roots registered for files a
 * turn changed; a document elsewhere (`~/thesis.docx`, another drive) would open
 * a tab that goes straight to a 403. A relative path is resolved against the
 * workdir by the server, which is reachable unless its `../` climbs out of the
 * workdir — `../shared/spec.pdf` is as far outside as its absolute form.
 *
 * This is only a string comparison, so a `false` is not final: the workdir the
 * server reports is canonical (`/private/tmp/app`), while the path in the chat is
 * whatever form the model wrote (`/tmp/app/report.pdf`). Symlinked folders, registered
 * access roots and a workdir that has not loaded yet all look "outside" here. Only
 * the server, which resolves real paths, can settle those — see
 * {@link documentReachableOnServer}.
 */
function documentReachableInWorkspace(path: string, workDir: string | undefined): boolean {
  if (!isRootedLocalPath(path)) return !workDir || isWithinWorkDir(resolveAbsoluteOpenPath(path, workDir), workDir)
  if (!workDir || !isAbsoluteLocalPath(path)) return false
  return isWithinWorkDir(path, workDir)
}

/**
 * Ask the server whether it will serve this document in the workspace. It resolves
 * real paths and registered roots, so it answers what the string check above cannot;
 * a refusal (403) or an unreachable server means "keep it with the system app".
 */
async function documentReachableOnServer(sessionId: string, path: string): Promise<boolean> {
  try {
    await sessionsApi.getWorkspaceFile(sessionId, path)
    return true
  } catch {
    return false
  }
}

/**
 * Route a clicked link the way the chat surface always has: a loopback URL opens
 * the workbench browser on the right, a workspace file opens its preview, and a
 * remote URL goes to the system browser.
 *
 * {@link handlePreviewLink} stays dependency-injected for testing; this is the
 * one place that binds it to the real stores, so the markdown body, the output
 * cards and the user prompt bubble cannot drift apart.
 *
 * Returns true when the link was handled (the caller should preventDefault).
 */
export function openPreviewLink(href: PreviewLinkTarget, sessionId: string): boolean {
  const workspaceSessionId = resolveWorkspaceSessionId(sessionId)
  const currentWorkDir = () => {
    const statusBySession = useWorkspaceContentStore.getState().statusBySession
    const fromStatus = statusBySession[workspaceSessionId]?.workDir
      ?? statusBySession[sessionId]?.workDir
    if (fromStatus) return fromStatus
    const fromSideChat = getSideChatWorkDir(sessionId)
    if (fromSideChat) return fromSideChat
    const sessions = useSessionStore.getState?.()?.sessions
    const session = Array.isArray(sessions)
      ? sessions.find((item) => item.id === workspaceSessionId || item.id === sessionId)
      : undefined
    return session?.workDir ?? session?.projectRoot ?? undefined
  }
  const openSystemFile = (path: string) => {
    const absolutePath = resolveAbsoluteOpenPath(path, currentWorkDir())
    void openLocalFileWithSystem(absolutePath).catch(() => reportOpenFailure(absolutePath))
  }
  const revealInFileManager = (path: string) => {
    const absolutePath = resolveAbsoluteOpenPath(path, currentWorkDir())
    void revealLocalFileInFileManager(absolutePath).catch(() => reportOpenFailure(absolutePath))
  }
  const fileLinkOpenMode = useOpenTargetStore.getState?.()?.fileLinkOpenMode ?? DEFAULT_FILE_LINK_OPEN_MODE

  return handlePreviewLink(href, {
    sessionId: workspaceSessionId,
    serverBaseUrl: getServerBaseUrl(),
    fileLinkOpenMode,
    openBrowser: (id, url) => { workspaceOpen.browser(id, url) },
    openFilePreview: (id, path, reveal) => {
      const openInWorkspace = () => {
        workspaceOpen.file(id, path, {
          ...(reveal ? { line: reveal.line, ...(reveal.column ? { column: reveal.column } : {}) } : {}),
        })
      }
      const route = () => {
        const needsWorkspaceReachabilityCheck =
          isWorkspaceDocumentFile(path)
          || isWorkspaceImageFile(path)
          || isWorkspaceVideoFile(path)
          || isWorkspaceAudioFile(path)
        if (!needsWorkspaceReachabilityCheck || documentReachableInWorkspace(path, currentWorkDir())) {
          openInWorkspace()
          return
        }
        void documentReachableOnServer(id, path).then((reachable) => {
          if (reachable) openInWorkspace()
          else openSystemFile(path)
        })
      }
      // A file that is not there gets no tab announcing so; the click says it
      // could not open the file, where the user is looking. A link the reply
      // just verified answers from memory, so the tab still opens at once.
      const missing = isWorkspaceFileMissing(id, path)
      if (typeof missing === 'boolean') {
        if (missing) reportOpenFailure(path)
        else route()
        return
      }
      void missing.then((isMissing) => {
        if (isMissing) reportOpenFailure(path)
        else route()
      })
    },
    openSystemFile,
    revealInFileManager,
    openExternal: (url) => {
      void getDesktopHost().shell.open(url)
        .catch(() => window.open(url, '_blank'))
    },
  })
}
