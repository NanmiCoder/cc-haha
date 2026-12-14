/**
 * Theme Service — Persistent Custom Theme Storage & Live Preview State
 *
 * Stores user custom themes under `<claudeConfigHomeDir>/themes/<id>.json`
 * and active selection metadata under `<claudeConfigHomeDir>/themes/state.json`.
 * Maintains an in-memory live preview draft + undo stack for interactive DIY chat.
 */

import * as crypto from 'node:crypto'
import * as fs from 'node:fs/promises'
import * as path from 'node:path'
import { getClaudeConfigHomeDir } from '../../utils/envUtils.js'
import {
  BUILTIN_DARK_SOURCE_TOKENS,
  BUILTIN_LIGHT_SOURCE_TOKENS,
  CUSTOM_THEME_SCHEMA_VERSION,
  compileCustomTheme,
  normalizeThemeId,
  validateThemeInput,
  type CustomThemeActiveState,
  type CustomThemeDefinition,
  type CustomThemeDraft,
  type CustomThemeInput,
  type CustomThemeVisuals,
  type ThemeBaseGround,
  type ThemeStateSnapshot,
} from './themeSpec.js'
import {
  THEME_ASSET_ID_RE,
  mergeCustomThemeVisuals,
  sanitizeCustomThemeVisuals,
} from '../../shared/themeVisualCatalog.js'
import { ApiError } from '../middleware/errorHandler.js'

const MAX_UNDO_HISTORY = 25
const STATE_FILENAME = 'state.json'
const ASSETS_DIRNAME = 'assets'
const MAX_THEME_ASSET_BYTES = 4 * 1024 * 1024

export type UploadedThemeAsset = {
  id: string
  ref: string
  mimeType: 'image/png' | 'image/jpeg' | 'image/webp'
  sizeBytes: number
  createdAt: string
}

export function detectThemeImageFormat(bytes: Uint8Array): { ext: 'png' | 'jpg' | 'webp'; mimeType: 'image/png' | 'image/jpeg' | 'image/webp' } | null {
  if (bytes.length < 12) return null
  if (
    bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47 &&
    bytes[4] === 0x0d && bytes[5] === 0x0a && bytes[6] === 0x1a && bytes[7] === 0x0a
  ) {
    return { ext: 'png', mimeType: 'image/png' }
  }
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return { ext: 'jpg', mimeType: 'image/jpeg' }
  }
  if (
    bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46 &&
    bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50
  ) {
    return { ext: 'webp', mimeType: 'image/webp' }
  }
  return null
}

function mimeForExt(ext: string): 'image/png' | 'image/jpeg' | 'image/webp' | null {
  if (ext === '.png') return 'image/png'
  if (ext === '.jpg' || ext === '.jpeg') return 'image/jpeg'
  if (ext === '.webp') return 'image/webp'
  return null
}

type ThemeChangeListener = (snapshot: ThemeStateSnapshot) => void

export class ThemeService {
  private previewDraft: CustomThemeDraft | null = null
  private previewHistory: Array<CustomThemeDraft | null> = []
  private revision = 1
  private listeners = new Set<ThemeChangeListener>()
  private customDirOverride?: string
  private writeQueue: Promise<void> = Promise.resolve()

  constructor(options?: { themesDir?: string }) {
    this.customDirOverride = options?.themesDir
  }

  private enqueueWrite<T>(task: () => Promise<T>): Promise<T> {
    const run = this.writeQueue.then(task, task)
    this.writeQueue = run.then(() => undefined, () => undefined)
    return run
  }

  private getThemesDir(): string {
    return this.customDirOverride ?? path.join(getClaudeConfigHomeDir(), 'themes')
  }

  private getAssetsDir(): string {
    return path.join(this.getThemesDir(), ASSETS_DIRNAME)
  }

  private getStatePath(): string {
    return path.join(this.getThemesDir(), STATE_FILENAME)
  }

