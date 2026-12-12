/**
 * Security fixes: Mirror grant/handoff operator auth, CORS origin allowlist, UI Agent Squad Auto-Click default and
 * allowlist-first human gate. Plain-node suite: npm run test:unit
 */
import * as assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { test } from 'node:test'
import CorsMiddleware from '@adonisjs/cors/cors_middleware'
import FraymusMirrorController from '../../app/controllers/fraymus_mirror_controller.js'
import {
  checkOperatorToken,
  presentedOperatorToken,
  OPERATOR_TOKEN_ENV,
} from '../../app/utils/fraymus_mirror/operator_auth.js'
import {
  buildCorsConfig,
  isAllowedOrigin,
  parseAllowedOrigins,
} from '../../app/utils/cors_origins.js'
import {
  AUTO_CLICK_DEFAULT,
  UiHumanGate,
  classifyClick,
  planUiCommand,
  type ClickStep,
} from '../../app/utils/agent_tools/ui_agent_squad.js'

const SECRET = 'test-operator-token-0123456789'

// ── Mirror operator auth ─────────────────────────────────────────────────────────────────────────────────────────────
function fakeCtx(
  headers: Record<string, string> = {},
  body: Record<string, unknown> = { scopes: ['exec'] }
) {
  const out: { status?: number; body?: any } = {}
  let touchedBody = false
  const ctx: any = {
    request: {
      header: (n: string) => headers[n.toLowerCase()],
      input: (k: string) => {
        touchedBody = true
        return body[k]
      },
      body: () => {
        touchedBody = true
        return body
      },
    },
    response: {
      status: (c: number) => {
        out.status = c
        return {
          json: (b: unknown) => {
            out.body = b
            return out
          },
        }
      },
    },
  }
  return { ctx, out, touched: () => touchedBody }
}

async function withEnv<T>(value: string | undefined, fn: () => Promise<T>): Promise<T> {
  const prev = process.env[OPERATOR_TOKEN_ENV]
  if (value === undefined) delete process.env[OPERATOR_TOKEN_ENV]
  else process.env[OPERATOR_TOKEN_ENV] = value
  try {
    return await fn()
  } finally {
    if (prev === undefined) delete process.env[OPERATOR_TOKEN_ENV]
    else process.env[OPERATOR_TOKEN_ENV] = prev
  }
}

test('operator token check: fails closed when unset/short, 401 when missing or wrong, ok when it matches', () => {
  assert.equal((checkOperatorToken(SECRET, undefined) as any).status, 503)
  assert.equal((checkOperatorToken('short', 'short') as any).status, 503)
  assert.equal((checkOperatorToken(null, SECRET) as any).status, 401)
  assert.equal((checkOperatorToken('wrong-token-0123456789', SECRET) as any).status, 401)
  assert.deepEqual(checkOperatorToken(SECRET, SECRET), { ok: true })
  assert.equal(
    presentedOperatorToken((n) => (({ authorization: 'Bearer ' + SECRET }) as any)[n]),
    SECRET
  )
  assert.equal(
    presentedOperatorToken((n) => (({ 'x-fraymus-admin-token': SECRET }) as any)[n]),
    SECRET
  )
  assert.equal(
    presentedOperatorToken(() => undefined),
    null
  )
})

test('POST /api/mirror/grant and /handoff reject unauthenticated callers before minting anything', async () => {
  const c = new FraymusMirrorController()
  await withEnv(SECRET, async () => {
    for (const method of ['grant', 'handoff'] as const) {
      for (const headers of <Record<string, string>[]>[
        {},
        { authorization: 'Bearer nope-nope-nope-nope' },
        { 'x-fraymus-admin-token': 'nope-nope-nope-nope' },
        { authorization: 'Basic ' + SECRET },
      ]) {
        const f = fakeCtx(headers)
        await (c as any)[method](f.ctx)
        assert.equal(f.out.status, 401, method + ' ' + JSON.stringify(headers))
        assert.match(String(f.out.body?.error), /operator token/)
        assert.equal(f.touched(), false, method + ' must not read the body before auth')
      }
    }
  })
  await withEnv(undefined, async () => {
    for (const method of ['grant', 'handoff'] as const) {
      const f = fakeCtx({ authorization: 'Bearer ' + SECRET })
      await (c as any)[method](f.ctx)
      assert.equal(f.out.status, 503, method + ' is disabled when no secret is configured')
      assert.match(String(f.out.body?.error), /FRAYMUS_MIRROR_ADMIN_TOKEN/)
    }
  })
})

// ── CORS ─────────────────────────────────────────────────────────────────────────────────────────────────────────────
async function cors(
  envValue: string | undefined,
  method: string,
  origin: string | undefined,
  extra: Record<string, string> = {}
) {
  const mw = new CorsMiddleware(buildCorsConfig(envValue))
  const reqHeaders: Record<string, string | undefined> = { origin, ...extra }
  const resHeaders: Record<string, string> = {}
  let status = 200
  let nextCalled = false
  const ctx: any = {
    request: { header: (n: string) => reqHeaders[n.toLowerCase()], method: () => method },
    response: {
      header: (k: string, v: unknown) => {
        resHeaders[k.toLowerCase()] = String(v)
      },
      status: (s: number) => {
        status = s
        return { send: () => {} }
      },
    },
  }
  await mw.handle(ctx, async () => {
    nextCalled = true
  })
  return { resHeaders, status, nextCalled }
}

