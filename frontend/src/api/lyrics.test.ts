// @vitest-environment-options {"url": "https://plekstender.example.com/play"}
import 'fake-indexeddb/auto'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { setAway } from '../away'
import { forgetDevice } from '../player/onDevice'
import { plexLevels, resetDirect } from '../player/plexDirect'
import { fetchLyrics, keepLyricsAhead } from './player'

const PLEX = 'https://plex.example.com'
let files: unknown
let plexLrc: string | null
const asked: string[] = []

beforeEach(() => {
  resetDirect()
  asked.length = 0
  files = { kind: 'none', lines: [] }
  plexLrc = '[00:02.00]From Plex'
  vi.stubGlobal(
    'fetch',
    vi.fn(async (request: Request | string) => {
      const url = new URL(typeof request === 'string' ? request : request.url)
      asked.push(url.pathname + url.search)
      if (url.pathname.endsWith('/player/direct'))
        return Response.json({ connections: [{ uri: PLEX, local: false }], token: 't', client: 'srv' })
      if (url.pathname.endsWith('/file-lyrics')) return Response.json(files)
      if (url.pathname === '/library/metadata/300')
        return Response.json({
          MediaContainer: {
            Metadata: [
              {
                Media: [
                  {
                    Part: [
                      {
                        Stream: [
                          { streamType: 2, id: 7300, codec: 'flac' },
                          { streamType: 4, codec: 'txt', key: '/library/streams/8300' },
                          { streamType: 4, codec: 'lrc', key: '/library/streams/9300' },
                        ],
                      },
                    ],
                  },
                ],
              },
            ],
          },
        })
      if (url.pathname === '/library/streams/9300') return plexLrc === null ? new Response(null, { status: 404 }) : new Response(plexLrc)
      if (url.pathname === '/library/streams/7300/levels')
        return Response.json({ MediaContainer: { Level: [{ v: -40.5 }, { v: '-12.25' }, { v: -6 }] } })
      return Response.json({ MediaContainer: {} })
    }),
  )
})

afterEach(async () => {
  vi.unstubAllGlobals()
  setAway(false)
  delete (window as { plekstender?: unknown }).plekstender
  await forgetDevice()
})

it('takes a track’s loudness curve straight from Plex, asking for its metadata once', async () => {
  expect(await plexLevels(5, 300)).toEqual([-40.5, -12.25, -6])
  expect(asked).toContain('/library/streams/7300/levels?subsample=128&X-Plex-Token=t')
  await plexLevels(5, 300)
  expect(asked.filter((a) => a.startsWith('/library/metadata/300'))).toHaveLength(1)
  // (Not analysed, or no audio stream: none.)
  expect(await plexLevels(5, 301)).toEqual([])
})

it('reads Plex’s lyrics itself (the timed file first), and takes the files’ when they’re as good', async () => {
  // Nothing in the files: Plex's, timed.
  expect(await fetchLyrics(5, 300)).toEqual({ kind: 'synced', lines: [{ time_ms: 2000, text: 'From Plex', words: [] }] })
  // Word-timed in the files: theirs.
  files = { kind: 'word', lines: [{ time_ms: 1000, text: 'Rain', words: [{ time_ms: 1000, text: 'Rain', end_ms: null }] }] }
  expect((await fetchLyrics(5, 300)).kind).toBe('word')
  // Plain in the files, nothing from Plex: the files'.
  files = { kind: 'plain', lines: [{ time_ms: null, text: 'Just words', words: [] }] }
  plexLrc = null
  expect(await fetchLyrics(5, 300)).toEqual(files)
})

it('in the app, keeps the files’ lyrics on the device (ahead too), for when Plekstender’s away', async () => {
  ;(window as { plekstender?: unknown }).plekstender = { native: { version: 4, plexDirect: async () => null } }
  files = { kind: 'plain', lines: [{ time_ms: null, text: 'Kept words', words: [] }] }
  plexLrc = null
  await keepLyricsAhead(5, [300, 301])
  expect(asked.filter((a) => a.includes('/file-lyrics'))).toHaveLength(2)
  await keepLyricsAhead(5, [300, 301]) // (kept: not asked again)
  expect(asked.filter((a) => a.includes('/file-lyrics'))).toHaveLength(2)

  setAway(true)
  asked.length = 0
  expect(await fetchLyrics(5, 301)).toEqual(files)
  expect(asked.filter((a) => a.includes('/file-lyrics'))).toEqual([])
  // Never kept: Plex's alone.
  expect((await fetchLyrics(5, 302)).kind).toBe('none')
})

it('a browser keeps none (it can’t play without Plekstender)', async () => {
  await keepLyricsAhead(5, [300])
  expect(asked).toEqual([])
})
