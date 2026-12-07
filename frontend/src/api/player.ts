import { useQuery } from '@tanstack/react-query'
import { plexLevels, plexLyricsText } from '../player/plexDirect'
import { parseLyrics, RANK } from '../player/lyricsParse'
import { forgetMoarKept, moarPick, type MoarPick } from '../player/dj/moar'
import { appFindsPlex, isAway } from '../away'
import { keepOnDevice, onDevice } from '../player/onDevice'
import { api, unwrap, type Schemas } from './client'

// Play queues are kept straight in Plex, by the player.
export type { Queue, QueueItem, QueueSource } from '../player/plexQueue'
export { addToQueue, createQueue, fetchQueue, moveInQueue, removeFromQueue, shuffleQueue } from '../player/plexQueue'

const PLAYER_KEY = 'plekstender-player-id'

/** This browser's player id: Plex sees each browser as a player of its own. */
export function playerId(): string {
  let id = localStorage.getItem(PLAYER_KEY)
  if (!id || !/^[A-Za-z0-9-]{8,64}$/.test(id)) {
    id = globalThis.crypto?.randomUUID?.() ?? `p-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`
    localStorage.setItem(PLAYER_KEY, id)
  }
  return id
}

export type Station = Schemas['StationOut']

/** The library's radio stations (Library Radio, Deep Cuts, …). */
export function fetchStations(serverId: number): Promise<Station[]> {
  return unwrap(api.GET('/api/servers/{server_id}/player/stations', { params: { path: { server_id: serverId } } }))
}

/** An artist's, an album's or a song's radio: the station Plex keeps for it. */
/** The artist's album after (or before) this one, by release date (null: none). */
export async function fetchAlbumNeighbour(
  serverId: number,
  ratingKey: number,
  direction: 'next' | 'previous',
  wrap = false,
): Promise<Schemas['AlbumNeighbourOut'] | null> {
  const { data } = await api.GET('/api/servers/{server_id}/player/albums/{rating_key}/neighbour', {
    params: { path: { server_id: serverId, rating_key: ratingKey }, query: { direction, wrap } },
  })
  return data ?? null
}

export function fetchItemRadio(serverId: number, ratingKey: number): Promise<Station> {
  return unwrap(
    api.GET('/api/servers/{server_id}/player/radio/{rating_key}', { params: { path: { server_id: serverId, rating_key: ratingKey } } }),
  )
}

export type Lyrics = Schemas['LyricsOut']

/** A track's loudness curve, for the progress lines (none while it loads, or when Plex has
 * none): straight from Plex. */
export function useLevels(serverId: number | null, ratingKey: number | undefined) {
  return useQuery({
    queryKey: ['player', serverId, 'levels', ratingKey],
    queryFn: () => plexLevels(serverId!, ratingKey!),
    enabled: ratingKey !== undefined && serverId !== null,
    staleTime: Infinity,
    retry: false,
  })
}

const NO_LYRICS: Lyrics = { kind: 'none', lines: [] }

/** File lyrics as the app keeps them on the device (the sync pack), with when. */
type KeptLyrics = { lyrics: Lyrics; at: number }
const lyricsOnDevice = (serverId: number, ratingKey: number) => `lyrics:${serverId}:${ratingKey}`

/** A track's lyrics in its own files, which Plekstender reads (Plex doesn't read Lyricsfiles,
 * and may not have the rest): none without the music folder mapped. In the app, kept on the
 * device, for a time Plekstender's away (then what's kept, or none). */
async function fileLyrics(serverId: number, ratingKey: number): Promise<Lyrics> {
  const key = lyricsOnDevice(serverId, ratingKey)
  if (isAway()) return (await onDevice<KeptLyrics>(key))?.lyrics ?? NO_LYRICS
  try {
    const lyrics = await unwrap(
      api.GET('/api/servers/{server_id}/player/tracks/{rating_key}/file-lyrics', {
        params: { path: { server_id: serverId, rating_key: ratingKey } },
      }),
    )
    if (appFindsPlex()) void keepOnDevice(key, { lyrics, at: Date.now() } satisfies KeptLyrics)
    return lyrics
  } catch (error) {
    const kept = await onDevice<KeptLyrics>(key)
    if (kept) return kept.lyrics
    throw error
  }
}

/** In the app, the lyrics in the files of the tracks coming up, kept ahead (one already kept
 * isn't asked for again within a week). */
export async function keepLyricsAhead(serverId: number, ratingKeys: number[]): Promise<void> {
  if (!appFindsPlex() || isAway()) return
  for (const ratingKey of ratingKeys) {
    const kept = await onDevice<KeptLyrics>(lyricsOnDevice(serverId, ratingKey))
    if (kept && Date.now() - kept.at < 7 * 24 * 60 * 60_000) continue
    await fileLyrics(serverId, ratingKey).catch(() => undefined)
  }
}

/** A track's lyrics from Plex (a stream of its file), read here. */
async function plexLyrics(serverId: number, ratingKey: number): Promise<Lyrics> {
  const text = await plexLyricsText(serverId, ratingKey)
  return text === null ? NO_LYRICS : parseLyrics(text)
}

/** A track's lyrics (timed by the word or the line, plain, or none): the best of its own
 * files' (from Plekstender, when it's there) and Plex's, the files' when they're as good. */
export async function fetchLyrics(serverId: number, ratingKey: number): Promise<Lyrics> {
  const [files, plex] = await Promise.all([
    fileLyrics(serverId, ratingKey).catch(() => NO_LYRICS),
    plexLyrics(serverId, ratingKey).catch(() => NO_LYRICS),
  ])
  return RANK.indexOf(plex.kind) < RANK.indexOf(files.kind) ? plex : files
}

/** Move an item to after another (null: to the start). */
/** Take an item out of the queue. */
export type { MoarPick } from '../player/dj/moar'

/** The track MOAR! adds after this one (by the person's MOAR! settings), picked in the player;
 * 404: nothing new. */
export function fetchMoar(serverId: number, ratingKey: number, exclude: number[]): Promise<MoarPick> {
  return moarPick(serverId, ratingKey, exclude.slice(0, 500))
}

export function fetchMoarSeen(serverId: number): Promise<number> {
  return unwrap(api.GET('/api/servers/{server_id}/player/moar/seen', { params: { path: { server_id: serverId } } })).then((r) => r.count)
}

export async function forgetMoar(serverId: number): Promise<void> {
  await unwrap(api.DELETE('/api/servers/{server_id}/player/moar/seen', { params: { path: { server_id: serverId } } }))
  await forgetMoarKept(serverId)
}

export type PlexMix = Schemas['PlexMixOut']

/** Plex's own mixes for the library ("Mixes for you", as in Plexamp). */
export function usePlexMixes(serverId: number) {
  return useQuery({
    queryKey: ['player', serverId, 'mixes'],
    queryFn: () => unwrap(api.GET('/api/servers/{server_id}/player/mixes', { params: { path: { server_id: serverId } } })),
    staleTime: 10 * 60_000,
  })
}

/** A Plex mix's tracks, in order (to keep it as a playlist). */
export function fetchMixTracks(serverId: number, key: string): Promise<number[]> {
  return unwrap(api.GET('/api/servers/{server_id}/player/mixes/tracks', { params: { path: { server_id: serverId }, query: { key } } }))
}
