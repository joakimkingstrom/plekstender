import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { setAway } from '../away'
import { Layout } from './Layout'

const me = {
  id: 1,
  username: 'joakim',
  email: null,
  thumb_url: null,
  is_admin: false,
  preferences: { accent: null, skip_threshold: 80, phone_start: 'rate' },
}

function renderAt(path: string) {
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter initialEntries={[path]}>
        <Routes>
          <Route element={<Layout />}>
            <Route path="/" element={<p>Home page</p>} />
            <Route path="/library/rate" element={<p>Rate page</p>} />
            <Route path="/play" element={<p>Play home</p>} />
            <Route path="/play/*" element={<p>A Play page</p>} />
            <Route path="/plex" element={<p>Plex search</p>} />
          </Route>
          <Route path="/login" element={<p>Login page</p>} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  )
}

function phone(matches: boolean) {
  vi.stubGlobal('matchMedia', (query: string) => ({ matches, media: query, addEventListener() {}, removeEventListener() {} }))
}

// (These have no server: Get started is put off, as if they'd said Later.)
beforeEach(() => sessionStorage.setItem('plekstender-get-started-later', '1'))
afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  setAway(false)
  delete (window as { plekstender?: unknown }).plekstender
  localStorage.clear()
})

describe('Layout', () => {
  it("doesn't sign you out when the server can't be reached", async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => Promise.reject(new TypeError('Failed to fetch'))),
    )
    renderAt('/')
    expect(await screen.findByRole('heading', { name: /can't be reached|offline/ })).toBeInTheDocument()
    expect(screen.queryByText('Login page')).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Try again' })).toBeInTheDocument()
  })

  it('in the desktop app, goes on with Plex alone when Plekstender can’t be reached, and comes back when it answers', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    let down = true
    const json = (body: unknown) => new Response(JSON.stringify(body), { headers: { 'content-type': 'application/json' } })
    const rated: unknown[] = []
    const fetch = vi.fn(async (input: Request | string) => {
      if (down) throw new TypeError('Failed to fetch')
      const path = new URL(typeof input === 'string' ? input : input.url, location.origin).pathname
      if (path === '/api/servers/1/ratings' && typeof input !== 'string') {
        rated.push(await input.json())
        return json({ rating_key: 300, item_type: 'track', user_rating: 8 })
      }
      return path === '/api/servers' ? json([]) : json(me)
    })
    vi.stubGlobal('fetch', fetch)
    // (The app, signed in to Plex; and what Play kept the last time Plekstender answered,
    // and a rating made while it was away.)
    ;(window as { plekstender?: unknown }).plekstender = { native: { version: 4, plexDirect: async () => null } }
    localStorage.setItem('plekstender-kept', JSON.stringify({ me, servers: [], at: Date.now() }))
    const at = '2026-12-07T10:00:00.000Z'
    localStorage.setItem('plekstender-kept-ratings', JSON.stringify([{ user: 1, serverId: 1, ratingKey: 300, rating: 8, at }]))
    phone(false)
    renderAt('/play/radios')
    expect(await screen.findByText('Plex search')).toBeInTheDocument()
    expect(screen.getByText(/Plekstender can’t be reached/)).toBeInTheDocument()
    // (The header's nav and the phone's: Play's Plex pages only.)
    for (const link of screen.getAllByRole('link', { name: 'Artists' })) expect(link).toHaveAttribute('href', '/plex/artists')
    expect(screen.queryByRole('link', { name: 'Your profile' })).not.toBeInTheDocument()
    expect(screen.queryByText('Login page')).not.toBeInTheDocument()

    // A minute on, Plekstender answers: the whole of Play's back.
    down = false
    await vi.advanceTimersByTimeAsync(60_000)
    expect(await screen.findByText('Play home')).toBeInTheDocument()
    expect(screen.queryByText(/Plekstender can’t be reached/)).not.toBeInTheDocument()
    // And it's sent what was rated meanwhile.
    await waitFor(() => expect(rated).toEqual([{ rating_key: 300, rating: 8, rated_at: at }]))
    expect(localStorage.getItem('plekstender-kept-ratings')).toBeNull()
    vi.useRealTimers()
  })

  it('not in a browser: it says Plekstender can’t be reached', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => Promise.reject(new TypeError('Failed to fetch'))),
    )
    localStorage.setItem('plekstender-kept', JSON.stringify({ me, servers: [], at: Date.now() }))
    renderAt('/play')
    expect(await screen.findByRole('heading', { name: /can't be reached|offline/ })).toBeInTheDocument()
  })

  it('opens on Rate on a phone, and on Home elsewhere', async () => {
    const json = () => new Response(JSON.stringify(me), { headers: { 'content-type': 'application/json' } })
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: Request) =>
        new URL(input.url).pathname === '/api/servers' ? new Response('[]', { headers: { 'content-type': 'application/json' } }) : json(),
      ),
    )
    phone(true)
    renderAt('/')
    expect(await screen.findByText('Rate page')).toBeInTheDocument()
    cleanup()
    phone(false)
    renderAt('/')
    expect(await screen.findByText('Home page')).toBeInTheDocument()
  })

  it('one logo, however often the mode is switched', async () => {
    const json = () => new Response(JSON.stringify(me), { headers: { 'content-type': 'application/json' } })
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: Request) =>
        new URL(input.url).pathname === '/api/servers' ? new Response('[]', { headers: { 'content-type': 'application/json' } }) : json(),
      ),
    )
    phone(false)
    renderAt('/play')
    expect(await screen.findByText('Play home')).toBeInTheDocument()
    const logos = () => document.querySelectorAll('header a[aria-label="Play: home"], header a[aria-label="Plekstender home"]').length
    for (let i = 0; i < 2; i++) {
      fireEvent.click(screen.getByRole('button', { name: /Explore/ }))
      await waitFor(() => expect(screen.getByText('Home page')).toBeInTheDocument())
      expect(logos()).toBe(1)
      fireEvent.click(screen.getByRole('button', { name: /Play/ }))
      await waitFor(() => expect(screen.getByText('Play home')).toBeInTheDocument())
      expect(logos()).toBe(1)
    }
  })

  it('Play: its own nav (Library and Mixes menus), search before the way back, no bell', async () => {
    const json = () => new Response(JSON.stringify(me), { headers: { 'content-type': 'application/json' } })
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: Request) =>
        new URL(input.url).pathname === '/api/servers' ? new Response('[]', { headers: { 'content-type': 'application/json' } }) : json(),
      ),
    )
    phone(false)
    renderAt('/play')
    expect(await screen.findByText('Play home')).toBeInTheDocument()
    const nav = screen.getByRole('navigation', { name: 'Play' })
    // Library and Mixes are menus (their pages under them); a click on one goes to its first page.
    expect([...nav.querySelectorAll(':scope > a, :scope > div > a')].map((a) => a.textContent)).toEqual([
      'Home',
      'Library',
      'Mixes',
      'Settings',
    ])
    expect(
      within(screen.getByRole('menu', { name: 'Library' }))
        .getAllByRole('menuitem')
        .map((a) => a.textContent),
    ).toEqual(['Artists', 'Albums', 'Tracks'])
    expect(
      within(screen.getByRole('menu', { name: 'Mixes' }))
        .getAllByRole('menuitem')
        .map((a) => a.textContent),
    ).toEqual(['Radios', 'Playlists', 'Collections', 'Share'])
    expect(within(nav).getByRole('link', { name: 'Library' })).toHaveAttribute('href', '/library/artists')
    expect(within(nav).getByRole('link', { name: 'Home' })).toHaveClass('bg-surface-2') // (the page that's open)
    const search = screen.getByRole('combobox', { name: 'Search the library' })
    const back = screen.getByRole('button', { name: /Explore/ })
    expect(search.compareDocumentPosition(back) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(screen.queryByRole('button', { name: /^Notifications/ })).toBeNull()
  })

  it("Play: a finger's tap on a menu's name opens the menu; a second goes to its first page", async () => {
    const json = () => new Response(JSON.stringify(me), { headers: { 'content-type': 'application/json' } })
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: Request) =>
        new URL(input.url).pathname === '/api/servers' ? new Response('[]', { headers: { 'content-type': 'application/json' } }) : json(),
      ),
    )
    phone(false)
    renderAt('/play')
    expect(await screen.findByText('Play home')).toBeInTheDocument()
    const nav = screen.getByRole('navigation', { name: 'Play' })
    const library = within(nav).getByRole('link', { name: 'Library' })
    const menu = screen.getByRole('menu', { name: 'Library' }).parentElement!
    expect(menu).toHaveClass('invisible')
    // (Nothing to hover with: the tap doesn't go to Artists, it shows what's under Library.)
    fireEvent.pointerDown(library, { pointerType: 'touch' })
    fireEvent.click(library)
    expect(menu).toHaveClass('visible')
    expect(library).toHaveAttribute('aria-expanded', 'true')
    expect(screen.getByText('Play home')).toBeInTheDocument()
    // A tap elsewhere closes it.
    fireEvent.pointerDown(document.body)
    expect(menu).toHaveClass('invisible')
    // Open again, and a tap on one of its pages goes there and closes it.
    fireEvent.pointerDown(library, { pointerType: 'touch' })
    fireEvent.click(library)
    fireEvent.click(within(screen.getByRole('menu', { name: 'Library' })).getByRole('menuitem', { name: 'Albums' }))
    expect(menu).toHaveClass('invisible')
    // A mouse's click still goes straight to the first page.
    fireEvent.pointerDown(library, { pointerType: 'mouse' })
    fireEvent.click(library)
    expect(menu).toHaveClass('invisible')
    expect(library).not.toHaveAttribute('aria-expanded')
  })

  it("Play: a click on a menu's page closes it, though the pointer's still on it and the link has focus", async () => {
    const json = () => new Response(JSON.stringify(me), { headers: { 'content-type': 'application/json' } })
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: Request) =>
        new URL(input.url).pathname === '/api/servers' ? new Response('[]', { headers: { 'content-type': 'application/json' } }) : json(),
      ),
    )
    phone(false)
    renderAt('/play')
    expect(await screen.findByText('Play home')).toBeInTheDocument()
    const menu = screen.getByRole('menu', { name: 'Library' })
    const shown = menu.parentElement!
    // (Chrome focuses a clicked link, and the menu shows while it has focus or the pointer.)
    const tracks = within(menu).getByRole('menuitem', { name: 'Tracks' })
    tracks.focus()
    fireEvent.click(tracks, { detail: 1 })
    expect(shown).toHaveClass('invisible')
    expect(shown.className).not.toContain('group-hover')
    expect(screen.getByText('A Play page')).toBeInTheDocument()
    expect(tracks).not.toHaveFocus()
    // Once the pointer's gone, hovering shows it again.
    fireEvent.mouseLeave(shown.parentElement!)
    expect(shown.className).toContain('group-hover/menu:visible')
  })
})
