/**
 * Plekstender for desktop: a window showing Play, plus what a browser can't do: shortcuts that
 * work when the app isn't in front, notifications, the tray, and music that keeps playing when
 * the window's closed. Play is the app's own copy while your server's API is the one it was
 * built for (bundled.ts), with the server's API reached through the app; otherwise the server's
 * own Play.
 */
import {
  app,
  BrowserWindow,
  dialog,
  globalShortcut,
  ipcMain,
  Menu,
  nativeImage,
  net,
  Notification,
  protocol,
  safeStorage,
  screen,
  session,
  shell,
  systemPreferences,
  Tray,
  type IpcMainEvent,
  type IpcMainInvokeEvent,
  type MenuItemConstructorOptions,
} from 'electron'
import { autoUpdater } from 'electron-updater'
import { randomUUID } from 'node:crypto'
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { CHANNEL, type Command, type History, type NowPlaying, type PlexDirect } from './bridge'
import {
  BUNDLED,
  bundledFile,
  forwardHeaders,
  isApi,
  NO_BODY,
  onBundled,
  readBundle,
  refused,
  returnedHeaders,
  SCHEME,
  whichPlay,
  type Bundle,
} from './bundled'
import { NO_NOTICES, nowPlayingFrom, noticeStep, titleFor, type Notice } from './notices'
import {
  accountName,
  checkPin,
  plexServers,
  PlexSignedOut,
  shortLivedToken,
  signInUrl,
  startPin,
  type Get,
  type PlexServer,
} from './plexAccount'
import { checkServer, isPlexSignIn, onServer, opensOutside, serverAddress } from './server'
import { recordKey } from './keys'
import { handledFrom, reloadAction, shouldClearHistory, swipeTo, twoFingerSwipe } from './navigation'
import { DEFAULTS, loadSettings, onScreen, saveSettings, type Settings } from './settings'
import { settingsChange, settingsView, type SettingsChange } from './settingsScreen'
import { ACTION_NAMES, assign, commandFor, toRegister, type Action } from './shortcuts'
import { starsLabel, trayMenu, type Line } from './trayMenu'
import { AIRPLAY_SETTINGS, isTvPage, tvDisplay, tvMenu, type Display as TvDisplay, type TvLine } from './tvScreen'
import { EVERY, feedFor, newerRelease, RELEASES_API, updateLabel, type Release, type UpdateState } from './updates'

const MAC = process.platform === 'darwin'
const ICON = join(__dirname, '..', 'build', 'icon.png')
const TRAY_ICON = join(__dirname, '..', 'build', 'tray.png')
const CONNECT = join(__dirname, 'connect', 'index.html')
const SETTINGS_SCREEN = join(__dirname, 'settings-screen', 'index.html')
const settingsFile = () => join(app.getPath('userData'), 'settings.json')
/** The app's own copy of Play: in its resources once packed; beside dist/ (npm run play) when
 * run from its folder. */
const PLAY_DIR = () => (app.isPackaged ? join(process.resourcesPath, 'play') : join(__dirname, '..', 'play'))
/** How long the server's answer on which Play to show is kept (Play's page asks again after). */
const CHOICE_MS = 30_000
/** How long a request sent on to the server waits for it to begin answering. */
const FORWARD_WAIT_MS = 20_000
/** The app's own Plex sign-in (plexAccount.ts): its Plex identifier, and the token, encrypted. */
const plexFile = () => join(app.getPath('userData'), 'plex.json')
/** How long plex.tv's list of servers is used, and a way to a Plex server given to Play (its
 * short-lived token lasts two days). */
const PLEX_SERVERS_MS = 10 * 60_000
const PLEX_WAY_MS = 60 * 60_000
/** How long Plex's sign-in is waited for. */
const PLEX_PIN_MS = 10 * 60_000

let settings: Settings
let win: BrowserWindow | null = null
let settingsWin: BrowserWindow | null = null
/** The shortcut listening for its keys in the settings window (its keys go to it, not to the
 * shortcuts, until it has them). */
let recording: Action | null = null
/** The settings window's word about the last change. */
let note: string | null = null
/** The shortcuts that couldn't be registered: another app has their keys. */
let failed: string[] = []
let tray: Tray | null = null
let now: NowPlaying | null = null
let notices = NO_NOTICES
/** Why the connect screen is showing (null: a first start, or asked for from the menu). */
let problem: string | null = null
let quitting = false
let update: UpdateState = { kind: 'idle' }
/** What the page in the window said it does itself (Play: Reload), until it's loaded again. */
let handled = new Set<'reload'>()
/** The release being updated to. */
let release: Release | null = null
/** Play's TV window, kept by the app (tvScreen.ts), and the display it's full screen on (null:
 * in a window). */
let tvWin: BrowserWindow | null = null
let tvOn: number | null = null
/** The app's own Play (null: built without it). */
let bundle: Bundle | null = null
/** The app's own Plex sign-in: its identifier as a Plex client (kept for good), the token
 * (null: not signed in) and the account's name. */
