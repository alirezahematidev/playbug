import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

/**
 * Whether the words can be read, measured. A palette is retuned by eye, and the pairing that
 * goes under is always the one nobody opened: small grey words on a hovered row, in light.
 */
const css = readFileSync(new URL('theme.css', import.meta.url), 'utf8')
const colours = new Map(
  [...css.matchAll(/--([\w-]+): light-dark\((#[0-9a-f]{6}), (#[0-9a-f]{6})\);/g)].map(
    ([, name, light, dark]) => [name as string, [light, dark] as [string, string]] as const,
  ),
)

const luminance = (hex: string): number => {
  const value = Number.parseInt(hex.slice(1), 16)
  const [r, g, b] = [value >> 16, (value >> 8) & 255, value & 255].map(channel => {
    const c = channel / 255
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4
  }) as [number, number, number]
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}
const contrast = (a: string, b: string): number => {
  const [dark, light] = [luminance(a), luminance(b)].sort((x, y) => x - y) as [number, number]
  return (light + 0.05) / (dark + 0.05)
}

const grounds = ['canvas', 'surface', 'surface-raised', 'surface-sunken', 'surface-hover']
const words = ['text', 'text-muted', 'text-subtle', 'accent', 'mark-ink', 'leaf', 'danger', 'warning', 'info']
const pairs: [string, string][] = [
  ...words.flatMap(word => grounds.map((ground): [string, string] => [word, ground])),
  ...['accent', 'leaf', 'danger', 'warning', 'info'].flatMap((tone): [string, string][] => [
    [tone, `${tone}-wash`],
    ['text', `${tone}-wash`],
    ['text-muted', `${tone}-wash`],
  ]),
  ['mark-ink', 'mark-wash'],
  ['accent-hover', 'surface'],
  ['accent-contrast', 'accent-fill'],
  ['accent-contrast', 'accent-fill-hover'],
]

describe.each([
  ['light', 0],
  ['dark', 1],
] as const)('the %s theme', (_, theme) => {
  it('has words that can be read on everything they are put on', () => {
    const low = pairs
      .map(([word, ground]) => {
        const [front, back] = [colours.get(word)?.[theme], colours.get(ground)?.[theme]]
        if (!front || !back) return `${word} on ${ground}: no such colour`
        const ratio = contrast(front, back)
        return ratio < 4.5 ? `${word} on ${ground}: ${ratio.toFixed(2)}` : null
      })
      .filter(Boolean)
    expect(low).toEqual([])
  })
})
