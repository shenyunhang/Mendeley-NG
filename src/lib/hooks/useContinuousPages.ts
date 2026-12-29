import { useCallback, useEffect, useRef, useState } from 'react'
import { ignoreFailure, FAILURE } from '../../../shared/failures'
import { walkPageCount } from '../../../shared/readingPage'
import type * as pdfjs from 'pdfjs-dist'
import type { MutableRefObject } from 'react'
import { PGAP, bitmapKey, type Size } from '../pdfgeom'
import { REPAINT_MARGIN_PX } from '../continuousScroll'
import {
  applyVisiblePages,
  unmeasuredPagesFor,
  viewportOf,
  visiblePagesFromScroll
} from '../continuousVisibility'
import {
  emptyPageTops,
  extendPageTops,
  pageAtOffset,
  pageBoxesNear,
  pageTop,
  shouldResetPageTops,
  type PageTops
} from '../continuousGeometry'
import { pageWindowFor, type PageWindow } from '../pageWindow'
import { bitmapPixelSize, devicePixelRatioOrOne, viewportDrawingAllowed } from '../bitmapPixelSize'
import {
  createContinuousGenerations,
  type PendingContinuousJump
} from '../continuousGenerations'
import { drawTextLayer } from '../pdftext'
import { boundedPdfPageRead } from '../pdfPageCeiling'
import { boundedRenderTask, isRenderCancelled } from '../renderTaskCeiling'
import { mayCommitPaint } from '../continuousPaintAnswer'
import {
  claimPaintPage,
  releaseClaimedRenderTask,
  releasePaintPage,
  type PaintClaim
} from '../continuousPaintClaim'
import {
  SIZE_BATCH_LANES,
  consecutiveBatches,
  pageGroupBatches,
  runBatchLanes
} from '../batchLanes'

/** How many page sizes are measured before the column gets one update. The
 *  column used to `await` one measurement and one React render per page, so
 *  opening a long paper produced hundreds of renders before the first scroll. */
export const SIZE_MEASURE_BATCH = 16

/**
 * The continuous column: which of its pages are painted, and at what.
 *
 * A column of every page is a different thing to render from a single page,
 * and the difference is not the drawing, it is the bookkeeping.  Only the
 * pages near the view get a canvas painted into them; a page already painted
 * at the scale and pixel ratio now in force is left alone, which is what keeps
 * a scroll from re-rendering everything it passes; and a record kept of which
 * pages are in view is what tells a scroll which page the reader is on.
 *
 * All of that is this hook, and none of it is about zooming, finding, marking
 * or talking to the cloud.  The component keeps the single page.
 */
