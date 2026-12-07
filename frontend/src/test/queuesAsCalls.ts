import { ApiError } from '../api/client'
import { playerId } from '../api/player'
import type { Queue, QueueSource } from '../player/plexQueue'

/**
 * A stand-in for `player/plexQueue`, for the tests of what uses play queues (the engine, the
 * pages that start things): each call is made as a plain request to `/api/servers/{id}/player/
 * queues…`, with what was asked as its JSON body, so a test's fetch fake answers it (with a
 * queue as the player has it) and can see what was asked. Plex's side of the queues (the
 * order kept, a station's queue, the end of a long one) is `plexQueue.test.ts`'s.
 *
 *   vi.mock('../player/plexQueue', () => import('../test/queuesAsCalls'))
 */

export async function call<T>(method: string, path: string, body?: unknown, query?: Record<string, unknown>): Promise<T> {
  const search = new URLSearchParams(
    Object.entries(query ?? {})
      .filter(([, v]) => v !== undefined && v !== null)
      .map(([k, v]) => [k, String(v)]),
  ).toString()
  const resp = await fetch(
    new Request(`${location.origin}${path}${search ? `?${search}` : ''}`, {
      method,
      headers: { 'content-type': 'application/json', 'x-plekstender-player': playerId() },
      body: body === undefined ? undefined : JSON.stringify(body),
    }),
  )
  const data = (await resp.json().catch(() => null)) as { detail?: unknown } | null
  if (!resp.ok) throw new ApiError(resp.status, typeof data?.detail === 'string' ? data.detail : `Request failed (${resp.status})`)
  return data as T
}

const base = (serverId: number) => `/api/servers/${serverId}/player/queues`

export const createQueue = (serverId: number, source: QueueSource) =>
  call<Queue>('POST', base(serverId), { ...source, shuffle: source.shuffle ?? false })
export const fetchQueue = (serverId: number, queueId: number, center?: number, window = 30) =>
  call<Queue>('GET', `${base(serverId)}/${queueId}`, undefined, { center, window })
export const shuffleQueue = (serverId: number, queueId: number, shuffle: boolean) =>
  call<Queue>('POST', `${base(serverId)}/${queueId}/shuffle`, { shuffle })
export const addToQueue = (serverId: number, queueId: number, ratingKeys: number[], afterItemId: number | null) =>
  call<Queue>('POST', `${base(serverId)}/${queueId}/items`, { rating_keys: ratingKeys, after_item_id: afterItemId })
export const moveInQueue = (serverId: number, queueId: number, itemId: number, afterItemId: number | null) =>
  call<Queue>('POST', `${base(serverId)}/${queueId}/items/${itemId}/move`, { after_item_id: afterItemId })
export const removeFromQueue = async (serverId: number, queueId: number, itemId: number): Promise<void> => {
  await call<unknown>('DELETE', `${base(serverId)}/${queueId}/items/${itemId}`)
}
export const resetQueueExtras = () => undefined
