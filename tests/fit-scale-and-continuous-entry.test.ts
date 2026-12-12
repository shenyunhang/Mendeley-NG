import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'

import {
  FIT_SCALE_COMMIT_RATIO,
  fitScaleFor,
  shouldCommitFitScale,
  widestMeasuredSize
} from '../src/lib/pdfFit'
import { clampScale, FIT_PAD, SCROLLBAR } from '../src/lib/pdfgeom'
import { createFrameSchedule } from '../src/lib/frameSchedule'
import { emptyPageTops, extendPageTops, pageAtOffset } from '../src/lib/continuousGeometry'
import { continuousPageTop, REPAINT_MARGIN_PX } from '../src/lib/continuousScroll'

const ROOT = path.resolve(__dirname, '..')
const read = (p: string): string =>
  fs.readFileSync(path.join(ROOT, p), 'utf8').replace(/\r\n/g, '\n')

/**
 * A fitted zoom is recomputed for every measurement batch and every resize
 * event. These cases describe what a commit costs: `useContinuousPages`
 * cancels the in-flight pdf.js renders and repaints the visible column on
 * every new scale, so a near-identical fit is a stutter, not an improvement.
 */
describe('the fitted zoom rule', () => {
  it('takes the widest measured page and ignores unusable entries', () => {
    expect(widestMeasuredSize({})).toBeNull()
    expect(widestMeasuredSize({
      1: { w: 600, h: 800 },
      2: { w: 720, h: 540 },
      3: { w: 612, h: 792 },
      4: undefined,
      5: { w: 0, h: 800 },
      6: { w: Number.NaN, h: 800 },
      7: { w: 900, h: Number.POSITIVE_INFINITY }
    })).toEqual({ w: 720, h: 540 })
  })

  it('answers exactly what the inline fit formula used to answer', () => {
    const s = { w: 612, h: 792 }
    const availW = 940 - FIT_PAD - SCROLLBAR
    const availH = 700 - FIT_PAD
    expect(fitScaleFor({ mode: 'fit-width', availW, availH, size: s }))
      .toBe(availW / s.w)
    expect(fitScaleFor({ mode: 'fit-page', availW, availH, size: s }))
      .toBe(Math.min(availW / s.w, availH / s.h))
    expect(fitScaleFor({ mode: 'fit-width', availW: 0, availH, size: s })).toBeNull()
    expect(fitScaleFor({ mode: 'fit-width', availW, availH: Number.NaN, size: s })).toBeNull()
    expect(fitScaleFor({ mode: 'fit-page', availW, availH, size: { w: 0, h: 792 } })).toBeNull()
  })

  it('commits only a change worth a repaint', () => {
    expect(shouldCommitFitScale(1.3, 1.3)).toBe(false)
    expect(shouldCommitFitScale(1.3, 1.3001)).toBe(false)
    expect(shouldCommitFitScale(1.3, 1.31)).toBe(true)
    expect(shouldCommitFitScale(0.2, 0.20001)).toBe(false)
    expect(shouldCommitFitScale(6, 6)).toBe(false)
    expect(shouldCommitFitScale(Number.NaN, 1.4)).toBe(false)
    expect(shouldCommitFitScale(1.4, Number.POSITIVE_INFINITY)).toBe(false)
    expect(shouldCommitFitScale(1.3, 1.31, 0.1)).toBe(false)
    // a mode switch to fit-page is a real change, not a rounding artefact
    expect(shouldCommitFitScale(1.3, clampScale(0.85))).toBe(true)
  })

  it('does not restart the column for a stream of measurement batches', () => {
    const availW = 900 - FIT_PAD - SCROLLBAR
    const availH = 700 - FIT_PAD
    const sizes: Record<number, { w: number; h: number }> = {}
    let naive = 0
    let guarded = 0
    let current = 1.3
    for (let batch = 0; batch < 8; batch++) {
      for (let n = batch * 16 + 1; n <= (batch + 1) * 16; n++) {
        // a paper whose pages get a tenth of a point wider as they are read
        sizes[n] = { w: 600 + n * 0.05, h: 800 }
      }
      const widest = widestMeasuredSize(sizes)!
      const fitted = fitScaleFor({ mode: 'fit-width', availW, availH, size: widest })!
      const next = clampScale(fitted)
      // the old fit effect wrote every answer, even a one-pixel difference
      naive += 1
      if (shouldCommitFitScale(current, next)) {
        current = next
        guarded += 1
      }
    }
    const ideal = clampScale(
      fitScaleFor({ mode: 'fit-width', availW, availH, size: widestMeasuredSize(sizes)! })!
    )
    expect(naive).toBe(8)
    expect(guarded).toBeLessThanOrEqual(2)
    expect(Math.abs(current - ideal) / Math.max(current, ideal))
      .toBeLessThan(FIT_SCALE_COMMIT_RATIO)
  })
})

