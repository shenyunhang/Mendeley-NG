/**
 * The fortieth pass: pdf.js's `/Pages /Count` and its viewport are external
 * numbers that reached the renderer's planners and inline page styles without
 * the named value domain the main-process indexers and `pdfFit` already use.
 * The same "finite but astronomical" shape reached four answer caches whose
 * capacity is an allocation bound. Plus one last `.finally` derived tail and
 * one last unnamed focusable status row.
 *
 * Pure rules are exercised for real; the rest are source guards on the exact
 * wiring that the existing behaviour suites and the smoke run already drive.
 */
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

import { MAX_READING_PAGE, walkPageCount } from '../shared/readingPage'
import { batchStep, consecutiveBatches, pageGroupBatches } from '../src/lib/batchLanes'
import { REF_LIST_BACK, refListBatches, refListPages } from '../src/lib/refListLanes'
import { emptyPageTops, extendPageTops } from '../src/lib/continuousGeometry'
import { MAX_PAGE_VIEWPORT_POINTS, continuousPageBox, measuredSizeAllowed } from '../src/lib/continuousPageFacts'
import {
  MAX_ANSWER_CACHE_LIMIT,
  normalizedAnswerCacheLimit,
  normalizedQueueLimit,
  DEFAULT_WORK_QUEUE_LIMIT
} from '../shared/workQueueCeiling'
import { createLookupFlights, LOOKUP_ANSWER_CACHE_LIMIT } from '../shared/lookupFlights'
import { createLookupCountsAnswers, LOOKUP_COUNTS_ANSWER_LIMIT } from '../shared/lookupCountsAnswer'
import { createCountLabelCache, COUNT_LABEL_CACHE_LIMIT } from '../src/lib/countLabelCache'
import { createTimingRing } from '../shared/timingRing'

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

/** A short slice around a wiring point, so a later rewrite of the same file
 *  cannot keep a guard alive by repeating the literal far away. */
function around(src: string, anchor: string, before = 0, after = 600): string {
  const at = src.indexOf(anchor)
  expect(at).toBeGreaterThanOrEqual(0)
  return src.slice(Math.max(0, at - before), at + after)
}

describe('the renderer plans against the same page domain as the indexers', () => {
  it('walkPageCount clamps finite, astronomical and non-finite answers', () => {
    expect(walkPageCount(33)).toBe(33)
    expect(walkPageCount(3.8)).toBe(3)
    expect(walkPageCount(-3)).toBe(0)
    expect(walkPageCount(Number.NaN)).toBe(0)
    expect(walkPageCount(Number.POSITIVE_INFINITY)).toBe(0)
    expect(walkPageCount(1e9)).toBe(MAX_READING_PAGE)
    expect(MAX_READING_PAGE).toBe(100_000)
  })

  it('consecutiveBatches keeps its old answer for ordinary counts', () => {
    expect(batchStep(16)).toBe(16)
    expect(batchStep(0)).toBe(1)
    expect(consecutiveBatches(0, 16)).toEqual([])
    expect(consecutiveBatches(Number.NaN, 16)).toEqual([])
    expect(consecutiveBatches(33, 16)).toEqual([
      Array.from({ length: 16 }, (_, i) => i + 1),
      Array.from({ length: 16 }, (_, i) => i + 17),
      [33]
    ])
    expect(pageGroupBatches([1, 2, 3], 2)).toEqual([[1, 2], [3]])
  })

  it('a finite but astronomical page count cannot allocate an unbounded plan', () => {
    const batches = consecutiveBatches(1e9, 16)
    expect(batches).toHaveLength(MAX_READING_PAGE / 16)
    expect(batches[0]![0]).toBe(1)
    expect(batches.at(-1)![15]).toBe(MAX_READING_PAGE)
    expect(batches.flat()).toHaveLength(MAX_READING_PAGE)
  })

  it('refListPages keeps its old walk order and bounds the injected width', () => {
    expect(refListPages(100)).toHaveLength(60)
    expect(refListPages(100)[0]).toBe(100)
    expect(refListPages(100)[59]).toBe(41)
    expect(refListPages(480, 4)).toEqual([480, 479, 478, 477])
    expect(refListPages(10, 0)).toEqual([10])
    expect(refListPages(Number.NaN)).toEqual([])
    expect(refListBatches(100).flat()).toEqual(refListPages(100))
    expect(REF_LIST_BACK).toBe(60)
  })

  it('a finite but astronomical page count cannot emit unbounded getPage numbers', () => {
    const pages = refListPages(1e9, 1e9)
    expect(pages).toHaveLength(MAX_READING_PAGE)
    expect(pages[0]).toBe(MAX_READING_PAGE)
    expect(pages.at(-1)).toBe(1)
    expect(pages.every((n) => Number.isInteger(n) && n >= 1 && n <= MAX_READING_PAGE)).toBe(true)
  })

  it('extendPageTops stops at the same page ceiling', () => {
    const tops = emptyPageTops()
    const sizes: Record<number, { h: number }> = {}
    for (let n = 1; n <= 40; n++) sizes[n] = { h: 100 }
    extendPageTops(tops, sizes, 1e9)
    expect(tops.measured).toBe(40)
    expect(tops.points).toHaveLength(41)
    expect(tops.points[40]).toBe(4000)
  })

  it('the wiring points all read the named page rule', () => {
    expect(around(read('src/components/PdfViewer.tsx'), 'numPages: walkPageCount(p.numPages)', 420))
      .toContain('setLoaded({ identity: readerIdentity, pdf: p, numPages: walkPageCount(p.numPages) })')
    expect(read('src/components/PdfViewer.tsx')).toContain(
      "import { walkPageCount } from '../../shared/readingPage'"
    )
    const hook = read('src/lib/hooks/useContinuousPages.ts')
    expect(around(hook, 'const last = walkPageCount(numPages)')).toContain('const missing: number[] = []')
    expect(hook).toContain('consecutiveBatches(numPages, SIZE_MEASURE_BATCH)')
    const geometry = read('src/lib/continuousGeometry.ts')
    expect(around(geometry, 'const last = walkPageCount(numPages)')).toContain('while (tops.measured < last)')
    expect(read('src/lib/batchLanes.ts')).toContain('const end = walkPageCount(last)')
    expect(read('src/lib/refListLanes.ts')).toContain('const last = walkPageCount(numPages)')
    expect(read('src/lib/refListLanes.ts')).toContain('const span = walkPageCount(back) || 1')
  })
})

