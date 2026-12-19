import { canonicalToolName, HOST_MEDIA_NAMES } from '../open_creation/catalog.js'
import { classifyToolCall } from './risk.js'

// Work styles, not identities or credentials. Profiles can only narrow the server's toolkit.
export const profiles = {
  duet: {
    label: 'Duet',
    scope: 'All configured tools',
    instruction:
      'Plan, execute and verify the requested outcome. Report evidence and unresolved steps.',
  },
  grok: {
    label: 'Grok Bot',
    scope: 'Research, enabled web tools and read-only MCP',
    instruction:
      'Research the question. Cross-check claims and cite the sources you actually read.',
  },
  dot: {
    label: 'Dot',
    scope: 'Local media, knowledge and skills',
    instruction:
      'Direct a coherent shot list, check continuity, render and report the actual media outputs. Distinguish still animation from generated motion.',
  },
  claude: {
    label: 'Claude',
    scope: 'Development, enabled web tools and MCP, no hardware',
    instruction:
      'Inspect the workspace, plan a minimal patch, test it, and report changed files, tests and remaining risks.',
  },
} as const

export type Profile = keyof typeof profiles
export type Mode = 'plan' | 'supervised' | 'ask'
export type JobPolicy = { profile: Profile; mode: Mode; gatewayModel?: string }
export const defaultPolicy: JobPolicy = { profile: 'duet', mode: 'supervised' }

export function parsePolicy(
  profile: unknown = 'duet',
  mode: unknown = 'supervised'
): JobPolicy | null {
  if (typeof profile !== 'string' || !Object.hasOwn(profiles, profile)) return null
  if (mode !== 'plan' && mode !== 'supervised' && mode !== 'ask') return null
  return { profile: profile as Profile, mode }
}

export function permitsTool(
  policy: JobPolicy,
  name: string,
  mcpReadOnly: Record<string, string[]>
) {
  name = canonicalToolName(name)
  const reference = ['query_knowledge_base', 'read_skill', 'list_capabilities'].includes(name)
  const research = reference || ['web_search', 'browse_url'].includes(name)
  if (policy.mode === 'plan') return reference
  switch (policy.profile) {
    case 'duet':
      return true
    case 'dot':
      return (
        reference ||
        [
          'generate_image',
          'synthesize_audio',
          'analyze_image',
          'render_video',
          'generate_video',
          ...HOST_MEDIA_NAMES,
        ].includes(name)
      )
    case 'grok':
      return (
        research ||
        (name.startsWith('mcp__') && classifyToolCall(name, {}, { mcpReadOnly }).level === 'low')
      )
    case 'claude':
      return research || ['run_shell', 'execute_python'].includes(name) || name.startsWith('mcp__')
  }
}
