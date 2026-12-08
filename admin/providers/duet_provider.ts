import logger from '@adonisjs/core/services/logger'
import type { ApplicationService } from '@adonisjs/core/types'

/** Fraymus Ultimate (stage 5): starts the Duet scheduler in the web process. It does nothing while Duet is off. */
export default class DuetProvider {
  constructor(protected app: ApplicationService) {}

  async ready() {
    if (this.app.getEnvironment() !== 'web' || process.env.NODE_ENV === 'test') return
    setImmediate(async () => {
      try {
        const { duetService } = await import('#services/duet_service')
        await (await duetService()).start()
      } catch (e) {
        logger.warn(`[DuetProvider] not started: ${(e as Error).message}`)
      }
    })
  }
}
