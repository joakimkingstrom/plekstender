import type { Table } from '../trackTable'

/**
 * Spreading what the DJs and the stations pick, so the same few tracks don't keep coming back.
 *
 * - What you've heard lately (Plex's last play, or a listen in your history) is less likely to
 *   be picked again: much less for the last couple of days, a little less for the last fortnight.
 * - Of the tracks that sound most like one, or along a sonic path, one is drawn at random from
 *   the closest few (closer more likely), not always the very closest: Plex's answers are the
 *   same each time, so always taking the first would play the same tracks after the same track.
 * - Popularity leans, rather than decides: a hit with a million listeners isn't picked a hundred
 *   times as often as an album track.
 */

/** A source of randomness, 0 to 1 (Math.random; a seeded one in tests). */
export type Rng = () => number

export const RECENT_DAYS = 14
/** How likely a track heard this long ago (days) is, against one not heard lately. */
const HEARD: [number, number][] = [
  [2, 0.08],
  [7, 0.25],
  [RECENT_DAYS, 0.55],
]
/** A "closest" pick is drawn from this many. */
export const CLOSEST = 5

/** The tracks heard in the last fortnight, each with how likely it is to be picked again
 * (against 1 for the rest). Also those played here since the table was sent (`now`: ms). */
export function heardLately(table: Table, played: Iterable<number> = [], now = Date.now()): Map<number, number> {
  const out = new Map<number, number>()
  const since = now / 1000 - RECENT_DAYS * 86400
  for (const t of table.tracks) {
    if (t.heard === null || t.heard < since) continue
    const days = (now / 1000 - t.heard) / 86400
    out.set(t.key, HEARD.find(([most]) => days <= most)?.[1] ?? 1)
  }
  for (const key of played) out.set(key, HEARD[0][1])
  return out
}

/** How much a track's popularity (Last.fm listeners) counts: by its square root. */
export function popularityWeight(popularity: number | null | undefined): number {
  return Math.sqrt((popularity ?? 0) + 100)
}

/** One of them, by weight. */
export function draw<T>(items: readonly T[], weight: (item: T) => number, rng: Rng): T | null {
  if (!items.length) return null
  const weights = items.map((i) => Math.max(weight(i), 1e-6))
  let at = rng() * weights.reduce((a, b) => a + b, 0)
  for (const [i, w] of weights.entries()) {
    at -= w
    if (at < 0) return items[i]
  }
  return items[items.length - 1]
}

/** A weighted sample without replacement (Efraimidis and Spirakis: each item's key is u^(1/w),
 * the highest win): the places of `n` of them. */
export function sample(weights: number[], n: number, rng: Rng): number[] {
  return weights
    .map((w, i) => [rng() ** (1 / Math.max(w, 1e-6)), i] as const)
    .sort((a, b) => b[0] - a[0])
    .slice(0, n)
    .map(([, i]) => i)
}

/** n of the closest few (items are closest first): the closer more likely, each also by
 * `weight`; kept in their order. */
export function closest<T>(items: readonly T[], n: number, weight: (item: T) => number, rng: Rng): T[] {
  const pool = items.slice(0, Math.max(CLOSEST, n * 3))
  if (pool.length <= n) return pool
  const chosen = sample(
    pool.map((x, i) => weight(x) / Math.sqrt(i + 1)),
    n,
    rng,
  )
  return chosen.sort((a, b) => a - b).map((i) => pool[i])
}

/** n of the items spread along them (in order): one drawn from each of n stretches, not always
 * the same points. */
export function along<T>(items: readonly T[], n: number, weight: (item: T) => number, rng: Rng): T[] {
  if (n <= 0 || !items.length) return []
  if (n >= items.length) return [...items]
  const out: T[] = []
  for (let i = 0; i < n; i++) {
    const part = items.slice(Math.round((i * items.length) / n), Math.round(((i + 1) * items.length) / n))
    const pick = draw(part, weight, rng)
    if (pick !== null) out.push(pick)
  }
  return out
}

/** A random number source from a seed (for tests: the same picks each time). */
export function seeded(seed: number): Rng {
  let s = seed >>> 0
  return () => {
    // (mulberry32)
    s = (s + 0x6d2b79f5) >>> 0
    let t = s
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}
