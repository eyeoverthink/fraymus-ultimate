import type { HttpContext } from '@adonisjs/core/http'
import type { NextFn } from '@adonisjs/core/types/http'
import env from '#start/env'
import {
  authorizeMirrorOperator,
  MIRROR_OPERATOR_HEADER,
  resolveMirrorOperatorToken,
} from '../utils/fraymus_mirror/operator_auth.js'

/**
 * Require a server-held operator secret before minting Mirror PermissionGrants or SVA handoffs.
 * Matches the bearer-key pattern used elsewhere (Creator Packs / hosted content): no user session
 * exists in this app, so Authorization: Bearer or x-fraymus-operator carries the secret.
 */
export default class MirrorOperatorAuthMiddleware {
  async handle({ request, response }: HttpContext, next: NextFn) {
    const expected = resolveMirrorOperatorToken(env.get('FRAYMUS_MIRROR_OPERATOR_TOKEN'), env.get('APP_KEY'))
    const result = authorizeMirrorOperator({
      authorization: request.header('authorization'),
      operatorHeader: request.header(MIRROR_OPERATOR_HEADER),
      expectedToken: expected,
    })
    if (!result.ok) return response.status(result.status).json({ error: result.error })
    return next()
  }
}
