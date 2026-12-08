/**
 * Plugin option storage and substitution.
 *
 * Plugins declare user-configurable options in `manifest.userConfig` — a record
 * of field schemas matching `McpbUserConfigurationOption`. At enable time the
 * user is prompted for values. Storage splits by `sensitive`:
 *   - `sensitive: true`  → secureStorage (keychain on macOS, .credentials.json elsewhere)
 *   - everything else    → settings.json `pluginConfigs[pluginId].options`
 *
 * `loadPluginOptions` reads and merges both. The substitution helpers are also
 * here (moved from mcpPluginIntegration.ts) so hooks/LSP/skills don't all
 * import from MCP-specific code.
 */

import memoize from 'lodash-es/memoize.js'
import type { LoadedPlugin } from '../../types/plugin.js'
import { logForDebugging } from '../debug.js'
import { logError } from '../log.js'
import { getSecureStorage } from '../secureStorage/index.js'
import { plainTextStorage } from '../secureStorage/plainTextStorage.js'
import {
  getSettings_DEPRECATED,
  updateSettingsForSource,
} from '../settings/settings.js'
import {
  type UserConfigSchema,
  type UserConfigValues,
  validateUserConfig,
} from './mcpbHandler.js'
import { getPluginDataDir } from './pluginDirectories.js'
import {
  deletePluginSecrets,
  readPluginSecrets,
  writePluginSecrets,
} from './pluginSecretStore.js'

export type PluginOptionValues = UserConfigValues
export type PluginOptionSchema = Record<
  string,
  UserConfigSchema[string] & {
    options?: string[]
    placeholder?: string
  }
>

function canTouchSystemKeychainLegacy(): boolean {
  // Never probe or mutate the user's real OS keychain when running inside a
  // redirected CLAUDE_CONFIG_DIR or test environment.
  return !process.env.CLAUDE_CONFIG_DIR && process.env.NODE_ENV !== 'test'
}

function readLegacyPluginSecrets(
  pluginId: string,
): { source: 'plaintext' | 'keychain'; secrets: Record<string, string> } | null {
  const plainSecrets = plainTextStorage.read()?.pluginSecrets?.[pluginId]
  if (plainSecrets && Object.keys(plainSecrets).length > 0) {
    return { source: 'plaintext', secrets: plainSecrets }
  }
  if (canTouchSystemKeychainLegacy()) {
    const keychainSecrets = getSecureStorage().read()?.pluginSecrets?.[pluginId]
    if (keychainSecrets && Object.keys(keychainSecrets).length > 0) {
      return { source: 'keychain', secrets: keychainSecrets }
    }
  }
  return null
}

function removeLegacyPluginSecrets(
  pluginId: string,
  includeCompositePrefix = false,
): void {
  const prefix = `${pluginId}/`
  const matches = (key: string) =>
    key === pluginId || (includeCompositePrefix && key.startsWith(prefix))

  const plainData = plainTextStorage.read()
  if (plainData?.pluginSecrets) {
    const surviving = Object.entries(plainData.pluginSecrets).filter(
      ([k]) => !matches(k),
    )
    if (surviving.length !== Object.keys(plainData.pluginSecrets).length) {
      plainTextStorage.update({
        ...plainData,
        pluginSecrets:
          surviving.length > 0 ? Object.fromEntries(surviving) : undefined,
      })
    }
  }

  if (canTouchSystemKeychainLegacy()) {
    const storage = getSecureStorage()
    const existing = storage.read()
    if (existing?.pluginSecrets) {
      const surviving = Object.entries(existing.pluginSecrets).filter(
        ([k]) => !matches(k),
      )
      if (surviving.length !== Object.keys(existing.pluginSecrets).length) {
        const result = storage.update({
          ...existing,
          pluginSecrets:
            surviving.length > 0 ? Object.fromEntries(surviving) : undefined,
        })
        if (!result.success) {
          logForDebugging(
            `removeLegacyPluginSecrets: failed to clear legacy pluginSecrets for ${pluginId} from keychain`,
            { level: 'warn' },
          )
        }
      }
    }
  }
}

function readSensitiveOptions(pluginId: string): Record<string, string> {
  try {
    const vaultSecrets = readPluginSecrets(pluginId)
    if (vaultSecrets !== null) {
      return vaultSecrets
    }
  } catch (error) {
    logError(error instanceof Error ? error : new Error(String(error)))
  }

  const legacy = readLegacyPluginSecrets(pluginId)
  return legacy?.secrets ?? {}
}

