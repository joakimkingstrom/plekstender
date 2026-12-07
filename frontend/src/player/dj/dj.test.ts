import { IDBFactory, IDBKeyRange } from 'fake-indexeddb'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

/** The DJs, picking in the player: the track table from Plekstender, what sounds alike from Plex.
 * (The same cases as the server's tests had, when the DJs were there.) */

const PLEX = 'https://plex.test:32400'
const TOKEN = 'transient-abc'
const NOW = Date.UTC(2026, 11, 4, 12) / 1000
const DAY = 86400

// The fake library: 300-301 Radiohead's OK Computer (1997), 302-303 its OKNOTOK (2017, with
// Karma Police again), 304 Portishead's Dummy (1994), 305 Secret Band (2020).
const ROWS: [number, string, string, number, number, number, number | null, number | null][] = [
  // key, title, title_norm, artist, album, popularity, rating, heard (days ago)
  [300, 'Paranoid Android', 'paranoid android', 100, 200, 1000, 10, 1],
  [301, 'Karma Police', 'karma police', 100, 200, 2000, null, 5],
  [302, 'Karma Police (Remastered)', 'karma police', 100, 201, 2000, null, 10],
  [303, 'Lucky', 'lucky', 100, 201, 500, null, 40],
  [304, 'Glory Box', 'glory box', 101, 202, 800, null, null],
  [305, 'Secret Song', 'secret song', 102, 203, 10, null, null],
]
const YEARS: Record<number, number> = { 200: 1997, 201: 2017, 202: 1994, 203: 2020 }

function tableOut(years = YEARS) {
  return {
    version: `v-${JSON.stringify(years)}`,
    sections: ['3'],
    by: ['portishead', 'radiohead', 'secret band'],
    artists: { key: [100, 101, 102], name: ['Radiohead', 'Portishead', 'Secret Band'] },
    albums: { key: [200, 201, 202, 203], year: [200, 201, 202, 203].map((k) => years[k]) },
    tracks: {
      key: ROWS.map((r) => r[0]),
      section: ROWS.map(() => 0),
      artist: ROWS.map((r) => r[3]),
      album: ROWS.map((r) => r[4]),
      title: ROWS.map((r) => r[1]),
      title_norm: ROWS.map((r) => r[2]),
      credit: ROWS.map(() => null),
      by: ROWS.map((r) => ({ 100: 1, 101: 0, 102: 2 })[r[3]]!),
      popularity: ROWS.map((r) => r[5]),
      rating: ROWS.map((r) => r[6]),
      energy: ROWS.map((r) => (r[0] === 304 ? -0.8 : 0.5)),
      heard: ROWS.map((r) => (r[7] === null ? null : NOW - r[7] * DAY)),
      plays: ROWS.map(() => 1),
    },
  }
}

let table = tableOut()
let nearest: Record<number, number[]> = {}
let paths: Record<string, number[]> = {}
let moarSeen: number[] = []
const asked: { path: string; search: string; method: string; body: unknown }[] = []