  private getThemePath(id: string): string {
    const safeId = normalizeThemeId(id)
    return path.join(this.getThemesDir(), `${safeId}.json`)
  }

  subscribe(listener: ThemeChangeListener): () => void {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }

  private async notifyListeners(): Promise<ThemeStateSnapshot> {
    this.revision += 1
    const snapshot = await this.getSnapshot()
    for (const listener of this.listeners) {
      try {
        listener(snapshot)
      } catch {
        // Listener failure must never break theme mutations
      }
    }
    return snapshot
  }

  private async ensureDir(): Promise<void> {
    await fs.mkdir(this.getThemesDir(), { recursive: true })
  }

  private async writeJsonAtomic(filePath: string, data: unknown): Promise<void> {
    await this.ensureDir()
    const tempPath = `${filePath}.${process.pid}.${crypto.randomUUID()}.tmp`
    await fs.writeFile(tempPath, `${JSON.stringify(data, null, 2)}\n`, 'utf8')
    await fs.rename(tempPath, filePath)
  }

  private async readStateFile(): Promise<CustomThemeActiveState & Record<string, unknown>> {
    const defaults: CustomThemeActiveState = {
      schemaVersion: CUSTOM_THEME_SCHEMA_VERSION,
      activeCustomThemeId: null,
      lightCustomThemeId: null,
      darkCustomThemeId: null,
    }
    try {
      const raw = await fs.readFile(this.getStatePath(), 'utf8')
      const parsed = JSON.parse(raw) as Record<string, unknown>
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return defaults
      return {
        ...parsed,
        schemaVersion: CUSTOM_THEME_SCHEMA_VERSION,
        activeCustomThemeId: typeof parsed.activeCustomThemeId === 'string' ? parsed.activeCustomThemeId : null,
        lightCustomThemeId: typeof parsed.lightCustomThemeId === 'string' ? parsed.lightCustomThemeId : null,
        darkCustomThemeId: typeof parsed.darkCustomThemeId === 'string' ? parsed.darkCustomThemeId : null,
      }
    } catch {
      return defaults
    }
  }

  private async writeStateFile(patch: Partial<CustomThemeActiveState>): Promise<CustomThemeActiveState> {
    const current = await this.readStateFile()
    const next = {
      ...current,
      ...patch,
      schemaVersion: CUSTOM_THEME_SCHEMA_VERSION,
    }
    await this.writeJsonAtomic(this.getStatePath(), next)
    return {
      schemaVersion: CUSTOM_THEME_SCHEMA_VERSION,
      activeCustomThemeId: next.activeCustomThemeId,
      lightCustomThemeId: next.lightCustomThemeId,
      darkCustomThemeId: next.darkCustomThemeId,
    }
  }

