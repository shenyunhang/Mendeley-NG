import { useCallback } from 'react'
import { PROJECT_URL } from '../../shared/types'
import AskDialog from './AskDialog'
import ConfirmDialog from './ConfirmDialog'
import StatusBar from './StatusBar'
import Toolbar from './Toolbar'
import UpdatePrompt from './UpdatePrompt'
import { PaneBoundary } from './PaneBoundary'
import CopyValueButton from './CopyValueButton'
import { CHROME_BOUNDARY_SCOPES, paneScope } from '../lib/paneRecovery'
import { updateInstallAnswer } from '../lib/updateAnswer'
import { describeSyncFailure } from '../lib/offline'
import { failureCopyValue } from '../lib/failureCopyValue'
import { friendlyError } from '../lib/actionFailure'
import { runAcknowledgedAction } from '../lib/openAction'
import { runBoundAcknowledgedAction } from '../lib/localAckAnswer'
import type { useConfig } from '../lib/hooks/useConfig'
import type { useOverlayStack } from '../lib/hooks/useOverlayStack'
import type { useWindowSession } from '../lib/hooks/useWindowSession'
import type { useLibrary } from '../lib/hooks/useLibrary'
import type { useBatchFeedback } from '../lib/hooks/useBatchFeedback'
import type { usePdfDownloads } from '../lib/hooks/usePdfDownloads'
import type { useSearchControls } from '../lib/hooks/useSearchControls'
import type { useAppUpdates } from '../lib/hooks/useAppUpdates'
import type { useCitationRefresh } from '../lib/hooks/useCitationRefresh'
import type { useLibraryImport } from '../lib/hooks/useLibraryImport'
import type { useCatalog } from '../lib/hooks/useCatalog'
import type { useSavedPresets } from '../lib/hooks/useSavedPresets'
import type { useRowNavigation } from '../lib/hooks/useRowNavigation'
import type { useLibraryPreferences } from '../lib/hooks/useLibraryPreferences'
import type { useLibraryExport } from '../lib/hooks/useLibraryExport'
import type { useToolbarActions } from '../lib/hooks/useToolbarActions'

const [TOOLBAR_SCOPE, STATUS_SCOPE, DIALOG_SCOPE] = CHROME_BOUNDARY_SCOPES

type Props = {
  config: ReturnType<typeof useConfig>
  overlays: ReturnType<typeof useOverlayStack>
  session: ReturnType<typeof useWindowSession>
  library: ReturnType<typeof useLibrary>
  feedback: ReturnType<typeof useBatchFeedback>
  downloads: ReturnType<typeof usePdfDownloads>
  searchControls: ReturnType<typeof useSearchControls>
  updates: ReturnType<typeof useAppUpdates>
  citations: ReturnType<typeof useCitationRefresh>
  imports: ReturnType<typeof useLibraryImport>
  catalog: ReturnType<typeof useCatalog>
  presets: ReturnType<typeof useSavedPresets>
  rows: ReturnType<typeof useRowNavigation>
  preferences: ReturnType<typeof useLibraryPreferences>
  exportActions: ReturnType<typeof useLibraryExport>
  toolbarActions: ReturnType<typeof useToolbarActions>
}

