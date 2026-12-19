/**
 * Turns a catalog tool call into a host plan. Nothing here starts a process or opens a socket.
 * Docker is not a field a plan can set: every plan is confinement `host`.
 */
import { hostTool, type HostTool } from './catalog.js'
import { hostMutationGranted } from './grant.js'

export type HostPlan = {
  tool: string
  source: 'orca' | 'kwant'
  kind: HostTool['kind']
  confinement: 'host'
  computerMode: 'local'
  paid: boolean
  /** When true, dispatch must not spawn or fetch. */
  blocked?: string
  command?: string
  args?: string[]
  env?: Record<string, string>
  cwd?: string
  rpc?: string
  transport?: 'spawn' | 'http' | 'none'
  http?: { method: 'POST'; url: string; body: unknown }
  /** The Grok or Codex tool this turn leaves on. */
  leavesOn?: string
  /** upload:N or an /api/agent-media image to copy into the turn directory as source.png. */
  sourceImage?: string
}

const GROK_DISALLOWED = 'SchedulerCreate,SchedulerDelete,SchedulerList,WebFetch'
const AVATAR_STEER =
  'Use the image-generator subagent for this and wait for it to finish. Do not copy, move or save the image yourself.'

/** Orca's fixed avatar instructions. The description is the subject, not a free image prompt. */
export function avatarGenerationPrompt(description: string): string {
  const subject = description.replace(/\s+/g, ' ').trim()
  return [
    'Use your image generation tool to create exactly one image, then stop.',
    'It is a profile avatar for an AI assistant in a chat app, shown small and cropped to a circle, so it must read instantly at thumbnail size.',
    `Subject: ${subject}`,
    'Make it a square 1:1 image with the subject centered and filling most of the frame, on a simple uncluttered background that runs to the edges.',
    'Use a stylized character illustration with bold readable shapes and a limited palette, unless the subject names another art style.',
    'Do not draw a circle, badge, border or frame. No text, letters, logos, watermarks or interface elements.',
    'Do not run shell commands or edit files.',
  ].join(' ')
}

function str(args: Record<string, unknown>, key: string): string {
  const value = args[key]
  return typeof value === 'string' ? value.trim() : ''
}

/** Typed text, prompts, and shell commands stay as the caller wrote them. */
function literal(args: Record<string, unknown>, key: string): string {
  const value = args[key]
  return typeof value === 'string' ? value : ''
}

function need(value: string, label: string): string | null {
  return value ? null : `${label} is required`
}

function planBase(tool: HostTool, extra: Partial<HostPlan> = {}): HostPlan {
  return {
    tool: tool.name,
    source: tool.source,
    kind: tool.kind,
    confinement: 'host',
    computerMode: 'local',
    paid: tool.paid,
    transport: 'spawn',
    ...extra,
  }
}

function blocked(tool: HostTool, reason: string): HostPlan {
  return planBase(tool, { transport: 'none', blocked: reason })
}

function orca(tool: HostTool, args: string[], rpc: string): HostPlan {
  return planBase(tool, { command: 'orca', args, rpc })
}

function mediaInstruction(leavesOn: string, prompt: string, source = false): string {
  return [
    `Use the ${leavesOn} tool for this request. Do not run shell commands, edit files, or read any path except the source image.`,
    source ? 'The source image is the file source.png in the working directory.' : '',
    prompt,
  ]
    .filter(Boolean)
    .join('\n')
}

function sourceOf(args: Record<string, unknown>): string {
  return literal(args, 'image') || literal(args, 'source')
}

function grokMedia(tool: HostTool, leavesOn: string, prompt: string, source = ''): HostPlan {
  if (!prompt) return blocked(tool, 'prompt is required')
  return planBase(tool, {
    command: 'grok',
    leavesOn,
    sourceImage: source || undefined,
    env: { DISPLAY: '', BROWSER: 'none', KWNT_COMPUTER_MODE: 'local' },
    args: [
      '--reasoning-effort',
      'low',
      '--no-plan',
      '--no-subagents',
      '--permission-mode',
      'dontAsk',
      '--tools',
      leavesOn,
      '--allow',
      leavesOn,
      '--disable-web-search',
      '--output-format',
      'streaming-json',
      '-p',
      mediaInstruction(leavesOn, prompt, Boolean(source)),
    ],
  })
}

