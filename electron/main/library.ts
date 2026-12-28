import fsp from 'node:fs/promises'
import { Mendeley, findToken, retireClientGenerations, type Token } from './mendeley'
import { attachPdfsAsync } from './pdfindex'
import { pullPdfTail } from './pdfTail'
import { configFallback, loadConfig, readLibraryForUpdateAsync, saveConfig, saveLibraryFromSync } from './store'
import { restoreConfigAnswer } from '../../shared/configRead'
import { status } from './window'
import { protectLocalAdditions, reconcileSyncWrite } from '../../shared/libraryReconcile'
import {
  keepKnownFolderMemberships,
  keepLocalPdfPathsAsync,
  mergeChangedIntoCache
} from '../../shared/librarySync'
import { createSyncQueue } from '../../shared/syncQueue'

/**
 * The API client, made once.
 *
 * Kept in a module rather than in the entry point because every handler that
 * writes to the cloud needs it and a client per call would re-read the token
 * file on each one — including the ones that run before the reader has signed
 * in at all.
 */
let client: Mendeley | null = null

export function ensureClient(): Mendeley {
  if (client) return client
  const found = findToken()
  if (!found) throw new Error('NO_TOKEN')
  client = new Mendeley(found.path, found.tok)
  return client
}

/** Allow for timestamp granularity and small clock differences around the
 * start of the previous successful pull. */
const SYNC_OVERLAP_MS = 60_000

/**
 * Two pulls at once used to read the same watermark, then whichever finished
 * last overwrote the other's library and pushed `syncedAt` forward. A paper
 * the other request had just brought down could be lost for good. Serialise
 * them: every caller still gets its own answer, but only one pull writes the
 * cache at a time, and a later pull sees the earlier one's result.
 */
export const sync = createSyncQueue(pull)

/**
 * The watermark a completed pull may write.
 *
 * It stays at `pullStartedAt` on purpose: pages can take minutes, and a change
 * to an already-read page must fall inside the next pull's window. But the
 * machine clock is not trustworthy. A forward jump (or a jump followed by a
 * correction while the pull was running) would otherwise stamp the cache with
 * a time in the future, and `modified_since` would then filter out every real
 * change until the clock caught up — an incremental sync that silently never
 * sees anything again.
 *
 * So the stamp is clamped: never before the watermark already on disk, never
 * after the time at the moment of writing, and otherwise the start of the
 * pull. A watermark that somehow already sits in the future is brought back
 * to now rather than kept: the upper bound is what restores the sync window.
 */
function syncWatermark(pullStartedAt: string, previous: string | undefined, now: number): string {
  const started = Date.parse(pullStartedAt)
  const prev = previous === undefined ? NaN : Date.parse(previous)
  const floor = Number.isFinite(prev) ? Math.min(prev, now) : 0
  const ms = Math.min(Math.max(Number.isFinite(started) ? started : now, floor), now)
  return new Date(ms).toISOString()
}

