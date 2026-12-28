import { isAsset } from './assets.js'
import type { Exchange } from './capsule.js'
import { brief, type Json, parseJson, walkJson } from './json.js'
import { broke } from './network.js'

/**
 * Where the words on a screen came from.
 *
 * "The price is wrong" starts an hour of reading code to find out which request holds the
 * price. The recording has the page and every answer it was given, so the question can be
 * asked of the page itself: point at the price, and be told the field.
 *
 * A page rarely prints a value as it arrived. 1200 is "$12.00", or "۱٬۲۰۰ تومان", or the second
 * half of a sentence. So this reads what a person would, and says how it matched: an exact
 * string is an answer, and a number that is a hundred times smaller is a good guess.
 */
export interface Origin {
  exchangeId: string
  path: string
  value: Json
  how: 'same' | 'part' | 'number' | 'scaled' | 'date'
  /** 0 to 100. Under 40 it is a coincidence as often as not. */
  score: number
}

/** Persian and Arabic digits are digits. */
const latin = (text: string): string =>
  text
    .replace(/[۰-۹]/g, digit => String(digit.charCodeAt(0) - 0x06f0))
    .replace(/[٠-٩]/g, digit => String(digit.charCodeAt(0) - 0x0660))
    .replaceAll('٬', ',')
    .replaceAll('٫', '.')
/** What two people would call the same words. The marks are for the eye: half-spaces and direction. */
const plain = (text: string): string =>
  latin(text)
    // oxlint-disable-next-line no-misleading-character-class -- each one is dropped by itself, wherever it stands.
    .replace(/[\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase()

/** Every number somebody could read in this text, whichever way it groups its thousands. */
function numbersIn(text: string): number[] {
  const found = new Set<number>()
  for (const [raw] of text.matchAll(/\d[\d.,]*/g)) {
    const digits = raw.replace(/[.,]+$/, '')
    found.add(Number(digits.replaceAll(',', '')))
    // 1.200,50 and 1.200 are how half of Europe writes it.
    if (/^\d{1,3}(\.\d{3})+(,\d+)?$/.test(digits)) found.add(Number(digits.replaceAll('.', '').replace(',', '.')))
  }
  return [...found].filter(Number.isFinite)
}

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec']

/** An ISO date in the answer, and the same day written for a person. */
function sameDay(text: string, value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}/.test(value)) return false
  const [year, month, day] = value.slice(0, 10).split('-').map(Number) as [number, number, number]
  const numbers = numbersIn(text.replace(/[/.-]/g, ' '))
  const named = text.includes(MONTHS[month - 1] ?? '\0')
  return numbers.includes(day) && (named || (numbers.includes(month) && numbers.includes(year)))
}

interface Reading {
  text: string
  numbers: number[]
}
const read = (text: string): Reading => {
  const words = plain(text)
  return { text: words, numbers: numbersIn(words) }
}

function match({ text, numbers }: Reading, value: Json): Pick<Origin, 'how' | 'score'> | null {
  if (typeof value === 'string') {
    const said = plain(value)
    if (!said) return null
    if (said === text) return { how: 'same', score: 100 }
    if (said.length >= 3 && text.includes(said)) {
      return { how: 'part', score: 45 + 45 * (said.length / text.length) }
    }
    // Cut short on the screen, or one line out of a longer one.
    const shown = text.replace(/(…|\.\.\.)$/, '')
    if (shown.length >= 6 && said.includes(shown)) return { how: 'part', score: 35 + 45 * (shown.length / said.length) }
    if (sameDay(text, value)) return { how: 'date', score: 60 }
    // "1200" is a number to everybody but the serialiser.
    if (/^-?\d+(\.\d+)?$/.test(said)) return match({ text, numbers }, Number(said))
    return null
  }
  if (typeof value !== 'number') return null
  const size = Math.abs(value)
  // A 3 is on every page. 48,213 is not.
  const telling = String(size).replace('.', '').length
  const sure = telling >= 4 ? 1 : telling === 3 ? 0.85 : telling === 2 ? 0.5 : 0.3
  // A number alone on the line is that number, whatever its size.
  const alone = /^\D{0,4}[\d.,]+\D{0,4}$/.test(text) ? 15 : 0
  for (const number of numbers) {
    if (number === size) return { how: 'number', score: Math.min(98, 80 * sure + alone) }
  }
  if (telling < 3) return null
  for (const number of numbers) {
    if (!number) continue
    // Cents to dollars, and rials to tomans.
    if ([100, 10, 1000].some(by => Math.abs(number * by - size) < 1e-6)) {
      return { how: 'scaled', score: 58 * sure + alone }
    }
    // 12.345 on the wire and 12.35 on the screen.
    if (!Number.isInteger(size) && Math.abs(number - size) < 0.005 + size * 1e-6) return { how: 'number', score: 60 }
  }
  return null
}

