import { ApiError, api, type Schemas } from '../api/client'
import { plexCall, plexMachine } from './plexDirect'

/**
 * Play queues, kept by Plex (as Plexamp's are), straight from the player: made, read in
 * windows, tracks put in, moved, taken out, shuffled. Plekstender only adds what it knows of
 * the tracks (their albums' colours and years, whose song a cover is), when it can be reached.
 *
 * Tracks put in together always land in the order given. Plex sometimes scrambles tracks put
 * between two others (0 - 7 - 2 - 5 - 9 where 0 - 2 - 5 - 7 - 9 was meant), seemingly from
 * adding them too fast. So one writer at a time changes a queue (a lock per queue, across this
 * browser's windows where it can), each track goes in after the one before it, waited for,
 * and the queue is then read back: anything out of place is moved, and checked again. Slower,
 * but always right.
 */

type CoverOf = Schemas['CoverOf']
/** What to play (`shuffle` defaults to false). */
export type QueueSource = Omit<Schemas['QueueCreate'], 'shuffle'> & { shuffle?: boolean }

/** A track in a play queue, with what the player needs for fades and level matching. */
export type QueueItem = {
  /** The item's id in the queue (a track can be in it twice). */
  item_id: number
  rating_key: number
  /** Its file on the Plex server (/library/parts/...), to play it as it is. */
  part?: string | null
  /** Its album cover's main colour (#rrggbb), when Plekstender has worked it out. */
  colour?: string | null
  /** A cover: whose song it is (Plekstender's Cover songs). */
  cover_of?: CoverOf | null
  title: string
  artist: string | null
  album: string | null
  /** Its album's year (Plekstender's). */
  year?: number | null
  album_rating_key: number | null
  artist_rating_key: number | null
  duration_ms: number | null
  thumb: string | null
  /** 0-10, as Plex has it. */
  user_rating?: number | null
  codec?: string | null
  container: string | null
  /** kbps. */
  bitrate: number | null
  sampling_rate: number | null
  bit_depth: number | null
  /** Integrated loudness, LUFS. */
  loudness: number | null
  /** The gain to the reference level, dB. */
  gain: number | null
  peak: number | null
  album_gain?: number | null
  album_peak?: number | null
  /** The intro's level rising: (dB, seconds from the start) pairs. */
  start_ramp: number[][]
  /** The ending's level falling: (dB, seconds back from the end) pairs. */
  end_ramp: number[][]
}

export type Queue = {
  queue_id: number
  version: number
  selected_item_id: number | null
  total: number
  shuffled: boolean
  /** Part of the queue, in order. */
  items: QueueItem[]
}

const LIBRARY = 'com.plexapp.plugins.library'
// Where a station or one of Plex's mixes may be (as Plex gives their keys).
export const STATION_PATH =
  /^\/library\/sections\/\d+\/stations\/[A-Za-z0-9_-]+(\/\d+\/[A-Za-z0-9-]+)?$|^\/library\/metadata\/\d+\/station\/[A-Za-z0-9_-]+$/
export const MIX_PATH = /^\/(library|playlists|hubs)\/[A-Za-z0-9/_.,-]+(\?[A-Za-z0-9=&%_.,:-]*)?$/

const libraryUri = (machine: string, path: string) => `server://${machine}/${LIBRARY}${path}`
const tracksUri = (machine: string, keys: number[]) => libraryUri(machine, `/library/metadata/${keys.join(',')}`)

/** What Plex makes a queue from, for what's to be played. */
export function sourceUri(machine: string, source: QueueSource): string {
  const refuse = (why: string) => new ApiError(422, why)
  switch (source.kind) {
    case 'songs':
      if (!source.rating_keys?.length) throw refuse('No tracks')
      return tracksUri(machine, source.rating_keys)
    case 'station': {
      if (!source.station || !STATION_PATH.test(source.station)) throw refuse('Which station?')
      const query = [
        source.station.includes('/station/') ? 'type=10' : '',
        source.max_degrees ? `maxDegreesOfSeparation=${source.max_degrees}` : '',
      ]
        .filter(Boolean)
        .join('&')
      return libraryUri(machine, source.station + (query ? `?${query}` : ''))
    }
    case 'mix':
      if (!source.mix || !MIX_PATH.test(source.mix) || source.mix.includes('..')) throw refuse('Which mix?')
      return libraryUri(machine, source.mix)
  }
  if (source.key == null) throw refuse('Which one?')
  if (source.kind === 'playlist') return libraryUri(machine, `/playlists/${source.key}/items`)
  if (source.kind === 'collection') return libraryUri(machine, `/library/collections/${source.key}/children`)
  return libraryUri(machine, `/library/metadata/${source.key}`)
}

// --- what a queue's tracks carry -------------------------------------------------------------

