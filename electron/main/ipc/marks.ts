import { ipcMain } from 'electron'
import { ensureClient } from '../library'
import {
  annotationRowsByDoc,
  annotationStartSnapshot,
  findAnnotation,
  readAnnotationRowsAsync,
  readAnnotationRowsByDocAsync,
  loadNotesAsync,
  loadReadingAsync,
  queueAnnotationsTransform,
  saveAnnotationsAsync,
  setNoteAsync,
  setReadingAsync
} from '../store'
import type { Annotation, CloudAnnotation, PdfPos } from '../../../shared/types'
import {
  assertCloudInput,
  isAnnotationTableAllowed,
  isCloudIdAllowed,
  isDocIdAllowed,
  isFileHashAllowed,
  isNoteInputAllowed,
  isValidHighlightBatch,
  MAX_PUSH_HIGHLIGHTS
} from '../../../shared/ipcInputCaps'
import {
  annotationEditRemoved,
  applyAnnotationEdit,
  isAnnotationEditAllowed,
  scopedAnnotationRows,
  type AnnotationEdit
} from '../../../shared/annotationEdit'
import {
  isAnnotationSyncIntentAllowed,
  type AnnotationSyncIntent
} from '../../../shared/annotationSyncIntent'
import { syncScopedRows } from '../../../src/lib/annotationSyncRows'
import {
  applyMergedAnnotations,
  markPushedMany,
  mergeCloudAnnotations
} from '../../../src/lib/annotationMerge'
import { parallelInOrder } from '../../../src/lib/parallelInOrder'
import {
  createStartupMarksBudget,
  STARTUP_MARKS_DEADLINE_SUBJECT,
  STARTUP_MARKS_TABLE_SUBJECT
} from '../../../shared/startupMarksBudget'
import { settledWork, takeSettled } from '../../../shared/settledWork'
import { ipcErrorText } from '../../../shared/errorAnswer'
import { boundedSkipSampleName } from '../../../shared/skipSample'
import { CLOUD_INPUT_REFUSED, isCloudAnswerAllowed } from '../../../shared/ipcInputCaps'
import { annotationBoxesAllowed } from '../../../shared/ipcInputCaps'

/** A page can carry dozens of new highlights. Three in flight matches the
 *  start-up annotation pool: enough to stop the serial wait, small enough
 *  that one reader cannot flood the annotation endpoint. */
const PUSH_CONCURRENCY = 3

/** Same diagnostic sample as the full-text and references indexers. */
export const MAX_MARKS_SKIPPED = 30

interface HighlightToPush {
  page: number
  x: number
  y: number
  w: number
  h: number
}

