import { useQuery } from '@tanstack/react-query'
import { plexLevels, plexLyricsText } from '../player/plexDirect'
import { parseLyrics, RANK } from '../player/lyricsParse'
import { api, unwrap, type Schemas } from './client'

export type QueueItem = Schemas['QueueItemOut']
export type Queue = Schemas['QueueOut']
/** What to play (`shuffle` defaults to false). */
export type QueueSource = Omit<Schemas['QueueCreate'], 'shuffle'> & { shuffle?: boolean }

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

const headers = () => ({ 'x-plekstender-player': playerId() })

export function createQueue(serverId: number, source: QueueSource): Promise<Queue> {
  return unwrap(
    api.POST('/api/servers/{server_id}/player/queues', {
      params: { path: { server_id: serverId }, header: headers() },
      body: { ...source, shuffle: source.shuffle ?? false },
    }),
  )
}

export function fetchQueue(serverId: number, queueId: number, center?: number, window = 30): Promise<Queue> {
  return unwrap(
    api.GET('/api/servers/{server_id}/player/queues/{queue_id}', {
      params: { path: { server_id: serverId, queue_id: queueId }, query: { center, window }, header: headers() },
    }),
  )
}

export function shuffleQueue(serverId: number, queueId: number, shuffle: boolean): Promise<Queue> {
  return unwrap(
    api.POST('/api/servers/{server_id}/player/queues/{queue_id}/shuffle', {
      params: { path: { server_id: serverId, queue_id: queueId }, header: headers() },
      body: { shuffle },
    }),
  )
}

export function addToQueue(serverId: number, queueId: number, ratingKeys: number[], afterItemId: number | null): Promise<Queue> {
  return unwrap(
    api.POST('/api/servers/{server_id}/player/queues/{queue_id}/items', {
      params: { path: { server_id: serverId, queue_id: queueId }, header: headers() },
      body: { rating_keys: ratingKeys, after_item_id: afterItemId },
    }),
  )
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

/** A track's lyrics in its own files, which Plekstender reads (Plex doesn't read Lyricsfiles,
 * and may not have the rest): none without the music folder mapped. */
function fileLyrics(serverId: number, ratingKey: number): Promise<Lyrics> {
  return unwrap(
    api.GET('/api/servers/{server_id}/player/tracks/{rating_key}/file-lyrics', {
      params: { path: { server_id: serverId, rating_key: ratingKey } },
    }),
  )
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
export function moveInQueue(serverId: number, queueId: number, itemId: number, afterItemId: number | null): Promise<Queue> {
  return unwrap(
    api.POST('/api/servers/{server_id}/player/queues/{queue_id}/items/{item_id}/move', {
      params: { path: { server_id: serverId, queue_id: queueId, item_id: itemId }, header: headers() },
      body: { after_item_id: afterItemId },
    }),
  )
}

/** Take an item out of the queue. */
export function removeFromQueue(serverId: number, queueId: number, itemId: number): Promise<void> {
  return unwrap(
    api.DELETE('/api/servers/{server_id}/player/queues/{queue_id}/items/{item_id}', {
      params: { path: { server_id: serverId, queue_id: queueId, item_id: itemId }, header: headers() },
    }),
  ).then(() => undefined)
}

export type MoarPick = Schemas['MoarOut']

/** The song MOAR! adds after this one (by the person's MOAR! settings); 404: nothing new. */
export function fetchMoar(serverId: number, ratingKey: number, exclude: number[]): Promise<MoarPick> {
  return unwrap(
    api.POST('/api/servers/{server_id}/player/moar', {
      params: { path: { server_id: serverId } },
      body: { rating_key: ratingKey, exclude: exclude.slice(0, 500) },
    }),
  )
}

export function fetchMoarSeen(serverId: number): Promise<number> {
  return unwrap(api.GET('/api/servers/{server_id}/player/moar/seen', { params: { path: { server_id: serverId } } })).then((r) => r.count)
}

export function forgetMoar(serverId: number): Promise<void> {
  return unwrap(api.DELETE('/api/servers/{server_id}/player/moar/seen', { params: { path: { server_id: serverId } } })).then(
    () => undefined,
  )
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
