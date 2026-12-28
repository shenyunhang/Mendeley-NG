import { app, ipcMain } from 'electron'
import { findToken } from '../mendeley'
import { sync } from '../library'
import { configFallback, loadConfig, readLibraryForUpdate, readLibraryForUpdateAsync, saveConfig } from '../store'
import { setFullTextPages } from '../fulltext'
import { applyWindowChrome, status } from '../window'
import { installAppMenu } from '../menu'
import { safeConfigPatch } from '../../../shared/pathPolicy'
import { changedConfigKeys } from '../../../shared/configWriteGate'
import { restoreConfigAnswer } from '../../../shared/configRead'
import { ipcErrorText } from '../../../shared/errorAnswer'
import type { AppConfig } from '../../../shared/types'

export function registerLibraryIpc(demoMode: boolean) {
  // The first invoke of every start, and the only one whose whole answer is
  // the library. Reading it on libuv keeps a cold twelve-megabyte parse from
  // sitting in front of the config, version, notes, reading and annotation
  // reads that arrive in the same frame. The renderer's timeout is still its
  // own failure line; this removes the main-thread stall it could not undo.
  ipcMain.handle('library:load', async () => {
    try {
      return await readLibraryForUpdateAsync()
    } catch (e) {
      return { error: ipcErrorText(e) }
    }
  })

  // A truthy non-boolean `full` would turn an incremental pull into a full
  // one: thousands of pages, a whole-library PDF match and a 12 MB rewrite.
  ipcMain.handle('library:sync', async (_e, rawFull?: unknown) => {
    const full = rawFull === true
    if (demoMode) {
      // The demo must answer the same { docs, folders } shape as a real sync
      // (not Library | null) and close the progress phase, or the toolbar
      // sits at "syncing" for the whole screenshot run.
      const lib = readLibraryForUpdate()
      const docs = lib?.docs ?? []
      const folders = lib?.folders ?? []
      status({
        phase: 'done',
        done: docs.length,
        total: docs.length,
        message: '演示模式',
        summary: {
          kind: 'demo', docs: docs.length, folders: folders.length, trash: 0
        }
      })
      return { docs, folders }
    }
    try {
      return await sync(full)
    } catch (e) {
      // The same string crosses two boundaries: the reply and the one status
      // push whose message is built from an exception. Both get the one cap.
      const msg = ipcErrorText(e)
      status({ phase: 'error', done: 0, total: 0, message: msg })
      return { error: msg }
    }
  })

  // 假装已登录会触发启动时的批注同步；有合成书库不等于有凭证。
  ipcMain.handle('library:hasToken', () => !demoMode && !!findToken())

  ipcMain.handle('app:version', () => app.getVersion())

  // The main process keeps its tolerant read; the renderer gets the same
  // whitelist and value shapes the write path already enforces, so one bad
  // key cannot abort hydration and then be written back as defaults.
  ipcMain.handle('config:get', () => restoreConfigAnswer(loadConfig(), configFallback()))
  ipcMain.handle('config:set', (_e, c: Partial<AppConfig>) => {
    // Types stop at the process boundary.  A merge of an unchecked object
    // used to let any key, any value type and any length persist forever, and
    // a hand-edited `pdfDir: 123` was enough to make path.join throw inside a
    // handler.  Only declared keys with the shape they declare are merged.
    const patch = safeConfigPatch(c)
    // Merging onto the tolerant read would persist the corrupt key again on
    // this write. Use the same cleaned answer the renderer was hydrated from.
    const cur = restoreConfigAnswer(loadConfig(), configFallback())
    const next = { ...cur, ...patch }
    // Which keys actually moved is one bounded comparison of the patch, not
    // of the whole config. `saveConfig` answers the disk half of the same
    // question with the file it has to read anyway; a patch that replays the
    // current value therefore costs neither a rename nor these two side
    // effects, and the answer handed back is still the config on disk.
    const changed = changedConfigKeys(cur as unknown as Record<string, unknown>, patch)
    saveConfig(next)
    // The full-text page budget lives in the index, not just in the config: it
    // has to take effect the moment it is written, or the index on disk keeps
    // describing a corpus nobody is asking about any more.
    if (changed.includes('ftPages') && typeof patch.ftPages === 'number') {
      setFullTextPages(patch.ftPages)
    }
    // A theme write also recolours the pre-render window background; the
    // in-page window buttons follow the CSS palette on their own.
    if (changed.includes('theme') && patch.theme) applyWindowChrome(patch.theme)
    // The hidden role menu is part of the interface too. A language switch
    // used to leave 「文件 / 编辑 / 视图 / 窗口」 on an otherwise English
    // window; rebuilding keeps the accelerators and only changes the labels.
    if (changed.includes('language') && patch.language) installAppMenu(patch.language)
    // This is exactly the object that was just written. Reading the file
    // again here cost a third synchronous parse on every theme switch, font
    // step, column drag and settled search, and could only hand back the
    // same value the write had.
    return next
  })
}