export function registerMarksIpc() {
  registerLocalMarksIpc()
  ipcMain.handle('annotations:pull', async (_e, docId: string) => {
    assertCloudInput(isCloudIdAllowed(docId))
    const c = ensureClient()
    return c.listAnnotations(docId)
  })

  ipcMain.handle('annotations:fileHash', async (_e, docId: string) => {
    assertCloudInput(isCloudIdAllowed(docId))
    const c = ensureClient()
    return c.fileHash(docId)
  })

  ipcMain.handle(
    'annotations:push',
    async (_e, docId: string, filehash: string, items: HighlightToPush[]) => {
      // The caller pairs every returned cloud id by index with its local
      // highlight, so truncating an oversized batch would silently attach
      // ids to the wrong ones. Refuse it whole; the caller already treats a
      // rejected push as "still local-only, try again next time".
      if (!isValidHighlightBatch(items)) {
        throw new Error('高亮批次超出上限，云端未做任何改动。')
      }
      // The two strings are copied into every one of the batch's request
      // bodies. Bound them before the first lane opens.
      assertCloudInput(isCloudIdAllowed(docId) && isFileHashAllowed(filehash))
      const c = ensureClient()
      // Results must stay in the order of `items`: the caller pairs each
      // returned cloud id with the local highlight that produced it.
      return parallelInOrder<HighlightToPush, CloudAnnotation>(
        items,
        PUSH_CONCURRENCY,
        async (it) => {
          const answer = await c.createAnnotation({
            document_id: docId,
            filehash,
            type: 'highlight',
            positions: [
              {
                top_left: { x: it.x, y: it.y },
                bottom_right: { x: it.x + it.w, y: it.y + it.h },
                page: it.page
              }
            ]
          })
          // The renderer pairs each answer by index and writes its id into
          // annotations.json as a remoteId. The start-up push already uses
          // the same two doors for this POST's answer; this was the last
          // cloud POST answer handed back across IPC unchecked, so a long
          // or oddly shaped id could be persisted here and then refused by
          // annotations:deleteRemote's `isCloudIdAllowed`. A rejection keeps
          // the caller's existing "still local-only, try again" answer.
          if (!isCloudAnswerAllowed(answer) || !isCloudIdAllowed(answer?.id)) {
            throw new Error(CLOUD_INPUT_REFUSED)
          }
          return answer
        }
      )
    }
  )

  ipcMain.handle('annotations:deleteRemote', async (_e, id: string) => {
    assertCloudInput(isCloudIdAllowed(id))
    const c = ensureClient()
    await c.deleteAnnotation(id)
    return { ok: true }
  })

  /**
   * One quiet, best-effort pass over the papers that already have local marks.
   *
   * Only those papers are asked about: a library-wide pull of annotations
   * would turn "a start-up sync nobody notices" into thousands of requests.
   * It runs in the background on three lanes within one overall budget, and
   * never rejects — the renderer has no banner to show and the cached marks
   * stay on screen. Each paper is its own unit, so one broken id cannot stop
   * the rest.
   *
   * Writing back always re-reads the file and only adds or updates the fields
   * the cloud owns, because the reader may be drawing a highlight while this
   * is talking to the network.
   */
  /** One quiet pass owns the three lanes, the shared clock and the
   *  push-candidate snapshot. A second one really can start — macOS `activate`
   *  mounts a fresh renderer, and a renderer timeout cannot cancel an invoke —
   *  and both would collect `!remoteId` highlights before either writes the
   *  cloud id back. Two `createAnnotation` calls then leave one orphan cloud
   *  highlight per local mark. Join the in-flight answer instead of opening a
   *  second pool of sockets and a second whole-table write chain. */
  let activeStartupMarks: Promise<unknown> | null = null
  const oneStartupMarksPass = <T,>(start: () => Promise<T>): Promise<T> => {
    const joined = activeStartupMarks
    if (joined) return joined as Promise<T>
    const pass = start()
    activeStartupMarks = pass
    // Both arms are plain identity checks and cannot throw, so this derived
    // promise can never become an unhandled rejection.
    void pass.then(
      () => { if (activeStartupMarks === pass) activeStartupMarks = null },
      () => { if (activeStartupMarks === pass) activeStartupMarks = null }
    )
    return pass
  }
  ipcMain.handle('annotations:syncAtStart', () => oneStartupMarksPass(async () => {
    // An offline launch fails once per annotated paper. The renderer only
    // needs a count and at most three subjects, so shipping one raw exception
    // string per paper over IPC was a payload that grew with the library.
    // `skippedTotal` keeps the honest count; `skipped` keeps the small sample.
    const out = { docs: 0, pulled: 0, pushed: 0, skipped: [] as string[], skippedTotal: 0 }
    const recordSkip = (entry: string) => {
      out.skippedTotal++
      // The same one-line ceiling the full-text and export samples use:
      // a document id plus the formatter's 300-character tail is 502 at its
      // widest, just past MAX_DIALOG_TEXT; skippedTotal keeps the count.
      if (out.skipped.length < MAX_MARKS_SKIPPED) out.skipped.push(boundedSkipSampleName(entry))
    }
    let c: ReturnType<typeof ensureClient>
    try {
      c = ensureClient()
    } catch (e) {
      recordSkip('client: ' + ipcErrorText(e))
      return out
    }
    let docIds: string[]
    let pushCandidates: Set<string>
    try {
      // One read answers both "which papers have marks" and "which of
      // them may need a filehash", so the two independent cloud GETs can
      // start together instead of one after the other.
      const start = annotationStartSnapshot()
      docIds = start.docIds
      pushCandidates = new Set(start.pushCandidateIds)
    } catch (e) {
      // 标注表读不动时连有哪些文献都无法确定：安静跳过，绝不写回。
      recordSkip('annotations: ' + ipcErrorText(e))
      return out
    }
    out.docs = docIds.length
    /** Papers are independent, and a start-up pass is judged by how long the
     *  window stays quiet. A small pool keeps the network busy without
     *  turning one sync into thousands of requests at once. Writes join the
     *  shared chain and re-read the table at its head, so two papers, or a
     *  paper and the reader, can never clobber each other's file. */
    const STARTUP_MARKS_CONCURRENCY = 3
    // The pool bounds concurrency, not the length of the chain. Every paper
    // has its own request timeouts, but on a slow link each one can succeed
    // just inside them: a library with thousands of annotated papers then
    // keeps a background cascade of requests and whole-table writes alive
    // for hours after launch, with no switch anywhere to stop it. One clock
    // for the whole pass ends the claiming at the same ceiling a manual pull
    // gets. Papers already in flight still finish their own request; the
    // ones never claimed are counted in the honest diagnostic total, with a
    // single named line in the bounded sample instead of one per paper.
    const budget = createStartupMarksBudget(docIds.length)

    /** An unreadable local table is not one paper's cloud error. With no
     *  rows to merge or upload, the remaining papers would each pay a GET
     *  just to be told the same thing; stop claiming them. Papers already in
     *  flight finish their own request, and `unclaimed` counts the rest. */
    const localRows = (docId: string): Annotation[] | null => {
      try {
        return annotationRowsByDoc(docId)
      } catch (e) {
        budget.stop()
        recordSkip('annotations: ' + ipcErrorText(e))
        return null
      }
    }

    const syncDoc = async (docId: string) => {
      // The filehash and the annotation list are two independent GETs for
      // the same document id; neither answer depends on the other. Starting
      // them together takes one round trip off every paper instead of two
      // end to end. `settledWork` holds the hash answer as a value so an
      // early return below never abandons a rejection nobody awaits.
      try {
        const hashReady = pushCandidates.has(docId) ? settledWork(c.fileHash(docId)) : null
        const cloud = await c.listAnnotations(docId)
        // One fresh, stamp-checked read after the await serves the merge.
        // It used to read the whole JSON table three times per paper and
        // once per mark; `loadAnnotations` cloned every row on top of that.
        // The by-document index is built when the cache is filled, so each
        // paper no longer filters the whole table for its own few marks.
        const current = localRows(docId)
        if (!current) return
        const mine: Annotation[] = current
        const candidates: { id: string; pos: PdfPos[] }[] = []
        for (const a of current) {
          // Only the first MAX_PUSH_HIGHLIGHTS rows can reach the pool below,
          // so stop copying at that ceiling instead of materialising one
          // object per row of a legal 20,000-row table for every paper in
          // the three-lane start-up pass.
          if (candidates.length >= MAX_PUSH_HIGHLIGHTS) break
          if (!a.remoteId && !!a.pos?.length) candidates.push({ id: a.id, pos: a.pos! })
        }
        const { merged } = mergeCloudAnnotations(
          docId,
          mine,
          cloud,
          new Date().toISOString()
        )
        // Only cloud-owned rows may be written back. The local-only part of
        // `merged` is a snapshot: a mark deleted while the requests above
        // were in flight must not be appended again by applyMergedAnnotations.
        // Everything local-only already lives in the file, so keeping it out
        // of the merge leaves the current file authoritative for those rows.
        const cloudOwned = merged.filter((m) => !!m.remoteId)
        // With no remote rows the merge changes nothing; skip the write and
        // its read guard instead of rewriting the whole file per paper.
        // With rows that are already in step, the queued transform now
        // answers "no change" at the chain head and the disk and the
        // renderer stay quiet.
        if (cloudOwned.length) {
          // The merge applies cloud-owned rows to the table as it is when
          // this write reaches the head of the shared chain, not to the
          // snapshot taken before the cloud answered.
          // Only this paper's rows can change. The write chain therefore
          // hands the mutator the few rows it owns instead of every mark in
          // the library, then puts the answer back at the same positions.
          await queueAnnotationsTransform((fresh) =>
            applyMergedAnnotations(fresh, docId, cloudOwned), docId
          )
        }
        out.pulled += cloud.length
        // The upload list comes from the fresh file read, not from the merge
        // snapshot: local-only rows in `merged` are a copy of that read, so
        // deriving the list there would add no freshness. `findAnnotation`
        // below is the guard that keeps a mark deleted mid-await unuploaded.
        // A mark deleted while the cloud was answering can leave an empty
        // upload list even though the start-of-pass snapshot asked for a
        // filehash. `settledWork` already attached handlers to that answer,
        // so returning here leaves no unhandled rejection behind; there is
        // simply nothing left to upload.
        if (!hashReady || !candidates.length) return
        const hash = takeSettled(await hashReady)
        if (!hash) return
        /** One full-table write per paper, not one per highlight. The fresh
         *  read stays inside the loop so a mark deleted while the cloud was
         *  answering is still never uploaded. */
        // One paper's highlights are independent cloud calls. The pool keeps
        // the same bound as `annotations:push`, so a page with twenty marks
        // is three round trips at a time instead of twenty end to end.
        // The fresh-read guard still sits immediately before each upload,
        // and the final read-and-write is one queued transform, so two
        // papers in the outer pool cannot clobber the ids just recorded.
        const pushed = await parallelInOrder<
          { id: string; pos: PdfPos[] },
          { id: string; remoteId: string; pos: PdfPos[] } | null
        >(candidates.slice(0, MAX_PUSH_HIGHLIGHTS), PUSH_CONCURRENCY, async (item) => {
          // `budget.claim()` only gates the outer paper loop. Once one paper
          // has entered this pool, a damaged table could otherwise keep
          // thousands of cloud calls and whole-table writes alive long past
          // the pass's deadline. The renderer's own push door uses the same
          // batch ceiling, so a healthy paper never notices either bound.
          if (budget.expired() || budget.stopped()) return null
          const still = findAnnotation(item.id)
          if (!still || still.docId !== docId || still.remoteId || !still.pos?.length) return null
          // The local row is the fifth consumer of the `pos` domain. The
          // scoped edit door, the whole-table save, the renderer push door and
          // the sync-intent writer all ask annotationBoxesAllowed; the start-up
          // pass maps the same `pos` into a POST body that `request()` turns
          // into one unbounded JSON.stringify before the network is reached.
          if (!annotationBoxesAllowed(still.pos)) return null
          const created = await c.createAnnotation({
            document_id: docId,
            filehash: hash,
            type: 'highlight',
            positions: still.pos.map((p) => ({
              top_left: { x: p.x, y: p.y },
              bottom_right: { x: p.x + p.w, y: p.y + p.h },
              page: p.page
            }))
          })
          // The cloud's own answer becomes a local `remoteId` in
          // annotations.json. The renderer→main edit door already checks
          // that field's shape and length, so this answer-side write must
          // use the same id rule rather than trusting the POST body. The
          // scoped push above reads both doors for its POST answer; this
          // start-up push was the last one that only read the id door, so
          // the shape door's key, depth and total-text bounds were absent
          // on the value entering the same write closure.
          return created?.id && isCloudAnswerAllowed(created) && isCloudIdAllowed(created.id)
            ? { id: item.id, remoteId: created.id, pos: still.pos }
            : null
        })
        const pushedNow = pushed.filter(
          (p): p is { id: string; remoteId: string; pos: PdfPos[] } => p !== null
        )
        if (pushedNow.length) {
          // One full-table write per paper. It joins the same chain as the
          // renderer's highlight edits and the other papers' merges, so the
          // ids just recorded cannot be erased by a rename that lands after
          // them with an older snapshot.
          // Every id in `pushedNow` came from this paper's rows, so the
          // second write is scoped too: the whole startup pass then never
          // walks the full table for an answer about one paper.
          await queueAnnotationsTransform((fresh) => markPushedMany(fresh, pushedNow), docId)
          out.pushed += pushedNow.length
        }
      } catch (e) {
        recordSkip(docId + ': ' + ipcErrorText(e))
      }
    }
    const worker = async () => {
      for (;;) {
        const i = budget.claim()
        if (i === null) return
        // One paper is its own unit, so a broken id cannot stop the rest.
        await syncDoc(docIds[i]!)
      }
    }
    await Promise.all(
      Array.from(
        { length: Math.min(STARTUP_MARKS_CONCURRENCY, docIds.length) },
        () => worker()
      )
    )
    const unclaimed = docIds.length - budget.claimed()
    if (unclaimed > 0) {
      out.skippedTotal += unclaimed
      if (out.skipped.length < MAX_MARKS_SKIPPED) {
        const subject = budget.stopped()
          ? STARTUP_MARKS_TABLE_SUBJECT
          : STARTUP_MARKS_DEADLINE_SUBJECT
        out.skipped.push(`${subject}: ${unclaimed} papers not started`)
      }
    }
    return out
  }))
}

