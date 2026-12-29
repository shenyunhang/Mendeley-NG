import fs from 'node:fs'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { app } from 'electron'
import * as pdfjs from 'pdfjs-dist/legacy/build/pdf.mjs'
import { queueJsonWrite } from '../../shared/jsonWriteQueue'
import { ignoreFailure, FAILURE } from '../../shared/failures'
import { isWithinLength, MAX_SEARCH_QUERY } from '../../shared/ipcInputCaps'
import { MAX_READING_PAGE } from '../../shared/readingPage'
import { ipcErrorText } from '../../shared/errorAnswer'
import { progressAllowed, sameIndexedFile, snippetAroundWithOffset } from '../../shared/indexedFileRules'
import { isRefHead } from '../../src/lib/refly'
import { parallelInOrder } from '../../src/lib/parallelInOrder'
import { pageTextCharsAllowed } from '../../src/lib/pdfTextRuns'
import { normaliseQuery } from '../../src/lib/searchScope'
import { bumpForEntrySet, cachedCount, type VersionedCount } from '../../shared/refsIndexVersion'
import { createRefHay } from '../../shared/refHay'
import {
  MAX_NEAR_WORDS,
  fullTextQueryWords,
  spanBounds
} from '../../src/lib/searchMatch'
import { nearSpansInWindows } from '../../src/lib/nearWindowRules'
import type { Doc, RefHit } from '../../shared/types'
import { pdfFontOptions } from './pdfFonts'
import { currentLibrarySnapshot, dataDir, loadLibrarySnapshot, loadLibrarySnapshotAsync } from './store'
import {
  boundedUtf8,
  MAX_REFS_CACHE_BYTES,
  MAX_REFS_CACHE_ENTRIES,
  MAX_REF_ENTRY_TEXT,
  pdfTextRunsAllowed
} from '../../shared/readBudget'

/**
 * A small index of the trailing References section of every local PDF.
 *
 * It answers "search the references" from the main process: one JSON table on
 * disk, keyed by document id, holding the text after the References heading
 * plus the file's mtime/size so a build only re-reads papers that changed.
 * Nothing here runs in the renderer, so pdf.js is the legacy Node build and
 * the same worker the full-text index uses.
 */

/** How many pages at the end of a PDF may carry the reference list. */
const TAIL_PAGES = 20
/** How long one PDF may take before it is abandoned (and its worker stopped). */
const DOC_TIMEOUT_MS = 20_000
/** Characters of context on either side of a hit in a snippet (~160 total). */
const SNIPPET_HALF = 80
/** Nobody reads more than this many hits, or this many from one paper. */
const MAX_HITS = 200
/** `page` is a 1-based PDF page number; 0 means no References heading was
 *  found. A hand-edited cache with -1 or 999999 would otherwise be shown as
 *  a real page and offered as a jump target. */
const MAX_REF_ENTRY_PAGE = 100_000
/** The renderer does not render the reasons, so do not ship thousands of
 *  "no References" strings across the IPC boundary for a whole library. */
export const MAX_REFS_SKIPPED = 30
const MAX_HITS_PER_DOC = 8

/** A build reads every local PDF and can take minutes; only one may run. */
let building = false
/** Set by `cancelRefsBuild`.  Entering the references scope starts a build on
 *  its own, so the reader needs a way out that does not mean closing the
 *  window.  The document pool checks it before claiming the next paper and
 *  the page pool checks it before claiming a page, so a stop does not wait
 *  for a 20 s PDF. */
let cancelled = false
/** The list the running build is working through. A status poll during a
 *  build used to deep-copy the library and stat every file a second time
 *  just to answer with the same total. */
let activeCandidates: Doc[] | null = null
/** Checkpoint by time, not by paper count. The cache grows as the build goes,
 *  so a checkpoint every twenty papers rewrites the whole accumulated table
 *  hundreds of times and the total bytes written grow quadratically. */
const CHECKPOINT_MIN_MS = 2000
/** Progress is a UI hint, not a per-paper event. Thousands of sends freeze
 *  both the main process and the renderer that has to render each one. */
const PROGRESS_MIN_MS = 200
/** A one-character query is a normal Chinese search, not a typo. */
const MIN_QUERY = 1
/** One uninterrupted slice of a reference-index scan. */
const CHUNK_DOCS = 32
/** How many PDFs one build reads at once.  Each lane owns a pdf.js worker, so
 *  three is enough to hide the disk wait without holding a roomful of parsed
 *  documents in memory.  Results still come back in library order. */
const BUILD_LANES = 3
/** One PDF's last pages are independent pdf.js reads. A bounded pool hides
 *  the per-page wait without holding a whole worker per page, and the answers
 *  are put back in page order before the References heading is looked for. */
const EXTRACT_PAGE_LANES = 4

interface RefEntry {
  mtime: number
  size: number
  text: string
  /** 1-based page the References heading was found on; 0 when there is none. */
  page: number
  /** Normalised copy of `text` used for matching and for cutting snippets.
   *  No longer written: `refHay` derives it once per row object instead of
   *  keeping the prose twice in memory and twice in every checkpoint.
   *  Optional so caches written before the copy was retired still load. */
  hay?: string
}