  async listThemes(): Promise<Array<CustomThemeDefinition & { compiledTokens: Record<string, string>; contrast: ReturnType<typeof compileCustomTheme>['contrast'] }>> {
    const dir = this.getThemesDir()
    let entries: string[]
    try {
      entries = await fs.readdir(dir)
    } catch {
      return []
    }

    const result: Array<CustomThemeDefinition & { compiledTokens: Record<string, string>; contrast: ReturnType<typeof compileCustomTheme>['contrast'] }> = []
    for (const file of entries) {
      if (!file.endsWith('.json') || file === STATE_FILENAME || file.endsWith('.tmp')) continue
      try {
        const raw = await fs.readFile(path.join(dir, file), 'utf8')
        const parsed = JSON.parse(raw) as Partial<CustomThemeDefinition>
        if (!parsed || typeof parsed !== 'object' || typeof parsed.id !== 'string' || typeof parsed.name !== 'string') continue
        const baseGround: ThemeBaseGround = parsed.baseGround === 'dark' ? 'dark' : 'light'
        const validation = validateThemeInput({
          id: parsed.id,
          name: parsed.name,
          description: parsed.description,
          baseGround,
          tokens: (parsed.tokens && typeof parsed.tokens === 'object') ? parsed.tokens : {},
          terminalTokens: (parsed.terminalTokens && typeof parsed.terminalTokens === 'object') ? parsed.terminalTokens : undefined,
          windowBackground: parsed.windowBackground,
        })
        if (!validation.valid) continue
        const sanitizedVisuals = sanitizeCustomThemeVisuals(parsed.visuals)
        const compiled = compileCustomTheme({
          baseGround,
          tokens: validation.sanitizedTokens,
          terminalTokens: validation.sanitizedTerminalTokens,
          windowBackground: parsed.windowBackground,
          visuals: sanitizedVisuals,
        })
        result.push({
          schemaVersion: CUSTOM_THEME_SCHEMA_VERSION,
          id: normalizeThemeId(parsed.id),
          name: parsed.name.trim(),
          ...(parsed.description ? { description: parsed.description.trim() } : {}),
          baseGround,
          tokens: compiled.tokens,
          ...(Object.keys(compiled.terminalTokens).length > 0 ? { terminalTokens: compiled.terminalTokens } : {}),
          windowBackground: compiled.windowBackground,
          ...(compiled.visuals ? { visuals: compiled.visuals } : {}),
          swatch: compiled.swatch,
          createdAt: typeof parsed.createdAt === 'string' ? parsed.createdAt : new Date().toISOString(),
          updatedAt: typeof parsed.updatedAt === 'string' ? parsed.updatedAt : new Date().toISOString(),
          compiledTokens: compiled.compiledTokens,
          contrast: compiled.contrast,
        })
      } catch {
        // Ignore corrupt theme files instead of failing the whole list
      }
    }

    result.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
    return result
  }

  async getTheme(id: string): Promise<(CustomThemeDefinition & { compiledTokens: Record<string, string>; contrast: ReturnType<typeof compileCustomTheme>['contrast'] }) | null> {
    const safeId = normalizeThemeId(id)
    const themes = await this.listThemes()
    return themes.find((item) => item.id === safeId) ?? null
  }

  async getState(): Promise<CustomThemeActiveState> {
    const raw = await this.readStateFile()
    const themes = await this.listThemes()
    const ids = new Set(themes.map((t) => t.id))
    return {
      schemaVersion: CUSTOM_THEME_SCHEMA_VERSION,
      activeCustomThemeId: raw.activeCustomThemeId && ids.has(raw.activeCustomThemeId) ? raw.activeCustomThemeId : null,
      lightCustomThemeId: raw.lightCustomThemeId && ids.has(raw.lightCustomThemeId) ? raw.lightCustomThemeId : null,
      darkCustomThemeId: raw.darkCustomThemeId && ids.has(raw.darkCustomThemeId) ? raw.darkCustomThemeId : null,
    }
  }

  async getSnapshot(): Promise<ThemeStateSnapshot> {
    const [themes, rawState] = await Promise.all([this.listThemes(), this.readStateFile()])
    const ids = new Set(themes.map((t) => t.id))
    const state: CustomThemeActiveState = {
      schemaVersion: CUSTOM_THEME_SCHEMA_VERSION,
      activeCustomThemeId: rawState.activeCustomThemeId && ids.has(rawState.activeCustomThemeId) ? rawState.activeCustomThemeId : null,
      lightCustomThemeId: rawState.lightCustomThemeId && ids.has(rawState.lightCustomThemeId) ? rawState.lightCustomThemeId : null,
      darkCustomThemeId: rawState.darkCustomThemeId && ids.has(rawState.darkCustomThemeId) ? rawState.darkCustomThemeId : null,
    }
    return {
      themes,
      state,
      preview: this.previewDraft,
      canUndoPreview: this.previewHistory.length > 0,
      revision: this.revision,
    }
  }

  getBuiltinTokens(): { light: Readonly<Record<string, string>>; dark: Readonly<Record<string, string>> } {
    return {
      light: BUILTIN_LIGHT_SOURCE_TOKENS,
      dark: BUILTIN_DARK_SOURCE_TOKENS,
    }
  }

