/**
 * Three answers the last pass left open, each with a pure rule underneath.
 *
 * - `forgetPaints()` cancels render tasks but cannot cancel a `getPage()`
 *   promise. A late paint from the paper being left wrote its bitmap, text
 *   layer and paint record onto the new paper's canvas, and the new paper's
 *   repaint then skipped the page. The same shape applied to a batch of
 *   sixteen page heights landing after the reset effect cleared `sizes`.
 * - Links and citation markers reset on the PDF path only. 「重试打开」 and
 *   two catalogue rows sharing a local PDF both create a fresh pdf.js proxy
 *   at the same path, so the old paper's hotspots stayed on the new paper.
 * - A pinned citation card followed its marker with `follow()`, but a marker
 *   still connected and scrolled out of the viewport was still placed: the
 *   card hung at the window edge showing an entry for a citation no longer
 *   on screen.
 *
 * Every rule is checked against the old behaviour over a grid of fixed
 * inputs; the rest are wiring guards for the four product files and the
 * handoff. Nothing here needs a browser, a PDF or a clock.
 */
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

import {
  mayCommitPaint,
  mergeMeasuredSizes
} from '../src/lib/continuousPaintAnswer'
import {
  createLazyPageScope,
  lazyPageDocKey,
  sameLazyPageIdentity
} from '../src/lib/lazyPageScope'
import { createLazyPages } from '../src/lib/lazyPages'
import { createContinuousGenerations } from '../src/lib/continuousGenerations'
import {
  anchorInView,
  createCardSpotter,
  spotFor,
  spotState,
  type Box,
  type Spot,
  type Viewport
} from '../src/lib/cardSpot'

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

const box = (top: number, left: number): Box => ({
  top,
  bottom: top + 20,
  left,
  width: 120,
  height: 20
})
const view: Viewport = { width: 1000, height: 800 }
const height = (h: number) => ({ w: 600, h })

describe('a paint only commits to the layout that asked for it', () => {
  it('the old canvas-only rule cannot see a document or reader change', () => {
    const oldRule = (canvasStillMounted: boolean) => canvasStillMounted
    // Control: the old exit would have let every one of these through.
    const stale = [
      [3, 4, true, true],
      [4, 4, false, true],
      [3, 4, false, true],
      [4, 4, true, false]
    ] as const
    expect(stale.every(([g, c, alive, mounted]) =>
      mayCommitPaint(g, c, alive, mounted) === false))
      .toBe(true)
    // Control: three of those four would have reached the canvas under the
    // old rule, so the new one is closing a real hole rather than restating it.
    expect(stale.filter(([, , , mounted]) => oldRule(mounted)).length).toBe(3)
    expect(mayCommitPaint(4, 4, true, true)).toBe(true)
  })

  it('answers the whole generation, alive and canvas grid', () => {
    let checked = 0
    for (const g of [1, 2, 3]) {
      for (const current of [1, 2, 3]) {
        for (const alive of [true, false]) {
          for (const mounted of [true, false]) {
            expect(mayCommitPaint(g, current, alive, mounted))
              .toBe(g === current && alive && mounted)
            checked++
          }
        }
      }
    }
    expect(checked).toBe(36)
  })

  it('a cancellation resolving after a zoom does not record a paint', () => {
    const gens = createContinuousGenerations()
    const g = gens.paintAtStart()
    expect(mayCommitPaint(g, gens.paintAtStart(), true, true)).toBe(true)
    gens.invalidatePaint()
    expect(gens.paintIsWanted(g)).toBe(false)
    expect(mayCommitPaint(g, gens.paintAtStart(), true, true)).toBe(false)
    // The new generation's own read commits normally.
    const fresh = gens.paintAtStart()
    expect(mayCommitPaint(fresh, gens.paintAtStart(), true, true)).toBe(true)
  })
})

describe('a measured batch only writes heights for the paper that asked', () => {
  it('a stale batch returns the very same table object', () => {
    const prev = { 1: height(800), 2: height(810) }
    const got = [[3, height(790)], [4, null]] as const
    expect(mergeMeasuredSizes(prev, got, false)).toBe(prev)
    expect(mergeMeasuredSizes({}, [[1, height(800)]] as const, false)).toEqual({})
  })

  it('matches the old inline loop over every finite, present and missing shape', () => {
    const oldLoop = (
      prev: Record<number, { w: number; h: number }>,
      got: readonly (readonly [number, { w: number; h: number } | null])[]
    ) => {
      let next = prev
      for (const [n, s] of got) {
        if (!s || next[n]) continue
        if (next === prev) next = { ...prev }
        next[n] = s
      }
      return next
    }
    const shapes: (readonly [number, { w: number; h: number } | null])[][] = [
      [],
      [[3, null]],
      [[3, height(790)]],
      [[1, height(999)], [3, height(790)]],
      [[3, height(790)], [3, height(791)]],
      [[2, height(0)], [9, height(-5)]]
    ]
    const prevs: Record<number, { w: number; h: number }>[] = [
      {}, { 1: height(800) }, { 1: height(800), 2: height(810) }
    ]
    for (const prev of prevs) {
      for (const got of shapes) {
        expect(mergeMeasuredSizes(prev, got, true)).toEqual(oldLoop(prev, got))
      }
    }
  })

  it('a no-op accepted batch does not allocate a new table', () => {
    const prev = { 1: height(800) }
    expect(mergeMeasuredSizes(prev, [[1, height(999)], [2, null]] as const, true)).toBe(prev)
  })

  it('a non-finite height is an intended break: the prefix sum already refuses it', () => {
    const prev: Record<number, { w: number; h: number }> = {}
    expect(mergeMeasuredSizes(prev, [[1, height(NaN)], [2, height(Infinity)]] as const, true))
      .toBe(prev)
    expect(mergeMeasuredSizes(prev, [[1, height(NaN)], [2, height(792)]] as const, true))
      .toEqual({ 2: height(792) })
    expect(read('src/lib/continuousGeometry.ts')).toContain('!Number.isFinite(s.h)')
  })
})

