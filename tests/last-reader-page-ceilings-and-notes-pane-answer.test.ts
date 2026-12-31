/**
 * The two surfaces this pass closed.
 *
 * - Seven worker round trips in the reader still had no ceiling of their
 *   own: page sizes, the outline, the offscreen bitmap warm, the visible
 *   render, the two outline-jump reads, and the continuous column's paint.
 *   Each one holds a queue, a busy map, a generation claim or the only
 *   "retry drawing" banner behind it, so a single page whose worker never
 *   answers took a whole path out for the rest of the session.
 * - `openNotes` opened the cross-document notes pane with the table its own
 *   read had captured even when a newer read had already published fresher
 *   rows. The epoch protected only the export menu's shallow copy, so the
 *   pane and the menu disagreed until the pane was opened again.
 *
 * Both rules are pure; the rest are source-level guards for the wiring, the
 * compiler whitelist and the handoff.
 */
import { readAppSource } from './appSource'
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

import { boundedPageSize } from '../src/lib/pageSizeCeiling'
import { PDF_PAGE_READ_TIMEOUT_MS } from '../src/lib/timing'
import { createNotesPaneSnapshot, notesPaneAnswer } from '../src/lib/notesPaneAnswer'
import type { TimeoutClock } from '../shared/clocks'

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

/** A manual clock whose pending ceilings can be fired without waiting. */
const fakeClock = () => {
  let seq = 0
  const timers = new Map<number, { fn: () => void; ms: number }>()
  const clock: TimeoutClock = {
    set: (fn, ms) => {
      const handle = ++seq
      timers.set(handle, { fn, ms })
      return handle
    },
    clear: (handle) => { timers.delete(handle as number) }
  }
  return {
    clock,
    fire: () => {
      for (const [handle, timer] of [...timers]) {
        timers.delete(handle)
        timer.fn()
      }
    },
    pending: () => [...timers.values()].map((t) => t.ms)
  }
}