  async previewTheme(input: {
    id?: string
    name?: string
    description?: string
    baseGround?: ThemeBaseGround
    tokens?: Record<string, string>
    terminalTokens?: Record<string, string>
    windowBackground?: string
    visuals?: CustomThemeVisuals
    patch?: boolean
  }): Promise<{ draft: CustomThemeDraft; snapshot: ThemeStateSnapshot }> {
    const activeState = await this.getState()
    const fallbackThemeId =
      (input.baseGround === 'dark' ? activeState.darkCustomThemeId : input.baseGround === 'light' ? activeState.lightCustomThemeId : null) ??
      activeState.activeCustomThemeId ??
      activeState.lightCustomThemeId ??
      activeState.darkCustomThemeId
    const activeSaved = fallbackThemeId ? await this.getTheme(fallbackThemeId) : null
    const baseDraft = input.patch ? (this.previewDraft ?? activeSaved) : null

    const baseGround: ThemeBaseGround = input.baseGround ?? baseDraft?.baseGround ?? 'light'
    const mergedTokens: Record<string, string> = {
      ...(baseDraft ? baseDraft.tokens : {}),
      ...(input.tokens ?? {}),
    }
    const mergedTerminalTokens: Record<string, string> = {
      ...(baseDraft?.terminalTokens ?? {}),
      ...(input.terminalTokens ?? {}),
    }
    const mergedVisuals = input.patch
      ? mergeCustomThemeVisuals(baseDraft?.visuals, input.visuals)
      : sanitizeCustomThemeVisuals(input.visuals)
    const name = (input.name ?? baseDraft?.name ?? 'Untitled DIY Theme').trim()
    const description = input.description !== undefined ? input.description : baseDraft?.description
    const inheritedWindowBackground = input.patch && baseDraft && baseDraft.windowBackground !== baseDraft.tokens['--cc-bg']
      ? baseDraft.windowBackground
      : undefined
    const effectiveWindowBackground = input.windowBackground ?? inheritedWindowBackground

    const validation = validateThemeInput({
      id: input.id ?? baseDraft?.id,
      name,
      description,
      baseGround,
      tokens: mergedTokens,
      terminalTokens: Object.keys(mergedTerminalTokens).length > 0 ? mergedTerminalTokens : undefined,
      windowBackground: effectiveWindowBackground,
      visuals: mergedVisuals,
    })
    if (!validation.valid) {
      throw ApiError.badRequest(validation.errors.join('; '))
    }

    const compiled = compileCustomTheme({
      baseGround,
      tokens: validation.sanitizedTokens,
      terminalTokens: validation.sanitizedTerminalTokens,
      windowBackground: effectiveWindowBackground,
      visuals: mergedVisuals,
    })

    const nextDraft: CustomThemeDraft = {
      ...(input.id ?? baseDraft?.id ? { id: normalizeThemeId(input.id ?? baseDraft!.id!) } : {}),
      name,
      ...(description ? { description: description.trim() } : {}),
      baseGround,
      tokens: compiled.tokens,
      ...(Object.keys(compiled.terminalTokens).length > 0 ? { terminalTokens: compiled.terminalTokens } : {}),
      windowBackground: compiled.windowBackground,
      ...(compiled.visuals ? { visuals: compiled.visuals } : {}),
      swatch: compiled.swatch,
      compiledTokens: compiled.compiledTokens,
      contrast: compiled.contrast,
      updatedAt: new Date().toISOString(),
    }

    this.previewHistory.push(this.previewDraft)
    if (this.previewHistory.length > MAX_UNDO_HISTORY) {
      this.previewHistory.shift()
    }
    this.previewDraft = nextDraft

    const snapshot = await this.notifyListeners()
    return { draft: nextDraft, snapshot }
  }

