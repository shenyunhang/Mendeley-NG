/**
 * The two surfaces this pass closed.
 *
 * - A trackpad pinch is delivered as a burst of Ctrl + wheel events, and
 *   every one of them used to write `scale` and repaint the whole reader.
 *   `zoomWheelSchedule` accumulates the deltas for one frame, so the
 *   exponential zoom formula gives the same answer with one state write.
 * - The page input saw `/ 120` on screen but said nothing about it, and the
 *   `…` -> number change when parsing finished was never announced.
 *
 * The coalescing rule is pure and checked value by value against the old
 * per-event model; the rest are source-level guards for wiring, ARIA, the
 * Node whitelist and the handoff.
 */
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

import {
  createZoomWheelSchedule,
  zoomWheelFactor,
  ZOOM_WHEEL_FRAME_MS,
  ZOOM_WHEEL_RATE
} from '../src/lib/zoomWheelSchedule'
import { clampScale, MIN_SCALE, MAX_SCALE } from '../src/lib/pdfgeom'

const ROOT = (() => {
  let dir = process.cwd()
  for (let i = 0; i < 6; i++) {
    if (fs.existsSync(path.join(dir, 'package.json'))) return dir
    const parent = path.dirname(dir)
    if (parent === dir) break
    dir = parent
  }
  return process.cwd()
})()
const read = (p: string): string =>
  fs.readFileSync(path.join(ROOT, p), 'utf8').replace(/\r\n/g, '\n')

/** A frame host that only runs a callback when the test fires the frame. */
const fakeFrames = () => {
  let seq = 0
  const pending = new Map<number, () => void>()
  const cancelled: number[] = []
  return {
    request: (run: () => void): number => {
      const id = ++seq
      pending.set(id, run)
      return id
    },
    cancel: (id: number): void => {
      cancelled.push(id)
      pending.delete(id)
    },
    /** Deliver every pending frame; returns the callbacks kept for stale checks. */
    fire: () => {
      const runs = [...pending.values()]
      pending.clear()
      for (const run of runs) run()
      return runs
    },
    /** Simulate a host that delivers a callback after it was cancelled. */
    stale: (): (() => void)[] => {
      const runs = [...pending.values()]
      return runs
    },
    pending: () => pending.size,
    cancelled: () => cancelled
  }
}

/** The exact answer the old per-event handler produced, for a scale away
 *  from the clamps. */
function oldModel(scale: number, deltas: number[]): number {
  let s = scale
  for (const d of deltas) s = clampScale(s * Math.exp(-d * 0.002))
  return s
}

describe('the frame rule matches the old per-event zoom', () => {
  it('keeps the same rate and neutral answer for a zero sum', () => {
    expect(ZOOM_WHEEL_RATE).toBe(0.002)
    expect(ZOOM_WHEEL_FRAME_MS).toBe(16)
    expect(zoomWheelFactor(0)).toBe(1)
    expect(zoomWheelFactor(120)).toBeCloseTo(Math.exp(-120 * 0.002), 12)
    expect(zoomWheelFactor(-120)).toBeCloseTo(Math.exp(120 * 0.002), 12)
  })

  it('a bad delta is not a license to make the scale NaN', () => {
    expect(zoomWheelFactor(Number.NaN)).toBe(1)
    expect(zoomWheelFactor(Number.POSITIVE_INFINITY)).toBe(1)
    expect(zoomWheelFactor(Number.NEGATIVE_INFINITY)).toBe(1)
  })

  it('one frame of accumulated delta equals the product of the steps', () => {
    const frames = fakeFrames()
    const applied: number[] = []
    const wheel = createZoomWheelSchedule(frames.request, frames.cancel, (sum) => applied.push(sum))
    const deltas = [3, -7, 12, -1, 5, 9, -4, 2, 11, -6]
    for (const d of deltas) wheel.push(d)
    expect(frames.pending()).toBe(1)
    expect(applied).toEqual([])
    frames.fire()
    expect(applied.length).toBe(1)
    expect(applied[0]).toBe(deltas.reduce((a, b) => a + b, 0))
    const sum = applied[0]!
    for (const scale of [0.6, 1, 1.8, 2.5]) {
      expect(clampScale(scale * zoomWheelFactor(sum))).toBeCloseTo(oldModel(scale, deltas), 12)
    }
  })

  it('a hundred pinch events in one frame cost one apply', () => {
    const frames = fakeFrames()
    let applies = 0
    let factor = 1
    const wheel = createZoomWheelSchedule(frames.request, frames.cancel, (sum) => {
      applies++
      factor *= zoomWheelFactor(sum)
    })
    for (let i = 0; i < 100; i++) wheel.push(i % 2 ? -2 : 3)
    frames.fire()
    expect(applies).toBe(1)
    expect(factor).toBeCloseTo(Math.exp(-50 * 0.002), 12)
    expect(frames.pending()).toBe(0)
  })

  it('events that cancel out ask for a frame but write no scale', () => {
    const frames = fakeFrames()
    const applied: number[] = []
    const wheel = createZoomWheelSchedule(frames.request, frames.cancel, (sum) => applied.push(sum))
    wheel.push(40)
    wheel.push(-40)
    expect(frames.pending()).toBe(1)
    frames.fire()
    expect(applied).toEqual([])
  })

  it('zero and non-finite events neither accumulate nor ask for a frame', () => {
    const frames = fakeFrames()
    const applied: number[] = []
    const wheel = createZoomWheelSchedule(frames.request, frames.cancel, (sum) => applied.push(sum))
    wheel.push(0)
    wheel.push(Number.NaN)
    wheel.push(Number.POSITIVE_INFINITY)
    expect(frames.pending()).toBe(0)
    wheel.push(9)
    frames.fire()
    expect(applied).toEqual([9])
  })

  it('each frame gets its own answer and its own apply', () => {
    const frames = fakeFrames()
    const applied: number[] = []
    const wheel = createZoomWheelSchedule(frames.request, frames.cancel, (sum) => applied.push(sum))
    wheel.push(4)
    wheel.push(6)
    frames.fire()
    wheel.push(-3)
    frames.fire()
    expect(applied).toEqual([10, -3])
    expect(frames.pending()).toBe(0)
  })
})

