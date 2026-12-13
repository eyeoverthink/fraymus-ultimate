import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, writeFile, readFile, readdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import {
  LIST_CAPABILITIES_SCHEMA,
  addDiscoveryTools,
  capabilityEntries,
  normalizeCapabilityName,
  resolveCapability,
  suggestCapabilities,
} from '../../app/utils/agent_tools/skill_discovery.js'
import { addReadmeRows, syncSeedSkills } from '../../app/utils/agent_tools/skills_seed.js'
import { buildMaestroContext } from '../../app/utils/agent_tools/maestro_skills.js'
import { AGENT_TOOL_SCHEMAS } from '../../app/utils/agent_tools/registry.js'

const ctx = { signal: new AbortController().signal, round: 1 } as any

async function workspace(skills: Record<string, string>) {
  const root = await mkdtemp(path.join(tmpdir(), 'fraymus-disc-'))
  for (const [name, description] of Object.entries(skills)) {
    await mkdir(path.join(root, 'skills', name), { recursive: true })
    await writeFile(path.join(root, 'skills', name, 'SKILL.md'), '---\nname: ' + name + '\ndescription: ' + description + '\n---\n\n# ' + name + '\nBody of ' + name + '.\n')
  }
  return root
}
const SKILLS = {
  'creative-media': 'Images, speech and 3D/video with the Creative Media stack (ComfyUI, Speaches). Long tail.',
  'video-creation': 'Voiceover, captions, title cards and MP4s with ffmpeg, all offline.',
  'cinema-director': 'Direct an original moving shot or a narrated MP4.',
  'github-ops': 'Clone, branch, commit, push and open PRs.',
}
function chat(root: string) {
  const schemas: any[] = AGENT_TOOL_SCHEMAS.filter((s) => ['web_search', 'generate_image', 'synthesize_audio', 'render_video'].includes(s.function.name))
  const tools: Record<string, any> = {}
  schemas.push(LIST_CAPABILITIES_SCHEMA)
  addDiscoveryTools(tools, schemas, { root, hiddenAliases: true })
  return { tools, schemas }
}

test('discovery: normalizes requested names', () => {
  assert.equal(normalizeCapabilityName('@Image_Creation'), 'image-creation')
  assert.equal(normalizeCapabilityName('/work/skills/creative-media/SKILL.md'), 'creative-media')
  assert.equal(normalizeCapabilityName('functions.tool discovery'), 'tool-discovery')
})

test('discovery: list_capabilities lists every real skill and offered tool, one line each', async () => {
  const root = await workspace(SKILLS)
  const { tools, schemas } = chat(root)
  const res = await tools.list_capabilities({}, ctx)
  assert.equal(res.ok, true)
  for (const n of Object.keys(SKILLS)) assert.match(res.content, new RegExp('- ' + n + ': '))
  for (const t of ['web_search', 'generate_image', 'synthesize_audio', 'render_video', 'list_capabilities'])
    assert.match(res.content, new RegExp('- ' + t + ': '))
  assert.match(res.content, /not enabled in this chat: .*execute_python/)
  assert.ok(!res.content.includes('Long tail'), 'descriptions are cut to one sentence')
  // a new skill shows up with no extra step
  await mkdir(path.join(root, 'skills', 'web-builder'))
  await writeFile(path.join(root, 'skills', 'web-builder', 'SKILL.md'), '---\nname: web-builder\ndescription: Build a site.\n---\n')
  assert.match((await tools.list_capabilities({}, ctx)).content, /- web-builder: Build a site\./)
  // and so does a tool added to the chat later
  schemas.push({ type: 'function', function: { name: 'mcp__hindsight__recall', description: 'Recall memories. More.' } })
  assert.match((await tools.list_capabilities({}, ctx)).content, /- mcp__hindsight__recall: Recall memories\./)
  // query narrows, best first
  const q = await tools.list_capabilities({ query: 'images' }, ctx)
  assert.match(q.content.split('\n').find((l: string) => l.startsWith('- '))!, /creative-media|generate_image/)
  // hidden tool-name alias answers too
  assert.match((await tools.tool_discovery({}, ctx)).content, /SKILLS \(5\)/)
})

