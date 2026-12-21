const LINUX_BROWSER_INSTALL_COMMAND =
  'curl -fsSL https://raw.githubusercontent.com/NanmiCoder/cc-haha/main/deploy/server/install.sh | bash -s -- --with-browser'

export const NO_CHROMIUM_BROWSER_ERROR_RE = /no chromium-based browser|no compatible chromium browser|no browser.*detected/i

export function isNoChromiumBrowserError(error: string | null | undefined): boolean {
  return Boolean(error && NO_CHROMIUM_BROWSER_ERROR_RE.test(error))
}

export function buildRemoteBrowserInstallCommand(hostInfo?: {
  platform?: string | null
  arch?: string | null
} | null): string {
  const platform = hostInfo?.platform?.toLowerCase() ?? ''
  if (platform === 'darwin') {
    return 'brew install --cask google-chrome'
  }
  if (platform === 'win32') {
    return 'winget install Google.Chrome'
  }
  return LINUX_BROWSER_INSTALL_COMMAND
}