const ended = (exchange: Exchange): number => exchange.t + exchange.duration
const parentOf = (path: string): string => path.replace(/(\.[^.[\]]+|\[[^\]]*\]|^[^.[\]]+)$/, '')

/** The fields that would have put this text on the page, best first. `at` is when it was on it. */
export function traceText(text: string, exchanges: Exchange[], at = Number.POSITIVE_INFINITY, limit = 6): Origin[] {
  const reading = read(text)
  if (!reading.text) return []
  const found: (Origin & { t: number })[] = []
  for (const exchange of exchanges) {
    // 50 ms of grace: the recorder's clock reads a request's end after the page has it.
    if (isAsset(exchange) || ended(exchange) > at + 50) continue
    const body = parseJson(exchange.resBody)
    if (body === undefined) continue
    for (const { path, value } of walkJson(body)) {
      const hit = match(reading, value)
      if (hit) found.push({ exchangeId: exchange.id, path, value, ...hit, t: ended(exchange) })
    }
  }
  // "Widget A, $12.00" is one row of a list. The two fields that are in the same object are
  // each other's proof, over a 12 that is somewhere else entirely.
  const together = new Map<string, number>()
  for (const { exchangeId, path } of found) {
    const row = `${exchangeId} ${parentOf(path)}`
    together.set(row, (together.get(row) ?? 0) + 1)
  }
  const seen = new Set<string>()
  return found
    .map(origin => ({
      ...origin,
      score: Math.min(
        100,
        origin.score + ((together.get(`${origin.exchangeId} ${parentOf(origin.path)}`) ?? 0) > 1 ? 14 : 0),
      ),
    }))
    .sort((a, b) => b.score - a.score || b.t - a.t)
    .filter(({ exchangeId, path, value }) => {
      const url = exchanges.find(exchange => exchange.id === exchangeId)?.url ?? ''
      // The same field, asked for twice. The newest answer is what the page was showing.
      const key = `${url} ${path} ${JSON.stringify(value)}`
      return !seen.has(key) && seen.add(key)
    })
    .slice(0, limit)
    .map(({ t: _, ...origin }) => origin)
}

/** How well some text on the page says this value: the same question, asked from the other end. */
export const saysValue = (text: string, value: Json): number => match(read(text), value)?.score ?? 0

/** What a page prints when it had nothing to print. No answer holds these words, so the code made them. */
export const saysNothing = (text: string): boolean =>
  /(^|\W)(undefined|null|nan|\[object object\]|invalid date|infinity)(\W|$)/i.test(text)

/** The fields that were empty when it was printed: where an "undefined" most often starts. */
export function emptyFields(exchanges: Exchange[], at = Number.POSITIVE_INFINITY, limit = 5): Origin[] {
  const found: Origin[] = []
  const seen = new Set<string>()
  for (const exchange of exchanges.filter(call => !isAsset(call) && !broke(call) && ended(call) <= at + 50).reverse()) {
    const body = parseJson(exchange.resBody)
    if (body === undefined) continue
    for (const { path, value } of walkJson(body)) {
      const key = `${exchange.url} ${path.replace(/\[\d+\]/g, '[]')}`
      if (value !== null || seen.has(key)) continue
      seen.add(key)
      found.push({ exchangeId: exchange.id, path, value, how: 'same', score: 30 })
      if (found.length >= limit) return found
    }
  }
  return found
}

/** How it matched, for somebody deciding whether to believe it. */
export function howSaid({ how, value }: Origin): string {
  if (how === 'same') return 'exactly this'
  if (how === 'part') return `${brief(value, 40)} is in it`
  if (how === 'date') return `the same day as ${brief(value)}`
  if (how === 'scaled') return `it is ${brief(value)} in the answer, so the page divided it`
  return `it is ${brief(value)} in the answer`
}
