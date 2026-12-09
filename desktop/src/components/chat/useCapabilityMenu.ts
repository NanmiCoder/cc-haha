import { useEffect, useMemo, useRef, useState } from 'react'
import { agentsApi, type AgentDefinition } from '@/api/agents'
import { browserUseApi, type BrowserPreferredTarget } from '@/api/browserUse'
import { computerUseApi, type ComputerUseStatus } from '@/api/computerUse'
import { connectorsApi } from '@/api/connectors'
import { marketApi } from '@/api/market'
import { workflowsApi } from '@/api/workflows'
import { useTranslation } from '@/i18n'
import { COMPUTER_USE_ENABLE_REQUEST, needsComputerUsePermissionCard } from '@/lib/computerUseEnable'
import { dismissAgentTeamsNotice, isAgentTeamsNoticeDismissed } from '@/lib/agentTeamsNotice'
import { isDesktopRuntime } from '@/lib/desktopRuntime'
import { readRecentSkills } from '@/lib/recentSkills'
import { isTouchH5Document } from '@/lib/touchH5'
import { useMobileShellLayout } from '@/components/mobile/mobileShellLayout'
import { useBrowserUseStore } from '@/stores/browserUseStore'
import { useMarketStore } from '@/stores/marketStore'
import { useServerConnectionStore } from '@/stores/serverConnectionStore'
import { useSettingsStore } from '@/stores/settingsStore'
import { useSkillStore } from '@/stores/skillStore'
import { MARKET_TAB_ID, SETTINGS_TAB_ID, useTabStore } from '@/stores/tabStore'
import { useUIStore } from '@/stores/uiStore'
import type { ConnectorDto } from '@/types/connector'
import type { ComposerReferenceCandidate } from '@/types/composerReference'
import type { NormalizedSkill } from '@/types/market'
import type { WorkflowDefinition } from '@/types/workflow'
import type { AgentProfile } from '@/types/session'
import {
  buildCapabilitySections,
  type CapabilityAction,
  type CapabilityMenuItem,
  type CapabilityMenuSection,
} from './capabilityMenuModel'

/**
 * Data and action interpretation for the composer's capability menu, shared by
 * both composers (ChatInput and EmptySession) so the two stay identical by
 * construction rather than by a parity test.
 *
 * Parents refresh the shared skill/plugin references on each +, @ or slash
 * menu opening and clear stale entries while loading. This hook lazy-loads
 * the remaining capabilities and re-fetches them on each opening because
 * Settings can change while a session is running. Fetches are dropped when
 * the menu closes mid-flight.
 *
 * It also owns the composer's Agent Team switch (armed for the next message)
 * and the Computer Use consent dialog the menu's switch opens.
 */

export type CapabilityMenuComposerHandlers = {
  /** Insert a skill/plugin mention badge at the cursor. */
  onInsertMention(reference: ComposerReferenceCandidate): void
  /** Insert `/command ` as plain text (agent runs, workflow runs). */
  onInsertSlashText(command: string): void
  onAttachment(): void
  /** Insert the bare `/` trigger and open the slash menu. */
  onSlashTrigger(): void
  /** Open the save-workflow panel above the composer. */
  onSaveWorkflow(): void
  /** A skill was installed from the menu: reload the mention candidates. */
  onReferencesChanged(): void
  onClose(): void
}

export type ComputerUseConsent = {
  open: boolean
  loading: boolean
  platform: 'darwin' | 'win32' | 'linux'
  remoteHostName?: string
  onClose(): void
  onConfirm(): Promise<void>
}

export type BrowserUseConsent = {
  open: boolean
  loading: boolean
  onClose(): void
  onConfirm(): Promise<void>
}

export type BrowserUseComposerState = {
  /** Global Browser Use capability is enabled in Settings. */
  enabled: boolean
  /** Browser Use is armed for the next message (shows the pill in the composer). */
  armed: boolean
  preferredTarget: BrowserPreferredTarget
  /** True when connected to a remote server where Browser Use runs on the remote host's Chrome. */
  remoteOnly?: boolean
  /** Display name of the connected remote host (e.g. Mac mini hostname). */
  remoteHostName?: string
  setPreferredTarget(target: BrowserPreferredTarget): void
  disarm(): void
}

