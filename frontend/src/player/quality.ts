import type { QueueItem } from '../api/player'

/**
 * Quality: how a track is sent, as the person chose it (one choice for Wi-Fi and wired, one for
 * mobile data), and what the file needs converting to for it, if anything. Plex converts it
 * (its own converter makes MP3, at the bitrate asked for): the player asks Plex for it.
 */

export type Quality = 'original' | '320' | '256' | '192' | '128' | '96'
/** What Plex converts a track to: MP3 at this many kbps. */
export type Target = number

export const QUALITIES: { value: Quality; label: string }[] = [
  { value: 'original', label: 'Original (as the file is)' },
  { value: '320', label: 'MP3 320 kbps' },
  { value: '256', label: 'MP3 256 kbps' },
  { value: '192', label: 'MP3 192 kbps' },
  { value: '128', label: 'MP3 128 kbps' },
  { value: '96', label: 'MP3 96 kbps' },
]

/** A public link's most (Plekstender converts those, for people without Plex): CD quality too. */
export type LinkQuality = Quality | 'cd'
export const LINK_QUALITIES: { value: LinkQuality; label: string }[] = [
  QUALITIES[0],
  { value: 'cd', label: 'CD quality (FLAC, 16-bit)' },
  ...QUALITIES.slice(1).map((q) => ({ ...q, label: q.label.replace('MP3 ', '') })),
]

const LOSSLESS = ['flac', 'alac', 'pcm', 'wav', 'aiff', 'ape', 'wavpack', 'tta']
export const isLossless = (codec: string) => LOSSLESS.includes(codec) || codec.startsWith('dsd') || codec.startsWith('pcm')

let chosen: { home: Quality; mobile: Quality } = { home: 'original', mobile: 'original' }

export function setQuality(next: { home: Quality; mobile: Quality }) {
  chosen = next
}

/** Whether the browser says it's on mobile data (only some do: Chrome on Android). */
function onMobileData(): boolean {
  const connection = (navigator as Navigator & { connection?: { type?: string } }).connection
  return connection?.type === 'cellular'
}

/** The quality in use now (mobile data's where the browser says it's on it). */
function currentQuality(): Quality {
  return onMobileData() ? chosen.mobile : chosen.home
}

/** What a track needs converting to (null: the file as it is), for a quality and whether the
 * browser plays its format: MP3 at the quality's bitrate (320 for a file the browser can't
 * play, at "Original"). */
export function targetFor(item: QueueItem, plays: boolean, quality: Quality = currentQuality()): Target | null {
  const codec = (item.codec ?? '').toLowerCase()
  if (quality === 'original') return plays ? null : 320
  const kbps = Number(quality)
  // A lossy file already within it stays as it is (give or take an encoder's rounding).
  if (!isLossless(codec) && plays && item.bitrate && item.bitrate <= kbps * 1.1) return null
  return kbps
}

/** A target in words, for the signal path. */
export function describeTarget(target: Target): string {
  return `MP3 ${target} kbps`
}
