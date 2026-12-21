import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  api,
  ApiError,
  apiGetBlob,
  ApiResponseParseError,
  getApiUrl,
  getDefaultBaseUrl,
  rawRecordDiagnosticEvent,
  setAuthToken,
  setBaseUrl,
} from './client'
import { browserHost } from '../lib/desktopHost/browserHost'

describe('api diagnostics reporting', () => {
  it('passes cache bypass to fetch for an explicit image retry while keeping authentication', async () => {
    setBaseUrl('http://127.0.0.1:3456')
    setAuthToken('fixture-image-token')
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('png', { status: 200 }))
    await apiGetBlob('/preview-fs/s1/late.png', { cache: 'no-store' })
    expect(fetchMock).toHaveBeenCalledWith('http://127.0.0.1:3456/preview-fs/s1/late.png', expect.objectContaining({
      cache: 'no-store',
      headers: expect.objectContaining({ Authorization: 'Bearer fixture-image-token' }),
    }))
  })
  afterEach(() => {
    window.history.replaceState({}, '', '/')
    vi.useRealTimers()
    setAuthToken(null)
    setBaseUrl(getDefaultBaseUrl())
    Reflect.deleteProperty(window, 'desktopHost')
    vi.restoreAllMocks()
  })

  it('never uploads public pairing material or errors to desktop diagnostics', async () => {
    window.history.replaceState({}, '', '/remote#pair=fixture-secret')
    const fetchMock = vi.spyOn(globalThis, 'fetch')
    await rawRecordDiagnosticEvent({ type: 'error', summary: 'fixture', details: { url: window.location.href } })
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('recovers a desktop GET after the sidecar restarts on a new port', async () => {
    const firstUrl = 'http://127.0.0.1:49231'
    const recoveredUrl = 'http://127.0.0.1:49232'
    const getServerUrl = vi.fn().mockResolvedValue(recoveredUrl)
    window.desktopHost = {
      ...browserHost,
      kind: 'electron',
      isDesktop: true,
      runtime: {
        ...browserHost.runtime,
        getServerUrl,
      },
    }
    setBaseUrl(firstUrl)
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation((input) => {
      const url = String(input)
      if (url === `${firstUrl}/api/sessions/session-1/messages`) {
        return Promise.reject(new TypeError('Failed to fetch'))
      }
      if (url === `${recoveredUrl}/api/sessions/session-1/messages`) {
        return Promise.resolve(Response.json({ messages: [] }))
      }
      return Promise.resolve(new Response(null, { status: 204 }))
    })

    await expect(api.get('/api/sessions/session-1/messages')).resolves.toEqual({ messages: [] })

    expect(getServerUrl).toHaveBeenCalledTimes(1)
    expect(fetchMock).toHaveBeenCalledTimes(2)
    expect(fetchMock.mock.calls.map(([url]) => String(url))).toEqual([
      `${firstUrl}/api/sessions/session-1/messages`,
      `${recoveredUrl}/api/sessions/session-1/messages`,
    ])
  })

  it('times out a GET while desktop server recovery is still pending', async () => {
    let releaseRecovery!: (url: string) => void
    const getServerUrl = vi.fn(() => new Promise<string>(resolve => { releaseRecovery = resolve }))
    window.desktopHost = {
      ...browserHost,
      kind: 'electron',
      isDesktop: true,
      runtime: { ...browserHost.runtime, getServerUrl },
    }
    vi.spyOn(globalThis, 'fetch').mockRejectedValue(new TypeError('Failed to fetch'))

    try {
      await expect(api.get('/api/scheduled-tasks', { timeout: 20 }))
        .rejects.toThrow('Request timed out')
      expect(getServerUrl).toHaveBeenCalledTimes(1)
    } finally {
      releaseRecovery('http://127.0.0.1:49232')
      await Promise.resolve()
      await Promise.resolve()
    }
  })

  it('does not replay a desktop mutation after a transport failure', async () => {
    const getServerUrl = vi.fn().mockResolvedValue('http://127.0.0.1:49232')
    window.desktopHost = {
      ...browserHost,
      kind: 'electron',
      isDesktop: true,
      runtime: {
        ...browserHost.runtime,
        getServerUrl,
      },
    }
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation((input) => {
      if (String(input).endsWith('/api/providers/test')) {
        return Promise.reject(new TypeError('Failed to fetch'))
      }
      return Promise.resolve(new Response(null, { status: 204 }))
    })

    await expect(api.post('/api/providers/test', { value: 'once' })).rejects.toThrow('Failed to fetch')

    expect(getServerUrl).not.toHaveBeenCalled()
    expect(fetchMock.mock.calls.filter(([url]) => String(url).endsWith('/api/providers/test')))
      .toHaveLength(1)
  })

  it('coalesces recovery when concurrent desktop GETs observe the same sidecar exit', async () => {
    const firstUrl = 'http://127.0.0.1:49241'
    const recoveredUrl = 'http://127.0.0.1:49242'
    let releaseRecovery!: (url: string) => void
    const getServerUrl = vi.fn(() => new Promise<string>(resolve => {
      releaseRecovery = resolve
    }))
    window.desktopHost = {
      ...browserHost,
      kind: 'electron',
      isDesktop: true,
      runtime: {
        ...browserHost.runtime,
        getServerUrl,
      },
    }
    setBaseUrl(firstUrl)
    vi.spyOn(globalThis, 'fetch').mockImplementation((input) => {
      const url = String(input)
      if (url.startsWith(firstUrl)) return Promise.reject(new TypeError('Failed to fetch'))
      return Promise.resolve(Response.json({ url }))
    })

    const firstRequest = api.get<{ url: string }>('/api/sessions/session-1/messages')
    const secondRequest = api.get<{ url: string }>('/api/sessions/session-2/messages')
    await vi.waitFor(() => expect(getServerUrl).toHaveBeenCalledTimes(1))
    releaseRecovery(recoveredUrl)

    await expect(Promise.all([firstRequest, secondRequest])).resolves.toEqual([
      { url: `${recoveredUrl}/api/sessions/session-1/messages` },
      { url: `${recoveredUrl}/api/sessions/session-2/messages` },
    ])
    expect(getServerUrl).toHaveBeenCalledTimes(1)
  })

  it('does not send Authorization for default local requests', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch')
    fetchMock.mockResolvedValueOnce(new Response(JSON.stringify({ ok: true }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    }))

    await api.get('/api/status')

    const [, init] = fetchMock.mock.calls[0]!
    expect((init as RequestInit).headers).toMatchObject({
      'Content-Type': 'application/json',
    })
    expect((init as RequestInit & { headers?: Record<string, string> }).headers?.Authorization).toBeUndefined()
  })

  it('resolves relative asset URLs against the configured API base URL', () => {
    setBaseUrl('http://127.0.0.1:49237')

    expect(getApiUrl('/api/open-targets/icons/finder')).toBe(
      'http://127.0.0.1:49237/api/open-targets/icons/finder',
    )
    expect(getApiUrl('https://example.com/icon.png')).toBe('https://example.com/icon.png')
  })

  it('adds Authorization when an H5 token is configured', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch')
    fetchMock.mockResolvedValueOnce(new Response(JSON.stringify({ ok: true }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    }))

    setAuthToken('h5_x')
    await api.get('/api/status')

    const [, init] = fetchMock.mock.calls[0]!
    expect((init as RequestInit & { headers?: Record<string, string> }).headers).toMatchObject({
      Authorization: 'Bearer h5_x',
    })
  })

  it('reports non-diagnostics API failures without request bodies', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch')
    fetchMock
      .mockResolvedValueOnce(new Response(JSON.stringify({ message: 'Nope' }), {
        status: 500,
        headers: { 'Content-Type': 'application/json' },
      }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }))

    await expect(api.post('/api/providers/test', { apiKey: 'sk-should-not-report' })).rejects.toThrow('Nope')

    expect(fetchMock).toHaveBeenCalledTimes(2)
    const diagnosticCall = fetchMock.mock.calls[1]
    expect(diagnosticCall).toBeDefined()
    const [diagnosticUrl, diagnosticInit] = diagnosticCall!
    expect(String(diagnosticUrl)).toContain('/api/diagnostics/events')
    const body = JSON.parse(String((diagnosticInit as RequestInit).body))
    expect(body.type).toBe('client_api_request_failed')
    expect(body.details.path).toBe('/api/providers/test')
    expect(JSON.stringify(body)).not.toContain('sk-should-not-report')
  })

  it('does not leak the H5 token in diagnostics payloads', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch')
    fetchMock
      .mockResolvedValueOnce(new Response(JSON.stringify({ message: 'Unauthorized' }), {
        status: 401,
        headers: { 'Content-Type': 'application/json' },
      }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }))

    setAuthToken('h5_super_secret')

    await expect(api.get('/api/status')).rejects.toThrow('Unauthorized')

    const [, diagnosticInit] = fetchMock.mock.calls[1]!
    const body = JSON.parse(String((diagnosticInit as RequestInit).body))
    expect(JSON.stringify(body)).not.toContain('h5_super_secret')
  })

  it('does not recursively report diagnostics endpoint failures', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch')
    fetchMock.mockResolvedValueOnce(new Response(JSON.stringify({ message: 'diagnostics down' }), {
      status: 500,
      headers: { 'Content-Type': 'application/json' },
    }))

    await expect(api.get('/api/diagnostics/status')).rejects.toThrow('diagnostics down')

    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('propagates caller cancellation without reporting an API failure', async () => {
    const controller = new AbortController()
    const getServerUrl = vi.fn().mockResolvedValue('http://127.0.0.1:49252')
    window.desktopHost = {
      ...browserHost,
      kind: 'electron',
      isDesktop: true,
      runtime: {
        ...browserHost.runtime,
        getServerUrl,
      },
    }
    const fetchMock = vi.spyOn(globalThis, 'fetch')
    fetchMock.mockImplementation((_url, init) => new Promise<Response>((_, reject) => {
      init?.signal?.addEventListener('abort', () => {
        reject(new DOMException('The operation was aborted.', 'AbortError'))
      })
    }))

    const request = api.get('/api/scheduled-tasks/runs/run-1', {
      signal: controller.signal,
    })
    controller.abort()

    await expect(request).rejects.toMatchObject({ name: 'AbortError' })
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(getServerUrl).not.toHaveBeenCalled()
  })

  it('defaults local API requests to a 120 second timeout', async () => {
    vi.useFakeTimers()
    const fetchMock = vi.spyOn(globalThis, 'fetch')
    fetchMock.mockImplementation((url: string | URL | Request, init?: RequestInit) => {
      if (String(url).endsWith('/api/slow')) {
        return new Promise<Response>((_, reject) => {
          init?.signal?.addEventListener('abort', () => {
            reject(new DOMException('The operation was aborted.', 'AbortError'))
          })
        })
      }

      return Promise.resolve({
        arrayBuffer: () => Promise.resolve(new ArrayBuffer(0)),
      } as Response)
    })

    const request = expect(api.get('/api/slow')).rejects.toThrow('Request timed out after 120s')

    await vi.advanceTimersByTimeAsync(120_000)
    await request

    expect(fetchMock).toHaveBeenCalledTimes(2)
    const [, diagnosticInit] = fetchMock.mock.calls[1]!
    const body = JSON.parse(String((diagnosticInit as RequestInit).body))
    expect(body.type).toBe('client_api_request_failed')
    expect(body.details.message).toBe('Request timed out after 120s')
  })

  it('keeps the timeout active until the response body is consumed', async () => {
    let requestSignal: AbortSignal | undefined
    let bodyReadStarted = false
    const fetchMock = vi.spyOn(globalThis, 'fetch')
    fetchMock.mockImplementation((url: string | URL | Request, init?: RequestInit) => {
      if (String(url).endsWith('/api/slow-body')) {
        requestSignal = init?.signal ?? undefined
        return Promise.resolve({
          ok: true,
          status: 200,
          headers: new Headers(),
          text: () => new Promise((_resolve, reject) => {
            bodyReadStarted = true
            requestSignal?.addEventListener('abort', () => {
              reject(new DOMException('The operation was aborted.', 'AbortError'))
            })
          }),
        } as Response)
      }

      return Promise.resolve({
        arrayBuffer: () => Promise.resolve(new ArrayBuffer(0)),
      } as Response)
    })

    await expect(api.get('/api/slow-body', { timeout: 20 })).rejects.toThrow('Request timed out after 0s')

    expect(bodyReadStarted).toBe(true)
    expect(requestSignal?.aborted).toBe(true)
  })

  it('can report raw client exceptions', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch')
    fetchMock.mockResolvedValueOnce(new Response(JSON.stringify({ ok: true }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    }))

    await rawRecordDiagnosticEvent({
      type: 'client_window_error',
      severity: 'error',
      summary: 'boom',
      details: { filename: 'App.tsx' },
    })

    expect(fetchMock).toHaveBeenCalledTimes(1)
    const call = fetchMock.mock.calls[0]
    expect(call).toBeDefined()
    const [, init] = call!
    const body = JSON.parse(String((init as RequestInit).body))
    expect(body.type).toBe('client_window_error')
  })

  it('drains diagnostics response bodies before releasing the request', async () => {
    let resolveBody!: () => void
    const bodyConsumed = new Promise<void>(resolve => {
      resolveBody = resolve
    })
    const arrayBuffer = vi.fn(async () => {
      await bodyConsumed
      return new ArrayBuffer(0)
    })
    const fetchMock = vi.spyOn(globalThis, 'fetch')
    fetchMock.mockResolvedValueOnce({ arrayBuffer } as unknown as Response)

    let settled = false
    const request = rawRecordDiagnosticEvent({
      type: 'client_window_error',
      severity: 'error',
      summary: 'drain me',
    }).then(() => {
      settled = true
    })

    await Promise.resolve()
    expect(arrayBuffer).toHaveBeenCalledTimes(1)
    expect(settled).toBe(false)

    resolveBody()
    await request
    expect(settled).toBe(true)
  })

  it('bounds raw diagnostics requests when the local server is unresponsive', async () => {
    vi.useFakeTimers()
    let signal: AbortSignal | undefined
    const fetchMock = vi.spyOn(globalThis, 'fetch')
    fetchMock.mockImplementation((_url, init) => {
      signal = init?.signal ?? undefined
      expect(signal).toBeInstanceOf(AbortSignal)
      return new Promise<Response>((resolve) => {
        signal?.addEventListener('abort', () => {
          resolve(new Response(null, { status: 503 }))
        })
      })
    })

    const request = rawRecordDiagnosticEvent({
      type: 'client_api_request_failed',
      severity: 'warn',
      summary: 'server stalled',
    })

    await vi.advanceTimersByTimeAsync(5_000)
    await request

    expect(signal?.aborted).toBe(true)
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('flags an oversized 200 body as too large without downloading it', async () => {
    let bodyRead = false
    const fetchMock = vi.spyOn(globalThis, 'fetch')
    fetchMock.mockImplementation(() => Promise.resolve({
      ok: true,
      status: 200,
      headers: new Headers({
        'content-length': '541817705',
        'content-type': 'application/json',
      }),
      text: () => {
        bodyRead = true
        return Promise.resolve('')
      },
    } as unknown as Response))

    const error = await api.get('/api/sessions/huge/messages').catch((err: unknown) => err)

    expect(error).toBeInstanceOf(ApiResponseParseError)
    expect((error as ApiResponseParseError).tooLarge).toBe(true)
    expect((error as ApiResponseParseError).bytes).toBe(541_817_705)
    // Reading it would only burn memory: this runtime cannot make a string
    // that long, so the answer is already known.
    expect(bodyRead).toBe(false)
  })

  it('reports a truncated 200 body with byte counts instead of a bare SyntaxError', async () => {
    const truncated = '{"messages":['
    const fetchMock = vi.spyOn(globalThis, 'fetch')
    fetchMock.mockResolvedValue(new Response(truncated, {
      status: 200,
      headers: { 'content-type': 'application/json' },
    }))

    const error = await api.get('/api/sessions/truncated/messages').catch((err: unknown) => err)

    expect(error).toBeInstanceOf(ApiResponseParseError)
    expect((error as ApiResponseParseError).tooLarge).toBe(false)
    expect((error as ApiResponseParseError).readChars).toBe(truncated.length)

    const diagnosticCall = fetchMock.mock.calls.find(
      ([url]) => String(url).endsWith('/api/diagnostics/events'),
    )
    const details = JSON.parse(String((diagnosticCall?.[1] as RequestInit | undefined)?.body)).details
    expect(details.readChars).toBe(truncated.length)
    expect(details.contentType).toBe('application/json')
  })

  it('records responseReadMs in failure diagnostics when a request times out while reading the body', async () => {
    vi.useFakeTimers()
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation((input, init) => {
      if (String(input).endsWith('/api/diagnostics/events')) {
        return Promise.resolve(new Response(null, { status: 204 }))
      }
      const signal = init?.signal
      return Promise.resolve({
        ok: true,
        status: 200,
        headers: new Headers({ 'content-type': 'application/json' }),
        text: () => new Promise<string>((_resolve, reject) => {
          signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')))
        }),
      } as unknown as Response)
    })

    const pending = api.get('/api/sessions/stalled/messages', { timeout: 500 }).catch((err: unknown) => err)
    await vi.advanceTimersByTimeAsync(500)
    const error = await pending

    expect(error).toBeInstanceOf(Error)
    expect((error as Error).message).toContain('timed out')
    const diagnosticCall = fetchMock.mock.calls.find(
      ([url]) => String(url).endsWith('/api/diagnostics/events'),
    )
    const details = JSON.parse(String((diagnosticCall?.[1] as RequestInit | undefined)?.body)).details
    expect(details.responseReadMs).toBeGreaterThanOrEqual(400)
  })

  it('preserves status, raw body, and read timing for a non-JSON 502 error response', async () => {
    const html = '<html><body>502 Bad Gateway</body></html>'
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation((input) => {
      if (String(input).endsWith('/api/diagnostics/events')) {
        return Promise.resolve(new Response(null, { status: 204 }))
      }
      return Promise.resolve(new Response(html, {
        status: 502,
        headers: { 'content-type': 'text/html' },
      }))
    })

    const error = await api.get('/api/sessions/html-502/messages').catch((err: unknown) => err)

    expect(error).toBeInstanceOf(ApiError)
    expect((error as ApiError).status).toBe(502)
    expect((error as ApiError).body).toBe(html)
    expect((error as ApiError).message).toBe(html)

    const diagnosticCall = fetchMock.mock.calls.find(
      ([url]) => String(url).endsWith('/api/diagnostics/events'),
    )
    const details = JSON.parse(String((diagnosticCall?.[1] as RequestInit | undefined)?.body)).details
    expect(details.status).toBe(502)
    expect(details.response).toBe(html)
    expect(details.responseChars).toBe(html.length)
    expect(details.responseReadMs).toBeGreaterThanOrEqual(0)
  })

  it('preserves status, raw body, and read timing for a truncated JSON 500 error response', async () => {
    const truncated = '{"message":"upstream cut off'
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation((input) => {
      if (String(input).endsWith('/api/diagnostics/events')) {
        return Promise.resolve(new Response(null, { status: 204 }))
      }
      return Promise.resolve(new Response(truncated, {
        status: 500,
        headers: { 'content-type': 'application/json' },
      }))
    })

    const error = await api.get('/api/sessions/truncated-500/messages').catch((err: unknown) => err)

    expect(error).toBeInstanceOf(ApiError)
    expect((error as ApiError).status).toBe(500)
    expect((error as ApiError).body).toBe(truncated)
    expect((error as ApiError).message).toBe(truncated)

    const diagnosticCall = fetchMock.mock.calls.find(
      ([url]) => String(url).endsWith('/api/diagnostics/events'),
    )
    const details = JSON.parse(String((diagnosticCall?.[1] as RequestInit | undefined)?.body)).details
    expect(details.status).toBe(500)
    expect(details.response).toBe(truncated)
    expect(details.responseChars).toBe(truncated.length)
    expect(details.responseReadMs).toBeGreaterThanOrEqual(0)
  })

  it('parses a valid JSON 404 error response and records read timing', async () => {
    const payload = { message: 'Session not found' }
    const raw = JSON.stringify(payload)
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation((input) => {
      if (String(input).endsWith('/api/diagnostics/events')) {
        return Promise.resolve(new Response(null, { status: 204 }))
      }
      return Promise.resolve(new Response(raw, {
        status: 404,
        headers: { 'content-type': 'application/json' },
      }))
    })

    const error = await api.get('/api/sessions/json-404/messages').catch((err: unknown) => err)

    expect(error).toBeInstanceOf(ApiError)
    expect((error as ApiError).status).toBe(404)
    expect((error as ApiError).body).toEqual(payload)
    expect((error as ApiError).message).toBe('Session not found')

    const diagnosticCall = fetchMock.mock.calls.find(
      ([url]) => String(url).endsWith('/api/diagnostics/events'),
    )
    const details = JSON.parse(String((diagnosticCall?.[1] as RequestInit | undefined)?.body)).details
    expect(details.status).toBe(404)
    expect(details.response).toEqual(payload)
    expect(details.responseChars).toBe(raw.length)
    expect(details.responseReadMs).toBeGreaterThanOrEqual(0)
  })

  it('keeps the fallback message for an empty 504 error response and records read timing', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation((input) => {
      if (String(input).endsWith('/api/diagnostics/events')) {
        return Promise.resolve(new Response(null, { status: 204 }))
      }
      return Promise.resolve(new Response('', { status: 504 }))
    })

    const error = await api.get('/api/sessions/empty-504/messages').catch((err: unknown) => err)

    expect(error).toBeInstanceOf(ApiError)
    expect((error as ApiError).status).toBe(504)
    expect((error as ApiError).body).toBe('')
    expect((error as ApiError).message).toBe('API error 504')

    const diagnosticCall = fetchMock.mock.calls.find(
      ([url]) => String(url).endsWith('/api/diagnostics/events'),
    )
    const details = JSON.parse(String((diagnosticCall?.[1] as RequestInit | undefined)?.body)).details
    expect(details.status).toBe(504)
    expect(details.response).toBe('')
    expect(details.responseChars).toBe(0)
    expect(details.responseReadMs).toBeGreaterThanOrEqual(0)
  })

  it('measures responseReadMs while reading a non-ok error body', async () => {
    vi.useFakeTimers()
    const body = '<html>delayed 502</html>'
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation((input) => {
      if (String(input).endsWith('/api/diagnostics/events')) {
        return Promise.resolve(new Response(null, { status: 204 }))
      }
      return Promise.resolve({
        ok: false,
        status: 502,
        headers: new Headers({ 'content-type': 'text/html' }),
        text: () => new Promise<string>((resolve) => {
          setTimeout(() => resolve(body), 80)
        }),
      } as unknown as Response)
    })

    const pending = api.get('/api/sessions/slow-502/messages').catch((err: unknown) => err)
    await vi.advanceTimersByTimeAsync(80)
    const error = await pending

    expect(error).toBeInstanceOf(ApiError)
    expect((error as ApiError).status).toBe(502)
    expect((error as ApiError).body).toBe(body)

    const diagnosticCall = fetchMock.mock.calls.find(
      ([url]) => String(url).endsWith('/api/diagnostics/events'),
    )
    const details = JSON.parse(String((diagnosticCall?.[1] as RequestInit | undefined)?.body)).details
    expect(details.status).toBe(502)
    expect(details.responseChars).toBe(body.length)
    expect(details.responseReadMs).toBeGreaterThanOrEqual(70)
  })
})