/** Cost notice shown before the composer arms Agent Teams. */
export type AgentTeamsNotice = {
  open: boolean
  onClose(): void
  onConfirm(options: { dontRemind: boolean }): void
}

type CapabilityMenuData = {
  agents: AgentDefinition[]
  connectors: ConnectorDto[]
  workflows: WorkflowDefinition[]
  computerUse: { supported: boolean, enabled: boolean, status: ComputerUseStatus | null } | null
}

const EMPTY_DATA: CapabilityMenuData = {
  agents: [],
  connectors: [],
  workflows: [],
  computerUse: null,
}

const SAFE_SECURITY = new Set(['verified', 'benign'])
const AGENT_TEAM_SCOPE_HISTORY_LIMIT = 64
const DEFAULT_AGENT_TEAM_SCOPE_KEY = '__default__'

function isPermanentBrowserUseError(error: unknown): boolean {
  const status =
    error && typeof error === 'object' && 'status' in error
      ? (error as { status?: unknown }).status
      : undefined
  if (status === 403 || status === 404) return true
  const message = error instanceof Error ? error.message : String(error ?? '')
  return /\b(?:403|404)\b|desktop-only/i.test(message)
}

/**
 * Curated skills to suggest: installable, cleanly scanned, usable right after
 * the one-click install (no API key to set up), editor picks first.
 */
export function pickPopularSkills(items: NormalizedSkill[]): NormalizedSkill[] {
  return items
    .filter(skill => skill.installState === 'installable' && SAFE_SECURITY.has(skill.securityStatus) && !skill.requiresApiKey)
    .map((skill, index) => ({ skill, index }))
    .sort((a, b) => Number(!!b.skill.featured) - Number(!!a.skill.featured) || a.index - b.index)
    .map(({ skill }) => skill)
}

// The curated catalog ships with the app and barely changes during a run, so
// one read serves every composer; an install drops its entry locally.
let popularSkillsRequest: Promise<NormalizedSkill[]> | null = null
function loadPopularSkills(): Promise<NormalizedSkill[]> {
  popularSkillsRequest ??= marketApi.list({ scope: 'catalog', installed: 'installable', limit: 30 })
    .then(response => pickPopularSkills(response.items))
    .catch((error: unknown) => {
      popularSkillsRequest = null
      throw error
    })
  return popularSkillsRequest
}

/** Tests only: forget the shared catalog read. */
export function resetPopularSkillsCache(): void {
  popularSkillsRequest = null
}

