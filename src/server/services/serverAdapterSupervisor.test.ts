import { afterEach, describe, expect, test } from 'bun:test'
import { EventEmitter } from 'node:events'
import type { ChildProcess } from 'node:child_process'
import { startManagedAdapters, stopManagedAdapters } from './serverAdapterSupervisor.js'

function createFakeChild() {
  const proc = new EventEmitter() as ChildProcess & {
    exitCode: number | null
    signalCode: NodeJS.Signals | null
    killed: boolean
  }
  proc.exitCode = null
  proc.signalCode = null
  proc.killed = false
  Object.assign(proc, {
    stdout: new EventEmitter(),
    stderr: new EventEmitter(),
    kill: () => {
      proc.killed = true
      proc.signalCode = 'SIGTERM'
      proc.emit('exit', null, 'SIGTERM')
      return true
    },
  })
  return proc
}

describe('serverAdapterSupervisor crash auto-restart', () => {
  afterEach(async () => {
    await stopManagedAdapters()
  })

  test('restarts crashed configured adapters with exponential backoff up to the configured cap', async () => {
    const spawned: Array<{ args: string[]; child: ReturnType<typeof createFakeChild> }> = []
    startManagedAdapters({
      serverPort: 3456,
      localAccessToken: 'tok-test',
      adapterNames: ['feishu'],
      maxConsecutiveCrashes: 2,
      restartBackoffBaseMs: 15,
      restartBackoffMaxMs: 40,
      spawnFn: ((_cmd: string, args: readonly string[]) => {
        const child = createFakeChild()
        spawned.push({ args: [...args], child })
        return child
      }) as unknown as typeof import('node:child_process').spawn,
    })

    expect(spawned).toHaveLength(1)

    // Crash #1 -> schedules restart #1 (15ms)
    spawned[0]!.child.exitCode = 1
    spawned[0]!.child.emit('exit', 1, null)
    await new Promise((r) => setTimeout(r, 35))
    expect(spawned).toHaveLength(2)

    // Crash #2 -> schedules restart #2 (30ms)
    spawned[1]!.child.exitCode = 1
    spawned[1]!.child.emit('exit', 1, null)
    await new Promise((r) => setTimeout(r, 55))
    expect(spawned).toHaveLength(3)

    // Crash #3 exceeds maxConsecutiveCrashes (2) -> halts auto-restart
    spawned[2]!.child.exitCode = 1
    spawned[2]!.child.emit('exit', 1, null)
    await new Promise((r) => setTimeout(r, 60))
    expect(spawned).toHaveLength(3)
  })

  test('does not restart an adapter that exits cleanly with code 0 (unconfigured)', async () => {
    const spawned: Array<ReturnType<typeof createFakeChild>> = []
    startManagedAdapters({
      serverPort: 3456,
      localAccessToken: 'tok-test',
      adapterNames: ['telegram'],
      maxConsecutiveCrashes: 3,
      restartBackoffBaseMs: 10,
      spawnFn: (() => {
        const child = createFakeChild()
        spawned.push(child)
        return child
      }) as unknown as typeof import('node:child_process').spawn,
    })

    expect(spawned).toHaveLength(1)
    spawned[0]!.exitCode = 0
    spawned[0]!.emit('exit', 0, null)
    await new Promise((r) => setTimeout(r, 40))
    expect(spawned).toHaveLength(1)
  })
})