  async undoPreview(): Promise<{ draft: CustomThemeDraft | null; snapshot: ThemeStateSnapshot }> {
    if (this.previewHistory.length === 0) {
      return { draft: this.previewDraft, snapshot: await this.getSnapshot() }
    }
    this.previewDraft = this.previewHistory.pop() ?? null
    const snapshot = await this.notifyListeners()
    return { draft: this.previewDraft, snapshot }
  }

  async clearPreview(): Promise<ThemeStateSnapshot> {
    if (this.previewDraft === null && this.previewHistory.length === 0) {
      return this.getSnapshot()
    }
    this.previewDraft = null
    this.previewHistory = []
    return this.notifyListeners()
  }

  private async allocateThemeId(seed: string): Promise<string> {
    // Reserve filenames too: listThemes skips unreadable or malformed files.
    await this.ensureDir()
    const [files, themes] = await Promise.all([fs.readdir(this.getThemesDir()), this.listThemes()])
    const occupied = new Set(files.map(file => file.toLowerCase()))
    for (const theme of themes) occupied.add(`${theme.id}.json`)

    // Truncation can leave a trailing hyphen that getThemePath would strip.
    const base = normalizeThemeId(seed).replace(/-+$/, '')
    let id = base
    for (let n = 2; occupied.has(`${id}.json`); n++) {
      const suffix = `-${n}`
      id = `${base.slice(0, 48 - suffix.length).replace(/-+$/, '')}${suffix}`
    }
    return id
  }

  async saveTheme(
    input: CustomThemeInput,
    options?: { activate?: boolean; clearPreview?: boolean; preferredId?: string },
  ): Promise<{ theme: CustomThemeDefinition & { compiledTokens: Record<string, string>; contrast: ReturnType<typeof compileCustomTheme>['contrast'] }; snapshot: ThemeStateSnapshot }> {
    return this.enqueueWrite(async () => {
      const validation = validateThemeInput(input)
      if (!validation.valid) {
        throw ApiError.badRequest(validation.errors.join('; '))
      }

      // Only an explicit edit target may replace a theme. Allocate names and
      // imported manifest IDs inside the same write queue as the file write.
      const target = input.id?.trim()
      const id = target ? normalizeThemeId(target) : await this.allocateThemeId(options?.preferredId || input.name)
      const existing = target ? await this.getTheme(id) : null
      const sanitizedVisuals = sanitizeCustomThemeVisuals(input.visuals)
      const compiled = compileCustomTheme({
        baseGround: input.baseGround,
        tokens: validation.sanitizedTokens,
        terminalTokens: validation.sanitizedTerminalTokens,
        windowBackground: input.windowBackground,
        visuals: sanitizedVisuals,
      })

      const now = new Date().toISOString()
      const persisted: CustomThemeDefinition = {
        schemaVersion: CUSTOM_THEME_SCHEMA_VERSION,
        id,
        name: input.name.trim(),
        ...(input.description?.trim() ? { description: input.description.trim() } : {}),
        baseGround: input.baseGround,
        tokens: compiled.tokens,
        ...(Object.keys(compiled.terminalTokens).length > 0 ? { terminalTokens: compiled.terminalTokens } : {}),
        windowBackground: compiled.windowBackground,
        ...(compiled.visuals ? { visuals: compiled.visuals } : {}),
        swatch: compiled.swatch,
        createdAt: existing?.createdAt ?? now,
        updatedAt: now,
      }

      await this.writeJsonAtomic(this.getThemePath(id), persisted)

      if (options?.activate !== false) {
        await this.writeStateFile({
          activeCustomThemeId: id,
          ...(input.baseGround === 'light' ? { lightCustomThemeId: id } : { darkCustomThemeId: id }),
        })
      }

      if (options?.clearPreview !== false) {
        this.previewDraft = null
        this.previewHistory = []
      }

      const snapshot = await this.notifyListeners()
      return {
        theme: {
          ...persisted,
          compiledTokens: compiled.compiledTokens,
          contrast: compiled.contrast,
        },
        snapshot,
      }
    })
  }

