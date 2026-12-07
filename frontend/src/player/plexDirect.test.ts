// @vitest-environment-options {"url": "https://plekstender.example.com/play"}
// (Served over https, as Plekstender usually is: only https addresses can be played from.)
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { QueueItem } from '../api/player'
import { setAway } from '../away'
import { hasDirect, isConversion, plexSource, prepareDirect, resetDirect, staleDirect, stopConversion } from './plexDirect'

const item = { item_id: 9, rating_key: 300, part: '/library/parts/300/1/file.flac' } as QueueItem
let direct: unknown
const asked: string[] = []

beforeEach(() => {
  resetDirect()
  asked.length = 0
  vi.stubGlobal(
    'fetch',
    vi.fn(async (request: Request | string) => {
      const url = new URL(typeof request === 'string' ? request : request.url)
      asked.push(url.origin + url.pathname + url.search)
      if (url.pathname.endsWith('/player/direct')) return Response.json(direct)
      if (url.hostname === 'gone.plex.direct') throw new TypeError('Failed to fetch')
      return Response.json({ MediaContainer: {} })
    }),
  )
})

afterEach(() => {
  vi.unstubAllGlobals()
  delete (window as { plekstender?: unknown }).plekstender
  localStorage.clear()
})

/** The desktop app's bridge, signed in to Plex: what it was asked, and its way. */
function inTheApp(version = 4) {
  const machines: string[] = []
  const native = {
    version,
    plexDirect: vi.fn(async (machine: string) => {
      machines.push(machine)
      return { connections: [{ uri: 'https://plex.example.com', local: false }], token: 'from-app', client: 'app-client' }
    }),
  }
  ;(window as { plekstender?: unknown }).plekstender = { native }
  return { machines, native }
}

it('in the app, Plex straight from the app when Plekstender can’t say: the same server, as the same player', async () => {
  const app = inTheApp()
  direct = { connections: [{ uri: 'https://plex.example.com', local: false }], token: 't-1', client: 'srv', machine: 'machine-a' }
  await prepareDirect(1)
  expect(app.machines).toEqual([]) // (Plekstender said: the app isn't asked)
  expect(plexSource(1, item, null)).toContain('X-Plex-Token=t-1')

  // Plekstender's away now.
  staleDirect(1)
  direct = { detail: 'Bad gateway' }
  vi.mocked(fetch).mockImplementation(async (request: Request | string | URL) => {
    const url = new URL(typeof request === 'string' ? request : 'url' in request ? request.url : request.href)
    asked.push(url.origin + url.pathname + url.search)
    if (url.pathname.endsWith('/player/direct')) throw new TypeError('Failed to fetch')
    return Response.json({ MediaContainer: {} })
  })
  await prepareDirect(1)
  expect(app.machines).toEqual(['machine-a'])
  expect(plexSource(1, item, null)).toBe('https://plex.example.com/library/parts/300/1/file.flac?X-Plex-Token=from-app')
  // (Plekstender's name for the player, so its play queues stay its own.)
  expect(new URL(plexSource(1, item, 192)!).searchParams.get('X-Plex-Client-Identifier')).toMatch(/^srv-/)
})

it('away from Plekstender, the app’s asked straight away (Plekstender isn’t waited on)', async () => {
  const app = inTheApp()
  direct = { connections: [{ uri: 'https://plex.example.com', local: false }], token: 't-1', client: 'srv', machine: 'machine-a' }
  await prepareDirect(1) // (Plekstender said once: which Plex server)
  staleDirect(1)
  asked.length = 0
  setAway(true)
  try {
    await prepareDirect(1)
  } finally {
    setAway(false)
  }
  expect(app.machines).toEqual(['machine-a'])
  expect(asked.filter((a) => a.includes('/player/direct'))).toEqual([])
})