interface RefsCache {
  version: 1
  entries: Record<string, RefEntry>
}

const cacheFile = () => path.join(dataDir(), 'references.json')
const emptyCache = (): RefsCache => ({ version: 1, entries: {} })

/**
 * The parsed table is held in memory: searchRefsAsync runs on every keystroke and
 * re-reading / re-parsing the whole file for each letter is exactly the cost
 * the full-text index avoids with its cached blob.  A fresh import (app start,
 * a test module) loads it from disk once; a build refreshes it in place.
 */
let cache: RefsCache | null = null

/** One normalised copy per entry object, not per keystroke. A build replaces
 *  whole entries, so the WeakMap key is the same invalidation rule the other
 *  two cached answers use; an old cache with a stored `hay` is read as is. */
const refHay = createRefHay(normaliseQuery)

/** Every write to the entry contents bumps `entriesVersion`. The cached key
 *  order only changes when the *set* of ids changes, so it follows its own
 *  clock: a build replacing thousands of values no longer re-sorts the keys
 *  before every keystroke. See shared/refsIndexVersion.ts. */
let entriesVersion = 0
let entrySetVersion = 0
function adoptCache(c: RefsCache): RefsCache {
  cache = c
  entriesVersion++
  entrySetVersion++
  return c
}

function isEntry(x: unknown): x is RefEntry {
  if (!x || typeof x !== 'object') return false
  const e = x as RefEntry
  return (
    typeof e.mtime === 'number' && Number.isFinite(e.mtime) &&
    typeof e.size === 'number' && Number.isFinite(e.size) &&
    typeof e.text === 'string' && isWithinLength(e.text, MAX_REF_ENTRY_TEXT) &&
    Number.isInteger(e.page) && e.page >= 0 && e.page <= MAX_REF_ENTRY_PAGE &&
    // Legacy caches still carry the stored normalised copy. It is the same
    // prose as `text` and is scanned on every keystroke, so it gets the same
    // per-entry length ceiling rather than only the whole-table byte ceiling.
    (e.hay === undefined || (typeof e.hay === 'string' && isWithinLength(e.hay, MAX_REF_ENTRY_TEXT)))
  )
}

/** A broken, half-written or wrong-version cache is treated as empty, never
 *  partly trusted: one bad entry must not poison the whole search. */
function parseCache(raw: string): RefsCache {
  try {
    const x = JSON.parse(raw) as unknown
    if (!x || typeof x !== 'object' || Array.isArray(x)) throw new Error('shape')
    const c = x as RefsCache
    if (c.version !== 1 || !c.entries || typeof c.entries !== 'object' || Array.isArray(c.entries)) {
      throw new Error('shape')
    }
    const entries: Record<string, RefEntry> = {}
    // A 32 MiB table full of short keys is still hundreds of thousands of
    // entries. `Object.entries(...).slice(...)` allocated the whole pair
    // array on the main thread before discarding everything past the cap;
    // the sibling readers (citationCounts, fulltextRules) already walk keys
    // with a counter instead. Stop at the cap, and copy only valid rows.
    const source = c.entries as Record<string, unknown>
    let seen = 0
    for (const id of Object.keys(source)) {
      if (++seen > MAX_REFS_CACHE_ENTRIES) break
      const e = source[id]
      if (isEntry(e)) entries[id] = e
    }
    return { version: 1, entries }
  } catch {
    return emptyCache()
  }
}

function loadCache(): RefsCache {
  if (cache) return cache
  let loaded: RefsCache
  try {
    const raw = boundedUtf8(fs.readFileSync(cacheFile()), MAX_REFS_CACHE_BYTES)
    loaded = raw === null ? emptyCache() : parseCache(raw)
  } catch {
    loaded = emptyCache()
  }
  return adoptCache(loaded)
}

/** The same table, read off the event loop for the async IPC path. */
let readingCache: Promise<RefsCache> | null = null
async function loadCacheAsync(): Promise<RefsCache> {
  if (cache) return cache
  if (!readingCache) {
    readingCache = fsp.readFile(cacheFile())
      .then((bytes) => {
        if (cache) return cache
        const raw = boundedUtf8(bytes, MAX_REFS_CACHE_BYTES)
        // An oversize table is a failed read, not an empty index. Adopting
        // an empty answer made `cache` permanent -- nothing clears it -- and
        // let the next build overwrite the intact on-disk table with it.
        if (raw === null) throw new Error('references.json 超出读取上限')
        return adoptCache(parseCache(raw))
      })
      .catch((e) => {
        if (cache) return cache
        // Only a file that does not exist is genuinely an empty index. A
        // transient lock (EBUSY), a permission error or an EIO used to be
        // folded into the same permanent empty table, so a build or a search
        // kept answering "0 indexed" until the app was restarted. The IPC
        // wrapper already turns a rejection into { error } with a retry.
        if ((e as NodeJS.ErrnoException | null)?.code === 'ENOENT') {
          return adoptCache(emptyCache())
        }
        throw e
      })
      .finally(() => {
        readingCache = null
      })
  }
  return readingCache
}

