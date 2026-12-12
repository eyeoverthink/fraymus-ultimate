/**
 * Resolve CORS allow-list origins for the admin app.
 * Prefer CORS_ORIGINS (comma-separated). Fall back to the origin of URL.
 * Bare "*" is ignored so credentials-mode CORS never reflects arbitrary Origins.
 */
export function resolveCorsOrigins(corsOrigins: string | undefined | null, appUrl: string | undefined | null): string[] {
  const fromEnv = String(corsOrigins ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter((s) => s && s !== '*')
  if (fromEnv.length) return [...new Set(fromEnv)]

  const url = String(appUrl ?? '').trim()
  if (!url) return []
  try {
    return [new URL(url).origin]
  } catch {
    return []
  }
}

/** True when a request Origin is allowed (missing Origin is same-origin / non-browser and is fine). */
export function isOriginAllowed(origin: string | null | undefined, allowed: readonly string[]): boolean {
  if (!origin) return true
  return allowed.includes(origin)
}