describe('an unusable measured viewport never reaches inline CSS', () => {
  it('measuredSizeAllowed accepts the height-only shape and printable viewports', () => {
    expect(measuredSizeAllowed({ h: 792 })).toBe(true)
    expect(measuredSizeAllowed({ w: 612, h: 792 })).toBe(true)
    expect(measuredSizeAllowed({ w: 300.5, h: 400.25 })).toBe(true)
    expect(measuredSizeAllowed(undefined)).toBe(false)
    expect(measuredSizeAllowed(null)).toBe(false)
    for (const h of [Number.NaN, Number.POSITIVE_INFINITY, -5, 0, MAX_PAGE_VIEWPORT_POINTS + 1]) {
      expect(measuredSizeAllowed({ w: 612, h })).toBe(false)
    }
    for (const w of [Number.NaN, Number.POSITIVE_INFINITY, -1, 0, MAX_PAGE_VIEWPORT_POINTS + 1]) {
      expect(measuredSizeAllowed({ w, h: 792 })).toBe(false)
    }
  })

  it('continuousPageBox keeps the old geometry expression value for value', () => {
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

  it('a bad viewport leaves both wrappers without inline dimensions', () => {
    for (const s of [
      { w: 612, h: Number.NaN },
      { w: Number.NaN, h: 792 },
      { w: 612, h: -100 },
      { w: 612, h: 1e9 },
      { w: 1e9, h: 792 }
    ]) {
      expect(continuousPageBox(s, 1.3, 12)).toEqual({
        h: 0,
        w: 0,
        height: undefined,
        width: undefined
      })
    }
  })
})

describe('an injected cache capacity is an allocation bound', () => {
  it('normalizedAnswerCacheLimit keeps the old fallbacks and clamps the ceiling', () => {
    expect(MAX_ANSWER_CACHE_LIMIT).toBe(4096)
    expect(normalizedAnswerCacheLimit(undefined, 0)).toBe(0)
    expect(normalizedAnswerCacheLimit(Number.NaN, 1, 1)).toBe(1)
    expect(normalizedAnswerCacheLimit(0, 0)).toBe(0)
    expect(normalizedAnswerCacheLimit(0, 1, 1)).toBe(1)
    expect(normalizedAnswerCacheLimit(-4, 0)).toBe(0)
    expect(normalizedAnswerCacheLimit(2.7, 1, 1)).toBe(2)
    expect(normalizedAnswerCacheLimit(32, 0)).toBe(32)
    expect(normalizedAnswerCacheLimit(1e9, 0)).toBe(MAX_ANSWER_CACHE_LIMIT)
    expect(normalizedAnswerCacheLimit(MAX_ANSWER_CACHE_LIMIT, 0)).toBe(MAX_ANSWER_CACHE_LIMIT)
    expect(normalizedQueueLimit(1e9)).toBeLessThanOrEqual(DEFAULT_WORK_QUEUE_LIMIT * 4)
  })

  it('the four capacities are below the shared ceiling', () => {
    for (const cap of [
      LOOKUP_ANSWER_CACHE_LIMIT,
      LOOKUP_COUNTS_ANSWER_LIMIT,
      COUNT_LABEL_CACHE_LIMIT,
      4000
    ]) {
      expect(cap).toBeGreaterThan(0)
      expect(cap).toBeLessThanOrEqual(MAX_ANSWER_CACHE_LIMIT)
    }
  })

  it('the lookup answer LRU stays bounded with an absurd injected cacheLimit', async () => {
    const flights = createLookupFlights<string>(2, 1e9)
    for (let i = 0; i < MAX_ANSWER_CACHE_LIMIT + 20; i++) {
      await flights.answer(`doc-${i}`, () => Promise.resolve(`answer-${i}`))
    }
    expect(flights.size()).toBe(MAX_ANSWER_CACHE_LIMIT)
    expect(flights.cached('doc-0')).toBeUndefined()
    expect(flights.cached(`doc-${MAX_ANSWER_CACHE_LIMIT + 19}`)).toBe(`answer-${MAX_ANSWER_CACHE_LIMIT + 19}`)
  })

  it('the citation-count LRU stays bounded with an absurd injected limit', () => {
    const cache = createLookupCountsAnswers<number>(1e9)
    for (let i = 0; i < MAX_ANSWER_CACHE_LIMIT + 20; i++) cache.remember(`key-${i}`, i)
    expect(cache.size()).toBe(MAX_ANSWER_CACHE_LIMIT)
    expect(cache.for('key-0')).toBeNull()
    expect(cache.for(`key-${MAX_ANSWER_CACHE_LIMIT + 19}`)).toBe(MAX_ANSWER_CACHE_LIMIT + 19)
  })

  it('the count-label table stays bounded with an absurd injected limit', () => {
    const line = createCountLabelCache((_key, vars) => String(vars?.n ?? ''), '{n} 条', 1e9)
    for (let i = 0; i < MAX_ANSWER_CACHE_LIMIT + 20; i++) expect(line(i)).toBe(String(i))
    expect(line.size()).toBe(MAX_ANSWER_CACHE_LIMIT)
    expect(line(MAX_ANSWER_CACHE_LIMIT + 19)).toBe(String(MAX_ANSWER_CACHE_LIMIT + 19))
  })

  it('the timing ring allocates a bounded number of slots and still clears', () => {
    const ring = createTimingRing<number>(1e9)
    expect(ring.capacity).toBe(MAX_ANSWER_CACHE_LIMIT)
    for (let i = 0; i < MAX_ANSWER_CACHE_LIMIT + 20; i++) ring.push(i)
    expect(ring.size).toBe(MAX_ANSWER_CACHE_LIMIT)
    expect(ring.toArray()).toHaveLength(MAX_ANSWER_CACHE_LIMIT)
    expect(ring.toArray()[0]).toBe(20)
    ring.clear()
    expect(ring.size).toBe(0)
    expect(ring.toArray()).toEqual([])
  })

  it('the four cache rules all read the shared normaliser', () => {
    for (const file of [
      'shared/lookupFlights.ts',
      'shared/lookupCountsAnswer.ts',
      'shared/timingRing.ts',
      'src/lib/countLabelCache.ts'
    ]) {
      expect(read(file)).toContain('normalizedAnswerCacheLimit(')
    }
    expect(read('shared/workQueueCeiling.ts')).toContain('export const MAX_ANSWER_CACHE_LIMIT = 4096')
  })
})

describe('the last derived tail and the last unnamed status row', () => {
  it('the full-text stop chain owns the promise finally derives', () => {
    const hook = read('src/lib/hooks/useFullText.ts')
    const arm = hook.slice(
      hook.indexOf('const cancel = useCallback('),
      hook.indexOf('/** The index goes,')
    )
    expect(arm).toContain('.finally(() => {')
    expect(arm).toContain('cancelClaim.current.release()')
    expect(arm.lastIndexOf('.catch((e: unknown) => ignoreFailure(FAILURE.settledAnswerTail, e))'))
      .toBeGreaterThan(arm.indexOf('.finally(() => {'))
  })

  it('the sync status row names its tab stop the way the update row does', () => {
    const bar = read('src/components/StatusBar.tsx')
    const row = around(bar, "aria-describedby={syncDetail ? 'status-sync-detail' : undefined}", 500, 220)
    expect(row).toContain("role={syncDetail ? 'group' : undefined}")
    expect(row).toContain('aria-label={syncDetail ? syncText : undefined}')
    expect(row).toContain('className="status-line sync"')
    expect(bar).toContain("role={detail ? 'group' : undefined}")
  })
})
