import { afterEach, describe, expect, spyOn, test } from 'bun:test'
import type { ChildProcess } from 'child_process'
import { EventEmitter } from 'events'
import { readFile } from 'fs/promises'
import { PassThrough } from 'stream'
import type { AppState } from '../state/AppState.js'
import { getDefaultAppState } from '../state/AppStateStore.js'
import { killShellTasksForAgent, killTask } from '../tasks/LocalShellTask/killShellTasks.js'
import { spawnShellTask } from '../tasks/LocalShellTask/LocalShellTask.js'
import { stopTask } from '../tasks/stopTask.js'
import { asAgentId } from '../types/ids.js'
import { getCleanupTimeoutMs, runCleanupFunctions } from './cleanupRegistry.js'
import { drainSdkEvents } from './sdkEventQueue.js'
import {
  killDetachedProcessGroup,
  killShellProcessTree,
  WINDOWS_SHELL_TREE_KILL_TIMEOUT_MS,
  wrapSpawn,
} from './ShellCommand.js'
import { _resetTaskOutputDirForTest, cleanupTaskOutput, initTaskOutput } from './task/diskOutput.js'
import { TaskOutput } from './task/TaskOutput.js'

describe('shell output file', () => {
  const taskId = `shell-output-${process.pid}`

  async function start(maxBytes = 256) {
    await initTaskOutput(taskId)
    const stdout = new PassThrough()
    const stderr = new PassThrough()
    const child = new EventEmitter() as ChildProcess
    child.stdout = stdout
    child.stderr = stderr
    const output = new TaskOutput(taskId, null, true)
    const cmd = wrapSpawn(child, new AbortController().signal, 5_000, output, false, maxBytes)
    return { cmd, child, stdout, stderr, output }
  }

  afterEach(async () => {
    await cleanupTaskOutput(taskId)
    _resetTaskOutputDirForTest()
  })

  test('shares one byte cap across stdout, stderr and backgrounding, without waiting for a poll', async () => {
    const { cmd, stdout, stderr, output } = await start()
    try {
      stdout.write('前'.repeat(50))
      expect(cmd.background(taskId)).toBe(true)
      stderr.write('错'.repeat(45))
      expect(cmd.status).toBe('killed')
      stdout.write('late'.repeat(1000))
      const result = await cmd.result
      expect(result).toMatchObject({ code: 137, interrupted: true, backgroundTaskId: taskId })
      expect(result.stderr).toContain('output')
      const bytes = await readFile(output.path)
      expect(bytes.length).toBeLessThanOrEqual(256)
      expect(bytes.toString()).toMatch(/^前{50}错+\n\[output truncated:[^\n]+\]\n$/)
    } finally {
      await cmd.kill()
      cmd.cleanup()
    }
  })

  test('keeps the foreground exit status and reports truncation without killing the command', async () => {
    const { cmd, child, stdout, stderr } = await start()
    try {
      stdout.end(Buffer.alloc(1024, 65))
      stderr.end('dropped')
      expect(cmd.status).toBe('running')
      child.emit('exit', 0, null)
      const result = await cmd.result
      expect(result.code).toBe(0)
      expect(result.stderr).toContain('truncated')
      expect(result.stdout).not.toContain('dropped')
      expect(Buffer.byteLength(result.stdout)).toBe(256)
    } finally {
      cmd.cleanup()
    }
  })

  test('flushes both streams including data delivered after exit before reading the result', async () => {
    const { cmd, child, stdout, stderr } = await start()
    try {
      stdout.end('普通输出')
      child.emit('exit', 0, null)
      setImmediate(() => stderr.end('末尾'))
      expect(await cmd.result).toMatchObject({ code: 0, stdout: '普通输出末尾', stderr: '' })
    } finally {
      cmd.cleanup()
    }
  })

  test('settles if a descendant holds the pipes open and stops accepting writes after exit', async () => {
    const { cmd, child, stdout, stderr, output } = await start()
    try {
      cmd.background(taskId)
      stdout.write('before')
      child.emit('exit', 0, null)
      expect((await cmd.result).stdout).toBe('before')
      expect(stdout.destroyed).toBe(true)
      expect(stderr.destroyed).toBe(true)
      expect(await readFile(output.path, 'utf8')).toBe('before')
    } finally {
      cmd.cleanup()
    }
  }, 2_000)

  test('kill followed immediately by cleanup keeps accepted data and disconnects the writer', async () => {
    const { cmd, stdout, stderr, output } = await start()
    cmd.background(taskId)
    stderr.write('last line')
    const killed = cmd.kill()
    stdout.write('too late')
    cmd.cleanup()
    await killed
    expect((await cmd.result).code).toBe(137)
    expect(stdout.destroyed).toBe(true)
    expect(stderr.destroyed).toBe(true)
    expect(await readFile(output.path, 'utf8')).toBe('last line')
  })
})

