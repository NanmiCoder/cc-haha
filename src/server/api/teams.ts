/**
 * Teams REST API
 *
 * GET    /api/teams                                — 列出所有团队
 * GET    /api/teams/session/:id/workbench           — 获取主会话的实时或归档工作台
 * GET    /api/teams/:name                          — 获取团队详情
 * GET    /api/teams/:name/workbench                — 获取协作工作台只读快照
 * GET    /api/teams/:name/members/:id/transcript   — 获取成员 transcript
 * POST   /api/teams/:name/members/:id/messages     — 给成员发送消息（以 / 开头的是在成员自己的 CLI 里执行的命令）
 * PATCH  /api/teams/:name/members/:id/runtime      — 切换运行中成员的模型
 * DELETE /api/teams/:name                          — 删除团队
 */

import { teamPlanActionSchema, teamPlanPatchRequestSchema, teamPlanService } from '../services/teamPlanService.js'
import { TeamPlanError } from '../../utils/swarm/teamPlanStore.js'
import { isAntigravitySwarmTeamName, teamService } from '../services/teamService.js'
import {
  getAntigravitySwarmRuntimeControlView,
  resumeAntigravitySwarm,
} from '../services/antigravitySwarmAdapter.js'
import { changeTeamMemberRuntime } from '../services/teamPlanRuntime.js'
import { ApiError, errorResponse } from '../middleware/errorHandler.js'
import { ensureCliSessionStartedForControl } from '../ws/handler.js'
import { teamMemberRuntimeIdentitySchema, teamRuntimeControlActionSchema, teamRuntimeControlIdentitySchema } from '../../shared/teamRuntimeControl.js'
import { getTeamRuntimeControlView, resumeReviewedTeam } from '../services/teamRuntimeControlService.js'

