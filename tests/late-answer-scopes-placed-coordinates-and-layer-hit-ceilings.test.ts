/**
 * Why the last handful of late-answer arms and placed coordinates have the
 * same rule as their siblings.
 *
 * The references cluster, the citation count refresh, the update settings,
 * the two theme subscriptions, the full-text progress beat and the three
 * annotation edit reports all answer after an await, while the view or the
 * paper on screen can have changed. Their brothers already asked a scope or
 * a `dead` flag; these were the remaining bare writes. The second half is
 * the same story for numbers: a finite input is not a finite CSS percentage
 * once it has been multiplied, and Math.min/Math.max/Math.round carry NaN
 * into `NaNpx` on fixed cards, menus and tooltips.
 *
 * Pure placement rules are checked value by value; the wiring checks read
 * the source without running Electron, so no window or IPC is needed.
 */
import { readAppSource } from './appSource'
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

import { overlayHitBounds } from '../src/lib/annotationOverlay'
import { clampMenuSpot, sameMenuSpot, ROW_MENU_MARGIN } from '../src/lib/rowMenuSpot'
import { spotFor, sameSpot, spotState, GAP, type Box, type Viewport } from '../src/lib/cardSpot'
import { tooltipBox } from '../src/lib/tooltipPress'
import { createViewGeneration } from '../src/lib/viewGeneration'

const read = (p: string): string =>
  fs.readFileSync(path.join(process.cwd(), p), 'utf8').replace(/\r\n/g, '\n')

const box = (left: number, top: number, width = 80, height = 40): Box => ({
  left, top, bottom: top + height, width, height
})
const view: Viewport = { width: 1000, height: 800 }

describe('a finite coordinate is still not a finite percentage', () => {
  it('refuses a product that overflows to Infinity% or leaves the page', () => {
    expect(overlayHitBounds({ x: 1e308, y: 0, w: 0.2, h: 0.02 }))
      .toEqual({ left: '0%', top: '0%', width: '20%', height: '2%' })
    expect(overlayHitBounds({ x: 1e300, y: 0, w: 0.2, h: 0.02 }).left).toBe('0%')
    expect(overlayHitBounds({ x: -1e300, y: 0.1, w: 0.2, h: 0.02 }).left).toBe('0%')
  })

  it('keeps the four normal percentages the inline rule used', () => {
    expect(overlayHitBounds({ x: 0.1, y: -0.1, w: 1.2, h: 0.005 }))
      .toEqual({ left: '10%', top: '-10%', width: '120%', height: '0.5%' })
  })
})

describe('a placed menu reads finite pointer coordinates only', () => {
  it('a NaN or infinite pointer still lands inside the window', () => {
    for (const [x, y] of [[NaN, NaN], [Infinity, -Infinity], [1e308, NaN]]) {
      const spot = clampMenuSpot(x, y, 208, 240, view)
      expect(Number.isFinite(spot.left)).toBe(true)
      expect(Number.isFinite(spot.top)).toBe(true)
      expect(spot.left).toBeGreaterThanOrEqual(ROW_MENU_MARGIN)
      expect(spot.top).toBeGreaterThanOrEqual(ROW_MENU_MARGIN)
    }
  })

  it('normal coordinates are unchanged', () => {
    expect(clampMenuSpot(40, 20, 208, 240, view)).toEqual({ left: 40, top: 20 })
  })

  it('two NaN readings are the same reading, so the layout effect settles', () => {
    expect(sameMenuSpot({ left: NaN, top: 1 }, { left: NaN, top: 1 })).toBe(true)
    expect(sameMenuSpot({ left: 1, top: 1 }, { left: NaN, top: 1 })).toBe(false)
  })
})

