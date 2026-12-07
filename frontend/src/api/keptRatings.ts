import { isAway, kept } from '../away'
import { plexCall } from '../player/plexDirect'
import { api, ApiError, unwrap } from './client'

/**
 * Rating, away from Plekstender too (away.ts): a rating made while Plekstender can't be
 * reached goes straight to Plex (where it counts: Plex keeps your ratings) and is kept here,
 * then sent to Plekstender once it answers again, as of when it was made, so its own list of
 * your ratings, and undo, have it at once rather than at its next look at Plex.
 */

const KEY = 'plekstender-kept-ratings'

/** A rating made away, for Plekstender. `user`: who made it (the app may be signed in as
 * someone else by the time Plekstender's back); `at`: when. */
type KeptRating = { user: number; serverId: number; ratingKey: number; rating: number | null; at: string }

function load(): KeptRating[] {
  try {
    const list: unknown = JSON.parse(localStorage.getItem(KEY) ?? '[]')
    return Array.isArray(list) ? (list as KeptRating[]) : []
  } catch {
    return []
  }
}

function save(list: KeptRating[]): void {
  try {
    if (list.length) localStorage.setItem(KEY, JSON.stringify(list))
    else localStorage.removeItem(KEY)
  } catch {
    // (Not kept: Plekstender learns it from Plex at its next look.)
  }
}

const same = (a: KeptRating, b: KeptRating) => a.user === b.user && a.serverId === b.serverId && a.ratingKey === b.ratingKey

/** Rate a track, album or artist (0-10, half stars = 1; null clears). */
export async function rateItem(serverId: number, ratingKey: number, rating: number | null): Promise<void> {
  if (!isAway()) {
    await unwrap(
      api.POST('/api/servers/{server_id}/ratings', { params: { path: { server_id: serverId } }, body: { rating_key: ratingKey, rating } }),
    )
    return
  }
  const user = kept()?.me.id
  if (user !== undefined) {
    const made: KeptRating = { user, serverId, ratingKey, rating, at: new Date().toISOString() }
    save([...load().filter((r) => !same(r, made)), made])
  }
  try {
    await plexCall(serverId, 'PUT', '/:/rate', { key: ratingKey, identifier: 'com.plexapp.plugins.library', rating: rating ?? -1 })
  } catch (error) {
    // Kept, Plekstender puts it in Plex once it's back. (Not kept, nowhere to go: say so.)
    if (user === undefined) throw error
  }
}

let sending: Promise<number[]> | null = null

/** Sends Plekstender what `user` rated away, now it answers, oldest first: the servers any
 * went to. One it can't find (gone from the library) is dropped; any other failure leaves the
 * rest for next time. (Once at a time.) */
export function sendKeptRatings(user: number): Promise<number[]> {
  sending ??= send(user).finally(() => {
    sending = null
  })
  return sending
}

async function send(user: number): Promise<number[]> {
  const sent = new Set<number>()
  for (const r of load().filter((k) => k.user === user)) {
    try {
      await unwrap(
        api.POST('/api/servers/{server_id}/ratings', {
          params: { path: { server_id: r.serverId } },
          body: { rating_key: r.ratingKey, rating: r.rating, rated_at: r.at },
        }),
      )
      sent.add(r.serverId)
    } catch (error) {
      if (!(error instanceof ApiError && [403, 404, 422].includes(error.status))) break
    }
    save(load().filter((k) => !(same(k, r) && k.at === r.at)))
  }
  return [...sent]
}
