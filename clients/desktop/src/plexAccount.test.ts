import { describe, expect, it } from 'vitest'
import {
  accountName,
  checkPin,
  plexHeaders,
  plexServers,
  PlexSignedOut,
  shortLivedToken,
  signInUrl,
  startPin,
  type Get,
  type PlexServer,
} from './plexAccount'

const me = { client: 'app-1234', version: '0.2.0' }
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status })

const sentHeaders = (asked: { init?: RequestInit }) => (asked.init?.headers ?? {}) as Record<string, string>

/** A fake fetch answering by address, and keeping what was asked. */
function fake(answers: Record<string, () => Response | Promise<Response>>) {
  const asked: { url: string; init?: RequestInit }[] = []
  const get: Get = async (url, init) => {
    asked.push({ url, init })
    const found = Object.entries(answers).find(([start]) => url.startsWith(start))
    if (!found) throw new TypeError('Failed to fetch')
    return found[1]()
  }
  return { get, asked }
}

describe('signing in to Plex', () => {
  it('asks for a PIN as the app, and sends you to Plex’s sign-in with it', async () => {
    const { get, asked } = fake({ 'https://plex.tv/api/v2/pins': () => json({ id: 7, code: 'abcd' }) })
    const pin = await startPin(get, me)
    expect(pin).toEqual({ id: 7, code: 'abcd' })
    expect(asked[0].init?.method).toBe('POST')
    expect(asked[0].url).toBe('https://plex.tv/api/v2/pins?strong=true')
    expect(sentHeaders(asked[0])['X-Plex-Client-Identifier']).toBe('app-1234')
    const url = signInUrl(me, pin)
    expect(url.startsWith('https://app.plex.tv/auth#?')).toBe(true)
    expect(new URLSearchParams(url.split('#?')[1]).get('code')).toBe('abcd')
    expect(new URLSearchParams(url.split('#?')[1]).get('clientID')).toBe('app-1234')
  })

  it('waits for the PIN’s token, and knows when it’s gone', async () => {
    const pin = { id: 7, code: 'abcd' }
    expect(
      await checkPin(fake({ 'https://plex.tv/api/v2/pins/7': () => json({ authToken: null, expiresIn: 900 }) }).get, me, pin),
    ).toBeNull()
    expect(await checkPin(fake({ 'https://plex.tv/api/v2/pins/7': () => json({ authToken: 'tok' }) }).get, me, pin)).toBe('tok')
    expect(await checkPin(fake({ 'https://plex.tv/api/v2/pins/7': () => json({}, 404) }).get, me, pin)).toBe('expired')
    expect(await checkPin(fake({ 'https://plex.tv/api/v2/pins/7': () => json({ authToken: null, expiresIn: 0 }) }).get, me, pin)).toBe(
      'expired',
    )
  })

  it('names the account as Plex does', async () => {
    const { get, asked } = fake({ 'https://plex.tv/api/v2/user': () => json({ title: 'Joakim', username: 'jk' }) })
    expect(await accountName(get, me, 'tok')).toBe('Joakim')
    expect(sentHeaders(asked[0])['X-Plex-Token']).toBe('tok')
    await expect(accountName(fake({ 'https://plex.tv/api/v2/user': () => json({}, 401) }).get, me, 'old')).rejects.toBeInstanceOf(
      PlexSignedOut,
    )
  })

  it('sends the token only when there is one', () => {
    expect(plexHeaders(me)['X-Plex-Token']).toBeUndefined()
    expect(plexHeaders(me, 't')['X-Plex-Token']).toBe('t')
  })
})

describe('the way to a Plex server', () => {
  const resources = [
    {
      name: 'Shelf',
      provides: 'server',
      clientIdentifier: 'machine-a',
      accessToken: 'server-token',
      connections: [
        { uri: 'https://1-2-3-4.abc.plex.direct:32400/', local: false, relay: false },
        { uri: 'https://relay.plex.direct:8443', local: false, relay: true },
        { uri: 'https://10-0-0-2.abc.plex.direct:32400', local: true, relay: false },
      ],
    },
    { name: 'Phone', provides: 'client,player', clientIdentifier: 'phone', accessToken: 'x', connections: [] },
    { name: 'No token', provides: 'server', clientIdentifier: 'machine-b', connections: [] },
  ]

  it('lists the servers with their addresses: their own network’s first, never the relay', async () => {
    const { get, asked } = fake({ 'https://clients.plex.tv/api/v2/resources': () => json(resources) })
    expect(await plexServers(get, me, 'tok')).toEqual([
      {
        machine: 'machine-a',
        name: 'Shelf',
        token: 'server-token',
        connections: [
          { uri: 'https://10-0-0-2.abc.plex.direct:32400', local: true },
          { uri: 'https://1-2-3-4.abc.plex.direct:32400', local: false },
        ],
      },
    ])
    expect(asked[0].url).toContain('includeHttps=1')
  })

  const server: PlexServer = {
    machine: 'machine-a',
    name: 'Shelf',
    token: 'server-token',
    connections: [
      { uri: 'https://local.plex.direct:32400', local: true },
      { uri: 'https://remote.plex.direct:32400', local: false },
    ],
  }

  it('asks the server for a short-lived token, at the first address in order that gives one', async () => {
    const { get, asked } = fake({
      'https://local.plex.direct:32400/security/token': () => json({ MediaContainer: { token: 'transient-local' } }),
      'https://remote.plex.direct:32400/security/token': () => json({ MediaContainer: { token: 'transient-remote' } }),
    })
    expect(await shortLivedToken(get, me, server)).toBe('transient-local')
    expect(asked.map((a) => a.url)).toEqual([
      'https://local.plex.direct:32400/security/token?type=delegation&scope=all',
      'https://remote.plex.direct:32400/security/token?type=delegation&scope=all',
    ])
    expect(sentHeaders(asked[0])['X-Plex-Token']).toBe('server-token')
  })

  it('uses another address when the first doesn’t answer, and gives up when none does', async () => {
    const remoteOnly = fake({
      'https://remote.plex.direct:32400/security/token': () => json({ MediaContainer: { token: 'transient-remote' } }),
    })
    expect(await shortLivedToken(remoteOnly.get, me, server)).toBe('transient-remote')
    expect(await shortLivedToken(fake({}).get, me, server)).toBeNull()
    const refused = fake({ 'https://': () => json({}, 401) })
    expect(await shortLivedToken(refused.get, me, server)).toBeNull()
  })
})
