import { app, ipcMain, nativeTheme, systemPreferences } from 'electron'
import { disposeAnnotationNotify } from './store'
import { getWin, setSystemAppearance } from './window'
import { safeSend } from '../../shared/safeSend'
import type { SystemTheme } from '../../shared/types'

export function registerWindowIpc() {
  ipcMain.handle('window:minimize', () => {
    const w = getWin()
    if (!w) return false
    w.minimize()
    return true
  })
  ipcMain.handle('window:toggleMaximize', () => {
    const w = getWin()
    if (!w) return false
    if (w.isMaximized()) w.unmaximize()
    else w.maximize()
    return w.isMaximized()
  })
  ipcMain.handle('window:close', () => {
    const w = getWin()
    if (!w) return false
    w.close()
    return true
  })
  ipcMain.handle('window:maximized', () => getWin()?.isMaximized() ?? false)
}

function systemAppearance(): SystemTheme {
  let accent: string | null = null
  if (process.platform === 'win32' || process.platform === 'darwin') {
    try {
      // 系统返回 RGB 或 RGBA；只取冷色的 RGB，其他情况沿用应用配色。
      const hex = /^#?([0-9a-f]{6})(?:[0-9a-f]{2})?$/i.exec(systemPreferences.getAccentColor())?.[1]
      if (hex) {
        const r = parseInt(hex.slice(0, 2), 16)
        const b = parseInt(hex.slice(4, 6), 16)
        if (r <= b) accent = '#' + hex
      }
    } catch {
      // 系统可能不提供强调色，深浅色仍然可用。
    }
  }
  return { dark: nativeTheme.shouldUseDarkColors, accent }
}

// 进程级订阅只装一次，不能随 macOS 的窗口重建重复安装。
export function registerDesktopEvents() {
  let lastAppearance: SystemTheme | null = null
  function pushSystemAppearance() {
    const s = systemAppearance()
    if (lastAppearance?.dark === s.dark && lastAppearance.accent === s.accent) return
    lastAppearance = s
    setSystemAppearance(s.dark)
    safeSend(() => getWin()?.webContents.send('theme:system', s))
  }

  ipcMain.handle('theme:system', systemAppearance)
  nativeTheme.on('updated', pushSystemAppearance)
  // Windows 的强调色变化没有单独事件。
  app.on('browser-window-focus', pushSystemAppearance)
  app.once('will-quit', () => {
    nativeTheme.off('updated', pushSystemAppearance)
    app.off('browser-window-focus', pushSystemAppearance)
    disposeAnnotationNotify()
    lastAppearance = null
  })
}
