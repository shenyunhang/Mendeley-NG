import { clampToRange } from '../../shared/clamp'
import { walkPageCount } from '../../shared/readingPage'
import { destinationPageOf } from '../../shared/readingPage'
import { pdfFontOptionsFromUrl } from '../../shared/pdfFontOptions'
import { boundedSkipSampleName } from '../../shared/skipSample'
import { ignoreFailure, reportFailure, FAILURE } from '../../shared/failures'
import {
  memo,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode
} from 'react'
import * as pdfjs from 'pdfjs-dist'
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url'
import type { Annotation, Doc } from '../../shared/types'
import {
  DEFAULT_HIGHLIGHT_COLOR,
  annotationDotColor,
  FIT_PAD,
  PALETTE,
  PGAP,
  SCROLLBAR,
  bitmapKey,
  clampScale,
  flattenOutline,
  type FindHit,
  type OutlineNode,
  type OutlineRow,
  type Rect,
  type Size,
  type ZoomMode
} from '../lib/pdfgeom'
import { PrefetchCache } from '../lib/pdfcache'
import { BITMAP_CACHE_MAX_BYTES, bitmapBytes } from '../lib/bitmapBudget'
import { destroyLoadingTask } from '../lib/pdfTaskCleanup'
import { shouldCommitOnEnter } from '../lib/compositionKey'
import { isComposingKey } from '../lib/compositionKey'
import { isSingleEscapePress } from '../lib/compositionKey'
import { noteForSelection, pendingNoteFlush, type NoteDraft } from '../lib/annotationNote'
import { bitmapPixelSize, devicePixelRatioOrOne, viewportDrawingAllowed } from '../lib/bitmapPixelSize'
import { COLUMN_FIT_GRACE_MS, IPC_PDF_DOWNLOAD_TIMEOUT_MS, IPC_STATUS_TIMEOUT_MS, READING_POSITION_PERSIST_DEBOUNCE_MS } from '../lib/timing'
import { raceWithTimeout, unresponsiveIpcError } from '../lib/ipcTimeout'
import { userDialogAnswer } from '../lib/dialogAnswer'
import { selectionRects, textInRect } from '../lib/pdfsel'
import { drawTextLayer } from '../lib/pdftext'
import { findLayerRects } from '../lib/pdfFindLayer'
import { shouldMeasureFindLayer } from '../lib/findLayerMeasure'
import { createRenderGeneration, stillRender } from '../lib/renderGeneration'
import { createFrameSchedule } from '../lib/frameSchedule'
import { createZoomWheelSchedule, zoomWheelFactor, ZOOM_WHEEL_FRAME_MS } from '../lib/zoomWheelSchedule'
import { dragRectFor } from '../lib/dragRect'
import { createRefRegistry, type RefRegistry } from '../lib/refRegistry'
import { continuousPageBox, measuredSizeAllowed, measuredSizeCount, sameContinuousPage } from '../lib/continuousPageFacts'
import type { LinkBox } from '../lib/pdflinks'
import { firstPage, nextPage, pagingKey, remainingCount, shownLimit } from '../lib/resultPaging'
import { findCountLine as answerFindCountLine } from '../lib/findHitCap'
import ResultCapHint from './ResultCapHint'
import { SIZE_MEASURE_BATCH, useContinuousPages } from '../lib/hooks/useContinuousPages'
import { SIZE_BATCH_LANES, pageGroupBatches, runBatchLanes } from '../lib/batchLanes'
import { pageInWindow } from '../lib/pageWindow'
import { pageNumbers } from '../lib/pageNumbers'
import { annotationPages } from '../lib/annotationPages'
import {
  overlayHitBounds,
  overlayHitKey,
  overlayHitLabel,
  overlayHitStyle,
  sameOverlayHit,
  type OverlayHitFacts
} from '../lib/annotationOverlay'
import { isActivationKey } from '../lib/keyboardScope'
import {
  columnFitCandidates,
  fitScaleFor,
  fitScaleForColumn,
  shouldCommitColumnFit
} from '../lib/pdfFit'
import { usePdfFind } from '../lib/hooks/usePdfFind'
import { usePdfLinks } from '../lib/hooks/usePdfLinks'
import { usePdfRefs } from '../lib/hooks/usePdfRefs'
import { usePdfAnnotations } from '../lib/hooks/usePdfAnnotations'
import { useCiteCard } from '../lib/hooks/useCiteCard'
import {
  citeHotspotKey,
  createCiteTapController,
  type CiteTapController
} from '../lib/citeTap'
import { citeCardCopyText } from '../lib/citeCardText'
import CopyValueButton from './CopyValueButton'
import { createDocumentScope } from '../lib/documentScope'
import { boundedPdfPageRead } from '../lib/pdfPageCeiling'
import { boundedPageSize } from '../lib/pageSizeCeiling'
import { boundedRenderTask, isRenderCancelled } from '../lib/renderTaskCeiling'
import { mergeMeasuredSizes } from '../lib/continuousPaintAnswer'
import { measuredSizeBatch } from '../lib/measuredSizeBatch'
import { MIN_FIND_QUERY_LENGTH } from '../lib/searchScope'
import { paneAccessibleKeys, panePageForKey } from '../lib/readerKeyNavigation'
import { classifyActionFailure, describeActionFailure, failureDetail, friendlyError } from '../lib/actionFailure'
import { localAckAnswer, runBoundAcknowledgedAction } from '../lib/localAckAnswer'
import { createClipboardGate } from '../lib/clipboardGate'
import { createPressClaim } from '../lib/pressClaim'
import { useI18n } from '../lib/i18nContext'
import { atInputCap, clipInputText, inputCapMessage } from '../lib/inputCeiling'
import { MAX_NOTE_TEXT, MAX_SEARCH_QUERY } from '../../shared/ipcInputCaps'
import { SHORTCUT_ACCESSIBLE_KEYS } from '../lib/shortcutHelp'
import type { CiteMark } from '../lib/pdfrefs'

pdfjs.GlobalWorkerOptions.workerSrc = workerUrl

/** The page box is a narrow control in a fixed bar. `inputMode` only asks a
 *  soft keyboard for digits; a desktop paste of any length still reached the
 *  controlled `pageDraft` and scrolled a long string inside that box. Ten
 *  characters cover any page count a PDF can really have; commit overwrites
 *  the draft with the clamped page anyway. */
const PAGE_DRAFT_CAP = 10

/** The reader bar's mode hint.  One wording for both the visible text and its
 *  tooltip, so a squeezed bar cannot show one sentence and offer another.
 *  The count is a placeholder now: the sentence is a dictionary key, so an
 *  English reader does not get a Chinese hint on the most used bar in the
 *  app, and the two renderings still come from one source. */
/** One stable empty answer for the pages of a continuous scroll that carry
 *  no marks, so the memoised reader does not allocate per page. */
const NO_PAGE_ANNOTATIONS: Annotation[] = []
/** The same answer for a page whose text layer was never measured. */
const NO_FIND_RECTS: Rect[] = []

function readerHint(marking: boolean): string {
  return marking
    ? '拖选即高亮 · 本页 {n} 条'
    : '拖选即选中文字，可以复制 · 本页 {n} 条标注'
}

/** One highlight rectangle, shared by the single page and the continuous
 *  column. `rectsFor` builds fresh rect objects for cloud positions on every
 *  render, so the comparator answers by value: a scroll, a zoom, a note
 *  draft keystroke or a selection change no longer rebuilds every mark on
 *  the page. The delegate is a stable live-ref wrapper. */
const OverlayHit = memo(function OverlayHit({
  id,
  rect,
  note,
  color,
  selected,
  highlightLabel,
  onSelect
}: OverlayHitFacts) {
  const label = overlayHitLabel(note, highlightLabel)
  return (
    <div
      className="ann-hit"
      title={label}
      role="button"
      tabIndex={0}
      aria-label={label}
      aria-pressed={selected}
      onClick={() => onSelect(id)}
      onKeyDown={(e) => {
        if (isActivationKey(e)) {
          e.preventDefault()
          // The reader pane answers Space as "next page" on any key it sees
          // bubbling up from a div. Selecting a highlight must not also turn
          // the page out from under the note box that just opened.
          e.stopPropagation()
          onSelect(id)
        }
      }}
      style={overlayHitStyle(rect, color, selected)}
    />
  )
}, sameOverlayHit)

/** Everything one mounted wrapper needs from the render that produced it.
 *  The reader builds one plain bundle per render, so a mounted row always
 *  reads the current answers; the row boundary decides which rows are worth
 *  asking at all. */
interface ContinuousPageContent {
  findMarks: (n: number) => ReactNode
  linkMarks: (n: number) => ReactNode
  citeMarks: (n: number) => ReactNode
  overlayHit: (a: Annotation, r: Rect, index: number) => ReactNode
  rectsFor: (a: Annotation, page: number) => Rect[]
  rubberBand: (d: Rect) => ReactNode
  annsByPageNumber: Map<number, Annotation[]>
  drag: Rect | null
  dragPage: React.MutableRefObject<number | null>
  canvas: RefRegistry<number, HTMLCanvasElement>
  layer: RefRegistry<number, HTMLDivElement>
  onDown: (e: React.PointerEvent) => void
  onMove: (e: React.PointerEvent) => void
  onUp: (e: React.PointerEvent) => void
  onCancel: (e: React.PointerEvent) => void
}

/** One wrapper per page of the continuous column. A long paper has hundreds
 *  of them; React's own prop check is not enough because the content bundle
 *  is new on every render of the reader, so the shared comparator ignores it
 *  for the rows that own nothing. The DOM shape is unchanged: the observer,
 *  the scroll geometry and the smoke run all read the same boxes. */
const ContinuousPage = memo(function ContinuousPage({
  n,
  h,
  w,
  marking,
  mounted,
  content
}: {
  n: number
  h: number
  w: number
  marking: boolean
  mounted: boolean
  content: ContinuousPageContent
}) {
  return (
    <div
      className={marking ? 'pg-wrap marking' : 'pg-wrap'}
      data-page={n}
      style={{ height: h ? h + PGAP : undefined, width: w || undefined }}
      onPointerDown={content.onDown}
      onPointerMove={content.onMove}
      onPointerUp={content.onUp}
      onPointerCancel={content.onCancel}
    >
      <div className="pg-box" style={{ width: w || undefined, height: h || undefined }}>
        {mounted && (
          <>
            <canvas ref={content.canvas.callbackFor(n)} style={{ display: 'block' }} />
            {(content.annsByPageNumber.get(n) ?? NO_PAGE_ANNOTATIONS).map((a) =>
              content.rectsFor(a, n).map((r, i) => content.overlayHit(a, r, i))
            )}
            {content.findMarks(n)}
            {content.drag && content.dragPage.current === n && content.rubberBand(content.drag)}
            <div className="tx-layer" ref={content.layer.callbackFor(n)} />
            {content.linkMarks(n)}
            {content.citeMarks(n)}
          </>
        )}
      </div>
    </div>
  )
}, sameContinuousPage)

/** The reader owns a pdf.js document, a canvas per visible page, a find
 *  index and three overlay layers. App re-renders for a search keystroke, a
 *  sync status push, a flash message or a selection change; none of those
 *  change the paper being read. Without memo every one of them re-runs the
 *  reader's hooks and rebuilds its overlays, which is the single largest
 *  source of avoidable work on the main thread. */