describe('unmount drops the pending frame and its accumulated delta', () => {
  it('dispose cancels the frame without applying anything', () => {
    const frames = fakeFrames()
    const applied: number[] = []
    const wheel = createZoomWheelSchedule(frames.request, frames.cancel, (sum) => applied.push(sum))
    wheel.push(25)
    wheel.dispose()
    expect(frames.cancelled()).toEqual([1])
    expect(frames.pending()).toBe(0)
    frames.fire()
    expect(applied).toEqual([])
  })

  it('a stale callback delivered by the host cannot apply the old sum', () => {
    const frames = fakeFrames()
    const applied: number[] = []
    const wheel = createZoomWheelSchedule(frames.request, frames.cancel, (sum) => applied.push(sum))
    wheel.push(25)
    const stale = frames.stale()
    wheel.dispose()
    for (const run of stale) run()
    expect(applied).toEqual([])
  })

  it('a fresh push after dispose starts a new frame with a fresh sum', () => {
    const frames = fakeFrames()
    const applied: number[] = []
    const wheel = createZoomWheelSchedule(frames.request, frames.cancel, (sum) => applied.push(sum))
    wheel.push(25)
    wheel.dispose()
    wheel.push(7)
    frames.fire()
    expect(applied).toEqual([7])
    expect(frames.cancelled()).toEqual([1])
  })

  it('dispose with no pending frame is quiet and idempotent', () => {
    const frames = fakeFrames()
    const wheel = createZoomWheelSchedule(frames.request, frames.cancel, () => {})
    wheel.dispose()
    wheel.dispose()
    expect(frames.cancelled()).toEqual([])
    expect(frames.pending()).toBe(0)
  })
})

