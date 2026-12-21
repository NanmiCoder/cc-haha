// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest'
import { EventEmitter } from 'node:events'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { PassThrough } from 'node:stream'
import { type spawn } from 'node:child_process'
import {
  CloudflareTunnelError,
  cloudflareProcessEnvironment,
  publishedGatewayOrigin,
  readPublishedRoutes,
  resolveBundledCloudflared,
  startCloudflareTunnel,
  type CloudflareTunnel,
  type CloudflareTunnelDependencies,
  type CloudflareTunnelOptions,
} from './cloudflareTunnel'

class FakeChild extends EventEmitter {
  stdout = new PassThrough()
  stderr = new PassThrough()
  pid: number | undefined = 12345
  kill = vi.fn((_signal?: NodeJS.Signals) => {
    queueMicrotask(() => this.emit('exit', 0, null))
    return true
  })
}

const directories: string[] = []
const children: FakeChild[] = []
const tunnels: CloudflareTunnel[] = []
const controllers: AbortController[] = []

afterEach(async () => {
  controllers.splice(0).forEach(controller => controller.abort())
  children.splice(0).forEach(child => child.emit('exit', 0, null))
  await Promise.allSettled(tunnels.splice(0).map(tunnel => tunnel.stop()))
  directories.splice(0).forEach(directory => rmSync(directory, { recursive: true, force: true }))
})

function fixture(dependencies: Partial<CloudflareTunnelDependencies> = {}) {
  const directory = mkdtempSync(path.join(os.tmpdir(), 'cloudflare-runtime-test-'))
  directories.push(directory)
  const binaryPath = path.join(directory, 'cloudflared')
  writeFileSync(binaryPath, 'fake binary never executed', { mode: 0o700 })
  const child = new FakeChild()
  children.push(child)
  const spawnFn = vi.fn(() => child)
  const controller = new AbortController()
  controllers.push(controller)
  const start = (options: Partial<CloudflareTunnelOptions> = {}) => {
    const pending = startCloudflareTunnel({ mode: 'quick', localPort: 17463, signal: controller.signal, ...options }, {
      binaryPath,
      temporaryDirectory: directory,
      spawn: spawnFn as unknown as typeof spawn,
      env: { PATH: '/fixture/bin' },
      timeoutMs: 1_000,
      stopTimeoutMs: 10,
      ...dependencies,
    })
    void pending.then(tunnel => { tunnels.push(tunnel) }, () => {})
    return pending
  }
  const spawned = async () => {
    const deadline = Date.now() + 5_000
    while (!spawnFn.mock.calls.length && Date.now() < deadline) {
      await new Promise(resolve => setTimeout(resolve, 1))
    }
    expect(spawnFn).toHaveBeenCalledTimes(1)
  }
  return { directory, binaryPath, child, spawnFn, controller, start, spawned }
}

describe('bundled Cloudflare connector', () => {
  it('resolves the same target-specific packaged binary on every supported platform', () => {
    expect(resolveBundledCloudflared('/desktop', 'darwin', 'arm64')).toBe('/desktop/src-tauri/binaries/cloudflared-aarch64-apple-darwin')
    expect(resolveBundledCloudflared('/desktop', 'linux', 'x64')).toBe('/desktop/src-tauri/binaries/cloudflared-x86_64-unknown-linux-gnu')
    expect(resolveBundledCloudflared('/desktop', 'win32', 'x64')).toBe('/desktop/src-tauri/binaries/cloudflared-x86_64-pc-windows-msvc.exe')
    expect(resolveBundledCloudflared('/Resources/app.asar', 'darwin', 'x64')).toBe('/Resources/app.asar.unpacked/src-tauri/binaries/cloudflared-x86_64-apple-darwin')
  })

  it('does not inherit another tunnel, token, proxy, or user home', () => {
    const original = {
      HOME: '/real-user', USERPROFILE: '/real-user', PATH: '/fixture/bin',
      TUNNEL_TOKEN: 'saved-token', TUNNEL_ORIGIN_CERT: '/real-user/cert.pem',
      TUNNEL_URL: 'http://wrong-service', TUNNEL_LOGFILE: '/real-user/tunnel.log',
      HTTP_PROXY: 'http://wrong-proxy', https_proxy: 'http://wrong-proxy',
      ALL_PROXY: 'socks5://wrong-proxy', no_proxy: '*',
    }
    const env = cloudflareProcessEnvironment(original, '/owned-private-directory', 'new-token')
    expect(env).toEqual({ HOME: '/owned-private-directory', USERPROFILE: '/owned-private-directory', XDG_CONFIG_HOME: '/owned-private-directory', PATH: '/fixture/bin', NO_AUTOUPDATE: 'true', TUNNEL_TOKEN: 'new-token' })
    expect(original.TUNNEL_TOKEN).toBe('saved-token')
    expect(cloudflareProcessEnvironment(original, '/owned-private-directory').TUNNEL_TOKEN).toBeUndefined()
  })

  it('fails clearly when the bundled binary is missing instead of downloading during connection', async () => {
    await expect(startCloudflareTunnel({ mode: 'quick', localPort: 17463 }, { binaryPath: '/fixture/does-not-exist' })).rejects.toMatchObject({ code: 'runtime' })
  })
})

