import { afterEach, beforeEach, describe, expect, it } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import { strToU8, unzipSync, zipSync } from 'fflate'
import { handleThemesApi } from '../api/themes.js'
import { ThemeService } from './themeService.js'
import { exportSkinPackZip, importSkinPack, inspectSkinPack } from './themeSkinPack.js'
import { buildExternalSkinAuthoringPrompt } from '../../shared/themeSkinPackSpec.js'

const VALID_PNG_BYTES = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a6qQAAAAASUVORK5CYII=',
  'base64',
)

describe('Theme Skin Pack (.cchaha-skin.zip)', () => {
  let tmpDir: string
  let service: ThemeService

  beforeEach(() => {
    tmpDir = mkdtempSync(path.join(os.tmpdir(), 'cc-haha-skin-pack-'))
    service = new ThemeService({ themesDir: tmpDir })
  })

  afterEach(() => {
    rmSync(tmpDir, { recursive: true, force: true })
  })

  it('inspects, imports with custom rename, exports self-contained zip, and re-imports cleanly on a fresh service', async () => {
    const manifest = {
      schemaVersion: 1,
      id: 'kawaii-sakura',
      name: 'Original Sakura',
      description: 'Soft cherry blossom skin pack',
      baseGround: 'light',
      tokens: {
        '--cc-bg': '#FFF8F6',
        '--cc-s0': '#F9ECE9',
        '--cc-t1': '#3A2628',
        '--cc-t2': '#6B4F52',
        '--cc-ac': '#B33A5D',
      },
      visuals: {
        wallpaper: { source: './assets/bg.png', scope: 'both', opacity: 0.22, blur: 2 },
        mascot: { assetId: './assets/mascot.png', placement: 'both', opacity: 0.36, scale: 'md' },
        chrome: { radiusStyle: 'soft', surfaceOpacity: 0.90 },
      },
    }

    // Wrap inside a single top-level directory (as macOS Finder / GitHub zips do)
    const zipBytes = zipSync({
      'kawaii-sakura/theme.json': strToU8(JSON.stringify(manifest, null, 2)),
      'kawaii-sakura/assets/bg.png': new Uint8Array(VALID_PNG_BYTES),
      'kawaii-sakura/assets/mascot.png': new Uint8Array(VALID_PNG_BYTES),
    })

    // 1. Dry-run inspect does not write to disk
    const inspect = await inspectSkinPack(zipBytes)
    expect(inspect.format).toBe('zip')
    expect(inspect.name).toBe('Original Sakura')
    expect(inspect.contrast.passed).toBe(true)
    expect(inspect.bundledAssets).toHaveLength(2)
    expect(await service.listAssets()).toHaveLength(0)

    // 2. Import via REST multipart with a user-supplied custom name
    const form = new FormData()
    form.append('file', new File([Buffer.from(zipBytes)], 'kawaii-sakura.cchaha-skin.zip', { type: 'application/zip' }))
    form.append('name', 'My Renamed Sakura')
    const importRes = await handleThemesApi(
      new Request('http://127.0.0.1:3456/api/themes/import-pack', {
        method: 'POST',
        body: form,
      }),
      new URL('http://127.0.0.1:3456/api/themes/import-pack'),
      ['api', 'themes', 'import-pack'],
      service,
    )
    expect(importRes.status).toBe(201)
    const importJson = await importRes.json() as {
      theme: { id: string; name: string; visuals?: { wallpaper?: { source: string }; mascot?: { assetId: string } } }
      importedAssets: Array<{ slot: string; ref: string }>
    }
    expect(importJson.theme.name).toBe('My Renamed Sakura')
    expect(importJson.theme.visuals?.wallpaper?.source.startsWith('asset:')).toBe(true)
    expect(importJson.theme.visuals?.mascot?.assetId.startsWith('asset:')).toBe(true)
    expect(importJson.importedAssets).toHaveLength(2)

    // 3. Export via REST endpoint produces a self-contained portable zip with relative asset paths
    const exportRes = await handleThemesApi(
      new Request(`http://127.0.0.1:3456/api/themes/${importJson.theme.id}/export-pack`),
      new URL(`http://127.0.0.1:3456/api/themes/${importJson.theme.id}/export-pack`),
      ['api', 'themes', importJson.theme.id, 'export-pack'],
      service,
    )
    expect(exportRes.status).toBe(200)
    expect(exportRes.headers.get('Content-Type')).toBe('application/zip')
    const exportedBytes = new Uint8Array(await exportRes.arrayBuffer())
    const exportedEntries = unzipSync(exportedBytes)
    expect(exportedEntries['theme.json']).toBeDefined()
    const exportedAssetKeys = Object.keys(exportedEntries).filter((k) => k.startsWith('assets/'))
    expect(exportedAssetKeys).toHaveLength(2)

    // 4. Re-import exported zip into a completely fresh ThemeService (simulating another machine!)
    const freshDir = mkdtempSync(path.join(os.tmpdir(), 'cc-haha-skin-pack-fresh-'))
    try {
      const freshService = new ThemeService({ themesDir: freshDir })
      const reimported = await importSkinPack(exportedBytes, freshService, { name: 'Cloned Sakura' })
      expect(reimported.theme.name).toBe('Cloned Sakura')
      expect(reimported.importedAssets).toHaveLength(2)
      const freshAssets = await freshService.listAssets()
      expect(freshAssets).toHaveLength(2)
    } finally {
      rmSync(freshDir, { recursive: true, force: true })
    }

    // Also verify direct export helper works
    const directPack = await exportSkinPackZip(importJson.theme.id, service)
    expect(directPack.filename).toBe(`${importJson.theme.id}.cchaha-skin.zip`)
  })

  it('rejects missing assets, path traversal, and non-image disguised files, while still accepting single JSON', async () => {
    // Missing asset referenced by theme.json
    const missingAssetZip = zipSync({
      'theme.json': strToU8(JSON.stringify({
        schemaVersion: 1,
        name: 'Broken',
        baseGround: 'dark',
        tokens: { '--cc-bg': '#141418', '--cc-t1': '#F5F5F7' },
        visuals: { wallpaper: { source: './assets/does-not-exist.png' } },
      })),
    })
    await expect(inspectSkinPack(missingAssetZip)).rejects.toThrow(/missing referenced wallpaper asset/i)

    // Disguised non-image file in assets/
    const fakeImageZip = zipSync({
      'theme.json': strToU8(JSON.stringify({
        schemaVersion: 1,
        name: 'FakeImg',
        baseGround: 'dark',
        tokens: { '--cc-bg': '#141418', '--cc-t1': '#F5F5F7' },
        visuals: { mascot: { assetId: './assets/evil.png' } },
      })),
      'assets/evil.png': strToU8('<script>alert(1)</script>'),
    })
    await expect(inspectSkinPack(fakeImageZip)).rejects.toThrow(/not a valid PNG, JPEG, or WebP/i)

    // Path traversal & external URLs are explicitly rejected (never silently stripped)
    const traversalZip = zipSync({
      'theme.json': strToU8(JSON.stringify({
        schemaVersion: 1,
        name: 'Traversal',
        baseGround: 'dark',
        tokens: { '--cc-bg': '#141418', '--cc-t1': '#F5F5F7' },
        visuals: { wallpaper: { source: '../secret.png' } },
      })),
    })
    await expect(inspectSkinPack(traversalZip)).rejects.toThrow(/unsupported or unsafe wallpaper asset reference/i)

    const externalUrlZip = zipSync({
      'theme.json': strToU8(JSON.stringify({
        schemaVersion: 1,
        name: 'ExternalURL',
        baseGround: 'dark',
        tokens: { '--cc-bg': '#141418', '--cc-t1': '#F5F5F7' },
        visuals: { wallpaper: { source: 'https://evil.example.com/bg.png' } },
      })),
    })
    await expect(inspectSkinPack(externalUrlZip)).rejects.toThrow(/unsupported or unsafe wallpaper asset reference/i)

    // Machine-local asset:<id> missing on target machine is rejected in standalone JSON
    const danglingLocalJson = strToU8(JSON.stringify({
      schemaVersion: 1,
      name: 'Dangling Local Ref',
      baseGround: 'dark',
      tokens: { '--cc-bg': '#141418', '--cc-t1': '#F5F5F7' },
      visuals: { wallpaper: { source: 'asset:missing-12345678' } },
    }))
    await expect(inspectSkinPack(danglingLocalJson, { service })).rejects.toThrow(/was not found on this machine/i)

    // Oversized non-ZIP JSON payload is rejected upfront
    const oversizedJson = new Uint8Array(1024 * 1024 + 16).fill(0x20)
    await expect(inspectSkinPack(oversizedJson)).rejects.toThrow(/exceeds the 1 MB limit/i)

    // Uppercase extensions, spaces, and root-level relative paths inside ZIP succeed without dropping assets
    const flexiblePathsZip = zipSync({
      'theme.json': strToU8(JSON.stringify({
        schemaVersion: 1,
        name: 'Flexible Paths Skin',
        baseGround: 'dark',
        tokens: { '--cc-bg': '#141418', '--cc-t1': '#F5F5F7', '--cc-ac': '#D4A24C' },
        visuals: {
          wallpaper: { source: './assets/My Wallpaper.PNG', opacity: 0.25 },
          mascot: { assetId: './Mascot.PNG', opacity: 0.4 },
        },
      })),
      'assets/My Wallpaper.PNG': new Uint8Array(VALID_PNG_BYTES),
      'Mascot.PNG': new Uint8Array(VALID_PNG_BYTES),
    })
    const flexInspect = await inspectSkinPack(flexiblePathsZip)
    expect(flexInspect.bundledAssets).toHaveLength(2)
    expect(flexInspect.visuals?.wallpaper).toBeDefined()
    expect(flexInspect.visuals?.mascot).toBeDefined()

    // Single-file JSON without relative assets still imports cleanly
    const plainJson = strToU8(JSON.stringify({
      schemaVersion: 1,
      name: 'Plain JSON Skin',
      baseGround: 'light',
      tokens: { '--cc-bg': '#FAF6EE', '--cc-t1': '#3B3226', '--cc-ac': '#A94E28' },
    }))
    const jsonImported = await importSkinPack(plainJson, service, { name: 'Renamed Plain' })
    expect(jsonImported.format).toBe('json')
    expect(jsonImported.theme.name).toBe('Renamed Plain')

    // Ignores macOS __MACOSX junk entries and detects corrupted ZIP payloads
    const macZip = zipSync({
      '__MACOSX/._theme.json': strToU8('junk'),
      'skin/.DS_Store': strToU8('junk'),
      'skin/theme.json': strToU8(JSON.stringify({
        schemaVersion: 1,
        name: 'Mac Archive Skin',
        baseGround: 'light',
        tokens: { '--cc-bg': '#FAF6EE', '--cc-t1': '#3B3226', '--cc-ac': '#A94E28' },
      })),
    })
    const macInspect = await inspectSkinPack(macZip)
    expect(macInspect.name).toBe('Mac Archive Skin')
    const corruptedZip = macZip.slice()
    corruptedZip[corruptedZip.byteLength - 40] ^= 0xff
    await expect(inspectSkinPack(corruptedZip)).rejects.toThrow(/skin pack ZIP|decompress|checksum/i)

    // Prompt generator covers both locales and key contract tokens
    expect(buildExternalSkinAuthoringPrompt('zh')).toContain('.cchaha-skin.zip')
    expect(buildExternalSkinAuthoringPrompt('zh')).toContain('claude-fable')
    expect(buildExternalSkinAuthoringPrompt('en')).toContain('.cchaha-skin.zip')
    expect(buildExternalSkinAuthoringPrompt('en')).toContain('WCAG AA')
  })

  it('allocates distinct IDs for concurrent imports unless the caller explicitly targets a theme', async () => {
    const pack = (name: string) => strToU8(JSON.stringify({
      id: 'shared', name, baseGround: 'light', tokens: { '--cc-bg': '#F9F6F0' },
    }))
    const imports = await Promise.all(['First', 'Second'].map(name => importSkinPack(pack(name), service)))
    expect(imports.map(item => item.theme.id).sort()).toEqual(['shared', 'shared-2'])
    const edited = await importSkinPack(pack('Edited'), service, { id: imports[0]!.theme.id })
    expect(edited.theme.id).toBe(imports[0]!.theme.id)
    expect(edited.snapshot.themes.map(theme => theme.name).sort()).toEqual(['Edited', 'Second'])
  })

  it('never overwrites an existing skin when importing renamed packs sharing manifest.id, and strips missing assets on export', async () => {
    const makePack = (bg: string) => zipSync({
      'theme.json': strToU8(JSON.stringify({
        schemaVersion: 1,
        id: 'my-custom-skin',
        name: 'Template Skin',
        baseGround: 'dark',
        tokens: { '--cc-bg': bg, '--cc-t1': '#F5F5F7', '--cc-ac': '#D4A24C' },
        visuals: {
          wallpaper: { source: './assets/bg.png', opacity: 0.25 },
        },
      })),
      'assets/bg.png': new Uint8Array(VALID_PNG_BYTES),
    })

    const first = await importSkinPack(makePack('#15121B'), service, { name: '暗夜大小姐' })
    const second = await importSkinPack(makePack('#1C1414'), service, { name: '午后茶会' })
    const third = await importSkinPack(makePack('#111820'), service, { name: '暗夜大小姐' })

    expect(new Set([first.theme.id, second.theme.id, third.theme.id]).size).toBe(3)
    const listed = await service.listThemes()
    expect(listed).toHaveLength(3)
    expect(listed.map((item) => item.name).sort()).toEqual(['午后茶会', '暗夜大小姐', '暗夜大小姐'])

    // Delete the uploaded asset behind `first` and export -> should omit the broken slot cleanly
    const uploadedAssetId = first.theme.visuals!.wallpaper!.source.replace(/^asset:/, '')
    await service.deleteAsset(uploadedAssetId)
    const exported = await exportSkinPackZip(first.theme.id, service)
    const entries = unzipSync(exported.bytes)
    const exportedManifest = JSON.parse(new TextDecoder().decode(entries['theme.json']!)) as {
      visuals?: { wallpaper?: { source: string } }
    }
    expect(exportedManifest.visuals?.wallpaper).toBeUndefined()
    // Exported archive remains cleanly inspectable & re-importable on a fresh machine
    const inspectExported = await inspectSkinPack(exported.bytes)
    expect(inspectExported.name).toBe('暗夜大小姐')
  })
})
