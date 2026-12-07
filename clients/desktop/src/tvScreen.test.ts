import { describe, expect, it } from 'vitest'
import { displayName, isTvPage, tvDisplay, tvMenu, type Display } from './tvScreen'

const mac: Display = { id: 1, label: 'Built-in Retina Display', internal: true }
const tv: Display = { id: 2, label: 'Living Room', internal: false }
const monitor: Display = { id: 3, label: 'DELL U2720Q', internal: false }

describe('the TV window on a TV', () => {
  it('knows Play’s TV window', () => {
    expect(isTvPage('https://music.example.com/tv', 'https://music.example.com')).toBe(true)
    expect(isTvPage('https://music.example.com/tv/', 'https://music.example.com')).toBe(true)
    expect(isTvPage('https://music.example.com/play', 'https://music.example.com')).toBe(false)
    expect(isTvPage('https://elsewhere.example.com/tv', 'https://music.example.com')).toBe(false)
    expect(isTvPage('https://music.example.com/tv', null)).toBe(false)
    // (The app's own Play's, too.)
    expect(isTvPage('app://play/tv', 'https://music.example.com')).toBe(true)
    expect(isTvPage('app://play/play', 'https://music.example.com')).toBe(false)
    expect(isTvPage('not an address', 'https://music.example.com')).toBe(false)
  })

  it('goes to the display just added (the Apple TV joining), never Play’s', () => {
    expect(tvDisplay([mac, monitor, tv], 1, 2)).toEqual(tv)
    // (Play's own display added: the TV window goes to another, if there is one.)
    expect(tvDisplay([mac, tv], 2, 2)).toEqual(mac)
    expect(tvDisplay([mac], 1, 1)).toBeNull()
  })

  it('otherwise to the newest other display, one that isn’t built in first', () => {
    expect(tvDisplay([mac, monitor, tv], 1)).toEqual(tv)
    // (Play on the monitor, the laptop's own screen the only other.)
    expect(tvDisplay([mac, monitor], 3)).toEqual(mac)
    expect(tvDisplay([mac], 1)).toBeNull()
  })

  it('names a display by its own name, or its place', () => {
    expect(displayName(tv, [mac, tv])).toBe('Living Room')
    expect(displayName({ id: 9, label: ' ', internal: false }, [mac, { id: 9, label: ' ', internal: false }])).toBe('Display 2')
  })

  it('has a menu: each other display, a window, and on a Mac the way to add an Apple TV', () => {
    expect(tvMenu([mac, tv], 1, true, 2, true)).toEqual([
      { kind: 'on', label: 'On Living Room', display: 2, checked: true },
      { kind: 'window', label: 'In a window', checked: false },
      { kind: 'separator' },
      { kind: 'airplay', label: 'Add an Apple TV as a display…' },
    ])
    // Closed: nothing ticked. Elsewhere than a Mac: no AirPlay.
    expect(tvMenu([mac], 1, false, null, false)).toEqual([{ kind: 'window', label: 'In a window', checked: false }])
    expect(tvMenu([mac, tv], 1, true, null, false)[1]).toEqual({ kind: 'window', label: 'In a window', checked: true })
  })
})