describe('Quick Tunnel readiness', () => {
  it('records the registration timeout and a bounded, redacted tail of fragmented connector output', async () => {
    const events: Array<Record<string, unknown>> = []
    const token = 'fake-diagnostic-tunnel-token-1234567890'
    const proxyUrl = 'http://fixture-user:fixture-password@127.0.0.1:7890'
    const f = fixture({ timeoutMs: 35, startProxyTransport: async () => ({
      edgeAddresses: ['127.0.0.1:12345'], quickServiceUrl: 'http://127.0.0.1:12346/private', stop: async () => {},
    }) })
    const pending = f.start({ mode: 'named', token, proxyUrl, onDiagnostic: event => events.push(event as unknown as Record<string, unknown>) })
    await f.spawned()
    f.child.stderr.write('ERR dial tcp: lookup region1.v2.argotunnel.com: no such host token=fake-diagnostic-')
    f.child.stderr.write('tunnel-token-1234567890 proxy=http://fixture-user:fixture-password@127.0.0.1:7890\n')
    await expect(pending).rejects.toMatchObject({ code: 'proxy', message: 'Cloudflare connection timed out' })
    expect(events).toContainEqual(expect.objectContaining({ stage: 'tunnel_registration', outcome: 'failed', reason: 'startup_timeout', durationMs: expect.any(Number) }))
    expect(JSON.stringify(events)).toContain('no such host')
    for (const secret of [token, 'fixture-user', 'fixture-password']) expect(JSON.stringify(events)).not.toContain(secret)
  })

  it('blames a proxy TLS sniffing/rewrite only when the bridge proved CONNECT succeeded', async () => {
    const startProxyTransport = async (_url: string, opts: { onDiagnostic?: (event: Record<string, unknown>) => void }) => {
      // The bridge reports a successful upstream CONNECT; only the edge TLS hop fails.
      opts.onDiagnostic?.({ stage: 'proxy_connect', outcome: 'succeeded', details: { targetHost: 'region1.v2.argotunnel.com', targetPort: 7844 } })
      return { edgeAddresses: ['127.0.0.1:18301'], quickServiceUrl: 'http://127.0.0.1:18302/private', stop: async () => {} }
    }
    const f = fixture({ timeoutMs: 35, startProxyTransport: startProxyTransport as never })
    const pending = f.start({ proxyUrl: 'http://127.0.0.1:7890' })
    await f.spawned()
    f.child.stderr.write('ERR Unable to establish connection with Cloudflare edge error="TLS handshake with edge error: EOF" connIndex=0 event=0 ip=127.0.0.1\n')
    await expect(pending).rejects.toMatchObject({
      code: 'proxy_tls',
      message: 'Cloudflare edge TLS handshake failed through the proxy (a proxy that sniffs TLS and rewrites the target breaks this hop)',
    })
  })

  it('keeps a plain proxy code when CONNECT itself never succeeded, even with identical edge logs', async () => {
    const startProxyTransport = async (_url: string, opts: { onDiagnostic?: (event: Record<string, unknown>) => void }) => {
      // Upstream CONNECT was rejected: cloudflared sees the loopback socket torn down
      // and emits the same "TLS handshake with edge" line as a real edge failure.
      opts.onDiagnostic?.({ stage: 'proxy_connect', outcome: 'failed', reason: 'http_connect_rejected', details: { targetHost: 'region1.v2.argotunnel.com', targetPort: 7844 } })
      return { edgeAddresses: ['127.0.0.1:18301'], quickServiceUrl: 'http://127.0.0.1:18302/private', stop: async () => {} }
    }
    const f = fixture({ timeoutMs: 35, startProxyTransport: startProxyTransport as never })
    const pending = f.start({ proxyUrl: 'http://127.0.0.1:7890' })
    await f.spawned()
    f.child.stderr.write('ERR Unable to establish connection with Cloudflare edge error="TLS handshake with edge error: EOF" connIndex=0 event=0 ip=127.0.0.1\n')
    await expect(pending).rejects.toMatchObject({ code: 'proxy' })
  })

  it('ignores a quick-service CONNECT on 443 and a later failed hop when the edge CONNECT was proven', async () => {
    const startProxyTransport = async (_url: string, opts: { onDiagnostic?: (event: Record<string, unknown>) => void }) => {
      // The edge hop is proven first; the quick-service hop and a retried edge
      // attempt both fail afterwards and must not revoke that proof.
      opts.onDiagnostic?.({ stage: 'proxy_connect', outcome: 'succeeded', details: { targetHost: 'region1.v2.argotunnel.com', targetPort: 7844 } })
      opts.onDiagnostic?.({ stage: 'proxy_connect', outcome: 'failed', reason: 'http_connect_rejected', details: { targetHost: 'api.trycloudflare.com', targetPort: 443 } })
      opts.onDiagnostic?.({ stage: 'proxy_connect', outcome: 'failed', reason: 'connect_timeout', details: { targetHost: 'region2.v2.argotunnel.com', targetPort: 7844 } })
      return { edgeAddresses: ['127.0.0.1:18301'], quickServiceUrl: 'http://127.0.0.1:18302/private', stop: async () => {} }
    }
    const f = fixture({ timeoutMs: 35, startProxyTransport: startProxyTransport as never })
    const pending = f.start({ proxyUrl: 'http://127.0.0.1:7890' })
    await f.spawned()
    f.child.stderr.write('ERR Unable to establish connection with Cloudflare edge error="TLS handshake with edge error: EOF" connIndex=0 event=0 ip=127.0.0.1\n')
    await expect(pending).rejects.toMatchObject({ code: 'proxy_tls' })
  })

  it('does not blame an edge TLS line that was already logged before the edge CONNECT was proven', async () => {
    let report: ((event: Record<string, unknown>) => void) | undefined
    const startProxyTransport = async (_url: string, opts: { onDiagnostic?: (event: Record<string, unknown>) => void }) => {
      report = opts.onDiagnostic
      // The first edge CONNECT was rejected, so the TLS line below came from a
      // torn-down loopback socket rather than from a proxy rewriting the edge hop.
      report?.({ stage: 'proxy_connect', outcome: 'failed', reason: 'http_connect_rejected', details: { targetHost: 'region1.v2.argotunnel.com', targetPort: 7844 } })
      return { edgeAddresses: ['127.0.0.1:18301'], quickServiceUrl: 'http://127.0.0.1:18302/private', stop: async () => {} }
    }
    const f = fixture({ timeoutMs: 35, startProxyTransport: startProxyTransport as never })
    const pending = f.start({ proxyUrl: 'http://127.0.0.1:7890' })
    await f.spawned()
    f.child.stderr.write('ERR Unable to establish connection with Cloudflare edge error="TLS handshake with edge error: EOF" connIndex=0 event=0 ip=127.0.0.1\n')
    // A later region proves CONNECT; that proof cannot explain output it did not cause.
    report?.({ stage: 'proxy_connect', outcome: 'succeeded', details: { targetHost: 'region2.v2.argotunnel.com', targetPort: 7844 } })
    f.child.stderr.write('INF Retrying connection in up to 32s connIndex=0 event=0 ip=127.0.0.1\n')
    await expect(pending).rejects.toMatchObject({ code: 'proxy' })
  })

  it('does not claim proxy sniffing when only the quick-service hop connected', async () => {
    const startProxyTransport = async (_url: string, opts: { onDiagnostic?: (event: Record<string, unknown>) => void }) => {
      // Only the 443 quick-service CONNECT succeeded; every edge CONNECT was
      // rejected, so the edge TLS line is a torn-down loopback socket, not sniffing.
      opts.onDiagnostic?.({ stage: 'proxy_connect', outcome: 'succeeded', details: { targetHost: 'api.trycloudflare.com', targetPort: 443 } })
      opts.onDiagnostic?.({ stage: 'proxy_connect', outcome: 'failed', reason: 'http_connect_rejected', details: { targetHost: 'region1.v2.argotunnel.com', targetPort: 7844 } })
      return { edgeAddresses: ['127.0.0.1:18301'], quickServiceUrl: 'http://127.0.0.1:18302/private', stop: async () => {} }
    }
    const f = fixture({ timeoutMs: 35, startProxyTransport: startProxyTransport as never })
    const pending = f.start({ proxyUrl: 'http://127.0.0.1:7890' })
    await f.spawned()
    f.child.stderr.write('ERR Unable to establish connection with Cloudflare edge error="TLS handshake with edge error: EOF" connIndex=0 event=0 ip=127.0.0.1\n')
    await expect(pending).rejects.toMatchObject({ code: 'proxy' })
  })

  it('keeps a non-edge TLS failure out of proxy_tls even when the edge CONNECT was proven', async () => {
    const startProxyTransport = async (_url: string, opts: { onDiagnostic?: (event: Record<string, unknown>) => void }) => {
      opts.onDiagnostic?.({ stage: 'proxy_connect', outcome: 'succeeded', details: { targetHost: 'region1.v2.argotunnel.com', targetPort: 7844 } })
      return { edgeAddresses: ['127.0.0.1:18301'], quickServiceUrl: 'http://127.0.0.1:18302/private', stop: async () => {} }
    }
    const f = fixture({ timeoutMs: 35, startProxyTransport: startProxyTransport as never })
    const pending = f.start({ proxyUrl: 'http://127.0.0.1:7890' })
    await f.spawned()
    // An expired or untrusted certificate is not a proxy sniffing the edge hop.
    f.child.stderr.write('ERR TLS handshake failed: certificate has expired\n')
    await expect(pending).rejects.toMatchObject({ code: 'proxy' })
  })

  it('keeps an edge failure that never mentions TLS out of proxy_tls', async () => {
    const startProxyTransport = async (_url: string, opts: { onDiagnostic?: (event: Record<string, unknown>) => void }) => {
      opts.onDiagnostic?.({ stage: 'proxy_connect', outcome: 'succeeded', details: { targetHost: 'region1.v2.argotunnel.com', targetPort: 7844 } })
      return { edgeAddresses: ['127.0.0.1:18301'], quickServiceUrl: 'http://127.0.0.1:18302/private', stop: async () => {} }
    }
    const f = fixture({ timeoutMs: 35, startProxyTransport: startProxyTransport as never })
    const pending = f.start({ proxyUrl: 'http://127.0.0.1:7890' })
    await f.spawned()
    // The wrapper covers every edge failure, so a plain dial timeout is still retryable.
    f.child.stderr.write('ERR Unable to establish connection with Cloudflare edge error="dial tcp 127.0.0.1:7844: i/o timeout" connIndex=0 event=0 ip=127.0.0.1\n')
    await expect(pending).rejects.toMatchObject({ code: 'proxy' })
  })

  it('stops blaming proxy sniffing once a connection has registered on the edge', async () => {
    const startProxyTransport = async (_url: string, opts: { onDiagnostic?: (event: Record<string, unknown>) => void }) => {
      opts.onDiagnostic?.({ stage: 'proxy_connect', outcome: 'succeeded', details: { targetHost: 'region1.v2.argotunnel.com', targetPort: 7844 } })
      return { edgeAddresses: ['127.0.0.1:18301'], quickServiceUrl: 'http://127.0.0.1:18302/private', stop: async () => {} }
    }
    const f = fixture({ timeoutMs: 35, startProxyTransport: startProxyTransport as never })
    const pending = f.start({ proxyUrl: 'http://127.0.0.1:7890' })
    await f.spawned()
    // A registered connection proves the edge hop works, so a later failure on
    // another connection is retryable rather than a sniffing proxy.
    f.child.stderr.write('INF Registered tunnel connection connIndex=0 event=0 ip=127.0.0.1\n')
    f.child.stderr.write('ERR Unable to establish connection with Cloudflare edge error="TLS handshake with edge error: EOF" connIndex=1 event=0 ip=127.0.0.1\n')
    await expect(pending).rejects.toMatchObject({ code: 'proxy' })
  })

  it('still blames proxy sniffing when the proof lands after the window has rolled over', async () => {
    const startProxyTransport = async (_url: string, opts: { onDiagnostic?: (event: Record<string, unknown>) => void }) => {
      opts.onDiagnostic?.({ stage: 'proxy_connect', outcome: 'succeeded', details: { targetHost: 'region1.v2.argotunnel.com', targetPort: 7844 } })
      return { edgeAddresses: ['127.0.0.1:18301'], quickServiceUrl: 'http://127.0.0.1:18302/private', stop: async () => {} }
    }
    const f = fixture({ timeoutMs: 80, startProxyTransport: startProxyTransport as never })
    const pending = f.start({ proxyUrl: 'http://127.0.0.1:7890' })
    await f.spawned()
    // The proven line sits 8000 bytes into a window that has rolled over once, so
    // the slice start goes negative and an unclamped start would count back from
    // the end and skip it. The clamp has to widen to the whole window instead.
    const filler = 'INF Retrying connection in up to 32s connIndex=0 event=0 ip=127.0.0.1\n'.repeat(220)
    f.child.stderr.write(`${filler.slice(0, 8_000)}ERR Unable to establish connection with Cloudflare edge error="TLS handshake with edge error: EOF" connIndex=0 event=0 ip=127.0.0.1\n${filler.slice(0, 15_868)}`)
    await expect(pending).rejects.toMatchObject({ code: 'proxy_tls' })
  })

  it('never reports proxy_tls without a configured proxy', async () => {
    const f = fixture({ timeoutMs: 35 })
    const pending = f.start({})
    await f.spawned()
    f.child.stderr.write('ERR Unable to establish connection with Cloudflare edge error="TLS handshake with edge error: EOF" connIndex=0 event=0 ip=127.0.0.1\n')
    await expect(pending).rejects.toMatchObject({ code: 'network' })
  })

  it('does not let an edge TLS line override a refused tunnel token', async () => {
    const startProxyTransport = async (_url: string, opts: { onDiagnostic?: (event: Record<string, unknown>) => void }) => {
      opts.onDiagnostic?.({ stage: 'proxy_connect', outcome: 'succeeded', details: { targetHost: 'region1.v2.argotunnel.com', targetPort: 7844 } })
      return { edgeAddresses: ['127.0.0.1:18301'], quickServiceUrl: 'http://127.0.0.1:18302/private', stop: async () => {} }
    }
    const f = fixture({ timeoutMs: 35, startProxyTransport: startProxyTransport as never })
    const pending = f.start({ mode: 'named', token: 'fake-tunnel-token-never-used', proxyUrl: 'http://127.0.0.1:7890' })
    await f.spawned()
    f.child.stderr.write('ERR provided tunnel token is not valid\n')
    f.child.stderr.write('ERR Unable to establish connection with Cloudflare edge error="TLS handshake with edge error: EOF" connIndex=0 event=0 ip=127.0.0.1\n')
    // The exit path reports the strongest diagnosis; the token the user must
    // re-copy outranks a proxy sniffing hint the edge TLS line would otherwise add.
    f.child.emit('exit', 23, null)
    await expect(pending).rejects.toMatchObject({ code: 'token' })
  })

  it('records an early connector exit with its exit status and underlying log reason', async () => {
    const events: unknown[] = []
    const f = fixture()
    const pending = f.start({ onDiagnostic: event => events.push(event) })
    await f.spawned()
    f.child.stderr.write('ERR TLS handshake failed: certificate has expired\n')
    f.child.emit('exit', 23, null)
    await expect(pending).rejects.toMatchObject({ code: 'network' })
    expect(events).toContainEqual(expect.objectContaining({ stage: 'connector_exit', outcome: 'failed', details: expect.objectContaining({ exitCode: 23 }) }))
    expect(JSON.stringify(events)).toContain('certificate has expired')
  })

  it.each(['timeout', 'exit'] as const)('retains a final fatal line without a newline on %s', async failure => {
    const events: Array<{ stage: string, details?: { logTail?: string } }> = []
    const token = 'fake-final-line-tunnel-credential-1234567890'
    const f = fixture({ timeoutMs: 35 })
    const pending = f.start({ mode: 'named', token, onDiagnostic: event => events.push(event) })
    await f.spawned()
    f.child.stdout.write('INF establishing transport\n')
    f.child.stderr.write('ERR TLS handshake failed: certificate has expired ')
    f.child.stderr.write(failure === 'timeout' ? token.slice(0, 20) : token)
    if (failure === 'exit') f.child.emit('exit', 23, null)
    await expect(pending).rejects.toMatchObject({ code: 'network' })
    const failed = events.filter(event => event.stage === 'tunnel_registration' || event.stage === 'connector_exit')
    expect(failed.length).toBeGreaterThan(0)
    for (const event of failed) {
      expect(event.details?.logTail).toContain('certificate has expired')
      expect(event.details?.logTail?.match(/certificate has expired/g)).toHaveLength(1)
      expect(event.details?.logTail).not.toContain(token)
      expect(event.details?.logTail).not.toContain(token.slice(0, 12))
      expect(event.details?.logTail?.indexOf('establishing transport')).toBeLessThan(event.details?.logTail?.indexOf('certificate has expired') ?? -1)
    }
  })

  it('keeps separate pending streams in observation order and omits an oversized unterminated line', async () => {
    const events: Array<{ stage: string, details?: { logTail?: string } }> = []
    const f = fixture()
    const pending = f.start({ onDiagnostic: event => events.push(event) })
    await f.spawned()
    f.child.stderr.write('ERR first fatal detail')
    f.child.stdout.write('INF second output detail')
    f.child.emit('exit', 23, null)
    await expect(pending).rejects.toMatchObject({ code: 'network' })
    const tail = events.find(event => event.stage === 'connector_exit')?.details?.logTail ?? ''
    expect(tail).toBe('stderr: ERR first fatal detail stdout: INF second output detail')

    const oversizedEvents: Array<{ stage: string, details?: { logTail?: string } }> = []
    const oversized = fixture()
    const oversizedPending = oversized.start({ onDiagnostic: event => oversizedEvents.push(event) })
    await oversized.spawned()
    oversized.child.stderr.write('INF complete preceding line\n')
    oversized.child.stderr.write('z'.repeat(256 * 1024 + 1))
    oversized.child.stderr.write('oversized-secret-fragment')
    oversized.child.emit('exit', 23, null)
    await expect(oversizedPending).rejects.toMatchObject({ code: 'network' })
    expect(JSON.stringify(oversizedEvents)).not.toContain('oversized-secret-fragment')
    expect(oversizedEvents.find(event => event.stage === 'connector_exit')?.details?.logTail).toContain('complete preceding line')
  })

  it('redacts a connector credential before bounding long output lines', async () => {
    const events: unknown[] = []
    const token = 'fake-unlabelled-tunnel-credential-1234567890'
    const f = fixture()
    const pending = f.start({ mode: 'named', token, onDiagnostic: event => events.push(event) })
    await f.spawned()
    f.child.stderr.write(`${'x'.repeat(500)}${token}\n`)
    f.child.stderr.write(`${'z'.repeat(256 * 1024)}${token.slice(0, 15)}`)
    f.child.stderr.write(`${token.slice(15)}\nERR connection refused\n`)
    f.child.emit('exit', 1, null)
    await expect(pending).rejects.toMatchObject({ code: 'network' })
    expect(JSON.stringify(events)).toContain('connection refused')
    expect(JSON.stringify(events)).not.toContain(token.slice(0, 10))
    expect(JSON.stringify(events).length).toBeLessThan(10_000)
  })

  it('keeps connector readiness working when the diagnostic sink throws', async () => {
    const f = fixture()
    const pending = f.start({ onDiagnostic: () => { throw new Error('diagnostic fixture failure') } })
    await f.spawned()
    f.child.stderr.write('https://diagnostic-fixture.trycloudflare.com\nRegistered tunnel connection\n')
    await expect(pending).resolves.toMatchObject({ url: 'https://diagnostic-fixture.trycloudflare.com' })
  })

  it('waits for both the actual public address and an edge connection before reporting ready', async () => {
    const f = fixture()
    const onPhase = vi.fn()
    const pending = f.start({ onPhase })
    await f.spawned()
    const settled = vi.fn()
    void pending.then(settled)
    f.child.stderr.write('Requesting tunnel from https://api.trycloudflare.com\n')
    f.child.stdout.write('https://real-address.trycloudflare.com\n')
    await Promise.resolve()
    expect(settled).not.toHaveBeenCalled()
    expect(onPhase).not.toHaveBeenCalledWith('ready')
    f.child.stderr.write('{"message":"Registered tunnel connection","connIndex":0}\n')
    const tunnel = await pending
    expect(tunnel.url).toBe('https://real-address.trycloudflare.com')
    expect(onPhase.mock.calls.map(([value]) => value)).toEqual(['starting', 'registering', 'ready'])
    const [binary, args, processOptions] = f.spawnFn.mock.calls[0] as unknown as [string, string[], { cwd: string, env: NodeJS.ProcessEnv, windowsHide: boolean }]
    expect(binary).toBe(f.binaryPath)
    expect(args).toContain('--url')
    expect(args).toContain('http://127.0.0.1:17463')
    expect(args.slice(0, 1)).toEqual(['--no-autoupdate'])
    expect(args[args.indexOf('--protocol') + 1]).toBe('http2')
    expect(args[args.indexOf('--metrics') + 1]).toBe('127.0.0.1:0')
    const config = args[args.indexOf('--config') + 1]!
    expect(readFileSync(config, 'utf8')).toBe('{}\n')
    expect(processOptions.env.HOME).toBe(processOptions.cwd)
    expect(processOptions.windowsHide).toBe(true)
    expect(config.startsWith(f.directory)).toBe(true)
    await tunnel.stop()
    expect(existsSync(config)).toBe(false)
  })

  it('also handles registration arriving before a URL and logs split across chunks', async () => {
    const f = fixture()
    const pending = f.start()
    await f.spawned()
    f.child.stderr.write('Registered tunnel ')
    f.child.stderr.write('connection connIndex=0\nhttps://abc.')
    f.child.stderr.write('trycloudflare.com\n')
    expect((await pending).url).toBe('https://abc.trycloudflare.com')
  })

  it('does not treat the registration API or a lookalike domain as its public address', async () => {
    const f = fixture({ timeoutMs: 20 })
    const pending = f.start()
    const outcome = pending.catch((error: unknown) => error)
    await f.spawned()
    f.child.stderr.write('https://api.trycloudflare.com\nhttps://abc.trycloudflare.com.evil.test\nRegistered tunnel connection\n')
    expect(await outcome).toMatchObject({ code: 'network' })
    expect(f.child.kill).toHaveBeenCalledWith('SIGTERM')
  })

  it('does not return a URL when no edge connection can be established', async () => {
    const f = fixture({ timeoutMs: 20 })
    const pending = f.start()
    const outcome = pending.catch((error: unknown) => error)
    await f.spawned()
    f.child.stderr.write('https://abc.trycloudflare.com\n')
    expect(await outcome).toMatchObject({ code: 'network' })
  })
})