export function registerLocalMarksIpc() {
  // The invoke boundary serializes its answer, so the main process hands back
  // the cached rows instead of cloning them once here and once again there.
  // The read itself is on libuv: every queued write drops the cache, and a
  // synchronous multi-megabyte parse right after a highlight or a start-up
  // merge was the last blocking read on the renderer's refresh path.
  ipcMain.handle('annotations:load', async () => await readAnnotationRowsAsync())
  // 整表覆盖。store 的写守卫在文件已存在但读不动时抛错，这里不吞掉它：
  // IPC 会以失败拒绝，渲染进程才会看到错误而不是一次 `{ok: true}`。
  ipcMain.handle('annotations:save', async (_e, list: Annotation[]) => {
    // A shape check alone still lets the whole-write channel carry an
    // unbounded table into one JSON.stringify on the main thread. Refuse
    // rather than truncate: a prefix here would silently delete marks.
    if (!isAnnotationTableAllowed(list)) throw new Error('标注列表格式不正确或超出上限，原文件未被替换。')
    // A highlight is one user action but the table can be several megabytes.
    // Awaiting the queued atomic write keeps the main process responsive and
    // still answers only after the file is there, so the renderer's read-
    // transform-save queue cannot run ahead of its own write.
    await saveAnnotationsAsync(list)
    return { ok: true }
  })

  /** One reader gesture, one paper's rows. The renderer used to send the
   *  entire annotations table twice per highlight: once to read it and once
   *  to write it back. The intent is a handful of bytes; the chain head
   *  already has the docId -> row positions index, so the mutator sees only
   *  this paper's rows and the answer is only this paper's rows. A scoped
   *  answer that drops or reorders rows makes `queueAnnotationsTransform`
   *  call the mutator again with the whole table, which this pure rule also
   *  answers correctly. Both doors join the same per-file chain as
   *  `annotations:save`, so a manual sync and a highlight cannot interleave
   *  their read-modify-writes. */
  ipcMain.handle('annotations:edit', async (_e, edit: AnnotationEdit) => {
    if (!isAnnotationEditAllowed(edit)) {
      throw new Error('标注修改格式不正确或超出上限，原文件未被替换。')
    }
    let answer: Annotation[] = []
    let removed: Annotation | null = null
    await queueAnnotationsTransform((current) => {
      const next = applyAnnotationEdit(current, edit)
      // Captured from the fresh rows at the chain head, not from a renderer
      // snapshot: a start-up merge may have attached a cloud id to the mark
      // since the reader last painted it, and that id is the only way to
      // delete the cloud copy afterwards.
      const gone = annotationEditRemoved(current, edit)
      if (gone) removed = gone
      answer = next
      return next
    }, edit.docId)
    return { rows: scopedAnnotationRows(answer, edit.docId), removed }
  })

  /** One paper's rows, for the manual sync's upload list and for the
   *  reader's first paint. The old sync read the whole annotation table into
   *  the renderer before its first cloud call and held that snapshot for the
   *  entire deadline. The stamp-checked read and its by-document index stay
   *  in the main process; only the handful of rows for this paper cross IPC. */
  ipcMain.handle('annotations:rowsFor', async (_e, docId: string) => {
    if (!isDocIdAllowed(docId) || !docId) {
      throw new Error('文献编号格式不正确。')
    }
    return await readAnnotationRowsByDocAsync(docId)
  })

  /** One manual cloud sync, applied as an intent at the head of the same
   *  per-file chain as highlight edits and the start-up pass. Pulling and
   *  uploading still need the reader (page sizes live in pdf.js there), so
   *  the renderer sends the cloud answer and the ids its upload pool
   *  created. The merge runs against the freshest rows on disk, so a cloud
   *  id attached while the network was answering is no longer erased, and
   *  the answer back to the reader is only this paper's rows. */
  ipcMain.handle('annotations:sync', async (_e, intent: AnnotationSyncIntent) => {
    if (!isAnnotationSyncIntentAllowed(intent)) {
      throw new Error('标注同步数据格式不正确或超出上限，原文件未被替换。')
    }
    const now = new Date().toISOString()
    let answer: Annotation[] = []
    await queueAnnotationsTransform((current) => {
      const next = syncScopedRows(
        current,
        intent.docId,
        intent.cloud,
        intent.uploaded,
        now
      )
      answer = next
      return next
    }, intent.docId)
    return { rows: scopedAnnotationRows(answer, intent.docId) }
  })

  // notes are local only: Mendeley's /notes endpoint does not exist.
  // Refocusing the window asks this channel; notes can hold years of long
  // text, so the read belongs on libuv even though it is never cached.
  ipcMain.handle('notes:load', async () => await loadNotesAsync())
  // The read-modify-write happens at the head of the destination's write
  // chain, so two papers saved at the same time both survive and the long
  // notes file never blocks the main process.
  ipcMain.handle('notes:set', async (_e, docId: string, text: string) => {
    // The destination rewrites the whole notes file. A size bound here
    // stops one oversized paste from turning every later note write into a
    // multi-hundred-megabyte read-modify-write on the main process.
    if (!isNoteInputAllowed(docId, text)) throw new Error('笔记内容超出上限，原文件未被替换。')
    await setNoteAsync(docId, text)
    return { ok: true }
  })

  // Reading position is a whole-file rewrite per change, but a change is one
  // debounced write per document left, not one per page turned, so it stays
  // cheap.  Kept in the main process so the renderer cannot lose it by
  // navigating away mid-write.
  ipcMain.handle('reading:load', async () => await loadReadingAsync())
  ipcMain.handle('reading:set', async (_e, docId: string, page: number) => {
    // `reading.json` is a plain `{}` map written in one piece. The page is
    // normalised by `setReadingAsync` at the shared write door; the key was
    // the one argument with no bound at all, and `__proto__` would not have
    // been a document key but a write onto the object's prototype.
    if (!isDocIdAllowed(docId) || !docId) throw new Error('文献编号格式不正确。')
    // Re-read before every write. A process-local snapshot looked cheaper but
    // went stale the moment anything else wrote reading.json: the next set put
    // the old pages back, and reading:load -- which always reads the file --
    // disagreed with what had just been saved. `setReadingAsync` moves that
    // fresh read into the write chain, where it is still the newest answer.
    await setReadingAsync(docId, page)
    return { ok: true }
  })
}