describe('the reader uses the frame rule on its own wheel listener', () => {
  it('the manual wheel listener pushes deltas instead of writing scale', () => {
    const viewer = read('src/components/PdfViewer.tsx')
    expect(viewer).toContain("import { createZoomWheelSchedule, zoomWheelFactor, ZOOM_WHEEL_FRAME_MS } from '../lib/zoomWheelSchedule'")
    const handler = viewer.slice(viewer.indexOf('const wheel = createZoomWheelSchedule('), viewer.indexOf('Put the anchored point back'))
    expect(handler).toContain('createZoomWheelSchedule(')
    expect(handler).toContain('(run) => window.setTimeout(run, ZOOM_WHEEL_FRAME_MS)')
    expect(handler).toContain('(id) => window.clearTimeout(id)')
    expect(handler).not.toContain('requestAnimationFrame')
    expect(handler).toContain('setScale((s) => clampScale(s * zoomWheelFactor(sum)))')
    expect(handler).toContain('wheel.push(d)')
    expect(handler).toContain("window.addEventListener('wheel', onWheel, { passive: false, capture: true })")
    expect(handler).toContain('wheel.dispose()')
    expect(handler).not.toContain('setScale((s) => clampScale(s * Math.exp(')
    expect((handler.match(/setScale\(/g) ?? []).length).toBe(1)
  })

  it('the anchor hit test happens once per frame, on the newest event', () => {
    const viewer = read('src/components/PdfViewer.tsx')
    const handler = viewer.slice(
      viewer.indexOf('const wheel = createZoomWheelSchedule('),
      viewer.indexOf('Put the anchored point back')
    )
    expect(handler).toContain('const point = wheelPoint.current')
    expect(handler).toContain('document.elementFromPoint(point.x, point.y)')
    expect(handler).toContain('wheelPoint.current = { x: e.clientX, y: e.clientY }')
    expect(handler).toContain('const r = page.getBoundingClientRect()')
    expect(handler).toContain('anchor.current = {')
    // One hit test for the whole burst: it lives in the frame's apply arm,
    // not in the per-event wheel listener.
    expect(handler.indexOf('document.elementFromPoint'))
      .toBeLessThan(handler.indexOf('setScale('))
    expect(handler.indexOf('setScale(')).toBeLessThan(handler.indexOf('const onWheel'))
    expect(handler.indexOf('const onWheel')).toBeLessThan(handler.indexOf('wheel.push(d)'))
    expect((handler.match(/getBoundingClientRect\(\)/g) ?? [])).toHaveLength(1)
  })

  it('the Node whitelist knows the pure module', () => {
    expect(read('tsconfig.node.json')).toContain('"src/lib/zoomWheelSchedule.ts"')
  })
})

describe('the page count is announced and describes the page input', () => {
  it('the input names the total and the total is a polite live region', () => {
    const viewer = read('src/components/PdfViewer.tsx')
    expect(viewer).toContain('aria-describedby="pdf-total-pages"')
    expect(viewer).toContain('<span id="pdf-total-pages" role="status" aria-live="polite">')
    const input = viewer.slice(viewer.indexOf('className="pdf-page-input"'), viewer.indexOf('className="pdf-bar-gap"'))
    expect(input).toContain('aria-label={t(\'页码输入框\')}')
    expect(input).toContain("/ {numPages || '…'}")
    expect((input.match(/role="status"/g) ?? []).length).toBe(1)
  })

  it('the zoom readout keeps its own live region', () => {
    const viewer = read('src/components/PdfViewer.tsx')
    const block = viewer.slice(viewer.indexOf('className="pdf-zoom-val"') - 20, viewer.indexOf('{Math.round(scale * 100)}%'))
    expect(block).toContain('role="status"')
    expect(block).toContain('aria-live="polite"')
  })

  it('the handoff names both new rules', () => {
    const handoff = read('HANDOFF.md')
    expect(handoff).toContain('一次捏合不再换一百次整窗重绘')
    expect(handoff).toContain('总页数不再只是看得见的一个数')
    expect(handoff).toContain('两条真机纯判据跟上两批预读')
    expect(handoff).not.toContain('+- **')
  })

  it('the real-app smoke has a pure judgment for the pinch rule', () => {
    const smoke = read('electron/main/smoke.ts')
    expect(smoke).toContain("import { ORDERED_BATCH_LANES } from '../../src/lib/orderedBatchLanes'")
    expect(smoke).toContain('a hundred-event pinch is one scale write with the same answer')
    expect(smoke).toContain('a cancelled pinch frame leaves no late scale write')
    expect(smoke).toContain('PAGE_BATCH_SIZE * ORDERED_BATCH_LANES')
    expect((smoke.match(/PAGE_BATCH_SIZE \* ORDERED_BATCH_LANES/g) ?? []).length).toBe(2)
    expect(smoke).not.toContain("!deadWalk.events.includes('read:9')")
  })
})

describe('the clamp itself is unchanged by the new rule', () => {
  it('the pure module says nothing about the scale limits', () => {
    const module = read('src/lib/zoomWheelSchedule.ts')
    expect(module).not.toContain('clampScale')
    expect(module).not.toContain('MIN_SCALE')
  })

  it('away from the limits the two models agree on a thousand events', () => {
    const deltas = Array.from({ length: 1000 }, (_, i) => ((i % 17) - 8) * 1.5)
    const sum = deltas.reduce((a, b) => a + b, 0)
    let compared = 0
    for (const scale of [0.6, 1, 1.8, 2.5]) {
      // A trajectory that touches a clamp loses its overshoot in the old
      // per-event model, so the two answers can only be compared where the
      // whole run stayed inside the limits.
      let running = scale
      let inside = true
      for (const d of deltas) {
        running *= Math.exp(-d * 0.002)
        if (running <= MIN_SCALE || running >= MAX_SCALE) { inside = false; break }
      }
      if (!inside) continue
      compared++
      expect(clampScale(scale * zoomWheelFactor(sum))).toBeCloseTo(oldModel(scale, deltas), 10)
    }
    expect(compared).toBe(4)
  })
})