let plex: { client: string; token: string | null; name: string | null } = { client: '', token: null, name: null }
/** Waiting for Plex to say yes (cancelled: given up from the settings window). */
let plexSigningIn: { cancelled: boolean } | null = null
/** The settings window's word about the Plex sign-in. */
let plexNote: string | null = null
let plexServersKept: { at: number; token: string; servers: PlexServer[] } | null = null
const plexWays = new Map<string, { at: number; way: PlexDirect }>()
/** Which Play the server's last answer said to show ('unreachable': it didn't answer). */
let chosen: { server: string; which: 'app' | 'server' | 'unreachable'; at: number } | null = null

// The app's own Play is at app://play: a secure origin of its own, with fetch and streams.
protocol.registerSchemesAsPrivileged([
  { scheme: SCHEME, privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true, stream: true, codeCache: true } },
])

// One app at a time: starting it again brings the window back (also the way back to it where
// the system has no tray to click).
if (!app.requestSingleInstanceLock()) app.quit()
app.on('second-instance', show)

app.setName('Plekstender')
// (The server can tell the app from a browser, should it need to.)
app.userAgentFallback = `${app.userAgentFallback} PlekstenderDesktop/${app.getVersion()}`

void app.whenReady().then(() => {
  settings = loadSettings(settingsFile())
  plex = loadPlex()
  bundle = readBundle(PLAY_DIR())
  protocol.handle(SCHEME, servePlay)
  guardPermissions()
  createWindow()
  createTray()
  watchDisplays()
  setAppMenu()
  registerShortcuts()
  void open()
  startUpdates()
})

app.on('activate', show)
app.on('before-quit', () => {
  quitting = true
  rememberBounds()
})
app.on('will-quit', () => globalShortcut.unregisterAll())
app.on('window-all-closed', () => {
  if (!MAC) app.quit()
})

// --- the window ----------------------------------------------------------------------------

function createWindow() {
  const bounds = onScreen(
    settings.bounds,
    screen.getAllDisplays().map((d) => d.workArea),
  )
  win = new BrowserWindow({
    ...bounds,
    minWidth: 900,
    minHeight: 600,
    title: 'Plekstender',
    backgroundColor: '#1c1d21',
    show: false,
    autoHideMenuBar: true,
    icon: MAC ? undefined : ICON,
    webPreferences: {
      preload: join(__dirname, 'preload.js'),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      spellcheck: false,
      // (Play resumes where it was, and the next track starts by itself, with no click first.)
      autoplayPolicy: 'no-user-gesture-required',
      additionalArguments: [`--plekstender-app=${app.getVersion()}`, `--plekstender-swipe=${swipesWithTwoFingers() ? 1 : 0}`],
    },
  })
  if (settings.bounds.maximised) win.maximize()
  win.once('ready-to-show', () => win?.show())
  win.on('close', (e) => {
    rememberBounds()
    // Closing the window keeps the music playing; Quit (in the menu or the tray) stops it.
    if (!quitting && settings.keepPlaying) {
      e.preventDefault()
      win?.hide()
    }
  })
  followHistory(win)
  win.webContents.on('did-fail-load', (_e, code, description, _url, mainFrame) => {
    // (-3: a load replaced by another, which isn't a failure.)
    if (mainFrame && code !== -3) showConnect(`${settings.server ?? 'Your server'} didn’t answer (${description}).`)
  })
}

/** Play (the app's or your server's), or the connect screen if there's no server yet. */
async function open() {
  if (!win) return
  const server = settings.server
  if (!server) return showConnect(null)
  now = null
  closeTv() // (another server's, say)
  // Not answering: the app's Play all the same when it's signed in to Plex (Play goes on with
  // Plex alone: frontend/src/away.ts); otherwise the server's address, which fails into the
  // connect screen with why.
  const which = await choose(server, true)
  if (!win || settings.server !== server) return
  const own = which === 'app' || (which === 'unreachable' && bundle !== null && plex.token !== null)
  void win.loadURL(own ? `${BUNDLED}/play` : `${server}/play`).catch(() => undefined)
}

/** Which Play to show with `server`: asked of it (its API's fingerprint), or as it said lately. */
async function choose(server: string, fresh: boolean): Promise<'app' | 'server' | 'unreachable'> {
  if (!fresh && chosen?.server === server && Date.now() - chosen.at < CHOICE_MS) return chosen.which
  let which: 'app' | 'server' | 'unreachable'
  try {
    const health = await checkServer(server, (url) =>
      net.fetch(url, { bypassCustomProtocolHandlers: true, signal: AbortSignal.timeout(8000) }),
    )
    which = whichPlay(bundle, health.api)
  } catch {
    which = 'unreachable'
  }
  chosen = { server, which, at: Date.now() }
  return which
}

/** Where the Play being shown is: the app's (app://play) or your server. */
function playOrigin(): string | null {
  if (win && onBundled(win.webContents.getURL())) return BUNDLED
  return settings.server
}

/** Whether `url` is Play's: on your server, or the app's own. */
function ours(url: string): boolean {
  return onBundled(url) || Boolean(settings.server && onServer(url, settings.server))
}

// --- the app's own Play (app://play) ------------------------------------------------------

