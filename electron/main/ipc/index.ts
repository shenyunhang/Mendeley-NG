import { registerCitationCountsIpc } from './citationCounts'
import { registerDocsIpc } from './docs'
import { registerFilesIpc, registerFullTextIpc } from './files'
import { registerLibraryIpc } from './library'
import { registerLocalMarksIpc, registerMarksIpc } from './marks'
import { registerRefsIpc } from './refs'
import { registerSystemIpc } from './system'
import { installIpcTiming } from './timing'

/**
 * Every channel the renderer can call, registered in one place.
 *
 * They used to be a flat list of forty-odd `ipcMain.handle` calls at the
 * bottom of the entry point, next to the window and the sync — which meant
 * the file that decided what the app does on launch was also the file that
 * answered "what does `doc:patch` do".  Grouped by what they are about, each
 * group is small enough to read, and adding a channel is a question about
 * which group it belongs to rather than where in the list it should go.
 *
 * The order matters once: the full-text index has to be initialised before
 * anything can answer `ft:status`, so `registerIpc` is called after that and
 * not before.
 */
export function registerIpc(demoMode: boolean) {
  // The renderer's longtask observer cannot see a block in this process.
  // Wrapping the channels before any domain registers gives the measurement
  // run a per-channel answer from the main side. An ordinary launch installs
  // nothing.
  if (process.argv.includes('--perf')) installIpcTiming()
  registerLibraryIpc(demoMode)
  registerSystemIpc(demoMode)
  registerRefsIpc()
  registerCitationCountsIpc()
  if (demoMode) {
    // 走真实本地处理器，不注册云端批注、附件下载或元数据查询。
    registerFullTextIpc()
    registerLocalMarksIpc()
    return
  }
  registerDocsIpc()
  registerMarksIpc()
  registerFilesIpc()
}
