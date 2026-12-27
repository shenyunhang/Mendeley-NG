/**
 * A fifth pass over the surfaces that outlive the press that created them:
 * count-sentence tables that never stopped growing, one-slot identity caches
 * that pinned whole library objects, an optional background walk whose only
 * rejection had no handler, and the input-cap chip that could crush the box
 * it was describing.
 *
 * Value-for-value answers first, then source-string guards at the wiring
 * points. No browser, no Electron window.
 */
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

import { createPageWalk } from '../src/lib/pageWalk'
import { createCountLabelCache, COUNT_LABEL_CACHE_LIMIT } from '../src/lib/countLabelCache'
import { hitRowLabels } from '../src/lib/hitRowLabels'
import { dupeCountLines } from '../src/lib/dupeRowLabels'
import { duplicateGroupsFor, forgetDuplicateGroups } from '../src/lib/duplicateScan'
import { createCitationCountValuesCache } from '../src/lib/citationCountValues'
import { makeTranslator, type Translator } from '../src/lib/i18n'
import { ignoreFailure, resetFailureCounts, failureCounts, FAILURE } from '../shared/failures'
import type { CitationCountEntry, CitationCountsTable, Doc } from '../shared/types'

const ROOT = path.join(__dirname, '..')
const read = (p: string): string =>
  fs.readFileSync(path.join(ROOT, p), 'utf-8').replace(/\r\n/g, '\n')

const zh = makeTranslator('zh')
const en = makeTranslator('en')

function counting(t: Translator): { tr: Translator; calls: () => number } {
  let n = 0
  return {
    tr: (text, vars) => { n += 1; return t(text, vars) },
    calls: () => n
  }
}

const paper = (id: string, title: string, year: number): Doc =>
  ({ id, title, year } as Doc)

const entry = (count: number): CitationCountEntry =>
  ({ source: 'crossref', count, doi: '10.1038/nature14539', fetchedAt: '2026-12-21T01:00:00.000Z' })

/* -------------------------------------------------- the count-label window */

describe('one bounded window per interpolated count sentence', () => {
  it('answers a repeated number from the table and pays for distinct numbers once', () => {
    const c = counting(en)
    const line = createCountLabelCache(c.tr, '还有 {n} 处…')
    expect(line(4)).toBe(en('还有 {n} 处…', { n: 4 }))
    expect(line(4)).toBe(line(4))
    line(80)
    line(80)
    expect(c.calls()).toBe(2)
    expect(line.size()).toBe(2)
  })

  it('evicts the least recently used answer instead of growing', () => {
    const c = counting(zh)
    const line = createCountLabelCache(c.tr, '{n} 条', 3)
    line(1)
    line(2)
    line(1) // 1 is now the newest, so 2 is the oldest
    line(3)
    line(4)
    expect(line.size()).toBe(3)
    expect(c.calls()).toBe(4)
    expect(line(1)).toBe(zh('{n} 条', { n: 1 }))
    expect(c.calls()).toBe(4)
    expect(line(2)).toBe(zh('{n} 条', { n: 2 }))
    expect(c.calls()).toBe(5)
    expect(line.size()).toBe(3)
  })

  it('never holds more than the default ceiling across a long session', () => {
    const line = createCountLabelCache(zh, '再显示 {n} 篇…')
    for (let n = 0; n < COUNT_LABEL_CACHE_LIMIT * 4; n++) line(n)
    expect(line.size()).toBe(COUNT_LABEL_CACHE_LIMIT)
    expect(COUNT_LABEL_CACHE_LIMIT).toBe(64)
  })

  it('a bad ceiling still keeps one answer', () => {
    const line = createCountLabelCache(zh, '{n} 组', Number.NaN)
    line(1)
    line(2)
    expect(line.size()).toBe(1)
    expect(line(2)).toBe(zh('{n} 组', { n: 2 }))
  })

  it('the hit and duplicate factories both own the bounded window', () => {
    const c = counting(en)
    const labels = hitRowLabels(c.tr)
    labels.moreHits(4)
    labels.moreHits(4)
    labels.morePapers(80)
    labels.morePapers(80)
    expect(c.calls()).toBe(10)
    const d = counting(zh)
    const lines = dupeCountLines(d.tr)
    for (let group = 0; group < 40; group++) lines.rows(group % 2 ? 2 : 3)
    expect(d.calls()).toBe(2)
    for (const file of ['src/lib/hitRowLabels.ts', 'src/lib/dupeRowLabels.ts']) {
      expect(read(file), file).toContain("from './countLabelCache'")
      expect(read(file), file).toContain('createCountLabelCache(')
    }
    expect(read('tsconfig.node.json')).toContain('"src/lib/countLabelCache.ts"')
  })
})