/** app://play: Play's files from the app's copy, and /api from your server. */
async function servePlay(request: Request): Promise<Response> {
  const url = new URL(request.url)
  const server = settings.server
  if (!onBundled(request.url)) return new Response(null, { status: 404 })
  if (isApi(url.pathname)) {
    if (!server || refused(request.method, request.headers.get('origin'))) return new Response(null, { status: 403 })
    return forward(request, `${server}${url.pathname}${url.search}`, server)
  }
  const found = bundle ? bundledFile(bundle.dir, url.pathname) : null
  if (!found) return new Response(null, { status: 404 })
  // Play's page, loaded again: the server may have been updated since. When its API isn't the
  // one this copy was built for any more, its own Play. (Not answering: this one, which waits.)
  if (found.page && server && (await choose(server, false)) === 'server')
    return Response.redirect(`${server}${url.pathname}${url.search}`, 302)
  try {
    return new Response(await readFile(found.file), { headers: { 'content-type': found.type, 'cache-control': 'no-cache' } })
  } catch {
    return new Response(null, { status: 404 })
  }
}

/** A request of Play's sent on to your server, as though Play were there: with the app's
 * cookies for it (its sign-in), and those it sets kept by the app. Not answering: the request
 * fails, as it would on the server's own page. */
async function forward(request: Request, target: string, server: string): Promise<Response> {
  const body = request.method === 'GET' || request.method === 'HEAD' ? undefined : request.body
  // (Given up when Play gives it up, or when the server hasn't begun to answer in a while: one
  // that's away mustn't leave Play waiting. An answer that's begun takes as long as it takes.)
  const abort = new AbortController()
  const waited = setTimeout(() => abort.abort(), FORWARD_WAIT_MS)
  request.signal.addEventListener('abort', () => abort.abort())
  try {
    const answer = await net.fetch(target, {
      method: request.method,
      headers: forwardHeaders(request.headers, server),
      body,
      duplex: 'half',
      credentials: 'include',
      bypassCustomProtocolHandlers: true,
      signal: abort.signal,
    } as RequestInit & { bypassCustomProtocolHandlers: boolean })
    clearTimeout(waited)
    return new Response(NO_BODY.has(answer.status) ? null : answer.body, {
      status: answer.status,
      statusText: answer.statusText,
      headers: returnedHeaders(answer.headers),
    })
  } catch {
    clearTimeout(waited)
    return Response.error()
  }
}

function showConnect(why: string | null) {
  problem = why
  now = null
  updateTray()
  void win?.loadFile(CONNECT)
}

function show() {
  if (!win) return
  if (win.isMinimized()) win.restore()
  win.show()
  win.focus()
}

function rememberBounds() {
  if (!win || win.isDestroyed()) return
  const maximised = win.isMaximized()
  settings.bounds = maximised ? { ...settings.bounds, maximised } : { ...win.getNormalBounds(), maximised }
  save()
}

function save() {
  try {
    saveSettings(settingsFile(), settings)
  } catch {
    // (Not writable: they're kept for this time.)
  }
}

// --- back, forward and reload -------------------------------------------------------------

/** macOS's "Swipe between pages" (read as the window opens). */
function swipesWithTwoFingers(): boolean {
  return twoFingerSwipe(process.platform, () =>
    MAC ? String(systemPreferences.getUserDefault('AppleEnableSwipeNavigateWithScrolls', 'string') ?? '') : '',
  )
}

function historyNow(): History | null {
  if (!win || win.isDestroyed()) return null
  const nav = win.webContents.navigationHistory
  return { back: nav.canGoBack(), forward: nav.canGoForward() }
}

/** Play hears whether it can go back and forward as the window moves; the connect screen
 * leaves the history once Play's there; and a new page has said nothing yet of what it does. */
function followHistory(w: BrowserWindow) {
  const contents = w.webContents
  const tell = () => {
    const history = historyNow()
    if (history && ours(contents.getURL())) contents.send(CHANNEL.history, history)
  }
  contents.on('did-start-navigation', (details) => {
    if (details.isMainFrame && !details.isSameDocument) handled = new Set()
  })
  contents.on('did-navigate', () => {
    const nav = contents.navigationHistory
    if (
      shouldClearHistory(
        nav.getAllEntries().map((e) => e.url),
        contents.getURL(),
        ours,
      )
    )
      nav.clear()
    tell()
  })
  contents.on('did-navigate-in-page', (_e, _url, isMainFrame) => {
    if (isMainFrame) tell()
  })
  // (A three-finger swipe, when macOS is set to it: two-finger ones are Play's, as scrolling.)
  w.on('swipe', (_e, direction) => go(swipeTo(direction)))
}

function go(where: 'back' | 'forward' | null) {
  const nav = win?.webContents.navigationHistory
  if (where === 'back' && nav?.canGoBack()) nav.goBack()
  if (where === 'forward' && nav?.canGoForward()) nav.goForward()
}

/** The menu's Reload: Play reloads keeping the music going, once it's said it can. */
function reload(fully: boolean) {
  if (!win) return
  const onPlay = ours(win.webContents.getURL())
  const how = reloadAction(onPlay && handled.has('reload'), fully)
  if (how === 'play') send({ kind: 'reload', fully })
  else if (how === 'reload-ignoring-cache') win.webContents.reloadIgnoringCache()
  else win.webContents.reload()
}

