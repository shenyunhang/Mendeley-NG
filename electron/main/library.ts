import fsp from 'node:fs/promises'
import type { Doc, Library } from '../../shared/types'
import { restoreConfigAnswer } from '../../shared/configRead'
import { protectLocalAdditions, reconcileSyncWrite } from '../../shared/libraryReconcile'
import { keepKnownFolderMemberships, keepLocalPdfPathsAsync, mergeChangedIntoCache } from '../../shared/librarySync'
import { createSyncQueue } from '../../shared/syncQueue'
import { Mendeley, findToken, retireClientGenerations, type Token } from './mendeley'
import { attachPdfsAsync } from './pdfindex'
import { pullPdfTail } from './pdfTail'
import { configFallback, loadConfig, readLibraryForUpdateAsync, saveConfig, saveLibraryFromSync } from './store'
import { status } from './window'

let client: Mendeley | null = null

export function ensureClient(): Mendeley {
  if (client) return client
  const found = findToken()
  if (!found) throw new Error('NO_TOKEN')
  client = new Mendeley(found.path, found.tok)
  return client
}

export function resetClient(tokenPath: string, tok: Token) {
  // 先让旧客户端的在途刷新失去写回资格。
  retireClientGenerations()
  client = new Mendeley(tokenPath, tok)
}

const SYNC_OVERLAP_MS = 60_000

function pullWindow(full: boolean, pullStartedAt: number, prev: Library | null) {
  const previousMs = prev?.syncedAt ? Date.parse(prev.syncedAt) : NaN
  const futureWatermark = previousMs > pullStartedAt
  const since = !full && previousMs > 0 && !futureWatermark
    ? new Date(previousMs - SYNC_OVERLAP_MS).toISOString()
    : undefined
  return { since, futureWatermark }
}

// 以开始时间覆盖分页期间的改动；保留排队期间推进的水位，但不写入未来时间。
function syncWatermark(started: number, previous: string | undefined, now: number): string {
  const prev = previous === undefined ? NaN : Date.parse(previous)
  const floor = Number.isFinite(prev) ? prev : 0
  return new Date(Math.min(Math.max(started, floor), now)).toISOString()
}

async function fetchChanges(c: Mendeley, since: string | undefined) {
  status({ phase: 'folders', done: 0, total: 0, message: '拉取文件夹' })
  const foldersAnswer = c.allFolders()
  status({ phase: 'documents', done: 0, total: 0, message: '核对回收站' })
  const trashAnswer = c.listTrash()
  const message = since ? '拉取改动' : '拉取文献'
  const progress = (done: number) => status({ phase: 'documents', done, total: 0, message })
  progress(0)
  const documentsAnswer = c.allDocuments(progress, since)
  const [folders, trash, changed] = await Promise.all([foldersAnswer, trashAnswer, documentsAnswer])
  return { folders, trashedIds: new Set(trash.map((d) => d.id)), changed }
}

async function prepareDocuments(
  c: Mendeley,
  cfg: { pdfDir: string },
  prev: Library | null,
  changed: Doc[],
  incremental: boolean
) {
  const merged = mergeChangedIntoCache(prev?.docs ?? [], changed, incremental)
  if (incremental && !changed.length) return { docs: merged, pdf: { matched: 0, total: merged.length } }

  // 文件匹配和成员补齐只改候选行，不能改动三方对账基线或客户端原始答复。
  const docs = merged.map((row) => ({ ...row }))
  if (incremental && prev) keepKnownFolderMemberships(prev.docs, docs)
  status({ phase: 'files', done: 0, total: 0, message: '核对 PDF 挂载' })
  status({ phase: 'pdf', done: 0, total: 0, message: '匹配本地 PDF' })
  const pdf = await pullPdfTail(
    docs,
    () => c.fileDocumentIds(),
    (rows) => attachPdfsAsync(rows, cfg.pdfDir),
    (d) => d.id,
    (d, attached) => { d.file_attached = attached }
  )
  if (prev) {
    // 路径检查池将不可访问的文件视为缺失。
    await keepLocalPdfPathsAsync(prev.docs, docs, async (p) => {
      await fsp.access(p)
      return true
    })
  }
  return { docs, pdf }
}

type Rows = Pick<Library, 'docs' | 'folders'>

// 仅在库写队列头调用。回收站只作用于文献，且不能删除拉取期间本地恢复的行。
function reconcilePull(started: Rows, proposed: Rows, current: Library, trash: Set<string>) {
  const trashedIds = protectLocalAdditions(trash, started.docs, current.docs)
  const finalDocs = reconcileSyncWrite({
    started: started.docs, proposed: proposed.docs, current: current.docs, trashedIds
  })
  const finalFolders = reconcileSyncWrite({
    started: started.folders, proposed: proposed.folders, current: current.folders, trashedIds: new Set<string>()
  })
  return { docs: finalDocs, folders: finalFolders, trashedIds: [...trashedIds] }
}

async function pull(full: boolean) {
  const pullStartedAt = Date.now()
  const c = ensureClient()
  const cfg = loadConfig()
  const prev = await readLibraryForUpdateAsync()
  const { since, futureWatermark } = pullWindow(full, pullStartedAt, prev)
  const { folders, trashedIds, changed } = await fetchChanges(c, since)
  const { docs, pdf } = await prepareDocuments(c, cfg, prev, changed, !!since)

  // 用最新设置补写同步时间。配置损坏时必须先失败，不能先覆盖文献库。
  saveConfig({ ...restoreConfigAnswer(loadConfig(), configFallback()), lastSync: new Date().toISOString() })
  const written = await saveLibraryFromSync((current) => {
    const floor = futureWatermark && current.syncedAt === prev?.syncedAt ? undefined : current.syncedAt
    return {
      ...reconcilePull(prev ?? { docs: [], folders: [] }, { docs, folders }, current, trashedIds),
      syncedAt: syncWatermark(pullStartedAt, floor, Date.now())
    }
  })

  const { docs: finalDocs, folders: finalFolders, trashedIds: reconcileTrash } = written
  const count = finalDocs.length
  const trash = reconcileTrash.length
  status({
    phase: 'done', done: count, total: count,
    message: since
      ? `增量同步：改动 ${changed.length} 条，回收站对账 ${trash} 条，共 ${count} 条文献`
      : `同步完成：${count} 条文献，${finalFolders.length} 个文件夹，本地 PDF 匹配 ${pdf.matched}/${pdf.total}，回收站对账 ${trash} 条`,
    summary: {
      kind: since ? 'incremental' : 'full', changed: changed.length, docs: count,
      folders: finalFolders.length, pdfMatched: pdf.matched, pdfTotal: pdf.total, trash
    }
  })
  return { docs: finalDocs, folders: finalFolders, trashedIds: reconcileTrash }
}

export const sync = createSyncQueue(pull)
