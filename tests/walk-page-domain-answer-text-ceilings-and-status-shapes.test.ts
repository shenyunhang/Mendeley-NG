/**
 * The thirty-ninth pass: pdf.js's page count is an external number that four
 * planners used as a loop bound, the text layer was the seventh consumer of
 * the same answer without its character budget, the saved window rectangle
 * bypassed the config write domain, and four `{ error }` IPC answers had no
 * text cap. Plus the local `exists` lane pool, the paged request bound, the
 * two native progress controls, the timing channel table, the yield-point
 * description, the unique-PDF name domain and two last accessibility / named
 * tail shapes.
 *
 * Pure rules are exercised for real; the rest are source guards on the exact
 * wiring the smoke run and the existing behaviour suites already drive.
 */
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

import { MAX_READING_PAGE, normalizeReadingPage, walkPageCount } from '../shared/readingPage'
import { findWalkBatches, findStep } from '../src/lib/findLanes'
import { FIND_PUBLISH_EVERY, shouldPublishFindHits } from '../src/lib/findPublish'
import { countFindPublishes } from '../src/lib/findPublishBeat'
import { createPageWalk, PAGE_BATCH_SIZE } from '../src/lib/pageWalk'
import { FIND_TEXT_CACHE_CHARS } from '../src/lib/pageTextCache'
import { pageTextCharsAllowed } from '../src/lib/pdfTextRuns'
import { keepLocalPdfPathsAsync } from '../shared/librarySync'
import { MAX_WORK_LANES, normalizedLaneLimit } from '../shared/workQueueCeiling'
import { MAX_PAGED_PAGES, collectPaged, normalizedPagedPages } from '../shared/paged'
import { validWindow } from '../shared/pathPolicy'
import { MAX_IPC_ERROR_TEXT, ipcErrorText } from '../shared/errorAnswer'
import { MAX_SEARCH_QUERY } from '../shared/ipcInputCaps'
import { hitPercent, hitProgressCounts } from '../src/lib/hitRowLabels'
import { summariseIpcTimings, type IpcTimingRecord } from '../electron/main/ipc/timing'
import {
  MAX_WRITE_YIELD_POINTS,
  WRITE_PHASE_YIELDS,
  writeYieldPoints,
  yieldsForBatch
} from '../shared/libraryWriteDraft'
import { pdfCandidates, uniquePdfPath } from '../shared/uniquePdfPath'
import { MAX_EXPORT_PATH_LENGTH, MAX_PDF_NAME_TEMPLATE } from '../shared/ipcInputCaps'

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