const deferred = <T>() => {
  let resolve!: (value: T) => void
  let reject!: (reason: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

type Size = { w: number; h: number }
const size = (w: number, h: number): Size => ({ w, h })

describe('a page that never gives up its size answers null', () => {
  it('the shared ceiling is fifteen seconds and an ordinary size keeps its identity', async () => {
    expect(PDF_PAGE_READ_TIMEOUT_MS).toBe(15000)
    const clock = fakeClock()
    const answer = size(612, 792)
    expect(await boundedPageSize(() => Promise.resolve(answer), 40, clock.clock)).toBe(answer)
    expect(clock.pending()).toEqual([])
    expect(await boundedPageSize(() => Promise.resolve(answer), 40)).toBe(answer)
  })

  it('a stalled or rejecting read costs one size, not the write queue behind it', async () => {
    const clock = fakeClock()
    const stalled = deferred<Size>()
    const answered = boundedPageSize(() => stalled.promise, 60, clock.clock)
    expect(clock.pending()).toEqual([60])
    clock.fire()
    expect(await answered).toBeNull()
    expect(clock.pending()).toEqual([])
    // The loser of the race keeps a handler attached, so resolving it is safe.
    stalled.resolve(size(1, 1))
    await Promise.resolve()
    expect(await boundedPageSize(() => Promise.reject(new Error('bad page')), 60, clock.clock))
      .toBeNull()
  })

  it('every reader worker read now goes through a bounded chain', () => {
    const viewer = read('src/components/PdfViewer.tsx')
    const hook = read('src/lib/hooks/useContinuousPages.ts')
    expect(viewer).toContain("import { boundedPdfPageRead } from '../lib/pdfPageCeiling'")
    expect(viewer).toContain("import { boundedPageSize } from '../lib/pageSizeCeiling'")
    expect(hook).toContain("import { boundedPdfPageRead } from '../pdfPageCeiling'")
    // Sizes, outline, warm, visible render, outline jump, continuous paint.
    expect(viewer).toContain('return boundedPageSize(async () => {')
    expect(viewer).toContain('const o = await boundedPdfPageRead(() => p.getOutline())')
    expect(viewer).toContain('boundedPdfPageRead(async () => {')
    expect(viewer).toContain('const pg = await boundedPdfPageRead(() => pdf.getPage(page))')
    expect(viewer).toContain('const idx = await boundedPdfPageRead(async () => {')
    expect(viewer).toContain('return await pdf.getPageIndex(ref)')
    expect(viewer).toContain('if (idx !== null && Number.isFinite(idx))')
    expect(hook).toContain('const pg = await boundedPdfPageRead(() => pdf.getPage(n))')
    expect((viewer.match(/boundedPdfPageRead\(/g) ?? [])).toHaveLength(4)
    expect((viewer.match(/getPage\(/g) ?? [])).toHaveLength(3)
    expect((hook.match(/getPage\(/g) ?? [])).toHaveLength(1)
    const measure = viewer.slice(
      viewer.indexOf('const measurePage = useCallback('),
      viewer.indexOf('const sizeOf = useCallback(')
    )
    expect(measure).toContain('return boundedPageSize(async () => {')
    expect(measure).toContain('if (!pdf) return Promise.resolve(null)')
    const warm = viewer.slice(
      viewer.indexOf('const renderTo = useCallback('),
      viewer.indexOf('const warm = (')
    )
    expect(warm).toContain('boundedPdfPageRead(async () => {')
    expect(warm).toContain('await pg.render({ canvasContext: ctx, viewport }).promise')
  })
})

describe('a late table read still opens the notes pane with the published rows', () => {
  it('a current answer owns both surfaces, a late one owns neither', () => {
    const answer = ['old-a', 'old-b']
    const published = ['fresh-a']
    expect(notesPaneAnswer(true, answer, published)).toEqual({
      rows: answer, maySetAnns: true
    })
    expect(notesPaneAnswer(false, answer, published)).toEqual({
      rows: published, maySetAnns: false
    })
    expect(notesPaneAnswer(false, answer, published).rows).toBe(published)
    // The old model used `all` in both cases, so the pane kept the stale table.
    expect(answer).not.toBe(published)
  })

  it('the snapshot remembers only what the epoch allowed to land', () => {
    const snap = createNotesPaneSnapshot<string>([])
    expect(snap.read()).toEqual([])
    const first = ['a']
    expect(snap.publish(first)).toBe(first)
    expect(snap.read()).toBe(first)
    const second = ['a', 'b']
    expect(snap.publish(second)).toBe(second)
    expect(snap.read()).toBe(second)
    expect(first).toEqual(['a'])
  })

  it('all four doors publish and openNotes uses the rule', () => {
    const app = readAppSource(read)
    expect(app).toContain("import { createNotesPaneSnapshot, notesPaneAnswer } from '../notesPaneAnswer'")
    expect(app).toContain('const annsLive = useRef(createNotesPaneSnapshot<Annotation>([]))')
    expect((app.match(/annsLive\.current\.publish\(/g) ?? [])).toHaveLength(4)
    const notes = app.slice(
      app.indexOf('const openNotes = async () => {'),
      app.indexOf('const deleteAnnotation = async (mark: Annotation) => {')
    )
    expect(notes).toContain('annEpoch.current.isCurrent(mine), all, annsLive.current.read()')
    expect(notes).toContain('if (pane.maySetAnns) setAnns(annsLive.current.publish(pane.rows))')
    expect(notes).toContain("setView({ kind: 'annotations', anns: pane.rows })")
    expect(notes).not.toContain("setView({ kind: 'annotations', anns: all })")
    // The epoch census itself is untouched by the new rule.
    expect((app.match(/const mine = annEpoch\.current\.claim\(\)/g) ?? [])).toHaveLength(4)
    expect((app.match(/readAnnotationTable\(\)/g) ?? [])).toHaveLength(4)
  })

  it('the whitelist and the handoff name both rules', () => {
    const config = JSON.parse(read('tsconfig.node.json')) as { include: string[] }
    expect(config.include).toContain('src/lib/pageSizeCeiling.ts')
    expect(config.include).toContain('src/lib/notesPaneAnswer.ts')
    const handoff = read('HANDOFF.md')
    expect(handoff).toContain('阅读器里最后七处 worker 往返')
    expect(handoff).toContain('全部标注面板不再吃迟到的整表答案')
  })
})
