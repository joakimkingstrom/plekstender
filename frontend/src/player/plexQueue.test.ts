import { afterEach, beforeEach, expect, it, vi } from 'vitest'

/** Plex's play queues, as the player gets them straight from Plex. */

const PLEX = 'https://plex.test:32400'
const TOKEN = 'transient-abc'
const MACHINE = 'home-machine'
const LIBRARY = `server://${MACHINE}/com.plexapp.plugins.library`

const RAMPS = {
  streamType: 2,
  codec: 'flac',
  samplingRate: 44100,
  bitDepth: 16,
  loudness: -9.5,
  gain: -3.1,
  peak: 0.98,
  albumGain: -4.2,
  albumPeak: 0.99,
  startRamp: '-51.00 0.00;-9.76 0.40;3.05 8.50;',
  endRamp: '-51.00 0.15;-20.50 4.55;6.35 10.55;',
}

// Albums 200 (300, 301), 201 (302, 303) and 202 (304, 305), by artist 100.
const ALBUM: Record<number, number> = { 300: 200, 301: 200, 302: 201, 303: 201, 304: 202, 305: 202 }
const TRACKS = Object.keys(ALBUM).map(Number)
const track = (key: number) => ({
  ratingKey: String(key),
  type: 'track',
  title: key === 300 ? 'Paranoid Android' : `Track ${key}`,
  grandparentTitle: 'Radiohead',
  grandparentRatingKey: '100',
  parentTitle: `Album ${ALBUM[key]}`,
  parentRatingKey: String(ALBUM[key]),
  parentThumb: `/library/metadata/${ALBUM[key]}/thumb/1`,
  duration: 200000,
  Media: [
    { container: 'flac', bitrate: 900, audioCodec: 'flac', Part: [{ key: `/library/parts/${key}/1/file.flac`, Stream: [{ ...RAMPS }] }] },
  ],
})

type Q = {
  id: number
  version: number
  items: { id: number; key: number }[]
  selected: number
  shuffled: boolean
  uri: string
  station?: boolean
  added: Set<number>
  lastAdded?: number
}

/** Plex's play queues: made from tracks, an album, a collection or a station; read in windows;
 * tracks put in (after an item, or at the end), moved and taken out. `misplace` makes the next
 * adds land in the wrong place, as Plexamp's DJ's sometimes do (counted down, one per add). */
class FakePlex {
  queues = new Map<number, Q>()
  nextQueue = 6000
  nextItem = 390_000
  misplace = 0
  staleLastAdded = false
  players = new Set<string>()
  calls: string[] = []
  extras: unknown = {
    albums: [
      { rating_key: 200, colour: '#3e63dd', year: 1997 },
      { rating_key: 201, colour: null, year: 2017 },
    ],
    covers: [],
  }
  extrasAsked = 0
  plekstenderDown = false

  keys(uri: string): number[] {
    const path = uri.replace(LIBRARY, '').split('?')[0]
    let m = /^\/library\/metadata\/([\d,]+)$/.exec(path)
    if (m)
      return m[1]
        .split(',')
        .map(Number)
        .flatMap((k) => (ALBUM[k] ? [k] : TRACKS.filter((t) => ALBUM[t] === k)))
    if (path.includes('/stations/') || path.includes('/station/')) return TRACKS
    m = /^\/library\/collections\/(\d+)\/children$/.exec(path)
    if (m) return [...TRACKS.filter((t) => ALBUM[t] === 201), ...TRACKS.filter((t) => ALBUM[t] === 200)]
    return []
  }

  item(key: number) {
    return { id: ++this.nextItem, key }
  }

  container(q: Q, center: number | null, window: number) {
    const ids = q.items.map((i) => i.id)
    const at = center !== null && ids.includes(center) ? ids.indexOf(center) : ids.indexOf(q.selected)
    const shown = q.items.slice(Math.max(0, at - window), at + window + 1)
    return {
      MediaContainer: {
        playQueueID: q.id,
        playQueueVersion: q.version,
        playQueueSelectedItemID: q.selected,
        playQueueTotalCount: q.items.length,
        playQueueShuffled: q.shuffled,
        // (A station's queue: Plex doesn't say which item it added.)
        ...(q.station ? {} : { playQueueLastAddedItemID: q.lastAdded }),
        Metadata: shown.map((i) => ({ ...track(i.key), playQueueItemID: i.id })),
      },
    }
  }

