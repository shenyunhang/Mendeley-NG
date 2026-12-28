/**
 * The forty-sixth pass: injected rooms that trusted `Number.isFinite`,
 * answer strings that crossed a process boundary with only a type check,
 * and the last two anonymous tails of optional derived answers.
 *
 * Pure rules and injected clocks/queues are exercised for real; the store and
 * the citation-count cache are driven against a temporary userData directory;
 * the rest are source guards on the exact wiring the behaviour suites drive.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

import {
  makeSkipSample,
  MAX_SKIP_SAMPLE_ROWS,
  recordSkipSample
} from '../shared/skipSample'
import { CORPUS_IDLE_MS, createCorpusIdle } from '../shared/corpusIdle'
import { ftDocsPlan } from '../shared/ftDocsPlan'
import { MAX_PDF_LISTING_ENTRIES } from '../shared/readBudget'
import { MAX_WRITE_YIELD_POINTS, writeYieldPoints, yieldsForBatch } from '../shared/libraryWriteDraft'
import { MAX_NOTE_TEXT, MAX_SEARCH_QUERY, MAX_EXTERNAL_URL_LENGTH } from '../shared/ipcInputCaps'
import { MAX_CLOUD_ID_LENGTH } from '../shared/ipcInputCaps'
import { MAX_PAGE_VIEWPORT_POINTS } from '../src/lib/continuousPageFacts'
import { columnFitCandidates, widestMeasuredSize } from '../src/lib/pdfFit'
import { PrefetchCache } from '../src/lib/pdfcache'
import { FAILURE, failureCounts, resetFailureCounts } from '../shared/failures'
import type { Doc } from '../shared/types'

const profile = vi.hoisted(() => ({ dir: '' }))
vi.mock('electron', () => ({
  app: { getPath: () => profile.dir },
  BrowserWindow: { getAllWindows: () => [] }
}))

const ROOT = path.join(__dirname, '..')
const read = (p: string): string =>
  fs.readFileSync(path.join(ROOT, p), 'utf-8').replace(/\r\n/g, '\n')

function around(src: string, anchor: string, after = 900): string {
  const at = src.indexOf(anchor)
  expect(at).toBeGreaterThanOrEqual(0)
  return src.slice(at, at + after)
}
function between(src: string, from: string, to: string): string {
  const a = src.indexOf(from)
  const b = src.indexOf(to, a)
  expect(a).toBeGreaterThanOrEqual(0)
  expect(b).toBeGreaterThan(a)
  return src.slice(a, b)
}

const skipSample = read('shared/skipSample.ts')
const corpusIdle = read('shared/corpusIdle.ts')
const ftDocs = read('shared/ftDocsPlan.ts')
const writeDraft = read('shared/libraryWriteDraft.ts')
const main = read('electron/main/index.ts')
const lookup = read('electron/main/lookup.ts')
const citationCounts = read('electron/main/citationCounts.ts')
const store = read('electron/main/store.ts')
const refsindex = read('electron/main/refsindex.ts')
const pdfFit = read('src/lib/pdfFit.ts')
const findLayer = read('src/lib/pdfFindLayer.ts')
const addById = read('src/components/AddByIdView.tsx')
const continuous = read('src/lib/hooks/useContinuousPages.ts')
const pdfcache = read('src/lib/pdfcache.ts')

describe('the last injected rooms stop trusting a finite number', () => {
  it('a diagnostic sample still has an honest total when its cap is absurd', () => {
    expect(MAX_SKIP_SAMPLE_ROWS).toBe(30)
    const huge = makeSkipSample<string>()
    for (let i = 0; i < 5000; i++) recordSkipSample(huge, 'paper-' + i, 1e9)
    expect(huge.rows).toHaveLength(MAX_SKIP_SAMPLE_ROWS)
    expect(huge.rows[29]).toBe('paper-29')
    expect(huge.total).toBe(5000)
    const broken = makeSkipSample<string>()
    recordSkipSample(broken, 'paper', Number.NaN)
    recordSkipSample(broken, 'paper', 3)
    expect(broken.rows).toHaveLength(2)
    expect(broken.total).toBe(2)
    const small = makeSkipSample<string>()
    for (let i = 0; i < 10; i++) recordSkipSample(small, 'paper-' + i, 3)
    expect(small.rows).toEqual(['paper-0', 'paper-1', 'paper-2'])
    expect(small.total).toBe(10)
  })

  it('the shared rule reads the normaliser rather than comparing the raw cap', () => {
    expect(skipSample).toContain("import { normalizedInjectedRoom } from './workQueueCeiling'")
    const rule = between(skipSample, 'export function recordSkipSample', 'export function resetSkipSample')
    expect(rule).toContain('normalizedInjectedRoom(cap, MAX_SKIP_SAMPLE_ROWS, MAX_SKIP_SAMPLE_ROWS)')
    expect(rule).toContain('if (sample.rows.length < room)')
    expect(rule).not.toContain('sample.rows.length < cap')
  })

  it('an absurd idle duration cannot disable the corpus eviction door', () => {
    let now = 0
    const idle = createCorpusIdle(() => now, 1e9)
    expect(idle.idleMs).toBe(CORPUS_IDLE_MS)
    expect(idle.touch()).toBe(CORPUS_IDLE_MS)
    now = CORPUS_IDLE_MS - 1
    expect(idle.expired(false, false)).toBe(false)
    now = CORPUS_IDLE_MS
    expect(idle.expired(false, false)).toBe(true)
    expect(idle.expired(true, false)).toBe(false)
    idle.retire()
    expect(idle.expired(false, false)).toBe(false)
  })

  it('a short injected idle duration and a broken one keep their old answers', () => {
    expect(createCorpusIdle(() => 0, 100).idleMs).toBe(100)
    expect(createCorpusIdle(() => 0, Number.NaN).idleMs).toBe(CORPUS_IDLE_MS)
    expect(createCorpusIdle(() => 0, -4).idleMs).toBe(CORPUS_IDLE_MS)
    const rule = around(corpusIdle, 'export function createCorpusIdle', 1200)
    expect(rule).toContain('normalizedInjectedRoom(idleMs, CORPUS_IDLE_MS, CORPUS_IDLE_MS)')
    expect(rule).toContain('return budget')
    expect(rule).toContain('idleMs: budget')
  })

  it('the env ceiling cannot make the full-text plan describe a whole library', () => {
    const rows = [
      { id: 'a', localPdf: 'a.pdf' },
      { id: 'b' },
      { id: 'c', localPdf: 'c.pdf' }
    ] as Doc[]
    expect(ftDocsPlan(rows, 1e9).map((d) => d.id)).toEqual(['a', 'c'])
    expect(ftDocsPlan(rows, 2)).toHaveLength(2)
    expect(ftDocsPlan(rows, Number.NaN)).toEqual([])
    expect(ftDocsPlan(rows, 0)).toBe(rows)
    expect(MAX_PDF_LISTING_ENTRIES).toBe(20_000)
    expect(ftDocs).toContain("import { MAX_PDF_LISTING_ENTRIES } from './readBudget'")
    expect(ftDocs).toContain('normalizedInjectedRoom(limit, 0, MAX_PDF_LISTING_ENTRIES, 0)')
    expect(ftDocs).not.toContain('.slice(0, room)')
    expect(ftDocs).toContain('if (limit <= 0) return all')
  })

  it('the yield count agrees with the bounded description for an absurd batch', () => {
    expect(yieldsForBatch(1e9)).toBe(MAX_WRITE_YIELD_POINTS)
    expect(writeYieldPoints(1e9).filter((p) => p.at === 'mutator')).toHaveLength(MAX_WRITE_YIELD_POINTS)
    expect(yieldsForBatch(100)).toBe(12)
    expect(yieldsForBatch(100, Infinity)).toBe(0)
    expect(writeDraft).toContain('return Math.min(MAX_WRITE_YIELD_POINTS, Math.floor((length - 1) / every))')
  })
})

describe('an answer string reaches the same ceiling before it crosses a boundary', () => {
  it('the protocol bounds the raw request before parsing a URL', () => {
    expect(main).toContain("import { MAX_EXTERNAL_URL_LENGTH } from '../../shared/ipcInputCaps'")
    expect(main).toContain("import { MAX_EXPORT_PATH_LENGTH, isWithinLength } from '../../shared/ipcInputCaps'")
    const door = around(main, "protocol.handle('mendeley', async (req) => {", 700)
    expect(door).toContain('if (!isWithinLength(req.url, MAX_EXTERNAL_URL_LENGTH))')
    expect(door).toContain("return new Response('bad path', { status: 400 })")
    expect(door.indexOf('isWithinLength(req.url')).toBeLessThan(door.indexOf('new URL(req.url)'))
    expect(MAX_EXTERNAL_URL_LENGTH).toBe(4096)
  })

  it('the metadata lookup bounds a library title before building two query URLs', () => {
    expect(lookup).toContain("import { MAX_SEARCH_QUERY } from '../../shared/ipcInputCaps'")
    const arm = between(lookup, 'export async function lookup(doc: Doc)', 'const out: Candidate[]')
    expect(arm).toContain('const title = isWithinLength(doc.title, MAX_SEARCH_QUERY) ? doc.title : ')
    expect(arm).toContain('title ? crossrefByTitle(title, doc.year) : Promise.resolve([])')
    expect(arm).toContain('title ? arxivByTitle(title) : Promise.resolve([])')
    expect(arm).toContain('const [byDoi, fromCrossref, fromArxiv] = await Promise.all(')
    expect(arm).not.toContain('crossrefByTitle(doc.title')
    expect(MAX_SEARCH_QUERY).toBe(500)
  })

  it('the citation-count entry bounds its timestamp as tightly as its DOI', () => {
    const arm = between(citationCounts, 'function isEntryFor(', 'function sourceEntries(')
    expect(arm).toContain('isWithinLength(e.fetchedAt, MAX_CLOUD_ID_LENGTH)')
    expect(arm).toContain('typeof e.fetchedAt === ')
    expect(arm).toContain('MAX_CLOUD_ID_LENGTH')
    expect(MAX_CLOUD_ID_LENGTH).toBe(200)
  })

  it('the notes and the start-up snapshot read the write-side rules', () => {
    expect(store).toContain("import { isCloudIdAllowed, isWithinLength, MAX_NOTE_TEXT } from '../../shared/ipcInputCaps'")
    const notes = between(store, 'function notesFromRaw(', 'export function loadNotes()')
    expect(notes).toContain('isWithinLength(value, MAX_NOTE_TEXT)')
    expect(notes).toContain('if (++seen > MAX_LOCAL_NOTES_ROWS)')
    const snapshot = between(store, 'export function annotationStartSnapshot()', '/**\n * One row after an await')
    expect(snapshot).toContain('const docIds = [...index.keys()].filter(isCloudIdAllowed)')
    expect(snapshot).toContain('pushCandidateIds: pushCandidateIds.filter(isCloudIdAllowed)')
  })

  it('the references sample ships one formatted reason rather than a raw id', () => {
    const arm = around(refsindex, 'if (!reason || skipped.length >= MAX_REFS_SKIPPED) continue', 500)
    expect(arm).toContain('skipped.push(ipcErrorText(reason))')
    expect(arm).not.toContain('skipped.push(reason)')
  })
})

describe('the temp directory keeps the read doors honest', () => {
  let dir: string
  let storeApi: typeof import('../electron/main/store')
  let countsApi: typeof import('../electron/main/citationCounts')

  beforeAll(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'answer-domains-'))
    fs.mkdirSync(path.join(dir, 'library'), { recursive: true })
    profile.dir = dir
    storeApi = await import('../electron/main/store')
    countsApi = await import('../electron/main/citationCounts')
  })

  afterAll(() => {
    fs.rmSync(dir, { recursive: true, force: true })
  })

  const writeTable = (name: string, value: unknown): void => {
    fs.writeFileSync(path.join(dir, 'library', name), JSON.stringify(value), 'utf8')
  }

  it('a note larger than the write-side cap is refused on read, not truncated', () => {
    expect(MAX_NOTE_TEXT).toBe(256 * 1024)
    writeTable('notes.json', { d1: 'x'.repeat(MAX_NOTE_TEXT + 1) })
    expect(() => storeApi.loadNotes()).toThrow(/格式不正确/)
    writeTable('notes.json', { d1: 'a short note' })
    expect(storeApi.loadNotes().d1).toBe('a short note')
  })

  it('the start-up pass only claims ids the cloud door would accept', () => {
    writeTable('annotations.json', [
      { id: 'a1', docId: 'd1', pos: [{ page: 1 }] },
      { id: 'a2', docId: '../evil/id' },
      { id: 'a3', docId: '.leading-dot' },
      { id: 'a4', docId: 'd2' }
    ])
    const start = storeApi.annotationStartSnapshot()
    expect(start.docIds).toEqual(['d1', 'd2'])
    expect(start.pushCandidateIds).toEqual(['d1'])
  })

  it('a parseable but oversized timestamp is not a valid citation entry', async () => {
    const entry = (fetchedAt: string) => ({
      crossref: { count: 3, source: 'crossref', doi: '10.1000/abc', fetchedAt }
    })
    writeTable('citationCounts.json', {
      version: 2,
      entries: {
        good: entry('2026-01-01T00:00:00.000Z'),
        bad: entry('2026-01-01T00:00:00.' + '0'.repeat(200) + 'Z')
      }
    })
    const loaded = await countsApi.loadCitationCounts()
    expect(loaded.good?.crossref?.count).toBe(3)
    expect(loaded.bad).toBeUndefined()
  })
})

describe('the last viewport and text-layer answers stay within their siblings domains', () => {
  it('the fitted zoom refuses a viewport the page box refuses', () => {
    expect(MAX_PAGE_VIEWPORT_POINTS).toBe(20_000)
    expect(widestMeasuredSize({ 1: { w: 1e9, h: 792 } })).toBeNull()
    expect(widestMeasuredSize({ 1: { w: 612, h: 792 }, 2: { w: 720, h: 540 } }))
      .toEqual({ w: 720, h: 540 })
    expect(columnFitCandidates({
      1: { w: 612, h: 792 },
      2: { w: 720, h: 540 },
      3: { w: 1e9, h: 792 },
      4: { w: 500, h: 1e9 }
    })).toEqual([{ w: 720, h: 540 }, { w: 612, h: 792 }])
    expect(pdfFit).toContain("import { MAX_PAGE_VIEWPORT_POINTS } from './continuousPageFacts'")
    expect((pdfFit.match(/s\.w > MAX_PAGE_VIEWPORT_POINTS \|\| s\.h > MAX_PAGE_VIEWPORT_POINTS/g) ?? []))
      .toHaveLength(2)
  })

  it('the painted text layer has a local character ceiling and no new import', () => {
    expect(findLayer).toContain('const MAX_LAYER_CHARS = 2_000_000')
    expect(findLayer).toContain('i < text.length && hay.length < MAX_LAYER_CHARS')
    expect(findLayer).toContain('if (hay.length >= MAX_LAYER_CHARS) break')
    expect(between(findLayer, "import type { Rect } from './pdfgeom'", 'export function findLayerRects'))
      .not.toContain('import {')
  })
})

describe('the last polite row and the two anonymous tails', () => {
  it('the remaining-count stat no longer speaks on every resolve', () => {
    const stat = around(addById, "title={t('还剩 {n} 条没查'", 200)
    expect(stat).toContain('aria-live="off"')
    expect(stat).toContain('role="status"')
    expect((addById.match(/className="pane-head-stat"/g) ?? [])).toHaveLength(3)
  })

  it('the hole-repair pass names its optional failure', () => {
    const tail = around(continuous, '// The first pass names this best-effort failure', 400)
    expect(tail).toContain('ignoreFailure(FAILURE.pageMeasurementOptional, e)')
    expect(tail).toContain("'[mendeley-ng] continuous size holes:'")
    expect(tail.indexOf('ignoreFailure(FAILURE.pageMeasurementOptional, e)'))
      .toBeLessThan(tail.indexOf("'[mendeley-ng] continuous size holes:'"))
  })

  it('joining an in-flight warm names the failure it swallows', async () => {
    resetFailureCounts()
    const cache = new PrefetchCache<string>()
    let fail!: (e: unknown) => void
    const first = cache.warm('k', () => new Promise<string>((_resolve, reject) => { fail = reject }))
    const joined = cache.warm('k', () => Promise.resolve('never used'))
    fail(new Error('render failed'))
    await expect(first).rejects.toThrow('render failed')
    await expect(joined).resolves.toBeUndefined()
    expect(failureCounts()[FAILURE.settledAnswerTail]?.ignored).toBe(1)
    expect(pdfcache).toContain('if (running) return running.then(() => undefined).catch((e: unknown) => ignoreFailure(FAILURE.settledAnswerTail, e))')
  })
})