function codexImage(tool: HostTool, prompt: string, source = ''): HostPlan {
  if (!prompt) return blocked(tool, 'prompt is required')
  return planBase(tool, {
    command: 'codex',
    leavesOn: 'image_generation',
    sourceImage: source || undefined,
    env: { DISPLAY: '', BROWSER: 'none', KWNT_COMPUTER_MODE: 'local' },
    args: [
      'exec',
      '--ephemeral',
      '--skip-git-repo-check',
      '--color',
      'never',
      '-c',
      'features.in_app_local_automation=false',
      '-c',
      'features.memories=false',
      '--sandbox',
      'read-only',
      '--json',
      mediaInstruction('image_generation', prompt, Boolean(source)),
    ],
  })
}

function appRequired(tool: HostTool, args: Record<string, unknown>, cli: string[], rpc: string): HostPlan {
  const app = str(args, 'app')
  const missing = need(app, '--app')
  if (missing) return blocked(tool, missing)
  return orca(tool, ['computer', cli[0], '--app', app, ...cli.slice(1)], rpc)
}

function pointOrElement(args: Record<string, unknown>): string[] | string {
  const element = str(args, 'element_index') || str(args, 'elementIndex')
  if (element) return ['--element-index', element]
  const x = str(args, 'x')
  const y = str(args, 'y')
  if (x && y) return ['--x', x, '--y', y]
  return 'an element index or both x and y is required'
}