describe('one page domain for the four planners', () => {
  it('walkPageCount matches the finite rule below the ceiling and refuses junk', () => {
    expect(walkPageCount(0)).toBe(0)
    expect(walkPageCount(3.8)).toBe(3)
    expect(walkPageCount(-3)).toBe(0)
    expect(walkPageCount(17)).toBe(normalizeReadingPage(17))
    expect(walkPageCount(MAX_READING_PAGE)).toBe(MAX_READING_PAGE)
    expect(walkPageCount(MAX_READING_PAGE + 1)).toBe(MAX_READING_PAGE)
    expect(walkPageCount(1e9)).toBe(MAX_READING_PAGE)
    for (const bad of [NaN, Infinity, -Infinity]) expect(walkPageCount(bad)).toBe(0)
  })

  it('findWalkBatches clamps an astronomical page count before building batches', () => {
    expect(findWalkBatches(NaN)).toEqual([])
    expect(findWalkBatches(Infinity)).toEqual([])
    expect(findWalkBatches(0)).toEqual([])
    expect(findWalkBatches(9)).toEqual([[1, 2, 3, 4, 5, 6, 7, 8], [9]])
    expect(findWalkBatches(21, Infinity)).toEqual(findWalkBatches(21))
    expect(findStep()).toBe(FIND_PUBLISH_EVERY)
    const clamped = findWalkBatches(1e9)
    expect(clamped).toHaveLength(Math.ceil(MAX_READING_PAGE / FIND_PUBLISH_EVERY))
    expect(clamped[clamped.length - 1]!.at(-1)).toBe(MAX_READING_PAGE)
  })

  it('the publish beat and its rule read the same clamped last page', () => {
    expect(shouldPublishFindHits(8, 9)).toBe(true)
    expect(shouldPublishFindHits(8, 8)).toBe(false)
    expect(shouldPublishFindHits(8, Infinity)).toBe(false)
    const counted = countFindPublishes(1e9, new Set([1]))
    expect(counted.boundaries).toBe(Math.floor((MAX_READING_PAGE - 1) / FIND_PUBLISH_EVERY))
    expect(counted.changed).toBe(1)
    expect(countFindPublishes(101, new Set([3])).boundaries)
      .toBe(Math.floor(100 / FIND_PUBLISH_EVERY))
  })

  it('createPageWalk clamps its todo bound with the same named ceiling', async () => {
    const src = read('src/lib/pageWalk.ts')
    expect(src).toContain('const end = Number.isFinite(last) ? Math.floor(last) : 0')
    expect(src).toContain('const boundedEnd = Math.min(end, MAX_READING_PAGE)')
    expect(src.indexOf('const boundedEnd')).toBeLessThan(src.indexOf('for (let n = 1; n <= boundedEnd; n++)'))
    // An unclamped 1e9 would sit in this loop until the test times out. With
    // every page already claimed, the bounded walk has no reads to perform.
    const starts: number[] = []
    await createPageWalk<number>({
      isDead: () => false,
      isClaimed: () => true,
      claim: () => undefined,
      release: () => undefined,
      publish: () => undefined
    }).walk(1e9, (n) => {
      starts.push(n)
      return Promise.resolve([n])
    })
    expect(starts).toHaveLength(0)
  })

  it('normal find plans are unchanged by the ceiling', async () => {
    expect(findWalkBatches(PAGE_BATCH_SIZE * 2)).toEqual([
      [1, 2, 3, 4, 5, 6, 7, 8],
      [9, 10, 11, 12, 13, 14, 15, 16]
    ])
    const starts: number[] = []
    await createPageWalk<number>({
      isDead: () => false,
      isClaimed: () => false,
      claim: () => undefined,
      release: () => undefined,
      publish: () => undefined
    }).walk(3, (n) => {
      starts.push(n)
      return Promise.resolve([n])
    })
    expect(starts).toEqual([1, 2, 3])
  })
})

describe('the seventh pdf.js consumer charges the same character budget', () => {
  it('the text layer refuses an over-ceiling answer before creating spans', () => {
    const src = read('src/lib/pdftext.ts')
    expect(src).toContain("import { pageTextCharsAllowed } from './pdfTextRuns'")
    expect(src).toContain('if (!pageTextCharsAllowed(items)) return')
    expect(src.indexOf('if (!pageTextCharsAllowed(items)) return'))
      .toBeLessThan(src.indexOf('const spans: HTMLElement[] = []'))
    expect(src.indexOf('if (!pdfTextRunsAllowed(tc.items?.length)) return'))
      .toBeLessThan(src.indexOf('if (!pageTextCharsAllowed(items)) return'))
  })

  it('the shared budget is the one the two indexers already use', () => {
    expect(pageTextCharsAllowed([{ str: 'a'.repeat(FIND_TEXT_CACHE_CHARS) }])).toBe(true)
    expect(pageTextCharsAllowed([{ str: 'a'.repeat(FIND_TEXT_CACHE_CHARS + 1) }])).toBe(false)
    expect(pageTextCharsAllowed([{}, { str: 'x' }])).toBe(true)
  })
})

describe('the local exists pool and the paged request bound join the lane rules', () => {
  it('a finite-but-absurd lanes value cannot open more than eight exists calls', async () => {
    type Row = { id: string; localPdf?: string | null }
    const previous: Row[] = Array.from({ length: 24 }, (_, i) => ({
      id: `d${i}`,
      localPdf: `/pdfs/d${i}.pdf`
    }))
    const docs: Row[] = previous.map((r) => ({ id: r.id }))
    let active = 0
    let peak = 0
    await keepLocalPdfPathsAsync(previous, docs, async () => {
      active++
      peak = Math.max(peak, active)
      await new Promise((resolve) => setTimeout(resolve, 1))
      active--
      return true
    }, 1e9)
    expect(peak).toBeLessThanOrEqual(MAX_WORK_LANES)
    expect(peak).toBeGreaterThan(1)
    expect(normalizedLaneLimit(1e9)).toBe(MAX_WORK_LANES)
    expect(docs.every((d) => !!d.localPdf)).toBe(true)
  })

  it('normalizedPagedPages refuses junk and clamps finite absurdity', () => {
    expect(normalizedPagedPages(3)).toBe(3)
    expect(normalizedPagedPages(3.9)).toBe(3)
    expect(normalizedPagedPages(0)).toBe(MAX_PAGED_PAGES)
    expect(normalizedPagedPages(NaN)).toBe(MAX_PAGED_PAGES)
    expect(normalizedPagedPages(Infinity)).toBe(MAX_PAGED_PAGES)
    expect(normalizedPagedPages(1e9)).toBe(MAX_PAGED_PAGES)
  })

  it('an infinite request bound plus an opted-out clock still stops at 200 pages', async () => {
    let calls = 0
    const rows = await collectPaged<{ id: string }>(async () => {
      calls++
      return [{ id: `a${calls}` }, { id: `b${calls}` }]
    }, 2, Infinity, undefined, { timeoutMs: Infinity })
    expect(calls).toBe(MAX_PAGED_PAGES)
    expect(rows).toHaveLength(MAX_PAGED_PAGES * 2)
  })
})

