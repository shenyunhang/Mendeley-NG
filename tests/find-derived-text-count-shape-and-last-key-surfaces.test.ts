import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { MAX_TITLE_COMPARE, acceptable, ratio } from '../shared/text'
import { MAX_CITATION_COUNT, isCitationCount } from '../shared/citationCountsRow'
import { isCitationLookupDoi } from '../electron/main/citationCountSources'
import { resetKeyAction, resetKeyEventAction } from '../src/lib/resetPress'
import { copyReceiptAfter } from '../src/lib/copyReceipt'
import { makeTranslator } from '../src/lib/i18n'
import { MAX_FIND_HITS } from '../src/lib/findHitCap'
import { startUpdateSchedule } from '../electron/main/updateSchedule'
import { FAILURE, failureCounts, resetFailureCounts } from '../shared/failures'

/**
 * Fifteenth pass: derived text on a cached find page, the count/DOI shapes at
 * both ends of the citation-count table, the last named tails and key edges,
 * and the state edges that only differ from their siblings by a token.
 */

const ROOT = path.join(__dirname, '..')
const read = (p: string): string =>
  fs.readFileSync(path.join(ROOT, p), 'utf-8').replace(/\r\n/g, '\n')
const en = makeTranslator('en')

const m = vi.hoisted(() => ({ dataDir: vi.fn() }))
vi.mock('../electron/main/store', () => ({ dataDir: m.dataDir }))

let dir = ''
let counts!: typeof import('../electron/main/citationCounts')

beforeEach(async () => {
  resetFailureCounts()
  vi.resetModules()
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mendeley-ng-count-shapes-'))
  m.dataDir.mockReturnValue(dir)
  counts = await import('../electron/main/citationCounts')
})

afterEach(() => {
  vi.useRealTimers()
  fs.rmSync(dir, { recursive: true, force: true })
})

describe('a cached find page keeps its derived text', () => {
  it('the derived pair is keyed by the run array and bounded by the hit cap', () => {
    const find = read('src/lib/pdffind.ts')
    expect(find).toContain('new WeakMap<TextRun[], PageFindText>()')
    expect(find).toContain('derivedText.get(items)')
    expect(find).toContain('derivedText.set(items, built)')
    expect(find).toContain('const { map, low } = pageFindText(items)')
    expect(find).toContain('if (!needle) return []')
    expect(find).toContain('if (out.length >= MAX_FIND_HITS) break')
    expect(find).toContain("import { MAX_FIND_HITS } from './findHitCap'")
    // The old body rebuilt hay, map and low inside findInPage itself.
    expect(find.slice(find.indexOf('export async function findInPage')))
      .not.toContain('const map: { run: number; at: number }[] = []')
    expect(MAX_FIND_HITS).toBeGreaterThan(0)
  })

  it('the bounded LRU is still the only owner of the page window', () => {
    expect(read('src/lib/pdffind.ts')).toContain('cache: PageTextStore<TextRun[]>')
    const hook = read('src/lib/hooks/usePdfFind.ts')
    expect(hook).toContain('const cache = textCache.current')
    expect(hook).toContain('(n) => findInPage(pdf, cache, n, needle)')
    expect(hook).not.toContain('findInPage(pdf, textCache.current,')
  })
})

describe('one count shape for the network side and the disk side', () => {
  it('accepts whole counts and refuses broken numbers', () => {
    expect(isCitationCount(0)).toBe(true)
    expect(isCitationCount(1)).toBe(true)
    expect(isCitationCount(80624)).toBe(true)
    expect(isCitationCount(MAX_CITATION_COUNT)).toBe(true)
    for (const bad of [-1, 0.5, Number.NaN, Infinity, -Infinity, MAX_CITATION_COUNT + 1, '7', null]) {
      expect(isCitationCount(bad), String(bad)).toBe(false)
    }
  })

  it('both doors read the same rule', () => {
    expect(read('electron/main/citationCounts.ts')).toContain('isCitationCount(e.count)')
    expect(read('electron/main/citationCountSources.ts')).toContain('isCitationCount(x)')
    expect(read('shared/citationCountsRow.ts')).toContain('export function isCitationCount(')
  })

  it('a DOI is a bare path-shaped identifier and cannot carry an encoded query', () => {
    expect(isCitationLookupDoi('10.1038/nature14539')).toBe(true)
    expect(isCitationLookupDoi('10.1109/CVPR.2016.90')).toBe(true)
    expect(isCitationLookupDoi('10.1038/nature14539?x=1')).toBe(false)
    expect(isCitationLookupDoi('10.1038/nature%3Fx%3D1')).toBe(false)
    expect(isCitationLookupDoi('10.1038/nature%23frag')).toBe(false)
    expect(isCitationLookupDoi('10.1038/nature\u0001control')).toBe(false)
    const src = read('electron/main/citationCountSources.ts')
    expect(src).toContain('CITATION_DOI_SHAPE')
    expect(src).toContain('CITATION_DOI_SHAPE.test(value)')
  })
})

