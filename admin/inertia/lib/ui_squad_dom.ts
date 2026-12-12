/**
 * Fraymus Ultimate: browser side of the Autonomous UI Agent Squad. Reads the live DOM into the plain snapshots that
 * app/utils/agent_tools/ui_agent_squad.ts plans and audits; writes form values the way React expects.
 * The squad's own drawer ([data-ui-squad]) is never read, filled, clicked or audited.
 */
import type { AuditNode, AuditSnapshot, ClickableDescriptor, FieldDescriptor } from '../../app/utils/agent_tools/ui_agent_squad'

const refs = new Map<string, Element>()
let seq = 0
function refFor(el: Element): string {
  for (const [k, v] of refs) if (v === el) return k
  const k = 'uas-' + ++seq
  refs.set(k, el)
  return k
}
export function elementFor(ref: string | null | undefined): Element | null {
  if (!ref) return null
  const el = refs.get(ref)
  return el && el.isConnected ? el : null
}

function inSquad(el: Element): boolean {
  return Boolean(el.closest('[data-ui-squad]'))
}

export function isVisible(el: Element): boolean {
  const h = el as HTMLElement
  if (!h.isConnected) return false
  const cs = window.getComputedStyle(h)
  if (cs.display === 'none' || cs.visibility === 'hidden' || Number(cs.opacity) === 0) return false
  const r = h.getBoundingClientRect()
  return r.width > 0 && r.height > 0
}

function textOf(el: Element | null): string {
  return (el?.textContent ?? '').replace(/\s+/g, ' ').trim()
}

export function accessibleName(el: Element): string {
  const aria = el.getAttribute('aria-label')
  if (aria && aria.trim()) return aria.trim()
  const lb = el.getAttribute('aria-labelledby')
  if (lb) {
    const t = lb.split(/\s+/).map((id) => textOf(document.getElementById(id))).join(' ').trim()
    if (t) return t
  }
  const tag = el.tagName.toLowerCase()
  if (tag === 'input' || tag === 'textarea' || tag === 'select') {
    const id = el.getAttribute('id')
    if (id) {
      const l = document.querySelector('label[for="' + CSS.escape(id) + '"]')
      if (l && textOf(l)) return textOf(l)
    }
    const wrap = el.closest('label')
    if (wrap && textOf(wrap)) return textOf(wrap)
    const type = (el.getAttribute('type') || '').toLowerCase()
    if (['submit', 'button', 'reset'].includes(type)) return (el as HTMLInputElement).value || ''
    const ph = el.getAttribute('placeholder')
    if (ph && ph.trim()) return ph.trim()
  }
  if (tag === 'img') return el.getAttribute('alt') ?? ''
  const t = textOf(el)
  if (t) return t
  const img = el.querySelector('img[alt]')
  if (img && img.getAttribute('alt')) return img.getAttribute('alt') as string
  const svgTitle = el.querySelector('svg title')
  if (svgTitle && textOf(svgTitle)) return textOf(svgTitle)
  return (el.getAttribute('title') ?? '').trim()
}

export function cssPath(el: Element): string {
  const parts: string[] = []
  let cur: Element | null = el
  while (cur && cur.nodeType === 1 && parts.length < 5) {
    let p = cur.tagName.toLowerCase()
    if (cur.id) { parts.unshift(p + '#' + cur.id); break }
    const parent: Element | null = cur.parentElement
    if (parent) {
      const same = Array.from(parent.children).filter((c) => c.tagName === cur!.tagName)
      if (same.length > 1) p += ':nth-of-type(' + (same.indexOf(cur) + 1) + ')'
    }
    parts.unshift(p)
    cur = parent
  }
  return parts.join(' > ')
}

export function collectFields(): FieldDescriptor[] {
  refs.clear()
  const out: FieldDescriptor[] = []
  document.querySelectorAll('input, textarea, select, [contenteditable="true"]').forEach((el) => {
    if (inSquad(el)) return
    const tag = el.tagName.toLowerCase()
    const id = el.getAttribute('id') ?? undefined
    let label: string | undefined
    if (id) { const l = document.querySelector('label[for="' + CSS.escape(id) + '"]'); if (l) label = textOf(l) }
    if (!label) { const w = el.closest('label'); if (w) label = textOf(w) }
    out.push({
      ref: refFor(el), tag: tag === 'input' || tag === 'textarea' || tag === 'select' ? tag : 'textarea',
      type: el.getAttribute('type') ?? (tag === 'input' ? 'text' : undefined),
      label, placeholder: el.getAttribute('placeholder') ?? undefined, name: el.getAttribute('name') ?? undefined,
      ariaLabel: el.getAttribute('aria-label') ?? undefined, id,
      value: tag === 'input' || tag === 'textarea' || tag === 'select' ? (el as HTMLInputElement).value : textOf(el),
      options: tag === 'select' ? Array.from((el as HTMLSelectElement).options).map((o) => o.text) : undefined,
      visible: isVisible(el), disabled: (el as HTMLInputElement).disabled === true || el.getAttribute('aria-disabled') === 'true',
    })
  })
  return out
}

