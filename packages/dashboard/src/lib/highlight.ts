import type { HighlighterCore } from 'shiki/core'

/**
 * Shiki, loaded once and lazily. Only the grammars we actually render are
 * bundled — the full bundle is several megabytes and we show JSON and stack
 * traces, not a language server.
 *
 * The engine and core are imported here rather than at the top of the file: as
 * static imports they landed in the entry chunk, so every visit to the inbox
 * downloaded a syntax highlighter before rendering a list of rows that has no
 * code on it. The grammars and the wasm were already split; the core was not, and
 * it is the larger half. `type` only above, which erases.
 */
let promise: Promise<HighlighterCore> | null = null

export function highlighter(): Promise<HighlighterCore> {
  promise ??= (async () => {
    const [{ createHighlighterCore }, { createOnigurumaEngine }] = await Promise.all([
      import('shiki/core'),
      import('shiki/engine/oniguruma'),
    ])
    return createHighlighterCore({
      themes: [import('shiki/themes/github-light-default.mjs'), import('shiki/themes/github-dark-default.mjs')],
      langs: [
        import('shiki/langs/json.mjs'),
        import('shiki/langs/javascript.mjs'),
        import('shiki/langs/html.mjs'),
        import('shiki/langs/bash.mjs'),
        import('shiki/langs/typescript.mjs'),
      ],
      engine: createOnigurumaEngine(import('shiki/wasm')),
    })
  })()
  return promise
}

export async function highlight(code: string, lang: string): Promise<string> {
  const shiki = await highlighter()
  const supported = shiki.getLoadedLanguages()
  return shiki.codeToHtml(code, {
    lang: supported.includes(lang) ? lang : 'text',
    themes: { light: 'github-light-default', dark: 'github-dark-default' },
    defaultColor: 'light-dark()',
  })
}
