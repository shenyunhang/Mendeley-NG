import { app, clipboard, dialog, ipcMain, shell } from 'electron'
import fs from 'node:fs'
import path from 'node:path'
import { importTokenFrom } from '../mendeley'
import { authorize } from '../auth'
import { resetClient } from '../library'
import { DEFAULT_PDF_DIR, loadConfig, loadLibrarySnapshot, saveConfig } from '../store'
import { getWin } from '../window'
import { canServePdf, isSafeExternalUrl, resolveInside } from '../../../shared/pathPolicy'
import { isPdfImportFileName, type PickedImportFile } from '../../../shared/importFileRules'
import type { LeaveProgress } from '../../../shared/types'

/**
 * The PDF sources an export may copy.
 *
 * `c.from` in export:leave and the `files` handed to export:pdfPlan are
 * renderer-supplied absolute paths. Without a check, a crafted caller could
 * name token.json, a browser profile or any other file on the machine and
 * have fs.copyFileSync copy it into the chosen export folder. A normal export
 * supplies doc.localPdf paths, so a registered attachment (or a file inside
 * pdfDir) is exactly what has to pass. The same canServePdf rule that gates
 * the mendeley:// scheme and pdf:openExternal is reused, so the trust boundary
 * stays in one place.
 */
function libraryPdfGuard(): (p: string) => boolean {
  const cfg = loadConfig()
  const lib = loadLibrarySnapshot()
  const roots = [cfg.pdfDir]
  const knownFiles = (lib?.docs ?? []).map((d) => d.localPdf)
  return (p: string) =>
    typeof p === 'string' && canServePdf({ candidate: p, roots, knownFiles })
}