describe('the config window domain reaches the restore path', () => {
  it('validWindow is the same rule safeConfigPatch uses on the write side', () => {
    const good = { x: -1200, y: 30, width: 1500, height: 950 }
    expect(validWindow(good)).toBe(true)
    expect(validWindow({ ...good, maximized: false })).toBe(true)
    expect(validWindow({ ...good, maximized: 'yes' })).toBe(false)
    expect(validWindow({ ...good, x: '30' })).toBe(false)
    expect(validWindow({ ...good, width: 0 })).toBe(false)
    expect(validWindow({ ...good, height: 1e9 })).toBe(false)
    expect(validWindow({ ...good, extra: 1 })).toBe(false)
    expect(validWindow(null)).toBe(false)
  })

  it('savedBounds and the maximized flag use that rule and a boolean test', () => {
    const src = read('electron/main/window.ts')
    expect(src).toContain("import { validWindow } from '../../shared/pathPolicy'")
    expect(src).toContain('if (!b || !validWindow(b)) return null')
    expect(src).toContain('if (loadConfig().window?.maximized === true) w.maximize()')
  })
})

describe('the four reference answers get one bounded error and one query cap', () => {
  it('ipcErrorText keeps the Error prefix and caps the answer', () => {
    expect(ipcErrorText(new Error('x'.repeat(1000)))).toHaveLength(MAX_IPC_ERROR_TEXT)
    expect(ipcErrorText(new Error('boom'))).toBe('Error: boom')
    expect(ipcErrorText(undefined)).toBe('undefined')
    expect(MAX_IPC_ERROR_TEXT).toBe(300)
  })

  it('all four catch arms and the search entrance are wired', () => {
    const src = read('electron/main/ipc/refs.ts')
    expect((src.match(/\{ error: ipcErrorText\(e\) \}/g) ?? [])).toHaveLength(4)
    expect(src).not.toContain('{ error: String(e) }')
    expect(src).toContain('isWithinLength(q, MAX_SEARCH_QUERY) ? await searchRefsAsync(q) : []')
    expect(MAX_SEARCH_QUERY).toBe(500)
    expect(src).toContain("import { ipcErrorText } from '../../../shared/errorAnswer'")
    // The safeSend literal is pinned by three older guards; leave it intact.
    expect(src).toContain("safeSend(() => getWin()?.webContents.send('refs:progress', p))")
  })
})

describe('the two index bars answer the same finite numbers', () => {
  it('a non-finite or non-positive counter never prints NaN%', () => {
    for (const bad of [NaN, Infinity, -Infinity, undefined]) {
      expect(hitPercent(5, bad)).toBe(0)
      expect(hitPercent(bad, 10)).toBe(0)
    }
    expect(hitPercent(5, 10)).toBe(50)
    expect(hitPercent(5237, 1)).toBe(523700)
  })

  it('hitProgressCounts clamps the native control without changing the percent', () => {
    expect(hitProgressCounts(5, 10)).toEqual({ value: 5, max: 10 })
    expect(hitProgressCounts(undefined, undefined)).toEqual({ value: 0, max: 1 })
    expect(hitProgressCounts(NaN, Infinity)).toEqual({ value: 0, max: 1 })
    expect(hitProgressCounts(-4, -1)).toEqual({ value: 0, max: 1 })
    expect(hitProgressCounts(3.8, 10.9)).toEqual({ value: 3, max: 10 })
    expect(hitProgressCounts(50, 10)).toEqual({ value: 10, max: 10 })
    const bar = hitProgressCounts(17, 20)
    expect(bar.value).toBeLessThanOrEqual(bar.max)
  })

  it('both panels read the shared bar instead of the raw push', () => {
    for (const file of ['src/components/RefsView.tsx', 'src/components/FullTextView.tsx']) {
      const src = read(file)
      expect(src, file).toContain('hitProgressCounts')
      expect(src, file).toContain('value={bar.value}')
      expect(src, file).toContain('max={bar.max}')
      expect(src, file).toContain('className="refs-progress"')
    }
  })
})

