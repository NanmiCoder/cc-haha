/**
 * Custom Theme REST API & Authenticated CLI ThemeDiy Tool Bridge
 *
 * REST Routes (Desktop WebUI):
 *   GET    /api/themes                — List custom themes, active state, preview draft, built-in baseline tokens
 *   PUT    /api/themes/:id            — Create/update (or import) a custom theme by id
 *   DELETE /api/themes/:id            — Delete a custom theme
 *   POST   /api/themes/preview        — Live-preview (full or patch) a custom theme draft
 *   POST   /api/themes/preview/undo   — Undo to the previous preview draft
 *   POST   /api/themes/preview/commit — Save the current preview draft as a named custom theme
 *   POST   /api/themes/preview/clear  — Clear the active preview draft
 *   POST   /api/themes/active         — Apply a saved custom theme (or null for built-in default)
 *   POST   /api/themes/diy-session    — Create an ephemeral Theme DIY chat session
 *   DELETE /api/themes/diy-session/:id — Close an ephemeral Theme DIY chat session
 *
 * Internal CLI Bridge (authenticated via SDK Bearer token):
 *   POST   /api/theme-diy-tools       — Execute ThemeDiy agent tool actions & broadcast live updates
 */

import * as os from 'node:os'
import { z } from 'zod/v4'
import { themeDiyInputSchema, type ThemeDiyInput } from '../../tools/ThemeDiyTool/schema.js'
import { THEME_DIY_SKILL_GUIDE } from '../../skills/bundled/themeDiy.js'
import { ApiError, errorResponse } from '../middleware/errorHandler.js'
import { themeService, type ThemeService } from '../services/themeService.js'
import { exportSkinPackZip, importSkinPack, inspectSkinPack } from '../services/themeSkinPack.js'
import type { CustomThemeVisuals, ThemeStateSnapshot } from '../services/themeSpec.js'
import {
  BUILTIN_THEME_MASCOTS,
  BUILTIN_THEME_WALLPAPERS,
  sanitizeCustomThemeVisuals,
} from '../../shared/themeVisualCatalog.js'
import { getActiveSessionIds, sendToSession } from '../ws/handler.js'
import { deleteSideChat, getSideChat, registerSideChat, SIDE_CHAT_PREFIX, THEME_DIY_PARENT_SENTINEL, type SideChat } from '../services/sideChatRegistry.js'
import { conversationService } from '../services/conversationService.js'
import { SettingsService } from '../services/settingsService.js'
import { ANTIGRAVITY_PROVIDER_ID, isAntigravitySupportedPermissionMode } from '../services/antigravityAcp.js'

const settingsService = new SettingsService()

const THEME_DIY_SESSION_PREFIX = `${SIDE_CHAT_PREFIX}theme-`

const THEME_DIY_PERMISSION_MODES = ['default', 'acceptEdits', 'auto', 'plan', 'bypassPermissions', 'dontAsk'] as const
type ThemeDiyPermissionMode = (typeof THEME_DIY_PERMISSION_MODES)[number]

/**
 * Resolve the initial permission mode for Theme DIY sessions across both
 * CC-Haha CLI and Antigravity ACP harnesses. Reuses General Settings when
 * the user already selected an auto-authorized mode (`auto`, `bypassPermissions`,
 * or `dontAsk`), and defaults to `bypassPermissions` otherwise so theme design
 * runs smoothly without unexpected approval prompts.
 */
export function resolveThemeDiyPermissionMode(
  configuredMode: string | undefined,
  providerId?: string | null,
): ThemeDiyPermissionMode {
  const isAntigravity = providerId === ANTIGRAVITY_PROVIDER_ID
  let mode: ThemeDiyPermissionMode
  if (configuredMode === 'auto' || configuredMode === 'bypassPermissions' || configuredMode === 'dontAsk') {
    mode = configuredMode
  } else {
    mode = 'bypassPermissions'
  }
  if (isAntigravity && !isAntigravitySupportedPermissionMode(mode)) {
    return 'bypassPermissions'
  }
  return mode
}

