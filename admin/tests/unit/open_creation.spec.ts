/**
 * Host creation path: Orca computer / browser / emulator and Kwant local browser, shell,
 * image and video. The default is this computer. The Docker sandbox stays available.
 */
import * as assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { test } from 'node:test'
import { availableToolNames, buildAgentTools } from '../../app/utils/agent_tools/registry.js'
import { classifyToolCall } from '../../app/utils/duet/risk.js'
import { permitsTool, parsePolicy } from '../../app/utils/duet/profiles.js'
import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, symlink, utimes, writeFile } from 'node:fs/promises'
import { connect } from 'node:net'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  HOST_TOOLS,
  NOT_VIDEO_GENERATION,
  avatarGenerationPrompt,
  chatHostToolNames,
  codexGeneratedImages,
  creationPath,
  defaultHostSpawn,
  defaultHostToolNames,
  hostToolSchemas,
  mediaRefsFromText,
  planHostCall,
  runHostTool,
  setHostRuntime,
  withApprovedHostCall,
} from '../../app/utils/open_creation/index.js'

const spawned: { command: string; args: string[]; cwd?: string }[] = []
const fetched: { url: string; body: unknown }[] = []

function recordSpawn() {
  spawned.length = 0
  fetched.length = 0
  setHostRuntime({
    spawn: async (command, args, opts) => {
      spawned.push({ command, args, cwd: opts?.cwd })
      return { code: 0, stdout: 'ok', stderr: '' }
    },
    fetch: async (url, body) => {
      fetched.push({ url, body })
      return { status: 200, text: '{"jsonrpc":"2.0","id":1,"result":{"content":[{"type":"text","text":"ok"}]}}' }
    },
  })
}

test('the default creation path is the host, and a container keeps the sandbox until a runner is connected', () => {
  assert.equal(creationPath({ FRAYMUS_IN_CONTAINER: '0' }), 'host')
  assert.equal(creationPath({ FRAYMUS_CREATION_PATH: 'sandbox', FRAYMUS_IN_CONTAINER: '0' }), 'sandbox')
  assert.equal(creationPath({ FRAYMUS_CREATION_PATH: 'host', FRAYMUS_IN_CONTAINER: '1' }), 'host')
  assert.equal(creationPath({ FRAYMUS_IN_CONTAINER: '1' }), 'sandbox')
  assert.equal(creationPath({ FRAYMUS_IN_CONTAINER: '1', FRAYMUS_HOST_SOCKET: '/run/fraymus-host.sock' }), 'host')
})

test('default tools are the catalog host tools, not paid credit APIs or live video views', () => {
  const names = defaultHostToolNames({})
  assert.ok(names.includes('computer.click'))
  assert.equal(names.includes('computer.permissionsStatus'), false)
  assert.ok(names.includes('browser.snapshot'))
  assert.ok(names.includes('browser.goto'))
  assert.ok(names.includes('emulator.tap'))
  assert.ok(names.includes('browser_open'))
  assert.ok(names.includes('execute_shell'))
  assert.ok(names.includes('image_gen'))
  assert.ok(names.includes('image_generation'))
  assert.ok(names.includes('image_to_video'))
  assert.ok(names.includes('avatarGeneration:generate'))
  assert.equal(names.includes('flux.generate_image'), false)
  assert.equal(names.includes('flux.generate_video'), false)
  assert.equal(names.includes('picsart.picsart_generate'), false)
  for (const absent of NOT_VIDEO_GENERATION) assert.equal(names.includes(absent), false)
  assert.equal(
    HOST_TOOLS.some((tool) => tool.paid && tool.default),
    false
  )
})

test('every default plan stays on the local computer', async () => {
  const names = defaultHostToolNames({})
  await withApprovedHostCall(async () => {
    for (const name of names) {
      const plan = planHostCall(
        name,
        {
          prompt: 'a red fox in a field',
          description: 'a red fox',
          agent: 'grok',
          app: 'TextEdit',
          url: 'https://example.com',
          command: 'printf hi',
          input: 'hello',
          expression: '1+1',
          action: 'click',
          files: ['note.txt'],
          text: 'hello',
          element_index: '1',
          element: 'e1',
          x: '0.5',
          y: '0.5',
          direction: 'down',
          from_element: '1',
          to_element: '2',
          key: 'Return',
          window_title: 'Untitled',
        },
        { KWANT_URL: 'http://127.0.0.1:9' }
      )
      assert.ok(plan, name)
      assert.equal(plan!.confinement, 'host', name)
      assert.equal(plan!.computerMode, 'local', name)
      assert.equal(plan!.paid, false, name)
      assert.notEqual(plan!.command, 'docker', name)
      assert.equal(plan!.args?.includes('docker') ?? false, false, name)
    }
  })
})

