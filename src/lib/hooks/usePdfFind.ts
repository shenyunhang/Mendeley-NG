import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { FIND_QUERY_DEBOUNCE_MS } from '../timing'
import { modalOwnsKeys } from '../keyboardScope'
import { findWalkDelta } from '../compositionKey'
import { isCaptureEscapePress } from '../compositionKey'
import { isComposingKey } from '../compositionKey'
import { MIN_FIND_QUERY_LENGTH, normaliseQuery } from '../searchScope'
import type * as pdfjs from 'pdfjs-dist'
import type { MutableRefObject } from 'react'
import type { FindHit, TextRun } from '../pdfgeom'
import { findInPage } from '../pdffind'
import { BoundedPageTextCache, textRunChars } from '../pageTextCache'
import { shouldPublishFindHits } from '../findPublish'
import { createFindPublishBeat } from '../findPublishBeat'
import { appendFindHits } from '../findHitCap'
import { rememberRecentSearch } from '../recentSearches'
import { FIND_LANES, findWalkBatches, readFindBatch } from '../findLanes'
import { consumeOrderedBatches } from '../orderedBatchLanes'
import { FAILURE, ignoreFailure } from '../../../shared/failures'
import {
  answerBusy,
  answerHits,
  answerMatches,
  createFindScan,
  type FindScan,
  type ScanAnswer
} from '../findScan'

/** One stable empty list. Deriving `findHits` must not hand a new array to the
 *  keyboard listener and the DOM dataset effects on every render. */
const NO_HITS: FindHit[] = []

/**
 * Finding a word in the open paper.
 *
 * The word, the hits it came back with, which of them the caret is on, and
 * whether the box is open at all.  It hangs together because all of it is
 * about one question — where in this paper does that word appear — and none
 * of it is about zooming, paging, marking or the cloud.
 *
 * Two ways in, and they behave differently on purpose.  The reader typing in
 * the box is answered by jumping to the first hit.  A term that came from the
 * library search is *not* allowed to move the reader: a hit in the list
 * carries its own page and the reader is already on it, so only the caret is
 * placed, on the first hit of the page being read.  That is what `hitQuery`
 * is for, and it is why the scan runs even while the box is shut.
 */
