import { useEffect, useMemo, useRef, useState } from 'react'
import type { Annotation, Doc } from '../../../shared/types'
import {
  humanBytes,
  toAnnotationsMarkdown,
  toBibtex,
  toEndnoteXml,
  toExitReadme,
  toNotesMarkdown,
  toRis
} from '../export'
import { friendlyError } from '../actionFailure'
import { isExportTextTooLargeError } from '../../../shared/ipcInputCaps'
import { shownSkipCount } from '../../../shared/skipSample'
import { raceWithTimeout, unresponsiveIpcError } from '../ipcTimeout'
import { userDialogAnswer } from '../dialogAnswer'
import { exportLeaveBudgetMs } from '../exportBudget'
import { exportAvailability } from '../exportAvailability'
import { createExportRunLife } from '../exportRunLife'
import { createRunProgressPublisher } from '../runProgressPush'
import { createPressClaim } from '../pressClaim'
import type { Translator } from '../i18n'
import type { ConfirmRequest } from '../confirmQueue'
import {
  EXPORT_ANNOTATIONS_MESSAGE_VISIBLE_MS,
  EXPORT_BIBLIOGRAPHY_MESSAGE_VISIBLE_MS,
  EXPORT_LEAVE_CANCEL_TIMEOUT_MS,
  EXPORT_LIBRARY_MESSAGE_VISIBLE_MS,
  EXPORT_NOTES_MESSAGE_VISIBLE_MS,
  IPC_STATUS_TIMEOUT_MS
} from '../timing'

/** One visible line for a refused save. The main process answers with a
 *  stable ASCII verdict; translating it here keeps the raw token out of the
 *  status line and gives the reader the one next step that helps. */
function saveTextFailure(error: string, t: Translator): string {
  return isExportTextTooLargeError(error)
    ? t('导出内容太大，请缩小导出范围后重试。')
    : friendlyError(error, t('导出失败'), t)
}

/**
 * Everything that writes the library out to a file or the clipboard: the
 * bibliography in three dialects, the notes, the highlights, and the one
 * action that gathers all of them into a folder to leave with.
 *
 * It reads the library and writes files; it changes nothing in the library.
 * That is the whole reason it can be a hook of its own — no `setLib`, no
 * undo stack, nothing that another part of the app is mid-way through
 * editing. It is handed the rows it acts on (`target`, the selection or the
 * whole view) and the four things it needs to read or report (`docs`,
 * `noteMap`, `anns`, and the two banners), and hands back the functions the
 * toolbar and the batch bar press.
 *
 * The functions are rebuilt on every render, exactly as they were when they
 * lived in `App`: they close over the `target` of that render, which is what
 * an export is supposed to act on.
 */