test('Orca desktop click is orca computer, and it is not sent without approval', async () => {
  recordSpawn()
  const denied = await runHostTool('computer.click', { app: 'TextEdit', element_index: '3' }, { env: {} })
  assert.equal(denied.ok, false)
  assert.match(denied.content, /approval required/)
  assert.equal(spawned.length, 0)

  await withApprovedHostCall(async () => {
    const allowed = await runHostTool('computer.click', { app: 'TextEdit', element_index: '3' }, { env: {} })
    assert.equal(allowed.ok, true)
  })
  assert.deepEqual(spawned[0].command, 'orca')
  assert.deepEqual(spawned[0].args.slice(0, 4), ['computer', 'click', '--app', 'TextEdit'])
  assert.ok(spawned[0].args.includes('--element-index'))
  assert.equal(JSON.parse(denied.content).confinement, 'host')
})

test('Orca browser and emulator commands are host RPC entry points', async () => {
  recordSpawn()
  await withApprovedHostCall(async () => {
    await runHostTool('browser.goto', { url: 'https://example.com' }, { env: {} })
    await runHostTool('browser.eval', { expression: 'document.title' }, { env: {} })
    await runHostTool('emulator.tap', { x: '0.2', y: '0.4' }, { env: {} })
  })
  assert.deepEqual(spawned.map((call) => call.args[0]), ['goto', 'eval', 'emulator'])
  assert.deepEqual(spawned[0].args, ['goto', '--url', 'https://example.com'])
  assert.equal(spawned.every((call) => call.command === 'orca'), true)
})

test('Kwant browser uses the local HTTP API and refuses VM mode', async () => {
  recordSpawn()
  await withApprovedHostCall(async () => {
    const vm = await runHostTool(
      'browser_open',
      { url: 'https://example.com' },
      { env: { KWANT_URL: 'http://127.0.0.1:9', KWNT_COMPUTER_MODE: 'vm' } }
    )
    assert.match(vm.content, /Docker computer/)
    assert.equal(fetched.length, 0)
    const local = await runHostTool(
      'browser_open',
      { url: 'https://example.com' },
      { env: { KWANT_URL: 'http://127.0.0.1:9', KWNT_COMPUTER_MODE: 'local' } }
    )
    assert.equal(local.ok, true)
  })
  assert.equal(fetched.length, 1)
  assert.equal(fetched[0].url, 'http://127.0.0.1:9/api/mcp/self')
  await withApprovedHostCall(async () => {
    const remote = await runHostTool(
      'browser_open',
      { url: 'https://example.com' },
      { env: { KWANT_URL: 'http://example.com:9', KWNT_COMPUTER_MODE: 'local' } }
    )
    assert.match(remote.content, /this computer/)
  })
  assert.equal(fetched.length, 1)
  const body = fetched[0].body as { method: string; params: { name: string; arguments: { url: string } } }
  assert.equal(body.method, 'tools/call')
  assert.equal(body.params.name, 'browser_open')
  assert.equal(body.params.arguments.url, 'https://example.com')
  assert.equal(spawned.length, 0)
})

test('Kwant host shell does not run until it is approved, and then it is /bin/sh on the host', async () => {
  recordSpawn()
  const denied = await runHostTool('execute_shell', { command: 'printf hi' }, { env: {} })
  assert.match(denied.content, /approval required/)
  assert.equal(spawned.length, 0)
  await withApprovedHostCall(() => runHostTool('execute_shell', { command: 'printf hi', cwd: '/tmp/work' }, { env: {} }))
  assert.equal(spawned[0].command, '/bin/sh')
  assert.deepEqual(spawned[0].args, ['-c', 'printf hi'])
  assert.notEqual(spawned[0].command, 'docker')
})

