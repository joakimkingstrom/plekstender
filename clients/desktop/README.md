# Plekstender for desktop

Play in an app of its own, for macOS, Windows and Linux. The app adds what a browser tab can't:

- **Shortcuts that work from anywhere**, even when the app isn't in front. Ctrl+Alt (⌘⌥ on a Mac) with:
  - P: play or pause
  - → and ←: next and previous
  - M: MOAR!
  - 1–5: rate the track playing

  The system's media keys work too, through Play.

- **Notifications** when a track starts (with its cover) and when the music's paused. Each can be turned off in the menu.
- **The tray** (the menu bar on a Mac), showing what's playing, with the controls and stars.
- **The TV window on a TV**: Play's TV window (what's playing, karaoke, sing-along) goes full screen by itself on a display that isn't Play's, and onto one as it's added. On a Mac that's how an Apple TV gets the picture over AirPlay, nothing from the server: Control Centre → Screen Mirroring → the Apple TV, **Use as separate display**; the sound goes with it. **Playback → TV window** in the menu chooses the display, or a window, and on a Mac opens the settings where an Apple TV is added as a display.
- **Keeps playing** when the window's closed, if you want it to. That's on by default; quit from the tray or the menu.
- **Back and forward as in a browser**: the header's arrows, ⌘[ and ⌘] (Ctrl+[ and Ctrl+] elsewhere), ⌘← and ⌘→ (Alt+← and Alt+→), a mouse's back and forward buttons, and swiping sideways on a trackpad (two fingers, or three when macOS is set to that).
- **Reload keeps the music playing**: the header's reload button or ⌘R (Ctrl+R) fetches everything again and draws the page afresh, while the player carries on. When your server has a new version, or with ⇧⌘R (Reload fully), the whole page loads again and the music carries on where it was once it has.

## Play in the app

The app carries its own copy of Play, built with it, and shows that at `app://play` while your server's API is the one the copy was built for. Play's requests to `/api` go through the app to your server, with the app's sign-in cookie for it, as if Play were on the server. A server with another API (updated before the app, or not yet) gets its own Play in the window, as before, so the two never have to be updated together. Plex is asked straight, as in the browser.

- How the app knows: the server says its API's fingerprint in `/api/health` (a short hash of its OpenAPI schema, without the release's version). The same hash goes beside the built Play as `api-version.json`, written by `npm run gen:api` in `frontend/`. The app asks the server when it opens Play, and again whenever Play's page loads (at most every 30 seconds), so a server updated meanwhile gets its own Play at the next reload.
- `src/bundled.ts` decides (which Play, which file, what's sent on to the server); `servePlay` and `forward` in `src/main.ts` serve it. Only Play's own page can send requests on: anything else's are turned away, since they'd carry your sign-in.
- When the server doesn't answer as the app opens, the connect screen says so, as before. Play's page loaded again while the server's away comes from the app's copy, and Play carries on with what it has.
- A build with no copy of Play (`npm start` without `npm run play`) always shows the server's.

## Plex without Plekstender

Play plays straight from Plex: Plekstender gives it the Plex server's addresses and a short-lived token for that server only (`/player/direct`). When Plekstender can't be reached, the app can give Play the same, if it's signed in to Plex itself (**Settings… → Plex → Sign in with Plex**):

- The sign-in is Plex's PIN, approved in your browser, as Plekstender's is. The app is a Plex client of its own (its identifier is in `plex.json`), and keeps the token encrypted by the system (`safeStorage`: the Keychain, DPAPI, a Linux keyring). Where there's nowhere safe (Linux without a keyring), it's kept until the app quits.
- Play asks with the bridge's `plexDirect(machine)` (version 4), for the Plex server Plekstender last said (Play keeps which, per server). The app finds the server's addresses on plex.tv, asks the server for a short-lived token, and gives Play those: never the account's own token. Play then plays as the same Plex player as before.
- `src/plexAccount.ts` talks to Plex; `signInToPlex` and `plexWay` in `src/main.ts` keep the sign-in and answer Play.
- With Plekstender away as the app opens, the app shows its own Play all the same, when it's signed in to Plex. Play then goes on with Plex alone: from what it kept the last time Plekstender answered (who you are, your servers), with its Plex pages only (search, artists, albums, Plex's playlists, radios and mixes, read straight from Plex). It asks Plekstender again every minute, and is whole again once it answers. See `frontend/src/away.ts`.
- Rating while Plekstender's away goes straight to Plex (`/:/rate`), and is kept too: once Plekstender answers, Play sends it what was rated meanwhile, as of when (`rated_at`), so its ratings and undo have it at once. See `frontend/src/api/keptRatings.ts`. Plays already go to Plex as they happen.
- While Plekstender answers, the app keeps a sync pack for a time it doesn't (`frontend/src/player/syncPack.ts`): the track table, your stations and the tracks each plays from, MOAR!'s memory, and the lyrics in the files of what plays and the next few tracks. Away, the DJs, your stations (on the Radios page), MOAR! and those lyrics go on from it. Signing out forgets it.
- A request Play sends on to a server that's away is given up after 20 seconds without an answer beginning, so Play isn't left waiting.

## How it fits together

