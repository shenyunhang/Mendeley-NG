import { BrowserWindow, app, screen } from 'electron'
import path from 'node:path'
import { bringUp } from './instance'
import { loadConfig, saveConfig } from './store'
import { titleBarColorsFor, resolveTheme } from '../../shared/titleBarTheme'
import { safeSend } from '../../shared/safeSend'
import { validWindow } from '../../shared/pathPolicy'
import { createProgressSender } from '../../shared/progressSender'
import { syncStatusShouldPublish } from '../../src/lib/syncStatusPush'
import type { SyncStatus, Theme } from '../../shared/types'

let win: BrowserWindow | null = null
let systemDark = true
const syncStatusSender = createProgressSender(syncStatusShouldPublish)

export const getWin = () => win

export function setWin(w: BrowserWindow | null) {
  // 窗口出现前的进度不能成为新接收者的去重基线。
  if (w && w !== win) syncStatusSender.reset()
  win = w
}

export function focusWindow() {
  const w = getWin()
  if (w) bringUp(w)
}

export function activateWindow() {
  if (BrowserWindow.getAllWindows().length === 0) createWindow()
  else focusWindow()
}

export function status(s: SyncStatus) {
  if (!syncStatusSender.shouldSend(s)) return
  safeSend(() => win?.webContents.send('sync:status', s), (e) => {
    console.warn('[mendeley-ng] sync status had no receiver:', String(e))
  })
}

export function savedBounds(): Electron.Rectangle | null {
  const b = loadConfig().window
  if (!b || !validWindow(b)) return null
  const w = { x: b.x, y: b.y, width: b.width, height: b.height }
  // 拔掉外接屏后，仍须在任务栏或程序坞以外留出可拖动区域。
  const enough = 64
  return screen.getAllDisplays().some((d) => {
    const a = d.workArea ?? d.bounds
    return (
      Math.min(w.x + w.width, a.x + a.width) - Math.max(w.x, a.x) >= enough &&
      Math.min(w.y + w.height, a.y + a.height) - Math.max(w.y, a.y) >= enough
    )
  }) ? w : null
}

export function rememberBounds(w: BrowserWindow) {
  const cfg = loadConfig()
  const maximized = w.isMaximized()
  const bounds = maximized && cfg.window ? cfg.window : w.getBounds()
  cfg.window = { ...bounds, maximized }
  saveConfig(cfg)
}

export function attachWindowMemory(w: BrowserWindow) {
  if (loadConfig().window?.maximized === true) w.maximize()
  w.on('close', () => {
    try {
      rememberBounds(w)
    } catch (e) {
      console.warn('[mendeley-ng] could not remember the window bounds:', String(e))
    }
  })
}

function backgroundColor(theme?: Theme) {
  return titleBarColorsFor(resolveTheme(theme ?? loadConfig().theme, systemDark)).color
}

export function setSystemAppearance(dark: boolean) {
  systemDark = dark
  applyWindowChrome()
}

export function applyWindowChrome(theme?: Theme) {
  const w = getWin()
  if (w) w.setBackgroundColor(backgroundColor(theme))
}

function attachWindowEvents(w: BrowserWindow) {
  attachWindowMemory(w)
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
}

export function createWindow() {
  const w = new BrowserWindow({
    icon: path.join(app.getAppPath(), 'assets', 'icon.png'),
    ...(savedBounds() ?? { width: 1500, height: 950 }),
    minWidth: 1000,
    minHeight: 650,
    backgroundColor: backgroundColor(),
    ...(process.platform === 'win32' ? { titleBarStyle: 'hidden' as const } : {}),
    autoHideMenuBar: true,
    show: false,
    webPreferences: {
      preload: path.join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false
    }
  })
  attachWindowEvents(w)
  setWin(w)
  const loaded = process.env.ELECTRON_RENDERER_URL
    ? w.loadURL(process.env.ELECTRON_RENDERER_URL)
    : w.loadFile(path.join(__dirname, '../renderer/index.html'))
  void loaded.catch((e) => console.error('[window] the page could not be loaded:', String(e)))
  return w
}