test('default image and video are host Grok and Codex turns, not credit APIs', async () => {
  recordSpawn()
  const denied = await runHostTool('generate_image', { prompt: 'a red fox' }, { env: {} })
  assert.match(denied.content, /approval required/)
  assert.equal(spawned.length, 0)
  const image = await withApprovedHostCall(() => runHostTool('generate_image', { prompt: 'a red fox' }, { env: {} }))
  const edit = await withApprovedHostCall(() => runHostTool('image_edit', { prompt: 'make the fox blue' }, { env: {} }))
  const codex = await withApprovedHostCall(() => runHostTool('image_generation', { prompt: 'a red fox' }, { env: {} }))
  const video = await withApprovedHostCall(() => runHostTool('generate_video', { prompt: 'the fox walks' }, { env: {} }))
  const reference = await withApprovedHostCall(() => runHostTool('reference_to_video', { prompt: 'match this clip' }, { env: {} }))
  assert.deepEqual(
    spawned.map((call) => call.command),
    ['grok', 'grok', 'codex', 'grok', 'grok']
  )
  assert.deepEqual(
    spawned.filter((item) => item.command === 'grok').map((call) => call.args[call.args.indexOf('--tools') + 1]),
    ['image_gen', 'image_edit', 'image_to_video', 'reference_to_video']
  )
  for (const call of spawned.filter((item) => item.command === 'grok')) {
    assert.equal(call.args.includes('--disallowed-tools'), false)
    assert.ok(call.cwd && call.cwd.startsWith('/'))
  }
  assert.deepEqual(spawned[2].args.slice(spawned[2].args.indexOf('--sandbox'), spawned[2].args.indexOf('--sandbox') + 2), ['--sandbox', 'read-only'])
  assert.equal(spawned[2].args.includes('workspace-write'), false)
  assert.match(spawned[0].args.at(-1) ?? '', /Use the image_gen tool/)
  assert.equal(JSON.parse(image.content).leavesOn, 'image_gen')
  assert.equal(JSON.parse(image.content).status, 'no-asset')
  assert.equal(JSON.parse(edit.content).leavesOn, 'image_edit')
  assert.equal(JSON.parse(codex.content).leavesOn, 'image_generation')
  assert.equal(codex.content.includes('features.image_generation=false'), false)
  assert.equal(JSON.parse(video.content).leavesOn, 'image_to_video')
  assert.equal(JSON.parse(reference.content).leavesOn, 'reference_to_video')
  assert.equal(JSON.parse(video.content).confinement, 'host')
  assert.equal(fetched.length, 0)
})

test('avatar generation uses the fixed avatar prompt, not a free image prompt', async () => {
  recordSpawn()
  const description = 'a small lighthouse'
  let written = ''
  let stdin = ''
  setHostRuntime({
    spawn: async (command, args, opts) => {
      spawned.push({ command, args })
      if (command === 'grok') written = await readFile(args[args.indexOf('--prompt-file') + 1], 'utf8')
      stdin = opts?.stdin ?? ''
      return { code: 0, stdout: 'ok', stderr: '' }
    },
  })
  await withApprovedHostCall(() => runHostTool('avatarGeneration:generate', { description, agent: 'grok' }, { env: {} }))
  const call = spawned[0]
  assert.equal(call.command, 'grok')
  assert.ok(call.args.includes('--tools'))
  assert.ok(call.args.includes('image_gen'))
  const prompt = avatarGenerationPrompt(description)
  assert.equal(written, prompt)
  await withApprovedHostCall(() => runHostTool('avatarGeneration:generate', { description, agent: 'codex' }, { env: {} }))
  assert.equal(spawned[1].command, 'codex')
  assert.equal(stdin, prompt)
  assert.ok(spawned[1].args.includes('-'))
})

test('FLUX and Picsart plans are not executed', async () => {
  recordSpawn()
  for (const name of ['flux.generate_image', 'flux.generate_video', 'picsart.picsart_generate']) {
    const result = await runHostTool(name, { prompt: 'a red fox' }, { env: { FRAYMUS_PAID_MEDIA: '1' } })
    assert.equal(result.ok, false, name)
    assert.match(result.content, /not called|credits/)
  }
  assert.equal(spawned.length, 0)
  assert.equal(fetched.length, 0)
  assert.equal(defaultHostToolNames({ FRAYMUS_PAID_MEDIA: '1' }).includes('flux.generate_image'), true)
  assert.equal(defaultHostToolNames({}).includes('flux.generate_image'), false)
})

