export type MainWindowStartupOptions = {
  load: () => Promise<void>
  beforeReveal: () => void
  reveal: () => void
  onLoadFailure: (error: unknown) => void
  /** Keep the main window hidden after a successful hidden login launch. */
  startHidden?: boolean
}

export type MainWindowStartupResult =
  | { loaded: true }
  | { loaded: false, error: unknown }

export async function loadAndRevealMainWindow({
  load,
  beforeReveal,
  reveal,
  onLoadFailure,
  startHidden = false,
}: MainWindowStartupOptions): Promise<MainWindowStartupResult> {
  let loaded = true
  let loadError: unknown
  try {
    await load()
  } catch (error) {
    loaded = false
    loadError = error
  }

  if (!startHidden || !loaded) {
    beforeReveal()
    reveal()
  }

  if (!loaded) {
    onLoadFailure(loadError)
    return { loaded: false, error: loadError }
  }
  return { loaded: true }
}
