/**
 * Source of the WMPFDebugger bridge plugin shipped with cc-haha.
 *
 * The plugin runs inside WMPFDebugger (not inside cc-haha). It uses only the
 * documented `@wmpfdebugger/plugin-api` v1 surface and publishes the mini
 * programs that connect to the debugger as a small local JSON registry that
 * `MiniAppUseService` reads. Keeping this as generated plain JavaScript means
 * it works with both the `tsx` source build and the packaged single executable
 * of WMPFDebugger, without adding a build step to cc-haha.
 *
 * WMPFDebugger is GPLv2 software and is not bundled or modified here.
 */
export const BRIDGE_PLUGIN_FILENAME = 'cc-haha-bridge.mjs'
export const BRIDGE_PLUGIN_VERSION_MARKER = '// cc-haha-bridge v1'

export const BRIDGE_PLUGIN_SOURCE = `${BRIDGE_PLUGIN_VERSION_MARKER}
import { chmodSync, mkdirSync, renameSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const API_VERSION = 1
const REGISTRY_VERSION = 1

const resolve_config_dir = () => {
  const explicit = (process.env.CLAUDE_CONFIG_DIR || '').trim()
  if (explicit) return path.normalize(explicit)
  const home = (process.env.HOME || process.env.USERPROFILE || os.homedir() || '').trim()
  return path.join(home, '.claude')
}

const default_registry_path = () =>
  path.join(resolve_config_dir(), 'cc-haha', 'wmpf-miniapps.json')

const sanitize = (value, max) => {
  if (typeof value !== 'string') return ''
  let out = ''
  for (const ch of value.trim()) {
    const code = ch.charCodeAt(0)
    out += code < 32 || code === 127 ? ' ' : ch
    if (out.length >= max) break
  }
  return out
}

let registry_path = default_registry_path()
let entries = new Map()
let logger = null
let write_failed = false

const write_registry = () => {
  const payload = {
    version: REGISTRY_VERSION,
    pid: process.pid,
    updatedAt: Date.now(),
    miniapps: [...entries.values()].map((value) => value.entry),
  }
  const temp = registry_path + '.' + process.pid + '.tmp'
  try {
    mkdirSync(path.dirname(registry_path), { recursive: true })
    writeFileSync(temp, JSON.stringify(payload, null, 2) + '\\n', 'utf8')
    try {
      chmodSync(temp, 0o600)
    } catch (error) {
      // Best effort on platforms where chmod is restricted.
    }
    renameSync(temp, registry_path)
    write_failed = false
  } catch (error) {
    if (!write_failed) {
      write_failed = true
      if (logger) {
        logger.error('cannot write registry ' + registry_path + ': ' + error.message)
      }
    }
  }
}

const snapshot_entry = (miniapp) => {
  const target = miniapp.target || {}
  const id = sanitize(miniapp.id, 64)
  const appId = sanitize(miniapp.appId, 64)
  const entry = {
    key: appId || id,
    title: sanitize(target.title, 200),
    url: sanitize(target.url, 2000),
    connectedAt: Date.now(),
  }
  if (id) entry.id = id
  if (appId) entry.appId = appId
  if (target.targetId) entry.targetId = sanitize(target.targetId, 200)
  return entry
}

const track = (miniapp) => {
  const entry = snapshot_entry(miniapp)
  if (!entry.key) return
  const existing = entries.get(entry.key)
  if (existing && existing.miniapp === miniapp) {
    existing.entry = { ...existing.entry, ...entry, connectedAt: existing.entry.connectedAt }
  } else {
    entries.set(entry.key, { entry, miniapp })
    miniapp.onClose(() => {
      const current = entries.get(entry.key)
      if (current && current.miniapp === miniapp) {
        entries.delete(entry.key)
        write_registry()
      }
    })
  }
  write_registry()
}

const plugin = {
  name: 'cc-haha-bridge',
  apiVersion: API_VERSION,

  options: {
    'cc-haha-bridge-registry': {
      type: 'string',
      description: 'Path of the cc-haha mini program registry file.',
      default: default_registry_path(),
    },
  },

  setup(context) {
    logger = context.logger
    const configured = context.options['cc-haha-bridge-registry']
    if (typeof configured === 'string' && configured.trim()) {
      registry_path = path.resolve(configured.trim())
    }
    entries = new Map()
    for (const miniapp of context.miniapps) {
      track(miniapp)
    }
    write_registry()
    logger.info('publishing mini programs to ' + registry_path)
  },

  onMiniAppConnected(miniapp) {
    track(miniapp)
  },

  teardown() {
    entries.clear()
    write_registry()
    if (logger) {
      logger.info('registry cleared')
    }
  },
}

export default plugin
`

export function bridgePluginSource(): string {
  return BRIDGE_PLUGIN_SOURCE
}