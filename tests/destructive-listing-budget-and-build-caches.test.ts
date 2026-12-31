import { readAppSource } from './appSource'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  pdfNameFailure,
  pdfNames,
  reattachListingError,
  REATTACH_LISTING_FAILED
} from '../shared/pdfNameListing'
import {
  MAX_PICKED_PDF_BYTES,
  MAX_PICKED_TEXT_BYTES,
  MAX_PICKED_TOTAL_BYTES,
  pickedFileByteCap,
  pickedSizeVerdict
} from '../shared/importFileRules'
import {
  extendSortedEntryCache,
  makeSortedEntryCache
} from '../shared/entryOrder'
import { bumpForEntrySet, cachedCount } from '../shared/refsIndexVersion'
import { createPdfNameFlights, readPdfNames, readPdfNamesStrict } from '../electron/main/pdfindex'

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

type Entry = { start: number; len: number }

describe('a destructive pass needs a listing verdict, not a best-effort list', () => {
  it('only a successful listing may clear localPdf on every row', () => {
    expect(reattachListingError(pdfNames(['a.pdf']))).toBeNull()
    expect(reattachListingError(pdfNames([]))).toBeNull()
    const failed = pdfNameFailure(new Error('EACCES'))
    expect(failed.names).toEqual([])
    expect(reattachListingError(failed)).toBe(REATTACH_LISTING_FAILED)
    expect(REATTACH_LISTING_FAILED).toBe('pdf folder could not be listed')
  })

  it('the real reader distinguishes a missing folder from an empty one', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mendeley-listing-'))
    try {
      fs.writeFileSync(path.join(dir, 'Paper.pdf'), '%PDF')
      const verdict = await readPdfNamesStrict(dir)
      expect(verdict.ok).toBe(true)
      expect(verdict.names).toEqual(['Paper.pdf'])
      expect(await readPdfNames(dir)).toEqual(['Paper.pdf'])
      const missing = path.join(dir, 'not-there')
      expect((await readPdfNamesStrict(missing)).ok).toBe(false)
      expect(await readPdfNames(missing)).toEqual([])
      expect(await readPdfNamesStrict('')).toEqual({ ok: true, names: [] })
      expect(await readPdfNames('')).toEqual([])
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })

  it('the strict and tolerant readers share one in-flight readdir', async () => {
    const calls: string[] = []
    const box: { go?: (v: ReturnType<typeof pdfNames>) => void } = {}
    const flights = createPdfNameFlights(
      (dir: string) => {
        calls.push(dir)
        return new Promise<ReturnType<typeof pdfNames>>((resolve) => { box.go = resolve })
      },
      pdfNames([])
    )
    const a = flights.read('/pdfs')
    const b = flights.read('/pdfs')
    expect(a).toBe(b)
    expect(calls).toEqual(['/pdfs'])
    box.go?.(pdfNames(['x.pdf']))
    expect((await a).names).toEqual(['x.pdf'])
    expect((await b).names).toEqual(['x.pdf'])
    expect(flights.pending()).toBe(0)
  })

  it('the reattach channel, contract and renderer all carry the verdict', () => {
    const files = read('electron/main/ipc/files.ts')
    expect(files).toContain('const listing = await readPdfNamesStrict(pdfDir)')
    expect(files).toContain('const listingError = reattachListingError(listing)')
    expect(files).toContain('if (listingError)')
    expect(files).toContain('const names = listing.names')
    // The destructive write is after the gate, so a failed listing cannot reach it.
    const reattach = files.slice(files.indexOf("ipcMain.handle('pdf:reattach'"))
    expect(reattach.indexOf('if (listingError)')).toBeLessThan(reattach.indexOf('queueLibraryWrite('))
    expect(read('electron/main/pdfindex.ts')).toContain('return pdfNameFlights.read(pdfDir)')
    expect(read('src/global.d.ts')).toContain('reattachPdfs: () => Promise<ReattachAnswerRow[] | { error: string }>')
    expect(read('electron/preload/index.ts')).toContain('as Promise<ReattachAnswerRow[] | { error: string }>')
    const app = read('src/lib/hooks/useLibraryPreferences.ts')
    expect(app).toContain("if ('error' in reattached)")
    expect(app).toContain('window.api.reattachPdfs(), IPC_LOCAL_WRITE_TIMEOUT_MS')
    expect(read('src/lib/i18n.ts')).toContain(
      'The PDF folder could not be read, so the links to your local PDFs are unchanged.'
    )
    expect(read('electron/main/smoke.ts')).toContain('const listingError = reattachListingError(listing)')
  })
})

