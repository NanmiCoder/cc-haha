import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import * as fs from 'node:fs/promises'
import * as os from 'node:os'
import * as path from 'node:path'
import { ServerAdminAuthService } from './serverAdminAuthService.js'
import {
  SERVER_PUBLIC_URL_ENV,
  ServerPairingService,
  ServerWsTicketService,
  buildServerConnectUri,
  collectReachableServerAddresses,
  hasOnlyPrivateOrContainerAddresses,
  normalizePairingCode,
  normalizePublicServerUrl,
  resolveConfiguredPublicServerUrl,
} from './serverPairingService.js'

describe('ServerPairingService', () => {
  let tempRoot: string
  let env: NodeJS.ProcessEnv
  let authService: ServerAdminAuthService

  beforeEach(async () => {
    tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'cc-haha-pairing-'))
    env = {
      ...process.env,
      CLAUDE_CONFIG_DIR: path.join(tempRoot, '.claude'),
    }
    delete env.CC_HAHA_SERVER_ADMIN_TOKEN
    authService = new ServerAdminAuthService(env)
  })

  afterEach(async () => {
    await fs.rm(tempRoot, { recursive: true, force: true })
  })

  test('creates a single-use pairing code that exchanges for a valid named admin token', async () => {
    let clock = 1_700_000_000_000
    const pairing = new ServerPairingService({ now: () => clock })
    const created = pairing.createPairingCode({ ttlMs: 300_000 })

    expect(created.code).toMatch(/^[2-9A-HJ-NP-Z]{4}-[2-9A-HJ-NP-Z]{4}-[2-9A-HJ-NP-Z]{4}-[2-9A-HJ-NP-Z]{4}$/)
    expect(pairing.hasActivePairing()).toBe(true)

    // Accepts lowercase and stripped dashes
    const claim = await pairing.claimPairingCode(
      { code: created.code.toLowerCase().replace(/-/g, ' '), deviceName: 'MacBook Pro' },
      authService,
    )
    expect(claim.ok).toBe(true)
    if (!claim.ok) throw new Error('expected claim success')
    expect(claim.token).toMatch(/^cch_srv_/)
    expect(claim.record.name).toBe('MacBook Pro')
    expect(await authService.validateToken(claim.token)).toBe(true)

    // Single-use: second claim fails immediately
    expect(pairing.hasActivePairing()).toBe(false)
    const replay = await pairing.claimPairingCode({ code: created.code }, authService)
    expect(replay.ok).toBe(false)
    if (!replay.ok) {
      expect(replay.code).toBe('PAIRING_NOT_ACTIVE')
    }
  })

  test('expires pairing code after TTL and locks out after 5 invalid attempts', async () => {
    let clock = 1_700_000_000_000
    const pairing = new ServerPairingService({ now: () => clock })
    const created = pairing.createPairingCode({ ttlMs: 60_000 })

    clock += 61_000
    expect(pairing.hasActivePairing()).toBe(false)
    const expired = await pairing.claimPairingCode({ code: created.code }, authService)
    expect(expired.ok).toBe(false)

    // New code locks out after 5 wrong guesses
    const fresh = pairing.createPairingCode({ ttlMs: 60_000 })
    for (let i = 0; i < 4; i += 1) {
      const attempt = await pairing.claimPairingCode({ code: 'AAAA-BBBB-CCCC-DDDD' }, authService)
      expect(attempt.ok).toBe(false)
      if (!attempt.ok) expect(attempt.status).toBe(401)
    }
    const fifth = await pairing.claimPairingCode({ code: 'AAAA-BBBB-CCCC-DDDD' }, authService)
    expect(fifth.ok).toBe(false)
    if (!fifth.ok) {
      expect(fifth.status).toBe(429)
      expect(fifth.code).toBe('PAIRING_LOCKED')
    }
    // Even the real code is now invalidated
    const afterLock = await pairing.claimPairingCode({ code: fresh.code }, authService)
    expect(afterLock.ok).toBe(false)
  })

  test('builds fragment-only connect URIs and prioritizes LAN + Tailscale addresses', () => {
    expect(normalizePairingCode(' abcd-efgh ')).toBe('ABCDEFGH')

    const uri = buildServerConnectUri({
      baseUrl: 'http://192.168.1.50:3456/',
      name: 'Mac mini',
      defaultWorkDir: '/workspace',
      pairCode: 'ABCD-EFGH-JKLM-NPQR',
    })
    expect(uri).toBe(
      'cchaha://connect?url=http%3A%2F%2F192.168.1.50%3A3456&name=Mac+mini&workdir=%2Fworkspace#pair=ABCD-EFGH-JKLM-NPQR',
    )
    expect(uri.split('#')[0]).not.toContain('ABCD-EFGH')

    const addresses = collectReachableServerAddresses(3456, {
      networkInterfaces: {
        en0: [{ address: '192.168.1.50', netmask: '255.255.255.0', family: 'IPv4', mac: '00:00:00:00:00:00', internal: false, cidr: '192.168.1.50/24' }],
        utun4: [{ address: '100.88.12.34', netmask: '255.255.255.255', family: 'IPv4', mac: '00:00:00:00:00:00', internal: false, cidr: '100.88.12.34/32' }],
        lo0: [{ address: '127.0.0.1', netmask: '255.0.0.0', family: 'IPv4', mac: '00:00:00:00:00:00', internal: true, cidr: '127.0.0.1/8' }],
      },
    })
    expect(addresses.map((a) => `${a.kind}:${a.url}`)).toEqual([
      'lan:http://192.168.1.50:3456',
      'tailscale:http://100.88.12.34:3456',
    ])
    expect(hasOnlyPrivateOrContainerAddresses(addresses)).toBe(false)

    // Docker / VPC NAT host with only private IPv4 and configured publicUrl
    const dockerInterfaces = {
      eth0: [{ address: '172.18.0.2', netmask: '255.255.0.0', family: 'IPv4' as const, mac: '00:00:00:00:00:00', internal: false, cidr: '172.18.0.2/16' }],
    }
    const dockerOnly = collectReachableServerAddresses(3456, { networkInterfaces: dockerInterfaces })
    expect(hasOnlyPrivateOrContainerAddresses(dockerOnly)).toBe(true)

    const withPublic = collectReachableServerAddresses(3456, {
      publicUrl: 'https://code.example.com/',
      networkInterfaces: dockerInterfaces,
    })
    expect(withPublic.map((a) => `${a.kind}:${a.url}`)).toEqual([
      'public:https://code.example.com',
      'lan:http://172.18.0.2:3456',
    ])
    expect(hasOnlyPrivateOrContainerAddresses(withPublic)).toBe(false)

    expect(normalizePublicServerUrl('https://code.example.com/sub/')).toBe('https://code.example.com/sub')
    expect(normalizePublicServerUrl('ftp://code.example.com')).toBeNull()
    expect(normalizePublicServerUrl('https://code.example.com?bad=1')).toBeNull()
    expect(resolveConfiguredPublicServerUrl({ [SERVER_PUBLIC_URL_ENV]: 'https://vps.example.com/' })).toBe('https://vps.example.com')
  })

  test('issues single-use short-lived WS tickets that expire and can be revoked by tokenId', () => {
    let clock = 1_700_000_000_000
    const tickets = new ServerWsTicketService({ now: () => clock })
    const issued = tickets.issueTicket({ tokenId: 'tok-1', ttlMs: 30_000 })
    expect(issued.ticket).toMatch(/^wst_/)
    expect(issued.ttlSeconds).toBe(30)

    const first = tickets.consumeTicket(issued.ticket)
    expect(first).toEqual({ valid: true, tokenId: 'tok-1' })

    // Single-use: replay is rejected
    expect(tickets.consumeTicket(issued.ticket)).toEqual({ valid: false })

    // Expiration rejects unused ticket
    const expiring = tickets.issueTicket({ tokenId: 'tok-2', ttlMs: 10_000 })
    clock += 10_001
    expect(tickets.consumeTicket(expiring.ticket)).toEqual({ valid: false })

    // Revoking tokenId invalidates outstanding unused tickets for that token
    const revocable = tickets.issueTicket({ tokenId: 'tok-3', ttlMs: 30_000 })
    tickets.revokeByTokenId('tok-3')
    expect(tickets.consumeTicket(revocable.ticket)).toEqual({ valid: false })
  })
})