export async function handleTeamsApi(
  req: Request,
  requestUrl: URL,
  segments: string[],
): Promise<Response> {
  try {
    const method = req.method
    const teamName = segments[2] ? decodeURIComponent(segments[2]) : undefined

    if (teamName && segments[3] === 'runtime-control') {
      if (method === 'GET' && !segments[4]) {
        const parsed = teamRuntimeControlIdentitySchema.safeParse(Object.fromEntries(requestUrl.searchParams))
        if (!parsed.success) throw ApiError.badRequest('Team runtime identity is required')
        if (isAntigravitySwarmTeamName(teamName)) {
          return Response.json({ control: await getAntigravitySwarmRuntimeControlView(teamName, parsed.data) })
        }
        return Response.json({ control: await getTeamRuntimeControlView(teamName, parsed.data) })
      }
      if (method === 'POST' && segments[4] === 'resume') {
        let raw: unknown
        try { raw = await req.json() } catch { throw ApiError.badRequest('Invalid JSON body') }
        const parsed = teamRuntimeControlActionSchema.safeParse(raw)
        if (!parsed.success) throw ApiError.badRequest('A current team revision and fresh human resume intent are required')
        if (isAntigravitySwarmTeamName(teamName)) {
          return Response.json({
            control: await resumeAntigravitySwarm(
              teamName,
              parsed.data,
              id => ensureCliSessionStartedForControl(id, requestUrl),
            ),
          })
        }
        return Response.json({ control: await resumeReviewedTeam(teamName, parsed.data, id => ensureCliSessionStartedForControl(id, requestUrl)) })
      }
      throw ApiError.badRequest('Unknown team runtime action')
    }

    if (method === 'GET' && teamName === 'session' && segments[3] && segments[4] === 'plan') {
      return Response.json({ plan: await teamPlanService.getForSession(decodeURIComponent(segments[3])) })
    }
    if (teamName && segments[3] === 'plan' && (method === 'PATCH' || method === 'POST')) {
      let raw: unknown
      try { raw = await req.json() } catch { throw ApiError.badRequest('Invalid JSON body') }
      if (method === 'PATCH') {
        const parsed = teamPlanPatchRequestSchema.safeParse(raw)
        if (!parsed.success) throw ApiError.badRequest('Invalid team plan update')
        const { members, tasks, ...identity } = parsed.data
        const plan = await teamPlanService.update(teamName, identity, {
          ...(members ? { members } : {}), ...(tasks ? { tasks } : {}),
        }, req.signal)
        return Response.json({ plan })
      }
      const parsed = teamPlanActionSchema.safeParse(raw)
      if (!parsed.success) throw ApiError.badRequest('Invalid team plan action')
      const action = segments[4]
      if (action === 'approve') {
        return Response.json({ plan: await teamPlanService.approve(teamName, parsed.data, {
          startLeader: sessionId => ensureCliSessionStartedForControl(sessionId, requestUrl),
          signal: req.signal,
        }) })
      }
      if (action === 'return' || action === 'cancel' || action === 'retry' || action === 'end') return Response.json({ plan: await teamPlanService.action(teamName, action, parsed.data) })
      throw ApiError.badRequest('Unknown team plan action')
    }

    // ── GET /api/teams ────────────────────────────────────────────────────
    if (method === 'GET' && !teamName) {
      const teams = await teamService.listTeams()
      return Response.json({ teams })
    }

    // ── GET /api/teams/session/:id/workbench ──────────────────────────────
    if (
      method === 'GET' &&
      teamName === 'session' &&
      segments[3] &&
      segments[4] === 'workbench'
    ) {
      const sessionId = decodeURIComponent(segments[3])
      const lookupUrl = new URL(req.url)
      const rawAt = lookupUrl.searchParams.get('at')
      const at = rawAt === null ? undefined : Number(rawAt)
      const timeline = await teamService.getWorkbenchForSession(sessionId, {
        teamName: lookupUrl.searchParams.get('teamName') || undefined,
        incarnationId: lookupUrl.searchParams.get('incarnationId') || undefined,
        ...(at !== undefined && Number.isFinite(at) ? { at } : {}),
      })
      if (!timeline) {
        throw ApiError.notFound(`No Agent Teams workbench for session: ${sessionId}`)
      }
      return Response.json(timeline)
    }

    // ── GET /api/teams/:name/members/:id/transcript ───────────────────────
    if (
      method === 'GET' &&
      teamName &&
      segments[3] === 'members' &&
      segments[4] &&
      segments[5] === 'transcript'
    ) {
      const agentId = decodeURIComponent(segments[4])
      const url = new URL(req.url)
      if (url.searchParams.get('incremental') === 'true') {
        const rawAfterOrdinal = url.searchParams.get('afterOrdinal')
        const parsedAfterOrdinal = rawAfterOrdinal === null
          ? undefined
          : Number.parseInt(rawAfterOrdinal, 10)
        const page = await teamService.getMemberTranscriptPage(teamName, agentId, {
          leadSessionId: url.searchParams.get('leadSessionId') || undefined,
          incarnationId: url.searchParams.get('incarnationId') || undefined,
          signature: url.searchParams.get('signature') || undefined,
          cursor: url.searchParams.get('cursor') || undefined,
          afterOrdinal: parsedAfterOrdinal !== undefined && Number.isSafeInteger(parsedAfterOrdinal)
            ? parsedAfterOrdinal
            : undefined,
        })
        return Response.json(page)
      }
      const page = await teamService.getMemberTranscriptPage(teamName, agentId, {
        leadSessionId: url.searchParams.get('leadSessionId') || undefined,
        incarnationId: url.searchParams.get('incarnationId') || undefined,
      })
      return Response.json({
        messages: page.messages,
        ownerAgentIds: page.ownerAgentIds,
        taskNotifications: page.taskNotifications,
        taskAnchors: page.taskAnchors,
      })
    }

    // ── GET /api/teams/:name/workbench ────────────────────────────────────
    if (method === 'GET' && teamName && segments[3] === 'workbench') {
      const snapshot = await teamService.getWorkbench(teamName)
      return Response.json(snapshot)
    }

    // ── POST /api/teams/:name/members/:id/messages ─────────────────────────
    if (
      method === 'POST' &&
      teamName &&
      segments[3] === 'members' &&
      segments[4] &&
      segments[5] === 'messages'
    ) {
      const agentId = decodeURIComponent(segments[4])
      let body: { content?: string; leadSessionId?: string }
      try {
        body = (await req.json()) as { content?: string; leadSessionId?: string }
      } catch {
        throw ApiError.badRequest('Invalid JSON body')
      }

      const leadSessionId = typeof body.leadSessionId === 'string' && body.leadSessionId.trim()
        ? body.leadSessionId.trim()
        : requestUrl.searchParams.get('leadSessionId') || undefined
      const result = await teamService.sendMemberMessage(
        teamName,
        agentId,
        body.content ?? '',
        {
          ...(leadSessionId ? { leadSessionId } : {}),
          ...(isAntigravitySwarmTeamName(teamName)
            ? { startLeader: id => ensureCliSessionStartedForControl(id, requestUrl) }
            : {}),
        },
      )
      return Response.json(result ?? { ok: true })
    }

    // ── PATCH /api/teams/:name/members/:id/runtime ────────────────────────
    if (
      method === 'PATCH' &&
      teamName &&
      segments[3] === 'members' &&
      segments[4] &&
      segments[5] === 'runtime'
    ) {
      const agentId = decodeURIComponent(segments[4])
      let body: { providerId?: unknown; modelId?: unknown; effortLevel?: unknown; openAIFastMode?: unknown }
      try {
        body = (await req.json()) as typeof body
      } catch {
        throw ApiError.badRequest('Invalid JSON body')
      }
      if (typeof body.modelId !== 'string' || !body.modelId.trim()) throw ApiError.badRequest('modelId (string) is required')
      if (body.providerId !== null && typeof body.providerId !== 'string') throw ApiError.badRequest('providerId must be a string or null')
      if (body.effortLevel !== undefined && typeof body.effortLevel !== 'string') throw ApiError.badRequest('effortLevel must be a string')
      if (body.openAIFastMode !== undefined && typeof body.openAIFastMode !== 'boolean') throw ApiError.badRequest('openAIFastMode must be a boolean')
      const identity = teamMemberRuntimeIdentitySchema.safeParse(body)
      if (!identity.success) throw ApiError.badRequest('Current team and member identities and revision are required')
      const member = await changeTeamMemberRuntime(teamName, agentId, {
        providerId: body.providerId,
        modelId: body.modelId,
        ...(body.effortLevel !== undefined ? { effortLevel: body.effortLevel } : {}),
        ...(body.openAIFastMode !== undefined ? { openAIFastMode: body.openAIFastMode } : {}),
      }, identity.data)
      return Response.json({ ok: true, member, control: await getTeamRuntimeControlView(teamName, identity.data) })
    }

    // ── GET /api/teams/:name ──────────────────────────────────────────────
    if (method === 'GET' && teamName) {
      const team = await teamService.getTeam(teamName)
      return Response.json(team)
    }

    // ── DELETE /api/teams/:name ───────────────────────────────────────────
    if (method === 'DELETE' && teamName) {
      await teamService.deleteTeam(teamName)
      return Response.json({ ok: true })
    }

    throw new ApiError(
      405,
      `Method ${method} not allowed on /api/teams${teamName ? `/${teamName}` : ''}`,
      'METHOD_NOT_ALLOWED',
    )
  } catch (error) {
    if (error instanceof TeamPlanError) return errorResponse(new ApiError(error.status, error.message, 'TEAM_PLAN_CONFLICT'))
    return errorResponse(error)
  }
}
