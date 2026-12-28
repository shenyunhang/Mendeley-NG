/**
 * The forty-second pass: the six `{ error }` arms that still answered with an
 * unbounded `String(e)`, the Crossref/catalogue free-text fields that became
 * patches larger than the write door accepts, three injected capacities and
 * loop bounds that only checked finiteness, the canonical comparison's missing
 * breadth/byte valve, and two accessibility answers on focusable surfaces.
 *
 * Pure rules are exercised for real; the rest are source guards on the exact
 * wiring that the existing behaviour suites and the smoke run already drive.
 */
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

import { MAX_IPC_ERROR_TEXT, ipcErrorText } from '../shared/errorAnswer'
import { MAX_CLOUD_BODY_STRING } from '../shared/ipcInputCaps'
import {
  MAX_CANONICAL_KEYS,
  MAX_CANONICAL_TEXT,
  MAX_CANONICAL_WIDTH,
  mergeDocFields
} from '../shared/libraryReconcile'
import { MAX_ANSWER_CACHE_LIMIT, normalizedAnswerCacheLimit } from '../shared/workQueueCeiling'
import {
  FIND_TEXT_CACHE_CHARS,
  FIND_TEXT_CACHE_PAGES,
  BoundedPageTextCache,
  textRunChars
} from '../src/lib/pageTextCache'
import { MAX_SIZE_MEASURE_ATTEMPTS, SIZE_MEASURE_ATTEMPTS, measuredSizeBatch } from '../src/lib/measuredSizeBatch'
import { CITATION_WRITE_BATCH_SIZE, createCitationCountWriteBatch } from '../src/lib/citationCountBatch'
import { clampColWidth, MAX_PX, MIN_PX } from '../src/lib/columns'
import { translate } from '../src/lib/i18n'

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

/** A short slice around a wiring point, so a rewrite of the same file cannot
 *  keep a guard alive by repeating the literal somewhere far away. */
function around(src: string, anchor: string, after = 900): string {
  const at = src.indexOf(anchor)
  expect(at).toBeGreaterThanOrEqual(0)
  return src.slice(at, at + after)
}

describe('one bounded formatter for every authorization and download error arm', () => {
  it('keeps the Error: prefix and the 300-character ceiling', () => {
    expect(MAX_IPC_ERROR_TEXT).toBe(300)
    expect(ipcErrorText(new Error('boom'))).toBe('Error: boom')
    expect(ipcErrorText('x'.repeat(900))).toHaveLength(MAX_IPC_ERROR_TEXT)
    expect(ipcErrorText(undefined)).toBe('undefined')
  })

  it('the three authorization terminal answers use the shared formatter', () => {
    const auth = read('electron/main/auth.ts')
    expect(auth).toContain("import { ipcErrorText } from '../../shared/errorAnswer'")
    expect(auth).toContain('return { ok: false, error: ipcErrorText(e) }')
    expect(auth).toContain('void swap(code).then(finish).catch((e) => finish({ ok: false, error: ipcErrorText(e) }))')
    expect(auth).toContain('win.loadURL(authorizeUrl(id)).catch((e) => finish({ ok: false, error: ipcErrorText(e) }))')
    expect(auth).not.toContain('error: String(e)')
  })

  it('both pdf:download failure arms and runPdfDownload use it too', () => {
    const files = read('electron/main/ipc/files.ts')
    expect(files).toContain("import { ipcErrorText } from '../../../shared/errorAnswer'")
    const download = around(files, "ipcMain.handle('pdf:download'", 1900)
    expect(download).toContain('.catch((e) => ({ ok: false as const, error: ipcErrorText(e) }))')
    expect(download).toContain('ignoreFailure(FAILURE.settledAnswerTail, e)')
    expect(download).toContain('return { ok: false as const, error: ipcErrorText(e) }')
    expect(download.indexOf('.finally(')).toBeLessThan(
      download.indexOf('ignoreFailure(FAILURE.settledAnswerTail')
    )
    expect(around(files, 'const runPdfDownload = async (', 2800))
      .toContain('return { ok: false, error: ipcErrorText(e) }')
  })
})