export function planHostCall(
  name: string,
  args: Record<string, unknown>,
  env: NodeJS.ProcessEnv = process.env
): HostPlan | null {
  name = hostTool(name)?.name ?? name
  const tool = hostTool(name)
  if (!tool) return null
  if (tool.paid) {
    const [server, method] = tool.name.split('.')
    return planBase(tool, {
      transport: 'none',
      blocked: `${server} ${method} uses paid credits and is not called`,
      rpc: method,
    })
  }
  if ((env.KWNT_COMPUTER_MODE ?? '').trim().toLowerCase() === 'vm' && tool.source === 'kwant') {
    return blocked(tool, 'KWNT_COMPUTER_MODE=vm is the Docker computer. Creation stays on the local computer.')
  }
  if (tool.grant && !hostMutationGranted()) {
    return blocked(tool, 'approval required; nothing was sent')
  }

  const prompt = literal(args, 'prompt')
  switch (name) {
    case 'computer.capabilities':
      return orca(tool, ['computer', 'capabilities'], 'computer.capabilities')
    case 'computer.listApps':
      return orca(tool, ['computer', 'list-apps'], 'computer.listApps')
    case 'computer.permissions': {
      const id = str(args, 'id')
      return orca(tool, ['computer', 'permissions', ...(id ? ['--id', id] : [])], 'computer.permissions')
    }
    case 'computer.permissionsStatus':
      return planBase(tool, { transport: 'none', rpc: 'computer.permissionsStatus', blocked: 'computer.permissionsStatus has no CLI; it is an Orca runtime RPC' })
    case 'computer.launchApp': {
      const app = str(args, 'app')
      if (!app) return blocked(tool, '--app is required')
      const activate = args.activate === true ? ['--activate'] : []
      return orca(tool, ['computer', 'launch-app', '--app', app, ...activate], 'computer.launchApp')
    }
    case 'computer.listWindows':
      return appRequired(tool, args, ['list-windows'], 'computer.listWindows')
    case 'computer.getAppState': {
      const base = appRequired(tool, args, ['get-app-state'], 'computer.getAppState')
      if (base.blocked || args.no_screenshot !== true) return base
      return { ...base, args: [...(base.args ?? []), '--no-screenshot'] }
    }
    case 'computer.wait': {
      const base = appRequired(tool, args, ['wait'], 'computer.getAppState')
      if (base.blocked) return base
      const text = str(args, 'text')
      const enabled = str(args, 'enabled')
      const title = str(args, 'window_title') || str(args, 'windowTitle')
      const flag = text ? ['--text', text] : enabled ? ['--enabled', enabled] : title ? ['--window-title', title] : null
      if (!flag) return blocked(tool, 'one of text, enabled, or window_title is required')
      return { ...base, args: [...(base.args ?? []), ...flag], rpc: undefined }
    }
    case 'computer.click':
    case 'computer.scroll':
    case 'computer.drag': {
      const sub = name === 'computer.click' ? 'click' : name === 'computer.scroll' ? 'scroll' : 'drag'
      const rpc = name
      if (name === 'computer.drag') {
        const base = appRequired(tool, args, [sub], rpc)
        if (base.blocked) return base
        const from = str(args, 'from_element')
        const to = str(args, 'to_element')
        const coords = ['from_x', 'from_y', 'to_x', 'to_y'].map((key) => str(args, key))
        if (from && to) {
          return { ...base, args: [...(base.args ?? []), '--from-element-index', from, '--to-element-index', to] }
        }
        if (coords.every(Boolean)) {
          return {
            ...base,
            args: [...(base.args ?? []), '--from-x', coords[0], '--from-y', coords[1], '--to-x', coords[2], '--to-y', coords[3]],
          }
        }
        return blocked(tool, 'from and to element indexes, or all four coordinates, are required')
      }
      const target = pointOrElement(args)
      if (typeof target === 'string') return blocked(tool, target)
      const base = appRequired(tool, args, [sub, ...target], rpc)
      if (base.blocked) return base
      if (name === 'computer.scroll') {
        const direction = str(args, 'direction')
        if (!['up', 'down', 'left', 'right'].includes(direction)) return blocked(tool, 'direction must be up, down, left or right')
        return { ...base, args: [...(base.args ?? []), '--direction', direction] }
      }
      return base
    }
    case 'computer.performSecondaryAction': {
      const action = str(args, 'action')
      const element = str(args, 'element_index') || str(args, 'elementIndex')
      if (!element || !action) return blocked(tool, '--element-index and --action are required')
      return appRequired(tool, args, ['perform-secondary-action', '--element-index', element, '--action', action], name)
    }
    case 'computer.typeText':
    case 'computer.pasteText': {
      const text = typeof args.text === 'string' ? args.text : ''
      if (!text) return blocked(tool, '--text is required')
      const sub = name === 'computer.typeText' ? 'type-text' : 'paste-text'
      const element = str(args, 'element_index') || str(args, 'elementIndex')
      const flags = [sub, '--text', text]
      if (name === 'computer.typeText' && element) flags.push('--element-index', element)
      return appRequired(tool, args, flags, name)
    }
    case 'computer.pressKey':
    case 'computer.hotkey': {
      const key = str(args, 'key')
      if (!key) return blocked(tool, '--key is required')
      const sub = name === 'computer.pressKey' ? 'press-key' : 'hotkey'
      return appRequired(tool, args, [sub, '--key', key], name)
    }
    case 'computer.setValue': {
      const element = str(args, 'element_index') || str(args, 'elementIndex')
      if (!element) return blocked(tool, '--element-index is required')
      const value = typeof args.value === 'string' ? args.value : ''
      return appRequired(tool, args, ['set-value', '--element-index', element, '--value', value], name)
    }

    case 'browser.snapshot':
      return orca(tool, ['snapshot'], 'browser.snapshot')
    case 'browser.screenshot':
      return orca(tool, ['screenshot'], 'browser.screenshot')
    case 'browser.click': {
      const element = str(args, 'element')
      const selector = str(args, 'selector')
      if (!element && !selector) return blocked(tool, '--element or --selector is required')
      return orca(tool, ['click', ...(element ? ['--element', element] : ['--selector', selector])], 'browser.click')
    }
    case 'browser.type': {
      const input = literal(args, 'input') || literal(args, 'text')
      if (!input) return blocked(tool, '--input is required')
      return orca(tool, ['type', '--input', input], 'browser.type')
    }
    case 'browser.goto': {
      const url = str(args, 'url')
      if (!url) return blocked(tool, '--url is required')
      return orca(tool, ['goto', '--url', url], 'browser.goto')
    }
    case 'browser.eval': {
      const expression = str(args, 'expression')
      if (!expression) return blocked(tool, '--expression is required')
      return orca(tool, ['eval', '--expression', expression], 'browser.eval')
    }

    case 'emulator.list':
      return orca(tool, ['emulator', 'list'], 'emulator.list')
    case 'emulator.devices':
      return orca(tool, ['emulator', 'devices'], 'emulator.devices')
    case 'emulator.attach':
    case 'emulator.kill':
    case 'emulator.shutdown':
      return orca(tool, ['emulator', name.slice('emulator.'.length), ...optionalDevice(args)], name)
    case 'emulator.tap': {
      const x = str(args, 'x')
      const y = str(args, 'y')
      if (!x || !y) return blocked(tool, 'x and y are required')
      return orca(tool, ['emulator', 'tap', '--x', x, '--y', y, ...optionalDevice(args)], 'emulator.tap')
    }
    case 'emulator.type': {
      const text = literal(args, 'text')
      if (!text) return blocked(tool, 'text is required')
      return orca(tool, ['emulator', 'type', '--text', text, ...optionalDevice(args)], 'emulator.type')
    }
    case 'emulator.gesture': {
      const points = str(args, 'points')
      if (!points) return blocked(tool, 'points JSON is required')
      return orca(tool, ['emulator', 'gesture', '--points', points, ...optionalDevice(args)], 'emulator.gesture')
    }
    case 'emulator.button': {
      const button = str(args, 'button')
      if (!button) return blocked(tool, 'button is required')
      return orca(tool, ['emulator', 'button', '--name', button, ...optionalDevice(args)], 'emulator.button')
    }
    case 'emulator.rotate': {
      const orientation = str(args, 'orientation')
      if (!orientation) return blocked(tool, 'orientation is required')
      return orca(tool, ['emulator', 'rotate', '--orientation', orientation, ...optionalDevice(args)], 'emulator.rotate')
    }
    case 'emulator.exec': {
      const command = str(args, 'command')
      if (!command) return blocked(tool, '--command is required')
      return orca(tool, ['emulator', 'exec', '--command', command, ...optionalDevice(args)], 'emulator.exec')
    }
    case 'emulator.install': {
      const apk = str(args, 'apk') || str(args, 'path')
      if (!apk) return blocked(tool, 'an APK path is required')
      return orca(tool, ['emulator', 'install', '--path', apk, ...optionalDevice(args)], 'emulator.install')
    }
    case 'emulator.launch': {
      const pkg = str(args, 'package')
      if (!pkg) return blocked(tool, 'package is required')
      return orca(tool, ['emulator', 'launch', '--package', pkg, ...optionalDevice(args)], 'emulator.launch')
    }
    case 'emulator.permissions': {
      const op = str(args, 'action') || str(args, 'op')
      if (!['grant', 'revoke', 'reset'].includes(op)) return blocked(tool, 'action must be grant, revoke or reset')
      if (op === 'reset') {
        return orca(tool, ['emulator', 'permissions', '--op', 'reset', ...optionalDevice(args)], 'emulator.permissions')
      }
      const pkg = str(args, 'package')
      const permission = str(args, 'permission')
      if (!pkg || !permission) return blocked(tool, '--package and --permission are required')
      return orca(
        tool,
        ['emulator', 'permissions', '--op', op, '--package', pkg, '--permission', permission, ...optionalDevice(args)],
        'emulator.permissions'
      )
    }

    case 'browser_open':
    case 'browser_act':
    case 'browser_screenshot':
    case 'browser_upload':
      return kwantBrowser(tool, name, args, env)
    case 'execute_shell':
      return kwantShell(tool, args, env)

    case 'image_gen':
    case 'generate_image':
      return grokMedia(tool, 'image_gen', prompt, sourceOf(args))
    case 'image_edit':
      return grokMedia(tool, 'image_edit', prompt, sourceOf(args))
    case 'image_generation':
      return codexImage(tool, prompt, sourceOf(args))
    case 'image_to_video':
    case 'generate_video':
      return grokMedia(tool, 'image_to_video', prompt, sourceOf(args))
    case 'reference_to_video':
      return grokMedia(tool, 'reference_to_video', prompt, sourceOf(args))
    case 'avatarGeneration:generate':
      return avatarPlan(tool, args)
    default:
      return blocked(tool, 'not a host creation tool')
  }
}

