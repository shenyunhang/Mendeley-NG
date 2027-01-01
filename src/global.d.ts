/**
 * The one IPC contract.  The preload script checks its implementation against
 * this interface at compile time, and `window.d.ts` gives the renderer the
 * same type.  There used to be two hand-written `Api` declarations -- one
 * here, one derived from the preload object -- and they had already drifted:
 * `openExternal` was declared `void` while the channel returned a promise.
 * Keeping the declaration here also keeps the smoke run's wiring checks
 * pointed at the file that actually names every channel.
 */
import type {
  Annotation,
  AppConfig,
  CitationCountsChanged,
  CitationCountsTable,
  CitationRefreshProgress,
  CitationRefreshResult,
  CloudAnnotation,
  DialogFilterLabels,
  Doc,
  Folder,
  FtHit,
  FtStatus,
  LeaveProgress,
  Library,
  MetaCandidate,
  RefHit,
  SyncStatus,
  SystemTheme,
  UpdateState
} from '../shared/types'
import type { PickedImportFiles } from '../shared/importFileRules'
import type { AnnotationEdit, AnnotationEditAnswer } from '../shared/annotationEdit'
import type { AnnotationSyncAnswer, AnnotationSyncIntent } from '../shared/annotationSyncIntent'
import type { RenameProgress } from '../shared/renamePlan'
import type { ReattachAnswerRow } from '../shared/reattachAnswerPlan'

