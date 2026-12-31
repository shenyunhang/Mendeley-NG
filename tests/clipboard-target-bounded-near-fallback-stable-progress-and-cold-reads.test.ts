/**
 * Third polish pass, done as behaviour checks where the fix is a pure rule
 * and as source checks where the fix is wiring only the smoke run can drive.
 *
 * Covered here: the clipboard command's selection contract, the word-count
 * bound on the last unbounded near-match path, the two typo gates being
 * derived from pass one without changing their answers, a ceiling on the
 * sync waiting chain, the cold reads on the citation-refresh / index-added
 * paths, and the progress surfaces that used to announce every increment.
 */
import { readAppSource } from './appSource'
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it, vi } from 'vitest'

import {
  MAX_NEAR_WORDS,
  allowNearFor,
  compactForComparison,
  foldSeparators,
  matchQuery,
  matchWords,
  queryMatches,
  queryTokens
} from '../src/lib/searchMatch'
import { normaliseQuery } from '../src/lib/searchScope'
import { computeLibrarySearch, type LibrarySearchInput } from '../src/lib/librarySearch'
import { FILTER_TEST, LIST_FILTERS, type ListFilter } from '../src/lib/filters'
import { createSyncQueue } from '../shared/syncQueue'
import { DEFAULT_WORK_QUEUE_LIMIT } from '../shared/workQueueCeiling'
import { makeTranslator, translatedKeys } from '../src/lib/i18n'
import type { Doc } from '../shared/types'

function rootUp(): string {
  let dir = process.cwd()
  for (let i = 0; i < 6; i++) {
    if (fs.existsSync(path.join(dir, 'package.json'))) return dir
    const parent = path.dirname(dir)
    if (parent === dir) break
    dir = parent
  }
  return process.cwd()
}
const read = (p: string): string =>
  fs.readFileSync(path.join(rootUp(), p), 'utf-8').replace(/\r\n/g, '\n')
const keys = new Set(translatedKeys())
const flush = async (times = 8) => {
  for (let i = 0; i < times; i++) await Promise.resolve()
}
const deferred = <T>() => {
  let resolve!: (v: T) => void
  let reject!: (e: unknown) => void
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej })
  return { promise, resolve, reject }
}

describe('copy citation needs an explicit selection', () => {
  it('falls back to an empty target, not the visible list', () => {
    const app = readAppSource(read)
    expect(app).toContain('const citationTarget = useMemo(() => {')
    expect(app).toContain('return selected ? [selected] : []')
    expect(app).toContain('void copyCitation(citationTarget)')
    expect(app).toContain('chromeLive.current.copyCitation(chromeLive.current.citationTarget)')
    expect(app).toContain('citationTarget={citationTarget}')
    // Export still keeps its whole-view fallback; only the clipboard changed.
    expect(app).toContain('return filtered')
  })

  it('the toolbar button, its reason and its shortcut read the selection', () => {
    const toolbar = read('src/components/Toolbar.tsx')
    expect(toolbar).toContain('citationTarget: Doc[]')
    expect(toolbar).toContain('disabled={!p.citationTarget.length}')
    expect(toolbar).toContain("? menuDisabledHint(t, 'noSelectionToCopy')")
    expect(toolbar).toContain('{!p.citationTarget.length && (')
    expect(toolbar).not.toContain('disabled={!p.target.length}')
  })
})

