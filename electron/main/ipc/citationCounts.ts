import { ipcMain } from 'electron'
import { loadCitationCounts } from '../citationCounts'

/**
 * The one read channel for the local citation-count table. Writing is not a
 * renderer command: the main process records every anonymous answer when
 * `meta:lookup` finishes for a document, and `citationCounts:changed` tells
 * the window about them. Registered in demo mode too, so a demo library can
 * draw whatever counts were recorded on this machine.
 */
export function registerCitationCountsIpc() {
  ipcMain.handle('citationCounts:load', async () => loadCitationCounts())
}
