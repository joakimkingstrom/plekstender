import { beforeEach, expect, it, vi } from 'vitest'

const answers = new Map<string, Record<string, unknown>>()
const asked: { path: string; params: Record<string, string | number> }[] = []
vi.mock('../player/plexDirect', () => ({
  plexCall: vi.fn(async (_serverId: number, _method: string, path: string, params: Record<string, string | number> = {}) => {
    asked.push({ path, params })
    return answers.get(path) ?? {}
  }),
}))

const { plexItem, plexList, plexStationsAndMixes, plexWithChildren, searchPlex } = await import('./plexLibrary')

beforeEach(() => {
  answers.clear()
  asked.length = 0
})

it('makes Plex’s items plain: a track’s artist is its own credit, else its album artist’s', () => {
  expect(
    plexItem({
      ratingKey: '300',
      type: 'track',
      title: 'Ain’t It Fun',
      grandparentTitle: 'Paramore',
      grandparentRatingKey: '10',
      parentTitle: 'Paramore',
      parentRatingKey: '20',
      parentYear: 2013,
      parentThumb: '/library/metadata/20/thumb/1',
      index: 6,
      duration: 296000,
    }),
  ).toEqual({
    key: 300,
    type: 'track',
    title: 'Ain’t It Fun',
    artist: 'Paramore',
    artistKey: 10,
    album: 'Paramore',
    albumKey: 20,
    year: 2013,
    thumb: '/library/metadata/20/thumb/1',
    index: 6,
    durationMs: 296000,
    count: null,
  })
  expect(plexItem({ ratingKey: '1', type: 'track', title: 'x', originalTitle: 'Guest', grandparentTitle: 'Various' }).artist).toBe('Guest')
  expect(
    plexItem({ ratingKey: '20', type: 'album', title: 'Paramore', parentTitle: 'Paramore', parentRatingKey: '10', leafCount: 17 }),
  ).toMatchObject({
    artist: 'Paramore',
    artistKey: 10,
    count: 17,
  })
})

it('searches the music libraries only', async () => {
  answers.set('/hubs/search', {
    Hub: [
      { type: 'artist', Metadata: [{ ratingKey: '10', type: 'artist', title: 'Paramore', librarySectionID: 3 }] },
      { type: 'album', Metadata: [{ ratingKey: '20', type: 'album', title: 'Riot!', librarySectionID: 3 }] },
      { type: 'movie', Metadata: [{ ratingKey: '99', type: 'movie', title: 'Paramore: the film', librarySectionID: 1 }] },
      {
        type: 'track',
        Metadata: [
          { ratingKey: '30', type: 'track', title: 'Misery Business', librarySectionID: 3 },
          { ratingKey: '31', type: 'track', title: 'Elsewhere', librarySectionID: 7 },
        ],
      },
    ],
  })
  const found = await searchPlex(1, ['3'], ' paramore ')
  expect(found.artists.map((a) => a.title)).toEqual(['Paramore'])
  expect(found.albums.map((a) => a.title)).toEqual(['Riot!'])
  expect(found.tracks.map((a) => a.title)).toEqual(['Misery Business'])
  expect(asked[0]).toEqual({ path: '/hubs/search', params: { query: 'paramore', limit: 12 } })
  expect(await searchPlex(1, ['3'], '  ')).toEqual({ artists: [], albums: [], tracks: [] })
  expect(asked).toHaveLength(1)
})

it('lists a library’s artists and albums a page at a time', async () => {
  answers.set('/library/sections/3/all', { totalSize: 250, Metadata: [{ ratingKey: '20', type: 'album', title: 'Riot!' }] })
  const page = await plexList(1, '3', 'album', 100)
  expect(page.total).toBe(250)
  expect(page.items[0].title).toBe('Riot!')
  expect(asked[0].params).toMatchObject({ type: 9, sort: 'titleSort', 'X-Plex-Container-Start': 100, 'X-Plex-Container-Size': 100 })
})

it('an album with its tracks; a playlist with its own', async () => {
  answers.set('/library/metadata/20', { Metadata: [{ ratingKey: '20', type: 'album', title: 'Riot!' }] })
  answers.set('/library/metadata/20/children', { Metadata: [{ ratingKey: '30', type: 'track', title: 'Misery Business' }] })
  const album = await plexWithChildren(1, 20)
  expect(album.item?.title).toBe('Riot!')
  expect(album.children.map((t) => t.key)).toEqual([30])
  await plexWithChildren(1, 77, true)
  expect(asked.slice(2).map((a) => a.path)).toEqual(['/playlists/77', '/playlists/77/items'])
})

it('Plex’s stations and mixes, once each, only the ones that can be played', async () => {
  answers.set('/hubs/sections/3', {
    Hub: [
      {
        hubIdentifier: 'music.stations.3',
        Metadata: [
          { key: '/library/sections/3/stations/1', title: 'Library Radio', type: 'playlist' },
          { key: '/library/sections/3/stations/1', title: 'Again', type: 'playlist' },
          { key: '/library/sections/3/stations/genre', title: 'Genre Radio', type: 'directory' },
        ],
      },
      { hubIdentifier: 'music.mixes.3', Metadata: [{ key: '/library/metadata/10/mix', title: 'Paramore Mix', summary: 'And more' }] },
      { hubIdentifier: 'music.recent.3', Metadata: [{ key: '/library/metadata/20', title: 'Riot!' }] },
    ],
  })
  const { stations, mixes } = await plexStationsAndMixes(1, ['3'])
  expect(stations).toEqual([{ title: 'Library Radio', station: '/library/sections/3/stations/1', thumb: null }])
  expect(mixes).toEqual([{ title: 'Paramore Mix', mix: '/library/metadata/10/mix', subtitle: 'And more', thumb: null }])
})