function optionalDevice(args: Record<string, unknown>): string[] {
  const device = str(args, 'device')
  return device ? ['--device', device] : []
}

function kwantBrowser(tool: HostTool, name: string, args: Record<string, unknown>, env: NodeJS.ProcessEnv): HostPlan {
  if (name === 'browser_open' && !str(args, 'url')) return blocked(tool, 'url is required')
  if (name === 'browser_act' && !str(args, 'action')) return blocked(tool, 'action is required')
  if (name === 'browser_act') {
    const action = str(args, 'action')
    if (!['click', 'click_text', 'hover', 'type', 'key', 'scroll'].includes(action)) {
      return blocked(tool, 'action must be click, click_text, hover, type, key or scroll')
    }
  }
  if (name === 'browser_upload') {
    const files = args.files
    if (!Array.isArray(files) || files.length === 0) return blocked(tool, 'files is required')
  }
  const base = (env.KWANT_URL ?? '').trim().replace(/\/+$/, '')
  if (!base) return blocked(tool, 'KWANT_URL is not set, so the local browser was not called')
  let url: URL
  try {
    url = new URL(base)
  } catch {
    return blocked(tool, 'KWANT_URL must be an http URL on this computer')
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return blocked(tool, 'KWANT_URL must be http or https')
  const host = url.hostname.replace(/^\[|\]$/g, '').toLowerCase()
  if (host !== 'localhost' && host !== '127.0.0.1' && host !== '::1') {
    return blocked(tool, 'KWANT_URL must be an http URL on this computer')
  }
  return planBase(tool, {
    transport: 'http',
    computerMode: 'local',
    env: { KWNT_COMPUTER_MODE: 'local' },
    http: {
      method: 'POST',
      url: `${base}/api/mcp/self`,
      body: {
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: { name, arguments: args },
      },
    },
  })
}

function kwantShell(tool: HostTool, args: Record<string, unknown>, env: NodeJS.ProcessEnv): HostPlan {
  const command = literal(args, 'command')
  if (!command) return blocked(tool, 'command is required')
  const cwd = str(args, 'cwd') || (env.FRAYMUS_HOST_WORKSPACE ?? '').trim() || undefined
  return planBase(tool, {
    command: '/bin/sh',
    args: ['-c', command],
    cwd,
    env: {
      KWNT_COMPUTER_MODE: 'local',
      BROWSER: 'none',
      ...(env.DISPLAY ? { DISPLAY: env.DISPLAY } : {}),
    },
    rpc: 'execute_shell',
  })
}

function avatarPlan(tool: HostTool, args: Record<string, unknown>): HostPlan {
  const description = str(args, 'description')
  const agent = str(args, 'agent')
  if (!description || description.length > 500) return blocked(tool, 'description must be 1 to 500 characters')
  if (agent !== 'codex' && agent !== 'grok' && agent !== 'antigravity') {
    return blocked(tool, 'agent must be codex, grok or antigravity')
  }
  const prompt = avatarGenerationPrompt(description)
  if (agent === 'codex') {
    return planBase(tool, {
      command: 'codex',
      leavesOn: 'image_generation',
      args: ['exec', '--json', '--skip-git-repo-check', '--ephemeral', '-s', 'read-only', '-c', 'model_reasoning_effort="low"', '-C', '.', '-'],
      env: { FRAYMUS_AVATAR_PROMPT: prompt },
    })
  }
  if (agent === 'antigravity') {
    return planBase(tool, {
      command: 'agy',
      args: ['-p', `${AVATAR_STEER} ${prompt}`, '--output-format', 'stream-json', '--print-timeout', '230s'],
    })
  }
  return planBase(tool, {
    command: 'grok',
    leavesOn: 'image_gen',
    args: ['--prompt-file', 'prompt.txt', '--permission-mode', 'dontAsk', '--tools', 'image_gen', '--allow', 'image_gen', '--disable-web-search', '--reasoning-effort', 'low', '--output-format', 'streaming-json', '--cwd', '.'],
    env: { FRAYMUS_AVATAR_PROMPT: prompt },
  })
}

export function grokDisallowedTools(): string {
  return GROK_DISALLOWED
}
