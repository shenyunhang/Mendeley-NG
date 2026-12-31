import { readAppSource } from './appSource'
import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { TITLE_BAR_HEIGHT, resolveTheme, titleBarColorsFor } from '../shared/titleBarTheme'

/**
 * The window controls are OS chrome, so their colours cannot come from CSS
 * variables.  The main process and the stylesheet must still describe the
 * same two palettes, and every link in the chain -- hidden frame, Chinese
 * menu, theme repaint, drag strip -- has to stay wired.
 */
function repoRoot(): string {
  let dir = process.cwd()
  for (let i = 0; i < 6; i++) {
    if (fs.existsSync(path.join(dir, 'package.json'))) return dir
    const parent = path.dirname(dir)
    if (parent === dir) break
    dir = parent
  }
  return process.cwd()
}

const ROOT = repoRoot()
/** Git on Windows checks text files out with CRLF.  A source-string guard
 *  that assumes LF only fails on CI, where the same bytes are correct. */
const read = (p: string): string =>
  fs.readFileSync(path.join(ROOT, p), 'utf-8').replace(/\r\n/g, '\n')

describe('title bar colours', () => {
  it('dark is the default and light is the only alternative', () => {
    expect(titleBarColorsFor()).toEqual({
      color: '#212121',
      symbolColor: '#e8e8e8',
      height: TITLE_BAR_HEIGHT
    })
    expect(titleBarColorsFor(undefined)).toEqual(titleBarColorsFor())
    expect(titleBarColorsFor('dark')).toEqual(titleBarColorsFor())
    expect(titleBarColorsFor('light')).toEqual({
      color: '#ffffff',
      symbolColor: '#1c1e21',
      height: TITLE_BAR_HEIGHT
    })
    expect(TITLE_BAR_HEIGHT).toBe(46)
  })

  it('the shared colours are exactly the CSS --bg-2 and --fg values', () => {
    const css = read('src/styles/base.css')
    const bg2 = [...css.matchAll(/--bg-2:\s*(#[0-9a-fA-F]{6});/g)].map((m) => m[1])
    const fg = [...css.matchAll(/--fg:\s*(#[0-9a-fA-F]{6});/g)].map((m) => m[1])
    expect(bg2).toEqual([titleBarColorsFor().color, titleBarColorsFor('light').color])
    expect(fg).toEqual([titleBarColorsFor().symbolColor, titleBarColorsFor('light').symbolColor])
  })
})

describe('source-string guards survive a Windows checkout', () => {
  it('no guard matches a literal LF inside a toContain string', () => {
    // GitHub's windows-latest runner checks out CRLF.  One guard that looked
    // for '.title-bar {\n  display: none;' passed locally and failed every
    // CI run for five commits.  Normalising in read() fixes this file; the
    // guard below stops the same assumption appearing in any other one.
    const offenders: string[] = []
    for (const name of fs.readdirSync(path.join(ROOT, 'tests'))) {
      if (!name.endsWith('.test.ts')) continue
      const src = fs.readFileSync(path.join(ROOT, 'tests', name), 'utf-8')
      src.split(/\r?\n/).forEach((line, i) => {
        for (const match of line.matchAll(/toContain\(([^)]*)\)/g)) {
          const arg = match[1]
          if (!arg.includes('\\n')) continue
          // a bare newline literal is fine: CRLF still contains \n
          if (/^\s*['"]\\n['"]\s*$/.test(arg)) continue
          offenders.push(`${name}:${i + 1}`)
        }
      })
    }
    expect(offenders).toEqual([])
  })
})

describe('the custom chrome stays wired end to end', () => {
  it('the Windows frame is hidden and the controls are drawn in the page', () => {
    const src = read('electron/main/window.ts')
    expect(src).toContain("process.platform === 'win32'")
    expect(src).toContain("titleBarStyle: 'hidden'")
    expect(src).toContain('titleBarColorsFor')
    expect(src).toContain('autoHideMenuBar: true')
    expect(src).not.toContain('setTitleBarOverlay')
    expect(src).toContain('w.setBackgroundColor(')
  })

  it('the page drives the window through narrow IPC channels', () => {
    const ipc = read('electron/main/desktopIpc.ts')
    expect(ipc).toContain("ipcMain.handle('window:minimize'")
    expect(ipc).toContain("ipcMain.handle('window:toggleMaximize'")
    expect(ipc).toContain("ipcMain.handle('window:close'")
    expect(ipc).toContain("ipcMain.handle('window:maximized'")
    const css = read('src/styles/titlebar.css')
    expect(css).toContain('position: fixed;')
    expect(css).toContain('width: 138px;')
    expect(css).toContain('background: transparent;')
    expect(read('src/styles/layout.css')).toContain('padding-right: 150px;')
  })

  it('a theme write refreshes the window background', () => {
    const src = read('electron/main/ipc/library.ts')
    expect(src).toContain('applyWindowChrome')
    expect(src).toContain('if (changed.includes(\'theme\') && patch.theme) applyWindowChrome(patch.theme)')
  })

  it('the default English menu is replaced by a hidden Chinese role menu', () => {
    expect(read('electron/main/index.ts')).toContain('installAppMenu(loadConfig().language)')
    const menu = read('electron/main/menu.ts')
    expect(menu).toContain('Menu.setApplicationMenu')
    expect(menu).toContain("role: 'toggleDevTools'")
    expect(menu).toContain("role: 'copy'")
    expect(menu).not.toContain("label: 'File'")
  })

  it('the identity is part of the single toolbar row, only where the frame is hidden', () => {
    const toolbar = read('src/components/Toolbar.tsx')
    expect(toolbar).toContain('<TitleBar />')
    expect(toolbar).toContain('<TitleBarControls />')
    // no second strip above the bar
    expect(readAppSource(read)).not.toContain('<TitleBar />')
    const preload = read('electron/preload/index.ts')
    expect(preload).toContain("process.platform === 'win32'")
    expect(preload).toContain("'custom-title-bar'")
    const css = read('src/styles/titlebar.css')
    expect(css).toMatch(/\.title-bar-identity,\s*\.title-bar-controls\s*\{\s*display:\s*none/)
    expect(css).toContain('html.custom-title-bar .title-bar-identity')
    expect(css).toContain('html.custom-title-bar .title-bar-controls')
    expect(css).toContain('-webkit-app-region: drag')
    expect(css).toContain('position: fixed;')
    expect(css).toContain('width: 138px;')
    expect(css).toContain('-webkit-app-region: no-drag')
    expect(read('src/styles.css')).toContain("@import './styles/titlebar.css';")
  })

  it('the in-page controls line up with the one row', () => {
    expect(TITLE_BAR_HEIGHT).toBe(46)
    const layout = read('src/styles/layout.css')
    expect(layout).toMatch(/\.toolbar\s*\{[\s\S]*?height: 46px;/)
    expect(layout).toContain('html.custom-title-bar .toolbar > .grow')
    expect(read('src/styles/titlebar.css')).toContain('height: 46px;')
  })

  it('the commands displaced by the merge are still reachable', () => {
    const toolbar = read('src/components/Toolbar.tsx')
    for (const label of ['缩小界面字号', '放大界面字号', '切到深色主题']) {
      expect(toolbar, label).toContain(label)
    }
    expect(toolbar).toContain('p.onUndo()')
    expect(toolbar).toContain('p.onFont(-1)')
    expect(toolbar).toContain('p.onFont(1)')
    expect(toolbar).toContain('p.onTheme()')
    // the library count is still on the bar; the filter smoke reads it
    expect(toolbar).toContain('{p.filtered.length} / {p.docs.length}')
    // no A-/A+/theme buttons left directly on the bar
    expect(toolbar).not.toContain('title="缩小界面字号"')
    expect(toolbar).not.toContain('title="放大界面字号"')
    expect(toolbar).not.toContain("p.theme === 'light' ? '☀' : '☾'")
  })

  it('the full resync has one visible home in the sync section', () => {
    const toolbar = read('src/components/Toolbar.tsx')
    const settings = read('src/components/Settings.tsx')
    const app = readAppSource(read)
    // it moved out of 更多 rather than being duplicated behind it
    expect(toolbar).not.toContain('p.onSync(true)')
    expect(settings).toContain('data-full-resync')
    expect(settings).toContain('onClick={() => { commit(); onFullResync() }}')
    expect(settings).toContain('disabled={syncBusy}')
    expect(settings).toContain("t('重新全量同步')")
    expect(app).toContain('syncBusy={busy}')
    // The pull is now started through the guarded action, so a rejected call
    // reports a line instead of leaving an unhandled rejection.
    expect(app).toContain("actionGuard.run('全量同步'")
    expect(app).toContain('syncAndFetchPdfs(true)')
    expect(read('src/lib/i18n.ts')).toContain("'重新全量同步'")
  })
})
it('星空偏好单独保存并写到 html，不接管演示的动画开关', () => {
  const hook = read('src/lib/hooks/useConfig.ts')
  expect(hook).toContain('setSkyMode(restoredSkyMode(c.skyMode))')
  expect(hook).toContain('document.documentElement.dataset.skyMode = skyMode')
  expect(hook).not.toContain('skyMotion')
  expect(read('src/components/AppOverlays.tsx')).toContain('writeConfig({ skyMode: next })')
})

describe('following the OS keeps only two palettes', () => {
  it('resolves system against the OS light/dark preference', () => {
    expect(resolveTheme('system', true)).toBe('dark')
    expect(resolveTheme('system', false)).toBe('light')
    expect(resolveTheme(undefined, true)).toBe('dark')
    expect(resolveTheme(undefined, false)).toBe('light')
    expect(resolveTheme('dark', false)).toBe('dark')
    expect(resolveTheme('light', true)).toBe('light')
  })

  it('the renderer follows the OS without writing a third data-theme value', () => {
    const hook = read('src/lib/hooks/useConfig.ts')
    expect(hook).toContain('onSystemTheme(')
    expect(hook).toContain('prefers-color-scheme')
    expect(hook).not.toContain("dataset.theme = 'system'")
    expect([...read('src/styles/base.css').matchAll(/--bg-2:\s*#[0-9a-fA-F]{6};/g)]).toHaveLength(2)
  })

  it('an OS light/dark flip repaints the stored preference, not a cached theme', () => {
    const win = read('electron/main/window.ts')
    expect(win).toContain('applyWindowChrome()')
    expect(win).toContain('theme ?? loadConfig().theme')
    expect(win).not.toContain('currentTheme')
    expect(read('electron/main/desktopIpc.ts')).toContain("nativeTheme.on('updated', pushSystemAppearance)")
  })

  it('the toggle command names the palette it actually switches to', () => {
    expect(read('src/components/Toolbar.tsx')).toContain(
      "p.theme === 'dark' ? t('切到浅色主题') : t('切到深色主题')"
    )
    expect(read('src/lib/hooks/useLibraryPreferences.ts')).toContain("const next = theme === 'light' ? 'dark' : 'light'")
  })

  it('a warm OS accent cannot put warm ink back into the cool palette', () => {
    // Following the OS still covers light/dark and cool accents; a red or
    // orange system colour is ignored so the authored ice-blue stays put.
    expect(read('electron/main/desktopIpc.ts')).toContain('if (r <= b) accent =')
  })
})
