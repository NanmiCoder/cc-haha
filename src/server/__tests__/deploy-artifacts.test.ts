import { describe, expect, test } from 'bun:test'
import { execFileSync } from 'node:child_process'
import * as fs from 'node:fs'
import * as path from 'node:path'

const REPO_ROOT = path.resolve(import.meta.dir, '../../..')
const DEPLOY_DIR = path.join(REPO_ROOT, 'deploy/server')

function readDeployFile(name: string): string {
  return fs.readFileSync(path.join(DEPLOY_DIR, name), 'utf8')
}

describe('deploy/server artifacts regression guards', () => {
  test('Dockerfile runtime stage copies all Bun preload, path-alias, and runtime files', () => {
    const dockerfile = readDeployFile('Dockerfile')
    const runtimeStart = dockerfile.indexOf('AS runtime')
    expect(runtimeStart).toBeGreaterThan(0)
    const runtimeSection = dockerfile.slice(runtimeStart)

    for (const required of [
      '/app/package.json',
      '/app/bun.lock',
      '/app/bunfig.toml',
      '/app/preload.ts',
      '/app/tsconfig.json',
      '/app/node_modules',
      '/app/bin',
      '/app/src',
      '/app/stubs',
      '/app/adapters',
      '/app/desktop/dist',
    ]) {
      expect(runtimeSection).toContain(required)
    }

    // Do not require external BuildKit frontend image pull for simple chmod
    expect(dockerfile).not.toContain('# syntax=docker/dockerfile:1')

    // Avoid removed Debian 13 (trixie) pre-t64 packages in INSTALL_CHROMIUM
    expect(runtimeSection).not.toMatch(/\blibasound2\b/)
    expect(runtimeSection).not.toMatch(/\blibatk-bridge2\.0-0\b/)

    // Supports China mirror acceleration during image build
    expect(dockerfile).toContain('ARG CN_MIRROR=0')
    expect(dockerfile).toContain('https://mirrors.aliyun.com')
    expect(dockerfile).toContain('https://registry.npmmirror.com')
    expect(dockerfile).toContain('https://npmmirror.com/mirrors/node')

    // Both CLI shims exist and guard against inaccessible $PWD / CALLER_DIR as root
    expect(runtimeSection).toContain('/usr/local/bin/claude-haha')
    expect(runtimeSection).toContain('/usr/local/bin/cc-haha-server')
    expect(runtimeSection).toContain('gosu cchaha test -x "$PWD"')
    expect(runtimeSection).toContain('unset CALLER_DIR')

    // Loopback healthcheck bypasses container HTTP_PROXY
    expect(runtimeSection).toContain("curl --noproxy '*' -fsS http://127.0.0.1:3456/health")
  })

  test('docker-compose.yml wires China mirror build args and required defaults', () => {
    const compose = readDeployFile('docker-compose.yml')
    expect(compose).toContain('BUN_IMAGE: ${BUN_IMAGE:-oven/bun:1.4.3-debian}')
    expect(compose).toContain('CN_MIRROR: ${CN_MIRROR:-0}')
    expect(compose).toContain('APT_MIRROR: ${APT_MIRROR:-}')
    expect(compose).toContain('NPM_REGISTRY: ${NPM_REGISTRY:-}')
    expect(compose).toContain('NODE_MIRROR: ${NODE_MIRROR:-}')
  })

  test('install.sh passes bash -n and avoids real-world cloud VPS regressions', () => {
    const installPath = path.join(DEPLOY_DIR, 'install.sh')
    const entrypointPath = path.join(DEPLOY_DIR, 'entrypoint.sh')
    execFileSync('bash', ['-n', installPath], { stdio: 'pipe' })
    execFileSync('bash', ['-n', entrypointPath], { stdio: 'pipe' })

    const script = readDeployFile('install.sh')

    // Never prompt interactively on modified /etc/ssh/sshd_config during apt-get
    expect(script).toContain('DEBIAN_FRONTEND=noninteractive')
    expect(script).toContain('UCF_FORCE_CONFOLD=1')
    expect(script).toContain('--force-confold')
    // Only install openssh-client when ssh is actually missing
    expect(script).not.toContain('apt-get install -y --no-install-recommends ca-certificates openssh-client')

    // Avoid removed Ubuntu 24.04 / Debian 13 pre-t64 packages in --with-browser
    expect(script).not.toMatch(/\blibasound2\b/)
    expect(script).not.toMatch(/\blibatk-bridge2\.0-0\b/)

    // Never delete the pre-chowned empty INSTALL_DIR before cloning as non-root cchaha
    expect(script).not.toContain('rmdir "$INSTALL_DIR"')
    expect(script).toContain('--single-branch --no-tags')

    // --cn downloads Bun from npmmirror before falling back to bun.sh
    expect(script).toContain('install_bun_from_npmmirror')
    expect(script).toContain('https://registry.npmmirror.com/@oven/${pkg}/-/${pkg}-${BUN_VERSION}.tgz')

    // Root shims guard against EACCES when invoked from /root (mode 0700)
    expect(script).toContain('test -x "\\$PWD"')
    expect(script).toContain('unset CALLER_DIR')

    // Loopback health check bypasses shell http_proxy
    expect(script).toContain('curl --noproxy \'*\' -fsS "http://127.0.0.1:${PORT}/health"')
  })
})
