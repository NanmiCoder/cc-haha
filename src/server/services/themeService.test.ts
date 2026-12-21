import { afterEach, beforeEach, describe, expect, it } from 'bun:test'
import * as fs from 'node:fs/promises'
import * as os from 'node:os'
import * as path from 'node:path'
import { ThemeService } from './themeService.js'
import { handleThemeDiyToolsApi, handleThemesApi, resolveThemeDiyPermissionMode } from '../api/themes.js'

describe('ThemeService & Theme APIs', () => {
  let tmpDir: string
  let service: ThemeService

  beforeEach(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'cc-haha-theme-service-'))
    service = new ThemeService({ themesDir: tmpDir })
  })

  afterEach(async () => {
    await fs.rm(tmpDir, { recursive: true, force: true })
  })

  it('supports preview -> incremental patch -> undo -> commit -> apply -> delete lifecycle', async () => {
    const snapshots: number[] = []
    service.subscribe((snap) => snapshots.push(snap.revision))

    const first = await service.previewTheme({
      name: 'Warm Paper',
      description: 'Soft warm parchment for long reading sessions',
      baseGround: 'light',
      tokens: {
        '--cc-bg': '#F6EFE2',
        '--cc-s0': '#EDE3D2',
        '--cc-s1': '#E3D5BF',
        '--cc-s2': '#FAF5EB',
        '--cc-bd': '#D9CBB5',
        '--cc-bd2': '#C4B297',
        '--cc-bd-strong': '#7B6950',
        '--cc-t1': '#2A2118',
        '--cc-t2': '#524436',
        '--cc-t3': '#6E5D4C',
        '--cc-ac': '#9E4B23',
      },
    })
    expect(first.draft.name).toBe('Warm Paper')
    expect(first.draft.contrast.passed).toBe(true)
    expect(first.snapshot.canUndoPreview).toBe(true)

    const patched = await service.previewTheme({
      patch: true,
      tokens: { '--cc-ac': '#2A6F68' },
    })
    expect(patched.draft.tokens['--cc-bg']).toBe('#F6EFE2')
    expect(patched.draft.tokens['--cc-ac']).toBe('#2A6F68')
    expect(patched.draft.compiledTokens['--cc-ac-rgb']).toBe('42, 111, 104')

    const undone = await service.undoPreview()
    expect(undone.draft?.tokens['--cc-ac']).toBe('#9E4B23')

    const saved = await service.commitPreview({ name: 'Warm Parchment' })
    expect(saved.theme.id).toBe('warm-parchment')
    expect(saved.snapshot.preview).toBeNull()
    expect(saved.snapshot.state.activeCustomThemeId).toBe('warm-parchment')
    expect(saved.snapshot.themes).toHaveLength(1)

    // Verify persistence on disk with a fresh ThemeService instance
    const reloaded = new ThemeService({ themesDir: tmpDir })
    const reloadSnap = await reloaded.getSnapshot()
    expect(reloadSnap.themes).toHaveLength(1)
    expect(reloadSnap.themes[0]!.name).toBe('Warm Parchment')
    expect(reloadSnap.state.activeCustomThemeId).toBe('warm-parchment')

    const afterClearActive = await service.setActiveTheme({ customThemeId: null })
    expect(afterClearActive.state.activeCustomThemeId).toBeNull()

    const afterDelete = await service.deleteTheme('warm-parchment')
    expect(afterDelete.themes).toHaveLength(0)
    expect(snapshots.length).toBeGreaterThanOrEqual(5)
  })

  it('allocates separate IDs for colliding names and still edits a saved preview by ID', async () => {
    const [paper, night] = await Promise.all([
      service.saveTheme({ name: '暖纸 1', baseGround: 'light', tokens: { '--cc-bg': '#F9F6F0' } }),
      service.saveTheme({ name: '夜空 1', baseGround: 'dark', tokens: { '--cc-bg': '#111622' } }),
    ])
    expect(paper.theme.id).toBe('1')
    expect(night.theme.id).toBe('1-2')
    expect(night.snapshot.state).toMatchObject({ lightCustomThemeId: '1', darkCustomThemeId: '1-2' })

    await service.previewTheme({ name: '薄荷 1', baseGround: 'light', tokens: { '--cc-bg': '#EEFFEE' } })
    const fresh = await service.commitPreview()
    expect(fresh.theme.id).toBe('1-3')
    await service.previewTheme({ patch: true, tokens: { '--cc-bg': '#DDFFDD' } })
    const edited = await service.commitPreview({ name: 'Fresh mint' })
    expect(edited.theme.id).toBe(fresh.theme.id)
    expect(edited.theme.createdAt).toBe(fresh.theme.createdAt)
    expect(edited.snapshot.themes).toHaveLength(3)
    const reloaded = new ThemeService({ themesDir: tmpDir })
    expect((await reloaded.getTheme('1'))?.tokens['--cc-bg']).toBe('#F9F6F0')
    expect((await reloaded.getTheme('1-2'))?.tokens['--cc-bg']).toBe('#111622')
    expect((await reloaded.getTheme('1-3'))?.tokens['--cc-bg']).toBe('#DDFFDD')
  })

  it('keeps generated IDs unique and addressable after truncation without replacing unreadable files', async () => {
    const prefix = 'a'.repeat(47)
    const original = path.join(tmpDir, `${prefix}.json`)
    await fs.writeFile(original, 'incomplete')
    const first = await service.saveTheme({ name: `${prefix} One`, baseGround: 'light', tokens: {} })
    const second = await service.saveTheme({ name: `${prefix} Two`, baseGround: 'dark', tokens: {} })
    expect(await fs.readFile(original, 'utf8')).toBe('incomplete')
    expect(first.theme.id).not.toBe(second.theme.id)
    for (const { theme } of [first, second]) {
      expect(theme.id.length).toBeLessThanOrEqual(48)
      expect((await service.getTheme(theme.id))?.name).toBe(theme.name)
    }
  })

  it('serves REST and ThemeDiy tool bridge requests safely', async () => {
    const toolReq = new Request('http://127.0.0.1:3456/api/theme-diy-tools', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        action: 'preview',
        name: 'Cyberpunk Cyan',
        baseGround: 'dark',
        tokens: {
          '--cc-bg': '#0A1020',
          '--cc-s0': '#070C18',
          '--cc-s1': '#15223B',
          '--cc-s2': '#101A30',
          '--cc-bd': '#1E3154',
          '--cc-bd2': '#2D4775',
          '--cc-bd-strong': '#5A84C4',
          '--cc-t1': '#E6F4FF',
          '--cc-t2': '#A4C3E0',
          '--cc-t3': '#7F9FBF',
          '--cc-ac': '#00E5FF',
        },
      }),
    })
    const toolRes = await handleThemeDiyToolsApi(toolReq, 'session-1', service)
    expect(toolRes.status).toBe(200)
    const toolBody = await toolRes.json() as { hotReloaded: boolean; draft: { contrast: { passed: boolean } } }
    expect(toolBody.hotReloaded).toBe(true)
    expect(toolBody.draft.contrast.passed).toBe(true)

    const getRes = await handleThemesApi(
      new Request('http://127.0.0.1:3456/api/themes'),
      new URL('http://127.0.0.1:3456/api/themes'),
      ['api', 'themes'],
      service,
    )
    expect(getRes.status).toBe(200)
    const getBody = await getRes.json() as { preview: { name: string } | null }
    expect(getBody.preview?.name).toBe('Cyberpunk Cyan')

    // Reject malicious token injection via tool bridge
    const badReq = new Request('http://127.0.0.1:3456/api/theme-diy-tools', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        action: 'preview',
        name: 'Bad',
        baseGround: 'dark',
        tokens: { '--cc-bg': 'url(https://evil.invalid)' },
      }),
    })
    const badRes = await handleThemeDiyToolsApi(badReq, 'session-1', service)
    expect(badRes.status).toBe(400)
  })

  it('does not overwrite state.json when saving a theme named State, handles malformed URI encoding, and patches follow-system ground themes', async () => {
    const savedStateNamed = await service.saveTheme({
      name: 'State',
      baseGround: 'light',
      tokens: { '--cc-bg': '#FAF6EF', '--cc-ac': '#AC5730' },
    })
    expect(savedStateNamed.theme.id).not.toBe('state')
    const afterSave = await service.getSnapshot()
    expect(afterSave.themes).toHaveLength(1)
    expect(afterSave.state.activeCustomThemeId).toBe(savedStateNamed.theme.id)

    // Patching dark ground when activeCustomThemeId is cleared picks darkCustomThemeId
    const darkTheme = await service.saveTheme({
      name: 'Midnight',
      baseGround: 'dark',
      tokens: { '--cc-bg': '#0D1320', '--cc-ac': '#38BDF8' },
    })
    await service.setActiveTheme({ customThemeId: null, scope: 'active' })
    const patchedDark = await service.previewTheme({
      patch: true,
      baseGround: 'dark',
      tokens: { '--cc-ac': '#22D3EE' },
    })
    expect(patchedDark.draft.tokens['--cc-bg']).toBe('#0D1320')
    expect(patchedDark.draft.tokens['--cc-ac']).toBe('#22D3EE')
    expect(darkTheme.theme.id).toBe('midnight')

    // Malformed percent-encoding returns 400 instead of throwing 500
    const badUriRes = await handleThemesApi(
      new Request('http://127.0.0.1:3456/api/themes/%E0%A4%A'),
      new URL('http://127.0.0.1:3456/api/themes/%E0%A4%A'),
      ['api', 'themes', '%E0%A4%A'],
      service,
    )
    expect(badUriRes.status).toBe(400)

    // Reject client-supplied arbitrary workDir on diy-session
    const badDiyRes = await handleThemesApi(
      new Request('http://127.0.0.1:3456/api/themes/diy-session', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ workDir: '/etc' }),
      }),
      new URL('http://127.0.0.1:3456/api/themes/diy-session'),
      ['api', 'themes', 'diy-session'],
      service,
    )
    expect(badDiyRes.status).toBe(400)

    // Concurrent saves serialize safely without temp-file collisions
    await Promise.all([
      service.saveTheme({ name: 'Concurrent A', baseGround: 'light', tokens: { '--cc-bg': '#F9F6F0' } }),
      service.saveTheme({ name: 'Concurrent B', baseGround: 'dark', tokens: { '--cc-bg': '#111622' } }),
    ])
    const finalSnap = await service.getSnapshot()
    expect(finalSnap.themes.some((t) => t.name === 'Concurrent A')).toBe(true)
    expect(finalSnap.themes.some((t) => t.name === 'Concurrent B')).toBe(true)
  })

  it('supports declarative visuals (Claude mascots, ambient wallpapers, radius chrome) and validated local asset uploads', async () => {
    // Upload a valid 1x1 PNG via JSON base64 endpoint
    const pngBase64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a6qQAAAAASUVORK5CYII='
    const uploadRes = await handleThemesApi(
      new Request('http://127.0.0.1:3456/api/themes/assets', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: 'kawaii-bg.png', dataBase64: pngBase64 }),
      }),
      new URL('http://127.0.0.1:3456/api/themes/assets'),
      ['api', 'themes', 'assets'],
      service,
    )
    expect(uploadRes.status).toBe(201)
    const { asset } = await uploadRes.json() as { asset: { id: string; ref: string; mimeType: string } }
    expect(asset.ref).toBe(`asset:${asset.id}`)
    expect(asset.mimeType).toBe('image/png')

    // Reject non-image payloads
    const badUploadRes = await handleThemesApi(
      new Request('http://127.0.0.1:3456/api/themes/assets', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: 'evil.svg', dataBase64: Buffer.from('<svg></svg>').toString('base64') }),
      }),
      new URL('http://127.0.0.1:3456/api/themes/assets'),
      ['api', 'themes', 'assets'],
      service,
    )
    expect(badUploadRes.status).toBe(400)

    // Serve uploaded asset bytes safely
    const getAssetRes = await handleThemesApi(
      new Request(`http://127.0.0.1:3456/api/themes/assets/${asset.id}`),
      new URL(`http://127.0.0.1:3456/api/themes/assets/${asset.id}`),
      ['api', 'themes', 'assets', asset.id],
      service,
    )
    expect(getAssetRes.status).toBe(200)
    expect(getAssetRes.headers.get('Content-Type')).toBe('image/png')
    expect(getAssetRes.headers.get('X-Content-Type-Options')).toBe('nosniff')

    // Preview with built-in Lady Claude mascot, uploaded wallpaper, and soft chrome radius
    const previewRes = await handleThemeDiyToolsApi(
      new Request('http://127.0.0.1:3456/api/theme-diy-tools', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'preview',
          name: 'Lady Claude Study',
          baseGround: 'dark',
          tokens: { '--cc-bg': '#1B1316', '--cc-s0': '#140E11', '--cc-t1': '#F6ECE4', '--cc-ac': '#D4A24C' },
          visuals: {
            wallpaper: { source: asset.ref, scope: 'both', opacity: 0.25, blur: 4 },
            mascot: { assetId: 'claude-fable', placement: 'both', opacity: 0.4, scale: 'md' },
            chrome: { radiusStyle: 'soft', surfaceOpacity: 0.88 },
          },
        }),
      }),
      'session-1',
      service,
    )
    expect(previewRes.status).toBe(200)
    const previewJson = await previewRes.json() as { draft: { visuals?: { mascot?: { assetId: string }; wallpaper?: { source: string } } } }
    expect(previewJson.draft.visuals?.mascot?.assetId).toBe('claude-fable')
    expect(previewJson.draft.visuals?.wallpaper?.source).toBe(asset.ref)

    // Verify compiled tokens include soft radius & translucent glass
    const snap = await service.getSnapshot()
    expect(snap.preview?.compiledTokens['--radius-lg']).toBe('16px')
    expect(snap.preview?.compiledTokens['--color-surface-glass']).toContain('0.88')

    // Patch can clear mascot while preserving wallpaper
    const patchClearRes = await service.previewTheme({ patch: true, visuals: { mascot: null } })
    expect(patchClearRes.draft.visuals?.mascot).toBeUndefined()
    expect(patchClearRes.draft.visuals?.wallpaper?.source).toBe(asset.ref)

    // Inspect exposes built-in Claude mascots, ambient wallpapers, and uploadedAssets
    const inspectRes = await handleThemeDiyToolsApi(
      new Request('http://127.0.0.1:3456/api/theme-diy-tools', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'inspect' }),
      }),
      'session-1',
      service,
    )
    expect(inspectRes.status).toBe(200)
    const inspectJson = await inspectRes.json() as {
      builtinAssets: { mascots: Array<{ id: string }>; wallpapers: Array<{ id: string }> }
      uploadedAssets: Array<{ ref: string }>
    }
    expect(inspectJson.builtinAssets.mascots.map(m => m.id)).toEqual(['claude-fable', 'claude-opus'])
    expect(inspectJson.builtinAssets.wallpapers.map(w => w.id)).toContain('starlight-study')
    expect(inspectJson.uploadedAssets.some(a => a.ref === asset.ref)).toBe(true)

    // Delete asset cleanly
    const delAssetRes = await handleThemesApi(
      new Request(`http://127.0.0.1:3456/api/themes/assets/${asset.id}`, { method: 'DELETE' }),
      new URL(`http://127.0.0.1:3456/api/themes/assets/${asset.id}`),
      ['api', 'themes', 'assets', asset.id],
      service,
    )
    expect(delAssetRes.status).toBe(200)
  })

  it('preserves custom windowBackground across patch previews and merges visuals on tokenless save', async () => {
    await service.previewTheme({
      name: 'Custom Frame Draft',
      baseGround: 'dark',
      tokens: { '--cc-bg': '#1B1316', '--cc-t1': '#F6ECE4', '--cc-ac': '#C87840' },
      windowBackground: '#0A0B0C',
    })

    // Patching another token preserves explicit custom windowBackground
    const patched = await service.previewTheme({
      patch: true,
      tokens: { '--cc-ac': '#D4A24C' },
    })
    expect(patched.draft.windowBackground).toBe('#0A0B0C')

    // Calling ThemeDiy action=save with visuals (without repeating tokens) persists visuals onto the preview draft
    const saveRes = await handleThemeDiyToolsApi(
      new Request('http://127.0.0.1:3456/api/theme-diy-tools', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'save',
          name: 'Saved With Mascot',
          visuals: {
            mascot: { assetId: 'claude-fable', placement: 'both' },
            wallpaper: { source: 'starlight-study', opacity: 0.3 },
          },
        }),
      }),
      'session-save-visuals',
      service,
    )
    expect(saveRes.status).toBe(200)
    const savedJson = await saveRes.json() as {
      theme: {
        name: string
        windowBackground: string
        visuals?: { mascot?: { assetId: string }; wallpaper?: { source: string } }
      }
    }
    expect(savedJson.theme.name).toBe('Saved With Mascot')
    expect(savedJson.theme.windowBackground).toBe('#0A0B0C')
    expect(savedJson.theme.visuals?.mascot?.assetId).toBe('claude-fable')
    expect(savedJson.theme.visuals?.wallpaper?.source).toBe('starlight-study')
  })

  it('defaults Theme DIY sessions to auto-authorized permission modes across CC-Haha and Antigravity harnesses', async () => {
    expect(resolveThemeDiyPermissionMode('default', null)).toBe('bypassPermissions')
    expect(resolveThemeDiyPermissionMode('acceptEdits', 'antigravity-acp')).toBe('bypassPermissions')
    expect(resolveThemeDiyPermissionMode('auto', null)).toBe('auto')
    expect(resolveThemeDiyPermissionMode('auto', 'antigravity-acp')).toBe('auto')
    expect(resolveThemeDiyPermissionMode('dontAsk', null)).toBe('dontAsk')
    expect(resolveThemeDiyPermissionMode('dontAsk', 'antigravity-acp')).toBe('bypassPermissions')

    const agyRes = await handleThemesApi(
      new Request('http://127.0.0.1:3456/api/themes/diy-session', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          runtimeProviderId: 'antigravity-acp',
          runtimeModelId: 'gemini-4-neon',
          permissionMode: 'dontAsk',
        }),
      }),
      new URL('http://127.0.0.1:3456/api/themes/diy-session'),
      ['api', 'themes', 'diy-session'],
      service,
    )
    expect(agyRes.status).toBe(200)
    const agyJson = await agyRes.json() as { sessionId: string; permissionMode: string }
    expect(agyJson.permissionMode).toBe('bypassPermissions')

    const ccRes = await handleThemesApi(
      new Request('http://127.0.0.1:3456/api/themes/diy-session', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          runtimeProviderId: null,
          runtimeModelId: 'claude-sonnet-4-6',
          permissionMode: 'auto',
        }),
      }),
      new URL('http://127.0.0.1:3456/api/themes/diy-session'),
      ['api', 'themes', 'diy-session'],
      service,
    )
    expect(ccRes.status).toBe(200)
    const ccJson = await ccRes.json() as { sessionId: string; permissionMode: string }
    expect(ccJson.permissionMode).toBe('auto')

    // Clean up ephemeral sessions
    for (const sid of [agyJson.sessionId, ccJson.sessionId]) {
      await handleThemesApi(
        new Request(`http://127.0.0.1:3456/api/themes/diy-session/${sid}`, { method: 'DELETE' }),
        new URL(`http://127.0.0.1:3456/api/themes/diy-session/${sid}`),
        ['api', 'themes', 'diy-session', sid],
        service,
      )
    }
  })
})
