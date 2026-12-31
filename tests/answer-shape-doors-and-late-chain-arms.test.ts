import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

/**
 * One round of answer-shape doors and late-chain arms.
 *
 * A bounded byte read is not an array: `JSON.parse` of a legal 200 answers
 * `unknown`, and the modules that immediately call `.slice`, `.every` or
 * `.map` on it turn a malformed cloud answer into a TypeError in an IPC
 * handler that has no catch. The other half is the tail of chains that were
 * already bounded: a joiner past the queue ceiling, a synchronous scan
 * without the async doorway's cap, a polling loop whose deadline cannot
 * interrupt one `executeJavaScript`, and a long field before a short name.
 *
 * Network, electron and pdf.js are replaced; the pure rules are exercised
 * with injected answers, and the wiring is pinned with source-level guards.
 */
const stub = vi.hoisted(() => ({
  dataDir: vi.fn(() => ''),
  snapshot: vi.fn(),
  currentLibrarySnapshot: vi.fn(),
  loadLibrarySnapshot: vi.fn()
}))

vi.mock('electron', () => ({
  app: { getAppPath: () => '', getPath: () => '', getVersion: () => '1.0.0', isPackaged: true }
}))
vi.mock('pdfjs-dist/legacy/build/pdf.mjs', () => ({
  GlobalWorkerOptions: { workerSrc: '' },
  getDocument: vi.fn()
}))
vi.mock('../electron/main/store', () => ({
  dataDir: stub.dataDir,
  currentLibrarySnapshot: stub.currentLibrarySnapshot,
  loadLibrarySnapshot: stub.loadLibrarySnapshot,
  loadLibrarySnapshotAsync: () => stub.snapshot()
}))

import { collectPaged, PagedCollectShapeError } from '../shared/paged'
import { collectFileDocumentIds } from '../shared/filePages'
import { MAX_CLOUD_BODY_STRING, MAX_SEARCH_QUERY } from '../shared/ipcInputCaps'
import { raceWithTimeout } from '../src/lib/ipcTimeout'
import { pdfNameFor } from '../electron/main/pdfname'
import { resolveIdentifier } from '../electron/main/lookup'

const ROOT = path.join(__dirname, '..')
const read = (p: string): string =>
  fs.readFileSync(path.join(ROOT, p), 'utf-8').replace(/\r\n/g, '\n')

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'shape-doors-'))
let refs!: typeof import('../electron/main/refsindex')
let counts!: typeof import('../electron/main/citationCounts')
let refresh!: typeof import('../electron/main/citationRefresh')

beforeAll(async () => {
  stub.dataDir.mockReturnValue(dir)
  stub.snapshot.mockResolvedValue({ docs: [], folders: [] })
  refs = await import('../electron/main/refsindex')
  counts = await import('../electron/main/citationCounts')
  refresh = await import('../electron/main/citationRefresh')
})

/** A response-like double with no stream: readBoundedResponseJson uses the
 *  `json()` fallback, and readBoundedResponseText the `text()` fallback. */
