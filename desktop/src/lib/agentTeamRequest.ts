/**
 * The message wrapper behind the composer's Agent Team switch.
 *
 * Armed, the next message goes to the model with a fixed instruction block in
 * front of it, while the bubble shows only what the user typed. The block has
 * a tag of its own so a reloaded transcript can drop it again; its text is
 * English on purpose, since it talks to the model, not the user.
 */

const OPEN_TAG = '<agent-team-request>'
const CLOSE_TAG = '</agent-team-request>'

export const AGENT_TEAM_REQUEST_INSTRUCTION =
  'Use an Agent Team for this request: create a team, split the goal below into tasks with clear owners, '
  + 'and coordinate the teammates until the goal is done.'

const REQUEST_BLOCK = new RegExp(`${OPEN_TAG}[\\s\\S]*?${CLOSE_TAG}\\n*`)
const LEADING_SWARM_COMMAND = /^\/swarm(?:\s|$)/i
const LEADING_SLASH_COMMAND = /^\/([a-z0-9][\w:.-]*)(?:\s|$)/i

export function withAgentTeamRequest(content: string): string {
  const block = `${OPEN_TAG}\n${AGENT_TEAM_REQUEST_INSTRUCTION}\n${CLOSE_TAG}`
  return content ? `${block}\n\n${content}` : block
}

/**
 * Match genuine leading slash commands (`/clear`, `/init`, `/plan refactor`,
 * `/plugin:cmd`, `/mcp:tool (MCP)`) while leaving Unix paths (`/Users/...`,
 * `/tmp/...`) and comments (`// ...`) as ordinary prompts.
 */
export function isLeadingSlashCommand(text: string): boolean {
  return LEADING_SLASH_COMMAND.test(text.trimStart())
}

export function isAntigravitySwarmRequest(text: string): boolean {
  return LEADING_SWARM_COMMAND.test(text.trim())
}

/**
 * Antigravity triggers multi-agent swarms via its native `/swarm` slash
 * command. Prefix idempotently so arming the + menu toggle and typing
 * `/swarm ...` manually never double-prefix.
 */
export function withAntigravitySwarmRequest(content: string): string {
  const trimmed = content.trim()
  if (!trimmed) return '/swarm'
  if (LEADING_SWARM_COMMAND.test(trimmed)) return trimmed
  return `/swarm ${trimmed}`
}

/** The user-facing text of a message, with the Agent Team block removed. */
export function stripAgentTeamRequest(text: string): { content: string, requested: boolean } {
  if (!text.includes(OPEN_TAG)) return { content: text, requested: false }
  const content = text.replace(REQUEST_BLOCK, '')
  return content === text ? { content: text, requested: false } : { content, requested: true }
}
