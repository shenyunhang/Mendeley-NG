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
    expect(src()).toMatch(/}, \[zoomMode, page, sizes, tick, continuous\]\)/)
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
    expect(viewer).toContain('const el = paneRef.current')
    expect(viewer).toContain('ro.observe(el)')
  })
})
