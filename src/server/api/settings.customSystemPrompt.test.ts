import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { handleSettingsApi } from './settings.js'

const SETTINGS_URL = 'http://localhost/api/settings/user'

function put(body: unknown): Promise<Response> {
  return handleSettingsApi(
    new Request(SETTINGS_URL, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    }),
    new URL(SETTINGS_URL),
    ['api', 'settings', 'user'],
  )
}

async function getUser(): Promise<Record<string, unknown>> {
  const res = await handleSettingsApi(
    new Request(SETTINGS_URL, { method: 'GET' }),
    new URL(SETTINGS_URL),
    ['api', 'settings', 'user'],
  )
  return await res.json() as Record<string, unknown>
}

describe('settings API customSystemPrompt persistence', () => {
  let tempDir: string
  let savedConfigDir: string | undefined

  beforeEach(() => {
    tempDir = mkdtempSync(join(tmpdir(), 'cc-haha-settings-system-prompt-'))
    savedConfigDir = process.env.CLAUDE_CONFIG_DIR
    process.env.CLAUDE_CONFIG_DIR = tempDir
  })

  afterEach(() => {
    if (savedConfigDir === undefined) delete process.env.CLAUDE_CONFIG_DIR
    else process.env.CLAUDE_CONFIG_DIR = savedConfigDir
    rmSync(tempDir, { recursive: true, force: true })
  })

  test('persists a normalized entry and keeps unrelated settings', async () => {
    writeFileSync(
      join(tempDir, 'settings.json'),
      JSON.stringify({ outputStyle: 'Learning', futureSetting: { keep: true } }),
    )

    const res = await put({
      customSystemPrompt: { mode: 'append', text: '  Always answer in Chinese.  ' },
    })
    expect(res.status).toBe(200)

    const onDisk = JSON.parse(readFileSync(join(tempDir, 'settings.json'), 'utf8'))
    expect(onDisk.customSystemPrompt).toEqual({
      mode: 'append',
      text: 'Always answer in Chinese.',
    })
    expect(onDisk.outputStyle).toBe('Learning')
    expect(onDisk.futureSetting).toEqual({ keep: true })

    expect((await getUser()).customSystemPrompt).toEqual({
      mode: 'append',
      text: 'Always answer in Chinese.',
    })
  })

  test('stores an explicit off mode so the text survives a toggle', async () => {
    await put({ customSystemPrompt: { mode: 'append', text: 'Keep me' } })
    const res = await put({ customSystemPrompt: { mode: 'off', text: 'Keep me' } })
    expect(res.status).toBe(200)

    const onDisk = JSON.parse(readFileSync(join(tempDir, 'settings.json'), 'utf8'))
    expect(onDisk.customSystemPrompt).toEqual({ mode: 'off', text: 'Keep me' })
  })

  test('deletes the entry when the payload is null', async () => {
    await put({ customSystemPrompt: { mode: 'replace', text: 'Temporary' } })
    const res = await put({ customSystemPrompt: null })
    expect(res.status).toBe(200)

    const onDisk = JSON.parse(readFileSync(join(tempDir, 'settings.json'), 'utf8'))
    expect(onDisk.customSystemPrompt).toBeUndefined()
  })

  test('rejects malformed payloads without writing', async () => {
    const cases: unknown[] = [
      'append',
      ['append'],
      { mode: 'prepend', text: 'x' },
      { mode: 'append', text: 42 },
    ]

    for (const customSystemPrompt of cases) {
      const res = await put({ customSystemPrompt })
      expect(res.status).toBe(400)
    }

    expect(existsSync(join(tempDir, 'settings.json'))).toBe(false)
  })
})
