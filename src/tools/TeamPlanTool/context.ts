import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { z } from 'zod/v4'
import { getClaudeConfigHomeDir } from '../../utils/envUtils.js'
import { snapshotTeamPlanPresetSource } from '../../utils/swarm/teamPlanPresetSource.js'
import type { ToolUseContext } from '../../Tool.js'
import type { TeamPlanMember, TeamPlanRecord, TeamPlanRuntime, TeamPlanTask } from '../../shared/teamPlan.js'
import { getTeamLeaderRuntime } from '../../utils/swarm/teamPlanPolicy.js'
import { listTasks, getCanonicalTeamTaskListId } from '../../utils/tasks.js'
import { resolveTeammateModel } from '../../utils/swarm/resolveTeammateModel.js'
import { getAgentModelSetting } from '../AgentTool/builtInAgentOverrides.js'
import { isClaudeAgentModelSuggestion, usesNonClaudeAgentRouting } from '../../utils/model/agentModelRouting.js'
import { resolvePresetProviderRuntime } from '../../utils/swarm/teamPlanPresetRuntime.js'

const runtimeSchema = z.object({
  providerId: z.string().min(1),
  modelId: z.string().min(1),
  effortLevel: z.string().optional(),
})

export const proposedTeamPlanSchema = z.object({
  members: z.array(z.object({
    id: z.string().min(1),
    name: z.string().min(1),
    agentType: z.string().optional().describe('An available Agent preset; defaults to general-purpose.'),
    prompt: z.string().min(1),
    runtime: runtimeSchema.optional().describe('Suggested provider and model; the user makes the final choice.'),
    reason: z.string().optional(),
    difficulty: z.enum(['low', 'medium', 'high']).optional(),
  })),
  tasks: z.array(z.object({
    id: z.string().min(1),
    subject: z.string().min(1),
    description: z.string().optional(),
    ownerId: z.string().optional().describe('Stable member id, not its display name.'),
    dependencies: z.array(z.string()).default([]),
  })),
})

export type ProposedTeamPlan = z.infer<typeof proposedTeamPlanSchema>

export function snapshotTeamAgents(context: ToolUseContext) {
  return Object.fromEntries(context.options.agentDefinitions.activeAgents.map(agent => [agent.agentType, {
    agentType: agent.agentType,
    source: agent.source,
    sourceIdentity: snapshotTeamPlanPresetSource(agent),
    description: agent.whenToUse,
    systemPrompt: agent.rawSystemPrompt ?? agent.getSystemPrompt({ toolUseContext: context }),
    ...(agent.tools ? { tools: [...agent.tools] } : {}),
    ...(agent.disallowedTools ? { disallowedTools: [...agent.disallowedTools] } : {}),
    // Only shipped defaults inherit here. Preserve manual model specs until
    // the member's provider is known, instead of freezing the leader's mapping.
    ...(agent.model ? { model: getAgentModelSetting(agent, context.options.mainLoopModel) === 'inherit' ? 'inherit' : agent.model } : {}),
    ...(agent.provider ? { provider: agent.provider } : {}),
    ...(agent.effort !== undefined ? { effortLevel: String(agent.effort) } : {}),
    ...(agent.permissionMode ? { permissionMode: agent.permissionMode } : {}),
    ...(agent.skills ? { skills: [...agent.skills] } : {}),
    ...(agent.isolation ? { isolation: agent.isolation } : {}),
    ...(agent.memory ? { memory: agent.memory } : {}),
    ...(agent.hooks ? { hooks: structuredClone(agent.hooks) } : {}),
    ...(agent.mcpServers ? { mcpServers: agent.mcpServers.filter(spec => typeof spec === 'string') } : {}),
    ...(agent.mcpServers?.some(spec => typeof spec !== 'string') ? { configurationError: 'Inline MCP server configurations are not supported in team plans. Configure the server separately and reference its name in the Agent preset.' } : {}),
    ...(agent.initialPrompt ? { initialPrompt: agent.initialPrompt } : {}),
    ...(agent.maxTurns !== undefined ? { maxTurns: agent.maxTurns } : {}),
    ...(agent.omitClaudeMd !== undefined ? { omitClaudeMd: agent.omitClaudeMd } : {}),
  }]))
}

/**
 * The model cannot see provider ids, so a suggested runtime is only kept when
 * it names the leader's provider or one the user actually configured. A
 * guessed id ("anthropic") would otherwise fail approval, and a guessed
 * first-party id could silently move members onto a different, billed provider.
 */