  async commitPreview(options?: {
    id?: string
    name?: string
    description?: string
    baseGround?: ThemeBaseGround
    terminalTokens?: Record<string, string>
    windowBackground?: string
    visuals?: CustomThemeVisuals
    activate?: boolean
  }): Promise<{
    theme: CustomThemeDefinition & { compiledTokens: Record<string, string>; contrast: ReturnType<typeof compileCustomTheme>['contrast'] }
    snapshot: ThemeStateSnapshot
  }> {
    if (!this.previewDraft) {
      throw ApiError.badRequest('No active theme preview draft to save.')
    }
    const mergedTerminalTokens = options?.terminalTokens
      ? { ...(this.previewDraft.terminalTokens ?? {}), ...options.terminalTokens }
      : this.previewDraft.terminalTokens
    const mergedVisuals = options?.visuals !== undefined
      ? mergeCustomThemeVisuals(this.previewDraft.visuals, options.visuals)
      : this.previewDraft.visuals
    return this.saveTheme(
      {
        id: options?.id ?? this.previewDraft.id,
        name: options?.name?.trim() || this.previewDraft.name,
        description: options?.description ?? this.previewDraft.description,
        baseGround: options?.baseGround ?? this.previewDraft.baseGround,
        tokens: this.previewDraft.tokens,
        terminalTokens: mergedTerminalTokens && Object.keys(mergedTerminalTokens).length > 0 ? mergedTerminalTokens : undefined,
        windowBackground: options?.windowBackground ?? this.previewDraft.windowBackground,
        visuals: mergedVisuals,
      },
      { activate: options?.activate ?? true, clearPreview: true },
    )
  }

  async setActiveTheme(input: {
    customThemeId: string | null
    scope?: 'active' | 'light' | 'dark'
    clearPreview?: boolean
  }): Promise<ThemeStateSnapshot> {
    return this.enqueueWrite(async () => {
      if (input.customThemeId !== null) {
        const target = await this.getTheme(input.customThemeId)
        if (!target) {
          throw ApiError.notFound(`Custom theme not found: ${input.customThemeId}`)
        }
        if (input.scope === 'light' && target.baseGround !== 'light') {
          throw ApiError.badRequest('Only light-ground themes can be assigned to light mode.')
        }
        if (input.scope === 'dark' && target.baseGround !== 'dark') {
          throw ApiError.badRequest('Only dark-ground themes can be assigned to dark mode.')
        }
        if (input.scope === 'light') {
          await this.writeStateFile({ lightCustomThemeId: target.id })
        } else if (input.scope === 'dark') {
          await this.writeStateFile({ darkCustomThemeId: target.id })
        } else {
          await this.writeStateFile({
            activeCustomThemeId: target.id,
            ...(target.baseGround === 'light' ? { lightCustomThemeId: target.id } : { darkCustomThemeId: target.id }),
          })
        }
      } else {
        if (input.scope === 'light') {
          await this.writeStateFile({ lightCustomThemeId: null })
        } else if (input.scope === 'dark') {
          await this.writeStateFile({ darkCustomThemeId: null })
        } else {
          await this.writeStateFile({ activeCustomThemeId: null })
        }
      }

      if (input.clearPreview !== false) {
        this.previewDraft = null
        this.previewHistory = []
      }

      return this.notifyListeners()
    })
  }

  async deleteTheme(id: string): Promise<ThemeStateSnapshot> {
    return this.enqueueWrite(async () => {
      const safeId = normalizeThemeId(id)
      const existing = await this.getTheme(safeId)
      if (!existing) {
        throw ApiError.notFound(`Custom theme not found: ${id}`)
      }
      await fs.unlink(this.getThemePath(safeId)).catch(() => undefined)
      const state = await this.readStateFile()
      await this.writeStateFile({
        activeCustomThemeId: state.activeCustomThemeId === safeId ? null : state.activeCustomThemeId,
        lightCustomThemeId: state.lightCustomThemeId === safeId ? null : state.lightCustomThemeId,
        darkCustomThemeId: state.darkCustomThemeId === safeId ? null : state.darkCustomThemeId,
      })
      return this.notifyListeners()
    })
  }

