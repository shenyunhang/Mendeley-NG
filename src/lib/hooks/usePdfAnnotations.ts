import { ignoreFailure, reportFailure, FAILURE } from '../../../shared/failures'
import { progressEveryCeil, shouldPublishIntermediateProgress } from '../../../shared/progressSteps'
import { settledWork, takeSettled } from '../../../shared/settledWork'
import { useEffect, useMemo, useRef, useState } from 'react'
import { ANNOTATION_SYNC_TIMEOUT_MS, HIGHLIGHT_UNDO_WINDOW_MS, IPC_CLOUD_ACTION_TIMEOUT_MS } from '../timing'
import { afterLocalWrite, boundedCloudFollowUp } from '../cloudFollowUp'
import { createActionDeadline } from '../actionDeadline'
import type { Annotation, PdfPos } from '../../../shared/types'
import { DEFAULT_HIGHLIGHT_COLOR, posToRect, rectToPos, type Rect, type Size } from '../pdfgeom'
import { annotationPages } from '../annotationPages'
import {
  createDocumentLoad,
  forDocumentOrCurrent,
  valueForDocument,
  type DocumentLoad,
  type ForDocument
} from '../documentScope'
import { friendlyError } from '../actionFailure'
import { parallelInOrder } from '../parallelInOrder'
import { readAnnotationRowsFor } from '../annotationRead'
import { editAnnotations } from '../editAnnotations'
import { syncAnnotations } from '../annotationSyncChannel'
import { scopedAnnotationRowsOrCurrent } from '../annotationRowsAnswer'
import type { AnnotationEdit, AnnotationEditAnswer } from '../../../shared/annotationEdit'
import type { AnnotationSyncIntent, AnnotationSyncUpload } from '../../../shared/annotationSyncIntent'

/** One stable empty list, so a paper with no marks does not hand a new array
 *  to every memo that depends on `anns` on every render. */
const NO_ANNOTATIONS: Annotation[] = []

/** The manual sync holds this paper's write queue while it talks to the
 *  cloud, so the uploads are bounded but not serial: twenty local-only
 *  highlights used to be twenty round trips end to end with the queue held
 *  the whole time. Three is the same ceiling the start-up pass uses. */
const SYNC_PUSH_LANES = 3
/** A status line costs one render of the reader, so an upload of hundreds
 *  of highlights reports at most ten intermediate steps plus the result. */
const SYNC_PROGRESS_STEPS = 10

/**
 * The annotations of one paper: highlights, their notes, and the cloud's copy
 * of them.
 *
 * It is one hook because they are one thing being kept in step — the local
 * list, the copy on Mendeley's servers, and which of them is selected — and
 * because none of it is about zooming, paging or finding.  What it needs from
 * outside is only the document it belongs to, the page sizes (to convert
 * between a rect on screen and a position in PDF points) and the app's one
 * confirmation box.
 *
 * Positions are kept in PDF points and are the authoritative copy: a rect in
 * 0..1 of a page is only meaningful at the size it was measured at, so a cloud
 * round trip through a rect would drift whenever the page was later rendered
 * at another zoom.
 */
