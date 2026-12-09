import { useCallback, useEffect, useRef, useState } from 'react'
import { mcpApi } from '@/api/mcp'
import { sessionsApi } from '@/api/sessions'
import { dedupeMcpProjectPaths, mcpProjectPathKey } from '@/lib/mcpIdentity'
import type { McpEditableConfig, McpProjectSharingResult, McpProjectSnapshot } from '@/types/mcp'

type ProjectChoice = McpProjectSnapshot & { checked: boolean; saveError?: string }

export function useMcpProjectSharing({
  enabled, name, sourceCwd, currentWorkDir, lockedProjectPath, onSourceConfig,
}: {
  enabled: boolean
  name: string
  sourceCwd?: string
  currentWorkDir?: string
  lockedProjectPath?: string
  onSourceConfig: (config: McpEditableConfig) => void
}) {
  const [projects, setProjects] = useState<ProjectChoice[]>([])
  const [loading, setLoading] = useState(false)
  const [ready, setReady] = useState(false)
  const [error, setError] = useState<string>()
  const [sourceConfig, setSourceConfig] = useState<Record<string, unknown>>()
  // The editor owns its original snapshot until it closes. A failed target
  // must never become a new source just because the original was removed.
  const memberHashes = useRef(new Set<string>())
  const requestId = useRef(0)
  const currentProjects = useRef(projects)
  currentProjects.current = projects
  const context = useRef({ currentWorkDir, onSourceConfig })
  context.current = { currentWorkDir, onSourceConfig }

  const load = useCallback(async (initializeConfig = false) => {
    const id = ++requestId.current
    setLoading(true)
    setReady(false)
    setError(undefined)
    try {
      const lockedKey = lockedProjectPath ? mcpProjectPathKey(lockedProjectPath) : ''
      const paths = lockedProjectPath
        ? dedupeMcpProjectPaths([lockedProjectPath])
        : dedupeMcpProjectPaths([
            sourceCwd,
            context.current.currentWorkDir,
            ...currentProjects.current.map(project => project.projectPath),
            ...(await sessionsApi.getRecentProjects(50).catch(() => ({ projects: [] }))).projects.map(project => project.realPath),
          ])
      const snapshot = await mcpApi.projectSharing(name, paths, sourceCwd, [...memberHashes.current])
      if (id !== requestId.current) return
      const visibleProjects = lockedKey
        ? snapshot.projects.filter(project => (
            mcpProjectPathKey(project.projectPath) === lockedKey ||
            mcpProjectPathKey(project.requestedPath) === lockedKey
          ))
        : snapshot.projects
      if (initializeConfig) {
        setSourceConfig(snapshot.sourceConfig)
        for (const project of visibleProjects) {
          if (project.selected && project.configHash) memberHashes.current.add(project.configHash)
        }
        if (snapshot.config) context.current.onSourceConfig(snapshot.config)
      }
      if (lockedKey) {
        const locked = visibleProjects[0]
        if (!locked) {
          setError('Project MCP server configuration is missing or invalid')
          setProjects([])
          setReady(false)
          return
        }
        if (locked.error) {
          setError(locked.error)
          setProjects([{ ...locked, checked: false }])
          setReady(false)
          return
        }
        if (locked.conflict) {
          setProjects([{ ...locked, checked: false }])
          setReady(false)
          return
        }
        setProjects([{ ...locked, selected: true, checked: true }])
        setReady(true)
        return
      }
      const previous = new Map(currentProjects.current.map(project => [mcpProjectPathKey(project.projectPath), project]))
      setProjects(visibleProjects.map(project => ({
        ...project,
        checked: project.error || project.conflict
          ? false
          : initializeConfig ? project.selected : previous.get(mcpProjectPathKey(project.projectPath))?.checked ?? project.selected,
      })))
      setReady(true)
    } catch (failure) {
      if (id === requestId.current) setError(failure instanceof Error ? failure.message : String(failure))
    } finally {
      if (id === requestId.current) setLoading(false)
    }
  }, [name, sourceCwd, lockedProjectPath])

  useEffect(() => {
    setProjects([])
    currentProjects.current = []
    memberHashes.current.clear()
    setSourceConfig(undefined)
    setReady(false)
    if (enabled) void load(true)
    return () => { requestId.current++ }
  }, [enabled, load])

  const addProject = async (path: string) => {
    if (lockedProjectPath) return
    const key = mcpProjectPathKey(path)
    if (!key) return
    const existing = projects.find(project => mcpProjectPathKey(project.projectPath) === key)
    if (existing) {
      setError(existing.error)
      if (!existing.error && !existing.conflict) {
        setProjects(current => current.map(project => project === existing ? { ...project, checked: true } : project))
      }
      return
    }
    const id = ++requestId.current
    setLoading(true)
    setError(undefined)
    try {
      const snapshot = await mcpApi.projectSharing(name, [path], sourceCwd, [...memberHashes.current])
      if (id !== requestId.current) return
      const requested = snapshot.projects.find(project => mcpProjectPathKey(project.projectPath) === key || mcpProjectPathKey(project.requestedPath) === key)
      setError(requested?.error)
      setProjects(current => {
        const known = new Set(current.map(project => mcpProjectPathKey(project.projectPath)))
        const updated = current.map(project => requested && mcpProjectPathKey(project.projectPath) === mcpProjectPathKey(requested.projectPath)
          ? { ...project, checked: !requested.error && !requested.conflict, conflict: requested.conflict, error: requested.error }
          : project)
        return [...updated, ...snapshot.projects.filter(project => !known.has(mcpProjectPathKey(project.projectPath))).map(project => ({
          ...project,
          checked: !project.error && !project.conflict && (project.selected || mcpProjectPathKey(project.projectPath) === key || mcpProjectPathKey(project.requestedPath) === key),
        }))]
      })
    } catch (failure) {
      if (id === requestId.current) setError(failure instanceof Error ? failure.message : String(failure))
    } finally {
      if (id === requestId.current) setLoading(false)
    }
  }

  const applyResults = (result: McpProjectSharingResult) => {
    for (const saved of result.results) {
      if (saved.configHash && (saved.success || saved.persisted)) memberHashes.current.add(saved.configHash)
    }
    const results = new Map(result.results.map(item => [mcpProjectPathKey(item.projectPath), item]))
    setProjects(current => current.map(project => {
      const saved = results.get(mcpProjectPathKey(project.projectPath))
      if (!saved) return project
      return {
        ...project,
        ...(saved.revision !== undefined ? { selected: saved.selected, revision: saved.revision, configHash: saved.configHash } : {}),
        saveError: saved.success ? undefined : saved.error,
      }
    }))
  }

  const targets = projects.filter(project => project.selected || project.checked).map(project => ({
    projectPath: project.projectPath,
    selected: project.checked,
    expectedRevision: project.revision,
  }))

  return {
    projects, loading, ready, error, targets, sourceConfig,
    canSave: ready && !loading && targets.length > 0,
    addProject,
    reload: () => load(),
    toggle: (path: string) => {
      if (lockedProjectPath) return
      setProjects(current => current.map(project => (
        mcpProjectPathKey(project.projectPath) === mcpProjectPathKey(path)
          ? { ...project, checked: !project.checked }
          : project
      )))
    },
    applyResults,
  }
}
