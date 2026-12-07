import { api, unwrap, type Schemas } from '../../api/client'
import { isAway } from '../../away'
import { keepOnDevice, onDevice } from '../onDevice'
import { trackTable, type Table, type TableTrack } from '../trackTable'
import { bridgeLength, bridgeRange, ERA, FREEZE, nearestKeys, pathKeys, STRETCH_MOST, type RadioSong } from './guest'
import { along, closest, heardLately, type Rng } from './variety'

/**
 * Plekstender's own radio, in the player: the engine behind the stations (Play → Radios).
 *
 * A station plays from a source (Plekstender says which tracks: the whole library, the ones
 * you've forgotten, a playlist; an artist's, an album's or a track's starts there), leaves out
 * what it's told to, leans the way its dials say (the playlist builder's dials, the same
 * weights), and has a DJ:
 *
 * - none: each track is drawn mostly from those that sound like the one before (Plex's sonic
 *   analysis), now and then from anywhere in the source, so it flows but still moves;
 * - the bridge: as that, and when the next is far from the one before, a few tracks from the
 *   sonic path between them lead the way (by the person's range);
 * - the energy arc: the energy dial follows an arc instead, building up for half an hour, then
 *   winding down for a quarter of one, and round again;
 * - or one of the Plex DJs (see guest.ts) after each pick.
 *
 * Nothing is kept but the source (a few minutes): the player says what it has played, and asks
 * for the next few (the dials can change at any time, and the next picks follow them).
 */

type StationSpec = Schemas['StationSpec']
type Dials = Schemas['Dials']

const NEAR = 0.8 // how often the next track is one that sounds like the last (when there are some)
const ARTIST_GAP = 5 // an artist doesn't come back within this many tracks (when there's a choice)
const SOURCE_MS = 10 * 60 * 1000 // a source's tracks are kept this long
const SONG_S = 240 // a track's length, roughly, for the energy arc
const ARC_UP_S = 30 * 60
const ARC_DOWN_S = 15 * 60
const LEAN = 0.8 // how strongly a dial leans (at 2, one end is about 25 times likelier)

/** A track of the station's source, with how it leans. */
export type Song = TableTrack & {
  /** Within its artist's tracks in the source: 0 the most popular, 1 the least. */
  pct: number
  /** The person's rating of the song (its best-rated version). */
  best: number | null
}

/** The energy dial on the arc: from calmer (-1) up to loud (2) over half an hour, then back
 * down over a quarter of one, and again. */
export function arcEnergy(elapsedS: number): number {
  const t = elapsedS % (ARC_UP_S + ARC_DOWN_S)
  const level = t < ARC_UP_S ? -1 + (3 * t) / ARC_UP_S : 2 - (3 * (t - ARC_UP_S)) / ARC_DOWN_S
  return Math.max(-2, Math.min(2, Math.round(level)))
}

/** How likely each track is to be picked, by the dials (1 each when they're all at 0): each
 * dial scores a track from -1 to 1: popularity half by its rank among its artist's (the hits or
 * the deep cuts) and half among all of them; rating from your stars (unrated in the middle);
 * energy from its moods, styles and genres (unknown in the middle). */
export function weights(songs: Song[], dials: Dials): number[] {
  const { popularity = 0, rating = 0, energy = 0 } = dials
  if (!popularity && !rating && !energy) return songs.map(() => 1)
  const overall = new Map<number, number>()
  if (popularity && songs.length > 1)
    [...songs].sort((a, b) => b.popularity - a.popularity).forEach((s, i) => overall.set(s.key, i / (songs.length - 1)))
  return songs.map((s) => {
    let lean = 0
    if (popularity) lean += popularity * (1 - 2 * ((s.pct + (overall.get(s.key) ?? s.pct)) / 2))
    if (rating) lean += rating * (s.best !== null ? (s.best - 5) / 5 : 0)
    if (energy) lean += energy * (s.energy ?? 0)
    return Math.exp(LEAN * lean)
  })
}

