import { contextBridge, ipcRenderer } from 'electron'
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
} from '../../shared/types'
import type { PickedImportFiles } from '../../shared/importFileRules'
import type { AnnotationEdit, AnnotationEditAnswer } from '../../shared/annotationEdit'
import type { AnnotationSyncAnswer, AnnotationSyncIntent } from '../../shared/annotationSyncIntent'
import type { Api } from '../../src/global'
import type { ReattachAnswerRow } from '../../shared/reattachAnswerPlan'

/** Every channel the renderer can call, checked against the one shared
 *  contract.  `satisfies` would allow extra methods to appear here without
 *  the renderer ever hearing about them, so the annotation is explicit. */
const api: Api = {
  loadLibrary: () => ipcRenderer.invoke('library:load') as Promise<Library | { error: string } | null>,
  sync: (full = true) =>
    ipcRenderer.invoke('library:sync', full) as Promise<
      { docs: Doc[]; folders: Folder[]; trashedIds?: string[] } | { error: string }
    >,
  hasToken: () => ipcRenderer.invoke('library:hasToken') as Promise<boolean>,
  onSyncStatus: (cb: (s: SyncStatus) => void) => {
    const h = (_e: unknown, s: SyncStatus) => cb(s)
    ipcRenderer.on('sync:status', h)
    return () => ipcRenderer.removeListener('sync:status', h)
  },

  appVersion: () => ipcRenderer.invoke('app:version') as Promise<string>,
  getConfig: () => ipcRenderer.invoke('config:get') as Promise<AppConfig>,
  setConfig: (c: Partial<AppConfig>) => ipcRenderer.invoke('config:set', c) as Promise<AppConfig>,
  copyText: (t: string) => ipcRenderer.invoke('clipboard:write', t) as Promise<boolean>,
  readClipboard: () => ipcRenderer.invoke('clipboard:read') as Promise<string>,
  pickPdfDir: () => ipcRenderer.invoke('dialog:pickPdfDir') as Promise<string | null>,
  importToken: () => ipcRenderer.invoke('dialog:importToken') as Promise<{ ok: boolean; error?: string } | null>,
  /** Sign in to Mendeley in a window the app opens and keep the token.  This
   *  is the short way in; `importToken` is the way that does not involve
   *  typing a client_secret into a text box. */
  authorize: (clientId: string, clientSecret: string) =>
    ipcRenderer.invoke('auth:authorize', clientId, clientSecret) as Promise<{
      ok: boolean
      error?: string
    }>,
  /** Ask where to put an export, then write it.  `canceled` means the reader
   *  closed the dialog, which is not an error. */
  saveText: (name: string, text: string, kind: string, ext: string, title?: string) =>
    ipcRenderer.invoke('dialog:saveText', name, text, kind, ext, title) as Promise<{
      path?: string
      canceled?: boolean
      error?: string
    }>,
  pickDir: (title: string) => ipcRenderer.invoke('dialog:pickDir', title) as Promise<string | null>,
  /** What copying these PDFs would cost, and where each one would land. */
  pdfPlan: (files: string[]) =>
    ipcRenderer.invoke('export:pdfPlan', files) as Promise<{
      copies: { from: string; to: string }[]
      bytes: number
      overflow: number
    }>,
  /** The whole library, in one folder.  Returns what landed and what did not. */
  leaveLibrary: (
    dir: string,
    files: { name: string; text: string }[],
    copies: { from: string; to: string }[]
  ) =>
    ipcRenderer.invoke('export:leave', dir, files, copies) as Promise<{
      dir?: string
      files?: string[]
      copied?: number
      failed?: { from: string; error: string }[]
      failedTotal?: number
      bytes?: number
      error?: string
      cancelled?: boolean
    }>,
  /** Stop a running whole-library export; what already landed stays. */
  cancelLeaveLibrary: () =>
    ipcRenderer.invoke('export:leaveCancel') as Promise<{ ok: boolean }>,
  onLeaveProgress: (cb: (s: LeaveProgress) => void) => {
    const h = (_e: unknown, s: LeaveProgress) => cb(s)
    ipcRenderer.on('leave:progress', h)
    return () => ipcRenderer.removeListener('leave:progress', h)
  },

  patchDoc: (id: string, body: Record<string, unknown>) =>
    ipcRenderer.invoke('doc:patch', id, body) as Promise<Doc>,
  trashDoc: (id: string) => ipcRenderer.invoke('doc:trash', id) as Promise<{ ok: boolean }>,
  listTrash: () => ipcRenderer.invoke('trash:list') as Promise<Doc[]>,
  restoreDoc: (id: string) => ipcRenderer.invoke('trash:restore', id) as Promise<Doc>,
  purgeDoc: (id: string) => ipcRenderer.invoke('trash:purge', id) as Promise<{ ok: boolean }>,
  addToFolder: (folderId: string, docId: string) =>
    ipcRenderer.invoke('folder:add', folderId, docId) as Promise<{ ok: boolean }>,
  removeFromFolder: (folderId: string, docId: string) =>
    ipcRenderer.invoke('folder:remove', folderId, docId) as Promise<{ ok: boolean }>,
  createFolder: (name: string) => ipcRenderer.invoke('folder:create', name) as Promise<Folder>,
  patchFolder: (
    id: string,
    body: { name?: string; parent_id?: string | null }
  ) => ipcRenderer.invoke('folder:patch', id, body) as Promise<Folder>,
  deleteFolder: (id: string) => ipcRenderer.invoke('folder:delete', id) as Promise<{ ok: boolean }>,
  /** Rename local PDFs to a template.  `apply: false` only reports the plan. */
  renamePdfs: (template: string, apply: boolean) =>
    ipcRenderer.invoke('pdf:rename', template, apply) as Promise<{
      total: number
      renamed: number
      skipped: number
      sample: string[]
      error?: string
      /** True when the reader stopped the batch; files already moved stay. */
      stopped?: boolean
    }>,
  /** Stop the rename step that is running now, preview or apply. */
  cancelRenamePdfs: () =>
    ipcRenderer.invoke('pdf:renameCancel') as Promise<{
      ok: boolean
      phase?: 'check' | 'rename'
    }>,
  /** Check and rename passes report their own counts as they go. */
  onRenameProgress: (cb: (s: { phase: 'check' | 'rename'; done: number; total: number }) => void) => {
    const h = (_e: unknown, s: { phase: 'check' | 'rename'; done: number; total: number }) => cb(s)
    ipcRenderer.on('rename:progress', h)
    return () => ipcRenderer.removeListener('rename:progress', h)
  },

  ftStatus: () => ipcRenderer.invoke('ft:status') as Promise<FtStatus>,
  ftBuild: (rebuild?: boolean) => ipcRenderer.invoke('ft:build', rebuild) as Promise<FtStatus>,
  ftCancel: () => ipcRenderer.invoke('ft:cancel') as Promise<FtStatus>,
  ftClear: () => ipcRenderer.invoke('ft:clear') as Promise<FtStatus>,
  ftSearch: (q: string) => ipcRenderer.invoke('ft:search', q) as Promise<FtHit[]>,
  onFtProgress: (cb: (s: FtStatus) => void) => {
    const h = (_e: unknown, s: FtStatus) => cb(s)
    ipcRenderer.on('ft:progress', h)
    return () => ipcRenderer.removeListener('ft:progress', h)
  },

  buildRefsIndex: () =>
    ipcRenderer.invoke('refs:build') as Promise<
      { total: number; indexed: number; skipped: string[]; cancelled: boolean } | { error: string }
    >,
  cancelRefsIndex: () =>
    ipcRenderer.invoke('refs:cancel') as Promise<
      { indexed: number; total: number } | { error: string }
    >,
  searchRefs: (q: string) =>
    ipcRenderer.invoke('refs:search', q) as Promise<RefHit[] | { error: string }>,
  refsStatus: () =>
    ipcRenderer.invoke('refs:status') as Promise<
      { indexed: number; total: number } | { error: string }
    >,
  onRefsProgress: (cb: (p: { done: number; total: number }) => void) => {
    const h = (_e: unknown, p: { done: number; total: number }) => cb(p)
    ipcRenderer.on('refs:progress', h)
    return () => ipcRenderer.removeListener('refs:progress', h)
  },

  loadAnnotations: () => ipcRenderer.invoke('annotations:load') as Promise<Annotation[]>,
  onAnnotationsChanged: (cb: () => void) => {
    const h = () => cb()
    ipcRenderer.on('annotations:changed', h)
    return () => ipcRenderer.removeListener('annotations:changed', h)
  },
  pullAnnotations: (docId: string) =>
    ipcRenderer.invoke('annotations:pull', docId) as Promise<CloudAnnotation[]>,
  pushAnnotations: (
    docId: string,
    filehash: string,
    items: { page: number; x: number; y: number; w: number; h: number }[]
  ) => ipcRenderer.invoke('annotations:push', docId, filehash, items) as Promise<CloudAnnotation[]>,
  deleteRemoteAnnotation: (id: string) =>
    ipcRenderer.invoke('annotations:deleteRemote', id) as Promise<{ ok: boolean }>,
  fileHash: (docId: string) =>
    ipcRenderer.invoke('annotations:fileHash', docId) as Promise<string | null>,
  saveAnnotations: (list: Annotation[]) =>
    ipcRenderer.invoke('annotations:save', list) as Promise<{ ok: boolean }>,
  editAnnotations: (edit: AnnotationEdit) =>
    ipcRenderer.invoke('annotations:edit', edit) as Promise<AnnotationEditAnswer>,
  annotationRowsFor: (docId: string) =>
    ipcRenderer.invoke('annotations:rowsFor', docId) as Promise<Annotation[]>,
  syncAnnotations: (intent: AnnotationSyncIntent) =>
    ipcRenderer.invoke('annotations:sync', intent) as Promise<AnnotationSyncAnswer>,
  syncAnnotationsAtStart: () =>
    ipcRenderer.invoke('annotations:syncAtStart') as Promise<{
      docs: number
      pulled: number
      pushed: number
      skipped: string[]
      skippedTotal?: number
    }>,
  loadNotes: () => ipcRenderer.invoke('notes:load') as Promise<Record<string, string>>,
  setNote: (docId: string, text: string) =>
    ipcRenderer.invoke('notes:set', docId, text) as Promise<{ ok: boolean }>,
  loadReading: () => ipcRenderer.invoke('reading:load') as Promise<Record<string, number>>,
  setReading: (docId: string, page: number) =>
    ipcRenderer.invoke('reading:set', docId, page) as Promise<{ ok: boolean }>,
  createDoc: (body: Record<string, unknown>) =>
    ipcRenderer.invoke('doc:create', body) as Promise<Doc>,
  openRefFiles: (labels?: DialogFilterLabels) =>
    ipcRenderer.invoke('dialog:openFiles', labels) as Promise<PickedImportFiles>,
  lookupMeta: (docId: string) =>
    ipcRenderer.invoke('meta:lookup', docId) as Promise<MetaCandidate[]>,
  resolveIdentifier: (value: string) =>
    ipcRenderer.invoke('meta:resolve', value) as Promise<MetaCandidate[]>,
  loadCitationCounts: () =>
    ipcRenderer.invoke('citationCounts:load') as Promise<CitationCountsTable>,
  onCitationCountsChanged: (
    cb: (change: CitationCountsChanged) => void
  ) => {
    const h = (_e: unknown, change: CitationCountsChanged) => cb(change)
    ipcRenderer.on('citationCounts:changed', h)
    return () => ipcRenderer.removeListener('citationCounts:changed', h)
  },
  refreshCitationCounts: () =>
    ipcRenderer.invoke('citationCounts:refresh') as Promise<CitationRefreshResult>,
  stopCitationRefresh: () =>
    ipcRenderer.invoke('citationCounts:refreshStop') as Promise<{ ok: boolean }>,
  onCitationCountsRefreshProgress: (cb: (progress: CitationRefreshProgress) => void) => {
    const h = (_e: unknown, progress: CitationRefreshProgress) => cb(progress)
    ipcRenderer.on('citationCounts:progress', h)
    return () => ipcRenderer.removeListener('citationCounts:progress', h)
  },
  importPdf: (
    name: string,
    bytes: ArrayBuffer,
    ids: { doi?: string; arxiv?: string }
  ) => ipcRenderer.invoke('doc:importPdf', name, bytes, ids) as Promise<Doc>,
  reattachPdfs: () => ipcRenderer.invoke('pdf:reattach') as Promise<ReattachAnswerRow[] | { error: string }>,
  downloadPdf: (docId: string) =>
    ipcRenderer.invoke('pdf:download', docId) as Promise<{
      ok: boolean
      path?: string
      size?: number
      error?: string
    }>,

  /** `quiet` suppresses the answers nobody asked for: a check the app makes
   *  on its own at startup says nothing unless there is something to say. */
  checkUpdate: (quiet?: boolean) =>
    ipcRenderer.invoke('updater:check', quiet) as Promise<{
      version?: string | null
      available?: boolean
      unsupported?: boolean
      error?: string
    }>,
  downloadUpdate: () =>
    ipcRenderer.invoke('updater:download') as Promise<{
      ok?: boolean
      noUpdate?: boolean
      error?: string
    }>,
  installUpdate: () => ipcRenderer.invoke('updater:install') as Promise<{ ok: boolean }>,
  /** 稍后：把答案交给主进程，新窗口回放已暂存的安装包时不会再问一次。 */
  deferUpdate: () => ipcRenderer.invoke('updater:defer') as Promise<{ ok: boolean }>,
  onUpdateState: (cb: (s: UpdateState) => void) => {
    const h = (_e: unknown, s: UpdateState) => cb(s)
    ipcRenderer.on('updater:state', h)
    // A download can finish before this window opens (or while macOS has no window).
    ipcRenderer.send('updater:subscribed')
    return () => ipcRenderer.removeListener('updater:state', h)
  },
  getSystemTheme: () => ipcRenderer.invoke('theme:system') as Promise<SystemTheme>,
  onSystemTheme: (cb: (s: SystemTheme) => void) => {
    const h = (_e: unknown, s: SystemTheme) => cb(s)
    ipcRenderer.on('theme:system', h)
    return () => ipcRenderer.removeListener('theme:system', h)
  },
  windowMinimize: () => ipcRenderer.invoke('window:minimize') as Promise<boolean>,
  windowToggleMaximize: () =>
    ipcRenderer.invoke('window:toggleMaximize') as Promise<boolean>,
  windowClose: () => ipcRenderer.invoke('window:close') as Promise<boolean>,
  windowMaximized: () => ipcRenderer.invoke('window:maximized') as Promise<boolean>,
  onWindowMaximized: (cb: (maximized: boolean) => void) => {
    const h = (_e: unknown, maximized: boolean) => cb(maximized)
    ipcRenderer.on('window:maximized', h)
    return () => ipcRenderer.removeListener('window:maximized', h)
  },

  /** PDFs are served over the custom mendeley:// scheme registered in main */
  pdfUrl: (absPath: string) =>
    'mendeley://pdf/' + encodeURIComponent(absPath),
  openExternal: (url: string) =>
    ipcRenderer.invoke('shell:openExternal', url) as Promise<{ ok: boolean; error?: string }>,
  revealPdf: (p: string) =>
    ipcRenderer.invoke('pdf:reveal', p) as Promise<{ ok: boolean; error?: string }>,
  openPdfExternally: (p: string) =>
    ipcRenderer.invoke('pdf:openExternal', p) as Promise<{ ok: boolean; error?: string }>
}

/**
 * The custom title strip is only drawn where the native frame was actually
 * hidden.  On other platforms a second strip would sit underneath a real
 * title bar, so the CSS keeps it hidden unless this class is present.
 * A DOM class rather than a new Api method: this is a static fact about the
 * platform, not a capability the renderer should be able to call.
 */
if (process.platform === 'win32') {
  // tsconfig.node.json has no DOM library, so the preload's document is named
  // structurally rather than pulled in as a global type.  DOMContentLoaded is
  // the first point at which documentElement is guaranteed to exist.
  const dom = globalThis as unknown as {
    document?: {
      readyState?: string
      documentElement?: { classList?: { add(name: string): void } }
      addEventListener?: (
        type: string,
        fn: () => void,
        options?: { once: boolean }
      ) => void
    }
  }
  const mark = () => dom.document?.documentElement?.classList?.add('custom-title-bar')
  const d = dom.document
  if (d?.readyState === 'loading') d.addEventListener?.('DOMContentLoaded', mark, { once: true })
  else mark()
}

contextBridge.exposeInMainWorld('api', api)

/** The same interface, so anything importing the preload gets the contract
 *  rather than a second, independently drifting type. */
export type { Api }
