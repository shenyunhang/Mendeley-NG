import { contextBridge, ipcRenderer as renderer } from 'electron'
import type { Api } from '../../src/global'
import type { CitationCountsChanged } from '../../shared/types'
import type { PickedImportFiles } from '../../shared/importFileRules'
import type { ReattachAnswerRow } from '../../shared/reattachAnswerPlan'

// 由 Api 提供参数和返回值上下文；发布校验需要直接看到每个通道字面量。
const ipcRenderer: Pick<typeof renderer, 'on' | 'removeListener' | 'send'> & {
  invoke<T>(channel: string, ...args: unknown[]): Promise<T>
} = renderer

// 只透传载荷。退订也不能把 removeListener 返回的 Electron 对象交给页面。
function subscribe<T>(
  cb: (value: T) => void,
  bind: (handler: (event: unknown, value: T) => void) => () => unknown
) {
  const off = bind((_event, value) => cb(value))
  return () => { off() }
}

const api: Api = {
  loadLibrary: () => ipcRenderer.invoke('library:load'),
  sync: (full = true) => ipcRenderer.invoke('library:sync', full),
  hasToken: () => ipcRenderer.invoke('library:hasToken'),
  appVersion: () => ipcRenderer.invoke('app:version'),
  getConfig: () => ipcRenderer.invoke('config:get'),
  setConfig: (c) => ipcRenderer.invoke('config:set', c),
  copyText: (t) => ipcRenderer.invoke('clipboard:write', t),
  readClipboard: () => ipcRenderer.invoke('clipboard:read'),
  pickPdfDir: () => ipcRenderer.invoke('dialog:pickPdfDir'),
  importToken: () => ipcRenderer.invoke('dialog:importToken'),
  authorize: (clientId, clientSecret) => ipcRenderer.invoke('auth:authorize', clientId, clientSecret),
  saveText: (name, text, kind, ext, title) => ipcRenderer.invoke('dialog:saveText', name, text, kind, ext, title),
  pickDir: (title) => ipcRenderer.invoke('dialog:pickDir', title),
  openRefFiles: (labels) => ipcRenderer.invoke('dialog:openFiles', labels) as Promise<PickedImportFiles>,
  pdfPlan: (files) => ipcRenderer.invoke('export:pdfPlan', files) as Promise<{
    copies: { from: string; to: string }[]
    bytes: number
    overflow: number
  }>,
  leaveLibrary: (dir, files, copies) => ipcRenderer.invoke('export:leave', dir, files, copies) as Promise<{
    dir?: string
    files?: string[]
    copied?: number
    failed?: { from: string; error: string }[]
    failedTotal?: number
    bytes?: number
    error?: string
    cancelled?: boolean
  }>,
  cancelLeaveLibrary: () => ipcRenderer.invoke('export:leaveCancel'),

  createDoc: (body) => ipcRenderer.invoke('doc:create', body),
  patchDoc: (id, body) => ipcRenderer.invoke('doc:patch', id, body),
  trashDoc: (id) => ipcRenderer.invoke('doc:trash', id),
  listTrash: () => ipcRenderer.invoke('trash:list'),
  restoreDoc: (id) => ipcRenderer.invoke('trash:restore', id),
  purgeDoc: (id) => ipcRenderer.invoke('trash:purge', id),
  addToFolder: (folderId, docId) => ipcRenderer.invoke('folder:add', folderId, docId),
  removeFromFolder: (folderId, docId) => ipcRenderer.invoke('folder:remove', folderId, docId),
  createFolder: (name) => ipcRenderer.invoke('folder:create', name),
  patchFolder: (id, body) => ipcRenderer.invoke('folder:patch', id, body),
  deleteFolder: (id) => ipcRenderer.invoke('folder:delete', id),
  lookupMeta: (docId) => ipcRenderer.invoke('meta:lookup', docId),
  resolveIdentifier: (value) => ipcRenderer.invoke('meta:resolve', value),
  loadCitationCounts: () => ipcRenderer.invoke('citationCounts:load'),
  refreshCitationCounts: (reason) => ipcRenderer.invoke('citationCounts:refresh', reason),
  stopCitationRefresh: () => ipcRenderer.invoke('citationCounts:refreshStop'),

  importPdf: (name, bytes, ids) => ipcRenderer.invoke('doc:importPdf', name, bytes, ids),
  reattachPdfs: () => ipcRenderer.invoke('pdf:reattach') as Promise<ReattachAnswerRow[] | { error: string }>,
  downloadPdf: (docId) => ipcRenderer.invoke('pdf:download', docId),
  renamePdfs: (template, apply) => ipcRenderer.invoke('pdf:rename', template, apply) as Promise<{
    total: number
    renamed: number
    skipped: number
    sample: string[]
    error?: string
    stopped?: boolean
  }>,
  cancelRenamePdfs: () => ipcRenderer.invoke('pdf:renameCancel'),
  pdfUrl: (absPath) => 'mendeley://pdf/' + encodeURIComponent(absPath),
  openExternal: (url) => ipcRenderer.invoke('shell:openExternal', url),
  revealPdf: (p) => ipcRenderer.invoke('pdf:reveal', p),
  openPdfExternally: (p) => ipcRenderer.invoke('pdf:openExternal', p),

  ftStatus: () => ipcRenderer.invoke('ft:status'),
  ftBuild: (rebuild) => ipcRenderer.invoke('ft:build', rebuild),
  ftCancel: () => ipcRenderer.invoke('ft:cancel'),
  ftClear: () => ipcRenderer.invoke('ft:clear'),
  ftSearch: (q) => ipcRenderer.invoke('ft:search', q),
  buildRefsIndex: () => ipcRenderer.invoke('refs:build'),
  cancelRefsIndex: () => ipcRenderer.invoke('refs:cancel'),
  searchRefs: (q) => ipcRenderer.invoke('refs:search', q),
  refsStatus: () => ipcRenderer.invoke('refs:status'),

  loadAnnotations: () => ipcRenderer.invoke('annotations:load'),
  pullAnnotations: (docId) => ipcRenderer.invoke('annotations:pull', docId),
  pushAnnotations: (docId, filehash, items) => ipcRenderer.invoke('annotations:push', docId, filehash, items),
  deleteRemoteAnnotation: (id) => ipcRenderer.invoke('annotations:deleteRemote', id),
  fileHash: (docId) => ipcRenderer.invoke('annotations:fileHash', docId),
  saveAnnotations: (list) => ipcRenderer.invoke('annotations:save', list),
  editAnnotations: (edit) => ipcRenderer.invoke('annotations:edit', edit),
  annotationRowsFor: (docId) => ipcRenderer.invoke('annotations:rowsFor', docId),
  syncAnnotations: (intent) => ipcRenderer.invoke('annotations:sync', intent),
  syncAnnotationsAtStart: () => ipcRenderer.invoke('annotations:syncAtStart') as Promise<{
    docs: number
    pulled: number
    pushed: number
    skipped: string[]
    skippedTotal?: number
  }>,
  loadNotes: () => ipcRenderer.invoke('notes:load'),
  setNote: (docId, text) => ipcRenderer.invoke('notes:set', docId, text),
  loadReading: () => ipcRenderer.invoke('reading:load'),
  setReading: (docId, page) => ipcRenderer.invoke('reading:set', docId, page),

  checkUpdate: (quiet) => ipcRenderer.invoke('updater:check', quiet),
  downloadUpdate: () => ipcRenderer.invoke('updater:download'),
  installUpdate: () => ipcRenderer.invoke('updater:install'),
  deferUpdate: () => ipcRenderer.invoke('updater:defer'),
  getSystemTheme: () => ipcRenderer.invoke('theme:system'),
  windowMinimize: () => ipcRenderer.invoke('window:minimize'),
  windowToggleMaximize: () => ipcRenderer.invoke('window:toggleMaximize'),
  windowClose: () => ipcRenderer.invoke('window:close'),
  windowMaximized: () => ipcRenderer.invoke('window:maximized'),

  onSyncStatus: (cb) => subscribe(cb, (h) => {
    ipcRenderer.on('sync:status', h)
    return () => ipcRenderer.removeListener('sync:status', h)
  }),
  onLeaveProgress: (cb) => subscribe(cb, (h) => {
    ipcRenderer.on('leave:progress', h)
    return () => ipcRenderer.removeListener('leave:progress', h)
  }),
  onRenameProgress: (cb) => subscribe(cb, (h) => {
    ipcRenderer.on('rename:progress', h)
    return () => ipcRenderer.removeListener('rename:progress', h)
  }),
  onFtProgress: (cb) => subscribe(cb, (h) => {
    ipcRenderer.on('ft:progress', h)
    return () => ipcRenderer.removeListener('ft:progress', h)
  }),
  onRefsProgress: (cb) => subscribe(cb, (h) => {
    ipcRenderer.on('refs:progress', h)
    return () => ipcRenderer.removeListener('refs:progress', h)
  }),
  onAnnotationsChanged: (cb) => subscribe(() => cb(), (h) => {
    ipcRenderer.on('annotations:changed', h)
    return () => ipcRenderer.removeListener('annotations:changed', h)
  }),
  onCitationCountsChanged: (cb: (change: CitationCountsChanged) => void) => subscribe(cb, (h) => {
    ipcRenderer.on('citationCounts:changed', h)
    return () => ipcRenderer.removeListener('citationCounts:changed', h)
  }),
  onCitationCountsRefreshProgress: (cb) => subscribe(cb, (h) => {
    ipcRenderer.on('citationCounts:progress', h)
    return () => ipcRenderer.removeListener('citationCounts:progress', h)
  }),
  onUpdateState: (cb) => subscribe(cb, (h) => {
    ipcRenderer.on('updater:state', h)
    // 必须先监听再请求回放，下载可能早于窗口创建完成。
    ipcRenderer.send('updater:subscribed')
    return () => ipcRenderer.removeListener('updater:state', h)
  }),
  onSystemTheme: (cb) => subscribe(cb, (h) => {
    ipcRenderer.on('theme:system', h)
    return () => ipcRenderer.removeListener('theme:system', h)
  }),
  onWindowMaximized: (cb) => subscribe(cb, (h) => {
    ipcRenderer.on('window:maximized', h)
    return () => ipcRenderer.removeListener('window:maximized', h)
  })
}

if (process.platform === 'win32') {
  // Node 工程不引入 DOM 类型；只有隐藏原生边框的平台需要此标记。
  const dom = globalThis as unknown as {
    document?: {
      readyState?: string
      documentElement?: { classList?: { add(name: string): void } }
      addEventListener?: (type: string, fn: () => void, options: { once: boolean }) => void
    }
  }
  const mark = () => dom.document?.documentElement?.classList?.add('custom-title-bar')
  const d = dom.document
  if (d?.readyState === 'loading') d.addEventListener?.('DOMContentLoaded', mark, { once: true })
  else mark()
}

contextBridge.exposeInMainWorld('api', api)
export type { Api }
