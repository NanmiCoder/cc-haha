import { afterEach, beforeEach, describe, expect, it } from 'bun:test'
import * as fs from 'fs/promises'
import * as os from 'os'
import * as path from 'path'
import { getSettingsForSource } from '../settings.js'
import { resetSettingsCache } from '../settingsCache.js'
import { SettingsSchema } from '../types.js'

describe('includeCliSyspromptPrefix settings schema', () => {
  let tmpDir: string
  let projectRoot: string

  beforeEach(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'cli-sysprompt-prefix-schema-'))
    projectRoot = path.join(tmpDir, 'project')
    await fs.mkdir(path.join(projectRoot, '.claude'), { recursive: true })
  })

  afterEach(async () => {
    resetSettingsCache()
    await fs.rm(tmpDir, { recursive: true, force: true })
  })

  async function readSettings(raw: unknown) {
    await fs.writeFile(
      path.join(projectRoot, '.claude', 'settings.json'),
      typeof raw === 'string' ? raw : JSON.stringify(raw),
    )
    resetSettingsCache()
    return getSettingsForSource('projectSettings', projectRoot)
  }

  it('accepts false', () => {
    expect(
      SettingsSchema().parse({ includeCliSyspromptPrefix: false })
        .includeCliSyspromptPrefix,
    ).toBe(false)
  })

  it('accepts true', () => {
    expect(
      SettingsSchema().parse({ includeCliSyspromptPrefix: true })
        .includeCliSyspromptPrefix,
    ).toBe(true)
  })

  it('keeps old settings files without the field valid', () => {
    const parsed = SettingsSchema().parse({ model: 'opus' })
    expect(parsed.model).toBe('opus')
    expect(parsed.includeCliSyspromptPrefix).toBeUndefined()
  })

  it('ignores malformed non-boolean values without discarding sibling settings', async () => {
    const parsedString = SettingsSchema().parse({
      model: 'opus',
      includeCliSyspromptPrefix: 'nope',
    })
    expect(parsedString.model).toBe('opus')
    expect(parsedString.includeCliSyspromptPrefix).toBeUndefined()

    const parsedNumber = SettingsSchema().parse({
      model: 'opus',
      includeCliSyspromptPrefix: 0,
    })
    expect(parsedNumber.model).toBe('opus')
    expect(parsedNumber.includeCliSyspromptPrefix).toBeUndefined()

    const fromDisk = await readSettings({
      model: 'opus',
      permissions: { allow: ['Bash(git status)'] },
      includeCliSyspromptPrefix: 'false',
    })
    expect(fromDisk?.model).toBe('opus')
    expect(fromDisk?.permissions?.allow).toEqual(['Bash(git status)'])
    expect(fromDisk?.includeCliSyspromptPrefix).toBeUndefined()
  })

  it('reads the field through the real settings reader', async () => {
    const settings = await readSettings({
      model: 'opus',
      includeCliSyspromptPrefix: false,
    })
    expect(settings?.model).toBe('opus')
    expect(settings?.includeCliSyspromptPrefix).toBe(false)
  })
})