export function usePdfAnnotations(o: {
  docId: string
  sizes: Record<number, Size>
  sizeOf: (n: number) => Promise<Size | null>
  /** The app's one confirmation box: deleting an annotation has no way back. */
  confirm: (req: {
    title: string
    body?: string
    ok?: string
    /** Placeholder values for whole dictionary sentences. Reader-written
     *  notes travel as values, never interpolated into a key. */
    vars?: Record<string, string | number>
  }) => Promise<boolean>
  /** Whether something else is already in flight; a second sync would fight it. */
  busy: boolean
  onBusy: (b: boolean) => void
  onMsg: (m: string | null) => void
  /** Turn a failed sync into one actionable sentence in the current language.
   *  Injected rather than hard-coded so the hook stays language-agnostic. */
  describeFailure?: (error: unknown, what: string) => string
  /** The same for the progress and result lines of a successful sync: they
   *  are interface sentences too, and used to be Chinese in English mode. */
  describeStatus?: (key: string, vars?: Record<string, string | number>) => string
}) {
  /**
   * Three pieces of state that all belong to one paper. Each carries the id it
   * was produced for, so switching papers cannot show even one frame of the
   * previous paper's marks, selection or undo affordance. The reader is not
   * keyed by document, so a bare array used to survive the switch.
   */
  const [annotationsAnswer, setAnnotationsAnswer] =
    useState<ForDocument<Annotation[]> | null>(null)
  const [selectedAnswer, setSelectedAnswer] =
    useState<ForDocument<string | null> | null>(null)
  const [justMadeAnswer, setJustMadeAnswer] =
    useState<ForDocument<string | null> | null>(null)
  /** `true` answers "the read behind this paper failed", not "this paper has
   *  no highlights". It carries its docId like the three states above. */
  const [loadFailedAnswer, setLoadFailedAnswer] =
    useState<ForDocument<boolean> | null>(null)

  /** The write queue outlives the pane: a highlight already pressed should
   *  still reach disk. Only its answer belongs to this component, so a write
   *  finishing after the reader closed must not repaint anything. Declared
   *  before the loader because a failed read is only worth reporting while
   *  the reader is still mounted. */
  const alive = useRef(true)
  useEffect(() => {
    // React 18 StrictMode mounts, cleans up and mounts the same instance
    // again with its refs intact. A cleanup-only effect left `alive` false
    // for the second mount, so every highlight answer and the failed-read
    // retry line were silently dropped while the writes still reached disk.
    alive.current = true
    return () => { alive.current = false }
  }, [])

  /**
   * The one read behind a generation guard. Built once and kept in a ref, as
   * `useUndo`'s stack is: it is started by an effect and outlives it, and it
   * must not close over a stale `docId`.
   *
   * `readAnnotationRowsFor()` gives it the same ceiling as the other read
   * doors and asks the scoped channel for only this paper's rows; a stalled
   * channel used to leave the sidebar at 「这篇还没有标注」 with every
   * highlight rectangle gone and no way to ask again. The failure branch
   * now also raises a retry line for exactly this paper.
   */
  const loader = useRef<DocumentLoad | null>(null)
  if (loader.current === null) {
    loader.current = createDocumentLoad<Annotation[]>(
      (docId) => readAnnotationRowsFor(docId),
      (state) => {
        // Every read crosses structured clone, so the rows are always new
        // objects even when they say exactly what the reader is showing.
        // The updater hands back the answer React already holds in that case.
        setAnnotationsAnswer((prev) => scopedAnnotationRowsOrCurrent(prev, state))
        setLoadFailedAnswer((prev) => forDocumentOrCurrent(prev, { docId: state.docId, value: false }))
      },
      NO_ANNOTATIONS,
      (docId) => {
        if (alive.current) {
          setLoadFailedAnswer((prev) => forDocumentOrCurrent(prev, { docId, value: true }))
        }
      }
    )
  }

  /** The button in the failed-read line asks the same load again. */
  const retryAnnotations = () => {
    setLoadFailedAnswer((prev) => forDocumentOrCurrent(prev, { docId: o.docId, value: false }))
    loader.current?.start(o.docId)
  }

  // Load for this document. Cleanup invalidates the read on a switch or on
  // unmount, so an old paper's file can never write into the new paper's
  // list and nothing calls setState after the reader is gone.
  useEffect(() => {
    loader.current?.start(o.docId)
    return () => loader.current?.cancel()
  }, [o.docId])

  const anns = valueForDocument(annotationsAnswer, o.docId) ?? NO_ANNOTATIONS
  const loadFailed = valueForDocument(loadFailedAnswer, o.docId) === true
  /** `null` is a real answer here — "nothing selected" — and
   *  `valueForDocument` returns it for a matching document, `undefined` for
   *  another one. Both mean the same thing to the reader. */
  const sel = valueForDocument(selectedAnswer, o.docId) ?? null
  const justMade = valueForDocument(justMadeAnswer, o.docId) ?? null

  const setSel = (id: string | null) =>
    setSelectedAnswer((prev) => forDocumentOrCurrent(prev, { docId: o.docId, value: id }))
  const setJustMade = (id: string | null) =>
    setJustMadeAnswer((prev) => forDocumentOrCurrent(prev, { docId: o.docId, value: id }))

  /**
   * saveAnnotations replaces the whole file, so two quick edits that each
   * read the old file would lose one another. Every write is queued and its
   * transform is applied to the file as it is at the moment of writing, not
   * to a snapshot taken when the button was pressed.
   */
  const docIdRef = useRef(o.docId)
  docIdRef.current = o.docId
  /** The chain tail is intentionally untyped: the manual sync's scoped
   *  intent and a scoped edit both have to queue behind the same door, so a
   *  highlight made while the cloud is answering cannot be overwritten by an
   *  answer taken when that sync button was pressed. Each caller casts its
   *  own tail back to the answer it owns. */
  const writeQueue = useRef<Promise<unknown>>(Promise.resolve(true))

  /** The queue must always resolve. Recolouring, deleting and note-saving
   *  are fire-and-forget from the reader's point of view, so a rejected
   *  write used to become an unhandled rejection and leave the mark looking
   *  changed while nothing reached disk. Reporting it here also unpoisons
   *  the queue for the next edit. Both write doors share this one sentence. */
  const reportWriteFailure = (
    e: unknown,
    docId: string,
    report = true,
    onError?: (error: unknown) => void
  ) => {
    console.warn('[mendeley-ng] saveAnnotations:', e)
    // The write queue is deliberately allowed to outlive the pane, so this
    // rejection can settle on the next paper. Its message line is a raw
    // `setMsg` belonging to the paper on screen, and the reset effect clears
    // that line on a switch; an old 「保存高亮失败」 must not overwrite it.
    if (report && alive.current && docIdRef.current === docId) {
      o.onMsg(o.describeFailure
        ? o.describeFailure(e, '保存高亮失败')
        : friendlyError(e, '保存高亮失败'))
    }
    onError?.(e)
  }

  const enqueueWrite = (
    /** Builds the intent only once the queue turn has arrived. Cloud calls
     *  still hold this queue, by design, but the answer they produce is a
     *  small object rather than a multi-megabyte table snapshot. */
    plan: () => Promise<AnnotationSyncIntent>,
    docId: string,
    /** The manual sync reports its own classified failure. Letting the queue
     *  report the same rejection as 「保存高亮失败」 used to cover the sync
     *  line, or vice versa, depending on which promise settled last. */
    report = true,
    /** The caller owns the failure line when `report` is false. */
    onError?: (error: unknown) => void
  ): Promise<boolean> => {
    const run = async (): Promise<boolean> => {
      const intent = await plan()
      const answer = await syncAnnotations(intent)
      // A write started under paper A must not repaint paper B, and one
      // finishing after the pane closed must not repaint anything at all.
      // The channel answers with this paper's rows as they are on disk
      // after the merge, so nothing here needs a copy of the other papers.
      if (alive.current && docIdRef.current === docId) {
        loader.current?.cancel()
        setAnnotationsAnswer((prev) => scopedAnnotationRowsOrCurrent(prev, { docId, value: answer.rows }))
      }
      return true
    }
    const tail: Promise<boolean> = writeQueue.current.then(run, run).catch((e) => {
      reportWriteFailure(e, docId, report, onError)
      return false
    })
    writeQueue.current = tail
    return tail
  }

  /**
   * One gesture, one paper's rows.
   *
   * This is the path every highlight, recolour, note and delete takes. It
   * sends the intent across IPC instead of the whole annotations table, and
   * the main process applies it at the head of the same per-file write chain
   * as the manual sync and the start-up cloud pass. The answer is only this
   * paper's rows, so nothing here allocates another paper's highlights in
   * the renderer, and a no-op edit costs no write at all.
   */
  const enqueueEdit = (edit: AnnotationEdit, docId: string): Promise<AnnotationEditAnswer | null> => {
    const run = async (): Promise<AnnotationEditAnswer> => {
      const answer = await editAnnotations(edit)
      if (alive.current && docIdRef.current === docId) {
        loader.current?.cancel()
        setAnnotationsAnswer((prev) => scopedAnnotationRowsOrCurrent(prev, { docId, value: answer.rows }))
      }
      return answer
    }
    const tail: Promise<AnnotationEditAnswer | null> =
      writeQueue.current.then(run, run).catch((e) => {
        reportWriteFailure(e, docId)
        return null
      })
    writeQueue.current = tail
    return tail
  }

  // A highlight that was just made out of a text selection, so that it can be
  // taken back in one click. Only that kind: dragging a box over the page is
  // an unambiguous request to mark it, where picking words is exactly what
  // somebody does to copy them — and the mode may have been left on from the
  // last paper. Without a way back, one forgotten switch fills a paper with
  // marks that then have to be found and deleted one at a time.
  useEffect(() => {
    if (!justMade) return
    const t = setTimeout(() => setJustMade(null), HIGHLIGHT_UNDO_WINDOW_MS)
    return () => clearTimeout(t)
  }, [justMade])

  /** Rects to draw for `a` on page `n`, in 0..1 with y from the top. */
  const rectsFor = (a: Annotation, n: number): Rect[] => {
    if (a.pos && a.pos.length) {
      const out: Rect[] = []
      for (const p of a.pos) {
        if (p.page !== n) continue
        const s = o.sizes[p.page]
        if (!s) continue
        out.push(posToRect(p, s))
      }
      return out
    }
    return a.page === n ? a.rects : []
  }

  /** Positions for `a` in PDF points, deriving them from rects if needed. */
  const posFor = async (a: Annotation): Promise<PdfPos[]> => {
    if (a.pos && a.pos.length) return a.pos
    // Every rect of one annotation lives on the same page. Asking for that
    // page's size inside the loop made a multi-line highlight pay one pdf.js
    // `getPage` round trip per rectangle while the write queue was held.
    const s = await o.sizeOf(a.page)
    if (!s) return []
    return a.rects.map((r) => rectToPos(r, a.page, s))
  }

  /**
   * Save a highlight on page `on`, in that page's own 0..1 rects.
   *
   * `words` are the sentence the mark covers.  They are kept because a
   * highlight that only remembers where it is cannot be read anywhere but on
   * that one page: the sidebar has nothing to name it by, an export has
   * nothing to quote, and if the PDF is ever lost the rectangle points at
   * nothing.
   */
  const commitHighlight = async (
    rects: Rect[],
    on: number,
    words?: string
  ): Promise<string | null> => {
    if (!rects.length) return null
    const s = await o.sizeOf(on)
    const a: Annotation = {
      id: `${o.docId}-${on}-${Date.now()}`,
      docId: o.docId,
      page: on,
      type: 'highlight',
      color: DEFAULT_HIGHLIGHT_COLOR,
      rects,
      ...(words ? { text: words } : {}),
      // keep the authoritative copy in PDF points so a cloud round trip does
      // not drift when the page is later rendered at another zoom level
      pos: s ? rects.map((r) => rectToPos(r, on, s)) : undefined,
      created: new Date().toISOString()
    }
    const docId = o.docId
    // `enqueueWrite` reports the failure and keeps the queue usable, but it
    // resolves rather than throwing. Returning the id anyway used to select a
    // mark that never reached disk and offer 「已高亮 · 撤销」 for it, so the
    // same annotation was described as both saved and failed.
    const saved = await enqueueEdit({ kind: 'add', docId, annotation: a }, docId)
    if (!saved) return null
    // The queue's answer belongs to the pane, not just to the paper: a write
    // that settles after the reader closed must not select a mark on the
    // next tree, exactly as `enqueueEdit` already gates its rows answer.
    if (alive.current && docIdRef.current === docId) setSel(a.id)
    return a.id
  }

  /** Take the last highlight back, locally first and then in the cloud. */
  const undoHighlight = async (id: string) => {
    const docId = o.docId
    const answer = await enqueueEdit({ kind: 'remove', docId, id }, docId)
    // Same two-part gate as the add answer: `docIdRef` keeps its old value
    // after unmount, so on its own it is not a lifetime check.
    if (alive.current && docIdRef.current === docId) {
      setSel(null)
      setJustMade(null)
    }
    // after the local copy is safely written, so a failure here leaves a stray
    // cloud highlight rather than a lost local one. The row comes from the
    // fresh read at the chain head, not from the list painted on screen: a
    // start-up merge may have attached the cloud id since then.
    const remoteId = answer?.removed?.remoteId
    if (remoteId) {
      await boundedCloudFollowUp(
        () => window.api.deleteRemoteAnnotation(remoteId),
        {
          timeoutMs: IPC_CLOUD_ACTION_TIMEOUT_MS,
          onFailure: (e) => reportFailure(FAILURE.cloudHighlightRemoval, e)
        }
      )
    }
  }

  /** The timeout releases the busy flag at once, but the run itself still
   *  owns the paper's write queue until its last cloud call settles. Without
   *  this gate a second press queues another whole sync behind that held
   *  queue and the reader sees the sync line twice for one button. */
  const syncHeld = useRef(false)

  /** Pull cloud annotations, merge them in, then push anything local-only.
   *  The whole run holds the write queue, so a highlight made while the
   *  cloud is answering cannot be overwritten by a stale answer. The merge
   *  itself is applied at the head of the main-process chain against the
   *  freshest rows, and only a small intent crosses IPC. One deadline bounds
   *  the whole run and every step in it, because the queue is exactly what
   *  must never be held forever. */
  const syncCloud = async () => {
    const statusLine = (key: string, vars?: Record<string, string | number>) =>
      o.describeStatus ? o.describeStatus(key, vars) : key
    if (o.busy) return
    if (syncHeld.current) {
      o.onMsg(statusLine('上一次同步还在收尾，请稍后再试。'))
      return
    }
    const docId = o.docId
    o.onBusy(true)
    o.onMsg(statusLine('正在与云端同步…'))
    const deadline = createActionDeadline(ANNOTATION_SYNC_TIMEOUT_MS)
    let syncFailure: unknown = null
    /** The timeout ends the visible run at once, but the pool's last worker
     *  can still report a step. A late progress line must not cover the
     *  classified failure the reader needs to act on. */
    let settled = false
    /** The write queue outlives the pane, but the status line and the busy
     *  flag do not: a sync that answers after the reader was closed must not
     *  put a late line on the next document or reset a busy flag another
     *  action has since raised. `alive` covers the pane; the paper identity
     *  covers the viewer staying mounted across a document switch. */
    const say = (line: string) => {
      if (alive.current && docIdRef.current === docId && !settled) o.onMsg(line)
    }
    let pushed = 0
    let cloudCount = 0
    /** A refused upload leaves its highlight local-only for the next
     *  attempt, which is the right data behaviour. But "0 newly uploaded"
     *  used to be the whole answer both when there was nothing to upload
     *  and when every single upload was refused, so a broken connection
     *  looked exactly like a clean one. */
    let failed = 0
    let hash: string | null = ''
    try {
      // Three independent answers start together. The cloud pull is a network
      // round trip, the hash reads local bytes and the rows come from the main
      // process's cached read. Running them one after another used to add all
      // three latencies to the window where the write queue is held.
      // `settledWork` attaches the handlers at once, so a run that ends on
      // the deadline leaves no unhandled rejection behind.
      const rowsReady = settledWork(deadline.race(window.api.annotationRowsFor(docId)))
      const hashReady = settledWork(deadline.race(window.api.fileHash(docId)))
      const run = enqueueWrite(async () => {
        const cloud = await deadline.race(window.api.pullAnnotations(docId))
        deadline.check()
        cloudCount = cloud.length
        // Only this paper's rows cross IPC. The merge itself happens at the
        // head of the main-process write chain, against the file as it is
        // when the sync's intent gets its turn, not as it was when the
        // button was pressed.
        const mine = takeSettled(await rowsReady)
        const docHash = takeSettled(await hashReady)
        deadline.check()
        hash = docHash
        const localOnly = mine.filter((a) => !a.remoteId)
        // Report real cloud round trips, not the loop that pastes the answers
        // back: by the time the pool resolves, every upload has already ended
        // and a progress line there would jump from zero to finished at once.
        const total = localOnly.length
        const every = progressEveryCeil(total, SYNC_PROGRESS_STEPS)
        let attempted = 0
        const reportStep = () => {
          if (settled) return
          if (shouldPublishIntermediateProgress(attempted, total, every)) {
            say(statusLine('正在与云端同步… 已处理 {done}/{total} 条', {
              done: attempted,
              total
            }))
          }
        }
        // The pool answers in the order it was asked, so a cloud id cannot
        // land on the wrong highlight, and no more than three round trips
        // are in flight while the queue is held.
        const uploaded = docHash
          ? await parallelInOrder(localOnly, SYNC_PUSH_LANES, async (a) => {
              // Outside the inner try: a run that has used up its budget
              // must not start another upload, and must not have that
              // refusal counted as one more refused highlight.
              deadline.check()
              try {
                const items = await posFor(a)
                if (!items.length) return null
                try {
                  const created = await deadline.race(
                    window.api.pushAnnotations(docId, docHash, items)
                  )
                  return created[0]?.id ? { a, id: created[0].id, items } : null
                } catch {
                  /* leave it local-only and try again next time, but count
                     it so the answer says what actually happened */
                  failed++
                  return null
                }
              } finally {
                attempted++
                reportStep()
              }
            })
          : []
        deadline.check()
        const pushedNow: AnnotationSyncUpload[] = []
        for (const r of uploaded) {
          if (r) {
            r.a.remoteId = r.id
            r.a.pos = r.items
            pushed++
            pushedNow.push({ id: r.a.id, remoteId: r.id, pos: r.items })
          }
        }
        // The cloud answer and the upload receipts are the whole intent.
        // A clean sync still answers with the same array at the chain head,
        // so it costs no stringify, no rename and no refresh broadcast.
        return { docId, cloud, uploaded: pushedNow }
      }, docId, false, (error) => { syncFailure = error })
      // The clock releases the busy flag even if the queue is still held;
      // the gate above keeps a second press from stacking another run.
      syncHeld.current = true
      // `deadline.race(run)` consumes `run`'s rejection, but this release is
      // a second, independent derived chain. Its reporter can throw, so the
      // finally arm needs its own named tail or that second answer reaches
      // the app's unhandled-rejection banner on every manual cloud sync.
      void run.finally(() => { syncHeld.current = false })
        .catch((e: unknown) => ignoreFailure(FAILURE.annotationSyncTail, e))
      const saved = await deadline.race(run)
      // A failed write says its own classified reason here; a success line
      // would cover it with an answer that never reached disk.
      if (!saved) {
        if (syncFailure) {
          say(o.describeFailure
            ? o.describeFailure(syncFailure, '同步失败')
            : friendlyError(syncFailure, '同步失败'))
        }
        return
      }
      if (failed) {
        say(statusLine('云端 {n} 条 · 新上传 {pushed} 条 · {failed} 条没传上去', {
          n: cloudCount,
          pushed,
          failed
        }))
        return
      }
      say(
        hash
          ? statusLine('云端 {n} 条 · 新上传 {pushed} 条', { n: cloudCount, pushed })
          : statusLine('云端 {n} 条 · 云端没认出这个文件，本地高亮暂未上传', { n: cloudCount })
      )
    } catch (e) {
      say(o.describeFailure
        ? o.describeFailure(e, '同步失败')
        : friendlyError(e, '同步失败'))
    } finally {
      settled = true
      if (alive.current && docIdRef.current === docId) o.onBusy(false)
    }
  }

  const remove = async (id: string) => {
    const target = anns.find((a) => a.id === id)
    if (!target) return
    // Asking here too, and not only in the annotation list, because this is
    // the button next to the highlight itself — the one most easily hit by
    // accident while reaching for the colour swatches beside it.  An
    // annotation has no trash to come back from.
    // Whole sentences as dictionary keys: the note the reader wrote is a
    // placeholder value, so an English interface can translate the question
    // without ever being handed the note as a key to look up.
    const go = await o.confirm({
      title: target.type === 'note' ? '删除这条笔记？' : '删除这条标注？',
      body: target.note
        ? '「{text}」\n\n不可恢复，云端那条也会一并删掉。'
        : '不可恢复，云端那条也会一并删掉。',
      vars: {
        text: target.note
          ? target.note.slice(0, 60) + (target.note.length > 60 ? '…' : '')
          : ''
      },
      ok: '删除'
    })
    if (!go) return
    // The local table loses the mark first. Awaiting the cloud delete before
    // the local write used to leave the row on screen forever when that
    // invoke never answered, with no busy state and no line to retry from.
    const remoteId = target.remoteId
    if (alive.current && docIdRef.current === o.docId) setSel(null)
    await afterLocalWrite(
      enqueueEdit({ kind: 'remove', docId: o.docId, id }, o.docId),
      remoteId ? () => window.api.deleteRemoteAnnotation(remoteId) : null,
      {
        timeoutMs: IPC_CLOUD_ACTION_TIMEOUT_MS,
        onFailure: (e) => reportFailure(FAILURE.cloudHighlightRemoval, e)
      }
    )
  }

  const recolor = async (id: string, color: string) => {
    await enqueueEdit({ kind: 'color', docId: o.docId, id, color }, o.docId)
  }

  const saveNote = async (id: string, text: string) => {
    await enqueueEdit({ kind: 'note', docId: o.docId, id, text }, o.docId)
  }

  /** Everything on this document, in reading order, for the sidebar. */
  const annsByPage = useMemo(
    () =>
      [...anns].sort((a, b) => {
        // The overlay index and the size memo both use `annotationPages`;
        // the sidebar used to hand-write `pos[0].page ?? a.page`, so a NaN
        // or negative page made the comparator answer NaN and the reading
        // order changed with the array's identity instead of its content.
        const pa = annotationPages(a)[0] ?? 1
        const pb = annotationPages(b)[0] ?? 1
        if (pa !== pb) return pa - pb
        // same page: top of the page first, remembering PDF y counts upwards
        const ya = a.pos?.[0]?.y ?? 0
        const yb = b.pos?.[0]?.y ?? 0
        return (Number.isFinite(yb) ? yb : 0) - (Number.isFinite(ya) ? ya : 0)
      }),
    [anns]
  )

  return {
    anns,
    sel,
    setSel,
    justMade,
    setJustMade,
    rectsFor,
    commitHighlight,
    undoHighlight,
    syncCloud,
    remove,
    recolor,
    saveNote,
    annsByPage,
    loadFailed,
    retryAnnotations
  }
}
