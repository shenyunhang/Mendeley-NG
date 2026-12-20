/**
 * The three surfaces this pass closed.
 *
 * - `findRefList` was the reader's last serial page walk: sixty pages backwards,
 *   two pdf.js worker round trips each, plus a `setTimeout(0)` per page, and it
 *   gates every `[n]` marker because `usePdfRefs` keeps `lastPage` at zero
 *   until the list answers. `refListLanes.ts` reads a small batch on lanes but
 *   replays the decision in backwards order through one incremental decider.
 * - A pdf.js page read had no ceiling. `createLazyPages` keeps a page in its
 *   busy set until it settles and `createPageWalk` holds the whole claimed
 *   batch in `finally`, so one stalled text layer or destination removed its
 *   links and markers for the session with no retry. `pdfPageCeiling.ts` turns
 *   that into the same empty answer a refused read gives.
 * - The column picker and filter card share `.col-row label`: the row was 44px
 *   on touch from the first pass, but the native checkbox was still ~16px.
 *
 * The lane order, the incremental decision, the ceiling and the batch rule are
 * pure. The rest are source-level guards for wiring, CSS, the tsconfig
 * whitelist and the handoff conventions.
 */
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

import type { TimeoutClock } from '../shared/clocks'
import { boundedPdfPageRead, readBoundedPageBatch } from '../src/lib/pdfPageCeiling'
import {
  createRefListDecider,
  readRefListBatch,
  refListBatches,
  refListPages,
  REF_LIST_BACK,
  REF_LIST_LANES
} from '../src/lib/refListLanes'
import { isRefHead, parseRefEntries } from '../src/lib/refly'
import { PDF_PAGE_READ_TIMEOUT_MS } from '../src/lib/timing'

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