/** Both scan phases walked `Object.keys(c.entries).sort()` on every keystroke:
 *  two O(N log N) sorts of the same several-thousand-key table, on the main
 *  process, for the exact miss that also pays for the near-match fallback.
 *  The order changes when an entry is added or pruned, and those bump
 *  `entrySetVersion`; replacing a value does not, so a build can write
 *  thousands of entries without invalidating the order. The scan reads entry
 *  *contents* from `c.entries` each time, so this caches only the key order. */
let sortedFor: { version: number; ids: string[] } | null = null
function sortedDocIds(c: RefsCache): string[] {
  if (sortedFor?.version === entrySetVersion) return sortedFor.ids
  const ids = Object.keys(c.entries).sort()
  sortedFor = { version: entrySetVersion, ids }
  return ids
}

type PdfDoc = Awaited<ReturnType<typeof pdfjs.getDocument>['promise']>

/**
 * pdf.js in the main process needs a real worker file next to the bundle (see
 * HANDOFF 8.1 / 4 and scripts/copy-worker.mjs).  fulltext.ts configures the
 * same shared `GlobalWorkerOptions` singleton on start-up, so in the app this
 * is a no-op; the guarded fallback keeps this module able to run on its own
 * (and harmless under a mocked Electron in the unit tests).
 */
function ensureWorker() {
  try {
    if (pdfjs.GlobalWorkerOptions?.workerSrc) return
    const candidates = [
      path.join(__dirname, 'pdf.worker.mjs'),
      path.join(app.getAppPath(), 'out', 'main', 'pdf.worker.mjs'),
      path.join(app.getAppPath(), 'node_modules', 'pdfjs-dist', 'legacy', 'build', 'pdf.worker.mjs')
    ]
    for (const c of candidates) {
      if (fs.existsSync(c)) {
        pdfjs.GlobalWorkerOptions.workerSrc = pathToFileURL(c).href
        return
      }
    }
  } catch {
    /* no app yet / mocked pdf.js: the app's start-up config covers it */
  }
}

/** Destroying a pdf.js document is what actually stops its worker.  One door
 *  for the normal exit and for a document abandoned by the timeout, so neither
 *  path can leave a worker behind. */
function cleanupDoc(doc: PdfDoc | null): Promise<void> | undefined {
  return doc?.destroy().catch((e) => ignoreFailure(FAILURE.workerCleanup, e))
}

interface TextItem {
  str?: string
  hasEOL?: boolean
}

/**
 * pdf.js hands a line over as several runs and marks its end with `hasEOL`.
 * Words split across runs are put back together with a space only where one
 * is needed, so "Back" + "propagation" stays two searchable words instead of
 * becoming "Backpropagation", and a heading is still one line for isRefHead.
 */
function linesOfPage(items: TextItem[]): string[] {
  const out: string[] = []
  let cur = ''
  for (const it of items) {
    const s = typeof it.str === 'string' ? it.str : ''
    if (s) {
      if (cur && !/\s$/.test(cur) && !/^\s/.test(s) && /\w$/.test(cur) && /^\w/.test(s)) cur += ' '
      cur += s
    }
    if (it.hasEOL) {
      const t = cur.trim()
      if (t) out.push(t)
      cur = ''
    }
  }
  if (cur.trim()) out.push(cur.trim())
  return out
}

/** Accumulate the tail without `push(...rows)` (one argument slot per line)
 *  and without a join that can outgrow the cache door. `room.left` counts the
 *  separator too, so `lines.join(' ')` stays within MAX_REF_ENTRY_TEXT. */
function appendRefLines(
  lines: string[],
  rows: readonly string[],
  room: { left: number }
): void {
  for (const row of rows) {
    const cost = row.length + (lines.length ? 1 : 0)
    if (cost > room.left) return
    lines.push(row)
    room.left -= cost
  }
}

interface Extracted {
  text: string
  page: number
  /** whether a References heading was located at all */
  found: boolean
}

/**
 * Read at most the last TAIL_PAGES pages and take everything after the FIRST
 * References heading found scanning forwards.  Nothing is invented: a paper
 * with no heading yields an empty string and the caller records it as skipped.
 * The text is stored whitespace-collapsed, so searchRefs' offsets stay aligned
 * with a lower-cased `includes` scan.
 */