export function useExport({
  target,
  docs,
  noteMap,
  anns,
  setErr,
  flashBatch,
  showBatch,
  clearBatch,
  askConfirm,
  t
}: {
  target: Doc[]
  docs: Doc[]
  noteMap: Record<string, string>
  anns: Annotation[]
  setErr: (m: string | null) => void
  flashBatch: (m: string, ms: number) => void
  showBatch: (m: string) => void
  clearBatch: () => void
  /** Whole dictionary sentences, not finished prose: ConfirmDialog renders
   *  them through the interface translator itself. */
  askConfirm: (req: ConfirmRequest) => Promise<boolean>
  /** Every success line, progress line and failure prefix this hook writes
   *  used to be a Chinese template literal, so an English interface got all
   *  of its export feedback in Chinese and none of it could be looked up. */
  t: Translator
}) {
  /**
   * A whole-library export is the longest thing this app does: thousands of
   * PDFs. Its progress and its stop button belong in state rather than in a
   * text banner, because a long run that cannot be stopped reads as a hang.
   */
  const [leaveRun, setLeaveRun] = useState<{ done: number; total: number } | null>(null)
  const [leaveStopping, setLeaveStopping] = useState(false)
  /** The stop channel's own synchronous claim. `leaveStopping` is committed
   *  after the press, so two presses in the same frame start two invokes and
   *  two 8-second clocks over the same `activeLeaveRun`. */
  const leaveStopClaim = useRef(createPressClaim())
  /** A second 「带走整个库」 while the first is choosing a folder, planning
   *  the PDFs or copying them used to overwrite the main process's single
   *  `activeLeaveRun`, so the first run became impossible to stop and two
   *  progress subscriptions wrote the same bar. The ref, not state, closes
   *  the door synchronously on the second click. */
  const leaveBusyRef = useRef(false)
  const [leaveBusy, setLeaveBusy] = useState(false)
  /** One push per fifty copied PDFs was still a full App render each time.
   *  The main-process throttle stays (it owns the event-loop yields); this
   *  only caps the bar's state writes at twenty steps over the run. */
  const leaveProgress = useRef(createRunProgressPublisher())

  /** The three plain file exports all open a native save dialog. There is no
   *  clock on that dialog — the reader decides how long it stays open — but
   *  there is a busy gate: a second press during the first dialog used to
   *  open a second one, and whichever finished last overwrote the success
   *  line. `saving` also lets the toolbar say why the export items are
   *  unavailable instead of just greying them out. */
  const [saving, setSaving] = useState(false)
  const savingRef = useRef(false)
  /** One progress subscription for the one long run, retired either when the
   *  invoke ends or when the tree goes away, whichever comes first. Every
   *  answer in the chain asks `mayReport()` before writing state. */
  const runLife = useRef(createExportRunLife())
  useEffect(() => {
    runLife.current.revive()
    return () => runLife.current.dispose()
  }, [])
  const askSaveText = async (
    name: string, text: string, kind: string, ext: string, title?: string
  ): Promise<{ path?: string; canceled?: boolean; error?: string } | null> => {
    if (savingRef.current) return null
    savingRef.current = true
    setSaving(true)
    try {
      // A native save dialog has no clock of its own. A share that hangs on
      // its credentials prompt used to keep `saving` and `savingRef` set for
      // the rest of the session: three export items stayed disabled, the
      // title said 导出中…, and no failure line offered a second chance.
      // The long, neutral ceiling lets a human browse while still answering
      // a lost channel through the caller's existing catch.
      return await userDialogAnswer(window.api.saveText(name, text, kind, ext, title))
    } finally {
      // The ref is a gate, not a state write: it must always be released or
      // the next export stays disabled forever. The visible `saving` state
      // belongs to the tree, so the same lifetime rule as the long run's
      // answers applies to this cleanup arm.
      savingRef.current = false
      if (runLife.current.mayReport()) setSaving(false)
    }
  }

  const cancelLeave = async () => {
    if (leaveStopping) return
    if (!leaveStopClaim.current.claim()) return
    setLeaveStopping(true)
    try {
      // An Electron invoke has no clock of its own. Without a ceiling a lost
      // channel left 「正在停止…」 disabled for the rest of the run, with no
      // second chance to press stop and no explanation.
      // `export:leaveCancel` only raises a stop flag in the main process.
      // The default ceiling error carries the network marker, so a lost
      // local channel used to tell the reader to check the connection for
      // a button that never touches the network.
      await raceWithTimeout(
        window.api.cancelLeaveLibrary(), EXPORT_LEAVE_CANCEL_TIMEOUT_MS,
        () => unresponsiveIpcError(EXPORT_LEAVE_CANCEL_TIMEOUT_MS)
      )
    } catch (e) {
      if (runLife.current.mayReport()) setErr(friendlyError(e, t('导出失败'), t))
    } finally {
      // The claim is a gate, not a state write: it must be released even
      // when the tree has gone, like `savingRef` above.
      leaveStopClaim.current.release()
      if (runLife.current.mayReport()) setLeaveStopping(false)
    }
  }
  /**
   * Exports ask where the file should go instead of dropping it in the
   * downloads folder, where a second export would quietly arrive as
   * "library (1).bib".  The folder is remembered on the far side, so the next
   * export starts where the last one ended.  Cancelling is silent: the reader
   * changed their mind, nothing went wrong.
   */
  const exportAs = async (fmt: 'bib' | 'ris' | 'xml') => {
    try {
      const kind = fmt === 'bib' ? 'BibTeX' : fmt === 'ris' ? 'RIS' : 'EndNote XML'
      const text =
        fmt === 'bib' ? toBibtex(target) : fmt === 'ris' ? toRis(target) : toEndnoteXml(target)
      const r = await askSaveText(
        `library.${fmt}`, text, kind, fmt, t('导出为 {kind}', { kind })
      )
      // A native save dialog has no clock: its answer can land after the
      // tree went away. The chain's own lifetime rule applies to the three
      // plain exports too, not only to `leaveLibrary`.
      if (!runLife.current.mayReport() || !r) return
      if (r.error) setErr(saveTextFailure(r.error, t))
      else if (r.path) {
        flashBatch(
          t('已导出 {n} 条到 {path}', { n: target.length, path: r.path }),
          EXPORT_BIBLIOGRAPHY_MESSAGE_VISIBLE_MS
        )
      }
    } catch (e) {
      if (runLife.current.mayReport()) setErr(friendlyError(e, t('导出失败'), t))
    }
  }
  const exportBib = () => void exportAs('bib')
  const exportRis = () => void exportAs('ris')
  const exportEndnote = () => void exportAs('xml')

  /**
   * The notes, separately from the bibliography.
   *
   * They are the one thing in here with no other copy: Mendeley has no
   * endpoint for them, so they live in a local file the bibliography exporters
   * never read.  A library whose papers can all be exported but whose reading
   * cannot is not the library being in the reader's hands — the papers are
   * fetchable again and the reading is not.
   */
  const exportNotes = async () => {
    try {
      const withNotes = target.filter((d) => (noteMap[d.id] ?? '').trim())
      if (!withNotes.length) return
      const r = await askSaveText(
        'notes.md',
        toNotesMarkdown(withNotes, noteMap, t),
        t('笔记（Markdown）'),
        'md',
        t('导出为 {kind}', { kind: t('笔记（Markdown）') })
      )
      if (!runLife.current.mayReport() || !r) return
      if (r.error) setErr(saveTextFailure(r.error, t))
      else if (r.path) {
        flashBatch(
          t('已导出 {n} 条笔记到 {path}', { n: withNotes.length, path: r.path }),
          EXPORT_NOTES_MESSAGE_VISIBLE_MS
        )
      }
    } catch (e) {
      if (runLife.current.mayReport()) setErr(friendlyError(e, t('导出笔记失败'), t))
    }
  }
  /** The two id Sets belong to the notes and the highlights themselves.
   *  `target` changes identity on each keystroke; `noteMap` and `anns` do
   *  not. See `exportAvailability` for why the two menu items share one
   *  pass over the list instead of each walking it on their own. */
  const noteIds = useMemo(() => new Set(Object.keys(noteMap)), [noteMap])
  const annDocIds = useMemo(() => new Set(anns.map((a) => a.docId)), [anns])

  /**
   * The highlights, separately from the bibliography and from the notes.
   *
   * Mendeley keeps the rectangles of a highlight but not the words under
   * them, and the words are the part that cannot be fetched again: the shape
   * of a mark on page seven is worthless on its own.  So this reads the store
   * again at the moment of exporting rather than trusting the copy held for
   * the menu — the reader writes annotations without passing them back.
   *
   * Annotations whose paper has since gone from the library come along:
   * nothing else can reach them, and they are the most exposed thing here.
   */
  const exportAnnotations = async () => {
    try {
      const all = await raceWithTimeout(
        window.api.loadAnnotations(), IPC_STATUS_TIMEOUT_MS,
        () => unresponsiveIpcError(IPC_STATUS_TIMEOUT_MS)
      )
      if (!runLife.current.mayReport()) return
      const pickedIds = new Set(target.map((d) => d.id))
      const allIds = new Set(docs.map((d) => d.id))
      // `annotations:load` answers the whole local table across IPC. The main
      // process reads it through `annotationRowsFromRaw`, but an answer that
      // lost its shape on the way here would escape as a TypeError from
      // `.filter` with no export and no error banner. No rows is the honest
      // answer for a shape error, not a failed export. [推断]
      const rows = Array.isArray(all) ? all : []
      const picked = rows.filter((a) => pickedIds.has(a.docId) || !allIds.has(a.docId))
      if (!picked.length) return
      const r = await askSaveText(
        'annotations.md',
        toAnnotationsMarkdown(target, picked, docs, t),
        t('标注（Markdown）'),
        'md',
        t('导出为 {kind}', { kind: t('标注（Markdown）') })
      )
      if (!runLife.current.mayReport() || !r) return
      if (r.error) setErr(saveTextFailure(r.error, t))
      else if (r.path) {
        flashBatch(
          t('已导出 {n} 条标注到 {path}', { n: picked.length, path: r.path }),
          EXPORT_ANNOTATIONS_MESSAGE_VISIBLE_MS
        )
      }
    } catch (e) {
      if (runLife.current.mayReport()) setErr(friendlyError(e, t('导出标注失败'), t))
    }
  }
  /**
   * The way out, as one action.
   *
   * A program that lets you export four things one at a time has not really
   * answered "can I leave" — the reader has to know that those four things
   * exist, and that together they are everything.  So this writes all of them
   * into one folder with a note on top saying what is in it, including the two
   * parts no other program will import.
   *
   * The PDFs are the only part with a cost, so they are the only part asked
   * about, and the question carries the number: several thousand files can be
   * thirty gigabytes, and "do you want the PDFs too" without that figure is
   * not a question anybody can answer.
   */
  const leaveLibraryInner = async () => {
    if (!target.length) return
    // Same ceiling as the save dialog: this picker holds `leaveBusyRef`, so
    // a channel that never answers disabled 「带走整个库…」 for good with no
    // progress subscription and no line saying why.
    const dir = await userDialogAnswer(window.api.pickDir(t('把这一库放到哪个文件夹')))
    // choosing nothing is the reader changing their mind, not a failure
    if (!dir) return
    const withPdf = target.filter((d) => d.localPdf).map((d) => d.localPdf!)
    // The plan and the two fresh reads hold `leaveBusyRef` for their whole
    // wait. An unresponsive local channel used to leave the menu item
    // disabled for the rest of the session with no progress subscription
    // and no line saying why. Local timeouts get the neutral failure line.
    const plan = withPdf.length
      ? await raceWithTimeout(
        window.api.pdfPlan(withPdf), IPC_STATUS_TIMEOUT_MS,
        () => unresponsiveIpcError(IPC_STATUS_TIMEOUT_MS)
      )
      : { copies: [], bytes: 0, overflow: 0 }
    // The plan is bounded in the main process. Quoting an overflowing plan as
    // if it covered the whole library would be the same silent truncation the
    // file picker already learned to answer with a sentence and a next step.
    if (plan.overflow) {
      if (runLife.current.mayReport()) {
        setErr(t('一次最多规划 {n} 份 PDF，另外 {m} 份没能算进来，请分几次导出。', {
          n: withPdf.length - plan.overflow,
          m: plan.overflow
        }))
      }
      return
    }
    let copies: { from: string; to: string }[] = []
    if (plan.copies.length) {
      const go = await askConfirm({
        title: 'PDF 也复制一份？',
        body:
          '{n} 个文件，{size}。\n\n复制的是原件，库里那些不受影响。不复制也能走：PDF 本来就在你自己选的目录里，而书目、笔记和标注是只有这里有的东西。',
        vars: { n: plan.copies.length, size: humanBytes(plan.bytes) },
        ok: '复制',
        cancel: '只导出数据'
      })
      if (go) copies = plan.copies
    }
    // Two independent local reads; one round trip rather than two.
    const [fresh, freshNotes] = await Promise.all([
      raceWithTimeout(
        window.api.loadAnnotations(), IPC_STATUS_TIMEOUT_MS,
        () => unresponsiveIpcError(IPC_STATUS_TIMEOUT_MS)
      ),
      raceWithTimeout(
        window.api.loadNotes(), IPC_STATUS_TIMEOUT_MS,
        () => unresponsiveIpcError(IPC_STATUS_TIMEOUT_MS)
      )
    ])
    const allIds = new Set(docs.map((d) => d.id))
    const pickedIds = new Set(target.map((d) => d.id))
    // The same two local answers are typed on the IPC boundary but arrive as
    // unknown at runtime. Gate both before this export plan dereferences them.
    const anns: Annotation[] = Array.isArray(fresh) ? fresh : []
    const notes: Record<string, string> = freshNotes && typeof freshNotes === 'object' ? freshNotes : {}
    const annsOut = anns.filter((a) => pickedIds.has(a.docId) || !allIds.has(a.docId))
    const notesOut = target.filter((d) => (notes[d.id] ?? '').trim())
    const files = [
      { name: 'library.bib', text: toBibtex(target) },
      { name: 'library.ris', text: toRis(target) },
      { name: 'library.endnote.xml', text: toEndnoteXml(target) },
      { name: 'README.txt', text: toExitReadme({
        docs: target.length,
        notes: notesOut.length,
        anns: annsOut.length,
        pdfs: copies.length
      }, t) }
    ]
    if (notesOut.length) {
      files.push({ name: 'notes.md', text: toNotesMarkdown(notesOut, freshNotes, t) })
    }
    if (annsOut.length) {
      files.push({ name: 'annotations.md', text: toAnnotationsMarkdown(target, annsOut, docs, t) })
    }
    leaveProgress.current.reset()
    leaveProgress.current.accept({ done: 0, total: 0 })
    const off = window.api.onLeaveProgress((p) => {
      if (!runLife.current.mayReport()) return
      if (p.phase === 'files') showBatch(t('正在写入导出文件…'))
      else if (p.phase !== 'pdf') setLeaveRun(null)
      else if (leaveProgress.current.shouldPublish(p)) {
        setLeaveRun({ done: p.done, total: p.total })
      }
    })
    // A tree that went away between the picker and this line must not start a
    // copy at all. `install` removes the subscription it was just handed.
    if (!runLife.current.install(off)) return
    try {
      // The main invoke has to outlive a real export of thousands of PDFs
      // and still end: a lost channel otherwise holds `leaveBusy` for the
      // rest of the session with no progress and no way to stop or retry.
      // Local channels get the neutral failure line, not "check the network".
      const budgetMs = exportLeaveBudgetMs(copies.length)
      const r = await raceWithTimeout(
        window.api.leaveLibrary(dir, files, copies), budgetMs,
        () => unresponsiveIpcError(budgetMs)
      )
      // The main process keeps copying after this tree is gone; its answer
      // belongs to the disk, not to a window that cannot show it.
      if (!runLife.current.mayReport()) return
      if (r.error) {
        clearBatch()
        setErr(friendlyError(r.error, t('导出失败'), t))
      } else {
        // One flash call, whichever way the run ended. The duration is a
        // named budget with exactly one call site in this file.
        let line = t('已停止，复制了 {n} 份 PDF', { n: r.copied ?? 0 })
        if (!r.cancelled) {
          const bits = [t('{n} 篇', { n: target.length }), t('{n} 个文件', { n: files.length })]
          if (copies.length) bits.push(t('{n} 份 PDF', { n: r.copied ?? 0 }))
          // `failed` is a bounded sample; `failedTotal` is how many copies
          // really failed. Quoting the sample's length would understate it.
          const failed = shownSkipCount(r.failedTotal, r.failed?.length ?? 0)
          if (failed) bits.push(t('{n} 份失败', { n: failed }))
          line = t('已放到 {dir}：{bits}', { dir, bits: bits.join(' · ') })
        }
        flashBatch(line, EXPORT_LIBRARY_MESSAGE_VISIBLE_MS)
      }
    } finally {
      runLife.current.retire(off)
      if (runLife.current.mayReport()) {
        setLeaveRun(null)
        setLeaveStopping(false)
      }
    }
  }

  /** The dialog, the plan, the two re-reads and the copy are all awaits that
   *  can reject.  One boundary for all of them, so a broken export says so
   *  instead of leaving an unhandled rejection behind a silent button. */
  const leaveLibrary = async () => {
    // The menu item is disabled while this runs; the ref is the second line
    // of defence for a click already in flight, so a silent return is right.
    if (leaveBusyRef.current) return
    leaveBusyRef.current = true
    setLeaveBusy(true)
    try {
      await leaveLibraryInner()
    } catch (e) {
      if (runLife.current.mayReport()) {
        clearBatch()
        setErr(friendlyError(e, t('导出失败'), t))
      }
    } finally {
      leaveBusyRef.current = false
      if (runLife.current.mayReport()) setLeaveBusy(false)
    }
  }

  /** Whether the two menu items have anything to carry. One pass with an
   *  early exit, and no pass at all when both id Sets are empty: most
   *  libraries have neither notes nor highlights, and the old pair of
   *  `some` calls walked the whole filtered view twice on every character
   *  typed in the search box. */
  const { canExportNotes, canExportAnnotations } = useMemo(
    () => exportAvailability(target, noteIds, annDocIds),
    [target, noteIds, annDocIds]
  )

  return {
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
  }
}