const answer = (value: unknown) => ({
  ok: true,
  json: async () => value,
  text: async () => ''
})
const fetchByUrl = (byUrl: (url: string) => unknown) =>
  vi.stubGlobal('fetch', async (url: string) => answer(byUrl(url)))

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('a paged cloud answer has to be a page of rows', () => {
  it('names the shape failure instead of throwing a TypeError', async () => {
    await expect(collectPaged(async () => ({ length: 3 } as never), 200, 4))
      .rejects.toBeInstanceOf(PagedCollectShapeError)
    await expect(collectPaged(async () => ('[]' as never), 200, 4))
      .rejects.toMatchObject({ name: 'PagedCollectShapeError' })
    expect(new PagedCollectShapeError().message).toContain('not a page of rows')
  })

  it.each([
    { page: false }, { page: 0 }, { page: '' }, { page: { length: 0 } },
    { page: [null] }, { page: [{ id: 'valid' }, null] }, { page: [[]] }, { page: ['row'] }
  ])('rejects malformed second page $page rather than returning a partial catalogue', async ({ page }) => {
    const fetchPage = async (marker?: string) => marker
      ? page as never
      : [{ id: 'first', document_id: 'paper' }]
    const progress = vi.fn()
    const observe = vi.fn()
    await expect(collectPaged(fetchPage, 1, 3, progress, {}, observe)).rejects.toBeInstanceOf(PagedCollectShapeError)
    expect(progress.mock.calls).toEqual([[1]])
    expect(observe.mock.calls).toEqual([[[{ id: 'first', document_id: 'paper' }]]])
    await expect(collectFileDocumentIds(fetchPage, 1, 3)).rejects.toBeInstanceOf(PagedCollectShapeError)
  })

  it('keeps the empty and absent page answers unchanged', async () => {
    await expect(collectPaged(async () => [], 200, 4)).resolves.toEqual([])
    await expect(collectPaged(async () => null, 200, 4)).resolves.toEqual([])
    await expect(collectPaged(async () => [{ id: 'a' }], 200, 4)).resolves.toEqual([{ id: 'a' }])
  })

  it('refuses a shaped answer before the observer fills the id Set', async () => {
    await expect(collectFileDocumentIds(async () => ({ 0: { document_id: 'a' } } as never), 200, 4))
      .rejects.toBeInstanceOf(PagedCollectShapeError)
    const ids = await collectFileDocumentIds(
      async (marker) => marker ? [] : [{ id: 'f', document_id: 'a' }], 200, 4
    )
    expect([...ids]).toEqual(['a'])
  })

  it('keeps the door at the shared walk and its observer', () => {
    const walk = read('shared/paged.ts')
    const shape = walk.indexOf('if (!Array.isArray(rows)) throw new PagedCollectShapeError()')
    expect(shape).toBeGreaterThan(-1)
    expect(shape).toBeLessThan(walk.indexOf('if (rows.length === 0) break'))
    expect(walk.indexOf('observePage?.(rows)')).toBeGreaterThan(walk.indexOf('Array.isArray(row)'))
    expect(read('shared/filePages.ts')).toContain('collectPaged<FilePageRow>(fetchPage, limit, maxPages, undefined, options, observe)')
    expect(read('shared/paged.ts').indexOf('export class PagedCollectShapeError'))
      .toBeLessThan(read('shared/paged.ts').indexOf('export class PagedCollectOverflowError'))
  })
})

describe('metadata lookups answer no candidates for a shaped answer', () => {
  it('a catalogue 200 that is an object does not reach .slice', async () => {
    fetchByUrl((url) => url.includes('/catalog?') ? {} : {})
    await expect(resolveIdentifier('10.1234/x', 'tok')).resolves.toEqual([])
  })

  it('a /works message.items object does not discard the arXiv lane', async () => {
    fetchByUrl((url) => url.includes('api.crossref.org/works?')
      ? { message: { items: { 0: { title: ['Some paper title'] } } } }
      : '')
    await expect(resolveIdentifier('Some paper title')).resolves.toEqual([])
  })

  it('a single-work author object is an absent author list', async () => {
    fetchByUrl((url) => url.includes('/catalog?')
      ? []
      : { message: { title: ['T'], author: { 0: { family: 'Doe' } } } })
    const got = await resolveIdentifier('10.1234/x', 'tok')
    expect(got).toHaveLength(1)
    expect(got[0]!.patch.authors).toBeUndefined()
  })

  it('a catalogue authors string is an absent author list', async () => {
    fetchByUrl((url) => url.includes('/catalog?')
      ? [{ title: 'T', authors: 'Doe' }]
      : {})
    const got = await resolveIdentifier('10.1234/x', 'tok')
    expect(got).toHaveLength(1)
    expect(got[0]!.patch.authors).toBeUndefined()
  })

  it('all four array doors are on the answer side of the ceiling', () => {
    const src = read('electron/main/lookup.ts')
    expect(src).toContain('if (!Array.isArray(j)) return []')
    expect(src).toContain('if (j?.message && !Array.isArray(j.message.items)) return []')
    expect(src).toContain('const authors = (Array.isArray(it.author) ? it.author : [])')
    expect(src).toContain('...(Array.isArray(it.authors) && it.authors.length')
    expect((src.match(/\.slice\(0, MAX_CLOUD_BODY_ARRAY\)/g) ?? [])).toHaveLength(2)
    expect(src).toContain('for (const it of (j?.message?.items ?? []).slice(0, MAX_CROSSREF_ITEMS))')
    expect(src).toContain('for (const it of (j ?? []).slice(0, MAX_CATALOG_ITEMS))')
  })
})

describe('the synchronous scan owns the same query cap as the async doorway', () => {
  it('a query past MAX_SEARCH_QUERY answers no hits without yielding', () => {
    const long = 'x'.repeat(MAX_SEARCH_QUERY + 1)
    const it = refs.searchRefsSteps(long)
    expect(it.next()).toMatchObject({ done: true, value: [] })
    expect(refs.searchRefs(long)).toEqual([])
    expect(refs.searchRefs('x'.repeat(MAX_SEARCH_QUERY))).toEqual([])
  })

  it('the cap is inside the generator, not only in searchRefsAsync', () => {
    const src = read('electron/main/refsindex.ts')
    const body = src.slice(src.indexOf('export function* searchRefsSteps'), src.indexOf('let searchGeneration'))
    expect(body.indexOf('if (!isWithinLength(query, MAX_SEARCH_QUERY)) return []'))
      .toBeLessThan(body.indexOf('const needle = normaliseQuery(query)'))
  })
})