export interface Api {
  loadLibrary: () => Promise<Library | { error: string } | null>
  sync: (full?: boolean) => Promise<
    { docs: Doc[]; folders: Folder[]; trashedIds?: string[] } | { error: string }
  >
  hasToken: () => Promise<boolean>
  onSyncStatus: (cb: (s: SyncStatus) => void) => () => void
  appVersion: () => Promise<string>
  getConfig: () => Promise<AppConfig>
  setConfig: (c: Partial<AppConfig>) => Promise<AppConfig>
  copyText: (t: string) => Promise<boolean>
  readClipboard: () => Promise<string>
  pickPdfDir: () => Promise<string | null>
  importToken: () => Promise<{ ok: boolean; error?: string } | null>
  authorize: (
    clientId: string,
    clientSecret: string
  ) => Promise<{ ok: boolean; error?: string }>
  saveText: (
    name: string,
    text: string,
    kind: string,
    ext: string,
    title?: string
  ) => Promise<{ path?: string; canceled?: boolean; error?: string }>
  pickDir: (title: string) => Promise<string | null>
  pdfPlan: (files: string[]) => Promise<{
    copies: { from: string; to: string }[]
    bytes: number
    /** How many of the supplied files were left out of the bounded plan. */
    overflow: number
  }>
  leaveLibrary: (
    dir: string,
    files: { name: string; text: string }[],
    copies: { from: string; to: string }[]
  ) => Promise<{
    dir?: string
    files?: string[]
    copied?: number
    /** A bounded sample of copy failures; `failedTotal` is their real count. */
    failed?: { from: string; error: string }[]
    failedTotal?: number
    bytes?: number
    error?: string
    cancelled?: boolean
  }>
  cancelLeaveLibrary: () => Promise<{ ok: boolean }>
  onLeaveProgress: (cb: (s: LeaveProgress) => void) => () => void
  patchDoc: (id: string, body: Record<string, unknown>) => Promise<Doc>
  trashDoc: (id: string) => Promise<{ ok: boolean }>
  listTrash: () => Promise<Doc[]>
  restoreDoc: (id: string) => Promise<Doc>
  purgeDoc: (id: string) => Promise<{ ok: boolean }>
  addToFolder: (folderId: string, docId: string) => Promise<{ ok: boolean }>
  removeFromFolder: (folderId: string, docId: string) => Promise<{ ok: boolean }>
  createFolder: (name: string) => Promise<Folder>
  patchFolder: (
    id: string,
    body: { name?: string; parent_id?: string | null }
  ) => Promise<Folder>
  deleteFolder: (id: string) => Promise<{ ok: boolean }>
  renamePdfs: (template: string, apply: boolean) => Promise<{
    total: number
    renamed: number
    skipped: number
    sample: string[]
    /** A stable code when the template was refused before any file was read. */
    error?: string
    /** True when the batch was stopped; files already moved stay. */
    stopped?: boolean
  }>
  cancelRenamePdfs: () => Promise<{ ok: boolean; phase?: RenameProgress['phase'] }>
  onRenameProgress: (cb: (s: RenameProgress) => void) => () => void
  ftStatus: () => Promise<FtStatus>
  ftBuild: (rebuild?: boolean) => Promise<FtStatus>
  ftCancel: () => Promise<FtStatus>
  ftClear: () => Promise<FtStatus>
  ftSearch: (q: string) => Promise<FtHit[]>
  onFtProgress: (cb: (s: FtStatus) => void) => () => void
  /** Build / refresh the trailing-References index and report progress. */
  buildRefsIndex: () => Promise<
    { total: number; indexed: number; skipped: string[]; cancelled: boolean } | { error: string }
  >
  /** Stop a reference-index run; papers already read stay indexed. */
  cancelRefsIndex: () => Promise<{ indexed: number; total: number } | { error: string }>
  searchRefs: (q: string) => Promise<RefHit[] | { error: string }>
  refsStatus: () => Promise<{ indexed: number; total: number } | { error: string }>
  onRefsProgress: (cb: (p: { done: number; total: number }) => void) => () => void
  loadAnnotations: () => Promise<Annotation[]>
  /** The reader writes highlights on its own, without handing a copy back to
   *  the app. This signal is what keeps the export menu's answer honest. */
  onAnnotationsChanged: (cb: () => void) => () => void
  pullAnnotations: (docId: string) => Promise<CloudAnnotation[]>
  pushAnnotations: (
    docId: string,
    filehash: string,
    items: { page: number; x: number; y: number; w: number; h: number }[]
  ) => Promise<CloudAnnotation[]>
  deleteRemoteAnnotation: (id: string) => Promise<{ ok: boolean }>
  fileHash: (docId: string) => Promise<string | null>
  saveAnnotations: (list: Annotation[]) => Promise<{ ok: boolean }>
  /** One paper's edit, applied at the head of the annotation write chain.
   *  Answers that paper's rows and the row a removal took out. */
  editAnnotations: (edit: AnnotationEdit) => Promise<AnnotationEditAnswer>
  /** Only this paper's marks, for the manual sync's upload list. The read
   *  is cached in the main process, so no whole table crosses IPC. */
  annotationRowsFor: (docId: string) => Promise<Annotation[]>
  /** One paper's sync intent, applied at the head of the same write chain.
   *  Answers that paper's rows after the merge. */
  syncAnnotations: (intent: AnnotationSyncIntent) => Promise<AnnotationSyncAnswer>
  /** Best-effort start-up pass over the papers that already have local marks.
   *  `skipped` is a bounded diagnostic sample; `skippedTotal` is the count. */
  syncAnnotationsAtStart: () => Promise<{
    docs: number
    pulled: number
    pushed: number
    skipped: string[]
    skippedTotal?: number
  }>
  loadNotes: () => Promise<Record<string, string>>
  setNote: (docId: string, text: string) => Promise<{ ok: boolean }>
  loadReading: () => Promise<Record<string, number>>
  setReading: (docId: string, page: number) => Promise<{ ok: boolean }>
  createDoc: (body: Record<string, unknown>) => Promise<Doc>
  /** A bibliography file comes back as text for the preview; a PDF comes
   *  back as bytes because the server reads its metadata, not the renderer. */
  openRefFiles: (labels?: DialogFilterLabels) => Promise<PickedImportFiles>
  lookupMeta: (docId: string) => Promise<MetaCandidate[]>
  resolveIdentifier: (value: string) => Promise<MetaCandidate[]>
  /** The local table of inbound citation counts, keyed by document id and
   *  then by source: Crossref, OpenAlex, Semantic Scholar. */
  loadCitationCounts: () => Promise<CitationCountsTable>
  /** One lookup's accepted answers, or one whole refresh write batch of
   *  them. Both shapes reach the same per-paper merge rule in the window. */
  onCitationCountsChanged: (
    cb: (change: CitationCountsChanged) => void
  ) => () => void
  /** One bounded full-library pass over the papers whose source slots are
   *  still empty. The answer belongs to the run already in flight if pressed
   *  twice, and a stop keeps every answer that has already landed. */
  refreshCitationCounts: (reason?: 'startup') => Promise<CitationRefreshResult>
  stopCitationRefresh: () => Promise<{ ok: boolean }>
  onCitationCountsRefreshProgress: (cb: (progress: CitationRefreshProgress) => void) => () => void
  importPdf: (
    name: string,
    bytes: ArrayBuffer,
    ids: { doi?: string; arxiv?: string }
  ) => Promise<Doc>
  reattachPdfs: () => Promise<ReattachAnswerRow[] | { error: string }>
  downloadPdf: (docId: string) => Promise<{
    ok: boolean
    path?: string
    size?: number
    error?: string
  }>
  /** `quiet` suppresses the "no update" and error notices, for the check the
   *  app makes on its own at startup. */
  checkUpdate: (quiet?: boolean) => Promise<{
    version?: string | null
    available?: boolean
    unsupported?: boolean
    error?: string
  }>
  downloadUpdate: () => Promise<{ ok?: boolean; noUpdate?: boolean; error?: string }>
  installUpdate: () => Promise<{ ok: boolean }>
  deferUpdate: () => Promise<{ ok: boolean }>
  onUpdateState: (cb: (s: UpdateState) => void) => () => void
  pdfUrl: (absPath: string) => string
  openExternal: (url: string) => Promise<{ ok: boolean; error?: string }>
  revealPdf: (p: string) => Promise<{ ok: boolean; error?: string }>
  openPdfExternally: (p: string) => Promise<{ ok: boolean; error?: string }>
  getSystemTheme: () => Promise<SystemTheme>
  onSystemTheme: (cb: (s: SystemTheme) => void) => () => void
  /** The window controls are drawn in the page.  A maximise that came from
   *  the OS arrives through onWindowMaximized; windowMaximized answers the
   *  first read before that listener has been installed. */
  windowMinimize: () => Promise<boolean>
  windowToggleMaximize: () => Promise<boolean>
  windowClose: () => Promise<boolean>
  windowMaximized: () => Promise<boolean>
  onWindowMaximized: (cb: (maximized: boolean) => void) => () => void
}
