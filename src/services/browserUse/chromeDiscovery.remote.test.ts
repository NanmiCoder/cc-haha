import { afterEach, describe, expect, it } from 'bun:test'
import { EventEmitter } from 'node:events'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { ChildProcess } from 'node:child_process'
import { ChromeConnectionManager, type CdpTransport } from './chromeDiscovery'
import {
  invalidateBrowserUseConfigCache,
  loadBrowserUseConfig,
  saveBrowserUseConfig,
} from './config'

const tempDirs: string[] = []

afterEach(() => {
  invalidateBrowserUseConfigCache()
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

function makeTempConfigEnv(): NodeJS.ProcessEnv {
  const dir = mkdtempSync(join(tmpdir(), 'cch-browser-use-cfg-'))
  tempDirs.push(dir)
  return { CLAUDE_CONFIG_DIR: dir }
}

describe('Remote Browser Use config & ChromeConnectionManager', () => {
  it('persists chromeCdpUrl and autoLaunchManagedChrome in browser-use-config.json', () => {
    const env = makeTempConfigEnv()
    const saved = saveBrowserUseConfig(
      {
        enabled: true,
        managedChromeHeadless: true,
        autoLaunchManagedChrome: true,
        chromeCdpUrl: 'http://browser:9222',
      },
      { env },
    )
    expect(saved.chromeCdpUrl).toBe('http://browser:9222')
    expect(saved.autoLaunchManagedChrome).toBe(true)

    invalidateBrowserUseConfigCache()
    const loaded = loadBrowserUseConfig({ env, bypassCache: true })
    expect(loaded.chromeCdpUrl).toBe('http://browser:9222')
    expect(loaded.autoLaunchManagedChrome).toBe(true)
    expect(loaded.managedChromeHeadless).toBe(true)
  })

  it('connects to an external/sidecar CDP endpoint and rewrites containerized 127.0.0.1 ws URL host', async () => {
    const connectedUrls: string[] = []
    const fakeTransport: CdpTransport = {
      send: async <T,>(method: string): Promise<T> => {
        if (method === 'Browser.getVersion') {
          return { product: 'HeadlessChrome/136.0' } as T
        }
        return {} as T
      },
      close: async () => {},
    }

    const manager = new ChromeConnectionManager({
      platform: 'linux',
      env: makeTempConfigEnv(),
      fs: {
        existsSync: () => false,
        readFileSync: () => '',
        unlinkSync: () => {},
        mkdirSync: () => undefined,
      },
      transportFactory: async (url: string) => {
        connectedUrls.push(url)
        return fakeTransport
      },
    })

    const fetchedUrls: string[] = []
    const state = await manager.connectRemoteCdp('http://cc-haha-browser:9222', {
      lookupFn: async (hostname) => {
        expect(hostname).toBe('cc-haha-browser')
        return { address: '172.18.0.3', family: 4 }
      },
      fetchFn: (async (url: string | URL) => {
        fetchedUrls.push(String(url))
        return new Response(
          JSON.stringify({
            webSocketDebuggerUrl: 'ws://127.0.0.1:9222/devtools/browser/abc-123',
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        )
      }) as unknown as typeof fetch,
    })

    expect(state.mode).toBe('managed')
    expect(state.browserVersion).toBe('HeadlessChrome/136.0')
    expect(state.port).toBe(9222)
    // Resolves Docker DNS hostname to IP literal so Chromium HostIsValid accepts both HTTP & WS
    expect(fetchedUrls).toEqual(['http://172.18.0.3:9222/json/version'])
    expect(connectedUrls).toEqual(['ws://172.18.0.3:9222/devtools/browser/abc-123'])

    const bad = await manager.connectRemoteCdp('ftp://invalid-scheme')
    expect(bad.mode).toBe('error')
    expect(bad.error).toContain('Unsupported CDP endpoint protocol')
  })

  it('auto-enables --headless=new and container flags on headless Linux without DISPLAY', async () => {
    const env = {
      ...makeTempConfigEnv(),
      CC_HAHA_CHROME_NO_SANDBOX: '1',
    }
    const spawnedArgs: string[][] = []
    const fakeTransport: CdpTransport = {
      send: async <T,>() => ({ product: 'HeadlessChrome/136.0' } as T),
      close: async () => {},
    }

    const manager = new ChromeConnectionManager({
      platform: 'linux',
      env,
      fs: {
        existsSync: (p: string) => p === '/usr/bin/chromium' || p.endsWith('DevToolsActivePort'),
        readFileSync: () => '9444\n/devtools/browser/managed-1\n',
        unlinkSync: () => {},
        mkdirSync: () => undefined,
      },
      spawnFn: ((_bin: string, args: readonly string[]) => {
        spawnedArgs.push([...args])
        const proc = new EventEmitter() as ChildProcess
        Object.assign(proc, {
          pid: 42424,
          stderr: new EventEmitter(),
          stdout: new EventEmitter(),
          kill: () => true,
          unref: () => {},
        })
        return proc
      }) as unknown as typeof import('node:child_process').spawn,
      transportFactory: async () => fakeTransport,
    })

    const state = await manager.launchManagedChrome({ headless: false })
    expect(state.mode).toBe('managed')
    expect(spawnedArgs).toHaveLength(1)
    expect(spawnedArgs[0]).toContain('--headless=new')
    expect(spawnedArgs[0]).toContain('--disable-dev-shm-usage')
    expect(spawnedArgs[0]).toContain('--no-sandbox')
    expect(spawnedArgs[0]).toContain('--window-size=1280,800')
    expect(spawnedArgs[0]).toContain('--disable-backgrounding-occluded-windows')
    expect(spawnedArgs[0]).toContain('--disable-features=CalculateNativeWinOcclusion')
  })

  it('adds --no-sandbox for root Linux hosts and uses a non-hidden profile dir for Snap Chromium', async () => {
    const tmpHome = mkdtempSync(join(tmpdir(), 'cch-snap-home-'))
    tempDirs.push(tmpHome)
    const env = {
      HOME: tmpHome,
      CLAUDE_CONFIG_DIR: join(tmpHome, '.claude'),
    }
    const spawnedArgs: string[][] = []
    const fakeTransport: CdpTransport = {
      send: async <T,>() => ({ product: 'HeadlessChrome/136.0' } as T),
      close: async () => {},
    }

    const manager = new ChromeConnectionManager({
      platform: 'linux',
      env,
      getUid: () => 0,
      fs: {
        existsSync: (p: string) =>
          p === '/snap/bin/chromium' || p.endsWith('cc-haha-chrome-profile/DevToolsActivePort'),
        readFileSync: () => '9445\n/devtools/browser/snap-1\n',
        unlinkSync: () => {},
        mkdirSync: () => undefined,
      },
      spawnFn: ((_bin: string, args: readonly string[]) => {
        spawnedArgs.push([...args])
        const proc = new EventEmitter() as ChildProcess
        Object.assign(proc, {
          pid: 42425,
          stderr: new EventEmitter(),
          stdout: new EventEmitter(),
          kill: () => true,
          unref: () => {},
        })
        return proc
      }) as unknown as typeof import('node:child_process').spawn,
      transportFactory: async () => fakeTransport,
    })

    const state = await manager.launchManagedChrome()
    expect(state.mode).toBe('managed')
    expect(spawnedArgs).toHaveLength(1)
    expect(spawnedArgs[0]).toContain('--no-sandbox')
    const userDataArg = spawnedArgs[0]!.find((a) => a.startsWith('--user-data-dir='))
    expect(userDataArg).toBe(`--user-data-dir=${tmpHome}/cc-haha-chrome-profile`)
  })
})
