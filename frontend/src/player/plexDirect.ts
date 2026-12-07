import { isAway } from '../away'
import { ApiError, api, unwrap } from '../api/client'
import { playerId, type QueueItem } from '../api/player'

/**
 * The music comes straight from Plex, never through Plekstender: the Plex server's address
 * that answers from here, and a short-lived token for that server only (Plekstender makes it;
 * the person's own token never reaches the browser).
 *
 * Found once a server (and again after a few hours, before the token runs out, or when a
 * track from Plex fails): all of the server's addresses are tried at once, and the first in
 * plex.tv's order that answers is used (its own network's before the rest). An address only
 * counts if Plex lets this page read from it (CORS: Plex allows it on requests with a token),
 * because the player's sound goes through Web Audio (levelling, the equaliser), where audio
 * from elsewhere without that plays as silence. On a page served over https, only https
 * addresses (plex.direct's, or one of your own) can be used.
 *
 * In the desktop app, when Plekstender can't say (it's away), the app does: signed in to Plex
 * itself, it finds the same server (the one Plekstender last said, kept here) and makes the
 * short-lived token itself (the bridge's `plexDirect`, version 4).
 *
 * Files are played as they are, in byte ranges (seeking). What needs converting (the person's
 * quality, or a format the browser can't play) Plex converts, to MP3: a stream with no length
 * and no ranges, so it's started again from where it's moved to (`offset`).
 */

type Direct = { serverId: number; base: string; token: string; client: string; machine: string; at: number }

/** What the player says when Plex can't be reached from here. */
export const UNREACHABLE = 'Your Plex server can’t be reached from this browser, so nothing can play. Try again in a while.'

const PROBE_MS = 3000
const FRESH_MS = 6 * 60 * 60 * 1000 // (Plex's short-lived tokens last two days)

let found: Direct | null = null
let finding: { serverId: number; promise: Promise<Direct | null> } | null = null

async function answers(base: string, token: string): Promise<boolean> {
  try {
    // (The token in the address, as the audio has it: no header of its own, so no preflight.)
    const resp = await fetch(`${base}/library/sections?X-Plex-Token=${encodeURIComponent(token)}`, {
      mode: 'cors',
      credentials: 'omit',
      headers: { Accept: 'application/json' },
      signal: AbortSignal.timeout(PROBE_MS),
    })
    return resp.ok
  } catch {
    return false // (unreachable, too slow, or Plex doesn't let this page read from it)
  }
}

/** A way to Plex: the server's addresses and a short-lived token, as Plekstender (or the app)
 * gives it. */
type Way = { connections: { uri: string }[]; token: string | null; client: string; machine: string }

/** Which Plex server a server of Plekstender's is, and the player's Plex name there: kept from
 * Plekstender's last answer, for when the app finds the way itself. */
const knownKey = (serverId: number) => `plekstender-plex-${serverId}`

function known(serverId: number): { machine: string; client: string } | null {
  try {
    const kept: unknown = JSON.parse(localStorage.getItem(knownKey(serverId)) ?? 'null')
    const k = kept as { machine?: unknown; client?: unknown } | null
    return k && typeof k.machine === 'string' && typeof k.client === 'string' ? { machine: k.machine, client: k.client } : null
  } catch {
    return null
  }
}

async function fromPlekstender(serverId: number): Promise<Way | null> {
  try {
    const way = await unwrap(api.POST('/api/servers/{server_id}/player/direct', { params: { path: { server_id: serverId } } }))
    if (way.machine) {
      try {
        localStorage.setItem(knownKey(serverId), JSON.stringify({ machine: way.machine, client: way.client }))
      } catch {
        // (Not kept: the app can't stand in for Plekstender here.)
      }
    }
    return way.token ? way : null
  } catch {
    return null // (Plekstender couldn't say)
  }
}

type AppWay = { connections: { uri: string; local: boolean }[]; token: string; client: string }
type AppBridge = { version: number; plexDirect?: (machine: string) => Promise<AppWay | null> }

/** The desktop app's way to the same Plex server, when it's signed in to Plex (bridge 4). */
async function fromApp(serverId: number): Promise<Way | null> {
  const app = (window as { plekstender?: { native?: AppBridge } }).plekstender?.native
  const k = known(serverId)
  if (!k || !app || app.version < 4 || typeof app.plexDirect !== 'function') return null
  try {
    const way = await app.plexDirect(k.machine)
    // (As the same Plex player as before: Plekstender's name for it.)
    return way ? { connections: way.connections, token: way.token, client: k.client, machine: k.machine } : null
  } catch {
    return null
  }
}

