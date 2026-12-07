import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { BUNDLED, bundledFile, forwardHeaders, isApi, onBundled, readBundle, refused, returnedHeaders, whichPlay } from './bundled'

describe('the app’s Play', () => {
  it('is at app://play', () => {
    expect(onBundled('app://play/play/radios')).toBe(true)
    expect(onBundled(`${BUNDLED}/tv`)).toBe(true)
    expect(onBundled('app://elsewhere/play')).toBe(false)
    expect(onBundled('https://play/')).toBe(false)
    expect(onBundled('not an address')).toBe(false)
  })

  it('is found beside the app with the fingerprint of the API it was built for', () => {
    const dir = mkdtempSync(join(tmpdir(), 'play-'))
    expect(readBundle(dir)).toBeNull()
    writeFileSync(join(dir, 'index.html'), '<!doctype html>')
    expect(readBundle(dir)).toBeNull() // (no fingerprint: not used)
    writeFileSync(join(dir, 'api-version.json'), '{"api": "adc4977a84d0f23f"}\n')
    expect(readBundle(dir)).toEqual({ dir, api: 'adc4977a84d0f23f' })
    expect(readBundle(join(dir, 'nothing'))).toBeNull()
  })

  it('is shown only with a server whose API it was built for', () => {
    const bundle = { dir: '/app/play', api: 'adc4977a84d0f23f' }
    expect(whichPlay(bundle, 'adc4977a84d0f23f')).toBe('app')
    expect(whichPlay(bundle, '0123456789abcdef')).toBe('server') // (newer or older)
    expect(whichPlay(bundle, undefined)).toBe('server') // (from before fingerprints)
    expect(whichPlay(null, 'adc4977a84d0f23f')).toBe('server') // (an app built without it)
  })
})

describe('Play’s files', () => {
  const dir = mkdtempSync(join(tmpdir(), 'play-'))
  mkdirSync(join(dir, 'assets'))
  for (const f of ['index.html', 'sw.js', 'manifest.webmanifest', 'assets/index-abc.js', 'assets/index-abc.css'])
    writeFileSync(join(dir, f), '')

  it('are its files, and its page for everything else, as the server does', () => {
    expect(bundledFile(dir, '/assets/index-abc.js')).toEqual({
      file: join(dir, 'assets', 'index-abc.js'),
      type: 'text/javascript; charset=utf-8',
      page: false,
    })
    expect(bundledFile(dir, '/assets/index-abc.css')?.type).toBe('text/css; charset=utf-8')
    expect(bundledFile(dir, '/manifest.webmanifest')?.type).toBe('application/manifest+json')
    for (const route of ['/', '/play', '/play/radios/12', '/library/artists/77?tab=albums', '/index.html'])
      expect(bundledFile(dir, route.split('?')[0])).toEqual({ file: join(dir, 'index.html'), type: 'text/html; charset=utf-8', page: true })
  })

  it('never a page for a missing script, and nothing outside its folder', () => {
    expect(bundledFile(dir, '/assets/index-old.js')).toBeNull()
    expect(bundledFile(dir, '/%E0%A4%A')).toBeNull()
    // (Climbing out lands back inside: Play's page.)
    expect(bundledFile(dir, '/../../etc/passwd')?.page).toBe(true)
    expect(bundledFile(dir, '/assets/%2E%2E/%2E%2E/secrets.txt')?.file).toBe(join(dir, 'index.html'))
  })
})

describe('what goes to your server', () => {
  it('is /api', () => {
    expect(isApi('/api/health')).toBe(true)
    expect(isApi('/api')).toBe(true)
    expect(isApi('/apis')).toBe(false)
    expect(isApi('/play')).toBe(false)
  })

  it('only from the app’s Play', () => {
    expect(refused('GET', null)).toBe(false)
    expect(refused('POST', BUNDLED)).toBe(false)
    expect(refused('POST', 'https://evil.example')).toBe(true)
    expect(refused('OPTIONS', null)).toBe(true)
  })

  it('as from the server’s own page, with the app’s cookies rather than any of Play’s', () => {
    const sent = forwardHeaders(
      new Headers({ 'x-plekstender': '1', 'content-type': 'application/json', origin: BUNDLED, cookie: 'x=1', 'if-none-match': '"v1"' }),
      'https://music.example.com',
    )
    expect(Object.fromEntries(sent)).toEqual({
      'x-plekstender': '1',
      'content-type': 'application/json',
      origin: 'https://music.example.com',
      'if-none-match': '"v1"',
    })
  })

  it('and comes back unpacked, without the server’s cookies', () => {
    const back = returnedHeaders(
      new Headers({
        'content-type': 'application/json',
        'content-encoding': 'gzip',
        'content-length': '10',
        'set-cookie': 's=1',
        etag: '"v2"',
      }),
    )
    expect(Object.fromEntries(back)).toEqual({ 'content-type': 'application/json', etag: '"v2"' })
  })
})
