import { z } from 'zod'
import { environments } from './match.js'

export * from './match.js'

/**
 * Where Playbug is allowed to record. A site is a host pattern with the environment it
 * serves, so nothing has to guess "staging" from a host name. The extension, the
 * server and the settings screen all read patterns through this file: three opinions
 * about whether a page is listed is how a recording gets made and then refused.
 */

export const deploymentSchema = z.enum(environments)

const HOST = /^(\*\.)?([a-z0-9_]([a-z0-9_-]*[a-z0-9_])?)(\.[a-z0-9_]([a-z0-9_-]*[a-z0-9_])?)*(:\d{1,5})?$/

/**
 * What somebody typed, as a pattern: `https://Staging.Shop.ir/cart` is
 * `staging.shop.ir`. Null when it is not a host. `*` alone is refused, because
 * recording everywhere is the thing an allowlist exists to prevent.
 */
export function normaliseSite(input: string): string | null {
  const host = input
    .trim()
    .toLowerCase()
    // Only the schemes a page can be recorded on: `chrome://settings` is not a host.
    .replace(/^(https?|\*):\/\//, '')
    .replace(/[/?#].*$/, '')
  if (!HOST.test(host)) return null
  // `*.ir` would list a whole country.
  if (host.startsWith('*.') && !host.slice(2).includes('.')) return null
  return host
}

export const siteSchema = z.object({
  pattern: z.string().transform((value, context) => {
    const pattern = normaliseSite(value)
    if (pattern) return pattern
    context.addIssue({ code: 'custom', message: `"${value}" is not a site. Use a host such as staging.shop.com` })
    return z.NEVER
  }),
  environment: deploymentSchema,
})
export type Site = z.infer<typeof siteSchema>
