import { defineConfig } from '@adonisjs/cors'
import env from '#start/env'
import { buildCorsConfig } from '../app/utils/cors_origins.js'

/**
 * CORS policy. Only origins listed in CORS_ALLOWED_ORIGINS (comma-separated, exact scheme://host:port) get CORS
 * headers; by default no cross-origin access is allowed, since the admin UI is same-origin. See app/utils/cors_origins.ts.
 * NOTE: maps routes have their own CORS handling. Config applied
 * here may be overwritten on those routes.
 *
 * https://docs.adonisjs.com/guides/security/cors
 */
const corsConfig = defineConfig(buildCorsConfig(env.get('CORS_ALLOWED_ORIGINS')))

export default corsConfig
