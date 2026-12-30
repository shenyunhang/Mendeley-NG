import { BrowserWindow, app, screen } from 'electron'
import path from 'node:path'
import { loadConfig, saveConfig } from './store'
import { titleBarColorsFor, resolveTheme } from '../../shared/titleBarTheme'
import { safeSend } from '../../shared/safeSend'
import { validWindow } from '../../shared/pathPolicy'
import { createProgressSender } from '../../shared/progressSender'
import { syncStatusShouldPublish } from '../../src/lib/syncStatusPush'
import type { SyncStatus, Theme } from '../../shared/types'

/**
 * The window, and the only way to reach it.
 *
 * Held here rather than in the entry point because three callers want it for
 * three different reasons: the entry point creates it, the IPC handlers parent
 * their dialogs to it, and a sync running in the background broadcasts its
 * progress to it.  A reference passed down to each of them would have to be
 * threaded through every handler, and a handler that outlived it would still
 * be holding a window that had closed.
 */
let win: BrowserWindow | null = null

export const getWin = () => win

export function setWin(w: BrowserWindow | null) {
  win = w
}

/**
 * Progress from a sync, pushed rather than asked for.
 *
 * `?.` because a sync can be the very first thing that happens, before there
 * is a window to tell — the boot pull in the entry point reaches nobody, and
 * that is the point of it.  A status nobody is listening for is not an error.
 */
/** The receiving-end publisher in `useLibrary` quantises document counts to
 *  500; every API page used to cross the process boundary first. The same
 *  predicate runs here so phase changes and the `done` / `error` answers,
 *  which own the retirement timer and the fault line, still land. */
const syncStatusSender = createProgressSender(syncStatusShouldPublish)

export function status(s: SyncStatus) {
  if (!syncStatusSender.shouldSend(s)) return
  // `win` is only cleared on `closed`, and the webContents is destroyed
  // before that. A sync still pushing progress while the window goes away
  // used to throw "Object has been destroyed" out of the pull, whose catch
  // then pushed one more status and rethrew a raw Node error to the caller.
  // Progress with nobody listening is not a sync failure.
  safeSend(() => win?.webContents.send('sync:status', s), (e) => {
    // The window is closing; there is no receiver to report this to.
    console.warn('[mendeley-ng] sync status had no receiver:', String(e))
  })
}

/**
 * Where the window was left, or `null` when there is nothing worth restoring.
 *
 * A saved rectangle is refused unless a display still contains a usable part
 * of it: windows are remembered across the very event that makes them wrong
 * — a monitor unplugged, a laptop undocked — and a window restored where
 * nobody can reach it is worse than one at the default, because the reader
 * has no way to know what happened.
 */
export function savedBounds(): Electron.Rectangle | null {
  const b = loadConfig().window
  // `loadConfig()` is deliberately tolerant: only `config:get` cleans the
  // whole answer. A hand-edited config therefore still reaches the window
  // geometry with string coordinates, an unbounded size or a non-boolean
  // `maximized`. `safeConfigPatch` already refuses exactly that object on the
  // write side; reusing its rule here keeps restore and write on one domain.
  if (!b || !validWindow(b)) return null
  const w = { x: b.x, y: b.y, width: b.width, height: b.height }
  const enough = 64
  return screen.getAllDisplays().some((d) => {
    // The work area, not the whole display: the app draws its own title bar,
    // so a rectangle that is only visible behind the taskbar or the dock has
    // no draggable pixels left even though `bounds` says it overlaps.
    const a = d.workArea ?? d.bounds
    return (
      Math.min(w.x + w.width, a.x + a.width) - Math.max(w.x, a.x) >= enough &&
      Math.min(w.y + w.height, a.y + a.height) - Math.max(w.y, a.y) >= enough
    )
  })
    ? w
    : null
}

/**
 * Called when the window closes.  `close` and not `blur`, which also fires
 * when another application takes focus and would record a size the reader
 * only meant for a moment.
 *
 * Maximised is stored beside the rectangle instead of as the rectangle: what
 * a maximised window reports is the screen, and restoring that would open a
 * window that fills the display with no memory of the size that was chosen.
 */
export function rememberBounds(w: BrowserWindow) {
  const cfg = loadConfig()
  if (w.isMaximized()) {
    cfg.window = { ...(cfg.window ?? w.getBounds()), maximized: true }
  } else {
    cfg.window = { ...w.getBounds(), maximized: false }
  }
  saveConfig(cfg)
}

/** Both halves of remembering the window, in the order the window needs them:
 *  come back maximised if that is how it was left, and write where it is when
 *  it goes away. */
