import { afterEach, describe, expect, test } from 'bun:test'
import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import {
  __resetAgentDesktopPreviewForTests,
  __setAgentDesktopPreviewDepsForTests,
  configureAgentDesktopPreview,
  stopAgentDesktopPreview,
  subscribeAgentDesktopPreviewEvents,
  updateAgentDesktopPreviewTarget,
  type AgentDesktopPreviewEvent,
} from './agentDesktopPreview.js'

class FakePreviewWorker extends EventEmitter {
  readonly stdin = new PassThrough()
  readonly stdout = new PassThrough()
  readonly writes: string[] = []
  killed = false

  constructor() {
    super()
    this.stdin.on('data', (chunk) => {
      this.writes.push(chunk.toString('utf8'))
    })
  }

  kill(): boolean {
    this.killed = true
    this.emit('exit', 0, null)
    return true
  }
}

describe('agentDesktopPreview (Windows WGC preview worker client)', () => {
  afterEach(() => {
    __resetAgentDesktopPreviewForTests()
  })

  test('is a clean no-op off win32', async () => {
    let spawned = 0
    __setAgentDesktopPreviewDepsForTests({
      platform: 'darwin',
      resolveBinary: async () => '/fake/agent-desktop',
      spawnWorker: () => {
        spawned++
        return new FakePreviewWorker() as unknown as ReturnType<NonNullable<Parameters<typeof __setAgentDesktopPreviewDepsForTests>[0]['spawnWorker']>>
      },
    })

    const started = await configureAgentDesktopPreview(true, { app: 'Notepad' })
    expect(started).toBe(false)
    expect(spawned).toBe(0)
  })

  test('spawns with sanitized env, streams preview_frame events, retargets over stdin, and stops cleanly', async () => {
    const workers: Array<{ proc: FakePreviewWorker; bin: string; env: NodeJS.ProcessEnv }> = []
    const origInherited = process.env.AGENT_DESKTOP_SECRET_LEAK
    process.env.AGENT_DESKTOP_SECRET_LEAK = 'should-not-leak'

    __setAgentDesktopPreviewDepsForTests({
      platform: 'win32',
      resolveBinary: async () => 'C:\\bin\\agent-desktop.exe',
      getStateRoot: () => 'C:\\Users\\dev\\.claude\\.runtime\\agent-desktop-private',
      registerCleanup: () => () => {},
      killGraceMs: 25,
      spawnWorker: (bin, env) => {
        const proc = new FakePreviewWorker()
        workers.push({ proc, bin, env })
        return proc as unknown as ReturnType<NonNullable<Parameters<typeof __setAgentDesktopPreviewDepsForTests>[0]['spawnWorker']>>
      },
    })

    const events: AgentDesktopPreviewEvent[] = []
    const unsub = subscribeAgentDesktopPreviewEvents((evt) => events.push(evt))

    try {
      const ok = await configureAgentDesktopPreview(true, { app: 'Notepad', windowId: 'w-101' })
      expect(ok).toBe(true)
      expect(workers).toHaveLength(1)
      expect(workers[0]!.bin).toBe('C:\\bin\\agent-desktop.exe')
      expect(workers[0]!.env.AGENT_DESKTOP_INTERNAL_PREVIEW_STREAM).toBe('1')
      expect(workers[0]!.env.AGENT_DESKTOP_HOME).toBe('C:\\Users\\dev\\.claude\\.runtime\\agent-desktop-private')
      expect(workers[0]!.env.AGENT_DESKTOP_SECRET_LEAK).toBeUndefined()

      const firstMsg = JSON.parse(workers[0]!.proc.writes.join('').trim())
      expect(firstMsg).toEqual({
        type: 'target',
        window_id: 'w-101',
        app: 'Notepad',
      })

      // Retarget reuses the same running worker process (zero respawn).
      updateAgentDesktopPreviewTarget({ app: 'Calculator', windowId: 'w-202' })
      expect(workers).toHaveLength(1)
      const lines = workers[0]!.proc.writes.join('').trim().split('\n').map((l) => JSON.parse(l))
      expect(lines[1]).toEqual({
        type: 'target',
        window_id: 'w-202',
        app: 'Calculator',
      })

      // NDJSON stdout frames emit cleanly with windowId, appName, and cursor.
      workers[0]!.proc.stdout.write(
        `${JSON.stringify({ event: 'preview_ready' })}\n`
        + `${JSON.stringify({
          event: 'preview_frame',
          data: '/9j/WINFRAME',
          mimeType: 'image/jpeg',
          width: 640,
          height: 360,
          sequence: 1,
          windowId: 'w-202',
          appName: 'Calculator',
          title: 'Calculator',
          cursor: { x: 0.25, y: 0.75 },
        })}\n`,
      )
      expect(events).toEqual([
        {
          event: 'preview_frame',
          data: '/9j/WINFRAME',
          mimeType: 'image/jpeg',
          width: 640,
          height: 360,
          sequence: 1,
          windowId: 'w-202',
          appName: 'Calculator',
          title: 'Calculator',
          cursor: { x: 0.25, y: 0.75 },
        },
      ])

      // Stopping sends {"type":"stop"} and terminates lingering process after grace timeout.
      stopAgentDesktopPreview()
      const allMsgs = workers[0]!.proc.writes.join('').trim().split('\n').map((l) => JSON.parse(l))
      expect(allMsgs.at(-1)).toEqual({ type: 'stop' })
      await new Promise((resolve) => setTimeout(resolve, 60))
      expect(workers[0]!.proc.killed).toBe(true)
    } finally {
      unsub()
      if (origInherited === undefined) delete process.env.AGENT_DESKTOP_SECRET_LEAK
      else process.env.AGENT_DESKTOP_SECRET_LEAK = origInherited
    }
  })
})