async function find(serverId: number): Promise<Direct | null> {
  try {
    // (Away from Plekstender, away.ts: the app straight away, rather than wait on Plekstender.)
    const way = (isAway() ? null : await fromPlekstender(serverId)) ?? (await fromApp(serverId))
    if (!way?.token) return null
    const { connections, client, machine } = way
    const token = way.token
    const secure = location.protocol === 'https:'
    const bases = connections.map((c) => c.uri.replace(/\/+$/, '')).filter((b) => !secure || b.startsWith('https://'))
    // All at once (one that doesn't answer takes the whole wait); the first in order that does.
    const tries = bases.map((base) => answers(base, token))
    for (const [i, ok] of tries.entries()) if (await ok) return { serverId, base: bases[i], token, client, machine, at: Date.now() }
  } catch {
    // (No way found)
  }
  return null
}

/** The way to Plex for this server: found once, then kept (until it's old, or `stale`). */
export function prepareDirect(serverId: number): Promise<Direct | null> {
  if (found?.serverId === serverId && Date.now() - found.at < FRESH_MS) return Promise.resolve(found)
  if (finding?.serverId === serverId) return finding.promise
  const promise = find(serverId).then((d) => {
    if (finding?.promise === promise) finding = null
    if (d) found = d
    return d
  })
  finding = { serverId, promise }
  return promise
}

/** Whether there's a way to Plex for this server now. */
export function hasDirect(serverId: number): boolean {
  return found?.serverId === serverId
}

/** Where a track comes from: its file as it is, or (`target`: kbps) Plex's MP3 of it, from
 * `offset` seconds. Null: no way to Plex (yet). */
export function plexSource(serverId: number, item: QueueItem, target: number | null, offset = 0): string | null {
  if (!found || found.serverId !== serverId) return null
  if (Date.now() - found.at >= FRESH_MS) void prepareDirect(serverId) // (a fresh token, for the next)
  const token = encodeURIComponent(found.token)
  if (target === null) return item.part ? `${found.base}${item.part}?X-Plex-Token=${token}` : null
  const session = `${playerId()}-${item.item_id}-${Math.round(offset)}`
  const params = new URLSearchParams({
    path: `/library/metadata/${item.rating_key}`,
    mediaIndex: '0',
    partIndex: '0',
    protocol: 'http',
    directPlay: '0',
    directStream: '0',
    hasMDE: '1',
    musicBitrate: String(target),
    session,
    'X-Plex-Session-Identifier': session,
    'X-Plex-Client-Identifier': clientId(found),
    'X-Plex-Product': 'Plekstender',
    'X-Plex-Platform': 'Chrome',
  })
  if (offset > 0) params.set('offset', String(Math.floor(offset)))
  return `${found.base}/music/:/transcode/universal/start.mp3?${params}&X-Plex-Token=${token}`
}

/** A picture from Plex (a cover: an item's `thumb`), scaled by Plex to `size` pixels square
 * at most, at the address found and with its short-lived token (for a Chromecast, say). Null:
 * no picture, or no way to Plex. */
export function plexPhoto(serverId: number, thumb: string | null | undefined, size = 1200): string | null {
  if (!thumb || !found || found.serverId !== serverId) return null
  const params = new URLSearchParams({ url: thumb, width: String(size), height: String(size), minSize: '1', upscale: '1' })
  return `${found.base}/photo/:/transcode?${params}&X-Plex-Token=${encodeURIComponent(found.token)}`
}

// --- a track's streams: its loudness along it, its lyrics -----------------------------------

type Streams = { audio: number | null; lyrics: string | null }
const streams = new Map<string, Promise<Streams | null>>()

/** Something of Plex's, as JSON (null: no way there, or Plex said no). */
async function plexJson(serverId: number, path: string, params: Record<string, string> = {}): Promise<unknown> {
  const d = await prepareDirect(serverId)
  if (!d) return null
  const query = new URLSearchParams({ ...params, 'X-Plex-Token': d.token })
  const resp = await fetch(`${d.base}${path}?${query}`, { mode: 'cors', credentials: 'omit', headers: { Accept: 'application/json' } })
  return resp.ok ? resp.json() : null
}