  order(id: number) {
    return this.queues.get(id)!.items.map((i) => i.key)
  }

  handle(method: string, url: URL): Response {
    const json = (body: unknown, status = 200) =>
      new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
    const p = url.searchParams
    if (p.get('X-Plex-Token') !== TOKEN) return new Response(null, { status: 401 })
    if (url.pathname === '/library/sections') return json({ MediaContainer: {} })
    this.players.add(p.get('X-Plex-Client-Identifier') ?? '')
    const path = url.pathname
    if (method === 'POST' && path === '/playQueues') {
      expect(p.get('includeLoudnessRamps')).toBe('1')
      let keys = this.keys(p.get('uri')!)
      if (!keys.length) return new Response(null, { status: 400 })
      if (p.get('shuffle') === '1') keys = keys.reverse() // (a "shuffle" a test can predict)
      const items = keys.map((k) => this.item(k))
      const start = p.get('key')
      const q: Q = {
        id: ++this.nextQueue,
        version: 1,
        items,
        selected: items.find((i) => start === `/library/metadata/${i.key}`)?.id ?? items[0].id,
        shuffled: p.get('shuffle') === '1',
        uri: p.get('uri')!,
        added: new Set(),
      }
      this.queues.set(q.id, q)
      return json(this.container(q, null, 30))
    }
    const m = /^\/playQueues\/(\d+)(\/.*)?$/.exec(path)
    const q = m && this.queues.get(Number(m[1]))
    if (!q) return new Response(null, { status: 404 })
    const rest = m![2] ?? ''
    const ids = () => q.items.map((i) => i.id)
    let mv: RegExpExecArray | null
    if (method === 'GET' && !rest) return json(this.container(q, p.has('center') ? Number(p.get('center')) : null, Number(p.get('window'))))
    if (method === 'PUT' && !rest) {
      this.calls.push('add')
      const after = p.has('after') ? Number(p.get('after')) : null
      let place: number
      if (after === null) {
        // (As Plex does: without `after`, after the selected track and what was added after it
        // before, not at the very end.)
        place = ids().indexOf(q.selected) + 1
        while (place < q.items.length && q.added.has(q.items[place].id)) place++
      } else place = ids().includes(after) ? ids().indexOf(after) + 1 : q.items.length
      if (this.misplace) {
        this.misplace-- // (lands a place too far on, as a scrambled DJ insert does)
        place = Math.min(place + 1, q.items.length)
      }
      for (const key of this.keys(p.get('uri')!)) {
        const item = this.item(key)
        q.items.splice(place++, 0, item)
        // (Plex sometimes names an older item as the one it added.)
        q.lastAdded = this.staleLastAdded ? q.items[0].id : item.id
        q.added.add(item.id)
      }
      q.version++
      return json(this.container(q, q.lastAdded ?? null, 5))
    }
    if (method === 'PUT' && (mv = /^\/items\/(\d+)\/move$/.exec(rest))) {
      this.calls.push('move')
      const id = Number(mv[1])
      const item = q.items.find((i) => i.id === id)!
      q.items = q.items.filter((i) => i !== item)
      const after = p.get('after')
      q.items.splice(after ? ids().indexOf(Number(after)) + 1 : 0, 0, item)
      q.version++
      return json(this.container(q, id, 5))
    }
    if (method === 'PUT' && /^\/(un)?shuffle$/.test(rest)) {
      // What's after the selected track, reversed, or back in the order it was made in.
      const at = ids().indexOf(q.selected) + 1
      const after = q.items.slice(at)
      q.shuffled = rest === '/shuffle'
      q.items = [...q.items.slice(0, at), ...(q.shuffled ? after.reverse() : after.sort((a, b) => a.id - b.id))]
      q.version++
      return json(this.container(q, q.selected, 30))
    }
    if (method === 'DELETE' && (mv = /^\/items\/(\d+)$/.exec(rest))) {
      const id = Number(mv[1])
      q.items = q.items.filter((i) => i.id !== id)
      if (q.selected === id && q.items.length) q.selected = q.items[0].id
      q.version++
      return json(this.container(q, null, 5))
    }
    return new Response(null, { status: 405 })
  }
}

let plex: FakePlex
const server: { method: string; path: string; search: string }[] = []

