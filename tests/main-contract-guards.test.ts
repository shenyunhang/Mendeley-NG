import { readAppSource } from './appSource'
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
    expect(handler).toContain('(await libraryPdfGuard())(p)')
    expect(src).toContain('canServePdf({ candidate: p, roots, knownSet })')
    expect(src).not.toContain('knownFiles: (lib?.docs ?? []).map((d) => d.localPdf)')
    expect(handler).toContain('await shell.openPath(p)')
    expect(handler).toContain('{ ok: false, error: ipcErrorText(err) }')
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
    const app = readAppSource(read)
    expect(app).toContain('<UpdatePrompt')
    expect(app).toContain('showUpdatePrompt')
    expect(app).not.toContain('setTimeout(() => window.api.installUpdate()')
    expect(app).not.toContain('UPDATE_INSTALL_DELAY_MS')
  })
})

describe('the updater IPC surface is one contract', () => {
  it('main registers exactly the updater channels the preload invokes and sends', () => {
    const updater = read('electron/main/updater.ts')
    const preload = read('electron/preload/index.ts')
    /** Both modes of initUpdater register `handle`; `updater:subscribed` is
     *  an `on` in main and a `send` in the preload.  The optional-call form
     *  in demo mode is counted too. */
    const channels = (src: string, owner: string, method: string): string[] =>
      [...src.matchAll(new RegExp(`${owner}\\.${method}\\??\\.?\\('([^']+)'`, 'g'))]
        .map((m) => m[1])
        .filter((c) => c.startsWith('updater:'))
    const registered = [
      ...channels(updater, 'ipcMain', 'handle'),
      ...channels(updater, 'ipcMain', 'on')
    ]
    const used = [
      ...channels(preload, 'ipcRenderer', 'invoke'),
      ...channels(preload, 'ipcRenderer', 'send')
    ]
    expect(new Set(registered)).toEqual(new Set(used))
    expect(new Set(used)).toEqual(new Set([
      'updater:check', 'updater:download', 'updater:install',
      'updater:defer', 'updater:subscribed'
    ]))
    // One registration per channel in each of the two initUpdater branches.
    for (const channel of new Set(used)) {
      expect(registered.filter((c) => c === channel), channel).toHaveLength(2)
    }
  })

  it('replays a whole state snapshot, deduplicates answers and flattens notes', () => {
    const src = read('electron/main/updater.ts')
    expect(src).toContain('let currentState: UpdateState | null = null')
    expect(src).toContain('if (currentState) event.reply(')
    expect(src).toContain('function reportTerminal(')
    expect(src).toContain('function releaseNotesText(')
    expect(src).not.toContain('info.releaseNotes as string')
    expect(src).toContain('if (initialized) return')
  })
})

describe('the update schedule smoke proves its cleanup', () => {
  it('clears the poll on guard timeout and asserts no check after quit', () => {
    const src = read('electron/main/updateScheduleSmoke.ts')
    const guardPath = src.slice(src.indexOf('const guard = setTimeout'), src.indexOf('}, 50)'))
    expect(guardPath).toContain('clearInterval(poll)')
    expect(src).toContain('checks === checksAtQuit')
    expect(src).toContain('current = new Date(current.getTime() + 26 * 60 * 60 * 1000)')
    // The JSON contract the launcher asserts, unchanged.
    const resultAt = src.indexOf('const result: Result')
    const fields = src.slice(resultAt, src.indexOf('if (!out) {', resultAt))
    for (const key of ['ok', 'startupDelayMs', 'startupTriggered', 'resumeTriggered', 'cleanupOnWillQuit']) {
      expect(fields).toContain(key + ':')
    }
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

describe('a settings write does not read the file a third time', () => {
  it('answers with the exact object it just persisted', () => {
    const src = read('electron/main/ipc/library.ts')
    const block = src.slice(
      src.indexOf("ipcMain.handle('config:set'"),
      src.indexOf('ipcMain.handle', src.indexOf("ipcMain.handle('config:set'") + 10)
    )
    expect(block).toContain('const next = { ...cur, ...patch }')
    expect(block).toContain('saveConfig(next)')
    expect(block).toContain('return next')
    expect(block).not.toContain('return loadConfig()')
    expect(block).toContain('const changed = changedConfigKeys(')
    expect(block).toContain('if (changed.includes(\'ftPages\') && typeof patch.ftPages === \'number\') {')
    expect(block).toContain('if (changed.includes(\'theme\') && patch.theme) applyWindowChrome(patch.theme)')
  })
})
