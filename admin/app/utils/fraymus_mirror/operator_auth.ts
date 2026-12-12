/**
 * Operator auth for the Mirror endpoints that MINT authority: POST /api/mirror/grant (signed PermissionGrant) and
 * POST /api/mirror/handoff (signed SVA handoff). The admin app has no user/session auth (no @adonisjs/auth, session
 * middleware commented out in start/kernel.ts), so these routes require a server-held secret instead:
 * FRAYMUS_MIRROR_ADMIN_TOKEN, sent as `Authorization: Bearer <token>` or `x-fraymus-admin-token: <token>`.
 *
 * Fails closed: when the secret is not configured, minting is disabled (503) rather than open. Pure apart from
 * node:crypto so the unit tests can exercise it without booting AdonisJS.
 */
import { createHash, timingSafeEqual } from 'node:crypto'

export const OPERATOR_TOKEN_ENV = 'FRAYMUS_MIRROR_ADMIN_TOKEN'
export const OPERATOR_TOKEN_HEADER = 'x-fraymus-admin-token'
/** Shorter secrets are treated as unset so a placeholder like "x" can never open minting. */
export const MIN_OPERATOR_TOKEN_LENGTH = 16

export type OperatorAuthResult = { ok: true } | { ok: false; status: 401 | 503; error: string }

/** Reads the presented token from Authorization: Bearer or the x-fraymus-admin-token header. */
export function presentedOperatorToken(
  header: (name: string) => string | undefined | null
): string | null {
  const auth = String(header('authorization') ?? '').trim()
  const m = /^Bearer\s+(.+)$/i.exec(auth)
  if (m && m[1].trim()) return m[1].trim()
  const h = String(header(OPERATOR_TOKEN_HEADER) ?? '').trim()
  return h || null
}

function digest(s: string): Buffer {
  return createHash('sha256').update(s, 'utf8').digest()
}

/** Constant-time comparison of the presented token against the configured secret. */
export function checkOperatorToken(
  presented: string | null | undefined,
  configured: string | null | undefined
): OperatorAuthResult {
  const secret = String(configured ?? '').trim()
  if (secret.length < MIN_OPERATOR_TOKEN_LENGTH) {
    return {
      ok: false,
      status: 503,
      error:
        'Mirror grant/handoff minting is disabled: set ' +
        OPERATOR_TOKEN_ENV +
        ' (at least ' +
        MIN_OPERATOR_TOKEN_LENGTH +
        ' characters) on the server.',
    }
  }
  if (!presented)
    return {
      ok: false,
      status: 401,
      error:
        'operator token required (Authorization: Bearer <token> or ' + OPERATOR_TOKEN_HEADER + ')',
    }
  if (!timingSafeEqual(digest(presented), digest(secret)))
    return { ok: false, status: 401, error: 'invalid operator token' }
  return { ok: true }
}

type AuthCtx = {
  request: { header(name: string): string | undefined | null }
  response: { status(code: number): { json(body: unknown): unknown } }
}

/** Returns null when the caller is the operator; otherwise writes the 401/503 JSON response and returns it. */
export function denyUnlessOperator(
  ctx: AuthCtx,
  configured: string | null | undefined = process.env[OPERATOR_TOKEN_ENV]
): unknown | null {
  const r = checkOperatorToken(
    presentedOperatorToken((n) => ctx.request.header(n)),
    configured
  )
  if (r.ok) return null
  return ctx.response.status(r.status).json({ error: r.error })
}
