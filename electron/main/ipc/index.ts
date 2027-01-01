import { registerDesktopEvents } from '../desktopIpc'
import { initFt } from '../ftops'
import { selectLaunch } from '../launchMode'
import { initUpdater, type UpdateState } from '../updater'
import { registerCitationCountsIpc } from './citationCounts'
import { registerDocsIpc } from './docs'
import { registerFilesIpc, registerFullTextIpc } from './files'
import { registerLibraryIpc } from './library'
import { registerLocalMarksIpc, registerMarksIpc } from './marks'
import { registerRefsIpc } from './refs'
import { registerSystemIpc } from './system'
import { installIpcTiming } from './timing'

// 演示只选择本地子集；完整注册器已包含各自的本地通道，不能再注册一次。
const localOnly = [registerFullTextIpc, registerLocalMarksIpc]
const full = [registerDocsIpc, registerMarksIpc, registerFilesIpc]

export function registerIpc(demoMode: boolean, launch = selectLaunch(demoMode)) {
  if (launch.measure) installIpcTiming()
  registerLibraryIpc(demoMode)
  registerSystemIpc(demoMode)
  registerRefsIpc()
  registerCitationCountsIpc(launch.mode === 'desktop')
  for (const register of demoMode ? localOnly : full) register()
}

// 全文索引先就绪，计时器再包住所有通道，包括更新器和主题快照。
export function installAppIpc(
  launch: ReturnType<typeof selectLaunch>,
  emitUpdate: (state: UpdateState) => void
) {
  const demoMode = launch.mode === 'demo'
  initFt()
  registerIpc(demoMode, launch)
  initUpdater(emitUpdate, demoMode)
  registerDesktopEvents()
}