/** `null` means the parse hit DOC_TIMEOUT_MS; it is not a paper with no list. */
async function extract(file: string, shouldStop: () => boolean): Promise<Extracted | null> {
  ensureWorker()
  const empty: Extracted = { text: '', page: 0, found: false }
  // held in a box so TypeScript does not narrow it to null inside the timer.
  const box: { doc: PdfDoc | null } = { doc: null }
  let stopped = false
  let timer: NodeJS.Timeout | undefined

  const parse = async (): Promise<Extracted> => {
    // pdf.js's Node stream reads a file:// URL straight off disk (PDFNodeStream),
    // so no whole-file read into memory is needed here.
    const d = await pdfjs.getDocument({
      url: pathToFileURL(file).href,
      useSystemFonts: false,
      ...pdfFontOptions()
    }).promise
    // The timer may have fired while getDocument was still resolving.  By then
    // finally has run against an empty box, so this document has to be
    // destroyed here or a PDF that times out during open leaks its worker.
    if (stopped) {
      await cleanupDoc(d)
      throw new Error('timed out')
    }
    if (shouldStop()) {
      await cleanupDoc(d)
      return empty
    }
    box.doc = d
    // `/Pages /Count` comes out of the file, not out of the app. The full-text
    // side already refuses a damaged count before Array.from allocates; the
    // tail loop below is synchronous, so Infinity here would keep the event
    // loop busy and the twenty-second clock would never get to fire. Refusing
    // the file takes the existing "no References" skip path, leaving the cache
    // and the progress beat untouched.
    if (!Number.isInteger(d.numPages) || d.numPages < 0 || d.numPages > MAX_READING_PAGE) {
      throw new Error('页数异常')
    }
    const first = Math.max(1, d.numPages - TAIL_PAGES + 1)
    const pages: number[] = []
    for (let n = first; n <= d.numPages; n++) pages.push(n)
    const rowsByPage = await parallelInOrder<number, string[]>(
      pages,
      EXTRACT_PAGE_LANES,
      async (n) => {
        // A cancelled build is not a paper with no references. The caller
        // checks the same flag before it writes anything to the cache, so an
        // empty answer for the tail is safe on the way out.
        if (shouldStop()) return []
        try {
          const p = await d.getPage(n)
          const tc = await p.getTextContent()
          // Same pdf.js answer as the full-text extractor: `linesOfPage`
          // walks every run synchronously, so the parse clock cannot stop a
          // damaged page. The page-level catch below turns this into the
          // existing "one unreadable page is not carrying the list" answer.
          if (
            !pdfTextRunsAllowed(tc.items?.length) ||
            !pageTextCharsAllowed(tc.items as TextItem[])
          ) {
            p.cleanup?.()
            throw new Error('文本层过大')
          }
          const rows = linesOfPage(tc.items as unknown as TextItem[])
          p.cleanup?.()
          return rows
        } catch {
          // one unreadable page is not carrying the list; the rest still count
          return []
        }
      }
    )
    if (shouldStop()) return empty
    let page = 0
    const lines: string[] = []
    // The cache door refuses a section above MAX_REF_ENTRY_TEXT, but that
    // check used to run *after* `lines.join(' ')` had built up to twenty
    // pages of two-million-character text layers on the main process, and
    // an argument spread handed one argument slot per line to the runtime.
    // Spend the same named budget while accumulating, with a counted loop.
    const room = { left: MAX_REF_ENTRY_TEXT }
    let collecting = false
    for (let i = 0; i < rowsByPage.length; i++) {
      const rows = rowsByPage[i]!
      if (!collecting) {
        const k = rows.findIndex(isRefHead)
        if (k >= 0) {
          collecting = true
          page = pages[i]!
          appendRefLines(lines, rows.slice(k + 1), room)
        }
      } else {
        appendRefLines(lines, rows, room)
      }
    }
    return { text: lines.join(' ').replace(/\s+/g, ' ').trim(), page, found: collecting }
  }

  try {
    const got = await Promise.race([
      parse(),
      new Promise<null>((resolve) => {
        timer = setTimeout(() => {
          stopped = true
          void box.doc?.destroy().catch((e) => ignoreFailure(FAILURE.workerCleanupTimedOut, e))
          box.doc = null // the normal exit must not destroy it a second time
          resolve(null)
        }, DOC_TIMEOUT_MS)
        // Same quit rule as fulltext's parse clock: a twenty-second timer
        // must not be the last libuv handle keeping a quitting process alive,
        // and its callback must not destroy a worker during teardown.
        timer.unref?.()
      })
    ])
    // The timeout is kept distinct from `empty`: folding the two together
    // would write a "no References" entry to disk, and the next build's
    // sameIndexedFile check would never read that PDF again.
    return got
  } finally {
    if (timer) clearTimeout(timer)
    await cleanupDoc(box.doc)
  }
}

/**
 * Which documents the cache is about: every one with a local PDF that is
 * still on disk.
 *
 * `refs:status` is a synchronous handler polled whenever the reference pane
 * opens, retries or finishes a build. Re-checking 5,472 paths with
 * `existsSync` on each poll costs 0.6–1.2 s hot and 8 s cold of pure main
 * thread time, and the answer almost never changes. The stamp-checked
 * library snapshot is a fresh object after every library write, so its
 * identity is the invalidation signal; the short ceiling also picks up PDFs
 * that appeared or vanished without a library write. A build still stats
 * every file itself, so the index is never built from a cached guess.
 */
