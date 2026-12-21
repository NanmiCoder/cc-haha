/**
 * Server-Side CC-Haha Skin Pack (.cchaha-skin.zip) Packager & Safe Importer
 *
 * Bundles `theme.json` + local image assets (`assets/*`) into a portable zip,
 * and safely validates, previews (dry-run), and imports `.cchaha-skin.zip` or
 * single-file `.theme.json` uploads with zero arbitrary CSS/JS execution.
 */

import { deflateRawSync, inflateRawSync } from 'node:zlib'
import { ApiError } from '../middleware/errorHandler.js'
import {
  MAX_SKIN_PACK_ENTRIES,
  MAX_SKIN_PACK_JSON_BYTES,
  MAX_SKIN_PACK_UNCOMPRESSED_BYTES,
  MAX_SKIN_PACK_ZIP_BYTES,
  normalizeSkinPackAssetPath,
} from '../../shared/themeSkinPackSpec.js'
import {
  BUILTIN_MASCOT_IDS,
  BUILTIN_WALLPAPER_IDS,
  parseUploadedAssetRef,
  sanitizeCustomThemeVisuals,
  type CustomThemeVisuals,
} from '../../shared/themeVisualCatalog.js'
import {
  CUSTOM_THEME_SCHEMA_VERSION,
  compileCustomTheme,
  normalizeThemeId,
  validateThemeInput,
  type ContrastAuditReport,
  type CustomThemeDefinition,
  type CustomThemeSwatch,
  type ThemeBaseGround,
  type ThemeStateSnapshot,
} from './themeSpec.js'
import { detectThemeImageFormat, type ThemeService } from './themeService.js'

const MAX_SINGLE_ASSET_BYTES = 4 * 1024 * 1024
const UTF8_ENCODER = new TextEncoder()
const UTF8_DECODER = new TextDecoder('utf-8')

const CRC32_TABLE = (() => {
  const table = new Uint32Array(256)
  for (let i = 0; i < 256; i += 1) {
    let c = i
    for (let k = 0; k < 8; k += 1) {
      c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1)
    }
    table[i] = c >>> 0
  }
  return table
})()

function crc32(bytes: Uint8Array): number {
  let c = 0xffffffff
  for (let i = 0; i < bytes.byteLength; i += 1) {
    c = CRC32_TABLE[(c ^ bytes[i]!) & 0xff]! ^ (c >>> 8)
  }
  return (c ^ 0xffffffff) >>> 0
}