const diySessionCreateSchema = z.strictObject({
  sessionId: z.uuid().optional(),
  permissionMode: z.enum(THEME_DIY_PERMISSION_MODES).optional(),
  runtimeProviderId: z.string().nullable().optional(),
  runtimeModelId: z.string().min(1).max(256).optional(),
  effortLevel: z.string().min(1).max(32).optional(),
})

const subscribedServices = new WeakSet<ThemeService>()

export function ensureThemeBroadcastInstalled(service: ThemeService = themeService): void {
  if (subscribedServices.has(service)) return
  subscribedServices.add(service)
  service.subscribe((snapshot: ThemeStateSnapshot) => {
    for (const sessionId of getActiveSessionIds()) {
      sendToSession(sessionId, {
        type: 'theme_state_updated',
        snapshot,
      })
    }
  })
}

async function readJsonObject(req: Request): Promise<Record<string, unknown>> {
  const text = await req.text()
  if (!text.trim()) return {}
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    throw ApiError.badRequest('Invalid JSON body')
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw ApiError.badRequest('JSON object body is required')
  }
  return parsed as Record<string, unknown>
}

export async function handleThemesApi(
  req: Request,
  _url: URL,
  segments: string[],
  service: ThemeService = themeService,
): Promise<Response> {
  ensureThemeBroadcastInstalled(service)
  try {
    // segments: ['api', 'themes', ...rest]
    const sub = segments[2]
    const subAction = segments[3]

    if (!sub) {
      if (req.method === 'GET') {
        const [snapshot, uploadedAssets] = await Promise.all([
          service.getSnapshot(),
          service.listAssets(),
        ])
        return Response.json(
          {
            ...snapshot,
            builtinTokens: service.getBuiltinTokens(),
            builtinAssets: {
              mascots: BUILTIN_THEME_MASCOTS,
              wallpapers: BUILTIN_THEME_WALLPAPERS,
            },
            uploadedAssets,
          },
          { headers: { 'Cache-Control': 'no-store' } },
        )
      }
      if (req.method === 'POST') {
        const body = await readJsonObject(req)
        const { theme, snapshot } = await service.saveTheme(
          {
            id: typeof body.id === 'string' ? body.id : undefined,
            name: typeof body.name === 'string' ? body.name : '',
            description: typeof body.description === 'string' ? body.description : undefined,
            baseGround: body.baseGround === 'dark' ? 'dark' : body.baseGround === 'light' ? 'light' : ('' as 'light'),
            tokens: (body.tokens && typeof body.tokens === 'object' && !Array.isArray(body.tokens))
              ? body.tokens as Record<string, string>
              : {},
            terminalTokens: (body.terminalTokens && typeof body.terminalTokens === 'object' && !Array.isArray(body.terminalTokens))
              ? body.terminalTokens as Record<string, string>
              : undefined,
            windowBackground: typeof body.windowBackground === 'string' ? body.windowBackground : undefined,
            visuals: sanitizeCustomThemeVisuals(body.visuals),
          },
          { activate: body.activate !== false },
        )
        return Response.json({ theme, snapshot }, { status: 201 })
      }
      return Response.json({ error: 'METHOD_NOT_ALLOWED' }, { status: 405 })
    }

    if (sub === 'assets') {
      if (!subAction) {
        if (req.method === 'GET') {
          const uploadedAssets = await service.listAssets()
          return Response.json(
            {
              builtinMascots: BUILTIN_THEME_MASCOTS,
              builtinWallpapers: BUILTIN_THEME_WALLPAPERS,
              uploadedAssets,
            },
            { headers: { 'Cache-Control': 'no-store' } },
          )
        }
        if (req.method === 'POST') {
          const contentType = req.headers.get('content-type') ?? ''
          let bytes: Uint8Array
          let name: string | undefined
          if (contentType.includes('multipart/form-data')) {
            const form = await req.formData()
            const file = form.get('file')
            if (!(file instanceof File)) {
              throw ApiError.badRequest('Multipart upload must include a "file" field')
            }
            bytes = new Uint8Array(await file.arrayBuffer())
            name = typeof form.get('name') === 'string' ? String(form.get('name')) : file.name
          } else {
            const body = await readJsonObject(req)
            if (typeof body.dataBase64 !== 'string' || !body.dataBase64.trim()) {
              throw ApiError.badRequest('JSON asset upload must include "dataBase64"')
            }
            const cleaned = body.dataBase64.replace(/^data:image\/[a-z0-9.+-]+;base64,/i, '').trim()
            bytes = new Uint8Array(Buffer.from(cleaned, 'base64'))
            name = typeof body.name === 'string' ? body.name : undefined
          }
          const asset = await service.saveAsset(bytes, { name })
          return Response.json({ asset }, { status: 201 })
        }
        return Response.json({ error: 'METHOD_NOT_ALLOWED' }, { status: 405 })
      }

      let assetId: string
      try {
        assetId = decodeURIComponent(subAction)
      } catch {
        throw ApiError.badRequest('Invalid asset ID encoding')
      }
      if (req.method === 'GET') {
        const asset = await service.readAsset(assetId)
        if (!asset) throw ApiError.notFound(`Theme asset not found: ${assetId}`)
        return new Response(Buffer.from(asset.bytes), {
          headers: {
            'Content-Type': asset.mimeType,
            'Cache-Control': 'private, max-age=31536000, immutable',
            'X-Content-Type-Options': 'nosniff',
          },
        })
      }
      if (req.method === 'DELETE') {
        const deleted = await service.deleteAsset(assetId)
        if (!deleted) throw ApiError.notFound(`Theme asset not found: ${assetId}`)
        return Response.json({ deleted: true, id: assetId })
      }
      return Response.json({ error: 'METHOD_NOT_ALLOWED' }, { status: 405 })
    }

    if (sub === 'import-pack') {
      if (req.method !== 'POST' || subAction) {
        return Response.json({ error: 'METHOD_NOT_ALLOWED' }, { status: 405 })
      }
      const contentType = req.headers.get('content-type') ?? ''
      let bytes: Uint8Array
      let nameOverride: string | undefined
      let idOverride: string | undefined
      let activate = true
      let dryRun = false
      if (contentType.includes('multipart/form-data')) {
        const form = await req.formData()
        const file = form.get('file')
        if (!(file instanceof File)) {
          throw ApiError.badRequest('Multipart skin pack upload must include a "file" field.')
        }
        bytes = new Uint8Array(await file.arrayBuffer())
        if (typeof form.get('name') === 'string' && String(form.get('name')).trim()) {
          nameOverride = String(form.get('name')).trim()
        }
        if (typeof form.get('id') === 'string' && String(form.get('id')).trim()) {
          idOverride = String(form.get('id')).trim()
        }
        if (form.get('activate') === 'false') activate = false
        if (form.get('dryRun') === 'true') dryRun = true
      } else if (contentType.includes('application/json')) {
        const body = await readJsonObject(req)
        if (typeof body.dataBase64 === 'string' && body.dataBase64.trim()) {
          bytes = new Uint8Array(Buffer.from(body.dataBase64.trim(), 'base64'))
        } else {
          bytes = new TextEncoder().encode(JSON.stringify(body))
        }
        if (typeof body.name === 'string' && body.name.trim()) nameOverride = body.name.trim()
        if (typeof body.id === 'string' && body.id.trim()) idOverride = body.id.trim()
        if (body.activate === false) activate = false
        if (body.dryRun === true) dryRun = true
      } else {
        bytes = new Uint8Array(await req.arrayBuffer())
        const q = _url.searchParams
        if (q.get('name')?.trim()) nameOverride = q.get('name')!.trim()
        if (q.get('id')?.trim()) idOverride = q.get('id')!.trim()
        if (q.get('activate') === 'false') activate = false
        if (q.get('dryRun') === 'true') dryRun = true
      }
      if (dryRun) {
        const preview = await inspectSkinPack(bytes, { name: nameOverride, id: idOverride, service })
        return Response.json({ preview })
      }
      const imported = await importSkinPack(bytes, service, {
        name: nameOverride,
        id: idOverride,
        activate,
      })
      return Response.json(imported, { status: 201 })
    }

    if (sub === 'preview') {
      if (req.method !== 'POST') return Response.json({ error: 'METHOD_NOT_ALLOWED' }, { status: 405 })
      if (!subAction) {
        const body = await readJsonObject(req)
        const rawVisuals = (body.visuals && typeof body.visuals === 'object' && !Array.isArray(body.visuals))
          ? body.visuals as CustomThemeVisuals
          : undefined
        const { draft, snapshot } = await service.previewTheme({
          id: typeof body.id === 'string' ? body.id : undefined,
          name: typeof body.name === 'string' ? body.name : undefined,
          description: typeof body.description === 'string' ? body.description : undefined,
          baseGround: body.baseGround === 'dark' ? 'dark' : body.baseGround === 'light' ? 'light' : undefined,
          tokens: (body.tokens && typeof body.tokens === 'object' && !Array.isArray(body.tokens))
            ? body.tokens as Record<string, string>
            : undefined,
          terminalTokens: (body.terminalTokens && typeof body.terminalTokens === 'object' && !Array.isArray(body.terminalTokens))
            ? body.terminalTokens as Record<string, string>
            : undefined,
          windowBackground: typeof body.windowBackground === 'string' ? body.windowBackground : undefined,
          visuals: rawVisuals,
          patch: body.patch === true,
        })
        return Response.json({ draft, snapshot })
      }
      if (subAction === 'undo') {
        const { draft, snapshot } = await service.undoPreview()
        return Response.json({ draft, snapshot })
      }
      if (subAction === 'commit') {
        const body = await readJsonObject(req)
        const { theme, snapshot } = await service.commitPreview({
          id: typeof body.id === 'string' ? body.id : undefined,
          name: typeof body.name === 'string' ? body.name : undefined,
          description: typeof body.description === 'string' ? body.description : undefined,
          activate: body.activate !== false,
        })
        return Response.json({ theme, snapshot })
      }
      if (subAction === 'clear') {
        const snapshot = await service.clearPreview()
        return Response.json({ snapshot })
      }
      throw ApiError.notFound(`Unknown theme preview action: ${subAction}`)
    }

    if (sub === 'active') {
      if (req.method !== 'POST') return Response.json({ error: 'METHOD_NOT_ALLOWED' }, { status: 405 })
      const body = await readJsonObject(req)
      const customThemeId = body.customThemeId === null
        ? null
        : typeof body.customThemeId === 'string' && body.customThemeId.trim()
          ? body.customThemeId.trim()
          : null
      const scope = body.scope === 'light' || body.scope === 'dark' || body.scope === 'active'
        ? body.scope
        : 'active'
      const snapshot = await service.setActiveTheme({
        customThemeId,
        scope,
        clearPreview: body.clearPreview !== false,
      })
      return Response.json({ snapshot })
    }

    if (sub === 'diy-session') {
      if (req.method === 'DELETE' && subAction) {
        const entry = getSideChat(subAction)
        if (!entry || entry.parentSessionId !== THEME_DIY_PARENT_SENTINEL) {
          throw ApiError.notFound('Theme DIY session not found')
        }
        entry.closed = true
        await conversationService.stopSessionAndWait(subAction)
        deleteSideChat(subAction)
        return Response.json({ sessionId: subAction, closed: true })
      }
      if (req.method !== 'POST' || subAction) {
        return Response.json({ error: 'METHOD_NOT_ALLOWED' }, { status: 405 })
      }
      const raw = await readJsonObject(req)
      const parsed = diySessionCreateSchema.safeParse(raw)
      if (!parsed.success) {
        throw ApiError.badRequest('Invalid DIY session request')
      }
      const cliSessionId = parsed.data.sessionId ?? crypto.randomUUID()
      const sessionId = `${THEME_DIY_SESSION_PREFIX}${cliSessionId}`
      const existing = getSideChat(sessionId)
      if (existing && !existing.closed) {
        return Response.json({
          sessionId: existing.sessionId,
          workDir: existing.launchInfo.workDir,
          title: existing.launchInfo.customTitle,
          ephemeral: true,
        })
      }
      const workDir = os.homedir()
      const now = new Date().toISOString()
      const storedGeneralMode = parsed.data.permissionMode
        ? undefined
        : await settingsService.getPermissionMode().catch(() => undefined)
      const resolvedPermissionMode = parsed.data.permissionMode
        ? (
            parsed.data.runtimeProviderId === ANTIGRAVITY_PROVIDER_ID &&
            !isAntigravitySupportedPermissionMode(parsed.data.permissionMode)
              ? 'bypassPermissions'
              : parsed.data.permissionMode
          )
        : resolveThemeDiyPermissionMode(storedGeneralMode, parsed.data.runtimeProviderId)
      const entry: SideChat = {
        sessionId,
        parentSessionId: THEME_DIY_PARENT_SENTINEL,
        cliSessionId,
        resumePath: '',
        resumeAt: '',
        systemPromptAppend: THEME_DIY_SKILL_GUIDE,
        launchInfo: {
          workDir,
          projectDir: workDir,
          filePath: '',
          transcriptMessageCount: 0,
          customTitle: 'Theme DIY Studio',
          permissionMode: resolvedPermissionMode,
          ...(parsed.data.runtimeProviderId !== undefined ? { runtimeProviderId: parsed.data.runtimeProviderId } : {}),
          ...(parsed.data.runtimeModelId ? { runtimeModelId: parsed.data.runtimeModelId } : {}),
          ...(parsed.data.effortLevel ? { effortLevel: parsed.data.effortLevel } : {}),
        },
        createdAt: now,
        started: false,
        closed: false,
      }
      registerSideChat(entry)
      return Response.json({
        sessionId: entry.sessionId,
        workDir: entry.launchInfo.workDir,
        title: entry.launchInfo.customTitle,
        permissionMode: entry.launchInfo.permissionMode,
        ephemeral: true,
        ...(entry.launchInfo.runtimeProviderId !== undefined ? { runtimeProviderId: entry.launchInfo.runtimeProviderId } : {}),
        ...(entry.launchInfo.runtimeModelId ? { runtimeModelId: entry.launchInfo.runtimeModelId } : {}),
        ...(entry.launchInfo.effortLevel ? { effortLevel: entry.launchInfo.effortLevel } : {}),
      })
    }

    // Individual theme routes: /api/themes/:id
    let themeId: string
    try {
      themeId = decodeURIComponent(sub)
    } catch {
      throw ApiError.badRequest('Invalid theme ID encoding')
    }
    if (subAction === 'export-pack') {
      if (req.method !== 'GET') return Response.json({ error: 'METHOD_NOT_ALLOWED' }, { status: 405 })
      const pack = await exportSkinPackZip(themeId, service)
      return new Response(Buffer.from(pack.bytes), {
        headers: {
          'Content-Type': 'application/zip',
          'Content-Disposition': `attachment; filename="${pack.filename}"`,
          'Cache-Control': 'no-store',
          'X-Content-Type-Options': 'nosniff',
        },
      })
    }
    if (req.method === 'GET') {
      const theme = await service.getTheme(themeId)
      if (!theme) throw ApiError.notFound(`Custom theme not found: ${themeId}`)
      return Response.json({ theme })
    }
    if (req.method === 'PUT') {
      const body = await readJsonObject(req)
      const { theme, snapshot } = await service.saveTheme(
        {
          id: themeId,
          name: typeof body.name === 'string' ? body.name : themeId,
          description: typeof body.description === 'string' ? body.description : undefined,
          baseGround: body.baseGround === 'dark' ? 'dark' : body.baseGround === 'light' ? 'light' : ('' as 'light'),
          tokens: (body.tokens && typeof body.tokens === 'object' && !Array.isArray(body.tokens))
            ? body.tokens as Record<string, string>
            : {},
          terminalTokens: (body.terminalTokens && typeof body.terminalTokens === 'object' && !Array.isArray(body.terminalTokens))
            ? body.terminalTokens as Record<string, string>
            : undefined,
          windowBackground: typeof body.windowBackground === 'string' ? body.windowBackground : undefined,
          visuals: sanitizeCustomThemeVisuals(body.visuals),
        },
        { activate: body.activate !== false },
      )
      return Response.json({ theme, snapshot })
    }
    if (req.method === 'DELETE') {
      const snapshot = await service.deleteTheme(themeId)
      return Response.json({ deleted: true, id: themeId, snapshot })
    }

    return Response.json({ error: 'METHOD_NOT_ALLOWED' }, { status: 405 })
  } catch (error) {
    return errorResponse(error)
  }
}

