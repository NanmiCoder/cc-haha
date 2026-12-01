import path from 'node:path'

export type SidecarMode = 'server' | 'cli' | 'adapters'

const EXPLICIT_MODES = new Set<SidecarMode>(['server', 'cli', 'adapters'])
const DESKTOP_CLI_NAMES = new Set(['cc-haha', 'cc-haha.exe', 'claude-haha', 'claude-haha.exe'])
const STANDALONE_SERVER_NAMES = new Set(['cc-haha-server', 'cc-haha-server.exe'])
const SERVER_CLI_SUBCOMMANDS = new Set(['start', 'status', 'token', 'pair', 'help', '--help', '-h'])

export function resolveSidecarInvocation(
  rawArgs: string[],
  execPath: string = process.execPath,
  envAppRoot: string | null = process.env.CLAUDE_APP_ROOT ?? null,
): {
  mode: SidecarMode | null
  restArgs: string[]
  defaultAppRoot: string | null
} {
  const execName = path.basename(execPath).toLowerCase()

  if (STANDALONE_SERVER_NAMES.has(execName)) {
    const restArgs = rawArgs[0] === 'server' ? rawArgs : ['server', ...rawArgs]
    return {
      mode: 'cli',
      restArgs,
      defaultAppRoot: envAppRoot ?? path.dirname(execPath),
    }
  }

  if (
    DESKTOP_CLI_NAMES.has(execName) &&
    rawArgs[0] === 'server' &&
    (!rawArgs[1] || SERVER_CLI_SUBCOMMANDS.has(rawArgs[1]))
  ) {
    return {
      mode: 'cli',
      restArgs: rawArgs,
      defaultAppRoot: envAppRoot ?? path.dirname(execPath),
    }
  }

  const explicitMode = rawArgs[0]
  if (explicitMode && EXPLICIT_MODES.has(explicitMode as SidecarMode)) {
    return {
      mode: explicitMode as SidecarMode,
      restArgs: rawArgs.slice(1),
      defaultAppRoot: envAppRoot,
    }
  }

  if (DESKTOP_CLI_NAMES.has(execName)) {
    return {
      mode: 'cli',
      restArgs: rawArgs,
      defaultAppRoot: envAppRoot ?? path.dirname(execPath),
    }
  }

  return {
    mode: null,
    restArgs: rawArgs,
    defaultAppRoot: envAppRoot,
  }
}

export function parseLauncherArgs(
  rawArgs: string[],
  defaultAppRoot: string | null = process.env.CLAUDE_APP_ROOT ?? null,
): { appRoot: string; args: string[] } {
  const nextArgs: string[] = []
  let appRoot: string | null = defaultAppRoot

  for (let index = 0; index < rawArgs.length; index++) {
    const arg = rawArgs[index]
    if (arg === '--app-root') {
      appRoot = rawArgs[index + 1] ?? null
      index += 1
      continue
    }
    nextArgs.push(arg!)
  }

  if (!appRoot) {
    throw new Error('Missing --app-root for claude-sidecar')
  }

  return { appRoot, args: nextArgs }
}
