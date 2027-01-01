import { readAppSource } from './appSource'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import {
  COL_BY_KEY,
  SORT_DEFAULT_DIR,
  SORT_KEYS,
  compareSortKeys,
  sortKeyFor
} from '../src/lib/columns'
import { createLibraryOrderCache } from '../src/lib/libraryOrder'
import { lookup, resolveIdentifier } from '../electron/main/lookup'
import {
  CITATION_COUNT_SOURCES,
  primaryCitationCount,
  type CitationCountSource,
  type Doc
} from '../shared/types'
import {
  CITATION_REFRESH_LANES,
  CITATION_REFRESH_MAX_DOCUMENTS,
  citationRefreshTargets
} from '../shared/citationRefreshPlan'

/**
 * The cited-by column is fed by a local table, not by the cloud record.
 * These checks cover the whole path: Crossref's field reaching the candidate
 * without entering its patch, the two other anonymous services, the table's
 * slots and queued write, the column and its sort key, and the order cache
 * noticing a new count.
 */

const m = vi.hoisted(() => ({ dataDir: vi.fn() }))
vi.mock('../electron/main/store', () => ({ dataDir: m.dataDir }))

const ROOT = path.join(__dirname, '..')
const read = (p: string) => fs.readFileSync(path.join(ROOT, p), 'utf-8').replace(/\r\n/g, '\n')

const doc = (id: string, title: string): Doc => ({ id, title })
const entry = (count: number, source: CitationCountSource = 'crossref') => ({
  count,
  source,
  doi: '10.1038/nature14539',
  fetchedAt: '2026-12-19T12:00:00.000Z'
})

let dir = ''
let table!: typeof import('../electron/main/citationCounts')
let sources!: typeof import('../electron/main/citationCountSources')

beforeEach(async () => {
  vi.resetModules()
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mendeley-ng-citation-counts-'))
  m.dataDir.mockReturnValue(dir)
  table = await import('../electron/main/citationCounts')
  sources = await import('../electron/main/citationCountSources')
})

afterEach(() => {
  vi.unstubAllGlobals()
  fs.rmSync(dir, { recursive: true, force: true })
})

describe('Crossref answers carry a cited-by count outside the patch', () => {
  const urls: string[] = []

  function stubCrossref(body: unknown) {
    vi.stubGlobal('fetch', async (url: string) => {
      urls.push(url)
      return {
        ok: true,
        json: async () => body,
        text: async () => ''
      }
    })
  }

  beforeEach(() => { urls.length = 0 })
  afterEach(() => { vi.unstubAllGlobals() })

  it('the single-work route supplies the count on the DOI candidate', async () => {
    stubCrossref({
      message: {
        DOI: '10.1038/nature14539',
        title: ['Deep learning'],
        type: 'journal-article',
        'is-referenced-by-count': 80624
      }
    })
    const got = await resolveIdentifier('10.1038/nature14539')
    expect(got).toHaveLength(1)
    expect(got[0]?.from).toBe('crossref-doi')
    expect(got[0]?.citationCount).toBe(80624)
    // A candidate is applied with doc:patch. Mendeley has no such field, and
    // a PATCH body must stay exactly the bibliographic patch.
    expect(got[0]?.patch).not.toHaveProperty('citationCount')
    expect(got[0]?.patch).not.toHaveProperty('is-referenced-by-count')
    expect(urls).toEqual(['https://api.crossref.org/works/10.1038%2Fnature14539'])
  })

  it('a doi.org link in the cached record is normalised before the lookup', async () => {
    stubCrossref({
      message: {
        DOI: '10.1038/nature14539',
        title: ['Deep learning'],
        'is-referenced-by-count': 80624
      }
    })
    const got = await lookup({
      id: 'doc-1',
      title: 'Deep learning',
      identifiers: { doi: 'https://doi.org/10.1038/nature14539' }
    })
    expect(urls).toContain('https://api.crossref.org/works/10.1038%2Fnature14539')
    expect(got.find((c) => c.from === 'crossref-doi')?.citationCount).toBe(80624)
  })

  it('the title route asks for the field in select and keeps it on its candidates', async () => {
    stubCrossref({
      message: {
        items: [{
          DOI: '10.1038/nature14539',
          title: ['Deep learning'],
          type: 'journal-article',
          'is-referenced-by-count': 80624
        }]
      }
    })
    const got = await resolveIdentifier('Deep learning')
    expect(urls[0]).toContain('api.crossref.org/works?rows=5&select=')
    expect(urls[0]).toContain('is-referenced-by-count')
    expect(got.find((c) => c.from === 'crossref')?.citationCount).toBe(80624)
  })

  it('a missing or broken count is no answer, not zero', async () => {
    stubCrossref({
      message: {
        DOI: '10.1038/nature14539',
        title: ['Deep learning'],
        'is-referenced-by-count': 'many'
      }
    })
    const got = await resolveIdentifier('10.1038/nature14539')
    expect(got[0]?.citationCount).toBeUndefined()
  })
})

