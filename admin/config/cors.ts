import env from '#start/env'
import { defineConfig } from '@adonisjs/cors'
import { resolveCorsOrigins } from '../app/utils/cors_origins.js'

/**
 * Configuration options to tweak the CORS policy. The following
 * options are documented on the official documentation website.
 * NOTE: maps routes have their own CORS handling. Config applied
 * here may be overwritten on those routes.
 *
 * Origins are limited to CORS_ORIGINS (comma-separated) or, when that is
 * unset, the origin of URL. A bare "*" is never used with credentials.
 *
 * https://docs.adonisjs.com/guides/security/cors
 */
const corsConfig = defineConfig({
  enabled: true,
  origin: resolveCorsOrigins(env.get('CORS_ORIGINS'), env.get('URL')),
  methods: ['GET', 'HEAD', 'POST', 'PUT', 'DELETE'],
  headers: true,
  exposeHeaders: [],
  credentials: true,
  maxAge: 90,
})

export default corsConfig
