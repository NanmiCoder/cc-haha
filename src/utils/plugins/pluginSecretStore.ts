import {
  createCipheriv,
  createDecipheriv,
  createHash,
  randomBytes,
  randomUUID,
} from 'node:crypto'
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs'
import { join } from 'node:path'
import { getClaudeConfigHomeDir } from '../envUtils.js'
import { getErrnoCode } from '../errors.js'

const VAULT_SCHEMA_VERSION = 1
const VAULT_ALG = 'aes-256-gcm'
const MASTER_KEY_FILE = '.vault.key'
const KEY_BYTES = 32
const IV_BYTES = 12

type EncryptedSecretEnvelope = {
  schemaVersion: number
  alg: string
  iv: string
  tag: string
  ciphertext: string
  updatedAt?: string
}

type DecryptedSecretPayload = {
  pluginId: string
  secrets: Record<string, string>
}

export function getPluginSecretsDir(): string {
  return join(getClaudeConfigHomeDir(), 'plugins', 'secrets')
}

export function getPluginSecretFilePath(pluginId: string): string {
  const digest = createHash('sha256').update(pluginId).digest('hex')
  return join(getPluginSecretsDir(), `${digest}.enc.json`)
}

export function hasPluginSecretFile(pluginId: string): boolean {
  return existsSync(getPluginSecretFilePath(pluginId))
}

function setPosixMode(filePath: string, mode: number): void {
  if (process.platform === 'win32') return
  chmodSync(filePath, mode)
}

function ensureSecretsDir(): string {
  const dir = getPluginSecretsDir()
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  setPosixMode(dir, 0o700)
  return dir
}

function getMasterKeyPath(): string {
  return join(getPluginSecretsDir(), MASTER_KEY_FILE)
}

function parseMasterKeyHex(raw: string): Buffer {
  const hex = raw.trim()
  if (!/^[0-9a-f]{64}$/i.test(hex)) {
    throw new Error('Corrupt plugin secret vault master key')
  }
  const key = Buffer.from(hex, 'hex')
  if (key.length !== KEY_BYTES) {
    throw new Error('Invalid plugin secret vault master key length')
  }
  return key
}

function getOrCreateMasterKey(createIfMissing: boolean): Buffer | null {
  const keyPath = getMasterKeyPath()
  try {
    const raw = readFileSync(keyPath, 'utf8')
    return parseMasterKeyHex(raw)
  } catch (error) {
    if (getErrnoCode(error) !== 'ENOENT') {
      throw error
    }
  }

  if (!createIfMissing) {
    return null
  }

  ensureSecretsDir()
  const key = randomBytes(KEY_BYTES)
  try {
    writeFileSync(keyPath, key.toString('hex'), {
      encoding: 'utf8',
      mode: 0o600,
      flag: 'wx',
    })
    setPosixMode(keyPath, 0o600)
    return key
  } catch (error) {
    if (getErrnoCode(error) === 'EEXIST') {
      const existing = readFileSync(keyPath, 'utf8')
      return parseMasterKeyHex(existing)
    }
    throw error
  }
}

function aadForPlugin(pluginId: string): Buffer {
  return Buffer.from(`cc-haha:plugin-secret:v1:${pluginId}`, 'utf8')
}

function writeAtomicSecure(filePath: string, content: string): void {
  const tmpPath = `${filePath}.${process.pid}.${randomUUID()}.tmp`
  try {
    writeFileSync(tmpPath, content, { encoding: 'utf8', mode: 0o600 })
    setPosixMode(tmpPath, 0o600)
    renameSync(tmpPath, filePath)
  } catch (error) {
    try {
      unlinkSync(tmpPath)
    } catch {
      // Best-effort cleanup
    }
    throw error
  }
}

/**
 * Read decrypted secrets for a single plugin from its isolated AES-256-GCM file.
 * Returns null if no encrypted vault file exists for `pluginId`.
 * Throws if the file or master key is corrupt or tampered with.
 */