describe('the two anonymous DOI singletons', () => {
  const urls: string[] = []
  const answer = (url: string, body: unknown, ok = true) => {
    urls.push(url)
    return { ok, json: async () => body }
  }
  const stub = (openAlex: unknown, semanticScholar: unknown, ok = true) =>
    vi.stubGlobal('fetch', async (url: string) =>
      url.includes('api.openalex.org')
        ? answer(url, openAlex, ok)
        : answer(url, semanticScholar, ok)
    )

  beforeEach(() => { urls.length = 0 })
  afterEach(() => { vi.unstubAllGlobals() })

  it('asks both services at once and keeps each number under its own source', async () => {
    stub({ cited_by_count: 117056 }, { citationCount: 253170 })
    const got = await sources.fetchAnonymousCitationCounts('10.1038/nature14539', 'T0')
    expect(urls).toEqual([
      'https://api.openalex.org/works/doi:10.1038/nature14539?select=doi,cited_by_count',
      'https://api.semanticscholar.org/graph/v1/paper/DOI:10.1038/nature14539?fields=citationCount'
    ])
    expect(got).toEqual([
      { count: 117056, source: 'openalex', doi: '10.1038/nature14539', fetchedAt: 'T0' },
      { count: 253170, source: 'semantic-scholar', doi: '10.1038/nature14539', fetchedAt: 'T0' }
    ])
  })

  it('a refused, missing or broken answer is no answer, not zero', async () => {
    stub({ cited_by_count: 7 }, { citationCount: 'many' })
    expect(await sources.fetchAnonymousCitationCounts('10.1038/nature14539', 'T0'))
      .toEqual([{ count: 7, source: 'openalex', doi: '10.1038/nature14539', fetchedAt: 'T0' }])
    urls.length = 0
    stub({}, {}, false)
    expect(await sources.fetchAnonymousCitationCounts('10.1038/nature14539', 'T0')).toEqual([])
  })

  it('a refresh asks only the anonymous slots that have not answered yet', async () => {
    stub({ cited_by_count: 7 }, { citationCount: 9 })
    const got = await sources.fetchAnonymousCitationCounts(
      '10.1038/nature14539', 'T0', ['semantic-scholar']
    )
    expect(urls).toEqual([
      'https://api.semanticscholar.org/graph/v1/paper/DOI:10.1038/nature14539?fields=citationCount'
    ])
    expect(got).toEqual([
      { count: 9, source: 'semantic-scholar', doi: '10.1038/nature14539', fetchedAt: 'T0' }
    ])
    urls.length = 0
    expect(await sources.fetchAnonymousCitationCounts('10.1038/nature14539', 'T0', [])).toEqual([])
    expect(urls).toEqual([])
  })

  it('refuses a DOI that is not a bare path-shaped identifier', () => {
    expect(sources.isCitationLookupDoi('10.1038/nature14539')).toBe(true)
    expect(sources.isCitationLookupDoi('10.1109/CVPR.2016.90')).toBe(true)
    expect(sources.isCitationLookupDoi('https://doi.org/10.1038/nature14539')).toBe(false)
    expect(sources.isCitationLookupDoi('10.1038/nature14539?x=1')).toBe(false)
    expect(sources.isCitationLookupDoi('10.1038/nature 14539')).toBe(false)
    expect(sources.isCitationLookupDoi('1'.repeat(300))).toBe(false)
  })

  it('does not make a request for a DOI it refused', async () => {
    stub({}, {})
    expect(await sources.fetchAnonymousCitationCounts('https://doi.org/10.1038/nature14539', 'T0'))
      .toEqual([])
    expect(urls).toEqual([])
  })

  it('names the two services and the absence of a registration-only one in the source', () => {
    const src = read('electron/main/citationCountSources.ts')
    expect(src).toContain('https://api.openalex.org/works/doi:')
    expect(src).toContain('https://api.semanticscholar.org/graph/v1/paper/DOI:')
    expect(src).toContain('AbortSignal.timeout(CLOUD_REQUEST_TIMEOUT_MS)')
    expect(src).not.toContain('scholar.google.com')
  })
})

