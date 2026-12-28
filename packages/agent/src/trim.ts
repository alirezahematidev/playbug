/**
 * Cutting the front off a DOM recording so a long session fits the upload cap.
 *
 * The rule that makes this non-obvious: an rrweb stream is a full snapshot
 * followed by mutations against it. Cut anywhere else and what is left is a pile
 * of diffs with nothing to apply them to — it uploads, it stores, and it renders
 * a blank page, which is this product's worst failure shape. So the only legal
 * cut is a checkout: the `Meta` + `FullSnapshot` pair rrweb emits every
 * `bufferDomSeconds`. Without checkouts there is exactly one, at the very start,
 * and the only choice is all or nothing — which is what this replaced.
 *
 * The numbers are rrweb's `EventType`, not imported: the enum lives in a module
 * that touches `document` on load, and this one only ever looks at integers.
 */
const FULL_SNAPSHOT = 2
const META = 4

/** Indices a replay can legally start from, oldest first. */
function checkpoints(events: unknown[]): number[] {
  const cuts: number[] = []
  for (let i = 0; i < events.length - 1; i++) {
    const here = (events[i] as { type?: number }).type
    const next = (events[i + 1] as { type?: number }).type
    if (here === META && next === FULL_SNAPSHOT) cuts.push(i)
  }
  return cuts
}

/**
 * The newest events that fit in `budget` bytes of JSON, starting at a checkout.
 * Returns `[]` when not even the last window fits — the caller then has a capsule
 * with no replay, which is worse than a short one and better than a rejected
 * upload.
 *
 * Walks the checkouts backwards accumulating one segment at a time, so the whole
 * thing costs one pass over the events rather than a `JSON.stringify` of the
 * remainder per candidate.
 */
export function trimDomEvents(events: unknown[], budget: number): unknown[] {
  const cuts = checkpoints(events)
  if (!cuts.length || budget <= 0) return []

  let keep = cuts[cuts.length - 1] as number
  let size = JSON.stringify(events.slice(keep)).length
  if (size > budget) return []

  for (let i = cuts.length - 2; i >= 0; i--) {
    const from = cuts[i] as number
    // What prepending this segment costs, exactly: its own JSON is `[a,b]` and
    // it lands in an array that already has brackets, so the two it brings are
    // spent on one comma — one byte less than its own length.
    const segment = JSON.stringify(events.slice(from, keep)).length - 1
    if (size + segment > budget) break
    size += segment
    keep = from
  }
  return events.slice(keep)
}