function parseZipArchive(bytes: Uint8Array): Map<string, Uint8Array> {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  if (bytes.byteLength < 22) {
    throw ApiError.badRequest('Invalid or corrupted skin pack ZIP archive.')
  }

  // Locate End of Central Directory (EOCD) scanning backwards
  const minEocdOffset = Math.max(0, bytes.byteLength - 22 - 0xffff)
  let eocdOffset = -1
  for (let pos = bytes.byteLength - 22; pos >= minEocdOffset; pos -= 1) {
    if (view.getUint32(pos, true) === 0x06054b50) {
      const commentLen = view.getUint16(pos + 20, true)
      if (pos + 22 + commentLen === bytes.byteLength) {
        eocdOffset = pos
        break
      }
    }
  }
  if (eocdOffset < 0) {
    throw ApiError.badRequest('Invalid or corrupted skin pack ZIP archive.')
  }

  const diskNumber = view.getUint16(eocdOffset + 4, true)
  const cdDisk = view.getUint16(eocdOffset + 6, true)
  const entryCount = view.getUint16(eocdOffset + 10, true)
  const cdSize = view.getUint32(eocdOffset + 12, true)
  const cdOffset = view.getUint32(eocdOffset + 16, true)

  if (diskNumber !== 0 || cdDisk !== 0 || entryCount === 0xffff || cdOffset === 0xffffffff || cdSize === 0xffffffff) {
    throw ApiError.badRequest('Unsupported multi-disk or ZIP64 skin pack archive.')
  }
  if (cdOffset + cdSize > eocdOffset) {
    throw ApiError.badRequest('Corrupted skin pack ZIP central directory.')
  }

  const rawMap = new Map<string, Uint8Array>()
  let cursor = cdOffset
  let keptEntries = 0
  let totalUncompressed = 0

  for (let i = 0; i < entryCount; i += 1) {
    if (cursor + 46 > cdOffset + cdSize || view.getUint32(cursor, true) !== 0x02014b50) {
      throw ApiError.badRequest('Corrupted skin pack ZIP central directory entry.')
    }
    const flags = view.getUint16(cursor + 8, true)
    const method = view.getUint16(cursor + 10, true)
    const expectedCrc = view.getUint32(cursor + 16, true)
    const compressedSize = view.getUint32(cursor + 20, true)
    const uncompressedSize = view.getUint32(cursor + 24, true)
    const nameLen = view.getUint16(cursor + 28, true)
    const extraLen = view.getUint16(cursor + 30, true)
    const commentLen = view.getUint16(cursor + 32, true)
    const localHeaderOffset = view.getUint32(cursor + 42, true)

    const nameEnd = cursor + 46 + nameLen
    const nextCursor = nameEnd + extraLen + commentLen
    if (nextCursor > cdOffset + cdSize) {
      throw ApiError.badRequest('Corrupted skin pack ZIP entry bounds.')
    }

    const rawName = UTF8_DECODER.decode(bytes.subarray(cursor + 46, nameEnd))
    cursor = nextCursor

    const safe = sanitizeZipEntryPath(rawName)
    if (!safe) continue

    keptEntries += 1
    if (keptEntries > MAX_SKIN_PACK_ENTRIES) {
      throw ApiError.badRequest(`Skin pack contains too many files (max ${MAX_SKIN_PACK_ENTRIES}).`)
    }
    totalUncompressed += uncompressedSize
    if (totalUncompressed > MAX_SKIN_PACK_UNCOMPRESSED_BYTES) {
      throw ApiError.badRequest(`Skin pack uncompressed size exceeds limit (${MAX_SKIN_PACK_UNCOMPRESSED_BYTES} bytes).`)
    }
    if ((flags & 0x0001) !== 0) {
      throw ApiError.badRequest('Encrypted skin pack archives are not supported.')
    }
    if (method !== 0 && method !== 8) {
      throw ApiError.badRequest(`Unsupported ZIP compression method (${method}) in skin pack.`)
    }

    if (localHeaderOffset + 30 > bytes.byteLength || view.getUint32(localHeaderOffset, true) !== 0x04034b50) {
      throw ApiError.badRequest('Corrupted skin pack ZIP local file header.')
    }
    const lfNameLen = view.getUint16(localHeaderOffset + 26, true)
    const lfExtraLen = view.getUint16(localHeaderOffset + 28, true)
    const dataStart = localHeaderOffset + 30 + lfNameLen + lfExtraLen
    const dataEnd = dataStart + compressedSize
    if (dataEnd > bytes.byteLength) {
      throw ApiError.badRequest('Corrupted skin pack ZIP payload bounds.')
    }

    const compressed = bytes.subarray(dataStart, dataEnd)
    let payload: Uint8Array
    if (method === 0) {
      payload = compressed.slice()
    } else {
      try {
        payload = new Uint8Array(
          inflateRawSync(compressed, { maxOutputLength: MAX_SKIN_PACK_UNCOMPRESSED_BYTES }),
        )
      } catch {
        throw ApiError.badRequest('Failed to decompress skin pack ZIP entry.')
      }
    }

    if (payload.byteLength !== uncompressedSize || crc32(payload) !== expectedCrc) {
      throw ApiError.badRequest('Skin pack ZIP entry checksum mismatch.')
    }
    rawMap.set(safe, payload)
  }

  return rawMap
}