async function pull(full: boolean) {
  // Pages can take minutes to arrive. A change to an already-read page must
  // fall inside the next pull's window, however long this pull takes.
  const pullStartedAt = new Date().toISOString()
  const c = ensureClient()
  const cfg = loadConfig()
  // `library:load` already uses the async door, so a first-run or a hand edit
  // that invalidated the stamp leaves this pull as the only reader that would
  // still parse the twelve-megabyte snapshot synchronously before the three
  // cloud GETs are even started. The libuv door shares the in-flight read and
  // keeps the same "missing is a first run, unreadable is an error" answer.
  const prev = await readLibraryForUpdateAsync()

  // Incremental needs both a cache to merge into and a watermark.  The cache
  // timestamp is already a "before the request" stamp, which is exactly what
  // a since filter wants.
  const since =
    !full && prev?.syncedAt && Date.parse(prev.syncedAt) > 0
      ? new Date(Date.parse(prev.syncedAt) - SYNC_OVERLAP_MS).toISOString()
      : undefined

  // Folders, trash and documents are three independent paged GETs. Awaiting
  // them one after another paid the latency of the first two on every pull,
  // including the quiet one at start-up; the pull is already serialized by
  // the sync queue, so there is no ordering reason to keep them serial here.
  // The status pushes stay in the old order; the document progress callback
  // is the only one that runs while the three are in flight.
  status({ phase: 'folders', done: 0, total: 0, message: '拉取文件夹' })
  const foldersAnswer = c.allFolders()

  // `/deleted_documents` is a 404, so GET /trash is the only deletion
  // channel the API has. Ask on every pull, not just a full one: a document
  // an earlier race wrote back must disappear on the very next incremental
  // sync, not wait for somebody to press the full button.
  status({ phase: 'documents', done: 0, total: 0, message: '核对回收站' })
  const trashAnswer = c.listTrash()

  const label = since ? '拉取改动' : '拉取文献'
  status({ phase: 'documents', done: 0, total: 0, message: label })
  const documentsAnswer = c.allDocuments(
    (n) => status({ phase: 'documents', done: n, total: 0, message: label }),
    since
  )
  const [folders, trash, changed] = await Promise.all([
    foldersAnswer,
    trashAnswer,
    documentsAnswer
  ])
  const trashedIds = new Set(trash.map((d) => d.id))

  // Restore omitted memberships on incoming rows before making working copies.
  // A full pull takes the cloud's folder membership as authoritative.
  if (since && prev) keepKnownFolderMemberships(prev.docs, changed)
  const merged = mergeChangedIntoCache(prev?.docs ?? [], changed, !!since)
  // Incremental merges reuse unchanged cached rows. File matching below writes
  // top-level fields; never mutate the baseline used by the final reconcile.
  const docs = since && changed.length ? merged.map((row) => ({ ...row })) : merged

  // Nothing changed and we already have a library: skip the two expensive
  // steps, which is most of what an incremental sync is for.
  let pdf = { matched: 0, total: docs.length }
  if (!since || changed.length) {
    status({ phase: 'files', done: 0, total: 0, message: '核对 PDF 挂载' })
    status({ phase: 'pdf', done: 0, total: 0, message: '匹配本地 PDF' })
    pdf = await pullPdfTail(
      docs,
      () => c.fileDocumentIds(),
      (rows) => attachPdfsAsync(rows, cfg.pdfDir),
      (d) => d.id,
      (d, attached) => {
        d.file_attached = attached
      }
    )
  }

  // Even a full pull cannot tell us where a PDF was stored on this machine.
  // Both the folder listing above and the per-path stats below used to be
  // synchronous, so a pull that was almost entirely network latency still
  // stalled the main process for a disk's worth of syscalls at the end.
  if (prev) {
    await keepLocalPdfPathsAsync(prev.docs, docs, async (p) => {
      try {
        await fsp.access(p)
        return true
      } catch {
        return false
      }
    })
  }

  // Read again rather than carrying the `cfg` from the top of the function:
  // a sync runs for seconds, and everything the reader changed while it ran —
  // a column pressed, a pane dragged, a sort chosen — would be written back
  // to the value it had when the sync started.  The watermark is the only
  // thing this function has to add.
  //
  // Persist config *before* the library: a corrupt config makes saveConfig
  // throw, and that must abort the pull before library.json is overwritten,
  // otherwise a partially committed pull leaves no `done` status behind.
  // `config:set` merges onto restoreConfigAnswer because the tolerant read
  // would persist a hand-edited key again. This watermark is a fifth writer
  // of the same file and runs on every pull, so it reads the same cleaned
  // answer rather than re-persisting an unknown key or an over-long path.
  saveConfig({ ...restoreConfigAnswer(loadConfig(), configFallback()), lastSync: new Date().toISOString() })
  // A pull runs for seconds or minutes, and everything it writes comes from
  // the snapshot taken at the top. The three-way reconcile now runs at the
  // head of the same write queue as every local edit, against that head's
  // fresh snapshot: a paper trashed while this was in flight must not be
  // resurrected, a paper imported locally must not be dropped, and an edit
  // made in the last disk-IO window before the write must not be overwritten.
  // The 12 MB write is queued, so `done` is only sent once the file really
  // holds the answer returned here.
  const written = await saveLibraryFromSync((current) => {
    // `trashedIds` was read before the network calls. A paper restored (or
    // created) locally meanwhile is in `current` but not in `started`, so the
    // stale trash answer must not filter it out as a local addition. The same
    // protected set goes back to the renderer, which runs the same rule over
    // its in-memory copy.
    const reconcileTrash = protectLocalAdditions(
      trashedIds,
      prev?.docs ?? [],
      current.docs
    )
    const finalDocs = reconcileSyncWrite({
      started: prev?.docs ?? [],
      proposed: docs,
      current: current.docs,
      trashedIds: reconcileTrash
    })
    // Folders are a cloud-wide answer fetched at the top, but the same pull
    // ran for seconds while the reader may have created, renamed or deleted a
    // folder locally. Running them through the same three-way reconcile keeps
    // those in-flight local edits instead of overwriting the table with the
    // snapshot taken before the network calls. Folders have no trash channel,
    // so the deleted-id set is empty; a full-pull cloud deletion is still
    // respected because a row that was in `started` but is gone from
    // `proposed` is not a local addition.
    const finalFolders = reconcileSyncWrite({
      started: prev?.folders ?? [],
      proposed: folders,
      current: current.folders,
      trashedIds: new Set<string>()
    })
    // `current.syncedAt` is the stamp of the file about to be overwritten; it
    // is the one a "never go backwards" rule must protect (a local edit
    // during the pull keeps the old stamp, but a queued pull may have
    // advanced it).
    return {
      docs: finalDocs,
      folders: finalFolders,
      trashedIds: [...reconcileTrash],
      syncedAt: syncWatermark(pullStartedAt, current.syncedAt, Date.now())
    }
  })
  const { docs: finalDocs, folders: finalFolders, trashedIds: reconcileTrash } = written
  status({
    phase: 'done',
    done: finalDocs.length,
    total: finalDocs.length,
    // The sentence stays for the main-process smoke run and the log. The
    // renderer does not display it: `summary` is what lets the same answer
    // be written in the interface language.
    message: since
      ? `增量同步：改动 ${changed.length} 条，回收站对账 ${reconcileTrash.length} 条，共 ${finalDocs.length} 条文献`
      : `同步完成：${finalDocs.length} 条文献，${finalFolders.length} 个文件夹，本地 PDF 匹配 ${pdf.matched}/${pdf.total}，回收站对账 ${reconcileTrash.length} 条`,
    summary: {
      kind: since ? 'incremental' : 'full',
      changed: changed.length,
      docs: finalDocs.length,
      folders: finalFolders.length,
      pdfMatched: pdf.matched,
      pdfTotal: pdf.total,
      trash: reconcileTrash.length
    }
  })
  // The renderer runs the same three-way rule over its in-memory copy, and
  // used to have no deletion channel at all. Hand it the very set the main
  // reconcile used, so a row the cloud trash removed cannot be appended
  // again as a "local addition" on the other side of the IPC boundary.
  return { docs: finalDocs, folders: finalFolders, trashedIds: reconcileTrash }
}

/**
 * Replace the client with one built from a token that was just imported.
 *
 * The old one is still holding the token it was built with, and a client
 * rebuilt lazily would go on answering with it until something happened to
 * call `ensureClient` again — which, on a machine that has just been given its
 * first token, is nothing.
 */
export function resetClient(tokenPath: string, tok: Token) {
  // Retire first: a refresh on the old client may still be in flight, and a
  // stale `save()` must not overwrite the token file the import just wrote.
  retireClientGenerations()
  client = new Mendeley(tokenPath, tok)
}
