import * as Crypto from 'expo-crypto';

/** Pure-JS RFC-4122 UUID v4 fallback for environments where native crypto is unavailable. */
function fallbackUuidV4(): string {
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (char) => {
    const rand = Math.floor(Math.random() * 16);
    const value = char === 'x' ? rand : (rand & 0x3) | 0x8;
    return value.toString(16);
  });
}

/**
 * Generates an RFC-4122 UUID v4 safely on Android Hermes, iOS, and Jest.
 * Uses `expo-crypto`'s `randomUUID()` rather than assuming `globalThis.crypto.randomUUID`.
 */
export function generateUuidV4(): string {
  if (typeof Crypto.randomUUID === 'function') {
    return Crypto.randomUUID();
  }
  return fallbackUuidV4();
}
