import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'

/** The main-process fixes whose behaviour needs a live Electron window to
 *  observe.  These guards pin the wiring instead of the timing. */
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
const read = (p: string): string =>
  fs.readFileSync(path.join(ROOT, p), 'utf-8').replace(/\r\n/g, '\n')

describe('opening a PDF externally answers the declared contract', () => {
  it('returns {ok,error} and refuses paths outside the library', () => {
    const src = read('electron/main/ipc/system.ts')
    const block = src.slice(src.indexOf("ipcMain.handle('pdf:openExternal'"))
    const handler = block.slice(0, block.indexOf('\n  })'))
    expect(handler).toContain('async (_e, p: string)')
    expect(handler).toContain('canServePdf(')
    expect(handler).toContain('await shell.openPath(p)')
    expect(handler).toContain('{ ok: false, error: err }')
    expect(handler).toContain('{ ok: true }')
    expect(handler).not.toContain('return shell.openPath(p)')
  })
})

describe('the updater cannot quit without an installer', () => {
  it('install is gated on update-downloaded', () => {
    const src = read('electron/main/updater.ts')
    expect(src).toContain('downloaded = true')
    expect(src).toContain('downloaded = false')
    expect(src).toContain('if (!downloaded) return { ok: false }')
  })
})

describe('a finished download asks before it restarts', () => {
  it('main starts the transfer itself and the renderer never restarts on a timer', () => {
    const updater = read('electron/main/updater.ts')
    expect(updater).toContain("autoUpdater.on('update-available'")
    expect(updater).toContain('startDownload()')
    expect(updater).toContain('autoDownload = false')
    expect(updater).toContain('autoInstallOnAppQuit = true')
    const app = read('src/App.tsx')
    expect(app).toContain('<UpdatePrompt')
    expect(app).toContain('showUpdatePrompt')
    expect(app).not.toContain('setTimeout(() => window.api.installUpdate()')
    expect(app).not.toContain('UPDATE_INSTALL_DELAY_MS')
  })
})

describe('a metadata edit does not pay for a second full copy', () => {
  it('saveLibrary reads the watermark through the snapshot, not loadLibrary', () => {
    const src = read('electron/main/store.ts')
    const block = src.slice(src.indexOf('export function saveLibrary('))
    expect(block).toContain('const prev = readLibraryForUpdate()')
    expect(src.slice(src.indexOf('export function readLibraryForUpdate('))).toContain('const snapshot = loadLibrarySnapshot()')
    expect(block).not.toContain('const prev = loadLibrary()')
  })
})

describe('the index and the settings sheet read one budget rule', () => {
  it('initFt uses restoredPageBudget rather than Number()', () => {
    const src = read('electron/main/ftops.ts')
    expect(src).toContain('restoredPageBudget(loadConfig().ftPages)')
    expect(src).not.toContain('Number(loadConfig().ftPages')
  })
})

describe('smoke restores the whole config it was given', () => {
  it('snapshots at the top and puts the whole file back', () => {
    const src = read('electron/main/smoke.ts')
    expect(src).toContain('cfgSnapshot = loadConfig() as unknown as Record<string, unknown>')
    expect(src).toContain('saveConfig(cfgSnapshot as never)')
    expect(src.indexOf('cfgSnapshot = loadConfig()')).toBeLessThan(
      src.indexOf('export async function runSmoke()') + 4000
    )
    expect(src).not.toContain('exportDir: undefined')
  })
})
