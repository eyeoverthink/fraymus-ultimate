import logger from '@adonisjs/core/services/logger'
import type { ApplicationService } from '@adonisjs/core/types'

/** Fraymus Ultimate (Maestro): on startup, copy seed skills that the live workspace does not have yet (never overwrites). */
export default class SkillsSeedProvider {
  constructor(protected app: ApplicationService) {}

  async ready() {
    if (this.app.getEnvironment() !== 'web' || process.env.NODE_ENV === 'test') return
    setImmediate(async () => {
      try {
        const { workspaceActive } = await import('../app/utils/agent_tools/sandbox_env.js')
        if (!workspaceActive()) return
        const { syncSeedSkills } = await import('../app/utils/agent_tools/skills_seed.js')
        const r = await syncSeedSkills()
        if (r.copied.length)
          logger.info('[SkillsSeed] copied new skills: ' + r.copied.join(', ') + (r.readmeRows.length ? '; README rows added: ' + r.readmeRows.join(', ') : ''))
        else logger.info('[SkillsSeed] no new seed skills (' + r.kept + ' already present' + (r.skippedReason ? ', ' + r.skippedReason : '') + ')')
      } catch (e) {
        logger.warn('[SkillsSeed] not synced: ' + (e as Error).message)
      }
    })
  }
}
