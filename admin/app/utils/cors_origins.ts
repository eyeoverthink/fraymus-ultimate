/**
 * CORS allowlist for the admin (config/cors.ts). Allowed: same-origin requests, plus either the comma-separated
 * origins in CORS_ALLOWED_ORIGINS (exact scheme://host[:port] matches) or, when that is unset, localhost origins
 * (localhost, 127.0.0.1, [::1] on any port). There is no wildcard: '*' entries are ignored.
 * Map tiles/assets keep their own anonymous read-only CORS in maps_cors_middleware.
 */
export const CORS_ORIGINS_ENV = 'CORS_ALLOWED_ORIGINS'
export const LOCALHOST_HOSTNAMES = new Set(['localhost', '127.0.0.1', '[::1]'])

export type CorsAllowlist = { origins: Set<string>; localhostDefault: boolean }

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

export function parseCorsAllowlist(raw: string | undefined | null): CorsAllowlist {
  const origins = new Set<string>()
  for (const part of String(raw ?? '').split(',')) {
    const o = normalizeOrigin(part)
    if (o) origins.add(o)
  }
  return { origins, localhostDefault: origins.size === 0 }
}

export function isLocalhostOrigin(origin: string): boolean {
  const o = normalizeOrigin(origin)
  if (!o) return false
  return LOCALHOST_HOSTNAMES.has(new URL(o).hostname)
}

/** True when the browser Origin may read the response. host is the request's Host header (for same-origin). */
export function isCorsOriginAllowed(origin: string | undefined | null, allow: CorsAllowlist, host?: string | null): boolean {
  const o = normalizeOrigin(origin ?? '')
  if (!o) return false
  if (host && new URL(o).host === String(host).trim().toLowerCase()) return true
  if (allow.origins.has(o)) return true
  return allow.localhostDefault && isLocalhostOrigin(o)
}
