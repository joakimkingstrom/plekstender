import { useInfiniteQuery, useQuery } from '@tanstack/react-query'
import { useDeferredValue, useState, type ReactNode } from 'react'
import { Link, useParams } from 'react-router'
import { errorMessage } from '../api/client'
import { useActiveServer } from '../api/library'
import { plexList, plexPlaylists, plexStationsAndMixes, plexWithChildren, searchPlex, type PlexItem } from '../api/plexLibrary'
import { Artwork } from '../components/library'
import { fieldClass } from '../components/looks'
import { StationTile } from '../components/RadioStations'
import { Segmented } from '../components/Segmented'
import { TilePlay } from '../components/TilePlay'
import { Button, Notice, PageTitle, Spinner } from '../components/ui'
import { formatDuration } from '../format'
import { start } from '../player/engine'
import type { QueueSource } from '../player/plexQueue'
import { keptStations } from '../player/syncPack'

/**
 * Play's Plex pages: the library read straight from the Plex server, for when Plekstender can't
 * be reached (away.ts). Search, artists, albums, Plex's playlists, and its radios and mixes;
 * all of them play.
 */

/** The server Play's on, and its music libraries. */
function usePlexServer(): { serverId: number; sections: string[] } | null {
  const { active } = useActiveServer()
  return active && active.music_section_keys.length ? { serverId: active.id, sections: active.music_section_keys } : null
}

function NoServer() {
  return <Notice tone="warn">Play doesn’t know your Plex server’s music library yet. It needs Plekstender once, to find it.</Notice>
}

/** What a query brings: a spinner while it comes, what went wrong if it didn't. */
function Shown<T>({
  query,
  children,
}: {
  query: { isPending: boolean; error: unknown; data: T | undefined }
  children: (data: T) => ReactNode
}) {
  if (query.isPending)
    return (
      <div className="flex justify-center py-16">
        <Spinner large />
      </div>
    )
  if (query.error || query.data === undefined) return <Notice tone="error">{errorMessage(query.error)}</Notice>
  return <>{children(query.data)}</>
}

function Tiles({ children }: { children: ReactNode }) {
  return <ul className="grid grid-cols-[repeat(auto-fill,minmax(8.5rem,1fr))] gap-4">{children}</ul>
}

/** A cover tile: to its page (or, with none, a click plays it), with the play button over it. */
function Tile({
  serverId,
  title,
  subtitle,
  thumb,
  to,
  round = false,
  play,
}: {
  serverId: number
  title: string
  subtitle?: string | null
  thumb: string | null
  to?: string
  round?: boolean
  play: () => void
}) {
  const face = (
    <>
      <Artwork serverId={serverId} path={thumb} title={title} size={300} round={round} className="w-full shadow" />
      <span className={`mt-2 block truncate text-sm font-medium ${round ? 'text-center' : ''}`}>{title}</span>
      {subtitle && <span className={`block truncate text-xs text-muted ${round ? 'text-center' : ''}`}>{subtitle}</span>}
    </>
  )
  return (
    <li className="group relative min-w-0">
      {to ? (
        <Link to={to} className="block">
          {face}
        </Link>
      ) : (
        <button type="button" className="block w-full text-left" onClick={play}>
          {face}
        </button>
      )}
      <div className="absolute inset-x-2 top-[calc(100%-4.75rem)] flex justify-end opacity-0 transition-opacity group-hover:opacity-100 focus-within:opacity-100">
        <TilePlay label={`Play ${title}`} onPlay={play} />
      </div>
    </li>
  )
}

const play = (serverId: number, source: QueueSource, label: string) => void start(serverId, source, label)

function ArtistTiles({ serverId, artists }: { serverId: number; artists: PlexItem[] }) {
  return (
    <Tiles>
      {artists.map((a) => (
        <Tile
          key={a.key}
          serverId={serverId}
          title={a.title}
          thumb={a.thumb}
          round
          to={`/plex/artists/${a.key}`}
          play={() => play(serverId, { kind: 'artist', key: a.key }, a.title)}
        />
      ))}
    </Tiles>
  )
}