test('registry offers the host path by default and the sandbox path only when asked', async () => {
  recordSpawn()
  const previousContainer = process.env.FRAYMUS_IN_CONTAINER
  const previous = process.env.FRAYMUS_CREATION_PATH
  process.env.FRAYMUS_IN_CONTAINER = '0'
  try {
  const host = buildAgentTools({ docker: null, approvals: true })
  assert.equal(buildAgentTools({ docker: null }).generate_image, undefined)
  await withApprovedHostCall(() => host.generate_image({ prompt: 'a red fox' }, {}))
  assert.equal(spawned.at(-1)?.command, 'grok')
  process.env.FRAYMUS_CREATION_PATH = 'sandbox'
    assert.deepEqual(availableToolNames({}), ['web_search', 'browse_url', 'query_knowledge_base', 'execute_python'])
    const calls: string[] = []
    const sandbox = buildAgentTools({
      docker: null,
      image: {
        save: async () => ({ url: '/api/agent-media/x.png' }),
        fetchImpl: async (url: string) => {
          calls.push(url)
          throw new Error('comfy down')
        },
      },
    } as any)
    assert.equal(sandbox['computer.click'], undefined)
    assert.equal(sandbox.image_gen, undefined)
    const result = await sandbox.generate_image({ prompt: 'a red fox' }, {})
    assert.match(result.summary, /unavailable/)
    assert.match(calls[0], /system_stats/)
    const before = spawned.length
    assert.equal(spawned.length, before)
  } finally {
    if (previous === undefined) delete process.env.FRAYMUS_CREATION_PATH
    else process.env.FRAYMUS_CREATION_PATH = previous
    if (previousContainer === undefined) delete process.env.FRAYMUS_IN_CONTAINER
    else process.env.FRAYMUS_IN_CONTAINER = previousContainer
    setHostRuntime(null)
  }
})

test('Orca CLI flags match the emulator and desktop commands', async () => {
  await withApprovedHostCall(async () => {
    const drag = planHostCall('computer.drag', { app: 'TextEdit', from_element: '1', to_element: '2' }, {})
    assert.ok(drag?.args?.includes('--from-element-index'))
    assert.ok(drag?.args?.includes('--to-element-index'))
    const typed = planHostCall('computer.typeText', { app: 'TextEdit', text: '  indented\n', element_index: '4' }, {})
    assert.deepEqual(typed?.args?.slice(-4), ['--text', '  indented\n', '--element-index', '4'])
    const button = planHostCall('emulator.button', { button: 'home' }, {})
    assert.ok(button?.args?.includes('--name'))
    assert.equal(button?.args?.includes('--button'), false)
    const install = planHostCall('emulator.install', { apk: '/tmp/app.apk' }, {})
    assert.ok(install?.args?.includes('--path'))
    assert.equal(install?.args?.includes('--apk'), false)
    const permissions = planHostCall(
      'emulator.permissions',
      { action: 'grant', package: 'app.example', permission: 'android.permission.CAMERA' },
      {}
    )
    assert.ok(permissions?.args?.includes('--op'))
    assert.ok(permissions?.args?.includes('--package'))
    assert.equal(permissions?.args?.includes('--action'), false)
    const alias = planHostCall('computer_click', { app: 'TextEdit', element_index: '1' }, {})
    assert.equal(alias?.rpc, 'computer.click')
  })
})

test('Dot may create images and video; computer control stays a high-risk host action', () => {
  const dot = parsePolicy('dot', 'supervised')!
  assert.equal(permitsTool(dot, 'image_gen', {}), true)
  assert.equal(permitsTool(dot, 'image_to_video', {}), true)
  assert.equal(permitsTool(dot, 'avatarGeneration:generate', {}), true)
  assert.equal(permitsTool(dot, 'avatar_generate', {}), true)
  assert.equal(permitsTool(dot, 'computer_click', {}), false)
  assert.equal(permitsTool(dot, 'computer.click', {}), false)
  assert.equal(permitsTool(dot, 'execute_shell', {}), false)
  assert.equal(classifyToolCall('computer_click', {}).level, 'high')
  assert.equal(classifyToolCall('computer.click', {}).level, 'high')
  assert.equal(classifyToolCall('execute_shell', {}).level, 'high')
  assert.equal(classifyToolCall('computer.capabilities', {}).level, 'low')
  assert.equal(classifyToolCall('computer.getAppState', {}).level, 'high')
  assert.equal(classifyToolCall('browser.snapshot', {}).level, 'high')
  assert.equal(classifyToolCall('generate_video', {}).level, 'high')
  assert.equal(classifyToolCall('image_gen', {}).level, 'high')
  assert.equal(classifyToolCall('avatar_generate', {}).level, 'high')
  assert.equal(chatHostToolNames().includes('orca_browser_snapshot'), false)
  assert.equal(chatHostToolNames().includes('generate_image'), false)
  assert.equal(chatHostToolNames({}, true).includes('orca_browser_snapshot'), true)
})