describe('the write batch, the name and the demo probe stay bounded', () => {
  it('an unusable citation-count batch is empty, not a TypeError', async () => {
    await expect(counts.recordCitationCountsBatch({} as never)).resolves.toEqual(new Map())
    await expect(counts.recordCitationCountsBatch([
      { docId: 'a', entries: {} }
    ] as never)).resolves.toEqual(new Map())
    const src = read('electron/main/citationCounts.ts')
    expect(src).toContain('if (!Array.isArray(rows)) return accepted')
    expect(src).toContain('if (!Array.isArray(row.entries)) continue')
    expect(src).toContain('.slice(0, MAX_CITATION_COUNTS_BATCH)')
  })

  it('a multi-megabyte title costs one bounded pass before the 150-char name', () => {
    const long = 'a'.repeat(MAX_CLOUD_BODY_STRING + 4096)
    const capped = long.slice(0, MAX_CLOUD_BODY_STRING)
    const doc = (title: string) => ({ id: 'doc-1', title })
    expect(pdfNameFor(doc(long), undefined, '{title}'))
      .toBe(pdfNameFor(doc(capped), undefined, '{title}'))
    expect(pdfNameFor(doc(long), undefined, '{title}').length).toBe(154)
    expect(read('electron/main/pdfname.ts')).toContain("(s || '').slice(0, MAX_CLOUD_BODY_STRING)")
  })

  it('a probe that never settles rejects instead of hanging the polling loop', async () => {
    await expect(raceWithTimeout(new Promise(() => {}), 5, () => new Error('demo probe clock')))
      .rejects.toThrow('demo probe clock')
    const demo = read('electron/main/demo.ts')
    expect(demo).toContain('raceWithTimeout(')
    expect(demo).toContain('Math.max(1, end - Date.now())')
    expect(demo).toContain(".slice(0, 400)`).catch(() => '')")
    expect(demo.indexOf('const probe = (script: string)')).toBeLessThan(demo.indexOf('if (await probe(body)) return'))
  })
})

describe('a joiner past the queue ceiling is refused by name', () => {
  it('the 25th join rejects instead of answering a success with no sinks', async () => {
    let release!: (v: unknown) => void
    const gate = new Promise((resolve) => { release = resolve })
    stub.snapshot.mockReturnValueOnce(gate)
    const first = refresh.refreshCitationCounts({})
    // One starter plus 23 joiners fills the 24-slot sink ceiling; the next
    // press is the first refusal.
    const joined = Array.from({ length: 23 }, () => refresh.refreshCitationCounts({}))
    await expect(refresh.refreshCitationCounts({}))
      .rejects.toThrow('citation-count-refresh queue is full')
    release({ docs: [], folders: [] })
    await expect(first).resolves.toMatchObject({ done: 0, total: 0, recorded: 0 })
    await Promise.all(joined)
  })

  it('the refusal keeps the pinned queue wording and the one import line', () => {
    const src = read('electron/main/citationRefresh.ts')
    expect(src).toContain('DEFAULT_WORK_QUEUE_LIMIT, queueAtCeiling')
    expect(src).toContain('if (!queueAtCeiling(activeRefresh.sinks.length, DEFAULT_WORK_QUEUE_LIMIT))')
    expect(src).toContain("queueOverflowError('citation-count-refresh')")
    expect(src.indexOf("queueOverflowError('citation-count-refresh')"))
      .toBeLessThan(src.indexOf('return activeRefresh.promise'))
  })
})

describe('the clipped title and the abstract stay inside their panels', () => {
  it('the update card offers the whole title to pointer and touch', () => {
    const src = read('src/components/UpdatePrompt.tsx')
    expect(src).toContain('title={titleLine}')
    expect(src).toContain('{titleLine}')
    expect(src).toContain('aria-labelledby="update-prompt-title"')
    expect(src).not.toContain('aria-live=')
  })

  it('the trash abstract wraps unbreakable tokens inside a bounded room', () => {
    const css = read('src/styles/tree-actions.css')
    const rule = css.slice(css.indexOf('.trash-doc-abs {')).split('}')[0]!
    expect(rule).toContain('overflow-wrap: anywhere')
    expect(rule).toContain('max-height: 260px')
    expect(rule).toContain('overflow: auto')
    expect(css.slice(css.indexOf('.trash-doc-title {')).split('}')[0]!)
      .toContain('overflow-wrap: anywhere')
  })
})