export default memo(function PdfViewer({
  doc,
  continuous,
  onToggleContinuous,
  onLocalPdf,
  jumpTo,
  hitQuery,
  refDoc,
  linkDoc,
  linkVersion,
  onOpenDoc,
  onOpenSettings,
  confirm
}: {
  doc: Doc
  /** The window's remembered reading habit, owned by useConfig. */
  continuous: boolean
  onToggleContinuous: () => void
  onLocalPdf?: (docId: string, p: string) => void
  /** Open at this page.  The nonce is what makes a second jump to the same
   *  page on the same document possible, e.g. two hits on page 3. */
  jumpTo?: { page: number; nonce: number } | null
  /** The word the library was searched for, to be marked on the paper.  See
   *  the effect that watches it for why it is marked rather than looked up. */
  hitQuery?: string
  /** The library's own copy of a reference, or null.  Asked for when a
   *  citation is hovered and not before, so a library of several thousand
   *  papers is not walked on every page. */
  refDoc?: (entry: string) => Doc | null
  /** The library's own copy of whatever a link points at, or null.  Asked for
   *  once per link, when the page carrying it is read: a link that points at
   *  a paper already on the shelf is a paper to open here, and not a reason
   *  to leave for a landing page in a browser. */
  linkDoc?: (url: string) => Doc | null
  /** Content version of the identifier index behind `linkDoc`. The function
   *  itself is stable; this number changes only when the answers change. */
  linkVersion?: number
  /** Open another paper in place of this one. */
  onOpenDoc?: (id: string) => void
  /** The no-PDF well tells the reader to put the file in the PDF directory
   *  and re-pick it in settings. That sentence used to be the only way out
   *  of a branch with no press surface at all. This is the app's own stable
   *  settings toggle, so handing it to the memoised reader costs no render. */
  onOpenSettings: () => void
  /** The app's one confirmation box.  Deleting an annotation is the only
   *  destructive thing in here, and it has no way back. */
  confirm: (req: {
    title: string
    body?: string
    ok?: string
    vars?: Record<string, string | number>
  }) => Promise<boolean>
}) {
  const t = useI18n()
  /** The open and render effects are keyed to the paper and the render, not
   *  to the language. A failure that arrives while those effects are in flight
   *  must still be described in the language on screen at the time it lands;
   *  adding `t` to either dependency array would re-open the PDF and redraw
   *  the page just because the reader switched language. Same ref the shell
   *  uses for its installed-once async answers. */
  const translatorRef = useRef(t)
  translatorRef.current = t
  /** Two boxes in here used to feed a full-document scan and a local write
   *  door without knowing their caps. Both sentences come from the same
   *  dictionary key the other capped boxes use. */
  const capMessages = useMemo(
    () => ({
      find: inputCapMessage(t, t('这段内容'), MAX_SEARCH_QUERY),
      note: inputCapMessage(t, t('这段内容'), MAX_NOTE_TEXT)
    }),
    [t]
  )
  const findCapMessage = capMessages.find
  const noteCapMessage = capMessages.note
  /** Every deferred scroll or focus in here is a frame that belongs to this
   *  component.  Closing the reader while one is queued used to let it run
   *  against refs that no longer point at a mounted pane. */
  const frameIds = useRef<number[]>([])
  const scheduleFrame = useCallback((fn: () => void) => {
    const id = requestAnimationFrame(() => {
      frameIds.current = frameIds.current.filter((x) => x !== id)
      fn()
    })
    frameIds.current.push(id)
  }, [])
  useEffect(() => () => {
    for (const id of frameIds.current) cancelAnimationFrame(id)
    frameIds.current = []
  }, [])

  /** The rubber band is pure visual feedback. Chromium can deliver a hundred
   *  `mousemove` events a second, and each `setDrag` used to re-render the
   *  whole reader — page column, find marks and every annotation overlay —
   *  for one rectangle. Remember the latest point and publish once per frame. */
  const dragNext = useRef<Rect | null>(null)
  const dragFrames = useMemo(
    () => createFrameSchedule(requestAnimationFrame, cancelAnimationFrame, () => {
      const next = dragNext.current
      if (next) setDrag(next)
    }),
    []
  )
  useEffect(() => () => dragFrames.dispose(), [dragFrames])

  const [loaded, setLoaded] = useState<{
    identity: string
    pdf: pdfjs.PDFDocumentProxy
    numPages: number
  } | null>(null)
  const [page, setPage] = useState(1)
  /** What the page box shows while it is being typed in. The page itself is
   *  a clamped number: writing "123" into a controlled number used to fire
   *  three full pdf.js renders, three reading-position writes and three
   *  scrolls, and a cleared or "0" intermediate state was impossible. */
  const [pageDraft, setPageDraft] = useState('1')
  useEffect(() => setPageDraft(String(page)), [page])
  const [scale, setScale] = useState(1.3)
  const [zoomMode, setZoomMode] = useState<ZoomMode>('fit-width')
  const [tick, setTick] = useState(0)
  const [outline, setOutline] = useState<OutlineRow[] | null>(null)
  const [side, setSide] = useState<'none' | 'outline' | 'anns'>('none')
  /**
   * Whether dragging over a page draws a highlight.
   *
   * It is off until asked for.  A tool that is always on turns every drag
   * across a page into a mark on it, so the ordinary act of selecting a
   * sentence to copy leaves a blue box behind — and the reader has no way
   * to know it happened until the page is full of them.
   *
   * It is deliberately not remembered, unlike continuous scrolling.  A
   * reading habit is worth carrying across sessions; a drawing tool is not,
   * and one left switched on quietly undoes the default this restores.
   */
  const [marking, setMarking] = useState(false)
  const [err, setErr] = useState<string | null>(null)
  const [drag, setDrag] = useState<Rect | null>(null)
  const [sizes, setSizes] = useState<Record<number, Size>>({})
  /** The text layer is painted asynchronously. Find boxes are measured from
   *  that DOM, so a page turn has to re-render once it lands or the old page's
   *  boxes stay on the new one. */
  const [, setTextLayerReady] = useState(0)
  /** What is typed into the note box, tagged with the annotation it belongs
   *  to.  A bare string used to be reset in only two of the places that
   *  change the selection: drawing a new highlight selects it without
   *  touching the box, so A's note sat there and Enter wrote it onto B.
   *  Deriving the shown value from `sel` makes every setter correct at once. */
  const [noteDraft, setNoteDraft] = useState<NoteDraft | null>(null)
  /** The box is unmounted whenever the selection changes, and React does not
   *  fire focusout on an unmounted input. These refs let the exit path flush
   *  the last draft to its own annotation without re-running an effect on
   *  every keystroke. `noteDirty` is false once Enter or blur has written. */
  const noteDraftRef = useRef(noteDraft)
  noteDraftRef.current = noteDraft
  const noteSelectionRef = useRef<{ id: string; note?: string | null } | null>(null)
  const noteDirty = useRef(false)
  const saveNoteRef = useRef<(id: string, text: string) => Promise<void>>(async () => {})
  const flushNote = () => {
    const pending = pendingNoteFlush(
      noteDraftRef.current,
      noteSelectionRef.current,
      noteDirty.current
    )
    if (!pending) return
    noteDirty.current = false
    void saveNoteRef.current(pending.id, pending.text)
  }
  const flushNoteRef = useRef(flushNote)
  flushNoteRef.current = flushNote
  const [msg, setMsg] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  /** Whether a failed download was about the credential. It decides which
   *  button is offered next, so it must not be inferred from the visible
   *  sentence — that sentence is friendly text, not an error code. */
  const [downloadNeedsToken, setDownloadNeedsToken] = useState(false)
  /** The file picker stays open until the reader answers it; a second press
   *  in that window used to open a second picker over the first. */
  const [importingToken, setImportingToken] = useState(false)
  /** Pressing 重试打开 re-runs the load effect without changing the document. */
  const [openRetry, setOpenRetry] = useState(0)
  /** One identity for the four reader hooks that key their caches, epochs and
   *  reset effects off "which document is open". A file path is not that
   *  identity: a retry of the same path, or two rows pointing at one file,
   *  open a fresh pdf.js proxy without the path changing. The path stays in
   *  the key so re-attaching one id to another file is still a new document.
   *  Computed during render, like `sizeScope.switchTo`, so effects and
   *  in-flight promises see the new epoch in the same commit. */
  const readerIdentity = `${doc.id}:${openRetry}:${doc.localPdf ?? ''}`
  // 换文档的首次提交早于加载 effect 的重置，不能用旧文件的页数恢复新文档。
  const currentPdf = loaded?.identity === readerIdentity ? loaded : null
  const pdf = currentPdf?.pdf ?? null
  const numPages = currentPdf?.numPages ?? 0
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const layerRef = useRef<HTMLDivElement>(null)
  const wrapRef = useRef<HTMLDivElement>(null)
  const scrollRef = useRef<HTMLDivElement>(null)
  /** The pane as a whole: what the zoom gesture and the find keys are scoped
   *  to, as opposed to the canvas inside it. */
  const paneRef = useRef<HTMLDivElement>(null)
  const pending = useRef<ReturnType<pdfjs.PDFPageProxy['render']> | null>(null)
  /** Only the newest `render()` may touch the shared canvas and text layer. */
  const generation = useRef(createRenderGeneration())
  const dragStart = useRef<{ x: number; y: number } | null>(null)
  const dragBox = useRef<DOMRect | null>(null)
  const dragPage = useRef<number | null>(null)
  /** A touch that leaves the page before the finger is lifted must still
   *  commit the highlight. Capturing the pointer keeps `pointerup` on the
   *  element that started the rubber band, which is also where the text
   *  layer underneath is read from. */
  const pointerId = useRef<number | null>(null)
  const sizesRef = useRef(sizes)
  sizesRef.current = sizes
  /** The fit effect cannot depend on `scale`: it is the effect that writes it.
   *  A ref lets it compare the newly fitted value with the one on screen
   *  without re-running itself on every commit. */
  const scaleRef = useRef(scale)
  scaleRef.current = scale
  const pageRef = useRef(page)
  pageRef.current = page
  /** The reader is one instance across papers, so a download started under A
   *  can answer while B is on screen. The same epoch rule the details panel
   *  uses decides whether that answer still owns the busy state and the
   *  message line; A -> B -> A must not be mistaken for never having left A.
   *  `switchTo` runs during render so effects and promises in this commit
   *  see the new paper immediately. */
  const downloadScope = useRef(createDocumentScope(doc.id))
  downloadScope.current.switchTo(doc.id)
  /** The three annotation edits report their rejection on the reader's
   *  message line. A late answer from the paper that has gone must not put
   *  its failure on the one now open, so the same scope the download uses
   *  decides here too. */
  const reportEditFailure = (e: unknown, what: string, id: string, at: number) => {
    if (downloadScope.current.isCurrent(id, at)) setMsg(friendlyError(e, t(what), t))
  }
  /** The same epoch rule for page heights. A batch of sixteen `getPage`
   *  calls cannot be cancelled by the reset effect, and `openRetry` rebuilds
   *  the pdf.js proxy without changing `doc.id`; both would otherwise write
   *  the paper being left into an empty `sizes` table that the prefix sum
   *  will never reset again. `switchTo` runs during render so effects and
   *  promises in this commit see the new epoch immediately. */
  const sizeScope = useRef(createDocumentScope(''))
  sizeScope.current.switchTo(`${doc.id}:${openRetry}`)

  /** A page already asked for, even if React has not committed its size yet.
   *  The batch loop awaits its own `setSizes`, and a microtask can overtake
   *  that commit; without this the same page would be measured twice. */
  const measuredRef = useRef(new Set<number>())

  /** Page size in PDF points, without any state of its own. The size table,
   *  the annotation write queue and the continuous column's prefix sums all
   *  wait on this read; a worker round trip that never answers must cost one
   *  page's size, not the whole session's ability to sync highlights. */
  const measurePage = useCallback(
    (n: number): Promise<Size | null> => {
      if (!pdf) return Promise.resolve(null)
      return boundedPageSize(async () => {
        const pg = await pdf.getPage(n)
        const vp = pg.getViewport({ scale: 1 })
        // The size table feeds continuousPageBox, the fit effect and
        // rectToPos, which turns a drawn rect into PDF points on disk.
        // boundedPageSize bounds the clock, not the viewport numbers; a
        // finite but astronomical viewport would otherwise reach all three
        // consumers of this one answer. `null` is already the shape of "this
        // page did not answer", with one bounded retry behind it. [推断]
        const size = { w: vp.width, h: vp.height }
        return measuredSizeAllowed(size) ? size : null
      })
    },
    [pdf]
  )

  /** Page size in PDF points, fetched on demand and cached. */
  const sizeOf = useCallback(
    async (n: number): Promise<Size | null> => {
      const hit = sizesRef.current[n]
      if (hit) return hit
      const at = sizeScope.current.epoch()
      const s = await measurePage(n)
      if (s && sizeScope.current.epoch() === at) {
        measuredRef.current.add(n)
        setSizes((prev) =>
          mergeMeasuredSizes(prev, [[n, s] as const], sizeScope.current.epoch() === at)
        )
      }
      return s
    },
    [measurePage]
  )

  /** Measure a whole stretch of the paper in one React commit. Opening a
   *  long paper used to issue one `setSizes` per page, which meant one render
   *  of the entire reader per page before the reader could scroll anywhere.
   *  A page that did not answer is asked again before the batch is allowed
   *  to leave a hole in the size table: the column's prefix sum stops at the
   *  first hole, and a stopped prefix sum stops visibility, the mounted
   *  window and the page box with it. See `measuredSizeBatch`. */
  const sizeOfBatch = useCallback(
    async (pages: number[]): Promise<void> => {
      const missing = pages.filter((n) => !measuredRef.current.has(n))
      if (!missing.length) return
      for (const n of missing) measuredRef.current.add(n)
      const at = sizeScope.current.epoch()
      const current = () => sizeScope.current.epoch() === at
      const got = await measuredSizeBatch(missing, measurePage, current)
      // A page that never answered must not keep its claim: `sizeOf` and a
      // later batch can ask it again. The epoch guard keeps a stale answer
      // from releasing a claim that now belongs to another paper.
      if (current()) {
        for (const [n, s] of got) if (s === null) measuredRef.current.delete(n)
      }
      // The updater may run later than the promise that queued it, so the
      // epoch is read again inside it rather than carried in from above.
      setSizes((prev) =>
        mergeMeasuredSizes(prev, got, sizeScope.current.epoch() === at)
      )
    },
    [measurePage]
  )

  const {
    contCanvas,
    contLayer,
    contRef,
    visible,
    pageWindow,
    paintFailure,
    retryPaint,
    dismissPaintFailure,
    scrollToPage,
    onScroll: onContScroll
  } = useContinuousPages({
    pdf,
    scale,
    numPages,
    continuous,
    docKey: readerIdentity,
    sizes,
    pageRef,
    onPage: setPage,
    sizeOfBatch
  })

  /** One stable ref callback per mounted page. Both maps live in the hook and
   *  are `useRef`s, so this registry is built once for the viewer's lifetime;
   *  the DOM decides when a key enters or leaves it. */
  const contRefs = useMemo(
    () => ({
      canvas: createRefRegistry<number, HTMLCanvasElement>(contCanvas.current),
      layer: createRefRegistry<number, HTMLDivElement>(contLayer.current)
    }),
    [contCanvas, contLayer]
  )

  /** `scrollToPage` is a plain function the hook rebuilds on every render.
   *  A ref keeps the entry effect below from re-jumping on every keystroke. */
  const scrollToPageRef = useRef(scrollToPage)
  scrollToPageRef.current = scrollToPage
  const wasContinuous = useRef(continuous)
  useEffect(() => {
    const turnedOn = continuous && !wasContinuous.current
    wasContinuous.current = continuous
    if (!turnedOn) return
    // Turning the column on mounts a fresh scroller at the top while the page
    // box still says where the reader was. Without this the first wheel event
    // quietly moves the box back to page one and the reading position is lost.
    // The hook keeps the jump and retries it as the page heights arrive.
    const at = pageRef.current
    if (at <= 1) return
    scheduleFrame(() => scrollToPageRef.current(at))
  }, [continuous, scheduleFrame])

  const {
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
  } = usePdfAnnotations({
    docId: doc.id,
    sizes,
    sizeOf,
    confirm,
    busy,
    onBusy: setBusy,
    onMsg: setMsg,
    describeFailure: (e, what) => friendlyError(e, t(what), t),
    describeStatus: (key, vars) => t(key, vars)
  })
  saveNoteRef.current = saveNote

  // A heavily annotated paper, or a book with a long table of contents, used
  // to rebuild the whole sidebar on every zoom, find hit or selection. The
  // same window the result panes use keeps that column cheap to repaint.
  const sideCount = (side === 'outline' ? outline?.length : annsByPage.length) ?? 0
  const sideKey = pagingKey(side, sideCount, doc.id)
  const [sidePage, setSidePage] = useState(() => firstPage(sideKey))
  const limit = shownLimit(sidePage, sideKey, sideCount)
  const more = nextPage(sidePage, sideKey, sideCount)

  useEffect(() => {
    setPage(1)
    setErr(null)
    setLoaded(null)
    // and forget that this document was already opened, or coming back to it
    // would look like a re-render rather than an opening
    setOpenedAt('')
    setSizes({})
    measuredRef.current.clear()
    setMsg(null)
    setOutline(null)
    // Two papers in a row without a local file have the same `doc.localPdf`,
    // so without the id this effect never ran and the previous paper's
    // 「正在从云端下载…」, its disabled button and its credential prompt all
    // stayed on screen for the new paper. Download answers are also guarded
    // by the document scope, so a late one cannot put them back.
    setBusy(false)
    setDownloadNeedsToken(false)
    setImportingToken(false)
    // The citation card's copy is the fifth clipboard entrance and has an
    // eight-second ceiling. Its gate is a ref and always comes back, but the
    // disabled/aria-busy state is released only when the old paper's epoch
    // still owns the message line. A switch during that wait left the new
    // paper's 复制引文 button disabled with no second press to release it.
    setCiteCopying(false)
    if (!doc.localPdf) return
    let dead = false
    const task = pdfjs.getDocument({
      url: window.api.pdfUrl(doc.localPdf),
      ...pdfFontOptionsFromUrl(document.baseURI)
    })
    // The loading task is a worker round trip with no ceiling of its own.
    // A never-answering parse held「正在打开 PDF…」forever and never reached
    // the catch below that offers「重试打开」; the neutral ceiling error takes
    // the same path as a genuine open failure.
    boundedRenderTask(task)
      .then(async (p) => {
        // Cleanup owns destruction now, including the document that arrived
        // after the reader had already moved on.
        if (dead) return
        // `/Pages /Count` is pdf.js's answer, not a number the reader chose.
        // It becomes the bound of the continuous column, the page-number
        // array, the fit and jump windows, and the four walk planners. The
        // main-process indexers already refuse a count above the same limit;
        // normalise it once here so every renderer consumer agrees.
        setLoaded({ identity: readerIdentity, pdf: p, numPages: walkPageCount(p.numPages) })
        // the outline is cheap and lets a long paper be navigated by section,
        // which is the only way a 40-page PDF is usable at all
        try {
          const o = await boundedPdfPageRead(() => p.getOutline())
          if (!dead && o?.length) setOutline(flattenOutline(o))
        } catch (e) {
          // A PDF without a valid outline is not an error worth showing, but
          // a named ignored line keeps it distinguishable from a hung read.
          if (!dead) ignoreFailure(FAILURE.pdfOutlineOptional, e)
        }
      })
      .catch((e) => {
        if (dead) return
        console.warn('[mendeley-ng] open pdf:', failureDetail(e))
        setErr(describeActionFailure(e, translatorRef.current))
      })
    return () => {
      dead = true
      pending.current?.cancel()
      // Switching rows used to leave every earlier getDocument() parsing to
      // completion: ten clicks meant ten pdf.js tasks on the main thread.
      // Destroying the loading task stops the in-flight parse and releases
      // the document the previous row had opened.
      void destroyLoadingTask(task)
    }
  }, [doc.localPdf, doc.id, openRetry])

  // Where the reader left off.  Loaded once, and only consulted once the
  // document's length is known, because a remembered page says nothing about
  // the file that is there now.
  // A ref, not state: the position is written back as the reader goes, and a
  // copy that was only ever read once at mount would send a paper back to
  // where it was when the app started rather than where it was left.
  const resumeRef = useRef<Record<string, number>>({})
  const [resumeReady, setResumeReady] = useState(false)
  useEffect(() => {
    // A reader who closes the PDF before this answers must not have the late
    // value drive the resume state of a component that is already gone.
    let dead = false
    // `resumeReady` gates both restoring the last page and every later
    // position write. An invoke with no ceiling held that gate at false for
    // the whole session: no banner, no retry, and the next start opened an
    // older page. The existing catch and finally turn a timeout into "no
    // remembered position" while keeping the write-back path alive.
    void raceWithTimeout(
      window.api.loadReading(), IPC_STATUS_TIMEOUT_MS,
      () => unresponsiveIpcError(IPC_STATUS_TIMEOUT_MS)
    )
      .then((m) => {
        if (!dead) resumeRef.current = m ?? {}
      })
      .catch((e) => {
        // "No remembered position" is a legitimate answer; a timed-out read
        // is not the same event. Name it so an audit can tell them apart,
        // without turning an optional local read into a cloud-failure line.
        if (!dead) {
          ignoreFailure(FAILURE.readingPositionReadOptional, e)
          resumeRef.current = {}
        }
      })
      .finally(() => {
        if (!dead) setResumeReady(true)
      })
      // The hydrate arm's catch already names a missing position, but the
      // promise returned by `.finally` is a derived answer of its own: name
      // that tail too, so a throwing reporter cannot raise the app banner.
      .catch((e: unknown) => ignoreFailure(FAILURE.readingPositionReadOptional, e))
    return () => { dead = true }
  }, [])

  /** The document the newest render belongs to. A page turn and a document
   *  switch both run the cleanup below, and React cannot tell them apart;
   *  this is the only way to know which one just happened. */
  const currentDocId = useRef(doc.id)
  currentDocId.current = doc.id
  /** The loaded document belonging to the newest render. An outline answer
   *  in flight must be matched against this as well as the doc id: the same
   *  paper reopened after a retry must ignore a stale getDocument result. */
  const pdfRef = useRef(pdf)
  pdfRef.current = pdf

  /** One door for every reading-position write, so a debounced turn, leaving
   *  a document inside the debounce window and a closing window all save the
   *  same shape. A blank slate stays cheap: page one is the default on the
   *  next visit, so it is only written when a remembered page has to be
   *  retired. Returning to page one after reading to page twelve used to leave
   *  twelve on disk and silently yank the reader back there next time. */
  /** One door for the write itself. `reading:set` answers with a verdict, so
   *  a resolved `ok: false` is a failure too; the short local ceiling covers
   *  the channel that never answers at all. The renderer has already changed
   *  `resumeRef` optimistically, and a lost invoke used to leave the reader
   *  believing the page was remembered while nothing reached the disk: no
   *  line, no retry, and the next start opened an older page. The ceiling
   *  turns "never" into the ordinary reported failure; the late answer keeps
   *  its handler through `raceWithTimeout` and cannot reject unhandled. */
  const flushReadingPosition = useCallback((id: string, at: number) => {
    // `reportFailure` is the global sink, and its line says a cloud action
    // did not land. `reading:set` is a purely local position write: a late
    // answer from a paper that has gone must not raise that line over the
    // paper now open. `loadReading` uses the same `dead` rule for its own
    // late answers, and `reportEditFailure` uses the same document scope.
    const epoch = downloadScope.current.epoch()
    const report = (e?: unknown) => {
      if (downloadScope.current.isCurrent(id, epoch)) reportFailure(FAILURE.readingPosition, e)
    }
    void localAckAnswer(window.api.setReading(id, at))
      .then((answer) => {
        if (!answer?.ok) report()
      })
      .catch((e) => report(e))
  }, [])
  const savePosition = useCallback((id: string, at: number) => {
    if (at <= 1) {
      if (!resumeRef.current[id]) return
      delete resumeRef.current[id]
      flushReadingPosition(id, 1)
      return
    }
    resumeRef.current[id] = at
    flushReadingPosition(id, at)
  }, [flushReadingPosition])

  // Which page a document opens at, decided in one place: a jump wins over
  // the remembered position, and neither can be applied before the document
  // has a length.  The key is what keeps this from re-deciding — and
  // therefore from yanking the reader back — on every later render.
  const [openedAt, setOpenedAt] = useState('')
  // A jump is a one-off instruction, not part of the document.  Without this
  // the nonce from the last full-text hit would still be sitting there when
  // the reader moves to another paper, and that paper would open at a page
  // nobody asked for.
  const jumped = useRef(0)
  const openingKey = resumeReady && doc.localPdf && pdf && numPages && !err
    ? `${readerIdentity}|${numPages}|${jumpTo?.nonce ?? 0}`
    : ''
  useEffect(() => {
    if (!openingKey || openingKey === openedAt) return
    setOpenedAt(openingKey)
    const fresh = !!jumpTo && jumped.current !== jumpTo.nonce
    if (fresh) jumped.current = jumpTo!.nonce
    const want = fresh ? jumpTo!.page : resumeRef.current[doc.id] ?? 1
    const at = clampToRange(want, 1, numPages)
    setPage(at)
    if (continuous && at > 1) scheduleFrame(() => scrollToPage(at))
    // A document that opens somewhere other than page one has to say why,
    // or it looks like the page counter is broken.
    setMsg(!fresh && at > 1 ? t('回到上次读到的第 {n} 页', { n: at }) : null)
  }, [openingKey, openedAt, numPages, doc.id, jumpTo])

  // 恢复或跳转的页码与 openedAt 一起提交后，第一页才可能是真实阅读位置。
  // 退出只取最近一次已提交的有效快照；切换时仍由旧闭包保存离开的那一页。
  const positionReady = !!openingKey && openedAt === openingKey
  const exitPosition = useRef<{ id: string; at: number } | null>(null)
  useLayoutEffect(() => {
    exitPosition.current = positionReady ? { id: doc.id, at: page } : null
  }, [positionReady, doc.id, page])

  useEffect(() => {
    if (!positionReady) return
    const id = doc.id
    const at = page
    const t = setTimeout(() => savePosition(id, at), READING_POSITION_PERSIST_DEBOUNCE_MS)
    return () => {
      clearTimeout(t)
      // A page turn only re-arms the timer. Leaving the document inside the
      // debounce window used to cancel the timer outright, so the page the
      // reader just turned to was neither written to disk nor put in
      // resumeRef, and the next visit reopened at an older page.
      if (currentDocId.current !== id) savePosition(id, at)
    }
  }, [page, doc.id, positionReady, savePosition])

  /** Neither closing the window nor switching to the details pane waits for
   *  a timer. The renderer can go away before this invoke settles, so this is
   *  a last attempt rather than a guarantee; the debounce remains the real
   *  save. The same call covers both exits, so there is one path to reason
   *  about. */
  useEffect(() => {
    const onExit = () => {
      const position = exitPosition.current
      if (position) savePosition(position.id, position.at)
      // The note box is going away with the window. Best effort, like the
      // position: the renderer may disappear before the invoke settles.
      flushNoteRef.current()
    }
    window.addEventListener('beforeunload', onExit)
    return () => {
      window.removeEventListener('beforeunload', onExit)
      onExit()
    }
  }, [savePosition])

  /** Where the cursor was on the page when a zoom started, kept so the point
   *  under it can be put back afterwards. */
  const anchor = useRef<{
    el: HTMLElement
    fx: number
    fy: number
    x: number
    y: number
  } | null>(null)

  /** The newest pointer position of a pinch burst. The hit test that turns it
   *  into an anchor is deliberately deferred to the one scale write of the
   *  frame rather than repeated for every wheel event in the burst. */
  const wheelPoint = useRef<{ x: number; y: number } | null>(null)

  /**
   * Ctrl + wheel, which is the zoom gesture on every platform and the shape
   * Chromium reports a trackpad pinch in as well.
   *
   * The listener is registered by hand on the window in the capture phase for
   * two reasons.  React attaches `wheel` passively, and preventDefault from a
   * passive listener is ignored — the browser would zoom the whole page
   * instead of the document.  And it cannot be hung on the pane element,
   * because the pane is not in the tree until a document has loaded.
   */
  useEffect(() => {
    // A pinch delivers a burst of wheel events per frame. Coalesce their
    // deltas into one scale write so the pane repaints and re-anchors once.
    const wheel = createZoomWheelSchedule(
      (run) => window.setTimeout(run, ZOOM_WHEEL_FRAME_MS),
      (id) => window.clearTimeout(id),
      (sum) => {
        // A pinch is a burst of wheel events, but one scale write. Take the
        // anchor from the newest event of that burst here, so the hit test
        // and the forced layout happen once per frame instead of once per
        // event; the layout effect below consumes exactly one anchor.
        const point = wheelPoint.current
        if (point) {
          const el = document.elementFromPoint(point.x, point.y) as HTMLElement | null
          const page = el?.closest('.pg-box, canvas') as HTMLElement | null
          if (page) {
            const r = page.getBoundingClientRect()
            if (r.width && r.height) {
              anchor.current = {
                el: page,
                fx: (point.x - r.left) / r.width,
                fy: (point.y - r.top) / r.height,
                x: point.x,
                y: point.y
              }
            }
          }
        }
        setZoomMode('manual')
        setScale((s) => clampScale(s * zoomWheelFactor(sum)))
      }
    )
    const onWheel = (e: WheelEvent) => {
      if (!e.ctrlKey && !e.metaKey) return
      const pane = paneRef.current
      if (!pane || !pane.contains(e.target as Node)) return
      e.preventDefault()
      // a line or a page of delta means something very different from a pixel
      const unit = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? 100 : 1
      const d = e.deltaY * unit
      if (!d) return
      wheelPoint.current = { x: e.clientX, y: e.clientY }
      // exponential, so one notch feels the same at 50% as at 400%
      wheel.push(d)
    }
    window.addEventListener('wheel', onWheel, { passive: false, capture: true })
    return () => {
      wheel.dispose()
      wheelPoint.current = null
      window.removeEventListener('wheel', onWheel, { capture: true })
    }
  }, [])

  /**
   * Put the anchored point back under the cursor.
   *
   * Without this the page slides out from under the pointer and the gesture
   * feels like it missed, even though the scale did change.  It runs in a
   * layout effect so the scroll is corrected in the same frame as the new
   * size, before the reader sees the wrong position.
   */
  useLayoutEffect(() => {
    const a = anchor.current
    if (!a) return
    anchor.current = null
    const sc = continuous ? contRef.current : scrollRef.current
    if (!sc) return
    const r = a.el.getBoundingClientRect()
    if (!r.width || !r.height) return
    sc.scrollLeft += r.left + a.fx * r.width - a.x
    sc.scrollTop += r.top + a.fy * r.height - a.y
  }, [scale, continuous])

  /** Which pages carry a positioned mark, computed only when the marks
   *  change. Continuous scrolling sets `page` on every frame it crosses a
   *  page boundary; the batch effect below used to walk every annotation and
   *  every one of its positions, sort the result and restart its async loop
   *  on each of those renders. The current page is added by the effect, so
   *  the answer it measures is unchanged. */
  const annotationPageNumbers = useMemo(() => {
    const need = new Set<number>()
    for (const a of anns) for (const n of annotationPages(a)) need.add(n)
    return [...need].sort((x, y) => x - y)
  }, [anns])

  // Make sure every page that carries an annotation has its size known.
  // A heavily highlighted paper used to walk those pages one `getPage` and
  // one `setSizes` at a time: hundreds of worker round trips and hundreds of
  // reader renders before the sidebar could show a single highlight. The
  // same 16-page batches as the continuous column share one commit per batch.
  // A few batches now overlap: a heavily highlighted paper still paid every
  // batch's worker round trip in turn, even though the batches do not depend
  // on one another. The `dead` check before each start stops a batch begun
  // after a document swap. A rejected measurement is logged, not an unhandled
  // rejection from the anonymous loop.
  useEffect(() => {
    if (!pdf) return
    let dead = false
    const need = new Set<number>([page])
    for (const n of annotationPageNumbers) need.add(n)
    const pages = [...need].sort((x, y) => x - y)
    void (async () => {
      if (dead) return
      await runBatchLanes(
        pageGroupBatches(pages, SIZE_MEASURE_BATCH),
        SIZE_BATCH_LANES,
        () => dead,
        sizeOfBatch
      )
    })().catch((e: unknown) => {
      // Same named door as the single optional measurement below: the derived
      // batch answer has no owner, and a bare warn cannot be told apart from
      // a deliberate silence in the failure audit.
      ignoreFailure(FAILURE.pageMeasurementOptional, e)
      console.warn('[mendeley-ng] annotation page sizes:', failureDetail(e))
    })
    return () => {
      dead = true
    }
  }, [pdf, annotationPageNumbers, page, sizeOfBatch])

  // the fitted scale depends on the viewport, which changes with the window,
  // the font size knob and the pane split; a ResizeObserver is what keeps it
  // honest without polling.  Observe the pane rather than one of the two
  // scrollers: single-page and continuous mode swap which of them is mounted,
  // and an observer left on the unmounted one goes deaf.
  //
  // The scroller is observed as well, and that is a separate width: the fit
  // is measured from the scroll box, which is narrower than the pane by the
  // scrollbar. A vertical scrollbar appearing changes the fit by a few percent
  // while the pane itself does not change size, and the pane-only observer
  // never saw it.
  useEffect(() => {
    const pane = paneRef.current
    if (!pane || typeof ResizeObserver === 'undefined') return
    // A window drag emits a burst of resize callbacks, and each tick used to
    // re-fit the paper: one new scale, one `forgetPaints()` and one full
    // repaint of the visible column per event. The shared frame schedule
    // coalesces them to one tick per frame and cancels a pending tick when
    // the scroller is replaced.
    const frames = createFrameSchedule(
      requestAnimationFrame,
      cancelAnimationFrame,
      () => setTick((t) => t + 1)
    )
    const ro = new ResizeObserver(() => frames.schedule())
    ro.observe(pane)
    for (const box of [scrollRef.current, contRef.current]) if (box) ro.observe(box)
    return () => {
      ro.disconnect()
      frames.dispose()
    }
    // `err` unmounts the whole pane: without it (and the retry count that
    // remounts it) the observer kept watching a detached node, and a
    // successful 重试打开 never re-registered on the new pane. Fit-width and
    // fit-page then stayed at the old ratio for the rest of the session while
    // the button still looked active.
  }, [doc.localPdf, continuous, err, openRetry])

  /** One answer per measurement batch, not one per render of the reader.
   *  In continuous mode every page shares one scale, so the candidates are
   *  the pages that could bind it — the widest and any page taller than it.
   *  `fit-page` on a paper with mixed portrait and landscape pages used to
   *  fit the widest page's height and cut the tall ones off. */
  const fitCandidates = useMemo(() => columnFitCandidates(sizes), [sizes])
  /** A press of a fit button must commit its answer even while the column's
   *  heights are still arriving; the batch rule only withholds intermediate
   *  shrinking answers. Also set by the grace timer below. */
  const forceFit = useRef(false)

  useEffect(() => {
    if (zoomMode === 'manual') return
    // The two modes mount different scrollers; reading the one that is not
    // mounted would leave the fit buttons dead in continuous mode.
    const el = continuous ? contRef.current : scrollRef.current
    // In continuous mode the scale must not depend on which page happens to be
    // at the top: it would change as the user scrolls, which relaid out the
    // column and moved the scroll position, which changed the page again.
    // The candidate pages keep one stable scale for the whole column.
    // `fitCandidates` is memoised on `sizes`, which is already a dependency
    // of this effect, so a page turn or a resize tick no longer walks every
    // measured page just to answer the same question.
    const s = continuous ? fitCandidates[0] : sizes[page]
    // A page whose size has not been measured yet used to abort the fit
    // silently: the mode was already `fit-width`, so the button showed as
    // active while the zoom stayed at whatever the reader had scrolled to.
    // Ask for the measurement instead; the answer lands in `sizes`, which is
    // a dependency of this effect, so it re-runs and finishes the fit.
    if (!s || !s.w || !s.h) {
      // A document switch can destroy the PDF while this measurement is in
      // flight. Fit-width simply stays as it was for this frame; an unhandled
      // rejection here used to raise the window's "restart if it repeats"
      // banner for a background read nobody asked for.
      void sizeOf(page).catch((e) => ignoreFailure(FAILURE.pageMeasurementOptional, e))
      return
    }
    if (!el) return
    const box = el.getBoundingClientRect()
    const availW = box.width - FIT_PAD - SCROLLBAR
    const availH = box.height - FIT_PAD
    if (availW <= 0 || availH <= 0) return
    const mode = zoomMode === 'fit-width' ? 'fit-width' : 'fit-page'
    // A single page fits itself; a column fits the page that binds every
    // other measured page. Frontier first is still the widest page, so
    // `fit-width` answers exactly what the old code answered.
    const fitted = continuous
      ? fitScaleForColumn({ mode, availW, availH, candidates: fitCandidates })
      : fitScaleFor({ mode, availW, availH, size: s })
    if (fitted === null) return
    const next = clampScale(fitted)
    // Sixteen more page sizes, or one more resize event, often change the
    // fit by a few tenths of a percent. Committing that restarts every
    // visible pdf.js render in the continuous column for no visible gain;
    // the geometry already reserves more room than the difference costs.
    // A later batch can also reveal a taller page and shrink the whole
    // column: wait for the final batch instead of repainting on the way.
    // A press of a fit button is an explicit request and always commits.
    const forced = forceFit.current
    forceFit.current = false
    if (shouldCommitColumnFit({
      current: scaleRef.current,
      next,
      mode,
      measured: measuredSizeCount(sizes),
      numPages,
      forced
    })) setScale(next)
    // `numPages` is an input to `shouldCommitColumnFit`'s "measured every
    // page" decision, not a display value. The pages-only change used to rely
    // on `sizes`/`tick` happening to move in the same commit.
  }, [zoomMode, page, sizes, tick, continuous, numPages])

  // One wrapper per page is the scroll range, so the wrapper list has to stay
  // O(pages). The numbers that produce it do not: `page` changes on every
  // page crossed in continuous mode, and rebuilding the array on that render
  // allocated numPages slots for a value that only changes with numPages.
  const contPageNumbers = useMemo(() => pageNumbers(numPages), [numPages])

  // Withholding a shrink is only safe while batches keep arriving. If the
  // last one never does, ask the fit effect once more with `forced`, so a
  // damaged page cannot leave tall pages cropped indefinitely. Every new
  // batch resets the clock; a fully measured column needs no timer at all.
  useEffect(() => {
    if (zoomMode === 'manual' || !continuous) return
    if (measuredSizeCount(sizes) >= numPages) return
    const timer = setTimeout(() => {
      forceFit.current = true
      setTick((t) => t + 1)
    }, COLUMN_FIT_GRACE_MS)
    return () => clearTimeout(timer)
  }, [zoomMode, continuous, sizes, numPages])

  /** A press has to re-fit even when the mode did not change: setting the
   *  same state skips the render, so a pane whose ResizeObserver missed a
   *  resize would keep the old scale until something else moved.  The tick
   *  drives the one fit effect above. */
  const applyZoomMode = (mode: 'fit-width' | 'fit-page') => {
    // A press must commit the answer even if the last measurement batch has
    // not arrived yet; the batch rule only withholds intermediate shrinks.
    forceFit.current = true
    setZoomMode(mode)
    setTick((t) => t + 1)
  }

  /** Bitmaps of the pages next to this one.  The cache itself — what to keep,
   *  what to drop, what is already in flight — is none of this component's
   *  business; see `PrefetchCache`.  The only thing it asks of the window is
   *  this callback: the diagnostics on `<html>` are a DOM concern, and the
   *  cache's ordering rules are checked without a DOM in the smoke run. */
  const prefetch = useRef(
    new PrefetchCache<HTMLCanvasElement>(6, (s) => {
      // A warm already in flight settles after the pane is gone and still
      // calls `stamp()`. Do not let an orphaned flight write the previous
      // paper's diagnostics back onto <html> after the cleanup below.
      if (!prefetchAlive.current) return
      const d = document.documentElement.dataset
      d.pfSize = String(s.size)
      d.pfKeys = s.keys.join(',')
      d.pfWarm = s.warm.join(',')
    }, {
      // Six canvases were bounded only by count. At MAX_SCALE and a high
      // device pixel ratio one of them is already ~279 MB of RGBA, so the
      // neighbour cache also needs a byte rule. The key, fits() and the
      // diagnostics above are untouched: an oversized canvas simply never
      // takes a slot, and its flight still paints the page that joined it.
      maxBytes: BITMAP_CACHE_MAX_BYTES,
      costOf: (c) => bitmapBytes(c)
    })
  )

  // A different document makes every cached bitmap wrong.  A different scale
  // does not: the key carries the scale, so stale entries simply miss and get
  // pushed out by the LRU.  Clearing on every scale change used to throw away
  // the neighbours a moment before the user turned to them.
  //
  // `clear()` is also the cache's only generation door: the bitmap key has no
  // document identity in it, and an in-flight render is stopped by becoming a
  // stale flight. A retry of the same path, or two rows pointing at one file,
  // load a fresh pdf.js proxy without `doc.localPdf` changing, so this has to
  // follow the same three-part identity the open effect and `sizeScope` use.
  useEffect(() => {
    prefetch.current.clear()
  }, [doc.localPdf, doc.id, openRetry])

  /** The neighbour cache belongs to the mounted reader, not to the window.
   *  Six canvases can hold hundreds of megabytes, and a warm that outlives
   *  the pane used to keep issuing worker round trips for a page nobody can
   *  see any more. `clear()` also bumps the cache generation, so the in-flight
   *  renders that cannot be cancelled retire as stale flights instead of
   *  painting into a cache the reader has left. */
  const prefetchAlive = useRef(true)
  useEffect(() => {
    prefetchAlive.current = true
    return () => {
      prefetchAlive.current = false
      prefetch.current.clear()
      // These five keys live on <html>, outside the pane React unmounts,
      // and `PrefetchCache.clear()` deliberately does not stamp. Closing
      // the reader used to leave the last paper's cache and render source
      // behind for the next paper's diagnostics to read; `usePdfFind`
      // deletes its own three keys for the same reason.
      const d = document.documentElement.dataset
      delete d.pfSize
      delete d.pfKeys
      delete d.pfWarm
      delete d.pfLast
      delete d.renderSrc
    }
  }, [])

  const renderTo = useCallback(
    (canvas: HTMLCanvasElement, n: number, s: number) =>
      // One bounded chain of worker round trips: `PrefetchCache` keeps the
      // key in its `busy` map until this promise settles, and `render()` waits
      // on that same flight when the reader turns to the page being warmed.
      // A stalled offscreen render has no cancel that reaches the worker, so
      // without the ceiling the page in front of the reader stayed blank and
      // the bitmap LRU kept one in-flight entry forever.
      boundedPdfPageRead(async () => {
        const pg = await pdf!.getPage(n)
        const viewport = pg.getViewport({ scale: s })
        // `measurePage` bounds its own scale-1 answer, but this offscreen
        // chain calls getViewport again. Refusing it here keeps the warm's
        // existing named-ignore failure path instead of caching an unsized
        // canvas or sizing one with an astronomical MediaBox.
        if (!viewportDrawingAllowed(viewport)) throw new Error('pdf viewport outside the drawing domain')
        const dpr = devicePixelRatioOrOne(window.devicePixelRatio)
        const pixels = bitmapPixelSize(viewport, dpr)
        canvas.width = pixels.width
        canvas.height = pixels.height
        const ctx = canvas.getContext('2d')!
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
        ctx.clearRect(0, 0, viewport.width, viewport.height)
        await pg.render({ canvasContext: ctx, viewport }).promise
        return viewport
      }),
    [pdf]
  )

  const warm = (n: number, s: number): Promise<void> => {
    if (n < 1 || n > numPages || !pdf) return Promise.resolve()
    const dpr = devicePixelRatioOrOne(window.devicePixelRatio)
    return prefetch.current.warm(bitmapKey(n, s, dpr), () => {
      // created inside, so a warm that finds the page already cached costs
      // nothing at all
      const off = document.createElement('canvas')
      return renderTo(off, n, s).then(() => off)
    })
  }

  /**
   * Fill the cache around `p`.  The immediate pair comes first, then the next
   * ring out, so a slow warm of page +1 cannot hold up the one for page +2.
   * Never awaited by the caller: prefetching must not delay the page in front
   * of the user, and a dropped bitmap only costs a normal render.
   */
  const warmAround = (p: number, s: number) => {
    ;(async () => {
      await Promise.all([warm(p + 1, s), warm(p - 1, s)])
      // The first ring can finish after the pane has gone. Do not start a
      // second pair of offscreen renders for a reader that is no longer here.
      if (!prefetchAlive.current) return
      await Promise.all([warm(p + 2, s), warm(p - 2, s)])
    })().catch((e) => {
      // A failed prefetch is invisible: the page just renders normally. It is
      // still a named ignored line so a timed-out warm, a worker that never
      // came up and a legitimately absent bitmap can be counted apart.
      ignoreFailure(FAILURE.bitmapPrefetchOptional, e)
    })
  }

  const render = useCallback(async () => {
    const canvas = canvasRef.current
    // in continuous mode the single-page canvas is not what is on screen
    if (!pdf || !canvas || continuous) return
    // A page turn, a zoom change or a resize starts a new draw while the
    // previous one is still awaiting `getPage`, a prefetched bitmap or the
    // text content. Claim the shared canvas and the shared text layer now,
    // before the first await, so an earlier answer can never write the old
    // page over the one the reader is looking at.
    const gen = generation.current
    const id = gen.begin()
    const still = stillRender(gen, id)
    // pdf.js refuses to touch the same canvas twice; the stale task has to be
    // cancelled up front too, not only when we reach the uncached branch.
    pending.current?.cancel()
    const dpr = devicePixelRatioOrOne(window.devicePixelRatio)
    const key = bitmapKey(page, scale, dpr)
    let cached = prefetch.current.peek(key)
    const pg = await boundedPdfPageRead(() => pdf.getPage(page))
    if (!still()) return
    const viewport = pg.getViewport({ scale })
    // An out-of-domain viewport is not a render cancellation: leave the
    // canvas and the generation alone rather than write `NaN%`, a huge
    // backing store, or the "PDF 打开失败" page the render effect would show.
    if (!viewportDrawingAllowed(viewport)) return
    // a bitmap only helps if it is already the right size; anything else
    // means the scale or the device pixel ratio moved on
    const pixels = bitmapPixelSize(viewport, dpr)
    const fits = (c: HTMLCanvasElement | undefined) =>
      !!c && c.width === pixels.width && c.height === pixels.height

    if (!cached) {
      const flight = prefetch.current.flight(key)
      if (flight) {
        // the neighbour render is already under way; waiting for it is the
        // whole point of having started it, and re-rendering would double the
        // work and leave the worker busy for twice as long
        try {
          cached = await flight
        } catch {
          cached = undefined
        }
        if (!still()) return
        document.documentElement.dataset.pfLast = 'joined-warm'
      } else {
        if (!still()) return
        document.documentElement.dataset.pfLast = 'absent'
      }
    }

    if (fits(cached)) {
      if (!still()) return
      const bmp = cached!
      canvas.width = bmp.width
      canvas.height = bmp.height
      canvas.style.width = `${viewport.width}px`
      canvas.style.height = `${viewport.height}px`
      const ctx = canvas.getContext('2d')!
      ctx.setTransform(1, 0, 0, 1, 0, 0)
      ctx.clearRect(0, 0, bmp.width, bmp.height)
      ctx.drawImage(bmp, 0, 0)
      // re-insert so the LRU knows this one was just used
      prefetch.current.touch(key)
      await drawTextLayer(pg, viewport, layerRef.current, still)
      if (!still()) return
      setTextLayerReady((n) => n + 1)
      document.documentElement.dataset.renderSrc = 'cache'
      prefetch.current.stamp()
      // the turn came from the cache, so the neighbours of the new page are
      // the ones worth warming now
      warmAround(page, scale)
      return
    }
    if (!still()) return
    if (cached) {
      prefetch.current.drop(key)
      document.documentElement.dataset.pfLast = 'size-mismatch'
    }
    prefetch.current.stamp()

    // devicePixelRatio is what makes this crisp on a 4K panel; Mendeley
    // Desktop rendered at 1x and looked correspondingly soft
    canvas.width = pixels.width
    canvas.height = pixels.height
    canvas.style.width = `${viewport.width}px`
    canvas.style.height = `${viewport.height}px`
    const ctx = canvas.getContext('2d')!
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
    ctx.clearRect(0, 0, viewport.width, viewport.height)
    // The stale task was cancelled at the top of this draw, and its rejection
    // swallowed, or the pane would show a page turn as a failure every time.
    const task = pg.render({ canvasContext: ctx, viewport })
    pending.current = task
    try {
      await boundedRenderTask(task)
    } catch (e) {
      if (isRenderCancelled(e)) return
      throw e
    }
    if (!still()) return
    document.documentElement.dataset.renderSrc = 'pdf'
    await drawTextLayer(pg, viewport, layerRef.current, still)
    if (!still()) return
    setTextLayerReady((n) => n + 1)

    // Warm the neighbours now that the page the user asked for is on screen.
    warmAround(page, scale)
  }, [pdf, page, scale, numPages, renderTo, continuous])

  /**
  /**
   * Turn to a page, in either mode.  In continuous mode the column has to be
   * scrolled as well, or the page box and the view disagree about where the
   * reader is.
   */
  const goPage = (n: number) => {
    const want = clampToRange(n, 1, numPages || 1)
    setPage(want)
    if (continuous) scrollToPage(want)
    return want
  }

  /** One jump per completed edit, on Enter or when the box loses focus. */
  const commitPageDraft = () => {
    const n = parseInt(pageDraft, 10)
    // goPage answers the clamped page, so the draft shown afterwards is the
    // same number the reader actually landed on.
    if (Number.isFinite(n)) setPageDraft(String(goPage(n)))
    else setPageDraft(String(page))
  }

  /**
   * Paging from the keyboard.  The pane is focusable and claims these keys
   * while it has focus, and it stops them there: the same keys move the
   * table's selection, and one press moving both would be worse than either
   * on its own.  In continuous mode the four arrows belong to the browser,
   * where what they do — scroll a little — is what is being asked for.
   *
   * The whole table lives in `panePageForKey`, so the `←` direction promised
   * by the README cannot be missing from one branch while `→` has one. The
   * page box is an input and keeps its own keys, which is also why the target
   * is checked rather than the pane being assumed to have focus.
   */
  const onPaneKey = (e: React.KeyboardEvent) => {
    const t = e.target as HTMLElement | null
    if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable)) return
    const want = panePageForKey(e, pageRef.current, numPages, continuous)
    if (want == null) return
    e.preventDefault()
    e.stopPropagation()
    goPage(want)
  }

  /**
   * Finding a word in the paper.  One hook, and one jump it is allowed to
   * make: `reveal` moves the page box and the column together, which is what
   * a hit needs — the page box alone only labels a page, it does not bring it
   * into view.
   */
  const reveal = (n: number) => {
    // Links, citation markers and find hits all arrive here. A destination
    // out of the paper's own range used to set an undrawable page and leave
    // the reader's paging keys answering for a page that does not exist.
    const want = clampToRange(n, 1, numPages || 1)
    setPage(want)
    if (continuous) scheduleFrame(() => scrollToPage(want))
  }
  const {
    findOpen,
    setFindOpen,
    findQ,
    setFindQ,
    findRecent,
    findHits,
    findAt,
    findBusy,
    findPending,
    findInput,
    closeFind,
    gotoHit
  } = usePdfFind({
    pdf,
    numPages,
    pageRef,
    docKey: readerIdentity,
    hitQuery,
    paneRef,
    onJump: reveal
  })

  /** One answer for the hit count and its full-value tooltip. The find row
   *  scrolls sideways on a narrow pane, and a nowrap status line clipped
   *  there used to be the one count a touch or keyboard reader could not
   *  read in full. */
  const findCountLine = findBusy || findPending
    ? t('查找中…')
    : findHits.length
      ? answerFindCountLine(t, findAt + 1, findHits.length)
      : findQ.trim().length >= MIN_FIND_QUERY_LENGTH
        ? t('无匹配')
        : ''

  const { links } = usePdfLinks({
    pdf,
    numPages,
    continuous,
    page,
    docKey: readerIdentity
  })

  const { list, marks } = usePdfRefs({
    pdf,
    numPages,
    continuous,
    page,
    docKey: readerIdentity
  })
  /** The page the reference list opens on; markers before it are the body's.
   *  0 while the list is still being looked for, and nothing is offered until
   *  it is known. */
  const refPage = list?.page ?? 0

  /** Which layers the selection could have been made in.  In continuous mode
   *  the column has one text layer per page, so they are tried in reading
   *  order; the single page has only its own. */
  const selLayers = (): Array<[number, HTMLElement | null | undefined]> =>
    continuous
      ? [...visible.current]
          .sort((a, b) => a - b)
          .map((n) => [n, contLayer.current.get(n)])
      : [[page, layerRef.current]]

  /** The text layer of one page, which is where a mark's words are read from. */
  const layerOf = (n: number): HTMLElement | null =>
    continuous ? (contLayer.current.get(n) ?? null) : n === page ? layerRef.current : null

  useEffect(() => {
    // Every await inside `render()` checks `still()` on the way out, but a
    // rejection is thrown *out of* an await: a 15 s `getPage` or a text-layer
    // read that times out skips every one of those checks. `invalidate()` in
    // the cleanup only invalidates the generation, so without the epoch the
    // old draw's `.catch` still wrote `setErr(...)`, which replaces a
    // perfectly good reader with the "PDF 打开失败" page and never clears
    // itself until the document is switched or the retry button is pressed.
    const epoch = generation.current.retireEpoch()
    render().catch((e) => {
      // cancelling is a normal part of switching zoom, not a failure
      if (isRenderCancelled(e)) return
      if (generation.current.retireEpoch() !== epoch) return
      console.warn('[mendeley-ng] render pdf:', failureDetail(e))
      setErr(describeActionFailure(e, translatorRef.current))
    })
    // Leaving the effect retires any draw that is still awaiting a bitmap or
    // text content; a new effect immediately claims the next generation.
    return () => generation.current.invalidate()
  }, [render])

  /** Which page a mouse event landed on, and the box to measure it against.
   *  In continuous mode the column has one such box per page, so the event
   *  itself is the only reliable way to tell them apart.  The box is the page
   *  itself, not the slot it sits in: the slot is a page height plus the gap
   *  between pages, and the text layer a drag is read against is the page. */
  const pageBox = (e: React.PointerEvent): { page: number; box: DOMRect } => {
    const host = (e.currentTarget as HTMLElement).closest('[data-page]')
    if (host) {
      const n = Number((host as HTMLElement).dataset.page)
      const inner = host.querySelector('.pg-box')
      if (Number.isFinite(n) && inner) {
        return { page: n, box: inner.getBoundingClientRect() }
      }
    }
    return { page, box: wrapRef.current!.getBoundingClientRect() }
  }

  const onDown = (e: React.PointerEvent) => {
    if (!marking) return
    // A second finger starting a pinch must not restart the rectangle.
    if (pointerId.current !== null) return
    const { page: p, box } = pageBox(e)
    dragPage.current = p
    dragStart.current = { x: e.clientX - box.left, y: e.clientY - box.top }
    dragBox.current = box
    pointerId.current = e.pointerId
    try {
      e.currentTarget.setPointerCapture(e.pointerId)
    } catch {
      // A synthetic pointer in a test host has no capture; the mouse path
      // still works because `pointerup` stays inside the same element.
    }
    dragNext.current = null
    dragFrames.dispose()
    setDrag(null)
  }
  const onMove = (e: React.PointerEvent) => {
    if (pointerId.current !== null && e.pointerId !== pointerId.current) return
    const start = dragStart.current
    const box = dragBox.current
    if (!start || !box) return
    // while the browser is building a text selection, drawing a rubber band
    // on top of it is just noise
    if (!(window.getSelection()?.isCollapsed ?? true)) return
    dragNext.current = dragRectFor(
      start,
      { x: e.clientX - box.left, y: e.clientY - box.top },
      box
    )
    dragFrames.schedule()
  }
  const onUp = async (e: React.PointerEvent) => {
    // The capture belongs to the gesture, not to the mode: turning the tool
    // off mid-drag must not leave the pointer owned by a detached element.
    if (pointerId.current !== null && e.pointerId === pointerId.current) {
      try {
        e.currentTarget.releasePointerCapture(e.pointerId)
      } catch {
        // Already released by the browser (pointer cancelled or left).
      }
      pointerId.current = null
    }
    // with highlighting off, a drag is a text selection and nothing more:
    // picking words to copy must not also mark the page
    if (!marking) return
    // The last pointer position may still be waiting for its frame; a drag
    // released inside one frame must commit the rectangle actually drawn.
    const drawn = dragNext.current ?? drag
    dragFrames.dispose()
    // One epoch for the whole gesture. `commitHighlight` asks pdf.js for the
    // page size before it writes, so both the receipt and the failure line
    // can settle after the reader has moved to another paper; the viewer does
    // not remount on a row change and its message line is a raw `setMsg`.
    const at = downloadScope.current.epoch()
    const id = doc.id
    try {
      // a real text selection wins: it follows the words rather than a box
      const picked = selectionRects(selLayers(), page)
      if (picked.rects.length) {
        // The viewer does not remount on a paper switch, and `setJustMade`
        // carries the docId of the render that started this gesture. An A ->
        // B -> A round trip would otherwise hang a seconds-old undo button
        // and its 「已高亮」 announcement back on A, with the timeout only
        // starting once A is shown again. The same epoch as download and
        // citation-copy decides who may write that receipt.
        const made = await commitHighlight(picked.rects, picked.page, picked.text)
        if (downloadScope.current.isCurrent(id, at)) setJustMade(made)
        window.getSelection()?.removeAllRanges()
      } else if (drawn && drawn.w > 0.01 && drawn.h > 0.005) {
        // a band drawn over the page: no selection to read, so the words are
        // taken from the text layer underneath it
        const on = dragPage.current ?? page
        const layer = layerOf(on)
        await commitHighlight([drawn], on, layer ? textInRect(layer, drawn) : '')
      } else {
        setSel(null)
      }
    } catch (e) {
      // `commitHighlight` asks pdf.js for the page size before it writes.
      // A page that cannot be measured used to reject out of this handler:
      // an unhandled rejection, no visible reason, and -- because the cleanup
      // came after the awaits -- a rubber band and a drag id left behind, so
      // the next gesture was refused as well. The selection stays put, the
      // message is one actionable sentence, and the raw cause is only logged.
      console.warn('[mendeley-ng] highlight:', failureDetail(e))
      if (downloadScope.current.isCurrent(id, at)) setMsg(friendlyError(e, t('高亮保存失败'), t))
    } finally {
      dragStart.current = null
      dragBox.current = null
      dragNext.current = null
      setDrag(null)
    }
  }

  /** A pointercancel (the browser took the gesture for a scroll, or the
   *  window lost focus mid-drag) must not leave the rubber band, its frame
   *  or the captured pointer behind: otherwise the next drag is refused by
   *  the still-set id. Unlike a release, it commits no highlight. */
  const onCancel = (e: React.PointerEvent) => {
    if (pointerId.current !== null && e.pointerId === pointerId.current) {
      try {
        e.currentTarget.releasePointerCapture(e.pointerId)
      } catch {
        // The capture is already gone when the browser cancels.
      }
      pointerId.current = null
    }
    dragStart.current = null
    dragBox.current = null
    dragNext.current = null
    dragFrames.dispose()
    setDrag(null)
  }

  /** The gesture handlers above are declared per render because they read the
   *  live state of the page -- marking, the drawn rectangle, the open
   *  document. They are also attached to one element per page in continuous
   *  mode, so handing React new functions on every render rewrote O(pages)
   *  props for no change in behaviour. A live delegate keeps the props stable
   *  while the closures still see the newest state. */
  const gestureLive = useRef({ onDown, onMove, onUp, onCancel })
  gestureLive.current.onDown = onDown
  gestureLive.current.onMove = onMove
  gestureLive.current.onUp = onUp
  gestureLive.current.onCancel = onCancel
  const onPageDown = useCallback((e: React.PointerEvent) => gestureLive.current.onDown(e), [])
  const onPageMove = useCallback((e: React.PointerEvent) => gestureLive.current.onMove(e), [])
  const onPageUp = useCallback((e: React.PointerEvent) => gestureLive.current.onUp(e), [])
  const onPageCancel = useCallback((e: React.PointerEvent) => gestureLive.current.onCancel(e), [])

  /** Jump to a section.  Destinations are resolved lazily: some papers have
   *  hundreds of them and resolving a broken one throws. */
  const goTo = async (node: OutlineNode) => {
    if (!pdf) return
    // Resolving a named destination and its page index are two awaits on a
    // large or damaged outline. The reader is not unmounted when the paper
    // changes, so an answer from the old outline must not send the new paper
    // to a page number that belongs to the old one.
    const docAtStart = currentDocId.current
    const pdfAtStart = pdf
    try {
      // Both resolution calls are worker round trips on one outline jump.
      // Neither has a cancel; without the shared ceiling a broken named
      // destination left the click with no answer and no explanation while
      // the reader kept looking at the same page.
      const idx = await boundedPdfPageRead(async () => {
        const dest =
          typeof node.dest === 'string' ? await pdf.getDestination(node.dest) : node.dest
        const ref = Array.isArray(dest) ? dest[0] : null
        if (!ref) return null
        return await pdf.getPageIndex(ref)
      })
      if (currentDocId.current !== docAtStart || pdfRef.current !== pdfAtStart) return
      if (idx !== null && Number.isFinite(idx)) {
        const at = destinationPageOf(idx)
        if (at !== null) {
          const want = clampToRange(at, 1, numPages || 1)
          setPage(want)
          // in continuous mode the column has to be moved as well; the page box
          // alone only labels the page, it does not bring it into view
          if (continuous) scheduleFrame(() => {
            if (currentDocId.current === docAtStart && pdfRef.current === pdfAtStart) {
              scrollToPage(want)
            }
          })
        }
      }
    } catch {
      /* outlines pointing at a missing destination are common enough */
    }
  }

  /** The note box follows the selected mark on every scroll, page turn and
   *  keystroke of a draft. `annsByPageNumber` below already indexes the
   *  column by page; the selection does not need to walk the whole table on
   *  those renders for an id that changes far less often than the view. */
  const annsById = useMemo(() => new Map(anns.map((a) => [a.id, a])), [anns])
  const selected = sel === null ? null : annsById.get(sel) || null
  noteSelectionRef.current = selected
  const note = noteForSelection(selected, noteDraft)
  // One press or one click can unmount the box with a draft still in it.
  // The cleanup runs before the next selection renders, so the text goes to
  // the annotation it was typed against rather than being discarded.
  useEffect(() => () => flushNoteRef.current(), [sel])
  const commitNote = () => {
    if (!selected) return
    noteDirty.current = false
    void saveNote(selected.id, note)
  }
  /** One index answers both the visible hint and every page's overlays.
   *  `annsOn(n)` filtered the whole table on demand: the single page asked
   *  once per render, the continuous column once per page. A drag, a scroll,
   *  a zoom or a keystroke in a note draft therefore walked hundreds of
   *  marks and allocated a new array each time. */
  const annsByPageNumber = useMemo(() => {
    const m = new Map<number, Annotation[]>()
    for (const a of anns) {
      // The same rule the old per-page filter used: a positioned mark can
      // span several pages, so it belongs in every one of those buckets.
      for (const n of annotationPages(a)) {
        const arr = m.get(n) ?? []
        arr.push(a)
        m.set(n, arr)
      }
    }
    return m
  }, [anns])
  const pageAnns = annsByPageNumber.get(page) ?? NO_PAGE_ANNOTATIONS
  // One sentence for the visible hint and its tooltip, translated as a whole
  // with the count as a placeholder.
  const hint = t(readerHint(marking), { n: pageAnns.length })

  /** One translated word for every highlight on the page, and one stable
   *  delegate for every row. `setSel` closes over the current document id,
   *  so a live ref keeps the delegate's identity while the answer stays
   *  scoped to the paper now on screen. */
  const highlightLabel = t('高亮')
  const setSelLive = useRef(setSel)
  setSelLive.current = setSel
  const selectAnnotation = useCallback((id: string) => setSelLive.current(id), [])
  const overlayHit = (a: Annotation, r: Rect, index: number) => (
    <OverlayHit
      key={overlayHitKey(a.id, index)}
      id={a.id}
      rect={r}
      note={a.note}
      color={a.color}
      selected={sel === a.id}
      highlightLabel={highlightLabel}
      onSelect={selectAnnotation}
    />
  )

  /** The box being dragged out, before it becomes a highlight. */
  const rubberBand = (d: Rect) => (
    <div
      style={{
        position: 'absolute',
        ...overlayHitBounds(d),
        background: DEFAULT_HIGHLIGHT_COLOR,
        opacity: 0.35,
        pointerEvents: 'none'
      }}
    />
  )

  /** Continuous scroll draws one box per page. The annotation index above
   *  and the find-hit index below are both built once, when their answers
   *  change, rather than once per page per render. */
  const findHitsByPage = useMemo(() => {
    const m = new Map<number, { hit: FindHit; index: number }[]>()
    findHits.forEach((hit, index) => {
      const arr = m.get(hit.page) ?? []
      arr.push({ hit, index })
      m.set(hit.page, arr)
    })
    return m
  }, [findHits])

  /** The query's boxes on page `n`.  The one the caret is on is drawn louder,
   *  because "which of them am I looking at" is the whole point of a count.
   *  The page scan supplies the count and a fallback, but its boxes divide a
   *  text run into equal character slots while the painted layer stretches
   *  the whole run once; on a proportional font the two disagree by whole
   *  words. Measure the characters that are actually on the page instead. */
  const findMarks = (n: number) => {
    const onThisPage = findHitsByPage.get(n) ?? []
    // Measuring the painted layer forces layout and walks every character of
    // the page. Only pages with a hit use those boxes; the column asks for
    // marks on every mounted page, so this is the difference between one
    // measurement per hit page and one per page on each render.
    const exact = shouldMeasureFindLayer(onThisPage.length, findQ)
      ? findLayerRects(layerOf(n), findQ)
      : NO_FIND_RECTS
    return onThisPage.flatMap(({ hit, index }, onPage) =>
      // `index` is global (the count), `exact` is this page's own list.
      (exact[onPage]?.w ? [exact[onPage]!] : hit.rects).map((r, k) => (
        <div
          key={`f-${index}-${k}`}
          className={index === findAt ? 'find-hit cur' : 'find-hit'}
          style={{
            position: 'absolute',
            ...overlayHitBounds(r)
          }}
        />
      ))
    )
  }

  /**
   * The links of one page, as a transparent layer over the paper.
   *
   * Nothing is drawn for them until the pointer is over one: a paper carries
   * dozens of links and a page full of blue boxes is worse than a page without
   * links, because it makes every sentence look like it goes somewhere.  A
   * hover ring and a pointing hand are enough to say "this one does".
   *
   * The whole layer stands down while highlighting is on.  Marking is a drag
   * across the page, and a link in the way would turn every one of those drags
   * into a jump to somewhere the reader was not going.
   *
   * A link that leaves the paper but lands on a paper already in the library
   * is marked as one and answered here: the arrow over the others becomes
   * 库内, and the press opens the shelf's own copy instead of a browser.
   */
  // Held in a ref so the layers below can be memoised.  A paper carries
  // dozens of links a page and the whole column is mounted at once, so that
  // is the better part of a thousand anchors; rebuilt on every render of the
  // window they cost more than a keystroke is allowed to, and rebuilding them
  // is pointless because nothing about them changes.  Memoising hands React
  // the very same element next time and it walks past the whole subtree.
  const revealRef = useRef(reveal)
  revealRef.current = reveal
  const openDocRef = useRef(onOpenDoc)
  openDocRef.current = onOpenDoc
  const linkDocRef = useRef(linkDoc)
  linkDocRef.current = linkDoc

  const built = useRef<{
    links: Record<number, LinkBox[]>
    marking: boolean
    version: number | undefined
    translator: typeof t
    out: Record<number, ReactNode>
  }>({ links: {}, marking: false, version: undefined, translator: t, out: {} })

  const linkLayers = useMemo(() => {
    const last = built.current
    const out: Record<number, ReactNode> = {}
    for (const k of Object.keys(links)) {
      const n = Number(k)
      // `setLazyPageValue` / `inWindow` only ever write integer page keys in
      // the visible window. A foreign key would make `n` NaN and put
      // `out[NaN]` and a `"NaN:0:0"` hotspot key into these identity caches.
      if (!Number.isInteger(n) || n < 1) continue
      if (!links[n].length) continue
      // A batch of pages arriving must not rebuild every page that was
      // already built.  The links of the pages already done are the very
      // same array, so handing their elements straight back is both correct
      // and the whole point: rebuilding a thousand anchors while somebody is
      // typing is what put a keystroke at 181ms in continuous mode, where
      // the pages are walked in batches in the background.
      // the library can change under a page that has already been built — a
      // sync finishing, a paper added — and a link that has since been found
      // on the shelf has to be rebuilt like any other. `linkVersion` is a
      // content version: a star toggle or a download flush does not change it,
      // so this stays a cache hit instead of rebuilding a thousand anchors.
      if (
        last.out[n] !== undefined &&
        last.links[n] === links[n] &&
        last.marking === marking &&
        last.version === linkVersion &&
        // A language change reaches this memo through context, but a cached
        // element tree holds the translator that built its `title` strings.
        // Without the translator in the identity, switching the interface
        // language kept every link's old-language title until the library
        // or the marking mode happened to change.
        last.translator === t
      ) {
        out[n] = last.out[n]
        continue
      }
      out[n] = links[n].map((l, i) => {
        // What a link out of the paper points at may already be on the shelf,
        // and then the browser is the wrong answer: the reader pressed a
        // reference to a paper they own and was handed a landing page for it
        // instead of the PDF on their own disk.  A link to the paper being
        // read is left alone, because opening it here would look like nothing
        // happened at all.
        const hit = l.url ? linkDocRef.current?.(l.url) ?? null : null
        const own = hit && hit.id !== doc.id ? hit : null
        return (
          <a
            key={`l-${i}`}
            className={'pdf-link' + (l.url ? ' ext' : '') + (own ? ' own' : '')}
            href={l.url ?? `#page-${l.page}`}
            title={own ? t('库内：{title}', { title: boundedSkipSampleName(own.title) }) : l.url ? l.url : t('跳到第 {n} 页', { n: l.page ?? 1 })}
            style={{
              position: 'absolute',
              ...overlayHitBounds(l),
              // the layer only claims the pointer when it is allowed to answer it
              pointerEvents: marking ? 'none' : 'auto'
            }}
            onClick={(e) => {
              e.preventDefault()
              e.stopPropagation()
              if (l.page) revealRef.current(l.page)
              else if (own) openDocRef.current?.(own.id)
              else if (l.url) {
                const url = l.url
                // A link the OS refuses is not a broken PDF. `setErr` owns
                // the fatal pane that replaces the whole reader with
                // 「PDF 打开失败」 and a button that re-parses the document;
                // losing the page, the zoom, the find bar and the annotation
                // sidebar over one dead URL is a far worse answer than a
                // dismissible line that says the link did not open.
                void runBoundAcknowledgedAction(
                  () => window.api.openExternal(url),
                  '打开链接失败', t, setMsg
                )
              }
            }}
          />
        )
      })
    }
    built.current = { links, marking, version: linkVersion, translator: t, out }
    return out
  }, [links, marking, linkVersion, doc.id, t])

  const linkMarks = (n: number) => linkLayers[n] ?? null

  /**
   * A citation in the body, answered where the reader is.
   *
   * Meeting "[3]" means going to the end of the paper, counting to the third
   * entry, holding it in mind and coming back — and losing the place on the
   * way.  It is the most frequent interruption in reading a paper and every
   * other reader on this desk answers it by putting the entry under the
   * pointer, so that is what happens here.
   *
   * The whole thing is built to be able to say nothing.  A marker whose every
   * number is not in the list gets no hotspot at all: half a match is how a
   * reader is sent to a paper they did not ask about, and they have no reason
   * to doubt it.
   */
  const entriesRef = useRef<Map<number, string> | null>(null)
  entriesRef.current = list?.entries ?? null
  const refDocRef = useRef(refDoc)
  refDocRef.current = refDoc

  /** The card's showing, placing and closing is one cluster and lives in
   *  `useCiteCard`.  What is left here is turning a marker into an entry —
   *  which needs this page's reference list and the library's own copy —
   *  and building the hotspots those entries hang off. */
  const {
    cite,
    spot: citeSpot,
    cardRef: citeCard,
    show: showCard,
    drop: dropCard,
    keep: keepCard,
    close: clearCard
  } = useCiteCard({ page, docId: doc.id })

  /** A finger has no hover. The controller owns which marker's card a touch
   *  left on screen; the boolean only tells the card whether to show its
   *  close button. Neither joins the page layers' memo dependencies: the
   *  handlers reach the current render through `citeLive` below. */
  const citeTapRef = useRef<CiteTapController | null>(null)
  if (citeTapRef.current === null) citeTapRef.current = createCiteTapController()
  const citeTap = citeTapRef.current
  const [citePinned, setCitePinned] = useState(false)

  /** One exit for the card: the close button, Escape, a page turn, an outside
   *  tap and a second press on the same marker all leave no pin and no
   *  pending hide. */
  const closeCite = () => {
    // A pinch or a trackpad scroll delivers a burst of wheel events per
    // frame (see createZoomWheelSchedule). Without an early exit each one
    // cancels the reach timer and schedules two state setters even though
    // there is no card to close. The handler below is mounted only while a
    // card exists; this guard covers the same turn in which the pin outlives
    // the card by one frame.
    if (!cite && !citePinned && citeTap.pinned() === null) return
    citeTap.clear()
    setCitePinned(false)
    clearCard()
  }
  /** A pinned card has no hover exit: `mouseleave` from the compatibility
   *  events a tap synthesises must not start the 260ms reach timer. */
  const dropCite = () => {
    if (citeTap.pinned() !== null) return
    dropCard()
  }
  const keepCite = () => keepCard()
  const closeCiteRef = useRef(closeCite)
  closeCiteRef.current = closeCite

  // The hook closes its own card when the page or the paper changes. That
  // path must clear the pin too, or the outside-tap listener and the close
  // button state would outlive the card they belong to.
  useEffect(() => {
    if (cite) return
    citeTap.clear()
    setCitePinned(false)
  }, [cite, citeTap])

  // Installed only while a touch card is up, and removed on the way out. A
  // press on the card or on any marker is not "outside": the card's own
  // buttons and the second-press rule handle those.
  useEffect(() => {
    if (!citePinned) return
    const onOutside = (e: PointerEvent) => {
      const target = e.target as Node | null
      if (!target) return
      if (citeCard.current?.contains(target)) return
      if (target instanceof Element && target.closest('.cite-hot')) return
      closeCiteRef.current()
    }
    document.addEventListener('pointerdown', onOutside, true)
    return () => document.removeEventListener('pointerdown', onOutside, true)
  }, [citePinned, citeCard])

  const showCite = (m: CiteMark, el: HTMLElement) => {
    const ents = entriesRef.current
    keepCite()
    if (!ents) return
    const items = m.nums
      .map((n) => ({ n, text: ents.get(n) ?? '' }))
      .filter((x) => x.text)
      .map((x) => {
        const d = refDocRef.current?.(x.text) ?? null
        return { ...x, doc: d ? { id: d.id, title: d.title } : null }
      })
    if (!items.length) return
    showCard(items, el)
  }

  /** The card's 复制 button answers through the window's one clipboard
   *  channel and the reader's closeable status line, so a refused write says
   *  so instead of claiming 已复制. A 44px touch button invites a second press
   *  before the first invoke answers; the same pane-wide gate the notes view
   *  uses keeps the clipboard and the status line telling one story. */
  const citeCopyGate = useRef(createClipboardGate())
  const [citeCopying, setCiteCopying] = useState(false)
  const copyCiteItems = async (items: { n: number; text: string }[]) => {
    const text = citeCardCopyText(items)
    if (!text || !citeCopyGate.current.claim()) return
    // The clipboard channel carries an eight-second ceiling. The reader can
    // switch papers while it is out, and the viewer does not remount on a
    // row change: the receipt, the failure line and the busy state all have
    // to be checked against the epoch that asked for them, like download.
    const id = doc.id
    const at = downloadScope.current.epoch()
    const current = () => downloadScope.current.isCurrent(id, at)
    setCiteCopying(true)
    try {
      const ok = await runBoundAcknowledgedAction(
        () => window.api.copyText(text),
        '复制失败', t, (message) => { if (current()) setMsg(message) }
      )
      if (ok && current()) setMsg(t('已复制'))
    } finally {
      // The gate is a ref, so it always has to come back; the state belongs
      // to this document alone.
      citeCopyGate.current.release()
      if (current()) setCiteCopying(false)
    }
  }

  /** The page layers are memoised, so the delegates they capture are stable
   *  wrappers over this ref. A tap decision, a hover and the click echo all
   *  read the current controller, message line and translator. */
  const citeLive = useRef<{
    down: (e: React.PointerEvent, key: string, m: CiteMark) => void
    enter: (m: CiteMark, el: HTMLElement, key: string) => void
    blocksJump: (key: string) => boolean
  }>({ down: () => {}, enter: () => {}, blocksJump: () => false })
  citeLive.current = {
    down(e, key, m) {
      const decision = citeTap.tap(e.pointerType, key)
      if (decision === 'mouse') return
      // A press on a marker is not a press on the page: while the tool is off
      // it must not begin a text selection or a highlight gesture.
      e.stopPropagation()
      if (decision === 'dismiss') {
        closeCite()
        return
      }
      setCitePinned(true)
      showCite(m, e.currentTarget as HTMLElement)
    },
    enter(m, el, key) {
      citeTap.hover(undefined, key)
      setCitePinned(citeTap.pinned() !== null)
      showCite(m, el)
    },
    blocksJump(key) {
      return citeTap.blocksJump(key)
    }
  }
  const onCiteDown = useCallback(
    (e: React.PointerEvent, key: string, m: CiteMark) => citeLive.current.down(e, key, m),
    []
  )
  const onCiteEnter = useCallback(
    (m: CiteMark, el: HTMLElement, key: string) => citeLive.current.enter(m, el, key),
    []
  )
  const onCiteBlocksJump = useCallback((key: string) => citeLive.current.blocksJump(key), [])

  // Built once per page, for the same reason the links are: a column holding
  // every marker in a fifty-page paper is not to be rebuilt on a keystroke.
  const citeBuilt = useRef<{
    marks: Record<number, CiteMark[]>
    entries: Map<number, string> | null
    marking: boolean
    translator: typeof t
    out: Record<number, ReactNode>
  }>({ marks: {}, entries: null, marking: false, translator: t, out: {} })

  const citeLayers = useMemo(() => {
    const last = citeBuilt.current
    const ents = entriesRef.current
    const out: Record<number, ReactNode> = {}
    for (const k of Object.keys(marks)) {
      const n = Number(k)
      if (!Number.isInteger(n) || n < 1) continue
      if (
        last.out[n] !== undefined &&
        last.marks[n] === marks[n] &&
        last.entries === ents &&
        last.marking === marking &&
        // `aria-label` is the accessible name of every citation hotspot.
        // It is translated when the element is built, so a cached layer
        // must not outlive the translator that produced it.
        last.translator === t
      ) {
        out[n] = last.out[n]
        continue
      }
      out[n] = (marks[n] ?? []).flatMap((m, i) =>
        // every number, not any number: `[1-3]` where 2 cannot be read is not
        // a citation pointing at 1 and 3
        !ents || !m.nums.every((x) => ents.has(x))
          ? []
          : m.rects.map((r, j) => {
              const key = citeHotspotKey(n, i, j)
              return (
                <div
                  key={`c-${i}-${j}`}
                  className="cite-hot"
                  // While highlighting is on the layer has no pointer events
                  // and leaves the tab order, so advertising a button here
                  // put a dozen unactivatable entries in the reader's button
                  // list. The role comes back with the layer.
                  role={marking ? undefined : 'button'}
                  aria-hidden={marking || undefined}
                  tabIndex={marking ? -1 : 0}
                  aria-label={t('引文 [{nums}]', { nums: m.nums.join(', ') })}
                  style={{
                    position: 'absolute',
                    ...overlayHitBounds(r),
                    // the layer stands down while highlighting is on, exactly
                    // as the links do: a drag across the page must not stop on
                    // a card on its way
                    pointerEvents: marking ? 'none' : 'auto'
                  }}
                  onPointerDown={(e) => onCiteDown(e, key, m)}
                  onMouseEnter={(e) => onCiteEnter(m, e.currentTarget, key)}
                  onMouseLeave={dropCite}
                  onFocus={(e) => showCite(m, e.currentTarget)}
                  onBlur={dropCite}
                  onKeyDown={(e) => {
                    if (e.key === 'Escape') {
                      if (!isSingleEscapePress(e)) return
                      // One Escape closes only the citation card; without
                      // stopPropagation the window leaves the reader too.
                      e.preventDefault()
                      e.stopPropagation()
                      closeCite()
                    } else if (isActivationKey(e)) {
                      e.preventDefault()
                      e.stopPropagation()
                      // and pressing one turns to the list, which is where the
                      // entry is written out in full. The shared rule also
                      // refuses key repeat, so a held Enter cannot keep
                      // switching the right pane to the references view.
                      if (refPage) revealRef.current(refPage)
                    }
                  }}
                  onClick={() => {
                    if (onCiteBlocksJump(key)) return
                    if (refPage) revealRef.current(refPage)
                  }}
                />
              )
            })
      )
    }
    citeBuilt.current = { marks, entries: ents, marking, translator: t, out }
    return out
  }, [marks, list, marking, refPage, t])

  const citeMarks = (n: number) => (refPage ? (citeLayers[n] ?? null) : null)

  /**
   * Both ways this can fail — an `{ error }` reply and a rejected IPC call —
   * used to leave `busy` set, so the button stayed on 下载中… forever with no
   * way to try again. One boundary covers both, and the reason decides which
   * of the two buttons below comes back.
   */
  // The epoch below is read, not incremented: two presses in the same frame
  // take the same `at` and both pass `current()`. A ref claim is the only
  // synchronous gate for the two no-PDF actions, as it is for the copy card.
  const downloadClaim = useRef(createPressClaim())
  const tokenClaim = useRef(createPressClaim())
  const download = async () => {
    if (busy) return
    if (!downloadClaim.current.claim()) return
    const id = doc.id
    const at = downloadScope.current.epoch()
    /** A download is a cloud round trip for this paper. The reader does not
     *  remount when the row changes, so every answer must be checked against
     *  the epoch that asked before it writes the shared busy state, the
     *  credential button or the message line. */
    const current = () => downloadScope.current.isCurrent(id, at)
    setBusy(true)
    setDownloadNeedsToken(false)
    setMsg(t('正在从云端下载…'))
    try {
      // The `{ error }` reply and the rejected IPC call were both covered,
      // but a channel that never answered still held `busy` and the
      // 「正在从云端下载…」 line for the rest of the session. The ceiling is
      // longer than a catalogue call because a large PDF over a slow link is
      // real work; it is still shorter than forever.
      const r = await raceWithTimeout(
        window.api.downloadPdf(id), IPC_PDF_DOWNLOAD_TIMEOUT_MS
      )
      if (!current()) return
      if (r.ok && r.path) {
        setMsg(t('已保存到 {path}', { path: r.path }))
        onLocalPdf?.(id, r.path)
      } else {
        console.warn('[mendeley-ng] downloadPdf:', failureDetail(r.error))
        setDownloadNeedsToken(classifyActionFailure(r.error) === 'auth')
        setMsg(friendlyError(r.error, t('下载失败'), t))
      }
    } catch (e) {
      console.warn('[mendeley-ng] downloadPdf:', failureDetail(e))
      if (!current()) return
      setDownloadNeedsToken(classifyActionFailure(e) === 'auth')
      setMsg(friendlyError(e, t('下载失败'), t))
    } finally {
      downloadClaim.current.release()
      if (current()) setBusy(false)
    }
  }

  /**
   * No file on disk.  Which of the three ways out applies depends on whether
   * Mendeley has a copy, and on whether the failure to fetch it was about
   * the credential. That is a classified state now: the visible sentence is
   * friendly text and cannot be searched for an error code.
   */
  if (!doc.localPdf) {
    const noToken = downloadNeedsToken
    /** The message is focusable so a keyboard reader can dismiss it. The
     *  pane is not mounted on this branch, so the caret has to go to the one
     *  action still here rather than falling back to <body> and restarting
     *  the Tab order from the top of the window. */
    const dismissMsg = (box: HTMLDivElement) => {
      const wasHere = document.activeElement === box
      const next = box.parentElement?.querySelector<HTMLButtonElement>('.ft-empty-action:not(:disabled)')
      setMsg(null)
      if (wasHere) next?.focus()
    }
    return (
      <div className="empty">
        <p>{t('这篇还没有本地 PDF。')}</p>
        <p className="sub">
          {t(doc.file_attached
            ? 'Mendeley 云端有这篇的附件，可以直接下载。'
            : 'Mendeley 云端没有这篇的附件，得自己找一份。把 PDF 拖进窗口会新建一条文献，不会挂到当前这条；要给这条补上本地文件，请把它放进设置里的 PDF 目录，文件名按「作者 - 年份 - 标题.pdf」，再在设置里重选一次目录按标题匹配。')}
        </p>
        {/*
         * The sentence above sends the reader to settings twice, but on
         * this branch there was nothing to press: no cloud attachment to
         * download and no credential to import. Give that sentence its own
         * way out instead of making the reader find the settings menu four
         * panes away. The other two branches keep exactly one action each.
         */}
        {!doc.file_attached && (
          <button className="ft-empty-action" onClick={onOpenSettings}>
            {t('打开设置')}
          </button>
        )}
        {doc.file_attached && !noToken && (
          <button
            className="ft-empty-action"
            onClick={download}
            disabled={busy}
            aria-busy={busy}
          >
            {t(busy ? '下载中…' : '从云端下载 PDF')}
          </button>
        )}
        {noToken && (
          <button
            className="ft-empty-action"
            disabled={importingToken}
            aria-busy={importingToken}
            onClick={async () => {
              if (!tokenClaim.current.claim()) return
              const id = doc.id
              const at = downloadScope.current.epoch()
              const current = () => downloadScope.current.isCurrent(id, at)
              setImportingToken(true)
              try {
                // The native picker holds 「导入中…」 and its disabled
                // button. A lost channel has no rejection for the catch to
                // report, so the reader's only way out used to be switching
                // to another paper and back. The reader browsing a network
                // share gets the long dialog ceiling, not a false failure.
                const r = await userDialogAnswer(window.api.importToken())
                if (!current()) return
                if (r?.ok) {
                  setMsg(null)
                  setDownloadNeedsToken(false)
                  // The button says "import the credential then download".
                  // Once the credential is in place the only thing missing
                  // is the download the reader already asked for, so finish
                  // it instead of making them find the button that just
                  // reappeared and press it a second time.
                  void download()
                } else {
                  setMsg(friendlyError(r?.error, t('导入授权文件失败'), t))
                }
              } catch (e) {
                if (!current()) return
                setMsg(friendlyError(e, t('导入授权文件失败'), t))
              } finally {
                tokenClaim.current.release()
                if (current()) setImportingToken(false)
              }
            }}
          >
            {t(importingToken ? '导入中…' : '导入授权文件后再下载')}
          </button>
        )}
        {/* The download and credential-import failures are the last pdf-msg
            that could not be put aside. It stayed until the paper changed,
            which on a failed download is the whole session, and it was the
            only press surface in the well without a coarse 44px answer area. */}
        {msg && (
          <div
            className="pdf-msg"
            role="alert"
            tabIndex={0}
            aria-label={msg}
            title={msg}
            onClick={(e) => dismissMsg(e.currentTarget)}
            onKeyDown={(e) => {
              // No bare key comparison: a held Escape used to dismiss twice.
              if (!isActivationKey(e) && !isSingleEscapePress(e)) return
              e.preventDefault()
              e.stopPropagation()
              dismissMsg(e.currentTarget)
            }}
          >
            {msg}
          </div>
        )}
      </div>
    )
  }
  if (err) {
    return (
      // The retry button is already here; without a live region the reason
      // for the failure is the one thing a screen reader never hears, while
      // the other three fault lines in this viewer are announced.
      <div className="empty" role="alert">
        <p>{t('PDF 打开失败。')}</p>
        <p className="sub">{err}</p>
        <button className="ft-empty-action" onClick={() => setOpenRetry((n) => n + 1)}>
          {t('重试打开')}
        </button>
      </div>
    )
  }

  /** One bundle per reader render, not one set of props per wrapper: the
   *  boundary compares a single identity for the mounted rows and skips it
   *  entirely for the rest. The functions inside close over this render's
   *  answers, so a mounted row can never show a stale highlight or find hit. */
  const contPageContent: ContinuousPageContent = {
    findMarks,
    linkMarks,
    citeMarks,
    overlayHit,
    rectsFor,
    rubberBand,
    annsByPageNumber,
    drag,
    dragPage,
    canvas: contRefs.canvas,
    layer: contRefs.layer,
    onDown: onPageDown,
    onMove: onPageMove,
    onUp: onPageUp,
    onCancel: onPageCancel
  }

  return (
    <div
      className="pdf-pane"
      ref={paneRef}
      tabIndex={0}
      role="group"
      aria-label={t('PDF 阅读区')}
      aria-keyshortcuts={paneAccessibleKeys(continuous)}
      onKeyDown={onPaneKey}
    >
      <div className="pdf-bar">
        <button
          onClick={() => goPage(page - 1)}
          disabled={page <= 1}
          title={t('上一页')} aria-label={t('上一页')}
        >
          ←
        </button>
        <input
          className="pdf-page-input"
          value={pageDraft}
          inputMode="numeric"
          aria-label={t('页码输入框')}
          aria-describedby="pdf-total-pages"
          aria-keyshortcuts="Enter Escape"
          maxLength={PAGE_DRAFT_CAP}
          onChange={(e) => setPageDraft(clipInputText(e.target.value, PAGE_DRAFT_CAP).text)}
          onBlur={commitPageDraft}
          onKeyDown={(e) => {
            // Enter that confirms an IME candidate is not a page jump.
            if (shouldCommitOnEnter(e)) { e.preventDefault(); commitPageDraft(); paneRef.current?.focus() }
            else if (e.key === 'Escape') {
              // A held Escape or a composition's cancelling Escape must not
              // discard the draft over and over; the window-level handler
              // owns nothing on this key either.
              if (!isSingleEscapePress(e)) return
              // One Escape gives up the draft only. Without stopPropagation the
              // window-level handler sees the same key and leaves the reader.
              e.preventDefault()
              e.stopPropagation()
              setPageDraft(String(page))
              // Blur used to hand the caret to <body>, where the pane's
              // paging keys stop answering. onBlur still commits the draft.
              paneRef.current?.focus()
            }
          }}
        />
        <span id="pdf-total-pages" role="status" aria-live="polite">
          / {numPages || '…'}
        </span>
        <button
          onClick={() => goPage(page + 1)}
          disabled={page >= numPages}
          title={t('下一页')} aria-label={t('下一页')}
        >
          →
        </button>
        <span className="pdf-bar-gap" />
        <button
          title={t('缩小（Ctrl + 滚轮也行）')} aria-label={t('缩小')}
          onClick={() => {
            setZoomMode('manual')
            setScale((s) => clampScale(s - 0.2))
          }}
        >
          −
        </button>
        <span
          className="pdf-zoom-val"
          role="status"
          aria-live="polite"
          title={t('按住 Ctrl 滚动滚轮即可缩放')}
        >
          {/* Ctrl + 滚轮把上百个 wheel 事件合成每帧一次 scale 写
              （zoomWheelSchedule.ts）。整段数值挂在这个 polite 区域里时，
              一次捏合会排进几十句「131% 132%…」，盖掉其它状态播报。
              数字留在可见文本里供读屏定位，但自己的子树不参与自动播报；
              区内另留一句稳定文本，区域本身仍是 role=status。 */}
          <span aria-live="off">{Math.round(scale * 100)}%</span>
          <span className="sr-only">{t('按住 Ctrl 滚动滚轮即可缩放')}</span>
        </span>
        <button
          title={t('放大（Ctrl + 滚轮也行）')} aria-label={t('放大')}
          onClick={() => {
            setZoomMode('manual')
            setScale((s) => clampScale(s + 0.2))
          }}
        >
          ＋
        </button>
        <button
          className={zoomMode === 'fit-width' ? 'primary' : ''}
          aria-pressed={zoomMode === 'fit-width'}
          title={t('缩放到页宽，跟着窗口一起变')}
          onClick={() => applyZoomMode('fit-width')}
        >
          {t('适宽')}
        </button>
        <button
          className={zoomMode === 'fit-page' ? 'primary' : ''}
          aria-pressed={zoomMode === 'fit-page'}
          title={t('缩放让整页完整可见')}
          onClick={() => applyZoomMode('fit-page')}
        >
          {t('整页')}
        </button>
        <button
          className={continuous ? 'primary' : ''}
          aria-pressed={continuous}
          title={t('所有页排成一列连续滚动，而不是一次一页')}
          onClick={onToggleContinuous}
        >
          {t('连续')}
        </button>
        <button
          className={side === 'outline' ? 'primary' : ''}
          aria-pressed={side === 'outline'}
          disabled={!outline?.length}
          title={t(outline?.length ? '显示 PDF 目录' : '这个 PDF 没有目录')}
          onClick={() => setSide((v) => (v === 'outline' ? 'none' : 'outline'))}
        >
          {t('目录')}
          {/* A disabled button cannot take focus, so its title never reaches
              a screen reader or a long press. The reason has to be part of
              the button's own accessible name, like the other menu reasons. */}
          {!outline?.length && (
            <span className="sr-only"> · {t('这个 PDF 没有目录')}</span>
          )}
        </button>
        <button
          className={marking ? 'primary' : ''}
          aria-pressed={marking}
          title={t(
            marking
              ? '高亮已开启：在页面上拖选即生成高亮。再点一次关掉，拖选就只是选中文字'
              : '开启后，在页面上拖选即生成高亮。关闭时拖选只是选中文字，可以直接复制'
          )}
          onClick={() => setMarking((v) => !v)}
        >
          {t('高亮')}
        </button>
        <button
          className={side === 'anns' ? 'primary' : ''}
          aria-pressed={side === 'anns'}
          title={t('列出本篇全部标注，点一条跳到那一页')}
          onClick={() => setSide((v) => (v === 'anns' ? 'none' : 'anns'))}
        >
          {t('标注')} {anns.length ? `(${anns.length})` : ''}
        </button>
        <button
          className={findOpen ? 'primary' : ''}
          aria-pressed={findOpen}
          title={t('在这篇 PDF 里查找文字  (Ctrl+F)')}
          aria-keyshortcuts={SHORTCUT_ACCESSIBLE_KEYS.find}
          onClick={() => {
            setFindOpen((v) => {
              if (!v) scheduleFrame(() => findInput.current?.focus())
              return !v
            })
          }}
        >
          {t('查找')}
        </button>
        <span className="grow" />
        <button
          onClick={syncCloud}
          disabled={busy}
          aria-busy={busy}
          title={t('把云端标注取回本篇，并上传还没同步的高亮')}
        >
          {t('云同步标注')}
        </button>
        <span
          className="pdf-hint dim-text"
          title={justMade ? t('已高亮') : hint}
        >
          {justMade ? (
            // what the reader just did, and the way out of it.  It replaces the
            // mode hint for those few seconds because that is the moment the
            // hint is least useful and the mistake is most likely
            <>
              {t('已高亮')} ·{' '}
              <button
                className="mini-btn"
                title={t('撤销这条高亮')}
                onClick={() => {
                  const id = doc.id
                  const at = downloadScope.current.epoch()
                  void undoHighlight(justMade)
                    .catch((e) => reportEditFailure(e, '撤销失败', id, at))
                    // The report above is itself a derived answer. A throwing
                    // translator or reporter used to reach App's global
                    // unhandledrejection banner over one optional edit.
                    .catch((e) => ignoreFailure(FAILURE.annotationEditTail, e))
                }}
              >
                {t('撤销')}
              </button>
            </>
          ) : (
            hint
          )}
        </span>
        {/* A highlight landing is a few-seconds receipt with an undo button.
            Announce it without turning the button into presentational text:
            the flash line keeps its own hint geometry and title. */}
        {justMade && (
          <span className="sr-only" role="status">{t('已高亮')}</span>
        )}
      </div>

      {/* Parsing a large PDF is several seconds on a cold disk. Until now the
          pane showed a blank canvas with every page button disabled and only
          `/ …` in the page box, which reads as a crash rather than a wait. */}
      {!pdf && (
        <div className="pdf-opening" role="status" aria-busy="true">
          <span className="busy-dot" />
          {t('正在打开 PDF…')}
        </div>
      )}

      {/* The find bar used to be a row of its own under the toolbar, which put
          the count somewhere the reader is not looking: the matches are in the
          page, and so is the number that says how many there are.  It floats
          over the top right corner of the page instead, which is also where it
          does not push the page down every time it is opened. */}

      {msg && (
        <div
          className="pdf-msg"
          role="status"
          tabIndex={0}
          aria-label={msg}
          title={msg}
          onClick={(e) => {
            // The keyboard arm below hands the caret back to the pane. A
            // mouse reader who clicked the focusable line and then pressed
            // the same line to dismiss it used to land on <body> instead,
            // where the paging keys stop answering until the page is clicked.
            const box = e.currentTarget
            const wasHere = document.activeElement === box
            setMsg(null)
            if (wasHere) paneRef.current?.focus()
          }}
          onKeyDown={(e) => {
            // The error line above already uses `isActivationKey`: a press on
            // the line itself, once, with no IME candidate being confirmed.
            // This status line used a hand-written key list instead, so a
            // held Enter repeated the dismissal and a CJK composition's
            // confirming Enter closed the status line too.
            if (isComposingKey(e)) return
            const activation = isActivationKey(e)
            if (!activation && !(e.key === 'Escape' && !e.repeat && e.target === e.currentTarget)) return
            e.preventDefault()
            // Dismissing this status line must not also answer the
            // window-level Escape and leave the reading view.
            e.stopPropagation()
            // The line is focusable so a keyboard reader can dismiss it.
            // Unmounting it used to drop the caret on <body>, where the
            // pane's Space / PageDown / Home / End keys stop answering
            // until the page is clicked again.
            const box = e.currentTarget
            const wasHere = document.activeElement === box
            setMsg(null)
            if (wasHere) paneRef.current?.focus()
          }}
        >
          {msg}
        </div>
      )}

      {/* One damaged page used to leave a blank box with no way out except
          scrolling away and hoping the next pass drew it. */}
      {continuous && paintFailure !== null && (
        <div className="pdf-msg paint-fail" role="alert">
          <span>{t('第 {n} 页没能显示', { n: paintFailure })}</span>
          <button className="mini-btn" onClick={retryPaint}>{t('重试绘制')}</button>
          <button className="mini-btn" onClick={dismissPaintFailure}>{t('忽略')}</button>
        </div>
      )}

      {selected && (
        <div className="ann-box">
          <span className="dim-text">{t('颜色')}</span>
          {PALETTE.map((c) => (
            <button
              key={c}
              className="swatch"
              style={{ background: c }}
              data-selected={selected.color === c ? 'true' : undefined}
              onClick={() => {
                const id = doc.id
                const at = downloadScope.current.epoch()
                void recolor(selected.id, c)
                  .catch((e) => reportEditFailure(e, '修改高亮颜色失败', id, at))
                  .catch((e) => ignoreFailure(FAILURE.annotationEditTail, e))
              }}
              title={c}
              aria-label={t('把高亮改成 {color}', { color: c })}
              aria-pressed={selected.color === c}
            />
          ))}
          <span className="grow" />
          <button className="danger" onClick={() => {
            const id = doc.id
            const at = downloadScope.current.epoch()
            void remove(selected.id)
              .catch((e) => reportEditFailure(e, '删除标注失败', id, at))
              .catch((e) => ignoreFailure(FAILURE.annotationEditTail, e))
          }}>
            {t('删除')}
          </button>
          <input
            aria-label={t('笔记…')}
            placeholder={t('笔记…')}
            // Enter commits one annotation write; Escape is not this box's key,
            // so announce only the key it really answers.
            aria-keyshortcuts={SHORTCUT_ACCESSIBLE_KEYS.dialogSubmit}
            value={note}
            maxLength={MAX_NOTE_TEXT}
            aria-describedby={atInputCap(note, MAX_NOTE_TEXT) ? 'pdf-note-cap-hint' : undefined}
            onChange={(e) => {
              noteDirty.current = true
              setNoteDraft({ id: selected.id, text: clipInputText(e.target.value, MAX_NOTE_TEXT).text })
            }}
            onBlur={commitNote}
            onKeyDown={(e) => {
              // A note typed with an input method ends its candidate with
              // Enter; that press must not save the half-composed note.
              if (shouldCommitOnEnter(e)) commitNote()
            }}
            className="pdf-note-input"
          />
          {atInputCap(note, MAX_NOTE_TEXT) && (
            <span id="pdf-note-cap-hint" className="cap-hint sr-only" aria-live="off">
              {noteCapMessage}
            </span>
          )}
        </div>
      )}

      {/* A row of its own, above the page.  It used to float over the top
          right of the PDF and hid the first lines of the paper; taking one
          row costs a little height but covers no text.  It stays OUTSIDE
          .pdf-scroll on purpose: page tops, hit rectangles and continuous
          scrolling are all measured inside that box, so nothing downstream
          has to learn about this row. */}
      {findOpen && (
        <div className="pdf-find">
          {/* A native suggestion list, like the library's search box: it
              follows the input's own focus and keyboard, adds no layer to
              the Esc stack, and is invisible when there is no history. */}
          <datalist id="pdf-find-history">
            {findRecent.map((term) => (
              <option key={term} value={term} />
            ))}
          </datalist>
          <input
            ref={findInput}
            value={findQ}
            list="pdf-find-history"
            aria-label={t('在这篇 PDF 里查找…')}
            placeholder={t('在这篇 PDF 里查找…')}
            title={t('聚焦后按 ↓ 选最近用过的搜索词')}
            aria-keyshortcuts={SHORTCUT_ACCESSIBLE_KEYS.pdfFind}
            // The same cap as the two corpus search channels: this phrase
            // becomes a needle for `indexOf` over the whole text layer and
            // for a page-by-page `getTextContent` walk.
            maxLength={MAX_SEARCH_QUERY}
            aria-describedby={atInputCap(findQ, MAX_SEARCH_QUERY) ? 'pdf-find-cap-hint' : undefined}
            onChange={(e) => setFindQ(clipInputText(e.target.value, MAX_SEARCH_QUERY).text)}
          />
          {atInputCap(findQ, MAX_SEARCH_QUERY) && (
            // The find bar is a nowrap scrolling row: an sr-only described
            // line keeps the buttons and the hit count exactly where they
            // were, without a second live announcement on focus.
            <span id="pdf-find-cap-hint" className="cap-hint sr-only" aria-live="off">
              {findCapMessage}
            </span>
          )}
          <button
            disabled={!findHits.length}
            title={t('上一个 (Shift+Enter)')} aria-label={t('上一个匹配')}
            aria-keyshortcuts={SHORTCUT_ACCESSIBLE_KEYS.pdfFindPrev}
            onClick={() => gotoHit(findAt - 1)}
          >
            ↑
          </button>
          <button
            disabled={!findHits.length}
            title={t('下一个 (Enter / F3)')} aria-label={t('下一个匹配')}
            aria-keyshortcuts={SHORTCUT_ACCESSIBLE_KEYS.pdfFindNext}
            onClick={() => gotoHit(findAt + 1)}
          >
            ↓
          </button>
          <span className="find-count" aria-live="off" title={findCountLine}>
            {findCountLine}
          </span>
          <button
            title={t('关闭 (Esc)')}
            aria-label={t('关闭查找')}
            aria-keyshortcuts={SHORTCUT_ACCESSIBLE_KEYS.pdfFindClose}
            // The press itself focuses this button, which unmounts with the
            // bar. Give the caret back to the pane so the paging keys the
            // shortcut list promises keep working without another click.
            onClick={() => { closeFind(); paneRef.current?.focus() }}
          >
            ×
          </button>
        </div>
      )}

      {/* a card is pinned to a spot on the page, so the page moving out from
          under it has to take it with it */}
      <div className="pdf-body" onWheel={cite || citePinned ? closeCite : undefined}>
        {side !== 'none' && (
          <div className="pdf-outline">
            {side === 'outline'
              ? (outline ?? []).slice(0, limit).map((r, i) => (
                  // A real button: the outline used to be a div with a hover
                  // rule and no way to reach a heading from the keyboard.
                  <button
                    type="button"
                    key={i}
                    className="ol-row"
                    // The folder tree's own indent: 8px / 16px steps that
                    // follow the UI font instead of two hardcoded numbers.
                    style={{ paddingLeft: `calc(var(--tree-indent) + ${r.depth} * var(--tree-step))` }}
                    title={r.node.title}
                    onClick={() => goTo(r.node)}
                  >
                    {r.node.title || t('(无标题)')}
                  </button>
                ))
              : annsByPage.slice(0, limit).map((a) => (
                  <button
                    type="button"
                    key={a.id}
                    className="ol-row"
                    onClick={() => {
                      // `goPage` is the one jump that clamps to the open PDF
                      // and scrolls the continuous column. A row restored
                      // from a damaged file used to set `page` directly, so
                      // `pNaN` in this list also put the renderer on a page
                      // pdf.js cannot hand out.
                      if (!Number.isInteger(a.page) || a.page < 1) return
                      setSel(a.id)
                      goPage(a.page)
                    }}
                    title={boundedSkipSampleName(a.note || a.text || t('高亮'))}
                  >
                    <span
                      className="ann-dot"
                      style={{ background: annotationDotColor(a.color) }}
                    />
                    <span className="pg">
                      {Number.isInteger(a.page) && a.page >= 1 ? `p${a.page}` : ''}
                    </span>
                    {a.note || a.text || t(a.type === 'note' ? '笔记' : '高亮')}
                  </button>
                ))}
            {/* A failed read is not an empty paper. The old branch answered
                「这篇还没有标注」 and hid every highlight rectangle with no
                error line and no way to ask again. The live region is only
                the sentence, so the retry button stays out of it. */}
            {side === 'anns' && loadFailed && (
              <div className="empty ann-load-failed">
                <p role="alert">{t('标注没读出来')}</p>
                <button className="ft-empty-action" onClick={retryAnnotations}>
                  {t('重新读取标注')}
                </button>
              </div>
            )}
            {side === 'anns' && !annsByPage.length && !loadFailed && (
              <div className="empty" style={{ padding: '0.4rem 0.6rem' }}>
                {/* A terminal state should end in a press. Closing the side
                    pane hands the caret back to the page, where dragging over
                    text is what actually creates the first highlight. */}
                <p>{t('这篇还没有标注')}</p>
                <button
                  className="ft-empty-action"
                  onClick={() => { setSide('none'); paneRef.current?.focus() }}
                >
                  {t('回到页面，拖选文字即可高亮')}
                </button>
              </div>
            )}
            {more && (
              <div className="ft-more-pager">
                <button className="ft-empty-action" onClick={() => setSidePage(more)}>
                  {t('再显示 {n} 条…', { n: remainingCount(sidePage, sideKey, sideCount) })}
                </button>
              </div>
            )}
            <ResultCapHint total={sideCount} shown={limit} t={t} advice="none" />
          </div>
        )}
        {!continuous ? (
          <div className="pdf-scroll" ref={scrollRef}>
            <div
              ref={wrapRef}
              className={marking ? 'marking' : undefined}
              style={{ position: 'relative', display: 'inline-block' }}
              onPointerDown={onPageDown}
              onPointerMove={onPageMove}
              onPointerUp={onPageUp}
              onPointerCancel={onPageCancel}
            >
              <canvas ref={canvasRef} style={{ display: 'block' }} />
              {pageAnns.map((a) =>
                rectsFor(a, page).map((r, i) => overlayHit(a, r, i))
              )}
              {findMarks(page)}
              {drag && rubberBand(drag)}
              {/* invisible, selectable, the reason highlights follow words */}
              <div className="tx-layer" ref={layerRef} />
              {linkMarks(page)}
              {/* over the links: a citation that is also a link is a citation
                  first, and the card says more than the jump does */}
              {citeMarks(page)}
            </div>
          </div>
        ) : (
          <div
            className="pdf-scroll pdf-cont"
            ref={contRef}
            onScroll={onContScroll}
          >
            {/* One wrapper per page: the sum of their heights is the scroll
                range, and the observer watches them to know where the reader
                is. Only a window around that place mounts a canvas, a text
                layer and the overlays -- an unpainted canvas is not free, and
                a long paper does not need hundreds of them at once. */}
            {contPageNumbers.map((n) => {
              const box = continuousPageBox(sizes[n], scale, PGAP)
              const mounted = pageInWindow(n, pageWindow)
              return (
                <ContinuousPage
                  key={n}
                  n={n}
                  h={box.h}
                  w={box.w}
                  marking={marking}
                  mounted={mounted}
                  content={contPageContent}
                />
              )
            })}
          </div>
        )}

      </div>

      {/* The card hangs off the pane rather than the page: the paper sits in a
          box that scrolls, and a card inside it would be cut off at that
          box's edge.  Fixed placement escapes the clip, at the cost of having
          to be placed by hand — and of having to be moved when the page does,
          which is why scrolling drops it. */}
      {cite && (
        <div
          ref={citeCard}
          className="cite-pop"
          style={{
            position: 'fixed',
            left: citeSpot?.left ?? 0,
            top: citeSpot?.top ?? 0,
            visibility: citeSpot ? 'visible' : 'hidden'
          }}
          role="group"
          aria-label={t('引文预览')}
          onMouseEnter={keepCite}
          onMouseLeave={dropCite}
          onFocus={keepCite}
          onBlur={dropCite}
          onKeyDown={(e) => {
            if (e.key === 'Escape') {
              // A held or composing Escape is not a dismissal.
              if (isComposingKey(e) || e.repeat) return
              e.preventDefault()
              e.stopPropagation()
              // Hand the caret back to the pane.
              const card = e.currentTarget
              const wasInside = card.contains(document.activeElement)
              closeCite()
              if (wasInside) paneRef.current?.focus()
            }
          }}
        >
          {/* A card a finger left on screen has no hover exit, so it gets its
              own close button. 复制 is on every card: pasting one entry into
              a draft is what the card is for, and a mouse reader should not
              have to open the paper to do it. */}
          <div className="cite-pop-head">
            <button
              type="button"
              className="cite-copy"
              title={t('复制引文')}
              disabled={citeCopying}
              aria-busy={citeCopying || undefined}
              onClick={() => void copyCiteItems(cite.items).catch((e) => ignoreFailure(FAILURE.clipboardAnswerTail, e))}
            >
              {t('复制引文')}
            </button>
            {citePinned && (
              <button
                type="button"
                className="cite-close"
                title={t('关闭引文预览')}
                aria-label={t('关闭引文预览')}
                onClick={closeCite}
              >
                ×
              </button>
            )}
          </div>
          {cite.items.map((it, i) => (
            <div key={i} className="cite-row">
              <span className="cite-no">[{it.n}]</span>
              <span className="cite-tx" title={boundedSkipSampleName(it.text)}>{it.text}</span>
              {/* One marker can name several entries, but a draft usually
                  wants just one of them. The card-wide button copies the
                  whole list; this press takes the single line beside it,
                  with the same numbered prefix and the same short ceiling,
                  failure line and 「已复制」 receipt as every other value
                  on screen. */}
              <CopyValueButton
                value={citeCardCopyText([it])}
                label="复制这条引文"
                failure="复制失败"
                onErr={setMsg}
              />
              {it.doc && (
                <button
                  className="cite-open"
                  title={boundedSkipSampleName(it.doc.title)}
                  onClick={() => {
                    const id = it.doc?.id
                    closeCite()
                    if (id) onOpenDoc?.(id)
                  }}
                >
                  {t('打开')}
                </button>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  )
})
