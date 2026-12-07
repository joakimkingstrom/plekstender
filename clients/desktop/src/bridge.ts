/**
 * The bridge between the desktop app and Play, as your server serves it: what Play can tell the
 * app (`window.plekstender.native`), and what the app asks Play to do. Play looks for it and,
 * in a plain browser, where there's none, does what it always has.
 *
 * Versioned: a change that an older Play wouldn't understand gets a new version, and Play
 * checks `version` before using what's new. (Only types here: the preload can't load more.)
 */

export const BRIDGE_VERSION = 4
// 1: what's playing, and the commands.
// 2: going back and forward (`onHistory`, `twoFingerSwipe`), and Reload done by Play (`handles`,
//    the `reload` command).
// 3: the TV window is the app's: it goes full screen by itself on a display that isn't Play's
//    (an Apple TV over AirPlay, as a separate display). Nothing new to call: Play's help says so.
// 4: the way to Plex from the app (`plexDirect`), for when Plekstender can't give Play one.

/** What the app asks Play to do: from a shortcut, the tray or the menu. */
export type Command =
  | { kind: 'play-pause' }
  | { kind: 'next' }
  | { kind: 'previous' }
  | { kind: 'moar' }
  /** Rate the track playing: 1 to 5 stars (Plex's 2 to 10). */
  | { kind: 'rate'; stars: 1 | 2 | 3 | 4 | 5 }
  /** (2) Reload (the menu's, ⌘R), sent only once Play has said it `handles` it: Play reloads
   * keeping the music going. `fully`: the whole page (⇧⌘R), carrying on where it was. */
  | { kind: 'reload'; fully: boolean }

/** (2) Whether the window can go back and forward. */
export type History = { back: boolean; forward: boolean }

/** What's playing, as Play tells the app (null: nothing). */
export type NowPlaying = {
  /** The same for as long as the same track plays (its queue item). */
  key: string
  title: string
  artist: string | null
  album: string | null
  /** The cover's address on the server (absolute), for the notification. */
  cover: string | null
  playing: boolean
  /** Plex's 0 to 10 (half stars), or null. */
  rating: number | null
}

/** (4) The way to a Plex server, as the app finds it (plexAccount.ts): the server's addresses
 * (its own network's first) and a short-lived token for it only; `client`: the app's Plex
 * identifier. As Plekstender's `/player/direct` gives it. */
export type PlexDirect = { connections: { uri: string; local: boolean }[]; token: string; client: string }

export type NativeBridge = {
  version: number
  platform: 'darwin' | 'win32' | 'linux'
  /** The app's own version (0.1.0). */
  app: string
  /** What's playing changed: the tray, the window's title and the notifications follow it. */
  nowPlaying(now: NowPlaying | null): void
  /** Commands from the app; returns a function that stops listening. */
  onCommand(listener: (command: Command) => void): () => void
  /** (2) Whether the window can go back and forward: now, and whenever it changes. Returns a
   * function that stops listening. */
  onHistory(listener: (history: History) => void): () => void
  /** (2) What Play does itself when asked: the app then sends it those commands instead of
   * doing them (until the page is loaded again). */
  handles(what: 'reload'[]): void
  /** (2) Whether a two-finger sideways swipe goes back and forward: macOS's "Swipe between
   * pages" setting (on as it comes), and on elsewhere. */
  twoFingerSwipe: boolean
  /** (4) The way to the Plex server `machine` (its machine identifier), when the app's signed
   * in to Plex and the account has that server; else null. */
  plexDirect(machine: string): Promise<PlexDirect | null>
}

/** The channels between the preload and the app's main process. */
export const CHANNEL = {
  nowPlaying: 'plekstender:now-playing',
  command: 'plekstender:command',
  connect: 'plekstender:connect',
  connectInfo: 'plekstender:connect-info',
  settingsView: 'plekstender:settings-view',
  settingsChange: 'plekstender:settings-change',
  settingsChanged: 'plekstender:settings-changed',
  history: 'plekstender:history',
  historyNow: 'plekstender:history-now',
  handles: 'plekstender:handles',
  plexDirect: 'plekstender:plex-direct',
} as const
