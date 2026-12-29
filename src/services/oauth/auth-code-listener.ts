import type { IncomingMessage, ServerResponse } from 'http'
import { createServer, type Server } from 'http'
import type { AddressInfo } from 'net'
import { logEvent } from 'src/services/analytics/index.js'
import { getOauthConfig } from '../../constants/oauth.js'
import { logError } from '../../utils/log.js'
import { shouldUseClaudeAIAuth } from './client.js'

/**
 * Temporary localhost HTTP server that listens for OAuth authorization code redirects.
 *
 * When the user authorizes in their browser, the OAuth provider redirects to:
 * http://localhost:[port]/callback?code=AUTH_CODE&state=STATE
 *
 * This server captures that redirect and extracts the auth code.
 * Note: This is NOT an OAuth server - it's just a redirect capture mechanism.
 */
export class AuthCodeListener {
  private localServers: Server[] = []
  private port: number = 0
  private lifecycleGeneration: number = 0
  private activeStart: Promise<void> = Promise.resolve()
  private closingPromise: Promise<void> = Promise.resolve()
  private serverShutdowns: WeakMap<Server, Promise<void>> = new WeakMap()
  private promiseResolver: ((authorizationCode: string) => void) | null = null
  private promiseRejecter: ((error: Error) => void) | null = null
  private expectedState: string | null = null // State parameter for CSRF protection
  private pendingResponse: ServerResponse | null = null // Response object for final redirect
  private callbackPath: string // Configurable callback path

  constructor(callbackPath: string = '/callback') {
    this.callbackPath = callbackPath
  }

  private isStale(generation: number): boolean {
    return this.lifecycleGeneration !== generation
  }

  private listenOnHost(
    server: Server,
    port: number,
    host: string,
  ): Promise<number> {
    return new Promise((resolve, reject) => {
      const onError = (err: NodeJS.ErrnoException) => {
        server.off('listening', onListening)
        reject(err)
      }
      const onListening = () => {
        server.off('error', onError)
        const address = server.address() as AddressInfo | string | null
        if (!address || typeof address === 'string') {
          reject(new Error('Unable to resolve bound loopback port'))
          return
        }
        resolve(address.port)
      }
      server.once('error', onError)
      server.once('listening', onListening)
      try {
        server.listen(port, host)
      } catch (err) {
        server.off('error', onError)
        onError(err as NodeJS.ErrnoException)
      }
    })
  }

  private shutdownServer(server: Server): Promise<void> {
    const existing = this.serverShutdowns.get(server)
    if (existing) return existing

    // Remove listeners attached by AuthCodeListener without clobbering
    // internal 'close' listeners registered by server.close(cb).
    server.removeAllListeners('request')
    server.removeAllListeners('listening')
    server.removeAllListeners('error')

    let shutdown: Promise<void>
    if (!server.listening) {
      try {
        server.unref?.()
        server.closeAllConnections?.()
        server.close(() => {})
      } catch {
        // Ignore close error on servers that never started listening
      }
      shutdown = Promise.resolve()
    } else {
      shutdown = new Promise<void>(resolve => {
        const ignoreShutdownError = () => {}
        server.on('error', ignoreShutdownError)
        let settled = false
        const done = () => {
          if (settled) return
          settled = true
          server.off('error', ignoreShutdownError)
          resolve()
        }
        try {
          server.unref?.()
          // Call closeAllConnections() before close(): on Bun <1.4,
          // http.Server.close() clears the internal server handle immediately,
          // turning a trailing closeAllConnections() into a no-op that leaves
          // open sockets alive.
          server.closeAllConnections?.()
          server.close(done)
        } catch {
          done()
        }
      })
    }

    this.serverShutdowns.set(server, shutdown)
    return shutdown
  }

  private closeServers(servers: Server[]): Promise<void> {
    if (servers.length === 0) return Promise.resolve()
    return Promise.all(
      servers.map(server => this.shutdownServer(server)),
    ).then(() => undefined)
  }

  private enqueueClose(servers: Server[]): Promise<void> {
    if (servers.length === 0) return this.closingPromise
    const closeRun = this.closeServers(servers)
    this.closingPromise = this.closingPromise
      .catch(() => undefined)
      .then(() => closeRun)
    return this.closingPromise
  }

  private detachBoundServers(): Server[] {
    // If we have a pending response, send a redirect before closing
    if (this.pendingResponse) {
      this.handleErrorRedirect()
    }

    const servers = this.localServers
    this.localServers = []
    this.port = 0
    return servers
  }