const CANDIDATE_MAX_AGE_MS = 15_000
let candidateCache: { snapshot: unknown; at: number; list: Doc[] } | null = null
/** A cache miss still means one stat per local PDF. The synchronous version
 *  above is kept for the synchronous status helper the index tests use; the
 *  IPC path below moves those stats to libuv. */
const CANDIDATE_LANES = 8
let candidatesInFlight: { snapshot: unknown; promise: Promise<Doc[]> } | null = null

function cachedCandidates(snapshot: unknown, now: number): Doc[] | null {
  return candidateCache && candidateCache.snapshot === snapshot &&
    now - candidateCache.at < CANDIDATE_MAX_AGE_MS
    ? candidateCache.list
    : null
}

function candidates(): Doc[] {
  // A read-only question. loadLibrary() clones all 5,700 rows before this
  // filter, which is 13–24 ms of pure copying on every status poll. The
  // snapshot is never mutated here or in the build loop.
  const snapshot = loadLibrarySnapshot()
  const now = Date.now()
  const cached = cachedCandidates(snapshot, now)
  if (cached) return cached
  const docs = snapshot?.docs ?? []
  // `candidatesAsync` walks with a counter so the stat pool and the cache
  // stay under the same ceiling as the read and write sides. The
  // synchronous status answer still used a filter over the whole snapshot,
  // materialising one array and doing one `existsSync` per row on the main
  // thread. Count both the paths checked and the rows kept.
  const list: Doc[] = []
  let checked = 0
  for (const d of docs) {
    if (!d.localPdf) continue
    if (checked >= MAX_REFS_CACHE_ENTRIES || list.length >= MAX_REFS_CACHE_ENTRIES) break
    checked++
    if (fs.existsSync(d.localPdf)) list.push(d)
  }
  candidateCache = { snapshot, at: now, list }
  return list
}

/**
 * The same answer without a synchronous stat loop on the main process.
 *
 * `existsSync` on 5,472 paths costs 0.6–1.2 s hot and up to 8 s cold on a
 * spinning disk, and that is the whole main thread for the duration. A
 * bounded `fsp.stat` pool lets libuv do the waiting while the window keeps
 * answering; results stay in library order, so the build and the status
 * counter see exactly the list `candidates()` would have produced. Opening
 * the references pane and starting a build at once share one in-flight scan
 * rather than each statting the library again.
 */
async function candidatesAsync(): Promise<Doc[]> {
  // Both callers answer over an async IPC boundary, so the cold table parse
  // belongs on libuv with the other async snapshot readers. It fills the same
  // `libCache`, so `candidates()` and the identity of `candidateCache` keep
  // one answer.
  const snapshot = await loadLibrarySnapshotAsync()
  const cached = cachedCandidates(snapshot, Date.now())
  if (cached) return cached
  if (candidatesInFlight && candidatesInFlight.snapshot === snapshot) {
    return candidatesInFlight.promise
  }
  // The read, the cache and the write side of this index all stop at
  // MAX_REFS_CACHE_ENTRIES; the stat pool used to be the one sibling that
  // filtered the whole snapshot first. A pool lane bounds concurrency, not
  // how many paths there are, and candidateCache.list held all of them.
  const docs: Doc[] = []
  for (const d of snapshot?.docs ?? []) {
    if (!d.localPdf) continue
    if (docs.length >= MAX_REFS_CACHE_ENTRIES) break
    docs.push(d)
  }
  const box: { snapshot: unknown; promise: Promise<Doc[]> } = {
    snapshot,
    promise: Promise.resolve([])
  }
  box.promise = parallelInOrder(docs, CANDIDATE_LANES, async (d) => {
    try {
      await fsp.stat(d.localPdf as string)
      return d
    } catch {
      return null
    }
  }).then((rows) => {
    const list = rows.filter((d): d is Doc => d !== null)
    // The stat pool walks 5,472 paths. A queued write during that window
    // replaces the snapshot with a new object; caching the old answer in the
    // single slot would leave no entry for the current snapshot, so the next
    // synchronous `candidates()` would stat every path on the main thread.
    if (currentLibrarySnapshot() === snapshot) {
      candidateCache = { snapshot, at: Date.now(), list }
    }
    return list
  }).finally(() => {
    if (candidatesInFlight === box) candidatesInFlight = null
  })
  candidatesInFlight = box
  return box.promise
}

let countFor: VersionedCount | null = null
function countIndexed(c: RefsCache): number {
  // `refs:status` is polled while a build writes entries. The answer depends
  // on the contents, so it follows the content clock and is computed once per
  // version instead of filtering every row on each poll and each keystroke.
  countFor = cachedCount(countFor, entriesVersion, () => {
    // One counted, own-key walk. `Object.values(...).filter(...)` built an
    // array of the whole 20,000-entry table plus a second filtered array on
    // every content version, even though the answer is a single number.
    let n = 0
    for (const id in c.entries) {
      if (Object.hasOwn(c.entries, id) && c.entries[id]?.text) n++
    }
    return n
  })
  return countFor.count
}

