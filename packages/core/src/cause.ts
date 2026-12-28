import { isAsset } from './assets.js'
import type { Capsule, Exchange } from './capsule.js'
import { brief, type Json, diffJson, jsonType, parseJson, shapeChanges, walkJson } from './json.js'
import { broke, emptyValueIn, endpointOf, htmlInsteadOfData } from './network.js'
import { normaliseError } from './signature.js'

/**
 * Why it broke, traced through the recording.
 *
 * "Cannot read properties of null (reading 'total')" names a field and not where the
 * nothing came from. The recording has every answer the page was given before that, so the
 * null can be found: the field, the request it arrived in, and what the same request said
 * when it worked.
 *
 * This is a reading and not a proof, so each one carries its evidence and says how sure it
 * is. It stays quiet rather than guess: a wrong lead costs more than none.
 */
export interface Cause {
  /** `likely` is a value that matches the error. `possible` is only close to it in time. */
  sure: 'likely' | 'possible'
  /** One sentence. */
  text: string
  /** The request to look at. */
  exchangeId?: string
  /** The field in its answer. */
  path?: string
  /** The console line it explains, by index. */
  logIndex?: number
  /** The same request, from when it was right. */
  goodId?: string
}

/** How long before an error an answer can have arrived and still be what the code was reading. */
const WINDOW_MS = 10_000

interface Reading {
  /** The field that was read from nothing. */
  read?: string
  /** What held nothing, when the browser names it. */
  holder?: string
  /** What the code expected to find: a list, when it called `.map`. */
  wanted?: 'array'
  /** The code tried to read a page as JSON. */
  notJson?: boolean
}

/** Each engine says it in its own words. */
export function readError(text: string): Reading | null {
  const line = text.split('\n')[0] ?? ''
  const chrome = /Cannot (?:read|set) properties of (?:undefined|null) \((?:reading|setting) '([^']+)'\)/.exec(line)
  if (chrome) return { read: chrome[1] }
  const safari = /(?:undefined|null) is not an object \(evaluating '([^']+)'\)/.exec(line)
  if (safari?.[1]) {
    const parts = safari[1].replace(/\(.*$/, '').split('.')
    return { read: parts.at(-1), holder: parts.at(-2) }
  }
  const firefox = /can't access property "([^"]+)"(?:, ([\w$.]+) is)?/.exec(line)
  if (firefox) return { read: firefox[1], holder: firefox[2]?.split('.').at(-1) }
  const list = /([\w$.]+)\.(?:map|filter|forEach|reduce|find|some|every|slice) is not a function/.exec(line)
  if (list) return { holder: list[1]?.split('.').at(-1), wanted: 'array' }
  const iterable = /([\w$.]+) is not iterable/.exec(line)
  if (iterable) return { holder: iterable[1]?.split('.').at(-1), wanted: 'array' }
  if (/Unexpected token '?</.test(line) || /is not valid JSON|JSON\.parse|JSON Parse error/.test(line)) {
    return { notJson: true }
  }
  const named = /([\w$.]+) is (?:undefined|null)\b/.exec(line)
  if (named) return { holder: named[1]?.split('.').at(-1) }
  return null
}

const lastName = (path: string): string => /([\w$]+)(?:\[\d+\])*$/.exec(path)?.[1] ?? path
const has = (value: Json | undefined, field: string): boolean =>
  value !== undefined && value !== null && typeof value === 'object' && !Array.isArray(value) && field in value
/** `items[3].price` and `items[7].price` are one field of a list. */
const sameField = (path: string): string => path.replace(/\[\d+\]/g, '[]')

/** The nothing in this answer that would produce this error, and why it is believed. */
function emptyField(
  reading: Reading,
  body: Json,
  good: Json | undefined,
): { path: string; value: Json | undefined; because: string } | null {
  // Against the same request when it worked: a field that has gone is the best lead there is.
  if (good !== undefined) {
    for (const change of shapeChanges(diffJson(good, body))) {
      const name = lastName(change.path)
      const held = reading.read !== undefined && has(change.before, reading.read)
      const list = reading.wanted === 'array' && Array.isArray(change.before)
      if (held || list || (reading.holder && name === reading.holder)) {
        return { path: change.path, value: change.after, because: `it was ${brief(change.before)} earlier` }
      }
    }
  }
  if (reading.wanted === 'array') {
    if (!reading.holder) return null
    for (const { path, value } of walkJson(body)) {
      if (lastName(path) === reading.holder && jsonType(value) !== 'array') {
        return { path, value, because: `the page used it as a list` }
      }
    }
    return null
  }
  // Against its neighbours: one row of a list without what every other row has.
  const held = new Map<string, true>()
  const empty: { path: string; value: Json }[] = []
  for (const { path, value } of walkJson(body)) {
    if (value === null) empty.push({ path, value })
    else if (reading.read && has(value, reading.read)) held.set(sameField(path), true)
  }
  const odd = empty.find(entry => held.has(sameField(entry.path)))
  if (odd) return { ...odd, because: `other rows have it, with “${reading.read}” inside` }
  const named = reading.holder && empty.find(entry => lastName(entry.path) === reading.holder)
  return named ? { ...named, because: `the page read “${reading.read ?? reading.holder}” from it` } : null
}

