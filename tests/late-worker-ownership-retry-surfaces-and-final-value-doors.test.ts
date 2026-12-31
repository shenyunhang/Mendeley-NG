/**
 * The last arms of four groups that already had a rule elsewhere:
 * pdf.js worker ownership on a timed-out open, the references retry's
 * answer surface, the renderer's value doors on a cross-process push, and
 * the two publish-gate rooms. Behaviour first, then the source-string
 * anchors the rest of the suite relies on. No Electron, no DOM, no clock
 * beyond the injected ones.
 */
import { readAppSource } from './appSource'
import fs from 'node:fs'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { PdfIndexTask } from '../electron/main/pdfIndexTask'
import { FAILURE, failureCounts, resetFailureCounts } from '../shared/failures'
import {
  applyCitationCountChanges, citationCountChanges
} from '../shared/citationCountsChanged'
import { MAX_CITATION_ENTRIES_PER_ROW, mergeCitationCountTable } from '../shared/citationCountsTable'
import { collectFileDocumentIds, type FilePageRow } from '../shared/filePages'
import type {
  CitationCountChange, CitationCountEntry, CitationCountSource, CitationCountsChanged,
  CitationCountsTable
} from '../shared/types'

const ROOT = path.join(__dirname, '..')
const read = (p: string): string =>
  fs.readFileSync(path.join(ROOT, p), 'utf-8').replace(/\r\n/g, '\n')

const entry = (
  source: CitationCountSource,
  count: number,
  fetchedAt = '2026-12-31T01:00:00.000Z'
): CitationCountEntry => ({ source, count, doi: '10.1038/nature14539', fetchedAt })

const change = (docId: string, ...entries: CitationCountEntry[]): CitationCountChange =>
  ({ docId, entries })

const CLOCK_OFF = { timeoutMs: Infinity }

interface FakeDoc { destroy(): Promise<void> }
const pending = (): { promise: Promise<FakeDoc>, finish: (doc: FakeDoc) => void } => {
  let finish!: (doc: FakeDoc) => void
  const promise = new Promise<FakeDoc>((resolve) => { finish = resolve })
  return { promise, finish }
}

afterEach(() => {
  vi.useRealTimers()
  resetFailureCounts()
})

describe('one owner per indexed file, including a document that opens late', () => {
  it('destroys the opened document once on the normal path', async () => {
    const destroy = vi.fn(async () => {})
    const { promise, finish } = pending()
    const task = new PdfIndexTask()
    const open = task.open<FakeDoc>({ promise, destroy })
    finish({ destroy })
    await expect(open).resolves.toHaveProperty('destroy')
    await task.release()
    expect(destroy).toHaveBeenCalledTimes(1)
  })

  it('destroys a document that resolves after the timeout arm retired the owner', async () => {
    const taskDestroy = vi.fn(async () => {})
    const docDestroy = vi.fn(async () => {})
    const { promise, finish } = pending()
    const task = new PdfIndexTask()
    const open = task.open<FakeDoc>({ promise, destroy: taskDestroy })
    await task.release(true)
    expect(taskDestroy).toHaveBeenCalledTimes(1)
    finish({ destroy: docDestroy })
    await expect(open).rejects.toThrow('timed out')
    expect(docDestroy).toHaveBeenCalledTimes(1)
    // `finally` must not release the same worker a second time.
    await task.release()
    expect(taskDestroy).toHaveBeenCalledTimes(1)
    expect(docDestroy).toHaveBeenCalledTimes(1)
  })

  it('a destroy that never settles cannot hold the index queue open', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const destroy = vi.fn(() => new Promise<void>(() => {}))
    const task = new PdfIndexTask()
    const { promise, finish } = pending()
    const open = task.open<FakeDoc>({ promise, destroy })
    finish({ destroy })
    await open
    const release = task.release()
    await vi.advanceTimersByTimeAsync(20_000)
    await expect(release).resolves.toBeUndefined()
    expect(failureCounts()).toEqual({
      [FAILURE.workerCleanup]: { ignored: 1, reported: 0 }
    })
  })

  it('both cleanup arms stay named and the clock is declared once', () => {
    const src = read('electron/main/pdfIndexTask.ts')
    expect(src).toContain('const RELEASE_TIMEOUT_MS = 20_000')
    expect((src.match(/const RELEASE_TIMEOUT_MS/g) ?? [])).toHaveLength(1)
    expect(src).toContain('ignoreFailure(FAILURE.workerCleanup, e)')
    expect(src).toContain('ignoreFailure(FAILURE.workerCleanupTimedOut, e)')
    expect(src.indexOf('await this.dispose(doc, true)'))
      .toBeLessThan(src.indexOf("throw new Error('timed out')"))
    expect(src).not.toContain('catch(() => undefined)')
  })
})

