import assert from 'node:assert/strict'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { createQualityGateSandbox } from '../sandbox'
import { startMockLlmServer } from './server'
import type { MockReply, MockRequest } from './scriptedModel'

const MODEL = 'mock-model'
const STEP_TIMEOUT_MS = 60_000
const DEFAULT_PROMPT_MARKER = 'You are an interactive agent that helps users with software engineering tasks'

/** A settings-level system prompt must reach upstream exactly like the CLI flag it mirrors. */
type SystemPromptCase = {
  id: string
  setting: { mode: 'off' | 'append' | 'replace'; text: string }
  extraArgs?: string[]
  /** Marker the upstream request must carry, if any. */
  expects: string | null
  /** Markers the upstream request must never carry. */
  rejects: string[]
  keepsDefaultPrompt: boolean
}

const cases: SystemPromptCase[] = [
  {
    id: 'append',
    setting: { mode: 'append', text: 'SYSTEM_PROMPT_SETTING_APPEND_4c1f' },
    expects: 'SYSTEM_PROMPT_SETTING_APPEND_4c1f',
    rejects: [],
    keepsDefaultPrompt: true,
  },
  {
    id: 'replace',
    setting: { mode: 'replace', text: 'SYSTEM_PROMPT_SETTING_REPLACE_4c1f' },
    expects: 'SYSTEM_PROMPT_SETTING_REPLACE_4c1f',
    rejects: [DEFAULT_PROMPT_MARKER],
    keepsDefaultPrompt: false,
  },
  {
    id: 'off',
    setting: { mode: 'off', text: 'SYSTEM_PROMPT_SETTING_OFF_4c1f' },
    expects: null,
    rejects: ['SYSTEM_PROMPT_SETTING_OFF_4c1f'],
    keepsDefaultPrompt: true,
  },
  {
    id: 'flag-wins',
    setting: { mode: 'replace', text: 'SYSTEM_PROMPT_SETTING_REPLACE_4c1f' },
    extraArgs: ['--system-prompt', 'SYSTEM_PROMPT_FLAG_WINS_4c1f'],
    expects: 'SYSTEM_PROMPT_FLAG_WINS_4c1f',
    rejects: ['SYSTEM_PROMPT_SETTING_REPLACE_4c1f'],
    keepsDefaultPrompt: false,
  },
]

const textReply = (text: string): MockReply => ({
  kind: 'message', content: [{ type: 'text', text }], stopReason: 'end_turn',
})

function systemText(request: MockRequest | undefined): string {
  if (!request) return ''
  if (typeof request.system === 'string') return request.system
  return (request.system ?? []).map(block => block.text ?? '').join('\n')
}

export async function runSystemPromptSettingsScenario(rootDir: string, artifactDir: string) {
  mkdirSync(artifactDir, { recursive: true })
  const sandbox = createQualityGateSandbox({ label: 'system-prompt-settings', seedProviders: false })
  const workDir = join(sandbox.home, 'project')
  mkdirSync(workDir, { recursive: true })
  const upstream = startMockLlmServer((request: MockRequest): MockReply =>
    textReply(request.tools?.length ? 'SYSTEM_PROMPT_SCENARIO_DONE' : 'SYSTEM_PROMPT_SCENARIO_DONE'))

  const observed: Array<{ id: string; expects: string | null; keepsDefaultPrompt: boolean; systemLength: number }> = []
  try {
    for (const testCase of cases) {
      writeFileSync(
        join(sandbox.configDir, 'settings.json'),
        JSON.stringify({ customSystemPrompt: testCase.setting }),
      )
      const before = upstream.requests.length
      const child = Bun.spawn([
        process.execPath, '--no-env-file', '--preload', join(rootDir, 'preload.ts'),
        join(rootDir, 'src/entrypoints/cli.tsx'),
        '--print', '--model', MODEL, '--permission-mode', 'bypassPermissions',
        ...(testCase.extraArgs ?? []),
        'SYSTEM_PROMPT_SCENARIO: reply with the completion marker.',
      ], {
        cwd: workDir, stdin: 'ignore', stdout: 'pipe', stderr: 'pipe',
        env: {
          ...sandbox.env, CALLER_DIR: workDir, CC_HAHA_SKIP_DOTENV: '1',
          ANTHROPIC_BASE_URL: upstream.url, ANTHROPIC_API_KEY: 'mock-api-key',
          CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1', DISABLE_AUTOUPDATER: '1', CI: '1',
        },
      })
      const timer = setTimeout(() => child.kill(), STEP_TIMEOUT_MS)
      try {
        const [code, stdout, stderr] = await Promise.all([
          child.exited, new Response(child.stdout).text(), new Response(child.stderr).text(),
        ])
        writeFileSync(join(artifactDir, `system-prompt-${testCase.id}.log`), `${stdout}\n${stderr}`)
        assert.equal(code, 0, `${testCase.id} CLI failed: ${stderr}\n${stdout}`)
      } finally {
        clearTimeout(timer)
      }

      const turnRequests = upstream.requests.slice(before)
      // The main loop request is the one that declares tools; auxiliary calls
      // (count tokens, quota probes) carry no system prompt of their own.
      const request = turnRequests.find(entry =>
        systemText(entry.body).length > 0 && (entry.body.tools?.length ?? 0) > 0)
      assert.ok(request, `${testCase.id} reached no main-loop upstream request`)
      const system = systemText(request.body)
      writeFileSync(join(artifactDir, `system-prompt-${testCase.id}.system.txt`), system)
      assert.ok(system.length > 0, `${testCase.id} sent an empty system prompt`)
      if (testCase.expects) {
        assert.ok(system.includes(testCase.expects), `${testCase.id} did not reach the system prompt`)
      }
      for (const rejected of testCase.rejects) {
        assert.ok(!system.includes(rejected), `${testCase.id} leaked ${rejected} into the system prompt`)
      }
      assert.equal(
        system.includes(DEFAULT_PROMPT_MARKER),
        testCase.keepsDefaultPrompt,
        `${testCase.id} kept the default prompt: ${testCase.keepsDefaultPrompt}`,
      )
      observed.push({
        id: testCase.id,
        expects: testCase.expects,
        keepsDefaultPrompt: testCase.keepsDefaultPrompt,
        systemLength: system.length,
      })
    }

    assert.deepEqual(sandbox.detectUserStateMutations(), [], 'the scenario mutated real user state')
  } finally {
    await upstream.stop()
  }

  writeFileSync(
    join(artifactDir, 'system-prompt-observed.json'),
    JSON.stringify(observed, null, 2),
  )
}
