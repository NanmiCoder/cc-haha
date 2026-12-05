import { describe, expect, it } from 'vitest'
import {
  LOCAL_SERVER_PROFILE_ID,
  isInsecurePublicHttpServerUrl,
  isServerConnectionTestInput,
  isServerPairingClaimInput,
  isServerProfileDeleteInput,
  isServerProfileSaveInput,
  isServerProfileSwitchInput,
  normalizeServerProfileUrl,
  parseServerConnectInput,
} from './serverProfileConfiguration'

describe('serverProfileConfiguration', () => {
  it('normalizes valid http/https server URLs and rejects invalid schemes, credentials, queries, or hashes', () => {
    expect(normalizeServerProfileUrl('https://code.example.com/')).toBe('https://code.example.com')
    expect(normalizeServerProfileUrl('http://100.80.1.2:3456///')).toBe('http://100.80.1.2:3456')
    expect(normalizeServerProfileUrl('ws://127.0.0.1:3456')).toBeNull()
    expect(normalizeServerProfileUrl('https://user:pass@code.example.com')).toBeNull()
    expect(normalizeServerProfileUrl('https://code.example.com?token=1')).toBeNull()
    expect(normalizeServerProfileUrl('https://code.example.com#frag')).toBeNull()
  })

  it('flags cleartext HTTP only on non-private/non-tailnet hosts', () => {
    expect(isInsecurePublicHttpServerUrl('https://code.example.com')).toBe(false)
    expect(isInsecurePublicHttpServerUrl('http://127.0.0.1:3456')).toBe(false)
    expect(isInsecurePublicHttpServerUrl('http://localhost:3456')).toBe(false)
    expect(isInsecurePublicHttpServerUrl('http://192.168.1.20:3456')).toBe(false)
    expect(isInsecurePublicHttpServerUrl('http://10.0.0.8:3456')).toBe(false)
    expect(isInsecurePublicHttpServerUrl('http://172.20.0.3:3456')).toBe(false)
    expect(isInsecurePublicHttpServerUrl('http://100.90.12.34:3456')).toBe(false)
    expect(isInsecurePublicHttpServerUrl('http://ubuntu-box.local:3456')).toBe(false)
    expect(isInsecurePublicHttpServerUrl('http://dev.tailnet.ts.net:3456')).toBe(false)
    expect(isInsecurePublicHttpServerUrl('http://203.0.113.42:3456')).toBe(true)
    expect(isInsecurePublicHttpServerUrl('http://code.example.com')).toBe(true)
  })

  it('strictly validates IPC payloads for save, delete, switch, and testConnection', () => {
    expect(
      isServerProfileSaveInput({
        name: 'Ubuntu Cloud',
        baseUrl: 'https://code.example.com',
        token: 'cch_srv_secret_token_1234',
        defaultWorkDir: '/workspace',
      }),
    ).toBe(true)
    expect(
      isServerProfileSaveInput({
        id: LOCAL_SERVER_PROFILE_ID,
        name: 'Override local',
        baseUrl: 'https://code.example.com',
      }),
    ).toBe(false)
    expect(
      isServerProfileSaveInput({
        name: 'Ubuntu',
        baseUrl: 'https://code.example.com',
        extraField: true,
      }),
    ).toBe(false)

    expect(isServerProfileDeleteInput({ id: 'srv-1234' })).toBe(true)
    expect(isServerProfileDeleteInput({ id: LOCAL_SERVER_PROFILE_ID })).toBe(false)

    expect(
      isServerProfileSwitchInput({
        profileId: 'srv-1234',
        localSidecarPolicy: 'keep',
      }),
    ).toBe(true)
    expect(
      isServerProfileSwitchInput({
        profileId: 'srv-1234',
        localSidecarPolicy: 'force-kill',
      }),
    ).toBe(false)

    expect(
      isServerConnectionTestInput({
        baseUrl: 'https://code.example.com',
        token: 'cch_srv_123456',
      }),
    ).toBe(true)
    expect(isServerConnectionTestInput({ baseUrl: 'ftp://invalid.example' })).toBe(false)

    expect(
      isServerPairingClaimInput({
        baseUrl: 'http://192.168.1.50:3456',
        code: 'ABCD-EFGH-JKLM-NPQR',
        deviceName: 'MacBook Pro',
      }),
    ).toBe(true)
    expect(isServerPairingClaimInput({ baseUrl: 'http://192.168.1.50:3456', code: 'ab' })).toBe(false)
  })

  it('parses cchaha:// connect URIs, fragment URLs, and multi-line terminal snippets', () => {
    expect(
      parseServerConnectInput(
        'cchaha://connect?url=http%3A%2F%2F192.168.1.50%3A3456&name=Ubuntu+Box&workdir=%2Fworkspace#pair=ABCD-EFGH-JKLM-NPQR',
      ),
    ).toEqual({
      baseUrl: 'http://192.168.1.50:3456',
      name: 'Ubuntu Box',
      defaultWorkDir: '/workspace',
      pairCode: 'ABCD-EFGH-JKLM-NPQR',
    })

    expect(
      parseServerConnectInput(
        'http://100.80.1.2:3456#token=cch_srv_abcdefghijklmnopqrstuvwxyz',
      ),
    ).toEqual({
      baseUrl: 'http://100.80.1.2:3456',
      token: 'cch_srv_abcdefghijklmnopqrstuvwxyz',
    })

    expect(
      parseServerConnectInput(
        '[LAN] http://192.168.1.50:3456\nToken: cch_srv_0123456789abcdef0123456789',
      ),
    ).toEqual({
      baseUrl: 'http://192.168.1.50:3456',
      token: 'cch_srv_0123456789abcdef0123456789',
    })

    expect(parseServerConnectInput('http://192.168.1.50:3456')).toBeNull()
  })
})
