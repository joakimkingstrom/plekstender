// @vitest-environment-options {"url": "https://plekstender.example.com/play"}
// (Served over https, as Plekstender usually is: only https addresses can be played from.)
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { QueueItem } from '../api/player'
import { directUrl, giveUpDirect, isDirect, prepareDirect, resetDirect } from './plexDirect'

const item = { rating_key: 300, part: '/library/parts/300/1/file.flac' } as QueueItem
let direct: unknown
const asked: string[] = []

beforeEach(() => {
  resetDirect()
  asked.length = 0
  vi.stubGlobal(
    'fetch',
    vi.fn(async (request: Request | string) => {
      const url = new URL(typeof request === 'string' ? request : request.url)
      asked.push(url.origin + url.pathname)
      if (url.pathname.endsWith('/player/direct')) return Response.json(direct)
      if (url.hostname === 'gone.plex.direct') throw new TypeError('Failed to fetch')
      return Response.json({ MediaContainer: {} })
    }),
  )
})

afterEach(() => vi.unstubAllGlobals())

it('the first address that answers, with the short-lived token', async () => {
  direct = {
    connections: [
      { uri: 'http://10.0.0.2:32400', local: true }, // (http, on an https page: not even tried)
      { uri: 'https://gone.plex.direct:32400', local: true }, // (doesn't answer)
      { uri: 'https://plex.example.com/', local: false },
    ],
    token: 't-1',
  }
  expect(directUrl(1, item)).toBeNull() // (not found yet)
  await prepareDirect(1)
  const url = directUrl(1, item)!
  expect(url).toBe('https://plex.example.com/library/parts/300/1/file.flac?X-Plex-Token=t-1')
  expect(isDirect(url)).toBe(true)
  expect(isDirect('/api/servers/1/player/tracks/300/stream')).toBe(false)
  // Another server isn't this one; a track without its file's address, through Plekstender.
  expect(directUrl(2, item)).toBeNull()
  expect(directUrl(1, { ...item, part: null })).toBeNull()
  expect(asked.some((a) => a.includes('10.0.0.2'))).toBe(false)
  expect(asked).toContain('https://gone.plex.direct:32400/identity')
  // Found once: not asked again.
  await prepareDirect(1)
  expect(asked.filter((a) => a.endsWith('/player/direct'))).toHaveLength(1)

  // It failed: through Plekstender for the session.
  giveUpDirect(1)
  expect(directUrl(1, item)).toBeNull()
  expect(await prepareDirect(1)).toBeNull()
})

it('no token, or only http addresses on an https page: through Plekstender', async () => {
  direct = { connections: [{ uri: 'https://plex.example.com', local: false }], token: null }
  expect(await prepareDirect(1)).toBeNull()
  resetDirect()
  direct = { connections: [{ uri: 'http://192.168.1.5:32400', local: true }], token: 't-2' }
  expect(await prepareDirect(1)).toBeNull()
  expect(asked.some((a) => a.includes('192.168.1.5'))).toBe(false)
})
