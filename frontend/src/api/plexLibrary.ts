import { plexCall } from '../player/plexDirect'
import { MIX_PATH, STATION_PATH } from '../player/plexQueue'

/**
 * The library as Plex has it, read straight from the Plex server (no Plekstender): for Play's
 * Plex pages, when Plekstender can't be reached (away.ts). What Plex says, made plain.
 */

export type PlexItem = {
  key: number
  type: 'artist' | 'album' | 'track' | 'playlist' | string
  title: string
  /** The album's artist (an album), the track's artist (a track). */
  artist: string | null
  artistKey: number | null
  /** The track's album. */
  album: string | null
  albumKey: number | null
  year: number | null
  thumb: string | null
  /** A track's place on its album. */
  index: number | null
  durationMs: number | null
  /** How many it holds (a playlist's tracks, an artist's albums). */
  count: number | null
}

type Meta = Record<string, unknown>

const num = (v: unknown): number | null => (v === undefined || v === null || v === '' || Number.isNaN(Number(v)) ? null : Number(v))
const str = (v: unknown): string | null => (typeof v === 'string' && v ? v : null)

/** One of Plex's items, made plain. */
export function plexItem(m: Meta): PlexItem {
  const type = String(m.type ?? '')
  return {
    key: Number(m.ratingKey),
    type,
    title: str(m.title) ?? '',
    artist: type === 'track' ? (str(m.originalTitle) ?? str(m.grandparentTitle)) : type === 'album' ? str(m.parentTitle) : null,
    artistKey: num(type === 'track' ? m.grandparentRatingKey : type === 'album' ? m.parentRatingKey : null),
    album: type === 'track' ? str(m.parentTitle) : null,
    albumKey: num(type === 'track' ? m.parentRatingKey : null),
    year: num(m.year ?? m.parentYear),
    thumb: str(m.thumb) ?? str(m.composite) ?? str(m.parentThumb),
    index: num(m.index),
    durationMs: num(m.duration),
    count: num(m.leafCount ?? m.childCount),
  }
}

const items = (c: Record<string, unknown>, field = 'Metadata'): Meta[] => (Array.isArray(c[field]) ? (c[field] as Meta[]) : [])
const inSections = (m: Meta, sections: string[]) => m.librarySectionID === undefined || sections.includes(String(m.librarySectionID))

export type PlexFound = { artists: PlexItem[]; albums: PlexItem[]; tracks: PlexItem[] }

/** What Plex finds for `query`, in the music libraries `sections`. */
export async function searchPlex(serverId: number, sections: string[], query: string): Promise<PlexFound> {
  const found: PlexFound = { artists: [], albums: [], tracks: [] }
  if (!query.trim()) return found
  const c = await plexCall(serverId, 'GET', '/hubs/search', { query: query.trim(), limit: 12 })
  for (const hub of items(c, 'Hub')) {
    const list = hub.type === 'artist' ? found.artists : hub.type === 'album' ? found.albums : hub.type === 'track' ? found.tracks : null
    if (list)
      list.push(
        ...items(hub)
          .filter((m) => inSections(m, sections))
          .map(plexItem),
      )
  }
  return found
}

const PAGE = 100

/** A page of a library's artists or albums, by name: `total` in all. */
export async function plexList(
  serverId: number,
  section: string,
  kind: 'artist' | 'album',
  start: number,
): Promise<{ total: number; items: PlexItem[] }> {
  const c = await plexCall(serverId, 'GET', `/library/sections/${encodeURIComponent(section)}/all`, {
    type: kind === 'artist' ? 8 : 9,
    sort: 'titleSort',
    'X-Plex-Container-Start': start,
    'X-Plex-Container-Size': PAGE,
  })
  const list = items(c).map(plexItem)
  return { total: num(c.totalSize) ?? start + list.length, items: list }
}

/** An item, and what's in it (an artist's albums, an album's tracks, a playlist's tracks). */
export async function plexWithChildren(
  serverId: number,
  key: number,
  playlist = false,
): Promise<{ item: PlexItem | null; children: PlexItem[] }> {
  const [meta, children] = await Promise.all([
    plexCall(serverId, 'GET', playlist ? `/playlists/${key}` : `/library/metadata/${key}`),
    plexCall(serverId, 'GET', playlist ? `/playlists/${key}/items` : `/library/metadata/${key}/children`),
  ])
  const first = items(meta)[0]
  return { item: first ? plexItem(first) : null, children: items(children).map(plexItem) }
}

/** The person's music playlists in Plex. */
export async function plexPlaylists(serverId: number): Promise<PlexItem[]> {
  const c = await plexCall(serverId, 'GET', '/playlists', { playlistType: 'audio' })
  return items(c).map(plexItem)
}

export type PlexStation = { title: string; station: string; thumb: string | null }
export type PlexMix = { title: string; mix: string; subtitle: string | null; thumb: string | null }

/** Plex's radio stations and its mixes for the libraries, as Plexamp lists them. */
export async function plexStationsAndMixes(serverId: number, sections: string[]): Promise<{ stations: PlexStation[]; mixes: PlexMix[] }> {
  const stations: PlexStation[] = []
  const mixes: PlexMix[] = []
  const seen = new Set<string>()
  for (const section of sections) {
    const c = await plexCall(serverId, 'GET', `/hubs/sections/${encodeURIComponent(section)}`, {
      count: 12,
      includeStations: 1,
      includeStationDirectories: 1,
      includeMyMixes: 1,
    })
    for (const hub of items(c, 'Hub')) {
      const id = String(hub.hubIdentifier ?? '')
      for (const m of [...items(hub), ...items(hub, 'Directory')]) {
        const key = String(m.key ?? '')
        if (seen.has(key)) continue
        const thumb = str(m.composite) ?? str(m.thumb)
        if (id.startsWith('music.stations') && m.type !== 'directory' && STATION_PATH.test(key)) {
          seen.add(key)
          stations.push({ title: str(m.title) ?? 'Radio', station: key, thumb })
        } else if (id.toLowerCase().includes('mix') && MIX_PATH.test(key) && !key.includes('..')) {
          seen.add(key)
          mixes.push({ title: str(m.title) ?? 'A mix', mix: key, subtitle: str(m.summary) ?? str(m.subtitle), thumb })
        }
      }
    }
  }
  return { stations, mixes }
}
