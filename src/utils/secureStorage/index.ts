import { createFallbackStorage } from './fallbackStorage.js'
import { isMacOsKeychainAvailable } from './macOsKeychainHelpers.js'
import { macOsKeychainStorage } from './macOsKeychainStorage.js'
import { plainTextStorage } from './plainTextStorage.js'
import type { SecureStorage } from './types.js'

/**
 * Get the appropriate secure storage implementation for the current platform.
 * When macOS HOME is redirected to a sandbox/temp directory without
 * `Library/Keychains`, fall back directly to `plainTextStorage` inside
 * `CLAUDE_CONFIG_DIR` instead of invoking `security`, which triggers a
 * blocking macOS "Keychain Not Found" GUI dialog.
 */
export function getSecureStorage(): SecureStorage {
  if (isMacOsKeychainAvailable()) {
    return createFallbackStorage(macOsKeychainStorage, plainTextStorage)
  }

  // TODO: add libsecret support for Linux

  return plainTextStorage
}
