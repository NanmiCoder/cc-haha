import {
  buildInstallerMenuItems,
  buildOpenWithItems,
  type OpenWithContext,
  type OpenWithDeps,
  type OpenWithItem,
} from './openWithItems'
import { openWithContextForHref } from './openWithContextForHref'
import { getServerBaseUrl } from './desktopRuntime'
import { getDesktopHost } from './desktopHost'
import { copyTextToClipboard } from './clipboard'
import { useUIStore } from '../stores/uiStore'
import { sessionsApi } from '../api/sessions'
import type { OpenTarget } from '../stores/openTargetStore'
import { workspaceOpen } from './workspace/openTarget'
import { useOpenTargetStore } from '../stores/openTargetStore'
import { reportOpenFailure, resolveAbsoluteOpenPath } from './systemFileOpen'
import { getSideChatWorkDir, resolveWorkspaceSessionId } from './sideChatSessions'
import { installerMenuPath, type PreviewLinkTarget } from './previewLinkRouter'

type Translate = (key: string, vars?: Record<string, string>) => string

/**
 * Bind {@link OpenWithDeps} to the real stores, once.
 *
 * Same reasoning as `openPreviewLink`: the chat body, the output cards and the
 * workspace file tree all build this menu, and three hand-copied dependency
 * objects is how they drift. Anything added here — the copy entries, say —
 * shows up in all three at once.
 *
 * Only the dependency wiring is shared, not how `targets` are fetched: the file
 * tree already has them from a selector and must stay synchronous so its menu
 * does not render a frame short.
 */
export type OpenWithMenuOptions = {
  sessionId: string
  t: Translate
  /**
   * Set where the surrounding menu already offers one — the workspace file tree
   * has its own "copy path" / "copy absolute path" pair above this block, and a
   * third entry with the same label reads as a bug.
   */
  omitCopyPath?: boolean
}

export function openWithMenuDeps(
  ctx: OpenWithContext,
  { sessionId, t, omitCopyPath }: OpenWithMenuOptions,
): OpenWithDeps {
  const workspaceSessionId = resolveWorkspaceSessionId(sessionId)
  return {
    openInAppBrowser: (url) => { workspaceOpen.browser(workspaceSessionId, url) },
    openSystem: (target) => {
      void getDesktopHost().shell.openPath(target).catch(() => window.open(target, '_blank'))
    },
    openWorkspacePreview: (relPath) => {
      workspaceOpen.file(workspaceSessionId, relPath)
    },
    openTarget: (id, absolutePath) => {
      void useOpenTargetStore.getState().openTarget(id, absolutePath)
    },
    // Read at build time rather than passed down: every caller would otherwise
    // have to remember to thread it, and the one that forgot would silently show
    // a different editor than the settings page promises.
    ...(useOpenTargetStore.getState().editorTargetId
      ? { preferredEditorTargetId: useOpenTargetStore.getState().editorTargetId ?? undefined }
      : {}),
    // A URL context has no path and no readable contents, so the copy entries are
    // left out entirely rather than shown disabled.
    ...(ctx.kind === 'file'
      ? {
          ...(omitCopyPath
            ? {}
            : {
                copyPath: (absolutePath: string) => {
                  void copyTextToClipboard(absolutePath)
                },
              }),
          copyFileContent: (path: string) => {
            void (async () => {
              const result = await sessionsApi.getWorkspaceFile(workspaceSessionId, path)
              if (result.state !== 'ok' || typeof result.content !== 'string') return
              await copyTextToClipboard(result.content)
            })().catch(() => {})
          },
        }
      : {}),
    t,
  }
}

/** Build the menu from targets the caller already holds. */
export function buildOpenWithMenuItems(
  ctx: OpenWithContext,
  targets: OpenTarget[],
  opts: OpenWithMenuOptions,
): OpenWithItem[] {
  return buildOpenWithItems(ctx, targets, openWithMenuDeps(ctx, opts))
}

/**
 * Build the menu for a reference written in the prose (`src/app.ts:42`, a URL, …),
 * resolving the open targets first.
 */
export async function buildOpenWithMenuItemsForHref(
  href: PreviewLinkTarget,
  opts: OpenWithMenuOptions & { workDir?: string; installerOnly?: boolean },
): Promise<OpenWithItem[]> {
  const workspaceSessionId = resolveWorkspaceSessionId(opts.sessionId)
  const workDir = opts.workDir ?? getSideChatWorkDir(opts.sessionId)
  let ctx: OpenWithContext | null
  if (opts.installerOnly) {
    // 不信任 DOM 属性，重新检查路径，且不经过普通文件的打开逻辑。
    const path = typeof href === 'string' && installerMenuPath(href)
    if (!path) return []
    const absolutePath = resolveAbsoluteOpenPath(path, workDir)
    const local = absolutePath.startsWith('/') ? absolutePath.slice(1) : absolutePath
    if (!/^(?:[a-z]:[\\/]|\/(?![\\/]))/i.test(absolutePath) || installerMenuPath(local) !== local) {
      reportOpenFailure(path)
      return []
    }
    // 只把经当前工作区确认的普通文件交给资源管理器。状态未知时仍可复制文字。
    const isFile = async () => {
      const { files } = await sessionsApi.statWorkspaceFiles(workspaceSessionId, [absolutePath])
      return files[0]?.path === absolutePath && files[0].state === 'file'
    }
    const deps = {
      t: opts.t,
      async openTarget(id: string, target: string) {
        try {
          if (!await isFile()) return reportOpenFailure(absolutePath)
          await useOpenTargetStore.getState().openTarget(id, target)
        } catch {
          reportOpenFailure(target)
        }
      },
      async copyPath(text: string) {
        if (!await copyTextToClipboard(text).catch(() => false)) {
          useUIStore.getState().addToast({ type: 'error', message: opts.t('common.copyFailed') })
        }
      },
    }
    try {
      if (await isFile()) {
        const targets = await useOpenTargetStore.getState().getTargetsForPath(absolutePath)
        return buildInstallerMenuItems(absolutePath, workDir, targets, deps)
      }
    } catch {
      // 查询失败和文件已移走均不允许发起系统操作。
    }
    reportOpenFailure(absolutePath)
    return buildInstallerMenuItems(absolutePath, undefined, [], deps)
  } else {
    ctx = openWithContextForHref(href, {
      sessionId: workspaceSessionId,
      serverBaseUrl: getServerBaseUrl(),
      workDir,
    })
  }
  if (!ctx) return []

  if (ctx.kind !== 'file') return buildOpenWithMenuItems(ctx, [], opts)

  let targets: OpenTarget[]
  try {
    targets = await useOpenTargetStore.getState().getTargetsForPath(ctx.absolutePath)
  } catch {
    // The server refuses a path that is not there, and this used to reject into a
    // floating promise: the menu simply never opened, with nothing said. A
    // reference the assistant wrote can outlive the file, so say which one and why
    // rather than leaving the click looking broken.
    reportOpenFailure(ctx.absolutePath)
    return []
  }
  return buildOpenWithMenuItems(ctx, targets, opts)
}
