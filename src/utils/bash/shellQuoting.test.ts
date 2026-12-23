import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { spawn } from 'child_process'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { getClaudeTempDir } from '../permissions/filesystem.js'
import { exec, getShellConfig } from '../Shell.js'
import { _resetTaskOutputDirForTest } from '../task/diskOutput.js'
import { tryFindGitBashPath } from '../windowsPaths.js'
import { rearrangePipeCommand } from './bashPipeCommand.js'
import { quoteShellCommand } from './shellQuoting.js'

const IS_WINDOWS = process.platform === 'win32'

async function runEvalWithOpenStdinPipe(
  evalArg: string,
  timeoutMs = 1_500,
): Promise<{ timedOut: boolean; code: number | null; stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn('/bin/bash', ['-c', `eval ${evalArg}`], {
      // Deliberately leave stdin as an open pipe that is never written to or closed.
      stdio: ['pipe', 'pipe', 'pipe'],
    })

    let stdout = ''
    let stderr = ''
    let settled = false
    let timedOut = false

    child.stdout.setEncoding('utf8')
    child.stderr.setEncoding('utf8')
    child.stdout.on('data', chunk => {
      stdout += chunk
    })
    child.stderr.on('data', chunk => {
      stderr += chunk
    })

    const timer = setTimeout(() => {
      if (settled) return
      timedOut = true
      child.kill('SIGKILL')
    }, timeoutMs)

    child.once('error', error => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      reject(error)
    })

    child.once('exit', code => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      try {
        child.stdin.destroy()
      } catch {
        // Ignore cleanup errors
      }
      resolve({ timedOut, code, stdout, stderr })
    })
  })
}

describe('quoteShellCommand', () => {
  test('redirects eval stdin directly for regular and compound commands', () => {
    for (const command of [
      'cat && echo OPENED',
      'cat || echo FALLBACK',
      'cat ; echo AFTER',
    ]) {
      const quoted = quoteShellCommand(command, true)
      expect(quoted.endsWith(' < /dev/null')).toBe(true)
      expect(quoted).not.toContain('\\< /dev/null')
    }
  })

  test('omits stdin redirect when disabled or for heredocs, and keeps it for multiline strings', () => {
    expect(quoteShellCommand('cat && echo OPENED', false)).not.toContain('/dev/null')

    const heredoc = "cat <<'EOF'\nhello world\nEOF"
    expect(quoteShellCommand(heredoc, true)).not.toContain('/dev/null')

    const multiline = 'echo "line1\nline2"'
    expect(quoteShellCommand(multiline, true).endsWith(' < /dev/null')).toBe(true)
  })

  test.skipIf(IS_WINDOWS)(
    'prevents first clause of compound commands from hanging on an unclosed stdin pipe',
    async () => {
      const andResult = await runEvalWithOpenStdinPipe(
        quoteShellCommand('cat && echo OPENED', true),
      )
      expect(andResult.timedOut).toBe(false)
      expect(andResult.code).toBe(0)
      expect(andResult.stdout).toBe('OPENED\n')

      const orResult = await runEvalWithOpenStdinPipe(
        quoteShellCommand('cat || echo FALLBACK', true),
      )
      expect(orResult.timedOut).toBe(false)
      expect(orResult.code).toBe(0)
      expect(orResult.stdout).toBe('')

      const seqResult = await runEvalWithOpenStdinPipe(
        quoteShellCommand('cat ; echo AFTER', true),
      )
      expect(seqResult.timedOut).toBe(false)
      expect(seqResult.code).toBe(0)
      expect(seqResult.stdout).toBe('AFTER\n')
    },
  )

  test.skipIf(IS_WINDOWS)(
    'preserves pipe and heredoc stdin semantics under eval with an open stdin pipe',
    async () => {
      const directPipe = await runEvalWithOpenStdinPipe(
        quoteShellCommand('echo hi | wc -c', true),
      )
      expect(directPipe.timedOut).toBe(false)
      expect(directPipe.code).toBe(0)
      expect(directPipe.stdout.trim()).toBe('3')

      const rearrangedPipe = await runEvalWithOpenStdinPipe(
        rearrangePipeCommand('echo hi | wc -c'),
      )
      expect(rearrangedPipe.timedOut).toBe(false)
      expect(rearrangedPipe.code).toBe(0)
      expect(rearrangedPipe.stdout.trim()).toBe('3')

      const heredoc = await runEvalWithOpenStdinPipe(
        quoteShellCommand("cat <<'EOF'\nhello heredoc\nEOF", true),
      )
      expect(heredoc.timedOut).toBe(false)
      expect(heredoc.code).toBe(0)
      expect(heredoc.stdout).toBe('hello heredoc\n')
    },
  )
})

