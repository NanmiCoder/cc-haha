// Whether to include the built-in Claude Code CLI identity prefix in system
// prompts. Mirrors cyberRiskSettings.ts: provider-scoped env override first,
// then Claude official account protection, then trusted settings sources
// (excluding untrusted projectSettings), latched once per session so toggling
// settings applies only to new sessions without busting a running session's
// prompt cache.

import { isClaudeOfficialAccountProtected } from './cyberRiskSettings.js'
import { isEnvDefinedFalsy, isEnvTruthy } from './envUtils.js'
import {
  hasRequestProviderRouteScope,
  readProviderEnv,
  readProviderEnvForModel,
} from './model/providerEnvScope.js'
import { getSettingsForSource } from './settings/settings.js'

const TRUSTED_CLI_SYSPROMPT_PREFIX_SETTING_SOURCES = [
  'policySettings',
  'flagSettings',
  'localSettings',
  'userSettings',
] as const

let latchedIncludeCliSyspromptPrefixSetting: boolean | undefined

function readTrustedIncludeCliSyspromptPrefixSetting(): boolean {
  for (const source of TRUSTED_CLI_SYSPROMPT_PREFIX_SETTING_SOURCES) {
    const value = getSettingsForSource(source)?.includeCliSyspromptPrefix
    if (typeof value === 'boolean') return value
  }
  return true
}

function getLatchedIncludeCliSyspromptPrefixSetting(): boolean {
  if (latchedIncludeCliSyspromptPrefixSetting === undefined) {
    latchedIncludeCliSyspromptPrefixSetting =
      readTrustedIncludeCliSyspromptPrefixSetting()
  }
  return latchedIncludeCliSyspromptPrefixSetting
}

export function resetCliSyspromptPrefixSessionLatch(): void {
  latchedIncludeCliSyspromptPrefixSetting = undefined
}

export function shouldIncludeCliSyspromptPrefix(model?: string): boolean {
  const envVal =
    hasRequestProviderRouteScope() || model === undefined
      ? readProviderEnv('CLAUDE_CODE_DISABLE_CLI_SYSPROMPT_PREFIX')
      : readProviderEnvForModel(model, 'CLAUDE_CODE_DISABLE_CLI_SYSPROMPT_PREFIX')
  if (isEnvTruthy(envVal)) return false
  if (isEnvDefinedFalsy(envVal)) return true
  const setting = getLatchedIncludeCliSyspromptPrefixSetting()
  if (isClaudeOfficialAccountProtected(model)) return true
  return setting
}
