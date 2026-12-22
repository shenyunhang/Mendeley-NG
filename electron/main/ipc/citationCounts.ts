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
 * Registered in demo mode too, so a demo library can draw whatever counts
 * were recorded on this machine.
 */
export function registerCitationCountsIpc() {
  ipcMain.handle('citationCounts:load', async () => loadCitationCounts())
  ipcMain.handle('citationCounts:refresh', async () => refreshCitationCounts({
    // This run can last minutes, so closing the window mid-run is ordinary.
    // A destroyed webContents must not turn an accepted, already written
    // answer into a reported failure. See shared/safeSend.ts.
    onProgress: (progress) => safeSend(
      () => getWin()?.webContents.send('citationCounts:progress', progress)
    ),
    onChanges: (changes) => safeSend(
      () => getWin()?.webContents.send(
        'citationCounts:changed', { changes }
      )
    )
  }))
  ipcMain.handle('citationCounts:refreshStop', async () => ({ ok: stopCitationRefresh() }))
}