describe('Shell.exec stdin handling', () => {
  let tempRoot = ''
  const savedEnv: Record<string, string | undefined> = {}
  const envKeys = [
    'HOME',
    'CLAUDE_CONFIG_DIR',
    'CLAUDE_CODE_TMPDIR',
    'CLAUDE_CODE_SHELL',
    'CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC',
  ] as const

  beforeEach(async () => {
    tempRoot = await mkdtemp(join(tmpdir(), 'shell-exec-stdin-test-'))
    for (const key of envKeys) {
      savedEnv[key] = process.env[key]
    }
    process.env.HOME = tempRoot
    process.env.CLAUDE_CONFIG_DIR = join(tempRoot, '.claude')
    process.env.CLAUDE_CODE_TMPDIR = join(tempRoot, 'tmp')
    process.env.CLAUDE_CODE_SHELL = '/bin/bash'
    process.env.CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC = '1'
    getShellConfig.cache.clear?.()
    _resetTaskOutputDirForTest()
  })

  afterEach(async () => {
    for (const key of envKeys) {
      if (savedEnv[key] === undefined) {
        delete process.env[key]
      } else {
        process.env[key] = savedEnv[key]
      }
    }
    getShellConfig.cache.clear?.()
    _resetTaskOutputDirForTest()
    if (tempRoot) {
      await rm(tempRoot, { recursive: true, force: true })
    }
  })

  test('Shell.exec keeps both task log handles out of descendant processes', async () => {
    getClaudeTempDir.cache.clear?.()
    try {
      const bash = IS_WINDOWS ? tryFindGitBashPath() : '/bin/bash'
      if (bash) process.env.CLAUDE_CODE_SHELL = bash
      const shells = IS_WINDOWS ? (['powershell', 'bash'] as const) : (['bash'] as const)
      for (const shell of shells) {
        if (shell === 'bash' && !bash) continue
        const cmd = await exec(
          `bun -e 'const fs = require("fs"); for (const fd of [1, 2]) fs.writeSync(fd, fs.fstatSync(fd).isFile() ? "file" : "pipe")'`,
          new AbortController().signal,
          shell,
          { timeout: 5_000, preventCwdChanges: true },
        )
        try {
          cmd.background(cmd.taskOutput.taskId)
          expect(await cmd.result).toMatchObject({ code: 0, stdout: 'pipepipe', stderr: '' })
        } finally {
          cmd.cleanup()
        }
      }
    } finally {
      getClaudeTempDir.cache.clear?.()
    }
  }, 15_000)

  test.skipIf(IS_WINDOWS)(
    'does not hang on stdin-reading compound commands even when eval skips < /dev/null',
    async () => {
      const controller = new AbortController()
      // Second clause has `< /dev/null`, so `hasStdinRedirect` returns true and
      // `quoteShellCommand` omits `< /dev/null` on `eval`. Only `stdio[0] = 'ignore'`
      // prevents the first `cat` from deadlocking on an unclosed parent stdin pipe.
      const cmd = await exec(
        'cat && cat < /dev/null && echo OPENED',
        controller.signal,
        'bash',
        { timeout: 2_000, preventCwdChanges: true },
      )
      try {
        const result = await cmd.result
        expect(result.code).toBe(0)
        expect(result.stdout.trim()).toBe('OPENED')
      } finally {
        cmd.cleanup()
      }
    },
    10_000,
  )

  test.skipIf(IS_WINDOWS)(
    'does not hang in pipe mode (onStdout) and preserves pipes and heredocs',
    async () => {
      const controller = new AbortController()
      let streamed = ''
      const pipeModeCmd = await exec(
        'cat && cat < /dev/null && echo PIPE_OK',
        controller.signal,
        'bash',
        {
          timeout: 2_000,
          preventCwdChanges: true,
          onStdout: chunk => {
            streamed += chunk
          },
        },
      )
      try {
        const result = await pipeModeCmd.result
        expect(result.code).toBe(0)
        expect(streamed.trim()).toBe('PIPE_OK')
      } finally {
        pipeModeCmd.cleanup()
      }

      const heredocCmd = await exec(
        "cat <<'EOF'\nalpha\nbeta\nEOF",
        controller.signal,
        'bash',
        { timeout: 2_000, preventCwdChanges: true },
      )
      try {
        const result = await heredocCmd.result
        expect(result.code).toBe(0)
        expect(result.stdout).toBe('alpha\nbeta\n')
      } finally {
        heredocCmd.cleanup()
      }

      const pipelineCmd = await exec(
        "printf 'a\\nb\\n' | wc -l",
        controller.signal,
        'bash',
        { timeout: 2_000, preventCwdChanges: true },
      )
      try {
        const result = await pipelineCmd.result
        expect(result.code).toBe(0)
        expect(result.stdout.trim()).toBe('2')
      } finally {
        pipelineCmd.cleanup()
      }
    },
    10_000,
  )
})
