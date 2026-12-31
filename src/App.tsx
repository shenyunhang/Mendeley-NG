import {
  isPdfImportFileName,
  limitPickedFilePaths,
  MAX_IMPORT_TEXT_ENTRIES,
  MAX_PICKED_FILES,
  MAX_PICKED_TOTAL_BYTES,
  pickedFileByteCap,
  pickedSizeVerdict,
  splitPickedImportFiles,
  type PickedImportPdf
} from '../shared/importFileRules'
import { parseAny, type Entry } from './lib/import'
import { ignoreFailure, reportFailure, setFailureSink, FAILURE } from '../shared/failures'
import { isComposingKey } from './lib/compositionKey'
import { useCallback, useDeferredValue, useEffect, useMemo, useRef, useState, useSyncExternalStore,
  type Dispatch, type SetStateAction } from 'react'
import { DocumentNotes } from './lib/documentNotes'
import type {
  Annotation,
  Doc,
  Library,
  FtStatus,
  RefHit,
  SavedSearch,
  SavedView,
  UpdateState,
  CitationCountsTable,
  CitationRefreshProgress
} from '../shared/types'
import {
  AUTH_CANCELLED_MESSAGE,
  AUTH_TIMEOUT_MESSAGE,
  DEFAULT_PDF_TEMPLATE,
  MAX_SAVED_SEARCHES,
  MAX_SAVED_VIEWS,
  PROJECT_URL
} from '../shared/types'
import { clampFullTextPages, formatFullTextPageBudget } from '../shared/fullTextPages'
import { boundedSkipSampleName } from '../shared/skipSample'
import {
  isImportPdfSizeAllowed,
  isImportPdfTooLargeError,
  MAX_IMPORT_PDF_BYTES
} from '../shared/ipcInputCaps'
import { folderForOpenedDoc } from './lib/folderForDoc'
import { createBatchGate } from './lib/batchGate'
import { runBatch } from './lib/batch'
import { applyRestoredDocs, RESTORE_FLUSH_EVERY, shouldFlushRestores } from './lib/restoreBatch'
import {
  RESTORE_PROGRESS,
  ROLLBACK_FAILED_LINE,
  ROLLBACK_REASON_LINE,
  rollbackFailedVars,
  rollbackSummary
} from './lib/rollbackBatch'
import { BATCH_PROGRESS_STEPS, DOWNLOAD_FLUSH_EVERY, DOWNLOAD_LANES, STARTUP_DOWNLOAD_LANES } from './lib/budgets'
import { fieldOf, mergeMissingFields } from './lib/mergeFields'
import { useOverlayStack } from './lib/hooks/useOverlayStack'
import { createSavedCountCounter } from './lib/savedCounts'
import { createFolderCountCounter } from './lib/folderCounts'
import { createDocumentIndexCache } from './lib/documentIndexes'
import { createCitationCountValuesCache } from './lib/citationCountValues'
import { createThemeAnswer } from './lib/themeAnswer'
import { applyCitationCountChanges } from '../shared/citationCountsChanged'
import { readImportBytes, runBoundCancel, boundedLocalRead } from './lib/boundedLocalRead'
import { SHORTCUT_ACCESSIBLE_KEYS } from './lib/shortcutHelp'
import { annotationPages } from './lib/annotationPages'
import { createPressClaim } from './lib/pressClaim'
import { rowMenuFacts } from './lib/rowMenuFacts'
import { rowMenuDisabledHint } from './lib/rowMenuHints'
import { createLibrarySearchAnswerCache } from './lib/librarySearchAnswer'
import { savedSearchScopeOr, savedSearchScopeOwnsFullText } from '../shared/savedSearchScope'
import { makeTranslator, translate } from './lib/i18n'
import { I18nProvider } from './lib/i18nContext'
import type { Language } from '../shared/types'
import {
  isMetadataScope,
  normaliseQuery,
  type SearchScope
} from './lib/searchScope'
import { createHayCache } from './lib/haystacks'
import { succeededIds, succeededRows } from './lib/batchOutcome'
import { withoutIgnoredGroup } from './lib/ignoredGroups'
import { createViewGeneration } from './lib/viewGeneration'
import { ftStatusReadMayPublish, ftStatusReadMayReportFailure } from './lib/ftStatusRead'
import FolderTree from './components/FolderTree'
import TrashView from './components/TrashView'
import TrashedDocPanel from './components/TrashedDocPanel'
import DupesView from './components/DupesView'
import ImportView from './components/ImportView'
import AddByIdView from './components/AddByIdView'
import AskDialog from './components/AskDialog'
import ConfirmDialog from './components/ConfirmDialog'
import DocTable from './components/DocTable'
import SearchResults from './components/SearchResults'
import MenuButton, { type MenuItem } from './components/MenuButton'
import FullTextView from './components/FullTextView'
import RefsView from './components/RefsView'
import {
  SORT_DEFAULT_DIR,
  normaliseCols,
  type ColKey,
  type SortKey
} from './lib/columns'
import { createLibraryOrderCache } from './lib/libraryOrder'
import {
  DEFAULT_LEFT_W, DEFAULT_RIGHT_PCT, LEFT_MAX, LEFT_MIN, RIGHT_MAX, RIGHT_MIN,
  rightPaneVisible
} from './lib/panes'
import {
  nextActivePaper,
  paperTabFocusId,
  openPaperConfigFor,
  paperEntry,
  pinPaper,
  removePaper,
  restoreOpenPapers,
  upsertPaper,
  type OpenPaper
} from './lib/openPapers'
import { createActionDeadline } from './lib/actionDeadline'
import { downloadRunBudgetMs } from './lib/downloadRunBudget'
import { paperForDoubleClick } from './lib/doubleClickRead'
import { isClaimedFocus, isTreeRowFocus, isTypingFocus, modalOwnsKeys } from './lib/keyboardScope'
import {
  ALL_HAVE_PDF_MESSAGE_VISIBLE_MS,
  ANNOTATION_REFRESH_DEBOUNCE_MS,
  BATCH_CLEAN_MESSAGE_VISIBLE_MS,
  BATCH_FAILED_MESSAGE_VISIBLE_MS,
  CITATION_COPIED_MESSAGE_VISIBLE_MS,
  COLUMN_WIDTH_PERSIST_DEBOUNCE_MS,
  DOWNLOAD_STOPPED_MESSAGE_VISIBLE_MS,
  FOLDER_NOOP_MESSAGE_VISIBLE_MS,
  IMPORT_FINISHED_MESSAGE_VISIBLE_MS,
  IPC_CLOUD_ACTION_TIMEOUT_MS,
  IPC_LOCAL_WRITE_TIMEOUT_MS,
  IPC_PDF_DOWNLOAD_TIMEOUT_MS,
  IPC_STATUS_TIMEOUT_MS,
  OPEN_PAPERS_PERSIST_DEBOUNCE_MS,
  RENAME_RESULT_MESSAGE_VISIBLE_MS,
  REFERENCE_SEARCH_DEBOUNCE_MS
} from './lib/timing'
import {
  FILTER_LABEL,
  FILTER_TEST,
  LIST_FILTERS,
  type ListFilter
} from './lib/filters'
import { formatCitation, isCiteStyle, type CiteStyle } from './lib/cite'
import DetailsPanel from './components/DetailsPanel'
import PdfViewer from './components/PdfViewer'
import RowMenu, { type RowMenuItem } from './components/RowMenu'
import NotesView from './components/NotesView'
import BatchEdit, { type BatchOp } from './components/BatchEdit'
import Settings from './components/Settings'
import SetupGuide from './components/SetupGuide'
import Splitter from './components/Splitter'
import StatusBar from './components/StatusBar'
import Toolbar from './components/Toolbar'
import UpdatePrompt from './components/UpdatePrompt'
import { PaneBoundary } from './components/PaneBoundary'
import CopyValueButton from './components/CopyValueButton'
import TouchTooltip from './components/TouchTooltip'
import { CHROME_BOUNDARY_SCOPES, paneScope } from './lib/paneRecovery'
import { updateIdleDelayMs } from './lib/updateText'
import { updateCheckAnswer, updateDownloadAnswer, updateInstallAnswer } from './lib/updateAnswer'
import { createUpdateStatePublisher } from './lib/updateStatePush'
import { createExportRunLife } from './lib/exportRunLife'
import { extractIds } from './lib/pdfmeta'
import { buildTree, byName } from './lib/tree'
import { docForRef, docForUrl, idIndexVersion } from './lib/refly'
import { createRefIndexCache } from './lib/refIndexCache'
import { useConfig } from './lib/hooks/useConfig'
import { useFullText } from './lib/hooks/useFullText'
import { useUndo } from './lib/hooks/useUndo'
import { useLibrary } from './lib/hooks/useLibrary'
import { describeSyncFailure, libraryStartView, type ManualSyncError } from './lib/offline'
import { failureCopyValue } from './lib/failureCopyValue'
import { describeActionFailure, failureDetail, friendlyError } from './lib/actionFailure'
import { runAcknowledgedAction } from './lib/openAction'
import { localAckAnswer, runBoundAcknowledgedAction } from './lib/localAckAnswer'
import { runStoppableBatch } from './lib/stoppableBatch'
import {
  IMPORT_PDF_FLUSH_EVERY,
  IMPORT_PDF_LANES,
  formatFileNames,
  progressEvery,
  retryableImportPdfFiles,
  summarizeImportAnswers,
  type ImportPdfAnswer,
  type ImportPdfSource
} from './lib/importPdfBatch'
import { raceWithTimeout, unresponsiveIpcError } from './lib/ipcTimeout'
import { cloudActionAnswer } from './lib/actionAnswer'
import {
  missingPdfNeedsSnapshot,
  readMissingPdfLibrary,
  shouldReportMissingPdfReadFailure
} from './lib/missingPdfAnswer'
import { createRunProgressPublisher } from './lib/runProgressPush'
import { citationRefreshBudgetMs } from './lib/citationRefreshBudget'
import { applyReattachAnswer } from './lib/reattachAnswer'
import { applyRestoreAnswer } from './lib/restoreAnswer'
import { userDialogAnswer } from './lib/dialogAnswer'
import {
  authorizeDecision,
  authorizeShouldShowLine,
  authorizeShouldSync
} from './lib/authorizeAnswer'
import { createTokenAnswerScope, tokenAnswerIntent } from './lib/tokenAnswer'
import { createAnswerSurface } from './lib/answerScope'
import { createSelectionScope, selectionAnswer } from './lib/selectionScope'
import { createFolderPressEpoch } from './lib/folderAnswer'
import { applyMergeDupesAnswer } from './lib/mergeAnswer'
import { applyDetailsAnswer } from '../shared/detailsAnswer'
import { filterDocumentAnswer, libraryDocsAnswer, mapDocumentAnswer, mapDocumentSetAnswer } from '../shared/documentAnswers'
import { addFolderId, removeFolderId } from '../shared/folderMembership'
import { applyFolderAnswer, libraryWithFolderAnswer } from '../shared/folderPatchAnswer'
import { createProgressWatch, REFS_BUILD_STALL_MS } from './lib/progressWatch'
import { createRefsProgressPublisher, refsBuildOutcome, refsProgressIsCurrent } from './lib/refsBuildAnswer'
import { parallelInOrder } from './lib/parallelInOrder'
import { shouldPublishProgress } from '../shared/progressSteps'
import type { DupeGroup } from './lib/dupes'
import { MERGE_TRASH_LANES, mergeTrashOutcome, type TrashVerdict } from './lib/mergeTrash'
import { boundedCloudFollowUp } from './lib/cloudFollowUp'
import { renameBudgetMs, type RenameProgress } from '../shared/renamePlan'
import { readAnnotationTable } from './lib/annotationRead'
import { createAnnotationAnswerEpoch } from './lib/annotationAnswer'
import { createNotesPaneSnapshot, notesPaneAnswer } from './lib/notesPaneAnswer'
import { editAnnotations } from './lib/editAnnotations'
import { replaceScopedRows } from './lib/scopedAnnotationAnswer'
import { resolveSelected, stepIndex, toggleRowSelection } from './lib/selectedDoc'
import type { RowMenuAnchor } from './lib/contextMenuKey'
import { describeLookupFailure, lookupWithTimeout } from './lib/localLookupTimeout'
import { documentDoi } from './lib/documentSourceLinks'
import { createConfirmQueue, type ConfirmRequest, type Queued as QueuedConfirm } from './lib/confirmQueue'
import { createActionGuard } from './lib/actionGuard'
import { useSelection } from './lib/hooks/useSelection'
import { usePaneWidths } from './lib/hooks/usePaneWidths'
import { usePersistAfterMount } from './lib/hooks/usePersistAfterMount'
import { setConfigWriteReporter, writeConfig } from './lib/configWrite'
import { useExport } from './lib/hooks/useExport'
import { EXPORT_BUSY_TITLE, EXPORT_FORMAT_LABEL, exportFormatTitle } from './lib/exportFormatTitles'
import { clampTail, clampText } from './lib/textClamp'
import { useFlashMessage } from './lib/hooks/useFlashMessage'
import { copyReceiptAfter } from './lib/copyReceipt'
import { rememberRecentSearch, RECENT_SEARCH_SETTLE_MS } from './lib/recentSearches'
import { LIBRARY, viewAfterReadingToggle, type View } from './lib/view'
import { leaveViewEffects, libraryKeysActive, listKeysHaveOwner, viewOwnsEscape } from './lib/viewKeys'


/**
 * The haystack rule now lives in src/lib/searchScope.ts, where the scope can
 * narrow it. `all` is byte-for-byte what this inline function used to build,
 * so saved searches and the filter counts keep answering the same question.
 */
/** A stable empty array keeps every `useMemo` that depends on `docs` from
 *  being invalidated on each render before the library has loaded. `?? []`
 *  allocates a fresh array every time, which is enough to make the haystacks,
 *  the sort keys and the whole search recompute for no reason. */
const EMPTY_LIBRARY_DOCS: Doc[] = []
/** One stable empty list for a selection with no folder membership. */
const NO_FOLDER_IDS: string[] = []

/** Whole sentence for the unsaved-notes banner, so both languages can name
 *  the same failure and the callback can clear either wording. */
const NOTES_UNSAVED = '文献 {id} 的笔记未保存。草稿仍在本窗口，可在该文献的详情中重试。'

/** The three chrome-level boundaries. A bad updater object, an odd folder
 *  name or a malformed question used to unmount the entire React tree; these
 *  keep the failure inside the strip that owns it. */
const [TOOLBAR_SCOPE, STATUS_SCOPE, DIALOG_SCOPE] = CHROME_BOUNDARY_SCOPES

/** One rule for "these documents really landed in the cloud". The identifier
 *  pane and the import preview used to carry byte-identical inline arrows,
 *  and an inline arrow is exactly what stops `memo` from holding on a
 *  progress tick. A module-level rule has one identity for both. */
function appendCreated(
  created: Doc[],
  setLib: Dispatch<SetStateAction<Library | null>>
): void {
  if (created.length) setLib((l) => (l ? { ...l, docs: [...l.docs, ...created] } : l))
}

