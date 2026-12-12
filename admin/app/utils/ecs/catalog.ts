/**
 * FRAYMUS ECS Registry (patch 19): the atomic component catalog and the stackable entity blueprints.
 *
 * Clean-room Fraymus code. An entity is nothing but a set of components; a component only DESCRIBES a capability (its
 * operations, the PermissionGrant scopes they need, their side-effect class and the existing service it binds to). No
 * component launches a browser, scraper or model in this patch: execution is planned and gated, never performed here.
 * comp.gate (the SVA safety gate) is attached to every entity and cannot be removed.
 */
import type { PermissionScope } from '../fraymus_mirror/skill_contract.js'

/** none = no side effect | write = local state/artifacts | outward = leaves the box (network, publish) | destructive = exec or irreversible */
export type EffectClass = 'none' | 'write' | 'outward' | 'destructive'
export const EFFECT_CLASSES: readonly EffectClass[] = ['none', 'write', 'outward', 'destructive']

export type ComponentOp = { name: string; effect: EffectClass; scopes: PermissionScope[]; description: string }
export type EcsComponent = {
  id: `comp.${string}`
  title: string
  description: string
  ops: ComponentOp[]
  /** every one of these must also be on the entity */
  requires?: string[]
  /** at least one of these must also be on the entity */
  requiresAny?: string[]
  /** the existing Fraymus service this component describes (Mirror skill id or agent tool); never invoked by the ECS */
  binding: string
  alwaysOn?: boolean
}

const op = (name: string, effect: EffectClass, scopes: PermissionScope[], description: string): ComponentOp => ({ name, effect, scopes, description })

export const GATE_ID = 'comp.gate'

export const COMPONENTS: readonly EcsComponent[] = [
  { id: 'comp.gate', title: 'SVA safety gate', alwaysOn: true, binding: 'fraymus_mirror: skill_contract.grantProblem + agent_tools/action_guard.ConfirmationGate + receipts.ReceiptChain',
    description: 'Always attached, never removable. Every side-effect operation of every other component passes through it: signed PermissionGrant, human confirmation for outward/destructive effects, SHA-256 receipt.',
    ops: [op('check', 'none', [], 'Evaluate an action against the grant and confirmation rules')] },
  { id: 'comp.browser', title: 'Browser', binding: 'mirror browser_use.action / agent_tools/browse_url',
    description: 'Open and read web pages through the sandboxed page reader.',
    ops: [op('open', 'outward', ['browser', 'network'], 'Open a URL'), op('read', 'outward', ['browser', 'network'], 'Read the text of an open page')] },
  { id: 'comp.capture', title: 'Capture', binding: 'mirror browser_use.action (screenshot)', requires: ['comp.browser'],
    description: 'Screenshots and page snapshots saved as local artifacts.',
    ops: [op('screenshot', 'write', ['browser', 'write'], 'Save a screenshot of the open page')] },
  { id: 'comp.scraper', title: 'Scraper', binding: 'agent_tools/browse_url (private/metadata addresses refused)',
    description: 'Structured extraction (text, links, tables) from fetched pages.',
    ops: [op('extract', 'outward', ['network', 'read'], 'Fetch a page and extract structured fields')] },
  { id: 'comp.stealth', title: 'Low-footprint crawl profile', binding: 'policy only (no service)', requiresAny: ['comp.browser', 'comp.scraper'],
    description: 'Polite pacing for browser/scraper work: rate limit, robots.txt respected, honest user agent, no fingerprint spoofing or bot-detection evasion.',
    ops: [op('profile', 'none', [], 'Report the crawl pacing profile applied to browser and scraper operations')] },
  { id: 'comp.ocr', title: 'OCR', binding: 'agent_tools/analyze_image (local vision model)',
    description: 'Read text out of images and captures with the local vision model.',
    ops: [op('read_text', 'none', ['read', 'gpu'], 'Extract text from an image or capture')] },
  { id: 'comp.search', title: 'Web search', binding: 'agent_tools/web_search (self-hosted SearXNG)',
    description: 'Search the web through the self-hosted SearXNG.',
    ops: [op('query', 'outward', ['network', 'read'], 'Run a search query')] },
  { id: 'comp.research', title: 'Deep research', binding: 'mirror research_rag.deep_research', requires: ['comp.search'],
    description: 'Plan, search, read full pages and write a cited report.',
    ops: [op('deep_research', 'outward', ['network', 'read'], 'Produce a cited report on a question')] },
  { id: 'comp.audit', title: 'UX audit', binding: 'agent_tools/ui_agent_squad.auditSnapshot',
    description: 'Deterministic UX/accessibility audit of a page snapshot (7 rules, SHA-256 report hash).',
    ops: [op('ux_audit', 'none', ['read'], 'Audit a page snapshot')] },
  { id: 'comp.dataset', title: 'Dataset forge', binding: 'mirror dataset_forge.register',
    description: 'Register harvested material as a dataset, addressed by content hash.',
    ops: [op('register', 'write', ['write'], 'Register a dataset (PDF/CSV/JSON)')] },
  { id: 'comp.workflow', title: 'Workflow', binding: 'agent_tools/ui_agent_squad planner + durable tasks',
    description: 'Plan multi-step work deterministically and record step progress.',
    ops: [op('plan', 'none', ['read'], 'Plan the steps of a task'), op('run_step', 'write', ['write'], 'Record/advance one planned step')] },
  { id: 'comp.imagegen', title: 'Image generation', binding: 'agent_tools/generate_image (ComfyUI relay)',
    description: 'Generate images on the local GPU.',
    ops: [op('generate', 'write', ['gpu', 'write'], 'Generate an image from a prompt')] },
  { id: 'comp.remix', title: 'Visual remix', binding: 'mirror media_studio.generate (ffmpeg, provenance required)', requiresAny: ['comp.capture', 'comp.imagegen'],
    description: 'Transform captured or generated visuals (crop, collage, video) with provenance.',
    ops: [op('transform', 'write', ['write'], 'Transform visuals into a new artifact')] },
  { id: 'comp.sandbox', title: 'Sandbox exec', binding: 'mirror sandbox_exec.run (signed SVA handoff)',
    description: 'Run code in the SVA sandbox (no network unless granted, resource-limited).',
    ops: [op('run', 'destructive', ['exec'], 'Run a script in the sandbox')] },
  { id: 'comp.repo', title: 'Repository ops', binding: 'Maestro github-ops skill (scoped gh)', requires: ['comp.sandbox'],
    description: 'Branches and pull requests on allowed repositories; merging stays a human action.',
    ops: [op('push_branch', 'outward', ['network', 'write'], 'Push a work branch'), op('open_pr', 'outward', ['network', 'write'], 'Open a pull request'), op('force_push', 'destructive', ['network', 'write'], 'Force-push a branch')] },
]