function buildZipArchive(entries: Array<{ name: string; data: Uint8Array; compress: boolean }>): Uint8Array {
  const localParts: Uint8Array[] = []
  const cdParts: Uint8Array[] = []
  let localOffset = 0

  for (const entry of entries) {
    const nameBytes = UTF8_ENCODER.encode(entry.name)
    const crc = crc32(entry.data)
    const method = entry.compress ? 8 : 0
    const compressed = entry.compress
      ? new Uint8Array(deflateRawSync(entry.data, { level: 6 }))
      : entry.data

    const localHeader = new Uint8Array(30 + nameBytes.byteLength)
    const lv = new DataView(localHeader.buffer)
    lv.setUint32(0, 0x04034b50, true)
    lv.setUint16(4, 20, true) // version needed: 2.0
    lv.setUint16(6, 0x0800, true) // UTF-8 filename flag
    lv.setUint16(8, method, true)
    lv.setUint16(10, 0, true) // mod time
    lv.setUint16(12, 0x0021, true) // mod date (1980-01-01)
    lv.setUint32(14, crc, true)
    lv.setUint32(18, compressed.byteLength, true)
    lv.setUint32(22, entry.data.byteLength, true)
    lv.setUint16(26, nameBytes.byteLength, true)
    lv.setUint16(28, 0, true) // extra len
    localHeader.set(nameBytes, 30)

    localParts.push(localHeader, compressed)

    const cdHeader = new Uint8Array(46 + nameBytes.byteLength)
    const cv = new DataView(cdHeader.buffer)
    cv.setUint32(0, 0x02014b50, true)
    cv.setUint16(4, 20, true) // version made by
    cv.setUint16(6, 20, true) // version needed
    cv.setUint16(8, 0x0800, true) // UTF-8 flag
    cv.setUint16(10, method, true)
    cv.setUint16(12, 0, true)
    cv.setUint16(14, 0x0021, true)
    cv.setUint32(16, crc, true)
    cv.setUint32(20, compressed.byteLength, true)
    cv.setUint32(24, entry.data.byteLength, true)
    cv.setUint16(28, nameBytes.byteLength, true)
    cv.setUint16(30, 0, true) // extra len
    cv.setUint16(32, 0, true) // comment len
    cv.setUint16(34, 0, true) // disk start
    cv.setUint16(36, 0, true) // internal attrs
    cv.setUint32(38, 0, true) // external attrs
    cv.setUint32(42, localOffset, true)
    cdHeader.set(nameBytes, 46)
    cdParts.push(cdHeader)

    localOffset += localHeader.byteLength + compressed.byteLength
  }

  let cdSize = 0
  for (const part of cdParts) cdSize += part.byteLength

  const eocd = new Uint8Array(22)
  const ev = new DataView(eocd.buffer)
  ev.setUint32(0, 0x06054b50, true)
  ev.setUint16(4, 0, true)
  ev.setUint16(6, 0, true)
  ev.setUint16(8, entries.length, true)
  ev.setUint16(10, entries.length, true)
  ev.setUint32(12, cdSize, true)
  ev.setUint32(16, localOffset, true)
  ev.setUint16(20, 0, true)

  const out = new Uint8Array(localOffset + cdSize + 22)
  let pos = 0
  for (const part of localParts) {
    out.set(part, pos)
    pos += part.byteLength
  }
  for (const part of cdParts) {
    out.set(part, pos)
    pos += part.byteLength
  }
  out.set(eocd, pos)
  return out
}

export type SkinPackBundledAssetSummary = {
  slot: 'wallpaper' | 'mascot'
  path: string
  mimeType: 'image/png' | 'image/jpeg' | 'image/webp'
  sizeBytes: number
}

export type SkinPackInspectResult = {
  format: 'zip' | 'json'
  id?: string
  name: string
  description?: string
  baseGround: ThemeBaseGround
  windowBackground: string
  swatch: CustomThemeSwatch
  contrast: ContrastAuditReport
  visuals?: CustomThemeVisuals
  bundledAssets: SkinPackBundledAssetSummary[]
}

export type SkinPackImportResult = {
  format: 'zip' | 'json'
  theme: CustomThemeDefinition & { compiledTokens: Record<string, string>; contrast: ContrastAuditReport }
  snapshot: ThemeStateSnapshot
  importedAssets: Array<{ slot: 'wallpaper' | 'mascot'; ref: string; mimeType: string; sizeBytes: number }>
}

