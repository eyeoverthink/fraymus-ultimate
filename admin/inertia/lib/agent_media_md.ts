/**
 * Fraymus Ultimate (agent tools, stage 3): the server appends generated images and audio under an answer itself.
 * Models sometimes paste the same file into their text as well, often with an invented host
 * ("http://localhost:8000/api/agent-media/…"), which shows a broken or duplicate picture. Keep one copy of each file,
 * the last one (the server's), and drop pasted copies.
 */
const MEDIA_MD =
  /(!?)\[([^\]]*)\]\(\s*((?:https?:\/\/[^\s)/]+)?\/api\/agent-media\/([\w-]+\.(?:png|jpg|webp|wav|mp4)))\s*\)/g

export function dedupeAgentMedia(markdown: string): string {
  const matches = [...markdown.matchAll(MEDIA_MD)]
  if (matches.length === 0) return markdown
  const lastIndexOf = new Map<string, number>()
  for (const m of matches) {
    if (!/^https?:/.test(m[3])) lastIndexOf.set(m[4], m.index!)
  }
  let out = ''
  let pos = 0
  for (const m of matches) {
    const keep = lastIndexOf.get(m[4]) === m.index
    out += markdown.slice(pos, m.index)
    if (keep) out += m[0]
    else if (!lastIndexOf.has(m[4]))
      out += m[0].replace(/https?:\/\/[^\s)/]+(?=\/api\/agent-media\/)/, '')
    pos = m.index! + m[0].length
  }
  return (out + markdown.slice(pos)).replace(/\n{3,}/g, '\n\n').trim()
}
