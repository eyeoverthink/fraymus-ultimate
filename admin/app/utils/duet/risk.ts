/**
 * Fraymus Ultimate (stage 5, Duet): how risky a tool call is. "high" calls wait for a person's approval in the Duet
 * thread; everything else runs.
 *
 * High: run_shell; hardware_bridge mqtt_publish; any MCP tool not listed as read-only for its server; anything whose
 * name says it deletes, removes, writes, sends, posts, uploads, emails or messages; anything that would send data off
 * this machine other than the read-only web tools (and those are only offered when Duet's web setting is on).
 */
import { sandboxLimits, workspaceActive } from '../agent_tools/sandbox_env.js'
import { canonicalToolName } from '../open_creation/catalog.js'
import { creationPath } from '../open_creation/path.js'

export type Risk = { level: 'low' | 'high'; reason: string }

const WRITE_WORDS =
  /(delete|remove|rm\b|unlink|wipe|drop|erase|write|update|create|put|set|send|post|publish|upload|email|mail|message|notify|share|tweet|deploy|push|exec|run|kill|restart|stop|start|install)/i

export function classifyToolCall(
  name: string,
  args: Record<string, unknown>,
  opts: { mcpReadOnly?: Record<string, string[]> } = {}
): Risk {
  name = canonicalToolName(name)
  if (name === 'run_shell') return { level: 'high', reason: 'runs a shell command' }
  if (name === 'execute_shell') return { level: 'high', reason: 'runs a command on this computer' }
  if (name === 'generate_video' || name === 'image_to_video' || name === 'reference_to_video')
    return {
      level: 'high',
      reason:
        name === 'generate_video' && creationPath() !== 'host'
          ? 'queues a GPU video workflow, which can continue after cancellation'
          : 'starts a host video turn on this computer',
    }
  if (['image_gen', 'image_edit', 'image_generation', 'avatarGeneration:generate'].includes(name)) {
    return { level: 'high', reason: 'sends the prompt to a signed-in image tool on this computer' }
  }
  if (name === 'generate_image') {
    return creationPath() === 'host'
      ? { level: 'high', reason: 'sends the prompt to a signed-in image tool on this computer' }
      : { level: 'low', reason: 'makes a local file' }
  }
  if (
    name.startsWith('computer.') ||
    name.startsWith('browser.') ||
    name.startsWith('emulator.') ||
    name.startsWith('browser_')
  ) {
    const inventory = ['computer.capabilities', 'computer.permissionsStatus', 'emulator.list', 'emulator.devices']
    if (inventory.includes(name)) return { level: 'low', reason: 'reads this computer' }
    const screen = [
      'computer.listApps',
      'computer.listWindows',
      'computer.getAppState',
      'computer.wait',
      'browser.snapshot',
      'browser.screenshot',
      'browser_screenshot',
    ]
    if (screen.includes(name)) return { level: 'high', reason: 'reads an application or a logged-in browser on this computer' }
    return { level: 'high', reason: 'controls this computer' }
  }
  if (name === 'execute_python' && (workspaceActive() || sandboxLimits().network !== 'none'))
    return { level: 'high', reason: 'runs Python with workspace or network access' }
  if (name === 'hardware_bridge') {
    const action = String(args.action ?? 'detect')
    if (action === 'mqtt_publish')
      return { level: 'high', reason: 'publishes an MQTT message (can move hardware)' }
    return { level: 'low', reason: 'reads hardware state' }
  }
  const mcp = /^mcp__([A-Za-z0-9_-]+)__(.+)$/.exec(name)
  if (mcp) {
    const readOnly = opts.mcpReadOnly?.[mcp[1]] ?? []
    if (readOnly.includes(mcp[2])) return { level: 'low', reason: 'MCP tool marked read-only' }
    return { level: 'high', reason: `MCP tool "${mcp[2]}" on "${mcp[1]}" is not marked read-only` }
  }
  if (
    [
      'web_search',
      'browse_url',
      'query_knowledge_base',
      'read_skill',
      'list_capabilities',
      'execute_python',
      'analyze_image',
    ].includes(name)
  ) {
    return { level: 'low', reason: 'reads or computes in a sandbox' }
  }
  if (name === 'synthesize_audio') {
    return { level: 'low', reason: 'makes a local file' }
  }
  if (name === 'render_video') {
    return creationPath() === 'host'
      ? { level: 'high', reason: 'draws pictures with a signed-in image tool on this computer' }
      : { level: 'low', reason: 'makes a local file' }
  }
  if (WRITE_WORDS.test(name))
    return { level: 'high', reason: 'its name says it changes or sends something' }
  // unknown tools are treated as high: a new tool has to be classified before it runs unattended
  return { level: 'high', reason: 'unclassified tool' }
}
