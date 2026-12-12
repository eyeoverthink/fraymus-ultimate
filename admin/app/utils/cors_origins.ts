/**
 * CORS origin policy for the admin API. Default: no cross-origin access at all (the admin UI is served from the same
 * origin, so it never needs CORS). Extra origins are opt-in via CORS_ALLOWED_ORIGINS, a comma-separated list of exact
 * origins such as "http://192.168.1.20:8085,https://fraymus.example". "*" is rejected on purpose: with credentials
 * enabled it would reflect any origin, which is the open-CORS hole this replaces.
 *
 * Map tiles/assets keep their own anonymous read-only CORS in app/middleware/maps_cors_middleware.ts.
 * Pure (no env import) so tests can build the exact config the app uses.
 */
import type { CorsConfig } from '@adonisjs/cors/types'

/** Normalises one origin to scheme://host[:port] (lowercase, no path or trailing slash); null when not a valid http(s) origin. */
export function normalizeOrigin(raw: string): string | null {
  const s = String(raw ?? '').trim()
  if (!s || s === '*' || s === 'null') return null
  try {
    const u = new URL(s)
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return null
    return u.origin.toLowerCase()
  } catch {
    return null
  }
}

/** Parses CORS_ALLOWED_ORIGINS; invalid entries and "*" are dropped. */
export function parseAllowedOrigins(value: string | null | undefined): string[] {
  const out = new Set<string>()
  for (const part of String(value ?? '').split(',')) {
    const o = normalizeOrigin(part)
    if (o) out.add(o)
  }
  return [...out]
}

export function isAllowedOrigin(
  origin: string | null | undefined,
  allowed: readonly string[]
): boolean {
  const o = normalizeOrigin(String(origin ?? ''))
  return o !== null && allowed.includes(o)
}

/** The config/cors.ts object, built from the raw CORS_ALLOWED_ORIGINS value. */
export function buildCorsConfig(allowedOriginsEnv: string | null | undefined): CorsConfig {
  const allowed = parseAllowedOrigins(allowedOriginsEnv)
  return {
    enabled: true,
    origin: (origin: string) => isAllowedOrigin(origin, allowed),
    methods: ['GET', 'HEAD', 'POST', 'PUT', 'DELETE'],
    headers: true,
    exposeHeaders: [],
    credentials: true,
    maxAge: 90,
  }
}
