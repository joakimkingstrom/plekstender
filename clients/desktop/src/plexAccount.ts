/**
 * The app's own way to Plex, for when Plekstender can't give Play one: the app signs in to
 * Plex itself (a PIN, approved in your browser, as Plekstender's sign-in is), keeps the token
 * (encrypted by the system: main.ts), and from it finds your Plex server's addresses on
 * plex.tv and asks the server for a short-lived token for itself only. Play gets those, never
 * the account's own token: what Plekstender gives it, made by the app instead.
 *
 * Only what can be decided without Electron is here (`get` is fetch: the app passes its own,
 * the tests a fake).
 */

export const PLEX_TV = 'https://plex.tv'
export const PLEX_CLIENTS = 'https://clients.plex.tv'
export const PLEX_APP = 'https://app.plex.tv'
const PRODUCT = 'Plekstender'

export type Get = (url: string, init?: RequestInit) => Promise<Response>

/** Who's asking: the app, as a Plex client of its own (`client`: its identifier, kept). */
export type Me = { client: string; version: string }

export function plexHeaders(me: Me, token?: string): Record<string, string> {
  const headers: Record<string, string> = {
    Accept: 'application/json',
    'X-Plex-Product': PRODUCT,
    'X-Plex-Version': me.version,
    'X-Plex-Client-Identifier': me.client,
    'X-Plex-Device-Name': `${PRODUCT} for desktop`,
    'X-Plex-Platform': 'Desktop',
  }
  if (token) headers['X-Plex-Token'] = token
  return headers
}

async function json(response: Response): Promise<unknown> {
  if (response.status === 401) throw new PlexSignedOut()
  if (!response.ok) throw new Error(`Plex said ${response.status}`)
  return response.json()
}

/** Plex no longer takes the token (signed out elsewhere, say). */
export class PlexSignedOut extends Error {
  constructor() {
    super('Plex no longer takes this sign-in.')
  }
}

export type Pin = { id: number; code: string }

/** A new PIN to sign in with. */
export async function startPin(get: Get, me: Me): Promise<Pin> {
  const body = (await json(await get(`${PLEX_TV}/api/v2/pins?strong=true`, { method: 'POST', headers: plexHeaders(me) }))) as {
    id?: unknown
    code?: unknown
  }
  if (typeof body.id !== 'number' || typeof body.code !== 'string') throw new Error('Plex didn’t give a PIN.')
  return { id: body.id, code: body.code }
}

/** Where the PIN is approved: Plex's sign-in, in your browser. */
export function signInUrl(me: Me, pin: Pin): string {
  const params = new URLSearchParams({ clientID: me.client, code: pin.code, 'context[device][product]': PRODUCT })
  return `${PLEX_APP}/auth#?${params}`
}

/** The PIN's token once it's approved; null while it isn't yet; 'expired' when it's gone. */
export async function checkPin(get: Get, me: Me, pin: Pin): Promise<string | null | 'expired'> {
  const response = await get(`${PLEX_TV}/api/v2/pins/${pin.id}`, { headers: plexHeaders(me) })
  if (response.status === 404) return 'expired'
  const body = (await json(response)) as { authToken?: unknown; expiresIn?: unknown }
  if (typeof body.authToken === 'string' && body.authToken) return body.authToken
  return typeof body.expiresIn === 'number' && body.expiresIn <= 0 ? 'expired' : null
}

/** The Plex account's name, as Plex shows it. */
export async function accountName(get: Get, me: Me, token: string): Promise<string> {
  const body = (await json(await get(`${PLEX_TV}/api/v2/user`, { headers: plexHeaders(me, token) }))) as {
    title?: unknown
    username?: unknown
    email?: unknown
  }
  for (const name of [body.title, body.username, body.email]) if (typeof name === 'string' && name) return name
  return 'your Plex account'
}

export type Connection = { uri: string; local: boolean }
/** A Plex server the account can use: its addresses (its own network's first, no relay: too
 * slow for music), and the account's token for it. */
export type PlexServer = { machine: string; name: string; token: string; connections: Connection[] }

/** The account's Plex servers, from plex.tv. */
export async function plexServers(get: Get, me: Me, token: string): Promise<PlexServer[]> {
  const url = `${PLEX_CLIENTS}/api/v2/resources?includeHttps=1&includeRelay=1&includeIPv6=1`
  const body = await json(await get(url, { headers: plexHeaders(me, token) }))
  if (!Array.isArray(body)) throw new Error('plex.tv’s list of servers wasn’t one.')
  const servers: PlexServer[] = []
  for (const r of body as Record<string, unknown>[]) {
    if (
      !String(r.provides ?? '')
        .split(',')
        .includes('server')
    )
      continue
    if (typeof r.clientIdentifier !== 'string' || typeof r.accessToken !== 'string') continue
    const connections = (Array.isArray(r.connections) ? (r.connections as Record<string, unknown>[]) : [])
      .filter((c) => typeof c.uri === 'string' && !c.relay)
      .map((c) => ({ uri: String(c.uri).replace(/\/+$/, ''), local: Boolean(c.local) }))
      .sort((a, b) => Number(b.local) - Number(a.local))
    servers.push({ machine: r.clientIdentifier, name: typeof r.name === 'string' ? r.name : 'Plex', token: r.accessToken, connections })
  }
  return servers
}

/** A short-lived token for this server only (Plex's "transient" token, as it hands a
 * Chromecast), asked of the server at its addresses (all at once; the first in order that
 * gives one). Null: none answered. */
export async function shortLivedToken(get: Get, me: Me, server: PlexServer, timeoutMs = 4000): Promise<string | null> {
  const ask = async (uri: string): Promise<string | null> => {
    try {
      const response = await get(`${uri}/security/token?type=delegation&scope=all`, {
        headers: plexHeaders(me, server.token),
        signal: AbortSignal.timeout(timeoutMs),
      })
      if (!response.ok) return null
      const token = ((await response.json()) as { MediaContainer?: { token?: unknown } }).MediaContainer?.token
      return typeof token === 'string' && token ? token : null
    } catch {
      return null
    }
  }
  const tries = server.connections.map((c) => ask(c.uri))
  for (const t of tries) {
    const token = await t
    if (token) return token
  }
  return null
}