describe('one frame of resize events is one tick', () => {
  it('coalesces a burst and drops a pending tick on teardown', () => {
    const queue = new Map<number, () => void>()
    let nextId = 1
    let ticks = 0
    const frames = createFrameSchedule(
      (run) => {
        const id = nextId++
        queue.set(id, () => {
          queue.delete(id)
          run()
        })
        return id
      },
      (id) => { queue.delete(id) },
      () => { ticks += 1 }
    )
    for (let i = 0; i < 20; i++) frames.schedule()
    expect(queue.size).toBe(1)
    expect(ticks).toBe(0)
    for (const run of [...queue.values()]) run()
    expect(ticks).toBe(1)
    // the next drag is a new frame
    frames.schedule()
    frames.schedule()
    expect(queue.size).toBe(1)
    frames.dispose()
    for (const run of [...queue.values()]) run()
    expect(ticks).toBe(1)
    expect(queue.size).toBe(0)
  })
})

describe('the page box after a zoom', () => {
  it('the same scroll offset really does name another page at another scale', () => {
    const sizes: Record<number, { h: number }> = {}
    for (let n = 1; n <= 20; n++) sizes[n] = { h: 700 }
    const tops = extendPageTops(emptyPageTops(), sizes, 20)
    const y = 5000 + 24
    const before = pageAtOffset(tops, y, 1, 14)
    const after = pageAtOffset(tops, y, 1.4, 14)
    expect(before).toBe(8)
    expect(after).toBe(6)
    // the linear reference agrees: no scroll event can be expected to fire,
    // because the offset did not move, only the heights above it
    expect(continuousPageTop(8, sizes, 1, 14)).toBeLessThanOrEqual(y)
    expect(continuousPageTop(9, sizes, 1, 14)).toBeGreaterThan(y)
    expect(continuousPageTop(6, sizes, 1.4, 14)).toBeLessThanOrEqual(y)
    expect(continuousPageTop(7, sizes, 1.4, 14)).toBeGreaterThan(y)
    expect(REPAINT_MARGIN_PX).toBeGreaterThan(0)
  })

  it('the zoom frame reads the box as well as repainting the pages', () => {
    const hook = read('src/lib/hooks/useContinuousPages.ts')
    const zoomEffect = hook.slice(
      hook.indexOf('}, [scale, continuous])') - 2200,
      hook.indexOf('}, [scale, continuous])')
    )
    expect(zoomEffect).toContain('repaintVisible(scale)')
    expect(zoomEffect).toContain('readScrollPageRef.current()')
    expect(hook).toContain('readScrollPageRef.current = readScrollPage')
  })
})

describe('the reader wiring', () => {
  const viewer = () => read('src/components/PdfViewer.tsx')

  it('derives the widest page once per measurement batch', () => {
    expect(viewer()).toContain('const widest = useMemo(() => widestMeasuredSize(sizes), [sizes])')
    expect(viewer()).toContain('const s = continuous ? widest : sizes[page]')
    expect(viewer()).not.toContain('for (const k of Object.keys(sizes))')
    // the fit effect's dependency list is pinned by pdf-zoom-mode.test.ts
    expect(viewer()).toContain('}, [zoomMode, page, sizes, tick, continuous])')
  })

  it('compares a fitted scale with the one on screen before writing it', () => {
    const src = viewer()
    expect(src).toContain('const fitted = fitScaleFor({')
    expect(src).toContain('const next = clampScale(fitted)')
    expect(src).toContain('if (shouldCommitFitScale(scaleRef.current, next)) setScale(next)')
    expect(src).toContain('const scaleRef = useRef(scale)')
  })

  it('coalesces the resize observer through the shared frame schedule', () => {
    const src = viewer()
    expect(src).toContain("import { createFrameSchedule } from '../lib/frameSchedule'")
    expect(src).toContain('const frames = createFrameSchedule(')
    expect(src).toContain('new ResizeObserver(() => frames.schedule())')
    expect(src).toContain('frames.dispose()')
    expect(src).toContain('ro.observe(pane)')
    expect(src).toContain('}, [doc.localPdf, continuous])')
  })

  it('carries the reading position into the column when continuous turns on', () => {
    const src = viewer()
    expect(src).toContain('const scrollToPageRef = useRef(scrollToPage)')
    expect(src).toContain('const wasContinuous = useRef(continuous)')
    expect(src).toContain('const turnedOn = continuous && !wasContinuous.current')
    expect(src).toContain('scheduleFrame(() => scrollToPageRef.current(at))')
    expect(src).toContain('}, [continuous, scheduleFrame])')
    expect(src).toContain('if (at <= 1) return')
  })

  it('announces the zoom level instead of leaving it as decoration', () => {
    const src = viewer()
    const block = src.slice(src.indexOf('className="pdf-zoom-val"') - 20, src.indexOf('{Math.round(scale * 100)}%'))
    expect(block).toContain('role="status"')
    expect(block).toContain('aria-live="polite"')
    expect(block).toContain('title={t(\'按住 Ctrl 滚动滚轮即可缩放\')}')
  })

  it('the pure rule is in the node typecheck whitelist', () => {
    expect(read('tsconfig.node.json')).toContain('"src/lib/pdfFit.ts"')
  })
})
