import { useSyncExternalStore } from 'react'
import type { Schemas } from './api/client'
import { forgetDevice } from './player/onDevice'
import { resetTable } from './player/trackTable'

/**
 * Away from Plekstender: in the desktop app, signed in to Plex itself (its bridge's version 4),
 * Play carries on when Plekstender can't be reached. It goes on from what it kept the last time
 * Plekstender answered (who you are, your servers: kept here), and shows only its Plex pages,
 * which read Plex straight (`/plex`, pages/PlexPages.tsx). Covers come from Plex too
 * (api/library's imageUrl). Plekstender's asked again every minute; once it answers, Play's
 * whole again.
 */

const KEPT = 'plekstender-kept'

export type Kept = { me: Schemas['UserOut']; servers: Schemas['ServerOut'][]; at: number }

/** Keep who you are and your servers, for a time Plekstender can't say. */
export function keepForAway(me: Schemas['UserOut'], servers: Schemas['ServerOut'][]): void {
  try {
    localStorage.setItem(KEPT, JSON.stringify({ me, servers, at: Date.now() } satisfies Kept))
  } catch {
    // (Not kept: Play can't go on without Plekstender here.)
  }
}

export function kept(): Kept | null {
  try {
    const k = JSON.parse(localStorage.getItem(KEPT) ?? 'null') as Kept | null
    return k && typeof k === 'object' && k.me && Array.isArray(k.servers) ? k : null
  } catch {
    return null
  }
}

/** Forget what was kept for a time Plekstender can't say (signing out): who you are, your
 * servers, ratings not yet sent (they're in Plex), and the rest of the sync pack (onDevice). */
export function forgetForAway(): void {
  for (const key of [KEPT, 'plekstender-kept-ratings']) {
    try {
      localStorage.removeItem(key)
    } catch {
      // (nothing kept)
    }
  }
  void forgetDevice()
  resetTable()
}

/** Whether Play's in the desktop app, which can find Plex itself (bridge 4). */
export function appFindsPlex(): boolean {
  const native = (window as { plekstender?: { native?: { version?: unknown; plexDirect?: unknown } } }).plekstender?.native
  return typeof native?.version === 'number' && native.version >= 4 && typeof native.plexDirect === 'function'
}

/** Whether Play can go on without Plekstender: in the app, with what it kept. */
export function canGoAway(): boolean {
  return appFindsPlex() && kept() !== null
}

let away = false
const listeners = new Set<() => void>()

export function isAway(): boolean {
  return away
}

export function setAway(on: boolean): void {
  if (away === on) return
  away = on
  for (const listener of listeners) listener()
}

export function useAway(): boolean {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
    () => away,
  )
}

/** Whether Plekstender answers again (signed in). */
export async function plekstenderBack(): Promise<boolean> {
  try {
    const response = await fetch('/api/auth/me', { credentials: 'same-origin' })
    return response.ok
  } catch {
    return false
  }
}
