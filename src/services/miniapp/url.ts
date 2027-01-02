const MINIAPP_CDP_HOST = '127.0.0.1'

/**
 * WMPFDebugger exposes one CDP endpoint per mini program:
 * `ws://127.0.0.1:<cdpPort>/<appId>`. Connecting waits for the mini program
 * to be opened in WeChat when it is not connected yet.
 */
export function resolveMiniAppTransportUrl(
  key: string,
  cdpPort: number,
): string {
  if (
    !Number.isInteger(cdpPort) ||
    cdpPort < 1 ||
    cdpPort > 65_535
  ) {
    throw new Error(`Invalid WMPFDebugger CDP port: ${String(cdpPort)}`)
  }
  const trimmed = key.trim()
  if (!trimmed) {
    throw new Error('A WeChat mini program AppID is required')
  }
  return `ws://${MINIAPP_CDP_HOST}:${cdpPort}/${encodeURIComponent(trimmed)}`
}