/** The source's tracks, as songs (each artist's ranked by popularity). */
export function songsOf(table: Table, keys: number[]): Song[] {
  const best = new Map<string, number>()
  for (const t of table.tracks) {
    if (t.rating === null) continue
    const id = `${t.artist}|${t.titleNorm}`
    best.set(id, Math.max(best.get(id) ?? 0, t.rating))
  }
  const songs = keys.map((k) => table.byKey.get(k)).filter((t): t is TableTrack => !!t)
  const byArtist = new Map<number | null, TableTrack[]>()
  for (const t of songs) byArtist.set(t.artist, [...(byArtist.get(t.artist) ?? []), t])
  const pct = new Map<number, number>()
  for (const list of byArtist.values()) {
    list.sort((a, b) => b.popularity - a.popularity || a.key - b.key)
    list.forEach((t, i) => pct.set(t.key, list.length > 1 ? i / (list.length - 1) : 0))
  }
  return songs.map((t) => ({ ...t, pct: pct.get(t.key) ?? 0, best: best.get(`${t.artist}|${t.titleNorm}`) ?? null }))
}

const sources = new Map<string, { at: number; version: string; songs: Promise<Song[]> }>()

/** Which source a station plays from (the same for every station with it). */
function sourceId(serverId: number, spec: StationSpec): string {
  return JSON.stringify([serverId, spec.source?.kind ?? 'library', spec.source?.ref ?? null, spec.left_out ?? []])
}

/** A source as kept on the device (the sync pack): its tracks, and when Plekstender said. */
export type KeptSource = { keys: number[]; at: number }
export const sourceOnDevice = (serverId: number, spec: StationSpec) => `source:${sourceId(serverId, spec)}`

/** A station's source from Plekstender, kept on the device for a time it's away. */
export async function askSource(serverId: number, spec: StationSpec): Promise<number[]> {
  const { keys } = await unwrap(
    api.POST('/api/servers/{server_id}/radio/source', {
      params: { path: { server_id: serverId } },
      body: { source: spec.source, left_out: spec.left_out, dj: spec.dj },
    }),
  )
  void keepOnDevice(sourceOnDevice(serverId, spec), { keys, at: Date.now() } satisfies KeptSource)
  return keys
}

/** The source kept on the device: away from Plekstender (or when it can't say), what's kept. */
async function sourceKeys(serverId: number, spec: StationSpec): Promise<number[]> {
  const kept = () => onDevice<KeptSource>(sourceOnDevice(serverId, spec))
  if (isAway()) {
    const k = await kept()
    if (k) return k.keys
    throw new Error('This station hasn’t been kept for playing without Plekstender yet.')
  }
  try {
    return await askSource(serverId, spec)
  } catch (error) {
    const k = await kept()
    if (k) return k.keys
    throw error
  }
}

/** The station's tracks to pick from, kept a few minutes. */
function source(serverId: number, table: Table, spec: StationSpec): Promise<Song[]> {
  const id = sourceId(serverId, spec)
  const kept = sources.get(id)
  if (kept && kept.version === table.version && Date.now() - kept.at < SOURCE_MS) return kept.songs
  const songs = sourceKeys(serverId, spec).then((keys) => songsOf(table, keys))
  songs.catch(() => sources.delete(id))
  if (sources.size > 32) sources.delete(sources.keys().next().value!)
  sources.set(id, { at: Date.now(), version: table.version, songs })
  return songs
}

function choose(songs: Song[], dials: Dials, rng: Rng, lately: Map<number, number>): Song | null {
  if (!songs.length) return null
  const lean = weights(songs, dials).map((w, i) => w * (lately.get(songs[i].key) ?? 1))
  let at = rng() * lean.reduce((a, b) => a + b, 0)
  for (const [i, w] of lean.entries()) {
    at -= w
    if (at < 0) return songs[i]
  }
  return songs[songs.length - 1]
}

/** Where it starts: the artist's, album's or track's, else the whole source. */
function seeds(spec: StationSpec, allowed: Song[]): Song[] {
  const ref = spec.source?.ref
  const kind = spec.source?.kind
  const from =
    kind === 'artist'
      ? allowed.filter((s) => s.artist === ref)
      : kind === 'album'
        ? allowed.filter((s) => s.album === ref)
        : kind === 'song'
          ? allowed.filter((s) => s.key === ref)
          : allowed
  return from.length ? from : allowed
}

/** The next `count` tracks for the station (more when the DJ adds tracks to lead the way),
 * going on from `history` (what it has played, oldest first). */
