export type MiniAppUseErrorCode =
  | 'miniapp_disabled'
  | 'miniapp_config_invalid'
  | 'miniapp_not_connected'
  | 'miniapp_not_found'
  | 'miniapp_bridge_unavailable'
  | 'miniapp_plugin_missing'
  | 'miniapp_launch_failed'
  | 'miniapp_connect_failed'
  | 'miniapp_connect_timeout'
  | 'miniapp_sensitive_action_requires_confirmation'

export class MiniAppUseError extends Error {
  readonly code: MiniAppUseErrorCode

  constructor(code: MiniAppUseErrorCode, message: string, options?: ErrorOptions) {
    super(message, options)
    this.name = 'MiniAppUseError'
    this.code = code
  }
}

export function isMiniAppUseError(error: unknown): error is MiniAppUseError {
  return error instanceof MiniAppUseError
}