describe('lazy page reads carry the identity of their PDF proxy', () => {
  const a = { key: 'a.pdf', pdf: { name: 'first' } }
  const b = { key: 'a.pdf', pdf: { name: 'second' } }
  const other = { key: 'b.pdf', pdf: a.pdf }

  it('the old path-only rule cannot see a reopened file', () => {
    const oldRule = (prev: string | undefined, key: string | undefined) => prev === key
    expect(oldRule(a.key, b.key)).toBe(true)
    expect(sameLazyPageIdentity(a, b)).toBe(false)
  })

  it('answers the identity grid and keeps A -> B -> A distinct', () => {
    expect(sameLazyPageIdentity(a, { ...a })).toBe(true)
    expect(sameLazyPageIdentity(a, b)).toBe(false)
    expect(sameLazyPageIdentity(a, other)).toBe(false)
    expect(sameLazyPageIdentity({ key: null, pdf: null }, { key: undefined, pdf: null }))
      .toBe(false)
    const scope = createLazyPageScope()
    expect(scope.observe(a)).toBe(true)
    const first = scope.docKey()
    expect(scope.observe({ ...a })).toBe(false)
    expect(scope.docKey()).toBe(first)
    expect(scope.observe(b)).toBe(true)
    const second = scope.docKey()
    expect(second).not.toBe(first)
    expect(scope.observe(a)).toBe(true)
    expect(scope.docKey()).not.toBe(first)
    expect(scope.docKey()).not.toBe(second)
    expect(lazyPageDocKey('a.pdf', 3)).toBe('3:a.pdf')
    expect(lazyPageDocKey(null, 1)).toBe('1:')
  })

  it('an answer carrying the old id is refused even after invalidate was missed', () => {
    const scope = createLazyPageScope()
    scope.observe(a)
    const first = scope.docKey()
    const written: string[] = []
    const pages = createLazyPages<string, string[]>(
      (answer) => {
        if (answer.doc !== scope.docKey()) return
        written.push(`${answer.doc}:${answer.page}:${answer.value.join(',')}`)
      },
      []
    )
    let resolve!: (v: string[]) => void
    pages.read(first, 4, () => new Promise<string[]>((res) => { resolve = res }))
    expect(scope.observe(b)).toBe(true)
    resolve(['old-paper-link'])
    return Promise.resolve().then(() => {
      expect(written).toEqual([])
      // The read itself completed and released its busy slot; only the write
      // was refused. Nothing was invalidated here, so the id is the reason.
      expect(pages.isBusy(4)).toBe(false)
    })
  })
})