export function usePdfFind(o: {
  pdf: pdfjs.PDFDocumentProxy | null
  numPages: number
  pageRef: MutableRefObject<number>
  /** Identifies the open document; a new one throws the text away. */
  docKey: string | undefined | null
  /** The word the library was searched for, marked on the paper. */
  hitQuery?: string
  /** The pane the keyboard shortcuts belong to. */
  paneRef: MutableRefObject<HTMLDivElement | null>
  /** Bring page `n` into view, in whichever mode is on. */
  onJump: (n: number) => void
}) {
  const { pdf, numPages, pageRef, hitQuery, paneRef } = o

  /** Which open document the answers belong to. Bumped during render, not in
   *  the doc effect below: the effect runs after a commit, and that commit is
   *  exactly the one that could draw an old paper's blue boxes on the new one
   *  when the library search term stayed the same. `hitQuery` re-applies the
   *  word in the same effect flush, so the old `answer` still matches its
   *  `question` for as long as the fresh scan is debounced. */
  const docEpoch = useRef(0)
  const docKeySeen = useRef(o.docKey)
  if (docKeySeen.current !== o.docKey) {
    docKeySeen.current = o.docKey
    docEpoch.current += 1
  }

  const [findOpen, setFindOpen] = useState(false)
  const [findQ, setFindQ] = useState('')
  /** The last few words looked for, kept per reading session and offered by
   *  the box's own native suggestion list. A term that took some finding is
   *  worth one press to find again — the library's search box already says
   *  so, and the reader's own Ctrl+F box was the one place that forgot the
   *  word as soon as Escape closed it. `rememberRecentSearch` is the same
   *  bounded, case-insensitive, settled-term rule, so a phrase pasted into
   *  the find bar cannot turn the dropdown into a second result list. */
  const [findRecent, setFindRecent] = useState<string[]>([])
  /** `closeFind` is a stable callback used by the window keydown listener;
   *  it reads the word through a ref rather than taking `findQ` into its
   *  dependencies and reinstalling the listener on every keystroke. */
  const findTerm = useRef('')
  findTerm.current = findQ
  const [answer, setAnswer] = useState<ScanAnswer<string, FindHit> | null>(null)
  const [findAt, setFindAt] = useState(0)

  /** Text runs of the recently read pages, so a second query usually does
   *  not ask pdf.js for the same page twice. Bounded by page count and by
   *  characters: a full-book Map kept every run of a thousand-page PDF in
   *  the renderer until the paper changed. Thrown away on a document change. */
  const textCache = useRef<BoundedPageTextCache<TextRun[]> | null>(null)
  const findInput = useRef<HTMLInputElement>(null)

  /** The word the answer belongs to. The scan and this key must use the same
   *  one normalisation rule, or an answer would never match its own word. */
  const key = normaliseQuery(findQ)
  const findHits = answerHits(answer, key, docEpoch.current) ?? NO_HITS
  const findBusy = answerBusy(answer, key, docEpoch.current)
  /** The 250ms debounce is a pending question, not an empty answer. Until
   *  the scan starts, `answer` still belongs to the previous word, so neither
   *  busy nor "no matches" is honest; showing the latter made every typed
   *  character flash a wrong result before the spinner appeared. */
  const findPending =
    key.length >= MIN_FIND_QUERY_LENGTH && !answerMatches(answer, key, docEpoch.current)

  /** Built once, like `useUndo`'s stack: a scan is started from an effect and
   *  outlives it, so the controller must not close over a stale render. */
  const scan = useRef<FindScan<string, FindHit> | null>(null)
  const finishRef = useRef<(_q: string, _hits: FindHit[]) => void>(() => {})
  if (scan.current === null) {
    scan.current = createFindScan<string, FindHit>(setAnswer, (q, hits) =>
      finishRef.current(q, hits)
    )
  }

  useEffect(() => {
    const cache = new BoundedPageTextCache<TextRun[]>(textRunChars)
    textCache.current = cache
    scan.current?.cancel()
    setAnswer(null)
    // Changing the paper closes the bar too, but the word is still worth
    // keeping: the same term often has to be checked in the next paper.
    // `closeFind` already returns the caret to the pane when it unmounts a
    // focused input; this is the second path that unmounts it. Without the
    // same rule, changing a paper while the find box had focus dropped the
    // caret on <body> and Space / PageDown / Home / End stopped answering
    // until the reader clicked the page again. Only move focus when the find
    // box itself owned it, exactly as `closeFind` does.
    const returning = !!paneRef.current && findInput.current === document.activeElement
    setFindRecent((prev) => rememberRecentSearch(prev, findTerm.current))
    // 词 ref 必须与 setFindQ 同一轮推进：被动 effect 的清理发生在提交之后，
    // 防抖计时器可能在这之前到期。只让手动改词更新它，关框和换论文这两条
    // 原始 setter 路径就会用旧词重新起一次扫描并把刚关掉的框弹回来。
    findTerm.current = ''
    setFindQ('')
    setFindAt(0)
    setFindOpen(false)
    if (returning) paneRef.current?.focus()
    return () => {
      cache.retire()
      textCache.current = null
    }
  }, [o.docKey])

  /**
   * Whether the marks now on the page were put there by the search term below
   * rather than by the reader opening find and typing.
   *
   * It decides two things: whether the scan runs while the find box is shut,
   * and whether dropping the term is allowed to take the marks with it — a
   * find the reader asked for is theirs, and this must not wipe it.
   */
  const queryDriven = useRef(false)

  // 只在输入框改词时接管。不能等 effect 清理：旧扫描可能先返回，
  // 同一批更新里的 hitQuery 清空也必须看到查找已由用户接管。
  const setManualFindQ = useCallback<typeof setFindQ>((next) => {
    const value = typeof next === 'function' ? next(findTerm.current) : next
    if (value === findTerm.current) return
    scan.current?.cancel()
    queryDriven.current = false
    findTerm.current = value
    setFindQ(value)
  }, [])

  /** Shutting the box takes its marks with it: an blue box left on the page
   *  with nothing saying which word it belongs to is worse than none.
   *
   *  The cancel matters as much as the clearing. A scan still walking the
   *  pages used to survive this and, on its last page, call `setFindOpen(true)`
   *  — the box the reader had just closed popped back open with the old
   *  word's marks. */
  const closeFind = useCallback(() => {
    scan.current?.cancel()
    queryDriven.current = false
    // The bar lives inside the pane whose keydown handler owns the paging
    // shortcuts. Closing unmounts the focused input, so the caret used to
    // fall to <body> and Space / PageDown / Home / End stopped answering
    // until the reader clicked the page again. Only take focus back when
    // the find box itself owned it: Escape pressed over the article, or a
    // note box that happens to be focused, must not be moved.
    const returning = !!paneRef.current && findInput.current === document.activeElement
    setFindRecent((prev) => rememberRecentSearch(prev, findTerm.current))
    // 词 ref 必须与 setFindQ 同一轮推进：被动 effect 的清理发生在提交之后，
    // 防抖计时器可能在这之前到期。只让手动改词更新它，关框和换论文这两条
    // 原始 setter 路径就会用旧词重新起一次扫描并把刚关掉的框弹回来。
    findTerm.current = ''
    setFindQ('')
    setFindAt(0)
    setFindOpen(false)
    if (returning) paneRef.current?.focus()
  }, [paneRef])

  /**
   * The word the library was searched for, marked on the paper.
   *
   * A hit in the list is a claim about the paper, and the paper is where the
   * reader has to be able to check it: without this, finding the word again
   * inside a thirty-page PDF is exactly the work the search was meant to save.
   * It is the same scan the find box runs, so there is still only one of them
   * and only one cache of page text.
   *
   * The box itself is opened by the scan, not here, and only when the word is
   * actually in *this* paper.  A term can match a title, an author or a tag
   * and appear nowhere in the text, and a box announcing no matches on every
   * click is worse than no box.
   */
  useEffect(() => {
    const raw = (hitQuery ?? '').trim()
    const q = normaliseQuery(raw)
    if (q.length < MIN_FIND_QUERY_LENGTH) {
      if (!queryDriven.current) return
      closeFind()
      return
    }
    queryDriven.current = true
    // The box shows what the reader searched for; the scan compares the
    // normalised form, which is what `key` and `needle` agree on. Move the
    // term ref in the same turn so a debounce timer belonging to the old
    // word cannot start its walk before this effect's cleanup runs.
    findTerm.current = raw
    setFindQ(raw)
  }, [hitQuery, o.docKey, closeFind])

  /** Bring hit `i` on screen.  Takes the list explicitly so a scan can jump to
   *  its first hit before that list has reached React state. */
  const gotoHit = (i: number, list?: FindHit[]) => {
    const l = list ?? findHits
    if (!l.length) return
    const at = ((i % l.length) + l.length) % l.length
    setFindAt(at)
    const h = l[at]
    // the column has to be moved as well; the page box alone only labels the
    // page, it does not bring it into view
    o.onJump(h.page)
  }

  /** The last page of a walk decides whether the bar opens.  It lives in a ref
   *  because the controller is built once, while the page being read and the
   *  jump function belong to the current render. */
  finishRef.current = (_q, hits) => {
    if (!hits.length) return
    setFindOpen(true)
    // A term from the library search must not move the reader: a hit in the
    // list carries its own page, and the reader is already on it.  Only the
    // caret is placed, on the first hit of the page being read, so that the
    // count and the ↑ ↓ mean something from where the reader is standing.
    if (queryDriven.current) {
      const onThis = hits.findIndex((h) => h.page === pageRef.current)
      setFindAt(onThis >= 0 ? onThis : 0)
      return
    }
    gotoHit(0, hits)
  }

  /**
   * Walk every page.  Hits are published a screenful at a time rather than at
   * the end, so a long paper reports its first matches while the rest is still
   * being read, without copying the whole accumulated list on every hit and
   * re-rendering the column that holds it.  Every publish and the final
   * `finish` go through the scan handle, so a word that has been replaced
   * cannot write again.
   *
   * One screenful of pages is read on `FIND_LANES` lanes instead of one page
   * at a time: a hundred-page paper used to queue a hundred worker round
   * trips end to end. The batch boundary is the same one
   * `shouldPublishFindHits` already uses, and the results are folded back in
   * page order, so the caret, the count and the incremental answer are exactly
   * what the sequential walk gave — only earlier. Two screenfuls are now read
   * ahead of the publishing loop (`consumeOrderedBatches`), but a batch that
   * answers first still waits for its turn, so `publish` keeps the same
   * ascending rhythm and the first hits are not held back by the last page.
   */
  const epoch = docEpoch.current
  const runFind = useCallback(
    async (q: string) => {
      // 同一批的后续页可能在换文档后才分到通道，整次扫描只用启动时的缓存。
      const cache = textCache.current
      if (!cache || epoch !== docEpoch.current) return
      const needle = normaliseQuery(q)
      if (!pdf || needle.length < MIN_FIND_QUERY_LENGTH) {
        // No state write: the word in the box is now too short for the old
        // answer to match, which is already an empty, non-busy view.
        scan.current?.cancel()
        setFindAt(0)
        return
      }
      const s = scan.current!.start(needle, docEpoch.current)
      const all: FindHit[] = []
      const beat = createFindPublishBeat()
      let openedBar = false
      await consumeOrderedBatches(
        findWalkBatches(numPages),
        () => s.alive(),
        (batch) => readFindBatch(
          batch,
          (n) => findInPage(pdf, cache, n, needle),
          FIND_LANES
        ),
        (batch, rows) => {
          // `alive` cannot cancel the batch already in flight, so check again
          // before any of its answers reach React.
          if (!s.alive()) return true
          batch.forEach((n, i) => {
            const hits = rows[i]
            if (!hits?.length) return
            // The walk still visits every page, but the answer it holds,
            // copies and draws stops at one named ceiling.
            appendFindHits(all, hits)
            beat.note(hits.length)
            // The marks are on the page now. Waiting for the last page to
            // open the bar left blue highlights with nothing naming their
            // word for as long as a hundred-page walk takes — the very thing
            // the bar exists to prevent. The first hit already proves the
            // word is in *this* paper, which was the only reason to wait: a
            // library term that matches only a title never gets here.
            if (queryDriven.current && !openedBar) {
              openedBar = true
              setFindOpen(true)
            }
            // `finish` owns the last page's answer, so publishing it too
            // would be one render for nothing. A boundary with no new hit
            // since the last one has the same answer as the screen already.
            if (beat.shouldPublish(shouldPublishFindHits(n, numPages))) s.publish([...all])
          })
          return false
        }
      )
      if (!s.alive()) return
      s.finish(all)
    },
    [pdf, numPages, epoch]
  )

  // a query is worth a scan once the typing pauses; the named debounce is long enough that
  // a four-character word costs one scan rather than four.  The box being shut
  // does not stop it when the term came from the library search: that scan is
  // what puts the marks on the page, and it opens the box itself if there is
  // something to report.
  useEffect(() => {
    if (!findOpen && !queryDriven.current) return
    // `runFind` is async and its own derived chain can reject: `readFindBatch`
    // only names the failure of one page, not a `consume` callback, a publish
    // or a cache write. A bare async timer callback used to turn that into a
    // global unhandled rejection and a misleading "an action did not finish"
    // banner, with the find bar left mid-scan. Name the swallowed failure and
    // retire the walk so its terminal state cannot be forgotten.
    const t = setTimeout(() => {
      // 改词后、清理前到期的旧计时器还没有可取消的扫描句柄。
      if (findTerm.current !== findQ) return
      void runFind(findQ).catch((e) => {
        ignoreFailure(FAILURE.findScanOptional, e)
        scan.current?.cancel()
      })
    }, FIND_QUERY_DEBOUNCE_MS)
    return () => {
      clearTimeout(t)
      // Clearing the timer only stops a scan that has not started.  One that
      // is already walking the pages has to be invalidated too: otherwise it
      // keeps publishing the old word's hits during that pause and, on its
      // last page, opens the bar for a word no longer in the box.
      scan.current?.cancel()
    }
    // `findOpen` is left out on purpose.  The scan is what opens the box when
    // the term came from the library search, so having the box's own state in
    // here would start a second walk of every page the moment the first one
    // finished.  What starts a scan is a new term or a new document, both of
    // which arrive through `findQ` and `runFind`.
  }, [findQ, runFind])

  // The keyboard listener reaches the jump and the current hit through refs,
  // so publishing a page of results does not detach and reattach a capturing
  // window listener mid-keystroke. Capture is what lets this pane claim Ctrl+F
  // before the library's own window listener; a gap during that rebinding is
  // a gap in key ownership.
  const gotoRef = useRef(gotoHit)
  gotoRef.current = gotoHit
  const findAtRef = useRef(findAt)
  findAtRef.current = findAt

  /** Focusing the box is deferred one frame, so it can outlive the keydown
   *  effect that scheduled it.  Keep the id and cancel it on unmount rather
   *  than letting a callback land after the pane is gone. */
  const focusFrame = useRef<number | null>(null)
  useEffect(() => () => {
    if (focusFrame.current !== null) cancelAnimationFrame(focusFrame.current)
    // 缓存由文档 effect 回收，卸载时还要停止继续派发批次。
    scan.current?.cancel()
  }, [])

  useEffect(() => {
    const h = (e: KeyboardEvent) => {
      // A document without a local PDF (or one that failed to open) returns
      // before the pane is mounted, and the find bar lives after that return.
      // With no pane there is nothing to find in, so the global shortcuts
      // must stay with the library instead of being swallowed here.
      if (!paneRef.current) return
      // Capture runs before the window's bubble handler, so the modal
      // boundary has to be repeated here: with the find bar open, Ctrl+F
      // over a settings dialog used to move the caret behind the veil, and
      // Esc used to close the find bar instead of the dialog.
      if (modalOwnsKeys(document)) return
      const t = e.target as HTMLElement | null
      const typing =
        !!t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || !!t.isContentEditable)
      const mine = !!t && paneRef.current.contains(t)

      if ((e.ctrlKey || e.metaKey) && (e.key === 'f' || e.key === 'F')) {
        // An IME composition owns this press.
        if (isComposingKey(e)) return
        // A held Ctrl+F would re-arm the focus frame on every repeat and
        // re-select the box the reader has started typing into.
        if (e.repeat) {
          e.preventDefault()
          return
        }
        // The library search owns Ctrl+F only while the caret is in it.  While
        // the user is reading, the same key has to mean "find in this PDF",
        // which is what every other reader does.  A press over the list, the
        // sidebar or the toolbar is not reading the PDF: leave it to App.
        if (typing && !mine) return
        if (!mine && !findOpen) return
        e.preventDefault()
        e.stopPropagation()
        setFindOpen(true)
        if (focusFrame.current !== null) cancelAnimationFrame(focusFrame.current)
        focusFrame.current = requestAnimationFrame(() => {
          focusFrame.current = null
          findInput.current?.focus()
          findInput.current?.select()
        })
        return
      }
      if (!findOpen) return
      if (isCaptureEscapePress(e)) {
        e.preventDefault()
        e.stopPropagation()
        closeFind()
        return
      }
      // Only the find box answers Enter: the note box has its own meaning for
      // it, and swallowing that would silently stop notes from saving. F3
      // belongs to this pane, not to another pane's search box, and an IME
      // composition owns both keys until the candidate is finished.
      const delta = findWalkDelta({
        key: e.key,
        isComposing: e.isComposing,
        keyCode: e.keyCode,
        shiftKey: e.shiftKey,
        targetIsFindInput: t === findInput.current,
        targetIsMine: mine
      })
      if (delta !== null) {
        e.preventDefault()
        gotoRef.current(findAtRef.current + delta)
      }
    }
    // Capture, because App installs the library-wide Ctrl+F on window first and
    // a bubble listener would always run after it.
    window.addEventListener('keydown', h, true)
    return () => window.removeEventListener('keydown', h, true)
  }, [findOpen, closeFind])

  // exposed so the smoke run can assert on a hit count without screenshotting.
  // The page count is the one that says the whole file was walked: a mark on
  // the page being read is what a single-page scan would leave too.
  /** F3 walks the caret, not the answer. Counting distinct pages on every
   *  next-hit press used to re-map and re-Set every hit in a long paper just
   *  to rewrite a dataset value that had not changed. */
  const findPageCount = useMemo(
    () => new Set(findHits.map((h) => h.page)).size,
    [findHits]
  )
  useEffect(() => {
    const d = document.documentElement.dataset
    d.findHits = String(findHits.length)
    d.findPages = String(findPageCount)
    d.findPage = findHits.length ? String(findHits[findAt]?.page ?? '') : ''
    // These three keys live on <html>, outside the pane React unmounts. The
    // `docKey` cleanup below does not touch them, so closing the reader used
    // to leave the previous paper's hit counts on the document element for
    // the next paper's smoke assertions and diagnostics to read.
    return () => {
      delete d.findHits
      delete d.findPages
      delete d.findPage
    }
  }, [findHits, findAt, findPageCount])

  return {
    findOpen,
    setFindOpen,
    findQ,
    setFindQ: setManualFindQ,
    findRecent,
    findHits,
    findAt,
    setFindAt,
    findBusy,
    findPending,
    findInput,
    closeFind,
    gotoHit,
    runFind
  }
}