describe('the local citation-count table', () => {
  it('records and reads back one count in its source slot', async () => {
    const written = await table.recordCitationCounts('doc-1', [entry(80624)])
    expect(written).toEqual([entry(80624)])
    expect(await table.loadCitationCounts()).toEqual({ 'doc-1': { crossref: entry(80624) } })
    expect(fs.existsSync(path.join(dir, 'citationCounts.json'))).toBe(true)
  })

  it('one lookup writes three slots without any source overwriting another', async () => {
    const answers = [
      entry(80624, 'crossref'),
      entry(117056, 'openalex'),
      entry(253170, 'semantic-scholar')
    ]
    expect(await table.recordCitationCounts('doc-1', answers)).toEqual(answers)
    expect(await table.loadCitationCounts()).toEqual({
      'doc-1': {
        crossref: entry(80624, 'crossref'),
        openalex: entry(117056, 'openalex'),
        'semantic-scholar': entry(253170, 'semantic-scholar')
      }
    })
  })

  it('two concurrent writes keep both rows, and a later lookup keeps the old sources', async () => {
    await Promise.all([
      table.recordCitationCounts('doc-1', [entry(12)]),
      table.recordCitationCounts('doc-2', [entry(34, 'openalex')])
    ])
    await table.recordCitationCounts('doc-1', [entry(13, 'openalex')])
    expect(await table.loadCitationCounts()).toEqual({
      'doc-1': { crossref: entry(12), openalex: entry(13, 'openalex') },
      'doc-2': { openalex: entry(34, 'openalex') }
    })
  })

  it('refuses an id or an entry that does not fit the table', async () => {
    expect(await table.recordCitationCounts('', [entry(1)])).toEqual([])
    expect(await table.recordCitationCounts('doc-1', [{ ...entry(1), count: Number.NaN }])).toEqual([])
    expect(await table.recordCitationCounts('doc-1', [{
      ...entry(1),
      source: 'scopus' as 'crossref'
    }])).toEqual([])
    expect(await table.loadCitationCounts()).toEqual({})
  })

  it('a broken or unknown-version file is treated as empty, never partly trusted', async () => {
    const file = path.join(dir, 'citationCounts.json')
    fs.writeFileSync(file, '{ not json', 'utf-8')
    expect(await table.loadCitationCounts()).toEqual({})
    fs.writeFileSync(file, JSON.stringify({ version: 3, entries: { 'doc-1': entry(7) } }), 'utf-8')
    expect(await table.loadCitationCounts()).toEqual({})
  })

  it('migrates a version-1 table into the crossref slot and keeps it on the next write', async () => {
    const file = path.join(dir, 'citationCounts.json')
    fs.writeFileSync(file, JSON.stringify({
      version: 1,
      entries: { 'doc-1': entry(7), 'doc-2': { count: -1 }, '__proto__': entry(9) }
    }), 'utf-8')
    expect(await table.loadCitationCounts()).toEqual({ 'doc-1': { crossref: entry(7) } })
    await table.recordCitationCounts('doc-1', [entry(8, 'openalex')])
    expect(await table.loadCitationCounts()).toEqual({
      'doc-1': { crossref: entry(7), openalex: entry(8, 'openalex') }
    })
  })

  it('a version-2 row with a mismatched or unknown slot drops only that slot', async () => {
    const file = path.join(dir, 'citationCounts.json')
    fs.writeFileSync(file, JSON.stringify({
      version: 2,
      entries: {
        'doc-1': { crossref: entry(7), openalex: entry(9, 'crossref'), scopus: entry(11) },
        'doc-2': {}
      }
    }), 'utf-8')
    expect(await table.loadCitationCounts()).toEqual({ 'doc-1': { crossref: entry(7) } })
  })
})

