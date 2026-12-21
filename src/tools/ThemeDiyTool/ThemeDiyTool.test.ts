import { afterEach, describe, expect, it } from 'bun:test'
import { ThemeDiyTool } from './ThemeDiyTool.js'
import { themeDiyInputSchema } from './schema.js'
import { isDesktopThemeDiyAvailable } from './gate.js'

describe('ThemeDiyTool', () => {
  const prevServer = process.env.CC_HAHA_DESKTOP_SERVER_URL
  const prevToken = process.env.CC_HAHA_SESSION_COLLABORATION_TOKEN
  const prevSession = process.env.CC_HAHA_SESSION_ID

  afterEach(() => {
    if (prevServer === undefined) delete process.env.CC_HAHA_DESKTOP_SERVER_URL
    else process.env.CC_HAHA_DESKTOP_SERVER_URL = prevServer
    if (prevToken === undefined) delete process.env.CC_HAHA_SESSION_COLLABORATION_TOKEN
    else process.env.CC_HAHA_SESSION_COLLABORATION_TOKEN = prevToken
    if (prevSession === undefined) delete process.env.CC_HAHA_SESSION_ID
    else process.env.CC_HAHA_SESSION_ID = prevSession
  })

  it('exposes ThemeDiy with alwaysLoad and read-only inspect semantics', () => {
    expect(ThemeDiyTool.name).toBe('ThemeDiy')
    expect(ThemeDiyTool.alwaysLoad).toBe(true)
    expect(ThemeDiyTool.isReadOnly({ action: 'inspect' })).toBe(true)
    expect(ThemeDiyTool.isReadOnly({ action: 'preview', baseGround: 'dark', tokens: { '--cc-bg': '#101018' } })).toBe(false)
  })

  it('gates availability on desktop session bridge env vars', () => {
    delete process.env.CC_HAHA_DESKTOP_SERVER_URL
    delete process.env.CC_HAHA_SESSION_COLLABORATION_TOKEN
    delete process.env.CC_HAHA_SESSION_ID
    expect(isDesktopThemeDiyAvailable()).toBe(false)

    process.env.CC_HAHA_DESKTOP_SERVER_URL = 'http://127.0.0.1:3456'
    process.env.CC_HAHA_SESSION_COLLABORATION_TOKEN = 'test-token'
    process.env.CC_HAHA_SESSION_ID = 'test-session'
    expect(isDesktopThemeDiyAvailable()).toBe(true)
  })

  it('validates discriminated union actions strictly', () => {
    const ok = themeDiyInputSchema.safeParse({
      action: 'preview',
      name: 'Nord Night',
      baseGround: 'dark',
      tokens: { '--cc-bg': '#1E2430', '--cc-ac': '#88C0D0' },
      patch: false,
    })
    expect(ok.success).toBe(true)

    const bad = themeDiyInputSchema.safeParse({
      action: 'preview',
      windowBackground: 'not-a-hex',
    })
    expect(bad.success).toBe(false)
  })
})
