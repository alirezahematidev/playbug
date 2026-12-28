/**
 * Reading a site pattern. No zod, because the extension's content script asks this on
 * every listed page. What a pattern may look like is `sites.ts`.
 */

export const environments = ['production', 'staging', 'dev', 'local'] as const
export type Deployment = (typeof environments)[number]

export const environmentLabels: Record<Deployment, string> = {
  production: 'Production',
  staging: 'Staging',
  dev: 'Development',
  local: 'Local',
}

/** `*.shop.ir` covers `shop.ir` as well, and no port means any port: both are how Chrome reads them. */
export function siteMatches(pattern: string, url: string): boolean {
  let target: URL
  try {
    target = new URL(url)
  } catch {
    return false
  }
  if (target.protocol !== 'http:' && target.protocol !== 'https:') return false
  const [host = '', port] = pattern.split(/:(?=\d+$)/)
  const actual = target.port || (target.protocol === 'https:' ? '443' : '80')
  if (port && port !== actual) return false
  const name = target.hostname.toLowerCase()
  if (!host.startsWith('*.')) return name === host
  const apex = host.slice(2)
  return name === apex || name.endsWith(`.${apex}`)
}

const weight = ({ pattern }: { pattern: string }): number => (pattern.startsWith('*.') ? 0 : 10_000) + pattern.length

/** The most specific pattern wins: a whole host over a wildcard, a longer one over a shorter. */
export function findSite<T extends { pattern: string }>(sites: T[], url: string): T | null {
  return sites.filter(site => siteMatches(site.pattern, url)).sort((a, b) => weight(b) - weight(a))[0] ?? null
}

/** Which project a page belongs to, by the same rule across every project's sites. */
export function findPlace<P extends { sites: { pattern: string }[] }>(
  projects: P[],
  url: string,
): { project: P; site: P['sites'][number] } | null {
  const all = projects.flatMap(project => project.sites.map(site => ({ pattern: site.pattern, project, site })))
  const found = findSite(all, url)
  return found && { project: found.project, site: found.site }
}

/** The same pattern, as Chrome wants it for a content script. */
export const toMatchPatterns = (pattern: string): string[] => [`http://${pattern}/*`, `https://${pattern}/*`]
