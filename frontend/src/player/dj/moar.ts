import { ApiError, api } from '../../api/client'
import { isAway } from '../../away'
import { dropFromDevice, keepOnDevice, onDevice } from '../onDevice'
import { plexNearest } from '../plexDirect'
import { trackTable, type TableTrack } from '../trackTable'
import type { Rng } from './variety'

/**
 * MOAR!: one more track, right after the playing one (and any MOAR! added before it), picked in
 * the player. Either another track by the playing artist (from the deep cuts to the favourites,
 * by where the person's slider is: popularity and their ratings together), or one that sounds
 * like it (one of the closest few by Plex's sonic analysis, at random, not always the very
 * closest). What it adds is remembered by Plekstender and left out for 30 days (kept on the
 * device too, for a time Plekstender's away).
 */

export type MoarMode = 'artist' | 'alike'
export type MoarPick = { rating_key: number; title: string; artist: string | null }

const CLOSEST = 3 // by the artist: one of the few nearest the slider's spot
const ALIKE = 8 // sounds like it: one of the closest few (not the very closest)

/** The person's MOAR! settings (Settings → Player), kept by the player. */
let settings: { mode: MoarMode; at: number } = { mode: 'artist', at: 0.5 }
export function setMoar(mode: MoarMode, at: number): void {
  settings = { mode, at }
}

/** By the artist: each track's place from the deep cuts (0) to the favourites (1), its
 * popularity rank among them, with the person's rating (0 to 10) counting as much where there
 * is one; the few nearest `at`. Tracks are [key, popularity, rating]. */
export function nearestTheSpot(songs: [number, number | null, number | null][], at: number): number[] {
  if (!songs.length) return []
  const byPop = [...songs].sort((a, b) => (a[1] ?? 0) - (b[1] ?? 0) || a[0] - b[0])
  const n = byPop.length
  const place = new Map<number, number>()
  byPop.forEach(([key, , rating], i) => {
    const rank = n > 1 ? i / (n - 1) : 0.5
    place.set(key, rating !== null ? (rank + rating / 10) / 2 : rank)
  })
  return [...place.keys()].sort((a, b) => Math.abs(place.get(a)! - at) - Math.abs(place.get(b)! - at) || a - b).slice(0, CLOSEST)
}

/** MOAR!'s memory as kept on the device (the sync pack): what Plekstender last said it added
 * lately, and what it added since without Plekstender (sent once it's back: `syncMoar`). */
type KeptMoar = { keys: number[]; away: number[] }
const moarOnDevice = (serverId: number) => `moar:${serverId}`

async function keptMoar(serverId: number): Promise<KeptMoar> {
  return (await onDevice<KeptMoar>(moarOnDevice(serverId))) ?? { keys: [], away: [] }
}

/** What MOAR! added lately (left out): Plekstender's, else what's kept on the device. */
async function seen(serverId: number): Promise<Set<number>> {
  const kept = await keptMoar(serverId)
  if (!isAway()) {
    try {
      const { data } = await api.GET('/api/servers/{server_id}/player/moar/seen', { params: { path: { server_id: serverId } } })
      if (data) {
        const keys = data.keys ?? []
        void keepOnDevice(moarOnDevice(serverId), { keys, away: kept.away } satisfies KeptMoar)
        return new Set([...keys, ...kept.away])
      }
    } catch {
      // (what's kept does)
    }
  }
  return new Set([...kept.keys, ...kept.away])
}

/** Remembered by Plekstender (waited for: the next pick mustn't be this one); kept on the
 * device till it can be, when it's away. */
async function remember(serverId: number, key: number): Promise<void> {
  let told = false
  if (!isAway()) {
    const { response } = await api
      .POST('/api/servers/{server_id}/player/moar/seen', { params: { path: { server_id: serverId } }, body: { rating_key: key } })
      .catch(() => ({ response: null }))
    told = Boolean(response?.ok)
  }
  const kept = await keptMoar(serverId)
  const others = (keys: number[]) => keys.filter((k) => k !== key)
  await keepOnDevice(
    moarOnDevice(serverId),
    (told
      ? { keys: [...others(kept.keys), key], away: kept.away }
      : { keys: kept.keys, away: [...others(kept.away), key] }) satisfies KeptMoar,
  )
}