test('CORS: no cross-origin access by default, only exact allowlisted origins, never "*"', async () => {
  assert.deepEqual(
    parseAllowedOrigins(
      ' http://192.168.1.20:8085 , https://Fraymus.Example/ ,*,javascript:alert(1),nonsense'
    ),
    ['http://192.168.1.20:8085', 'https://fraymus.example']
  )
  assert.equal(
    isAllowedOrigin('https://evil.example', parseAllowedOrigins('https://fraymus.example')),
    false
  )
  assert.equal(isAllowedOrigin('null', parseAllowedOrigins('null')), false)

  const evilPost = await cors(undefined, 'POST', 'https://evil.example')
  assert.equal(evilPost.resHeaders['access-control-allow-origin'], undefined)
  assert.equal(evilPost.nextCalled, true)
  const star = await cors('*', 'GET', 'https://evil.example')
  assert.equal(star.resHeaders['access-control-allow-origin'], undefined)
  const pre = await cors(undefined, 'OPTIONS', 'https://evil.example', {
    'access-control-request-method': 'POST',
    'access-control-request-headers': 'x-fraymus-admin-token',
  })
  assert.equal(pre.resHeaders['access-control-allow-origin'], undefined)
  assert.equal(pre.status, 204)

  const allowed = await cors('https://fraymus.example', 'POST', 'https://fraymus.example')
  assert.equal(allowed.resHeaders['access-control-allow-origin'], 'https://fraymus.example')
  const other = await cors('https://fraymus.example', 'POST', 'https://evil.example')
  assert.equal(other.resHeaders['access-control-allow-origin'], undefined)
  const sameNoOrigin = await cors(undefined, 'POST', undefined)
  assert.equal(sameNoOrigin.nextCalled, true)
})

// ── UI Agent Squad ───────────────────────────────────────────────────────────────────────────────────────────────────
test('Auto-Click defaults OFF in the planner and in the drawer', async () => {
  assert.equal(AUTO_CLICK_DEFAULT, false)
  const clickables = [{ ref: 'r', tag: 'button', text: 'Refresh' }]
  const s = planUiCommand('click Refresh', { path: '/home', clickables } as any)
    .steps[0] as ClickStep
  assert.deepEqual([s.elementRef, s.requiresHumanGate, s.autoExecute], ['r', false, false])
  const src = await readFile(
    new URL('../../inertia/components/ui_squad/UiAgentSquad.tsx', import.meta.url),
    'utf8'
  )
  assert.match(src, /load\(K_AUTO, AUTO_CLICK_DEFAULT, localStorage\)/)
  assert.match(src, /K_AUTO = 'uas:autoClick:v2'/)
})

test('destructive and state-changing labels are human-gated even with Auto-Click ON; unknown labels too', () => {
  const labels = [
    'Apply update',
    'Apply',
    'Stop service',
    'Stop',
    'Restart',
    'Restart service',
    'Kill',
    'Kill process',
    'Trash',
    'Move to trash',
    'Save',
    'Save settings',
    'Install',
    'Update now',
    'Approve grant',
    'Run code (signed handoff)',
    'Shut down',
    'Reboot',
    'Submit',
    'Start service',
    'Download model',
    'Frobnicate',
  ]
  for (const label of labels) {
    assert.equal(classifyClick(label).requiresHumanGate, true, label)
    const clickables = [{ ref: 'x', tag: 'button', text: label }]
    const s = planUiCommand('click ' + label, { path: '/home', autoClick: true, clickables })
      .steps[0] as ClickStep
    assert.equal(s.kind, 'click', label)
    assert.equal(s.requiresHumanGate, true, label)
    assert.equal(s.autoExecute, false, label)
  }
  // a safe-looking command that lands on a destructive control is gated by the control's own label
  const s = planUiCommand('click refresh', {
    path: '/home',
    autoClick: true,
    clickables: [{ ref: 'k', tag: 'button', text: 'Refresh', title: 'Restart all services' }],
  }).steps[0] as ClickStep
  assert.equal(s.requiresHumanGate, true)
  // allowlisted safe actions still auto-run when the operator turns Auto-Click on
  for (const safe of [
    'Refresh',
    'Next',
    'Copy JSON report',
    'Run pre-flight checks',
    'Models',
    'Close',
    'Show details',
  ]) {
    assert.equal(classifyClick(safe).requiresHumanGate, false, safe)
  }
})

test('the human gate still only releases on a trusted UI click', () => {
  const g = new UiHumanGate()
  const p = g.request('click', 'Stop service', classifyClick('Stop service').reason)
  assert.deepEqual(g.confirm(p.id, 'auto-click'), { ok: false, error: 'not-human' })
  assert.equal(g.confirm(p.id, 'ui-click', true).ok, true)
})
