// Runs one command through Maestro's REAL run_shell path inside nomad_admin (same container config, same receipt log).
// usage (on the host): docker cp run_live.mjs nomad_admin:/tmp/ && docker exec nomad_admin node /tmp/run_live.mjs "<cmd>"
import { createRequire } from 'node:module'
import { readdirSync, statSync } from 'node:fs'
const require = createRequire('/app/package.json')
const Docker = require('dockerode')
function find(dir, name, depth = 0) {
  if (depth > 6) return null
  for (const e of readdirSync(dir)) {
    if (e === 'node_modules') continue
    const p = `${dir}/${e}`
    if (e === name) return p
    try { if (statSync(p).isDirectory()) { const r = find(p, name, depth + 1); if (r) return r } } catch {}
  }
  return null
}
const file = find('/app/app', 'run_shell.js') || find('/app', 'run_shell.js')
const { runShell } = await import(file)
const res = await runShell(process.argv[2], {
  docker: new Docker({ socketPath: '/var/run/docker.sock' }),
  image: process.env.RUN_SHELL_IMAGE,
})
const c = JSON.parse(res.content)
process.stdout.write(c.stdout || '')
if (c.stderr) process.stdout.write('\n[stderr] ' + c.stderr + '\n')
console.log(`\n[run_shell via ${file}] ok=${res.ok} exit=${c.exit_code} receipt=${c.receipt}\n[sandbox] ${c.sandbox}`)
process.exit(res.ok ? 0 : 1)