/** The sync pack's part: tell Plekstender what MOAR! added while it was away, and keep what
 * it says now. */
export async function syncMoar(serverId: number): Promise<void> {
  await sendMoarAway(serverId)
  await seen(serverId)
}

/** MOAR!'s memory forgotten (Settings): on the device too. */
export async function forgetMoarKept(serverId: number): Promise<void> {
  await dropFromDevice(moarOnDevice(serverId))
}

async function sendMoarAway(serverId: number): Promise<void> {
  const kept = await keptMoar(serverId)
  const left = [...kept.away]
  while (left.length) {
    const { response } = await api
      .POST('/api/servers/{server_id}/player/moar/seen', { params: { path: { server_id: serverId } }, body: { rating_key: left[0] } })
      .catch(() => ({ response: null }))
    if (!response?.ok && response?.status !== 404) break
    const sent = left.shift()!
    const now = await keptMoar(serverId)
    await keepOnDevice(moarOnDevice(serverId), {
      keys: [...now.keys, sent],
      away: now.away.filter((k) => k !== sent),
    } satisfies KeptMoar)
  }
}

function byArtist(tracks: TableTrack[], song: TableTrack, leftOut: Set<number>, at: number, rng: Rng): MoarPick | null {
  if (song.by === null) return null
  const mine = tracks.filter((t) => t.by === song.by)
  // Tracks left out count with their other versions (a remaster of one in the queue isn't new).
  const titles = new Set([song.titleNorm, ...mine.filter((t) => leftOut.has(t.key)).map((t) => t.titleNorm)])
  // One of each track (versions of it count once: the most popular).
  const best = new Map<string, TableTrack>()
  for (const t of mine) {
    if (leftOut.has(t.key) || titles.has(t.titleNorm)) continue
    const have = best.get(t.titleNorm)
    if (!have || t.popularity > have.popularity) best.set(t.titleNorm, t)
  }
  const keys = nearestTheSpot(
    [...best.values()].map((t) => [t.key, t.popularity, t.rating]),
    at,
  )
  if (!keys.length) return null
  const pick = keys[Math.floor(rng() * keys.length)] // (drawn once, not once per track looked at)
  const chosen = mine.find((t) => t.key === pick)!
  return { rating_key: chosen.key, title: chosen.title, artist: chosen.artistName }
}

async function alike(serverId: number, song: TableTrack, leftOut: Set<number>, rng: Rng): Promise<MoarPick | null> {
  const titles = new Set([song.titleNorm])
  const candidates: MoarPick[] = []
  for (const t of await plexNearest(serverId, song.key, 30)) {
    if (t.type !== 'track' || leftOut.has(t.key) || !t.title) continue
    const norm = t.title.trim().toLowerCase()
    if (titles.has(norm)) continue
    titles.add(norm)
    candidates.push({ rating_key: t.key, title: t.title, artist: t.artist })
  }
  if (!candidates.length) return null
  // Never just the very closest (it'd keep adding the same few): one of the next few.
  const pool = candidates.length > 1 ? candidates.slice(1, ALIKE) : candidates
  return pool[Math.floor(rng() * pool.length)]
}

/** The track MOAR! adds after `playing` (remembered), none of `exclude` (what's around it in
 * the queue). Sounding alike falls back to the artist when Plex has no sonic analysis for it.
 * Fails with 404 when there's nothing new. */
export async function moarPick(serverId: number, playing: number, exclude: readonly number[], rng: Rng = Math.random): Promise<MoarPick> {
  const [table, lately] = await Promise.all([trackTable(serverId), seen(serverId)])
  const song = table?.byKey.get(playing)
  let found: MoarPick | null = null
  if (table && song) {
    const leftOut = new Set([...exclude, ...lately, playing])
    if (settings.mode === 'alike') found = await alike(serverId, song, leftOut, rng)
    found ??= byArtist(table.tracks, song, leftOut, settings.at, rng)
  }
  if (!found) throw new ApiError(404, 'MOAR! has nothing new to add for this one')
  await remember(serverId, found.rating_key)
  return found
}
