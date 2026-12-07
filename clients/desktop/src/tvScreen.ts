/**
 * The TV window on a TV: Play's TV window (what's playing, karaoke, sing-along) shown full
 * screen on a second display. On a Mac that's how an Apple TV gets a picture over AirPlay
 * without the server: Control Centre → Screen Mirroring → the Apple TV, used as a separate
 * display. The sound goes to the TV with the picture, so the lyrics stay in step.
 *
 * The app keeps the TV window itself (one at a time). It goes full screen on a display that
 * isn't Play's: when it opens and there is one, and when one is added while it's open (the
 * Apple TV joining). Only what can be decided without Electron is here, so it can be tested.
 */
import { onBundled } from './bundled'

/** A display, as Electron describes it (the parts used here). */
export type Display = { id: number; label: string; internal: boolean }

/** System Settings → Displays, where an AirPlay display is added (macOS 13 and later). */
export const AIRPLAY_SETTINGS = 'x-apple.systempreferences:com.apple.Displays-Settings.extension'

/** Whether `url` is Play's TV window: on your server, or the app's own Play's. */
export function isTvPage(url: string, server: string | null): boolean {
  if (!server) return false
  try {
    const u = new URL(url)
    return (u.origin === server || onBundled(url)) && u.pathname.replace(/\/+$/, '') === '/tv'
  } catch {
    return false
  }
}

/**
 * The display for the TV window: one that's just been added (`added`), unless it's Play's;
 * else the newest of the others, one that isn't built in first. Null: there's only Play's.
 */
export function tvDisplay(displays: Display[], playId: number, added?: number): Display | null {
  if (added !== undefined && added !== playId) {
    const d = displays.find((x) => x.id === added)
    if (d) return d
  }
  const others = displays.filter((d) => d.id !== playId)
  return others.filter((d) => !d.internal).at(-1) ?? others.at(-1) ?? null
}

/** A display's name for the menu: its own (an Apple TV's is the name it has at home). */
export function displayName(d: Display, displays: Display[]): string {
  return d.label.trim() || `Display ${displays.findIndex((x) => x.id === d.id) + 1}`
}

/** A line of the TV menu. */
export type TvLine =
  | { kind: 'on'; label: string; display: number; checked: boolean }
  | { kind: 'window'; label: string; checked: boolean }
  | { kind: 'airplay'; label: string }
  | { kind: 'separator' }

/**
 * The TV menu: the TV window full screen on each display other than Play's, or in a window;
 * on a Mac, the way to add an Apple TV as a display. `on`: the display it's full screen on
 * now (null: it's in a window, or closed: `open`).
 */
export function tvMenu(displays: Display[], playId: number, open: boolean, on: number | null, mac: boolean): TvLine[] {
  const lines: TvLine[] = displays
    .filter((d) => d.id !== playId)
    .map((d) => ({ kind: 'on', label: `On ${displayName(d, displays)}`, display: d.id, checked: open && on === d.id }))
  lines.push({ kind: 'window', label: 'In a window', checked: open && on === null })
  if (mac) lines.push({ kind: 'separator' }, { kind: 'airplay', label: 'Add an Apple TV as a display…' })
  return lines
}
