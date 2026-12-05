import http from 'node:http'
import { randomUUID } from 'node:crypto'

export type OAuthLoopbackStartInput = {
  callbackPath: string
  preferredPort?: number
}

export type OAuthLoopbackStartResult = {
  relayId: string
  port: number
  redirectUri: string
}

export type OAuthLoopbackWaitResult =
  | { ok: true; code: string; state: string; rawUrl: string }
  | { ok: false; error: string }

type ActiveRelay = {
  servers: http.Server[]
  port: number
  promise: Promise<OAuthLoopbackWaitResult>
  resolve: (result: OAuthLoopbackWaitResult) => void
  settled: boolean
  settledResult?: OAuthLoopbackWaitResult
  timer?: ReturnType<typeof setTimeout>
  retainTimer?: ReturnType<typeof setTimeout>
  closeServer: () => Promise<void>
}

const MAX_ACTIVE_RELAYS = 4
const SETTLED_RESULT_RETAIN_MS = 60_000

const SUCCESS_HTML = `<!doctype html>
<html><head><meta charset="utf-8"><title>Sign-in Complete</title>
<style>body{font-family:-apple-system,BlinkMacSystemFont,sans-serif;display:flex;align-items:center;justify-content:center;height:100vh;margin:0;background:#fafafa;color:#222}.card{text-align:center;padding:36px 44px;background:#fff;border-radius:12px;box-shadow:0 4px 16px rgba(0,0,0,.06)}h1{color:#16a34a;margin:0 0 10px;font-size:20px}p{color:#555;margin:0;font-size:14px}</style>
</head><body><div class="card"><h1>✓ Authorization Received</h1><p>Forwarding sign-in to your remote CC-Haha server. You can close this tab.</p></div>
<script>setTimeout(() => window.close(), 1500)</script>
</body></html>`

const ERROR_HTML = (msg: string) => `<!doctype html>
<html><head><meta charset="utf-8"><title>Sign-in Failed</title>
<style>body{font-family:-apple-system,BlinkMacSystemFont,sans-serif;display:flex;align-items:center;justify-content:center;height:100vh;margin:0;background:#fafafa;color:#222}.card{text-align:center;padding:36px 44px;background:#fff;border-radius:12px;box-shadow:0 4px 16px rgba(0,0,0,.06)}h1{color:#dc2626;margin:0 0 10px;font-size:20px}p{color:#555;margin:0;font-size:14px}</style>
</head><body><div class="card"><h1>✗ Sign-in Failed</h1><p>${msg.replace(/[<>&"']/g, '')}</p></div></body></html>`

export class OAuthLocalRelayManager {
  private readonly relays = new Map<string, ActiveRelay>()