test('published schemas include drag endpoints, wait filters, and a source image', () => {
  const schemas = new Map(hostToolSchemas({ FRAYMUS_IN_CONTAINER: '0' }).map((schema) => [schema.function.name, schema.function.parameters]))
  const drag = schemas.get('computer_drag') as { properties: Record<string, unknown> }
  assert.ok(drag.properties.from_element)
  assert.ok(drag.properties.to_x)
  const wait = schemas.get('computer_wait') as { properties: Record<string, unknown> }
  assert.ok(wait.properties.text)
  assert.ok(wait.properties.window_title)
  const launch = schemas.get('computer_launchApp') as { properties: Record<string, unknown> }
  assert.ok(launch.properties.activate)
  const state = schemas.get('computer_getAppState') as { properties: Record<string, unknown> }
  assert.ok(state.properties.no_screenshot)
  const permissions = schemas.get('computer_permissions') as { properties: Record<string, unknown> }
  assert.ok(permissions.properties.id)
  const video = schemas.get('generate_video') as { properties: Record<string, unknown> }
  assert.ok(video.properties.image)
  assert.equal((schemas.get('computer_click') as { properties: Record<string, unknown> }).properties.direction, undefined)
  assert.equal((schemas.get('generate_image') as { properties: Record<string, unknown> }).properties.image, undefined)
})

test('host tool schemas fit in the default Duet prompt budget', async () => {
  const { estimateTokens } = await import('../../app/utils/token_estimate.js')
  const schemas = hostToolSchemas({ FRAYMUS_IN_CONTAINER: '0' })
  assert.ok(estimateTokens(JSON.stringify(schemas)) < 6144)
  const { agentSystemPrompt, availableToolNames, agentToolSchemas } = await import('../../app/utils/agent_tools/registry.js')
  const previous = process.env.FRAYMUS_IN_CONTAINER
  process.env.FRAYMUS_IN_CONTAINER = '0'
  try {
    const names = availableToolNames({ approvals: true, video: true })
    const total = estimateTokens(agentSystemPrompt(new Date(), { tools: names })) + estimateTokens(JSON.stringify(agentToolSchemas(names)))
    assert.ok(total < 14336)
    const withoutEmulator = names.filter((name) => !name.startsWith('emulator_'))
    const compact = estimateTokens(agentSystemPrompt(new Date(), { tools: withoutEmulator })) + estimateTokens(JSON.stringify(agentToolSchemas(withoutEmulator)))
    assert.ok(compact < 6144)
  } finally {
    if (previous === undefined) delete process.env.FRAYMUS_IN_CONTAINER
    else process.env.FRAYMUS_IN_CONTAINER = previous
  }
})

test('an already aborted host call does not spawn', async () => {
  const ac = new AbortController()
  ac.abort()
  const pending = defaultHostSpawn('/bin/sh', ['-c', 'sleep 30'], { signal: ac.signal })
  const result = await Promise.race([
    pending.then(() => 'started').catch((error: Error) => error.message),
    new Promise((resolve) => setTimeout(() => resolve('hung'), 2000)),
  ])
  assert.equal(result, 'cancelled')
})

test('a Codex stdin close does not become an uncaught error', async () => {
  const result = await defaultHostSpawn('/bin/sh', ['-c', 'exec 0<&-; exit 2'], { stdin: 'avatar prompt' })
  assert.equal(result.code, 2)
})

test('a container does not spawn host commands until the runner is connected', async () => {
  setHostRuntime(null)
  const result = await withApprovedHostCall(() =>
    runHostTool('execute_shell', { command: 'printf hi' }, { env: { FRAYMUS_IN_CONTAINER: '1' } })
  )
  assert.match(result.content, /Nothing was spawned/)
  assert.equal(result.ok, false)
})