beforeEach(() => {
  vi.resetModules()
  vi.stubGlobal('indexedDB', new IDBFactory()) // (nothing kept on the device yet)
  vi.stubGlobal('IDBKeyRange', IDBKeyRange)
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(NOW * 1000)
  localStorage.clear()
  table = tableOut()
  nearest = {}
  paths = {}
  moarSeen = []
  asked.length = 0
  vi.stubGlobal(
    'fetch',
    vi.fn(async (request: Request | string, init?: RequestInit) => {
      const input = typeof request === 'string' ? new Request(new URL(request, location.origin), init) : request
      const url = new URL(input.url)
      const body =
        input.method === 'GET'
          ? null
          : await input
              .clone()
              .json()
              .catch(() => null)
      asked.push({ path: url.pathname, search: url.search, method: input.method, body })
      const json = (data: unknown, headers: Record<string, string> = {}) => Response.json(data, { headers })
      if (url.origin === PLEX) {
        if (url.searchParams.get('X-Plex-Token') !== TOKEN) return new Response(null, { status: 401 })
        const near = /^\/library\/metadata\/(\d+)\/nearest$/.exec(url.pathname)
        if (near) {
          const keys = nearest[Number(near[1])] ?? []
          return json({
            MediaContainer: {
              Metadata: keys.map((k) => ({ ratingKey: String(k), type: 'track', title: ROWS.find((r) => r[0] === k)?.[1] })),
            },
          })
        }
        if (url.pathname === '/library/sections/3/computePath') {
          const keys = paths[`${url.searchParams.get('startID')}-${url.searchParams.get('endID')}`] ?? []
          return json({ MediaContainer: { Metadata: keys.map((k) => ({ ratingKey: String(k) })) } })
        }
        return json({ MediaContainer: {} })
      }
      if (url.pathname.endsWith('/player/direct'))
        return json({ connections: [{ uri: PLEX, local: false }], token: TOKEN, client: 'srv', machine: 'm' })
      if (url.pathname.endsWith('/player/track-table')) {
        if (input.headers.get('If-None-Match') === `"${table.version}"`) return new Response(null, { status: 304 })
        return json(table, { ETag: `"${table.version}"` })
      }
      if (url.pathname.endsWith('/radio/source')) {
        const spec = body as { left_out?: { kind: string; key: number }[] }
        const out = new Set((spec.left_out ?? []).filter((x) => x.kind === 'artist').map((x) => x.key))
        // (One version of each: Karma Police from OK Computer.)
        return json({ keys: ROWS.filter((r) => r[0] !== 302 && !out.has(r[3])).map((r) => r[0]) })
      }
      if (url.pathname.endsWith('/radio/stations'))
        return json([
          { ...library, id: 1, name: 'Everything' },
          { ...calmer, id: 2, name: 'No Radiohead' },
        ])
      if (url.pathname.endsWith('/player/moar/seen')) {
        if (input.method === 'POST') moarSeen.push((body as { rating_key: number }).rating_key)
        return input.method === 'POST' ? new Response(null, { status: 204 }) : json({ count: moarSeen.length, keys: moarSeen })
      }
      return new Response(null, { status: 404 })
    }),
  )
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

const variety = () => import('./variety')
const guest = () => import('./guest')

// --- the variety rules ---------------------------------------------------------------------

it('draws one of the closest few, not always the closest; along a path, one from each stretch', async () => {
  const { closest, along, draw, popularityWeight, seeded } = await variety()
  const rng = seeded(7)
  const items = Array.from({ length: 10 }, (_, i) => i) // (closest first)
  const firsts = new Map<number, number>()
  for (let n = 0; n < 2000; n++) {
    const [first] = closest(items, 1, () => 1, rng)
    firsts.set(first, (firsts.get(first) ?? 0) + 1)
  }
  expect([...firsts.keys()].sort()).toEqual([0, 1, 2, 3, 4]) // (any of the closest five)
  expect(firsts.get(0)!).toBeGreaterThan(firsts.get(4)!) // (the closer, the likelier)
  const two = closest(items, 2, () => 1, rng)
  expect(two).toEqual([...two].sort((a, b) => a - b)) // (kept in order)
  let heard0 = 0
  for (let n = 0; n < 2000; n++) if (closest(items, 1, (x) => (x === 0 ? 0.08 : 1), rng)[0] === 0) heard0++
  expect(heard0).toBeLessThan(firsts.get(0)! / 3) // (heard lately: much less likely)

  const path = Array.from({ length: 9 }, (_, i) => i)
  const picks = Array.from({ length: 300 }, () => along(path, 3, () => 1, rng))
  expect(picks.every((p) => p.length === 3 && p[0] < 3 && p[1] >= 3 && p[1] < 6 && p[2] >= 6)).toBe(true)
  expect(new Set(picks.map((p) => p.join())).size).toBeGreaterThan(5)
  expect(along(path, 0, () => 1, rng)).toEqual([])
  expect(draw([], () => 1, rng)).toBeNull()
  // A hit leans rather than decides: a million listeners isn't a hundred times a thousand.
  expect(popularityWeight(1_000_000) / popularityWeight(1_000)).toBeLessThan(40)
})

it('knows what was heard lately, from the table and from what played here', async () => {
  const { heardLately } = await variety()
  const { tableOf } = await import('../trackTable')
  const lately = heardLately(tableOf(table), [305])
  expect(lately.get(300)!).toBeLessThan(lately.get(301)!)
  expect(lately.get(301)!).toBeLessThan(lately.get(302)!)
  expect(lately.get(302)!).toBeLessThan(1)
  expect(lately.has(303)).toBe(false) // (over a fortnight ago)
  expect(lately.get(305)).toBe(lately.get(300)) // (just played here)
})

it('works out how far the bridge goes, in the person’s range', async () => {
  const { bridgeLength } = await guest()
  const { arcEnergy } = await import('./stations')
  expect([0, 1, 3, 8, 15, 25, 60].map((n) => bridgeLength(n))).toEqual([0, 1, 1, 2, 3, 4, 5])
  const lengths = [1, 3, 8, 15, 25, 60]
  expect(lengths.map((n) => bridgeLength(n, 0, 7))).toEqual([1, 1, 3, 4, 6, 7])
  expect(lengths.map((n) => bridgeLength(n, 1, 5))).toEqual([1, 2, 3, 3, 4, 5])
  expect(lengths.map((n) => bridgeLength(n, 0, 1))).toEqual([0, 0, 0, 1, 1, 1])
  expect(lengths.map((n) => bridgeLength(n, 2, 2))).toEqual([1, 2, 2, 2, 2, 2])
  // The energy arc: calmer at the start, loud after half an hour, back down a quarter later.
  expect([0, 30 * 60, 45 * 60].map(arcEnergy)).toEqual([-1, 2, -1])
  expect([0, 1]).toContain(arcEnergy(15 * 60))
})

// --- the track table -----------------------------------------------------------------------

it('keeps the track table, and asks again an hour on (sent only when changed)', async () => {
  const { trackTable, FRESH_MS } = await import('../trackTable')
  const first = await trackTable(5)
  expect(first!.byKey.get(300)).toMatchObject({ artistName: 'Radiohead', year: 1997, by: 'radiohead', section: '3', rating: 10 })
  expect(first!.byArtist.get(100)!.map((t) => t.key)).toEqual([300, 301, 302, 303])
  await trackTable(5)
  expect(asked.filter((a) => a.path.endsWith('/track-table'))).toHaveLength(1)
  // An hour on: the one kept is used while it's asked again (unchanged: 304).
  vi.setSystemTime(NOW * 1000 + FRESH_MS + 1)
  expect(await trackTable(5)).toBe(first)
  await vi.waitFor(() => expect(asked.filter((a) => a.path.endsWith('/track-table'))).toHaveLength(2))
  expect(await trackTable(5)).toBe(first)
})

it('keeps the track table on the device: after a reload, only asked whether it’s changed', async () => {
  const tables = () => asked.filter((a) => a.path.endsWith('/track-table'))
  const first = await import('../trackTable')
  await first.trackTable(5)
  expect(tables()).toHaveLength(1)
  // A reload: the one on the device, asked about (unchanged: 304).
  await vi.waitFor(async () => expect(await (await import('../onDevice')).onDevice('table:5')).toBeTruthy())
  vi.resetModules()
  const again = await (await import('../trackTable')).trackTable(5)
  expect(again!.byKey.get(300)!.title).toBe('Paranoid Android')
  expect(tables()).toHaveLength(2)
  expect(asked.at(-1)!.path).toMatch(/track-table$/)
})

it('away from Plekstender, the DJs go on from the table on the device', async () => {
  await (await import('../trackTable')).trackTable(5)
  await vi.waitFor(async () => expect(await (await import('../onDevice')).onDevice('table:5')).toBeTruthy())
  vi.resetModules()
  ;(await import('../../away')).setAway(true)
  asked.length = 0
  const table = await (await import('../trackTable')).trackTable(5)
  expect(table!.tracks).toHaveLength(6)
  expect(asked).toEqual([]) // (Plekstender not even asked)
})

// --- the DJs on what plays -----------------------------------------------------------------

it('plays along with what plays: gemini, freeze, groupie, contempo, the bridge and stretch', async () => {
  const { guestSongs, setBridge } = await guest()
  const { seeded } = await variety()
  const rng = seeded(11)
  const dj = async (name: Parameters<typeof guestSongs>[1], after: number, next: number | null = null, avoid: number[] = []) => {
    const got = await guestSongs(5, name, after, next, avoid, rng)
    expect(got.songs.every((s) => s.bridge)).toBe(true) // (all put in by the DJ)
    return got
  }
  const keys = async (...args: Parameters<typeof dj>) => (await dj(...args)).songs.map((s) => s.rating_key)

  nearest[300] = [301, 302, 304]
  // Gemini: one of the closest-sounding (not one in the queue); freeze: two like it, in order.
  expect([[301], [302], [304]]).toContainEqual(await keys('gemini', 300))
  expect([[302], [304]]).toContainEqual(await keys('gemini', 300, null, [301]))
  const frozen = await keys('freeze', 300)
  expect(frozen).toHaveLength(2)
  expect(frozen).toEqual([301, 302, 304].filter((k) => frozen.includes(k)))
  // Groupie: another by the same artist (Portishead have only the one).
  expect([[301], [302], [303]]).toContainEqual(await keys('groupie', 300))
  expect(await keys('groupie', 304)).toEqual([])
  // Contempo: one from the same era (give or take two years), by someone else.
  expect(await keys('contempo', 300)).toEqual([])

  // The bridge: only when the next is far; stretch: a path to the next, always.
  paths['300-305'] = [300, 303, 304, 302, 305]
  const near = await dj('bridge', 300, 301)
  expect([near.songs, near.close]).toEqual([[], true]) // (301 sounds like it: said, so the queue shows it)
  const far = await dj('bridge', 300, 305)
  expect([[303], [304], [302]]).toContainEqual(far.songs.map((s) => s.rating_key))
  expect(far.close).toBe(false)
  expect([[303], [304], [302]]).toContainEqual(await keys('stretch', 300, 305))
  expect(await dj('bridge', 300)).toEqual({ songs: [], close: false }) // (nothing after it)
  // The person's range for the bridge: always two here (the path has three).
  setBridge(2, 2)
  const bridged = await keys('bridge', 300, 305)
  expect(bridged).toHaveLength(2)
  expect(bridged).toEqual([303, 304, 302].filter((k) => bridged.includes(k)))
  setBridge(0, 5)
  // A track that isn't in the table: nothing.
  expect(await keys('gemini', 999)).toEqual([])
})

it('finds one from the same era', async () => {
  table = tableOut({ ...YEARS, 202: 1996 })
  const { guestSongs } = await guest()
  const { seeded } = await variety()
  expect((await guestSongs(5, 'contempo', 300, null, [], seeded(1))).songs.map((s) => s.rating_key)).toEqual([304])
})

// --- the stations --------------------------------------------------------------------------

const library = { source: { kind: 'library' as const }, dj: 'none' as const, left_out: [], dials: { popularity: 0, rating: 0, energy: 0 } }
const calmer = { ...library, left_out: [{ kind: 'artist' as const, key: 100, name: 'Radiohead' }] }

it('plays a station: never what it played, what’s left out stays out', async () => {
  const { nextSongs } = await import('./stations')
  const { seeded } = await variety()
  const rng = seeded(3)
  const songs = (await nextSongs(5, library, [], 3, 0, rng)).map((s) => s.rating_key)
  expect(songs).toHaveLength(3)
  expect(new Set(songs).size).toBe(3)
  expect(songs).not.toContain(302) // (one version of each)
  const again = (await nextSongs(5, library, songs, 2, 0, rng)).map((s) => s.rating_key)
  expect(again.filter((k) => songs.includes(k))).toEqual([])
  const calm = { ...library, left_out: [{ kind: 'artist' as const, key: 100, name: 'Radiohead' }] }
  const left = await nextSongs(5, calm, [], 5, 0, rng)
  expect(left.length).toBeGreaterThan(0)
  expect(left.map((s) => s.artist)).not.toContain('Radiohead')
  // The source is asked for once, then kept.
  await nextSongs(5, library, [], 1, 0, rng)
  expect(asked.filter((a) => a.path.endsWith('/radio/source'))).toHaveLength(2)
})

it('the sync pack (in the app): your stations and what they play from, kept for playing away', async () => {
  ;(window as { plekstender?: unknown }).plekstender = { native: { version: 4, plexDirect: async () => null } }
  try {
    const { syncPack } = await import('../syncPack')
    await syncPack(5)
    expect(asked.filter((a) => a.path.endsWith('/radio/source'))).toHaveLength(2)
    await syncPack(5) // (looked at once an hour)
    expect(asked.filter((a) => a.path.endsWith('/radio/stations'))).toHaveLength(1)
    await vi.waitFor(async () => expect(await (await import('../onDevice')).keptKeys('source:')).toHaveLength(2))

    // A reload, away from Plekstender: your stations play from what was kept.
    vi.resetModules()
    ;(await import('../../away')).setAway(true)
    asked.length = 0
    expect((await (await import('../syncPack')).keptStations(5)).map((s) => s.name)).toEqual(['Everything', 'No Radiohead'])
    const { nextSongs } = await import('./stations')
    const { seeded } = await variety()
    const songs = await nextSongs(5, calmer, [], 3, 0, seeded(3))
    expect(songs.length).toBeGreaterThan(0)
    expect(songs.map((s) => s.artist)).not.toContain('Radiohead')
    expect(asked.filter((a) => !a.path.startsWith('/library'))).toEqual([]) // (Plekstender not asked)
    // One never kept (an artist's radio started away): it says so.
    await expect(nextSongs(5, { ...library, source: { kind: 'artist', ref: 101 } }, [], 1, 0, seeded(1))).rejects.toThrow(
      /hasn’t been kept/,
    )
  } finally {
    delete (window as { plekstender?: unknown }).plekstender
  }
})

it('a browser keeps no sync pack (it can’t play without Plekstender)', async () => {
  await (await import('../syncPack')).syncPack(5)
  expect(asked).toEqual([])
})

it('leans the way the dials say', async () => {
  const { nextSongs } = await import('./stations')
  const { seeded } = await variety()
  const rng = seeded(5)
  const calm = { ...library, dials: { popularity: 0, rating: 0, energy: -2 } }
  let glory = 0
  for (let n = 0; n < 200; n++) if ((await nextSongs(5, calm, [], 1, 0, rng))[0].rating_key === 304) glory++
  expect(glory).toBeGreaterThan(100) // (Glory Box, the calm one, most of the time)
})

it('the bridge leads the way on a station, and the Plex DJs add after each pick', async () => {
  const { nextSongs } = await import('./stations')
  const { seeded } = await variety()
  const rng = seeded(9)
  // Nothing sounds like Paranoid Android: the next comes from anywhere, and the sonic path
  // from it there gives the tracks between.
  for (const end of [301, 303, 304, 305]) paths[`300-${end}`] = [300, ...[303, 304, 301].filter((k) => k !== end), end]
  const bridged = await nextSongs(5, { ...library, dj: 'bridge' }, [300], 1, 0, rng)
  expect(bridged.at(-1)!.bridge).toBe(false) // (the pick, after the tracks leading to it)
  expect(bridged[0].bridge).toBe(true)
  expect(bridged.map((s) => s.rating_key)).not.toContain(300)

  const keys = [300, 301, 303, 304, 305]
  for (const k of keys) {
    nearest[k] = keys.filter((x) => x !== k)
    for (const end of keys) if (end !== k) paths[`${k}-${end}`] = [k, ...keys.filter((x) => x !== k && x !== end), end]
  }
  const station = (dj: typeof library.dj | 'gemini' | 'freeze' | 'stretch' | 'groupie', count = 1) =>
    nextSongs(5, { ...library, dj }, [300], count, 0, rng)
  expect((await station('gemini')).map((s) => s.bridge)).toEqual([false, true])
  expect((await station('freeze')).map((s) => s.bridge)).toEqual([false, true, true])
  const stretched = await station('stretch')
  expect([stretched[0].bridge, stretched.at(-1)!.bridge]).toEqual([true, false])
  for (let n = 0; n < 3; n++) {
    const songs = await station('groupie', 2)
    songs.forEach((s, i) => i && s.bridge && expect(s.artist).toBe(songs[i - 1].artist))
  }
})

// --- MOAR! ---------------------------------------------------------------------------------

it('MOAR!: from the deep cuts to the favourites', async () => {
  const { nearestTheSpot } = await import('./moar')
  const songs: [number, number, number | null][] = [
    [1, 10, null],
    [2, 500, null],
    [3, 2000, null],
    [4, 900, null],
  ]
  // By popularity: 1, 2, 4, 3 (places 0, 1/3, 2/3, 1).
  expect(nearestTheSpot(songs, 0)[0]).toBe(1)
  expect(nearestTheSpot(songs, 1)[0]).toBe(3)
  // A favourite of yours counts as much as popularity: 1 rated 10 is mid-way.
  expect(
    nearestTheSpot(
      [
        [1, 10, 10],
        [2, 500, null],
        [3, 2000, null],
      ],
      0.5,
    )[0],
  ).toBe(1)
  expect(nearestTheSpot([], 0.5)).toEqual([])
  expect(nearestTheSpot(songs, 0.5)).toHaveLength(3)
})

it('MOAR! by the artist: one of each song, nothing it added lately, nothing in the queue', async () => {
  const { moarPick } = await import('./moar')
  const first = await moarPick(5, 300, [])
  const second = await moarPick(5, 300, [])
  expect(new Set([first.title.split(' (')[0], second.title.split(' (')[0]])).toEqual(new Set(['Karma Police', 'Lucky']))
  expect(second.artist).toBe('Radiohead')
  expect(moarSeen).toHaveLength(2) // (remembered by Plekstender)
  await expect(moarPick(5, 300, [])).rejects.toMatchObject({ status: 404 }) // (nothing new)
  moarSeen = []
  expect((await moarPick(5, 300, [301])).title).toBe('Lucky') // (nor another version of 301)
})

it('MOAR! away from Plekstender: remembers on the device, and tells Plekstender once it’s back', async () => {
  ;(await import('../trackTable')).trackTable(5) // (kept on the device)
  const first = await (await import('./moar')).moarPick(5, 300, [])
  expect(moarSeen).toEqual([first.rating_key])
  await vi.waitFor(async () => expect(await (await import('../onDevice')).onDevice('moar:5')).toBeTruthy())

  // A reload, away: what it added lately is still left out; what it adds now is kept.
  vi.resetModules()
  ;(await import('../../away')).setAway(true)
  asked.length = 0
  const second = await (await import('./moar')).moarPick(5, 300, [])
  expect(second.rating_key).not.toBe(first.rating_key)
  await expect((await import('./moar')).moarPick(5, 300, [])).rejects.toMatchObject({ status: 404 })
  expect(asked.filter((a) => a.path.includes('/moar/'))).toEqual([]) // (Plekstender not asked)

  // Back: the sync pack tells Plekstender.
  ;(await import('../../away')).setAway(false)
  await (await import('./moar')).syncMoar(5)
  expect(moarSeen).toEqual([first.rating_key, second.rating_key])
  expect(await (await import('../onDevice')).onDevice('moar:5')).toEqual({ keys: [first.rating_key, second.rating_key], away: [] })
})

it('MOAR! that sounds alike: one of the closest few, not the very closest', async () => {
  const { moarPick, setMoar } = await import('./moar')
  setMoar('alike', 0.5)
  nearest[300] = [304, 303, 301]
  const titles = new Set<string>()
  for (let n = 0; n < 2; n++) {
    titles.add((await moarPick(5, 300, [])).title)
  }
  expect(titles).toEqual(new Set(['Lucky', 'Karma Police']))
  // No sonic analysis for a track: by the artist instead.
  expect((await moarPick(5, 303, [])).artist).toBe('Radiohead')
})