describe('a fixed card reads finite boxes and a finite viewport', () => {
  it('a NaN anchor, card or viewport cannot write NaNpx', () => {
    const bad: Box = { left: NaN, top: NaN, bottom: NaN, width: NaN, height: NaN }
    for (const [anchor, card, vp] of [
      [bad, box(0, 0), view],
      [box(100, 200), bad, view],
      [box(100, 200), box(0, 0), { width: NaN, height: NaN }]
    ] as [Box, Box, Viewport][]) {
      const spot = spotFor(anchor, card, vp)
      expect(Number.isFinite(spot.top)).toBe(true)
      expect(Number.isFinite(spot.left)).toBe(true)
      expect(spot.top).toBeGreaterThanOrEqual(GAP)
      expect(spot.left).toBeGreaterThanOrEqual(GAP)
    }
  })

  it('normal boxes keep their exact placement', () => {
    expect(spotFor(box(10, 50), box(0, 0, 100, 20), view)).toEqual({ top: 94, left: 10 })
  })

  it('a NaN reading keeps the previous object instead of repainting', () => {
    const prev = { top: NaN, left: NaN }
    expect(sameSpot(prev, { top: NaN, left: NaN })).toBe(true)
    expect(spotState(prev, { top: NaN, left: NaN })).toBe(prev)
    expect(sameSpot(prev, { top: GAP, left: GAP })).toBe(false)
  })
})

describe('the touch tooltip clamps every injected measurement', () => {
  it('NaN pointer and window readings answer a finite spot', () => {
    const got = tooltipBox(NaN, NaN, NaN, NaN, NaN, NaN)
    expect(Number.isFinite(got.left)).toBe(true)
    expect(Number.isFinite(got.top)).toBe(true)
    expect(got.left).toBeGreaterThanOrEqual(8)
    expect(got.top).toBeGreaterThanOrEqual(8)
  })

  it('a huge finite reading cannot push the bubble off the window', () => {
    const got = tooltipBox(1e308, 1e308, 1e308, 1e308)
    expect(Number.isFinite(got.left)).toBe(true)
    expect(Number.isFinite(got.top)).toBe(true)
  })

  it('normal readings keep the old clamp', () => {
    expect(tooltipBox(500, 700, 1000, 800))
      .toEqual({ left: Math.max(8, Math.min(500 - 140, 1000 - 280 - 8)), top: Math.max(8, Math.min(724, 800 - 64 - 8)) })
  })
})

describe('the view generation owns the long-running answers', () => {
  it('leaving and coming back still refuses the answer from before', () => {
    const gen = createViewGeneration<'library' | 'reader'>('library')
    const from = gen.read()
    gen.set('reader')
    gen.set('library')
    expect(gen.view()).toBe('library')
    expect(gen.still(from)).toBe(false)
  })
})

