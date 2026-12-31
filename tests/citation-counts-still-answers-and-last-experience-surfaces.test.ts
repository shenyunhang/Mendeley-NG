/**
 * A citation-count push that says nothing new must not redraw the window, and
 * the last four surfaces whose keyboard/next-step story was only visible to
 * sighted mouse users now tell the accessibility tree and the reader too.
 *
 * Value-for-value answers first, then source-string guards at each wiring
 * point. No browser, no Electron window.
 */
import { readAppSource } from './appSource'
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

import { mergeCitationCountTable } from '../shared/citationCountsTable'
import { createCitationCountValuesCache } from '../src/lib/citationCountValues'
import { createThemeAnswer } from '../src/lib/themeAnswer'
import { boundedLocalRead } from '../src/lib/boundedLocalRead'
import { IPC_STATUS_TIMEOUT_MS } from '../src/lib/timing'
import type { CitationCountEntry, CitationCountSource, CitationCountsTable } from '../shared/types'

const ROOT = path.join(__dirname, '..')
const read = (p: string): string =>
  fs.readFileSync(path.join(ROOT, p), 'utf-8').replace(/\r\n/g, '\n')

const entry = (
  source: CitationCountSource,
  count: number,
  fetchedAt = '2026-12-21T01:00:00.000Z'
): CitationCountEntry => ({ source, count, doi: '10.1038/nature14539', fetchedAt })

describe('a repeated count answer hands back the same table', () => {
  it('does nothing for an empty push, including one naming a new document', () => {
    const table: CitationCountsTable = { a: { crossref: entry('crossref', 7) } }
    expect(mergeCitationCountTable(table, 'a', [])).toBe(table)
    expect(mergeCitationCountTable(table, 'missing', [])).toBe(table)
  })

  it('returns the same object for the four fields that already agree', () => {
    const e = entry('crossref', 7)
    const table: CitationCountsTable = { a: { crossref: e } }
    expect(mergeCitationCountTable(table, 'a', [{ ...e }])).toBe(table)
    expect(mergeCitationCountTable(table, 'a', [{ ...e }, { ...e }])).toBe(table)
  })

  it('notices each of the four visible fields without disturbing the other rows', () => {
    const e = entry('crossref', 7)
    const other = entry('openalex', 3)
    const table: CitationCountsTable = { a: { crossref: e }, b: { openalex: other } }
    for (const changed of [
      { ...e, count: 8 },
      { ...e, doi: '10.1038/other' },
      { ...e, fetchedAt: '2026-12-22T01:00:00.000Z' }
    ]) {
      const next = mergeCitationCountTable(table, 'a', [changed])
      expect(next).not.toBe(table)
      expect(next.a.crossref).toEqual(changed)
      expect(next.b).toBe(table.b)
    }
  })

  it('adds a new source and a new document, keeping old rows by identity', () => {
    const table: CitationCountsTable = { a: { crossref: entry('crossref', 7) } }
    const withSource = mergeCitationCountTable(table, 'a', [entry('semantic-scholar', 9)])
    expect(withSource).not.toBe(table)
    expect(Object.keys(withSource.a)).toEqual(['crossref', 'semantic-scholar'])
    expect(withSource.a.crossref).toBe(table.a.crossref)
    const withDoc = mergeCitationCountTable(withSource, 'b', [entry('openalex', 2)])
    expect(withDoc.b.openalex?.count).toBe(2)
    expect(withDoc.a).toBe(withSource.a)
  })

  it('a mixed push still commits only the entries that changed', () => {
    const same = entry('crossref', 7)
    const table: CitationCountsTable = { a: { crossref: same } }
    const next = mergeCitationCountTable(table, 'a', [{ ...same }, entry('openalex', 4)])
    expect(next.a.crossref).toBe(same)
    expect(next.a.openalex?.count).toBe(4)
  })
})

describe('the derived number map keeps its identity', () => {
  const cache = createCitationCountValuesCache()

  it('choses the shared priority source and stays still for a lower-priority entry', () => {
    const first: CitationCountsTable = { a: { crossref: entry('crossref', 7) } }
    const answer = cache.values(first)
    expect(answer.get('a')).toBe(7)
    expect(cache.values(first)).toBe(answer)
    const withLower: CitationCountsTable = {
      a: { ...first.a, 'semantic-scholar': entry('semantic-scholar', 900) }
    }
    expect(cache.values(withLower)).toBe(answer)
  })

  it('a fresh table with the same values still answers the old map', () => {
    const answer = cache.values({ a: { crossref: entry('crossref', 7) } })
    const rebuilt: CitationCountsTable = { a: { crossref: { ...entry('crossref', 7) } } }
    expect(cache.values(rebuilt)).toBe(answer)
  })

  it('a changed primary count, a removed row and a new row each yield a new map', () => {
    const answer = cache.values({ a: { crossref: entry('crossref', 7) } })
    const changed = cache.values({ a: { crossref: entry('crossref', 8) } })
    expect(changed).not.toBe(answer)
    expect(changed.get('a')).toBe(8)
    const extended = cache.values({
      a: { crossref: entry('crossref', 8) },
      b: { openalex: entry('openalex', 2) }
    })
    expect(extended.get('b')).toBe(2)
    const emptied = cache.values({})
    expect(emptied.size).toBe(0)
    expect(cache.values({})).toBe(emptied)
  })

  it('insertion order is part of the answer', () => {
    const c = createCitationCountValuesCache()
    const forward = c.values({ a: { crossref: entry('crossref', 1) }, b: { crossref: entry('crossref', 1) } })
    const reverse = c.values({ b: { crossref: entry('crossref', 1) }, a: { crossref: entry('crossref', 1) } })
    expect([...reverse.keys()]).toEqual(['b', 'a'])
    expect(reverse).not.toBe(forward)
  })
})

