// Check only already-extracted text. Do not log, store or return a match.
// The filename rule runs separately, including for unsupported file types.
const privateKey = /-----BEGIN (?:[A-Z0-9-]+ )*PRIVATE KEY-----/i
const authorization = /\bauthorization["']?\s*[:=]\s*["']?(?:bearer|basic)\s+[a-z0-9._~+/=-]{12,}/i
const assignment =
  /(?:^|[\s"'{};,?&])(?:[a-z0-9_-]{1,64}[_-])?(?:api[_-]?key|client[_-]?secret|secret[_-]?access[_-]?key|access[_-]?token|refresh[_-]?token|auth[_-]?token)["']?\s*[:=]\s*["']?(?!process\.env\.|your[_-]|replace[_-]|change[_-]?me)[a-z0-9._~+/=-]{16,}/i

export function containsCredential(text) {
  return (
    typeof text === 'string' && (privateKey.test(text) || authorization.test(text) || assignment.test(text))
  )
}