  async start(input: OAuthLoopbackStartInput): Promise<OAuthLoopbackStartResult> {
    const callbackPath = input.callbackPath.startsWith('/') ? input.callbackPath : `/${input.callbackPath}`
    const listenPort = input.preferredPort && Number.isInteger(input.preferredPort) && input.preferredPort > 0
      ? input.preferredPort
      : 0

    // If a previous relay is already occupying the requested preferred port (e.g.
    // OpenAI port 1455 after repeated Login clicks), close and await it first so
    // the port is freed before re-binding.
    if (listenPort > 0) {
      for (const [existingId, existing] of [...this.relays.entries()]) {
        if (!existing.settled && existing.port === listenPort) {
          await this.cancelAndClose(existingId)
        }
      }
    }

    // Enforce bounded concurrency: evict oldest active listeners if at cap.
    const activeUnsettledIds = () =>
      [...this.relays.entries()].filter(([, entry]) => !entry.settled).map(([id]) => id)
    while (activeUnsettledIds().length >= MAX_ACTIVE_RELAYS) {
      const oldestKey = activeUnsettledIds()[0]
      if (!oldestKey) break
      await this.cancelAndClose(oldestKey)
    }

    const relayId = randomUUID()
    let resolveFn!: (result: OAuthLoopbackWaitResult) => void
    const promise = new Promise<OAuthLoopbackWaitResult>((resolve) => {
      resolveFn = resolve
    })

    const active: ActiveRelay = {
      servers: [],
      port: listenPort,
      promise,
      resolve: resolveFn,
      settled: false,
      closeServer: () => Promise.resolve(),
    }

    const closeHttpServer = (srv: http.Server | null | undefined): Promise<void> => {
      if (!srv || !srv.listening) return Promise.resolve()
      return new Promise<void>((resolve) => {
        try {
          srv.close(() => resolve())
          srv.closeAllConnections?.()
        } catch {
          resolve()
        }
      })
    }

    const closeAllServers = (): Promise<void> =>
      Promise.all(active.servers.map((srv) => closeHttpServer(srv))).then(() => undefined)

    const settle = (result: OAuthLoopbackWaitResult) => {
      if (active.settled) return
      active.settled = true
      active.settledResult = result
      if (active.timer) {
        clearTimeout(active.timer)
        active.timer = undefined
      }
      void closeAllServers()
      // Keep the settled result briefly so an immediate browser redirect that
      // finishes before the renderer invokes `wait(relayId)` is never lost.
      active.retainTimer = setTimeout(() => {
        if (this.relays.get(relayId) === active) {
          this.relays.delete(relayId)
        }
      }, SETTLED_RESULT_RETAIN_MS)
      active.retainTimer.unref?.()
      active.resolve(result)
    }

    const requestHandler: http.RequestListener = (req, res) => {
      const reqUrl = new URL(req.url || '/', 'http://127.0.0.1')
      if (reqUrl.pathname !== callbackPath) {
        res.writeHead(404)
        res.end('Not Found')
        return
      }
      const error = reqUrl.searchParams.get('error')
      const code = reqUrl.searchParams.get('code')?.trim() ?? ''
      const state = reqUrl.searchParams.get('state')?.trim() ?? ''
      if (error) {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
        res.end(ERROR_HTML(`Provider returned error: ${error}`))
        settle({ ok: false, error: `OAuth provider returned: ${error}` })
        return
      }
      if (!code || !state) {
        res.writeHead(400, { 'Content-Type': 'text/html; charset=utf-8' })
        res.end(ERROR_HTML('Missing code or state parameter'))
        settle({ ok: false, error: 'Missing code or state parameter in callback' })
        return
      }
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
      res.end(SUCCESS_HTML)
      settle({
        ok: true,
        code,
        state,
        rawUrl: reqUrl.toString(),
      })
    }

    const ipv4Server = http.createServer(requestHandler)
    active.servers.push(ipv4Server)
    active.closeServer = closeAllServers

    const boundPort = await new Promise<number>((resolve, reject) => {
      ipv4Server.once('error', reject)
      ipv4Server.listen(listenPort, '127.0.0.1', () => {
        ipv4Server.off('error', reject)
        const address = ipv4Server.address()
        if (!address || typeof address === 'string') {
          reject(new Error('Unable to resolve loopback relay port'))
          return
        }
        resolve(address.port)
      })
    })
    active.port = boundPort

    // For `localhost` redirect URIs (e.g. OpenAI `/auth/callback`), modern
    // browsers may resolve `localhost` to IPv6 `::1` first. Bind a companion
    // `::1` listener on the same port opportunistically so both IPv4 and IPv6
    // loopback callbacks succeed seamlessly.
    const host = callbackPath === '/auth/callback' ? 'localhost' : '127.0.0.1'
    if (host === 'localhost') {
      const ipv6Server = http.createServer(requestHandler)
      await new Promise<void>((resolve) => {
        const onError = () => {
          ipv6Server.off('listening', onListening)
          resolve()
        }
        const onListening = () => {
          ipv6Server.off('error', onError)
          active.servers.push(ipv6Server)
          resolve()
        }
        ipv6Server.once('error', onError)
        ipv6Server.once('listening', onListening)
        try {
          ipv6Server.listen(boundPort, '::1')
        } catch {
          onError()
        }
      })
    }

    // Hard safety cap: never leave an idle loopback listener open past 10 min
    active.timer = setTimeout(() => {
      settle({ ok: false, error: 'OAuth callback timed out' })
    }, 10 * 60_000)
    active.timer.unref?.()

    this.relays.set(relayId, active)
    return {
      relayId,
      port: boundPort,
      redirectUri: `http://${host}:${boundPort}${callbackPath}`,
    }
  }

  async wait(relayId: string, timeoutMs = 300_000): Promise<OAuthLoopbackWaitResult> {
    const active = this.relays.get(relayId)
    if (!active) {
      return { ok: false, error: 'OAuth relay session not found or already closed' }
    }
    if (active.settled && active.settledResult !== undefined) {
      if (active.retainTimer) {
        clearTimeout(active.retainTimer)
        active.retainTimer = undefined
      }
      this.relays.delete(relayId)
      return active.settledResult
    }
    const clampedTimeout = Math.max(1_000, Math.min(600_000, timeoutMs))
    let timer: ReturnType<typeof setTimeout> | undefined
    try {
      return await Promise.race([
        active.promise,
        new Promise<OAuthLoopbackWaitResult>((resolve) => {
          timer = setTimeout(() => {
            this.cancel(relayId)
            resolve({ ok: false, error: 'Timed out waiting for browser sign-in callback' })
          }, clampedTimeout)
        }),
      ])
    } finally {
      if (timer) clearTimeout(timer)
      if (active.settled && this.relays.get(relayId) === active) {
        if (active.retainTimer) {
          clearTimeout(active.retainTimer)
          active.retainTimer = undefined
        }
        this.relays.delete(relayId)
      }
    }
  }

  cancel(relayId: string): void {
    void this.cancelAndClose(relayId)
  }

  private async cancelAndClose(relayId: string): Promise<void> {
    const active = this.relays.get(relayId)
    if (!active) return
    if (active.retainTimer) {
      clearTimeout(active.retainTimer)
      active.retainTimer = undefined
    }
    this.relays.delete(relayId)
    if (!active.settled) {
      active.settled = true
      active.settledResult = { ok: false, error: 'Cancelled' }
      if (active.timer) {
        clearTimeout(active.timer)
        active.timer = undefined
      }
      await active.closeServer()
      active.resolve({ ok: false, error: 'Cancelled' })
    }
  }

  disposeAll(): void {
    for (const relayId of [...this.relays.keys()]) {
      this.cancel(relayId)
    }
  }
}