type PlexStream = { streamType?: number; id?: number; key?: string; codec?: string }
type PlexMeta = { MediaContainer?: { Metadata?: { Media?: { Part?: { Stream?: PlexStream[] }[] }[] }[] } }

/** A track's audio stream (its loudness is Plex's analysis of it) and lyrics stream (a timed
 * file before plain text), from its metadata: asked once a track. */
function trackStreams(serverId: number, ratingKey: number): Promise<Streams | null> {
  const key = `${serverId}:${ratingKey}`
  let found = streams.get(key)
  if (!found) {
    found = plexJson(serverId, `/library/metadata/${ratingKey}`)
      .then((data) => {
        if (!data) return null
        const all = ((data as PlexMeta).MediaContainer?.Metadata?.[0]?.Media ?? []).flatMap((m) =>
          (m.Part ?? []).flatMap((p) => p.Stream ?? []),
        )
        const audio = all.find((st) => st.streamType === 2 && st.id != null)
        const lyrics = all
          .filter((st) => st.streamType === 4 && (st.key ?? '').startsWith('/library/streams/'))
          .sort((a, b) => Number((b.codec ?? '').toLowerCase() === 'lrc') - Number((a.codec ?? '').toLowerCase() === 'lrc'))
        return { audio: audio?.id ?? null, lyrics: lyrics[0]?.key ?? null }
      })
      .catch(() => null)
    if (streams.size > 500) streams.clear()
    streams.set(key, found)
    void found.then((f) => f === null && streams.delete(key)) // (asked again next time)
  }
  return found
}

/** A track's loudness along it (dB, `points` of them), from Plex's analysis of its audio (what
 * Plexamp draws its progress curve with); empty when it hasn't been analysed. */
export async function plexLevels(serverId: number, ratingKey: number, points = 128): Promise<number[]> {
  const audio = (await trackStreams(serverId, ratingKey))?.audio
  if (audio == null) return []
  const data = (await plexJson(serverId, `/library/streams/${audio}/levels`, { subsample: String(points) }).catch(() => null)) as {
    MediaContainer?: { Level?: { v?: number | string }[] }
  } | null
  return (data?.MediaContainer?.Level ?? []).map((l) => Number(l.v)).filter((v) => Number.isFinite(v))
}

/** A track's lyrics file (LRC or text) from Plex, or null. */
export async function plexLyricsText(serverId: number, ratingKey: number): Promise<string | null> {
  const key = (await trackStreams(serverId, ratingKey))?.lyrics
  const d = key ? await prepareDirect(serverId) : null
  if (!key || !d) return null
  const resp = await fetch(`${d.base}${key}?X-Plex-Token=${encodeURIComponent(d.token)}`, { mode: 'cors', credentials: 'omit' })
  return resp.ok ? resp.text() : null
}

/** This player's name in Plex, so Plex sees one player for its queue, its plays and its
 * conversions. */
const clientId = (d: Direct) => `${d.client}-${playerId()}`

/** Who's asking, as Plex's own players say it (in the address: a header of our own would make
 * the browser ask Plex first, for each call). */
const asPlayer = (d: Direct) => ({
  'X-Plex-Client-Identifier': clientId(d),
  'X-Plex-Product': 'Plekstender',
  'X-Plex-Device': 'Browser',
  'X-Plex-Device-Name': 'Plekstender player',
  'X-Plex-Platform': 'Chrome',
})

/** The Plex server's machine identifier (for its play queues' addresses), once found. */
export async function plexMachine(serverId: number): Promise<string> {
  const d = await prepareDirect(serverId)
  if (!d) throw new ApiError(503, UNREACHABLE)
  return d.machine
}

/** Asks Plex as this player (its play queues), its answer's MediaContainer back. Fails as
 * Plekstender's own calls do (`ApiError`): 503 when Plex can't be reached from here, 404 when
 * it hasn't got it, 502 when it said no. */
