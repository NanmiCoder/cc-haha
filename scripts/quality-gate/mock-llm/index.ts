#!/usr/bin/env bun
/**
 * `bun run check:agent-e2e` — the whole agent loop, with only the model faked.
 *
 *   desktop client protocol → real server → real CLI → loopback Anthropic endpoint
 *
 * The mock-CLI lane (`check:agent-flow`) proves the server's protocol; the live lane
 * proves a real model, but needs credentials and money. This lane sits between them:
 * the real CLI runs its real agent loop, real tools touch a real (throwaway) disk,
 * and the model is a script. No credentials, no network, deterministic — so it can
 * gate every pull request.
 *
 * Usage: bun run check:agent-e2e [-- --only <scenario-id>[,<id>]] [--list]
 */

import { mkdirSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'

import { executeAgentFlowAgainstProvider, LIVE_SCENARIO_RUNNERS } from '../agent-flow/live'
import { startMockLlmServer } from './server'
import { searchTransportBunOptions } from './searchTransportOptions'
import { runLeanNotificationProvenanceScenario, runLeanProfileScenario } from './leanProfile'
import { runAgentModelRoutingScenario } from './agentModelRouting'
import { runAgentProviderRoutingScenario } from './agentProviderRouting'
import { runTeamReviewScenario } from './teamReview'
import { runTeamRuntimeControlsScenario } from './teamRuntimeControls'
import { runProviderMediaScenario } from './providerMedia'
import { runComputerUseRefreshScenario } from './computerUseRefresh'
import { runBrowserUseRefreshScenario } from './browserUseRefresh'
import { runComputerUseAgentDesktopScenario } from './computerUseAgentDesktop'
import { runConnectorProxyScenario } from './connectorProxy'
import { runContextUsageScenario } from './contextUsage'
import { runOutputTokensRecoveryScenario } from './outputTokensRecovery'
import { runBackgroundNotificationScenario } from './backgroundNotifications'
import { runPlanModeModelSwitchScenario } from './planModeModelSwitch'
import { runSystemPromptSettingsScenario } from './systemPromptSettings'
import { createMockOnlyRunners, describeRequests, MOCK_AGENT_SCENARIOS } from './scenarios'

const MOCK_MODEL = 'mock-model'
const STEP_TIMEOUT_MS = 60_000
const LEAN_SCENARIO = 'mock-lean-profile'
const MODEL_ROUTING_SCENARIO = 'mock-agent-model-routing'
const PROVIDER_ROUTING_SCENARIO = 'mock-agent-provider-routing'
const PROVIDER_MEDIA_SCENARIO = 'mock-provider-media'
const COMPUTER_USE_SCENARIO = 'mock-computer-use-hot-enable'
const BROWSER_USE_SCENARIO = 'mock-browser-use-hot-enable'
const AGENT_DESKTOP_SCENARIO = 'mock-computer-use-agent-desktop'
const CONNECTOR_PROXY_SCENARIO = 'mock-connector-proxy'
const TEAM_REVIEW_SCENARIO = 'mock-team-review'
const TEAM_RUNTIME_SCENARIO = 'mock-team-runtime-controls'
const CONTEXT_SUMMARY_SCENARIO = 'mock-context-summary'
const OUTPUT_TOKENS_SCENARIO = 'mock-output-tokens-recovery'
const BACKGROUND_NOTIFICATIONS_SCENARIO = 'mock-background-notifications'
const PLAN_MODE_MODEL_SWITCH_SCENARIO = 'mock-plan-mode-model-switch'
const SYSTEM_PROMPT_SETTINGS_SCENARIO = 'mock-system-prompt-settings'

function listArg(argv: string[], name: string) {
  const index = argv.indexOf(name)
  const value = argv[index + 1]
  if (index === -1 || !value || value.startsWith('--')) return []
  return value.split(',').map((entry) => entry.trim()).filter(Boolean)
}

async function main() {
  const argv = process.argv.slice(2)
  if (argv.includes('--list')) {
    console.log(`  ${BACKGROUND_NOTIFICATIONS_SCENARIO.padEnd(32)} Settled background agents receive one internal-update instruction while preserving transcript and SDK facts`)
    console.log(`  ${PLAN_MODE_MODEL_SWITCH_SCENARIO.padEnd(32)} ExitPlanMode switches models in-process on Keep planning and across providers on Approve`)
    console.log(`  ${SYSTEM_PROMPT_SETTINGS_SCENARIO.padEnd(32)} Settings-level append/replace reaches the real CLI system prompt and an explicit flag still wins`)
    console.log(`  ${OUTPUT_TOKENS_SCENARIO.padEnd(32)} Bounded output escalation, clean replay and continuation preserve native and explicit budgets`)
    console.log(`  ${CONTEXT_SUMMARY_SCENARIO.padEnd(32)} Resumed Qwen/DeepSeek context summary, full details and fast repeat controls without model requests`)
    console.log(`  ${CONNECTOR_PROXY_SCENARIO.padEnd(32)} Proxied connector save, persisted plugin reload and real old/new CLI tool calls`)
    console.log(`  ${LEAN_SCENARIO.padEnd(32)} Lean CLI tools, recovery, project instructions and request comparison`)
    console.log(`  ${MODEL_ROUTING_SCENARIO.padEnd(32)} Flash inheritance, saved Claude presets and explicit Agent model selection`)
    console.log(`  ${PROVIDER_ROUTING_SCENARIO.padEnd(32)} Agent pinned to another saved provider, direct and proxied, with its effort`)
    console.log(`  ${PROVIDER_MEDIA_SCENARIO.padEnd(32)} DeepSeek request size, image upload, tool pairing and cached file reuse`)
    console.log(`  ${COMPUTER_USE_SCENARIO.padEnd(32)} Existing CLI refreshes authorized Computer Use tools at the next turn`)
    console.log(`  ${BROWSER_USE_SCENARIO.padEnd(32)} Existing CLI hot-toggles Browser Use tools/skill, runs snapshot/takeover, and keeps 0 tokens when off`)
    console.log(`  ${AGENT_DESKTOP_SCENARIO.padEnd(32)} Native desktop ref actions, errors, interruption and cursor cleanup through the real CLI`)
    console.log(`  ${TEAM_REVIEW_SCENARIO.padEnd(32)} Initial team and running-team additions wait for human review before workers start`)
    console.log(`  ${TEAM_RUNTIME_SCENARIO.padEnd(32)} Main Stop, paused runtime edits and explicit Resume Team survive a real application server restart`)
    for (const scenario of MOCK_AGENT_SCENARIOS) console.log(`  ${scenario.id.padEnd(32)} ${scenario.title}`)
    return
  }

  const only = listArg(argv, '--only')
  const scenarios = only.length > 0
    ? MOCK_AGENT_SCENARIOS.filter((scenario) => only.includes(scenario.id))
    : MOCK_AGENT_SCENARIOS
  const runLean = only.length === 0 || only.includes(LEAN_SCENARIO)
  const runModelRouting = only.length === 0 || only.includes(MODEL_ROUTING_SCENARIO)
  const runProviderRouting = only.length === 0 || only.includes(PROVIDER_ROUTING_SCENARIO)
  const runProviderMedia = only.length === 0 || only.includes(PROVIDER_MEDIA_SCENARIO)
  const runComputerUse = only.length === 0 || only.includes(COMPUTER_USE_SCENARIO)
  const runBrowserUse = only.length === 0 || only.includes(BROWSER_USE_SCENARIO)
  const runAgentDesktop = only.length === 0 || only.includes(AGENT_DESKTOP_SCENARIO)
  const runConnectorProxy = only.length === 0 || only.includes(CONNECTOR_PROXY_SCENARIO)
  const runTeamReview = only.length === 0 || only.includes(TEAM_REVIEW_SCENARIO)
  const runTeamRuntime = only.length === 0 || only.includes(TEAM_RUNTIME_SCENARIO)
  const runContextSummary = only.length === 0 || only.includes(CONTEXT_SUMMARY_SCENARIO)
  const runOutputTokens = only.length === 0 || only.includes(OUTPUT_TOKENS_SCENARIO)
  const runBackgroundNotifications = only.length === 0 || only.includes(BACKGROUND_NOTIFICATIONS_SCENARIO)
  const runPlanModeModelSwitch = only.length === 0 || only.includes(PLAN_MODE_MODEL_SWITCH_SCENARIO)
  const runSystemPromptSettings = only.length === 0 || only.includes(SYSTEM_PROMPT_SETTINGS_SCENARIO)
  if (scenarios.length === 0 && !runLean && !runModelRouting && !runProviderRouting && !runProviderMedia && !runComputerUse && !runBrowserUse && !runAgentDesktop && !runConnectorProxy && !runTeamReview && !runTeamRuntime && !runContextSummary && !runOutputTokens && !runBackgroundNotifications && !runPlanModeModelSwitch && !runSystemPromptSettings) {
    throw new Error(`--only ${only.join(',')} matches no scenario. Use --list.`)
  }

  const rootDir = resolve(import.meta.dir, '../../..')
  const artifactDir = join(rootDir, 'artifacts', 'agent-e2e')
  mkdirSync(artifactDir, { recursive: true })
  if (runSystemPromptSettings) {
    await runSystemPromptSettingsScenario(rootDir, join(artifactDir, 'system-prompt-settings'))
    console.log(`[agent-e2e] PASS ${SYSTEM_PROMPT_SETTINGS_SCENARIO}`)
  }
  if (runPlanModeModelSwitch) {
    await runPlanModeModelSwitchScenario(rootDir, join(artifactDir, 'plan-mode-model-switch'))
    console.log(`[agent-e2e] PASS ${PLAN_MODE_MODEL_SWITCH_SCENARIO}`)
  }
  if (runBackgroundNotifications) {
    await runBackgroundNotificationScenario(rootDir, join(artifactDir, 'background-notifications'))
    console.log(`[agent-e2e] PASS ${BACKGROUND_NOTIFICATIONS_SCENARIO}`)
  }
  if (runOutputTokens) {
    await runOutputTokensRecoveryScenario(rootDir, join(artifactDir, 'output-tokens-recovery'))
    console.log(`[agent-e2e] PASS ${OUTPUT_TOKENS_SCENARIO}`)
  }
  if (runContextSummary) {
    await runContextUsageScenario(rootDir, join(artifactDir, 'context-summary'))
    console.log(`[agent-e2e] PASS ${CONTEXT_SUMMARY_SCENARIO}`)
  }
  if (runTeamRuntime) {
    await runTeamRuntimeControlsScenario(rootDir, join(artifactDir, 'team-runtime-controls'))
    console.log(`[agent-e2e] PASS ${TEAM_RUNTIME_SCENARIO}`)
  }
  if (runConnectorProxy) {
    await runConnectorProxyScenario(rootDir, join(artifactDir, 'connector-proxy'))
    console.log(`[agent-e2e] PASS ${CONNECTOR_PROXY_SCENARIO}`)
  }
  if (runTeamReview) {
    await runTeamReviewScenario(rootDir, join(artifactDir, 'team-review'))
    console.log(`[agent-e2e] PASS ${TEAM_REVIEW_SCENARIO}`)
  }
  if (runAgentDesktop) {
    await runComputerUseAgentDesktopScenario(rootDir, join(artifactDir, 'computer-use-agent-desktop'))
    console.log(`[agent-e2e] PASS ${AGENT_DESKTOP_SCENARIO}`)
  }
  if (runComputerUse) {
    const status = await runComputerUseRefreshScenario(rootDir, join(artifactDir, 'computer-use-refresh'))
    console.log(
      `[agent-e2e] ${status === 'passed' ? 'PASS' : 'SKIP'} ${COMPUTER_USE_SCENARIO}${status === 'skipped' ? ' (platform has no Computer Use engine)' : ''}`,
    )
  }
  if (runBrowserUse) {
    await runBrowserUseRefreshScenario(rootDir, join(artifactDir, 'browser-use-refresh'))
    console.log(`[agent-e2e] PASS ${BROWSER_USE_SCENARIO}`)
  }
  if (runProviderMedia) {
    await runProviderMediaScenario(rootDir, join(artifactDir, 'provider-media'))
    console.log(`[agent-e2e] PASS ${PROVIDER_MEDIA_SCENARIO}`)
  }
  if (runModelRouting) {
    await runAgentModelRoutingScenario(rootDir, join(artifactDir, 'model-routing'))
    console.log(`[agent-e2e] PASS ${MODEL_ROUTING_SCENARIO}`)
  }
  if (runProviderRouting) {
    await runAgentProviderRoutingScenario(rootDir, join(artifactDir, 'provider-routing'))
    console.log(`[agent-e2e] PASS ${PROVIDER_ROUTING_SCENARIO}`)
  }
  if (runLean) {
    await runLeanProfileScenario(rootDir, artifactDir)
    await runLeanNotificationProvenanceScenario(rootDir, artifactDir)
    console.log(`[agent-e2e] PASS ${LEAN_SCENARIO}`)
  }
  if (scenarios.length === 0) return

  const upstream = startMockLlmServer()
  console.log('[agent-e2e] real server + real CLI + scripted model — no provider, no credentials, no network')
  console.log(`[agent-e2e] mock upstream: ${upstream.url}`)
  console.log(`[agent-e2e] scenarios: ${scenarios.length}`)

  let results
  try {
    results = await executeAgentFlowAgainstProvider({
      rootDir,
      artifactDir,
      label: 'agent-e2e',
      seedProviders: false,
      stepTimeoutMs: STEP_TIMEOUT_MS,
      scenarios,
      envOverrides: {
        BUN_OPTIONS: searchTransportBunOptions(join(rootDir, 'scripts/quality-gate/mock-llm/searchTransport.ts')),
        MOCK_SEARCH_ORIGIN: upstream.url,
      },
      runners: { ...LIVE_SCENARIO_RUNNERS, ...createMockOnlyRunners(upstream.requests, upstream.imageRequests, upstream.searchRequests) },
      // Registered through the same endpoint the desktop "add provider" form uses,
      // so the provider → CLI env wiring is part of what this lane exercises.
      async resolveTarget({ baseUrl }) {
        const response = await fetch(`${baseUrl}/api/providers`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            presetId: 'custom',
            name: 'Mock LLM',
            apiKey: 'mock-api-key',
            baseUrl: upstream.url,
            apiFormat: 'anthropic',
            models: { main: MOCK_MODEL, haiku: MOCK_MODEL, sonnet: MOCK_MODEL, opus: MOCK_MODEL },
          }),
        })
        if (!response.ok) throw new Error(`registering the mock provider failed: ${response.status} ${await response.text()}`)
        const body = await response.json() as { provider?: { id?: string }; id?: string }
        const providerId = body.provider?.id ?? body.id
        if (!providerId) throw new Error(`provider create returned no id: ${JSON.stringify(body)}`)
        return {
          providerId,
          providerName: 'Mock LLM',
          modelId: MOCK_MODEL,
          host: upstream.url,
          source: 'scripts/quality-gate/mock-llm',
        }
      },
    })
  } finally {
    writeFileSync(join(artifactDir, 'upstream-requests.json'), `${JSON.stringify(describeRequests(upstream.requests), null, 2)}\n`)
    await upstream.stop()
  }

  for (const result of results) {
    const suffix = result.detail ? ` — ${result.detail}` : ''
    console.log(`[agent-e2e] ${result.status === 'passed' ? 'PASS' : 'FAIL'} ${result.id} (${result.durationMs}ms)${suffix}`)
  }
  writeFileSync(join(artifactDir, 'results.json'), `${JSON.stringify(results, null, 2)}\n`)

  const failed = results.filter((result) => result.status === 'failed')
  console.log(`[agent-e2e] summary: passed=${results.length - failed.length} failed=${failed.length} upstream_requests=${upstream.requests.length} artifacts=${artifactDir}`)
  if (failed.length > 0) process.exitCode = 1
}

main().catch((error) => {
  console.error(error instanceof Error ? error.stack ?? error.message : error)
  process.exitCode = 1
})
