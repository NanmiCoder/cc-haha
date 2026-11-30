import { afterEach, describe, expect, it } from 'vitest'
import { OAuthLocalRelayManager } from './oauthLocalRelay'

describe('OAuthLocalRelayManager', () => {
  const manager = new OAuthLocalRelayManager()

  afterEach(() => {
    manager.disposeAll()
  })

  it('captures a loopback OAuth redirect and closes the temporary listener immediately', async () => {
    const started = await manager.start({ callbackPath: '/auth/callback', preferredPort: 0 })
    expect(started.port).toBeGreaterThan(0)
    expect(started.redirectUri).toBe(`http://localhost:${started.port}/auth/callback`)

    const waitPromise = manager.wait(started.relayId, 5_000)

    const res = await fetch(`http://127.0.0.1:${started.port}/auth/callback?code=code-abc&state=state-xyz`)
    expect(res.status).toBe(200)
    expect(await res.text()).toContain('Authorization Received')

    const result = await waitPromise
    expect(result.ok).toBe(true)
    if (result.ok) {
      expect(result.code).toBe('code-abc')
      expect(result.state).toBe('state-xyz')
    }
  })

  it('resolves cleanly when cancelled', async () => {
    const started = await manager.start({ callbackPath: '/callback' })
    const waitPromise = manager.wait(started.relayId, 5_000)
    manager.cancel(started.relayId)
    const result = await waitPromise
    expect(result).toEqual({ ok: false, error: 'Cancelled' })
  })

  it('closes an existing relay on the same preferredPort before re-binding and enforces max active relays', async () => {
    const first = await manager.start({ callbackPath: '/auth/callback', preferredPort: 0 })
    const firstWait = manager.wait(first.relayId, 5_000)

    // Re-binding the exact same preferredPort evicts the first listener instead of EADDRINUSE
    const second = await manager.start({ callbackPath: '/auth/callback', preferredPort: first.port })
    expect(second.port).toBe(first.port)
    expect(await firstWait).toEqual({ ok: false, error: 'Cancelled' })

    // Starting > 4 concurrent relays automatically evicts the oldest relay
    const secondWait = manager.wait(second.relayId, 5_000)
    await manager.start({ callbackPath: '/callback' })
    await manager.start({ callbackPath: '/callback' })
    await manager.start({ callbackPath: '/callback' })
    await manager.start({ callbackPath: '/callback' })
    expect(await secondWait).toEqual({ ok: false, error: 'Cancelled' })
  })
})