// --- where the window may go -------------------------------------------------------------

// Every window the app opens (Play's TV window too): your server's pages stay in the app; any
// other link opens in your browser. So does Plex's sign-in, where Google, Apple and passkeys
// work (Google won't sign in inside an app's window); the app waits until Plex says yes.
app.on('web-contents-created', (_e, contents) => {
  contents.setWindowOpenHandler(({ url }) => {
    // Play's TV window is the app's: one, and full screen on a TV when there is one.
    if (isTvPage(url, settings.server)) {
      openTv('auto')
      return { action: 'deny' }
    }
    if (ours(url)) return { action: 'allow', overrideBrowserWindowOptions: { autoHideMenuBar: true } }
    if (opensOutside(url)) void shell.openExternal(url)
    return { action: 'deny' }
  })
  contents.on('will-navigate', (e, url) => {
    if (url.startsWith('file:') && contents === win?.webContents) return
    if (ours(url)) return
    // (A server from before the app signed in in the browser takes the window to Plex.)
    if (isPlexSignIn(url)) return
    e.preventDefault()
    if (opensOutside(url)) void shell.openExternal(url)
  })
})

/** Your server's pages get what Play asks for (full screen, copying); nothing else gets any. */
function guardPermissions() {
  const allowed = new Set(['fullscreen', 'clipboard-sanitized-write', 'media', 'speaker-selection'])
  session.defaultSession.setPermissionRequestHandler((contents, permission, done) => {
    done(ours(contents.getURL()) && allowed.has(permission))
  })
}

// --- talking with Play and the connect screen -----------------------------------------------

const fromConnect = (e: IpcMainEvent | IpcMainInvokeEvent) =>
  e.sender === win?.webContents && (e.senderFrame?.url ?? '').startsWith('file:')
const fromServer = (e: IpcMainEvent | IpcMainInvokeEvent) => e.sender === win?.webContents && ours(e.senderFrame?.url ?? '')

ipcMain.handle(CHANNEL.connectInfo, (e) => (fromConnect(e) ? { server: settings.server, problem, app: app.getVersion() } : null))

ipcMain.handle(CHANNEL.connect, async (e, typed: unknown) => {
  if (!fromConnect(e)) return 'Not from here.'
  try {
    const origin = serverAddress(String(typed ?? ''))
    await checkServer(origin, (url) => net.fetch(url))
    settings.server = origin
    save()
    problem = null
    void open()
    return null
  } catch (error) {
    return error instanceof Error ? error.message : String(error)
  }
})

ipcMain.handle(CHANNEL.historyNow, (e) => (fromServer(e) ? historyNow() : null))

ipcMain.on(CHANNEL.handles, (e, sent: unknown) => {
  if (fromServer(e)) handled = handledFrom(sent)
})

ipcMain.on(CHANNEL.nowPlaying, (e, sent: unknown) => {
  if (!fromServer(e)) return
  now = nowPlayingFrom(sent)
  const [state, notice] = noticeStep(notices, now, settings.notifications)
  notices = state
  if (notice) void showNotice(notice)
  updateTray()
})

/** Ask Play to do something (a shortcut, the tray, the menu). */
function send(command: Command) {
  if (!win || !ours(win.webContents.getURL())) return
  win.webContents.send(CHANNEL.command, command)
}

async function showNotice(notice: Notice) {
  if (!Notification.isSupported()) return
  let icon: Electron.NativeImage | undefined
  // The cover, fetched as the window would (signed in), when it's from your server (or through
  // the app's Play, which sends it on there).
  if (notice.cover && ours(notice.cover) && win) {
    try {
      const response = await win.webContents.session.fetch(notice.cover)
      if (response.ok) icon = nativeImage.createFromBuffer(Buffer.from(await response.arrayBuffer()))
    } catch {
      // (No cover, then.)
    }
  }
  const note = new Notification({ title: notice.title, body: notice.body, icon, silent: true })
  note.on('click', show)
  note.show()
}

// --- shortcuts, the tray, the menu ------------------------------------------------------------

function registerShortcuts() {
  globalShortcut.unregisterAll()
  failed = []
  // (None while the settings window listens for keys: pressing them there sets them.)
  if (recording) return
  for (const [key, action] of toRegister(settings.shortcuts, MAC)) {
    try {
      // (false: another app has it; the others still work.)
      if (!globalShortcut.register(key, () => send(commandFor(action)))) failed.push(key)
    } catch {
      // (Not a key the system knows.)
      failed.push(key)
    }
  }
}

function createTray() {
  const image = nativeImage.createFromPath(TRAY_ICON).resize({ width: MAC ? 18 : 22, height: MAC ? 18 : 22 })
  tray = new Tray(image)
  tray.on('click', () => (MAC ? undefined : show()))
  updateTray()
}

function updateTray() {
  if (!tray) return
  tray.setToolTip(titleFor(now))
  tray.setContextMenu(Menu.buildFromTemplate(trayMenu(now, Boolean(settings?.server), updateLabel(update)).map(menuItem)))
}