describe('the remaining late-answer arms ask the same door as their brothers', () => {
  const app = readAppSource(read)

  it('the references build and cancel finally arms are scoped', () => {
    const build = app.slice(app.indexOf('const buildRefs ='), app.indexOf('const cancelRefsBuild ='))
    const tail = build.slice(build.indexOf('} finally {'))
    expect(tail).toContain('if (scopeRef.current !== \'references\') return')
    const cancel = app.slice(app.indexOf('const cancelRefsBuild ='), app.indexOf('const retryRefs ='))
    expect(cancel.match(/refsAnswerScope\.current\.mayReport\(from\)/g) ?? []).toHaveLength(3)
    expect(cancel.slice(cancel.indexOf('} finally {'))).toContain('mayReport(from)')
  })

  it('the two remaining subscriptions and the idle timer cleanup ask dead', () => {
    // 订阅改为分别卸载，合并检查三个推送入口，计时器在各自的清理函数中断开。
    const counts = read('src/lib/hooks/useCitationRefresh.ts')
    const updates = read('src/lib/hooks/useAppUpdates.ts')
    const notes = read('src/lib/hooks/useLibraryNotes.ts')
    const effect = counts.slice(counts.indexOf('const offCounts =')) + updates.slice(updates.indexOf('const offUpd ='))
    expect(effect.match(/if \(dead\) return/g) ?? []).toHaveLength(3)
    expect(updates.slice(updates.indexOf('return () => {'))).toContain('updateIdleTimer.current = null')
    expect(notes.slice(notes.indexOf('return () => {'))).toContain('annRefreshTimer.current = null')
  })

  it('the citation count refresh and the update settings check their generation', () => {
    const refresh = app.slice(app.indexOf('const refreshCitationCounts ='), app.indexOf('const stopCitationRefresh ='))
    expect(refresh).toContain('const from = viewRef.current.read()')
    expect(refresh.match(/!viewRef\.current\.still\(from\)/g) ?? []).toHaveLength(2)
    expect(refresh).toContain('citationRefreshActive.current = false')
    const stop = app.slice(app.indexOf('const stopCitationRefresh ='), app.indexOf('  return {\n    citationCounts,'))
    expect(stop).toContain('const from = viewRef.current.read()')
    expect(stop).toContain('if (!viewRef.current.still(from)) return')
    const retry = app.slice(app.indexOf('const retryUpdate ='), app.indexOf('  return { upd,'))
    expect(retry).toContain('if (!viewRef.current.still(from)) return')
    expect(retry).toContain('const r = await updateCheckAnswer(window.api.checkUpdate())')
  })

  it('the theme matchMedia and full-text progress arms are alive gated', () => {
    const config = read('src/lib/hooks/useConfig.ts')
    const mq = config.slice(config.indexOf('const onMq ='))
    expect(mq.slice(0, 300)).toContain('if (dead) return')
    const ft = read('src/lib/hooks/useFullText.ts')
    const progress = ft.slice(ft.indexOf('return window.api.onFtProgress'))
    expect(progress.slice(0, 400)).toContain('if (!alive.current) return')
    expect(progress).toContain('commandEpoch.current.observe()')
  })

  it('all three annotation edit reports ask the document scope', () => {
    const viewer = read('src/components/PdfViewer.tsx')
    expect(viewer).toContain('const reportEditFailure = (e: unknown, what: string, id: string, at: number)')
    expect(viewer).toContain('if (downloadScope.current.isCurrent(id, at)) setMsg(friendlyError(e, t(what), t))')
    expect(viewer.match(/reportEditFailure\(e, '/g) ?? []).toHaveLength(3)
    expect(viewer.match(/\.catch\(\(e\) => ignoreFailure\(FAILURE\.annotationEditTail, e\)\)/g) ?? [])
      .toHaveLength(3)
  })
})

describe('the painted layer and the synchronous candidate walk are bounded', () => {
  it('the layer caps the query, the walk and the rectangles', () => {
    const layer = read('src/lib/pdfFindLayer.ts')
    expect(layer).toContain('const MAX_LAYER_QUERY = 500')
    expect(layer).toContain('const MAX_LAYER_RECTS = 2_000')
    expect(layer).toContain('query.length > MAX_LAYER_QUERY')
    expect(layer).toContain('out.length < MAX_LAYER_RECTS')
    expect(layer).toContain('if (out.length >= MAX_LAYER_RECTS) break')
    expect(layer.slice(layer.indexOf("import type { Rect } from './pdfgeom'"), layer.indexOf('export function findLayerRects')))
      .not.toContain('import {')
  })

  it('the synchronous candidate walk counts paths and rows', () => {
    const refs = read('electron/main/refsindex.ts')
    const sync = refs.slice(refs.indexOf('function candidates(): Doc[]'), refs.indexOf('/**\n * The same answer without a synchronous stat loop'))
    expect(sync).toContain('checked >= MAX_REFS_CACHE_ENTRIES')
    expect(sync).toContain('list.length >= MAX_REFS_CACHE_ENTRIES')
    expect(sync).toContain('checked++')
    expect(sync).not.toContain('docs.filter(')
  })
})