function isConfiguredProviderSuggestion(providerId: string, leaderRuntime: TeamPlanRuntime): boolean {
  if (providerId === leaderRuntime.providerId) return true
  // Only the saved ids matter here; parsing the file directly keeps this tool
  // free of the server's provider modules (importing them is an init cycle).
  try {
    const index = JSON.parse(readFileSync(join(getClaudeConfigHomeDir(), 'cc-haha', 'providers.json'), 'utf8')) as { providers?: unknown }
    return Array.isArray(index.providers) && index.providers.some(provider =>
      !!provider && typeof provider === 'object' && (provider as { id?: unknown }).id === providerId)
  } catch {
    return false
  }
}

export function resolveProposedTeamPlan(plan: ProposedTeamPlan, context: ToolUseContext) {
  const state = context.getAppState()
  const leaderRuntime = getTeamLeaderRuntime(context.options.mainLoopModel ?? state.mainLoopModelForSession ?? state.mainLoopModel ?? '')
  const agentCatalog = snapshotTeamAgents(context)
  // Fast belongs to the leader alone unless the user explicitly follows it;
  // inheriting the leader's provider/model must not silently enable billing.
  const { openAIFastMode: _leaderFastMode, ...leaderDefaults } = leaderRuntime
  const members: TeamPlanMember[] = plan.members.map(member => {
    const agentType = member.agentType || 'general-purpose'
    const agentSnapshot = agentCatalog[agentType]
    if (!agentSnapshot) throw new Error(`Agent preset '${agentType}' is unavailable. Choose a listed Agent preset.`)
    if (agentSnapshot.configurationError) throw new Error(agentSnapshot.configurationError)
    const suggested = member.runtime && isConfiguredProviderSuggestion(member.runtime.providerId, leaderRuntime)
      ? member.runtime
      : undefined
    const normalizeSuggestion = suggested?.providerId === leaderRuntime.providerId
      && usesNonClaudeAgentRouting(leaderRuntime.modelId)
      && isClaudeAgentModelSuggestion(suggested.modelId)
    // Claude tiers generated for the current provider follow the selected
    // Agent/session, just as Agent tool calls do. Concrete provider models and
    // other configured providers remain explicit choices in the review panel.
    // A preset's own pinned provider is the user's choice and outranks any
    // suggestion the lead makes, as it does when members are staged one by one.
    const presetRuntime = resolvePresetProviderRuntime(agentSnapshot)
    const runtime: TeamPlanRuntime = presetRuntime ?? (suggested && !normalizeSuggestion ? suggested : {
      ...leaderDefaults,
      modelId: resolveTeammateModel(normalizeSuggestion ? suggested?.modelId : undefined, leaderRuntime.modelId, agentSnapshot.model, true),
    })
    if ((!suggested || normalizeSuggestion) && !presetRuntime) {
      if (agentSnapshot.effortLevel !== undefined) runtime.effortLevel = agentSnapshot.effortLevel
      else if (runtime.modelId !== leaderRuntime.modelId) delete runtime.effortLevel
    }
    return { ...member, agentType, runtime, suggestedRuntime: { ...runtime }, agentSnapshot }
  })
  return { members, tasks: plan.tasks, agentCatalog, leaderRuntime }
}

export async function captureLegacyPlanTasks(plan: TeamPlanRecord): Promise<TeamPlanTask[]> {
  if (plan.tasks.length > 0) return plan.tasks
  const tasks = await listTasks(getCanonicalTeamTaskListId(plan.teamName))
  const proposed = tasks.filter(task => task.status === 'pending' && !task.metadata?.teamPlanId
    && plan.members.some(member => member.name === task.owner))
  const ids = new Set(proposed.map(task => task.id))
  for (const task of proposed) {
    if (task.blockedBy.some(id => !ids.has(id) && tasks.find(dependency => dependency.id === id)?.status !== 'completed')) {
      throw new Error(`Task '${task.subject}' depends on work outside this proposal. Submit an explicit complete plan with TeamPlan.`)
    }
  }
  return proposed.map(task => ({
    id: task.id,
    subject: task.subject,
    description: task.description,
    ownerId: plan.members.find(member => member.name === task.owner)?.id,
    dependencies: task.blockedBy.filter(id => ids.has(id)),
  }))
}

/** Do not repeat the full preset prompts in the leader's tool-result history. */
export function teamPlanToolResult(plan: TeamPlanRecord) {
  return {
    team_name: plan.teamName,
    plan_id: plan.planId,
    revision: plan.revision,
    state: plan.state,
    members: plan.members.map(({ agentSnapshot: _snapshot, ...member }) => member),
    tasks: plan.tasks,
    message: plan.state === 'review_pending'
      ? 'The proposed members are awaiting human review and have not started. Existing approved members may continue. End this planning turn and wait for the user to confirm in the team panel.'
      : plan.state === 'draft'
        ? 'The proposed members have not started. Finish the roster and tasks, then call TeamPlan with operation="submit" and this revision.'
        : `The plan is ${plan.state}. Do not recreate or replay its members. Inspect the team panel for execution status.`,
  }
}