describe('the local count table is bounded before it is parsed or merged', () => {
  const entry = (count: number) => ({
    count,
    source: 'crossref' as const,
    doi: '10.1038/nature14539',
    fetchedAt: '2026-12-19T12:00:00.000Z'
  })

  it('a file over the byte ceiling answers empty instead of parsing', async () => {
    const file = path.join(dir, 'citationCounts.json')
    fs.closeSync(fs.openSync(file, 'w'))
    fs.truncateSync(file, counts.MAX_CITATION_COUNTS_BYTES + 1)
    expect(await counts.loadCitationCounts()).toEqual({})
    const src = read('electron/main/citationCounts.ts')
    expect(src).toContain('buf.byteLength > MAX_CITATION_COUNTS_BYTES')
    expect(src).toContain("parseCache(buf.toString('utf-8'))")
  })

  it('the read walks at most the document ceiling', async () => {
    const entries: Record<string, unknown> = {}
    const total = counts.MAX_CITATION_COUNTS_DOCS + 50
    for (let i = 0; i < total; i++) entries['doc-' + i] = { crossref: entry(1) }
    fs.writeFileSync(path.join(dir, 'citationCounts.json'), JSON.stringify({ version: 2, entries }))
    const got = await counts.loadCitationCounts()
    expect(Object.keys(got)).toHaveLength(counts.MAX_CITATION_COUNTS_DOCS)
    const countsSrc = read('electron/main/citationCounts.ts')
    expect(countsSrc).toContain('if (++seen > MAX_CITATION_COUNTS_DOCS) break')
    expect(countsSrc).toContain('for (const id of Object.keys(c.entries))')
    expect(countsSrc).not.toContain('Object.entries(c.entries).slice(')
  })

  it('one batch cannot grow the accepted map past its ceiling', async () => {
    const rows = Array.from({ length: counts.MAX_CITATION_COUNTS_BATCH + 40 }, (_, i) => ({
      docId: 'doc-' + i,
      entries: [entry(i + 1)]
    }))
    const got = await counts.recordCitationCountsBatch(rows)
    expect(got.size).toBe(counts.MAX_CITATION_COUNTS_BATCH)
    const src = read('electron/main/citationCounts.ts')
    expect(src).toContain('.slice(0, MAX_CITATION_COUNTS_BATCH)')
    expect(src).toContain('.slice(0, MAX_CITATION_COUNTS_ENTRIES)')
  })
})

