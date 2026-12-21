import { afterEach, describe, expect, it, vi } from 'vitest'
import { ApiError, getDefaultBaseUrl, setAuthToken, setBaseUrl } from './client'
import { desktopUiPreferencesApi, getProfileAvatarUrl } from './desktopUiPreferences'

const preferences = {
  schemaVersion: 3,
  projectDisplayNames: {},
  profile: {
    displayName: 'cc-haha',
    subtitle: 'github.com/NanmiCoder/cc-haha',
    avatarFile: null,
    avatarUpdatedAt: null,
  },
  pet: {
    enabled: false,
    selectedPetId: 'dada-code',
    size: 144,
    showTaskPanel: false,
    collapsed: false,
    motionEnabled: true,
    lastSessionId: null,
  },
  sidebar: {
    projectOrder: [],
    pinnedProjects: [],
    hiddenProjects: [],
    projectOrganization: 'recentProject',
    projectSortBy: 'updatedAt',
  },
}

describe('desktopUiPreferencesApi', () => {
  afterEach(() => {
    setAuthToken(null)
    setBaseUrl(getDefaultBaseUrl())
    vi.restoreAllMocks()
  })

  it('saves server-owned directory configuration and encodes space, Unicode and Windows paths when reloading', async () => {
    setBaseUrl('http://127.0.0.1:49237')
    const project = { projectKey: 'C:\\代码 space', mainDirectory: 'C:\\代码 space', additionalDirectories: ['C:\\数据 files'] }
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => new Response(JSON.stringify(project), { status: 200 }))
    await expect(desktopUiPreferencesApi.updateProjectDirectories(project.mainDirectory, project.additionalDirectories)).resolves.toEqual(project)
    await expect(desktopUiPreferencesApi.getProjectDirectories(project.mainDirectory)).resolves.toEqual(project)
    expect(fetchMock).toHaveBeenNthCalledWith(1, 'http://127.0.0.1:49237/api/desktop-ui/preferences/project-directories', expect.objectContaining({ method: 'PUT', body: JSON.stringify({ workDir: project.mainDirectory, additionalDirectories: project.additionalDirectories }) }))
    expect(fetchMock).toHaveBeenNthCalledWith(2, `http://127.0.0.1:49237/api/desktop-ui/preferences/project-directories?workDir=${encodeURIComponent(project.mainDirectory)}`, expect.objectContaining({ method: 'GET' }))
  })

  it('registers an explicitly created project without changing ordinary directory updates', async () => {
    setBaseUrl('http://127.0.0.1:49237')
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('{}', { status: 200 }))
    await desktopUiPreferencesApi.updateProjectDirectories('D:\\Github\\obsidian\\projects\\输入法', [], { createProject: true })
    expect(fetchMock).toHaveBeenCalledWith(
      'http://127.0.0.1:49237/api/desktop-ui/preferences/project-directories',
      expect.objectContaining({ body: JSON.stringify({ workDir: 'D:\\Github\\obsidian\\projects\\输入法', additionalDirectories: [], createProject: true }) }),
    )
  })

  it('previews directory configuration for a new independent project without registering it', async () => {
    setBaseUrl('http://127.0.0.1:49237')
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('{}', { status: 200 }))
    await desktopUiPreferencesApi.getProjectDirectories('/workspace/parent/child', { createProject: true })
    expect(fetchMock).toHaveBeenCalledWith(
      'http://127.0.0.1:49237/api/desktop-ui/preferences/project-directories?workDir=%2Fworkspace%2Fparent%2Fchild&createProject=true',
      expect.objectContaining({ method: 'GET' }),
    )
  })

  it('loads only the shareable profile through its read-only endpoint', async () => {
    setBaseUrl('http://127.0.0.1:49237')
    const profile = { displayName: 'Ada', subtitle: 'My activity', avatarDataUrl: null }
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(new Response(JSON.stringify({ profile }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    }))
    await expect(desktopUiPreferencesApi.getProfile()).resolves.toEqual({ profile })
    expect(fetchMock).toHaveBeenCalledWith(
      'http://127.0.0.1:49237/api/desktop-ui/preferences/profile',
      expect.objectContaining({ method: 'GET' }),
    )
  })

  it('sends only the requested pet preference fields through the pet endpoint', async () => {
    setBaseUrl('http://127.0.0.1:49237')
    const fetchMock = vi.spyOn(globalThis, 'fetch')
    fetchMock.mockResolvedValueOnce(new Response(JSON.stringify({ ok: true, preferences }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    }))
    const pet = { size: 160, lastSessionId: 'session-42' }

    await expect(desktopUiPreferencesApi.updatePetPreferences(pet)).resolves.toEqual({
      ok: true,
      preferences,
    })

    expect(fetchMock).toHaveBeenCalledWith(
      'http://127.0.0.1:49237/api/desktop-ui/preferences/pet',
      expect.objectContaining({
        method: 'PUT',
        body: JSON.stringify(pet),
      }),
    )
  })

  it('updates project display names and sends null to reset one', async () => {
    setBaseUrl('http://127.0.0.1:49237')
    const fetchMock = vi.spyOn(globalThis, 'fetch')
    fetchMock
      .mockResolvedValueOnce(new Response(JSON.stringify({
        ok: true,
        projectKey: '/workspace/apps/../project',
        displayName: 'Project alias',
      }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }))
      .mockResolvedValueOnce(new Response(JSON.stringify({
        ok: true,
        projectKey: '/workspace/apps/../project',
        displayName: null,
      }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }))

    await expect(desktopUiPreferencesApi.updateProjectDisplayName(
      '/workspace/apps/../project',
      'Project alias',
    )).resolves.toEqual({
      ok: true,
      projectKey: '/workspace/apps/../project',
      displayName: 'Project alias',
    })
    await expect(desktopUiPreferencesApi.updateProjectDisplayName(
      '/workspace/apps/../project',
      null,
    )).resolves.toEqual({
      ok: true,
      projectKey: '/workspace/apps/../project',
      displayName: null,
    })

    expect(fetchMock).toHaveBeenNthCalledWith(
      1,
      'http://127.0.0.1:49237/api/desktop-ui/preferences/project-display-name',
      expect.objectContaining({
        method: 'PUT',
        body: JSON.stringify({ projectKey: '/workspace/apps/../project', displayName: 'Project alias' }),
      }),
    )
    expect(fetchMock).toHaveBeenNthCalledWith(
      2,
      'http://127.0.0.1:49237/api/desktop-ui/preferences/project-display-name',
      expect.objectContaining({
        method: 'PUT',
        body: JSON.stringify({ projectKey: '/workspace/apps/../project', displayName: null }),
      }),
    )
  })

  it('reads only the pet projection through the scoped preference endpoint', async () => {
    setBaseUrl('http://127.0.0.1:49237')
    const fetchMock = vi.spyOn(globalThis, 'fetch')
    fetchMock.mockResolvedValueOnce(new Response(JSON.stringify({ exists: true, pet: preferences.pet }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    }))

    await expect(desktopUiPreferencesApi.getPetPreferences()).resolves.toEqual({ exists: true, pet: preferences.pet })
    expect(fetchMock).toHaveBeenCalledWith(
      'http://127.0.0.1:49237/api/desktop-ui/preferences/pet',
      expect.objectContaining({ method: 'GET' }),
    )
  })

  it('wraps preference reads and profile updates with the configured API base URL', async () => {
    setBaseUrl('http://127.0.0.1:49237')
    const fetchMock = vi.spyOn(globalThis, 'fetch')
    fetchMock
      .mockResolvedValueOnce(new Response(JSON.stringify({ exists: true, preferences }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ ok: true, preferences }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ ok: true, preferences }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }))

    await expect(desktopUiPreferencesApi.getPreferences()).resolves.toEqual({ exists: true, preferences })
    await expect(desktopUiPreferencesApi.updateProfilePreferences({
      displayName: 'Local Captain',
      subtitle: 'local.example',
    })).resolves.toEqual({
      ok: true,
      preferences,
    })
    await expect(desktopUiPreferencesApi.deleteProfileAvatar()).resolves.toEqual({ ok: true, preferences })

    expect(fetchMock).toHaveBeenNthCalledWith(1, 'http://127.0.0.1:49237/api/desktop-ui/preferences', expect.objectContaining({
      method: 'GET',
    }))
    expect(fetchMock).toHaveBeenNthCalledWith(2, 'http://127.0.0.1:49237/api/desktop-ui/preferences/profile', expect.objectContaining({
      method: 'PUT',
      body: JSON.stringify({ displayName: 'Local Captain', subtitle: 'local.example' }),
    }))
    expect(fetchMock).toHaveBeenNthCalledWith(3, 'http://127.0.0.1:49237/api/desktop-ui/preferences/profile/avatar', expect.objectContaining({
      method: 'DELETE',
    }))
  })

  it('uploads profile avatars with the file content type and auth token', async () => {
    setBaseUrl('http://127.0.0.1:49237')
    setAuthToken('h5_avatar_token')
    const fetchMock = vi.spyOn(globalThis, 'fetch')
    fetchMock.mockResolvedValueOnce(new Response(JSON.stringify({ ok: true, preferences }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    }))

    const file = new File([new Uint8Array([137, 80, 78, 71])], 'avatar.png', { type: 'image/png' })
    await expect(desktopUiPreferencesApi.uploadProfileAvatar(file)).resolves.toEqual({ ok: true, preferences })

    const [url, init] = fetchMock.mock.calls[0]!
    expect(url).toBe('http://127.0.0.1:49237/api/desktop-ui/preferences/profile/avatar')
    expect(init).toMatchObject({
      method: 'PUT',
      headers: {
        'Content-Type': 'image/png',
        Authorization: 'Bearer h5_avatar_token',
      },
      body: file,
    })
  })

  it('surfaces avatar upload API errors and builds cache-busted avatar URLs', async () => {
    setBaseUrl('http://127.0.0.1:49237')
    const fetchMock = vi.spyOn(globalThis, 'fetch')
    fetchMock.mockResolvedValueOnce(new Response(JSON.stringify({ message: 'Too large' }), {
      status: 413,
      headers: { 'Content-Type': 'application/json' },
    }))

    const file = new File(['bad'], 'avatar.bin', { type: '' })
    await expect(desktopUiPreferencesApi.uploadProfileAvatar(file)).rejects.toThrow('Too large')

    const [, init] = fetchMock.mock.calls[0]!
    expect(init).toMatchObject({
      method: 'PUT',
      headers: {
        'Content-Type': 'application/octet-stream',
      },
      body: file,
    })
    expect(getProfileAvatarUrl('2026-05-30T15:37:51.649Z')).toBe(
      'http://127.0.0.1:49237/api/desktop-ui/preferences/profile/avatar?v=2026-05-30T15%3A37%3A51.649Z',
    )
    expect(getProfileAvatarUrl(null)).toBe('http://127.0.0.1:49237/api/desktop-ui/preferences/profile/avatar')
  })

  it('preserves status and raw body when avatar upload returns non-JSON or truncated JSON errors', async () => {
    setBaseUrl('http://127.0.0.1:49237')
    const html = '<html><body>502 Bad Gateway</body></html>'
    const truncated = '{"message":"upload interrupted'
    vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(new Response(html, {
        status: 502,
        headers: { 'Content-Type': 'text/html' },
      }))
      .mockResolvedValueOnce(new Response(truncated, {
        status: 500,
        headers: { 'Content-Type': 'application/json' },
      }))

    const file = new File(['bad'], 'avatar.png', { type: 'image/png' })
    const htmlError = await desktopUiPreferencesApi.uploadProfileAvatar(file).catch((err: unknown) => err)
    expect(htmlError).toBeInstanceOf(ApiError)
    expect((htmlError as ApiError).status).toBe(502)
    expect((htmlError as ApiError).body).toBe(html)
    expect((htmlError as ApiError).message).toBe(html)

    const truncatedError = await desktopUiPreferencesApi.uploadProfileAvatar(file).catch((err: unknown) => err)
    expect(truncatedError).toBeInstanceOf(ApiError)
    expect((truncatedError as ApiError).status).toBe(500)
    expect((truncatedError as ApiError).body).toBe(truncated)
    expect((truncatedError as ApiError).message).toBe(truncated)
  })
})