test('media output is taken from JSON and Markdown, and a symlink is not published', async () => {
  const previousMedia = process.env.AGENT_MEDIA_DIR
  const root = await mkdtemp(join(tmpdir(), 'fraymus-media-'))
  process.env.AGENT_MEDIA_DIR = join(root, 'published')
  const outside = join(root, 'secret.txt')
  await writeFile(outside, 'secret')
  const stale = join(root, 'stale.png')
  await writeFile(stale, Buffer.from('old-bytes'))
  const old = new Date(Date.now() - 60_000)
  await utimes(stale, old, old)
  try {
    setHostRuntime({
      spawn: async (_command, _args, opts) => {
        const link = join(opts?.cwd ?? root, 'linked.png')
        await symlink(outside, link)
        return { code: 0, stdout: `{"path":"${link}"}`, stderr: '' }
      },
    })
    const blocked = await withApprovedHostCall(() => runHostTool('generate_image', { prompt: 'a red fox' }, { env: { FRAYMUS_IN_CONTAINER: '0' } }))
    assert.equal(JSON.parse(blocked.content).status, 'no-asset')

    setHostRuntime({
      spawn: async () => ({ code: 0, stdout: `![image](${stale})`, stderr: '' }),
    })
    const reused = await withApprovedHostCall(() => runHostTool('generate_image', { prompt: 'a red fox' }, { env: { FRAYMUS_IN_CONTAINER: '0' } }))
    assert.equal(JSON.parse(reused.content).status, 'no-asset')

    setHostRuntime({
      spawn: async (_command, _args, opts) => {
        const realImage = join(opts?.cwd ?? root, 'out.png')
        await writeFile(realImage, Buffer.from('png-bytes'))
        return { code: 0, stdout: `![image](${realImage})`, stderr: '' }
      },
    })
    const image = await withApprovedHostCall(() => runHostTool('generate_image', { prompt: 'a red fox' }, { env: { FRAYMUS_IN_CONTAINER: '0' } }))
    const imageBody = JSON.parse(image.content)
    assert.equal(image.ok, true)
    assert.match(imageBody.image_url, /^\/api\/agent-media\//)
    assert.ok(image.content.indexOf('image_url') < image.content.indexOf('"stdout"'))
    assert.equal(image.artifact?.kind, 'image')

    setHostRuntime({
      spawn: async (_command, _args, opts) => {
        const realImage = join(opts?.cwd ?? root, 'out.png')
        const realVideo = join(opts?.cwd ?? root, 'out.mp4')
        await writeFile(realImage, Buffer.from('png-bytes'))
        await writeFile(realVideo, Buffer.from('mp4-bytes'))
        return { code: 0, stdout: `${realImage}\n${realVideo}`, stderr: '' }
      },
    })
    const video = await withApprovedHostCall(() => runHostTool('generate_video', { prompt: 'the fox walks' }, { env: { FRAYMUS_IN_CONTAINER: '0' } }))
    assert.equal(video.artifact?.kind, 'video')
    assert.match(JSON.parse(video.content).video_url, /^\/api\/agent-media\//)
  } finally {
    if (previousMedia === undefined) delete process.env.AGENT_MEDIA_DIR
    else process.env.AGENT_MEDIA_DIR = previousMedia
    setHostRuntime(null)
  }
})

test('Codex images default to the host user Codex home', () => {
  assert.equal(codexGeneratedImages({}), join(homedir(), '.codex', 'generated_images'))
  assert.equal(codexGeneratedImages({ CODEX_HOME: '/tmp/codex-home' }), '/tmp/codex-home/generated_images')
})

test('Kwant JSON-RPC errors are failures, and a screenshot is saved before the body is cut', async () => {
  const previousMedia = process.env.AGENT_MEDIA_DIR
  process.env.AGENT_MEDIA_DIR = await mkdtemp(join(tmpdir(), 'fraymus-shot-'))
  const jpeg = Buffer.from('jpeg-bytes').toString('base64')
  setHostRuntime({
    fetch: async (url, body) => {
      fetched.push({ url, body })
      return {
        status: 200,
        text: JSON.stringify({
          jsonrpc: '2.0',
          id: 1,
          result: { content: [{ type: 'image', mimeType: 'image/jpeg', data: jpeg }], isError: false },
        }),
      }
    },
  })
  try {
    const shot = await withApprovedHostCall(() =>
      runHostTool('browser_screenshot', {}, { env: { KWANT_URL: 'http://127.0.0.1:9', KWNT_COMPUTER_MODE: 'local' } })
    )
    assert.equal(shot.ok, true)
    assert.equal(shot.artifact?.kind, 'image')
    setHostRuntime({
      fetch: async () => ({
        status: 200,
        text: JSON.stringify({ jsonrpc: '2.0', id: 1, result: { isError: true, content: [{ type: 'text', text: 'no page' }] } }),
      }),
    })
    const failed = await withApprovedHostCall(() =>
      runHostTool('browser_open', { url: 'https://example.com' }, { env: { KWANT_URL: 'http://127.0.0.1:9' } })
    )
    assert.equal(failed.ok, false)
    assert.match(failed.content, /no page/)
  } finally {
    if (previousMedia === undefined) delete process.env.AGENT_MEDIA_DIR
    else process.env.AGENT_MEDIA_DIR = previousMedia
    setHostRuntime(null)
  }
})

test('an attached upload is copied into the media turn directory', async () => {
  let source = ''
  setHostRuntime({
    spawn: async (_command, _args, opts) => {
      source = opts?.cwd ? await readFile(join(opts.cwd, 'source.png'), 'utf8') : ''
      return { code: 0, stdout: 'ok', stderr: '' }
    },
  })
  const result = await withApprovedHostCall(() =>
    runHostTool(
      'image_edit',
      { prompt: 'make the fox blue', image: 'upload:1' },
      { env: { FRAYMUS_IN_CONTAINER: '0' }, uploads: [Buffer.from('fox').toString('base64')] }
    )
  )
  assert.equal(source, 'fox')
  assert.equal(JSON.parse(result.content).status, 'no-asset')
  setHostRuntime(null)
})

test('the host socket runner executes an approved shell on the host', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'fraymus-runner-'))
  const sock = join(dir, 'runner.sock')
  const token = 'test-token-0123456789'
  const runner = spawn(process.execPath, [join(import.meta.dirname, '../../../install/host-creation-runner.mjs'), sock], {
    env: { ...process.env, FRAYMUS_HOST_TOKEN: token },
    stdio: 'ignore',
  })
  const started = Date.now()
  while (!existsSync(sock) && Date.now() - started < 3000) {
    await new Promise((resolve) => setTimeout(resolve, 20))
  }
  setHostRuntime(null)
  try {
    const result = await withApprovedHostCall(() =>
      runHostTool('execute_shell', { command: 'printf hi' }, {
        env: { FRAYMUS_IN_CONTAINER: '1', FRAYMUS_HOST_SOCKET: sock, FRAYMUS_HOST_TOKEN: token },
      })
    )
    assert.equal(result.ok, true)
    assert.match(JSON.parse(result.content).stdout, /hi/)
  } finally {
    runner.kill('SIGTERM')
    setHostRuntime(null)
  }
})

