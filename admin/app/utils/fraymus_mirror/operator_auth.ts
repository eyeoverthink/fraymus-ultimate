/**
 * FRAYMUS Mirror operator auth: the endpoints that MINT signed approvals (POST /api/mirror/grant and
 * POST /api/mirror/handoff) need a shared operator token. The admin has no user accounts or sessions, so the token
 * comes from FRAYMUS_MIRROR_OPERATOR_TOKEN and is sent as the x-fraymus-operator-token header (or
 * Authorization: Bearer <token>). OPTIONAL: when the variable is unset (the default) the check is off and local
 * callers work exactly as before; once it is set (at least 16 characters) every grant/handoff request must carry it.
 * This only gates who may ask for a signature; the HMAC PermissionGrant / ConfirmationGate / ReceiptChain contract
 * is unchanged.
 */
import { createHash, timingSafeEqual } from 'node:crypto'

export const OPERATOR_TOKEN_ENV = 'FRAYMUS_MIRROR_OPERATOR_TOKEN'
export const OPERATOR_TOKEN_HEADER = 'x-fraymus-operator-token'
export const MIN_OPERATOR_TOKEN_LENGTH = 16

export type OperatorAuthResult = { ok: true; enforced: boolean } | { ok: false; status: 401 | 503; error: string }

export function configuredOperatorToken(env: Record<string, string | undefined> = process.env): string | null {
  const t = (env[OPERATOR_TOKEN_ENV] ?? '').trim()
  return t || null
}

/** The token a request presents: the operator header first, else an Authorization: Bearer value. */
export function presentedOperatorToken(headerValue: string | undefined | null, authorization: string | undefined | null): string | null {
  const h = (headerValue ?? '').trim()
  if (h) return h
  const m = /^Bearer\s+(.+)$/i.exec((authorization ?? '').trim())
  return m ? m[1].trim() : null
}

const digest = (s: string) => createHash('sha256').update(s, 'utf8').digest()

export function checkOperatorToken(presented: string | null | undefined, configured: string | null | undefined): OperatorAuthResult {
  // Off unless configured: no token set = open, as before this check existed.
  if (!configured) return { ok: true, enforced: false }
  if (configured.length < MIN_OPERATOR_TOKEN_LENGTH)
    return { ok: false, status: 503, error: OPERATOR_TOKEN_ENV + ' is set but shorter than ' + MIN_OPERATOR_TOKEN_LENGTH + ' characters' }
  if (!presented) return { ok: false, status: 401, error: 'operator token required (' + OPERATOR_TOKEN_HEADER + ' header)' }
  // Compare fixed-length digests so neither the length nor the content leaks through timing.
  if (!timingSafeEqual(digest(presented), digest(configured))) return { ok: false, status: 401, error: 'invalid operator token' }
  return { ok: true, enforced: true }
}
