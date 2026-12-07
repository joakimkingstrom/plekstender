import { api, unwrap } from '../api/client'
import type { RadioStation } from '../api/radio'
import { appFindsPlex } from '../away'
import { syncMoar } from './dj/moar'
import { askSource, sourceOnDevice, type KeptSource } from './dj/stations'
import { dropFromDevice, keepOnDevice, keptKeys, onDevice } from './onDevice'
import { trackTable } from './trackTable'

/**
 * The sync pack: what the desktop app keeps from Plekstender, so Play goes on without it
 * (away.ts): the track table, your stations and the tracks each plays from, MOAR!'s memory
 * (what it added while away sent on). Kept fresh while
 * Plekstender answers: looked at once an hour, a station's tracks asked again once a day (a
 * day old is fine). Only in the app: a browser can't play without Plekstender, so it keeps
 * only the track table (trackTable.ts).
 */

const HOUR = 60 * 60 * 1000
const DAY = 24 * HOUR
/** A source no station of yours plays from (an artist's radio, say) is forgotten after this. */
const SPARE_FOR = 7 * DAY

export const stationsOnDevice = (serverId: number) => `stations:${serverId}`

const looked = new Map<number, number>()

/** Keep this server's pack fresh (in the app; at most once an hour). */
export async function syncPack(serverId: number): Promise<void> {
  if (!appFindsPlex()) return
  if (Date.now() - (looked.get(serverId) ?? 0) < HOUR) return
  looked.set(serverId, Date.now())
  try {
    await trackTable(serverId)
    await syncMoar(serverId)
    const stations = (await unwrap(
      api.GET('/api/servers/{server_id}/radio/stations', { params: { path: { server_id: serverId } } }),
    )) as RadioStation[]
    await keepOnDevice(stationsOnDevice(serverId), stations)
    const used = new Set<string>()
    for (const st of stations) {
      const key = sourceOnDevice(serverId, st)
      used.add(key)
      const kept = await onDevice<KeptSource>(key)
      if (kept && Date.now() - kept.at < DAY) continue
      await askSource(serverId, st).catch(() => undefined)
    }
    for (const key of await keptKeys(`source:[${serverId},`)) {
      if (used.has(key)) continue
      const kept = await onDevice<KeptSource>(key)
      if (!kept || Date.now() - kept.at > SPARE_FOR) await dropFromDevice(key)
    }
  } catch {
    looked.delete(serverId) // (tried again next time)
  }
}

/** Your stations as kept on the device, for when Plekstender's away. */
export async function keptStations(serverId: number): Promise<RadioStation[]> {
  return (await onDevice<RadioStation[]>(stationsOnDevice(serverId))) ?? []
}
