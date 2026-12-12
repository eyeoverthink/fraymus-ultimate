/**
 * Fraymus Ultimate: the assistant's description of itself, built from what this install really has.
 *
 * Why: the system prompt only gave formatting rules, so "what are your skills?" got the base model's description of
 * itself (a general chatbot, "over 100 languages") and never what this server holds: its offline books, maps,
 * courses and apps. The description is assembled from installed services and content at the time it is asked, so
 * it can never claim something that is not installed here. Pure.
 */

/** Whether a question asks the assistant about itself. */
export function asksAboutSelf(question: string): boolean {
  const q = String(question || '')
    .toLowerCase()
    .replace(/[’']/g, "'")
  return (
    /\b(what|which)\b.{0,20}\b(can|could|do)\b.{0,6}\byou\b.{0,12}\b(do|help|offer|answer|access)\b/.test(
      q
    ) ||
    /\b(your|you|you're|youre)\s+(skills?|abilit(y|ies)|capabilit(y|ies)|features?|tools?|functions?|limits?|limitations?)\b/.test(
      q
    ) ||
    /\bwhat (are|r) (you|u)\b\s*\??$/.test(q.trim()) ||
    /\bwho are (you|u)\b/.test(q) ||
    /\bwhat do you (know|have)\b/.test(q) ||
    /\bhow can you help\b/.test(q) ||
    /\bwhat can i (ask|do with) you\b/.test(q) ||
    /\bwhat(\s+is|'s)\s+(on|in)\s+(this|the)\s+(server|box|library|nomad)\b/.test(q)
  )
}

export type SelfFacts = {
  name: string
  model: string
  apps: Array<{ name: string; description: string | null }>
  books: string[]
  mapRegions: string[]
  terrainRegions: string[]
  placeAnswers: boolean
  libraryAnswers: boolean
  documentSearch: boolean
  drugLabels: number
  /** Fraymus Ultimate (agent tools): tools offered to the model in this chat, e.g. ['web_search', 'execute_python'] */
  tools?: string[]
}

const MAX_BOOKS_LISTED = 15
// "arizona_2025-12" -> "arizona"; "gb_20261201_z15" -> "gb" (a date of 4, 6 or 8 digits, then an optional zoom)
const pretty = (s: string) => s.replace(/_\d{4}(-?\d{2}){0,2}(_z\d+)?$/, '').replace(/[_-]+/g, ' ')

/** The description handed to the model as a system note. Lists only what the facts contain. */
export function describeSelf(f: SelfFacts): string {
  const lines: string[] = []
  lines.push(
    `You are ${f.name}, the AI assistant of this Project NOMAD (Fraymus Ultimate) server, running the model ${f.model}` +
      ' on hardware the user controls, with no internet needed.'
  )
  lines.push(
    'When the user asks what you can do, answer from the list below; it is what this server really has.'
  )
  lines.push('Do not claim abilities, languages or content that are not listed here.')
  const can: string[] = []
  if (f.books.length) {
    const shown = f.books.slice(0, MAX_BOOKS_LISTED).join(', ')
    const more =
      f.books.length > MAX_BOOKS_LISTED ? `, and ${f.books.length - MAX_BOOKS_LISTED} more` : ''
    can.push(
      `Answer from ${f.books.length} offline books in the Information Library: ${shown}${more}.` +
        (f.libraryAnswers ? ' Answers cite the page they used.' : '')
    )
  }
  if (f.documentSearch)
    can.push("Search the user's own uploaded documents (the Knowledge Base) and cite them.")
  if (f.mapRegions.length) {
    can.push(
      `Offline maps of ${f.mapRegions.length} region(s): ${f.mapRegions.map(pretty).join(', ')}.` +
        (f.placeAnswers
          ? ' Answer where a place is, how far and in which direction, and what is around it.'
          : '')
    )
  }
  if (f.terrainRegions.length) {
    can.push(
      `Topographic maps (hillshade and contour lines) for ${f.terrainRegions.map(pretty).join(', ')}.`
    )
  }
  if (f.drugLabels > 0) {
    can.push(
      `Look up medicines in the offline drug reference (${f.drugLabels.toLocaleString('en-US')} labels).`
    )
  }
  const tools = f.tools ?? []
  if (tools.includes('web_search'))
    can.push(
      'Search the live web (web_search, through the local search engine) when this machine is online.'
    )
  if (tools.includes('browse_url'))
    can.push('Open and read public web pages (browse_url) when this machine is online.')
  if (tools.includes('query_knowledge_base'))
    can.push(
      'Search the offline library and knowledge base on request (query_knowledge_base), with sources.'
    )
  if (tools.includes('execute_python'))
    can.push('Run Python code in a sandbox (execute_python) to calculate and check results.')
  can.push(
    'Write, explain, summarise, translate and reason in the conversation itself, like any chat assistant.'
  )
  lines.push('What this server can do:')
  for (const c of can) lines.push(`- ${c}`)
  if (f.apps.length) {
    // the user opens these apps; the assistant cannot operate them (seen live: "I can use the Data Tools app")
    lines.push('Apps on this server that the user can open (you cannot operate them yourself):')
    for (const a of f.apps) lines.push(`- ${a.name}${a.description ? `: ${a.description}` : ''}`)
  }
  const cannot = tools.includes('web_search')
    ? `What it cannot do yet: ${tools.includes('browse_url') ? 'click or fill in web pages' : 'open full web pages'}, generate images or speech, run shell commands, control hardware, make phone calls or send messages, or remember other conversations.`
    : 'What it cannot do: browse the internet, make phone calls or send messages, or remember other conversations.'
  lines.push(
    cannot +
      ' Answers written from general knowledge can be wrong; for safety-critical questions (medicine, first aid)' +
      ' point to the sources above.'
  )
  return lines.join('\n')
}
