import type { PermissionMode, ReasoningEffortLevel } from '../types/settings'

export const ANTIGRAVITY_ACP_PROVIDER_ID = 'antigravity-acp'
export const ANTIGRAVITY_ACP_DEFAULT_MODEL_ID = 'agent-default'
export const ANTIGRAVITY_ACP_LOGIN_COMMAND = 'agy acp --login'
export const ANTIGRAVITY_ACP_UPDATE_COMMAND = 'agy update'
export const ANTIGRAVITY_CLI_CHANGELOG_URL = 'https://antigravity.google/docs/changelog'

export const ANTIGRAVITY_ACP_DEFAULT_EFFORTS: readonly ReasoningEffortLevel[] = [
  'low',
  'medium',
  'high',
  'xhigh',
]

export const ANTIGRAVITY_ACP_PERMISSION_MODES: readonly PermissionMode[] = [
  'default',
  'acceptEdits',
  'auto',
  'plan',
  'bypassPermissions',
]

/** Host UI commands that remain handled by cc-haha inside Antigravity sessions. */
export const ANTIGRAVITY_HOST_UI_SLASH_COMMANDS: ReadonlySet<string> = new Set([
  'model',
  'config',
  'settings',
  'clear',
])

/** Default Antigravity native slash commands offered in the draft composer before session/new reports its authoritative list. */
export const ANTIGRAVITY_DRAFT_SLASH_COMMANDS: ReadonlyArray<{ name: string; description: string }> = [
  { name: 'swarm', description: 'Coordinate multiple Antigravity agents on a shared board' },
  { name: 'plan', description: 'Plan a complex task before editing' },
  { name: 'boost', description: 'Apply extra reasoning depth to the task' },
  { name: 'teamwork', description: 'Collaborate across specialized agent roles' },
  { name: 'goal', description: 'Run a long-running task until the goal is achieved' },
  { name: 'grill-me', description: 'Align on design decisions through an interactive interview' },
  { name: 'compact', description: 'Compact conversation context' },
  { name: 'browser', description: 'Use browser automation tools' },
  { name: 'schedule', description: 'Schedule a one-shot timer or recurring task' },
  { name: 'learn', description: 'Persist a correction or setup for future tasks' },
  { name: 'model', description: 'Switch Antigravity model and thinking level' },
  { name: 'config', description: 'Open configuration' },
  { name: 'clear', description: 'Clear conversation history' },
]

export function isAntigravityProviderId(providerId: string | null | undefined): boolean {
  return providerId === ANTIGRAVITY_ACP_PROVIDER_ID
}

const ANTIGRAVITY_ORCHESTRATOR_MODEL_RE = /(?:^|[-_/])orchestrator(?:[-_/]|$)/i
const ANTIGRAVITY_ORCHESTRATOR_NAME_RE = /^orchestrator\s*\(([^)]+)\)$/i

export function isAntigravityOrchestratorModelId(modelId: string | null | undefined): boolean {
  if (!modelId) return false
  return ANTIGRAVITY_ORCHESTRATOR_MODEL_RE.test(modelId.trim())
}

export function parseAntigravityOrchestratorVariantLabel(model: { id: string; name?: string }): string {
  const trimmedName = model.name?.trim()
  if (trimmedName) {
    const parenMatch = ANTIGRAVITY_ORCHESTRATOR_NAME_RE.exec(trimmedName)
    if (parenMatch?.[1]?.trim()) return parenMatch[1].trim()
  }
  const normalizedId = model.id.trim().toLowerCase()
  if (normalizedId === 'gemini-pro-orchestrator') return 'Carbon'
  const suffixMatch = /(?:^|[-_/])orchestrator[-_/](.+)$/i.exec(model.id.trim())
  if (suffixMatch?.[1]) {
    return suffixMatch[1]
      .split(/[-_/]+/)
      .filter(Boolean)
      .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
      .join(' ')
  }
  return trimmedName || model.id.trim()
}

export function compareAntigravitySemver(a: string, b: string): -1 | 0 | 1 {
  const pa = a.trim().split('.').map((part) => Number.parseInt(part, 10))
  const pb = b.trim().split('.').map((part) => Number.parseInt(part, 10))
  for (let i = 0; i < 3; i++) {
    const na = Number.isFinite(pa[i]) ? pa[i]! : 0
    const nb = Number.isFinite(pb[i]) ? pb[i]! : 0
    if (na < nb) return -1
    if (na > nb) return 1
  }
  return 0
}