describe('the picker bounds bytes as well as the number of paths', () => {
  it('refuses a file above its own cap and anything past the shared total', () => {
    expect(pickedFileByteCap('a.PDF')).toBe(MAX_PICKED_PDF_BYTES)
    expect(pickedFileByteCap('refs.bib')).toBe(MAX_PICKED_TEXT_BYTES)
    expect(pickedSizeVerdict(0, 0)).toBe('ok')
    expect(pickedSizeVerdict(10, 10, 100, 20)).toBe('ok')
    expect(pickedSizeVerdict(101, 0, 100, 1000)).toBe('too-large')
    expect(pickedSizeVerdict(10, 91, 100, 100)).toBe('over-budget')
    expect(pickedSizeVerdict(NaN, 0, 100, 1000)).toBe('unknown-size')
    expect(pickedSizeVerdict(-1, 0, 100, 1000)).toBe('unknown-size')
    expect(pickedSizeVerdict('10', 0, 100, 1000)).toBe('unknown-size')
    expect(MAX_PICKED_TOTAL_BYTES).toBeGreaterThan(MAX_PICKED_PDF_BYTES)
  })

  it('a running total refuses the first file that would cross it', () => {
    const cap = 100
    const total = 250
    const sizes = [120, 100, 100, 100, 10]
    let used = 0
    const accepted: number[] = []
    for (const size of sizes) {
      if (pickedSizeVerdict(size, used, cap, total) !== 'ok') continue
      used += size
      accepted.push(size)
    }
    expect(accepted).toEqual([100, 100, 10])
    expect(used).toBe(210)
  })

  it('the stat and the shared budget are wired before the read', () => {
    const src = read('electron/main/ipc/system.ts')
    expect(src).toContain('const pickedBudget = { used: 0 }')
    expect(src).toContain('size = (await fsp.stat(p)).size')
    expect(src).toContain('pickedSizeVerdict(size, pickedBudget.used, pickedFileByteCap(name))')
    expect(src).toContain('pickedBudget.used += size')
    expect(src.indexOf('pickedSizeVerdict(')).toBeLessThan(src.indexOf('await fsp.readFile(p)'))
    expect(src).toContain('PICKED_FILE_LANES,')
  })
})

