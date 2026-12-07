import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { QueueItem } from '../api/player'
import { castMedia } from './cast'
import { prepareDirect, resetDirect } from './plexDirect'

const PLEX = 'https://plex.example.com'
const flac = {
  item_id: 9,
  rating_key: 300,
  codec: 'flac',
  sampling_rate: 44100,
  duration_ms: 200_000,
  thumb: '/library/metadata/200/thumb/1700000000',
  part: '/library/parts/300/1/file.flac',
} as QueueItem

beforeEach(async () => {
  resetDirect()
  vi.stubGlobal(
    'fetch',
    vi.fn(async (request: Request | string) => {
      const url = new URL(typeof request === 'string' ? request : request.url)
      if (url.pathname.endsWith('/player/direct'))
        return Response.json({ connections: [{ uri: PLEX, local: false }], token: 't-1', client: 'srv' })
      return Response.json({ MediaContainer: {} })
    }),
  )
  await prepareDirect(5)
})

afterEach(() => vi.unstubAllGlobals())

it('sends the Chromecast the file straight from Plex, with its cover from Plex', () => {
  const m = castMedia(5, flac, 30)!
  expect(m.url).toBe(`${PLEX}/library/parts/300/1/file.flac?X-Plex-Token=t-1`)
  expect(m.type).toBe('audio/flac')
  expect(m.converted).toBe(false)
  const cover = new URL(m.cover!)
  expect(cover.origin + cover.pathname).toBe(`${PLEX}/photo/:/transcode`)
  expect(cover.searchParams.get('url')).toBe(flac.thumb)
  expect(cover.searchParams.get('X-Plex-Token')).toBe('t-1')
})

it("has Plex convert what a Chromecast can't play, from where it starts", () => {
  for (const item of [
    { ...flac, codec: 'alac' },
    { ...flac, sampling_rate: 192000 },
  ]) {
    const m = castMedia(5, item, 30)!
    const url = new URL(m.url)
    expect(url.pathname).toBe('/music/:/transcode/universal/start.mp3')
    expect(url.searchParams.get('musicBitrate')).toBe('320')
    expect(url.searchParams.get('offset')).toBe('30')
    expect(m).toMatchObject({ type: 'audio/mpeg', converted: true })
  }
  // No cover; another server (no way there yet): nothing.
  expect(castMedia(5, { ...flac, thumb: null }, 0)!.cover).toBeNull()
  expect(castMedia(6, flac, 0)).toBeNull()
})