function menuItem(line: Line): MenuItemConstructorOptions {
  switch (line.kind) {
    case 'label':
      return { label: line.label, enabled: false }
    case 'separator':
      return { type: 'separator' }
    case 'command':
      return { label: line.label, enabled: line.enabled, click: () => send(line.command) }
    case 'stars':
      return {
        label: line.label,
        enabled: line.enabled,
        submenu: ([1, 2, 3, 4, 5] as const).map((stars) => ({
          label: starsLabel(stars),
          type: 'checkbox',
          checked: line.current === stars * 2,
          click: () => send({ kind: 'rate', stars }),
        })),
      }
    case 'update':
      return { label: line.label, enabled: update.kind !== 'downloading', click: onUpdate }
    case 'show':
      return { label: 'Show Plekstender', click: show }
    case 'settings':
      return { label: 'Settings…', click: openSettings }
    case 'change-server':
      return { label: 'Change server…', click: changeServer }
    case 'quit':
      return { label: 'Quit Plekstender', click: quit }
  }
}

function changeServer() {
  show()
  showConnect(null)
}

function quit() {
  quitting = true
  app.quit()
}

function setAppMenu() {
  const settingsMenu: MenuItemConstructorOptions[] = [
    { label: 'Settings…', accelerator: 'CommandOrControl+,', click: openSettings },
    { label: 'Change server…', click: changeServer },
    { label: 'Check for updates…', click: () => void lookForUpdate(true) },
  ]
  const playback: MenuItemConstructorOptions = {
    label: 'Playback',
    submenu: [
      { label: 'Play or pause', click: () => send({ kind: 'play-pause' }) },
      { label: 'Next', click: () => send({ kind: 'next' }) },
      { label: 'Previous', click: () => send({ kind: 'previous' }) },
      { label: 'MOAR!', click: () => send({ kind: 'moar' }) },
      {
        label: 'Rate',
        submenu: ([1, 2, 3, 4, 5] as const).map((stars) => ({ label: starsLabel(stars), click: () => send({ kind: 'rate', stars }) })),
      },
      { type: 'separator' },
      { label: 'TV window', enabled: Boolean(settings.server), submenu: tvMenuItems() },
    ],
  }
  const template: MenuItemConstructorOptions[] = [
    ...(MAC
      ? [
          {
            label: 'Plekstender',
            submenu: [
              { role: 'about' },
              { type: 'separator' },
              ...settingsMenu,
              { type: 'separator' },
              { role: 'services' },
              { type: 'separator' },
              { role: 'hide' },
              { role: 'hideOthers' },
              { role: 'unhide' },
              { type: 'separator' },
              { label: 'Quit Plekstender', accelerator: 'Command+Q', click: quit },
            ],
          } satisfies MenuItemConstructorOptions,
        ]
      : [
          {
            label: 'File',
            submenu: [...settingsMenu, { type: 'separator' }, { label: 'Quit Plekstender', accelerator: 'Control+Q', click: quit }],
          } satisfies MenuItemConstructorOptions,
        ]),
    { role: 'editMenu' },
    playback,
    {
      label: 'View',
      submenu: [
        { label: 'Back', accelerator: 'CommandOrControl+[', click: () => go('back') },
        { label: 'Forward', accelerator: 'CommandOrControl+]', click: () => go('forward') },
        { type: 'separator' },
        { label: 'Reload', accelerator: 'CommandOrControl+R', click: () => reload(false) },
        { label: 'Reload fully', accelerator: 'Shift+CommandOrControl+R', click: () => reload(true) },
        { role: 'toggleDevTools' },
        { type: 'separator' },
        { role: 'resetZoom' },
        { role: 'zoomIn' },
        { role: 'zoomOut' },
        { type: 'separator' },
        { role: 'togglefullscreen' },
      ],
    },
    { role: 'windowMenu' },
  ]
  Menu.setApplicationMenu(Menu.buildFromTemplate(template))
}

// --- the TV window on a TV ---------------------------------------------------------------------

const allDisplays = (): TvDisplay[] =>
  screen.getAllDisplays().map((d) => ({ id: d.id, label: d.label ?? '', internal: Boolean(d.internal) }))

/** The display Play's window is on. */
const playDisplay = () => (win && !win.isDestroyed() ? screen.getDisplayMatching(win.getBounds()) : screen.getPrimaryDisplay()).id

/** An Apple TV (or any display) joining: an open TV window goes full screen on it. One leaving
 * with the TV window on it: back to a window. The menu follows either way. */
function watchDisplays() {
  screen.on('display-added', (_e, added) => {
    const to = tvWin && !tvWin.isDestroyed() ? tvDisplay(allDisplays(), playDisplay(), added.id) : null
    if (to) placeTv(to.id)
    setAppMenu()
  })
  screen.on('display-removed', (_e, gone) => {
    if (tvOn === gone.id) {
      tvOn = null
      tvWin?.setFullScreen(false)
    }
    setAppMenu()
  })
}

/** Open the TV window (or bring it forward): full screen on a display that isn't Play's
 * (`auto`: the newest, if there is one), or in a window. */
