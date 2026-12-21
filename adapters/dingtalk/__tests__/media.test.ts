import { describe, it, expect, afterEach, mock } from 'bun:test'
import * as fs from 'node:fs/promises'
import * as path from 'node:path'
import * as os from 'node:os'
import { DingTalkMediaService } from '../media.js'
import { AttachmentStore } from '../../common/attachment/attachment-store.js'

const originalFetch = globalThis.fetch
let tmpRoot: string | undefined

afterEach(async () => {
  globalThis.fetch = originalFetch
  if (tmpRoot) await fs.rm(tmpRoot, { recursive: true, force: true })
  tmpRoot = undefined
})

describe('DingTalkMediaService', () => {
  it('gives both download requests a timeout signal so a stalled one cannot hang', async () => {
    tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'dt-media-test-'))
    const fetchMock = mock(async (url: string | URL, _init?: RequestInit) => {
      if (String(url).includes('/messageFiles/download')) {
        return new Response(JSON.stringify({ downloadUrl: 'https://files.example/a.png' }), { status: 200 })
      }
      return new Response(Buffer.from('PNGDATA'), { status: 200, headers: { 'content-type': 'image/png' } })
    })
    globalThis.fetch = fetchMock as unknown as typeof fetch
    const svc = new DingTalkMediaService(new AttachmentStore({ root: tmpRoot, retentionMs: 60_000 }))

    const local = await svc.downloadCandidate(
      { kind: 'image', downloadCode: 'code', fileName: 'a.png' },
      'sess-1',
      { clientId: 'id', accessToken: 'token' },
    )

    expect(local.buffer.toString()).toBe('PNGDATA')
    expect(fetchMock.mock.calls).toHaveLength(2)
    for (const call of fetchMock.mock.calls) {
      expect((call[1] as RequestInit | undefined)?.signal).toBeInstanceOf(AbortSignal)
    }
  })
})
