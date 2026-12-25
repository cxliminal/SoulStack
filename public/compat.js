// Web Crypto's randomUUID is restricted to secure contexts in some WebKit
// versions. SoulStack only needs opaque client request IDs here, so use the
// same UUID shape with getRandomValues when the native helper is unavailable.
if (globalThis.crypto && typeof globalThis.crypto.randomUUID !== 'function' && crypto.getRandomValues) {
  Object.defineProperty(crypto, 'randomUUID', {
    configurable: true,
    value() {
      const bytes = new Uint8Array(16)
      crypto.getRandomValues(bytes)
      bytes[6] = (bytes[6] & 0x0f) | 0x40
      bytes[8] = (bytes[8] & 0x3f) | 0x80
      const hex = [...bytes].map((value) => value.toString(16).padStart(2, '0')).join('')
      return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`
    },
  })
}