export type EcsBlueprint = { id: `@${string}`; description: string; extends?: string[]; components: string[] }

/** Stackable: a blueprint is its own components plus everything it extends (transitively), plus comp.gate. */
export const BLUEPRINTS: readonly EcsBlueprint[] = [
  { id: '@Photographer', description: 'Opens pages, captures them and reads text out of the captures.', components: ['comp.browser', 'comp.capture', 'comp.ocr'] },
  { id: '@UXAuditor', description: 'Captures views and runs the deterministic UX audit on them.', components: ['comp.browser', 'comp.capture', 'comp.audit'] },
  { id: '@DatasetHarvester', description: 'Politely scrapes and OCRs sources into content-hashed datasets.', components: ['comp.scraper', 'comp.stealth', 'comp.ocr', 'comp.dataset'] },
  { id: '@WorkflowOperator', description: 'Plans multi-step work and runs the steps in the sandbox.', components: ['comp.browser', 'comp.workflow', 'comp.sandbox'] },
  { id: '@DeepResearcher', description: 'Searches, reads full pages politely and writes cited reports.', components: ['comp.search', 'comp.research', 'comp.scraper', 'comp.stealth'] },
  { id: '@VisualRemixer', description: 'A @Photographer that also generates and remixes visuals.', extends: ['@Photographer'], components: ['comp.imagegen', 'comp.remix'] },
  { id: '@OuroborosBuilder', description: 'Builds on itself: plans, runs tests in the sandbox, audits the UI and opens PRs (a human merges).', extends: ['@WorkflowOperator', '@UXAuditor'], components: ['comp.repo'] },
]

export function getComponent(id: string): EcsComponent | undefined {
  return COMPONENTS.find((c) => c.id === id)
}

export function getBlueprint(id: string): EcsBlueprint | undefined {
  const want = id.startsWith('@') ? id : '@' + id
  return BLUEPRINTS.find((b) => b.id.toLowerCase() === want.toLowerCase())
}