/** A loudness ramp, "db seconds;db seconds;…" (the level as an intro rises, or as an ending
 * falls), as (dB, seconds) pairs. */
export function parseRamp(value: unknown): number[][] {
  if (typeof value !== 'string') return []
  const out: number[][] = []
  for (const pair of value.split(';')) {
    const parts = pair.trim().split(/\s+/)
    if (parts.length !== 2) continue
    const [db, s] = parts.map(Number)
    if (Number.isFinite(db) && Number.isFinite(s)) out.push([db, s])
  }
  return out
}

type PlexStream = Record<string, unknown> & { streamType?: number }
type PlexItem = Record<string, unknown> & {
  Media?: (Record<string, unknown> & { Part?: (Record<string, unknown> & { Stream?: PlexStream[] })[] })[]
}

const num = (v: unknown): number | null => (v == null || v === '' || !Number.isFinite(Number(v)) ? null : Number(v))
const int = (v: unknown): number | null => {
  const n = num(v)
  return n === null ? null : Math.trunc(n)
}
const str = (v: unknown): string | null => (typeof v === 'string' && v ? v : null)

export function queueItem(item: PlexItem): QueueItem {
  const media = item.Media?.[0] ?? {}
  const part = media.Part?.[0] ?? {}
  const stream: PlexStream = part.Stream?.find((s) => s.streamType === 2) ?? {}
  const key = str(part.key)
  return {
    item_id: Number(item.playQueueItemID),
    rating_key: Number(item.ratingKey),
    title: String(item.title ?? ''),
    artist: str(item.originalTitle) ?? str(item.grandparentTitle),
    album: str(item.parentTitle),
    album_rating_key: int(item.parentRatingKey),
    artist_rating_key: int(item.grandparentRatingKey),
    duration_ms: int(item.duration),
    thumb: str(item.parentThumb) ?? str(item.thumb),
    user_rating: num(item.userRating),
    codec: str(stream.codec) ?? str(media.audioCodec),
    container: str(media.container),
    bitrate: int(stream.bitrate ?? media.bitrate),
    sampling_rate: int(stream.samplingRate),
    bit_depth: int(stream.bitDepth),
    loudness: num(stream.loudness),
    gain: num(stream.gain),
    peak: num(stream.peak),
    album_gain: num(stream.albumGain),
    album_peak: num(stream.albumPeak),
    start_ramp: parseRamp(stream.startRamp),
    end_ramp: parseRamp(stream.endRamp),
    part: key?.startsWith('/library/parts/') ? key : null,
    colour: null,
    year: null,
    cover_of: null,
  }
}

const itemsOf = (container: Record<string, unknown>) =>
  ((container.Metadata as PlexItem[] | undefined) ?? []).filter((i) => i.playQueueItemID != null)

export function queueOf(container: Record<string, unknown>): Queue {
  return {
    queue_id: Number(container.playQueueID),
    version: int(container.playQueueVersion) ?? 1,
    selected_item_id: int(container.playQueueSelectedItemID),
    total: int(container.playQueueTotalCount) ?? 0,
    shuffled: Boolean(container.playQueueShuffled),
    items: itemsOf(container).map(queueItem),
  }
}

// --- what Plekstender adds -------------------------------------------------------------------

type Known<T> = { value: T | null; at: number }
const KEEP_MS = 10 * 60 * 1000 // (a colour worked out since shows within a while)
const albumsKnown = new Map<string, Known<{ colour: string | null; year: number | null }>>()
const coversKnown = new Map<string, Known<CoverOf>>()

/** The queue's tracks with what Plekstender knows of them (asked once in a while for each);
 * as they are when it can't be reached. */