export function readPluginSecrets(pluginId: string): Record<string, string> | null {
  const filePath = getPluginSecretFilePath(pluginId)
  let raw: string
  try {
    raw = readFileSync(filePath, 'utf8')
  } catch (error) {
    if (getErrnoCode(error) === 'ENOENT') {
      return null
    }
    throw error
  }

  let envelope: EncryptedSecretEnvelope
  try {
    envelope = JSON.parse(raw) as EncryptedSecretEnvelope
  } catch {
    throw new Error(`Corrupt encrypted secret file for plugin ${pluginId}`)
  }

  if (
    !envelope ||
    typeof envelope !== 'object' ||
    envelope.schemaVersion !== VAULT_SCHEMA_VERSION ||
    envelope.alg !== VAULT_ALG ||
    typeof envelope.iv !== 'string' ||
    typeof envelope.tag !== 'string' ||
    typeof envelope.ciphertext !== 'string'
  ) {
    throw new Error(`Unsupported or malformed encrypted secret envelope for plugin ${pluginId}`)
  }

  const key = getOrCreateMasterKey(false)
  if (!key) {
    throw new Error(`Missing vault master key while reading secrets for plugin ${pluginId}`)
  }

  const iv = Buffer.from(envelope.iv, 'base64')
  const tag = Buffer.from(envelope.tag, 'base64')
  const ciphertext = Buffer.from(envelope.ciphertext, 'base64')
  if (iv.length !== IV_BYTES || tag.length !== 16) {
    throw new Error(`Invalid encryption parameters for plugin ${pluginId}`)
  }

  const decipher = createDecipheriv(VAULT_ALG, key, iv)
  decipher.setAAD(aadForPlugin(pluginId))
  decipher.setAuthTag(tag)

  let plaintext: string
  try {
    const decrypted = Buffer.concat([decipher.update(ciphertext), decipher.final()])
    plaintext = decrypted.toString('utf8')
  } catch {
    throw new Error(`Failed to authenticate encrypted secrets for plugin ${pluginId}`)
  }

  let payload: DecryptedSecretPayload
  try {
    payload = JSON.parse(plaintext) as DecryptedSecretPayload
  } catch {
    throw new Error(`Corrupt decrypted secret payload for plugin ${pluginId}`)
  }

  if (
    !payload ||
    typeof payload !== 'object' ||
    payload.pluginId !== pluginId ||
    !payload.secrets ||
    typeof payload.secrets !== 'object' ||
    Array.isArray(payload.secrets)
  ) {
    throw new Error(`Invalid decrypted secret payload for plugin ${pluginId}`)
  }

  const result: Record<string, string> = {}
  for (const [k, v] of Object.entries(payload.secrets)) {
    if (typeof v === 'string') {
      result[k] = v
    }
  }
  return result
}

/**
 * Encrypt and persist secrets for a single plugin using AES-256-GCM.
 * Each plugin writes to its own `<CLAUDE_CONFIG_DIR>/plugins/secrets/<sha256(pluginId)>.enc.json`
 * file (mode 0600 inside mode 0700 dir), eliminating the ~2KB shared keychain bottleneck.
 */
export function writePluginSecrets(
  pluginId: string,
  secrets: Record<string, string>,
): void {
  ensureSecretsDir()
  const key = getOrCreateMasterKey(true)
  if (!key) {
    throw new Error('Unable to initialize plugin secret vault master key')
  }

  const sanitized: Record<string, string> = {}
  for (const [k, v] of Object.entries(secrets)) {
    if (typeof v === 'string') {
      sanitized[k] = v
    }
  }

  const iv = randomBytes(IV_BYTES)
  const cipher = createCipheriv(VAULT_ALG, key, iv)
  cipher.setAAD(aadForPlugin(pluginId))

  const payload: DecryptedSecretPayload = {
    pluginId,
    secrets: sanitized,
  }
  const ciphertext = Buffer.concat([
    cipher.update(JSON.stringify(payload), 'utf8'),
    cipher.final(),
  ])
  const tag = cipher.getAuthTag()

  const envelope: EncryptedSecretEnvelope = {
    schemaVersion: VAULT_SCHEMA_VERSION,
    alg: VAULT_ALG,
    iv: iv.toString('base64'),
    tag: tag.toString('base64'),
    ciphertext: ciphertext.toString('base64'),
    updatedAt: new Date().toISOString(),
  }

  writeAtomicSecure(
    getPluginSecretFilePath(pluginId),
    JSON.stringify(envelope, null, 2),
  )
}

/**
 * Delete the per-plugin encrypted secret file if it exists.
 */
export function deletePluginSecrets(pluginId: string): void {
  const filePath = getPluginSecretFilePath(pluginId)
  try {
    unlinkSync(filePath)
  } catch (error) {
    if (getErrnoCode(error) !== 'ENOENT') {
      throw error
    }
  }
}
