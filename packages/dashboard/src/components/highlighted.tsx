/** Text with what was searched for marked in it. */
export function Highlighted({ text, find }: { text: string; find?: string }) {
  if (!find) return text
  const parts: { text: string; at: number; hit: boolean }[] = []
  const lower = text.toLowerCase()
  const needle = find.toLowerCase()
  let from = 0
  for (let at = lower.indexOf(needle); at !== -1; at = lower.indexOf(needle, from)) {
    if (at > from) parts.push({ text: text.slice(from, at), at: from, hit: false })
    parts.push({ text: text.slice(at, at + needle.length), at, hit: true })
    from = at + needle.length
  }
  if (!parts.length) return text
  if (from < text.length) parts.push({ text: text.slice(from), at: from, hit: false })
  return parts.map(part => (part.hit ? <mark key={part.at}>{part.text}</mark> : <span key={part.at}>{part.text}</span>))
}
