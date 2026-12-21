import { ipcMain } from 'electron'
import { loadCitationCounts } from '../citationCounts'
import { refreshCitationCounts, stopCitationRefresh } from '../citationRefresh'
import { getWin } from '../window'

/**
 * The one read channel for the local citation-count table, and the one
 * bounded refresh command. Writing is not a renderer command: the main
 * process records every anonymous answer when `meta:lookup` finishes for a
 * document, or when a full-library refresh asks the same three sources for
 * the papers whose slots are still empty. `citationCounts:changed` tells the
 * window about each accepted answer, and `citationCounts:progress` carries
 * at most twenty beats so a long run does not redraw the window per paper.
 *
 * Registered in demo mode too, so a demo library can draw whatever counts
 * were recorded on this machine.
 */
export function registerCitationCountsIpc() {
  ipcMain.handle('citationCounts:load', async () => loadCitationCounts())
  ipcMain.handle('citationCounts:refresh', async () => refreshCitationCounts({
    onProgress: (progress) => getWin()?.webContents.send('citationCounts:progress', progress),
    onChange: (documentId, entries) => getWin()?.webContents.send(
      'citationCounts:changed', { docId: documentId, entries }
    )
  }))
  ipcMain.handle('citationCounts:refreshStop', async () => ({ ok: stopCitationRefresh() }))
}