describe('a live push outlives the one-shot start-up read', () => {
  it('the read is accepted only until observe, and never after dispose', () => {
    const answer = createThemeAnswer<CitationCountsTable>()
    const whole: CitationCountsTable = { a: { crossref: entry('crossref', 7) } }
    expect(answer.observed()).toBe(false)
    expect(answer.read(whole)).toBe(whole)
    answer.observe()
    expect(answer.observed()).toBe(true)
    expect(answer.read(whole)).toBe(null)
    const disposed = createThemeAnswer<CitationCountsTable>()
    disposed.dispose()
    expect(disposed.read(whole)).toBe(null)
  })

  it('a lost local read answers with the empty fallback instead of hanging', async () => {
    let failure: unknown = null
    const jobs: (() => void)[] = []
    const clock = {
      set: (fn: () => void) => { jobs.push(fn); return 1 },
      clear: () => {},
      now: () => 0
    }
    const answer = boundedLocalRead<CitationCountsTable>(
      new Promise(() => {}), {}, (e) => { failure = e }, clock
    )
    expect(jobs.length).toBe(1)
    jobs[0]()
    expect(await answer).toEqual({})
    expect(String(failure)).toContain(`IPC 未在 ${IPC_STATUS_TIMEOUT_MS} ms 内答复`)
    expect(String(failure)).not.toContain('timeout')
  })
})

describe('every new rule is wired where it belongs', () => {
  it('the start-up effect owns one ceiling, one answer gate and one merge', () => {
    const app = readAppSource(read)
    expect(app).toContain('void boundedLocalRead<CitationCountsTable>(')
    expect(app).toContain('createThemeAnswer<CitationCountsTable>()')
    expect(app).toContain('countsAnswer.observe()')
    expect(app).toContain('countsAnswer.dispose()')
    expect(app).toContain('setCitationCounts((prev) => applyCitationCountChanges(prev, change))')
    expect(app).toContain('FAILURE.citationCountsOptional')
    expect(app).toContain('countValuesCache.values(citationCounts)')
    expect(app).not.toContain('window.api.loadCitationCounts()\n      .then(')
  })

  it('the new pure modules are in the node type-check whitelist', () => {
    expect(read('tsconfig.node.json')).toContain('"src/lib/citationCountValues.ts"')
  })

  it('the reading pane leaves when there is no paper and no tab left', () => {
    const app = readAppSource(read)
    expect(app).toContain('rightPaneVisible(!!selected, openPapers.length)')
    expect(app).toContain('{showRightPane && (')
    expect(app).toContain('{!selected ? null :')
    expect(app).not.toContain("{translator('选中左侧一条文献查看详情或 PDF')}")
    // The other panes keep their "focus the search box" exit; only the
    // right pane's own copy went away with the pane.
    expect(app).toContain('onFocusSearch={panes.onFocusSearch}')
    expect(read('src/lib/i18n.ts')).toContain("'聚焦搜索框': 'Focus the search box'")
  })

  it('the PDF folder failure offers one press instead of a four-step path', () => {
    const app = readAppSource(read)
    expect(app).toContain('const [reattachErrLine, setReattachErrLine] = useState<string | null>(null)')
    expect(app).toContain('setReattachErrLine(line)')
    expect(app).toContain("typeof err === 'string' && err === reattachErrLine")
    expect(app).toContain('setReattachErrLine(null); setErr(null); void pickDir()')
    expect(app).toContain("{ setReattachErrLine(null); setErr(null) }")
    expect(app).toContain("{translator('改目录')}")
    expect(read('src/lib/i18n.ts')).toContain("'改目录': 'Change folder'")
  })

  it('the four keyboard surfaces announce keys they already handle', () => {
    expect(read('src/components/Splitter.tsx')).toContain('aria-keyshortcuts="ArrowLeft ArrowRight Home Enter"')
    expect(read('src/components/UpdatePrompt.tsx')).toContain('aria-keyshortcuts="Escape"')
    for (const file of ['ConfirmDialog', 'AskDialog', 'BatchEdit']) {
      expect(read(`src/components/${file}.tsx`)).toContain('aria-keyshortcuts="Escape"')
    }
  })

  it('the clipped folder pager labels carry the whole sentence', () => {
    const tree = read('src/components/FolderTree.tsx')
    expect(tree).toContain('title={folderMoreLabel}')
    expect(tree).toContain('title={savedMoreLabel}')
    expect(tree).toContain('{folderMoreLabel}')
    expect(tree).toContain('{savedMoreLabel}')
    expect(read('src/styles/tree.css')).toContain('text-overflow: ellipsis')
  })

  it('HANDOFF names the three conventions', () => {
    const handoff = read('HANDOFF.md').slice(-64000)
    expect(handoff).toContain('mergeCitationCountTable')
    expect(handoff).toContain('reattachErrLine')
    expect(handoff).toContain('folderMoreLabel')
  })
})
