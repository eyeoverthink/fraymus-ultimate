/**
 * Callable host creation tools, taken from the Orca and Kwant catalogs.
 *
 * Sources (read-only checkouts, not copied):
 * - orca-fork ce064e3244: `orca computer`, browser RPC, emulator, avatar IPC
 * - kwant-fork f13765aa: local browser, host shell, Grok/Codex image and video
 * - fraymus-orca f1b5ab06 and fraymus-agent-orca c1ce9b4e: same computer, emulator and avatar
 *   surfaces. Neither Orca tree generates video.
 *
 * Paid credit APIs are listed so they can be offered explicitly. They are not the default.
 */

export type HostKind = 'computer' | 'browser' | 'emulator' | 'shell' | 'image' | 'video' | 'avatar'

export type HostTool = {
  name: string
  kind: HostKind
  source: 'orca' | 'kwant'
  /** A person must approve before this call is sent. */
  grant: boolean
  paid: boolean
  /** On the default host path. Paid tools are never in this set. */
  default: boolean
  summary: string
}

const computer = (name: string, grant: boolean, summary: string, isDefault = true): HostTool => ({
  name,
  kind: 'computer',
  source: 'orca',
  grant,
  paid: false,
  default: isDefault,
  summary,
})

const browser = (name: string, grant: boolean, summary: string): HostTool => ({
  name,
  kind: 'browser',
  source: 'orca',
  grant,
  paid: false,
  default: true,
  summary,
})

const emulator = (name: string, grant: boolean, summary: string): HostTool => ({
  name,
  kind: 'emulator',
  source: 'orca',
  grant,
  paid: false,
  default: true,
  summary,
})

