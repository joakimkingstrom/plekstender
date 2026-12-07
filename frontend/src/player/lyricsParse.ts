/**
 * Lyrics files (LRC, enhanced LRC, plain text) into lines timed by the line or by the word, as
 * Plex hands them over (a track's lyrics are a stream of its file). The same as the server's
 * `player/lyrics.py` `parse`, which reads the lyrics in the track's own files.
 */

export type LyricsKind = 'word' | 'synced' | 'plain' | 'none'
export type LyricWord = { time_ms: number; text: string; end_ms: number | null }
export type LyricLine = { time_ms: number | null; text: string; words: LyricWord[] }

/** Best first: timed by the word, by the line, plain, none. */
export const RANK: LyricsKind[] = ['word', 'synced', 'plain', 'none']

const TIME = /\[(\d{1,3}):(\d{1,2}(?:[.:]\d{1,3})?)\]/g
const WORD = /<(\d{1,3}):(\d{1,2}(?:[.:]\d{1,3})?)>/
const WORDS = /<(\d{1,3}):(\d{1,2}(?:[.:]\d{1,3})?)>/g
const TAG = /^\[(ar|ti|al|au|by|re|ve|length|offset|#):?.*\]$/i
const OFFSET = /^\[offset:\s*([+-]?\d+)\]$/i

const ms = (minutes: string, seconds: string) => Math.round((Number(minutes) * 60 + Number(seconds.replace(':', '.'))) * 1000)

/** LRC (or plain text) into lines: each with its time, and its words' times when the file has
 * them (enhanced LRC). Lines with several times are repeated at each; in time order. */
export function parseLyrics(text: string): { kind: LyricsKind; lines: LyricLine[] } {
  let offset = 0
  const lines: LyricLine[] = []
  const plain: string[] = []
  for (const raw of text.replace(/\r\n?/g, '\n').split('\n')) {
    const row = raw.trim()
    const off = OFFSET.exec(row)
    if (off) {
      offset = Number(off[1]) // (ms: positive makes the lyrics come sooner)
      continue
    }
    if (TAG.test(row)) continue
    const times = [...row.matchAll(TIME)].map((m) => ms(m[1], m[2]))
    let body = row.replace(TIME, '').trim()
    if (!times.length) {
      plain.push(row)
      continue
    }
    const words: LyricWord[] = []
    if (WORD.test(body)) {
      const parts = body.split(WORDS) // text, m, s, text, m, s, text…
      const lead = parts[0].trim()
      for (let i = 1; i < parts.length - 2; i += 3) {
        const word = parts[i + 2].trim()
        const at = Math.max(0, ms(parts[i], parts[i + 1]) - offset)
        if (word) words.push({ time_ms: at, text: word, end_ms: null })
        else if (words.length && words[words.length - 1].end_ms === null) words[words.length - 1].end_ms = at // (where the one before ends)
      }
      if (lead && words.length) words.unshift({ time_ms: Math.max(0, times[0] - offset), text: lead, end_ms: null })
      body = words.length ? words.map((w) => w.text).join(' ') : body.replace(WORDS, '').trim()
    }
    for (const t of times) lines.push({ time_ms: Math.max(0, t - offset), text: body, words: words.map((w) => ({ ...w })) })
  }
  if (lines.length) {
    lines.sort((a, b) => (a.time_ms ?? 0) - (b.time_ms ?? 0))
    return { kind: lines.some((l) => l.words.length) ? 'word' : 'synced', lines }
  }
  const textLines: LyricLine[] = plain.map((row) => ({ time_ms: null, text: row, words: [] }))
  while (textLines.length && !textLines[0].text) textLines.shift()
  while (textLines.length && !textLines[textLines.length - 1].text) textLines.pop()
  return { kind: textLines.length ? 'plain' : 'none', lines: textLines }
}
