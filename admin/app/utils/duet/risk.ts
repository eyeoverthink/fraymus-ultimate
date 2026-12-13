/**
 * Fraymus Ultimate (stage 5, Duet): how risky a tool call is. "high" calls wait for a person's approval in the Duet
 * thread; everything else runs.
 *
 * High: run_shell; hardware_bridge mqtt_publish; any MCP tool not listed as read-only for its server; anything whose
 * name says it deletes, removes, writes, sends, posts, uploads, emails or messages; anything that would send data off
 * this machine other than the read-only web tools (and those are only offered when Duet's web setting is on).
 */
import { sandboxLimits, workspaceActive } from '../agent_tools/sandbox_env.js'

export type Risk = { level: 'low' | 'high'; reason: string }

const WRITE_WORDS =
  /(delete|remove|rm\b|unlink|wipe|drop|erase|write|update|create|put|set|send|post|publish|upload|email|mail|message|notify|share|tweet|deploy|push|exec|run|kill|restart|stop|start|install)/i

export function classifyToolCall(
  name: string,
  args: Record<string, unknown>,
  opts: { mcpReadOnly?: Record<string, string[]> } = {}
): Risk {
  if (name === 'run_shell') return { level: 'high', reason: 'runs a shell command' }
  if (name === 'generate_video')
    return {
      level: 'high',
      reason: 'queues a GPU video workflow, which can continue after cancellation',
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
  if (['generate_image', 'synthesize_audio', 'render_video'].includes(name)) {
    return { level: 'low', reason: 'makes a local file' }
  }
  if (WRITE_WORDS.test(name))
    return { level: 'high', reason: 'its name says it changes or sends something' }
  // unknown tools are treated as high: a new tool has to be classified before it runs unattended
  return { level: 'high', reason: 'unclassified tool' }
}
