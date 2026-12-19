/**
 * Default creation path: Orca and Kwant on this computer.
 * The Docker sandbox tools stay registered only when FRAYMUS_CREATION_PATH=sandbox.
 */
import type { ToolHandler } from '../agent_tools/agent_loop.js'
import { defaultHostToolNames, defaultHostTools, HOST_TOOLS } from './catalog.js'
import { runHostTool } from './dispatch.js'
import { creationPath } from './path.js'

export { creationPath } from './path.js'
export { defaultHostToolNames, HOST_MEDIA_NAMES, HOST_TOOLS, NOT_VIDEO_GENERATION } from './catalog.js'
export { hostMutationGranted, withApprovedHostCall } from './grant.js'
export { avatarGenerationPrompt, planHostCall, grokDisallowedTools } from './plan.js'
export { runHostPlan, runHostTool, setHostRuntime } from './dispatch.js'

export function hostCreationHandlers(env: NodeJS.ProcessEnv = process.env): Record<string, ToolHandler> {
  const handlers: Record<string, ToolHandler> = {}
  if (creationPath(env) !== 'host') return handlers
  for (const tool of defaultHostTools(env)) {
    handlers[tool.name] = (args, ctx) => runHostTool(tool.name, args, { env, signal: ctx.signal })
  }
  return handlers
}

export function hostToolSchemas(env: NodeJS.ProcessEnv = process.env) {
  if (creationPath(env) !== 'host') return []
  return defaultHostTools(env).map((tool) => ({
    type: 'function' as const,
    function: {
      name: tool.name,
      description: `${tool.summary} Runs on this computer (KWNT_COMPUTER_MODE=local), not in Docker.`,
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
    if (tool) lines[name] = `${name}(...): ${tool.summary}`
  }
  return lines
}

function propertiesFor(name: string): Record<string, unknown> {
  const s = (description: string) => ({ type: 'string', description })
  if (name.startsWith('computer.') && name !== 'computer.capabilities' && name !== 'computer.listApps' && name !== 'computer.permissions' && name !== 'computer.permissionsStatus') {
    return { app: s('App name, bundle id, or pid:N'), element_index: s('Element index from a fresh tree'), x: s('Window x'), y: s('Window y'), text: s('Text to type or paste'), key: s('Key or chord'), action: s('Secondary action name'), direction: s('up, down, left or right'), value: s('Value to set') }
  }
  if (name === 'browser.goto') return { url: s('URL to open') }
  if (name === 'browser.click') return { element: s('Element ref'), selector: s('CSS or XPath') }
  if (name === 'browser.type') return { input: s('Text to type') }
  if (name === 'browser.eval') return { expression: s('JavaScript expression') }
  if (name.startsWith('emulator.')) return { x: s('Normalized x, 0 to 1'), y: s('Normalized y, 0 to 1'), text: s('Text'), device: s('Device id'), button: s('Hardware button'), command: s('Helper subcommand'), package: s('Android package'), apk: s('APK path'), points: s('Gesture points as JSON'), orientation: s('Orientation'), action: s('grant, revoke or reset') }
  if (name === 'browser_open') return { url: s('Page to open in host Chrome') }
  if (name === 'browser_act') return { action: s('click, click_text, hover, type, key or scroll'), ref: { type: 'integer' }, text: s('Label or text to type'), key: s('Key'), delta_y: { type: 'number' } }
  if (name === 'browser_screenshot') return { width: { type: 'integer', description: '320 to 1280' }, share: { type: 'boolean' } }
  if (name === 'browser_upload') return { files: { type: 'array', items: { type: 'string' } } }
  if (name === 'execute_shell') return { command: s('Command to run on this computer after approval'), cwd: s('Working folder') }
  if (name === 'avatarGeneration:generate') return { description: s('Avatar subject, 1 to 500 characters'), agent: s('codex, grok or antigravity') }
  if (name === 'image_gen' || name === 'image_edit' || name === 'image_generation' || name === 'generate_image' || name === 'image_to_video' || name === 'reference_to_video' || name === 'generate_video') {
    return { prompt: s('What to make. This text is the prompt; it is not wrapped as an avatar.') }
  }
  return {}
}

function requiredFor(name: string): string[] {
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
