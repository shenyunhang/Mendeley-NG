/**
 * Three answers to the last pass's open edges, each with a pure rule underneath.
 *
 * - Four doors read the annotation table for the export menu's shallow copy,
 *   but only mount and unmount advanced the old counter. A slow debounced
 *   answer could therefore roll the menu back to a stale snapshot.
 * - The continuous column still built one wrapper and one box per page on
 *   every render of the reader. `continuousPageFacts.ts` gives those rows a
 *   boundary that compares geometry and window membership only.
 * - Touch readers never saw the two badges that say where a PDF link goes,
 *   because both were hover-only. The tenth coarse pass makes them persistent.
 *
 * The pure rules are checked against the old models and against event grids;
 * the rest are source-level guards for the wiring, the CSS, the whitelist and
 * the handoff.
 */
import { readAppSource } from './appSource'
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

import {
  createAnnotationAnswerEpoch,
  type AnnotationAnswerEpoch
} from '../src/lib/annotationAnswer'
import {
  continuousPageBox,
  sameContinuousPage,
  type ContinuousPageShape
} from '../src/lib/continuousPageFacts'
import { pageInWindow } from '../src/lib/pageWindow'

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

/** The old counter: bumped once on mount, never when a read starts. Every
 *  in-flight answer therefore looks current and the last one to land wins. */
type Event = { kind: 'start' | 'answer'; read: number }
function landSnapshot(events: Event[], epoch: AnnotationAnswerEpoch | null): number {
  const pending = new Map<number, number>()
  let snapshot = -1
  for (const e of events) {
    if (e.kind === 'start') {
      pending.set(e.read, epoch ? epoch.claim() : 1)
    } else {
      const mine = pending.get(e.read) ?? 1
      if (epoch ? epoch.isCurrent(mine) : mine === 1) snapshot = e.read
    }
  }
  return snapshot
}

const oldEvents: Event[] = [
  { kind: 'start', read: 1 }, // the debounced refresh after an early write
  { kind: 'start', read: 2 }, // openNotes reads the newer table
  { kind: 'answer', read: 2 },
  { kind: 'answer', read: 1 } // the slow one lands last
]

describe('the newest annotation read owns the export menu snapshot', () => {
  it('the old single counter accepts the stale answer', () => {
    expect(landSnapshot(oldEvents, null)).toBe(1)
  })

  it('claiming on read starts keeps the fresh answer', () => {
    expect(landSnapshot(oldEvents, createAnnotationAnswerEpoch())).toBe(2)
  })

  it('in-order answers are unchanged by the new rule', () => {
    const events: Event[] = [
      { kind: 'start', read: 1 },
      { kind: 'answer', read: 1 },
      { kind: 'start', read: 2 },
      { kind: 'answer', read: 2 }
    ]
    expect(landSnapshot(events, null)).toBe(2)
    expect(landSnapshot(events, createAnnotationAnswerEpoch())).toBe(2)
  })

  it('unmount invalidates every pending answer at once', () => {
    const epoch = createAnnotationAnswerEpoch()
    const a = epoch.claim()
    const b = epoch.claim()
    expect(epoch.isCurrent(a)).toBe(false)
    expect(epoch.isCurrent(b)).toBe(true)
    epoch.invalidate()
    expect(epoch.isCurrent(b)).toBe(false)
    expect(landSnapshot([{ kind: 'answer', read: 99 }], epoch)).toBe(-1)
  })

  it('claims are strictly increasing and start at one', () => {
    const epoch = createAnnotationAnswerEpoch()
    expect([epoch.claim(), epoch.claim(), epoch.claim()]).toEqual([1, 2, 3])
  })

  it('all four doors claim and all four answers check the same epoch', () => {
    const app = readAppSource(read)
    expect(app).toContain("import { createAnnotationAnswerEpoch } from '../annotationAnswer'")
    expect(app).toContain('const annEpoch = useRef(createAnnotationAnswerEpoch())')
    expect((app.match(/const mine = annEpoch\.current\.claim\(\)/g) ?? [])).toHaveLength(4)
    expect((app.match(/annEpoch\.current\.isCurrent\(mine\)/g) ?? [])).toHaveLength(4)
    expect(app).toContain('annEpoch.current.invalidate()')
    expect((app.match(/readAnnotationTable\(\)/g) ?? [])).toHaveLength(4)
    expect(app).not.toContain('annGeneration')
    const notes = app.slice(
      app.indexOf('const openNotes = async () => {'),
      app.indexOf('const deleteAnnotation = async (mark: Annotation) => {')
    )
    expect(notes).toContain('annEpoch.current.isCurrent(mine), all, annsLive.current.read()')
    expect(notes).toContain('if (pane.maySetAnns) setAnns(annsLive.current.publish(pane.rows))')
    expect(notes).toContain("setView({ kind: 'annotations', anns: pane.rows })")
    expect(notes).not.toContain("setView({ kind: 'annotations', anns: all })")
  })
})

const row = (
  n: number,
  mounted: boolean,
  content: unknown,
  h = 120,
  w = 84,
  marking = false
): ContinuousPageShape => ({ n, h, w, marking, mounted, content })

