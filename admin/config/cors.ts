import { defineConfig } from '@adonisjs/cors'
import { CORS_ORIGINS_ENV, isCorsOriginAllowed, parseCorsAllowlist } from '../app/utils/cors_origins.js'

/**
 * Configuration options to tweak the CORS policy. The following
 * options are documented on the official documentation website.
 * NOTE: maps routes have their own CORS handling. Config applied
 * here may be overwritten on those routes.
 *
 * Origins: same-origin, plus CORS_ALLOWED_ORIGINS (comma-separated, exact
 * scheme://host[:port]) or, when unset, localhost origins only.
 *
 * https://docs.adonisjs.com/guides/security/cors
 */
const allowlist = parseCorsAllowlist(process.env[CORS_ORIGINS_ENV])

const corsConfig = defineConfig({
  enabled: true,
  origin: (requestOrigin, ctx) => isCorsOriginAllowed(requestOrigin, allowlist, ctx.request.header('host')),
  methods: ['GET', 'HEAD', 'POST', 'PUT', 'DELETE'],
  headers: true,
  exposeHeaders: [],
  credentials: true,
  maxAge: 90,
})

export default corsConfig