describe('named tunnels and proxy routing', () => {
  const token = 'eyJ-fake-credential-only-for-a-test'

  it('is ready once registered, before any hostname is routed, and keeps the token out of process arguments and errors', async () => {
    const f = fixture()
    const pending = f.start({ mode: 'named', token })
    await f.spawned()
    f.child.stderr.write('Registered tunnel connection\n')
    expect((await pending).url).toBeNull()
    const [, args, processOptions] = f.spawnFn.mock.calls[0] as unknown as [string, string[], { env: NodeJS.ProcessEnv }]
    expect(args.at(-1)).toBe('run')
    expect(args).not.toContain('--url')
    expect(args.join(' ')).not.toContain(token)
    expect(processOptions.env.TUNNEL_TOKEN).toBe(token)
  })

  it.each(['', 'cloudflared service install mytoken'])('rejects a missing or non-credential token before starting a process: %j', async value => {
    const f = fixture()
    await expect(f.start({ mode: 'named', token: value })).rejects.toMatchObject({ code: 'token' })
    expect(f.spawnFn).not.toHaveBeenCalled()
  })

  it.each(['quick', 'named'] as const)('routes %s through the private proxy transport and releases it with the child', async mode => {
    const transport = { edgeAddresses: ['127.0.0.1:18301', '127.0.0.1:18302'], quickServiceUrl: 'http://127.0.0.1:18303/private-path', stop: vi.fn(async () => {}) }
    const startProxyTransport = vi.fn(async () => transport)
    const f = fixture({ startProxyTransport })
    const pending = f.start({ mode, token, proxyUrl: 'http://127.0.0.1:7890' })
    await f.spawned()
    f.child.stderr.write('https://abc.trycloudflare.com\nRegistered tunnel connection\n')
    const tunnel = await pending
    expect(startProxyTransport).toHaveBeenCalledWith('http://127.0.0.1:7890', { signal: f.controller.signal, onDiagnostic: expect.any(Function) })
    const [, args] = f.spawnFn.mock.calls[0] as unknown as [string, string[]]
    expect(args[args.indexOf('--protocol') + 1]).toBe('http2')
    expect(args).toContain('--no-prechecks')
    expect(args.filter(arg => arg === '--edge')).toHaveLength(2)
    expect(args).toContain('127.0.0.1:18301')
    expect(args.includes('--quick-service')).toBe(mode === 'quick')
    if (mode === 'quick') expect(args).toContain(transport.quickServiceUrl)
    await tunnel.stop()
    expect(transport.stop).toHaveBeenCalledTimes(1)
  })

  it('does not fall back to a direct connection when the configured proxy fails', async () => {
    const startProxyTransport = vi.fn(async () => { throw new Error('proxy-user:proxy-password') })
    const f = fixture({ startProxyTransport })
    const pending = f.start({ proxyUrl: 'http://proxy-user:proxy-password@127.0.0.1:7890' })
    await expect(pending).rejects.toMatchObject({ code: 'proxy', message: 'Cloudflare could not use the configured network proxy' })
    expect(f.spawnFn).not.toHaveBeenCalled()
  })

  it('cleans up an invalid proxy transport rather than accepting an external injection endpoint', async () => {
    const transport = { edgeAddresses: ['evil.test:7844'], quickServiceUrl: 'http://127.0.0.1:18303/private-path', stop: vi.fn(async () => {}) }
    const f = fixture({ startProxyTransport: vi.fn(async () => transport) })
    await expect(f.start({ proxyUrl: 'http://127.0.0.1:7890' })).rejects.toMatchObject({ code: 'proxy' })
    expect(transport.stop).toHaveBeenCalledTimes(1)
    expect(f.spawnFn).not.toHaveBeenCalled()
  })
})