function openTv(where: 'auto' | 'window' | number) {
  if (!settings.server) return
  const target = () =>
    where === 'window'
      ? null
      : where === 'auto'
        ? tvDisplay(allDisplays(), playDisplay())
        : (allDisplays().find((d) => d.id === where) ?? null)
  if (tvWin && !tvWin.isDestroyed()) {
    const to = target()
    if (to) placeTv(to.id)
    else if (where === 'window' && tvWin.isFullScreen()) tvWin.setFullScreen(false)
    tvWin.show()
    return
  }
  const w = new BrowserWindow({
    width: 1280,
    height: 720,
    title: 'Plekstender TV',
    backgroundColor: '#000000',
    show: false,
    autoHideMenuBar: true,
    icon: MAC ? undefined : ICON,
    webPreferences: { contextIsolation: true, sandbox: true, nodeIntegration: false, spellcheck: false },
  })
  tvWin = w
  tvOn = null
  w.on('leave-full-screen', () => {
    tvOn = null
    setAppMenu()
  })
  w.on('closed', () => {
    if (tvWin === w) tvWin = null
    tvOn = null
    setAppMenu()
  })
  w.once('ready-to-show', () => {
    w.show()
    const to = target()
    if (to) placeTv(to.id)
    setAppMenu()
  })
  void w.loadURL(`${playOrigin() ?? settings.server}/tv`).catch(() => undefined)
}

/** The TV window full screen on a display (out of full screen first, if it's on another). */
function placeTv(id: number) {
  const w = tvWin
  if (!w || w.isDestroyed() || tvOn === id) return
  const go = () => {
    const d = screen.getAllDisplays().find((x) => x.id === id)
    if (!d || w.isDestroyed()) return
    // (Onto that display first: full screen happens where the window is.)
    const { x, y, width, height } = d.workArea
    const size = { width: Math.min(1280, width), height: Math.min(720, height) }
    w.setBounds({ x: x + Math.round((width - size.width) / 2), y: y + Math.round((height - size.height) / 2), ...size })
    w.setFullScreen(true)
    tvOn = id
    setAppMenu()
  }
  if (w.isFullScreen()) {
    w.once('leave-full-screen', () => setTimeout(go, 0))
    w.setFullScreen(false)
  } else go()
}

function closeTv() {
  if (tvWin && !tvWin.isDestroyed()) tvWin.close()
  tvWin = null
  tvOn = null
}

function tvMenuItems(): MenuItemConstructorOptions[] {
  const open = Boolean(tvWin && !tvWin.isDestroyed())
  return tvMenu(allDisplays(), playDisplay(), open, tvOn, MAC).map((line: TvLine): MenuItemConstructorOptions => {
    switch (line.kind) {
      case 'on':
        return { label: line.label, type: 'checkbox', checked: line.checked, click: () => openTv(line.display) }
      case 'window':
        return { label: line.label, type: 'checkbox', checked: line.checked, click: () => openTv('window') }
      case 'airplay':
        return { label: line.label, click: () => void shell.openExternal(AIRPLAY_SETTINGS) }
      case 'separator':
        return { type: 'separator' }
    }
  })
}

// --- updating itself ----------------------------------------------------------------------------

/** Look shortly after starting, then every few hours (when it may update by itself). */
function startUpdates() {
  autoUpdater.logger = null
  autoUpdater.autoDownload = true
  autoUpdater.autoInstallOnAppQuit = true
  autoUpdater.on('update-downloaded', (info) => {
    setUpdate({ kind: 'ready', version: info.version })
    if (Notification.isSupported()) {
      const note = new Notification({
        title: `Plekstender ${info.version} is ready`,
        body: 'It’s installed when you quit, or now from the menu: Restart to update.',
        silent: true,
      })
      note.on('click', onUpdate)
      note.show()
    }
  })
  // (This copy can't update itself, an unsigned Mac app say: the release's page, to download it.)
  autoUpdater.on('error', cannotUpdate)
  setTimeout(() => settings.updates && void lookForUpdate(false), 30_000)
  setInterval(() => settings.updates && void lookForUpdate(false), EVERY)
}

/** Look for a newer release, and fetch it (asked: from the menu, so say what was found). */
async function lookForUpdate(asked: boolean) {
  const say = (message: string, detail?: string) => asked && void dialog.showMessageBox({ type: 'info', message, detail, buttons: ['OK'] })
  if (update.kind === 'ready' || update.kind === 'downloading') return say(updateLabel(update) ?? '')
  let found: Release | null
  try {
    const response = await net.fetch(RELEASES_API, { headers: { accept: 'application/vnd.github+json' } })
    found = newerRelease(await response.json(), app.getVersion())
  } catch {
    return say('Couldn’t look for updates', 'GitHub didn’t answer. The app looks again later by itself.')
  }
  if (!found) return say(`Plekstender ${app.getVersion()} is the newest`)
  release = found
  // (Run from its source, it can't install anything: the release's page.)
  if (!app.isPackaged) return cannotUpdate()
  setUpdate({ kind: 'downloading', version: found.version })
  say(`Plekstender ${found.version} is out`, 'It’s downloading, and is installed when you quit.')
  try {
    autoUpdater.setFeedURL({ provider: 'generic', url: feedFor(found.tag) })
    await autoUpdater.checkForUpdates()
  } catch {
    cannotUpdate()
  }
}