  /**
   * Starts listening on an OS-assigned port and returns the port number.
   * This avoids race conditions by keeping the server open until it's used.
   *
   * When binding `localhost` (the default), listens on IPv4 loopback (`127.0.0.1`)
   * first and opportunistically binds a companion IPv6 loopback (`::1`) listener
   * on the same port so browser redirects succeed whether `localhost` resolves to
   * IPv4, IPv6, or falls back from restricted IPv6 loopback.
   *
   * Re-calling `start()` closes any previously bound listener(s) first, and a
   * concurrent `close()` or newer `start()` cancels in-flight binds without
   * leaving sockets open.
   *
   * @param port Optional specific port to use. If not provided, uses OS-assigned port.
   */
  async start(port?: number, host = 'localhost'): Promise<number> {
    const generation = ++this.lifecycleGeneration
    const priorServers = this.detachBoundServers()
    const prevStart = this.activeStart
    const closePrior = this.enqueueClose(priorServers)

    const run = (async (): Promise<number> => {
      await closePrior
      await prevStart.catch(() => undefined)
      if (this.isStale(generation)) {
        throw new Error(
          'Failed to start OAuth callback server: listener was closed',
        )
      }
      return await this.bindForGeneration(generation, port ?? 0, host)
    })()

    this.activeStart = run.then(
      () => undefined,
      () => undefined,
    )
    return run
  }

  private async bindForGeneration(
    generation: number,
    listenPort: number,
    host: string,
  ): Promise<number> {
    if (host !== 'localhost') {
      const server = createServer()
      let boundPort: number
      try {
        boundPort = await this.listenOnHost(server, listenPort, host)
      } catch (err) {
        await this.enqueueClose([server])
        if (this.isStale(generation)) {
          throw new Error(
            'Failed to start OAuth callback server: listener was closed',
          )
        }
        const message = err instanceof Error ? err.message : String(err)
        throw new Error(`Failed to start OAuth callback server: ${message}`)
      }
      if (this.isStale(generation)) {
        await this.enqueueClose([server])
        throw new Error(
          'Failed to start OAuth callback server: listener was closed',
        )
      }
      this.localServers = [server]
      this.port = boundPort
      return this.port
    }

    // Bind IPv4 loopback first so callbacks work even when IPv6 loopback (::1) is
    // disabled or blocked (e.g. Windows WSAEACCES), while staying strictly loopback-only.
    const ipv4Server = createServer()
    let boundPort: number
    try {
      boundPort = await this.listenOnHost(ipv4Server, listenPort, '127.0.0.1')
    } catch (ipv4Err) {
      await this.enqueueClose([ipv4Server])
      if (this.isStale(generation)) {
        throw new Error(
          'Failed to start OAuth callback server: listener was closed',
        )
      }
      const errno = ipv4Err as NodeJS.ErrnoException
      if (errno.code === 'EADDRINUSE') {
        throw new Error(
          `Failed to start OAuth callback server: ${errno.message}`,
        )
      }

      // IPv6-only fallback when IPv4 loopback itself is unavailable.
      const ipv6OnlyServer = createServer()
      try {
        boundPort = await this.listenOnHost(ipv6OnlyServer, listenPort, '::1')
      } catch {
        await this.enqueueClose([ipv6OnlyServer])
        if (this.isStale(generation)) {
          throw new Error(
            'Failed to start OAuth callback server: listener was closed',
          )
        }
        const message =
          ipv4Err instanceof Error ? ipv4Err.message : String(ipv4Err)
        throw new Error(`Failed to start OAuth callback server: ${message}`)
      }
      if (this.isStale(generation)) {
        await this.enqueueClose([ipv6OnlyServer])
        throw new Error(
          'Failed to start OAuth callback server: listener was closed',
        )
      }
      this.localServers = [ipv6OnlyServer]
      this.port = boundPort
      return this.port
    }

    if (this.isStale(generation)) {
      await this.enqueueClose([ipv4Server])
      throw new Error(
        'Failed to start OAuth callback server: listener was closed',
      )
    }

    this.localServers = [ipv4Server]
    this.port = boundPort

    // Opportunistically bind a companion IPv6 loopback listener on the same port
    // so browsers resolving `localhost` to `::1` first also connect directly.
    const ipv6Server = createServer()
    try {
      await this.listenOnHost(ipv6Server, boundPort, '::1')
    } catch {
      await this.enqueueClose([ipv6Server])
      if (this.isStale(generation)) {
        await this.enqueueClose([ipv4Server])
        throw new Error(
          'Failed to start OAuth callback server: listener was closed',
        )
      }
      // IPv6 loopback is optional when IPv4 loopback is already bound
      return this.port
    }

    if (this.isStale(generation)) {
      await this.enqueueClose([ipv4Server, ipv6Server])
      throw new Error(
        'Failed to start OAuth callback server: listener was closed',
      )
    }

    this.localServers.push(ipv6Server)
    return this.port
  }