/**
 * Execute a validated `ThemeDiy` tool action against `ThemeService` and ensure
 * live `theme_state_updated` broadcasts are installed for all desktop windows.
 */
export async function executeThemeDiyAction(
  input: ThemeDiyInput,
  service: ThemeService = themeService,
): Promise<Record<string, unknown>> {
  ensureThemeBroadcastInstalled(service)
  switch (input.action) {
    case 'inspect': {
      const [snapshot, uploadedAssets] = await Promise.all([
        service.getSnapshot(),
        service.listAssets(),
      ])
      return {
        schemaVersion: 1,
        kind: 'theme_diy',
        operation: 'inspected',
        activeCustomThemeId: snapshot.state.activeCustomThemeId,
        lightCustomThemeId: snapshot.state.lightCustomThemeId,
        darkCustomThemeId: snapshot.state.darkCustomThemeId,
        preview: snapshot.preview
          ? {
              id: snapshot.preview.id,
              name: snapshot.preview.name,
              description: snapshot.preview.description,
              baseGround: snapshot.preview.baseGround,
              windowBackground: snapshot.preview.windowBackground,
              ...(snapshot.preview.visuals ? { visuals: snapshot.preview.visuals } : {}),
              swatch: snapshot.preview.swatch,
              tokens: snapshot.preview.tokens,
              contrast: snapshot.preview.contrast,
            }
          : null,
        canUndoPreview: snapshot.canUndoPreview,
        builtinAssets: {
          mascots: BUILTIN_THEME_MASCOTS,
          wallpapers: BUILTIN_THEME_WALLPAPERS,
        },
        uploadedAssets,
        savedThemes: snapshot.themes.map((t) => ({
          id: t.id,
          name: t.name,
          description: t.description,
          baseGround: t.baseGround,
          windowBackground: t.windowBackground,
          ...(t.visuals ? { visuals: t.visuals } : {}),
          swatch: t.swatch,
          contrastPassed: t.contrast.passed,
        })),
      }
    }
    case 'preview': {
      const { draft, snapshot } = await service.previewTheme({
        id: input.id,
        name: input.name,
        description: input.description,
        baseGround: input.baseGround,
        tokens: input.tokens,
        terminalTokens: input.terminalTokens,
        windowBackground: input.windowBackground,
        visuals: input.visuals,
        patch: input.patch,
      })
      return {
        schemaVersion: 1,
        kind: 'theme_diy',
        operation: 'previewed',
        hotReloaded: true,
        draft: {
          id: draft.id,
          name: draft.name,
          description: draft.description,
          baseGround: draft.baseGround,
          windowBackground: draft.windowBackground,
          ...(draft.visuals ? { visuals: draft.visuals } : {}),
          swatch: draft.swatch,
          tokens: draft.tokens,
          contrast: draft.contrast,
        },
        canUndoPreview: snapshot.canUndoPreview,
        revision: snapshot.revision,
      }
    }
    case 'save': {
      if (!input.tokens || Object.keys(input.tokens).length === 0) {
        const { theme, snapshot } = await service.commitPreview({
          id: input.id,
          name: input.name,
          description: input.description,
          baseGround: input.baseGround,
          terminalTokens: input.terminalTokens,
          windowBackground: input.windowBackground,
          visuals: input.visuals,
          activate: input.activate,
        })
        return {
          schemaVersion: 1,
          kind: 'theme_diy',
          operation: 'saved',
          theme: {
            id: theme.id,
            name: theme.name,
            description: theme.description,
            baseGround: theme.baseGround,
            windowBackground: theme.windowBackground,
            ...(theme.visuals ? { visuals: theme.visuals } : {}),
            swatch: theme.swatch,
            contrast: theme.contrast,
          },
          revision: snapshot.revision,
        }
      }
      const { theme, snapshot } = await service.saveTheme(
        {
          id: input.id,
          name: input.name ?? 'Custom Theme',
          description: input.description,
          baseGround: input.baseGround ?? 'light',
          tokens: input.tokens,
          terminalTokens: input.terminalTokens,
          windowBackground: input.windowBackground,
          visuals: input.visuals,
        },
        { activate: input.activate !== false, clearPreview: true },
      )
      return {
        schemaVersion: 1,
        kind: 'theme_diy',
        operation: 'saved',
        theme: {
          id: theme.id,
          name: theme.name,
          description: theme.description,
          baseGround: theme.baseGround,
          windowBackground: theme.windowBackground,
          ...(theme.visuals ? { visuals: theme.visuals } : {}),
          swatch: theme.swatch,
          contrast: theme.contrast,
        },
        revision: snapshot.revision,
      }
    }
    case 'undo': {
      const { draft, snapshot } = await service.undoPreview()
      return {
        schemaVersion: 1,
        kind: 'theme_diy',
        operation: 'undone',
        preview: draft ? { name: draft.name, baseGround: draft.baseGround, swatch: draft.swatch, contrast: draft.contrast } : null,
        canUndoPreview: snapshot.canUndoPreview,
        revision: snapshot.revision,
      }
    }
    case 'reset': {
      const snapshot = await service.clearPreview()
      return {
        schemaVersion: 1,
        kind: 'theme_diy',
        operation: 'reset',
        revision: snapshot.revision,
      }
    }
    case 'apply': {
      const snapshot = await service.setActiveTheme({
        customThemeId: input.customThemeId,
        scope: input.scope,
      })
      return {
        schemaVersion: 1,
        kind: 'theme_diy',
        operation: 'applied',
        activeCustomThemeId: snapshot.state.activeCustomThemeId,
        revision: snapshot.revision,
      }
    }
    case 'delete': {
      const snapshot = await service.deleteTheme(input.id)
      return {
        schemaVersion: 1,
        kind: 'theme_diy',
        operation: 'deleted',
        id: input.id,
        revision: snapshot.revision,
      }
    }
  }
}

/**
 * Authenticated internal CLI-to-Desktop bridge for the `ThemeDiy` Agent tool.
 */
export async function handleThemeDiyToolsApi(
  req: Request,
  _callerSessionId: string,
  service: ThemeService = themeService,
): Promise<Response> {
  ensureThemeBroadcastInstalled(service)
  try {
    if (req.method !== 'POST') return Response.json({ error: 'METHOD_NOT_ALLOWED' }, { status: 405 })
    const raw: unknown = await req.json().catch(() => { throw ApiError.badRequest('A JSON object is required') })
    const parsed = themeDiyInputSchema.safeParse(raw)
    if (!parsed.success) {
      throw ApiError.badRequest(
        parsed.error.issues.map((issue) => `${issue.path.join('.')}: ${issue.message}`).join('; ').slice(0, 2000),
      )
    }
    return Response.json(await executeThemeDiyAction(parsed.data, service))
  } catch (error) {
    return errorResponse(error)
  }
}