beforeEach(() => {
  vi.resetModules()
  localStorage.clear()
  plex = new FakePlex()
  server.length = 0
  vi.stubGlobal(
    'fetch',
    vi.fn(async (request: Request | string, init?: RequestInit) => {
      const input = typeof request === 'string' ? new Request(request, init) : request
      const method = init?.method ?? input.method
      const url = new URL(input.url)
      if (url.origin === PLEX) return plex.handle(method, url)
      server.push({ method, path: url.pathname, search: url.search })
      if (url.pathname.endsWith('/player/direct'))
        return Response.json({ connections: [{ uri: PLEX, local: false }], token: TOKEN, client: 'srv', machine: MACHINE })
      if (url.pathname.endsWith('/player/queue-extras')) {
        plex.extrasAsked++
        return plex.plekstenderDown ? new Response(null, { status: 502 }) : Response.json(plex.extras)
      }
      return new Response(null, { status: 404 })
    }),
  )
})

afterEach(() => vi.unstubAllGlobals())

const q = () => import('./plexQueue')

it('reads loudness ramps, and tells a run in order', async () => {
  const { parseRamp, inOrder } = await q()
  expect(parseRamp('-51.00 0.00;-9.76 0.40;3.05 8.50;')).toEqual([
    [-51, 0],
    [-9.76, 0.4],
    [3.05, 8.5],
  ])
  expect(parseRamp(null)).toEqual([])
  expect(parseRamp('junk;1 2;x y')).toEqual([[1, 2]])
  expect(inOrder([1, 2, 5, 7, 9], [2, 5, 7])).toBe(true)
  expect(inOrder([1, 7, 2, 5, 9], [2, 5, 7])).toBe(false)
  expect(inOrder([1, 2, 5, 9, 7], [2, 5, 7])).toBe(false)
  expect(inOrder([1, 2], [3])).toBe(false)
})

it('makes queues straight in Plex, as this player, with what Plekstender adds', async () => {
  const { createQueue, fetchQueue } = await q()
  const album = await createQueue(5, { kind: 'album', key: 200 })
  expect(album.items.map((i) => i.rating_key)).toEqual([300, 301])
  expect(album.selected_item_id).toBe(album.items[0].item_id)
  const first = album.items[0]
  expect(first).toMatchObject({ title: 'Paranoid Android', codec: 'flac', loudness: -9.5, gain: -3.1, album_gain: -4.2, album_peak: 0.99 })
  expect(first.start_ramp.slice(0, 2)).toEqual([
    [-51, 0],
    [-9.76, 0.4],
  ])
  expect(first.end_ramp.at(-1)).toEqual([6.35, 10.55])
  expect(first.part).toBe('/library/parts/300/1/file.flac')
  // Plekstender's colour and year for its album.
  expect(first).toMatchObject({ colour: '#3e63dd', year: 1997, cover_of: null })
  // Plex was asked as this browser's own player; Plekstender never for the queue itself.
  expect([...plex.players]).toEqual([`srv-${localStorage.getItem('plekstender-player-id')}`])
  expect(server.some((r) => r.path.includes('/player/queues'))).toBe(false)

  const songs = await createQueue(5, { kind: 'songs', rating_keys: [304, 300, 303], start_rating_key: 300 })
  expect(songs.items.map((i) => i.rating_key)).toEqual([304, 300, 303])
  expect(songs.selected_item_id).toBe(songs.items[1].item_id)

  const window = await fetchQueue(5, album.queue_id, first.item_id, 5)
  expect(window.items.map((i) => i.rating_key)).toEqual([300, 301])
  await expect(fetchQueue(5, 1)).rejects.toMatchObject({ status: 404 })
})

