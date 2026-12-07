import { expect, it } from 'vitest'
import type { QueueItem } from '../api/player'
import { targetFor } from './quality'

const item = (over: Partial<QueueItem>) => ({ item_id: 1, rating_key: 1, title: 'A track', ...over }) as QueueItem
const cdFlac = item({ codec: 'flac', bit_depth: 16, sampling_rate: 44100, bitrate: 900 })
const hires = item({ codec: 'flac', bit_depth: 24, sampling_rate: 96000, bitrate: 3000 })
const hires88 = item({ codec: 'flac', bit_depth: 24, sampling_rate: 88200, bitrate: 2800 })
const mp3 = item({ codec: 'mp3', sampling_rate: 44100, bitrate: 320 })
const dsd = item({ codec: 'dsd_lsbf_planar', sampling_rate: 2822400 })

it('leaves a file as it is when it already fits', () => {
  expect(targetFor(cdFlac, true, 'original')).toBeNull()
  expect(targetFor(hires, true, 'original')).toBeNull()
  expect(targetFor(mp3, true, '320')).toBeNull()
})

it('has Plex convert what is above the quality chosen, to MP3', () => {
  expect(targetFor(hires, true, '320')).toBe(320)
  expect(targetFor(hires88, true, '192')).toBe(192)
  expect(targetFor(cdFlac, true, '256')).toBe(256)
  expect(targetFor(mp3, true, '128')).toBe(128)
})

it('has Plex convert what the browser can’t play: MP3 at 320, or the quality chosen', () => {
  expect(targetFor(item({ codec: 'alac', bit_depth: 16, sampling_rate: 44100 }), false, 'original')).toBe(320)
  expect(targetFor(dsd, false, 'original')).toBe(320)
  expect(targetFor(item({ codec: 'wmav2', bitrate: 192 }), false, '192')).toBe(192)
})
