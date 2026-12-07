import { expect, it } from 'vitest'
import { parseLyrics } from './lyricsParse'

// (The same cases as the server's tests/test_lyrics_parse.py: the two parsers agree.)

it('reads lyrics timed by the line', () => {
  const { kind, lines } = parseLyrics(
    '[ar: Radiohead]\n[ti: Airbag]\n[00:12.50]In the next world war\n[00:15.00]In a jackknifed juggernaut\n\n',
  )
  expect(kind).toBe('synced')
  expect(lines.map((l) => [l.time_ms, l.text])).toEqual([
    [12500, 'In the next world war'],
    [15000, 'In a jackknifed juggernaut'],
  ])
})

it('reads lyrics timed by the word', () => {
  const { kind, lines } = parseLyrics('[00:01.00]<00:01.00>Hold <00:01.40>the <00:01.70>rope\n[00:03.00]Plain line')
  expect(kind).toBe('word')
  expect(lines[0].text).toBe('Hold the rope')
  expect(lines[0].words.map((w) => [w.time_ms, w.text])).toEqual([
    [1000, 'Hold'],
    [1400, 'the'],
    [1700, 'rope'],
  ])
  expect(lines[1].words).toEqual([])
})

it('knows where words end: a time with no word after it, at a pause and at the line’s end', () => {
  const { lines } = parseLyrics('[00:01.00]<00:01.00>Hold <00:01.40>on <00:01.90> <00:03.00>tight <00:03.60>')
  expect(lines[0].words.map((w) => [w.text, w.time_ms, w.end_ms])).toEqual([
    ['Hold', 1000, null],
    ['on', 1400, 1900],
    ['tight', 3000, 3600],
  ])
  expect(lines[0].text).toBe('Hold on tight')
})

it('repeats a line sung twice, and minds an offset', () => {
  const { kind, lines } = parseLyrics('[offset:+500]\n[00:30.00][01:10.00]Chorus\n[00:20.00]Verse')
  expect(kind).toBe('synced')
  expect(lines.map((l) => [l.time_ms, l.text])).toEqual([
    [19500, 'Verse'],
    [29500, 'Chorus'],
    [69500, 'Chorus'],
  ])
})

it('reads plain text, and nothing', () => {
  const { kind, lines } = parseLyrics('\nFirst line\n\nSecond line\n')
  expect(kind).toBe('plain')
  expect(lines.map((l) => l.text)).toEqual(['First line', '', 'Second line'])
  expect(lines.every((l) => l.time_ms === null)).toBe(true)
  expect(parseLyrics('  \n ')).toEqual({ kind: 'none', lines: [] })
})