describe('the references retry owns one answer and one visit', () => {
  it('claims synchronously, reads the surface, and releases from finally', () => {
    const app = readAppSource(read)
    const retry = app.slice(app.indexOf('const retryRefs ='), app.indexOf('useEffect(() => window.api.onRefsProgress'))
    expect(retry).toContain('if (!refsRetryClaim.current.claim()) return')
    expect(retry).toContain('const from = refsAnswerScope.current.read()')
    expect((retry.match(/mayReport\(from\)/g) ?? [])).toHaveLength(2)
    expect(retry).not.toContain("scopeRef.current !== 'references'")
    expect(retry.indexOf('const from = refsAnswerScope.current.read()'))
      .toBeLessThan(retry.indexOf('void readRefsStatus()'))
    const tail = retry.slice(retry.indexOf('}).finally(() => {'))
    expect(tail).toContain('refsRetryClaim.current.release()')
  })

  it('all four claims are declared exactly once', () => {
    const app = readAppSource(read)
    expect(app).toContain("import { createPressClaim } from '../pressClaim'")
    for (const name of ['refsStopClaim', 'refsRetryClaim', 'renameStopClaim', 'citationStopClaim']) {
      expect((app.match(new RegExp(`const ${name} = useRef\\(createPressClaim\\(\\)\\)`, 'g')) ?? []))
        .toHaveLength(1)
      expect(app).toContain(`${name}.current.release()`)
    }
    const cancel = app.slice(app.indexOf('const cancelRefsBuild ='), app.indexOf('const retryRefs ='))
    expect((cancel.match(/mayReport\(from\)/g) ?? [])).toHaveLength(3)
  })
})

describe('the renderer refuses a shaped answer at the IPC boundary', () => {
  it('null, scalars and arrays answer no changes instead of throwing', () => {
    for (const bad of [null, undefined, 0, 'x', true, []]) {
      expect(citationCountChanges(bad as unknown as CitationCountsChanged)).toEqual([])
      expect(applyCitationCountChanges({}, bad as unknown as CitationCountsChanged)).toEqual({})
    }
    expect(citationCountChanges(change('a', entry('crossref', 1))))
      .toEqual([change('a', entry('crossref', 1))])
  })

  it('a malformed entry is not a candidate for a table slot', () => {
    const table: CitationCountsTable = { a: { crossref: entry('crossref', 7) } }
    for (const bad of [null, undefined, 'x', 0, [], { source: 7 }, { source: '' }]) {
      expect(mergeCitationCountTable(table, 'a', [bad] as never)).toBe(table)
    }
  })

  it('a prototype-mutating or oversized source is refused', () => {
    const table: CitationCountsTable = {}
    const proto = { ...entry('crossref', 4), source: '__proto__' } as unknown as CitationCountEntry
    const long = { ...entry('crossref', 4), source: 's'.repeat(5000) } as unknown as CitationCountEntry
    expect(mergeCitationCountTable(table, 'a', [proto, long])).toBe(table)
    expect(Object.keys(table)).toEqual([])
    expect(Object.getPrototypeOf(table)).toBe(Object.prototype)
  })

  it('counts outside the disk domain never reach the column', () => {
    for (const count of [NaN, Infinity, -1, 1.5, 1e13]) {
      const table: CitationCountsTable = {}
      expect(mergeCitationCountTable(table, 'a', [{ ...entry('crossref', 1), count }])).toBe(table)
    }
    const table: CitationCountsTable = {}
    expect(mergeCitationCountTable(table, 'a', [entry('crossref', 42)]).a?.crossref?.count).toBe(42)
  })

  it('the ordinary per-paper walk and the 32-entry room are unchanged', () => {
    const table: CitationCountsTable = { a: { crossref: entry('crossref', 7) } }
    const payload: CitationCountsChanged = { changes: [change('a', entry('openalex', 4))] }
    const reference = citationCountChanges(payload)
      .reduce((t, c) => mergeCitationCountTable(t, c.docId, c.entries), table)
    expect(applyCitationCountChanges(table, payload)).toEqual(reference)
    const many = Array.from({ length: 40 }, (_, i) => entry(`s${i}` as CitationCountSource, i))
    expect(Object.keys(mergeCitationCountTable({}, 'a', many).a ?? {}))
      .toHaveLength(MAX_CITATION_ENTRIES_PER_ROW)
  })

  it('the doors sit before the state-changing reads', () => {
    const changed = read('shared/citationCountsChanged.ts')
    expect(changed.indexOf("if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return []"))
      .toBeLessThan(changed.indexOf("if ('changes' in payload)"))
    const table = read('shared/citationCountsTable.ts')
    expect(table.indexOf('if (!usableEntry(entry)) continue'))
      .toBeLessThan(table.indexOf('if (sameCitationCountEntry(row[entry.source], entry)) continue'))
  })
})