  async listAssets(): Promise<UploadedThemeAsset[]> {
    const dir = this.getAssetsDir()
    let entries: string[]
    try {
      entries = await fs.readdir(dir)
    } catch {
      return []
    }
    const assets: UploadedThemeAsset[] = []
    for (const file of entries) {
      if (file.endsWith('.tmp')) continue
      const ext = path.extname(file).toLowerCase()
      const mimeType = mimeForExt(ext)
      if (!mimeType) continue
      const id = path.basename(file, ext)
      if (!THEME_ASSET_ID_RE.test(id)) continue
      try {
        const stat = await fs.stat(path.join(dir, file))
        if (!stat.isFile()) continue
        assets.push({
          id,
          ref: `asset:${id}`,
          mimeType,
          sizeBytes: stat.size,
          createdAt: stat.mtime.toISOString(),
        })
      } catch {
        // Ignore unreadable entries
      }
    }
    assets.sort((a, b) => b.createdAt.localeCompare(a.createdAt))
    return assets
  }

  async saveAsset(
    bytes: Uint8Array,
    options?: { name?: string },
  ): Promise<UploadedThemeAsset> {
    if (bytes.byteLength === 0 || bytes.byteLength > MAX_THEME_ASSET_BYTES) {
      throw ApiError.badRequest(`Theme asset must be between 1 byte and ${MAX_THEME_ASSET_BYTES} bytes (4 MB).`)
    }
    const detected = detectThemeImageFormat(bytes)
    if (!detected) {
      throw ApiError.badRequest('Unsupported image format. Only PNG, JPEG, and WebP images are supported.')
    }
    const stem = (options?.name ?? 'skin')
      .replace(/\.[^.]+$/, '')
      .toLowerCase()
      .replace(/[^a-z0-9_-]+/g, '-')
      .replace(/-+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 28)
    const suffix = crypto.randomBytes(4).toString('hex')
    const id = `${stem || 'skin'}-${suffix}`
    const dir = this.getAssetsDir()
    await fs.mkdir(dir, { recursive: true })
    const filePath = path.join(dir, `${id}.${detected.ext}`)
    const tempPath = `${filePath}.${process.pid}.${crypto.randomUUID()}.tmp`
    await fs.writeFile(tempPath, bytes)
    await fs.rename(tempPath, filePath)
    return {
      id,
      ref: `asset:${id}`,
      mimeType: detected.mimeType,
      sizeBytes: bytes.byteLength,
      createdAt: new Date().toISOString(),
    }
  }

  async readAsset(assetId: string): Promise<{ bytes: Uint8Array; mimeType: 'image/png' | 'image/jpeg' | 'image/webp' } | null> {
    const trimmed = assetId.trim()
    if (!THEME_ASSET_ID_RE.test(trimmed)) return null
    const dir = this.getAssetsDir()
    for (const [ext, mimeType] of [['webp', 'image/webp'], ['png', 'image/png'], ['jpg', 'image/jpeg']] as const) {
      const candidate = path.join(dir, `${trimmed}.${ext}`)
      try {
        const bytes = await fs.readFile(candidate)
        return { bytes: new Uint8Array(bytes), mimeType }
      } catch {
        // Try next supported extension
      }
    }
    return null
  }

  async deleteAsset(assetId: string): Promise<boolean> {
    const trimmed = assetId.trim()
    if (!THEME_ASSET_ID_RE.test(trimmed)) return false
    const dir = this.getAssetsDir()
    let removed = false
    for (const ext of ['webp', 'png', 'jpg'] as const) {
      try {
        await fs.unlink(path.join(dir, `${trimmed}.${ext}`))
        removed = true
      } catch {
        // Ignore missing extension
      }
    }
    return removed
  }
}

export const themeService = new ThemeService()