/** Stop the run in progress.  Whatever has been read stays indexed, and the
 *  answer of `buildRefsIndex` says the run ended early so the panel can offer
 *  to continue instead of silently pretending the library was finished. */
export function cancelRefsBuild() {
  if (building) cancelled = true
}

export async function buildRefsIndex(
  onProgress?: (p: { done: number; total: number }) => void
): Promise<{ total: number; indexed: number; skipped: string[]; cancelled: boolean }> {
  // A second invoke must not interleave writes into the same in-memory table,
  // push a second stream of progress, or let the first finisher clear the
  // renderer's "building" state while the other is still reading.
  if (building) {
    return {
      total: activeCandidates?.length ?? 0,
      indexed: countIndexed(await loadCacheAsync()),
      skipped: ['已有一次索引在跑'],
      cancelled: false
    }
  }
  building = true
  cancelled = false
  // These two reads sit *outside* the try whose finally releases `building`.
  // An unreadable cache or a rejected candidate scan used to leave that flag
  // set for the rest of the process: every later build answered
  // 「已有一次索引在跑」, cancel had nothing to stop, and the panel's only
  // advice was to restart the app. The gate has to be released on every way
  // out, including the short one before any paper was read.
  let c: RefsCache
  let list: Doc[]
  try {
    // Neither read depends on the other, and the cold candidate scan walks
    // thousands of PDF paths while the cache read parses a multi-megabyte
    // table. `refsStatusAsync` already starts them together; doing it here
    // too means the gate that makes readers wait pays the larger of the two
    // rather than their sum, with the same catch releasing `building`.
    const [cache, candidateDocs] = await Promise.all([loadCacheAsync(), candidatesAsync()])
    c = cache
    list = candidateDocs
  } catch (e) {
    building = false
    activeCandidates = null
    throw e
  }
  activeCandidates = list
  const total = list.length
  // `parseCache` stops copying at MAX_REFS_CACHE_ENTRIES, so a build that
  // wrote past that ceiling checkpointed a table whose tail was silently
  // dropped on the next launch. Count new keys as the pool sets them; only a
  // new id can cross the ceiling, replacing one keeps the count.
  let entryCount = Object.keys(c.entries).length
  const skipped: string[] = []
  let done = 0
  let lastPing = 0

  /** Every write is atomic and off the main thread; a process killed mid-write
   *  leaves the old table.  The queue also keeps two checkpoints from fighting
   *  over the same `.tmp` file. */
  const save = async () => {
    try {
      await queueJsonWrite(cacheFile(), c)
    } catch (e) {
      // A full disk must not throw away the whole build; the in-memory table
      // still answers searches for this session and the next run retries.
      // Silence used to make a permanently unwritable cache look like a
      // successful build, so say it once per checkpoint instead.
      console.error('[refsindex] cannot save the reference cache:', String(e))
    }
  }
  let lastSave = 0
  let terminalSent = false
  const step = (force = false) => {
    const now = Date.now()
    if (!progressAllowed(lastPing, now, PROGRESS_MIN_MS, force)) return
    lastPing = now
    try {
      onProgress?.({ done, total })
    } catch {
      // A window that closed mid-build must not abort the remaining papers.
    }
  }
  const advance = async () => {
    done++
    const now = Date.now()
    const writing = progressAllowed(lastSave, now, CHECKPOINT_MIN_MS)
    if (writing) lastSave = now
    step()
    if (writing) await save()
  }

  try {
    // Reading one PDF at a time left the main process waiting on the disk for
    // the whole library.  The bounded pool keeps three pdf.js workers busy and
    // hands the reasons back in library order, so the skipped list reads the
    // same way it did with the serial loop.  Nothing about a paper depends on
    // another paper's entry: every worker writes only `c.entries[d.id]`.
    const reasons = await parallelInOrder(list, BUILD_LANES, async (d) => {
      // Once stopped, the remaining papers are not "done": the counter has to
      // stay where it was so the progress bar and the saved prefix agree.
      if (cancelled) return null
      const file = d.localPdf as string
      let st: fs.Stats
      try {
        st = await fsp.stat(file)
      } catch {
        await advance()
        return `${d.id}: 文件不在原处`
      }
      const mtime = Math.floor(st.mtimeMs)
      const prev = c.entries[d.id]
      // A paper with no cached entry cannot be admitted once the table has
      // reached the read door's ceiling. Say so through the existing skipped
      // sample instead of checkpointing a row that would vanish on restart.
      if (prev === undefined && entryCount >= MAX_REFS_CACHE_ENTRIES) {
        await advance()
        return `${d.id}: 索引条目已达上限`
      }
      // Same moment and same length: the cached section is this file's section.
      if (sameIndexedFile(prev, mtime, st.size)) {
        await advance()
        return null
      }
      let reason: string | null = null
      try {
        const got = await extract(file, () => cancelled)
        // A stop that landed while pdf.js was reading must not cache an empty
        // "no References" entry for a paper that was never finished; the next
        // run has to retry it.
        if (cancelled) return null
        if (!got) {
          // A timed-out parse is a transient failure, not a paper without a
          // References section: record it and leave it WITHOUT a cache entry
          // so the next build retries it, exactly like an unreadable paper.
          reason = `${d.id}: 读超时`
        } else if (!got.found || !got.text) {
          // Cache the empty result too, so a paper with no list is not re-read
          // on every run; the reason travels back in `skipped`.
          entrySetVersion = bumpForEntrySet(entrySetVersion, d.id in c.entries)
          c.entries[d.id] = { mtime, size: st.size, text: '', page: got.page }
          if (prev === undefined) entryCount++
          entriesVersion++
          reason = `${d.id}: 未找到 References`
        } else if (!isWithinLength(got.text, MAX_REF_ENTRY_TEXT)) {
          // `isEntry` refuses a stored section above this cap (and so does
          // the read door for the legacy `hay`), so writing one here would
          // drop the row on the next launch and re-read the same PDF on
          // every following build. Like a timed-out parse, leave it WITHOUT
          // a cache entry and name the reason in `skipped`.
          reason = `${d.id}: References 文本过大`
        } else {
          entrySetVersion = bumpForEntrySet(entrySetVersion, d.id in c.entries)
          c.entries[d.id] = {
            mtime,
            size: st.size,
            text: got.text,
            page: got.page
          }
          if (prev === undefined) entryCount++
          entriesVersion++
        }
      } catch (e) {
        // One unreadable paper is recorded and left WITHOUT a cache entry, so the
        // next run retries it; the rest of the library still gets read.
        reason = `${d.id}: ${ipcErrorText(e)}`
      }
      await advance()
      return reason
    })
    for (const reason of reasons) {
      // Keep the first ones: a library where every PDF has no References
      // section is common, and the answer is still useful as a sample.
      if (!reason || skipped.length >= MAX_REFS_SKIPPED) continue
      // The error tail is already bounded by ipcErrorText; the `d.id` prefix
      // in front of it is a raw library.json id. One formatter at the point
      // where the sample crosses IPC keeps all four reasons bounded without
      // changing how they are produced.
      skipped.push(ipcErrorText(reason))
    }

    // Papers trashed, deleted or detached since the last build must not keep
    // answering searches with text that no longer belongs to the library. A
    // stopped run has not seen the whole library, so it leaves the table as
    // it was and lets the next run prune with a complete candidate list.
    if (!cancelled) {
      const live = new Set(list.map((d) => d.id))
      for (const id of Object.keys(c.entries)) {
        if (!live.has(id)) {
          delete c.entries[id]
          entrySetVersion++
          entriesVersion++
        }
      }
    }
    step(true)
    terminalSent = true
  } finally {
    // `export:leave` already promises a done beat from every exit. A build
    // that threw, or whose progress callback was cancelled, used to leave the
    // renderer's counter on its last intermediate value with no terminal
    // push: `step(true)` is the only beat that skips the time throttle.
    if (!terminalSent) step(true)
    // Whatever happened — an exception, a cancelled progress callback, a
    // window closed — the papers already read must reach disk.  The queue puts
    // this last write behind any checkpoint still in flight, so the file ends
    // up with the complete table rather than an older snapshot.
    await save()
    building = false
    activeCandidates = null
    // `cancelled` stays set until the next build clears it at its start:
    // `cancelRefsBuild` only acts while `building` is true, so no late call
    // can stop the run that has not started yet.
  }
  return { total, indexed: countIndexed(c), skipped, cancelled }
}