it('not when the app doesn’t know which Plex server, or is too old to say', async () => {
  vi.mocked(fetch).mockImplementation(async () => {
    throw new TypeError('Failed to fetch')
  })
  const app = inTheApp()
  expect(await prepareDirect(1)).toBeNull() // (Plekstender never said which)
  expect(app.machines).toEqual([])

  localStorage.setItem('plekstender-plex-1', JSON.stringify({ machine: 'machine-a', client: 'srv' }))
  const old = inTheApp(3)
  resetDirect()
  expect(await prepareDirect(1)).toBeNull()
  expect(old.machines).toEqual([])
})

it('the first address that answers, with the short-lived token', async () => {
  direct = {
    connections: [
      { uri: 'http://10.0.0.2:32400', local: true }, // (http, on an https page: not even tried)
      { uri: 'https://gone.plex.direct:32400', local: true }, // (doesn't answer)
      { uri: 'https://plex.example.com/', local: false },
    ],
    token: 't-1',
    client: 'srv',
  }
  expect(plexSource(1, item, null)).toBeNull() // (not found yet)
  expect(hasDirect(1)).toBe(false)
  await prepareDirect(1)
  expect(hasDirect(1)).toBe(true)
  expect(plexSource(1, item, null)).toBe('https://plex.example.com/library/parts/300/1/file.flac?X-Plex-Token=t-1')
  // Another server isn't this one; a track without its file's address can't be played as it is.
  expect(plexSource(2, item, null)).toBeNull()
  expect(plexSource(1, { ...item, part: null }, null)).toBeNull()
  expect(asked.some((a) => a.includes('10.0.0.2'))).toBe(false)
  // (Tried with the token: Plex only lets a page elsewhere read what's asked with one.)
  expect(asked).toContain('https://gone.plex.direct:32400/library/sections?X-Plex-Token=t-1')
  // Found once: not asked again.
  await prepareDirect(1)
  expect(asked.filter((a) => a.includes('/player/direct'))).toHaveLength(1)

  // A track failed: looked for again (a fresh token) the next time it's needed.
  staleDirect(1)
  direct = { connections: [{ uri: 'https://plex.example.com', local: false }], token: 't-2', client: 'srv' }
  await prepareDirect(1)
  expect(plexSource(1, item, null)).toContain('X-Plex-Token=t-2')
})

it("Plex's MP3: the quality asked for, from where it's started, and stopped by its session", async () => {
  direct = { connections: [{ uri: 'https://plex.example.com', local: false }], token: 't-1', client: 'srv' }
  await prepareDirect(1)
  const src = plexSource(1, item, 192, 61.7)!
  expect(isConversion(src)).toBe(true)
  expect(isConversion(plexSource(1, item, null)!)).toBe(false)
  const url = new URL(src)
  expect(url.origin + url.pathname).toBe('https://plex.example.com/music/:/transcode/universal/start.mp3')
  expect(Object.fromEntries(url.searchParams)).toMatchObject({
    path: '/library/metadata/300',
    musicBitrate: '192',
    offset: '61',
    directPlay: '0',
    'X-Plex-Token': 't-1',
  })
  stopConversion(src)
  const session = url.searchParams.get('session')!
  expect(asked).toContain(
    `https://plex.example.com/music/:/transcode/universal/stop?session=${encodeURIComponent(session)}&X-Plex-Token=t-1`,
  )
  // (A file isn't a conversion: nothing to stop.)
  const before = asked.length
  stopConversion(plexSource(1, item, null)!)
  expect(asked).toHaveLength(before)
})

it('no token, or only http addresses on an https page: no way to Plex', async () => {
  direct = { connections: [{ uri: 'https://plex.example.com', local: false }], token: null, client: 'srv' }
  expect(await prepareDirect(1)).toBeNull()
  resetDirect()
  direct = { connections: [{ uri: 'http://192.168.1.5:32400', local: true }], token: 't-2', client: 'srv' }
  expect(await prepareDirect(1)).toBeNull()
  expect(asked.some((a) => a.includes('192.168.1.5'))).toBe(false)
})