async function withExtras(serverId: number, queue: Queue): Promise<Queue> {
  const now = Date.now()
  const fresh = <T>(map: Map<string, Known<T>>, key: number) => {
    const k = map.get(`${serverId}:${key}`)
    return k && now - k.at < KEEP_MS ? k : null
  }
  const albumKeys = [...new Set(queue.items.map((i) => i.album_rating_key).filter((k): k is number => k != null))]
  const trackKeys = [...new Set(queue.items.map((i) => i.rating_key))]
  const askAlbums = albumKeys.filter((k) => !fresh(albumsKnown, k)).slice(0, 200)
  const askTracks = trackKeys.filter((k) => !fresh(coversKnown, k)).slice(0, 200)
  if (askAlbums.length || askTracks.length) {
    try {
      const { data } = await api.GET('/api/servers/{server_id}/player/queue-extras', {
        params: { path: { server_id: serverId }, query: { rating_keys: askTracks, album_keys: askAlbums } },
      })
      if (data) {
        if (albumsKnown.size + coversKnown.size > 4000) {
          albumsKnown.clear()
          coversKnown.clear()
        }
        const albums = new Map(data.albums.map((a) => [a.rating_key, a]))
        const covers = new Map(data.covers.map((c) => [c.rating_key, c.cover_of]))
        for (const k of askAlbums) {
          const a = albums.get(k)
          albumsKnown.set(`${serverId}:${k}`, { value: a ? { colour: a.colour ?? null, year: a.year ?? null } : null, at: now })
        }
        for (const k of askTracks) coversKnown.set(`${serverId}:${k}`, { value: covers.get(k) ?? null, at: now })
      }
    } catch {
      // (Plekstender can't be reached: the queue plays all the same)
    }
  }
  return {
    ...queue,
    items: queue.items.map((i) => {
      const album = i.album_rating_key != null ? albumsKnown.get(`${serverId}:${i.album_rating_key}`)?.value : null
      return {
        ...i,
        colour: album?.colour ?? null,
        year: album?.year ?? null,
        cover_of: coversKnown.get(`${serverId}:${i.rating_key}`)?.value ?? null,
      }
    }),
  }
}

// --- one writer per queue --------------------------------------------------------------------

const held = new Map<string, Promise<unknown>>()

/** One writer at a time for one queue: across this browser's windows (Web Locks), or within
 * this one where those aren't there. */
async function queueLock<T>(serverId: number, queueId: number, fn: () => Promise<T>): Promise<T> {
  const name = `plekstender-queue-${serverId}-${queueId}`
  if (typeof navigator !== 'undefined' && navigator.locks?.request) return navigator.locks.request(name, fn)
  const before = held.get(name) ?? Promise.resolve()
  const mine = before.catch(() => undefined).then(fn)
  held.set(name, mine)
  try {
    return await mine
  } finally {
    if (held.get(name) === mine) held.delete(name)
  }
}

/** Whether `wanted` is in `ids` as one run, in that order. */
export function inOrder(ids: number[], wanted: number[]): boolean {
  if (!wanted.length || !ids.includes(wanted[0])) return false
  const start = ids.indexOf(wanted[0])
  return wanted.every((id, i) => ids[start + i] === id)
}

const ids = (container: Record<string, unknown>) => itemsOf(container).map((i) => Number(i.playQueueItemID))

// Reading towards a queue's end: this many items a step, at most this many steps.
export const END = { step: 100, steps: 100 }

/** The queue's last item (null: it's empty). Read in steps from the selected one: windows
 * centred on the last item seen, until nothing comes after it. */
async function lastItem(serverId: number, queueId: number): Promise<number | null> {
  let container = await plexCall(serverId, 'GET', `/playQueues/${queueId}`, { window: END.step })
  let last: number | null = null
  for (let n = 0; n < END.steps; n++) {
    const seen = ids(container)
    if (!seen.length) return last
    const after = last !== null && seen.includes(last) ? seen.slice(seen.indexOf(last) + 1) : seen
    if (last !== null && !after.length) return last
    last = seen[seen.length - 1]
    container = await plexCall(serverId, 'GET', `/playQueues/${queueId}`, { center: last, window: END.step })
  }
  return last
}

/** Whether item `itemId` is track `key`, as far as what Plex sent shows (an item it didn't
 * send can't be told: not taken on trust). */
const isTrack = (container: Record<string, unknown>, itemId: number, key: number) =>
  itemsOf(container).some((i) => Number(i.playQueueItemID) === itemId && Number(i.ratingKey) === key)

/** The queue item of track `key` added last (item ids only grow), in what Plex sent. */
function newest(container: Record<string, unknown>, key: number): number | null {
  const found = itemsOf(container)
    .filter((i) => Number(i.ratingKey) === key)
    .map((i) => Number(i.playQueueItemID))
  return found.length ? Math.max(...found) : null
}

/** Puts tracks into a queue, in the order given: after item `after` (following each other, then
 * whatever came after it), or at the end. Their item ids back. */
async function insertInOrder(serverId: number, queueId: number, ratingKeys: number[], after: number | null): Promise<number[]> {
  const machine = await plexMachine(serverId)
  const added: number[] = []
  // (Plex's own "at the end" puts them after whatever was added before, the tracks after that
  // still to come: the end is after the last item.)
  if (after === null) after = await lastItem(serverId, queueId)
  let anchor = after
  for (const key of ratingKeys) {
    const container = await plexCall(serverId, 'PUT', `/playQueues/${queueId}`, {
      uri: tracksUri(machine, [key]),
      ...(anchor !== null ? { after: anchor } : {}),
    })
    let id = int(container.playQueueLastAddedItemID)
    if (id === null || !isTrack(container, id, key)) {
      // Plex's word for which item it added isn't always this track's: a station's queue
      // (Library Radio's) doesn't say, and sometimes it names an older item (one played before,
      // or another queue's), which mustn't be moved. It's the newest item of this track (item
      // ids only grow), around where it went.
      id = newest(container, key)
      if (id === null && anchor !== null) {
        id = newest(await plexCall(serverId, 'GET', `/playQueues/${queueId}`, { center: anchor, window: 10 }), key)
      }
    }
    if (id === null) throw new ApiError(502, 'Plex couldn’t do that')
    added.push(id)
    anchor = id
  }
  await checkOrder(serverId, queueId, after, added)
  return added
}

