import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  deletePluginSecrets,
  getPluginSecretFilePath,
  getPluginSecretsDir,
  hasPluginSecretFile,
  readPluginSecrets,
  writePluginSecrets,
} from './pluginSecretStore.js'

describe('pluginSecretStore (per-plugin AES-256-GCM vault)', () => {
  let root: string
  let prevHome: string | undefined
  let prevConfigDir: string | undefined

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'plugin-secret-store-'))
    prevHome = process.env.HOME
    prevConfigDir = process.env.CLAUDE_CONFIG_DIR
    process.env.HOME = root
    process.env.CLAUDE_CONFIG_DIR = root
  })

  afterEach(() => {
    if (prevHome === undefined) delete process.env.HOME
    else process.env.HOME = prevHome
    if (prevConfigDir === undefined) delete process.env.CLAUDE_CONFIG_DIR
    else process.env.CLAUDE_CONFIG_DIR = prevConfigDir
    rmSync(root, { recursive: true, force: true })
  })

  test('encrypts per-plugin secrets at rest with 0700 dir and 0600 file permissions', () => {
    const pluginId = 'intranet-jira@haha-custom'
    expect(readPluginSecrets(pluginId)).toBeNull()
    expect(hasPluginSecretFile(pluginId)).toBe(false)

    writePluginSecrets(pluginId, {
      apiToken: 'super-secret-token-12345',
      clientSecret: 'another-secret-value',
    })

    expect(hasPluginSecretFile(pluginId)).toBe(true)
    const filePath = getPluginSecretFilePath(pluginId)
    const rawOnDisk = readFileSync(filePath, 'utf8')
    expect(rawOnDisk).not.toContain('super-secret-token-12345')
    expect(rawOnDisk).not.toContain('another-secret-value')
    expect(rawOnDisk).toContain('"alg": "aes-256-gcm"')

    if (process.platform !== 'win32') {
      expect(statSync(getPluginSecretsDir()).mode & 0o777).toBe(0o700)
      expect(statSync(filePath).mode & 0o777).toBe(0o600)
      expect(statSync(join(getPluginSecretsDir(), '.vault.key')).mode & 0o777).toBe(0o600)
    }

    expect(readPluginSecrets(pluginId)).toEqual({
      apiToken: 'super-secret-token-12345',
      clientSecret: 'another-secret-value',
    })
  })

  test('handles large multi-plugin secret payloads well beyond the 2KB keychain ceiling', () => {
    for (let i = 0; i < 15; i++) {
      const pluginId = `connector-${i}@haha-custom`
      writePluginSecrets(pluginId, {
        tokenA: `tok-${i}-${'x'.repeat(512)}`,
        tokenB: `sec-${i}-${'y'.repeat(512)}`,
      })
    }

    for (let i = 0; i < 15; i++) {
      const pluginId = `connector-${i}@haha-custom`
      const loaded = readPluginSecrets(pluginId)
      expect(loaded?.tokenA).toBe(`tok-${i}-${'x'.repeat(512)}`)
      expect(loaded?.tokenB).toBe(`sec-${i}-${'y'.repeat(512)}`)
    }
  })

  test('fails closed on ciphertext tampering or cross-plugin file swap (AAD binding)', () => {
    const pluginA = 'plugin-a@haha-custom'
    const pluginB = 'plugin-b@haha-custom'
    writePluginSecrets(pluginA, { apiKey: 'secret-a' })

    // Copy pluginA's encrypted file into pluginB's path: AAD mismatch must fail.
    const rawA = readFileSync(getPluginSecretFilePath(pluginA), 'utf8')
    writeFileSync(getPluginSecretFilePath(pluginB), rawA, { mode: 0o600 })
    expect(() => readPluginSecrets(pluginB)).toThrow('authenticate')

    // Tamper with ciphertext byte in pluginA
    const parsed = JSON.parse(rawA) as { ciphertext: string }
    const bytes = Buffer.from(parsed.ciphertext, 'base64')
    bytes[0] = bytes[0]! ^ 0xff
    parsed.ciphertext = bytes.toString('base64')
    writeFileSync(getPluginSecretFilePath(pluginA), JSON.stringify(parsed), { mode: 0o600 })
    expect(() => readPluginSecrets(pluginA)).toThrow('authenticate')
  })

  test('deletes only the targeted plugin secret file', () => {
    writePluginSecrets('alpha@haha-custom', { key: 'a' })
    writePluginSecrets('beta@haha-custom', { key: 'b' })
    deletePluginSecrets('alpha@haha-custom')

    expect(readPluginSecrets('alpha@haha-custom')).toBeNull()
    expect(readPluginSecrets('beta@haha-custom')).toEqual({ key: 'b' })
    // Deleting non-existent plugin is a safe no-op
    expect(() => deletePluginSecrets('missing@haha-custom')).not.toThrow()
  })
})
