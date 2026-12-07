import type { Schemas } from '../api/client'
import type { GuestDj, DjAnswer, RadioSong } from '../player/dj/guest'
import type { MoarPick } from '../player/dj/moar'
import { call } from './queuesAsCalls'

/**
 * Stand-ins for the DJs (which pick in the player), for the engine's tests: each is asked as a
 * plain request, as Plekstender was once asked, so a test's fetch fake answers it and can see
 * what was asked. The DJs' own picking is their own tests' (player/dj/*.test.ts).
 *
 *   vi.mock('./dj/guest', async (real) => ({ ...(await real()), ...(await import('../test/djAsCalls')).guest }))
 */

export const guest = {
  guestSongs: (serverId: number, dj: GuestDj, after: number, next: number | null, avoid: readonly number[]) =>
    call<{ songs: RadioSong[]; close?: boolean }>('POST', `/api/servers/${serverId}/radio/dj`, { dj, after, next, avoid }).then(
      (r): DjAnswer => ({ songs: r.songs, close: r.close ?? false }),
    ),
}

export const stations = {
  nextSongs: (serverId: number, station: Schemas['StationSpec'], history: readonly number[], count: number, elapsedS = 0) =>
    call<{ songs: RadioSong[] }>('POST', `/api/servers/${serverId}/radio/next`, { station, history, count, elapsed_s: elapsedS }).then(
      (r) => r.songs,
    ),
}

export const moar = {
  moarPick: (serverId: number, playing: number, exclude: readonly number[]) =>
    call<MoarPick>('POST', `/api/servers/${serverId}/player/moar`, { rating_key: playing, exclude }),
}
