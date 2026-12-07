import type { Schemas } from '../api/client'
import { isAway } from '../away'
import { keepOnDevice, onDevice } from './onDevice'

/**
 * The track table: what the player's DJs know of every track the person can see (its artist,
 * album and year, popularity, the person's rating, its energy, when it was last heard), from
 * Plekstender, kept here and asked again now and then (only sent again when it's changed), so
 * the DJs pick in the player itself. Plex is asked straight for what sounds alike. Kept on the
 * device too (onDevice.ts): after a reload it's only asked whether it's changed, and while
 * Plekstender's away (away.ts), the DJs go on from it.
 */

export type TableTrack = {
  key: number
  section: string
  artist: number | null
  /** Who it's by, matched across albums (compilations too). */
  by: string | null
  /** The artist's name: the one it's credited to, else its album artist's. */
  artistName: string | null
  album: number | null
  /** Its album's year. */
  year: number | null
  title: string
  /** The title it's matched by across versions. */
  titleNorm: string
  /** Last.fm listeners (0: not known). */
  popularity: number
  /** The person's, 0-10. */
  rating: number | null
  /** -1 calm ... 1 loud, when anything says. */
  energy: number | null
  /** When last heard, Unix seconds. */
  heard: number | null
  plays: number
}

export type Table = {
  version: string
  tracks: TableTrack[]
  byKey: Map<number, TableTrack>
  byArtist: Map<number, TableTrack[]>
}

type Kept = { serverId: number; table: Table; at: number }

/** How long the table is used before it's asked for again (an hour old is fine). */
export const FRESH_MS = 60 * 60 * 1000

let kept: Kept | null = null
let asking: { serverId: number; promise: Promise<Table | null> } | null = null

/** The table from Plekstender's columns. */
export function tableOf(out: Schemas['TrackTableOut']): Table {
  const names = new Map(out.artists.key.map((k, i) => [k, out.artists.name[i] ?? null]))
  const years = new Map(out.albums.key.map((k, i) => [k, out.albums.year[i] ?? null]))
  const c = out.tracks
  const tracks: TableTrack[] = c.key.map((key, i) => {
    const artist = c.artist[i] ?? null
    const album = c.album[i] ?? null
    return {
      key,
      section: out.sections[c.section[i]] ?? '',
      by: c.by[i] != null ? (out.by[c.by[i]!] ?? null) : null,
      artist,
      artistName: c.credit[i] ?? (artist !== null ? (names.get(artist) ?? null) : null),
      album,
      year: album !== null ? (years.get(album) ?? null) : null,
      title: c.title[i],
      titleNorm: c.title_norm[i],
      popularity: c.popularity[i] ?? 0,
      rating: c.rating[i] ?? null,
      energy: c.energy[i] ?? null,
      heard: c.heard[i] ?? null,
      plays: c.plays[i] ?? 0,
    }
  })
  const byArtist = new Map<number, TableTrack[]>()
  for (const t of tracks) {
    if (t.artist === null) continue
    const list = byArtist.get(t.artist)
    if (list) list.push(t)
    else byArtist.set(t.artist, [t])
  }
  return { version: out.version, tracks, byKey: new Map(tracks.map((t) => [t.key, t])), byArtist }
}

const onDisk = (serverId: number) => `table:${serverId}`

/** The table kept on the device (the sync pack), if there's one. */
async function fromDevice(serverId: number): Promise<Table | null> {
  const out = await onDevice<Schemas['TrackTableOut']>(onDisk(serverId))
  try {
    return out ? tableOf(out) : null
  } catch {
    return null // (kept by an older Play, in another shape)
  }
}

async function ask(serverId: number, have: Table | null): Promise<Table | null> {
  have ??= await fromDevice(serverId)
  if (isAway()) return have // (Plekstender can't be reached: what's kept does)
  try {
    const resp = await fetch(`/api/servers/${serverId}/player/track-table`, {
      credentials: 'same-origin',
      headers: have ? { 'If-None-Match': `"${have.version}"` } : {},
    })
    if (resp.status === 304 && have) return have
    if (!resp.ok) return have
    const out = (await resp.json()) as Schemas['TrackTableOut']
    void keepOnDevice(onDisk(serverId), out)
    return tableOf(out)
  } catch {
    return have
  }
}

/** The track table for this server: kept, and asked for again once it's an hour old (the
 * one kept is used meanwhile). Null: none yet, and Plekstender can't say. */
export function trackTable(serverId: number): Promise<Table | null> {
  const have = kept?.serverId === serverId ? kept : null
  if (have && Date.now() - have.at < FRESH_MS) return Promise.resolve(have.table)
  if (asking?.serverId === serverId) return have ? Promise.resolve(have.table) : asking.promise
  const promise = ask(serverId, have?.table ?? null).then((table) => {
    if (asking?.promise === promise) asking = null
    if (table) kept = { serverId, table, at: Date.now() }
    return table
  })
  asking = { serverId, promise }
  return have ? Promise.resolve(have.table) : promise
}

/** The table changed here (a rating, a play): it's asked for again next time. */
export function staleTable(): void {
  if (kept) kept = { ...kept, at: 0 }
}

/** Forget the table (signing out; tests). */
export function resetTable(): void {
  kept = null
  asking = null
}
