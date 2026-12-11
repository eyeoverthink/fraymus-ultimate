/**
 * Fraymus Ultimate (Maestro): tool-call healing for local models (Ollama).
 *
 * Clean-room behavioral equivalent of Unsloth Studio's tool healing (no code copied): small local models often
 * produce a tool call that is almost right. Before dispatch we repair:
 *   - arguments as a JSON string, double-encoded JSON, JSON in ```json fences, trailing commas, single quotes,
 *     Python literals (True/False/None), and {"arguments": {...}} / {"parameters": {...}} wrappers
 *   - argument keys that differ only in case / '-' vs '_' from the schema; values whose type is off
 *     ("5" for an integer, "true" for a boolean, 5 for a string, a JSON-string array)
 *   - a tool name with a "functions." / "tools." prefix, different case, or '-' for '_'
 *   - a tool call the model wrote as TEXT instead of through the tool interface: <tool_call>{...}</tool_call>,
 *     <function=name>{...}</function>, a ```json {"name": ..., "arguments": ...}``` block, or a whole reply that is
 *     just that JSON object. Only names of tools offered in this chat are ever promoted.
 * Everything is pure and returns what it changed, so the loop can show a "healed" note.
 */

export type ToolSchema = {
  function: { name: string; parameters?: { properties?: Record<string, any>; required?: string[] } }
}
export type HealedCall = { name: string; arguments: unknown }

function stripFences(s: string): string {
  const m = /^\s*```[\w-]*\s*\n?([\s\S]*?)\n?```\s*$/.exec(s)
  return (m ? m[1] : s).trim()
}