async function checkOrder(serverId: number, queueId: number, after: number | null, added: number[], tries = 3): Promise<void> {
  const wanted = [...(after !== null ? [after] : []), ...added]
  for (let attempt = 0; attempt < tries; attempt++) {
    let seen = ids(await plexCall(serverId, 'GET', `/playQueues/${queueId}`, { center: wanted[0], window: added.length + 8 }))
    if (inOrder(seen, wanted)) return
    console.warn(`Play queue ${queueId}: tracks out of order after adding (try ${attempt + 1}), putting them right`)
    // Each track after the one it should follow, from the first on.
    for (const [i, itemId] of added.entries()) {
      const follows = after !== null ? wanted[i] : i ? added[i - 1] : null
      if (follows === null) continue
      const here = seen.indexOf(itemId)
      if (here <= 0 || seen[here - 1] !== follows) {
        await plexCall(serverId, 'PUT', `/playQueues/${queueId}/items/${itemId}/move`, { after: follows })
        seen = seen.filter((x) => x !== itemId)
        seen.splice(seen.includes(follows) ? seen.indexOf(follows) + 1 : seen.length, 0, itemId)
      }
    }
  }
  throw new ApiError(409, 'The tracks couldn’t be put in order')
}

// --- the queue, for the player ---------------------------------------------------------------

/** Starts a play queue (as Plexamp starts one: with each track's loudness ramps). */
export async function createQueue(serverId: number, source: QueueSource): Promise<Queue> {
  const uri = sourceUri(await plexMachine(serverId), source)
  const container = await plexCall(serverId, 'POST', '/playQueues', {
    type: 'audio',
    uri,
    shuffle: source.shuffle ? 1 : 0,
    repeat: 0,
    includeChapters: 0,
    includeLoudnessRamps: 1,
    ...(source.start_rating_key != null ? { key: `/library/metadata/${source.start_rating_key}` } : {}),
  })
  return withExtras(serverId, queueOf(container))
}

/** Part of a queue: `window` tracks either side of item `center` (or the selected one). */
export async function fetchQueue(serverId: number, queueId: number, center?: number, window = 30): Promise<Queue> {
  const container = await plexCall(serverId, 'GET', `/playQueues/${queueId}`, {
    window,
    includeLoudnessRamps: 1,
    ...(center != null ? { center } : {}),
  })
  return withExtras(serverId, queueOf(container))
}

/** Puts tracks into the queue, in exactly this order (after an item, or at the end). */
export async function addToQueue(serverId: number, queueId: number, ratingKeys: number[], afterItemId: number | null): Promise<Queue> {
  if (!ratingKeys.length) throw new ApiError(422, 'No tracks')
  const added = await queueLock(serverId, queueId, () => insertInOrder(serverId, queueId, ratingKeys, afterItemId))
  return fetchQueue(serverId, queueId, added[0], ratingKeys.length + 5)
}

/** Moves an item after another (or, with `afterItemId` null, to the start). */
export async function moveInQueue(serverId: number, queueId: number, itemId: number, afterItemId: number | null): Promise<Queue> {
  const container = await queueLock(serverId, queueId, () =>
    plexCall(serverId, 'PUT', `/playQueues/${queueId}/items/${itemId}/move`, afterItemId !== null ? { after: afterItemId } : {}),
  )
  return withExtras(serverId, queueOf(container))
}

/** Shuffles what's after the playing track, or puts the queue back in its order. */
export async function shuffleQueue(serverId: number, queueId: number, shuffle: boolean): Promise<Queue> {
  const container = await queueLock(serverId, queueId, () =>
    plexCall(serverId, 'PUT', `/playQueues/${queueId}/${shuffle ? 'shuffle' : 'unshuffle'}`),
  )
  return withExtras(serverId, queueOf(container))
}

export async function removeFromQueue(serverId: number, queueId: number, itemId: number): Promise<void> {
  await queueLock(serverId, queueId, () => plexCall(serverId, 'DELETE', `/playQueues/${queueId}/items/${itemId}`))
}

/** For tests: forget what Plekstender said. */
export function resetQueueExtras(): void {
  albumsKnown.clear()
  coversKnown.clear()
}