function cannotUpdate() {
  if (release && update.kind !== 'ready') setUpdate({ kind: 'download', version: release.version, page: release.page })
}

function setUpdate(state: UpdateState) {
  update = state
  updateTray()
  showSettings()
}

/** The tray's or the notification's update line: restart into it, or download it. */
function onUpdate() {
  if (update.kind === 'ready') {
    quitting = true
    rememberBounds()
    autoUpdater.quitAndInstall()
  } else if (update.kind === 'download') void shell.openExternal(update.page)
}

// --- the app's own Plex sign-in ---------------------------------------------------------------

const plexMe = () => ({ client: plex.client, version: app.getVersion() })
const plexGet: Get = (url, init) => net.fetch(url, { ...init, bypassCustomProtocolHandlers: true } as RequestInit)

/** Whether the system has somewhere safe for the token (macOS's Keychain, Windows' DPAPI, a
 * Linux keyring; not Linux's fallback, a password everyone knows). */
function keepsPlex(): boolean {
  if (!safeStorage.isEncryptionAvailable()) return false
  return process.platform !== 'linux' || safeStorage.getSelectedStorageBackend() !== 'basic_text'
}

function loadPlex(): typeof plex {
  let saved: Record<string, unknown> = {}
  try {
    const parsed: unknown = JSON.parse(readFileSync(plexFile(), 'utf8'))
    if (parsed && typeof parsed === 'object') saved = parsed as Record<string, unknown>
  } catch {
    // (None yet.)
  }
  const client = typeof saved.client === 'string' && saved.client ? saved.client : `plekstender-desktop-${randomUUID()}`
  let token: string | null = null
  if (typeof saved.token === 'string' && saved.token && keepsPlex()) {
    try {
      token = safeStorage.decryptString(Buffer.from(saved.token, 'base64'))
    } catch {
      // (Encrypted by another system or user: signed out.)
    }
  }
  const kept = { client, token, name: token && typeof saved.name === 'string' ? saved.name : null }
  if (!saved.client) savePlex(kept)
  return kept
}

/** Keep the sign-in: the token only encrypted by the system; where it can't be, it lasts until
 * the app quits. */
function savePlex(what = plex) {
  const token = what.token && keepsPlex() ? safeStorage.encryptString(what.token).toString('base64') : null
  try {
    const file = plexFile()
    mkdirSync(dirname(file), { recursive: true })
    writeFileSync(`${file}.new`, JSON.stringify({ client: what.client, token, name: token ? what.name : null }, null, 2))
    renameSync(`${file}.new`, file)
  } catch {
    // (Not writable: kept for this time.)
  }
}

function forgetPlexWays() {
  plexServersKept = null
  plexWays.clear()
}

/** Sign in to Plex: a PIN, approved in your browser (where Google, Apple and passkeys work);
 * the app waits for Plex to say yes. */
async function signInToPlex() {
  if (plexSigningIn) return
  const attempt = { cancelled: false }
  plexSigningIn = attempt
  plexNote = null
  showSettings()
  try {
    const pin = await startPin(plexGet, plexMe())
    if (attempt.cancelled) return
    void shell.openExternal(signInUrl(plexMe(), pin))
    let token: string | null = null
    for (const until = Date.now() + PLEX_PIN_MS; !attempt.cancelled && Date.now() < until;) {
      await new Promise((resolve) => setTimeout(resolve, 2000))
      if (attempt.cancelled) return
      const got = await checkPin(plexGet, plexMe(), pin).catch(() => null)
      if (got === 'expired') break
      if (got) {
        token = got
        break
      }
    }
    if (attempt.cancelled) return
    if (!token) {
      plexNote = 'Plex didn’t say yes in time. Try again.'
      return
    }
    const name = await accountName(plexGet, plexMe(), token)
    plex = { ...plex, token, name }
    forgetPlexWays()
    savePlex()
    plexNote = keepsPlex() ? null : 'Signed in until the app quits: this system has nowhere safe to keep the sign-in.'
    settingsWin?.show()
  } catch {
    if (!attempt.cancelled) plexNote = 'Plex didn’t answer. Try again in a while.'
  } finally {
    if (plexSigningIn === attempt) plexSigningIn = null
    showSettings()
  }
}

function signOutOfPlex() {
  if (plexSigningIn) plexSigningIn.cancelled = true
  plexSigningIn = null
  plex = { ...plex, token: null, name: null }
  plexNote = null
  forgetPlexWays()
  savePlex()
}

/** The way to the Plex server `machine` for Play (bridge 4): its addresses from plex.tv, and a
 * short-lived token the server makes for itself only. Never the account's own token. Null: not
 * signed in, the account hasn't that server, or it didn't answer. */
async function plexWay(machine: string): Promise<PlexDirect | null> {
  const token = plex.token
  if (!token) return null
  const kept = plexWays.get(machine)
  if (kept && Date.now() - kept.at < PLEX_WAY_MS) return kept.way
  try {
    if (!plexServersKept || plexServersKept.token !== token || Date.now() - plexServersKept.at > PLEX_SERVERS_MS)
      plexServersKept = { at: Date.now(), token, servers: await plexServers(plexGet, plexMe(), token) }
    const server = plexServersKept.servers.find((s) => s.machine === machine)
    if (!server) return null
    const short = await shortLivedToken(plexGet, plexMe(), server)
    if (!short) return null
    const way: PlexDirect = { connections: server.connections, token: short, client: plex.client }
    plexWays.set(machine, { at: Date.now(), way })
    return way
  } catch (error) {
    if (error instanceof PlexSignedOut && plex.token === token) {
      signOutOfPlex()
      plexNote = 'Plex no longer takes the app’s sign-in. Sign in again.'
      showSettings()
    }
    return null
  }
}