export function collectClickables(): ClickableDescriptor[] {
  const out: ClickableDescriptor[] = []
  document.querySelectorAll('button, a[href], [role="button"], [role="tab"], [role="menuitem"], input[type="submit"], input[type="button"], summary').forEach((el) => {
    if (inSquad(el)) return
    const cls = (el.getAttribute('class') ?? '').toLowerCase()
    out.push({
      ref: refFor(el), tag: el.tagName.toLowerCase(), role: el.getAttribute('role') ?? undefined, text: accessibleName(el),
      ariaLabel: el.getAttribute('aria-label') ?? undefined, title: el.getAttribute('title') ?? undefined,
      gate: el.getAttribute('data-ui-gate') ?? undefined, danger: /\b(danger|destructive|btn-danger|bg-red-\d+)\b/.test(cls),
      visible: isVisible(el), disabled: (el as HTMLButtonElement).disabled === true || el.getAttribute('aria-disabled') === 'true',
    })
  })
  return out
}

/** Writes a value through the native setter and fires input/change so React state follows. */
export function setFieldValue(el: Element, value: string): void {
  const h = el as HTMLElement
  h.focus?.()
  if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) {
    const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype
    Object.getOwnPropertyDescriptor(proto, 'value')?.set?.call(el, value)
    el.dispatchEvent(new Event('input', { bubbles: true }))
    el.dispatchEvent(new Event('change', { bubbles: true }))
  } else if (el instanceof HTMLSelectElement) {
    const opt = Array.from(el.options).find((o) => o.value === value || o.text.trim().toLowerCase() === value.trim().toLowerCase())
    Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')?.set?.call(el, opt ? opt.value : value)
    el.dispatchEvent(new Event('change', { bubbles: true }))
  } else if (h.isContentEditable) {
    h.textContent = value
    h.dispatchEvent(new Event('input', { bubbles: true }))
  }
}

export function readFieldValue(el: Element): string {
  if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement || el instanceof HTMLSelectElement) return el.value
  return textOf(el)
}

const AUDIT_SELECTOR = 'input, textarea, select, button, a, img, [role="button"], [role="link"], [role="tab"], h1, h2, h3, h4, h5, h6, table, pre, div, section, main, header, nav, aside'
const MAX_NODES = 4000

export function collectAuditSnapshot(): AuditSnapshot {
  const nodes: AuditNode[] = []
  let truncated = false
  const vw = document.documentElement.clientWidth || window.innerWidth
  for (const el of Array.from(document.querySelectorAll(AUDIT_SELECTOR))) {
    if (inSquad(el)) continue
    const tag = el.tagName.toLowerCase()
    const isBlock = ['div', 'section', 'main', 'header', 'nav', 'aside', 'table', 'pre'].includes(tag)
    const r = (el as HTMLElement).getBoundingClientRect()
    if (isBlock && r.right <= vw + 1) continue // blocks only matter as overflow offenders
    if (nodes.length >= MAX_NODES) { truncated = true; break }
    const visible = isVisible(el)
    const parent = el.parentElement
    const inlineText = tag === 'a' && Boolean(parent && textOf(parent).length > textOf(el).length + 20) && window.getComputedStyle(el).display === 'inline'
    const img = el as HTMLImageElement
    nodes.push({
      ref: refFor(el), selector: cssPath(el), tag, role: el.getAttribute('role') ?? undefined,
      type: tag === 'input' ? (el.getAttribute('type') ?? 'text').toLowerCase() : undefined,
      accessibleName: isBlock ? undefined : accessibleName(el), text: textOf(el).slice(0, 80),
      alt: tag === 'img' ? el.getAttribute('alt') : undefined, src: tag === 'img' ? img.currentSrc || img.src : undefined,
      imgComplete: tag === 'img' ? img.complete : undefined, imgNaturalWidth: tag === 'img' ? img.naturalWidth : undefined,
      width: r.width, height: r.height, right: r.right + window.scrollX, visible, inlineText,
      headingLevel: /^h[1-6]$/.test(tag) ? Number(tag[1]) : undefined,
    })
  }
  return { url: window.location.pathname + window.location.search, viewportWidth: vw, scrollWidth: document.documentElement.scrollWidth, nodes, truncated, at: new Date().toISOString() }
}

export function flash(el: Element): void {
  const h = el as HTMLElement
  const prev = h.style.outline
  h.style.outline = '3px solid #d4a017'
  h.scrollIntoView?.({ block: 'center', behavior: 'smooth' })
  window.setTimeout(() => { h.style.outline = prev }, 1400)
}
