import type { HttpContext } from '@adonisjs/core/http'
import type { NextFn } from '@adonisjs/core/types/http'
import {
  OPERATOR_TOKEN_HEADER,
  checkOperatorToken,
  configuredOperatorToken,
  presentedOperatorToken,
} from '../utils/fraymus_mirror/operator_auth.js'

/** Guards the FRAYMUS Mirror endpoints that mint signed grants and handoffs (see utils/fraymus_mirror/operator_auth.ts). */
export default class MirrorOperatorAuthMiddleware {
  async handle({ request, response }: HttpContext, next: NextFn) {
    const presented = presentedOperatorToken(request.header(OPERATOR_TOKEN_HEADER), request.header('authorization'))
    const verdict = checkOperatorToken(presented, configuredOperatorToken())
    if (!verdict.ok) return response.status(verdict.status).json({ error: verdict.error })
    return next()
  }
}