const ended = (exchange: Exchange): number => exchange.t + exchange.duration
/** "0 ms before it" is true, and nobody says it. */
const ago = (ms: number, word: string): string =>
  ms < 20 ? `just ${word}` : ms < 1000 ? `${Math.round(ms)} ms ${word}` : `${(ms / 1000).toFixed(1)} s ${word}`

export function findCauses(capsule: Pick<Capsule, 'exchanges' | 'logs'>): Cause[] {
  const calls = capsule.exchanges.filter(exchange => !isAsset(exchange)).sort((a, b) => ended(a) - ended(b))
  const causes: Cause[] = []
  const said = new Set<string>()

  for (const [logIndex, log] of capsule.logs.entries()) {
    if (log.level !== 'error') continue
    const kind = normaliseError(log.text)
    if (said.has(kind)) continue
    said.add(kind)
    if (said.size > 10) break

    // 50 ms of grace: the recorder's clock reads a request's end after the page has it.
    const before = calls.filter(call => ended(call) <= log.t + 50 && ended(call) >= log.t - WINDOW_MS).reverse()
    const reading = readError(log.text)
    if (!reading) {
      const near = before.find(call => broke(call) && log.t - ended(call) < 1500)
      if (near) {
        causes.push({
          sure: 'possible',
          text: `${endpointOf(near)} ${outcome(near)}, ${ago(log.t - ended(near), 'before it')}.`,
          exchangeId: near.id,
          logIndex,
        })
      }
      continue
    }

    if (reading.notJson) {
      const page = before.find(htmlInsteadOfData) ?? before.find(call => call.resBody && !parseJson(call.resBody))
      if (page) {
        causes.push({
          sure: 'likely',
          text: `${endpointOf(page)} answered ${page.status} with ${htmlInsteadOfData(page) ? 'a web page' : 'text'}, and the app read it as JSON.`,
          exchangeId: page.id,
          logIndex,
        })
      }
      continue
    }

    const found = before
      .map(call => {
        const body = parseJson(call.resBody)
        if (body === undefined || broke(call)) return null
        const earlier = calls.filter(
          other =>
            other !== call && !broke(other) && ended(other) < ended(call) && endpointOf(other) === endpointOf(call),
        )
        const goodCall = earlier.reverse().find(other => parseJson(other.resBody) !== undefined)
        const field = emptyField(reading, body, parseJson(goodCall?.resBody))
        return field && { call, field, goodId: field.because.startsWith('it was') ? goodCall?.id : undefined }
      })
      .find(entry => entry !== null)
    if (found) {
      const { call, field, goodId } = found
      causes.push({
        sure: 'likely',
        text: `“${field.path || 'the answer'}” was ${field.value === undefined ? 'missing' : brief(field.value)} in the answer to ${endpointOf(call)}. ${field.because.charAt(0).toUpperCase()}${field.because.slice(1)}.`,
        exchangeId: call.id,
        path: field.path,
        logIndex,
        ...(goodId ? { goodId } : {}),
      })
      continue
    }

    // Code that never expected the request to fail reads the error as if it were the data.
    const failed = before.find(call => broke(call) && log.t - ended(call) < 3000)
    if (failed) {
      const want = reading.read ?? reading.holder
      const body = parseJson(failed.resBody)
      const absent = want && body !== undefined && ![...walkJson(body)].some(entry => entry.key === want)
      causes.push({
        sure: absent ? 'likely' : 'possible',
        text: `${endpointOf(failed)} ${outcome(failed)}, ${ago(log.t - ended(failed), 'before')}${absent ? `, and that answer has no “${want}”` : ''}.`,
        exchangeId: failed.id,
        logIndex,
      })
    }
  }

  // A request that failed because the page sent it something that was never there.
  const explained = causes.some(cause => cause.sure === 'likely')
  for (const call of calls) {
    const empty = broke(call) ? emptyValueIn(call) : null
    if (empty && !causes.some(cause => cause.exchangeId === call.id && cause.sure === 'likely')) {
      causes.push({
        // It says why this request failed. With an error already explained, that is a second matter.
        sure: explained ? 'possible' : 'likely',
        text: `${endpointOf(call)} ${outcome(call)} because the page sent “${empty.value}” in its ${empty.where}.`,
        exchangeId: call.id,
      })
    }
  }
  return causes.sort((a, b) => Number(b.sure === 'likely') - Number(a.sure === 'likely'))
}

const outcome = (exchange: Exchange): string => (exchange.failed ? 'got no answer' : `answered ${exchange.status}`)