test('JSON media paths keep spaces, and a non JSON-RPC browser reply is a failure', async () => {
  assert.deepEqual(mediaRefsFromText('{"path":"/tmp/codex home/out.png"}'), ['/tmp/codex home/out.png'])
  setHostRuntime({
    fetch: async () => ({ status: 200, text: '{"ok":true}' }),
  })
  const failed = await withApprovedHostCall(() =>
    runHostTool('browser_open', { url: 'https://example.com' }, { env: { KWANT_URL: 'http://127.0.0.1:9' } })
  )
  assert.equal(failed.ok, false)
  setHostRuntime(null)
})

test('host shell keeps the runner display when the admin has none, and children do not inherit the runner token', async () => {
  await withApprovedHostCall(async () => {
    const plan = planHostCall('execute_shell', { command: 'printf hi' }, {})
    assert.equal(plan?.env?.DISPLAY, undefined)
  })
  const previous = process.env.FRAYMUS_HOST_TOKEN
  const previousApp = process.env.APP_KEY
  const previousDb = process.env.DB_PASSWORD
  const previousPacks = process.env.CREATOR_PACKS_APP_KEY
  process.env.FRAYMUS_HOST_TOKEN = 'secret-token-value-xx'
  process.env.APP_KEY = 'app-key-secret'
  process.env.DB_PASSWORD = 'db-password-secret'
  process.env.CREATOR_PACKS_APP_KEY = 'packs-key-secret'
  try {
    const result = await defaultHostSpawn('/bin/sh', ['-c', 'printf %s "${FRAYMUS_HOST_TOKEN-}${APP_KEY-}${DB_PASSWORD-}${CREATOR_PACKS_APP_KEY-}"'], {})
    assert.equal(result.stdout, '')
  } finally {
    if (previous === undefined) delete process.env.FRAYMUS_HOST_TOKEN
    else process.env.FRAYMUS_HOST_TOKEN = previous
    if (previousApp === undefined) delete process.env.APP_KEY
    else process.env.APP_KEY = previousApp
    if (previousDb === undefined) delete process.env.DB_PASSWORD
    else process.env.DB_PASSWORD = previousDb
    if (previousPacks === undefined) delete process.env.CREATOR_PACKS_APP_KEY
    else process.env.CREATOR_PACKS_APP_KEY = previousPacks
  }
})

