import { describe, expect, it } from 'vitest'

import { parseLauncherArgs, resolveSidecarInvocation } from './launcherRouting'

describe('resolveSidecarInvocation', () => {
  it('keeps explicit sidecar modes unchanged', () => {
    expect(
      resolveSidecarInvocation(
        ['server', '--host', '127.0.0.1'],
        '/tmp/claude-sidecar',
        null,
      ),
    ).toEqual({
      mode: 'server',
      restArgs: ['--host', '127.0.0.1'],
      defaultAppRoot: null,
    })
  })

  it('defaults cc-haha and claude-haha invocations to cli mode', () => {
    for (const execPath of [
      '/Users/demo/.local/bin/cc-haha',
      '/Users/demo/.local/bin/claude-haha',
    ]) {
      expect(
        resolveSidecarInvocation(
          ['plugin', 'install', 'demo'],
          execPath,
          null,
        ),
      ).toEqual({
        mode: 'cli',
        restArgs: ['plugin', 'install', 'demo'],
        defaultAppRoot: '/Users/demo/.local/bin',
      })
    }
  })

  it('routes cc-haha and claude-haha server subcommands to cli mode instead of bare electron sidecar server mode', () => {
    for (const execPath of [
      '/Users/demo/.local/bin/cc-haha',
      '/Users/demo/.local/bin/claude-haha',
    ]) {
      expect(
        resolveSidecarInvocation(
          ['server', 'start', '--host', '0.0.0.0', '--port', '3456'],
          execPath,
          null,
        ),
      ).toEqual({
        mode: 'cli',
        restArgs: ['server', 'start', '--host', '0.0.0.0', '--port', '3456'],
        defaultAppRoot: '/Users/demo/.local/bin',
      })
    }
  })

  it('routes cc-haha-server standalone binary invocations to cli server subcommands', () => {
    expect(
      resolveSidecarInvocation(
        ['start', '--port', '3456'],
        '/usr/local/bin/cc-haha-server',
        null,
      ),
    ).toEqual({
      mode: 'cli',
      restArgs: ['server', 'start', '--port', '3456'],
      defaultAppRoot: '/usr/local/bin',
    })
  })
})

describe('parseLauncherArgs', () => {
  it('falls back to the provided default app root', () => {
    expect(
      parseLauncherArgs(['plugin', 'install', 'demo'], '/Users/demo/.local/bin'),
    ).toEqual({
      appRoot: '/Users/demo/.local/bin',
      args: ['plugin', 'install', 'demo'],
    })
  })

  it('lets explicit app root override the default', () => {
    expect(
      parseLauncherArgs(
        ['--app-root', '/tmp/app', 'plugin', 'install', 'demo'],
        '/Users/demo/.local/bin',
      ),
    ).toEqual({
      appRoot: '/tmp/app',
      args: ['plugin', 'install', 'demo'],
    })
  })
})