describe('the diagnostic channel table and the yield description are bounded', () => {
  it('summariseIpcTimings uses a null-prototype table and a bounded bucket list', () => {
    const rows: IpcTimingRecord[] = []
    for (let i = 0; i < 200; i++) {
      rows.push({ channel: `c${i}`, syncMs: i, totalMs: i, settled: 'sync' })
    }
    rows.push({ channel: '__proto__', syncMs: 5, totalMs: 5, settled: 'sync' })
    const s = summariseIpcTimings(rows)
    expect(s.calls).toBe(rows.length)
    expect(Object.getPrototypeOf(s.byChannel)).toBeNull()
    expect(Object.keys(s.byChannel).length).toBeLessThanOrEqual(128)
    expect(s.byChannel['c0']).toEqual({ calls: 1, blockedMs: 0, worstBlockMs: 0 })
    const src = read('electron/main/ipc/timing.ts')
    expect(src).toContain('const byChannel: IpcTimingSummary[\'byChannel\'] = Object.create(null)')
    expect(src).not.toContain('Object.values(byChannel)')
    expect(src).toContain('const slowest = slowestIpc(list, 8)')
  })

  it('writeYieldPoints stops describing mutator gaps at the named ceiling', () => {
    expect(writeYieldPoints(17).filter((p) => p.at === 'mutator')).toHaveLength(yieldsForBatch(17))
    const huge = writeYieldPoints(1e9)
    expect(huge.filter((p) => p.at === 'mutator')).toHaveLength(MAX_WRITE_YIELD_POINTS)
    expect(huge.slice(-WRITE_PHASE_YIELDS).map((p) => p.at))
      .toEqual(['before-write', 'after-write'])
    expect(writeYieldPoints(9, Infinity)).toEqual([])
  })
})

describe('the unique-name rule owns its own path domain', () => {
  it('an over-long basename or directory yields no candidates at all', () => {
    expect([...pdfCandidates('/x', 'paper.pdf')]).toHaveLength(49)
    expect([...pdfCandidates('/x', 'p'.repeat(MAX_PDF_NAME_TEMPLATE + 1) + '.pdf')]).toEqual([])
    expect([...pdfCandidates('/'.repeat(MAX_EXPORT_PATH_LENGTH + 1), 'paper.pdf')]).toEqual([])
    expect(uniquePdfPath('/x', 'p'.repeat(MAX_PDF_NAME_TEMPLATE + 1), () => false)).toBeNull()
    expect(uniquePdfPath('/x', 'paper.pdf', () => false)).toBe(path.join('/x', 'paper.pdf'))
  })
})

describe('the focusable status row has a name and the last bare tail is named', () => {
  it('StatusBar gives its tab stop a group name and keeps one live sentence', () => {
    const src = read('src/components/StatusBar.tsx')
    expect(src).toContain("role={detail ? 'group' : undefined}")
    expect(src).toContain('aria-label={detail ? updateText : undefined}')
    expect(src).toContain('tabIndex={detail ? 0 : undefined}')
    expect(src).toContain("aria-describedby={updateSpoken ? 'status-update-detail' : undefined}")
    expect((src.match(/role="status"/g) ?? [])).toHaveLength(1)
  })

  it('TitleBar keeps its console diagnostic and adds a named ignore', () => {
    const src = read('src/components/TitleBar.tsx')
    expect(src).toContain("import { ignoreFailure, FAILURE } from '../../shared/failures'")
    expect(src).toContain('ignoreFailure(FAILURE.settledAnswerTail, e)')
    expect(src).toContain("console.warn('[mendeley-ng] window control:', failureDetail(e))")
  })
})
