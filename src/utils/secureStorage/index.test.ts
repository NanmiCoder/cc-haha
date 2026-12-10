import { afterEach, beforeEach, expect, test } from 'bun:test'
import { existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { maybeRemoveApiKeyFromMacOSKeychainThrows } from '../authPortable.js'
import { getSecureStorage } from './index.js'
import { isMacOsKeychainAvailable } from './macOsKeychainHelpers.js'
import { isMacOsKeychainLocked } from './macOsKeychainStorage.js'

let sandboxHome = ''
let prevHome: string | undefined
let prevConfigDir: string | undefined

beforeEach(() => {
  sandboxHome = mkdtempSync(join(tmpdir(), 'secure-storage-sandbox-'))
  prevHome = process.env.HOME
  prevConfigDir = process.env.CLAUDE_CONFIG_DIR
})

afterEach(() => {
  if (prevHome === undefined) delete process.env.HOME
  else process.env.HOME = prevHome
  if (prevConfigDir === undefined) delete process.env.CLAUDE_CONFIG_DIR
  else process.env.CLAUDE_CONFIG_DIR = prevConfigDir
  rmSync(sandboxHome, { recursive: true, force: true })
})

test('uses plaintext storage in CLAUDE_CONFIG_DIR when sandboxed HOME lacks Library/Keychains', async () => {
  const configDir = join(sandboxHome, '.claude')
  process.env.HOME = sandboxHome
  process.env.CLAUDE_CONFIG_DIR = configDir

  expect(isMacOsKeychainAvailable()).toBe(false)
  expect(isMacOsKeychainLocked()).toBe(false)
  expect(await maybeRemoveApiKeyFromMacOSKeychainThrows()).toBeUndefined()
  const storage = getSecureStorage()
  expect(storage.name).toBe('plaintext')

  const update = storage.update({
    mcpOAuth: {
      'plugin:demo:service|abc': {
        serverName: 'plugin:demo:service',
        serverUrl: 'https://example.invalid/mcp',
        accessToken: 'sandbox-token',
        expiresAt: Date.now() + 60_000,
      },
    },
  })
  expect(update.success).toBe(true)
  expect(existsSync(join(configDir, '.credentials.json'))).toBe(true)
  expect(storage.read()?.mcpOAuth?.['plugin:demo:service|abc']?.accessToken).toBe('sandbox-token')

  if (process.platform === 'darwin') {
    mkdirSync(join(sandboxHome, 'Library', 'Keychains'), { recursive: true })
    expect(isMacOsKeychainAvailable()).toBe(true)
    expect(getSecureStorage().name).toBe('keychain-with-plaintext-fallback')
  }
})