export function registerSystemIpc(demoMode = false) {
  // The page draws the min/max/close buttons, so it needs a narrow way to
  // drive the native window.  These channels return a boolean rather than
  // handing a BrowserWindow (or any of its methods) across the boundary.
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
  if (demoMode) return // 不向验收窗口开放剪贴板、文件对话框、授权或外部程序。

  // The renderer is a file:// page, where navigator.clipboard is a permission
  // policy away from silently doing nothing.  Going through Electron's own
  // clipboard is deterministic, and it lets the smoke run read back what was
  // copied instead of trusting that a write happened.
  ipcMain.handle('clipboard:write', (_e, text: string) => {
    clipboard.writeText(String(text ?? ''))
    return true
  })
  ipcMain.handle('clipboard:read', () => clipboard.readText())

  ipcMain.handle('dialog:pickPdfDir', async () => {
    if (!getWin()) return null
    const r = await dialog.showOpenDialog(getWin()!, {
      properties: ['openDirectory'],
      defaultPath: loadConfig().pdfDir || DEFAULT_PDF_DIR
    })
    if (r.canceled || !r.filePaths[0]) return null
    const pdfDir = r.filePaths[0]
    saveConfig({ ...loadConfig(), pdfDir })
    return pdfDir
  })

  /**
   * A folder rather than a file, for the one export that writes several of
   * them.  Remembered in the same `exportDir` the single-file exports use, so
   * the next time — of either kind — starts where the last one ended.
   */
  ipcMain.handle('dialog:pickDir', async (_e, title: string) => {
    if (!getWin()) return null
    const cfg = loadConfig()
    const r = await dialog.showOpenDialog(getWin()!, {
      title: title || '选择文件夹',
      properties: ['openDirectory', 'createDirectory'],
      defaultPath: cfg.exportDir || app.getPath('downloads')
    })
    if (r.canceled || !r.filePaths[0]) return null
    const dir = r.filePaths[0]
    // Re-read: anything the reader changed while the dialog was open (theme,
    // font, page budget) must not be rolled back by this stale snapshot.
    saveConfig({ ...loadConfig(), exportDir: dir })
    return dir
  })

  /**
   * What copying the PDFs would actually cost, before anything is copied.
   *
   * Asking "also copy the PDFs?" without a number is asking the reader to
   * guess whether it is forty megabytes or thirty gigabytes, and the wrong
   * guess either fills a disk or leaves them without the files.  Statting a
   * few thousand files is a second or two; being surprised by the size lasts
   * longer.  Files that are no longer where the library thinks they are drop
   * out here, so the number is what will really be written.
   *
   * The target names are made here too, because two papers can easily own the
   * same filename and the second one must not overwrite the first.
   */
  ipcMain.handle('export:pdfPlan', async (_e, files: string[]) => {
    const allowed = libraryPdfGuard()
    const taken = new Map<string, number>()
    const copies: { from: string; to: string }[] = []
    let bytes = 0
    for (const f of files) {
      // Only library PDFs may be planned: a source that is not a registered
      // attachment (or inside pdfDir) is dropped rather than copied.
      if (!allowed(f)) continue
      let size = 0
      try {
        size = fs.statSync(f).size
      } catch {
        continue
      }
      const base = path.basename(f)
      const dot = base.lastIndexOf('.')
      const stem = dot > 0 ? base.slice(0, dot) : base
      const ext = dot > 0 ? base.slice(dot) : ''
      const n = taken.get(base) ?? 0
      taken.set(base, n + 1)
      copies.push({ from: f, to: `pdf/${n ? `${stem}-${n + 1}${ext}` : base}` })
      bytes += size
    }
    return { copies, bytes }
  })

  /**
   * The way out: every kind of data in the library, written in one go.
   *
   * It lives in the main process because it is thousands of files, and a
   * renderer that dies halfway through leaves a half-copied folder behind
   * with no record of how far it got.  Each PDF is copied on its own: one
   * unreadable file is a line in the summary, not the end of the run — the
   * reader is leaving, and "three of your five thousand papers failed" is
   * something they can act on where "nothing was exported" is not.
   */
  ipcMain.handle(
    'export:leave',
    async (
      _e,
      dir: string,
      files: { name: string; text: string }[],
      copies: { from: string; to: string }[]
    ) => {
      const say = (p: LeaveProgress) => getWin()?.webContents.send('leave:progress', p)
      try {
        // Every name below is renderer-supplied.  Joining one straight onto
        // the chosen folder lets `../` or an absolute path write outside it,
        // so resolve every destination first and refuse the whole run if any
        // single name is not inside the folder the reader picked.
        const root = path.resolve(dir)
        const safeFiles = files.map((f) => {
          const abs = resolveInside(root, f?.name)
          if (!abs || typeof f?.text !== 'string') throw new Error(`不安全的导出文件名: ${String(f?.name)}`)
          return { name: f.name, text: f.text, abs }
        })
        const allowed = libraryPdfGuard()
        const safeCopies = copies.map((c) => {
          const abs = resolveInside(root, c?.to)
          if (!abs || typeof c?.from !== 'string') throw new Error(`不安全的 PDF 目标名: ${String(c?.to)}`)
          // The destination is resolved above; the source is checked here.
          // A renderer-supplied `c.from` must be a library PDF, not an
          // arbitrary path the page wants copied into the export folder.
          if (!allowed(c.from)) throw new Error(`不安全的 PDF 源: ${String(c.from)}`)
          return { from: c.from, to: c.to, abs }
        })
        fs.mkdirSync(root, { recursive: true })
        say({ phase: 'files', done: 0, total: safeFiles.length, bytes: 0 })
        for (const f of safeFiles) {
          fs.writeFileSync(f.abs, f.text, 'utf8')
        }
        say({ phase: 'files', done: safeFiles.length, total: safeFiles.length, bytes: 0 })

        const failed: { from: string; error: string }[] = []
        let bytes = 0
        let done = 0
        if (safeCopies.length) {
          fs.mkdirSync(path.join(root, 'pdf'), { recursive: true })
          for (const c of safeCopies) {
            try {
              // A second export to the same folder must not silently replace
              // the PDFs the first one put there.  COPYFILE_EXCL makes the
              // check atomic; on a clash take the next free suffix and use
              // that one path for both the copy and the size that follows.
              const ext = path.extname(c.abs)
              const stem = c.abs.slice(0, c.abs.length - ext.length)
              let to = c.abs
              let suffix = 1
              for (;;) {
                try {
                  fs.copyFileSync(c.from, to, fs.constants.COPYFILE_EXCL)
                  break
                } catch (err) {
                  if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err
                  suffix++
                  to = `${stem}-${suffix}${ext}`
                }
              }
              try {
                bytes += fs.statSync(to).size
              } catch {
                /* the size is only for the progress line */
              }
            } catch (e) {
              failed.push({ from: c.from, error: String(e) })
            }
            done++
            // every fiftieth, plus the last: five thousand sends would cost
            // more than the copying, and nothing in between is worth seeing
            if (done % 50 === 0 || done === safeCopies.length) {
              say({ phase: 'pdf', done, total: safeCopies.length, bytes })
            }
          }
        }
        say({ phase: 'done', done, total: safeCopies.length, bytes })
        return { dir, files: safeFiles.map((f) => f.name), copied: done - failed.length, failed, bytes }
      } catch (e) {
        return { error: String(e) }
      }
    }
  )

  ipcMain.handle('dialog:importToken', async () => {
    if (!getWin()) return null
    const r = await dialog.showOpenDialog(getWin()!, {
      properties: ['openFile'],
      filters: [{ name: 'token.json', extensions: ['json'] }]
    })
    if (r.canceled || !r.filePaths[0]) return null
    try {
      const got = importTokenFrom(r.filePaths[0])
      resetClient(got.path, got.tok)
      return { ok: true }
    } catch (e) {
      return { ok: false, error: String(e) }
    }
  })

  /**
   * The other way to end up with a token, and the one the guide now points
   * at: type the two values from the registration in, sign in once in a
   * window the app opens, and the token is written where the app looks for
   * it.  Kept next to `dialog:importToken` because the two are the same
   * question — how does a token get here — answered two ways.
   */
  ipcMain.handle('auth:authorize', async (_e, clientId: string, clientSecret: string) => {
    try {
      return await authorize(clientId, clientSecret)
    } catch (e) {
      return { ok: false, error: String(e) }
    }
  })

  /**
   * Exports are the one place where a file has to land where the reader said,
   * not wherever the browser keeps downloads: the second export used to arrive
   * as "library (1).bib" and nobody had asked for that.  The folder is
   * remembered so the next export starts where the last one ended.
   *
   * Cancelling is a normal outcome, not a failure — it must not raise a banner.
   */
  ipcMain.handle(
    'dialog:saveText',
    async (_e, name: string, text: string, kind: string, ext: string) => {
      if (!getWin()) return { canceled: true }
      const cfg = loadConfig()
      // Both come from the renderer.  Neither is a path the dialog has to
      // honour: keep only a filename for the starting point and an ordinary
      // alphanumeric suffix for the filter.
      // path.basename on POSIX does not treat `\` as a separator, so a
      // Windows-style name would survive whole as the suggested filename.
      const safeName = path.basename(String(name ?? '').replace(/\\/g, '/')) || 'export.txt'
      const safeExt = /^[a-z0-9]{1,8}$/i.test(String(ext ?? '')) ? String(ext) : 'txt'
      const r = await dialog.showSaveDialog(getWin()!, {
        title: `导出为 ${kind}`,
        defaultPath: path.join(cfg.exportDir || app.getPath('downloads'), safeName),
        filters: [{ name: kind, extensions: [safeExt] }],
        properties: ['showOverwriteConfirmation']
      })
      if (r.canceled || !r.filePath) return { canceled: true }
      try {
        fs.writeFileSync(r.filePath, text, 'utf8')
        saveConfig({ ...loadConfig(), exportDir: path.dirname(r.filePath) })
        return { path: r.filePath }
      } catch (e) {
        return { error: String(e) }
      }
    }
  )

  ipcMain.handle('dialog:openFiles', async () => {
    const referenceFormats = ['bib', 'bibtex', 'ris', 'xml', 'enw', 'txt']
    const r = await dialog.showOpenDialog({
      properties: ['openFile', 'multiSelections'],
      filters: [
        // One dialog for both kinds: a reader often has a .bib and the PDFs
        // it refers to in the same folder. The narrower filters are there so
        // a folder of hundreds of PDFs can still be narrowed to one kind.
        { name: '参考文献与 PDF', extensions: [...referenceFormats, 'pdf'] },
        { name: 'PDF', extensions: ['pdf'] },
        { name: '参考文献', extensions: referenceFormats }
      ]
    })
    if (r.canceled || !r.filePaths.length) return []
    return r.filePaths
      .map((p): PickedImportFile | null => {
        const name = path.basename(p)
        try {
          if (isPdfImportFileName(name)) {
            // A PDF's bytes are the upload. Reading it as UTF-8 would replace
            // every binary stream with replacement characters and the server
            // would receive a corrupt file.
            const raw = fs.readFileSync(p)
            const bytes = raw.buffer.slice(
              raw.byteOffset,
              raw.byteOffset + raw.byteLength
            ) as ArrayBuffer
            return { name, bytes }
          }
          return { name, text: fs.readFileSync(p, 'utf-8') }
        } catch {
          // A file that vanished or cannot be read while the dialog was open
          // must not reject the whole handler: the rest of the picked files
          // still import.
          return null
        }
      })
      .filter((f): f is PickedImportFile => f !== null)
  })

  ipcMain.handle('shell:openExternal', async (_e, url: string) => {
    // Only a web address may reach the OS shell.  A renderer that asked for
    // `file:`, `smb:` or a custom protocol handler must not be able to turn
    // an IPC call into launching something off the local disk.
    if (!isSafeExternalUrl(url)) return { ok: false, error: 'unsupported url scheme' }
    // openExternal is a promise.  Dropping it used to report success even when
    // the OS refused the link, and left the rejection unhandled in the main
    // process; the renderer only ever sees the outcome after it has settled.
    try {
      await shell.openExternal(url)
      return { ok: true }
    } catch (e) {
      return { ok: false, error: String(e) }
    }
  })

  // Sometimes the file itself is the thing to work on: rename it, move it, or
  // read it in an external reader.  Both go through shell rather than child
  // processes, so the file manager and the default PDF handler are the ones the
  // user already chose.
  ipcMain.handle('pdf:reveal', (_e, p: string) => {
    if (!p) return { ok: false, error: 'no path' }
    // The same trust boundary as pdf:openExternal: a renderer-supplied path
    // must not turn "show in folder" into a way to locate an arbitrary file
    // on the machine. Only library PDFs may be revealed.
    const lib = loadLibrarySnapshot()
    const allowed = canServePdf({
      candidate: p,
      roots: [loadConfig().pdfDir],
      knownFiles: (lib?.docs ?? []).map((d) => d.localPdf)
    })
    if (!allowed) return { ok: false, error: 'path is not a library PDF' }
    shell.showItemInFolder(p)
    return { ok: true }
  })

  ipcMain.handle('pdf:openExternal', async (_e, p: string) => {
    if (!p) return { ok: false, error: 'no path' }
    // shell.openPath launches the file with the reader's default program, so
    // this channel must not become a way to run an arbitrary path the page
    // supplied.  The same rule as the mendeley:// protocol applies.
    const lib = loadLibrarySnapshot()
    const allowed = canServePdf({
      candidate: p,
      roots: [loadConfig().pdfDir],
      knownFiles: (lib?.docs ?? []).map((d) => d.localPdf)
    })
    if (!allowed) return { ok: false, error: 'path is not a library PDF' }
    // shell.openPath resolves to '' on success and to an error string on
    // failure; the renderer contract is {ok, error}, not a bare string.
    const err = await shell.openPath(p)
    return err ? { ok: false, error: err } : { ok: true }
  })
}