function AlbumTiles({ serverId, albums, artist = true }: { serverId: number; albums: PlexItem[]; artist?: boolean }) {
  return (
    <Tiles>
      {albums.map((a) => (
        <Tile
          key={a.key}
          serverId={serverId}
          title={a.title}
          subtitle={artist ? a.artist : a.year ? String(a.year) : null}
          thumb={a.thumb}
          to={`/plex/albums/${a.key}`}
          play={() => play(serverId, { kind: 'album', key: a.key }, a.title)}
        />
      ))}
    </Tiles>
  )
}

/** Tracks, in order: a click plays from that one on. */
function TrackRows({
  serverId,
  tracks,
  label,
  numbered = false,
}: {
  serverId: number
  tracks: PlexItem[]
  label: string
  numbered?: boolean
}) {
  const keys = tracks.map((t) => t.key)
  return (
    <ol className="divide-y divide-border">
      {tracks.map((t, i) => (
        <li key={`${t.key}-${i}`}>
          <button
            type="button"
            className="flex w-full items-center gap-3 rounded-lg px-2 py-2 text-left hover:bg-surface-2"
            onClick={() => play(serverId, { kind: 'songs', rating_keys: keys.slice(i) }, label)}
          >
            {numbered ? (
              <span className="w-6 shrink-0 text-right text-xs tabular-nums text-muted">{t.index ?? i + 1}</span>
            ) : (
              <Artwork serverId={serverId} path={t.thumb} title={t.title} size={64} className="size-10 shrink-0" />
            )}
            <span className="min-w-0 flex-1">
              <span className="block truncate text-sm">{t.title}</span>
              {!numbered && (t.artist || t.album) && (
                <span className="block truncate text-xs text-muted">{[t.artist, t.album].filter(Boolean).join(' · ')}</span>
              )}
            </span>
            {t.durationMs !== null && <span className="shrink-0 text-xs tabular-nums text-muted">{formatDuration(t.durationMs)}</span>}
          </button>
        </li>
      ))}
    </ol>
  )
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="mb-8">
      <h2 className="mb-3 text-lg font-semibold">{title}</h2>
      {children}
    </section>
  )
}

// --- search ---------------------------------------------------------------------------------

export function PlexSearchPage() {
  const server = usePlexServer()
  const [typed, setTyped] = useState('')
  const query = useDeferredValue(typed.trim())
  const found = useQuery({
    queryKey: ['plex', 'search', server?.serverId, query],
    queryFn: () => searchPlex(server!.serverId, server!.sections, query),
    enabled: Boolean(server && query),
  })
  if (!server) return <NoServer />
  const { serverId } = server
  return (
    <div>
      <PageTitle subtitle="Straight from your Plex server, while Plekstender can’t be reached.">Search Plex</PageTitle>
      <input
        type="search"
        // (The page is for searching: straight to it.)
        autoFocus
        value={typed}
        onChange={(e) => setTyped(e.target.value)}
        placeholder="Artists, albums, tracks"
        aria-label="Search Plex"
        className={`${fieldClass} mb-6 w-full max-w-xl`}
      />
      {query && (
        <Shown query={found}>
          {(f) =>
            f.artists.length + f.albums.length + f.tracks.length === 0 ? (
              <p className="text-sm text-muted">Nothing in Plex for “{query}”.</p>
            ) : (
              <>
                {f.artists.length > 0 && (
                  <Section title="Artists">
                    <ArtistTiles serverId={serverId} artists={f.artists} />
                  </Section>
                )}
                {f.albums.length > 0 && (
                  <Section title="Albums">
                    <AlbumTiles serverId={serverId} albums={f.albums} />
                  </Section>
                )}
                {f.tracks.length > 0 && (
                  <Section title="Tracks">
                    <TrackRows serverId={serverId} tracks={f.tracks} label={`“${query}”`} />
                  </Section>
                )}
              </>
            )
          }
        </Shown>
      )}
    </div>
  )
}

// --- artists and albums ---------------------------------------------------------------------