/** Try progressively looser repairs of a JSON-ish string. */
export function lenientJson(raw: string): unknown {
  let s = stripFences(raw)
  const attempts: Array<(x: string) => string> = [
    (x) => x,
    (x) => x.replace(/,\s*([}\]])/g, '$1'),
    (x) =>
      x
        .replace(/,\s*([}\]])/g, '$1')
        .replace(/\bTrue\b/g, 'true')
        .replace(/\bFalse\b/g, 'false')
        .replace(/\bNone\b/g, 'null'),
    (x) =>
      x
        .replace(/,\s*([}\]])/g, '$1')
        .replace(/\bTrue\b/g, 'true')
        .replace(/\bFalse\b/g, 'false')
        .replace(/\bNone\b/g, 'null')
        .replace(/'((?:\\'|[^'])*)'/g, (_m, g) => JSON.stringify(String(g).replace(/\\'/g, "'")))
        .replace(/([{,]\s*)([A-Za-z_][\w-]*)\s*:/g, '$1"$2":'),
  ]
  for (const fix of attempts) {
    try {
      let v: unknown = JSON.parse(fix(s))
      if (typeof v === 'string' && /^\s*[{[]/.test(v)) v = lenientJson(v) // double-encoded
      return v
    } catch {
      /* next */
    }
  }
  const brace = s.indexOf('{')
  const last = s.lastIndexOf('}')
  if (brace >= 0 && last > brace && (brace > 0 || last < s.length - 1)) return lenientJson(s.slice(brace, last + 1))
  throw new Error('not JSON')
}

const keyNorm = (k: string) => k.toLowerCase().replace(/[-\s]/g, '_')

function coerce(v: unknown, spec: any): unknown {
  const t = spec?.type
  if (t === 'integer' || t === 'number') {
    if (typeof v === 'string' && v.trim() !== '' && Number.isFinite(Number(v)))
      return t === 'integer' ? Math.trunc(Number(v)) : Number(v)
  } else if (t === 'boolean') {
    if (typeof v === 'string' && /^(true|false|yes|no|1|0)$/i.test(v.trim())) return /^(true|yes|1)$/i.test(v.trim())
    if (typeof v === 'number') return v !== 0
  } else if (t === 'string') {
    if (typeof v === 'number' || typeof v === 'boolean') return String(v)
    if (v && typeof v === 'object') return JSON.stringify(v)
  } else if (t === 'array') {
    if (typeof v === 'string') {
      try {
        const a = lenientJson(v)
        if (Array.isArray(a)) return a
      } catch {
        /* keep */
      }
      return [v]
    }
  } else if (t === 'object' && typeof v === 'string') {
    try {
      const o = lenientJson(v)
      if (o && typeof o === 'object' && !Array.isArray(o)) return o
    } catch {
      /* keep */
    }
  }
  return v
}

/** Repair raw arguments against the tool's schema. Never throws; unusable input becomes {}. */
export function healToolArguments(
  raw: unknown,
  schema?: ToolSchema
): { args: Record<string, unknown>; fixes: string[] } {
  const fixes: string[] = []
  let v: unknown = raw
  if (typeof v === 'string') {
    if (!v.trim()) return { args: {}, fixes }
    try {
      const strict = (() => {
        try {
          return JSON.parse(v as string)
        } catch {
          return undefined
        }
      })()
      v = strict !== undefined && typeof strict !== 'string' ? strict : lenientJson(v as string)
      fixes.push(strict !== undefined && typeof strict !== 'string' ? 'parsed string arguments' : 'repaired malformed JSON arguments')
    } catch {
      const props = schema?.function.parameters?.properties ?? {}
      const req = schema?.function.parameters?.required ?? Object.keys(props)
      if (req.length === 1 && props[req[0]]?.type === 'string') {
        fixes.push(`used the raw text as "${req[0]}"`)
        return { args: { [req[0]]: raw as string }, fixes }
      }
      return { args: {}, fixes: ['unparseable arguments dropped'] }
    }
  }
  if (!v || typeof v !== 'object' || Array.isArray(v)) return { args: {}, fixes }
  let args = v as Record<string, unknown>
  const props: Record<string, any> = schema?.function.parameters?.properties ?? {}
  for (const wrap of ['arguments', 'parameters', 'args', 'input']) {
    const inner = args[wrap]
    if (Object.keys(args).every((k) => k === wrap || k === 'name') && !(wrap in props)) {
      const iv = typeof inner === 'string' ? (() => { try { return lenientJson(inner) } catch { return null } })() : inner
      if (iv && typeof iv === 'object' && !Array.isArray(iv)) {
        args = iv as Record<string, unknown>
        fixes.push(`unwrapped "${wrap}"`)
        break
      }
    }
  }
  if (!Object.keys(props).length) return { args, fixes }
  const out: Record<string, unknown> = {}
  for (const [k, val] of Object.entries(args)) {
    let key = k
    if (!(k in props)) {
      const match = Object.keys(props).find((p) => keyNorm(p) === keyNorm(k))
      if (match) {
        key = match
        fixes.push(`renamed "${k}" to "${match}"`)
      }
    }
    const c = key in props ? coerce(val, props[key]) : val
    if (c !== val) fixes.push(`coerced "${key}" to ${props[key].type}`)
    out[key] = c
  }
  return { args: out, fixes }
}

/** Map a near-miss tool name onto one of the offered tools; null when nothing matches. */
export function healToolName(name: string, known: string[]): string | null {
  if (known.includes(name)) return name
  const n = String(name ?? '')
    .trim()
    .replace(/^(functions|function|tools|tool|default_api)[.:]/i, '')
    .replace(/[-\s]/g, '_')
  const hit = known.find((k) => k === n) ?? known.find((k) => k.toLowerCase() === n.toLowerCase())
  return hit ?? null
}

/** Tool calls the model wrote into its text. Returns [] unless every found call names an offered tool. */
export function extractTextToolCalls(content: string, known: string[]): HealedCall[] {
  const text = String(content ?? '').replace(/<think>[\s\S]*?(<\/think>|$)/g, '')
  const blobs: Array<{ name?: string; body: string }> = []
  for (const m of text.matchAll(/<tool_call>\s*([\s\S]*?)\s*<\/tool_call>/g)) blobs.push({ body: m[1] })
  for (const m of text.matchAll(/<function=([\w.-]+)>\s*([\s\S]*?)\s*<\/function>/g)) blobs.push({ name: m[1], body: m[2] })
  if (!blobs.length)
    for (const m of text.matchAll(/```(?:json|tool_call|tool)?\s*\n?(\{[\s\S]*?\})\s*```/g)) blobs.push({ body: m[1] })
  if (!blobs.length && /^\s*\{[\s\S]*\}\s*$/.test(text)) blobs.push({ body: text })
  const calls: HealedCall[] = []
  for (const b of blobs) {
    let obj: any
    try {
      obj = lenientJson(b.body)
    } catch {
      if (!b.name) continue
      obj = {}
    }
    if (Array.isArray(obj)) obj = obj[0]
    if (!obj || typeof obj !== 'object') continue
    const fn = obj.function && typeof obj.function === 'object' ? obj.function : obj
    const rawName = b.name ?? fn.name ?? fn.tool ?? fn.tool_name
    if (typeof rawName !== 'string') continue
    const name = healToolName(rawName, known)
    if (!name) return []
    const args = b.name ? obj : (fn.arguments ?? fn.parameters ?? fn.args ?? {})
    calls.push({ name, arguments: args })
  }
  return calls
}