- `src/main.ts`: the app (Electron's main process). It runs the window, tray, menu, shortcuts and notifications, and keeps the settings.
- `src/preload.ts`: the only code inside the window. On Play's pages (the app's or your server's) it gives Play the bridge, `window.plekstender.native`. Play's side is `frontend/src/player/native.ts`: it tells the app what's playing and does what the app asks.
- `src/tvScreen.ts`: which display the TV window goes to, and the TV window menu. The app keeps the TV window itself (`openTv` in `main.ts`): Play's `window.open('/tv')` comes to it.
- `src/navigation.ts`: back, forward and Reload in the window. Play does most of it (`frontend/src/appNavigation.ts` and `frontend/src/reload.ts`); the app tells it where the window can go, and sends it ⌘R once Play has said it handles it (the bridge's version 2).
- `src/bridge.ts`: the bridge's types and version. A new version of the app can add to the bridge; Play checks the version before it uses anything new.
- `src/connect/`: the screen that asks for your server's address. It shows on the first start, from **Change server…**, and when the server doesn't answer.
- `src/settings-screen/`: the settings window's page. `src/settingsScreen.ts` makes what it shows and checks what it asks for; `src/keys.ts` turns the keys pressed into a shortcut.

The window only loads Play: the app's, or your server's pages. Other links open in your browser, and so does Plex's sign-in, where Google, Apple and passkeys work: the app waits until Plex says yes.

## Settings

Kept in `settings.json` in the app's data folder:

| System  | Folder                                      |
| ------- | ------------------------------------------- |
| macOS   | `~/Library/Application Support/Plekstender` |
| Windows | `%APPDATA%\Plekstender`                     |
| Linux   | `~/.config/Plekstender`                     |

They're changed in the app's **Settings…** (⌘, on a Mac, Ctrl+, elsewhere, or from the tray): the server, signing in to Plex, the shortcuts, the notifications, keeping playing and updates. Each change counts at once.

- **Shortcuts:** click one, then press the keys. Escape cancels. Keys another shortcut had move to this one (the window says so), and a shortcut another app already has is marked: it won't work until one of them gives the keys up. A key needs ⌘, ⌥ or ⌃ with it (Ctrl or Alt elsewhere), so it isn't taken from every app; F1–F24 can be on their own.
- In the file, each shortcut is an [Electron accelerator](https://www.electronjs.org/docs/latest/api/accelerator), or `null` for none.

## Working on it

```sh
cd clients/desktop
npm install
npm start            # builds, then opens the app
npm test             # and npm run lint, npm run format:check, npm run typecheck
npm run play         # copies the built Play (frontend/dist: npm run build there) into play/
npm run dist         # the installers for this system, in release/ (with play/, which it copies first)
```

To try Play's changes in the app, build Play and copy it in (`npm run play`), or point the app at a server running your branch (**Change server…**). Without a copy in `play/`, or with a server whose API differs, the window shows the server's Play: a local Vite server works too, for example `http://localhost:5173`.

CI builds Play for every desktop build (`.github/workflows/desktop.yml`), so a desktop release carries the Play of the commit it's made from. Release the app again after a server release that changes the API, or the app shows the server's own Play until it is.

On a Mac with signing certificates in the keychain, `npm run dist` tries to sign with them. To build unsigned, use `CSC_IDENTITY_AUTO_DISCOVERY=false npm run dist`.

## Releases

`.github/workflows/desktop.yml` checks and builds the app on every pull request and push that changes it. On main, it releases each new version: raise `version` in `package.json` to make one.

- The releases are tagged `desktop-v<version>` and are never marked latest. The latest release is always the server's: the website reads the API's description from it.
- A change only to `clients/` doesn't run the server's CI, so it never makes a server image or a server release.

### Updates

The app looks for a new version shortly after it starts, then every six hours. It finds its newest release itself, from GitHub's list of the repository's releases. electron-updater's own GitHub lookup only reads the latest release, which is always the server's. The new version downloads in the background and is installed when the app quits. The tray and the menu offer **Restart to update** once it's ready.

- **Update by itself** in the settings turns the looking off; **Check for updates…** (in the menu, and in the settings) looks now.
- A copy that can't update itself shows **Download Plekstender …** instead, linking to the release's page. That's an unsigned Mac app (macOS only installs signed updates), or a run from source.
- Each release carries what the app updates from: `latest.yml` (Windows), `latest-mac.yml`, `latest-linux.yml` and `latest-linux-arm64.yml`, and the blockmaps that let it fetch only what changed.

### Signing

Without these repository secrets the builds are unsigned, and macOS and Windows warn the first time they're opened. With them, CI signs the builds from main, and notarises the Mac one.

| Secret                                                     | What                                                                                  |
| ---------------------------------------------------------- | ------------------------------------------------------------------------------------- |
| `MAC_CERTIFICATE`                                          | A **Developer ID Application** certificate and its key, exported as .p12, then base64 |
| `MAC_CERTIFICATE_PASSWORD`                                 | The .p12's password                                                                   |
| `APPLE_ID`, `APPLE_APP_SPECIFIC_PASSWORD`, `APPLE_TEAM_ID` | For notarising                                                                        |
| `WINDOWS_CERTIFICATE`, `WINDOWS_CERTIFICATE_PASSWORD`      | A code-signing certificate (.pfx as base64) and its password                          |

An **Apple Distribution** certificate (for the App Store) won't do: apps outside the store need **Developer ID Application**.