export const HOST_TOOLS: readonly HostTool[] = [
  computer('computer.capabilities', false, 'Orca computer.capabilities: what this computer can do'),
  computer('computer.listApps', false, 'Orca computer.listApps: apps the provider can see'),
  computer('computer.permissions', true, 'Orca computer.permissions: macOS permission setup'),
  computer(
    'computer.permissionsStatus',
    false,
    'Orca computer.permissionsStatus: macOS permission state. RPC only, so it is not a default callable tool.',
    false
  ),
  computer('computer.launchApp', true, 'Orca computer.launchApp: start an app on this computer'),
  computer('computer.listWindows', false, 'Orca computer.listWindows: windows of one app'),
  computer('computer.getAppState', false, 'Orca computer.getAppState: accessibility tree and screenshot'),
  computer('computer.wait', false, 'Orca computer wait: poll until text, a control, or a title appears'),
  computer('computer.click', true, 'Orca computer.click: click an element or point in a real app'),
  computer('computer.performSecondaryAction', true, 'Orca computer.performSecondaryAction: an action the tree advertises'),
  computer('computer.scroll', true, 'Orca computer.scroll: scroll an element or point'),
  computer('computer.drag', true, 'Orca computer.drag: drag between elements or points'),
  computer('computer.typeText', true, 'Orca computer.typeText: type on this computer'),
  computer('computer.pressKey', true, 'Orca computer.pressKey: press one key'),
  computer('computer.hotkey', true, 'Orca computer.hotkey: press a chord'),
  computer('computer.pasteText', true, 'Orca computer.pasteText: paste through the clipboard'),
  computer('computer.setValue', true, 'Orca computer.setValue: set an element value'),

  browser('browser.snapshot', false, 'Orca browser.snapshot: accessibility tree of the built-in browser tab'),
  browser('browser.screenshot', false, 'Orca browser.screenshot: a picture of the built-in browser tab'),
  browser('browser.click', true, 'Orca browser.click: click in the built-in browser'),
  browser('browser.type', true, 'Orca browser.type: type in the built-in browser'),
  browser('browser.goto', true, 'Orca browser.goto: open a URL in the built-in browser'),
  browser('browser.eval', true, 'Orca browser.eval: run JavaScript in the built-in browser tab'),

  emulator('emulator.list', false, 'Orca emulator.list: attached simulator sessions'),
  emulator('emulator.devices', false, 'Orca emulator.devices: simulators and AVDs'),
  emulator('emulator.attach', true, 'Orca emulator.attach: make a simulator the active device'),
  emulator('emulator.tap', true, 'Orca emulator.tap: tap the simulator, not the host desktop'),
  emulator('emulator.type', true, 'Orca emulator.type: type on the simulator'),
  emulator('emulator.gesture', true, 'Orca emulator.gesture: a touch gesture on the simulator'),
  emulator('emulator.button', true, 'Orca emulator.button: a hardware button on the simulator'),
  emulator('emulator.rotate', true, 'Orca emulator.rotate: rotate the simulator'),
  emulator('emulator.exec', true, 'Orca emulator.exec: a helper subcommand on the simulator'),
  emulator('emulator.install', true, 'Orca emulator.install: install an APK on Android'),
  emulator('emulator.launch', true, 'Orca emulator.launch: start an Android package'),
  emulator('emulator.permissions', true, 'Orca emulator.permissions: Android runtime permissions'),
  emulator('emulator.kill', true, 'Orca emulator.kill: stop the simulator helper'),
  emulator('emulator.shutdown', true, 'Orca emulator.shutdown: shut the simulator down'),

  {
    name: 'browser_open',
    kind: 'browser',
    source: 'kwant',
    grant: true,
    paid: false,
    default: true,
    summary: 'Kwant browser_open: open a URL in host Chrome when computer mode is local',
  },
  {
    name: 'browser_act',
    kind: 'browser',
    source: 'kwant',
    grant: true,
    paid: false,
    default: true,
    summary: 'Kwant browser_act: click, hover, type, key or scroll in host Chrome',
  },
  {
    name: 'browser_screenshot',
    kind: 'browser',
    source: 'kwant',
    grant: false,
    paid: false,
    default: true,
    summary: 'Kwant browser_screenshot: JPEG of the host Chrome page',
  },
  {
    name: 'browser_upload',
    kind: 'browser',
    source: 'kwant',
    grant: true,
    paid: false,
    default: true,
    summary: 'Kwant browser_upload: answer an open file picker from the workspace',
  },
  {
    name: 'execute_shell',
    kind: 'shell',
    source: 'kwant',
    grant: true,
    paid: false,
    default: true,
    summary: 'Kwant execute_shell on this computer in local mode. A denied command does not run.',
  },

  {
    name: 'image_gen',
    kind: 'image',
    source: 'kwant',
    grant: false,
    paid: false,
    default: true,
    summary: 'Kwant Grok image_gen on a signed-in host turn. Free-prompt image. Not a credit API.',
  },
  {
    name: 'image_edit',
    kind: 'image',
    source: 'kwant',
    grant: false,
    paid: false,
    default: true,
    summary: 'Kwant Grok image_edit on a signed-in host turn. Free-prompt edit.',
  },
  {
    name: 'image_generation',
    kind: 'image',
    source: 'kwant',
    grant: false,
    paid: false,
    default: true,
    summary: 'Kwant Codex image_generation on a signed-in host turn. Free-prompt image.',
  },
  {
    name: 'generate_image',
    kind: 'image',
    source: 'kwant',
    grant: false,
    paid: false,
    default: true,
    summary: 'Default image path: Kwant Grok image_gen on this computer, not the ComfyUI sandbox.',
  },
  {
    name: 'avatarGeneration:generate',
    kind: 'avatar',
    source: 'orca',
    grant: false,
    paid: false,
    default: true,
    summary: 'Orca avatarGeneration:generate: one square avatar from a fixed prompt. Not general image generation.',
  },

  {
    name: 'image_to_video',
    kind: 'video',
    source: 'kwant',
    grant: false,
    paid: false,
    default: true,
    summary: 'Default video path: Kwant Grok image_to_video on a signed-in host turn.',
  },
  {
    name: 'reference_to_video',
    kind: 'video',
    source: 'kwant',
    grant: false,
    paid: false,
    default: true,
    summary: 'Kwant Grok reference_to_video on a signed-in host turn.',
  },
  {
    name: 'generate_video',
    kind: 'video',
    source: 'kwant',
    grant: false,
    paid: false,
    default: true,
    summary: 'Default video path: Kwant Grok image_to_video on this computer, not a ComfyUI workflow.',
  },

  paid('flux.generate_image', 'image', 'FLUX generate_image (Black Forest Labs credits). Opt-in only.'),
  paid('flux.generate_variations', 'image', 'FLUX generate_variations (Black Forest Labs credits). Opt-in only.'),
  paid('flux.vto', 'image', 'FLUX vto (Black Forest Labs credits). Opt-in only.'),
  paid('flux.generate_video', 'video', 'FLUX generate_video (Black Forest Labs credits). Opt-in only.'),
  paid('flux.enhance_video', 'video', 'FLUX enhance_video (Black Forest Labs credits). Opt-in only.'),
  paid('flux.upscale_video', 'video', 'FLUX upscale_video (Black Forest Labs credits). Opt-in only.'),
  paid('flux.edit_video', 'video', 'FLUX edit_video (Black Forest Labs credits). Opt-in only.'),
  paid('picsart.picsart_generate', 'image', 'Picsart picsart_generate (Picsart credits). Opt-in only.'),
  paid('picsart.picsart_remove_bg', 'image', 'Picsart picsart_remove_bg (Picsart credits). Opt-in only.'),
  paid('picsart.picsart_change_bg', 'image', 'Picsart picsart_change_bg (Picsart credits). Opt-in only.'),
  paid('picsart.picsart_enhance', 'image', 'Picsart picsart_enhance (Picsart credits). Opt-in only.'),
  paid('picsart.picsart_vectorize', 'image', 'Picsart picsart_vectorize (Picsart credits). Opt-in only.'),
  paid('picsart.picsart_media_contact_sheet', 'image', 'Picsart picsart_media_contact_sheet (Picsart credits). Opt-in only.'),
  paid('picsart.picsart_media_export', 'image', 'Picsart picsart_media_export (Picsart credits). Opt-in only.'),
]

