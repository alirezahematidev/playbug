/** Structural types only — the plugin must not drag vite into dependencies. */
interface HtmlTag {
  tag: string
  attrs?: Record<string, string>
  children?: string
  injectTo: 'head-prepend'
}

interface VitePluginLike {
  name: string
  apply?: 'serve' | 'build'
  transformIndexHtml: { order: 'pre'; handler: () => HtmlTag[] }
}

export interface PlaybugOptions {
  /** Where the Playbug server is reachable. Default: http://localhost:4477 */
  server?: string
  /**
   * This project's upload key, from Settings → Projects. It goes into the page, so it
   * is not a secret: it can send recordings from the project's own sites and no more.
   * Replay links open without one.
   */
  key?: string
  /** Build or commit id, shown on every session recorded from this build. */
  build?: string
  /** Restrict injection to `vite dev` or `vite build`. Default: both. */
  apply?: 'serve' | 'build'
}

/**
 * Injects the agent as the first script in <head>. Ordering matters: it has to
 * patch fetch before the app fires its first request, or the session misses it.
 */
export default function playbug(options: PlaybugOptions = {}): VitePluginLike {
  const server = (options.server ?? 'http://localhost:4477').replace(/\/$/, '')
  return {
    name: 'playbug',
    ...(options.apply ? { apply: options.apply } : {}),
    transformIndexHtml: {
      order: 'pre',
      handler: (): HtmlTag[] => [
        {
          tag: 'script',
          children: `window.__PLAYBUG__=${JSON.stringify({ server, key: options.key, build: options.build })}`,
          injectTo: 'head-prepend',
        },
        { tag: 'script', attrs: { src: `${server}/b.js` }, injectTo: 'head-prepend' },
      ],
    },
  }
}