describe('a card closes when its marker leaves the window', () => {
  it('an anchor fully outside on any side is not in view', () => {
    const viewCases: [Box, boolean][] = [
      [box(100, 200), true],
      [{ ...box(100, 200), bottom: -1 }, false],
      [{ ...box(100, 200), top: 800 }, false],
      [{ ...box(100, 200), top: 799, bottom: 819 }, true],
      [{ ...box(100, 200), left: -121 }, false],
      [{ ...box(100, 200), left: 1000 }, false],
      [{ ...box(100, 200), left: 990, width: 120 }, true]
    ]
    for (const [anchor, want] of viewCases) {
      expect(anchorInView(anchor, view)).toBe(want)
    }
  })

  it('the old placement clamped an offscreen marker to an edge instead of closing', () => {
    const card: Box = { top: 0, bottom: 140, left: 0, width: 300, height: 140 }
    const above = box(-200, 200)
    const below = box(900, 200)
    const placedAbove = spotFor(above, card, view)
    const placedBelow = spotFor(below, card, view)
    expect(anchorInView(above, view)).toBe(false)
    expect(anchorInView(below, view)).toBe(false)
    // One goes off the top of the window, the other is flipped up and pinned
    // near the bottom edge. Neither says "the marker is no longer there".
    expect(placedAbove.top).toBe(-176)
    expect(placedBelow.top).toBe(756)
    expect(placedAbove.left).toBe(200)
  })

  it('follow and resize close it, the first measure still places it', () => {
    const card: Box = { top: 0, bottom: 140, left: 0, width: 300, height: 140 }
    const anchor = box(100, 200)
    const state: { anchor: Box | null; card: Box | null; view: Viewport } = {
      anchor, card, view
    }
    const seen: (Spot | null)[] = []
    let closed = 0
    const spotter = createCardSpotter(
      () => state,
      (s) => seen.push(s),
      () => { closed += 1 }
    )
    const first = spotFor(anchor, card, view)
    spotter.measure()
    expect(seen.at(-1)).toEqual(first)
    state.anchor = box(-200, 200)
    const before = seen.length
    spotter.follow()
    expect(closed).toBe(1)
    expect(seen.length).toBe(before)
    spotter.resize()
    expect(closed).toBe(2)
    expect(seen.length).toBe(before)
    // Coming back into view places the card again from fresh boxes.
    state.anchor = anchor
    spotter.follow()
    expect(seen.at(-1)).toEqual(first)
    expect(closed).toBe(2)
    // The first read is still the old placement, even for a marker outside
    // the window: a press on it is not a reason to hide the card it opened.
    const early: { spot: (Spot | null)[]; closed: number } = { spot: [], closed: 0 }
    const earlySpotter = createCardSpotter(
      () => ({ anchor: box(-200, 200), card, view }),
      (s) => early.spot.push(s),
      () => { early.closed += 1 }
    )
    earlySpotter.measure()
    expect(early.spot.at(-1)).toEqual(spotFor(box(-200, 200), card, view))
    expect(early.closed).toBe(0)
    // The next movement reading is where the visibility answer belongs.
    earlySpotter.follow()
    expect(early.closed).toBe(1)
    spotter.dispose()
    closed = 0
    state.anchor = box(-200, 200)
    spotter.follow()
    expect(closed).toBe(0)
  })

  it('the placement is still deduplicated while the marker stays put', () => {
    let prev: Spot | null = null
    const anchor = box(100, 200)
    const card: Box = { top: 0, bottom: 140, left: 0, width: 300, height: 140 }
    const next = spotFor(anchor, card, view)
    prev = spotState(prev, next)
    expect(spotState(prev, spotFor(anchor, card, view))).toBe(prev)
  })
})

describe('the wiring and the handoff', () => {
  it('every await boundary of the painter asks the shared rule', () => {
    const hook = read('src/lib/hooks/useContinuousPages.ts')
    expect(hook).toContain("import { mayCommitPaint } from '../continuousPaintAnswer'")
    expect(hook).toContain('async (n: number, s: number, g: number)')
    expect(hook).toContain('paintPage(n, s, g)')
    expect((hook.match(/if \(!current\(\)\) return/g) ?? []).length).toBe(2)
    expect(hook).toContain('if (current()) painted.current.delete(n)')
    expect(hook).toContain('gens.current.paintAtStart()')
    expect(hook).toContain('useEffect(() => () => forgetPaints(), [])')
  })

  it('both size writers go through the scoped merge', () => {
    const viewer = read('src/components/PdfViewer.tsx')
    expect(viewer).toContain("import { mergeMeasuredSizes } from '../lib/continuousPaintAnswer'")
    expect(viewer).toContain("sizeScope.current.switchTo(`${doc.id}:${openRetry}`)")
    expect((viewer.match(/const at = sizeScope\.current\.epoch\(\)/g) ?? []).length).toBe(2)
    expect((viewer.match(/mergeMeasuredSizes\(/g) ?? []).length).toBe(2)
    expect(viewer).toContain('sizeScope.current.epoch() === at')
    expect(viewer).not.toContain('let next = prev')
  })

  it('the lazy hook observes the proxy and hands its id to every read', () => {
    const hook = read('src/lib/hooks/useLazyPdfPages.ts')
    expect(hook).toContain("import { createLazyPageScope } from '../lazyPageScope'")
    expect(hook).toContain('scope.current.observe({ key: o.docKey, pdf })')
    expect(hook).toContain('const docId = scope.current.docKey()')
    expect(hook).toContain('if (a.doc !== scope.current.docKey()) return')
    expect(hook).toContain('lazy.current?.read(docId, n, (p) => loadRef.current(pdf, p))')
    expect(hook).toContain('}, [docId])')
    expect(hook).not.toContain('}, [o.docKey])')
    expect(hook).toContain('useEffect(() => () => lazy.current?.invalidate(), [])')
  })

  it('the spotter owns the visibility answer and the hook still owns the follow', () => {
    const card = read('src/lib/cardSpot.ts')
    expect(card).toContain('export function anchorInView(anchor: Box, view: Viewport): boolean')
    expect(card).toContain('if (fromResize && !anchorInView(r.anchor, r.view))')
    expect(card).toContain('if (!r.anchor) {')
    expect(card).toContain('follow: () => apply(true)')
    expect(read('src/lib/hooks/useCiteCard.ts')).toContain('() => spotter.follow()')
  })

  it('the handoff records all three rules', () => {
    const handoff = read('HANDOFF.md')
    expect(handoff).toContain('迟到的绘制与页高不再落到新论文上')
    expect(handoff).toContain('懒加载页的身份跟着 PDF 代理走')
    expect(handoff).toContain('标记滚出窗口的卡片不再贴边')
  })
})