describe('the one answer the column draws', () => {
  it('uses the shared source priority without merging the numbers', () => {
    expect(CITATION_COUNT_SOURCES).toEqual(['crossref', 'openalex', 'semantic-scholar'])
    expect(primaryCitationCount({
      openalex: entry(117056, 'openalex'),
      crossref: entry(80624),
      'semantic-scholar': entry(253170, 'semantic-scholar')
    })?.count).toBe(80624)
    expect(primaryCitationCount({ openalex: entry(117056, 'openalex') })?.count).toBe(117056)
    expect(primaryCitationCount({})).toBeUndefined()
    expect(primaryCitationCount(undefined)).toBeUndefined()
  })
})

describe('the cited-by column and its sort key', () => {
  const column = COL_BY_KEY.get('citation_count')

  it('is a column and a sortable key, newest-count-first by default', () => {
    expect(column?.label).toBe('被引')
    expect(column?.sort).toBe('citation_count')
    expect(SORT_KEYS).toContain('citation_count')
    expect(SORT_DEFAULT_DIR.citation_count).toBe(-1)
  })

  it('shows the number, or a dash when nothing was recorded', () => {
    const d = doc('doc-1', 'Deep learning')
    const t = (s: string) => s
    expect(column?.text(d, t, new Map([['doc-1', 80624]]))).toBe('80624')
    expect(column?.text(d, t, new Map())).toBe('—')
    expect(column?.text(d, t)).toBe('—')
  })

  it('sorts on the count and puts papers with no count last in both directions', () => {
    const counts = new Map([['high', 500], ['low', 2]])
    const high = sortKeyFor(doc('high', 'A'), 'citation_count', counts)
    const low = sortKeyFor(doc('low', 'B'), 'citation_count', counts)
    const unknown = sortKeyFor(doc('none', 'C'), 'citation_count', counts)
    expect(high.value).toBe(500)
    expect(low.value).toBe(2)
    expect(high.missing).toBe(false)
    expect(unknown.missing).toBe(true)
    expect(compareSortKeys(low, high, -1, 'B', 'A')).toBeGreaterThan(0)
    expect(compareSortKeys(high, low, -1, 'A', 'B')).toBeLessThan(0)
    expect(compareSortKeys(unknown, high, -1, 'C', 'A')).toBeGreaterThan(0)
    expect(compareSortKeys(unknown, high, 1, 'C', 'A')).toBeGreaterThan(0)
  })

  it('the order cache re-sorts when a new count map arrives', () => {
    const docs = [doc('a', 'A'), doc('b', 'B')]
    const sort = { key: 'citation_count' as const, dir: -1 as const }
    const cache = createLibraryOrderCache()
    const first = new Map([['a', 1], ['b', 9]])
    expect(cache.sorted(docs, sort, first).map((d) => d.id)).toEqual(['b', 'a'])
    expect(cache.sorted(docs, sort, first)).toBe(cache.sorted(docs, sort, first))
    const second = new Map([['a', 10], ['b', 9]])
    expect(cache.sorted(docs, sort, second).map((d) => d.id)).toEqual(['a', 'b'])
  })
})

