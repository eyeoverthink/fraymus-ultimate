/**
 * Default creation path outside a container: Orca and Kwant on this computer.
 * Inside nomad_admin the sandbox stays until the host runner is connected.
 * FRAYMUS_CREATION_PATH=sandbox always keeps the Docker tools.
 */
import type { ToolHandler } from '../agent_tools/agent_loop.js'
import {
  canonicalToolName,
  defaultHostToolNames,
  defaultHostTools,
  HOST_TOOLS,
  publishedToolName,
} from './catalog.js'
import { runHostTool } from './dispatch.js'
import { creationPath } from './path.js'

export { creationPath } from './path.js'
export {
  canonicalToolName,
  chatHostToolNames,
  defaultHostToolNames,
  HOST_MEDIA_NAMES,
  HOST_TOOLS,
  NOT_VIDEO_GENERATION,
  publishedToolName,
} from './catalog.js'
export { hostMutationGranted, withApprovedHostCall } from './grant.js'
export { avatarGenerationPrompt, planHostCall, grokDisallowedTools } from './plan.js'
export { codexGeneratedImages, defaultHostSpawn, mediaRefsFromText, runHostPlan, runHostTool, setHostRuntime } from './dispatch.js'

export function hostCreationHandlers(
  env: NodeJS.ProcessEnv = process.env,
  approvals = false,
  media: { uploads?: string[] } = {}
): Record<string, ToolHandler> {
  const handlers: Record<string, ToolHandler> = {}
  if (creationPath(env) !== 'host') return handlers
  for (const tool of defaultHostTools(env)) {
    if (tool.grant && !approvals) continue
    const run = (args: Record<string, unknown>, ctx: { signal?: AbortSignal }) =>
      runHostTool(tool.name, args, { env, signal: ctx.signal, uploads: media.uploads })
    handlers[publishedToolName(tool.name)] = run
  }
  return handlers
}

export function hostToolSchemas(env: NodeJS.ProcessEnv = process.env) {
  if (creationPath(env) !== 'host') return []
  return defaultHostTools(env).map((tool) => ({
    type: 'function' as const,
    function: {
      name: publishedToolName(tool.name),
      description: tool.summary,
      parameters: {
        type: 'object',
        properties: propertiesFor(tool.name),
        required: requiredFor(tool.name),
      },
    },
  }))
}

export function hostPromptLines(env: NodeJS.ProcessEnv = process.env): Record<string, string> {
  if (creationPath(env) !== 'host') return {}
  const lines: Record<string, string> = {}
  for (const name of defaultHostToolNames(env)) {
    const tool = HOST_TOOLS.find((item) => item.name === name)
    if (tool) {
      const published = publishedToolName(name)
      lines[published] = `${published}(...)`
    }
  }
  return lines
}