export function AppHeader(props: Props) {
  const { setTwoLines } = props.catalog
  const { citeStyle, recentSearches, sort, cols, views, fontSize, bumpFont, theme } = props.config
  const { showFilters, setShowFilters, showSort, setShowSort, showCols, setShowCols } = props.overlays
  const {
    err, translator, searchRef, view, setErr, setView, ask, confirm, setAsk, confirmQueue
  } = props.session
  const showColumnPicker = useCallback((open: boolean) => {
    if (open) setTwoLines(false)
    setShowCols(open)
  }, [setTwoLines, setShowCols])
  const { busy, status } = props.library
  const { doUndo, undo, undoing } = props.feedback
  const { syncAndFetchPdfs } = props.downloads
  const {
    toggleSettings, selectView, scope, query, ftQuery, setFtQuery, clearRecentSearches,
    clearSearch, setFtStat, statusReadEpoch, filters, clearFilters, folderId
  } = props.searchControls
  const { upd, showUpdatePrompt, restartUpdate, retryUpdate, deferUpdatePrompt } = props.updates
  const { citationRefreshActive } = props.citations
  const { importMsg, retryImport, importRun, setRetryImport, importPdfFiles, dropping } = props.imports
  const { docs, selected, filtered, deferredQuery, filterCounts } = props.catalog
  const { sortBy, changeCols } = props.presets
  const { target, citationTarget } = props.rows
  const { selectCiteStyle, reattachErrLine, setReattachErrLine, pickDir } = props.preferences
  const { canExportNotes, canExportAnnotations, leaveBusy, saving } = props.exportActions
  const { chrome } = props.toolbarActions
  const syncFailure = err && typeof err !== 'string'
    ? describeSyncFailure(err.reason, docs.length, translator) : null
  // One bounded copy press for every banner, including the sync failure that
  // carries a friendly sentence instead of the raw reason.
  const failureCopyLine = failureCopyValue(err, syncFailure?.text)

  return (
    <>
      {/* One chrome row: the toolbar carries the window identity at its left
          and reserves room for the OS controls at its right. */}
      <PaneBoundary scope={TOOLBAR_SCOPE} compact>
        <Toolbar
          searchRef={searchRef}
          busy={busy}
          onSync={chrome.onSync}
          upd={upd}
          onSettings={toggleSettings}
          onSetup={chrome.onSetup}
          canRead={!!selected?.localPdf}
          onRead={chrome.onRead}
          onImportRefs={chrome.onImportRefs}
          onImportPdfs={chrome.onImportPdfs}
          onImportFiles={chrome.onImportFiles}
          onExportBib={chrome.onExportBib}
          onExportRis={chrome.onExportRis}
          onExportEndnote={chrome.onExportEndnote}
          onExportNotes={chrome.onExportNotes}
          canExportNotes={canExportNotes}
          onExportAnnotations={chrome.onExportAnnotations}
          canExportAnnotations={canExportAnnotations}
          onLeave={chrome.onLeave}
          leaveBusy={leaveBusy}
          exportBusy={saving}
          docs={docs}
          filtered={filtered}
          target={target}
          citationTarget={citationTarget}
          onCopyCitation={chrome.onCopyCitation}
          citeStyle={citeStyle}
          onCiteStyle={selectCiteStyle}
          view={view}
          onView={selectView}
          scope={scope}
          onScope={chrome.onScope}
          query={query}
          searching={deferredQuery !== query}
          onQuery={chrome.onQuery}
          ftQuery={ftQuery}
          onFtQuery={setFtQuery}
          recentSearches={recentSearches}
          onClearRecentSearches={clearRecentSearches}
          onClearSearch={clearSearch}
          onFtStatus={setFtStat}
          statusReadEpoch={statusReadEpoch}
          filters={filters}
          filterCounts={filterCounts}
          onToggleFilter={chrome.onToggleFilter}
          onClearFilters={clearFilters}
          showFilters={showFilters}
          onShowFilters={setShowFilters}
          showSort={showSort}
          onShowSort={setShowSort}
          showCols={showCols}
          onShowCols={showColumnPicker}
          sort={sort}
          onSort={sortBy}
          cols={cols}
          onCols={changeCols}
          views={views}
          onSaveView={chrome.onSaveView}
          onApplyView={chrome.onApplyView}
          onDeleteView={chrome.onDeleteView}
          onUndo={doUndo}
          undoLabel={undo.length ? undo[undo.length - 1].label : null}
          undoing={undoing}
          onNotes={chrome.onNotes}
          onTrash={chrome.onTrash}
          canSaveSearch={!!(query.trim() || folderId || filters.length)}
          onSaveSearch={chrome.onSaveSearch}
          citationRefreshBusy={citationRefreshActive.current}
          onRefreshCitationCounts={chrome.onRefreshCitationCounts}
          onErr={setErr}
          fontSize={fontSize}
          onFont={bumpFont}
          theme={theme}
          onTheme={chrome.onTheme}
          onThemeSystem={chrome.onThemeSystem}
        />
      </PaneBoundary>
      <PaneBoundary scope={STATUS_SCOPE} compact>
        <StatusBar
          upd={upd}
          status={status}
          onRestartUpdate={
            !showUpdatePrompt && upd?.phase === 'downloaded' ? restartUpdate : undefined
          }
          onRetryUpdate={upd?.phase === 'error' ? retryUpdate : undefined}
        />
        {showUpdatePrompt && (
          <UpdatePrompt
            version={upd?.version}
            onLater={deferUpdatePrompt}
            onRestart={() => void runAcknowledgedAction(
              () => updateInstallAnswer(window.api.installUpdate()),
              '安装更新', translator, setErr
            )}
            onChangelog={() => void runBoundAcknowledgedAction(
              () => window.api.openExternal(PROJECT_URL + '/releases'),
              '打开项目主页失败', translator, setErr
            )}
          />
        )}
      </PaneBoundary>

      {err && (
        <div className="err">
          <span className="err-text" role="alert">{typeof err === 'string' ? err : syncFailure?.text}</span>
          {typeof err !== 'string' && (syncFailure?.kind === 'auth' ? (
            <button onClick={() => {
              setView({ kind: 'reauthorize', full: err.full })
              setErr(null)
            }}>{translator('重新授权')}</button>
          ) : (
            <button
              disabled={busy}
              aria-busy={busy}
              onClick={() => void syncAndFetchPdfs(err.full).catch((e) =>
                setErr(friendlyError(e, translator('同步失败'), translator))
              )}
            >
              {translator('重试同步')}
            </button>
          ))}
          {typeof err === 'string' && err === reattachErrLine && (
            <button
              onClick={() => { setReattachErrLine(null); setErr(null); void pickDir() }}
            >
              {translator('改目录')}
            </button>
          )}
          {failureCopyLine !== null && (
            <CopyValueButton
              value={failureCopyLine}
              failure="复制失败"
              label="复制这条提示"
              onErr={setErr}
            />
          )}
          <button
            className="err-close"
            title={translator('关掉这条提示')}
            aria-label={translator('关掉这条提示')}
            onClick={() => { setReattachErrLine(null); setErr(null) }}
          >
            ×
          </button>
        </div>
      )}
      {importMsg && <div className="pdf-msg" role="status" title={importMsg}>{importMsg}</div>}
      {retryImport && !importRun && (
        <div className="import-retry">
          <span role="status">{translator('有 {n} 个文件还没导入', { n: retryImport.length })}</span>
          <button
            className="pane-head-btn"
            title={translator('不用重新找文件，直接再试一次')}
            onClick={() => {
              const sources = retryImport
              setRetryImport(null)
              void importPdfFiles(sources)
            }}
          >
            {translator('重试这些文件')}
          </button>
        </div>
      )}
      {dropping && <div className="drop-veil">{translator('松手即导入 PDF')}</div>}
      <PaneBoundary
        scope={paneScope(DIALOG_SCOPE, ask?.title ?? confirm?.req.title ?? null)}
        compact
        onRetry={() => {
          setAsk(null)
          if (confirm) confirmQueue.current.settle(false)
        }}
      >
        {ask && (
          <AskDialog
            title={ask.title}
            initial={ask.initial}
            onOk={ask.onOk}
            onCancel={() => setAsk(null)}
          />
        )}
        {confirm && (
          <ConfirmDialog
            key={confirm.id}
            title={confirm.req.title}
            body={confirm.req.body}
            vars={confirm.req.vars}
            ok={confirm.req.ok}
            cancel={confirm.req.cancel}
            onOk={() => confirmQueue.current.settle(true)}
            onCancel={() => confirmQueue.current.settle(false)}
          />
        )}
      </PaneBoundary>
    </>
  )
}