/**
 * Canonical storage key for a plugin's options in both `settings.pluginConfigs`
 * and per-plugin encrypted secret storage. Today this is `plugin.source` — always
 * `"${name}@${marketplace}"` (pluginLoader.ts:1400). `plugin.repository` is
 * a backward-compat alias that's set to the same string (1401); don't use it
 * for storage. UI code that manually constructs `` `${name}@${marketplace}` ``
 * produces the same key by convention — see PluginOptionsFlow, ManagePlugins.
 *
 * Exists so there's exactly one place to change if the key format ever drifts.
 */
export function getPluginStorageId(plugin: LoadedPlugin): string {
  return plugin.source
}

/**
 * Load saved option values for a plugin, merging non-sensitive (from settings)
 * with sensitive (from per-plugin encrypted secret vault, with legacy
 * secureStorage fallback). Secret store wins on key collision.
 *
 * Memoized per-pluginId because hooks can fire per-tool-call. Cache cleared via
 * `clearPluginOptionsCache` when settings change or plugins reload.
 */
export const loadPluginOptions = memoize(
  (pluginId: string): PluginOptionValues => {
    const settings = getSettings_DEPRECATED()
    const nonSensitive =
      settings.pluginConfigs?.[pluginId]?.options ?? ({} as PluginOptionValues)

    const sensitive = readSensitiveOptions(pluginId)

    // Secret storage wins on collision — schema determines destination so
    // collision shouldn't happen, but if a user hand-edits settings.json we
    // trust the more secure source.
    return { ...nonSensitive, ...sensitive }
  },
)

/**
 * Return the list of sensitive option keys currently stored for a plugin,
 * without exposing plaintext secret values.
 */
export function listPluginSecretKeys(pluginId: string): string[] {
  const sensitive = readSensitiveOptions(pluginId)
  return Object.entries(sensitive)
    .filter(([, value]) => typeof value === 'string' && value.length > 0)
    .map(([key]) => key)
    .sort()
}

/**
 * Return non-sensitive configured values plus the key names (never values) of
 * configured sensitive options. Safe to serialize in REST/UI responses.
 */
export function getPluginOptionSummary(
  pluginId: string,
  schema?: PluginOptionSchema,
): {
  configuredFields: Record<string, string | number | boolean>
  configuredSecretKeys: string[]
} {
  const settings = getSettings_DEPRECATED()
  const rawNonSensitive = settings.pluginConfigs?.[pluginId]?.options ?? {}
  const configuredSecretKeys = new Set(listPluginSecretKeys(pluginId))
  const configuredFields: Record<string, string | number | boolean> = {}

  for (const [key, value] of Object.entries(rawNonSensitive)) {
    if (schema?.[key]?.sensitive === true || configuredSecretKeys.has(key)) {
      if (value !== undefined && value !== '') {
        configuredSecretKeys.add(key)
      }
      continue
    }
    if (
      typeof value === 'string' ||
      typeof value === 'number' ||
      typeof value === 'boolean'
    ) {
      configuredFields[key] = value
    }
  }

  return {
    configuredFields,
    configuredSecretKeys: [...configuredSecretKeys].sort(),
  }
}

export function clearPluginOptionsCache(): void {
  loadPluginOptions.cache?.clear?.()
}

/**
 * Save option values, splitting by `schema[key].sensitive`. Non-sensitive go
 * to userSettings; sensitive go to the per-plugin encrypted secret vault
 * (transparently migrating away from legacy shared secureStorage). Writes are
 * skipped if nothing in that category is present.
 *
 * Clears the load cache on success so the next `loadPluginOptions` sees fresh.
 */