export async function nextSongs(
  serverId: number,
  spec: StationSpec,
  history: readonly number[],
  count: number,
  elapsedS = 0,
  rng: Rng = Math.random,
): Promise<RadioSong[]> {
  const table = await trackTable(serverId)
  if (!table) throw new Error('No track table')
  const allowed = await source(serverId, table, spec)
  const byKey = new Map(allowed.map((s) => [s.key, s]))
  const dj = spec.dj ?? 'bridge'
  const played = [...history]
  const taken = new Set(played)
  // Versions of a track played count as played (by artist and title).
  const seenTitles = new Set(played.filter((k) => byKey.has(k)).map((k) => `${byKey.get(k)!.artist}|${byKey.get(k)!.title.toLowerCase()}`))
  const out: RadioSong[] = []
  const fresh = (s: Song, recent: Set<number | null>) =>
    !taken.has(s.key) && !seenTitles.has(`${s.artist}|${s.title.toLowerCase()}`) && !recent.has(s.artist)
  const take = (s: Song, bridge = false) => {
    played.push(s.key)
    taken.add(s.key)
    seenTitles.add(`${s.artist}|${s.title.toLowerCase()}`)
    out.push({ rating_key: s.key, title: s.title, artist: s.artistName, bridge })
  }
  const extra = (s: Song | null | undefined) => {
    if (s && fresh(s, new Set())) take(s, true)
  }
  const lately = heardLately(table, history)
  const heard = (s: Song) => lately.get(s.key) ?? 1
  const known = (keys: number[]) => keys.map((k) => byKey.get(k)).filter((s): s is Song => !!s)

  for (let picks = 0; picks < count; picks++) {
    let dials: Dials = spec.dials ?? { popularity: 0, rating: 0, energy: 0 }
    if (dj === 'arc') dials = { ...dials, energy: arcEnergy(elapsedS + out.length * SONG_S) }
    const recent = new Set(played.slice(-ARTIST_GAP).flatMap((k) => (byKey.has(k) ? [byKey.get(k)!.artist] : [])))
    const prev = played.length ? played[played.length - 1] : null
    let pick: Song | null = null
    let near: number[] = []
    if (prev === null)
      pick = choose(
        seeds(spec, allowed).filter((s) => fresh(s, new Set())),
        dials,
        rng,
        lately,
      )
    else if (dj !== 'stretch') {
      // (A stretch goes anywhere: its path leads there.)
      near = await nearestKeys(serverId, prev)
      const alike = known(near).filter((s) => fresh(s, recent))
      if (alike.length && rng() < NEAR) pick = choose(alike, dials, rng, lately)
    }
    if (pick === null) {
      const pool = allowed.filter((s) => fresh(s, recent))
      pick = choose(pool.length ? pool : allowed.filter((s) => fresh(s, new Set())), dials, rng, lately)
    }
    if (pick === null) break // (nothing left to play)
    if (prev !== null && (dj === 'stretch' || (dj === 'bridge' && !near.includes(pick.key)))) {
      const on = known(await pathKeys(serverId, table, prev, pick.key))
      const n = dj === 'bridge' ? bridgeLength(on.length, ...bridgeRange()) : Math.min(STRETCH_MOST, on.length)
      for (const s of along(on, n, heard, rng)) extra(s)
    }
    take(pick)
    // The Plex DJs that add after each pick.
    if (dj === 'gemini' || dj === 'freeze') {
      const alike = known(await nearestKeys(serverId, pick.key)).filter((s) => fresh(s, new Set()))
      for (const s of closest(alike, dj === 'gemini' ? 1 : FREEZE, heard, rng)) extra(s)
    } else if (dj === 'groupie') {
      const by = pick.artist
      extra(
        choose(
          allowed.filter((s) => s.artist === by && fresh(s, new Set())),
          dials,
          rng,
          lately,
        ),
      )
    } else if (dj === 'contempo' && pick.year !== null) {
      const { year, artist } = pick
      extra(
        choose(
          allowed.filter((s) => s.artist !== artist && s.year !== null && Math.abs(s.year - year) <= ERA && fresh(s, new Set())),
          dials,
          rng,
          lately,
        ),
      )
    }
  }
  return out
}

/** For tests: forget the sources kept. */
export function resetSources(): void {
  sources.clear()
}
