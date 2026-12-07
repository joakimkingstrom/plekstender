import type { Schemas } from '../../api/client'
import { plexNearest, plexSonicPath } from '../plexDirect'
import { trackTable, type Table, type TableTrack } from '../trackTable'
import { along, closest, draw, heardLately, popularityWeight, type Rng } from './variety'

/**
 * The DJs on what's playing (an album, a playlist, tracks: not a station), as Plexamp has
 * them: the bridge (Plekstender's: a few tracks along Plex's sonic path to the next of yours,
 * when they're far apart), stretch (a sonic path to the next, further afield), gemini (the
 * closest-sounding track), freeze (two like it), contempo (one from the same era) and groupie
 * (another by the same artist). Each picks right after the track that just started, in the
 * player itself, from the track table and what Plex says sounds alike.
 */

/** A DJ for anything that plays: the bridge, or one of the Plex DJs (the energy arc needs a
 * station: it picks by energy). */
export type GuestDj = Exclude<Schemas['StationSpec']['dj'], 'none' | 'arc' | undefined>
/** A track a DJ picked: `bridge`, put in by the DJ to lead the way (on a station, the rest are
 * its picks). */
export type RadioSong = { rating_key: number; title: string; artist: string | null; bridge: boolean }

export const FREEZE = 2 // tracks like each one, for freeze
export const STRETCH_MOST = 3 // tracks on a stretch's path
export const ERA = 2 // years either side of a track's, for contempo
const FURTHER: [number, number] = [12, 40] // a stretch with nowhere to go: one of these, further down the nearest
/** How likely a track by an artist already in the queue is, against another artist's. */
export const SAME_ARTIST = 0.3

/** How many tracks lead the way, by how many the sonic path between two has: how far apart they
 * are (1 fairly close ... 5 far), spread over the person's range (`low` to `high`; 0-5 by
 * default, one a step), never more than the path has. */
export function bridgeLength(path: number, low = 0, high = 5): number {
  if (path <= 0) return 0
  const far =
    (
      [
        [4, 1],
        [10, 2],
        [18, 3],
        [28, 4],
      ] as const
    ).find(([most]) => path <= most)?.[1] ?? 5
  return Math.min(Math.floor(low + (far * (high - low)) / 5 + 0.5), path)
}

/** The person's bridge range (Settings → Player), kept by the player. */
let bridge: [number, number] = [0, 5]
export function setBridge(low: number, high: number): void {
  bridge = [low, high]
}
export const bridgeRange = (): [number, number] => bridge

export const songOf = (t: TableTrack, isBridge = true): RadioSong => ({
  rating_key: t.key,
  title: t.title,
  artist: t.artistName,
  bridge: isBridge,
})

export async function nearestKeys(serverId: number, key: number): Promise<number[]> {
  return (await plexNearest(serverId, key)).map((t) => t.key)
}

/** The tracks on Plex's sonic path from one to the other (the two left out). */
export async function pathKeys(serverId: number, table: Table, start: number, end: number): Promise<number[]> {
  const from = table.byKey.get(start)
  return from ? plexSonicPath(serverId, from.section, start, end) : []
}

/** The DJ's tracks; `close`: the bridge had none to add because the two already sound close
 * enough (not because it found nothing). */
export type DjAnswer = { songs: RadioSong[]; close: boolean }

/** The DJ's tracks to go right after `after` (one of yours that just started), on the way to
 * `next` (the next of yours), none of `avoid` (what's in the queue). */
export async function guestSongs(
  serverId: number,
  dj: GuestDj,
  after: number,
  next: number | null,
  avoid: readonly number[],
  rng: Rng = Math.random,
): Promise<DjAnswer> {
  const none: DjAnswer = { songs: [], close: false }
  const table = await trackTable(serverId)
  const track = table?.byKey.get(after)
  if (!table || !track) return none
  const skip = new Set([...avoid, after, ...(next !== null ? [next] : [])])
  // (Not the same track again, nor another version of it.)
  const fresh = (t: TableTrack) => !skip.has(t.key) && !(t.artist === track.artist && t.titleNorm === track.titleNorm)
  const known = (keys: number[]) => keys.map((k) => table.byKey.get(k)).filter((t): t is TableTrack => !!t)

  // Spread: what was heard lately, and artists already in the queue (or this one's), less
  // likely; a hit leaning rather than deciding (popular).
  const lately = heardLately(table)
  const artists = new Set([...known([...avoid].slice(-40)).map((t) => t.artist), track.artist])
  const weight = (t: TableTrack, popular = false, artist = true) =>
    (lately.get(t.key) ?? 1) * (artist && artists.has(t.artist) ? SAME_ARTIST : 1) * (popular ? popularityWeight(t.popularity) : 1)
  const songs = (picks: (TableTrack | null)[]): DjAnswer => ({
    songs: picks.filter((t): t is TableTrack => !!t).map((t) => songOf(t)),
    close: false,
  })

  if (dj === 'bridge' || dj === 'stretch') {
    if (next === null) {
      if (dj === 'bridge') return none
      const further = (await nearestKeys(serverId, after)).slice(...FURTHER)
      return songs([draw(known(further).filter(fresh), weight, rng)])
    }
    if (dj === 'bridge' && (await nearestKeys(serverId, after)).includes(next)) return { songs: [], close: true } // (close enough: no bridge needed)
    const on = known(await pathKeys(serverId, table, after, next)).filter(fresh)
    let n: number
    if (dj === 'bridge') {
      n = bridgeLength(on.length, ...bridge)
      if (on.length && n === 0) return { songs: [], close: true } // (close enough, by the person's range)
    } else n = Math.min(STRETCH_MOST, Math.max(1, Math.floor(on.length / 2)))
    return songs(along(on, n, weight, rng))
  }

  if (dj === 'gemini' || dj === 'freeze') {
    const near = known(await nearestKeys(serverId, after)).filter(fresh)
    return songs(closest(near, dj === 'gemini' ? 1 : FREEZE, weight, rng))
  }

  if (dj === 'groupie') {
    if (track.artist === null) return none
    const same = (table.byArtist.get(track.artist) ?? []).filter(fresh)
    return songs([draw(same, (t) => weight(t, true, false), rng)])
  }

  // contempo: from the same era, preferably one that sounds like it, else any.
  const year = track.year
  if (year === null) return none
  const inEra = (t: TableTrack) => t.year !== null && Math.abs(t.year - year) <= ERA && t.artist !== track.artist && fresh(t)
  const close = known(await nearestKeys(serverId, after)).filter(inEra)
  if (close.length) return songs(closest(close, 1, weight, rng))
  const era = table.tracks.filter(inEra)
  // (Any 60 of them, as the server drew them.)
  const some = era.length > 60 ? Array.from({ length: 60 }, () => era[Math.floor(rng() * era.length)]) : era
  return songs([draw(some, (t) => weight(t, true), rng)])
}
