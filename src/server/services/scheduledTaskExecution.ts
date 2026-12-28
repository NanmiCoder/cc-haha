import type { CronTask } from './cronService.js'

export type ScheduledSessionTaskInput = {
  task: CronTask
  runId: string
  occurrenceId: string
  scheduledFor: string
  signal: AbortSignal
  canSend(): Promise<boolean>
  onSessionResolved?(sessionId: string): Promise<void>
}
export type ScheduledSessionTaskResult = {
  status: 'completed' | 'failed' | 'timeout'
  sessionId?: string
  output?: string
  error?: string
  notificationDecision?: 'notify' | 'silent'
}
export type ScheduledSessionTaskStartRefusalReason =
  | 'target_running'
  | 'target_blocked'
  | 'target_busy'
export type ScheduledSessionTaskStartCheck =
  | { allowed: true }
  | { allowed: false; reason: ScheduledSessionTaskStartRefusalReason; message: string }
export type ScheduledSessionTaskExecutor = {
  canStart(task: CronTask): Promise<boolean>
  checkStart?(task: CronTask): Promise<ScheduledSessionTaskStartCheck>
  execute(input: ScheduledSessionTaskInput): Promise<ScheduledSessionTaskResult>
}
let executor: ScheduledSessionTaskExecutor | undefined
export function setScheduledSessionTaskExecutor(value: ScheduledSessionTaskExecutor): () => void {
  executor = value
  return () => { if (executor === value) executor = undefined }
}
export function getScheduledSessionTaskExecutor(): ScheduledSessionTaskExecutor | undefined { return executor }