describe('connector cancellation and exit', () => {
  it('cancels a pending start and confirms the child has exited', async () => {
    const f = fixture()
    const pending = f.start()
    const outcome = pending.catch((error: unknown) => error)
    await f.spawned()
    f.controller.abort()
    expect(await outcome).toMatchObject({ name: 'AbortError' })
    expect(f.child.kill).toHaveBeenCalledTimes(1)
  })

  it('does not start a connector when already cancelled', async () => {
    const f = fixture()
    f.controller.abort()
    await expect(f.start()).rejects.toMatchObject({ name: 'AbortError' })
    expect(f.spawnFn).not.toHaveBeenCalled()
  })

  it('surfaces spawn errors without exposing child output or waiting for a nonexistent process', async () => {
    const f = fixture()
    const pending = f.start()
    const outcome = pending.catch((error: unknown) => error)
    await f.spawned()
    f.child.pid = undefined
    f.child.emit('error', new Error('sensitive process detail'))
    expect(await outcome).toMatchObject({ code: 'runtime' })
    expect(f.child.kill).not.toHaveBeenCalled()
  })

  it('classifies an unparseable token as a token error without echoing it', async () => {
    const f = fixture()
    const pending = f.start({ mode: 'named', token: 'fake-base64-token-for-this-test' })
    const outcome = pending.catch((error: unknown) => error)
    await f.spawned()
    f.child.stderr.write('Provided Tunnel token is not valid: fake-base64-token-for-this-test\n')
    f.child.emit('exit', 1, null)
    const error = await outcome
    expect(error).toMatchObject({ code: 'token' })
    expect(String(error)).not.toContain('fake-base64-token-for-this-test')
  })

  it('notifies both current and late subscribers about an unexpected process exit', async () => {
    const f = fixture()
    const pending = f.start()
    await f.spawned()
    f.child.stderr.write('https://abc.trycloudflare.com\nRegistered tunnel connection\n')
    const tunnel = await pending
    const observer = vi.fn()
    const cancelledObserver = vi.fn()
    tunnel.onExit(observer)
    tunnel.onExit(cancelledObserver)()
    f.child.emit('exit', 7, null)
    expect(observer).toHaveBeenCalledTimes(1)
    expect(observer).toHaveBeenCalledWith({ code: 7, signal: null })
    expect(cancelledObserver).not.toHaveBeenCalled()
    const lateObserver = vi.fn()
    tunnel.onExit(lateObserver)
    await Promise.resolve()
    expect(lateObserver).toHaveBeenCalledTimes(1)
    expect(lateObserver).toHaveBeenCalledWith({ code: 7, signal: null })
  })

  it('does not report an intentional close as an unexpected disconnect and escalates stuck children', async () => {
    const f = fixture({ stopTimeoutMs: 5 })
    f.child.kill.mockImplementation(signal => {
      if (signal === 'SIGKILL') queueMicrotask(() => f.child.emit('exit', null, 'SIGKILL'))
      return true
    })
    const pending = f.start()
    await f.spawned()
    f.child.stderr.write('https://abc.trycloudflare.com\nRegistered tunnel connection\n')
    const tunnel = await pending
    const observer = vi.fn()
    tunnel.onExit(observer)
    await Promise.all([tunnel.stop(), tunnel.stop()])
    expect(f.child.kill.mock.calls).toEqual([['SIGTERM'], ['SIGKILL']])
    expect(observer).not.toHaveBeenCalled()
  })

  it('fails closed when even forced termination is not confirmed', async () => {
    const f = fixture({ stopTimeoutMs: 2 })
    f.child.kill.mockImplementation(() => true)
    const pending = f.start()
    await f.spawned()
    f.child.stderr.write('https://abc.trycloudflare.com\nRegistered tunnel connection\n')
    const tunnel = await pending
    await expect(tunnel.stop()).rejects.toBeInstanceOf(CloudflareTunnelError)
    expect(f.child.kill.mock.calls).toEqual([['SIGTERM'], ['SIGKILL']])
  })

  it('can confirm a delayed exit after an earlier shutdown attempt timed out', async () => {
    const f = fixture({ stopTimeoutMs: 2 })
    f.child.kill.mockImplementation(() => true)
    const pending = f.start()
    await f.spawned()
    f.child.stderr.write('https://abc.trycloudflare.com\nRegistered tunnel connection\n')
    const tunnel = await pending
    await expect(tunnel.stop()).rejects.toBeInstanceOf(CloudflareTunnelError)
    f.child.emit('exit', null, 'SIGKILL')
    await expect(tunnel.stop()).resolves.toBeUndefined()
  })

  it('cuts proxy connectivity even when process termination is not yet confirmed', async () => {
    const transport = { edgeAddresses: ['127.0.0.1:18301'], quickServiceUrl: 'http://127.0.0.1:18303/private-path', stop: vi.fn(async () => {}) }
    const f = fixture({ stopTimeoutMs: 2, startProxyTransport: vi.fn(async () => transport) })
    f.child.kill.mockImplementation(() => true)
    const pending = f.start({ proxyUrl: 'http://127.0.0.1:7890' })
    await f.spawned()
    f.child.stderr.write('https://abc.trycloudflare.com\nRegistered tunnel connection\n')
    const tunnel = await pending
    await expect(tunnel.stop()).rejects.toBeInstanceOf(CloudflareTunnelError)
    expect(transport.stop).toHaveBeenCalledTimes(1)
    f.child.emit('exit', null, 'SIGKILL')
    await tunnel.stop()
    expect(transport.stop).toHaveBeenCalledTimes(1)
  })

  it('retains a recovery stop handle when startup cancellation cannot confirm process termination', async () => {
    const f = fixture({ stopTimeoutMs: 2 })
    f.child.kill.mockImplementation(() => true)
    const pending = f.start()
    const outcome = pending.catch((error: unknown) => error)
    await f.spawned()
    f.controller.abort()
    const error = await outcome
    expect(error).toBeInstanceOf(CloudflareTunnelError)
    expect((error as CloudflareTunnelError).code).toBe('runtime')
    expect(typeof (error as CloudflareTunnelError).retryStop).toBe('function')
    f.child.emit('exit', null, 'SIGKILL')
    await expect((error as CloudflareTunnelError).retryStop!()).resolves.toBeUndefined()
  })
})