test('discovery: aliases resolve (image-creation, image-generation -> creative-media; tool-discovery -> list)', async () => {
  const root = await workspace(SKILLS)
  const { tools } = chat(root)
  const skills = Object.keys(SKILLS)
  assert.deepEqual(resolveCapability('image-creation', skills, []), { kind: 'skill', name: 'creative-media', via: 'alias' })
  assert.deepEqual(resolveCapability('image_generation', skills, []), { kind: 'skill', name: 'creative-media', via: 'alias' })
  assert.deepEqual(resolveCapability('tool-discovery', skills, []), { kind: 'list', via: 'alias' })
  assert.deepEqual(resolveCapability('generate-image', skills, ['generate_image']), { kind: 'tool', name: 'generate_image' })
  assert.deepEqual(resolveCapability('github-ops', skills, []), { kind: 'skill', name: 'github-ops', via: 'exact' })
  // alias to a skill that is not installed is not resolved
  assert.equal(resolveCapability('website', skills, []).kind, 'unknown')
  const img = await tools.read_skill({ name: 'image-creation' }, ctx)
  assert.equal(img.ok, true)
  assert.match(img.content, /alias: loaded skill creative-media/)
  assert.match(img.content, /Body of creative-media/)
  const td = await tools.read_skill({ name: 'tool-discovery' }, ctx)
  assert.equal(td.ok, true)
  assert.match(td.content, /SKILLS \(4\)/)
  const tool = await tools.read_skill({ name: 'generate_image' }, ctx)
  assert.match(tool.content, /is a tool, not a skill/)
  // exact names load exactly as before
  const exact = await tools.read_skill({ name: '@video-creation' }, ctx)
  assert.equal(exact.ok, true)
  assert.ok(exact.content.startsWith('---\nname: video-creation'))
})