describe('the string near fallback is bounded like every other anchor scan', () => {
  const hay = 'alpha, beta; gamma. delta epsilon zeta eta theta iota kappa lambda'
  const folded = foldSeparators(hay)

  it('a long mistyped phrase no longer splits and walks the whole hay', () => {
    const q = normaliseQuery('alpha beta gamma delta epsilon zeta eta theta iota kappx')
    expect(q.split(' ')).toHaveLength(10)
    expect(queryTokens(q).length).toBeGreaterThan(MAX_NEAR_WORDS)
    expect(hay.includes(q)).toBe(false)
    expect(folded.includes(q)).toBe(false)
    // Without the bound this is exactly the expensive answer that used to be
    // computed once per document per keystroke.
    expect(matchWords(folded.split(' '), queryTokens(q))).not.toBeNull()
    expect(matchQuery(hay, q, folded, undefined, compactForComparison(folded))).toBeNull()
    expect(queryMatches(hay, q, true, folded)).toBe(false)
  })

  it('exact, folded and compact answers keep working for long phrases', () => {
    const q = normaliseQuery('alpha beta gamma delta epsilon zeta eta theta iota kappa')
    expect(queryTokens(q).length).toBeGreaterThan(MAX_NEAR_WORDS)
    expect(matchQuery(hay, q, folded)).toEqual({ kind: 'near', terms: queryTokens(q) })
    expect(queryMatches(hay, q, true, folded)).toBe(true)
    const exact = normaliseQuery('delta epsilon zeta eta theta iota kappa lambda')
    expect(matchQuery(exact, exact)).toEqual({ kind: 'exact', terms: [exact] })
  })

  it('short typos still get their one-edit fallback', () => {
    expect(matchQuery('Qwen-CUA: Native Computer Use', normaliseQuery('qwen cud'))?.kind)
      .toBe('near')
  })

  it('the bound reuses the shared constant rather than a second number', () => {
    expect(read('src/lib/searchMatch.ts')).toContain('if (wanted.length > MAX_NEAR_WORDS) return null')
    expect(read('src/lib/searchMatch.ts').match(/if \(wanted.length > MAX_NEAR_WORDS\)/g))
      .toHaveLength(2)
  })
})

describe('the two typo gates still answer the same populations', () => {
  function input(rows: { id: string; hay: string; starred: boolean }[], query: string): LibrarySearchInput {
    const haystack = new Map<string, string>()
    const foldedHay = new Map<string, string>()
    const compactFoldedHay = new Map<string, string>()
    const corpusWords = new Set<string>()
    const docs = rows.map((r) => {
      const folded = foldSeparators(r.hay)
      haystack.set(r.id, r.hay)
      foldedHay.set(r.id, folded)
      compactFoldedHay.set(r.id, compactForComparison(folded))
      for (const word of folded.split(' ')) if (word) corpusWords.add(word)
      return { id: r.id, title: r.hay, starred: r.starred } as Doc
    })
    return {
      docs, query, filters: ['star'], folderIds: null,
      haystack, foldedHay, compactFoldedHay, corpusWords, metadataScope: true
    }
  }

  /** The answer before the gates were derived from pass one, verbatim. */
  function legacy(i: LibrarySearchInput) {
    const q = normaliseQuery(i.query)
    const records = i.docs.map((d) => ({ d, hay: i.haystack.get(d.id) ?? '' }))
    const listHays = records.filter((r) => FILTER_TEST.star(r.d)).map((r) => r.hay)
    const listGate = allowNearFor(listHays, q)
    const countsGate = allowNearFor(records.map((r) => r.hay), q)
    const matched = records
      .filter((r) => FILTER_TEST.star(r.d) && queryMatches(
        r.hay, q, listGate, i.foldedHay.get(r.d.id), i.corpusWords,
        i.compactFoldedHay.get(r.d.id)
      ))
      .map((r) => r.d.id)
    const counts = {} as Record<ListFilter, number>
    for (const k of LIST_FILTERS) {
      counts[k] = records.filter((r) => FILTER_TEST[k](r.d) && queryMatches(
        r.hay, q, countsGate, i.foldedHay.get(r.d.id), i.corpusWords,
        i.compactFoldedHay.get(r.d.id)
      )).length
    }
    return { matched, counts }
  }

  it('an exact hit outside the filtered population opens only the list gate', () => {
    const i = input([
      { id: 'a', hay: 'a short exact paper', starred: true },
      { id: 'b', hay: 'the exact phrase is here', starred: false },
      { id: 'c', hay: 'the exact phrasf is here', starred: true }
    ], 'the exact phrase')
    const got = computeLibrarySearch(i)
    expect(got.matched.map((d) => d.id)).toEqual(legacy(i).matched)
    expect(got.counts).toEqual(legacy(i).counts)
    expect(got.matched.map((d) => d.id)).toEqual(['c'])
  })

  it('agrees with the old populations over a matrix of queries', () => {
    const rows = [
      { id: 'a', hay: 'Attention Is All You Need 2017 Vaswani', starred: true },
      { id: 'b', hay: 'Qwen-CUA technical report on computer use', starred: false },
      { id: 'c', hay: '中文文献 标题 摘要 神经网络 模型', starred: true },
      { id: 'd', hay: 'network network network', starred: false },
      { id: 'e', hay: 'a b c d e f g h i j', starred: true }
    ]
    for (const query of [
      '', 'qwen cud', 'network', 'attention is all', 'notpresent',
      '神经 网络', 'a b c d e f g h i j', 'a b c d e f g h i j kappa',
      'Qwen-CUA technical report on computer use'
    ]) {
      const i = input(rows, query)
      const got = computeLibrarySearch(i)
      expect(got.matched.map((d) => d.id), query).toEqual(legacy(i).matched)
      expect(got.counts, query).toEqual(legacy(i).counts)
    }
  })

  it('the generator answers from the exact flag pass one already computed', () => {
    const src = read('src/lib/librarySearch.ts')
    expect(src).toContain('if (records.some((r) => (!withFilters || r.passFilters) && r.exact)) yield q')
    expect(src).toContain('const listAllowNear = allowNearFor(populationHays(records, true), q)')
    expect(src).toContain('const countsAllowNear = allowNearFor(populationHays(records, false), q)')
    expect(src).not.toContain('yield r.hay')
  })
})