describe('lookup free-text fields answer the same cap the write door reads', () => {
  it('the cap is the one isCloudPatchAllowed refuses', () => {
    expect(MAX_CLOUD_BODY_STRING).toBe(256 * 1024)
    expect(MAX_CANONICAL_TEXT).toBe(MAX_CLOUD_BODY_STRING)
  })

  it('cloudText is wired into every Crossref field without changing the array door', () => {
    const lookup = read('electron/main/lookup.ts')
    expect(lookup).toContain("import { MAX_CLOUD_BODY_ARRAY } from '../../shared/ipcInputCaps'")
    expect(lookup).toContain("import { isWithinLength, MAX_CLOUD_BODY_STRING } from '../../shared/ipcInputCaps'")
    expect(lookup).toContain('function cloudText(value: unknown): string | undefined')
    expect(lookup).toContain('isWithinLength(value, MAX_CLOUD_BODY_STRING)')
    expect((lookup.match(/\.slice\(0, MAX_CLOUD_BODY_ARRAY\)/g) ?? [])).toHaveLength(2)
    const crossref = around(lookup, 'function fromCrossref(', 1900)
    for (const line of [
      'const title = cloudText(it.title?.[0])',
      'const source = cloudText(it[\'container-title\']?.[0])',
      'const publisher = cloudText(it.publisher)',
      'const volume = cloudText(it.volume)',
      'const issue = cloudText(it.issue)',
      'const pages = cloudText(it.page)',
      'const url = cloudText(it.URL)',
      'const doi = cloudId(it.DOI)',
      '...(title ? { title } : {})',
      '...(doi ? { identifiers: { doi } } : {})'
    ]) expect(crossref).toContain(line)
    expect(crossref).not.toContain('{ title: it.title[0] }')
    expect(lookup).toContain('isWithinLength(value, MAX_CLOUD_ID_LENGTH)')
  })

  it('the catalogue arm gates its title, source and link at the same door', () => {
    const catalog = around(read('electron/main/lookup.ts'), 'async function catalogByDoi(', 2200)
    expect(catalog).toContain('const title = cloudText(it.title)')
    expect(catalog).toContain('if (!title) continue')
    expect(catalog).toContain('const source = cloudText(it.source)')
    expect(catalog).toContain('const url = cloudText(it.link)')
    expect(catalog).toContain('...(source ? { source } : {})')
    expect(catalog).toContain('...(url ? { url } : {})')
    expect(catalog).toContain('const identifiers = cleanIdentifiers(it.identifiers)')
    expect(catalog).toContain('for (const it of (j ?? []).slice(0, MAX_CATALOG_ITEMS))')
    expect(catalog).not.toContain('title: it.title')
  })
})

describe('injected capacities and loop bounds get a named ceiling', () => {
  it('the page-text LRU stays bounded for finite-but-absurd injections', () => {
    const runs = (n: number) => [{ str: 'x'.repeat(n) }]
    expect(FIND_TEXT_CACHE_PAGES).toBe(64)
    expect(FIND_TEXT_CACHE_CHARS).toBe(2_000_000)
    const small = new BoundedPageTextCache<{ str: string }[]>(textRunChars, 3, 20)
    for (let p = 1; p <= 9; p++) small.set(p, runs(5))
    expect(small.size).toBe(3)
    const absurd = new BoundedPageTextCache<{ str: string }[]>(textRunChars, 1e9, Number.POSITIVE_INFINITY)
    for (let p = 1; p <= MAX_ANSWER_CACHE_LIMIT + 20; p++) absurd.set(p, runs(1))
    expect(absurd.size).toBe(MAX_ANSWER_CACHE_LIMIT)
    expect(absurd.charCount).toBeLessThanOrEqual(FIND_TEXT_CACHE_CHARS)
    const nan = new BoundedPageTextCache<{ str: string }[]>(textRunChars, Number.NaN, Number.NaN)
    nan.set(1, runs(3_000_000))
    expect(nan.size).toBe(0)
    expect(normalizedAnswerCacheLimit(1e9, FIND_TEXT_CACHE_PAGES, 1)).toBe(MAX_ANSWER_CACHE_LIMIT)
  })

  it('the measurement retry loop cannot outlive its second chance', async () => {
    expect(SIZE_MEASURE_ATTEMPTS).toBe(2)
    expect(MAX_SIZE_MEASURE_ATTEMPTS).toBe(4)
    const measure = async () => null
    let calls = 0
    await measuredSizeBatch([1, 2], async (n) => {
      calls += 1
      return measure() as Promise<null>
    }, () => true, 1e9)
    expect(calls).toBe(2 * MAX_SIZE_MEASURE_ATTEMPTS)
    const src = read('src/lib/measuredSizeBatch.ts')
    expect(src).toContain('Math.min(MAX_SIZE_MEASURE_ATTEMPTS, Math.max(1, Math.floor(attempts)))')
  })

  it('an oversize citation batch threshold still drains the pending rows', async () => {
    expect(CITATION_WRITE_BATCH_SIZE).toBe(24)
    const drained: number[] = []
    const batch = createCitationCountWriteBatch(async (rows) => {
      drained.push(rows.length)
    }, 1e9)
    for (let i = 0; i <= MAX_ANSWER_CACHE_LIMIT; i++) {
      await batch.add('d' + i, [{ count: 1, source: 'crossref', doi: 'x', fetchedAt: '' }] as never)
    }
    expect(batch.drains()).toBe(1)
    expect(drained[0]).toBe(MAX_ANSWER_CACHE_LIMIT)
    expect(read('src/lib/citationCountBatch.ts'))
      .toContain('normalizedAnswerCacheLimit(size, CITATION_WRITE_BATCH_SIZE, 1)')
  })
})

