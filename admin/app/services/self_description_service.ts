/**
 * Fraymus Ultimate: gathers what this install has (installed apps, library books, map regions, terrain, drug
 * reference, settings) for the assistant's description of itself (see app/utils/self_description.ts). Read-only;
 * each part that cannot be read is left out rather than guessed. Cached for five minutes.
 */
import logger from '@adonisjs/core/services/logger'
import KVStore from '#models/kv_store'
import Service from '#models/service'
import { DrugReferenceService } from '#services/drug_reference_service'
import { LibrarySearchService } from '#services/library_search_service'
import { TerrainService } from '#services/terrain_service'
import { SERVICE_NAMES } from '../../constants/service_names.js'
import { describeSelf, type SelfFacts } from '../utils/self_description.js'

const TTL_MS = 5 * 60_000

export class SelfDescriptionService {
  private static cache: { facts: Omit<SelfFacts, 'model'>; at: number } | null = null

  private async facts(): Promise<Omit<SelfFacts, 'model'>> {
    const cached = SelfDescriptionService.cache
    if (cached && Date.now() - cached.at < TTL_MS) return cached.facts
    const part = async <T>(label: string, fn: () => Promise<T>, fallback: T): Promise<T> => {
      try {
        return await fn()
      } catch (err) {
        logger.debug(
          `[SelfDescription] ${label} left out: ${err instanceof Error ? err.message : err}`
        )
        return fallback
      }
    }
    const services = await part(
      'apps',
      () => Service.query().where('installed', true).andWhere('is_dependency_service', false),
      [] as Service[]
    )
    // the library and the assistant are described by their content below, not as apps
    const apps = services
      .filter(
        (s) => s.service_name !== SERVICE_NAMES.KIWIX && s.service_name !== SERVICE_NAMES.OLLAMA
      )
      .map((s) => ({ name: s.friendly_name || s.service_name, description: s.description }))
    const books = await part(
      'books',
      async () => {
        const all = await new LibrarySearchService().books()
        return [...new Set(all.map((b) => b.title).filter(Boolean))].sort((a, b) =>
          a.localeCompare(b)
        )
      },
      [] as string[]
    )
    const regions = await part('maps', () => new TerrainService().regions(), [])
    const facts = {
      name: String((await KVStore.getValue('ai.assistantCustomName')) || 'AI Assistant'),
      apps,
      books,
      mapRegions: regions.map((r) => r.region),
      terrainRegions: regions.filter((r) => r.done > 0).map((r) => r.region),
      placeAnswers: ((await KVStore.getValue('library.placeAnswers')) ?? true) !== false,
      libraryAnswers: ((await KVStore.getValue('library.groundAnswers')) ?? true) !== false,
      documentSearch: ((await KVStore.getValue('rag.enabled')) ?? true) !== false,
      drugLabels: await part('drug reference', () => new DrugReferenceService().rowCount(), 0),
    }
    SelfDescriptionService.cache = { facts, at: Date.now() }
    return facts
  }

  /** The system note describing this install, for the model that will answer. */
  async describe(model: string, tools: string[] = []): Promise<string> {
    return describeSelf({ ...(await this.facts()), model, tools })
  }
}
