import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'

/**
 * The fit buttons mark the mode that is active, but a press still has to
 * answer: setting the same mode skips the render, so a pane whose resize was
 * missed would keep an old scale forever.  These guards pin the recompute.
 */
function repoRoot(): string {
  let dir = process.cwd()
  for (let i = 0; i < 6; i++) {
    if (fs.existsSync(path.join(dir, 'package.json'))) return dir
    const parent = path.dirname(dir)
    if (parent === dir) break
    dir = parent
  }
  return process.cwd()
}

const ROOT = repoRoot()
const read = (p: string): string =>
  fs.readFileSync(path.join(ROOT, p), 'utf-8').replace(/\r\n/g, '\n')

describe('the fit buttons re-fit on every press', () => {
  const src = () => read('src/components/PdfViewer.tsx')

  it('the fit effect is driven by a tick as well as the mode', () => {
    expect(src()).toMatch(/}, \[zoomMode, page, sizes, tick, continuous, numPages\]\)/)
  })

  it('both buttons go through applyZoomMode, which forces a recompute', () => {
    const viewer = src()
    const block = viewer.slice(viewer.indexOf('const applyZoomMode'))
    const fn = block.slice(0, block.indexOf('}'))
    expect(fn).toContain('setZoomMode(mode)')
    expect(fn).toContain('setTick((t) => t + 1)')
    expect(viewer).toContain("onClick={() => applyZoomMode('fit-width')}")
    expect(viewer).toContain("onClick={() => applyZoomMode('fit-page')}")
    expect(viewer).not.toContain("onClick={() => setZoomMode('fit-width')}")
    expect(viewer).not.toContain("onClick={() => setZoomMode('fit-page')}")
  })

  it('the active mode is exposed to assistive technology', () => {
    const viewer = src()
    expect(viewer).toContain("aria-pressed={zoomMode === 'fit-width'}")
    expect(viewer).toContain("aria-pressed={zoomMode === 'fit-page'}")
  })

  it('the fit rule reads the mounted scroller and observes the stable pane', () => {
    const viewer = src()
    expect(viewer).toContain('const el = continuous ? contRef.current : scrollRef.current')
    expect(viewer).toContain('const pane = paneRef.current')
    expect(viewer).toContain('ro.observe(pane)')
  })

  it('observes the scroller too, not just the pane', () => {
    // The fit is measured from the scroll box, which is narrower than the pane
    // by the scrollbar: a scrollbar appearing changes the fit while the pane
    // keeps its size, and a pane-only observer never fires.
    const viewer = src()
    expect(viewer).toContain('for (const box of [scrollRef.current, contRef.current]) if (box) ro.observe(box)')
    // `err` unmounts the pane, `openRetry` remounts it; the observer follows.
    expect(viewer).toMatch(/\}, \[doc\.localPdf, continuous, err, openRetry\]\)/)
  })

  it('asks for a missing page size instead of giving up on the fit', () => {
    // An unmeasured page used to abort the effect silently, so a press with the
    // mode already `fit-width` left the zoom where it was and looked dead.
    const viewer = src()
    const block = viewer.slice(viewer.indexOf('if (zoomMode === \'manual\') return'))
    const fit = block.slice(0, block.indexOf('}, [zoomMode, page, sizes, tick, continuous, numPages])'))
    expect(fit).toContain('void sizeOf(page)')
    // the measurement must land in a dependency of the effect, or nothing
    // re-runs once it arrives
    expect(fit).toContain('if (!s || !s.w || !s.h)')
  })

  it('measures annotated pages in batches instead of one reader render per highlight', () => {
    const viewer = src()
    const block = viewer.slice(viewer.indexOf('const need = new Set<number>([page])'))
    const effect = block.slice(0, block.indexOf('// the fitted scale depends'))
    expect(effect).toContain('pageGroupBatches(pages, SIZE_MEASURE_BATCH)')
    expect(effect).toContain('SIZE_BATCH_LANES')
    expect(effect).toContain('runBatchLanes(')
    expect(effect).toContain('if (dead) return')
    expect(effect).not.toContain('await sizeOf(n)')
    expect(effect).toContain('for (const n of annotationPageNumbers) need.add(n)')
    expect(effect).not.toContain('for (const a of anns)')
    expect(effect).toContain('}, [pdf, annotationPageNumbers, page, sizeOfBatch])')
    expect(viewer).toContain('const annotationPageNumbers = useMemo(')
    expect(viewer.slice(viewer.indexOf('const annotationPageNumbers = useMemo(')).slice(0, 400))
      .toContain('}, [anns])')
  })
})