describe('the canonical comparison refuses wide values the way it refuses deep ones', () => {
  it('the three ceilings are the write-body ceilings', () => {
    expect(MAX_CANONICAL_WIDTH).toBe(1024)
    expect(MAX_CANONICAL_KEYS).toBe(128)
    expect(MAX_CANONICAL_TEXT).toBe(MAX_CLOUD_BODY_STRING)
    const src = read('shared/libraryReconcile.ts')
    expect(src).toContain('if (v.length > MAX_CANONICAL_WIDTH)')
    expect(src).toContain('if (Object.keys(o).length > MAX_CANONICAL_KEYS)')
    expect(src).toContain('if (out.length > MAX_CANONICAL_TEXT)')
    expect(src).toContain('canonicalWidthRefusals')
    expect(src).toContain('canonical(o[k], depth + 1)')
  })

  it('a small value still compares equal by structure', () => {
    type Doc = { id: string; blob?: number[] }
    const base: Doc = { id: '1', blob: [1, 2] }
    const ours: Doc = { id: '1' }
    const theirs: Doc = { id: '1', blob: [1, 2] }
    expect(mergeDocFields(base, ours, theirs).blob).toBeUndefined()
  })

  it('a refused wide value takes the conservative changed path', () => {
    type Doc = { id: string; blob?: number[] }
    const wide = Array.from({ length: MAX_CANONICAL_WIDTH + 1 }, (_, i) => i)
    const base: Doc = { id: '1', blob: wide }
    const ours: Doc = { id: '1' }
    const theirs: Doc = { id: '1', blob: wide.slice() }
    expect(mergeDocFields(base, ours, theirs).blob).toBe(theirs.blob)
  })
})

describe('focusable surfaces announce a legal, named answer', () => {
  it('the column grip announces the same clamped width the grid paints', () => {
    const table = read('src/components/DocTable.tsx')
    expect(table).toContain('clampColWidth(c, colWidths?.[c.key] ?? MIN_PX)')
    expect(table).toContain('aria-valuemin={c.min ?? MIN_PX}')
    expect(table).toContain('aria-valuemax={MAX_PX}')
    expect(clampColWidth({ key: 'title', min: 80 } as never, 1e9)).toBe(MAX_PX)
    expect(clampColWidth({ key: 'title', min: 80 } as never, -5)).toBe(80)
    expect(clampColWidth({ key: 'title' } as never, Number.NaN)).toBe(MIN_PX)
  })

  it('the PDF reading pane names itself in both interface languages', () => {
    const viewer = read('src/components/PdfViewer.tsx')
    expect(viewer).toContain('aria-keyshortcuts={paneAccessibleKeys(continuous)}')
    expect(around(viewer, 'className="pdf-pane"', 260)).toContain('aria-label={t(\'PDF 阅读区\')}')
    expect(around(viewer, 'className="pdf-pane"', 260)).toContain('role="group"')
    expect(translate('zh', 'PDF 阅读区')).toBe('PDF 阅读区')
    expect(translate('en', 'PDF 阅读区')).toBe('PDF reading area')
  })
})