describe('killDetachedProcessGroup', () => {
  const originalKill = process.kill

  afterEach(() => {
    process.kill = originalKill
  })

  test('targets the process group for POSIX detached shell commands', () => {
    if (process.platform === 'win32') {
      expect(killDetachedProcessGroup(1234)).toBe(false)
      return
    }

    const calls: Array<{ pid: number, signal: NodeJS.Signals | number | undefined }> = []
    process.kill = ((pid: number, signal?: NodeJS.Signals | number) => {
      calls.push({ pid, signal })
      return true
    }) as typeof process.kill

    expect(killDetachedProcessGroup(1234)).toBe(true)
    expect(calls).toEqual([{ pid: -1234, signal: 'SIGKILL' }])
  })

  test('treats a missing process group as an already-clean fallback case', () => {
    if (process.platform === 'win32') {
      expect(killDetachedProcessGroup(1234)).toBe(false)
      return
    }

    process.kill = (() => {
      throw Object.assign(new Error('missing'), { code: 'ESRCH' })
    }) as typeof process.kill

    expect(killDetachedProcessGroup(1234)).toBe(false)
  })
})

describe('ShellCommand Windows process-tree kill', () => {
  const originalPlatformDescriptor = Object.getOwnPropertyDescriptor(process, 'platform')
  const originalSystemRoot = process.env.SystemRoot
  let spawnSpy: ReturnType<typeof spyOn> | undefined

  function setPlatform(platform: NodeJS.Platform): void {
    Object.defineProperty(process, 'platform', {
      value: platform,
      configurable: true,
    })
  }

  function createFakeChild(pid: number): ChildProcess & { killCalls: number } {
    const emitter = new EventEmitter() as ChildProcess & { killCalls: number }
    Object.defineProperty(emitter, 'pid', { value: pid, configurable: true })
    emitter.exitCode = null
    emitter.signalCode = null
    emitter.stdout = null
    emitter.stderr = null
    emitter.killCalls = 0
    emitter.kill = (() => {
      emitter.killCalls++
      return true
    }) as ChildProcess['kill']
    return emitter
  }

  afterEach(() => {
    spawnSpy?.mockRestore()
    spawnSpy = undefined
    if (originalPlatformDescriptor) {
      Object.defineProperty(process, 'platform', originalPlatformDescriptor)
    }
    if (originalSystemRoot === undefined) {
      delete process.env.SystemRoot
    } else {
      process.env.SystemRoot = originalSystemRoot
    }
    drainSdkEvents()
    _resetTaskOutputDirForTest()
  })

  test('uses direct System32 taskkill.exe without cmd.exe when killing on win32', async () => {
    setPlatform('win32')
    process.env.SystemRoot = 'C:\\Windows'

    const calls: Array<{ cmd: string[]; options: Record<string, unknown> }> = []
    spawnSpy = spyOn(Bun, 'spawn').mockImplementation(((cmd: string[], options: Record<string, unknown>) => {
      calls.push({ cmd, options })
      return { exited: Promise.resolve(0), kill() {} } as unknown as ReturnType<typeof Bun.spawn>
    }) as unknown as typeof Bun.spawn)

    const child = createFakeChild(999999)
    const controller = new AbortController()
    const shellCmd = wrapSpawn(child, controller.signal, 5_000, new TaskOutput('win32-kill-ok', null, false))
    shellCmd.kill()
    const result = await shellCmd.result
    await Bun.sleep(10)

    expect(result.code).toBe(137)
    expect(result.interrupted).toBe(true)
    expect(calls).toEqual([{
      cmd: ['C:\\Windows\\System32\\taskkill.exe', '/PID', '999999', '/T', '/F'],
      options: { stdin: 'ignore', stdout: 'ignore', stderr: 'ignore', windowsHide: true },
    }])
    expect(child.killCalls).toBe(0)
    shellCmd.cleanup()
  })

  test('falls back to childProcess.kill() when taskkill fails on win32, even after immediate cleanup()', async () => {
    setPlatform('win32')
    process.env.SystemRoot = 'C:\\Windows'

    let resolveTaskkill!: (code: number) => void
    spawnSpy = spyOn(Bun, 'spawn').mockImplementation((() => {
      return {
        exited: new Promise<number>(resolve => {
          resolveTaskkill = resolve
        }),
        kill() {},
      } as unknown as ReturnType<typeof Bun.spawn>
    }) as unknown as typeof Bun.spawn)

    const child = createFakeChild(999998)
    const controller = new AbortController()
    const shellCmd = wrapSpawn(child, controller.signal, 5_000, new TaskOutput('win32-kill-fallback', null, false))
    shellCmd.kill()
    // Calling cleanup() immediately nulls #childProcess; async fallback must not crash.
    shellCmd.cleanup()
    expect(typeof resolveTaskkill).toBe('function')
    resolveTaskkill(128)
    await Bun.sleep(10)

    expect(child.killCalls).toBe(1)
  })

  test('skips taskkill for already-exited win32 processes, swallows fallback errors, and preserves POSIX tree kill', async () => {
    let winTreeCalls = 0
    const exitedChild = createFakeChild(1001)
    exitedChild.exitCode = 0
    await killShellProcessTree(exitedChild, {
      platform: 'win32',
      killWindowsTree: async () => {
        winTreeCalls++
        return true
      },
    })
    expect(winTreeCalls).toBe(0)
    expect(exitedChild.killCalls).toBe(0)

    const throwingChild = createFakeChild(1002)
    throwingChild.kill = (() => {
      throwingChild.killCalls++
      throw Object.assign(new Error('ESRCH'), { code: 'ESRCH' })
    }) as ChildProcess['kill']
    await expect(
      killShellProcessTree(throwingChild, {
        platform: 'win32',
        killWindowsTree: async () => {
          throw new Error('taskkill failed')
        },
      }),
    ).resolves.toBeUndefined()
    expect(throwingChild.killCalls).toBe(1)

    const posixCalls: string[] = []
    const posixChild = createFakeChild(2003)
    await killShellProcessTree(posixChild, {
      platform: 'darwin',
      killPosixProcessGroup: pid => {
        posixCalls.push(`group:${pid}`)
        return true
      },
      killPosixTree: (pid, signal) => {
        posixCalls.push(`tree:${pid}:${signal}`)
      },
      killWindowsTree: async () => {
        posixCalls.push('windows')
        return true
      },
    })
    expect(posixCalls).toEqual(['group:2003', 'tree:2003:SIGKILL'])
  })

  test('deduplicates concurrent win32 kills, checks signalCode, and awaits taskkill + fallback in stopTask', async () => {
    setPlatform('win32')
    process.env.SystemRoot = 'C:\\Windows'

    let resolveTaskkill: ((code: number) => void) | undefined
    let spawnCount = 0
    spawnSpy = spyOn(Bun, 'spawn').mockImplementation((() => {
      spawnCount++
      return {
        exited: new Promise<number>(resolve => {
          resolveTaskkill = resolve
        }),
        kill() {},
      } as unknown as ReturnType<typeof Bun.spawn>
    }) as unknown as typeof Bun.spawn)

    const signaledChild = createFakeChild(999996)
    signaledChild.signalCode = 'SIGTERM'
    await killShellProcessTree(signaledChild, { platform: 'win32' })
    expect(spawnCount).toBe(0)
    expect(signaledChild.killCalls).toBe(0)

    const child = createFakeChild(999997)
    const controller = new AbortController()
    const taskOutput = new TaskOutput('win32-stop-await', null, false)
    const shellCmd = wrapSpawn(child, controller.signal, 5_000, taskOutput)

    let appState: AppState = {
      ...getDefaultAppState(),
      tasks: {
        'win32-stop-await': {
          id: 'win32-stop-await',
          type: 'local_bash',
          status: 'running',
          command: 'sleep 30',
          description: 'long-lived bash',
          toolUseId: 'tool-win32-stop',
          startTime: Date.now(),
          outputFile: taskOutput.path,
          outputOffset: 0,
          notified: false,
          completionStatusSentInAttachment: false,
          shellCommand: shellCmd,
          lastReportedTotalLines: 0,
          isBackgrounded: true,
        } as unknown as AppState['tasks'][string],
      },
    }

    let stopResolved = false
    const stopPromise = stopTask('win32-stop-await', {
      getAppState: () => appState,
      setAppState: updater => {
        appState = updater(appState)
      },
    }).then(result => {
      stopResolved = true
      return result
    })

    try {
      // Repeated kill() calls must deduplicate instead of spawning extra taskkill.exe runs.
      void shellCmd.kill()
      await Bun.sleep(20)

      expect(spawnCount).toBe(1)
      expect(stopResolved).toBe(false)
      expect(child.killCalls).toBe(0)

      resolveTaskkill?.(128)
      const stopResult = await stopPromise

      expect(stopResult).toEqual({
        taskId: 'win32-stop-await',
        taskType: 'local_bash',
        command: 'sleep 30',
      })
      expect(child.killCalls).toBe(1)
      expect(appState.tasks['win32-stop-await']?.status).toBe('killed')
    } finally {
      resolveTaskkill?.(128)
    }
  })

  test('keeps shutdown cleanup registered and deduplicates concurrent killTask calls while win32 taskkill is in flight', async () => {
    setPlatform('win32')
    process.env.SystemRoot = 'C:\\Windows'

    let resolveTaskkill: ((code: number) => void) | undefined
    let spawnCount = 0
    spawnSpy = spyOn(Bun, 'spawn').mockImplementation((() => {
      spawnCount++
      return {
        exited: new Promise<number>(resolve => {
          resolveTaskkill = resolve
        }),
        kill() {},
      } as unknown as ReturnType<typeof Bun.spawn>
    }) as unknown as typeof Bun.spawn)

    const child = createFakeChild(999995)
    const controller = new AbortController()
    const taskOutput = new TaskOutput('win32-cleanup-inflight', null, false)
    const shellCmd = wrapSpawn(child, controller.signal, 5_000, taskOutput)

    let appState = getDefaultAppState()
    const agentId = asAgentId('subagent-cleanup-race')
    const handle = await spawnShellTask(
      {
        command: 'sleep 30',
        description: 'agent-owned bg bash',
        shellCommand: shellCmd,
        agentId,
      },
      {
        abortController: controller,
        getAppState: () => appState,
        setAppState: updater => {
          appState = updater(appState)
        },
      } as never,
    )

    try {
      expect(WINDOWS_SHELL_TREE_KILL_TIMEOUT_MS).toBeLessThan(4_500)
      expect(getCleanupTimeoutMs()).toBeGreaterThanOrEqual(4_500)

      // Subagent exit triggers fire-and-forget killShellTasksForAgent(), racing gracefulShutdown.
      killShellTasksForAgent(
        agentId,
        () => appState,
        updater => {
          appState = updater(appState)
        },
      )

      let cleanupResolved = false
      let secondKillResolved = false
      const cleanupPromise = runCleanupFunctions().then(() => {
        cleanupResolved = true
      })
      const secondKillPromise = killTask(handle.taskId, updater => {
        appState = updater(appState)
      }).then(() => {
        secondKillResolved = true
      })

      await Bun.sleep(20)
      expect(spawnCount).toBe(1)
      expect(cleanupResolved).toBe(false)
      expect(secondKillResolved).toBe(false)
      expect(child.killCalls).toBe(0)

      resolveTaskkill?.(128)
      await Promise.all([cleanupPromise, secondKillPromise])

      expect(cleanupResolved).toBe(true)
      expect(secondKillResolved).toBe(true)
      expect(child.killCalls).toBe(1)
    } finally {
      resolveTaskkill?.(128)
      handle.cleanup()
    }
  })

  test('unregisters cleanup hook and restores cleanup timeout when spawnShellTask exits normally', async () => {
    const child = createFakeChild(999992)
    const controller = new AbortController()
    const taskOutput = new TaskOutput('normal-exit-cleanup', null, false)
    const shellCmd = wrapSpawn(child, controller.signal, 5_000, taskOutput)

    let appState = getDefaultAppState()
    const handle = await spawnShellTask(
      {
        command: 'echo ok',
        description: 'short bg bash',
        shellCommand: shellCmd,
      },
      {
        abortController: controller,
        getAppState: () => appState,
        setAppState: updater => {
          appState = updater(appState)
        },
      } as never,
    )

    try {
      expect(getCleanupTimeoutMs()).toBe(4_500)
      child.exitCode = 0
      child.emit('exit', 0, null)
      await shellCmd.result
      await Bun.sleep(20)

      expect(appState.tasks[handle.taskId]?.status).toBe('completed')
      expect(getCleanupTimeoutMs()).toBe(2_000)
    } finally {
      handle.cleanup()
    }
  })

  test('delays shellCommand.result until win32 taskkill settles and preserves SIGKILL/SIGTERM codes on mid-kill child exit', async () => {
    setPlatform('win32')
    process.env.SystemRoot = 'C:\\Windows'

    let resolveKillTaskkill!: (code: number) => void
    spawnSpy = spyOn(Bun, 'spawn').mockImplementation((() => {
      return {
        exited: new Promise<number>(resolve => {
          resolveKillTaskkill = resolve
        }),
        kill() {},
      } as unknown as ReturnType<typeof Bun.spawn>
    }) as unknown as typeof Bun.spawn)

    // Case 1: explicit kill() (code 137) with child emitting 'exit' mid-taskkill
    const child1 = createFakeChild(999994)
    const controller1 = new AbortController()
    const cmd1 = wrapSpawn(child1, controller1.signal, 5_000, new TaskOutput('win32-result-kill', null, false))

    let result1Resolved = false
    const result1Promise = cmd1.result.then(res => {
      result1Resolved = true
      return res
    })

    const kill1Promise = cmd1.kill()
    // Child exits with code 1 while taskkill is still walking descendants.
    child1.exitCode = 1
    child1.emit('exit', 1, null)
    await Bun.sleep(20)

    expect(result1Resolved).toBe(false)

    resolveKillTaskkill(0)
    await kill1Promise
    const res1 = await result1Promise
    expect(res1.code).toBe(137)
    expect(res1.interrupted).toBe(true)
    cmd1.cleanup()

    // Case 2: foreground timeout (code 143) with child still alive and taskkill failing -> fallback runs before result resolves
    let resolveTimeoutTaskkill!: (code: number) => void
    spawnSpy.mockImplementation((() => {
      return {
        exited: new Promise<number>(resolve => {
          resolveTimeoutTaskkill = resolve
        }),
        kill() {},
      } as unknown as ReturnType<typeof Bun.spawn>
    }) as unknown as typeof Bun.spawn)

    const child2 = createFakeChild(999993)
    const controller2 = new AbortController()
    const cmd2 = wrapSpawn(child2, controller2.signal, 25, new TaskOutput('win32-result-timeout', null, false))

    let result2Resolved = false
    const result2Promise = cmd2.result.then(res => {
      result2Resolved = true
      return res
    })

    await Bun.sleep(60)
    expect(typeof resolveTimeoutTaskkill).toBe('function')
    expect(result2Resolved).toBe(false)
    expect(child2.killCalls).toBe(0)

    resolveTimeoutTaskkill(128)
    const res2 = await result2Promise
    expect(res2.code).toBe(143)
    expect(child2.killCalls).toBe(1)
    cmd2.cleanup()
  })
})