test('generate_video approval text follows the active creation path', () => {
  const previousContainer = process.env.FRAYMUS_IN_CONTAINER
  const previousPath = process.env.FRAYMUS_CREATION_PATH
  try {
    process.env.FRAYMUS_IN_CONTAINER = '1'
    delete process.env.FRAYMUS_CREATION_PATH
    assert.match(classifyToolCall('generate_video', {}).reason, /GPU/)
    process.env.FRAYMUS_IN_CONTAINER = '0'
    assert.match(classifyToolCall('generate_video', {}).reason, /host video/)
    assert.equal(classifyToolCall('render_video', {}).level, 'high')
  } finally {
    if (previousContainer === undefined) delete process.env.FRAYMUS_IN_CONTAINER
    else process.env.FRAYMUS_IN_CONTAINER = previousContainer
    if (previousPath === undefined) delete process.env.FRAYMUS_CREATION_PATH
    else process.env.FRAYMUS_CREATION_PATH = previousPath
  }
})

test('the host runner rejects a null request and stages media on the host', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'fraymus-runner-'))
  const sock = join(dir, 'runner.sock')
  const token = 'test-token-0123456789'
  const runner = spawn(process.execPath, [join(import.meta.dirname, '../../../install/host-creation-runner.mjs'), sock], {
    env: { ...process.env, FRAYMUS_HOST_TOKEN: token },
    stdio: 'ignore',
  })
  const started = Date.now()
  while (!existsSync(sock) && Date.now() - started < 3000) {
    await new Promise((resolve) => setTimeout(resolve, 20))
  }
  const ask = (payload: unknown) =>
    new Promise<any>((resolve, reject) => {
      const socket = connect(sock)
      socket.setEncoding('utf8')
      let buf = ''
      socket.on('connect', () => socket.write(`${typeof payload === 'string' ? payload : JSON.stringify(payload)}\n`))
      socket.on('data', (chunk) => {
        buf += chunk
      })
      socket.on('error', reject)
      socket.on('end', () => {
        try {
          resolve(JSON.parse(buf))
        } catch (error) {
          reject(error)
        }
      })
    })
  try {
    const rejected = await ask('null')
    assert.match(String(rejected.stderr), /invalid request/)
    const media = await ask({
      token,
      command: '/bin/sh',
      args: ['-c', 'printf png-bytes > out.png; printf %s "${FRAYMUS_HOST_TOKEN-}"'],
      media: { kind: 'image' },
    })
    assert.equal(media.code, 0)
    assert.equal(media.stdout, '')
    assert.equal(Buffer.from(media.media.data, 'base64').toString(), 'png-bytes')
    const linked = await ask({
      token,
      command: '/bin/sh',
      args: ['-c', 'printf secret > secret.txt; ln -s secret.txt out.png'],
      media: { kind: 'image' },
    })
    assert.equal(linked.media, undefined)
    const images = join(dir, 'generated_images')
    await mkdir(images)
    const concurrent = join(images, 'other.png')
    const owned = await ask({
      token,
      command: '/bin/sh',
      args: ['-c', `printf png-bytes > out.png; printf other-session > "${concurrent}"; printf '%s\\n' "${concurrent}"`],
      env: { CODEX_HOME: dir },
      media: { kind: 'image' },
    })
    assert.equal(Buffer.from(owned.media.data, 'base64').toString(), 'png-bytes')
    const fifo = await ask({
      token,
      command: '/bin/sh',
      args: ['-c', 'mkfifo out.png'],
      media: { kind: 'image' },
    })
    assert.equal(fifo.media, undefined)
    const background = await ask({
      token,
      command: '/bin/sh',
      args: ['-c', 'sleep 30 >/dev/null 2>&1 & echo $!'],
    })
    const pid = Number(String(background.stdout).trim())
    assert.ok(pid > 1)
    await new Promise((resolve) => setTimeout(resolve, 50))
    assert.doesNotThrow(() => process.kill(pid, 0))
    process.kill(pid, 'SIGKILL')
  } finally {
    runner.kill('SIGTERM')
  }
})

test('the host runner refuses to unlink a regular file', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'fraymus-runner-'))
  const notes = join(dir, 'notes.txt')
  await writeFile(notes, 'keep-me')
  const runner = spawn(process.execPath, [join(import.meta.dirname, '../../../install/host-creation-runner.mjs'), notes], {
    env: { ...process.env, FRAYMUS_HOST_TOKEN: 'test-token-0123456789' },
    stdio: 'ignore',
  })
  const code = await new Promise<number | null>((resolve) => runner.on('exit', resolve))
  assert.equal(code, 2)
  assert.equal(await readFile(notes, 'utf8'), 'keep-me')
})