/** All of a library's artists or albums, by name, a page at a time. */
function PlexListPage({ kind }: { kind: 'artist' | 'album' }) {
  const server = usePlexServer()
  const [picked, setPicked] = useState<string | null>(null)
  const section = server && (picked && server.sections.includes(picked) ? picked : server.sections[0])
  const list = useInfiniteQuery({
    queryKey: ['plex', kind, server?.serverId, section],
    queryFn: ({ pageParam }) => plexList(server!.serverId, section!, kind, pageParam),
    initialPageParam: 0,
    getNextPageParam: (last, pages) => {
      const had = pages.reduce((n, p) => n + p.items.length, 0)
      return had < last.total && last.items.length > 0 ? had : undefined
    },
    enabled: Boolean(server && section),
  })
  if (!server || !section) return <NoServer />
  const items = list.data?.pages.flatMap((p) => p.items) ?? []
  const total = list.data?.pages[0]?.total
  return (
    <div>
      <PageTitle
        subtitle={total !== undefined ? `${total} in Plex` : undefined}
        action={
          server.sections.length > 1 ? (
            <Segmented
              value={section}
              options={server.sections.map((s, i) => [s, `Library ${i + 1}`])}
              onChange={setPicked}
              label="Music library"
            />
          ) : undefined
        }
      >
        {kind === 'artist' ? 'Artists' : 'Albums'}
      </PageTitle>
      <Shown query={{ isPending: list.isPending, error: list.error, data: list.data }}>
        {() => (
          <>
            {kind === 'artist' ? (
              <ArtistTiles serverId={server.serverId} artists={items} />
            ) : (
              <AlbumTiles serverId={server.serverId} albums={items} />
            )}
            {list.hasNextPage && (
              <div className="mt-6 flex justify-center">
                <Button onClick={() => void list.fetchNextPage()} busy={list.isFetchingNextPage}>
                  Show more
                </Button>
              </div>
            )}
          </>
        )}
      </Shown>
    </div>
  )
}

export function PlexArtistsPage() {
  return <PlexListPage kind="artist" />
}

export function PlexAlbumsPage() {
  return <PlexListPage kind="album" />
}

/** An item's page: its cover, name and Play, then what's in it. */
function ItemPage({
  kind,
  children,
}: {
  kind: 'artist' | 'album' | 'playlist'
  children: (serverId: number, item: PlexItem, inside: PlexItem[]) => ReactNode
}) {
  const server = usePlexServer()
  const key = Number(useParams().key)
  const found = useQuery({
    queryKey: ['plex', kind, server?.serverId, key, 'with'],
    queryFn: () => plexWithChildren(server!.serverId, key, kind === 'playlist'),
    enabled: Boolean(server && key),
  })
  if (!server) return <NoServer />
  const { serverId } = server
  return (
    <Shown query={found}>
      {({ item, children: inside }) =>
        !item ? (
          <Notice tone="warn">Plex doesn’t have that any more.</Notice>
        ) : (
          <div>
            <div className="mb-8 flex flex-wrap items-end gap-6">
              <Artwork
                serverId={serverId}
                path={item.thumb}
                title={item.title}
                size={480}
                round={kind === 'artist'}
                className="size-40 shadow-lg"
              />
              <div className="min-w-0">
                <h1 className="text-2xl font-bold tracking-tight">{item.title}</h1>
                {kind === 'album' && item.artist && (
                  <p className="mt-1 text-sm text-muted">
                    {item.artistKey ? (
                      <Link to={`/plex/artists/${item.artistKey}`} className="hover:underline">
                        {item.artist}
                      </Link>
                    ) : (
                      item.artist
                    )}
                    {item.year ? ` · ${item.year}` : ''}
                  </p>
                )}
                <div className="mt-4">
                  <Button variant="primary" onClick={() => play(serverId, { kind, key: item.key }, item.title)}>
                    Play
                  </Button>
                </div>
              </div>
            </div>
            {children(serverId, item, inside)}
          </div>
        )
      }
    </Shown>
  )
}