export function useCapabilityMenu(options: {
  open: boolean
  lean?: boolean
  antigravity?: boolean
  /**
   * Default Agent Team to armed for fresh new-session drafts (EmptySession or
   * 0-message ActiveSession) when `agentTeamDefaultEligible && agentTeamsEnabled && !lean`.
   * Ignored once the user manually toggles or disarms Agent Team within the current scope.
   */
  defaultAgentTeamArmed?: boolean
  /**
   * Whether the current surface/session is eligible for default auto-arming
   * (e.g. `true` on EmptySession or 0-message ActiveSession, `false` once messages
   * exist or before session metadata loads). Kept separate from `defaultAgentTeamArmed`
   * so async session hydration never resets an explicit prefill override on a blank draft.
   */
  agentTeamDefaultEligible?: boolean
  /**
   * Identifies which draft/session owns the current Agent Team choice so reused
   * composers (tab switches in ChatInput, project switches on blank EmptySession)
   * keep per-scope manual overrides isolated.
   */
  agentTeamScopeKey?: string
  /**
   * Whether the current composer has no unsent user content. When true, a
   * global change to `defaultAgentTeamArmed` clears any stale manual override
   * on the blank draft so the new Settings choice takes effect immediately.
   */
  agentTeamDraftEmpty?: boolean
  /**
   * Shows the Agent mode row. Without `onChange` the row is the read-only
   * record of a session's fixed mode.
   */
  agentProfile?: { value: AgentProfile, onChange?: (profile: AgentProfile) => void }
  cwd: string
  references: ComposerReferenceCandidate[]
  handlers: CapabilityMenuComposerHandlers
}): {
  sections: CapabilityMenuSection[]
  onAction: (action: CapabilityAction) => void
  /** Agent Team is armed for the next message. */
  agentTeamArmed: boolean
  disarmAgentTeam(scopeKey?: string): void
  /** Explicitly apply a transferred armed/disarmed choice to the current (or specified) scope. */
  setAgentTeamArmed(armed: boolean, scopeKey?: string): void
  /** Move any manual Agent Team override when an empty session is replaced by a new ID. */
  transferAgentTeamScope(fromKey: string, toKey: string): void
  agentTeamsNotice: AgentTeamsNotice
  computerUseConsent: ComputerUseConsent
  browserUseConsent: BrowserUseConsent
  browserUse: BrowserUseComposerState
} {
  const {
    open,
    cwd,
    references,
    handlers,
    lean = false,
    antigravity = false,
    defaultAgentTeamArmed = false,
    agentTeamDefaultEligible = true,
    agentTeamScopeKey = DEFAULT_AGENT_TEAM_SCOPE_KEY,
    agentTeamDraftEmpty = false,
    agentProfile,
  } = options
  const t = useTranslation()
  const mobileShell = useMobileShellLayout(isDesktopRuntime()) !== 'desktop'
  const [data, setData] = useState<CapabilityMenuData>(EMPTY_DATA)
  const [popularSkills, setPopularSkills] = useState<NormalizedSkill[]>([])
  const [recentSkillIds, setRecentSkillIds] = useState<string[]>([])
  const agentTeamsEnabled = useSettingsStore(state => state.agentTeamsEnabled)
  // Antigravity runs multi-agent swarms natively via `/swarm` without relying
  // on Claude Code's experimental Agent Teams flag for manual arming.
  const agentTeamAvailable = antigravity || agentTeamsEnabled
  // Auto-arming requires `agentTeamsEnabled` as well so runtime behavior stays
  // strictly aligned with Settings hiding the sub-toggle when Agent Teams is off.
  const effectiveDefaultArmed = Boolean(defaultAgentTeamArmed) && Boolean(agentTeamDefaultEligible) && agentTeamsEnabled && agentTeamAvailable && !lean
  const [armed, setArmed] = useState(() => effectiveDefaultArmed)
  const userOverrodeAgentTeamRef = useRef(false)
  const scopeStateByKeyRef = useRef(new Map<string, { armed: boolean, overridden: boolean }>())
  const currentScopeKeyRef = useRef(agentTeamScopeKey)
  const prevDefaultArmedPropRef = useRef(Boolean(defaultAgentTeamArmed))
  const [browserArmed, setBrowserArmed] = useState(false)
  const [consent, setConsent] = useState<{ open: boolean, loading: boolean }>({ open: false, loading: false })
  const [browserConsent, setBrowserConsent] = useState<{ open: boolean, loading: boolean }>({ open: false, loading: false })
  const [browserUseUnavailable, setBrowserUseUnavailable] = useState(false)
  const browserUseFetchFailedRef = useRef(false)
  const browserUseFetchInFlightRef = useRef(false)
  const [agentTeamsNoticeOpen, setAgentTeamsNoticeOpen] = useState(false)
  const browserUseConfig = useBrowserUseStore(state => state.config)
  const browserUseLoaded = useBrowserUseStore(state => state.loaded)
  const activeMode = useServerConnectionStore(state => state.activeMode)
  const serverCapabilities = useServerConnectionStore(state => state.capabilities)
  const serverHostInfo = useServerConnectionStore(state => state.hostInfo)
  const isRemoteMode = activeMode === 'remote'
  const computerUseBlockedByRemote = isRemoteMode && (!serverCapabilities.computerUse || serverCapabilities.localOpenWith)
  const remoteHostName = isRemoteMode
    ? (serverHostInfo?.hostname || t('serverConnection.remoteHostFallback'))
    : undefined
  const installingSkillIds = useMarketStore(state => state.installingIds)
  const agentTeamArmed = armed && agentTeamAvailable && !lean

  const saveAgentTeamScopeOverride = (key: string, nextArmed: boolean) => {
    const map = scopeStateByKeyRef.current
    map.delete(key)
    map.set(key, { armed: nextArmed, overridden: true })
    while (map.size > AGENT_TEAM_SCOPE_HISTORY_LIMIT) {
      const oldest = map.keys().next()
      if (oldest.done) break
      map.delete(oldest.value)
    }
  }

  const applyManualAgentTeamChoice = (nextArmed: boolean, scopeKey?: string) => {
    const targetKey = typeof scopeKey === 'string' ? scopeKey : currentScopeKeyRef.current
    saveAgentTeamScopeOverride(targetKey, nextArmed)
    if (targetKey === currentScopeKeyRef.current) {
      userOverrodeAgentTeamRef.current = true
      setArmed(nextArmed)
    }
  }

  const transferAgentTeamScope = (fromKey: string, toKey: string) => {
    if (!fromKey || !toKey || fromKey === toKey) return
    const saved = scopeStateByKeyRef.current.get(fromKey)
    scopeStateByKeyRef.current.delete(fromKey)
    if (saved?.overridden) {
      saveAgentTeamScopeOverride(toKey, saved.armed)
    }
  }

  useEffect(() => {
    const scopeChanged = currentScopeKeyRef.current !== agentTeamScopeKey
    const defaultProp = Boolean(defaultAgentTeamArmed)
    const defaultPropChanged = prevDefaultArmedPropRef.current !== defaultProp
    currentScopeKeyRef.current = agentTeamScopeKey
    prevDefaultArmedPropRef.current = defaultProp

    if (scopeChanged) {
      const saved = scopeStateByKeyRef.current.get(agentTeamScopeKey)
      if (saved?.overridden) {
        userOverrodeAgentTeamRef.current = true
        setArmed(saved.armed)
      } else {
        userOverrodeAgentTeamRef.current = false
        setArmed(effectiveDefaultArmed)
      }
      return
    }

    if (defaultPropChanged && agentTeamDraftEmpty && agentTeamDefaultEligible) {
      userOverrodeAgentTeamRef.current = false
      scopeStateByKeyRef.current.delete(agentTeamScopeKey)
      setArmed(effectiveDefaultArmed)
      return
    }

    if (!userOverrodeAgentTeamRef.current) {
      setArmed(effectiveDefaultArmed)
    }
  }, [agentTeamScopeKey, defaultAgentTeamArmed, agentTeamDefaultEligible, effectiveDefaultArmed, agentTeamDraftEmpty])
  const browserUseAvailable = !browserUseUnavailable && Boolean(browserUseConfig?.enabled) && !lean
  const browserUseArmed = browserArmed && browserUseAvailable
  const profileValue = agentProfile?.value
  const profileLocked = agentProfile ? !agentProfile.onChange : undefined

  // Hydrate Browser Use config once so the composer and `+` menu reflect
  // Settings immediately on desktop and remote H5. After a 403/error (e.g.
  // older server), stop re-fetching and fall back cleanly.
  useEffect(() => {
    if (lean || browserUseLoaded || browserUseFetchFailedRef.current || browserUseFetchInFlightRef.current) return
    let active = true
    browserUseFetchInFlightRef.current = true
    void browserUseApi.getConfig().then(config => {
      if (!active) return
      setBrowserUseUnavailable(false)
      useBrowserUseStore.setState({ config, loaded: true })
    }).catch((error: unknown) => {
      if (isPermanentBrowserUseError(error)) browserUseFetchFailedRef.current = true
      if (active) setBrowserUseUnavailable(true)
    }).finally(() => {
      browserUseFetchInFlightRef.current = false
    })
    return () => { active = false }
  }, [lean, browserUseLoaded])

  useEffect(() => {
    if (!open || lean) return
    let active = true
    const cwdArg = cwd || undefined

    // Each source is independent: a failing one (e.g. computer-use off macOS)
    // must not blank the others.
    const load = <T,>(request: Promise<T>, apply: (value: T) => Partial<CapabilityMenuData>) => {
      void request.then(value => {
        if (active) setData(previous => ({ ...previous, ...apply(value) }))
      }).catch(() => {})
    }

    if (!antigravity) {
      setRecentSkillIds(readRecentSkills())
      load(agentsApi.list(cwdArg), value => ({ agents: value.activeAgents }))
      load(connectorsApi.list(), value => ({ connectors: value.items }))
      load(workflowsApi.list(cwdArg), value => ({ workflows: value.workflows }))
      void loadPopularSkills().then(items => {
        if (active) setPopularSkills(items)
      }).catch(() => {})
    }
    if (!browserUseFetchFailedRef.current && !browserUseFetchInFlightRef.current) {
      browserUseFetchInFlightRef.current = true
      void browserUseApi.getConfig().then(config => {
        if (active) {
          setBrowserUseUnavailable(false)
          useBrowserUseStore.setState({ config, loaded: true })
        }
      }).catch((error: unknown) => {
        if (isPermanentBrowserUseError(error)) browserUseFetchFailedRef.current = true
        if (active) setBrowserUseUnavailable(true)
      }).finally(() => {
        browserUseFetchInFlightRef.current = false
      })
    }
    if (computerUseBlockedByRemote) {
      setData(previous => ({ ...previous, computerUse: { supported: false, enabled: false, status: null } }))
    } else {
      void (async () => {
        try {
          const status = await computerUseApi.getStatus()
          const config = await computerUseApi.getAuthorizedApps()
          if (active) {
            setData(previous => ({
              ...previous,
              computerUse: { supported: status.supported, enabled: config.enabled, status },
            }))
          }
        } catch {
          if (active) {
            setData(previous => ({ ...previous, computerUse: { supported: false, enabled: false, status: null } }))
          }
        }
      })()
    }

    return () => { active = false }
  }, [open, cwd, lean, antigravity, computerUseBlockedByRemote])

  const sections = useMemo(() => buildCapabilitySections({
    antigravity,
    skills: references.filter(reference => reference.kind === 'skill'),
    plugins: references.filter(reference => reference.kind === 'plugin'),
    recentSkillIds,
    popularSkills,
    installingSkillIds,
    agents: data.agents,
    connectors: data.connectors,
    workflows: data.workflows,
    agentTeam: { enabled: agentTeamAvailable, armed: agentTeamArmed },
    computerUse: data.computerUse,
    browserUse: !browserUseUnavailable && browserUseConfig
      ? { enabled: browserUseConfig.enabled, armed: browserUseArmed, preferredTarget: browserUseConfig.preferredTarget }
      : null,
    agentProfile: profileValue && !antigravity ? { value: profileValue, locked: profileLocked ?? true } : undefined,
    t,
  }), [antigravity, references, recentSkillIds, popularSkills, installingSkillIds, data, agentTeamAvailable, agentTeamArmed, browserUseUnavailable, browserUseConfig, browserUseArmed, profileValue, profileLocked, t])

  const setComputerUseEnabled = (enabled: boolean) => setData(previous => previous.computerUse
    ? { ...previous, computerUse: { ...previous.computerUse, enabled } }
    : previous)

  const installSkill = async (id: string, name: string) => {
    const market = useMarketStore.getState()
    const ok = await market.install(id)
    if (ok) {
      useUIStore.getState().addToast({ type: 'success', message: t('market.installSuccess', { name }) })
      popularSkillsRequest = popularSkillsRequest?.then(items => items.filter(skill => skill.id !== id)) ?? null
      setPopularSkills(previous => previous.filter(skill => skill.id !== id))
      handlers.onReferencesChanged()
      // Keep the Settings → Skills browser in sync.
      void useSkillStore.getState().fetchSkills()
      return
    }
    const error = useMarketStore.getState().installError
    if (error) {
      useUIStore.getState().addToast({
        type: 'error',
        message: error.kind === 'generic'
          ? t('market.installError.generic', { message: error.message })
          : t(`market.installError.${error.kind}`),
      })
    }
  }

  const onAction = (action: CapabilityAction) => {
    if (antigravity && !isAntigravityAction(action)) return
    if (lean && !isLeanAction(action)) return
    switch (action.type) {
      case 'attachment':
        handlers.onAttachment()
        return
      case 'slashTrigger':
        handlers.onSlashTrigger()
        return
      case 'insertMention':
        handlers.onInsertMention(action.reference)
        handlers.onClose()
        return
      case 'insertSlashText':
        handlers.onInsertSlashText(action.command)
        handlers.onClose()
        return
      case 'saveWorkflowPanel':
        handlers.onSaveWorkflow()
        handlers.onClose()
        return
      case 'settings':
        useUIStore.getState().setPendingSettingsTab(action.tab)
        useTabStore.getState().openTab(SETTINGS_TAB_ID, 'Settings', 'settings')
        handlers.onClose()
        return
      case 'market':
        if (isTouchH5Document() || mobileShell) {
          handlers.onClose()
          useUIStore.getState().addToast({
            type: 'info',
            message: t('chat.capabilities.marketDesktopOnly'),
          })
          return
        }
        useUIStore.getState().setPendingMarketTarget({ section: action.section, connectorId: action.connectorId })
        useTabStore.getState().openTab(MARKET_TAB_ID, t('sidebar.extensions'), 'market')
        handlers.onClose()
        return
      case 'installSkill':
        // The menu stays open: the row turns into "Installing…" and then
        // leaves the suggestions once the skill shows up under All skills.
        void installSkill(action.id, action.name)
        return
      case 'toggleAgentTeam':
        if (!armed && !isAgentTeamsNoticeDismissed()) {
          // Arming costs real tokens and time: say so first. Turning it off
          // never asks.
          setAgentTeamsNoticeOpen(true)
          handlers.onClose()
          return
        }
        applyManualAgentTeamChoice(!armed)
        return
      case 'setAgentProfile':
        if (!agentProfile?.onChange || action.profile === agentProfile.value) return
        // Lean has no Agent Teams: the draft drops the arming now, so
        // switching back to Standard does not bring it back unannounced.
        if (action.profile === 'lean' && agentTeamArmed) {
          applyManualAgentTeamChoice(false)
          useUIStore.getState().addToast({ type: 'info', message: t('agentProfile.teamReset') })
        }
        if (action.profile === 'lean' && browserArmed) {
          setBrowserArmed(false)
        }
        agentProfile.onChange(action.profile)
        return
      case 'toggleComputerUse': {
        // Turning it on goes through the same consent dialog as Settings —
        // that confirmation is what authorizes every app.
        if (!data.computerUse?.enabled) {
          setConsent({ open: true, loading: false })
          handlers.onClose()
          return
        }
        // Global (not per-session) switch: optimistic flip, roll back on
        // failure. The menu stays open so the user sees the result.
        setComputerUseEnabled(false)
        void computerUseApi.setAuthorizedApps({ enabled: false }).catch(error => {
          setComputerUseEnabled(true)
          useUIStore.getState().addToast({
            type: 'error',
            message: error instanceof Error ? error.message : String(error),
          })
        })
        return
      }
      case 'toggleBrowserUse': {
        const currentBrowserConfig = useBrowserUseStore.getState().config ?? browserUseConfig
        if (!currentBrowserConfig?.enabled) {
          setBrowserConsent({ open: true, loading: false })
          handlers.onClose()
          return
        }
        setBrowserArmed(previous => !previous)
        return
      }
      case 'setBrowserUseTarget': {
        void useBrowserUseStore.getState().updateConfig({ preferredTarget: action.target }).then(saved => {
          if (!saved) {
            useUIStore.getState().addToast({
              type: 'error',
              message: t('settings.browserUse.configSaveFailed'),
            })
          }
        })
        return
      }
    }
  }

  const agentTeamsNotice: AgentTeamsNotice = {
    open: agentTeamsNoticeOpen,
    onClose: () => setAgentTeamsNoticeOpen(false),
    onConfirm: ({ dontRemind }) => {
      if (dontRemind) dismissAgentTeamsNotice()
      setAgentTeamsNoticeOpen(false)
      applyManualAgentTeamChoice(true)
    },
  }

  const computerUseConsent: ComputerUseConsent = {
    open: consent.open,
    loading: consent.loading,
    platform:
      data.computerUse?.status?.platform === 'win32'
        ? 'win32'
        : data.computerUse?.status?.platform === 'linux'
          ? 'linux'
          : 'darwin',
    remoteHostName,
    onClose: () => setConsent({ open: false, loading: false }),
    onConfirm: async () => {
      setConsent({ open: true, loading: true })
      try {
        await computerUseApi.setAuthorizedApps(COMPUTER_USE_ENABLE_REQUEST)
      } catch {
        setConsent({ open: true, loading: false })
        useUIStore.getState().addToast({ type: 'error', message: t('settings.computerUse.configSaveFailed') })
        return
      }
      setComputerUseEnabled(true)
      setConsent({ open: false, loading: false })
      if (!isRemoteMode && needsComputerUsePermissionCard(data.computerUse?.status)) {
        try {
          const result = await computerUseApi.openPermissionCard()
          if (!result.ok) throw new Error(result.reason ?? 'permission card failed')
        } catch {
          useUIStore.getState().addToast({ type: 'warning', message: t('settings.computerUse.openCardFailed') })
        }
      }
    },
  }

  const browserUseConsent: BrowserUseConsent = {
    open: browserConsent.open,
    loading: browserConsent.loading,
    onClose: () => setBrowserConsent({ open: false, loading: false }),
    onConfirm: async () => {
      setBrowserConsent({ open: true, loading: true })
      const saved = await useBrowserUseStore.getState().updateConfig({
        enabled: true,
        consentAcceptedAt: new Date().toISOString(),
      })
      if (!saved) {
        setBrowserConsent({ open: true, loading: false })
        useUIStore.getState().addToast({ type: 'error', message: t('settings.browserUse.configSaveFailed') })
        return
      }
      setBrowserConsent({ open: false, loading: false })
      setBrowserArmed(true)
    },
  }

  const browserUseRemoteOnly = isRemoteMode && !serverCapabilities.workspaceBrowserBridge
  const effectiveBrowserPreferredTarget: BrowserPreferredTarget = browserUseRemoteOnly
    ? 'chrome'
    : (browserUseConfig?.preferredTarget ?? 'auto')

  const browserUse: BrowserUseComposerState = {
    enabled: browserUseAvailable,
    armed: browserUseArmed,
    preferredTarget: effectiveBrowserPreferredTarget,
    remoteOnly: browserUseRemoteOnly,
    remoteHostName,
    setPreferredTarget: (target) => {
      if (browserUseRemoteOnly) return
      void useBrowserUseStore.getState().updateConfig({ preferredTarget: target }).then(saved => {
        if (!saved) {
          useUIStore.getState().addToast({ type: 'error', message: t('settings.browserUse.configSaveFailed') })
        }
      })
    },
    disarm: () => setBrowserArmed(false),
  }

  return {
    sections: lean ? sections.map(section => ({
      ...section,
      searchOnly: [],
      items: filterLeanItems(section.items),
    })).filter(section => section.items.length > 0) : sections,
    onAction,
    agentTeamArmed,
    disarmAgentTeam: (scopeKey?: string) => applyManualAgentTeamChoice(false, typeof scopeKey === 'string' ? scopeKey : undefined),
    setAgentTeamArmed: (nextArmed: boolean, scopeKey?: string) =>
      applyManualAgentTeamChoice(nextArmed, typeof scopeKey === 'string' ? scopeKey : undefined),
    transferAgentTeamScope,
    agentTeamsNotice,
    computerUseConsent,
    browserUseConsent,
    browserUse,
  }
}

function isAntigravityAction(action: CapabilityAction): boolean {
  return (
    action.type === 'attachment' ||
    action.type === 'slashTrigger' ||
    action.type === 'toggleAgentTeam' ||
    action.type === 'toggleBrowserUse' ||
    action.type === 'setBrowserUseTarget' ||
    action.type === 'toggleComputerUse' ||
    action.type === 'settings'
  )
}

function isLeanAction(action: CapabilityAction): boolean {
  return action.type === 'attachment' || action.type === 'slashTrigger' || action.type === 'setAgentProfile' ||
    (action.type === 'insertMention' && action.reference.kind === 'skill')
}

function filterLeanItems(items: CapabilityMenuItem[]): CapabilityMenuItem[] {
  return items.flatMap(item => {
    if (item.children) {
      const children = filterLeanItems(item.children)
      return children.length ? [{ ...item, children, count: children.length }] : []
    }
    return item.choice || (item.action && isLeanAction(item.action)) ? [item] : []
  })
}
