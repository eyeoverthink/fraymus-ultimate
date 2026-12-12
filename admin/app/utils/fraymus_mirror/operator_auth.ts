/**
 * FRAYMUS Mirror: operator auth for grant/handoff minting.
 * There is no admin login session in this app (session middleware is off), so minting uses a
 * server-held secret: FRAYMUS_MIRROR_OPERATOR_TOKEN when set, otherwise APP_KEY. Callers send
 * Authorization: Bearer <token> or x-fraymus-operator: <token>. The Mirror panel injects the
 * token when the HTML is served so same-origin UI keeps working; unauthenticated POSTs are refused.
 */
import { timingSafeEqual } from 'node:crypto'

export const MIRROR_OPERATOR_HEADER = 'x-fraymus-operator'

export function resolveMirrorOperatorToken(operatorToken: string | undefined, appKey: string): string {
  const t = (operatorToken ?? '').trim()
  return t || appKey
}

export function extractBearer(authorization: string | null | undefined): string | null {
  if (!authorization) return null
  const m = /^Bearer\s+(\S+)/i.exec(authorization.trim())
  return m ? m[1] : null
}

function safeEqual(a: string, b: string): boolean {
  const ba = Buffer.from(a)
  const bb = Buffer.from(b)
  if (ba.length !== bb.length) return false
  return timingSafeEqual(ba, bb)
}

export type MirrorAuthResult = { ok: true } | { ok: false; status: 401; error: string }

/** Pure check used by the middleware and unit tests. */
export function authorizeMirrorOperator(input: {
  authorization?: string | null
  operatorHeader?: string | null
  expectedToken: string
}): MirrorAuthResult {
  const expected = (input.expectedToken ?? '').trim()
  if (!expected) return { ok: false, status: 401, error: 'mirror operator credentials are not configured' }
  const provided =
    extractBearer(input.authorization) ??
    (typeof input.operatorHeader === 'string' && input.operatorHeader.trim() ? input.operatorHeader.trim() : null)
  if (!provided || !safeEqual(provided, expected)) {
    return { ok: false, status: 401, error: 'mirror operator credentials required' }
  }
  return { ok: true }
}