function paid(name: string, kind: HostKind, summary: string): HostTool {
  return { name, kind, source: 'kwant', grant: true, paid: true, default: false, summary }
}

/** OpenAI-compatible function names: letters, digits, underscores, and hyphens. */
export function publishedToolName(name: string): string {
  if (name === 'avatarGeneration:generate') return 'avatar_generate'
  if (name.startsWith('browser.')) return `orca_${name.replaceAll('.', '_')}`
  return name.replaceAll('.', '_').replaceAll(':', '_')
}

export function canonicalToolName(name: string): string {
  const found = HOST_TOOLS.find((tool) => tool.name === name || publishedToolName(tool.name) === name)
  return found?.name ?? name
}

export function hostTool(name: string): HostTool | undefined {
  const canonical = canonicalToolName(name)
  return HOST_TOOLS.find((tool) => tool.name === canonical)
}

/** Names sent to a model. Plain chats omit tools that need Duet approval. */
export function chatHostToolNames(env: NodeJS.ProcessEnv = process.env, approvals = false): string[] {
  return defaultHostTools(env)
    .filter((tool) => approvals || !tool.grant)
    .map((tool) => publishedToolName(tool.name))
}

export function defaultHostTools(env: NodeJS.ProcessEnv = process.env): HostTool[] {
  const paidOn = (env.FRAYMUS_PAID_MEDIA ?? '').trim() === '1'
  return HOST_TOOLS.filter((tool) => tool.default || (tool.paid && paidOn))
}

export function defaultHostToolNames(env: NodeJS.ProcessEnv = process.env): string[] {
  return defaultHostTools(env).map((tool) => tool.name)
}

/** Image and video names Dot may call. Computer control stays with Duet. */
export const HOST_MEDIA_NAMES = HOST_TOOLS.filter(
  (tool) => tool.default && (tool.kind === 'image' || tool.kind === 'video' || tool.kind === 'avatar')
).map((tool) => tool.name)

/** Live views. They are not video generators and are not tools. */
export const NOT_VIDEO_GENERATION = ['browser.screencast', 'emulator.video'] as const
