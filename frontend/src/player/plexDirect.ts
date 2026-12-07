import { api, unwrap } from '../api/client'
import type { QueueItem } from '../api/player'

/**
 * Playing straight from Plex, rather than through Plekstender: the Plex server's address that
 * answers from here, and a short-lived token for that server only (Plekstender makes it; the
 * person's own token never reaches the browser).
 *
 * Found once a server (and again after a few hours, before the token runs out): each of the
 * server's addresses is tried in turn, its own network's first. An address only counts if
 * Plex lets this page read from it (CORS), because the player's sound goes through Web Audio
 * (levelling, the equaliser), where audio from elsewhere without that plays as silence. On a
 * page served over https, only https addresses (plex.direct's) can be used.
 *
 * Where none answers, or a track from Plex fails to play, the player plays through Plekstender
 * as before, for the rest of the session.
 */

type Direct = { serverId: number; base: string; token: string; at: number }

const PROBE_MS = 3000
const FRESH_MS = 6 * 60 * 60 * 1000 // (Plex's short-lived tokens last two days)

let found: Direct | null = null
let finding: { serverId: number; promise: Promise<Direct | null> } | null = null
const gaveUp = new Set<number>()

async function answers(base: string, token: string): Promise<boolean> {
  try {
    // (The token in the address, as the audio has it: no header of its own, so no preflight.)
    const resp = await fetch(`${base}/identity?X-Plex-Token=${encodeURIComponent(token)}`, {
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

async function find(serverId: number): Promise<Direct | null> {
  try {
    const { connections, token } = await unwrap(
      api.POST('/api/servers/{server_id}/player/direct', { params: { path: { server_id: serverId } } }),
    )
    if (!token) return null
    const secure = location.protocol === 'https:'
    for (const c of connections) {
      const base = c.uri.replace(/\/+$/, '')
      if (secure && !base.startsWith('https://')) continue
      if (await answers(base, token)) return { serverId, base, token, at: Date.now() }
    }
  } catch {
    // (Plekstender couldn't say: through it, as before)
  }
  return null
}

/** Looks for a way to Plex for this server (in the background; the player carries on through
 * Plekstender until it's found). */
export function prepareDirect(serverId: number): Promise<Direct | null> {
  if (gaveUp.has(serverId)) return Promise.resolve(null)
  if (found?.serverId === serverId && Date.now() - found.at < FRESH_MS) return Promise.resolve(found)
  if (finding?.serverId === serverId) return finding.promise
  const promise = find(serverId).then((d) => {
    if (finding?.promise === promise) finding = null
    if (!gaveUp.has(serverId) && d) found = d
    return d
  })
  finding = { serverId, promise }
  return promise
}

/** The track's file straight from Plex, when there's a way there and it's played as it is
 * (not converted); null: through Plekstender. */
export function directUrl(serverId: number, item: QueueItem): string | null {
  if (!found || found.serverId !== serverId || gaveUp.has(serverId) || !item.part) return null
  if (Date.now() - found.at >= FRESH_MS) {
    void prepareDirect(serverId) // (a fresh token for the tracks after this one)
  }
  return `${found.base}${item.part}?X-Plex-Token=${encodeURIComponent(found.token)}`
}

/** Whether an address is one of Plex's (straight from Plex). */
export function isDirect(src: string): boolean {
  return Boolean(found && src.startsWith(`${found.base}/`))
}

/** A track from Plex wouldn't play: through Plekstender for this server, for the session. */
export function giveUpDirect(serverId: number): void {
  gaveUp.add(serverId)
  if (found?.serverId === serverId) found = null
}

/** For tests: forget what was found. */
export function resetDirect(): void {
  found = null
  finding = null
  gaveUp.clear()
}