function isZipMagic(bytes: Uint8Array): boolean {
  return bytes.byteLength >= 4 &&
    bytes[0] === 0x50 &&
    bytes[1] === 0x4b &&
    (bytes[2] === 0x03 || bytes[2] === 0x05 || bytes[2] === 0x07) &&
    (bytes[3] === 0x04 || bytes[3] === 0x06 || bytes[3] === 0x08)
}

function extForMime(mimeType: 'image/png' | 'image/jpeg' | 'image/webp'): string {
  if (mimeType === 'image/png') return 'png'
  if (mimeType === 'image/jpeg') return 'jpg'
  return 'webp'
}

function sanitizeZipEntryPath(rawPath: string): string | null {
  const normalized = rawPath.replace(/\\/g, '/').replace(/^\.\//, '')
  if (!normalized || normalized.endsWith('/')) return null
  if (normalized.startsWith('/') || normalized.includes('\0')) return null
  const segments = normalized.split('/')
  if (segments.some((seg) => !seg || seg === '.' || seg === '..')) return null
  if (segments[0] === '__MACOSX' || segments[segments.length - 1] === '.DS_Store') return null
  return normalized
}

function unwrapZipEntries(bytes: Uint8Array): Map<string, Uint8Array> {
  if (bytes.byteLength === 0 || bytes.byteLength > MAX_SKIN_PACK_ZIP_BYTES) {
    throw ApiError.badRequest(`Skin pack archive must be between 1 byte and ${MAX_SKIN_PACK_ZIP_BYTES} bytes (12 MB).`)
  }

  const rawMap = parseZipArchive(bytes)
  if (rawMap.size === 0) {
    throw ApiError.badRequest('Skin pack archive is empty.')
  }

  // Support both root-level `theme.json` and single top-level directory `<skin>/theme.json`
  if (rawMap.has('theme.json') || rawMap.has('manifest.json')) {
    return rawMap
  }
  const topPrefixes = new Set<string>()
  for (const key of rawMap.keys()) {
    const slash = key.indexOf('/')
    if (slash <= 0) {
      topPrefixes.clear()
      break
    }
    topPrefixes.add(key.slice(0, slash))
  }
  if (topPrefixes.size === 1) {
    const prefix = `${[...topPrefixes][0]!}/`
    const stripped = new Map<string, Uint8Array>()
    for (const [key, data] of rawMap.entries()) {
      const nextKey = key.slice(prefix.length)
      if (nextKey) stripped.set(nextKey, data)
    }
    return stripped
  }
  return rawMap
}

function parseManifestObject(rawJson: string): Record<string, unknown> {
  let parsed: unknown
  try {
    parsed = JSON.parse(rawJson)
  } catch {
    throw ApiError.badRequest('Invalid JSON in theme manifest.')
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw ApiError.badRequest('Theme manifest must be a JSON object.')
  }
  return parsed as Record<string, unknown>
}

function extractCoreThemeFields(parsed: Record<string, unknown>, nameOverride?: string, idOverride?: string) {
  const manifestName = typeof parsed.name === 'string' ? parsed.name.trim() : ''
  const trimmedNameOverride = nameOverride?.trim() || undefined
  const name = trimmedNameOverride || manifestName
  if (!name) {
    throw ApiError.badRequest('Theme manifest must include a non-empty "name" field.')
  }
  if (parsed.baseGround !== 'light' && parsed.baseGround !== 'dark') {
    throw ApiError.badRequest('Theme manifest must include "baseGround": "light" or "dark".')
  }
  if (!parsed.tokens || typeof parsed.tokens !== 'object' || Array.isArray(parsed.tokens)) {
    throw ApiError.badRequest('Theme manifest must include a "tokens" object.')
  }
  const tokens: Record<string, string> = {}
  for (const [k, v] of Object.entries(parsed.tokens as Record<string, unknown>)) {
    if (typeof v !== 'string') {
      throw ApiError.badRequest(`Invalid token value for ${k}`)
    }
    tokens[k] = v
  }
  const terminalTokens = (parsed.terminalTokens && typeof parsed.terminalTokens === 'object' && !Array.isArray(parsed.terminalTokens))
    ? Object.fromEntries(
        Object.entries(parsed.terminalTokens as Record<string, unknown>).filter((entry): entry is [string, string] => typeof entry[1] === 'string'),
      )
    : undefined

  const manifestId = typeof parsed.id === 'string' ? parsed.id.trim() || undefined : undefined
  const trimmedIdOverride = idOverride?.trim() || undefined
  const renamedByUser = Boolean(trimmedNameOverride && trimmedNameOverride !== manifestName)

  return {
    id: trimmedIdOverride || (renamedByUser ? undefined : manifestId),
    idOverride: trimmedIdOverride,
    manifestId,
    manifestName,
    nameOverride: trimmedNameOverride,
    name,
    description: typeof parsed.description === 'string' ? parsed.description.trim() : undefined,
    baseGround: parsed.baseGround as ThemeBaseGround,
    tokens,
    terminalTokens: terminalTokens && Object.keys(terminalTokens).length > 0 ? terminalTokens : undefined,
    windowBackground: typeof parsed.windowBackground === 'string' ? parsed.windowBackground.trim() : undefined,
    rawVisuals: (parsed.visuals && typeof parsed.visuals === 'object' && !Array.isArray(parsed.visuals))
      ? parsed.visuals as Record<string, unknown>
      : undefined,
  }
}

async function resolveUniqueImportThemeId(
  core: ReturnType<typeof extractCoreThemeFields>,
  service: ThemeService,
): Promise<string> {
  if (core.idOverride) {
    return normalizeThemeId(core.idOverride)
  }
  const renamedByUser = Boolean(core.nameOverride && core.nameOverride !== core.manifestName)
  const baseCandidate = normalizeThemeId(
    renamedByUser ? core.name : (core.manifestId || core.name),
  )
  const existingIds = new Set((await service.listThemes()).map((item) => item.id))
  if (!existingIds.has(baseCandidate)) {
    return baseCandidate
  }
  for (let suffix = 2; suffix < 1000; suffix += 1) {
    const suffixText = `-${suffix}`
    const maxPrefix = Math.max(1, 48 - suffixText.length)
    const candidate = `${baseCandidate.slice(0, maxPrefix).replace(/-+$/g, '')}${suffixText}`
    if (!existingIds.has(candidate)) {
      return candidate
    }
  }
  return normalizeThemeId(`${baseCandidate.slice(0, 38)}-${Date.now().toString(36)}`)
}

async function resolveBundledVisualAssets(
  rawVisuals: Record<string, unknown> | undefined,
  zipEntries: Map<string, Uint8Array> | null,
  service?: ThemeService,
): Promise<{
  bundledAssets: Array<SkinPackBundledAssetSummary & { bytes: Uint8Array }>
  sanitizedPreviewVisuals?: CustomThemeVisuals
}> {
  if (!rawVisuals) return { bundledAssets: [] }
  const bundledAssets: Array<SkinPackBundledAssetSummary & { bytes: Uint8Array }> = []
  const cloned: Record<string, unknown> = {
    ...(rawVisuals.chrome && typeof rawVisuals.chrome === 'object' && !Array.isArray(rawVisuals.chrome)
      ? { chrome: { ...(rawVisuals.chrome as Record<string, unknown>) } }
      : {}),
  }

  const resolveSlot = async (
    slot: 'wallpaper' | 'mascot',
    field: 'source' | 'assetId',
  ) => {
    const rawSlot = rawVisuals[slot]
    if (!rawSlot || typeof rawSlot !== 'object' || Array.isArray(rawSlot)) return
    const slotObj = { ...(rawSlot as Record<string, unknown>) }
    const rawRef = typeof slotObj[field] === 'string' ? (slotObj[field] as string).trim() : ''
    if (!rawRef) {
      throw ApiError.badRequest(`Skin pack visual ${slot}.${field} must be a non-empty string.`)
    }

    // 1. Built-in preset IDs are allowed directly
    const isBuiltin = slot === 'wallpaper' ? BUILTIN_WALLPAPER_IDS.has(rawRef) : BUILTIN_MASCOT_IDS.has(rawRef)
    if (isBuiltin) {
      slotObj[field] = rawRef
      cloned[slot] = slotObj
      return
    }

    // 2. Local uploaded asset refs (`asset:<id>`) are rejected in portable ZIP packs,
    //    and validated to exist locally in single-file JSON imports.
    const uploadedAssetId = parseUploadedAssetRef(rawRef)
    if (uploadedAssetId) {
      if (zipEntries) {
        throw ApiError.badRequest(
          `Portable .cchaha-skin.zip cannot reference machine-local "${rawRef}" for ${slot}. Bundle the image under ./assets/ instead.`,
        )
      }
      const existingAsset = service ? await service.readAsset(uploadedAssetId) : null
      if (!existingAsset) {
        throw ApiError.badRequest(
          `Referenced local ${slot} asset "${rawRef}" was not found on this machine. Export as .cchaha-skin.zip to bundle images.`,
        )
      }
      slotObj[field] = rawRef
      cloned[slot] = slotObj
      return
    }

    // 3. Relative image path inside the skin pack archive
    const relPath = normalizeSkinPackAssetPath(rawRef)
    if (!relPath) {
      throw ApiError.badRequest(
        `Unsupported or unsafe ${slot} asset reference "${rawRef}". Only built-in preset IDs or relative PNG/JPEG/WebP files under ./assets/ are allowed.`,
      )
    }
    if (!zipEntries) {
      throw ApiError.badRequest(`Relative asset path "${rawRef}" requires a .cchaha-skin.zip archive.`)
    }
    const bytes = zipEntries.get(relPath)
    if (!bytes) {
      throw ApiError.badRequest(`Skin pack is missing referenced ${slot} asset: ${relPath}`)
    }
    if (bytes.byteLength === 0 || bytes.byteLength > MAX_SINGLE_ASSET_BYTES) {
      throw ApiError.badRequest(`Bundled ${slot} asset "${relPath}" exceeds the 4 MB limit.`)
    }
    const detected = detectThemeImageFormat(bytes)
    if (!detected) {
      throw ApiError.badRequest(`Bundled ${slot} asset "${relPath}" is not a valid PNG, JPEG, or WebP image.`)
    }
    bundledAssets.push({
      slot,
      path: relPath,
      mimeType: detected.mimeType,
      sizeBytes: bytes.byteLength,
      bytes,
    })
    // Use a valid synthetic ref for dry-run sanitization & compilation
    slotObj[field] = `asset:pack-${slot}-preview`
    cloned[slot] = slotObj
  }

  await resolveSlot('wallpaper', 'source')
  await resolveSlot('mascot', 'assetId')

  return {
    bundledAssets,
    sanitizedPreviewVisuals: sanitizeCustomThemeVisuals(cloned),
  }
}

function assertSkinPackByteLimit(bytes: Uint8Array, isZip: boolean): void {
  if (bytes.byteLength === 0) {
    throw ApiError.badRequest('Skin pack payload is empty.')
  }
  const limit = isZip ? MAX_SKIN_PACK_ZIP_BYTES : MAX_SKIN_PACK_JSON_BYTES
  if (bytes.byteLength > limit) {
    const label = isZip ? '12 MB' : '1 MB'
    throw ApiError.badRequest(`Skin pack ${isZip ? 'archive' : 'JSON manifest'} exceeds the ${label} limit.`)
  }
}

export async function inspectSkinPack(
  bytes: Uint8Array,
  options?: { name?: string; id?: string; service?: ThemeService },
): Promise<SkinPackInspectResult> {
  const isZip = isZipMagic(bytes)
  assertSkinPackByteLimit(bytes, isZip)
  const zipEntries = isZip ? unwrapZipEntries(bytes) : null
  const manifestBytes = zipEntries
    ? (zipEntries.get('theme.json') ?? zipEntries.get('manifest.json'))
    : bytes
  if (!manifestBytes) {
    throw ApiError.badRequest('Skin pack archive must contain a theme.json file.')
  }

  const parsed = parseManifestObject(UTF8_DECODER.decode(manifestBytes))
  const core = extractCoreThemeFields(parsed, options?.name, options?.id)
  const { bundledAssets, sanitizedPreviewVisuals } = await resolveBundledVisualAssets(
    core.rawVisuals,
    zipEntries,
    options?.service,
  )

  const validation = validateThemeInput({
    id: core.id,
    name: core.name,
    description: core.description,
    baseGround: core.baseGround,
    tokens: core.tokens,
    terminalTokens: core.terminalTokens,
    windowBackground: core.windowBackground,
    visuals: sanitizedPreviewVisuals,
  })
  if (!validation.valid) {
    throw ApiError.badRequest(validation.errors.join('; '))
  }

  const compiled = compileCustomTheme({
    baseGround: core.baseGround,
    tokens: validation.sanitizedTokens,
    terminalTokens: validation.sanitizedTerminalTokens,
    windowBackground: core.windowBackground,
    visuals: sanitizedPreviewVisuals,
  })

  return {
    format: isZip ? 'zip' : 'json',
    ...(core.id ? { id: core.id } : {}),
    name: core.name,
    ...(core.description ? { description: core.description } : {}),
    baseGround: core.baseGround,
    windowBackground: compiled.windowBackground,
    swatch: compiled.swatch,
    contrast: compiled.contrast,
    ...(compiled.visuals ? { visuals: compiled.visuals } : {}),
    bundledAssets: bundledAssets.map(({ slot, path: assetPath, mimeType, sizeBytes }) => ({
      slot,
      path: assetPath,
      mimeType,
      sizeBytes,
    })),
  }
}

export async function importSkinPack(
  bytes: Uint8Array,
  service: ThemeService,
  options?: { name?: string; id?: string; activate?: boolean },
): Promise<SkinPackImportResult> {
  const isZip = isZipMagic(bytes)
  assertSkinPackByteLimit(bytes, isZip)
  const zipEntries = isZip ? unwrapZipEntries(bytes) : null
  const manifestBytes = zipEntries
    ? (zipEntries.get('theme.json') ?? zipEntries.get('manifest.json'))
    : bytes
  if (!manifestBytes) {
    throw ApiError.badRequest('Skin pack archive must contain a theme.json file.')
  }

  const parsed = parseManifestObject(UTF8_DECODER.decode(manifestBytes))
  const core = extractCoreThemeFields(parsed, options?.name, options?.id)
  const { bundledAssets, sanitizedPreviewVisuals } = await resolveBundledVisualAssets(
    core.rawVisuals,
    zipEntries,
    service,
  )

  const targetId = await resolveUniqueImportThemeId(core, service)

  const validation = validateThemeInput({
    id: targetId,
    name: core.name,
    description: core.description,
    baseGround: core.baseGround,
    tokens: core.tokens,
    terminalTokens: core.terminalTokens,
    windowBackground: core.windowBackground,
    visuals: sanitizedPreviewVisuals,
  })
  if (!validation.valid) {
    throw ApiError.badRequest(validation.errors.join('; '))
  }

  // Persist bundled image assets (deduplicated by relative zip path) and rewrite refs
  const savedByPath = new Map<string, { assetId: string; ref: string; mimeType: string; sizeBytes: number }>()
  const newlySavedAssetIds: string[] = []
  const importedAssets: Array<{ slot: 'wallpaper' | 'mascot'; ref: string; mimeType: string; sizeBytes: number }> = []
  try {
    for (const item of bundledAssets) {
      let saved = savedByPath.get(item.path)
      if (!saved) {
        const filename = item.path.split('/').pop() ?? item.slot
        const uploaded = await service.saveAsset(item.bytes, { name: filename })
        saved = { assetId: uploaded.id, ref: uploaded.ref, mimeType: uploaded.mimeType, sizeBytes: uploaded.sizeBytes }
        savedByPath.set(item.path, saved)
        newlySavedAssetIds.push(uploaded.id)
      }
      importedAssets.push({ slot: item.slot, ref: saved.ref, mimeType: saved.mimeType, sizeBytes: saved.sizeBytes })
    }

    let finalVisuals: CustomThemeVisuals | undefined = sanitizedPreviewVisuals
    if (finalVisuals && bundledAssets.length > 0) {
      const next: CustomThemeVisuals = { ...finalVisuals }
      for (const item of bundledAssets) {
        const saved = savedByPath.get(item.path)
        if (!saved) continue
        if (item.slot === 'wallpaper' && next.wallpaper) {
          next.wallpaper = { ...next.wallpaper, source: saved.ref }
        }
        if (item.slot === 'mascot' && next.mascot) {
          next.mascot = { ...next.mascot, assetId: saved.ref }
        }
      }
      finalVisuals = sanitizeCustomThemeVisuals(next)
    }

    const { theme, snapshot } = await service.saveTheme(
      {
        id: targetId,
        name: core.name,
        description: core.description,
        baseGround: core.baseGround,
        tokens: validation.sanitizedTokens,
        terminalTokens: validation.sanitizedTerminalTokens,
        windowBackground: core.windowBackground,
        visuals: finalVisuals,
      },
      { activate: options?.activate !== false },
    )

    return {
      format: isZip ? 'zip' : 'json',
      theme,
      snapshot,
      importedAssets,
    }
  } catch (error) {
    // Roll back any newly persisted assets if saving the theme fails
    for (const assetId of newlySavedAssetIds) {
      await service.deleteAsset(assetId).catch(() => {})
    }
    throw error
  }
}

export async function exportSkinPackZip(
  themeId: string,
  service: ThemeService,
): Promise<{ filename: string; bytes: Uint8Array }> {
  const theme = await service.getTheme(themeId)
  if (!theme) {
    throw ApiError.notFound(`Custom theme not found: ${themeId}`)
  }

  const entries: Array<{ name: string; data: Uint8Array; compress: boolean }> = []
  let portableVisuals: CustomThemeVisuals | undefined = theme.visuals
    ? {
        ...(theme.visuals.wallpaper ? { wallpaper: { ...theme.visuals.wallpaper } } : {}),
        ...(theme.visuals.mascot ? { mascot: { ...theme.visuals.mascot } } : {}),
        ...(theme.visuals.chrome ? { chrome: { ...theme.visuals.chrome } } : {}),
      }
    : undefined

  const exportedAssetPaths = new Map<string, string>()
  const bundleUploadedAsset = async (ref: string): Promise<string | null> => {
    const assetId = parseUploadedAssetRef(ref)
    if (!assetId) return ref
    const already = exportedAssetPaths.get(assetId)
    if (already) return already
    const loaded = await service.readAsset(assetId)
    if (!loaded) return null
    const relPath = `assets/${assetId}.${extForMime(loaded.mimeType)}`
    entries.push({ name: relPath, data: loaded.bytes, compress: false })
    const portableRef = `./${relPath}`
    exportedAssetPaths.set(assetId, portableRef)
    return portableRef
  }

  if (portableVisuals?.wallpaper) {
    const resolved = await bundleUploadedAsset(portableVisuals.wallpaper.source)
    if (resolved) {
      portableVisuals.wallpaper.source = resolved
    } else {
      delete portableVisuals.wallpaper
    }
  }
  if (portableVisuals?.mascot) {
    const resolved = await bundleUploadedAsset(portableVisuals.mascot.assetId)
    if (resolved) {
      portableVisuals.mascot.assetId = resolved
    } else {
      delete portableVisuals.mascot
    }
  }
  if (portableVisuals && !portableVisuals.wallpaper && !portableVisuals.mascot && !portableVisuals.chrome) {
    portableVisuals = undefined
  }

  const manifest = {
    schemaVersion: CUSTOM_THEME_SCHEMA_VERSION,
    id: theme.id,
    name: theme.name,
    ...(theme.description ? { description: theme.description } : {}),
    baseGround: theme.baseGround,
    tokens: theme.tokens,
    ...(theme.terminalTokens && Object.keys(theme.terminalTokens).length > 0 ? { terminalTokens: theme.terminalTokens } : {}),
    windowBackground: theme.windowBackground,
    ...(portableVisuals ? { visuals: portableVisuals } : {}),
  }

  entries.unshift({
    name: 'theme.json',
    data: UTF8_ENCODER.encode(`${JSON.stringify(manifest, null, 2)}\n`),
    compress: true,
  })
  const bytes = buildZipArchive(entries)
  return {
    filename: `${theme.id}.cchaha-skin.zip`,
    bytes,
  }
}