  getPort(): number {
    return this.port
  }

  hasPendingResponse(): boolean {
    return this.pendingResponse !== null
  }

  async waitForAuthorization(
    state: string,
    onReady: () => Promise<void>,
  ): Promise<string> {
    return new Promise<string>((resolve, reject) => {
      this.promiseResolver = resolve
      this.promiseRejecter = reject
      this.expectedState = state
      this.startLocalListener(onReady)
    })
  }

  /**
   * Completes the OAuth flow by redirecting the user's browser to a success page.
   * Different success pages are shown based on the granted scopes.
   * @param scopes The OAuth scopes that were granted
   * @param customHandler Optional custom handler to serve response instead of redirecting
   */
  handleSuccessRedirect(
    scopes: string[],
    customHandler?: (res: ServerResponse, scopes: string[]) => void,
  ): void {
    if (!this.pendingResponse) return

    // If custom handler provided, use it instead of default redirect
    if (customHandler) {
      customHandler(this.pendingResponse, scopes)
      this.pendingResponse = null
      logEvent('tengu_oauth_automatic_redirect', { custom_handler: true })
      return
    }

    // Default behavior: Choose success page based on granted permissions
    const successUrl = shouldUseClaudeAIAuth(scopes)
      ? getOauthConfig().CLAUDEAI_SUCCESS_URL
      : getOauthConfig().CONSOLE_SUCCESS_URL

    // Send browser to success page
    this.pendingResponse.writeHead(302, { Location: successUrl })
    this.pendingResponse.end()
    this.pendingResponse = null

    logEvent('tengu_oauth_automatic_redirect', {})
  }

  /**
   * Handles error case by sending a redirect to the appropriate success page with an error indicator,
   * ensuring the browser flow is completed properly.
   */
  handleErrorRedirect(): void {
    if (!this.pendingResponse) return

    // TODO: swap to a different url once we have an error page
    const errorUrl = getOauthConfig().CLAUDEAI_SUCCESS_URL

    // Send browser to error page
    this.pendingResponse.writeHead(302, { Location: errorUrl })
    this.pendingResponse.end()
    this.pendingResponse = null

    logEvent('tengu_oauth_automatic_redirect_error', {})
  }

  private startLocalListener(onReady: () => Promise<void>): void {
    // Servers are already created and listening, just set up handlers
    const onRequest = this.handleRedirect.bind(this)
    const onError = this.handleError.bind(this)
    for (const server of this.localServers) {
      server.on('request', onRequest)
      server.on('error', onError)
    }

    // Server is already listening, so we can call onReady immediately
    void onReady()
  }

  private handleRedirect(req: IncomingMessage, res: ServerResponse): void {
    const parsedUrl = new URL(
      req.url || '',
      `http://${req.headers.host || 'localhost'}`,
    )

    if (parsedUrl.pathname !== this.callbackPath) {
      res.writeHead(404)
      res.end()
      return
    }

    const authCode = parsedUrl.searchParams.get('code') ?? undefined
    const state = parsedUrl.searchParams.get('state') ?? undefined

    this.validateAndRespond(authCode, state, res)
  }

  private validateAndRespond(
    authCode: string | undefined,
    state: string | undefined,
    res: ServerResponse,
  ): void {
    if (!authCode) {
      res.writeHead(400)
      res.end('Authorization code not found')
      this.reject(new Error('No authorization code received'))
      return
    }

    if (state !== this.expectedState) {
      res.writeHead(400)
      res.end('Invalid state parameter')
      this.reject(new Error('Invalid state parameter'))
      return
    }

    // Store the response for later redirect
    this.pendingResponse = res

    this.resolve(authCode)
  }

  private handleError(err: Error): void {
    logError(err)
    this.close()
    this.reject(err)
  }

  private resolve(authorizationCode: string): void {
    if (this.promiseResolver) {
      this.promiseResolver(authorizationCode)
      this.promiseResolver = null
      this.promiseRejecter = null
    }
  }

  private reject(error: Error): void {
    if (this.promiseRejecter) {
      this.promiseRejecter(error)
      this.promiseResolver = null
      this.promiseRejecter = null
    }
  }

  close(): void {
    this.lifecycleGeneration += 1
    const servers = this.detachBoundServers()
    void this.enqueueClose(servers)
  }
}