export default function App() {
  const [folderId, setFolderId] = useState<string | null>(null)
  /**
   * F2 asks for the rename box on the selected folder.  The counter is what
   * makes a second press a second request: with the id alone, pressing F2
   * again after dismissing the box would leave the state unchanged and the
   * box would not come back.
   */
  const [renameReq, setRenameReq] = useState<{ id: string; n: number } | null>(null)
  const [query, setQuery] = useState('')
  /** What the search box may look at. One value for the whole window, so the
   *  toolbar selector and the middle pane can never disagree about it. */
  const [scope, setScope] = useState<SearchScope>('all')
  /** References are read from the tail of each PDF in the main process. This
   *  list is a view of that index, not of the in-memory haystack. */
  const [refsHits, setRefsHits] = useState<RefHit[]>([])
  /** A debounce plus an IPC round trip is long enough for "not found" to
   *  flash on every keystroke. Say what is happening instead of answering a
   *  question that has not been asked yet. */
  const [refsSearching, setRefsSearching] = useState(false)
  const [refsBuilding, setRefsBuilding] = useState(false)
  /** A stopped build is not a failed one. The panel offers to continue from
   *  the papers already read instead of pretending nothing happened. */
  const [refsStopped, setRefsStopped] = useState(false)
  const [refsStopping, setRefsStopping] = useState(false)
  /** The cancel channel's own synchronous claim: `refsStopping` is committed
   *  after the press, and `paneLive` hands the delegate to a memoised panel. */
  const refsStopClaim = useRef(createPressClaim())
  /** Retry also owns one outstanding status read: its button is in a banner
   *  with no busy state, so two presses in one frame read the same closure. */
  const refsRetryClaim = useRef(createPressClaim())
  const [refsProgress, setRefsProgress] = useState<{ done: number; total: number } | null>(null)
  const [refsStatus, setRefsStatus] = useState<{ indexed: number; total: number } | null>(null)
  const [refsError, setRefsError] = useState<string | null>(null)
  /** The technical text stays one hover away, never in the visible line. */
  const [refsErrorDetail, setRefsErrorDetail] = useState<string | null>(null)
  /** Retry asks the debounced lookup for the same word again. */
  const [refsRetry, setRefsRetry] = useState(0)
  const { selId, setSelId, pinned, setPinned, multi, setMulti, lastIdx } = useSelection()
  const [rightTab, setRightTab] = useState<'pdf' | 'details'>('details')
  /** The last pane the reader chose, read when a new paper is opened so the
   *  choice carries over to the next reference. A ref keeps `openPaper`
   *  stable across tab switches instead of rebuilding every caller's props. */
  const rightTabRef = useRef(rightTab)
  rightTabRef.current = rightTab
  /** One tab per paper opened from a hit, a link or a list. The pane still
   *  renders a single reader; the tabs are what stop a new paper from
   *  closing the one already on screen. */
  const [openPapers, setOpenPapers] = useState<OpenPaper[]>([])
  const jumpNonce = useRef(0)
  const [err, setErr] = useState<string | ManualSyncError | null>(null)
  /** The PDF-folder failure is the one plain string whose next step is a
   *  press on `pickDir`, not a trip through the settings menu. Keeping the
   *  exact line means a later, unrelated error cannot inherit its button. */
  const [reattachErrLine, setReattachErrLine] = useState<string | null>(null)
  const [upd, setUpd] = useState<UpdateState | null>(null)
  /** Download progress is one integer percent per chunk. A percent the status
   *  line cannot show yet is not worth an App-wide render; every other kind of
   *  update state still is. The publisher remembers only what reached React. */
  const updateStatePublisher = useRef(createUpdateStatePublisher())
  /** Only "已是最新版本" retires on its own; see lib/updateText.ts. */
  const updateIdleTimer = useRef<number | null>(null)
  /** The version whose restart question was put aside with 稍后.  Keyed by
   *  version rather than a bool: a second, newer update has to ask again,
   *  while the first installer stays staged either way. */
  const [updateDeferredFor, setUpdateDeferredFor] = useState<string | null>(null)
  const readyVersion = upd?.phase === 'downloaded' ? (upd.version ?? '') : null
  const showUpdatePrompt = readyVersion !== null && updateDeferredFor !== readyVersion
  /** Escape and 稍后 are the same answer, so they must go through the same
   *  path: renderer state alone would be lost when macOS closes the window
   *  while the app and its staged installer stay alive. */
  const deferUpdatePrompt = useCallback(() => {
    setUpdateDeferredFor(readyVersion)
    // The main process answers `{ ok: false }` when there is no staged
    // installer. A bare `void` used to hide that and any rejected IPC too.
    void runBoundAcknowledgedAction(
      () => window.api.deferUpdate(),
      '稍后安装',
      translatorRef.current,
      setErr
    )
  }, [readyVersion])
  // What the middle of the window is.  Six separate pieces of state used to
  // decide that between them, and the one that was non-null won, which meant
  // every new screen had to be slotted into a chain of ternaries and given a
  // precedence against screens it had nothing to do with.  See lib/view.ts.
  const [view, setView] = useState<View>(LIBRARY)
  /** An async open (trash / notes) must not drag the reader back to a view
   *  they have already left. Checked against the view that was on screen
   *  when the request started, not against a stale closure. */
  const viewRef = useRef(createViewGeneration(view.kind))
  viewRef.current.set(view.kind)
  /** Bin actions own one global error banner. Successes already use a
   *  functional `setView` to stay in the bin, but failures used to write the
   *  banner unconditionally: a delete that timed out behind a confirmation
   *  box raised 这条还留在回收站里 on the reader or the settings sheet. */
  const trashAnswerScope = useRef(createAnswerSurface(view.kind))
  trashAnswerScope.current.observe(view.kind, view.kind === 'trash')
  /** The row a details action started under. Updated during render, so a
   *  promise resolving in the commit that switched papers cannot walk past
   *  the guard. See lib/selectionScope.ts. */
  const selScope = useRef(createSelectionScope())
  /** The pane bounds its own wait, but the folder invoke in App cannot be
   *  cancelled. A press that times out there unlocks the chips, so only the
   *  latest press on the same paper-and-folder pair may write its row edit. */
  const folderPressEpoch = useRef(createFolderPressEpoch())
  selScope.current.switchTo(selId)
  // first, because the library decides whether to start a sync on from
  // `syncOnStart` and cannot be asked twice
  const {
    pdfDir,
    setPdfDir,
    saved,
    setSaved,
    recentSearches,
    setRecentSearches,
    views,
    setViews,
    cols,
    setCols,
    sort,
    setSort,
    colWidths,
    setColWidths,
    nameTemplate,
    setNameTemplate,
    citeStyle,
    setCiteStyle,
    dupeIgnores,
    setDupeIgnores,
    syncOnStart,
    setSyncOnStart,
    syncPdfsOnSync,
    setSyncPdfsOnSync,
    ftPages,
    setFtPages,
    leftW,
    setLeftW,
    rightPct,
    setRightPct,
    theme,
    setTheme,
    skyMode,
    setSkyMode,
    pdfContinuous,
    setPdfContinuous,
    language,
    setLanguage,
    fontSize,
    bumpFont,
    configHydrated,
    restoredOpenPapers
  } = useConfig()
  /** Inbound citation counts live in their own local table, not on `Doc`,
   *  keyed by source so the three anonymous answers stay distinct. A count
   *  is recorded when the details pane finishes a metadata lookup; without
   *  that lookup the column says '—' rather than inventing a zero. */
  const [citationCounts, setCitationCounts] = useState<CitationCountsTable>({})
  /** The full-library refresh owns its own bar, outside the action gate: the
   *  run writes only the local counts table and can last several minutes. */
  const [citationRefreshRun, setCitationRefreshRun] = useState<CitationRefreshProgress | null>(null)
  const [citationRefreshStopping, setCitationRefreshStopping] = useState(false)
  const citationRefreshActive = useRef(false)
  /** The stop press has the same same-frame window as every other cancel
   *  channel; the in-flight slot above protects the *start* of a refresh,
   *  not the stop invoke. */
  const citationStopClaim = useRef(createPressClaim())
  /** The bar's receiving-end publisher: the main process already quantises
   *  its pushes, but a duplicate or a restarted beat is still a fresh object
   *  that repaints the whole window for a number nobody can act on. */
  const citationProgress = useRef(createRunProgressPublisher())
  /** The column and the citation-count sort need numbers only. One source
   *  is chosen by the shared priority rule; their identity must stay still
   *  between unrelated App renders. A cache compares the values so a push
   *  that changed only a lower-priority source cannot re-sort the library. */
  const countValuesCache = useMemo(() => createCitationCountValuesCache(), [])
  const citationCountValues = useMemo(
    () => countValuesCache.values(citationCounts),
    [citationCounts, countValuesCache]
  )
  /** One translator for the whole window. App owns it so the root component
   *  can translate its own labels without sitting below its own provider;
   *  children receive the same one through context. Declared before anything
   *  that reports a failure, so an early effect can name its action in the
   *  reader's language too. The ref is for a listener installed once. */
  const translator = useMemo(() => makeTranslator(language), [language])
  const translatorRef = useRef(translator)
  translatorRef.current = translator
  /** A rejected promise outside the guarded actions used to disappear into
   *  the console: the window stayed healthy, but the reader got no sign that
   *  the press had done nothing. Say it once in the shared dismissible banner;
   *  the raw rejection is console-only, so no Node or API text reaches the UI. */
  useEffect(() => {
    const onRejection = (e: PromiseRejectionEvent) => {
      console.error('[mendeley-ng] unhandled rejection:', e.reason)
      setErr(translator('有个操作没能完成，文献库没有改动。可以再试一次；如果反复出现，重启窗口即可。'))
    }
    window.addEventListener('unhandledrejection', onRejection)
    return () => window.removeEventListener('unhandledrejection', onRejection)
  }, [translator])
  const {
    lib,
    setLib,
    folders,
    setFolders,
    status,
    busy,
    hasToken,
    version,
    sync: doSync,
    markToken,
    cachePhase,
    retryLocalRead,
    refreshLibraryFromCache
  } = useLibrary(configHydrated && syncOnStart, setErr, (docs) => {
    // The quiet launch pull honours the same switch as a manual one. Any
    // failure is best effort: the cached library is already on screen.
    // The pull already holds the rows it wrote; passing them on avoids a
    // second full-library IPC read on the cold-start path.
    void fetchMissingPdfsAfterSync(true, docs)
      .catch((e) => ignoreFailure(FAILURE.startupPdfSync, e))
  })
  const [filters, setFilters] = useState<ListFilter[]>([])
  const toggleFilter = (k: ListFilter) =>
    setFilters((f) => (f.includes(k) ? f.filter((x) => x !== k) : [...f, k]))
  // The cards and the sheet live together because one Esc press may close only
  // the topmost one. The order is a pure rule in overlayStack.ts; the hook
  // owns the state and the event, the app still owns what happens afterwards.
  const {
    showFilters,
    setShowFilters,
    showSort,
    setShowSort,
    showCols,
    setShowCols,
    settings,
    setSettings,
    setSec,
    setSetSec,
    closeTopOnEscape
  } = useOverlayStack()
  const [activeSearch, setActiveSearch] = useState<string | null>(null)
  const [ask, setAsk] = useState<{
    title: string
    initial: string
    onOk: (v: string) => void
  } | null>(null)
  /**
   * One confirmation box for the whole app, served through a promise so that
   * the caller reads the way it used to with `confirm()`:
   * `if (!(await confirm({ ... }))) return`.
   *
   * Every destructive action routes through it rather than through
   * `window.confirm`, which does not follow the theme, cannot say whether the
   * thing can be undone, and cannot be tested — the smoke run had to stub it
   * to always refuse, so the paths behind it were never exercised.
   */
  const [confirm, setConfirm] = useState<QueuedConfirm<ConfirmRequest> | null>(null)
  /**
   * A second destructive action used to overwrite the one box on screen and
   * drop the first caller's `resolve`, hanging that `await` forever. The box
   * is still single; requests wait their turn in `createConfirmQueue`.
   */
  const confirmQueue = useRef(createConfirmQueue<ConfirmRequest>(setConfirm))
  const askConfirm = useCallback((req: ConfirmRequest) => confirmQueue.current.ask(req), [])
  // Thirteen destructive chains `await askConfirm`. If the tree goes away
  // while a box is open (HMR, StrictMode remount, window close), `clear()`
  // refuses every outstanding question so those promises and the App state
  // they close over can be collected instead of hanging forever.
  useEffect(() => () => confirmQueue.current.clear(), [])
  // 未操作时优先展示本地库；已接入账号的空库仍保留原来的同步引导。
  const [showSetup, setShowSetup] = useState<boolean | null>(null)
  /** The guide's own token picker can resolve after the guide was dismissed
   *  or after a round trip through the reader. Its answer starts a cloud sync
   *  and raises a global banner, so both are refused when the surface that
   *  opened the dialog is no longer the one on screen. */
  const tokenScope = useRef(createTokenAnswerScope(view.kind))
  tokenScope.current.observe(view.kind, showSetup === true || view.kind === 'reauthorize')
  /** An index command that rejects is a pressed button with no answer. The
   *  progress subscription still owns the index state; this only puts one
   *  actionable line on screen in the current interface language, with the
   *  raw Node/pdf.js text kept for the console. */
  const reportIndexFailure = useCallback((e: unknown) => {
    console.warn('[mendeley-ng] full-text index command failed', failureDetail(e))
    const tr = translatorRef.current
    setErr(friendlyError(e, tr('索引操作失败'), tr))
  }, [])
  const {
    ftQuery,
    setFtQuery,
    ftHits,
    ftSearching,
    ftError,
    retrySearch,
    ftStat,
    setFtStat,
    statusReadEpoch,
    build: buildIndex,
    canceling: ftStopping,
    cancel: cancelIndex,
    clear: clearIndex
    // the panel is searched only while it is the one on screen, and that is
    // the view's answer to give, not the search's
  } = useFullText(view.kind === 'fulltext', reportIndexFailure)

  /**
   * Remember a search once the reader has stopped typing, not on every
   * keystroke. The same box serves both field search and PDF-body search, so
   * its value is the term to keep. A ref carries the current list into the
   * timer: the effect is deliberately not re-run by a history change, and a
   * stale closure would otherwise overwrite the last term with the first.
   */
  const recentSearchesRef = useRef(recentSearches)
  recentSearchesRef.current = recentSearches
  /** The key listener is rebuilt only when `view.kind` changes. Scope changes
   *  the middle pane without changing the view, so the current value rides
   *  along in a ref rather than re-registering a window listener. */
  const scopeRef = useRef(scope)
  scopeRef.current = scope
  /** Scope is a render value, but an answer that outlives a trip out of the
   *  references pane and back must not be treated as belonging to this
   *  visit. `createAnswerSurface` advances on every change of value. */
  const refsAnswerScope = useRef(createAnswerSurface(scope))
  refsAnswerScope.current.observe(scope, true)
  const recentTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  useEffect(() => {
    if (!configHydrated) return
    const term = (view.kind === 'fulltext' ? ftQuery : query).trim()
    const timer = setTimeout(() => {
      recentTimerRef.current = null
      const previous = recentSearchesRef.current
      const next = rememberRecentSearch(previous, term)
      if (next.length === previous.length && next.every((s, i) => s === previous[i])) return
      recentSearchesRef.current = next
      setRecentSearches(next)
      void writeConfig({ recentSearches: next })
    }, RECENT_SEARCH_SETTLE_MS)
    recentTimerRef.current = timer
    return () => {
      clearTimeout(timer)
      if (recentTimerRef.current === timer) recentTimerRef.current = null
    }
  }, [configHydrated, view.kind, query, ftQuery, setRecentSearches])

  /** References are indexed on demand. The first pass reads the last pages of
   *  every local PDF, so it reports progress instead of blocking an invoke. */
  const refsBuildRef = useRef(false)
  /** The progress subscription is installed once, so the build's heartbeat
   *  reaches it through a ref. Only the run that is actually waiting on the
   *  invoke owns the slot; `finally` gives it back. */
  const refsBeatRef = useRef<(() => void) | null>(null)
  /** The step budget needs the last beat the window actually painted: a new
   *  run's first counts, a changed total and a restart are whole answers,
   *  not numbers to quantise. See lib/refsBuildAnswer.ts. */
  const refsProgressPublisher = useRef(createRefsProgressPublisher())
  /** Every references fault is one actionable sentence in the current
   *  language. The raw Node/pdf.js text goes to the console and the tooltip;
   *  showing it as `String(e)` made a broken index read like a broken app. */
  const reportRefsFailure = useCallback((e: unknown, whatKey: string) => {
    console.warn('[mendeley-ng] references:', whatKey, failureDetail(e))
    setRefsErrorDetail(failureDetail(e))
    const tr = translatorRef.current
    setRefsError(describeLookupFailure(e, tr(whatKey), tr))
  }, [])
  /** An Electron invoke has no timeout of its own. A status read that never
   *  answers used to leave the references pane on 正在读取索引状态… forever,
   *  with the only advice being to close and reopen the pane — which sends
   *  the same call into the same stall. A ceiling turns "never" into the
   *  normal failure banner, which already carries the retry button. */
  const readRefsStatus = useCallback(
    () => raceWithTimeout(window.api.refsStatus(), IPC_STATUS_TIMEOUT_MS),
    []
  )
  /** The full-text status has the same ceiling on every entry. Two of those
   *  entries (the scope selector and the empty-state shortcut) used to read
   *  it with no clock and put failures in the console only, so a lost
   *  channel left `ftStat === null`: the panel claimed "还没有索引。" and
   *  offered to clear an index that was in fact perfectly good. One shared
   *  reader gives all of them a visible, dismissible line and a retry.
   *
   *  The generation is claimed when the read *starts*, and every real status
   *  publication observes it, so a slow read cannot overwrite the progress
   *  of a build that began while it was in flight. The view gate is only for
   *  the answer of the three pane doors; the Settings refresh opts out of it
   *  explicitly, because changing the page budget from Settings voids the
   *  index and the status bar must learn that without opening the pane. */
  const readFtStatus = useCallback(async (
    options?: { outsideView?: boolean }
  ): Promise<FtStatus | null> => {
    const mine = statusReadEpoch.claim()
    try {
      // `ftStatus` reads the local index, not a cloud endpoint; the neutral
      // ceiling keeps the failure banner from pointing at the connection.
      const answer = await raceWithTimeout(
        window.api.ftStatus(), IPC_STATUS_TIMEOUT_MS,
        () => unresponsiveIpcError(IPC_STATUS_TIMEOUT_MS)
      )
      return ftStatusReadMayPublish(
        statusReadEpoch.isCurrent(mine),
        viewRef.current.view() === 'fulltext',
        !!options?.outsideView
      ) ? answer : null
    } catch (e) {
      console.warn('[ft] status unavailable', failureDetail(e))
      if (!ftStatusReadMayReportFailure(viewRef.current.view() === 'fulltext')) return null
      const tr = translatorRef.current
      setErr(friendlyError(e, tr('索引状态读取失败'), tr))
      return null
    }
  }, [statusReadEpoch])
  const buildRefs = useCallback(async () => {
    // Two entries into the scope, or a second press of 建索引, must not start
    // a second build. The main process has its own gate, but without this one
    // the first response would clear the progress bar while the other ran.
    if (refsBuildRef.current) return
    refsBuildRef.current = true
    refsProgressPublisher.current.reset()
    setRefsBuilding(true)
    setRefsStopped(false)
    setRefsError(null)
    setRefsErrorDetail(null)
    // A build is allowed to take minutes, but not to go quiet. A lost channel
    // or a main process stuck behind a locked file used to leave 索引中 N%
    // and a disabled 建索引 button on screen forever, with no error line and
    // therefore no retry. The heartbeat turns "never" into the normal fault
    // path without putting a fixed ceiling on a healthy long library.
    const watch = createProgressWatch(REFS_BUILD_STALL_MS)
    refsBeatRef.current = watch.beat
    try {
      const r = await Promise.race([window.api.buildRefsIndex(), watch.expired])
      // The build walks every local PDF and can take minutes. Leaving the
      // references scope in that time must not leave an error line or a
      // status belonging to the previous visit on the next screen.
      if (scopeRef.current !== 'references') return
      if ('error' in r) {
        reportRefsFailure(r.error, '建索引失败')
      } else if (refsBuildOutcome(r) === 'busy') {
        // The heartbeat gave up on the first run but the main process is
        // still walking PDFs behind its own gate. Reading the status here
        // would clear the bar and let the pane say the run finished. Say the
        // truth instead; 重试 reads the status again once it has wound down.
        setRefsErrorDetail(null)
        setRefsError(translatorRef.current('上一次索引还在收尾，稍后点「重试」再读一次。'))
      } else {
        if (r.cancelled) setRefsStopped(true)
        const s = await readRefsStatus()
        if (scopeRef.current !== 'references') return
        if (!('error' in s)) setRefsStatus(s)
        else reportRefsFailure(s.error, '参考文献索引状态读取失败')
      }
    } catch (e) {
      // A stall means the renderer stopped waiting, not that the main process
      // stopped working. Raise its cancel flag so the remaining PDFs are not
      // read into an index that no progress bar is following; the prefix that
      // was already read is still saved by the build's own finally.
      if (watch.stalled()) {
        // The reader has already been told the run stopped; only the main
        // process still needs its flag. A lost cancel channel must not leave
        // that pass running with no second chance to stop it.
        void runBoundCancel(() => window.api.cancelRefsIndex(), (cancelError: unknown) => {
          console.warn('[mendeley-ng] references: cancel after stall', failureDetail(cancelError))
        })
      }
      if (scopeRef.current !== 'references') return
      // A quiet run is not a network problem and not a broken PDF: say what
      // stopped so the retry button reads as the obvious next step.
      reportRefsFailure(e, watch.stalled() ? '建索引停住了' : '建索引失败')
    } finally {
      // The build can take minutes. The same scope that refuses a late
      // error line above must refuse the late status of that visit too, or
      // the next entry into the pane loses its busy flag and progress bar.
      watch.stop()
      refsBeatRef.current = null
      refsBuildRef.current = false
      if (scopeRef.current !== 'references') return
      setRefsBuilding(false)
      setRefsStopping(false)
      setRefsProgress(null)
    }
  }, [reportRefsFailure, readRefsStatus])

  /** Stop the background build without discarding its prefix. The status
   *  answer of the cancel channel is the same shape as `refs:status`, so one
   *  read covers both the click and the counter update. */
  const cancelRefsBuild = useCallback(async () => {
    if (refsStopping) return
    if (!refsStopClaim.current.claim()) return
    const from = refsAnswerScope.current.read()
    setRefsStopping(true)
    try {
      // A lost channel here used to leave 「正在停止…」 disabled for the rest
      // of the run, with `if (refsStopping) return` refusing every later
      // press. The channel only raises a flag, so its timeout is local and
      // must not tell the reader to check the network.
      const s = await raceWithTimeout(
        window.api.cancelRefsIndex(),
        IPC_STATUS_TIMEOUT_MS,
        () => unresponsiveIpcError(IPC_STATUS_TIMEOUT_MS)
      )
      // This was the only entry in the references cluster without a scope
      // door. Its failure line is global and entering the pane does not clear
      // it, so 停止索引失败 used to greet the next visit to the pane even
      // though the cancel had nothing to say about that visit.
      if (!refsAnswerScope.current.mayReport(from)) return
      if ('error' in s) reportRefsFailure(s.error, '停止索引失败')
      else setRefsStatus(s)
    } catch (e) {
      if (!refsAnswerScope.current.mayReport(from)) return
      reportRefsFailure(e, '停止索引失败')
    } finally {
      // The claim is a gate, not a state write: release before the scope
      // door, or the next visit's stop press is refused for the rest of the
      // window. The visible flag still belongs to the visit that pressed it.
      refsStopClaim.current.release()
      // The cancel channel has its own timeout. A late answer from a visit
      // that ended must not clear 「正在停止…」 on the next one.
      if (!refsAnswerScope.current.mayReport(from)) return
      setRefsStopping(false)
    }
  }, [refsStopping, reportRefsFailure])

  /** Retry is offered on the panel itself: leaving the scope and coming back
   *  is not an answer a reader should have to discover. It refreshes the
   *  status and lets the query effect ask for its word again. */
  const retryRefs = useCallback(() => {
    if (!refsRetryClaim.current.claim()) return
    // Leaving the references pane and coming back does not change the word
    // `scope`, so the old value comparison could not tell the two visits
    // apart. The answer surface does: a late status from the first visit
    // must not overwrite the new visit's progress or start a whole rebuild.
    const from = refsAnswerScope.current.read()
    setRefsError(null)
    setRefsErrorDetail(null)
    setRefsRetry((n) => n + 1)
    void readRefsStatus().then((s) => {
      if (!refsAnswerScope.current.mayReport(from)) return
      if ('error' in s) {
        reportRefsFailure(s.error, '参考文献索引状态读取失败')
        return
      }
      setRefsStatus(s)
      if (s.indexed === 0 && s.total > 0) void buildRefs()
    }).catch((e: unknown) => {
      if (refsAnswerScope.current.mayReport(from)) {
        reportRefsFailure(e, '参考文献索引状态读取失败')
      }
    }).finally(() => {
      refsRetryClaim.current.release()
    })
  }, [buildRefs, readRefsStatus, reportRefsFailure])

  useEffect(() => window.api.onRefsProgress((p) => {
    // A late beat from a run the renderer gave up on must not re-render the
    // whole window every 200 ms with no progress bar on screen, nor re-arm
    // the heartbeat that `finally` already retired.
    if (!refsProgressIsCurrent(refsBuildRef.current, scopeRef.current)) return
    // The heartbeat needs every beat; the window does not. A 200 ms push over
    // a minutes-long build used to re-render the whole App thousands of times
    // for a percentage no one can read at that speed. The shared step budget
    // caps the writes while still publishing the last count.
    if (refsProgressPublisher.current.shouldPublish(p)) setRefsProgress(p)
    refsBeatRef.current?.()
  }), [])

  useEffect(() => {
    if (scope !== 'references') return
    // A new visit to the pane starts with a clean fault line. The two error
    // setters were only cleared by 建索引 and 重试, so an answer that had
    // escaped its scope used to stay on screen for every later visit.
    setRefsError(null)
    setRefsErrorDetail(null)
    let live = true
    void readRefsStatus()
      .then((s) => {
        if (!live) return
        if ('error' in s) {
          reportRefsFailure(s.error, '参考文献索引状态读取失败')
          return
        }
        setRefsStatus(s)
        if (s.indexed === 0 && s.total > 0) void buildRefs()
      })
      .catch((e: unknown) => {
        // A rejected invoke is a fault too, not an empty index. Without this
        // the panel keeps stale hits and never says anything is wrong.
        if (live) reportRefsFailure(e, '参考文献索引状态读取失败')
      })
    return () => {
      live = false
    }
  }, [scope, buildRefs, readRefsStatus, reportRefsFailure])

  // A references scope owns the library pane only. Every other view is
  // reached through its own setView call, so the selector is reset here
  // instead of hunting down each of those call sites.
  useEffect(() => {
    if (scope === 'references' && view.kind !== 'library') setScope('all')
  }, [scope, view.kind])

  // Debounced: a references lookup goes through IPC, and starting one for
  // every keystroke would leave answers arriving out of order.
  useEffect(() => {
    if (scope !== 'references') {
      setRefsHits([])
      setRefsSearching(false)
      return
    }
    const q = normaliseQuery(query)
    // A single character is a normal Chinese search, not a typo. The IPC
    // side uses the same floor; keep them in step.
    if (q.length < 1) {
      setRefsHits([])
      setRefsSearching(false)
      return
    }
    // Clearing the timer only stops a request that has not been sent. One
    // already in flight can still come back after the word has changed, so
    // each response is checked against the query that asked for it.
    let live = true
    setRefsSearching(true)
    const t = setTimeout(() => {
      // The pane holds `refsSearching` until this settles. A ceiling turns a
      // channel that never answers into the ordinary failure banner, which
      // already carries the retry button, instead of a permanent "正在查找…".
      void lookupWithTimeout(window.api.searchRefs(q))
        .then((r) => {
          if (!live || normaliseQuery(query) !== q) return
          setRefsSearching(false)
          // An IPC failure is a fault, not an empty answer. Turning the error
          // object into [] made a broken index look like "not in the library".
          if (!Array.isArray(r)) {
            reportRefsFailure('error' in r ? r.error : null, '参考文献查询失败')
            return
          }
          setRefsError(null)
          setRefsErrorDetail(null)
          setRefsHits(r)
        })
        .catch((e: unknown) => {
          // clearTimeout cannot recall an invoke that was already sent, so
          // check the word again here before writing anything to the panel.
          if (live && normaliseQuery(query) === q) {
            setRefsSearching(false)
            reportRefsFailure(e, '参考文献查询失败')
          }
        })
    }, REFERENCE_SEARCH_DEBOUNCE_MS)
    return () => {
      live = false
      clearTimeout(t)
    }
  }, [scope, query, refsRetry, reportRefsFailure])

  /** Page to open the reader at.  The nonce re-triggers a jump to the same
   *  page on the same document, which a bare number could not. */
  const [jump, setJump] = useState<{ page: number; nonce: number } | null>(null)
  /** The open row menu, positioned where the right click landed. */
  const [menu, setMenu] = useState<{ x: number; y: number; docId: string } | null>(null)
  const [batchEdit, setBatchEdit] = useState(false)
  /** The notes store is created once, so its failure callback cannot close
   *  over a translator from the first render: an English interface used to
   *  get this banner in Chinese, and switching language left the old banner
   *  behind. A ref answers the current language; clearing recognises both
   *  wordings so a saved draft cannot leave a stale line on screen. */
  const notesTranslator = useRef(translator)
  notesTranslator.current = translator
  const [notes] = useState(() => new DocumentNotes(window.api, (id, saved) => {
    const message = notesTranslator.current(NOTES_UNSAVED, { id })
    setErr((current) => {
      if (!saved) return message
      const shown = [translate('zh', NOTES_UNSAVED, { id }), translate('en', NOTES_UNSAVED, { id })]
      return typeof current === 'string' && shown.includes(current) ? null : current
    })
  }))
  const noteMap = useSyncExternalStore(notes.subscribe, notes.savedNotes)
  const loadNotes = useCallback(() => {
    void notes.load().catch((e) => ignoreFailure(FAILURE.notesOptional, e))
  }, [notes])
  /** 磁盘上的笔记可能被另一个窗口或用户在外部改动，窗口重新获得焦点时
   *  重读已落盘快照；正在编辑、待写和写失败的草稿不会被覆盖。 */
  const reloadNotes = useCallback(() => {
    void notes.reload().catch((e) => ignoreFailure(FAILURE.notesOptional, e))
  }, [notes])
  /** Highlights and their notes, held only so the export menu can tell
   *  whether there is anything to carry.  The reader writes them on its own,
   *  so the export itself reads the store again instead of trusting this.
   *  The copy is kept current by the store's change signal: without it, the
   *  first highlight drawn in a fresh library left the menu disabled with a
   *  tooltip saying there were no marks at all. */
  const [anns, setAnns] = useState<Annotation[]>([])
  const annRefreshTimer = useRef<number | null>(null)
  /** `annotations:load` has no cancellation. Four doors start a read (the
   *  mount read, this coalesced refresh, `openNotes`, and the re-read after a
   *  delete that may or may not have landed), and their answers can arrive in
   *  any order. Claiming a generation when the read starts makes the newest
   *  read the only one allowed to write this snapshot; `invalidate` on unmount
   *  blocks every pending answer at once. */
  const annEpoch = useRef(createAnnotationAnswerEpoch())
  /** The rows the newest read published, outside React's commit order: an
   *  older read that opens the notes pane must not hand it a stale table. */
  const annsLive = useRef(createNotesPaneSnapshot<Annotation>([]))
  const refreshAnns = useCallback(() => {
    // A burst of writes is one answer, not one read per mark. The signal
    // carries no rows so a coalesced read always sees the newest table.
    if (annRefreshTimer.current !== null) return
    annRefreshTimer.current = window.setTimeout(() => {
      annRefreshTimer.current = null
      const mine = annEpoch.current.claim()
      void readAnnotationTable()
        .then((a) => { if (annEpoch.current.isCurrent(mine)) setAnns(annsLive.current.publish(a ?? [])) })
        .catch((e) => ignoreFailure(FAILURE.annotationCacheOptional, e))
    }, ANNOTATION_REFRESH_DEBOUNCE_MS)
  }, [])
  /** One delete at a time: saveAnnotations rewrites the whole table, so an
   *  overlapping delete would put the row the first one removed back. */
  const [deletingAnn, setDeletingAnn] = useState(false)
  /** A ref, not just state: two presses in the same frame share the render's
   *  closure, and the confirm queue would let the second one through. */
  const deletingAnnRef = useRef(false)
  const searchRef = useRef<HTMLInputElement>(null)
  // The two cards that hang off the bar are placed against these, not against
  // their own parents: the bar may scroll sideways, and a box that scrolls on
  // one axis clips on the other.
  // the keydown listener is installed once, so it has to reach the undo stack
  // through a ref rather than closing over a stale one
  /** Same reason, for the table navigation: the listener outlives every
   *  change to the filtered list it has to walk. */
  const navRef = useRef<{
    step: (d: number) => void
    edge: (end: boolean) => void
    open: () => void
    del: () => void
  }>({ step: () => {}, edge: () => {}, open: () => {}, del: () => {} })

  useEffect(() => {
    loadNotes()
    const mine = annEpoch.current.claim()
    readAnnotationTable()
      .then((a) => { if (annEpoch.current.isCurrent(mine)) setAnns(annsLive.current.publish(a ?? [])) })
      .catch((e) => ignoreFailure(FAILURE.annotationCacheOptional, e))
    // Every preference write routes through writeConfig, which cannot reach
    // the error banner or the current language by itself. The reporters are
    // installed once and read the live translator through its ref, so
    // switching language no longer re-reads the whole annotation table and
    // re-registers three subscriptions just to change one sentence.
    setConfigWriteReporter((e) => {
      const tr = translatorRef.current
      setErr(friendlyError(e, tr('设置未能保存'), tr))
    })
    // `reportFailure` promises a visible line for a reader's side effect that
    // did not land.  Without a sink that promise went to the console only, so
    // a failed cloud write looked exactly like a successful one.  The
    // start-up annotation sync is best effort and offline is a normal way to
    // start a local-first app, so that one stays quiet.
    setFailureSink((reason, kind) => {
      if (kind !== 'reported' || reason === FAILURE.startupAnnotationSync) return
      console.warn('[mendeley-ng] reported failure:', reason)
      setErr(translatorRef.current('云端操作没有生效，本地改动仍在。'))
    })
    const onFocus = () => reloadNotes()
    window.addEventListener('focus', onFocus)
    const offAnns = window.api.onAnnotationsChanged(refreshAnns)
    // A live push during the start-up sync is newer than the one-shot read of
    // the whole local table. Without this gate the older answer landed last
    // and silently erased the counts that had just arrived. The read also
    // gets the same named ceiling as the other three start-up reads: a lost
    // channel used to leave the 被引次数 column showing '—' for the session
    // with a catch that did not even count the failure.
    let dead = false
    const countsAnswer = createThemeAnswer<CitationCountsTable>()
    void boundedLocalRead<CitationCountsTable>(
      window.api.loadCitationCounts(), {},
      (e) => ignoreFailure(FAILURE.citationCountsOptional, e)
    ).then((counts) => {
      if (dead) return
      const accepted = countsAnswer.read(counts)
      if (accepted) setCitationCounts(accepted)
    }).catch((e: unknown) => ignoreFailure(FAILURE.optionalReadTail, e))
    const offCounts = window.api.onCitationCountsChanged((change) => {
      if (dead) return
      countsAnswer.observe()
      // A refresh drain arrives as one message, so one updater applies its
      // whole batch and React sees one new table instead of one per paper.
      setCitationCounts((prev) => applyCitationCountChanges(prev, change))
    })
    const offCountsProgress = window.api.onCitationCountsRefreshProgress((progress) => {
      if (dead) return
      if (citationRefreshActive.current && citationProgress.current.shouldPublish(progress)) {
        setCitationRefreshRun(progress)
      }
    })
    updateStatePublisher.current.reset()
    const offUpd = window.api.onUpdateState((s) => {
      if (dead) return
      if (updateStatePublisher.current.shouldPublish(s)) setUpd(s)
      if (s.phase === 'downloaded') {
        // 主进程记录「稍后」，macOS 关窗再开时不重复弹同一个版本的提示。
        setUpdateDeferredFor(s.deferred ? (s.version ?? '') : null)
      }
      if (updateIdleTimer.current !== null) {
        window.clearTimeout(updateIdleTimer.current)
        updateIdleTimer.current = null
      }
      const delay = updateIdleDelayMs(s.phase)
      if (delay !== null) {
        updateIdleTimer.current = window.setTimeout(() => {
          updateIdleTimer.current = null
          updateStatePublisher.current.reset()
          setUpd(null)
        }, delay)
      }
    })
    return () => {
      dead = true
      countsAnswer.dispose()
      annEpoch.current.invalidate()
      // Both debounce timers belong to this effect. Clearing without
      // nulling leaves a stale id in the ref after StrictMode's remount,
      // and the next update push would clear the new tree's timer instead.
      if (updateIdleTimer.current !== null) {
        window.clearTimeout(updateIdleTimer.current)
        updateIdleTimer.current = null
      }
      if (annRefreshTimer.current !== null) {
        window.clearTimeout(annRefreshTimer.current)
        annRefreshTimer.current = null
      }
      window.removeEventListener('focus', onFocus)
      setConfigWriteReporter(null)
      setFailureSink(null)
      offAnns()
      offCounts()
      offCountsProgress()
      offUpd()
    }
  }, [loadNotes, reloadNotes, refreshAnns])

  /** Opening the trash and switching the theme, named because the toolbar
   *  asks for them rather than doing them. */
  const openTrash = () => {
    const from = viewRef.current.read()
    setPinned(null)
    // The bin is a paged cloud read plus a walk over the local PDF folder.
    // A channel that never answered used to leave the press with no answer at
    // all: the pin went away and nothing else changed. The ceiling turns it
    // into the same visible, dismissible line as a real failure.
    void raceWithTimeout(window.api.listTrash(), IPC_CLOUD_ACTION_TIMEOUT_MS)
      .then((docs) => {
        if (!viewRef.current.still(from)) return
        setView({ kind: 'trash', docs })
      }).catch((e) => {
        if (!viewRef.current.still(from)) return
        console.warn('[mendeley-ng] open trash:', failureDetail(e))
        setErr(friendlyError(e, translator('打开回收站失败'), translator))
      })
  }
  /** Both the bin row and the read-only panel can put a paper back or remove
   *  it for good.  One implementation, so the two cannot drift into asking
   *  different questions about the same destructive action. */
  const [restoringId, setRestoringId] = useState<string | null>(null)
  const restoreTrashed = (id: string) =>
    actionGuard.run('恢复文献', async () => {
      const from = trashAnswerScope.current.read()
      // A restore waits on the cloud for up to 30 seconds. Two presses in
      // that window used to send two calls: one could succeed while the
      // other reported "still in the bin", which reads as a broken app.
      // The guard and a visible busy label cover both entrances.
      setRestoringId(id)
      try {
        let back: Doc
        try {
          // The same ceiling as every other one-press cloud action. This
          // one also owns the global action guard, so a lost channel used to
          // lock folder picks, resyncs and the bin's destructive actions too.
          back = await raceWithTimeout(
            window.api.restoreDoc(id),
            IPC_CLOUD_ACTION_TIMEOUT_MS
          )
        } catch (e) {
          // The main process only writes library.json after the cloud
          // confirms; leaving the row in the bin is the truthful outcome
          // on either side.
          if (trashAnswerScope.current.mayReport(from)) {
            setErr(translator('{reason}，这条仍在回收站里。', {
              reason: friendlyError(e, translator('恢复失败'), translator)
            }))
          }
          return
        }
        // `trash:restore` answers with the whole row main read from its
        // fresh snapshot up to thirty seconds ago. `patchedRow` keeps the
        // current row's fields where the answer agrees, and an unchanged row
        // must hand back the same `docs` so setLib skips the id index, the
        // haystack, the sort and the render. The same door as the failure
        // line: leaving the bin while the cloud was being asked must not let
        // this answer change the library or the view that replaced it.
        if (!trashAnswerScope.current.mayReport(from)) return
        setLib((l) => {
          if (!l) return l
          const docs = applyRestoreAnswer(l.docs, back)
          return docs === l.docs ? l : { ...l, docs }
        })
        setView((v) =>
          v.kind === 'trash' ? { ...v, docs: v.docs.filter((d) => d.id !== id) } : v
        )
        setPinned((p) => (p?.id === id ? null : p))
      } finally {
        setRestoringId(null)
      }
    })
  const purgeTrashed = async (id: string) => {
    // A purge and a restore both rewrite the same cloud list and the same
    // bin view. They share the one gate with the restore, so a confirmation
    // left open during a restore cannot delete a paper that is being put
    // back, and a second press cannot send the destructive call twice.
    await actionGuard.run('彻底删除文献', async () => {
      const from = trashAnswerScope.current.read()
      const d = view.kind === 'trash' ? view.docs.find((x) => x.id === id) : undefined
      const go = await askConfirm({
        title: '彻底删除「{title}」？',
        vars: { title: d?.title || translator('无标题') },
        body: '此操作不可恢复，云端那条记录也会一并删掉。',
        ok: '彻底删除'
      })
      if (!go) return
      let r: { ok: boolean }
      try {
        // This owns the same global action guard as the restore above it. A
        // cloud DELETE with no answer used to leave folder picks, resyncs
        // and the bin's other destructive actions locked behind
        // 「还在进行中」 for the rest of the session.
        r = await cloudActionAnswer(window.api.purgeDoc(id), IPC_CLOUD_ACTION_TIMEOUT_MS)
      } catch (e) {
        if (trashAnswerScope.current.mayReport(from)) {
          setErr(translator('{reason}，这条还留在回收站里。', {
            reason: friendlyError(e, translator('彻底删除失败'), translator)
          }))
        }
        return
      }
      if (!r.ok) {
        if (trashAnswerScope.current.mayReport(from)) {
          setErr(translator('彻底删除失败：云端没有确认，这条还留在回收站里。'))
        }
        return
      }
      // The confirmation dialog and the cloud DELETE both wait. Leaving the
      // bin and opening a fresh one in that window must not let this answer
      // mutate the new snapshot; the restore above and both failure arms
      // already answer through the same door.
      if (!trashAnswerScope.current.mayReport(from)) return
      setView((v) =>
        v.kind === 'trash' ? { ...v, docs: v.docs.filter((x) => x.id !== id) } : v
      )
      setPinned((p) => (p?.id === id ? null : p))
    })
  }
  /** Empty the whole bin. A purge cannot be undone, so the count belongs in
   *  the question. The successful ids are collected as the calls happen, not
   *  recovered from titles afterwards: two deleted papers can share a title,
   *  and a partial purge that looked complete would leave records the reader
   *  believes are gone. */
  const purgeAllTrashed = async () => {
    // The batch is one press with dozens of destructive calls. Without the
    // same gate, emptying the bin during a restore could delete the paper
    // the restore is putting back, and a rejected `runBatch` would leave an
    // unhandled rejection with no named line anywhere.
    await actionGuard.run('清空回收站', async () => {
      const from = trashAnswerScope.current.read()
      const list = view.kind === 'trash' ? view.docs : []
      if (!list.length) return
      const go = await askConfirm({
        title: '清空回收站里的 {n} 条文献？',
        vars: { n: list.length },
        body: '会逐条彻底删除，云端记录一并删掉，不能恢复；当前筛选不影响清空范围。',
        ok: '清空回收站'
      })
      if (!go) return
      const gone = new Set<string>()
      const { ok: n, failed } = await runBatch(
        list,
        (d) => d.title || d.id,
        async (d) => {
          const r = await window.api.purgeDoc(d.id)
          if (!r.ok) throw new Error('the cloud refused to purge this document')
          gone.add(d.id)
        },
        (done, total) => batchProgress('正在清空回收站', done, total)
      )
      // Dozens of destructive calls may take minutes; the two view writes
      // belong to the same generation as the batch report below them.
      if (!trashAnswerScope.current.mayReport(from)) return
      setView((v) =>
        v.kind === 'trash' ? { ...v, docs: v.docs.filter((d) => !gone.has(d.id)) } : v
      )
      setPinned((p) => (p && gone.has(p.id) ? null : p))
      if (trashAnswerScope.current.mayReport(from)) reportBatch('已彻底删除', n, failed)
    })
  }
  const toggleTheme = () => {
    const next = theme === 'light' ? 'dark' : 'light'
    setTheme(next)
    void writeConfig({ theme: next })
  }
  const followSystemTheme = () => {
    setTheme('system')
    void writeConfig({ theme: 'system' })
  }

  /** The guard is created once, but its wording has to follow the language
   *  that is current when the failure happens, not the one at mount. */
  const actionGuard = useRef(
    createActionGuard<string>({
      report: (message) => setErr(message),
      describe: (e, what) =>
        friendlyError(e, translatorRef.current(what), translatorRef.current),
      busy: (what) =>
        translatorRef.current('「{what}」还在进行中，请等它完成后再试。', {
          what: translatorRef.current(what)
        }),
      log: (what, e) => console.warn('[mendeley-ng]', what, failureDetail(e))
    })
  ).current
  const changeLanguage = (next: Language) => {
    setLanguage(next)
    void writeConfig({ language: next })
  }

  /** One way out of a middle-pane view, shared by Escape and the close
   *  buttons. Leaving is not just `setView(LIBRARY)`: the body scope, the
   *  setup sheet and the trash selection are state that belonged to the view
   *  being left, and a second copy of those details always drifted. */
  const leaveView = useCallback(() => {
    const effects = leaveViewEffects(view.kind)
    if (effects.closeSetup) setShowSetup(false)
    if (effects.resetBodyScope) setScope((s) => (s === 'body' ? 'all' : s))
    if (effects.clearTrashSelection) {
      setPinned(null)
      setSelId(null)
    }
    setView(LIBRARY)
  }, [view.kind])

  useEffect(() => {
    const h = (e: KeyboardEvent) => {
      // Esc closes whatever is floating over the library, and only that:
      // dismissing the sheet and the card under it on one press would make
      // the key do twice what it was asked.  Both of these used to need the
      // mouse, which is most jarring exactly where the key is most likely to
      // be pressed — while something is covering the window.
      if (e.key === 'Escape') {
        // A CJK composition's cancelling Escape belongs to the input method.
        // `closeTopOnEscape` already declines it, but its `false` means "the
        // stack does not own this key" here, so without this gate the same
        // press falls through and defers the update card, leaves the view or
        // drops the multi-selection while an overlay is still open.
        if (isComposingKey(e)) {
          e.preventDefault()
          return
        }
        // Holding Esc is one press to a reader, not twenty: without this the
        // repeats would close the sheet, then the card under it, then defer
        // the update prompt, leave the view and drop the selection, all in
        // the space of one long press. Arrow repeats stay live elsewhere.
        if (e.repeat) {
          e.preventDefault()
          return
        }
        // One press closes one layer, in the order owned by overlayStack.
        // The sheet and the cards claim the key here; anything still open
        // after that belongs to the app, not to a floating layer.
        if (closeTopOnEscape(e)) return
        // The restart card is a floating layer too, but it is not in the
        // overlay stack: it has no children to protect, and a press means
        // "later" rather than merely "close".  It goes after the sheet and
        // the cards, so a press over an open sheet closes that first.
        if (showUpdatePrompt) {
          e.preventDefault()
          deferUpdatePrompt()
          return
        }
        // out of whichever middle-pane view is on screen and back to the
        // table. The shortcut sheet promises this for a panel, and six of
        // them used to answer only to a mouse on their close button. It
        // comes after the cards so a press over an open card closes the card
        // instead of leaving the view still underneath it.
        if (viewOwnsEscape(view.kind)) {
          e.preventDefault()
          leaveView()
          return
        }
        // last: drop a multi-selection without touching the row that is
        // open.  It goes after the sheets because a press that means "close
        // this" and "drop the selection" at once does twice what was asked.
        if (multiRef.current.length > 1) {
          e.preventDefault()
          setMulti([])
          return
        }
      }
      // `aria-modal="true"` says the rest of the window is unavailable, so the
      // window's own shortcut handler has to honour the same boundary. Escape
      // stays above this line because the sheet closes with `closeTopOnEscape`;
      // everything below it is a library command. The settings sheet puts its
      // focus on the dialog container itself, a div with no claiming tag or
      // role, so without this guard an arrow, Home, Enter or Delete reached the
      // invisible table behind the veil and Delete even opened a second confirm.
      if (modalOwnsKeys(document)) return
      // Arrow keys, Enter and Delete belong to the table only when nothing
      // else has claimed them: inside a search box, a note box or a rename box
      // they have to keep doing what they do there, and on a focused button
      // Enter is a click.
      const t = e.target as HTMLElement | null
      // `claimed` also covers divs that answer Enter themselves through an
      // ARIA role; asking only for tagName let the window answer the same key
      // a second time with a stale selection.
      const claimed = isClaimedFocus(e.target)
      // A focused folder row is a div with a roving tab stop, so `claimed`
      // does not see it.  The tree owns arrows, Enter and Space itself; the
      // list must not also move, open or delete a paper from that focus.
      // The same guard covers a middle pane that has replaced the table:
      // `inTreeRow` is the condition's name for "the list keys belong to
      // something else", and the references panel owns all of them.
      const inTreeRow = isTreeRowFocus(e.target) || !listKeysHaveOwner(view.kind, scopeRef.current)
      // Ctrl+A is the one shortcut with a meaning inside a text field, and
      // that meaning wins there: what is being asked for is the text that was
      // typed, not every paper in the library.
      // F2 is the key the rest of the desktop uses for "rename this", and a
      // folder is the only thing here that has a name and can be given
      // another.  It is refused while a text field or a button owns the key,
      // and while the focus sits anywhere but the sidebar: a press meant for
      // the document list must not rename whatever folder happens to be open.
      if (e.key === 'F2') {
        // A repeat is the same rename request to a reader, but each one
        // resets the draft to the old folder name inside FolderTree.
        if (e.repeat) return
        const a = document.activeElement as HTMLElement | null
        const inTree = !a || a === document.body || !!a.closest?.('.pane-left')
        if (!claimed && folderId && inTree) {
          e.preventDefault()
          setRenameReq((r) => ({ id: folderId, n: (r?.n ?? 0) + 1 }))
        }
        return
      }
      if ((e.ctrlKey || e.metaKey) && (e.key === 'a' || e.key === 'A')) {
        // One "select all" is one array of ids and one repaint, not one per
        // autorepeat over the whole filtered library.
        if (e.repeat) {
          e.preventDefault()
          return
        }
        if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable)) return
        // "全选当前列表" is about the list the reader can see. The global
        // handle below still points at the library while another view owns
        // the middle pane, and selecting rows there is invisible in here.
        if (!libraryKeysActive(view.kind)) return
        if (!listKeysHaveOwner(view.kind, scopeRef.current)) return
        e.preventDefault()
        const all = filteredRef.current
        if (!all.length) return
        // everything the list is showing, which after a search or inside a
        // folder is not the whole library — that is the point of the key
        setMulti(all.map((d) => d.id))
        lastIdx.current = null
        return
      }
      // Delete in the trash view used to move an invisible library row into
      // that very trash; Enter and the arrows were answering for an unmounted
      // table too. The reader's own onPaneKey stops propagation for its keys,
      // so this guard only concerns the library's namesake shortcuts.
      if (libraryKeysActive(view.kind) && !claimed && !inTreeRow && !e.ctrlKey && !e.metaKey && !e.altKey) {
        // Holding Delete queued one confirm dialog per key repeat, each for a
        // different paper as the selection moved down the list. Enter on a
        // repeat would keep reopening the right pane the same way. Arrow
        // repeats stay live: holding an arrow to move the selection is the
        // point of the shortcut.
        if (e.repeat && (e.key === 'Delete' || e.key === 'Enter')) {
          e.preventDefault()
          return
        }
        if (e.key === 'ArrowDown') {
          e.preventDefault()
          navRef.current.step(1)
          return
        }
        if (e.key === 'ArrowUp') {
          e.preventDefault()
          navRef.current.step(-1)
          return
        }
        if (e.key === 'Home') {
          e.preventDefault()
          navRef.current.edge(false)
          return
        }
        if (e.key === 'End') {
          e.preventDefault()
          navRef.current.edge(true)
          return
        }
        // Delete, not Backspace: Backspace is the browser's own Back on some
        // platforms and wresting it away surprises people
        if (e.key === 'Enter') {
          e.preventDefault()
          navRef.current.open()
          return
        }
        if (e.key === 'Delete') {
          e.preventDefault()
          navRef.current.del()
          return
        }
      }
      // Caps Lock or a held Shift turns the key into 'F'. The reader's PDF
      // find already answers both cases, and the shortcut help promises one
      // key, so the library search must not silently ignore half of them.
      if ((e.ctrlKey || e.metaKey) && (e.key === 'f' || e.key === 'F')) {
        // An IME composition owns this press.
        if (isComposingKey(e)) return
        // Re-focusing and `select()`ing on every repeat wipes the reader's
        // caret and partial selection in the box they just landed in.
        if (e.repeat) {
          e.preventDefault()
          return
        }
        // A modal dialog owns the caret. Focus the search box behind its veil
        // and the words meant for a rename or a confirm value go into the
        // library filter instead, out of sight.
        if (modalOwnsKeys(document)) return
        e.preventDefault()
        searchRef.current?.focus()
        searchRef.current?.select()
        return
      }
      // Font size is a global chrome key, but it is not a text operation:
      // in a note, filter or rename field the field keeps its own zoom keys.
      // An autorepeat is one press to the reader, and each repeat used to pay
      // a setFontSize + a config write + a whole-window reflow.
      if ((e.ctrlKey || e.metaKey) && (e.key === '=' || e.key === '+')) {
        if (isTypingFocus(e.target)) return
        if (e.repeat || e.isComposing) {
          e.preventDefault()
          return
        }
        e.preventDefault()
        bumpFont(1)
      }
      if ((e.ctrlKey || e.metaKey) && e.key === '-') {
        if (isTypingFocus(e.target)) return
        if (e.repeat || e.isComposing) {
          e.preventDefault()
          return
        }
        e.preventDefault()
        bumpFont(-1)
      }
      // Undo and citation-copy are data operations, not text operations.
      // In a search box, note box or rename field they must stay with the
      // field's own undo / copy; running the library-level undo here would
      // restore a deleted paper while the reader meant to undo a typo.
      // A button or menu item is not a text field: it declares this key with
      // `aria-keyshortcuts`, so the window still has to answer it there.
      if (isTypingFocus(e.target)) return
      if ((e.ctrlKey || e.metaKey) && e.key === 'z' && !e.shiftKey) {
        // A held Ctrl+Z would walk the whole undo stack, one cloud call per
        // repeat. The gate only blocks *concurrent* undos; the window still
        // has to answer one press per autorepeat.
        if (e.repeat) {
          e.preventDefault()
          return
        }
        e.preventDefault()
        undoRef.current()
      }
      // Ctrl+C stays the browser's own copy; Shift is what asks for a
      // formatted citation instead of whatever text happens to be selected
      if ((e.ctrlKey || e.metaKey) && e.shiftKey && (e.key === 'C' || e.key === 'c')) {
        if (e.repeat) {
          e.preventDefault()
          return
        }
        e.preventDefault()
        copyRef.current()
      }
    }
    window.addEventListener('keydown', h)
    return () => window.removeEventListener('keydown', h)
    // closeTopOnEscape is the listener's handle on the floating layers: the
    // hook rebuilds it whenever one of them moves, so a closure captured at
    // mount would still see them all as false and Esc would do nothing at all.
    // folderId is read by F2 for the same reason.
    // `view.kind` has to be in here, not merely read: the handler is built
    // once per change, and a closure over the view from the render it was
    // built in would go on answering for a view that has since been left —
    // which is how Esc stopped leaving the reader.
  }, [bumpFont, closeTopOnEscape, deferUpdatePrompt, folderId, leaveView, showUpdatePrompt, view.kind])

  const docs = lib?.docs ?? EMPTY_LIBRARY_DOCS
  /** The row menu asks "which paper is this?" several times in one render,
   *  and the reader's link handler asks it once per click. A linear `find`
   *  there is a full-library walk on every keystroke while a menu is open.
   *  The cache hands the three panes the same Map again when a new `docs`
   *  array holds the same rows; see src/lib/documentIndexes.ts. */
  const documentIndexes = useMemo(() => createDocumentIndexCache(), [])
  const docsById = useMemo(() => documentIndexes.docsById(docs), [docs, documentIndexes])
  /** A live handle on the same index. Callbacks that only need "is this id in
   *  the library?" read it instead of depending on `docs`, which would
   *  rebuild the whole callback chain on every library write. */
  const docsByIdRef = useRef(docsById)
  docsByIdRef.current = docsById

  /**
   * What the box says and what the library is filtered by are allowed to be
   * one keystroke apart. Matching a word against several thousand haystacks,
   * sorting the whole library and laying out a virtualised table used to be
   * one synchronous render per key, so a fast typist watched the box stutter.
   * The deferred render is interruptible: the character lands immediately,
   * and the list catches up. `deferredQuery !== query` is also the honest
   * signal for the 正在筛选 badge, so the brief lag is stated rather than
   * looking like the wrong answer.
   */
  const deferredQuery = useDeferredValue(query)
  /** The reader is memoised, but its find scan runs on the search word. A
   *  keystroke in the library box must not rescan the whole PDF before the
   *  character has even landed, so the word handed to the reader lags the
   *  same way the list does. */
  const deferredHitQuery = useDeferredValue(view.kind === 'fulltext' ? ftQuery : query)

  /**
   * The haystack, its separator-folded form, the corpus-wide word set and
   * the space-free comparison form all answer the same question about the
   * same rows. Four memos used to walk the library four times and rebuild
   * every long string whenever `docs` got a new identity — a star toggle, a
   * patch to one row, a flush of eight imported papers. `createHayCache`
   * keeps those forms on the `Doc` object that produced them, so a
   * single-row change recomputes one row. One walk here fills all four
   * tables from the same forms object; the answers are unchanged.
   */
  const hayCache = useMemo(() => createHayCache(), [])
  const { haystack, foldedHay, compactFoldedHay, corpusWords, corpusVersion } = useMemo(
    () => hayCache.build(docs, scope, (id) => noteMap[id]),
    [docs, noteMap, scope, hayCache]
  )

  const startView = libraryStartView(cachePhase, docs.length, hasToken, showSetup)
  const setup = view.kind === 'reauthorize' ? 'token'
    : view.kind === 'library' && (startView === 'token' || startView === 'sync') ? startView : null
  const syncFailure = err && typeof err !== 'string'
    ? describeSyncFailure(err.reason, docs.length, translator) : null
  // One bounded copy press for every banner, including the sync failure that
  // carries a friendly sentence instead of the raw reason.
  const failureCopyLine = failureCopyValue(err, syncFailure?.text)

  const tree = useMemo(() => buildTree(folders), [folders])
  /** Which ids the selected folder stands for is a function of the tree and
   *  the selection, not of the search word. Building the Set inside the
   *  search memo made every keystroke, filter change and progress tick
   *  rebuild a few hundred ids that had not changed. The panes' own
   *  subtrees already follow this rule; the search gate is the last one. */
  const folderIds = useMemo(
    () => (folderId ? new Set(tree.subtree.get(folderId) ?? [folderId]) : null),
    [folderId, tree]
  )
  /** The multi-select folder menu is visible while the reader types in the
   *  search box. Sorting folders is independent of the query, so it belongs
   *  in one memo instead of an array copy and a collator pass per keystroke. */
  const sortedFolders = useMemo(() => [...folders].sort(byName), [folders])
  /** The batch bar's <option> list is the same sorted folders. Drawing a few
   *  hundred of them again on every search keystroke and every progress tick
   *  is a render cost the reader cannot see any benefit from. */
  const folderOptions = useMemo(
    () => sortedFolders.map((f) => <option key={f.id} value={f.id}>{f.name}</option>),
    [sortedFolders]
  )

  /** rollup: a parent also counts and shows what is inside its children.
   *  A single-row edit replaces one `Doc`, not the badge numbers, so the
   *  counter reuses one Map object and `memo(FolderTree)` keeps its tree. */
  const folderCounter = useMemo(() => createFolderCountCounter(), [])
  const folderCount = useMemo(
    () => folderCounter.counts({ docs, folders, subtree: tree.subtree }),
    [docs, folders, tree, folderCounter]
  )

  /**
   * One collator for the whole run.
   *
   * `String.prototype.localeCompare` builds a collator on every call, and
   * the tie-break below reaches it once per comparison -- tens of thousands
   * of times over a library this size, every keystroke.  Building it once
   * is the whole difference.
   */
  /**
   * The list, the switch counts and the near-match markings all answer the
   * same question about the same haystacks. `computeLibrarySearch` walks the
   * library once and keeps the two typo gates separate, so a keystroke no
   * longer builds three sets of intermediate arrays over 5700 documents.
   */
  /** The three answers of that one walk are identity-stable: an input with a
   *  new identity but the same matches, counts and near words must not hand
   *  the toolbars and result cards new objects. See librarySearchAnswer.ts. */
  const searchAnswer = useMemo(() => createLibrarySearchAnswerCache(), [])
  const search = useMemo(
    () =>
      searchAnswer.compute({
        docs,
        query: deferredQuery,
        filters,
        folderIds,
        haystack,
        foldedHay,
        compactFoldedHay,
        corpusWords,
        metadataScope: isMetadataScope(scope)
      }),
    [
      docs,
      folderIds,
      deferredQuery,
      filters,
      haystack,
      foldedHay,
      compactFoldedHay,
      corpusWords,
      scope,
      searchAnswer
    ]
  )

  /** The whole library is sorted once per sort change, not once per key.
   *  The comparator never looks at which other rows are present, so walking
   *  this order and keeping the matches gives exactly the list sorting
   *  `search.matched` used to give. See src/lib/libraryOrder.ts and the
   *  per-key differential in tests/library-order.test.ts. Both answers are
   *  cached by row identity: a star toggle or a search push whose matches
   *  did not change hands the panes the same array, not just the same ids. */
  const libraryOrder = useMemo(() => createLibraryOrderCache(), [])
  const sortedAll = useMemo(
    () => libraryOrder.sorted(docs, sort, citationCountValues),
    [docs, sort, citationCountValues, libraryOrder]
  )

  const filtered = useMemo(
    () => libraryOrder.filtered(sortedAll, search.matched),
    [sortedAll, search.matched, libraryOrder]
  )

  /** One id → row-number map for the arrow keys, the table and the result
   *  cards. The window listener is installed once and reads this through
   *  `navRef`, so holding ArrowDown used to run a fresh `findIndex` over the
   *  visible list on every repeat. Both panes used to build an identical map
   *  from `filtered`; handing this one down keeps a keystroke to a single
   *  pass over the list. */
  const filteredIndex = useMemo(
    () => documentIndexes.rowNumbers(filtered),
    [filtered, documentIndexes]
  )

  /** For a near match, the words that really occur in the paper. The card
   *  marks these instead of the query, which may differ by one character. */
  const nearTerms = search.nearTerms

  /**
   * How many papers each switch would leave, counted on the list as it stands
   * with the folder and the search box applied but without the filters
   * themselves.  Shown next to each box, so "没有本地 PDF" can be judged
   * before it is pressed rather than by pressing it.
   */
  const filterCounts = search.counts

  /**
   * The keydown listener is installed once, so it reaches the list and the
   * selection through refs: a closure captured at mount would still be
   * looking at the first render's empty list, and Ctrl+A would select
   * nothing.
   */
  const filteredRef = useRef<Doc[]>([])
  filteredRef.current = filtered
  const multiRef = useRef<string[]>([])
  multiRef.current = multi

  /**
   * The row the right-hand pane is showing, which is not always a row the
   * left-hand pane is listing.
   *
   * Full-text search answers from the whole corpus, not from what the current
   * query and folder happen to narrow the catalogue to: a paper found by a
   * word in its body is very often not in `filtered` at all, because that
   * word is in its text and not in its title.  Looking only there left the
   * pane empty after the click that was supposed to fill it — the hit was
   * selected, the selection resolved to nothing, and the pane asked to be
   * given a paper again.  A view that can offer a paper has to be able to
   * show it.
   */
  const selected = useMemo(
    () => resolveSelected(selId, docsById, pinned),
    [selId, docsById, pinned]
  )

  /** An empty catalogue has no reading pane. The tab bar outlives a click on
   *  blank space, so it is the second reason to keep the pane on screen;
   *  hiding it then would hide the only way back to those papers. */
  const showRightPane = rightPaneVisible(!!selected, openPapers.length)

  /**
   * The details pane is memoised, so the four callbacks it receives must keep
   * their identity across a keystroke. `selected` resolves to the same cached
   * document object whatever the search box says, so only actually changing
   * paper rebuilds them -- and that is the one thing that should rebuild the
   * pane. All the setters are React state setters and are stable by contract.
   */
  const detailsSaved = useCallback(
    (d: Doc) =>
      setLib((l) => {
        if (!l) return l
        // `d` is the whole cloud PATCH reply, not the row captured when the
        // pane started the save. Merge it into the row that is current in the
        // updater exactly as `doc:patch` does on disk; a star or a folder
        // change made during the cloud's minute-long answer must survive.
        const docs = applyDetailsAnswer(l.docs, d)
        return docs === l.docs ? l : { ...l, docs }
      }),
    [setLib]
  )
  const detailsTrash = useCallback(async () => {
    if (!selected) return
    const id = selected.id
    const title = selected.title || translator('无标题')
    // The confirm box closes before the invoke is sent, so the table stays
    // clickable for the whole ceiling. An answer for A that lands while B is
    // selected must still apply the library edit, but must not close B's pane
    // or claim that "this entry" is the one that failed.
    const at = selScope.current.epoch()
    const answerFor = () =>
      selectionAnswer(id, at, selScope.current.current(), selScope.current.epoch())
    const go = await askConfirm({
      title: '把这条文献移入回收站？',
      body: '「{title}」会移入回收站，可以在回收站里恢复。',
      vars: { title },
      ok: '移入回收站'
    })
    if (!go) return
    try {
      // The confirm box has closed by now, so a channel that never answers
      // leaves the press with no answer at all: no busy line, no retry, and
      // the row still on screen. The same ceiling as the other one-press
      // cloud actions turns it into the existing actionable error line.
      const r = await raceWithTimeout(
        window.api.trashDoc(id), IPC_CLOUD_ACTION_TIMEOUT_MS
      )
      if (!r.ok) {
        setErr(answerFor().mentionThis
          ? translator('移入回收站失败：云端没有确认，这条还在库里。')
          : translator('移入回收站失败：云端没有确认，「{title}」可能还在库里。', { title }))
        return
      }
    } catch (e) {
      const reason = friendlyError(e, translator('移入回收站失败'), translator)
      setErr(answerFor().mentionThis
        ? translator('{reason}，这条还在库里。', { reason })
        : reason)
      return
    }
    setLib((l) => libraryDocsAnswer(l, (docs) => filterDocumentAnswer(docs, (x) => x.id === id)))
    if (answerFor().clearSelection) setSelId(null)
  }, [askConfirm, selected, setErr, setLib, setSelId, translator])
  const detailsToggleFolder = useCallback(
    async (fid: string, has: boolean) => {
      if (!selected) return
      const id = selected.id
      // The panel owns the busy flag and the ceiling, but this catch writes a
      // global line. On a switched row that line reads as a failure of the
      // paper now on screen, so only the current selection may report it.
      const at = selScope.current.epoch()
      const press = folderPressEpoch.current.claim(id, fid)
      try {
        if (has) await window.api.removeFromFolder(fid, id)
        else await window.api.addToFolder(fid, id)
      } catch (e) {
        if (selectionAnswer(id, at, selScope.current.current(), selScope.current.epoch()).mentionThis) {
          setErr(friendlyError(e, translator('修改文件夹归属失败'), translator))
        }
        return
      }
      // The pane's ceiling can free the chips while this invoke is still out.
      // A newer press on the same chip has already sent the opposite request
      // and owns the answer that the cache will hold.
      if (!folderPressEpoch.current.isCurrent(id, fid, press)) return
      // A repeated press can reach this answer with the row already in the
      // requested state; handing back the same library keeps the derived
      // caches keyed on `docs` identity out of a whole-window render.
      setLib((l) =>
        libraryDocsAnswer(l, (docs) =>
          mapDocumentAnswer(docs, id, (x) =>
            has ? removeFolderId(x, fid) : addFolderId(x, fid)
          )
        )
      )
    },
    [selected, setErr, setLib, translator]
  )

  /** A paper in the bin is not an editable library document: the panel has
   *  to say so, and the two buttons it offers are the two that mean anything
   *  there.  Keyed off the pinned record rather than off view.kind, so a
   *  library row can never be mistaken for a trashed one. */
  const pinnedSelected = !!pinned && !!selected && selected.id === pinned.id

  /**
   * Opening a paper means remembering it as a tab and showing it. The pane
   * keeps its single PdfViewer: a tab holds the page and the record, so
   * switching back reopens that paper where the hit pointed without keeping
   * a second pdf.js document alive.
   */
  const activatePaper = useCallback((p: OpenPaper) => {
    setSelId(p.id)
    // A trashed record is not in `docs`, and `selected` would otherwise
    // resolve to nothing the moment it left the current filter.
    if (!docsByIdRef.current.has(p.id)) setPinned(p.doc)
    setRightTab(p.tab)
    // A hit names a page; opening from a list or a link does not, and must
    // keep restoring the reading position instead of jumping to page one.
    setJump(p.page === null ? null : { page: p.page, nonce: ++jumpNonce.current })
  }, [])

  /** A single click opens a preview. The next single click replaces it, so
   *  walking through a result list never piles up tabs. */
  const openPaper = useCallback((d: Doc, page: number | null) => {
    const entry = paperEntry(d, page, true, rightTabRef.current)
    setOpenPapers((prev) => upsertPaper(prev, entry))
    activatePaper(entry)
  }, [activatePaper])

  /** A double click makes the tab permanent. Kept as one rule here: every
   *  view opens a paper with onOpen/onSelect, and none of them needs to know
   *  whether the click that opened it was a single or a double one. */
  const pinOpenPaper = (id: string) => {
    setOpenPapers((prev) => pinPaper(prev, id))
  }

  useEffect(() => {
    const onDoubleClick = (e: MouseEvent) => {
      const target = e.target instanceof Element ? e.target : null
      const hit = paperForDoubleClick(target)
      if (!hit) return
      pinOpenPaper(hit.id)
      // A double click on one of the three paper catalogues is also a request
      // to read. The first click of the gesture has already selected and
      // opened that paper, so the reading view resolves to the same one; the
      // pinned tab still survives the trip back to the list.
      if (hit.read) setView({ kind: 'reader' })
    }
    // Capture, so this runs even when a row stops propagation on click.
    document.addEventListener('dblclick', onDoubleClick, true)
    return () => document.removeEventListener('dblclick', onDoubleClick, true)
  }, [])

  /** The close button is unmounted by the press it handles. A keyboard press
   *  that owned focus would otherwise land on <body>, so the destination is
   *  decided before the state changes and picked up once the bar has drawn. */
  const paperFocusAfterClose = useRef<string | null>(null)
  useEffect(() => {
    const id = paperFocusAfterClose.current
    if (!id) return
    paperFocusAfterClose.current = null
    for (const tab of document.querySelectorAll<HTMLElement>('.paper-tab[data-id]')) {
      if (tab.dataset.id !== id) continue
      tab.querySelector<HTMLElement>('.paper-tab-label')?.focus()
      break
    }
  }, [openPapers])

  const closePaper = (id: string, pressed?: HTMLElement | null) => {
    if (pressed && document.activeElement === pressed) {
      paperFocusAfterClose.current = paperTabFocusId(openPapers, id, selId)
    }
    // Only closing the paper currently on screen changes what is shown.
    // Closing any other tab leaves the reader exactly where it was.
    if (selId !== id) {
      setOpenPapers((prev) => removePaper(prev, id))
      return
    }
    const following = nextActivePaper(openPapers, id)
    setOpenPapers((prev) => removePaper(prev, id))
    if (following) activatePaper(following)
    else {
      setSelId(null)
      setPinned(null)
      setRightTab('details')
      setJump(null)
    }
  }

  /**
   * Bring the tab bar back once, after both the config and the library have
   * answered. Waiting for `lib` is the point: an empty `docs` at mount means
   * "not loaded yet", not "the reader closed everything", and restoring
   * against it would silently drop every tab. A library that never arrives
   * leaves the ref false, so the stored ids survive for the next start.
   */
  const restoredPapers = useRef(false)
  useEffect(() => {
    if (!configHydrated || restoredPapers.current || lib === null) return
    restoredPapers.current = true
    const { list, active } = restoreOpenPapers(
      restoredOpenPapers?.ids ?? [],
      restoredOpenPapers?.activeId ?? null,
      docs
    )
    if (!list.length) return
    setOpenPapers(list)
    if (active) activatePaper(active)
    // activatePaper is rebuilt on every render; this effect is deliberately
    // one-shot rather than driven by its identity.
  }, [configHydrated, lib, docs, restoredOpenPapers])

  /** Arrow keys move `selId` through the list without opening a tab. That
   *  selection must not erase which paper the tab bar brings back, so the
   *  last id that actually belonged to a tab is kept separately. */
  const activePaperId = useRef('')
  // Tabs are persisted and bounded by MAX_OPEN_PAPERS, but the array was
  // walked on every render of the window — each keystroke of the search box,
  // each progress tick of a sync. One identity set follows the list itself.
  const openPaperIds = useMemo(() => new Set(openPapers.map((p) => p.id)), [openPapers])
  if (openPaperIds.has(selId ?? '')) activePaperId.current = selId ?? ''

  /** Only ids and the on-screen tab are written. The debounce keeps clicking
   *  through a result list from rewriting config.json once per row, and the
   *  mount guard keeps the hydrate from being written straight back. */
  usePersistAfterMount(
    [openPapers, activePaperId.current],
    () => {
      void writeConfig(openPaperConfigFor(openPapers, activePaperId.current))
    },
    OPEN_PAPERS_PERSIST_DEBOUNCE_MS,
    configHydrated
  )

  /** Saving a search captures the three things that shape the list: the text,
   *  the folder and the starred filter.  Sort order is deliberately not part
   *  of it — it is a view of the same rows, not part of the question. */
  const saveSearch = () => {
    if (saved.length >= MAX_SAVED_SEARCHES) {
      warnSavedLimit(translator('最多保存 {n} 个搜索，先删掉一个再保存', { n: MAX_SAVED_SEARCHES }))
      return
    }
    const parts = [
      query.trim() ? `“${query.trim()}”` : '',
      folderId ? folders.find((f) => f.id === folderId)?.name ?? '' : '',
      ...filters.map((k) => FILTER_LABEL[k])
    ].filter(Boolean)
    if (!parts.length) return
    setAsk({
      title: '给这个搜索起个名字',
      initial: parts.join(' · '),
      onOk: (name) => {
        setAsk(null)
        if (!name) return
        addSearch(name)
      }
    })
  }

  const addSearch = (name: string) => {
    if (saved.length >= MAX_SAVED_SEARCHES) {
      warnSavedLimit(translator('最多保存 {n} 个搜索，先删掉一个再保存', { n: MAX_SAVED_SEARCHES }))
      return
    }
    const next: SavedSearch[] = [
      ...saved,
      {
        id: 's' + Date.now().toString(36),
        name,
        query: query.trim(),
        folderId,
        starred: filters.includes('star'),
        filters: [...filters],
        // The scope is part of the question. Without it, reopening a search
        // saved under "PDF 正文" silently asked the whole catalogue instead.
        scope
      }
    ]
    setSaved(next)
    setActiveSearch(next[next.length - 1].id)
    writeConfig({ savedSearches: next })
  }

  /** Stable props for the memoised panes: a keystroke in the search box or a
   *  sync progress tick must not redraw the folder tree, the virtualised
   *  table or the result cards. These only use setState, module constants and
   *  other stable callbacks. */
  const applySearch = useCallback((s: SavedSearch) => {
    // A saved search is a question about the catalogue table. Restoring it
    // has to bring that table back, or the highlighted name and its count
    // describe a list that is not on screen. The scope is restored with it:
    // the badge counts use the live scope's haystack, so a search saved under
    // a narrower scope must not come back with "all" under its old name.
    const restoredScope = savedSearchScopeOr(s.scope)
    setScope(restoredScope)
    const inFullText = savedSearchScopeOwnsFullText(restoredScope)
    setView(inFullText ? { kind: 'fulltext' } : LIBRARY)
    setQuery(s.query)
    if (inFullText) {
      // The same three side effects `onScope` owns when the reader picks the
      // body scope: carry the term over, read the local index and publish
      // through the epoch-gated door. Otherwise the panel opens empty over
      // a query the saved search already answered.
      setFtQuery((q) => (q.trim() ? q : s.query.trim()))
      void readFtStatus()
        .then((st) => { if (st) setFtStat(st) })
        .catch((e) => ignoreFailure(FAILURE.indexStatusOptional, e))
    }
    setFolderId(s.folderId)
    // Before `filters` existed only the star switch survived a save, while
    // the name and the count still claimed "未读 / 没有本地 PDF" etc.
    setFilters(
      (s.filters?.filter((k) => LIST_FILTERS.includes(k as ListFilter)) as
        | ListFilter[]
        | undefined) ?? (s.starred ? ['star'] : [])
    )
    setActiveSearch(s.id)
    setMulti([])
  }, [setFtQuery, readFtStatus, setFtStat])

  const deleteSearch = useCallback(async (id: string) => {
    const s = saved.find((x) => x.id === id)
    const go = await askConfirm({
      title: '删除保存的搜索「{name}」？',
      vars: { name: s?.name ?? '' },
      body: '保存的搜索没有回收站，删掉就没了。',
      ok: '删除'
    })
    if (!go) return
    const next = saved.filter((x) => x.id !== id)
    setSaved(next)
    if (activeSearch === id) setActiveSearch(null)
    writeConfig({ savedSearches: next })
  }, [saved, activeSearch, askConfirm])

  /** A view is the column layout and nothing else: saving one must not quietly
   *  change which rows are on screen, which is what folding the sort or the
   *  filter into it would do. */
  const changeCols = useCallback((next: ColKey[]) => {
    setCols(next)
    writeConfig({ cols: next })
  }, [])

  /**
   * A press on a column header is a request about how to read the list, and
   * it is written through: finding the order reset to newest-first on
   * Monday after pressing a header twice on Friday is the kind of small
   * betrayal that makes a tool feel like it is not listening.  Pressing the
   * same header again flips the direction rather than starting over, which
   * is the only reason a second press is ever needed.
   *
   * A key nobody has pressed yet starts in the direction that key is usually
   * wanted in — newest first for a year or a date, A→Z for a word.  Asking
   * for the year and getting 1974 first is being handed the answer to a
   * question nobody asked, and the second press it then costs to put right
   * is the same small betrayal one line up.
   */
  const sortBy = useCallback((k: SortKey) => {
    const next: { key: SortKey; dir: 1 | -1 } =
      sort.key === k
        ? { key: k, dir: (sort.dir * -1) as 1 | -1 }
        : { key: k, dir: SORT_DEFAULT_DIR[k] }
    setSort(next)
    writeConfig({ sort: next })
  }, [sort])

  /**
   * Move one column to a gap between two others.
   *
   * `toIndex` counts the gaps in the order as it stands, so it is a position
   * a column can be dropped into rather than an index into the list — the
   * caller does not have to know which side of the gap the dragged column
   * started on, and the off-by-one that comes with guessing is avoided.
   */
  const moveCol = useCallback((key: ColKey, toIndex: number) => {
    const from = cols.indexOf(key)
    if (from < 0) return
    const at = toIndex > from ? toIndex - 1 : toIndex
    if (at === from) return
    const next = cols.filter((k) => k !== key)
    next.splice(at, 0, key)
    changeCols(next)
  }, [cols, changeCols])

  /**
   * One column's width, or null to hand it back to its default track.
   *
   * Only the state is touched: the drag calls this once per frame and a frame
   * is not a unit of anything worth writing down.
   */
  const setColWidth = useCallback((key: ColKey, w: number | null) => {
    setColWidths((prev) => {
      if (w == null) {
        if (prev[key] == null) return prev
        const next = { ...prev }
        delete next[key]
        return next
      }
      if (prev[key] === w) return prev
      return { ...prev, [key]: w }
    })
  }, [])

  /**
   * Written once the dragging has stopped.
   *
   * Not from the drag's own mouse-up, which still holds the width from before
   * the last move, and not on every frame, which would be a hundred writes to
   * a file nobody asked to touch.  The pane widths are remembered the same way
   * for the same two reasons.
   */
  usePersistAfterMount(
    [colWidths],
    () => {
      void writeConfig({ colWidths })
    },
    COLUMN_WIDTH_PERSIST_DEBOUNCE_MS,
    configHydrated
  )

  /** Both user-grown config lists are bounded. Refuse the press before the
   *  naming dialog rather than dropping the new entry after the reader has
   *  already typed a name, and say what to do instead of answering nothing. */
  const warnSavedLimit = (message: string) =>
    flashBatch(message, BATCH_FAILED_MESSAGE_VISIBLE_MS)

  const saveView = () => {
    if (views.length >= MAX_SAVED_VIEWS) {
      warnSavedLimit(translator('最多保存 {n} 个视图，先删掉一个再保存', { n: MAX_SAVED_VIEWS }))
      return
    }
    setAsk({
      title: '给这个视图起个名字',
      initial: translator('{n} 列', { n: cols.length }),
      onOk: (name) => {
        setAsk(null)
        if (!name) return
        const next: SavedView[] = [
          ...views,
          { id: 'v' + Date.now().toString(36), name, cols: [...cols] }
        ]
        setViews(next)
        writeConfig({ views: next })
      }
    })
  }

  const applyView = (v: SavedView) => changeCols(normaliseCols(v.cols))

  const deleteView = async (id: string) => {
    const v = views.find((x) => x.id === id)
    const go = await askConfirm({
      title: '删除视图「{name}」？',
      vars: { name: v?.name ?? '' },
      body: '视图只是一套列的排布，删掉不影响文献本身。',
      ok: '删除'
    })
    if (!go) return
    const next = views.filter((x) => x.id !== id)
    setViews(next)
    writeConfig({ views: next })
  }

  /** One walk over the library answers every saved-search badge, instead of
   *  one `docs.filter` per saved search. The counter also keeps each row's
   *  answers keyed on the row's own derived forms, so a star toggle asks the
   *  saved-search predicates again for exactly one row instead of N×S. */
  const savedCounter = useMemo(() => createSavedCountCounter(), [])
  const savedCounts = useMemo(
    () => savedCounter.counts({
      docs,
      saved,
      subtree: tree.subtree,
      testFor: (k) => FILTER_TEST[k as ListFilter],
      haystack,
      foldedHay,
      corpusWords,
      compactFoldedHay,
      corpusVersion,
      versionFor: (d) => hayCache.formsFor(d, scope, noteMap[d.id]).version
    }),
    [saved, docs, tree, haystack, foldedHay, corpusWords, compactFoldedHay,
      corpusVersion, noteMap, scope, hayCache, savedCounter]
  )

  // The anchor is an index into the current list, so anything that reshapes
  // the list invalidates it. Without this, clicking row 100 in a wide list
  // and then narrowing it to three rows with a search would span from an
  // index that no longer points at the paper it was set on.
  useEffect(() => {
    lastIdx.current = null
  }, [query, folderId, filters, sort, scope])

  /**
   * Selection follows the file manager the user already knows: shift-click
   * spans a range, ctrl-click toggles one, a plain click replaces.  The last
   * clicked index is the anchor for the next range, and it is kept in a ref
   * because it is not something the table should re-render for.
   */
  const onRowSelect = useCallback((
    d: Doc,
    index: number,
    mod: { shift: boolean; add: boolean }
  ) => {
    const anchor = lastIdx.current
    // The shift range needs the list as it stands at the press, not a new
    // callback for every filter or sort answer. Both panes are memoised, so
    // putting `filtered` in the dependency array used to hand every row a
    // new `onSelect` on each keystroke; the live ref already carries the
    // same answer for the window listener (see `filteredRef` above).
    const rows = filteredRef.current
    let active: Doc | undefined = d
    if (mod.shift && anchor != null && anchor >= 0 && anchor < rows.length) {
      const a = Math.min(anchor, index)
      const b = Math.max(anchor, index)
      setMulti(rows.slice(a, b + 1).map((x) => x.id))
    } else if (mod.add) {
      const next = toggleRowSelection(multiRef.current, d, docsByIdRef.current)
      multiRef.current = next.ids
      setMulti(next.ids)
      active = next.active
    } else {
      setMulti([d.id])
    }
    // Shift 的锚点仍是点击行；预览和单篇复制、导出跟随活动行。
    lastIdx.current = index
    if (active) openPaper(active, null)
    else setSelId(null)
  }, [openPaper])

  /**
   * A click on the empty part of either list drops the selection, the way a
   * file manager answers it. Esc and the batch bar only drop the *multi*
   * selection and deliberately keep the paper that is open; a click on blank
   * space is the reader saying "nothing is selected now". The reading pane
   * then leaves once no tab is left to bring a paper back (see
   * `rightPaneVisible`), while an open tab keeps the pane and its bar. The
   * shift anchor is reset because the next shift-click must not span from a
   * row that is no longer selected.
   *
   * Nothing happens when there is nothing to clear: an idle click should not
   * re-render a virtualised list of thousands of rows.
   */
  const clearSelection = useCallback(() => {
    if (!selId && !pinned && multi.length === 0) return
    setMulti([])
    setSelId(null)
    setPinned(null)
    lastIdx.current = null
  }, [selId, pinned, multi.length])

  /**
   * Move the selection without opening anything, which is what an arrow key
   * has to do.  Deliberately not `onRowSelect`: that also switches the right
   * pane, and walking down the list with the arrows would then open a PDF per
   * row.
   */
  const selectOnly = (index: number) => {
    const d = filtered[index]
    if (!d) return
    lastIdx.current = index
    setMulti([d.id])
    setSelId(d.id)
  }

  /** Where the arrows start from: the selected row, or just outside the list
   *  when nothing is selected yet, so the first press lands on the first row
   *  rather than the second. */
  const stepSel = (delta: number) => {
    const cur = selId ? (filteredIndex.get(selId) ?? -1) : -1
    const next = stepIndex(cur, delta, filtered.length)
    if (next !== null) selectOnly(next)
  }

  /** Membership is asked about on every row and in every batch action. A
   *  linear `includes` over an array that Ctrl+A can fill with the whole
   *  library turns one selection into O(n·m) comparisons, several of them in
   *  a single render. One set and one filtered list serve every caller. */
  const multiSet = useMemo(() => new Set(multi), [multi])
  const selectedDocs = useMemo(
    () => docs.filter((d) => multiSet.has(d.id)),
    [docs, multiSet]
  )
  /** The number on the batch download button. It used to be an IIFE in the
   *  JSX that filtered the whole selection on every render — including every
   *  progress tick of the very download the button starts. One counted loop
   *  on the already-memoised selection, and no intermediate array. */
  const needPdfCount = useMemo(() => {
    let n = 0
    for (const d of selectedDocs) if (d.file_attached && !d.localPdf) n++
    return n
  }, [selectedDocs])

  /** What an export or a batch action applies to: the multi-selection when
   *  there is one, else the single selected row, else the whole view. */
  const target = useMemo(() => {
    if (multi.length > 1) return selectedDocs
    if (selected) return [selected]
    return filtered
  }, [multi.length, selected, filtered, selectedDocs])

  /** What `复制引文` and its Ctrl+Shift+C shortcut apply to. Exporting the
   *  whole view when nothing is selected is useful (the button says so), but
   *  the same fallback on a clipboard command replaced everything the reader
   *  had copied with the citations of every visible row — and left the toolbar
   *  enabled while its own disabled reason says 先选中一条文献. A clipboard
   *  command needs an explicit selection, never a default population. */
  const citationTarget = useMemo(() => {
    if (multi.length > 1) return selectedDocs
    return selected ? [selected] : []
  }, [multi.length, selected, selectedDocs])

  /**
   * How a batch ends.  A clean run is a momentary note; a run that lost
   * something goes to the banner that stays, and names what was lost,
   * because "some of them failed" is not something anybody can act on.
   */
  const reportBatch = (what: string, ok: number, failed: string[]) => {
    // `what` is a dictionary key, so the verb is translated before it is
    // dropped into another whole sentence; a sentence assembled from a
    // translated verb around Chinese quantifiers is not a key any more.
    const verb = translator(what)
    if (!failed.length) {
      flashBatch(translator('{what} {n} 条', { what: verb, n: ok }), BATCH_CLEAN_MESSAGE_VISIBLE_MS)
      return
    }
    flashBatch(
      translator('{what} {n} 条，{m} 条失败', {
        what: verb, n: ok, m: failed.length
      }),
      BATCH_FAILED_MESSAGE_VISIBLE_MS
    )
    // `failed` is the whole batch's name list (`runBatch` maps every failed
    // item), so joining it verbatim makes a thousand-paper failure a banner
    // of thousands of lines that pushes the actionable header off screen.
    // The import batch already owns `formatFileNames`: name the first few,
    // count the rest, and keep the header's honest `{m}` total.
    setErr(
      translator('{what}时有 {m} 条没成功（其余 {n} 条已生效）：', {
        what: verb, m: failed.length, n: ok
      }) + '\n' + formatFileNames(failed)
    )
  }

  /** One progress line for every batch, so a long run never reports its
   *  counts in a language the reader has already switched away from. The
   *  stage is set once per run (only `what` changes it), so the screen
   *  reader hears one sentence rather than each increment. */
  const batchProgress = (what: string, done: number, total: number) => {
    setBatchProgressLine(
      translator('{what} {done}/{total}…', {
        what: translator(what), done, total
      })
    )
    setBatchStage(translator(what))
  }

  /** Drop every condition that is narrowing the list, so an empty table is
   *  not a dead end. */
  const clearFilters = useCallback(() => {
    setQuery('')
    setFolderId(null)
    setActiveSearch(null)
    setFilters([])
  }, [])

  /**
   * What the × in the search box does.
   *
   * It ends the search and nothing else: the folder and the filter switches
   * stay where they are, because they are not in this box and a reader who
   * cleared a typo did not ask to be moved out of a folder.  Full-text mode is
   * left as well — it is a mode of this box, and the way out of it used to be
   * pressing the same 「全文」 toggle that got in.
   */
  const clearSearch = useCallback(() => {
    setQuery('')
    setFtQuery('')
    setActiveSearch(null)
    setScope((s) => (s === 'body' ? 'all' : s))
    setRefsHits([])
    setView((v) => (v.kind === 'fulltext' ? LIBRARY : v))
    // focus goes back to the box: the reader was typing in it a moment ago and
    // a click on the × leaves nothing focused at all otherwise
    searchRef.current?.focus()
  }, [setFtQuery])

  /** Forget the suggested terms without touching the word in the box. A
   *  settle timer already in flight is cancelled too, or it would put the
   *  very term just cleared back at the top a moment later. */
  const clearRecentSearches = useCallback(() => {
    if (recentTimerRef.current !== null) {
      clearTimeout(recentTimerRef.current)
      recentTimerRef.current = null
    }
    recentSearchesRef.current = []
    setRecentSearches([])
    void writeConfig({ recentSearches: [] })
  }, [setRecentSearches])

  /** Typing a new query is not the saved search that was highlighted: the
   *  name in the sidebar must not keep claiming a filter the box no longer
   *  matches. */
  const onQuery = (v: string) => {
    setQuery(v)
    setActiveSearch(null)
  }

  /** The scope and the middle pane are one decision. Choosing the PDF body
   *  puts the full-text panel on screen; leaving it must not strand the
   *  selector saying "body" over a library table. */
  const onScope = (next: SearchScope) => {
    setScope(next)
    setActiveSearch(null)
    if (next === 'body') {
      setView({ kind: 'fulltext' })
      if (!ftQuery.trim()) setFtQuery(query.trim())
      void readFtStatus()
        .then((s) => { if (s) setFtStat(s) })
        .catch((e) => ignoreFailure(FAILURE.indexStatusOptional, e))
    } else if (next === 'references') {
      setView(LIBRARY)
    } else {
      setView((v) => (v.kind === 'fulltext' ? LIBRARY : v))
    }
  }

  /** From "nothing matched in the metadata" to actually asking the PDFs.
   *  The empty state used to describe the 全文 button in a sentence and leave
   *  the reader to find it on the bar; carrying the word over makes the way
   *  out one press. The index status is a best-effort read: the panel has its
   *  own 建索引 button for the reader to press if it is needed. */
  const searchInFullText = (q: string) => {
    setFtQuery(q)
    setScope('body')
    setActiveSearch(null)
    setView({ kind: 'fulltext' })
    void readFtStatus()
      .then((s) => { if (s) setFtStat(s) })
      .catch((e) => ignoreFailure(FAILURE.indexStatusOptional, e))
  }

  /**
   * What the empty table says.  "没有匹配的文献" covered an empty library, a
   * filter that excluded everything and a search that hit nothing, which are
   * three different situations and — for the last two — have three different
   * ways out.
   */
  /** The empty state only needs one folder's name, not the whole tree. Folder
   *  renames used to rebuild the empty JSX and with it both memoised list
   *  surfaces, even though no row of the list had changed. */
  const emptyFolderName = useMemo(
    () => (folderId ? folders.find((x) => x.id === folderId)?.name ?? null : null),
    [folderId, folders]
  )
  /** Building an index sends a fresh `ftStat` object every 300 ms for minutes.
   *  The empty state only asks whether the index is still empty, so a boolean
   *  keeps a progress tick from rebuilding this JSX and with it both memoised
   *  list surfaces. */
  const ftIndexEmpty = !!ftStat && ftStat.indexed === 0
  const emptyState = useMemo(() => {
    if (!docs.length) {
      if (startView === 'loading') {
        // A cold twelve-megabyte read, or the same read on a network drive,
        // can take seconds. One static sentence gave the reader no way to
        // tell "still reading" from "stuck", which is exactly when they
        // restart the app and start the read over. The shared dot says the
        // work is alive without reserving its own row.
        return <div className="empty" role="status"><span className="busy-dot" />{translator('正在读取本地文献库…')}</div>
      }
      const canRetry = startView === 'failed' || startView === 'unavailable'
      return (
        <div className="empty">
          {canRetry ? (
            <>
              <p role="status">{startView === 'failed'
                ? translator('本地文献库读取失败。') : translator('未读到本地文献库。')}</p>
              <p className="sub">{startView === 'failed'
                ? translator('请检查文献库文件的读取权限或从备份恢复后重试。重新读取不会覆盖文件。')
                : translator('如果这台设备上已有文献，可以重新读取。这个操作不需要账号，也不会同步云端。')}</p>
              <button onClick={retryLocalRead}>{translator('重新读取本地库')}</button>
            </>
          ) : (
            <>
              <p>{translator('本地库还没有文献。')}</p>
              <p className="sub">{translator('拖入 PDF 或点下面的按钮导入，都不需要账号；只有同步云端需要。')}</p>
              <p className="sub">{translator('没有 PDF 也能先建阅读清单：贴一个 DOI 或 arXiv id 就行。')}</p>
            </>
          )}
          {startView !== 'failed' && (
            <button onClick={() => void openImportFiles()}>
              {translator('导入 PDF…')}
            </button>
          )}
          {/* The magic-wand path is the shortest way into this app for a
              reader with no files and no account. Hiding it in 导入 ▾ made
              the empty library offer only the two heavier options, and
              putting `primary` on the button that needs a local PDF argued
              against the sentence directly above it. */}
          {startView !== 'failed' && (
            <button className="primary" onClick={() => setView({ kind: 'add' })}>
              {translator('按标识符添加…')}
            </button>
          )}
          {startView !== 'failed' && hasToken !== null && (
            <button onClick={() => setShowSetup(true)}>
              {hasToken ? translator('查看同步选项') : translator('接入 Mendeley 账号…')}
            </button>
          )}
        </div>
      )
    }
    const bits: string[] = []
    // The wording has to describe the list that is actually on screen. The
    // box can be one keystroke ahead of the deferred filter; using `query`
    // here quoted a word the list had not been asked about yet, and each
    // keystroke rebuilt this JSX, defeating memo on both list surfaces.
    if (deferredQuery.trim()) {
      bits.push(translator('「{query}」', { query: deferredQuery.trim() }))
    }
    if (emptyFolderName) {
      bits.push(translator('文件夹「{name}」', { name: emptyFolderName }))
    }
    for (const k of filters) bits.push(translator(FILTER_LABEL[k]))
    return (
      <div className="empty" role="status">
        <p>{bits.length
          ? translator('{bits} 之下没有文献', { bits: bits.join(' · ') })
          : translator('没有匹配的文献')}</p>
        {/*
          The most common of these is a term that is in the paper but not in
          its title or abstract, and the answer is in the same toolbar.  Saying
          so is worth more than the count of what did not match.
        */}
        {deferredQuery.trim() && view.kind !== 'fulltext' && isMetadataScope(scope) ? (
          <>
            <p className="sub">
              {translator('搜的是书目字段：标题、作者、期刊、摘要、标签和你写的笔记。PDF 正文里的内容要用「全文」搜索{hint}。', {
                hint: ftIndexEmpty ? translator('（要先建一次索引）') : ''
              })}
            </p>
            <button className="ft-empty-action" onClick={() => searchInFullText(deferredQuery.trim())}>
              {translator('用这个词搜 PDF 正文')}
            </button>
          </>
        ) : null}
        {/* Keep the reader's word and folder when only the switches made the
            list empty: throwing away the whole context to remove one switch is
            the kind of reset that has to be set up again afterwards. */}
        {filters.length ? (
          <button className="ft-empty-action" onClick={() => setFilters([])}>
            {translator('只清空筛选')}
          </button>
        ) : null}
        {bits.length ? (
          <button className="ft-empty-action" onClick={clearFilters}>
            {translator('清空这些条件')}
          </button>
        ) : null}
      </div>
    )
  }, [docs.length, startView, retryLocalRead, hasToken, translator, deferredQuery, folderId,
    emptyFolderName, filters, view.kind, ftIndexEmpty, clearFilters, scope])

  const {
    message: batchMsg,
    flash: flashBatchMessage,
    show: showBatchMessage,
    clear: clearBatchMessage
  } = useFlashMessage()

  /** A counted progress line is a visual counter, not a status announcement.
   *  `pdf-msg` is the one row that carries short, one-shot receipts and has a
   *  polite region for them; `runBatch` used to overwrite it with `3/20…`,
   *  `4/20…` on every completed item, so a twenty-item batch announced the
   *  same sentence twenty times. The counted line now has its own state with
   *  `aria-live="off"`, and the sr-only region says the stage once. Every
   *  one-shot message (flash, show or clear) retires the progress line, so
   *  a finished batch never leaves a stale counter behind. */
  const [batchProgressLine, setBatchProgressLine] = useState<string | null>(null)
  const [batchStage, setBatchStage] = useState<string | null>(null)
  const retireBatchProgress = () => {
    setBatchProgressLine(null)
    setBatchStage(null)
  }
  const flashBatch = (message: string, ms: number) => {
    retireBatchProgress()
    flashBatchMessage(message, ms)
  }
  const showBatch = (message: string) => {
    retireBatchProgress()
    showBatchMessage(message)
  }
  const clearBatch = () => {
    retireBatchProgress()
    clearBatchMessage()
  }

  /** The citation press and the three row-menu clipboard presses share one
   *  short visible duration, so the named constant keeps one call site. */
  const flashCopyReceipt = (line: string) =>
    flashBatch(line, CITATION_COPIED_MESSAGE_VISIBLE_MS)

  const { undo, undoing, pushUndo, doUndo, undoRef } = useUndo((e) =>
    setErr(friendlyError(e, translator('撤销失败'), translator))
  )
  navRef.current = {
    step: stepSel,
    edge: (end) => selectOnly(end ? filtered.length - 1 : 0),
    // Enter means "open this one": the reader when there is a PDF, otherwise
    // the details, which is where a download would be started from
    open: () => {
      if (selected) setRightTab(selected.localPdf ? 'pdf' : 'details')
    },
    del: () => {
      if (selected) void trashDocs([selected])
    }
  }

  /** Bring a trashed document back, locally as well as in the cloud. The
   *  throwing half is what the batch pool needs to count a failure; the
   *  single-paper path below turns the same error into one readable line.
   *  A batch hands in a collector so two hundred restores do not hand React
   *  two hundred whole-library commits; see `restoreBatch.ts`. */
  const readmitDoc = async (d: Doc, collect?: (id: string, back: Doc) => void): Promise<void> => {
    // `trash:restore` only writes library.json after the cloud confirms.
    // Inserting the cached copy into React state on failure would put a row
    // on screen that the next pull either deletes as a stale addition or
    // keeps forever, disagreeing with the disk until a restart.
    // The batch pool already puts a ceiling on each restore; the single
    // paper and rollback paths go through the same unbounded invoke. A lost
    // channel left the undo with no failure line and no completed list.
    const back = await cloudActionAnswer(window.api.restoreDoc(d.id), IPC_CLOUD_ACTION_TIMEOUT_MS)
    if (collect) collect(d.id, back)
    // A restore answer that only echoes the row on screen owes no commit:
    // `applyRestoredDocs` hands back the same array in that case.
    else setLib((l) => {
      if (!l) return l
      const rows = applyRestoredDocs(l.docs, new Map([[d.id, back]]))
      return rows === l.docs ? l : { ...l, docs: rows }
    })
  }

  const readmit = async (d: Doc) => {
    try {
      await readmitDoc(d)
    } catch (e) {
      setErr(translator(ROLLBACK_REASON_LINE, {
        reason: friendlyError(e, translator('撤销删除失败'), translator)
      }))
    }
  }

  /** Undo of a batch delete, or rollback of a half-done merge. Both used to
   *  await one cloud restore at a time with no progress and only the last
   *  failure visible, so a hundred papers took a hundred round trips end to
   *  end and a partial answer looked like a clean one. The same bounded pool
   *  as every other batch gives it lanes, a ceiling and an honest summary. */
  const restoreDocs = async (list: Doc[]) => {
    if (!list.length) return
    // One cloud answer per paper, but only one library commit per handful.
    // Each commit used to re-run the sort, the haystack and every memo over
    // the whole library, so undoing a big delete made the window stutter for
    // the entire duration of the restore. The final flush is in `finally`:
    // a stop, a failure or an early return still owes the reader the rows it
    // already got back from the cloud.
    const pendingRestores = new Map<string, Doc>()
    const flushRestores = () => {
      if (!pendingRestores.size) return
      const batch = new Map(pendingRestores)
      pendingRestores.clear()
      setLib((l) => {
        if (!l) return l
        const rows = applyRestoredDocs(l.docs, batch)
        return rows === l.docs ? l : { ...l, docs: rows }
      })
    }
    let reason: unknown = null
    let ok = 0
    let failed: string[] = []
    try {
      const result = await runBatch(
        list,
        (d) => d.title || d.id,
        async (d) => {
          try {
            await readmitDoc(d, (id, back) => pendingRestores.set(id, back))
            if (shouldFlushRestores(pendingRestores.size, RESTORE_FLUSH_EVERY)) flushRestores()
          } catch (e) {
            reason ??= e
            throw e
          }
        },
        (done, total) => batchProgress(RESTORE_PROGRESS, done, total)
      )
      ok = result.ok
      failed = result.failed
    } finally {
      flushRestores()
    }
    const summary = rollbackSummary(ok, failed.length)
    flashBatch(
      translator(summary.key, summary.vars),
      summary.clean ? BATCH_CLEAN_MESSAGE_VISIBLE_MS : BATCH_FAILED_MESSAGE_VISIBLE_MS
    )
    if (summary.clean) return
    const lines = [translator(ROLLBACK_FAILED_LINE, rollbackFailedVars(ok, failed.length))]
    if (reason !== null) {
      lines.push(translator(ROLLBACK_REASON_LINE, {
        reason: friendlyError(reason, translator('撤销删除失败'), translator)
      }))
    }
    setErr(lines.concat(formatFileNames(failed)).join('\n'))
  }

  /** Put a record's fields back, one call each: a field the API refuses to
   *  clear must not stop the others from being restored. Only the fields the
   *  cloud really accepted are put back on screen — writing the whole
   *  `prev` back used to show a successful revert over a record that still
   *  held the merged values, with no line explaining what happened. */
  const revertFields = async (id: string, prev: Record<string, unknown>) => {
    const restored: Record<string, unknown> = {}
    let failure: unknown = null
    let reported = false
    for (const [k, v] of Object.entries(prev)) {
      if (v === undefined) continue
      try {
        // One field per call still matters, but an invoke with no ceiling
        // could hang the whole undo of a merge: the next field, the undo
        // registration and the failure line all waited behind it.
        await raceWithTimeout(window.api.patchDoc(id, { [k]: v }), IPC_CLOUD_ACTION_TIMEOUT_MS)
        restored[k] = v
      } catch (e) {
        // The reader should not wait out the rest of a thirteen-call chain
        // before learning that the first field could not be restored. Only
        // the first failure gets a line; later ones stay in `failure` for
        // the console, and the loop still tries every remaining field.
        if (!reported) {
          reported = true
          failure = e
          setErr(friendlyError(failure, translator('恢复字段失败'), translator))
        }
      }
    }
    if (Object.keys(restored).length) {
      setLib((l) =>
        libraryDocsAnswer(l, (docs) =>
          mapDocumentAnswer(docs, id, (d) => ({ ...d, ...restored }))
        )
      )
    }
  }

  /**
   * The file name template.  Setting it is harmless, but it only affects
   * downloads until the user says to rename what is already on disk, and
   * renaming is shown as a preview first because it moves real files.
   */
  /** Pick where PDFs live.  Changing it resyncs, because the whole point of
   *  the directory is which of the documents have a file on disk. */
  const pickDir = () => actionGuard.run('选择 PDF 目录', async () => {
    // A native picker is a place the reader spends time, not a stalled
    // request, but it still needs a ceiling: this invoke holds the shared
    // action gate, and a lost channel used to lock every gated action for
    // the rest of the session with no failure line at all.
    const p = await userDialogAnswer(window.api.pickPdfDir())
    if (!p) return
    setPdfDir(p)
    await doSync()
    // A pull with no cloud changes skips attachPdfs; force the re-match
    // against the new directory instead of leaving stale paths on screen.
    // The last, heaviest step of choosing a new PDF folder enumerates the
    // directory, re-matches every title and writes a full library snapshot.
    // A lost channel here held the shared action gate with no failure line.
    const reattached = await raceWithTimeout(
      window.api.reattachPdfs(), IPC_LOCAL_WRITE_TIMEOUT_MS,
      () => unresponsiveIpcError(IPC_LOCAL_WRITE_TIMEOUT_MS)
    )
    // The folder could not be listed: the answer says so instead of handing
    // back a library whose localPdf paths were all cleared. Leave the rows
    // alone and tell the reader exactly what to fix before trying again.
    if ('error' in reattached) {
      const line = translator('PDF 目录读不出来，本地 PDF 的对应关系保持原样。请检查目录权限或网络盘连接，再到设置里重选一次目录。')
      setReattachErrLine(line)
      setErr(line)
      return
    }
    setReattachErrLine(null)
    // The answer is a whole-table snapshot from before the local write. Only
    // the attachment field it owns may land on the rows on screen now: a star
    // or a restored paper saved during the folder listing must survive it.
    if (reattached.length) setLib((l) => {
      if (!l) return l
      const docs = applyReattachAnswer(l.docs, reattached)
      return docs === l.docs ? l : { ...l, docs }
    })
  })

  /** The full-text page budget.  Dropping the index is the point, and a
   *  setting that only takes effect after a restart reads as one that did
   *  nothing; but it is also the most expensive thing in Settings, and a
   *  single blur of the number field used to void hundreds of megabytes of
   *  built index. The question goes before the gate so an open dialog does
   *  not hold the one shared action gate against unrelated commands. */
  const changeFtPages = async (n: number) => {
    const next = clampFullTextPages(n)
    if (next === ftPages) return
    const go = await askConfirm({
      title: '把每篇索引页数改成 {pages}？',
      vars: { pages: formatFullTextPageBudget(next, translator('全部')) },
      body: '现有的全文索引会丢掉，要重新建一次才能搜到 PDF 正文。书目、笔记和标注不受影响。',
      ok: '改页数并重建',
      cancel: '先不改'
    })
    if (!go) return
    return actionGuard.run('修改全文检索页数', async () => {
      setFtPages(next)
      await writeConfig({ ftPages: next })
      // A status read failing must not turn an already-saved page budget into
      // an unhandled rejection; keep the last known status in that case.
      const stat = await readFtStatus({ outsideView: true })
      if (stat) setFtStat(stat)
    })
  }

  const { bodyRef, effective, dragLeft, dragRight, setLeft, setRight } = usePaneWidths({
    leftW,
    rightPct,
    setLeftW,
    setRightPct,
    configHydrated
  })

  /** Both steps of a template rename own one bar. The `check` pass was the
   *  last long disk action in this window with neither progress nor a stop:
   *  the reader pressed "改名" and saw nothing until the confirmation box
   *  appeared. The bar is independent of the action gate, like the export and
   *  download bars, and retires with the invoke that owns it. */
  const [renameRun, setRenameRun] = useState<RenameProgress | null>(null)
  const [renameStopping, setRenameStopping] = useState(false)
  /** The rename invoke has the same shape as the export one: a progress
   *  subscription installed in the middle of a long chain, retired in the
   *  invoke's `finally`. A renderer that goes away first used to keep a
   *  listener writing into a dead tree for the rest of a three-minute pass.
   *  The controller is the export run's, generalised by what it owns: one
   *  unsubscribe, one alive flag, StrictMode's second mount. */
  const renameLife = useRef(createExportRunLife())
  /** The rename cancel's own synchronous claim, separate from the run life
   *  that scopes its answers. */
  const renameStopClaim = useRef(createPressClaim())
  /** The main process caps a rename pass at 64 pushes, but every one of
   *  them still rendered the whole window for a number on the bar. */
  const renameProgress = useRef(createRunProgressPublisher())
  useEffect(() => {
    renameLife.current.revive()
    return () => renameLife.current.dispose()
  }, [])
  const cancelRename = async () => {
    if (renameStopping) return
    if (!renameStopClaim.current.claim()) return
    // The rename invoke in `renameStep` asks `renameLife.mayReport()` before
    // every write. Stopping was the one door in the same cluster that wrote
    // three times unguarded, so a timeout after the tree retired still put
    // 停止改名失败 over an unrelated screen.
    if (!renameLife.current.mayReport()) return
    setRenameStopping(true)
    try {
      // The cancel only raises a local stop flag; the neutral ceiling keeps
      // a lost channel from being reported as a network failure.
      await raceWithTimeout(
        window.api.cancelRenamePdfs(), IPC_STATUS_TIMEOUT_MS,
        () => unresponsiveIpcError(IPC_STATUS_TIMEOUT_MS)
      )
    } catch (e) {
      if (renameLife.current.mayReport()) {
        setErr(friendlyError(e, translator('停止改名失败'), translator))
      }
    } finally {
      // Gate first: `mayReport()` answers for the tree's visible line, not
      // for the run's claim.
      renameStopClaim.current.release()
      if (renameLife.current.mayReport()) setRenameStopping(false)
    }
  }

  /** One bounded invoke for either step. A local channel that never answers
   *  gets the neutral failure line, not "check the connection"; the ceiling
   *  follows the number of papers so a slow disk is not called a lost channel.
   *  Progress comes on its own channel, and the listener is removed in the
   *  same `finally` that retires the bar, so no late push leaves a stale
   *  "正在检查…" on the window. */
  const renameStep = async (
    template: string,
    apply: boolean
  ): Promise<Awaited<ReturnType<typeof window.api.renamePdfs>> | null> => {
    const phase: RenameProgress['phase'] = apply ? 'rename' : 'check'
    if (!renameLife.current.mayReport()) return null
    const budgetMs = renameBudgetMs(lib?.docs?.length ?? 0, apply ? 2 : 1)
    setRenameStopping(false)
    setRenameRun({ phase, done: 0, total: 0 })
    renameProgress.current.reset()
    renameProgress.current.accept({ done: 0, total: 0 })
    const off = window.api.onRenameProgress((p) => {
      if (renameProgress.current.shouldPublish(p)) setRenameRun(p)
    })
    // A tree that went away between the confirmation and this line must not
    // start the pass; `install` removes the subscription it was just handed.
    if (!renameLife.current.install(off)) return null
    try {
      return await raceWithTimeout(
        window.api.renamePdfs(template, apply), budgetMs,
        () => unresponsiveIpcError(budgetMs)
      )
    } catch (e) {
      if (renameLife.current.mayReport()) {
        setErr(friendlyError(e, translator(apply ? '重命名本地 PDF' : '检查 PDF 文件名'), translator))
      }
      // The invoke cannot be cancelled from here, but the main process can
      // still raise its stop flag; otherwise a hung stat pass keeps owning the
      // one stop target and the next press has nothing to stop.
      void runBoundCancel(() => window.api.cancelRenamePdfs(), (e) =>
        ignoreFailure(FAILURE.renameStopAfterTimeout, e)
      )
      return null
    } finally {
      renameLife.current.retire(off)
      if (renameLife.current.mayReport()) {
        setRenameRun(null)
        setRenameStopping(false)
      }
    }
  }

  const askNameTemplate = () => {
    setAsk({
      title: 'PDF 文件名模板（可用 {title} {year} {authors} {journal} {key} {type} {doi}）',
      initial: nameTemplate,
      onOk: async (v) => {
        setAsk(null)
        const next = v.trim() || DEFAULT_PDF_TEMPLATE
        setNameTemplate(next)
        void writeConfig({ pdfNameTemplate: next })
        // Two guarded steps rather than one long action. The confirmation
        // between them is the reader's decision and may take as long as it
        // takes, so no gate is held while the box is on screen; the step that
        // moves real files is gated on its own, which is the one that must
        // never run twice.
        const outcome: { plan: Awaited<ReturnType<typeof window.api.renamePdfs>> | null } = { plan: null }
        const planned = await actionGuard.run('检查 PDF 文件名', async () => {
          outcome.plan = await renameStep(next, false)
        })
        const preview = outcome.plan
        // An oversized template is refused before a single file is read. Say
        // so instead of letting an empty preview read as "nothing to rename".
        if (planned && preview?.error) {
          setErr(translator('PDF 文件名模板太长，请缩短后重试'))
          return
        }
        // A stopped or failed check has no plan to confirm. The bar already
        // said the check was stopped, so a short line closes that story.
        if (planned && preview?.stopped) {
          flashBatch(translator('已停止检查文件名'), BATCH_CLEAN_MESSAGE_VISIBLE_MS)
        }
        if (!planned || !preview || preview.stopped || !preview.total) return
        const go = await askConfirm({
          title: '按新模板要改名 {n} 个本地 PDF',
          vars: {
            n: preview.total,
            // The sample names are reader data: they travel as one value so
            // the sentence around them stays a dictionary key.
            sample:
              preview.sample.join('\n') +
              (preview.total > preview.sample.length
                ? '\n' + translator('…还有 {n} 个', { n: preview.total - preview.sample.length })
                : '')
          },
          body: '{sample}\n\n同名的会跳过，不会覆盖。',
          ok: '改名'
        })
        if (!go) return
        void actionGuard.run('重命名本地 PDF', async () => {
          const r = await renameStep(next, true)
          if (!r) return
          await refreshLibraryFromCache()
          // a count of renamed files is not an error, and the red banner was
          // the only place it had to go, so it landed there reading as one.
          // A stopped batch says what is left behind instead of pretending
          // the plan finished; both answers share the one message duration.
          if (r.renamed || r.stopped) {
            flashBatch(
              r.stopped
                ? translator('已停止，重命名了 {n} 个文件', { n: r.renamed })
                : translator('已重命名 {n} 个文件{extra}', {
                  n: r.renamed,
                  extra: r.skipped ? translator('，跳过 {m} 个', { m: r.skipped }) : ''
                }),
              RENAME_RESULT_MESSAGE_VISIBLE_MS
            )
          }
        })
      }
    })
  }

  /**
   * Put papers into a folder, or take them out of one.
   *
   * One routine for both directions and for all three ways of starting it —
   * the batch menu, the row menu and dropping a selection onto a folder —
   * so that all of them report what happened and can be undone.  Doing it
   * three times is how one of them ends up silent.
   */
  const applyFolderBatch = async (list: Doc[], folderId: string, op: 'add' | 'remove') => {
    const inside = (d: Doc) => (d.folder_uuids ?? []).includes(folderId)
    const todo = list.filter((d) => (op === 'add' ? !inside(d) : inside(d)))
    if (!todo.length) {
      flashBatch(
        translator(op === 'add' ? '这些文献已经在这个文件夹里' : '这些文献不在这个文件夹里'),
        FOLDER_NOOP_MESSAGE_VISIBLE_MS
      )
      return
    }
    const verb = op === 'add' ? '加入' : '移出'
    const { ok: n, failed, failedItems } = await runBatch(
      todo,
      (d) => d.title || d.id,
      async (d) => {
        if (op === 'add') await window.api.addToFolder(folderId, d.id)
        else await window.api.removeFromFolder(folderId, d.id)
      },
      (done, total) => batchProgress(verb === '加入' ? '正在加入文件夹' : '正在移出文件夹', done, total)
    )
    // Only what actually landed, so a paper that failed is not recorded as
    // moved and then shown as undoable. `failed` holds names for the message;
    // two papers can share a title, so identity comes from `failedItems`.
    const moved = succeededIds(todo, failedItems)
    // A whole-library folder batch can touch thousands of rows. Membership
    // tests against an array made both this map and its undo quadratic.
    const movedSet = new Set(moved)
    setLib((l) =>
      libraryDocsAnswer(l, (docs) =>
        mapDocumentSetAnswer(docs, movedSet, (d) =>
          op === 'add' ? addFolderId(d, folderId) : removeFolderId(d, folderId)
        )
      )
    )
    reportBatch(op === 'add' ? '已加入文件夹' : '已移出文件夹', n, failed)
    if (n) {
      const undoLabel = translator('把 {n} 条{what}文件夹', {
        n,
        what: translator(verb === '加入' ? '加入' : '移出')
      })
      pushUndo(undoLabel, async () => {
        // Undo is a batch of the same cloud calls as the forward action, so
        // it goes through the same bounded pool instead of one round trip per
        // paper end to end.
        await runBatch(
          moved,
          (id) => id,
          async (id) => {
            try {
              if (op === 'add') await window.api.removeFromFolder(folderId, id)
              else await window.api.addToFolder(folderId, id)
            } catch (e) {
              if (op === 'add') reportFailure(FAILURE.undoFolderRemove, e)
              else reportFailure(FAILURE.undoFolderAdd, e)
              throw e
            }
          },
          () => {}
        )
        setLib((l) =>
          libraryDocsAnswer(l, (docs) =>
            mapDocumentSetAnswer(docs, movedSet, (d) =>
              op === 'add' ? removeFolderId(d, folderId) : addFolderId(d, folderId)
            )
          )
        )
      }, moved.length)
    }
  }

  /** The same gesture can be repeated while a hundred papers are still being
   *  filed, and dropping a selection onto a folder is easy to do twice. One
   *  gate for all three entry points, with the same visible line as every
   *  other action that refuses a second press. */
  const folderBatch = (list: Doc[], folderId: string, op: 'add' | 'remove') =>
    actionGuard.run(op === 'add' ? '加入文件夹' : '移出文件夹', () =>
      applyFolderBatch(list, folderId, op)
    )

  const batchFolder = (folderId: string) =>
    folderBatch(
      selectedDocs,
      folderId,
      'add'
    )

  /** Stable props for the memoised folder tree.
   *
   *  The tree owns 40-row windows, its own drag state and its own rename box,
   *  so a keystroke in the main search box or a sync progress tick must not
   *  redraw it. The guarded batch runner is plain by design: a ref hands the
   *  drop prop its latest value without making that prop a new closure on
   *  every render. */
  const folderBatchRef = useRef(folderBatch)
  folderBatchRef.current = folderBatch

  const selectFolder = useCallback((id: string | null) => {
    setFolderId(id)
    setActiveSearch(null)
  }, [])

  /** The tree is memoised and never receives `docs`. Reading the rows through
   *  a live ref keeps a star toggle or a one-row patch from rebuilding the
   *  whole folder tree; the gesture itself still sees the current library. */
  const docsLive = useRef(docs)
  docsLive.current = docs
  const dropOnFolder = useCallback((fid: string, ids: string[]) => {
    const droppedIds = new Set(ids)
    void folderBatchRef.current(docsLive.current.filter((d) => droppedIds.has(d.id)), fid, 'add')
  }, [])

  const renameFolder = useCallback((fid: string, name: string) =>
    void actionGuard.run('重命名文件夹', async () => {
      const f = await cloudActionAnswer(window.api.patchFolder(fid, { name }), IPC_CLOUD_ACTION_TIMEOUT_MS)
      // The cloud answer can be a minute late. Fold it into the row that is
      // current in the updater and hand back the same array on a no-op, like
      // the document row already does.
      setFolders((fs) => applyFolderAnswer(fs, f))
      setLib((l) => libraryWithFolderAnswer(l, f))
    }), [])

  const deleteFolder = useCallback(async (fid: string) => {
    const f = folders.find((x) => x.id === fid)
    const kids = (tree.subtree.get(fid) ?? [fid]).length - 1
    const go = await askConfirm({
      title: kids
        ? '删除文件夹「{name}」及其 {n} 个子文件夹？'
        : '删除文件夹「{name}」？',
      vars: { name: f?.name ?? '', n: kids },
      body: '其中的文献不会被删除，只是不再属于这个文件夹。',
      ok: '删除文件夹'
    })
    if (!go) return
    void actionGuard.run('删除文件夹', async () => {
      await cloudActionAnswer(window.api.deleteFolder(fid), IPC_CLOUD_ACTION_TIMEOUT_MS)
      const gone = new Set(tree.subtree.get(fid) ?? [fid])
      setFolders((fs) => fs.filter((x) => !gone.has(x.id)))
      setLib((l) => (l ? { ...l, folders: l.folders.filter((x) => !gone.has(x.id)) } : l))
      // The delete answer can be a minute late. Ask the updater which folder
      // the reader is looking at *now*: a click in the tree during that wait
      // must not be undone by a closure captured before the dialog closed.
      setFolderId((cur) => (cur && gone.has(cur) ? null : cur))
    })
  }, [folders, tree, askConfirm])

  const moveFolder = useCallback((fid: string, parentId: string | null) =>
    void actionGuard.run('移动文件夹', async () => {
      const f = await cloudActionAnswer(window.api.patchFolder(fid, { parent_id: parentId }), IPC_CLOUD_ACTION_TIMEOUT_MS)
      setFolders((fs) => applyFolderAnswer(fs, f))
      setLib((l) => libraryWithFolderAnswer(l, f))
    }), [])

  /**
   * The folder being looked at, if any.  "Take these out of here" is only a
   * meaningful request while there is a here, so every entry point that offers
   * it is keyed off this rather than off a folder chosen from a list.
   */
  const currentFolder = useMemo(
    () => (folderId ? folders.find((f) => f.id === folderId) ?? null : null),
    [folders, folderId]
  )

  const batchUnfolder = () => {
    if (!currentFolder) return
    void folderBatch(
      selectedDocs,
      currentFolder.id,
      'remove'
    )
  }

  // React drops a promise returned from onClick. The two selections below
  // were the only handlers handing an async function straight to it, so a
  // late throw past the batch's own catches reached the global rejection
  // banner instead of the named line the action already owns.
  const batchTrash = () => void trashDocs(selectedDocs).catch((e) =>
    setErr(friendlyError(e, translator('移入回收站失败'), translator))
  )

  /** Which of a list are worth a download: the cloud has a file and the disk
   *  does not.  Counting them is the whole point of the number on the button
   *  — a batch that downloads three of the two hundred selected is a batch
   *  that did something other than what it said, unless it said so first. */
  const needsPdf = (list: Doc[]) => list.filter((d) => d.file_attached && !d.localPdf)

  /**
   * Pull the missing PDFs down, a few at a time.
   *
   * Three lanes, not two hundred at once: the files come from S3 presigned
   * URLs and a burst is refused rather than queued, so a wide batch would
   * fail *more* papers than a narrow one.  A failure costs the paper it
   * happened on and nothing else, because there is no transaction across
   * independent downloads and one broken attachment is not a reason to give
   * up on the rest.
   *
   * The paths are collected and written back in handfuls rather than one at a
   * time: every write re-runs the filter and the sort over the whole library,
   * and doing that once per downloaded paper is the kind of cost that shows
   * up as "the app went slow while it was downloading".
   */
  const dlStop = useRef(false)
  const dlRunning = useRef(createBatchGate())
  /** A manual sync that finds PDFs while the quiet launch batch owns the
   *  gate used to be answered with nothing: tryStart failed, the files were
   *  dropped, and the sync reported success. Hold them by id until the
   *  running batch finishes, then run a second one. */
  const dlPending = useRef(new Map<string, Doc>())
  /** `quiet` marks the launch-time pull's own download, which nobody pressed
   *  a button for. The bar has to say so and offer the switch that owns it,
   *  or an unasked-for background download looks like a stuck app. */
  const [dlRun, setDlRun] = useState<{ done: number; total: number; quiet: boolean } | null>(null)
  /** The download bar was the last batch bar whose stop press had no pending
   *  answer: three lanes can still be inside a 330 s per-file ceiling after
   *  `dlStop` is set, so the button looked dead and was pressed again. */
  const [dlStopping, setDlStopping] = useState(false)
  const batchDownload = async (list: Doc[], quiet = false) => {
    // Two syncs in a row (or sync plus the batch button) used to start two
    // downloads over the same list: duplicate requests, `xxx (2).pdf`, two
    // progress bars fighting over dlRun, and two contradictory reports.
    // The launch pull shares this gate. A quiet caller has nothing to say
    // when someone else is downloading; a press or a sync must not lose the
    // files it just discovered, so hold them for the next batch.
    if (!dlRunning.current.tryStart()) {
      if (!quiet) for (const d of list) {
        if (d.file_attached && !d.localPdf) dlPending.current.set(d.id, d)
      }
      return
    }
    try {
      const need = needsPdf(list)
      if (!need.length) {
        if (!quiet) flashBatch(translator('这些本地都已经有 PDF 了'), ALL_HAVE_PDF_MESSAGE_VISIBLE_MS)
        return
      }
      dlStop.current = false
      setDlStopping(false)
      setDlRun({ done: 0, total: need.length, quiet })
      const got = new Map<string, string>()
      const failed: string[] = []
      let done = 0
      const flush = () => {
        if (!got.size) return
        const g = new Map(got)
        got.clear()
        const landed = new Set(g.keys())
        setLib((l) =>
          libraryDocsAnswer(l, (docs) =>
            mapDocumentSetAnswer(docs, landed, (x) => {
              const p = g.get(x.id)!
              return x.localPdf === p ? x : { ...x, localPdf: p }
            })
          )
        )
      }
      const queue = need.slice()
      const lanes = Math.min(quiet ? STARTUP_DOWNLOAD_LANES : DOWNLOAD_LANES, queue.length)
      // Three lanes with one ceiling each still leave the *run* unbounded.
      // One clock for the whole queue stops new work, releases the global
      // action gate and names the failure instead of a days-long busy button.
      const deadline = createActionDeadline(
        downloadRunBudgetMs(need.length, lanes, IPC_PDF_DOWNLOAD_TIMEOUT_MS)
      )
      // Progress lives at the App root, so one setState per completed file
      // re-renders the whole window once per file. The path flush is already
      // batched; the bar uses the same twenty-step ceiling as every cloud
      // batch, with a final update so it always ends at the true total.
      const every = progressEvery(need.length, BATCH_PROGRESS_STEPS)
      const work = async () => {
        for (;;) {
          deadline.check()
          const d = queue.shift()
          if (!d || dlStop.current) return
          try {
            // A lost channel here used to hold one of the three lanes
            // forever: the stop button only sets dlStop, which the loop
            // checks after the await, so neither the progress bar nor
            // dlRunning ever finished and no failure was named. The same
            // ceiling bounds the import pool's per-file download.
            const r = await raceWithTimeout(
              window.api.downloadPdf(d.id),
              IPC_PDF_DOWNLOAD_TIMEOUT_MS
            )
            if (!r.ok || !r.path) throw new Error(r.error ?? '下载失败')
            got.set(d.id, r.path)
          } catch (e) {
            // The banner only names the papers; the reason a particular
            // download failed still has to be recoverable from the console.
            console.warn('[mendeley-ng] downloadPdf:', failureDetail(e))
            failed.push(d.title || translator('(无标题)'))
          }
          // `deadline.race(pool)` retires the bar and returns as soon as the
          // run's clock is gone, but this lane can still be inside its own
          // 330 s per-file ceiling. Publishing progress or flushing paths on
          // the way out resurrected a bar with no run behind it and wrote to
          // the library after the batch gate had been released.
          if (deadline.expired()) return
          done++
          if (shouldPublishProgress(done, need.length, every)) {
            setDlRun({ done, total: need.length, quiet })
          }
          if (done % DOWNLOAD_FLUSH_EVERY === 0) flush()
        }
      }
      const pool = Promise.all(Array.from({ length: lanes }, work))
      try {
        await deadline.race(pool)
      } catch (e) {
        // The disk already has whatever landed before the clock ran out.
        // Stop the lanes, retire the bar, and give the reader one line with
        // something to try; the pending queue must not relaunch another run.
        dlStop.current = true
        console.warn('[mendeley-ng] download run:', failureDetail(e))
        setDlRun(null)
        if (!quiet) flashBatch(describeActionFailure(e, translator), BATCH_FAILED_MESSAGE_VISIBLE_MS)
        return
      }
      flush()
      const stopped = dlStop.current
      setDlRun(null)
      const okN = need.length - failed.length - queue.length
      if (stopped) {
        if (!quiet) flashBatch(translator('已停止，下载了 {n} 篇', { n: okN }), DOWNLOAD_STOPPED_MESSAGE_VISIBLE_MS)
        return
      }
      // A launch nobody was told about does not announce its result. The bar
      // already showed the count and the stop button while it ran.
      if (!quiet) reportBatch('已下载', okN, failed)
    } catch (e) {
      // The outer try had only a finally, so a throw from a progress
      // callback, the result line or the flash became an unhandled rejection
      // and the generic "nothing changed" banner — even though applyPull may
      // already have changed the library. Name it where the reader started it.
      if (!quiet) setErr(friendlyError(e, translator('下载 PDF'), translator))
    } finally {
      dlRunning.current.finish()
      setDlStopping(false)
      if (!dlStop.current && dlPending.current.size) {
        const next = [...dlPending.current.values()]
        dlPending.current.clear()
        queueMicrotask(() => { void batchDownload(next).catch((e) =>
          ignoreFailure(FAILURE.queuedPdfDownload, e)
        ) })
      }
    }
  }

  /**
   * Both a pull the reader asked for and the quiet launch pull bring the
   * library's files down when the switch is on. Metadata alone made
   * "云端有 PDF" look like a promise sync never kept.
   *
   * The list comes from the file the sync just wrote rather than from React
   * state, which has not necessarily committed by the time this runs.
   * `batchDownload` already owns the lanes, the progress bar, the stop button
   * and the failure-is-local policy; `quiet` only narrows the lanes, silences
   * the result banner and the two flashes, and keeps the bar visible so the
   * reader can still stop a download they did not ask for.
   */
  const fetchMissingPdfsAfterSync = async (quiet: boolean, syncedDocs?: Doc[]) => {
    if (!syncPdfsOnSync) return
    // Both sync paths hold the rows the main process just wrote; asking
    // `library:load` again cloned the whole library across the boundary for
    // the same answer. The fallback stays for a pull that reports no rows.
    let docs: Doc[] = syncedDocs ?? []
    if (missingPdfNeedsSnapshot(syncedDocs)) {
      // A lost `library:load` used to leave this pull pending forever, with
      // no failure line and no PDFs for either the manual or the quiet path.
      // The neutral local ceiling gives the reader a line to retry from;
      // the quiet startup pull keeps its silence by design.
      const answer = await readMissingPdfLibrary(window.api.loadLibrary())
      docs = answer.docs
      if (answer.failure !== null && shouldReportMissingPdfReadFailure(quiet)) {
        setErr(friendlyError(answer.failure, translator('读取本地文献库失败'), translator))
      }
    }
    const need = needsPdf(docs)
    if (need.length) await batchDownload(need, quiet)
  }

  const syncAndFetchPdfs = async (full = false) => {
    const r = await doSync(full)
    if (!r || 'error' in r) return
    await fetchMissingPdfsAfterSync(false, r.docs)
  }

  const syncAfterAuthorization = () => {
    markToken()
    if (view.kind !== 'reauthorize') return doSync()
    setView((current) => current === view ? LIBRARY : current)
    return syncAndFetchPdfs(view.full)
  }

  /** Starred / read / tags.  These are per-user flags rather than metadata,
   *  so they are patched straight away instead of waiting for a save button. */
  const setFlags = useCallback(async (d: Doc, patch: Partial<Doc>) => {
    // The fourth `patchDoc` call site was the one without a ceiling. It is
    // also the base of starring, of the row-menu's batch flags and of undo:
    // a lost channel froze the star without an error line, and stalled the
    // whole batch progress before its undo entry was recorded.
    const updated = await raceWithTimeout(
      window.api.patchDoc(d.id, patch as Record<string, unknown>),
      IPC_CLOUD_ACTION_TIMEOUT_MS
    )
    // The cloud echoes the whole row, not just the patched flag. A star or a
    // read toggle can answer up to a minute after it was pressed, by which
    // time a field save, a folder move or a restored row changed this record.
    // Merging the answer into the row captured at press time then replaced
    // all of those newer fields. `applyDetailsAnswer` merges into the row in
    // the current table with the same `patchedRow` rule the details pane uses,
    // and hands back the same array when nothing changed, so an unchanged star
    // no longer produces a new `docs`, a new `Library` and a redraw of the
    // whole window. Row order and late local edits keep the same answer.
    setLib((l) => {
      if (!l) return l
      const docs = applyDetailsAnswer(l.docs, updated)
      return docs === l.docs ? l : { ...l, docs }
    })
  }, [])

  /** The row menu and the star button are props of a memoised, virtualised
   *  table. Rebuilding their closures on every unrelated render made the
   *  memo do no work at all; the visible feedback still names the action. */
  const openRowMenu = useCallback((d: Doc, e: RowMenuAnchor) => {
    e.preventDefault()
    setMenu({ x: e.clientX, y: e.clientY, docId: d.id })
  }, [])

  const toggleStar = useCallback((d: Doc) => {
    setFlags(d, { starred: !d.starred }).catch((e) => {
      console.warn('[mendeley-ng] toggle star:', failureDetail(e))
      setErr(friendlyError(e, translator('改星标失败'), translator))
    })
  }, [setFlags, translator])

  /** The same patch over a list.  One undo entry for the whole batch: twenty
   *  separate entries for one menu click is not undo, it is twenty chances to
   *  give up before getting back where one started.  The previous values are
   *  captured up front, so the undo needs no knowledge of the later state. */
  const setFlagsFor = async (list: Doc[], patch: Partial<Doc>, label: string) => {
    if (!list.length) return
    const keys = Object.keys(patch) as (keyof Doc)[]
    const prev = new Map<string, Record<string, unknown>>()
    for (const d of list) {
      const o: Record<string, unknown> = {}
      for (const k of keys) o[k] = d[k]
      prev.set(d.id, o)
    }
    const changedIds: string[] = []
    const { ok: n, failed } = await runBatch(
      list,
      (d) => d.title || d.id,
      async (d) => {
        await setFlags(d, patch)
        changedIds.push(d.id)
      },
      (done, total) => batchProgress(label, done, total)
    )
    reportBatch(label, n, failed)
    if (n) {
      // Only what actually landed is undoable. Titles repeat across records,
      // so filter by ids actually reported successful rather than by the
      // failed names, which would drop a successful namesake.
      const changedIdsSet = new Set(changedIds)
      const changed = list.filter((d) => changedIdsSet.has(d.id))
      pushUndo(translator('{label} {n} 条', { label: translator(label), n }), async () => {
        // The forward batch used a bounded pool; an undo that fires every
        // PATCH at once would race the same rate limit on a large selection.
        const back = await runBatch(
          changed,
          (d) => d.title || d.id,
          async (d) => { await window.api.patchDoc(d.id, prev.get(d.id)!) },
          (done, total) => batchProgress('正在撤销', done, total)
        )
        reportBatch('已撤销', back.ok, back.failed)
        // re-read rather than merging: the PATCH response does not always echo
        // every flag, and a row that still shows the old value looks like the
        // undo failed when it did not
        await refreshLibraryFromCache()
      }, changed.length)
    }
  }

  /**
   * The cross-document annotation list.  It reloads the store every time it
   * is opened rather than tracking it: the reader writes annotations on its
   * own, and a cached copy would quietly hide anything marked since.
   */
  const openNotes = async () => {
    const from = viewRef.current.read()
    const mine = annEpoch.current.claim()
    try {
      const all = await readAnnotationTable()
      if (!viewRef.current.still(from)) return
      // The pane must open even if a newer read has meanwhile been claimed;
      // only the export menu's shallow copy has to wait for that answer, and
      // the pane takes the rows that newer answer published instead of this
      // older table. A highlight drawn during this read used to be missing
      // from the pane while the export menu already knew about it.
      const pane = notesPaneAnswer(
        annEpoch.current.isCurrent(mine), all, annsLive.current.read()
      )
      if (pane.maySetAnns) setAnns(annsLive.current.publish(pane.rows))
      setView({ kind: 'annotations', anns: pane.rows })
    } catch (e) {
      // A late failure belongs to the view that asked, not to whichever one
      // the reader moved on to while the annotation table was being read.
      if (!viewRef.current.still(from)) return
      console.warn('[mendeley-ng] open annotations:', failureDetail(e))
      setErr(friendlyError(e, translator('打开全部标注失败'), translator))
    }
  }

  const deleteAnnotation = async (mark: Annotation) => {
    if (deletingAnnRef.current) return
    // The confirmation dialog, the intent write and the cloud follow-up are
    // three awaits. A failure from a view that was left must not raise the
    // global banner on the view being read now, or claim a new annotation
    // generation on its behalf. `openNotes` above owns the same rule.
    const from = viewRef.current.read()
    // The row on screen already carries the quoted sentence and the paper it
    // belongs to. Reading the whole table before asking a question used to
    // clone every other paper's highlights over IPC just to print one line.
    // An annotation is the one thing here that is gone for good: there is no
    // trash for it, and deleting it also deletes it in the cloud. Everything
    // else that can be removed has a way back.
    const go = await askConfirm({
      title: '删除这条标注？',
      body: mark.text
        ? '「{text}」\n\n不可恢复，云端那条也会一并删掉。'
        : '不可恢复，云端那条也会一并删掉。',
      vars: {
        text: clampText(mark.text ?? '', 60)
      },
      ok: '删除标注'
    })
    if (!go) return
    // The confirmation itself is asynchronous, so the gate has to be taken
    // after it rather than at the top of the press.
    if (deletingAnnRef.current) return
    deletingAnnRef.current = true
    setDeletingAnn(true)
    try {
      // Send the intent, not the answer. The main process applies it at the
      // head of its write chain, where a highlight drawn while the question
      // was open cannot be overwritten by a stale whole-table snapshot. The
      // answer carries only this paper's rows and the row actually removed.
      const answer = await editAnnotations({ kind: 'remove', docId: mark.docId, id: mark.id })
      const rows = answer.rows
      // The failure arm and `openNotes` already check this generation: the
      // confirmation and the local write are two awaits, so leaving the
      // annotations view and returning during them must not let the old
      // paper's rows replace what the view on screen is showing now. The
      // refresh signal and the cloud follow-up still belong to the write
      // that succeeded, not to the view, so they stay unconditional.
      if (viewRef.current.still(from)) {
        setView((v) => (v.kind === 'annotations'
          ? { ...v, anns: replaceScopedRows(v.anns, mark.docId, rows) }
          : v))
      }
      // The change signal refreshes the export menu's copy on its own clock;
      // asking for it here as well keeps a coalesced read from being missed.
      refreshAnns()
      // the cloud copy is deleted after the local one is safely written, and a
      // failure there leaves a stray cloud highlight rather than a lost local one.
      // `removed` comes from the fresh rows at the chain head: a start-up sync
      // can attach a cloud id while the question is open, and the row on screen
      // would have named nothing.
      const remoteId = answer.removed?.remoteId
      if (remoteId) {
        await boundedCloudFollowUp(
          () => window.api.deleteRemoteAnnotation(remoteId),
          {
            timeoutMs: IPC_CLOUD_ACTION_TIMEOUT_MS,
            onFailure: (e) => reportFailure(FAILURE.cloudHighlightRemoval, e)
          }
        )
      }
    } catch (e) {
      if (!viewRef.current.still(from)) return
      console.warn('[mendeley-ng] delete annotation:', failureDetail(e))
      setErr(friendlyError(e, translator('删除标注失败'), translator))
      // A local invoke that stopped answering may still have landed in the
      // main process. Show the table that actually exists rather than a row
      // that is already gone or one that is still there after a failed write.
      // The read starts after the failed await, so it can lose the race with
      // the debounced refresh; claiming the newest generation keeps a late
      // snapshot from rolling the export menu back.
      const mine = annEpoch.current.claim()
      void readAnnotationTable()
        .then((fresh) => {
          if (!annEpoch.current.isCurrent(mine)) return
          setAnns(annsLive.current.publish(fresh))
          setView((v) => (v.kind === 'annotations' ? { ...v, anns: fresh } : v))
        })
        .catch((e2) => ignoreFailure(FAILURE.annotationCacheOptional, e2))
    } finally {
      deletingAnnRef.current = false
      setDeletingAnn(false)
    }
  }

  /**
   * One field, many documents.  Every field except `tags` is a plain
   * overwrite; `tags` has to be merged with what the document already has,
   * because a PATCH replaces the whole array rather than appending to it.
   *
   * A failure skips and counts rather than aborting, the same as the folder
   * batch: fifty documents against a rate-limited API will lose one sooner or
   * later, and losing one should not mean the other forty-nine silently did
   * not happen.
   */
  const applyBatchEdit = async (op: BatchOp, value: string) => {
    const list = selectedDocs
    if (!list.length) return
    const patchFor = (d: Doc): Record<string, unknown> => {
      switch (op) {
        case 'tag-add':
          return { tags: [...new Set([...(d.tags ?? []), value])] }
        case 'tag-del':
          return { tags: (d.tags ?? []).filter((t) => t !== value) }
        case 'type':
          return { type: value }
        case 'starred':
          return { starred: value === 'true' }
        case 'read':
          return { read: value === 'true' }
      }
    }
    const field = op === 'tag-add' || op === 'tag-del' ? 'tags' : op
    const prev = list.map((d) => (d as unknown as Record<string, unknown>)[field])
    const { ok: n, failed, failedItems } = await runBatch(
      list,
      (d) => d.title || d.id,
      async (d) => {
        await setFlags(d, patchFor(d))
      },
      (done, total) => batchProgress('批量修改', done, total)
    )
    reportBatch('已修改', n, failed)
    // A Map, not `list.indexOf(d)` inside the undo worker: titles repeat, ids
    // do not, and the forward batch's own answer already uses ids for this.
    const undoValues = new Map(list.map((d, i) => [d.id, prev[i] ?? null]))
    // Only the rows the cloud accepted need putting back. Undoing the whole
    // selection sent one PATCH per row that never changed, could report
    // failures for them, and made the undo budget describe work that did not
    // exist. `setFlagsFor` registers its `changedIds` the same way.
    const changed = succeededRows(list, failedItems)
    if (n) {
      const undoLabel = translator('批量修改 {n} 条的{what}', {
        n,
        what: translator(field === 'tags' ? '标签' : '字段')
      })
      pushUndo(undoLabel, async () => {
        const back = await runBatch(
          changed,
          (d) => d.title || d.id,
          async (d) => {
            await window.api.patchDoc(d.id, { [field]: undoValues.get(d.id) ?? null })
          },
          (done, total) => batchProgress('正在撤销', done, total)
        )
        // Undo is a batch like any other: swallowing every rejection and
        // saying nothing used to leave the table showing edited values while
        // the reader believed the edit had been taken back.
        reportBatch('已撤销', back.ok, back.failed)
        await refreshLibraryFromCache()
      }, changed.length)
    }
  }

  /** Move `list` to the trash.  Shared by the batch bar and the row menu. */
  const trashDocs = async (list: Doc[]) => {
    if (!list.length) return
    const go = await askConfirm({
      title: '把 {n} 条文献移入回收站？',
      body: '{subject}会移入回收站，可以在回收站里恢复。',
      // `vars` is shared by title and body, so the subject travels as one
      // value built in the current language; the sentence stays a key.
      vars: {
        n: list.length,
        subject: list.length === 1
          ? translator('「{query}」', { query: list[0]?.title || translator('无标题') })
          : translator('选中的 {n} 条', { n: list.length })
      },
      ok: '移入回收站'
    })
    if (!go) return
    const { ok: n, failed, failedItems } = await runBatch(
      list,
      (d) => d.title || d.id,
      async (d) => {
        const r = await window.api.trashDoc(d.id)
        if (!r.ok) throw new Error('the cloud refused to trash this document')
      },
      (done, total) => batchProgress('正在移入回收站', done, total)
    )
    // Match by identity, not by title: two papers can share a title, and
    // deriving the successful ids from the failed names removed both.
    const failedIds = new Set(failedItems.map((d) => d.id))
    const goneIds = new Set(list.filter((d) => !failedIds.has(d.id)).map((d) => d.id))
    // only what actually left the library is taken out of it here; the rest
    // stay, which is the truthful outcome and the one that can be retried
    setLib((l) => libraryDocsAnswer(l, (docs) => filterDocumentAnswer(docs, (d) => goneIds.has(d.id))))
    setMulti([])
    setSelId(null)
    reportBatch('已移入回收站', n, failed)
    if (n) {
      const returning = list.filter((x) => goneIds.has(x.id))
      pushUndo(translator('删除 {n} 条', { n }), async () => {
        await restoreDocs(returning)
      }, returning.length)
    }
  }

  /**
   * What a row menu acts on.  Right clicking a row that is already part of the
   * multi-selection means the selection; right clicking any other row means
   * that row alone, or the menu would describe one document while the pane
   * showed another.
   */
  const menuTargets = (id: string): Doc[] => {
    if (multi.length > 1 && multiSet.has(id)) {
      return selectedDocs
    }
    const d = docsById.get(id)
    return d ? [d] : []
  }

  /** One identity for the rows behind an open menu. A flash, a status push
   *  or a keystroke does not change which papers the menu acts on, so the
   *  facts below should not be rebuilt for them either. */
  const menuList = useMemo(
    () => (menu ? menuTargets(menu.docId) : []),
    [menu, multi.length, multiSet, docsById, selectedDocs]
  )
  const menuFacts = useMemo(
    () => rowMenuFacts(menuList, currentFolder?.id, documentDoi),
    [menuList, currentFolder?.id]
  )

  /** The menu's actions are plain functions rebuilt with each render, but the
   *  menu itself only changes when its rows, facts, folder or language do.
   *  A live handle keeps the twenty labels and closures out of every
   *  keystroke, progress tick and status flash — the same shape as the
   *  chrome and pane delegates. */
  const rowMenuLive = useRef({
    copyCitation: (_list: Doc[], _style?: CiteStyle) => Promise.resolve(),
    setFlagsFor,
    folderBatch,
    trashDocs,
    translator,
    setErr
  })
  const rowMenuItems = useMemo<RowMenuItem[]>(() => {
    const list = menuList
    const { starred, unread, dois, inFolder, localPdf, localPdfs } = menuFacts
    const many = list.length > 1
    // The count belongs in the translated sentence, not glued onto its end:
    // "复制引文（3 条）" is not a dictionary key, so the whole menu stayed
    // Chinese in English mode. RowMenu is presentational and never translates
    // a paper title or a path by accident.
    const label = (base: string) =>
      many
        ? translator(base + '（{n} 条）', { n: list.length })
        : translator(base)
    // The counts, the read-only DOI rule and the folder membership all come
    // from one pass over `list` in `rowMenuFacts`, so an open menu describing
    // a Ctrl+A selection does not walk the selection six times per render.
    return [
      {
        label: label('复制引文'),
        title: translator('按工具条上选的样式'),
        run: () => void rowMenuLive.current.copyCitation(list)
      },
      {
        label: translator('复制 BibTeX 条目'),
        run: () => void rowMenuLive.current.copyCitation(list, 'bibtex')
      },
      {
        label: translator('复制标题'),
        // The menu closes on the press, so a silent success leaves the reader
        // wondering whether the clipboard changed. One sentence on the batch
        // line, only for the answer that actually worked.
        run: () => void copyReceiptAfter(
          runBoundAcknowledgedAction(
            () => window.api.copyText(list.map((d) => d.title ?? '').join('\n')),
            '复制失败', translator, setErr
          ),
          'titles', list.length, translator,
          flashCopyReceipt
        )
      },
      // The identifier people actually paste into a message or a citation
      // box, and the publisher's page, are one press away here instead of a
      // trip through 详情 ▸ 链接. Both come from the same read-only rule the
      // details pane uses, so a saved `url` is never mistaken for a DOI.
      {
        label: translator('复制 DOI'),
        disabled: !dois.length,
        // The clipboard keeps the whole selection; the tooltip is a bounded
        // diagnostic sample, so Ctrl+A cannot put thousands of identifiers
        // (or one runaway path) into a DOM title on every menu render.
        title: dois.length
          ? formatFileNames(dois.map((x) => x.id))
          : rowMenuDisabledHint(translator, 'doi', many, dois.length, false),
        run: () => void copyReceiptAfter(
          runBoundAcknowledgedAction(
            () => window.api.copyText(dois.map((x) => x.id).join('\n')),
            '复制 DOI 失败', translator, setErr
          ),
          'dois', dois.length, translator,
          flashCopyReceipt
        )
      },
      // Paths are copied for the whole selection, one per line in the order
      // the rows were selected. The count is the number of files that will
      // actually land on the clipboard, not the size of the selection: a
      // batch of three with two PDFs must not claim to copy three paths.
      {
        label: localPdfs.length > 1
          ? translator('复制文件路径（{n} 条）', { n: localPdfs.length })
          : translator('复制文件路径'),
        disabled: !localPdfs.length,
        title: localPdfs.length ? formatFileNames(localPdfs) : translator('这些没有本地 PDF'),
        run: () => void copyReceiptAfter(
          runBoundAcknowledgedAction(
            () => window.api.copyText(localPdfs.join('\n')),
            '复制文件路径失败', translator, setErr
          ),
          // The count is the number of files that will land on the clipboard,
          // not the size of the selection; see the label above.
          'paths', localPdfs.length, translator,
          flashCopyReceipt
        )
      },
      {
        label: translator('打开原文 ↗'),
        disabled: dois.length !== 1,
        title: dois.length === 1
          ? dois[0]!.url
          : rowMenuDisabledHint(translator, 'doi', many, dois.length, false),
        run: () => void runBoundAcknowledgedAction(
          () => window.api.openExternal(dois[0]!.url),
          '打开原文失败', translator, setErr
        )
      },
      { sep: true },
      {
        label: label(starred ? '取消星标' : '加星标'),
        run: () => void rowMenuLive.current.setFlagsFor(
          list, { starred: !starred }, starred ? '取消星标' : '加星标'
        )
      },
      {
        label: label(unread ? '标为已读' : '标为未读'),
        run: () =>
          void rowMenuLive.current.setFlagsFor(
            list, { read: unread ? true : false }, unread ? '标为已读' : '标为未读'
          )
      },
      { sep: true },
      // only offered for a single row, and only when the file is actually on
      // disk: revealing two files at once is not a thing, and an entry that
      // does nothing on click is worse than no entry
      {
        label: translator('在文件夹中显示'),
        disabled: list.length !== 1 || !localPdf,
        title: localPdf ?? rowMenuDisabledHint(translator, 'pdf', many, localPdfs.length, true),
        run: () => void runBoundAcknowledgedAction(
          () => window.api.revealPdf(localPdf!),
          '显示文件失败', translator, setErr
        )
      },
      {
        label: translator('用系统程序打开'),
        disabled: list.length !== 1 || !localPdf,
        title: localPdf ?? rowMenuDisabledHint(translator, 'pdf', many, localPdfs.length, true),
        run: () => void runBoundAcknowledgedAction(
          () => window.api.openPdfExternally(localPdf!),
          '打开文件失败', translator, setErr
        )
      },
      // taking a paper out of a folder is only offered while a folder is being
      // looked at, and only when at least one of the targets is actually in it;
      // the paper itself is never touched, so this needs no confirmation
      ...(currentFolder
        ? [
            { sep: true },
            {
              label: many
                ? translator('移出「{name}」（{n} 条）', {
                    name: currentFolder.name,
                    n: list.length
                  })
                : translator('移出「{name}」', { name: currentFolder.name }),
              disabled: !inFolder,
              title: translator('从这个文件夹里去掉，文献本身保留'),
              run: () => void rowMenuLive.current.folderBatch(list, currentFolder.id, 'remove')
            }
          ]
        : []),
      { sep: true },
      {
        label: label('移入回收站'),
        danger: true,
        run: () => void rowMenuLive.current.trashDocs(list)
      }
    ]
  }, [menuList, menuFacts, currentFolder, translator])

  /**
   * A filter that matches nothing used to grey out the whole export menu,
   * including the one item that takes the library out of this program. When
   * the view is empty the export acts on the whole library instead, which is
   * what the reader is trying to reach at that moment.
   */
  const exportTarget = target.length ? target : docs
  const {
    exportBib,
    exportRis,
    exportEndnote,
    exportNotes,
    exportAnnotations,
    leaveLibrary,
    leaveRun,
    leaveStopping,
    leaveBusy,
    saving,
    cancelLeave,
    canExportNotes,
    canExportAnnotations
  } = useExport({
    target: exportTarget,
    docs,
    noteMap,
    anns,
    setErr,
    flashBatch,
    showBatch,
    clearBatch,
    askConfirm,
    t: translator
  })

  /**
   * Put a formatted citation on the clipboard.  This is the single most
   * frequent thing a reference manager is for — pick a paper, paste it into
   * the manuscript — and it used to need a whole-file export and a search.
   * The style is remembered, because it is a fact about how the user writes,
   * not about the document in front of them.
   */
  const copyCitation = async (list: Doc[], style: CiteStyle = citeStyle) => {
    if (!list.length) return
    const text = formatCitation(list, style)
    // A `false` from the clipboard used to be followed by "已复制 N 条引文".
    // In the demo build `copyText` is not even registered, so the rejection
    // reached the window as an unhandled error on the most used shortcut.
    const copied = await runBoundAcknowledgedAction(
      () => window.api.copyText(text),
      '复制失败', translator, setErr
    )
    if (!copied) return
    flashCopyReceipt(
      list.length > 1
        ? translator('已复制 {n} 条引文', { n: list.length })
        : translator('已复制引文：{text}', { text: text.split('\n')[0] })
    )
  }
  // The menu's items are memoised above, so their actions read the newest
  // functions through this handle rather than holding one render's copies.
  rowMenuLive.current = {
    copyCitation, setFlagsFor, folderBatch, trashDocs, translator, setErr
  }
  // the shortcut lives in a listener installed once, so it reads the current
  // selection through a ref instead of a stale closure
  const copyRef = useRef<(list?: Doc[]) => void>(() => {})
  copyRef.current = () => {
    void copyCitation(citationTarget)
  }

  const [dropping, setDropping] = useState(false)
  /** A dropped batch and a picked batch must not import the same PDF twice,
   *  and a second drag while the first is running must not open a second
   *  queue of reads and uploads. */
  const importing = useRef(false)
  /** A dropped batch of large PDFs can take minutes on a slow link. It used
   *  to be the one long action in the window with no way out: the only
   *  choices were waiting through every timeout or closing the window. */
  const [importRun, setImportRun] = useState<{ done: number; total: number; stopping: boolean } | null>(null)
  /** Sources that did not import, kept for the one-press retry. */
  const [retryImport, setRetryImport] = useState<ImportPdfSource[] | null>(null)
  const importStop = useRef(false)
  const { message: importMsg, flash: flashImport } = useFlashMessage()

  /**
   * A bounded pool, and only one read of each. The bytes feed both the
   * identifier scan and the upload: pdf.js detaches the buffer it is given,
   * so pdfmeta hands it a copy and the original survives to `importPdf`.
   * `readBytes` is a thunk because a dropped file must not be read until its
   * turn comes, while a file chosen in the dialog already holds its bytes.
   * Both the drag-and-drop veil and the 导入文件… menu end up here.
   *
   * A serial await paid every cloud round trip end to end, and one `setLib`
   * plus one progress `setState` per file re-rendered the whole window over
   * the entire library once per paper. The stop stays cooperative and
   * prefix-shaped, same as the confirmed bibliography import.
   */
  const importPdfFiles = async (files: ImportPdfSource[]) => {
    if (importing.current) {
      flashImport(translator('上一次导入还没完成'), IMPORT_FINISHED_MESSAGE_VISIBLE_MS)
      return
    }
    importing.current = true
    importStop.current = false
    setRetryImport(null)
    try {
      // A three-lane pool holds three whole PDFs in memory at once. Reading
      // a gigabyte-sized scan before asking whether it is worth reading is
      // what freezes the window on one bad drop, so the size is checked
      // before the read when the caller knows it.
      const accepted: ImportPdfSource[] = []
      const skipped: string[] = []
      for (const f of files) {
        if (f.size !== undefined && !isImportPdfSizeAllowed(f.size)) skipped.push(f.name)
        else accepted.push(f)
      }
      setImportRun({ done: 0, total: accepted.length, stopping: false })
      let done = 0
      const every = progressEvery(accepted.length, BATCH_PROGRESS_STEPS)
      const pending: Doc[] = []
      const flush = () => {
        if (!pending.length) return
        const rows = pending.splice(0, pending.length)
        setLib((l) => (l ? { ...l, docs: [...l.docs, ...rows] } : l))
      }
      const { answers, attempted, stopped } = await runStoppableBatch(
        accepted,
        IMPORT_PDF_LANES,
        async (f): Promise<ImportPdfAnswer> => {
          try {
            // A dropped `File.arrayBuffer()` on a stalled share has no
            // clock. `runStoppableBatch` only checks its stop flag between
            // items, so one pending read used to keep a whole lane forever.
            const buf = await readImportBytes(f.readBytes)
            // The post-read boundary covers a file that changed size and
            // callers that cannot declare a size up front.
            if (!isImportPdfSizeAllowed(buf.byteLength)) return { name: f.name, tooLarge: true }
            const ids = await extractIds(buf)
            // The main process gives the signed upload its own ceiling, but
            // an `invoke` has no clock. A lost channel here held one of the
            // three lanes forever, so 「正在导入 PDF」 and the stop button
            // never left and the failure/retry list was never written.
            const doc = await raceWithTimeout(
              window.api.importPdf(f.name, buf, ids),
              IPC_PDF_DOWNLOAD_TIMEOUT_MS
            )
            pending.push(doc)
            if (pending.length >= IMPORT_PDF_FLUSH_EVERY) flush()
            return { name: f.name, doc }
          } catch (e) {
            console.warn('[mendeley-ng] importPdf:', f.name, failureDetail(e))
            if (isImportPdfTooLargeError(e)) return { name: f.name, tooLarge: true }
            return { name: f.name, error: e }
          } finally {
            done++
            if (shouldPublishProgress(done, accepted.length, every)) {
              setImportRun({ done, total: accepted.length, stopping: importStop.current })
            }
          }
        },
        () => importStop.current
      )
      // In-flight papers must land even when the reader pressed stop.
      flush()
      const { docs, failed, tooLarge, firstError } = summarizeImportAnswers(answers)
      const oversized = [...skipped, ...tooLarge]
      const ok = docs.length
      const parts: string[] = []
      if (oversized.length) {
        parts.push(translator('{n} 个 PDF 超过 {size} MB，已跳过：{names}。', {
          n: oversized.length,
          size: Math.round(MAX_IMPORT_PDF_BYTES / (1024 * 1024)),
          names: formatFileNames(oversized)
        }))
      }
      // The old line said 导入完成 even when every file failed, and the red
      // banner beside it said `Error: ...`. It also never said which files
      // failed, so a hundred-PDF drop offered no way to pick them out again.
      if (failed.length) {
        const names = formatFileNames(failed)
        const what = ok === 0
          ? translator('导入没有成功：{names}。请检查文件是否可以读取，然后重新拖入重试', { names })
          : translator('{ok} 篇导入成功，{failed} 篇失败：{names}。可以重新拖入失败的文件再试',
              { ok, failed: failed.length, names })
        parts.push(translator('{what}。{detail}', {
          what, detail: describeActionFailure(firstError, translator)
        }))
      }
      if (parts.length) setErr(parts.join(' '))
      // The failed files and the untouched tail of a stopped run still hold
      // their read thunks, so one press starts the same batch again instead
      // of asking the reader to find the files a second time.
      const retry = retryableImportPdfFiles(accepted, answers, attempted)
      setRetryImport(retry.length ? retry : null)
      // A stop raised after the last file was claimed is not a truncated run:
      // do not tell the reader there are papers left to drag in again.
      const cutShort = stopped && attempted < accepted.length
      const finished = cutShort
        ? translator('已停止，导入了 {n} 篇，剩下的可以重新拖入', { n: ok })
        : ok === 1 && accepted.length === 1
          ? translator('导入完成')
          : ok > 0
            ? translator('已导入 {n} 篇', { n: ok })
            : null
      if (finished) flashImport(finished, IMPORT_FINISHED_MESSAGE_VISIBLE_MS)
    } catch (e) {
      // Per-file failures are already named and collected above. This is the
      // tail of the pool itself: a state update or a batch answer that threw
      // used to leave an unhandled rejection on the drop handler with no
      // line anywhere. Say what failed without repeating a raw error string.
      console.warn('[mendeley-ng] importPdfFiles:', failureDetail(e))
      setErr(friendlyError(e, translator('导入 PDF 失败'), translator))
    } finally {
      importing.current = false
      importStop.current = false
      setImportRun(null)
    }
  }

  const onDrop = async (e: React.DragEvent) => {
    e.preventDefault()
    setDropping(false)
    const files = Array.from(e.dataTransfer.files).filter((f) =>
      isPdfImportFileName(f.name)
    )
    if (!files.length) return
    /** One dialog is capped on count and on the sum of the bytes it reads;
     *  a drop was capped on neither, yet both feed the same three-lane pool
     *  and hold a whole buffer per lane. Use the picker's own rules so the
     *  two entrances to the import cannot disagree about what one batch is.
     *  `limitPickedFilePaths` answers the overflow count; the files stay
     *  objects here because their read thunk is what the pool needs. */
    const { overflow } = limitPickedFilePaths(files.map((f) => f.name))
    const kept = files.slice(0, MAX_PICKED_FILES)
    let used = 0
    const accepted: typeof files = []
    const overBudget: string[] = []
    for (const f of kept) {
      const verdict = pickedSizeVerdict(f.size, used, pickedFileByteCap(f.name), MAX_PICKED_TOTAL_BYTES)
      // An unknown size is not a refusal: the post-read `importPdfFiles`
      // guard still owns that boundary, same as in the picker.
      if (verdict === 'unknown-size' || verdict === 'ok') {
        accepted.push(f)
        if (verdict === 'ok') used += f.size
      } else overBudget.push(f.name)
    }
    const notices: string[] = []
    if (overBudget.length) {
      notices.push(translator('一次拖入的文件加起来太大，已跳过 {n} 个：{names}。请分批再拖一次。', {
        n: overBudget.length, names: formatFileNames(overBudget)
      }))
    }
    if (overflow) {
      notices.push(translator('一次最多选 {n} 个文件，另外 {m} 个还没导入，请分批再选一次。', {
        n: MAX_PICKED_FILES, m: overflow
      }))
    }
    if (notices.length) setErr(notices.join(' '))
    if (!accepted.length) return
    await importPdfFiles(
      accepted.map((f) => ({ name: f.name, size: f.size, readBytes: () => f.arrayBuffer() }))
    )
  }

  /** PDFs picked in the import dialog take exactly the dropped-file path.
   *  Their bytes are already in memory, so the thunk only hands them over. */
  const importPickedPdfs = (pdfs: PickedImportPdf[]) =>
    importPdfFiles(
      pdfs.map((f) => ({
        name: f.name,
        size: f.bytes.byteLength,
        readBytes: () => Promise.resolve(f.bytes)
      }))
    )

  /**
   * The import menu and the empty-library button share this path: one file
   * dialog, PDFs straight into the library, bibliography files into the
   * preview. Cancelling the dialog is not a failure; a rejected IPC call is,
   * and used to leave an unhandled rejection behind a silent button.
   */
  const openImportFiles = async () => {
    // A batch of PDFs can take minutes of local and cloud work. The reader is
    // free to read a paper, open the bin or press Esc during that time, and a
    // bibliography preview arriving afterwards must not pull them back.
    const from = viewRef.current.read()
    try {
      // The OS draws the filter names, not the renderer, so an English
      // interface has to carry its own words across the IPC boundary.
      // The last native picker without a clock. A lost channel or a picker
      // stuck on a network share used to leave the import button silently
      // waiting, and a reader could stack another never-returning invoke on
      // top of it. The long, neutral ceiling turns that into the same
      // actionable 选择导入文件失败 line the other failures already use.
      const { files, skipped, overflow } = await userDialogAnswer(window.api.openRefFiles({
        all: translator('参考文献与 PDF'),
        pdf: translator('PDF'),
        references: translator('参考文献')
      }))
      // One unreadable file used to disappear with the rest of the answer:
      // the reader picked ten and saw eight, with nothing saying which two.
      // Name them while the readable ones continue down the same path. A
      // selection larger than one dialog can carry is a different kind of
      // "not imported", so it gets its own sentence and its own next action;
      // both can happen at once and neither may overwrite the other.
      const notices: string[] = []
      if (skipped.length) {
        const names = formatFileNames(skipped)
        notices.push(translator('有 {n} 个文件没能读取，已跳过：{names}。请确认文件还在原处、可以读取后重新选择。', {
          n: skipped.length, names
        }))
      }
      if (overflow) {
        notices.push(translator('一次最多选 {n} 个文件，另外 {m} 个还没导入，请分批再选一次。', {
          n: MAX_PICKED_FILES, m: overflow
        }))
      }
      if (notices.length) {
        if (!viewRef.current.still(from)) return
        setErr(notices.join(' '))
      }
      const { pdfs, bibliographies } = splitPickedImportFiles(files)
      if (pdfs.length) await importPickedPdfs(pdfs)
      if (!bibliographies.length) return
      if (!viewRef.current.still(from)) return
      const all: Entry[] = []
      // Each parser refuses more than MAX_IMPORT_TEXT_ENTRIES for one file,
      // but MAX_PICKED_FILES bibliographies together could still materialise
      // 200 × 20,000 entries into one array (with one argument spread per
      // file) before the import pane ever sees them. Bound the accumulated
      // prefix with the same constant and let the pane window the drawing.
      // [推断] Taking a bounded prefix rather than refusing the whole batch.
      for (const f of bibliographies) {
        const entries = parseAny(f.name, f.text ?? '')
        for (const entry of entries) {
          if (all.length >= MAX_IMPORT_TEXT_ENTRIES) break
          all.push(entry)
        }
        if (all.length >= MAX_IMPORT_TEXT_ENTRIES) break
      }
      setView({ kind: 'import', entries: all })
    } catch (e) {
      // The file dialog can stay open for a while, and the reader can leave
      // during it. A failure from that abandoned attempt must not raise the
      // global banner on the view they are reading now.
      if (!viewRef.current.still(from)) return
      console.warn('[mendeley-ng] openRefFiles:', failureDetail(e))
      setErr(friendlyError(e, translator('选择导入文件失败'), translator))
    }
  }

  /**
   * The reader, whether it is being given the whole window or the pane beside
   * the table.  One element because there is one thing to say about how a
   * paper is opened, and the two places differ only in how much room they
   * give it.
   *
   * It is not shared between them at once — the reading view replaces the
   * panes rather than sitting next to them — so opening one does not leave
   * two readers arguing over where the paper was left.
   */
  /**
   * Which paper in the library a reference in a PDF is, and which paper a
   * link out of one points at.
   *
   * Both are answered from the library's own identifiers, indexed once: they
   * are asked for one at a time — on hover, and per link on a page that is
   * being read — and a column of thirty links is thirty questions, which is
   * not something to answer by walking five thousand papers each time.
   * The answer is cached by row identity: a new `docs` array holding the same
   * rows no longer walks the library or changes the version the reader sees.
   */
  const refIndexCache = useMemo(() => createRefIndexCache(), [])
  const refIx = useMemo(() => refIndexCache.index(docs), [docs, refIndexCache])
  /** A star toggle replaces one row in `docs`, so `refIx` is a new object but
   *  its answers are unchanged. Passing the lookup functions as `[refIx]`
   *  callbacks broke `memo(PdfViewer)` and invalidated the cached anchors of
   *  every built page on each such edit. Read the index through a ref instead
   *  and hand the reader a content version for the one case that really does
   *  need a rebuild: an identifier arriving or leaving the library. */
  const refIxRef = useRef(refIx)
  refIxRef.current = refIx
  const linkVersion = useMemo(() => idIndexVersion(refIx), [refIx])
  const refDocFor = useCallback((entry: string) => docForRef(refIxRef.current, entry), [])
  const linkDocFor = useCallback((url: string) => docForUrl(refIxRef.current, url), [])

  /** Two stable callbacks for the memoised reader. An inline arrow here made
   *  `memo` useless: App re-renders for a keystroke or a sync push, both props
   *  changed identity, and the whole pdf.js reader rebuilt anyway. */
  const readerLocalPdf = useCallback((id: string, p: string) => {
    setLib((l) =>
      libraryDocsAnswer(l, (docs) =>
        mapDocumentAnswer(docs, id, (x) => (x.localPdf === p ? x : { ...x, localPdf: p }))
      )
    )
  }, [setLib])
  /** Picking or renaming a folder used to change `onOpenDoc` and redraw the
   *  whole memoised reader even though the paper on screen had not changed.
   *  The folder context is read through a ref at click time instead. */
  const readerFolderRef = useRef({ folderId, folders })
  readerFolderRef.current = { folderId, folders }
  const readerOpenDoc = useCallback((id: string) => {
    // A star, a read flag or a tag patches one row but replaces the whole
    // `docs` array, so `docsById` gets a fresh Map. Reading it through the
    // ref keeps `onOpenDoc` stable and the memoised reader out of that
    // render; the ref is refreshed on every render above.
    const d = docsByIdRef.current.get(id)
    // Opening a link out of the paper keeps the paper it came from on
    // its own tab instead of replacing it.
    if (d) openPaper(d, null)
    // Bring the folder tree with it: otherwise the tree keeps pointing at
    // a folder that may not even contain the paper now on screen.
    // `folderId` is both the highlight and the list filter, so moving it
    // keeps what is shown and what is selected the same thing (171).
    const { folderId: current, folders: treeNow } = readerFolderRef.current
    setFolderId(folderForOpenedDoc(d, current, treeNow))
    setActiveSearch(null)
  }, [openPaper])

  /** Continuous mode is a window-wide preference now. The toggle lives here
   *  rather than in a state updater inside the reader: an updater can run
   *  twice in development, and a config write inside it would land twice.
   *  `writeConfig` owns the failure report for a preference that did not
   *  land, so the visible line is the same one every other setting uses. */
  const toggleContinuous = useCallback(() => {
    const next = !pdfContinuous
    setPdfContinuous(next)
    void writeConfig({ pdfContinuous: next })
  }, [pdfContinuous])

  /** The toolbar, the status row and the memoised reader are always on
   *  screen, so their callbacks are made once. An inline arrow here rebuilt
   *  all three on every keystroke and on every index-progress message,
   *  including the toolbar's menu arrays and the status row's live region.
   *  The state setters they close over are stable, so only the values they
   *  read are dependencies. It sits above `reader` because the reader's
   *  no-PDF well hands this same press to the settings sheet. */
  const toggleSettings = useCallback(() => {
    setSettings((v) => !v)
    setSetSec(null)
  }, [setSettings, setSetSec])

  const reader = selected ? (
    <PdfViewer
      doc={selected}
      continuous={pdfContinuous}
      onToggleContinuous={toggleContinuous}
      jumpTo={jump}
      // the word in the search box, whichever of the two modes typed
      // it: a hit in the list is a claim about the paper, and the
      // paper is where it has to be checkable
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

  /** Ask once, not once per ternary branch: an open row menu used to do
   *  several full-library searches in the very same render. The heading is
   *  the whole title so its tooltip, the touch tooltip and the copy of the
   *  string that a screen reader can reach stay complete; only the visible
   *  label is clipped, because the card is 208px wide. */
  const menuHead = (() => {
    if (!menu) return ''
    const targets = menuList
    return targets.length > 1
      ? translator('{n} 条选中', { n: targets.length })
      : docsById.get(menu.docId)?.title ?? ''
  })()
  const headLabel = menu ? clampText(docsById.get(menu.docId)?.title ?? '', 40) : ''

  const selectCiteStyle = useCallback((s: CiteStyle) => {
    setCiteStyle(s)
    void writeConfig({ citeStyle: s })
  }, [setCiteStyle])
  const selectView = useCallback((v: View) => {
    // The 全文 button is another way into the body scope; keep the selector
    // in step with it rather than showing two answers at once. A scope change
    // is a change of question, so the highlighted saved search has to go too:
    // its name, badge and saved scope describe a filter no longer on screen.
    if (v.kind === 'fulltext') {
      setScope('body')
      setActiveSearch(null)
    } else if (view.kind === 'fulltext') {
      setScope('all')
      setActiveSearch(null)
    }
    setView(v)
  }, [view.kind])
  const restartUpdate = useCallback(() => void runAcknowledgedAction(
    () => updateInstallAnswer(window.api.installUpdate()),
    '安装更新', translator, setErr
  ), [translator])
  /** The error line stays until the reader acts, so it needs its own command.
   *  Its four sentences all say "retry", but the only ways to do that were
   *  更多 ▸ 检查更新 or the settings sheet; the assertive row itself was a
   *  dead end. One stable callback serves that row and the settings button;
   *  `attempt` is the no-gate variant, but it still reports a failed check
   *  on the shared error banner instead of failing silently. */
  const retryUpdate = useCallback(() => void actionGuard.attempt('检查更新', async () => {
    // The same check the toolbar owns also runs from the settings sheet and
    // the error row. Its answer is a global banner, so a view left while
    // the round trip was out must not inherit that failure line. The view
    // generation, not the token surface: the sheet does not show the guide.
    const from = viewRef.current.read()
    const r = await updateCheckAnswer(window.api.checkUpdate())
    if (!viewRef.current.still(from)) return
    if (r?.error) setErr(friendlyError(r.error, translator('检查更新'), translator))
  }), [translator])

  /** The full-library count refresh is an explicit press, never a start-up
   *  pull. Its three sources are anonymous, but a large library still needs a
   *  narrow pool, a bounded progress stream and a real stop. */
  const refreshCitationCounts = async () => {
    if (citationRefreshActive.current) return
    // The budget grows with the library, so this is the longest invoke the
    // toolbar starts. Its banner and progress bar belong to the view that
    // pressed the button, not to whatever is on screen when it answers.
    const from = viewRef.current.read()
    citationRefreshActive.current = true
    setCitationRefreshRun({ done: 0, total: 0, recorded: 0 })
    setCitationRefreshStopping(false)
    citationProgress.current.reset()
    citationProgress.current.accept({ done: 0, total: 0 })
    const budgetMs = citationRefreshBudgetMs(lib?.docs?.length ?? 0)
    try {
      const result = await raceWithTimeout(
        window.api.refreshCitationCounts(), budgetMs,
        () => unresponsiveIpcError(budgetMs)
      )
      if (!viewRef.current.still(from)) return
      const line = result.stopped
        ? translator('已停止，记录了 {n} 个来源的被引次数', { n: result.recorded })
        : result.failed
          ? translator('补查了 {done} 篇，{failed} 篇没查到', {
            done: result.done, failed: result.failed
          })
          : translator('记录了 {n} 个来源的被引次数', { n: result.recorded })
      flashBatch(
        line,
        result.failed ? BATCH_FAILED_MESSAGE_VISIBLE_MS : BATCH_CLEAN_MESSAGE_VISIBLE_MS
      )
    } catch (e) {
      console.warn('[mendeley-ng] citation count refresh:', failureDetail(e))
      // The invoke cannot be cancelled from here, but the main process still
      // owns one in-flight slot. Ask it to stop so the reader's next press
      // starts a fresh pass over whatever is still unanswered.
      void runBoundCancel(() => window.api.stopCitationRefresh(), (cancelError) =>
        ignoreFailure(FAILURE.citationRefreshStopAfterTimeout, cancelError)
      )
      if (!viewRef.current.still(from)) return
      setErr(friendlyError(e, translator('刷新被引次数失败'), translator))
    } finally {
      // The in-flight slot, the progress bar and the stopping flag are this
      // window's state, not the answer of the view that pressed the button.
      // Scoping their release with `still(from)` left a frozen 正在补查被引次数
      // bar and a permanently disabled 停止 button when the reader switched
      // views during what the toolbar calls its longest invoke; the progress
      // publisher already keys off the released slot, so nothing can revive
      // the bar afterwards. Only the banner/error answers above are scoped,
      // as with the export run's savingRef.
      citationRefreshActive.current = false
      setCitationRefreshRun(null)
      setCitationRefreshStopping(false)
    }
  }

  const stopCitationRefresh = async () => {
    if (!citationRefreshActive.current || citationRefreshStopping) return
    if (!citationStopClaim.current.claim()) return
    const from = viewRef.current.read()
    setCitationRefreshStopping(true)
    try {
      await raceWithTimeout(
        window.api.stopCitationRefresh(),
        IPC_STATUS_TIMEOUT_MS,
        () => unresponsiveIpcError(IPC_STATUS_TIMEOUT_MS)
      )
    } catch (e) {
      console.warn('[mendeley-ng] could not stop the citation count refresh:', failureDetail(e))
      if (!viewRef.current.still(from)) return
      setErr(friendlyError(e, translator('刷新被引次数失败'), translator))
    } finally {
      // The visible 正在停止… flag is released by the refresh's own
      // `finally`; only this press's claim belongs to the cancel invoke.
      citationStopClaim.current.release()
    }
  }

  /** Ten more toolbar callbacks close over state that changes while typing —
   *  the export target, the view, the citation style — and are plain async
   *  functions rebuilt by their hooks on every render. Handing those straight
   *  to a memoised chrome row would defeat `memo` on every keystroke.
   *  Same pattern as `translatorRef` and `scopeRef`: one live object refreshed
   *  during render, and a fixed set of delegates that only ever read it. A
   *  press happens after commit, so it always sees the current closures. */
  const chromeLive = useRef({
    setShowSetup, setView, openImportFiles, exportNotes, exportAnnotations,
    leaveLibrary, copyCitation, target, citationTarget, openNotes,
    syncAndFetchPdfs, importPickedPdfs, exportBib, exportRis, exportEndnote,
    onScope, onQuery, toggleFilter, saveView, applyView, deleteView,
    openTrash, saveSearch, toggleTheme, followSystemTheme, refreshCitationCounts
  })
  chromeLive.current = {
    setShowSetup, setView, openImportFiles, exportNotes, exportAnnotations,
    leaveLibrary, copyCitation, target, citationTarget, openNotes,
    syncAndFetchPdfs, importPickedPdfs, exportBib, exportRis, exportEndnote,
    onScope, onQuery, toggleFilter, saveView, applyView, deleteView,
    openTrash, saveSearch, toggleTheme, followSystemTheme, refreshCitationCounts
  }
  const chromeDelegates = useRef<{
    onSetup: () => void
    onRead: () => void
    onImportRefs: (entries: Entry[]) => void
    onImportFiles: () => void
    onExportNotes: () => void
    onExportAnnotations: () => void
    onLeave: () => void
    onCopyCitation: () => void
    onNotes: () => void
    onSync: (full: boolean) => void
    onImportPdfs: (pdfs: PickedImportPdf[]) => Promise<void>
    onExportBib: () => void
    onExportRis: () => void
    onExportEndnote: () => void
    onScope: (s: SearchScope) => void
    onQuery: (q: string) => void
    onToggleFilter: (k: ListFilter) => void
    onSaveView: () => void
    onApplyView: (v: SavedView) => void
    onDeleteView: (id: string) => void
    onTrash: () => void
    onSaveSearch: () => void
    onRefreshCitationCounts: () => void
    onTheme: () => void
    onThemeSystem: () => void
  } | null>(null)
  const chrome = chromeDelegates.current ??= {
    onSetup: () => chromeLive.current.setShowSetup(true),
    onRead: () => chromeLive.current.setView(viewAfterReadingToggle),
    onImportRefs: (entries: Entry[]) => chromeLive.current.setView({ kind: 'import', entries }),
    onImportFiles: () => void chromeLive.current.openImportFiles(),
    onExportNotes: () => void chromeLive.current.exportNotes(),
    onExportAnnotations: () => void chromeLive.current.exportAnnotations(),
    onLeave: () => void chromeLive.current.leaveLibrary(),
    onCopyCitation: () => void chromeLive.current.copyCitation(chromeLive.current.citationTarget),
    onNotes: () => void chromeLive.current.openNotes(),
    // This delegate is built once to keep memo(Toolbar) props stable, so a
    // captured `translator` would keep the failure banner in the language the
    // window had at mount. `tr` is the live ref the once-installed listeners
    // already use.
    onSync: (full: boolean) => void chromeLive.current.syncAndFetchPdfs(full).catch((e) =>
      setErr(friendlyError(e, translatorRef.current('同步失败'), translatorRef.current))
    ),
    onImportPdfs: (pdfs: PickedImportPdf[]) => chromeLive.current.importPickedPdfs(pdfs),
    onExportBib: () => chromeLive.current.exportBib(),
    onExportRis: () => chromeLive.current.exportRis(),
    onExportEndnote: () => chromeLive.current.exportEndnote(),
    onScope: (s: SearchScope) => chromeLive.current.onScope(s),
    onQuery: (q: string) => chromeLive.current.onQuery(q),
    onToggleFilter: (k: ListFilter) => chromeLive.current.toggleFilter(k),
    onSaveView: () => chromeLive.current.saveView(),
    onApplyView: (v: SavedView) => chromeLive.current.applyView(v),
    onDeleteView: (id: string) => void chromeLive.current.deleteView(id),
    onTrash: () => chromeLive.current.openTrash(),
    onSaveSearch: () => chromeLive.current.saveSearch(),
    onRefreshCitationCounts: () => void chromeLive.current.refreshCitationCounts(),
    onTheme: () => chromeLive.current.toggleTheme(),
    onThemeSystem: () => chromeLive.current.followSystemTheme()
  }

  /** The batch bar is rendered on every keystroke, download tick and
   *  selection change. Its export dropdown is memoised, so an inline items
   *  array made that memo fail every time and re-ran the pop-spot layout
   *  effect for a menu that had not changed. The delegates read the current
   *  selection when pressed, exactly as the toolbar's own menus do. */
  const batchExportItems = useMemo<MenuItem[]>(() => [
    {
      label: EXPORT_FORMAT_LABEL.bib,
      disabled: saving,
      title: exportFormatTitle('bib', saving, translator),
      run: () => chromeLive.current.exportBib()
    },
    {
      label: EXPORT_FORMAT_LABEL.ris,
      disabled: saving,
      title: exportFormatTitle('ris', saving, translator),
      run: () => chromeLive.current.exportRis()
    },
    {
      label: EXPORT_FORMAT_LABEL.endnote,
      disabled: saving,
      title: exportFormatTitle('endnote', saving, translator),
      run: () => chromeLive.current.exportEndnote()
    }
  ], [saving, translator])

  /** The merge is the one delegate whose body still reads a dozen App
   *  states and helpers. A live ref keeps that body word for word while
   *  the pane receives a fixed identity: with an inline arrow, every
   *  index progress tick, selection change and font-size nudge rebuilt
   *  the whole duplicate browser and all forty of its group rows. */
  const mergeDupesLive = useRef<(g: DupeGroup, keeper: Doc) => Promise<void>>(async () => {})
  mergeDupesLive.current = async (g, keeper) => {
    const others = g.docs.filter((d) => d.id !== keeper.id)
    const go = await askConfirm({
      title: '合并这 {n} 条？',
      body: '留下的那条是「{title}」，它的空字段会用其余几条补上。\n其余 {others} 条会移入回收站，可以在回收站里恢复。',
      vars: {
        n: g.docs.length,
        title: keeper.title || translator('无标题'),
        others: others.length
      },
      ok: '合并'
    })
    if (!go) return
    // fill only what the keeper is missing, so merging never
    // overwrites a good field with a worse one
    const patch = mergeMissingFields(keeper, others)
    const hadPatch = Object.keys(patch).length > 0
    // remember what the keeper looked like, so undoing the merge can
    // put it back rather than only resurrecting the losers
    const prev: Record<string, unknown> = {}
    for (const f of Object.keys(patch)) prev[f] = fieldOf(keeper, f)
    /** Only the steps that really went through are put back.  A
     *  merge touches two places — the cloud fields of the keeper and
     *  the trash state of every loser — and it used to abort in
     *  between with a red line saying nothing had changed, leaving
     *  a patched keeper and half a group in the trash with no undo
     *  entry at all. */
    const trashed: Doc[] = []
    let patched = false
    const rollback = () => async () => {
      if (patched) await revertFields(keeper.id, prev)
      await restoreDocs(trashed)
      setView((v) => (v.kind === 'dupes' ? { ...v, groups: [...v.groups, g] } : v))
    }
    const failWithUndo = (line: string, reason?: unknown) => {
      if (reason !== undefined) console.warn('[mendeley-ng] merge:', failureDetail(reason))
      setErr(line)
      if (patched || trashed.length) pushUndo(
        translator('撤销未完成的合并'),
        rollback(),
        trashed.length,
        patched ? Object.keys(prev).length : 0
      )
    }
    let answer: Doc | null = null
    try {
      // The merge holds 「合并中…」 across one patch and a batch of
      // trash calls. Each gets the same ceiling as the other
      // one-press cloud actions, so a lost channel ends in the
      // existing 「已改动的部分可以撤销」 line instead of a card
      // that stays busy forever. A few lanes instead of a serial
      // chain keep a group of k duplicates from waiting k ceilings.
      // No patch means no cloud answer at all: keeping the captured
      // keeper here would fold a minute-old snapshot into the row.
      if (hadPatch) {
        answer = await raceWithTimeout(
          window.api.patchDoc(keeper.id, patch),
          IPC_CLOUD_ACTION_TIMEOUT_MS
        )
      }
      patched = hadPatch
      const verdicts = await parallelInOrder<Doc, TrashVerdict>(
        others,
        MERGE_TRASH_LANES,
        async (o) => {
          try {
            return await raceWithTimeout(
              window.api.trashDoc(o.id),
              IPC_CLOUD_ACTION_TIMEOUT_MS
            )
          } catch (e) {
            // One lane's timeout must not reject the pool: the
            // other lanes may already have moved their papers, and
            // the undo entry needs those rows to be known.
            return { ok: false, reason: e }
          }
        }
      )
      const outcome = mergeTrashOutcome(others, verdicts)
      // Every paper that actually landed, even after a failure.
      trashed.push(...outcome.trashed)
      if (outcome.failedVerdict) {
        const reason = outcome.failedVerdict.reason
        if (reason !== undefined) {
          failWithUndo(translator('合并没能完成：{reason}已改动的部分可以撤销。', {
            reason: friendlyError(reason, translator('合并'), translator)
          }), reason)
        } else {
          failWithUndo(translator('合并没能完成：「{title}」没有被移入回收站。已改动的部分可以撤销。', {
            title: outcome.failedDoc?.title || translator('无标题')
          }))
        }
        return
      }
    } catch (e) {
      failWithUndo(translator('合并没能完成：{reason}已改动的部分可以撤销。', {
        reason: friendlyError(e, translator('合并'), translator)
      }), e)
      return
    }
    const gone = new Set(others.map((o) => o.id))
    setLib((l) => {
      if (!l) return l
      const docs = applyMergeDupesAnswer(l.docs, gone, answer)
      return docs === l.docs ? l : { ...l, docs }
    })
    setView((v) =>
      v.kind === 'dupes' ? { ...v, groups: v.groups.filter((x) => x.key !== g.key) } : v
    )
    pushUndo(
      translator('合并 {n} 条', { n: others.length }),
      rollback(),
      trashed.length,
      patched ? Object.keys(prev).length : 0
    )
  }

  /**
   * The same answer for the two hit panes. Roughly forty snippets are on
   * screen in each, and every one of them used to be rebuilt by every star,
   * selection, sync tick and keystroke in the other search box: both panes
   * took inline arrow callbacks, so `memo` could never hold. Their answers
   * have nothing to do with those states — a hit belongs to a word and an
   * index — so a fixed set of delegates reading one live object gives them
   * a real bail-out without changing what a press does.
   */
  const paneLive = useRef({
    retrySearch, readFtStatus, setFtStat, askConfirm, buildIndex, clearIndex,
    cancelIndex, leaveView, openPaper, setView, onScope, setSetSec, setSettings,
    retryRefs, cancelRefsBuild, buildRefs, deleteAnnotation, clearSearch,
    setLib, restoreTrashed, purgeTrashed, purgeAllTrashed,
    dupeIgnores, setDupeIgnores, writeConfig
  })
  paneLive.current = {
    retrySearch, readFtStatus, setFtStat, askConfirm, buildIndex, clearIndex,
    cancelIndex, leaveView, openPaper, setView, onScope, setSetSec, setSettings,
    retryRefs, cancelRefsBuild, buildRefs, deleteAnnotation, clearSearch,
    setLib, restoreTrashed, purgeTrashed, purgeAllTrashed,
    dupeIgnores, setDupeIgnores, writeConfig
  }
  const paneDelegates = useRef<{
    onFtRetry: () => void
    onFtRetryStatus: () => void
    onFtClose: () => void
    onFtBuild: (rebuild: boolean) => void
    onFtClear: () => void
    onFtCancel: () => void
    onFtOpenSettings: () => void
    onRefsRetry: () => void
    onRefsCancel: () => void
    onRefsBuild: () => void
    onRefsClearSearch: () => void
    /** The two search panes' first screen points at the toolbar box. */
    onFocusSearch: () => void
    onRefsClose: () => void
    onOpen: (d: Doc, page: number) => void
    onNotesClose: () => void
    onNotesOpen: (d: Doc, page: number) => void
    onNotesDelete: (a: Annotation) => void
    onNotesCopy: (a: Annotation, d: Doc | undefined) => Promise<boolean>
    onAddClose: () => void
    onAddAdded: (docs: Doc[]) => void
    onImportClose: () => void
    onImportImported: (docs: Doc[]) => void
    onTrashOpen: (d: Doc) => void
    onTrashRestore: (id: string) => void
    onTrashPurge: (id: string) => void
    onTrashPurgeAll: () => void
    onDupesIgnore: (ids: string[]) => void
    onDupesRestore: (ids: string[]) => void
    onDupesClose: () => void
    onDupesOpen: (d: Doc) => void
    onDupesMerge: (g: DupeGroup, keeper: Doc) => Promise<void>
  } | null>(null)
  const panes = paneDelegates.current ??= {
    onFtRetry: () => paneLive.current.retrySearch(),
    onFtRetryStatus: () => {
      void paneLive.current.readFtStatus().then((s) => {
        if (s) paneLive.current.setFtStat(s)
      }).catch((e) => ignoreFailure(FAILURE.indexStatusOptional, e))
    },
    onFtClose: () => paneLive.current.leaveView(),
    onFtBuild: (rebuild: boolean) => {
      void (async () => {
        const live = paneLive.current
        if (rebuild) {
          const go = await live.askConfirm({
            title: '清空全文索引并从头重建？',
            body: '会重新读取全部本地 PDF，几千篇要几分钟。中途可以停，已经读进去的会留着。',
            ok: '重建'
          })
          if (!go) return
        }
        live.buildIndex(rebuild)
      })().catch((e) => ignoreFailure(FAILURE.indexStatusOptional, e))
    },
    onFtClear: () => {
      void (async () => {
        const live = paneLive.current
        const go = await live.askConfirm({
          title: '删除全文索引？',
          body: '搜索正文前需要重建一次。文献本身不受影响。',
          ok: '删除索引'
        })
        if (!go) return
        live.clearIndex()
      })().catch((e) => ignoreFailure(FAILURE.indexStatusOptional, e))
    },
    onFtCancel: () => paneLive.current.cancelIndex(),
    onFtOpenSettings: () => {
      paneLive.current.setSetSec('全文检索')
      paneLive.current.setSettings(true)
    },
    onRefsRetry: () => paneLive.current.retryRefs(),
    onRefsCancel: () => void paneLive.current.cancelRefsBuild(),
    onRefsBuild: () => void paneLive.current.buildRefs(),
    onRefsClearSearch: () => {
      // The same × path as the search box, plus the scope decision that
      // brings the library table back instead of leaving the reader on an
      // empty references pane with no word in the box.
      paneLive.current.clearSearch()
      paneLive.current.onScope('all')
    },
    onFocusSearch: () => {
      searchRef.current?.focus()
      searchRef.current?.select()
    },
    onRefsClose: () => {
      paneLive.current.setView(LIBRARY)
      paneLive.current.onScope('all')
    },
    onOpen: (d: Doc, page: number) => paneLive.current.openPaper(d, page),
    onNotesClose: () => paneLive.current.setView(LIBRARY),
    onNotesOpen: (d: Doc, page: number) => {
      paneLive.current.setView(LIBRARY)
      paneLive.current.openPaper(d, page)
    },
    onNotesDelete: (a: Annotation) => void paneLive.current.deleteAnnotation(a),
    // The delegate itself owns the short ceiling, so a second caller of this
    // stable pane delegate cannot get a channel with no clock on it. The
    // NotesView caller keeps its own failure line and clipboard gate; this
    // adds no second report, only the same neutral local deadline.
    onNotesCopy: (a: Annotation, d: Doc | undefined) =>
      localAckAnswer(window.api.copyText(
        [a.note || a.text || '', d ? `${d.title ?? ''} · p${annotationPages(a)[0] ?? 1}` : '']
          .filter(Boolean)
          .join('\n')
      )),
    onAddClose: () => paneLive.current.setView(LIBRARY),
    onAddAdded: (created: Doc[]) => appendCreated(created, paneLive.current.setLib),
    onImportClose: () => paneLive.current.setView(LIBRARY),
    onImportImported: (created: Doc[]) => appendCreated(created, paneLive.current.setLib),
    // a trashed record is not in `docs`; openPaper holds the record
    // on its tab so the right pane has something to show later.
    onTrashOpen: (d: Doc) => paneLive.current.openPaper(d, null),
    onTrashRestore: (id: string) => void paneLive.current.restoreTrashed(id),
    onTrashPurge: (id: string) => void paneLive.current.purgeTrashed(id),
    onTrashPurgeAll: () => void paneLive.current.purgeAllTrashed(),
    onDupesIgnore: (ids) => {
      const live = paneLive.current
      const next = [...live.dupeIgnores, ids]
      live.setDupeIgnores(next)
      void live.writeConfig({ dupeIgnores: next })
    },
    onDupesRestore: (ids) => {
      // The pane names a decision by its sorted-id key. Restoring
      // uses the same key so the two answers cannot drift apart.
      const live = paneLive.current
      const next = withoutIgnoredGroup(live.dupeIgnores, ids)
      live.setDupeIgnores(next)
      void live.writeConfig({ dupeIgnores: next })
    },
    onDupesClose: () => paneLive.current.setView(LIBRARY),
    // a paper that has no file on disk opens on its details:
    // which of two entries has the PDF is very often exactly what
    // the reader came here to find out
    onDupesOpen: (d) => paneLive.current.openPaper(d, null),
    onDupesMerge: (g, keeper) => mergeDupesLive.current(g, keeper)
  }

  return (
    <I18nProvider translator={translator}>
    <div
      className={'app' + (dropping ? ' dropping' : '')}
      onDragOver={(e) => {
        e.preventDefault()
        // dragover is delivered once per frame for the whole crossing. Once
        // the hint is up, the only work left is preventDefault above; the
        // DataTransfer array and the state write used to run every frame.
        if (dropping) return
        // Only a drag that is carrying files is a request to import.  A
        // document being dragged out of the table carries no files, and
        // telling the reader "松手即导入 PDF" for that is what made dragging
        // a paper into a folder look unsupported.  `files` is empty until the
        // drop lands, so `types` is the only thing readable all the way
        // through the drag.
        if (!Array.from(e.dataTransfer.types).includes('Files')) return
        setDropping(true)
      }}
      onDragLeave={(e) => {
        // ignore the bubbling leave events fired when crossing child nodes
        if (!e.currentTarget.contains(e.relatedTarget as Node)) setDropping(false)
      }}
      onDrop={onDrop}
    >
      {/* One chrome row: the toolbar carries the window identity at its left
          and reserves room for the OS controls at its right. */}
      <PaneBoundary scope={TOOLBAR_SCOPE} compact>
      <Toolbar
        searchRef={searchRef}
        busy={busy}
        onSync={chrome.onSync}
        upd={upd}
        // A toggle, not a one-way set: the toolbar press and the sheet's own
        // close answer the same state. Opening from the toolbar also drops a
        // leftover "go to settings" focus, or the sheet would scroll to a
        // section from a previous visit instead of opening at the top.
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
        onShowCols={setShowCols}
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
          {/* Most failures put a plain string here — a local library read,
              an update check, an annotation write, a PDF import. Only sync
              failures have a retry button, so the rest used to offer nothing
              but a close × with a sentence the reader may need to paste into
              a bug report. One bounded copy press gives every one of them an
              actionable next step without guessing which action failed; the
              sync banner copies its visible friendly sentence, not the raw
              reason hidden behind it. */}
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
          {/*
            The one banner that stays.  The others clear themselves after a
            couple of seconds, which is right for "copied" and wrong for a
            reason a sync failed: that is worth reading more than once, and
            it used to sit there until some later operation happened to
            push it off.  So it gets a way out instead of a timeout.
          */}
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

      {view.kind === 'reader' && selected ? (
        <div className="body reading">
          <div className="pane-head">
            {/* Escape leaves the whole-window reader from App's key handler;
                this is the visible control that key activates, so the
                accessible key belongs here rather than on the reading button
                that only opens the view. */}
            <button className="pane-head-btn" aria-keyshortcuts="Escape" onClick={() => setView(LIBRARY)}>
              {translator('← 回到列表')}
            </button>
            <span className="grow" />
            <span className="badge" title={boundedSkipSampleName(selected.title)}>
              {clampText(selected.title ?? translator('无标题'), 60)}
            </span>
            {/* In the whole-window reader the table is gone, so this clipped
                badge is the only title on screen. Copying it used to require
                leaving the reader and finding the row in the list. */}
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
        <div className="pane pane-left" style={{ flexBasis: effective.leftW }}>
          <div className="pane-head">
            <span>{translator('文件夹')}</span>
            <span className="grow" />
            <button
              className="pane-head-btn"
              title={translator('新建文件夹')}
              aria-label={translator('新建文件夹')}
              onClick={() =>
                setAsk({
                  title: '新文件夹名称',
                  initial: '',
                  onOk: async (n) => {
                    setAsk(null)
                    if (!n) return
                    void actionGuard.run('新建文件夹', async () => {
                      const f = await cloudActionAnswer(window.api.createFolder(n), IPC_CLOUD_ACTION_TIMEOUT_MS)
                      setFolders((fs) => [...fs, f])
                    })
                  }
                })
              }
            >
              +
            </button>
          </div>
          <PaneBoundary scope={paneScope('folders', folders.length)}>
          <FolderTree
            folders={folders}
            tree={tree}
            counts={folderCount}
            total={docs.length}
            saved={saved}
            savedCounts={savedCounts}
            activeSearch={activeSearch}
            onSelectSearch={applySearch}
            onDeleteSearch={deleteSearch}
            selected={folderId}
            // The folders the selected paper belongs to, highlighted without
            // changing which folder filters the list.
            related={selected?.folder_uuids ?? NO_FOLDER_IDS}
            // picking a folder or "all" leaves the saved search
            onSelect={selectFolder}
            onDrop={dropOnFolder}
            // Every one of these used to be an async prop with no catch: a
            // rejected IPC call left an unhandled rejection and a window that
            // looked as though the click had never happened.
            onRename={renameFolder}
            renameRequest={renameReq}
            onDelete={deleteFolder}
            onMove={moveFolder}
          />
          </PaneBoundary>
        </div>

        <Splitter
          onMove={dragLeft}
          onReset={() => setLeft(DEFAULT_LEFT_W)}
          onNudge={(d) => setLeft(effective.leftW + d)}
          title={translator('拖动改变文件夹栏宽度，双击复位')}
          ariaLabel={translator('文件夹栏宽度')}
          value={effective.leftW} min={LEFT_MIN} max={LEFT_MAX}
        />

        <PaneBoundary scope={view.kind}>
        {view.kind === 'add' ? (
          <AddByIdView
            docs={docs}
            onClose={panes.onAddClose}
            onAdded={panes.onAddAdded}
          />
        ) : view.kind === 'import' ? (
          <ImportView
            entries={view.entries}
            docs={docs}
            onClose={panes.onImportClose}
            onImported={panes.onImportImported}
          />
        ) : view.kind === 'fulltext' ? (
          <FullTextView
            query={ftQuery}
            hits={ftHits}
            searching={ftSearching}
            docById={docsById}
            sort={sort}
            status={ftStat}
            error={ftError}
            onRetry={panes.onFtRetry}
            onRetryStatus={panes.onFtRetryStatus}
            onClose={panes.onFtClose}
            onBuild={panes.onFtBuild}
            onClear={panes.onFtClear}
            stopping={ftStopping}
            onCancel={panes.onFtCancel}
            onOpenSettings={panes.onFtOpenSettings}
            onErr={setErr}
            onFocusSearch={panes.onFocusSearch}
            onOpen={panes.onOpen}
            onContextMenu={openRowMenu}
          />
        ) : view.kind === 'annotations' ? (
          <NotesView
            anns={view.anns}
            docById={docsById}
            onClose={panes.onNotesClose}
            onOpen={panes.onNotesOpen}
            onDelete={panes.onNotesDelete}
            deleting={deletingAnn}
            onErr={setErr}
            onCopy={panes.onNotesCopy}
          />
        ) : view.kind === 'dupes' ? (
          <DupesView
            groups={view.groups}
            ignored={dupeIgnores}
            onIgnore={panes.onDupesIgnore}
            onRestore={panes.onDupesRestore}
            onClose={panes.onDupesClose}
            onOpen={panes.onDupesOpen}
            openId={selId}
            onMerge={panes.onDupesMerge}
            onErr={setErr}
          />
        ) : setup ? (
          <SetupGuide
            step={setup}
            busy={busy}
            onAuthorize={async (clientId, clientSecret) => {
              const from = tokenScope.current.read()
              // The authorization BrowserWindow is the one native dialog a
              // reader waits *inside*. Main's ten-minute clock only protects
              // its own promise; a lost channel or a stalled main process
              // never settles this invoke, and SetupGuide's runningRef then
              // holds 「授权并接入」 disabled for the rest of the session
              // with no line under the fields. The long ceiling is local and
              // neutral, exactly as it is for the other native dialogs.
              let r: { ok: boolean; error?: string } | undefined
              let ceiling: unknown
              try {
                r = await userDialogAnswer(window.api.authorize(clientId, clientSecret))
              } catch (e) {
                ceiling = e
              }
              const decision = authorizeDecision(
                r, ceiling, AUTH_TIMEOUT_MESSAGE, AUTH_CANCELLED_MESSAGE
              )
              const mayReport = tokenScope.current.mayReport(from)
              // A success starts a whole cloud sync and can leave the
              // reauthorize view. The guide can be dismissed with the
              // browser window still open: that answer belongs to a surface
              // the reader has already left.
              if (authorizeShouldSync(decision, mayReport)) {
                await syncAfterAuthorization()
                return null
              }
              if (!authorizeShouldShowLine(decision, mayReport)) return null
              // Closing the authorization window is the reader's own
              // choice, not a failure of something they did right; the
              // sentinel is shared with main so a wording change on either
              // side cannot turn a deliberate close into a generic error.
              if (decision.intent === 'timeout') {
                return translator('授权等待超时，请再试一次。')
              }
              return describeActionFailure(decision.failure, translator)
            }}
            onImportToken={async () => {
              const from = tokenScope.current.read()
              const what = translator('导入授权文件失败')
              const answer = await userDialogAnswer(window.api.importToken())
                .then((r) => ({ intent: tokenAnswerIntent(r), failure: r?.error as unknown }))
                .catch((e: unknown) => ({ intent: 'report' as const, failure: e }))
              if (!tokenScope.current.mayReport(from)) return
              if (answer.intent === 'sync') {
                // SetupGuide's `() => void` prop does not consume the async
                // answer. The `.catch` above only covers importToken(), so a
                // rejected post-import sync used to become a global
                // unhandled rejection with no line on the guide or the banner.
                try {
                  await syncAfterAuthorization()
                } catch (e) {
                  setErr(friendlyError(e, what, translator))
                }
              } else if (answer.intent === 'report') {
                setErr(friendlyError(answer.failure, what, translator))
              }
            }}
            onSync={() => void syncAndFetchPdfs(false).catch((e) =>
              setErr(friendlyError(e, translator('同步失败'), translator))
            )}
            onDismiss={() => {
              setShowSetup(false)
              if (view.kind === 'reauthorize') setView(LIBRARY)
            }}
          />
        ) : view.kind === 'trash' ? (
          <TrashView
            docs={view.docs}
            onClose={leaveView}
            onOpen={panes.onTrashOpen}
            openId={pinned?.id ?? null}
            onRestore={panes.onTrashRestore}
            restoringId={restoringId}
            onPurge={panes.onTrashPurge}
            onPurgeAll={panes.onTrashPurgeAll}
          />
        ) : (
        <div className="pane pane-mid">
          <div className="pane-head">
            <span>{translator('文献')}</span>
            <span className="grow" />
            <span className="pane-head-stat" role="status" title={pdfDir || undefined}>
              {pdfDir
                ? translator('PDF：{dir}', { dir: clampTail(pdfDir, 42) })
                : translator('未设置 PDF 目录')}
            </span>
            {/* The pane head is where a reader spends the whole session, and
                `clampTail` keeps only the tail of a long path — the least
                useful part when the value is needed in a file manager or a
                bug report. Settings already offers the whole value; this
                gives the same one press next to the clipped sentence. */}
            {pdfDir && (
              <CopyValueButton
                value={pdfDir}
                failure="复制失败"
                label="把当前 PDF 目录的完整路径复制到剪贴板"
                onErr={setErr}
              />
            )}
            <button
              className="pane-head-btn"
              onClick={() => void pickDir()}
            >
              {translator('改目录')}
            </button>
            <button
              className="pane-head-btn"
              title={translator('设置下载与重命名 PDF 用的文件名模板')}
              onClick={askNameTemplate}
            >
              {translator('命名')}
            </button>
          </div>
          {/*
            Not a guide and not a banner: a library without a PDF directory
            half works, and the half that is missing — downloading, and the
            full-text index, which can only read files on disk — is the half
            this app exists for.  It was one line of grey text in the pane
            header, which is how it stayed unset.
          */}
          {!pdfDir && (
            <div className="setup-hint" role="status">
              <span>
                {translator('还没设 PDF 目录。下载的 PDF 没有地方放，全文检索也只能读磁盘上的文件——这两件事都还不能用。')}
              </span>
              <button onClick={() => void pickDir()}>{translator('选择目录')}</button>
            </div>
          )}
          {multi.length > 1 && (
            <div className="batch-bar">
              <span role="status">{translator('已选 {n} 条', { n: multi.length })}</span>
              <select
                value=""
                onChange={(e) => {
                  const fid = e.target.value
                  e.currentTarget.value = ''
                  if (fid) batchFolder(fid)
                }}
                title={translator('把选中的文献加入文件夹')}
                aria-label={translator('把选中的文献加入文件夹')}
              >
                <option value="">{translator('＋ 加入文件夹…')}</option>
                {folderOptions}
              </select>
              {currentFolder && (
                <button
                  onClick={batchUnfolder}
                  title={translator('把选中的文献从「{name}」里去掉，文献本身保留', {
                    name: boundedSkipSampleName(currentFolder.name)
                  })}
                >
                  {translator('移出「{name}」', { name: currentFolder.name })}
                </button>
              )}
              <button
                className="danger"
                onClick={batchTrash}
                title={translator('移入回收站后仍可在回收站里恢复，会先问一下')}
              >
                {translator('移入回收站')}
              </button>
              <MenuButton
                label={saving ? translator('导出中…') : translator('导出')}
                title={saving
                  ? translator(EXPORT_BUSY_TITLE)
                  : translator('把选中的这些写成 BibTeX / RIS / EndNote XML')}
                busy={saving}
                items={batchExportItems}
              />
              <button
                onClick={() => void copyCitation(selectedDocs).catch((e) =>
                  setErr(friendlyError(e, translator('复制失败'), translator))
                )}
                title={translator('把选中条目的格式化引文复制到剪贴板  (Ctrl+Shift+C)')}
                aria-keyshortcuts={SHORTCUT_ACCESSIBLE_KEYS.copyCitation}
              >
                {translator('复制引文')}
              </button>
              <button
                disabled={!needPdfCount || !!dlRun}
                aria-busy={!!dlRun || undefined}
                onClick={() => void batchDownload(selectedDocs).catch((e) =>
                  setErr(friendlyError(e, translator('下载 PDF'), translator))
                )}
                title={
                  dlRun
                    ? translator('正在从云端下载…')
                    : needPdfCount
                      ? translator('把选中的 {n} 篇里本地还没有的 PDF 从云端下载下来', { n: needPdfCount })
                      : translator('选中的这些本地都已经有 PDF 了')
                }
              >
                {translator('下载 PDF')}{needPdfCount ? translator('（{n}）', { n: needPdfCount }) : ''}
              </button>
              <button
                onClick={() => setBatchEdit(true)}
                title={translator('给选中的每一条统一加标签、改类型、设星标或已读')}
              >
                {translator('改字段…')}
              </button>
              <span className="grow" />
              <button onClick={() => setMulti([])}>{translator('取消选择')}</button>
            </div>
          )}
          {/** The run's own stage is spoken once from the sr-only line below.
               *  A polite span here reread every increment, the "正在停止…"
               *  button label and the counter dozens of times in one run. */}
          {importRun && (
            <div className="batch-bar" aria-live="off">
              <span>
                {translator('正在导入 PDF {done} / {total}…', {
                  done: importRun.done, total: importRun.total
                })}
              </span>
              <span className="grow" />
              {/* The press has to be visible in the same frame. Files already
                  in flight still answer, so without this the button looks
                  dead until the last upload comes back. */}
              <button
                className="mini-btn"
                disabled={importRun.stopping}
                aria-busy={importRun.stopping || undefined}
                title={translator('停下这次导入，已经导入的文献会留着')}
                onClick={() => {
                  importStop.current = true
                  setImportRun((r) => (r ? { ...r, stopping: true } : r))
                }}
              >
                {translator(importRun.stopping ? '正在停止…' : '停止')}
              </button>
            </div>
          )}
          {dlRun && (
            <div className="batch-bar" aria-live="off">
              <span>
                {translator('正在下载 PDF {done} / {total}…', {
                  done: dlRun.done, total: dlRun.total
                })}
                {dlRun.quiet && ` · ${translator('启动时按设置自动补齐')}`}
              </span>
              {/* which paper is the only honest answer to "is it stuck?": a
                  counter that has not moved for a minute looks exactly like a
                  hang, and a download that blocked the reader from doing
                  anything else while it ran would be the wrong trade */}
              <span className="grow" />
              {dlRun.quiet && (
                <button
                  className="mini-btn"
                  disabled={dlStopping}
                  aria-busy={dlStopping || undefined}
                  title={translator('停下这次下载，并打开控制它的设置')}
                  onClick={() => {
                    dlStop.current = true
                    setDlStopping(true)
                    setSetSec('同步')
                    setSettings(true)
                  }}
                >
                  {translator(dlStopping ? '正在停止…' : '停止并去设置')}
                </button>
              )}
              <button
                className="danger mini-btn"
                disabled={dlStopping}
                aria-busy={dlStopping || undefined}
                title={translator('停下。已经下载下来的会留着')}
                onClick={() => {
                  dlStop.current = true
                  setDlStopping(true)
                }}
              >
                {translator(dlStopping ? '正在停止…' : '停止')}
              </button>
            </div>
          )}
          {renameRun && (
            <div className="batch-bar" aria-live="off">
              <span>
                {renameRun.total > 0
                  ? translator(
                    renameRun.phase === 'check'
                      ? '正在检查本地 PDF 文件名 {done} / {total}…'
                      : '正在按新模板改名本地 PDF {done} / {total}…',
                    { done: renameRun.done, total: renameRun.total }
                  )
                  : translator(
                    renameRun.phase === 'check'
                      ? '正在检查本地 PDF 文件名…'
                      : '正在按新模板改名本地 PDF…'
                  )}
              </span>
              <span className="grow" />
              <button
                className="danger mini-btn"
                disabled={renameStopping}
                aria-busy={renameStopping || undefined}
                title={translator(
                  renameRun.phase === 'check'
                    ? '停下。这次只是检查，不会改动文件'
                    : '停下。已经改名的文件会留着'
                )}
                onClick={() => void cancelRename()}
              >
                {renameStopping ? translator('正在停止…') : translator('停止')}
              </button>
            </div>
          )}
          {citationRefreshRun && (
            <div className="batch-bar" aria-live="off">
              <span>
                {citationRefreshRun.total > 0
                  ? translator('正在补查被引次数 {done} / {total}…', {
                    done: citationRefreshRun.done, total: citationRefreshRun.total
                  })
                  : translator('正在补查被引次数…')}
              </span>
              <span className="grow" />
              <button
                className="danger mini-btn"
                disabled={citationRefreshStopping}
                aria-busy={citationRefreshStopping || undefined}
                title={translator('停下。已经记录的数字会保留')}
                onClick={() => void stopCitationRefresh()}
              >
                {citationRefreshStopping ? translator('正在停止…') : translator('停止')}
              </button>
            </div>
          )}
          {leaveRun && (
            <div className="batch-bar" aria-live="off">
              <span>
                {translator('复制 PDF {done}/{total}…', {
                  done: leaveRun.done, total: leaveRun.total
                })}
              </span>
              <span className="grow" />
              <button
                className="danger mini-btn"
                disabled={leaveStopping}
                aria-busy={leaveStopping || undefined}
                title={translator('停下。已经复制的 PDF 会留着')}
                onClick={() => void cancelLeave()}
              >
                {leaveStopping ? translator('正在停止…') : translator('停止')}
              </button>
            </div>
          )}
          {batchStage && (
            <span className="sr-only" role="status" aria-live="polite">{batchStage}</span>
          )}
          {batchProgressLine && (
            <div className="pdf-msg" aria-live="off" title={batchProgressLine}>{batchProgressLine}</div>
          )}
          {batchMsg && <div className="pdf-msg" role="status" title={batchMsg}>{batchMsg}</div>}
          {/*
            While there is something in the search box, the middle pane answers
            why each paper is on the list rather than just that it is.  A table
            can only say the second thing: the same fifty rows come back for a
            word in the title and for a word that appears once in the abstract,
            and the reader has to open them one at a time to tell which.

            The table is for comparing one column across many papers; these
            cards are for reading one paper at a time.  Both are wanted, so the
            query is what decides, and clearing the box gives the table back.
          */}
          {scope === 'references' ? (
            // Only the library pane belongs to the references scope. Every
            // other view (add, import, trash, dupes, annotations, fulltext)
            // keeps its own entry point, so choosing them cannot be swallowed
            // by a scope that has no view of its own.
            <RefsView
              query={query}
              hits={refsHits}
              docById={docsById}
              building={refsBuilding}
              stopped={refsStopped}
              stopping={refsStopping}
              searching={refsSearching}
              progress={refsProgress}
              status={refsStatus}
              error={refsError}
              errorDetail={refsErrorDetail}
              onRetry={panes.onRefsRetry}
              onCancel={panes.onRefsCancel}
              onBuild={panes.onRefsBuild}
              onClearSearch={panes.onRefsClearSearch}
              onClose={panes.onRefsClose}
              onOpenSettings={toggleSettings}
              onErr={setErr}
              onFocusSearch={panes.onFocusSearch}
              onOpen={panes.onOpen}
              onContextMenu={openRowMenu}
            />
          ) : query.trim() ? (
            <SearchResults
              docs={filtered}
              indexById={filteredIndex}
              // The list, the near-match terms and the <mark>s on the cards
              // all belong to the deferred answer. Giving the raw query to
              // the cards rebuilt their match cache on every keystroke and
              // highlighted words the list was not filtered by.
              query={deferredQuery}
              searching={deferredQuery !== query}
              nearTerms={nearTerms}
              noteMap={noteMap}
              fontSize={fontSize}
              multi={multi}
              selectedId={selId}
              empty={emptyState}
              onContextMenu={openRowMenu}
              onSelect={onRowSelect}
              onClearSelection={clearSelection}
            />
          ) : (
            <DocTable
              docs={filtered}
              indexById={filteredIndex}
              fontSize={fontSize}
              cols={cols}
              citationCounts={citationCountValues}
              colWidths={colWidths}
              onColWidth={setColWidth}
              onColMove={moveCol}
              sort={sort}
              onSort={sortBy}
              multi={multi}
              selectedId={selId}
              empty={emptyState}
              onContextMenu={openRowMenu}
              onToggleStar={toggleStar}
              onSelect={onRowSelect}
              onClearSelection={clearSelection}
            />
          )}
        </div>
        )}
        </PaneBoundary>

        {/* No paper and no tab means no reading pane and no drag edge: the
            catalogue gets the whole row. Both leave together so the splitter
            never ends up as a hairline with nothing to resize. */}
        {showRightPane && (
        <>
        <Splitter
          onMove={dragRight}
          onReset={() => setRight(DEFAULT_RIGHT_PCT)}
          onNudge={(d) => setRight(effective.rightPct - d / 10)}
          title={translator('拖动改变阅读栏宽度，双击复位')}
          ariaLabel={translator('阅读栏宽度')}
          value={effective.rightPct} min={RIGHT_MIN} max={RIGHT_MAX}
        />

        <div className="pane pane-right" style={{ flexBasis: `${effective.rightPct}%` }}>
          {openPapers.length ? (
            <div className="paper-tabs">
              {openPapers.map((p) => (
                <div
                  key={p.id}
                  data-id={p.id}
                  className={
                    'paper-tab' +
                    (selId === p.id ? ' active' : '') +
                    (p.preview ? ' preview' : '')
                  }
                  onDoubleClick={() => pinOpenPaper(p.id)}
                >
                  <button
                    className="paper-tab-label"
                    title={boundedSkipSampleName(p.doc.title)}
                    // The active tab was a colour block and the preview tab
                    // an italic font: both were style-only states. Each label
                    // is a normal tab stop, so `aria-current` plus an
                    // announced word is enough without promising the
                    // arrow-key tablist contract this bar does not implement.
                    aria-current={selId === p.id ? 'true' : undefined}
                    onClick={() => activatePaper(p)}
                  >
                    {p.doc.title || translator('(无标题)')}
                    {p.preview && (
                      <span className="sr-only">{translator('预览标签')}</span>
                    )}
                  </button>
                  {p.preview && (
                    <button
                      className="paper-tab-pin"
                      title={translator('固定这个标签')}
                      aria-label={translator('固定这个标签')}
                      onClick={() => pinOpenPaper(p.id)}
                    >
                      ●
                    </button>
                  )}
                  <button
                    className="paper-tab-close"
                    title={translator('关闭这篇文献')}
                    aria-label={translator('关闭这篇文献')}
                    onClick={(e) => closePaper(p.id, e.currentTarget)}
                  >
                    ×
                  </button>
                </div>
              ))}
            </div>
          ) : null}
          <div className="pane-head">
            <button
              className={(rightTab === 'details' ? 'primary ' : '') + 'mini-btn'}
              aria-pressed={rightTab === 'details'}
              onClick={() => setRightTab('details')}
            >
              {translator('详情')}
            </button>
            <button
              className={(rightTab === 'pdf' ? 'primary ' : '') + 'mini-btn'}
              aria-pressed={rightTab === 'pdf'}
              onClick={() => setRightTab('pdf')}
            >
              PDF
            </button>
            <span className="grow" />
            {selected?.citation_key && (
              <>
                <span className="badge" title={boundedSkipSampleName(selected.citation_key)}>
                  {clampText(selected.citation_key, 60)}
                </span>
                {/* A BibTeX key is the value a reader pastes into LaTeX. The
                    clipped badge could only be hovered, and 复制引文 wraps it
                    in \cite{}, so the raw key had no press of its own. */}
                <CopyValueButton
                  value={selected.citation_key}
                  failure="复制失败"
                  label="把引用键复制到剪贴板"
                  onErr={setErr}
                />
              </>
            )}
          </div>
          <PaneBoundary scope={rightTab + ':' + (selected?.id ?? '')}>
          {/* Tabs can survive a blank-space click while no row is selected.
              Keep the bar and its buttons on screen, but say nothing in the
              pane body: the catalogue is the way back to a paper now. */}
          {!selected ? null : pinnedSelected && rightTab === 'details' ? (
            <TrashedDocPanel
              doc={selected}
              onRestore={() => void restoreTrashed(selected.id)}
              restoring={restoringId === selected.id}
              onPurge={() => void purgeTrashed(selected.id)}
              onOpenPdf={() => setRightTab('pdf')}
              onErr={setErr}
            />
          ) : rightTab === 'details' ? (
            <DetailsPanel
              doc={selected}
              citationCounts={citationCounts[selected.id]}
              folders={folders}
              onSaved={detailsSaved}
              onTrash={detailsTrash}
              notes={notes}
              onLoadNotes={reloadNotes}
              onToggleFolder={detailsToggleFolder}
              onErr={setErr}
            />
          ) : (
            reader
          )}
          </PaneBoundary>
        </div>
        </>
        )}
      </div>
      )}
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
            // Turning the switch off is a decision about downloads already
            // running, not just about the next sync. Stop the bar and drop
            // anything held for a second batch, or the reader has to find a
            // second, unrelated button to get the same result.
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
      {/* A finger has no hover state: one delegated long-press listener gives
          every native `title` a touch equivalent. It renders nothing until a
          press is held, so the mouse window's DOM is unchanged. */}
      <TouchTooltip />
      {menu && (
        <RowMenu
          // A long press on another row while the menu is open only moves it:
          // without this key the card keeps the focus and the active index it
          // captured when it first mounted, so Escape returned focus to the
          // old row and Enter could activate a stale item.
          key={`${menu.docId}:${menu.x}:${menu.y}`}
          x={menu.x}
          y={menu.y}
          head={menuHead}
          headLabel={menuList.length > 1 ? undefined : headLabel}
          items={rowMenuItems}
          onClose={() => setMenu(null)}
        />
      )}
    </div>
    </I18nProvider>
  )
}