describe('named tunnel diagnostics', () => {
  const token = 'eyJ-fake-credential-only-for-a-test'

  // Recorded from cloudflared 2026.10.6 with a fabricated, well-formed token.
  const refusal = '2026-10-30T08:46:21Z ERR Register tunnel error from server side error="Failed to get tunnel" connIndex=0 event=0 ip=2606:4700:a0::8\n'

  it('stops a connector Cloudflare keeps refusing and blames the token instead of the network', async () => {
    const f = fixture({ timeoutMs: 60_000 })
    const settled = vi.fn()
    const outcome = f.start({ mode: 'named', token }).catch((error: unknown) => { settled(); return error })
    await f.spawned()
    f.child.stderr.write(refusal)
    await new Promise(resolve => setTimeout(resolve, 5))
    expect(settled).not.toHaveBeenCalled()
    f.child.stderr.write(`2026-10-30T08:46:21Z INF Retrying connection in up to 2s connIndex=0\n${refusal}`)
    expect(await outcome).toMatchObject({ code: 'token' })
    expect(f.child.kill).toHaveBeenCalledWith('SIGTERM')
  })

  it('accepts a connector that registers after a single refusal', async () => {
    const f = fixture()
    const pending = f.start({ mode: 'named', token })
    await f.spawned()
    f.child.stderr.write(refusal)
    f.child.stderr.write('2026-10-30T08:46:23Z INF Registered tunnel connection connIndex=0 location=sjc10 protocol=http2\n')
    await expect(pending).resolves.toMatchObject({ url: null })
  })

  // Shape of cloudflared's zerolog console line, with the config string quoted by strconv.Quote.
  const pushedConfiguration = String.raw`2026-10-30T08:46:22Z INF Updated to new configuration config="{\"ingress\":[{\"hostname\":\"phone.example.com\",\"originRequest\":{},\"service\":\"http://127.0.0.1:17463\"},{\"service\":\"http_status:404\"}],\"warp-routing\":{\"enabled\":false}}" version=3`

  // A dashboard tunnel created moments ago: only the catch-all rule, no hostname yet.
  const unroutedConfiguration = String.raw`2026-10-30T08:46:21Z INF Updated to new configuration config="{\"ingress\":[{\"service\":\"http_status:404\"}],\"warp-routing\":{\"enabled\":false}}" version=1`

  it('reads the routes Cloudflare pushes to a named connector after it is ready', async () => {
    const f = fixture()
    const pending = f.start({ mode: 'named', token })
    await f.spawned()
    f.child.stderr.write('Registered tunnel connection\n')
    const tunnel = await pending
    const routes = tunnel.publishedRoutes(null, { timeoutMs: 1_000 })
    f.child.stderr.write(pushedConfiguration.slice(0, 90))
    f.child.stderr.write(`${pushedConfiguration.slice(90)}\n`)
    expect(await routes).toEqual([{ hostname: 'phone.example.com', service: 'http://127.0.0.1:17463' }, { service: 'http_status:404' }])
  })

  it('wakes a route waiter when a hostname is published while the connector stays registered', async () => {
    const f = fixture()
    const pending = f.start({ mode: 'named', token })
    await f.spawned()
    f.child.stderr.write(`Registered tunnel connection\n${unroutedConfiguration}\n`)
    const tunnel = await pending
    const initial = await tunnel.publishedRoutes(null, { timeoutMs: 1_000 })
    expect(initial).toEqual([{ service: 'http_status:404' }])
    const settled = vi.fn()
    const next = tunnel.publishedRoutes(initial).then(routes => { settled(); return routes })
    await new Promise(resolve => setTimeout(resolve, 5))
    expect(settled).not.toHaveBeenCalled()
    expect(f.child.kill).not.toHaveBeenCalled()
    f.child.stderr.write(`${pushedConfiguration}\n`)
    expect(await next).toEqual([{ hostname: 'phone.example.com', service: 'http://127.0.0.1:17463' }, { service: 'http_status:404' }])
  })

  it('reports unchanged routes when the wait times out, is aborted, or the connector exits', async () => {
    const f = fixture()
    const pending = f.start({ mode: 'named', token })
    await f.spawned()
    f.child.stderr.write('Registered tunnel connection\n')
    const tunnel = await pending
    expect(await tunnel.publishedRoutes(null, { timeoutMs: 5 })).toBeNull()
    const cancel = new AbortController()
    const cancelled = tunnel.publishedRoutes(null, { signal: cancel.signal })
    cancel.abort()
    expect(await cancelled).toBeNull()
    const waiting = tunnel.publishedRoutes(null)
    f.child.emit('exit', 1, null)
    expect(await waiting).toBeNull()
  })

  it('ignores log lines that are not a well-formed pushed configuration', () => {
    expect(readPublishedRoutes(pushedConfiguration)).toHaveLength(2)
    expect(readPublishedRoutes('INF Registered tunnel connection connIndex=0')).toBeNull()
    expect(readPublishedRoutes('INF Updated to new configuration config="{not json" version=1')).toBeNull()
    expect(readPublishedRoutes(String.raw`INF Updated to new configuration config="{\"warp-routing\":{}}" version=1`)).toBeNull()
  })

  it.each([
    [[{ hostname: 'phone.example.com', service: 'http://127.0.0.1:17463' }], 'https://phone.example.com'],
    [[{ hostname: 'PHONE.example.com', service: 'http://localhost:17463/' }], 'https://phone.example.com'],
    [[{ hostname: 'blog.example.com', service: 'http://127.0.0.1:2368' }, { hostname: 'phone.example.com', service: 'http://127.0.0.1:17463' }], 'https://phone.example.com'],
    [[{ hostname: '*.example.com', service: 'http://127.0.0.1:17463' }], null],
    [[{ service: 'http://127.0.0.1:17463' }], null],
    [[{ hostname: 'phone.example.com', service: 'https://localhost:17463' }], null],
    [[{ hostname: 'phone.example.com', service: 'http://127.0.0.1:8080' }], null],
    [[{ hostname: 'phone.example.com', service: 'http://192.168.1.5:17463' }], null],
    [[{ hostname: 'phone.example.com:8443', service: 'http://127.0.0.1:17463' }], null],
    [[{ service: 'http_status:404' }], null],
    [[], null],
  ])('finds the hostname whose pushed route reaches the local gateway: %j', (routes, expected) => {
    expect(publishedGatewayOrigin(routes, 17463)).toBe(expected)
  })

  it.each([
    [[{ hostname: 'other.example.com', service: 'http://127.0.0.1:17463' }, { hostname: 'phone.example.com', service: 'http://127.0.0.1:17463' }], 'https://phone.example.com'],
    [[{ hostname: '*.example.com', service: 'http://127.0.0.1:17463' }], 'https://phone.example.com'],
    [[{ service: 'http://127.0.0.1:17463' }], 'https://phone.example.com'],
    [[{ hostname: 'other.example.com', service: 'http://127.0.0.1:17463' }], 'https://other.example.com'],
    [[{ hostname: 'phone.example.com', service: 'http://127.0.0.1:8080' }], null],
  ])('prefers an address saved by an older version when a gateway route covers it: %j', (routes, expected) => {
    expect(publishedGatewayOrigin(routes, 17463, 'https://phone.example.com')).toBe(expected)
  })
})
