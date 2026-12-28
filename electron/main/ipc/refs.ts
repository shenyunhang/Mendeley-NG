import { ipcMain } from 'electron'
import { buildRefsIndex, cancelRefsBuild, refsStatusAsync, searchRefsAsync } from '../refsindex'
import { getWin } from '../window'
import { safeSend } from '../../../shared/safeSend'
import { ipcErrorText } from '../../../shared/errorAnswer'
import { isWithinLength, MAX_SEARCH_QUERY } from '../../../shared/ipcInputCaps'

/**
 * The references-search channels.  A build reads every local PDF, so it is
 * started on request and pushes its progress while the build invoke stays
 * open behind it; cancel needs its own channel for exactly that reason.
 * Search is driven across event-loop turns like the full-text scan, so a
 * large reference table cannot keep every other channel waiting.
 */
export function registerRefsIpc() {
  ipcMain.handle('refs:build', async () => {
    try {
      // The index build saves its checkpoint in `finally` whatever the
      // window does. A destroyed webContents used to throw out of the
      // progress sink and turn a completed build into { error }.
      return await buildRefsIndex((p) =>
        safeSend(() => getWin()?.webContents.send('refs:progress', p)))
    } catch (e) {
      return { error: ipcErrorText(e) }
    }
  })

  // Stopping has to be its own channel: `refs:build` is held open for the
  // whole run, so a cancel cannot travel on the call it is cancelling.
  ipcMain.handle('refs:cancel', async () => {
    try {
      cancelRefsBuild()
      return await refsStatusAsync()
    } catch (e) {
      return { error: ipcErrorText(e) }
    }
  })

  ipcMain.handle('refs:search', async (_e, q: string) => {
    try {
      // `searchRefsAsync` does have its own query gate, but `ft:search` and
      // `meta:resolve` refuse an over-long query at the IPC door before any
      // normalisation or try/catch. The same answer here keeps the three
      // search entrances on one input domain.
      return isWithinLength(q, MAX_SEARCH_QUERY) ? await searchRefsAsync(q) : []
    } catch (e) {
      return { error: ipcErrorText(e) }
    }
  })

  // The count comes from a multi-megabyte cache plus a stat per local PDF on
  // a cache miss. Awaiting the async path keeps that disk wait off the main
  // thread; a rejection still answers as { error } so the pane can retry.
  ipcMain.handle('refs:status', async () => {
    try {
      return await refsStatusAsync()
    } catch (e) {
      return { error: ipcErrorText(e) }
    }
  })
}