export function* searchRefsSteps(query: string): Generator<void, RefHit[], void> {
  const needle = normaliseQuery(query)
  if (needle.length < MIN_QUERY) return []
  // Hand control back before the first read of the table.
  yield
  const c = loadCache()
  const hits: RefHit[] = []
  /** Both the match and the slice happen on `hay`, so the offset of the word
   *  that found this snippet is meaningful all the way to the renderer. */
  const makeHit = (
    docId: string,
    page: number,
    hay: string,
    at: number,
    len: number,
    extra?: Pick<RefHit, 'near' | 'terms'>
  ): RefHit => {
    const cut = snippetAroundWithOffset(hay, at, len, SNIPPET_HALF, SNIPPET_HALF)
    return {
      docId,
      page,
      snippet: cut.text,
      ...(cut.offset >= 0 ? { matchOffset: cut.offset, matchLength: cut.length } : {}),
      ...extra
    }
  }
  let scanned = 0
  for (const docId of sortedDocIds(c)) {
    if (++scanned % CHUNK_DOCS === 0) yield
    const e = c.entries[docId]!
    if (!e.text) continue
    // Matching and slicing both happen on a normalised copy. Taking the
    // offset from a lower-cased string and cutting the original breaks on
    // characters whose lower case is longer (U+0130); folding whitespace on
    // the fly would shift every hit after the first one. A row computes that
    // copy once and keeps it for the life of the row object.
    const hay = refHay(e)
    let from = 0
    let perDoc = 0
    while (hits.length < MAX_HITS && perDoc < MAX_HITS_PER_DOC) {
      const at = hay.indexOf(needle, from)
      if (at < 0) break
      hits.push(makeHit(docId, e.page, hay, at, needle.length))
      // Never advance by zero, or a one-character term would loop forever.
      from = at + Math.max(1, needle.length)
      perDoc++
    }
    if (hits.length >= MAX_HITS) break
  }
  if (hits.length) return hits

  // No exact hit anywhere. Try the same near rule the catalogue uses, but on
  // the stored `hay` itself: `nearSpans` returns offsets of words that really
  // occur in that string, so makeHit still cuts the same text it matched.
  // Nothing is rewritten and the cache version stays 1, so old caches keep
  // loading without a rebuild.
  const wanted = fullTextQueryWords(needle).nearWords
  // A one-word typo has no exact word to anchor it, and the shared rule
  // rejects those anyway; a very long phrase costs more to scan than it
  // can return.
  if (wanted.length < 2 || wanted.length > MAX_NEAR_WORDS) return hits
  // The shared near rule insists the words sit within a handful of tokens of
  // an exact anchor, so tokenising the whole bibliography to find that phrase
  // is wasted work: a References section can be tens of thousands of
  // characters and there are thousands of papers. Only a neighbourhood of
  // each anchor occurrence is cut, with the offsets put back so snippets
  // still read the stored `hay`. This is the same window the full-text
  // catalogue uses, so a query answers the same way in both indexes. Short
  // anchors are allowed here because the window cap bounds their cost; the
  // catalogue has to reject them since it anchors on the whole corpus.
  const anchors = wanted.filter((w) => w.length >= 2)
  if (!anchors.length) return hits
  const nearIn = (hay: string) => nearSpansInWindows(hay, anchors, needle)
  let nearScanned = 0
  for (const docId of sortedDocIds(c)) {
    if (++nearScanned % CHUNK_DOCS === 0) yield
    const e = c.entries[docId]!
    if (!e.text) continue
    const hay = refHay(e)
    if (!anchors.some((a) => hay.includes(a))) continue
    const near = nearIn(hay)
    if (!near || !near.length) continue
    // Both the match and the slice happen on `hay`, so its offsets are still
    // the ones makeHit was written for. Cover every hit word, not just the
    // first one in query order.
    const bounds = spanBounds(near)
    hits.push(makeHit(docId, e.page, hay, bounds.at, bounds.len, {
      near: true,
      terms: [...new Set(near.map((s) => s.word))]
    }))
    if (hits.length >= MAX_HITS) break
  }
  return hits
}