function propertiesFor(name: string): Record<string, unknown> {
  name = canonicalToolName(name)
  const s = (description: string) => ({ type: 'string', description })
  const app = s('App name, bundle id, or pid:N')
  if (name === 'computer.permissions') return { id: s('Permission id') }
  if (name === 'computer.launchApp') return { app, activate: { type: 'boolean', description: 'Bring the app forward' } }
  if (name === 'computer.listWindows') return { app }
  if (name === 'computer.getAppState') return { app, no_screenshot: { type: 'boolean', description: 'Skip the screenshot' } }
  if (name === 'computer.wait') return { app, text: s('Text to wait for'), enabled: s('Enabled control name'), window_title: s('Window title') }
  if (name === 'computer.click' || name === 'computer.scroll') {
    return {
      app,
      element_index: s('Element index from a fresh tree'),
      x: s('Window x'),
      y: s('Window y'),
      ...(name === 'computer.scroll' ? { direction: s('up, down, left or right') } : {}),
    }
  }
  if (name === 'computer.drag') {
    return {
      app,
      from_element: s('Source element index'),
      to_element: s('Destination element index'),
      from_x: s('Source x'),
      from_y: s('Source y'),
      to_x: s('Destination x'),
      to_y: s('Destination y'),
    }
  }
  if (name === 'computer.performSecondaryAction') return { app, element_index: s('Element index'), action: s('Secondary action name') }
  if (name === 'computer.typeText') return { app, text: s('Text to type'), element_index: s('Element index') }
  if (name === 'computer.pasteText') return { app, text: s('Text to paste') }
  if (name === 'computer.pressKey' || name === 'computer.hotkey') return { app, key: s('Key or chord') }
  if (name === 'computer.setValue') return { app, element_index: s('Element index'), value: s('Value to set') }
  if (name === 'browser.goto') return { url: s('URL to open') }
  if (name === 'browser.click') return { element: s('Element ref'), selector: s('CSS or XPath') }
  if (name === 'browser.type') return { input: s('Text to type') }
  if (name === 'browser.eval') return { expression: s('JavaScript expression') }
  if (name === 'emulator.attach' || name === 'emulator.kill' || name === 'emulator.shutdown' || name === 'emulator.list' || name === 'emulator.devices') {
    return name === 'emulator.list' || name === 'emulator.devices' ? {} : { device: s('Device id') }
  }
  if (name === 'emulator.tap') return { x: s('Normalized x, 0 to 1'), y: s('Normalized y, 0 to 1'), device: s('Device id') }
  if (name === 'emulator.type') return { text: s('Text'), device: s('Device id') }
  if (name === 'emulator.gesture') return { points: s('Gesture points as JSON'), device: s('Device id') }
  if (name === 'emulator.button') return { button: s('Hardware button name, sent to Orca as --name'), device: s('Device id') }
  if (name === 'emulator.rotate') return { orientation: s('Orientation'), device: s('Device id') }
  if (name === 'emulator.exec') return { command: s('Helper subcommand'), device: s('Device id') }
  if (name === 'emulator.install') return { apk: s('APK path, sent to Orca as --path'), path: s('APK path'), device: s('Device id') }
  if (name === 'emulator.launch') return { package: s('Android package'), device: s('Device id') }
  if (name === 'emulator.permissions') {
    return { action: s('grant, revoke or reset'), package: s('Android package, required for grant and revoke'), permission: s('Android permission, required for grant and revoke'), device: s('Device id') }
  }
  if (name === 'browser_open') return { url: s('Page to open in host Chrome') }
  if (name === 'browser_act') return { action: s('click, click_text, hover, type, key or scroll'), ref: { type: 'integer' }, text: s('Label or text to type'), key: s('Key'), delta_y: { type: 'number' } }
  if (name === 'browser_screenshot') return { width: { type: 'integer', description: '320 to 1280' }, share: { type: 'boolean' } }
  if (name === 'browser_upload') return { files: { type: 'array', items: { type: 'string' } } }
  if (name === 'execute_shell') return { command: s('Command to run on this computer after approval'), cwd: s('Working folder') }
  if (name === 'avatarGeneration:generate') return { description: s('Avatar subject, 1 to 500 characters'), agent: s('codex, grok or antigravity') }
  if (name === 'image_gen' || name === 'image_generation' || name === 'generate_image') {
    return { prompt: s('What to make. This text is the prompt; it is not wrapped as an avatar.') }
  }
  if (name === 'image_edit' || name === 'image_to_video' || name === 'reference_to_video' || name === 'generate_video') {
    return {
      prompt: s('What to make. This text is the prompt; it is not wrapped as an avatar.'),
      image: s('Source image: an /api/agent-media image URL'),
      source: s('Same as image'),
    }
  }
  return {}
}

function requiredFor(name: string): string[] {
  name = canonicalToolName(name)
  if (name === 'browser.goto' || name === 'browser_open') return ['url']
  if (name === 'browser.type') return ['input']
  if (name === 'browser.eval') return ['expression']
  if (name === 'execute_shell') return ['command']
  if (name === 'browser_act') return ['action']
  if (name === 'browser_upload') return ['files']
  if (name === 'avatarGeneration:generate') return ['description', 'agent']
  if (name === 'image_gen' || name === 'image_edit' || name === 'image_generation' || name === 'generate_image' || name === 'image_to_video' || name === 'reference_to_video' || name === 'generate_video') return ['prompt']
  if (name.startsWith('computer.') && !['computer.capabilities', 'computer.listApps', 'computer.permissions', 'computer.permissionsStatus'].includes(name)) return ['app']
  return []
}
