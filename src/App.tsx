import { ignoreFailure, FAILURE } from '../shared/failures'
import { boundedSkipSampleName } from '../shared/skipSample'
import { useOverlayStack } from './lib/hooks/useOverlayStack'
import { I18nProvider } from './lib/i18nContext'
import PdfViewer from './components/PdfViewer'
import { PaneBoundary } from './components/PaneBoundary'
import CopyValueButton from './components/CopyValueButton'
import { useConfig } from './lib/hooks/useConfig'
import { useLibrary } from './lib/hooks/useLibrary'
import { useSelection } from './lib/hooks/useSelection'
import { usePaneWidths } from './lib/hooks/usePaneWidths'
import { clampText } from './lib/textClamp'
import { LIBRARY } from './lib/view'
import { useWindowSession } from './lib/hooks/useWindowSession'
import { useBatchFeedback } from './lib/hooks/useBatchFeedback'
import { usePdfDownloads } from './lib/hooks/usePdfDownloads'
import { useSearchControls } from './lib/hooks/useSearchControls'
import { useReferenceSearch } from './lib/hooks/useReferenceSearch'
import { useAppUpdates } from './lib/hooks/useAppUpdates'
import { useCitationRefresh } from './lib/hooks/useCitationRefresh'
import { useLibraryNotes } from './lib/hooks/useLibraryNotes'
import { useLibraryImport } from './lib/hooks/useLibraryImport'
import { useCatalog } from './lib/hooks/useCatalog'
import { usePaperTabs } from './lib/hooks/usePaperTabs'
import { useSavedPresets } from './lib/hooks/useSavedPresets'
import { useRowNavigation } from './lib/hooks/useRowNavigation'
import { useFolderActions } from './lib/hooks/useFolderActions'
import { useDocumentActions } from './lib/hooks/useDocumentActions'
import { useRestoreActions } from './lib/hooks/useRestoreActions'
import { useLibraryTrash } from './lib/hooks/useLibraryTrash'
import { useBatchEditing } from './lib/hooks/useBatchEditing'
import { useLibraryPreferences } from './lib/hooks/useLibraryPreferences'
import { usePdfRename } from './lib/hooks/usePdfRename'
import { useLibraryExport } from './lib/hooks/useLibraryExport'
import { useDocumentMenu } from './lib/hooks/useDocumentMenu'
import { useDuplicateMerge } from './lib/hooks/useDuplicateMerge'
import { useWindowShortcuts } from './lib/hooks/useWindowShortcuts'
import { useToolbarActions } from './lib/hooks/useToolbarActions'
import { usePaneActions } from './lib/hooks/usePaneActions'
import { AppHeader } from './components/AppHeader'
import { LibrarySidebar } from './components/LibrarySidebar'
import { WorkspaceRoute } from './components/WorkspaceRoute'
import { LibraryList } from './components/LibraryList'
import { OperationProgress } from './components/OperationProgress'
import { CatalogResults } from './components/CatalogResults'
import { ReadingPane } from './components/ReadingPane'
import { AppOverlays } from './components/AppOverlays'