export function savePluginOptions(
  pluginId: string,
  values: PluginOptionValues,
  schema: PluginOptionSchema,
): void {
  const nonSensitive: PluginOptionValues = {}
  const sensitive: Record<string, string> = {}

  for (const [key, value] of Object.entries(values)) {
    if (schema[key]?.sensitive === true) {
      sensitive[key] = String(value)
    } else {
      nonSensitive[key] = value
    }
  }

  // Scrub sets — see saveMcpServerUserConfig (mcpbHandler.ts) for the
  // rationale. Only keys in THIS save are scrubbed from the other store,
  // so partial reconfigures don't lose data.
  const sensitiveKeysInThisSave = new Set(Object.keys(sensitive))
  const nonSensitiveKeysInThisSave = new Set(Object.keys(nonSensitive))

  // Secret vault FIRST — if encrypted write fails, throw before touching
  // settings.json so old values stay intact as fallback.
  let existingInVault: Record<string, string> | null = null
  try {
    existingInVault = readPluginSecrets(pluginId)
  } catch {
    existingInVault = null
  }
  const legacyEntry = readLegacyPluginSecrets(pluginId)
  const existingSensitive =
    existingInVault !== null
      ? { ...(legacyEntry?.secrets ?? {}), ...existingInVault }
      : legacyEntry?.secrets
  const secureScrubbed = existingSensitive
    ? Object.fromEntries(
        Object.entries(existingSensitive).filter(
          ([k]) => !nonSensitiveKeysInThisSave.has(k),
        ),
      )
    : undefined
  const needSecureScrub = Boolean(
    secureScrubbed &&
      existingSensitive &&
      Object.keys(secureScrubbed).length !==
        Object.keys(existingSensitive).length,
  )
  const shouldMigrateLegacy = Boolean(legacyEntry)

  if (
    Object.keys(sensitive).length > 0 ||
    needSecureScrub ||
    shouldMigrateLegacy
  ) {
    const mergedSecrets: Record<string, string> = {
      ...secureScrubbed,
      ...sensitive,
    }
    try {
      if (Object.keys(mergedSecrets).length > 0) {
        writePluginSecrets(pluginId, mergedSecrets)
      } else {
        deletePluginSecrets(pluginId)
      }
    } catch (error) {
      const err =
        error instanceof Error
          ? error
          : new Error(
              `Failed to save sensitive plugin options for ${pluginId} to encrypted secret vault`,
            )
      logError(err)
      throw err
    }

    if (shouldMigrateLegacy) {
      removeLegacyPluginSecrets(pluginId, false)
    }
  }

  // settings.json AFTER secret vault — scrub sensitive keys via explicit
  // undefined (mergeWith deletion pattern).
  const settings = getSettings_DEPRECATED()
  const existingInSettings = settings.pluginConfigs?.[pluginId]?.options ?? {}
  const keysToScrubFromSettings = Object.keys(existingInSettings).filter(k =>
    sensitiveKeysInThisSave.has(k),
  )
  if (
    Object.keys(nonSensitive).length > 0 ||
    keysToScrubFromSettings.length > 0
  ) {
    if (!settings.pluginConfigs) {
      settings.pluginConfigs = {}
    }
    if (!settings.pluginConfigs[pluginId]) {
      settings.pluginConfigs[pluginId] = {}
    }
    const scrubbed = Object.fromEntries(
      keysToScrubFromSettings.map(k => [k, undefined]),
    ) as Record<string, undefined>
    settings.pluginConfigs[pluginId].options = {
      ...existingInSettings,
      ...nonSensitive,
      ...scrubbed,
    } as PluginOptionValues
    const result = updateSettingsForSource('userSettings', settings)
    if (result.error) {
      logError(result.error)
      throw new Error(
        `Failed to save plugin options for ${pluginId}: ${result.error.message}`,
      )
    }
  }

  clearPluginOptionsCache()
}

/**
 * Delete all stored option values for a plugin — the non-sensitive
 * `settings.pluginConfigs[pluginId]` entry, the per-plugin encrypted secret
 * file, and any legacy `secureStorage.pluginSecrets[pluginId]` entry.
 */
export function deletePluginOptions(pluginId: string): void {
  const settings = getSettings_DEPRECATED()
  type PluginConfigs = NonNullable<typeof settings.pluginConfigs>
  if (settings.pluginConfigs?.[pluginId]) {
    const pluginConfigs: Partial<PluginConfigs> = { [pluginId]: undefined }
    const { error } = updateSettingsForSource('userSettings', {
      pluginConfigs: pluginConfigs as PluginConfigs,
    })
    if (error) {
      logForDebugging(
        `deletePluginOptions: failed to clear settings.pluginConfigs[${pluginId}]: ${error.message}`,
        { level: 'warn' },
      )
    }
  }

  try {
    deletePluginSecrets(pluginId)
  } catch (error) {
    logForDebugging(
      `deletePluginOptions: failed to remove encrypted secrets for ${pluginId}: ${String(error)}`,
      { level: 'warn' },
    )
  }

  removeLegacyPluginSecrets(pluginId, true)

  clearPluginOptionsCache()
}

/**
 * Find option keys whose saved values don't satisfy the schema — i.e., what to
 * prompt for. Returns the schema slice for those keys, or empty if everything
 * validates. Empty manifest.userConfig → empty result.
 *
 * Used by PluginOptionsFlow to decide whether to show the prompt after enable.
 */
