import { readProviderEnvForModel } from './providerEnvScope.js'

export const MODEL_CONTEXT_WINDOWS_ENV_KEY = 'CLAUDE_CODE_MODEL_CONTEXT_WINDOWS'
export const AUTO_COMPACT_WINDOW_ENV_KEY = 'CLAUDE_CODE_AUTO_COMPACT_WINDOW'
export const AUTO_COMPACT_PERCENT_ENV_KEY = 'CLAUDE_AUTOCOMPACT_PCT_OVERRIDE'
export const AUTO_COMPACT_PERCENT_MIN = 10
export const AUTO_COMPACT_PERCENT_MAX = 100
export const MODEL_CONTEXT_WINDOW_MIN = 16_000
export const MODEL_CONTEXT_WINDOW_MAX = 10_000_000
/**
 * A provider's per-model reply limits, the same shape as the window map. A
 * gateway serving many models (Magpie) knows each one's limit; one
 * provider-wide number would cut the long-reply models or overrun the others.
 */
export const MODEL_MAX_OUTPUT_TOKENS_ENV_KEY = 'CLAUDE_CODE_MODEL_MAX_OUTPUT_TOKENS'
export const MODEL_MAX_OUTPUT_TOKENS_MIN = 1_024
export const MODEL_MAX_OUTPUT_TOKENS_MAX = MODEL_CONTEXT_WINDOW_MAX

const DIRECT_MODEL_CONTEXT_WINDOWS: Record<string, number> = {
  'claude-fable-5-2': 1_000_000,
  'claude-fable-5.2': 1_000_000,
  'claude-fable-5-1': 1_000_000,
  'claude-fable-5.1': 1_000_000,
  'claude-fable-5': 1_000_000,
  'claude-opus-5-5': 1_000_000,
  'claude-opus-5.5': 1_000_000,
  'claude-opus-5': 1_000_000,
  'claude-opus-4-8': 1_000_000,
  'claude-opus-4.8': 1_000_000,
  'claude-opus-4-7': 1_000_000,
  'claude-opus-4.7': 1_000_000,
  'claude-sonnet-5-5': 1_000_000,
  'claude-sonnet-5.5': 1_000_000,
  'claude-sonnet-5': 1_000_000,
  'claude-sonnet-4-6': 200_000,
  'claude-haiku-5-5': 1_000_000,
  'claude-haiku-5.5': 1_000_000,
  'claude-haiku-4-5': 200_000,
  'deepseek-v4-pro': 1_000_000,
  'deepseek-ai/deepseek-v4-pro': 1_000_000,
  'deepseek-v4-flash': 1_000_000,
  'deepseek-flash': 1_000_000,
  'deepseek-chat': 1_000_000,
  'deepseek-reasoner': 1_000_000,
  'k3': 262_144,
  'kimi-for-coding': 262_144,
  'kimi-for-coding-highspeed': 262_144,
  'kimi-k2.7-code': 262_144,
  'kimi-k2.7-code-highspeed': 262_144,
  'kimi-k2.6': 262_144,
  'kimi-k2.5': 262_144,
  'kimi-k2-0905-preview': 262_144,
  'kimi-k2-turbo-preview': 262_144,
  'kimi-k2-thinking': 262_144,
  'kimi-k2-thinking-turbo': 262_144,
  'minimax-m3': 1_000_000,
  'minimax-m2.7': 204_800,
  'minimax-m2.7-highspeed': 204_800,
  'qwen/qwen3.6-27b': 262_144,
  'qwen3.6:27b': 262_144,
  'glm-5.3': 1_000_000,
  'glm-5.3-flash': 1_000_000,
  'glm-5.2': 1_000_000,
  'glm-5.1': 200_000,
  'glm-5': 200_000,
  'glm-5-turbo': 200_000,
  'glm-4.7': 200_000,
  'glm-4.6': 200_000,
  'glm-4.5': 128_000,
  'glm-4.5-air': 128_000,
}

const PATTERN_MODEL_CONTEXT_WINDOWS: Array<[RegExp, number]> = [
  [/^anthropic\/claude-opus-5\b/i, 1_000_000],
  [/^anthropic\/claude-fable-5\b/i, 1_000_000],
  [/^anthropic\/claude-opus-4\.8\b/i, 1_000_000],
  [/^anthropic\/claude-sonnet-5\b/i, 1_000_000],
  [/^anthropic\/claude-opus-4\.7\b/i, 1_000_000],
  [/^anthropic\/claude-sonnet-4\.6\b/i, 200_000],
  [/^anthropic\/claude-haiku-4\.5\b/i, 200_000],
  [/^openai\/gpt-4\.1\b/i, 1_047_576],
  [/^openai\/gpt-5(?:[.-]\d+)?\b/i, 400_000],
  [/^google\/gemini-(?:2\.0|2\.5|3|4)/i, 1_048_576],
  [/^gemini-(?:2\.0|2\.5|3|4)/i, 1_048_576],
  [/^gemini-pro-orchestrator(?:-[\w.-]+)?$/i, 1_048_576],
  [/^zai-org\/glm-5\.3(?:-flash)?\b/i, 1_000_000],
  [/^zai-org\/glm-5\.2\b/i, 1_000_000],
  [/^(?:qwen\/)?qwen3\.7-(?:max|plus)(?:[-.][\w.-]+)?\b/i, 1_000_000],
  [/^(?:qwen\/)?qwen3\.6-(?:plus|flash)(?:[-.][\w.-]+)?\b/i, 1_000_000],
  [/^(?:qwen\/)?qwen3\.6-max-preview\b/i, 262_144],
  [/^(?:qwen\/)?qwen3\.5-(?:plus|flash)(?:[-.][\w.-]+)?\b/i, 1_000_000],
  [/^(?:qwen\/)?qwen3-max(?:[-.][\w.-]+)?\b/i, 262_144],
  [/^(?:qwen\/)?qwen3-coder-plus(?:[-.][\w.-]+)?\b/i, 1_000_000],
  [/^(?:qwen\/)?qwen3-coder-next(?:[-.][\w.-]+)?\b/i, 262_144],
  [/qwen-long/i, 10_000_000],
]