export default function App() {
  // 先读配置，库的启动同步才会采用已保存的偏好。
  const config = useConfig()
  const selection = useSelection()
  const overlays = useOverlayStack()
  const session = useWindowSession(config, selection)
  const { configHydrated, syncOnStart } = config
  const { setErr } = session
  const library = useLibrary(configHydrated && syncOnStart, setErr, (docs) => {
    void downloads.fetchMissingPdfsAfterSync(true, docs)
      .catch((e) => ignoreFailure(FAILURE.startupPdfSync, e))
  })
  const feedback = useBatchFeedback(session)
  const downloads = usePdfDownloads(config, session, library, feedback)
  const searchControls = useSearchControls(config, selection, overlays, session)
  const references = useReferenceSearch(session, searchControls)
  const updates = useAppUpdates(session)
  const citations = useCitationRefresh(session, library, feedback, configHydrated && library.startupReady)
  const annotations = useLibraryNotes(session)
  const imports = useLibraryImport(session, library)
  const catalog = useCatalog({
    config, selection, session, library, searchControls, citations, annotations, imports
  })
  const papers = usePaperTabs(config, selection, session, library, searchControls, catalog)
  const presets = useSavedPresets(config, selection, session, library, feedback, searchControls)
  const rows = useRowNavigation(config, selection, searchControls, catalog, papers)
  const folderActions = useFolderActions(session, library, feedback, searchControls, catalog, rows)
  const details = useDocumentActions(selection, session, library, catalog, folderActions)
  const restore = useRestoreActions(session, library, feedback)
  const trash = useLibraryTrash(selection, session, library, feedback, rows, restore)
  const editing = useBatchEditing(session, library, feedback, rows, details)
  const preferences = useLibraryPreferences(config, session, library, searchControls)
  const layout = usePaneWidths(config)
  const rename = usePdfRename(config, session, library, feedback)
  const exportActions = useLibraryExport(config, session, feedback, annotations, catalog, rows)
  const rowMenu = useDocumentMenu({
    selection, session, feedback, catalog, rows, folderActions, trash, editing, exportActions
  })
  const duplicates = useDuplicateMerge(session, library, feedback, restore)
  useWindowShortcuts({
    config, selection, overlays, session, feedback, searchControls, updates, catalog, papers,
    rows, folderActions, trash, exportActions
  })
  const toolbarActions = useToolbarActions({
    session, downloads, searchControls, citations, annotations, imports, presets, rows, trash,
    preferences, exportActions
  })
  const paneActions = usePaneActions({
    config, overlays, session, library, searchControls, references, annotations, papers,
    trash, duplicates
  })

  const { pdfContinuous } = config
  const { askConfirm, translator, view, setView } = session
  const { toggleSettings } = searchControls
  const { dropping, setDropping, onDrop } = imports
  const { selected, deferredHitQuery } = catalog
  const {
    toggleContinuous, jump, readerLocalPdf, refDocFor, linkDocFor, linkVersion, readerOpenDoc
  } = papers
  const { bodyRef } = layout
  const reader = selected ? (
    <PdfViewer
      doc={selected}
      continuous={pdfContinuous}
      onToggleContinuous={toggleContinuous}
      jumpTo={jump}
      hitQuery={deferredHitQuery}
      confirm={askConfirm}
      onLocalPdf={readerLocalPdf}
      // asked for when a citation is hovered, so a reference that is already
      // on the shelf can be opened from the paper that cites it
      refDoc={refDocFor}
      // and for every link out of the paper, so one that points at a paper
      // already on the shelf opens here instead of in a browser
      linkDoc={linkDocFor}
      linkVersion={linkVersion}
      onOpenDoc={readerOpenDoc}
      onOpenSettings={toggleSettings}
    />
  ) : null

  return (
    <I18nProvider translator={translator}>
      <div
        className={'app' + (dropping ? ' dropping' : '')}
        onDragOver={(e) => {
          e.preventDefault()
          if (dropping) return
          if (!Array.from(e.dataTransfer.types).includes('Files')) return
          setDropping(true)
        }}
        onDragLeave={(e) => {
          // ignore the bubbling leave events fired when crossing child nodes
          if (!e.currentTarget.contains(e.relatedTarget as Node)) setDropping(false)
        }}
        onDrop={onDrop}
      >
        <AppHeader config={config} overlays={overlays} session={session} library={library}
          feedback={feedback} downloads={downloads} searchControls={searchControls} updates={updates}
          citations={citations} imports={imports} catalog={catalog} presets={presets} rows={rows}
          preferences={preferences} exportActions={exportActions} toolbarActions={toolbarActions} />
        {view.kind === 'reader' && selected ? (
          <div className="body reading">
            <div className="pane-head">
              <button className="pane-head-btn" aria-keyshortcuts="Escape" onClick={() => setView(LIBRARY)}>
                {translator('← 回到列表')}
              </button>
              <span className="grow" />
              <span className="badge" title={boundedSkipSampleName(selected.title)}>
                {clampText(selected.title ?? translator('无标题'), 60)}
              </span>
              {selected.title && (
                <CopyValueButton
                  value={selected.title}
                  failure="复制失败"
                  label="复制标题"
                  onErr={setErr}
                />
              )}
            </div>
            <PaneBoundary scope={'reader:' + (selected?.id ?? '')}>{reader}</PaneBoundary>
          </div>
        ) : (
          <div className="body" ref={bodyRef}>
            <div className="library-sky" aria-hidden="true" />
            <LibrarySidebar config={config} session={session} library={library}
              searchControls={searchControls} catalog={catalog} presets={presets}
              folderActions={folderActions} layout={layout} />
            <WorkspaceRoute config={config} selection={selection} session={session} library={library}
              downloads={downloads} searchControls={searchControls} annotations={annotations}
              catalog={catalog} trash={trash} rowMenu={rowMenu} paneActions={paneActions}>
              <LibraryList config={config} selection={selection} session={session}
                downloads={downloads} catalog={catalog} rows={rows} folderActions={folderActions}
                trash={trash} editing={editing} preferences={preferences} rename={rename}
                exportActions={exportActions} toolbarActions={toolbarActions}>
                <OperationProgress overlays={overlays} session={session} feedback={feedback}
                  downloads={downloads} citations={citations} imports={imports} rename={rename}
                  exportActions={exportActions} />
                <CatalogResults config={config} selection={selection} session={session}
                  searchControls={searchControls} references={references} citations={citations}
                  annotations={annotations} catalog={catalog} presets={presets} rows={rows}
                  details={details} rowMenu={rowMenu} paneActions={paneActions} />
              </LibraryList>
            </WorkspaceRoute>
            <ReadingPane selection={selection} session={session} library={library}
              citations={citations} annotations={annotations} catalog={catalog} papers={papers}
              details={details} trash={trash} layout={layout} reader={reader} />
          </div>
        )}
        <AppOverlays config={config} selection={selection} overlays={overlays} session={session}
          library={library} downloads={downloads} searchControls={searchControls} updates={updates}
          editing={editing} preferences={preferences} rename={rename} rowMenu={rowMenu} />
      </div>
    </I18nProvider>
  )
}