export function PlexArtistPage() {
  return (
    <ItemPage kind="artist">
      {(serverId, _artist, albums) => (
        <Section title="Albums">
          <AlbumTiles serverId={serverId} albums={albums} artist={false} />
        </Section>
      )}
    </ItemPage>
  )
}

export function PlexAlbumPage() {
  return (
    <ItemPage kind="album">
      {(serverId, album, tracks) => <TrackRows serverId={serverId} tracks={tracks} label={album.title} numbered />}
    </ItemPage>
  )
}

// --- playlists, radios and mixes ------------------------------------------------------------

export function PlexPlaylistsPage() {
  const server = usePlexServer()
  const lists = useQuery({
    queryKey: ['plex', 'playlists', server?.serverId],
    queryFn: () => plexPlaylists(server!.serverId),
    enabled: Boolean(server),
  })
  if (!server) return <NoServer />
  const { serverId } = server
  return (
    <div>
      <PageTitle subtitle="Your playlists in Plex.">Playlists</PageTitle>
      <Shown query={lists}>
        {(found) =>
          found.length === 0 ? (
            <p className="text-sm text-muted">No music playlists in Plex.</p>
          ) : (
            <Tiles>
              {found.map((p) => (
                <Tile
                  key={p.key}
                  serverId={serverId}
                  title={p.title}
                  subtitle={p.count !== null ? `${p.count} tracks` : null}
                  thumb={p.thumb}
                  to={`/plex/playlists/${p.key}`}
                  play={() => play(serverId, { kind: 'playlist', key: p.key }, p.title)}
                />
              ))}
            </Tiles>
          )
        }
      </Shown>
    </div>
  )
}

export function PlexPlaylistPage() {
  return (
    <ItemPage kind="playlist">{(serverId, list, tracks) => <TrackRows serverId={serverId} tracks={tracks} label={list.title} />}</ItemPage>
  )
}

export function PlexRadiosPage() {
  const server = usePlexServer()
  const found = useQuery({
    queryKey: ['plex', 'radios', server?.serverId, server?.sections],
    queryFn: () => plexStationsAndMixes(server!.serverId, server!.sections),
    enabled: Boolean(server),
  })
  // Your own stations, as the app kept them (the sync pack): they play from what it kept.
  const yours = useQuery({
    queryKey: ['plex', 'kept-stations', server?.serverId],
    queryFn: () => keptStations(server!.serverId),
    enabled: Boolean(server),
  })
  if (!server) return <NoServer />
  const { serverId } = server
  return (
    <div>
      <PageTitle subtitle="Your stations, and Plex’s own radios and mixes for your library.">Radios</PageTitle>
      {(yours.data?.length ?? 0) > 0 && (
        <Section title="Your stations">
          <Tiles>
            {yours.data!.map((st) => (
              <li key={st.id}>
                <StationTile serverId={serverId} station={st} />
              </li>
            ))}
          </Tiles>
        </Section>
      )}
      <Shown query={found}>
        {({ stations, mixes }) => (
          <>
            {stations.length > 0 && (
              <Section title="Radios">
                <Tiles>
                  {stations.map((s) => (
                    <Tile
                      key={s.station}
                      serverId={serverId}
                      title={s.title}
                      thumb={s.thumb}
                      play={() => play(serverId, { kind: 'station', station: s.station }, s.title)}
                    />
                  ))}
                </Tiles>
              </Section>
            )}
            {mixes.length > 0 && (
              <Section title="Mixes for you">
                <Tiles>
                  {mixes.map((m) => (
                    <Tile
                      key={m.mix}
                      serverId={serverId}
                      title={m.title}
                      subtitle={m.subtitle}
                      thumb={m.thumb}
                      play={() => play(serverId, { kind: 'mix', mix: m.mix }, m.title)}
                    />
                  ))}
                </Tiles>
              </Section>
            )}
            {stations.length + mixes.length === 0 && <p className="text-sm text-muted">Plex has no radios or mixes for this library.</p>}
          </>
        )}
      </Shown>
    </div>
  )
}