describe('the last derived tails and key edges have an owner', () => {
  it('a throwing flash line resolves as a handled false, not an unhandled rejection', async () => {
    const shown: string[] = []
    const answer = await copyReceiptAfter(Promise.resolve(true), 'dois', 2, en, () => {
      throw new Error('flash line unavailable')
    })
    expect(answer).toBe(false)
    expect(shown).toEqual([])
    expect(failureCounts()[FAILURE.copyReceiptTail]).toEqual({ ignored: 1, reported: 0 })
    expect(read('src/lib/copyReceipt.ts')).toContain('ignoreFailure(FAILURE.copyReceiptTail, e)')
  })

  it('a rejected clipboard answer takes the same named tail', async () => {
    expect(await copyReceiptAfter(Promise.reject(new Error('no clipboard')), 'dois', 2, en, () => undefined))
      .toBe(false)
    expect(failureCounts()[FAILURE.copyReceiptTail]?.ignored).toBe(1)
  })

  it('a successful receipt still shows its line', async () => {
    const shown: string[] = []
    expect(await copyReceiptAfter(Promise.resolve(true), 'dois', 2, en, (s) => shown.push(s))).toBe(true)
    expect(shown).toEqual(['2 DOIs copied'])
    expect(failureCounts()).toEqual({})
  })

  it('a held reset key belongs to nobody, but a held arrow still nudges', () => {
    expect(resetKeyAction('Home')).toBe('reset')
    expect(resetKeyEventAction({ key: 'Home' })).toBe('reset')
    expect(resetKeyEventAction({ key: 'Home', repeat: true })).toBeNull()
    expect(resetKeyEventAction({ key: 'Enter', repeat: true })).toBeNull()
    expect(resetKeyEventAction({ key: 'ArrowLeft', repeat: true })).toBe('nudge-left')
    expect(resetKeyEventAction({ key: 'Enter', isComposing: true })).toBeNull()
    expect(resetKeyEventAction({ key: 'Enter', keyCode: 229 })).toBeNull()
    expect(read('src/components/Splitter.tsx')).toContain('resetKeyEventAction(e)')
  })

  it('an IME Escape does not close a floating layer', () => {
    const src = read('src/lib/hooks/useOverlayStack.ts')
    expect(src).toContain('isComposingKey(e)')
    const body = src.slice(src.indexOf('(e: KeyboardEvent): boolean => {'))
    expect(body.indexOf('isComposingKey(e)')).toBeLessThan(body.indexOf('topOverlay({'))
    expect(read('src/lib/compositionKey.ts')).toContain('export function isComposingKey(')
  })

  it('a throwing or rejecting scheduled check keeps the next tick alive', async () => {
    vi.useFakeTimers({ now: new Date(2024, 0, 1, 12) })
    const calls: number[] = []
    const schedule = startUpdateSchedule(() => {
      calls.push(1)
      throw new Error('updater unavailable')
    })
    vi.advanceTimersByTime(4000)
    expect(calls).toHaveLength(1)
    expect(failureCounts()[FAILURE.updateCheckOptional]?.ignored).toBe(1)
    vi.setSystemTime(new Date(2024, 0, 2, 12))
    vi.advanceTimersByTime(60 * 60 * 1000)
    expect(calls).toHaveLength(2)
    schedule.stop()

    const rejecting = startUpdateSchedule(
      (() => Promise.reject(new Error('no answer'))) as () => void
    )
    vi.advanceTimersByTime(4000)
    await Promise.resolve()
    await Promise.resolve()
    expect(failureCounts()[FAILURE.updateCheckOptional]?.ignored).toBe(3)
    rejecting.stop()
    const src = read('electron/main/updateSchedule.ts')
    expect(src).toContain('checkOnce()')
    expect(src).toContain('FAILURE.updateCheckOptional')
    expect(read('shared/failures.ts')).toContain('updateCheckOptional:')
  })

  it('an unbounded catalogue title cannot start an unbounded LCS', () => {
    const long = 'deep learning '.repeat(60)
    const other = 'deep learning '.repeat(60) + ' and a subtitle'
    expect(long.length).toBeGreaterThan(MAX_TITLE_COMPARE)
    expect(ratio(long, other)).toBe(0)
    expect(acceptable(long, other)).toBe(false)
    expect(ratio('Deep learning', 'Deep learning')).toBe(1)
    expect(ratio('Deep learning', 'Deep  learning')).toBe(1)
    expect(read('shared/text.ts')).toContain('A.length > MAX_TITLE_COMPARE || B.length > MAX_TITLE_COMPARE')
  })
})

describe('the last state edges, shrink rules and descriptions', () => {
  const block = (css: string, selector: string): string =>
    css.slice(css.indexOf(selector), css.indexOf('}', css.indexOf(selector)) + 1)

  it('the sync edge uses the field token and focus keeps the state colour', () => {
    const css = read('src/styles/statusbar.css')
    expect(block(css, '.status-line.sync')).toContain('var(--field-border)')
    // The selector carries [tabindex] and the two :not() exclusions so the
    // base.css ring cannot override the whole box-shadow on a focused row.
    expect(css).toContain('.status-line[tabindex]:focus-visible:not(.splitter):not(.pdf-pane)')
    expect(block(css, '.status-line[tabindex]:focus-visible')).toContain('currentColor')
    expect(block(css, '.status-line[tabindex]:focus-visible')).toContain('var(--focus-ring)')
  })

  it('batch rows can shrink and disabled items read the disabled token', () => {
    const css = read('src/styles/settings.css')
    expect(block(css, '.be-row select,')).toContain('min-width: 0')
    expect(block(css, '.row-menu-item:disabled')).toContain('var(--fg-disabled)')
  })

  it('a long restart title truncates on the 4px rhythm', () => {
    const css = read('src/styles/update-prompt.css')
    expect(block(css, '.update-prompt-title')).toContain('text-overflow: ellipsis')
    expect(block(css, '.update-prompt-title')).toContain('white-space: nowrap')
    expect(block(css, '.update-prompt-note')).toContain('margin-top: 4px')
  })

  it('the one irreversible command is described in the accessibility tree', () => {
    const panel = read('src/components/TrashedDocPanel.tsx')
    expect(panel).toContain('id="trash-purge-detail"')
    expect(panel).toContain('className="sr-only"')
    expect(panel).toContain('aria-describedby="trash-purge-detail"')
    expect(panel).toContain("title={t('不可恢复，云端记录也会一并删除')}")
  })
})

afterEach(() => resetFailureCounts())