/** A clock whose deadlines only fire when the test says so. */
function manualClock() {
  const tasks = new Map<number, () => void>()
  let id = 0
  let cleared = 0
  const clock: TimeoutClock = {
    set: (fn) => {
      const key = ++id
      tasks.set(key, fn)
      return key
    },
    clear: (h) => {
      tasks.delete(h as number)
      cleared += 1
    },
    now: () => 0
  }
  return {
    clock,
    tick: () => {
      for (const [key, fn] of [...tasks]) {
        tasks.delete(key)
        fn()
      }
    },
    pending: () => tasks.size,
    clears: () => cleared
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

/** The one-page-at-a-time decision as it stood before this pass. */
function oldDecision(rowsByPage: Map<number, string[]>, numPages: number, back = 60) {
  const later: string[] = []
  const first = Math.max(1, numPages - back + 1)
  for (let n = numPages; n >= first; n--) {
    const rows = rowsByPage.get(n) ?? []
    const at = rows.findIndex(isRefHead)
    if (at >= 0) {
      const entries = parseRefEntries([...rows.slice(at + 1), ...later])
      if (entries.size >= 3) return { entries, page: n }
    }
    later.unshift(...rows)
  }
  return null
}

async function newDecision(rowsByPage: Map<number, string[]>, numPages: number) {
  const decider = createRefListDecider()
  const c = manualClock()
  for (const pages of refListBatches(numPages)) {
    const rows = await readRefListBatch(
      pages,
      (n) => Promise.resolve(rowsByPage.get(n) ?? []),
      PDF_PAGE_READ_TIMEOUT_MS,
      c.clock
    )
    for (let i = 0; i < pages.length; i++) {
      const hit = decider.push(pages[i]!, rows[i]!)
      if (hit) return hit
    }
  }
  return null
}

const entry = (n: number, year: number) => `[${n}] Author ${n} ${year} Some venue`
const list = (from: number) => [1, 2, 3].map((k) => entry(from + k - 1, 2010 + k))

describe('the backwards reference walk, in lanes', () => {
  it('keeps the old page order and its sixty-page bound', () => {
    for (const numPages of [0, -3, 1, 3, 59, 60, 61, 100, 480]) {
      const back = REF_LIST_BACK
      const expected: number[] = []
      const first = Math.max(1, numPages - back + 1)
      for (let n = numPages; n >= first; n--) expected.push(n)
      expect(refListPages(numPages)).toEqual(expected)
    }
    expect(refListPages(100)).toHaveLength(60)
    expect(refListPages(100)[0]).toBe(100)
    expect(refListPages(100)[59]).toBe(41)
    expect(refListPages(480, 4)).toEqual([480, 479, 478, 477])
    expect(refListPages(10, 0)).toEqual([10])
    expect(refListPages(Number.NaN)).toEqual([])
  })

  it('groups the walk order into consecutive lane-sized batches', () => {
    expect(REF_LIST_LANES).toBe(4)
    const batches = refListBatches(100)
    expect(batches).toHaveLength(15)
    expect(batches[0]).toEqual([100, 99, 98, 97])
    expect(batches[14]).toEqual([44, 43, 42, 41])
    expect(batches.flat()).toEqual(refListPages(100))
    expect(refListBatches(3)).toEqual([[3, 2, 1]])
    expect(refListBatches(0)).toEqual([])
    expect(refListBatches(100, 2)[0]).toEqual([100, 99])
  })

  it('the decider matches the old walk across headings, tails and short runs', () => {
    const fixtures: { numPages: number; rows: Map<number, string[]> }[] = [
      { numPages: 12, rows: new Map() },
      { numPages: 12, rows: new Map([[12, ['appendix', ...list(1)]]]) },
      { numPages: 12, rows: new Map([[12, ['References', ...list(1)]]]) },
      // The heading is on one page and the entries continue on the last one.
      {
        numPages: 12,
        rows: new Map([
          [11, ['References', ...list(1).slice(0, 2)]],
          [12, [...list(3), 'appendix']]
        ])
      },
      // A heading whose run is too short is not trusted; its lines still join
      // the tail, and the earlier heading wins.
      {
        numPages: 14,
        rows: new Map([
          [14, ['Bibliography', '[7] Author 7 2017 Some venue']],
          [13, ['References', ...list(1)]],
          [12, ['a numbered appendix', '1. do this', '2. do that']]
        ])
      },
      // Two headings: the one nearer the end is the paper's list.
      {
        numPages: 20,
        rows: new Map([
          [19, ['References', ...list(1)]],
          [17, ['References', ...list(4)]]
        ])
      }
    ]
    return Promise.all(
      fixtures.map(async (f) => {
        const before = oldDecision(f.rows, f.numPages)
        const after = await newDecision(f.rows, f.numPages)
        expect(after?.page ?? null).toBe(before?.page ?? null)
        expect(after ? [...after.entries] : []).toEqual(before ? [...before.entries] : [])
      })
    )
  })

  it('the heading wins with the entries printed on the pages after it', () => {
    const decider = createRefListDecider()
    // `later` is the tail of the paper: pages already walked on the way back.
    expect(decider.push(12, ['appendix', entry(2, 2021), entry(3, 2022)])).toBeNull()
    const hit = decider.push(11, ['References', entry(1, 2020)])
    expect(hit).not.toBeNull()
    expect(hit!.page).toBe(11)
    expect([...hit!.entries.keys()]).toEqual([1, 2, 3])
  })
})

describe('one ceiling on a pdf.js page read', () => {
  it('a read that settles before the ceiling hands back its value and clears the timer', async () => {
    const c = manualClock()
    const got = await boundedPdfPageRead(() => Promise.resolve(['a', 'b']), 500, c.clock)
    expect(got).toEqual(['a', 'b'])
    expect(c.pending()).toBe(0)
    expect(c.clears()).toBe(1)
  })

  it('a stalled read rejects with a neutral error once the clock fires', async () => {
    const c = manualClock()
    const d = deferred<string[]>()
    let error: unknown = null
    const answer = boundedPdfPageRead(() => d.promise, 500, c.clock).catch((e) => {
      error = e
      return null
    })
    expect(c.pending()).toBe(1)
    c.tick()
    expect(await answer).toBeNull()
    expect(error).toBeInstanceOf(Error)
    expect((error as Error).message).toContain('500 ms')
    // A local worker stall is not a network problem.
    expect((error as Error).message).not.toContain('timeout')
    expect(c.clears()).toBe(1)
    // The late answer still has a handler attached by Promise.race.
    d.resolve(['late'])
  })

  it('a batch keeps other lanes, order and a fresh empty value for the stalled page', async () => {
    const c = manualClock()
    const stalled = deferred<string[]>()
    const order: number[] = []
    const answer = readBoundedPageBatch(
      [8, 7, 6, 5],
      (n) => {
        order.push(n)
        if (n === 7) return stalled.promise
        return Promise.resolve([`page ${n}`])
      },
      () => [] as string[],
      500,
      c.clock
    )
    expect(order).toEqual([8, 7, 6, 5])
    expect(c.pending()).toBe(4)
    c.tick()
    const rows = await answer
    expect(rows).toEqual([['page 8'], [], ['page 6'], ['page 5']])
    expect(rows[1]).not.toBe(rows[3])
    expect(c.pending()).toBe(0)
    stalled.resolve(['too late'])
  })

  it('one lane batch has four reads in flight and still answers in walk order', async () => {
    const c = manualClock()
    const pending = [8, 7, 6, 5].map(() => deferred<string[]>())
    const started: number[] = []
    const answer = readRefListBatch(
      [8, 7, 6, 5],
      (n) => {
        started.push(n)
        return pending[[8, 7, 6, 5].indexOf(n)]!.promise
      },
      500,
      c.clock
    )
    // The old walk would have asked for page 7 only after page 8 settled.
    expect(started).toEqual([8, 7, 6, 5])
    pending[3]!.resolve(['page 5'])
    pending[2]!.resolve(['page 6'])
    pending[1]!.resolve(['page 7'])
    pending[0]!.resolve(['page 8'])
    expect(await answer).toEqual([['page 8'], ['page 7'], ['page 6'], ['page 5']])
    expect(c.pending()).toBe(0)
  })

  it('a refused read is the same empty answer, not a rejected batch', async () => {
    const c = manualClock()
    const rows = await readRefListBatch(
      [4, 3],
      (n) => (n === 3 ? Promise.reject(new Error('bad page')) : Promise.resolve(['References'])),
      500,
      c.clock
    )
    expect(rows).toEqual([['References'], []])
    expect(c.pending()).toBe(0)
  })

  it('the named ceiling is the one both reader walkers use', () => {
    expect(PDF_PAGE_READ_TIMEOUT_MS).toBe(15000)
  })
})

describe('wiring and interface guards', () => {
  it('the reference walk reads batches but decides in backwards order', () => {
    const src = read('src/lib/pdfrefs.ts')
    expect(src).toContain('await raceWithTimeout(')
    expect(src).toContain('consumeOrderedBatches(')
    expect(src).toContain('REF_LIST_WALK_TIMEOUT_MS')
    expect(src).toContain('refListBatches(numPages),')
    expect(src).toContain('const decider = createRefListDecider()')
    expect(src).toContain('(pages) => readRefListBatch(pages, async (n) => {')
    expect(src).toContain('decider.push(pages[i]!, rows[i] ?? [])')
    expect(src).not.toContain('const BACK = 60')
    expect(read('src/lib/hooks/usePdfRefs.ts')).toContain('findRefList(pdf, numPages, () => !dead)')
  })

  it('both per-page walkers go through the bounded read', () => {
    expect(read('src/lib/pdfrefs.ts')).toContain(
      'boundedPdfPageRead(() => readMarksOnPage(pdf, n))'
    )
    const links = read('src/lib/pdflinks.ts')
    expect(links).toContain('boundedPdfPageRead(() => readLinksOf(pdf, n))')
    expect(links).toContain('out.push({ ...box, page })')
  })

  it('the twentieth coarse pass gives the shared checkbox 24px', () => {
    const css = read('src/styles/first-run.css')
    const block = css.slice(css.indexOf('/* Twentieth pass:'))
    expect(block).toContain('.col-row label input[type="checkbox"] {')
    expect(block).toContain('width: 24px;')
    expect(block).toContain('height: 24px;')
    expect(css.indexOf('/* Twentieth pass:')).toBeGreaterThan(css.indexOf('/* Nineteenth pass:'))
  })

  it('the new pure modules, ceiling and conventions are in the project', () => {
    const tsconfig = read('tsconfig.node.json')
    expect(tsconfig).toContain('"src/lib/pdfPageCeiling.ts"')
    expect(tsconfig).toContain('"src/lib/refListLanes.ts"')
    expect(read('src/lib/timing.ts')).toContain('export const PDF_PAGE_READ_TIMEOUT_MS = 15000')
    expect(read('src/lib/timing.ts')).toContain('export const REF_LIST_WALK_TIMEOUT_MS = 60000')
    const handoff = read('HANDOFF.md')
    expect(handoff).toContain('最后一条串行页遍历')
    expect(handoff).toContain('第二十批 coarse 触控')
  })
})
