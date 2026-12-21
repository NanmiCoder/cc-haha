#!/usr/bin/env bun

type Check = {
  title: string
  command: string[]
  cwd?: string
}

const rootDir = process.cwd()
const checks: Check[] = [
  {
    title: 'WeChat delivery journal and media preference schema upgrades preserve old fixtures',
    command: ['bun', 'test', './adapters/wechat/__tests__/delivery-store.test.ts', './adapters/wechat/__tests__/media-preferences.test.ts'],
  },
  {
    title: 'Project auxiliary directories and legacy session snapshots',
    command: ['bun', 'test', './src/server/services/sessionService.additionalDirectories.test.ts'],
  },
  {
    title: 'Idle power preferences migrate disabled and preserve the last action record',
    command: ['bun', 'run', 'test', '--', '--run', 'electron/services/idlePowerPersistence.test.ts'],
    cwd: 'desktop',
  },
  {
    title: 'Desktop native appearance caches preserve old fixtures and both ground preferences',
    command: ['bun', 'run', 'test', '--', '--run', 'electron/services/nativeAppearance.test.ts'],
    cwd: 'desktop',
  },
  {
    title: 'Session archive metadata migration and transcript-preserving restart recovery',
    command: ['bun', 'test', './src/server/__tests__/session-archive.test.ts', './src/utils/cleanup.sessionArchive.test.ts'],
  },
  {
    title: 'Issue router shared SQLite schema migration and consistent backup recovery',
    command: ['bun', '--no-env-file', 'test', './scripts/issue-router/persistence.test.ts'],
  },
  {
    title: 'Desktop scheduled tasks preserve legacy definitions and replay scheduled provenance',
    command: ['bun', 'test', './src/server/services/scheduledTaskRuntime.test.ts', './src/server/services/sessionService.scheduledTask.test.ts'],
  },
  {
    title: 'Desktop WebSearch settings migrate old fixtures for the DeepSeek backend',
    command: ['bun', 'run', 'test', '--', '--run', 'src/stores/settingsStoreWebSearch.test.ts'],
    cwd: 'desktop',
  },
  {
    title: 'Desktop terminal font settings upgrade shell-only fixtures without rewriting user settings',
    command: ['bun', 'run', 'test', '--', '--run', 'src/stores/settingsStore.test.ts', '-t', 'desktop terminal'],
    cwd: 'desktop',
  },
  {
    title: 'WebSearch legacy settings remain compatible with the DeepSeek backend',
    command: ['bun', 'test', './src/tools/WebSearchTool/deepseekSearch.test.ts'],
  },
  {
    title: 'Data directory relocation metadata and legacy attachment aliases',
    command: ['bun', 'test', './src/utils/storageMigrationMetadata.test.ts', './src/utils/storageRelocations.test.ts'],
  },
  {
    title: 'Desktop data migration journal recovery and credential namespace copy',
    command: ['bun', 'run', 'test', '--', '--run', 'electron/services/dataMigration.test.ts', 'electron/services/migrationCredentials.test.ts'],
    cwd: 'desktop',
  },
  {
    title: 'Agent Teams plan sidecar compatibility and approval recovery',
    command: ['bun', 'test', './src/utils/swarm/teamPlanStore.test.ts', './src/server/services/teamPlanService.test.ts'],
  },
  {
    title: 'Agent Teams incarnation runtime gate migration, original backups and forward fields',
    command: ['bun', 'test', './src/utils/swarm/teamRuntimeControlStore.test.ts'],
  },
  {
    title: 'Agent Teams legacy mailbox migration to unread inbox plus history',
    command: ['bun', 'test', './src/utils/teammateMailbox.test.ts', '--test-name-pattern', 'legacy inbox files'],
  },
  {
    title: 'Agent Teams workbench snapshot archive v1 to compact v2 migration and first-open compaction',
    command: [
      'bun',
      'test',
      './src/server/__tests__/teams.test.ts',
      '--test-name-pattern',
      'splits a legacy archive entry|migrates a frozen v1 workbench archive fixture|compacts an already-bloated legacy v1 workbench archive',
    ],
  },
  {
    title: 'Agent Teams members recorded before deferred instructions rehydrate as already instructed',
    command: ['bun', 'test', './src/server/services/teamPlanRuntime.supervisor.test.ts', '--test-name-pattern', 'written before deferred instructions'],
  },
  {
    title: 'Agent Teams teammate resume from agent metadata written before the teammate fields',
    command: ['bun', 'test', './src/utils/swarm/inProcessRunner.resume.test.ts', '--test-name-pattern', 'metadata written before'],
  },
  {
    title: 'SubAgent runs from agent metadata written before launch effort was recorded report no effort',
    command: ['bun', 'test', './src/server/services/subagentRunService.test.ts', '--test-name-pattern', 'metadata written before effort was recorded'],
  },
  {
    title: 'Session collaboration state migration and recovery',
    command: ['bun', 'test', './src/server/services/sessionCollaborationService.test.ts', './src/server/services/sessionCollaborationService.delegation.test.ts', '--test-name-pattern', 'migrat|recover'],
  },
  {
    title: 'Connector installation state, custom registry, and trust store migrations',
    command: [
      'bun',
      'test',
      './src/server/services/connectorsPersistence.test.ts',
      './src/services/connectors/customRegistry.test.ts',
      './src/services/connectors/trustStore.test.ts',
    ],
  },
  {
    title: 'Mobile push registration encryption and schema migration',
    command: ['bun', 'test', './src/server/services/mobilePushService.test.ts', '--test-name-pattern', 'migration|extensions|encrypted'],
  },
  {
    title: 'Public browser device store migration',
    command: ['bun', 'test', './src/server/publicAccess.test.ts', '--test-name-pattern', 'old store migration'],
  },
  {
    title: 'Private remote access settings migrate from legacy tunnels to Cloudflare',
    command: ['bun', 'run', 'test', '--', '--run', 'electron/services/publicAccess.test.ts', '-t', 'migrat'],
    cwd: 'desktop',
  },
  {
    title: 'Desktop remote server profiles migrate plaintext tokens to encrypted storage and preserve extensions',
    command: ['bun', 'run', 'test', '--', '--run', 'electron/services/serverProfiles.test.ts'],
    cwd: 'desktop',
  },
  {
    title: 'Local index schema compatibility after protocol rollback',
    command: [
      'bun', 'test', './src/server/services/localIndex/database.test.ts',
      '--test-name-pattern', 'frozen v[45]',
    ],
  },
  {
    title: 'Local index v8 to v9 migration adds activity_usage_records without losing rows',
    command: [
      'bun', 'test', './src/server/services/localIndex/database.test.ts',
      '--test-name-pattern', 'frozen v8',
    ],
  },
  {
    title: 'Trace projection resource-window schema migrations',
    command: ['bun', 'test', './src/server/services/localIndex/traceIndex.test.ts'],
  },
  {
    title: 'Server persistent JSON migrations',
    command: ['bun', 'test', './src/server/__tests__/persistence-upgrade.test.ts'],
  },
  {
    title: 'Desktop UI preference migrations',
    command: [
      'bun',
      'test',
      './src/server/__tests__/desktop-ui-preferences.test.ts',
      '--test-name-pattern',
      'normalizes old schema files',
    ],
  },
  {
    title: 'Voice input preferences saved before AI correction and the personal vocabulary file',
    command: [
      'bun',
      'test',
      './src/server/__tests__/desktop-ui-preferences.test.ts',
      './src/server/services/voice/vocabulary/store.test.ts',
      '--test-name-pattern',
      'voiceInput|voice vocabulary file',
    ],
  },
  {
    title: 'Desktop localStorage migrations',
    command: ['bun', 'run', 'test', '--', '--run', 'src/lib/persistenceMigrations.test.ts'],
    cwd: 'desktop',
  },
  {
    title: 'ProjectConfig legacy TTFT metrics preserve compatibility without skewing averages',
    command: [
      'bun',
      'test',
      './src/services/api/claudeStreamAccounting.review.test.ts',
      '--test-name-pattern',
      'legacy project config|clears any prior session lastTtftMs',
    ],
  },
]

async function runCheck(check: Check): Promise<number> {
  const cwd = check.cwd ? `${rootDir}/${check.cwd}` : rootDir
  console.log(`\n[persistence-upgrade] ${check.title}`)
  console.log(`$ ${check.command.join(' ')}`)
  const proc = Bun.spawn(check.command, {
    cwd,
    stdout: 'inherit',
    stderr: 'inherit',
  })
  return proc.exited
}

let failures = 0
for (const check of checks) {
  const code = await runCheck(check)
  if (code !== 0) {
    failures += 1
  }
}

if (failures > 0) {
  console.error(`\n[persistence-upgrade] failed checks: ${failures}`)
  process.exit(1)
}

console.log('\n[persistence-upgrade] all checks passed')