it('makes the right queue for stations, mixes and collections, and refuses odd ones', async () => {
  const { createQueue } = await q()
  const uri = async (source: Parameters<typeof createQueue>[1]) => plex.queues.get((await createQueue(5, source)).queue_id)!.uri

  expect(await uri({ kind: 'station', station: '/library/sections/3/stations/1', max_degrees: 2 })).toBe(
    `${LIBRARY}/library/sections/3/stations/1?maxDegreesOfSeparation=2`,
  )
  // An artist's own station; an album's (the library's station 3, from it).
  expect(await uri({ kind: 'station', station: '/library/metadata/100/station/9f1c2d3e', max_degrees: 2 })).toBe(
    `${LIBRARY}/library/metadata/100/station/9f1c2d3e?type=10&maxDegreesOfSeparation=2`,
  )
  const albums = '/library/sections/3/stations/3/200/0b1c2d3e-0000-4a5b-8c7d-000000000200'
  expect(await uri({ kind: 'station', station: albums })).toBe(`${LIBRARY}${albums}`)
  expect(await uri({ kind: 'mix', mix: '/library/metadata/304,300' })).toBe(`${LIBRARY}/library/metadata/304,300`)
  expect(await uri({ kind: 'playlist', key: 9 }).catch(() => 'none')).toBe('none') // (the fake has no playlists)
  const collection = await createQueue(5, { kind: 'collection', key: 7 })
  expect(collection.items.map((i) => i.album_rating_key)).toEqual([201, 201, 200, 200]) // (its own order)
  expect(plex.queues.get(collection.queue_id)!.uri).toBe(`${LIBRARY}/library/collections/7/children`)

  const made = plex.queues.size
  for (const bad of [
    { kind: 'station' as const, station: '/etc/passwd' },
    { kind: 'mix' as const, mix: '/somewhere/else' },
    { kind: 'mix' as const, mix: '/library/../admin' },
    { kind: 'mix' as const, mix: 'http://example.com/x' },
    { kind: 'songs' as const, rating_keys: [] },
    { kind: 'album' as const },
  ]) {
    await expect(createQueue(5, bad)).rejects.toMatchObject({ status: 422 })
  }
  expect(plex.queues.size).toBe(made)
})

it('puts tracks in, in order: between two, and at the very end', async () => {
  const { createQueue, addToQueue } = await q()
  const queue = await createQueue(5, { kind: 'album', key: 201 }) // (302, 303)
  const [id, first] = [queue.queue_id, queue.items[0].item_id]
  // A DJ's bridge from 302 to 303: 304, 300, 301 between them, in that order.
  const after = await addToQueue(5, id, [304, 300, 301], first)
  expect(plex.order(id)).toEqual([302, 304, 300, 301, 303])
  expect(plex.calls).not.toContain('move') // (nothing to put right)
  expect(after.items.map((i) => i.rating_key).slice(0, 4)).toEqual([302, 304, 300, 301])
  // At the end, also in order: at the very end, not after what was added before (as Plex's own
  // "at the end" would put them, before 303).
  await addToQueue(5, id, [301, 300], null)
  expect(plex.order(id)).toEqual([302, 304, 300, 301, 303, 301, 300])
})

it('isn’t misled by Plex naming an older item as the one it added', async () => {
  const { createQueue, addToQueue } = await q()
  const queue = await createQueue(5, { kind: 'album', key: 201 })
  plex.staleLastAdded = true
  await addToQueue(5, queue.queue_id, [304], queue.items[0].item_id) // (play next)
  expect(plex.order(queue.queue_id)).toEqual([302, 304, 303])
  await addToQueue(5, queue.queue_id, [300], null) // (at the end)
  expect(plex.order(queue.queue_id)).toEqual([302, 304, 303, 300])
  expect(plex.calls).not.toContain('move')
})

it('finds the end of a long queue in steps', async () => {
  const mod = await q()
  mod.END.step = 1
  const queue = await mod.createQueue(5, { kind: 'album', key: 201 })
  await mod.addToQueue(5, queue.queue_id, [304, 300], queue.items[0].item_id)
  await mod.addToQueue(5, queue.queue_id, [301], null)
  expect(plex.order(queue.queue_id)).toEqual([302, 304, 300, 303, 301])
})

it('puts tracks into a station’s queue, which doesn’t say what it added', async () => {
  const { createQueue, addToQueue } = await q()
  const queue = await createQueue(5, { kind: 'album', key: 201 })
  plex.queues.get(queue.queue_id)!.station = true
  await addToQueue(5, queue.queue_id, [304, 300], queue.items[0].item_id)
  expect(plex.order(queue.queue_id)).toEqual([302, 304, 300, 303])
  // The same track again (it's in the queue already): the new one is the one placed.
  await addToQueue(5, queue.queue_id, [304], queue.items[0].item_id)
  expect(plex.order(queue.queue_id)).toEqual([302, 304, 304, 300, 303])
})

