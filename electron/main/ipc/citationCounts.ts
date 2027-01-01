import { ipcMain } from 'electron'
import { loadCitationCounts } from '../citationCounts'
import { refreshCitationCounts, stopCitationRefresh } from '../citationRefresh'
import { getWin } from '../window'
import { safeSend } from '../../../shared/safeSend'

/**
 * The one read channel for the local citation-count table, and the one
 * bounded refresh command. Writing is not a renderer command: the main
 * process records every anonymous answer when `meta:lookup` finishes for a
 * document, or when a full-library refresh asks the same three sources for
 * the papers whose slots are still empty. `citationCounts:changed` tells the
 * window about each accepted answer, one message per write batch during a
 * refresh and one message for a details-pane lookup; `citationCounts:progress`
 * carries at most twenty beats so a long run does not redraw the window per
 * paper either.
 *
 * The process (not a React mount) owns the startup claim. A reloaded or
 * reopened window must not repeat a stopped run. Demo data never goes online.
 */
export function registerCitationCountsIpc(desktop: boolean) {
  let started = false
  ipcMain.handle('citationCounts:load', async () => loadCitationCounts())
  ipcMain.handle('citationCounts:refresh', async (_event, reason?: 'startup') => {
    if (!desktop || (reason === 'startup' && started)) {
      return { done: 0, total: 0, recorded: 0, failed: 0, stopped: false }
    }
    // A manual pass that beat the startup read also satisfies this launch.
    started = true
    return refreshCitationCounts({
      // Closing a window must not turn a successful write into a failure.
      onProgress: (progress) => safeSend(
        () => getWin()?.webContents.send('citationCounts:progress', progress)
      ),
      onChanges: (changes) => safeSend(
        () => getWin()?.webContents.send('citationCounts:changed', { changes })
      )
    })
  })
  ipcMain.handle('citationCounts:refreshStop', async () => ({ ok: stopCitationRefresh() }))
}
