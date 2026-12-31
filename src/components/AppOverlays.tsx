import { isCiteStyle } from '../lib/cite'
import RowMenu from './RowMenu'
import BatchEdit from './BatchEdit'
import Settings from './Settings'
import { PaneBoundary } from './PaneBoundary'
import TouchTooltip from './TouchTooltip'
import { updateDownloadAnswer, updateInstallAnswer } from '../lib/updateAnswer'
import { friendlyError } from '../lib/actionFailure'
import { runAcknowledgedAction } from '../lib/openAction'
import { writeConfig } from '../lib/configWrite'
import type { useConfig } from '../lib/hooks/useConfig'
import type { useSelection } from '../lib/hooks/useSelection'
import type { useOverlayStack } from '../lib/hooks/useOverlayStack'
import type { useWindowSession } from '../lib/hooks/useWindowSession'
import type { useLibrary } from '../lib/hooks/useLibrary'
import type { usePdfDownloads } from '../lib/hooks/usePdfDownloads'
import type { useSearchControls } from '../lib/hooks/useSearchControls'
import type { useAppUpdates } from '../lib/hooks/useAppUpdates'
import type { useBatchEditing } from '../lib/hooks/useBatchEditing'
import type { useLibraryPreferences } from '../lib/hooks/useLibraryPreferences'
import type { usePdfRename } from '../lib/hooks/usePdfRename'
import type { useDocumentMenu } from '../lib/hooks/useDocumentMenu'

type Props = {
  config: ReturnType<typeof useConfig>
  selection: ReturnType<typeof useSelection>
  overlays: ReturnType<typeof useOverlayStack>
  session: ReturnType<typeof useWindowSession>
  library: ReturnType<typeof useLibrary>
  downloads: ReturnType<typeof usePdfDownloads>
  searchControls: ReturnType<typeof useSearchControls>
  updates: ReturnType<typeof useAppUpdates>
  editing: ReturnType<typeof useBatchEditing>
  preferences: ReturnType<typeof useLibraryPreferences>
  rename: ReturnType<typeof usePdfRename>
  rowMenu: ReturnType<typeof useDocumentMenu>
}

export function AppOverlays(props: Props) {
  const {
    theme, skyMode, language, fontSize, pdfDir, nameTemplate, citeStyle, syncOnStart,
    syncPdfsOnSync, ftPages, setTheme, setSkyMode, bumpFont, setCiteStyle, setSyncOnStart,
    setSyncPdfsOnSync
  } = props.config
  const { multi } = props.selection
  const { settings, setSec, setSettings, setSetSec } = props.overlays
  const { setErr, actionGuard, viewRef, translator } = props.session
  const { busy, version } = props.library
  const { dlStop, dlPending, syncAndFetchPdfs } = props.downloads
  const { ftStat } = props.searchControls
  const { upd, retryUpdate } = props.updates
  const { batchEdit, setBatchEdit, applyBatchEdit } = props.editing
  const { changeLanguage, pickDir, changeFtPages } = props.preferences
  const { askNameTemplate } = props.rename
  const { menu, menuHead, menuList, headLabel, rowMenuItems, setMenu } = props.rowMenu

  return (
    <>
      {settings && (
        <PaneBoundary scope="settings">
          <Settings
            theme={theme}
            skyMode={skyMode}
            language={language}
            fontSize={fontSize}
            pdfDir={pdfDir}
            nameTemplate={nameTemplate}
            citeStyle={citeStyle}
            syncOnStart={syncOnStart}
            syncPdfsOnSync={syncPdfsOnSync}
            syncBusy={busy}
            ft={ftStat}
            ftPages={ftPages}
            version={version}
            focus={setSec}
            upd={upd}
            onErr={setErr}
            onCheckUpdate={retryUpdate}
            onDownloadUpdate={() => void actionGuard.attempt('下载更新', async () => {
              const from = viewRef.current.read()
              const r = await updateDownloadAnswer(window.api.downloadUpdate())
              if (!viewRef.current.still(from)) return
              if (r?.error) setErr(friendlyError(r.error, translator('下载更新'), translator))
            })}
            onInstallUpdate={() => {
              const from = viewRef.current.read()
              void runAcknowledgedAction(
                () => updateInstallAnswer(window.api.installUpdate()),
                '安装更新', translator,
                (line) => { if (viewRef.current.still(from)) setErr(line) }
              )
            }}
            onClose={() => {
              setSettings(false)
              setSetSec(null)
            }}
            onTheme={(t) => {
              setTheme(t)
              void writeConfig({ theme: t })
            }}
            onSkyMode={(next) => {
              setSkyMode(next)
              void writeConfig({ skyMode: next })
            }}
            onLanguage={changeLanguage}
            onFont={(n) => bumpFont(n - fontSize)}
            onPickPdfDir={() => void pickDir()}
            onNameTemplate={() => {
              setSettings(false)
              setSetSec(null)
              askNameTemplate()
            }}
            onCiteStyle={(s) => {
              if (!isCiteStyle(s)) return
              setCiteStyle(s)
              void writeConfig({ citeStyle: s })
            }}
            onSyncOnStart={(v) => {
              setSyncOnStart(v)
              void writeConfig({ syncOnStart: v })
            }}
            onSyncPdfsOnSync={(v) => {
              setSyncPdfsOnSync(v)
              if (!v) {
                dlStop.current = true
                dlPending.current.clear()
              }
              void writeConfig({ syncPdfsOnSync: v })
            }}
            onFullResync={() => {
              // The status line is where a pull reports itself, and the sheet
              // would cover it: leave the sheet before the full pull starts.
              setSettings(false)
              setSetSec(null)
              void actionGuard.run('全量同步', async () => { await syncAndFetchPdfs(true) })
            }}
            onFtPages={(n) => void changeFtPages(n)}
          />
        </PaneBoundary>
      )}
      {batchEdit && (
        <BatchEdit
          count={multi.length}
          onClose={() => setBatchEdit(false)}
          onApply={applyBatchEdit}
        />
      )}
      <TouchTooltip />
      {menu && (
        <RowMenu
          key={`${menu.docId}:${menu.x}:${menu.y}`}
          x={menu.x}
          y={menu.y}
          head={menuHead}
          headLabel={menuList.length > 1 ? undefined : headLabel}
          items={rowMenuItems}
          onClose={() => setMenu(null)}
        />
      )}
    </>
  )
}