it('puts misplaced tracks right', async () => {
  const { createQueue, addToQueue } = await q()
  vi.spyOn(console, 'warn').mockImplementation(() => undefined)
  const queue = await createQueue(5, { kind: 'album', key: 201 })
  // Plex puts two of the three in the wrong place (as Plexamp's DJ inserts sometimes end up):
  // they're moved back where they belong before anything else happens to the queue.
  plex.misplace = 2
  await addToQueue(5, queue.queue_id, [304, 300, 301], queue.items[0].item_id)
  expect(plex.order(queue.queue_id)).toEqual([302, 304, 300, 301, 303])
  expect(plex.calls).toContain('move')
})

it('doesn’t mix two lots put in at once', async () => {
  const { createQueue, addToQueue } = await q()
  const queue = await createQueue(5, { kind: 'album', key: 201 })
  const first = queue.items[0].item_id
  // After the same track at the same time: one waits for the other, so each lands as one run.
  await Promise.all([addToQueue(5, queue.queue_id, [304, 300], first), addToQueue(5, queue.queue_id, [301, 305], first)])
  const order = plex.order(queue.queue_id)
  expect([order[0], order.at(-1)]).toEqual([302, 303])
  expect([
    [304, 300, 301, 305],
    [301, 305, 304, 300],
  ]).toContainEqual(order.slice(1, -1))
})

it('moves, takes out and shuffles', async () => {
  const { createQueue, moveInQueue, removeFromQueue, shuffleQueue } = await q()
  const queue = await createQueue(5, { kind: 'album', key: 201 })
  const [one, two] = queue.items.map((i) => i.item_id)
  await moveInQueue(5, queue.queue_id, two, null)
  expect(plex.order(queue.queue_id)).toEqual([303, 302])
  await removeFromQueue(5, queue.queue_id, one)
  expect(plex.order(queue.queue_id)).toEqual([303])

  const four = await createQueue(5, { kind: 'songs', rating_keys: [300, 301, 302, 303] })
  const on = await shuffleQueue(5, four.queue_id, true)
  expect(on.shuffled).toBe(true)
  expect(plex.order(four.queue_id)).toEqual([300, 303, 302, 301]) // (the playing track stays first)
  const off = await shuffleQueue(5, four.queue_id, false)
  expect(off.shuffled).toBe(false)
  expect(plex.order(four.queue_id)).toEqual([300, 301, 302, 303])
})

it('says whose song a cover is, asks Plekstender once in a while, and plays without it', async () => {
  const cover = { artist: 'Portishead', title: 'Glory Box', url: null, cover_url: null, source: 'secondhandsongs' }
  plex.extras = { albums: [], covers: [{ rating_key: 302, cover_of: cover }] }
  const { createQueue, fetchQueue } = await q()
  const queue = await createQueue(5, { kind: 'album', key: 201 })
  expect(queue.items.map((i) => i.cover_of?.title ?? null)).toEqual(['Glory Box', null])
  const asked = server.find((r) => r.path.endsWith('/queue-extras'))!
  const params = new URLSearchParams(asked.search)
  expect(params.getAll('rating_keys').map(Number).sort()).toEqual([302, 303])
  expect(params.getAll('album_keys').map(Number)).toEqual([201])
  // Known now: not asked again for these.
  await fetchQueue(5, queue.queue_id)
  expect(plex.extrasAsked).toBe(1)

  // Plekstender can't be reached: the queue's all there, without what it adds.
  plex.plekstenderDown = true
  const other = await createQueue(5, { kind: 'album', key: 202 })
  expect(other.items.map((i) => [i.rating_key, i.colour, i.cover_of])).toEqual([
    [304, null, null],
    [305, null, null],
  ])
})

it('says Plex can’t be reached, and that Plex couldn’t do it', async () => {
  const { createQueue } = await q()
  const real = globalThis.fetch
  vi.stubGlobal('fetch', async (request: Request | string, init?: RequestInit) => {
    const url = new URL(typeof request === 'string' ? request : request.url)
    if (url.origin === PLEX) throw new TypeError('Failed to fetch')
    return real(request, init)
  })
  await expect(createQueue(5, { kind: 'album', key: 200 })).rejects.toMatchObject({ status: 503 })

  vi.stubGlobal('fetch', real)
  vi.resetModules()
  const fresh = await q()
  await expect(fresh.createQueue(5, { kind: 'mix', mix: '/library/metadata/999' })).rejects.toMatchObject({ status: 502 })
})