describe('index builds keep their cached order and counts', () => {
  it('a monotonic append extends the cached array in place', () => {
    const owner = {}
    const cache = makeSortedEntryCache<Entry>(owner, [['a', { start: 0, len: 5 }]])
    const list = cache.list
    expect(extendSortedEntryCache(cache, owner, 'b', { start: 5, len: 7 })).toBe(true)
    expect(cache.list).toBe(list)
    expect(cache.count).toBe(2)
    expect(cache.ids.has('b')).toBe(true)
    // An equal start is still a legal append: two papers can share a boundary.
    expect(extendSortedEntryCache(cache, owner, 'c', { start: 5, len: 1 })).toBe(true)
    expect(cache.list.map(([id]) => id)).toEqual(['a', 'b', 'c'])
  })

  it('a replacement, a rewind or a foreign table invalidates the cache', () => {
    const owner = {}
    const cache = makeSortedEntryCache<Entry>(owner, [['a', { start: 0, len: 5 }]])
    expect(extendSortedEntryCache(cache, owner, 'a', { start: 9, len: 1 })).toBe(false)
    expect(extendSortedEntryCache(cache, {}, 'b', { start: 9, len: 1 })).toBe(false)
    expect(extendSortedEntryCache(cache, owner, 'b', { start: -1, len: 1 })).toBe(false)
    expect(extendSortedEntryCache(cache, owner, 'b', { start: NaN, len: 1 })).toBe(false)
    expect(cache.list).toHaveLength(1)
  })

  it('a thousand appends agree with a full re-sort and never walk the list', () => {
    const owner = {}
    const cache = makeSortedEntryCache<Entry>(owner, [])
    const reference: [string, Entry][] = []
    for (let i = 0; i < 1000; i++) {
      const entry = { start: i * 3, len: 2 }
      expect(extendSortedEntryCache(cache, owner, `d${i}`, entry)).toBe(true)
      reference.push([`d${i}`, entry])
    }
    expect(cache.list).toEqual(reference)
    expect(cache.count).toBe(1000)
    expect(cache.ids.size).toBe(1000)
    expect(reference.slice().sort((a, b) => a[1].start - b[1].start)).toEqual(cache.list)
  })

  it('the offset writer and the status reader use those rules', () => {
    const fulltext = read('electron/main/fulltext.ts')
    expect(fulltext).toContain('makeSortedEntryCache(m, list)')
    expect(fulltext).toContain('extendSortedEntryCache(sortedCache, m, d.id, entry)')
    expect(fulltext).toContain('sortedCache = null')
    expect(fulltext).toContain('sortedCache.owner === m && sortedCache.count === count')
    const refs = read('electron/main/refsindex.ts')
    expect(refs).toContain('bumpForEntrySet(entrySetVersion, d.id in c.entries)')
    expect(refs).toContain('if (sortedFor?.version === entrySetVersion) return sortedFor.ids')
    expect(refs).toContain('cachedCount(countFor, entriesVersion')
    expect((refs.match(/entriesVersion\+\+/g) ?? []).length).toBeGreaterThanOrEqual(4)
  })

  it('the key-order clock ignores value replacements, the count clock does not', () => {
    let setVersion = 0
    let contentVersion = 0
    const existed = new Set<string>()
    const write = (id: string, text: string) => {
      setVersion = bumpForEntrySet(setVersion, existed.has(id))
      existed.add(id)
      contentVersion++
      return text
    }
    let computes = 0
    let countCache = cachedCount(null, contentVersion, () => { computes++; return 0 })
    expect(countCache.count).toBe(0)
    expect(computes).toBe(1)
    expect(cachedCount(countCache, contentVersion, () => { computes++; return 99 }).count).toBe(0)
    expect(computes).toBe(1)
    const startSet = setVersion
    write('a', '')
    expect(setVersion).toBe(startSet + 1)
    write('a', 'References')   // same key, new value
    expect(setVersion).toBe(startSet + 1)
    expect(contentVersion).toBe(2)
    countCache = cachedCount(countCache, contentVersion, () => { computes++; return 1 })
    expect(countCache.count).toBe(1)
    expect(computes).toBe(2)
  })
})

describe('late answers stay in the view they were started from', () => {
  it('the deferred empty state, scope guards and stable delegate are wired', () => {
    const app = readAppSource(read)
    expect(app).toContain('const emptyFolderName = useMemo(')
    expect(app).toMatch(/deferredQuery, folderId,\s+emptyFolderName, filters/)
    // The view gate moved into the pure publish rule: the answer still
    // belongs to the pane that started it, and Settings alone opts out.
    expect(app).toContain('ftStatusReadMayPublish(')
    expect(app).toContain("viewRef.current.view() === 'fulltext',")
    expect(app).toContain('!!options?.outsideView')
    expect(app).toContain("if (!ftStatusReadMayReportFailure(viewRef.current.view() === 'fulltext')) return null")
    expect(app).toContain("if (scopeRef.current !== 'references') return")
    const docsLive = app.indexOf('const docsLive = useRef(docs)')
    expect(docsLive).toBeGreaterThan(-1)
    expect(app.indexOf('const dropOnFolder = useCallback(')).toBeGreaterThan(docsLive)
    expect(app).toContain('}, [])\n\n  const renameFolder')
  })
})
