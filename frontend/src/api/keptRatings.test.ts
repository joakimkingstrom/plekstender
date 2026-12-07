// @vitest-environment-options {"url": "https://plekstender.example.com/play"}
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

let away = false
let me: number | undefined = 7
vi.mock('../away', () => ({
  isAway: () => away,
  kept: () => (me === undefined ? null : { me: { id: me }, servers: [], at: 0 }),
}))
const toPlex: { path: string; params: Record<string, string | number> }[] = []
let plexFails = false
vi.mock('../player/plexDirect', () => ({
  plexCall: vi.fn(async (_serverId: number, _method: string, path: string, params: Record<string, string | number> = {}) => {
    if (plexFails) throw new Error('no way to Plex')
    toPlex.push({ path, params })
    return {}
  }),
}))

const { rateItem, sendKeptRatings } = await import('./keptRatings')

let toPlekstender: { serverId: number; body: Record<string, unknown> }[]
let answer: (body: Record<string, unknown>) => Response

beforeEach(() => {
  localStorage.clear()
  away = false
  me = 7
  plexFails = false
  toPlex.length = 0
  toPlekstender = []
  answer = () => Response.json({ rating_key: 1, item_type: 'track', user_rating: null })
  vi.stubGlobal(
    'fetch',
    vi.fn(async (request: Request) => {
      const serverId = Number(new URL(request.url).pathname.split('/')[3])
      const body = (await request.json()) as Record<string, unknown>
      toPlekstender.push({ serverId, body })
      return answer(body)
    }),
  )
})

afterEach(() => {
  vi.unstubAllGlobals()
})

it('rates in Plekstender while it answers', async () => {
  await rateItem(1, 300, 8)
  expect(toPlekstender).toEqual([{ serverId: 1, body: { rating_key: 300, rating: 8 } }])
  expect(toPlex).toEqual([])
  expect(await sendKeptRatings(7)).toEqual([])
})

it('away, rates straight in Plex, and sends Plekstender the latest of each once it’s back', async () => {
  away = true
  await rateItem(1, 300, 8)
  await rateItem(1, 300, 6) // (the latest counts)
  await rateItem(2, 400, null)
  expect(toPlex).toEqual([
    { path: '/:/rate', params: { key: 300, identifier: 'com.plexapp.plugins.library', rating: 8 } },
    { path: '/:/rate', params: { key: 300, identifier: 'com.plexapp.plugins.library', rating: 6 } },
    { path: '/:/rate', params: { key: 400, identifier: 'com.plexapp.plugins.library', rating: -1 } },
  ])
  expect(toPlekstender).toEqual([])

  away = false
  expect(await sendKeptRatings(7)).toEqual([1, 2])
  expect(toPlekstender.map((r) => [r.serverId, r.body.rating_key, r.body.rating])).toEqual([
    [1, 300, 6],
    [2, 400, null],
  ])
  expect(typeof toPlekstender[0].body.rated_at).toBe('string')
  // Sent: not again.
  expect(await sendKeptRatings(7)).toEqual([])
})

it('keeps one even when Plex can’t be reached, for Plekstender to put in Plex', async () => {
  away = true
  plexFails = true
  await expect(rateItem(1, 300, 8)).resolves.toBeUndefined()
  away = false
  expect(await sendKeptRatings(7)).toEqual([1])
})

it('sends only the ratings of whoever’s signed in', async () => {
  away = true
  await rateItem(1, 300, 8)
  away = false
  expect(await sendKeptRatings(8)).toEqual([])
  expect(toPlekstender).toEqual([])
  expect(await sendKeptRatings(7)).toEqual([1])
})

it('drops one Plekstender can’t find, and keeps the rest for later when it fails', async () => {
  away = true
  await rateItem(1, 300, 8)
  await rateItem(1, 301, 4)
  await rateItem(1, 302, 2)
  away = false
  answer = (body) =>
    body.rating_key === 300
      ? Response.json({ detail: 'Item not found' }, { status: 404 })
      : body.rating_key === 301
        ? Response.json({ detail: 'Plex didn’t save it' }, { status: 502 })
        : Response.json({})
  expect(await sendKeptRatings(7)).toEqual([])
  expect(toPlekstender.map((r) => r.body.rating_key)).toEqual([300, 301])

  answer = () => Response.json({})
  toPlekstender = []
  expect(await sendKeptRatings(7)).toEqual([1])
  expect(toPlekstender.map((r) => r.body.rating_key)).toEqual([301, 302])
})

it('sends once at a time', async () => {
  away = true
  await rateItem(1, 300, 8)
  away = false
  const [a, b] = await Promise.all([sendKeptRatings(7), sendKeptRatings(7)])
  expect(a).toEqual([1])
  expect(b).toEqual([1])
  expect(toPlekstender).toHaveLength(1)
})