describe('the bounded plan behind one full-library refresh', () => {
  const documents = [
    { id: 'with-doi', doi: '10.1038/nature14539' },
    { id: 'no-doi' },
    { id: 'also-with-doi', doi: '10.1109/CVPR.2016.90' }
  ]

  it('uses the same three lanes and twenty progress steps as the other batches', () => {
    expect(CITATION_REFRESH_LANES).toBe(3)
    expect(CITATION_REFRESH_MAX_DOCUMENTS).toBeGreaterThan(0)
    expect(read('electron/main/citationRefresh.ts')).toContain('BATCH_PROGRESS_STEPS')
    expect(read('electron/main/citationRefresh.ts')).toContain('CITATION_REFRESH_LANES')
  })

  it('asks only about DOI-bearing papers with an unanswered source slot', () => {
    expect(citationRefreshTargets(documents, {})).toEqual([
      { documentId: 'with-doi', doi: '10.1038/nature14539', missingSources: CITATION_COUNT_SOURCES },
      {
        documentId: 'also-with-doi', doi: '10.1109/CVPR.2016.90',
        missingSources: CITATION_COUNT_SOURCES
      }
    ])
    const all = {
      'with-doi': {
        crossref: entry(21), openalex: entry(25, 'openalex'),
        'semantic-scholar': entry(29, 'semantic-scholar')
      }
    }
    expect(citationRefreshTargets(documents, all)).toEqual([
      {
        documentId: 'also-with-doi', doi: '10.1109/CVPR.2016.90',
        missingSources: CITATION_COUNT_SOURCES
      }
    ])
  })

  it('a partly answered row asks only the missing sources, never overwrites an answer', () => {
    expect(citationRefreshTargets(documents, {
      'with-doi': { openalex: entry(25, 'openalex') }
    })[0]).toEqual({
      documentId: 'with-doi', doi: '10.1038/nature14539',
      missingSources: ['crossref', 'semantic-scholar']
    })
  })

  it('an empty row is not looked up and a fully answered library is a no-op', () => {
    expect(citationRefreshTargets([], {})).toEqual([])
    expect(citationRefreshTargets(documents, {
      'with-doi': {
        crossref: entry(1), openalex: entry(2, 'openalex'),
        'semantic-scholar': entry(3, 'semantic-scholar')
      },
      'also-with-doi': {
        crossref: entry(4), openalex: entry(5, 'openalex'),
        'semantic-scholar': entry(6, 'semantic-scholar')
      }
    })).toEqual([])
  })

  it('a library larger than the ceiling still yields a bounded run', () => {
    const large = Array.from({ length: CITATION_REFRESH_MAX_DOCUMENTS + 12 }, (_, i) => ({
      id: `doc-${i}`, doi: `10.1038/nature${i}`
    }))
    const targets = citationRefreshTargets(large, {})
    expect(targets).toHaveLength(CITATION_REFRESH_MAX_DOCUMENTS)
    expect(targets[targets.length - 1]?.documentId)
      .toBe(`doc-${CITATION_REFRESH_MAX_DOCUMENTS - 1}`)
  })

  it('the plan is pure: it does not import a window, a clock or a network client', () => {
    const src = read('shared/citationRefreshPlan.ts')
    expect(src).not.toContain("from 'electron'")
    expect(src).not.toContain('fetch(')
    expect(src).not.toContain('dataDir')
  })
})