export function attachWindowMemory(w: BrowserWindow) {
  if (loadConfig().window?.maximized === true) w.maximize()
  // `rememberBounds` writes config.json synchronously. A corrupt config, a
  // full disk or a denied rename raises from the `close` listener, which is
  // the one listener here with no caller to catch it; that exception landed
  // in the middle of the quit sequence and could break will-quit cleanup.
  // Losing a remembered rectangle is a minor cosmetic cost, so keep the
  // exception inside this listener and let the app close.
  w.on('close', () => {
    try {
      rememberBounds(w)
    } catch (e) {
      console.warn('[mendeley-ng] could not remember the window bounds:', String(e))
    }
  })
}

/**
 * Repaint the OS-drawn window controls when the reader switches theme.
 * Chromium owns those glyphs, so a CSS change alone would leave white buttons
 * on a dark strip; the background colour is repainted too, otherwise a fresh
 * window flashes the old theme before the first frame.  Non-Windows builds
 * keep their own title bar and have no overlay to update.
 */
/** The OS appearance is injected by the entry point rather than read here:
 *  the IPC unit-test harness loads this module with a stubbed electron, and
 *  a nativeTheme import at the top would break that harness. */
let systemDark = true

export function setSystemAppearance(dark: boolean) {
  systemDark = dark
  applyWindowChrome()
}

/** `theme` is the preference that was just written.  When the OS itself
 *  changed, read the stored preference instead of keeping a copy: a reader
 *  who pinned light must keep a light window even when the OS turns dark.
 *  The min/max/close buttons are drawn in the page now, so the only native
 *  colour left to refresh is the pre-render window background. */
export function applyWindowChrome(theme?: Theme) {
  const w = getWin()
  if (!w) return
  const c = titleBarColorsFor(resolveTheme(theme ?? loadConfig().theme, systemDark))
  w.setBackgroundColor(c.color)
}

export function createWindow() {
  const bounds = savedBounds()
  const chrome = titleBarColorsFor(resolveTheme(loadConfig().theme, systemDark))
  const customChrome = process.platform === 'win32'
  const w = new BrowserWindow({
    /**
     * The taskbar and the title bar take this.  `build/icon.ico` is what goes
     * on the exe and the installer, but that directory is electron-builder's
     * and is not copied into the app, so the window needs the copy under
     * assets/.  `app.getAppPath()` is the project root unpacked and the asar
     * packaged, which is why the one path works in both.
     */
    icon: path.join(app.getAppPath(), 'assets', 'icon.png'),
    ...(bounds ?? { width: 1500, height: 950 }),
    minWidth: 1000,
    minHeight: 650,
    // no zoomFactor and no DPI overrides on purpose: Chromium already renders
    // at the system scale factor, which is the whole point of this rewrite
    backgroundColor: chrome.color,
    // Hiding the frame leaves the whole chrome row in the page.  The
    // min/max/close buttons are drawn by TitleBarControls rather than by the
    // OS window-control overlay, which would paint an opaque strip over the
    // right 138px and cut the brand hairline short.  The Chinese role menu
    // stays auto-hidden so its shortcuts still work.
    ...(customChrome ? { titleBarStyle: 'hidden' as const } : {}),
    autoHideMenuBar: true,
    show: false,
    webPreferences: {
      preload: path.join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false
    }
  })
  attachWindowMemory(w)
  // The page owns the buttons, so it has to hear about a maximise that came
  // from the OS (double-click on the drag strip, Win+Up, snapping) rather
  // than from one of its own clicks.
  // These listeners belong to the window itself, so a maximise racing a
  // close can outlive its webContents. The snapshot replay that answers the
  // page costs nothing when nobody is there to receive it.
  const sendMaximized = () => safeSend(
    () => w.webContents.send('window:maximized', w.isMaximized())
  )
  w.on('maximize', sendMaximized)
  w.on('unmaximize', sendMaximized)
  w.once('ready-to-show', () => {
    w.show()
    sendMaximized()
  })
  w.on('closed', () => {
    if (win === w) setWin(null)
  })
  setWin(w)
  // The boot pull can start before there is a window, and its statuses must
  // not become the baseline for the renderer's first subscription.
  syncStatusSender.reset()

  // A rejected load promise used to become an unhandled rejection in the
  // main process while the window stayed blank with no explanation at all.
  const loaded = process.env.ELECTRON_RENDERER_URL
    ? w.loadURL(process.env.ELECTRON_RENDERER_URL)
    : w.loadFile(path.join(__dirname, '../renderer/index.html'))
  void loaded.catch((e) => console.error('[window] the page could not be loaded:', String(e)))
  return w
}