export function useContinuousPages(o: {
  pdf: pdfjs.PDFDocumentProxy | null
  scale: number
  numPages: number
  continuous: boolean
  /** Identifies the open document; a new one invalidates every record. */
  docKey: string | undefined | null
  sizes: Record<number, Size>
  pageRef: MutableRefObject<number>
  /** The page the scroll has arrived at, so the page box follows it. */
  onPage: (n: number) => void
  /** Page sizes in PDF points, fetched in one batch per React commit. */
  sizeOfBatch: (pages: number[]) => Promise<void>
}) {
  const { pdf, scale, numPages, continuous, sizes, pageRef } = o

  /** Canvases and text layers of the continuous column, keyed by page. */
  const contCanvas = useRef(new Map<number, HTMLCanvasElement>())
  const contLayer = useRef(new Map<number, HTMLDivElement>())
  /** What each page was last painted at, so a scroll does not repaint it. */
  const painted = useRef(new Map<number, string>())
  const contBusy = useRef(new Map<number, PaintClaim>())
  const contPending = useRef(
    new Map<number, ReturnType<pdfjs.PDFPageProxy['render']>>()
  )
  /** Pages currently near the viewport, by the shared repaint margin. */
  const visible = useRef(new Set<number>())
  /** The only pages whose canvas, text layer and overlays are mounted. The
   *  wrappers still exist for all of them: they are the scroll geometry. */
  const [pageWindow, setPageWindow] = useState<PageWindow>(() =>
    pageWindowFor([], numPages)
  )
  /** The first page whose bitmap could not be drawn. A pdf.js render can
   *  fail on one damaged page while the rest of the paper is fine; swallowing
   *  that left a blank box with nothing to do about it. */
  const [paintFailure, setPaintFailure] = useState<number | null>(null)
  const pageWindowRef = useRef(pageWindow)
  pageWindowRef.current = pageWindow
  const numPagesRef = useRef(numPages)
  numPagesRef.current = numPages
  /** Cumulative page heights in PDF points. A measurement batch appends
   *  sixteen entries; every offset, page lookup and viewport answer then
   *  reads this table instead of walking from page one or measuring the DOM.
   *  Stored in points so a zoom never invalidates it. */
  const tops = useRef<PageTops>(emptyPageTops())
  const topsDocKey = useRef(o.docKey)
  const topsSizes = useRef(sizes)
  if (shouldResetPageTops(topsSizes.current, sizes, topsDocKey.current, o.docKey)) {
    tops.current = emptyPageTops()
  }
  topsDocKey.current = o.docKey
  topsSizes.current = sizes
  extendPageTops(tops.current, sizes, numPages)
  const onPageRef = useRef(o.onPage)
  onPageRef.current = o.onPage
  const contRef = useRef<HTMLDivElement>(null)
  /** The observer callback must see the current zoom without re-subscribing.
   *  Scale changes are already handled by the repaint effect below. */
  const scaleRef = useRef(scale)
  scaleRef.current = scale
  /** The page-box read is declared below with `useCallback`; zoom's frame
   *  needs it without joining the scale effect's dependency list. */
  const readScrollPageRef = useRef<() => void>(() => {})
  /** Zoom's frame needs the visibility answer without joining the zoom
   *  effect's dependency list, for the same reason as the page-box read. */
  const syncVisibilityRef = useRef<(s: number, force?: boolean) => void>(() => {})
  /** A jump that could not be made yet because page heights were still
   *  arriving. Its document generation drops it when another paper is opened,
   *  so a late height from the old paper cannot move the new one. A zoom only
   *  invalidates bitmaps, so the destination survives and is answered again
   *  at the new scale. */
  const jump = useRef<PendingContinuousJump | null>(null)
  const gens = useRef(createContinuousGenerations())
  /** Cancelling a render task resolves `paintPage`, so a cancelled paint
   *  still reaches the success callback. The generation and this alive flag
   *  let both callbacks ignore answers from a document that was left or a
   *  reader that was closed. */
  const alive = useRef(true)
  useEffect(() => {
    alive.current = true
    return () => { alive.current = false }
  }, [])

  const forgetPaints = () => {
    // a bitmap of the paper being left must not land on a canvas that now
    // belongs to another one
    contPending.current.forEach((t) => t.cancel())
    contPending.current.clear()
    contBusy.current.clear()
    painted.current.clear()
    visible.current.clear()
    gens.current.invalidatePaint()
  }

  // A different document makes every record wrong: the key is page, scale and
  // pixel ratio, with nothing in it to say which document the paint was of.
  // Opening another paper at an unchanged zoom therefore found every page
  // already recorded as painted, returned before touching a canvas, and left
  // the whole column black — the scroll bar was there and the pages had their
  // full height, so nothing looked broken except that there was no paper on
  // any of them.  Single-page mode never showed it, and only by luck: fitting
  // a new paper moves the scale, which happens to change the key.
  //
  // `docKey` is the file path, so it is not the document's identity on its
  // own: 「重试打开」 and two catalogue rows pointing at the same local PDF
  // both tear down the canvas column and load a fresh pdf.js proxy while the
  // path stays put. Watching the proxy too is what makes those recovery and
  // same-file paths repaint instead of keeping the old paper's paint records.
  useEffect(() => {
    forgetPaints()
    gens.current.openDocument()
    jump.current = null
    setPaintFailure(null)
    setPageWindow(pageWindowFor([], numPagesRef.current, undefined, undefined))
  }, [o.docKey, pdf])

  /** Move the mounted window to where the observer says the reader is. */
  const advanceWindow = useCallback((pages: Iterable<number>) => {
    const next = pageWindowFor(pages, numPagesRef.current, undefined, pageWindowRef.current)
    setPageWindow((prev) =>
      prev.start === next.start && prev.end === next.end ? prev : next
    )
  }, [])

  // A document change cancels the render tasks, but closing the reader while
  // a page is still being painted does not: `paintPage` would go on drawing
  // into a canvas that has left the DOM and then write its text layer into a
  // detached node. One unmount cleanup covers that path for both view modes.
  useEffect(() => () => forgetPaints(), [])

  /**
   * Paint one page of the column.  Idempotent: a page already painted at the
   * current scale and pixel ratio is left alone.
   */
  const paintPage = useCallback(
    async (n: number, s: number, g: number) => {
      const canvas = contCanvas.current.get(n)
      if (!pdf || !canvas) return
      const dpr = devicePixelRatioOrOne(window.devicePixelRatio)
      const k = bitmapKey(n, s, dpr)
      if (painted.current.get(n) === k) return
      // Geometry, window, zoom and scroll can all call `repaintVisible` in
      // the same commit. Claiming the page only after `getPage` answered let
      // two of them reach `pg.render` with the same canvas, and pdf.js
      // refuses a second render on a canvas that already has one in flight.
      const claim = claimPaintPage(contBusy.current, n)
      if (!claim) return
      /** `getPage` is a promise and cannot be cancelled by `forgetPaints`.
       *  Every await boundary asks the same question before another byte of
       *  the old paper reaches a canvas the new one now owns. */
      const current = () =>
        mayCommitPaint(
          g,
          gens.current.paintAtStart(),
          alive.current,
          contCanvas.current.get(n) === canvas
        )
      try {
        // `repaintVisible` only learns about a failed paint when this promise
        // settles, and the「第 N 页没能显示」banner with「重试绘制」is its only
        // way out. The ceiling turns a getPage that never answered into that
        // failure path rather than a blank page with no retry.
        const pg = await boundedPdfPageRead(() => pdf.getPage(n))
        if (!current()) return
        const viewport = pg.getViewport({ scale: s })
        // The paint claim is released by the `finally` below, so refusing a
        // viewport outside the drawing domain here is an ordinary no-op
        // paint, not a leaked slot in `contBusy`.
        if (!viewportDrawingAllowed(viewport)) return
        const pixels = bitmapPixelSize(viewport, dpr)
        canvas.width = pixels.width
        canvas.height = pixels.height
        canvas.style.width = `${viewport.width}px`
        canvas.style.height = `${viewport.height}px`
        const ctx = canvas.getContext('2d')!
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
        ctx.clearRect(0, 0, viewport.width, viewport.height)
        // one canvas, one render at a time: pdf.js refuses to touch a canvas
        // that already has a render in flight
        const task = pg.render({ canvasContext: ctx, viewport })
        contPending.current.set(n, task)
        try {
          // `repaintVisible` only learns about a failed paint when this promise
          // settles. A render that never answered kept the page in `contBusy`
          // forever and never raised「第 N 页没能显示」with「重试绘制」, so the
          // ceiling gives the existing failure path a neutral local error.
          await boundedRenderTask(task)
        } catch (e) {
          if (isRenderCancelled(e)) return
          throw e
        } finally {
          // A later paint owns this slot now: only the task that claimed it
          // may remove it, or `forgetPaints()` would lose the new one's cancel.
          releaseClaimedRenderTask(contPending.current, n, task)
        }
        // The page may have left the mounted window while pdf.js was drawing,
        // and the paper may have changed while its `getPage` was in flight.
        // Either way the canvas is not the one this paint started on, so
        // recording it would make the next visit return before touching the
        // fresh canvas and show a blank page or the previous paper's ink.
        if (!current()) return
        painted.current.set(n, k)
        try {
          await drawTextLayer(pg, viewport, contLayer.current.get(n))
        } catch (e) {
          // A failed text layer must not count as a painted page. Recording it
          // and moving on made a failed `getTextContent` raise 「第 N 页没能显示」,
          // and 「重试绘制」 then hit the idempotence guard above, cleared the
          // banner as a "success" and never drew the text: the reader could
          // select nothing on a page that looked fine. Dropping just this
          // record keeps the guard against two concurrent text-layer draws on
          // the same layer while the first `getTextContent` is still in flight.
          // A stale failure must not delete the new paper's paint record.
          if (current()) painted.current.delete(n)
          throw e
        }
      } finally {
        // Every exit gives the claim back, including a cancelled render, a
        // stale `getPage` and a text-layer failure. A newer paint's claim is
        // left alone, so an old answer cannot unblock a second render on it.
        releasePaintPage(contBusy.current, n, claim)
      }
    },
    [pdf]
  )

  /** Repaint whatever is on screen, e.g. after the scale moved. */
  const repaintVisible = useCallback(
    (s: number) => {
      const g = gens.current.paintAtStart()
      for (const n of [...visible.current].sort((a, b) => a - b)) {
        paintPage(n, s, g).then(
          // A later successful paint is the best dismissal there is, so the
          // banner never asks the reader to retry a page that already drew.
          () => {
            if (!alive.current || !gens.current.paintIsWanted(g)) return
            setPaintFailure((f) => (f === n ? null : f))
          },
          (e) => {
            if (!alive.current || !gens.current.paintIsWanted(g)) return
            console.warn('[mendeley-ng] continuous page paint:', n, e)
            setPaintFailure((f) => (f === null ? n : Math.min(f, n)))
          }
        ).catch((e: unknown) => ignoreFailure(FAILURE.settledAnswerTail, e))
      }
    },
    [paintPage]
  )

  /** The banner's two commands. Retrying at the current scale also gives a
   *  one-off pdf.js failure a second chance without a zoom or a scroll. */
  /**
   * The one answer the column needs on every scroll frame: which pages are
   * near the viewport, and whether that answer is news.
   *
   * The prefix sum already knows every page offset in PDF points, so this
   * is one layout read and a dozen boxes. An IntersectionObserver on every
   * `[data-page]` wrapper used to register one target per page in the paper
   * and disconnect/re-observe all of them whenever the pdf changed; on a
   * thousand-page document that is a thousand targets doing work the scroll
   * handler already had the geometry to do. `force` is for a zoom, which
   * cleared the paint records even when the visible set did not move.
   */
  const syncVisibility = useCallback(
    (s: number, force = false) => {
      const root = contRef.current
      if (!continuous || !root) return
      const view = viewportOf(root.scrollTop, root.getBoundingClientRect().height)
      const boxes = pageBoxesNear(tops.current, s, PGAP, view, REPAINT_MARGIN_PX)
      const pages = tops.current.measured < 1
        ? unmeasuredPagesFor(numPagesRef.current)
        : visiblePagesFromScroll(view, boxes, REPAINT_MARGIN_PX)
      const moved = applyVisiblePages(visible.current, pages)
      if (!moved && !force) return
      advanceWindow(visible.current)
      repaintVisible(s)
    },
    [continuous, advanceWindow, repaintVisible]
  )
  syncVisibilityRef.current = syncVisibility

  const retryPaint = useCallback(() => {
    setPaintFailure(null)
    repaintVisible(scaleRef.current)
  }, [repaintVisible])
  const dismissPaintFailure = useCallback(() => setPaintFailure(null), [])

  // every page has to have a known size before the column can be laid out,
  // because the scroll height is the sum of them. Measure a batch at a time:
  // one React commit per batch instead of one per page, and page lookups in
  // parallel inside it. A few batches now overlap as well: even with sixteen
  // parallel `getPage` calls, waiting for each batch before starting the next
  // made a thousand-page column pay every batch's worker round trip in turn.
  // Batches are still started from the top, and `mergeMeasuredSizes` merges
  // into the previous state, so an early jump stays answerable first.
  useEffect(() => {
    if (!pdf || !continuous) return
    let dead = false
    void (async () => {
      // `dead` cannot cancel the batches already in flight, so the lane pool
      // asks it again before each start; a rejected measurement is a warning
      // rather than an unhandled rejection from an anonymous IIFE.
      await runBatchLanes(
        consecutiveBatches(numPages, SIZE_MEASURE_BATCH),
        SIZE_BATCH_LANES,
        () => dead,
        (batch) => o.sizeOfBatch(batch)
      )
    })().catch((e: unknown) => {
      ignoreFailure(FAILURE.pageMeasurementOptional, e)
      console.warn('[mendeley-ng] continuous page sizes:', e)
    })
    return () => {
      dead = true
    }
  }, [pdf, continuous, numPages, o.sizeOfBatch])

  // One height that never arrived is a hole in the size table, and the
  // prefix sum stops at the first hole. That stops `pageBoxesNear`, the
  // visible set, the mounted window and the page box with it, so the reader
  // cannot scroll back: no scroll event can move a visibility answer whose
  // boxes do not exist. The first pass releases its claim on a page that did
  // not answer; this pass asks those pages again once their sizes commit. A
  // permanently unreadable page commits the same `sizes` object, so the
  // effect does not run again and there is no polling loop.
  useEffect(() => {
    if (!pdf || !continuous) return
    // Every other numPages consumer in this hook goes through a guarded
    // rule (batchLanes, continuousVisibility, continuousGeometry,
    // pageWindow). This one builds the hole list directly, so it takes the
    // same named page count as the planners instead of only checking that
    // the external number is finite.
    const last = walkPageCount(numPages)
    const missing: number[] = []
    for (let n = 1; n <= last; n++) if (!sizes[n]) missing.push(n)
    if (!missing.length) return
    let dead = false
    void (async () => {
      await runBatchLanes(
        pageGroupBatches(missing, SIZE_MEASURE_BATCH),
        SIZE_BATCH_LANES,
        () => dead,
        (batch) => o.sizeOfBatch(batch)
      )
    })().catch((e: unknown) => {
      // The first pass names this best-effort failure; the hole-repair pass
      // is the same kind of optional measurement, so its tail gets the same
      // name instead of an anonymous console warning.
      ignoreFailure(FAILURE.pageMeasurementOptional, e)
      console.warn('[mendeley-ng] continuous size holes:', e)
    })
    return () => {
      dead = true
    }
  }, [pdf, continuous, numPages, sizes, o.sizeOfBatch])

  // Heights, page count and scale all change what is on screen without
  // necessarily firing a scroll event: opening the column, a measurement
  // batch, a resize, or a jump to a remembered page. One geometry answer
  // per such commit, plus one per scroll frame below, replaces the observer
  // on every wrapper. There is no subscription to tear down and nothing to
  // re-register when the pdf changes.
  useEffect(() => {
    // Forced because the pdf itself may have just changed: the visible set
    // can be the same while `paintPage` now has a different document to
    // draw, and an observer would have fired for exactly that reason.
    syncVisibility(scaleRef.current, true)
    // `scale` is deliberately absent: the zoom effect below owns zoom
    // changes, and an answer taken before its `forgetPaints()` would only
    // start renders that the same commit cancels on the next frame.
  }, [continuous, numPages, sizes, syncVisibility])

  // A canvas that left the DOM cannot be painted into, and a paint record
  // for it would make the next visit return before touching the new canvas.
  // The window effect owns both: forget the departed pages, then repaint the
  // visible ones whose canvases were just mounted.
  useEffect(() => {
    for (const n of [...painted.current.keys()]) {
      if (n < pageWindow.start || n > pageWindow.end) painted.current.delete(n)
    }
    repaintVisible(scaleRef.current)
  }, [pageWindow, repaintVisible])

  // a new scale invalidates every bitmap, and the observer will not fire again
  // for pages that are already on screen, so they are repainted by hand
  useEffect(() => {
    if (!continuous) return
    forgetPaints()
    setPaintFailure(null)
    const root = contRef.current
    if (!root) return
    // the column is about to be relaid out at the new size, so ask again on
    // the next frame rather than measuring heights that are still old
    const frame = requestAnimationFrame(() => {
      // One layout read for the visible height and one prefix-sum answer for
      // the pages near it. Only those pages get a fresh bitmap: repainting
      // the whole paper on every step of a zoom gesture is what made the
      // full-window reader stutter, since it has more room and larger
      // bitmaps than the pane. `force` repaints even when the set did not
      // move, because `forgetPaints()` above just cleared every record.
      syncVisibilityRef.current(scale, true)
      // A zoom changes every page height, so the same scrollTop now lands on
      // a different page. Changing content height fires no scroll event, so
      // the page box would otherwise keep naming the page left behind.
      readScrollPageRef.current()
    })
    // A second scale change, or an unmount, must not let a frame from the
    // previous layout repaint pages at the old size.
    return () => cancelAnimationFrame(frame)
  }, [scale, continuous])

  /** Make a pending jump, if the heights it needs have arrived by now. */
  const tryJump = () => {
    const t = jump.current
    if (!t) return
    if (!gens.current.jumpIsWanted(t)) {
      jump.current = null
      return
    }
    const el = contRef.current
    if (!el) return
    const top = pageTop(tops.current, t.n, scale, PGAP)
    // null means "not all pages above n are measured yet", not "top of page
    // one": guessing here would land short and the next scroll event would
    // report the page actually shown, contradicting the page box.
    if (top === null) return
    el.scrollTo({ top })
    jump.current = null
  }

  /** Scroll the column so that page `n` is at the top.  A jump asked for on
   *  the frame a document opens almost never has the heights it needs, so the
   *  target is kept and retried as they arrive instead of being dropped. */
  const scrollToPage = (n: number) => {
    jump.current = gens.current.claimJump(n)
    tryJump()
  }

  // Heights arrive one at a time from `sizeOf`, and every one of them changes
  // `sizes`.  Without this effect, resuming at page 20 in continuous mode
  // showed "20" in the page box with the column still at the top, and the
  // first wheel event quietly changed the box back to 1.
  useEffect(() => {
    if (!continuous) return
    tryJump()
  }, [sizes, scale, continuous, numPages])

  /** Keep the page box in step with whatever the user has scrolled to. One
   *  frame of scrolling is one answer: a wheel or a trackpad can fire several
   *  scroll events per frame, and each one used to walk every page height and
   *  re-render the reader for the page number. */
  const scrollFrame = useRef(0)
  const readScrollPage = useCallback(() => {
    const el = contRef.current
    if (!el) return
    // a line below the very top edge, so a page is "current" once it occupies
    // most of the view rather than the instant it peeks in
    const n = pageAtOffset(tops.current, el.scrollTop + 24, scaleRef.current, PGAP)
    if (n !== null && n !== pageRef.current) onPageRef.current(n)
  }, [pageRef])
  readScrollPageRef.current = readScrollPage
  const onScroll = useCallback(() => {
    if (scrollFrame.current) return
    scrollFrame.current = requestAnimationFrame(() => {
      scrollFrame.current = 0
      readScrollPage()
      syncVisibility(scaleRef.current)
    })
  }, [readScrollPage, syncVisibility])
  useEffect(() => () => {
    if (scrollFrame.current) cancelAnimationFrame(scrollFrame.current)
    scrollFrame.current = 0
  }, [])

  return {
    contCanvas,
    contLayer,
    contRef,
    visible,
    pageWindow,
    paintFailure,
    retryPaint,
    dismissPaintFailure,
    scrollToPage,
    onScroll
  }
}
