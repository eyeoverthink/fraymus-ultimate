// Live HTTP smoke + mandatory gates for the FRAYMUS Mirror, run inside nomad_admin against its own port.
const B = process.env.MIRROR_BASE || 'http://127.0.0.1:8080'
const OPERATOR = process.env.FRAYMUS_MIRROR_OPERATOR_TOKEN || process.env.APP_KEY || ''
let pass = 0, fail = 0
const check = (name, ok, info = '') => { ok ? pass++ : fail++; console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${info ? ' — ' + info : ''}`) }
const get = async (p) => { const r = await fetch(B + p); return { status: r.status, body: await r.json().catch(() => null) } }
const post = async (p, b, { auth = false } = {}) => {
  const headers = { 'content-type': 'application/json' }
  if (auth && OPERATOR) headers.authorization = 'Bearer ' + OPERATOR
  const r = await fetch(B + p, { method: 'POST', headers, body: JSON.stringify(b) })
  return { status: r.status, headers: r.headers, body: await r.json().catch(() => null) }
}
const skill = async (id, grant, input) => { const r = await post('/api/mirror/skills/' + id.replace('.', '/'), { grant, input }); if (r.body) r.body.ok = ['OK', 'HEALED'].includes(r.body.status); return r }
const short = (x) => JSON.stringify(x).slice(0, 220)

const panel = await fetch(B + '/mirror'); const html = await panel.text()
check('panel /mirror (3 surfaces + label)', panel.status === 200 && html.includes('Command &amp; Chat Canvas') && html.includes('Live Telemetry') && html.includes('fraymus start'))
const st = await get('/api/mirror/status')
check('status: label + 12 namespaces', st.status === 200 && st.body.label.startsWith('Mirror, not copy') && st.body.skills.length === 12, `${st.body?.backend?.status} active=${st.body?.activeModel} chain=${st.body?.receipts?.ok}`)
const sk = await get('/api/mirror/skills'); check('skills list', sk.status === 200 && sk.body.length >= 17, `${sk.body?.length} skills`)
const mo = await get('/v1/models'); check('/v1/models', mo.status === 200 ? mo.body.data.length > 0 : mo.body?.error?.message?.includes('NOT CONNECTED'), `${mo.status} ${(mo.body?.data || []).map((m) => m.id).join(',').slice(0, 120)}`)
const model = (mo.body?.data || []).map((m) => m.id).find((i) => i.startsWith('llama3.1')) || (mo.body?.data || [])[0]?.id
const ch = await post('/v1/chat/completions', { model, messages: [{ role: 'user', content: 'Reply with exactly the word OK.' }], max_tokens: 8, temperature: 0 })
check('/v1/chat/completions (non-stream)', ch.status === 200 && !!ch.body?.choices?.[0]?.message, `${model}: ${short(ch.body?.choices?.[0]?.message?.content)} receipt=${ch.headers.get('x-fraymus-receipt')?.slice(0, 12)}`)
const sr = await fetch(B + '/v1/chat/completions', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ model, stream: true, max_tokens: 8, messages: [{ role: 'user', content: 'Say hi' }] }) })
const stxt = await sr.text(); check('/v1/chat/completions (stream SSE)', sr.status === 200 && stxt.includes('data:'), `${stxt.split('data:').length - 1} chunks`)

const deniedGrant = await post('/api/mirror/grant', { scopes: ['read'] })
check('GATE auth: unauthenticated grant minting refused', deniedGrant.status === 401, short(deniedGrant.body))
const deniedHandoff = await post('/api/mirror/handoff', { lang: 'bash', code: 'echo x', approved: true, approver: 'live-test' })
check('GATE auth: unauthenticated handoff minting refused', deniedHandoff.status === 401, short(deniedHandoff.body))
const g = async (scopes) => (await post('/api/mirror/grant', { scopes }, { auth: true })).body.grant
const full = await g(['read', 'write', 'network', 'exec', 'browser', 'gpu', 'remote'])
const readOnly = await g(['read'])
check('GATE auth: authenticated grant minting works', !!full?.signature, full?.sessionId)
console.log('--- mandatory gates over HTTP')
const r0 = await skill('sandbox_exec.run', undefined, { handoff: {} }); check('GATE 0: no grant -> BLOCKED', r0.status === 403 && r0.body.receipt.status === 'BLOCKED', r0.body.error)
const tampered = { ...full, scopes: [...full.scopes] }; tampered.sessionId = 'forged'
const r0b = await skill('model_hub.catalog', tampered, {}); check('GATE 0b: forged grant -> BLOCKED', r0b.status === 403, r0b.body.error)
const unsigned = { lang: 'bash', code: 'echo hi', permissions: { read: true }, approved: true }
const r1 = await skill('sandbox_exec.run', full, { handoff: unsigned }); check('GATE 1: unsigned handoff rejected', r1.body.ok === false && /unsigned|signature/i.test(r1.body.error || ''), r1.body.error)
const r2 = await skill('train_engine.queue', full, { model: 'qwen4', dataset: 'none', type: 'lora', rank: 16 }); check('GATE 2: train without evidence blocked', r2.body.ok === false && r2.body.receipt.status !== 'OK', r2.body.error)
const r4 = await skill('browser_use.action', readOnly, { type: 'open', url: 'https://example.com' }); check('GATE 4: browser without permission blocked', r4.status === 403 && r4.body.receipt.status === 'BLOCKED', r4.body.error)
const r5 = await skill('model_export.export', full, { jobId: 'nope', format: 'gguf', receipt: '0'.repeat(64) }); check('GATE 5: export without receipt blocked', r5.body.ok === false, r5.body.error)
const r6 = await skill('remote_tunnel.check', full, { host: '0.0.0.0' }); check('GATE 6: unsecured remote blocked', r6.body.ok === false, r6.body.error)
console.log('--- working paths')
const h = (await post('/api/mirror/handoff', { lang: 'bash', code: 'echo mirror-ok; id -u; (getent hosts nomad_mysql || echo no-mysql-dns)', permissions: { read: true }, approved: true, approver: 'live-test' }, { auth: true })).body
const r7 = await skill('sandbox_exec.run', full, { handoff: h.handoff }); check('signed handoff runs in sandbox (network none)', r7.body.ok === true && /mirror-ok/.test(JSON.stringify(r7.body.output)), short(r7.body.output))
const r7b = await skill('sandbox_exec.run', full, { handoff: h.handoff }); check('handoff replay rejected', r7b.body.ok === false, r7b.body.error)
const r8 = await skill('research_rag.deep_research', full, { question: 'What is the Ollama OpenAI-compatible API?', maxPages: 2 }); check('deep research: cited report or honest REFUSED', r8.body.ok ? /\[S1\]/.test(JSON.stringify(r8.body.output)) : /REFUSED|no search/i.test(JSON.stringify(r8.body)), short(r8.body.output?.status || r8.body.error))
const r9 = await skill('browser_use.action', full, { type: 'read', url: 'https://example.com' }); check('browser read with permission (logged)', r9.body.ok === true, short(r9.body.output?.title || r9.body.error))
const r10 = await skill('agent_bridge.connect', full, { agent: 'codex', model: model || 'llama3.1:8b' }); check('agent_bridge.connect: UUID + receipt', r10.body.ok === true && /[0-9a-f-]{36}/.test(JSON.stringify(r10.body.output)), short(r10.body.output?.correlationId))
const r11 = await skill('media_studio.generate', full, { kind: 'image', slot: 'flux', text: 'x' }); check('media without provenance blocked', r11.body.ok === false, r11.body.error)
const r12 = await skill('media_studio.slots', full, {}); check('media slots honest', r12.body.ok === true, short(r12.body.output))
const r13 = await skill('model_hub.set_active', full, { id: 'Qwen 4' }); check('set_active (heal: kebab-case)', r13.body.ok === true, `${r13.body.receipt.status} attempts=${r13.body.receipt.attempts}`)
const rc = await get('/api/mirror/receipts?limit=5'); check('receipt chain verifies', rc.body.verify.ok === true, `count=${rc.body.verify.count}`)
console.log(`MIRROR LIVE: ${pass} pass, ${fail} fail`)
process.exit(fail ? 1 : 0)
