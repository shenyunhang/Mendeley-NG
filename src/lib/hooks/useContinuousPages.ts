import { useCallback, useEffect, useRef, useState } from 'react'
import type * as pdfjs from 'pdfjs-dist'
import type { MutableRefObject } from 'react'
import { PGAP, bitmapKey, type Size } from '../pdfgeom'
import {
  REPAINT_MARGIN_PX,
  pagesNearViewport
} from '../continuousScroll'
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
import { bitmapPixelSize, devicePixelRatioOrOne } from '../bitmapPixelSize'
import { drawTextLayer } from '../pdftext'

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
  const contBusy = useRef(new Set<number>())
  const contPending = useRef(
    new Map<number, ReturnType<pdfjs.PDFPageProxy['render']>>()
  )
  /** Pages currently inside the observer's margin. */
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
  /** A jump that could not be made yet because page heights were still
   *  arriving.  `gen` invalidates it when another document is opened, so a
   *  late height from the old paper cannot move the new one. */
  const jump = useRef<{ n: number; gen: number } | null>(null)
  const gen = useRef(0)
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
    gen.current += 1
  }

  // A different document makes every record wrong: the key is page, scale and
  // pixel ratio, with nothing in it to say which document the paint was of.
  // Opening another paper at an unchanged zoom therefore found every page
  // already recorded as painted, returned before touching a canvas, and left
  // the whole column black — the scroll bar was there and the pages had their
  // full height, so nothing looked broken except that there was no paper on
  // any of them.  Single-page mode never showed it, and only by luck: fitting
  // a new paper moves the scale, which happens to change the key.
  useEffect(() => {
    forgetPaints()
    jump.current = null
    setPaintFailure(null)
    setPageWindow(pageWindowFor([], numPagesRef.current, undefined, undefined))
  }, [o.docKey])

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
    async (n: number, s: number) => {
      const canvas = contCanvas.current.get(n)
      if (!pdf || !canvas || contBusy.current.has(n)) return
      const dpr = devicePixelRatioOrOne(window.devicePixelRatio)
      const k = bitmapKey(n, s, dpr)
      if (painted.current.get(n) === k) return
      const pg = await pdf.getPage(n)
      const viewport = pg.getViewport({ scale: s })
      const pixels = bitmapPixelSize(viewport, dpr)
      canvas.width = pixels.width
      canvas.height = pixels.height
      canvas.style.width = `${viewport.width}px`
      canvas.style.height = `${viewport.height}px`
      const ctx = canvas.getContext('2d')!
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
      ctx.clearRect(0, 0, viewport.width, viewport.height)
      contBusy.current.add(n)
      // one canvas, one render at a time: pdf.js refuses to touch a canvas
      // that already has a render in flight
      const task = pg.render({ canvasContext: ctx, viewport })
      contPending.current.set(n, task)
      try {
        await task.promise
      } catch (e) {
        if ((e as { name?: string })?.name === 'RenderingCancelledException') return
        throw e
      } finally {
        contBusy.current.delete(n)
        contPending.current.delete(n)
      }
      // The page may have left the mounted window while pdf.js was drawing.
      // Its canvas is gone, so recording the paint would make the next visit
      // return before touching the fresh canvas and show a blank page.
      if (contCanvas.current.get(n) !== canvas) return
      painted.current.set(n, k)
      await drawTextLayer(pg, viewport, contLayer.current.get(n))
    },
    [pdf]
  )

  /** Repaint whatever is on screen, e.g. after the scale moved. */
  const repaintVisible = useCallback(
    (s: number) => {
      const g = gen.current
      for (const n of [...visible.current].sort((a, b) => a - b)) {
        paintPage(n, s).then(
          // A later successful paint is the best dismissal there is, so the
          // banner never asks the reader to retry a page that already drew.
          () => {
            if (!alive.current || g !== gen.current) return
            setPaintFailure((f) => (f === n ? null : f))
          },
          (e) => {
            if (!alive.current || g !== gen.current) return
            console.warn('[mendeley-ng] continuous page paint:', n, e)
            setPaintFailure((f) => (f === null ? n : Math.min(f, n)))
          }
        )
      }
    },
    [paintPage]
  )

  /** The banner's two commands. Retrying at the current scale also gives a
   *  one-off pdf.js failure a second chance without a zoom or a scroll. */
  const retryPaint = useCallback(() => {
    setPaintFailure(null)
    repaintVisible(scaleRef.current)
  }, [repaintVisible])
  const dismissPaintFailure = useCallback(() => setPaintFailure(null), [])

  // every page has to have a known size before the column can be laid out,
  // because the scroll height is the sum of them. Measure a batch at a time:
  // one React commit per batch instead of one per page, and page lookups in
  // parallel inside it. The order of the batches still walks from the top, so
  // a jump to an early page is answerable before the far end is measured.
  useEffect(() => {
    if (!pdf || !continuous) return
    let dead = false
    void (async () => {
      for (let first = 1; first <= numPages; first += SIZE_MEASURE_BATCH) {
        if (dead) return
        const batch: number[] = []
        for (let n = first; n <= Math.min(numPages, first + SIZE_MEASURE_BATCH - 1); n++) {
          batch.push(n)
        }
        await o.sizeOfBatch(batch)
        // `dead` cannot cancel the batch already in flight, so check again
        // before the next one and let a rejected measurement be a warning
        // rather than an unhandled rejection from an anonymous IIFE.
        if (dead) return
      }
    })().catch((e: unknown) => console.warn('[mendeley-ng] continuous page sizes:', e))
    return () => {
      dead = true
    }
  }, [pdf, continuous, numPages, o.sizeOfBatch])

  // paint pages as they come into view, with a margin so a flick of the wheel
  // lands on something already drawn
  useEffect(() => {
    const root = contRef.current
    if (!continuous || !root || typeof IntersectionObserver === 'undefined') return
    const io = new IntersectionObserver(
      (entries) => {
        for (const e of entries) {
          const n = Number((e.target as HTMLElement).dataset.page)
          if (!Number.isFinite(n)) continue
          if (e.isIntersecting) visible.current.add(n)
          else visible.current.delete(n)
        }
        advanceWindow(visible.current)
        repaintVisible(scaleRef.current)
      },
      { root, rootMargin: `${REPAINT_MARGIN_PX}px 0px` }
    )
    for (const el of root.querySelectorAll('[data-page]')) io.observe(el)
    return () => io.disconnect()
    // The column renders every [data-page] element up front from numPages;
    // `sizes` only changes their heights. Depending on it used to disconnect
    // and re-observe the whole column once per measured page. `scale` is read
    // from a ref because the repaint effect below already owns zoom changes.
  }, [continuous, numPages, repaintVisible, advanceWindow])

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
      // One layout read for the visible height. Page offsets come from the
      // prefix sum of measured heights, so a zoom gesture no longer forces
      // a `getBoundingClientRect` on every [data-page] wrapper and builds
      // one box object per page in the paper on each frame.
      const view = {
        top: root.scrollTop,
        bottom: root.scrollTop + root.getBoundingClientRect().height
      }
      const boxes = pageBoxesNear(
        tops.current,
        scale,
        PGAP,
        view,
        REPAINT_MARGIN_PX
      )
      // Only pages near the viewport need a fresh bitmap. Adding every
      // [data-page] element here repainted the whole paper on every step of a
      // zoom gesture, which is what made the full-window reader stutter: it
      // has more room, more pages in view and larger bitmaps than the pane.
      // The same margin as the observer keeps the two in agreement.
      for (const n of pagesNearViewport(view, boxes, REPAINT_MARGIN_PX)) {
        visible.current.add(n)
      }
      // A zoom changes every page height, so the observer's old set says
      // nothing about which canvases belong on screen now.
      advanceWindow(visible.current)
      repaintVisible(scale)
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
    if (t.gen !== gen.current) {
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
    jump.current = { n, gen: gen.current }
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
    })
  }, [readScrollPage])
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