describe('the sync waiting chain is bounded', () => {
  it('refuses the overflow and accepts work again after the chain drains', async () => {
    const gates: Array<ReturnType<typeof deferred<number>>> = []
    const run = vi.fn(() => {
      const d = deferred<number>()
      gates.push(d)
      return d.promise
    })
    const q = createSyncQueue(run)
    const calls = Array.from({ length: DEFAULT_WORK_QUEUE_LIMIT }, () => q(false))
    await flush()
    expect(run).toHaveBeenCalledTimes(1)
    await expect(q(true)).rejects.toThrow('sync queue is full')
    expect(run).toHaveBeenCalledTimes(1)
    for (let i = 0; i < DEFAULT_WORK_QUEUE_LIMIT; i++) {
      await flush()
      gates[i]!.resolve(i)
    }
    await expect(Promise.all(calls)).resolves.toHaveLength(DEFAULT_WORK_QUEUE_LIMIT)
    expect(run).toHaveBeenCalledTimes(DEFAULT_WORK_QUEUE_LIMIT)
    await flush()
    const again = q(true)
    await flush()
    expect(run).toHaveBeenCalledTimes(DEFAULT_WORK_QUEUE_LIMIT + 1)
    gates[DEFAULT_WORK_QUEUE_LIMIT]!.resolve(99)
    await expect(again).resolves.toBe(99)
  })

  it('a failed pull does not poison the chain or leak a waiting slot', async () => {
    const gates: Array<ReturnType<typeof deferred<number>>> = []
    const q = createSyncQueue(() => {
      const d = deferred<number>()
      gates.push(d)
      return d.promise
    })
    const first = q(false)
    const second = q(false)
    await flush()
    gates[0]!.reject(new Error('offline'))
    await expect(first).rejects.toThrow('offline')
    await flush()
    gates[1]!.resolve(7)
    await expect(second).resolves.toBe(7)
    const third = q(false)
    await flush()
    gates[2]!.resolve(8)
    await expect(third).resolves.toBe(8)
  })

  it('uses the same named ceiling as the lane pools', () => {
    expect(read('shared/syncQueue.ts')).toContain('queueAtCeiling(waiting, DEFAULT_WORK_QUEUE_LIMIT)')
    expect(read('shared/syncQueue.ts')).toContain("queueOverflowError('sync')")
  })
})