describe('the wiring that keeps the counts local', () => {
  it('lookup declares the Crossref field and keeps it out of fromCrossref', () => {
    const src = read('electron/main/lookup.ts')
    expect(src).toContain("'is-referenced-by-count'?: number")
    expect(src).toContain('citationCountOf(it: CrItem)')
    expect(src).toContain('type,is-referenced-by-count&query.bibliographic=')
    expect(src).toContain('citationCount !== undefined ? { citationCount }')
  })

  it('meta:lookup records only its own document and pushes every accepted answer', () => {
    const src = read('electron/main/ipc/docs.ts')
    expect(src).toContain("candidates.find((c) => c.from === 'crossref-doi')")
    expect(src).toContain('fetchAnonymousCitationCounts(cachedDoi, fetchedAt)')
    expect(src).toContain('recordCitationCounts(answer.docId, answer.entries)')
    expect(src).toContain("getWin()?.webContents.send('citationCounts:changed', { docId: answer.docId, entries: recorded })")
    expect(src).toContain('const lookupFlights = createLookupFlights<MetaCandidate[]>()')
    expect(src).toContain('const key = lookupAnswerKey(docId, documentDoi(doc)?.id, doc.title, doc.year)')
    expect(src).toContain('lookupCounts.remember(key, { docId, entries: answers })')
    expect(src).toContain('await publishLookupCounts(lookupCounts.for(key))')
    expect(src).toContain('const candidates = await lookupFlights.answer(key, async () => {')
    expect(read('electron/main/ipc/index.ts')).toContain("registerCitationCountsIpc(launch.mode === 'desktop')")
  })

  it('the shared contract, preload and renderer agree on the two channels', () => {
    expect(read('src/global.d.ts')).toContain('loadCitationCounts: () => Promise<CitationCountsTable>')
    expect(read('src/global.d.ts')).toContain('onCitationCountsChanged:')
    expect(read('src/global.d.ts')).toContain('cb: (change: CitationCountsChanged) => void')
    expect(read('shared/types.ts')).toContain('| { changes: readonly CitationCountChange[] }')
    expect(read('electron/preload/index.ts')).toContain("ipcRenderer.invoke('citationCounts:load')")
    expect(read('electron/preload/index.ts')).toContain("ipcRenderer.on('citationCounts:changed', h)")
    expect(read('src/components/CatalogResults.tsx')).toContain('citationCounts={citationCountValues}')
    expect(read('src/lib/hooks/useCitationRefresh.ts')).toContain('countValuesCache.values(citationCounts)')
    expect(read('src/components/ReadingPane.tsx')).toContain('citationCounts={citationCounts[selected.id]}')
    expect(read('src/components/DetailsPanel.tsx')).toContain('CITATION_COUNT_SOURCES.map')
    expect(read('src/components/DetailsPanel.tsx')).toContain("t('被引次数')")
  })

  it('the refresh command has three channels, one progress stream and one stop', () => {
    const ipc = read('electron/main/ipc/citationCounts.ts')
    expect(ipc).toContain("ipcMain.handle('citationCounts:refresh'")
    expect(ipc).toContain("ipcMain.handle('citationCounts:refreshStop'")
    expect(ipc).toContain("webContents.send('citationCounts:progress', progress)")
    expect(ipc).toContain('refreshCitationCounts({')
    expect(ipc).toContain('stopCitationRefresh()')
    const contract = read('src/global.d.ts')
    expect(contract).toContain("refreshCitationCounts: (reason?: 'startup') => Promise<CitationRefreshResult>")
    expect(contract).toContain('stopCitationRefresh: () => Promise<{ ok: boolean }>')
    expect(contract).toContain('onCitationCountsRefreshProgress:')
    const preload = read('electron/preload/index.ts')
    expect(preload).toContain("ipcRenderer.invoke('citationCounts:refresh', reason)")
    expect(preload).toContain("ipcRenderer.invoke('citationCounts:refreshStop')")
    expect(preload).toContain("ipcRenderer.on('citationCounts:progress', h)")
    expect(preload).toContain("ipcRenderer.removeListener('citationCounts:progress', h)")
  })

  it('a press in 更多 and the command line enter the same main-process run', () => {
    const refresh = read('electron/main/citationRefresh.ts')
    expect(refresh).toContain('export function refreshCitationCounts(')
    expect(refresh).toContain('export function stopCitationRefresh()')
    expect(refresh).toContain('raceWithTimeout(')
    expect(refresh).toContain('recordCitationCountsBatch(')
    expect(refresh).toContain('createCitationCountWriteBatch(')
    expect(refresh).toContain('await writeBatch.flush()')
    expect(refresh).not.toContain('doc:patch')
    expect(read('electron/main/ipc/citationCounts.ts')).toContain("from '../citationRefresh'")
  })

  it('the window owns a bounded bar, a stop button and translated words for the run', () => {
    const app = readAppSource(read)
    expect(app).toContain('onCitationCountsRefreshProgress(')
    expect(app).toContain('offCountsProgress()')
    expect(app).toContain('window.api.refreshCitationCounts(reason)')
    expect(app).toContain("void refreshCitationCounts('startup')")
    expect(app).toContain('configHydrated && library.startupReady')
    expect(app).toContain('window.api.stopCitationRefresh()')
    expect(app).toContain("translator('正在补查被引次数 {done} / {total}…'")
    expect(app).toContain("translator('停下。已经记录的数字会保留')")
    const toolbar = read('src/components/Toolbar.tsx')
    expect(toolbar).toContain("t('刷新被引次数')")
    expect(toolbar).toContain('p.citationRefreshBusy')
    expect(toolbar).toContain('p.onRefreshCitationCounts')
    const dict = read('src/lib/i18n.ts')
    for (const key of [
      '刷新被引次数', '刷新中…', '正在补查被引次数…', '正在补查被引次数 {done} / {total}…',
      '停下。已经记录的数字会保留', '记录了 {n} 个来源的被引次数',
      '已停止，记录了 {n} 个来源的被引次数', '补查了 {done} 篇，{failed} 篇没查到',
      '刷新被引次数失败'
    ]) expect(dict, key).toContain(`'${key}'`)
  })
})
