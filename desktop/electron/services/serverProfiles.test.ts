// @vitest-environment node
import fs, { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { LOCAL_SERVER_PROFILE_ID } from '../../src/lib/desktopHost/serverProfileConfiguration'
import { getLocalSwitchConfirmation, ServerProfileManager, type SecretCipher } from './serverProfiles'

const tempDirs: string[] = []

function makeTempDir(): string {
  const dir = mkdtempSync(path.join(tmpdir(), 'cc-haha-server-profiles-'))
  tempDirs.push(dir)
  return dir
}

const xorCipher: SecretCipher = {
  isAvailable: () => true,
  encrypt: (plainText: string) =>
    Buffer.from(Array.from(Buffer.from(plainText, 'utf8'), (byte) => byte ^ 0x5a)),
  decrypt: (encrypted: Buffer) =>
    Buffer.from(Array.from(encrypted, (byte) => byte ^ 0x5a)).toString('utf8'),
}

afterEach(() => {
  vi.restoreAllMocks()
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

describe('automatic local runtime shutdown', () => {
  it('requires confirmation on failed or incomplete task checks', async () => {
    expect(await getLocalSwitchConfirmation(false, async () => { throw new Error('timeout') }))
      .toEqual({ localRunning: true, activeTasks: null, publicAccessActive: false })
    for (const activeTasks of [NaN, -1, 1.5]) {
      expect(await getLocalSwitchConfirmation(false, async () => ({ activeTasks })))
        .toMatchObject({ activeTasks: null })
    }
  })

  it('permits automatic shutdown only when the runtime is known to be idle', async () => {
    const idle = async () => ({ activeTasks: 0 })
    expect(await getLocalSwitchConfirmation(false, idle)).toBeNull()
    expect(await getLocalSwitchConfirmation(true, idle)).toMatchObject({ publicAccessActive: true })
    expect(await getLocalSwitchConfirmation(false, async () => ({ activeTasks: 2 })))
      .toMatchObject({ activeTasks: 2 })
  })
})

describe('ServerProfileManager persistence & connection validation', () => {
  it('migrates legacy plaintext token fixtures to encrypted storage while preserving unknown fields', () => {
    const directory = makeTempDir()
    const file = path.join(directory, 'server-profiles.json')
    writeFileSync(
      file,
      JSON.stringify({
        activeProfileId: 'srv-legacy',
        futureRootField: { keep: true },
        profiles: [
          {
            id: 'srv-legacy',
            name: 'Legacy Ubuntu',
            baseUrl: 'https://code.example.test/',
            token: 'cch_srv_legacy_plaintext_secret_token_9999',
            defaultWorkDir: '/workspace/app',
            futureProfileField: 'keep-me',
          },
        ],
      }),
      'utf8',
    )

    const manager = new ServerProfileManager({ directory, cipher: xorCipher })
    expect(manager.getActiveProfileId()).toBe('srv-legacy')
    expect(manager.getActiveMode()).toBe('remote')

    const connection = manager.getActiveRemoteConnection()
    expect(connection?.serverUrl).toBe('https://code.example.test')
    expect(connection?.token).toBe('cch_srv_legacy_plaintext_secret_token_9999')
    expect(connection?.profile.tokenSet).toBe(true)
    expect(connection?.profile.tokenPreview).toBe('cch_srv_...9999')

    const persistedRaw = readFileSync(file, 'utf8')
    expect(persistedRaw).not.toContain('cch_srv_legacy_plaintext_secret_token_9999')
    const persisted = JSON.parse(persistedRaw)
    expect(persisted.version).toBe(1)
    expect(persisted.futureRootField).toEqual({ keep: true })
    expect(persisted.profiles[0].futureProfileField).toBe('keep-me')
    expect(persisted.profiles[0]).not.toHaveProperty('token')
    expect(persisted.profiles[0].encryptedToken).toMatch(/^v1:safe:/)

    if (process.platform !== 'win32') {
      expect(statSync(file).mode & 0o777).toBe(0o600)
    }
  })

  it('retains migrated profiles when startup write-back fails and saves them on the next edit', () => {
    const directory = makeTempDir()
    const file = path.join(directory, 'server-profiles.json')
    const legacy = JSON.stringify({
      activeProfileId: 'old',
      futureField: true,
      profiles: [{ id: 'old', name: 'Old', baseUrl: 'https://old.example.test', token: 'fixture-token' }],
    })
    writeFileSync(file, legacy)
    vi.spyOn(fs, 'renameSync').mockImplementationOnce(() => { throw new Error('disk full') })

    const manager = new ServerProfileManager({ directory, cipher: xorCipher })
    expect(readFileSync(file, 'utf8')).toBe(legacy)
    expect(manager.getActiveRemoteConnection()?.token).toBe('fixture-token')
    manager.saveProfile({ id: 'new', name: 'New', baseUrl: 'https://new.example.test' }, false)

    const saved = readFileSync(file, 'utf8')
    expect(saved).not.toContain('fixture-token')
    expect(JSON.parse(saved)).toMatchObject({ futureField: true, profiles: [{ id: 'old' }, { id: 'new' }] })
    const reopened = new ServerProfileManager({ directory, cipher: xorCipher })
    expect(reopened.getActiveRemoteConnection()?.token).toBe('fixture-token')
  })

  it.each(['read error', 'invalid JSON', 'invalid profiles'])('protects the original file on %s', (failure) => {
    const directory = makeTempDir()
    const file = path.join(directory, 'server-profiles.json')
    const original = failure === 'invalid JSON'
      ? '{"profiles":'
      : JSON.stringify({ futureField: true, profiles: failure === 'invalid profiles' ? {} : [] })
    writeFileSync(file, original)
    if (failure === 'read error') {
      vi.spyOn(fs, 'readFileSync').mockImplementationOnce(() => {
        throw Object.assign(new Error('access denied'), { code: 'EACCES' })
      })
    }

    const manager = new ServerProfileManager({ directory, cipher: xorCipher })
    expect(manager.getActiveMode()).toBe('local')
    expect(() => manager.saveProfile({ name: 'New', baseUrl: 'https://new.example.test' }, true)).toThrow('server-profiles.json')
    expect(() => manager.setActiveProfileId(LOCAL_SERVER_PROFILE_ID)).toThrow('server-profiles.json')
    expect(manager.listRemoteServerUrls()).toEqual([])
    expect(readFileSync(file, 'utf8')).toBe(original)
  })

  it('publishes edits, switches, metadata and deletions only after the file replacement succeeds', () => {
    const directory = makeTempDir()
    const manager = new ServerProfileManager({ directory, cipher: xorCipher })
    const input = { id: 'old', name: 'Old', baseUrl: 'https://old.example.test', token: 'fixture-token' }
    manager.saveProfile(input, false)
    manager.setActiveProfileId(input.id)
    const before = manager.getState(false)
    vi.spyOn(fs, 'renameSync').mockImplementation(() => { throw new Error('disk full') })

    expect(() => manager.saveProfile({ ...input, token: 'changed-token' }, false)).toThrow('disk full')
    expect(manager.getActiveRemoteConnection()?.token).toBe(input.token)
    expect(() => manager.setActiveProfileId(LOCAL_SERVER_PROFILE_ID)).toThrow('disk full')
    expect(manager.getState(false)).toEqual(before)
    manager.recordConnectionMetadata(input.id, { host: 'changed-host' })
    expect(manager.getState(false)).toEqual(before)
    expect(() => manager.deleteProfile(input.id)).toThrow('disk full')
    expect(manager.getState(false)).toEqual(before)
    expect(new ServerProfileManager({ directory, cipher: xorCipher }).getState(false)).toEqual(before)
  })

  it('saves, switches, updates without overwriting omitted token, and falls back to local when active profile is deleted', () => {
    const directory = makeTempDir()
    const manager = new ServerProfileManager({ directory, cipher: xorCipher })

    const { profile } = manager.saveProfile(
      {
        name: 'Cloud Dev',
        baseUrl: 'https://dev.example.test',
        token: 'cch_srv_secret_dev_token_1111',
        defaultWorkDir: '/workspace',
      },
      true,
    )
    expect(profile.mode).toBe('remote')
    expect(profile.tokenSet).toBe(true)
    expect(profile.tokenPreview).toBe('cch_srv_...1111')

    // Updating name without passing token retains existing encrypted token
    const updated = manager.saveProfile(
      {
        id: profile.id,
        name: 'Cloud Dev Renamed',
        baseUrl: 'https://dev.example.test',
        defaultWorkDir: '/workspace/v2',
      },
      true,
    )
    expect(updated.profile.name).toBe('Cloud Dev Renamed')
    expect(manager.getRemoteConnectionById(profile.id)?.token).toBe('cch_srv_secret_dev_token_1111')

    manager.setActiveProfileId(profile.id)
    expect(manager.getActiveMode()).toBe('remote')

    expect(() => manager.deleteProfile(LOCAL_SERVER_PROFILE_ID)).toThrow('built-in local')

    const deleted = manager.deleteProfile(profile.id)
    expect(deleted.deletedActive).toBe(true)
    expect(manager.getActiveProfileId()).toBe(LOCAL_SERVER_PROFILE_ID)
    expect(manager.getActiveMode()).toBe('local')
  })

  it('validates /health and /api/status during testConnection, rejecting restricted H5 tokens and detecting protocol mismatch', async () => {
    const directory = makeTempDir()
    let mode: 'remote-desktop' | 'h5-browser' | 'mismatch' = 'remote-desktop'
    const fetchFn: typeof fetch = (async (input: RequestInfo | URL) => {
      const url = String(input)
      if (url.endsWith('/health')) {
        return new Response(
          JSON.stringify({ status: 'ok', protocolVersion: mode === 'mismatch' ? 99 : 1, serverMode: 'remote' }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        )
      }
      if (url.endsWith('/api/status')) {
        return new Response(
          JSON.stringify({
            version: '0.9.2',
            protocolVersion: mode === 'mismatch' ? 99 : 1,
            serverMode: 'remote',
            authKind: mode === 'h5-browser' ? 'h5-browser' : 'remote-desktop',
            hostInfo: { hostname: 'ubuntu-node', platform: 'linux', arch: 'arm64' },
            capabilities: { remoteAdmin: true, filesystemMkdir: true },
            workspaceRoots: ['/workspace'],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        )
      }
      return new Response('Not found', { status: 404 })
    }) as typeof fetch

    const manager = new ServerProfileManager({ directory, cipher: xorCipher, fetchFn })
    const saved = manager.saveProfile(
      {
        name: 'Ubuntu ARM',
        baseUrl: 'http://100.80.10.20:3456',
        token: 'cch_srv_admin_token_abcd',
      },
      false,
    )

    const okResult = await manager.testConnection({
      profileId: saved.profile.id,
      baseUrl: saved.profile.baseUrl,
    })
    expect(okResult.ok).toBe(true)
    expect(okResult.protocolCompatible).toBe(true)
    expect(okResult.insecurePublicHttp).toBe(false)
    expect(okResult.hostInfo?.hostname).toBe('ubuntu-node')
    expect(okResult.workspaceRoots).toEqual(['/workspace'])

    mode = 'h5-browser'
    const h5Rejected = await manager.testConnection({
      baseUrl: 'https://code.example.test',
      token: 'h5_restricted_token',
    })
    expect(h5Rejected.ok).toBe(false)
    expect(h5Rejected.error).toContain('restricted mobile H5 token')

    mode = 'mismatch'
    const mismatchResult = await manager.testConnection({
      profileId: saved.profile.id,
      baseUrl: 'http://203.0.113.5:3456',
    })
    expect(mismatchResult.ok).toBe(true)
    expect(mismatchResult.protocolCompatible).toBe(false)
    expect(mismatchResult.insecurePublicHttp).toBe(true)
  })
})