test('discovery: unknown names get closest matches by name and description', async () => {
  const root = await workspace(SKILLS)
  const { tools, schemas } = chat(root)
  const entries = await capabilityEntries({ root, schemas: () => schemas })
  assert.equal(suggestCapabilities('tool-discvery', entries)[0].name, 'list_capabilities')
  assert.equal(suggestCapabilities('creative-medai', entries)[0].name, 'creative-media')
  assert.ok(suggestCapabilities('captions', entries).some((s) => s.name === 'video-creation'))
  assert.deepEqual(suggestCapabilities('zzqqxx', entries), [])
  const res = await tools.read_skill({ name: 'tool-discvery' }, ctx)
  assert.equal(res.ok, false)
  assert.match(res.content, /No skill or tool named "tool-discvery"\. Closest matches:\n- list_capabilities \(tool/)
  assert.match(res.content, /Call list_capabilities/)
  const none = await tools.read_skill({ name: 'zzqqxx' }, ctx)
  assert.match(none.content, /Nothing close/)
})

test('discovery: startup instructions name the tools and point at list_capabilities', async () => {
  const root = await workspace(SKILLS)
  const c = await buildMaestroContext('hi', root, { tools: ['generate_image', 'list_capabilities'] })
  assert.match(c.system, /- creative-media: /)
  assert.match(c.system, /Tools in this chat .*generate_image, list_capabilities\./)
  assert.match(c.system, /call list_capabilities/)
  const plain = await buildMaestroContext('hi', root)
  assert.ok(!plain.system.includes('FINDING SKILLS'), 'unchanged when no tools are passed')
})

test('skills seed: copies only missing skills, never overwrites, appends README rows', async () => {
  const seed = await workspace({ 'creative-media': 'Seed version.', 'cinema-director': 'Direct a shot | with pipes.' })
  const live = await workspace({ 'creative-media': 'User edited version.' })
  const readme = '# Skills\n\n| Skill | What it does |\n|---|---|\n| [creative-media](creative-media/SKILL.md) | Media |\n\n## Built-in tools\n- x\n'
  await writeFile(path.join(live, 'skills', 'README.md'), readme)
  const r = await syncSeedSkills(path.join(seed, 'skills'), live)
  assert.deepEqual(r.copied, ['cinema-director'])
  assert.equal(r.kept, 1)
  assert.deepEqual(r.readmeRows, ['cinema-director'])
  assert.match(await readFile(path.join(live, 'skills', 'creative-media', 'SKILL.md'), 'utf8'), /User edited version/)
  assert.match(await readFile(path.join(live, 'skills', 'cinema-director', 'SKILL.md'), 'utf8'), /Direct a shot/)
  const after = await readFile(path.join(live, 'skills', 'README.md'), 'utf8')
  assert.equal(
    after,
    readme.replace('| Media |\n', '| Media |\n| [cinema-director](cinema-director/SKILL.md) | Direct a shot \\| with pipes. |\n')
  )
  // second run is a no-op
  const again = await syncSeedSkills(path.join(seed, 'skills'), live)
  assert.deepEqual(again.copied, [])
  assert.equal(await readFile(path.join(live, 'skills', 'README.md'), 'utf8'), after)
  assert.ok(!(await readdir(path.join(live, 'skills'))).some((f) => f.includes('.tmp-')))
  // no live folder: skipped, nothing created
  const empty = await mkdtemp(path.join(tmpdir(), 'fraymus-empty-'))
  assert.ok((await syncSeedSkills(path.join(seed, 'skills'), empty)).skippedReason)
  assert.deepEqual(addReadmeRows('x', []).added, [])
})

test('acting on skills: a loaded skill with commands says which tool runs them, at the top', async () => {
  const root = await workspace({ 'video-creation': 'Make narrated MP4s.', 'skill-creator': 'Make a skill.' })
  await writeFile(
    path.join(root, 'skills', 'video-creation', 'SKILL.md'),
    '---\nname: video-creation\ndescription: Make narrated MP4s.\n---\n\n## One command\n    python3 /work/tools/make_video.py --text "x" --out /work/videos/a.mp4\n'
  )
  const withShell = chat(root)
  withShell.schemas.push({ type: 'function', function: { name: 'run_shell', description: 'Run a shell command.' } })
  const a = await withShell.tools.read_skill({ name: 'video-creation' }, ctx)
  assert.equal(a.ok, true)
  assert.match(a.content, /^\[DO THIS NOW, do not describe it: run the skill's commands yourself with run_shell\(command\)/)
  assert.ok(a.content.indexOf('DO THIS NOW') < a.content.indexOf('python3 /work/tools/make_video.py'))
  assert.match(a.content, /never ask "shall I proceed"/)
  // via an alias the alias note comes first, then the hint, then the skill
  const viaAlias = await withShell.tools.read_skill({ name: 'video' }, ctx)
  assert.match(viaAlias.content, /^\["video" is an alias: loaded skill video-creation\]\n\[DO THIS NOW/)
  // an instructions-only skill gets no hint
  const plain = await withShell.tools.read_skill({ name: 'skill-creator' }, ctx)
  assert.ok(!plain.content.includes('DO THIS NOW'))
  // no run_shell in the chat: it says so and does not claim a tool that is not there
  const noShell = chat(root)
  const b = await noShell.tools.read_skill({ name: 'video-creation' }, ctx)
  assert.match(b.content, /^\[This skill's commands need a shell, and this chat has no run_shell tool\. Do NOT claim you ran them/)
  assert.match(b.content, /Settings > Models/)
  // the listing names the tool that runs skill commands only when the chat has it
  assert.match((await withShell.tools.list_capabilities({}, ctx)).content, /call run_shell\(command\) yourself/)
  assert.ok(!(await noShell.tools.list_capabilities({}, ctx)).content.includes('run_shell(command) yourself'))
})

test('acting on skills: startup instructions are short and say to act when run_shell is there', async () => {
  const long = 'First sentence is the point of this skill. ' + 'More detail that should not be in the startup catalog. '.repeat(6)
  const root = await workspace({ 'video-creation': long })
  const withShell = await buildMaestroContext('hi', root, { tools: ['run_shell', 'read_skill', 'list_capabilities'] })
  assert.match(withShell.system, /- video-creation: First sentence is the point of this skill\.\n/)
  assert.ok(!withShell.system.includes('More detail'))
  assert.match(withShell.system, /After read_skill, DO the task: run the commands from the skill yourself with run_shell\./)
  const without = await buildMaestroContext('hi', root, { tools: ['read_skill', 'list_capabilities'] })
  assert.ok(!without.system.includes('After read_skill, DO the task'))
})