export function normalizeModelContextKey(model: string): string {
  return model
    .trim()
    .replace(/\[1m\]$/i, '')
    .replace(/:1m$/i, '')
    .toLowerCase()
}

/**
 * Routing groups and auto-routers (Magpie's `group/*` and `auto/*`,
 * OpenRouter's `openrouter/auto`) dispatch across multiple upstreams with
 * different context limits. A single fallback route rejecting a prompt as
 * too long does not establish a permanent cap for the whole routing group.
 */
export function isDynamicRoutingModel(model: string): boolean {
  const normalized = normalizeModelContextKey(model)
  return (
    normalized.startsWith('group/') ||
    normalized.startsWith('auto/') ||
    normalized === 'openrouter/auto'
  )
}

function normalizeModelLimit(value: unknown, min: number, max: number): number | undefined {
  if (typeof value !== 'number' || !Number.isInteger(value)) {
    return undefined
  }
  if (value < min || value > max) {
    return undefined
  }
  return value
}

function normalizeConfiguredModelLimits(
  parsed: unknown,
  min: number,
  max: number,
): Record<string, number> {
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return {}
  }

  const limits: Record<string, number> = {}
  for (const [model, value] of Object.entries(parsed)) {
    const normalized = normalizeModelLimit(value, min, max)
    if (normalized !== undefined) {
      limits[normalizeModelContextKey(model)] = normalized
    }
  }
  return limits
}

function normalizeConfiguredContextWindows(parsed: unknown): Record<string, number> {
  return normalizeConfiguredModelLimits(parsed, MODEL_CONTEXT_WINDOW_MIN, MODEL_CONTEXT_WINDOW_MAX)
}

function findConfiguredModelLimit(
  model: string,
  configured: Record<string, number>,
): number | undefined {
  const normalizedModel = normalizeModelContextKey(model)
  const exact = configured[normalizedModel]
  if (exact !== undefined) {
    return exact
  }

  for (const [configuredModel, window] of Object.entries(configured)) {
    if (
      normalizedModel.endsWith(`/${configuredModel}`) ||
      normalizedModel.endsWith(`:${configuredModel}`)
    ) {
      return window
    }
  }
  return undefined
}

export function getModelContextWindowFromEnvValue(
  model: string,
  raw: string | undefined,
): number | undefined {
  if (!raw?.trim()) {
    return undefined
  }

  try {
    const parsed = JSON.parse(raw) as Record<string, unknown>
    return findConfiguredModelLimit(
      model,
      normalizeConfiguredContextWindows(parsed),
    )
  } catch {
    return undefined
  }
}

function parseConfiguredContextWindows(model: string): Record<string, number> {
  const raw = readProviderEnvForModel(model, MODEL_CONTEXT_WINDOWS_ENV_KEY)
  if (!raw?.trim()) {
    return {}
  }

  try {
    return normalizeConfiguredContextWindows(JSON.parse(raw) as Record<string, unknown>)
  } catch {
    return {}
  }
}

export function getConfiguredModelContextWindow(
  model: string,
): number | undefined {
  return findConfiguredModelLimit(model, parseConfiguredContextWindows(model))
}

/** The reply limit the model's provider configured for it, matched like the windows. */
export function getConfiguredModelMaxOutputTokens(model: string): number | undefined {
  const raw = readProviderEnvForModel(model, MODEL_MAX_OUTPUT_TOKENS_ENV_KEY)
  if (!raw?.trim()) {
    return undefined
  }

  try {
    return findModelMaxOutputTokens(model, JSON.parse(raw) as unknown)
  } catch {
    return undefined
  }
}

/** The reply limit listed for `model` in a provider's `modelMaxOutputTokens`, matched like the windows. */
export function findModelMaxOutputTokens(model: string, limits: unknown): number | undefined {
  return findConfiguredModelLimit(
    model,
    normalizeConfiguredModelLimits(limits, MODEL_MAX_OUTPUT_TOKENS_MIN, MODEL_MAX_OUTPUT_TOKENS_MAX),
  )
}

export function getBuiltInModelContextWindow(model: string): number | undefined {
  const normalizedModel = normalizeModelContextKey(model)
  const exact = DIRECT_MODEL_CONTEXT_WINDOWS[normalizedModel]
  if (exact !== undefined) {
    return exact
  }

  for (const [pattern, window] of PATTERN_MODEL_CONTEXT_WINDOWS) {
    if (pattern.test(normalizedModel)) {
      return window
    }
  }
  return undefined
}

export function getConfiguredOrBuiltInModelContextWindow(
  model: string,
): number | undefined {
  return (
    getConfiguredModelContextWindow(model) ??
    getBuiltInModelContextWindow(model)
  )
}
