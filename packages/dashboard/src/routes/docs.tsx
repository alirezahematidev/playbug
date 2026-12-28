import { marked } from 'marked'
// The guides are the same files the repo ships, imported rather than copied so
// there is one source of truth and a stale doc is impossible.
import frontendGuide from '../../../../docs/frontend-guide.md?raw'
import qaGuide from '../../../../docs/qa-guide.md?raw'

const guides = { qa: qaGuide, frontend: frontendGuide }

export type GuideId = keyof typeof guides

/** Parsed once per guide, not once per render — a 200-line doc is not free. */
const rendered = new Map<GuideId, string>()

function html(id: GuideId): string {
  const cached = rendered.get(id)
  if (cached) return cached
  const next = marked
    .parse(guides[id], { async: false })
    // The guides link to each other and to deployment.md by filename, which
    // means nothing here. Unwrapping to plain text beats an anchor that lands
    // on the inbox via the SPA fallback.
    .replace(/<a href="[\w-]+\.md">(.*?)<\/a>/g, '$1')
    // Markdown has no wrapper to hang an overflow on, and the flag tables are
    // wider than a phone.
    .replaceAll('<table>', '<div class="table-scroll"><table>')
    .replaceAll('</table>', '</table></div>')
  rendered.set(id, next)
  return next
}

export function Docs({ guide }: { guide: GuideId }) {
  return (
    <article className="mx-auto max-w-3xl px-4 py-6 sm:px-6">
      <div
        className="prose"
        // oxlint-disable-next-line react/no-danger -- a repo file bundled at build time — our own text, never user input.
        dangerouslySetInnerHTML={{ __html: html(guide) }}
      />
    </article>
  )
}