/** Drive the same scan to completion without yielding. Production uses
 *  `searchRefsAsync` through IPC; the index tests keep this synchronous shape
 *  so the two scans can be checked against each other. */
export function searchRefs(query: string): RefHit[] {
  const it = searchRefsSteps(query)
  let r = it.next()
  while (!r.done) r = it.next()
  return r.done ? r.value : []
}

let searchGeneration = 0
const nextTurn = () => new Promise<void>((resolve) => setImmediate(resolve))

/** Drive the reference scan across event-loop turns. A newer query abandons
 *  the old one at the next slice; the renderer already drops stale answers. */
export async function searchRefsAsync(query: string): Promise<RefHit[]> {
  // Normalisation plus `hay.indexOf(needle, from)` over every indexed paper:
  // bound the pattern before it reaches either, as `ftSearchAsync` does.
  if (!isWithinLength(query, MAX_SEARCH_QUERY)) return []
  const needle = normaliseQuery(query)
  if (needle.length < MIN_QUERY) return []
  const mine = ++searchGeneration
  await loadCacheAsync()
  if (mine !== searchGeneration) return []
  const it = searchRefsSteps(query)
  let r = it.next()
  while (!r.done) {
    if (mine !== searchGeneration) return []
    await nextTurn()
    // Same post-yield recheck as ftSearchAsync: do not spend one more
    // synchronous slice on a scan a newer query has already replaced.
    if (mine !== searchGeneration) return []
    r = it.next()
  }
  return r.done ? r.value : []
}

export function refsStatus(): { indexed: number; total: number } {
  return { indexed: countIndexed(loadCache()), total: (activeCandidates ?? candidates()).length }
}

/**
 * What `refs:status` actually answers. Both halves are disk reads: the cache
 * can be tens of megabytes and a cache miss stats every local PDF. Reading
 * them together off the event loop is what lets the pane open without the
 * window going deaf for a second (or several, on a cold disk).
 */
export async function refsStatusAsync(): Promise<{ indexed: number; total: number }> {
  const [cache, list] = await Promise.all([
    loadCacheAsync(),
    activeCandidates ? Promise.resolve(activeCandidates) : candidatesAsync()
  ])
  return { indexed: countIndexed(cache), total: list.length }
}