/* ------------------------------------------- weak keys, not pinned answers */

describe('identity caches let the superseded answer go', () => {
  it('the duplicate answer still follows array identity and can be forgotten', () => {
    forgetDuplicateGroups()
    const docs = [paper('a', 'Same paper', 2020), paper('b', 'Same paper', 2020)]
    const first = duplicateGroupsFor(docs)
    expect(duplicateGroupsFor(docs)).toBe(first)
    expect(first).toHaveLength(1)
    const next = [...docs]
    expect(duplicateGroupsFor(next)).not.toBe(first)
    forgetDuplicateGroups()
    expect(duplicateGroupsFor(next)).not.toBe(duplicateGroupsFor([...next]))
    const scan = read('src/lib/duplicateScan.ts')
    expect(scan).toContain('new WeakMap<Doc[], DupeGroup[]>()')
    expect(scan).toContain('answers.get(docs)')
    expect(scan).not.toContain('let scanned')
  })

  it('the citation-count answer still hands back the old map for equal values', () => {
    const cache = createCitationCountValuesCache()
    const first: CitationCountsTable = { a: { crossref: entry(7) } }
    const answer = cache.values(first)
    expect(cache.values(first)).toBe(answer)
    const rebuilt: CitationCountsTable = { a: { crossref: entry(7) } }
    expect(cache.values(rebuilt)).toBe(answer)
    const changed = cache.values({ a: { crossref: entry(8) } })
    expect(changed).not.toBe(answer)
    expect(changed.get('a')).toBe(8)
    const values = read('src/lib/citationCountValues.ts')
    expect(values).toContain('new WeakMap<CitationCountsTable, Map<string, number>>()')
    expect(values).toContain('answers.get(next)')
    expect(values).not.toContain('let table:')
    expect(values).toContain('sameAnswerMap(lastAnswer, built)')
  })
})

/* ----------------------------- the optional walk's only rejection handler */

describe('a continuous page walk that cannot publish', () => {
  it('the walk rejects when consume throws, and releases its claimed pages', async () => {
    const claimed = new Set<number>()
    const walk = createPageWalk<{ id: string }>({
      isDead: () => false,
      isClaimed: (n) => claimed.has(n),
      claim: (n) => claimed.add(n),
      release: (n) => claimed.delete(n),
      publish: () => { throw new global.Error('publish failed') }
    })
    await expect(walk.walk(9, async (n) => [{ id: `p${n}` }])).rejects.toThrow('publish failed')
    expect(claimed.size).toBe(0)
  })

  it('the hook names the ignored reason on the void call', () => {
    const hook = read('src/lib/hooks/useLazyPdfPages.ts')
    expect(hook).toContain("from '../../../shared/failures'")
    expect(hook).toContain('void walk.walk(lastPage, (n) => loadRef.current(pdf, n))')
    expect(hook).toContain('ignoreFailure(FAILURE.pageWalkOptional, e)')
    const failures = read('shared/failures.ts')
    expect(failures).toContain("pageWalkOptional: 'a best-effort continuous page walk is optional'")
  })

  it('the reason is an ignored one, so no banner reaches the reader', () => {
    resetFailureCounts()
    ignoreFailure(FAILURE.pageWalkOptional, new global.Error('publish failed'))
    expect(failureCounts()[FAILURE.pageWalkOptional]).toEqual({ ignored: 1, reported: 0 })
    resetFailureCounts()
  })
})

/* ------------------------------------- the cap chip gives the input room */

describe('the input-cap chip shrinks before the search box does', () => {
  it('the rule keeps the ceiling sentence readable and clips its own text', () => {
    const css = read('src/styles/layout.css')
    const rule = css.slice(css.indexOf('.search-cap-hint {')).split('}')[0]
    expect(rule).toContain('flex: 0 1 auto')
    expect(rule).toContain('min-width: 0')
    expect(rule).toContain('overflow: hidden')
    expect(rule).toContain('text-overflow: ellipsis')
    expect(rule).toContain('white-space: nowrap')
    expect(rule).toContain('margin-right: 26px')
    expect(rule).not.toContain('flex: 0 0 auto')
    expect(rule).not.toContain('display: inline-flex')
  })

  it('the chip still carries the whole ceiling sentence to assistive technology', () => {
    const toolbar = read('src/components/Toolbar.tsx')
    expect(toolbar).toContain("aria-describedby={atCap ? 'search-cap-hint' : undefined}")
    expect(toolbar).toContain('className="cap-hint search-cap-hint"')
    expect(toolbar).toContain('<span className="sr-only">{capMessage}</span>')
    expect(toolbar).toContain('role="status"')
  })
})