describe('file associations observe only rows the walk will accept', () => {
  it('a row whose own file id is outside the cloud-id domain is not a fact', async () => {
    const page: FilePageRow[] = [
      { id: '../files/other', document_id: 'kept' },
      { id: 'f2', document_id: 'honest' }
    ]
    const ids = await collectFileDocumentIds(async () => page, 2, 1, CLOCK_OFF)
    expect([...ids]).toEqual(['honest'])
  })

  it('a row outside the cloud-answer domain is not a fact either', async () => {
    const page = [
      { id: 'f1', document_id: 'kept', blob: 'x'.repeat(300_000) },
      { id: 'f2', document_id: 'honest' }
    ] as unknown as FilePageRow[]
    const ids = await collectFileDocumentIds(async () => page, 2, 1, CLOCK_OFF)
    expect([...ids]).toEqual(['honest'])
  })

  it('duplicate file ids are still observed before the walk stops', async () => {
    const ids = await collectFileDocumentIds(async () => [
      { id: 'f1', document_id: 'd1' },
      { id: 'f1', document_id: 'd2' }
    ], 2, 1, CLOCK_OFF)
    expect([...ids].sort()).toEqual(['d1', 'd2'])
  })

  it('both observer doors precede the Set insertion', () => {
    const src = read('shared/filePages.ts')
    expect(src).toContain('import { isCloudIdAllowed }')
    expect(src).toContain('if (!isCloudAnswerAllowed(row)) continue')
    expect(src).toContain('if (row.id && !isCloudIdAllowed(row.id)) continue')
    expect(src.indexOf('if (!isCloudAnswerAllowed(row)) continue'))
      .toBeLessThan(src.indexOf('ids.add(row.document_id)'))
    expect(src.indexOf('if (!isCloudIdAllowed(row.document_id)) continue'))
      .toBeLessThan(src.indexOf('ids.add(row.document_id)'))
  })
})

describe('both publish gates bound what they read and print', () => {
  it('the renderer asset chain has a count room, an html room and the chain clock', () => {
    const src = read('scripts/verify-build.mjs')
    expect(src).toContain('const MAX_VERIFY_BUILD_REFERENCES = 64')
    expect(src).toContain('const MAX_VERIFY_BUILD_HTML_CHARS = 4 * 1024 * 1024')
    expect(src).toContain('if (references.length > MAX_VERIFY_BUILD_REFERENCES)')
    expect(src.indexOf('if (html.length > MAX_VERIFY_BUILD_HTML_CHARS)'))
      .toBeLessThan(src.indexOf('const references ='))
    const loop = src.slice(src.indexOf('for (const ref of references)'))
    expect(loop.indexOf('if (Date.now() >= chainDeadline) fail('))
      .toBeLessThan(loop.indexOf('fs.readFileSync(file)'))
    expect((src.match(/timeout: 30000/g) ?? [])).toHaveLength(2)
  })

  it('the blockmap coverage sum asks the numeric domain before accumulating', () => {
    const src = read('scripts/verify-update-manifest.mjs')
    expect(src).toContain('const coveredBytes = (blockmap, label) => {')
    expect((src.match(/coveredBytes\(blockmap,/g) ?? [])).toHaveLength(2)
    expect(src).toContain('if (!Number.isSafeInteger(size) || size <= 0 || size > BLOCK_SIZE)')
    expect(src.indexOf('covered += size'))
      .toBeGreaterThan(src.indexOf('const coveredBytes ='))
    expect(src.indexOf('if (!Number.isSafeInteger(covered))'))
      .toBeGreaterThan(src.indexOf('covered += size'))
    expect(src).toContain('Blockmap size mismatch:')
    expect(src).not.toContain('part.sizes.reduce(')
  })
})
