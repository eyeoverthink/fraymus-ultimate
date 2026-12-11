// Live check of Maestro's agent functions inside nomad_admin, using the COMPILED app code and the real Ollama.
import { readdirSync, statSync } from 'node:fs'
function find(dir, name, d = 0) {
  if (d > 6) return null
  for (const e of readdirSync(dir)) {
    if (e === 'node_modules') continue
    const p = `${dir}/${e}`
    if (e === name) return p
    try { if (statSync(p).isDirectory()) { const r = find(p, name, d + 1); if (r) return r } } catch {}
  }
  return null
}
const ms = await import(find('/app/app', 'maestro_skills.js'))
const loop = await import(find('/app/app', 'agent_loop.js'))
const ctx = await ms.buildMaestroContext('Make me a 9:16 clip with @video-creation please (not `@web-builder`).')
console.log('[A.1] @mention preload: loaded =', JSON.stringify(ctx.loaded), '| AGENTS.md =', JSON.stringify(ctx.agentsMd))
console.log('      system block has AGENTS.md:', ctx.system.includes('AGENTS.md'), '| has @video-creation:', ctx.system.includes('### @video-creation'), '| has @web-builder:', ctx.system.includes('### @web-builder'))
const rs = await ms.readSkillTool()({ name: 'skill-creator' }, {})
console.log('[A.2] read_skill(skill-creator):', rs.ok, rs.summary)

const OLLAMA = process.env.OLLAMA_URL || 'http://nomad_ollama:11434'
const tags = await (await fetch(`${OLLAMA}/api/tags`)).json()
const names = tags.models.map((m) => m.name)
const model = ['qwen3:14b', 'qwen3:8b', 'llama3.1:8b'].find((m) => names.includes(m)) || names.find((n) => !/embed/.test(n))
console.log('[A.3] live agent loop on Ollama model', model)
const events = []
let answer = ''
const tools = { read_skill: ms.readSkillTool() }
for await (const ev of loop.runAgentLoop({
  messages: [
    { role: 'system', content: 'You are Maestro, the Fraymus Ultimate agent. ' + ctx.system },
    { role: 'user', content: 'Use the read_skill tool to load the web-builder skill, then tell me in one line the exact command it gives for deploying to Vercel. /no_think' },
  ],
  tools,
  toolSchemas: [ms.READ_SKILL_SCHEMA],
  maxToolRounds: 2,
  callModel: async (messages, withTools) => {
    const r = await fetch(`${OLLAMA}/api/chat`, { method: 'POST', body: JSON.stringify({ model, messages, stream: false, think: false, options: { num_ctx: 16384, temperature: 0 }, ...(withTools ? { tools: [ms.READ_SKILL_SCHEMA] } : {}) }) })
    const j = await r.json()
    return (async function* () { yield { message: j.message ?? { content: '' }, done: true } })()
  },
})) {
  if (ev.toolEvent) events.push(ev.toolEvent)
  else answer += ev.message?.content ?? ''
}
for (const e of events) console.log('      event:', e.phase, e.name, '-', e.summary)
console.log('      answer:', answer.replace(/<think>[\s\S]*?<\/think>/g, '').trim().slice(0, 300))
const ok = events.some((e) => e.name === 'read_skill' && e.phase === 'result' && e.ok) && /vercel/i.test(answer)
console.log('[A.3]', ok ? 'PASS' : 'CHECK', '(read_skill called through the loop and the answer uses it)')
