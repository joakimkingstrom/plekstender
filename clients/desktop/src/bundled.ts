/**
 * Play in the app: the app carries its own copy of Play (the web app, built with the app, in
 * its resources as play/), and shows it at app://play while your server's API is the one that
 * copy was built for: their fingerprints (`api-version.json` beside it, and the server's
 * `/api/health`) are the same. Play's requests to /api go through the app to your server, with
 * the app's cookies for it (its sign-in), as though Play were on the server. A server with
 * another API (newer or older) gets its own Play, as before.
 *
 * The parts that decide, here; main.ts does the serving.
 */
import { existsSync, readFileSync, statSync } from 'node:fs'
import { extname, join, normalize, sep } from 'node:path'

export const SCHEME = 'app'
const HOST = 'play'
/** Where the app's Play is. */
export const BUNDLED = `${SCHEME}://${HOST}`

/** Whether `url` is the app's Play. (Node's URL has no origin for a scheme of its own.) */
export function onBundled(url: string): boolean {
  try {
    const u = new URL(url)
    return u.protocol === `${SCHEME}:` && u.host === HOST
  } catch {
    return false
  }
}

/** The app's copy of Play: where it is, and the fingerprint of the API it was built for. */
export type Bundle = { dir: string; api: string }

/** The copy in `dir`, or null when there's none (a build of the app without it). */
export function readBundle(dir: string): Bundle | null {
  try {
    if (!existsSync(join(dir, 'index.html'))) return null
    const api: unknown = (JSON.parse(readFileSync(join(dir, 'api-version.json'), 'utf8')) as { api?: unknown }).api
    return typeof api === 'string' && api ? { dir, api } : null
  } catch {
    return null
  }
}

/** Which Play to show: the app's while the server's API is the one it was built for, else the
 * server's own. (`server`: the server's fingerprint; undefined from a server from before them.) */
export function whichPlay(bundle: Bundle | null, server: string | null | undefined): 'app' | 'server' {
  return bundle && server === bundle.api ? 'app' : 'server'
}

/** What goes to your server: /api. */
export function isApi(pathname: string): boolean {
  return pathname === '/api' || pathname.startsWith('/api/')
}

/** A request to /api from anything but the app's Play is turned away: it would go with your
 * sign-in. (Play's own carry no Origin, or the app's.) So is a preflight: Play needs none. */
export function refused(method: string, origin: string | null): boolean {
  return method.toUpperCase() === 'OPTIONS' || (origin !== null && origin !== BUNDLED)
}

/** The headers sent on to your server: Play's, with the server's own address as the origin (as
 * when Play's on the server). Cookies are the app's for the server, added as it's sent. */
export function forwardHeaders(from: Headers, server: string): Headers {
  const headers = new Headers(from)
  for (const name of ['host', 'cookie', 'origin', 'referer', 'content-length', 'connection']) headers.delete(name)
  headers.set('origin', server)
  return headers
}

/** The headers Play gets back: the server's, less its cookies (the app keeps them) and how it
 * was packed (it's unpacked by the time it's handed on). */
export function returnedHeaders(from: Headers): Headers {
  const headers = new Headers(from)
  for (const name of ['set-cookie', 'content-encoding', 'content-length', 'transfer-encoding', 'connection', 'keep-alive'])
    headers.delete(name)
  return headers
}

/** Answers that can't have a body. */
export const NO_BODY = new Set([101, 103, 204, 205, 304])

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json',
  '.webmanifest': 'application/manifest+json',
  '.map': 'application/json',
  '.txt': 'text/plain; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.wasm': 'application/wasm',
  '.mp3': 'audio/mpeg',
}

/** A file of the app's Play. `page`: Play's page (its routes are all the one page). */
export type BundledFile = { file: string; type: string; page: boolean }

const isFile = (path: string) => {
  try {
    return statSync(path).isFile()
  } catch {
    return false
  }
}

/** The file for `pathname` in the copy in `dir`: the file, when there's one, else Play's page
 * (as the server does), but nothing for a missing script or style (null). Nothing outside
 * `dir`, either. */
export function bundledFile(dir: string, pathname: string, exists: (path: string) => boolean = isFile): BundledFile | null {
  let path: string
  try {
    path = decodeURIComponent(pathname)
  } catch {
    return null
  }
  const relative = normalize(path).replace(/^[/\\]+/, '')
  const file = join(dir, relative)
  if (file !== dir && !file.startsWith(dir.endsWith(sep) ? dir : dir + sep)) return null
  const page = join(dir, 'index.html')
  if (relative && relative !== '.' && file !== page && exists(file))
    return { file, type: TYPES[extname(file).toLowerCase()] ?? 'application/octet-stream', page: false }
  if (relative.startsWith(`assets${sep}`) || relative.startsWith('assets/')) return null
  return { file: page, type: TYPES['.html'], page: true }
}