ipcMain.handle(CHANNEL.plexDirect, (e, machine: unknown) =>
  fromServer(e) && typeof machine === 'string' && machine ? plexWay(machine) : null,
)

// --- the settings window --------------------------------------------------------------------

function openSettings() {
  if (settingsWin) {
    settingsWin.show()
    settingsWin.focus()
    return
  }
  note = null
  settingsWin = new BrowserWindow({
    width: 540,
    height: 960,
    minWidth: 440,
    minHeight: 400,
    title: 'Settings',
    backgroundColor: '#1c1d21',
    show: false,
    autoHideMenuBar: true,
    minimizable: false,
    fullscreenable: false,
    icon: MAC ? undefined : ICON,
    webPreferences: {
      preload: join(__dirname, 'preload.js'),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      spellcheck: false,
      additionalArguments: [`--plekstender-app=${app.getVersion()}`],
    },
  })
  settingsWin.once('ready-to-show', () => settingsWin?.show())
  // Keys pressed while a shortcut listens are its keys: they go to it (and not to the menu,
  // so ⌘W or Ctrl+Q can be set too). Escape cancels; otherwise it closes the window.
  settingsWin.webContents.on('before-input-event', (e, input) => {
    if (input.type !== 'keyDown') return
    if (!recording) {
      if (input.key === 'Escape' && !input.meta && !input.control && !input.alt && !input.shift) settingsWin?.close()
      return
    }
    e.preventDefault()
    onKeys(recordKey(input, MAC))
  })
  settingsWin.on('blur', stopRecording)
  settingsWin.on('closed', () => {
    settingsWin = null
    stopRecording()
  })
  void settingsWin.loadFile(SETTINGS_SCREEN)
}

const fromSettings = (e: IpcMainInvokeEvent) =>
  Boolean(settingsWin) && e.sender === settingsWin?.webContents && (e.senderFrame?.url ?? '').startsWith('file:')

const currentView = () =>
  settingsView(settings, {
    mac: MAC,
    version: app.getVersion(),
    failed,
    recording,
    note,
    update: updateLabel(update),
    plex: { name: plex.name, signingIn: Boolean(plexSigningIn), note: plexNote },
  })

/** Show the settings window what's what, after a change. */
function showSettings() {
  if (settingsWin && !settingsWin.isDestroyed()) settingsWin.webContents.send(CHANNEL.settingsChanged, currentView())
}

ipcMain.handle(CHANNEL.settingsView, (e) => (fromSettings(e) ? currentView() : null))

ipcMain.handle(CHANNEL.settingsChange, (e, sent: unknown) => {
  const change = fromSettings(e) ? settingsChange(sent) : null
  if (change) onSettingsChange(change)
})

function onSettingsChange(change: SettingsChange) {
  note = null
  switch (change.kind) {
    case 'toggle':
      if (change.setting === 'track' || change.setting === 'paused') settings.notifications[change.setting] = change.on
      else settings[change.setting] = change.on
      if (change.setting === 'updates' && change.on) void lookForUpdate(false)
      save()
      break
    case 'record':
      recording = change.action
      registerShortcuts()
      break
    case 'stop':
      return stopRecording()
    case 'clear':
      settings.shortcuts = assign(settings.shortcuts, change.action, null, MAC).shortcuts
      recording = null
      save()
      registerShortcuts()
      break
    case 'defaults':
      settings.shortcuts = { ...DEFAULTS.shortcuts }
      recording = null
      save()
      registerShortcuts()
      break
    case 'check-updates':
      void lookForUpdate(true)
      break
    case 'update':
      return onUpdate()
    case 'change-server':
      return changeServer()
    case 'plex-sign-in':
      return void signInToPlex()
    case 'plex-cancel':
      if (plexSigningIn) plexSigningIn.cancelled = true
      plexSigningIn = null
      break
    case 'plex-sign-out':
      signOutOfPlex()
      break
  }
  showSettings()
}

/** Keys pressed for the shortcut listening: set them, or say what's wrong with them. */
function onKeys(recorded: ReturnType<typeof recordKey>) {
  if (!recording || 'waiting' in recorded) return
  if ('cancel' in recorded) return stopRecording()
  if ('problem' in recorded) {
    note = recorded.problem
    return showSettings()
  }
  const { shortcuts, moved } = assign(settings.shortcuts, recording, recorded.accelerator, MAC)
  settings.shortcuts = shortcuts
  note = moved ? `Taken from “${ACTION_NAMES[moved]}”, which now has none.` : null
  recording = null
  save()
  registerShortcuts()
  showSettings()
}

function stopRecording() {
  if (!recording) return
  recording = null
  registerShortcuts()
  showSettings()
}