describe('one wrapper per page, but only changed wrappers render', () => {
  it('the geometry rule is the old inline expression, value for value', () => {
    const cases: ({ w: number; h: number } | undefined)[] = [
      undefined,
      { w: 0, h: 0 },
      { w: 612, h: 792 },
      { w: 300.5, h: 400.25 }
    ]
    for (const s of cases) {
      for (const scale of [0.5, 1, 1.75]) {
        const h = s ? s.h * scale : 0
        const w = s ? s.w * scale : 0
        expect(continuousPageBox(s, scale, 12)).toEqual({
          h,
          w,
          height: h ? h + 12 : undefined,
          width: w || undefined
        })
      }
    }
  })

  it('a fresh content bundle leaves every unmounted row alone', () => {
    const a = {}
    const b = {}
    expect(sameContinuousPage(row(7, false, a), row(7, false, b))).toBe(true)
    expect(sameContinuousPage(row(7, true, a), row(7, true, b))).toBe(false)
    expect(sameContinuousPage(row(7, true, a), row(7, true, a))).toBe(true)
  })

  it('geometry, marking, membership and page number all force a render', () => {
    const c = {}
    expect(sameContinuousPage(row(7, false, c), row(7, false, c, 121))).toBe(false)
    expect(sameContinuousPage(row(7, false, c), row(7, false, c, 120, 85))).toBe(false)
    expect(sameContinuousPage(row(7, false, c), row(7, false, c, 120, 84, true))).toBe(false)
    expect(sameContinuousPage(row(7, false, c), row(7, true, c))).toBe(false)
    expect(sameContinuousPage(row(7, true, c), row(7, false, c))).toBe(false)
    expect(sameContinuousPage(row(7, false, c), row(8, false, c))).toBe(false)
  })

  it('a one-page scroll over a 500-page paper renders eight rows, not five hundred', () => {
    const pages = 500
    const before = { start: 10, end: 16 }
    const after = { start: 11, end: 17 }
    const oldContent = {}
    const newContent = {}
    let oldRenders = 0
    let newRenders = 0
    for (let n = 1; n <= pages; n++) {
      oldRenders++
      const prev = row(n, pageInWindow(n, before), oldContent)
      const next = row(n, pageInWindow(n, after), newContent)
      if (!sameContinuousPage(prev, next)) newRenders++
    }
    expect(oldRenders).toBe(500)
    // six mounted rows see the new bundle, one row leaves and one enters.
    expect(newRenders).toBe(8)
  })

  it('a zoom still reaches every wrapper because the heights change', () => {
    const c = {}
    let renders = 0
    for (let n = 1; n <= 500; n++) {
      const prev = row(n, false, c, 792)
      const next = row(n, false, c, 990)
      if (!sameContinuousPage(prev, next)) renders++
    }
    expect(renders).toBe(500)
  })

  it('the viewer hands the bundle to a memoised row with the shared comparator', () => {
    const viewer = read('src/components/PdfViewer.tsx')
    expect(viewer).toContain("import { continuousPageBox, measuredSizeAllowed, measuredSizeCount, sameContinuousPage } from '../lib/continuousPageFacts'")
    expect(viewer).toContain('const ContinuousPage = memo(function ContinuousPage(')
    expect(viewer).toContain('}, sameContinuousPage)')
    expect(viewer).toContain('const contPageContent: ContinuousPageContent = {')
    expect(viewer).toContain('const box = continuousPageBox(sizes[n], scale, PGAP)')
    expect(viewer).toContain('<ContinuousPage')
    expect(viewer).toContain("{contPageNumbers.map((n) => {")
    expect(viewer).toContain('className={marking ? \'pg-wrap marking\' : \'pg-wrap\'}')
    expect(viewer).toContain('pageInWindow(n, pageWindow)')
  })
})

describe('touch readers see where a PDF link goes before pressing it', () => {
  it('the tenth coarse pass keeps both short badges visible', () => {
    const css = read('src/styles/first-run.css')
    const coarse = css.slice(css.indexOf('@media (pointer: coarse)'))
    expect(coarse).toContain('.pdf-link.ext:not(.own)::after,')
    expect(coarse).toContain('.pdf-link.own::after {')
    expect(coarse).toContain('content: var(--own-label, "");')
    expect(coarse).toContain("content: '↗';")
    expect(coarse).toContain('color: var(--accent-text);')
    expect(coarse).toContain('Tenth pass: a finger has no hover state')
  })

  it('the mouse-driven window keeps its hover-only rules', () => {
    const css = read('src/styles/tree-actions.css')
    expect(css).toContain('.pdf-link.ext:not(.own):hover::after')
    expect(css).toContain('.pdf-link.own:hover::after')
    expect(read('src/components/StatusBar.tsx')).toContain("root.style.setProperty('--own-label'")
  })
})

describe('wiring, whitelist and handoff', () => {
  it('both new pure modules are in the node whitelist', () => {
    const whitelist = read('tsconfig.node.json')
    expect(whitelist).toContain('"src/lib/annotationAnswer.ts"')
    expect(whitelist).toContain('"src/lib/continuousPageFacts.ts"')
  })

  it('the handoff records the three conventions', () => {
    const handoff = read('HANDOFF.md')
    expect(handoff).toContain('**四次标注表读取只有一代答案**')
    expect(handoff).toContain('**连续列的每个包装层有一道行边界**')
    expect(handoff).toContain('**第十批 coarse 触控**')
  })
})