export function getUnconfiguredOptions(
  plugin: LoadedPlugin,
): PluginOptionSchema {
  const manifestSchema = plugin.manifest.userConfig
  if (!manifestSchema || Object.keys(manifestSchema).length === 0) {
    return {}
  }

  const saved = loadPluginOptions(getPluginStorageId(plugin))
  const validation = validateUserConfig(saved, manifestSchema)
  if (validation.valid) {
    return {}
  }

  // Return only the fields that failed. validateUserConfig reports errors as
  // strings keyed by title/key — simpler to just re-check each field here than
  // parse error strings.
  const unconfigured: PluginOptionSchema = {}
  for (const [key, fieldSchema] of Object.entries(manifestSchema)) {
    const single = validateUserConfig(
      { [key]: saved[key] } as PluginOptionValues,
      { [key]: fieldSchema },
    )
    if (!single.valid) {
      unconfigured[key] = fieldSchema
    }
  }
  return unconfigured
}

/**
 * Substitute ${CLAUDE_PLUGIN_ROOT} and ${CLAUDE_PLUGIN_DATA} with their paths.
 * On Windows, normalizes backslashes to forward slashes so shell commands
 * don't interpret them as escape characters.
 *
 * ${CLAUDE_PLUGIN_ROOT} — version-scoped install dir (recreated on update)
 * ${CLAUDE_PLUGIN_DATA} — persistent state dir (survives updates)
 *
 * Both patterns use the function-replacement form of .replace(): ROOT so
 * `$`-patterns in NTFS paths ($$, $', $`, $&) aren't interpreted; DATA so
 * getPluginDataDir (which lazily mkdirs) only runs when actually present.
 *
 * Used in MCP/LSP server command/args/env, hook commands, skill/agent content.
 */
export function substitutePluginVariables(
  value: string,
  plugin: { path: string; source?: string },
): string {
  const normalize = (p: string) =>
    process.platform === 'win32' ? p.replace(/\\/g, '/') : p
  let out = value.replace(/\$\{CLAUDE_PLUGIN_ROOT\}/g, () =>
    normalize(plugin.path),
  )
  // source can be absent (e.g. hooks where pluginRoot is a skill root without
  // a plugin context). In that case ${CLAUDE_PLUGIN_DATA} is left literal.
  if (plugin.source) {
    const source = plugin.source
    out = out.replace(/\$\{CLAUDE_PLUGIN_DATA\}/g, () =>
      normalize(getPluginDataDir(source)),
    )
  }
  return out
}

/**
 * Substitute ${user_config.KEY} with saved option values.
 *
 * Throws on missing keys — callers pass this only after `validateUserConfig`
 * succeeded, so a miss here means a plugin references a key it never declared
 * in its schema. That's a plugin authoring bug; failing loud surfaces it.
 *
 * Use `substituteUserConfigInContent` for skill/agent prose — it handles
 * missing keys and sensitive-filtering instead of throwing.
 */
export function substituteUserConfigVariables(
  value: string,
  userConfig: PluginOptionValues,
): string {
  return value.replace(/\$\{user_config\.([^}]+)\}/g, (_match, key) => {
    const configValue = userConfig[key]
    if (configValue === undefined) {
      throw new Error(
        `Missing required user configuration value: ${key}. ` +
          `This should have been validated before variable substitution.`,
      )
    }
    return String(configValue)
  })
}

/**
 * Content-safe variant for skill/agent prose. Differences from
 * `substituteUserConfigVariables`:
 *
 *   - Sensitive-marked keys substitute to a descriptive placeholder instead of
 *     the actual value — skill/agent content goes to the model prompt, and
 *     we don't put secrets in the model's context.
 *   - Unknown keys stay literal (no throw) — matches how `${VAR}` env refs
 *     behave today when the var is unset.
 *
 * A ref to a sensitive key produces obvious-looking output so plugin authors
 * notice and move the ref into a hook/MCP env instead.
 */
export function substituteUserConfigInContent(
  content: string,
  options: PluginOptionValues,
  schema: PluginOptionSchema,
): string {
  return content.replace(/\$\{user_config\.([^}]+)\}/g, (match, key) => {
    if (schema[key]?.sensitive === true) {
      return `[sensitive option '${key}' not available in skill content]`
    }
    const value = options[key]
    if (value === undefined) {
      return match
    }
    return String(value)
  })
}
