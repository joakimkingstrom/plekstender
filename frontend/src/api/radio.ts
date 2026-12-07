import { useQuery } from '@tanstack/react-query'
import { guestSongs, type GuestDj, type RadioSong } from '../player/dj/guest'
import { nextSongs } from '../player/dj/stations'
import { api, unwrap, type Schemas } from './client'

/** Plekstender's own radio stations (Play → Radios) and the radio engine's next songs. */

// (Fields with defaults are optional in the generated types; the server always sends them.)
type Source = Required<Pick<Schemas['StationSource'], 'kind'>> & Schemas['StationSource']
export type StationRules = Required<Schemas['StationRules']>
export type StationSpec = Required<Omit<Schemas['StationSpec'], 'source' | 'dials'>> & { source: Source; dials: Required<Schemas['Dials']> }
export type RadioStation = StationSpec & {
  id: number
  name: string
  picture: number
  picture_preset: number | null
  picture_colours?: string[] | null
  rules: StationRules
  ready_made: string | null
}
export type RadioStationIn = StationSpec & {
  name: string
  picture: number
  picture_preset: number | null
  picture_colours?: string[] | null
  rules: StationRules
}

/** A station's picture: its name in its playlist image look, drawn by the server (the address
 * changes with what it shows, so a browser keeps it until then). */
// The server draws station pictures 120 to 1000 pixels wide (and refuses anything smaller).
const SMALLEST = 120
export function stationPicture(
  serverId: number,
  st: Pick<RadioStation, 'id' | 'name' | 'picture' | 'picture_preset' | 'picture_colours'>,
  size = 300,
): string {
  size = Math.max(size, SMALLEST)
  const v = encodeURIComponent(`${st.picture}.${st.picture_preset ?? 'd'}.${(st.picture_colours ?? []).join('')}.${st.name}`)
  return `/api/servers/${serverId}/radio/stations/${st.id}/picture?size=${size}&v=${v}`
}
export type { RadioSong } from '../player/dj/guest'

export const radioKeys = { stations: (serverId: number) => ['servers', serverId, 'radio', 'stations'] as const }

export function useRadioStations(serverId: number | null) {
  return useQuery({
    queryKey: radioKeys.stations(serverId ?? 0),
    queryFn: () =>
      unwrap(api.GET('/api/servers/{server_id}/radio/stations', { params: { path: { server_id: serverId! } } })) as Promise<RadioStation[]>,
    enabled: serverId !== null && serverId > 0,
    staleTime: 5 * 60_000,
  })
}

export function createStation(serverId: number, body: RadioStationIn): Promise<RadioStation> {
  return unwrap(
    api.POST('/api/servers/{server_id}/radio/stations', { params: { path: { server_id: serverId } }, body }),
  ) as Promise<RadioStation>
}

export function updateStation(serverId: number, id: number, body: RadioStationIn): Promise<RadioStation> {
  return unwrap(
    api.PUT('/api/servers/{server_id}/radio/stations/{station_id}', { params: { path: { server_id: serverId, station_id: id } }, body }),
  ) as Promise<RadioStation>
}

export function deleteStation(serverId: number, id: number): Promise<void> {
  return unwrap(
    api.DELETE('/api/servers/{server_id}/radio/stations/{station_id}', { params: { path: { server_id: serverId, station_id: id } } }),
  ).then(() => undefined)
}

export function fetchRadioNext(
  serverId: number,
  station: StationSpec,
  history: number[],
  count: number,
  elapsedS: number,
): Promise<RadioSong[]> {
  // (Picked in the player itself, from the station's source, the track table and Plex.)
  return nextSongs(serverId, station, history.slice(-500), count, Math.max(0, Math.round(elapsedS)))
}

export type { GuestDj } from '../player/dj/guest'

/** A DJ on what's playing (not a station): its tracks to go right after `after` (one of yours
 * that just started), on the way to `next` (the next of yours). `close`: the bridge put none in
 * because the two already sound close enough (not because it found nothing). */
export function fetchGuestDj(
  serverId: number,
  body: { dj: GuestDj; after: number; next?: number | null; avoid?: number[] },
): Promise<{ songs: RadioSong[]; close: boolean }> {
  // (Picked in the player itself: the track table, and Plex for what sounds alike.)
  return guestSongs(serverId, body.dj, body.after, body.next ?? null, body.avoid ?? [])
}

/** Just what the engine needs of a station (a saved one, a draft, or one with its dials turned). */
export function specOf(s: StationSpec): StationSpec {
  return { source: s.source, dj: s.dj, left_out: s.left_out, dials: s.dials }
}