describe('cold reads leave the main thread', () => {
  it('a citation refresh asks the library and count table together', () => {
    const src = read('electron/main/citationRefresh.ts')
    expect(src).toContain("import { loadLibrarySnapshotAsync } from './store'")
    expect(src).toContain('await loadLibrarySnapshotAsync()')
    expect(src).toContain('documentsWithDoi(), loadCitationCounts()')
    expect(src).not.toContain('loadLibrarySnapshot()')
    expect(read('tests/citation-refresh-run.test.ts'))
      .toContain('loadLibrarySnapshotAsync: async () => stub.snapshot()')
  })

  it('index-added warms the offset table before asking whether it is empty', () => {
    const src = read('electron/main/ftops.ts')
    expect(src).toContain('warmFullTextMeta')
    expect(src).toContain('export async function indexAddedMany(docs: Doc[])')
    expect(src.indexOf('await warmFullTextMeta()')).toBeLessThan(src.indexOf('wasVoid = ftVoid()'))
    // The warm and the emptiness read now share one owner for the detached
    // chain's first awaits, so no fire-and-forget caller can reject.
    expect(src).toContain('let wasVoid: boolean')
    expect(src).toContain("console.error('[ft] index-added chain failed', String(e))")
    expect(src).toContain('void indexAddedMany([doc])')
    // The three ft: command warm points are unchanged.
    expect((read('electron/main/ipc/files.ts').match(/await warmFullTextMeta\(\)/g) ?? []))
      .toHaveLength(3)
    expect(read('electron/main/ipc/files.ts')).toContain('void indexAddedMany(moved)')
  })
})

describe('progress does not announce every increment', () => {
  it('a batch counter is visual-only and says its stage once', () => {
    const app = readAppSource(read)
    expect(app).toContain('const [batchProgressLine, setBatchProgressLine]')
    expect(app).toContain('const [batchStage, setBatchStage]')
    expect(app).toContain('setBatchStage(translator(what))')
    expect(app).toContain('<div className="pdf-msg" aria-live="off" title={batchProgressLine}>')
    expect(app).toContain('<span className="sr-only" role="status" aria-live="polite">{batchStage}</span>')
    expect(app).toContain('<div className="pdf-msg" role="status" title={batchMsg}>{batchMsg}</div>')
    expect(app).not.toMatch(/showBatch\(\s*translator\('\{what\}/)
  })

  it('the two index bars are visible-only with one sr-only stage sentence', () => {
    const full = read('src/components/FullTextView.tsx')
    const refs = read('src/components/RefsView.tsx')
    for (const [name, src, key] of [
      ['full', full, '正在建立全文索引…'],
      ['refs', refs, '正在建立参考文献索引…']
    ] as const) {
      expect(src, name).toContain('<div className="batch-bar" aria-live="off">')
      expect(src, name).toContain('<span className="sr-only" role="status" aria-live="polite">')
      expect(src, name).toContain(`t('${key}')`)
      expect(src, name).not.toContain('<div className="batch-bar" role="status">')
      expect(keys.has(key), key).toBe(true)
      expect(makeTranslator('en')(key)).not.toBe(key)
    }
    expect(refs).toContain('className="refs-progress"')
  })

  it('the focus return on a document change mirrors closeFind', () => {
    const src = read('src/lib/hooks/usePdfFind.ts')
    expect((src.match(/if \(returning\) paneRef\.current\?\.focus\(\)/g) ?? [])).toHaveLength(2)
    expect(src.indexOf('const returning = !!paneRef.current && findInput.current === document.activeElement'))
      .toBeLessThan(src.indexOf('}, [o.docKey])'))
  })

  it('the 44px clear button gets its room on coarse pointers', () => {
    const css = read('src/styles/first-run.css')
    const coarse = css.slice(css.indexOf('@media (pointer: coarse)'))
    expect(coarse).toMatch(/\.search-wrap > \.search\.has-clear \{\s*padding-right: 48px;/)
    expect(coarse).toMatch(/\.pane-search input \{\s*padding-right: 48px;/)
    expect(read('src/styles/layout.css'))
      .toMatch(/\.search-wrap > \.search\.has-clear \{\s*padding-right: 24px;/)
    expect(read('src/styles/panes.css')).toContain('padding-right: 30px;')
  })
})
