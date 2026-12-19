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
import {
  HOST_TOOLS,
  NOT_VIDEO_GENERATION,
  avatarGenerationPrompt,
  creationPath,
  defaultHostToolNames,
  grokDisallowedTools,
  planHostCall,
  runHostTool,
  setHostRuntime,
  withApprovedHostCall,
} from '../../app/utils/open_creation/index.js'

const spawned: { command: string; args: string[] }[] = []
const fetched: { url: string; body: unknown }[] = []

function recordSpawn() {
  spawned.length = 0
  fetched.length = 0
  setHostRuntime({
    spawn: async (command, args) => {
      spawned.push({ command, args })
      return { code: 0, stdout: 'ok', stderr: '' }
    },
    fetch: async (url, body) => {
      fetched.push({ url, body })
      return { status: 200, text: '{"ok":true}' }
    },
  })
}

test('the default creation path is the host, and sandbox is explicit', () => {
  assert.equal(creationPath({}), 'host')
  assert.equal(creationPath({ FRAYMUS_CREATION_PATH: 'sandbox' }), 'sandbox')
  assert.equal(creationPath({ FRAYMUS_CREATION_PATH: 'host' }), 'host')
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
  const image = await runHostTool('generate_image', { prompt: 'a red fox' }, { env: {} })
  const edit = await runHostTool('image_edit', { prompt: 'make the fox blue' }, { env: {} })
  const codex = await runHostTool('image_generation', { prompt: 'a red fox' }, { env: {} })
  const video = await runHostTool('generate_video', { prompt: 'the fox walks' }, { env: {} })
  const reference = await runHostTool('reference_to_video', { prompt: 'match this clip' }, { env: {} })
  assert.deepEqual(
    spawned.map((call) => call.command),
    ['grok', 'grok', 'codex', 'grok', 'grok']
  )
  for (const call of spawned.filter((item) => item.command === 'grok')) {
    const disallowed = call.args[call.args.indexOf('--disallowed-tools') + 1]
    assert.equal(disallowed, grokDisallowedTools())
    assert.equal(disallowed.includes('image_gen'), false)
    assert.equal(disallowed.includes('image_edit'), false)
    assert.equal(disallowed.includes('image_to_video'), false)
    assert.equal(disallowed.includes('reference_to_video'), false)
    assert.equal(call.args.includes('--tools'), false)
  }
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
  await runHostTool('avatarGeneration:generate', { description, agent: 'grok' }, { env: {} })
  const call = spawned[0]
  assert.equal(call.command, 'grok')
  assert.ok(call.args.includes('--tools'))
  assert.ok(call.args.includes('image_gen'))
  const prompt = avatarGenerationPrompt(description)
  assert.equal(written, prompt)
  await runHostTool('avatarGeneration:generate', { description, agent: 'codex' }, { env: {} })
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
  const host = buildAgentTools({ docker: null })
  await host.generate_image({ prompt: 'a red fox' }, {})
  assert.equal(spawned.at(-1)?.command, 'grok')
  const previous = process.env.FRAYMUS_CREATION_PATH
  process.env.FRAYMUS_CREATION_PATH = 'sandbox'
  try {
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
  assert.equal(classifyToolCall('generate_video', {}).level, 'high')
  assert.equal(classifyToolCall('image_gen', {}).level, 'low')
})