export async function plexCall(
  serverId: number,
  method: 'GET' | 'POST' | 'PUT' | 'DELETE',
  path: string,
  params: Record<string, string | number> = {},
): Promise<Record<string, unknown>> {
  const d = await prepareDirect(serverId)
  if (!d) throw new ApiError(503, UNREACHABLE)
  const query = new URLSearchParams({
    ...Object.fromEntries(Object.entries(params).map(([k, v]) => [k, String(v)])),
    ...asPlayer(d),
    'X-Plex-Token': d.token,
  })
  let resp: Response
  try {
    resp = await fetch(`${d.base}${path}?${query}`, { method, mode: 'cors', credentials: 'omit', headers: { Accept: 'application/json' } })
  } catch {
    staleDirect(serverId) // (the address stopped answering: looked for again next time)
    throw new ApiError(503, UNREACHABLE)
  }
  if (resp.status === 401) staleDirect(serverId) // (the token ran out)
  if (resp.status === 404) throw new ApiError(404, 'Not on the server')
  if (!resp.ok) throw new ApiError(502, 'Plex couldn’t do that')
  const data = (await resp.json().catch(() => null)) as { MediaContainer?: Record<string, unknown> } | null
  return data?.MediaContainer ?? {}
}

/** The player's state for the person's Now Playing and play counts in Plex, as Plexamp tells
 * it: `state` (playing, paused, buffering, stopped), where (`time` ms) and the track. Told
 * straight to Plex, as this player; nothing without a way there. */
export function plexTimeline(serverId: number, params: Record<string, string | number>): void {
  if (!found || found.serverId !== serverId) return
  const query = new URLSearchParams({
    ...Object.fromEntries(Object.entries(params).map(([k, v]) => [k, String(v)])),
    hasMDE: '1',
    ...asPlayer(found),
  })
  // (keepalive: a "stopped" sent as the page closes still gets there.)
  void fetch(`${found.base}/:/timeline?${query}&X-Plex-Token=${encodeURIComponent(found.token)}`, {
    mode: 'cors',
    credentials: 'omit',
    keepalive: true,
  }).catch(() => undefined)
}

/** Whether an address is one of Plex's conversions. */
export function isConversion(src: string): boolean {
  return src.includes('/music/:/transcode/universal/start')
}

/** Tells Plex a conversion isn't wanted any more (it would otherwise run on a while). */
export function stopConversion(src: string): void {
  if (!found || !isConversion(src) || !src.startsWith(`${found.base}/`)) return
  const session = new URL(src).searchParams.get('session')
  if (!session) return
  const url = `${found.base}/music/:/transcode/universal/stop?session=${encodeURIComponent(session)}&X-Plex-Token=${encodeURIComponent(found.token)}`
  void fetch(url, { mode: 'cors', credentials: 'omit' }).catch(() => undefined)
}

/** A track from Plex failed: the way there is looked for again (the token may have run out,
 * or the address stopped answering). */
export function staleDirect(serverId: number): void {
  if (found?.serverId === serverId) found = { ...found, at: 0 }
}

/** For tests: forget what was found. */
export function resetDirect(): void {
  found = null
  finding = null
  streams.clear()
}

// --- what sounds alike (Plex's sonic analysis, with Plex Pass) --------------------------------

/** A track as Plex lists it among the alike or along a path. */
export type PlexTrack = { key: number; title: string; artist: string | null; type: string }

const tracksOf = (container: Record<string, unknown>): PlexTrack[] =>
  ((container.Metadata as Record<string, unknown>[] | undefined) ?? [])
    .map((m) => ({
      key: Number(m.ratingKey),
      title: String(m.title ?? ''),
      artist: (m.originalTitle as string | undefined) ?? (m.grandparentTitle as string | undefined) ?? null,
      type: String(m.type ?? 'track'),
    }))
    .filter((t) => Number.isInteger(t.key) && t.key > 0)

/** The tracks that sound most like one, closest first; none without Plex's sonic analysis (or
 * a way to Plex). */
export async function plexNearest(serverId: number, ratingKey: number, limit = 40): Promise<PlexTrack[]> {
  try {
    return tracksOf(await plexCall(serverId, 'GET', `/library/metadata/${ratingKey}/nearest`, { limit, maxDistance: 0.25 }))
  } catch {
    return []
  }
}

/** The tracks Plex's sonic path leads along from one to the other, in order (the two ends left
 * out), as Plexamp's DJs ask for it; none without the analysis. */
export async function plexSonicPath(serverId: number, section: string, start: number, end: number): Promise<number[]> {
  try {
    const path = await plexCall(serverId, 'GET', `/library/sections/${section}/computePath`, {
      startID: start,
      endID: end,
      excludeElements: 'Media,Genre,Mood,Style',
    })
    return tracksOf(path)
      .map((t) => t.key)
      .filter((k) => k !== start && k !== end)
  } catch {
    return []
  }
}
